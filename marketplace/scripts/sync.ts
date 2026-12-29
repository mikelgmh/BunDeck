/**
 * Sync manual por CLI (mismo job que POST /admin/sync y el intervalo):
 *   bun run sync   (env: DATABASE_URL, GITHUB_TOKEN opcional)
 * Imprime el resumen como JSON por stdout.
 */
import { PgRepo } from '../src/repo-pg';
import { runSync } from '../src/sync';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL es obligatoria (ver marketplace/.env.example)');
  process.exit(1);
}

const repo = new PgRepo(databaseUrl);
await repo.applyMigrations();
const summary = await runSync(repo, { githubToken: process.env.GITHUB_TOKEN || undefined });
console.log(JSON.stringify(summary, null, 2));
await repo.close?.();
