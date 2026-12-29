/**
 * input-macro.test.ts — pure unit tests for types, capabilities and store.
 * No native hooks, no database, no timers beyond short auto-stop guards.
 */
import { describe, it, expect } from 'bun:test';
import {
  buildPlaybackPlan,
  clampRepetitions,
  clampSpeed,
  createMacro,
  estimatePassMs,
  generateMacroId,
  normalizeEvent,
  normalizeName,
  normalizePlayParams,
} from '../input-macro/types';
import {
  describeInputMacroCapabilities,
  probeInputMacroCapabilities,
} from '../input-macro/capabilities';
import { InputMacroLibrary } from '../input-macro/store';

describe('play params', () => {
  it('requires macroId', () => {
    expect(() => normalizePlayParams({})).toThrow(/macroId/);
    expect(() => normalizePlayParams({ macroId: '  ' })).toThrow(/macroId/);
  });

  it('applies defaults and trims outputId', () => {
    const p = normalizePlayParams({ macroId: 'm_1' });
    expect(p).toEqual({ macroId: 'm_1', speed: 1, repetitions: 1, outputId: null });
    expect(normalizePlayParams({ macroId: 'm_1', outputId: '  ' }).outputId).toBeNull();
    expect(normalizePlayParams({ macroId: 'm_1', outputId: 'deck-2' }).outputId).toBe('deck-2');
  });

  it('clamps speed and repetitions', () => {
    expect(clampSpeed(0)).toBe(0.25);
    expect(clampSpeed(99)).toBe(4);
    expect(clampSpeed(Number.NaN)).toBe(1);
    expect(clampSpeed('fast')).toBe(1);
    expect(clampRepetitions(0)).toBe(1);
    expect(clampRepetitions(1000)).toBe(100);
    expect(clampRepetitions(2.9)).toBe(2);
  });

  it('normalizes display names', () => {
    expect(normalizeName('  hello   world  ', 'fb')).toBe('hello world');
    expect(normalizeName('', 'fb')).toBe('fb');
    expect(normalizeName('x'.repeat(200), 'fb')).toHaveLength(80);
  });
});

describe('events', () => {
  it('accepts key and mouse events, clamps dtMs', () => {
    expect(normalizeEvent({ kind: 'key-down', key: 'a', dtMs: 120 })?.dtMs).toBe(120);
    expect(normalizeEvent({ kind: 'key-down', key: 'a', dtMs: 999_999 })?.dtMs).toBe(60_000);
    expect(normalizeEvent({ kind: 'mouse-move', x: 1.9, y: 2.1, dtMs: -5 })).toEqual({
      kind: 'mouse-move', dtMs: 0, x: 1, y: 2,
    });
    expect(normalizeEvent({ kind: 'wheel', deltaY: -3, dtMs: 10 })?.deltaY).toBe(-3);
  });

  it('rejects unknown shapes without throwing', () => {
    expect(normalizeEvent(null)).toBeNull();
    expect(normalizeEvent({ kind: 'nope' })).toBeNull();
    expect(normalizeEvent({ kind: 'key-down' })).toBeNull();
    expect(normalizeEvent({ kind: 'key-down', key: '   ' })).toBeNull();
  });

  it('normalizes mouse buttons', () => {
    expect(normalizeEvent({ kind: 'mouse-down', button: 'RIGHT', dtMs: 0 })?.button).toBe('right');
    expect(normalizeEvent({ kind: 'mouse-down', button: 'side', dtMs: 0 })?.button).toBe('left');
  });
});

describe('playback plan', () => {
  const macro = createMacro('m_1', 'demo', [
    { kind: 'key-down', key: 'a', dtMs: 0 },
    { kind: 'key-down', key: 'b', dtMs: 100 },
  ]);

  it('scales delays by speed and repeats passes', () => {
    const plan = buildPlaybackPlan(macro, 2, 2);
    expect(plan).toHaveLength(4);
    expect(plan.map((s) => s.waitMs)).toEqual([0, 50, 0, 50]);
  });

  it('estimates one pass duration', () => {
    expect(estimatePassMs(macro, 2)).toBe(50);
  });

  it('generates unique ids', () => {
    expect(generateMacroId()).not.toBe(generateMacroId());
  });
});

