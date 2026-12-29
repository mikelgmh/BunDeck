/**
 * builtin-defaults.test.ts — Tier 1+2 activos por defecto, Tier 3 instalado pero desactivado.
 *
 * Contrato: instalaciones frescas registran los 73 built-in pero solo 28
 * habilitados (núcleo + populares, incluidos el lote P0 de sistema y voz).
 * Los de nicho/pro quedan con enabled=0
 * y se activan en 1 clic desde Plugins (sin re-descarga).
 */
import { describe, it, expect } from 'bun:test';
import { DEFAULT_DISABLED_BUILTINS } from '../db';
import { getNativeManifests } from '../plugins/index';

const TIER1_2 = [
  'shell', 'http', 'hotkey', 'type-text', 'input-macro', 'multimedia', 'open-app', 'page',
  'utility', 'browser', 'pc-vitals', 'obs', 'spotify', 'discord', 'twitch',
  'youtube', 'steam', 'window-manager', 'timer', 'clipboard', 'flow', 'multiaction',
  'notify', 'system-power', 'display', 'net', 'push-to-talk', 'voice',
];

describe('builtin defaults Tier 1+2', () => {
  it('desactiva exactamente 45 de nicho/pro', () => {
    expect(DEFAULT_DISABLED_BUILTINS.size).toBe(45);
    for (const id of ['davinci', 'premiere', 'photoshop', 'blender', 'midi-osc', 'voicemeeter', 'voicemod', 'shadowplay', 'webcam', 'homeassistant', 'govee', 'tuya', 'tapo', 'hue-extra', 'wled', 'nanoleaf', 'shelly', 'minecraft', 'slack', 'meetings', 'calendar', 'email', 'weather', 'soundboard', 'audio-mixer', 'profile-auto', 'presenter', 'office-capture', 'streaming-extra', 'keylight', 'mqtt-generic', 'docker-dev', 'launchers-extra', 'ai-quick', 'dice-shoutout', 'git-deck', 'vlc-pro', 'telegram-bot', 'simhub-telemetry', 'vtuber-studio', 'lights', 'uptime', 'rss', 'proxmox', 'battery']) {

      expect(DEFAULT_DISABLED_BUILTINS.has(id)).toBe(true);
    }
  });

  it('Tier 1+2 no están en la lista de desactivados', () => {
    for (const id of TIER1_2) {
      expect(DEFAULT_DISABLED_BUILTINS.has(id)).toBe(false);
    }
  });

  it('todos los manifiestos nativos caen en una de las dos mitades (45+28=73)', () => {
    const ids = (getNativeManifests() as any[]).map((m) => m.id);
    expect(ids.length).toBe(73);
    const disabled = ids.filter((id) => DEFAULT_DISABLED_BUILTINS.has(id));
    const enabled = ids.filter((id) => !DEFAULT_DISABLED_BUILTINS.has(id));
    expect(disabled.length).toBe(45);
    expect(enabled.length).toBe(28);
    expect(new Set([...disabled, ...enabled]).size).toBe(73);
  });
});
