# GOHANGO โกฮังโก — ร้านข้าวปั้นออนไลน์

เว็บสั่งข้าวปั้นสำหรับลูกค้า (หน้าร้าน) และระบบจัดการร้าน (หลังบ้าน) ใช้ Vercel และ Supabase

| ส่วน | ใช้อะไร | หน้าที่ |
|---|---|---|
| หน้าร้าน `/` | HTML + JS ธรรมดา (บน Vercel) | เลือกเมนู ขนาด ความเผ็ด สั่งซื้อ สแกนจ่าย แนบสลิป ดูคิว แชทกับร้าน |
| หลังบ้าน `/admin` | หน้าเดียวกัน โหมดหลังบ้าน + เข้าสู่ระบบ | ออเดอร์สด ยืนยันรับเงิน สต๊อก เมนูและสูตร (รวมรูปเมนูแยกตามขนาด) ประวัติ (ค้นหาได้) กำไร/ขาดทุน ตั้งค่า อนุมัติพนักงาน |
| API `/api/orders` | Vercel Function (Node) | รับออเดอร์ใหม่ คิดราคา เช็กสต๊อก ตัดสต๊อก ออกเลขออเดอร์ (ทำที่เซิร์ฟเวอร์เท่านั้น) |
| API `/api/health` | Vercel Function | ตรวจว่าเว็บต่อฐานข้อมูลได้ (ใช้หลัง deploy ทุกครั้ง) |
| ฐานข้อมูล + ระบบสมาชิก | Supabase (Postgres + Auth + Realtime) | เก็บข้อมูลถาวร ตรวจสิทธิ์ทุกแถวด้วย Row Level Security |

---

## 1. โครงสร้างโปรเจกต์

```
public/                 ← ทุกอย่างที่เบราว์เซอร์โหลด
  index.html            หน้าร้าน
  admin.html            หลังบ้าน (มีฟอร์มเข้าสู่ระบบ/สมัคร)
  privacy.html          นโยบายความเป็นส่วนตัว (PDPA)
  css/app.css           หน้าตาทั้งหมด (สี ฟอนต์ ปุ่ม)   ← แก้ดีไซน์ที่นี่
  css/admin.css         หน้าตาเฉพาะหลังบ้าน
  js/rules.js           กฎธุรกิจ: ราคา สูตร สต๊อก เวลาเปิดปิด ← ใช้ร่วมกันทั้งหน้าเว็บและ API
  js/app.js             หน้าจอหน้าร้าน + หลังบ้าน
  js/supabase-adapter.js ตัวเชื่อม app.js ↔ Supabase
  js/admin-auth.js      เข้าสู่ระบบ / สมัคร / ออกจากระบบ / อนุมัติพนักงาน
  img/ pay_qr2.jpg      รูปเมนู และ QR รับเงิน
api/
  orders.js             POST /api/orders
  health.js             GET  /api/health
  _lib/                 ตัวช่วยของ API (ต่อฐานข้อมูล ตรวจผู้ใช้)
supabase/
  migrations/*.sql      โครงสร้างฐานข้อมูล + RLS + ฟังก์ชัน (เพิ่มไฟล์ใหม่ทุกครั้งที่เปลี่ยน)
  seed/shop-data.json   ข้อมูลตั้งต้นของร้าน (เมนู วัตถุดิบ สูตร ค่าตั้ง)
  seed/seed.sql         สร้างจาก shop-data.json ด้วย `npm run seed:sql`
scripts/
  build.mjs             รันตอน deploy: เขียน js/env.js จาก Environment Variables
  migrate.mjs           อัปเดตฐานข้อมูลอย่างปลอดภัย (ทีละไฟล์ จำว่าทำไปแล้ว)
tests/                  ชุดทดสอบ (รันอัตโนมัติบน GitHub ทุกครั้งที่ push)
.github/workflows/      CI, อัปเดตฐานข้อมูล, keep-alive + สำรองข้อมูลรายสัปดาห์
```

### ตารางในฐานข้อมูล

