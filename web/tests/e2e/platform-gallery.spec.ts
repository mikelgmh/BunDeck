import { test, expect, type APIRequestContext } from '@playwright/test';
import { gotoBoard, collapseLeftPanel, API_BASE } from './helpers';

// Plataforma PR #31: galería de plantillas demo instalables en 1 clic.
// La instalación crea SIEMPRE un perfil nuevo (no pisa nada) y el test lo
// borra al terminar para no dejar rastro en el daemon compartido.

async function dismissWelcome(page: any) {
  try {
    await page.evaluate(() => {
      try { window.localStorage.setItem('bundeck:welcome-seen', '1'); } catch { /* noop */ }
      const d = document.querySelector('[data-cy=bd-welcome]') as any;
      try { if (d && d.open) d.close(); } catch { /* noop */ }
    });
  } catch { /* noop */ }
}

async function profileIds(request: APIRequestContext): Promise<Set<string>> {
  const res = await request.get(`${API_BASE}/profiles`);
  if (!res.ok()) throw new Error(`GET /profiles -> ${res.status()}`);
  return new Set(((await res.json()) as any[]).map((p) => p.id));
}

test.describe('Galería de plantillas', () => {
  test.describe.configure({ timeout: 120000 });

  test('instalar una plantilla crea un perfil nuevo y lo muestra', async ({ page, request }) => {
    const before = await profileIds(request);
    const created: string[] = [];
    try {
      await gotoBoard(page);
      await dismissWelcome(page);
      await collapseLeftPanel(page);

      // Ajustes → sección de perfiles → abrir galería.
      await page.locator('[data-cy=bd-open-settings]').click({ timeout: 10000 });
      await expect(page.locator('[data-cy=bd-settings]')).toBeVisible({ timeout: 10000 });
      await page.locator('[data-cy=bd-settings] [data-sec="profiles"]').click({ timeout: 5000 });
      await expect(page.locator('[data-cy=bd-open-gallery]')).toBeVisible({ timeout: 10000 });

      const listPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/gallery') && res.request().method() === 'GET',
        { timeout: 15000 },
      );
      await page.locator('[data-cy=bd-open-gallery]').click();
      await listPromise;
      await expect(page.locator('[data-cy=bd-gallery-dialog]')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('[data-cy=bd-gallery-list]')).toBeVisible({ timeout: 15000 });

      // Instalar la plantilla de trabajo (1 clic → perfil nuevo).
      const installPromise = page.waitForResponse(
        (res) => res.url().includes('/api/v1/gallery/install') && res.request().method() === 'POST',
        { timeout: 60000 },
      );
      await page.locator('[data-cy=bd-gallery-install-work]').click({ timeout: 10000 });
      const installRes = await installPromise;
      expect(installRes.ok()).toBeTruthy();
      const installed = await installRes.json();
      expect(installed.profileId).toBeTruthy();
      expect(installed.profileName).toBeTruthy();
      created.push(installed.profileId);

      // Toast de confirmación y pestaña nueva con ese perfil.
      await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 15000 });
      await expect(
        page.locator('[data-cy=bd-profile-tab]', { hasText: installed.profileName }).first(),
      ).toBeVisible({ timeout: 15000 });
    } finally {
      const after = await profileIds(request).catch(() => new Set<string>());
      for (const id of after) {
        if (!before.has(id) && !created.includes(id)) created.push(id);
      }
      for (const id of created) {
        await request.delete(`${API_BASE}/profiles/${id}`, { failOnStatusCode: false }).catch(() => {});
      }
    }
  });
});
