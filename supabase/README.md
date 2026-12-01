# Loja — banco de dados (Supabase)

- `migrations/` — estrutura do banco, aplicada em ordem. Nunca edite uma migração já aplicada; crie uma nova.
- `tests/` — testes de segurança rodando num Postgres local que simula o Supabase:

```bash
PGHOST=... PGPORT=... PGUSER=postgres supabase/tests/run-local-tests.sh
```

## Regras de segurança (resumo)
- Preço e status de pagamento nunca vêm do navegador.
- Pedido: só via `create_order_from_cart()` (exige email confirmado; total calculado no banco).
- Pago: só via `mark_order_paid()`, executável apenas pelo `service_role` (webhook do Mercado Pago), conferindo valor e moeda.
- Arquivos dos packs (`product_files`) não são visíveis a clientes; a entrega será por link temporário.
- Admins: tabela `admins`, editável só pelo painel do Supabase.

## Alertas esperados do Security Advisor
- `rls_enabled_no_policy` em `admins`: proposital (nenhum acesso pela API).
- `authenticated_security_definer_function_executable` em `create_order_from_cart`: é a porta de entrada dos pedidos; valida login, email confirmado e calcula o total no banco.
- `authenticated_security_definer_function_executable` em `admin_orders`: verifica `is_admin()` antes de qualquer leitura.

## Dono / admins
Emails em `private.admin_emails` (preenchida direto no banco, fora do repositório) viram admin ao confirmar o email.
