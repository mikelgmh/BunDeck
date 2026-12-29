/**
 * gaps-small-batch.test.ts — small gaps round: quick-capture verify,
 * dice-shoutout (new) and midi-feedback (midi-osc extension).
 *
 * 1. office-capture (Notion/Todoist quick-capture) is verified to exist
 *    and work: manifest validates, all three handlers are wired and the
 *    pure payload builders behave (no network).
 * 2. dice-shoutout is a new pure-local plugin: dice + countdown +
 *    shoutout text, with no streaming-service calls.
 * 3. midi-feedback extends the existing midi-osc plugin (no duplication):
 *    incoming MIDI note/CC maps to key state + text widget, pure local.
 */
import { describe, it, expect, afterEach, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-gaps-small-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';

import { OfficeCapturePlugin, dailyNoteName, buildNoteEntry, buildTodoistBody, buildNotionChildren } from '../plugins/office-capture.plugin';
import { DiceShoutoutPlugin, rollDice, diceTotal, formatCountdown, buildShoutout } from '../plugins/dice-shoutout.plugin';
import { MidiOscPlugin, normalizeMidiFeedback, midiFeedbackResult } from '../plugins/midi-osc.plugin';

function memContext() {
    const store = new Map<string, string>();
    const logs: Array<{ level: string; message: string }> = [];
    return {
        store,
        logs,
        log: (level: string, message: string) => { logs.push({ level, message }); },
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v); },
        deleteSetting: (k: string) => { store.delete(k); },
    };
}

const noop = { log: (_l: string, _m: string, _meta?: any) => {} };

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP;
    try { await initDatabase(); } catch { /* suite already booted */ }
});

function expectBilingualManifest(manifest: any, id: string) {
    expect(manifest.id).toBe(id);
    expect(manifest.i18n?.es?.name, `${id} needs es name`).toBeDefined();
    expect(manifest.i18n?.en?.name, `${id} needs en name`).toBeDefined();
    expect(manifest.i18n?.es?.description, `${id} needs es description`).toBeDefined();
    expect(manifest.i18n?.en?.description, `${id} needs en description`).toBeDefined();
    for (const action of manifest.actions) {
        expect(action.i18n?.es?.name, `${id}.${action.id} needs es name`).toBeDefined();
        expect(action.i18n?.en?.name, `${id}.${action.id} needs en name`).toBeDefined();
        for (const [key, prop] of Object.entries<any>(action.schema?.properties ?? {})) {
            expect(prop.i18n?.es?.title, `${id}.${action.id}.${key} needs es title`).toBeDefined();
            expect(prop.i18n?.en?.title, `${id}.${action.id}.${key} needs en title`).toBeDefined();
        }
    }
}

// ---------- 1. office-capture: verify (no changes needed) ----------

describe('gaps-small: office-capture already ships notion/todoist capture', () => {
    it('manifest is registered, validates and exposes the three handlers', () => {
        const ids = (getNativeManifests() as any[]).map((m) => m.id);
        expect(ids).toContain('office-capture');
        const plugin = new OfficeCapturePlugin(memContext());
        const manifest = plugin.getManifest();
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.actions.map((a: any) => a.id).sort()).toEqual(['append-note', 'notion-append', 'todoist-add']);
        const handlers = plugin.getActionHandlers();
        for (const a of ['append-note', 'todoist-add', 'notion-append']) expect(handlers.has(a)).toBe(true);
        expectBilingualManifest(manifest, 'office-capture');
    });

    it('daily-note helpers build the file name and the timestamped line', () => {
        expect(dailyNoteName(new Date(2026, 0, 5))).toBe('2026-01-05.md');
        const line = buildNoteEntry('idea', new Date(2026, 0, 5, 9, 7));
        expect(line).toBe('- [09:07] idea\n');
    });

    it('todoist/notion payload builders validate without network', () => {
        expect(() => buildTodoistBody({})).toThrow(/content/);
        expect(() => buildTodoistBody({ content: 'x', priority: 9 })).toThrow(/prioridad|priority/i);
        expect(buildTodoistBody({ content: 'task', dueString: 'tomorrow', priority: 4 })).toEqual(
            expect.objectContaining({ content: 'task', due_string: 'tomorrow', priority: 4 }));
        expect(() => buildNotionChildren('  ')).toThrow(/text/);
        expect(buildNotionChildren('note')).toEqual(expect.objectContaining({ children: expect.any(Array) }));
    });

    it('append-note writes to the vault dir, todoist-add/notion-append use stubbed fetch', async () => {
        const ctx = memContext();
        const plugin = new OfficeCapturePlugin(ctx);
        const handlers = plugin.getActionHandlers();
        const vaultDir = path.join(TMP, 'vault');
        const out = await handlers.get('append-note')!({ text: 'quick idea', vaultDir }, {});
        expect(out.appended).toBe(true);
        expect(fs.readFileSync(out.file, 'utf8')).toContain('quick idea');

        ctx.setSetting('todoistToken', 'tok');
        ctx.setSetting('notionToken', 'ntok');
        ctx.setSetting('notionPageId', 'abc123');
        const seen: string[] = [];
        (globalThis as any).fetch = async (url: string, init: any) => {
            seen.push(String(url));
            if (String(url).includes('todoist')) return new Response(JSON.stringify({ id: 't1' }), { status: 200 });
            return new Response('{}', { status: 200 });
        };
        const task = await handlers.get('todoist-add')!({ content: 'do it' }, {});
        expect(task.taskId).toBe('t1');
        const page = await handlers.get('notion-append')!({ text: 'hello' }, {});
        expect(page.appended).toBe(true);
        expect(seen.some((u) => u.includes('todoist'))).toBe(true);
        expect(seen.some((u) => u.includes('notion'))).toBe(true);
    });
});

