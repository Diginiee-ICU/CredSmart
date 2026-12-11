import { partiesApi } from "@/services/partiesApi";
import { extractStateCode } from "@/utils/invoiceCalculations";

export type PartyType = "customer" | "supplier";

export interface PartyRecord {
  id: string;
  org_id: string;
  party_type: PartyType;
  name: string;
  company_name?: string;
  trade_name?: string;
  phone: string;
  email: string;
  address: string;
  shipping_address?: string;
  city: string;
  state: string;
  state_code: string;
  pincode: string;
  gstin: string;
  pan: string;
  category?: string;
  credit_limit?: number;
  credit_period_days?: number;
  opening_balance: number;
  balance_type: "receivable" | "payable";
  custom_fields?: Record<string, unknown>;
  linked_org_id?: string | null;
  step_rate?: number;
  apply_volume_tier_discount?: boolean;
  is_active: boolean;
  created_at?: string;
}

export interface CreditTransactionRecord {
  id: string;
  org_id: string;
  party_type: PartyType;
  party_id: string;
  type: "credit" | "debit" | "payment";
  amount: number;
  payment_mode: string;
  description: string;
  reference_id: string;
  reference_type: string;
  created_at: string;
}

function mapPartyRow(row: any, partyType: PartyType): PartyRecord {
  const gstin = String(row.gstin || "").trim().toUpperCase();
  return {
    id: row.id,
    org_id: row.org_id || row.organization_id || "",
    party_type: partyType,
    name: row.name || "",
    company_name: row.company_name || row.trade_name || row.name || "",
    trade_name: row.trade_name || "",
    phone: row.phone || "",
    email: row.email || "",
    address: row.address || "",
    shipping_address: row.shipping_address || "",
    city: row.city || "",
    state: row.state || "",
    state_code: row.state_code || extractStateCode(gstin) || "",
    pincode: row.pincode || "",
    gstin,
    pan: row.pan || (gstin.length >= 12 ? gstin.slice(2, 12) : ""),
    category: row.category || "General",
    credit_limit: Number(row.credit_limit || 0),
    credit_period_days: Number(row.credit_period_days || 30),
    opening_balance: Number(row.opening_balance ?? row.balance ?? 0),
    balance_type: row.balance_type || (partyType === "supplier" ? "payable" : "receivable"),
    custom_fields: row.custom_fields || {},
    linked_org_id: row.linked_org_id || null,
    step_rate: Number(row.step_rate || 0),
    apply_volume_tier_discount: row.apply_volume_tier_discount !== false,
    is_active: row.is_active !== false,
    created_at: row.created_at,
  };
}

