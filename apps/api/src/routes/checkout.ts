import { randomBytes, randomUUID } from "node:crypto";
import {
  and,
  dailyCounters,
  eq,
  inArray,
  orderEvents,
  orderItems,
  orders,
  payments,
  pushSubscriptions,
  restaurantSettings,
  seatBookings,
  sql,
  tables,
  type AppDb,
} from "@chef-and-me/db";
import {
  assertBookingTransition,
  assertOrderTransition,
  CheckoutSchema,
  formatOrderForSpeech,
  type OrderStatus,
} from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isWithinOrderingHours } from "./menu.js";
import {
  commitOrderStockDeduction,
  expandOrderRequirements,
  createOrderHolds,
  InsufficientStockError,
  InvalidOrderInputError,
  ItemUnavailableError,
  StockLostAfterExpiryError,
} from "../services/inventory-engine.js";
import { enqueueOutboxEvents, flushOutbox, type RealtimeEmitter } from "../services/outbox.js";
import { signWebhookPayload, type PaymentProvider } from "../services/payment-provider.js";
import type { PushDispatcher } from "../services/push.js";

const PushSubSchema = z.object({
  customerToken: z.string().min(8),
  subscription: z.object({
    endpoint: z.string().url(),
    keys: z.object({
      p256dh: z.string().min(1),
      auth: z.string().min(1),
    }),
  }),
});

export function getBusinessDate(timezone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return parts;
}

