// One-time download links: each link works once, lasts 2 days, and is tied to the buyer's account.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LINK_LIFETIME_MS = 2 * 24 * 60 * 60 * 1000;   // a link is valid for 2 days
const MAX_LINKS = 4;                                 // links per purchased item (the first plus replacements)
const STALE_CLAIM_MS = 2 * 60 * 1000;                // opened but the file never started
const STALE_STREAM_MS = 60 * 60 * 1000;              // started but never finished

const DDL = `
CREATE TABLE IF NOT EXISTS download_links (
  id SERIAL PRIMARY KEY,
  order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ,
  streamed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS download_links_item ON download_links(order_item_id);
`;

const sign = (id, secret) => crypto.createHmac('sha256', secret).update('dl:' + id).digest('hex').slice(0, 32);
const makeToken = (id, secret) => id + '.' + sign(id, secret);
function parseToken(tok, secret) {
  const m = /^(\d+)\.([a-f0-9]{32})$/.exec(String(tok || ''));
  if (!m) return null;
  try { if (!crypto.timingSafeEqual(Buffer.from(m[2]), Buffer.from(sign(m[1], secret)))) return null; } catch { return null; }
  return Number(m[1]);
}

// links: newest first
function computeState(links, now = Date.now(), max = MAX_LINKS) {
  const t = x => +new Date(x);
  const last = links[0];
  const done = links.find(l => l.completed_at);
  let state = 'none';
  if (last) {
    if (last.completed_at) state = 'completed';
    else if (last.failed_at) state = 'failed';
    else if (last.claimed_at) {
      if (last.streamed_at) state = now - t(last.streamed_at) < STALE_STREAM_MS ? 'downloading' : 'failed';
      else state = now - t(last.claimed_at) < STALE_CLAIM_MS ? 'downloading' : 'failed';
    } else if (t(last.expires_at) <= now) state = 'expired';
    else state = 'ready';
  }
  return {
    state, count: links.length, last,
    canNew: links.length < max && state !== 'ready' && state !== 'downloading',
    completedAt: done ? done.completed_at : null,
  };
}

const httpErr = (status, msg) => { const e = new Error(msg); e.status = status; return e; };

