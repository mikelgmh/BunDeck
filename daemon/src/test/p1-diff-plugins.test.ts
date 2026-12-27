/**
 * p1-diff-plugins.test.ts — P1 differentiation batch:
 * presenter, office-capture, streaming-extra, keylight,
 * mqtt-generic, docker-dev, launchers-extra, ai-quick.
 * Pure helpers, manifest validity and handler wiring (no network).
 */
import { describe, it, expect, afterEach, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-p1diff-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';

import { PresenterPlugin, resolvePresenterKey, resolvePresenterApp, formatElapsed } from '../plugins/presenter.plugin';
import { OfficeCapturePlugin, dailyNoteName, buildNoteEntry, buildTodoistBody, buildNotionChildren } from '../plugins/office-capture.plugin';
import { StreamingExtraPlugin, tiktokLiveUrl, parseKickChannel, buildStreamlabsBody } from '../plugins/streaming-extra.plugin';
import { KeylightPlugin, kelvinToElgato, elgatoToKelvin, buildLightsBody, parseLightsStatus } from '../plugins/keylight.plugin';
import { MqttGenericPlugin, encodeConnect, encodePublish, encodeSubscribe, readPacket, decodePublish, resolveMqttTarget, DISCONNECT_PACKET } from '../plugins/mqtt-generic.plugin';
import { DockerDevPlugin, buildDockerArgs, buildComposeArgs, buildDispatchRequest, buildSshArgs } from '../plugins/docker-dev.plugin';
import { LaunchersExtraPlugin, resolveLauncher, buildEpicUri, buildGogArgs, buildXboxTarget, buildLauncherHome } from '../plugins/launchers-extra.plugin';
import { AiQuickPlugin, splitSentences, extractiveSummarize, buildTranslateBody, buildChatBody } from '../plugins/ai-quick.plugin';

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

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP;
    try { await initDatabase(); } catch { /* suite already booted */ }
});

function stubFetch(handler: (url: string, init: any) => { status: number; json?: any; text?: string }) {
    const seen: Array<{ url: string; init: any }> = [];
    (globalThis as any).fetch = async (url: string, init: any) => {
        seen.push({ url, init });
        const res = handler(url, init);
        const body = res.json !== undefined ? JSON.stringify(res.json) : (res.text ?? '');
        return new Response(body, { status: res.status, headers: { 'Content-Type': 'application/json' } });
    };
    return seen;
}

// ---------- registration ----------

describe('p1-diff: registration', () => {
    it('los 8 manifiestos están en getNativeManifests y validan', () => {
        const ids = (getNativeManifests() as any[]).map((m) => m.id);
        for (const id of ['presenter', 'office-capture', 'streaming-extra', 'keylight', 'mqtt-generic', 'docker-dev', 'launchers-extra', 'ai-quick']) {
            expect(ids).toContain(id);
        }
        for (const m of getNativeManifests() as any[]) {
            if (['presenter', 'office-capture', 'streaming-extra', 'keylight', 'mqtt-generic', 'docker-dev', 'launchers-extra', 'ai-quick'].includes(m.id)) {
                expect({ id: m.id, errors: validateManifest(m).errors }).toEqual({ id: m.id, errors: [] });
            }
        }
    });

    it('cada plugin expone handlers para todas sus acciones', () => {
        const ctx = memContext();
        const cases: Array<[any, string[]]> = [
            [new PresenterPlugin(ctx), ['next', 'previous', 'start-show', 'end-show', 'blank', 'timer-start', 'timer-status', 'open-file']],
            [new OfficeCapturePlugin(ctx), ['append-note', 'todoist-add', 'notion-append']],
            [new StreamingExtraPlugin(ctx), ['kick-status', 'streamlabs-alert', 'tiktok-open']],
            [new KeylightPlugin(ctx), ['power', 'brightness', 'temperature', 'preset', 'status']],
            [new MqttGenericPlugin(ctx), ['publish', 'subscribe-once']],
            [new DockerDevPlugin(ctx), ['container', 'compose', 'github-dispatch', 'ssh-run']],
            [new LaunchersExtraPlugin(ctx), ['launch', 'open-app']],
            [new AiQuickPlugin(ctx), ['translate', 'summarize', 'llm-prompt']],
        ];
        for (const [plugin, actions] of cases) {
            const handlers = plugin.getActionHandlers();
            for (const a of actions) expect(handlers.has(a)).toBe(true);
            expect(plugin.getManifest().actions.map((a: any) => a.id).sort()).toEqual(actions.sort());
            expect(() => plugin.dispose()).not.toThrow();
        }
    });
});

