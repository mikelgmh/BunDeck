/**
 * Seed de builtins: consume GET /api/v1/catalog de un daemon BunDeck en
 * marcha y hace upsert de las entradas builtin (idempotente, no toca releases).
 * Si el daemon no responde, falla con mensaje claro (no inventa datos).
 *   bun run seed            (env: DATABASE_URL, BUNDECK_BASE_URL)
 */
import { PgRepo } from '../src/repo-pg';
import { mapCatalogToSeedRows } from '../src/seed-map';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL es obligatoria (ver marketplace/.env.example)');
  process.exit(1);
}

const base = (process.env.BUNDECK_BASE_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
let payload: any;
try {
  const res = await fetch(`${base}/api/v1/catalog`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  payload = await res.json();
} catch (e) {
  console.error(`No se pudo leer el catálogo del daemon en ${base}/api/v1/catalog: ${e instanceof Error ? e.message : String(e)}`);
  console.error('Arranca el daemon de BunDeck (puerto 3001 por defecto) o ajusta BUNDECK_BASE_URL.');
  process.exit(1);
}

const rows = mapCatalogToSeedRows(payload);
if (!rows.length) {
  console.error('El daemon respondió pero el catálogo no trae plugins; nada que sembrar.');
  process.exit(1);
}

const repo = new PgRepo(databaseUrl);
await repo.applyMigrations();
for (const row of rows) await repo.upsertBuiltin(row);
console.log(`[seed] ${rows.length} builtin(s) actualizados: ${rows.map((r) => r.slug).join(', ')}`);
await repo.close?.();
