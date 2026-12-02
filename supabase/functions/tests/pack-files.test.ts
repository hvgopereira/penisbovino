// deno test supabase/functions/tests/pack-files.test.ts
import { handlePackFiles, clientIp, maskEmail, LICENSE_NAME, type PackFilesDeps } from '../pack-files/handler.ts';
import { inspectPng } from '../pack-files/pngmark.js';

const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };
const SITE = 'https://hugvopixel.art';
const PACK = '10000000-0000-4000-8000-000000000003';
const ORDER = '20000000-0000-4000-8000-0000000000a1';

// 4x4 RGBA PNG: one opaque pixel in the corner, the rest transparent
async function tinyPng(): Promise<Uint8Array> {
  const w = 12, h = 12;
  const raw = new Uint8Array((w * 4 + 1) * h);
  raw[1 + 0] = 200; raw[1 + 3] = 255; // pixel (0,0) red, opaque
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set([...type].map((c) => c.charCodeAt(0)), 4);
    out.set(data, 8);
    let c = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) { c ^= out[i]; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
    v.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
    return out;
  };
  const ihdr = new Uint8Array(13); const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, w); hv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 6;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function deps(over: Partial<PackFilesDeps> = {}) {
  const png = await tinyPng();
  const storage = new Map<string, Uint8Array>(); // deliveries
  const calls = { records: [] as any[], signed: [] as { bucket: string; items: any[] }[], reads: 0, removed: [] as string[] };
  let clock = 0;
  const d: PackFilesDeps = {
    siteOrigins: [SITE],
    now: () => clock,
    getUser: async (h) => (h === 'Bearer good' ? { id: 'u1', email: 'hugo.buyer@gmail.com' } : null),
    paidOrderFor: async (u, p) => (u === 'u1' && p === PACK ? ORDER : null),
    listFiles: async () => [
      { name: 'a.png', size: 10, version: 'v1' },
      { name: 'b.png', size: 20, version: 'v1' },
      { name: 'extra.zip', size: 30, version: 'v1' },
    ],
    listDelivered: async () => [...storage.keys()],
    readOriginal: async () => { calls.reads++; clock += 1300; return png; },
    saveDelivered: async (path, bytes) => { storage.set(path, bytes); return true; },
    removeDelivered: async (paths) => { calls.removed.push(...paths); paths.forEach((p) => storage.delete(p)); },
    signUrls: async (bucket, items) => { calls.signed.push({ bucket, items }); return items.map((i) => `https://x/${bucket}/${i.path}`); },
    recordAccess: async (e) => { calls.records.push(e); return true; },
    ...over,
  };
  return { d, calls, storage };
}
const post = (body: unknown, auth = 'Bearer good', extra: Record<string, string> = {}) =>
  new Request('https://fn/pack-files', { method: 'POST', headers: { Authorization: auth, Origin: SITE, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) });

Deno.test('lista arquivos de quem comprou, sem registrar e sem links', async () => {
  const { d, calls } = await deps();
  const res = await handlePackFiles(post({ productId: PACK, action: 'list' }), d);
  const body = await res.json();
  assert(res.status === 200 && body.files.length === 3 && !body.files[0].url && !body.files[0].version, 'lista');
  assert(calls.records.length === 0 && calls.signed.length === 0, 'listar não gera link');
});

Deno.test('PNG entregue sai personalizado com o pedido (metadados + pixels invisíveis)', async () => {
  const { d, storage } = await deps();
  const res = await handlePackFiles(post({ productId: PACK, action: 'download', files: ['a.png'] }), d);
  const body = await res.json();
  assert(res.status === 200 && body.files[0].url.includes(`/deliveries/${ORDER}/${PACK}/v1--a.png`), 'link da cópia personalizada');
  const info = await inspectPng(storage.get(`${ORDER}/${PACK}/v1--a.png`)!);
  assert(info.orderId === ORDER && info.pixelCheck === 'ok', 'código do pedido nos pixels transparentes');
  assert(info.text['Hugvo-Order'] === ORDER && info.text.License.includes('hu***@gmail.com'), 'metadados com email mascarado');
});

Deno.test('cópia personalizada é reaproveitada; arquivo trocado pelo dono gera nova', async () => {
  const { d, calls, storage } = await deps();
  await handlePackFiles(post({ productId: PACK, action: 'view', files: ['a.png'] }), d);
  await handlePackFiles(post({ productId: PACK, action: 'view', files: ['a.png'] }), d);
  assert(calls.reads === 1, 'não refaz');
  d.listFiles = async () => [{ name: 'a.png', size: 11, version: 'v2' }];
  await handlePackFiles(post({ productId: PACK, action: 'view', files: ['a.png'] }), d);
  assert(calls.reads === 2 && storage.has(`${ORDER}/${PACK}/v2--a.png`) && calls.removed.includes(`${ORDER}/${PACK}/v1--a.png`), 'versão nova, antiga apagada');
});

