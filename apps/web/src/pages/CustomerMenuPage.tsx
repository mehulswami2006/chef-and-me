import {
  ALLERGY_TAGS,
  type AllergyTag,
  type KitchenStatus,
  type OrderType,
} from "@chef-and-me/shared";
import {
  AlertTriangle,
  CalendarCheck,
  ChefHat,
  Coffee,
  Minus,
  Plus,
  Receipt,
  ShoppingBag,
  Sparkles,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch, ApiError, formatRupees } from "../lib/api";
import { getSocket } from "../lib/socket";
import {
  loadActiveBooking,
  loadActiveOrder,
  saveActiveOrder,
} from "../lib/storage";

interface MenuModifier {
  id: string;
  menuItemId: string;
  name: string;
  pricePaise: number;
  isAvailable: boolean;
}

interface MenuItem {
  id: string;
  category: string;
  name: string;
  description: string;
  pricePaise: number;
  isCombo: boolean;
  isAvailable: boolean;
  modifiers: MenuModifier[];
}

interface MenuResponse {
  restaurantName: string;
  kitchenStatus: KitchenStatus;
  breakResumeAt: string | null;
  gstPercent: number;
  isOpenNow: boolean;
  minutesUntilCutoff: number;
  activeOrderCount: number;
  busyWarning: boolean;
  items: MenuItem[];
}

interface CartLine {
  key: string;
  menuItem: MenuItem;
  qty: number;
  modifiers: MenuModifier[];
}

