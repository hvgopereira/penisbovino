-- =====================================================================
-- Loja Hugvo — etapa 6: biblioteca do comprador
-- Quem comprou um pack continua vendo o pack (nome/capa) mesmo que ele
-- seja desativado na loja depois. A vitrine filtra is_active no site.
-- =====================================================================

create policy "products: comprador vê o que comprou"
  on public.products for select to authenticated
  using ((select private.owns_product(id)));
