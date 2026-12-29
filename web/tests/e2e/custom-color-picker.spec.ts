import { test, expect } from '@playwright/test';

/**
 * custom-color-picker.spec.ts — the shared custom color picker (SV + hue +
 * preview + star) behind every same-style color selector.
 *
 * 1. Real drawer: open the icon-color picker, type a hex, the key keeps it;
 *    star it and the favorite persists in the daemon `ui.colorFavorites`
 *    setting. Reopen the *background* selector: the same favorite is there
 *    and applies on click (one shared list app-wide).
 * 2. A conditional-appearance background override shares the same list too.
 */

const API = 'http://localhost:3001/api/v1';

let testPageId = '';
let restorePageId = '';

test.beforeEach(async ({ page, request }) => {
  testPageId = '';
  await page.goto('/');
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  try {
    const profiles = await (await request.get(`${API}/profiles`)).json();
    const runner = (profiles as any[]).find((p: any) => p.name === 'E2E Runner');
    if (runner) {
      const pages = await (await request.get(`${API}/pages?profileId=${runner.id}`)).json();
      for (const p of pages as any[]) {
        if (p.name !== 'E2E Home') {
          await request.delete(`${API}/pages/${p.id}`, { failOnStatusCode: false });
        }
      }
    }
  } catch { /* best-effort */ }

  const cur = await request.get(`${API}/settings?key=current.page_id`);
  if (cur.ok()) restorePageId = (await cur.json()).value ?? '';

  const createPagePromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/pages') && res.request().method() === 'POST',
  );
  await page.locator('[data-cy=bd-page-add]').click();
  const createPageRes = await createPagePromise;
  expect(createPageRes.status()).toBe(201);
  const created = await createPageRes.json();
  testPageId = created.id;
  await expect(
    page.locator('.bd-page .bd-chip[aria-pressed="true"]').filter({ hasText: created.name }).first(),
  ).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(1500);
});

test.afterEach(async ({ request }) => {
  await request.post(`${API}/settings`, {
    data: { key: 'ui.colorFavorites', value: '[]' },
  }).catch(() => {});
  if (testPageId) {
    await request.delete(`${API}/pages/${testPageId}`, { failOnStatusCode: false });
  }
  if (restorePageId) {
    await request.post(`${API}/settings`, {
      data: { key: 'current.page_id', value: restorePageId },
    });
  }
});

async function dismissWelcome(page: any) {
  try {
    await page.evaluate(() => {
      try { window.localStorage.setItem('bundeck:welcome-seen', '1'); } catch { /* noop */ }
      const d = document.querySelector('[data-cy=bd-welcome]') as any;
      try { if (d && d.open) d.close(); } catch { /* noop */ }
    });
  } catch { /* noop */ }
  try {
    const skip = page.locator('[data-cy=bd-welcome-skip]');
    await skip.waitFor({ state: 'visible', timeout: 1500 });
    await skip.click();
  } catch { /* noop */ }
}

async function seedKey(request: any, data: Record<string, unknown>, position = 0) {
  const res = await request.post(`${API}/buttons`, {
    data: { page_id: testPageId, position, data },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as any;
}

async function openAppearance(page: any) {
  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
  await page.locator('[data-cy=bd-tab-appearance]').click();
  await expect(page.locator('[data-cy=bd-sec-icon]')).toBeVisible({ timeout: 5000 });
}

async function buttonData(request: any, position = 0) {
  const res = await request.get(`${API}/buttons?pageId=${testPageId}`);
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as any[]).find((b: any) => b.position === position)?.data;
}

test('custom pick persists, starring syncs to the background selector', async ({ page, request }) => {
  await seedKey(request, { label: 'Picker', backgroundColor: '#374151', textColor: '#e8e9eb' });
  await openAppearance(page);

  // Icon selector: open the shared popover and type a custom hex.
  await page.locator('[data-cy=bd-icon-custom-color]').click();
  const pop = page.locator('[data-cy=bd-color-icon-popover]');
  await expect(pop).toBeVisible({ timeout: 5000 });
  const putIcon = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('#123abc') ?? false),
    { timeout: 15000 },
  );
  await page.locator('[data-cy=bd-color-icon-hex]').fill('#123abc');
  await putIcon;
  expect((await buttonData(request))?.textColor).toBe('#123abc');

  // Star it: the favorite lands in the daemon settings list.
  const favSaved = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/settings') &&
      res.request().method() === 'POST' &&
      (res.request().postData()?.includes('ui.colorFavorites') ?? false),
    { timeout: 15000 },
  );
  await page.locator('[data-cy=bd-color-icon-star]').click();
  await favSaved;
  const favRes = await request.get(`${API}/settings?key=ui.colorFavorites`);
  expect(favRes.ok()).toBeTruthy();
  expect(JSON.parse((await favRes.json()).value)).toContain('#123abc');

  // Another selector, same list: reopen background, the favorite is there.
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await page.locator('[data-cy=bd-bg-custom-color]').click();
  const bgPop = page.locator('[data-cy=bd-color-bg-popover]');
  await expect(bgPop).toBeVisible({ timeout: 5000 });
  const favBtn = page.locator('[data-cy="bd-color-bg-fav-#123abc"]');
  await expect(favBtn).toBeVisible({ timeout: 5000 });
  const putBg = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('#123abc') ?? false),
    { timeout: 15000 },
  );
  await favBtn.click();
  await putBg;
  expect((await buttonData(request))?.backgroundColor).toBe('#123abc');
});

test('conditional-appearance override reads the same favorites', async ({ page, request }) => {
  await request.post(`${API}/settings`, {
    data: { key: 'ui.colorFavorites', value: JSON.stringify(['#123abc']) },
  });
  await seedKey(request, {
    label: 'Looks',
    backgroundColor: '#374151',
    textColor: '#e8e9eb',
    looks: [{ cond: 'contador > 1', t: 'Hola', i: '', c: null, bg: 1 }],
  });
  await openAppearance(page);

  await page.locator('[data-cy=bd-look-custom-bg-0]').click();
  const pop = page.locator('[data-cy=bd-look-bg-0-popover]');
  await expect(pop).toBeVisible({ timeout: 5000 });
  await expect(page.locator('[data-cy="bd-look-bg-0-fav-#123abc"]')).toBeVisible({ timeout: 5000 });
});
