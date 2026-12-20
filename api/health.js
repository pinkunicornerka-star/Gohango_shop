// GET /api/health — quick check after each deploy: are the settings in place and is the database reachable?
// Shows no secrets.
const { getPool } = require('./_lib/db');
const { send } = require('./_lib/http');

module.exports = async function handler(req, res) {
  const out = {
    ok: false,
    env: process.env.APP_ENV || process.env.VERCEL_ENV || 'development',
    commit: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || null,
    config: { SUPABASE_URL: !!process.env.SUPABASE_URL, SUPABASE_ANON_KEY: !!(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY), DATABASE_URL: !!process.env.DATABASE_URL }
  };
  try {
    const r = await getPool().query(`select (select count(*) from public.menus)::int as menus, exists(select 1 from public.app_config where id='settings') as settings`);
    out.db = r.rows[0];
    out.ok = Object.values(out.config).every(Boolean) && out.db.settings;
  } catch (e) {
    out.db = { error: 'cannot reach database' };
  }
  send(res, out.ok ? 200 : 503, out);
};