// ---------- 2. dice-shoutout: new pure-local plugin ----------

describe('gaps-small: dice-shoutout manifest', () => {
    it('is registered, validates and wires three local actions', () => {
        const ids = (getNativeManifests() as any[]).map((m) => m.id);
        expect(ids).toContain('dice-shoutout');
        const plugin = new DiceShoutoutPlugin(noop);
        const manifest = plugin.getManifest();
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.version).toBe('1.0.0');
        expect(manifest.actions.map((a: any) => a.id).sort()).toEqual(['countdown', 'roll-dice', 'shoutout']);
        expect([...plugin.getActionHandlers().keys()].sort()).toEqual(['countdown', 'roll-dice', 'shoutout']);
        expectBilingualManifest(manifest, 'dice-shoutout');
    });

    it('declares no streaming-service fields (pure local schema)', () => {
        const manifest = new DiceShoutoutPlugin(noop).getManifest();
        const dump = JSON.stringify(manifest.actions).toLowerCase();
        for (const banned of ['twitch', 'kick', 'streamlabs', 'youtube', 'tiktok', 'token']) {
            expect(dump.includes(banned), `schema must not mention ${banned}`).toBe(false);
        }
        expect(manifest.permissions).toEqual([]);
    });
});

describe('gaps-small: dice-shoutout pure helpers', () => {
    it('rollDice respects sides/count and rejects garbage', () => {
        const rolls = rollDice(6, 3, () => 0.5);
        expect(rolls).toEqual([4, 4, 4]);
        expect(diceTotal(rolls)).toBe(12);
        const d20 = rollDice(20, 1, () => 0.99);
        expect(d20[0]).toBeLessThanOrEqual(20);
        expect(() => rollDice(1, 1)).toThrow(/sides/);
        expect(() => rollDice(6, 0)).toThrow(/count/);
        expect(() => rollDice(6, 21)).toThrow(/count/);
    });

    it('formatCountdown renders MM:SS', () => {
        expect(formatCountdown(60)).toBe('01:00');
        expect(formatCountdown(65)).toBe('01:05');
        expect(formatCountdown(5)).toBe('00:05');
    });

    it('buildShoutout spotlights the channel and rejects empties', () => {
        expect(buildShoutout('@some-channel')).toContain('some-channel');
        expect(() => buildShoutout('   ')).toThrow(/targetName/);
    });
});