// ---------- presenter ----------

describe('p1-diff: presenter', () => {
    it('resuelve teclas y apps, rechaza lo inválido', () => {
        expect(resolvePresenterKey('next').win).toBe('{RIGHT}');
        expect(resolvePresenterKey('previous').linux).toBe('Left');
        expect(() => resolvePresenterKey('volar')).toThrow(/no válido/);
        expect(resolvePresenterApp('slides')).toBe('slides');
        expect(() => resolvePresenterApp('netflix')).toThrow(/no válida/);
    });

    it('formatea el cronómetro', () => {
        expect(formatElapsed(0)).toBe('0:00');
        expect(formatElapsed(65_000)).toBe('1:05');
        expect(formatElapsed(3_661_000)).toBe('1:01:01');
    });

    it('timer-start guarda y timer-status lee sin teclas reales', async () => {
        class Fake extends PresenterPlugin {
            protected async sendKey(command: string) { return { fake: command }; }
            protected async open() { /* noop */ }
        }
        const plugin = new Fake(memContext());
        const started = await plugin.getActionHandlers().get('timer-start')!({}, {});
        expect(started.elapsed).toBe('0:00');
        const status = await plugin.getActionHandlers().get('timer-status')!({}, {});
        expect(status.running).toBe(true);
        expect(typeof status.elapsed).toBe('string');
    });

    it('timer-status sin inicio avisa', async () => {
        const plugin = new PresenterPlugin(memContext());
        const status = await plugin.getActionHandlers().get('timer-status')!({}, {});
        expect(status.running).toBe(false);
    });

    it('open-file exige path', async () => {
        const plugin = new PresenterPlugin(memContext());
        await expect(plugin.getActionHandlers().get('open-file')!({}, {})).rejects.toThrow(/path/);
    });
});

// ---------- office-capture ----------

describe('p1-diff: office-capture', () => {
    it('nombres de nota diaria y líneas con hora', () => {
        expect(dailyNoteName(new Date(2026, 11, 13))).toBe('2026-12-13.md');
        expect(buildNoteEntry('  idea ', new Date(2026, 0, 1, 9, 5))).toBe('- [09:05] idea\n');
    });

    it('todoist: cuerpo válido y errores', () => {
        expect(buildTodoistBody({ content: 'pan', priority: 4 })).toMatchObject({ content: 'pan', priority: 4 });
        expect(() => buildTodoistBody({})).toThrow(/content/);
        expect(() => buildTodoistBody({ content: 'x', priority: 9 })).toThrow(/prioridad/);
    });

    it('notion: hijos válidos y error sin texto', () => {
        const body = buildNotionChildren('hola') as any;
        expect(body.children[0].paragraph.rich_text[0].text.content).toBe('hola');
        expect(() => buildNotionChildren('  ')).toThrow(/text/);
    });

    it('append-note escribe al archivo diario', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-notes-'));
        const plugin = new OfficeCapturePlugin(memContext());
        const res = await plugin.getActionHandlers().get('append-note')!({ text: 'captura 1', vaultDir: dir }, {});
        expect(res.appended).toBe(true);
        const content = fs.readFileSync(res.file, 'utf8');
        expect(content).toMatch(/captura 1/);
        await expect(plugin.getActionHandlers().get('append-note')!({}, {})).rejects.toThrow(/text/);
    });

    it('todoist-add envía el token por header (nunca en log)', async () => {
        const seen = stubFetch(() => ({ status: 200, json: { id: 't-1' } }));
        const ctx = memContext();
        ctx.store.set('todoistToken', 'SECRET');
        const plugin = new OfficeCapturePlugin(ctx as any);
        const res = await plugin.getActionHandlers().get('todoist-add')!({ content: 'pan' }, {});
        expect(res.taskId).toBe('t-1');
        expect(seen[0].init.headers.Authorization).toBe('Bearer SECRET');
        expect(JSON.stringify(ctx.logs)).not.toContain('SECRET');
    });
});

