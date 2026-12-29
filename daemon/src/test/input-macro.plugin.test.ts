/**
 * input-macro.plugin.test.ts — plugin actions with a mocked replay sink.
 * Hooks are never loaded here: the mock player stands in for SendInput /
 * xdotool / osascript, and record-event stands in for the launcher hook.
 */
import { describe, it, expect } from 'bun:test';
import { InputMacroPlugin, type MacroEventPlayer } from '../plugins/input-macro.plugin';
import type { InputMacroEvent } from '../input-macro/types';

function makeSettings() {
  const map = new Map<string, string>();
  return {
    getSetting: (k: string) => (map.has(k) ? map.get(k)! : null),
    setSetting: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makePlugin(player?: MacroEventPlayer) {
  const logs: Array<{ level: string; message: string }> = [];
  const plugin = new InputMacroPlugin(
    {
      log: (level: string, message: string) => {
        logs.push({ level, message });
      },
      ...makeSettings(),
    },
    player ? { player } : {},
  );
  return { plugin, logs, handlers: plugin.getActionHandlers() };
}

function recordingEvents(): InputMacroEvent[] {
  return [
    { kind: 'key-down', key: 'a', dtMs: 0 },
    { kind: 'key-down', key: 'b', dtMs: 5 },
    { kind: 'mouse-move', x: 10, y: 20, dtMs: 5 },
  ];
}

describe('InputMacroPlugin manifest', () => {
  it('exposes the input-macro id with play speed/repetitions schema', () => {
    const { plugin } = makePlugin();
    const manifest = plugin.getManifest();
    expect(manifest.id).toBe('input-macro');
    expect(manifest.version).toBe('1.0.0');
    const ids = manifest.actions.map((a: any) => a.id);
    for (const id of ['record-start', 'record-stop', 'record-event', 'play', 'stop', 'list', 'rename', 'delete']) {
      expect(ids).toContain(id);
    }
    const play = manifest.actions.find((a: any) => a.id === 'play');
    expect(play.schema.required).toContain('macroId');
    expect(play.schema.properties.speed.default).toBe(1);
    expect(play.schema.properties.repetitions.maximum).toBe(100);
  });

  it('every action has es+en name and description', () => {
    const { plugin } = makePlugin();
    const missing: string[] = [];
    for (const a of plugin.getManifest().actions as any[]) {
      if (!a?.i18n?.es?.name || !a?.i18n?.es?.description) missing.push(`${a?.id}:es`);
      if (!a?.i18n?.en?.name || !a?.i18n?.en?.description) missing.push(`${a?.id}:en`);
    }
    expect(missing).toEqual([]);
  });
});

describe('record flow', () => {
  it('records injected events and saves the macro', async () => {
    const { handlers } = makePlugin();
    await handlers.get('record-start')!({ name: 'demo' }, {});
    for (const e of recordingEvents()) {
      await handlers.get('record-event')!({ event: e }, {});
    }
    const out = await handlers.get('record-stop')!({}, {});
    expect(out.macro.eventCount).toBe(3);
    expect(out.macro.name).toBe('demo');
    const list = await handlers.get('list')!({}, {});
    expect(list.macros).toHaveLength(1);
    expect(list.recording.recording).toBe(false);
    expect(list.capabilities.platform).toBe(process.platform);
  });

  it('warns on empty recordings instead of failing', async () => {
    const { handlers } = makePlugin();
    await handlers.get('record-start')!({ name: 'empty' }, {});
    const out = await handlers.get('record-stop')!({}, {});
    expect(out.macro.eventCount).toBe(0);
    expect(typeof out.warning).toBe('string');
  });

  it('stopping without a session is a clear error, not a crash', async () => {
    const { handlers } = makePlugin();
    await expect(handlers.get('record-stop')!({}, {})).rejects.toThrow(/No recording/);
  });

  it('record-event without a session is a clear error', async () => {
    const { handlers } = makePlugin();
    await expect(handlers.get('record-event')!({ event: recordingEvents()[0] }, {})).rejects.toThrow(
      /No recording/,
    );
  });
});

describe('replay flow (mocked sink)', () => {
  async function recordOne(handlers: Map<string, any>, name: string): Promise<string> {
    await handlers.get('record-start')!({ name }, {});
    for (const e of recordingEvents()) {
      await handlers.get('record-event')!({ event: { ...e } }, {});
    }
    const out = await handlers.get('record-stop')!({}, {});
    return out.macro.id as string;
  }

  it('replays every event, honouring repetitions', async () => {
    const seen: InputMacroEvent[] = [];
    const { handlers } = makePlugin({ playEvent: async (e) => void seen.push(e) });
    const id = await recordOne(handlers, 'rep');
    const out = await handlers.get('play')!({ macroId: id, speed: 4, repetitions: 3 }, {});
    expect(out.playedEvents).toBe(9);
    expect(out.totalEvents).toBe(9);
    expect(out.stopped).toBe(false);
    expect(out.speed).toBe(4);
    expect(out.repetitions).toBe(3);
    expect(seen.map((e) => e.kind)).toEqual([
      'key-down', 'key-down', 'mouse-move',
      'key-down', 'key-down', 'mouse-move',
      'key-down', 'key-down', 'mouse-move',
    ]);
  });

  it('clamps speed and repetitions', async () => {
    const seen: InputMacroEvent[] = [];
    const { handlers } = makePlugin({ playEvent: async (e) => void seen.push(e) });
    const id = await recordOne(handlers, 'clamp');
    const out = await handlers.get('play')!({ macroId: id, speed: 999, repetitions: 0 }, {});
    expect(out.speed).toBe(4);
    expect(out.repetitions).toBe(1);
    expect(seen).toHaveLength(3);
  });

  it('missing or unknown macros fail with clear errors', async () => {
    const { handlers } = makePlugin();
    await expect(handlers.get('play')!({}, {})).rejects.toThrow(/macroId/);
    await expect(handlers.get('play')!({ macroId: 'm_missing' }, {})).rejects.toThrow(/not found/);
  });

  it('stopping mid-replay reports partial progress', async () => {
    const { plugin, handlers } = makePlugin({
      playEvent: async () => {
        await new Promise((r) => setTimeout(r, 5));
      },
    });
    const id = await recordOne(handlers, 'long');
    const playing = handlers.get('play')!({ macroId: id, speed: 0.25, repetitions: 10 }, {});
    await new Promise((r) => setTimeout(r, 30));
    const stopped = await handlers.get('stop')!({}, {});
    expect(stopped.stopped).toBe(true);
    const out = await playing;
    expect(out.stopped).toBe(true);
    expect(out.playedEvents).toBeLessThan(out.totalEvents);
    plugin.dispose();
  });

  it('stop with no playback reports stopped:false', async () => {
    const { handlers } = makePlugin();
    expect(await handlers.get('stop')!({}, {})).toEqual({ stopped: false });
  });
});

describe('library management', () => {
  it('renames and deletes macros', async () => {
    const { handlers } = makePlugin();
    await handlers.get('record-start')!({ name: 'old' }, {});
    await handlers.get('record-event')!({ event: recordingEvents()[0] }, {});
    const { macro } = await handlers.get('record-stop')!({}, {});
    const renamed = await handlers.get('rename')!({ macroId: macro.id, name: 'new name' }, {});
    expect(renamed.macro.name).toBe('new name');
    await expect(handlers.get('rename')!({ macroId: macro.id, name: '' }, {})).rejects.toThrow(/name/);
    const deleted = await handlers.get('delete')!({ macroId: macro.id }, {});
    expect(deleted).toEqual({ deleted: true, macroId: macro.id });
    await expect(handlers.get('delete')!({ macroId: macro.id }, {})).rejects.toThrow(/not found/);
  });

  it('persists macros across plugin instances via settings', async () => {
    const settings = makeSettings();
    const logs: Array<{ level: string; message: string }> = [];
    const first = new InputMacroPlugin(
      { log: (l: string, m: string) => void logs.push({ level: l, message: m }), ...settings },
    );
    const h1 = first.getActionHandlers();
    await h1.get('record-start')!({ name: 'kept' }, {});
    await h1.get('record-event')!({ event: recordingEvents()[0] }, {});
    await h1.get('record-stop')!({}, {});
    const second = new InputMacroPlugin(
      { log: () => {}, ...settings },
    );
    const list = await second.getActionHandlers().get('list')!({}, {});
    expect(list.macros).toHaveLength(1);
    expect(list.macros[0].name).toBe('kept');
  });

  it('dispose never throws', () => {
    const { plugin } = makePlugin();
    expect(() => plugin.dispose()).not.toThrow();
  });
});
