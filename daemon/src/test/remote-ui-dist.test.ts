/**
 * remote-ui-dist.test.ts — The UI served through the relay tunnel is the
 * CURRENT `web/dist` build, not a stale leftover.
 *
 * Regression of a real bug: the relay serves the compiled `web/dist` and if that
 * build is stale the phone sees old code (e.g. pre-Nov-2026)
 * even though `web/src` already has the changes.
 *
 * Flow (reuses the `remote-ui-loop.test.ts` harness + injection of the
 * real `httpHandler` as in `remote-tunnel.test.ts`):
 *
 *   daemon (real TunnelClient + real createDaemonFetch) ↔ relay (real
 *   RelayServer) → publishUiCode → GET /ui/<code> → getPending() →
 *   decideUiRequest(true) → poll /ui/<code>/status → sessionToken →
 *   GET /t/<token>/ (HTML rewritten by the relay) → extracts the
 *   referenced `/_astro/*.js` → downloads each one THROUGH THE TUNNEL following
 *   the inter-chunk imports (like the browser) → the union of the served bundles
 *   contains the current-code markers.
 *
 * Markers: literals that ONLY exist in the current web code (a dist
 * from before Nov-2026 does not have them) and survive minification (function
 * names are NOT used: they get mangled):
 * - 'bd-preset-dlg-add' (presets dialog data-cy, in the app chunk)
 * - 'variable.set' (web→daemon WS message type, in an imported chunk)
 * NOTE: because of Vite's code-splitting each marker lives in a DIFFERENT
 * chunk (the HTML only references the entries), so the entries + their
 * imports (BFS) are downloaded and the UNION is checked.
 *
 * SKIP: if `web/dist/index.html` does not exist, e.g. in CI without a build
 * (`test.skipIf`). But if it EXISTS and the markers are missing → FAIL: that is
 * the bug.
 *
 * The test NEVER runs `npm run build`: if the dist is mid-build
 * (Vite empties `dist` at start: a brief 404 gap) it retries with a wait of
 * a few seconds; to tell "build in progress" from "stale build" mtimes are
 * compared (`web/dist/index.html` vs
 * `web/src/composables/useExposedVariables.ts`).
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-require-imports
import { RelayServer } from '../../../relay/src/relay';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import { DeviceStore } from '../../../relay/src/store';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import { PairingStore } from '../../../relay/src/pairing';
import { TunnelClient } from '../remote/tunnel';
import { createDaemonFetch } from '../http/handler';
import {
  resolveWebDistIndexCandidates,
  resolveWebSrcCandidates,
} from '../http/static';

/** Literals from the current web code (they survive minification). */
const MARKERS = ['bd-preset-dlg-add', 'variable.set'] as const;
/** Reference source file to tell whether the dist is fresh. */
const SRC_MARKER_REL = path.join('composables', 'useExposedVariables.ts');
/** How long to wait (ms) for the dist to appear if Vite is rebuilding it. */
const DIST_APPEAR_TIMEOUT_MS = 120_000;
/** Bundle-download retries if the dist looks mid-build. */
const BUNDLE_ATTEMPTS = 12;
const BUNDLE_RETRY_WAIT_MS = 20_000;

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-remote-ui-dist-test-'));

let servers: RelayServer[] = [];
let stores: DeviceStore[] = [];
let tunnels: TunnelClient[] = [];
let savedRelayUrl: string | undefined;
let savedDataDir: string | undefined;

function fakeDb(uiEnabled = true) {
  return {
    getSetting: (k: string) => {
      if (k === 'remote.ui.enabled') return uiEnabled ? '1' : '0';
      return null;
    },
  } as any;
}

function fakeDeps() {
  return {
    wsManager: {} as any,
    pluginLoader: {} as any,
    actionRunner: { executeAction: async () => ({ success: true }) } as any,
    windowWatcher: { on: () => {}, isActive: () => false } as any,
  };
}

function startRelay(): RelayServer {
  const dir = fs.mkdtempSync(path.join(ROOT, 'r-'));
  const store = new DeviceStore(dir);
  stores.push(store);
  const relay = new RelayServer({ token: '', store, pairing: new PairingStore() });
  relay.listen(0, '127.0.0.1');
  servers.push(relay);
  return relay;
}

