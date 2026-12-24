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
