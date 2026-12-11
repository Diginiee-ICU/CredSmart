import React from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "next-themes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, HashRouter, Routes, Route, Navigate, Outlet, useLocation, useParams, useSearchParams } from "react-router-dom";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { OrgProvider, useOrganization } from "@/hooks/useOrganization";
import { WhiteLabelProvider, useWhiteLabel } from "@/context/WhiteLabelContext";
import { FeatureAccessProvider } from "@/hooks/useFeatureAccess";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import AppLayout from "@/components/AppLayout";
import { ProductsProvider } from "@/context/ProductsContext";
import { NetworkInvoicesProvider } from "@/hooks/useNetworkInvoices";
import { ROUTE_PATHS, MANAGER_ROLES, isRouteAllowedForRole, resolvePostLoginRoute } from "@/config/routes";
import { LegacyRedirect } from "@/components/routing/LegacyRedirect";
import { BillingLockdownGuard, SleekRouteLoader } from "@/components/routing/BillingLockdownGuard";
import ScrollToTop from "@/components/ScrollToTop";
import { NativePlatformBridge } from "@/components/native/NativePlatformBridge";
import { isNativePlatform } from "@/services/nativeCapacitor";
import { MobileAppStartingCards } from "@/components/mobile/MobileAppStartingCards";

// Direct page imports for core business operations (instantaneous 0ms rendering)
import Dashboard from "@/pages/Dashboard";
import POSBilling from "@/pages/POSBilling";
import Parties from "@/pages/Parties";
import Items from "@/pages/Items";
import Sales from "@/pages/Sales";
import Auth from "@/pages/Auth";
import NotFound from "@/pages/NotFound";
import { CrmApp } from "@/crm";
import { ColdLaunchHub } from "@/components/portal/ColdLaunchHub";

// Lazy-loaded secondary operations & sub-systems (drastically reduces initial JS bundle & parse time)
const Analytics = React.lazy(() => import("@/pages/Analytics"));
const Purchases = React.lazy(() => import("@/pages/Purchases"));
const Suppliers = React.lazy(() => import("@/pages/Suppliers"));
const Customers = React.lazy(() => import("@/pages/Customers"));

// Lazy-loaded secondary pages & public marketing routes (drastically reduces initial JS bundle & parse time)
const BusinessSettings = React.lazy(() => import("@/pages/BusinessSettings"));
const InvoiceSettings = React.lazy(() => import("@/pages/InvoiceSettings"));
const PrintSettings = React.lazy(() => import("@/pages/PrintSettings"));
const WhiteLabelSettings = React.lazy(() => import("@/pages/WhiteLabelSettings"));
const Reports = React.lazy(() => import("@/pages/Reports"));
const VendorDiscovery = React.lazy(() => import("@/pages/VendorDiscovery"));
const Inventory = React.lazy(() => import("@/pages/Inventory"));
const Godown = React.lazy(() => import("@/pages/Godown"));
const Staff = React.lazy(() => import("@/pages/Staff"));
const AdminPortal = React.lazy(() => import("@/pages/AdminPortal"));
const PurchaseReturns = React.lazy(() => import("@/pages/PurchaseReturns"));
const CustomerLedger = React.lazy(() => import("@/pages/CustomerLedger"));
const ActivityLog = React.lazy(() => import("@/pages/ActivityLog"));
const Expenses = React.lazy(() => import("@/pages/Expenses"));
const CashAndBank = React.lazy(() => import("@/pages/CashAndBank"));
const EInvoicing = React.lazy(() => import("@/pages/EInvoicing"));
const EwayBillDashboard = React.lazy(() => import("@/pages/EwayBillDashboard"));
const EwayBillHub = React.lazy(() => import("@/pages/EwayBillHub"));
const CreateSalesInvoice = React.lazy(() => import("@/pages/CreateSalesInvoice"));
const NetworkHub = React.lazy(() => import("@/pages/NetworkHub"));
const AutomatedBills = React.lazy(() => import("@/pages/AutomatedBills"));
const BarcodeGenerator = React.lazy(() => import("@/pages/BarcodeGenerator"));
const Landing = React.lazy(() => import("@/pages/Landing"));
const PrivacyPolicy = React.lazy(() => import("@/pages/PrivacyPolicy"));
const TermsOfService = React.lazy(() => import("@/pages/TermsOfService"));
const Features = React.lazy(() => import("@/pages/public/Features"));
const Pricing = React.lazy(() => import("@/pages/public/Pricing"));
const GstBillingGuide = React.lazy(() => import("@/pages/public/GstBillingGuide"));
const CompareVyapar = React.lazy(() => import("@/pages/public/CompareVyapar"));
const CompareMyBillBook = React.lazy(() => import("@/pages/public/CompareMyBillBook"));
const CompareTally = React.lazy(() => import("@/pages/public/CompareTally"));
const TallyImport = React.lazy(() => import("@/pages/TallyImport"));
const BarcodeGuide = React.lazy(() => import("@/pages/public/BarcodeGuide"));
const EInvoicingGuide = React.lazy(() => import("@/pages/public/EInvoicingGuide"));
const About = React.lazy(() => import("@/pages/public/About"));
const Contact = React.lazy(() => import("@/pages/public/Contact"));
const Security = React.lazy(() => import("@/pages/public/Security"));
const FaqPage = React.lazy(() => import("@/pages/public/FaqPage"));
const StorefrontManager = React.lazy(() => import("@/pages/StorefrontManager"));
const PublicStorefront = React.lazy(() => import("@/pages/public/PublicStorefront"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      refetchOnWindowFocus: false,
    },
  },
});

