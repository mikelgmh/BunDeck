# libredeck-relay — servidor RELAY E2E

Relay WebSocket para BunDeck cuando cliente y daemon no están en la misma LAN.
**El relay NUNCA descifra nada**: enruta mensajes opacos por `deviceId`.
Sin cola: si el destino está offline responde error (no guarda comandos).

- Transporte: `Bun.serve` + WebSocket nativo. En prod va tras reverse proxy
  con TLS (`wss://`); en local `ws://`.
- Auth: token compartido `RELAY_TOKEN` (query `?token=`, `Authorization: Bearer`,
  o header `x-relay-token`). Sin token solo se permite en dev local (avisa en logs).
  Daemons sin token se auto-aprovisionan con `RELAY_PROVISION_TOKEN`
  (`POST /api/device-claim` → `deviceToken` por dispositivo); el WS acepta el
  master (legacy) o un device token válido (ligado a su `deviceId`, con
  `tunnel-register` firmado ed25519). Ver `src/device-auth.ts`.
- E2E real: NaCl `box` (X25519 + XSalsa20-Poly1305) vía `tweetnacl`
  (primitiva estándar, no cripto propia). Ver `src/crypto.ts`.
- Pairing: código de 6 dígitos, un solo uso, TTL 5 min, solo en memoria.
- Persistencia mínima: SQLite `relay.db` con `devices(id, pub_key, name, last_seen)`.
  JAMÁS claves privadas en el servidor.

## Privacidad: lo que ve el operador (y lo que no)

El relay por defecto es `wss://relay.bundeck.app` (el host antiguo
`wss://bundeck.mikelgranero.com` sigue siendo válido como respaldo).
Daemons y clientes lo usan sin configurar nada; con `RELAY_DOMAIN`
puedes rotular tu propia instancia (ver `docker-compose.example.yml`).

- **El operador SÍ ve (metadatos de enrutado):** qué `deviceId`
  están online, IPs de origen, tiempos de conexión, tamaño y
  cadencia de los mensajes, y conteos de `GET /stats`
  (`online`, `devices`, `pairingPending`). Los logs solo guardan
  conteos y errores, nunca contenidos.
- **El operador NO ve (contenido):** los `payloadEncrypted` son
  sobres NaCl `box` opacos que el relay reenvía sin abrir —
  **nunca pasan descifrados por el servidor**. Los mensajes
  `invite` / `pair-accept` del handshake sí viajan en claro
  (solo sirven para establecer el canal).
- **P2P primero:** cuando los pares establecen un canal directo,
  el tráfico deja de pasar por el relay por completo.
- **Sin cola:** destino offline ⇒ `error offline`, el mensaje se
  pierde (el relay no almacena nada reenviable).
- **Opt-out del cliente:** setting `remote.relay.url` a `off`
  (`none` / `disabled` también valen) desactiva el relay; LAN
  y local siguen funcionando.

Si operas tu propia instancia: exige `RELAY_TOKEN` secreto,
sirve siempre tras TLS (`wss://`) y trata `relay.db` como lo que
es — un directorio de dispositivos, no un buzón.

## Estructura

```
relay/
  src/
    index.ts    # entrypoint: config + listen + prune + shutdown
    relay.ts    # RelayServer (Bun.serve, routing, validación, rate-limit)
    crypto.ts   # E2E: generateIdentity / seal / openEnvelope / opaque
    pairing.ts  # PairingStore: códigos 6 dígitos, un solo uso, TTL 5min
    store.ts    # DeviceStore (bun:sqlite) + resolveRelayDataDir
    ratelimit.ts# RateLimiter ventana deslizante
    config.ts   # env: RELAY_PORT, RELAY_TOKEN, RELAY_DOMAIN, DATA_DIR
  tests/        # bun:test (routing, offline, pairing TTL, rate-limit, E2E)
  Dockerfile    # multi-stage bun, openship-ready ($PORT + /health)
  docker-compose.example.yml
```

## Protocolo (todo JSON, `v: 1`)

Sobre WS (autenticado con el token). El relay valida: `v === 1`,
`type` no vacío, **presencia** de `nonce` (string) y `exp` (epoch ms),
y rechaza `exp` con más de **5 min** de antigüedad (skew).
El **nonce/counter anti-replay lo valida el CLIENTE** (el relay no lleva estado
por mensaje). Límite: **64 KB** por mensaje; **60 msg/min por IP**.

```ts
// Sobre común cliente -> relay
{ v: 1, type, from?: deviceId, to?: deviceId, nonce, exp, payload?, payloadEncrypted? }
```