Deno.test('pacote grande: entrega em partes (pending) e a licença só no fim', async () => {
  const { d, calls } = await deps();
  const first = await (await handlePackFiles(post({ productId: PACK, action: 'download', license: true, packName: 'Pack' }), d)).json();
  assert(first.pending.length === 1 && !first.files.some((f: any) => f.name === LICENSE_NAME), 'parte 1');
  const second = await (await handlePackFiles(post({ productId: PACK, action: 'download', license: true, packName: 'Pack' }), d)).json();
  assert(second.pending.length === 0 && second.files.some((f: any) => f.name === LICENSE_NAME), 'parte 2 com licença');
  assert(second.files.find((f: any) => f.name === 'extra.zip').url.includes('/files/'), '.zip vai como enviado');
  const zipSign = calls.signed.flatMap((s) => s.items).find((i) => i.path.endsWith('extra.zip'));
  assert(zipSign.downloadAs === 'extra.zip', 'download com o nome original');
});

Deno.test('download registra conta, pedido, arquivos, IP e navegador antes do link', async () => {
  const order: string[] = [];
  const { d, calls } = await deps();
  d.recordAccess = async (e) => { order.push('record'); calls.records.push(e); return true; };
  const sign = d.signUrls;
  d.signUrls = async (...a) => { order.push('sign'); return sign(...a); };
  const res = await handlePackFiles(post({ productId: PACK, action: 'download', files: ['b.png'] }, 'Bearer good', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1', 'User-Agent': 'Firefox' }), d);
  assert(res.status === 200, 'ok');
  const r = calls.records[0];
  assert(r.orderId === ORDER && r.purpose === 'download' && r.files.join() === 'b.png' && r.ip === '203.0.113.9' && r.userAgent === 'Firefox', 'registro completo');
  assert(order.join() === 'record,sign', 'registra antes de gerar o link');
});

Deno.test('quem não comprou (ou foi reembolsado) não recebe nada', async () => {
  const { d, calls } = await deps({ paidOrderFor: async () => null });
  const res = await handlePackFiles(post({ productId: PACK, action: 'download' }), d);
  assert(res.status === 403 && calls.signed.length === 0 && calls.reads === 0, 'bloqueado');
});

Deno.test('sem login: 401', async () => {
  const { d } = await deps();
  assert((await handlePackFiles(post({ productId: PACK, action: 'list' }, 'Bearer bad'), d)).status === 401, 'token inválido');
  assert((await handlePackFiles(post({ productId: PACK, action: 'list' }, ''), d)).status === 401, 'sem token');
});

Deno.test('não aceita caminhos inventados pelo navegador', async () => {
  const { d, calls } = await deps();
  const res = await handlePackFiles(post({ productId: PACK, action: 'view', files: ['../outro/x.png', 'a.png', 'a.png'] }), d);
  assert(res.status === 200 && calls.signed[0].items.length === 1, 'só arquivos do pack, sem repetição');
  assert((await handlePackFiles(post({ productId: PACK, action: 'view', files: ['../x'] }), d)).status === 400, 'nenhum arquivo válido');
  assert((await handlePackFiles(post({ productId: '../x', action: 'list' }), d)).status === 400, 'id inválido');
  assert((await handlePackFiles(post({ productId: PACK, action: 'delete' }), d)).status === 400, 'ação inválida');
});

Deno.test('sem registro não há link', async () => {
  const { d, calls } = await deps({ recordAccess: async () => false });
  const res = await handlePackFiles(post({ productId: PACK, action: 'download', files: ['a.png'] }), d);
  assert(res.status === 500 && calls.signed.length === 0, 'falha no registro bloqueia');
});

Deno.test('IP e email mascarado', () => {
  const r = (h: Record<string, string>) => clientIp(new Request('https://x', { headers: h }));
  assert(r({ 'x-forwarded-for': '2001:db8::1' }) === '2001:db8::1', 'ipv6');
  assert(r({ 'x-forwarded-for': '<script>' }) === null, 'lixo');
  assert(maskEmail('a@b.com') === 'a***@b.com' && maskEmail('hugo@x.io') === 'hu***@x.io', 'máscara');
});
