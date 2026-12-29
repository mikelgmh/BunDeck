import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { getRunnerProfile, gotoBoard, setCurrentPage, collapseLeftPanel } from './helpers';

// Plataforma PR #31: botón Probar por fila de acción + on/off por fila +
// filas plegables + toasts de ejecución (éxito y error).
// Las acciones peligrosas (system-power, display…) NUNCA se ejecutan:
// la fila buena usa `local.toast` y la que falla `local.set-var` vacío
// (el daemon responde success:false sin efectos fuera de la app).

const API = 'http://localhost:3001/api/v1';
const OK_TEXT = (tag: string) => `${tag}-ROW-OK`;
const goodAction = (tag: string) => ({ type: 'local.toast', parameters: { text: OK_TEXT(tag) } });
const badAction = () => ({ type: 'local.set-var', parameters: {} });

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

async function setup(request: APIRequestContext, tag: string, actions: unknown[]): Promise<Ctx> {
  const profile = await getRunnerProfile(request);
  const origPage = (await apiJson(request, 'GET', '/settings?key=current.page_id'))?.value ?? '';
  const origProfile = (await apiJson(request, 'GET', '/settings?key=current.profile_id'))?.value ?? '';
  const created = await apiJson(request, 'POST', '/pages', {
    profile_id: profile.id, name: `${tag}-actions`, order_idx: 140, is_folder: 0, data: {},
  });
  const btn = await apiJson(request, 'POST', '/buttons', {
    page_id: created.id, position: 0,
    data: {
      label: `${tag}-key`,
      backgroundColor: '#374151',
      textColor: '#f1f5f9',
      actions,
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
  await page.locator(`.bd-page .bd-chip`, { hasText: `${ctx.tag}-actions` }).first().click({ timeout: 15000 });
  await expect(page.locator(`[data-cy=bd-key]`, { hasText: `${ctx.tag}-key` }).first()).toBeVisible({ timeout: 15000 });
  await page.locator(`[data-cy=bd-key]`, { hasText: `${ctx.tag}-key` }).first().click({ timeout: 15000 });
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
  await expect(page.locator('[data-cy=bd-action-row]').first()).toBeVisible({ timeout: 10000 });
}

test.describe('Probar por fila y toasts de ejecución', () => {
  test.describe.configure({ timeout: 120000 });

  test('probar la tecla buena muestra su toast (éxito)', async ({ page, request }) => {
    const tag = `TA-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag, [goodAction(tag)]);
    try {
      await openBoardOnKey(page, ctx);
      await expect(page.locator('[data-cy=bd-test-key]')).toBeEnabled({ timeout: 5000 });
      await page.locator('[data-cy=bd-test-key]').click();
      await expect(page.locator('.bd-toast', { hasText: OK_TEXT(tag) })).toBeVisible({ timeout: 10000 });
    } finally {
      await teardown(request, ctx);
    }
  });

  test('probar una fila que falla muestra el error del daemon', async ({ page, request }) => {
    const tag = `TE-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag, [goodAction(tag), badAction()]);
    try {
      await openBoardOnKey(page, ctx);
      await expect(page.locator('[data-cy=bd-action-row]')).toHaveCount(2, { timeout: 10000 });

      // La segunda fila (set-var sin variable) falla en el daemon.
      const row = page.locator('[data-cy=bd-action-row]').nth(1);
      const execPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/actions/execute') && res.request().method() === 'POST',
        { timeout: 15000 },
      );
      await row.locator('[data-cy=bd-action-test]').click();
      const execRes = await execPromise;
      expect(execRes.ok()).toBeTruthy();
      // El shell avisa con toast (sin romper el inspector).
      await expect(page.locator('.bd-toast', { hasText: 'Elige una variable' })).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-cy=bd-action-row]')).toHaveCount(2);
    } finally {
      await teardown(request, ctx);
    }
  });

  test('apagar una fila persiste enabled=false y atenúa el cuerpo', async ({ page, request }) => {
    const tag = `TT-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag, [goodAction(tag), goodAction(tag)]);
    try {
      await openBoardOnKey(page, ctx);
      await expect(page.locator('[data-cy=bd-action-row]')).toHaveCount(2, { timeout: 10000 });

      const savePromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons/') && res.request().method() === 'PUT',
        { timeout: 15000 },
      );
      const row = page.locator('[data-cy=bd-action-row]').first();
      await row.locator('[data-cy=bd-action-enabled]').click();
      await savePromise;

      await expect(row.locator('[data-cy=bd-action-body]')).toHaveClass(/is-off/, { timeout: 10000 });
      const stored = await apiJson(request, 'GET', `/buttons?pageId=${ctx.pageId}`);
      const mine = (stored as any[]).find((b) => b.id === ctx.buttonId);
      const actions = mine?.data?.actions ?? [];
      expect(actions[0]?.enabled).toBe(false);
      expect(actions[1]?.enabled ?? true).not.toBe(false);
    } finally {
      await teardown(request, ctx);
    }
  });

  test('las filas se pliegan y despliegan sin perder contenido', async ({ page, request }) => {
    const tag = `TC-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag, [goodAction(tag), goodAction(tag)]);
    try {
      await openBoardOnKey(page, ctx);
      const row = page.locator('[data-cy=bd-action-row]').first();
      const body = row.locator('[data-cy=bd-action-body]');
      await expect(body).toBeVisible({ timeout: 10000 });

      await row.locator('[data-cy=bd-action-collapse]').click();
      await expect(body).toBeHidden({ timeout: 5000 });

      await row.locator('[data-cy=bd-action-collapse]').click();
      await expect(body).toBeVisible({ timeout: 5000 });
      // El contenido sigue ahí (input del toast con el texto).
      await expect(body.locator('input[type="text"]').first()).toHaveValue(OK_TEXT(tag), { timeout: 5000 });
    } finally {
      await teardown(request, ctx);
    }
  });
});
