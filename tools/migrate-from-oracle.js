// Jednokratni prenos podataka iz lokalne Oracle baze u PostgreSQL.
// Koristi iste promenljive kao ranije za Oracle (DB_USER, DB_PASSWORD, DB_CONNECT) i novu DATABASE_URL.
// Pokretanje (iz glavnog foldera projekta):
//   npm install
//   npm install --no-save oracledb
//   node tools/migrate-from-oracle.js
require('dotenv').config();
const oracledb = require('oracledb');
const { Pool } = require('pg');
oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;

const low = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]));

(async () => {
  const ora = await oracledb.getConnection({
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    connectString: process.env.DB_CONNECT || 'localhost:1521/XEPDB1'
  });
  const pg = new Pool({ connectionString: process.env.DATABASE_URL });

  async function copy(table, cols, fix = r => r) {
    const rows = (await ora.execute(`SELECT * FROM ${table}`)).rows.map(low).map(fix);
    for (const r of rows) {
      await pg.query(
        `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) ON CONFLICT DO NOTHING`,
        cols.map(c => r[c] ?? null));
    }
    console.log(`${table}: preneto ${rows.length} redova`);
  }

  // redosled je bitan (ekspanzije i mehanike zavise od igara); expansion_count računa okidač
  await copy('games', ['bgg_id', 'name', 'weight', 'min_players', 'max_players', 'best_players_bgg',
    'best_players_mine', 'my_rating', 'image_url', 'owner', 'created_at'], r => ({ ...r, owner: r.owner || 'MINE' }));
  await copy('expansions', ['bgg_id', 'game_id', 'name', 'weight', 'image_url', 'owner'], r => ({ ...r, owner: r.owner || 'MINE' }));
  await copy('game_mechanics', ['game_id', 'mechanic']);
  try {
    await copy('bgg_catalog', ['bgg_id', 'name', 'weight', 'min_players', 'max_players', 'best_players_bgg', 'image_url', 'mechanics', 'created_at']);
  } catch (e) { console.log('bgg_catalog preskočen:', e.message); }

  await ora.close();
  await pg.end();
  console.log('Gotovo.');
})().catch(e => { console.error('Greška:', e.message); process.exit(1); });