function startTunnel(port: number, deviceId: string): TunnelClient {
  const t = new TunnelClient(fakeDb(true), null, {
    deviceId,
    relayUrl: `ws://127.0.0.1:${port}`,
  });
  // Serves real HTTP requests (web/dist) as in production.
  t.setHttpHandler(createDaemonFetch(fakeDeps()));
  tunnels.push(t);
  t.start();
  return t;
}

async function waitFor(cond: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error('timeout esperando condición del túnel');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function statusOf(base: string, code: string): Promise<any> {
  const res = await fetch(`${base}/ui/${code}/status`);
  return res.json();
}

/** First existing `index.html` in web-dist (same order as the server). */
function firstExistingDistIndex(): string | null {
  for (const c of resolveWebDistIndexCandidates()) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* next candidate */
    }
  }
  return null;
}

/** mtime of the reference source file (null if not found). */
function srcMarkerMtime(): number | null {
  for (const srcDir of resolveWebSrcCandidates()) {
    const f = path.join(srcDir, SRC_MARKER_REL);
    try {
      const st = fs.statSync(f);
      if (st.isFile()) return st.mtimeMs;
    } catch {
      /* next candidate */
    }
  }
  return null;
}

/** mtime of `web/dist/index.html` (null if it does not exist). */
function distIndexMtime(distIndex: string): number | null {
  try {
    return fs.statSync(distIndex).mtimeMs;
  } catch {
    return null;
  }
}

/** Is the dist stale or missing? (best-effort: src newer than dist). */
function distIsStale(distIndex: string | null): boolean {
  if (!distIndex) return true;
  const distMtime = distIndexMtime(distIndex);
  if (distMtime === null) return true;
  const srcMtime = srcMarkerMtime();
  return srcMtime !== null && srcMtime > distMtime;
}
/** Freshness note of the dist for error messages (best-effort). */
function distFreshnessNote(distIndex: string | null): string {
  if (!distIndex) return 'dist ausente (¿build en curso? Vite vacía dist al empezar)';
  let distMtime = 0;
  try {
    distMtime = fs.statSync(distIndex).mtimeMs;
  } catch {
    return 'dist ilegible a mitad del test (¿build en curso?)';
  }
  const srcMtime = srcMarkerMtime();
  if (srcMtime !== null && srcMtime > distMtime) {
    return (
      `dist OBSOLETO: web/dist/index.html (${new Date(distMtime).toISOString()}) ` +
      `es anterior a web/src/${SRC_MARKER_REL} (${new Date(srcMtime).toISOString()})`
    );
  }
  return `dist fresco: index.html ${new Date(distMtime).toISOString()}`;
}

/** Waits for the dist index to exist (404 gap while Vite rebuilds). */
async function waitForDistIndex(timeoutMs: number): Promise<string | null> {
  const start = Date.now();
  for (;;) {
    const found = firstExistingDistIndex();
    if (found) return found;
    if (Date.now() - start > timeoutMs) return null;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// Evaluated at test registration: in CI with no build there is no web/dist → skip.
// (If the dist exists at startup but Vite empties it mid-test, the
// test itself waits and retries instead of passing falsely.)
// NOTE: `web/dist` is looked at directly (not every prod candidate),
// because with DEV_MODE the server serves web/dist first: `daemon/web-dist`
// is usually a stale copy that would otherwise shadow the fresh build (see
// `resolveWebDistCandidates` in static.ts: that shadowing is the bug).
function repoWebDistIndex(): string | null {
  const cands = [
    path.join(process.cwd(), 'web', 'dist', 'index.html'),
    path.join(import.meta.dir, '..', '..', '..', 'web', 'dist', 'index.html'),
  ];
  for (const c of cands) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* next candidate */
    }
  }
  return null;
}
const HAS_DIST_AT_LOAD = repoWebDistIndex() !== null;

let savedDevMode: string | undefined;

beforeEach(() => {
  savedRelayUrl = process.env.RELAY_URL;
  delete process.env.RELAY_URL;
  // The handler creates its own DatabaseService: isolate it from the real data-dir.
  savedDataDir = process.env.BUNDECK_DATA_DIR;
  process.env.BUNDECK_DATA_DIR = fs.mkdtempSync(path.join(ROOT, 'db-'));
  // As in dev (`dev.sh`): web/dist goes first and `daemon/web-dist` (a copy
  // that may be stale) does not shadow the fresh build.
  savedDevMode = process.env.DEV_MODE;
  process.env.DEV_MODE = 'true';
});

