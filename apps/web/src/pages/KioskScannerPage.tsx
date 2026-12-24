import type { VerifiedPickupPayload } from "@chef-and-me/shared";
import { CheckCircle2, LogOut, QrCode, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { QrScannerBox } from "../components/QrScannerBox";
import { apiFetch, ApiError } from "../lib/api";
import { playScannerDing } from "../lib/audio";

export function KioskScannerPage() {
  const navigate = useNavigate();
  const [verified, setVerified] = useState<VerifiedPickupPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void apiFetch<{ staff: { role: string } }>("/api/auth/me").catch(() => {
      navigate("/staff/login");
    });
  }, [navigate]);

  useEffect(() => {
    if (!verified && !errorMsg) return;
    const t = setTimeout(() => {
      setVerified(null);
      setErrorMsg(null);
    }, 8000);
    return () => clearTimeout(t);
  }, [verified, errorMsg]);

  const handleScan = async (qrToken: string) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    setVerified(null);
    try {
      const res = await apiFetch<{
        paymentVerified: boolean;
        order: VerifiedPickupPayload;
      }>("/api/kiosk/verify-pickup-qr", {
        method: "POST",
        body: JSON.stringify({ qrToken }),
      });
      playScannerDing();
      setVerified(res.order);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Could not verify QR code",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    navigate("/staff/login");
  };

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-6">
      <div className="mx-auto max-w-xl">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <QrCode className="h-7 w-7 text-emerald-400" />
            <div>
              <h1 className="text-xl font-bold text-white">
                Pickup QR Counter Scanner
              </h1>
              <p className="text-xs text-slate-400">
                Hold your Pickup QR code in front of the scanner
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 px-3 py-1.5 text-xs text-slate-400 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            Exit Kiosk
          </button>
        </div>

        {verified && (
          <div className="mb-6 rounded-3xl border-4 border-emerald-400 bg-emerald-950/50 p-6 text-center shadow-xl">
            <CheckCircle2 className="mx-auto mb-2 h-16 w-16 text-emerald-400" />
            <div className="text-xs font-bold uppercase tracking-widest text-emerald-300">
              Payment Verified
            </div>
            <div className="mt-1 text-3xl font-black text-white">
              Order #{verified.orderNumber}
            </div>
            <ul className="mt-4 space-y-1.5 text-sm font-semibold text-slate-100">
              {verified.items.map((it, idx) => (
                <li key={idx}>
                  {it.qty}x {it.name}
                  {it.modifiers.length > 0 && ` (+ ${it.modifiers.join(", ")})`}
                </li>
              ))}
            </ul>
          </div>
        )}

        {errorMsg && (
          <div className="mb-6 rounded-3xl border-2 border-rose-500 bg-rose-950/50 p-6 text-center">
            <XCircle className="mx-auto mb-2 h-12 w-12 text-rose-400" />
            <div className="text-lg font-bold text-rose-200">{errorMsg}</div>
          </div>
        )}

        <QrScannerBox
          disabled={busy}
          onScan={(token) => void handleScan(token)}
        />
      </div>
    </div>
  );
}
