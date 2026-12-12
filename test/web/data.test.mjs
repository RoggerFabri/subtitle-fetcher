import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mediaStatus, summarize, loadAll } from '../../src/web/js/data.js';
import { state } from '../../src/web/js/state.js';
import { on } from '../../src/web/js/events.js';

test('mediaStatus', () => {
  assert.equal(mediaStatus({ total_count: 0, subtitles_count: 0 }), 'missing');
  assert.equal(mediaStatus({ total_count: 4, subtitles_count: 0 }), 'missing');
  assert.equal(mediaStatus({ total_count: 4, subtitles_count: 2 }), 'partial');
  assert.equal(mediaStatus({ total_count: 4, subtitles_count: 4 }), 'complete');
});

test('summarize skips titles without files', () => {
  const s = summarize([
    { type: 'movie', total_count: 1, subtitles_count: 1 },
    { type: 'series', total_count: 9, subtitles_count: 3 },
    { type: 'movie', total_count: 0, subtitles_count: 0 },
  ]);
  assert.deepEqual(s, { titles: 2, movies: 1, series: 1, files: 10, withSubs: 4, missingFiles: 6, coverage: 40 });
  assert.equal(summarize([]).coverage, 0);
});

test('loadAll records a readable error when the server is unreachable', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  let emitted = 0;
  const off = on('data', () => { emitted++; });
  try {
    await loadAll();
    assert.ok(state.loadError, 'loadError set');
    assert.equal(emitted, 1);
  } finally {
    off();
    globalThis.fetch = orig;
  }
});

test('loadAll clears the error and enriches media on success', async () => {
  const orig = globalThis.fetch;
  const bodies = {
    '/api/settings': { provider_order: [] },
    '/api/health': { providers: {} },
    '/api/report': [{ id: 1, name: 'A', type: 'movie', total_count: 1, subtitles_count: 0 }],
  };
  globalThis.fetch = (url) => Promise.resolve({ ok: true, json: () => Promise.resolve(bodies[url]) });
  try {
    state.loadError = 'old';
    await loadAll();
    assert.equal(state.loadError, null);
    assert.equal(state.media[0].status, 'missing');
  } finally {
    globalThis.fetch = orig;
  }
});
