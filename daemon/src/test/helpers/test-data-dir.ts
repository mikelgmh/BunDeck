/**
 * test-data-dir.ts — per-test-file data-dir isolation.
 *
 * Root cause of CI-only flakes (see phase1-model/elgato/plugin-lifecycle):
 * `resolveDataDir()` (config.ts) reads `BUNDECK_DATA_DIR`. The press-logs*.test.ts files set
 * `BUNDECK_DATA_DIR` without restoring it, and `process.env` is global to the
 * `bun test` process: depending on the OS file-discovery order
 * (alphabetical on Windows/NTFS, hash on Linux/ext4) that leftover pointed
 * ANOTHER file's data-dir (DB, plugins, shims) while the assertions
 * looked at its own TMP → existsSync/ENOENT/getStatus-null/getProfile-null
 * only on Linux CI and intermittently.
 *
 * Invariant: while a file runs, the var points at ITS
 * tmpdir (`setDataDir`), and at the end it restores the previous values
 * (`restore`) so followers are not poisoned. Pattern:
 *
 *   const CLAIM = claimDataDir('ld-xxx-test-');
 *   const TMP = CLAIM.dir;
 *   // ...imports...
 *   beforeAll(async () => { setDataDir(TMP); ... });
 *   afterAll(() => { ...; CLAIM.restore(); CLAIM.cleanup(); });
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Pins the canonical var to the same dir. */
export function setDataDir(dir: string): void {
  process.env.BUNDECK_DATA_DIR = dir;
}

export function claimDataDir(prefix: string): {
  dir: string;
  restore: () => void;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prevBundeck = process.env.BUNDECK_DATA_DIR;
  setDataDir(dir);
  let restored = false;
  return {
    dir,
    restore() {
      if (restored) return;
      restored = true;
      if (prevBundeck === undefined) delete process.env.BUNDECK_DATA_DIR;
      else process.env.BUNDECK_DATA_DIR = prevBundeck;
    },
    cleanup() {
      // Best-effort: on Windows an open sqlite handle may block the rm.
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* noop: /tmp is claimed by the OS */
      }
    },
  };
}
