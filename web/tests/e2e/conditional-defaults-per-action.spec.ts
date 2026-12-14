import { test, expect } from '@playwright/test';

/**
 * conditional-defaults-per-action.spec.ts — per-action conditional defaults
 * with provenance (auto seeds never clobber user aspects).
 *
 * 1. Fresh multimedia add (transport default) seeds ONLY the playing pair —
 *    never the muted pair (regression: previous/next-style adds showed
 *    unrelated resume aspects).
 * 2. Customize a seeded aspect, then change the operation to `next`:
 *    navigation offers no presets and the customized aspects stay intact —
 *    no dialog, no rewrite.
 */

const API = process.env.BUNDECK_E2E_API ?? 'http://localhost:3001/api/v1';

let testPageId = '';
let restorePageId = '';

test.beforeEach(async ({ page, request }) => {
  testPageId = '';
  await page.goto('/');
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  // Hygiene: sweep orphan pages from previous runs.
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

  // New page via UI (becomes auto-selected).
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

async function getButtonAt(request: any, position: number) {
  const res = await request.get(`${API}/buttons?pageId=${testPageId}`);
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as any[]).find((b: any) => b.position === position);
}

async function addMultimediaViaPalette(page: any) {
  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: /Añadir acción|Add action/ }).first().click();
  await expect(page.locator('dialog.bd-cmd[open]')).toBeVisible({ timeout: 5000 });
  await page.locator('#bd-cq').fill('multimedia');
  const item = page
    .locator('[data-cy=bd-palette-item]', { hasText: /Multimedia|multimedia/ })
    .first();
  await expect(item).toBeVisible({ timeout: 10000 });
  return item;
}

test('fresh multimedia add seeds only the playing pair', async ({ page, request }) => {
  const item = await addMultimediaViaPalette(page);
  const putPromise = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('multimediaPlaying') ?? false),
    { timeout: 15000 },
  );
  await item.click();
  await putPromise;

  // Seeded silently: single action, no conditions before → no dialog.
  await expect(page.locator('dialog.bd-confirm[open]')).toHaveCount(0);

  const row = await getButtonAt(request, 0);
  expect(row?.data?.actions?.map((a: any) => a.type)).toContain('multimedia.multimedia');
  const looks = row?.data?.looks ?? [];
  expect(looks.map((l: any) => l.cond)).toEqual(['multimediaPlaying', 'multimediaPlaying == falso']);
  // Provenance: auto seeds are flagged, never confused with user aspects.
  for (const l of looks) {
    expect(l.auto).toBe(true);
    expect(l.autoVar).toBe('multimediaPlaying');
  }

  // Visible in the Aspect tab.
  await page.locator('[data-cy=bd-tab-appearance]').click();
  await expect(page.locator('.bd-rl')).toHaveCount(2, { timeout: 10000 });
});

test('custom aspects survive an operation change; navigation offers nothing', async ({
  page,
  request,
}) => {
  const item = await addMultimediaViaPalette(page);
  const seedPromise = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('multimediaPlaying') ?? false),
    { timeout: 15000 },
  );
  await item.click();
  await seedPromise;
  await expect(page.locator('dialog.bd-confirm[open]')).toHaveCount(0);

  // Customize the seeded on-state (this marks it user-owned).
  await page.locator('[data-cy=bd-tab-appearance]').click();
  await expect(page.locator('.bd-rl')).toHaveCount(2, { timeout: 10000 });
  const titleEdit = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('My playing view') ?? false),
    { timeout: 15000 },
  );
  await page.locator('#bd-lt-0').fill('My playing view');
  await titleEdit;

  // Switch the operation to `next` (navigation: no state to show).
  await page.locator('[data-cy=bd-tab-actions]').click();
  const opSelect = page.locator('#sf-action');
  await expect(opSelect).toBeVisible({ timeout: 10000 });
  const opSaved = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('"action":"next"') ?? false),
    { timeout: 15000 },
  );
  await opSelect.selectOption('next');
  await opSaved;

  // No dialog on operation change, and the customized aspects are intact.
  await expect(page.locator('dialog.bd-confirm[open]')).toHaveCount(0);
  const row = await getButtonAt(request, 0);
  expect(row?.data?.actions?.[0]?.parameters?.action).toBe('next');
  const looks = row?.data?.looks ?? [];
  expect(looks.map((l: any) => l.cond)).toEqual(['multimediaPlaying', 'multimediaPlaying == falso']);
  expect(looks[0]).toMatchObject({ t: 'My playing view' });

  // Navigation offers no conditional presets for this key anymore.
  await page.locator('[data-cy=bd-tab-appearance]').click();
  await expect(page.locator('[data-cy=bd-presets]')).toHaveCount(0);
  await expect(page.locator('.bd-rl')).toHaveCount(2, { timeout: 10000 });
});
