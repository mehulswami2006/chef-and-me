import {
  comboItems,
  eq,
  inArray,
  menuItems,
  modifiers,
  orders,
  restaurantSettings,
  type AppDb,
} from "@chef-and-me/db";
import { MenuOverrideSchema } from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import { requireRole } from "../lib/auth.js";
import { recalculateAvailability } from "../services/inventory-engine.js";
import { flushOutbox, type RealtimeEmitter } from "../services/outbox.js";

function parseTimeToMinutes(t: string): number {
  const [hh, mm] = t.split(":").map((p) => Number.parseInt(p, 10));
  return (hh || 0) * 60 + (mm || 0);
}

export function isWithinOrderingHours(
  openTime: string,
  closeTime: string,
  cutoffMins: number,
  timezone: string,
  now = new Date(),
): { isOpenNow: boolean; minutesUntilCutoff: number } {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const [hStr, mStr] = formatter.format(now).split(":");
  const nowMins =
    Number.parseInt(hStr ?? "0", 10) * 60 + Number.parseInt(mStr ?? "0", 10);

  const openMins = parseTimeToMinutes(openTime);
  const closeMins = parseTimeToMinutes(closeTime);
  const effectiveClose = closeMins - cutoffMins;

  const isOpen =
    openMins <= effectiveClose
      ? nowMins >= openMins && nowMins <= effectiveClose
      : nowMins >= openMins || nowMins <= effectiveClose;

  return {
    isOpenNow: isOpen,
    minutesUntilCutoff: Math.max(0, effectiveClose - nowMins),
  };
}

export function registerMenuRoutes(
  app: FastifyInstance,
  db: AppDb,
  getEmitter: () => RealtimeEmitter | null,
): void {
  app.get("/api/menu", async () => {
    const [settingsRows, allItems, allModifiers, allCombos, activeOrderRows] =
      await Promise.all([
        db.select().from(restaurantSettings).where(eq(restaurantSettings.id, 1)),
        db.select().from(menuItems),
        db.select().from(modifiers),
        db.select().from(comboItems),
        db
          .select({ id: orders.id })
          .from(orders)
          .where(inArray(orders.status, ["PAID", "PREPARING"])),
      ]);

    const settings = settingsRows[0];
    const modsByItem = new Map<string, typeof allModifiers>();
    for (const m of allModifiers) {
      const arr = modsByItem.get(m.menuItemId) ?? [];
      arr.push(m);
      modsByItem.set(m.menuItemId, arr);
    }

    const comboChildrenByItem = new Map<
      string,
      Array<{ childMenuItemId: string; qty: number }>
    >();
    for (const c of allCombos) {
      const arr = comboChildrenByItem.get(c.comboMenuItemId) ?? [];
      arr.push({ childMenuItemId: c.childMenuItemId, qty: c.qty });
      comboChildrenByItem.set(c.comboMenuItemId, arr);
    }

    const activeOrderCount = activeOrderRows.length;
    const busyThreshold = settings?.busyThresholdOrders ?? 12;

    const hoursInfo = settings
      ? isWithinOrderingHours(
          settings.openTime,
          settings.closeTime,
          settings.lastOrderCutoffMins,
          settings.timezone,
        )
      : { isOpenNow: true, minutesUntilCutoff: 60 };

    return {
      restaurantName: settings?.name ?? "Chef and Me",
      kitchenStatus: settings?.kitchenStatus ?? "OPEN",
      breakResumeAt: settings?.breakResumeAt ?? null,
      gstPercent: Number(settings?.gstPercent ?? "5.00"),
      isOpenNow: hoursInfo.isOpenNow && (settings?.kitchenStatus ?? "OPEN") === "OPEN",
      minutesUntilCutoff: hoursInfo.minutesUntilCutoff,
      activeOrderCount,
      busyWarning: activeOrderCount >= busyThreshold,
      items: allItems.map((item) => ({
        ...item,
        modifiers: modsByItem.get(item.id) ?? [],
        comboChildren: comboChildrenByItem.get(item.id) ?? [],
      })),
    };
  });

  app.patch(
    "/api/kitchen/menu/:id/override",
    { preHandler: [requireRole(["CHEF", "OWNER"])] },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const parsed = MenuOverrideSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.flatten() });
      }

      const result = await db.transaction(async (tx) => {
        const updated = await tx
          .update(menuItems)
          .set({ manualOverride: parsed.data.manualOverride })
          .where(eq(menuItems.id, id))
          .returning();

        if (updated.length === 0) {
          return null;
        }
        await recalculateAvailability(tx);
        return updated[0]!;
      });

      if (!result) {
        return reply.code(404).send({ error: "Menu item not found" });
      }

      await flushOutbox(db, getEmitter());
      const [fresh] = await db.select().from(menuItems).where(eq(menuItems.id, id));
      return { item: fresh };
    },
  );
}
