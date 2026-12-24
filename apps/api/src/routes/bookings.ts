import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  and,
  asc,
  eq,
  inArray,
  payments,
  restaurantSettings,
  seatBookings,
  sql,
  tables,
  type AppDb,
} from "@chef-and-me/db";
import {
  assertBookingTransition,
  CameraVacantSchema,
  CreateBookingSchema,
  NfcTapSchema,
  VacancyResponseSchema,
} from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import { enqueueOutboxEvents, flushOutbox, type RealtimeEmitter } from "../services/outbox.js";
import type { PaymentProvider } from "../services/payment-provider.js";
import type { PushDispatcher } from "../services/push.js";

function verifyCameraSecret(headerValue: string | string[] | undefined): boolean {
  const expected =
    process.env.INTERNAL_CAMERA_SECRET ??
    "dev-camera-secret-change-in-production";
  if (typeof headerValue !== "string") return false;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerBookingRoutes(params: {
  app: FastifyInstance;
  db: AppDb;
  paymentProvider: PaymentProvider;
  getEmitter: () => RealtimeEmitter | null;
  push: PushDispatcher;
}): void {
  const { app, db, paymentProvider, getEmitter, push } = params;

  app.get("/api/tables/availability", async (req, reply) => {
    const q = req.query as {
      startTime?: string;
      partySize?: string;
    };
    const startTime = q.startTime ? new Date(q.startTime) : new Date();
    if (Number.isNaN(startTime.getTime())) {
      return reply.code(400).send({ error: "Invalid startTime" });
    }
    const partySize = q.partySize ? Number.parseInt(q.partySize, 10) : 1;

    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    const slotMins = settings?.bookingSlotMins ?? 60;
    const endTime = new Date(startTime.getTime() + slotMins * 60_000);

    const [allTables, overlapping] = await Promise.all([
      db.select().from(tables).orderBy(asc(tables.label)),
      db
        .select({ tableId: seatBookings.tableId })
        .from(seatBookings)
        .where(
          and(
            inArray(seatBookings.status, [
              "HELD",
              "CONFIRMED",
              "CHECKED_IN",
              "LATE_WARNING",
            ]),
            sql`${seatBookings.startTime} < ${endTime} AND ${seatBookings.endTime} > ${startTime}`,
          ),
        ),
    ]);

    const busyIds = new Set(overlapping.map((o) => o.tableId));
    const now = Date.now();
    const isImmediate = Math.abs(startTime.getTime() - now) < 15 * 60_000;

    return {
      nfcEnabled: settings?.nfcEnabled ?? true,
      cameraDetectionEnabled: settings?.cameraDetectionEnabled ?? false,
      slotMins,
      tables: allTables.map((t) => ({
        id: t.id,
        label: t.label,
        capacity: t.capacity,
        liveStatus: t.status,
        availableForSlot:
          t.capacity >= partySize &&
          !busyIds.has(t.id) &&
          (!isImmediate || t.status === "AVAILABLE"),
      })),
    };
  });

  app.post("/api/bookings", async (req, reply) => {
    const parsed = CreateBookingSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const startTime = new Date(parsed.data.startTime);
    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    const slotMins = settings?.bookingSlotMins ?? 60;
    const endTime = new Date(startTime.getTime() + slotMins * 60_000);

    const created = await db.transaction(async (tx) => {
      const [tbl] = await tx
        .select()
        .from(tables)
        .where(eq(tables.id, parsed.data.tableId))
        .for("update");

      if (!tbl) {
        return { kind: "NOT_FOUND" as const };
      }
      if (parsed.data.partySize > tbl.capacity) {
        return { kind: "CAPACITY" as const, capacity: tbl.capacity };
      }

      const overlapping = await tx
        .select({ id: seatBookings.id })
        .from(seatBookings)
        .where(
          and(
            eq(seatBookings.tableId, tbl.id),
            inArray(seatBookings.status, [
              "HELD",
              "CONFIRMED",
              "CHECKED_IN",
              "LATE_WARNING",
            ]),
            sql`${seatBookings.startTime} < ${endTime} AND ${seatBookings.endTime} > ${startTime}`,
          ),
        );

      if (overlapping.length > 0) {
        return { kind: "OVERLAP" as const };
      }

      const bookingCode = `BK-${randomBytes(3).toString("hex").toUpperCase()}`;
      const bookingToken = randomBytes(20).toString("hex");

      const [booking] = await tx
        .insert(seatBookings)
        .values({
          tableId: tbl.id,
          bookingCode,
          bookingToken,
          customerName: parsed.data.customerName,
          customerPhone: parsed.data.customerPhone,
          partySize: parsed.data.partySize,
          startTime,
          endTime,
          status: "CONFIRMED",
        })
        .returning();

      const now = Date.now();
      if (startTime.getTime() <= now + 15 * 60_000 && tbl.status === "AVAILABLE") {
        await tx
          .update(tables)
          .set({ status: "RESERVED" })
          .where(eq(tables.id, tbl.id));
        await enqueueOutboxEvents(tx, [
          {
            eventType: "table:status_changed",
            room: "menu-public",
            payload: { tableId: tbl.id, status: "RESERVED" },
          },
          {
            eventType: "table:status_changed",
            room: "kitchen",
            payload: { tableId: tbl.id, status: "RESERVED" },
          },
        ]);
      }

      return { kind: "OK" as const, booking: booking!, table: tbl };
    });

    if (created.kind === "NOT_FOUND") {
      return reply.code(404).send({ error: "Table not found" });
    }
    if (created.kind === "CAPACITY") {
      return reply.code(400).send({
        error: `Party size exceeds table capacity (${created.capacity})`,
      });
    }
    if (created.kind === "OVERLAP") {
      return reply
        .code(409)
        .send({ error: "Table is already booked for that time slot" });
    }

    await flushOutbox(db, getEmitter());
    return reply.code(201).send({
      booking: created.booking,
      tableLabel: created.table.label,
    });
  });

  app.get("/api/bookings/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { token } = req.query as { token?: string };
    const [bk] = await db
      .select()
      .from(seatBookings)
      .where(eq(seatBookings.id, id));
    if (!bk || !token || bk.bookingToken !== token) {
      return reply.code(404).send({ error: "Booking not found" });
    }
    const [tbl] = await db
      .select()
      .from(tables)
      .where(eq(tables.id, bk.tableId));
    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    return {
      booking: bk,
      tableLabel: tbl?.label ?? null,
      tableStatus: tbl?.status ?? null,
      lateFeePaise: settings?.lateFeePaise ?? 5000,
    };
  });

  app.get("/api/tables/:id/status", async (req, reply) => {
    const { id } = req.params as { id: string };
    const [tbl] = await db.select().from(tables).where(eq(tables.id, id));
    if (!tbl) {
      return reply.code(404).send({ error: "Table not found" });
    }
    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    return {
      table: {
        id: tbl.id,
        label: tbl.label,
        capacity: tbl.capacity,
        status: tbl.status,
      },
      nfcEnabled: settings?.nfcEnabled ?? true,
    };
  });

  app.post("/api/bookings/:id/check-in", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { bookingToken } = (req.body ?? {}) as { bookingToken?: string };

    const res = await db.transaction(async (tx) => {
      const [bk] = await tx
        .select()
        .from(seatBookings)
        .where(eq(seatBookings.id, id))
        .for("update");
      if (!bk || !bookingToken || bk.bookingToken !== bookingToken) {
        return { kind: "NOT_FOUND" as const };
      }
      if (bk.status === "CHECKED_IN") {
        return { kind: "OK" as const, tableId: bk.tableId };
      }
      if (bk.status !== "CONFIRMED" && bk.status !== "LATE_WARNING") {
        return { kind: "INVALID" as const, status: bk.status };
      }
      assertBookingTransition(bk.status, "CHECKED_IN");
      await tx
        .update(seatBookings)
        .set({ status: "CHECKED_IN", occupiedAt: new Date() })
        .where(eq(seatBookings.id, bk.id));
      await tx
        .update(tables)
        .set({ status: "OCCUPIED" })
        .where(eq(tables.id, bk.tableId));
      await enqueueOutboxEvents(tx, [
        {
          eventType: "table:status_changed",
          room: "menu-public",
          payload: { tableId: bk.tableId, status: "OCCUPIED" },
        },
        {
          eventType: "table:status_changed",
          room: "kitchen",
          payload: { tableId: bk.tableId, status: "OCCUPIED" },
        },
      ]);
      return { kind: "OK" as const, tableId: bk.tableId };
    });

    if (res.kind === "NOT_FOUND") return reply.code(404).send({ error: "Booking not found" });
    if (res.kind === "INVALID") {
      return reply.code(409).send({ error: `Cannot check in from ${res.status}` });
    }
    await flushOutbox(db, getEmitter());
    return { ok: true, status: "OCCUPIED" };
  });

  app.post("/api/bookings/:id/leave", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { bookingToken } = (req.body ?? {}) as { bookingToken?: string };

    const res = await db.transaction(async (tx) => {
      const [bk] = await tx
        .select()
        .from(seatBookings)
        .where(eq(seatBookings.id, id))
        .for("update");
      if (!bk || !bookingToken || bk.bookingToken !== bookingToken) {
        return { kind: "NOT_FOUND" as const };
      }
      if (bk.status === "CHECKED_IN") {
        assertBookingTransition(bk.status, "COMPLETED");
        await tx
          .update(seatBookings)
          .set({ status: "COMPLETED", vacatedAt: new Date() })
          .where(eq(seatBookings.id, bk.id));
      }
      await tx
        .update(tables)
        .set({ status: "AVAILABLE" })
        .where(eq(tables.id, bk.tableId));
      await enqueueOutboxEvents(tx, [
        {
          eventType: "table:status_changed",
          room: "menu-public",
          payload: { tableId: bk.tableId, status: "AVAILABLE" },
        },
        {
          eventType: "table:status_changed",
          room: "kitchen",
          payload: { tableId: bk.tableId, status: "AVAILABLE" },
        },
      ]);
      return { kind: "OK" as const };
    });

    if (res.kind === "NOT_FOUND") return reply.code(404).send({ error: "Booking not found" });
    await flushOutbox(db, getEmitter());
    return { ok: true, status: "AVAILABLE" };
  });

  app.post("/api/tables/:id/nfc-tap", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = NfcTapSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    if (settings && !settings.nfcEnabled) {
      return reply
        .code(409)
        .send({ error: "NFC table mode is currently disabled in settings" });
    }

    const res = await db.transaction(async (tx) => {
      const [tbl] = await tx
        .select()
        .from(tables)
        .where(eq(tables.id, id))
        .for("update");

      if (!tbl || tbl.nfcToken !== parsed.data.nfcToken) {
        return { kind: "INVALID" as const };
      }

      const now = new Date();
      let nextStatus = tbl.status;
      let action: "OCCUPIED" | "VACATED" = "OCCUPIED";

      if (tbl.status === "RESERVED" || tbl.status === "AVAILABLE") {
        nextStatus = "OCCUPIED";
        action = "OCCUPIED";

        const activeBookings = await tx
          .select()
          .from(seatBookings)
          .where(
            and(
              eq(seatBookings.tableId, tbl.id),
              inArray(seatBookings.status, ["CONFIRMED", "LATE_WARNING"]),
            ),
          )
          .orderBy(asc(seatBookings.startTime));

        const targetBooking = parsed.data.bookingId
          ? activeBookings.find((b) => b.id === parsed.data.bookingId)
          : activeBookings[0];

        if (targetBooking) {
          assertBookingTransition(targetBooking.status, "CHECKED_IN");
          await tx
            .update(seatBookings)
            .set({ status: "CHECKED_IN", occupiedAt: now })
            .where(eq(seatBookings.id, targetBooking.id));
        }
      } else if (tbl.status === "OCCUPIED") {
        nextStatus = "AVAILABLE";
        action = "VACATED";

        await tx
          .update(seatBookings)
          .set({ status: "COMPLETED", vacatedAt: now })
          .where(
            and(
              eq(seatBookings.tableId, tbl.id),
              eq(seatBookings.status, "CHECKED_IN"),
            ),
          );
      }

      await tx
        .update(tables)
        .set({ status: nextStatus })
        .where(eq(tables.id, tbl.id));

      await enqueueOutboxEvents(tx, [
        {
          eventType: "table:status_changed",
          room: "menu-public",
          payload: { tableId: tbl.id, status: nextStatus },
        },
        {
          eventType: "table:status_changed",
          room: "kitchen",
          payload: { tableId: tbl.id, status: nextStatus },
        },
      ]);

      return {
        kind: "OK" as const,
        tableLabel: tbl.label,
        status: nextStatus,
        action,
      };
    });

    if (res.kind === "INVALID") {
      return reply.code(404).send({ error: "Invalid table or NFC tag" });
    }

    await flushOutbox(db, getEmitter());
    return res;
  });

  app.post("/api/bookings/:id/pay-late-fee", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { bookingToken } = (req.body ?? {}) as { bookingToken?: string };

    const [bk] = await db
      .select()
      .from(seatBookings)
      .where(eq(seatBookings.id, id));
    if (!bk || !bookingToken || bk.bookingToken !== bookingToken) {
      return reply.code(404).send({ error: "Booking not found" });
    }
    if (bk.status !== "LATE_WARNING") {
      return reply
        .code(409)
        .send({ error: `Cannot pay late fee in status ${bk.status}` });
    }

    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    const lateFeePaise = settings?.lateFeePaise ?? 5000;

    const intent = await paymentProvider.createPaymentIntent({
      referenceId: bk.id,
      purpose: "LATE_FEE",
      amountPaise: lateFeePaise,
      description: `Late Hold Fee (${bk.bookingCode})`,
      upiId: settings?.upiId,
    });

    const [paymentRow] = await db
      .insert(payments)
      .values({
        bookingId: bk.id,
        purpose: "LATE_FEE",
        provider: intent.provider,
        providerPaymentId: intent.providerPaymentId,
        amountPaise: lateFeePaise,
        status: "PENDING",
        paymentUrl: intent.paymentUrl,
      })
      .returning();

    return {
      payment: {
        id: paymentRow!.id,
        providerPaymentId: paymentRow!.providerPaymentId,
        amountPaise: paymentRow!.amountPaise,
        upiUri: intent.upiUri,
        qrDataUrl: intent.qrDataUrl,
      },
    };
  });

  app.post("/api/bookings/:id/vacancy-response", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = VacancyResponseSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const result = await db.transaction(async (tx) => {
      const [bk] = await tx
        .select()
        .from(seatBookings)
        .where(eq(seatBookings.id, id))
        .for("update");

      if (!bk || bk.bookingToken !== parsed.data.bookingToken) {
        return { kind: "NOT_FOUND" as const };
      }

      const now = new Date();
      if (parsed.data.action === "STEPPED_AWAY") {
        const pausedUntil = new Date(now.getTime() + 10 * 60_000);
        await tx
          .update(seatBookings)
          .set({
            vacancyPausedUntil: pausedUntil,
            vacancyPromptSentAt: null,
          })
          .where(eq(seatBookings.id, bk.id));
        return {
          kind: "KEPT" as const,
          pausedUntil: pausedUntil.toISOString(),
        };
      }

      if (bk.status === "CHECKED_IN") {
        assertBookingTransition(bk.status, "COMPLETED");
        await tx
          .update(seatBookings)
          .set({ status: "COMPLETED", vacatedAt: now })
          .where(eq(seatBookings.id, bk.id));
      }

      await tx
        .update(tables)
        .set({ status: "AVAILABLE" })
        .where(eq(tables.id, bk.tableId));

      await enqueueOutboxEvents(tx, [
        {
          eventType: "table:status_changed",
          room: "menu-public",
          payload: { tableId: bk.tableId, status: "AVAILABLE" },
        },
        {
          eventType: "table:status_changed",
          room: "kitchen",
          payload: { tableId: bk.tableId, status: "AVAILABLE" },
        },
      ]);

      return { kind: "VACATED" as const };
    });

    if (result.kind === "NOT_FOUND") {
      return reply.code(404).send({ error: "Booking not found" });
    }

    await flushOutbox(db, getEmitter());
    return result;
  });

  app.get("/api/internal/camera/rois", async (req, reply) => {
    if (!verifyCameraSecret(req.headers["x-internal-secret"])) {
      return reply.code(401).send({ error: "Invalid internal camera secret" });
    }
    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    const allTables = await db.select().from(tables).orderBy(asc(tables.label));
    return {
      cameraDetectionEnabled: settings?.cameraDetectionEnabled ?? false,
      cameraEmptyConfirmSecs: settings?.cameraEmptyConfirmSecs ?? 90,
      tables: allTables.map((t) => ({
        id: t.id,
        label: t.label,
        status: t.status,
        roi: t.cameraRoiJson,
      })),
    };
  });

  app.post("/api/internal/camera/table-vacant", async (req, reply) => {
    if (!verifyCameraSecret(req.headers["x-internal-secret"])) {
      return reply.code(401).send({ error: "Invalid internal camera secret" });
    }

    const parsed = CameraVacantSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    if (!settings?.cameraDetectionEnabled) {
      return { ignored: true, reason: "camera_detection_enabled is false" };
    }

    const confirmSecs = settings.cameraEmptyConfirmSecs ?? 90;
    if (parsed.data.personCount > 0 || parsed.data.emptySeconds < confirmSecs) {
      return { ignored: true, reason: "threshold not met" };
    }

    const prompted = await db.transaction(async (tx) => {
      const [tbl] = await tx
        .select()
        .from(tables)
        .where(eq(tables.id, parsed.data.tableId))
        .for("update");
      if (!tbl || tbl.status !== "OCCUPIED") return null;

      const [bk] = await tx
        .select()
        .from(seatBookings)
        .where(
          and(
            eq(seatBookings.tableId, tbl.id),
            eq(seatBookings.status, "CHECKED_IN"),
          ),
        )
        .for("update");
      if (!bk) return null;

      const now = new Date();
      if (bk.vacancyPausedUntil && bk.vacancyPausedUntil.getTime() > now.getTime()) {
        return null;
      }
      if (bk.vacancyPromptSentAt) {
        return null;
      }

      const respondBy = new Date(
        now.getTime() + (settings.vacancyPromptTimeoutMins ?? 10) * 60_000,
      );

      await tx
        .update(seatBookings)
        .set({ vacancyPromptSentAt: now })
        .where(eq(seatBookings.id, bk.id));

      await enqueueOutboxEvents(tx, [
        {
          eventType: "booking:vacancy_check",
          room: `booking:${bk.id}`,
          payload: {
            bookingId: bk.id,
            tableLabel: tbl.label,
            respondBy: respondBy.toISOString(),
            message:
              "Your table appears empty. Have you finished your meal, or did you just step away (e.g., washroom)?",
          },
        },
      ]);

      return { bookingId: bk.id, tableLabel: tbl.label };
    });

    if (prompted) {
      await flushOutbox(db, getEmitter());
      await push.sendToBooking(prompted.bookingId, {
        title: `Still at ${prompted.tableLabel}?`,
        body: "Tap to confirm if you stepped away (washroom) or finished your meal.",
      });
    }

    return { ok: true, prompted: Boolean(prompted), bookingId: prompted?.bookingId ?? null };
  });
}
