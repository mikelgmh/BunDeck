/**
 * contract.ts — Helpers for the public v2.2 plugin contract.
 *
 * Native plugins declare the same contract as external ones:
 * versioned `apiVersion` + `engine`, `category`/`os`, per-action `states`
 * (dynamic icons), `optionsFrom` (dynamic options) and basic `widgets`.
 * No new dependencies.
 */

import { PLUGIN_API_VERSION, RECOMMENDED_ENGINE_RANGE } from '../plugin-system/types';

export const CONTRACT_API_VERSION = PLUGIN_API_VERSION;
export const CONTRACT_ENGINE = RECOMMENDED_ENGINE_RANGE;

/** Injects apiVersion/engine without breaking current manifests (does not overwrite if present). */
export function withContract<T extends Record<string, any>>(manifest: T): T {
  return {
    apiVersion: CONTRACT_API_VERSION,
    engine: CONTRACT_ENGINE,
    ...manifest,
  };
}

/** Maps a numeric value to a discrete state by thresholds (dynamic icons). */
export function thresholdState(
  value: number,
  levels: Array<{ max: number; state: string }>
): string {
  for (const l of levels) {
    if (value <= l.max) return l.state;
  }
  return levels.length > 0 ? levels[levels.length - 1].state : 'unknown';
}

/** `{value,label}` options from a list of strings (dynamic options). */
export function optionsFromStrings(values: string[]): Array<{ value: string; label: string }> {
  return values.map((v) => ({ value: v, label: v }));
}

/** Validates that a `sourceAction` result has the `{options: [...]}` shape. */
export function normalizeOptionsResult(res: any): Array<{ value: string; label: string }> {
  const list = Array.isArray(res?.options) ? res.options : [];
  return list
    .filter((o: any) => o && typeof o.value !== 'undefined')
    .map((o: any) => ({ value: String(o.value), label: String(o.label ?? o.value) }))
    .slice(0, 500);
}
