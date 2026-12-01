-- The Edge Functions (service_role, server-only) need to read orders/items.
-- Tables created through the Management API did not receive Supabase's usual
-- default grants for service_role, so they are granted explicitly here.
-- service_role never reaches the browser; RLS still protects anon/authenticated.

grant select, insert, update, delete on
  public.admins, public.profiles, public.products, public.product_files,
  public.cart_items, public.orders, public.order_items
to service_role;

-- future tables created by this role also get them
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
