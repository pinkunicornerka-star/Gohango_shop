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
  delete from public.orders;                 -- order_private, order_slips, chat_messages go with it (on delete cascade)
  if p_reset_counter then delete from public.app_config where id = 'counter'; end if;

  return jsonb_build_object('orders', n_orders, 'movements', n_moves, 'restored', p_restore_stock, 'counter_reset', p_reset_counter);
end $$;

revoke all on function public.admin_clear_orders(boolean, boolean) from public, anon;
grant execute on function public.admin_clear_orders(boolean, boolean) to authenticated;
