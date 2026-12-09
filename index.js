require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const pool = require('./db');
const mpesa = require('./mpesa');

const app = express();
app.use(cors());
app.use(express.json());

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set. Refusing to start without it on the live site.'); process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
// DATA_DIR = a folder that survives restarts (the Render disk). Locally it defaults to the server folder.
const DATA_DIR = process.env.DATA_DIR || __dirname;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR));
// Mod/skin/map files live here and are NEVER served statically - only via the signed /api/download route
const PRIVATE_DIR = path.join(DATA_DIR, 'private-files');
if (!fs.existsSync(PRIVATE_DIR)) fs.mkdirSync(PRIVATE_DIR, { recursive: true });

// Shared storage pool across all sellers combined
const TOTAL_STORAGE_BYTES = 8 * 1024 * 1024 * 1024; // 8 GB shared

const wrap = fn => (req, res) => fn(req, res).catch(err => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Server error' });
});

function auth(required = true) {
  return (req, res, next) => {
    const h = req.headers.authorization;
    if (!h) { if (required) return res.status(401).json({ error: 'Sign in required' }); return next(); }
    try {
      const payload = jwt.verify(h.replace('Bearer ', ''), JWT_SECRET);
      req.user = payload;
      next();
    } catch {
      if (required) return res.status(401).json({ error: 'Session expired, please sign in again' });
      next();
    }
  };
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed' });
    next();
  };
}
const SELLER_ROLES = ['seller_gear', 'seller_skins', 'seller_maps', 'seller_trucks'];
const CATEGORY_BY_ROLE = {
  seller_gear: 'pc-accessories',
  seller_skins: 'skins',
  seller_maps: 'maps',
  seller_trucks: 'trucks'
};

// Never expose the raw file path to shoppers who haven't bought it
function stripFilePath(p) {
  const { file_path, ...rest } = p;
  return { ...rest, has_file: !!file_path };
}

// ---- file upload (mod/skin/map files + images) ----
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, file.fieldname === 'file' ? PRIVATE_DIR : UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + Math.round(Math.random() * 1e9) + path.extname(file.originalname))
});
const upload = multer({ storage, limits: { fileSize: 2 * 1024 * 1024 * 1024 } }); // 2GB per file max

// ---- Auth ----
app.post('/api/auth/register', wrap(async (req, res) => {
  const { name, email, password, role } = req.body;
  if (!name || !email || !password) { const e = new Error('Name, email and password are required'); e.status = 400; throw e; }
  const finalRole = SELLER_ROLES.includes(role) ? role : 'customer';
  const hash = await bcrypt.hash(password, 10);
  try {
    const r = await pool.query(
      'INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id, name, email, role',
      [name, email, hash, finalRole]
    );
    const user = r.rows[0];
    const token = jwt.sign({ id: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user });
  } catch (e) {
    if (e.code === '23505') { const err = new Error('An account with that email already exists'); err.status = 400; throw err; }
    throw e;
  }
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  const r = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
  const row = r.rows[0];
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    const e = new Error('Incorrect email or password'); e.status = 400; throw e;
  }
  const user = { id: row.id, name: row.name, email: row.email, role: row.role };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, user });
}));

// ---- Categories ----
app.get('/api/categories', wrap(async (_, res) => {
  res.json((await pool.query('SELECT slug, name FROM categories ORDER BY id')).rows);
}));

// ---- Products ----
app.get('/api/products', wrap(async (req, res) => {
  const { category, q, limit = 60, deals } = req.query;
  const r = await pool.query(
    `SELECT p.*, c.slug AS category, u.name AS seller,
       (SELECT count(*)::int FROM reviews r WHERE r.product_id=p.id) AS review_count,
       (SELECT round(avg(recommend::int)*5,1) FROM reviews r WHERE r.product_id=p.id) AS rating
     FROM products p
     JOIN categories c ON c.id=p.category_id
     JOIN users u ON u.id=p.seller_id
     WHERE ($1::text IS NULL OR c.slug=$1)
       AND ($3::text IS NULL OR p.title ILIKE '%'||$3||'%' OR p.tags ILIKE '%'||$3||'%')
       AND ($4::boolean IS NOT TRUE OR p.discount_pct>0)
     ORDER BY p.created_at DESC LIMIT $2`,
    [category || null, Math.min(+limit, 100), q || null, deals ? true : null]
  );
  res.json(r.rows.map(stripFilePath));
}));

