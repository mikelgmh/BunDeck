/**
 * dial-stub.ts — Explicit rejection of DialAction/encoder (shim v1).
 *
 * BunDeck has no hardware dial: any Elgato action with
 * `Controllers: ['Encoder']` is excluded during analysis (see
 * `elgato/manifest.ts`) and registering a `DialAction` in the Worker is
 * rejected with an `elgato.dial-rejected` event + error log, WITHOUT breaking
 * the rest of the plugin (Keypad actions keep working).
 */
import { DialAction } from './sdk';

export class DialNotSupportedError extends Error {
  readonly actionUuid: string;
  constructor(actionUuid: string) {
    super(
      `DialAction '${actionUuid}' rechazado: sin equivalente hardware para ` +
      `dials/encoders Elgato en BunDeck (shim v1, solo Keypad)`
    );
    this.name = 'DialNotSupportedError';
    this.actionUuid = actionUuid;
  }
}

/** Is the action dial-only (no Keypad)? */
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