| ตาราง | เก็บอะไร | ใครอ่าน | ใครแก้ |
|---|---|---|---|
| `profiles` | บัญชีผู้ใช้ + สิทธิ์ (`customer` / `pending` / `staff` / `admin`) | ตัวเอง, แอดมิน | แอดมิน (เปลี่ยนสิทธิ์ตัวเองไม่ได้) |
| `app_config` | `settings` ค่าตั้งร้าน, `stock_cp` จุดสรุปสต๊อก, `counter` เลขออเดอร์ล่าสุด | ทุกคน (ยกเว้น counter) | พนักงาน |
| `menus` `fillings` `sizes` `spices` `ingredients` | เมนู ไส้ ขนาด ความเผ็ด วัตถุดิบ (+สูตรแยกขนาด) | ทุกคน | พนักงาน |
| `orders` | ออเดอร์ (รายการ ราคา สถานะ การชำระ) | เจ้าของออเดอร์, พนักงาน (ลูกค้าคนอื่นเห็นแค่สถานะคิวผ่าน `queue_public()`) | API, พนักงาน |
| `order_private` → `orders` | ชื่อ เบอร์ ที่อยู่ หมายเหตุ | เจ้าของออเดอร์, พนักงาน | API, พนักงาน |
| `order_slips` → `orders` | รูปสลิป | เจ้าของออเดอร์, พนักงาน | เจ้าของ (ตอนรอชำระเงิน), พนักงาน |
| `chat_messages` → `orders` | แชทต่อออเดอร์ | เจ้าของออเดอร์, พนักงาน | เจ้าของ (ในนามลูกค้า), พนักงาน (ในนามร้าน) |
| `stock_movements` → `orders` | รับเข้า/ตัดขาย/คืน/ของเสีย/ปรับยอด | ทุกคน (ใช้คำนวณของคงเหลือ) | API, พนักงาน |
| `expenses` | ค่าใช้จ่าย | พนักงาน | พนักงาน |
| Storage bucket `menu-images` | รูปเมนูที่อัปโหลดจากหลังบ้าน (`menus.data.images.{ขนาด}` เก็บลิงก์รูป) | ทุกคน (รูปสาธารณะ) | พนักงาน |

ฟังก์ชันในฐานข้อมูล: `commit_order` (API เท่านั้น — ล็อกทีละออเดอร์ เช็กสต๊อก ออกเลข ตัดสต๊อก), `claim_payment`, `cancel_my_order`, `customer_touch_order` (ลูกค้า), `patch_doc` (แก้บางช่อง ตามสิทธิ์ RLS), `queue_public`

---

## 2. สิ่งที่ต้องมี (ฟรีทั้งหมด)

1. บัญชี **GitHub** — เก็บโค้ด
2. บัญชี **Supabase** — สร้าง 2 โปรเจกต์: `gohango-dev` (ทดสอบ) และ `gohango-prod` (ร้านจริง) · แพ็กเกจฟรีมีได้ 2 โปรเจกต์พอดี
3. บัญชี **Vercel** (สมัครด้วย GitHub) — เว็บ + API

> ข้อจำกัดของแพ็กเกจฟรีที่ควรรู้
> - **Supabase Free** จะหยุดโปรเจกต์ชั่วคราวถ้าไม่มีการใช้งาน 7 วัน (กด Resume ได้) — workflow `keepalive-backup.yml` เรียก `/api/health` ทุก 2 วันเพื่อกันไว้ แพ็กเกจฟรีไม่มีสำรองข้อมูลอัตโนมัติ workflow เดียวกันจึงสำรองให้ทุกสัปดาห์
> - **Vercel Hobby** มีไว้สำหรับใช้งานส่วนตัวที่ไม่ใช่เชิงพาณิชย์ ใช้เป็นโปรเจกต์วิชา/ทดลองได้ ถ้าเริ่มขายจริงต่อเนื่อง ควรพิจารณา Vercel Pro หรือย้ายไปโฮสต์ที่อนุญาตการค้าในแพ็กเกจฟรี
> - อีเมลระบบของ Supabase (ยืนยันอีเมล/ลืมรหัสผ่าน) ส่งได้เฉพาะอีเมลที่อยู่ในทีม Supabase และชั่วโมงละไม่กี่ฉบับ ดูข้อ 4.4

---

## 3. ตัวแปรสภาพแวดล้อม (Environment Variables)

| ชื่อ | เป็นความลับ? | หาได้ที่ | ใช้ที่ |
|---|---|---|---|
| `SUPABASE_URL` | ไม่ | Supabase → Project Settings → API (Data API) → Project URL | เบราว์เซอร์ + API |
| `SUPABASE_ANON_KEY` | ไม่ (ป้องกันด้วย RLS) | Supabase → Project Settings → API Keys → `anon` / publishable key | เบราว์เซอร์ + API |
| `DATABASE_URL` | **ใช่** | Supabase → ปุ่ม **Connect** → Connection string → **Transaction pooler** (พอร์ต 6543) ใส่รหัสผ่านฐานข้อมูลแทน `[YOUR-PASSWORD]` | API เท่านั้น |

