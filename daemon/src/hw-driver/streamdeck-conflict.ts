/**
 * streamdeck-conflict.ts — Detection and closing of the official Elgato app.
 *
 * The official app (StreamDeck.exe on Windows, "Stream Deck" on macOS) holds
 * the HID exclusively and BunDeck cannot open the device. This module
 * only knows an allowlist of official process names: it never exposes
 * the general process list nor allows closing anything outside the list.
 */

export interface ConflictProcess {
  name: string;
  pid: number | null;
}

/** Official names per platform (case-insensitive comparison). */
export const CONFLICT_PROCESS_NAMES: Record<string, string[]> = {
  win32: ['streamdeck.exe', 'stream deck.exe', 'elgato stream deck.exe'],
  darwin: ['stream deck', 'elgato stream deck'],
  linux: ['streamdeck', 'elgato-streamdeck', 'stream deck'],
};

/** Known names on any platform (for tests and logs). */
export const ALL_CONFLICT_NAMES: string[] = [
  ...new Set(Object.values(CONFLICT_PROCESS_NAMES).flat()),
];

function wantedForThisPlatform(): string[] {
  const list = CONFLICT_PROCESS_NAMES[process.platform];
  if (list) return list;
  return ALL_CONFLICT_NAMES;
}

/** Is it a process of the official app? Exact case-insensitive comparison
 *  (with or without extension / path). */
export function isConflictProcessName(raw: string | null | undefined): boolean {
  if (!raw) return false;
  let base = String(raw).trim().toLowerCase();
  if (!base) return false;
  // Strip the path: `C:\...\StreamDeck.exe` → `streamdeck.exe`, and normalize `/`.
  base = base.replace(/\\/g, '/');
  const slash = base.lastIndexOf('/');
  if (slash >= 0) base = base.slice(slash + 1);
  return ALL_CONFLICT_NAMES.some((n) => n.toLowerCase() === base);
}

function parseNamesFromLines(lines: string[]): ConflictProcess[] {
  const out: ConflictProcess[] = [];
  for (const line of lines) {
    const name = line.trim();
    if (name && isConflictProcessName(name)) out.push({ name, pid: null });
  }
  return out;
}

/** Filters a `name,pid` list keeping only the official app. */
export function filterConflictProcesses(entries: Array<{ name: string; pid?: number | null }>): ConflictProcess[] {
  const out: ConflictProcess[] = [];
  for (const e of entries) {
    if (isConflictProcessName(e?.name)) {
      const pid = typeof e?.pid === 'number' && Number.isFinite(e.pid) ? e.pid : null;
      out.push({ name: String(e.name).trim(), pid });
    }
  }
  return out;
}

async function runCmd(cmd: string[], timeoutMs = 8000): Promise<{ exitCode: number; stdout: string }> {
  try {
    const proc = Bun.spawn({ windowsHide: true, cmd, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      try { proc.kill(); } catch { /* timeout: best-effort */ }
    }, timeoutMs);
    const stdout = await new Response(proc.stdout).text();
    await proc.exited;
    clearTimeout(timer);
    return { exitCode: proc.exitCode, stdout };
  } catch {
    return { exitCode: 1, stdout: '' };
  }
}

