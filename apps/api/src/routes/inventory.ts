import {
  asc,
  desc,
  eq,
  ingredients,
  menuItems,
  recipes,
  stockMovements,
  type AppDb,
} from "@chef-and-me/db";
import { StockMovementSchema, StockTakeSchema } from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireRole } from "../lib/auth.js";
import {
  adjustIngredientStock,
  InvalidOrderInputError,
  performStockTake,
  recalculateAvailability,
} from "../services/inventory-engine.js";
import { flushOutbox, type RealtimeEmitter } from "../services/outbox.js";

const CreateIngredientSchema = z.object({
  name: z.string().trim().min(1).max(100),
  baseUnit: z.enum(["g", "ml", "pcs"]),
  stockQty: z.number().nonnegative().default(0),
  lowStockThreshold: z.number().nonnegative().default(0),
});

const UpdateRecipeSchema = z.object({
  menuItemId: z.string().uuid(),
  lines: z.array(
    z.object({
      ingredientId: z.string().uuid(),
      qtyRequired: z.number().positive(),
    }),
  ),
});

export function registerInventoryRoutes(
  app: FastifyInstance,
  db: AppDb,
  getEmitter: () => RealtimeEmitter | null,
): void {
  const guard = requireRole(["CHEF", "OWNER"]);

  app.get("/api/inventory", { preHandler: [guard] }, async () => {
    const [ings, movements, items, allRecipes] = await Promise.all([
      db.select().from(ingredients).orderBy(asc(ingredients.name)),
      db
        .select()
        .from(stockMovements)
        .orderBy(desc(stockMovements.createdAt))
        .limit(50),
      db.select().from(menuItems).orderBy(asc(menuItems.name)),
      db.select().from(recipes),
    ]);
    return {
      ingredients: ings,
      recentMovements: movements,
      menuItems: items,
      recipes: allRecipes,
    };
  });

  app.post("/api/inventory/ingredients", { preHandler: [guard] }, async (req, reply) => {
    const parsed = CreateIngredientSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    const [created] = await db
      .insert(ingredients)
      .values({
        name: parsed.data.name,
        baseUnit: parsed.data.baseUnit,
        stockQty: parsed.data.stockQty.toFixed(3),
        lowStockThreshold: parsed.data.lowStockThreshold.toFixed(3),
      })
      .returning();
    return reply.code(201).send({ ingredient: created });
  });

  app.post("/api/inventory/movements", { preHandler: [guard] }, async (req, reply) => {
    const parsed = StockMovementSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const result = await db.transaction(async (tx) =>
        adjustIngredientStock(tx, parsed.data),
      );
      await flushOutbox(db, getEmitter());
      return result;
    } catch (err) {
      if (err instanceof InvalidOrderInputError) {
        return reply.code(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post("/api/inventory/stock-take", { preHandler: [guard] }, async (req, reply) => {
    const parsed = StockTakeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }
    try {
      const varianceReport = await db.transaction(async (tx) =>
        performStockTake(tx, parsed.data.counts),
      );
      await flushOutbox(db, getEmitter());
      return { varianceReport };
    } catch (err) {
      if (err instanceof InvalidOrderInputError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.put("/api/inventory/recipes", { preHandler: [guard] }, async (req, reply) => {
    const parsed = UpdateRecipeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    await db.transaction(async (tx) => {
      await tx
        .delete(recipes)
        .where(eq(recipes.menuItemId, parsed.data.menuItemId));

      if (parsed.data.lines.length > 0) {
        await tx.insert(recipes).values(
          parsed.data.lines.map((l) => ({
            menuItemId: parsed.data.menuItemId,
            ingredientId: l.ingredientId,
            qtyRequired: l.qtyRequired.toFixed(3),
          })),
        );
      }
      await recalculateAvailability(tx);
    });

    await flushOutbox(db, getEmitter());
    return { ok: true };
  });
}
