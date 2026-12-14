import { test, expect } from '@playwright/test';

/**
 * audio-live-sync.spec.ts — a multimedia mute button follows an EXTERNAL
 * mute change live (no press, no reload).
 *
 * What it proves: the daemon watcher path (`audio-state-watcher` →
 * VariableStore → WS `variable.changed`, topic `variables`) reaches the
 * button appearance. The spec injects the variable through the daemon REST
 * API — exactly what the watcher publishes when the OS reports
 * muted/unmuted — so it runs in CI/dev without touching the real sound card
 * (safe mode also stubs the press side effect).
 *
 * What it does NOT prove (local-only, manual): a real OS mute
 * (tray slider / keyboard key) flipping the button. Try it with the dev
 * stack up (`./dev.sh dev`, daemon :3001 + web :4321): add a
 * `multimedia.multimedia` mute key, mute the PC, the key flips to muted
 * within ~3 s (ACTIVE_POLL_MS). See the watcher header for intervals.
 */

const API = process.env.BUNDECK_E2E_API ?? 'http://localhost:3001/api/v1';

let testPageId = '';
let restorePageId = '';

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

async function setDaemonVar(request: any, name: string, value: unknown, type: string) {
  const put = await request.put(`${API}/variables/${encodeURIComponent(name)}`, {
    data: { value },
    failOnStatusCode: false,
  });
  if (put.status() === 404) {
    const post = await request.post(`${API}/variables`, { data: { name, type, value } });
    expect(post.status()).toBe(201);
  } else {
    expect(put.ok()).toBeTruthy();
  }
}

test.beforeEach(async ({ page, request }) => {
  testPageId = '';
  await page.goto('/');
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  const cur = await request.get(`${API}/settings?key=current.page_id`);
  if (cur.ok()) restorePageId = (await cur.json()).value ?? '';

  const createPagePromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/pages') && res.request().method() === 'POST',
  );
  await page.locator('[data-cy=bd-page-add]').click();
  const createPageRes = await createPagePromise;
  expect(createPageRes.status()).toBe(201);
  testPageId = (await createPageRes.json()).id;
  await page.waitForTimeout(1500);
});

test.afterEach(async ({ request }) => {
  if (testPageId) await request.delete(`${API}/pages/${testPageId}`, { failOnStatusCode: false });
  if (restorePageId) {
    await request.post(`${API}/settings`, { data: { key: 'current.page_id', value: restorePageId } });
  }
});

test('multimedia mute button follows an external mute change live', async ({ page, request }) => {
  // Empty key + multimedia mute via the palette (same flow as live-looks).
  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
  await page.getByRole('button', { name: /Add action|Add|action/i }).first().click().catch(async () => {
    await page.getByRole('button', { name: /Añadir acción/ }).first().click();
  });
  // Palette search: type mute and pick the multimedia mute entry.
  const search = page.locator('#bd-cq');
  if (await search.count()) {
    await search.fill('mute');
    const item = page.locator('[data-cy=bd-palette-item]', { hasText: /Mute|Silenciar|mute/i }).first();
    await expect(item).toBeVisible({ timeout: 10000 });
    const putPromise = page.waitForResponse(
      (res: any) =>
        res.url().includes('/api/v1/buttons/') &&
        res.request().method() === 'PUT' &&
        (res.request().postData()?.includes('multimediaMuted') ?? false),
      { timeout: 15000 },
    );
    await item.click();
    await putPromise;
  } else {
    // Fallback: seed the button directly via API (same resulting state).
    const buttons = await (await request.get(`${API}/buttons?pageId=${testPageId}`)).json();
    const btn = (buttons as any[])[0];
    expect(btn, 'empty key exists').toBeTruthy();
    await request.put(`${API}/buttons/${btn.id}`, {
      data: {
        data: {
          ...btn.data,
          actions: [{ type: 'multimedia.multimedia', parameters: { action: 'mute' } }],
          looks: [
            { cond: 'multimediaMuted', t: 'Muted' },
            { cond: 'multimediaMuted == falso', t: 'Sound' },
          ],
        },
      },
    });
  }

  // Appearance tab: the muted pair is there.
  await page.locator('[data-cy=bd-tab-appearance]').click();
  const cards = page.locator('.bd-rl');
  await expect(cards).toHaveCount(2, { timeout: 10000 });

  // External change #1: OS reports unmuted (watcher would publish false).
  await setDaemonVar(request, 'multimediaMuted', false, 'bool');
  await expect(cards.nth(1)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(0)).not.toHaveClass(/is-matched/, { timeout: 10000 });

  // External change #2: user mutes on the PC → button flips live, no reload.
  await setDaemonVar(request, 'multimediaMuted', true, 'bool');
  await expect(cards.nth(0)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(1)).not.toHaveClass(/is-matched/, { timeout: 10000 });
});