| type | dirección | campos | notas |
|---|---|---|---|
| `register` | c→s | `payload: { deviceId, pubKey, name? }` (`from` debe coincidir si se envía) | Vincula socket⇄deviceId, upsert en SQLite. Responde `registered`. Emite `presence` a todos. |
| `request-pair` | c→s | `payload: { code }` | Consume el código (un solo uso). Ok → `paired`. Falla → `error invalid-code`. |
| `signal` | c→s→c | `to`, `payloadEncrypted: string` (opaco) | Reenviado **tal cual** a `to`. Offline → `error offline`. |
| `invite` / `pair-accept` | c→s→c | `to`, `payload?` | Reenviado a `to` si está online (mismo tratamiento que `signal` pero con `payload` en claro para el handshake). |
| `presence` | c→s→c | — | Responde `{ type:'presence', payload:{ online: [deviceIds…] } }`. Además el servidor difunde `{ deviceId, online }` al registrar/desconectar. |
| `ping` | c→s | — | Responde `pong` (eco del `nonce`). |
| `registered` / `paired` / `pong` | s→c | — | Confirmaciones. |
| `error` | s→c | `reason`, `to?`, `detail?` | `offline`, `invalid-code`, `expired`, `too-large`, `bad-json`, `bad-version`, `missing-nonce`, `missing-exp`, `missing-to`, `missing-payload`, `bad-register`, `unknown-type`, `rate-limited`. |

### Formato E2E (`payloadEncrypted`)

1. A genera identidad (`generateIdentity()`), publica la pública en `register`.
2. Para enviar a B: `opaque = sealToOpaque(plaintext, pubKeyB, secretKeyA)`.
   - Por mensaje: nonce aleatorio 24 B.
   - `box(plaintext, nonce, pubKeyB, secretKeyA)` (ECDH X25519 estático + XSalsa20-Poly1305).
   - `payloadEncrypted = base64(JSON({ nonce, box, from: pubKeyA }))`.
3. B: `openFromOpaque(opaque, secretKeyB)` → usa `from` del sobre como clave del emisor.
4. El relay reenvía la cadena sin mirarla (tests: con otra clave no abre; el opaco no contiene el plaintext).

## HTTP

| Método | Ruta | Auth | Respuesta |
|---|---|---|---|
| GET | `/` | no | Landing HTML (cómo conectar, estado, botón copiar `wss://…`). Con `Accept: application/json` → `{ service, version, online }` |
| GET | `/health` | no | `{ ok, service, version, uptime }` |
| GET | `/privacy`, `/terms` | no | Textos legales v1.0.0 (GDPR art. 13; ES/EN por `Accept-Language`; `Accept: application/json` → `{document, version, date, lang}`) |
| GET | `/stats` | no | `{ online, devices, pairingPending, uptime }` — solo conteos, sin datos sensibles |
| POST | `/pair` | **sí** (`RELAY_TOKEN`) | `{ code: "123456", expiresIn: 300 }` — código de un solo uso |
| POST | `/api/discord/rpc-token` | **no** (público, rate-limit 30/min/IP) | Proxy OAuth de Discord: canjea `code` por tokens con `discord.com` usando el `DISCORD_CLIENT_SECRET` del servidor — **el secret nunca sale del relay**. Sin `DISCORD_CLIENT_ID`/`DISCORD_CLIENT_SECRET` responde `discord-not-configured` |
| GET | `/api/caps` | no | `{ deviceAuth: true, version }` — detecta relay nuevo vs viejo |
| POST | `/api/device-claim` | **sí** (`RELAY_PROVISION_TOKEN` por Bearer o `?token=`) | `{ deviceToken }` — auto-provisión por dispositivo (`{deviceId, pubKey}` ed25519 32 B en base64; 503 `claim-disabled` sin provision; 429 `rate-limited`) |
| POST | `/api/device-revoke` | **sí** (device token propio o master + `{deviceId}`) | `{ revoked: true }` |
| POST | `/api/device-rotate` | **sí** (device token vigente) | `{ deviceToken }` nuevo (el viejo vale durante `RELAY_ROTATE_GRACE_MS`) |
| * | resto | **sí** | upgrade a WebSocket (`401` sin token, `426` si no es WS) |

> Nota: `GET /` es público a propósito (antes devolvía `401 unauthorized`
> y por eso el dominio mostraba un error). Los upgrades WebSocket a `/`
> (`Upgrade: websocket`) siguen exigiendo el token igual que antes.
>
> Regla general de auth HTTP vs WS: las rutas `GET` de lectura
> (`/`, `/health`, `/stats`, `/api/caps`, `/api/discord/callback`,
> `/ui/…`) son públicas y con rate-limit; el **WebSocket exige
> siempre token** (master `RELAY_TOKEN` o device token) y `POST /pair`
> también. La única escritura pública es el proxy
> `POST /api/discord/rpc-token` (rate-limit 30/min/IP, secret
> server-side).