export { SleekRouteLoader };

function ProtectedRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return <SleekRouteLoader />;
  }

  if (!user) {
    return <Navigate to={ROUTE_PATHS.auth} replace />;
  }

  return <Outlet />;
}

function RoleProtectedRoute({ allowedRoles }: { allowedRoles: readonly string[] | string[] }) {
  const { user, loading: authLoading } = useAuth();
  const { userRole, userPermissions, loading: orgLoading } = useOrganization();
  const location = useLocation();

  if (authLoading || orgLoading) {
    return <SleekRouteLoader />;
  }

  if (!user) {
    return <Navigate to={ROUTE_PATHS.auth} replace />;
  }

  const effectiveRole = userRole || "store_owner";
  const currentPath = location.pathname || window.location.pathname;

  if (!allowedRoles.includes(effectiveRole) && !isRouteAllowedForRole(currentPath, effectiveRole, userPermissions)) {
    return <Navigate to={ROUTE_PATHS.checkout} replace />;
  }

  return <Outlet />;
}

function AdminProtectedRoute() {
  const { user, loading: authLoading } = useAuth();
  const { userRole, loading: orgLoading } = useOrganization();
  const { isPlatformAdmin } = useWhiteLabel();

  if (authLoading || orgLoading) {
    return <SleekRouteLoader />;
  }

  if (!user) {
    return <Navigate to={ROUTE_PATHS.auth} replace />;
  }

  const email = String(user?.email || "").trim().toLowerCase();
  const isAshwin = email === "ashwinbishnoi05@gmail.com";
  const hasAdminRole = userRole === "super_admin" || userRole === "admin";
  const hasAccess = isPlatformAdmin || isAshwin || hasAdminRole;

  if (!hasAccess) {
    toast.error("Access Denied: Admin Control Center is restricted to Platform Administrators.");
    return <Navigate to={ROUTE_PATHS.pos} replace />;
  }

  return <Outlet />;
}

function BillingIndexRedirect() {
  const { userRole } = useOrganization();
  const dest = userRole === "cashier" ? ROUTE_PATHS.pos : ROUTE_PATHS.dashboard;
  return <Navigate to={dest} replace />;
}

function AppEntryRoute() {
  const { user, loading } = useAuth();
  const { userRole } = useOrganization();

  if (loading) {
    return <SleekRouteLoader />;
  }

  if (!user) {
    return <Navigate to={ROUTE_PATHS.auth} replace />;
  }

  const dest = resolvePostLoginRoute(userRole);
  return <Navigate to={dest} replace />;
}

