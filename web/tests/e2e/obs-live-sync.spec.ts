import { test, expect } from '@playwright/test';

/**
 * obs-live-sync.spec.ts — an OBS stream button follows an EXTERNAL
 * streaming change live (no press, no reload).
 *
 * What it proves: the daemon watcher path (`obs-watcher` →
 * VariableStore → WS `variable.changed`, topic `variables`) reaches the
 * button appearance. The spec injects the variable through the daemon REST
 * API — exactly what the watcher publishes when OBS reports
 * StreamStateChanged — so it runs in CI/dev without a real OBS Studio
 * (safe mode also stubs the press side effect). The button itself is seeded
 * through the API with the exact `obs.stream` toggle action (no palette
 * search involved).
 *
 * What it does NOT prove (local-only, manual): a real OBS Studio toggle
 * flipping the button. Try it with the dev stack up (`./dev.sh dev`,
 * daemon :3001 + web :4321): enable the OBS WebSocket server
 * (Tools → WebSocket Server Settings, port 4455), add an `obs.stream`
 * toggle key, start streaming from the OBS UI — the key flips to live
 * within a second (event-driven, no poll wait).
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

test('obs stream button follows an external streaming change live', async ({ page, request }) => {
  // Seed the key through the API with the exact stream toggle action +
  // the live/offline look pair (deterministic: no palette search involved).
  const seedRes = await request.post(`${API}/buttons`, {
    data: {
      page_id: testPageId,
      position: 0,
      data: {
        label: 'E2E OBS Stream',
        actions: [{ type: 'obs.stream', parameters: { action: 'toggle' } }],
        looks: [
          { cond: 'obsStreaming', t: 'Live' },
          { cond: 'obsStreaming == false', t: 'Offline' },
        ],
      },
    },
  });
  expect(seedRes.status()).toBe(201);

  // Reload so the board picks up the API-seeded key.
  await page.reload();
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  // Open the key inspector on the seeded key.
  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });

  // Appearance tab: the live pair is there.
  await page.locator('[data-cy=bd-tab-appearance]').click();
  const cards = page.locator('.bd-rl');
  await expect(cards).toHaveCount(2, { timeout: 10000 });

  // External change #1: OBS reports not streaming (watcher would publish false).
  await setDaemonVar(request, 'obsStreaming', false, 'bool');
  await expect(cards.nth(1)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(0)).not.toHaveClass(/is-matched/, { timeout: 10000 });

  // External change #2: user starts streaming in the OBS UI → button flips live, no reload.
  await setDaemonVar(request, 'obsStreaming', true, 'bool');
  await expect(cards.nth(0)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(1)).not.toHaveClass(/is-matched/, { timeout: 10000 });
});
