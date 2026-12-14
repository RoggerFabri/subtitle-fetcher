import { test, expect } from '@playwright/test';
import { openLibrary } from './library.mjs';

test('a complete library keeps retries accessible without offering a bulk fetch', async ({ page }) => {
  await openLibrary(page);
  await page.route('**/api/report', route => route.fulfill({ json: [
    { id: 1, name: 'Paper Lanterns', type: 'movie', total_count: 1, subtitles_count: 1 },
  ] }));
  await page.reload();
  await page.getByRole('link', { name: /Missing/ }).click();
  await expect(page.getByText('Every file has subtitles.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fetch all' })).toHaveCount(0);
  await page.getByRole('link', { name: /Automatic retries/ }).click();
  await expect(page.getByRole('complementary', { name: 'Automatic retries' })).toBeVisible();
});

test('cancelling fetch all restores focus without starting a download', async ({ page }) => {
  await openLibrary(page);
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/fetch/')) requests.push(request.url()); });
  await page.route('**/api/health/provider-test?*', route => route.fulfill({ json: { ok: true, remaining_downloads: 5 } }));
  await page.getByRole('link', { name: /Missing/ }).click();
  const fetchAll = page.getByRole('button', { name: 'Fetch all' });
  await fetchAll.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('1 incomplete title');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(fetchAll).toBeFocused();
  expect(requests).toEqual([]);
});

test('Choose on a library poster searches the first file still missing subtitles', async ({ page }) => {
  await openLibrary(page);
  await page.route('**/api/media/1/files', route => route.fulfill({ json: [
    { id: 10, name: 'Original.mkv', has_subtitle: true },
    { id: 11, name: 'Extended cut.mkv', has_subtitle: false },
  ] }));
  await page.route('**/api/search/file/11', route => route.fulfill({ json: [] }));
  await page.getByRole('radio', { name: 'Posters' }).click();
  await page.getByRole('article').hover();
  const request = page.waitForRequest('**/api/search/file/11');
  await page.getByRole('button', { name: 'Choose subtitle' }).click();
  await request;
  await expect(page.getByRole('dialog')).toContainText('Extended cut.mkv');
});
