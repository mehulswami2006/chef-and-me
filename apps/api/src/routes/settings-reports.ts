import { randomBytes } from "node:crypto";
import {
  asc,
  eq,
  ingredients,
  lte,
  orders,
  restaurantSettings,
  tables,
  type AppDb,
} from "@chef-and-me/db";
import { UpdateSettingsSchema } from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { requireRole } from "../lib/auth.js";
import { getBusinessDate } from "./checkout.js";
import { enqueueOutboxEvents, flushOutbox, type RealtimeEmitter } from "../services/outbox.js";

const CreateTableSchema = z.object({
  label: z.string().trim().min(1).max(40),
  capacity: z.number().int().min(1).max(20),
});

const UpdateRoiSchema = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  w: z.number().positive(),
  h: z.number().positive(),
  emptyBaselineHash: z.string().optional(),
});

export function registerSettingsAndReportRoutes(
  app: FastifyInstance,
  db: AppDb,
  getEmitter: () => RealtimeEmitter | null,
): void {
  const chefGuard = requireRole(["CHEF", "OWNER"]);

  app.get("/api/settings", { preHandler: [chefGuard] }, async () => {
    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    return { settings: settings ?? null };
  });

  app.patch("/api/settings", { preHandler: [chefGuard] }, async (req, reply) => {
    const parsed = UpdateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const d = parsed.data;
    const updatePayload: Partial<typeof restaurantSettings.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (d.name !== undefined) updatePayload.name = d.name;
    if (d.timezone !== undefined) updatePayload.timezone = d.timezone;
    if (d.openTime !== undefined) updatePayload.openTime = d.openTime;
    if (d.closeTime !== undefined) updatePayload.closeTime = d.closeTime;
    if (d.lastOrderCutoffMins !== undefined)
      updatePayload.lastOrderCutoffMins = d.lastOrderCutoffMins;
    if (d.gstPercent !== undefined)
      updatePayload.gstPercent = d.gstPercent.toFixed(2);
    if (d.upiId !== undefined) updatePayload.upiId = d.upiId;
    if (d.qrImageUrl !== undefined) updatePayload.qrImageUrl = d.qrImageUrl;
    if (d.chefDeviceCount !== undefined)
      updatePayload.chefDeviceCount = d.chefDeviceCount;
    if (d.busyThresholdOrders !== undefined)
      updatePayload.busyThresholdOrders = d.busyThresholdOrders;
    if (d.bookingSlotMins !== undefined)
      updatePayload.bookingSlotMins = d.bookingSlotMins;
    if (d.noShowGraceMins !== undefined)
      updatePayload.noShowGraceMins = d.noShowGraceMins;
    if (d.paymentHoldMins !== undefined)
      updatePayload.paymentHoldMins = d.paymentHoldMins;
    if (d.pickupQrExpiryMins !== undefined)
      updatePayload.pickupQrExpiryMins = d.pickupQrExpiryMins;
    if (d.nfcEnabled !== undefined) updatePayload.nfcEnabled = d.nfcEnabled;
    if (d.lateFeePaise !== undefined) updatePayload.lateFeePaise = d.lateFeePaise;
    if (d.lateFeeResponseMins !== undefined)
      updatePayload.lateFeeResponseMins = d.lateFeeResponseMins;
    if (d.lateExtensionMins !== undefined)
      updatePayload.lateExtensionMins = d.lateExtensionMins;
    if (d.cameraDetectionEnabled !== undefined)
      updatePayload.cameraDetectionEnabled = d.cameraDetectionEnabled;
    if (d.cameraEmptyConfirmSecs !== undefined)
      updatePayload.cameraEmptyConfirmSecs = d.cameraEmptyConfirmSecs;
    if (d.vacancyPromptTimeoutMins !== undefined)
      updatePayload.vacancyPromptTimeoutMins = d.vacancyPromptTimeoutMins;

    const [updated] = await db
      .update(restaurantSettings)
      .set(updatePayload)
      .where(eq(restaurantSettings.id, 1))
      .returning();

    if (d.chefDeviceCount !== undefined || d.nfcEnabled !== undefined) {
      await enqueueOutboxEvents(db, [
        {
          eventType: "settings:updated",
          room: "kitchen",
          payload: {
            chefDeviceCount: updated?.chefDeviceCount ?? 1,
            nfcEnabled: updated?.nfcEnabled ?? true,
            cameraDetectionEnabled: updated?.cameraDetectionEnabled ?? false,
          },
        },
      ]);
      await flushOutbox(db, getEmitter());
    }

    return { settings: updated };
  });

  app.get("/api/tables", { preHandler: [chefGuard] }, async () => {
    const allTables = await db.select().from(tables).orderBy(asc(tables.label));
    const baseUrl = process.env.PUBLIC_BASE_URL ?? "http://localhost:5173";

    const enriched = await Promise.all(
      allTables.map(async (t) => {
        const tableUrl = `${baseUrl}/?table=${t.id}&qr=${t.qrToken}`;
        const nfcUrl = `${baseUrl}/t/${t.id}?nfc=${t.nfcToken}`;
        const qrDataUrl = await QRCode.toDataURL(tableUrl, {
          margin: 1,
          width: 220,
        });
        return {
          ...t,
          tableUrl,
          nfcUrl,
          qrDataUrl,
        };
      }),
    );
    return { tables: enriched };
  });

  app.post("/api/tables", { preHandler: [chefGuard] }, async (req, reply) => {
    const parsed = CreateTableSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const [created] = await db
      .insert(tables)
      .values({
        label: parsed.data.label,
        capacity: parsed.data.capacity,
        qrToken: `qr_${randomBytes(10).toString("hex")}`,
        nfcToken: `nfc_${randomBytes(10).toString("hex")}`,
      })
      .returning();
    return reply.code(201).send({ table: created });
  });

  app.post(
    "/api/tables/:id/rotate-tokens",
    { preHandler: [chefGuard] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const [updated] = await db
        .update(tables)
        .set({
          qrToken: `qr_${randomBytes(10).toString("hex")}`,
          nfcToken: `nfc_${randomBytes(10).toString("hex")}`,
        })
        .where(eq(tables.id, id))
        .returning();
      if (!updated) {
        return reply.code(404).send({ error: "Table not found" });
      }
      return { table: updated };
    },
  );

  app.patch(
    "/api/tables/:id/roi",
    { preHandler: [chefGuard] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const parsed = UpdateRoiSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }
      const [updated] = await db
        .update(tables)
        .set({ cameraRoiJson: parsed.data })
        .where(eq(tables.id, id))
        .returning();
      if (!updated) {
        return reply.code(404).send({ error: "Table not found" });
      }
      return { table: updated };
    },
  );

  app.get("/api/reports/daily", { preHandler: [chefGuard] }, async (req, reply) => {
    const q = req.query as { date?: string; format?: string };
    const [settings] = await db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    const targetDate =
      q.date ?? getBusinessDate(settings?.timezone ?? "Asia/Kolkata");

    const [dayOrders, restockRows] = await Promise.all([
      db.select().from(orders).where(eq(orders.businessDate, targetDate)),
      db
        .select()
        .from(ingredients)
        .where(lte(ingredients.stockQty, ingredients.lowStockThreshold))
        .orderBy(asc(ingredients.name)),
    ]);

    const paidOrders = dayOrders.filter((o) => o.paidAt !== null);
    const pickedUpCount = dayOrders.filter(
      (o) => o.status === "PICKED_UP",
    ).length;
    const expiredUnclaimedCount = dayOrders.filter(
      (o) => o.status === "EXPIRED" && o.paidAt !== null,
    ).length;

    const subtotalPaise = paidOrders.reduce((s, o) => s + o.subtotalPaise, 0);
    const taxPaise = paidOrders.reduce((s, o) => s + o.taxPaise, 0);
    const totalRevenuePaise = paidOrders.reduce((s, o) => s + o.totalPaise, 0);

    const summary = {
      businessDate: targetDate,
      paidOrderCount: paidOrders.length,
      pickedUpCount,
      expiredUnclaimedCount,
      subtotalPaise,
      taxPaise,
      totalRevenuePaise,
      restockNeeded: restockRows.map((i) => ({
        id: i.id,
        name: i.name,
        baseUnit: i.baseUnit,
        stockQty: Number(i.stockQty),
        lowStockThreshold: Number(i.lowStockThreshold),
      })),
    };

    if (q.format === "csv") {
      const lines = [
        "Section,Key,Value,Unit",
        `Summary,Business Date,${summary.businessDate},`,
        `Summary,Paid Orders,${summary.paidOrderCount},orders`,
        `Summary,Picked Up Orders,${summary.pickedUpCount},orders`,
        `Summary,Expired Unclaimed Paid Orders,${summary.expiredUnclaimedCount},orders`,
        `Summary,Subtotal INR,${(summary.subtotalPaise / 100).toFixed(2)},INR`,
        `Summary,GST INR,${(summary.taxPaise / 100).toFixed(2)},INR`,
        `Summary,Total Revenue INR,${(summary.totalRevenuePaise / 100).toFixed(2)},INR`,
        ...summary.restockNeeded.map(
          (r) =>
            `Restock,${r.name},${r.stockQty} (threshold ${r.lowStockThreshold}),${r.baseUnit}`,
        ),
      ];
      return reply
        .header("content-type", "text/csv; charset=utf-8")
        .header(
          "content-disposition",
          `attachment; filename="chef-and-me-${targetDate}.csv"`,
        )
        .send(lines.join("\n"));
    }

    return summary;
  });
}
