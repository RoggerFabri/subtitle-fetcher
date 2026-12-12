import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../../src/web/index.html', import.meta.url), 'utf8');

// Library is the default screen, so it leads the navigation in both the
// topbar nav and the phone tabbar.
test('nav lists Library before Missing', () => {
  const nav = html.slice(html.indexOf('<nav class="nav"'), html.indexOf('</nav>'));
  assert.ok(nav.includes('data-route="library"'), 'nav has library');
  assert.ok(nav.indexOf('data-route="library"') < nav.indexOf('data-route="missing"'),
    'library link comes first');
});

test('tabbar lists Library before Missing', () => {
  const tabbar = html.slice(html.indexOf('<nav class="tabbar"'), html.indexOf('</nav>', html.indexOf('<nav class="tabbar"')));
  assert.ok(tabbar.indexOf('data-route="library"') < tabbar.indexOf('data-route="missing"'),
    'library tab comes first');
});

test('the brand link goes to the default screen', () => {
  const brand = html.slice(html.indexOf('<a class="brand"'), html.indexOf('</a>', html.indexOf('<a class="brand"')));
  assert.match(brand, /href="#\/library"/);
  assert.match(brand, /go to Library/);
});