function BrandSlugEntry() {
  const { brandSlug } = useParams<{ brandSlug: string }>();
  const [searchParams] = useSearchParams();
  const slug = String(brandSlug || "").trim().toLowerCase();
  if (!slug) {
    return <Navigate to={ROUTE_PATHS.auth} replace />;
  }
  const newParams = new URLSearchParams(searchParams);
  newParams.set("brand", slug);
  return <Navigate to={`/auth?${newParams.toString()}`} replace />;
}

function AuthRoute() {
  const { user, loading } = useAuth();
  const { userRole } = useOrganization();
  const [searchParams] = useSearchParams();
  const hasBrandParam = Boolean(searchParams.get("brand"));

  if (loading) {
    return <SleekRouteLoader />;
  }

  // Only auto-redirect away if user is signed in AND not viewing/testing a branded portal URL
  if (user && !hasBrandParam) {
    const dest = resolvePostLoginRoute(userRole);
    return <Navigate to={dest} replace />;
  }

  return <Auth />;
}

export const isDesktopApp = typeof window !== "undefined" && (
  Boolean((window as any).credsmartDesktop?.isDesktop) ||
  window.location.protocol === "file:"
);
const AppRouter = isDesktopApp ? HashRouter : BrowserRouter;

function HomeRoute() {
  const { user, loading } = useAuth();
  const portalActive = typeof window !== "undefined" ? sessionStorage.getItem("credsmart_launch_portal_active") : null;

  if (loading) {
    return <SleekRouteLoader />;
  }

  // Priority 1: Cold launch for Native Mobile (Capacitor), Desktop Standalone (Electron), or Standalone PWA
  const isStandaloneApp = isNativePlatform() || isDesktopApp || (typeof window !== "undefined" && window.matchMedia("(display-mode: standalone)").matches);
  if (isStandaloneApp && !portalActive) {
    const onboardingCompleted = typeof window !== "undefined" && localStorage.getItem("credsmart_onboarding_completed") === "true";
    if (!onboardingCompleted && isNativePlatform()) {
      return <MobileAppStartingCards />;
    }
    return <ColdLaunchHub />;
  }

  // Priority 2: Active portal routing if portalActive is explicitly set
  if (portalActive === "crm") {
    return <Navigate to="/crm" replace />;
  }
  if (portalActive === "billing") {
    if (user) return <Navigate to="/billing/dashboard" replace />;
    return <Navigate to="/auth" replace />;
  }

  // Priority 3: Desktop Web / Browser Mode
  if (user) {
    return <Navigate to="/billing/dashboard" replace />;
  }

  // Default for unauthenticated web visitors: SEO Marketing Landing Page
  return <Landing />;
}

// Wrapper for public marketing routes: on mobile app, redirect to App Starting Cards / Auth
function PublicMarketingRoute({ element }: { element: React.ReactElement }) {
  if (isNativePlatform() || (typeof window !== "undefined" && window.matchMedia("(display-mode: standalone)").matches)) {
    return <Navigate to={ROUTE_PATHS.landing} replace />;
  }
  return element;
}

