import {
  asc,
  comboItems,
  eq,
  gt,
  inArray,
  ingredients,
  inventoryHolds,
  menuItems,
  modifierRecipes,
  modifiers,
  recipes,
  sql,
  stockMovements,
  type AppDb,
} from "@chef-and-me/db";
import type { StockMovementReason } from "@chef-and-me/shared";
import { enqueueOutboxEvents, type OutboxInput } from "./outbox.js";

export class InsufficientStockError extends Error {
  readonly statusCode = 409;
  constructor(
    public readonly ingredientId: string,
    public readonly ingredientName: string,
    public readonly needed: number,
    public readonly available: number,
  ) {
    super(
      `Insufficient stock for ${ingredientName}: needed ${needed}, available ${available}`,
    );
  }
}

export class ItemUnavailableError extends Error {
  readonly statusCode = 409;
  constructor(
    public readonly menuItemId: string,
    public readonly itemName: string,
  ) {
    super(`${itemName} is currently unavailable`);
  }
}

export class InvalidOrderInputError extends Error {
  readonly statusCode = 400;
}

export class StockLostAfterExpiryError extends Error {
  readonly statusCode = 409;
  constructor(message = "Stock is no longer available after hold expiry") {
    super(message);
  }
}

function toMilli(val: string | number): number {
  const num = typeof val === "number" ? val : Number.parseFloat(val);
  return Math.round(num * 1000);
}

function fromMilli(milli: number): string {
  return (milli / 1000).toFixed(3);
}

export interface RequestedOrderLine {
  menuItemId: string;
  qty: number;
  modifierIds: string[];
}

export interface ExpandedOrderCalculation {
  requiredIngredientsMilli: Map<string, number>;
  subtotalPaise: number;
  lineSnapshots: Array<{
    menuItemId: string;
    itemNameSnapshot: string;
    qty: number;
    unitPricePaise: number;
    modifiersJson: Array<{ id: string; name: string; pricePaise: number }>;
  }>;
}

/**
 * Expands regular dishes, combo meals, and selected modifiers into exact
 * required ingredient quantities (in milli-units to avoid float drift).
 */
