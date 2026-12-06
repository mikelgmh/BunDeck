/**
 * builtin-defaults.test.ts — Tier 1+2 activos por defecto, Tier 3 instalado pero desactivado.
 *
 * Contrato: instalaciones frescas registran los 44 built-in pero solo 22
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
  'notify',
];

describe('builtin defaults Tier 1+2', () => {
  it('desactiva exactamente 22 de nicho/pro', () => {
    expect(DEFAULT_DISABLED_BUILTINS.size).toBe(22);
    for (const id of ['davinci', 'premiere', 'photoshop', 'blender', 'midi-osc', 'voicemeeter', 'voicemod', 'shadowplay', 'webcam', 'homeassistant', 'govee', 'tuya', 'hue-extra', 'minecraft', 'slack', 'meetings', 'calendar', 'email', 'weather', 'soundboard', 'audio-mixer', 'profile-auto']) {
      expect(DEFAULT_DISABLED_BUILTINS.has(id)).toBe(true);
    }
  });

  it('Tier 1+2 no están en la lista de desactivados', () => {
    for (const id of TIER1_2) {
      expect(DEFAULT_DISABLED_BUILTINS.has(id)).toBe(false);
    }
  });

  it('todos los manifiestos nativos caen en una de las dos mitades (22+22=44)', () => {
    const ids = (getNativeManifests() as any[]).map((m) => m.id);
    expect(ids.length).toBe(44);
    const disabled = ids.filter((id) => DEFAULT_DISABLED_BUILTINS.has(id));
    const enabled = ids.filter((id) => !DEFAULT_DISABLED_BUILTINS.has(id));
    expect(disabled.length).toBe(22);
    expect(enabled.length).toBe(22);
    expect(new Set([...disabled, ...enabled]).size).toBe(44);
  });
});
