import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  getRunnerProfile, getPages, gotoBoard, deletePage, collapseLeftPanel,
} from './helpers';

/**
 * conditional-bg.spec.ts — el chip Fondo del editor de apariencia
 * condicional abre su picker aunque la tecla no tenga color de fondo base.
 *
 * Regresión: toggleLookOv ponía bg: 0 ( = off) cuando backgroundColor venía
 * vacío, así que el clic no mostraba nada. El fix defaultea a paleta (1).
 */

const API = 'http://localhost:3001/api/v1';
const KEY_LABEL = 'BgReg';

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

  // Página nueva por UI (queda auto-seleccionada, como en preset-conditions).
  const createPagePromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/pages') && res.request().method() === 'POST',
  );
  await page.locator('[data-cy=bd-page-add]').click();
  const createPageRes = await createPagePromise;
  expect(createPageRes.status()).toBe(201);
  testPageId = (await createPageRes.json()).id;
  await page.waitForTimeout(1500);

  // Tecla SIN backgroundColor base + un look sin override de fondo (vía API,
  // el WS la pinta en la página actual sin recargar).
  await apiJson(request, 'POST', '/buttons', {
    page_id: testPageId,
    position: 0,
    data: {
      label: KEY_LABEL,
      actions: [],
      textColor: '#e8e9eb',
      looks: [{ cond: '1 == 1', t: 'Uno', i: '', c: null, bg: 0, fs: null, sh: null }],
    },
  });
  // La tecla muestra el título del look activo ('Uno'), no la etiqueta base:
  // seleccionar por slot como en preset-conditions.
  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click({ timeout: 15000 });
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 10000 });
  await page.locator('[data-cy=bd-tab-appearance]').click();
  await expect(page.locator('[data-cy=bd-add-look]')).toBeVisible({ timeout: 10000 });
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

test('el chip Fondo abre el picker sin color base y aplica el color', async ({ page, request }) => {
  const chip = page.locator('[data-cy=bd-ovchip-bg-0]');
  await expect(chip).toBeVisible({ timeout: 10000 });
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-cy=bd-look-custom-bg-0]')).toHaveCount(0);

  const putPromise = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('"bg"') ?? false),
    { timeout: 15000 },
  );
  await chip.click();
  await putPromise;

  const trigger = page.locator('[data-cy=bd-look-custom-bg-0]');
  await expect(trigger).toBeVisible({ timeout: 10000 });
  await expect(chip).toHaveAttribute('aria-pressed', 'true');

  // The custom trigger now opens the shared picker popover (not a native
  // input): type the hex there.
  await trigger.click();
  await expect(page.locator('[data-cy=bd-look-bg-0-popover]')).toBeVisible({ timeout: 10000 });
  const putColor = page.waitForResponse(
    (res: any) =>
      res.url().includes('/api/v1/buttons/') &&
      res.request().method() === 'PUT' &&
      (res.request().postData()?.includes('#abcdef') ?? false),
    { timeout: 15000 },
  );
  await page.locator('[data-cy=bd-look-bg-0-hex]').fill('#abcdef');
  await putColor;

  const rows = await (await request.get(`${API}/buttons?pageId=${testPageId}`)).json();
  const looks = (rows as any[]).find((b: any) => b.position === 0)?.data?.looks ?? [];
  expect(looks[0]).toMatchObject({ bg: '#abcdef' });
});

test('la primera muestra de fondo no cierra el picker', async ({ page }) => {
  const chip = page.locator('[data-cy=bd-ovchip-bg-0]');
  await chip.click();
  const picker = page.locator('[data-cy=bd-look-custom-bg-0]');
  await expect(picker).toBeVisible({ timeout: 10000 });
  const swatches = page.locator('.bd-rl .bd-cols[role="group"] button.bd-cs');
  await expect(swatches.first()).toBeVisible({ timeout: 5000 });
  await swatches.first().click();
  await expect(picker).toBeVisible({ timeout: 5000 });
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
});
