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
