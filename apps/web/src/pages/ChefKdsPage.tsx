import type { KitchenStatus, OrderType, VerifiedPickupPayload } from "@chef-and-me/shared";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coffee,
  Flame,
  Play,
  QrCode,
  Volume2,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChefNav } from "../components/ChefNav";
import { QrScannerBox } from "../components/QrScannerBox";
import { apiFetch, ApiError } from "../lib/api";
import {
  loadVoicePrefs,
  playKitchenChime,
  playScannerDing,
  releaseWakeLock,
  saveVoicePrefs,
  SpeechQueue,
  testVoiceAnnouncement,
  unlockAudioAndWakeLock,
  type VoicePrefs,
} from "../lib/audio";
import { getSocket } from "../lib/socket";

interface KdsOrder {
  id: string;
  orderNumber: number;
  orderType: OrderType;
  status: "PAID" | "PREPARING" | "READY";
  tableLabel: string | null;
  allergyTags: string[];
  notes: string | null;
  paidAt: string | null;
  startedAt: string | null;
  readyAt: string | null;
  speechText: string;
  items: Array<{
    id: string;
    name: string;
    qty: number;
    modifiers: string[];
  }>;
}

interface LowStockIngredient {
  id: string;
  name: string;
  stockQty: string;
  lowStockThreshold: string;
  baseUnit: string;
}

interface KitchenOrdersResponse {
  kitchenStatus: KitchenStatus;
  breakResumeAt: string | null;
  chefDeviceCount: number;
  lowStockIngredients: LowStockIngredient[];
  latestEventId: number;
  missedEvents: Array<{
    eventId: number;
    orderId: string;
    speechText?: string;
  }>;
  orders: KdsOrder[];
}

