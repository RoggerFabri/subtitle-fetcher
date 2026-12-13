import { fileURLToPath } from 'node:url';

const web = new URL('../../src/web/', import.meta.url);
const movie = { id: 1, name: 'Paper Lanterns', type: 'movie', total_count: 1, subtitles_count: 0 };
const file = { id: 12, name: 'Paper Lanterns.mkv', has_subtitle: false };
const result = { media_id: movie.id, media_name: movie.name, file: file.name, outcome: 'none' };
const run = { run: 'evening', source: 'retry', at: 1797184800, media_id: movie.id, media_name: movie.name };
const responses = {
  '/api/settings': {},
  '/api/health': { providers: { opensubtitles: { configured: true, enabled: true } } },
  '/api/report': [movie],
  '/api/media/1/files': [file],
  '/api/media/1/art?list=1': { items: [] },
  '/api/scan/status': { running: false },
  '/api/activity': [{ ...run, downloaded: 0, none: 1, error: 0 }],
  '/api/activity/evening': [{ ...run, ...result, id: 7, attempts: [{ provider: 'opensubtitles', outcome: 'none' }] }],
  '/api/retry-queue': { items: [{ ...result, id: file.id, media_type: movie.type, attempts: 1,
    last_attempt: '2026-12-13T18:00:00Z', next_due: '2026-12-14T18:00:00Z' }] },
};

// Serve the shipped UI from disk and intercept its API at the network boundary.
// No Go process, library scan, provider access or shared database is needed.
export async function openLibrary(page) {
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'http://subtitle.test' || request.method() !== 'GET') return route.abort();
    if (url.pathname === '/api/hot-reload') return route.fulfill({ status: 204 });
    if (url.pathname.startsWith('/api/')) {
      const json = responses[url.pathname + url.search];
      return route.fulfill(json ? { json } : { status: 404 });
    }
    const asset = new URL(url.pathname.slice(1) || 'index.html', web);
    if (!asset.href.startsWith(web.href)) return route.abort();
    return route.fulfill({ path: fileURLToPath(asset) });
  });
  await page.goto('http://subtitle.test/#/library');
  await page.getByRole('link', { name: movie.name }).waitFor();
}
