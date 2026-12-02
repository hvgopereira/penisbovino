// Entrega os arquivos de um pack comprado: confere a compra no servidor,
// personaliza cada PNG para o comprador (metadados de autoria/licença +
// código do pedido invisível), gera links temporários e registra cada acesso
// (conta, pedido, arquivos, data/hora, IP e navegador): prova de entrega.
import { markPng } from './pngmark.js';

export interface PackFile {
  name: string;
  size: number;
  version: string; // muda quando o dono substitui o arquivo
}

export type Bucket = 'files' | 'deliveries';

export interface PackFilesDeps {
  siteOrigins: string[];
  now(): number;
  getUser(authHeader: string): Promise<{ id: string; email: string } | null>;
  paidOrderFor(userId: string, productId: string): Promise<string | null>;
  listFiles(productId: string): Promise<PackFile[] | null>;
  listDelivered(orderId: string, productId: string): Promise<string[] | null>; // full paths
  readOriginal(productId: string, name: string): Promise<Uint8Array | null>;
  saveDelivered(path: string, bytes: Uint8Array, contentType: string): Promise<boolean>;
  removeDelivered(paths: string[]): Promise<void>;
  signUrls(bucket: Bucket, items: { path: string; downloadAs?: string }[], seconds: number): Promise<(string | null)[] | null>;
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
export const LICENSE_NAME = 'LICENCA-HUGVO.txt';
const BUDGET_MS = 1200; // personaliza o que der nesse tempo; o resto vem na próxima chamada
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

// "hugo.pixel@gmail.com" -> "hu***@gmail.com" (identifica sem expor tudo)
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) return '***';
  return `${user.slice(0, Math.min(2, user.length))}***@${domain}`;
}

export function deliveredPath(orderId: string, productId: string, file: PackFile): string {
  return `${orderId}/${productId}/${file.version}--${file.name}`;
}

export function markText(orderId: string, email: string, date: Date) {
  const day = date.toISOString().slice(0, 10);
  const who = maskEmail(email);
  return {
    Author: 'Hugvo (hugvopixel.art)',
    Copyright: `© ${date.getUTCFullYear()} Hugvo. Todos os direitos reservados / All rights reserved. Lei 9.610/1998.`,
    License: `Licença pessoal e intransferível para ${who}, pedido ${orderId}, entregue em ${day}. ` +
      'Proibido revender, divulgar ou compartilhar. Remover esta informação é proibido (Lei 9.610/1998, art. 107). ' +
      `/ Personal, non-transferable license for ${who}, order ${orderId}. Reselling, publishing or sharing is prohibited.`,
    'Hugvo-Order': orderId,
    Source: 'https://hugvopixel.art',
  };
}

export function licenseText(orderId: string, email: string, packName: string, files: string[], date: Date): string {
  const day = date.toISOString().slice(0, 10);
  return [
    'HUGVO — LICENÇA DE USO / LICENSE',
    '================================',
    '',
    `Pack: ${packName}`,
    `Licenciado para / Licensed to: ${maskEmail(email)}`,
    `Pedido / Order: ${orderId}`,
    `Entregue em / Delivered on: ${day}`,
    '',
    'PT — Licença pessoal, não exclusiva e intransferível para usar estes sprites nos seus',
    'próprios projetos e servidores de jogo. Os direitos autorais são de Hugvo (Lei 9.610/1998).',
    'É PROIBIDO revender, sublicenciar, divulgar, compartilhar ou repassar os arquivos,',
    'originais ou modificados. Cada arquivo contém a identificação desta compra; remover ou',
    'alterar essa informação é proibido (art. 107 da Lei 9.610/1998).',
    'Se a compra for cancelada, reembolsada ou contestada, esta licença termina: os arquivos',
    'devem ser apagados e não podem mais ser usados.',
    '',
    'EN — Personal, non-exclusive, non-transferable license to use these sprites in your own',
    'projects and game servers. Copyright belongs to Hugvo. Reselling, sublicensing, publishing,',
    'sharing or giving away the files (original or modified) is PROHIBITED. Every file carries',
    'the identification of this purchase. If the purchase is cancelled, refunded or charged back,',
    'this license ends and the files must be deleted.',
    '',
    `Termos completos / Full terms: https://hugvopixel.art/#termos`,
    '',
    `Arquivos / Files (${files.length}):`,
    ...files.map((f) => `  - ${f}`),
    '',
  ].join('\r\n');
}

