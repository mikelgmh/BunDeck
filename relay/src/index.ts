import { loadConfig } from './config';
import { DeviceStore } from './store';
import { PairingStore, PAIRING_TTL_MS } from './pairing';
import { RelayServer } from './relay';
import { setUiPageHandler } from './tunnel';
import { renderWaitingPage, waitingLang, wantsJson } from './waiting';

const config = loadConfig();

if (!config.token) {
  console.warn('[relay] RELAY_TOKEN vacío: aceptando conexiones sin auth (solo para dev local).');
} else {
  console.log('[relay] RELAY_TOKEN configurado (len=%d).', config.token.length);
}
if (!config.discordClientId || !config.discordClientSecret) {
  console.warn('[relay] DISCORD_CLIENT_ID/SECRET vacíos: POST /api/discord/rpc-token responderá discord-not-configured (el callback https sigue funcionando).');
} else {
  console.log('[relay] Discord proxy configurado (client_id len=%d).', config.discordClientId.length);
}
console.log(
  `[relay] env present: PORT=${process.env.PORT ? 'yes' : 'no'} RELAY_PORT=${process.env.RELAY_PORT ? 'yes' : 'no'} DATA_DIR=${process.env.DATA_DIR ? 'yes' : 'no'} RELAY_DOMAIN=${process.env.RELAY_DOMAIN ? 'yes' : 'no'} TRUST_PROXY=${process.env.TRUST_PROXY ?? '(unset)'}`,
);

const store = new DeviceStore(config.dataDir);
// HARD STORAGE ALERT: an ephemeral fallback (tmpdir/:memory:)
// invalidates ALL sessions on the next redeploy even if the
// restore/rebind works. Shout at startup; do not carry on silently.
if (store.storageMode !== 'persistent') {
  console.error(
    `[relay][FATAL almacenamiento] DATA_DIR=${config.dataDir} NO es persistente ` +
      `(modo=${store.storageMode}, real=${store.storageDir}). ` +
      `Monta un volumen persistente en /data (ver README "Despliegue a prueba de pérdida"). ` +
      `Sin volumen, cada redespliegue = sesiones inválidas.`,
  );
} else {
  console.log(`[relay] almacenamiento persistente en ${store.storageDir} (relay.db).`);
}
const pairing = new PairingStore(PAIRING_TTL_MS);
const relay = new RelayServer({
  token: config.token,
  provisionToken: config.provisionToken,
  claimPerDay: config.claimPerDay,
  claimBurstPerHour: config.claimBurstPerHour,
  rotateGraceMs: config.rotateGraceMs,
  unknownTokenGraceMs: config.unknownTokenGraceMs,
  dataDir: config.dataDir,
  rateLimitT: config.rateLimitT,
  rateLimitUi: config.rateLimitUi,
  rateLimitWs: config.rateLimitWs,
  rateLimitWsData: config.rateLimitWsData,
  rateLimitPair: config.rateLimitPair,
  trustProxy: config.trustProxy,
  store,
  pairing,
  version: config.version,
  publicHost: config.domain,
  discordClientId: config.discordClientId,
  discordClientSecret: config.discordClientSecret,
  // Tunnel sessions in SQLite: they survive relay restarts so that
  // existing `/t/<token>/` paths stay valid after a reload. Best-effort:
  // if the DB fails, the relay keeps working on memory alone.
  tunnelPersist: {
    saveSession: (s) => store.saveTunnelSession(s),
    deleteSession: (token) => store.deleteTunnelSession(token),
    deleteDeviceSessions: (deviceId) => store.deleteTunnelSessionsByDevice(deviceId),
    loadSessions: () => store.listTunnelSessions(),
    pruneExpired: (now) => store.pruneTunnelSessions(now),
  },
});

const server = relay.listen(config.port, '0.0.0.0');

// Browser waiting room (/ui/<code>): served by waiting.ts through
// the hook exposed by tunnel.ts. Without this, /ui/<code> returns 404.
// LAN fast-path: resolves the hints published by the daemon (`ui-publish`
// with `lan` WITHOUT a code) via `relay.tunnel.getLanHints` and passes them to the page
// for the pre-approval reachability probe (best-effort; with no hints
// everything stays the same). The invite travels only post-approval via `status`.
setUiPageHandler((urlCode: string, req: Request) => {
  if (wantsJson(req)) return Response.json({ page: 'ui-waiting', urlCode });
  let lan: Parameters<typeof renderWaitingPage>[2];
  try {
    lan = relay.tunnel.getLanHints(urlCode) ?? undefined;
  } catch {
    lan = undefined;
  }
  return new Response(renderWaitingPage(urlCode, waitingLang(req), lan), {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
});
console.log(
  `[relay] listening on 0.0.0.0:${server.port}` +
    (config.domain ? ` (domain: ${config.domain})` : '') +
    ` data=${config.dataDir} storage=${store.storageMode}` +
    ` unknownTokenGrace=${config.unknownTokenGraceMs}ms`,
);

// Periodic cleanup of expired codes (best-effort, non-blocking).
const pruneTimer = setInterval(() => {
  pairing.prune();
  relay.pruneTunnel();
  try {
    store.pruneTunnelSessions(Date.now());
  } catch {
    /* noop */
  }
}, 60_000);
pruneTimer.unref?.();

function shutdown(): void {
  console.log('[relay] shutting down…');
  relay.stop();
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