export function ChefKdsPage() {
  const navigate = useNavigate();
  const [shiftStarted, setShiftStarted] = useState(false);
  const [voicePrefs, setVoicePrefs] = useState<VoicePrefs>(() => loadVoicePrefs());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const speechQueueRef = useRef(new SpeechQueue());

  const [orders, setOrders] = useState<KdsOrder[]>([]);
  const [kitchenStatus, setKitchenStatus] = useState<KitchenStatus>("OPEN");
  const [chefDeviceCount, setChefDeviceCount] = useState(1);
  const [lowStock, setLowStock] = useState<LowStockIngredient[]>([]);
  const [activeTab, setActiveTab] = useState<"pending" | "current" | "scan">("pending");
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [isOfflineBanner, setIsOfflineBanner] = useState(false);
  const [verifiedOverlay, setVerifiedOverlay] =
    useState<VerifiedPickupPayload | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const lastEventIdRef = useRef<number>(0);

  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const syncVoices = () => {
      setVoices(window.speechSynthesis.getVoices());
    };
    syncVoices();
    window.speechSynthesis.addEventListener("voiceschanged", syncVoices);
    return () => {
      window.speechSynthesis.removeEventListener("voiceschanged", syncVoices);
    };
  }, []);

  const fetchOrders = useCallback(
    async (replaySince = false) => {
      try {
        const sinceQuery =
          replaySince && lastEventIdRef.current > 0
            ? `?since=${lastEventIdRef.current}`
            : "";
        const data = await apiFetch<KitchenOrdersResponse>(
          `/api/kitchen/orders${sinceQuery}`,
        );
        setOrders(data.orders);
        setKitchenStatus(data.kitchenStatus);
        setChefDeviceCount(data.chefDeviceCount);
        setLowStock(data.lowStockIngredients);
        if (data.latestEventId > lastEventIdRef.current) {
          lastEventIdRef.current = data.latestEventId;
        }
        if (replaySince && shiftStarted && data.missedEvents.length > 0) {
          playKitchenChime();
          for (const evt of data.missedEvents) {
            if (evt.speechText) {
              speechQueueRef.current.enqueue(evt.speechText, voicePrefs);
            }
          }
        }
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          navigate("/staff/login");
        }
      }
    },
    [navigate, shiftStarted, voicePrefs],
  );

  useEffect(() => {
    void fetchOrders(false);
    return () => {
      releaseWakeLock();
      speechQueueRef.current.clear();
    };
  }, [fetchOrders]);

  // Elapsed timer + 60s repeat chime for unstarted PAID orders + 10s offline banner
  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setNowTick(now);
      if (offlineSince && now - offlineSince >= 10_000) {
        setIsOfflineBanner(true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [offlineSince]);

  useEffect(() => {
    if (!shiftStarted) return;
    const repeatTimer = setInterval(() => {
      const hasStalePaid = orders.some(
        (o) =>
          o.status === "PAID" &&
          o.paidAt &&
          Date.now() - new Date(o.paidAt).getTime() >= 60_000,
      );
      if (hasStalePaid) {
        playKitchenChime();
      }
    }, 60_000);
    return () => clearInterval(repeatTimer);
  }, [orders, shiftStarted]);

  // Socket.IO live kitchen listener
  useEffect(() => {
    const socket = getSocket();

    const joinKitchen = () => {
      setOfflineSince(null);
      setIsOfflineBanner(false);
      socket.emit("join:kitchen");
      void fetchOrders(true);
    };

    const onDisconnect = () => {
      setOfflineSince((prev) => prev ?? Date.now());
    };

    const onNewOrder = (payload: KdsOrder & { eventId?: number }) => {
      if (payload.eventId && payload.eventId > lastEventIdRef.current) {
        lastEventIdRef.current = payload.eventId;
      }
      setOrders((prev) => {
        if (prev.some((o) => o.id === payload.id)) return prev;
        return [...prev, { ...payload, status: "PAID" }];
      });
      if (shiftStarted) {
        playKitchenChime();
        if (payload.speechText) {
          speechQueueRef.current.enqueue(payload.speechText, voicePrefs);
        }
      }
    };

    const onStatusChanged = (payload: {
      orderId: string;
      status: string;
    }) => {
      setOrders((prev) =>
        prev
          .map((o) =>
            o.id === payload.orderId
              ? { ...o, status: payload.status as KdsOrder["status"] }
              : o,
          )
          .filter(
            (o) =>
              o.status === "PAID" ||
              o.status === "PREPARING" ||
              o.status === "READY",
          ),
      );
    };

    const onPickupVerified = (payload: VerifiedPickupPayload) => {
      setVerifiedOverlay(payload);
      setOrders((prev) => prev.filter((o) => o.id !== payload.orderId));
      if (shiftStarted) {
        playScannerDing();
      }
    };

    const onKitchenStatus = (payload: { kitchenStatus: KitchenStatus }) => {
      setKitchenStatus(payload.kitchenStatus);
    };

    const onLowStock = () => {
      void fetchOrders(false);
    };

    const onSettingsUpdated = (payload: { chefDeviceCount: number }) => {
      setChefDeviceCount(payload.chefDeviceCount);
    };

    if (socket.connected) joinKitchen();
    socket.on("connect", joinKitchen);
    socket.on("disconnect", onDisconnect);
    socket.on("order:new", onNewOrder);
    socket.on("order:status_changed", onStatusChanged);
    socket.on("order:pickup_verified", onPickupVerified);
    socket.on("kitchen:status_changed", onKitchenStatus);
    socket.on("inventory:low_stock", onLowStock);
    socket.on("settings:updated", onSettingsUpdated);

    return () => {
      socket.off("connect", joinKitchen);
      socket.off("disconnect", onDisconnect);
      socket.off("order:new", onNewOrder);
      socket.off("order:status_changed", onStatusChanged);
      socket.off("order:pickup_verified", onPickupVerified);
      socket.off("kitchen:status_changed", onKitchenStatus);
      socket.off("inventory:low_stock", onLowStock);
      socket.off("settings:updated", onSettingsUpdated);
    };
  }, [fetchOrders, shiftStarted, voicePrefs]);

  // Auto-clear Green Tick overlay after 15 seconds
  useEffect(() => {
    if (!verifiedOverlay) return;
    const t = setTimeout(() => setVerifiedOverlay(null), 15_000);
    return () => clearTimeout(t);
  }, [verifiedOverlay]);

  const pendingOrders = useMemo(
    () => orders.filter((o) => o.status === "PAID"),
    [orders],
  );
  const currentOrders = useMemo(
    () => orders.filter((o) => o.status === "PREPARING"),
    [orders],
  );

  const handleStartOrder = useCallback(async (orderId: string) => {
    await apiFetch(`/api/kitchen/orders/${orderId}/start`, { method: "POST" });
    setOrders((prev) =>
      prev.map((o) =>
        o.id === orderId
          ? { ...o, status: "PREPARING", startedAt: new Date().toISOString() }
          : o,
      ),
    );
  }, []);

  const handleFinishOrder = useCallback(async (orderId: string) => {
    await apiFetch(`/api/kitchen/orders/${orderId}/finish`, { method: "POST" });
    setOrders((prev) =>
      prev.map((o) =>
        o.id === orderId
          ? { ...o, status: "READY", readyAt: new Date().toISOString() }
          : o,
      ),
    );
  }, []);

  // Bluetooth clicker / USB foot-pedal shortcuts (Space or Enter)
  useEffect(() => {
    if (!shiftStarted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        if (pendingOrders[0] && (chefDeviceCount > 1 || activeTab === "pending")) {
          void handleStartOrder(pendingOrders[0].id);
        } else if (currentOrders[0]) {
          void handleFinishOrder(currentOrders[0].id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTab,
    chefDeviceCount,
    currentOrders,
    handleFinishOrder,
    handleStartOrder,
    pendingOrders,
    shiftStarted,
  ]);

  const toggleBreak = async () => {
    const nextStatus: KitchenStatus =
      kitchenStatus === "ON_BREAK" ? "OPEN" : "ON_BREAK";
    await apiFetch("/api/kitchen/break", {
      method: "POST",
      body: JSON.stringify({ kitchenStatus: nextStatus }),
    });
    setKitchenStatus(nextStatus);
  };

  const handleSingleDeviceQrScan = async (qrToken: string) => {
    setScanError(null);
    try {
      const res = await apiFetch<{ order: VerifiedPickupPayload }>(
        "/api/kiosk/verify-pickup-qr",
        {
          method: "POST",
          body: JSON.stringify({ qrToken }),
        },
      );
      playScannerDing();
      setVerifiedOverlay(res.order);
      setOrders((prev) => prev.filter((o) => o.id !== res.order.orderId));
    } catch (err) {
      setScanError(err instanceof ApiError ? err.message : "Scan failed");
    }
  };

  const updateVoicePrefs = (next: VoicePrefs) => {
    setVoicePrefs(next);
    saveVoicePrefs(next);
  };

  if (!shiftStarted) {
    return (
      <div className="min-h-screen bg-slate-950">
        <ChefNav />
        <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-12">
          <div className="w-full rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
            <div className="mb-6 flex items-center gap-3">
              <div className="rounded-2xl bg-orange-500/20 p-3 text-orange-400">
                <Volume2 className="h-8 w-8" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-white">
                  Kitchen Shift Setup
                </h1>
                <p className="text-sm text-slate-400">
                  Unlock spoken order alerts &amp; keep your screen awake.
                </p>
              </div>
            </div>

            <div className="mb-6 space-y-4 rounded-2xl border border-slate-800 bg-slate-950 p-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Voice / Accent
                </label>
                <select
                  value={voicePrefs.voiceURI}
                  onChange={(e) =>
                    updateVoicePrefs({ ...voicePrefs, voiceURI: e.target.value })
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-white"
                >
                  <option value="">System Default Voice</option>
                  {voices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <span>Voice Speed</span>
                  <span className="text-orange-400">
                    {voicePrefs.rate.toFixed(1)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.4}
                  step={0.1}
                  value={voicePrefs.rate}
                  onChange={(e) =>
                    updateVoicePrefs({
                      ...voicePrefs,
                      rate: Number.parseFloat(e.target.value),
                    })
                  }
                  className="w-full accent-orange-500"
                />
              </div>

              <button
                type="button"
                onClick={() => testVoiceAnnouncement(voicePrefs)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 py-2.5 text-sm font-semibold text-white hover:bg-slate-700"
              >
                <Volume2 className="h-4 w-4 text-orange-400" />
                Test Voice
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                void unlockAudioAndWakeLock();
                setShiftStarted(true);
              }}
              className="w-full rounded-2xl bg-orange-500 py-5 text-lg font-extrabold tracking-wide text-slate-950 shadow-lg shadow-orange-500/20 transition active:scale-[0.99] hover:bg-orange-400"
            >
              START KITCHEN SHIFT
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 pb-24 md:pb-10">
      <ChefNav />

      {isOfflineBanner && (
        <div className="flex items-center justify-center gap-2 bg-rose-600 px-4 py-2 text-sm font-bold text-white">
          <WifiOff className="h-4 w-4" />
          OFFLINE — Reconnecting to kitchen stream...
        </div>
      )}

      {verifiedOverlay && (
        <div
          onClick={() => setVerifiedOverlay(null)}
          className="fixed inset-0 z-50 flex cursor-pointer items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-lg rounded-3xl border-4 border-emerald-400 bg-slate-900 p-6 text-center shadow-2xl">
            <CheckCircle2 className="mx-auto mb-3 h-20 w-20 text-emerald-400" />
            <div className="text-sm font-bold uppercase tracking-widest text-emerald-400">
              Payment Verified
            </div>
            <h2 className="mt-1 text-4xl font-black text-white">
              Order #{verifiedOverlay.orderNumber}
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              {verifiedOverlay.tableLabel ?? "Counter Pickup"}
            </p>

            {verifiedOverlay.allergyTags.length > 0 && (
              <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                {verifiedOverlay.allergyTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-rose-600 px-3 py-1 text-xs font-bold text-white"
                  >
                    ALLERGY: {tag}
                  </span>
                ))}
              </div>
            )}

            <ul className="mt-5 space-y-2 rounded-2xl bg-slate-950 p-4 text-left">
              {verifiedOverlay.items.map((it, idx) => (
                <li
                  key={idx}
                  className="flex items-start justify-between text-base font-semibold text-white"
                >
                  <span>
                    {it.qty}x {it.name}
                    {it.modifiers.length > 0 && (
                      <span className="block text-xs font-normal text-slate-400">
                        + {it.modifiers.join(", ")}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-slate-400">
              Pass food to customer · Tap anywhere to dismiss (auto-clears in 15s)
            </p>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-4 py-5">
        {/* Top Kitchen Control Strip */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                kitchenStatus === "OPEN"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-amber-500/20 text-amber-300"
              }`}
            >
              {kitchenStatus === "OPEN" ? "KITCHEN OPEN" : "ON BREAK (ORDERS PAUSED)"}
            </span>
            <span className="text-xs text-slate-400">
              Mode:{" "}
              <strong className="text-slate-200">
                {chefDeviceCount === 1 ? "1 Device (Nav Tabs)" : "2+ Devices"}
              </strong>
              {chefDeviceCount >= 2 && (
                <>
                  {" · "}
                  <Link
                    to="/kiosk/scanner"
                    className="text-orange-400 underline"
                  >
                    Open Counter Scanner
                  </Link>
                </>
              )}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden text-xs text-slate-500 lg:inline">
              Pedal/Key: Space = Next Action
            </span>
            <button
              type="button"
              onClick={() => void toggleBreak()}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition ${
                kitchenStatus === "ON_BREAK"
                  ? "bg-emerald-500 text-slate-950 hover:bg-emerald-400"
                  : "bg-amber-500 text-slate-950 hover:bg-amber-400"
              }`}
            >
              <Coffee className="h-4 w-4" />
              {kitchenStatus === "ON_BREAK" ? "Resume Kitchen" : "Take a Break"}
            </button>
          </div>
        </div>

        {lowStock.length > 0 && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-400" />
              <span>
                Low stock:{" "}
                {lowStock
                  .map(
                    (i) =>
                      `${i.name} (${Number(i.stockQty)} ${i.baseUnit})`,
                  )
                  .join(" · ")}
              </span>
            </div>
            <Link
              to="/chef/inventory"
              className="text-xs font-bold text-amber-300 underline"
            >
              Restock →
            </Link>
          </div>
        )}

        {/* Single-Device Navigation Bar */}
        {chefDeviceCount === 1 && (
          <div className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 gap-1 border-t border-slate-800 bg-slate-900 p-2 md:static md:mb-5 md:rounded-2xl md:border">
            <button
              type="button"
              onClick={() => setActiveTab("pending")}
              className={`flex items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold ${
                activeTab === "pending"
                  ? "bg-orange-500 text-slate-950"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <Clock className="h-4 w-4" />
              Pending ({pendingOrders.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("current")}
              className={`flex items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold ${
                activeTab === "current"
                  ? "bg-orange-500 text-slate-950"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <Flame className="h-4 w-4" />
              Current ({currentOrders.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("scan")}
              className={`flex items-center justify-center gap-2 rounded-xl py-3 text-sm font-bold ${
                activeTab === "scan"
                  ? "bg-emerald-500 text-slate-950"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              <QrCode className="h-4 w-4" />
              Scan QR
            </button>
          </div>
        )}

        {/* Single-Device Tab Content OR Multi-Device Split Grid */}
        {chefDeviceCount === 1 && activeTab === "scan" ? (
          <div className="mx-auto max-w-xl space-y-4">
            {scanError && (
              <div className="rounded-2xl border border-rose-500/40 bg-rose-500/15 p-4 text-center text-sm font-bold text-rose-200">
                {scanError}
              </div>
            )}
            <QrScannerBox onScan={(token) => void handleSingleDeviceQrScan(token)} />
          </div>
        ) : (
          <div
            className={`grid gap-6 ${
              chefDeviceCount >= 2 ? "md:grid-cols-2" : "grid-cols-1"
            }`}
          >
            {(chefDeviceCount >= 2 || activeTab === "pending") && (
              <section>
                <h2 className="mb-3 flex items-center gap-2 text-lg font-bold text-white">
                  <Clock className="h-5 w-5 text-orange-400" />
                  Pending Orders ({pendingOrders.length})
                </h2>
                <div className="space-y-4">
                  {pendingOrders.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-500">
                      No pending orders waiting to start.
                    </div>
                  ) : (
                    pendingOrders.map((order) => (
                      <OrderCard
                        key={order.id}
                        order={order}
                        nowTick={nowTick}
                        actionLabel="Start Order"
                        actionClass="bg-orange-500 hover:bg-orange-400 text-slate-950"
                        ActionIcon={Play}
                        onAction={() => void handleStartOrder(order.id)}
                      />
                    ))
                  )}
                </div>
              </section>
            )}

            {(chefDeviceCount >= 2 || activeTab === "current") && (
              <section>
                <h2 className="mb-3 flex items-center gap-2 text-lg font-bold text-white">
                  <Flame className="h-5 w-5 text-emerald-400" />
                  Current Orders Cooking ({currentOrders.length})
                </h2>
                <div className="space-y-4">
                  {currentOrders.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-500">
                      No orders currently cooking.
                    </div>
                  ) : (
                    currentOrders.map((order) => (
                      <OrderCard
                        key={order.id}
                        order={order}
                        nowTick={nowTick}
                        actionLabel="Finish Order"
                        actionClass="bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                        ActionIcon={CheckCircle2}
                        onAction={() => void handleFinishOrder(order.id)}
                      />
                    ))
                  )}
                </div>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function OrderCard({
  order,
  nowTick,
  actionLabel,
  actionClass,
  ActionIcon,
  onAction,
}: {
  order: KdsOrder;
  nowTick: number;
  actionLabel: string;
  actionClass: string;
  ActionIcon: typeof Play;
  onAction: () => void;
}) {
  const refTime = order.paidAt ? new Date(order.paidAt).getTime() : nowTick;
  const elapsedMins = Math.max(0, Math.floor((nowTick - refTime) / 60_000));
  const timerBadge =
    elapsedMins >= 20
      ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
      : elapsedMins >= 10
        ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
        : "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";

  return (
    <div className="rounded-3xl border border-slate-800 bg-slate-900 p-5 shadow-lg">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <div className="text-2xl font-black text-white">
            Order #{order.orderNumber}
          </div>
          <div className="text-sm font-medium text-slate-400">
            {order.tableLabel ?? "Self-Service Pickup"}
          </div>
        </div>
        <span
          className={`rounded-xl border px-3 py-1 text-sm font-bold ${timerBadge}`}
        >
          {elapsedMins}m
        </span>
      </div>

      {order.allergyTags.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {order.allergyTags.map((tag) => (
            <span
              key={tag}
              className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide text-white"
            >
              ALLERGY: {tag}
            </span>
          ))}
        </div>
      )}

      <ul className="mb-4 space-y-2 border-y border-slate-800 py-3">
        {order.items.map((it) => (
          <li key={it.id} className="text-base font-semibold text-slate-100">
            <span className="mr-2 inline-block rounded-md bg-slate-800 px-2 py-0.5 text-sm font-bold text-orange-400">
              {it.qty}x
            </span>
            {it.name}
            {it.modifiers.length > 0 && (
              <div className="ml-9 text-xs font-normal text-slate-400">
                + {it.modifiers.join(", ")}
              </div>
            )}
          </li>
        ))}
      </ul>

      {order.notes && (
        <div className="mb-4 rounded-xl bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-200">
          Note: {order.notes}
        </div>
      )}

      <button
        type="button"
        onClick={onAction}
        className={`flex w-full items-center justify-center gap-2 rounded-2xl py-4 text-base font-extrabold transition active:scale-[0.99] ${actionClass}`}
      >
        <ActionIcon className="h-5 w-5" />
        {actionLabel}
      </button>
    </div>
  );
}