module.exports = function downloads({ pool, auth, wrap, PRIVATE_DIR, JWT_SECRET }) {
  const express = require('express');
  const jwt = require('jsonwebtoken');
  const router = express.Router();
  const ready = pool.query(DDL).then(() => null).catch(e => { console.error('download_links table problem:', e.message); return e; });

  async function loadItem(req) {
    const err = await ready; if (err) throw err;
    const { orderId, itemId } = req.params;
    const o = await pool.query('SELECT * FROM orders WHERE id=$1', [orderId]);
    if (!o.rows.length) throw httpErr(404, 'Order not found');
    const order = o.rows[0];
    if (order.user_id !== req.user.id && req.user.role !== 'admin') throw httpErr(403, 'Not allowed');
    if (order.status !== 'paid' && req.user.role !== 'admin') throw httpErr(402, 'This order has not been paid yet.');
    const it = await pool.query('SELECT * FROM order_items WHERE id=$1 AND order_id=$2', [itemId, orderId]);
    if (!it.rows.length || !it.rows[0].file_path) throw httpErr(404, 'No file for this item');
    return { order, item: it.rows[0] };
  }

  async function summary(itemId) {
    const r = await pool.query('SELECT * FROM download_links WHERE order_item_id=$1 ORDER BY id DESC', [itemId]);
    const s = computeState(r.rows);
    const out = { state: s.state, can_new: s.canNew, links_used: s.count, max: MAX_LINKS, completed_at: s.completedAt };
    if (s.state === 'ready') { out.token = makeToken(s.last.id, JWT_SECRET); out.expires_at = s.last.expires_at; }
    return out;
  }

  // old short-lived links are switched off
  router.get('/orders/:orderId/items/:itemId/download-link', (req, res) => res.status(410).json({ error: 'Please refresh the page (Ctrl+F5) and use the new download button.' }));
  router.get('/download', (req, res) => res.status(410).send('This download method has been replaced. Open your Library and request a new link.'));

  // what state is this purchase in?
  router.get('/orders/:orderId/items/:itemId/download-status', auth(), wrap(async (req, res) => {
    const { item } = await loadItem(req);
    res.json(await summary(item.id));
  }));

  // get a link (a new one only if there is no usable link)
  router.post('/orders/:orderId/items/:itemId/download-link', auth(), wrap(async (req, res) => {
    const { order, item } = await loadItem(req);
    const cur = await summary(item.id);
    if (cur.state === 'ready' || cur.state === 'downloading') return res.json(cur);
    if (!cur.can_new) throw httpErr(403, 'You have used all the download links for this item. Please contact support and we will help you.');
    await pool.query('INSERT INTO download_links (order_item_id, user_id, expires_at) VALUES ($1,$2,$3)', [item.id, order.user_id, new Date(Date.now() + LINK_LIFETIME_MS)]);
    res.json(await summary(item.id));
  }));

  // the buyer opens the link while signed in: the link is used up here
  router.post('/downloads/redeem', auth(), wrap(async (req, res) => {
    const err = await ready; if (err) throw err;
    const id = parseToken(req.body && req.body.token, JWT_SECRET);
    if (!id) throw httpErr(400, 'This download link is not valid.');
    const l = await pool.query('SELECT * FROM download_links WHERE id=$1', [id]);
    if (!l.rows.length) throw httpErr(404, 'This download link is not valid.');
    if (l.rows[0].user_id !== req.user.id && req.user.role !== 'admin') throw httpErr(403, 'This link belongs to a different account. Please sign in with the account that bought it.');
    const c = await pool.query(
      `UPDATE download_links SET claimed_at=now()
       WHERE id=$1 AND claimed_at IS NULL AND completed_at IS NULL AND failed_at IS NULL AND expires_at>now() RETURNING id`, [id]);
    if (!c.rows.length) throw httpErr(410, 'This link has already been used or has expired. Open your Library to get a new one.');
    res.json({ url: '/api/download/stream?s=' + jwt.sign({ lid: id }, JWT_SECRET, { expiresIn: '90s' }) });
  }));

  // the actual file
  router.get('/download/stream', wrap(async (req, res) => {
    let p;
    try { p = jwt.verify(String(req.query.s || ''), JWT_SECRET); }
    catch { return res.status(401).send('This download has expired. Open your Library and request a new link.'); }
    const r = await pool.query(
      `SELECT l.*, i.file_path, pr.file_original_name FROM download_links l
       JOIN order_items i ON i.id=l.order_item_id LEFT JOIN products pr ON pr.id=i.product_id WHERE l.id=$1`, [p.lid]);
    const row = r.rows[0];
    if (!row || !row.claimed_at || row.completed_at) return res.status(410).send('This link has already been used.');
    const file = path.join(PRIVATE_DIR, path.basename(row.file_path));
    if (!fs.existsSync(file)) return res.status(404).send('File not found. Please contact support.');
    await pool.query('UPDATE download_links SET streamed_at=COALESCE(streamed_at, now()) WHERE id=$1', [row.id]);
    res.on('finish', () => pool.query('UPDATE download_links SET completed_at=now() WHERE id=$1', [row.id]).catch(() => {}));
    res.on('close', () => { if (!res.writableFinished) pool.query('UPDATE download_links SET failed_at=now() WHERE id=$1 AND completed_at IS NULL', [row.id]).catch(() => {}); });
    delete req.headers.range; // always send the whole file so "finished" really means finished
    res.download(file, row.file_original_name || path.basename(file));
  }));

  // admin: give a buyer a clean slate for one purchased item
  router.delete('/admin/orders/:orderId/items/:itemId/downloads', auth(), wrap(async (req, res) => {
    if (req.user.role !== 'admin') throw httpErr(403, 'Admins only');
    const err = await ready; if (err) throw err;
    await pool.query('DELETE FROM download_links WHERE order_item_id=$1', [req.params.itemId]);
    res.json({ ok: true });
  }));

  // called when an order is paid: every file in it gets its first link (valid for 2 days from payment)
  router.issueLinks = async function issueLinks(orderId) {
    const err = await ready; if (err) throw err;
    const items = await pool.query("SELECT i.id, o.user_id FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.order_id=$1 AND i.file_path IS NOT NULL AND i.file_path <> ''", [orderId]);
    for (const it of items.rows) {
      await pool.query(
        'INSERT INTO download_links (order_item_id, user_id, expires_at) SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM download_links WHERE order_item_id=$1)',
        [it.id, it.user_id, new Date(Date.now() + LINK_LIFETIME_MS)]);
    }
  };

  return router;
};
module.exports.computeState = computeState;
module.exports.makeToken = makeToken;
module.exports.parseToken = parseToken;
