#!/usr/bin/env bun
// Prebuild for Electrobun: ensures web/dist exists (Astro build)
// If it does not exist, build it. In dev it already exists via npm run dev:web (web uses npm).
// It also syncs electrobun.config.ts `app.version` with the root package.json
// (canonical source). Electrobun is dev-only/experimental: it is not part of the
// canonical release (see AGENTS.md “Releases”).
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';

const rootPkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const canonical = rootPkg.version as string;
const cfgPath = new URL('../electrobun.config.ts', import.meta.url);
const cfg = readFileSync(cfgPath, 'utf8');
const synced = cfg.replace(/version:\s*"[^"]*"/, `version: "${canonical}"`);
if (synced !== cfg) {
  writeFileSync(cfgPath, synced);
  console.log(`[electrobun-prebuild] app.version sincronizada a ${canonical}`);
} else {
  console.log(`[electrobun-prebuild] app.version ya en ${canonical}`);
}

if (!existsSync('web/dist/index.html')) {
  console.log('[electrobun-prebuild] web/dist no existe, compilando web...');
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = spawnSync(npmBin, ['run', 'build'], { cwd: 'web', stdio: 'inherit', shell: process.platform === 'win32' });
  if (res.status !== 0) {
    console.error('[electrobun-prebuild] fallo compilando web');
    process.exit(res.status ?? 1);
  }
} else {
  console.log('[electrobun-prebuild] web/dist OK');
}