export async function confirmPaymentIdempotent(params: {
  db: AppDb;
  paymentProvider: PaymentProvider;
  getEmitter: () => RealtimeEmitter | null;
  push: PushDispatcher;
  providerPaymentId: string;
  status: "CONFIRMED" | "FAILED";
}) {
  const { db, paymentProvider, getEmitter, push, providerPaymentId, status } = params;

  const outcome = await db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.providerPaymentId, providerPaymentId))
      .for("update");

    if (!payment) {
      return { kind: "NOT_FOUND" as const };
    }

    if (payment.status === "CONFIRMED" || payment.status === "REFUND_REQUIRED") {
      return { kind: "IDEMPOTENT" as const, payment };
    }

    if (status === "FAILED") {
      await tx
        .update(payments)
        .set({ status: "FAILED" })
        .where(eq(payments.id, payment.id));
      return { kind: "FAILED" as const, payment };
    }

    if (payment.purpose === "LATE_FEE" && payment.bookingId) {
      const [booking] = await tx
        .select()
        .from(seatBookings)
        .where(eq(seatBookings.id, payment.bookingId))
        .for("update");

      if (!booking) return { kind: "NOT_FOUND" as const };

      const [settings] = await tx
        .select()
        .from(restaurantSettings)
        .where(eq(restaurantSettings.id, 1));
      const extMins = settings?.lateExtensionMins ?? 15;
      const now = new Date();
      const baseTime =
        booking.endTime.getTime() > now.getTime() ? booking.endTime : now;
      const extendedUntil = new Date(
        Math.max(
          now.getTime() + extMins * 60_000,
          booking.startTime.getTime() + ((settings?.noShowGraceMins ?? 15) + extMins) * 60_000,
        ),
      );

      if (booking.status === "LATE_WARNING" || booking.status === "CONFIRMED") {
        assertBookingTransition(booking.status, "CONFIRMED");
        await tx
          .update(seatBookings)
          .set({
            status: "CONFIRMED",
            lateFeePaidAt: now,
            extendedUntil,
            endTime: new Date(Math.max(baseTime.getTime(), extendedUntil.getTime())),
          })
          .where(eq(seatBookings.id, booking.id));

        await tx
          .update(tables)
          .set({ status: "RESERVED" })
          .where(eq(tables.id, booking.tableId));

        await tx
          .update(payments)
          .set({ status: "CONFIRMED", confirmedAt: now })
          .where(eq(payments.id, payment.id));

        await enqueueOutboxEvents(tx, [
          {
            eventType: "booking:extended",
            room: `booking:${booking.id}`,
            payload: {
              bookingId: booking.id,
              extendedUntil: extendedUntil.toISOString(),
            },
          },
          {
            eventType: "table:status_changed",
            room: "menu-public",
            payload: { tableId: booking.tableId, status: "RESERVED" },
          },
          {
            eventType: "table:status_changed",
            room: "kitchen",
            payload: { tableId: booking.tableId, status: "RESERVED" },
          },
        ]);
      }

      return { kind: "LATE_FEE_CONFIRMED" as const, bookingId: booking.id };
    }

    if (!payment.orderId) return { kind: "NOT_FOUND" as const };

    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, payment.orderId))
      .for("update");
    if (!order) return { kind: "NOT_FOUND" as const };

    const items = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    const expanded = await expandOrderRequirements(
      tx,
      items.map((it) => ({
        menuItemId: it.menuItemId,
        qty: it.qty,
        modifierIds: it.modifiersJson.map((m) => m.id),
      })),
    );

    const now = new Date();
    try {
      await commitOrderStockDeduction(
        tx,
        order.id,
        expanded.requiredIngredientsMilli,
      );
    } catch (err) {
      if (err instanceof StockLostAfterExpiryError) {
        assertOrderTransition(order.status, "REFUND_REQUIRED");
        await tx
          .update(orders)
          .set({ status: "REFUND_REQUIRED" })
          .where(eq(orders.id, order.id));
        await tx
          .update(payments)
          .set({ status: "REFUND_REQUIRED" })
          .where(eq(payments.id, payment.id));
        await tx.insert(orderEvents).values({
          orderId: order.id,
          event: "REFUND_REQUIRED",
          payload: { reason: err.message },
        });
        await enqueueOutboxEvents(tx, [
          {
            eventType: "order:status_changed",
            room: `order:${order.id}`,
            payload: {
              orderId: order.id,
              orderNumber: order.orderNumber,
              status: "REFUND_REQUIRED",
            },
          },
        ]);
        return {
          kind: "REFUND_REQUIRED" as const,
          orderId: order.id,
          providerPaymentId: payment.providerPaymentId,
          amountPaise: payment.amountPaise,
        };
      }
      throw err;
    }

    assertOrderTransition(order.status, "PAID");
    await tx
      .update(orders)
      .set({ status: "PAID", paidAt: now })
      .where(eq(orders.id, order.id));
    await tx
      .update(payments)
      .set({ status: "CONFIRMED", confirmedAt: now })
      .where(eq(payments.id, payment.id));

    let tableLabel: string | null = null;
    if (order.tableId) {
      const [tbl] = await tx
        .select()
        .from(tables)
        .where(eq(tables.id, order.tableId));
      tableLabel = tbl?.label ?? null;
    }

    if (order.bookingId) {
      const [bk] = await tx
        .select()
        .from(seatBookings)
        .where(eq(seatBookings.id, order.bookingId))
        .for("update");
      if (bk && bk.status === "HELD") {
        await tx
          .update(seatBookings)
          .set({ status: "CONFIRMED", holdExpiresAt: null })
          .where(eq(seatBookings.id, bk.id));
        if (bk.startTime.getTime() <= now.getTime() + 15 * 60_000) {
          await tx
            .update(tables)
            .set({ status: "RESERVED" })
            .where(eq(tables.id, bk.tableId));
          await enqueueOutboxEvents(tx, [
            {
              eventType: "table:status_changed",
              room: "menu-public",
              payload: { tableId: bk.tableId, status: "RESERVED" },
            },
          ]);
        }
      }
    }

    const speechText = formatOrderForSpeech({
      orderNumber: order.orderNumber,
      orderType: order.orderType,
      tableLabel,
      allergyTags: order.allergyTags,
      notes: order.notes,
      items: items.map((it) => ({
        name: it.itemNameSnapshot,
        qty: it.qty,
        modifiers: it.modifiersJson.map((m) => m.name),
      })),
    });

    const kitchenPayload = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderType: order.orderType,
      tableId: order.tableId,
      tableLabel,
      status: "PAID" as OrderStatus,
      allergyTags: order.allergyTags,
      notes: order.notes,
      paidAt: now.toISOString(),
      speechText,
      items: items.map((it) => ({
        id: it.id,
        name: it.itemNameSnapshot,
        qty: it.qty,
        modifiers: it.modifiersJson.map((m) => m.name),
      })),
    };

    const [evt] = await tx
      .insert(orderEvents)
      .values({
        orderId: order.id,
        event: "ORDER_PAID",
        payload: kitchenPayload,
      })
      .returning();

    await enqueueOutboxEvents(tx, [
      {
        eventType: "order:new",
        room: "kitchen",
        payload: { ...kitchenPayload, eventId: evt?.id },
      },
      {
        eventType: "order:status_changed",
        room: `order:${order.id}`,
        payload: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          status: "PAID",
          paidAt: now.toISOString(),
        },
      },
    ]);

    return { kind: "ORDER_PAID" as const, orderId: order.id };
  });

  if (outcome.kind === "REFUND_REQUIRED") {
    await paymentProvider.refundPayment(
      outcome.providerPaymentId,
      outcome.amountPaise,
      "Stock unavailable after hold expiry",
    );
    await push.sendToOrder(outcome.orderId, {
      title: "Order Refunded",
      body: "An item sold out before payment completed. A full refund has been initiated.",
    });
  }

  await flushOutbox(db, getEmitter());
  return outcome;
}