export async function expandOrderRequirements(
  tx: AppDb,
  lines: RequestedOrderLine[],
): Promise<ExpandedOrderCalculation> {
  const allMenu = await tx.select().from(menuItems);
  const menuMap = new Map(allMenu.map((m) => [m.id, m]));

  const allCombos = await tx.select().from(comboItems);
  const comboMap = new Map<string, Array<{ childMenuItemId: string; qty: number }>>();
  for (const c of allCombos) {
    const arr = comboMap.get(c.comboMenuItemId) ?? [];
    arr.push({ childMenuItemId: c.childMenuItemId, qty: c.qty });
    comboMap.set(c.comboMenuItemId, arr);
  }

  const allRecipes = await tx.select().from(recipes);
  const recipeMap = new Map<string, Array<{ ingredientId: string; qtyMilli: number }>>();
  for (const r of allRecipes) {
    const arr = recipeMap.get(r.menuItemId) ?? [];
    arr.push({ ingredientId: r.ingredientId, qtyMilli: toMilli(r.qtyRequired) });
    recipeMap.set(r.menuItemId, arr);
  }

  const allModifiers = await tx.select().from(modifiers);
  const modMap = new Map(allModifiers.map((m) => [m.id, m]));

  const allModRecipes = await tx.select().from(modifierRecipes);
  const modRecipeMap = new Map<string, Array<{ ingredientId: string; qtyMilli: number }>>();
  for (const mr of allModRecipes) {
    const arr = modRecipeMap.get(mr.modifierId) ?? [];
    arr.push({ ingredientId: mr.ingredientId, qtyMilli: toMilli(mr.qtyRequired) });
    modRecipeMap.set(mr.modifierId, arr);
  }

  const requiredIngredientsMilli = new Map<string, number>();
  let subtotalPaise = 0;
  const lineSnapshots: ExpandedOrderCalculation["lineSnapshots"] = [];

  const addIng = (ingredientId: string, qtyMilli: number) => {
    requiredIngredientsMilli.set(
      ingredientId,
      (requiredIngredientsMilli.get(ingredientId) ?? 0) + qtyMilli,
    );
  };

  for (const line of lines) {
    const item = menuMap.get(line.menuItemId);
    if (!item) {
      throw new InvalidOrderInputError(`Unknown menu item: ${line.menuItemId}`);
    }
    if (item.manualOverride === "FORCE_OFF") {
      throw new ItemUnavailableError(item.id, item.name);
    }

    if (item.isCombo) {
      const children = comboMap.get(item.id) ?? [];
      if (children.length === 0) {
        throw new ItemUnavailableError(item.id, item.name);
      }
      for (const childLink of children) {
        const child = menuMap.get(childLink.childMenuItemId);
        if (!child || child.manualOverride === "FORCE_OFF") {
          throw new ItemUnavailableError(item.id, item.name);
        }
        const childRecipes = recipeMap.get(child.id) ?? [];
        for (const r of childRecipes) {
          addIng(r.ingredientId, r.qtyMilli * childLink.qty * line.qty);
        }
      }
    } else {
      const itemRecipes = recipeMap.get(item.id) ?? [];
      for (const r of itemRecipes) {
        addIng(r.ingredientId, r.qtyMilli * line.qty);
      }
    }

    let unitModifiersPaise = 0;
    const modifiersJson: Array<{ id: string; name: string; pricePaise: number }> = [];
    for (const modId of line.modifierIds) {
      const mod = modMap.get(modId);
      if (!mod || mod.menuItemId !== item.id) {
        throw new InvalidOrderInputError(`Invalid modifier ${modId} for item ${item.name}`);
      }
      unitModifiersPaise += mod.pricePaise;
      modifiersJson.push({ id: mod.id, name: mod.name, pricePaise: mod.pricePaise });
      for (const mr of modRecipeMap.get(mod.id) ?? []) {
        addIng(mr.ingredientId, mr.qtyMilli * line.qty);
      }
    }

    const effectiveUnitPaise = item.pricePaise + unitModifiersPaise;
    subtotalPaise += effectiveUnitPaise * line.qty;
    lineSnapshots.push({
      menuItemId: item.id,
      itemNameSnapshot: item.name,
      qty: line.qty,
      unitPricePaise: effectiveUnitPaise,
      modifiersJson,
    });
  }

  return { requiredIngredientsMilli, subtotalPaise, lineSnapshots };
}

/**
 * Locks required ingredient rows in ascending UUID order to guarantee
 * deadlock-free concurrent transactions.
 */
export async function lockIngredientsInSortedOrder(
  tx: AppDb,
  ingredientIds: string[],
) {
  const uniqueSorted = [...new Set(ingredientIds)].sort((a, b) =>
    a.localeCompare(b),
  );
  if (uniqueSorted.length === 0) return [];
  return tx
    .select()
    .from(ingredients)
    .where(inArray(ingredients.id, uniqueSorted))
    .orderBy(asc(ingredients.id))
    .for("update");
}

async function getActiveHoldsByIngredientMilli(
  tx: AppDb,
  ingredientIds?: string[],
): Promise<Map<string, number>> {
  const now = new Date();
  const rows =
    ingredientIds && ingredientIds.length > 0
      ? await tx
          .select()
          .from(inventoryHolds)
          .where(
            sql`${inventoryHolds.expiresAt} > ${now} AND ${inArray(inventoryHolds.ingredientId, ingredientIds)}`,
          )
      : await tx
          .select()
          .from(inventoryHolds)
          .where(gt(inventoryHolds.expiresAt, now));

  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.ingredientId, (map.get(row.ingredientId) ?? 0) + toMilli(row.qty));
  }
  return map;
}

/**
 * Recomputes is_available for all modifiers, regular dishes, and combos based
 * on current (stock_qty - active_holds) and manual_override. Emits outbox
 * events for every changed item.
 */