## Variables de entorno

| Var | Defecto | Descripción |
|---|---|---|
| `PORT` | — | Prioritario (lo inyectan openship/openpanel). Si no, `RELAY_PORT`. |
| `RELAY_PORT` | `8787` | Puerto de escucha. |
| `RELAY_TOKEN` | vacío (abierto, solo dev) | Secreto para WS y `POST /pair`. Generar: `openssl rand -hex 32`. |
| `RELAY_DOMAIN` | vacío | URL que muestra la landing como `wss://…` y etiqueta de logs (p.ej. `relay.bundeck.app`). Si vacío, la landing autodetecta el `Host` del request. Acepta `dominio` o `wss://dominio`. |

### Personalizar la landing (RELAY_DOMAIN)

`GET /` es una página pública sin auth: título, badge (online/versión/
conectados), qué es el relay, pasos de conexión, botón de copiar URL y
enlace a docs. Sin dependencias salvo el decoder QR bajo demanda
(`GET /vendor/jsqr-1.4.0.js`, jsQR 1.4.0 UMD con cache immutable, solo se
descarga si el navegador no tiene BarcodeDetector nativo como Safari),
ES+EN según `Accept-Language` (default ES).

```bash
# La URL visible será wss://relay.bundeck.app
RELAY_DOMAIN=relay.bundeck.app
```

- Con `RELAY_DOMAIN` vacío se usa el `Host` del request
  (detrás de un reverse proxy funciona vía `Host` / `X-Forwarded-Host`).
- Clientes máquina-a-máquina: `curl -H 'Accept: application/json' https://tu-dominio/`
  → `{ service, version, online }`.
| `DATA_DIR` / `RELAY_DATA_DIR` | `relay/data` | Directorio de `relay.db` y `device-tokens.json` (en docker: `/data`). |
| `RELAY_PROVISION_TOKEN` | vacío (= claim deshabilitado) | Secreto para `POST /api/device-claim`. Generar: `openssl rand -hex 32`. |
| `RELAY_CLAIM_PER_DAY` | `200` | Cuota de claims por IP y día. |
| `RELAY_CLAIM_BURST_PER_HOUR` | `50` | Ráfaga de claims por IP y hora. |
| `RELAY_ROTATE_GRACE_MS` | `300000` (5 min) | Gracia del token viejo tras `POST /api/device-rotate`. |

## Cómo correr

```bash
cd relay
bun install
cp .env.example .env   # pon RELAY_TOKEN

bun run dev            # watch, puerto 8787
bun run start          # prod local

# Generar código de pairing (requiere token):
curl -X POST -H "Authorization: Bearer $RELAY_TOKEN" http://127.0.0.1:8787/pair

bun test               # tests (routing, offline, pairing TTL, rate-limit, E2E)
```

## Docker / despliegue

```bash
cd relay
docker build -t libredeck-relay:0.1.0 .
docker run --rm -p 8787:8787 \
  -e RELAY_TOKEN="$(openssl rand -hex 32)" \
  -e RELAY_DOMAIN=relay.bundeck.app \
  -v relay-data:/data \
  libredeck-relay:0.1.0

# o con compose (copia el example y pon el token en .env):
cp docker-compose.example.yml docker-compose.yml
docker compose up -d --build
```

Openship-ready: respeta `$PORT`, expone `HEALTHCHECK /health`.
Dominio previsto: `relay.bundeck.app` → reverse proxy TLS → `wss://` a este servicio
(el relay no termina TLS por sí mismo; `wss` lo pone el proxy).

### Despliegue a prueba de pérdida (volumen persistente)

El relay guarda devices + sesiones del túnel en SQLite (`relay.db` en
`DATA_DIR`, por defecto `/data` en el contenedor). Sin volumen persistente
cada redespliegue de openship arranca con la base vacía y TODAS las
sesiones `/t/<token>/` y `/s/<sid>/` mueren con 401 hasta que cada daemon
reconecte y re-anuncie (`ui-rebind`, backoff 1s→30s).

Checklist del despliegue en openship (el repo no gobierna ese panel: se
configura en la UI de openship para el servicio del relay):

1. **Volumen persistente** montado en `/data` (el `Dockerfile` ya declara
   `VOLUME ["/data"]` y `ENV DATA_DIR=/data`; en openship añade un volume
   persistente en ese path, no almacenamiento efímero).
2. `TRUST_PROXY=1` (detrás del proxy de openship, para rate-limit por IP real).
3. `RELAY_TOKEN` (+ `RELAY_PROVISION_TOKEN` si usas auto-provisión).
4. Verifica tras cada redespliegue: `GET /health` → `{ok:true, …,
   storage:"persistent", graceActive:true}`. Si `storage` es
   `"fallback-tmp"` o `"memory"`, el volumen NO está montado o no es
   escribible (el arranque lo grita como `[FATAL almacenamiento]` en logs:
   revisa permisos — contenedor corre como `USER bun`, puede necesitar
   `chown 65532` o `fsGroup` en el volumen).

