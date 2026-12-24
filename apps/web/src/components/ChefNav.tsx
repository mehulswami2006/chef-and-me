import { BarChart3, ChefHat, LogOut, Package, Settings } from "lucide-react";
import { NavLink, useNavigate } from "react-router-dom";
import { apiFetch } from "../lib/api";

export function ChefNav() {
  const navigate = useNavigate();

  const handleLogout = async () => {
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    navigate("/staff/login");
  };

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition ${
      isActive
        ? "bg-orange-500 text-slate-950"
        : "text-slate-300 hover:bg-slate-800 hover:text-white"
    }`;

  return (
    <header className="border-b border-slate-800 bg-slate-900/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2 font-bold text-white">
          <ChefHat className="h-6 w-6 text-orange-400" />
          <span>Chef &amp; Me Kitchen</span>
        </div>

        <nav className="flex flex-wrap items-center gap-1.5">
          <NavLink to="/chef/kds" className={linkClass}>
            <ChefHat className="h-4 w-4" />
            KDS
          </NavLink>
          <NavLink to="/chef/inventory" className={linkClass}>
            <Package className="h-4 w-4" />
            Inventory
          </NavLink>
          <NavLink to="/chef/reports" className={linkClass}>
            <BarChart3 className="h-4 w-4" />
            Reports
          </NavLink>
          <NavLink to="/chef/settings" className={linkClass}>
            <Settings className="h-4 w-4" />
            Settings &amp; Tables
          </NavLink>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="ml-2 inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            Exit
          </button>
        </nav>
      </div>
    </header>
  );
}
