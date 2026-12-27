/**
 * variable-type-sync.test.ts — the type travels with the value (action → WS → web).
 *
 * Regression of the real case: pressing discord mute/unmute published
 * `discordMuted` with no type in the `variable.changed` payload; the web stored
 * it as text ('true') and the `discordMuted == true` condition
 * never matched ('true' == true is false). Also, with a bare-name
 * condition, the textual 'false' is truthy and the look never
 * returned to base.
 *
 * Covers (daemon side):
 *  1. applyExposedResult leaves a bool in the store and the WS broadcast carries type.
 *  2. Repeating the same value does not re-emit (no spam).
 *  3. The optimistic toggle inverts the previous value keeping bool.
 *  4. Documents why the type matters in `==` (daemon eval).
 *
 * Works with the real DB (isolated run: initDatabase in tmp) and with the
 * shared mock (full suite).
 */
import { describe, it, expect, beforeAll, beforeEach } from 'bun:test';
import { join } from 'path';
import { tmpdir } from 'os';
import { DatabaseService, initDatabase } from '../db';
import { VariableStore, resetVariableStore } from '../variables/store';
import { applyExposedResult } from '../variables/exposed';
import { ev } from '../variables/expressions';

function makeStore(): VariableStore {
  return new VariableStore(new DatabaseService());
}

function captureBroadcast() {
  const sent: Array<[string, any, string?]> = [];
  (globalThis as any).__bundeckWs = {
    broadcast: (e: string, p: any, t?: string) => sent.push([e, p, t]),
  };
  return {
    sent,
    done() {
      delete (globalThis as any).__bundeckWs;
    },
  };
}

beforeAll(async () => {
  try {
    process.env.BUNDECK_DATA_DIR = join(tmpdir(), `bundeck-test-vartype-${process.pid}`);
    await initDatabase();
  } catch { /* full suite: the shared mock governs */ }
});

beforeEach(async () => {
  resetVariableStore();
  // Hermetic: the full suite shares process/DB and another file may
  // have left discordMuted=true; uncleared, test 1 sees "same value"
  // and does not re-emit (only fails in the full suite).
  try { await makeStore().delete('discordMuted'); } catch { /* noop */ }
});

describe('tipo acción → WS → web', () => {
  it('1. discordMuted llega al broadcast con type bool y valor bool', async () => {
    const cap = captureBroadcast();
    try {
      const store = makeStore();
      await applyExposedResult(store as any, 'discord.toggle-mute', { mute: true }, {});
      const def = store.get('discordMuted');
      expect(def?.value).toBe(true);
      expect(def?.type).toBe('bool');
      const changed = cap.sent.filter(([e]) => e === 'variable.changed');
      expect(changed.length).toBe(1);
      expect(changed[0][2]).toBe('variables');
      expect(changed[0][1]).toMatchObject({ name: 'discordMuted', value: true, type: 'bool' });
    } finally {
      cap.done();
    }
  });

  it('2. repetir el mismo valor no reemite (sin spam de WS)', async () => {
    const cap = captureBroadcast();
    try {
      const store = makeStore();
      await applyExposedResult(store as any, 'discord.toggle-mute', { mute: true }, {});
      const n = cap.sent.filter(([e]) => e === 'variable.changed').length;
      await applyExposedResult(store as any, 'discord.toggle-mute', { mute: true }, {});
      expect(cap.sent.filter(([e]) => e === 'variable.changed').length).toBe(n);
    } finally {
      cap.done();
    }
  });

  it('3. el toggle optimista (sin estado real) invierte el previo en bool', async () => {
    const cap = captureBroadcast();
    try {
      const store = makeStore();
      await store.set('discordMuted', false, { type: 'bool', source: 'test' });
      cap.sent.length = 0;
      // Result with no `mute`: the action could not read the real state.
      await applyExposedResult(store as any, 'discord.toggle-mute', {}, {});
      expect(store.get('discordMuted')?.value).toBe(true);
      expect(store.get('discordMuted')?.type).toBe('bool');
      expect(cap.sent.filter(([e]) => e === 'variable.changed').length).toBe(1);
    } finally {
      cap.done();
    }
  });

  it('4. con texto, `x == true` no matchea (por eso el tipo es crítico)', () => {
    // What used to happen: the web stored 'true' (string) and the condition
    // `discordMuted == true` evaluated 'true' == true → false. Always.
    expect(ev('x == true', { x: 'true' } as any)).toBe(false);
    expect(ev('x == true', { x: true } as any)).toBe(true);
  });
});
