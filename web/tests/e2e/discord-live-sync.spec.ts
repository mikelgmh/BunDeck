import { test, expect } from '@playwright/test';

/**
 * discord-live-sync.spec.ts — a Discord mute button follows an EXTERNAL
 * mute change live (no press, no reload).
 *
 * What it proves: the daemon watcher path (`discord-voice-watcher` →
 * VariableStore → WS `variable.changed`, topic `variables`) reaches the
 * button appearance. The spec injects the variable through the daemon REST
 * API — exactly what the watcher publishes when Discord pushes
 * VOICE_SETTINGS_UPDATE — so it runs in CI/dev without a Discord client,
 * token, or RPC socket (safe mode also stubs the press side effect). The
 * button itself is seeded through the API with the exact
 * `discord.toggle-mute` action (no palette search involved).
 *
 * What it does NOT prove (local-only, manual): a real mute inside the
 * Discord app flipping the button. Try it with the dev stack up
 * (`./dev.sh dev`, daemon :3001 + web :4321): authorize Discord
 * (`discord.connect`), add a `discord.toggle-mute` key, mute in the Discord
 * app — the key flips to muted as soon as the VOICE_SETTINGS_UPDATE push
 * arrives (no poll interval; the supervisor re-checks every 15 s only when
 * disconnected). See the watcher header for the full matrix.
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

test('discord mute button follows an external Discord mute live', async ({ page, request }) => {
  // Seed the key through the API with the exact toggle-mute action + muted pair
  // (deterministic: no palette search involved).
  const seedRes = await request.post(`${API}/buttons`, {
    data: {
      page_id: testPageId,
      position: 0,
      data: {
        label: 'E2E Discord Mute',
        actions: [{ type: 'discord.toggle-mute', parameters: {} }],
        looks: [
          { cond: 'discordMuted', t: 'Muted' },
          { cond: 'discordMuted == falso', t: 'Live' },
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

  // Appearance tab: the muted pair is there.
  await page.locator('[data-cy=bd-tab-appearance]').click();
  const cards = page.locator('.bd-rl');
  await expect(cards).toHaveCount(2, { timeout: 10000 });

  // External change #1: Discord reports unmuted (watcher would publish false).
  await setDaemonVar(request, 'discordMuted', false, 'bool');
  await expect(cards.nth(1)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(0)).not.toHaveClass(/is-matched/, { timeout: 10000 });

  // External change #2: user mutes in the Discord app → button flips live, no reload.
  await setDaemonVar(request, 'discordMuted', true, 'bool');
  await expect(cards.nth(0)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(1)).not.toHaveClass(/is-matched/, { timeout: 10000 });
});