Defensas en profundidad (por si el volumen falla igualmente):

- **Persistencia SQLite** (`src/store.ts` + `tunnelPersist` en `index.ts`):
  las sesiones sobreviven al reinicio; el relay las rehidrata al arrancar.
- **Ventana de gracia** (`RELAY_UNKNOWN_TOKEN_GRACE_MS`, def 90 s):
  token/sid desconocido recién arrancado → `502 daemon-offline` +
  `Retry-After` (reintentable) en vez de 401 definitivo.
- **Auto-reintento del front** (tarjeta `tunnel-gone` + `renderTunnelGonePage`
  con `daemon-offline`): poll con backoff y recarga sola al volver 200;
  `expired`/`invalid-token` no reintentan (pedir QR nuevo).

Decisión de persistencia: SQLite en volumen basta (un solo writer, tráfico
modesto de sesiones; ver `src/store.ts`). Postgres/Mongo solo si algún día
hay multi-réplica real con writers concurrentes: hoy sería sobrediseño.

## Túnel inverso (exponer la web del daemon en internet)

El relay también actúa como salida a internet del daemon (estilo ngrok):
el daemon mantiene su WS de siempre y el relay inyecta peticiones HTTP/WS
del navegador en ese socket. Núcleo en `src/tunnel.ts` (`TunnelState` +
`setUiPageHandler()`), cableado en `src/relay.ts`, tests en
`tests/tunnel.test.ts`. La página de espera la pone otro módulo con
`setUiPageHandler(fn)`; sin handler, `GET /ui/<code>` responde
404 `{error:'ui-page-missing'}`.

| Dirección | Mensaje (`v:1` + `kind`, por el WS autenticado) |
|---|---|
| d→r | `tunnel-register {deviceId}` → `tunnel-registered` |
| d→r | `ui-publish {urlCode (12+ chars), exp}` → `ui-published` |
| r→d | `ui-request {reqId, urlCode, ua, ip}` (primera visita a `/ui/<code>`) |
| d→r | `ui-decision {reqId, allow}` → `ui-decision-ack` (sin decisión en 120 s → `denied`) |
| d→r | `ui-bind {urlCode, sessionToken (hex 32+), exp}` → `ui-bound` |
| d→r | `ui-unbind {sessionToken}` → `ui-unbound` (borra token Y publicación) |
| r→d / d→r | `http-req {id, method, path, headers, bodyB64}` / `http-res {id, status, headers, bodyB64}` (timeout 30 s → 504) |
| r→d / d→r | `ws-open {id}`, `ws-msg {id, dataB64, isBinary}` (ambos sentidos), `ws-close {id}` (idem) |
| r→d | `error {error, detail?}` si el mensaje es inválido |

| Método | Ruta navegador→relay (pública, con rate-limit) | Respuesta |
|---|---|---|
| GET | `/ui/<urlCode>` | página de espera (handler externo) o 404 JSON |
| GET | `/ui/<urlCode>/status` | `{status: pending\|approved\|denied\|expired, sessionToken?}` (el token, solo en el primer poll tras aprobar) |
| * | `/t/<sessionToken>/<path>` | proxy al daemon (401 token malo/caducado, 502 daemon offline, 504 timeout; `<base href>` inyectado en `text/html`) |
| WS | `/t/<sessionToken>/ws` | puente bidireccional crudo hacia el daemon |

Notas: al caer el socket del daemon se borran sus publicaciones, sesiones
y puentes; `prune()` (cada 60 s en `index.ts`) expira códigos/sesiones y
marca `denied` los `ui-request` sin respuesta; rate-limit con la misma
ventana global bajo claves `ui:<ip>` / `t:<ip>`; cuerpos > 5 MB → 413;
timeouts configurables (`uiRequestTimeoutMs`, `httpTimeoutMs`).

## Límites del MVP (decisiones conscientes)

- Sin cola persistente: destino offline ⇒ `error offline`, el mensaje se pierde.
- Sin forward secrecy (ECDH estático entre identidades; rotar identidad = re-registrar + re-emparejar).
- Pairing en memoria: los códigos mueren al reiniciar (por diseño; SQLite solo guarda dispositivos).
- Retención GDPR: sesiones hasta su `exp` (`prune()` cada 60 s); dispositivos inactivos 90 días → purga (`pruneIdleDevices`); rate-limits solo en memoria; logs sin IPs en disco. Ver `GET /privacy` y `docs/legal/privacy.md`.
- Anti-replay (`nonce`/counter) lo valida el cliente, no el relay.
