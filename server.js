// Server koji povezuje stranicu sa PostgreSQL bazom (npr. besplatni Neon).
// Pokretanje: postavi DATABASE_URL (i BGG_TOKEN, APP_USER, APP_PASSWORD), pa "npm install" i "npm start".
require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const { Pool, types } = require('pg');

types.setTypeParser(1700, v => (v === null ? null : parseFloat(v))); // NUMERIC -> običan broj

if (!process.env.DATABASE_URL) {
  console.error('Nedostaje DATABASE_URL (adresa PostgreSQL baze).');
  process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 4,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000
});
pool.on('error', e => console.error('Greška u vezi sa bazom:', e.message));

const app = express();

// Zaštita lozinkom (obavezna kad je aplikacija online): postavi APP_USER i APP_PASSWORD
const same = (a, b) => {
  const h = x => crypto.createHash('sha256').update(String(x)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};
if (process.env.APP_PASSWORD) {
  app.use((req, res, next) => {
    const h = req.headers.authorization || '';
    if (h.startsWith('Basic ')) {
      const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
      if (same(u, process.env.APP_USER || 'zuti') && same(p.join(':'), process.env.APP_PASSWORD)) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="Zbirka igara"').status(401).send('Potrebna je prijava.');
  });
} else if (process.env.NODE_ENV === 'production') {
  console.error('APP_PASSWORD nije postavljen. Bez njega bi svako mogao da menja tvoju bazu.');
  process.exit(1);
}

app.use(express.json());
app.use(express.static('public'));

const OWNERS = ['MINE', 'VUKSA', 'COLAK'];
const owner = v => (OWNERS.includes(v) ? v : 'MINE');
const n = v => (v === '' || v === undefined ? null : v);
const q = (sql, params) => pool.query(sql, params);
const wrap = f => (req, res) => f(req, res).catch(e => { console.error(e); res.status(500).json({ error: e.message }); });
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Povlači podatke igre/ekspanzije sa BGG-a (XML API). Od 2025. BGG traži token: postavi BGG_TOKEN.
const dec = s => s.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&#10;/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (m, c) => String.fromCharCode(c)).replace(/&amp;/g, '&');
app.get('/api/bgg/:id', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const headers = process.env.BGG_TOKEN ? { Authorization: 'Bearer ' + process.env.BGG_TOKEN } : {};
  const r = await fetch(`https://boardgamegeek.com/xmlapi2/thing?id=${id}&stats=1`, { headers });
  if (r.status === 401 || r.status === 403) return res.status(502).json({ error: 'BGG je odbio zahtev (potreban je BGG_TOKEN).' });
  if (r.status === 202) return res.status(502).json({ error: 'BGG još priprema podatke, pokušaj ponovo za koji trenutak.' });
  if (!r.ok) return res.status(502).json({ error: 'BGG je vratio grešku ' + r.status + '.' });
  const x = await r.text();
  const item = /<item type="(\w+)"/.exec(x);
  const name = /<name type="primary"[^>]*value="([^"]*)"/.exec(x);
  if (!item || !name) return res.status(404).json({ error: 'Na BGG-u nema stavke sa tim ID-jem.' });
  const num = re => { const m = re.exec(x); return m ? parseFloat(m[1]) : null; };
  const w = num(/<averageweight value="([\d.]+)"/);
  let best = null, max = 0;
  for (const m of x.matchAll(/<results numplayers="([^"]+)">([\s\S]*?)<\/results>/g)) {
    const v = /<result value="Best" numvotes="(\d+)"/.exec(m[2]);
    if (v && +v[1] > max) { max = +v[1]; best = m[1]; }
  }
  const img = /<image>\s*([^<\s]+)\s*<\/image>/.exec(x);
  res.json({
    type: item[1] === 'boardgameexpansion' ? 'expansion' : 'game',
    bgg_id: id, name: dec(name[1]),
    weight: w ? Math.round(w * 100) / 100 : null,
    min_players: num(/<minplayers value="(\d+)"/), max_players: num(/<maxplayers value="(\d+)"/),
    best_players_bgg: best, image_url: img ? img[1] : null,
    mechanics: [...x.matchAll(/<link type="boardgamemechanic" id="\d+" value="([^"]*)"/g)].map(m => dec(m[1])),
    parents: [...x.matchAll(/<link type="boardgameexpansion" id="(\d+)"[^>]*inbound="true"/g)].map(m => +m[1])
  });
}));

