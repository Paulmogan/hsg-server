require('dotenv').config();
const fs = require('fs');
const { Client } = require('pg');
async function ensureDb() {
  const u = new URL(process.env.DATABASE_URL); const db = u.pathname.slice(1); u.pathname = '/postgres';
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  try { await c.query('CREATE DATABASE "' + db + '"'); console.log('Created database ' + db); }
  catch (e) { if (e.code !== '42P04') throw e; }
  await c.end();
}
(async () => {
  await ensureDb();
  const pool = require('./db');
  await pool.query(fs.readFileSync('schema.sql', 'utf8'));
  const r = await pool.query("select count(*)::int n from information_schema.tables where table_schema='public' and table_name='users'");
  console.log(r.rows[0].n ? 'RESULT_OK' : 'RESULT_NOTABLES');
  await pool.end();
})().catch(e => { console.log('RESULT_ERR ' + (e.code || '') + ' ' + e.message); process.exit(0); });
