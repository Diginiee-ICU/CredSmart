-- =============================================================================
-- CredSmart Unified GST Invoicing, Multi-Voucher, E-Way Bill & B2B Network Suite
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Store Settings (org-scoped JSONB store for invoice_quick_settings, bank_accounts, invoice_signature, branding)
CREATE TABLE IF NOT EXISTS store_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    setting_key TEXT NOT NULL,
    setting_value JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, setting_key)
);

CREATE INDEX IF NOT EXISTS idx_store_settings_org_key ON store_settings(org_id, setting_key);

-- 2. Unified Documents (Sales, Purchases, Quotations, Delivery Challans, Proforma, Returns, Notes, Payments)
CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    doc_type TEXT NOT NULL,
    document_number TEXT NOT NULL,
    reference_number TEXT DEFAULT '',
    original_invoice_number TEXT DEFAULT '',
    original_invoice_date DATE,
    return_reason TEXT DEFAULT '',
    return_action TEXT DEFAULT '',
    settlement_mode TEXT DEFAULT '',
    party_id UUID,
    party_type TEXT DEFAULT 'customer',
    party_name TEXT NOT NULL DEFAULT 'Cash Sale',
    party_phone TEXT DEFAULT '',
    party_email TEXT DEFAULT '',
    party_gstin TEXT DEFAULT '',
    party_address TEXT DEFAULT '',
    billing_address TEXT DEFAULT '',
    billing_pincode TEXT DEFAULT '',
    place_of_supply TEXT DEFAULT '27-Maharashtra',
    default_tax_type TEXT NOT NULL DEFAULT 'exclusive',
    doc_date DATE NOT NULL DEFAULT CURRENT_DATE,
    due_date DATE,
    payment_terms TEXT DEFAULT 'Due on Receipt',
    payment_method TEXT DEFAULT 'Credit',
    subtotal NUMERIC(15,2) NOT NULL DEFAULT 0,
    discount_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    taxable_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    cgst_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    sgst_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    igst_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    tax_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    round_off NUMERIC(15,2) NOT NULL DEFAULT 0,
    grand_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    paid_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
    balance_due NUMERIC(15,2) NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unpaid',
    notes TEXT DEFAULT '',
    terms TEXT DEFAULT '',
    transport_details JSONB DEFAULT '{}'::jsonb,
    custom_fields JSONB DEFAULT '{}'::jsonb,
    converted_from_id UUID,
    converted_from_type TEXT DEFAULT '',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, doc_type, document_number)
);

CREATE INDEX IF NOT EXISTS idx_documents_org_type_date ON documents(org_id, doc_type, doc_date DESC);

