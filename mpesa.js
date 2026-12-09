// M-Pesa (Safaricom Daraja) STK Push helper
const BASE = (process.env.MPESA_ENV || 'sandbox') === 'production'
  ? 'https://api.safaricom.co.ke'
  : 'https://sandbox.safaricom.co.ke';

const cfg = () => ({
  key: process.env.MPESA_CONSUMER_KEY,
  secret: process.env.MPESA_CONSUMER_SECRET,
  shortcode: process.env.MPESA_SHORTCODE,
  passkey: process.env.MPESA_PASSKEY,
  callback: process.env.MPESA_CALLBACK_URL,
  type: process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline', // use CustomerBuyGoodsOnline for a Till
  partyB: process.env.MPESA_PARTY_B || process.env.MPESA_SHORTCODE
});

// PAYMENTS_MODE=free  -> orders are marked paid instantly (testing only!)
const freeMode = () => (process.env.PAYMENTS_MODE || 'mpesa').toLowerCase() === 'free';

function assertConfigured() {
  const c = cfg();
  const missing = ['key', 'secret', 'shortcode', 'passkey', 'callback'].filter(k => !c[k]);
  if (missing.length) {
    const e = new Error('M-Pesa is not set up yet on the server (missing MPESA_* values in .env).');
    e.status = 500; throw e;
  }
  return c;
}

// Accepts 07XXXXXXXX, 01XXXXXXXX, 7XXXXXXXX, +2547XXXXXXXX, 2547XXXXXXXX -> 2547XXXXXXXX
function normalizePhone(input) {
  const d = String(input || '').replace(/\D/g, '');
  let n = null;
  if (d.length === 10 && d.startsWith('0')) n = '254' + d.slice(1);
  else if (d.length === 12 && d.startsWith('254')) n = d;
  else if (d.length === 9 && /^[71]/.test(d)) n = '254' + d;
  return n && /^254[71]\d{8}$/.test(n) ? n : null;
}

let tokenCache = { value: null, expires: 0 };
async function getToken() {
  if (tokenCache.value && Date.now() < tokenCache.expires) return tokenCache.value;
  const c = assertConfigured();
  const basic = Buffer.from(`${c.key}:${c.secret}`).toString('base64');
  const r = await fetch(`${BASE}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${basic}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) { const e = new Error('Could not reach M-Pesa. Check the consumer key/secret in .env.'); e.status = 502; throw e; }
  tokenCache = { value: j.access_token, expires: Date.now() + (Number(j.expires_in || 3599) - 60) * 1000 };
  return tokenCache.value;
}

// Daraja timestamp: YYYYMMDDHHmmss (Nairobi time, UTC+3)
function timestamp() {
  const d = new Date(Date.now() + 3 * 3600 * 1000);
  return d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}
const password = (c, ts) => Buffer.from(c.shortcode + c.passkey + ts).toString('base64');

async function stkPush({ phone, amount, orderId }) {
  const c = assertConfigured();
  const token = await getToken();
  const ts = timestamp();
  const r = await fetch(`${BASE}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: c.shortcode,
      Password: password(c, ts),
      Timestamp: ts,
      TransactionType: c.type,
      Amount: Math.round(amount),
      PartyA: phone,
      PartyB: c.partyB,
      PhoneNumber: phone,
      CallBackURL: c.callback,
      AccountReference: `HGC${orderId}`,
      TransactionDesc: 'Hamza Gaming'
    })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || String(j.ResponseCode) !== '0') {
    console.error('STK push failed:', j);
    const e = new Error(j.CustomerMessage || j.errorMessage || 'M-Pesa could not start the payment. Please try again.');
    e.status = 502; throw e;
  }
  return { checkoutRequestId: j.CheckoutRequestID, merchantRequestId: j.MerchantRequestID };
}

// Ask Safaricom directly what happened. Returns 'paid' | 'failed' | 'pending' (+ reason)
async function stkQuery(checkoutRequestId) {
  const c = assertConfigured();
  const token = await getToken();
  const ts = timestamp();
  const r = await fetch(`${BASE}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ BusinessShortCode: c.shortcode, Password: password(c, ts), Timestamp: ts, CheckoutRequestID: checkoutRequestId })
  });
  const j = await r.json().catch(() => ({}));
  // While the customer is still looking at the prompt, Daraja answers with an error: that just means "not yet"
  if (j.ResultCode === undefined) return { state: 'pending' };
  if (String(j.ResultCode) === '0') return { state: 'paid' };
  return { state: 'failed', reason: j.ResultDesc || 'Payment was not completed' };
}

module.exports = { freeMode, normalizePhone, stkPush, stkQuery };
