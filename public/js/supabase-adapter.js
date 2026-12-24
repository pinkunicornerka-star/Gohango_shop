/* GOHANGO ↔ Supabase
   app.js talks to data through a small document-style API:
     db.doc('menus/M01').get() / .set() / .update() / .delete() / .onSnapshot()
     db.collection('queue').where('status','in',[...]).orderBy('at').limit(50).get() / .add() / .onSnapshot()
   This file turns those calls into Supabase table queries. Path → table:
     config/*, meta/*            → app_config
     ingredients|menus|fillings|sizes|spices|expenses → same-name tables
     queue/*                     → orders
     movements/*                 → stock_movements
     customers/{uid}/orders/{id} → order_private   (name, phone, address)
     customers/{uid}/slips/{id}  → order_slips
     customers/{uid}/chats/{id}/msgs → chat_messages
   Security is enforced by Postgres Row Level Security, not by this file. */
(function () {
  'use strict';
  var ENV = window.GH_ENV || {};
  var MODE = window.GOHANGO_MODE === 'back' ? 'back' : 'shop';

  function setupMessage(msg) {
    document.addEventListener('DOMContentLoaded', function () { var s = document.getElementById('status'); if (s) s.textContent = msg; });
    window.claude = { use: async function () { return null; } };
  }
  if (!window.supabase || !ENV.SUPABASE_URL || !ENV.SUPABASE_ANON_KEY) {
    setupMessage('ระบบยังไม่ได้ตั้งค่าการเชื่อมต่อฐานข้อมูล (SUPABASE_URL / SUPABASE_ANON_KEY)');
    return;
  }

  var sb = window.supabase.createClient(ENV.SUPABASE_URL, ENV.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'gohango-' + MODE }
  });

  /* ---------------------------------------------------------------- session */
  var me = null, role = 'customer', isStaff = false, resolveReady, needLogin = false;
  var ready = new Promise(function (r) { resolveReady = r; });

  async function loadRole(u) {
    var res = await sb.from('profiles').select('role,email').eq('id', u.id).maybeSingle();
    role = (res.data && res.data.role) || (u.is_anonymous ? 'customer' : 'pending');
    isStaff = role === 'staff' || role === 'admin';
  }
  (async function start() {
    var s = (await sb.auth.getSession()).data.session;
    if (MODE === 'shop') {
      if (!s) {
        var a = await sb.auth.signInAnonymously();
        if (a.error) { console.error(a.error); setupMessage('เชื่อมต่อระบบไม่ได้ (' + a.error.message + ')'); resolveReady(null); return; }
        s = a.data.session;
      }
      me = s.user; role = 'customer'; isStaff = false; resolveReady(me);
      return;
    }
    // back office
    if (!s || s.user.is_anonymous) {
      if (s) await sb.auth.signOut();
      needLogin = true;
      if (window.GH_showLogin) window.GH_showLogin();
      return; // page reloads after sign-in
    }
    me = s.user;
    try { await loadRole(me); } catch (e) { role = 'pending'; isStaff = false; }
    if (window.GH_afterLogin) window.GH_afterLogin(me, isStaff, role);
    resolveReady(me);
  })();
  sb.auth.onAuthStateChange(function (ev) {
    if (MODE === 'back' && ev === 'SIGNED_IN' && needLogin) { needLogin = false; location.reload(); }
    if (ev === 'SIGNED_OUT' && me) location.reload();
  });

  /* ---------------------------------------------------------------- paths */
  var SIMPLE = { config: 'app_config', meta: 'app_config', ingredients: 'ingredients', menus: 'menus', fillings: 'fillings',
    sizes: 'sizes', spices: 'spices', expenses: 'expenses', queue: 'orders', movements: 'stock_movements' };
  // fields that are real columns (filter/sort on the server); others are filtered in the browser
  var COLS = { orders: { status: 'status', created_at: 'created_at', uid: 'uid' }, stock_movements: { created_at: 'created_at', type: 'type' },
    chat_messages: { at: 'at' }, expenses: { date: 'date' } };
  var PATCHABLE = { app_config: 1, ingredients: 1, menus: 1, fillings: 1, sizes: 1, spices: 1, orders: 1, stock_movements: 1, expenses: 1 };

  function parse(path) {
    var p = String(path).split('/').filter(Boolean);
    if (p[0] === 'customers') {
      var uid = p[1];
      if (p[2] === 'orders') return { table: 'order_private', key: 'order_id', id: p[3], scope: { uid: uid }, extra: { uid: uid } };
      if (p[2] === 'slips') return { table: 'order_slips', key: 'order_id', id: p[3], scope: { uid: uid }, extra: { uid: uid } };
      if (p[2] === 'chats') return { table: 'chat_messages', key: 'id', id: p[5], scope: { order_id: p[3] }, extra: { order_id: p[3], uid: uid } };
    }
    if (p[0] === 'order_private') return { table: 'order_private', key: 'order_id', id: p[1], scope: {}, extra: {} }; // staff: all customers' details (RLS)
    var t = SIMPLE[p[0]];
    if (!t) throw new Error('unknown path ' + path);
    return { table: t, key: 'id', id: p[1], scope: {}, extra: {} };
  }
  function fail(e) { var x = new Error((e && e.message) || String(e)); x.code = (e && (e.code || e.status)) || 'error'; return x; }
  var clean = function (d) { return JSON.parse(JSON.stringify(d === undefined ? {} : d)); };
  var docSnap = function (id, row) { return { id: id, exists: !!row, data: function () { return row ? row.data : undefined; }, metadata: { fromCache: false } }; };
  function newId(table) {
    var r = Math.random().toString(36).slice(2, 7), t = Date.now().toString(36);
    if (table === 'stock_movements') return 'MV-' + t + '-' + r;
    if (table === 'expenses') return 'EX-' + t + '-' + r;
    return (crypto.randomUUID && crypto.randomUUID()) || (t + '-' + r);
  }

  /* ---------------------------------------------------------------- live updates */
  var kicks = {};            // table -> Set(fn) to re-run listeners
  var channels = {}, live = {};
  function touched(table) { (kicks[table] || new Set()).forEach(function (k) { k(); }); }
  function channelFor(table) {
    if (channels[table]) return;
    channels[table] = sb.channel('gh-' + table)
      .on('postgres_changes', { event: '*', schema: 'public', table: table }, function () { touched(table); })
      .subscribe(function (status) { live[table] = status === 'SUBSCRIBED'; });
  }
  var POLL = +ENV.POLL_MS || 0;
  function watch(table, fetcher, cb, onErr) {
    var alive = true, timer = null, busy = false, again = false;
    var run = async function () {
      if (!alive) return; if (busy) { again = true; return; } busy = true;
      try { var r = await fetcher(); if (alive) cb(r); } catch (e) { if (onErr) onErr(fail(e)); }
      busy = false; if (again) { again = false; run(); }
    };
    var kick = function () { clearTimeout(timer); timer = setTimeout(run, 200); };
    (kicks[table] = kicks[table] || new Set()).add(kick);
    channelFor(table);
    // safety net: realtime can't see other customers' orders (RLS), and phones sleep
    var iv = setInterval(function () {
      var publicQueue = table === 'orders' && !isStaff;
      if (POLL || publicQueue || !live[table]) run();
    }, POLL || (table === 'orders' && !isStaff ? 15000 : live[table] ? 120000 : 20000));
    run();
    return function () { alive = false; clearInterval(iv); clearTimeout(timer); kicks[table].delete(kick); };
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) Object.keys(kicks).forEach(touched); });

  /* ---------------------------------------------------------------- reads */
  var OPS = { '==': 'eq', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte', 'in': 'in' };
  function localTest(op, a, b) {
    switch (op) { case '==': return a === b; case '>': return a > b; case '>=': return a >= b; case '<': return a < b; case '<=': return a <= b; case 'in': return b.indexOf(a) >= 0; }
    return true;
  }
  async function fetchRows(r, spec) {
    var cols = COLS[r.table] || {}, local = [];
    var build = function (from, to) {
      var q = sb.from(r.table).select('*');
      Object.keys(r.scope).forEach(function (k) { q = q.eq(k, r.scope[k]); });
      spec.filters.forEach(function (f) { var c = cols[f[0]]; if (c) q = q[OPS[f[1]]](c, f[2]); });
      if (spec.order && cols[spec.order[0]]) q = q.order(cols[spec.order[0]], { ascending: spec.order[1] !== 'desc' });
      else q = q.order(r.key, { ascending: true });
      return q.range(from, to);
    };
    spec.filters.forEach(function (f) { if (!cols[f[0]]) local.push(f); });
    var rows = [], page = 1000;
    for (var from = 0; ; from += page) {            // read everything, 1000 rows at a time
      var res = await build(from, from + page - 1);
      if (res.error) throw res.error;
      rows = rows.concat(res.data || []);
      if (!res.data || res.data.length < page) break;
      if (spec.lim && rows.length >= spec.lim && !local.length) break;
    }
    if (local.length) rows = rows.filter(function (row) { return local.every(function (f) { return localTest(f[1], (row.data || {})[f[0]], f[2]); }); });
    if (spec.order && !cols[spec.order[0]]) {
      var k = spec.order[0], dir = spec.order[1] === 'desc' ? -1 : 1;
      rows.sort(function (a, b) { var x = (a.data || {})[k], y = (b.data || {})[k]; return (x > y ? 1 : x < y ? -1 : 0) * dir; });
    }
    if (spec.lim) rows = rows.slice(0, spec.lim);
    return rows;
  }
  // customers see the whole queue (status/time only) plus their own full orders
  async function fetchQueueForCustomer(spec) {
    var since = 0;
    spec.filters.forEach(function (f) { if (f[0] === 'created_at' && (f[1] === '>=' || f[1] === '>')) since = +f[2] || 0; });
    var res = await Promise.all([fetchRows({ table: 'orders', key: 'id', scope: {}, extra: {} }, spec), sb.rpc('queue_public', { p_since: since })]);
    if (res[1].error) throw res[1].error;
    var byId = {};
    (res[1].data || []).forEach(function (q) {
      byId[q.id] = { id: q.id, data: { status: q.status, created_at: +q.created_at, queued_at: q.queued_at == null ? undefined : +q.queued_at, updated_at: q.updated_at == null ? undefined : +q.updated_at } };
    });
    res[0].forEach(function (row) { byId[row.id] = row; });
    return Object.keys(byId).map(function (k) { return byId[k]; })
      .filter(function (row) { return spec.filters.every(function (f) { return localTest(f[1], row.data[f[0]], f[2]); }); });
  }

  /* ---------------------------------------------------------------- doc & collection */
  function docRef(path) {
    var r = parse(path);
    var ref = {
      id: r.id, path: path,
      get: async function () {
        var res = await sb.from(r.table).select('*').eq(r.key, r.id).maybeSingle();
        if (res.error) throw fail(res.error);
        return docSnap(r.id, res.data);
      },
      set: async function (d) {
        var row = Object.assign({}, r.extra, { data: clean(d) }); row[r.key] = r.id;
        var res = await sb.from(r.table).upsert(row, { onConflict: r.key });
        if (res.error) throw fail(res.error);
        touched(r.table);
      },
      update: async function (patch) {
        var res;
        if (r.table === 'orders' && !isStaff) res = await sb.rpc('customer_touch_order', { p_order: r.id, p_patch: clean(patch) });
        else if (PATCHABLE[r.table]) res = await sb.rpc('patch_doc', { p_table: r.table, p_id: r.id, p_patch: clean(patch) });
        else { var cur = await ref.get(); if (!cur.exists) throw fail({ message: 'not found' }); return ref.set(Object.assign({}, cur.data(), patch)); }
        if (res.error) throw fail(res.error);
        touched(r.table);
      },
      delete: async function () {
        var res = await sb.from(r.table).delete().eq(r.key, r.id);
        if (res.error) throw fail(res.error);
        touched(r.table);
      },
      onSnapshot: function (cb, onErr) { return watch(r.table, ref.get, cb, onErr); }
    };
    return ref;
  }
  function query(path, spec) {
    spec = spec || { filters: [], order: null, lim: null };
    var r = parse(path + '/_');
    var q = {
      where: function (f, op, v) { return query(path, Object.assign({}, spec, { filters: spec.filters.concat([[f, op, v]]) })); },
      orderBy: function (f, dir) { return query(path, Object.assign({}, spec, { order: [f, dir || 'asc'] })); },
      limit: function (n) { return query(path, Object.assign({}, spec, { lim: n })); },
      doc: function (id) { return docRef(path + '/' + id); },
      add: async function (d) { var id = newId(r.table), ref = docRef(path + '/' + id); await ref.set(d); return ref; },
      get: async function () {
        var rows = (r.table === 'orders' && !isStaff) ? await fetchQueueForCustomer(spec) : await fetchRows(r, spec);
        var docs = rows.map(function (row) { return docSnap(row[r.key], row); });
        return { docs: docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
      },
      onSnapshot: function (cb, onErr) { return watch(r.table, q.get, cb, onErr); }
    };
    return q;
  }
  var db = {
    doc: docRef,
    collection: function (path) { return query(path); },
    batch: function () {
      var ops = [];
      return { set: function (ref, d) { ops.push([ref, d]); }, commit: async function () { for (var i = 0; i < ops.length; i++) await ops[i][0].set(ops[i][1]); } };
    }
  };

  /* ---------------------------------------------------------------- menu photos */
  var IMG_BUCKET = 'menu-images';
  var IMG_PREFIX = ENV.SUPABASE_URL.replace(/\/$/, '') + '/storage/v1/object/public/' + IMG_BUCKET + '/';
  // app.js only shows photos from our own img/ folder, our bucket, or small inline JPEGs
  window.GH_IMG_OK = function (u) { return typeof u === 'string' && u.indexOf(IMG_PREFIX) === 0 && /^[A-Za-z0-9_\-\/.%]+$/.test(u.slice(IMG_PREFIX.length)); };

  /* ---------------------------------------------------------------- server actions */
  async function token() { var s = (await sb.auth.getSession()).data.session; return s && s.access_token; }
  async function rpc(fn, args, tables) {
    var res = await sb.rpc(fn, args);
    if (res.error) throw fail(res.error);
    (tables || []).forEach(touched);
    return res.data;
  }
  window.GH_BACKEND = {
    placeOrder: async function (body) {
      var res = await fetch('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (await token()) }, body: JSON.stringify(body) });
      var j = await res.json().catch(function () { return {}; });
      if (!res.ok) throw fail({ message: j.error || ('ส่งออเดอร์ไม่สำเร็จ (' + res.status + ')') });
      ['orders', 'order_private', 'stock_movements'].forEach(touched);
      return j.id;
    },
    claimPayment: function (id) { return rpc('claim_payment', { p_order: id }, ['orders']); },
    cancelMyOrder: function (id) { return rpc('cancel_my_order', { p_order: id }, ['orders', 'stock_movements']); },
    clearOrders: function (restore, resetCounter) { return rpc('admin_clear_orders', { p_restore_stock: !!restore, p_reset_counter: !!resetCounter }, ['orders', 'order_private', 'order_slips', 'chat_messages', 'stock_movements', 'app_config']); },
    // menu photos → Supabase Storage bucket "menu-images" (staff only, see migration 20261220000200)
    uploadMenuImage: async function (menuId, sizeId, dataUrl) {
      var bin = atob(dataUrl.split(',')[1]), buf = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      var path = String(menuId).replace(/[^A-Za-z0-9_-]/g, '') + '/' + String(sizeId).replace(/[^A-Za-z0-9_-]/g, '') + '-' + Date.now().toString(36) + '.jpg';
      var up = await sb.storage.from(IMG_BUCKET).upload(path, new Blob([buf], { type: 'image/jpeg' }), { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false });
      if (up.error) throw fail(up.error);
      return sb.storage.from(IMG_BUCKET).getPublicUrl(path).data.publicUrl;
    },
    // shop logo (PNG) → same bucket, branding/ folder
    uploadBrandImage: async function (dataUrl) {
      var bin = atob(dataUrl.split(',')[1]), buf = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      var type = /^data:image\/png/.test(dataUrl) ? 'image/png' : 'image/jpeg';
      var path = 'branding/logo-' + Date.now().toString(36) + (type === 'image/png' ? '.png' : '.jpg');
      var up = await sb.storage.from(IMG_BUCKET).upload(path, new Blob([buf], { type: type }), { contentType: type, cacheControl: '31536000', upsert: false });
      if (up.error) throw fail(up.error);
      return sb.storage.from(IMG_BUCKET).getPublicUrl(path).data.publicUrl;
    },
    // delete photos that are no longer used (only our own bucket's files)
    removeMenuImages: async function (urls) {
      var paths = (urls || []).filter(function (u) { return typeof u === 'string' && u.indexOf(IMG_PREFIX) === 0; }).map(function (u) { return decodeURIComponent(u.slice(IMG_PREFIX.length)); });
      if (!paths.length) return;
      var r = await sb.storage.from(IMG_BUCKET).remove(paths);
      if (r.error) throw fail(r.error);
    },
    // starting data (menus, ingredients, settings). Only adds rows that don't exist yet.
    importSeed: async function (data) {
      for (var table in data) {
        var rows = Object.keys(data[table]).map(function (id) { return { id: id, data: data[table][id] }; });
        if (!rows.length) continue;
        var res = await sb.from(table).upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
        if (res.error) throw fail(res.error);
        touched(table);
      }
    }
  };
  window.GH_AUTH = {
    client: sb,
    role: function () { return role; },
    signIn: function (email, pw) { return sb.auth.signInWithPassword({ email: email, password: pw }); },
    signUp: function (email, pw) { return sb.auth.signUp({ email: email, password: pw, options: { emailRedirectTo: location.origin + '/admin' } }); },
    resetPassword: function (email) { return sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/admin' }); },
    signOut: function () { return sb.auth.signOut().then(function () { location.reload(); }); }
  };

  window.claude = {
    use: async function (name) {
      var u = await ready;
      if (!u) return null;
      if (name === 'db') return db;
      if (name === 'user') return {
        id: async function () { return u.id; },
        canEdit: async function () { return isStaff; },
        isOwner: async function () { return role === 'admin'; }
      };
      return null;
    }
  };
})();
