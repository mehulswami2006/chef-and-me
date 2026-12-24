import { CheckCircle2, Clock, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { apiFetch, ApiError, formatRupees } from "../lib/api";
import { getSocket } from "../lib/socket";

interface PaymentLocationState {
  payment?: {
    provider: string;
    providerPaymentId: string;
    amountPaise: number;
    upiUri: string;
    qrDataUrl: string;
  };
  order?: {
    id: string;
    orderNumber: number;
    totalPaise: number;
    customerToken: string;
    holdExpiresAt: string;
  };
}

export function CustomerPayPage() {
  const { orderId } = useParams<{ orderId: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const location = useLocation();
  const navigate = useNavigate();

  const state = (location.state ?? {}) as PaymentLocationState;
  const [providerPaymentId, setProviderPaymentId] = useState(
    state.payment?.providerPaymentId ?? "",
  );
  const [qrDataUrl, setQrDataUrl] = useState(state.payment?.qrDataUrl ?? "");
  const [upiUri, setUpiUri] = useState(state.payment?.upiUri ?? "");
  const [providerMode, setProviderMode] = useState(state.payment?.provider ?? "MOCK");
  const [amountPaise, setAmountPaise] = useState(state.order?.totalPaise ?? 0);
  const [holdExpiresAt, setHoldExpiresAt] = useState(
    state.order?.holdExpiresAt ?? "",
  );
  const [secsLeft, setSecsLeft] = useState(300);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    if (!orderId || !token) return;
    void apiFetch<{
      order: {
        status: string;
        totalPaise: number;
        holdExpiresAt: string | null;
        paymentProviderId: string | null;
      };
    }>(`/api/orders/${orderId}?token=${encodeURIComponent(token)}`).then((res) => {
      if (res.order.status !== "PENDING_PAYMENT") {
        navigate(`/order/${orderId}?token=${encodeURIComponent(token)}`, {
          replace: true,
        });
        return;
      }
      setAmountPaise(res.order.totalPaise);
      if (res.order.holdExpiresAt) setHoldExpiresAt(res.order.holdExpiresAt);
      if (res.order.paymentProviderId) {
        setProviderPaymentId(res.order.paymentProviderId);
      }
    });
  }, [navigate, orderId, token]);

  useEffect(() => {
    if (!holdExpiresAt) return;
    const t = setInterval(() => {
      const diff = Math.max(
        0,
        Math.floor((new Date(holdExpiresAt).getTime() - Date.now()) / 1000),
      );
      setSecsLeft(diff);
    }, 1000);
    return () => clearInterval(t);
  }, [holdExpiresAt]);

  useEffect(() => {
    if (!orderId) return;
    const socket = getSocket();
    const join = () => socket.emit("join:order", orderId);
    const onStatus = (p: { status: string }) => {
      if (p.status !== "PENDING_PAYMENT") {
        navigate(`/order/${orderId}?token=${encodeURIComponent(token)}`, {
          replace: true,
        });
      }
    };
    if (socket.connected) join();
    socket.on("connect", join);
    socket.on("order:status_changed", onStatus);
    return () => {
      socket.off("connect", join);
      socket.off("order:status_changed", onStatus);
    };
  }, [navigate, orderId, token]);

  useEffect(() => {
    void apiFetch<{ paymentProvider: string }>("/api/config/public").then((c) => {
      setProviderMode(c.paymentProvider);
    });
  }, []);

  const handleSimulatePay = async () => {
    if (!providerPaymentId || paying) return;
    setPaying(true);
    setError(null);
    try {
      await apiFetch("/api/dev/simulate-payment", {
        method: "POST",
        body: JSON.stringify({ providerPaymentId }),
      });
      navigate(`/order/${orderId}?token=${encodeURIComponent(token)}`, {
        replace: true,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Payment failed");
    } finally {
      setPaying(false);
    }
  };

  const mm = String(Math.floor(secsLeft / 60)).padStart(2, "0");
  const ss = String(secsLeft % 60).padStart(2, "0");

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-8">
      <div className="w-full max-w-md space-y-5 rounded-3xl border border-slate-800 bg-slate-900 p-6 text-center shadow-2xl">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-300">
          <Clock className="h-3.5 w-3.5" />
          Hold expires in {mm}:{ss}
        </div>

        <div>
          <p className="text-xs uppercase tracking-wider text-slate-400">
            Prepay to send order to kitchen
          </p>
          <h1 className="mt-1 text-3xl font-black text-white">
            {formatRupees(amountPaise)}
          </h1>
        </div>

        {qrDataUrl && (
          <div className="rounded-2xl bg-white p-4">
            <img
              src={qrDataUrl}
              alt="UPI Payment QR"
              className="mx-auto h-52 w-52"
            />
          </div>
        )}

        {upiUri && (
          <a
            href={upiUri}
            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-700 bg-slate-800 py-3 text-sm font-bold text-white hover:bg-slate-700"
          >
            <Smartphone className="h-4 w-4 text-orange-400" />
            Open UPI App
          </a>
        )}

        {error && (
          <div className="rounded-xl bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {providerMode === "MOCK" && (
          <button
            type="button"
            disabled={paying}
            onClick={() => void handleSimulatePay()}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 py-3.5 text-sm font-extrabold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
          >
            <CheckCircle2 className="h-4 w-4" />
            {paying ? "Confirming..." : "Complete Automatic Payment (Dev)"}
          </button>
        )}

        <p className="text-xs text-slate-500">
          Waiting for automatic payment confirmation — this page advances automatically.
        </p>
      </div>
    </div>
  );
}
