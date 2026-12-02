-- =====================================================================
-- Loja Hugvo — registro de acesso aos arquivos (prova de entrega)
-- * Todo acesso a um arquivo comprado passa pela Edge Function pack-files,
--   que confere a compra e grava aqui: conta, pedido, pack, arquivos,
--   data/hora, IP e navegador. Serve de prova em disputas e chargebacks.
-- * Compradores deixam de ler o bucket product-files diretamente
--   (assim não há como baixar sem passar pelo registro).
-- * Reembolso/chargeback já tira o acesso: owns_product só conta pedidos pagos.
-- =====================================================================

create table public.download_log (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete set null,
  order_id uuid references public.orders (id) on delete set null,
  product_id uuid not null,
  purpose text not null check (purpose in ('view', 'download')),
  files text[] not null check (cardinality(files) between 1 and 500),
  ip inet,
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now()
);

create index download_log_order_idx on public.download_log (order_id, created_at);
create index download_log_user_idx on public.download_log (user_id, created_at);

alter table public.download_log enable row level security;
-- sem políticas: ninguém lê ou escreve pela API; só o servidor e o painel (funções abaixo)
revoke all on public.download_log from public, anon, authenticated;
grant select, insert on public.download_log to service_role;

-- pedido pago que dá direito ao pack (o mais antigo)
create or replace function public.paid_order_for_product(p_user_id uuid, p_product_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select o.id
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  where o.user_id = p_user_id
    and oi.product_id = p_product_id
    and o.status = 'paid'
  order by o.paid_at nulls last, o.created_at
  limit 1;
$$;

create or replace function public.record_download(
  p_user_id uuid,
  p_order_id uuid,
  p_product_id uuid,
  p_purpose text,
  p_files text[],
  p_ip text,
  p_user_agent text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ip inet;
begin
  begin
    v_ip := nullif(btrim(p_ip), '')::inet;
  exception when others then
    v_ip := null; -- IP malformado não impede o registro
  end;
  insert into public.download_log (user_id, order_id, product_id, purpose, files, ip, user_agent)
  values (p_user_id, p_order_id, p_product_id, p_purpose, p_files, v_ip, left(p_user_agent, 300));
end;
$$;

revoke execute on function public.paid_order_for_product(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.record_download(uuid, uuid, uuid, text, text[], text, text) from public, anon, authenticated;
grant execute on function public.paid_order_for_product(uuid, uuid) to service_role;
grant execute on function public.record_download(uuid, uuid, uuid, text, text[], text, text) to service_role;

-- compradores não leem mais o bucket direto (só pela Edge Function, que registra)
drop policy if exists "files: comprador lê o pack que comprou" on storage.objects;

-- vendas no painel: quando o comprador acessou os arquivos
drop function if exists public.admin_orders(integer);
create function public.admin_orders(p_limit integer default 200)
returns table (
  id uuid,
  created_at timestamptz,
  paid_at timestamptz,
  status public.order_status,
  currency text,
  total_cents integer,
  buyer_email text,
  items text,
  terms_version text,
  terms_accepted_at timestamptz,
  first_access_at timestamptz,
  downloads integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;

  return query
  select o.id, o.created_at, o.paid_at, o.status, o.currency, o.total_cents,
         u.email::text,
         (select string_agg(oi.product_name, ', ' order by oi.product_name)
            from public.order_items oi where oi.order_id = o.id),
         o.terms_version,
         o.terms_accepted_at,
         (select min(d.created_at) from public.download_log d where d.order_id = o.id),
         (select count(*)::integer from public.download_log d where d.order_id = o.id and d.purpose = 'download')
  from public.orders o
  left join auth.users u on u.id = o.user_id
  where o.status in ('paid', 'pending', 'refunded')
  order by o.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end;
$$;

revoke execute on function public.admin_orders(integer) from public, anon;
grant execute on function public.admin_orders(integer) to authenticated;

-- histórico detalhado de um pedido (para responder a disputas)
create or replace function public.admin_order_access(p_order_id uuid)
returns table (
  created_at timestamptz,
  purpose text,
  files text[],
  ip text,
  user_agent text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return query
  select d.created_at, d.purpose, d.files, host(d.ip), d.user_agent
  from public.download_log d
  where d.order_id = p_order_id
  order by d.created_at;
end;
$$;

revoke execute on function public.admin_order_access(uuid) from public, anon;
grant execute on function public.admin_order_access(uuid) to authenticated;
