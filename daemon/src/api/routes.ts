/**
 * API dispatcher of the daemon.
 *
 * The logic lives in submodules (profiles/pages/buttons/actions/plugins/
 * system/mcp/jobs/admin); here they are only chained IN THE SAME ORDER as the
 * original if-chain, so URLs, codes and payloads do not change.
 *
 * To add a new family: create `api/<familia>.ts` with an `ApiHandler`
 * and add it to HANDLERS in the position it belongs.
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
import { handleVirtualDecks } from './virtual-decks';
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
  handleFiles, // /api/v1/files/select (native dialog, local session only)
  handleDevices, // BEFORE profiles: /profiles/:id/assignments matches its prefix
  handleInput, // /api/v1/input/* (keypads externos: keyboards/learn/status)
  handleProfiles,
  handlePages,
  // press-logs BEFORE buttons: the `/api/v1/buttons/:id` prefix
  // (GET/DELETE) would swallow `/buttons/:id/logs` and DELETE would delete the
  // button instead of the history.
  handlePressLogs,
  handleButtons, // includes /buttons/reorder (before /buttons/:id)
  handleEncoders, // /api/v1/encoders* (dials per page, item 231)
  handleActions,
  handleFlows, // /api/v1/buttons/press, /flows/*, /flow-scripts/*, /flow-automations/*, /flow-vars/*
  handleVariables, // /api/v1/variables (daemon variables service)
  handleCatalog, // /api/v1/catalog (read-only, offline)
  handlePlugins, // includes /marketplace and /plugins/* (excludes /plugins/actions from the prefix)
  handleMcp,
  handleBackups, // /api/v1/backups/* (export/validate/restore + progreso WS)
  handleGallery, // /api/v1/gallery/* (demo templates installable in 1 click)
  handleStreamDeck, // /api/v1/streamdeck/* (detect/validate/import + progreso WS)
  handleVirtualDecks, // /api/v1/virtual-decks* (user definitions, item 241; plural: never the dev simulator paths below)
  handleVirtualDeck, // /api/v1/devices/virtual-deck/* (dev simulator, item 234: flag + host-only)
  handleSessions, // /api/v1/sessions/* + /api/v1/navigate (views per device)
  handleShortcuts, // /api/v1/shortcuts/* (global shortcuts: trigger + list)
  handleHotkeyCapture, // /api/v1/hotkey-capture/* (global capture via launcher)
  handleWebhooks, // /api/v1/webhooks/* (local CRUD + token trigger, LAN ONLY: relay→403)
  handleJobs,
  handleUpdates, // /api/v1/update/status|check|download|apply (status for the front-end)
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
