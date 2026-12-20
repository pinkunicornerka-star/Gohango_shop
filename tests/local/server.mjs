// LOCAL TEST SERVER ONLY — never deployed.
// Imitates the parts of Supabase the site uses (Auth + REST API) on top of a local Postgres,
// running every REST request as the caller's role with their JWT claims, exactly how
// Supabase does it — so Row Level Security is really exercised. Also serves public/ and api/.
//   DATABASE_URL=postgresql://postgres@/gh?host=/tmp&port=54329 node tests/local/server.mjs
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import pg from 'pg';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const PORT = +process.env.PORT || 5099;
const SECRET = 'local-test-jwt-secret';
const ANON = 'test-anon';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || `http://localhost:${PORT}`;
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || ANON;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });

/* ---------- JWT ---------- */
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(claims) { const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64(claims); return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`; }
function verify(t) {
  const [h, p, s] = String(t || '').split('.'); if (!s) return null;
  if (createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url') !== s) return null;
  const c = JSON.parse(Buffer.from(p, 'base64url').toString()); return c.exp * 1000 > Date.now() ? c : null;
}
const userJson = u => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email || '', is_anonymous: u.is_anonymous, app_metadata: {}, user_metadata: {}, created_at: u.created_at });
function session(u) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: sign({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email || '', is_anonymous: u.is_anonymous, exp }),
    token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r.' + u.id, user: userJson(u) };
}

/* ---------- helpers ---------- */
const send = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body === undefined ? '' : JSON.stringify(body)); };
const readBody = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString())); });
const ident = s => { if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw Object.assign(new Error('bad identifier ' + s), { status: 400 }); return '"' + s + '"'; };
function claimsOf(req) { const a = (req.headers.authorization || '').replace(/^Bearer /, ''); const c = a && a !== ANON ? verify(a) : null; return c || { role: 'anon' }; }
async function asCaller(claims, fn) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await c.query(`set local role ${claims.role === 'authenticated' ? 'authenticated' : 'anon'}`);
    const r = await fn(c); await c.query('commit'); return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
function pgError(res, e) {
  const status = e.status || (e.code === '42501' ? 403 : e.code === '23505' ? 409 : e.code === 'P0002' ? 404 : 400);
  send(res, status, { code: e.code, message: e.message, details: e.detail || null, hint: null });
}

/* ---------- /auth/v1 ---------- */
async function auth(req, res, url) {
  const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || '{}') : {};
  const p = url.pathname.replace('/auth/v1', '');
  if (p === '/signup') {
    const anonymous = !body.email;
    const r = await pool.query(`insert into auth.users (email, encrypted_password, is_anonymous) values ($1, case when $2::text is null then null else crypt($2, gen_salt('bf')) end, $3) returning *`,
      [body.email || null, body.password || null, anonymous]).catch(e => e);
    if (r instanceof Error) return send(res, 422, { code: 'user_already_exists', msg: 'User already registered', message: 'User already registered' });
    return send(res, 200, session(r.rows[0]));
  }
  if (p === '/token') {
    const gt = url.searchParams.get('grant_type');
    let u;
    if (gt === 'password') u = (await pool.query(`select * from auth.users where email = $1 and encrypted_password = crypt($2, encrypted_password)`, [body.email, body.password])).rows[0];
    if (gt === 'refresh_token') u = (await pool.query(`select * from auth.users where id = $1`, [String(body.refresh_token).slice(2)])).rows[0];
    if (!u) return send(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials', message: 'Invalid login credentials', code: 'invalid_credentials' });
    return send(res, 200, session(u));
  }
  if (p === '/user') {
    const c = claimsOf(req); if (!c.sub) return send(res, 401, { message: 'invalid JWT' });
    const u = (await pool.query(`select * from auth.users where id = $1`, [c.sub])).rows[0];
    return u ? send(res, 200, userJson(u)) : send(res, 404, { message: 'not found' });
  }
  if (p === '/logout') return send(res, 204);
  if (p === '/recover') return send(res, 200, {});
  send(res, 404, { message: 'not implemented in local stub' });
}

/* ---------- /rest/v1 (subset of PostgREST) ---------- */
const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
// compare numbers as numbers: cast param to the column's type instead of text
async function typedWhere(c, table, url, params) {
  const types = Object.fromEntries((await c.query(`select column_name, data_type from information_schema.columns where table_schema='public' and table_name=$1`, [table])).rows.map(r => [r.column_name, r.data_type]));
  const parts = [];
  for (const [k, v] of url.searchParams) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
    const m = v.match(/^(eq|neq|gt|gte|lt|lte|in|is)\.(.*)$/s); if (!m) continue;
    const t = types[k]; if (!t) throw Object.assign(new Error('unknown column ' + k), { status: 400 });
    const cast = t === 'bigint' ? 'bigint' : t === 'uuid' ? 'uuid' : t === 'boolean' ? 'boolean' : 'text';
    if (m[1] === 'in') { params.push(m[2].replace(/^\(|\)$/g, '').split(',').map(x => x.replace(/^"|"$/g, ''))); parts.push(`${ident(k)} = any($${params.length}::${cast}[])`); }
    else if (m[1] === 'is') parts.push(`${ident(k)} is ${m[2] === 'null' ? 'null' : m[2]}`);
    else { params.push(m[2]); parts.push(`${ident(k)} ${OPS[m[1]]} $${params.length}::${cast}`); }
  }
  return parts.length ? ' where ' + parts.join(' and ') : '';
}
async function rest(req, res, url) {
  const claims = claimsOf(req);
  const p = url.pathname.replace('/rest/v1/', '');
  const raw = await readBody(req);
  const body = raw ? JSON.parse(raw) : null;
  const prefer = req.headers.prefer || '';
  try {
    if (p.startsWith('rpc/')) {
      const fn = ident(p.slice(4));
      const args = body || {};
      const out = await asCaller(claims, async c => {
        const info = (await c.query(`select proretset, prorettype::regtype::text as rt from pg_proc where proname = $1 and pronamespace = 'public'::regnamespace`, [p.slice(4)])).rows[0];
        if (!info) throw Object.assign(new Error('function not found'), { status: 404 });
        const keys = Object.keys(args), vals = keys.map(k => (args[k] !== null && typeof args[k] === 'object') ? JSON.stringify(args[k]) : args[k]);
        const call = `public.${fn}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')})`;
        if (info.proretset) return (await c.query(`select * from ${call}`, vals)).rows;
        const r = (await c.query(`select ${call} as r`, vals)).rows[0].r;
        return info.rt === 'void' ? undefined : r;
      });
      return out === undefined ? send(res, 204) : send(res, 200, out);
    }
    const table = p; ident(table);
    const out = await asCaller(claims, async c => {
      const params = [];
      if (req.method === 'GET') {
        let sql = `select * from public.${ident(table)}` + await typedWhere(c, table, url, params);
        const order = url.searchParams.get('order');
        if (order) sql += ' order by ' + order.split(',').map(o => { const [col, dir] = o.split('.'); return ident(col) + (dir === 'desc' ? ' desc' : ' asc'); }).join(', ');
        if (url.searchParams.get('limit')) sql += ` limit ${+url.searchParams.get('limit')}`;
        if (url.searchParams.get('offset')) sql += ` offset ${+url.searchParams.get('offset')}`;
        return { status: 200, rows: (await c.query(sql, params)).rows };
      }
      if (req.method === 'POST') {
        const rows = Array.isArray(body) ? body : [body];
        const cols = Object.keys(rows[0]);
        const vals = [], tuples = rows.map(r => '(' + cols.map(k => { vals.push(r[k] !== null && typeof r[k] === 'object' ? JSON.stringify(r[k]) : r[k]); return '$' + vals.length; }).join(',') + ')');
        let sql = `insert into public.${ident(table)} (${cols.map(ident).join(',')}) values ${tuples.join(',')}`;
        const oc = url.searchParams.get('on_conflict');
        if (/resolution=ignore-duplicates/.test(prefer)) sql += ` on conflict (${ident(oc || 'id')}) do nothing`;
        else if (/resolution=merge-duplicates/.test(prefer)) sql += ` on conflict (${ident(oc || 'id')}) do update set ` + cols.filter(k => k !== (oc || 'id')).map(k => `${ident(k)} = excluded.${ident(k)}`).join(', ');
        sql += ' returning *';
        const r = await c.query(sql, vals);
        return { status: 201, rows: r.rows };
      }
      if (req.method === 'PATCH') {
        const cols = Object.keys(body);
        const sets = cols.map(k => { params.push(body[k] !== null && typeof body[k] === 'object' ? JSON.stringify(body[k]) : body[k]); return `${ident(k)} = $${params.length}`; });
        const r = await c.query(`update public.${ident(table)} set ${sets.join(', ')}` + await typedWhere(c, table, url, params) + ' returning *', params);
        return { status: 200, rows: r.rows };
      }
      if (req.method === 'DELETE') {
        const r = await c.query(`delete from public.${ident(table)}` + await typedWhere(c, table, url, params) + ' returning *', params);
        return { status: 200, rows: r.rows };
      }
      throw Object.assign(new Error('method'), { status: 405 });
    });
    if (req.method !== 'GET' && !/return=representation/.test(prefer)) return send(res, req.method === 'POST' ? 201 : 204);
    send(res, out.status, out.rows);
  } catch (e) { pgError(res, e); }
}

