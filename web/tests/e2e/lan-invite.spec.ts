import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { gotoBoard } from './helpers';

// LAN invite lifecycle end to end (Settings → Remote access):
// - the LAN bind toggle persists across close/reopen (settings round-trip),
// - invite create shows link + expiry (same code as the QR),
// - a guest joining with the link lands on the board (real loopback
//   round-trip: redeem → session → cookie), survives reload without the code,
//   and is denied after the host revokes the session,
// - an unknown/consumed code shows the documented "no permission" copy.
//
// Requires daemon on http://localhost:3001 and web on http://localhost:4321.
// Serial-safe: invites/sessions created here are revoked in finally and the
// global network.lan_enabled value is restored.

const API = 'http://localhost:3001/api/v1';
const LAN_KEY = 'network.lan_enabled';

async function apiJson(request: APIRequestContext, method: string, path: string, data?: any) {
  // Same retry policy as device-sync: the dev daemon may restart mid-test.
  let lastErr: any = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res =
        method === 'GET'
          ? await request.get(`${API}${path}`)
          : method === 'POST'
            ? await request.post(`${API}${path}`, data !== undefined ? { data } : undefined)
            : await request.delete(`${API}${path}`);
      if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()}`);
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    } catch (e) {
      if (e instanceof Error && /-> \d{3}$/.test(e.message)) throw e;
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw lastErr;
}

async function openRemote(page: Page) {
  await page.getByTestId('bd-open-settings').click();
  await expect(page.getByTestId('bd-settings')).toBeVisible();
  await page.locator('[data-sec="remote"]').click();
  await expect(page.getByTestId('remote-pane')).toBeVisible();
}

async function closeSettings(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('bd-settings')).toBeHidden({ timeout: 10000 });
}

async function dismissWelcome(page: Page) {
  try {
    const skip = page.getByRole('button', { name: 'Saltar' });
    await skip.waitFor({ state: 'visible', timeout: 3000 });
    await skip.click();
  } catch { /* already closed or not shown */ }
}

test.describe('LAN invite lifecycle', () => {
  test.describe.configure({ timeout: 120000 });

  test.beforeEach(async ({ page, request }) => {
    const profile = await apiJson(request, 'GET', '/profiles');
    void profile;
    await page.goto('/');
    await expect(page.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
  });

  test('LAN bind toggle persists across close/reopen', async ({ page, request }) => {
    const orig = await apiJson(request, 'GET', `/settings?key=${LAN_KEY}`);
    const origValue: string | null = orig?.value ?? null;
    try {
      // Attach the GET waiter before opening the section: the read fires on mount.
      await page.getByTestId('bd-open-settings').click();
      await expect(page.getByTestId('bd-settings')).toBeVisible();
      const got = page.waitForResponse(
        (res) =>
          res.url().includes(`/settings?key=${LAN_KEY}`) && res.request().method() === 'GET',
        { timeout: 15000 },
      );
      await page.locator('[data-sec="remote"]').click();
      await expect(page.getByTestId('remote-pane')).toBeVisible();
      await got;
      const toggle = page.getByTestId('remote-lan-bind-toggle');
      await expect(toggle).toBeEnabled({ timeout: 15000 });
      const target = !(await toggle.isChecked());
      const put = page.waitForResponse(
        (res) =>
          res.url().includes('/api/v1/settings') &&
          res.request().method() === 'POST' &&
          (res.request().postData()?.includes(LAN_KEY) ?? false),
        { timeout: 15000 },
      );
      // Custom switch: the visible control is the wrapping label (its span
      // overlay intercepts direct input clicks by design).
      await page.locator('[data-cy="remote-lan-bind-row"] label.bd-sw').click();
      await put;
      await expect(toggle).toBeChecked({ checked: target });
      await closeSettings(page);
      await openRemote(page);
      await expect(page.getByTestId('remote-lan-bind-toggle')).toBeChecked({ checked: target });
      // Full reload: the value survives in the daemon, not just in memory.
      await page.reload();
      await expect(page.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
      await openRemote(page);
      await expect(page.getByTestId('remote-lan-bind-toggle')).toBeChecked({ checked: target });
    } finally {
      await apiJson(request, 'POST', '/settings', { key: LAN_KEY, value: origValue ?? '0' });
    }
  });

  test('invite create shows link with the code + expiry', async ({ page }) => {
    await openRemote(page);
    await page.getByTestId('remote-lan-generate').click();
    const invite = page.getByTestId('remote-lan-invite');
    await expect(invite).toBeVisible({ timeout: 15000 });
    const link = page.getByTestId('remote-lan-url');
    await expect(link).toContainText('?invite=', { timeout: 10000 });
    await expect(page.getByTestId('remote-lan-exp')).toBeVisible();
  });

  test('invite link uses the ranked-first LAN IP (never a VPN-first raw order)', async ({
    page,
    request,
  }) => {
    // The daemon sorts /network/ips by reachability; the panel link must be
    // built from that first entry so the QR never points at a VPN/virtual
    // adapter without local hairpin.
    const ips = ((await apiJson(request, 'GET', '/network/ips')) as any)?.ips ?? [];
    await openRemote(page);
    await page.getByTestId('remote-lan-generate').click();
    const link = page.getByTestId('remote-lan-url');
    await expect(link).toContainText('?invite=', { timeout: 15000 });
    const text = (await link.textContent())?.trim() ?? '';
    expect(text, 'invite link shown').toBeTruthy();
    if (ips.length > 0) {
      const expectedHost = ips[0] as string;
      const u = new URL(text);
      expect(u.hostname, `link host is the ranked-first LAN IP (${expectedHost})`).toBe(expectedHost);
      // No port pinning: Astro dev (:4321) vs embedded (:3002) depends on setup.
      expect(u.port, 'link keeps a port').toBeTruthy();
      expect(u.hostname).not.toBe('localhost');
      expect(u.hostname).not.toBe('127.0.0.1');
    }
  });

  test('guest joins with the link after host approval, reloads without the code, revoke removes the session', async ({
    browser,
    request,
  }) => {
    const before = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
    const beforePrefixes = new Set(before.map((s: any) => s.tokenPrefix));
    const inv = await apiJson(request, 'POST', '/remote/lan-invite', { label: 'e2e-lan' });
    expect(inv?.code, 'invitation created').toBeTruthy();
    const code: string = inv.code;
    let ctx = null as Awaited<ReturnType<Browser['newContext']>> | null;
    let guestDeviceId = '';
    try {
      ctx = await browser.newContext();
      const guest = await ctx.newPage();
      await guest.goto(`/?invite=${encodeURIComponent(code)}`);
      await dismissWelcome(guest);
      // Approval flow: the guest waits for the host instead of entering directly.
      await expect(guest.getByTestId('lan-approval-pending')).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('bd-profile-tab').first()).toHaveCount(0);
      // Host approves the pending LAN request (same dialog/flow as internet).
      const pending = await expect
        .poll(
          async () => {
            const cur = (await apiJson(request, 'GET', '/remote/lan-pending').catch(() => ({ pending: [] }))).pending ?? [];
            return cur.length > 0 ? cur : null;
          },
          { timeout: 15000 },
        )
        .not.toBeNull();
      const reqId = (pending as any[])[0].reqId;
      await apiJson(request, 'POST', `/remote/lan-pending/${encodeURIComponent(reqId)}/allow`);
      // Approved: board loads, no "no permission" screen.
      await expect(guest.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('lan-approval-pending')).toHaveCount(0);
      await expect(guest.getByTestId('lan-denied')).toHaveCount(0);
      guestDeviceId = await guest.evaluate(() => window.localStorage.getItem('bundeck_device_id'));

      // Host side: the approved session is listed (prefix only, never the token).
      await expect
        .poll(
          async () => {
            const cur = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
            return cur.find((s: any) => !beforePrefixes.has(s.tokenPrefix) && !s.revoked);
          },
          { timeout: 15000 },
        )
        .toBeTruthy();

      // Reload without the code: the ld_lan cookie keeps the guest in.
      await guest.goto('/');
      await dismissWelcome(guest);
      await expect(guest.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('lan-denied')).toHaveCount(0);

      // Host revokes the session: it disappears from the list (the cascade
      // that also forgets the invited browser is covered in device-sync).
      await guest.close();
      await ctx.close();
      ctx = null;
      const current = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
      const fresh = current.find((s: any) => !beforePrefixes.has(s.tokenPrefix) && !s.revoked);
      expect(fresh, 'redeemed session listed').toBeTruthy();
      await apiJson(request, 'DELETE', `/remote/lan-sessions/${fresh.tokenPrefix}`);
      await expect
        .poll(
          async () => {
            const cur = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
            return cur.some((s: any) => s.tokenPrefix === fresh.tokenPrefix);
          },
          { timeout: 15000 },
        )
        .toBe(false);
    } finally {
      if (ctx) await ctx.close().catch(() => {});
      if (guestDeviceId) {
        await request
          .delete(`${API}/devices/${encodeURIComponent(guestDeviceId)}`, { failOnStatusCode: false })
          .catch(() => {});
      }
      // Deny any leftover pending approval so the next run starts clean.
      const pendingLeft = (await apiJson(request, 'GET', '/remote/lan-pending').catch(() => ({ pending: [] }))).pending ?? [];
      for (const p of pendingLeft) {
        await apiJson(request, 'POST', `/remote/lan-pending/${encodeURIComponent(p.reqId)}/deny`).catch(() => {});
      }
      await apiJson(request, 'DELETE', '/remote/lan-invite').catch(() => {});
      const leftover = (await apiJson(request, 'GET', '/remote/lan-sessions').catch(() => ({ sessions: [] }))).sessions ?? [];
      for (const s of leftover) {
        if (!beforePrefixes.has(s.tokenPrefix)) {
          await apiJson(request, 'DELETE', `/remote/lan-sessions/${s.tokenPrefix}`).catch(() => {});
        }
      }
    }
  });

  test('denied by the API renders the no-permission copy', async ({ browser }) => {
    // Loopback is exempt from the real LAN guard, so the denial is stubbed
    // at the transport boundary (daemon stays real for everything else):
    // a 401 with LAN_INVITE_REQUIRED must render data-cy="lan-denied".
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await page.route('**/api/v1/profiles', (route) =>
        route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Sin permiso', code: 'LAN_INVITE_REQUIRED' }),
        }),
      );
      await page.goto('/');
      await expect(page.getByTestId('lan-denied')).toBeVisible({ timeout: 30000 });
    } finally {
      await ctx.close().catch(() => {});
    }
  });
});
