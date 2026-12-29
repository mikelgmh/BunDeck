import { test, expect } from '@playwright/test';
import { gotoBoard, collapseLeftPanel } from './helpers';

// UX PR #32: ajustes unificados — un solo modal con secciones, búsqueda
// search-first (Esc repliega sin cerrar) que salta al ajuste, y ajustes de
// plugin alcanzables sin salir del modal.

async function dismissWelcome(page: any) {
  try {
    await page.evaluate(() => {
      try { window.localStorage.setItem('bundeck:welcome-seen', '1'); } catch { /* noop */ }
      const d = document.querySelector('[data-cy=bd-welcome]') as any;
      try { if (d && d.open) d.close(); } catch { /* noop */ }
    });
  } catch { /* noop */ }
}

async function openSettings(page: any) {
  await gotoBoard(page);
  await dismissWelcome(page);
  await collapseLeftPanel(page);
  await page.locator('[data-cy=bd-open-settings]').click({ timeout: 10000 });
  await expect(page.locator('[data-cy=bd-settings]')).toBeVisible({ timeout: 10000 });
}

test.describe('Ajustes unificados', () => {
  test.describe.configure({ timeout: 120000 });

  test('las secciones conviven en un modal (copias y plugins)', async ({ page }) => {
    await openSettings(page);

    await page.locator('[data-cy=bd-settings] [data-sec="backup"]').click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-backup-history]')).toBeVisible({ timeout: 10000 });

    await page.locator('[data-cy=bd-settings] [data-sec="plugins"]').click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-plugins]')).toBeVisible({ timeout: 10000 });

    // Cerrar con Hecho deja la placa intacta.
    await page.locator('[data-cy=bd-settings] .bd-dfoot button.bd-pri').click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-settings]')).toBeHidden({ timeout: 10000 });
    await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 15000 });
  });

  test('los ajustes de un plugin se abren desde el modal', async ({ page }) => {
    await openSettings(page);
    await page.locator('[data-cy=bd-settings] [data-sec="plugins"]').click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-plugins]')).toBeVisible({ timeout: 10000 });

    // Primer plugin con ajustes (botón generado por plugin real del daemon).
    const settingsBtn = page.locator('[data-cy=bd-plugins] [data-cy^="bd-plugin-settings-"]').first();
    await expect(settingsBtn).toBeVisible({ timeout: 15000 });
    await settingsBtn.click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-plugin-settings]')).toBeVisible({ timeout: 15000 });

    // Esc cierra el diálogo del plugin; el modal de ajustes sigue abierto.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-cy=bd-plugin-settings]')).toBeHidden({ timeout: 10000 });
    await expect(page.locator('[data-cy=bd-settings]')).toBeVisible({ timeout: 5000 });
    await page.keyboard.press('Escape');
  });

  test('buscar salta al ajuste y Esc repliega sin cerrar', async ({ page }) => {
    await openSettings(page);

    // Etiqueta real de la sección (independiente del idioma guardado).
    const backupLabel = (await page.locator('[data-cy=bd-settings] [data-sec="backup"]').innerText()).trim();
    expect(backupLabel.length).toBeGreaterThan(0);

    await page.locator('[data-cy=bd-settings-search-btn]').first().click({ timeout: 5000 });
    const search = page.locator('[data-cy=bd-settings] input[type="search"]');
    await expect(search).toBeVisible({ timeout: 5000 });
    await search.fill(backupLabel);

    const result = page.locator('[data-cy="bd-search-result-backup-sec-backup"]');
    await expect(result).toBeVisible({ timeout: 10000 });

    // Primer Esc: repliega la búsqueda (el modal sigue abierto).
    await search.press('Escape');
    await expect(result).toBeHidden({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-settings]')).toBeVisible({ timeout: 5000 });

    // Repetir y saltar: cae en la sección de copias con su historial.
    await page.locator('[data-cy=bd-settings-search-btn]').first().click({ timeout: 5000 });
    await page.locator('[data-cy=bd-settings] input[type="search"]').fill(backupLabel);
    await expect(page.locator('[data-cy="bd-search-result-backup-sec-backup"]')).toBeVisible({ timeout: 10000 });
    await page.locator('[data-cy="bd-search-result-backup-sec-backup"]').click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-backup-history]')).toBeVisible({ timeout: 10000 });
    await page.keyboard.press('Escape');
  });
});
