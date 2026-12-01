-- =====================================================================
-- Loja Hugvo — etapa 1: banco de dados e segurança
--
-- Princípios:
--   * O navegador nunca decide preço nem status de pagamento.
--   * Toda tabela tem RLS ligado e privilégios mínimos por papel.
--   * Pedidos são criados só por create_order_from_cart() (preço vem do banco).
--   * Pedidos só viram "pagos" por mark_order_paid(), que apenas o
--     service_role (função de servidor do webhook) pode executar.
--   * Arquivos dos packs ficam em product_files, invisível a clientes.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
create type public.order_status as enum ('pending', 'paid', 'cancelled', 'refunded', 'expired');

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- Admins (quem pode gerenciar produtos e ver vendas)
-- Gerenciado só pelo painel do Supabase / SQL. Sem acesso de clientes.
-- ---------------------------------------------------------------------
create table public.admins (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admins a where a.user_id = (select auth.uid())
  );
$$;

-- ---------------------------------------------------------------------
-- Perfis (1:1 com auth.users, criado automaticamente no cadastro)
-- ---------------------------------------------------------------------
create table public.profiles (
  id                 uuid primary key references auth.users (id) on delete cascade,
  display_name       text check (display_name is null or char_length(display_name) between 1 and 60),
  preferred_language text not null default 'pt' check (preferred_language in ('pt', 'en')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lang text := coalesce(new.raw_user_meta_data ->> 'lang', 'pt');
  v_name text := nullif(btrim(new.raw_user_meta_data ->> 'display_name'), '');
begin
  if v_lang not in ('pt', 'en') then
    v_lang := 'pt';
  end if;
  if v_name is not null then
    v_name := left(v_name, 60);
  end if;

  insert into public.profiles (id, display_name, preferred_language)
  values (new.id, v_name, v_lang)
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------
-- Produtos (packs à venda)
-- ---------------------------------------------------------------------
create table public.products (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  name_pt          text not null check (char_length(name_pt) between 1 and 120),
  name_en          text not null check (char_length(name_en) between 1 and 120),
  description_pt   text not null default '' check (char_length(description_pt) <= 4000),
  description_en   text not null default '' check (char_length(description_en) <= 4000),
  price_brl_cents  integer not null check (price_brl_cents between 100 and 10000000),
  price_usd_cents  integer not null check (price_usd_cents between 100 and 2000000),
  cover_path       text check (cover_path is null or char_length(cover_path) <= 300),
  preview_video_id text check (preview_video_id is null or preview_video_id ~ '^[A-Za-z0-9_-]{11}$'),
  is_active        boolean not null default false,
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index products_active_sort_idx on public.products (is_active, sort_order, created_at desc);

create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- Arquivo entregável de cada pack: nunca exposto a clientes.
-- A entrega (etapa 6) gera links temporários pelo servidor.
create table public.product_files (
  product_id   uuid primary key references public.products (id) on delete cascade,
  storage_path text not null check (char_length(storage_path) between 1 and 300),
  file_name    text not null check (char_length(file_name) between 1 and 200),
  size_bytes   bigint check (size_bytes is null or size_bytes >= 0),
  updated_at   timestamptz not null default now()
);

create trigger product_files_set_updated_at
  before update on public.product_files
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- Carrinho (produto digital: no máximo 1 unidade de cada pack)
-- ---------------------------------------------------------------------
create table public.cart_items (
  user_id    uuid not null references auth.users (id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  added_at   timestamptz not null default now(),
  primary key (user_id, product_id)
);

-- ---------------------------------------------------------------------
-- Pedidos
-- user_id fica nulo se a conta for apagada: o registro financeiro permanece.
-- ---------------------------------------------------------------------
create table public.orders (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid references auth.users (id) on delete set null,
  status                 public.order_status not null default 'pending',
  currency               text not null check (currency in ('BRL', 'USD')),
  total_cents            integer not null check (total_cents > 0),
  provider               text not null default 'mercadopago' check (provider in ('mercadopago')),
  provider_preference_id text,
  provider_payment_id    text unique,
  paid_at                timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint orders_paid_has_timestamp
    check (status not in ('paid', 'refunded') or paid_at is not null)
);

create index orders_user_created_idx on public.orders (user_id, created_at desc);

create trigger orders_set_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

create table public.order_items (
  order_id         uuid not null references public.orders (id) on delete cascade,
  product_id       uuid not null references public.products (id) on delete restrict,
  product_name     text not null,
  unit_price_cents integer not null check (unit_price_cents > 0),
  primary key (order_id, product_id)
);

create index order_items_product_idx on public.order_items (product_id);

-- ---------------------------------------------------------------------
-- Posse de um pack (pedido pago do próprio usuário)
-- ---------------------------------------------------------------------
create or replace function public.owns_product(p_product_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.product_id = p_product_id
      and o.user_id = (select auth.uid())
      and o.status = 'paid'
  );
$$;

-- ---------------------------------------------------------------------
-- Criar pedido a partir do carrinho (preço sempre do banco)
-- ---------------------------------------------------------------------
create or replace function public.create_order_from_cart(p_currency text default 'BRL')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := (select auth.uid());
  v_order_id uuid;
  v_total    bigint;
  v_count    integer;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  if p_currency is null or p_currency not in ('BRL', 'USD') then
    raise exception 'invalid_currency' using errcode = '22023';
  end if;

  if not exists (
    select 1 from auth.users u where u.id = v_uid and u.email_confirmed_at is not null
  ) then
    raise exception 'email_not_confirmed' using errcode = '42501';
  end if;

  -- Serializa pedidos do mesmo usuário (evita corrida com cliques duplos)
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text, 0));

  -- Itens válidos: produto ativo e ainda não comprado
  select count(*),
         sum(case when p_currency = 'BRL' then p.price_brl_cents else p.price_usd_cents end)
    into v_count, v_total
  from public.cart_items c
  join public.products p on p.id = c.product_id
  where c.user_id = v_uid
    and p.is_active
    and not exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.product_id = p.id and o.user_id = v_uid and o.status = 'paid'
    );

  if v_count = 0 then
    raise exception 'cart_empty' using errcode = '22023';
  end if;

  if v_total > 2147483647 then
    raise exception 'total_too_large' using errcode = '22003';
  end if;

  -- Um único pedido pendente por usuário: o anterior (sem pagamento) é cancelado
  update public.orders
     set status = 'cancelled'
   where user_id = v_uid
     and status = 'pending'
     and provider_payment_id is null;

  insert into public.orders (user_id, currency, total_cents)
  values (v_uid, p_currency, v_total::integer)
  returning id into v_order_id;

  insert into public.order_items (order_id, product_id, product_name, unit_price_cents)
  select v_order_id,
         p.id,
         p.name_pt,
         case when p_currency = 'BRL' then p.price_brl_cents else p.price_usd_cents end
  from public.cart_items c
  join public.products p on p.id = c.product_id
  where c.user_id = v_uid
    and p.is_active
    and not exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.product_id = p.id and o.user_id = v_uid and o.status = 'paid'
    );

  return v_order_id;