export async function recalculateAvailability(tx: AppDb): Promise<{
  changedItemIds: string[];
  changedModifierIds: string[];
}> {
  const [allIngredients, holdsByIng, allMenu, allRecipes, allMods, allModRecipes, allCombos] =
    await Promise.all([
      tx.select().from(ingredients),
      getActiveHoldsByIngredientMilli(tx),
      tx.select().from(menuItems),
      tx.select().from(recipes),
      tx.select().from(modifiers),
      tx.select().from(modifierRecipes),
      tx.select().from(comboItems),
    ]);

  const netMilli = new Map<string, number>();
  for (const ing of allIngredients) {
    const stock = toMilli(ing.stockQty);
    const held = holdsByIng.get(ing.id) ?? 0;
    netMilli.set(ing.id, Math.max(0, stock - held));
  }

  const recipeByItem = new Map<string, Array<{ ingredientId: string; qtyMilli: number }>>();
  for (const r of allRecipes) {
    const arr = recipeByItem.get(r.menuItemId) ?? [];
    arr.push({ ingredientId: r.ingredientId, qtyMilli: toMilli(r.qtyRequired) });
    recipeByItem.set(r.menuItemId, arr);
  }

  const modRecipeByMod = new Map<string, Array<{ ingredientId: string; qtyMilli: number }>>();
  for (const mr of allModRecipes) {
    const arr = modRecipeByMod.get(mr.modifierId) ?? [];
    arr.push({ ingredientId: mr.ingredientId, qtyMilli: toMilli(mr.qtyRequired) });
    modRecipeByMod.set(mr.modifierId, arr);
  }

  const comboByItem = new Map<string, Array<{ childMenuItemId: string; qty: number }>>();
  for (const c of allCombos) {
    const arr = comboByItem.get(c.comboMenuItemId) ?? [];
    arr.push({ childMenuItemId: c.childMenuItemId, qty: c.qty });
    comboByItem.set(c.comboMenuItemId, arr);
  }

  const changedModifierIds: string[] = [];
  const nextModAvailable = new Map<string, boolean>();
  for (const mod of allMods) {
    const reqs = modRecipeByMod.get(mod.id) ?? [];
    const available = reqs.every(
      (r) => (netMilli.get(r.ingredientId) ?? 0) >= r.qtyMilli,
    );
    nextModAvailable.set(mod.id, available);
    if (available !== mod.isAvailable) {
      await tx
        .update(modifiers)
        .set({ isAvailable: available })
        .where(eq(modifiers.id, mod.id));
      changedModifierIds.push(mod.id);
    }
  }

  const menuById = new Map(allMenu.map((m) => [m.id, m]));
  const modsByMenu = new Map<string, string[]>();
  for (const mod of allMods) {
    if (!nextModAvailable.get(mod.id)) {
      const arr = modsByMenu.get(mod.menuItemId) ?? [];
      arr.push(mod.id);
      modsByMenu.set(mod.menuItemId, arr);
    }
  }

  const changedItemIds: string[] = [];
  const outboxEvents: OutboxInput[] = [];

  for (const item of allMenu) {
    let available = item.manualOverride !== "FORCE_OFF";

    if (available) {
      if (item.isCombo) {
        const children = comboByItem.get(item.id) ?? [];
        if (children.length === 0) {
          available = false;
        } else {
          const totalNeeded = new Map<string, number>();
          for (const childLink of children) {
            const child = menuById.get(childLink.childMenuItemId);
            if (!child || child.manualOverride === "FORCE_OFF") {
              available = false;
              break;
            }
            for (const r of recipeByItem.get(child.id) ?? []) {
              totalNeeded.set(
                r.ingredientId,
                (totalNeeded.get(r.ingredientId) ?? 0) + r.qtyMilli * childLink.qty,
              );
            }
          }
          if (available) {
            for (const [ingId, needed] of totalNeeded.entries()) {
              if ((netMilli.get(ingId) ?? 0) < needed) {
                available = false;
                break;
              }
            }
          }
        }
      } else {
        const reqs = recipeByItem.get(item.id) ?? [];
        available = reqs.every(
          (r) => (netMilli.get(r.ingredientId) ?? 0) >= r.qtyMilli,
        );
      }
    }

    const itemModsChanged = allMods.some(
      (m) => m.menuItemId === item.id && changedModifierIds.includes(m.id),
    );

    if (available !== item.isAvailable) {
      await tx
        .update(menuItems)
        .set({ isAvailable: available })
        .where(eq(menuItems.id, item.id));
      changedItemIds.push(item.id);
    }

    if (available !== item.isAvailable || itemModsChanged) {
      outboxEvents.push({
        eventType: "menu:availability_updated",
        room: "menu-public",
        payload: {
          itemId: item.id,
          isAvailable: available,
          disabledModifiers: modsByMenu.get(item.id) ?? [],
        },
      });
    }
  }

  await enqueueOutboxEvents(tx, outboxEvents);
  return { changedItemIds, changedModifierIds };
}

