import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { getRunnerProfile, gotoBoard, setCurrentPage, collapseLeftPanel } from './helpers';

// Plataforma PR #31: estadísticas de uso por tecla (ayuda, no telemetría).
// Lee el historial existente (GET /buttons/:id/logs) y lo resume junto al
// inspector (bd-key-stats), con aviso cuando la tasa de error es alta.

const API = 'http://localhost:3001/api/v1';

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
    profile_id: profile.id, name: `${tag}-stats`, order_idx: 140, is_folder: 0, data: {},
  });
  const btn = await apiJson(request, 'POST', '/buttons', {
    page_id: created.id, position: 0,
    data: {
      label: `${tag}-key`,
      backgroundColor: '#374151',
      textColor: '#f1f5f9',
      actions: [{ type: 'local.toast', parameters: { text: `${tag}-FIRED` } }],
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

async function seedLogs(request: APIRequestContext, ctx: Ctx, ok: number, fail: number) {
  for (let i = 0; i < ok; i++) {
    await apiJson(request, 'POST', '/press-logs', {
      buttonId: ctx.buttonId, pageId: ctx.pageId, pressType: 'short', source: 'web',
      actionType: 'flow.log', success: true,
    });
  }
  for (let i = 0; i < fail; i++) {
    await apiJson(request, 'POST', '/press-logs', {
      buttonId: ctx.buttonId, pageId: ctx.pageId, pressType: 'short', source: 'web',
      actionType: 'flow.log', success: false, error: 'boom',
    });
  }
}

async function openBoardOnKey(page: Page, ctx: Ctx) {
  await gotoBoard(page);
  await dismissWelcome(page);
  await collapseLeftPanel(page);
  await page.locator(`.bd-page .bd-chip`, { hasText: `${ctx.tag}-stats` }).first().click({ timeout: 15000 });
  await expect(page.locator(`[data-cy=bd-key]`, { hasText: `${ctx.tag}-key` }).first()).toBeVisible({ timeout: 15000 });
  await page.locator(`[data-cy=bd-key]`, { hasText: `${ctx.tag}-key` }).first().click({ timeout: 15000 });
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
}

test.describe('Estadísticas de uso por tecla', () => {
  test.describe.configure({ timeout: 120000 });

  test('sin registros no muestra el bloque de stats', async ({ page, request }) => {
    const tag = `SE-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag);
    try {
      await openBoardOnKey(page, ctx);
      await expect(page.locator('[data-cy=bd-key-stats]')).toHaveCount(0, { timeout: 5000 });
    } finally {
      await teardown(request, ctx);
    }
  });

  test('con registros resume pulsaciones y avisa si falla mucho', async ({ page, request }) => {
    const tag = `SF-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag);
    try {
      // 3 ok + 1 fallo = 25 % de error sobre 4 pulsaciones (umbral: ≥20 % y ≥3).
      await seedLogs(request, ctx, 3, 1);
      await openBoardOnKey(page, ctx);
      const stats = page.locator('[data-cy=bd-key-stats]');
      await expect(stats).toBeVisible({ timeout: 10000 });
      await expect(stats).toContainText('4', { timeout: 5000 });
      // Aviso de fallo (clase de error) con el tipo problemático.
      await expect(stats).toHaveClass(/bd-err/, { timeout: 5000 });
      await expect(stats).toContainText('flow.log', { timeout: 5000 });
    } finally {
      await teardown(request, ctx);
    }
  });
});
