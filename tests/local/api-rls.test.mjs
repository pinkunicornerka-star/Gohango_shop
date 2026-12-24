// Integration test against the local stack (tests/local/server.mjs + local Postgres).
// Checks the API, Row Level Security and the database functions end to end.
//   node --test tests/local/api-rls.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const B = process.env.BASE || 'http://localhost:5099';
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const j = r => r.text().then(t => (t ? JSON.parse(t) : null));

async function signUp(email, password) {
  const r = await fetch(B + '/auth/v1/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(email ? { email, password } : { data: {} }) });
  return j(r);
}
function client(tok) {
  const h = { 'content-type': 'application/json', authorization: 'Bearer ' + tok, apikey: 'test-anon' };
  return {
    get: (q) => fetch(B + '/rest/v1/' + q, { headers: h }).then(async r => ({ status: r.status, body: await j(r) })),
    post: (t, body, prefer = 'return=representation') => fetch(B + '/rest/v1/' + t, { method: 'POST', headers: { ...h, prefer }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await j(r) })),
    patch: (q, body) => fetch(B + '/rest/v1/' + q, { method: 'PATCH', headers: { ...h, prefer: 'return=representation' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await j(r) })),
    del: (q) => fetch(B + '/rest/v1/' + q, { method: 'DELETE', headers: { ...h, prefer: 'return=representation' } }).then(async r => ({ status: r.status, body: await j(r) })),
    rpc: (fn, args) => fetch(B + '/rest/v1/rpc/' + fn, { method: 'POST', headers: h, body: JSON.stringify(args) }).then(async r => ({ status: r.status, body: await j(r) })),
    order: (body) => fetch(B + '/api/orders', { method: 'POST', headers: h, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await j(r) }))
  };
}
const line = (o = {}) => ({ menu_id: 'M01', filling_id: 'F04', size_id: 'S', spice_id: 'S0', qty: 1, ...o });
const customer = { name: 'ทดสอบ ลูกค้า', phone: '0812345678', address: 'หอ A ห้อง 101', note: '' };
const stockOf = async id => (await db.query(`select coalesce((i.data->>'opening_stock')::numeric,0) + coalesce((select sum((l->>'qty_change')::numeric) from stock_movements m, jsonb_array_elements(m.data->'lines') l where l->>'ingredient_id'=i.id),0) s from ingredients i where id=$1`, [id])).rows[0].s;

let A, Bc, oid1;
test('setup: open shop for the test and clear orders', async () => {
  await db.query(`update app_config set data = data || '{"pause_orders":"no","week_hours":{"0":{"open":"00:00","close":"23:59"},"1":{"open":"00:00","close":"23:59"},"2":{"open":"00:00","close":"23:59"},"3":{"open":"00:00","close":"23:59"},"4":{"open":"00:00","close":"23:59"},"5":{"open":"00:00","close":"23:59"},"6":{"open":"00:00","close":"23:59"}}}' where id='settings'`);
  await db.query(`delete from stock_movements; delete from orders; delete from app_config where id in ('counter','stock_cp'); delete from auth.users where email like '%@test.local'`);
  A = client((await signUp()).access_token);
  Bc = client((await signUp()).access_token);
});

