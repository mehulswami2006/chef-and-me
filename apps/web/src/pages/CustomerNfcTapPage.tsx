import { CheckCircle2, Wifi, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { apiFetch, ApiError } from "../lib/api";
import { clearActiveBooking, loadActiveBooking } from "../lib/storage";

export function CustomerNfcTapPage() {
  const { tableId } = useParams<{ tableId: string }>();
  const [searchParams] = useSearchParams();
  const nfcToken = searchParams.get("nfc") ?? "";

  const [result, setResult] = useState<{
    tableLabel: string;
    status: string;
    action: "OCCUPIED" | "VACATED";
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!tableId || !nfcToken) {
      setError("Missing NFC tag token.");
      return;
    }

    const activeBooking = loadActiveBooking();
    void apiFetch<{
      tableLabel: string;
      status: string;
      action: "OCCUPIED" | "VACATED";
    }>(`/api/tables/${tableId}/nfc-tap`, {
      method: "POST",
      body: JSON.stringify({
        nfcToken,
        bookingId:
          activeBooking?.tableId === tableId ? activeBooking.id : null,
      }),
    })
      .then((res) => {
        setResult(res);
        if (res.action === "VACATED") {
          clearActiveBooking();
        }
      })
      .catch((err) => {
        setError(err instanceof ApiError ? err.message : "NFC tap failed");
      });
  }, [nfcToken, tableId]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
      <div className="w-full max-w-md space-y-4 rounded-3xl border border-slate-800 bg-slate-900 p-6 text-center shadow-2xl">
        {result ? (
          <>
            <CheckCircle2 className="mx-auto h-14 w-14 text-emerald-400" />
            <h1 className="text-2xl font-black text-white">
              {result.action === "OCCUPIED"
                ? `Seated at ${result.tableLabel}`
                : `Left ${result.tableLabel}`}
            </h1>
            <p className="text-sm text-slate-400">
              {result.action === "OCCUPIED"
                ? "Your table is now marked OCCUPIED. Tap this NFC tag again when you leave."
                : "Thank you for dining with us! Your table is now marked AVAILABLE."}
            </p>
            {result.action === "OCCUPIED" && (
              <Link
                to={`/?table=${tableId}`}
                className="block rounded-2xl bg-orange-500 py-3.5 text-sm font-extrabold text-slate-950"
              >
                Order Food for {result.tableLabel}
              </Link>
            )}
          </>
        ) : error ? (
          <>
            <WifiOff className="mx-auto h-12 w-12 text-amber-400" />
            <h1 className="text-xl font-bold text-white">NFC Check-In Notice</h1>
            <p className="text-sm text-amber-200">{error}</p>
            <Link
              to={`/?table=${tableId}`}
              className="block rounded-2xl bg-orange-500 py-3 text-sm font-extrabold text-slate-950"
            >
              Open Menu
            </Link>
          </>
        ) : (
          <>
            <Wifi className="mx-auto h-12 w-12 animate-pulse text-orange-400" />
            <p className="text-sm text-slate-300">Updating table status...</p>
          </>
        )}
      </div>
    </div>
  );
}
