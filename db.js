'use strict';
// PostgreSQL access layer: a small async wrapper around node-postgres plus a migration runner.
// SQL in this project is written with `?` placeholders; they are converted to $1, $2, ... here.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool, types } = require('pg');

// BIGINT / NUMERIC come back as strings by default. Ids and millisecond timestamps are far below 2^53.
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error('DATABASE_URL is not set. Example: postgres://user:password@host:5432/dbname (see README, section "Configuration").');
}

function sslOption() {
  const m = String(process.env.DATABASE_SSL || '').toLowerCase();
  if (m === 'require' || m === 'true' || m === '1') return true;              // encrypted and the certificate is verified
  if (m === 'no-verify') return { rejectUnauthorized: false };                 // encrypted, certificate not verified (last resort)
  return undefined;                                                            // follow the sslmode in DATABASE_URL
}

const pool = new Pool({
  connectionString: url,
  ssl: sslOption(),
  max: Number(process.env.DB_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 20000,   // a sleeping serverless database may need a few seconds to wake up
  keepAlive: true
});
// Managed databases close idle connections. Without this handler such an event would crash the process.
pool.on('error', (e) => console.error('[db] idle connection error:', e.message));

const cache = new Map();
function toPg(sql) {
  let c = cache.get(sql);
  if (c) return c;
  let out = '', n = 0, inStr = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") { inStr = !inStr; out += ch; }
    else if (ch === '?' && !inStr) out += '$' + (++n);
    else out += ch;
  }
  if (cache.size > 500) cache.clear();
  cache.set(sql, out);
  return out;
}

function executor(target) {
  const query = (sql, params) => target.query(toPg(sql), params || []);
  return {
    query,
    get: async (sql, params) => (await query(sql, params)).rows[0],
    all: async (sql, params) => (await query(sql, params)).rows,
    run: async (sql, params) => { const r = await query(sql, params); return { changes: r.rowCount, rows: r.rows }; }
  };
}

const db = executor(pool);
db.tx = async (fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(executor(client));
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
};
db.ping = async () => { await pool.query('SELECT 1'); return true; };

const LOCK_ID = 727274;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Applies migrations/NNN_name.sql in order, each in its own transaction.
// An advisory lock makes sure two instances starting at the same time do not migrate concurrently.
async function migrate(opts = {}) {
  const dir = opts.dir || path.join(__dirname, 'migrations');
  const log = opts.log || console.log;
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at BIGINT NOT NULL)');
    const applied = new Map((await client.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]));
    const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
    let count = 0;
    for (const f of files) {
      const sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');
      const sum = sha(sql);
      if (applied.has(f)) {
        if (applied.get(f) !== sum) throw new Error('Migration ' + f + ' was edited after it was applied. Never edit an applied migration: add a new one.');
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name, checksum, applied_at) VALUES ($1, $2, $3)', [f, sum, Date.now()]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw new Error('Migration ' + f + ' failed: ' + e.message);
      }
      count++; log('[db] applied migration ' + f);
    }
    return { applied: count, total: files.length };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
  }
}

module.exports = { db, pool, migrate, close: () => pool.end() };
