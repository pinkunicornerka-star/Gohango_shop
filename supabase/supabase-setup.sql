-- ============================================================
-- GOHANGO: สร้างฐานข้อมูลทั้งหมดใน Supabase (วางใน SQL Editor แล้วกด Run ครั้งเดียว)
-- ใช้กับโปรเจกต์ Supabase ที่ยังว่างเท่านั้น (ทำกับ gohango-prod และ gohango-dev อย่างละครั้ง)
-- รวม: 1) ตาราง + สิทธิ์ (RLS) + ฟังก์ชัน  2) ที่เก็บรูปเมนู  3) ข้อมูลตั้งต้นของร้าน
-- ทั้งหมดอยู่ในทรานแซกชันเดียว: ถ้ามีข้อผิดพลาดจะไม่สร้างอะไรค้างไว้
-- ============================================================
begin;

-- ---------- 1) supabase/migrations/20261220000100_init.sql ----------
-- GOHANGO database — first migration.
-- Rule for future changes: add NEW migration files, never edit an applied one,
-- and never DROP tables/columns that hold shop data (see README "การแก้ไขฐานข้อมูล").

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- accounts
-- One row per login (customers are anonymous logins, staff use email+password).
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  role        text not null default 'customer' check (role in ('customer','pending','staff','admin')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on column public.profiles.role is 'customer = anonymous shopper, pending = signed up for back office and waiting for approval, staff/admin = back office';

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, role)
  values (new.id, new.email, case when coalesce(new.is_anonymous, false) then 'customer' else 'pending' end)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('staff','admin'))
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
$$;

