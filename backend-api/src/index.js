const express = require('express');
const cors = require('cors');
const zlib = require('zlib');
const pool = require('./db');

const authRoutes = require('./routes/auth');
const productsRoutes = require('./routes/products');
const inventoryRoutes = require('./routes/inventory');
const partiesRoutes = require('./routes/parties');
const invoicesRoutes = require('./routes/invoices');
const settingsRoutes = require('./routes/settings');
const adminRoutes = require('./routes/admin');
const whiteLabelRoutes = require('./routes/whiteLabel');
const uploadRoutes = require('./routes/upload');
const rpcRoutes = require('./routes/rpc');
const functionsRoutes = require('./routes/functions');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);

// HTTP Keep-Alive & Performance Headers
app.use((req, res, next) => {
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Keep-Alive', 'timeout=60, max=1000');
  next();
});

// Middleware
app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-organization-id', 'apikey', 'prefer'],
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Native Zero-Dependency GZIP Response Compression
// Compresses JSON responses > 512 bytes by ~85-90%, dramatically reducing network transfer time
app.use((req, res, next) => {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (!acceptEncoding.includes('gzip')) return next();

  const originalJson = res.json;
  res.json = function (obj) {
    if (res.headersSent) return originalJson.call(this, obj);

    const jsonString = JSON.stringify(obj);
    if (jsonString && jsonString.length > 512) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      return zlib.gzip(Buffer.from(jsonString), (err, buffer) => {
        if (err) return originalJson.call(this, obj);
        res.setHeader('Content-Length', buffer.length);
        res.send(buffer);
      });
    }
    return originalJson.call(this, obj);
  };
  next();
});

// High-Speed In-Memory Read Micro-Cache for frequent GET endpoints
// (TTL = 10 seconds, purged on mutations with CRM vs POS domain segregation)
const apiCache = new Map();
const CACHE_TTL_MS = 10000;

const isCrmPath = (urlPath) => {
  if (!urlPath) return false;
  return (
    urlPath.includes('/api/crm') ||
    urlPath.includes('/rest/v1/crm_') ||
    urlPath.includes('/rest/v1/staff_tasks') ||
    urlPath.includes('/rest/v1/attendance_records') ||
    urlPath.includes('/rest/v1/salary_profiles') ||
    urlPath.includes('/rest/v1/customer_tickets')
  );
};

app.use((req, res, next) => {
  // Invalidate cache on mutations with domain segregation (CRM vs POS)
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const orgId = req.headers['x-organization-id'] || req.body?.organization_id || req.body?.org_id || req.user?.orgId || 'global';
    const isCrmMutation = isCrmPath(req.originalUrl || req.path);
    const domainPrefix = isCrmMutation ? ':crm:' : ':billing:';

    for (const key of apiCache.keys()) {
      if (orgId !== 'global' && !key.startsWith(orgId) && !key.startsWith('global:')) {
        continue;
      }
      if (key.includes(domainPrefix)) {
        apiCache.delete(key);
      }
    }
    return next();
  }

  // Cache candidate endpoints: both /api/ and /rest/v1/ PostgREST passthroughs
  // Skip micro-caching for real-time admin/white-label governance & license states
  const bypassCache =
    req.path.startsWith('/api/white-label') ||
    req.path.startsWith('/api/admin') ||
    req.path.startsWith('/api/presence') ||
    req.path.startsWith('/api/features');

  if (req.method === 'GET' && !bypassCache && (req.path.startsWith('/api/') || req.path.startsWith('/rest/v1/'))) {
    const orgId = req.headers['x-organization-id'] || req.query.org_id || req.query.organization_id || req.user?.orgId || 'global';
    const domain = isCrmPath(req.originalUrl || req.path) ? 'crm' : 'billing';
    const cacheKey = `${orgId}:${domain}:${req.originalUrl}`;
    const cached = apiCache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cached.data);
    }

    // Intercept res.json to populate cache
    const originalJson = res.json;
    res.json = function (data) {
      if (res.statusCode >= 200 && res.statusCode < 300 && data) {
        apiCache.set(cacheKey, { timestamp: Date.now(), data });
      }
      return originalJson.call(this, data);
    };
  }

  next();
});

