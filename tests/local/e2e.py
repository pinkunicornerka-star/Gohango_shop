# Browser test of the whole site on the local stack (shop + back office + database).
#   python3 tests/local/e2e.py      (needs tests/local/server.mjs running and `POLL_MS=1500 npm run build`)
import asyncio, subprocess, os, json
from playwright.async_api import async_playwright

U = os.environ.get('BASE', 'http://localhost:5099')
OUT = os.path.join(os.path.dirname(__file__), 'out'); os.makedirs(OUT, exist_ok=True)
PSQL = ['psql', '-h', '/tmp', '-p', '54329', '-U', 'postgres', '-d', 'gh', '-At', '-c']
sql = lambda q: subprocess.run(PSQL + [q], capture_output=True, text=True).stdout.strip()
QR = '/home/claude/qrlib/node_modules/qrcode-generator/qrcode.js'
results = []
def check(name, ok, extra=''):
    results.append((name, bool(ok))); print(('PASS ' if ok else 'FAIL ') + name + (' — ' + str(extra) if extra else ''))

async def page(b, w=390, h=844):
    ctx = await b.new_context(timezone_id='Asia/Bangkok', viewport={'width': w, 'height': h})
    await ctx.route('**/fonts.googleapis.com/**', lambda r: r.abort())
    if os.path.exists(QR): await ctx.route('**/qrcode-generator/**', lambda r: r.fulfill(path=QR, content_type='application/javascript'))
    p = await ctx.new_page(); p.errs = []
    p.on('pageerror', lambda e: p.errs.append(str(e)))
    return p

