/**
 * cleanup-e2e.ts — MANUAL RESCUE after aborted e2e runs.
 *
 * The normal flow already cleans up on its own: global-setup (pre) and global-teardown
 * (post) run the shared sweep from web/tests/e2e/cleanup.ts
 * (sweepTestResidue), and each spec deletes its own residue (afterAll/afterEach).
 * This script is only for when a run aborts midway (Ctrl+C,
 * daemon crash) and the teardown never ran: it sweeps the same
 * residue against the real dev DB (http://localhost:3001, data/db.sqlite):
 * - Test profiles: exact 'E2E Runner' and prefixes 'E2E ' / 'MD-',
 *   with their full tree (buttons→pages→profile).
 * - Stray pages: 'E2E Drag Page' in any profile.
 * - Plugins 'com.ld.*' (elgato-shim.spec.ts fixtures).
 * Finally it restores the view to default/default-page-deck and reports.
 *
 * Usage: `bun cleanup-e2e.ts` (root) or `bun run test:e2e:cleanup` (root/web).
 * Requires the daemon running on :3001. Best-effort: never throws.
 */
const API = 'http://localhost:3001/api/v1';

const PROFILE_PREFIXES = ['E2E ', 'MD-'];
const RUNNER_PROFILE = 'E2E Runner';
const DRAG_PAGE_NAME = 'E2E Drag Page';

function isTestProfile(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  if (name === RUNNER_PROFILE) return true;
  return PROFILE_PREFIXES.some((p) => name.startsWith(p));
}

async function waitDaemon() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch('http://localhost:3001/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error('sin daemon');
}

async function jsonList(url: string): Promise<any[]> {
  try {
    const r = await fetch(url);
    if (!r.ok) return [];
    const b = await r.json();
    return Array.isArray(b) ? b : [];
  } catch { return []; }
}

async function bestEffortDelete(url: string): Promise<void> {
  try { await fetch(url, { method: 'DELETE' }); } catch {}
}

await waitDaemon();

// 1) Test profiles with their full tree (the daemon's deleteProfile
// cascade already removes pages/buttons/assignments, but sweep
// explicitly in case the daemon is old).
const profiles = await jsonList(`${API}/profiles`);
for (const p of profiles ?? []) {
  if (!p?.id || !isTestProfile(p?.name)) continue;
  const pages = await jsonList(`${API}/pages?profileId=${encodeURIComponent(p.id)}`);
  for (const pg of pages ?? []) {
    if (!pg?.id) continue;
    try {
      const btns = await jsonList(`${API}/buttons?pageId=${encodeURIComponent(pg.id)}`);
      for (const b of btns ?? []) {
        if (b?.id) await bestEffortDelete(`${API}/buttons/${encodeURIComponent(b.id)}`);
      }
    } catch {}
    await bestEffortDelete(`${API}/pages/${encodeURIComponent(pg.id)}`);
  }
  await bestEffortDelete(`${API}/profiles/${encodeURIComponent(p.id)}`);
  console.log('perfil de test eliminado:', p?.name, p.id);
}

// 2) Stray pages: 'E2E Drag Page' in any remaining profile.
const remaining = await jsonList(`${API}/profiles`);
for (const p of remaining ?? []) {
  if (!p?.id) continue;
  const pages = await jsonList(`${API}/pages?profileId=${encodeURIComponent(p.id)}`);
  for (const pg of pages ?? []) {
    if (pg?.name !== DRAG_PAGE_NAME || !pg?.id) continue;
    try {
      const btns = await jsonList(`${API}/buttons?pageId=${encodeURIComponent(pg.id)}`);
      for (const b of btns ?? []) {
        if (b?.id) await bestEffortDelete(`${API}/buttons/${encodeURIComponent(b.id)}`);
      }
    } catch {}
    await bestEffortDelete(`${API}/pages/${encodeURIComponent(pg.id)}`);
    console.log('página suelta eliminada:', DRAG_PAGE_NAME, 'en perfil', p?.name);
  }
}

// 3) Uninstall com.ld.* plugins (elgato-shim spec fixtures).
const plugs = await jsonList(`${API}/plugins`);
for (const pl of plugs ?? []) {
  if (typeof pl?.id === 'string' && pl.id.startsWith('com.ld.')) {
    const r = await fetch(`${API}/plugins/${encodeURIComponent(pl.id)}`, { method: 'DELETE' });
    console.log('plugin fuera:', pl.id, r.status);
  }
}

// 4) User view + final state.
await fetch(`${API}/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'current.profile_id', value: 'default' }) });
await fetch(`${API}/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'current.page_id', value: 'default-page-deck' }) });
const left = await jsonList(`${API}/profiles`);
console.log('perfiles restantes:', left.map((p) => p.name).join(', '));