// Health Check
app.get('/health', async (_req, res) => {
  try {
    const result = await pool.query('SELECT NOW() as server_time');
    return res.json({
      status: 'online',
      db: 'connected',
      db_time: result.rows[0].server_time,
      cached_entries: apiCache.size,
      version: '1.1.0-speed',
    });
  } catch (err) {
    return res.status(500).json({
      status: 'error',
      db: 'disconnected',
      message: err.message,
    });
  }
});

// Mount Routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productsRoutes);
app.use('/api', inventoryRoutes); // For product-batches and adjust-stock
app.use('/api', partiesRoutes);   // For customers, suppliers, parties, credit-transactions, bank-accounts
app.use('/api', invoicesRoutes);  // For sales, purchases, purchase-invoices, expenses, returns
app.use('/api', settingsRoutes);  // For organizations, memberships, storefront-settings, locations
app.use('/api', adminRoutes);     // For presence heartbeat, live users, admin metrics, feature locks & requests
app.use('/api', whiteLabelRoutes); // For white-label branding requests, admin approval keys & tenant themes
app.use('/', uploadRoutes);       // For /api/upload/:bucket and storage
app.use('/', rpcRoutes);          // For /rpc/:fn and /rest/v1/:table
app.use('/', functionsRoutes);    // For /functions/v1/:fn edge functions

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Error Handler
app.use((err, _req, res, _next) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// Automatic Database Alignment & Self-Healing Bootstrap
(async () => {
  try {
    // 1. Ensure core schema columns and governance tables
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        full_name VARCHAR(255),
        phone VARCHAR(50),
        avatar_url TEXT,
        is_platform_admin BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name VARCHAR(255);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(50);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;

      CREATE TABLE IF NOT EXISTS user_feature_locks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        feature_key VARCHAR(100) NOT NULL,
        org_id UUID,
        organization_id UUID,
        is_locked BOOLEAN DEFAULT true,
        locked_by UUID,
        locked_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(user_id, feature_key)
      );

      CREATE TABLE IF NOT EXISTS feature_access_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        feature_key VARCHAR(100) NOT NULL,
        org_id UUID,
        organization_id UUID,
        user_email VARCHAR(255),
        user_name VARCHAR(255),
        user_role VARCHAR(50),
        reason TEXT,
        status VARCHAR(20) DEFAULT 'pending',
        reviewed_by UUID,
        reviewed_at TIMESTAMPTZ,
        admin_notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS user_presence (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL,
        org_id UUID,
        organization_id UUID,
        user_email VARCHAR(255),
        user_name VARCHAR(255),
        user_role VARCHAR(50) DEFAULT 'cashier',
        current_path VARCHAR(255),
        platform VARCHAR(50) DEFAULT 'desktop-web',
        last_active_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(user_id, organization_id)
      );

      UPDATE users SET is_platform_admin = true WHERE LOWER(email) = 'ashwinbishnoi05@gmail.com';
    `);

    // 2. Synchronize users from auth.users (Supabase GoTrue) if present
    await pool.query(`
      DO $$
      BEGIN
        IF to_regclass('auth.users') IS NOT NULL THEN
          BEGIN
            INSERT INTO public.users (id, email, full_name, phone, avatar_url, created_at, password_hash)
            SELECT
              (to_jsonb(au)->>'id')::uuid,
              COALESCE(NULLIF(TRIM(to_jsonb(au)->>'email'), ''), 'user_' || substr(to_jsonb(au)->>'id', 1, 8) || '@credsmart.online'),
              COALESCE(NULLIF(TRIM(to_jsonb(au)->'raw_user_meta_data'->>'full_name'), ''), split_part(COALESCE(to_jsonb(au)->>'email', ''), '@', 1), 'User'),
              COALESCE(to_jsonb(au)->>'phone', to_jsonb(au)->'raw_user_meta_data'->>'phone'),
              to_jsonb(au)->'raw_user_meta_data'->>'avatar_url',
              COALESCE((to_jsonb(au)->>'created_at')::timestamptz, NOW()),
              COALESCE(to_jsonb(au)->>'encrypted_password', to_jsonb(au)->>'password_hash', '$2a$10$N9qo8uLOickgx2ZMRZoMye.I.kF1Yp6P6Yg3l4uM6gVfTfD1.B8xG')
            FROM auth.users au
            WHERE to_jsonb(au)->>'id' IS NOT NULL
            ON CONFLICT (id) DO UPDATE SET
              email = COALESCE(NULLIF(EXCLUDED.email, ''), public.users.email),
              full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), public.users.full_name),
              phone = COALESCE(NULLIF(EXCLUDED.phone, ''), public.users.phone);
          EXCEPTION WHEN OTHERS THEN
            NULL;
          END;
        END IF;
      END $$;
    `);

    // 3. Backfill any known users from organizations, memberships, presence, or sales
    await pool.query(`
      INSERT INTO users (id, email, full_name, phone, avatar_url, created_at, password_hash)
      SELECT DISTINCT ON (all_u.id)
        all_u.id,
        COALESCE(NULLIF(TRIM(all_u.email), ''), 'user_' || substr(all_u.id::text, 1, 8) || '@credsmart.online') as email,
        COALESCE(NULLIF(TRIM(all_u.full_name), ''), 'Business Member') as full_name,
        all_u.phone,
        all_u.avatar_url,
        COALESCE(all_u.created_at, NOW()) as created_at,
        '$2a$10$N9qo8uLOickgx2ZMRZoMye.I.kF1Yp6P6Yg3l4uM6gVfTfD1.B8xG'
      FROM (
        SELECT owner_id as id, email, name as full_name, phone, logo_url as avatar_url, created_at FROM organizations WHERE owner_id IS NOT NULL
        UNION ALL
        SELECT user_id as id, NULL as email, NULL as full_name, NULL as phone, NULL as avatar_url, created_at FROM org_memberships WHERE user_id IS NOT NULL
        UNION ALL
        SELECT user_id as id, NULL as email, NULL as full_name, NULL as phone, NULL as avatar_url, created_at FROM organization_memberships WHERE user_id IS NOT NULL
        UNION ALL
        SELECT user_id as id, user_email as email, user_name as full_name, NULL as phone, NULL as avatar_url, last_active_at as created_at FROM user_presence WHERE user_id IS NOT NULL
        UNION ALL
        SELECT created_by as id, NULL as email, NULL as full_name, NULL as phone, NULL as avatar_url, created_at FROM sales WHERE created_by IS NOT NULL
      ) all_u
      ORDER BY all_u.id, NULLIF(TRIM(all_u.email), '') NULLS LAST, all_u.created_at ASC NULLS LAST
      ON CONFLICT (id) DO UPDATE SET
        email = COALESCE(NULLIF(EXCLUDED.email, ''), users.email),
        full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), users.full_name);
    `);

    // 4. Ensure all organizations have owner_id linked and memberships established
    await pool.query(`
      UPDATE organizations o
      SET owner_id = m.user_id
      FROM (
        SELECT organization_id, user_id FROM organization_memberships WHERE LOWER(role) IN ('owner', 'store_owner', 'super_admin')
        UNION ALL
        SELECT org_id as organization_id, user_id FROM org_memberships WHERE LOWER(role) IN ('owner', 'store_owner', 'super_admin')
      ) m
      WHERE o.owner_id IS NULL AND o.id = m.organization_id;

      UPDATE organizations o
      SET owner_id = u.id
      FROM users u
      WHERE o.owner_id IS NULL AND LOWER(TRIM(o.email)) = LOWER(TRIM(u.email)) AND o.email IS NOT NULL AND o.email != '';

      INSERT INTO organization_memberships (id, user_id, organization_id, role, created_at)
      SELECT gen_random_uuid(), o.owner_id, o.id, 'owner', COALESCE(o.created_at, NOW())
      FROM organizations o
      WHERE o.owner_id IS NOT NULL
      ON CONFLICT DO NOTHING;

      INSERT INTO org_memberships (id, user_id, org_id, role, created_at)
      SELECT gen_random_uuid(), o.owner_id, o.id, 'owner', COALESCE(o.created_at, NOW())
      FROM organizations o
      WHERE o.owner_id IS NOT NULL
      ON CONFLICT DO NOTHING;

      UPDATE users SET is_platform_admin = true WHERE LOWER(email) = 'ashwinbishnoi05@gmail.com';
    `);

    // 5. Ensure Unified Biller Suite tables & columns (store_settings, documents, document_items, eway_bills)
    await pool.query(`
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

      ALTER TABLE products ADD COLUMN IF NOT EXISTS stock_quantity NUMERIC(15,3) DEFAULT 0;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS alt_unit TEXT;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS alt_unit_conversion NUMERIC(12,4);
      ALTER TABLE products ADD COLUMN IF NOT EXISTS item_kind TEXT DEFAULT 'general';
      ALTER TABLE products ADD COLUMN IF NOT EXISTS wholesale_price NUMERIC(15,2) DEFAULT 0;

      ALTER TABLE customers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT '';
      ALTER TABLE customers ADD COLUMN IF NOT EXISTS state_code VARCHAR(10) DEFAULT '';
      ALTER TABLE customers ADD COLUMN IF NOT EXISTS linked_org_id UUID;
      ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS company_name TEXT DEFAULT '';
      ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS state_code VARCHAR(10) DEFAULT '';
      ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS linked_org_id UUID;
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

      CREATE TABLE IF NOT EXISTS bank_transactions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        date DATE NOT NULL DEFAULT CURRENT_DATE,
        type TEXT NOT NULL DEFAULT 'money_in',
        account_id UUID,
        target_account_id UUID,
        amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        payment_mode TEXT DEFAULT 'Bank',
        party_name TEXT DEFAULT '',
        category TEXT DEFAULT '',
        reference_no TEXT DEFAULT '',
        notes TEXT DEFAULT '',
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS sales_return_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        sales_return_id UUID NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
        org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        product_id UUID REFERENCES products(id) ON DELETE SET NULL,
        product_name TEXT NOT NULL DEFAULT '',
        batch_number TEXT NOT NULL DEFAULT 'BATCH-01',
        quantity NUMERIC(15,3) NOT NULL DEFAULT 1,
        unit TEXT DEFAULT 'PCS',
        alt_unit TEXT,
        alt_qty NUMERIC(15,3),
        alt_unit_conversion NUMERIC(12,4),
        rate NUMERIC(15,2) NOT NULL DEFAULT 0,
        tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
        discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
        discount_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        taxable_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        cgst_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        sgst_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        igst_amount NUMERIC(15,2) NOT NULL DEFAULT 0,
        line_total NUMERIC(15,2) NOT NULL DEFAULT 0,
        return_reason TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS purchase_return_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        purchase_return_id UUID NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
        org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        product_id UUID REFERENCES products(id) ON DELETE SET NULL,
        product_name TEXT NOT NULL DEFAULT '',
        batch_number TEXT NOT NULL DEFAULT 'BATCH-01',
        quantity NUMERIC(15,3) NOT NULL DEFAULT 1,
        cost_price NUMERIC(15,2) NOT NULL DEFAULT 0,
        rate NUMERIC(15,2) NOT NULL DEFAULT 0,
        line_total NUMERIC(15,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS staff_invitations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        phone TEXT DEFAULT '',
        role TEXT NOT NULL DEFAULT 'cashier',
        invited_by UUID,
        status TEXT NOT NULL DEFAULT 'pending',
        token TEXT DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
        UNIQUE (organization_id, email, status)
      );

      CREATE TABLE IF NOT EXISTS sync_pairing_tokens (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
        organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        user_id UUID NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        active BOOLEAN NOT NULL DEFAULT true,
        last_used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ
      );

      ALTER TABLE organizations ADD COLUMN IF NOT EXISTS cash_in_hand NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS organization_id UUID;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS expense_number TEXT;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS party_name TEXT DEFAULT 'General Expense Payee';
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS date DATE DEFAULT CURRENT_DATE;
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS organization_id UUID;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS customer_name TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS customer_phone TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS customer_gstin TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS customer_address TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS place_of_supply TEXT DEFAULT '27-Maharashtra';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS return_number TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS original_invoice_number TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS original_invoice_date DATE;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS return_action TEXT DEFAULT 'return_to_stock';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS settlement_mode TEXT DEFAULT 'store_credit';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS subtotal NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS taxable_amount NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS cgst_amount NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS sgst_amount NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS igst_amount NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS round_off NUMERIC(15,2) DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '';
      ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

      ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS organization_id UUID;
      ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS return_number TEXT DEFAULT '';
      ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS purchase_id UUID;
      ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '';
      ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
    `);

    console.log('[DB Bootstrap] Successfully verified schema, synchronized users, and aligned tenant ownership');
  } catch (err) {
    console.warn('[DB Bootstrap Notice]', err.message);
  }
})();

app.listen(PORT, '0.0.0.0', () => {
  console.log(`CredSmart Lightning Backend API listening on http://0.0.0.0:${PORT}`);
});

module.exports = app;
