import { test, expect } from '@playwright/test';
import { openLibrary } from './library.mjs';

// A chevron labelled “Close” is still the wrong visual cue. Check the rendered
// strokes on both diagonals without pinning the SVG path string or the theme.
async function expectClose(panel) {
  const button = panel.getByRole('button', { name: /^Close/ });
  await expect(button.locator('svg')).toBeVisible();
  // File and artwork responses replace the header, but not the panel.
  const cross = await panel.evaluate(root => {
    const icon = root.querySelector('button[aria-label^="Close"] svg');
    const { width, height } = icon.viewBox.baseVal;
    const strokes = [...icon.querySelectorAll('path, line')];
    return [[.35, .35], [.65, .35], [.35, .65], [.65, .65]].every(([x, y]) =>
      strokes.some(stroke => stroke.isPointInStroke(new DOMPoint(x * width, y * height))));
  });
  expect(cross, 'Close should display an ×').toBe(true);
  return button;
}

async function edges(panel) {
  await expect(panel).toBeVisible();
  return panel.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    const { left, right } = el.getBoundingClientRect();
    return [left, right];
  });
}

async function openRetries(page) {
  await page.getByRole('link', { name: /Missing/ }).click();
  await page.getByRole('link', { name: /Automatic retries/ }).click();
  const panel = page.getByRole('complementary', { name: 'Automatic retries' });
  await expect(panel.getByRole('button', { name: /Paper Lanterns/ })).toBeVisible();
  return panel;
}

for (const width of [375, 1024, 1440]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });
    test.beforeEach(async ({ page }) => openLibrary(page));

    test('Activity keeps the movie panel edges and Back only leaves the selected run', async ({ page }) => {
      await page.getByRole('link', { name: 'Paper Lanterns' }).click();
      const movie = page.getByRole(width < 1024 ? 'dialog' : 'complementary', { name: 'Title details' });
      const closeMovie = await expectClose(movie);
      const bounds = await edges(movie);
      await movie.getByRole('button', { name: 'Activity' }).click();
      const activity = page.getByRole('complementary', { name: 'Activity' });
      expect(await edges(activity)).toEqual(bounds);
      const closeActivity = await expectClose(activity);

      const run = activity.getByRole('button', { name: /Automatic retry/ });
      await run.click();
      await expect(page.getByRole('button', { name: /Paper Lanterns\.mkv/ })).toBeVisible();
      await page.getByRole('button', { name: 'Back to activity' }).click();
      await expect(run).toBeFocused();
      await closeActivity.click();
      await expect(movie.getByRole('heading', { name: 'Paper Lanterns' })).toBeVisible();
      await closeMovie.click();
      await expect(page).toHaveURL(/#\/library$/);

      const retries = await openRetries(page);
      expect(await edges(retries)).toEqual(bounds);
      const closeRetries = await expectClose(retries);
      await closeRetries.click();
      await expect(page).toHaveURL(/#\/missing$/);
      await expect(page.getByRole('link', { name: /Automatic retries/ })).toBeFocused();
    });

    test('Refresh stays centered while waiting for the queue and after it updates', async ({ page }) => {
      const retries = await openRetries(page);
      const refresh = retries.getByRole('button', { name: 'Refresh retries' });
      await edges(retries);
      const before = await refresh.boundingBox();
      const icon = refresh.locator('svg');
      await expect(icon).toBeVisible();

      // Hold just this request so even a fast runner observes the busy layout.
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      await page.route('**/api/retry-queue', async route => {
        await pending;
        await route.fulfill({ json: { items: [] } });
      }, { times: 1 });
      try {
        await refresh.click();
        await expect(refresh).toHaveAttribute('aria-busy', 'true');
        await expect(icon).toBeHidden();
        const spinner = await refresh.evaluate(el => getComputedStyle(el, '::before').content);
        expect(spinner).not.toBe('none');
        expect(await refresh.boundingBox()).toEqual(before);
      } finally {
        release();
      }
      await expect(retries.getByText('No retries scheduled.')).toBeVisible();
      await expect(refresh).toBeEnabled();
      await expect(icon).toBeVisible();
      expect(await refresh.boundingBox()).toEqual(before);
    });
  });
}
