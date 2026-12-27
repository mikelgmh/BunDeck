/**
 * E2E safe mode: turns actions with effects outside the app into
 * logged no-ops while the Playwright suite runs against the dev
 * daemon (the same real DB the user uses).
 *
 * Why it exists: e2e specs (`web/tests/e2e/*.spec.ts`) execute keys
 * for real — click in use mode, tap in kiosk, «Probar» button, `load`/`timer`
 * rules when the page opens — and each non-local press travels via
 * `POST /actions/execute` (or `/buttons/press`) to the ActionRunner, which
 * executes the action for real: `window-manager.minimize` minimizes the
 * PC's active window, `hotkey` injects keys, `shell` launches processes,
 * `audio-mixer` changes the volume, etc. Current fixtures use
 * `local.toast` (runs on the client, harmless), but a single click on
 * a user key with a system action is enough to be a nuisance.
 *
 * Activation (e2e only, see `web/tests/e2e/global-setup.ts`):
 *   - `E2E_NO_SIDE_EFFECTS=1` environment variable (or `BUNDECK_E2E_SAFE=1`)
 *     for ad-hoc started daemons, or
 *   - persistent `e2e.safe_mode='1'` setting in SQLite (the dev daemon is already
 *     running: env cannot be injected from outside, so
 *     global-setup activates it via the API and global-teardown deactivates it).
 *
 * Policy (minimal allowlist): only internal app actions run;
 * everything else is skipped with `success:true + skipped:'e2e-safe-mode'`
 * (success so as not to break flows that chain actions, but without touching
 * the system). Containers (`utility.macro`, `multiaction.*`) pass through
 * because each nested step is filtered again in `executeAction`.
 */

export const E2E_SAFE_MODE_SETTING = 'e2e.safe_mode';

/** Safe action prefixes: effects only inside the app. */
const SAFE_PREFIXES = [
  'local.', // set-var / toggle-var / toast (internal logic)
  'page.', // navigation between pages
  'flow.', // engine primitives (vars, control)
  'profile-auto.', // profile change (internal navigation)
  'utility.', // delay / macro (the macro re-filters each step)
  'multiaction.', // container (each sub-action is re-filtered)
] as const;

/**
 * Is safe mode active? Env wins over the DB setting.
 * `db` is optional: with no accessible DB only the environment is checked.
 */
export function isSafeModeEnabled(
  db?: { getSetting?: (key: string) => string | null } | null,
): boolean {
  if (
    process.env.E2E_NO_SIDE_EFFECTS === '1' ||
    process.env.BUNDECK_E2E_SAFE === '1'
  ) {
    return true;
  }
  try {
    return db?.getSetting?.(E2E_SAFE_MODE_SETTING) === '1';
  } catch {
    return false;
  }
}

/**
 * Should this action type be skipped in safe mode? `true` = dangerous
 * (effects outside the app: windows, keys, shell, sound, network, home…).
 */
export function isGatedActionType(type: unknown): boolean {
  if (typeof type !== 'string' || !type) return true;
  const t = type.toLowerCase();
  return !SAFE_PREFIXES.some((p) => t.startsWith(p));
}

/**
 * Low-level input capture (exclusive keyboard grab, global hooks)
 * in safe mode: disabled. The keypad manager checks this
 * before sending `grab` to the `bundeck-input` helper: in E2E the daemon must not
 * isolate the OS keyboard or inject hooks (the runner already neutralizes
 * actions with effects outside the app).
 */
export function isInputCaptureBlocked(
  db?: { getSetting?: (key: string) => string | null } | null,
): boolean {
  return isSafeModeEnabled(db);
}
