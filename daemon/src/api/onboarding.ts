/**
 * Rutas del wizard de primer arranque (Fase 1 paridad DashHub).
 *
 * - POST /api/v1/onboarding/style {style:'minimal'|'complete'} — aplica el
 *   estilo elegido en el wizard (ver applyOnboardingStyle en
 *   default-profile.ts: Minimal es todo-o-nada y nunca toca trabajo del
 *   usuario; Complete no toca perfiles).
 * - GET /api/v1/onboarding/detect — detección de apps/plugins por la
 *   allowlist cerrada del daemon (onboarding-detect.ts): por plugin
 *   built-in, enabled/inUse de la BD y señal contrastada
 *   (process/binary/path) o unknown si el plugin no declara señal.
 * - GET /api/v1/onboarding/packs — catálogo Fase 2A (packs.ts) con la
 *   estructura completa para la preview viva; POST .../packs/apply aplica
 *   packs/páginas sueltas en finish de forma aditiva e idempotente.
 *
 * Misma superficie/autenticación que el resto de endpoints locales de la
 * API (sin auth por ruta en el dispatcher; la protección LAN/túnel vive en
 * server.ts, igual que para /plugins o /profiles).
 */
import { jsonResponse } from './http-helpers';
import { applyOnboardingStyle, resolveSeedLocale, type OnboardingStyle } from '../default-profile';
import { buildOnboardingDetection } from '../onboarding-detect';
import { applyOnboardingPacks, buildPacks } from '../packs';
import type { ApiHandler } from './types';

export const handleOnboarding: ApiHandler = async (_req, { method, path, db, services }) => {
  if (path === '/api/v1/onboarding/style') {
    if (method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
    let body: any = null;
    try { body = await _req.json(); } catch { body = null; }
    const style = String(body?.style ?? '') as OnboardingStyle;
    if (style !== 'minimal' && style !== 'complete') {
      return jsonResponse({ error: "style must be 'minimal' or 'complete'" }, 400);
    }
    const result = applyOnboardingStyle(db, style);
    return jsonResponse(result);
  }

  if (path === '/api/v1/onboarding/packs') {
    if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405);
    // Mismo patrón de locale que el seed (ui.language → SO → en). La
    // estructura completa alimenta la preview viva del wizard.
    return jsonResponse({ packs: buildPacks(resolveSeedLocale(db)) });
  }

  if (path === '/api/v1/onboarding/packs/apply') {
    if (method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
    let body: any = null;
    try { body = await _req.json(); } catch { body = null; }
    const packIds = Array.isArray(body?.packIds) ? body.packIds.map(String) : [];
    const pageSpecIds = Array.isArray(body?.pageSpecIds) ? body.pageSpecIds.map(String) : [];
    // Fase C4: autos del pack (opción b: el wizard materializa; el daemon
    // valida en applyOnboardingPacks contra pack.autos y persiste).
    const autosEnabled = body?.autosEnabled !== false;
    const packAutomations = Array.isArray(body?.packAutomations) ? body.packAutomations.slice(0, 100) : [];
    try {
      const result = applyOnboardingPacks(db, { packIds, pageSpecIds, autosEnabled, packAutomations }, undefined, {
        isPluginUsable: (id: string) => {
          const detailed = (services as any)?.pluginLoader?.listDetailed?.() as any[] | undefined;
          const det = detailed?.find((p: any) => String(p?.id) === id);
          if (det) return det.enabled !== false && !(Array.isArray(det.missing) && det.missing.length);
          const row: any = db.getPlugin(id);
          return !!row && row.enabled !== 0 && row.enabled !== false;
        },
      });
      return jsonResponse(result);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Ids desconocidos son error del cliente; el resto (fallo a mitad de
      // creación) también se reporta sin persistir nada más: el wizard
      // muestra el error y el reintento continúa por los marcadores.
      return jsonResponse({ error: msg }, 400);
    }
  }

  if (path === '/api/v1/onboarding/detect') {
    if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405);
    const result = await buildOnboardingDetection(db);
    return jsonResponse(result);
  }
  return null;
};
