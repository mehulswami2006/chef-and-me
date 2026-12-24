import { Printer, RefreshCw, Save, Smartphone, Wifi } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChefNav } from "../components/ChefNav";
import { apiFetch, ApiError } from "../lib/api";

interface SettingsData {
  name: string;
  upiId: string | null;
  chefDeviceCount: number;
  busyThresholdOrders: number;
  gstPercent: string;
  noShowGraceMins: number;
  pickupQrExpiryMins: number;
  nfcEnabled: boolean;
  lateFeePaise: number;
  cameraDetectionEnabled: boolean;
}

interface TableRow {
  id: string;
  label: string;
  capacity: number;
  status: "AVAILABLE" | "RESERVED" | "OCCUPIED";
  tableUrl: string;
  nfcUrl: string;
  qrDataUrl: string;
}

export function ChefSettingsPage() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [sRes, tRes] = await Promise.all([
        apiFetch<{ settings: SettingsData }>("/api/settings"),
        apiFetch<{ tables: TableRow[] }>("/api/tables"),
      ]);
      setSettings(sRes.settings);
      setTables(tRes.tables);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        navigate("/staff/login");
      }
    }
  }, [navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async () => {
    if (!settings) return;
    await apiFetch("/api/settings", {
      method: "PATCH",
      body: JSON.stringify({
        name: settings.name,
        upiId: settings.upiId,
        chefDeviceCount: settings.chefDeviceCount,
        busyThresholdOrders: settings.busyThresholdOrders,
        gstPercent: Number(settings.gstPercent),
        noShowGraceMins: settings.noShowGraceMins,
        pickupQrExpiryMins: settings.pickupQrExpiryMins,
        nfcEnabled: settings.nfcEnabled,
        lateFeePaise: settings.lateFeePaise,
        cameraDetectionEnabled: settings.cameraDetectionEnabled,
      }),
    });
    setSavedMsg("Settings saved and synced to kitchen.");
  };

  const rotateTokens = async (tableId: string) => {
    await apiFetch(`/api/tables/${tableId}/rotate-tokens`, { method: "POST" });
    await load();
  };

  if (!settings) {
    return (
      <div className="min-h-screen bg-slate-950">
        <ChefNav />
        <div className="p-8 text-center text-slate-400">Loading settings...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 pb-12">
      <ChefNav />
      <main className="mx-auto max-w-6xl space-y-8 px-4 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-white">
            Settings, Devices &amp; Tables
          </h1>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-2 rounded-xl bg-orange-500 px-5 py-2.5 text-sm font-bold text-slate-950 hover:bg-orange-400"
          >
            <Save className="h-4 w-4" />
            Save Settings
          </button>
        </div>

        {savedMsg && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-300">
            {savedMsg}
          </div>
        )}

        <section className="grid gap-4 rounded-3xl border border-slate-800 bg-slate-900 p-5 md:grid-cols-2">
          <div>
            <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
              <Smartphone className="h-4 w-4 text-orange-400" />
              Chef Device Count
            </label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { val: 1, label: "1 Device (Nav Tabs)" },
                { val: 2, label: "2+ Devices (Separate Scanner)" },
              ].map((opt) => (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() =>
                    setSettings({ ...settings, chefDeviceCount: opt.val })
                  }
                  className={`rounded-xl border px-3 py-2.5 text-xs font-bold ${
                    settings.chefDeviceCount === opt.val
                      ? "border-orange-400 bg-orange-500/20 text-orange-200"
                      : "border-slate-700 bg-slate-950 text-slate-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-400">
              Restaurant UPI ID
            </label>
            <input
              type="text"
              value={settings.upiId ?? ""}
              onChange={(e) =>
                setSettings({ ...settings, upiId: e.target.value })
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm text-white"
            />
          </div>

          <label className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-950 p-4">
            <div>
              <div className="flex items-center gap-2 font-bold text-white">
                <Wifi className="h-4 w-4 text-orange-400" />
                NFC Table Check-In / Leave
              </div>
              <p className="text-xs text-slate-400">
                Allow customers to tap NFC stickers to mark Reserved → Occupied → Available.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.nfcEnabled}
              onChange={(e) =>
                setSettings({ ...settings, nfcEnabled: e.target.checked })
              }
              className="h-5 w-5 accent-orange-500"
            />
          </label>

          <label className="flex items-center justify-between rounded-2xl border border-slate-800 bg-slate-950 p-4">
            <div>
              <div className="font-bold text-white">
                Local ML Camera Vacancy Check
              </div>
              <p className="text-xs text-slate-400">
                Sends &quot;finished or washroom?&quot; prompt when offline camera sees an empty table.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.cameraDetectionEnabled}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  cameraDetectionEnabled: e.target.checked,
                })
              }
              className="h-5 w-5 accent-orange-500"
            />
          </label>

          <div>
            <label className="mb-1 block text-xs font-bold uppercase text-slate-400">
              Late-Hold Fee (₹)
            </label>
            <input
              type="number"
              value={Math.round(settings.lateFeePaise / 100)}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  lateFeePaise: (Number.parseInt(e.target.value, 10) || 0) * 100,
                })
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold uppercase text-slate-400">
              Pickup QR Expiry (Minutes)
            </label>
            <input
              type="number"
              value={settings.pickupQrExpiryMins}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  pickupQrExpiryMins: Number.parseInt(e.target.value, 10) || 60,
                })
              }
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-bold text-white">
              Tables, Printable QR Codes &amp; NFC Links
            </h2>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              <Printer className="h-3.5 w-3.5" />
              Print Table QRs
            </button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {tables.map((t) => (
              <div
                key={t.id}
                className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-center"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">
                    {t.label} ({t.capacity}p)
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      t.status === "AVAILABLE"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : t.status === "RESERVED"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {t.status}
                  </span>
                </div>
                <img
                  src={t.qrDataUrl}
                  alt={`${t.label} QR`}
                  className="mx-auto my-3 h-36 w-36 rounded-xl bg-white p-1"
                />
                <div className="space-y-1.5 text-left text-[11px] text-slate-400">
                  <div className="truncate">
                    NFC:{" "}
                    <Link
                      to={new URL(t.nfcUrl).pathname + new URL(t.nfcUrl).search}
                      className="text-orange-400 underline"
                    >
                      {new URL(t.nfcUrl).pathname}
                    </Link>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void rotateTokens(t.id)}
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-800 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                >
                  <RefreshCw className="h-3 w-3" />
                  Rotate QR/NFC Tokens
                </button>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
