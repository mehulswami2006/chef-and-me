import type { TableStatus } from "@chef-and-me/shared";
import { ArrowLeft, CalendarCheck, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiFetch, ApiError } from "../lib/api";
import { getSocket } from "../lib/socket";
import { saveActiveBooking } from "../lib/storage";

interface TableAvail {
  id: string;
  label: string;
  capacity: number;
  liveStatus: TableStatus;
  availableForSlot: boolean;
}

export function CustomerBookPage() {
  const navigate = useNavigate();
  const [startLocal, setStartLocal] = useState(() => {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  });
  const [partySize, setPartySize] = useState(2);
  const [tables, setTables] = useState<TableAvail[]>([]);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadAvailability = useCallback(async () => {
    const iso = new Date(startLocal).toISOString();
    const res = await apiFetch<{ tables: TableAvail[] }>(
      `/api/tables/availability?startTime=${encodeURIComponent(iso)}&partySize=${partySize}`,
    );
    setTables(res.tables);
  }, [partySize, startLocal]);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

  useEffect(() => {
    const socket = getSocket();
    const join = () => socket.emit("join:menu");
    const onTableChange = (payload: { tableId: string; status: TableStatus }) => {
      setTables((prev) =>
        prev.map((t) =>
          t.id === payload.tableId ? { ...t, liveStatus: payload.status } : t,
        ),
      );
    };
    if (socket.connected) join();
    socket.on("connect", join);
    socket.on("table:status_changed", onTableChange);
    return () => {
      socket.off("connect", join);
      socket.off("table:status_changed", onTableChange);
    };
  }, []);

  const submitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTableId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        booking: {
          id: string;
          bookingCode: string;
          bookingToken: string;
          tableId: string;
        };
        tableLabel: string;
      }>("/api/bookings", {
        method: "POST",
        body: JSON.stringify({
          tableId: selectedTableId,
          startTime: new Date(startLocal).toISOString(),
          partySize,
          customerName,
          customerPhone,
        }),
      });

      saveActiveBooking({
        id: res.booking.id,
        bookingToken: res.booking.bookingToken,
        bookingCode: res.booking.bookingCode,
        tableId: res.booking.tableId,
        tableLabel: res.tableLabel,
      });

      navigate(`/booking/${res.booking.id}?token=${res.booking.bookingToken}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not book table");
      void loadAvailability();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-6">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-400 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Menu
          </Link>
          <span className="text-xs text-slate-500">15-min check-in grace window</span>
        </div>

        <div className="rounded-3xl border border-slate-800 bg-slate-900 p-6">
          <div className="mb-5 flex items-center gap-3">
            <CalendarCheck className="h-7 w-7 text-orange-400" />
            <div>
              <h1 className="text-xl font-bold text-white">Book a Seat</h1>
              <p className="text-xs text-slate-400">
                Tap the table&apos;s NFC tag on arrival to mark it Occupied.
              </p>
            </div>
          </div>

          <div className="mb-5 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-bold uppercase text-slate-400">
                Date &amp; Time
              </label>
              <input
                type="datetime-local"
                value={startLocal}
                onChange={(e) => setStartLocal(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold uppercase text-slate-400">
                Party Size
              </label>
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-slate-400" />
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={partySize}
                  onChange={(e) =>
                    setPartySize(Math.max(1, Number.parseInt(e.target.value, 10) || 1))
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
                />
              </div>
            </div>
          </div>

          <div className="mb-6 grid grid-cols-2 gap-3">
            {tables.map((t) => {
              const selected = selectedTableId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={!t.availableForSlot}
                  onClick={() => setSelectedTableId(t.id)}
                  className={`rounded-2xl border p-4 text-left transition ${
                    !t.availableForSlot
                      ? "cursor-not-allowed border-slate-800 bg-slate-950/50 opacity-45"
                      : selected
                        ? "border-orange-400 bg-orange-500/20"
                        : "border-slate-700 bg-slate-950 hover:border-slate-500"
                  }`}
                >
                  <div className="font-bold text-white">{t.label}</div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    Up to {t.capacity} seats · {t.liveStatus}
                  </div>
                </button>
              );
            })}
          </div>

          <form onSubmit={(e) => void submitBooking(e)} className="space-y-3">
            <input
              type="text"
              required
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Your Name"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
            />
            <input
              type="tel"
              required
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="Phone Number"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
            />

            {error && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={!selectedTableId || loading}
              className="w-full rounded-2xl bg-orange-500 py-3.5 text-sm font-extrabold text-slate-950 hover:bg-orange-400 disabled:opacity-40"
            >
              {loading ? "Reserving..." : "Confirm Seat Reservation"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
