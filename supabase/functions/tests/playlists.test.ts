// deno test supabase/functions/tests/playlists.test.ts
import { parsePlaylistPage, handlePlaylists, resetCache, PLAYLISTS } from '../playlists/handler.ts';

const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };
const page = (data: unknown) => `<html><script>var ytInitialData = ${JSON.stringify(data)};</script></html>`;
const lockup = (id: string, title: string) => ({ lockupViewModel: { contentId: id, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', metadata: { lockupMetadataViewModel: { title: { content: title } } } } });

Deno.test('lê o formato novo (lockupViewModel)', () => {
  const html = page({ contents: [lockup('aB30Buf3Pj4', 'Dragon Mounts'), lockup('jorzg_gmuK0', 'Christmas Outfit')] });
  const out = parsePlaylistPage(html);
  assert(out.length === 2 && out[0].videoId === 'aB30Buf3Pj4' && out[1].title === 'Christmas Outfit', JSON.stringify(out));
});

Deno.test('lê o formato antigo (playlistVideoRenderer)', () => {
  const html = page({ a: { playlistVideoRenderer: { videoId: 'xn3LaUFbfbs', title: { runs: [{ text: 'DeathKnight' }] } } } });
  assert(parsePlaylistPage(html)[0]?.title === 'DeathKnight', 'antigo');
});

Deno.test('ignora ids inválidos, playlists e duplicados', () => {
  const html = page({ x: [lockup('aB30Buf3Pj4', 'A'), lockup('aB30Buf3Pj4', 'A de novo'), lockup('<script>', 'X'),
    { lockupViewModel: { contentId: 'PLabc', contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST' } }] });
  const out = parsePlaylistPage(html);
  assert(out.length === 1, JSON.stringify(out));
});

Deno.test('página sem dados ou JSON quebrado -> lista vazia', () => {
  assert(parsePlaylistPage('<html>consent</html>').length === 0, 'sem dados');
  assert(parsePlaylistPage('var ytInitialData = {quebrado;</script>').length === 0, 'quebrado');
});

Deno.test('handler: junta categorias, omite as que falharam e usa cache', async () => {
  resetCache();
  let calls = 0;
  const deps = {
    now: () => 1000,
    fetchPage: async (id: string) => {
      calls++;
      if (id === PLAYLISTS.monsters) return null; // YouTube falhou nesta
      return page({ c: [lockup('aB30Buf3Pj4', `video de ${id.slice(-4)}`)] });
    },
  };
  const res = await handlePlaylists(new Request('https://fn/playlists'), deps);
  const body = await res.json();
  assert(res.status === 200 && body.outfits?.length === 1, 'outfits');
  assert(!('monsters' in body), 'categoria que falhou fica de fora (site usa a lista local)');
  assert(res.headers.get('Access-Control-Allow-Origin') === '*', 'CORS');
  const before = calls;
  await handlePlaylists(new Request('https://fn/playlists'), deps);
  assert(calls === before, 'segunda chamada usa o cache (não busca de novo no YouTube)');
});

Deno.test('handler: só GET', async () => {
  resetCache();
  const res = await handlePlaylists(new Request('https://fn/playlists', { method: 'POST' }), { now: () => 0, fetchPage: async () => null });
  assert(res.status === 405, '405');
});
