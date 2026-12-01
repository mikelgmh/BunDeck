/**
 * builtin-defaults.test.ts — Tier 1+2 activos por defecto, Tier 3 instalado pero desactivado.
 *
 * Contrato: instalaciones frescas registran los 42 built-in pero solo 21
 * habilitados (núcleo + populares). Los de nicho/pro quedan con enabled=0
 * y se activan en 1 clic desde Plugins (sin re-descarga).
 */
import { describe, it, expect } from 'bun:test';
import { DEFAULT_DISABLED_BUILTINS } from '../db';
import { getNativeManifests } from '../plugins/index';

const TIER1_2 = [
  'shell', 'http', 'hotkey', 'type-text', 'multimedia', 'open-app', 'page',
  'utility', 'browser', 'pc-vitals', 'obs', 'spotify', 'discord', 'twitch',
  'youtube', 'steam', 'window-manager', 'timer', 'clipboard', 'flow', 'multiaction',
];

describe('builtin defaults Tier 1+2', () => {
  it('desactiva exactamente 21 de nicho/pro', () => {
    expect(DEFAULT_DISABLED_BUILTINS.size).toBe(21);
    for (const id of ['davinci', 'premiere', 'photoshop', 'blender', 'midi-osc', 'voicemeeter', 'voicemod', 'shadowplay', 'webcam', 'homeassistant', 'govee', 'hue-extra', 'minecraft', 'slack', 'meetings', 'calendar', 'email', 'weather', 'soundboard', 'audio-mixer', 'profile-auto']) {
      expect(DEFAULT_DISABLED_BUILTINS.has(id)).toBe(true);
    }
  });

  it('Tier 1+2 no están en la lista de desactivados', () => {
    for (const id of TIER1_2) {
      expect(DEFAULT_DISABLED_BUILTINS.has(id)).toBe(false);
    }
  });

  it('todos los manifiestos nativos caen en una de las dos mitades (21+21=42)', () => {
    const ids = (getNativeManifests() as any[]).map((m) => m.id);
    expect(ids.length).toBe(42);
    const disabled = ids.filter((id) => DEFAULT_DISABLED_BUILTINS.has(id));
    const enabled = ids.filter((id) => !DEFAULT_DISABLED_BUILTINS.has(id));
    expect(disabled.length).toBe(21);
    expect(enabled.length).toBe(21);
    expect(new Set([...disabled, ...enabled]).size).toBe(42);
  });
});
