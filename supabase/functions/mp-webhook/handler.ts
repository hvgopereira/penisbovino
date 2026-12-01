// Recebe avisos do Mercado Pago. Nunca confia no conteúdo do aviso:
// o pagamento é sempre consultado na API do Mercado Pago com o token da loja.

export interface Payment {
  id: number | string;
  status: string;
  currency_id: string;
  transaction_amount: number;
  external_reference: string | null;
}

export interface WebhookDeps {
  webhookSecret: string;                 // vazio = assinatura não verificada (ainda seguro: o pagamento é consultado)
  getPayment(id: string): Promise<Payment | 'not_found' | null>; // null = falha temporária
  markPaid(orderId: string, paymentId: string, amountCents: number, currency: string): Promise<{ error?: string }>;
  markRefunded(orderId: string, paymentId: string): Promise<{ error?: string }>;
  log(...args: unknown[]): void;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Erros de negócio: não adianta o Mercado Pago tentar de novo
const FINAL_ERRORS = ['amount_mismatch', 'order_not_payable', 'order_not_found', 'order_not_refundable'];

const ok = (msg = 'ok') => new Response(msg, { status: 200 });

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Formato do Mercado Pago: x-signature "ts=...,v1=..." sobre "id:<data.id>;request-id:<x-request-id>;ts:<ts>;"
export async function validSignature(req: Request, dataId: string, secret: string): Promise<boolean> {
  const header = req.headers.get('x-signature') ?? '';
  const requestId = req.headers.get('x-request-id') ?? '';
  const parts = Object.fromEntries(header.split(',').map((p) => p.trim().split('=', 2)));
  if (!parts.ts || !parts.v1) return false;
  let manifest = `id:${dataId.toLowerCase()};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${parts.ts};`;
  return timingSafeEqual(await hmacHex(secret, manifest), parts.v1);
}

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method !== 'POST') return new Response('method_not_allowed', { status: 405 });

  const url = new URL(req.url);
  let body: Record<string, any> = {};
  try {
    body = await req.json();
  } catch {
    // alguns avisos vêm só na URL
  }

  const type = body.type ?? body.topic ?? url.searchParams.get('type') ?? url.searchParams.get('topic');
  const dataId = String(body.data?.id ?? url.searchParams.get('data.id') ?? url.searchParams.get('id') ?? '');

  if (type !== 'payment') return ok('ignored');
  if (!/^\d{1,20}$/.test(dataId)) return ok('ignored');

  if (deps.webhookSecret && !(await validSignature(req, url.searchParams.get('data.id') ?? dataId, deps.webhookSecret))) {
    deps.log('assinatura inválida', dataId);
    return new Response('invalid_signature', { status: 401 });
  }

  const payment = await deps.getPayment(dataId);
  if (payment === 'not_found') return ok('not_found'); // aviso falso ou de outra conta
  if (!payment) return new Response('payment_lookup_failed', { status: 502 }); // falha temporária: reenviar

  const orderId = payment.external_reference ?? '';
  if (!UUID_RE.test(orderId)) return ok('not_ours');

  const paymentId = String(payment.id);
  let result: { error?: string } = {};

  if (payment.status === 'approved') {
    if (payment.currency_id !== 'BRL') return ok('wrong_currency');
    result = await deps.markPaid(orderId, paymentId, Math.round(payment.transaction_amount * 100), 'BRL');
  } else if (payment.status === 'refunded' || payment.status === 'charged_back') {
    result = await deps.markRefunded(orderId, paymentId);
  } else {
    return ok(`status_${payment.status}`); // pending, in_process, rejected...: nada a fazer
  }

  if (result.error) {
    deps.log('falha ao atualizar pedido', orderId, paymentId, result.error);
    if (FINAL_ERRORS.some((e) => result.error!.includes(e))) return ok('rejected');
    return new Response('retry', { status: 500 }); // erro temporário: Mercado Pago reenvia
  }
  return ok();
}
