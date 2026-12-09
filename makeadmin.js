require('dotenv').config();
const pool = require('./db');

const email = process.argv[2];
if (!email) { console.log('Usage: npm run make-admin -- email@example.com'); process.exit(1); }

(async () => {
  const r = await pool.query("UPDATE users SET role='admin' WHERE email=$1 RETURNING id, name, email", [email]);
  if (!r.rows.length) console.log('No user found with that email.');
  else console.log('Now admin:', r.rows[0]);
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
