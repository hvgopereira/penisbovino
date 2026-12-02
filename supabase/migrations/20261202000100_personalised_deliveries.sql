-- =====================================================================
-- Loja Hugvo — cópias personalizadas por comprador
--   product-deliveries (privado)  "<order_id>/<product_id>/<versão>--<arquivo>"
--   Cada PNG entregue leva a identificação do pedido (metadados + código
--   invisível nos pixels transparentes) e cada pacote leva LICENCA-HUGVO.txt.
--   Sem políticas: só o servidor (Edge Function pack-files) lê e grava.
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-deliveries', 'product-deliveries', false, 52428800,
        array['image/png', 'text/plain'])
on conflict (id) do nothing;
