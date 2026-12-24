// Unit tests for the shared business rules (no database needed): `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../../public/js/rules.js');
const data = require('../../supabase/seed/shop-data.json');

const C = { settings: data.app_config.settings, menus: data.menus, fillings: data.fillings, sizes: data.sizes, spices: data.spices, ingredients: data.ingredients };
const it = (o = {}) => ({ menu_id: 'M01', filling_id: 'F04', size_id: 'S', spice_id: 'S0', qty: 1, ...o });

test('price = menu + filling + size + spice', () => {
  assert.equal(R.price(C, it()), 39);
  assert.equal(R.price(C, it({ size_id: 'M' })), 49);
});
test('per-size recipes are used for stock', () => {
  const s = R.usage(C, it()), m = R.usage(C, it({ size_id: 'M' }));
  assert.ok(Object.keys(s).length > 0);
  for (const id of Object.keys(m)) if (s[id]) assert.ok(m[id] >= s[id], id + ' M uses at least as much as S');
});
test('order total adds delivery fee', () => {
  const p = R.priceOrder(C, [it({ qty: 2 })]);
  assert.equal(p.subtotal, 78); assert.equal(p.delivery_fee, 10); assert.equal(p.total, 88);
});
test('menus without spice only offer "ไม่เผ็ด"', () => {
  assert.deepEqual(R.spicesFor(C, 'F02', 'M03').map(s => s.id), ['S0']);
  assert.ok(R.validateItem(C, it({ spice_id: 'S4' })), 'closed level refused');
  assert.equal(R.validateItem(C, it()), null);
});
test('opening hours use the shop time zone (Asia/Bangkok)', () => {
  const s = { open_time: '08:00', close_time: '20:00' };
  assert.equal(R.isOpen(s, new Date('2026-12-20T02:00:00Z')), true);   // 09:00 Bangkok
  assert.equal(R.isOpen(s, new Date('2026-12-20T14:00:00Z')), false);  // 21:00 Bangkok
  assert.equal(R.isOpen({ ...s, pause_orders: 'yes' }, new Date('2026-12-20T02:00:00Z')), false);
  assert.equal(R.isOpen({ ...s, special_days: [{ date: '2026-12-20', closed: true }] }, new Date('2026-12-20T02:00:00Z')), false);
});
test('stock from checkpoint', () => {
  const ing = { A: { opening_stock: 100 } };
  const mvs = [{ created_at: 5, lines: [{ ingredient_id: 'A', qty_change: -10 }] }, { created_at: 20, lines: [{ ingredient_id: 'A', qty_change: -5 }] }];
  assert.equal(R.stockFrom(ing, mvs).A, 85);
  assert.equal(R.stockFromCheckpoint(ing, mvs, { at: 10, stock: { A: 90 } }).A, 85);
});

test('cost per piece = ingredients + other costs (menu + size)', () => {
  const base = R.cost(C, it());
  assert.equal(base, R.ingredientCost(C, it()));
  const C2 = { ...C, menus: { ...C.menus, M01: { ...C.menus.M01, extra_cost: 1.5 } }, sizes: { ...C.sizes, S: { ...C.sizes.S, extra_cost: 2 } } };
  assert.ok(Math.abs(R.cost(C2, it()) - (base + 3.5)) < 1e-9);
  assert.equal(R.extraCost(C2, it({ size_id: 'M' })), 1.5);
  assert.ok(Math.abs(R.priceOrder(C2, [it({ qty: 2 })]).cost - R.r2(2 * (base + 3.5))) < 1e-3);
});
