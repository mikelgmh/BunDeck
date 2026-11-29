# Política de privacidad del relay — BunDeck

**Versión:** `1.0.0` — **Fecha:** 2026-11-29
**Responsable:** operador de esta instancia del relay (por defecto, el mantenedor de BunDeck para `relay.bundeck.app`).
**Contacto:** https://github.com/mikelgmh/BunDeck/security/advisories/new (aviso privado) o la vía publicada en el repositorio.
**Alcance:** este documento cubre el **relay** (`relay.bundeck.app` u otra instancia). El daemon local no envía telemetría; ver `SECURITY.md`.

> Resumen corto: los comandos remotos (`signal`) viajan cifrados de extremo a extremo (NaCl `box`) y el relay **no puede leerlos**. Lo que sí trata son **metadatos mínimos de enrutado** (IDs aleatorios, IPs, tiempos, tamaños) y, **solo si el dueño lo habilita**, el tráfico del **túnel de UI remota**, que el operador **sí puede ver** (TLS hasta el relay). Sin túnel habilitado no hay contenido visible.

## 1. Qué datos trata el relay

| Dato | Dónde vive | Para qué | Base jurídica (GDPR) |
|---|---|---|---|
| `deviceId` (UUID aleatorio), `pubKey`, `name`, `lastSeen` | `relay.db` → tabla `devices` (SQLite persistente) | Enrutar mensajes al dispositivo correcto | Ejecución del servicio solicitado `6.1.b` |
| `token/sid`, `deviceId`, `exp`, `urlCode`, `secretHash` (sha256, nunca el secreto plano) | `relay.db` → tabla `tunnel_sessions` | Sesiones del túnel `/t/*` y `/s/*`; sobreviven a reinicios | `6.1.b` |
| `device tokens` (hashes) + cuotas de `claim/rotate/revoke` por IP | `device-tokens.json` + memoria | Vincular daemons sin compartir el secreto maestro | `6.1.b` + interés legítimo anti-abuso `6.1.f` |
| IP de conexión, `User-Agent`, tiempos de conexión, tamaños/cadencia | Memoria (rate-limiters, `ui-request` pendiente) | Seguridad, rate-limit, entregar la solicitud al anfitrión para que decida | Interés legítimo `6.1.f` |
| Contadores agregados (`online`, `devices`, `pairingPending`) | `GET /stats`, `GET /health` | Estado público, sin IDs ni claves | `6.1.f` |
| Contenido del **túnel UI** (`http-req/res`, WS tuneleado) | En tránsito, **no se almacena** | Proxy al daemon **solo tras aprobación del dueño** | Consentimiento explícito del dueño `6.1.a` (interruptor + aceptación de esta política) |
| `code` OAuth de Discord | En tránsito (`POST /api/discord/rpc-token`) | Canjearlo por tokens con `discord.com` (el `secret` nunca sale del servidor) | `6.1.b` |
| Cookie `bundeck_s` (`Path=/s/<sid>/`, `HttpOnly`, `SameSite=Lax`, `Secure` en https) | Navegador | Mantener la sesión del túnel aprobada | Estrictamente necesaria (exenta de consentimiento, pero informada aquí) |

**Nunca:** contenido de `signal` (`payloadEncrypted` opaco, sin clave privada en el servidor), claves privadas de ningún tipo, credenciales del daemon (tokens de streaming, API keys — viven en tu DB local), códigos de emparejamiento (un solo uso, en memoria 5 min, mueren al reiniciar), colas de mensajes (destino offline → `error offline`, el mensaje se pierde).

## 2. P2P primero, relay como alternativa

Cuando la red lo permite, el navegador negocia un canal **WebRTC P2P cifrado directo**: ese tráfico **no pasa por el relay**. El relay solo hace de presentador (señalización). Si la red lo bloquea, el tráfico cae al túnel del relay (visible para el operador, TLS-protegido). El `signal` E2E va sellado en ambos caminos.

La señalización/rendezvous P2P usa por defecto `stun.l.google.com:19302` (ve peticiones de binding). Auto-alójalo o reconfigúralo si no quieres implicar a Google.

## 3. Retención

| Dato | Retención |
|---|---|
| Pairing codes | 5 min en memoria; mueren al reiniciar |
| `ui-request` pendientes sin decisión | 120 s → `denied` |
| Sesiones de túnel | Hasta su `exp` (máx. 24 h + margen; `exp=0` = perenne hasta revocación); `prune()` cada 60 s |
| `devices.lastSeen` | Hasta 90 días sin verse; luego purga automática |
| Rate-limits | Ventanas de 1 min / 1 h / 24 h, solo memoria |
| Logs | Solo conteos y errores, **sin contenidos ni IPs en disco** |

## 4. Destinatarios y transferencias

Infraestructura del operador (p. ej. Openship/OpenPanel como host/contenedor). Sin cesiones a terceros salvo obligación legal. STUN por defecto implica a Google (ver §2). No hay transferencias internacionales propias más allá de donde el operador despliegue la instancia.

## 5. Tus derechos (UE/EEE)

Acceso, rectificación, supresión, oposición, limitación, portabilidad. Como los identificadores son aleatorios y no pedimos email, ejerce tus derechos indicando tu `deviceId` y ventana temporal vía el contacto de arriba. Reclamación ante tu autoridad de control (en España, la AEPD). Revocación del consentimiento del túnel: apaga “Entrar desde internet” o revoca la sesión — efecto inmediato.

## 6. Menores

Servicio no dirigido a menores de 14 años (ES) / edad mínima local aplicable. No usar el túnel en equipos de menores sin titularidad del responsable.

## 7. Seguridad

E2E con `tweetnacl` (primitiva estándar, sin cripto propia), TLS terminado en el proxy (`wss://`), tokens de un solo uso, `timingSafeEqual`, rate-limits diferenciados, `HttpOnly/Secure`, código abierto auditable. Límite honesto: el relay siempre puede observar **metadatos** (quién habla con quién, cuándo, cuánto). Si eso te importa, usa LAN o auto-aloja el relay — el contenido `signal` sigue sellado en todo caso.

## 8. Operador de tu propia instancia

Trata `relay.db` como un directorio de dispositivos, no como un buzón. Exige `RELAY_TOKEN` secreto, sirve siempre tras TLS, monta volumen persistente en `/data`, y publica tu propio contacto en esta página.

## 9. Cambios

Cambios materiales → nueva versión con fecha + aviso en la landing durante al menos 14 días. El historial vive en el repositorio (`docs/legal/`).

---

# Relay privacy policy — BunDeck (EN summary)

**Version `1.0.0` (2026-11-29).** The relay routes opaque E2E envelopes it cannot read (`signal` sealed with NaCl `box`). It processes only routing metadata: random `deviceId`s, public keys, IPs, connection times, message sizes/timing, aggregate counters, and — only after the host owner opts in — the **remote-UI tunnel traffic, which the operator CAN see** (TLS-protected to the relay). No queues, no private keys, no daemon credentials. Pairing codes: 5 min in memory. Tunnel sessions: until `exp` (max 24 h). Idle devices purged after 90 days. Rate-limits in memory only. Strictly-necessary cookie `bundeck_s` (`HttpOnly`, `SameSite=Lax`, `Secure` on https). Rights (EU/EEA): access, erasure, objection, etc. via the contact above; complaint to your supervisory authority. Self-host to avoid trusting this operator. The Spanish text above is the controlling version.
