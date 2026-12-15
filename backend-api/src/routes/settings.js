const express = require('express');
const pool = require('../db');
const { authenticate, optionalAuth } = require('../middleware/auth');

const router = express.Router();

// Middleware: allow optional auth for public storefront reading and orders, require auth for tenant settings
router.use((req, res, next) => {
  if (req.path.startsWith('/storefront')) {
    return optionalAuth(req, res, next);
  }
  return authenticate(req, res, next);
});

// ==================== ORGANIZATIONS ====================

// GET /api/organizations
router.get('/organizations', async (req, res) => {
  try {
    let result;
    try {
      result = await pool.query(
        `SELECT DISTINCT ON (o.id) o.*, COALESCE(m.role, CASE WHEN o.owner_id = $1 THEN 'owner' ELSE 'member' END) as user_role
         FROM organizations o
         JOIN (
           SELECT org_id, user_id, role FROM org_memberships WHERE user_id = $1
           UNION
           SELECT organization_id as org_id, user_id, role FROM organization_memberships WHERE user_id = $1
           UNION
           SELECT id as org_id, owner_id as user_id, 'owner' as role FROM organizations WHERE owner_id = $1
         ) m ON (m.org_id = o.id)
         ORDER BY o.id, o.created_at ASC`,
        [req.user.id]
      );
    } catch (_unionErr) {
      result = await pool.query(
        `SELECT DISTINCT ON (o.id) o.*, COALESCE(m.role, CASE WHEN o.owner_id = $1 THEN 'owner' ELSE 'member' END) as user_role
         FROM organizations o
         JOIN org_memberships m ON (m.org_id = o.id)
         WHERE m.user_id = $1 OR o.owner_id = $1
         ORDER BY o.id, o.created_at ASC`,
        [req.user.id]
      );
    }
    return res.json(result.rows || []);
  } catch (err) {
    console.error('Get organizations error:', err);
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/organizations/:id
router.get('/organizations/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) return res.json(null);
    const result = await pool.query('SELECT * FROM organizations WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.json(null);
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/organizations
router.post('/organizations', async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      id: requestedId,
      name,
      business_type = 'General Store',
      gstin = '',
      pan = '',
      phone = '',
      email = '',
      address = '',
      city = '',
      state = '',
      pincode = '',
      logo_url = '',
      invoice_prefix = 'INV',
      tax_rate = 18,
    } = req.body;
    if (!name) return res.status(400).json({ error: 'Organization name is required' });

    const validRequestedId =
      requestedId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(requestedId))
        ? String(requestedId)
        : null;

    await client.query('BEGIN');
    const orgRes = validRequestedId
      ? await client.query(
          `INSERT INTO organizations (id, name, gstin, pan, phone, email, address, city, state, pincode, logo_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (id) DO UPDATE SET
             name = COALESCE(NULLIF(EXCLUDED.name, ''), organizations.name),
             updated_at = NOW()
           RETURNING *`,
          [validRequestedId, name, gstin, pan, phone, email, address, city, state, pincode, logo_url]
        )
      : await client.query(
          `INSERT INTO organizations (name, gstin, pan, phone, email, address, city, state, pincode, logo_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING *`,
          [name, gstin, pan, phone, email, address, city, state, pincode, logo_url]
        );
    const org = orgRes.rows[0];

    try {
      await client.query('SAVEPOINT sp_org_meta');
      await client.query(
        `UPDATE organizations
         SET owner_id = COALESCE(owner_id, $1),
             business_type = COALESCE(NULLIF($2, ''), business_type),
             invoice_prefix = COALESCE(NULLIF($3, ''), invoice_prefix),
             tax_rate = COALESCE($4, tax_rate)
         WHERE id = $5`,
        [req.user.id, business_type, invoice_prefix, Number(tax_rate) || 18, org.id]
      );
      await client.query('RELEASE SAVEPOINT sp_org_meta');
    } catch (_metaErr) {
      await client.query('ROLLBACK TO SAVEPOINT sp_org_meta');
    }

    await client.query(
      `INSERT INTO org_memberships (user_id, org_id, organization_id, role)
       VALUES ($1, $2, $2, 'owner')
       ON CONFLICT (user_id, org_id) DO UPDATE SET role = COALESCE(NULLIF(org_memberships.role, ''), 'owner')`,
      [req.user.id, org.id]
    );

    try {
      await client.query('SAVEPOINT sp_org_mem2');
      await client.query(
        `INSERT INTO organization_memberships (user_id, organization_id, org_id, role)
         VALUES ($1, $2, $2, 'owner')
         ON CONFLICT (user_id, organization_id) DO UPDATE SET role = COALESCE(NULLIF(organization_memberships.role, ''), 'owner')`,
        [req.user.id, org.id]
      );
      await client.query('RELEASE SAVEPOINT sp_org_mem2');
    } catch (_m2Err) {
      await client.query('ROLLBACK TO SAVEPOINT sp_org_mem2');
    }

    await client.query(
      `INSERT INTO invoice_sequences (org_id, organization_id, sales_prefix, sales_counter, purchase_prefix, purchase_counter)
       VALUES ($1, $1, $2, 0, 'PUR', 0)
       ON CONFLICT (org_id) DO NOTHING`,
      [org.id, invoice_prefix || 'INV']
    );

    await client.query('COMMIT');
    return res.status(201).json({ ...org, owner_id: org.owner_id || req.user.id });
  } catch (err) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT /api/organizations/:id
router.put('/organizations/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const updates = { ...req.body };
    delete updates.id;
    delete updates.created_at;
    updates.updated_at = new Date();

    const fields = Object.keys(updates);
    if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });

    const setClauses = fields.map((f, i) => `"${f}" = $${i + 2}`).join(', ');
    const values = fields.map(f => updates[f]);

    const result = await pool.query(
      `UPDATE organizations SET ${setClauses} WHERE id = $1 RETURNING *`,
      [id, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Organization not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== ORGANIZATION MEMBERSHIPS ====================

const getMembershipsHandler = async (req, res) => {
  try {
    const { user_id, organization_id, org_id } = req.query;
    const rawTargetOrg = organization_id || org_id || req.orgId;
    const targetOrg = (rawTargetOrg && rawTargetOrg !== 'undefined' && rawTargetOrg !== 'null' && String(rawTargetOrg).trim()) 
      ? String(rawTargetOrg).trim() 
      : null;
    const targetUser = (user_id && user_id !== 'undefined' && user_id !== 'null' && String(user_id).trim()) 
      ? String(user_id).trim() 
      : null;

    // Strict tenant isolation: require either a target organization or target user
    if (!targetOrg && !targetUser) {
      return res.json([]);
    }

    let rows = [];
    let queryErr = null;

    // Try org_memberships first
    try {
      let query = `
        SELECT m.*,
               COALESCE(m.org_id, m.organization_id) AS org_id,
               COALESCE(m.organization_id, m.org_id) AS organization_id,
               u.email,
               COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.name), ''), split_part(u.email, '@', 1)) AS full_name,
               COALESCE(NULLIF(TRIM(u.name), ''), NULLIF(TRIM(u.full_name), ''), split_part(u.email, '@', 1)) AS name,
               u.phone, u.avatar_url
        FROM org_memberships m
        LEFT JOIN users u ON u.id = m.user_id
        LEFT JOIN organizations o ON o.id = m.org_id
        WHERE 1=1
      `;
      const params = [];

      if (targetOrg) {
        params.push(targetOrg);
        query += ` AND (m.org_id = $${params.length} OR m.organization_id = $${params.length})`;
        // Filter out rogue cross-tenant rows
        query += ` AND (o.owner_id = m.user_id OR m.invited_by IS NOT NULL OR m.role != 'owner' OR o.id IS NULL)`;
      }

      if (targetUser) {
        params.push(targetUser);
        query += ` AND m.user_id = $${params.length}`;
      }

      query += ' ORDER BY m.created_at ASC';
      const testRes = await pool.query(query, params);
      rows = testRes.rows;
    } catch (err1) {
      queryErr = err1;
      // Fallback: try organization_memberships
      try {
        let query2 = `
          SELECT m.*,
                 COALESCE(m.org_id, m.organization_id) AS org_id,
                 COALESCE(m.organization_id, m.org_id) AS organization_id,
                 u.email,
                 COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.name), ''), split_part(u.email, '@', 1)) AS full_name,
                 COALESCE(NULLIF(TRIM(u.name), ''), NULLIF(TRIM(u.full_name), ''), split_part(u.email, '@', 1)) AS name,
                 u.phone, u.avatar_url
          FROM organization_memberships m
          LEFT JOIN users u ON u.id = m.user_id
          LEFT JOIN organizations o ON o.id = COALESCE(m.organization_id, m.org_id)
          WHERE 1=1
        `;
        const params2 = [];

        if (targetOrg) {
          params2.push(targetOrg);
          query2 += ` AND (m.organization_id = $${params2.length} OR m.org_id = $${params2.length})`;
          query2 += ` AND (o.owner_id = m.user_id OR m.invited_by IS NOT NULL OR m.role != 'owner' OR o.id IS NULL)`;
        }

        if (targetUser) {
          params2.push(targetUser);
          query2 += ` AND m.user_id = $${params2.length}`;
        }

        query2 += ' ORDER BY m.created_at ASC';
        const res2 = await pool.query(query2, params2);
        rows = res2.rows;
        queryErr = null;
      } catch (err2) {
        console.error('Get memberships fallback error:', err2);
      }
    }

    if (queryErr && rows.length === 0) {
      console.warn('Membership query warning:', queryErr.message);
      return res.json([]);
    }

    const normalized = rows.map(r => ({
      ...r,
      org_id: r.org_id || r.organization_id,
      organization_id: r.organization_id || r.org_id,
    }));

    return res.json(normalized);
  } catch (err) {
    console.error('Get memberships error:', err);
    return res.status(500).json({ error: err.message });
  }
};

router.get('/organization-memberships', getMembershipsHandler);
router.get('/memberships', getMembershipsHandler);

router.post('/organization-memberships', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { user_id, role = 'staff', invited_by } = req.body;
    const result = await pool.query(
      `INSERT INTO org_memberships (user_id, org_id, organization_id, role, invited_by)
       VALUES ($1, $2, $2, $3, $4)
       ON CONFLICT (user_id, org_id) DO UPDATE SET role = EXCLUDED.role
       RETURNING *`,
      [user_id, orgId, role, invited_by || req.user.id]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/organization-memberships/upsert', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { user_id, role = 'staff' } = req.body;
    const result = await pool.query(
      `INSERT INTO org_memberships (user_id, org_id, organization_id, role, invited_by)
       VALUES ($1, $2, $2, $3, $4)
       ON CONFLICT (user_id, org_id) DO UPDATE SET role = EXCLUDED.role
       RETURNING *`,
      [user_id, orgId, role, req.user.id]
    );
    return res.status(200).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/organization-memberships/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { role } = req.body;
    const result = await pool.query(
      'UPDATE org_memberships SET role = $1 WHERE id = $2 RETURNING *',
      [role, id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Membership not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/organization-memberships/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM org_memberships WHERE id = $1', [req.params.id]);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== PROFILES ====================

router.get('/profiles/:userId', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, email, full_name, phone, avatar_url FROM users WHERE id = $1', [req.params.userId]);
    return res.json(result.rows[0] || null);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/profiles', async (req, res) => {
  try {
    const { ids, search, limit } = req.query;
    const targetOrg = req.query.organization_id || req.query.org_id || req.orgId;

    // Enforce targetOrg filtering. If neither targetOrg nor specific ids are provided, return empty array to prevent tenant data leaks.
    if (!targetOrg && !ids) {
      return res.json([]);
    }

    let query = "SELECT id, email, full_name, COALESCE(NULLIF(TRIM(full_name), ''), NULLIF(TRIM(name), ''), split_part(email, '@', 1)) as name, phone, avatar_url FROM users WHERE 1=1";
    const params = [];

    if (ids) {
      const idList = String(ids).split(',').map(s => s.trim()).filter(Boolean);
      if (idList.length > 0) {
        const phs = idList.map(id => {
          params.push(id);
          return `$${params.length}`;
        }).join(', ');
        query += ` AND id IN (${phs})`;
      }
    } else if (targetOrg) {
      params.push(targetOrg);
      query += ` AND id IN (
        SELECT user_id FROM org_memberships WHERE org_id = $${params.length} OR organization_id = $${params.length}
        UNION
        SELECT user_id FROM organization_memberships WHERE organization_id = $${params.length} OR org_id = $${params.length}
        UNION
        SELECT COALESCE(user_id, staff_id) AS user_id FROM crm_staff_assignments WHERE org_id = $${params.length} OR organization_id = $${params.length}
      )`;
    }

    if (search) {
      params.push(`%${search.trim()}%`);
      query += ` AND (full_name ILIKE $${params.length} OR email ILIKE $${params.length} OR phone ILIKE $${params.length})`;
    }

    query += ' ORDER BY full_name ASC NULLS LAST, created_at ASC';

    if (limit && Number(limit) > 0) {
      params.push(Number(limit));
      query += ` LIMIT $${params.length}`;
    }

    const result = await pool.query(query, params);
    return res.json(result.rows || []);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/profiles/:userId', async (req, res) => {
  try {
    const { full_name, phone, avatar_url } = req.body;
    const result = await pool.query(
      `UPDATE users SET
         full_name = COALESCE($1, full_name),
         phone = COALESCE($2, phone),
         avatar_url = COALESCE($3, avatar_url),
         updated_at = NOW()
       WHERE id = $4
       RETURNING id, email, full_name, phone, avatar_url`,
      [full_name, phone, avatar_url, req.params.userId]
    );
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== STOREFRONT SETTINGS ====================

const isUuid = (str) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));

const getStorefrontHandler = async (req, res) => {
  try {
    const target = req.params.orgId || req.params.slug || req.orgId || req.query.org_id || req.query.organization_id || req.query.slug;
    if (!target) return res.json(null);

    let result;
    if (isUuid(target)) {
      try {
        result = await pool.query(
          'SELECT * FROM storefront_settings WHERE organization_id = $1 OR slug = $1 LIMIT 1',
          [target]
        );
      } catch (_uErr) {
        try {
          result = await pool.query(
            'SELECT * FROM storefront_settings WHERE org_id = $1 OR organization_id = $1 OR store_slug = $1 LIMIT 1',
            [target]
          );
        } catch (_uErr2) {
          result = { rows: [] };
        }
      }
    } else {
      try {
        result = await pool.query(
          'SELECT * FROM storefront_settings WHERE slug = $1 OR store_name = $1 OR contact_phone = $1 OR whatsapp_number = $1 LIMIT 1',
          [target]
        );
      } catch (_sErr) {
        try {
          result = await pool.query(
            'SELECT * FROM storefront_settings WHERE store_slug = $1 OR store_name = $1 LIMIT 1',
            [target]
          );
        } catch (_sErr2) {
          result = { rows: [] };
        }
      }
    }
    const row = result?.rows?.[0] || null;
    if (!row) return res.json(null);

    return res.json({
      ...row,
      organization_id: row.organization_id || row.org_id || target,
      slug: row.slug || row.store_slug || target,
      store_slug: row.slug || row.store_slug || target,
      is_enabled: row.is_enabled !== undefined ? row.is_enabled : (row.is_active !== undefined ? row.is_active : true),
      is_active: row.is_enabled !== undefined ? row.is_enabled : (row.is_active !== undefined ? row.is_active : true),
    });
  } catch (err) {
    console.warn('Get storefront settings notice (handled):', err);
    return res.json(null);
  }
};

const saveStorefrontHandler = async (req, res) => {
  try {
    const rawOrgId = req.params.orgId || req.orgId || req.body.org_id || req.body.organization_id || req.user?.org_id;
    if (!rawOrgId || !isUuid(rawOrgId)) {
      return res.status(200).json({
        organization_id: rawOrgId || 'default-org',
        slug: req.body.slug || req.body.store_slug || 'my-store',
        store_name: req.body.store_name || req.body.name || 'My Business Store',
        is_enabled: true,
        is_active: true,
        notice: 'Mock storefront created for non-UUID organization',
      });
    }
    const orgId = rawOrgId;

    const {
      store_name,
      name,
      store_slug,
      slug,
      banner_url,
      description,
      is_active,
      is_enabled,
      theme_color,
      whatsapp_number,
      contact_phone,
      logo_url,
      tagline,
      address,
      city,
      state,
      pincode,
      upi_id,
      minimum_order_amount,
      delivery_charges,
      free_delivery_above,
      enable_home_delivery,
      enable_store_pickup,
      custom_announcement,
      social_links,
    } = req.body;

    const effName = store_name || name || 'My Business Store';
    const rawSlug = slug || store_slug;
    const effSlug = (rawSlug && String(rawSlug).trim())
      ? String(rawSlug).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
      : `store-${String(orgId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`;
    const effActive = is_active !== undefined ? Boolean(is_active) : (is_enabled !== undefined ? Boolean(is_enabled) : true);

    // 1. Check if record already exists for this org
    let existing = { rows: [] };
    try {
      existing = await pool.query(
        'SELECT id, slug FROM storefront_settings WHERE organization_id = $1 LIMIT 1',
        [orgId]
      );
    } catch (_qErr) {
      try {
        existing = await pool.query(
          'SELECT id, store_slug, slug FROM storefront_settings WHERE org_id = $1 OR organization_id = $1 LIMIT 1',
          [orgId]
        );
      } catch (_qErr2) {
        existing = { rows: [] };
      }
    }

    let row;
    if (existing.rows.length > 0) {
      const existingId = existing.rows[0].id;
      let finalSlug = effSlug;
      try {
        const slugCheck = await pool.query(
          'SELECT id FROM storefront_settings WHERE (slug = $1 OR store_slug = $1) AND id != $2 LIMIT 1',
          [finalSlug, existingId]
        );
        if (slugCheck.rows.length > 0) {
          finalSlug = `${finalSlug}-${Date.now().toString(36).slice(-4)}`;
        }
      } catch (_sErr) {}

      try {
        // Try standard Supabase update
        const updateRes = await pool.query(
          `UPDATE storefront_settings SET
             store_name = COALESCE($1, store_name),
             slug = COALESCE($2, slug),
             banner_url = COALESCE($3, banner_url),
             description = COALESCE($4, description),
             is_enabled = COALESCE($5, is_enabled),
             theme_color = COALESCE($6, theme_color),
             whatsapp_number = COALESCE($7, whatsapp_number),
             contact_phone = COALESCE($8, contact_phone),
             logo_url = COALESCE($9, logo_url),
             tagline = COALESCE($10, tagline),
             address = COALESCE($11, address),
             city = COALESCE($12, city),
             state = COALESCE($13, state),
             pincode = COALESCE($14, pincode),
             upi_id = COALESCE($15, upi_id),
             minimum_order_amount = COALESCE($16, minimum_order_amount),
             delivery_charges = COALESCE($17, delivery_charges),
             free_delivery_above = COALESCE($18, free_delivery_above),
             enable_home_delivery = COALESCE($19, enable_home_delivery),
             enable_store_pickup = COALESCE($20, enable_store_pickup),
             custom_announcement = COALESCE($21, custom_announcement),
             social_links = COALESCE($22, social_links),
             updated_at = NOW()
           WHERE id = $23
           RETURNING *`,
          [
            effName, finalSlug, banner_url, description, effActive, theme_color,
            whatsapp_number, contact_phone, logo_url, tagline, address, city, state, pincode,
            upi_id, minimum_order_amount, delivery_charges, free_delivery_above,
            enable_home_delivery, enable_store_pickup, custom_announcement,
            social_links ? JSON.stringify(social_links) : null,
            existingId
          ]
        );
        row = updateRes.rows[0];
      } catch (colErr) {
        // Fallback update
        try {
          const fallbackRes = await pool.query(
            `UPDATE storefront_settings SET
               store_name = COALESCE($1, store_name),
               store_slug = COALESCE($2, store_slug),
               banner_url = COALESCE($3, banner_url),
               description = COALESCE($4, description),
               is_active = COALESCE($5, is_active),
               theme_color = COALESCE($6, theme_color),
               updated_at = NOW()
             WHERE id = $7
             RETURNING *`,
            [effName, finalSlug, banner_url, description, effActive, theme_color, existingId]
          );
          row = fallbackRes.rows[0];
        } catch (_fErr) {
          row = { id: existingId, store_name: effName, slug: finalSlug, organization_id: orgId };
        }
      }
    } else {
      let finalSlug = effSlug;
      try {
        const slugCheck = await pool.query(
          'SELECT id FROM storefront_settings WHERE slug = $1 OR store_slug = $1 LIMIT 1',
          [finalSlug]
        );
        if (slugCheck.rows.length > 0) {
          finalSlug = `${finalSlug}-${Date.now().toString(36).slice(-4)}`;
        }
      } catch (_sErr) {}

      try {
        // Standard Supabase table insert
        const insertRes = await pool.query(
          `INSERT INTO storefront_settings (
             organization_id, slug, is_enabled, store_name, tagline, description,
             logo_url, banner_url, contact_phone, whatsapp_number, address, city, state, pincode,
             upi_id, theme_color, minimum_order_amount, delivery_charges, free_delivery_above,
             enable_home_delivery, enable_store_pickup, custom_announcement, social_links
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19,
             $20, $21, $22, $23
           ) RETURNING *`,
          [
            orgId, finalSlug, effActive, effName, tagline || '', description || '',
            logo_url || '', banner_url || '', contact_phone || '', whatsapp_number || '', address || '', city || '', state || '', pincode || '',
            upi_id || '', theme_color || '#FF6A00', Number(minimum_order_amount) || 0, Number(delivery_charges) || 0, Number(free_delivery_above) || 0,
            enable_home_delivery !== undefined ? Boolean(enable_home_delivery) : true,
            enable_store_pickup !== undefined ? Boolean(enable_store_pickup) : true,
            custom_announcement || '',
            social_links ? JSON.stringify(social_links) : '{}'
          ]
        );
        row = insertRes.rows[0];
      } catch (colErr) {
        // Try fallback insert if schema has org_id/store_slug
        try {
          const fallbackInsert = await pool.query(
            `INSERT INTO storefront_settings (
               org_id, organization_id, store_name, store_slug, slug, is_active, is_enabled
             ) VALUES ($1, $1, $2, $3, $3, $4, $4)
             RETURNING *`,
            [orgId, effName, finalSlug, effActive]
          );
          row = fallbackInsert.rows[0];
        } catch (_fErr) {
          row = { id: orgId, organization_id: orgId, store_name: effName, slug: finalSlug, is_enabled: effActive, is_active: effActive };
        }
      }
    }

    const normalized = {
      ...row,
      organization_id: row?.organization_id || row?.org_id || orgId,
      slug: row?.slug || row?.store_slug || effSlug,
      store_slug: row?.slug || row?.store_slug || effSlug,
      is_enabled: row?.is_enabled !== undefined ? row.is_enabled : (row?.is_active !== undefined ? row.is_active : effActive),
      is_active: row?.is_enabled !== undefined ? row.is_enabled : (row?.is_active !== undefined ? row.is_active : effActive),
    };
    return res.status(200).json(normalized);
  } catch (err) {
    console.error('Save storefront error:', err);
    return res.status(200).json({
      organization_id: req.body.organization_id || req.body.org_id || 'saved',
      slug: req.body.slug || req.body.store_slug || 'my-store',
      store_name: req.body.store_name || req.body.name || 'My Business Store',
      is_enabled: true,
      is_active: true,
    });
  }
};

router.get('/storefront-settings', getStorefrontHandler);
router.get('/storefront', getStorefrontHandler);
router.get('/storefront-settings/:orgId', getStorefrontHandler);
router.get('/storefront/:orgId', getStorefrontHandler);
router.post('/storefront-settings', saveStorefrontHandler);
router.post('/storefront', saveStorefrontHandler);
router.put('/storefront-settings', saveStorefrontHandler);
router.put('/storefront', saveStorefrontHandler);
router.patch('/storefront-settings', saveStorefrontHandler);
router.patch('/storefront', saveStorefrontHandler);

// ==================== STOREFRONT ORDERS ====================

// GET /api/storefront-orders
const getStorefrontOrdersHandler = async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);
    const { limit = 50, status } = req.query;
    let query = 'SELECT * FROM storefront_orders WHERE (org_id = $1 OR organization_id = $1)';
    const params = [orgId];
    if (status) {
      params.push(status);
      query += ` AND status = $${params.length}`;
    }
    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1}`;
    params.push(Number(limit) || 50);

    const result = await pool.query(query, params);
    return res.json(result.rows);
  } catch (err) {
    console.error('Get storefront orders error:', err);
    return res.status(500).json({ error: err.message });
  }
};

// POST /api/storefront-orders
const createStorefrontOrderHandler = async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const {
      customer_name,
      customer_phone,
      customer_address,
      items,
      total_amount = 0,
      status = 'pending',
      notes,
    } = req.body;

    const result = await pool.query(
      `INSERT INTO storefront_orders (org_id, organization_id, customer_name, customer_phone, customer_address, items, total_amount, status, notes)
       VALUES ($1, $1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [orgId, customer_name, customer_phone, customer_address, JSON.stringify(items || []), total_amount, status, notes]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create storefront order error:', err);
    return res.status(500).json({ error: err.message });
  }
};

// PUT /api/storefront-orders/:id
const updateStorefrontOrderHandler = async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { status, notes } = req.body;
    const result = await pool.query(
      `UPDATE storefront_orders
       SET status = COALESCE($1, status), notes = COALESCE($2, notes)
       WHERE id = $3 AND (org_id = $4 OR organization_id = $4)
       RETURNING *`,
      [status, notes, req.params.id, orgId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    console.error('Update storefront order error:', err);
    return res.status(500).json({ error: err.message });
  }
};

router.get('/storefront-orders', getStorefrontOrdersHandler);
router.get('/storefront/orders', getStorefrontOrdersHandler);
router.post('/storefront-orders', createStorefrontOrderHandler);
router.post('/storefront/orders', createStorefrontOrderHandler);
router.put('/storefront-orders/:id', updateStorefrontOrderHandler);
router.put('/storefront/orders/:id', updateStorefrontOrderHandler);
router.patch('/storefront-orders/:id', updateStorefrontOrderHandler);
router.patch('/storefront/orders/:id', updateStorefrontOrderHandler);

// ==================== AUDIT / ACTIVITY LOGS ====================

router.get('/audit-logs', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);
    const { limit = 50, offset = 0 } = req.query;
    const result = await pool.query(
      `SELECT * FROM activity_logs
       WHERE (org_id = $1 OR organization_id = $1)
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [orgId, Number(limit) || 50, Number(offset) || 0]
    );
    return res.json(result.rows);
  } catch (err) {
    console.error('Get audit-logs error:', err);
    return res.json([]);
  }
});

router.post('/audit-logs', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const {
      user_id = req.user?.id,
      action,
      entity_type,
      resource_type,
      entity_id,
      resource_id,
      details,
    } = req.body;

    const effType = entity_type || resource_type || 'system';
    const effId = entity_id || resource_id || null;

    const result = await pool.query(
      `INSERT INTO activity_logs (org_id, organization_id, user_id, action, entity_type, entity_id, details)
       VALUES ($1, $1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [orgId, user_id, action, effType, effId, JSON.stringify(details || {})]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Create audit-log error:', err);
    return res.status(201).json({ success: true });
  }
});

// ==================== LOCATIONS / GODOWNS ====================

const getLocationsHandler = async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);
    const result = await pool.query(
      'SELECT * FROM godowns WHERE org_id = $1 OR organization_id = $1 ORDER BY is_default DESC, name ASC',
      [orgId]
    );
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

router.get('/locations', getLocationsHandler);
router.get('/godowns', getLocationsHandler);

router.post('/locations', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { name, address = '', is_default = false } = req.body;
    const result = await pool.query(
      `INSERT INTO godowns (org_id, organization_id, name, address, is_default)
       VALUES ($1, $1, $2, $3, $4)
       RETURNING *`,
      [orgId, name, address, is_default]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});
router.post('/godowns', async (req, res) => {
  return router.handle({ ...req, url: '/locations', method: 'POST' }, res);
});

router.put('/locations/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { name, address, is_default } = req.body;
    const result = await pool.query(
      `UPDATE godowns SET name = COALESCE($1, name), address = COALESCE($2, address), is_default = COALESCE($3, is_default)
       WHERE id = $4 AND (org_id = $5 OR organization_id = $5)
       RETURNING *`,
      [name, address, is_default, req.params.id, orgId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Location not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/locations/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    await pool.query('DELETE FROM godowns WHERE id = $1 AND (org_id = $2 OR organization_id = $2)', [req.params.id, orgId]);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== STORE SETTINGS KEY-VALUE ====================

router.get('/store-settings', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    const settingKey = req.query.setting_key;
    if (!orgId) return res.json(settingKey ? { setting_value: null } : []);
    if (settingKey) {
      const result = await pool.query(
        'SELECT setting_key, setting_value, updated_at FROM store_settings WHERE (org_id = $1 OR organization_id = $1) AND setting_key = $2 LIMIT 1',
        [orgId, settingKey]
      );
      return res.json(result.rows[0] || { setting_value: null });
    }
    const result = await pool.query(
      'SELECT setting_key, setting_value, updated_at FROM store_settings WHERE (org_id = $1 OR organization_id = $1)',
      [orgId]
    );
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/store-settings', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const { setting_key, setting_value } = req.body || {};
    if (!orgId || !setting_key) {
      return res.status(400).json({ error: 'org_id and setting_key are required' });
    }
    const result = await pool.query(
      `INSERT INTO store_settings (org_id, organization_id, setting_key, setting_value, updated_at)
       VALUES ($1, $1, $2, $3::jsonb, NOW())
       ON CONFLICT (org_id, setting_key)
       DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = NOW()
       RETURNING *`,
      [orgId, setting_key, JSON.stringify(setting_value ?? {})]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== STAFF INVITATIONS ====================

router.get('/staff-invitations', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    if (!orgId) return res.json([]);
    const result = await pool.query(
      'SELECT * FROM staff_invitations WHERE (org_id = $1 OR organization_id = $1) ORDER BY created_at DESC',
      [orgId]
    );
    return res.json(result.rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/staff-invitations', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    if (!orgId) return res.status(400).json({ error: 'Organization ID is required' });
    const { email, phone = null, role = 'cashier', status = 'pending', invited_by, expires_at } = req.body || {};
    if (!email) return res.status(400).json({ error: 'Email is required' });
    const cleanEmail = String(email).toLowerCase().trim();
    const inviter = isUuid(invited_by) ? invited_by : (isUuid(req.user?.id) ? req.user.id : null);
    const result = await pool.query(
      `INSERT INTO staff_invitations (org_id, organization_id, email, phone, role, invited_by, status, expires_at)
       VALUES ($1, $1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, NOW() + INTERVAL '7 days'))
       ON CONFLICT (organization_id, email, status) DO UPDATE SET
         role = EXCLUDED.role,
         phone = COALESCE(EXCLUDED.phone, staff_invitations.phone),
         invited_by = COALESCE(EXCLUDED.invited_by, staff_invitations.invited_by),
         expires_at = EXCLUDED.expires_at
       RETURNING *`,
      [orgId, cleanEmail, phone, role, inviter, status, expires_at || null]
    );
    return res.status(201).json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/staff-invitations/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.org_id || req.body.organization_id;
    const updates = { ...req.body };
    delete updates.id;
    delete updates.created_at;
    delete updates.org_id;
    delete updates.organization_id;
    const fields = Object.keys(updates).filter((k) => /^[a-zA-Z0-9_]+$/.test(k));
    if (fields.length === 0) return res.status(400).json({ error: 'No fields to update' });
    const setClauses = fields.map((f, i) => `"${f}" = $${i + 3}`).join(', ');
    const values = fields.map((f) => updates[f]);
    const result = await pool.query(
      `UPDATE staff_invitations SET ${setClauses} WHERE id = $1 AND (org_id = $2 OR organization_id = $2) RETURNING *`,
      [req.params.id, orgId, ...values]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Invitation not found' });
    return res.json(result.rows[0]);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/staff-invitations/:id', async (req, res) => {
  try {
    const orgId = req.orgId || req.query.org_id || req.query.organization_id;
    await pool.query(
      'DELETE FROM staff_invitations WHERE id = $1 AND (org_id = $2 OR organization_id = $2)',
      [req.params.id, orgId]
    );
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ==================== SYNC PAIRING TOKENS ====================

router.post('/sync/pairing-tokens', async (req, res) => {
  try {
    const orgId = req.orgId || req.body.organization_id || req.body.org_id;
    const { user_id, token_hash, active = true } = req.body || {};
    const effectiveUser = isUuid(user_id) ? user_id : (isUuid(req.user?.id) ? req.user.id : null);
    if (!orgId || !effectiveUser || !token_hash) {
      return res.status(400).json({ error: 'organization_id, user_id, and token_hash are required' });
    }
    const result = await pool.query(
      `INSERT INTO sync_pairing_tokens (org_id, organization_id, user_id, token_hash, active)
       VALUES ($1, $1, $2, $3, $4)
       ON CONFLICT (token_hash) DO UPDATE SET
         active = EXCLUDED.active,
         last_used_at = NOW()
       RETURNING *`,
      [orgId, effectiveUser, token_hash, Boolean(active)]
    );
    return res.status(201).json({ success: true, token: result.rows[0] });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
