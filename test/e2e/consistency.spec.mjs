import { test, expect } from '@playwright/test';
import { openLibrary } from './library.mjs';

const origin = 'http://subtitle.test';
const movie = 'Paper Lanterns';
const fetchURL = `${origin}/api/fetch/media/1`;
const layouts = ['Rows', 'Banners', 'Posters', 'Overview'];
const button = (root, name) => root.getByRole('button', { name, exact: true });
const nav = (page, screen) => page.getByRole('navigation', { name: 'Main' })
  .getByRole('link', { name: new RegExp(`^${screen}\\b`) });

function box(el) {
  return el.evaluate(node => {
    const r = node.getBoundingClientRect();
    return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
  });
}

function paint(el) {
  return el.evaluate(node => {
    const { color, backgroundColor, borderTopColor, borderTopStyle, borderTopLeftRadius } = getComputedStyle(node);
    return { color, backgroundColor, borderTopColor, borderTopStyle, borderTopLeftRadius };
  });
}

async function expectType(heading, size, weight) {
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS('font-size', `${size}px`);
  await expect(heading).toHaveCSS('font-weight', `${weight}`);
}

async function setTheme(page, width, theme) {
  await nav(page, 'Settings').click();
  await page.getByRole(width < 720 ? 'button' : 'link', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: new RegExp(`^${theme}\\b`, 'i') }).check();
  await expect(page.locator('html')).toHaveCSS('color-scheme', theme === 'Cinema' ? 'dark' : 'light');
  if (theme === 'High contrast') {
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.locator('body')).toHaveCSS('color', 'rgb(0, 0, 0)');
  }
  await nav(page, 'Library').click();
  await page.evaluate(() => document.fonts.ready);
}

async function primary(page, screen, label) {
  const header = page.locator('.page-header').filter({ has: page.getByRole('heading', { name: screen, exact: true }) });
  const heading = header.getByRole('heading', { name: screen, exact: true });
  const action = header.locator('.page-action').and(button(page, label));
  await expectType(heading, 25, 700);
  await expect(action).toBeEnabled();
  const [a, h, style] = await Promise.all([box(action), box(heading), paint(action)]);
  expect(a.height).toBe(44);
  expect(style.borderTopLeftRadius).toBe('8px');
  const { foreground, background } = await page.locator('body').evaluate(node => {
    const { color, backgroundColor } = getComputedStyle(node);
    return { foreground: color, background: backgroundColor };
  });
  expect(style.backgroundColor).toBe(foreground);
  expect(style.color).toBe(background);
  return { header, action, bounds: a, style, position: [h.x, h.y, a.x + a.width, a.y] };
}

async function expectUnobscured(page, action, message) {
  const toast = page.getByRole('status').filter({ hasText: message }).getByText(message);
  await expect(toast).toBeVisible();
  const notice = toast.locator('..'); // Include the dismiss control and toast padding.
  await expect(notice).toHaveCSS('opacity', '1');
  const [a, b] = await Promise.all([box(action), box(notice)]);
  expect(a.x + a.width <= b.x || b.x + b.width <= a.x ||
    a.y + a.height <= b.y || b.y + b.height <= a.y, `${message} should not overlap the primary action`).toBe(true);
}

async function holdResponse(page, url, json) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(url, async route => {
    await gate;
    await route.fulfill({ json });
  });
  return release;
}

