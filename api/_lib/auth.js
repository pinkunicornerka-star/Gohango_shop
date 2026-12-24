// Who is calling? Asks Supabase Auth to check the access token sent by the browser.
// Works with both legacy (HS256) and new (asymmetric) Supabase signing keys.
async function getUser(req) {
  const h = req.headers.authorization || req.headers.Authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '';
  if (!url || !key) throw Object.assign(new Error('SUPABASE_URL / SUPABASE_ANON_KEY is not set'), { status: 500 });
  const r = await fetch(url + '/auth/v1/user', { headers: { apikey: key, authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? u : null;
}
module.exports = { getUser };
