import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ChefInventoryPage } from "./pages/ChefInventoryPage";
import { ChefKdsPage } from "./pages/ChefKdsPage";
import { ChefReportsPage } from "./pages/ChefReportsPage";
import { ChefSettingsPage } from "./pages/ChefSettingsPage";
import { CustomerBookPage } from "./pages/CustomerBookPage";
import { CustomerBookingStatusPage } from "./pages/CustomerBookingStatusPage";
import { CustomerMenuPage } from "./pages/CustomerMenuPage";
import { CustomerNfcTapPage } from "./pages/CustomerNfcTapPage";
import { CustomerOrderPage } from "./pages/CustomerOrderPage";
import { CustomerPayPage } from "./pages/CustomerPayPage";
import { KioskScannerPage } from "./pages/KioskScannerPage";
import { StaffLoginPage } from "./pages/StaffLoginPage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<CustomerMenuPage />} />
        <Route path="/book" element={<CustomerBookPage />} />
        <Route path="/booking/:id" element={<CustomerBookingStatusPage />} />
        <Route path="/pay/:orderId" element={<CustomerPayPage />} />
        <Route path="/order/:orderId" element={<CustomerOrderPage />} />
        <Route path="/t/:tableId" element={<CustomerNfcTapPage />} />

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
