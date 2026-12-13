/**
 * Instantáneas versionadas de backups en `<data>/backups/*.json`.
 *
 * - `saveSnapshot(db, name?)`: construye el backup completo
 *   (`buildBackup`) y lo guarda con nombre único
 *   (`instantanea-YYYYMMDD-HHMMSS[-n].json`). Nunca sobrescribe.
 * - `listSnapshots()`: metadatos (id, nombre, fecha, secciones, conteos)
 *   sin cargar los cuerpos enteros en memoria más de lo necesario.
 * - `loadSnapshot(id)` / `deleteSnapshot(id)`: lectura y borrado por id
 *   (basename validado: sin rutas ni escapes).
 * - `diffBackup(db, backup)`: compara la instantánea con el estado actual:
 *   conteos por sección + páginas (added/removed/same/modified por id).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseService } from './db';
import { buildBackup, validateBackup, BACKUP_SECTIONS, type BackupObject } from './backup';
import { getDataDir } from './paths';
import { getVersion } from './version';

export interface SnapshotMeta {
  id: string;
  name: string;
  createdAt: number;
  appVersion?: string;
  sections: string[];
  counts: Record<string, number>;
  bytes: number;
}

export interface PageDiff {
  id: string;
  profileId: string | null;
  name: string;
  status: 'added' | 'removed' | 'same' | 'modified';
}

export interface BackupDiff {
  snapshotId: string;
  createdAt?: number;
  sections: Array<{ section: string; current: number; snapshot: number }>;
  pages: PageDiff[];
}

const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;

function safeVersion(): string {
  try {
    return getVersion();
  } catch {
    return '0.0.0';
  }
}

export function getBackupsDir(baseDir?: string): string {
  return path.join(baseDir ?? getDataDir(), 'backups');
}

function fileFor(dir: string, id: string): string | null {
  if (!FILE_RE.test(id)) return null;
  const full = path.normalize(path.join(dir, id));
  if (!full.startsWith(path.normalize(dir) + path.sep)) return null;
  return full;
}

function stampName(when: Date): string {
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `instantanea-${when.getFullYear()}${p(when.getMonth() + 1)}${p(when.getDate())}-${p(when.getHours())}${p(when.getMinutes())}${p(when.getSeconds())}`;
}

function countsOf(data: Record<string, any>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of Object.keys(data ?? {})) {
    const v = (data as any)[s];
    out[s] = Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0;
  }
  return out;
}

function metaFromObject(id: string, obj: any, bytes: number): SnapshotMeta {
  const data = obj?.data && typeof obj.data === 'object' ? obj.data : {};
  return {
    id,
    name: typeof obj?.name === 'string' && obj.name ? obj.name : id.replace(/\.json$/, ''),
    createdAt: typeof obj?.createdAt === 'number' ? obj.createdAt : 0,
    appVersion: typeof obj?.appVersion === 'string' ? obj.appVersion : undefined,
    sections: Object.keys(data),
    counts: countsOf(data),
    bytes,
  };
}

/** Guarda una instantánea completa nueva. Nunca sobrescribe una existente. */
export function saveSnapshot(db: DatabaseService, name?: string, dir?: string): SnapshotMeta {
  const outDir = dir ?? getBackupsDir();
  fs.mkdirSync(outDir, { recursive: true });
  const backup = buildBackup(db) as BackupObject & { name?: string };
  const label = (name ?? '').trim() || stampName(new Date(backup.createdAt));
  if (name !== undefined && (name as any) !== null && String(name).trim()) backup.name = String(name).trim();
  let id = `${label}.json`;
  let n = 2;
  while (fs.existsSync(path.join(outDir, id))) {
    id = `${label}-${n}.json`;
    n++;
  }
  const body = JSON.stringify(backup);
  fs.writeFileSync(path.join(outDir, id), body);
  try {
    db.addLog?.({
      level: 'info',
      message: 'backup:snapshot',
      meta: { id, createdAt: backup.createdAt },
      ts: Date.now(),
    } as any);
  } catch { /* noop */ }
  return metaFromObject(id, backup, Buffer.byteLength(body));
}

/** Lista instantáneas (más recientes primero). Ficheros corruptos se omiten. */
export function listSnapshots(dir?: string): SnapshotMeta[] {
  const outDir = dir ?? getBackupsDir();
  let files: string[] = [];
  try {
    files = fs.readdirSync(outDir).filter((f) => FILE_RE.test(f));
  } catch {
    return [];
  }
  const out: SnapshotMeta[] = [];
  for (const f of files) {
    try {
      const full = path.join(outDir, f);
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      const obj = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (obj?.format !== 'bundeck-backup' || typeof obj?.data !== 'object') continue;
      out.push(metaFromObject(f, obj, st.size));
    } catch { /* corrupto: se omite */ }
  }
  out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || (a.id < b.id ? -1 : 1));
  return out;
}

