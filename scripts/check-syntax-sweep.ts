/**
 * scripts/check-syntax-sweep.ts — syntax sweep of all source code,
 * INCLUDING dead code.
 *
 * Motivation: `vite build` and the tests only touch files reachable from
 * the entries. An unimported `.vue` file (as happened with ActionsLibrary.vue: an
 * unclosed quote) breaks `npm run dev` (optimizer PARSE_ERROR noise)
 * without any gate noticing. This sweep transpiles each file with
 * Bun's transpiler (no import resolution, no types: syntax only) and
 * fails listing the broken ones.
 *
 * - `.ts/.mts/.cts` → whole file; `.js/.mjs/.cjs` → whole file.
 * - `.vue` → `<script>` blocks (the template is not checked).
 * - `.astro` → frontmatter (`--- ... ---`).
 * - Skips `node_modules`, `dist`, `.astro`, `coverage`.
 *
 * Usage:
 *   bun scripts/check-syntax-sweep.ts [root...]   (defaults to the repo root)
 *   bun test scripts/check-syntax-sweep.test.ts   (unit tests for the extractor)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname, resolve, isAbsolute } from 'node:path';

const DEFAULT_ROOTS = ['web/src', 'daemon/src', 'cli/src', 'relay/src', 'scripts', 'src'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.astro', 'coverage', '__snapshots__', '.git']);
const CHECK_EXTS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs', '.vue', '.astro']);

const ts = new Bun.Transpiler({ loader: 'ts' });
const tsx = new Bun.Transpiler({ loader: 'tsx' });

/** true if the chunk parses as TS (or TSX, for JSX in SFCs). */
export function parsesChunk(code: string): boolean {
  if (!code.trim()) return true;
  try {
    ts.transformSync(code);
    return true;
  } catch {
    try {
      tsx.transformSync(code);
      return true;
    } catch {
      return false;
    }
  }
}

/** Message of the first parse error (for the report), or '' if it parses. */
export function parseError(code: string): string {
  if (!code.trim()) return '';
  try {
    ts.transformSync(code);
    return '';
  } catch (e) {
    try {
      tsx.transformSync(code);
      return '';
    } catch (e2) {
      const msg = e2 instanceof Error ? e2.message : String(e2);
      return msg.split('\n')[0].slice(0, 200);
    }
  }
}

/** `<script>` blocks of a Vue SFC (with or without `lang`). */
export function extractVueScripts(content: string): string[] {
  const blocks: string[] = [];
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const lang = /lang=["']([^"']+)["']/.exec(m[1])?.[1]?.toLowerCase() ?? 'ts';
    if (!['ts', 'js', 'tsx', 'jsx'].includes(lang)) continue;
    blocks.push(m[2]);
  }
  return blocks;
}

/** Frontmatter (`--- ... ---`) of an `.astro` file. */
export function extractAstroFrontmatter(content: string): string[] {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return m ? [m[1]] : [];
}

function walk(dir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(join(dir, e.name), out);
    } else if (CHECK_EXTS.has(extname(e.name))) {
      out.push(join(dir, e.name));
    }
  }
}

export function checkFile(path: string): string[] {
  const errors: string[] = [];
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return [`${path}: no se pudo leer`];
  }
  const ext = extname(path);
  const chunks: Array<{ label: string; code: string }> =
    ext === '.vue'
      ? extractVueScripts(content).map((code, i) => ({ label: `${path}#script[${i}]`, code }))
      : ext === '.astro'
        ? extractAstroFrontmatter(content).map((code) => ({ label: `${path}#frontmatter`, code }))
        : [{ label: path, code: content }];
  for (const { label, code } of chunks) {
    const err = parseError(code);
    if (err) errors.push(`${label}: ${err}`);
  }
  return errors;
}

function main(): number {
  const repoRoot = resolve(import.meta.dir, '..');
  const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const roots = (args.length ? args : DEFAULT_ROOTS).map((r) =>
    isAbsolute(r) ? r : join(repoRoot, r),
  );
  // Only some roots exist depending on the checkout (e.g. partial worktrees).
  const files: string[] = [];
  for (const r of roots) {
    try {
      if (statSync(r).isDirectory()) walk(r, files);
    } catch {
      /* missing root: skip */
    }
  }
  const errors: string[] = [];
  for (const f of files.sort()) errors.push(...checkFile(f));
  console.log(`syntax-sweep: ${files.length} ficheros revisados`);
  if (errors.length) {
    console.error(`syntax-sweep: ${errors.length} error(es):`);
    for (const e of errors) console.error(`  ✗ ${e}`);
    return 1;
  }
  console.log('syntax-sweep: OK');
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
