/**
 * Rutas del wizard de primer arranque (Fase 1 paridad DashHub).
 *
 * - POST /api/v1/onboarding/style {style:'minimal'|'complete'} — aplica el
 *   estilo elegido en el wizard (ver applyOnboardingStyle en
 *   default-profile.ts: Minimal es todo-o-nada y nunca toca trabajo del
 *   usuario; Complete no toca perfiles).
 * - GET /api/v1/onboarding/detect — detección de apps/plugins (llega en la
 *   tarea 1.3, mismo fichero).
 *
 * Misma superficie/autenticación que el resto de endpoints locales de la
 * API (sin auth por ruta en el dispatcher; la protección LAN/túnel vive en
 * server.ts, igual que para /plugins o /profiles).
 */
import { jsonResponse } from './http-helpers';
import { applyOnboardingStyle, type OnboardingStyle } from '../default-profile';
import type { ApiHandler } from './types';

export const handleOnboarding: ApiHandler = async (_req, { method, path, db }) => {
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
  return null;
};