export function registerCheckoutRoutes(params: {
  app: FastifyInstance;
  db: AppDb;
  paymentProvider: PaymentProvider;
  getEmitter: () => RealtimeEmitter | null;
  push: PushDispatcher;
}): void {
  const { app, db, paymentProvider, getEmitter, push } = params;

  app.post(
    "/api/checkout",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const idempotencyKey = req.headers["idempotency-key"];
      if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 4) {
        return reply
          .code(400)
          .send({ error: "Idempotency-Key header is required" });
      }

      const existingOrder = await db
        .select()
        .from(orders)
        .where(eq(orders.checkoutIdempotencyKey, idempotencyKey.trim()));

      if (existingOrder[0]) {
        const ord = existingOrder[0];
        const [pay] = await db
          .select()
          .from(payments)
          .where(eq(payments.orderId, ord.id));
        return reply.code(200).send({
          idempotent: true,
          order: {
            id: ord.id,
            orderNumber: ord.orderNumber,
            status: ord.status,
            subtotalPaise: ord.subtotalPaise,
            taxPaise: ord.taxPaise,
            totalPaise: ord.totalPaise,
            customerToken: ord.customerToken,
            holdExpiresAt: ord.holdExpiresAt,
          },
          payment: pay ?? null,
        });
      }

      const parsed = CheckoutSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }

      const [settings] = await db
        .select()
        .from(restaurantSettings)
        .where(eq(restaurantSettings.id, 1));

      if (settings && settings.kitchenStatus !== "OPEN") {
        return reply.code(403).send({
          error:
            settings.kitchenStatus === "ON_BREAK"
              ? "Chef is on a short break — ordering will resume shortly"
              : "Restaurant is currently closed",
          kitchenStatus: settings.kitchenStatus,
          breakResumeAt: settings.breakResumeAt,
        });
      }

      if (settings && process.env.ENFORCE_HOURS === "true") {
        const hrs = isWithinOrderingHours(
          settings.openTime,
          settings.closeTime,
          settings.lastOrderCutoffMins,
          settings.timezone,
        );
        if (!hrs.isOpenNow) {
          return reply
            .code(403)
            .send({ error: "Restaurant is closed or past last-order cutoff" });
        }
      }

      try {
        const holdMins = settings?.paymentHoldMins ?? 5;
        const holdExpiresAt = new Date(Date.now() + holdMins * 60_000);
        const gstPercent = Number(settings?.gstPercent ?? "5.00");
        const timezone = settings?.timezone ?? "Asia/Kolkata";
        const slotMins = settings?.bookingSlotMins ?? 60;

        const created = await db.transaction(async (tx) => {
          const businessDate = getBusinessDate(timezone);
          const counterRows = await tx.execute(
            sql`INSERT INTO daily_counters (business_date, last_order_number)
                VALUES (${businessDate}::date, 1)
                ON CONFLICT (business_date)
                DO UPDATE SET last_order_number = daily_counters.last_order_number + 1
                RETURNING last_order_number`,
          );
          const row0 = counterRows.rows[0] as
            | { last_order_number: number }
            | undefined;
          const orderNumber = Number(row0?.last_order_number ?? 1);

          const expanded = await expandOrderRequirements(tx, parsed.data.items);
          const taxPaise = Math.round(
            (expanded.subtotalPaise * gstPercent) / 100,
          );
          const totalPaise = expanded.subtotalPaise + taxPaise;

          let resolvedBookingId = parsed.data.bookingId ?? null;
          if (
            parsed.data.orderType === "DINE_IN_PICKUP" &&
            parsed.data.tableId &&
            !resolvedBookingId &&
            parsed.data.slotStart
          ) {
            const [tbl] = await tx
              .select()
              .from(tables)
              .where(eq(tables.id, parsed.data.tableId))
              .for("update");
            if (!tbl) {
              throw new InvalidOrderInputError("Selected table not found");
            }

            const slotStart = new Date(parsed.data.slotStart);
            const slotEnd = new Date(slotStart.getTime() + slotMins * 60_000);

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
                  sql`${seatBookings.startTime} < ${slotEnd} AND ${seatBookings.endTime} > ${slotStart}`,
                ),
              );

            if (overlapping.length > 0) {
              throw new ItemUnavailableError(tbl.id, tbl.label);
            }

            const [heldBooking] = await tx
              .insert(seatBookings)
              .values({
                tableId: tbl.id,
                bookingCode: `BK-${randomBytes(3).toString("hex").toUpperCase()}`,
                bookingToken: randomBytes(16).toString("hex"),
                customerName: parsed.data.customerName ?? "Guest",
                customerPhone: parsed.data.customerPhone ?? "N/A",
                partySize: parsed.data.partySize ?? tbl.capacity,
                startTime: slotStart,
                endTime: slotEnd,
                status: "HELD",
                holdExpiresAt,
              })
              .returning();
            resolvedBookingId = heldBooking!.id;
          }

          const orderId = randomUUID();
          const customerToken = randomBytes(20).toString("hex");

          const [orderRow] = await tx
            .insert(orders)
            .values({
              id: orderId,
              orderNumber,
              businessDate,
              tableId: parsed.data.tableId ?? null,
              bookingId: resolvedBookingId,
              orderType: parsed.data.orderType,
              status: "PENDING_PAYMENT",
              subtotalPaise: expanded.subtotalPaise,
              taxPaise,
              totalPaise,
              allergyTags: parsed.data.allergyTags,
              notes: parsed.data.notes ?? null,
              customerName: parsed.data.customerName ?? null,
              customerPhone: parsed.data.customerPhone ?? null,
              checkoutIdempotencyKey: idempotencyKey.trim(),
              customerToken,
              holdExpiresAt,
            })
            .returning();

          await tx.insert(orderItems).values(
            expanded.lineSnapshots.map((s) => ({
              orderId,
              menuItemId: s.menuItemId,
              itemNameSnapshot: s.itemNameSnapshot,
              qty: s.qty,
              unitPricePaise: s.unitPricePaise,
              modifiersJson: s.modifiersJson,
            })),
          );

          await createOrderHolds(
            tx,
            orderId,
            expanded.requiredIngredientsMilli,
            holdExpiresAt,
          );

          await tx.insert(orderEvents).values({
            orderId,
            event: "CHECKOUT_CREATED",
            payload: { totalPaise },
          });

          const paymentIntent = await paymentProvider.createPaymentIntent({
            referenceId: orderId,
            purpose: "ORDER",
            amountPaise: totalPaise,
            description: `Order #${orderNumber}`,
            upiId: settings?.upiId,
          });

          const [paymentRow] = await tx
            .insert(payments)
            .values({
              orderId,
              purpose: "ORDER",
              provider: paymentIntent.provider,
              providerPaymentId: paymentIntent.providerPaymentId,
              amountPaise: totalPaise,
              status: "PENDING",
              paymentUrl: paymentIntent.paymentUrl,
            })
            .returning();

          return {
            order: orderRow!,
            payment: paymentRow!,
            upiUri: paymentIntent.upiUri,
            qrDataUrl: paymentIntent.qrDataUrl,
          };
        });

        await flushOutbox(db, getEmitter());

        return reply.code(201).send({
          order: {
            id: created.order.id,
            orderNumber: created.order.orderNumber,
            status: created.order.status,
            subtotalPaise: created.order.subtotalPaise,
            taxPaise: created.order.taxPaise,
            totalPaise: created.order.totalPaise,
            customerToken: created.order.customerToken,
            holdExpiresAt: created.order.holdExpiresAt,
          },
          payment: {
            id: created.payment.id,
            provider: created.payment.provider,
            providerPaymentId: created.payment.providerPaymentId,
            amountPaise: created.payment.amountPaise,
            paymentUrl: created.payment.paymentUrl,
            upiUri: created.upiUri,
            qrDataUrl: created.qrDataUrl,
          },
        });
      } catch (err) {
        if (
          err instanceof InsufficientStockError ||
          err instanceof ItemUnavailableError
        ) {
          return reply.code(409).send({ error: err.message });
        }
        if (err instanceof InvalidOrderInputError) {
          return reply.code(400).send({ error: err.message });
        }
        throw err;
      }
    },
  );

  app.post("/api/webhooks/payment", async (req, reply) => {
    const sig = req.headers["x-webhook-signature"];
    const rawBody = JSON.stringify(req.body ?? {});
    let verified;
    try {
      verified = paymentProvider.verifyWebhook(
        typeof sig === "string" ? sig : undefined,
        rawBody,
      );
    } catch (err) {
      return reply.code(401).send({
        error: err instanceof Error ? err.message : "Invalid webhook",
      });
    }

    const result = await confirmPaymentIdempotent({
      db,
      paymentProvider,
      getEmitter,
      push,
      providerPaymentId: verified.providerPaymentId,
      status: verified.status,
    });

    if (result.kind === "NOT_FOUND") {
      return reply.code(404).send({ error: "Payment reference not found" });
    }
    return { ok: true, result: result.kind };
  });

  if (process.env.NODE_ENV !== "production") {
    app.post("/api/dev/simulate-payment", async (req, reply) => {
      const body = z
        .object({
          providerPaymentId: z.string().min(1),
          status: z.enum(["CONFIRMED", "FAILED"]).default("CONFIRMED"),
        })
        .safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: body.error.flatten() });
      }
      const [pay] = await db
        .select()
        .from(payments)
        .where(eq(payments.providerPaymentId, body.data.providerPaymentId));
      if (!pay) {
        return reply.code(404).send({ error: "Payment not found" });
      }
      const raw = JSON.stringify({
        providerPaymentId: pay.providerPaymentId,
        status: body.data.status,
        amountPaise: pay.amountPaise,
      });
      const sig = signWebhookPayload(raw);
      const verified = paymentProvider.verifyWebhook(sig, raw);
      const result = await confirmPaymentIdempotent({
        db,
        paymentProvider,
        getEmitter,
        push,
        providerPaymentId: verified.providerPaymentId,
        status: verified.status,
      });
      return { ok: true, result: result.kind };
    });
  }

  app.get("/api/orders/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { token } = req.query as { token?: string };

    const [order] = await db.select().from(orders).where(eq(orders.id, id));
    if (!order || !token || order.customerToken !== token) {
      return reply.code(404).send({ error: "Order not found" });
    }

    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    let tableLabel: string | null = null;
    if (order.tableId) {
      const [tbl] = await db
        .select()
        .from(tables)
        .where(eq(tables.id, order.tableId));
      tableLabel = tbl?.label ?? null;
    }

    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id));

    const isQrExpired =
      order.pickupQrExpiresAt !== null &&
      Date.now() > order.pickupQrExpiresAt.getTime();

    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        orderType: order.orderType,
        status: order.status,
        tableLabel,
        subtotalPaise: order.subtotalPaise,
        taxPaise: order.taxPaise,
        totalPaise: order.totalPaise,
        allergyTags: order.allergyTags,
        notes: order.notes,
        holdExpiresAt: order.holdExpiresAt,
        paidAt: order.paidAt,
        startedAt: order.startedAt,
        readyAt: order.readyAt,
        pickedUpAt: order.pickedUpAt,
        pickupQrToken:
          order.status === "READY" && !isQrExpired ? order.pickupQrToken : null,
        pickupQrExpiresAt: order.pickupQrExpiresAt,
        pickupQrExpired: isQrExpired,
        paymentProviderId: pay?.providerPaymentId ?? null,
        items: items.map((it) => ({
          id: it.id,
          name: it.itemNameSnapshot,
          qty: it.qty,
          unitPricePaise: it.unitPricePaise,
          modifiers: it.modifiersJson,
        })),
      },
    };
  });

  app.post("/api/orders/:id/push-subscribe", async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = PushSubSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const [order] = await db.select().from(orders).where(eq(orders.id, id));
    if (!order || order.customerToken !== parsed.data.customerToken) {
      return reply.code(404).send({ error: "Order not found" });
    }

    await db
      .insert(pushSubscriptions)
      .values({
        orderId: order.id,
        bookingId: order.bookingId,
        endpoint: parsed.data.subscription.endpoint,
        p256dh: parsed.data.subscription.keys.p256dh,
        auth: parsed.data.subscription.keys.auth,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: {
          orderId: order.id,
          bookingId: order.bookingId,
          p256dh: parsed.data.subscription.keys.p256dh,
          auth: parsed.data.subscription.keys.auth,
        },
      });

    return { ok: true };
  });
}
