import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { getRunnerProfile, gotoBoard, setCurrentPage, collapseLeftPanel } from './helpers';

// UX PR #32: IconPicker con sugeridos por acción, recientes del equipo y
// búsqueda bilingüe ES/EN (microfono→mic, luz→lightbulb).

const API = 'http://localhost:3001/api/v1';
const RECENTS_KEY = 'bundeck:icon-recents-v1';

async function dismissWelcome(page: Page) {
  try {
    await page.evaluate(() => {
      try { window.localStorage.setItem('bundeck:welcome-seen', '1'); } catch { /* noop */ }
      const d = document.querySelector('[data-cy=bd-welcome]') as any;
      try { if (d && d.open) d.close(); } catch { /* noop */ }
    });
  } catch { /* noop */ }
}

async function apiJson(request: APIRequestContext, method: string, path: string, data?: any) {
  const res =
    method === 'GET' ? await request.get(`${API}${path}`) :
    method === 'POST' ? await request.post(`${API}${path}`, data !== undefined ? { data } : undefined) :
    await request.delete(`${API}${path}`, { failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch { return null; }
}

interface Ctx {
  tag: string;
  pageId: string;
  buttonId: string;
  origPage: string;
  origProfile: string;
}

async function setup(request: APIRequestContext, tag: string): Promise<Ctx> {
  const profile = await getRunnerProfile(request);
  const origPage = (await apiJson(request, 'GET', '/settings?key=current.page_id'))?.value ?? '';
  const origProfile = (await apiJson(request, 'GET', '/settings?key=current.profile_id'))?.value ?? '';
  const created = await apiJson(request, 'POST', '/pages', {
    profile_id: profile.id, name: `${tag}-icons`, order_idx: 140, is_folder: 0, data: {},
  });
  // Acción de mute: el picker sugiere iconos de micro.
  const btn = await apiJson(request, 'POST', '/buttons', {
    page_id: created.id, position: 0,
    data: {
      label: `${tag}-key`,
      backgroundColor: '#374151',
      textColor: '#f1f5f9',
      actions: [{ type: 'discord.toggle-mute', parameters: {} }],
    },
  });
  await apiJson(request, 'POST', '/settings', { key: 'current.profile_id', value: profile.id });
  await setCurrentPage(request, created.id);
  return { tag, pageId: created.id, buttonId: btn.id, origPage, origProfile };
}

async function teardown(request: APIRequestContext, ctx: Ctx) {
  await request.delete(`${API}/press-logs?buttonId=${ctx.buttonId}`, { failOnStatusCode: false }).catch(() => {});
  await request.delete(`${API}/buttons/${ctx.buttonId}`, { failOnStatusCode: false }).catch(() => {});
  await request.delete(`${API}/pages/${ctx.pageId}`, { failOnStatusCode: false }).catch(() => {});
  if (ctx.origProfile) {
    await request.post(`${API}/settings`, { data: { key: 'current.profile_id', value: ctx.origProfile } }).catch(() => {});
  }
  if (ctx.origPage) {
    await request.post(`${API}/settings`, { data: { key: 'current.page_id', value: ctx.origPage } }).catch(() => {});
  }
}

async function openBoardOnKey(page: Page, ctx: Ctx) {
  await gotoBoard(page);
  await dismissWelcome(page);
  await collapseLeftPanel(page);
  await page.locator(`.bd-page .bd-chip`, { hasText: `${ctx.tag}-icons` }).first().click({ timeout: 15000 });
  await expect(page.locator(`[data-cy=bd-key]`, { hasText: `${ctx.tag}-key` }).first()).toBeVisible({ timeout: 15000 });
  await page.locator(`[data-cy=bd-key]`, { hasText: `${ctx.tag}-key` }).first().click({ timeout: 15000 });
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
}

test.describe('IconPicker: sugeridos, recientes y búsqueda bilingüe', () => {
  test.describe.configure({ timeout: 120000 });

  test('sugiere iconos según la acción y recuerda recientes al elegir', async ({ page, request }) => {
    const tag = `IS-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag);
    // Recientes sembrados: aparecen como atajo sin buscar.
    await page.addInitScript((key: string) => {
      try { window.localStorage.setItem(key, JSON.stringify(['Sun', 'Mic'])); } catch { /* noop */ }
    }, RECENTS_KEY);
    try {
      await openBoardOnKey(page, ctx);

      await page.locator('[data-cy=bd-key-preview]').click({ timeout: 5000 });
      await expect(page.locator('#bd-iq')).toBeVisible({ timeout: 10000 });

      // Sugerido por la acción (mute → mic).
      const suggest = page.locator('[data-cy=bd-icon-suggest]');
      await expect(suggest).toBeVisible({ timeout: 15000 });
      await expect(suggest.locator('button[aria-label="mic"]')).toBeVisible({ timeout: 10000 });

      // Recientes del equipo.
      const recents = page.locator('[data-cy=bd-icon-recents]');
      await expect(recents).toBeVisible({ timeout: 10000 });
      expect(await recents.locator('button').count()).toBeGreaterThanOrEqual(2);

      // Elegir un reciente cierra el diálogo y guarda el icono.
      const firstRecent = await recents.locator('button').first().getAttribute('aria-label');
      expect(firstRecent).toBeTruthy();
      const savePromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons/') && res.request().method() === 'PUT',
        { timeout: 15000 },
      );
      await recents.locator('button').first().click({ timeout: 5000 });
      await savePromise;
      await expect(page.locator('#bd-iq')).toBeHidden({ timeout: 10000 });

      const stored = await apiJson(request, 'GET', `/buttons?pageId=${ctx.pageId}`);
      const mine = (stored as any[]).find((b) => b.id === ctx.buttonId);
      expect(String(mine?.data?.icon ?? '')).toBeTruthy();
    } finally {
      await teardown(request, ctx);
    }
  });

  test('la búsqueda entiende español e inglés', async ({ page, request }) => {
    const tag = `IQ-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag);
    try {
      await openBoardOnKey(page, ctx);

      await page.locator('[data-cy=bd-key-preview]').click({ timeout: 5000 });
      await expect(page.locator('#bd-iq')).toBeVisible({ timeout: 10000 });

      // ES: microfono → mic-off.
      await page.locator('#bd-iq').fill('microfono');
      await expect(page.locator('.bd-ig button[aria-label="mic-off"]')).toBeVisible({ timeout: 15000 });

      // ES: luz → lightbulb.
      await page.locator('#bd-iq').fill('luz');
      await expect(page.locator('.bd-ig button[aria-label="lightbulb"]')).toBeVisible({ timeout: 15000 });

      await page.keyboard.press('Escape');
    } finally {
      await teardown(request, ctx);
    }
  });
});
