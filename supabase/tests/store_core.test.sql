-- Security tests for 20261201000000_store_core.sql (run with run-local-tests.sh)
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = notice;

-- ---------- fixtures (as postgres) ----------
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a', 'a@x.com', now(), '{"lang":"en","display_name":"Ana"}'),
 ('00000000-0000-0000-0000-00000000000b', 'b@x.com', now(), '{"lang":"xx"}'),
 ('00000000-0000-0000-0000-00000000000c', 'c@x.com', null,  '{}'),
 ('00000000-0000-0000-0000-00000000000d', 'admin@x.com', now(), '{}');
insert into public.admins (user_id) values ('00000000-0000-0000-0000-00000000000d');
insert into public.products (id, slug, name_pt, name_en, price_brl_cents, price_usd_cents, is_active) values
 ('10000000-0000-0000-0000-000000000001', 'pack-auras', 'Pack Auras', 'Auras Pack', 1990, 499, true),
 ('10000000-0000-0000-0000-000000000002', 'wings',      'Asas',       'Wings',      2990, 699, true),
 ('10000000-0000-0000-0000-000000000003', 'secret',     'Rascunho',   'Draft',      9990, 1999, false);
insert into public.product_files (product_id, storage_path, file_name) values
 ('10000000-0000-0000-0000-000000000001', 'packs/auras.zip', 'auras.zip');

