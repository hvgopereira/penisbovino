// deno test supabase/functions/tests/pack-files.test.ts
import { handlePackFiles, clientIp, type PackFilesDeps } from '../pack-files/handler.ts';

const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };
const SITE = 'https://hugvopixel.art';
const PACK = '10000000-0000-4000-8000-000000000003';

function deps(over: Partial<PackFilesDeps> = {}) {
  const calls = { records: [] as any[], signed: [] as string[][], download: false };
  const d: PackFilesDeps = {
    siteOrigins: [SITE],
    getUser: async (h) => (h === 'Bearer good' ? { id: 'u1' } : null),
    paidOrderFor: async (u, p) => (u === 'u1' && p === PACK ? 'order-1' : null),
    listFiles: async () => [{ name: 'a.png', size: 10 }, { name: 'b.png', size: 20 }],
    signUrls: async (paths, _s, dl) => { calls.signed.push(paths); calls.download = dl; return paths.map((p) => `https://x/sign/${p}`); },
    recordAccess: async (e) => { calls.records.push(e); return true; },
    ...over,
  };
  return { d, calls };
}
const post = (body: unknown, auth = 'Bearer good', extra: Record<string, string> = {}) =>
  new Request('https://fn/pack-files', { method: 'POST', headers: { Authorization: auth, Origin: SITE, 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) });

Deno.test('lista arquivos de quem comprou, sem registrar e sem links', async () => {
  const { d, calls } = deps();
  const res = await handlePackFiles(post({ productId: PACK, action: 'list' }), d);
  const body = await res.json();
  assert(res.status === 200 && body.files.length === 2 && !body.files[0].url, 'lista');
  assert(calls.records.length === 0 && calls.signed.length === 0, 'listar não gera link');
});

Deno.test('download registra conta, pedido, arquivos, IP e navegador antes do link', async () => {
  const order: string[] = [];
  const { d, calls } = deps({
    recordAccess: async (e) => { order.push('record'); calls.records.push(e); return true; },
    signUrls: async (p) => { order.push('sign'); return p.map((x) => `https://x/${x}`); },
  });
  const res = await handlePackFiles(post({ productId: PACK, action: 'download', files: ['b.png'] }, 'Bearer good', { 'x-forwarded-for': '203.0.113.9, 10.0.0.1', 'User-Agent': 'Firefox' }), d);
  const body = await res.json();
  assert(res.status === 200 && body.files[0].url.endsWith(`${PACK}/b.png`), 'link');
  const r = calls.records[0];
  assert(r.orderId === 'order-1' && r.purpose === 'download' && r.files.join() === 'b.png' && r.ip === '203.0.113.9' && r.userAgent === 'Firefox', 'registro completo');
  assert(order.join() === 'record,sign', 'registra antes de gerar o link');
});

Deno.test('quem não comprou (ou foi reembolsado) não recebe nada', async () => {
  const { d, calls } = deps({ paidOrderFor: async () => null });
  const res = await handlePackFiles(post({ productId: PACK, action: 'download' }), d);
  assert(res.status === 403 && calls.signed.length === 0, 'bloqueado');
});

Deno.test('sem login: 401', async () => {
  const { d } = deps();
  assert((await handlePackFiles(post({ productId: PACK, action: 'list' }, 'Bearer bad'), d)).status === 401, 'token inválido');
  assert((await handlePackFiles(post({ productId: PACK, action: 'list' }, ''), d)).status === 401, 'sem token');
});

Deno.test('não aceita caminhos inventados pelo navegador', async () => {
  const { d, calls } = deps();
  const res = await handlePackFiles(post({ productId: PACK, action: 'view', files: ['../outro/x.png', 'a.png', 'a.png'] }), d);
  assert(res.status === 200, 'ok');
  assert(calls.signed[0].join() === `${PACK}/a.png`, 'só arquivos do pack, sem repetição');
  const bad = await handlePackFiles(post({ productId: PACK, action: 'view', files: ['../x'] }), d);
  assert(bad.status === 400, 'nenhum arquivo válido');
  const badId = await handlePackFiles(post({ productId: '../x', action: 'list' }), d);
  assert(badId.status === 400, 'id inválido');
  const badAction = await handlePackFiles(post({ productId: PACK, action: 'delete' }), d);
  assert(badAction.status === 400, 'ação inválida');
});

Deno.test('sem registro não há link', async () => {
  const { d, calls } = deps({ recordAccess: async () => false });
  const res = await handlePackFiles(post({ productId: PACK, action: 'download' }), d);
  assert(res.status === 500 && calls.signed.length === 0, 'falha no registro bloqueia');
});

Deno.test('IP: aceita só formato de IP', () => {
  const r = (h: Record<string, string>) => clientIp(new Request('https://x', { headers: h }));
  assert(r({ 'x-forwarded-for': '2001:db8::1' }) === '2001:db8::1', 'ipv6');
  assert(r({ 'x-forwarded-for': '<script>' }) === null, 'lixo');
  assert(r({}) === null, 'sem cabeçalho');
});
