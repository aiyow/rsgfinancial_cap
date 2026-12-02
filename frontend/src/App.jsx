import { Navigate, Route, Routes } from 'react-router-dom'
import ProtectedRoute from './components/ProtectedRoute'
import { dashboardPathFor } from './constants/routes'
import useAuth from './hooks/useAuth'
import Login from './pages/Login'
import Register from './pages/Register'
import RegisterInvite from './pages/RegisterInvite'
import VerifyEmail from './pages/VerifyEmail'
import PendingApproval from './pages/PendingApproval'
import ForgotPassword from './pages/ForgotPassword'
import ResetPassword from './pages/ResetPassword'
import AdminDashboard from './pages/admin/AdminDashboard'
import AdminUnitsPage from './pages/admin/AdminUnitsPage'
import WaterForecastDataPage, { WaterForecastDataRedirect } from './pages/shared/WaterForecastDataPage'
import AdminUnitsViewPage from './pages/admin/AdminUnitsViewPage'
import AdminUsersPage from './pages/admin/AdminUsersPage'
import RegistrationRequestsPage from './pages/admin/RegistrationRequestsPage'
import ResidentRecordsPage from './pages/admin/ResidentRecordsPage'
import OperationalDashboard from './pages/shared/OperationalDashboard'
import AdminSoaPage from './pages/admin/AdminSoaPage'
import AdminSoaBatchPage from './pages/admin/AdminSoaBatchPage'
import AdminSoaBillPage from './pages/admin/AdminSoaBillPage'
import AdminPaymentsPage from './pages/admin/AdminPaymentsPage'
import AdminPaymentPage from './pages/admin/AdminPaymentPage'
import AdminAuditLogsPage from './pages/admin/AdminAuditLogsPage'
import CollectorDashboard from './pages/collector/CollectorDashboard'
import CollectorBillingPage from './pages/collector/CollectorBillingPage'
import CollectorBillsPage from './pages/collector/CollectorBillsPage'
import CollectorBillBatchPage from './pages/collector/CollectorBillBatchPage'
import CollectorBillPage from './pages/collector/CollectorBillPage'
import CollectorPaymentsPage from './pages/collector/CollectorPaymentsPage'
import CollectorSoaTemplatePage from './pages/collector/CollectorSoaTemplatePage'
import ResidentDashboard from './pages/resident/ResidentDashboard'
import ResidentBillsPage from './pages/resident/ResidentBillsPage'
import ResidentBillPage from './pages/resident/ResidentBillPage'
import ResidentPaymentsPage from './pages/resident/ResidentPaymentsPage'
import AnalyticsPage from './pages/shared/AnalyticsPage'
import FinancialReportsPage from './pages/shared/FinancialReportsPage'
import BillingErrorsPage from './pages/shared/BillingErrorsPage'
import ProfilePage from './pages/shared/ProfilePage'
import SettingsPage from './pages/shared/SettingsPage'
import NotificationsPage from './pages/shared/NotificationsPage'

const authenticatedRoles = ['SUPER_ADMIN', 'ADMIN', 'COLLECTOR', 'RESIDENT']