describe('gaps-small: dice-shoutout handlers', () => {
    it('roll-dice totals inside the range, countdown echoes display, shoutout builds text', async () => {
        const h = new DiceShoutoutPlugin(noop).getActionHandlers();
        const roll = await h.get('roll-dice')!({ sides: 6, count: 2 }, {});
        expect(roll.rolls).toHaveLength(2);
        expect(roll.total).toBeGreaterThanOrEqual(2);
        expect(roll.total).toBeLessThanOrEqual(12);
        await expect(h.get('roll-dice')!({ sides: 1 }, {})).rejects.toThrow(/sides/);
        const cd = await h.get('countdown')!({ duration: 90 }, {});
        expect(cd.display).toBe('01:30');
        expect(cd.endsAt).toBeGreaterThan(Date.now());
        await expect(h.get('countdown')!({})).rejects.toThrow(/duration/);
        await expect(h.get('countdown')!({ duration: 9999 })).rejects.toThrow(/duration/);
        const so = await h.get('shoutout')!({ targetName: '@hero' }, {});
        expect(so.target).toBe('hero');
        expect(so.message).toContain('hero');
        await expect(h.get('shoutout')!({})).rejects.toThrow(/targetName/);
    });
});

// ---------- 3. midi-feedback: midi-osc extension ----------

describe('gaps-small: midi-osc gains bidirectional feedback (no duplicate plugin)', () => {
    it('extends the same midi-osc plugin: 4 actions + last-note widget, still valid', () => {
        const plugin = new MidiOscPlugin(noop);
        const manifest = plugin.getManifest();
        expect(manifest.id).toBe('midi-osc');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.actions.map((a: any) => a.id).sort()).toEqual(['list-ports', 'midi-feedback', 'send-midi', 'send-osc']);
        expect([...plugin.getActionHandlers().keys()].sort()).toEqual(['list-ports', 'midi-feedback', 'send-midi', 'send-osc']);
        const widget = (manifest.widgets ?? []).find((w: any) => w.id === 'midi-last-note');
        expect(widget).toBeDefined();
        expect(widget.sourceAction).toBe('midi-feedback');
        expectBilingualManifest(manifest, 'midi-osc');
        const ids = (getNativeManifests() as any[]).filter((m) => m.id.includes('midi'));
        expect(ids.map((m) => m.id)).toEqual(['midi-osc']);
    });

    it('normalizeMidiFeedback validates events, channels and 7-bit values', () => {
        expect(() => normalizeMidiFeedback({})).toThrow(/note-on, note-off, cc/);
        expect(() => normalizeMidiFeedback({ event: 'note-on', note: 60, channel: 17 })).toThrow(/channel/);
        expect(() => normalizeMidiFeedback({ event: 'note-on' })).toThrow(/note/);
        expect(() => normalizeMidiFeedback({ event: 'cc', control: 7 })).toThrow(/value/);
        expect(() => normalizeMidiFeedback({ event: 'cc', control: 200, value: 1 })).toThrow(/control/);
        const parsed = normalizeMidiFeedback({ event: 'note-on', note: 60, velocity: 100, channel: 2 });
        expect(parsed).toEqual({ event: 'note-on', channel: 2, note: 60, control: null, velocity: 100, value: 100 });
    });

    it('midiFeedbackResult maps note-on to active, note-off/velocity-0 to idle', () => {
        const on = midiFeedbackResult({ event: 'note-on', channel: 1, note: 60, control: null, velocity: 100, value: 100 });
        expect(on.state).toBe('active');
        expect(on.widget.text).toContain('60');
        const off = midiFeedbackResult({ event: 'note-off', channel: 1, note: 60, control: null, velocity: 64, value: 64 });
        expect(off.state).toBe('idle');
        const silent = midiFeedbackResult({ event: 'note-on', channel: 1, note: 60, control: null, velocity: 0, value: 0 });
        expect(silent.state).toBe('idle');
        const cc = midiFeedbackResult({ event: 'cc', channel: 3, note: null, control: 7, velocity: 90, value: 90 });
        expect(cc.state).toBe('active');
        expect(cc.widget.text).toContain('CC 7');
    });

    it('midi-feedback handler returns state + widget text for the key', async () => {
        const h = new MidiOscPlugin(noop).getActionHandlers();
        const on = await h.get('midi-feedback')!({ event: 'note-on', note: 64, velocity: 90 }, {});
        expect(on.state).toBe('active');
        expect(on.label).toContain('64');
        expect(on.widget.text).toContain('64');
        const off = await h.get('midi-feedback')!({ event: 'note-off', note: 64 }, {});
        expect(off.state).toBe('idle');
        const cc = await h.get('midi-feedback')!({ event: 'cc', control: 10, velocity: 55 }, {});
        expect(cc.state).toBe('active');
        expect(cc.value).toBe(55);
        await expect(h.get('midi-feedback')!({ event: 'boom' }, {})).rejects.toThrow(/note-on, note-off, cc/);
    });
});
