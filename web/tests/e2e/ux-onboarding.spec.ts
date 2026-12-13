import { test, expect } from '@playwright/test';
import { gotoBoard } from './helpers';

// UX PR #32: guía de bienvenida con paso final de checklist de incorporación
// (crear perfil, añadir botón, probar desde el móvil, instalar plugin).
// Las marcas son manuales y persisten en localStorage; la guía se abre en el
// paso 0 vía Ajustes (determinista: el auto-show compite con el chunk async
// en dev) y solo Salir o llegar al final la dan por vista.

async function openWelcome(page: any) {
  await gotoBoard(page);
  const dlg = page.locator('[data-cy=bd-welcome]');
  // Si el auto-show la abrió, se usa tal cual (paso 0 con LS fresco).
  try {
    await dlg.waitFor({ state: 'visible', timeout: 5000 });
    return;
  } catch { /* abrir vía UI: siempre arranca en el paso 0 */ }

  await page.locator('[data-cy=bd-open-settings]').click({ timeout: 10000 });
  await expect(page.locator('[data-cy=bd-settings]')).toBeVisible({ timeout: 10000 });
  await page.locator('[data-cy=bd-settings] [data-sec="about"]').click({ timeout: 5000 });
  await page.locator('[data-cy=bd-open-welcome]').click({ timeout: 5000 });
  await expect(dlg).toBeVisible({ timeout: 10000 });
}

async function goToChecklist(page: any) {
  // Si ya estamos en el checklist (auto-show retomó el paso), no navegar.
  const checklist = page.locator('[data-cy=bd-onboarding-checklist]');
  try {
    if (await checklist.isVisible({ timeout: 3000 })) return;
  } catch { /* navegar desde el paso 0 */ }
  // Paso 0 → 1 (importación): Siguiente bloqueado hasta decidir.
  await page.locator('[data-cy=bd-welcome-next]').click({ timeout: 5000 });
  await expect(page.locator('[data-cy=bd-welcome-import-skip]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[data-cy=bd-welcome-next]')).toBeDisabled({ timeout: 5000 });
  await page.locator('[data-cy=bd-welcome-import-skip]').click({ timeout: 5000 });
  await expect(page.locator('[data-cy=bd-welcome-next]')).toBeEnabled({ timeout: 5000 });

  // Avanzar hasta el checklist final (pasos 2, 3, 4 y 5).
  await page.locator('[data-cy=bd-welcome-next]').click();
  await page.locator('[data-cy=bd-welcome-next]').click();
  await page.locator('[data-cy=bd-welcome-next]').click();
  await page.locator('[data-cy=bd-welcome-next]').click();
  await expect(page.locator('[data-cy=bd-onboarding-checklist]')).toBeVisible({ timeout: 10000 });
}

test.describe('Onboarding checklist', () => {
  test.describe.configure({ timeout: 120000 });

  test('la guía termina en checklist y las marcas sobreviven a la recarga', async ({ page }) => {
    await openWelcome(page);
    await goToChecklist(page);

    // Marcar 2 de 4: el progreso lo refleja.
    const checklist = page.locator('[data-cy=bd-onboarding-checklist]');
    await checklist.locator('[data-cy=bd-onboarding-profile]').check({ timeout: 5000 });
    await checklist.locator('[data-cy=bd-onboarding-button]').check({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-onboarding-progress]')).toContainText('2', { timeout: 5000 });

    // Recargar: el paso y las marcas persisten en localStorage.
    await page.reload();
    const stored = await page.evaluate(() => ({
      step: (() => { try { return window.localStorage.getItem('bundeck:welcome-step'); } catch { return null; } })(),
      onboarding: (() => { try { return window.localStorage.getItem('bundeck:onboarding-v1'); } catch { return null; } })(),
    }));
    expect(stored.step).toBe('5');
    expect(JSON.parse(stored.onboarding ?? '{}')).toMatchObject({ profile: true, button: true });

    // Reabrir: las marcas siguen puestas; completar cierra y marca vista.
    await openWelcome(page);
    await goToChecklist(page);
    await expect(page.locator('[data-cy=bd-onboarding-profile]')).toBeChecked({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-onboarding-button]')).toBeChecked({ timeout: 5000 });
    await page.locator('[data-cy=bd-onboarding-mobile]').check({ timeout: 5000 });
    await page.locator('[data-cy=bd-onboarding-plugin]').check({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-onboarding-progress]')).toContainText('4', { timeout: 5000 });
    await page.locator('[data-cy=bd-welcome-next]').click({ timeout: 5000 });
    await expect(page.locator('[data-cy=bd-welcome]')).toBeHidden({ timeout: 10000 });
    const seen = await page.evaluate(() => {
      try { return window.localStorage.getItem('bundeck:welcome-seen'); } catch { return null; }
    });
    expect(seen).toBe('1');
  });
});
