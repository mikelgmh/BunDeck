/**
 * Dispatcher de la API del daemon.
 *
 * La lógica vive en submódulos (profiles/pages/buttons/actions/plugins/
 * system/mcp/jobs/admin); aquí solo se encadenan EN EL MISMO ORDEN que el
 * if-chain original, así que URLs, códigos y payloads no cambian.
 *
 * Para añadir una familia nueva: crea `api/<familia>.ts` con un `ApiHandler`
 * y añádelo a HANDLERS en la posición que le corresponda.
 */
import { DatabaseService } from '../db';
import { jsonResponse, errorResponse } from './http-helpers';
import type { APIServices, ApiHandler } from './types';
import { handleProfiles } from './profiles';
import { handleDevices } from './devices';
import { handleInput } from './input';
import { handlePages } from './pages';
import { handleButtons } from './buttons';
import { handleEncoders } from './encoders';
import { handleActions } from './actions';
import { handlePressLogs } from './press-logs';
import { handleFlows } from './flows';
import { handleVariables } from './variables';
import { handleCatalog } from './catalog';
import { handlePlugins } from './plugins';
import { handleSystem } from './system';
import { handleFiles } from './files';
import { handleMcp } from './mcp';
import { handleBackups } from './backups';
import { handleGallery } from './gallery';
import { handleStreamDeck } from './streamdeck';
import { handleVirtualDeck } from './virtual-deck';
import { handleSessions } from './sessions';
import { handleShortcuts } from './shortcuts';
import { handleHotkeyCapture } from './hotkey-capture';
import { handleWebhooks } from './webhooks';
import { handleJobs } from './jobs';
import { handleUpdates } from './updates';
import { handleAdmin } from './admin';
import { handleRemote } from './remote';

export type { APIServices } from './types';

const HANDLERS: ApiHandler[] = [
  handleSystem, // /api/v1/test, /config, assets, logs, settings, windows, metrics, version, devices, network
  handleFiles, // /api/v1/files/select (diálogo nativo, solo sesión local)
  handleDevices, // ANTES que perfiles: /profiles/:id/assignments matchea su prefijo
  handleInput, // /api/v1/input/* (keypads externos: keyboards/learn/status)
  handleProfiles,
  handlePages,
  // press-logs ANTES que buttons: el prefijo `/api/v1/buttons/:id`
  // (GET/DELETE) se tragaría `/buttons/:id/logs` y el DELETE borraría el
  // botón en vez del historial.
  handlePressLogs,
  handleButtons, // incluye /buttons/reorder (antes que /buttons/:id)
  handleEncoders, // /api/v1/encoders* (diales por página, item 231)
  handleActions,
  handleFlows, // /api/v1/buttons/press, /flows/*, /flow-scripts/*, /flow-automations/*, /flow-vars/*
  handleVariables, // /api/v1/variables (servicio daemon de variables)
  handleCatalog, // /api/v1/catalog (solo lectura, offline)
  handlePlugins, // incluye /marketplace y /plugins/* (excluye /plugins/actions del prefijo)
  handleMcp,
  handleBackups, // /api/v1/backups/* (export/validate/restore + progreso WS)
  handleGallery, // /api/v1/gallery/* (plantillas demo instalables en 1 clic)
  handleStreamDeck, // /api/v1/streamdeck/* (detect/validate/import + progreso WS)
  handleVirtualDeck, // /api/v1/devices/virtual-deck/* (simulador dev, item 234: flag + solo-anfitrión)
  handleSessions, // /api/v1/sessions/* + /api/v1/navigate (vistas por dispositivo)
  handleShortcuts, // /api/v1/shortcuts/* (atajos globales: trigger + lista)
  handleHotkeyCapture, // /api/v1/hotkey-capture/* (grabación global vía launcher)
  handleWebhooks, // /api/v1/webhooks/* (CRUD local + disparo por token, SOLO LAN: relay→403)
  handleJobs,
  handleUpdates, // /api/v1/update/status|check|download|apply (estado para el front)
  handleAdmin, // /admin/shutdown + /admin/reset + /update (501)
  handleRemote, // /api/v1/remote/* (E2E relay client)
];

export async function setupAPIRoutes(req: Request, services: APIServices): Promise<Response> {
  const url = new URL(req.url);
  const method = req.method;
  const path = url.pathname;

  const db = new DatabaseService();

  try {
    for (const handler of HANDLERS) {
      const res = await handler(req, { url, method, path, db, services });
      if (res) return res;
    }

    // 404 - Route not found
    return jsonResponse({ error: 'API endpoint not found' }, 404);
  } catch (error) {
    console.error('API Error:', error);
    return errorResponse('Internal server error', error);
  }
}