// ---------- streaming-extra ----------

describe('p1-diff: streaming-extra', () => {
    it('tiktokLiveUrl valida el usuario', () => {
        expect(tiktokLiveUrl('@bundeck')).toBe('https://www.tiktok.com/@bundeck/live');
        expect(() => tiktokLiveUrl('mal usuario!')).toThrow(/no válido/);
    });

    it('parseKickChannel normaliza live/offline/nulo', () => {
        const live = parseKickChannel({ livestream: { is_live: true, viewer_count: 12, session_title: 'T', categories: [{ name: 'IRL' }] } });
        expect(live).toMatchObject({ live: true, viewers: 12, title: 'T', category: 'IRL' });
        expect(parseKickChannel(null)).toMatchObject({ live: false, viewers: 0 });
    });

    it('buildStreamlabsBody valida tipo e importe', () => {
        expect(buildStreamlabsBody({ type: 'follow', message: 'hola' }, 'TK')).toMatchObject({ type: 'follow', access_token: 'TK' });
        expect(() => buildStreamlabsBody({ type: 'nuke' }, 'TK')).toThrow(/Tipo de alerta/);
        expect(() => buildStreamlabsBody({ type: 'donation', amount: -5 }, 'TK')).toThrow(/positivo/);
    });

    it('kick-status devuelve live + estado con apiBase inyectable', async () => {
        const seen = stubFetch((url) => {
            expect(url).toMatch(/kick\.example/);
            return { status: 200, json: { livestream: { is_live: true, viewer_count: 7, session_title: 'S', categories: [] } } };
        });
        const plugin = new StreamingExtraPlugin(memContext());
        const res = await plugin.getActionHandlers().get('kick-status')!({ channel: 'Xqc', apiBase: 'https://kick.example' }, {});
        expect(seen).toHaveLength(1);
        expect(res).toMatchObject({ channel: 'xqc', live: true, viewerCount: 7, state: 'live' });
    });

    it('kick-status 404 explica el slug', async () => {
        stubFetch(() => ({ status: 404 }));
        const plugin = new StreamingExtraPlugin(memContext());
        await expect(plugin.getActionHandlers().get('kick-status')!({ channel: 'nadie', apiBase: 'https://kick.example' }, {})).rejects.toThrow(/slug/);
    });
});

// ---------- keylight ----------

describe('p1-diff: keylight', () => {
    it('convierte kelvin <-> unidades Elgato', () => {
        expect(kelvinToElgato(5600)).toBe(179);
        expect(kelvinToElgato(2900)).toBe(344);
        expect(kelvinToElgato(7000)).toBe(143);
        expect(() => kelvinToElgato(1000)).toThrow(/rango/);
        expect(elgatoToKelvin(179)).toBe(5587);
    });

    it('buildLightsBody valida rangos', () => {
        expect(buildLightsBody({ on: true, brightness: 80, kelvin: 5600 })).toEqual({ numberOfLights: 1, lights: [{ on: 1, brightness: 80, temperature: 179 }] });
        expect(() => buildLightsBody({ brightness: 101 })).toThrow(/rango/);
        expect(() => buildLightsBody({})).toThrow(/al menos/);
    });

    it('parseLightsStatus normaliza', () => {
        expect(parseLightsStatus({ lights: [{ on: 1, brightness: 50, temperature: 200 }] })).toMatchObject({ on: true, brightness: 50, kelvin: 5000 });
        expect(parseLightsStatus({})).toMatchObject({ on: false, brightness: null });
    });

    it('power exige host y publica el cuerpo correcto', async () => {
        const seen = stubFetch(() => ({ status: 200, json: {} }));
        const plugin = new KeylightPlugin(memContext());
        await expect(plugin.getActionHandlers().get('power')!({ on: true }, {})).rejects.toThrow(/host/i);
        const res = await plugin.getActionHandlers().get('power')!({ on: true, host: '192.168.1.50' }, {});
        expect(seen[0].url).toBe('http://192.168.1.50:9123/elgato/lights');
        expect(JSON.parse(seen[0].init.body)).toEqual({ numberOfLights: 1, lights: [{ on: 1 }] });
        expect(res.ok).toBe(true);
    });
});

