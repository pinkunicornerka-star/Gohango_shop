/* GOHANGO business rules — one copy shared by the browser (window.GH_RULES)
   and the server API (require('../public/js/rules.js')).
   Change prices, recipes, stock or opening-hours logic HERE only, so the shop
   page and the order API always agree.

   C (context) = { settings, menus, fillings, sizes, spices, ingredients }
   each catalog is an object keyed by id, e.g. C.menus.M01 = { name_th, base_price, ... } */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GH_RULES = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULTS = {
    shop_name: 'GOHANGO', timezone: 'Asia/Bangkok',
    base_wait_min: 10, base_wait_max: 15, per_queue_minutes: 5,
    queue_count_statuses: ['pending', 'cooking'],
    stock_deduct_trigger: 'on_order_confirmed', restore_stock_on_cancel: true,
    block_order_if_insufficient: true, vat_rate: 0, max_qty_per_item: 20,
    open_time: '08:00', close_time: '20:00',
    promptpay_id: '', promptpay_name: '', pay_mode: 'image',
    alert_text: 'รับลูกค้าเร็ว', chat_alert_text: 'ลูกค้าทักแชทมา',
    free_delivery_min: 0, delivery_fee_flat: 0, delivery_note: ''
  };

  const yes = v => v === true || v === 'Y' || v === 'yes';
  const r2 = n => Math.round((+n || 0) * 10000) / 10000;
  const settingsOf = raw => Object.assign({}, DEFAULTS, raw || {});
  const list = obj => Object.entries(obj || {}).map(([id, v]) => Object.assign({ id }, v))
    .sort((a, b) => (+a.sort_order || 0) - (+b.sort_order || 0) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const active = obj => list(obj).filter(x => yes(x.active));

  /* ---------- cost & recipes ---------- */
  const costPerUnit = i => i && +i.purchase_size > 0 ? (+i.purchase_price || 0) / (+i.purchase_size) : 0;

  /* ingredients used by ONE piece of an order line */
  function usage(C, it) {
    const u = {}, add = (id, q) => { if (!id || !(+q)) return; u[id] = (u[id] || 0) + (+q); };
    const m = C.menus[it.menu_id], f = C.fillings[it.filling_id], z = C.sizes[it.size_id], s = C.spices[it.spice_id];
    const rm = z ? +z.rice_multiplier || 0 : 1, fm = z ? +z.filling_multiplier || 0 : 1;
    const mz = m && m.recipe_by_size && m.recipe_by_size[it.size_id];
    const fz = f && f.recipe_by_size && f.recipe_by_size[it.size_id];
    if (Array.isArray(mz)) mz.forEach(r => add(r.ingredient_id, r.qty));
    else ((m && m.recipe) || []).forEach(r => add(r.ingredient_id, r.qty * (r.scale === 'fixed' ? 1 : rm)));
    if (Array.isArray(fz)) fz.forEach(r => add(r.ingredient_id, r.qty));
    else ((f && f.recipe) || []).forEach(r => add(r.ingredient_id, r.qty * fm));
    ((s && s.recipe) || []).forEach(r => add(r.ingredient_id, r.qty));
    return u;
  }
  const addUsage = (a, b, k = 1) => { for (const id in b) a[id] = (a[id] || 0) + b[id] * k; return a; };
  function itemsUsage(C, items) { const u = {}; for (const it of items) addUsage(u, usage(C, it), +it.qty || 0); return u; }
  function price(C, it) {
    const g = (col, id, k) => +((C[col][id] || {})[k]) || 0;
    return g('menus', it.menu_id, 'base_price') + g('fillings', it.filling_id, 'add_price') + g('sizes', it.size_id, 'add_price') + g('spices', it.spice_id, 'add_price');
  }
  /* cost of ONE piece = ingredients (from the recipe) + other costs per piece
     (menu.extra_cost, e.g. sauce/label, and size.extra_cost, e.g. box/wrap for that shape) */
  function ingredientCost(C, it) { const u = usage(C, it); let c = 0; for (const id in u) c += u[id] * costPerUnit(C.ingredients[id]); return c; }
  function extraCost(C, it) { return (+((C.menus[it.menu_id] || {}).extra_cost) || 0) + (+((C.sizes[it.size_id] || {}).extra_cost) || 0); }
  function cost(C, it) { return ingredientCost(C, it) + extraCost(C, it); }
  function moveLines(u, ing, sign) {
    return Object.keys(u).filter(id => ing[id]).map(id => ({ ingredient_id: id, qty_change: r2(sign * u[id]), unit_cost: r2(costPerUnit(ing[id])) }));
  }

  /* ---------- menu options ---------- */
  const fillingsFor = (C, m) => ((m && m.fillings) || []).filter(id => C.fillings[id] && yes(C.fillings[id].active)).map(id => Object.assign({ id }, C.fillings[id]));
  const spicyOK = (C, fid, mid) => { const m = C.menus[mid], f = C.fillings[fid]; return !(m && m.spicy_allowed === 'N') && !(f && !yes(f.spicy_allowed)); };
  function spicesFor(C, fid, mid) {
    const all = active(C.spices);
    if (!spicyOK(C, fid, mid)) { const z = all.filter(s => +s.level === 0); return z.length ? z.slice(0, 1) : all.slice(0, 1); }
    return all;
  }
  function label(C, it) {
    const m = C.menus[it.menu_id] || {};
    return [m.name_th, fillingsFor(C, m).length > 1 ? (C.fillings[it.filling_id] || {}).name_th : null,
      (C.sizes[it.size_id] || {}).name_th, spicyOK(C, it.filling_id, it.menu_id) ? (C.spices[it.spice_id] || {}).name_th : null]
      .filter(Boolean).join(' · ');
  }
  /* returns an error message (Thai) if the line can't be sold, otherwise null */
  function validateItem(C, it) {
    const m = C.menus[it.menu_id];
    if (!m || !yes(m.active)) return 'มีเมนูที่ปิดขายแล้ว';
    if (!fillingsFor(C, m).some(f => f.id === it.filling_id)) return 'ไส้ที่เลือกไม่มีในเมนูนี้';
    const z = C.sizes[it.size_id]; if (!z || !yes(z.active)) return 'ขนาดที่เลือกปิดขายแล้ว';
    if (!spicesFor(C, it.filling_id, it.menu_id).some(s => s.id === it.spice_id)) return 'ระดับความเผ็ดที่เลือกใช้ไม่ได้';
    const q = +it.qty, max = +settingsOf(C.settings).max_qty_per_item || 20;
    if (!Number.isInteger(q) || q < 1 || q > max) return 'จำนวนต่อรายการต้องอยู่ระหว่าง 1–' + max;
    return null;
  }

  /* ---------- money ---------- */
  function deliveryFee(settings, sub) { const s = settingsOf(settings); const fm = +s.free_delivery_min || 0; if (fm > 0 && sub >= fm) return 0; return +s.delivery_fee_flat || 0; }
  function waitRange(settings, q) { const s = settingsOf(settings); return [+s.base_wait_min + q * (+s.per_queue_minutes), +s.base_wait_max + q * (+s.per_queue_minutes)]; }
  const queueStatuses = settings => { const q = settingsOf(settings).queue_count_statuses; return Array.isArray(q) && q.length ? q : ['pending', 'cooking']; };

  /* ---------- stock ---------- */
  function stockFrom(ing, mvs) { const m = {}; for (const id in ing) m[id] = +ing[id].opening_stock || 0; for (const mv of mvs) for (const l of mv.lines || []) if (l.ingredient_id in m) m[l.ingredient_id] += +l.qty_change || 0; return m; }
  function stockFromCheckpoint(ing, mvs, cp) {
    const m = {}, at = +(cp && cp.at) || 0, cs = (cp && cp.stock) || {};
    for (const id in ing) m[id] = (id in cs) ? +cs[id] : (+ing[id].opening_stock || 0);
    for (const mv of mvs) { if ((+mv.created_at || 0) <= at) continue; for (const l of mv.lines || []) if (l.ingredient_id in m) m[l.ingredient_id] += +l.qty_change || 0; }
    return m;
  }

  /* ---------- opening hours (always in the shop's time zone) ---------- */
  const hm = t => { const [a, b] = String(t || '0:0').split(':'); return (+a || 0) * 60 + (+b || 0); };
  function zoned(date, tz) {
    const p = {}; new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
      .formatToParts(date).forEach(x => { p[x.type] = x.value; });
    const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
    return { ymd: p.year + '-' + p.month + '-' + p.day, dow, minutes: (+p.hour % 24) * 60 + (+p.minute) };
  }
  function hoursForDay(settings, ymd, dow) {
    const s = settingsOf(settings);
    const sp = (Array.isArray(s.special_days) ? s.special_days : []).find(x => x && x.date === ymd);
    if (sp) return { closed: !!sp.closed, open: sp.open || s.open_time, close: sp.close || s.close_time, note: sp.note || '', special: true };
    const w = (s.week_hours || {})[dow];
    if (w) return { closed: !!w.closed, open: w.open || s.open_time, close: w.close || s.close_time };
    return { closed: false, open: s.open_time, close: s.close_time };
  }
  function isOpen(settings, now) {
    const s = settingsOf(settings); if (yes(s.pause_orders)) return false;
    const z = zoned(now || new Date(), s.timezone || 'Asia/Bangkok'), h = hoursForDay(s, z.ymd, z.dow);
    if (h.closed) return false;
    return z.minutes >= hm(h.open) && z.minutes < hm(h.close);
  }

  /* ---------- whole order (used by the API) ---------- */
  function priceOrder(C, items) {
    const s = settingsOf(C.settings);
    const lines = items.map(it => ({
      menu_id: it.menu_id, filling_id: it.filling_id, size_id: it.size_id, spice_id: it.spice_id, qty: +it.qty,
      label: label(C, it), unit_price: price(C, it), unit_cost: r2(cost(C, it))
    }));
    const subtotal = lines.reduce((a, i) => a + i.unit_price * i.qty, 0);
    const vat = r2(subtotal * (+s.vat_rate || 0) / 100), delivery_fee = deliveryFee(s, subtotal);
    return { items: lines, subtotal, vat, delivery_fee, total: subtotal + vat + delivery_fee, cost: r2(lines.reduce((a, i) => a + i.unit_cost * i.qty, 0)) };
  }

  return {
    DEFAULTS, yes, r2, settingsOf, list, active, costPerUnit, usage, addUsage, itemsUsage, price, cost, ingredientCost, extraCost, moveLines,
    fillingsFor, spicyOK, spicesFor, label, validateItem, deliveryFee, waitRange, queueStatuses,
    stockFrom, stockFromCheckpoint, hm, zoned, hoursForDay, isOpen, priceOrder
  };
});
