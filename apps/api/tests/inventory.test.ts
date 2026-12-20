import { randomUUID } from "node:crypto";
import {
  createDbConnection,
  dailyCounters,
  eq,
  ingredients,
  menuItems,
  modifiers,
  orders,
  runMigrations,
  seedDatabase,
  type DbConnection,
} from "@chef-and-me/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
  commitOrderStockDeduction,
  createOrderHolds,
  expandOrderRequirements,
  InsufficientStockError,
  releaseOrderHolds,
} from "../src/services/inventory-engine.js";
import { flushOutbox, type RealtimeEmitter } from "../src/services/outbox.js";

function createTestEmitter() {
  const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
  const emitter: RealtimeEmitter = {
    to(room: string) {
      return {
        emit(event: string, payload: unknown) {
          emitted.push({ room, event, payload });
        },
      };
    },
  };
  return { emitter, emitted };
}

describe("inventory engine & menu api", () => {
  let conn: DbConnection;

  beforeEach(async () => {
    conn = await createDbConnection("pglite://memory");
    await runMigrations(conn);
  });

  afterEach(async () => {
    await conn.close();
  });

  it("handles 100 concurrent hold attempts for 5 remaining portions with exactly 5 wins", async () => {
    const seed = await seedDatabase(conn.db);
    const doughId = seed.ingredientIds["Pizza Dough"]!;
    const pizzaId = seed.menuItemIds["Margherita Pizza"]!;
    const comboId = seed.menuItemIds["Pizza & Fries Combo"]!;

    // Set Pizza Dough stock to exactly 5.000
    await conn.db
      .update(ingredients)
      .set({ stockQty: "5.000" })
      .where(eq(ingredients.id, doughId));

    // Create 100 dummy pending orders so inventory_holds FK resolves
    const today = "2026-12-20";
    await conn.db
      .insert(dailyCounters)
      .values({ businessDate: today, lastOrderNumber: 100 })
      .onConflictDoNothing();

    const orderIds: string[] = [];
    for (let i = 1; i <= 100; i++) {
      const id = randomUUID();
      orderIds.push(id);
      await conn.db.insert(orders).values({
        id,
        orderNumber: i,
        businessDate: today,
        orderType: "PICKUP_ONLY",
        status: "PENDING_PAYMENT",
        subtotalPaise: 24900,
        taxPaise: 1245,
        totalPaise: 26145,
        checkoutIdempotencyKey: `idem-${i}`,
        customerToken: `cust-${i}`,
      });
    }

    const expiresAt = new Date(Date.now() + 5 * 60_000);
    const results = await Promise.allSettled(
      orderIds.map((orderId) =>
        conn.db.transaction(async (tx) => {
          const expanded = await expandOrderRequirements(tx, [
            { menuItemId: pizzaId, qty: 1, modifierIds: [] },
          ]);
          await createOrderHolds(
            tx,
            orderId,
            expanded.requiredIngredientsMilli,
            expiresAt,
          );
          return orderId;
        }),
      ),
    );

    const wins = results.filter((r) => r.status === "fulfilled");
    const losses = results.filter((r) => r.status === "rejected");

    expect(wins).toHaveLength(5);
    expect(losses).toHaveLength(95);
    for (const loss of losses) {
      expect(loss.reason).toBeInstanceOf(InsufficientStockError);
    }

    // Both Margherita Pizza AND Pizza & Fries Combo should now be marked unavailable!
    const [pizzaRow] = await conn.db
      .select()
      .from(menuItems)
      .where(eq(menuItems.id, pizzaId));
    const [comboRow] = await conn.db
      .select()
      .from(menuItems)
      .where(eq(menuItems.id, comboId));
    expect(pizzaRow?.isAvailable).toBe(false);
    expect(comboRow?.isAvailable).toBe(false);

    // Releasing one hold makes both Margherita Pizza AND Combo available again
    const firstWinId = (wins[0] as PromiseFulfilledResult<string>).value;
    await conn.db.transaction(async (tx) => {
      await releaseOrderHolds(tx, firstWinId);
    });

    const [pizzaAfterRelease] = await conn.db
      .select()
      .from(menuItems)
      .where(eq(menuItems.id, pizzaId));
    const [comboAfterRelease] = await conn.db
      .select()
      .from(menuItems)
      .where(eq(menuItems.id, comboId));
    expect(pizzaAfterRelease?.isAvailable).toBe(true);
    expect(comboAfterRelease?.isAvailable).toBe(true);
  });

  it("auto-disables modifiers and emits outbox availability events on stock deduction", async () => {
    const seed = await seedDatabase(conn.db);
    const oatMilkId = seed.ingredientIds["Oat Milk"]!;
    const latteId = seed.menuItemIds["Iced Latte"]!;
    const oatModId = seed.modifierIds["Switch to Oat Milk"]!;

    // Only 200ml oat milk left (exactly 1 portion)
    await conn.db
      .update(ingredients)
      .set({ stockQty: "200.000", lowStockThreshold: "200.000" })
      .where(eq(ingredients.id, oatMilkId));

    const orderId = randomUUID();
    await conn.db.insert(orders).values({
      id: orderId,
      orderNumber: 1,
      businessDate: "2026-12-20",
      orderType: "PICKUP_ONLY",
      status: "PENDING_PAYMENT",
      subtotalPaise: 18400,
      taxPaise: 920,
      totalPaise: 19320,
      checkoutIdempotencyKey: "idem-oat-1",
      customerToken: "cust-oat-1",
    });

    const { emitter, emitted } = createTestEmitter();
    await conn.db.transaction(async (tx) => {
      const expanded = await expandOrderRequirements(tx, [
        { menuItemId: latteId, qty: 1, modifierIds: [oatModId] },
      ]);
      await createOrderHolds(
        tx,
        orderId,
        expanded.requiredIngredientsMilli,
        new Date(Date.now() + 60_000),
      );
      await commitOrderStockDeduction(
        tx,
        orderId,
        expanded.requiredIngredientsMilli,
      );
    });
    await flushOutbox(conn.db, emitter);

    // Iced Latte (regular milk) should still be available, but Switch to Oat Milk disabled!
    const [latte] = await conn.db
      .select()
      .from(menuItems)
      .where(eq(menuItems.id, latteId));
    const [oatMod] = await conn.db
      .select()
      .from(modifiers)
      .where(eq(modifiers.id, oatModId));

    expect(latte?.isAvailable).toBe(true);
    expect(oatMod?.isAvailable).toBe(false);
    expect(emitted.some((e) => e.event === "inventory:low_stock")).toBe(true);
    expect(
      emitted.some((e) => e.event === "menu:availability_updated"),
    ).toBe(true);
  });

  it("serves GET /api/menu, enforces auth on /api/inventory, and supports restock & 86 override", async () => {
    const seed = await seedDatabase(conn.db);
    const { emitter } = createTestEmitter();
    const { app } = await buildApp({ db: conn.db, emitter });

    const menuRes = await app.inject({ method: "GET", url: "/api/menu" });
    expect(menuRes.statusCode).toBe(200);
    const menuBody = menuRes.json();
    expect(menuBody.items).toHaveLength(4);
    expect(menuBody.kitchenStatus).toBe("OPEN");

    // Unauthenticated inventory call must be 401
    const unauthInv = await app.inject({ method: "GET", url: "/api/inventory" });
    expect(unauthInv.statusCode).toBe(401);

    // KIOSK PIN (3333) must be forbidden on chef inventory (403)
    const kioskLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { pin: "3333", role: "KIOSK" },
    });
    expect(kioskLogin.statusCode).toBe(200);
    const kioskToken = kioskLogin.json().token as string;
    const kioskInv = await app.inject({
      method: "GET",
      url: "/api/inventory",
      headers: { authorization: `Bearer ${kioskToken}` },
    });
    expect(kioskInv.statusCode).toBe(403);

    // CHEF PIN (2222) succeeds and can toggle emergency 86 override & restock
    const chefLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { pin: "2222", role: "CHEF" },
    });
    expect(chefLogin.statusCode).toBe(200);
    const chefToken = chefLogin.json().token as string;

    const pizzaId = seed.menuItemIds["Margherita Pizza"]!;
    const comboId = seed.menuItemIds["Pizza & Fries Combo"]!;

    const overrideRes = await app.inject({
      method: "PATCH",
      url: `/api/kitchen/menu/${pizzaId}/override`,
      headers: { authorization: `Bearer ${chefToken}` },
      payload: { manualOverride: "FORCE_OFF" },
    });
    expect(overrideRes.statusCode).toBe(200);
    expect(overrideRes.json().item.isAvailable).toBe(false);

    // Combo containing 86'd pizza must also reflect unavailable
    const menuAfter86 = await app.inject({ method: "GET", url: "/api/menu" });
    const comboAfter86 = menuAfter86
      .json()
      .items.find((i: { id: string }) => i.id === comboId);
    expect(comboAfter86.isAvailable).toBe(false);

    // Restock Crispy Fries potato ingredient
    const friesIngId = seed.ingredientIds["Potato Fries"]!;
    const restockRes = await app.inject({
      method: "POST",
      url: "/api/inventory/movements",
      headers: { authorization: `Bearer ${chefToken}` },
      payload: {
        ingredientId: friesIngId,
        delta: 500,
        reason: "RESTOCK",
        note: "Morning delivery",
      },
    });
    expect(restockRes.statusCode).toBe(200);
    expect(restockRes.json().stockQty).toBe(3000);

    await app.close();
  });
});
