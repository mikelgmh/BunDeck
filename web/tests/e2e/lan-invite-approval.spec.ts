import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';

/**
 * LAN invite host approval (regression for direct entry without a modal).
 *
 * A QR/link attempt must surface a PENDING approval on the host (same
 * dialog/flow as internet connections) and deny must block control:
 * - guest opens the invite link -> guest waits (lan-approval-pending),
 *   host sees the pending LAN item + the approval dialog,
 * - host denies -> guest sees lan-approval-denied and never gets the board,
 * - host approves a new attempt -> guest gets the board (no lan-denied).
 *
 * Requires daemon on http://localhost:3001 and web on http://localhost:4321.
 * Serial-safe: invites/sessions/pending created here are denied/revoked in
 * finally. Local-only like the rest of the LAN suite (see COVERAGE-PLAN §6):
 * loopback is exempt from the LAN guard, so the guest context exercises the
 * approval polling + host dialog rather than the raw LAN socket path. The CI
 * safety net is the daemon unit layer (lan-invites.test.ts).
 */

const API = 'http://localhost:3001/api/v1';

async function apiJson(request: APIRequestContext, method: string, path: string, data?: any) {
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

async function dismissWelcome(page: Page) {
  try {
    const skip = page.getByRole('button', { name: 'Saltar' });
    await skip.waitFor({ state: 'visible', timeout: 3000 });
    await skip.click();
  } catch { /* already closed or not shown */ }
}

test.describe('LAN invite host approval', () => {
  test.describe.configure({ timeout: 120000 });

  test.beforeEach(async ({ page, request }) => {
    const profile = await apiJson(request, 'GET', '/profiles');
    void profile;
    await page.goto('/');
    await expect(page.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
  });

  test('QR/link attempt shows host approval; deny blocks, approve grants', async ({
    browser,
    page,
    request,
  }) => {
    const before = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
    const beforePrefixes = new Set(before.map((s: any) => s.tokenPrefix));
    const inv = await apiJson(request, 'POST', '/remote/lan-invite', { label: 'e2e-approval' });
    expect(inv?.code, 'invitation created').toBeTruthy();
    const code: string = inv.code;

    await openRemote(page);

    let ctx = null as Awaited<ReturnType<Browser['newContext']>> | null;
    let guestDeviceId = '';
    try {
      ctx = await browser.newContext();
      const guest = await ctx.newPage();
      await guest.goto(`/?invite=${encodeURIComponent(code)}`);
      await dismissWelcome(guest);

      // Guest waits for the host (no direct entry).
      await expect(guest.getByTestId('lan-approval-pending')).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('bd-profile-tab').first()).toHaveCount(0);

      // Host sees the pending LAN request in the panel list...
      await expect(page.getByTestId('remote-lan-pending-list')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('remote-lan-pending-item').first()).toBeVisible({ timeout: 15000 });

      // ...and the SAME approval dialog used for internet connections.
      await expect(page.getByTestId('remote-ui-approval-dialog')).toBeVisible({ timeout: 15000 });

      // Deny blocks control: guest sees the denied screen, never the board.
      await page.getByTestId('remote-ui-approval-deny').click();
      await expect(guest.getByTestId('lan-approval-denied')).toBeVisible({ timeout: 15000 });
      await expect(guest.getByTestId('bd-profile-tab').first()).toHaveCount(0);

      // Second attempt with the same invite (deny does not burn it): host approves.
      await guest.goto(`/?invite=${encodeURIComponent(code)}`);
      await dismissWelcome(guest);
      await expect(guest.getByTestId('lan-approval-pending')).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId('remote-ui-approval-dialog')).toBeVisible({ timeout: 15000 });
      await page.getByTestId('remote-ui-approval-allow').click();

      // Approved: guest gets the board, no denied screens.
      await expect(guest.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('lan-denied')).toHaveCount(0);
      await expect(guest.getByTestId('lan-approval-denied')).toHaveCount(0);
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
    } finally {
      if (ctx) await ctx.close().catch(() => {});
      if (guestDeviceId) {
        await request
          .delete(`${API}/devices/${encodeURIComponent(guestDeviceId)}`, { failOnStatusCode: false })
          .catch(() => {});
      }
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
});
