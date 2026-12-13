import { test, expect } from '@playwright/test';
import { openLibrary } from './library.mjs';

const palettes = [
  ['Velvet', 'dark', '#281521'],
  ['Midnight', 'dark', '#11152C'],
  ['Aurora', 'dark', '#0B201E'],
  ['Glacier', 'light', '#E6F1FB'],
  ['Sakura', 'light', '#FAEBF1'],
  ['Sage', 'light', '#E7F0E7'],
];

for (const width of [375, 1440]) {
  test(`${width}px: theme previews match the live page and choices survive reload`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openLibrary(page);
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole(width === 375 ? 'button' : 'link', { name: 'Appearance' }).click();
    const group = page.getByRole('radiogroup', { name: 'Theme' });
    await expect(group).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    for (const [name, scheme, background] of palettes) {
      await test.step(name, async () => {
        const radio = page.getByRole('radio', { name: new RegExp(`^${name}\\b`) });
        const card = group.locator('label').filter({ has: radio });
        await radio.check();
        const preview = await card.evaluate(el => {
          const color = selector => getComputedStyle(el.querySelector(selector)).backgroundColor;
          return { page: color('.theme-swatch'), surface: color('.theme-swatch-surface'),
            text: color('.theme-swatch-line'), accent: color('.theme-swatch-caps span') };
        });
        await expect(page.locator('body')).toHaveCSS('background-color', preview.page);
        await expect(page.locator('body')).toHaveCSS('color', preview.text);
        await expect(card).toHaveCSS('background-color', preview.surface);
        await expect(card).toHaveCSS('border-top-color', preview.accent);
        await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
        await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', background);
        await expect(page.getByText('You have unsaved changes')).toBeHidden();
        await page.reload();
        await expect(radio).toBeChecked();
        await expect(page.locator('body')).toHaveCSS('background-color', preview.page);
      });
    }

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'sage');
    await group.getByRole('radio', { name: /Match my device/ }).check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'cinema');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'daylight');
  });
}