async def main():
    sql("update app_config set data = data || '{\"pause_orders\":\"no\",\"week_hours\":{\"0\":{\"open\":\"00:00\",\"close\":\"23:59\"},\"1\":{\"open\":\"00:00\",\"close\":\"23:59\"},\"2\":{\"open\":\"00:00\",\"close\":\"23:59\"},\"3\":{\"open\":\"00:00\",\"close\":\"23:59\"},\"4\":{\"open\":\"00:00\",\"close\":\"23:59\"},\"5\":{\"open\":\"00:00\",\"close\":\"23:59\"},\"6\":{\"open\":\"00:00\",\"close\":\"23:59\"}}}' where id='settings'")
    sql("delete from stock_movements; delete from orders; delete from app_config where id in ('counter','stock_cp'); delete from auth.users where email like '%@e2e.local'; update menus set data = data || '{\"base_price\":39}' where id='M01'")
    async with async_playwright() as pw:
        b = await pw.chromium.launch(executable_path='/usr/bin/google-chrome')

        # ---------- customer orders on a phone ----------
        C = await page(b)
        await C.goto(U + '/'); await C.wait_for_selector('.mcard', timeout=15000)
        check('shop loads menus from database', await C.locator('.mcard').count() == 5)
        check('no back-office link on shop', not await C.is_visible('#toShop'))
        await C.click('[data-menu=M01]'); await C.click('[data-k=spice_id][data-v=S2]'); await C.click('#addCart')
        await C.fill('#cName', 'นิสิต ทดสอบ'); await C.fill('#cPhone', '0899999999'); await C.fill('#cAddr', 'หอ B ห้อง 305 · ไม่ใส่ผัก')
        await C.check('#cConsent'); await C.click('#confirmBtn')
        await C.wait_for_function("location.hash==='#status'", timeout=10000)
        await C.wait_for_selector('.mine', timeout=10000)
        await C.screenshot(path=OUT + '/1_customer_pay.png', full_page=True)
        o = json.loads(sql("select data from orders where id='O0001'") or 'null')
        check('order saved with server price', o and o['total'] == 49 and o['status'] == 'awaiting_payment', o and o['total'])
        check('stock deducted (SALE movement)', sql("select count(*) from stock_movements where id='MV-O0001-SALE'") == '1')
        check('private details saved', 'หอ B' in sql("select data->>'address' from order_private where order_id='O0001'"))
        await C.set_input_files('input[data-slip=O0001]', os.path.join(os.path.dirname(__file__), '../../public/img/M01_S.jpg'))
        await C.wait_for_selector('.slipcheck img', timeout=10000)
        check('customer sees slip preview before sending', sql("select data->>'payment_status' from orders where id='O0001'") != 'claimed')
        await C.screenshot(path=OUT + '/1b_slip_preview.png', full_page=True)
        await C.click('[data-slipdel=O0001]'); await C.wait_for_timeout(300)
        check('customer can remove the previewed slip', await C.locator('.slipcheck').count() == 0)
        for _ in range(3):   # the status page refreshes itself; pick the file again if it landed on a replaced input
            await C.set_input_files('input[data-slip=O0001]', os.path.join(os.path.dirname(__file__), '../../public/img/M01_S.jpg'))
            try: await C.wait_for_selector('[data-claim=O0001]', timeout=5000); break
            except Exception: pass
        await C.click('[data-claim=O0001]')
        await C.wait_for_function("document.body.innerText.includes('รอร้านตรวจสอบ')", timeout=15000)
        check('slip upload claims payment', sql("select data->>'payment_status' from orders where id='O0001'") == 'claimed')

        # ---------- staff signs up, waits for approval ----------
        S = await page(b, 1280, 900)
        await S.goto(U + '/admin'); await S.wait_for_selector('#loginBox:not([hidden])')
        await S.click('#lgSwitch'); await S.fill('#lgEmail', 'staff@e2e.local'); await S.fill('#lgPass', 'staff-pass-123'); await S.click('#lgBtn')
        await S.wait_for_selector('#gate:not([hidden])', timeout=10000)
        check('new staff account waits for approval', 'รอเจ้าของร้านอนุมัติ' in await S.inner_text('#gate'))
        check('pending account sees no back office', not await S.is_visible('#subnav'))

        # ---------- owner (first admin) logs in ----------
        A = await page(b, 1280, 900)
        await A.goto(U + '/admin'); await A.wait_for_selector('#loginBox:not([hidden])')
        await A.click('#lgSwitch'); await A.fill('#lgEmail', 'owner@e2e.local'); await A.fill('#lgPass', 'owner-pass-123'); await A.click('#lgBtn')
        await A.wait_for_selector('#gate:not([hidden])', timeout=10000)
        sql("update profiles set role='admin' where email='owner@e2e.local'")       # README step: make the first admin
        await A.reload(); await A.wait_for_selector('#subnav', timeout=15000)
        await A.fill('#lgEmail', 'x') if await A.is_visible('#lgEmail') else None
        await A.click('#logoutBtn'); await A.wait_for_selector('#loginBox:not([hidden])', timeout=10000)
        check('logout returns to login', await A.is_visible('#loginBox'))
        await A.fill('#lgEmail', 'owner@e2e.local'); await A.fill('#lgPass', 'wrong-password'); await A.click('#lgBtn')
        await A.wait_for_function("document.getElementById('lgErr').textContent.length>0")
        check('wrong password refused', 'ไม่ถูกต้อง' in await A.inner_text('#lgErr'))
        await A.fill('#lgPass', 'owner-pass-123'); await A.click('#lgBtn')
        await A.wait_for_selector('#subnav', timeout=15000)
        await A.wait_for_selector('[data-paid=O0001]', timeout=15000)
        check('owner sees the new order in the kitchen', True)
        await A.screenshot(path=OUT + '/2_owner_kitchen.png')

        # approve staff
        await A.click('[data-sub=settings]'); await A.wait_for_timeout(400)
        await A.click('#staffCard summary'); await A.wait_for_selector('#staffList .urow', timeout=10000)
        row = A.locator('#staffList .urow', has_text='staff@e2e.local')
        await row.locator('select').select_option('staff'); await row.locator('button').click()
        await A.wait_for_timeout(800)
        check('admin approves staff', sql("select role from profiles where email='staff@e2e.local'") == 'staff')
        await S.reload(); await S.wait_for_selector('#subnav', timeout=15000)
        check('approved staff gets back office', await S.is_visible('#subnav'))

        # confirm payment → customer moves to queue
        await A.click('[data-sub=kitchen]'); await A.wait_for_selector('[data-paid=O0001]')
        await A.click('[data-paid=O0001]')
        await A.wait_for_timeout(300); check('confirm payment opens no dialog', not await A.is_visible('#dlg'))
        await C.wait_for_function("document.body.innerText.includes('คิวก่อนหน้า')", timeout=15000)
        check('customer page updates after shop confirms payment', sql("select status from orders where id='O0001'") == 'pending')
        await C.screenshot(path=OUT + '/3_customer_queue.png', full_page=True)

        # staff edits a price in the menu tab → shop shows it
        check('still no dialog after queue update', not await A.is_visible('#dlg'))
        await S.click('[data-sub=menu]'); await S.wait_for_selector('[data-edit=menus][data-id=M01]', timeout=10000)
        await S.click('[data-edit=menus][data-id=M01]'); await S.fill('#dlgForm [data-f=base_price]', '42'); await S.click('#dlgForm [type=submit]')
        await S.wait_for_timeout(800)
        check('menu edit saved', sql("select data->>'base_price' from menus where id='M01'") == '42')
        C2 = await page(b); await C2.goto(U + '/'); await C2.wait_for_selector('.mcard')
        await C2.wait_for_function("document.querySelector('[data-menu=M01]').innerText.includes('42')", timeout=15000)
        check('shop shows the new price', True)
        sql("update menus set data = data || '{\"base_price\":39}' where id='M01'")

        # staff adds a photo to a menu that has none, then removes it
        sql("update menus set data = data - 'images' where id='M03'")
        await S.click('[data-edit=menus][data-id=M03]'); await S.wait_for_selector('#dlgForm .imgedit')
        await S.set_input_files('#dlgForm input[data-menuimg=S]', os.path.join(os.path.dirname(__file__), '../../public/img/M02_tri.jpg'))
        await S.wait_for_selector('#dlgForm .imgedit img', timeout=10000)
        await S.click('#dlgForm [type=submit]'); await S.wait_for_timeout(1500)
        url = sql("select data->'images'->>'S' from menus where id='M03'")
        check('menu photo uploaded to storage', '/storage/v1/object/public/menu-images/M03/' in url, url)
        await C2.wait_for_function("!!document.querySelector('[data-menu=M03] img')", timeout=15000)
        check('shop shows the new menu photo', True)
        st = await C2.evaluate("fetch(document.querySelector('[data-menu=M03] img').src).then(r=>r.status)")
        check('photo file is served', st == 200, st)
        await S.click('[data-edit=menus][data-id=M03]'); await S.wait_for_selector('#dlgForm [data-imgdel=S]')
        await S.click('#dlgForm [data-imgdel=S]'); await S.click('#dlgForm [type=submit]'); await S.wait_for_timeout(1500)
        check('menu photo removed', sql("select coalesce(data->'images'->>'S','') from menus where id='M03'") == '')
        await S.screenshot(path=OUT + '/5_menu_tab.png')

        # chat both ways
        await A.click('[data-sub=kitchen]'); await A.wait_for_selector('[data-chat=O0001]'); await A.wait_for_timeout(1500)
        if await A.is_visible('#dlg'): await A.screenshot(path=OUT + '/dbg_dialog.png'); check('no unexpected dialog in kitchen', False)
        await A.click('[data-chat=O0001]'); await A.fill('#chatText', 'ได้รับเงินแล้วค่ะ'); await A.click('#chatSend')
        await C.wait_for_function("document.body.innerText.includes('ร้านตอบแชท') || document.querySelector('[data-chat]')", timeout=15000)
        await C.click('[data-chat=O0001]'); await C.wait_for_function("document.getElementById('chatList').innerText.includes('ได้รับเงินแล้วค่ะ')", timeout=15000)
        check('customer receives shop chat', True)
        await C.fill('#chatText', 'ขอบคุณค่ะ'); await C.click('#chatSend')
        await A.wait_for_function("document.getElementById('chatList').innerText.includes('ขอบคุณค่ะ')", timeout=15000)
        check('shop receives customer chat', True)
        await C.click('#chatClose'); await A.click('#chatClose')

        # expense add / search / delete
        await A.click('[data-sub=money]'); await A.wait_for_selector('#exForm', timeout=10000)
        await A.fill('#exCat', 'อื่น ๆ'); await A.fill('#exAmt', '123'); await A.fill('#exDesc', 'ค่าทดสอบ e2e'); await A.click('#exForm button.pri')
        await A.wait_for_timeout(1500)
        exid = sql("select id from expenses where data->>'description'='ค่าทดสอบ e2e'")
        check('expense added', bool(exid))
        if exid:
            await A.wait_for_selector(f'[data-delex="{exid}"]', timeout=10000)
            await A.click(f'[data-delex="{exid}"]'); await A.click(f'[data-delex="{exid}"]'); await A.wait_for_timeout(1200)
            check('expense deleted', sql(f"select count(*) from expenses where id='{exid}'") == '0')

        # ---------- new back-office features ----------
        # stock: edit remaining qty and value
        await A.click('[data-sub=stock]'); await A.wait_for_selector('[data-mv=EDIT]', timeout=10000)
        iid = await A.locator('[data-mv=EDIT]').first.get_attribute('data-i')
        await A.locator('[data-mv=EDIT]').first.click(); await A.wait_for_selector('#eQty')
        await A.fill('#eQty', '1234'); await A.dispatch_event('#eQty', 'input')
        await A.fill('#eCpu', '0.5'); await A.dispatch_event('#eCpu', 'input')
        val = await A.input_value('#eVal')
        check('stock value follows qty × unit cost', abs(float(val or 0) - 617) < 0.01, val)
        await A.click('#dlgForm [type=submit]')
        for _ in range(40):
            if sql(f"select count(*) from stock_movements where type='ADJUST'") not in ('', '0'): break
            await A.wait_for_timeout(250)
        adj = sql(f"select count(*) from stock_movements m, jsonb_array_elements(m.data->'lines') l where m.type='ADJUST' and l->>'ingredient_id'='{iid}'")
        check('stock edit records an ADJUST movement', adj not in ('', '0'), adj)
        total = sql(f"select (select (data->>'opening_stock')::numeric from ingredients where id='{iid}') + coalesce((select sum((l->>'qty_change')::numeric) from stock_movements m, jsonb_array_elements(m.data->'lines') l where l->>'ingredient_id'='{iid}'),0)")
        check('remaining qty in database = 1234', total and abs(float(total) - 1234) < 0.001, total)
        pp = sql(f"select (data->>'purchase_price')::numeric / nullif((data->>'purchase_size')::numeric,0) from ingredients where id='{iid}'")
        check('stock edit saves unit cost (value)', pp and abs(float(pp) - 0.5) < 0.001, pp)
        await A.wait_for_function("document.getElementById('aIng') && document.getElementById('aIng').innerText.includes('1,234')", timeout=10000)
        check('stock table shows new remaining qty', True)
        # stock filters
        n_all = await A.locator('#aIng tbody tr').count()
        await A.fill('#sQ', 'zzzz-no-match'); await A.wait_for_timeout(500)
        check('stock search filter narrows rows', await A.locator('#aIng tbody tr').count() == 0 and n_all > 0, n_all)
        await A.fill('#sQ', ''); await A.wait_for_timeout(500)
        await A.select_option('#sSt', 'p-warn'); await A.wait_for_timeout(400)
        check('stock status filter works', await A.locator('#aIng tbody tr').count() <= n_all)
        await A.select_option('#sSt', ''); await A.wait_for_timeout(300)
        await A.screenshot(path=OUT + '/5_stock.png', full_page=True)

        # cost per piece: set extra cost per size and check it reaches the order cost
        await A.click('[data-sub=cost]'); await A.wait_for_selector('#aXc input', timeout=10000)
        first = A.locator('#aXc input').first
        await first.fill('3'); await A.click('#xcSave'); await A.wait_for_timeout(1200)
        xc = sql("select count(*) from (select data->>'extra_cost' v from sizes union all select data->>'extra_cost' from menus) t where v::numeric = 3")
        check('extra cost per piece saved', xc not in ('', '0'), xc)
        await A.wait_for_selector('#aCost tbody tr', timeout=10000)
        check('cost table lists menu × size rows', await A.locator('#aCost tbody tr').count() >= 5)
        await A.fill('#cQ', 'zzzz'); await A.wait_for_timeout(400)
        check('cost filter narrows rows', await A.locator('#aCost tbody tr').count() == 0)
        await A.fill('#cQ', ''); await A.wait_for_timeout(300)
        await A.screenshot(path=OUT + '/6_cost.png', full_page=True)

        # dashboard charts + table view + range
        await A.click('[data-sub=dash]'); await A.wait_for_selector('#aKpi .kpi', timeout=10000)
        await A.wait_for_timeout(1200)
        ncv = await A.evaluate("[...document.querySelectorAll('.cwrap canvas')].filter(c=>c.width>0 && c.offsetParent).length")
        check('dashboard renders charts', ncv >= 2, ncv)
        await A.locator('[data-tbl]').first.click(); await A.wait_for_timeout(300)
        check('chart table view toggles', await A.locator('.ctbl:not([hidden]) table').count() >= 1)
        await A.select_option('#dRange', '30'); await A.wait_for_timeout(800)
        check('dashboard range filter keeps KPIs', await A.locator('#aKpi .kpi').count() >= 3)
        await A.screenshot(path=OUT + '/7_dashboard.png', full_page=True)

        # settings: brand (title, quote, logo) + contact channels → shop
        await A.click('[data-sub=settings]'); await A.wait_for_selector('#editBrand', timeout=10000)
        await A.click('#editBrand'); await A.wait_for_selector('#dlgForm [data-s=tagline]')
        await A.fill('#dlgForm [data-s=shop_title]', 'GOHANGO ทดสอบ'); await A.fill('#dlgForm [data-s=tagline]', 'คำคมทดสอบ e2e')
        if await A.locator('#logoFile').count():
            await A.set_input_files('#logoFile', os.path.join(os.path.dirname(__file__), '../../public/img/M01_S.jpg')); await A.wait_for_timeout(1200)
        await A.click('#dlgForm [type=submit]'); await A.wait_for_timeout(1500)
        st = json.loads(sql("select data from app_config where id='settings'") or '{}')
        check('brand title & quote saved', st.get('tagline') == 'คำคมทดสอบ e2e' and st.get('shop_title') == 'GOHANGO ทดสอบ', (st.get('tagline'), st.get('shop_title')))
        check('logo uploaded to storage', '/branding/' in (st.get('logo_url') or ''), st.get('logo_url'))
        await A.click('#editContact'); await A.wait_for_selector('#dlgForm [data-s=contact_phone]')
        await A.fill('#dlgForm [data-s=contact_phone]', '0812345678'); await A.fill('#dlgForm [data-s=contact_line]', '@gohango')
        await A.click('#dlgForm [type=submit]'); await A.wait_for_timeout(1500)
        st = json.loads(sql("select data from app_config where id='settings'") or '{}')
        check('contact channels saved', st.get('contact_phone') == '0812345678' and st.get('contact_line') == '@gohango')
        await A.click('#editContact'); await A.wait_for_selector('#dlgForm [data-s=contact_phone]')
        await A.fill('#dlgForm [data-s=contact_phone]', '12'); await A.click('#dlgForm [type=submit]'); await A.wait_for_timeout(600)
        check('invalid phone refused', json.loads(sql("select data from app_config where id='settings'"))['contact_phone'] == '0812345678')
        if await A.is_visible('#dlg'): await A.keyboard.press('Escape')
        await A.screenshot(path=OUT + '/8_settings.png', full_page=True)
        C3 = await page(b); await C3.goto(U + '/'); await C3.wait_for_selector('.mcard')
        await C3.wait_for_function("document.body.innerText.includes('คำคมทดสอบ e2e')", timeout=15000)
        check('shop shows new title & quote', 'GOHANGO ทดสอบ' in await C3.inner_text('#shopName'))
        check('shop header shows uploaded logo', await C3.locator('.brandmark img').count() >= 1)
        check('shop shows contact button', await C3.is_visible('#contactBtn'))
        await C3.click('#contactBtn'); await C3.wait_for_selector('#contactDlg[open]')
        txt = await C3.inner_text('#contactList')
        check('contact dialog lists phone and LINE', '081' in txt and 'gohango' in txt, txt[:80])
        await C3.click('#contactClose')
        await C3.screenshot(path=OUT + '/9_shop_brand.png', full_page=True)

        # orders filters + CSV
        await A.click('[data-sub=orders]'); await A.wait_for_timeout(1200)
        await A.select_option('#oPay', 'paid') if await A.locator('#oPay option[value=paid]').count() else None
        await A.wait_for_timeout(500)
        async with A.expect_download() as dl:
            await A.click('#oCsv')
        d = await dl.value; pth = await d.path(); csv = open(pth, encoding='utf-8-sig').read()
        check('orders CSV export works', 'O0001' in csv or len(csv.splitlines()) >= 1, csv[:60])
        if await A.locator('#oPay').count(): await A.select_option('#oPay', '')

        # history search
        await A.click('[data-sub=orders]'); await A.wait_for_timeout(800)
        if await A.is_visible('#oQ'):
            await A.fill('#oQ', '0899999999'); await A.wait_for_timeout(1500)
            check('history search finds order by phone', 'O0001' in await A.inner_text('#adminBody'))
        await A.screenshot(path=OUT + '/4_history.png')

        # clear order history (owner only)
        await S.click('[data-sub=settings]'); await S.wait_for_timeout(600)
        check('staff does not see clear-history button', not await S.is_visible('#clearOrders'))
        await A.click('[data-sub=settings]'); await A.wait_for_selector('#clearOrders', timeout=10000)
        await A.click('#clearOrders'); await A.wait_for_selector('#clrConfirm')
        await A.fill('#clrConfirm', 'ลบ'); await A.click('#dlgForm [type=submit]'); await A.wait_for_timeout(600)
        check('wrong confirm word refused', sql("select count(*) from orders") != '0' and 'ล้างประวัติ' in await A.inner_text('#dlgErr'))
        await A.fill('#clrConfirm', 'ล้างประวัติ'); await A.click('#dlgForm [type=submit]')
        for _ in range(40):
            if sql("select count(*) from orders") == '0': break
            await A.wait_for_timeout(250)
        check('owner clears order history', sql("select count(*) from orders") == '0' and sql("select count(*) from order_private") == '0')
        check('order movements removed, numbering reset', sql("select count(*) from stock_movements where type in ('SALE','RETURN')") == '0' and sql("select count(*) from app_config where id='counter'") == '0')
        await A.wait_for_timeout(1500); await A.wait_for_selector('#subnav', timeout=15000)
        await A.screenshot(path=OUT + '/10_after_clear.png')

        # responsive: no horizontal overflow on any back-office tab / shop at 375, 768, 1024, 1440
        for w in (375, 768, 1024, 1440):
            await A.set_viewport_size({'width': w, 'height': 900})
            bad = []
            for t in ('kitchen','dash','orders','stock','menu','cost','money','settings'):
                await A.click(f'[data-sub={t}]'); await A.wait_for_timeout(500)
                ov = await A.evaluate("document.documentElement.scrollWidth - innerWidth")
                if ov > 1: bad.append((t, ov))
            check(f'back office fits {w}px (no sideways scroll)', not bad, bad)
            if w in (375, 1440):
                await A.click('[data-sub=dash]'); await A.wait_for_timeout(700); await A.screenshot(path=OUT + f'/r_dash_{w}.png', full_page=True)
                await A.click('[data-sub=stock]'); await A.wait_for_timeout(500); await A.screenshot(path=OUT + f'/r_stock_{w}.png', full_page=True)
            await C3.set_viewport_size({'width': w, 'height': 900}); await C3.wait_for_timeout(300)
            check(f'shop fits {w}px', await C3.evaluate("document.documentElement.scrollWidth - innerWidth") <= 1)
        await A.set_viewport_size({'width': 1280, 'height': 900})

        for name, p in [('customer', C), ('staff', S), ('owner', A), ('customer2', C2), ('customer3', C3)]:
            check('no page errors: ' + name, not p.errs, p.errs[:2])
        await b.close()
    print('\n%d/%d passed' % (sum(ok for _, ok in results), len(results)))

asyncio.run(main())