-- ---------------------------------------------------------------- shop settings
-- 'settings' = shop settings, 'stock_cp' = stock checkpoint, 'counter' = last order number
create table if not exists public.app_config (
  id          text primary key,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- catalog
-- Each item keeps its flexible fields (recipes, per-size recipes, images…) in `data`;
-- frequently used fields are exposed as typed columns for searching/sorting.
create table if not exists public.ingredients (
  id          text primary key check (id ~ '^[A-Za-z0-9_-]+$'),
  data        jsonb not null default '{}'::jsonb,
  name        text generated always as (data->>'name') stored,
  active      boolean generated always as (coalesce(data->>'active','Y') in ('Y','yes','true')) stored,
  updated_at  timestamptz not null default now()
);
create table if not exists public.menus (
  id          text primary key check (id ~ '^[A-Za-z0-9_-]+$'),
  data        jsonb not null default '{}'::jsonb,
  name        text generated always as (data->>'name_th') stored,
  active      boolean generated always as (coalesce(data->>'active','Y') in ('Y','yes','true')) stored,
  updated_at  timestamptz not null default now()
);
create table if not exists public.fillings (like public.menus including all);
create table if not exists public.sizes    (like public.menus including all);
create table if not exists public.spices   (like public.menus including all);

-- ---------------------------------------------------------------- orders
create table if not exists public.orders (
  id          text primary key check (id ~ '^O[0-9]{4,}$'),
  data        jsonb not null,
  uid         uuid generated always as ((data->>'uid')::uuid) stored,
  status      text generated always as (data->>'status') stored,
  created_at  bigint generated always as ((data->>'created_at')::bigint) stored,
  updated_at  timestamptz not null default now()
);
create index if not exists orders_uid_idx on public.orders(uid);
create index if not exists orders_created_idx on public.orders(created_at);
create index if not exists orders_status_idx on public.orders(status);

-- name / phone / address — only the customer and staff can read
create table if not exists public.order_private (
  order_id    text primary key references public.orders(id) on delete cascade,
  uid         uuid not null,
  data        jsonb not null,
  updated_at  timestamptz not null default now()
);
create index if not exists order_private_uid_idx on public.order_private(uid);

create table if not exists public.order_slips (
  order_id    text primary key references public.orders(id) on delete cascade,
  uid         uuid not null,
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  constraint slip_size check (length(data->>'data') < 300000)
);

create table if not exists public.chat_messages (
  id          text primary key default gen_random_uuid()::text,
  order_id    text not null references public.orders(id) on delete cascade,
  uid         uuid not null,              -- the customer who owns the order
  data        jsonb not null,             -- {from:'customer'|'shop', text, img, at}
  at          bigint generated always as ((data->>'at')::bigint) stored,
  updated_at  timestamptz not null default now(),
  constraint chat_from check (data->>'from' in ('customer','shop')),
  constraint chat_size check (length(coalesce(data->>'text','')) <= 500 and length(coalesce(data->>'img','')) < 300000)
);
create index if not exists chat_order_idx on public.chat_messages(order_id, at);

-- ---------------------------------------------------------------- stock & money
create table if not exists public.stock_movements (
  id            text primary key,
  data          jsonb not null,             -- {type, created_at, ref_id, note, lines:[{ingredient_id, qty_change, unit_cost}]}
  type          text generated always as (data->>'type') stored,
  created_at    bigint generated always as ((data->>'created_at')::bigint) stored,
  ref_order_id  text generated always as (case when data->>'type' in ('SALE','RETURN') then data->>'ref_id' end) stored
                references public.orders(id),
  updated_at    timestamptz not null default now(),
  constraint mv_type check (data->>'type' in ('IN','SALE','RETURN','WASTE','ADJUST'))
);
create index if not exists mv_created_idx on public.stock_movements(created_at);

create table if not exists public.expenses (
  id          text primary key default gen_random_uuid()::text,
  data        jsonb not null,
  date        text generated always as (data->>'date') stored,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- updated_at
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
do $$ declare t text; begin
  foreach t in array array['profiles','app_config','ingredients','menus','fillings','sizes','spices','orders','order_private','order_slips','chat_messages','stock_movements','expenses'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.touch_updated_at()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- row level security
alter table public.profiles        enable row level security;
alter table public.app_config      enable row level security;
alter table public.ingredients     enable row level security;
alter table public.menus           enable row level security;
alter table public.fillings        enable row level security;
alter table public.sizes           enable row level security;
alter table public.spices          enable row level security;
alter table public.orders          enable row level security;
alter table public.order_private   enable row level security;
alter table public.order_slips     enable row level security;
alter table public.chat_messages   enable row level security;
alter table public.stock_movements enable row level security;
alter table public.expenses        enable row level security;

-- profiles: you see yourself; admins see and manage everyone (but cannot change their own role)
create policy profiles_select on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
create policy profiles_admin_update on public.profiles for update to authenticated
  using (public.is_admin() and id <> auth.uid()) with check (public.is_admin() and id <> auth.uid());

-- shop settings: everyone reads settings + stock checkpoint; staff writes; the order counter is server-only
create policy config_read on public.app_config for select to anon, authenticated using (id in ('settings','stock_cp') or public.is_staff());
create policy config_staff_write on public.app_config for all to authenticated
  using (public.is_staff() and id in ('settings','stock_cp')) with check (public.is_staff() and id in ('settings','stock_cp'));

-- catalog: public menu, staff edits
do $$ declare t text; begin
  foreach t in array array['ingredients','menus','fillings','sizes','spices'] loop
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t||'_read', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())', t||'_staff_write', t);
  end loop;
end $$;

-- orders: customers read their own (others only through queue_public()); new orders come from the API; staff manage all
create policy orders_read on public.orders for select to authenticated using (uid = auth.uid() or public.is_staff());
create policy orders_staff_write on public.orders for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy private_read on public.order_private for select to authenticated using (uid = auth.uid() or public.is_staff());
create policy private_staff_write on public.order_private for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy slips_read on public.order_slips for select to authenticated using (uid = auth.uid() or public.is_staff());
create policy slips_insert_own on public.order_slips for insert to authenticated
  with check (uid = auth.uid() and exists (select 1 from public.orders o where o.id = order_id and o.uid = auth.uid() and o.status = 'awaiting_payment'));
create policy slips_update_own on public.order_slips for update to authenticated
  using (uid = auth.uid() and exists (select 1 from public.orders o where o.id = order_id and o.status = 'awaiting_payment' and o.data->>'payment_status' = 'unpaid'))
  with check (uid = auth.uid());
create policy slips_staff on public.order_slips for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy chat_read on public.chat_messages for select to authenticated using (uid = auth.uid() or public.is_staff());
create policy chat_insert_customer on public.chat_messages for insert to authenticated
  with check (uid = auth.uid() and data->>'from' = 'customer' and exists (select 1 from public.orders o where o.id = order_id and o.uid = auth.uid()));
create policy chat_insert_shop on public.chat_messages for insert to authenticated
  with check (public.is_staff() and data->>'from' = 'shop' and exists (select 1 from public.orders o where o.id = order_id and o.uid = chat_messages.uid));

-- stock movements: readable for the live stock shown on the menu; only staff (and the order API) write
create policy mv_read on public.stock_movements for select to anon, authenticated using (true);
create policy mv_staff_write on public.stock_movements for all to authenticated using (public.is_staff()) with check (public.is_staff());

create policy expenses_staff on public.expenses for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- ---------------------------------------------------------------- functions the app calls
-- Queue for the shop page without anyone's items or identity.
create or replace function public.queue_public(p_since bigint)
returns table (id text, status text, created_at bigint, queued_at bigint, updated_at bigint)
language sql stable security definer set search_path = public as $$
  select o.id, o.status, o.created_at, nullif(o.data->>'queued_at','')::bigint, nullif(o.data->>'updated_at','')::bigint
  from public.orders o where o.created_at >= p_since
$$;

-- Generic partial update ({...data, ...patch}). Runs with the caller's rights, so RLS decides.
create or replace function public.patch_doc(p_table text, p_id text, p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare r jsonb;
begin
  if p_table not in ('app_config','ingredients','menus','fillings','sizes','spices','orders','stock_movements','expenses') then
    raise exception 'table not allowed';
  end if;
  execute format('update public.%I set data = data || $1 where id = $2 returning data', p_table) into r using p_patch, p_id;
  if r is null then raise exception 'not found or not allowed' using errcode = 'P0002'; end if;
  return r;
end $$;

-- Customer: mark slip sent (needs a slip row first).
create or replace function public.claim_payment(p_order text) returns void
language plpgsql security definer set search_path = public as $$
declare o record; now_ms bigint := (extract(epoch from clock_timestamp())*1000)::bigint;
begin
  select * into o from public.orders where id = p_order for update;
  if o is null or o.uid is distinct from auth.uid() then raise exception 'ไม่พบออเดอร์นี้'; end if;
  if o.status <> 'awaiting_payment' or o.data->>'payment_status' <> 'unpaid' then raise exception 'ออเดอร์นี้ส่งสลิปแล้ว'; end if;
  if not exists (select 1 from public.order_slips where order_id = p_order) then raise exception 'กรุณาแนบสลิปก่อน'; end if;
  update public.orders set data = data || jsonb_build_object('payment_status','claimed','has_slip',true,'payment_claimed_at',now_ms,'updated_at',now_ms)
  where id = p_order;
end $$;

-- Customer: cancel own order while it is still unpaid; returns stock.
create or replace function public.cancel_my_order(p_order text) returns void
language plpgsql security definer set search_path = public as $$
declare o record; s jsonb; sale jsonb; now_ms bigint := (extract(epoch from clock_timestamp())*1000)::bigint; patch jsonb;
begin
  select * into o from public.orders where id = p_order for update;
  if o is null or o.uid is distinct from auth.uid() then raise exception 'ไม่พบออเดอร์นี้'; end if;
  if o.status <> 'awaiting_payment' or o.data->>'payment_status' <> 'unpaid' then raise exception 'ออเดอร์นี้ยกเลิกเองไม่ได้แล้ว กรุณาทักแชทร้าน'; end if;
  patch := jsonb_build_object('status','cancelled','cancelled_at',now_ms,'cancelled_by','customer','updated_at',now_ms);
  select data into s from public.app_config where id = 'settings';
  if coalesce((o.data->>'stock_deducted')::boolean,false) and not coalesce((o.data->>'stock_returned')::boolean,false)
     and coalesce(s->>'restore_stock_on_cancel','true') in ('true','Y','yes') then
    select data into sale from public.stock_movements where id = 'MV-'||p_order||'-SALE';
    if sale is not null then
      insert into public.stock_movements (id, data) values ('MV-'||p_order||'-RETURN', jsonb_build_object(
        'created_at', now_ms, 'type','RETURN', 'ref_id', p_order, 'note','คืนวัตถุดิบจากออเดอร์ที่ลูกค้ายกเลิก',
        'lines', (select coalesce(jsonb_agg(l || jsonb_build_object('qty_change', -((l->>'qty_change')::numeric))), '[]'::jsonb)
                  from jsonb_array_elements(sale->'lines') l)))
      on conflict (id) do nothing;
      patch := patch || jsonb_build_object('stock_returned', true);
    end if;
  end if;
  update public.orders set data = data || patch where id = p_order;
end $$;

-- Customer: chat read/unread timestamps on own order (only these two fields).
create or replace function public.customer_touch_order(p_order text, p_patch jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare k text; clean jsonb := '{}'::jsonb;
begin
  for k in select jsonb_object_keys(p_patch) loop
    if k not in ('chat_c_at','cust_seen_at') then raise exception 'field not allowed'; end if;
    clean := clean || jsonb_build_object(k, (p_patch->>k)::bigint);
  end loop;
  update public.orders set data = data || clean where id = p_order and uid = auth.uid();
  if not found then raise exception 'ไม่พบออเดอร์นี้'; end if;
end $$;

-- Order API (server only): atomically check stock and create the order.
-- p_order: full order JSON (without id), p_private: {customer_name, phone, address, note, created_at},
-- p_need: {ingredient_id: qty}, p_lines: movement lines, p_block: refuse when stock is short.
create or replace function public.commit_order(p_uid uuid, p_order jsonb, p_private jsonb, p_need jsonb, p_lines jsonb, p_block boolean, p_statuses text[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cp jsonb; cp_at bigint; seq int; oid text; q int; now_ms bigint := (p_order->>'created_at')::bigint;
  short text; deduct boolean := coalesce((p_order->>'stock_deducted')::boolean, true);
begin
  perform pg_advisory_xact_lock(7342001);   -- one order at a time
  select data into cp from public.app_config where id = 'stock_cp';
  cp_at := coalesce((cp->>'at')::bigint, 0);
  if p_block then
    with cur as (
      select i.id, i.name,
        coalesce((cp->'stock'->>i.id)::numeric, (i.data->>'opening_stock')::numeric, 0)
        + coalesce((select sum((l->>'qty_change')::numeric) from public.stock_movements m, jsonb_array_elements(m.data->'lines') l
                    where l->>'ingredient_id' = i.id and (cp is null or not (cp->'stock' ? i.id) or m.created_at > cp_at)), 0) as stock
      from public.ingredients i where p_need ? i.id)
    select string_agg(cur.name, ', ') into short from cur where (p_need->>cur.id)::numeric > cur.stock + 1e-9;
    if short is not null then raise exception 'วัตถุดิบไม่พอ: % กรุณาแก้ไขตะกร้า', short using errcode = 'P0001'; end if;
  end if;
  select count(*) into q from public.orders where status = any(p_statuses);
  select greatest(coalesce((select (data->>'order_seq')::int from public.app_config where id = 'counter'), 0),
                  coalesce((select max(substring(id from 2)::int) from public.orders), 0)) + 1 into seq;
  oid := 'O' || lpad(seq::text, 4, '0');
  insert into public.orders (id, data) values (oid, p_order || jsonb_build_object('uid', p_uid, 'queue_ahead', q));
  insert into public.order_private (order_id, uid, data) values (oid, p_uid, p_private);
  if deduct and jsonb_array_length(p_lines) > 0 then
    insert into public.stock_movements (id, data) values ('MV-'||oid||'-SALE', jsonb_build_object(
      'created_at', now_ms, 'type','SALE', 'ref_id', oid, 'note','ตัดสต๊อกอัตโนมัติเมื่อยืนยันออเดอร์', 'lines', p_lines));
  end if;
  insert into public.app_config (id, data) values ('counter', jsonb_build_object('order_seq', seq))
    on conflict (id) do update set data = excluded.data;
  return jsonb_build_object('id', oid, 'queue_ahead', q);
end $$;

-- who may call what
revoke all on function public.commit_order(uuid, jsonb, jsonb, jsonb, jsonb, boolean, text[]) from public, anon, authenticated;
revoke all on function public.claim_payment(text) from public, anon;
revoke all on function public.cancel_my_order(text) from public, anon;
revoke all on function public.customer_touch_order(text, jsonb) from public, anon;
revoke all on function public.patch_doc(text, text, jsonb) from public, anon;
grant execute on function public.claim_payment(text), public.cancel_my_order(text), public.customer_touch_order(text, jsonb),
  public.patch_doc(text, text, jsonb), public.queue_public(bigint), public.is_staff(), public.is_admin() to authenticated;
grant execute on function public.queue_public(bigint) to anon;

-- ---------------------------------------------------------------- realtime
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.app_config, public.ingredients, public.menus, public.fillings,
      public.sizes, public.spices, public.orders, public.order_private, public.chat_messages, public.stock_movements, public.expenses, public.profiles;
  end if;
end $$;

-- ---------- 2) supabase/migrations/20261220000200_menu_images.sql ----------
-- Menu photos: a public Supabase Storage bucket. Everyone can view the photos;
-- only staff can upload, replace or delete them (edited in the back office → เมนูและสูตร → แก้ไข).
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage schema not found — skipping menu image bucket';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('menu-images', 'menu-images', true, 1048576, array['image/jpeg','image/png','image/webp'])
  on conflict (id) do nothing;

  execute 'drop policy if exists "menu images: staff read" on storage.objects';
  execute 'drop policy if exists "menu images: staff upload" on storage.objects';
  execute 'drop policy if exists "menu images: staff update" on storage.objects';
  execute 'drop policy if exists "menu images: staff delete" on storage.objects';
  execute $p$create policy "menu images: staff read" on storage.objects for select to authenticated
           using (bucket_id = 'menu-images' and public.is_staff())$p$;
  execute $p$create policy "menu images: staff upload" on storage.objects for insert to authenticated
           with check (bucket_id = 'menu-images' and public.is_staff())$p$;
  execute $p$create policy "menu images: staff update" on storage.objects for update to authenticated
           using (bucket_id = 'menu-images' and public.is_staff()) with check (bucket_id = 'menu-images' and public.is_staff())$p$;
  execute $p$create policy "menu images: staff delete" on storage.objects for delete to authenticated
           using (bucket_id = 'menu-images' and public.is_staff())$p$;
end $$;

-- ---------- 2b) supabase/migrations/20261220000300_grants.sql ----------
-- Table access for the website. Newer Supabase projects no longer give the API roles
-- access to new tables automatically, so we grant it here. Row Level Security still
-- decides WHICH rows each person may see or change (see the init migration).
grant usage on schema public to anon, authenticated;

-- signed-out visitors: menu, settings, stock (read only)
grant select on public.app_config, public.ingredients, public.menus, public.fillings,
  public.sizes, public.spices, public.stock_movements to anon;

-- signed-in users (customers + staff): RLS policies limit every row
grant select, insert, update, delete on public.app_config, public.ingredients, public.menus, public.fillings,
  public.sizes, public.spices, public.orders, public.order_private, public.order_slips, public.chat_messages,
  public.stock_movements, public.expenses to authenticated;
grant select, update on public.profiles to authenticated;

-- functions the website calls (commit_order stays server-only)
grant execute on function public.queue_public(bigint) to anon, authenticated;
grant execute on function public.is_staff(), public.is_admin(), public.claim_payment(text), public.cancel_my_order(text),
  public.customer_touch_order(text, jsonb), public.patch_doc(text, text, jsonb) to authenticated;

-- ---------- 2c) supabase/migrations/20261224000100_clear_orders.sql ----------
-- Owner-only: clear order history (for the testing period, before the shop opens for real).
-- Removes orders and everything attached to them (customer details, slips, chat) in ONE transaction.
--   p_restore_stock = true  → stock goes back as if those orders never happened
--   p_restore_stock = false → stock stays exactly where it is now (sales are folded into one "ปรับยอด" entry)
--   p_reset_counter = true  → the next order starts again at O0001
-- Menus, recipes, ingredients, stock purchases, expenses, settings and accounts are NOT touched.
create or replace function public.admin_clear_orders(p_restore_stock boolean, p_reset_counter boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  cp jsonb; cp_at bigint; n_orders int; n_moves int; adj jsonb; now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if not public.is_admin() then
    raise exception 'เฉพาะเจ้าของร้านเท่านั้นที่ล้างประวัติออเดอร์ได้' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(7342001);   -- same lock as commit_order: no new order can slip in meanwhile

  select data into cp from public.app_config where id = 'stock_cp';
  cp_at := coalesce((cp->>'at')::bigint, 0);
  select count(*) into n_orders from public.orders;
  select count(*) into n_moves from public.stock_movements where ref_order_id is not null;

  if p_restore_stock then
    -- order movements already folded into the stock checkpoint: take them back out of it
    if cp is not null then
      update public.app_config c set data = jsonb_set(c.data, '{stock}', coalesce((
        select jsonb_object_agg(k, to_jsonb(round(((c.data->'stock'->>k)::numeric - coalesce(x.q, 0)), 4)))
        from jsonb_object_keys(c.data->'stock') k
        left join (select l->>'ingredient_id' iid, sum((l->>'qty_change')::numeric) q
                   from public.stock_movements m, jsonb_array_elements(m.data->'lines') l
                   where m.ref_order_id is not null and m.created_at <= cp_at group by 1) x on x.iid = k), '{}'::jsonb))
      where c.id = 'stock_cp';
    end if;
  else
    -- keep today's stock: replace the not-yet-checkpointed order movements with one adjustment
    select jsonb_agg(jsonb_build_object('ingredient_id', iid, 'qty_change', q, 'unit_cost', 0)) into adj
    from (select l->>'ingredient_id' iid, round(sum((l->>'qty_change')::numeric), 4) q
          from public.stock_movements m, jsonb_array_elements(m.data->'lines') l
          where m.ref_order_id is not null
            and (cp is null or not (cp->'stock' ? (l->>'ingredient_id')) or m.created_at > cp_at) group by 1) t
    where q <> 0;
    if adj is not null then
      insert into public.stock_movements (id, data) values ('MV-CLR-' || now_ms, jsonb_build_object(
        'created_at', now_ms, 'type', 'ADJUST', 'ref_id', '', 'note', 'ปรับยอดจากการล้างประวัติออเดอร์ (คงสต๊อกเดิม)', 'lines', adj));
    end if;
  end if;

  delete from public.stock_movements where ref_order_id is not null;
  delete from public.orders where id is not null;   -- WHERE needed: Supabase blocks DELETE without WHERE (safeupdate)
  if p_reset_counter then delete from public.app_config where id = 'counter'; end if;

  return jsonb_build_object('orders', n_orders, 'movements', n_moves, 'restored', p_restore_stock, 'counter_reset', p_reset_counter);
end $$;

revoke all on function public.admin_clear_orders(boolean, boolean) from public, anon;
grant execute on function public.admin_clear_orders(boolean, boolean) to authenticated;

-- ---------- 3) supabase/seed/seed.sql ----------
-- GOHANGO starting data (generated by scripts/make-seed-sql.mjs). Safe to run more than once.

insert into public.app_config (id, data) values
  ('settings', '{"base_wait_max":15,"base_wait_min":10,"block_order_if_insufficient":"yes","close_time":"20:00","delivery_fee_flat":10,"delivery_note":"10 บาททั่ว มมส ม.ใหม่ ไม่ส่ง แยกตัววาย เลยอุโมง และโซนบ้านสวน","max_qty_per_item":20,"open_time":"08:00","per_queue_minutes":5,"promptpay_id":"","promptpay_name":"นางสาว ชนกนันท์ จันทะปัญญา","queue_count_statuses":["pending","cooking"],"restore_stock_on_cancel":"yes","shop_name":"GOHANGO","stock_deduct_trigger":"on_order_confirmed","vat_rate":0,"week_hours":{"0":{"close":"20:00","closed":false,"open":"08:00"},"1":{"close":"20:00","closed":false,"open":"08:00"},"2":{"close":"20:00","closed":false,"open":"08:00"},"3":{"close":"20:00","closed":false,"open":"08:00"},"4":{"close":"20:00","closed":false,"open":"08:00"},"5":{"close":"21:00","closed":false,"open":"08:00"},"6":{"close":"20:00","closed":false,"open":"08:00"}}}'::jsonb)
on conflict (id) do nothing;

insert into public.ingredients (id, data) values
  ('I001', '{"active":"Y","category":"ข้าว/แป้ง","min_stock":2000,"name":"ข้าวญี่ปุ่น (ข้าวสาร)","opening_stock":9497.5,"par_stock":10000,"purchase_price":198,"purchase_size":5000,"purchase_unit":"ถุง 5 กก.","supplier":"ร้าน A","usage_unit":"g"}'::jsonb),
  ('I002', '{"active":"Y","category":"เนื้อสัตว์","min_stock":500,"name":"หมูสับ","opening_stock":997,"par_stock":3000,"purchase_price":140,"purchase_size":1000,"purchase_unit":"แพ็ค 1 กก.","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I003', '{"active":"Y","category":"เนื้อสัตว์","min_stock":500,"name":"หมูสันคอ","opening_stock":1372.5,"par_stock":3000,"purchase_price":180,"purchase_size":1000,"purchase_unit":"แพ็ค 1 กก.","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I004', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":50,"name":"ใบมะกรูด","opening_stock":170,"par_stock":200,"purchase_price":10,"purchase_size":100,"purchase_unit":"ถุง 100 g","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I005', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":185,"name":"ชุดหอมรวม","opening_stock":705,"par_stock":1110,"purchase_price":10,"purchase_size":300,"purchase_unit":"ถุงละ 300 g","supplier":"แม็คโคร","usage_unit":"g"}'::jsonb),
  ('I006', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":100,"name":"กระเทียม","opening_stock":488.6,"par_stock":1000,"purchase_price":90,"purchase_size":1000,"purchase_unit":"ถุง 1 กก.","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I007', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":100,"name":"หอมแดง","opening_stock":394,"par_stock":1000,"purchase_price":80,"purchase_size":1000,"purchase_unit":"ถุง 1 กก.","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I008', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":50,"name":"ใบกะเพรา","opening_stock":197,"par_stock":500,"purchase_price":60,"purchase_size":500,"purchase_unit":"ถุง 500 g","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I009', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":50,"name":"พริกขี้หนูสด","opening_stock":268,"par_stock":500,"purchase_price":75,"purchase_size":500,"purchase_unit":"ถุง 500 g","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I010', '{"active":"Y","category":"ผัก/สมุนไพร","min_stock":50,"name":"มะนาว","opening_stock":294,"par_stock":300,"purchase_price":50,"purchase_size":300,"purchase_unit":"ถุง 300 g","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I011', '{"active":"Y","category":"เครื่องปรุง","min_stock":100,"name":"ข้าวคั่ว","opening_stock":287.5,"par_stock":500,"purchase_price":60,"purchase_size":500,"purchase_unit":"ถุง 500 g","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I012', '{"active":"Y","category":"เครื่องปรุง","min_stock":50,"name":"พริกป่น","opening_stock":294,"par_stock":500,"purchase_price":80,"purchase_size":500,"purchase_unit":"ถุง 500 g","supplier":"ตลาด","usage_unit":"g"}'::jsonb),
  ('I013', '{"active":"Y","category":"เครื่องปรุง","min_stock":20,"name":"พริกไทยป่น","opening_stock":77.175,"par_stock":100,"purchase_price":45,"purchase_size":100,"purchase_unit":"ขวด 100 g","supplier":"แม็คโคร","usage_unit":"g"}'::jsonb),
  ('I014', '{"active":"Y","category":"เครื่องปรุง","min_stock":100,"name":"น้ำปลา","opening_stock":583.5,"par_stock":700,"purchase_price":35,"purchase_size":700,"purchase_unit":"ขวด 700 ml","supplier":"แม็คโคร","usage_unit":"ml"}'::jsonb),
  ('I015', '{"active":"Y","category":"เครื่องปรุง","min_stock":100,"name":"ซอสหอยนางรม","opening_stock":492.8,"par_stock":600,"purchase_price":60,"purchase_size":600,"purchase_unit":"ขวด 600 ml","supplier":"แม็คโคร","usage_unit":"ml"}'::jsonb),
  ('I016', '{"active":"Y","category":"เครื่องปรุง","min_stock":50,"name":"รสดี","opening_stock":119.6,"par_stock":140,"purchase_price":26,"purchase_size":140,"purchase_unit":"1 ห่อ 140 g","supplier":"ร้าน A","usage_unit":"g"}'::jsonb),
  ('I017', '{"active":"Y","category":"เครื่องปรุง","min_stock":200,"name":"น้ำตาล","opening_stock":988.8,"par_stock":1000,"purchase_price":27,"purchase_size":1000,"purchase_unit":"ถุง 1 กก.","supplier":"แม็คโคร","usage_unit":"g"}'::jsonb),
  ('I018', '{"active":"Y","category":"เครื่องปรุง","min_stock":100,"name":"ซีอิ้วขาว","opening_stock":695.8,"par_stock":700,"purchase_price":58,"purchase_size":700,"purchase_unit":"ขวด 700  ml","supplier":"แม็คโคร","usage_unit":"ml"}'::jsonb),
  ('I019', '{"active":"Y","category":"เครื่องปรุง","min_stock":200,"name":"ซีอิ้วดำหวาน","opening_stock":948,"par_stock":970,"purchase_price":70,"purchase_size":970,"purchase_unit":"ขวด970 ml","supplier":"แม็คโคร","usage_unit":"ml"}'::jsonb),
  ('I020', '{"active":"Y","category":"ข้าว/แป้ง","min_stock":200,"name":"แป้งทอดกรอบ","opening_stock":778,"par_stock":1000,"purchase_price":60,"purchase_size":1000,"purchase_unit":"ถุง 1 กก.","supplier":"แม็คโคร","usage_unit":"g"}'::jsonb),
  ('I021', '{"active":"Y","category":"เครื่องปรุง","min_stock":500,"name":"น้ำมันพืช","opening_stock":1947.65,"par_stock":3000,"purchase_price":55,"purchase_size":1000,"purchase_unit":"ขวด 1 ลิตร","supplier":"แม็คโคร","usage_unit":"ml"}'::jsonb),
  ('I022', '{"active":"Y","category":"บรรจุภัณฑ์","min_stock":50,"name":"ถุงห่อข้าวปั้น","opening_stock":140,"par_stock":300,"purchase_price":120,"purchase_size":100,"purchase_unit":"แพ็ค 100 ชิ้น","supplier":"ออนไลน์","usage_unit":"ชิ้น"}'::jsonb),
  ('I023', '{"active":"Y","category":"บรรจุภัณฑ์","min_stock":100,"name":"สติกเกอร์ฉลาก","opening_stock":300,"par_stock":500,"purchase_price":150,"purchase_size":500,"purchase_unit":"ม้วน 500 ชิ้น","supplier":"ออนไลน์","usage_unit":"ชิ้น"}'::jsonb)
on conflict (id) do nothing;

insert into public.menus (id, data) values
  ('M01', '{"active":"Y","allergens":"หมู","base_price":39,"description":"ลาบหมูอีสานปั้นก้อนทอด หอมข้าวคั่ว","fillings":["F04"],"images":{"M":"img/M01_S.jpg","S":"img/M01_M.jpg"},"name_th":"ลาบทอด","recipe":[{"ingredient_id":"I001","qty":50,"scale":"rice"},{"ingredient_id":"I002","qty":4,"scale":"rice"},{"ingredient_id":"I004","qty":0.5,"scale":"rice"},{"ingredient_id":"I003","qty":0.5,"scale":"fixed"},{"ingredient_id":"I023","qty":1,"scale":"fixed"}],"recipe_by_size":{"M":[{"ingredient_id":"I001","qty":50},{"ingredient_id":"I002","qty":4},{"ingredient_id":"I004","qty":0.5},{"ingredient_id":"I003","qty":0.5},{"ingredient_id":"I023","qty":1}],"S":[{"ingredient_id":"I001","qty":37.5},{"ingredient_id":"I002","qty":3},{"ingredient_id":"I004","qty":0.375},{"ingredient_id":"I003","qty":0.5},{"ingredient_id":"I023","qty":1}]},"sort_order":1,"spicy_allowed":"Y"}'::jsonb),
  ('M02', '{"active":"Y","allergens":"หมู","base_price":30,"description":"หมูสันคอคลุกข้าวคั่ว","fillings":["F01"],"images":{"M":"img/M02_sq.jpg","S":"img/M02_tri.jpg"},"name_th":"หมูคลุกฝุ่น","recipe":[{"ingredient_id":"I001","qty":50,"scale":"rice"},{"ingredient_id":"I004","qty":0.5,"scale":"rice"},{"ingredient_id":"I018","qty":6,"scale":"rice"},{"ingredient_id":"I022","qty":2,"scale":"fixed"},{"ingredient_id":"I023","qty":1,"scale":"fixed"}],"recipe_by_size":{"M":[{"ingredient_id":"I001","qty":50},{"ingredient_id":"I004","qty":0.5},{"ingredient_id":"I018","qty":6},{"ingredient_id":"I022","qty":2},{"ingredient_id":"I023","qty":1}],"S":[{"ingredient_id":"I001","qty":37.5},{"ingredient_id":"I004","qty":0.375},{"ingredient_id":"I018","qty":4.5},{"ingredient_id":"I022","qty":2},{"ingredient_id":"I023","qty":1}]},"sort_order":2,"spicy_allowed":"Y"}'::jsonb),
  ('M03', '{"active":"Y","allergens":"หมู, ซอสหอยนางรม (หอย)","base_price":30,"description":"หมูผัดกระเทียมพริกไทย","fillings":["F02"],"name_th":"หมูกระเทียม","recipe":[{"ingredient_id":"I001","qty":50,"scale":"rice"},{"ingredient_id":"I004","qty":0.5,"scale":"rice"},{"ingredient_id":"I021","qty":12,"scale":"rice"},{"ingredient_id":"I022","qty":15,"scale":"fixed"},{"ingredient_id":"I023","qty":1,"scale":"fixed"}],"recipe_by_size":{"M":[{"ingredient_id":"I001","qty":50},{"ingredient_id":"I004","qty":0.5},{"ingredient_id":"I021","qty":12},{"ingredient_id":"I022","qty":15},{"ingredient_id":"I023","qty":1}],"S":[{"ingredient_id":"I001","qty":37.5},{"ingredient_id":"I004","qty":0.375},{"ingredient_id":"I021","qty":9},{"ingredient_id":"I022","qty":15},{"ingredient_id":"I023","qty":1}]},"sort_order":3,"spicy_allowed":"N"}'::jsonb),
  ('M04', '{"active":"Y","allergens":"ไก่, ซอสหอยนางรม (หอย)","base_price":30,"description":"หมูผัดกะเพรา","fillings":["F05"],"name_th":"กะเพราหมู","recipe":[{"ingredient_id":"I001","qty":50,"scale":"rice"},{"ingredient_id":"I023","qty":1,"scale":"fixed"}],"recipe_by_size":{"M":[{"ingredient_id":"I001","qty":50},{"ingredient_id":"I023","qty":1}],"S":[{"ingredient_id":"I001","qty":37.5},{"ingredient_id":"I023","qty":1}]},"sort_order":4,"spicy_allowed":"Y"}'::jsonb),
  ('M05', '{"active":"Y","allergens":"หมู, ซอสหอยนางรม (หอย)","base_price":30,"description":"หมูหวานซอสฉ่ำ","fillings":["F03"],"name_th":"หมูหวาน","recipe":[{"ingredient_id":"I001","qty":50,"scale":"rice"},{"ingredient_id":"I023","qty":1,"scale":"fixed"}],"recipe_by_size":{"M":[{"ingredient_id":"I001","qty":50},{"ingredient_id":"I023","qty":1}],"S":[{"ingredient_id":"I001","qty":37.5},{"ingredient_id":"I023","qty":1}]},"sort_order":5,"spicy_allowed":"N"}'::jsonb)
on conflict (id) do nothing;

insert into public.fillings (id, data) values
  ('F01', '{"active":"Y","add_price":0,"name_th":"ไส้คลุกฝุ่น","recipe":[{"ingredient_id":"I005","qty":30},{"ingredient_id":"I010","qty":3},{"ingredient_id":"I021","qty":5},{"ingredient_id":"I022","qty":5},{"ingredient_id":"I012","qty":5},{"ingredient_id":"I011","qty":5},{"ingredient_id":"I018","qty":10},{"ingredient_id":"I004","qty":3},{"ingredient_id":"I015","qty":10}],"recipe_by_size":{"M":[{"ingredient_id":"I005","qty":30},{"ingredient_id":"I010","qty":3},{"ingredient_id":"I021","qty":5},{"ingredient_id":"I022","qty":5},{"ingredient_id":"I012","qty":5},{"ingredient_id":"I011","qty":5},{"ingredient_id":"I018","qty":10},{"ingredient_id":"I004","qty":3},{"ingredient_id":"I015","qty":10}],"S":[{"ingredient_id":"I005","qty":22.5},{"ingredient_id":"I010","qty":2.25},{"ingredient_id":"I021","qty":3.75},{"ingredient_id":"I022","qty":3.75},{"ingredient_id":"I012","qty":3.75},{"ingredient_id":"I011","qty":3.75},{"ingredient_id":"I018","qty":7.5},{"ingredient_id":"I004","qty":2.25},{"ingredient_id":"I015","qty":7.5}]},"spicy_allowed":"Y"}'::jsonb),
  ('F02', '{"active":"Y","add_price":0,"name_th":"ไส้กระเทียมพริกไทย","recipe":[{"ingredient_id":"I006","qty":30},{"ingredient_id":"I013","qty":2},{"ingredient_id":"I015","qty":0.5},{"ingredient_id":"I016","qty":2},{"ingredient_id":"I022","qty":3}],"recipe_by_size":{"M":[{"ingredient_id":"I006","qty":30},{"ingredient_id":"I013","qty":2},{"ingredient_id":"I015","qty":0.5},{"ingredient_id":"I016","qty":2},{"ingredient_id":"I022","qty":3}],"S":[{"ingredient_id":"I006","qty":22.5},{"ingredient_id":"I013","qty":1.5},{"ingredient_id":"I015","qty":0.375},{"ingredient_id":"I016","qty":1.5},{"ingredient_id":"I022","qty":2.25}]},"spicy_allowed":"Y"}'::jsonb),
  ('F03', '{"active":"Y","add_price":0,"name_th":"ไส้หมูหวาน","recipe":[{"ingredient_id":"I005","qty":30},{"ingredient_id":"I009","qty":6},{"ingredient_id":"I015","qty":0.5},{"ingredient_id":"I017","qty":3},{"ingredient_id":"I022","qty":4}],"recipe_by_size":{"M":[{"ingredient_id":"I005","qty":30},{"ingredient_id":"I009","qty":6},{"ingredient_id":"I015","qty":0.5},{"ingredient_id":"I017","qty":3},{"ingredient_id":"I022","qty":4}],"S":[{"ingredient_id":"I005","qty":22.5},{"ingredient_id":"I009","qty":4.5},{"ingredient_id":"I015","qty":0.375},{"ingredient_id":"I017","qty":2.25},{"ingredient_id":"I022","qty":3}]},"spicy_allowed":"Y"}'::jsonb),
  ('F04', '{"active":"Y","add_price":0,"name_th":"ไส้ลาบ","recipe":[{"ingredient_id":"I007","qty":30},{"ingredient_id":"I011","qty":3},{"ingredient_id":"I009","qty":3},{"ingredient_id":"I017","qty":3},{"ingredient_id":"I016","qty":2},{"ingredient_id":"I022","qty":3}],"recipe_by_size":{"M":[{"ingredient_id":"I007","qty":30},{"ingredient_id":"I011","qty":3},{"ingredient_id":"I009","qty":3},{"ingredient_id":"I017","qty":3},{"ingredient_id":"I016","qty":2},{"ingredient_id":"I022","qty":3}],"S":[{"ingredient_id":"I007","qty":22.5},{"ingredient_id":"I011","qty":2.25},{"ingredient_id":"I009","qty":2.25},{"ingredient_id":"I017","qty":2.25},{"ingredient_id":"I016","qty":1.5},{"ingredient_id":"I022","qty":2.25}]},"spicy_allowed":"Y"}'::jsonb),
  ('F05', '{"active":"Y","add_price":0,"name_th":"ไส้กะเพรา","recipe":[{"ingredient_id":"I008","qty":25},{"ingredient_id":"I019","qty":8},{"ingredient_id":"I020","qty":3}],"recipe_by_size":{"M":[{"ingredient_id":"I008","qty":25},{"ingredient_id":"I019","qty":8},{"ingredient_id":"I020","qty":3}],"S":[{"ingredient_id":"I008","qty":18.75},{"ingredient_id":"I019","qty":6},{"ingredient_id":"I020","qty":2.25}]},"spicy_allowed":"Y"}'::jsonb)
on conflict (id) do nothing;

insert into public.sizes (id, data) values
  ('M', '{"active":"Y","add_price":10,"description":"ข้าว 180g สุก","filling_multiplier":1,"name_th":"สี่เหลี่ยม","rice_multiplier":1,"sort_order":2}'::jsonb),
  ('S', '{"active":"Y","add_price":0,"description":"ข้าว 140g สุก (ขนาดมาตรฐานของสูตร)","filling_multiplier":0.75,"name_th":"สามเหลี่ยม","rice_multiplier":0.75,"sort_order":1}'::jsonb)
on conflict (id) do nothing;

insert into public.spices (id, data) values
  ('S0', '{"active":"Y","add_price":0,"level":0,"name_th":"ไม่เผ็ด","recipe":[],"sort_order":0}'::jsonb),
  ('S1', '{"active":"Y","add_price":0,"level":1,"name_th":"เผ็ดน้อย","recipe":[{"ingredient_id":"I012","qty":1}],"sort_order":1}'::jsonb),
  ('S2', '{"active":"Y","add_price":0,"level":2,"name_th":"เผ็ดกลาง","recipe":[{"ingredient_id":"I012","qty":2}],"sort_order":2}'::jsonb),
  ('S3', '{"active":"Y","add_price":0,"level":3,"name_th":"เผ็ดมาก","recipe":[{"ingredient_id":"I012","qty":3}],"sort_order":3}'::jsonb),
  ('S4', '{"active":"N","add_price":0,"level":4,"name_th":"เผ็ดมากๆ","recipe":[{"ingredient_id":"I012","qty":4}],"sort_order":4}'::jsonb)
on conflict (id) do nothing;

insert into public.expenses (id, data) values
  ('EX001', '{"amount":3000,"category":"ค่าเช่า","date":"2026-12-01","description":"ค่าเช่าพื้นที่ร้าน ธ.ค.","type":"คงที่"}'::jsonb),
  ('EX002', '{"amount":6000,"category":"ค่าแรง","date":"2026-12-01","description":"พนักงาน part-time ธ.ค.","type":"คงที่"}'::jsonb),
  ('EX003', '{"amount":800,"category":"ค่าน้ำ/ไฟ","date":"2026-12-05","description":"ค่าน้ำ-ไฟ ธ.ค.","type":"ผันแปร"}'::jsonb)
on conflict (id) do nothing;

-- ---------- จดว่าติดตั้งไฟล์ไหนไปแล้ว (ให้ scripts/migrate.mjs รู้ในอนาคต) ----------
create schema if not exists gh_meta;
create table if not exists gh_meta.migrations (name text primary key, applied_at timestamptz not null default now());
revoke all on schema gh_meta from public;
insert into gh_meta.migrations(name) values ('20261220000100_init.sql'), ('20261220000200_menu_images.sql'), ('20261220000300_grants.sql'), ('20261224000100_clear_orders.sql'), ('20261224000200_clear_orders_fix.sql') on conflict do nothing;

commit;

-- ตรวจผล: ควรเห็นจำนวนเมนู วัตถุดิบ และ bucket รูปเมนู
select (select count(*) from public.menus) as menus,
       (select count(*) from public.ingredients) as ingredients,
       (select count(*) from storage.buckets where id = 'menu-images') as photo_bucket;
