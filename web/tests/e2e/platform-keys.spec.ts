import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { getRunnerProfile, gotoBoard, setCurrentPage, collapseLeftPanel } from './helpers';

// Plataforma PR #31: historial (deshacer/rehacer) + portapapeles
// (copiar/pegar/duplicar) + mantenimiento (dry-run reversible).
// Todo vive en el menú de la tecla (bd-key-menu-btn) y es reversible:
// cada test crea su página y la borra al terminar.

const API = 'http://localhost:3001/api/v1';
const TOAST = (text: string) => ({ type: 'local.toast', parameters: { text } });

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

async function setup(request: APIRequestContext, tag: string, label: string): Promise<Ctx> {
  const profile = await getRunnerProfile(request);
  const origPage = (await apiJson(request, 'GET', '/settings?key=current.page_id'))?.value ?? '';
  const origProfile = (await apiJson(request, 'GET', '/settings?key=current.profile_id'))?.value ?? '';
  const created = await apiJson(request, 'POST', '/pages', {
    profile_id: profile.id, name: `${tag}-keys`, order_idx: 140, is_folder: 0, data: {},
  });
  const btn = await apiJson(request, 'POST', '/buttons', {
    page_id: created.id, position: 0,
    data: {
      label,
      backgroundColor: '#374151',
      textColor: '#f1f5f9',
      actions: [TOAST(`${tag}-FIRED`)],
    },
  });
  await apiJson(request, 'POST', '/settings', { key: 'current.profile_id', value: profile.id });
  await setCurrentPage(request, created.id);
  return { tag, pageId: created.id, buttonId: btn.id, origPage, origProfile };
}

async function teardown(request: APIRequestContext, ctx: Ctx) {
  await request.delete(`${API}/press-logs?buttonId=${ctx.buttonId}`, { failOnStatusCode: false }).catch(() => {});
  const buttons = await request.get(`${API}/buttons?pageId=${ctx.pageId}`).catch(() => null);
  if (buttons?.ok()) {
    for (const b of (await buttons.json()) as any[]) {
      if (b?.id) await request.delete(`${API}/buttons/${b.id}`, { failOnStatusCode: false }).catch(() => {});
    }
  }
  await request.delete(`${API}/pages/${ctx.pageId}`, { failOnStatusCode: false }).catch(() => {});
  if (ctx.origProfile) {
    await request.post(`${API}/settings`, { data: { key: 'current.profile_id', value: ctx.origProfile } }).catch(() => {});
  }
  if (ctx.origPage) {
    await request.post(`${API}/settings`, { data: { key: 'current.page_id', value: ctx.origPage } }).catch(() => {});
  }
  const gone = await request.get(`${API}/buttons?pageId=${ctx.pageId}`, { failOnStatusCode: false }).catch(() => null);
  expect(gone === null || gone.status() !== 200 || (await gone.json()).length === 0).toBe(true);
}

async function openBoardOnKey(page: Page, ctx: Ctx, label: string) {
  await gotoBoard(page);
  await dismissWelcome(page);
  await collapseLeftPanel(page);
  await page.locator(`.bd-page .bd-chip`, { hasText: `${ctx.tag}-keys` }).first().click({ timeout: 15000 });
  await expect(page.locator(`[data-cy=bd-key]`, { hasText: label }).first()).toBeVisible({ timeout: 15000 });
  await page.locator(`[data-cy=bd-key]`, { hasText: label }).first().click({ timeout: 15000 });
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
}

async function openKeyMenu(page: Page) {
  await page.locator('[data-cy=bd-key-menu-btn]').click({ timeout: 5000 });
}

