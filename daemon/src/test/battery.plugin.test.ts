/**
 * battery.plugin.test.ts — Battery readings (per-OS parsers with an
 * injected command runner) and the pc-vitals sensor picker (stubbed
 * metrics endpoint). Never runs real OS commands, never touches the
 * network or the user's data dir.
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-battery-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';
import { resetVariableStore, getVariableStore } from '../variables/store';

import {
    BatteryPlugin,
    parseWin32Battery,
    parseUpower,
    parsePmset,
    sensorVarName,
    buildSensorCatalog,
    type CommandRunner,
} from '../plugins/battery.plugin';

function memContext() {
    const logs: Array<{ level: string; message: string }> = [];
    return {
        logs,
        log: (level: string, message: string) => { logs.push({ level, message }); },
        getSetting: (_k: string) => null,
        setSetting: (_k: string, _v: string) => {},
    };
}

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP;
    try { await initDatabase(); } catch { /* suite already booted */ }
});

beforeEach(() => {
    try { resetVariableStore(); } catch { /* shared mock */ }
});

// ---------- pure parsers ----------

describe('battery: pure parsers', () => {
    it('parses Win32_Battery CIM JSON (object and array forms)', () => {
        expect(parseWin32Battery('{"EstimatedChargePercent":84,"BatteryStatus":1,"EstimatedRunTime":125}'))
            .toEqual({ percent: 84, charging: false, plugged: false, etaMin: 125 });
        expect(parseWin32Battery('{"EstimatedChargePercent":41,"BatteryStatus":6,"EstimatedRunTime":71582788}'))
            .toEqual({ percent: 41, charging: true, plugged: true, etaMin: null });
        expect(parseWin32Battery('[{"EstimatedChargePercent":100,"BatteryStatus":3,"EstimatedRunTime":-1}]'))
            .toEqual({ percent: 100, charging: false, plugged: true, etaMin: null });
        expect(parseWin32Battery('')).toBeNull();
        expect(parseWin32Battery('not json')).toBeNull();
        expect(parseWin32Battery('{"BatteryStatus":1}')).toBeNull();
    });

    it('parses upower output', () => {
        const discharging = [
            '  native-path:          BAT0',
            '  state:               discharging',
            '  percentage:          73%',
            '  time to empty:       2.5 hours',
        ].join('\n');
        expect(parseUpower(discharging)).toEqual({ percent: 73, charging: false, plugged: false, etaMin: 150 });
        const charging = 'state: charging\npercentage: 20%\ntime to full: 45 minutes';
        expect(parseUpower(charging)).toEqual({ percent: 20, charging: true, plugged: true, etaMin: 45 });
        expect(parseUpower('no battery here')).toBeNull();
    });

    it('parses pmset output (battery and AC)', () => {
        const onBattery = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123) 84%; discharging; 2:05 remaining present: true";
        expect(parsePmset(onBattery)).toEqual({ percent: 84, charging: false, plugged: false, etaMin: 125 });
        const onAc = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123) 41%; charging; (no estimate) present: true";
        expect(parsePmset(onAc)).toEqual({ percent: 41, charging: true, plugged: true, etaMin: null });
        const full = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123) 100%; charged; 0:00 remaining present: true";
        expect(parsePmset(full)).toEqual({ percent: 100, charging: false, plugged: true, etaMin: 0 });
        expect(parsePmset('No batteries available')).toBeNull();
    });

    it('builds the pc-vitals sensor catalog and variable names', () => {
        const catalog = buildSensorCatalog({
            cpu: { usage: 42.5, temperature: 55 },
            ram: { usage: 71.2, used: 11.4 },
            gpu: { usage: null, temperature: 48 },
            fans: [{ name: 'CPU Fan', value: 1200 }],
            voltages: [{ name: '+12V', value: 12.1 }],
            sources: { cpuTemp: 'lhm' },
        });
        const ids = catalog.map((s) => s.id);
        for (const id of ['cpu.usage', 'cpu.temp', 'gpu.usage', 'gpu.temp', 'ram.usage', 'ram.used', 'fan.0', 'voltage.0']) {
            expect(ids).toContain(id);
        }
        expect(catalog.find((s) => s.id === 'gpu.usage')?.available).toBe(false);
        expect(catalog.find((s) => s.id === 'cpu.temp')).toMatchObject({ value: 55, available: true, source: 'lhm' });
        expect(sensorVarName('cpu.temp')).toBe('sensors_cpu_temp');
        expect(sensorVarName('fan.0')).toBe('sensors_fan_0');
    });
});

// ---------- registration ----------

describe('battery: registration', () => {
    it('manifest is registered and valid', () => {
        const manifests = getNativeManifests() as any[];
        expect(manifests.map((m) => m.id)).toContain('battery');
        const manifest = manifests.find((m) => m.id === 'battery');
        expect(validateManifest(manifest).errors).toEqual([]);
        const plugin = new BatteryPlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['status', 'sensor', 'sensor-list']) expect(handlers.has(a)).toBe(true);
        const sensor = plugin.getManifest().actions.find((a: any) => a.id === 'sensor');
        expect(sensor.optionsFrom).toMatchObject({ field: 'sensor', sourceAction: 'sensor-list' });
        expect(() => plugin.dispose()).not.toThrow();
    });
});

// ---------- handlers with injected runner ----------

function ok(stdout: string) {
    return { stdout, stderr: '', exitCode: 0 };
}

