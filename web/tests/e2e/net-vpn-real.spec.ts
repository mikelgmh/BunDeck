import { test, expect } from '@playwright/test';

/**
 * net-vpn-real.spec.ts — Real VPN discovery + conditional status (no credentials).
 *
 * What it proves (safe, no real VPN touched):
 * - The daemon exposes `net.vpn-list` alongside `net.vpn` (discovery action).
 * - A NordVPN toggle key (`net.vpn` name "NordVPN") follows an EXTERNAL
 *   `netVpnOn` change live (the same variable the daemon + watcher publish
 *   from rasdial/Get-VpnConnection/netbird/NordLynx reads, so the key shows
 *   connected/disconnected via conditional appearance).
 * - A NetBird toggle key follows its per-VPN variable (`netvpn_netbird`)
 *   live (each button follows its own VPN, HA per-entity style).
 *
 * What it does NOT prove (local-only, manual): real `nordvpn -c` / `netbird up`
 * against credentials, or a real adapter flip. Try it with the dev stack up
 * (`./dev.sh dev`, daemon :3001 + web :4321):
 *  1. Add a `net.vpn` key with name "NordVPN" (+ the VPN on/off appearance pair).
 *  2. Add a `net.vpn` key with name "NetBird" (+ its pair).
 *  3. Run `net.vpn-list` (e.g. via a key or the API) on Windows: expect
 *     `rasdial: no connections` note, `NetBird` connected true, `NordVPN`
 *     connected from NordLynx Up, adapters NordLynx/wt0 listed.
 * See the `net.vpn` instructions for the CLI contract.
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

test('daemon exposes net.vpn-list discovery action', async ({ request }) => {
  const res = await request.get(`${API}/plugins/actions`);
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  const text = JSON.stringify(body);
  expect(text).toContain('net.vpn');
  expect(text).toContain('vpn-list');
});

test('NordVPN toggle key follows netVpnOn live (conditional appearance)', async ({ page, request }) => {
  const seedRes = await request.post(`${API}/buttons`, {
    data: {
      page_id: testPageId,
      position: 0,
      data: {
        label: 'E2E NordVPN',
        actions: [{ type: 'net.vpn', parameters: { name: 'NordVPN', state: 'toggle' } }],
        looks: [
          { cond: 'netVpnOn', t: 'VPN on' },
          { cond: 'netVpnOn == falso', t: 'VPN off' },
        ],
      },
    },
  });
  expect(seedRes.status()).toBe(201);

  await page.reload();
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  await page.locator('[data-swapy-slot="slot-0"] [data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });

  await page.locator('[data-cy=bd-tab-appearance]').click();
  const cards = page.locator('.bd-rl');
  await expect(cards).toHaveCount(2, { timeout: 10000 });

  await setDaemonVar(request, 'netVpnOn', true, 'bool');
  await expect(cards.nth(0)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(1)).not.toHaveClass(/is-matched/, { timeout: 10000 });

  await setDaemonVar(request, 'netVpnOn', false, 'bool');
  await expect(cards.nth(1)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(0)).not.toHaveClass(/is-matched/, { timeout: 10000 });
});

test('NetBird toggle key follows its per-VPN variable live', async ({ page, request }) => {
  const seedRes = await request.post(`${API}/buttons`, {
    data: {
      page_id: testPageId,
      position: 1,
      data: {
        label: 'E2E NetBird',
        actions: [{ type: 'net.vpn', parameters: { name: 'NetBird', state: 'toggle' } }],
        looks: [
          { cond: 'netvpn_netbird', t: 'NetBird on' },
          { cond: 'netvpn_netbird == falso', t: 'NetBird off' },
        ],
      },
    },
  });
  expect(seedRes.status()).toBe(201);

  await page.reload();
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });

  await page.locator('[data-swapy-slot="slot-1"] [data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });

  await page.locator('[data-cy=bd-tab-appearance]').click();
  const cards = page.locator('.bd-rl');
  await expect(cards).toHaveCount(2, { timeout: 10000 });

  await setDaemonVar(request, 'netvpn_netbird', true, 'bool');
  await expect(cards.nth(0)).toHaveClass(/is-matched/, { timeout: 10000 });

  await setDaemonVar(request, 'netvpn_netbird', false, 'bool');
  await expect(cards.nth(1)).toHaveClass(/is-matched/, { timeout: 10000 });
});