/**
 * Atomically locks ingredients in sorted order, verifies net available stock,
 * creates short-lived inventory_holds, and updates menu availability.
 */
export async function createOrderHolds(
  tx: AppDb,
  orderId: string,
  requiredIngredientsMilli: Map<string, number>,
  expiresAt: Date,
): Promise<void> {
  const ingIds = [...requiredIngredientsMilli.keys()];
  if (ingIds.length === 0) return;

  const locked = await lockIngredientsInSortedOrder(tx, ingIds);
  const holdsByIng = await getActiveHoldsByIngredientMilli(tx, ingIds);

  for (const ing of locked) {
    const needed = requiredIngredientsMilli.get(ing.id) ?? 0;
    const stock = toMilli(ing.stockQty);
    const held = holdsByIng.get(ing.id) ?? 0;
    const netAvailable = stock - held;

    if (netAvailable < needed) {
      throw new InsufficientStockError(
        ing.id,
        ing.name,
        needed / 1000,
        Math.max(0, netAvailable) / 1000,
      );
    }
  }

  await tx.insert(inventoryHolds).values(
    ingIds.map((ingredientId) => ({
      orderId,
      ingredientId,
      qty: fromMilli(requiredIngredientsMilli.get(ingredientId) ?? 0),
      expiresAt,
    })),
  );

  await recalculateAvailability(tx);
}

/**
 * Converts active holds for an order into permanent stock deductions.
 * If holds already expired before confirmation, re-checks unheld stock inside
 * the lock and throws StockLostAfterExpiryError if taken by another order.
 */
export async function commitOrderStockDeduction(
  tx: AppDb,
  orderId: string,
  fallbackRequiredMilli: Map<string, number>,
): Promise<void> {
  const existingHolds = await tx
    .select()
    .from(inventoryHolds)
    .where(eq(inventoryHolds.orderId, orderId));

  const now = new Date();
  const hasValidHolds =
    existingHolds.length > 0 &&
    existingHolds.every((h) => h.expiresAt.getTime() > now.getTime());

  const deductMap = new Map<string, number>();
  if (existingHolds.length > 0 && hasValidHolds) {
    for (const h of existingHolds) {
      deductMap.set(h.ingredientId, (deductMap.get(h.ingredientId) ?? 0) + toMilli(h.qty));
    }
  } else {
    for (const [k, v] of fallbackRequiredMilli.entries()) {
      deductMap.set(k, v);
    }
  }

  const ingIds = [...deductMap.keys()];
  if (ingIds.length === 0) return;

  const locked = await lockIngredientsInSortedOrder(tx, ingIds);

  // Exclude this order's expired holds when checking net available
  const activeHolds = await tx
    .select()
    .from(inventoryHolds)
    .where(
      sql`${inventoryHolds.expiresAt} > ${now} AND ${inventoryHolds.orderId} <> ${orderId} AND ${inArray(inventoryHolds.ingredientId, ingIds)}`,
    );
  const otherHoldsMap = new Map<string, number>();
  for (const h of activeHolds) {
    otherHoldsMap.set(
      h.ingredientId,
      (otherHoldsMap.get(h.ingredientId) ?? 0) + toMilli(h.qty),
    );
  }

  const lowStockEvents: OutboxInput[] = [];

  for (const ing of locked) {
    const needed = deductMap.get(ing.id) ?? 0;
    const stock = toMilli(ing.stockQty);
    const otherHeld = otherHoldsMap.get(ing.id) ?? 0;
    if (stock - otherHeld < needed) {
      throw new StockLostAfterExpiryError(
        `Insufficient stock for ${ing.name} after hold expired`,
      );
    }

    const nextStock = stock - needed;
    await tx
      .update(ingredients)
      .set({ stockQty: fromMilli(nextStock) })
      .where(eq(ingredients.id, ing.id));

    await tx.insert(stockMovements).values({
      ingredientId: ing.id,
      delta: fromMilli(-needed),
      reason: "ORDER",
      refId: orderId,
      note: "Order confirmed",
    });

    if (nextStock <= toMilli(ing.lowStockThreshold)) {
      lowStockEvents.push({
        eventType: "inventory:low_stock",
        room: "kitchen",
        payload: {
          ingredientId: ing.id,
          name: ing.name,
          stockQty: nextStock / 1000,
          threshold: toMilli(ing.lowStockThreshold) / 1000,
          baseUnit: ing.baseUnit,
        },
      });
    }
  }

  if (existingHolds.length > 0) {
    await tx.delete(inventoryHolds).where(eq(inventoryHolds.orderId, orderId));
  }

  await enqueueOutboxEvents(tx, lowStockEvents);
  await recalculateAvailability(tx);
}