app.get('/api/products/:id', wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT p.*, c.slug AS category, u.name AS seller FROM products p
     JOIN categories c ON c.id=p.category_id JOIN users u ON u.id=p.seller_id WHERE p.id=$1`,
    [req.params.id]
  );
  if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
  res.json(stripFilePath(r.rows[0]));
}));

app.get('/api/reviews/latest', wrap(async (_, res) => res.json((await pool.query(
  "SELECT r.id, r.body, u.name, p.title, p.id AS product_id FROM reviews r JOIN users u ON u.id=r.user_id JOIN products p ON p.id=r.product_id WHERE r.recommend AND length(r.body)>0 ORDER BY r.created_at DESC LIMIT 3"
)).rows)));

app.get('/api/products/:id/reviews', wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT r.*, u.name FROM reviews r JOIN users u ON u.id=r.user_id WHERE product_id=$1 ORDER BY r.created_at DESC`,
    [req.params.id]
  );
  res.json(r.rows);
}));

app.post('/api/products/:id/reviews', auth(), wrap(async (req, res) => {
  const { recommend, body } = req.body;
  await pool.query(
    `INSERT INTO reviews (product_id, user_id, recommend, body) VALUES ($1,$2,$3,$4)
     ON CONFLICT (product_id, user_id) DO UPDATE SET recommend=$3, body=$4, created_at=now()`,
    [req.params.id, req.user.id, !!recommend, body || '']
  );
  res.json({ ok: true });
}));

// ---- Seller: my products, create, discount, delete ----
app.get('/api/my/products', auth(), requireRole(...SELLER_ROLES), wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT p.*, c.slug AS category FROM products p JOIN categories c ON c.id=p.category_id WHERE seller_id=$1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json(r.rows);
}));

app.get('/api/my/storage', auth(), requireRole(...SELLER_ROLES), wrap(async (req, res) => {
  const total = (await pool.query('SELECT COALESCE(SUM(file_size_bytes),0)::bigint AS used FROM products')).rows[0].used;
  res.json({ used_bytes: Number(total), total_bytes: TOTAL_STORAGE_BYTES });
}));

