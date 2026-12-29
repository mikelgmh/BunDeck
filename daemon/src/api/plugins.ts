/**
 * Rutas `/api/v1/plugins*` y `/api/v1/marketplace` — gestión del ciclo de vida
 * de plugins (instalar/habilitar/ajustes/key Elgato/import Elgato/upload).
 *
 * OJO: `/api/v1/plugins/actions` se excluye del prefijo `/api/v1/plugins/`
 * (mismo guard que el routes.ts original).
 */
import { importElgatoPlugin } from '../elgato/import';
import { jsonResponse } from './http-helpers';
import { localizeManifest, localizeSettingsBundle, localizeTextValue } from '../plugins/plugin-i18n';
import type { ApiHandler } from './types';

/** Resultado de la sonda RPC inmediata tras guardar el token (best-effort). */
export type DiscordRpcProbe = 'connected' | 'closed' | 'unknown';

/**
 * Sonda RPC inmediata (best-effort, ~5 s): ejecuta `discord.status` por el
 * mismo camino que el diálogo (`POST .../key {action:'status'}`) y mapea a
 * `connected` | `closed` | `unknown`. Nunca lanza: si la sonda falla, el
 * token queda guardado igual y se devuelve `unknown`.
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
        // Detalle enriquecido para el gestor (instalados + estado + errores)
        detailed,
      });
    }
  }

  // Marketplace: registry remoto (lista de plugins instalables)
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
            // Marketplace apuntando a repo git: clonar, no descargar zip
            id = await services.pluginLoader.installPluginFromGit(pluginUrl, {
              ref,
              force: !!force,
              onProgress: prog,
            });
            // Marcar origen marketplace aunque venga de git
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

  // ---- Importación Elgato (.sdPlugin / repo git). Modo shim: convierte,
  // compila desde fuentes si hace falta (DeckCal trae src/, no bin/),
  // instala dependencias JS puras con bun (fallback npm, no bloqueante) y
  // genera el bridge en-Worker (shim-bridge.js). Habilitado por defecto con
  // arranque perezoso (sin procesos node). needs-manual si es nativo,
  // dial-only o falta CodePath. Con dryRun solo informe.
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
          // Habilitado por defecto: registro perezoso del shim en segundo
          // plano (sin bloquear la respuesta; el progreso va por WS).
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

  // Chequeo de actualizaciones (manual): compara instalada vs remota
  // (git tags o manifest/registry JSON). Emite WS `plugin.update-available`
  // por cada una y `plugin.updates-checked` con el resumen.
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

  // Detalle / enable-disable / uninstall / reload / rollback / update (rutas con id)
  if (path.startsWith('/api/v1/plugins/') && !path.startsWith('/api/v1/plugins/actions')) {
    const rest = path.slice('/api/v1/plugins/'.length); // "<id>" o "<id>/accion"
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
    // Sonda RPC de solo-lectura (sin code, sin re-intercambio): la página del
    // callback la usa para Reintentar tras `token-capture` con `rpc:closed`
    // (el code OAuth es de un solo uso). Mismo camino que el diálogo
    // (`discord.status` vía actionRunner).
    if (sub === 'rpc-probe' && pluginId === 'discord' && method === 'GET') {
      try {
        const { rpc, detail } = await probeDiscordRpc(services, 5000);
        return jsonResponse({ success: true, pluginId, rpc, detail: detail ?? null });
      } catch (e) {
        return jsonResponse({ success: true, pluginId, rpc: 'unknown' as DiscordRpcProbe });
      }
    }
    // Ajustes generales del plugin (menú ⋯): schema + valores + instrucciones
    if (sub === 'settings') {
      if (method === 'GET') {
        try {
          // Locale-aware: ?locale=es|en localiza schema (locale → en → plano)
          // e instructions desde el dict i18n del manifiesto. Sin locale,
          // bundle crudo (compatibilidad).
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
            } catch { /* fallback al crudo */ }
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
    // Captura de token OAuth extraído en local (Electrobun Web Player).
    // Genérico: spotify (web-player) y discord (code OAuth → intercambio).
    // Guarda TODO el bundle (token + caducidad + tipo) vía savePluginSettings.
    if (sub === 'token-capture' && method === 'POST') {
      try {
        const body = await _req.json().catch(() => ({}));
        if (pluginId === 'spotify') {
          const { normalizeSpotifyTokenCapture } = await import('../plugins/spotify.plugin');
          const stored = normalizeSpotifyTokenCapture(body ?? {}, Date.now());
          const values = services.pluginLoader.savePluginSettings(pluginId, stored);
          // Limpiar las peticiones de login pendientes (explícita y de fondo).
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
          // Dos formatos: { code } (se intercambia vía relay zero-config o
          // directo con ID+Secret propios) o tokens directos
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
              // Power-user con app propia: intercambio directo con discord.com.
              if (userClientId && userSecret) {
                stored = await exchangeDiscordCode({ clientId: userClientId, clientSecret: userSecret, code, redirectUri });
              } else {
                // Zero-config: el secret vive solo en el relay, nunca en el cliente.
                const clientCheck = resolveDiscordClientId(userClientId);
                const proxyUrl = resolveDiscordProxyUrl(String(all?.proxyUrl ?? ''));
                if (!clientCheck || !proxyUrl) {
                  return jsonResponse({ error: 'discord-not-configured: el maintainer aún no rellenó DEFAULT_DISCORD_CLIENT_ID / DEFAULT_DISCORD_PROXY_URL (ver docs/discord-app-setup.md). Mientras tanto usa el fallback de atajos globales.' }, 400);
                }
                stored = await exchangeDiscordCodeViaProxy({ code, redirectUri, proxyUrl });
              }
            } catch (e) {
              // Diagnóstico en el log del daemon (sin el code: es secreto de un
              // solo uso). El mensaje ya trae el status + error de Discord/relay.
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
          // Sonda RPC inmediata (best-effort, ~5 s, sin lanzar): distingue
          // token-guardado (`closed`) de verificado (`connected`). El token
          // queda guardado aunque la sonda falle (`unknown`).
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
    // Señalización de login para el host Electrobun (polling):
    // el dialog pide login, el host lo ve y abre la ventana del Web Player.
    // Discord: devuelve además la authorizeUrl (el navegador la abre).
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
        // Aviso para las UIs (incluida la remota por túnel): el launcher,
        // que siempre corre en el host en prod, sondea este estado y abre
        // el navegador del sistema bajo demanda. No cambia el contrato.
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
    // Estado visual Elgato (setTitle/setImage/setState por contexto).
    if (sub === 'elgato-state' && method === 'GET') {
      try {
        const action = url.searchParams.get('action') ?? undefined;
        const state = await services.pluginLoader.getElgatoState(pluginId, action ?? undefined);
        return jsonResponse(state);
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : String(e) }, 404);
      }
    }
    // Pulso Elgato (keyDown+keyUp) para probar sin hardware: emula pulsar la tecla.
    // `pressType: 'long'` (o `holdMs`) produce hold real (delay keyDown→keyUp).
    if (sub === 'key' && method === 'POST') {
      try {
        const body = await _req.json().catch(() => ({}));
        const { action, context, pressType, holdMs } = body ?? {};
        if (!action) return jsonResponse({ error: 'action (id corto o UUID Elgato) requerido' }, 400);
        const fullId = action.includes('.') ? action : `${pluginId}.${action}`;
        const pt = pressType === 'long' ? 'long' : 'short';
        const hold = Number(holdMs) > 0 ? Math.min(Number(holdMs), 10_000) : undefined;
        // Parámetros opcionales (el diálogo de ajustes los usa para login QR
        // con userCode/token; los pulsos Elgato y discord.status no los mandan).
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
      // Resuelve el `optionsFrom` de una acción: ejecuta la sourceAction del
      // MISMO plugin y devuelve `{ options: [{value,label,...}] }`.
      // Solo lectura pensada para rellenar selects (ej. entidades de HA).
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
        // Solo se ejecuta la sourceAction declarada, nunca una arbitraria.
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
          // 200 con success:false: la UI muestra el mensaje y deja escribir a mano.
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

      // Los deshabilitados no están cargados (no aparecen en loadedPlugins),
      // pero el drawer los muestra atenuados con "Activar en 1 clic" para
      // descubribilidad: el usuario que nunca abre Ajustes → Plugins
      // también tiene que ver que existen Discord/Voicemod/etc.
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
          } catch { /* un plugin con manifest roto no bloquea la lista */ }
        }
      } catch { /* sin DB: solo cargados, como antes */ }

      // Locale-aware output: ?locale=es|en devuelve copias localizadas
      // (locale -> en -> valor plano, ver plugin-i18n). Sin locale se
      // devuelve el manifiesto crudo (compatibilidad).
      const locale = url.searchParams.get('locale');
      if (locale === 'es' || locale === 'en') {
        try {
          const localized = (pluginsWithActions as any[]).map(([pid, entry]: any) => [
            pid,
            { ...entry, manifest: localizeManifest(entry.manifest, locale) },
          ]);
          return jsonResponse(localized);
        } catch { /* fallback al crudo */ }
      }
      return jsonResponse(pluginsWithActions);
    }
  }

  return null;
};