end;
$$;

-- ---------------------------------------------------------------------
-- Marcar pedido como pago (somente o servidor do webhook / service_role)
-- Confere valor e moeda; é idempotente para o mesmo pagamento.
-- ---------------------------------------------------------------------
create or replace function public.mark_order_paid(
  p_order_id     uuid,
  p_payment_id   text,
  p_amount_cents integer,
  p_currency     text
)
returns public.order_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  if p_payment_id is null or btrim(p_payment_id) = '' then
    raise exception 'invalid_payment_id' using errcode = '22023';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  -- Mesmo pagamento chegando de novo (webhooks repetem): nada a fazer
  if v_order.status = 'paid' and v_order.provider_payment_id = p_payment_id then
    return v_order.status;
  end if;

  if v_order.status not in ('pending', 'cancelled', 'expired') then
    raise exception 'order_not_payable' using errcode = '22023';
  end if;

  if p_amount_cents is distinct from v_order.total_cents or p_currency is distinct from v_order.currency then
    raise exception 'amount_mismatch' using errcode = '22023';
  end if;

  update public.orders
     set status = 'paid',
         provider_payment_id = p_payment_id,
         paid_at = now()
   where id = p_order_id;

  -- Itens comprados saem do carrinho
  delete from public.cart_items c
   using public.order_items oi
   where oi.order_id = p_order_id
     and c.user_id = v_order.user_id
     and c.product_id = oi.product_id;

  return 'paid';
