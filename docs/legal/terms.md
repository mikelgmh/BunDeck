# Condiciones del relay — BunDeck

**Versión:** `1.0.0` — **Fecha:** 2026-11-29
**Operador:** quien opere esta instancia (por defecto, el mantenedor de BunDeck para `relay.bundeck.app`).
**Contacto:** https://github.com/mikelgmh/BunDeck/security/advisories/new

## 1. Qué es

Servicio gratuito y sin SLA que hace dos cosas: **señalización WebRTC** (para que tus dispositivos negocien un P2P cifrado que no pasa por aquí) y **relay de respaldo + túnel** (proxy de la UI/API cuando el P2P no es posible). Código abierto (MIT) en el mismo repositorio.

## 2. Uso aceptable

No usar el relay para actividades ilícitas, abusar de rate-limits, escanear, suplantar dispositivos ajenos, ni exponer contenido ilegal a través del túnel. El operador puede limitar, suspender o revocar dispositivos/sesiones ante abuso, ataque o requerimiento legal, intentando no afectar a terceros.

## 3. Lo que debes saber antes de usar el túnel

El túnel de UI remota está **apagado por defecto**. Al activarlo aceptas expresamente que **el operador del relay puede ver el tráfico tuneleado** (TLS hasta el relay + token de sesión de un solo uso + aprobación por solicitud). Los comandos `signal` entre dispositivos emparejados siguen E2E sellados; el túnel HTTP/WS no lo está frente al operador. Úsalo solo si confías en el operador o auto-aloja tu relay. Puedes cortar el acceso al instante apagando el interruptor o revocando el código/sesión.

## 4. Disponibilidad y cambios

Sin garantía de disponibilidad, latencia o persistencia (los despliegues sin volumen pierden sesiones; ver README del relay). El operador puede actualizar, limitar o cerrar el servicio con aviso razonable en la landing. Cambios materiales de estas condiciones → nueva versión con fecha + aviso 14 días.

## 5. Responsabilidad

En la medida permitida por la ley: el servicio se ofrece “tal cual”. El operador no responde de daños indirectos ni de decisiones que tomes aprobando accesos. Nada limita derechos irrenunciables de consumidores (UE) ni responsabilidad por dolo o negligencia grave.

## 6. Relación con la privacidad

Estas condiciones se complementan con la **Política de privacidad** (`GET /privacy`, versión `1.0.0`): describe datos, retención y derechos. En caso de conflicto sobre datos personales, prevalece la Política de privacidad.

## 7. Ley aplicable

Resolución amistosa primero (vía contacto). Para la instancia pública, ley española y juzgados del domicilio del operador, sin perjuicio de fueros imperativos de consumidores en la UE.

---

# Relay terms — BunDeck (EN summary)

**Version `1.0.0` (2026-11-29).** Free service, no SLA: WebRTC signaling (P2P traffic never goes through here) plus fallback relay/tunnel proxy. No abuse (rate-limit evasion, spoofing, unlawful content); the operator may throttle or revoke abusive devices/sessions. The remote-UI tunnel is **off by default** and, when enabled, **the operator can see the tunnelled traffic** — enable only if you trust the operator or self-host. Cut access anytime by disabling or revoking. “As is” to the extent allowed by law; EU consumer rights unaffected. Privacy Policy (`GET /privacy`) prevails on personal data. Spanish text above controls.