for (const { width, touch, theme } of [
  { width: 1440, touch: false, theme: 'Cinema' },
  { width: 900, touch: true, theme: 'Daylight' },
  { width: 375, touch: true, theme: 'High contrast' },
]) {
  test.describe(`${width}px / ${theme}`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: touch, reducedMotion: 'reduce' });

    test('page actions share their rendered hierarchy and stay put while busy', async ({ page }) => {
      await openLibrary(page);
      await setTheme(page, width, theme);
      const library = await primary(page, 'Library', 'Scan library');
      await page.route(`${origin}/api/scan`, route => route.fulfill({ status: 202 }));
      const finishScan = await holdResponse(page, `${origin}/api/scan/status`, { running: false });
      try {
        await library.action.click();
        const busy = button(library.header, 'Scanning…');
        await expect(busy).toBeDisabled();
        expect(await box(busy)).toEqual(library.bounds);
      } finally {
        finishScan();
      }
      await expect(library.action).toBeEnabled();
      await expectUnobscured(page, library.action, 'Scan finished');

      await nav(page, 'Missing').click();
      const missing = await primary(page, 'Missing', 'Fetch all');
      expect(missing.position).toEqual(library.position);
      expect(missing.style).toEqual(library.style);

      let requests = 0;
      page.on('request', request => { if (request.url() === fetchURL) requests++; });
      const finishQuota = await holdResponse(page, `${origin}/api/health/provider-test?provider=opensubtitles`,
        { ok: true, remaining_downloads: 20 });
      const finishFetch = await holdResponse(page, fetchURL, { downloaded: 1 });
      const confirm = page.getByRole('dialog');
      try {
        try {
          await missing.action.click();
          const checking = button(missing.header, 'Checking…');
          await expect(checking).toBeDisabled();
          expect(await box(checking)).toEqual(missing.bounds);
        } finally {
          finishQuota();
        }
        await expect(confirm.getByRole('heading', { name: 'Fetch all missing subtitles?' })).toBeVisible();
        expect(requests).toBe(0);

        const request = page.waitForRequest(fetchURL);
        await button(confirm, 'Fetch all').click();
        expect((await request).method()).toBe('POST');
        const busy = button(missing.header, 'Fetching…');
        await expect(busy).toBeDisabled();
        expect(await box(busy)).toEqual(missing.bounds);
      } finally {
        finishFetch();
      }
      await expect(missing.action).toBeEnabled();
      await expectUnobscured(page, missing.action, /Finished\. 1 subtitles? downloaded\./);
    });

    test('movie actions are usable in every layout on both screens', async ({ page }) => {
      await openLibrary(page);
      await setTheme(page, width, theme);
      await page.route(fetchURL, route => route.fulfill({ json: { downloaded: 1 } }));
      await page.route(`${origin}/api/search/file/12`, route => route.fulfill({ json: [] }));
      const view = page.getByRole('radiogroup', { name: 'View' });
      const fetch = button(page, 'Fetch');
      const choose = button(page, 'Choose subtitle'); // The fixture contains one movie.
      const picker = page.getByRole('dialog').filter({ has: page.getByRole('searchbox', { name: 'Search by title or release name' }) });
      const activate = (control, key) => touch ? control.tap() : control.press(key);
      let actionStyle;
      for (const layout of layouts) {
        for (const screen of ['Library', 'Missing']) {
          await test.step(`${screen} / ${layout}`, async () => {
            await nav(page, screen).click();
            const radio = view.getByRole('radio', { name: layout, exact: true });
            if (screen === 'Library') await activate(radio, 'Space');
            await expect(radio).toBeChecked();
            await expect(fetch).toBeEnabled();
            await expect(choose).toBeEnabled();
            if (!touch) await page.mouse.move(0, 0);
            const heights = [];
            for (const control of [fetch, choose]) {
              await expect(control).toBeVisible();
              await expect(control).toHaveCSS('opacity', '1');
              if (!touch) await expect(control).toHaveJSProperty('tabIndex', 0);
              heights.push((await box(control)).height);
            }
            expect(Math.min(...heights)).toBeGreaterThanOrEqual(touch ? 44 : 32);
            const style = { heights, fetch: await paint(fetch), choose: await paint(choose) };
            actionStyle ??= style;
            expect(style).toEqual(actionStyle);

            await activate(choose, 'Enter');
            await expect(picker.getByRole('heading', { name: `${movie}.mkv` })).toBeVisible();
            await expect(picker.getByText('No subtitles found. Try another search.')).toBeVisible();
            if (touch) await picker.getByRole('button', { name: /^Close/ }).tap();
            else await page.keyboard.press('Escape');
            await expect(picker).toBeHidden();
            const response = page.waitForResponse(fetchURL);
            await activate(fetch, 'Enter');
            expect((await response).request().method()).toBe('POST');
            await expect(fetch).toBeEnabled();
          });
        }
      }
    });

    test('panel headings have the same type and align with their close controls', async ({ page }) => {
      await openLibrary(page);
      await setTheme(page, width, theme);
      async function check(panel) {
        await expectType(panel.locator('.panel-heading h2'), 20, 700);
        // File and artwork loads replace the movie header. Measure both
        // controls together from the persistent panel, not a detached button.
        const [h, c] = await panel.evaluate(async root => {
          await Promise.all(root.getAnimations().map(animation => animation.finished));
          const head = root.querySelector('.panel-heading');
          return ['h2', 'button'].map(selector => head.querySelector(selector).getBoundingClientRect().toJSON());
        });
        expect(c.height).toBe(touch ? 44 : 40);
        expect(h.x).toBe(c.x + c.width + 8);
        expect(Math.abs(h.y + h.height / 2 - c.y - c.height / 2)).toBeLessThanOrEqual(1);
        return h.x;
      }

      await page.getByRole('link', { name: movie }).click();
      const titleClose = button(page, 'Close title details');
      const title = page.getByRole(width < 1024 ? 'dialog' : 'complementary', { name: 'Title details' });
      const headingX = await check(title);
      await button(title, 'Activity').click();
      const activity = page.getByRole('complementary', { name: 'Activity' });
      const activityClose = button(activity, 'Close activity');
      expect(await check(activity)).toBe(headingX);
      const filters = activity.locator('.av-filters.segmented');
      const filter = button(filters, 'No matches');
      await filter.click();
      await expect(filter).toHaveAttribute('aria-pressed', 'true');
      await expect(button(filters, 'All')).toHaveAttribute('aria-pressed', 'false');
      expect(await paint(filter)).not.toEqual(await paint(button(filters, 'All')));
      await activityClose.click();
      await titleClose.click();

      await nav(page, 'Missing').click();
      await page.getByRole('link', { name: /^Automatic retries/ }).click();
      const retries = page.getByRole('complementary', { name: 'Automatic retries' });
      expect(await check(retries)).toBe(headingX);
    });

    test('the picker dialog keeps roles and its toast clears the primary action', async ({ page }) => {
      await openLibrary(page);
      await setTheme(page, width, theme);
      await page.route(`${origin}/api/search/file/12`, route => route.fulfill({ json: [
        { provider: 'opensubtitles', language: 'en', name: 'Paper Lanterns 2024 1080p WEB', downloads: 12, format: 'srt', token: 'os:1' },
        { provider: 'subdl', language: 'en', name: 'Paper.Lanterns.2024.1080p.WEB', downloads: 0, format: 'srt', token: 'sd:2' },
      ] }));
      await page.route(`${origin}/api/download/file/12`, route => route.fulfill({ json: {} }));
      const library = await primary(page, 'Library', 'Scan library');

      await button(page, 'Choose subtitle').click();
      const picker = page.getByRole('dialog');
      await expect(picker).toBeVisible();
      await expect(picker.getByRole('heading', { name: 'Paper Lanterns.mkv' })).toBeVisible();
      await expect(picker.getByRole('searchbox', { name: 'Search by title or release name' })).toBeVisible();
      await expect(button(picker, 'Close')).toBeVisible();
      const first = button(picker, /Paper Lanterns 2024/);
      await expect(first).toBeVisible();
      expect((await box(first)).height).toBeGreaterThanOrEqual(touch ? 44 : 32);

      await first.click();
      await expect(button(picker, 'Downloading…')).toBeDisabled();
      // The dialog closes and the success toast must not cover the page action.
      await expect(picker).toBeHidden();
      await expectUnobscured(page, library.action, 'Subtitle downloaded');
    });
  });
}

test('Settings Library fits and keeps standard controls at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openLibrary(page);
  await nav(page, 'Settings').click();
  await button(page.getByRole('group', { name: 'Settings sections' }), 'Library').click();
  const heading = page.getByRole('heading', { name: 'Tools' });
  await expectType(heading, 18, 600);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const sections = page.getByRole('group', { name: 'Settings sections' });
  expect(await sections.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const control of [page.getByRole('combobox', { name: /^Auto-scan/ }),
    page.getByRole('textbox', { name: /^TMDB API key/ }), button(page, 'Find missing IMDb ids')]) {
    const r = await box(control);
    expect(r.height).toBe(44);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(320);
  }

  await page.getByRole('textbox', { name: /^TMDB API key/ }).fill('test-data');
  const save = button(page, 'Save changes');
  await expect(save).toBeVisible();
  await page.route(`${origin}/api/scan`, route => route.fulfill({ status: 202 }));
  await page.route(`${origin}/api/scan/status`, route => route.fulfill({ json: { running: false } }));
  await button(page, 'Scan library').click();
  await expectUnobscured(page, save, 'Scan finished');
});
