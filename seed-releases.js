// Seed script: inserts default upcoming releases if the table is empty.
// Safe to run repeatedly - it only inserts when there are zero rows.
require('dotenv').config();
const pool = require('./db');

const DEFAULT_RELEASES = [
  { title: 'Scania S Highway Legends Skin Pack', subtitle: 'Official skins for the Scania S', release_date: 'JUN 07', tag: 'NEW', link_url: '/search', sort_order: 3 },
  { title: 'Kenya Highlands Map', subtitle: 'New roads, towns and scenery', release_date: 'JUN 14', tag: 'COMING SOON', link_url: '/search', sort_order: 2 },
  { title: 'MAN TGX Rigs Mod', subtitle: 'Cabin, trailer and wheel variants', release_date: 'JUN 21', tag: 'OUT NOW', link_url: '/search', sort_order: 1 },
];

(async () => {
  try {
    const count = await pool.query('SELECT count(*)::int AS n FROM releases');
    if (count.rows[0].n > 0) {
      console.log('Releases already seeded (' + count.rows[0].n + ' rows). Skipping.');
      await pool.end();
      return;
    }
    for (const r of DEFAULT_RELEASES) {
      await pool.query(
        `INSERT INTO releases (title, subtitle, release_date, tag, link_url, sort_order, is_published)
         VALUES ($1,$2,$3,$4,$5,$6,true)`,
        [r.title, r.subtitle, r.release_date, r.tag, r.link_url, r.sort_order]
      );
    }
    console.log('Seeded ' + DEFAULT_RELEASES.length + ' releases.');
    await pool.end();
  } catch (e) {
    console.error('SEED_ERR ' + (e.code || '') + ' ' + e.message);
    await pool.end();
    process.exit(0);
  }
})();