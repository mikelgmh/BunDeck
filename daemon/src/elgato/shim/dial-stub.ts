/**
 * dial-stub.ts — Dial/encoder helpers for the Elgato shim.
 *
 * Dial actions are supported since BunDeck has encoder flows: the shim
 * (`sdk.ts`) maps cw/ccw/push/touch gestures onto `onDialRotate` /
 * `onDialDown` / `onDialUp` / `onTouchTap`, and the manifest analysis
 * (`elgato/manifest.ts`) imports Encoder actions like Keypad ones. The
 * helpers below remain as factual predicates over an Elgato manifest.
 */
import { DialAction } from './sdk';

/**
 * Legacy shim-v1 error type, kept for API compatibility. Dial actions are
 * no longer rejected, so nothing in the shim throws this anymore.
 */
export class DialNotSupportedError extends Error {
  readonly actionUuid: string;
  constructor(actionUuid: string) {
    super(
      `DialAction '${actionUuid}' is not supported by this BunDeck shim ` +
      `(legacy error kept for compatibility; encoder actions now map onto BunDeck dial flows)`
    );
    this.name = 'DialNotSupportedError';
    this.actionUuid = actionUuid;
  }
}

/** Is the action dial-only (declares Encoder but not Keypad)? */
export function isDialOnlyAction(action: any): boolean {
  const ctrls = Array.isArray(action?.Controllers) ? action.Controllers : [];
  if (ctrls.length === 0) return false;
  return !ctrls.includes('Keypad');
}

/** Is the manifest dial-only (no Keypad action)? */
export function isDialOnlyManifest(elgatoManifest: any): boolean {
  const actions = Array.isArray(elgatoManifest?.Actions) ? elgatoManifest.Actions : [];
  if (actions.length === 0) return false;
  return !actions.some((a: any) => {
    const ctrls = Array.isArray(a?.Controllers) ? a.Controllers : [];
    return ctrls.length === 0 || ctrls.includes('Keypad');
  });
}

export { DialAction };