export function CustomerMenuPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const tableFromUrl = searchParams.get("table");

  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [activeCategory, setActiveCategory] = useState("All");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [selectedModIds, setSelectedModIds] = useState<string[]>([]);
  const [cartOpen, setCartOpen] = useState(false);

  const savedBooking = useMemo(() => loadActiveBooking(), []);
  const savedOrder = useMemo(() => loadActiveOrder(), []);

  const [orderType, setOrderType] = useState<OrderType>(
    tableFromUrl || savedBooking ? "DINE_IN_PICKUP" : "PICKUP_ONLY",
  );
  const [selectedTableId] = useState<string | null>(
    tableFromUrl ?? savedBooking?.tableId ?? null,
  );
  const [allergyTags, setAllergyTags] = useState<AllergyTag[]>([]);
  const [notes, setNotes] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadMenu = useCallback(async () => {
    const res = await apiFetch<MenuResponse>("/api/menu");
    setMenu(res);
  }, []);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  useEffect(() => {
    const socket = getSocket();
    const joinMenu = () => socket.emit("join:menu");

    const onAvailability = (payload: {
      itemId: string;
      isAvailable: boolean;
      disabledModifiers: string[];
    }) => {
      setMenu((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.id === payload.itemId
              ? {
                  ...item,
                  isAvailable: payload.isAvailable,
                  modifiers: item.modifiers.map((m) => ({
                    ...m,
                    isAvailable: !payload.disabledModifiers.includes(m.id),
                  })),
                }
              : item,
          ),
        };
      });
    };

    const onKitchenStatus = (payload: {
      kitchenStatus: KitchenStatus;
      breakResumeAt: string | null;
    }) => {
      setMenu((prev) =>
        prev
          ? {
              ...prev,
              kitchenStatus: payload.kitchenStatus,
              breakResumeAt: payload.breakResumeAt,
              isOpenNow: payload.kitchenStatus === "OPEN",
            }
          : prev,
      );
    };

    if (socket.connected) joinMenu();
    socket.on("connect", joinMenu);
    socket.on("menu:availability_updated", onAvailability);
    socket.on("kitchen:status_changed", onKitchenStatus);
    return () => {
      socket.off("connect", joinMenu);
      socket.off("menu:availability_updated", onAvailability);
      socket.off("kitchen:status_changed", onKitchenStatus);
    };
  }, []);

  const categories = useMemo(() => {
    if (!menu) return ["All"];
    const unique = Array.from(new Set(menu.items.map((i) => i.category)));
    return ["All", ...unique];
  }, [menu]);

  const filteredItems = useMemo(() => {
    if (!menu) return [];
    if (activeCategory === "All") return menu.items;
    return menu.items.filter((i) => i.category === activeCategory);
  }, [activeCategory, menu]);

  const addItemToCart = (item: MenuItem, mods: MenuModifier[]) => {
    const modKey = mods
      .map((m) => m.id)
      .sort()
      .join(",");
    const key = `${item.id}:${modKey}`;
    setCart((prev) => {
      const existing = prev.find((l) => l.key === key);
      if (existing) {
        return prev.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l));
      }
      return [...prev, { key, menuItem: item, qty: 1, modifiers: mods }];
    });
  };

  const handleSelectItem = (item: MenuItem) => {
    if (!item.isAvailable) return;
    if (item.modifiers.length > 0) {
      setCustomizingItem(item);
      setSelectedModIds([]);
    } else {
      addItemToCart(item, []);
    }
  };

  const updateLineQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((l) => (l.key === key ? { ...l, qty: l.qty + delta } : l))
        .filter((l) => l.qty > 0),
    );
  };

  const subtotalPaise = cart.reduce((sum, line) => {
    const modSum = line.modifiers.reduce((s, m) => s + m.pricePaise, 0);
    return sum + (line.menuItem.pricePaise + modSum) * line.qty;
  }, 0);
  const gstPaise = Math.round(
    (subtotalPaise * (menu?.gstPercent ?? 5)) / 100,
  );
  const totalPaise = subtotalPaise + gstPaise;
  const cartCount = cart.reduce((s, l) => s + l.qty, 0);

  const handleCheckout = async () => {
    if (cart.length === 0 || submitting) return;
    setSubmitting(true);
    setCheckoutError(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `chk_${Date.now()}_${Math.random()}`;

      const res = await apiFetch<{
        order: {
          id: string;
          orderNumber: number;
          totalPaise: number;
          customerToken: string;
          holdExpiresAt: string;
        };
        payment: {
          provider: string;
          providerPaymentId: string;
          amountPaise: number;
          upiUri: string;
          qrDataUrl: string;
        };
      }>("/api/checkout", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          orderType,
          tableId: orderType === "DINE_IN_PICKUP" ? selectedTableId : null,
          bookingId: orderType === "DINE_IN_PICKUP" ? savedBooking?.id ?? null : null,
          customerName: customerName.trim() || null,
          allergyTags,
          notes: notes.trim() || null,
          items: cart.map((l) => ({
            menuItemId: l.menuItem.id,
            qty: l.qty,
            modifierIds: l.modifiers.map((m) => m.id),
          })),
        }),
      });

      saveActiveOrder({
        id: res.order.id,
        customerToken: res.order.customerToken,
        orderNumber: res.order.orderNumber,
      });

      navigate(`/pay/${res.order.id}?token=${res.order.customerToken}`, {
        state: { payment: res.payment, order: res.order },
      });
    } catch (err) {
      setCheckoutError(
        err instanceof ApiError ? err.message : "Could not complete checkout",
      );
      void loadMenu();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 pb-28">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <UtensilsCrossed className="h-6 w-6 text-orange-400" />
            <div>
              <h1 className="text-lg font-extrabold text-white">
                {menu?.restaurantName ?? "Chef and Me"}
              </h1>
              <p className="text-[11px] text-slate-400">
                Direct from kitchen · Self-service QR pickup
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              to="/book"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <CalendarCheck className="h-3.5 w-3.5 text-orange-400" />
              Book Seat
            </Link>
            <Link
              to="/staff/login"
              className="inline-flex items-center gap-1 rounded-xl border border-slate-800 px-2.5 py-2 text-xs text-slate-400 hover:text-white"
              title="Staff / Chef Login"
            >
              <ChefHat className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-4 px-4 py-5">
        {menu && menu.kitchenStatus !== "OPEN" && (
          <div className="flex items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-amber-200">
            <Coffee className="h-6 w-6 shrink-0 text-amber-400" />
            <div className="text-sm">
              <strong>
                {menu.kitchenStatus === "ON_BREAK"
                  ? "Chef is on a short break."
                  : "Kitchen is currently closed."}
              </strong>{" "}
              Ordering will resume automatically when the chef returns.
            </div>
          </div>
        )}

        {menu?.busyWarning && (
          <div className="flex items-center gap-2.5 rounded-2xl border border-orange-500/40 bg-orange-500/10 px-4 py-3 text-xs font-semibold text-orange-200">
            <AlertTriangle className="h-4 w-4 text-orange-400" />
            Kitchen Busy ({menu.activeOrderCount} active orders) — expect a
            ~25–30 minute wait.
          </div>
        )}

        {(savedOrder || savedBooking) && (
          <div className="flex flex-wrap gap-2">
            {savedOrder && (
              <Link
                to={`/order/${savedOrder.id}?token=${savedOrder.customerToken}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-300 border border-emerald-500/30"
              >
                <Receipt className="h-3.5 w-3.5" />
                Active Order #{savedOrder.orderNumber} →
              </Link>
            )}
            {savedBooking && (
              <Link
                to={`/booking/${savedBooking.id}?token=${savedBooking.bookingToken}`}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500/15 px-3 py-2 text-xs font-bold text-indigo-300 border border-indigo-500/30"
              >
                <CalendarCheck className="h-3.5 w-3.5" />
                Booked: {savedBooking.tableLabel} ({savedBooking.bookingCode}) →
              </Link>
            )}
          </div>
        )}

        {/* Category Pills */}
        <div className="flex gap-2 overflow-x-auto pb-1">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setActiveCategory(cat)}
              className={`whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-bold transition ${
                activeCategory === cat
                  ? "bg-orange-500 text-slate-950"
                  : "bg-slate-900 text-slate-300 hover:bg-slate-800"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Menu Grid */}
        <div className="grid gap-4 sm:grid-cols-2">
          {filteredItems.map((item) => (
            <div
              key={item.id}
              className={`flex flex-col justify-between rounded-3xl border p-5 transition ${
                item.isAvailable
                  ? "border-slate-800 bg-slate-900"
                  : "border-slate-900 bg-slate-950/60 opacity-60"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold text-white">
                        {item.name}
                      </h2>
                      {item.isCombo && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-300">
                          <Sparkles className="h-2.5 w-2.5" />
                          COMBO
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {item.description}
                    </p>
                  </div>
                  <span className="text-base font-extrabold text-orange-400">
                    {formatRupees(item.pricePaise)}
                  </span>
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between">
                {item.modifiers.length > 0 ? (
                  <span className="text-[11px] text-slate-500">
                    Customizable add-ons
                  </span>
                ) : (
                  <span />
                )}

                {item.isAvailable ? (
                  <button
                    type="button"
                    disabled={menu?.kitchenStatus !== "OPEN"}
                    onClick={() => handleSelectItem(item)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-4 py-2 text-xs font-extrabold text-slate-950 hover:bg-orange-400 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                ) : (
                  <span className="rounded-xl bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-400">
                    Sold Out
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </main>

      {/* Bottom Cart Bar */}
      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-800 bg-slate-900/95 p-4 backdrop-blur">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-white">
                {cartCount} {cartCount === 1 ? "item" : "items"} ·{" "}
                {formatRupees(totalPaise)}
              </div>
              <div className="text-[11px] text-slate-400">
                Includes {menu?.gstPercent ?? 5}% GST
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-2 rounded-2xl bg-orange-500 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-orange-400"
            >
              <ShoppingBag className="h-4 w-4" />
              Review &amp; Pay
            </button>
          </div>
        </div>
      )}

      {/* Modifier Customization Modal */}
      {customizingItem && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-slate-950/80 p-4 sm:items-center">
          <div className="w-full max-w-md rounded-3xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">
                Customize {customizingItem.name}
              </h3>
              <button
                type="button"
                onClick={() => setCustomizingItem(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2">
              {customizingItem.modifiers.map((mod) => {
                const checked = selectedModIds.includes(mod.id);
                return (
                  <label
                    key={mod.id}
                    className={`flex items-center justify-between rounded-2xl border p-3.5 ${
                      mod.isAvailable
                        ? "cursor-pointer border-slate-700 bg-slate-950"
                        : "cursor-not-allowed border-slate-800 bg-slate-950/40 opacity-50"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        disabled={!mod.isAvailable}
                        checked={checked}
                        onChange={(e) => {
                          setSelectedModIds((prev) =>
                            e.target.checked
                              ? [...prev, mod.id]
                              : prev.filter((id) => id !== mod.id),
                          );
                        }}
                        className="h-4 w-4 accent-orange-500"
                      />
                      <span className="text-sm font-semibold text-white">
                        {mod.name}
                        {!mod.isAvailable && " (Out of Stock)"}
                      </span>
                    </div>
                    <span className="text-xs font-bold text-orange-400">
                      +{formatRupees(mod.pricePaise)}
                    </span>
                  </label>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                const chosen = customizingItem.modifiers.filter((m) =>
                  selectedModIds.includes(m.id),
                );
                addItemToCart(customizingItem, chosen);
                setCustomizingItem(null);
              }}
              className="mt-5 w-full rounded-2xl bg-orange-500 py-3.5 text-sm font-extrabold text-slate-950 hover:bg-orange-400"
            >
              Add to Cart
            </button>
          </div>
        </div>
      )}

      {/* Checkout Drawer */}
      {cartOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-slate-950/80 p-4 sm:items-center">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-slate-800 bg-slate-900 p-5 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">Your Order</h3>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2.5 border-b border-slate-800 pb-4">
              {cart.map((line) => (
                <div
                  key={line.key}
                  className="flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {line.menuItem.name}
                    </div>
                    {line.modifiers.length > 0 && (
                      <div className="text-xs text-slate-400">
                        + {line.modifiers.map((m) => m.name).join(", ")}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => updateLineQty(line.key, -1)}
                      className="rounded-lg bg-slate-800 p-1.5 text-white"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="w-5 text-center text-sm font-bold text-white">
                      {line.qty}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateLineQty(line.key, 1)}
                      className="rounded-lg bg-slate-800 p-1.5 text-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="my-4 space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setOrderType("PICKUP_ONLY")}
                  className={`rounded-xl border py-2.5 text-xs font-bold ${
                    orderType === "PICKUP_ONLY"
                      ? "border-orange-400 bg-orange-500/20 text-orange-200"
                      : "border-slate-700 bg-slate-950 text-slate-400"
                  }`}
                >
                  Pickup &amp; Go
                </button>
                <button
                  type="button"
                  onClick={() => setOrderType("DINE_IN_PICKUP")}
                  className={`rounded-xl border py-2.5 text-xs font-bold ${
                    orderType === "DINE_IN_PICKUP"
                      ? "border-orange-400 bg-orange-500/20 text-orange-200"
                      : "border-slate-700 bg-slate-950 text-slate-400"
                  }`}
                >
                  Dine-In (Self-Pickup)
                </button>
              </div>

              {orderType === "DINE_IN_PICKUP" && !selectedTableId && (
                <div className="rounded-xl bg-slate-950 p-3 text-xs text-slate-400">
                  No table selected yet —{" "}
                  <Link to="/book" className="text-orange-400 underline">
                    book a seat first
                  </Link>{" "}
                  or scan a table QR/NFC tag.
                </div>
              )}

              <div>
                <div className="mb-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                  Allergy Alerts (Spoken first to chef)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGY_TAGS.map((tag) => {
                    const active = allergyTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          setAllergyTags((prev) =>
                            active
                              ? prev.filter((t) => t !== tag)
                              : [...prev, tag],
                          )
                        }
                        className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                          active
                            ? "bg-rose-600 text-white"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>

              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Your name (optional)"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Kitchen notes (e.g., no onions, extra crispy)"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>

            {checkoutError && (
              <div className="mb-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs font-semibold text-rose-300">
                {checkoutError}
              </div>
            )}

            <div className="mb-4 space-y-1 text-xs text-slate-400">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>{formatRupees(subtotalPaise)}</span>
              </div>
              <div className="flex justify-between">
                <span>GST ({menu?.gstPercent ?? 5}%)</span>
                <span>{formatRupees(gstPaise)}</span>
              </div>
              <div className="flex justify-between text-base font-extrabold text-white">
                <span>Total to Pay</span>
                <span>{formatRupees(totalPaise)}</span>
              </div>
            </div>

            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleCheckout()}
              className="w-full rounded-2xl bg-orange-500 py-4 text-sm font-extrabold text-slate-950 hover:bg-orange-400 disabled:opacity-40"
            >
              {submitting ? "Locking items & creating payment..." : "Proceed to Pay"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
