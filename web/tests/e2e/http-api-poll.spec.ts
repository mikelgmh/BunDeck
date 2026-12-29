import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';

/**
 * http-api-poll.spec.ts — a generic JSON API poll feeds a LIVE key.
 *
 * What it proves: mock HTTP server -> `http.api-poll` poll -> global
 * variable set -> button title (`{{var}}`) and looks[] update live, with no
 * press and no reload.
 *
 * The mock serves a LevelCast-style payload
 * (`data[0].readings[0].glucose`). The key is seeded through the API with
 * the exact `http.api-poll` action (no palette search involved), then one
 * poll is triggered through `POST /actions/execute` — the same call the
 * frontend dynamic poller makes every `intervalMs`.
 *
 * Safe mode: the e2e harness gates network actions (`e2e.safe_mode=1`, see
 * daemon/src/e2e-safe.ts), so the spec lifts the gate around the polls only
 * (the target is the local mock server) and restores it afterwards.
 *
 * Page pinning: the daemon assigns every device without a screen to the
 * first root page on boot, which would hide the seeded key after the
 * reload. The spec explicitly assigns the test page to the test browser
 * (the same thing the UI does when you create a page for a screen), so the
 * board deterministically shows the key under test.
 */

const API = process.env.BUNDECK_E2E_API ?? 'http://localhost:3001/api/v1';
const VAR = 'e2eGlucose';

let testPageId = '';
let restorePageId = '';
let mock: Server | null = null;
let mockPort = 0;
let mockGlucose = 123;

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

/** Runner profile id (created by global-setup). */
async function runnerProfileId(request: any): Promise<string> {
  const profs = await (await request.get(`${API}/profiles`)).json();
  const runner = (Array.isArray(profs) ? profs : []).find((p: any) => p?.name === 'E2E Runner');
  if (!runner?.id) throw new Error('E2E Runner profile not found');
  return runner.id;
}

/** Wait until the page's live store contains a variable (daemon -> WS -> page). */
async function waitForLiveVar(page: any, name: string, timeoutMs = 20000) {
  await expect
    .poll(
      async () => {
        try {
          return await page.evaluate(
            (n: string) => ((localStorage.getItem('bundeck:vars') ?? '').includes(`"${n}"`) ? 'yes' : 'no'),
            name,
          );
        } catch {
          return 'no';
        }
      },
      { timeout: timeoutMs },
    )
    .toBe('yes');
}

test.beforeAll(async () => {
  mock = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ readings: [{ glucose: mockGlucose }] }] }));
  });
  await new Promise<void>((resolve) => mock!.listen(0, '127.0.0.1', resolve));
  mockPort = (mock.address() as any)?.port ?? 0;
  expect(mockPort).toBeGreaterThan(0);
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => mock?.close(() => resolve()));
  mock = null;
});

test.beforeEach(async ({ page, request, context }) => {
  testPageId = '';
  // Parallel-stack support (see playwright.config.ts): the UI discovers the
  // daemon through a hardcoded :3001/config fetch. When the suite runs
  // against an isolated daemon (BUNDECK_E2E_API on another port), answer
  // that fetch with the daemon-under-test's own /config so API+WS point at
  // it. Against the default :3001 daemon this proxies identically.
  const daemonOrigin = API.replace(/\/api\/v1\/?$/, '');
  let daemonWsPort = 3003;
  try {
    const cfg = await request.get(`${daemonOrigin}/config`);
    if (cfg.ok()) {
      const body = await cfg.json();
      if (Number.isFinite(Number(body?.wsPort))) daemonWsPort = Number(body.wsPort);
    }
  } catch { /* fall back to the default WS port */ }
  // The app opens its live socket at boot with the default ports, before
  // the async /config discovery resolves. Redirect that first socket to the
  // daemon-under-test so live updates are deterministic. Identity when the
  // suite runs against the default ports.
  await context.addInitScript((wsPort: number) => {
    const Orig = window.WebSocket;
    const Patched = function (url: string | URL, protocols?: string | string[]) {
      const u = String(url).replace(/:3003(\/|$)/, `:${wsPort}$1`);
      return new Orig(u, protocols as any);
    } as unknown as typeof WebSocket;
    Patched.prototype = Orig.prototype;
    window.WebSocket = Patched;
  }, daemonWsPort);
  await page.route(/:\/\/[^/]*:3001\/config$/, async (route) => {
    try {
      const res = await request.get(`${daemonOrigin}/config`);
      await route.fulfill({
        status: res.status(),
        headers: { 'Content-Type': 'application/json' },
        body: await res.text(),
      });
    } catch {
      await route.continue();
    }
  });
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
  try {
    await request.post(`${API}/settings`, { data: { key: 'e2e.safe_mode', value: '1' } });
  } catch { /* best-effort */ }
  try {
    await request.delete(`${API}/variables/${VAR}`, { failOnStatusCode: false });
  } catch { /* best-effort */ }
  if (testPageId) await request.delete(`${API}/pages/${testPageId}`, { failOnStatusCode: false });
  if (restorePageId) {
    await request.post(`${API}/settings`, { data: { key: 'current.page_id', value: restorePageId } });
  }
});

