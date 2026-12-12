import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps } from '../../src/web/js/screens/setup.js';

test('a configured but disabled provider does not count', () => {
  const health = {
    provider_order: ['opensubtitles', 'subdl'],
    providers: {
      opensubtitles: { configured: true, enabled: false },
      subdl: { configured: false, enabled: true },
    },
  };
  const s = setupSteps(health, []);
  assert.equal(s.provider, false);
  assert.equal(s.done, false);
});

test('zero-file titles do not count as scanned', () => {
  const health = { providers: { subdl: { configured: true, enabled: true } } };
  const s = setupSteps(health, [
    { id: 1, total_count: 0, subtitles_count: 0 },
    { id: 2, total_count: 0, subtitles_count: 0 },
  ]);
  assert.equal(s.scanned, false);
  assert.equal(s.done, false);
});

test('done when a provider is configured and enabled and a title has files', () => {
  const health = { providers: { subdl: { configured: true, enabled: true } } };
  const s = setupSteps(health, [{ id: 1, total_count: 3, subtitles_count: 1 }]);
  assert.deepEqual(s, { provider: true, scanned: true, done: true });
});

test('missing health or media is not an error, just not ready', () => {
  assert.deepEqual(setupSteps(null, null), { provider: false, scanned: false, done: false });
  assert.deepEqual(setupSteps({}, []), { provider: false, scanned: false, done: false });
});
