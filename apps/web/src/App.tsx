import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ChefInventoryPage } from "./pages/ChefInventoryPage";
import { ChefKdsPage } from "./pages/ChefKdsPage";
import { ChefReportsPage } from "./pages/ChefReportsPage";
import { ChefSettingsPage } from "./pages/ChefSettingsPage";
import { KioskScannerPage } from "./pages/KioskScannerPage";
import { StaffLoginPage } from "./pages/StaffLoginPage";

function CustomerPlaceholder() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 p-6 text-center">
      <h1 className="text-2xl font-bold text-white">Chef and Me</h1>
      <p className="mt-2 text-sm text-slate-400">
        Customer menu &amp; pickup UI coming in Stage 5.
      </p>
      <a
        href="/staff/login"
        className="mt-4 rounded-xl bg-orange-500 px-4 py-2 text-sm font-bold text-slate-950"
      >
        Staff / Chef Login
      </a>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<CustomerPlaceholder />} />
        <Route path="/staff/login" element={<StaffLoginPage />} />
        <Route path="/chef/kds" element={<ChefKdsPage />} />
        <Route path="/chef/inventory" element={<ChefInventoryPage />} />
        <Route path="/chef/reports" element={<ChefReportsPage />} />
        <Route path="/chef/settings" element={<ChefSettingsPage />} />
        <Route path="/kiosk/scanner" element={<KioskScannerPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
