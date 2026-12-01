-- =====================================================================
-- Loja Hugvo — etapa 7: painel do dono
-- * private.admin_emails: emails que viram admin ao CONFIRMAR o email
--   (preenchida direto no banco; não fica no repositório).
-- * O site descobre se o usuário é admin lendo a própria linha em admins.
-- * admin_orders(): vendas com o email do comprador, só para admins.
-- =====================================================================

create table private.admin_emails (
  email text primary key check (email = lower(btrim(email)))
);
revoke all on private.admin_emails from public, anon, authenticated;

create or replace function private.promote_listed_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email_confirmed_at is not null
     and exists (select 1 from private.admin_emails a where a.email = lower(new.email)) then
    insert into public.admins (user_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;

revoke execute on function private.promote_listed_admin() from public, anon, authenticated;

create trigger on_auth_user_confirmed_admin
  after insert or update of email_confirmed_at on auth.users
  for each row execute function private.promote_listed_admin();

-- the site checks "am I admin?" by reading its own row (nothing else)
grant select on public.admins to authenticated;
create policy "admins: ver a própria linha"
  on public.admins for select to authenticated
  using (user_id = (select auth.uid()));

-- sales list with buyer email (admins only)
create or replace function public.admin_orders(p_limit integer default 200)
returns table (
  id uuid,
  created_at timestamptz,
  paid_at timestamptz,
  status public.order_status,
  currency text,
  total_cents integer,
  buyer_email text,
  items text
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
            from public.order_items oi where oi.order_id = o.id)
  from public.orders o
  left join auth.users u on u.id = o.user_id
  where o.status in ('paid', 'pending', 'refunded')
  order by o.created_at desc
  limit least(greatest(coalesce(p_limit, 200), 1), 1000);
end;
$$;

revoke execute on function public.admin_orders(integer) from public, anon;
grant execute on function public.admin_orders(integer) to authenticated;
