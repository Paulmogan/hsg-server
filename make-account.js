require('dotenv').config();
const bcrypt = require('bcryptjs');
const pool = require('./db');
const { ACC_NAME: name, ACC_EMAIL: email, ACC_PASS: pass, ACC_ROLE: role } = process.env;
const ok = ['customer', 'seller_gear', 'seller_skins', 'seller_maps', 'seller_trucks', 'admin'];
(async () => {
  if (!name || !email || !pass || !ok.includes(role)) { console.log('RESULT_ERR missing details'); process.exit(0); }
  const hash = await bcrypt.hash(pass, 10);
  const r = await pool.query(
    'INSERT INTO users (name, email, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash, role = EXCLUDED.role RETURNING id, role',
    [name, email.trim(), hash, role]);
  console.log('RESULT_OK ' + r.rows[0].role);
  await pool.end();
})().catch(e => { console.log('RESULT_ERR ' + e.message); process.exit(0); });
