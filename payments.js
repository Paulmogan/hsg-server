// Finds out whether M-Pesa payments went through, even when the buyer has closed the page.
// Safaricom is always asked directly: we never trust the browser or a callback body to say "paid".
module.exports = function payments({ pool, mpesa, onPaid }) {
  const lastQuery = new Map();

  async function settleOrder(order) {
    if (order.status !== 'pending' || !order.checkout_request_id) return order;
    const ageMs = Date.now() - new Date(order.created_at).getTime();
    const last = lastQuery.get(order.id) || 0;
    if (Date.now() - last < 3000) return order; // don't hammer Daraja
    lastQuery.set(order.id, Date.now());
    let result;
    try { result = await mpesa.stkQuery(order.checkout_request_id); }
    catch (e) { console.error('STK query error:', e.message); result = { state: 'pending' }; }
    if (result.state === 'pending' && ageMs > 10 * 60 * 1000) result = { state: 'failed', reason: 'Payment timed out' };
    if (result.state === 'paid') {
      const r = await pool.query("UPDATE orders SET status='paid' WHERE id=$1 AND status='pending' RETURNING *", [order.id]);
      if (r.rows[0] && onPaid) { try { await onPaid(order.id); } catch (e) { console.error('Could not prepare download links:', e.message); } }
      return r.rows[0] || order;
    }
    if (result.state === 'failed') {
      const r = await pool.query("UPDATE orders SET status='failed', status_note=$2 WHERE id=$1 AND status='pending' RETURNING *", [order.id, result.reason]);
      return r.rows[0] || order;
    }
    return order;
  }

  // safety net: keep checking pending payments in the background
  let busy = false;
  async function reconcilePending() {
    if (busy) return 0;
    busy = true; let n = 0;
    try {
      const r = await pool.query("SELECT * FROM orders WHERE status='pending' AND checkout_request_id IS NOT NULL AND created_at > now() - interval '30 minutes' ORDER BY id LIMIT 25");
      for (const o of r.rows) { await settleOrder(o); n++; await new Promise(res => setTimeout(res, 300)); }
    } catch (e) { console.error('Payment re-check error:', e.message); }
    finally { busy = false; }
    return n;
  }
  function startReconciler(everyMs = 10000) { return setInterval(reconcilePending, everyMs); }

  return { settleOrder, reconcilePending, startReconciler, forget: id => lastQuery.delete(id) };
};