\echo '--- perfis criados automaticamente'
select test.ok((select count(*) from public.profiles) = 4, 'trigger cria um perfil por conta');
select test.ok((select preferred_language from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = 'pt', 'idioma inválido vira pt');

\echo '--- visitante (anon)'
set role anon; select test.as_user(null);
select test.ok((select count(*) from public.products) = 2, 'anon vê só packs ativos');
select test.throws('select * from public.product_files', 'anon lê arquivos dos packs');
select test.throws('select * from public.orders', 'anon lê pedidos');
select test.throws('select public.create_order_from_cart()', 'anon cria pedido');
select test.throws($$insert into public.products (slug,name_pt,name_en,price_brl_cents,price_usd_cents) values ('x','x','x',100,100)$$, 'anon cria produto');
reset role;

\echo '--- cliente A'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.ok((select count(*) from public.products) = 2, 'cliente não vê pack inativo');
select test.ok((select count(*) from public.product_files) = 0, 'cliente não vê arquivos dos packs');
-- update sem permissão de linha não gera erro, só não altera nada: conferido abaixo
update public.products set price_brl_cents = 100;
select test.ok((select price_brl_cents from public.products where slug = 'pack-auras') = 1990, 'cliente não consegue alterar preço');
select test.throws($$insert into public.admins values ('00000000-0000-0000-0000-00000000000a')$$, 'cliente se torna admin');
select test.ok(not private.is_admin(), 'cliente não é admin');
select test.ok((select count(*) from public.profiles) = 1, 'cliente vê só o próprio perfil');
update public.profiles set display_name = 'Ana B.';
select test.ok((select display_name from public.profiles) = 'Ana B.', 'cliente edita o próprio nome');
select test.throws($$update public.profiles set id = '00000000-0000-0000-0000-00000000000b'$$, 'cliente troca o id do perfil');
select test.throws($$update public.profiles set created_at = now() - interval '1 year'$$, 'cliente altera created_at');

insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000001');
insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000002');
select test.throws($$insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000001')$$, 'cliente coloca item no carrinho de outro');
select test.throws($$insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000003')$$, 'cliente adiciona pack inativo');
select test.throws($$insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000001')$$, 'item duplicado no carrinho');
select test.throws($$insert into public.orders (user_id, currency, total_cents) values ('00000000-0000-0000-0000-00000000000a','BRL',1)$$, 'cliente cria pedido direto com preço próprio');
select test.throws($$select public.create_order_from_cart('EUR')$$, 'moeda inválida');

select public.create_order_from_cart('BRL') as order_id \gset
select test.ok((select total_cents from public.orders where id = :'order_id') = 4980, 'total calculado pelo servidor (19,90 + 29,90)');
select test.ok((select count(*) from public.order_items where order_id = :'order_id') = 2, 'itens copiados para o pedido');
select test.throws($$update public.orders set status = 'paid'$$, 'cliente marca o próprio pedido como pago');
select test.throws(format($$select public.mark_order_paid(%L, 'fake', 4980, 'BRL')$$, :'order_id'), 'cliente chama mark_order_paid');
select test.ok(not private.owns_product('10000000-0000-0000-0000-000000000001'), 'pedido pendente não dá posse');

select public.create_order_from_cart('BRL') as order_id2 \gset
select test.ok((select status from public.orders where id = :'order_id') = 'cancelled', 'novo pedido cancela o pendente anterior');
reset role;

\echo '--- cliente B (isolamento)'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000b');
select test.ok((select count(*) from public.orders) = 0, 'B não vê pedidos de A');
select test.ok((select count(*) from public.order_items) = 0, 'B não vê itens de A');
select test.ok((select count(*) from public.cart_items) = 0, 'B não vê carrinho de A');
delete from public.cart_items;
reset role;
select test.ok((select count(*) from public.cart_items) = 2, 'B não apaga carrinho de A');

\echo '--- conta sem email confirmado'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000c');
insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000c', '10000000-0000-0000-0000-000000000001');
select test.throws($$select public.create_order_from_cart()$$, 'pedido sem email confirmado');
reset role;

\echo '--- webhook (service_role)'
set role service_role;
select test.throws(format($$select public.mark_order_paid(%L, 'mp-1', 100, 'BRL')$$, :'order_id2'), 'pagamento com valor errado');
select test.throws(format($$select public.mark_order_paid(%L, 'mp-1', 4980, 'USD')$$, :'order_id2'), 'pagamento com moeda errada');
select test.ok(public.mark_order_paid(:'order_id2', 'mp-1', 4980, 'BRL') = 'paid', 'pagamento correto marca como pago');
select test.ok(public.mark_order_paid(:'order_id2', 'mp-1', 4980, 'BRL') = 'paid', 'webhook repetido é idempotente');
select test.throws(format($$select public.mark_order_paid(%L, 'mp-2', 4980, 'BRL')$$, :'order_id2'), 'segundo pagamento diferente no mesmo pedido');
reset role;

\echo '--- depois do pagamento'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.ok(private.owns_product('10000000-0000-0000-0000-000000000001'), 'A possui o pack pago');
select test.ok((select count(*) from public.cart_items) = 0, 'itens pagos saíram do carrinho');
select test.throws($$insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000001')$$, 'recomprar pack já comprado');
select test.ok((select count(*) from public.product_files) = 0, 'comprar não libera a tabela de arquivos (entrega será por link temporário)');
reset role;

\echo '--- admin'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000d');
select test.ok(private.is_admin(), 'admin reconhecido');
select test.ok((select count(*) from public.products) = 3, 'admin vê packs inativos');
update public.products set price_brl_cents = 2490 where slug = 'pack-auras';
select test.ok((select price_brl_cents from public.products where slug = 'pack-auras') = 2490, 'admin altera preço');
select test.ok((select count(*) from public.orders) = 2, 'admin vê todos os pedidos');
select test.throws($$update public.orders set status = 'refunded'$$, 'nem admin altera status pelo navegador');
reset role;

\echo '--- preço antigo preservado no pedido'
select test.ok((select unit_price_cents from public.order_items where order_id = :'order_id2' and product_id = '10000000-0000-0000-0000-000000000001') = 1990, 'pedido guarda o preço da hora da compra');

\echo '--- pagamento: preferência e reembolso'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.throws(format($$select public.attach_order_preference(%L, 'pref-x')$$, :'order_id2'), 'cliente grava preferência de pagamento');
select test.throws(format($$select public.mark_order_refunded(%L, 'mp-1')$$, :'order_id2'), 'cliente marca reembolso');
reset role;
set role service_role;
select test.throws(format($$select public.attach_order_preference(%L, 'pref-x')$$, :'order_id2'), 'preferência em pedido já pago');
select test.throws(format($$select public.mark_order_refunded(%L, 'outro-pagamento')$$, :'order_id2'), 'reembolso de outro pagamento');
select test.ok(public.mark_order_refunded(:'order_id2', 'mp-1') = 'refunded', 'reembolso correto');
select test.ok(public.mark_order_refunded(:'order_id2', 'mp-1') = 'refunded', 'reembolso repetido é idempotente');
reset role;
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.ok(not private.owns_product('10000000-0000-0000-0000-000000000001'), 'reembolso retira o acesso ao pack');
insert into public.cart_items (user_id, product_id) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000002');
select public.create_order_from_cart('BRL') as order_id3 \gset
reset role;
set role service_role;
select public.attach_order_preference(:'order_id3', 'pref-123');
select test.ok((select provider_preference_id from public.orders where id = :'order_id3') = 'pref-123', 'servidor grava preferência no pedido pendente');
reset role;

\echo '--- biblioteca: pack desativado continua visível para quem comprou'
-- B compra o pack 'secret' (inativo) por um pedido pago criado pelo servidor
insert into public.orders (id, user_id, status, currency, total_cents, paid_at, provider_payment_id)
  values ('20000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000b', 'paid', 'BRL', 9990, now(), 'mp-lib');
insert into public.order_items (order_id, product_id, product_name, unit_price_cents)
  values ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'Rascunho', 9990);
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000b');
select test.ok(exists (select 1 from public.products where slug = 'secret'), 'comprador vê o pack inativo que comprou');
reset role;
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.ok(not exists (select 1 from public.products where slug = 'secret'), 'quem não comprou não vê o pack inativo');
reset role;
set role anon; select test.as_user(null);
select test.ok(not exists (select 1 from public.products where slug = 'secret'), 'visitante não vê o pack inativo');
reset role;

\echo '--- servidor (Edge Functions) lê pedidos'
set role service_role;
select test.ok((select count(*) from public.orders) >= 1, 'service_role lê pedidos');
select test.ok((select count(*) from public.order_items) >= 1, 'service_role lê itens dos pedidos');
reset role;

\echo '--- dono: vira admin só ao confirmar o email'
insert into private.admin_emails (email) values ('dono@exemplo.com');
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000e1', 'Dono@Exemplo.com', null);
select test.ok(not exists (select 1 from public.admins where user_id = '00000000-0000-0000-0000-0000000000e1'), 'email não confirmado não vira admin');
update auth.users set email_confirmed_at = now() where id = '00000000-0000-0000-0000-0000000000e1';
select test.ok(exists (select 1 from public.admins where user_id = '00000000-0000-0000-0000-0000000000e1'), 'ao confirmar, o dono vira admin (email sem diferenciar maiúsculas)');
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000e2', 'outro@exemplo.com', now());
select test.ok(not exists (select 1 from public.admins where user_id = '00000000-0000-0000-0000-0000000000e2'), 'outro email confirmado não vira admin');

set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.ok((select count(*) from public.admins) = 0, 'cliente não vê a lista de admins');
select test.throws('select * from public.admin_orders()', 'cliente lista vendas');
select test.throws('select * from private.admin_emails', 'cliente lê emails de dono');
reset role;
set role anon; select test.as_user(null);
select test.throws('select * from public.admin_orders()', 'visitante lista vendas');
reset role;
set role authenticated; select test.as_user('00000000-0000-0000-0000-0000000000e1');
select test.ok((select count(*) from public.admins) = 1, 'dono vê só a própria linha de admin');
select test.ok((select count(*) from public.admin_orders() where buyer_email = 'a@x.com') >= 1, 'dono vê vendas com email do comprador');
reset role;

\echo '--- catálogo: promoção válida'
select test.throws($$update public.products set compare_at_brl_cents = 100 where slug = 'wings'$$, 'preço "de" menor que o preço atual');
select test.throws($$update public.products set category = 'qualquer' where slug = 'wings'$$, 'categoria inválida');
update public.products set compare_at_brl_cents = 3990, category = 'effects', is_featured = true where slug = 'wings';
select test.ok((select compare_at_brl_cents from public.products where slug = 'wings') = 3990, 'promoção válida salva');

\echo '--- aceite dos termos e enquadramento da capa'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000a');
select test.throws(format($$select public.record_order_terms(%L, '2026-12-01')$$, :'order_id3'), 'cliente grava aceite dos termos sozinho');
select test.throws($$update public.orders set terms_version = '2026-12-01'$$, 'cliente altera aceite no pedido');
reset role;
set role service_role;
select test.throws(format($$select public.record_order_terms(%L, 'qualquer')$$, :'order_id3'), 'versão dos termos inválida');
select public.record_order_terms(:'order_id3', '2026-12-01');
select test.ok((select terms_version = '2026-12-01' and terms_accepted_at is not null from public.orders where id = :'order_id3'), 'servidor registra o aceite no pedido');
reset role;
select test.throws($$update public.products set cover_zoom = 5 where slug = 'wings'$$, 'zoom fora do limite');
select test.throws($$update public.products set cover_fit = 'stretch' where slug = 'wings'$$, 'modo de capa inválido');

\echo '--- registro de acesso aos arquivos'
set role authenticated; select test.as_user('00000000-0000-0000-0000-00000000000b');
select test.throws($$select * from public.download_log$$, 'cliente lê o registro de downloads');
select test.throws($$insert into public.download_log (product_id, purpose, files) values ('10000000-0000-0000-0000-000000000003', 'download', '{a}')$$, 'cliente grava no registro');
select test.throws($$select public.paid_order_for_product('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000003')$$, 'cliente chama a checagem de compra do servidor');
select test.throws($$select public.record_download(null, null, '10000000-0000-0000-0000-000000000003', 'download', '{a}', null, null)$$, 'cliente registra download falso');
select test.throws($$select * from public.admin_order_access('20000000-0000-0000-0000-000000000001')$$, 'cliente vê histórico de acesso');
reset role;
set role service_role;
select test.ok(public.paid_order_for_product('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000003') = '20000000-0000-0000-0000-000000000001', 'servidor acha o pedido pago do pack');
select test.ok(public.paid_order_for_product('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000003') is null, 'quem não comprou não tem pedido pago');
select public.record_download('00000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'download', '{sprite.png}', '203.0.113.9', 'Teste/1.0');
select public.record_download('00000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003', 'view', '{sprite.png}', 'nao-e-ip', 'Teste/1.0');
select test.ok((select count(*) from public.download_log) = 2 and (select count(*) from public.download_log where ip is null) = 1, 'servidor registra acessos (IP malformado vira nulo)');
select test.throws($$select public.record_download(null, null, '10000000-0000-0000-0000-000000000003', 'roubo', '{a}', null, null)$$, 'finalidade inválida');
reset role;
set role authenticated; select test.as_user('00000000-0000-0000-0000-0000000000e1');
select test.ok((select downloads from public.admin_orders() where id = '20000000-0000-0000-0000-000000000001') = 1, 'painel mostra quantos downloads o pedido teve');
select test.ok((select first_access_at is not null from public.admin_orders() where id = '20000000-0000-0000-0000-000000000001'), 'painel mostra o primeiro acesso');
select test.ok((select count(*) from public.admin_order_access('20000000-0000-0000-0000-000000000001') where ip = '203.0.113.9') = 1, 'dono vê o histórico com IP');
reset role;
\echo '--- reembolso tira o acesso'
set role service_role;
update public.orders set status = 'refunded' where id = '20000000-0000-0000-0000-000000000001';
select test.ok(public.paid_order_for_product('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000003') is null, 'pedido reembolsado não dá mais acesso aos arquivos');
reset role;

\echo '--- cópias personalizadas: bucket privado, só servidor'
select test.ok((select not public from storage.buckets where id = 'product-deliveries'), 'bucket de entregas é privado');
select test.ok(not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and (qual like '%product-deliveries%' or with_check like '%product-deliveries%')), 'nenhuma política abre as entregas para clientes');

\echo 'TODOS OS TESTES PASSARAM'
