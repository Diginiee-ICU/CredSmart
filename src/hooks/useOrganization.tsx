import { useState, useEffect, createContext, useContext, ReactNode, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { seedProductsByBusinessType } from "@/data/seed-products";
import { productsApi } from "@/services/productsApi";
import { settingsApi } from "@/services/settingsApi";

export const ACTIVE_ORG_KEY = "credsmart_active_org_id";
const PENDING_ONBOARDING_KEY = "credsmart_pending_onboarding_v1";
const LEGACY_PENDING_ONBOARDING_KEY = "nexis_pending_onboarding_v1";
const PENDING_ONBOARDING_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_BUSINESS_TYPE = "General Store";
const DEFAULT_TAX_RATE = 18;
const DEFAULT_INVOICE_PREFIX = "INV";

export interface OrgData {
  id: string;
  name: string;
  legal_name?: string;
  address: string;
  city?: string;
  state?: string;
  state_code?: string;
  pincode?: string;
  phone: string;
  email: string;
  gstin: string;
  pan: string;
  invoice_prefix: string;
  logo_url: string;
  tax_rate: number;
  business_type: string;
  bank_name?: string;
  account_number?: string;
  ifsc?: string;
  account_holder?: string;
  upi_id?: string;
}

export interface OrgContextValue {
  org: OrgData | null;
  orgId: string | null;
  organizations: OrgData[];
  loading: boolean;
  refresh: () => Promise<void>;
  userRole: string | null;
  userPermissions: Record<string, boolean> | null;
  switchOrganization: (id: string) => Promise<void>;
  createOrganization: (data: {
    name: string;
    business_type?: string;
    address?: string;
    phone?: string;
    email?: string;
    gstin?: string;
    pan?: string;
    tax_rate?: number;
    invoice_prefix?: string;
    logo_url?: string;
    bankName?: string;
    accountNumber?: string;
    ifsc?: string;
    accountHolder?: string;
    upiId?: string;
  }) => Promise<string | null>;
}

export interface PendingOnboardingData {
  email: string;
  storeName: string;
  businessType: string;
  storeAddress: string;
  storePhone: string;
  storeEmail: string;
  gstin: string;
  pan: string;
  taxRate: number;
  invoicePrefix: string;
  bankName?: string;
  accountNumber?: string;
  ifsc?: string;
  accountHolder?: string;
  upiId?: string;
  suitePreference?: "billing" | "crm" | "both";
  scrapedProducts: Array<{
    name: string;
    barcode: string;
    brand: string;
    category: string;
    costPrice: number;
    mrp: number;
  }>;
}

interface OnboardingProductSeed {
  name: string;
  barcode: string;
  brand: string;
  category: string;
  imageUrl?: string;
  costPrice: number;
  mrp: number;
  stock: number;
  batchNumber: string;
}

// Minimal shape for scraped product payloads coming from onboarding flows
interface ScrapedProductMinimal {
  name?: string;
  barcode?: string;
  brand?: string;
  category?: string;
  costPrice?: number | string;
  mrp?: number | string;
}

interface MembershipRow {
  organization_id: string;
  role: string;
}

// Lightweight typed view of organization rows returned from Supabase
interface OrganizationRow {
  id: string;
  name?: string;
  address?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  pan?: string;
  invoice_prefix?: string;
  logo_url?: string;
  tax_rate?: number;
  business_type?: string;
}

type BootstrapOrgResult = {
  organization_id: string;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// eslint-disable-next-line react-refresh/only-export-components
export const getPendingOnboarding = (): PendingOnboardingData | null => {
  try {
    const raw = localStorage.getItem(PENDING_ONBOARDING_KEY) || localStorage.getItem(LEGACY_PENDING_ONBOARDING_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw);

    // New format: { __savedAt: number, payload: PendingOnboardingData }
    if (parsed && typeof parsed === "object" && "__savedAt" in parsed && "payload" in parsed) {
      const savedAt = Number((parsed as { __savedAt?: unknown }).__savedAt) || 0;
      if (Date.now() - savedAt > PENDING_ONBOARDING_TTL_MS) {
        localStorage.removeItem(PENDING_ONBOARDING_KEY);
        localStorage.removeItem(LEGACY_PENDING_ONBOARDING_KEY);
        return null;
      }
      return (parsed as { payload?: PendingOnboardingData }).payload as PendingOnboardingData;
    }

    // Legacy format: raw payload object
    return parsed as PendingOnboardingData;
  } catch {
    localStorage.removeItem(PENDING_ONBOARDING_KEY);
    localStorage.removeItem(LEGACY_PENDING_ONBOARDING_KEY);
    return null;
  }
};

// eslint-disable-next-line react-refresh/only-export-components
export const setPendingOnboarding = (payload: PendingOnboardingData) => {
  try {
    const wrapper = { __savedAt: Date.now(), payload };
    localStorage.setItem(PENDING_ONBOARDING_KEY, JSON.stringify(wrapper));
  } catch {
    // ignore storage errors
  }
};

// eslint-disable-next-line react-refresh/only-export-components
export const clearPendingOnboarding = () => {
  try {
    localStorage.removeItem(PENDING_ONBOARDING_KEY);
    localStorage.removeItem(LEGACY_PENDING_ONBOARDING_KEY);
  } catch {
    // ignore
  }
};

const productKey = (name: string, barcode: string) =>
  `${name.trim().toLowerCase()}|${barcode.trim()}`;

const isMissingBootstrapFunction = (error: { code?: string; message?: string } | null) => {
  if (!error) return false;
  if (error.code === "PGRST202") return true;
  const message = error.message?.toLowerCase() || "";
  return (
    message.includes("could not find the function") ||
    (message.includes("bootstrap_organization") && message.includes("does not exist"))
  );
};

interface LocalOrgRecord {
  id: string;
  name: string;
  business_type?: string;
  address?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  pan?: string;
  tax_rate?: number;
  invoice_prefix?: string;
  logo_url?: string;
  role?: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export const getLocalOrgRegistry = (userId: string): LocalOrgRecord[] => {
  try {
    const raw = localStorage.getItem(`credsmart_org_registry_${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

// eslint-disable-next-line react-refresh/only-export-components
export const saveLocalOrgRegistry = (userId: string, org: LocalOrgRecord) => {
  try {
    const current = getLocalOrgRegistry(userId);
    const exists = current.find((o) => o.id === org.id);
    const updated = exists
      ? current.map((o) => (o.id === org.id ? { ...o, ...org } : o))
      : [org, ...current];
    localStorage.setItem(`credsmart_org_registry_${userId}`, JSON.stringify(updated));
  } catch { /* empty */ }
};

const fetchAllMemberships = async (userId: string): Promise<MembershipRow[]> => {
  const localList = getLocalOrgRegistry(userId);
  const localMemberships: MembershipRow[] = localList.map((o) => ({
    organization_id: o.id,
    role: o.role ? String(o.role).toLowerCase() : "store_owner",
  }));

  try {
    const { data, error } = await settingsApi.getMemberships(undefined, userId);

    if (error) {
      console.warn("Notice reading organization memberships:", error.message);
      return localMemberships;
    }

    const remoteMemberships = (data || [])
      .map((d) => ({
        organization_id: d.organization_id || (d as any).org_id,
        role: d.role ? String(d.role).toLowerCase() : "store_owner",
      }))
      .filter((m) => Boolean(m.organization_id));

    // Merge remote and local without duplicates
    const map = new Map<string, MembershipRow>();
    remoteMemberships.forEach((m) => map.set(m.organization_id, m));
    localMemberships.forEach((m) => {
      if (!map.has(m.organization_id)) map.set(m.organization_id, m);
    });

    return Array.from(map.values());
  } catch {
    return localMemberships;
  }
};

const fetchMembership = async (userId: string) => {
  const all = await fetchAllMemberships(userId);
  return all.length > 0 ? all[0] : null;
};

const seedOrgProducts = async (orgId: string, payload: PendingOnboardingData | { businessType: string; scrapedProducts?: ScrapedProductMinimal[] }) => {
  const baseSeeds = seedProductsByBusinessType[payload.businessType] || seedProductsByBusinessType["Other"];
  const scraped = payload.scrapedProducts || [];

  const onboardingProducts: OnboardingProductSeed[] = [
    ...baseSeeds.map((sp) => ({
      name: sp.name,
      barcode: sp.barcode,
      brand: sp.brand,
      category: sp.category,
      costPrice: sp.batch.costPrice,
      mrp: sp.batch.mrp,
      stock: sp.batch.stock,
      batchNumber: sp.batch.batchNumber,
    })),
    ...scraped.map((sp: ScrapedProductMinimal, idx: number) => ({
      name: sp.name,
      barcode: sp.barcode,
      brand: sp.brand,
      category: sp.category,
      costPrice: Number(sp.costPrice) || 0,
      mrp: Number(sp.mrp) || 0,
      stock: 0,
      batchNumber: `IMPORTED-${String(idx + 1).padStart(2, "0")}`,
    })),

  ].filter((p) => p.name.trim().length > 0);

  if (onboardingProducts.length === 0) return;

  const uniqueCandidates: OnboardingProductSeed[] = [];
  const candidateKeys = new Set<string>();
  onboardingProducts.forEach((product) => {
    const key = productKey(product.name, product.barcode);
    if (candidateKeys.has(key)) return;
    candidateKeys.add(key);
    uniqueCandidates.push(product);
  });

  if (uniqueCandidates.length === 0) return;

  try {
    const createdResults = await Promise.all(
      uniqueCandidates.map((product) =>
        productsApi.createProduct(
          {
            name: product.name,
            barcode: product.barcode,
            brand: product.brand,
            category: product.category,
          },
          orgId
        )
      )
    );

    const insertedProducts = createdResults
      .map((r) => r.data)
      .filter((p): p is NonNullable<typeof p> => Boolean(p && p.id));

    if (insertedProducts.length === 0) return;

    const batchesToInsert = insertedProducts
      .map((product) => {
        const match = uniqueCandidates.find(
          (candidate) => productKey(candidate.name, candidate.barcode) === productKey(product.name, product.barcode || "")
        );

        if (!match) return null;

        return {
          productId: product.id,
          batchNumber: match.batchNumber,
          costPrice: match.costPrice,
          mrp: match.mrp,
          stock: match.stock,
        };
      })
      .filter((batch): batch is NonNullable<typeof batch> => Boolean(batch));

    if (batchesToInsert.length === 0) return;

    await productsApi.bulkUpsertBatches(batchesToInsert, orgId);
  } catch (err) {
    console.warn("Product/batch seed notice:", err);
  }
};

const saveOrgBankAndUpi = (
  orgId: string,
  details: {
    businessName: string;
    phone?: string;
    email?: string;
    address?: string;
    gstin?: string;
    pan?: string;
    bankName?: string;
    accountNumber?: string;
    ifsc?: string;
    accountHolder?: string;
    upiId?: string;
  }
) => {
  try {
    const bankAccounts = details.accountNumber
      ? [
          {
            id: `bank_${Date.now()}`,
            bankName: details.bankName || "",
            accountNumber: details.accountNumber,
            ifsc: details.ifsc || "",
            branch: "",
            accountHolder: details.accountHolder || details.businessName,
            isDefault: true,
          },
        ]
      : [];

    const businessSettings = {
      businessName: details.businessName,
      phone: details.phone || "",
      email: details.email || "",
      billingAddress: details.address || "",
      gstin: details.gstin || "",
      pan: details.pan || "",
      upiId: details.upiId || "",
      bankAccounts,
    };

    localStorage.setItem(`credsmart_business_settings_${orgId}`, JSON.stringify(businessSettings));
    localStorage.setItem("credsmart_business_settings", JSON.stringify(businessSettings));

    // Also update invoice settings QR & bank
    const invoiceSettingsRaw = localStorage.getItem("credsmart_invoice_settings");
    if (invoiceSettingsRaw) {
      try {
        const parsed = JSON.parse(invoiceSettingsRaw);
        parsed.bankAccounts = bankAccounts;
        parsed.selectedBankAccountId = bankAccounts[0]?.id || '';
        if (details.upiId) {
          parsed.selectedPaymentQrUpi = details.upiId;
        }
        localStorage.setItem("credsmart_invoice_settings", JSON.stringify(parsed));
      } catch { /* empty */ }
    }
  } catch (e) {
    console.warn("Failed to cache organization bank & upi details:", e);
  }
};

const provisionOrganization = async (
  user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> },
  payload: PendingOnboardingData
) => {
  const generatedOrgId = crypto.randomUUID();
  let orgId: string = generatedOrgId;

  // 1. Try bootstrap RPC first
  try {
    const { data: bootstrapData } = await supabase.rpc(
      "bootstrap_organization" as never,
      {
        p_name: payload.storeName || "My Store",
        p_business_type: payload.businessType || DEFAULT_BUSINESS_TYPE,
        p_address: payload.storeAddress || "",
        p_phone: payload.storePhone || "",
        p_email: payload.storeEmail || payload.email || user.email || "",
        p_gstin: payload.gstin || "",
        p_pan: payload.pan || "",
        p_tax_rate: payload.taxRate || DEFAULT_TAX_RATE,
        p_invoice_prefix: payload.invoicePrefix || DEFAULT_INVOICE_PREFIX,
        p_logo_url: "",
      } as never
    ).maybeSingle<BootstrapOrgResult>();

    if (bootstrapData?.organization_id) {
      orgId = bootstrapData.organization_id;
    }
  } catch {
    // Ignore RPC missing error
  }

  // 2. If RPC did not create org, perform direct insert without .select()
  if (orgId === generatedOrgId) {
    try {
      const { data: createdOrg, error: insertErr } = await settingsApi.createOrganization({
        id: generatedOrgId,
        name: payload.storeName || "My Store",
        business_type: payload.businessType || DEFAULT_BUSINESS_TYPE,
        address: payload.storeAddress || "",
        phone: payload.storePhone || "",
        email: payload.storeEmail || payload.email || user.email || "",
        gstin: payload.gstin || "",
        pan: payload.pan || "",
        tax_rate: payload.taxRate || DEFAULT_TAX_RATE,
        invoice_prefix: payload.invoicePrefix || DEFAULT_INVOICE_PREFIX,
        logo_url: "",
      });

      if (createdOrg?.id) {
        orgId = createdOrg.id;
      } else if (insertErr) {
        console.warn("Direct org insert fallback notice:", insertErr.message);
        const { data: fallbackOrg } = await settingsApi.createOrganization({
          id: generatedOrgId,
          name: payload.storeName || "My Store",
        });
        if (fallbackOrg?.id) {
          orgId = fallbackOrg.id;
        }
      }
    } catch (err) {
      console.warn("Direct org provision catch notice:", err);
    }
  }

  // 3. Ensure membership is created
  try {
    await settingsApi.upsertMembership(
      {
        organization_id: orgId,
        user_id: user.id,
        role: "store_owner",
      },
      orgId
    );
  } catch (e) {
    console.warn("Membership provision upsert notice:", e);
  }

  // 4. Save to local org registry
  saveLocalOrgRegistry(user.id, {
    id: orgId,
    name: payload.storeName || "My Store",
    business_type: payload.businessType || DEFAULT_BUSINESS_TYPE,
    address: payload.storeAddress || "",
    phone: payload.storePhone || "",
    email: payload.storeEmail || payload.email || user.email || "",
    gstin: payload.gstin || "",
    pan: payload.pan || "",
    tax_rate: payload.taxRate || DEFAULT_TAX_RATE,
    invoice_prefix: payload.invoicePrefix || DEFAULT_INVOICE_PREFIX,
    logo_url: "",
    role: "store_owner",
  });

  // 5. Save Bank & UPI Details
  saveOrgBankAndUpi(orgId, {
    businessName: payload.storeName,
    phone: payload.storePhone,
    email: payload.storeEmail,
    address: payload.storeAddress,
    gstin: payload.gstin,
    pan: payload.pan,
    bankName: payload.bankName,
    accountNumber: payload.accountNumber,
    ifsc: payload.ifsc,
    accountHolder: payload.accountHolder,
    upiId: payload.upiId,
  });

  try {
    await seedOrgProducts(orgId, payload);
    clearPendingOnboarding();
  } catch (seedError) {
    console.error("Organization seeded with warnings:", seedError);
  }

  localStorage.setItem(ACTIVE_ORG_KEY, orgId);

  for (let i = 0; i < 4; i++) {
    const membership = await fetchMembership(user.id);
    if (membership) return membership;
    await wait(300 * (i + 1));
  }

  return { organization_id: orgId, role: "store_owner" };
};

const OrgContext = createContext<OrgContextValue>({
  org: null,
  orgId: null,
  organizations: [],
  loading: true,
  refresh: async () => {},
  userRole: null,
  userPermissions: null,
  switchOrganization: async () => {},
  createOrganization: async () => null,
});

export function OrgProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const [org, setOrg] = useState<OrgData | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<OrgData[]>([]);
  const [loading, setLoading] = useState(true);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userPermissions, setUserPermissions] = useState<Record<string, boolean> | null>(null);
  const provisionAttemptedRef = useRef<Set<string>>(new Set());

  const fetchOrg = useCallback(async () => {
    if (authLoading) {
      setLoading(true);
      return;
    }

    setLoading(true);

    if (!user) {
      provisionAttemptedRef.current.clear();
      setOrg(null);
      setOrgId(null);
      setOrganizations([]);
      setUserRole(null);
      setLoading(false);
      return;
    }

    try {
      let memberships = await fetchAllMemberships(user.id);
      const pending = getPendingOnboarding();
      const shouldAttemptProvision =
        memberships.length === 0 &&
        Boolean(pending) &&
        !provisionAttemptedRef.current.has(user.id);

      if (shouldAttemptProvision && pending) {
        provisionAttemptedRef.current.add(user.id);
        const newM = await provisionOrganization(
          {
            id: user.id,
            email: user.email,
            user_metadata: user.user_metadata as Record<string, unknown>,
          },
          pending
        );
        if (newM) {
          memberships = [newM];
        }
      }

      if (memberships.length === 0) {
        setOrg(null);
        setOrgId(null);
        setOrganizations([]);
        // Default to store_owner so the dashboard/billing routes remain accessible
        // while memberships are still loading or for new users with no org yet
        setUserRole("store_owner");
        return;
      }

      // Determine active organization ID
      const savedActiveOrgId = localStorage.getItem(ACTIVE_ORG_KEY);
      const matchedMembership = memberships.find((m) => m.organization_id === savedActiveOrgId) || memberships[0];
      const currentActiveOrgId = matchedMembership.organization_id;

      setOrgId(currentActiveOrgId);
      localStorage.setItem(ACTIVE_ORG_KEY, currentActiveOrgId);
      setUserRole(matchedMembership.role ? String(matchedMembership.role).toLowerCase() : "store_owner");

      // Load granular custom feature permissions
      const permsKey = `org_user_permissions_${currentActiveOrgId}_${user.id}`;
      const savedPerms = localStorage.getItem(permsKey);
      if (savedPerms) {
        try {
          setUserPermissions(JSON.parse(savedPerms));
        } catch {
          setUserPermissions(null);
        }
      } else {
        setUserPermissions(null);
      }

      // Fetch all organizations user has access to from DB
      const orgIds = memberships.map((m) => m.organization_id);
      let orgRows: OrganizationRow[] = [];
      try {
        const { data: dbRows, error: orgError } = await settingsApi.getUserOrganizations();

        if (!orgError && dbRows) {
          orgRows = (dbRows as OrganizationRow[]).filter((r) => orgIds.includes(r.id));
        } else if (orgError) {
          console.warn("Notice loading remote organization details:", orgError.message);
        }
      } catch (e) {
        console.warn("Error querying organizations:", e);
      }

      const localRegistry = getLocalOrgRegistry(user.id);

      const allOrgs: OrgData[] = memberships.map((membership) => {
        const row = orgRows.find((r) => r.id === membership.organization_id);
        const local = localRegistry.find((l) => l.id === membership.organization_id);

        let bankName = "";
        let accountNumber = "";
        let ifsc = "";
        let accountHolder = "";
        let upiId = "";

        try {
          const cached =
            localStorage.getItem(`credsmart_business_settings_${membership.organization_id}`) ||
            (membership.organization_id === currentActiveOrgId
              ? localStorage.getItem("credsmart_business_settings")
              : null);
          if (cached) {
            const parsed = JSON.parse(cached);
            upiId = parsed.upiId || "";
            if (parsed.bankAccounts && parsed.bankAccounts.length > 0) {
              const b = parsed.bankAccounts[0];
              bankName = b.bankName || "";
              accountNumber = b.accountNumber || "";
              ifsc = b.ifsc || "";
              accountHolder = b.accountHolder || "";
            }
          }
        } catch { /* empty */ }

        const name = row?.name || local?.name || "My Store";
        const address = row?.address || local?.address || "";
        const phone = row?.phone || local?.phone || "";
        const email = row?.email || local?.email || "";
        const gstin = row?.gstin || local?.gstin || "";
        const pan = row?.pan || local?.pan || "";
        const invoice_prefix = row?.invoice_prefix || local?.invoice_prefix || "INV";
        const logo_url = row?.logo_url || local?.logo_url || "";
        const tax_rate = row?.tax_rate ?? local?.tax_rate ?? 18;
        const business_type = row?.business_type || local?.business_type || DEFAULT_BUSINESS_TYPE;

        return {
          id: membership.organization_id,
          name,
          address,
          phone,
          email,
          gstin,
          pan,
          invoice_prefix,
          logo_url,
          tax_rate,
          business_type,
          bank_name: bankName,
          account_number: accountNumber,
          ifsc,
          account_holder: accountHolder,
          upi_id: upiId,
        };
      });

      setOrganizations(allOrgs);

      const activeOrgData = allOrgs.find((o) => o.id === currentActiveOrgId) || allOrgs[0] || null;
      setOrg(activeOrgData);

      if (activeOrgData?.id && activeOrgData.name) {
        // Auto-register in public storefront directory for B2B invoice name discovery
        try {
          settingsApi.upsertStorefrontSettings({
            organization_id: activeOrgData.id,
            store_name: activeOrgData.name,
            whatsapp_number: activeOrgData.phone || "",
            is_active: true,
          }, activeOrgData.id).catch(() => {});
        } catch { /* empty */ }
      }
    } catch (error) {
      console.error("Failed to initialize organization context:", error);
      setOrg(null);
      setOrgId(null);
      setOrganizations([]);
      setUserRole(null);
    } finally {
      setLoading(false);
    }
  }, [user, authLoading]);

  const switchOrganization = useCallback(async (newOrgId: string) => {
    localStorage.setItem(ACTIVE_ORG_KEY, newOrgId);
    setOrgId(newOrgId);
    const target = organizations.find((o) => o.id === newOrgId);
    if (target) {
      setOrg(target);
    }
    // Also dispatch custom event for components listening
    window.dispatchEvent(new CustomEvent("credsmart_org_changed", { detail: { orgId: newOrgId } }));
    await fetchOrg();
  }, [organizations, fetchOrg]);

  const createOrganization = useCallback(async (data: {
    name: string;
    business_type?: string;
    address?: string;
    phone?: string;
    email?: string;
    gstin?: string;
    pan?: string;
    tax_rate?: number;
    invoice_prefix?: string;
    logo_url?: string;
    bankName?: string;
    accountNumber?: string;
    ifsc?: string;
    accountHolder?: string;
    upiId?: string;
  }): Promise<string | null> => {
    if (!user) return null;
    setLoading(true);

    try {
      let effectiveOrgId = crypto.randomUUID();

      // 1. Try to create organization in backend via settingsApi
      try {
        const { data: createdOrg, error: orgError } = await settingsApi.createOrganization({
          id: effectiveOrgId,
          name: data.name.trim(),
          business_type: data.business_type || DEFAULT_BUSINESS_TYPE,
          address: data.address?.trim() || "",
          phone: data.phone?.trim() || "",
          email: data.email?.trim() || user.email || "",
          gstin: data.gstin?.trim() || "",
          pan: data.pan?.trim() || "",
          tax_rate: data.tax_rate || DEFAULT_TAX_RATE,
          invoice_prefix: data.invoice_prefix?.trim() || DEFAULT_INVOICE_PREFIX,
          logo_url: data.logo_url || "",
        });

        if (createdOrg?.id) {
          effectiveOrgId = createdOrg.id;
        } else if (orgError) {
          console.warn("Direct org insert fallback notice:", orgError.message);
          const { data: fallbackOrg } = await settingsApi.createOrganization({
            id: effectiveOrgId,
            name: data.name.trim(),
          });
          if (fallbackOrg?.id) {
            effectiveOrgId = fallbackOrg.id;
          }
        }
      } catch (err) {
        console.warn("Direct org creation catch notice:", err);
      }

      // 2. Add owner membership
      try {
        await settingsApi.upsertMembership(
          {
            organization_id: effectiveOrgId,
            user_id: user.id,
            role: "store_owner",
          },
          effectiveOrgId
        );
      } catch (err) {
        console.warn("Membership insert catch notice:", err);
      }

      // 3. Save to local org registry
      saveLocalOrgRegistry(user.id, {
        id: effectiveOrgId,
        name: data.name.trim(),
        business_type: data.business_type || DEFAULT_BUSINESS_TYPE,
        address: data.address?.trim() || "",
        phone: data.phone?.trim() || "",
        email: data.email?.trim() || user.email || "",
        gstin: data.gstin?.trim() || "",
        pan: data.pan?.trim() || "",
        tax_rate: data.tax_rate || DEFAULT_TAX_RATE,
        invoice_prefix: data.invoice_prefix?.trim() || DEFAULT_INVOICE_PREFIX,
        logo_url: data.logo_url || "",
        role: "store_owner",
      });

      // 4. Save Bank & UPI Details for the new store
      saveOrgBankAndUpi(effectiveOrgId, {
        businessName: data.name,
        phone: data.phone,
        email: data.email,
        address: data.address,
        gstin: data.gstin,
        pan: data.pan,
        bankName: data.bankName,
        accountNumber: data.accountNumber,
        ifsc: data.ifsc,
        accountHolder: data.accountHolder,
        upiId: data.upiId,
      });

      // 5. Seed standard inventory
      try {
        await seedOrgProducts(effectiveOrgId, {
          businessType: data.business_type || DEFAULT_BUSINESS_TYPE,
        });
      } catch (seedErr) {
        console.warn("Product seed for new store notice:", seedErr);
      }

      // 6. Switch active organization
      localStorage.setItem(ACTIVE_ORG_KEY, effectiveOrgId);
      setOrgId(effectiveOrgId);
      window.dispatchEvent(new CustomEvent("credsmart_org_changed", { detail: { orgId: effectiveOrgId } }));

      await fetchOrg();
      return effectiveOrgId;
    } catch (err) {
      console.error("Failed to create organization:", err);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [user, fetchOrg]);

  useEffect(() => {
    fetchOrg();

    const handlePermissionsUpdated = () => {
      if (orgId && user) {
        const permsKey = `org_user_permissions_${orgId}_${user.id}`;
        const savedPerms = localStorage.getItem(permsKey);
        if (savedPerms) {
          try {
            setUserPermissions(JSON.parse(savedPerms));
          } catch {
            setUserPermissions(null);
          }
        } else {
          setUserPermissions(null);
        }
      }
    };

    window.addEventListener("credsmart_permissions_updated", handlePermissionsUpdated);
    return () => window.removeEventListener("credsmart_permissions_updated", handlePermissionsUpdated);
  }, [fetchOrg, orgId, user]);

  return (
    <OrgContext.Provider
      value={{
        org,
        orgId,
        organizations,
        loading,
        refresh: fetchOrg,
        userRole,
        userPermissions,
        switchOrganization,
        createOrganization,
      }}
    >
      {children}
    </OrgContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useOrganization() {
  return useContext(OrgContext);
}
