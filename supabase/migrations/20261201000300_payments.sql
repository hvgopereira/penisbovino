-- =====================================================================
-- Loja Hugvo — etapa 5: pagamento (Mercado Pago)
-- Funções executáveis apenas pelo service_role (Edge Functions).
-- =====================================================================

-- Guarda o id da preferência de pagamento criada para um pedido pendente
create or replace function public.attach_order_preference(p_order_id uuid, p_preference_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_preference_id is null or btrim(p_preference_id) = '' or char_length(p_preference_id) > 200 then
    raise exception 'invalid_preference_id' using errcode = '22023';
  end if;

  update public.orders
     set provider_preference_id = p_preference_id
   where id = p_order_id
     and status = 'pending';

  if not found then
    raise exception 'order_not_pending' using errcode = '22023';
  end if;
end;
$$;

-- Reembolso / chargeback: o pedido deixa de dar acesso aos packs
create or replace function public.mark_order_refunded(p_order_id uuid, p_payment_id text)
returns public.order_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

  if v_order.status = 'refunded' then
    return v_order.status;
  end if;

  if v_order.status <> 'paid' or v_order.provider_payment_id is distinct from p_payment_id then
    raise exception 'order_not_refundable' using errcode = '22023';
  end if;

  update public.orders set status = 'refunded' where id = p_order_id;
  return 'refunded';
end;
$$;

revoke execute on function public.attach_order_preference(uuid, text) from public, anon, authenticated;
revoke execute on function public.mark_order_refunded(uuid, text)     from public, anon, authenticated;
grant  execute on function public.attach_order_preference(uuid, text) to service_role;
grant  execute on function public.mark_order_refunded(uuid, text)     to service_role;
