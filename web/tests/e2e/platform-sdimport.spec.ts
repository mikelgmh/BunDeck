import { test, expect, type APIRequestContext } from '@playwright/test';
import { gotoBoard, collapseLeftPanel, API_BASE } from './helpers';

// Plataforma PR #31: soltar un .streamDeckProfile sobre la app lo importa.
// El velo (bd-sd-drop-overlay) aparece al arrastrar; un fichero inválido
// avisa con toast sin crear nada; un .txt se ignora en silencio.
// (El .streamDeckProfile válido ya lo cubre el diálogo de bienvenida.)

async function dismissWelcome(page: any) {
  try {
    await page.evaluate(() => {
      try { window.localStorage.setItem('bundeck:welcome-seen', '1'); } catch { /* noop */ }
      const d = document.querySelector('[data-cy=bd-welcome]') as any;
      try { if (d && d.open) d.close(); } catch { /* noop */ }
    });
  } catch { /* noop */ }
}

async function profileCount(request: APIRequestContext): Promise<number> {
  const res = await request.get(`${API_BASE}/profiles`);
  if (!res.ok()) throw new Error(`GET /profiles -> ${res.status()}`);
  return ((await res.json()) as any[]).length;
}

/** Arrastra (sin soltar) un fichero sobre la ventana. */
async function dragEnter(page: any, name: string, content: string) {
  await page.evaluate(({ name, content }: { name: string; content: string }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([content], name));
    window.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { name, content });
}

/** Suelta un fichero sobre la ventana. */
async function dropFile(page: any, name: string, content: string) {
  await page.evaluate(({ name, content }: { name: string; content: string }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([content], name));
    window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { name, content });
}

test.describe('Arrastrar perfil de Stream Deck', () => {
  test.describe.configure({ timeout: 120000 });

  test('el velo aparece al arrastrar y un zip roto avisa sin crear nada', async ({ page, request }) => {
    await gotoBoard(page);
    await dismissWelcome(page);
    await collapseLeftPanel(page);
    const before = await profileCount(request);

    await dragEnter(page, 'perfil.streamDeckProfile', 'no-es-un-zip');
    await expect(page.locator('[data-cy=bd-sd-drop-overlay]')).toBeVisible({ timeout: 10000 });

    await dropFile(page, 'perfil.streamDeckProfile', 'no-es-un-zip');
    // El daemon rechaza el zip (400) y la app avisa con toast.
    await expect(page.locator('.bd-toast').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-cy=bd-sd-drop-overlay]')).toBeHidden({ timeout: 10000 });
    expect(await profileCount(request)).toBe(before);
  });

  test('un fichero que no es perfil se ignora en silencio', async ({ page, request }) => {
    await gotoBoard(page);
    await dismissWelcome(page);
    await collapseLeftPanel(page);
    const before = await profileCount(request);

    await dropFile(page, 'notas.txt', 'hola');
    await page.waitForTimeout(2000);
    await expect(page.locator('[data-cy=bd-sd-drop-overlay]')).toBeHidden({ timeout: 10000 });
    await expect(page.locator('.bd-toast')).toHaveCount(0);
    expect(await profileCount(request)).toBe(before);
  });
});
