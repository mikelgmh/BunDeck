/**
 * onboarding-detect.test.ts — endpoint/lógica de detección (Fase 1, 1.3).
 *
 * - La respuesta solo contiene ids de plugins built-in (allowlist cerrada
 *   del daemon: los manifiestos nativos); nada inventado por el cliente.
 * - Severidad de señales: process en ejecución > binary en PATH > path
 *   conocida; plugin sin señal declarada ⇒ null/unknown honesto.
 * - Listado de procesos caído/colgado ⇒ null/unknown (timeout), nunca un
 *   false inventado para plugins solo-process.
 * - enabled/inUse reales de la BD sembrada (obs en uso por el seed).
 * Las dependencias de plataforma se inyectan: este test no spawnea nada.
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-onboarding-detect-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { ensureDefaultProfile } from '../default-profile';
import { getNativeManifests } from '../plugins/index';
import {
  buildOnboardingDetection,
  DETECT_SIGNAL_ALLOWLIST,
  type DetectDeps,
} from '../onboarding-detect';
import { handleOnboarding } from '../api/onboarding';

const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;
const services: any = { wsManager: { broadcast: (..._a: any[]) => {} } };

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  ensureDefaultProfile(db, { locale: 'es' });
}, 120_000);

const noBinary: DetectDeps = { whichBinary: () => null, pathExists: () => false };

function byId(plugins: Array<{ id: string }>, id: string) {
  return plugins.find((p) => p.id === id) as any;
}

describe('onboarding detect (1.3)', () => {
  itReal('solo ids de la allowlist built-in, con enabled/inUse de la BD', async () => {
    const { plugins } = await buildOnboardingDetection(db, {
      ...noBinary,
      listProcessNames: async () => [],
    });
    const builtinIds = new Set(getNativeManifests().map((m: any) => String(m.id)));
    expect(plugins.length).toBeGreaterThan(10);
    for (const p of plugins) expect(builtinIds.has(p.id)).toBe(true);

    const obs = byId(plugins, 'obs');
    expect(obs.enabled).toBe(true);
    expect(obs.inUse).toBe(true); // el seed trae botones obs.* en default
    expect(obs.detected).toBe(false); // sin procesos ni binario inyectados
    expect(obs.signal).toBe('process'); // señal más fuerte comprobada y ausente

    const blender = byId(plugins, 'blender');
    expect(blender.enabled).toBe(false); // deshabilitado por defecto en seed
    expect(blender.signal).toBe('binary');
  });

  itReal('severidad: process en ejecución gana a binary; binary si no hay proceso', async () => {
    const running = await buildOnboardingDetection(db, {
      whichBinary: () => null,
      pathExists: () => false,
      listProcessNames: async () => ['spotify.exe', 'obs64.exe'],
    });
    expect(byId(running.plugins, 'spotify')).toMatchObject({ detected: true, signal: 'process' });
    expect(byId(running.plugins, 'obs')).toMatchObject({ detected: true, signal: 'process' });
    expect(byId(running.plugins, 'discord')).toMatchObject({ detected: false, signal: 'process' });

    const installed = await buildOnboardingDetection(db, {
      whichBinary: (cmd) => (cmd === 'obs' ? '/usr/bin/obs' : null),
      pathExists: () => false,
      listProcessNames: async () => [],
    });
    expect(byId(installed.plugins, 'obs')).toMatchObject({ detected: true, signal: 'binary' });
  });

  itReal('sin señal declarada: unknown honesto (nunca inventa)', async () => {
    expect(DETECT_SIGNAL_ALLOWLIST.weather).toBeUndefined();
    const { plugins } = await buildOnboardingDetection(db, {
      ...noBinary,
      listProcessNames: async () => ['weather.exe', 'chrome.exe'],
    });
    expect(byId(plugins, 'weather')).toMatchObject({
      detected: null,
      signal: 'unknown',
      signalAvailable: false,
    });
  });

  itReal('listado caído o colgado: solo-process queda null/unknown (timeout)', async () => {
    const fallen = await buildOnboardingDetection(db, {
      ...noBinary,
      listProcessNames: async () => { throw new Error('sin tasklist'); },
    });
    expect(byId(fallen.plugins, 'spotify')).toMatchObject({ detected: null, signal: 'unknown' });

    const hung = await buildOnboardingDetection(db, {
      ...noBinary,
      timeoutMs: 50,
      listProcessNames: () => new Promise(() => {}),
    });
    expect(byId(hung.plugins, 'spotify')).toMatchObject({ detected: null, signal: 'unknown' });
  });

  itReal('W2: suggested solo con detected=true y ni en uso ni habilitado; entradas nuevas verificadas', async () => {
    // blender: binario presente, deshabilitado por defecto y sin uso en el seed.
    const withBlender = await buildOnboardingDetection(db, {
      whichBinary: (cmd) => (cmd === 'blender' ? '/usr/bin/blender' : null),
      pathExists: () => false,
      listProcessNames: async () => [],
    });
    const blender = byId(withBlender.plugins, 'blender');
    expect(blender).toMatchObject({ detected: true, signal: 'binary', enabled: false });
    expect(blender.suggested).toBe(true);

    // obs está habilitado y en uso (seed): detectado pero NUNCA sugerido.
    const withObs = await buildOnboardingDetection(db, {
      whichBinary: (cmd) => (cmd === 'obs' ? '/usr/bin/obs' : null),
      pathExists: () => false,
      listProcessNames: async () => [],
    });
    expect(byId(withObs.plugins, 'obs').suggested).toBe(false);

    // Sin proceso listado: detected=false/null ⇒ suggested=false (nunca error).
    const none = await buildOnboardingDetection(db, { ...noBinary, listProcessNames: async () => [] });
    for (const p of none.plugins) {
      expect(p.suggested).toBe(p.detected === true && !p.inUse && !p.enabled);
    }

    // Entradas nuevas de la allowlist (señal que el propio plugin usa):
    expect(DETECT_SIGNAL_ALLOWLIST['docker-dev']).toEqual({ binary: ['docker'] });
    expect(DETECT_SIGNAL_ALLOWLIST['git-deck']).toEqual({ binary: ['git'] });
    expect(DETECT_SIGNAL_ALLOWLIST['launchers-extra'].process).toEqual(['galaxyclient.exe']);
    const withGit = await buildOnboardingDetection(db, {
      whichBinary: (cmd) => (cmd === 'git' ? '/usr/bin/git' : null),
      pathExists: () => false,
      listProcessNames: async () => [],
    });
    expect(byId(withGit.plugins, 'git-deck')).toMatchObject({ detected: true, signal: 'binary' });
    const withGog = await buildOnboardingDetection(db, {
      ...noBinary,
      listProcessNames: async () => ['galaxyclient.exe'],
    });
    expect(byId(withGog.plugins, 'launchers-extra')).toMatchObject({ detected: true, signal: 'process' });
  });

  itReal('endpoint GET /onboarding/detect responde la misma forma', async () => {
    const res = await handleOnboarding(
      new Request('http://localhost:3001/api/v1/onboarding/detect'),
      {
        url: new URL('http://localhost:3001/api/v1/onboarding/detect'),
        method: 'GET',
        path: '/api/v1/onboarding/detect',
        db,
        services,
      } as any,
    );
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(Array.isArray(body.plugins)).toBe(true);
    expect(body.plugins.some((p: any) => p.id === 'obs')).toBe(true);
  });
});
