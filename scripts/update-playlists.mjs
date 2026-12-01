// Reads each portfolio playlist from YouTube's public RSS feed and writes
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

function decodeXml(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

export function parseFeed(xml) {
  const entries = [];
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const videoId = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]?.trim();
    const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    if (videoId) {
      entries.push({ videoId, title: title ? decodeXml(title) : '' });
    }
  }
  return entries;
}

async function fetchFeed(playlistId) {
  const url = `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return parseFeed(await response.text());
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
