// One shared Postgres pool per serverless instance.
// DATABASE_URL = Supabase "Transaction pooler" connection string (Project Settings → Database).
// It is a SECRET: it lives only in Vercel Environment Variables, never in the browser.
const { Pool } = require('pg');

let pool;
function getPool() {
  if (!process.env.DATABASE_URL) throw Object.assign(new Error('DATABASE_URL is not set'), { status: 500 });
  if (!pool) {
    const local = /@(localhost|127\.0\.0\.1)[:/]|host=\/tmp/.test(process.env.DATABASE_URL);
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 3,
      idleTimeoutMillis: 10000,
      ssl: local ? false : { rejectUnauthorized: false }
    });
  }
  return pool;
}
module.exports = { getPool };
