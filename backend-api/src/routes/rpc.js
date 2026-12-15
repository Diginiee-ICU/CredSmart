const express = require('express');
const pool = require('../db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

// ==================== RPC DISPATCHER ====================

// POST /rpc/:fn
router.post('/rpc/:fn', async (req, res) => {
  try {
    const { fn } = req.params;
    const orgId = req.orgId || req.body.org_id;
    const args = req.body || {};

    // Built-in dashboard statistics function
    if (fn === 'get_dashboard_stats') {
      const salesRes = await pool.query(
        'SELECT COALESCE(SUM(total_amount), 0) as total_sales, COUNT(*) as invoice_count FROM sales WHERE org_id = $1',
        [orgId]
      );
      const customersRes = await pool.query(
        'SELECT COUNT(*) as customer_count FROM customers WHERE org_id = $1',
        [orgId]
      );
      const productsRes = await pool.query(
        'SELECT COUNT(*) as product_count FROM products WHERE org_id = $1',
        [orgId]
      );

      return res.json({
        total_sales: Number(salesRes.rows[0]?.total_sales || 0),
        invoice_count: Number(salesRes.rows[0]?.invoice_count || 0),
        customer_count: Number(customersRes.rows[0]?.customer_count || 0),
        product_count: Number(productsRes.rows[0]?.product_count || 0),
      });
    }

    // Bootstrap organization RPC (onboarding fallback)
    if (fn === 'bootstrap_organization') {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const orgName = args.p_name || 'My Business';
        const orgRes = await client.query(
          `INSERT INTO organizations (name, phone, email, address, gstin, pan, logo_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            orgName,
            args.p_phone || '',
            args.p_email || req.user.email || '',
            args.p_address || '',
            args.p_gstin || '',
            args.p_pan || '',
            args.p_logo_url || '',
          ]
        );
        const createdOrg = orgRes.rows[0];

        try {
          await client.query('SAVEPOINT sp_boot_meta');
          await client.query(
            `UPDATE organizations
             SET owner_id = $1,
                 business_type = COALESCE(NULLIF($2, ''), business_type),
                 tax_rate = COALESCE($3, tax_rate),
                 invoice_prefix = COALESCE(NULLIF($4, ''), invoice_prefix)
             WHERE id = $5`,
            [
              req.user.id,
              args.p_business_type || 'General Store',
              Number(args.p_tax_rate) || 18,
              args.p_invoice_prefix || 'INV',
              createdOrg.id,
            ]
          );
          await client.query('RELEASE SAVEPOINT sp_boot_meta');
        } catch (_mErr) {
          await client.query('ROLLBACK TO SAVEPOINT sp_boot_meta');
        }

        await client.query(
          `INSERT INTO org_memberships (user_id, org_id, organization_id, role)
           VALUES ($1, $2, $2, 'owner')
           ON CONFLICT (user_id, org_id) DO NOTHING`,
          [req.user.id, createdOrg.id]
        );

        try {
          await client.query('SAVEPOINT sp_boot_om');
          await client.query(
            `INSERT INTO organization_memberships (user_id, organization_id, org_id, role)
             VALUES ($1, $2, $2, 'owner')
             ON CONFLICT (user_id, organization_id) DO NOTHING`,
            [req.user.id, createdOrg.id]
          );
          await client.query('RELEASE SAVEPOINT sp_boot_om');
        } catch (_omErr) {
          await client.query('ROLLBACK TO SAVEPOINT sp_boot_om');
        }

        await client.query(
          `INSERT INTO invoice_sequences (org_id, organization_id, sales_prefix, sales_counter, purchase_prefix, purchase_counter)
           VALUES ($1, $1, $2, 0, 'PUR', 0)
           ON CONFLICT (org_id) DO NOTHING`,
          [createdOrg.id, args.p_invoice_prefix || 'INV']
        );

        await client.query('COMMIT');
        return res.json({ organization_id: createdOrg.id, organization: createdOrg });
      } catch (bootErr) {
        await client.query('ROLLBACK');
        throw bootErr;
      } finally {
        client.release();
      }
    }

    // Atomic sequential document numbering RPC
    if (fn === 'next_document_number') {
      const targetOrgId = args.p_org_id || orgId;
      const docType = String(args.p_doc_type || 'sales_invoice');
      if (!targetOrgId) return res.status(400).json({ error: 'p_org_id is required' });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `INSERT INTO invoice_sequences (org_id, organization_id)
           VALUES ($1, $1)
           ON CONFLICT (org_id) DO NOTHING`,
          [targetOrgId]
        );
        const seqRes = await client.query(
          'SELECT * FROM invoice_sequences WHERE org_id = $1 FOR UPDATE',
          [targetOrgId]
        );
        const seq = seqRes.rows[0] || {};
        const year = String(new Date().getFullYear());
        let prefix = seq.sales_prefix || 'INV';
        let nextNum = Number(seq.sales_counter || 0) + 1;
        let updateCol = 'sales_counter';

        if (docType === 'quotation') {
          prefix = seq.quotation_prefix || 'QTN';
          nextNum = Number(seq.quotation_counter || 0) + 1;
          updateCol = 'quotation_counter';
        } else if (docType === 'proforma_invoice') {
          prefix = seq.proforma_prefix || 'PIF';
          nextNum = Number(seq.proforma_counter || 0) + 1;
          updateCol = 'proforma_counter';
        } else if (docType === 'delivery_challan') {
          prefix = seq.challan_prefix || 'DC';
          nextNum = Number(seq.challan_counter || 0) + 1;
          updateCol = 'challan_counter';
        } else if (docType === 'purchase_invoice') {
          prefix = seq.purchase_prefix || 'PI';
          nextNum = Number(seq.purchase_counter || 0) + 1;
          updateCol = 'purchase_counter';
        } else if (['sales_return', 'purchase_return', 'credit_note', 'debit_note'].includes(docType)) {
          prefix = seq.return_prefix || 'RET';
          nextNum = Number(seq.return_counter || 0) + 1;
          updateCol = 'return_counter';
        } else if (['payment_in', 'payment_out'].includes(docType)) {
          prefix = seq.payment_prefix || 'PAY';
          nextNum = Number(seq.payment_counter || 0) + 1;
          updateCol = 'payment_counter';
        }

        await client.query(
          `UPDATE invoice_sequences SET "${updateCol}" = $1, updated_at = NOW() WHERE org_id = $2`,
          [nextNum, targetOrgId]
        );
        await client.query('COMMIT');
        return res.json(`${prefix}-${year}-${String(nextNum).padStart(3, '0')}`);
      } catch (seqErr) {
        await client.query('ROLLBACK');
        throw seqErr;
      } finally {
        client.release();
      }
    }

    // Atomic product stock adjustment RPC
    if (fn === 'adjust_product_stock') {
      const targetOrgId = args.p_org_id || orgId;
      const productId = args.p_product_id;
      const delta = Number(args.p_delta || 0);
      if (!targetOrgId || !productId) return res.json(0);

      let newStock = 0;
      try {
        const prodRes = await pool.query(
          `UPDATE products
           SET stock_quantity = GREATEST(0, COALESCE(stock_quantity, 0) + $1), updated_at = NOW()
           WHERE id = $2 AND (org_id = $3 OR organization_id = $3)
           RETURNING stock_quantity`,
          [delta, productId, targetOrgId]
        );
        if (prodRes.rows.length > 0) {
          newStock = Number(prodRes.rows[0].stock_quantity || 0);
        }
      } catch (_pErr) { /* column fallback */ }

      try {
        const batchRes = await pool.query(
          `SELECT id, quantity, stock FROM product_batches
           WHERE product_id = $1 AND (org_id = $2 OR organization_id = $2)
           ORDER BY created_at ASC LIMIT 1`,
          [productId, targetOrgId]
        );
        if (batchRes.rows.length > 0) {
          const b = batchRes.rows[0];
          const updatedBatch = await pool.query(
            `UPDATE product_batches
             SET quantity = GREATEST(0, COALESCE(quantity, 0) + $1),
                 stock = GREATEST(0, COALESCE(stock, quantity, 0) + $1),
                 updated_at = NOW()
             WHERE id = $2
             RETURNING COALESCE(stock, quantity, 0) AS qty`,
            [delta, b.id]
          );
          if (updatedBatch.rows[0]) {
            newStock = Number(updatedBatch.rows[0].qty || newStock);
          }
        }
      } catch (_bErr) { /* batch optional */ }

      return res.json(newStock);
    }

    // B2B Network Partner Discovery RPC
    if (fn === 'lookup_network_organization') {
      const rawPhone = String(args.p_phone || '').replace(/[^0-9]/g, '');
      const cleanPhone = rawPhone.length > 10 ? rawPhone.slice(-10) : rawPhone;
      const cleanGstin = String(args.p_gstin || '').trim().toUpperCase();
      const cleanQuery = String(args.p_query || '').trim().toLowerCase();
      const excludeOrgId = args.p_exclude_org_id || null;

      const conditions = [];
      const params = [];
      if (cleanGstin.length >= 10) {
        params.push(cleanGstin);
        conditions.push(`UPPER(TRIM(COALESCE(o.gstin, ''))) = $${params.length}`);
      }
      if (cleanPhone.length === 10) {
        params.push(cleanPhone);
        conditions.push(`RIGHT(REGEXP_REPLACE(COALESCE(o.phone, ''), '[^0-9]', '', 'g'), 10) = $${params.length}`);
      }
      if (cleanQuery.length >= 3) {
        params.push(`%${cleanQuery}%`);
        conditions.push(`LOWER(COALESCE(o.name, '')) LIKE $${params.length}`);
      }

      if (conditions.length === 0) {
        return res.json([]);
      }

      let sql = `
        SELECT o.id, o.name, o.phone, o.email, o.gstin, o.address, o.city, o.state, o.pincode,
               COALESCE(o.business_type, '') AS business_type
        FROM organizations o
        WHERE (${conditions.join(' OR ')})
      `;
      if (excludeOrgId) {
        params.push(excludeOrgId);
        sql += ` AND o.id <> $${params.length}`;
      }
      sql += ' LIMIT 10';

      const lookupRes = await pool.query(sql, params);
      return res.json(lookupRes.rows);
    }

    // Check if current user belongs to any org matching network target
    if (fn === 'user_matches_network_target') {
      const targetOrgId = args.p_recipient_org_id || null;
      const rawPhone = String(args.p_recipient_phone || '').replace(/[^0-9]/g, '');
      const cleanPhone = rawPhone.length > 10 ? rawPhone.slice(-10) : rawPhone;
      const cleanGstin = String(args.p_recipient_gstin || '').trim().toUpperCase();

      const matchRes = await pool.query(
        `SELECT EXISTS (
          SELECT 1 FROM organizations o
          LEFT JOIN org_memberships m ON m.org_id = o.id AND m.user_id = $1
          WHERE (o.owner_id = $1 OR m.user_id = $1)
            AND (
              ($2::uuid IS NOT NULL AND o.id = $2::uuid)
              OR ($3 <> '' AND UPPER(TRIM(COALESCE(o.gstin, ''))) = $3)
              OR (LENGTH($4) = 10 AND RIGHT(REGEXP_REPLACE(COALESCE(o.phone, ''), '[^0-9]', '', 'g'), 10) = $4)
            )
        ) AS matched`,
        [req.user.id, targetOrgId, cleanGstin, cleanPhone]
      );
      return res.json(Boolean(matchRes.rows[0]?.matched));
    }

    return res.json({ success: true, fn, args });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== GENERIC REST PASSTHROUGH ====================

const ALLOWED_TABLES = new Set([
  'users', 'profiles', 'organizations', 'org_memberships', 'organization_memberships', 'products', 'product_batches',
  'godowns', 'locations', 'stock_transfers', 'customers', 'suppliers', 'credit_transactions',
  'bank_accounts', 'party_wise_prices', 'sales', 'sale_items',
  'purchase_invoices', 'purchase_invoice_items', 'expenses', 'sales_returns',
  'purchase_returns', 'activity_logs', 'storefront_settings', 'storefront_orders',
  'crm_roles', 'crm_role_permissions', 'crm_permissions', 'crm_staff_assignments', 'crm_staff_roles',
  'attendance_records', 'crm_attendance', 'crm_attendance_requests', 'crm_geolocations',
  'salary_profiles', 'crm_salary_profiles', 'payroll_records', 'crm_payroll_runs', 'crm_payslips',
  'crm_salary_adjustments', 'customer_tickets', 'staff_tasks', 'invoice_sequences',
  'network_invoices', 'network_notifications', 'crm_broadcasts',
  'documents', 'document_items', 'store_settings', 'eway_bills',
  'bank_transactions', 'sales_return_items', 'purchase_return_items', 'staff_invitations', 'sync_pairing_tokens'
]);

const TABLES_WITHOUT_ORG_ID = new Set([
  'users', 'profiles', 'organizations', 'crm_permissions', 'crm_role_permissions', 'crm_staff_roles',
  'network_invoices', 'network_notifications'
]);

function splitClauses(str) {
  const result = [];
  let current = '';
  let inParen = false;
  for (let i = 0; i < str.length; i++) {
    const char = str[i];
    if (char === '(') inParen = true;
    else if (char === ')') inParen = false;
    else if (char === ',' && !inParen) {
      result.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

function parseOrParam(orQuery, params) {
  if (!orQuery) return null;
  const rawOr = String(orQuery).replace(/^\((.*)\)$/, '$1');
  const clauses = splitClauses(rawOr);
  const sqlParts = [];

  for (const clause of clauses) {
    const parts = clause.split('.');
    if (parts.length >= 3) {
      const col = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
      const op = parts[1].toLowerCase();
      const val = parts.slice(2).join('.');
      if (col) {
        if (op === 'eq') {
          params.push(val);
          sqlParts.push(`"${col}" = $${params.length}`);
        } else if (op === 'neq') {
          params.push(val);
          sqlParts.push(`"${col}" != $${params.length}`);
        } else if (op === 'ilike') {
          params.push(val);
          sqlParts.push(`"${col}" ILIKE $${params.length}`);
        } else if (op === 'like') {
          params.push(val);
          sqlParts.push(`"${col}" LIKE $${params.length}`);
        } else if (op === 'gt') {
          params.push(val);
          sqlParts.push(`"${col}" > $${params.length}`);
        } else if (op === 'gte') {
          params.push(val);
          sqlParts.push(`"${col}" >= $${params.length}`);
        } else if (op === 'lt') {
          params.push(val);
          sqlParts.push(`"${col}" < $${params.length}`);
        } else if (op === 'lte') {
          params.push(val);
          sqlParts.push(`"${col}" <= $${params.length}`);
        } else if (op === 'is' && val === 'null') {
          sqlParts.push(`"${col}" IS NULL`);
        } else if ((op === 'not' && val === 'is.null') || (op === 'is' && (val === 'not.null' || val === 'not null'))) {
          sqlParts.push(`"${col}" IS NOT NULL`);
        } else if (op === 'in' && val.startsWith('(') && val.endsWith(')')) {
          const inVals = val.slice(1, -1).split(',').map(v => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
          if (inVals.length > 0) {
            const phs = inVals.map(v => { params.push(v); return `$${params.length}`; }).join(', ');
            sqlParts.push(`"${col}" IN (${phs})`);
          }
        } else {
          params.push(val);
          sqlParts.push(`"${col}" = $${params.length}`);
        }
      }
    }
  }

  return sqlParts.length > 0 ? `(${sqlParts.join(' OR ')})` : null;
}

// GET /rest/v1/:table
router.get('/rest/v1/:table', async (req, res) => {
  try {
    const { table } = req.params;
    if (!ALLOWED_TABLES.has(table)) {
      return res.status(400).json({ error: `Table '${table}' not accessible via REST passthrough` });
    }
    const actualTable = table === 'profiles' ? 'users' : table;

    const orgId = req.orgId || req.query.org_id;
    const selectCols = req.query.select || '*';
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const order = req.query.order;

    let projection = '*';
    if (selectCols && selectCols !== '*') {
      const cols = selectCols.split(',').map(c => c.trim()).filter(Boolean);
      const safeCols = cols.filter(c => /^[a-zA-Z0-9_]+$/.test(c)).map(c => `"${c}"`);
      if (safeCols.length > 0) {
        projection = safeCols.join(', ');
      }
    }

    let query = `SELECT ${projection} FROM "${actualTable}" WHERE 1=1`;
    const params = [];

    // PostgREST OR filter parsing
    if (req.query.or) {
      const orSql = parseOrParam(req.query.or, params);
      if (orSql) {
        query += ` AND ${orSql}`;
      }
    }

    // Tenant Scoping
    if (table === 'network_invoices') {
      if (!req.query.or && orgId) {
        params.push(orgId);
        query += ` AND (sender_org_id = $${params.length} OR recipient_org_id = $${params.length})`;
      }
    } else if (table === 'network_notifications') {
      if (!req.query.or && orgId) {
        params.push(orgId);
        query += ` AND recipient_org_id = $${params.length}`;
      }
    } else if (!TABLES_WITHOUT_ORG_ID.has(table)) {
      if (orgId) {
        params.push(orgId);
        query += ` AND (org_id = $${params.length} OR organization_id = $${params.length} OR org_id IS NULL)`;
      }
    }

    // Process equality and PostgREST operator filters from query params
    for (const [key, value] of Object.entries(req.query)) {
      if (['select', 'limit', 'order', 'or', 'org_id', 'on_conflict'].includes(key)) continue;
      const col = key.replace(/[^a-zA-Z0-9_]/g, '');
      if (!col) continue;

      if (typeof value === 'string' && value.includes('.')) {
        const [op, ...rest] = value.split('.');
        const val = rest.join('.');
        if (op === 'eq') {
          params.push(val);
          query += ` AND "${col}" = $${params.length}`;
        } else if (op === 'neq') {
          params.push(val);
          query += ` AND "${col}" != $${params.length}`;
        } else if (op === 'in') {
          const inVals = val.replace(/^\((.*)\)$/, '$1').split(',').map(v => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
          if (inVals.length > 0) {
            const phs = inVals.map(v => { params.push(v); return `$${params.length}`; }).join(', ');
            query += ` AND "${col}" IN (${phs})`;
          }
        } else if (op === 'ilike') {
          params.push(val);
          query += ` AND "${col}" ILIKE $${params.length}`;
        } else if (op === 'like') {
          params.push(val);
          query += ` AND "${col}" LIKE $${params.length}`;
        } else if (op === 'is' && val === 'null') {
          query += ` AND "${col}" IS NULL`;
        } else if ((op === 'not' && val === 'is.null') || (op === 'is' && (val === 'not.null' || val === 'not null'))) {
          query += ` AND "${col}" IS NOT NULL`;
        } else {
          params.push(value);
          query += ` AND "${col}" = $${params.length}`;
        }
      } else {
        params.push(value);
        query += ` AND "${col}" = $${params.length}`;
      }
    }

    if (order) {
      const orderClauses = order.split(',').map(o => o.trim()).filter(Boolean);
      const orderParts = [];
      for (const o of orderClauses) {
        const [col, dir] = o.split('.');
        const safeCol = col ? col.replace(/[^a-zA-Z0-9_]/g, '') : '';
        if (safeCol) {
          orderParts.push(`"${safeCol}" ${String(dir).toLowerCase() === 'desc' ? 'DESC' : 'ASC'}`);
        }
      }
      if (orderParts.length > 0) {
        query += ` ORDER BY ${orderParts.join(', ')}`;
      }
    }

    params.push(limit);
    query += ` LIMIT $${params.length}`;

    const result = await pool.query(query, params);
    let rows = result.rows;

    // Hydrate nested document_items(*) when requested via PostgREST select syntax
    if (table === 'documents' && String(selectCols).includes('document_items') && rows.length > 0) {
      const docIds = rows.map(r => r.id).filter(Boolean);
      if (docIds.length > 0) {
        const itemsRes = await pool.query(
          `SELECT * FROM document_items WHERE document_id = ANY($1::uuid[]) ORDER BY sort_order ASC`,
          [docIds]
        );
        const byDoc = new Map();
        for (const it of itemsRes.rows) {
          if (!byDoc.has(it.document_id)) byDoc.set(it.document_id, []);
          byDoc.get(it.document_id).push(it);
        }
        rows = rows.map(r => ({ ...r, document_items: byDoc.get(r.id) || [] }));
      }
    }

    return res.json(rows);
  } catch (err) {
    if (err.code === '42P01') {
      // 42P01: undefined_table in PostgreSQL - return empty array gracefully
      console.warn(`Table '${req.params.table}' does not exist in DB yet:`, err.message);
      return res.json([]);
    }
    if (err.code === '42703') {
      // 42703: undefined_column in PostgreSQL (e.g. status on organization_memberships)
      console.warn(`Column not found in table '${req.params.table}', falling back:`, err.message);
      try {
        const fallbackRes = await pool.query(`SELECT * FROM "${req.params.table}" LIMIT 100`);
        return res.json(fallbackRes.rows);
      } catch {
        return res.json([]);
      }
    }
    return res.status(500).json({ error: err.message });
  }
});

// POST /rest/v1/:table
router.post('/rest/v1/:table', async (req, res) => {
  try {
    const { table } = req.params;
    if (!ALLOWED_TABLES.has(table)) {
      return res.status(400).json({ error: `Table '${table}' not accessible` });
    }
    const actualTable = table === 'profiles' ? 'users' : table;

    const orgId = req.orgId || req.body?.org_id;
    const onConflictCols = String(req.query.on_conflict || '')
      .split(',')
      .map(c => c.trim().replace(/[^a-zA-Z0-9_]/g, ''))
      .filter(Boolean);
    const isArray = Array.isArray(req.body);
    const rawItems = isArray ? req.body : [req.body];

    if (rawItems.length === 0) {
      return res.status(201).json(isArray ? [] : null);
    }

    const insertedRows = [];
    for (const item of rawItems) {
      const body = { ...item };
      if (orgId && !body.org_id && !['users', 'profiles', 'network_invoices', 'network_notifications'].includes(table)) {
        body.org_id = orgId;
      }
      if (orgId && !body.organization_id && ['documents', 'document_items', 'store_settings', 'eway_bills'].includes(table)) {
        body.organization_id = orgId;
      }

      const cols = Object.keys(body).filter(k => /^[a-zA-Z0-9_]+$/.test(k));
      if (cols.length === 0) continue;

      const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
      const values = cols.map(c => {
        const val = body[c];
        if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
          return JSON.stringify(val);
        }
        return val;
      });

      let conflictClause = '';
      if (onConflictCols.length > 0) {
        const updateCols = cols.filter(c => !onConflictCols.includes(c));
        if (updateCols.length > 0) {
          conflictClause = ` ON CONFLICT (${onConflictCols.map(c => `"${c}"`).join(', ')}) DO UPDATE SET ${updateCols.map(c => `"${c}" = EXCLUDED."${c}"`).join(', ')}`;
        } else {
          conflictClause = ` ON CONFLICT (${onConflictCols.map(c => `"${c}"`).join(', ')}) DO NOTHING`;
        }
      }

      const result = await pool.query(
        `INSERT INTO "${actualTable}" (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${placeholders})${conflictClause} RETURNING *`,
        values
      );
      if (result.rows.length > 0) {
        insertedRows.push(result.rows[0]);
      }
    }

    return res.status(201).json(isArray ? insertedRows : (insertedRows[0] || null));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// PATCH /rest/v1/:table
router.patch('/rest/v1/:table', async (req, res) => {
  try {
    const { table } = req.params;
    if (!ALLOWED_TABLES.has(table)) {
      return res.status(400).json({ error: `Table '${table}' not accessible` });
    }
    const actualTable = table === 'profiles' ? 'users' : table;

    const updates = { ...req.body };
    const fields = Object.keys(updates).filter(k => /^[a-zA-Z0-9_]+$/.test(k));
    if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });

    let query = `UPDATE "${actualTable}" SET `;
    const params = [];

    fields.forEach((f, i) => {
      const val = updates[f];
      if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
        params.push(JSON.stringify(val));
      } else {
        params.push(val);
      }
      query += `"${f}" = $${params.length}${i < fields.length - 1 ? ', ' : ''}`;
    });

    query += ' WHERE 1=1';

    if (req.query.or) {
      const orSql = parseOrParam(req.query.or, params);
      if (orSql) {
        query += ` AND ${orSql}`;
      }
    }

    for (const [key, value] of Object.entries(req.query)) {
      if (['select', 'limit', 'order', 'or'].includes(key)) continue;
      const col = key.replace(/[^a-zA-Z0-9_]/g, '');
      if (!col) continue;

      if (typeof value === 'string' && value.includes('.')) {
        const [op, ...rest] = value.split('.');
        const val = rest.join('.');
        if (op === 'eq') {
          params.push(val);
          query += ` AND "${col}" = $${params.length}`;
        } else {
          params.push(value);
          query += ` AND "${col}" = $${params.length}`;
        }
      } else {
        params.push(value);
        query += ` AND "${col}" = $${params.length}`;
      }
    }

    query += ' RETURNING *';
    const result = await pool.query(query, params);
    let rows = result.rows;

    // Hydrate nested document_items(*) when requested via PostgREST select syntax
    if (table === 'documents' && String(selectCols).includes('document_items') && rows.length > 0) {
      const docIds = rows.map(r => r.id).filter(Boolean);
      if (docIds.length > 0) {
        const itemsRes = await pool.query(
          `SELECT * FROM document_items WHERE document_id = ANY($1::uuid[]) ORDER BY sort_order ASC`,
          [docIds]
        );
        const byDoc = new Map();
        for (const it of itemsRes.rows) {
          if (!byDoc.has(it.document_id)) byDoc.set(it.document_id, []);
          byDoc.get(it.document_id).push(it);
        }
        rows = rows.map(r => ({ ...r, document_items: byDoc.get(r.id) || [] }));
      }
    }

    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// DELETE /rest/v1/:table
router.delete('/rest/v1/:table', async (req, res) => {
  try {
    const { table } = req.params;
    if (!ALLOWED_TABLES.has(table)) {
      return res.status(400).json({ error: `Table '${table}' not accessible` });
    }
    const actualTable = table === 'profiles' ? 'users' : table;

    let query = `DELETE FROM "${actualTable}" WHERE 1=1`;
    const params = [];

    if (req.query.or) {
      const orSql = parseOrParam(req.query.or, params);
      if (orSql) {
        query += ` AND ${orSql}`;
      }
    }

    for (const [key, value] of Object.entries(req.query)) {
      if (['select', 'limit', 'order', 'or'].includes(key)) continue;
      const col = key.replace(/[^a-zA-Z0-9_]/g, '');
      if (!col) continue;

      if (typeof value === 'string' && value.includes('.')) {
        const [op, ...rest] = value.split('.');
        const val = rest.join('.');
        if (op === 'eq') {
          params.push(val);
          query += ` AND "${col}" = $${params.length}`;
        } else {
          params.push(value);
          query += ` AND "${col}" = $${params.length}`;
        }
      } else {
        params.push(value);
        query += ` AND "${col}" = $${params.length}`;
      }
    }

    query += ' RETURNING *';
    const result = await pool.query(query, params);
    let rows = result.rows;

    // Hydrate nested document_items(*) when requested via PostgREST select syntax
    if (table === 'documents' && String(selectCols).includes('document_items') && rows.length > 0) {
      const docIds = rows.map(r => r.id).filter(Boolean);
      if (docIds.length > 0) {
        const itemsRes = await pool.query(
          `SELECT * FROM document_items WHERE document_id = ANY($1::uuid[]) ORDER BY sort_order ASC`,
          [docIds]
        );
        const byDoc = new Map();
        for (const it of itemsRes.rows) {
          if (!byDoc.has(it.document_id)) byDoc.set(it.document_id, []);
          byDoc.get(it.document_id).push(it);
        }
        rows = rows.map(r => ({ ...r, document_items: byDoc.get(r.id) || [] }));
      }
    }

    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
