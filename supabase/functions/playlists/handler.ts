// Lê as playlists do portfólio direto da página do YouTube (o feed RSS de
// playlists passou a vir vazio). Só busca os IDs fixos abaixo: nenhuma URL
// vem de fora, então a função não pode ser usada para buscar outros sites.

export const PLAYLISTS: Record<string, string> = {
  items: 'PLy6tBXtSgT3Qd76FKySK_naOTh-Xr7h_t',
  monsters: 'PLy6tBXtSgT3S6VR5aJ5XhVcooEgEo_he1',
  outfits: 'PLy6tBXtSgT3TEO93yFIE75XbE9bd-BRku',
  packs: 'PLy6tBXtSgT3TZ1gvcado761VUX2WfE6PX',
  decorations: 'PLy6tBXtSgT3QCvpwKIypMRuUh1-S1amqY',
};

export interface Entry { videoId: string; title: string }

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

// Extrai vídeos do ytInitialData (formato novo "lockupViewModel" e o antigo "playlistVideoRenderer")
export function parsePlaylistPage(html: string): Entry[] {
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!match) return [];
  let data: unknown;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return [];
  }
  const out: Entry[] = [];
  const seen = new Set<string>();
  const push = (videoId: unknown, title: unknown) => {
    if (typeof videoId === 'string' && VIDEO_ID.test(videoId) && !seen.has(videoId)) {
      seen.add(videoId);
      out.push({ videoId, title: typeof title === 'string' ? title.slice(0, 200) : '' });
    }
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, any>;
    if (obj.lockupViewModel?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
      const l = obj.lockupViewModel;
      push(l.contentId, l.metadata?.lockupMetadataViewModel?.title?.content);
    }
    if (obj.playlistVideoRenderer) {
      const r = obj.playlistVideoRenderer;
      push(r.videoId, r.title?.runs?.[0]?.text ?? r.title?.simpleText);
    }
    Object.values(obj).forEach(walk);
  };
  walk(data);
  return out;
}

export interface PlaylistsDeps {
  fetchPage(playlistId: string): Promise<string | null>;
  now(): number;
}

const CACHE_MS = 10 * 60 * 1000;
let cache: { at: number; body: string } | null = null;

export function resetCache() {
  cache = null;
}

export async function handlePlaylists(req: Request, deps: PlaylistsDeps): Promise<Response> {
  const headers = {
    'Access-Control-Allow-Origin': '*', // public, read-only data
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'apikey, authorization, x-client-info, content-type',
    'Content-Type': 'application/json',
    'Cache-Control': 'public, max-age=300',
  };
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'GET') return new Response('{"error":"method_not_allowed"}', { status: 405, headers });

  if (cache && deps.now() - cache.at < CACHE_MS) {
    return new Response(cache.body, { headers });
  }

  const result: Record<string, Entry[]> = {};
  await Promise.all(Object.entries(PLAYLISTS).map(async ([category, id]) => {
    const html = await deps.fetchPage(id).catch(() => null);
    const entries = html ? parsePlaylistPage(html) : [];
    if (entries.length) result[category] = entries; // missing category => site uses its local list
  }));

  const body = JSON.stringify(result);
  if (Object.keys(result).length) cache = { at: deps.now(), body };
  return new Response(body, { headers });
}
