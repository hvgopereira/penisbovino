// Cria o pedido (preço calculado no banco) e a preferência de pagamento do
// Mercado Pago. Tudo o que vem do navegador é tratado como não confiável.

export interface OrderItem {
  product_id: string;
  product_name: string;
  unit_price_cents: number;
}

export interface Order {
  id: string;
  total_cents: number;
  currency: string;
  order_items: OrderItem[];
}

// Version of the Terms of Use / Privacy Policy the buyer must accept (#termos on the site)
export const TERMS_VERSION = '2026-12-02';

export interface CheckoutDeps {
  siteOrigins: string[];          // origens permitidas (CORS e URLs de retorno)
  webhookUrl: string;
  getUser(authHeader: string): Promise<{ id: string; email: string } | null>;
  createOrder(authHeader: string): Promise<{ orderId?: string; errorCode?: string }>;
  getOrder(orderId: string): Promise<Order | null>;
  attachPreference(orderId: string, preferenceId: string): Promise<void>;
  recordTerms(orderId: string, version: string): Promise<boolean>;
  createPreference(body: unknown, idempotencyKey: string): Promise<{ id: string; init_point: string } | null>;
}

const USER_ERRORS: Record<string, number> = {
  cart_empty: 400,
  email_not_confirmed: 403,
  not_authenticated: 401,
};

export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });
}

// Só aceita voltar para uma página do próprio site
export function safeReturnUrl(raw: unknown, allowed: string[]): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  try {
    const url = new URL(raw);
    if (!allowed.includes(url.origin)) return null;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

export function buildPreference(order: Order, email: string, returnUrl: string, webhookUrl: string) {
  const back = (status: string) => `${returnUrl}?pedido=${order.id}&retorno=${status}`;
  return {
    items: order.order_items.map((item) => ({
      id: item.product_id,
      title: item.product_name.slice(0, 120),
      quantity: 1,
      currency_id: 'BRL',
      unit_price: item.unit_price_cents / 100,
    })),
    payer: { email },
    external_reference: order.id,
    back_urls: { success: back('sucesso'), pending: back('pendente'), failure: back('falha') },
    auto_return: 'approved',
    notification_url: webhookUrl,
    statement_descriptor: 'HUGVO PIXELART',
    // Pix e cartão; boleto fica de fora (compensa em dias, e o produto é imediato)
    payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'atm' }], installments: 3 },
    expires: true,
    expiration_date_to: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    metadata: { order_id: order.id },
  };
}

export async function handleCheckout(req: Request, deps: CheckoutDeps): Promise<Response> {
  const cors = corsHeaders(req.headers.get('Origin'), deps.siteOrigins);

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);

  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return json(401, { error: 'not_authenticated' }, cors);

  const user = await deps.getUser(auth);
  if (!user) return json(401, { error: 'not_authenticated' }, cors);

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    // corpo vazio ou inválido: tratado abaixo
  }
  const returnUrl = safeReturnUrl(body.returnUrl, deps.siteOrigins);
  if (!returnUrl) return json(400, { error: 'invalid_return_url' }, cors);
  if (body.termsVersion !== TERMS_VERSION) return json(400, { error: 'terms_not_accepted' }, cors);

  const created = await deps.createOrder(auth);
  if (!created.orderId) {
    const code = created.errorCode ?? 'order_failed';
    return json(USER_ERRORS[code] ?? 500, { error: USER_ERRORS[code] ? code : 'order_failed' }, cors);
  }

  const order = await deps.getOrder(created.orderId);
  if (!order || order.currency !== 'BRL' || !order.order_items?.length) {
    return json(500, { error: 'order_failed' }, cors);
  }

  // Prova do aceite dos termos nesta compra
  if (!(await deps.recordTerms(order.id, TERMS_VERSION))) return json(500, { error: 'order_failed' }, cors);

  // Conferência de consistência: soma dos itens = total do pedido
  const sum = order.order_items.reduce((s, i) => s + i.unit_price_cents, 0);
  if (sum !== order.total_cents) return json(500, { error: 'order_failed' }, cors);

  const preference = await deps.createPreference(
    buildPreference(order, user.email, returnUrl, deps.webhookUrl),
    order.id,
  );
  if (!preference?.id || !preference.init_point) return json(502, { error: 'payment_provider_error' }, cors);

  await deps.attachPreference(order.id, preference.id);
  return json(200, { url: preference.init_point, orderId: order.id }, cors);
}