- **ห้าม** ใส่ `service_role` / secret key ในตัวแปรใด ๆ ของโปรเจกต์นี้ (`build.mjs` จะหยุด build ถ้าเผลอใส่เป็น anon key) — ระบบนี้ไม่ต้องใช้ key นั้นเลย
- รหัสผ่านผู้ใช้เก็บโดย Supabase Auth แบบเข้ารหัส (bcrypt) ไม่มีที่ไหนเก็บเป็นข้อความธรรมดา
- ไฟล์ `.env*` ถูกกันไม่ให้ขึ้น GitHub แล้ว (`.gitignore`)

---

## 4. ติดตั้งครั้งแรก (ทำทีละขั้น)

### 4.1 เอาโค้ดขึ้น GitHub
1. สร้าง repository ใหม่ชื่อ `gohango` แบบ **Private**
2. อัปโหลดไฟล์ทั้งหมดในโฟลเดอร์นี้ (ยกเว้น `node_modules`) แล้ว commit ไปที่ branch `main`
3. สร้าง branch `dev` จาก `main` (ใช้ทดสอบก่อนขึ้นร้านจริง)

### 4.2 สร้างฐานข้อมูล Supabase (ทำกับทั้ง dev และ prod)
1. New project → ตั้งชื่อ (`gohango-dev` / `gohango-prod`) → Region **Singapore** → ตั้งรหัสผ่านฐานข้อมูลแล้วจดเก็บไว้
2. สร้างตาราง: เลือกทางใดทางหนึ่ง
   - **ทาง A (ง่ายสุด):** SQL Editor → วางเนื้อหาไฟล์ใน `supabase/migrations/` **ทีละไฟล์ตามลำดับชื่อ** (`…0100_init.sql` แล้ว `…0200_menu_images.sql`) → Run ทีละไฟล์ แล้ววาง `supabase/seed/seed.sql` → Run
   - **ทาง B:** ใส่ GitHub secrets ตามข้อ 4.5 แล้วไปที่ GitHub → Actions → **Database migrate** → Run workflow (target `dev` หรือ `prod`, ติ๊ก seed)

### 4.3 ตั้งค่า Auth ใน Supabase (ทั้ง dev และ prod)
1. Authentication → Sign In / Providers → เปิด **Allow anonymous sign-ins** (ลูกค้าสั่งได้โดยไม่ต้องสมัคร)
2. Authentication → Rate Limits → เพิ่ม **anonymous sign-ins** จาก 30 เป็นประมาณ 300 ต่อชั่วโมง (นิสิตที่ใช้ Wi-Fi มหาวิทยาลัยมักใช้ IP เดียวกัน)
3. Authentication → URL Configuration → **Site URL** = URL เว็บ (เช่น `https://gohango.vercel.app`) และเพิ่ม `https://*.vercel.app/admin` ใน Redirect URLs

### 4.4 อีเมลยืนยันตัวตน
อีเมลของ Supabase ส่งได้เฉพาะสมาชิกทีม Supabase เลือกได้ 1 ทาง:
- **แนะนำสำหรับร้านเล็ก:** Authentication → Sign In / Providers → Email → ปิด **Confirm email** — ยังปลอดภัยเพราะบัญชีที่สมัครใหม่เป็น "รออนุมัติ" และใช้หลังบ้านไม่ได้จนแอดมินอนุมัติ
- หรือตั้ง **Custom SMTP** (Authentication → Emails → SMTP Settings) เช่น Brevo/Resend แผนฟรี เพื่อส่งอีเมลยืนยันและลืมรหัสผ่านได้จริง

### 4.5 เชื่อม Vercel
1. Vercel → Add New → Project → Import repository `gohango` (Framework Preset: **Other**, ไม่ต้องแก้ Build/Output — อ่านจาก `vercel.json`)
2. Settings → Environment Variables ใส่ 3 ตัวในข้อ 3 **แยกตามสภาพแวดล้อม**
   - เลือก **Production** → ใช้ค่าของ `gohango-prod`
   - เลือก **Preview** และ **Development** → ใช้ค่าของ `gohango-dev`
