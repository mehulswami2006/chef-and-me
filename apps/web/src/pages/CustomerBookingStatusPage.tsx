import type { BookingStatus, TableStatus } from "@chef-and-me/shared";
import { AlertTriangle, CheckCircle2, Clock, UtensilsCrossed } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { apiFetch, ApiError, formatRupees } from "../lib/api";
import { getSocket } from "../lib/socket";
import { clearActiveBooking } from "../lib/storage";

interface BookingDetail {
  id: string;
  tableId: string;
  bookingCode: string;
  partySize: number;
  startTime: string;
  endTime: string;
  status: BookingStatus;
  vacancyPromptSentAt: string | null;
}

export function CustomerBookingStatusPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [tableLabel, setTableLabel] = useState<string>("");
  const [tableStatus, setTableStatus] = useState<TableStatus>("RESERVED");
  const [lateFeePaise, setLateFeePaise] = useState(5000);
  const [latePayment, setLatePayment] = useState<{
    providerPaymentId: string;
    qrDataUrl: string;
    amountPaise: number;
  } | null>(null);
  const [vacancyPrompt, setVacancyPrompt] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id || !token) return;
    const res = await apiFetch<{
      booking: BookingDetail;
      tableLabel: string;
      tableStatus: TableStatus;
      lateFeePaise: number;
    }>(`/api/bookings/${id}?token=${encodeURIComponent(token)}`);
    setBooking(res.booking);
    setTableLabel(res.tableLabel);
    setTableStatus(res.tableStatus);
    setLateFeePaise(res.lateFeePaise);
    setVacancyPrompt(Boolean(res.booking.vacancyPromptSentAt));
    if (res.booking.status === "COMPLETED" || res.booking.status === "NO_SHOW") {
      clearActiveBooking();
    }
  }, [id, token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!id) return;
    const socket = getSocket();
    const join = () => socket.emit("join:booking", id);

    const onLateWarning = () => void load();
    const onExtended = () => {
      setLatePayment(null);
      void load();
    };
    const onVacancyCheck = () => setVacancyPrompt(true);
    const onTableStatus = (p: { tableId: string; status: TableStatus }) => {
      if (booking && p.tableId === booking.tableId) {
        setTableStatus(p.status);
      }
    };

    if (socket.connected) join();
    socket.on("connect", join);
    socket.on("booking:late_warning", onLateWarning);
    socket.on("booking:extended", onExtended);
    socket.on("booking:vacancy_check", onVacancyCheck);
    socket.on("table:status_changed", onTableStatus);
    return () => {
      socket.off("connect", join);
      socket.off("booking:late_warning", onLateWarning);
      socket.off("booking:extended", onExtended);
      socket.off("booking:vacancy_check", onVacancyCheck);
      socket.off("table:status_changed", onTableStatus);
    };
  }, [booking, id, load]);

  const startLateFeePay = async () => {
    if (!id) return;
    const res = await apiFetch<{
      payment: {
        providerPaymentId: string;
        qrDataUrl: string;
        amountPaise: number;
      };
    }>(`/api/bookings/${id}/pay-late-fee`, {
      method: "POST",
      body: JSON.stringify({ bookingToken: token }),
    });
    setLatePayment(res.payment);
  };

  const simulateLateFeePaid = async () => {
    if (!latePayment) return;
    await apiFetch("/api/dev/simulate-payment", {
      method: "POST",
      body: JSON.stringify({ providerPaymentId: latePayment.providerPaymentId }),
    });
    setLatePayment(null);
    await load();
  };

  const respondVacancy = async (action: "STEPPED_AWAY" | "FINISHED") => {
    if (!id) return;
    await apiFetch(`/api/bookings/${id}/vacancy-response`, {
      method: "POST",
      body: JSON.stringify({ action, bookingToken: token }),
    });
    setVacancyPrompt(false);
    setMsg(
      action === "STEPPED_AWAY"
        ? "Got it — keeping your table reserved while you step away."
        : "Thanks! Your table has been marked Available.",
    );
    await load();
  };

  const manualCheckInOrLeave = async (kind: "check-in" | "leave") => {
    if (!id) return;
    try {
      await apiFetch(`/api/bookings/${id}/${kind}`, {
        method: "POST",
        body: JSON.stringify({ bookingToken: token }),
      });
      await load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : "Action failed");
    }
  };

  if (!booking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        Loading booking...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 px-4 py-8">
      <div className="mx-auto max-w-md space-y-5 rounded-3xl border border-slate-800 bg-slate-900 p-6">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Booking {booking.bookingCode}
            </div>
            <h1 className="text-2xl font-black text-white">{tableLabel}</h1>
          </div>
          <span className="rounded-full bg-orange-500/20 px-3 py-1 text-xs font-bold text-orange-300">
            {booking.status} · {tableStatus}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Clock className="h-4 w-4 text-orange-400" />
          Slot: {new Date(booking.startTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}{" "}
          – {new Date(booking.endTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </div>

        {msg && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">
            {msg}
          </div>
        )}

        {booking.status === "LATE_WARNING" && (
          <div className="space-y-3 rounded-2xl border border-amber-500/50 bg-amber-500/10 p-4">
            <div className="flex items-center gap-2 font-bold text-amber-300">
              <AlertTriangle className="h-5 w-5" />
              You&apos;re past your check-in window!
            </div>
            <p className="text-xs text-amber-200">
              Pay the {formatRupees(lateFeePaise)} Late-Hold Fee to keep {tableLabel}{" "}
              reserved; otherwise it will be released automatically.
            </p>
            {!latePayment ? (
              <button
                type="button"
                onClick={() => void startLateFeePay()}
                className="w-full rounded-xl bg-amber-500 py-2.5 text-xs font-extrabold text-slate-950"
              >
                Pay {formatRupees(lateFeePaise)} Late-Hold Fee
              </button>
            ) : (
              <div className="space-y-2 text-center">
                <img
                  src={latePayment.qrDataUrl}
                  alt="Late fee QR"
                  className="mx-auto h-36 w-36 rounded-xl bg-white p-1"
                />
                <button
                  type="button"
                  onClick={() => void simulateLateFeePaid()}
                  className="w-full rounded-xl bg-emerald-500 py-2 text-xs font-bold text-slate-950"
                >
                  Confirm Late Fee Paid (Dev)
                </button>
              </div>
            )}
          </div>
        )}

        {vacancyPrompt && booking.status === "CHECKED_IN" && (
          <div className="space-y-3 rounded-2xl border border-indigo-500/40 bg-indigo-950/30 p-4">
            <p className="text-sm font-bold text-white">
              Your table appears empty. Have you finished your meal, or did you just
              step away (e.g., washroom)?
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void respondVacancy("STEPPED_AWAY")}
                className="rounded-xl bg-indigo-500 py-2.5 text-xs font-bold text-white"
              >
                Just Stepped Away
              </button>
              <button
                type="button"
                onClick={() => void respondVacancy("FINISHED")}
                className="rounded-xl bg-slate-800 py-2.5 text-xs font-bold text-slate-200"
              >
                I&apos;ve Finished
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          {(booking.status === "CONFIRMED" || booking.status === "LATE_WARNING") && (
            <button
              type="button"
              onClick={() => void manualCheckInOrLeave("check-in")}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 py-3 text-sm font-extrabold text-slate-950"
            >
              <CheckCircle2 className="h-4 w-4" />
              I&apos;m Seated at {tableLabel}
            </button>
          )}
          {booking.status === "CHECKED_IN" && (
            <button
              type="button"
              onClick={() => void manualCheckInOrLeave("leave")}
              className="w-full rounded-2xl border border-slate-700 bg-slate-800 py-3 text-sm font-bold text-white"
            >
              I&apos;m Leaving Table
            </button>
          )}
          <Link
            to={`/?table=${booking.tableId}`}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-orange-500 py-3 text-sm font-extrabold text-slate-950"
          >
            <UtensilsCrossed className="h-4 w-4" />
            Order Food for This Seat
          </Link>
        </div>
      </div>
    </div>
  );
}
