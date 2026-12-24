import { randomBytes } from "node:crypto";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  ingredients,
  lte,
  orderEvents,
  orderItems,
  orders,
  restaurantSettings,
  tables,
  type AppDb,
} from "@chef-and-me/db";
import {
  assertOrderTransition,
  formatOrderForSpeech,
  KitchenBreakSchema,
  VerifyPickupQrSchema,
  type VerifiedPickupPayload,
} from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import { requireRole, type StaffJwtPayload } from "../lib/auth.js";
import { enqueueOutboxEvents, flushOutbox, type RealtimeEmitter } from "../services/outbox.js";
import type { PushDispatcher } from "../services/push.js";

export function registerKitchenRoutes(params: {
  app: FastifyInstance;
  db: AppDb;
  getEmitter: () => RealtimeEmitter | null;
  push: PushDispatcher;
}): void {
  const { app, db, getEmitter, push } = params;
  const chefGuard = requireRole(["CHEF", "OWNER"]);
  const kioskGuard = requireRole(["KIOSK", "CHEF", "OWNER"]);

  app.get("/api/kitchen/orders", { preHandler: [chefGuard] }, async (req) => {
    const q = req.query as { since?: string };
    const sinceId = q.since ? Number.parseInt(q.since, 10) : 0;

    const [activeOrders, allTables, settingsRows, lowStockRows] =
      await Promise.all([
        db
          .select()
          .from(orders)
          .where(inArray(orders.status, ["PAID", "PREPARING", "READY"]))
          .orderBy(asc(orders.paidAt), asc(orders.createdAt)),
        db.select().from(tables),
        db.select().from(restaurantSettings).where(eq(restaurantSettings.id, 1)),
        db
          .select()
          .from(ingredients)
          .where(lte(ingredients.stockQty, ingredients.lowStockThreshold)),
      ]);

    const tableMap = new Map(allTables.map((t) => [t.id, t.label]));
    const orderIds = activeOrders.map((o) => o.id);
    const items =
      orderIds.length > 0
        ? await db
            .select()
            .from(orderItems)
            .where(inArray(orderItems.orderId, orderIds))
        : [];

    const itemsByOrder = new Map<string, typeof items>();
    for (const it of items) {
      const arr = itemsByOrder.get(it.orderId) ?? [];
      arr.push(it);
      itemsByOrder.set(it.orderId, arr);
    }

    const missedEvents =
      Number.isFinite(sinceId) && sinceId > 0
        ? await db
            .select()
            .from(orderEvents)
            .where(
              and(
                gt(orderEvents.id, sinceId),
                eq(orderEvents.event, "ORDER_PAID"),
              ),
            )
            .orderBy(asc(orderEvents.id))
        : [];

    const latestEvents = await db
      .select()
      .from(orderEvents)
      .orderBy(asc(orderEvents.id));
    const latestEventId =
      latestEvents.length > 0 ? latestEvents[latestEvents.length - 1]!.id : 0;

    const settings = settingsRows[0];

    return {
      kitchenStatus: settings?.kitchenStatus ?? "OPEN",
      breakResumeAt: settings?.breakResumeAt ?? null,
      chefDeviceCount: settings?.chefDeviceCount ?? 1,
      lowStockIngredients: lowStockRows,
      latestEventId,
      missedEvents: missedEvents.map((e) => ({
        eventId: e.id,
        ...e.payload,
      })),
      orders: activeOrders.map((o) => {
        const orderLines = itemsByOrder.get(o.id) ?? [];
        const tableLabel = o.tableId ? (tableMap.get(o.tableId) ?? null) : null;
        return {
          id: o.id,
          orderNumber: o.orderNumber,
          orderType: o.orderType,
          status: o.status,
          tableId: o.tableId,
          tableLabel,
          allergyTags: o.allergyTags,
          notes: o.notes,
          paidAt: o.paidAt,
          startedAt: o.startedAt,
          readyAt: o.readyAt,
          pickupQrExpiresAt: o.pickupQrExpiresAt,
          speechText: formatOrderForSpeech({
            orderNumber: o.orderNumber,
            orderType: o.orderType,
            tableLabel,
            allergyTags: o.allergyTags,
            notes: o.notes,
            items: orderLines.map((it) => ({
              name: it.itemNameSnapshot,
              qty: it.qty,
              modifiers: it.modifiersJson.map((m) => m.name),
            })),
          }),
          items: orderLines.map((it) => ({
            id: it.id,
            name: it.itemNameSnapshot,
            qty: it.qty,
            modifiers: it.modifiersJson.map((m) => m.name),
          })),
        };
      }),
    };
  });

  app.post(
    "/api/kitchen/orders/:id/start",
    { preHandler: [chefGuard] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const staffUser = (req as unknown as { staffUser: StaffJwtPayload }).staffUser;

      const updated = await db.transaction(async (tx) => {
        const [ord] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, id))
          .for("update");

        if (!ord) return { kind: "NOT_FOUND" as const };
        if (ord.status !== "PAID") {
          return { kind: "INVALID_STATE" as const, status: ord.status };
        }

        assertOrderTransition(ord.status, "PREPARING");
        const now = new Date();
        await tx
          .update(orders)
          .set({ status: "PREPARING", startedAt: now })
          .where(eq(orders.id, ord.id));

        await tx.insert(orderEvents).values({
          orderId: ord.id,
          event: "ORDER_STARTED",
          staffId: staffUser.staffId,
          payload: { startedAt: now.toISOString() },
        });

        await enqueueOutboxEvents(tx, [
          {
            eventType: "order:status_changed",
            room: `order:${ord.id}`,
            payload: {
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: "PREPARING",
              startedAt: now.toISOString(),
            },
          },
          {
            eventType: "order:status_changed",
            room: "kitchen",
            payload: {
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: "PREPARING",
              startedAt: now.toISOString(),
            },
          },
        ]);

        return { kind: "OK" as const, startedAt: now };
      });

      if (updated.kind === "NOT_FOUND") {
        return reply.code(404).send({ error: "Order not found" });
      }
      if (updated.kind === "INVALID_STATE") {
        return reply
          .code(409)
          .send({ error: `Cannot start order in status ${updated.status}` });
      }

      await flushOutbox(db, getEmitter());
      return { ok: true, status: "PREPARING", startedAt: updated.startedAt };
    },
  );

  app.post(
    "/api/kitchen/orders/:id/finish",
    { preHandler: [chefGuard] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const staffUser = (req as unknown as { staffUser: StaffJwtPayload }).staffUser;

      const updated = await db.transaction(async (tx) => {
        const [ord] = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, id))
          .for("update");

        if (!ord) return { kind: "NOT_FOUND" as const };
        if (ord.status !== "PREPARING") {
          return { kind: "INVALID_STATE" as const, status: ord.status };
        }

        const [settings] = await tx
          .select()
          .from(restaurantSettings)
          .where(eq(restaurantSettings.id, 1));
        const expiryMins = settings?.pickupQrExpiryMins ?? 60;

        assertOrderTransition(ord.status, "READY");
        const now = new Date();
        const expiresAt = new Date(now.getTime() + expiryMins * 60_000);
        const pickupQrToken = `pk_${randomBytes(16).toString("hex")}`;

        await tx
          .update(orders)
          .set({
            status: "READY",
            readyAt: now,
            pickupQrToken,
            pickupQrExpiresAt: expiresAt,
          })
          .where(eq(orders.id, ord.id));

        await tx.insert(orderEvents).values({
          orderId: ord.id,
          event: "ORDER_READY",
          staffId: staffUser.staffId,
          payload: {
            readyAt: now.toISOString(),
            pickupQrExpiresAt: expiresAt.toISOString(),
          },
        });

        await enqueueOutboxEvents(tx, [
          {
            eventType: "order:status_changed",
            room: `order:${ord.id}`,
            payload: {
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: "READY",
              readyAt: now.toISOString(),
              pickupQrToken,
              pickupQrExpiresAt: expiresAt.toISOString(),
            },
          },
          {
            eventType: "order:status_changed",
            room: "kitchen",
            payload: {
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: "READY",
              readyAt: now.toISOString(),
              pickupQrExpiresAt: expiresAt.toISOString(),
            },
          },
        ]);

        return {
          kind: "OK" as const,
          orderNumber: ord.orderNumber,
          pickupQrToken,
          pickupQrExpiresAt: expiresAt,
          readyAt: now,
        };
      });

      if (updated.kind === "NOT_FOUND") {
        return reply.code(404).send({ error: "Order not found" });
      }
      if (updated.kind === "INVALID_STATE") {
        return reply
          .code(409)
          .send({ error: `Cannot finish order in status ${updated.status}` });
      }

      await flushOutbox(db, getEmitter());
      await push.sendToOrder(id, {
        title: `Order #${updated.orderNumber} is Ready!`,
        body: "Show your Pickup QR code to the staff at the pickup counter (valid for 1 hour).",
      });

      return {
        ok: true,
        status: "READY",
        readyAt: updated.readyAt,
        pickupQrToken: updated.pickupQrToken,
        pickupQrExpiresAt: updated.pickupQrExpiresAt,
      };
    },
  );

  app.post(
    "/api/kitchen/break",
    { preHandler: [chefGuard] },
    async (req, reply) => {
      const parsed = KitchenBreakSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }

      const breakResumeAt = parsed.data.breakResumeAt
        ? new Date(parsed.data.breakResumeAt)
        : null;

      await db.transaction(async (tx) => {
        await tx
          .update(restaurantSettings)
          .set({
            kitchenStatus: parsed.data.kitchenStatus,
            breakResumeAt,
            updatedAt: new Date(),
          })
          .where(eq(restaurantSettings.id, 1));

        await enqueueOutboxEvents(tx, [
          {
            eventType: "kitchen:status_changed",
            room: "menu-public",
            payload: {
              kitchenStatus: parsed.data.kitchenStatus,
              breakResumeAt: breakResumeAt?.toISOString() ?? null,
            },
          },
          {
            eventType: "kitchen:status_changed",
            room: "kitchen",
            payload: {
              kitchenStatus: parsed.data.kitchenStatus,
              breakResumeAt: breakResumeAt?.toISOString() ?? null,
            },
          },
        ]);
      });

      await flushOutbox(db, getEmitter());
      return {
        ok: true,
        kitchenStatus: parsed.data.kitchenStatus,
        breakResumeAt,
      };
    },
  );

  app.post(
    "/api/kiosk/verify-pickup-qr",
    {
      preHandler: [kioskGuard],
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const parsed = VerifyPickupQrSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }
      const staffUser = (req as unknown as { staffUser: StaffJwtPayload }).staffUser;

      const res = await db.transaction(async (tx) => {
        const [ord] = await tx
          .select()
          .from(orders)
          .where(eq(orders.pickupQrToken, parsed.data.qrToken))
          .for("update");

        if (!ord) {
          return { kind: "NOT_FOUND" as const };
        }
        if (ord.status === "PICKED_UP") {
          return { kind: "ALREADY_PICKED_UP" as const, orderNumber: ord.orderNumber };
        }
        if (ord.status !== "READY" || !ord.paidAt) {
          return { kind: "NOT_READY" as const, status: ord.status };
        }

        const now = new Date();
        if (
          ord.pickupQrExpiresAt &&
          now.getTime() > ord.pickupQrExpiresAt.getTime()
        ) {
          return { kind: "EXPIRED" as const, orderNumber: ord.orderNumber };
        }

        assertOrderTransition(ord.status, "PICKED_UP");
        await tx
          .update(orders)
          .set({ status: "PICKED_UP", pickedUpAt: now })
          .where(eq(orders.id, ord.id));

        const items = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, ord.id));

        let tableLabel: string | null = null;
        if (ord.tableId) {
          const [tbl] = await tx
            .select()
            .from(tables)
            .where(eq(tables.id, ord.tableId));
          tableLabel = tbl?.label ?? null;
        }

        const verifiedPayload: VerifiedPickupPayload = {
          orderId: ord.id,
          orderNumber: ord.orderNumber,
          tableLabel,
          orderType: ord.orderType,
          allergyTags: ord.allergyTags,
          notes: ord.notes,
          items: items.map((it) => ({
            name: it.itemNameSnapshot,
            qty: it.qty,
            modifiers: it.modifiersJson.map((m) => m.name),
          })),
          verifiedAt: now.toISOString(),
        };

        await tx.insert(orderEvents).values({
          orderId: ord.id,
          event: "PICKED_UP",
          staffId: staffUser.staffId,
          payload: verifiedPayload as unknown as Record<string, unknown>,
        });

        await enqueueOutboxEvents(tx, [
          {
            eventType: "order:pickup_verified",
            room: "kitchen",
            payload: verifiedPayload as unknown as Record<string, unknown>,
          },
          {
            eventType: "order:status_changed",
            room: `order:${ord.id}`,
            payload: {
              orderId: ord.id,
              orderNumber: ord.orderNumber,
              status: "PICKED_UP",
              pickedUpAt: now.toISOString(),
            },
          },
        ]);

        return { kind: "OK" as const, verified: verifiedPayload };
      });

      if (res.kind === "NOT_FOUND") {
        return reply.code(404).send({ error: "Invalid Pickup QR" });
      }
      if (res.kind === "ALREADY_PICKED_UP") {
        return reply
          .code(409)
          .send({ error: `Order #${res.orderNumber} was already picked up` });
      }
      if (res.kind === "NOT_READY") {
        return reply
          .code(409)
          .send({ error: `Order is not ready (status: ${res.status})` });
      }
      if (res.kind === "EXPIRED") {
        return reply.code(410).send({
          error: `Pickup QR for Order #${res.orderNumber} has expired (1 hour limit)`,
        });
      }

      await flushOutbox(db, getEmitter());
      return { ok: true, paymentVerified: true, order: res.verified };
    },
  );
}