-- 3. Unified Document Line Items
CREATE TABLE IF NOT EXISTS document_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    product_id UUID REFERENCES products(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL,
    barcode TEXT DEFAULT '',
    sku TEXT DEFAULT '',
    hsn_code TEXT DEFAULT '',
    batch_number TEXT DEFAULT '',
    expiry_date DATE,
    image_url TEXT DEFAULT '',
    quantity NUMERIC(15,3) NOT NULL DEFAULT 1,
    unit TEXT NOT NULL DEFAULT 'PCS',
    alt_unit TEXT,
    alt_qty NUMERIC(15,3),
    alt_unit_conversion NUMERIC(12,4),
    rate NUMERIC(15,2) NOT NULL DEFAULT 0,
    tax_type TEXT NOT NULL DEFAULT 'exclusive',
    discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
    discount_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
    tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
    taxable_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
    cgst_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
    sgst_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
    igst_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
    line_total NUMERIC(15,2) NOT NULL DEFAULT 0,
    sort_order INT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_document_items_doc ON document_items(document_id);

-- 4. E-Way Bills Table
CREATE TABLE IF NOT EXISTS eway_bills (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    invoice_id UUID,
    eway_bill_number TEXT NOT NULL,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_upto TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    supply_type TEXT NOT NULL DEFAULT 'O',
    sub_supply_type TEXT NOT NULL DEFAULT '1',
    sub_supply_desc TEXT DEFAULT '',
    doc_type TEXT NOT NULL DEFAULT 'INV',
    doc_no TEXT NOT NULL,
    doc_date TEXT NOT NULL,
    from_gstin TEXT DEFAULT '',
    from_trd_name TEXT NOT NULL DEFAULT '',
    from_addr1 TEXT DEFAULT '',
    from_addr2 TEXT DEFAULT '',
    from_place TEXT DEFAULT '',
    from_pincode TEXT DEFAULT '',
    from_state_code TEXT DEFAULT '27',
    to_gstin TEXT DEFAULT 'URP',
    to_trd_name TEXT NOT NULL DEFAULT '',
    to_addr1 TEXT DEFAULT '',
    to_addr2 TEXT DEFAULT '',
    to_place TEXT DEFAULT '',
    to_pincode TEXT DEFAULT '',
    to_state_code TEXT DEFAULT '27',
    total_value NUMERIC(15,2) NOT NULL DEFAULT 0,
    cgst_value NUMERIC(15,2) NOT NULL DEFAULT 0,
    sgst_value NUMERIC(15,2) NOT NULL DEFAULT 0,
    igst_value NUMERIC(15,2) NOT NULL DEFAULT 0,
    cess_value NUMERIC(15,2) NOT NULL DEFAULT 0,
    tot_inv_value NUMERIC(15,2) NOT NULL DEFAULT 0,
    trans_mode TEXT NOT NULL DEFAULT '1',
    trans_distance NUMERIC(10,2) NOT NULL DEFAULT 0,
    transporter_id TEXT DEFAULT '',
    transporter_name TEXT DEFAULT '',
    trans_doc_no TEXT DEFAULT '',
    trans_doc_date TEXT DEFAULT '',
    vehicle_no TEXT DEFAULT '',
    vehicle_type TEXT NOT NULL DEFAULT 'R',
    consolidated_ewb_no TEXT DEFAULT '',
    item_list JSONB NOT NULL DEFAULT '[]'::jsonb,
    vehicle_history JSONB NOT NULL DEFAULT '[]'::jsonb,
    cancel_reason TEXT DEFAULT '',
    cancel_remark TEXT DEFAULT '',
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_eway_bills_org ON eway_bills(org_id, created_at DESC);

-- 5. Extend existing tables idempotently
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS quotation_prefix VARCHAR(20) DEFAULT 'QTN';
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS quotation_counter INT DEFAULT 0;
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS proforma_prefix VARCHAR(20) DEFAULT 'PIF';
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS proforma_counter INT DEFAULT 0;
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS challan_prefix VARCHAR(20) DEFAULT 'DC';
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS challan_counter INT DEFAULT 0;
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS return_prefix VARCHAR(20) DEFAULT 'RET';
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS return_counter INT DEFAULT 0;
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS payment_prefix VARCHAR(20) DEFAULT 'PAY';
ALTER TABLE invoice_sequences ADD COLUMN IF NOT EXISTS payment_counter INT DEFAULT 0;

ALTER TABLE products ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC(15,3) DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS alt_unit TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS alt_unit_conversion NUMERIC(12,4);
ALTER TABLE products ADD COLUMN IF NOT EXISTS item_kind TEXT DEFAULT 'general';
ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC(15,2) DEFAULT 0;

ALTER TABLE customers ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS state_code VARCHAR(10) DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS trade_name TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS shipping_address TEXT DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'General';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_period_days INT DEFAULT 30;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS custom_fields JSONB DEFAULT '{}'::jsonb;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS linked_org_id UUID;

ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS state_code VARCHAR(10) DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS trade_name TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS shipping_address TEXT DEFAULT '';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'General';
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(15,2) DEFAULT 0;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS credit_period_days INT DEFAULT 30;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS custom_fields JSONB DEFAULT '{}'::jsonb;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS linked_org_id UUID;

ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS organization_id UUID;
ALTER TABLE credit_transactions ADD COLUMN IF NOT EXISTS payment_mode VARCHAR(50) DEFAULT 'Cash';

ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS source_document_id UUID;
ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS sender_user_name TEXT DEFAULT '';
ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS taxable_total NUMERIC(15,2) DEFAULT 0;
ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS cgst_total NUMERIC(15,2) DEFAULT 0;
ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS sgst_total NUMERIC(15,2) DEFAULT 0;
ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS igst_total NUMERIC(15,2) DEFAULT 0;
ALTER TABLE network_invoices ADD COLUMN IF NOT EXISTS round_off NUMERIC(15,2) DEFAULT 0;

ALTER TABLE network_notifications ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'inward';
ALTER TABLE network_notifications ADD COLUMN IF NOT EXISTS action_url TEXT DEFAULT '';
ALTER TABLE network_notifications ADD COLUMN IF NOT EXISTS action_label TEXT DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_network_no_self_recipient'
  ) THEN
    ALTER TABLE network_invoices
      ADD CONSTRAINT chk_network_no_self_recipient
      CHECK (sender_org_id IS DISTINCT FROM recipient_org_id);
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
