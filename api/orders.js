// POST /api/orders — the only way a new order is created.
// The browser sends just the chosen items + delivery details; prices, stock check,
// order number and stock deduction are worked out here and in Postgres
// (function commit_order), so a customer can't change a price or skip the stock check.
const R = require('../public/js/rules.js');
const { getPool } = require('./_lib/db');
const { getUser } = require('./_lib/auth');
const { send, readJson, userError } = require('./_lib/http');

const CATALOG = ['ingredients', 'menus', 'fillings', 'sizes', 'spices'];
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

function checkBody(b) {
  const c = b.customer || {};
  const customer = { name: str(c.name, 60), phone: str(c.phone, 20), address: str(c.address, 400), note: str(c.note, 120) };
  if (!customer.name) throw userError('กรุณากรอกชื่อผู้รับ');
  if (customer.phone.replace(/\D/g, '').length < 9) throw userError('กรุณากรอกเบอร์โทรให้ถูกต้อง');
  if (b.consent !== true) throw userError('กรุณาติ๊กยินยอมการใช้ข้อมูลเพื่อจัดส่ง');
  if (!Array.isArray(b.items) || !b.items.length) throw userError('ยังไม่มีสินค้าในตะกร้า');
  if (b.items.length > 30) throw userError('รายการในตะกร้ามากเกินไป');
  const items = b.items.map(it => ({ menu_id: str(it.menu_id, 40), filling_id: str(it.filling_id, 40), size_id: str(it.size_id, 40), spice_id: str(it.spice_id, 40), qty: +it.qty }));
  return { customer, items };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return send(res, 405, { error: 'POST only' }); }
  let client;
  try {
    const user = await getUser(req);
    if (!user) throw userError('การเชื่อมต่อหมดอายุ กรุณาโหลดหน้าร้านใหม่แล้วลองอีกครั้ง', 401);
    const { customer, items } = checkBody(await readJson(req));

    client = await getPool().connect();
    const C = { settings: {} };
    const rows = await Promise.all(CATALOG.map(t => client.query(`select id, data from public.${t}`)));
    CATALOG.forEach((t, i) => { C[t] = {}; rows[i].rows.forEach(r => { C[t][r.id] = r.data; }); });
    const cfg = await client.query(`select data from public.app_config where id = 'settings'`);
    C.settings = R.settingsOf(cfg.rows[0] && cfg.rows[0].data);
    const s = C.settings;

    if (!R.isOpen(s, new Date())) throw userError('ร้านปิดรับออเดอร์ในขณะนี้');
    for (const it of items) { const e = R.validateItem(C, it); if (e) throw userError(e + ' กรุณาเลือกเมนูใหม่'); }

    const priced = R.priceOrder(C, items);
    const need = R.itemsUsage(C, items);
    const lines = R.moveLines(need, C.ingredients, -1);
    const now = Date.now();
    const deduct = s.stock_deduct_trigger !== 'on_order_completed';
    const order = {
      created_at: now, updated_at: now, status: 'awaiting_payment',
      items: priced.items, subtotal: priced.subtotal, vat: priced.vat, delivery_fee: priced.delivery_fee,
      total: priced.total, cost: priced.cost, payment_method: 'promptpay_qr', payment_status: 'unpaid', stock_deducted: deduct
    };
    const priv = { created_at: now, customer_name: customer.name, phone: customer.phone, address: customer.address, note: customer.note };

    await client.query('begin');
    let made;
    try {
      const r = await client.query('select public.commit_order($1, $2, $3, $4, $5, $6, $7) as r',
        [user.id, order, priv, need, JSON.stringify(lines), R.yes(s.block_order_if_insufficient), R.queueStatuses(s)]);
      made = r.rows[0].r;
      const [wmin, wmax] = R.waitRange(s, made.queue_ahead);
      await client.query(`update public.orders set data = data || $2 where id = $1`, [made.id, { wait_min: wmin, wait_max: wmax }]);
      await client.query('commit');
    } catch (e) {
      await client.query('rollback').catch(() => {});
      if (e.code === 'P0001') throw userError(e.message, 409);   // e.g. not enough stock
      throw e;
    }
    return send(res, 200, { id: made.id, total: priced.total });
  } catch (e) {
    if (!e.expose) console.error('orders error', e);
    return send(res, e.status || 500, { error: e.expose ? e.message : 'ส่งออเดอร์ไม่สำเร็จ กรุณาลองอีกครั้ง' });
  } finally {
    if (client) client.release();
  }
};
