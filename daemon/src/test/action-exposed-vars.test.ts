/**
 * action-exposed-vars.test.ts — action-exposed variables.
 *
 * Covers:
 * 1. Contract: every mapped action declares its `variables` in the manifest
 *    and in `EXPOSED_ACTION_VARS` (same name/type).
 * 2. Runtime: every successful execution updates the variable (real state
 *    from the result; optimistic toggle when the result carries no state).
 * 3. A failed execution publishes nothing.
 *
 * Runs standalone (real DB in tmp) and in the full suite (shared mock).
 */
import { describe, it, expect, beforeAll, beforeEach } from 'bun:test';
import { join } from 'path';
import { tmpdir } from 'os';
import { DatabaseService, initDatabase } from '../db';
import { resetVariableStore } from '../variables/store';
import {
  EXPOSED_ACTION_VARS,
  applyExposedResult,
  exposedDeclsFor,
  extractExposedValues,
} from '../variables/exposed';
import { ActionRunner } from '../action-runner';
import { DiscordPlugin } from '../plugins/discord.plugin';
import { ObsPlugin } from '../plugins/obs.plugin';
import { AudioMixerPlugin } from '../plugins/audio-mixer.plugin';
import { MultimediaPlugin } from '../plugins/multimedia.plugin';
import { TuyaPlugin } from '../plugins/tuya.plugin';
import { TapoPlugin } from '../plugins/tapo.plugin';
import { HueExtraPlugin } from '../plugins/hue-extra.plugin';
import { GoveePlugin } from '../plugins/govee.plugin';
import { WledPlugin } from '../plugins/wled.plugin';
import { ShellyPlugin } from '../plugins/shelly.plugin';
import { NanoleafPlugin } from '../plugins/nanoleaf.plugin';
import { NetPlugin } from '../plugins/net.plugin';
import { PushToTalkPlugin } from '../plugins/push-to-talk.plugin';
import { HomeAssistantPlugin } from '../plugins/homeassistant.plugin';
import { DisplayPlugin } from '../plugins/display.plugin';

function stubCtx() {
  const settings = new Map<string, string>();
  return {
    log: () => {},
    getSetting: (k: string) => settings.get(k) ?? null,
    setSetting: (k: string, v: string) => { settings.set(k, v); },
    deleteSetting: (k: string) => { settings.delete(k); },
  };
}

function manifestVars(plugin: { getManifest: () => any }): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const m = plugin.getManifest();
  for (const a of m.actions ?? []) {
    out[`${m.id}.${a.id}`] = (a.variables ?? []).map((v: any) => `${v.name}:${v.type}`);
  }
  return out;
}

beforeAll(async () => {
  try {
    process.env.BUNDECK_DATA_DIR = join(tmpdir(), `bundeck-test-exposed-${process.pid}`);
    await initDatabase();
  } catch { /* suite completa: rige el mock compartido */ }
});

beforeEach(() => {
  resetVariableStore();
});

describe('contract: manifest ↔ EXPOSED_ACTION_VARS', () => {
  it('1. every mapped action declares the same variable in its manifest', () => {
    const vars = {
      ...manifestVars(new DiscordPlugin(stubCtx() as any)),
      ...manifestVars(new ObsPlugin(stubCtx() as any)),
      ...manifestVars(new AudioMixerPlugin(stubCtx() as any)),
      ...manifestVars(new MultimediaPlugin(stubCtx() as any)),
      ...manifestVars(new TuyaPlugin(stubCtx() as any)),
      ...manifestVars(new TapoPlugin(stubCtx() as any)),
      ...manifestVars(new HueExtraPlugin(stubCtx() as any)),
      ...manifestVars(new GoveePlugin(stubCtx() as any)),
      ...manifestVars(new WledPlugin(stubCtx() as any)),
      ...manifestVars(new ShellyPlugin(stubCtx() as any)),
      ...manifestVars(new NanoleafPlugin(stubCtx() as any)),
      ...manifestVars(new NetPlugin(stubCtx() as any)),
      ...manifestVars(new PushToTalkPlugin(stubCtx() as any)),
      ...manifestVars(new HomeAssistantPlugin(stubCtx() as any)),
      ...manifestVars(new DisplayPlugin(stubCtx() as any)),
    };
    for (const [action, decls] of Object.entries(EXPOSED_ACTION_VARS)) {
      expect(decls.length).toBeGreaterThan(0);
      for (const d of decls) {
        expect(vars[action] ?? []).toContain(`${d.name}:${d.type}`);
      }
    }
  });

  it('2. exposedDeclsFor returns empty for stateless actions', () => {
    expect(exposedDeclsFor('shell.exec')).toEqual([]);
    expect(exposedDeclsFor('discord.toggle-mute').map((d) => d.name)).toEqual(['discordMuted']);
  });
});

