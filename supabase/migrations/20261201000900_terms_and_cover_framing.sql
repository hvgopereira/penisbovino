-- =====================================================================
-- Loja Hugvo — aceite dos termos e enquadramento das capas
-- * orders.terms_version / terms_accepted_at: prova de que o comprador
--   aceitou os Termos de Uso e a Política de Privacidade naquela compra.
--   Gravado pelo servidor (create-checkout), nunca pelo navegador.
-- * products.cover_*: como a capa aparece no card (inteira ou preenchendo,
--   zoom e ponto de foco), ajustado pelo dono no painel.
-- =====================================================================

alter table public.orders
  add column terms_version text check (terms_version is null or char_length(terms_version) <= 20),
  add column terms_accepted_at timestamptz;

alter table public.products
  add column cover_fit text not null default 'contain' check (cover_fit in ('contain', 'cover')),
  add column cover_zoom numeric(3, 2) not null default 1 check (cover_zoom between 1 and 3),
  add column cover_pos_x smallint not null default 50 check (cover_pos_x between 0 and 100),
  add column cover_pos_y smallint not null default 50 check (cover_pos_y between 0 and 100);

-- Servidor grava o aceite dos termos no pedido pendente
create or replace function public.record_order_terms(p_order_id uuid, p_terms_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_terms_version is null or p_terms_version !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'invalid_terms_version' using errcode = '22023';
  end if;
  update public.orders
     set terms_version = p_terms_version,
         terms_accepted_at = now()
   where id = p_order_id
     and status = 'pending';
  if not found then
    raise exception 'order_not_pending' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.record_order_terms(uuid, text) from public, anon, authenticated;
grant execute on function public.record_order_terms(uuid, text) to service_role;
