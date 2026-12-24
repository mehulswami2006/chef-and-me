import { Download } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChefNav } from "../components/ChefNav";
import { apiFetch, ApiError, formatRupees } from "../lib/api";

interface DailyReport {
  businessDate: string;
  paidOrderCount: number;
  pickedUpCount: number;
  expiredUnclaimedCount: number;
  subtotalPaise: number;
  taxPaise: number;
  totalRevenuePaise: number;
  restockNeeded: Array<{
    id: string;
    name: string;
    baseUnit: string;
    stockQty: number;
    lowStockThreshold: number;
  }>;
}

export function ChefReportsPage() {
  const navigate = useNavigate();
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [report, setReport] = useState<DailyReport | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<DailyReport>(`/api/reports/daily?date=${date}`);
      setReport(res);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        navigate("/staff/login");
      }
    }
  }, [date, navigate]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="min-h-screen bg-slate-950 pb-12">
      <ChefNav />
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-white">End-of-Day Summary</h1>
            <p className="text-sm text-slate-400">
              Revenue, GST breakdown, unclaimed QR orders &amp; tomorrow&apos;s restock list.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
            />
            <a
              href={`/api/reports/daily?date=${date}&format=csv`}
              className="inline-flex items-center gap-2 rounded-xl bg-orange-500 px-4 py-2 text-sm font-bold text-slate-950 hover:bg-orange-400"
            >
              <Download className="h-4 w-4" />
              CSV
            </a>
          </div>
        </div>

        {report && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Total Revenue"
                value={formatRupees(report.totalRevenuePaise)}
                sub={`Subtotal ${formatRupees(report.subtotalPaise)} + GST ${formatRupees(report.taxPaise)}`}
              />
              <StatCard
                label="Paid Orders"
                value={String(report.paidOrderCount)}
                sub="Confirmed upfront"
              />
              <StatCard
                label="Picked Up"
                value={String(report.pickedUpCount)}
                sub="Verified via Counter QR"
              />
              <StatCard
                label="Expired Unclaimed"
                value={String(report.expiredUnclaimedCount)}
                sub="Past 1-hour QR limit"
              />
            </div>

            <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5">
              <h2 className="mb-3 text-lg font-bold text-white">
                Tomorrow&apos;s Restock List ({report.restockNeeded.length})
              </h2>
              {report.restockNeeded.length === 0 ? (
                <p className="text-sm text-emerald-400">
                  All ingredients are above their low-stock thresholds.
                </p>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {report.restockNeeded.map((r) => (
                    <li
                      key={r.id}
                      className="flex items-center justify-between py-2.5 text-sm"
                    >
                      <span className="font-semibold text-white">{r.name}</span>
                      <span className="text-amber-300">
                        {r.stockQty} {r.baseUnit} left (min {r.lowStockThreshold}{" "}
                        {r.baseUnit})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function StatCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
      <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </div>
      <div className="mt-1 text-2xl font-black text-white">{value}</div>
      <div className="mt-1 text-xs text-slate-500">{sub}</div>
    </div>
  );
}