describe('extractExposedValues: real state vs optimistic toggle', () => {
  const prev = (v: unknown) => (_name: string) => v;
  it('3. discord RPC uses the real mute/deaf', () => {
    expect(extractExposedValues('discord.toggle-mute', { mute: true }, {}, prev(false))).toEqual({ discordMuted: true });
    expect(extractExposedValues('discord.toggle-deafen', { deaf: false }, {}, prev(true))).toEqual({ discordDeafened: false });
  });
  it('4. discord hotkey (stateless) inverts the stored value', () => {
    expect(extractExposedValues('discord.toggle-mute', { transport: 'hotkey' }, {}, prev(false))).toEqual({ discordMuted: true });
    expect(extractExposedValues('discord.toggle-deafen', { transport: 'hotkey' }, {}, prev(true))).toEqual({ discordDeafened: false });
  });
  it('5. obs uses the real outputActive/muted and infers start/stop', () => {
    expect(extractExposedValues('obs.stream', { outputActive: true }, {}, prev(false))).toEqual({ obsStreaming: true });
    expect(extractExposedValues('obs.record', { outputActive: false }, {}, prev(true))).toEqual({ obsRecording: false });
    expect(extractExposedValues('obs.stream', { requested: 'start' }, {}, prev(false))).toEqual({ obsStreaming: true });
    expect(extractExposedValues('obs.stream', { requested: 'toggle' }, {}, prev(true))).toEqual({ obsStreaming: false });
    expect(extractExposedValues('obs.mute', { muted: true }, {}, prev(false))).toEqual({ obsMuted: true });
  });
  it('6. audio-mixer uses the real muted; win "toggle" inverts', () => {
    expect(extractExposedValues('audio-mixer.mic-mute', { muted: true }, {}, prev(false))).toEqual({ audioMicMuted: true });
    expect(extractExposedValues('audio-mixer.mic-mute', { muted: 'toggle' }, {}, prev(true))).toEqual({ audioMicMuted: false });
  });
  it('7. multimedia: play/pause set, mute/playpause invert', () => {
    expect(extractExposedValues('multimedia.multimedia', { action: 'play' }, {}, prev(false))).toEqual({ multimediaPlaying: true });
    expect(extractExposedValues('multimedia.multimedia', { action: 'pause' }, {}, prev(true))).toEqual({ multimediaPlaying: false });
    expect(extractExposedValues('multimedia.multimedia', { action: 'mute' }, {}, prev(false))).toEqual({ multimediaMuted: true });
    expect(extractExposedValues('multimedia.multimedia', { action: 'playpause' }, {}, prev(true))).toEqual({ multimediaPlaying: false });
    expect(extractExposedValues('multimedia.multimedia', { action: 'volumeup' }, {}, prev(false))).toBeNull();
  });
  it('7b. smart-home: tuya/tapo/hue/govee/HA publish their real state', () => {
    expect(extractExposedValues('tuya.device', { state: 'on' }, {}, prev(false))).toEqual({ tuyaOn: true });
    expect(extractExposedValues('tuya.device', { state: 'off' }, {}, prev(true))).toEqual({ tuyaOn: false });
    expect(extractExposedValues('tuya.device', { state: 'unknown', on: true }, {}, prev(false))).toEqual({ tuyaOn: true });
    expect(extractExposedValues('tapo.device', { state: 'on' }, {}, prev(false))).toEqual({ tapoOn: true });
    expect(extractExposedValues('tapo.device', { state: 'off' }, {}, prev(true))).toEqual({ tapoOn: false });
    expect(extractExposedValues('tapo.device', { state: 'unknown', on: true }, {}, prev(false))).toEqual({ tapoOn: true });
    expect(extractExposedValues('hue-extra.toggle', { on: false }, {}, prev(true))).toEqual({ hueOn: false });
    expect(extractExposedValues('hue-extra.brightness', {}, {}, prev(false))).toEqual({ hueOn: true });
    expect(extractExposedValues('hue-extra.color', {}, {}, prev(false))).toEqual({ hueOn: true });
    expect(extractExposedValues('govee.toggle', { state: 'on' }, {}, prev(false))).toEqual({ goveeOn: true });
    expect(extractExposedValues('govee.brightness', {}, {}, prev(false))).toEqual({ goveeOn: true });
    expect(extractExposedValues('govee.color', {}, {}, prev(false))).toEqual({ goveeOn: true });
    expect(extractExposedValues('homeassistant.entity', { discreteState: 'on' }, {}, prev(false))).toEqual({ homeassistantOn: true });
    expect(extractExposedValues('homeassistant.entity', { discreteState: 'off' }, {}, prev(true))).toEqual({ homeassistantOn: false });
    expect(extractExposedValues('homeassistant.entity', { rawState: 'on' }, {}, prev(false))).toEqual({ homeassistantOn: true });
    expect(extractExposedValues('homeassistant.light', { discreteState: 'off' }, {}, prev(true))).toEqual({ homeassistantOn: false });
    expect(extractExposedValues('homeassistant.switch', { discreteState: 'on' }, {}, prev(false))).toEqual({ homeassistantOn: true });
    // Fallback to the full state object: cover and climate skip on/off.
    // Both the legacy global and the per-entity variable are published.
    expect(extractExposedValues('homeassistant.entity', { state: { state: 'open' } }, { entityId: 'cover.salon' }, prev(false))).toEqual({ homeassistantOn: true, ha_cover_salon: true });
    expect(extractExposedValues('homeassistant.entity', { state: { state: 'closed' } }, { entityId: 'cover.salon' }, prev(true))).toEqual({ homeassistantOn: false, ha_cover_salon: false });
    expect(extractExposedValues('homeassistant.entity', { state: { state: 'heat' } }, { entityId: 'climate.salon' }, prev(false))).toEqual({ homeassistantOn: true, ha_climate_salon: true });
    expect(extractExposedValues('homeassistant.entity', { state: { state: 'off' } }, { entityId: 'climate.salon' }, prev(true))).toEqual({ homeassistantOn: false, ha_climate_salon: false });
    expect(extractExposedValues('homeassistant.entity', { state: { state: 'unavailable' } }, { entityId: 'climate.salon' }, prev(false))).toBeNull();
    expect(extractExposedValues('homeassistant.entity', { state: { state: '21.5' } }, { entityId: 'sensor.t' }, prev(false))).toBeNull();
  });
  it('7c. HA publishes a per-entity variable plus the legacy global', async () => {
    const { haVarNameFor } = await import('../variables/exposed');
    // Stable, valid names.
    expect(haVarNameFor('light.salon')).toBe('ha_light_salon');
    expect(haVarNameFor('switch.cafetera')).toBe('ha_switch_cafetera');
    expect(haVarNameFor('cover.salon')).toBe('ha_cover_salon');
    expect(haVarNameFor('climate.salon')).toBe('ha_climate_salon');
    expect(haVarNameFor('input_boolean.modo_noche')).toBe('ha_input_boolean_modo_noche');
    // No entity or garbage: legacy only (null).
    expect(haVarNameFor('')).toBeNull();
    expect(haVarNameFor(null)).toBeNull();
    expect(haVarNameFor('...')).toBeNull();
    // Long entities: 40 cap with hash suffix (deterministic and unique).
    const longA = haVarNameFor('light.pasillo_habitacion_principal_del_norte_este_oeste_1')!;
    const longB = haVarNameFor('light.pasillo_habitacion_principal_del_norte_este_oeste_2')!;
    expect(longA.length).toBeLessThanOrEqual(40);
    expect(longB.length).toBeLessThanOrEqual(40);
    expect(haVarNameFor('light.pasillo_habitacion_principal_del_norte_este_oeste_1')).toBe(longA);
    expect(longA).not.toBe(longB);
    // Pinned vector (parity with the web: same FNV-1a algorithm).
    expect(longA).toBe('ha_light_pasillo_habitacion_princ_97b7bc');
    // Publishing includes both keys.
    expect(extractExposedValues('homeassistant.entity', { discreteState: 'on' }, { entityId: 'light.salon' }, prev(false))).toEqual({ homeassistantOn: true, ha_light_salon: true });
    expect(extractExposedValues('homeassistant.entity', { discreteState: 'off' }, { entityId: 'light.salon' }, prev(true))).toEqual({ homeassistantOn: false, ha_light_salon: false });
    expect(extractExposedValues('homeassistant.switch', { discreteState: 'on' }, { entityId: 'switch.cafetera' }, prev(false))).toEqual({ homeassistantOn: true, ha_switch_cafetera: true });
    // No entityId (impossible in practice: the action requires it), legacy only.
    expect(extractExposedValues('homeassistant.entity', { discreteState: 'on' }, {}, prev(false))).toEqual({ homeassistantOn: true });
  });
});