export const partiesService = {
  async listCustomers(orgId: string): Promise<PartyRecord[]> {
    if (!orgId) return [];
    const { data, error } = await partiesApi.getCustomers(orgId, { sort: "name", order: "asc" });
    if (error) throw new Error(error.message);
    return (data || [])
      .filter((row: any) => row.is_active !== false)
      .map((row: any) => mapPartyRow(row, "customer"));
  },

  async listSuppliers(orgId: string): Promise<PartyRecord[]> {
    if (!orgId) return [];
    const { data, error } = await partiesApi.getSuppliers(orgId, { sort: "name", order: "asc" });
    if (error) throw new Error(error.message);
    return (data || [])
      .filter((row: any) => row.is_active !== false)
      .map((row: any) => mapPartyRow(row, "supplier"));
  },

  async createCustomer(
    orgId: string,
    input: Partial<PartyRecord> & { name: string }
  ): Promise<PartyRecord> {
    const gstin = (input.gstin || "").trim().toUpperCase();
    const { data, error } = await partiesApi.createCustomer(
      {
        organization_id: orgId,
        name: input.name.trim(),
        company_name: input.company_name || input.trade_name || input.name.trim(),
        trade_name: input.trade_name || input.company_name || "",
        phone: input.phone || "",
        email: input.email || "",
        address: input.address || "",
        shipping_address: input.shipping_address || "",
        city: input.city || "",
        state: input.state || "",
        state_code: input.state_code || extractStateCode(gstin) || "27",
        pincode: input.pincode || "",
        gstin,
        pan: input.pan || (gstin.length >= 12 ? gstin.slice(2, 12) : ""),
        category: input.category || "General",
        credit_limit: Number(input.credit_limit || 0),
        credit_period_days: Number(input.credit_period_days || 30),
        opening_balance: Number(input.opening_balance || 0),
        balance_type: input.balance_type || "receivable",
        custom_fields: input.custom_fields || {},
      },
      orgId
    );
    if (error || !data) throw new Error(error?.message || "Failed to create customer");
    return mapPartyRow(data, "customer");
  },

  async updateCustomer(
    orgId: string,
    customerId: string,
    patch: Partial<PartyRecord>
  ): Promise<PartyRecord> {
    const payload: Record<string, unknown> = {};
    if (patch.name !== undefined) payload.name = patch.name.trim();
    if (patch.company_name !== undefined) payload.company_name = patch.company_name.trim();
    if (patch.trade_name !== undefined) payload.trade_name = patch.trade_name.trim();
    if (patch.phone !== undefined) payload.phone = patch.phone.trim();
    if (patch.email !== undefined) payload.email = patch.email.trim();
    if (patch.address !== undefined) payload.address = patch.address.trim();
    if (patch.shipping_address !== undefined) payload.shipping_address = patch.shipping_address.trim();
    if (patch.city !== undefined) payload.city = patch.city.trim();
    if (patch.state !== undefined) payload.state = patch.state.trim();
    if (patch.state_code !== undefined) payload.state_code = patch.state_code.trim();
    if (patch.pincode !== undefined) payload.pincode = patch.pincode.trim();
    if (patch.gstin !== undefined) payload.gstin = patch.gstin.trim().toUpperCase();
    if (patch.pan !== undefined) payload.pan = patch.pan.trim().toUpperCase();
    if (patch.category !== undefined) payload.category = patch.category.trim();
    if (patch.credit_limit !== undefined) payload.credit_limit = Number(patch.credit_limit || 0);
    if (patch.credit_period_days !== undefined) payload.credit_period_days = Number(patch.credit_period_days || 30);
    if (patch.opening_balance !== undefined) payload.opening_balance = Number(patch.opening_balance || 0);
    if (patch.balance_type !== undefined) payload.balance_type = patch.balance_type;
    if (patch.custom_fields !== undefined) payload.custom_fields = patch.custom_fields;

    const { data, error } = await partiesApi.updateCustomer(customerId, payload, orgId);
    if (error || !data) throw new Error(error?.message || "Failed to update customer");
    return mapPartyRow(data, "customer");
  },

  async createSupplier(
    orgId: string,
    input: Partial<PartyRecord> & { name: string }
  ): Promise<PartyRecord> {
    const gstin = (input.gstin || "").trim().toUpperCase();
    const { data, error } = await partiesApi.createSupplier(
      {
        organization_id: orgId,
        name: input.name.trim(),
        company_name: input.company_name || input.trade_name || input.name.trim(),
        trade_name: input.trade_name || input.company_name || "",
        phone: input.phone || "",
        email: input.email || "",
        address: input.address || "",
        shipping_address: input.shipping_address || "",
        city: input.city || "",
        state: input.state || "",
        state_code: input.state_code || extractStateCode(gstin) || "27",
        pincode: input.pincode || "",
        gstin,
        pan: input.pan || (gstin.length >= 12 ? gstin.slice(2, 12) : ""),
        category: input.category || "General",
        credit_limit: Number(input.credit_limit || 0),
        credit_period_days: Number(input.credit_period_days || 30),
        opening_balance: Number(input.opening_balance || 0),
        balance_type: input.balance_type || "payable",
        custom_fields: input.custom_fields || {},
      },
      orgId
    );
    if (error || !data) throw new Error(error?.message || "Failed to create supplier");
    return mapPartyRow(data, "supplier");
  },

  async updateSupplier(
    orgId: string,
    supplierId: string,
    patch: Partial<PartyRecord>
  ): Promise<PartyRecord> {
    const payload: Record<string, unknown> = {};
    if (patch.name !== undefined) payload.name = patch.name.trim();
    if (patch.company_name !== undefined) payload.company_name = patch.company_name.trim();
    if (patch.trade_name !== undefined) payload.trade_name = patch.trade_name.trim();
    if (patch.phone !== undefined) payload.phone = patch.phone.trim();
    if (patch.email !== undefined) payload.email = patch.email.trim();
    if (patch.address !== undefined) payload.address = patch.address.trim();
    if (patch.shipping_address !== undefined) payload.shipping_address = patch.shipping_address.trim();
    if (patch.city !== undefined) payload.city = patch.city.trim();
    if (patch.state !== undefined) payload.state = patch.state.trim();
    if (patch.state_code !== undefined) payload.state_code = patch.state_code.trim();
    if (patch.pincode !== undefined) payload.pincode = patch.pincode.trim();
    if (patch.gstin !== undefined) payload.gstin = patch.gstin.trim().toUpperCase();
    if (patch.pan !== undefined) payload.pan = patch.pan.trim().toUpperCase();
    if (patch.category !== undefined) payload.category = patch.category.trim();
    if (patch.credit_limit !== undefined) payload.credit_limit = Number(patch.credit_limit || 0);
    if (patch.credit_period_days !== undefined) payload.credit_period_days = Number(patch.credit_period_days || 30);
    if (patch.opening_balance !== undefined) payload.opening_balance = Number(patch.opening_balance || 0);
    if (patch.balance_type !== undefined) payload.balance_type = patch.balance_type;
    if (patch.custom_fields !== undefined) payload.custom_fields = patch.custom_fields;

    const { data, error } = await partiesApi.updateSupplier(supplierId, payload, orgId);
    if (error || !data) throw new Error(error?.message || "Failed to update supplier");
    return mapPartyRow(data, "supplier");
  },

  async deleteParty(orgId: string, partyType: PartyType, partyId: string): Promise<void> {
    if (!orgId || !partyId) return;
    const res =
      partyType === "customer"
        ? await partiesApi.deleteCustomer(partyId, orgId)
        : await partiesApi.deleteSupplier(partyId, orgId);
    if (res.error) throw new Error(res.error.message);
  },

  async listTransactions(
    orgId: string,
    partyType?: PartyType,
    partyId?: string
  ): Promise<CreditTransactionRecord[]> {
    if (!orgId) return [];
    const { data, error } = await partiesApi.getCreditTransactions({
      orgId,
      partyType,
      partyId,
      order: "desc",
    });
    if (error) throw new Error(error.message);
    return (data || []).map((tx: any) => ({
      id: tx.id,
      org_id: tx.org_id || tx.organization_id || orgId,
      party_type: (tx.party_type || "customer") as PartyType,
      party_id: tx.party_id,
      type: tx.type as CreditTransactionRecord["type"],
      amount: Number(tx.amount || 0),
      payment_mode: tx.payment_mode || "Cash",
      description: tx.description || "",
      reference_id: tx.reference_id || "",
      reference_type: tx.reference_type || "",
      created_at: tx.created_at || new Date().toISOString(),
    }));
  },

  async recordTransaction(
    orgId: string,
    input: Omit<CreditTransactionRecord, "id" | "org_id" | "created_at">,
    userId?: string
  ): Promise<CreditTransactionRecord> {
    const { data, error } = await partiesApi.recordCreditTransaction(
      {
        organization_id: orgId,
        party_type: input.party_type,
        party_id: input.party_id,
        type: input.type as any,
        amount: Number(input.amount || 0),
        payment_mode: input.payment_mode || "Cash",
        description: input.description || "",
        reference_id: input.reference_id || "",
        reference_type: input.reference_type || "",
        created_by: userId,
      },
      orgId
    );
    if (error || !data) throw new Error(error?.message || "Failed to record Khata transaction");
    return {
      id: data.id || `tx-${Date.now()}`,
      org_id: orgId,
      party_type: input.party_type,
      party_id: input.party_id,
      type: input.type,
      amount: Number(data.amount ?? input.amount),
      payment_mode: (data as any).payment_mode || input.payment_mode || "Cash",
      description: data.description || input.description || "",
      reference_id: data.reference_id || input.reference_id || "",
      reference_type: (data as any).reference_type || input.reference_type || "",
      created_at: data.created_at || new Date().toISOString(),
    };
  },
};
