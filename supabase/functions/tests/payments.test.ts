// deno test supabase/functions/tests/payments.test.ts
import { handleCheckout, safeReturnUrl, buildPreference, TERMS_VERSION, type CheckoutDeps } from '../create-checkout/handler.ts';
import { handleWebhook, type WebhookDeps, type Payment } from '../mp-webhook/handler.ts';

const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };
const ORDER = '11111111-2222-4333-8444-555555555555';
const SITE = 'https://hugvopixel.art';

// ---------------------------------------------------------------- checkout
function checkoutDeps(over: Partial<CheckoutDeps> = {}) {
  const calls = { attached: '' , prefBody: null as any, idem: '', terms: '' };
  const deps: CheckoutDeps = {
    siteOrigins: [SITE],
    webhookUrl: 'https://x.supabase.co/functions/v1/mp-webhook',
    getUser: async (h) => (h === 'Bearer good' ? { id: 'u1', email: 'a@b.com' } : null),
    createOrder: async () => ({ orderId: ORDER }),
    getOrder: async () => ({
      id: ORDER, total_cents: 7980, currency: 'BRL',
      order_items: [
        { product_id: 'p1', product_name: 'Pack Auras', unit_price_cents: 4990 },
        { product_id: 'p2', product_name: 'Asas', unit_price_cents: 2990 },
      ],
    }),
    attachPreference: async (_o, p) => { calls.attached = p; },
    recordTerms: async (_o, v) => { calls.terms = v; return true; },
    createPreference: async (body, idem) => { calls.prefBody = body; calls.idem = idem; return { id: 'pref-1', init_point: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=pref-1' }; },
    ...over,
  };
  return { deps, calls };
}
const post = (body: Record<string, unknown>, auth = 'Bearer good', origin = SITE) =>
  new Request('https://fn/create-checkout', { method: 'POST', headers: { Authorization: auth, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ termsVersion: TERMS_VERSION, ...body }) });

Deno.test('checkout: fluxo feliz cria preferência e devolve a URL', async () => {
  const { deps, calls } = checkoutDeps();
  const res = await handleCheckout(post({ returnUrl: `${SITE}/?x=1#y` }), deps);
  const body = await res.json();
  assert(res.status === 200, `status ${res.status}`);
  assert(body.url.includes('pref_id=pref-1'), 'url');
  assert(calls.attached === 'pref-1', 'preferência gravada no pedido');
  assert(calls.idem === ORDER, 'idempotência pelo id do pedido');
  assert(calls.prefBody.items.reduce((s: number, i: any) => s + i.unit_price, 0) === 79.8, 'soma dos itens');
  assert(calls.prefBody.back_urls.success === `${SITE}/?pedido=${ORDER}&retorno=sucesso`, 'url de retorno limpa (sem query/hash do navegador)');
  assert(calls.prefBody.items.every((i: any) => i.currency_id === 'BRL'), 'sempre BRL');
  assert(res.headers.get('Access-Control-Allow-Origin') === SITE, 'CORS para o site');
});

Deno.test('checkout: sem aceitar os termos (ou versão antiga) -> 400, sem criar pedido', async () => {
  let created = false;
  const { deps } = checkoutDeps({ createOrder: async () => { created = true; return { orderId: ORDER }; } });
  for (const termsVersion of [undefined, '', '2020-01-01']) {
    const res = await handleCheckout(post({ returnUrl: SITE, termsVersion }), deps);
    assert(res.status === 400 && (await res.json()).error === 'terms_not_accepted', String(termsVersion));
  }
  assert(!created, 'nenhum pedido criado');
});

Deno.test('checkout: aceite dos termos é gravado no pedido', async () => {
  const { deps, calls } = checkoutDeps();
  await handleCheckout(post({ returnUrl: SITE }), deps);
  assert(calls.terms === TERMS_VERSION, 'versão gravada');
});

Deno.test('checkout: sem login ou token inválido -> 401', async () => {
  const { deps } = checkoutDeps();
  assert((await handleCheckout(post({ returnUrl: SITE }, ''), deps)).status === 401, 'sem token');
  assert((await handleCheckout(post({ returnUrl: SITE }, 'Bearer fake'), deps)).status === 401, 'token falso');
});

Deno.test('checkout: URL de retorno de outro site é recusada (evita redirecionar para golpe)', async () => {
  const { deps } = checkoutDeps();
  assert((await handleCheckout(post({ returnUrl: 'https://golpe.com/' }), deps)).status === 400, 'outro domínio');
  assert(safeReturnUrl('javascript:alert(1)', [SITE]) === null, 'javascript:');
  assert(safeReturnUrl(`${SITE}.golpe.com/`, [SITE]) === null, 'subdomínio enganoso');
});

Deno.test('checkout: origem não permitida não recebe CORS', async () => {
  const { deps } = checkoutDeps();
  const res = await handleCheckout(post({ returnUrl: SITE }, 'Bearer good', 'https://golpe.com'), deps);
  assert(!res.headers.get('Access-Control-Allow-Origin'), 'sem CORS para golpe.com');
});

Deno.test('checkout: erros do banco viram respostas claras', async () => {
  for (const [code, status] of [['cart_empty', 400], ['email_not_confirmed', 403]] as const) {
    const { deps } = checkoutDeps({ createOrder: async () => ({ errorCode: code }) });
    const res = await handleCheckout(post({ returnUrl: SITE }), deps);
    assert(res.status === status && (await res.json()).error === code, code);
  }
  const { deps } = checkoutDeps({ createOrder: async () => ({ errorCode: 'algo interno do banco' }) });
  const res = await handleCheckout(post({ returnUrl: SITE }), deps);
  assert(res.status === 500 && (await res.json()).error === 'order_failed', 'detalhe interno não vaza');
});

Deno.test('checkout: total inconsistente não gera cobrança', async () => {
  const { deps, calls } = checkoutDeps({
    getOrder: async () => ({ id: ORDER, total_cents: 100, currency: 'BRL', order_items: [{ product_id: 'p1', product_name: 'x', unit_price_cents: 4990 }] }),
  });
  const res = await handleCheckout(post({ returnUrl: SITE }), deps);
  assert(res.status === 500 && !calls.prefBody, 'não chamou o Mercado Pago');
});

Deno.test('checkout: falha do Mercado Pago -> 502, sem gravar preferência', async () => {
  const { deps, calls } = checkoutDeps({ createPreference: async () => null });
  const res = await handleCheckout(post({ returnUrl: SITE }), deps);
  assert(res.status === 502 && !calls.attached, '502');
});

Deno.test('checkout: preferência exclui boleto e expira', () => {
  const p = buildPreference({ id: ORDER, total_cents: 100, currency: 'BRL', order_items: [{ product_id: 'p', product_name: 'n', unit_price_cents: 100 }] }, 'a@b.com', `${SITE}/`, 'https://w');
  assert(p.payment_methods.excluded_payment_types.some((t) => t.id === 'ticket'), 'sem boleto');
  assert(p.expires && p.external_reference === ORDER, 'expira e referencia o pedido');
});

// ---------------------------------------------------------------- webhook
function webhookDeps(payment: Payment | 'not_found' | null, over: Partial<WebhookDeps> = {}) {
  const calls = { paid: [] as unknown[], refunded: [] as unknown[] };
  const deps: WebhookDeps = {
    webhookSecret: '',
    log: () => {},
    getPayment: async () => payment,
    markPaid: async (...a) => { calls.paid.push(a); return {}; },
    markRefunded: async (...a) => { calls.refunded.push(a); return {}; },
    ...over,
  };
  return { deps, calls };
}
const notify = (id: string, type = 'payment', headers: Record<string, string> = {}) =>
  new Request(`https://fn/mp-webhook?data.id=${id}&type=${type}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ type, data: { id } }) });
const approved: Payment = { id: 123, status: 'approved', currency_id: 'BRL', transaction_amount: 79.8, external_reference: ORDER };

Deno.test('webhook: pagamento aprovado marca o pedido com o valor consultado no MP', async () => {
  const { deps, calls } = webhookDeps(approved);
  const res = await handleWebhook(notify('123'), deps);
  assert(res.status === 200, 'status');
  assert(JSON.stringify(calls.paid[0]) === JSON.stringify([ORDER, '123', 7980, 'BRL']), `chamada ${JSON.stringify(calls.paid)}`);
});

Deno.test('webhook: 0,1 + 0,2 de ponto flutuante não erra centavos', async () => {
  const { deps, calls } = webhookDeps({ ...approved, transaction_amount: 0.1 + 0.2 });
  await handleWebhook(notify('123'), deps);
  assert((calls.paid[0] as number[])[2] === 30, 'arredondou para 30 centavos');
});

Deno.test('webhook: pendente/recusado não libera nada', async () => {
  for (const status of ['pending', 'in_process', 'rejected', 'cancelled']) {
    const { deps, calls } = webhookDeps({ ...approved, status });
    const res = await handleWebhook(notify('123'), deps);
    assert(res.status === 200 && calls.paid.length === 0, status);
  }
});

Deno.test('webhook: reembolso e chargeback retiram o acesso', async () => {
  for (const status of ['refunded', 'charged_back']) {
    const { deps, calls } = webhookDeps({ ...approved, status });
    await handleWebhook(notify('123'), deps);
    assert(calls.refunded.length === 1, status);
  }
});

Deno.test('webhook: aviso falso (pagamento inexistente) é ignorado', async () => {
  const { deps, calls } = webhookDeps('not_found');
  const res = await handleWebhook(notify('999'), deps);
  assert(res.status === 200 && calls.paid.length === 0, 'ignorado');
});

Deno.test('webhook: falha temporária do MP pede reenvio', async () => {
  const { deps } = webhookDeps(null);
  assert((await handleWebhook(notify('123'), deps)).status === 502, '502');
});

Deno.test('webhook: entradas estranhas são ignoradas', async () => {
  const { deps, calls } = webhookDeps(approved);
  for (const req of [notify('123', 'merchant_order'), notify('abc'), notify('1; drop table')]) {
    assert((await handleWebhook(req, deps)).status === 200, 'ignora');
  }
  assert(calls.paid.length === 0, 'nada pago');
  assert((await handleWebhook(new Request('https://fn/mp-webhook'), deps)).status === 405, 'GET');
});

Deno.test('webhook: pagamento de outra loja / moeda diferente não libera', async () => {
  let r = webhookDeps({ ...approved, external_reference: 'pedido-de-outro-sistema' });
  await handleWebhook(notify('123'), r.deps);
  assert(r.calls.paid.length === 0, 'referência estranha');
  r = webhookDeps({ ...approved, currency_id: 'USD' });
  await handleWebhook(notify('123'), r.deps);
  assert(r.calls.paid.length === 0, 'moeda');
});

Deno.test('webhook: valor divergente não fica reenviando; erro temporário do banco reenvia', async () => {
  let r = webhookDeps(approved, { markPaid: async () => ({ error: 'amount_mismatch' }) });
  assert((await handleWebhook(notify('123'), r.deps)).status === 200, 'erro de negócio: 200');
  r = webhookDeps(approved, { markPaid: async () => ({ error: 'connection reset' }) });
  assert((await handleWebhook(notify('123'), r.deps)).status === 500, 'erro temporário: 500');
});

Deno.test('webhook: assinatura do Mercado Pago', async () => {
  const secret = 'segredo-teste';
  const ts = '1700000000';
  const manifest = `id:123;request-id:req-1;ts:${ts};`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(manifest)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  let r = webhookDeps(approved, { webhookSecret: secret });
  assert((await handleWebhook(notify('123', 'payment', { 'x-signature': `ts=${ts},v1=${sig}`, 'x-request-id': 'req-1' }), r.deps)).status === 200, 'assinatura válida');
  assert(r.calls.paid.length === 1, 'pagou');
  r = webhookDeps(approved, { webhookSecret: secret });
  assert((await handleWebhook(notify('123', 'payment', { 'x-signature': `ts=${ts},v1=${'0'.repeat(64)}`, 'x-request-id': 'req-1' }), r.deps)).status === 401, 'assinatura falsa');
  assert((await handleWebhook(notify('123'), r.deps)).status === 401, 'sem assinatura');
  assert(r.calls.paid.length === 0, 'nada pago');
});
