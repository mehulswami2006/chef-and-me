import type { StaffRole } from "@chef-and-me/shared";
import { ChefHat, Delete, QrCode, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiFetch, ApiError } from "../lib/api";

export function StaffLoginPage() {
  const navigate = useNavigate();
  const [role, setRole] = useState<StaffRole>("CHEF");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submitPin = async (value = pin) => {
    if (value.length < 4) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{
        staff: { id: string; name: string; role: StaffRole };
      }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ pin: value, role }),
      });

      if (res.staff.role === "KIOSK") {
        navigate("/kiosk/scanner");
      } else {
        navigate("/chef/kds");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
      setPin("");
    } finally {
      setLoading(false);
    }
  };

  const appendDigit = (digit: string) => {
    if (pin.length >= 8) return;
    const next = pin + digit;
    setPin(next);
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 py-8">
      <div className="w-full max-w-md rounded-3xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <ChefHat className="h-7 w-7 text-orange-400" />
            <div>
              <h1 className="text-xl font-bold text-white">Staff Access</h1>
              <p className="text-xs text-slate-400">Chef and Me Kitchen &amp; Kiosk</p>
            </div>
          </div>
          <Link
            to="/"
            className="text-xs font-medium text-slate-400 hover:text-white"
          >
            Customer Menu →
          </Link>
        </div>

        <div className="mb-5 grid grid-cols-3 gap-2 rounded-2xl bg-slate-950 p-1.5">
          {(
            [
              { id: "CHEF", label: "Chef", icon: ChefHat },
              { id: "OWNER", label: "Owner", icon: ShieldCheck },
              { id: "KIOSK", label: "Scanner Kiosk", icon: QrCode },
            ] as const
          ).map((r) => {
            const Icon = r.icon;
            const active = role === r.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setRole(r.id);
                  setError(null);
                }}
                className={`flex flex-col items-center gap-1 rounded-xl py-2.5 text-xs font-semibold transition ${
                  active
                    ? "bg-orange-500 text-slate-950"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                <Icon className="h-4 w-4" />
                {r.label}
              </button>
            );
          })}
        </div>

        <div className="mb-4 rounded-2xl border border-slate-800 bg-slate-950 px-4 py-3 text-center">
          <div className="text-xs uppercase tracking-wider text-slate-500">
            Enter {role} PIN
          </div>
          <div className="mt-1 h-8 text-2xl font-bold tracking-[0.45em] text-white">
            {"•".repeat(pin.length) || (
              <span className="text-sm font-normal tracking-normal text-slate-600">
                4+ digits
              </span>
            )}
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-center text-sm text-rose-300">
            {error}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2.5">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => appendDigit(d)}
              className="h-14 rounded-2xl bg-slate-800 text-xl font-bold text-white transition active:scale-95 hover:bg-slate-700"
            >
              {d}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setPin((p) => p.slice(0, -1))}
            className="flex h-14 items-center justify-center rounded-2xl bg-slate-800 text-slate-300 hover:bg-slate-700"
            aria-label="Backspace"
          >
            <Delete className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => appendDigit("0")}
            className="h-14 rounded-2xl bg-slate-800 text-xl font-bold text-white hover:bg-slate-700"
          >
            0
          </button>
          <button
            type="button"
            disabled={loading || pin.length < 4}
            onClick={() => void submitPin()}
            className="h-14 rounded-2xl bg-emerald-500 text-sm font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
          >
            {loading ? "..." : "Enter"}
          </button>
        </div>

        <p className="mt-4 text-center text-xs text-slate-500">
          Default seeded PINs — Owner: 1111 · Chef: 2222 · Kiosk: 3333
        </p>
      </div>
    </div>
  );
}
