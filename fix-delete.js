require('dotenv').config();
const pool = require('./db');
(async () => {
  await pool.query('ALTER TABLE order_items ALTER COLUMN product_id DROP NOT NULL');
  const r = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid='order_items'::regclass AND contype='f' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid='order_items'::regclass AND attname='product_id')]`);
  for (const x of r.rows) await pool.query('ALTER TABLE order_items DROP CONSTRAINT "' + x.conname + '"');
  await pool.query('ALTER TABLE order_items ADD CONSTRAINT order_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL');
  console.log('RESULT_OK');
  await pool.end();
})().catch(e => { console.log('RESULT_ERR ' + e.message); process.exit(0); });