3. Deploy → เปิด `https://<ชื่อโปรเจกต์>.vercel.app/api/health` ต้องเห็น `"ok": true`
4. (สำหรับ workflow สำรองข้อมูล/อัปเดตฐานข้อมูล) GitHub repo → Settings → Secrets and variables → Actions
   - Secrets: `PROD_DATABASE_URL`, `DEV_DATABASE_URL` = connection string แบบ **Session pooler** (พอร์ต 5432)
   - Variables: `PROD_URL` = `https://<ชื่อโปรเจกต์>.vercel.app`

### 4.6 สร้างบัญชีเจ้าของร้าน (แอดมินคนแรก)
1. เปิด `https://<เว็บ>/admin` → **สมัครบัญชีพนักงาน** ด้วยอีเมลเจ้าของร้าน (จะขึ้นว่ารออนุมัติ)
2. Supabase (prod) → SQL Editor → รัน
   ```sql
   update public.profiles set role = 'admin' where email = 'อีเมลเจ้าของร้าน';
   ```
3. โหลดหน้า `/admin` ใหม่ → เข้าหลังบ้านได้ · พนักงานคนอื่นสมัครเอง แล้วแอดมินอนุมัติที่การ์ด **บัญชีผู้ใช้หลังบ้าน** (ไม่ต้องใช้ SQL อีก)

### 4.7 ตรวจก่อนเปิดร้าน (ทำบน URL จริง)
- [ ] `/api/health` ขึ้น `"ok": true`
- [ ] เปิดหน้าร้านบนมือถือ → สั่ง 1 ออเดอร์ → ได้หน้า QR → แนบสลิป
- [ ] หลังบ้านเห็นออเดอร์ + สลิป (มีเสียงแจ้งเตือนถ้าเปิดเสียง) → กดยืนยันรับเงิน → หน้าลูกค้าเปลี่ยนเป็นรอคิวเอง
- [ ] แท็บสต๊อกลดลงตามสูตร · แชทไป-กลับได้
- [ ] แก้ราคาเมนูในหลังบ้าน → หน้าร้านเปลี่ยนตาม
- [ ] เปิด `/admin` ในหน้าต่างไม่ระบุตัวตน → ต้องเจอหน้าเข้าสู่ระบบ ไม่เห็นข้อมูลร้าน
- [ ] ล้างออเดอร์ทดสอบก่อนเปิดร้านจริง (Supabase prod → SQL Editor — ลบเฉพาะออเดอร์และการตัด/คืนสต๊อกของออเดอร์ ไม่แตะเมนูและสต๊อกที่รับเข้า):
  ```sql
  delete from public.stock_movements where ref_order_id is not null;
  delete from public.orders;            -- ลบชื่อ/ที่อยู่ สลิป แชท ของออเดอร์ไปด้วย
  delete from public.app_config where id in ('counter', 'stock_cp');
  ```

---

## 5. การพัฒนาต่อ (ไม่ต้องเริ่มใหม่ทุกครั้ง)

### 5.1 ขั้นตอนทุกครั้งที่แก้เว็บ
```
แก้โค้ดบน branch dev  →  push  →  GitHub CI ทดสอบอัตโนมัติ
      →  Vercel สร้าง Preview (ใช้ฐานข้อมูล dev) ที่ URL ประจำ branch:
         https://<โปรเจกต์>-git-dev-<ชื่อบัญชี>.vercel.app
      →  ลองใช้จนพอใจ  →  เปิด Pull Request dev → main  →  Merge
      →  Vercel deploy ขึ้น Production อัตโนมัติ (URL เดิม ไม่เปลี่ยน)
```
- URL ร้านจริง (`<โปรเจกต์>.vercel.app` หรือโดเมนของตัวเอง) **ไม่เปลี่ยน** ไม่ว่าจะ deploy กี่ครั้ง
- การ deploy เปลี่ยนแค่ไฟล์เว็บ ข้อมูลในฐานข้อมูลอยู่ที่ Supabase จึงไม่หาย