describe('runtime: ActionRunner publishes after executing', () => {
  function makeRunner(): ActionRunner {
    return new ActionRunner({ setActionCallbacks: () => {} } as any);
  }

  /** The DB is shared across this file's tests: start from a clean variable. */
  async function freshBool(store: any, name: string, value: boolean): Promise<void> {
    try { await store.delete(name); } catch { /* did not exist */ }
    store.define({ name, type: 'bool', value });
  }

  it('8. discord.toggle-mute with real mute updates discordMuted', async () => {
    const runner = makeRunner();
    runner.registerAction('discord.toggle-mute', async () => ({ action: 'toggle-mute', transport: 'rpc', mute: true }));
    const r = await runner.executeAction({ type: 'discord.toggle-mute', parameters: {} }, { timestamp: Date.now() } as any);
    expect(r.success).toBe(true);
    expect(runner.getVariableStore().get('discordMuted')?.value).toBe(true);
    runner.dispose();
  });

  it('9. discord hotkey flips the previous value (e.g. mute key flips its icon)', async () => {
    const runner = makeRunner();
    const store = runner.getVariableStore();
    await freshBool(store, 'discordMuted', false);
    runner.registerAction('discord.toggle-mute', async () => ({ action: 'toggle-mute', transport: 'hotkey' }));
    await runner.executeAction({ type: 'discord.toggle-mute', parameters: {} }, { timestamp: Date.now() } as any);
    expect(store.get('discordMuted')?.value).toBe(true);
    await runner.executeAction({ type: 'discord.toggle-mute', parameters: {} }, { timestamp: Date.now() } as any);
    expect(store.get('discordMuted')?.value).toBe(false);
    runner.dispose();
  });

  it('10. obs.stream / obs.record / audio-mixer publish their state', async () => {
    const runner = makeRunner();
    const store = runner.getVariableStore();
    runner.registerAction('obs.stream', async () => ({ action: 'stream', requested: 'toggle', outputActive: true }));
    runner.registerAction('obs.record', async () => ({ action: 'record', requested: 'toggle', outputActive: false }));
    runner.registerAction('audio-mixer.mic-mute', async () => ({ muted: true }));
    await runner.executeAction({ type: 'obs.stream', parameters: {} }, { timestamp: Date.now() } as any);
    await runner.executeAction({ type: 'obs.record', parameters: {} }, { timestamp: Date.now() } as any);
    await runner.executeAction({ type: 'audio-mixer.mic-mute', parameters: {} }, { timestamp: Date.now() } as any);
    expect(store.get('obsStreaming')?.value).toBe(true);
    expect(store.get('obsRecording')?.value).toBe(false);
    expect(store.get('audioMicMuted')?.value).toBe(true);
    runner.dispose();
  });

  it('11. a failure publishes nothing', async () => {
    const runner = makeRunner();
    const store = runner.getVariableStore();
    await freshBool(store, 'discordMuted', false);
    runner.registerAction('discord.toggle-mute', async () => { throw new Error('RPC down'); });
    const r = await runner.executeAction({ type: 'discord.toggle-mute', parameters: {} }, { timestamp: Date.now() } as any);
    expect(r.success).toBe(false);
    expect(store.get('discordMuted')?.value).toBe(false);
    runner.dispose();
  });

  it('12. applyExposedResult ignores unmapped actions', async () => {
    const runner = makeRunner();
    const store = runner.getVariableStore();
    try { await (store as any).delete('shellSentinel'); } catch { /* noop */ }
    await applyExposedResult(store as any, 'shell.exec', { ok: true }, {});
    expect(store.get('shellSentinel')).toBeNull();
    // …and leaves other variables alone
    expect(store.get('discordMuted')?.value).toBe(false);
    runner.dispose();
  });
});
