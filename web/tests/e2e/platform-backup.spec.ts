import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { getRunnerProfile, gotoBoard, setCurrentPage, collapseLeftPanel, API_BASE } from './helpers';

// Plataforma PR #31: instantáneas versionadas (backup versions) con diff por
// sección y restauración selectiva por página (merge).
// Solo se restaura la página de prueba en modo merge: el resto del daemon
// compartido no se toca. La instantánea creada se borra al terminar.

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
    method === 'GET' ? await request.get(`${API_BASE}${path}`) :
    method === 'POST' ? await request.post(`${API_BASE}${path}`, data !== undefined ? { data } : undefined) :
    await request.delete(`${API_BASE}${path}`, { failOnStatusCode: false });
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch { return null; }
}

interface Ctx {
  tag: string;
  pageId: string;
  pageName: string;
  buttonId: string;
  origPage: string;
  origProfile: string;
  snapshotId: string | null;
}

async function setup(request: APIRequestContext, tag: string): Promise<Ctx> {
  const profile = await getRunnerProfile(request);
  const origPage = (await apiJson(request, 'GET', '/settings?key=current.page_id'))?.value ?? '';
  const origProfile = (await apiJson(request, 'GET', '/settings?key=current.profile_id'))?.value ?? '';
  const pageName = `${tag}-backup`;
  const created = await apiJson(request, 'POST', '/pages', {
    profile_id: profile.id, name: pageName, order_idx: 140, is_folder: 0, data: {},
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
  return { tag, pageId: created.id, pageName, buttonId: btn.id, origPage, origProfile, snapshotId: null };
}

async function teardown(request: APIRequestContext, ctx: Ctx) {
  if (ctx.snapshotId) {
    await request.delete(`${API_BASE}/backups/${ctx.snapshotId}`, { failOnStatusCode: false }).catch(() => {});
  }
  await request.delete(`${API_BASE}/press-logs?buttonId=${ctx.buttonId}`, { failOnStatusCode: false }).catch(() => {});
  await request.delete(`${API_BASE}/buttons/${ctx.buttonId}`, { failOnStatusCode: false }).catch(() => {});
  await request.delete(`${API_BASE}/pages/${ctx.pageId}`, { failOnStatusCode: false }).catch(() => {});
  if (ctx.origProfile) {
    await request.post(`${API_BASE}/settings`, { data: { key: 'current.profile_id', value: ctx.origProfile } }).catch(() => {});
  }
  if (ctx.origPage) {
    await request.post(`${API_BASE}/settings`, { data: { key: 'current.page_id', value: ctx.origPage } }).catch(() => {});
  }
}

async function openBackupSection(page: Page) {
  await gotoBoard(page);
  await dismissWelcome(page);
  await collapseLeftPanel(page);
  await page.locator('[data-cy=bd-open-settings]').click({ timeout: 10000 });
  await expect(page.locator('[data-cy=bd-settings]')).toBeVisible({ timeout: 10000 });
  await page.locator('[data-cy=bd-settings] [data-sec="backup"]').click({ timeout: 5000 });
  await expect(page.locator('[data-cy=bd-backup-history]')).toBeVisible({ timeout: 10000 });
}

test.describe('Versiones de backup con diff y restore por página', () => {
  test.describe.configure({ timeout: 180000 });

  test('crear instantánea, ver diff y restaurar solo la página de prueba', async ({ page, request }) => {
    const tag = `BV-${Date.now().toString(36)}`;
    const ctx = await setup(request, tag);
    try {
      await openBackupSection(page);

      // Crear instantánea desde la UI (la lista ordena: la nueva es item-0).
      const snapPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/backups/snapshot') && res.request().method() === 'POST',
        { timeout: 60000 },
      );
      await page.locator('[data-cy=bd-backup-snapshot-create]').click({ timeout: 10000 });
      const snapRes = await snapPromise;
      expect(snapRes.ok()).toBeTruthy();
      const meta = await snapRes.json();
      expect(meta?.id).toBeTruthy();
      ctx.snapshotId = meta.id;
      await expect(page.locator('[data-cy=bd-backup-item-0]')).toBeVisible({ timeout: 15000 });

      // Mutar la página tras la instantánea: el diff la marcará modificada.
      await request.put(`${API_BASE}/pages/${ctx.pageId}`, {
        data: { name: `${ctx.pageName}-MUT` },
        failOnStatusCode: false,
      }).catch(() => {});

      // Diff: filas por sección + la página de prueba seleccionable.
      const diffPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/v1/backups/${ctx.snapshotId}/diff`),
        { timeout: 30000 },
      );
      await page.locator('[data-cy=bd-backup-diff-0]').click({ timeout: 5000 });
      await diffPromise;
      await expect(page.locator('[data-cy=bd-backup-sec-pages]').first()).toBeVisible({ timeout: 10000 });
      const pageCheck = page.locator(`[data-cy=bd-backup-page-${ctx.pageId}]`);
      await expect(pageCheck).toBeVisible({ timeout: 10000 });
      await expect(pageCheck).toBeChecked({ timeout: 5000 });

      // Sin páginas marcadas no se puede restaurar; al remarcar, sí.
      // (el diff preselecciona TODAS las no añadidas: se desmarcan todas).
      const boxes = page.locator('[data-cy=bd-backup-list] input[data-cy^="bd-backup-page-"]');
      const n = await boxes.count();
      expect(n).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < n; i++) {
        await boxes.nth(i).uncheck({ timeout: 5000 });
      }
      await expect(page.locator('[data-cy=bd-backup-restore-0]')).toBeDisabled({ timeout: 5000 });
      await pageCheck.check({ timeout: 5000 });
      await expect(page.locator('[data-cy=bd-backup-restore-0]')).toBeEnabled({ timeout: 5000 });

      // Restaurar solo esta página (merge): el nombre vuelve al original.
      const restorePromise = page.waitForResponse(
        (res) => res.url().includes(`/api/v1/backups/${ctx.snapshotId}/restore`) && res.request().method() === 'POST',
        { timeout: 60000 },
      );
      await page.locator('[data-cy=bd-backup-restore-0]').click({ timeout: 5000 });
      const restoreRes = await restorePromise;
      expect(restoreRes.ok()).toBeTruthy();
      await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 15000 });

      const pages = (await apiJson(request, 'GET', `/pages?profileId=${(await getRunnerProfile(request)).id}`)) as any[];
      const mine = pages.find((p) => p.id === ctx.pageId);
      expect(mine?.name).toBe(ctx.pageName);
    } finally {
      await teardown(request, ctx);
    }
  });
});
