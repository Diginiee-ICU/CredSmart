const express = require('express');
const pool = require('../db');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
router.use(authenticate);

// ==================== CUSTOMERS ====================

// GET /api/customers
router.get('/customers', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);

    const { search, is_active, sort = 'name', order = 'asc' } = req.query;
    let query = 'SELECT * FROM customers WHERE (org_id = $1 OR organization_id = $1)';
    const params = [orgId];

    if (search) {
      params.push(`%${search}%`);
      query += ` AND (name ILIKE $${params.length} OR phone ILIKE $${params.length} OR email ILIKE $${params.length} OR gstin ILIKE $${params.length} OR trade_name ILIKE $${params.length})`;
    }
    if (is_active !== undefined) {
      params.push(is_active === 'true' || is_active === true);
      query += ` AND is_active = $${params.length}`;
    }

    const safeSort = ['name', 'created_at', 'balance', 'opening_balance'].includes(sort) ? sort : 'name';
    const safeOrder = order.toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    query += ` ORDER BY ${safeSort} ${safeOrder}`;

    const result = await pool.query(query, params);
    return res.json(result.rows);
  } catch (err) {
    console.error('Get customers error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/customers/:id
router.get('/customers/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    const result = await pool.query(
      'SELECT * FROM customers WHERE id = $1 AND (org_id = $2 OR organization_id = $2)',
      [req.params.id, orgId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/customers
router.post('/customers', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    if (!orgId) {
      return res.status(400).json({ error: 'Organization ID is required' });
    }

    const {
      name,
      phone = '',
      email = '',
      address = '',
      city = '',
      state = '',
      pincode = '',
      gstin = '',
      pan = '',
      credit_limit,
      creditLimit,
      opening_balance,
      openingBalance,
      balance_type,
      balanceType,
      is_active,
      trade_name,
      tradeName,
      shipping_address,
      shippingAddress,
      category,
      credit_period_days,
      creditPeriodDays,
      custom_fields,
      customFields,
    } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Customer name is required' });
    }

    const effectiveName = String(name).trim();
    const effectivePhone = phone != null ? String(phone).trim() : '';
    const effectiveEmail = email != null ? String(email).trim() : '';
    const effectiveAddress = address != null ? String(address).trim() : '';
    const effectiveCity = city != null ? String(city).trim() : '';
    const effectiveState = state != null ? String(state).trim() : '';
    const effectivePincode = pincode != null ? String(pincode).trim() : '';
    const effectiveGstin = gstin != null ? String(gstin).trim().toUpperCase() : '';
    const effectivePan = pan != null ? String(pan).trim().toUpperCase() : '';
    const effectiveTradeName = String(trade_name || tradeName || '').trim();
    const effectiveShipping = String(shipping_address || shippingAddress || '').trim();
    const effectiveCategory = String(category || 'General').trim();
    const effectiveCreditLimit = Number(credit_limit ?? creditLimit ?? 0) || 0;
    const effectiveOpeningBal = Number(opening_balance ?? openingBalance ?? 0) || 0;
    const effectiveCreditDays = parseInt(String(credit_period_days ?? creditPeriodDays ?? 30), 10) || 30;
    const effectiveBalType = String(balance_type || balanceType || 'receivable').toLowerCase();
    const effectiveIsActive = is_active !== false;
    const rawCustomFields = custom_fields || customFields || {};
    let effectiveCustomFields;
    try {
      effectiveCustomFields = typeof rawCustomFields === 'object' && rawCustomFields !== null ? rawCustomFields : JSON.parse(String(rawCustomFields || '{}'));
    } catch {
      effectiveCustomFields = {};
    }

    let row;
    try {
      const result = await pool.query(
        `INSERT INTO customers (
          org_id, organization_id, name, phone, email, address, city, state, pincode,
          gstin, pan, credit_limit, opening_balance, balance_type, is_active,
          trade_name, shipping_address, category, credit_period_days, custom_fields
        ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
        RETURNING *`,
        [
          orgId,
          effectiveName,
          effectivePhone,
          effectiveEmail,
          effectiveAddress,
          effectiveCity,
          effectiveState,
          effectivePincode,
          effectiveGstin,
          effectivePan,
          effectiveCreditLimit,
          effectiveOpeningBal,
          effectiveBalType,
          effectiveIsActive,
          effectiveTradeName,
          effectiveShipping,
          effectiveCategory,
          effectiveCreditDays,
          JSON.stringify(effectiveCustomFields),
        ]
      );
      row = result.rows[0];
    } catch (_colErr) {
      // Fallback if extended columns do not exist yet in live DB
      const fallbackResult = await pool.query(
        `INSERT INTO customers (
          org_id, organization_id, name, phone, email, address, city, state, pincode,
          gstin, pan, credit_limit, opening_balance, balance_type, is_active
        ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        RETURNING *`,
        [
          orgId,
          effectiveName,
          effectivePhone,
          effectiveEmail,
          effectiveAddress,
          effectiveCity,
          effectiveState,
          effectivePincode,
          effectiveGstin,
          effectivePan,
          effectiveCreditLimit,
          effectiveOpeningBal,
          effectiveBalType,
          effectiveIsActive,
        ]
      );
      row = fallbackResult.rows[0];
    }

    return res.status(201).json({
      id: row.id,
      org_id: row.org_id || row.organization_id || orgId,
      organization_id: row.organization_id || row.org_id || orgId,
      name: row.name || effectiveName,
      phone: row.phone || effectivePhone,
      email: row.email || effectiveEmail,
      address: row.address || effectiveAddress,
      city: row.city || effectiveCity,
      state: row.state || effectiveState,
      pincode: row.pincode || effectivePincode,
      gstin: row.gstin || effectiveGstin,
      pan: row.pan || effectivePan,
      trade_name: row.trade_name || effectiveTradeName,
      tradeName: row.trade_name || effectiveTradeName,
      shipping_address: row.shipping_address || effectiveShipping,
      shippingAddress: row.shipping_address || effectiveShipping,
      category: row.category || effectiveCategory,
      credit_limit: Number(row.credit_limit ?? effectiveCreditLimit),
      creditLimit: Number(row.credit_limit ?? effectiveCreditLimit),
      credit_period_days: Number(row.credit_period_days ?? effectiveCreditDays),
      creditPeriodDays: Number(row.credit_period_days ?? effectiveCreditDays),
      opening_balance: Number(row.opening_balance ?? effectiveOpeningBal),
      openingBalance: Number(row.opening_balance ?? effectiveOpeningBal),
      balance: Number(row.opening_balance ?? effectiveOpeningBal),
      balance_type: row.balance_type || effectiveBalType,
      balanceType: row.balance_type || effectiveBalType,
      is_active: row.is_active !== false,
      custom_fields: typeof row.custom_fields === 'string' ? JSON.parse(row.custom_fields || '{}') : (row.custom_fields || effectiveCustomFields),
      created_at: row.created_at || new Date().toISOString(),
      updated_at: row.updated_at || new Date().toISOString(),
    });
  } catch (err) {
    console.error('Create customer error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/customers/bulk
router.post('/customers/bulk', async (req, res) => {
  const client = await pool.connect();
  try {
    const orgId = req.orgId || req.body.organization_id || req.body.org_id;
    const items = req.body.items || [];
    if (!orgId) return res.status(400).json({ error: 'Organization ID is required' });

    await client.query('BEGIN');
    let inserted = 0;
    let updated = 0;

    for (const item of items) {
      if (!item.name || !item.name.trim()) continue;
      if (item.id) {
        await client.query(
          `UPDATE customers SET
            name = $1, phone = $2, email = $3, address = $4, gstin = $5,
            trade_name = $6, updated_at = NOW()
           WHERE id = $7 AND (org_id = $8 OR organization_id = $8)`,
          [item.name.trim(), item.phone || '', item.email || '', item.address || '', item.gstin || '', item.trade_name || item.tradeName || '', item.id, orgId]
        );
        updated++;
      } else {
        await client.query(
          `INSERT INTO customers (org_id, organization_id, name, phone, email, address, gstin, trade_name)
           VALUES ($1, $1, $2, $3, $4, $5, $6, $7)`,
          [orgId, item.name.trim(), item.phone || '', item.email || '', item.address || '', item.gstin || '', item.trade_name || item.tradeName || '']
        );
        inserted++;
      }
    }

    await client.query('COMMIT');
    return res.status(201).json({ inserted, updated, count: inserted + updated, success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT /api/customers/:id
router.put('/customers/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { id } = req.params;
    const updates = { ...req.body };
    delete updates.id;
    delete updates.created_at;
    delete updates.organization_id;
    delete updates.org_id;
    updates.updated_at = new Date();

    const fields = Object.keys(updates);
    if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });

    const setClauses = fields.map((f, i) => `"${f}" = $${i + 3}`).join(', ');
    const values = fields.map(f => typeof updates[f] === 'object' && updates[f] !== null ? JSON.stringify(updates[f]) : updates[f]);

    const result = await pool.query(
      `UPDATE customers SET ${setClauses} WHERE id = $1 AND (org_id = $2 OR organization_id = $2) RETURNING *`,
      [id, orgId, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Customer not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// DELETE /api/customers/:id (FK-safe soft delete fallback)
router.delete('/customers/:id', async (req, res) => {
  const orgId = req.orgId || req.query.org_id || req.query.organization_id;
  try {
    await pool.query('DELETE FROM customers WHERE id = $1 AND (org_id = $2 OR organization_id = $2)', [req.params.id, orgId]);
    return res.json({ success: true, id: req.params.id, softDeleted: false });
  } catch (err) {
    if (err.code === '23503') {
      await pool.query('UPDATE customers SET is_active = false, updated_at = NOW() WHERE id = $1 AND (org_id = $2 OR organization_id = $2)', [req.params.id, orgId]);
      return res.json({ success: true, id: req.params.id, softDeleted: true });
    }
    return res.status(500).json({ error: err.message });
  }
});

// ==================== SUPPLIERS ====================

// GET /api/suppliers
router.get('/suppliers', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);

    const { search, is_active, sort = 'name', order = 'asc' } = req.query;
    let query = 'SELECT * FROM suppliers WHERE (org_id = $1 OR organization_id = $1)';
    const params = [orgId];

    if (search) {
      params.push(`%${search}%`);
      query += ` AND (name ILIKE $${params.length} OR phone ILIKE $${params.length} OR email ILIKE $${params.length} OR gstin ILIKE $${params.length} OR trade_name ILIKE $${params.length})`;
    }
    if (is_active !== undefined) {
      params.push(is_active === 'true' || is_active === true);
      query += ` AND is_active = $${params.length}`;
    }

    const safeSort = ['name', 'created_at', 'balance', 'opening_balance'].includes(sort) ? sort : 'name';
    const safeOrder = order.toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    query += ` ORDER BY ${safeSort} ${safeOrder}`;

    const result = await pool.query(query, params);
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/suppliers/:id
router.get('/suppliers/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    const result = await pool.query(
      'SELECT * FROM suppliers WHERE id = $1 AND (org_id = $2 OR organization_id = $2)',
      [req.params.id, orgId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Supplier not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/suppliers
router.post('/suppliers', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    if (!orgId) {
      return res.status(400).json({ error: 'Organization ID is required' });
    }

    const {
      name,
      phone = '',
      email = '',
      address = '',
      city = '',
      state = '',
      pincode = '',
      gstin = '',
      pan = '',
      credit_limit,
      creditLimit,
      opening_balance,
      openingBalance,
      balance_type,
      balanceType,
      is_active,
      trade_name,
      tradeName,
      shipping_address,
      shippingAddress,
      category,
      credit_period_days,
      creditPeriodDays,
      custom_fields,
      customFields,
    } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Supplier name is required' });
    }

    const effectiveName = String(name).trim();
    const effectivePhone = phone != null ? String(phone).trim() : '';
    const effectiveEmail = email != null ? String(email).trim() : '';
    const effectiveAddress = address != null ? String(address).trim() : '';
    const effectiveCity = city != null ? String(city).trim() : '';
    const effectiveState = state != null ? String(state).trim() : '';
    const effectivePincode = pincode != null ? String(pincode).trim() : '';
    const effectiveGstin = gstin != null ? String(gstin).trim().toUpperCase() : '';
    const effectivePan = pan != null ? String(pan).trim().toUpperCase() : '';
    const effectiveTradeName = String(trade_name || tradeName || '').trim();
    const effectiveShipping = String(shipping_address || shippingAddress || '').trim();
    const effectiveCategory = String(category || 'General').trim();
    const effectiveCreditLimit = Number(credit_limit ?? creditLimit ?? 0) || 0;
    const effectiveOpeningBal = Number(opening_balance ?? openingBalance ?? 0) || 0;
    const effectiveCreditDays = parseInt(String(credit_period_days ?? creditPeriodDays ?? 30), 10) || 30;
    const effectiveBalType = String(balance_type || balanceType || 'payable').toLowerCase();
    const effectiveIsActive = is_active !== false;
    const rawCustomFields = custom_fields || customFields || {};
    let effectiveCustomFields;
    try {
      effectiveCustomFields = typeof rawCustomFields === 'object' && rawCustomFields !== null ? rawCustomFields : JSON.parse(String(rawCustomFields || '{}'));
    } catch {
      effectiveCustomFields = {};
    }

    let row;
    try {
      const result = await pool.query(
        `INSERT INTO suppliers (
          org_id, organization_id, name, phone, email, address, city, state, pincode,
          gstin, pan, credit_limit, opening_balance, balance_type, is_active,
          trade_name, shipping_address, category, credit_period_days, custom_fields
        ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
        RETURNING *`,
        [
          orgId,
          effectiveName,
          effectivePhone,
          effectiveEmail,
          effectiveAddress,
          effectiveCity,
          effectiveState,
          effectivePincode,
          effectiveGstin,
          effectivePan,
          effectiveCreditLimit,
          effectiveOpeningBal,
          effectiveBalType,
          effectiveIsActive,
          effectiveTradeName,
          effectiveShipping,
          effectiveCategory,
          effectiveCreditDays,
          JSON.stringify(effectiveCustomFields),
        ]
      );
      row = result.rows[0];
    } catch (_colErr) {
      // Fallback if extended columns do not exist yet in live DB
      const fallbackResult = await pool.query(
        `INSERT INTO suppliers (
          org_id, organization_id, name, phone, email, address, city, state, pincode,
          gstin, pan, credit_limit, opening_balance, balance_type, is_active
        ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        RETURNING *`,
        [
          orgId,
          effectiveName,
          effectivePhone,
          effectiveEmail,
          effectiveAddress,
          effectiveCity,
          effectiveState,
          effectivePincode,
          effectiveGstin,
          effectivePan,
          effectiveCreditLimit,
          effectiveOpeningBal,
          effectiveBalType,
          effectiveIsActive,
        ]
      );
      row = fallbackResult.rows[0];
    }

    return res.status(201).json({
      id: row.id,
      org_id: row.org_id || row.organization_id || orgId,
      organization_id: row.organization_id || row.org_id || orgId,
      name: row.name || effectiveName,
      phone: row.phone || effectivePhone,
      email: row.email || effectiveEmail,
      address: row.address || effectiveAddress,
      city: row.city || effectiveCity,
      state: row.state || effectiveState,
      pincode: row.pincode || effectivePincode,
      gstin: row.gstin || effectiveGstin,
      pan: row.pan || effectivePan,
      trade_name: row.trade_name || effectiveTradeName,
      tradeName: row.trade_name || effectiveTradeName,
      shipping_address: row.shipping_address || effectiveShipping,
      shippingAddress: row.shipping_address || effectiveShipping,
      category: row.category || effectiveCategory,
      credit_limit: Number(row.credit_limit ?? effectiveCreditLimit),
      creditLimit: Number(row.credit_limit ?? effectiveCreditLimit),
      credit_period_days: Number(row.credit_period_days ?? effectiveCreditDays),
      creditPeriodDays: Number(row.credit_period_days ?? effectiveCreditDays),
      opening_balance: Number(row.opening_balance ?? effectiveOpeningBal),
      openingBalance: Number(row.opening_balance ?? effectiveOpeningBal),
      balance: Number(row.opening_balance ?? effectiveOpeningBal),
      balance_type: row.balance_type || effectiveBalType,
      balanceType: row.balance_type || effectiveBalType,
      is_active: row.is_active !== false,
      custom_fields: typeof row.custom_fields === 'string' ? JSON.parse(row.custom_fields || '{}') : (row.custom_fields || effectiveCustomFields),
      created_at: row.created_at || new Date().toISOString(),
      updated_at: row.updated_at || new Date().toISOString(),
    });
  } catch (err) {
    console.error('Create supplier error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/suppliers/bulk
router.post('/suppliers/bulk', async (req, res) => {
  const client = await pool.connect();
  try {
    const orgId = req.orgId || req.body.organization_id || req.body.org_id;
    const items = req.body.items || [];
    if (!orgId) return res.status(400).json({ error: 'Organization ID is required' });

    await client.query('BEGIN');
    let inserted = 0;
    let updated = 0;

    for (const item of items) {
      if (!item.name || !item.name.trim()) continue;
      if (item.id) {
        await client.query(
          `UPDATE suppliers SET
            name = $1, phone = $2, email = $3, address = $4, gstin = $5,
            trade_name = $6, updated_at = NOW()
           WHERE id = $7 AND (org_id = $8 OR organization_id = $8)`,
          [item.name.trim(), item.phone || '', item.email || '', item.address || '', item.gstin || '', item.trade_name || item.tradeName || '', item.id, orgId]
        );
        updated++;
      } else {
        await client.query(
          `INSERT INTO suppliers (org_id, organization_id, name, phone, email, address, gstin, trade_name)
           VALUES ($1, $1, $2, $3, $4, $5, $6, $7)`,
          [orgId, item.name.trim(), item.phone || '', item.email || '', item.address || '', item.gstin || '', item.trade_name || item.tradeName || '']
        );
        inserted++;
      }
    }

    await client.query('COMMIT');
    return res.status(201).json({ inserted, updated, count: inserted + updated, success: true });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT /api/suppliers/:id
router.put('/suppliers/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { id } = req.params;
    const updates = { ...req.body };
    delete updates.id;
    delete updates.created_at;
    delete updates.organization_id;
    delete updates.org_id;
    updates.updated_at = new Date();

    const fields = Object.keys(updates);
    if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });

    const setClauses = fields.map((f, i) => `"${f}" = $${i + 3}`).join(', ');
    const values = fields.map(f => typeof updates[f] === 'object' && updates[f] !== null ? JSON.stringify(updates[f]) : updates[f]);

    const result = await pool.query(
      `UPDATE suppliers SET ${setClauses} WHERE id = $1 AND (org_id = $2 OR organization_id = $2) RETURNING *`,
      [id, orgId, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Supplier not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// DELETE /api/suppliers/:id (FK-safe soft delete fallback)
router.delete('/suppliers/:id', async (req, res) => {
  const orgId = req.orgId || req.query.org_id || req.query.organization_id;
  try {
    await pool.query('DELETE FROM suppliers WHERE id = $1 AND (org_id = $2 OR organization_id = $2)', [req.params.id, orgId]);
    return res.json({ success: true, id: req.params.id, softDeleted: false });
  } catch (err) {
    if (err.code === '23503') {
      await pool.query('UPDATE suppliers SET is_active = false, updated_at = NOW() WHERE id = $1 AND (org_id = $2 OR organization_id = $2)', [req.params.id, orgId]);
      return res.json({ success: true, id: req.params.id, softDeleted: true });
    }
    return res.status(500).json({ error: err.message });
  }
});

// ==================== GENERIC PARTIES ====================

// GET /api/parties (Union of customers & suppliers)
router.get('/parties', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);

    const customersRes = await pool.query(
      `SELECT id, name, phone, email, address, city, state, pincode, gstin, pan,
              trade_name, shipping_address, category, credit_limit, credit_period_days,
              opening_balance, balance_type, is_active, 'customer' as party_type, created_at
       FROM customers WHERE (org_id = $1 OR organization_id = $1)`,
      [orgId]
    );
    const suppliersRes = await pool.query(
      `SELECT id, name, phone, email, address, city, state, pincode, gstin, pan,
              trade_name, shipping_address, category, credit_limit, credit_period_days,
              opening_balance, balance_type, is_active, 'supplier' as party_type, created_at
       FROM suppliers WHERE (org_id = $1 OR organization_id = $1)`,
      [orgId]
    );

    const parties = [...customersRes.rows, ...suppliersRes.rows].sort((a, b) => a.name.localeCompare(b.name));
    return res.json(parties);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/parties (Unified create route)
router.post('/parties', async (req, res) => {
  const isSupplier = req.body.party_type === 'supplier' || req.body.partyType === 'supplier';
  if (isSupplier) {
    return router.handle({ ...req, url: '/suppliers', method: 'POST' }, res);
  }
  return router.handle({ ...req, url: '/customers', method: 'POST' }, res);
});

// POST /api/parties/merge
router.post('/parties/merge', async (req, res) => {
  const client = await pool.connect();
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { primary_id, duplicate_ids = [], party_type = 'customer' } = req.body || {};
    const dupIds = Array.isArray(duplicate_ids) ? duplicate_ids.filter(Boolean) : [];
    if (!orgId || !primary_id || dupIds.length === 0) {
      return res.status(400).json({ error: 'org_id, primary_id, and duplicate_ids are required' });
    }

    await client.query('BEGIN');
    await client.query(
      `UPDATE credit_transactions
       SET party_id = $1
       WHERE party_id = ANY($2::uuid[]) AND (org_id = $3 OR organization_id = $3)`,
      [primary_id, dupIds, orgId]
    );

    if (party_type === 'supplier') {
      await client.query(
        `UPDATE purchase_invoices
         SET supplier_id = $1
         WHERE supplier_id = ANY($2::uuid[]) AND (org_id = $3 OR organization_id = $3)`,
        [primary_id, dupIds, orgId]
      );
      await client.query(
        `DELETE FROM suppliers WHERE id = ANY($1::uuid[]) AND (org_id = $2 OR organization_id = $2)`,
        [dupIds, orgId]
      );
    } else {
      await client.query(
        `UPDATE sales
         SET customer_id = $1
         WHERE customer_id = ANY($2::uuid[]) AND (org_id = $3 OR organization_id = $3)`,
        [primary_id, dupIds, orgId]
      );
      await client.query(
        `DELETE FROM customers WHERE id = ANY($1::uuid[]) AND (org_id = $2 OR organization_id = $2)`,
        [dupIds, orgId]
      );
    }

    await client.query('COMMIT');
    return res.json({ success: true, primary_id, merged_count: dupIds.length });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ==================== CREDIT TRANSACTIONS ====================

// GET /api/credit-transactions
router.get('/credit-transactions', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    const { party_id, party_type, order = 'desc' } = req.query;

    let query = 'SELECT * FROM credit_transactions WHERE (org_id = $1 OR organization_id = $1)';
    const params = [orgId];

    if (party_id) {
      params.push(party_id);
      query += ` AND party_id = $${params.length}`;
    }
    if (party_type) {
      params.push(party_type);
      query += ` AND party_type = $${params.length}`;
    }

    const safeOrder = order.toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    query += ` ORDER BY created_at ${safeOrder}`;
    const result = await pool.query(query, params);
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/credit-transactions
router.post('/credit-transactions', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const {
      party_type = 'customer',
      party_id,
      type = 'credit',
      amount = 0,
      payment_mode = 'Cash',
      description = 'Opening balance',
      reference_id = '',
      reference_type = '',
    } = req.body;

    const result = await pool.query(
      `INSERT INTO credit_transactions (
        org_id, organization_id, party_type, party_id, type, amount, payment_mode, description, reference_id, reference_type, created_by
      ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *`,
      [orgId, party_type, party_id, type, amount, payment_mode, description, reference_id, reference_type, req.user?.id || null]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create credit transaction error:', err);
    return res.status(500).json({ error: err.message });
  }
});

router.post('/credit-transactions/bulk', async (req, res) => {
  const client = await pool.connect();
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const rows = Array.isArray(req.body.transactions) ? req.body.transactions : (Array.isArray(req.body) ? req.body : []);
    await client.query('BEGIN');
    const inserted = [];
    for (const r of rows) {
      const resTx = await client.query(
        `INSERT INTO credit_transactions (
          org_id, organization_id, party_type, party_id, type, amount, payment_mode, description, reference_id, reference_type, created_by
        ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [orgId, r.party_type || 'customer', r.party_id, r.type || 'credit', Number(r.amount || 0), r.payment_mode || 'Cash', r.description || '', r.reference_id || '', r.reference_type || '', req.user?.id || null]
      );
      inserted.push(resTx.rows[0]);
    }
    await client.query('COMMIT');
    return res.status(201).json({ count: inserted.length, transactions: inserted });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

router.delete('/credit-transactions/reference/:refId', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    await pool.query(
      'DELETE FROM credit_transactions WHERE reference_id = $1 AND (org_id = $2 OR organization_id = $2)',
      [req.params.refId, orgId]
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// PUT /api/credit-transactions/reassign
router.put('/credit-transactions/reassign', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { from_party_id, to_party_id } = req.body || {};
    if (!orgId || !from_party_id || !to_party_id) {
      return res.status(400).json({ error: 'org_id, from_party_id, and to_party_id are required' });
    }
    const result = await pool.query(
      `UPDATE credit_transactions
       SET party_id = $1
       WHERE party_id = $2 AND (org_id = $3 OR organization_id = $3)`,
      [to_party_id, from_party_id, orgId]
    );
    return res.json({ success: true, count: result.rowCount || 0 });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== BANK ACCOUNTS ====================

router.get('/bank-accounts', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    const result = await pool.query(
      'SELECT * FROM bank_accounts WHERE (org_id = $1 OR organization_id = $1) ORDER BY is_default DESC, name ASC',
      [orgId]
    );
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/bank-accounts', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { name, type = 'bank', account_number, bank_name, ifsc, opening_balance = 0, is_default = false } = req.body;
    const result = await pool.query(
      `INSERT INTO bank_accounts (org_id, organization_id, name, type, account_number, bank_name, ifsc, opening_balance, is_default)
       VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [orgId, name, type, account_number, bank_name, ifsc, opening_balance, is_default]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/bank-accounts/bulk', async (req, res) => {
  const client = await pool.connect();
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const accounts = Array.isArray(req.body.accounts) ? req.body.accounts : [];
    if (!orgId) return res.status(400).json({ error: 'Organization ID is required' });
    await client.query('BEGIN');
    let count = 0;
    for (const acc of accounts) {
      const name = acc.name || acc.bank_name || acc.bankName || 'Bank Account';
      const accNum = acc.account_number || acc.accountNumber || null;
      const bankName = acc.bank_name || acc.bankName || name;
      const ifsc = acc.ifsc || acc.ifsc_code || acc.ifscCode || null;
      const bal = Number(acc.opening_balance ?? acc.balance ?? 0);
      const isDefault = Boolean(acc.is_default ?? acc.is_primary ?? acc.isDefault ?? false);
      if (acc.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(acc.id))) {
        await client.query(
          `INSERT INTO bank_accounts (id, org_id, organization_id, name, type, account_number, bank_name, ifsc, opening_balance, is_default)
           VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name, account_number = EXCLUDED.account_number, bank_name = EXCLUDED.bank_name,
             ifsc = EXCLUDED.ifsc, opening_balance = EXCLUDED.opening_balance, is_default = EXCLUDED.is_default`,
          [acc.id, orgId, name, acc.type || acc.account_type || acc.accountType || 'bank', accNum, bankName, ifsc, bal, isDefault]
        );
      } else {
        await client.query(
          `INSERT INTO bank_accounts (org_id, organization_id, name, type, account_number, bank_name, ifsc, opening_balance, is_default)
           VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8)`,
          [orgId, name, acc.type || acc.account_type || acc.accountType || 'bank', accNum, bankName, ifsc, bal, isDefault]
        );
      }
      count++;
    }
    await client.query('COMMIT');
    return res.status(201).json({ success: true, count });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT /api/bank-accounts/cash-in-hand
router.put('/bank-accounts/cash-in-hand', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const balance = Number(req.body.amount ?? req.body.balance ?? 0);
    if (!orgId) return res.status(400).json({ error: 'Organization ID is required' });
    await pool.query('UPDATE organizations SET cash_in_hand = $1 WHERE id = $2', [balance, orgId]);
    await pool.query(
      `INSERT INTO store_settings (org_id, organization_id, setting_key, setting_value, updated_at)
       VALUES ($1, $1, 'cash_in_hand', $2::jsonb, NOW())
       ON CONFLICT (org_id, setting_key)
       DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()`,
      [orgId, JSON.stringify({ balance })]
    );
    return res.json({ success: true, balance });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/bank-accounts/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const updates = { ...req.body };
    delete updates.id;
    delete updates.created_at;
    delete updates.org_id;
    delete updates.organization_id;
    const fields = Object.keys(updates).filter(k => /^[a-zA-Z0-9_]+$/.test(k));
    if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });
    const setClauses = fields.map((f, i) => `"${f}" = $${i + 3}`).join(', ');
    const values = fields.map(f => updates[f]);
    const result = await pool.query(
      `UPDATE bank_accounts SET ${setClauses} WHERE id = $1 AND (org_id = $2 OR organization_id = $2) RETURNING *`,
      [req.params.id, orgId, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Bank account not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/bank-accounts/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    await pool.query('DELETE FROM bank_accounts WHERE id = $1 AND (org_id = $2 OR organization_id = $2)', [req.params.id, orgId]);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== BANK TRANSACTIONS ====================

router.get('/bank-transactions', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);
    const { account_id, start_date, end_date, limit } = req.query;
    let query = 'SELECT * FROM bank_transactions WHERE (org_id = $1 OR organization_id = $1)';
    const params = [orgId];
    if (account_id) {
      params.push(account_id);
      query += ` AND (account_id = $${params.length} OR target_account_id = $${params.length})`;
    }
    if (start_date) {
      params.push(start_date);
      query += ` AND date >= $${params.length}`;
    }
    if (end_date) {
      params.push(end_date);
      query += ` AND date <= $${params.length}`;
    }
    query += ' ORDER BY date DESC, created_at DESC';
    if (limit && Number(limit) > 0) {
      params.push(Number(limit));
      query += ` LIMIT $${params.length}`;
    }
    const result = await pool.query(query, params);
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/bank-transactions', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    if (!orgId) return res.status(400).json({ error: 'Organization ID is required' });
    const b = req.body || {};
    const txDate = b.date || new Date().toISOString().split('T')[0];
    const txType = b.type || 'money_in';
    const accountId = b.account_id || b.accountId || null;
    const targetAccountId = b.target_account_id || b.targetAccountId || null;
    const amount = Number(b.amount || 0);
    const paymentMode = b.payment_mode || b.paymentMode || 'Bank';
    const partyName = b.party_name || b.partyName || null;
    const category = b.category || null;
    const referenceNo = b.reference_no || b.referenceNo || null;
    const notes = b.notes || null;

    const result = await pool.query(
      `INSERT INTO bank_transactions (
        org_id, organization_id, date, type, account_id, target_account_id,
        amount, payment_mode, party_name, category, reference_no, notes, created_by
      ) VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING *`,
      [orgId, txDate, txType, accountId, targetAccountId, amount, paymentMode, partyName, category, referenceNo, notes, req.user?.id || null]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/bank-transactions/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    await pool.query(
      'DELETE FROM bank_transactions WHERE id = $1 AND (org_id = $2 OR organization_id = $2)',
      [req.params.id, orgId]
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
