import {
  and,
  eq,
  inArray,
  lt,
  orderEvents,
  orders,
  restaurantSettings,
  seatBookings,
  tables,
  type AppDb,
} from "@chef-and-me/db";
import { assertBookingTransition, assertOrderTransition } from "@chef-and-me/shared";
import { releaseOrderHolds } from "./inventory-engine.js";
import { enqueueOutboxEvents, flushOutbox, type RealtimeEmitter } from "./outbox.js";
import type { PushDispatcher } from "./push.js";

export interface SweepDeps {
  db: AppDb;
  getEmitter: () => RealtimeEmitter | null;
  push: PushDispatcher;
  now?: Date;
}

/**
 * 1. Releases PENDING_PAYMENT inventory & seat holds past holdExpiresAt.
 */
export async function runHoldExpirySweep(deps: SweepDeps): Promise<number> {
  const now = deps.now ?? new Date();
  const expiredOrders = await deps.db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.status, "PENDING_PAYMENT"),
        lt(orders.holdExpiresAt, now),
      ),
    );

  let count = 0;
  for (const ord of expiredOrders) {
    await deps.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, ord.id))
        .for("update");
      if (!locked || locked.status !== "PENDING_PAYMENT") return;

      assertOrderTransition(locked.status, "EXPIRED");
      await tx
        .update(orders)
        .set({ status: "EXPIRED" })
        .where(eq(orders.id, locked.id));

      await releaseOrderHolds(tx, locked.id);

      if (locked.bookingId) {
        const [bk] = await tx
          .select()
          .from(seatBookings)
          .where(eq(seatBookings.id, locked.bookingId))
          .for("update");
        if (bk && bk.status === "HELD") {
          await tx
            .update(seatBookings)
            .set({ status: "CANCELLED" })
            .where(eq(seatBookings.id, bk.id));
        }
      }

      await enqueueOutboxEvents(tx, [
        {
          eventType: "order:status_changed",
          room: `order:${locked.id}`,
          payload: {
            orderId: locked.id,
            orderNumber: locked.orderNumber,
            status: "EXPIRED",
          },
        },
      ]);
      count++;
    });
  }

  await flushOutbox(deps.db, deps.getEmitter());
  return count;
}

/**
 * 2. Sends Late Warning after grace window (e.g. 6:15 PM), and releases table
 * to AVAILABLE if late fee goes unpaid past response window.
 */
export async function runLateAndNoShowSweep(deps: SweepDeps): Promise<{
  warned: number;
  released: number;
}> {
  const now = deps.now ?? new Date();
  const [settings] = await deps.db
    .select()
    .from(restaurantSettings)
    .where(eq(restaurantSettings.id, 1));
  const graceMins = settings?.noShowGraceMins ?? 15;
  const responseMins = settings?.lateFeeResponseMins ?? 5;
  const lateFeePaise = settings?.lateFeePaise ?? 5000;

  let warned = 0;
  let released = 0;

  const confirmedBookings = await deps.db
    .select()
    .from(seatBookings)
    .where(eq(seatBookings.status, "CONFIRMED"));

  for (const bk of confirmedBookings) {
    const warnAt = new Date(bk.startTime.getTime() + graceMins * 60_000);
    if (now.getTime() >= warnAt.getTime() && !bk.occupiedAt && !bk.lateNotifiedAt) {
      const payBy = new Date(now.getTime() + responseMins * 60_000);
      await deps.db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(seatBookings)
          .where(eq(seatBookings.id, bk.id))
          .for("update");
        if (!locked || locked.status !== "CONFIRMED" || locked.occupiedAt) return;

        assertBookingTransition(locked.status, "LATE_WARNING");
        await tx
          .update(seatBookings)
          .set({ status: "LATE_WARNING", lateNotifiedAt: now })
          .where(eq(seatBookings.id, locked.id));

        await enqueueOutboxEvents(tx, [
          {
            eventType: "booking:late_warning",
            room: `booking:${locked.id}`,
            payload: {
              bookingId: locked.id,
              lateFeePaise,
              payBy: payBy.toISOString(),
            },
          },
        ]);
        warned++;
      });

      await deps.push.sendToBooking(bk.id, {
        title: "You're running late for your table",
        body: `Pay ₹${(lateFeePaise / 100).toFixed(0)} within ${responseMins} minutes to keep your reservation.`,
      });
    }
  }

  const warnedBookings = await deps.db
    .select()
    .from(seatBookings)
    .where(eq(seatBookings.status, "LATE_WARNING"));

  for (const bk of warnedBookings) {
    if (!bk.lateNotifiedAt || bk.lateFeePaidAt) continue;
    const deadline = new Date(
      bk.lateNotifiedAt.getTime() + responseMins * 60_000,
    );
    if (now.getTime() >= deadline.getTime()) {
      await deps.db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(seatBookings)
          .where(eq(seatBookings.id, bk.id))
          .for("update");
        if (!locked || locked.status !== "LATE_WARNING" || locked.lateFeePaidAt) {
          return;
        }

        assertBookingTransition(locked.status, "NO_SHOW");
        await tx
          .update(seatBookings)
          .set({ status: "NO_SHOW" })
          .where(eq(seatBookings.id, locked.id));

        await tx
          .update(tables)
          .set({ status: "AVAILABLE" })
          .where(eq(tables.id, locked.tableId));

        await enqueueOutboxEvents(tx, [
          {
            eventType: "table:status_changed",
            room: "menu-public",
            payload: { tableId: locked.tableId, status: "AVAILABLE" },
          },
          {
            eventType: "table:status_changed",
            room: "kitchen",
            payload: { tableId: locked.tableId, status: "AVAILABLE" },
          },
        ]);
        released++;
      });
    }
  }

  await flushOutbox(deps.db, deps.getEmitter());
  return { warned, released };
}

