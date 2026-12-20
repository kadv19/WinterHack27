import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import { ProtectedRoute, RoleRedirect } from "./auth/ProtectedRoute";
import { AppShell } from "./layouts/AppShell";
import { LoginPage } from "./pages/LoginPage";
import { SignUpPage } from "./pages/SignUpPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ShelterHomePage } from "./pages/shelter/ShelterHomePage";
import { VolunteerHomePage } from "./pages/volunteer/VolunteerHomePage";
import { LeadHomePage } from "./pages/lead/LeadHomePage";
import { AdminHomePage } from "./pages/admin/AdminHomePage";
import { AdminLedgerPage } from "./pages/admin/AdminLedgerPage";
import { AdminImpactPage } from "./pages/admin/AdminImpactPage";
import { ToastProvider } from "./components/ToastProvider";
import { OfflineBanner } from "./components/OfflineBanner";

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <BrowserRouter>
          <OfflineBanner />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignUpPage />} />
            <Route path="/" element={<RoleRedirect />} />

            <Route element={<ProtectedRoute allow={["shelter"]} />}>
              <Route element={<AppShell />}>
                <Route path="/shelter" element={<ShelterHomePage />} />
              </Route>
            </Route>

            <Route element={<ProtectedRoute allow={["volunteer"]} />}>
              <Route element={<AppShell />}>
                <Route path="/volunteer" element={<VolunteerHomePage />} />
              </Route>
            </Route>

            <Route element={<ProtectedRoute allow={["lead"]} />}>
              <Route element={<AppShell />}>
                <Route path="/lead" element={<LeadHomePage />} />
              </Route>
            </Route>

            <Route element={<ProtectedRoute allow={["admin"]} />}>
              <Route element={<AppShell />}>
                <Route path="/admin" element={<AdminHomePage />} />
                <Route path="/admin/impact" element={<AdminImpactPage />} />
                <Route path="/admin/ledger" element={<AdminLedgerPage />} />
              </Route>
            </Route>

            <Route path="/home" element={<Navigate to="/" replace />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </AuthProvider>
  );
}