export async function releaseOrderHolds(
  tx: AppDb,
  orderId: string,
): Promise<void> {
  const deleted = await tx
    .delete(inventoryHolds)
    .where(eq(inventoryHolds.orderId, orderId))
    .returning();

  if (deleted.length > 0) {
    await recalculateAvailability(tx);
  }
}

export async function adjustIngredientStock(
  tx: AppDb,
  params: {
    ingredientId: string;
    delta: number;
    reason: StockMovementReason;
    refId?: string;
    note?: string;
  },
): Promise<{ stockQty: number; lowStock: boolean }> {
  const [ing] = await lockIngredientsInSortedOrder(tx, [params.ingredientId]);
  if (!ing) {
    throw new InvalidOrderInputError("Ingredient not found");
  }

  const nextMilli = Math.max(0, toMilli(ing.stockQty) + toMilli(params.delta));
  await tx
    .update(ingredients)
    .set({ stockQty: fromMilli(nextMilli) })
    .where(eq(ingredients.id, ing.id));

  await tx.insert(stockMovements).values({
    ingredientId: ing.id,
    delta: fromMilli(toMilli(params.delta)),
    reason: params.reason,
    refId: params.refId ?? null,
    note: params.note ?? null,
  });

  const lowStock = nextMilli <= toMilli(ing.lowStockThreshold);
  if (lowStock) {
    await enqueueOutboxEvents(tx, [
      {
        eventType: "inventory:low_stock",
        room: "kitchen",
        payload: {
          ingredientId: ing.id,
          name: ing.name,
          stockQty: nextMilli / 1000,
          threshold: toMilli(ing.lowStockThreshold) / 1000,
          baseUnit: ing.baseUnit,
        },
      },
    ]);
  }

  await recalculateAvailability(tx);
  return { stockQty: nextMilli / 1000, lowStock };
}

export async function performStockTake(
  tx: AppDb,
  counts: Array<{ ingredientId: string; physicalQty: number }>,
): Promise<Array<{ ingredientId: string; name: string; variance: number; newQty: number }>> {
  const ingIds = counts.map((c) => c.ingredientId);
  const locked = await lockIngredientsInSortedOrder(tx, ingIds);
  const byId = new Map(locked.map((i) => [i.id, i]));
  const results: Array<{
    ingredientId: string;
    name: string;
    variance: number;
    newQty: number;
  }> = [];

  for (const count of counts) {
    const ing = byId.get(count.ingredientId);
    if (!ing) {
      throw new InvalidOrderInputError(`Unknown ingredient: ${count.ingredientId}`);
    }
    const prevMilli = toMilli(ing.stockQty);
    const physicalMilli = toMilli(count.physicalQty);
    const varianceMilli = physicalMilli - prevMilli;

    if (varianceMilli !== 0) {
      await tx
        .update(ingredients)
        .set({ stockQty: fromMilli(physicalMilli) })
        .where(eq(ingredients.id, ing.id));

      await tx.insert(stockMovements).values({
        ingredientId: ing.id,
        delta: fromMilli(varianceMilli),
        reason: "ADJUSTMENT",
        note: "Daily stock-take",
      });
    }

    results.push({
      ingredientId: ing.id,
      name: ing.name,
      variance: varianceMilli / 1000,
      newQty: physicalMilli / 1000,
    });
  }

  await recalculateAvailability(tx);
  return results;
}