describe('capabilities', () => {
  it('windows: sendinput replay, launcher-hook record', () => {
    const c = describeInputMacroCapabilities('win32');
    expect(c.canRecord).toBe(true);
    expect(c.canPlay).toBe(true);
    expect(c.playBackend).toBe('sendinput');
    expect(c.needsPermission).toBe(false);
  });

  it('linux: xdotool replay, launcher-hook record', () => {
    const c = describeInputMacroCapabilities('linux');
    expect(c.canRecord).toBe(true);
    expect(c.canPlay).toBe(true);
    expect(c.playBackend).toBe('xdotool');
  });

  it('macos: osascript replay, accessibility permission documented', () => {
    const c = describeInputMacroCapabilities('darwin');
    expect(c.canRecord).toBe(true);
    expect(c.canPlay).toBe(true);
    expect(c.needsPermission).toBe(true);
    expect(c.recordHint).toMatch(/Accessibility/);
  });

  it('unknown OS: explicit graceful errors', () => {
    const c = describeInputMacroCapabilities('freebsd');
    expect(c.canRecord).toBe(false);
    expect(c.canPlay).toBe(false);
    expect(c.recordHint.length).toBeGreaterThan(0);
    expect(c.playHint.length).toBeGreaterThan(0);
  });

  it('probe degrades gracefully when tools are missing (linux)', async () => {
    const c = await probeInputMacroCapabilities('linux', async () => {
      throw new Error('not found');
    });
    expect(c.canPlay).toBe(false);
    expect(c.playHint).toMatch(/xdotool/);
  });

  it('probe never hangs on a stuck prober', async () => {
    const c = await probeInputMacroCapabilities('linux', () => new Promise(() => {}), 20);
    expect(c.canPlay).toBe(false);
    expect(c.playBackend).toBe('missing');
  });

  it('probe without prober returns the static matrix', async () => {
    const c = await probeInputMacroCapabilities('win32', null);
    expect(c.canPlay).toBe(true);
  });
});

describe('library', () => {
  it('records, renames and deletes', () => {
    const lib = new InputMacroLibrary(null);
    const started = lib.startRecording('demo');
    expect(started.recording).toBe(true);
    expect(lib.inject({ kind: 'key-down', key: 'a' })).toBe(true);
    expect(lib.inject({ kind: 'key-up', key: 'a' })).toBe(true);
    expect(lib.inject({ kind: 'bogus' })).toBe(false);
    const macro = lib.stopRecording();
    expect(macro.events).toHaveLength(2);
    expect(macro.events[0].dtMs).toBe(0);
    expect(lib.list()).toHaveLength(1);
    expect(lib.rename(macro.id, 'renamed').name).toBe('renamed');
    expect(lib.remove(macro.id)).toBe(true);
    expect(lib.remove(macro.id)).toBe(false);
  });

  it('rejects a second concurrent recording', () => {
    const lib = new InputMacroLibrary(null);
    lib.startRecording('one');
    expect(() => lib.startRecording('two')).toThrow(/already in progress/);
    lib.cancelRecording();
    expect(lib.status().recording).toBe(false);
  });

  it('stop without a session throws a clear error', () => {
    expect(() => new InputMacroLibrary(null).stopRecording()).toThrow(/No recording/);
  });

  it('ignores injections without a session', () => {
    expect(new InputMacroLibrary(null).inject({ kind: 'key-down', key: 'a' })).toBe(false);
  });

  it('persists through the injected adapter', () => {
    let saved: string | null = null;
    const persistence = {
      load: () => (saved ? JSON.parse(saved) : null),
      save: (macros: unknown) => {
        saved = JSON.stringify(macros);
      },
    };
    const first = new InputMacroLibrary(persistence);
    first.startRecording('kept');
    first.inject({ kind: 'key-down', key: 'x' });
    first.stopRecording();
    const second = new InputMacroLibrary(persistence);
    expect(second.list()).toHaveLength(1);
    expect(second.list()[0].name).toBe('kept');
  });
});