app.get('/api/games', wrap(async (req, res) => res.json((await q('SELECT * FROM games ORDER BY name')).rows)));
app.get('/api/expansions', wrap(async (req, res) => res.json((await q('SELECT * FROM expansions ORDER BY name')).rows)));
app.get('/api/mechanics', wrap(async (req, res) => res.json((await q('SELECT game_id, mechanic FROM game_mechanics')).rows)));
app.get('/api/catalog', wrap(async (req, res) => res.json((await q('SELECT * FROM bgg_catalog ORDER BY name')).rows)));

app.put('/api/games/:id', wrap(async (req, res) => {
  const b = req.body, id = parseInt(req.params.id, 10), own = owner(b.owner);
  const mech = [...new Set((b.mechanics || []).map(x => String(x).trim().slice(0, 100)).filter(Boolean))];
  await tx(async c => {
    await c.query(`
      INSERT INTO games (bgg_id, name, weight, min_players, max_players, best_players_bgg,
                         best_players_mine, my_rating, image_url, owner)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (bgg_id) DO UPDATE SET
        name = EXCLUDED.name, weight = EXCLUDED.weight, min_players = EXCLUDED.min_players,
        max_players = EXCLUDED.max_players, best_players_bgg = EXCLUDED.best_players_bgg,
        best_players_mine = EXCLUDED.best_players_mine, my_rating = EXCLUDED.my_rating,
        image_url = EXCLUDED.image_url, owner = EXCLUDED.owner`,
      [id, b.name, n(b.weight), n(b.min_players), n(b.max_players), n(b.best_players_bgg),
       n(b.best_players_mine), n(b.my_rating), n(b.image_url), own]);
    // ekspanzije uvek pripadaju kolekciji vlasnika osnovne igre
    await c.query('UPDATE expansions SET owner = $1 WHERE game_id = $2', [own, id]);
    await c.query('DELETE FROM game_mechanics WHERE game_id = $1', [id]);
    if (mech.length) {
      await c.query('INSERT INTO game_mechanics (game_id, mechanic) SELECT $1::int, unnest($2::text[])', [id, mech]);
    }
  });
  res.json({ ok: true });
}));

app.delete('/api/games/:id', wrap(async (req, res) => {
  await q('DELETE FROM games WHERE bgg_id = $1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

app.put('/api/expansions/:id', wrap(async (req, res) => {
  const b = req.body;
  await q(`
    INSERT INTO expansions (bgg_id, game_id, name, weight, image_url, owner)
    VALUES ($1, $2, $3, $4, $5, (SELECT owner FROM games WHERE bgg_id = $2))
    ON CONFLICT (bgg_id) DO UPDATE SET
      game_id = EXCLUDED.game_id, name = EXCLUDED.name, weight = EXCLUDED.weight,
      image_url = EXCLUDED.image_url, owner = EXCLUDED.owner`,
    [parseInt(req.params.id, 10), parseInt(b.game_id, 10), b.name, n(b.weight), n(b.image_url)]);
  res.json({ ok: true });
}));

app.delete('/api/expansions/:id', wrap(async (req, res) => {
  await q('DELETE FROM expansions WHERE bgg_id = $1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

app.put('/api/catalog/:id', wrap(async (req, res) => {
  const b = req.body;
  const mechanics = [...new Set((b.mechanics || []).map(x => String(x).trim().replace(/\|/g, '/')).filter(Boolean))].join('|').slice(0, 2000);
  await q(`
    INSERT INTO bgg_catalog (bgg_id, name, weight, min_players, max_players, best_players_bgg, image_url, mechanics)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (bgg_id) DO UPDATE SET
      name = EXCLUDED.name, weight = EXCLUDED.weight, min_players = EXCLUDED.min_players,
      max_players = EXCLUDED.max_players, best_players_bgg = EXCLUDED.best_players_bgg,
      image_url = EXCLUDED.image_url, mechanics = EXCLUDED.mechanics`,
    [parseInt(req.params.id, 10), b.name, n(b.weight), n(b.min_players), n(b.max_players),
     n(b.best_players_bgg), n(b.image_url), n(mechanics)]);
  res.json({ ok: true });
}));

app.delete('/api/catalog/:id', wrap(async (req, res) => {
  await q('DELETE FROM bgg_catalog WHERE bgg_id = $1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
}));

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server je pokrenut na portu ${PORT}`);
  console.log(`Lokalni link: http://localhost:${PORT}`);
});
q('SELECT 1').then(() => console.log('Baza: veza radi.')).catch(e => console.error('Baza nije dostupna:', e.message));
