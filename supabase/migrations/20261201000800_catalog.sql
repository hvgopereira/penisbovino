-- =====================================================================
-- Loja Hugvo — catálogo: categoria, promoção e destaque
-- * category: filtro da loja (mesmas categorias do portfólio + efeitos)
-- * compare_at_*: preço "de" (riscado). Só vale se for MAIOR que o preço atual.
--   O valor cobrado continua sendo price_*_cents (calculado no banco).
-- * is_featured: aparece primeiro no carrossel da página inicial
-- =====================================================================

alter table public.products
  add column category text not null default 'other'
    check (category in ('outfits', 'monsters', 'items', 'decorations', 'effects', 'other')),
  add column compare_at_brl_cents integer,
  add column compare_at_usd_cents integer,
  add column is_featured boolean not null default false;

alter table public.products
  add constraint products_compare_at_brl_valid
    check (compare_at_brl_cents is null or compare_at_brl_cents > price_brl_cents),
  add constraint products_compare_at_usd_valid
    check (compare_at_usd_cents is null or compare_at_usd_cents > price_usd_cents);

create index products_category_idx on public.products (category) where is_active;