### 5.2 อยากแก้อะไร แก้ที่ไหน
| อยากแก้ | ไฟล์ |
|---|---|
| สี ฟอนต์ ขนาดปุ่ม | `public/css/app.css` (ตัวแปรสีอยู่บนสุด `--nori` = สีหลัก) |
| ข้อความ/ป้ายบนหน้าร้าน | `public/index.html` หรือส่วน `renderShop` ใน `public/js/app.js` |
| วิธีคิดราคา ค่าส่ง สูตร เวลาเปิดปิด | `public/js/rules.js` (API ใช้ไฟล์เดียวกัน ราคาไม่มีวันไม่ตรงกัน) |
| การรับออเดอร์ฝั่งเซิร์ฟเวอร์ | `api/orders.js` |
| เมนู ราคา สูตร วัตถุดิบ เวลาเปิด ค่าส่ง QR | **ไม่ต้องแก้โค้ด** — แก้ในหลังบ้าน |
| รูปอาหาร | **ไม่ต้องแก้โค้ด** — หลังบ้าน → เมนูและสูตร → แก้ไข → ส่วน "รูปเมนู" เลือกรูปแยกตามขนาด (ย่อรูปอัตโนมัติ, ลบรูปเก่าออกจาก Storage ให้เอง) |
| เพิ่มตาราง/คอลัมน์/สิทธิ์ | สร้างไฟล์ใหม่ใน `supabase/migrations/` (ข้อ 5.3) |

### 5.3 การแก้ฐานข้อมูลโดยข้อมูลไม่หาย
1. **อย่าแก้ไฟล์ migration ที่ใช้ไปแล้ว** ให้สร้างไฟล์ใหม่ ตั้งชื่อขึ้นต้นด้วยวันเวลา เช่น `supabase/migrations/20270115090000_add_coupon.sql`
2. เขียนแบบ "เพิ่ม" เท่านั้น เช่น `alter table ... add column if not exists ...`, `create table if not exists ...`
3. ห้าม `drop table` / `drop column` / `truncate` (`migrate.mjs` จะไม่ยอมรันถ้าเจอ จนกว่าจะสั่ง `--allow-destructive`)
4. Actions → **Database migrate** → target `dev` → ทดสอบบน Preview → แล้วค่อยรันกับ `prod`
5. แต่ละไฟล์รันในทรานแซกชันเดียว ถ้าพังกลางทาง จะไม่มีอะไรเปลี่ยน

### 5.4 ย้อนกลับเมื่อเวอร์ชันใหม่มีปัญหา
- **เร็วที่สุด (ไม่กี่วินาที):** Vercel → Project → Deployments → เลือก deployment ก่อนหน้า → ⋯ → **Instant Rollback** (แพ็กเกจ Hobby ย้อนได้ 1 เวอร์ชันก่อนหน้า)
- **ย้อนไปไกลกว่านั้น:** GitHub → เปิด commit ที่มีปัญหา → **Revert** → merge เข้า `main` → Vercel deploy เวอร์ชันเดิมให้อัตโนมัติ หรือใน Deployments เลือก deployment เก่า → ⋯ → **Promote to Production** (ถ้าแพ็กเกจรองรับ)
- **ข้อมูล:** การ rollback เว็บไม่แตะฐานข้อมูล ถ้าจำเป็นต้องกู้ข้อมูล ใช้ไฟล์สำรองจาก Actions → Keep alive + backup → Artifacts

---

## 6. รันและทดสอบบนเครื่องตัวเอง (สำหรับนักพัฒนา)
```bash
npm install
cp .env.example .env.local      # ใส่ค่าของ gohango-dev
npm run build                   # สร้าง public/js/env.js
npx vercel dev                  # เปิดเว็บ + API ที่ http://localhost:3000
npm test                        # ทดสอบกฎธุรกิจ
```
ชุดทดสอบเต็ม (ฐานข้อมูล + API + RLS) รันอัตโนมัติใน GitHub Actions (`ci.yml`) โดยใช้ Postgres ชั่วคราว ดูวิธีรันเองใน `.github/workflows/ci.yml`

## 7. ความปลอดภัยโดยสรุป
- ทุกตารางเปิด **Row Level Security** — ลูกค้าเห็นได้เฉพาะออเดอร์/แชท/สลิปของตัวเอง พนักงานที่ "รออนุมัติ" ไม่เห็นอะไรในหลังบ้าน
- ราคาและสต๊อกคำนวณที่เซิร์ฟเวอร์ (`/api/orders` + `commit_order`) ลูกค้าแก้ราคาจากเบราว์เซอร์ไม่ได้
- ลูกค้าแก้ออเดอร์ได้เฉพาะ: แนบสลิป, ยกเลิกเองตอนยังไม่จ่าย, เวลาอ่านแชท (ผ่านฟังก์ชันที่ตรวจสิทธิ์)
- ความลับ (`DATABASE_URL`) อยู่ใน Vercel/GitHub Secrets เท่านั้น