/** Lee una instantánea (lanza si el id es inválido o no existe). */
export function loadSnapshot(id: string, dir?: string): BackupObject {
  const outDir = dir ?? getBackupsDir();
  const full = fileFor(outDir, id);
  if (!full) throw new Error(`Instantánea inválida: ${JSON.stringify(id)}`);
  let obj: any = null;
  try {
    obj = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    throw new Error(`Instantánea no encontrada: ${id}`);
  }
  const v = validateBackup(obj);
  if (!v.valid) throw new Error(`Instantánea corrupta: ${v.errors.join('; ')}`);
  return obj as BackupObject;
}

/** Borra una instantánea. Devuelve false si no existía. */
export function deleteSnapshot(id: string, dir?: string): boolean {
  const outDir = dir ?? getBackupsDir();
  const full = fileFor(outDir, id);
  if (!full) throw new Error(`Instantánea inválida: ${JSON.stringify(id)}`);
  try {
    fs.rmSync(full, { force: true });
    return true;
  } catch {
    return false;
  }
}

function currentCounts(db: DatabaseService): Record<string, number> {
  const profiles = (() => {
    try {
      return db.getProfiles();
    } catch {
      return [];
    }
  })();
  let pages = 0;
  let buttons = 0;
  for (const p of profiles) {
    let pgs: any[] = [];
    try {
      pgs = db.getPagesByProfile(p.id);
    } catch { /* noop */ }
    pages += pgs.length;
    for (const pg of pgs) {
      try {
        buttons += db.getButtonsByPage(pg.id).length;
      } catch { /* noop */ }
    }
  }
  const len = (fn: () => any[]): number => {
    try {
      const v = fn();
      return Array.isArray(v) ? v.length : 0;
    } catch {
      return 0;
    }
  };
  let settings = 0;
  try {
    settings = Object.keys(db.getAllSettings()).length;
  } catch { /* noop */ }
  return {
    profiles: profiles.length,
    pages,
    buttons,
    widgets: len(() => db.listWidgets()),
    flows: len(() => db.listFlows()),
    automations: len(() => db.listAutomations()),
    variables: len(() => (db as any).listVariables?.() ?? (db as any).listVariableRows?.() ?? []),
    assets: len(() => db.listAssets()),
    plugins: len(() => db.getPlugins()),
    settings,
    devices: len(() => (db as any).listDevices?.() ?? []),
    assignments: len(() => (db as any).listAllAssignments?.() ?? []),
  };
}

/** Compara una instantánea con el estado actual (solo lectura). */
export function diffBackup(db: DatabaseService, snapshotId: string, obj: BackupObject): BackupDiff {
  const cur = currentCounts(db);
  const snapCounts = countsOf((obj as any)?.data ?? {});
  const sections = [...BACKUP_SECTIONS].map((s) => ({
    section: s,
    current: cur[s] ?? 0,
    snapshot: snapCounts[s] ?? 0,
  }));
  const snapPages: any[] = Array.isArray((obj as any)?.data?.pages) ? (obj as any).data.pages : [];
  const byId = new Map<string, any>();
  for (const p of db.getProfiles()) {
    for (const pg of db.getPagesByProfile(p.id)) byId.set(pg.id, pg);
  }
  const snapById = new Map<string, any>(snapPages.map((p: any) => [p?.id, p]));
  const pages: PageDiff[] = [];
  for (const sp of snapPages) {
    if (!sp || typeof sp.id !== 'string') continue;
    const live = byId.get(sp.id);
    if (!live) {
      pages.push({ id: sp.id, profileId: sp.profile_id ?? null, name: sp.name ?? sp.id, status: 'removed' });
    } else {
      const modified = live.name !== sp.name || Number(live.order_idx ?? 0) !== Number(sp.order_idx ?? 0);
      pages.push({
        id: sp.id,
        profileId: sp.profile_id ?? live.profile_id ?? null,
        name: sp.name ?? live.name ?? sp.id,
        status: modified ? 'modified' : 'same',
      });
    }
  }
  for (const [id, live] of byId) {
    if (!snapById.has(id)) {
      pages.push({ id, profileId: live.profile_id ?? null, name: live.name ?? id, status: 'added' });
    }
  }
  pages.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  void safeVersion;
  return { snapshotId, createdAt: (obj as any)?.createdAt, sections, pages };
}
