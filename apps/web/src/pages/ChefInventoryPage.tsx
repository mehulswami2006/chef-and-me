import { AlertTriangle, ClipboardCheck, Minus, Plus, Power } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChefNav } from "../components/ChefNav";
import { apiFetch, ApiError, formatRupees } from "../lib/api";

interface IngredientRow {
  id: string;
  name: string;
  baseUnit: "g" | "ml" | "pcs";
  stockQty: string;
  lowStockThreshold: string;
}

interface MenuItemRow {
  id: string;
  category: string;
  name: string;
  pricePaise: number;
  isCombo: boolean;
  isAvailable: boolean;
  manualOverride: "AUTO" | "FORCE_OFF";
}

interface StockMovementRow {
  id: string;
  ingredientId: string;
  delta: string;
  reason: string;
  note: string | null;
  createdAt: string;
}

interface InventoryPayload {
  ingredients: IngredientRow[];
  recentMovements: StockMovementRow[];
  menuItems: MenuItemRow[];
}

export function ChefInventoryPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<InventoryPayload | null>(null);
  const [stockTakeMode, setStockTakeMode] = useState(false);
  const [physicalCounts, setPhysicalCounts] = useState<Record<string, string>>(
    {},
  );
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<InventoryPayload>("/api/inventory");
      setData(res);
      const initial: Record<string, string> = {};
      for (const ing of res.ingredients) {
        initial[ing.id] = String(Number(ing.stockQty));
      }
      setPhysicalCounts(initial);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        navigate("/staff/login");
      }
    }
  }, [navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyMovement = async (
    ingredientId: string,
    delta: number,
    reason: "RESTOCK" | "WASTE",
  ) => {
    setFeedback(null);
    await apiFetch("/api/inventory/movements", {
      method: "POST",
      body: JSON.stringify({ ingredientId, delta, reason }),
    });
    setFeedback(`${reason === "RESTOCK" ? "Restocked" : "Logged waste"} successfully.`);
    await load();
  };

  const submitStockTake = async () => {
    if (!data) return;
    const counts = data.ingredients.map((i) => ({
      ingredientId: i.id,
      physicalQty: Math.max(0, Number.parseFloat(physicalCounts[i.id] ?? "0") || 0),
    }));
    await apiFetch("/api/inventory/stock-take", {
      method: "POST",
      body: JSON.stringify({ counts }),
    });
    setStockTakeMode(false);
    setFeedback("Daily physical stock-take recorded and availability recalculated.");
    await load();
  };

  const toggleOverride = async (item: MenuItemRow) => {
    const next = item.manualOverride === "FORCE_OFF" ? "AUTO" : "FORCE_OFF";
    await apiFetch(`/api/kitchen/menu/${item.id}/override`, {
      method: "PATCH",
      body: JSON.stringify({ manualOverride: next }),
    });
    await load();
  };

  return (
    <div className="min-h-screen bg-slate-950 pb-12">
      <ChefNav />
      <main className="mx-auto max-w-7xl space-y-8 px-4 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-white">
              Automated Inventory &amp; Menu 86
            </h1>
            <p className="text-sm text-slate-400">
              Dishes, modifiers, and combos auto-update whenever ingredients change.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setStockTakeMode((s) => !s)}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-800 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-700"
          >
            <ClipboardCheck className="h-4 w-4 text-orange-400" />
            {stockTakeMode ? "Cancel Stock-Take" : "Daily Stock-Take"}
          </button>
        </div>

        {feedback && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-300">
            {feedback}
          </div>
        )}

        <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {data?.ingredients.map((ing) => {
            const qty = Number(ing.stockQty);
            const threshold = Number(ing.lowStockThreshold);
            const isLow = qty <= threshold;
            const step = ing.baseUnit === "pcs" ? 5 : 250;

            return (
              <div
                key={ing.id}
                className={`rounded-2xl border p-4 ${
                  isLow
                    ? "border-amber-500/60 bg-amber-950/20"
                    : "border-slate-800 bg-slate-900"
                }`}
              >
                <div className="flex items-start justify-between">
                  <div>
                    <h3 className="font-bold text-white">{ing.name}</h3>
                    <div className="text-xs text-slate-400">
                      Low-stock alert at {threshold} {ing.baseUnit}
                    </div>
                  </div>
                  {isLow && <AlertTriangle className="h-5 w-5 text-amber-400" />}
                </div>

                <div className="mt-3 text-2xl font-black text-white">
                  {qty} <span className="text-sm font-normal text-slate-400">{ing.baseUnit}</span>
                </div>

                {stockTakeMode ? (
                  <div className="mt-3">
                    <label className="text-xs text-slate-400">
                      Physical Count ({ing.baseUnit})
                    </label>
                    <input
                      type="number"
                      step="any"
                      min={0}
                      value={physicalCounts[ing.id] ?? "0"}
                      onChange={(e) =>
                        setPhysicalCounts((prev) => ({
                          ...prev,
                          [ing.id]: e.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                    />
                  </div>
                ) : (
                  <div className="mt-4 flex gap-2">
                    <button
                      type="button"
                      onClick={() => void applyMovement(ing.id, step, "RESTOCK")}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-emerald-500/20 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/30"
                    >
                      <Plus className="h-3.5 w-3.5" />+{step} {ing.baseUnit}
                    </button>
                    <button
                      type="button"
                      onClick={() => void applyMovement(ing.id, -step, "WASTE")}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-rose-500/20 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/30"
                    >
                      <Minus className="h-3.5 w-3.5" />-{step} {ing.baseUnit} (Waste)
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </section>

        {stockTakeMode && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void submitStockTake()}
              className="rounded-2xl bg-orange-500 px-6 py-3 font-bold text-slate-950 hover:bg-orange-400"
            >
              Save Physical Stock-Take
            </button>
          </div>
        )}

        <section>
          <h2 className="mb-3 text-lg font-bold text-white">
            Dish Availability &amp; Emergency 86 Override
          </h2>
          <div className="grid gap-3 md:grid-cols-2">
            {data?.menuItems.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-900 p-4"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white">{item.name}</span>
                    {item.isCombo && (
                      <span className="rounded-md bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-300">
                        COMBO
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400">
                    {item.category} · {formatRupees(item.pricePaise)} ·{" "}
                    <span
                      className={
                        item.isAvailable ? "text-emerald-400" : "text-rose-400"
                      }
                    >
                      {item.isAvailable ? "Live on Menu" : "Sold Out / Paused"}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void toggleOverride(item)}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold ${
                    item.manualOverride === "FORCE_OFF"
                      ? "bg-rose-500 text-white hover:bg-rose-400"
                      : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  {item.manualOverride === "FORCE_OFF"
                    ? "86'd (Tap to Restore)"
                    : "86 / Pause"}
                </button>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
