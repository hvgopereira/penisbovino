-- =====================================================================
-- Loja Hugvo — armazenamento de arquivos
--
--   product-media  (público)  capas e prévias dos packs; só admins enviam
--   product-files  (privado)  PNGs entregues; caminho "<product_id>/<arquivo>"
--                             só admins enviam; só quem comprou consegue ler
--                             (e gerar link temporário de download)
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('product-media', 'product-media', true, 5242880,
     array['image/png', 'image/webp', 'image/gif', 'image/jpeg']),
  ('product-files', 'product-files', false, 52428800,
     array['image/png', 'application/zip'])
on conflict (id) do nothing;

-- ---------- product-media: leitura pública pela URL; escrita só de admins ----------
create policy "media: admin envia"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'product-media' and (select private.is_admin()));

create policy "media: admin atualiza"
  on storage.objects for update to authenticated
  using (bucket_id = 'product-media' and (select private.is_admin()))
  with check (bucket_id = 'product-media' and (select private.is_admin()));

create policy "media: admin apaga"
  on storage.objects for delete to authenticated
  using (bucket_id = 'product-media' and (select private.is_admin()));

-- ---------- product-files: admins gerenciam; compradores só leem o que compraram ----------
create policy "files: admin gerencia"
  on storage.objects for all to authenticated
  using (bucket_id = 'product-files' and (select private.is_admin()))
  with check (bucket_id = 'product-files' and (select private.is_admin()));

create policy "files: comprador lê o pack que comprou"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'product-files'
    -- case garante a ordem: só converte para uuid se o nome da pasta for um uuid
    and case
          when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            then private.owns_product(((storage.foldername(name))[1])::uuid)
          else false
        end
  );
