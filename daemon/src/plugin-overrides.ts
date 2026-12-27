/**
 * Built-in overrides via external plugins (cheap phase).
 *
 * Allows `<data>/plugins/<builtin-id>/` with a higher version to replace the
 * native one without an app release, with explicit opt-in:
 * setting `plugins.allowBuiltinOverride=1`.
 *
 * - Installation through the normal path (zip/git/dir) with the same id as a
 *   built-in: saved as an override (`source_type != 'builtin'`).
 * - `loadPlugin` prefers the external one when there is a valid override.
 * - Uninstalling the override restores the native one (does not delete the built-in).
 * - The built-in seed preserves overrides (does not overwrite them at startup).
 */

import { compareSemver } from './plugin-system/validator';

export function isBuiltinOverrideEnabled(getSetting: (k: string) => string | null): boolean {
  try {
    const v = getSetting('plugins.allowBuiltinOverride');
    if (v === null || v === undefined || v === '') return false;
    return v === '1' || v.toLowerCase() === 'true';
  } catch {
    return false;
  }
}

export interface OverrideCheck {
  overridden: boolean;
  reason: string;
  diskVersion: string | null;
  builtinVersion: string | null;
}

/**
 * Should the external one be preferred over the native one?
 * - overrideEnabled: opt-in setting (but a record already installed as an
 *   override (`source_type != 'builtin'`) is always respected so as not to
 *   break what is installed).
 * - diskManifest: manifest read from `<data>/plugins/<id>/manifest.json`.
 * - builtinManifest: native manifest (DB or native in code).
 * - record: DB row (source_type/origin).
 */
export function shouldPreferExternalOverride(opts: {
  builtinManifest: any | null;
  diskManifest: any | null;
  recordSourceType?: string | null;
  overrideEnabled: boolean;
}): OverrideCheck {
  const builtinVersion =
    typeof opts.builtinManifest?.version === 'string' ? opts.builtinManifest.version : null;
  const diskManifest = opts.diskManifest;
  const diskVersion = typeof diskManifest?.version === 'string' ? diskManifest.version : null;
  const installedAsOverride = !!opts.recordSourceType && opts.recordSourceType !== 'builtin';

  if (!diskManifest || !diskVersion) {
    return { overridden: false, reason: installedAsOverride ? 'override-sin-carpeta' : 'sin-override', diskVersion, builtinVersion };
  }
  if (diskManifest.id && opts.builtinManifest?.id && diskManifest.id !== opts.builtinManifest.id) {
    return { overridden: false, reason: 'id-no-coincide', diskVersion, builtinVersion };
  }
  // Override already installed: respect it even if the setting is turned off (otherwise,
  // a restart with the setting off would bring down what is installed without warning).
  if (installedAsOverride) {
    return { overridden: true, reason: 'override-instalado', diskVersion, builtinVersion };
  }
  if (!opts.overrideEnabled) {
    return { overridden: false, reason: 'override-desactivado', diskVersion, builtinVersion };
  }
  if (!builtinVersion) {
    return { overridden: true, reason: 'sin-builtin', diskVersion, builtinVersion };
  }
  try {
    if (compareSemver(diskVersion, builtinVersion) > 0) {
      return { overridden: true, reason: `version-mayor ${builtinVersion}->${diskVersion}`, diskVersion, builtinVersion };
    }
  } catch {
    return { overridden: false, reason: 'version-no-comparable', diskVersion, builtinVersion };
  }
  return { overridden: false, reason: 'version-no-mayor', diskVersion, builtinVersion };
}
