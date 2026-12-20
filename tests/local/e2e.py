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
        await A.click('#staffCard summary'); await A.wait_for_selector('#staffList .urow', timeout=10000)
        row = A.locator('#staffList .urow', has_text='staff@e2e.local')
        await row.locator('select').select_option('staff'); await row.locator('button').click()
        await A.wait_for_timeout(800)
        check('admin approves staff', sql("select role from profiles where email='staff@e2e.local'") == 'staff')
        await S.reload(); await S.wait_for_selector('#subnav', timeout=15000)
        check('approved staff gets back office', await S.is_visible('#subnav'))

        # confirm payment → customer moves to queue
        await A.click('[data-paid=O0001]')
        await C.wait_for_function("document.body.innerText.includes('คิวก่อนหน้า')", timeout=15000)
        check('customer page updates after shop confirms payment', sql("select status from orders where id='O0001'") == 'pending')
        await C.screenshot(path=OUT + '/3_customer_queue.png', full_page=True)

        # staff edits a price in the menu tab → shop shows it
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
        await A.click('[data-sub=kitchen]'); await A.wait_for_selector('[data-chat=O0001]')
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

        # history search
        await A.click('[data-sub=orders]'); await A.wait_for_timeout(800)
        if await A.is_visible('#oQ'):
            await A.fill('#oDate', ''); await A.fill('#oQ', '0899999999'); await A.wait_for_timeout(1500)
            check('history search finds order by phone', 'O0001' in await A.inner_text('#adminBody'))
        await A.screenshot(path=OUT + '/4_history.png')

        for name, p in [('customer', C), ('staff', S), ('owner', A), ('customer2', C2)]:
            check('no page errors: ' + name, not p.errs, p.errs[:2])
        await b.close()
    print('\n%d/%d passed' % (sum(ok for _, ok in results), len(results)))

asyncio.run(main())
