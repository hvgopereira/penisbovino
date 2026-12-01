-- Storage only lets a user delete/replace objects it can also SELECT.
-- product-media is public (read through public URLs), so admins had no SELECT
-- policy and could not remove old covers. Grant it to admins only.
create policy "media: admin lê"
  on storage.objects for select to authenticated
  using (bucket_id = 'product-media' and (select private.is_admin()));