test('api poll sets the variable and the key title/looks follow live', async ({ page, request }) => {
  const mockUrl = `http://127.0.0.1:${mockPort}/levelcast`;

  // Seed the key through the API with the exact poll action + looks pair.
  const seedRes = await request.post(`${API}/buttons`, {
    data: {
      page_id: testPageId,
      position: 0,
      data: {
        label: `Glucose {{${VAR}}}`,
        actions: [{
          type: 'http.api-poll',
          parameters: {
            url: mockUrl,
            intervalMs: 5000,
            mappings: [{ path: 'data[0].readings[0].glucose', varName: VAR, type: 'numeric' }],
          },
        }],
        looks: [
          { cond: `${VAR} > 150`, t: `HIGH {{${VAR}}}` },
          { cond: `${VAR} <= 150`, t: `ok {{${VAR}}}` },
        ],
      },
    },
  });
  expect(seedRes.status()).toBe(201);

  // Pin the test page to this browser: per-device assignment wins over the
  // global page at boot (the daemon auto-assigns screen-less devices to the
  // first root page, which would hide the key after the reload below).
  const deviceId: string | null = await page
    .evaluate(() => {
      try { return localStorage.getItem('bundeck_device_id'); } catch { return null; }
    })
    .catch(() => null);
  if (deviceId) {
    const profileId = await runnerProfileId(request);
    const putRes = await request.put(`${API}/profiles/${profileId}/assignments`, {
      data: { assignments: { [deviceId]: testPageId } },
    });
    expect(putRes.ok()).toBeTruthy();
  }

  // Reload so the board picks up the API-seeded key.
  await page.reload();
  await dismissWelcome(page);
  await expect(page.locator('[data-cy=bd-profile-tab]').first()).toBeVisible({ timeout: 30000 });
  // The seeded key must be on screen (empty "+" slots also carry
  // data-cy=bd-key, so require a non-empty key).
  const key = page.locator('[data-swapy-slot="slot-0"]');
  await expect(key.locator('[data-cy=bd-key]:not(.bd-empty)')).toBeVisible({ timeout: 15000 });

  // Lift the e2e network gate for the polls (local mock server only).
  await request.post(`${API}/settings`, { data: { key: 'e2e.safe_mode', value: '0' } });

  const poll = (extra: Record<string, unknown> = {}) =>
    request.post(`${API}/actions/execute`, {
      data: {
        action: {
          type: 'http.api-poll',
          parameters: {
            url: mockUrl,
            intervalMs: 5000,
            mappings: [{ path: 'data[0].readings[0].glucose', varName: VAR, type: 'numeric' }],
            ...extra,
          },
        },
        context: { quiet: true },
      },
    });

  // Trigger one poll — the same call the dynamic poller makes per interval.
  const execRes = await poll();
  expect(execRes.ok()).toBeTruthy();
  const execBody = await execRes.json();
  expect(execBody?.result?.values?.[VAR]).toBe(123);
  expect(execBody?.result?.httpOk).toBe(true);

  // Variable set in the daemon.
  const varRes = await request.get(`${API}/variables/${VAR}`);
  expect(varRes.ok()).toBeTruthy();
  expect((await varRes.json())?.variable?.value).toBe(123);

  // Live path: the page store converges without any reload.
  await waitForLiveVar(page, VAR);

  // Button title follows live through {{var}} (grid key, no reload).
  await expect(key).toContainText('123', { timeout: 10000 });

  // Looks follow live: open the inspector and check the matched card.
  await key.locator('[data-cy=bd-key]').click();
  await expect(page.locator('[data-cy=bd-key-title]')).toBeVisible({ timeout: 5000 });
  await page.locator('[data-cy=bd-tab-appearance]').click();
  const cards = page.locator('.bd-rl');
  await expect(cards).toHaveCount(2, { timeout: 10000 });
  await expect(cards.nth(1)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(0)).not.toHaveClass(/is-matched/, { timeout: 10000 });

  // A second poll with a high value flips the look live.
  mockGlucose = 200;
  const execRes2 = await poll();
  expect(execRes2.ok()).toBeTruthy();
  expect((await execRes2.json())?.result?.values?.[VAR]).toBe(200);
  await expect(cards.nth(0)).toHaveClass(/is-matched/, { timeout: 10000 });
  await expect(cards.nth(1)).not.toHaveClass(/is-matched/, { timeout: 10000 });
  mockGlucose = 123;
});
