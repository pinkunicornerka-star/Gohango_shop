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