/**
 * 3. Auto-releases OCCUPIED tables when customer ignores camera vacancy prompt.
 */
export async function runVacancyTimeoutSweep(deps: SweepDeps): Promise<number> {
  const now = deps.now ?? new Date();
  const [settings] = await deps.db
    .select()
    .from(restaurantSettings)
    .where(eq(restaurantSettings.id, 1));
  const timeoutMins = settings?.vacancyPromptTimeoutMins ?? 10;

  const checkedIn = await deps.db
    .select()
    .from(seatBookings)
    .where(eq(seatBookings.status, "CHECKED_IN"));

  let released = 0;
  for (const bk of checkedIn) {
    if (!bk.vacancyPromptSentAt) continue;
    if (
      bk.vacancyPausedUntil &&
      bk.vacancyPausedUntil.getTime() > now.getTime()
    ) {
      continue;
    }
    const deadline = new Date(
      bk.vacancyPromptSentAt.getTime() + timeoutMins * 60_000,
    );
    if (now.getTime() >= deadline.getTime()) {
      await deps.db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(seatBookings)
          .where(eq(seatBookings.id, bk.id))
          .for("update");
        if (!locked || locked.status !== "CHECKED_IN" || !locked.vacancyPromptSentAt) {
          return;
        }
        assertBookingTransition(locked.status, "COMPLETED");
        await tx
          .update(seatBookings)
          .set({ status: "COMPLETED", vacatedAt: now })
          .where(eq(seatBookings.id, locked.id));
        await tx
          .update(tables)
          .set({ status: "AVAILABLE" })
          .where(eq(tables.id, locked.tableId));
        await enqueueOutboxEvents(tx, [
          {
            eventType: "table:status_changed",
            room: "menu-public",
            payload: { tableId: locked.tableId, status: "AVAILABLE" },
          },
          {
            eventType: "table:status_changed",
            room: "kitchen",
            payload: { tableId: locked.tableId, status: "AVAILABLE" },
          },
        ]);
        released++;
      });
    }
  }

  await flushOutbox(deps.db, deps.getEmitter());
  return released;
}

/**
 * 4. Sends 45-minute Pickup QR expiry reminder & expires QR codes after 60 minutes.
 */
export async function runPickupLifecycleSweep(deps: SweepDeps): Promise<{
  reminded: number;
  expired: number;
}> {
  const now = deps.now ?? new Date();
  const readyOrders = await deps.db
    .select()
    .from(orders)
    .where(eq(orders.status, "READY"));

  let reminded = 0;
  let expired = 0;

  for (const ord of readyOrders) {
    if (
      ord.pickupQrExpiresAt &&
      now.getTime() > ord.pickupQrExpiresAt.getTime()
    ) {
      await deps.db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, ord.id))
          .for("update");
        if (!locked || locked.status !== "READY") return;

        assertOrderTransition(locked.status, "EXPIRED");
        await tx
          .update(orders)
          .set({ status: "EXPIRED" })
          .where(eq(orders.id, locked.id));
        await tx.insert(orderEvents).values({
          orderId: locked.id,
          event: "PICKUP_QR_EXPIRED",
          payload: {},
        });
        await enqueueOutboxEvents(tx, [
          {
            eventType: "order:status_changed",
            room: `order:${locked.id}`,
            payload: {
              orderId: locked.id,
              orderNumber: locked.orderNumber,
              status: "EXPIRED",
            },
          },
        ]);
        expired++;
      });
      continue;
    }

    if (
      ord.readyAt &&
      now.getTime() >= ord.readyAt.getTime() + 45 * 60_000
    ) {
      const existingEvents = await deps.db
        .select()
        .from(orderEvents)
        .where(
          and(
            eq(orderEvents.orderId, ord.id),
            inArray(orderEvents.event, ["PICKUP_REMINDER_SENT"]),
          ),
        );
      if (existingEvents.length === 0) {
        await deps.db.insert(orderEvents).values({
          orderId: ord.id,
          event: "PICKUP_REMINDER_SENT",
          payload: {},
        });
        await deps.push.sendToOrder(ord.id, {
          title: `Order #${ord.orderNumber} is waiting!`,
          body: "Your Pickup QR expires in 15 minutes. Show your QR at the counter.",
        });
        reminded++;
      }
    }
  }

  await flushOutbox(deps.db, deps.getEmitter());
  return { reminded, expired };
}

export function startBackgroundSweeps(deps: Omit<SweepDeps, "now">): () => void {
  const timer = setInterval(() => {
    void (async () => {
      try {
        await runHoldExpirySweep(deps);
        await runLateAndNoShowSweep(deps);
        await runVacancyTimeoutSweep(deps);
        await runPickupLifecycleSweep(deps);
      } catch (err) {
        console.error("Background sweep error:", err);
      }
    })();
  }, 30_000);

  return () => clearInterval(timer);
}
