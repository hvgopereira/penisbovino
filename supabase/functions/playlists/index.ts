import { handlePlaylists } from './handler.ts';

Deno.serve((req) =>
  handlePlaylists(req, {
    now: () => Date.now(),
    async fetchPage(playlistId) {
      const res = await fetch(`https://www.youtube.com/playlist?list=${playlistId}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
          'Accept-Language': 'en',
        },
        signal: AbortSignal.timeout(8000),
      });
      return res.ok ? await res.text() : null;
    },
  })
);
