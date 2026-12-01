// Reads each portfolio playlist from its YouTube page and writes
// playlists.json, which the site loads directly (one small local file,
// no CORS proxies). Run by .github/workflows/update-playlists.yml.
//
// Playlist IDs are read from script.js (playlistByCategory), so there is
// only one place to edit when a playlist changes.
//
// Safety: if a feed fails or comes back empty, the previous list for that
// category is kept, so a YouTube hiccup never empties the portfolio.

import { readFile, writeFile } from 'node:fs/promises';

const OUTPUT = 'playlists.json';

function readPlaylistIds(source) {
  const block = source.match(/const playlistByCategory = \{([\s\S]*?)\};/);
  if (!block) {
    throw new Error('playlistByCategory not found in script.js');
  }
  const ids = {};
  for (const [, category, id] of block[1].matchAll(/(\w+)\s*:\s*'([\w-]+)'/g)) {
    ids[category] = id;
  }
  return ids;
}

// YouTube's playlist RSS feed now comes back empty, so read the playlist page
// (ytInitialData) instead. Same parser as supabase/functions/playlists.
export function parsePlaylistPage(html) {
  const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!match) return [];
  let data;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return [];
  }
  const out = [];
  const seen = new Set();
  const push = (videoId, title) => {
    if (typeof videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(videoId) && !seen.has(videoId)) {
      seen.add(videoId);
      out.push({ videoId, title: typeof title === 'string' ? title.slice(0, 200) : '' });
    }
  };
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (node.lockupViewModel?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
      const l = node.lockupViewModel;
      push(l.contentId, l.metadata?.lockupMetadataViewModel?.title?.content);
    }
    if (node.playlistVideoRenderer) {
      const r = node.playlistVideoRenderer;
      push(r.videoId, r.title?.runs?.[0]?.text ?? r.title?.simpleText);
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  return out;
}

async function fetchFeed(playlistId) {
  const response = await fetch(`https://www.youtube.com/playlist?list=${playlistId}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
      'Accept-Language': 'en',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return parsePlaylistPage(await response.text());
}

export async function main() {
  const ids = readPlaylistIds(await readFile('script.js', 'utf8'));

  let previous = {};
  try {
    // strip a UTF-8 BOM if the file was saved by an editor that adds one
    previous = JSON.parse((await readFile(OUTPUT, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    // first run
  }

  const next = {};
  for (const [category, id] of Object.entries(ids)) {
    try {
      const entries = await fetchFeed(id);
      if (!entries.length) {
        throw new Error('empty feed');
      }
      next[category] = entries;
      console.log(`${category}: ${entries.length} videos`);
    } catch (error) {
      next[category] = previous[category] || [];
      console.warn(`${category}: kept previous list (${error.message})`);
    }
  }

  const output = `${JSON.stringify(next, null, 2)}\n`;
  const current = await readFile(OUTPUT, 'utf8').catch(() => '');
  if (output === current) {
    console.log('No changes.');
    return;
  }
  await writeFile(OUTPUT, output);
  console.log(`${OUTPUT} updated.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
