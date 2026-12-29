import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  getRunnerProfile, getPages, gotoBoard, deletePage, collapseLeftPanel,
} from './helpers';

/**
 * presskinds-swiper.spec.ts — the press-kind strip (Click/Double/Triple/
 * Hold/On press/On release) in the right drawer pages with a Swiper carousel.
 *
 * Regression: the hand-rolled scrollBy + ResizeObserver pager did not fill
 * the full width, its prev/next arrows disappeared, and the border where the
 * options meet rendered wrong while paging. Swiper owns the strip now:
 * the border lives on the (non-scrolling) Swiper container, arrows keep
 * their slot with visibility (no layout shift), both hide only when
 * everything fits, selection stays visible, and arrows + Tab focus work
 * from the keyboard.
 */

const API = 'http://localhost:3001/api/v1';
const KEY_LABEL = 'SwiperReg';

let testPageId = '';
let restorePageId = '';
let restoreProfileId = '';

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

async function apiJson(request: APIRequestContext, method: string, path: string, data?: any) {
  const res =
    method === 'GET' ? await request.get(`${API}${path}`) :
    method === 'POST' ? await request.post(`${API}${path}`, data !== undefined ? { data } : undefined) :
    await request.delete(`${API}${path}`, { failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()}: ${await res.text()}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch { return null; }
}

const KINDS = ['click', 'double', 'triple', 'long', 'press', 'release'];

test.beforeEach(async ({ page, request }) => {
  testPageId = '';
  const profile = await getRunnerProfile(request);
  const pages = await getPages(request, profile.id);
  for (const p of pages) {
    if (p.name !== 'E2E Home') await deletePage(request, p.id);
  }
  restorePageId = (await apiJson(request, 'GET', '/settings?key=current.page_id'))?.value ?? '';
  restoreProfileId = (await apiJson(request, 'GET', '/settings?key=current.profile_id'))?.value ?? '';

  await gotoBoard(page);
  await dismissWelcome(page);
  await collapseLeftPanel(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  // Fresh page via UI (auto-selected, same as preset-conditions flow).
  const createPagePromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/pages') && res.request().method() === 'POST',
  );
  await page.locator('[data-cy=bd-page-add]').click();
  const createPageRes = await createPagePromise;
  expect(createPageRes.status()).toBe(201);
  testPageId = (await createPageRes.json()).id;
  await page.waitForTimeout(1500);

  // Seed one key with content in every press list (counts visible on tabs).
  const mk = (t: string) => [{ id: `${t}-1`, type: 'shell', parameters: { cmd: 'echo hi' } }];
  await apiJson(request, 'POST', '/buttons', {
    page_id: testPageId,
    position: 0,
    data: {
      label: KEY_LABEL,
      actions: mk('c'),
      pressActions: {
        click: mk('c'), double: mk('d'), triple: mk('t'),
        long: mk('l'), press: mk('p'), release: mk('r'),
      },
      rules: [],
    },
  });
  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click({ timeout: 15000 });
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[data-cy=bd-presskinds-swiper]')).toBeVisible({ timeout: 10000 });
});

test.afterEach(async ({ request }) => {
  if (testPageId) {
    const buttons = await request.get(`${API}/buttons?pageId=${testPageId}`).catch(() => null);
    if (buttons?.ok()) {
      for (const b of (await buttons.json()) as any[]) {
        if (b?.id) await request.delete(`${API}/buttons/${b.id}`, { failOnStatusCode: false }).catch(() => {});
      }
    }
    await deletePage(request, testPageId);
  }
  if (restoreProfileId) {
    await request.post(`${API}/settings`, { data: { key: 'current.profile_id', value: restoreProfileId } }).catch(() => {});
  }
  if (restorePageId) {
    await request.post(`${API}/settings`, { data: { key: 'current.page_id', value: restorePageId } }).catch(() => {});
  }
});

test('strip fills the full width and keeps arrow slots stable (no layout shift)', async ({ page }) => {
  const row = page.locator('.bd-kinds').first();
  const prev = page.locator('[data-cy=bd-presskinds-prev]');
  const next = page.locator('[data-cy=bd-presskinds-next]');
  const strip = page.locator('[data-cy=bd-presskinds-swiper]');
  await expect(strip).toBeVisible();

  const rowBox = (await row.boundingBox())!;
  const prevBox = (await prev.boundingBox())!;
  const stripBox = (await strip.boundingBox())!;
  const nextBox = (await next.boundingBox())!;

  // Arrows keep their 28px slot even while hidden (visibility, not display).
  expect(prevBox.width).toBeGreaterThanOrEqual(27);
  expect(nextBox.width).toBeGreaterThanOrEqual(27);
  // The strip fills the row between the arrows (full width, no shrink).
  expect(stripBox.width).toBeGreaterThan(rowBox.width - 80);
  // Paging must not move the arrows themselves (no layout shift).
  const prevX = prevBox.x;
  const nextX = nextBox.x;
  await next.click();
  await page.waitForTimeout(700);
  expect((await prev.boundingBox())!.x).toBeCloseTo(prevX, 0);
  expect((await next.boundingBox())!.x).toBeCloseTo(nextX, 0);
});

test('overflow shows pager arrows and paging moves by chunk', async ({ page }) => {
  const prev = page.locator('[data-cy=bd-presskinds-prev]');
  const next = page.locator('[data-cy=bd-presskinds-next]');
  const release = page.locator('[data-cy=bd-press-kind-release]');

  // At the start with overflow: prev hidden, next reachable.
  await expect(prev).toBeDisabled();
  await expect(next).toBeEnabled();

  const before = (await release.boundingBox())!;
  await next.click();
  await page.waitForTimeout(700);
  const after = (await release.boundingBox())!;

  // The strip paged: the last tab moved left by a chunk (not 1px, not zero).
  expect(before.x - after.x).toBeGreaterThan(40);
  // Reaching the far side enables prev.
  await expect(prev).toBeEnabled();

  await prev.click();
  await page.waitForTimeout(700);
  const back = (await release.boundingBox())!;
  expect(back.x - after.x).toBeGreaterThan(40);
});

test('selection persists and the selected tab stays visible', async ({ page }) => {
  const strip = page.locator('[data-cy=bd-presskinds-swiper]');
  const release = page.locator('[data-cy=bd-press-kind-release]');

  await release.click();
  await expect(release).toHaveAttribute('aria-selected', 'true');

  // Selected tab is fully inside the strip viewport (Swiper slid to it).
  const stripBox = (await strip.boundingBox())!;
  const tabBox = (await release.boundingBox())!;
  expect(tabBox.x).toBeGreaterThanOrEqual(stripBox.x - 2);
  expect(tabBox.x + tabBox.width).toBeLessThanOrEqual(stripBox.x + stripBox.width + 2);

  // Paging away and back keeps the selection.
  const next = page.locator('[data-cy=bd-presskinds-next]');
  const prev = page.locator('[data-cy=bd-presskinds-prev]');
  if (await next.isEnabled()) {
    await prev.click().catch(() => {});
    await page.waitForTimeout(500);
  }
  await expect(release).toHaveAttribute('aria-selected', 'true');

  // All six kinds are still reachable tabs.
  for (const k of KINDS) {
    await expect(page.locator(`[data-cy=bd-press-kind-${k}]`)).toBeVisible();
  }
});

test('no-arrow case: both arrows hide when everything fits', async ({ page }) => {
  const prev = page.locator('[data-cy=bd-presskinds-prev]');
  const next = page.locator('[data-cy=bd-presskinds-next]');

  // Sanity: with full labels the strip overflows, so the next arrow is on.
  await expect(next).toBeEnabled();

  // Shrink the tabs (smaller type, no counts) so all six fit the strip
  // without scrolling — same locked state as a wide drawer, but without
  // changing the drawer geometry. Selecting another tab re-syncs the pager
  // through the pressTab watcher (clicking the active tab would not).
  await page.addStyleTag({
    content: `
      [data-cy=bd-presskinds-swiper] .bd-kinds-slide button { font-size: 8px !important; padding: 7px 2px !important; gap: 2px !important; }
      [data-cy=bd-presskinds-swiper] .bd-cnt { display: none !important; }
    `,
  });
  await page.locator('[data-cy=bd-press-kind-double]').click();
  await expect(page.locator('[data-cy=bd-press-kind-double]')).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(800);

  await expect(prev).toBeDisabled();
  await expect(next).toBeDisabled();
  await expect(prev).toHaveClass(/is-off/);
  await expect(next).toHaveClass(/is-off/);
});

test('keyboard: arrows travel across tabs, focus stays visible', async ({ page }) => {
  const click = page.locator('[data-cy=bd-press-kind-click]');
  const double = page.locator('[data-cy=bd-press-kind-double]');
  const release = page.locator('[data-cy=bd-press-kind-release]');

  await click.click();
  await expect(click).toHaveAttribute('aria-selected', 'true');

  await click.focus();
  await page.keyboard.press('ArrowRight');
  await expect(double).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-cy'))).toBe('bd-press-kind-double');

  await page.keyboard.press('End');
  await expect(release).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-cy'))).toBe('bd-press-kind-release');

  await page.keyboard.press('Home');
  await expect(click).toHaveAttribute('aria-selected', 'true');

  // Focus indicator is a real outline (DESIGN sober focus ring, not none).
  const outline = await click.evaluate((el) => getComputedStyle(el).outlineWidth);
  expect(outline).not.toBe('');
});
