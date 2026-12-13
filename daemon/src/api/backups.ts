/**
 * Rutas `/api/v1/backups/*` — backups completos y restore selectivo.
 *
 * - `GET /api/v1/backups/export[?sections=a,b]` → backup JSON versionado.
 * - `POST /api/v1/backups/validate` { backup } → { valid, errors, warnings, info }.
 * - `POST /api/v1/backups/restore` { backup, sections?, mode? } → valida
 *   (400 si inválido) e importa; progreso por WS (`backup.progress`, topic
 *   `backups`): started → progress* → done/error.
 */
import { buildBackup, buildProfileBackup, validateBackup, restoreBackup, BACKUP_SECTIONS } from '../backup';
import { listSnapshots, saveSnapshot, loadSnapshot, deleteSnapshot, diffBackup } from '../backup-store';
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';

function emit(ws: any, event: string, payload: any): void {
  try { ws?.broadcast(event, payload, 'backups'); } catch { /* noop */ }
}

function parseSections(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean)
    .filter((s) => (BACKUP_SECTIONS as readonly string[]).includes(s));
  return list.length ? [...new Set(list)] : [];
}

export const handleBackups: ApiHandler = async (_req, { url, method, path, db, services }) => {
  // ---- Historial de instantáneas versionadas ----
  if (path === '/api/v1/backups' && method === 'GET') {
    return jsonResponse({ snapshots: listSnapshots() });
  }

  if (path === '/api/v1/backups/snapshot' && method === 'POST') {
    let body: any = {};
    try { body = await _req.json(); } catch { body = {}; }
    const name = typeof body?.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : undefined;
    try {
      const meta = saveSnapshot(db, name);
      emit(services.wsManager, 'backup.progress', { stage: 'done', done: 1, total: 1, message: `Instantánea ${meta.id}`, ts: Date.now() });
      return jsonResponse(meta, 201);
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  }

  const scopedMatch = path.match(/^\/api\/v1\/backups\/([^/]+)\/(diff|restore)$/);
  if (scopedMatch && (method === 'GET' || method === 'POST')) {
    const id = decodeURIComponent(scopedMatch[1]);
    const op = scopedMatch[2];
    let backup: any = null;
    try {
      backup = loadSnapshot(id);
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 404);
    }
    if (op === 'diff') {
      if (method !== 'GET') return jsonResponse({ error: 'Método no permitido' }, 405);
      return jsonResponse(diffBackup(db, id, backup));
    }
    // op === 'restore'
    let body: any = {};
    try { body = await _req.json(); } catch { body = {}; }
    const sections = Array.isArray(body?.sections)
      ? body.sections.filter((s: unknown) => typeof s === 'string' && (BACKUP_SECTIONS as readonly string[]).includes(s))
      : undefined;
    const pages = Array.isArray(body?.pages)
      ? [...new Set(body.pages.filter((p: unknown) => typeof p === 'string' && p))]
      : undefined;
    const mode = body?.mode === 'clean' ? 'clean' : 'merge';
    try {
      const result = restoreBackup(db, backup, {
        sections,
        pages: pages?.length ? pages : undefined,
        mode,
        onProgress: (stage, done, total, message) => {
          emit(services.wsManager, 'backup.progress', { stage, done, total, message, mode, ts: Date.now() });
        },
      });
      try {
        db.addLog({ level: 'info', message: `backup:restore-snapshot ${mode}`, meta: { id, sections: result.sections, restored: result.restored }, ts: Date.now() });
      } catch { /* noop */ }
      return jsonResponse(result);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return jsonResponse({ error: msg }, 400);
    }
  }

  const deleteMatch = path.match(/^\/api\/v1\/backups\/([^/]+)$/);
  if (deleteMatch && method === 'DELETE') {
    const id = decodeURIComponent(deleteMatch[1]);
    try {
      const ok = deleteSnapshot(id);
      return jsonResponse({ deleted: ok });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
    }
  }

  const profileExportMatch = path.match(/^\/api\/v1\/backups\/profiles\/([^/]+)\/export$/);
  if (profileExportMatch && method === 'GET') {
    const profileId = decodeURIComponent(profileExportMatch[1]);
    const backup = buildProfileBackup(db, profileId);
    return backup
      ? jsonResponse(backup)
      : jsonResponse({ error: 'Profile not found' }, 404);
  }

  if (path === '/api/v1/backups/export') {
    if (method === 'GET') {
      const sections = parseSections(url.searchParams.get('sections'));
      const backup = buildBackup(db, sections ? { sections } : undefined);
      return jsonResponse(backup);
    }
    if (method === 'POST') {
      let body: any = {};
      try { body = await _req.json(); } catch { body = {}; }
      const sections = Array.isArray(body?.sections)
        ? body.sections.filter((s: unknown) => typeof s === 'string' && (BACKUP_SECTIONS as readonly string[]).includes(s))
        : undefined;
      const backup = buildBackup(db, sections ? { sections } : undefined);
      return jsonResponse(backup);
    }
  }

  if (path === '/api/v1/backups/validate') {
    if (method === 'POST') {
      let body: any = {};
      try { body = await _req.json(); } catch { body = {}; }
      const v = validateBackup(body?.backup ?? body);
      return jsonResponse(v, v.valid ? 200 : 400);
    }
  }

  if (path === '/api/v1/backups/restore') {
    if (method === 'POST') {
      let body: any = {};
      try { body = await _req.json(); } catch { body = {}; }
      const backup = body?.backup ?? body;
      const sections = Array.isArray(body?.sections)
        ? body.sections.filter((s: unknown) => typeof s === 'string')
        : undefined;
      const mode = body?.mode === 'clean' ? 'clean' : 'merge';

      // Validación pre-restore (sin tocar la BD).
      const pre = validateBackup(backup);
      if (!pre.valid) {
        emit(services.wsManager, 'backup.progress', { stage: 'error', done: 0, total: 1, message: pre.errors.join('; '), ts: Date.now() });
        return jsonResponse(pre, 400);
      }

      try {
        const result = restoreBackup(db, backup, {
          sections,
          mode,
          onProgress: (stage, done, total, message) => {
            emit(services.wsManager, 'backup.progress', { stage, done, total, message, mode, ts: Date.now() });
            // Espejo en 'system' para clientes suscritos solo a logs/sistema.
            try { services.wsManager?.broadcast('backup.progress', { stage, done, total, message, mode, ts: Date.now() }, 'system'); } catch { /* noop */ }
          },
        });
        try {
          db.addLog({ level: 'info', message: `backup:restore ${mode}`, meta: { sections: result.sections, restored: result.restored }, ts: Date.now() });
        } catch { /* noop */ }
        return jsonResponse(result);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        emit(services.wsManager, 'backup.progress', { stage: 'error', done: 0, total: 1, message: msg, ts: Date.now() });
        return jsonResponse({ error: msg }, 400);
      }
    }
  }

  return null;
};
