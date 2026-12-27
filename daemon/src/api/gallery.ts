/**
 * Routes `/api/v1/gallery*` — gallery of demo templates installable in 1 click.
 *
 * Templates come from the seed specs (`default-profile.ts`: default,
 * work, gaming) in the effective locale, without touching the DB:
 * - `GET /api/v1/gallery` → { templates: [{ id, name, description, locale,
 *   pages: [{ name, cols, rows, layoutMode, buttons }], counts }] }.
 * - `POST /api/v1/gallery/install` { templateId } → ALWAYS creates a new profile
 *   («{Name}» + suffix if there is a collision) with fresh IDs and returns
 *   { profileId, profileName, pages: [{ id, name }] }.
 */
import crypto from 'node:crypto';
import { buildSeedSpecs, resolveSeedLocale, type SeedLocale } from '../default-profile';
import type { DatabaseService } from '../db';
import { jsonResponse } from './http-helpers';
import type { ApiHandler } from './types';

function newId(prefix: string): string {
  try {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  } catch {
    return `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  }
}

function uniqueProfileName(db: DatabaseService, base: string): string {
  const clean = (base ?? '').trim() || 'Plantilla';
  const existing = new Set(db.getProfiles().map((p) => p.name));
  if (!existing.has(clean)) return clean;
  let n = 2;
  while (existing.has(`${clean} ${n}`)) n++;
  return `${clean} ${n}`;
}

function templateList(db: DatabaseService, locale: SeedLocale) {
  return buildSeedSpecs(locale).map((spec) => {
    let buttons = 0;
    const pages = spec.pages.map((pg) => {
      const n = pg.widgets ? pg.widgets.length : pg.buttons.length;
      buttons += n;
      return { name: pg.name, cols: pg.cols, rows: pg.rows, layoutMode: pg.layoutMode, buttons: n };
    });
    return {
      id: spec.profileId,
      name: spec.name,
      description: spec.description,
      locale,
      gridCols: spec.gridCols,
      gridRows: spec.gridRows,
      pages,
      counts: { pages: pages.length, buttons },
    };
  });
}

export const handleGallery: ApiHandler = async (req, { method, path, db }) => {
  if (path === '/api/v1/gallery' && method === 'GET') {
    const locale = resolveSeedLocale(db);
    return jsonResponse({ templates: templateList(db, locale), locale });
  }

  if (path === '/api/v1/gallery/install' && method === 'POST') {
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const templateId = typeof body?.templateId === 'string' ? body.templateId : '';
    const locale = resolveSeedLocale(db);
    const spec = buildSeedSpecs(locale).find((s) => s.profileId === templateId);
    if (!spec) {
      return jsonResponse({ error: `Plantilla desconocida: ${JSON.stringify(templateId)}` }, 400);
    }
    const profileName = uniqueProfileName(db, spec.name);
    const profileId = newId('prof');
    const createdPages: Array<{ id: string; name: string }> = [];
    db.transaction(() => {
      db.createProfile({
        id: profileId,
        name: profileName,
        data: {
          description: spec.description,
          gridCols: spec.gridCols,
          gridRows: spec.gridRows,
          seed: { template: spec.profileId, locale },
        },
      });
      spec.pages.forEach((pg, order) => {
        const pageId = newId('page');
        db.createPage({
          id: pageId,
          profile_id: profileId,
          name: pg.name,
          order_idx: order,
          is_folder: 0,
          grid_cols: pg.cols,
          grid_rows: pg.rows,
          data: { layoutMode: pg.layoutMode, description: pg.description },
        } as any);
        createdPages.push({ id: pageId, name: pg.name });
        if (pg.widgets) {
          let pos = 0;
          for (const w of pg.widgets) {
            db.createButtonWidget({
              id: newId('btn'),
              page_id: pageId,
              position: pos++,
              kind: 'action_button',
              x: w.x,
              y: w.y,
              w: w.w,
              h: w.h,
              data: w.data,
            });
          }
        } else {
          for (const b of pg.buttons) {
            db.createButtonWidget({
              id: newId('btn'),
              page_id: pageId,
              position: b.position,
              kind: 'action_button',
              data: b.data,
            });
          }
        }
      });
    });
    try {
      db.addLog?.({
        level: 'info',
        message: 'gallery:install',
        meta: { templateId, profileId, profileName },
        ts: Date.now(),
      } as any);
    } catch { /* noop */ }
    return jsonResponse({ profileId, profileName, templateId, locale, pages: createdPages }, 201);
  }

  return null;
};