async function listWindows(): Promise<ConflictProcess[]> {
  // PowerShell with JSON: robust against names with spaces and paths.
  const ps = `Get-Process | Where-Object { $_.ProcessName -match '^(StreamDeck|Stream Deck|Elgato Stream Deck)$' } | Select-Object ProcessName, Id, Path | ConvertTo-Json -Compress`;
  const out = await runCmd(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', ps]);
  if (out.exitCode !== 0 || !out.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(out.stdout.trim());
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return filterConflictProcesses(
      arr.map((p: any) => ({
        name: String(p?.ProcessName ?? '') +
          (String(p?.ProcessName ?? '').toLowerCase().endsWith('.exe') ? '' : '.exe'),
        pid: typeof p?.Id === 'number' ? p.Id : null,
      })),
    );
  } catch {
    return [];
  }
}

async function listUnix(): Promise<ConflictProcess[]> {
  // `ps` is universal (macOS and Linux); pgrep does not always exist.
  const out = await runCmd(['ps', '-ax', '-o', 'comm=,pid=']);
  if (out.exitCode !== 0 || !out.stdout.trim()) return [];
  const found: ConflictProcess[] = [];
  for (const line of out.stdout.split('\n')) {
    const m = line.trim().match(/^(.*?)\s+(\d+)\s*$/);
    if (!m) continue;
    // `ps -o comm=,pid=`: in some variants the order may be reversed;
    // accept both by anchoring the pid to the numeric group.
    const a = m[1].trim();
    const b = m[2].trim();
    const nameFirst = isConflictProcessName(a);
    if (nameFirst) {
      found.push({ name: a, pid: Number(b) });
    } else if (isConflictProcessName(b)) {
      const pid = Number(a);
      found.push({ name: b, pid: Number.isFinite(pid) ? pid : null });
    }
  }
  return filterConflictProcesses(found);
}

/** Official app processes currently running (strict allowlist). */
export async function listConflictProcesses(): Promise<ConflictProcess[]> {
  try {
    if (process.platform === 'win32') return await listWindows();
    return await listUnix();
  } catch {
    return [];
  }
}

/** Cache: the UI polls the status and each poll would cost a new powershell
 *  on Windows (~0.5-2 s per start, blocking perception of the whole panel due
 *  to the 6-connection limit). TTL 30 s + in-flight deduplication.
 *  Also the endpoint skips the scan entirely when already
 *  connected (if we have the HID open, the official app does not). */
let cache: { ts: number; data: ConflictProcess[] } | null = null;
let inFlight: Promise<ConflictProcess[]> | null = null;
const CACHE_TTL_MS = 30_000;

export function clearConflictCache(): void {
  cache = null;
}

export async function getConflictProcessesCached(): Promise<ConflictProcess[]> {
  if (cache && Date.now() - cache.ts < CACHE_TTL_MS) return cache.data;
  if (inFlight) {
    try {
      return await inFlight;
    } catch {
      // falls through to the collection below
    }
  }
  const p = listConflictProcesses();
  inFlight = p;
  try {
    const data = await p;
    cache = { ts: Date.now(), data };
    return data;
  } finally {
    if (inFlight === p) inFlight = null;
  }
}

/**
 * Closes the official app (allowlist names only, never arbitrary PIDs).
 * Returns what was closed and what is still running.
 */
export async function closeConflictProcesses(): Promise<{
  closed: ConflictProcess[];
  remaining: ConflictProcess[];
}> {
  const before = await listConflictProcesses();
  if (before.length === 0) return { closed: [], remaining: [] };

  const wanted = wantedForThisPlatform();
  try {
    if (process.platform === 'win32') {
      // taskkill by image name (allowlist only).
      for (const name of wanted) {
        const exe = name.toLowerCase().endsWith('.exe') ? name : `${name}.exe`;
        await runCmd(['taskkill.exe', '/F', '/IM', exe]);
      }
    } else if (process.platform === 'darwin') {
      for (const name of wanted) {
        await runCmd(['/usr/bin/killall', name]);
      }
    } else {
      for (const name of wanted) {
        await runCmd(['pkill', '-x', name]);
      }
    }
  } catch {
    // best-effort: whatever remains is reported as remaining
  }

  // No cache: check the real state after closing.
  clearConflictCache();
  // Short wait: the process takes ~1 s to die.
  await new Promise((r) => setTimeout(r, 1200));
  const after = await listConflictProcesses();
  cache = { ts: Date.now(), data: after };
  const afterKeys = new Set(after.map((p) => `${p.name.toLowerCase()}#${p.pid}`));
  const closed = before.filter((p) => !afterKeys.has(`${p.name.toLowerCase()}#${p.pid}`));
  return { closed, remaining: after };
}

/** For tests: parse `ps` output without spawning anything. */
export function parsePsOutput(stdout: string): ConflictProcess[] {
  const found: ConflictProcess[] = [];
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^(.*?)\s+(\d+)\s*$/);
    if (!m) continue;
    const a = m[1].trim();
    const b = m[2].trim();
    if (isConflictProcessName(a)) found.push({ name: a, pid: Number(b) });
    else if (isConflictProcessName(b)) {
      const pid = Number(a);
      found.push({ name: b, pid: Number.isFinite(pid) ? pid : null });
    }
  }
  return filterConflictProcesses(found);
}

export { parseNamesFromLines };

/** Reason for the conflict for the status endpoint (pure, testable). */
export type ConflictReason = 'none' | 'process' | 'hid-busy' | 'both';
export function conflictReason(detected: boolean, hidBusyHint: boolean): ConflictReason {
  if (detected) return hidBusyHint ? 'both' : 'process';
  return hidBusyHint ? 'hid-busy' : 'none';
}
