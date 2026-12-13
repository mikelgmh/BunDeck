import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { getRunnerProfile, gotoBoard, setCurrentPage, collapseLeftPanel } from './helpers';

// UX PR #32: búsqueda por intención (ES/EN) que rescata acciones cruzadas +
// filas de acción plegables (5+ acciones empiezan plegadas).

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

test.describe('Biblioteca de acciones: intención y plegado', () => {
  test.describe.configure({ timeout: 120000 });

  test('la intención en lenguaje natural sugiere acciones cruzadas', async ({ page }) => {
    await gotoBoard(page);
    await dismissWelcome(page);
    // Sin plegar el panel izquierdo: la biblioteca (#bd-q) vive en él.
    await expect(page.locator('#bd-q')).toBeVisible({ timeout: 15000 });

    // "quiero mutear": el nombre no matchea, la intención sí → grupo Sugeridas.
    // (las filas van como hermanas del cabecero: se marcan con data-intent).
    await page.locator('#bd-q').fill('quiero mutear');
    await expect(page.locator('[data-cy=bd-intent-group]')).toBeVisible({ timeout: 10000 });
    const suggested = page.locator('[data-cy=bd-action-item][data-intent="true"]');
    await expect(suggested.first()).toBeVisible({ timeout: 5000 });
    expect(await suggested.count()).toBeGreaterThan(0);
    // La sugerencia cruza plugins (p. ej. discord), no solo texto literal.
    await expect(page.locator('[data-cy=bd-action-item][data-action-type="discord.toggle-mute"]')).toBeVisible({ timeout: 10000 });

    // Intención EN: timer.
    await page.locator('#bd-q').fill('temporizador');
    await expect(page.locator('[data-cy=bd-intent-group]')).toBeVisible({ timeout: 10000 });
    await expect(
      page.locator('[data-cy=bd-action-item][data-action-type="timer.start"]'),
    ).toBeVisible({ timeout: 10000 });

    // Sin intención: el grupo desaparece y la búsqueda literal sigue.
    await page.locator('#bd-q').fill('zxqv-ninguna-coincidencia');
    await expect(page.locator('[data-cy=bd-intent-group]')).toHaveCount(0, { timeout: 10000 });
    await page.locator('#bd-q').fill('');
  });

  test('con 5+ acciones las filas empiezan plegadas y se abren', async ({ page, request }) => {
    const tag = `CL-${Date.now().toString(36)}`;
    const profile = await getRunnerProfile(request);
    const origPage = (await apiJson(request, 'GET', '/settings?key=current.page_id'))?.value ?? '';
    const origProfile = (await apiJson(request, 'GET', '/settings?key=current.profile_id'))?.value ?? '';
    const created = await apiJson(request, 'POST', '/pages', {
      profile_id: profile.id, name: `${tag}-fold`, order_idx: 140, is_folder: 0, data: {},
    });
    const actions = Array.from({ length: 5 }, (_, i) => ({
      type: 'local.toast', parameters: { text: `${tag}-${i}` },
    }));
    const btn = await apiJson(request, 'POST', '/buttons', {
      page_id: created.id, position: 0,
      data: { label: `${tag}-key`, backgroundColor: '#374151', textColor: '#f1f5f9', actions },
    });
    await apiJson(request, 'POST', '/settings', { key: 'current.profile_id', value: profile.id });
    await setCurrentPage(request, created.id);
    try {
      await gotoBoard(page);
      await dismissWelcome(page);
      await collapseLeftPanel(page);
      await page.locator(`.bd-page .bd-chip`, { hasText: `${tag}-fold` }).first().click({ timeout: 15000 });
      await expect(page.locator(`[data-cy=bd-key]`, { hasText: `${tag}-key` }).first()).toBeVisible({ timeout: 15000 });
      await page.locator(`[data-cy=bd-key]`, { hasText: `${tag}-key` }).first().click({ timeout: 15000 });
      await expect(page.locator('[data-cy=bd-action-row]')).toHaveCount(5, { timeout: 10000 });

      // Plegadas de inicio: ningún cuerpo visible.
      for (let i = 0; i < 5; i++) {
        await expect(page.locator('[data-cy=bd-action-row]').nth(i).locator('[data-cy=bd-action-body]')).toBeHidden({ timeout: 5000 });
      }
      // Abrir la primera revela su contenido sin tocar las demás.
      await page.locator('[data-cy=bd-action-row]').first().locator('[data-cy=bd-action-collapse]').click();
      const firstBody = page.locator('[data-cy=bd-action-row]').first().locator('[data-cy=bd-action-body]');
      await expect(firstBody).toBeVisible({ timeout: 5000 });
      await expect(firstBody.locator('input[type="text"]').first()).toHaveValue(`${tag}-0`, { timeout: 5000 });
      for (let i = 1; i < 5; i++) {
        await expect(page.locator('[data-cy=bd-action-row]').nth(i).locator('[data-cy=bd-action-body]')).toBeHidden({ timeout: 5000 });
      }
    } finally {
      await request.delete(`${API}/press-logs?buttonId=${btn.id}`, { failOnStatusCode: false }).catch(() => {});
      await request.delete(`${API}/buttons/${btn.id}`, { failOnStatusCode: false }).catch(() => {});
      await request.delete(`${API}/pages/${created.id}`, { failOnStatusCode: false }).catch(() => {});
      if (origProfile) {
        await request.post(`${API}/settings`, { data: { key: 'current.profile_id', value: origProfile } }).catch(() => {});
      }
      if (origPage) {
        await request.post(`${API}/settings`, { data: { key: 'current.page_id', value: origPage } }).catch(() => {});
      }
    }
  });
});