const App = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
        <TooltipProvider>
        <AuthProvider>
          <OrgProvider>
            <WhiteLabelProvider>
              <FeatureAccessProvider>
              <NetworkInvoicesProvider>
                <ProductsProvider>
                <Toaster />
                <Sonner />
                <NativePlatformBridge />
                <AppRouter>
                  <ScrollToTop />
                  <React.Suspense fallback={<SleekRouteLoader />}>
                    <Routes>
                    {/* Public & Mobile App Routes */}
                    <Route path={ROUTE_PATHS.landing} element={<HomeRoute />} />
                    <Route path="/onboarding" element={<MobileAppStartingCards />} />
                    <Route path="/app" element={<AppEntryRoute />} />
                    <Route path="/b/:brandSlug" element={<BrandSlugEntry />} />
                    <Route path={ROUTE_PATHS.auth} element={<AuthRoute />} />
                    <Route path={ROUTE_PATHS.features} element={<PublicMarketingRoute element={<Features />} />} />
                    <Route path={ROUTE_PATHS.pricing} element={<PublicMarketingRoute element={<Pricing />} />} />
                    <Route path={ROUTE_PATHS.gstBillingGuide} element={<PublicMarketingRoute element={<GstBillingGuide />} />} />
                    <Route path={ROUTE_PATHS.compareVyapar} element={<PublicMarketingRoute element={<CompareVyapar />} />} />
                    <Route path={ROUTE_PATHS.compareMyBillBook} element={<PublicMarketingRoute element={<CompareMyBillBook />} />} />
                    <Route path={ROUTE_PATHS.compareTally} element={<PublicMarketingRoute element={<CompareTally />} />} />
                    <Route path={ROUTE_PATHS.barcodeGuide} element={<PublicMarketingRoute element={<BarcodeGuide />} />} />
                    <Route path={ROUTE_PATHS.eInvoicingGuide} element={<PublicMarketingRoute element={<EInvoicingGuide />} />} />
                    <Route path={ROUTE_PATHS.about} element={<PublicMarketingRoute element={<About />} />} />
                    <Route path={ROUTE_PATHS.contact} element={<PublicMarketingRoute element={<Contact />} />} />
                    <Route path={ROUTE_PATHS.security} element={<PublicMarketingRoute element={<Security />} />} />
                    <Route path={ROUTE_PATHS.faq} element={<PublicMarketingRoute element={<FaqPage />} />} />
                    <Route path={ROUTE_PATHS.privacyPolicy} element={<PrivacyPolicy />} />
                    <Route path={ROUTE_PATHS.termsOfService} element={<TermsOfService />} />
                    <Route path={ROUTE_PATHS.publicStorefront} element={<PublicStorefront />} />
                    <Route path={ROUTE_PATHS.publicCatalogue} element={<PublicStorefront />} />
                    <Route path={ROUTE_PATHS.publicCatalogueShort} element={<PublicStorefront />} />

                    {/* Dedicated Standalone Lovable CRM Subsystem */}
                    <Route path="/crm/*" element={<CrmApp />} />

                    {/* Dedicated POS & Billing Portal protected by BillingLockdownGuard and AppLayout */}
                    <Route element={<ProtectedRoutes />}>
                      <Route element={<BillingLockdownGuard />}>
                        <Route element={<AppLayout />}>
                          <Route path="/billing" element={<BillingIndexRedirect />} />
                          <Route path={ROUTE_PATHS.checkout} element={<POSBilling />} />
                          <Route path={ROUTE_PATHS.pos} element={<POSBilling />} />
                          <Route path={ROUTE_PATHS.storefront} element={<StorefrontManager />} />
                          <Route path={ROUTE_PATHS.parties} element={<Parties />} />
                          <Route path={ROUTE_PATHS.items} element={<Items />} />
                          <Route path={ROUTE_PATHS.inventory} element={<Inventory />} />
                          <Route path={ROUTE_PATHS.godown} element={<Godown />} />
                          <Route path={ROUTE_PATHS.customers} element={<Customers />} />
                          <Route path={ROUTE_PATHS.customerLedger} element={<CustomerLedger />} />
                          <Route path={ROUTE_PATHS.partyLedger} element={<CustomerLedger />} />
                          <Route path={ROUTE_PATHS.tallyImport} element={<TallyImport />} />
                          <Route path={ROUTE_PATHS.sales} element={<Sales />} />
                          <Route path={ROUTE_PATHS.salesCreate} element={<CreateSalesInvoice mode="sales" />} />
                          <Route path={ROUTE_PATHS.quotationsCreate} element={<CreateSalesInvoice mode="quotation" />} />
                          <Route path={ROUTE_PATHS.deliveryChallansCreate} element={<CreateSalesInvoice mode="delivery_challan" />} />
                          <Route path={ROUTE_PATHS.proformaCreate} element={<CreateSalesInvoice mode="proforma_invoice" />} />
                          <Route path={ROUTE_PATHS.salesHistory} element={<Sales />} />
                          <Route path={ROUTE_PATHS.network} element={<NetworkHub />} />
                          <Route path={ROUTE_PATHS.ewayBill} element={<EwayBillHub />} />

                          {/* Restricted to Managers & Owners & Super Admin */}
                          <Route element={<RoleProtectedRoute allowedRoles={MANAGER_ROLES} />}>
                            <Route path={ROUTE_PATHS.dashboard} element={<Dashboard />} />
                            <Route path={ROUTE_PATHS.purchases} element={<Purchases />} />
                            <Route path={ROUTE_PATHS.purchasesCreate} element={<CreateSalesInvoice mode="purchase" />} />
                            <Route path={ROUTE_PATHS.discovery} element={<VendorDiscovery />} />
                            <Route path={ROUTE_PATHS.suppliers} element={<Suppliers />} />
                            <Route path={ROUTE_PATHS.purchaseReturns} element={<PurchaseReturns />} />
                            <Route path={ROUTE_PATHS.analytics} element={<Analytics />} />
                            <Route path={ROUTE_PATHS.reports} element={<Reports />} />
                            <Route path={ROUTE_PATHS.cashBank} element={<CashAndBank />} />
                            <Route path={ROUTE_PATHS.eInvoicing} element={<EInvoicing />} />
                            <Route path={ROUTE_PATHS.automatedBills} element={<AutomatedBills />} />
                            <Route path={ROUTE_PATHS.expenses} element={<Expenses />} />
                            <Route path={ROUTE_PATHS.barcode} element={<BarcodeGenerator />} />
                            <Route path={ROUTE_PATHS.settings} element={<BusinessSettings />} />
                            <Route path={ROUTE_PATHS.businessSettings} element={<BusinessSettings />} />
                            <Route path={ROUTE_PATHS.invoiceSettings} element={<InvoiceSettings />} />
                            <Route path={ROUTE_PATHS.printSettings} element={<PrintSettings />} />
                            <Route path={ROUTE_PATHS.whiteLabelSettings} element={<WhiteLabelSettings />} />
                            <Route path={ROUTE_PATHS.settingsReminders} element={<Navigate to={ROUTE_PATHS.settings} replace />} />
                            <Route path={ROUTE_PATHS.settingsCaSharing} element={<Navigate to={ROUTE_PATHS.reports} replace />} />
                            <Route path={ROUTE_PATHS.settingsPricing} element={<Navigate to={ROUTE_PATHS.pricing} replace />} />
                            <Route path={ROUTE_PATHS.settingsRefer} element={<Navigate to={ROUTE_PATHS.settings} replace />} />
                            <Route path={ROUTE_PATHS.settingsHelp} element={<Navigate to={ROUTE_PATHS.faq} replace />} />
                            <Route path={ROUTE_PATHS.staff} element={<Staff />} />
                            <Route path={ROUTE_PATHS.activityLog} element={<ActivityLog />} />
                          </Route>

                          {/* Restricted strictly to Platform Admins, Super Admins & Admins */}
                          <Route element={<AdminProtectedRoute />}>
                            <Route path={ROUTE_PATHS.admin} element={<AdminPortal />} />
                          </Route>
                        </Route>
                      </Route>
                    </Route>

                      {/* 36 Universal Legacy Redirects with Parameter & Query Preservation */}
                      <Route path="/bill" element={<LegacyRedirect to="/billing/pos" />} />
                      <Route path="/billing/bill" element={<LegacyRedirect to="/billing/pos" />} />
                      <Route path="/dashboard" element={<LegacyRedirect to="/billing/dashboard" />} />
                      <Route path="/pos" element={<LegacyRedirect to="/billing/pos" />} />
                      <Route path="/checkout" element={<LegacyRedirect to="/billing/pos" />} />
                      <Route path="/sales" element={<LegacyRedirect to="/billing/sales" />} />
                      <Route path="/sales/create" element={<LegacyRedirect to="/billing/sales/create" />} />
                      <Route path="/quotations/create" element={<LegacyRedirect to="/billing/quotations/create" />} />
                      <Route path="/delivery-challans/create" element={<LegacyRedirect to="/billing/delivery-challans/create" />} />
                      <Route path="/proforma/create" element={<LegacyRedirect to="/billing/proforma/create" />} />
                      <Route path="/sales-history" element={<LegacyRedirect to="/billing/sales-history" />} />
                      <Route path="/purchases" element={<LegacyRedirect to="/billing/purchases" />} />
                      <Route path="/purchases/create" element={<LegacyRedirect to="/billing/purchases/create" />} />
                      <Route path="/network" element={<LegacyRedirect to="/billing/network" />} />
                      <Route path="/purchase-returns" element={<LegacyRedirect to="/billing/purchase-returns" />} />
                      <Route path="/discovery" element={<LegacyRedirect to="/billing/discovery" />} />
                      <Route path="/items" element={<LegacyRedirect to="/billing/items" />} />
                      <Route path="/inventory" element={<LegacyRedirect to="/billing/inventory" />} />
                      <Route path="/godown" element={<LegacyRedirect to="/billing/godown" />} />
                      <Route path="/barcode" element={<LegacyRedirect to="/billing/barcode" />} />
                      <Route path="/parties" element={<LegacyRedirect to="/billing/parties" />} />
                      <Route path="/parties/:partyType/:partyId" element={<LegacyRedirect to="/billing/parties/:partyType/:partyId" />} />
                      <Route path="/customers" element={<LegacyRedirect to="/billing/customers" />} />
                      <Route path="/customers/:id/ledger" element={<LegacyRedirect to="/billing/customers/:id/ledger" />} />
                      <Route path="/suppliers" element={<LegacyRedirect to="/billing/suppliers" />} />
                      <Route path="/storefront" element={<LegacyRedirect to="/billing/storefront" />} />
                      <Route path="/tally-import" element={<LegacyRedirect to="/billing/tally-import" />} />
                      <Route path="/reports" element={<LegacyRedirect to="/billing/reports" />} />
                      <Route path="/analytics" element={<LegacyRedirect to="/billing/analytics" />} />
                      <Route path="/cash-bank" element={<LegacyRedirect to="/billing/cash-bank" />} />
                      <Route path="/expenses" element={<LegacyRedirect to="/billing/expenses" />} />
                      <Route path="/e-invoicing" element={<LegacyRedirect to="/billing/e-invoicing" />} />
                      <Route path="/eway-bill" element={<LegacyRedirect to="/billing/eway-bill" />} />
                      <Route path="/automated-bills" element={<LegacyRedirect to="/billing/automated-bills" />} />
                      <Route path="/settings" element={<LegacyRedirect to="/billing/settings" />} />
                      <Route path="/settings/business" element={<LegacyRedirect to="/billing/settings/business" />} />
                      <Route path="/settings/invoice" element={<LegacyRedirect to="/billing/settings/invoice" />} />
                      <Route path="/settings/print" element={<LegacyRedirect to="/billing/settings/print" />} />
                      <Route path="/settings/white-label" element={<LegacyRedirect to="/billing/settings/white-label" />} />
                      <Route path="/white-label" element={<LegacyRedirect to="/billing/settings/white-label" />} />
                      <Route path="/whitelabel" element={<LegacyRedirect to="/billing/settings/white-label" />} />
                      <Route path="/billing/white-label" element={<LegacyRedirect to="/billing/settings/white-label" />} />
                      <Route path="/billing/settings/whitelabel" element={<LegacyRedirect to="/billing/settings/white-label" />} />
                      <Route path="/settings/reminders" element={<LegacyRedirect to="/billing/settings" />} />
                      <Route path="/settings/ca-sharing" element={<LegacyRedirect to="/billing/reports" />} />
                      <Route path="/settings/pricing" element={<LegacyRedirect to="/pricing" />} />
                      <Route path="/settings/refer" element={<LegacyRedirect to="/billing/settings" />} />
                      <Route path="/settings/help" element={<LegacyRedirect to="/faq" />} />
                      <Route path="/staff" element={<LegacyRedirect to="/billing/staff" />} />
                      <Route path="/activity-log" element={<LegacyRedirect to="/billing/activity-log" />} />
                      <Route path="/admin" element={<LegacyRedirect to="/billing/admin" />} />

                      {/* Global 404 Catch-All */}
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                  </React.Suspense>
                </AppRouter>
              </ProductsProvider>
            </NetworkInvoicesProvider>
          </FeatureAccessProvider>
          </WhiteLabelProvider>
        </OrgProvider>
        </AuthProvider>
      </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