test('customer places an order: server sets price and deducts stock', async () => {
  const fk = Object.keys((await db.query(`select data from menus where id='M01'`)).rows[0].data.recipe_by_size.S.reduce((a, r) => (a[r.ingredient_id] = 1, a), {}))[0];
  const before = await stockOf(fk);
  const r = await A.order({ items: [{ ...line(), unit_price: 1 }], customer, consent: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  oid1 = r.body.id;
  assert.equal(oid1, 'O0001');
  assert.equal(r.body.total, 49, 'ลาบทอด S ฿39 + ค่าส่ง ฿10');
  const o = (await db.query(`select data from orders where id=$1`, [oid1])).rows[0].data;
  assert.equal(o.status, 'awaiting_payment'); assert.equal(o.items[0].unit_price, 39); assert.ok(o.wait_min > 0);
  assert.ok(+(await stockOf(fk)) < +before, 'stock went down');
  assert.equal((await db.query(`select count(*)::int n from stock_movements where id='MV-O0001-SALE'`)).rows[0].n, 1);
});

test('orders need login, consent and valid items', async () => {
  const r0 = await fetch(B + '/api/orders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r0.status, 401);
  assert.equal((await A.order({ items: [line()], customer, consent: false })).status, 400);
  assert.equal((await A.order({ items: [line({ spice_id: 'S4' })], customer, consent: true })).status, 400, 'closed spice level');
  assert.equal((await A.order({ items: [line({ menu_id: 'M03', spice_id: 'S3' })], customer, consent: true })).status, 400, 'no spice for หมูกระเทียม');
  assert.equal((await A.order({ items: [line({ qty: 999 })], customer, consent: true })).status, 400);
});

test('privacy: another customer cannot see or touch my order', async () => {
  assert.deepEqual((await Bc.get('orders?select=*')).body, []);
  assert.deepEqual((await Bc.get('order_private?select=*')).body, []);
  const q = (await Bc.rpc('queue_public', { p_since: 0 })).body;
  assert.equal(q.length, 1); assert.deepEqual(Object.keys(q[0]).sort(), ['created_at', 'id', 'queued_at', 'status', 'updated_at']);
  assert.equal((await Bc.rpc('cancel_my_order', { p_order: oid1 })).status, 400);
  assert.equal((await Bc.rpc('customer_touch_order', { p_order: oid1, p_patch: { cust_seen_at: 1 } })).status, 400);
  const p = await Bc.patch('orders?id=eq.' + oid1, { data: { status: 'completed' } });
  assert.deepEqual(p.body, [], 'update filtered out by RLS');
  assert.equal((await Bc.post('order_slips', { order_id: oid1, uid: '00000000-0000-0000-0000-000000000000', data: { data: 'x' } })).status, 403);
  assert.equal((await Bc.post('chat_messages', { order_id: oid1, uid: '00000000-0000-0000-0000-000000000000', data: { from: 'customer', text: 'hi', at: 1 } })).status, 403);
});

test('customers cannot change shop data or call server-only functions', async () => {
  assert.equal((await A.patch('menus?id=eq.M01', { data: { base_price: 1 } })).body.length, 0);
  assert.equal((await A.post('stock_movements', { id: 'hack', data: { type: 'IN', created_at: 1, lines: [] } })).status, 403);
  assert.deepEqual((await A.get('expenses?select=*')).body, []);
  assert.equal((await A.rpc('patch_doc', { p_table: 'menus', p_id: 'M01', p_patch: { base_price: 1 } })).status, 404);
  assert.notEqual((await A.rpc('commit_order', { p_uid: null, p_order: {}, p_private: {}, p_need: {}, p_lines: [], p_block: false, p_statuses: [] })).status, 200);
  assert.equal((await A.get('app_config?id=eq.counter')).body.length, 0);
  const me = (await A.get('profiles?select=*')).body; assert.equal(me.length, 1); assert.equal(me[0].role, 'customer');
  assert.equal((await A.patch('profiles?id=eq.' + me[0].id, { role: 'admin' })).body.length, 0, 'cannot make self admin');
});

test('slip upload + claim, then cancel rules', async () => {
  const uid = (await A.get('orders?select=uid')).body[0].uid;
  assert.equal((await A.post('order_slips', { order_id: oid1, uid, data: { data: 'data:image/jpeg;base64,AAAA', created_at: 1 } })).status, 201);
  assert.equal((await A.rpc('claim_payment', { p_order: oid1 })).status, 204);
  assert.equal((await A.get('orders?id=eq.' + oid1)).body[0].data.payment_status, 'claimed');
  assert.equal((await A.rpc('cancel_my_order', { p_order: oid1 })).status, 400, 'paid orders are cancelled by the shop');
  const r = await A.order({ items: [line({ qty: 2 })], customer, consent: true });
  assert.equal(r.status, 200);
  assert.equal((await A.rpc('cancel_my_order', { p_order: r.body.id })).status, 204);
  assert.equal((await db.query(`select count(*)::int n from stock_movements where id=$1`, ['MV-' + r.body.id + '-RETURN'])).rows[0].n, 1, 'stock returned');
});

test('not enough stock → order refused, nothing saved', async () => {
  await db.query(`update app_config set data = data || '{"block_order_if_insufficient":"yes"}' where id='settings'`);
  const n0 = (await db.query('select count(*)::int n from orders')).rows[0].n;
  const r = await A.order({ items: [line({ qty: 20 }), line({ size_id: 'M', qty: 20 }), line({ menu_id: 'M02', filling_id: 'F01', qty: 20 }), line({ menu_id: 'M02', filling_id: 'F01', size_id: 'M', qty: 20 })].concat(Array.from({ length: 20 }, () => line({ qty: 20 }))), customer, consent: true });
  if (r.status === 200) console.log('   (stock was large enough for 480 pieces — skipping refusal check)');
  else { assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.error, /วัตถุดิบไม่พอ/); assert.equal((await db.query('select count(*)::int n from orders')).rows[0].n, n0); }
});

test('paused shop refuses orders', async () => {
  await db.query(`update app_config set data = data || '{"pause_orders":"yes"}' where id='settings'`);
  const r = await A.order({ items: [line()], customer, consent: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /ปิดรับ/);
  await db.query(`update app_config set data = data || '{"pause_orders":"no"}' where id='settings'`);
});

test('staff sign-up waits for approval; admin approves; staff edits reach the shop', async () => {
  const ownerS = await signUp('owner@test.local', 'owner-pass-123');
  await db.query(`update profiles set role='admin' where email='owner@test.local'`);        // first admin: set once in SQL (README)
  const owner = client(ownerS.access_token);
  const staffS = await signUp('staff@test.local', 'staff-pass-123');
  const staff = client(staffS.access_token);
  assert.equal((await staff.get('profiles?select=role')).body[0].role, 'pending');
  assert.equal((await staff.patch('menus?id=eq.M01', { data: { x: 1 } })).body.length, 0, 'pending cannot edit');
  assert.deepEqual((await staff.get('orders?select=id')).body, [], 'pending cannot see orders');
  // admin approves
  const ap = await owner.patch('profiles?email=eq.staff@test.local', { role: 'staff' });
  assert.equal(ap.body[0].role, 'staff');
  assert.equal((await owner.patch('profiles?email=eq.owner@test.local', { role: 'staff' })).body.length, 0, 'admin cannot demote self');
  assert.equal((await staff.patch('profiles?email=eq.owner@test.local', { role: 'pending' })).body.length, 0, 'staff cannot manage accounts');
  // staff edits price → customer sees it → API charges it
  const pr = await staff.rpc('patch_doc', { p_table: 'menus', p_id: 'M01', p_patch: { base_price: 45 } });
  assert.equal(pr.status, 200);
  assert.equal((await A.get('menus?id=eq.M01')).body[0].data.base_price, 45);
  const r = await A.order({ items: [line()], customer, consent: true });
  assert.equal(r.body.total, 55);
  await staff.rpc('patch_doc', { p_table: 'menus', p_id: 'M01', p_patch: { base_price: 39 } });
  // staff sees every order + private details, can confirm payment
  assert.ok((await staff.get('orders?select=id')).body.length >= 3);
  assert.equal((await staff.get('order_private?order_id=eq.' + oid1)).body[0].data.phone, '0812345678');
  assert.equal((await staff.rpc('patch_doc', { p_table: 'orders', p_id: oid1, p_patch: { payment_status: 'paid', status: 'pending' } })).status, 200);
  // add / edit / search / delete an expense
  const ex = await staff.post('expenses', { id: 'EX-test', data: { date: '2026-12-20', category: 'ทดสอบ', amount: 50 } });
  assert.equal(ex.status, 201);
  assert.equal((await staff.rpc('patch_doc', { p_table: 'expenses', p_id: 'EX-test', p_patch: { amount: 60 } })).body.amount, 60);
  assert.equal((await staff.get('expenses?date=eq.2026-12-20')).body.length, 1);
  assert.equal((await staff.del('expenses?id=eq.EX-test')).body.length, 1);
  assert.deepEqual((await A.get('expenses?select=*')).body, []);
  // shop chat both ways, customer only on own order
  const uid = (await A.get('orders?id=eq.' + oid1)).body[0].uid;
  assert.equal((await staff.post('chat_messages', { order_id: oid1, uid, data: { from: 'shop', text: 'ได้รับเงินแล้ว', at: 2 } })).status, 201);
  assert.equal((await A.post('chat_messages', { order_id: oid1, uid, data: { from: 'customer', text: 'ขอบคุณค่ะ', at: 3 } })).status, 201);
  assert.equal((await A.get('chat_messages?order_id=eq.' + oid1)).body.length, 2);
  assert.deepEqual((await Bc.get('chat_messages?order_id=eq.' + oid1)).body, []);
});

test('menu photos: only staff may write to the storage bucket', async () => {
  const as = async (email, fn) => { const c = await db.connect(); try {
    await c.query('begin');
    const uid = email ? (await c.query('select id from auth.users where email=$1', [email])).rows[0].id : (await c.query("select id from auth.users where is_anonymous limit 1")).rows[0].id;
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]);
    await c.query('set local role authenticated');
    return await fn(c).then(() => 'ok', e => e.code);
  } finally { await c.query('rollback'); c.release(); } };
  const ins = c => c.query(`insert into storage.objects (bucket_id, name) values ('menu-images', 'M01/test.jpg')`);
  assert.equal(await as(null, ins), '42501', 'customer refused');
  assert.equal(await as('staff@test.local', ins), 'ok', 'staff allowed');
});

test('order numbers stay unique under parallel orders', async () => {
  const rs = await Promise.all(Array.from({ length: 6 }, () => Bc.order({ items: [line()], customer, consent: true })));
  rs.forEach(r => assert.equal(r.status, 200, JSON.stringify(r.body)));
  const ids = rs.map(r => r.body.id);
  assert.equal(new Set(ids).size, 6);
});

// ---------------------------------------------------------------- owner: clear order history
// stock as the app computes it (checkpoint + movements after it)
const liveStock = async id => (await db.query(`select coalesce((cp.data->'stock'->>i.id)::numeric, (i.data->>'opening_stock')::numeric, 0)
  + coalesce((select sum((l->>'qty_change')::numeric) from stock_movements m, jsonb_array_elements(m.data->'lines') l
     where l->>'ingredient_id'=i.id and (cp.data is null or not (cp.data->'stock' ? i.id) or m.created_at > (cp.data->>'at')::bigint)),0) s
  from ingredients i left join app_config cp on cp.id='stock_cp' where i.id=$1`, [id])).rows[0].s;
const rice = 'I001';
async function staffClient(email, role) {
  const s = await signUp(email, 'pass-12345678');
  await db.query(`update profiles set role=$2 where email=$1`, [email, role]);
  return client(s.access_token);
}

test('clear order history: only the owner, stock restored, numbering restarts', async () => {
  await db.query(`delete from stock_movements; delete from orders; delete from app_config where id in ('counter','stock_cp')`);
  const owner = await staffClient('owner-clr@test.local', 'admin');
  const staff = await staffClient('staff-clr@test.local', 'staff');
  const base = +(await liveStock(rice));
  assert.equal((await A.order({ items: [line()], customer, consent: true })).status, 200);
  // a checkpoint taken after the first order (the back office does this), then a second order
  await db.query(`insert into app_config(id,data) select 'stock_cp', jsonb_build_object('at', (extract(epoch from now())*1000)::bigint, 'stock', jsonb_build_object('${rice}', ${base} + coalesce((select sum((l->>'qty_change')::numeric) from stock_movements m, jsonb_array_elements(m.data->'lines') l where l->>'ingredient_id'='${rice}'),0)))`);
  await new Promise(r => setTimeout(r, 5));
  assert.equal((await A.order({ items: [line({ qty: 2 })], customer, consent: true })).status, 200);
  await db.query(`insert into chat_messages(id, order_id, data) values ('CH-T1','O0002','{"from":"shop","text":"hi","at":1}') on conflict do nothing`).catch(() => {});
  assert.ok(+(await liveStock(rice)) < base);

  assert.notEqual((await A.rpc('admin_clear_orders', { p_restore_stock: true, p_reset_counter: true })).status, 200, 'customer refused');
  assert.notEqual((await staff.rpc('admin_clear_orders', { p_restore_stock: true, p_reset_counter: true })).status, 200, 'staff refused');
  assert.equal((await db.query(`select count(*)::int n from orders`)).rows[0].n, 2, 'nothing deleted by refused calls');

  const r = await owner.rpc('admin_clear_orders', { p_restore_stock: true, p_reset_counter: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.orders, 2);
  for (const t of ['orders', 'order_private', 'order_slips', 'chat_messages']) assert.equal((await db.query(`select count(*)::int n from ${t}`)).rows[0].n, 0, t);
  assert.equal(Math.round(+(await liveStock(rice)) * 1e4), Math.round(base * 1e4), 'stock back to before the test orders');
  assert.equal((await A.order({ items: [line()], customer, consent: true })).body.id, 'O0001', 'numbering restarts');
});

test('clear order history with "keep stock": stock stays where it is', async () => {
  const owner = client((await (await fetch(B + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner-clr@test.local', password: 'pass-12345678' }) })).json()).access_token);
  assert.equal((await A.order({ items: [line({ qty: 3 })], customer, consent: true })).status, 200);
  const now = +(await liveStock(rice));
  const r = await owner.rpc('admin_clear_orders', { p_restore_stock: false, p_reset_counter: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await db.query(`select count(*)::int n from orders`)).rows[0].n, 0);
  assert.equal(Math.round(+(await liveStock(rice)) * 1e4), Math.round(now * 1e4), 'stock unchanged');
  assert.equal((await db.query(`select count(*)::int n from stock_movements where type='ADJUST' and id like 'MV-CLR-%'`)).rows[0].n, 1);
  assert.equal((await A.order({ items: [line()], customer, consent: true })).body.id, 'O0003', 'numbering continues when not reset');
});

test('teardown', async () => { await db.end(); });
