// Entrega os arquivos de um pack comprado: confere a compra no servidor,
// gera links temporários e registra cada acesso (conta, pedido, arquivos,
// data/hora, IP e navegador). É a prova de entrega em disputas.

export interface PackFile {
  name: string;
  size: number;
}

export interface PackFilesDeps {
  siteOrigins: string[];
  getUser(authHeader: string): Promise<{ id: string } | null>;
  paidOrderFor(userId: string, productId: string): Promise<string | null>;
  listFiles(productId: string): Promise<PackFile[] | null>;
  signUrls(paths: string[], seconds: number, download: boolean): Promise<(string | null)[] | null>;
  recordAccess(entry: {
    userId: string;
    orderId: string;
    productId: string;
    purpose: 'view' | 'download';
    files: string[];
    ip: string | null;
    userAgent: string | null;
  }): Promise<boolean>;
}

export const LINK_SECONDS = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTIONS = ['list', 'view', 'download'] as const;
type Action = typeof ACTIONS[number];

export function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Vary': 'Origin',
  };
  if (origin && allowed.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export function clientIp(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = forwarded || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || '';
  return /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : null;
}

export async function handlePackFiles(req: Request, deps: PackFilesDeps): Promise<Response> {
  const cors = corsHeaders(req.headers.get('Origin'), deps.siteOrigins);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json(401, { error: 'not_authenticated' }, cors);
  const user = await deps.getUser(authHeader);
  if (!user) return json(401, { error: 'not_authenticated' }, cors);

  let body: { productId?: unknown; action?: unknown; files?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'invalid_body' }, cors);
  }
  const productId = typeof body.productId === 'string' ? body.productId.toLowerCase() : '';
  const action = body.action as Action;
  if (!UUID_RE.test(productId) || !ACTIONS.includes(action)) return json(400, { error: 'invalid_body' }, cors);

  const orderId = await deps.paidOrderFor(user.id, productId);
  if (!orderId) return json(403, { error: 'not_owned' }, cors);

  const available = await deps.listFiles(productId);
  if (!available) return json(500, { error: 'storage_error' }, cors);
  if (action === 'list') return json(200, { files: available }, cors);

  // only files that really belong to this pack; no paths from the browser
  const wanted = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === 'string') : [];
  const names = new Set(available.map((f) => f.name));
  const files = wanted.length ? [...new Set(wanted)].filter((n) => names.has(n)) : [...names];
  if (!files.length || files.length > 500) return json(400, { error: 'no_files' }, cors);

  // record first: no link is handed out without a record
  const recorded = await deps.recordAccess({
    userId: user.id,
    orderId,
    productId,
    purpose: action,
    files,
    ip: clientIp(req),
    userAgent: req.headers.get('User-Agent')?.slice(0, 300) ?? null,
  });
  if (!recorded) return json(500, { error: 'record_failed' }, cors);

  const urls = await deps.signUrls(files.map((n) => `${productId}/${n}`), LINK_SECONDS, action === 'download');
  if (!urls || urls.length !== files.length || urls.some((u) => !u)) return json(500, { error: 'storage_error' }, cors);
  return json(200, { files: files.map((name, i) => ({ name, url: urls[i] })) }, cors);
}