app.post('/api/products', auth(), requireRole(...SELLER_ROLES),
  upload.fields([{ name: 'image', maxCount: 1 }, { name: 'file', maxCount: 1 }]),
  wrap(async (req, res) => {
    const { title, description, price_kes, discount_pct, tags } = req.body;
    if (!title || !price_kes) { const e = new Error('Title and price are required'); e.status = 400; throw e; }

    const modFile = req.files?.file?.[0];
    const imageFile = req.files?.image?.[0];

    if (modFile) {
      const used = Number((await pool.query('SELECT COALESCE(SUM(file_size_bytes),0)::bigint AS used FROM products')).rows[0].used);
      if (used + modFile.size > TOTAL_STORAGE_BYTES) {
        fs.unlinkSync(modFile.path);
        if (imageFile) fs.unlinkSync(imageFile.path);
        const e = new Error('Shared upload storage (8 GB) is full. Delete an old listing first.'); e.status = 400; throw e;
      }
    }

    const catSlug = CATEGORY_BY_ROLE[req.user.role];
    const cat = await pool.query('SELECT id FROM categories WHERE slug=$1', [catSlug]);
    const r = await pool.query(
      `INSERT INTO products (seller_id, category_id, title, description, price_kes, discount_pct, image_url, file_path, file_size_bytes, file_original_name, tags)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        req.user.id, cat.rows[0].id, title, description || '', price_kes, Math.min(+discount_pct || 0, 90),
        imageFile ? '/uploads/' + imageFile.filename : null,
        modFile ? '/private/' + modFile.filename : null,
        modFile ? modFile.size : 0,
        modFile ? modFile.originalname : null,
        tags || ''
      ]
    );
    res.json(r.rows[0]);
  })
);

app.patch('/api/products/:id/discount', auth(), requireRole(...SELLER_ROLES), wrap(async (req, res) => {
  const pct = Math.max(0, Math.min(90, +req.body.discount_pct || 0));
  const r = await pool.query('UPDATE products SET discount_pct=$1 WHERE id=$2 AND seller_id=$3 RETURNING *', [pct, req.params.id, req.user.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
  res.json(r.rows[0]);
}));

app.delete('/api/products/:id', auth(), wrap(async (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const r = await pool.query('SELECT * FROM products WHERE id=$1', [req.params.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'Not found' });
  if (!isAdmin && r.rows[0].seller_id !== req.user.id) return res.status(403).json({ error: 'Not allowed' });
  const p = r.rows[0];
  await pool.query('DELETE FROM products WHERE id=$1', [req.params.id]);
  const keepFile = p.file_path ? (await pool.query('SELECT 1 FROM order_items WHERE file_path=$1 LIMIT 1', [p.file_path])).rows.length > 0 : false;
  [[p.image_url, UPLOAD_DIR], [keepFile ? null : p.file_path, PRIVATE_DIR]].forEach(([u, dir]) => {
    if (u) { const fp = path.join(dir, path.basename(u)); if (fs.existsSync(fp)) fs.unlinkSync(fp); }
  });
  res.json({ ok: true });
}));

// ---- Orders / checkout (M-Pesa) ----
app.get('/api/config', (req, res) => res.json({ payments: mpesa.freeMode() ? 'free' : 'mpesa' }));

app.post('/api/orders', auth(), wrap(async (req, res) => {
  const { items, phone } = req.body; // items: [{id}]
  if (!items?.length) { const e = new Error('Cart is empty'); e.status = 400; throw e; }
  const free = mpesa.freeMode();
  let msisdn = null;
  if (!free) {
    msisdn = mpesa.normalizePhone(phone);
    if (!msisdn) { const e = new Error('Enter a valid Safaricom number, e.g. 0712345678'); e.status = 400; throw e; }
  }

  const ids = [...new Set(items.map(i => +i.id))];
  const prods = await pool.query('SELECT * FROM products WHERE id = ANY($1::int[])', [ids]);
  if (prods.rows.length !== ids.length) { const e = new Error('One of the items in your cart is no longer available.'); e.status = 400; throw e; }
  const priced = prods.rows.map(p => ({ p, price: Math.round(Number(p.price_kes) * (100 - p.discount_pct) / 100) }));
  const total = priced.reduce((s, x) => s + x.price, 0);

  const client = await pool.connect();
  let orderId;
  try {
    await client.query('BEGIN');
    const order = await client.query(
      'INSERT INTO orders (user_id, total_kes, status, phone) VALUES ($1,$2,$3,$4) RETURNING id',
      [req.user.id, total, free ? 'paid' : 'pending', msisdn]
    );
    orderId = order.rows[0].id;
    for (const { p, price } of priced) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, title, price_kes, file_path) VALUES ($1,$2,$3,$4,$5)',
        [orderId, p.id, p.title, price, p.file_path]
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK'); throw e;
  } finally { client.release(); }

  if (free) { await dl.issueLinks(orderId).catch(e => console.error('Could not prepare download links:', e.message)); return res.json({ order_id: orderId, status: 'paid' }); }

  try {
    const r = await mpesa.stkPush({ phone: msisdn, amount: total, orderId });
    await pool.query('UPDATE orders SET checkout_request_id=$1, merchant_request_id=$2 WHERE id=$3', [r.checkoutRequestId, r.merchantRequestId, orderId]);
    res.json({ order_id: orderId, status: 'pending' });
  } catch (e) {
    await pool.query("UPDATE orders SET status='failed', status_note=$1 WHERE id=$2", [e.message, orderId]);
    throw e;
  }
}));

// Checks with Safaricom (not with the browser) whether a pending order has been paid.
// It also keeps checking in the background, so a payment is noticed even if the buyer closed the page.
const payments = require('./payments')({ pool, mpesa, onPaid: id => dl.issueLinks(id) });
const settleOrder = payments.settleOrder;
payments.startReconciler();

app.get('/api/orders/:id/status', auth(), wrap(async (req, res) => {
  const r = await pool.query('SELECT * FROM orders WHERE id=$1', [req.params.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'Order not found' });
  if (r.rows[0].user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Not allowed' });
  const o = await settleOrder(r.rows[0]);
  res.json({ status: o.status, note: o.status_note || null, receipt: o.mpesa_receipt || null });
}));

// Safaricom calls this when the customer finishes. We never trust the body to mark an order paid:
// it only triggers a direct check with Safaricom, so a fake request can't unlock downloads.
app.post('/api/mpesa/callback', wrap(async (req, res) => {
  const cb = req.body?.Body?.stkCallback;
  if (cb?.CheckoutRequestID) {
    const r = await pool.query('SELECT * FROM orders WHERE checkout_request_id=$1', [cb.CheckoutRequestID]);
    if (r.rows.length) {
      if (Number(cb.ResultCode) === 0) {
        const receipt = (cb.CallbackMetadata?.Item || []).find(i => i.Name === 'MpesaReceiptNumber')?.Value;
        if (receipt) await pool.query('UPDATE orders SET mpesa_receipt=$1 WHERE id=$2', [String(receipt), r.rows[0].id]);
      }
      payments.forget(r.rows[0].id);
      await settleOrder(r.rows[0]);
    }
  }
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
}));

app.get('/api/orders/mine', auth(), wrap(async (req, res) => {
  const orders = await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY created_at DESC', [req.user.id]);
  for (const o of orders.rows) {
    o.items = (await pool.query('SELECT * FROM order_items WHERE order_id=$1', [o.id])).rows;
    if (o.status !== 'paid') o.items = o.items.map(({ file_path, ...rest }) => rest); // no file info until paid
  }
  res.json(orders.rows);
}));

// ---- Admin ----
app.get('/api/admin/stats', auth(), requireRole('admin'), wrap(async (req, res) => {
  const users = await pool.query("SELECT count(*)::int AS n FROM users");
  const sellers = await pool.query(`SELECT count(*)::int AS n FROM users WHERE role = ANY($1::text[])`, [SELLER_ROLES]);
  const products = await pool.query('SELECT count(*)::int AS n FROM products');
  const byCat = await pool.query('SELECT c.name, count(p.*)::int AS n FROM categories c LEFT JOIN products p ON p.category_id=c.id GROUP BY c.name');
  const storage = await pool.query('SELECT COALESCE(SUM(file_size_bytes),0)::bigint AS used FROM products');
  res.json({ users: users.rows[0].n, sellers: sellers.rows[0].n, products: products.rows[0].n, byCat: byCat.rows, storage_used_bytes: Number(storage.rows[0].used), storage_total_bytes: TOTAL_STORAGE_BYTES });
}));

app.get('/api/admin/users', auth(), requireRole('admin'), wrap(async (req, res) => {
  res.json((await pool.query('SELECT id, name, email, role, created_at FROM users ORDER BY created_at DESC')).rows);
}));

app.patch('/api/admin/users/:id/role', auth(), requireRole('admin'), wrap(async (req, res) => {
  const allowed = ['customer', ...SELLER_ROLES, 'admin'];
  if (!allowed.includes(req.body.role)) { const e = new Error('Invalid role'); e.status = 400; throw e; }
  const r = await pool.query('UPDATE users SET role=$1 WHERE id=$2 RETURNING id, name, email, role', [req.body.role, req.params.id]);
  res.json(r.rows[0]);
}));

app.delete('/api/admin/users/:id', auth(), requireRole('admin'), wrap(async (req, res) => {
  await pool.query('DELETE FROM users WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));


const dl = require('./downloads')({ pool, auth, wrap, PRIVATE_DIR, JWT_SECRET });
app.use('/api', dl);

// ---- Secure downloads: only the buyer (or admin) can fetch the file, via a short-lived link ----
app.get('/api/orders/:orderId/items/:itemId/download-link', auth(), wrap(async (req, res) => {
  const { orderId, itemId } = req.params;
  const o = await pool.query('SELECT * FROM orders WHERE id=$1', [orderId]);
  if (!o.rows.length) return res.status(404).json({ error: 'Order not found' });
  if (o.rows[0].user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Not allowed' });
  if (o.rows[0].status !== 'paid' && req.user.role !== 'admin') return res.status(402).json({ error: 'This order has not been paid yet.' });
  const item = await pool.query('SELECT * FROM order_items WHERE id=$1 AND order_id=$2', [itemId, orderId]);
  if (!item.rows.length || !item.rows[0].file_path) return res.status(404).json({ error: 'No file for this item' });
  const token = jwt.sign({ item_id: item.rows[0].id, file_path: item.rows[0].file_path }, JWT_SECRET, { expiresIn: '5m' });
  res.json({ url: `/api/download?token=${token}` });
}));

app.get('/api/download', wrap(async (req, res) => {
  let payload;
  try { payload = jwt.verify(req.query.token, JWT_SECRET); }
  catch { return res.status(401).send('This download link has expired. Go back to your library and try again.'); }
  const filePath = path.join(PRIVATE_DIR, path.basename(payload.file_path));
  if (!fs.existsSync(filePath)) return res.status(404).send('File not found.');
  res.download(filePath);
}));

// On the live site, this one server also serves the built website (client/dist)
const DIST = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(DIST)) {
  app.use(express.static(DIST));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.sendFile(path.join(DIST, 'index.html'));
  });
}

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log('HSG API running on port ' + PORT));