// ---------- mqtt-generic ----------

describe('p1-diff: mqtt-generic', () => {
    it('CONNECT/PUBLISH/SUBSCRIBE hacen round-trip por readPacket', () => {
        const connect = encodeConnect({ username: 'u', password: 'p' });
        let pkt = readPacket(connect)!;
        expect(pkt.type).toBe(0x01);
        expect(pkt.rest.length).toBe(0);
        const publish = encodePublish({ topic: 'casa/salon/luz', message: 'ON', retain: true });
        pkt = readPacket(publish)!;
        expect(pkt.type).toBe(0x03);
        const decoded = decodePublish(pkt.payload, pkt.flags);
        expect(decoded).toMatchObject({ topic: 'casa/salon/luz', message: 'ON' });
        const sub = encodeSubscribe(7, 'casa/+/temp');
        pkt = readPacket(sub)!;
        expect(pkt.type).toBe(0x08);
        expect(DISCONNECT_PACKET).toEqual(Buffer.from([0xe0, 0x00]));
    });

    it('publish rechaza comodines y target exige host', () => {
        expect(() => encodePublish({ topic: 'a/#/b', message: 'x' })).toThrow(/comodines/);
        expect(() => resolveMqttTarget({}, { host: null, port: null })).toThrow(/host/i);
        expect(() => resolveMqttTarget({ host: 'h', port: 99999 }, {})).toThrow(/Puerto/);
    });

    it('publish abre CONNECT y envía PUBLISH contra broker falso', async () => {
        const written: Buffer[] = [];
        class FakeSocket {
            private dataCb: ((chunk: Buffer) => void) | null = null;
            write(d: Buffer) {
                written.push(Buffer.from(d));
                const type = d[0] >> 4;
                // The fake broker replies on the next tick (after registering the listener).
                if (type === 0x01) setTimeout(() => this.dataCb?.(Buffer.from([0x20, 0x02, 0x00, 0x00])), 0);
                if (type === 0x08) {
                    const pub = Buffer.concat([Buffer.from([0x30]), Buffer.from([0x0c]), Buffer.from([0x00, 0x06]), Buffer.from('casa/t'), Buffer.from('22.5')]);
                    setTimeout(() => this.dataCb?.(Buffer.from([0x90, 0x03, 0x00, 0x01, 0x00])), 0);
                    setTimeout(() => this.dataCb?.(pub), 5);
                }
            }
            end() { /* noop */ }
            destroy() { /* noop */ }
            on(_event: string, cb: (...args: any[]) => void) { this.dataCb = cb as any; }
            once() { /* noop */ }
            removeListener() { /* noop */ }
            removeAllListeners() { /* noop */ }
        }
        class Fake extends MqttGenericPlugin {
            public calls: Array<{ host: string; port: number; timeoutMs: number }> = [];
            protected async dial(host: string, port: number, timeoutMs: number) {
                this.calls.push({ host, port, timeoutMs });
                return new FakeSocket() as any;
            }
        }
        // Simulates the handshake: after dial, publish does not wait for an ACK (QoS 0).
        const plugin = new Fake(memContext());
        const res = await plugin.getActionHandlers().get('publish')!({ host: '127.0.0.1', topic: 't/1', message: 'hola' }, {});
        expect(res.published).toBe(true);
        expect(plugin.calls[0]).toMatchObject({ host: '127.0.0.1', port: 1883 });
        expect(written.length).toBeGreaterThanOrEqual(2);
        expect(written[0][0] >> 4).toBe(0x01); // CONNECT
        const pub = readPacket(Buffer.concat(written.slice(1)))!;
        expect(pub.type).toBe(0x03);
    });

    it('subscribe-once recibe el mensaje del broker falso', async () => {
        const written: Buffer[] = [];
        class FakeSocket2 {
            private dataCb: ((chunk: Buffer) => void) | null = null;
            write(d: Buffer) {
                written.push(Buffer.from(d));
                const type = d[0] >> 4;
                if (type === 0x01) setTimeout(() => this.dataCb?.(Buffer.from([0x20, 0x02, 0x00, 0x00])), 0);
                if (type === 0x08) {
                    const pub = Buffer.concat([Buffer.from([0x30]), Buffer.from([0x0c]), Buffer.from([0x00, 0x06]), Buffer.from('casa/t'), Buffer.from('22.5')]);
                    setTimeout(() => this.dataCb?.(Buffer.from([0x90, 0x03, 0x00, 0x01, 0x00])), 0);
                    setTimeout(() => this.dataCb?.(pub), 5);
                }
            }
            end() { /* noop */ }
            destroy() { /* noop */ }
            on(_event: string, cb: (...args: any[]) => void) { this.dataCb = cb as any; }
            once() { /* noop */ }
            removeListener() { /* noop */ }
            removeAllListeners() { /* noop */ }
        }
        class Fake2 extends MqttGenericPlugin {
            protected async dial() { return new FakeSocket2() as any; }
        }
        const res = await new Fake2(memContext()).getActionHandlers().get('subscribe-once')!({ host: 'h', topic: 'casa/+' }, {});
        expect(res).toMatchObject({ topic: 'casa/t', message: '22.5', received: true });
    });
});