afterEach(async () => {
  for (const t of tunnels.splice(0)) {
    try {
      t.stop();
    } catch {
      /* noop */
    }
  }
  for (const r of servers.splice(0)) {
    try {
      r.stop();
    } catch {
      /* noop */
    }
  }
  for (const s of stores.splice(0)) {
    try {
      s.close();
    } catch {
      /* noop */
    }
  }
  if (savedRelayUrl === undefined) delete process.env.RELAY_URL;
  else process.env.RELAY_URL = savedRelayUrl;
  if (savedDataDir === undefined) delete process.env.BUNDECK_DATA_DIR;
  else process.env.BUNDECK_DATA_DIR = savedDataDir;
  if (savedDevMode === undefined) delete process.env.DEV_MODE;
  else process.env.DEV_MODE = savedDevMode;
  await new Promise((r) => setTimeout(r, 100));
});

describe('remote-ui-dist: el túnel sirve el build actual de web/dist', () => {
  test.skipIf(!HAS_DIST_AT_LOAD)(
    'GET /t/<token>/ + bundles _astro contienen los marcadores del código actual',
    async () => {
      // 1) The dist may be mid-build (Vite empties it at start):
      //    wait for the index to exist before bringing up the tunnel.
      const distIndex = await waitForDistIndex(DIST_APPEAR_TIMEOUT_MS);
      if (!distIndex) {
        // Vanished mid-test and never came back: no conclusion is possible.
        // (At test registration there WAS a dist, so this is not "CI with no build".)
        throw new Error(
          `web/dist/index.html no apareció en ${DIST_APPEAR_TIMEOUT_MS / 1000}s ` +
            `(¿build en curso que vació dist?). Candidatos: ${resolveWebDistIndexCandidates().join(', ')}`,
        );
      }

      // 2) Full browser↔daemon↔relay loop until the token arrives.
      const relay = startRelay();
      const base = `http://127.0.0.1:${relay.port}`;
      const tunnel = startTunnel(relay.port, 'uidist-dev-1');
      await waitFor(() => tunnel.getState() === 'connected');

      const code = `uidist-${Date.now().toString(36)}`;
      tunnel.publishUiCode(code, Date.now() + 600_000);
      await waitFor(
        async () => (await statusOf(base, code)).status === 'pending',
        10_000,
      );

      await fetch(`${base}/ui/${code}`, { headers: { 'user-agent': 'UiDistTest/1.0' } });
      await waitFor(() => tunnel.getPending().length > 0);
      const [req] = tunnel.getPending();
      expect(req.urlCode).toBe(code);

      const decision = tunnel.decideUiRequest(req.reqId, true);
      expect(decision.ok).toBe(true);
      expect(decision.allowed).toBe(true);
      const token = decision.sessionToken;
      expect(typeof token).toBe('string');
      expect(token!.length).toBeGreaterThan(31);

      // The browser poll receives approved + token.
      const first = await statusOf(base, code);
      expect(first.status).toBe('approved');
      expect(first.sessionToken).toBe(token);

      // 3-4) UI HTML THROUGH THE TUNNEL (with the relay's rewrite) +
      //    download of the `/_astro/*.js` bundles, also through the tunnel,
      //    FOLLOWING THE IMPORTS between chunks (as the browser would: the
      //    HTML only references the entries and the markers live in imported
      //    chunks). With retries if the dist is mid-build.
      //    (Vite rotates the hashed names: the HTML is refetched on every
      //    attempt). `npm run build` is NOT run: we only wait for the
      //    owner's/CI's in-progress build to finish. If the dist is FRESH and
      //    complete but markers are missing → it is the bug: fail without waiting.
      let fetched: { file: string; bytes: number; text: string }[] = [];
      let lastDetail = '';
      for (let attempt = 1; attempt <= BUNDLE_ATTEMPTS; attempt++) {
        fetched = [];
        const seen = new Set<string>();
        const queue: string[] = [];
        const htmlRes = await fetch(`${base}/t/${token}/`, {
          headers: { accept: 'text/html' },
        });
        if (htmlRes.status !== 200) {
          lastDetail = `GET /t/<token>/ → ${htmlRes.status} (intento ${attempt})`;
        } else {
          const html = await htmlRes.text();
          // The relay rewrites `/_astro/x.js` → `/t/<tok>/_astro/x.js` (plus
          // `<base href="/t/<tok>/">`); both forms are accepted.
          for (const u of html.match(/\/_astro\/[^"'()\s]+\.js/g) ?? []) {
            queue.push(u.split(/[?#]/)[0]);
          }
          if (queue.length === 0) {
            lastDetail =
              `HTML sin refs a /_astro/*.js (intento ${attempt}, ${html.length} B, ` +
              `head: ${html.slice(0, 200)})`;
          } else {
            let httpOk = true;
            // BFS over relative imports (`from"./other-chunk.hash.js"`):
            // the entries import the rest of the app's chunks.
            while (queue.length > 0 && fetched.length < 60) {
              const ref = queue.shift() as string;
              // The path under /t/<token> is the same as locally (the relay already
              // stripped the prefix before proxying to the daemon).
              const rel = ref.startsWith('/t/')
                ? (ref.replace(/^\/t\/[^/]+/, '') as string)
                : ref;
              const tunnelPath = rel.startsWith('/_astro/')
                ? rel
                : `/_astro/${rel.replace(/^\.\//, '')}`;
              if (seen.has(tunnelPath)) continue;
              seen.add(tunnelPath);
              const res = await fetch(`${base}/t/${token}${tunnelPath}`);
              if (res.status !== 200) {
                httpOk = false;
                lastDetail = `${tunnelPath} → ${res.status} (intento ${attempt})`;
                break;
              }
              const text = await res.text();
              fetched.push({ file: tunnelPath, bytes: text.length, text });
              for (const imp of text.match(/\.\/[A-Za-z0-9_.-]+\.js/g) ?? []) {
                const dep = `/_astro/${imp.slice(2).split(/[?#]/)[0]}`;
                if (!seen.has(dep)) queue.push(dep);
              }
            }
            if (httpOk) {
              const unionNow = fetched.map((f) => f.text).join('\n');
              const missingNow = MARKERS.filter((m) => !unionNow.includes(m));
              if (missingNow.length === 0) break; // current build confirmed
              lastDetail =
                `faltan marcadores: ${missingNow.join(', ')} ` +
                `(${fetched.length} chunks vía túnel, intento ${attempt})`;
            }
          }
        }
        // Transient (build in progress) or real bug (fresh dist with no markers)?
        const freshIdx = firstExistingDistIndex();
        const complete =
          fetched.length > 0 &&
          MARKERS.every((m) => fetched.map((f) => f.text).join('\n').includes(m));
        if (!complete && freshIdx && !distIsStale(freshIdx)) {
          break; // fresh dist served OK but no markers → the bug, fail now
        }
        if (attempt < BUNDLE_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, BUNDLE_RETRY_WAIT_MS));
        }
      }

      // 5) Verdict: the union of the bundles served THROUGH THE TUNNEL must
      //    contain BOTH markers. If the dist predated Nov-2026
      //    (the bug), it would contain NEITHER.
      const union = fetched.map((f) => f.text).join('\n');
      const bySize = [...fetched].sort((a, b) => b.bytes - a.bytes);
      const summary =
        `bundles vía túnel: ` +
        (bySize.length > 0
          ? bySize.map((f) => `${f.file} (${f.bytes} B)`).join(', ')
          : '(ninguno)') +
        `. Último detalle: ${lastDetail}. ${distFreshnessNote(firstExistingDistIndex())}`;
      const missing = MARKERS.filter((m) => !union.includes(m));
      // A single expect with the detail in the diff: if the served dist were
      // pre-Nov-2026 (the bug), BOTH markers would be missing.
      expect({ missing, summary }).toEqual({ missing: [], summary });
      // Sanity: the largest bundle must be the real app, not an error page.
      expect(bySize[0]?.bytes ?? 0).toBeGreaterThan(50_000);
    },
    420_000,
  );
});
