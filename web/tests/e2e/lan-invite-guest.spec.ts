import { test, expect, type APIRequestContext, type Browser } from '@playwright/test';

/**
 * LAN invite guest via real LAN IP (local-only, NOT CI).
 *
 * Regression for: scanning the LAN QR or pasting the invite link rejected
 * legitimate guests as direct access ("No permission ... without an
 * invitation"), even though they arrived via the invite.
 *
 * Root cause: the embedded frontend guard redeemed the single-use invite code
 * to serve the HTML shell, so the follow-up guest redeem
 * (POST /api/v1/remote/lan-redeem with the same code) failed as already used
 * and the guest had no session token for API/WS. The fix makes UI/document
 * requests validate the code without consuming it (peek); only the explicit
 * redeem consumes it.
 *
 * Why local-only: Playwright on localhost:4321 is loopback-exempt from the
 * LAN guard, so the loopback guest flow in lan-invite.spec.ts passes even
 * with the bug. This spec connects via the ranked-first LAN IP
 * (http://<lan-ip>:4321), which goes through the real guard. It requires:
 * - dev stack up with LAN bind (`./dev.sh dev` or BUNDECK_BIND_LAN=1 +
 *   daemon restart), so :4321 and :3001 are reachable on the LAN IP;
 * - a non-loopback IPv4 on this machine.
 * It skips (not fails) when the LAN URL is unreachable, so CI stays green.
 * CI safety net for this regression is the unit layer:
 * daemon/src/test/lan-invites.test.ts (UI peek + redeem round-trip) and
 * web/src/test/LanInvite.test.ts (QR/link code vs session token).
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

function rankLanIp(ip: string): number {
  const clean = String(ip ?? '').trim();
  if (clean.startsWith('192.168.')) return 0;
  if (clean.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(clean)) return 2;
  return 3;
}

async function lanBaseUrl(request: APIRequestContext): Promise<string | null> {
  try {
    const res = await request.get(`${API}/network/ips`);
    if (!res.ok()) return null;
    const ips: string[] = ((await res.json()) as any)?.ips ?? [];
    const ranked = [...ips].sort((a, b) => rankLanIp(a) - rankLanIp(b));
    const host = ranked[0];
    if (!host) return null;
    // Probe the dev frontend on the LAN IP before opening a guest context.
    const probe = await request.get(`http://${host}:4321/config`, { timeout: 5000 }).catch(() => null);
    if (!probe || !probe.ok()) return null;
    return `http://${host}:4321`;
  } catch {
    return null;
  }
}

async function dismissWelcome(page: any) {
  try {
    const skip = page.getByRole('button', { name: 'Saltar' });
    await skip.waitFor({ state: 'visible', timeout: 3000 });
    await skip.click();
  } catch {
    /* already closed or not shown */
  }
}

test.describe('LAN invite guest via LAN IP (local-only)', () => {
  test.describe.configure({ timeout: 120000 });

  test('QR/link guest via LAN IP waits for approval, then gets control (no lan-denied)', async ({ browser, request }) => {
    const base = await lanBaseUrl(request);
    test.skip(!base, 'local-only: LAN frontend unreachable (needs ./dev.sh dev with BUNDECK_BIND_LAN=1)');
    if (!base) return;

    const before = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
    const beforePrefixes = new Set(before.map((s: any) => s.tokenPrefix));
    const inv = await apiJson(request, 'POST', '/remote/lan-invite', { label: 'e2e-lan-guest' });
    expect(inv?.code, 'invitation created').toBeTruthy();
    const code: string = inv.code;

    let ctx = null as Awaited<ReturnType<Browser['newContext']>> | null;
    let guestDeviceId = '';
    try {
      ctx = await browser.newContext();
      const guest = await ctx.newPage();
      // Same URL the QR encodes and the copy button shares: same base plus
      // the single-use ?invite= code (kiosk lands the phone in use mode).
      await guest.goto(`${base}/?invite=${encodeURIComponent(code)}&kiosk=1`);
      await dismissWelcome(guest);
      // Approval flow: the guest waits for the host instead of entering directly.
      await expect(guest.getByTestId('lan-approval-pending')).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('lan-denied')).toHaveCount(0);
      // Host approves the pending LAN request.
      const pending = await expect
        .poll(
          async () => {
            const cur = (await apiJson(request, 'GET', '/remote/lan-pending').catch(() => ({ pending: [] }))).pending ?? [];
            return cur.length > 0 ? cur : null;
          },
          { timeout: 15000 },
        )
        .not.toBeNull();
      await apiJson(request, 'POST', `/remote/lan-pending/${encodeURIComponent((pending as any[])[0].reqId)}/allow`);
      // Approved: board loads, no "no permission" screen.
      await expect(guest.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('lan-denied')).toHaveCount(0);
      guestDeviceId = await guest.evaluate(() => window.localStorage.getItem('bundeck_device_id'));

      // The approved session is listed host-side (prefix only, never the token).
      await expect
        .poll(
          async () => {
            const cur = (await apiJson(request, 'GET', '/remote/lan-sessions')).sessions ?? [];
            return cur.find((s: any) => !beforePrefixes.has(s.tokenPrefix) && !s.revoked);
          },
          { timeout: 15000 },
        )
        .toBeTruthy();

      // Reload without the code: the stored session keeps the guest in.
      await guest.goto(`${base}/`);
      await dismissWelcome(guest);
      await expect(guest.getByTestId('bd-profile-tab').first()).toBeVisible({ timeout: 30000 });
      await expect(guest.getByTestId('lan-denied')).toHaveCount(0);

      await guest.close();
      await ctx.close();
      ctx = null;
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