export async function handlePackFiles(req: Request, deps: PackFilesDeps): Promise<Response> {
  const cors = corsHeaders(req.headers.get('Origin'), deps.siteOrigins);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, cors);

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json(401, { error: 'not_authenticated' }, cors);
  const user = await deps.getUser(authHeader);
  if (!user) return json(401, { error: 'not_authenticated' }, cors);

  let body: { productId?: unknown; action?: unknown; files?: unknown; license?: unknown; packName?: unknown };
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
  if (action === 'list') return json(200, { files: available.map(({ name, size }) => ({ name, size })) }, cors);

  // only files that really belong to this pack; no paths from the browser
  const byName = new Map(available.map((f) => [f.name, f]));
  const wanted = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === 'string') : [];
  const names = wanted.length ? [...new Set(wanted)].filter((n) => byName.has(n)) : [...byName.keys()];
  if (!names.length || names.length > 500) return json(400, { error: 'no_files' }, cors);

  const delivered = await deps.listDelivered(orderId, productId);
  if (!delivered) return json(500, { error: 'storage_error' }, cors);
  const have = new Set(delivered);
  const started = deps.now();
  const text = markText(orderId, user.email, new Date(started));
  const ready: { name: string; bucket: Bucket; path: string }[] = [];
  const pending: string[] = [];
  let worked = false;

  for (const name of names) {
    const file = byName.get(name)!;
    if (!/\.png$/i.test(name)) {
      // .zip and others are delivered as uploaded
      ready.push({ name, bucket: 'files', path: `${productId}/${name}` });
      continue;
    }
    const path = deliveredPath(orderId, productId, file);
    if (have.has(path)) {
      ready.push({ name, bucket: 'deliveries', path });
      continue;
    }
    if (worked && deps.now() - started > BUDGET_MS) {
      pending.push(name);
      continue;
    }
    worked = true;
    const original = await deps.readOriginal(productId, name);
    if (!original) return json(500, { error: 'storage_error' }, cors);
    let personalised = original;
    try {
      personalised = (await markPng(original, { orderId, text })).bytes;
    } catch (error) {
      console.error('markPng', name, (error as Error).message); // not a valid PNG: delivered as is
    }
    if (!(await deps.saveDelivered(path, personalised, 'image/png'))) return json(500, { error: 'storage_error' }, cors);
    // the owner replaced this file: drop the old personalised copy
    const stale = delivered.filter((p) => p !== path && p.endsWith(`--${name}`));
    if (stale.length) await deps.removeDelivered(stale);
    ready.push({ name, bucket: 'deliveries', path });
  }

  if (action === 'download' && body.license === true && !pending.length) {
    const packName = typeof body.packName === 'string' ? body.packName.slice(0, 120) : productId;
    const path = `${orderId}/${productId}/${LICENSE_NAME}`;
    const txt = new TextEncoder().encode(licenseText(orderId, user.email, packName, names, new Date(started)));
    if (!(await deps.saveDelivered(path, txt, 'text/plain'))) return json(500, { error: 'storage_error' }, cors);
    ready.push({ name: LICENSE_NAME, bucket: 'deliveries', path });
  }

  if (!ready.length) return json(200, { files: [], pending }, cors);

  // record first: no link is handed out without a record
  const recorded = await deps.recordAccess({
    userId: user.id,
    orderId,
    productId,
    purpose: action,
    files: ready.map((r) => r.name),
    ip: clientIp(req),
    userAgent: req.headers.get('User-Agent')?.slice(0, 300) ?? null,
  });
  if (!recorded) return json(500, { error: 'record_failed' }, cors);

  const urls: string[] = [];
  for (const bucket of ['files', 'deliveries'] as Bucket[]) {
    const group = ready.filter((r) => r.bucket === bucket);
    if (!group.length) continue;
    const signed = await deps.signUrls(
      bucket,
      group.map((r) => ({ path: r.path, downloadAs: action === 'download' ? r.name : undefined })),
      LINK_SECONDS,
    );
    if (!signed || signed.length !== group.length || signed.some((u) => !u)) return json(500, { error: 'storage_error' }, cors);
    group.forEach((r, i) => (urls[ready.indexOf(r)] = signed[i]!));
  }
  return json(200, { files: ready.map((r, i) => ({ name: r.name, url: urls[i] })), pending }, cors);
}
