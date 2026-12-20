/* Back office: sign in / sign up / sign out, first-time data import, and staff approval (admin only).
   Who can see or change what is decided by Supabase Row Level Security; this file is only the UI. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var signUpMode = false;
  var ROLE_TH = { pending: 'รออนุมัติ', staff: 'พนักงาน', admin: 'เจ้าของร้าน (แอดมิน)', customer: 'ไม่มีสิทธิ์หลังบ้าน' };

  window.GH_showLogin = function () { $('loginBox').hidden = false; $('lgEmail').focus(); };

  window.GH_afterLogin = function (u, staff, role) {
    $('loginBox').hidden = true;
    var w = $('whoBar'); w.querySelector('span').textContent = (u.email || u.id) + ' · ' + (ROLE_TH[role] || role); w.hidden = false;
    if (!staff) {
      var g = $('gate'); g.innerHTML = '';
      var h = document.createElement('h2'), p = document.createElement('p');
      h.textContent = role === 'pending' ? 'บัญชีนี้รอเจ้าของร้านอนุมัติ' : 'บัญชีนี้ไม่มีสิทธิ์ใช้หลังบ้าน';
      p.className = 'muted';
      p.textContent = role === 'pending' ? 'เมื่อเจ้าของร้านอนุมัติแล้ว ให้โหลดหน้านี้ใหม่' : 'กรุณาติดต่อเจ้าของร้าน';
      g.append(h, p); g.hidden = false;
      return;
    }
    if (role === 'admin') { $('staffCard').hidden = false; }
    // empty database? offer the starting data
    GH_AUTH.client.from('app_config').select('id').eq('id', 'settings').maybeSingle().then(function (r) { if (!r.error && !r.data) $('seedCard').hidden = false; });
  };

  function setMode(up) {
    signUpMode = up;
    $('lgTitle').textContent = up ? 'สมัครบัญชีพนักงาน GOHANGO' : 'เข้าสู่ระบบหลังบ้าน GOHANGO';
    $('lgBtn').textContent = up ? 'สมัครบัญชี' : 'เข้าสู่ระบบ';
    $('lgSwitch').textContent = up ? 'มีบัญชีแล้ว เข้าสู่ระบบ' : 'สมัครบัญชีพนักงาน';
    $('lgPass').autocomplete = up ? 'new-password' : 'current-password';
    $('lgErr').textContent = '';
  }

  document.addEventListener('submit', async function (e) {
    if (e.target.id !== 'loginForm') return;
    e.preventDefault(); e.stopImmediatePropagation();
    var m = $('lgErr'), btn = $('lgBtn'), email = $('lgEmail').value.trim(), pw = $('lgPass').value;
    m.textContent = ''; btn.disabled = true;
    try {
      if (signUpMode) {
        var r = await GH_AUTH.signUp(email, pw);
        if (r.error) throw r.error;
        if (!r.data.session) { m.textContent = 'สมัครแล้ว กรุณายืนยันอีเมลจากกล่องจดหมาย แล้วกลับมาเข้าสู่ระบบ'; setMode(false); }
        // with a session the page reloads by itself and shows "waiting for approval"
      } else {
        var s = await GH_AUTH.signIn(email, pw);
        if (s.error) throw s.error;
      }
    } catch (err) {
      var msg = String((err && err.message) || err);
      m.textContent = /Invalid login/i.test(msg) ? 'อีเมลหรือรหัสผ่านไม่ถูกต้อง'
        : /Email not confirmed/i.test(msg) ? 'ยังไม่ได้ยืนยันอีเมล กรุณาเปิดลิงก์ในอีเมลก่อน'
        : /already registered/i.test(msg) ? 'อีเมลนี้มีบัญชีแล้ว กรุณาเข้าสู่ระบบ'
        : /Password should/i.test(msg) ? 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร'
        : 'ทำรายการไม่สำเร็จ: ' + msg;
    } finally { btn.disabled = false; }
  }, true);

  document.addEventListener('click', async function (e) {
    var t = e.target;
    if (t.id === 'lgSwitch') setMode(!signUpMode);
    else if (t.id === 'lgForgot') {
      var email = $('lgEmail').value.trim(), m = $('lgErr');
      if (!email) { m.textContent = 'กรอกอีเมลก่อน แล้วกด "ลืมรหัสผ่าน" อีกครั้ง'; return; }
      var r = await GH_AUTH.resetPassword(email);
      m.textContent = r.error ? 'ส่งอีเมลไม่สำเร็จ: ' + r.error.message : 'ส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่อีเมลแล้ว';
    }
    else if (t.id === 'logoutBtn') GH_AUTH.signOut();
    else if (t.id === 'seedBtn') {
      var m2 = $('seedMsg'); t.disabled = true; m2.textContent = 'กำลังนำเข้า…';
      try {
        var data = await (await fetch('/seed-data.json', { cache: 'no-store' })).json();
        await GH_BACKEND.importSeed(data);
        m2.textContent = 'นำเข้าเรียบร้อย กำลังโหลดใหม่…'; setTimeout(function () { location.reload(); }, 800);
      } catch (err) { t.disabled = false; m2.textContent = 'นำเข้าไม่สำเร็จ: ' + ((err && err.message) || err); }
    }
    else if (t.dataset && t.dataset.urole) saveRole(t);
  });

  /* ---------- staff approval (admin only; RLS blocks everyone else) ---------- */
  async function loadStaff() {
    var el = $('staffList');
    var r = await GH_AUTH.client.from('profiles').select('id,email,role,created_at').neq('role', 'customer').order('created_at');
    if (r.error) { el.innerHTML = '<p class="err">โหลดรายชื่อไม่ได้</p>'; return; }
    var me = (await GH_AUTH.client.auth.getUser()).data.user;
    el.innerHTML = '';
    if (!r.data.length) { el.innerHTML = '<p class="muted">ยังไม่มีบัญชีอื่น</p>'; return; }
    r.data.forEach(function (p) {
      var row = document.createElement('div'); row.className = 'urow';
      var name = document.createElement('span'); name.textContent = p.email || p.id;
      var sel = document.createElement('select'); sel.setAttribute('aria-label', 'สิทธิ์ของ ' + (p.email || p.id));
      ['pending', 'staff', 'admin', 'customer'].forEach(function (k) { var o = document.createElement('option'); o.value = k; o.textContent = ROLE_TH[k]; if (k === p.role) o.selected = true; sel.appendChild(o); });
      var btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'บันทึก'; btn.dataset.urole = p.id;
      if (me && me.id === p.id) { sel.disabled = true; btn.disabled = true; btn.title = 'เปลี่ยนสิทธิ์ตัวเองไม่ได้'; }
      row.append(name, sel, btn); el.appendChild(row);
    });
  }
  async function saveRole(btn) {
    var sel = btn.parentNode.querySelector('select'); btn.disabled = true;
    var r = await GH_AUTH.client.from('profiles').update({ role: sel.value }).eq('id', btn.dataset.urole).select();
    btn.disabled = false;
    btn.textContent = r.error || !r.data.length ? 'บันทึกไม่สำเร็จ' : 'บันทึกแล้ว';
    setTimeout(function () { btn.textContent = 'บันทึก'; }, 2000);
  }
  document.addEventListener('toggle', function (e) { if (e.target.id === 'staffCard' && e.target.open) loadStaff(); }, true);
})();