end;
$$;

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
alter table public.admins        enable row level security;
alter table public.profiles      enable row level security;
alter table public.products      enable row level security;
alter table public.product_files enable row level security;
alter table public.cart_items    enable row level security;
alter table public.orders        enable row level security;
alter table public.order_items   enable row level security;

-- Privilégios mínimos (o Supabase concede tudo por padrão; aqui restringimos)
revoke all on public.admins, public.profiles, public.products, public.product_files,
              public.cart_items, public.orders, public.order_items
  from anon, authenticated;

grant select on public.products to anon, authenticated;
grant insert, update, delete on public.products to authenticated;           -- só admins (RLS)
grant select, insert, update, delete on public.product_files to authenticated; -- só admins (RLS)
grant select on public.profiles to authenticated;
grant update (display_name, preferred_language) on public.profiles to authenticated;
grant select, insert, delete on public.cart_items to authenticated;
grant select on public.orders to authenticated;
grant select on public.order_items to authenticated;

-- profiles
create policy "profiles: ler o próprio"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()));

create policy "profiles: editar o próprio"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- products
create policy "products: ver ativos (ou tudo, se admin)"
  on public.products for select to anon, authenticated
  using (is_active or (select public.is_admin()));

create policy "products: admin cria"
  on public.products for insert to authenticated
  with check ((select public.is_admin()));

create policy "products: admin edita"
  on public.products for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy "products: admin apaga"
  on public.products for delete to authenticated
  using ((select public.is_admin()));

-- product_files: apenas admins
create policy "product_files: admin gerencia"
  on public.product_files for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- cart_items
create policy "cart: ver o próprio"
  on public.cart_items for select to authenticated
  using (user_id = (select auth.uid()));

create policy "cart: adicionar ao próprio (pack ativo e ainda não comprado)"
  on public.cart_items for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.products p where p.id = product_id and p.is_active)
    and not (select public.owns_product(product_id))
  );

create policy "cart: remover do próprio"
  on public.cart_items for delete to authenticated
  using (user_id = (select auth.uid()));

-- orders / order_items: leitura do próprio (ou admin); escrita só por funções
create policy "orders: ver os próprios (ou todos, se admin)"
  on public.orders for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));

create policy "order_items: ver dos próprios pedidos (ou todos, se admin)"
  on public.order_items for select to authenticated
  using (
    exists (
      select 1 from public.orders o
      where o.id = order_id
        and (o.user_id = (select auth.uid()) or (select public.is_admin()))
    )
  );

-- admins: sem políticas = nenhum acesso por clientes

-- ---------------------------------------------------------------------
-- Funções: quem pode executar
-- ---------------------------------------------------------------------
revoke execute on function public.set_updated_at()                          from public, anon, authenticated;
revoke execute on function public.handle_new_user()                         from public, anon, authenticated;
revoke execute on function public.is_admin()                                from public;
revoke execute on function public.owns_product(uuid)                        from public, anon;
revoke execute on function public.create_order_from_cart(text)              from public, anon;
revoke execute on function public.mark_order_paid(uuid, text, integer, text) from public, anon, authenticated;

-- anon precisa: a política de leitura de produtos chama is_admin() (retorna false sem login)
grant execute on function public.is_admin()                                 to anon, authenticated;
grant execute on function public.owns_product(uuid)                         to authenticated;
grant execute on function public.create_order_from_cart(text)               to authenticated;
grant execute on function public.mark_order_paid(uuid, text, integer, text) to service_role;