function HomeRedirect() {
  const { user, initializing } = useAuth()
  if (initializing) return <div className="min-h-screen bg-slate-100" />
  return <Navigate to={user ? dashboardPathFor(user.role) : '/login'} replace />
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomeRedirect />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/register/invite" element={<RegisterInvite />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route path="/pending-approval" element={<PendingApproval />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/profile" element={<ProtectedRoute allowedRoles={authenticatedRoles}><ProfilePage /></ProtectedRoute>} />
      <Route path="/settings" element={<ProtectedRoute allowedRoles={authenticatedRoles}><SettingsPage /></ProtectedRoute>} />
      <Route path="/notifications" element={<ProtectedRoute allowedRoles={authenticatedRoles}><NotificationsPage /></ProtectedRoute>} />

      {/* ADMIN ROUTES */}
      <Route path="/admin" element={<ProtectedRoute allowedRole="ADMIN"><AdminDashboard /></ProtectedRoute>} />
      <Route path="/admin/users" element={<ProtectedRoute allowedRole="ADMIN"><Navigate to="/admin/registration-requests" replace /></ProtectedRoute>} />
      <Route path="/admin/registration-requests" element={<ProtectedRoute allowedRole="ADMIN"><RegistrationRequestsPage /></ProtectedRoute>} />
      <Route path="/admin/resident-records" element={<ProtectedRoute allowedRole="ADMIN"><ResidentRecordsPage /></ProtectedRoute>} />
      <Route path="/admin/units" element={<ProtectedRoute allowedRole="ADMIN"><AdminUnitsViewPage /></ProtectedRoute>} />
      <Route path="/admin/soa" element={<ProtectedRoute allowedRole="ADMIN"><AdminSoaPage /></ProtectedRoute>} />
      <Route path="/admin/soa/batches/:periodId" element={<ProtectedRoute allowedRole="ADMIN"><AdminSoaBatchPage /></ProtectedRoute>} />
      <Route path="/admin/soa/bills/:id" element={<ProtectedRoute allowedRole="ADMIN"><AdminSoaBillPage /></ProtectedRoute>} />
      <Route path="/admin/soa/bills/:id/view" element={<ProtectedRoute allowedRole="ADMIN"><AdminSoaBillPage readOnly /></ProtectedRoute>} />
      <Route path="/admin/payments" element={<ProtectedRoute allowedRole="ADMIN"><AdminPaymentsPage /></ProtectedRoute>} />
      <Route path="/admin/payments/:id" element={<ProtectedRoute allowedRole="ADMIN"><AdminPaymentPage /></ProtectedRoute>} />
      <Route path="/admin/analytics" element={<ProtectedRoute allowedRole="ADMIN"><AnalyticsPage /></ProtectedRoute>} />
      <Route path="/admin/forecast-data" element={<ProtectedRoute allowedRole="ADMIN"><WaterForecastDataPage /></ProtectedRoute>} />
      <Route path="/admin/soa-template" element={<ProtectedRoute allowedRole="ADMIN"><CollectorSoaTemplatePage /></ProtectedRoute>} />
      <Route path="/admin/reports" element={<ProtectedRoute allowedRole="ADMIN"><FinancialReportsPage /></ProtectedRoute>} />
      <Route path="/admin/billing-errors" element={<ProtectedRoute allowedRole="ADMIN"><BillingErrorsPage /></ProtectedRoute>} />

      <Route path="/super-admin" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><OperationalDashboard role="SUPER_ADMIN" /></ProtectedRoute>} />
      <Route path="/super-admin/users" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><AdminUsersPage /></ProtectedRoute>} />
      <Route path="/super-admin/units" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><AdminUnitsPage /></ProtectedRoute>} />
      <Route path="/super-admin/forecast-data" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><WaterForecastDataPage /></ProtectedRoute>} />
      <Route path="/super-admin/occupancy-history" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><WaterForecastDataRedirect view="occupancy" /></ProtectedRoute>} />
      <Route path="/super-admin/history-import" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><WaterForecastDataRedirect view="uploads" /></ProtectedRoute>} />
      <Route path="/super-admin/bills/:id" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><AdminSoaBillPage readOnly /></ProtectedRoute>} />
      <Route path="/super-admin/activity-log" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><AdminAuditLogsPage /></ProtectedRoute>} />
      <Route path="/super-admin/analytics" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><AnalyticsPage /></ProtectedRoute>} />
      <Route path="/super-admin/reports" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><FinancialReportsPage /></ProtectedRoute>} />

      {/* COLLECTOR ROUTES */}
      <Route path="/collector" element={<ProtectedRoute allowedRole="COLLECTOR"><CollectorDashboard /></ProtectedRoute>} />
      <Route path="/collector/billing" element={<ProtectedRoute allowedRole="COLLECTOR"><CollectorBillingPage /></ProtectedRoute>} />
      <Route path="/collector/history-import" element={<ProtectedRoute allowedRole="SUPER_ADMIN"><WaterForecastDataRedirect view="uploads" /></ProtectedRoute>} />
      <Route path="/collector/bills" element={<ProtectedRoute allowedRole="COLLECTOR"><CollectorBillsPage /></ProtectedRoute>} />
      <Route path="/collector/bills/batches/:periodId" element={<ProtectedRoute allowedRole="COLLECTOR"><CollectorBillBatchPage /></ProtectedRoute>} />
      <Route path="/collector/bills/:id" element={<ProtectedRoute allowedRole="COLLECTOR"><CollectorBillPage /></ProtectedRoute>} />
      <Route path="/collector/units" element={<ProtectedRoute allowedRole="COLLECTOR"><AdminUnitsViewPage /></ProtectedRoute>} />
      <Route path="/collector/payments" element={<ProtectedRoute allowedRole="COLLECTOR"><CollectorPaymentsPage /></ProtectedRoute>} />
      <Route path="/collector/analytics" element={<ProtectedRoute allowedRole="COLLECTOR"><AnalyticsPage /></ProtectedRoute>} />
      <Route path="/collector/reports" element={<ProtectedRoute allowedRole="COLLECTOR"><FinancialReportsPage /></ProtectedRoute>} />
      <Route path="/collector/billing-errors" element={<ProtectedRoute allowedRole="COLLECTOR"><BillingErrorsPage /></ProtectedRoute>} />

      {/* RESIDENT ROUTES */}
      <Route path="/resident" element={<ProtectedRoute allowedRole="RESIDENT"><ResidentDashboard /></ProtectedRoute>} />
      <Route path="/resident/bills" element={<ProtectedRoute allowedRole="RESIDENT"><ResidentBillsPage /></ProtectedRoute>} />
      <Route path="/resident/bills/:id" element={<ProtectedRoute allowedRole="RESIDENT"><ResidentBillPage /></ProtectedRoute>} />
      <Route path="/resident/payments" element={<ProtectedRoute allowedRole="RESIDENT"><ResidentPaymentsPage /></ProtectedRoute>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
