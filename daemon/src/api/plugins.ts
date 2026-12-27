/**
 * Routes `/api/v1/plugins*` and `/api/v1/marketplace` — plugin lifecycle management
 * (install/enable/settings/Elgato key/Elgato import/upload).
 *
 * NOTICE: `/api/v1/plugins/actions` is excluded from the `/api/v1/plugins/` prefix
 * (same guard as the original routes.ts).
 */
import { importElgatoPlugin } from '../elgato/import';
import { jsonResponse } from './http-helpers';
import { localizeManifest, localizeSettingsBundle, localizeTextValue } from '../plugins/plugin-i18n';
import type { ApiHandler } from './types';

/** Result of the immediate RPC probe after saving the token (best-effort). */
export type DiscordRpcProbe = 'connected' | 'closed' | 'unknown';

/**
 * Immediate RPC probe (best-effort, ~5 s): runs `discord.status` through the
 * same path as the dialog (`POST .../key {action:'status'}`) and maps to
 * `connected` | `closed` | `unknown`. It never throws: if the probe fails, the
 * token is still saved and `unknown` is returned.
 */
export async function probeDiscordRpc(
  services: any,
  timeoutMs = 5000
): Promise<{ rpc: DiscordRpcProbe; detail?: any }> {
  try {
    const exec = services?.actionRunner?.executeAction;
    if (typeof exec !== 'function') return { rpc: 'unknown' };
    const run = exec.call(services.actionRunner,
      { type: 'discord.status', parameters: {} },
      { timestamp: Date.now(), pressType: 'short', quiet: true } as any
    );
    const res: any = await Promise.race([
      run,
      new Promise((_, reject) => setTimeout(() => reject(new Error('probe-timeout')), timeoutMs)),
    ]);
    const result = res?.result ?? res ?? {};
    const status = result?.status ?? result?.result?.status;
    if (status === 'connected') return { rpc: 'connected', detail: result };
    if (status === 'discord-closed') return { rpc: 'closed', detail: result };
    if (result?.code === 'discord-closed') return { rpc: 'closed', detail: result };
    return { rpc: 'unknown', detail: result };
  } catch {
    return { rpc: 'unknown' };
  }
}