// ---------- docker-dev ----------

describe('p1-diff: docker-dev', () => {
    it('buildDockerArgs cubre status y rechaza nombres raros', () => {
        expect(buildDockerArgs('start', 'pihole')).toEqual(['docker', 'start', 'pihole']);
        expect(buildDockerArgs('status', 'abc_1')).toEqual(['docker', 'inspect', '--format={{.State.Status}}', 'abc_1']);
        expect(() => buildDockerArgs('explotar', 'x')).toThrow(/Acción/);
        expect(() => buildDockerArgs('start', 'a;b')).toThrow(/no válido/);
    });

    it('buildComposeArgs añade -d y valida servicios', () => {
        expect(buildComposeArgs('up', ['web', 'db'])).toEqual(['docker', 'compose', 'up', '-d', 'web', 'db']);
        expect(() => buildComposeArgs('volar', [])).toThrow(/no válida/);
        expect(() => buildComposeArgs('ps', ['mal!'])).toThrow(/no válido/);
    });

    it('buildDispatchRequest exige owner/repo/workflow', () => {
        const { path, body } = buildDispatchRequest({ owner: 'o', repo: 'r', workflow: 'd.yml', ref: 'develop', inputs: { a: 'b' } });
        expect(path).toBe('/repos/o/r/actions/workflows/d.yml/dispatches');
        expect(body).toMatchObject({ ref: 'develop', inputs: { a: 'b' } });
        expect(() => buildDispatchRequest({ owner: 'o' })).toThrow(/owner/);
        expect(() => buildDispatchRequest({ owner: 'o', repo: 'r', workflow: 'w', inputs: [1] })).toThrow(/inputs/);
    });

    it('buildSshArgs ordena flags y valida puerto', () => {
        expect(buildSshArgs({ host: 'h', command: 'uptime', user: 'pi', port: 2222 })).toEqual(
            ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-p', '2222', 'pi@h', 'uptime']);
        expect(() => buildSshArgs({ host: 'h', command: '', })).toThrow(/command/);
        expect(() => buildSshArgs({ host: '', command: 'x' })).toThrow(/host/);
    });

    it('container ejecuta docker y recorta el error', async () => {
        class Fake extends DockerDevPlugin {
            protected async run(cmd: string[]) {
                expect(cmd).toEqual(['docker', 'start', 'pihole']);
                return { stdout: 'pihole\n', stderr: '', exitCode: 0 };
            }
        }
        const res = await new Fake(memContext()).getActionHandlers().get('container')!({ action: 'start', name: 'pihole' }, {});
        expect(res.output).toBe('pihole');
    });
});

// ---------- launchers-extra ----------

describe('p1-diff: launchers-extra', () => {
    it('constructores de URIs/comandos por launcher', () => {
        expect(buildEpicUri('alan-wake-2')).toBe('com.epicgames.launcher://apps/alan-wake-2?action=launch&silent=true');
        expect(() => buildEpicUri('mal slug')).toThrow(/no válido/);
        expect(buildGogArgs('1895282427', 'C:\\GOG\\GalaxyClient.exe')).toEqual(['C:\\GOG\\GalaxyClient.exe', '/command=runGame', '/gameId=1895282427']);
        expect(() => buildGogArgs('id!', 'C:\\GOG\\x.exe')).toThrow(/no válido/);
        expect(buildXboxTarget('Microsoft.XboxApp_8wekyb3d8bbwe')).toBe('shell:AppsFolder\\Microsoft.XboxApp_8wekyb3d8bbwe!App');
        expect(() => buildXboxTarget('corto')).toThrow(/PackageFamilyName/);
        expect(buildLauncherHome('epic')).toContain('com.epicgames.launcher');
        expect(buildLauncherHome('xbox')).toBe('xbox:');
        expect(() => resolveLauncher('origin')).toThrow(/no válido/);
    });

    it('launch epic abre el protocol URI', async () => {
        const opened: string[] = [];
        class Fake extends LaunchersExtraPlugin {
            protected async open(target: string) { opened.push(target); }
        }
        const res = await new Fake(memContext()).getActionHandlers().get('launch')!({ launcher: 'epic', game: 'alan-wake-2' }, {});
        expect(res.launched).toBe(true);
        expect(opened[0]).toBe('com.epicgames.launcher://apps/alan-wake-2?action=launch&silent=true');
    });

    it('launch exige launcher y juego', async () => {
        const plugin = new LaunchersExtraPlugin(memContext());
        await expect(plugin.getActionHandlers().get('launch')!({ launcher: 'epic' }, {})).rejects.toThrow(/game/);
        await expect(plugin.getActionHandlers().get('launch')!({ launcher: 'steam', game: 'x' }, {})).rejects.toThrow(/no válido/);
    });
});

// ---------- ai-quick ----------

describe('p1-diff: ai-quick', () => {
    it('splitSentences y resumen extractivo local', () => {
        const text = 'Los gatos duermen mucho. Los gatos cazan de noche. El motor del coche hace ruido. Los gatos ronronean al dormir.';
        const summary = extractiveSummarize(text, 2);
        expect(splitSentences(summary)).toHaveLength(2);
        expect(summary).toContain('gatos');
        expect(extractiveSummarize('Solo una frase.', 5)).toBe('Solo una frase.');
        expect(() => extractiveSummarize('  ', 2)).toThrow(/text/);
        expect(() => extractiveSummarize(text, 0)).toThrow(/maxSentences/);
    });

    it('buildTranslateBody valida idiomas', () => {
        expect(buildTranslateBody({ text: 'hola', target: 'EN' })).toMatchObject({ q: 'hola', source: 'auto', target: 'EN' });
        expect(() => buildTranslateBody({ text: 'hola', target: ' Klingon ' })).toThrow(/destino/);
        expect(() => buildTranslateBody({ target: 'EN' })).toThrow(/text/);
    });

    it('buildChatBody exige modelo y valida límites', () => {
        const body = buildChatBody({ prompt: 'hola', system: 'sé breve' }, { model: 'llama3.1' }) as any;
        expect(body.model).toBe('llama3.1');
        expect(body.messages).toHaveLength(2);
        expect(body.max_tokens).toBe(512);
        expect(() => buildChatBody({ prompt: 'hola' }, {})).toThrow(/modelo/);
        expect(() => buildChatBody({ prompt: 'hola', temperature: 9 }, { model: 'm' })).toThrow(/temperature/);
    });

    it('summarize corre sin red', async () => {
        const plugin = new AiQuickPlugin(memContext());
        const res = await plugin.getActionHandlers().get('summarize')!({ text: 'Uno. Dos. Tres. Cuatro.', maxSentences: 2 }, {});
        expect(res.local).toBe(true);
        expect(splitSentences(res.summary)).toHaveLength(2);
    });

    it('translate usa el endpoint configurado', async () => {
        const seen = stubFetch(() => ({ status: 200, json: { translatedText: 'Hello' } }));
        const plugin = new AiQuickPlugin(memContext());
        const res = await plugin.getActionHandlers().get('translate')!({ text: 'Hola', target: 'EN', baseUrl: 'http://t.local' }, {});
        expect(res.translatedText).toBe('Hello');
        expect(seen[0].url).toBe('http://t.local/translate');
    });
});