describe('battery: actions', () => {
    it('status on Windows publishes battery_level/battery_charging', async () => {
        const run: CommandRunner = async (cmd) => {
            expect(cmd[0]).toBe('powershell.exe');
            expect(cmd.join(' ')).toContain('Win32_Battery');
            return ok('{"EstimatedChargePercent":66,"BatteryStatus":6,"EstimatedRunTime":-2}');
        };
        const plugin = new BatteryPlugin(memContext(), { run, platform: 'win32' });
        const res = await plugin.getActionHandlers().get('status')!({}, {});
        expect(res).toMatchObject({ success: true, percent: 66, charging: true, plugged: true, state: 'charging', monitored: true });
        expect(getVariableStore().get('battery_level')?.value).toBe(66);
        expect(getVariableStore().get('battery_charging')?.value).toBe(true);
    });

    it('status on Linux walks upower devices', async () => {
        const tried: string[] = [];
        const run: CommandRunner = async (cmd) => {
            tried.push(cmd[2] ?? '');
            if ((cmd[2] ?? '').includes('BAT0')) return { stdout: '', stderr: 'no such device', exitCode: 1 };
            return ok('state: discharging\npercentage: 38%\ntime to empty: 1.5 hours');
        };
        const plugin = new BatteryPlugin(memContext(), { run, platform: 'linux' });
        const res = await plugin.getActionHandlers().get('status')!({}, {});
        expect(res).toMatchObject({ percent: 38, charging: false, plugged: false, etaMin: 90, state: 'discharging' });
        expect(tried.length).toBe(2);
    });

    it('status on macOS uses pmset', async () => {
        const run: CommandRunner = async (cmd) => {
            expect(cmd).toEqual(['pmset', '-g', 'batt']);
            return ok("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1) 92%; charged; 0:00 remaining present: true");
        };
        const plugin = new BatteryPlugin(memContext(), { run, platform: 'darwin' });
        const res = await plugin.getActionHandlers().get('status')!({}, {});
        expect(res).toMatchObject({ percent: 92, plugged: true, state: 'full', source: 'pmset' });
    });

    it('no battery anywhere -> actionable error, never a crash', async () => {
        const winPlugin = new BatteryPlugin(memContext(), { run: async () => ok(''), platform: 'win32' });
        await expect(winPlugin.getActionHandlers().get('status')!({}, {}))
            .rejects.toThrow(/Sin batería detectada/);
        const linuxPlugin = new BatteryPlugin(memContext(), {
            run: async () => { throw new Error('spawn upower ENOENT'); },
            platform: 'linux',
        });
        await expect(linuxPlugin.getActionHandlers().get('status')!({}, {}))
            .rejects.toThrow(/Sin batería detectada/);
        const oddPlugin = new BatteryPlugin(memContext(), { run: async () => ok(''), platform: 'freebsd' });
        await expect(oddPlugin.getActionHandlers().get('status')!({}, {}))
            .rejects.toThrow(/Sin batería detectada/);
    });

    it('sensor returns the picked value and publishes sensors_<id>', async () => {
        const plugin = new BatteryPlugin(memContext(), {
            fetchMetrics: async () => ({ cpu: { usage: 31.5, temperature: 61 }, ram: { usage: 50 }, gpu: {}, fans: [], voltages: [] }),
        });
        const res = await plugin.getActionHandlers().get('sensor')!({ sensor: 'cpu.temp' }, {});
        expect(res).toMatchObject({ sensor: 'cpu.temp', value: 61, unit: '°C', available: true });
        expect(getVariableStore().get('sensors_cpu_temp')?.value).toBe(61);
    });

    it('sensor without value degrades honestly; unknown sensor lists the catalog', async () => {
        try { await getVariableStore().delete('sensors_cpu_temp'); } catch { /* did not exist */ }
        const plugin = new BatteryPlugin(memContext(), {
            fetchMetrics: async () => ({ cpu: { usage: 10, temperature: null }, ram: {}, gpu: {}, fans: [], voltages: [] }),
        });
        const res = await plugin.getActionHandlers().get('sensor')!({ sensor: 'cpu.temp' }, {});
        expect(res).toMatchObject({ sensor: 'cpu.temp', available: false, monitored: false });
        expect(String(res.reason)).toMatch(/sin valor/i);
        expect(getVariableStore().get('sensors_cpu_temp')).toBeNull();
        await expect(plugin.getActionHandlers().get('sensor')!({ sensor: 'nope' }, {}))
            .rejects.toThrow(/cpu\.temp/);
        await expect(plugin.getActionHandlers().get('sensor')!({}, {}))
            .rejects.toThrow(/requiere el parámetro "sensor"/);
    });

    it('sensor-list offers only available sensors as options', async () => {
        const plugin = new BatteryPlugin(memContext(), {
            fetchMetrics: async () => ({ cpu: { usage: 10, temperature: null }, ram: { usage: 44 }, gpu: {}, fans: [{ name: 'F', value: 900 }], voltages: [] }),
        });
        const res = await plugin.getActionHandlers().get('sensor-list')!({}, {});
        const values = res.options.map((o: any) => o.value);
        expect(values).toContain('cpu.usage');
        expect(values).toContain('fan.0');
        expect(values).not.toContain('cpu.temp'); // unavailable -> not in picker
        expect(res.sensors.map((s: any) => s.id)).toContain('cpu.temp'); // full catalog still listed
    });
});
