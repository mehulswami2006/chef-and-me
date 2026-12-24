import type { OrderStatus } from "@chef-and-me/shared";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChefHat,
  Clock,
  Share,
} from "lucide-react";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { apiFetch, formatRupees } from "../lib/api";
import { playCustomerReadyBell } from "../lib/audio";
import { getSocket } from "../lib/socket";

interface CustomerOrder {
  id: string;
  orderNumber: number;
  status: OrderStatus;
  tableLabel: string | null;
  totalPaise: number;
  allergyTags: string[];
  notes: string | null;
  readyAt: string | null;
  pickupQrToken: string | null;
  pickupQrExpiresAt: string | null;
  pickupQrExpired: boolean;
  items: Array<{
    id: string;
    name: string;
    qty: number;
    modifiers: Array<{ name: string }>;
  }>;
}

export function CustomerOrderPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [order, setOrder] = useState<CustomerOrder | null>(null);
  const [pickupQrImg, setPickupQrImg] = useState<string>("");
  const [minsLeft, setMinsLeft] = useState<number>(60);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    if (!orderId || !token) return;
    const res = await apiFetch<{ order: CustomerOrder }>(
      `/api/orders/${orderId}?token=${encodeURIComponent(token)}`,
    );
    setOrder(res.order);
    if (res.order.pickupQrToken) {
      const url = await QRCode.toDataURL(res.order.pickupQrToken, {
        width: 300,
        margin: 2,
      });
      setPickupQrImg(url);
    }
  }, [orderId, token]);

  useEffect(() => {
    void loadOrder();
    void apiFetch<{ vapidPublicKey: string | null }>("/api/config/public").then(
      (c) => setVapidPublicKey(c.vapidPublicKey),
    );
  }, [loadOrder]);

  useEffect(() => {
    if (!orderId) return;
    const socket = getSocket();
    const join = () => socket.emit("join:order", orderId);

    const onStatus = async (p: {
      status: OrderStatus;
      pickupQrToken?: string;
    }) => {
      if (p.status === "READY") {
        playCustomerReadyBell();
      }
      await loadOrder();
    };

    if (socket.connected) join();
    socket.on("connect", join);
    socket.on("order:status_changed", onStatus);
    return () => {
      socket.off("connect", join);
      socket.off("order:status_changed", onStatus);
    };
  }, [loadOrder, orderId]);

  useEffect(() => {
    if (!order?.pickupQrExpiresAt) return;
    const update = () => {
      const diff = Math.max(
        0,
        Math.ceil(
          (new Date(order.pickupQrExpiresAt!).getTime() - Date.now()) / 60_000,
        ),
      );
      setMinsLeft(diff);
    };
    update();
    const t = setInterval(update, 15_000);
    return () => clearInterval(t);
  }, [order?.pickupQrExpiresAt]);

  const enablePush = async () => {
    if (!orderId || !vapidPublicKey || !("serviceWorker" in navigator)) return;
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: vapidPublicKey,
    });
    const json = sub.toJSON();
    await apiFetch(`/api/orders/${orderId}/push-subscribe`, {
      method: "POST",
      body: JSON.stringify({
        customerToken: token,
        subscription: {
          endpoint: json.endpoint,
          keys: json.keys,
        },
      }),
    });
    setPushSubscribed(true);
  };

  if (!order) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Loading order status...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-8">
      <div className="mx-auto max-w-md space-y-5 rounded-3xl border border-slate-800 bg-slate-900 p-6 text-center shadow-2xl">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>Order #{order.orderNumber}</span>
          <span>{order.tableLabel ?? "Counter Pickup"}</span>
        </div>

        {(order.status === "PAID" || order.status === "PREPARING") && (
          <div className="space-y-3 py-4">
            <ChefHat className="mx-auto h-14 w-14 text-orange-400" />
            <h1 className="text-2xl font-extrabold text-white">
              Order Confirmed
            </h1>
            <p className="text-sm text-slate-400">
              Your payment is verified. We&apos;ll send your Pickup QR code as soon as
              the chef finishes preparing your food.
            </p>
            {vapidPublicKey && !pushSubscribed && (
              <button
                type="button"
                onClick={() => void enablePush()}
                className="inline-flex items-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-xs font-bold text-slate-950"
              >
                <Bell className="h-4 w-4" />
                Notify Me When Ready
              </button>
            )}
            <p className="flex items-center justify-center gap-1 text-[11px] text-slate-500">
              <Share className="h-3 w-3" />
              On iPhone: tap Share → Add to Home Screen for background push alerts.
            </p>
          </div>
        )}

        {order.status === "READY" && !order.pickupQrExpired && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-emerald-500/20 p-4 text-emerald-300">
              <CheckCircle2 className="mx-auto mb-1 h-10 w-10 text-emerald-400" />
              <div className="text-lg font-black text-white">
                Your order is ready!
              </div>
              <p className="text-xs font-semibold text-emerald-200">
                Show this QR code to the staff at the pickup counter.
              </p>
            </div>

            {pickupQrImg && (
              <div className="rounded-2xl bg-white p-4">
                <img
                  src={pickupQrImg}
                  alt="Pickup QR Code"
                  className="mx-auto h-56 w-56"
                />
              </div>
            )}

            <div className="inline-flex items-center gap-1.5 rounded-full bg-slate-800 px-3 py-1 text-xs font-semibold text-amber-300">
              <Clock className="h-3.5 w-3.5" />
              QR valid for {minsLeft} min{minsLeft === 1 ? "" : "s"} (1-hour limit)
            </div>
          </div>
        )}

        {(order.status === "EXPIRED" ||
          (order.status === "READY" && order.pickupQrExpired)) && (
          <div className="space-y-2 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-5 text-rose-200">
            <AlertTriangle className="mx-auto h-10 w-10 text-rose-400" />
            <h2 className="text-lg font-bold text-white">Pickup QR Expired</h2>
            <p className="text-xs">
              More than 1 hour passed after your order was marked ready. Please check
              with staff at the counter.
            </p>
          </div>
        )}

        {order.status === "PICKED_UP" && (
          <div className="space-y-2 rounded-2xl bg-emerald-950/40 p-6 text-emerald-200">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-400" />
            <h2 className="text-xl font-black text-white">
              Picked Up — Enjoy your meal!
            </h2>
          </div>
        )}

        {order.status === "REFUND_REQUIRED" && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
            An item sold out before payment completed. A full refund has been
            initiated automatically.
          </div>
        )}

        <ul className="space-y-1.5 border-t border-slate-800 pt-4 text-left text-xs text-slate-300">
          {order.items.map((it) => (
            <li key={it.id} className="flex justify-between">
              <span>
                {it.qty}x {it.name}
                {it.modifiers.length > 0 &&
                  ` (+ ${it.modifiers.map((m) => m.name).join(", ")})`}
              </span>
            </li>
          ))}
          <li className="flex justify-between pt-2 font-bold text-white">
            <span>Paid Total</span>
            <span>{formatRupees(order.totalPaise)}</span>
          </li>
        </ul>

        <Link
          to="/"
          className="block rounded-xl border border-slate-700 py-2.5 text-xs font-bold text-slate-300 hover:bg-slate-800"
        >
          Back to Menu
        </Link>
      </div>
    </div>
  );
}
