/**
 * Entrada del servicio (patrón Bun.serve de site/server.ts): aplica
 * migraciones, levanta el HTTP y, si SYNC_MINUTES>0, el job periódico.
 * Secretos solo por env: DATABASE_URL, ADMIN_TOKEN, GITHUB_TOKEN, PORT,
 * PUBLIC_BASE_URL, SYNC_MINUTES, LATEST_APP_VERSION.
 */
import { createApp } from './app';
import { PgRepo } from './repo-pg';
import { runSync } from './sync';
import pkg from '../package.json';
import { fileURLToPath } from 'node:url';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL es obligatoria (ver marketplace/.env.example)');
  process.exit(1);
}

const repo = new PgRepo(databaseUrl);
const applied = await repo.applyMigrations();
if (applied.length) console.log(`[marketplace] migraciones aplicadas: ${applied.join(', ')}`);

const port = Number(process.env.PORT ?? 3030);
const publicBaseUrl = process.env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${port}`;
const githubToken = process.env.GITHUB_TOKEN || undefined;

const syncRunner = () => runSync(repo, { githubToken });

const syncMinutes = Number(process.env.SYNC_MINUTES ?? 0);
if (Number.isFinite(syncMinutes) && syncMinutes > 0) {
  const timer = setInterval(() => {
    void syncRunner().then((s) => console.log('[marketplace] sync', JSON.stringify(s))).catch((e) => {
      console.error('[marketplace] sync fallo', e);
    });
  }, syncMinutes * 60_000);
  (timer as any).unref?.();
  console.log(`[marketplace] sync automatico cada ${syncMinutes} min`);
}

const fetchHandler = createApp({
  repo,
  version: (pkg as { version: string }).version,
  adminToken: process.env.ADMIN_TOKEN || undefined,
  publicBaseUrl,
  latestAppVersion: process.env.LATEST_APP_VERSION || undefined,
  syncRunner,
  // Demo de preview viva (T3): por defecto el dist de web/ del repo (dev);
  // en despliegue, la ruta que monte el owner vía DEMO_DIST_DIR.
  demoDistDir: process.env.DEMO_DIST_DIR || fileURLToPath(new URL('../../web/dist', import.meta.url)),
  siteUrl: process.env.SITE_URL || undefined,
});

Bun.serve({ port, fetch: fetchHandler });
console.log(`[marketplace] bundeck-marketplace v${(pkg as { version: string }).version} en :${port}`);
