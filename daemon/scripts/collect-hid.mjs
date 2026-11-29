#!/usr/bin/env node
/**
 * collect-hid.mjs — prepara la carpeta `hid/` shipped junto al daemon.
 *
 * Por qué existe: `bun build --compile` NO incrusta addons nativos `.node`
 * y el resolver de bare specifiers del binario solo mira el cwd (nunca el
 * dir del exe). `hid/node_modules` lleva una copia autocontenida del stack
 * Elgato/node-hid con sus `require()` internos RELATIVIZADOS, de modo que el
 * driver la carga por ruta absoluta (`createRequire(entry)(entry)`) sin
 * depender del cwd ni de la ruta de la máquina de build.
 *
 * Uso: node daemon/scripts/collect-hid.mjs --dest <repo>/dist/hid
 *   (llamado desde build.sh y CI release; `bun run build` del daemon solo
 *   no lo necesita: en dev el import empaquetado ya funciona).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const daemonDir = resolve(here, '..');
const repoRoot = resolve(daemonDir, '..');
const srcNodeModules = join(daemonDir, 'node_modules');

// Raíces del runtime HID (el resto se cierra por `dependencies`).
const ROOTS = [
  'node-hid',
  '@elgato-stream-deck/node',
  '@elgato-stream-deck/node-lib',
  // Opcional (peer de node-lib, con fallback a jpeg-js si falta): acelera
  // el encode JPEG del HW. Si no está instalado, se omite sin romper nada.
  '@julusian/jpeg-turbo',
];

function parseArgs(argv) {
  const out = { dest: join(repoRoot, 'dist', 'hid') };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--dest') out.dest = resolve(argv[++i]);
    else if (argv[i].startsWith('--dest=')) out.dest = resolve(argv[i].slice('--dest='.length));
  }
  return out;
}

function readPkg(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** Cierre transitivo de `dependencies` sobre daemon/node_modules. */
function computeClosure() {
  const seen = new Set();
  const queue = [...ROOTS];
  const missingRoots = [];
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    const dir = join(srcNodeModules, name);
    const pkg = readPkg(dir);
    if (!pkg) {
      if (ROOTS.includes(name)) missingRoots.push(name);
      continue;
    }
    seen.add(name);
    for (const dep of Object.keys(pkg.dependencies || {})) queue.push(dep);
  }
  return { packages: [...seen].sort(), missingRoots };
}

function* jsFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'prebuilds' || e.name === 'hidapi' || e.name === '.git') continue;
      yield* jsFiles(f);
    } else if (e.isFile() && (f.endsWith('.js') || f.endsWith('.cjs'))) {
      yield f;
    }
  }
}

const toPosix = (p) => p.split(sep).join('/');

/**
 * Relativiza `require("<pkg>[/sub]")` para los paquetes del closure.
 * Resuelve con el resolver de Node contra el árbol FUENTE y reescribe a
 * ruta relativa dentro del árbol DESTINO (misma estructura).
 * Devuelve nº de reescrituras. Solo toca literales exactos; core y
 * relativos quedan intactos.
 */
function relativizeTree(destNodeModules, packages) {
  const names = [...packages].sort((a, b) => b.length - a.length);
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`require\\(\\s*(['"])(${escaped.join('|')})(\\/[^'"]*)?\\1\\s*\\)`, 'g');
  const req = createRequire(join(srcNodeModules, 'package.json'));
  let rewritten = 0;
  const unresolved = [];
  for (const destFile of jsFiles(destNodeModules)) {
    const srcFile = join(srcNodeModules, relative(destNodeModules, destFile));
    const dirOfImporterSrc = dirname(srcFile);
    let text = readFileSync(destFile, 'utf8');
    let changed = false;
    text = text.replace(re, (whole, quote, pkgName, sub = '') => {
      let resolved;
      try {
        resolved = req.resolve(pkgName + sub, { paths: [dirOfImporterSrc] });
      } catch {
        unresolved.push(`${relative(destNodeModules, destFile)} -> ${pkgName}${sub}`);
        return whole;
      }
      if (resolved === pkgName + sub) return whole; // core module
      if (!resolved.startsWith(srcNodeModules + sep)) return whole; // fuera del árbol: no tocar
      const destTarget = join(destNodeModules, relative(srcNodeModules, resolved));
      let rel = toPosix(relative(dirname(destFile), destTarget));
      if (!rel.startsWith('.')) rel = `./${rel}`;
      rewritten++;
      changed = true;
      return `require(${quote}${rel}${quote})`;
    });
    if (changed) writeFileSync(destFile, text);
  }
  return { rewritten, unresolved };
}

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.isFile()) {
        try {
          total += statSync(f).size;
        } catch { /* noop */ }
      }
    }
  };
  walk(dir);
  return total;
}

function main() {
  const { dest } = parseArgs(process.argv);
  const destNodeModules = join(dest, 'node_modules');
  const { packages, missingRoots } = computeClosure();
  const required = ROOTS.slice(0, 3);
  const missingRequired = missingRoots.filter((m) => required.includes(m));
  if (missingRequired.length) {
    console.error(`collect-hid: faltan paquetes requeridos en daemon/node_modules: ${missingRequired.join(', ')}`);
    process.exit(1);
  }
  if (missingRoots.length) {
    console.warn(`collect-hid: opcionales ausentes (se omiten): ${missingRoots.join(', ')}`);
  }
  mkdirSync(destNodeModules, { recursive: true });
  for (const name of packages) {
    cpSync(join(srcNodeModules, name), join(destNodeModules, name), {
      recursive: true,
      dereference: true,
      force: true,
    });
  }
  const { rewritten, unresolved } = relativizeTree(destNodeModules, packages);
  // Verificación: no debe quedar ningún require bare del closure en la copia.
  const names = [...packages].sort((a, b) => b.length - a.length);
  const checkRe = new RegExp(`require\\(\\s*['"](${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(\\/[^'"]*)?['"]\\s*\\)`);
  const leftovers = [];
  for (const f of jsFiles(destNodeModules)) {
    const text = readFileSync(f, 'utf8');
    const m = checkRe.exec(text);
    if (m) leftovers.push(`${relative(destNodeModules, f)}: ${m[0].slice(0, 80)}`);
  }
  const manifest = {
    tool: 'collect-hid.mjs',
    builtAt: new Date().toISOString(),
    packages,
    rewrittenRequires: rewritten,
  };
  writeFileSync(join(dest, 'hid.json'), JSON.stringify(manifest, null, 2));
  const mb = (dirSize(dest) / 1048576).toFixed(1);
  console.log(`collect-hid: ${packages.length} paquetes → ${dest} (${mb} MB, ${rewritten} requires relativizados)`);
  if (unresolved.length) {
    console.warn(`collect-hid: ${unresolved.length} requires no resueltos (se dejan intactos):`);
    for (const u of unresolved.slice(0, 20)) console.warn(`  - ${u}`);
  }
  if (leftovers.length) {
    console.error(`collect-hid: ERROR, quedan requires bare del closure:`);
    for (const l of leftovers.slice(0, 20)) console.error(`  - ${l}`);
    process.exit(1);
  }
}

main();