test.describe('Historial y portapapeles de teclas', () => {
  test.describe.configure({ timeout: 120000 });

  test('deshacer/rehacer revierten el título editado', async ({ page, request }) => {
    const tag = `KU-${Date.now().toString(36)}`;
    const label = `${tag}-undo`;
    const ctx = await setup(request, tag, label);
    try {
      await openBoardOnKey(page, ctx, label);

      // Editar el título y esperar al autoguardado (debounce 800 ms → PUT).
      const savePromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons/') && res.request().method() === 'PUT',
        { timeout: 15000 },
      );
      await page.locator('[data-cy=bd-key-title]').fill(`${label}-EDIT`);
      await savePromise;

      // Deshacer: el título vuelve al original + toast.
      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-undo]').click({ timeout: 5000 });
      await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-cy=bd-key-title]')).toHaveValue(label, { timeout: 10000 });

      // Rehacer: el título editado vuelve.
      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-redo]').click({ timeout: 5000 });
      await expect(page.locator('[data-cy=bd-key-title]')).toHaveValue(`${label}-EDIT`, { timeout: 10000 });
    } finally {
      await teardown(request, ctx);
    }
  });

  test('copiar/pegar clona la tecla en otro slot', async ({ page, request }) => {
    const tag = `KC-${Date.now().toString(36)}`;
    const label = `${tag}-copy`;
    const ctx = await setup(request, tag, label);
    try {
      await openBoardOnKey(page, ctx, label);

      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-copy]').click({ timeout: 5000 });
      await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 10000 });

      // Pegar sobre un slot vacío (posición 5): crea el botón clonado.
      const createPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons') && res.request().method() === 'POST',
        { timeout: 15000 },
      );
      await page.locator('[data-swapy-slot="slot-5"] [data-cy=bd-key]').click({ timeout: 15000 });
      await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-paste]').click({ timeout: 5000 });
      await createPromise;
      await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 10000 });

      // Dos teclas con la misma etiqueta, ids distintos.
      const buttons = (await (await request.get(`${API}/buttons?pageId=${ctx.pageId}`)).json()) as any[];
      const clones = buttons.filter((b) => (b?.data?.label ?? b?.label) === label || JSON.stringify(b?.data ?? {}).includes(label));
      expect(clones.length).toBeGreaterThanOrEqual(2);
      const ids = new Set(clones.map((b) => b.id));
      expect(ids.size).toBe(clones.length);
    } finally {
      await teardown(request, ctx);
    }
  });

  test('duplicar crea una tecla libre con el mismo contenido', async ({ page, request }) => {
    const tag = `KD-${Date.now().toString(36)}`;
    const label = `${tag}-dup`;
    const ctx = await setup(request, tag, label);
    const before = ((await (await request.get(`${API}/buttons?pageId=${ctx.pageId}`)).json()) as any[]).length;
    try {
      await openBoardOnKey(page, ctx, label);

      const createPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons') && res.request().method() === 'POST',
        { timeout: 15000 },
      );
      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-duplicate]').click({ timeout: 5000 });
      await createPromise;
      await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 10000 });

      const after = (await (await request.get(`${API}/buttons?pageId=${ctx.pageId}`)).json()) as any[];
      expect(after.length).toBe(before + 1);
    } finally {
      await teardown(request, ctx);
    }
  });

  test('mantenimiento desactiva la tecla (dry-run) sin borrarla', async ({ page, request }) => {
    const tag = `KM-${Date.now().toString(36)}`;
    const label = `${tag}-maint`;
    const ctx = await setup(request, tag, label);
    try {
      await openBoardOnKey(page, ctx, label);

      // Pausar: badge visible + flag persistido.
      const savePromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons/') && res.request().method() === 'PUT',
        { timeout: 15000 },
      );
      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-maintenance]').click({ timeout: 5000 });
      await savePromise;
      await expect(page.locator('[data-cy=bd-key-disabled-badge]')).toBeVisible({ timeout: 10000 });
      const stored = await apiJson(request, 'GET', `/buttons?pageId=${ctx.pageId}`);
      const mine = (stored as any[]).find((b) => b.id === ctx.buttonId);
      expect(mine?.data?.disabled).toBe(true);

      // En dry-run, Probar no ejecuta (sin toast).
      await page.locator('[data-cy=bd-test-key]').click({ timeout: 5000 });
      await page.waitForTimeout(2000);
      await expect(page.locator('.bd-toast', { hasText: `${tag}-FIRED` })).toHaveCount(0);

      // Reanudar: el badge desaparece y Probar vuelve a funcionar.
      const resumePromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/buttons/') && res.request().method() === 'PUT',
        { timeout: 15000 },
      );
      await openKeyMenu(page);
      await page.locator('[data-cy=bd-key-menu-maintenance]').click({ timeout: 5000 });
      await resumePromise;
      await expect(page.locator('[data-cy=bd-key-disabled-badge]')).toHaveCount(0);
      await page.locator('[data-cy=bd-test-key]').click({ timeout: 5000 });
      await expect(page.locator('.bd-toast', { hasText: `${tag}-FIRED` })).toBeVisible({ timeout: 10000 });
    } finally {
      await teardown(request, ctx);
    }
  });
});