/* ---------- /storage/v1 (menu photos; files kept in tests/local/out/storage) ---------- */
const STORE = path.join(ROOT, 'tests/local/out/storage');
const readRaw = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
async function storage(req, res, url) {
  const { mkdir, writeFile, unlink } = await import('node:fs/promises');
  const m = url.pathname.match(/^\/storage\/v1\/object\/(public\/)?([a-z-]+)(?:\/(.*))?$/);
  if (!m) return send(res, 404, { message: 'not found' });
  const [, pub, bucket, key] = m;
  if (req.method === 'GET' && pub) return serveFile(res, path.join(STORE, bucket, decodeURIComponent(key || '')));
  const staff = await asCaller(claimsOf(req), c => c.query('select public.is_staff() as s')).then(r => r.rows[0].s).catch(() => false);
  if (!staff) return send(res, 403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
  if (req.method === 'POST' || req.method === 'PUT') {
    let body = await readRaw(req);
    const ct = req.headers['content-type'] || '';
    if (ct.startsWith('multipart/form-data')) {              // pull the file part out of the form
      const b = Buffer.from('--' + ct.split('boundary=')[1]);
      const parts = []; let i = body.indexOf(b);
      while (i >= 0) { const j = body.indexOf(b, i + b.length); if (j < 0) break; parts.push(body.subarray(i + b.length, j)); i = j; }
      const filePart = parts.find(p => /content-type:\s*image\//i.test(p.subarray(0, 300).toString())) || parts[parts.length - 1];
      const h = filePart.indexOf('\r\n\r\n'); body = filePart.subarray(h + 4, filePart.length - 2);
    }
    const file = path.join(STORE, bucket, decodeURIComponent(key));
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, body);
    return send(res, 200, { Key: bucket + '/' + key, Id: randomUUID() });
  }
  if (req.method === 'DELETE') {
    const { prefixes = [] } = JSON.parse((await readRaw(req)).toString() || '{}');
    for (const p of prefixes) await unlink(path.join(STORE, bucket, p)).catch(() => {});
    return send(res, 200, prefixes.map(name => ({ name })));
  }
  send(res, 405, {});
}
async function serveFile(res, file) {
  try { const b = await readFile(file); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(b); }
  catch { send(res, 404, { error: 'not found' }); }
}

/* ---------- static + api ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png' };
async function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html'; else if (!path.extname(p)) p += '.html';
  const file = path.join(ROOT, 'public', path.normalize(p));
  if (!file.startsWith(path.join(ROOT, 'public'))) return send(res, 403, {});
  try { const b = await readFile(file); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }); res.end(b); }
  catch { send(res, 404, { error: 'not found' }); }
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return send(res, 204);
  try {
    if (url.pathname.startsWith('/auth/v1')) return await auth(req, res, url);
    if (url.pathname.startsWith('/rest/v1/')) return await rest(req, res, url);
    if (url.pathname.startsWith('/storage/v1/')) return await storage(req, res, url);
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5).replace(/[^a-z-]/g, '');
      return await require(path.join(ROOT, 'api', name + '.js'))(req, res);
    }
    return await serveStatic(req, res, url);
  } catch (e) { console.error(e); send(res, 500, { error: String(e.message) }); }
});
server.on('upgrade', (req, socket) => socket.destroy());   // no realtime locally → app falls back to polling
server.listen(PORT, () => console.log('local stack on http://localhost:' + PORT));