export const handlePlugins: ApiHandler = async (_req, { url, method, path, db, services }) => {
  if (path === '/api/v1/plugins') {
    if (method === 'GET') {
      const detailed = services.pluginLoader.listDetailed();
      const loadedPlugins = Array.from(services.pluginLoader.getLoadedPlugins().entries());
      const installed = db.getPlugins();

      return jsonResponse({
        installed,
        loaded: loadedPlugins.map(([id, plugin]) => ({
          id,
          manifest: plugin.manifest,
          enabled: plugin.enabled,
        })),
        // Enriched detail for the manager (installed + state + errors)
        detailed,
      });
    }
  }

  // Marketplace: remote registry (list of installable plugins)
  if (path === '/api/v1/marketplace') {
    if (method === 'GET') {
      try {
        const registryUrl =
          db.getSetting('marketplace.registry_url') || process.env.BUNDECK_MARKETPLACE_URL || '';
        if (!registryUrl) {
          return jsonResponse({
            plugins: [],
            registryUrl: null,
            hint: 'Configura marketplace.registry_url (settings) con la URL del registry JSON',
          });
        }
        const res = await fetch(registryUrl);
        if (!res.ok) return jsonResponse({ error: `Registry respondió ${res.status}` }, 502);
        const data = await res.json();
        const plugins = Array.isArray(data) ? data : (data.plugins ?? []);
        return jsonResponse({ plugins, registryUrl });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 502);
      }
    }
  }

  if (path === '/api/v1/plugins/install') {
    if (method === 'POST') {
      try {
        const body = await _req.json();
        const { sourceType, url: pluginUrl, path: dirPath, dir, ref, version, checksum, force, origin } = body ?? {};
        void version;
        const localDir = dirPath ?? dir;
        const prog = (stage: string, message: string) =>
          services.wsManager.broadcast(
            'plugin.install-progress',
            { key: pluginUrl ?? localDir ?? '', stage, message, ts: Date.now() },
            'plugins'
          );
        let id: string;
        const looksZip = typeof pluginUrl === 'string' && /\.zip(\?|#|$)/i.test(pluginUrl);
        if (sourceType === 'directory' || (!sourceType && localDir && !pluginUrl)) {
          if (!localDir || typeof localDir !== 'string') return jsonResponse({ error: 'path requerido (carpeta local del plugin)' }, 400);
          id = await services.pluginLoader.installPluginFromDirectory(localDir, {
            force: !!force,
            origin: origin ?? localDir,
            onProgress: prog,
          });
        } else if (sourceType === 'git' || (!sourceType && pluginUrl && !looksZip)) {
          if (!pluginUrl) return jsonResponse({ error: 'url requerida para git' }, 400);
          id = await services.pluginLoader.installPluginFromGit(pluginUrl, {
            ref,
            force: !!force,
            onProgress: prog,
          });
        } else if (sourceType === 'marketplace' || sourceType === 'url' || (pluginUrl && looksZip)) {
          if (!pluginUrl) return jsonResponse({ error: 'url requerida' }, 400);
          if (!looksZip) {
            // Marketplace pointing at a git repo: clone, do not download a zip
            id = await services.pluginLoader.installPluginFromGit(pluginUrl, {
              ref,
              force: !!force,
              onProgress: prog,
            });
            // Mark the marketplace origin even if it comes from git
            try {
              db.upsertPluginRecord({ id, source_type: 'marketplace', origin: origin ?? pluginUrl } as any);
            } catch {}
          } else {
            id = await services.pluginLoader.installPluginFromUrl(pluginUrl, {
              force: !!force,
              checksum,
              origin: origin ?? pluginUrl,
              sourceType: 'marketplace',
              onProgress: prog,
            });
          }
        } else {
          return jsonResponse({ error: 'sourceType inválido (git | marketplace | url | directory)' }, 400);
        }
        const plugin = db.getPlugin(id);
        services.wsManager.broadcastPluginInstalled(id, plugin);
        const status = services.pluginLoader.getStatus(id) as any;
        const extra =
          status?.sourceType === 'elgato'
            ? {
                elgato: true,
                note:
                  status?.status === 'active'
                    ? 'Plugin Elgato habilitado por defecto (shim en-Worker, arranque perezoso).'
                    : `Plugin Elgato: ${status?.status ?? 'instalado'}`,
              }
            : {};
        return jsonResponse({ success: true, pluginId: id, plugin, ...extra }, 201);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
  }

  // ---- Elgato import (.sdPlugin / git repo). Shim mode: converts,
  // compiles from sources if needed (DeckCal brings src/, not bin/),
  // installs pure-JS dependencies with bun (npm fallback, non-blocking) and
  // generates the in-Worker bridge (shim-bridge.js). Enabled by default with
  // lazy startup (no node processes). needs-manual if native,
  // dial-only or missing CodePath. With dryRun, report only.
  if (path === '/api/v1/plugins/import-elgato') {
    if (method === 'POST') {
      try {
        const body = await _req.json().catch(() => ({}));
        const { url: elgatoUrl, dir, zipPath, dryRun } = body ?? {};
        if (!elgatoUrl && !dir && !zipPath) {
          return jsonResponse({ error: 'url (repo git o .streamDeckPlugin), dir o zipPath requerido' }, 400);
        }
        const key = elgatoUrl ?? dir ?? zipPath ?? '';
        const prog = (stage: string, message: string) =>
          services.wsManager.broadcast('plugin.install-progress', { key, stage, message, ts: Date.now() }, 'plugins');
        const result = await importElgatoPlugin(db, { url: elgatoUrl, dir, zipPath }, { dryRun: !!dryRun, onProgress: prog });
        if (!result.installed) {
          services.wsManager.broadcast(
            'plugin.install-progress',
            { key, stage: 'done', message: 'Diagnóstico completado (no instalado)', ts: Date.now() },
            'plugins'
          );
        } else {
          // Enabled by default: lazy shim registration in the background
          // (without blocking the response; progress goes over WS).
          try {
            const rec = db.getPlugin(result.pluginId) as any;
            if (rec && Number(rec.enabled) === 1 && (rec.status === 'active' || rec.status === 'elgato-stopped')) {
              void services.pluginLoader.loadElgatoPlugin(result.pluginId).catch(() => {});
            }
          } catch {}
        }
        return jsonResponse(result, result.installed ? 201 : 200);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
  }

  if (path === '/api/v1/plugins/upload') {
    if (method === 'POST') {
      try {
        const form = await _req.formData();
        const file = form.get('file') as any;
        const force = form.get('force') === 'true' || form.get('force') === '1';
        if (!file) return jsonResponse({ error: 'file requerido (.zip)' }, 400);
        const name = (file.name ?? 'plugin.zip') as string;
        if (!/\.(zip|plectro)$/i.test(name)) return jsonResponse({ error: 'Solo .zip / .plectro' }, 400);
        const tmp = `${process.cwd()}/.upload_${Date.now()}.zip`;
        const { writeFile } = await import('fs/promises');
        await writeFile(tmp, Buffer.from(await file.arrayBuffer()));
        try {
          const id = await services.pluginLoader.installPluginFromZip(tmp, { force });
          const plugin = db.getPlugin(id);
          services.wsManager.broadcastPluginInstalled(id, plugin);
          return jsonResponse({ success: true, pluginId: id, plugin }, 201);
        } finally {
          try {
            (await import('fs')).rmSync(tmp, { force: true });
          } catch {}
        }
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
  }

  // Update check (manual): compares installed vs remote
  // (git tags or manifest/registry JSON). Emits WS `plugin.update-available`
  // for each one and `plugin.updates-checked` with the summary.
  if (path === '/api/v1/plugins/updates/check') {
    if (method === 'GET' || method === 'POST') {
      try {
        const { runUpdateCheck } = await import('../plugin-updates');
        const res = await runUpdateCheck({ db, broadcaster: services.wsManager as any });
        return jsonResponse(res);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    }
  }

  // Detail / enable-disable / uninstall / reload / rollback / update (routes with id)
  if (path.startsWith('/api/v1/plugins/') && !path.startsWith('/api/v1/plugins/actions')) {
    const rest = path.slice('/api/v1/plugins/'.length); // "<id>" or "<id>/<action>"
    const [rawId, sub] = rest.split('/');
    const pluginId = decodeURIComponent(rawId);

    if (!sub) {
      if (method === 'GET') {
        const status = services.pluginLoader.getStatus(pluginId);
        if (!status) return jsonResponse({ error: 'Plugin not found' }, 404);
        return jsonResponse(status);
      }
      if (method === 'PUT') {
        try {
          const body = await _req.json();
          const { enabled } = body ?? {};
          if (typeof enabled !== 'boolean') return jsonResponse({ error: 'enabled (boolean) requerido' }, 400);
          let ok = true;
          if (enabled) ok = await services.pluginLoader.enablePlugin(pluginId);
          else await services.pluginLoader.disablePlugin(pluginId);
          if (enabled && !ok) {
            const st = services.pluginLoader.getStatus(pluginId) as any;
            const err = st?.lastError ?? `No se pudo habilitar ${pluginId}`;
            return jsonResponse({ error: err, pluginId, enabled: true, ok: false }, 400);
          }
          services.wsManager.broadcastPluginEnabled(pluginId, enabled);
          return jsonResponse({ success: true, pluginId, enabled });
        } catch (e) {
          return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      }
      if (method === 'DELETE') {
        try {
          await services.pluginLoader.uninstallPlugin(pluginId);
          return jsonResponse({ success: true });
        } catch (e) {
          return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      }
    }

    if (sub === 'reload' && method === 'POST') {
      try {
        const ok = await services.pluginLoader.reloadPlugin(pluginId);
        return jsonResponse({ success: ok, pluginId });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
    // Read-only RPC probe (no code, no re-exchange shown): the callback page
    // uses it to Reintentar after `token-capture` with `rpc:closed`
    // (the OAuth code is single-use). Same path as the dialog
    // (`discord.status` via actionRunner).
    if (sub === 'rpc-probe' && pluginId === 'discord' && method === 'GET') {
      try {
        const { rpc, detail } = await probeDiscordRpc(services, 5000);
        return jsonResponse({ success: true, pluginId, rpc, detail: detail ?? null });
      } catch (e) {
        return jsonResponse({ success: true, pluginId, rpc: 'unknown' as DiscordRpcProbe });
      }
    }
    // General plugin settings (⋯ menu): schema + values + instructions
    if (sub === 'settings') {
      if (method === 'GET') {
        try {
          // Locale-aware: ?locale=es|en localizes schema (locale → en → flat)
          // and instructions from the manifest's i18n dict. With no locale,
          // raw bundle (compatibility).
          const bundle = services.pluginLoader.getPluginSettingsBundle(pluginId);
          const blocale = url.searchParams.get('locale');
          if (blocale === 'es' || blocale === 'en') {
            try {
              const loaded = services.pluginLoader.getPlugin(pluginId) as any;
              const manifest = loaded?.manifest ?? null;
              const localized = localizeSettingsBundle(bundle, blocale);
              if (manifest && typeof bundle.instructions === 'string') {
                (localized as any).instructions = localizeTextValue(manifest, 'instructions', blocale, bundle.instructions);
              }
              return jsonResponse(localized);
            } catch { /* fallback to raw */ }
          }
          return jsonResponse(bundle);
        } catch (e) {
          return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 404);
        }
      }
      if (method === 'PUT') {
        try {
          const body = await _req.json().catch(() => ({}));
          const values = await services.pluginLoader.savePluginSettings(pluginId, body?.values ?? {});
          services.wsManager.broadcastPluginSettings(pluginId);
          return jsonResponse({ success: true, pluginId, values });
        } catch (e) {
          return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
        }
      }
    }
    // Locally extracted OAuth token capture (Electrobun Web Player).
    // Generic: spotify (web-player) and discord (OAuth code → exchange).
    // Saves the WHOLE bundle (token + expiry + type) via savePluginSettings.
    if (sub === 'token-capture' && method === 'POST') {
      try {
        const body = await _req.json().catch(() => ({}));
        if (pluginId === 'spotify') {
          const { normalizeSpotifyTokenCapture } = await import('../plugins/spotify.plugin');
          const stored = normalizeSpotifyTokenCapture(body ?? {}, Date.now());
          const values = services.pluginLoader.savePluginSettings(pluginId, stored);
          // Clears pending login requests (explicit and in the background).
          try {
            db.deleteSetting('plugin.spotify.loginRequestedAt');
          } catch {}
          try {
            db.deleteSetting('plugin.spotify.autoRefreshRequestedAt');
          } catch {}
          services.wsManager.broadcastPluginSettings(pluginId);
          return jsonResponse({ success: true, pluginId, values, expiresAt: stored.tokenExpiresAt });
        }
        if (pluginId === 'discord') {
          const {
            normalizeDiscordTokenCapture,
            exchangeDiscordCode,
            exchangeDiscordCodeViaProxy,
            resolveDiscordClientId,
            resolveDiscordRedirectUri,
            resolveDiscordProxyUrl,
          } = await import('../plugins/discord-rpc');
          // Two shapes: { code } (exchanged via zero-config relay or
          // directly with your own ID+Secret) or direct tokens
          // { access_token | accessToken, ... }.
          const code = typeof body?.code === 'string' && body.code.trim() ? body.code.trim() : null;
          let stored: { accessToken: string; refreshToken: string; tokenType: string; obtainedAt: string; expiresAt: string; expiresIn: string };
          if (code) {
            const t0 = Date.now();
            try {
              const all = db.getPluginSettings('discord');
              const userClientId = String(all?.clientId ?? '').trim();
              const userSecret = String(all?.clientSecret ?? '').trim();
              const redirectUri = resolveDiscordRedirectUri(String(all?.redirectUri ?? ''));
              // Power user with own app: direct exchange with discord.com.
              if (userClientId && userSecret) {
                stored = await exchangeDiscordCode({ clientId: userClientId, clientSecret: userSecret, code, redirectUri });
              } else {
                // Zero-config: the secret lives only in the relay, never in the client.
                const clientCheck = resolveDiscordClientId(userClientId);
                const proxyUrl = resolveDiscordProxyUrl(String(all?.proxyUrl ?? ''));
                if (!clientCheck || !proxyUrl) {
                  return jsonResponse({ error: 'discord-not-configured: el maintainer aún no rellenó DEFAULT_DISCORD_CLIENT_ID / DEFAULT_DISCORD_PROXY_URL (ver docs/discord-app-setup.md). Mientras tanto usa el fallback de atajos globales.' }, 400);
                }
                stored = await exchangeDiscordCodeViaProxy({ code, redirectUri, proxyUrl });
              }
            } catch (e) {
              // Diagnostic in the daemon log (without the code: it is a single-use
              // secret). The message already carries Discord/relay status + error.
              const msg = e instanceof Error ? e.message : String(e);
              const errCode = typeof (e as any)?.code === 'string' ? ` [${(e as any).code}]` : '';
              console.warn(`[discord] token-capture: intercambio fallido${errCode} (${Date.now() - t0} ms): ${msg}`);
              return jsonResponse({ error: msg }, 400);
            }
          } else {
            stored = normalizeDiscordTokenCapture(body ?? {}, Date.now());
          }
          const values = services.pluginLoader.savePluginSettings(pluginId, {
            accessToken: stored.accessToken,
            refreshToken: stored.refreshToken,
            tokenExpiresAt: stored.expiresAt,
          });
          try {
            db.deleteSetting('plugin.discord.loginRequestedAt');
          } catch {}
          services.wsManager.broadcastPluginSettings(pluginId);
          // Immediate RPC probe (best-effort, ~5 s, throw-free): distinguishes
          // saved token (`closed`) from verified (`connected`). The token
          // stays saved even if the probe fails (`unknown`).
          let rpc: DiscordRpcProbe = 'unknown';
          try {
            rpc = (await probeDiscordRpc(services, 5000)).rpc;
          } catch {
            rpc = 'unknown';
          }
          return jsonResponse({ success: true, pluginId, values, expiresAt: stored.expiresAt, rpc });
        }
        return jsonResponse({ error: `token-capture no soportado para ${pluginId}` }, 400);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
    // Login signalling for the Electrobun host (polling):
    // the dialog requests login, the host sees it and opens the Web Player window.
    // Discord: also returns the authorizeUrl (the browser opens it).
    if (sub === 'login-request') {
      if (pluginId !== 'spotify' && pluginId !== 'discord') {
        return jsonResponse({ error: `login-request no soportado para ${pluginId}` }, 400);
      }
      if (pluginId === 'discord') {
        const { buildDiscordAuthorizeUrl, resolveDiscordClientId, resolveDiscordRedirectUri } = await import('../plugins/discord-rpc');
        if (method === 'POST') {
          const all = db.getPluginSettings('discord');
          const clientId = resolveDiscordClientId(String(all?.clientId ?? ''));
          const redirectUri = resolveDiscordRedirectUri(String(all?.redirectUri ?? ''));
          let authorizeUrl: string | null = null;
          try {
            authorizeUrl = clientId ? buildDiscordAuthorizeUrl({ clientId, redirectUri }) : null;
          } catch {
            authorizeUrl = null;
          }
          db.setSetting('plugin.discord.loginRequestedAt', String(Date.now()));
          const requestedAt = db.getSetting('plugin.discord.loginRequestedAt');
          try {
            (services as any).wsManager?.broadcast?.(
              'plugin.login-requested',
              { pluginId, requestedAt, authorizeUrl, ts: Date.now() },
              'plugins'
            );
          } catch {}
          return jsonResponse({ success: true, pluginId, requestedAt, authorizeUrl });
        }
        if (method === 'GET') {
          const requestedAt = db.getSetting('plugin.discord.loginRequestedAt');
          let bundle: any = null;
          try {
            bundle = services.pluginLoader.getPluginSettingsBundle(pluginId);
          } catch {}
          const all = db.getPluginSettings('discord');
          const clientId = resolveDiscordClientId(String(all?.clientId ?? ''));
          const redirectUri = resolveDiscordRedirectUri(String(all?.redirectUri ?? ''));
          let authorizeUrl: string | null = null;
          try {
            authorizeUrl = clientId ? buildDiscordAuthorizeUrl({ clientId, redirectUri }) : null;
          } catch {}
          return jsonResponse({
            pluginId,
            pending: requestedAt !== null && requestedAt !== '',
            requestedAt,
            authorizeUrl,
            configured: bundle?.configured ?? false,
            missing: bundle?.missing ?? [],
          });
        }
        if (method === 'DELETE') {
          db.deleteSetting('plugin.discord.loginRequestedAt');
          return jsonResponse({ success: true, pluginId });
        }
      }
      if (method === 'POST') {
        db.setSetting('plugin.spotify.loginRequestedAt', String(Date.now()));
        const requestedAt = db.getSetting('plugin.spotify.loginRequestedAt');
        // Notice for UIs (including the remote one over tunnel): the launcher,
        // which always runs on the host in prod, polls this state and opens
        // the system browser on demand. The contract does not change.
        try {
          (services as any).wsManager?.broadcast?.(
            'plugin.login-requested',
            { pluginId, requestedAt, ts: Date.now() },
            'plugins'
          );
        } catch {}
        return jsonResponse({ success: true, pluginId, requestedAt });
      }
      if (method === 'GET') {
        const requestedAt = db.getSetting('plugin.spotify.loginRequestedAt');
        let bundle: any = null;
        try {
          bundle = services.pluginLoader.getPluginSettingsBundle(pluginId);
        } catch {}
        return jsonResponse({
          pluginId,
          pending: requestedAt !== null && requestedAt !== '',
          requestedAt,
          configured: bundle?.configured ?? false,
          missing: bundle?.missing ?? [],
        });
      }
      if (method === 'DELETE') {
        db.deleteSetting('plugin.spotify.loginRequestedAt');
        return jsonResponse({ success: true, pluginId });
      }
    }
    if (sub === 'rollback' && method === 'POST') {
      try {
        const ok = await services.pluginLoader.rollbackPlugin(pluginId);
        return jsonResponse({ success: ok, pluginId });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
    if (sub === 'update' && method === 'POST') {
      try {
        const body = await _req.json().catch(() => ({}));
        const prog = (stage: string, message: string) =>
          services.wsManager.broadcast('plugin.install-progress', { key: pluginId, stage, message, ts: Date.now() }, 'plugins');
        const id = await services.pluginLoader.updatePlugin(pluginId, { ...(body ?? {}), onProgress: prog });
        const plugin = db.getPlugin(id);
        services.wsManager.broadcastPluginInstalled(id, plugin);
        return jsonResponse({ success: true, pluginId: id, plugin });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
    // Elgato visual state (setTitle/setImage/setState per context).
    if (sub === 'elgato-state' && method === 'GET') {
      try {
        const action = url.searchParams.get('action') ?? undefined;
        const state = await services.pluginLoader.getElgatoState(pluginId, action ?? undefined);
        return jsonResponse(state);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 404);
      }
    }
    // Elgato pulse (keyDown+keyUp) to test without hardware: emulates pressing the key.
    // `pressType: 'long'` (or `holdMs`) produces a real hold (keyDown→keyUp delay).
    if (sub === 'key' && method === 'POST') {
      try {
        const body = await _req.json().catch(() => ({}));
        const { action, context, pressType, holdMs } = body ?? {};
        if (!action) return jsonResponse({ error: 'action (id corto o UUID Elgato) requerido' }, 400);
        const fullId = action.includes('.') ? action : `${pluginId}.${action}`;
        const pt = pressType === 'long' ? 'long' : 'short';
        const hold = Number(holdMs) > 0 ? Math.min(Number(holdMs), 10_000) : undefined;
        // Optional parameters (the settings dialog uses them for QR login
        // with userCode/token; Elgato pulses and discord.status do not send them).
        const parameters = (body?.params ?? body?.parameters ?? {}) as Record<string, unknown>;
        const res = await services.actionRunner.executeAction(
          { type: fullId, parameters },
          { buttonId: typeof context === 'string' ? context : undefined, timestamp: Date.now(), pressType: pt, ...(hold !== undefined ? { holdMs: hold } : {}) } as any
        );
        return jsonResponse({ success: res.success, result: res.result, error: res.error });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
  }

  if (path === '/api/v1/plugins/action-options') {
    if (method === 'POST') {
      // Resolves an action's `optionsFrom`: runs the sourceAction of the
      // SAME plugin and returns `{ options: [{value,label,...}] }`.
      // Read-only, meant to fill selects (e.g. HA entities).
      try {
        const body = await _req.json().catch(() => ({}));
        const { pluginId, actionId, field, params } = body ?? {};
        if (!pluginId || !actionId) {
          return jsonResponse({ error: 'pluginId y actionId son obligatorios' }, 400);
        }
        const plugin = services.pluginLoader.getPlugin(pluginId);
        if (!plugin || !plugin.enabled) {
          return jsonResponse({ error: `Plugin no disponible: ${pluginId}` }, 404);
        }
        const action = (plugin.manifest.actions ?? []).find((a: any) => a.id === actionId);
        const optionsFrom = (action as any)?.optionsFrom;
        if (!optionsFrom?.sourceAction || !optionsFrom?.field) {
          return jsonResponse({ error: `La acción ${pluginId}.${actionId} no declara opciones dinámicas` }, 400);
        }
        if (field && field !== optionsFrom.field) {
          return jsonResponse({ error: `Campo no válido: ${field} (se esperaba ${optionsFrom.field})` }, 400);
        }
        // Only the declared sourceAction runs, never an arbitrary one.
        const forward: Record<string, any> = {};
        const src = String(optionsFrom.sourceAction);
        if (Array.isArray(optionsFrom.forwardParams)) {
          for (const k of optionsFrom.forwardParams) {
            const v = (params ?? {})[k];
            if (v !== undefined && v !== null && v !== '') forward[k] = v;
          }
        } else {
          Object.assign(forward, params ?? {});
        }
        const res = await services.actionRunner.executeAction(
          { type: `${plugin.manifest.id}.${src}`, parameters: forward, timeout: 20000 },
          { timestamp: Date.now(), pressType: 'short', quiet: true } as any
        );
        if (!res.success) {
          // 200 with success:false: the UI shows the message and lets you type by hand.
          return jsonResponse({ success: false, pluginId, actionId, field: optionsFrom.field, error: res.error ?? 'No se pudieron obtener las opciones' });
        }
        const raw = (res.result as any)?.options;
        const options = (Array.isArray(raw) ? raw : [])
          .filter((o: any) => o && o.value !== undefined)
          .map((o: any) => ({ ...o, value: String(o.value), label: String(o.label ?? o.value) }));
        return jsonResponse({ success: true, pluginId, actionId, field: optionsFrom.field, options, count: options.length });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 400);
      }
    }
  }

  if (path === '/api/v1/plugins/actions') {
    if (method === 'GET') {
      const loadedPlugins = Array.from(services.pluginLoader.getLoadedPlugins().entries());
      const pluginActions = Array.from(services.pluginLoader.getPluginActions().entries());
      const loadedIds = new Set(loadedPlugins.map(([id]) => id));

      // Group actions by plugin
      const pluginsWithActions = loadedPlugins.map(([pluginId, plugin]) => [
        pluginId,
        {
          manifest: plugin.manifest,
          enabled: plugin.enabled,
          actions: pluginActions
            .filter(([actionId]) => actionId.startsWith(`${pluginId}.`))
            .map(([actionId, action]) => [actionId.split('.')[1], action]),
        },
      ]);

      // Disabled plugins are not loaded (they do not appear in loadedPlugins),
      // but the drawer shows them dimmed with "Enable in 1 click" for
      // discoverability: a user who never opens Settings → Plugins
      // also has to see that Discord/Voicemod/etc. exist.
      try {
        const installed: any[] = typeof db.getPlugins === 'function' ? db.getPlugins() : [];
        const disabled = installed.filter((rec: any) => rec && !loadedIds.has(rec.id));
        disabled.sort((a: any, b: any) => {
          const an = String(a?.name ?? a?.manifest?.name ?? a?.id ?? '');
          const bn = String(b?.name ?? b?.manifest?.name ?? b?.id ?? '');
          return an.localeCompare(bn);
        });
        for (const rec of disabled) {
          try {
            const manifest = typeof rec.manifest === 'string' ? JSON.parse(rec.manifest) : rec.manifest;
            if (!manifest || !Array.isArray(manifest.actions)) continue;
            const pid = manifest.id ?? rec.id;
            if (!pid || loadedIds.has(pid)) continue;
            const actions = manifest.actions.map((a: any) => [a?.id, { ...a, id: `${pid}.${a?.id}` }]);
            pluginsWithActions.push([
              pid,
              { manifest, enabled: false, actions },
            ]);
          } catch { /* a plugin with a broken manifest does not block the list */ }
        }
      } catch { /* no DB: loaded only, as before */ }

      // Locale-aware output: ?locale=es|en returns localized copies
      // (locale -> en -> flat value, see plugin-i18n). With no locale it
      // returns the raw manifest (compatibility).
      const locale = url.searchParams.get('locale');
      if (locale === 'es' || locale === 'en') {
        try {
          const localized = (pluginsWithActions as any[]).map(([pid, entry]: any) => [
            pid,
            { ...entry, manifest: localizeManifest(entry.manifest, locale) },
          ]);
          return jsonResponse(localized);
        } catch { /* fallback to raw */ }
      }
      return jsonResponse(pluginsWithActions);
    }
  }

  return null;
};
