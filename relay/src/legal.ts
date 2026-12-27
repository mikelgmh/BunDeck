/** Relay legal texts (GDPR/ePrivacy): render source for GET /privacy and /terms.
 * The readable canonical version lives in docs/legal/*.md (ES is authoritative); here goes the HTML
 * served inline by the relay to inform at the point of collection (art. 13).
 */
import { pickLang, type LandingLang } from './landing';

export const LEGAL_VERSION = '1.0.0';
export const LEGAL_DATE = '2026-11-29';
export const CONTACT_URL = 'https://github.com/mikelgmh/BunDeck/security/advisories/new';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function shell(lang: LandingLang, title: string, body: string): string {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} — BunDeck Relay</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;line-height:1.65;background:#0f172a;color:#e2e8f0}
@media(prefers-color-scheme:light){body{background:#f1f5f9;color:#0f172a}}
.wrap{max-width:720px;margin:0 auto;padding:40px 20px 64px}
.card{background:rgba(148,163,184,.08);border:1px solid rgba(148,163,184,.25);border-radius:14px;padding:28px 24px;margin:16px 0}
h1{font-size:26px;margin:0 0 8px}h2{font-size:17px;margin:22px 0 8px}p,li{font-size:14px}ul{padding-left:20px}
.meta{font-size:12.5px;opacity:.75}code{background:rgba(148,163,184,.2);padding:1px 6px;border-radius:6px;font-size:13px}
a{color:inherit}.foot{font-size:12px;opacity:.7;margin-top:24px;display:flex;gap:14px;flex-wrap:wrap}
table{border-collapse:collapse;width:100%;font-size:13px;margin:10px 0}
th,td{border:1px solid rgba(148,163,184,.3);padding:6px 8px;text-align:left;vertical-align:top}
</style>
</head>
<body><div class="wrap">
<h1>${esc(title)}</h1>
<p class="meta">BunDeck Relay · v${LEGAL_VERSION} · ${LEGAL_DATE} · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/">Relay</a></p>
${body}
<p class="foot"><a href="/privacy">Privacidad / Privacy</a><a href="/terms">Condiciones / Terms</a><a href="/">Relay</a><a href="${CONTACT_URL}" target="_blank" rel="noreferrer">Contacto</a></p>
</div></body></html>`;
}

const PRIVACY_ES = `<div class="card"><p><strong>Resumen:</strong> los comandos remotos (<code>signal</code>) viajan cifrados de extremo a extremo (NaCl <code>box</code>) y el relay <strong>no puede leerlos</strong>. Trata solo <strong>metadatos mínimos de enrutado</strong> y, <strong>solo si el dueño lo habilita</strong>, el tráfico del <strong>túnel de UI remota, que el operador sí puede ver</strong> (TLS hasta el relay).</p></div>
<div class="card"><h2>1 · Qué datos trata</h2><table><tr><th>Dato</th><th>Dónde</th><th>Para qué / Base GDPR</th></tr>
<tr><td><code>deviceId</code>, <code>pubKey</code>, <code>name</code>, <code>lastSeen</code></td><td><code>relay.db → devices</code></td><td>Enrutar al dispositivo · <code>6.1.b</code></td></tr>
<tr><td><code>token/sid</code>, <code>deviceId</code>, <code>exp</code>, <code>urlCode</code>, <code>secretHash</code></td><td><code>relay.db → tunnel_sessions</code></td><td>Sesiones <code>/t/*</code> y <code>/s/*</code> · <code>6.1.b</code></td></tr>
<tr><td>Hashes de device tokens + cuotas por IP</td><td><code>device-tokens.json</code> + memoria</td><td>Vincular sin secreto maestro · <code>6.1.b + 6.1.f</code></td></tr>
<tr><td>IP, <code>User-Agent</code>, tiempos, tamaños/cadencia</td><td>Memoria (rate-limit, <code>ui-request</code>)</td><td>Seguridad y aprobación por el anfitrión · <code>6.1.f</code></td></tr>
<tr><td>Tráfico del túnel UI</td><td>En tránsito, <strong>no se almacena</strong></td><td>Proxy solo tras aprobación · consentimiento <code>6.1.a</code></td></tr>
<tr><td><code>code</code> OAuth Discord</td><td>En tránsito</td><td>Canje con <code>discord.com</code> (el <code>secret</code> nunca sale) · <code>6.1.b</code></td></tr>
<tr><td>Cookie <code>bundeck_s</code> (<code>HttpOnly, SameSite=Lax, Secure</code> en https)</td><td>Navegador</td><td>Sesión del túnel aprobada · estrictamente necesaria</td></tr></table>
<p><strong>Nunca:</strong> contenido <code>signal</code> (opaco), claves privadas, credenciales del daemon, códigos de emparejamiento (5 min en memoria), colas de mensajes (offline → se pierde).</p></div>
<div class="card"><h2>2 · P2P primero</h2><p>El navegador intenta un WebRTC P2P directo (no pasa por el relay). Si la red lo bloquea, cae al túnel (visible para el operador). La señalización usa por defecto <code>stun.l.google.com:19302</code>; auto-alójalo para evitar a Google.</p></div>
<div class="card"><h2>3 · Retención</h2><p>Pairing 5 min en memoria · <code>ui-request</code> 120 s → <code>denied</code> · sesiones hasta su <code>exp</code> (máx. 24 h; <code>prune()</code> cada 60 s) · dispositivos inactivos 90 días → purga · rate-limits solo en memoria · logs solo conteos, <strong>sin IPs en disco</strong>.</p></div>
<div class="card"><h2>4 · Derechos (UE/EEE)</h2><p>Acceso, supresión, oposición, limitación, portabilidad: indica tu <code>deviceId</code> y ventana temporal vía <a href="${CONTACT_URL}" target="_blank" rel="noreferrer">contacto</a>. Reclamación ante tu autoridad (AEPD en España). Revocar el túnel: apaga “Entrar desde internet” o revoca la sesión (efecto inmediato). Texto completo: <code>docs/legal/privacy.md</code> (la versión ES controla).</p></div>`;

const PRIVACY_EN = `<div class="card"><p><strong>Summary:</strong> remote commands (<code>signal</code>) are end-to-end encrypted (NaCl <code>box</code>); the relay <strong>cannot read them</strong>. It processes only minimal <strong>routing metadata</strong> and — <strong>only after the owner opts in</strong> — the <strong>remote-UI tunnel traffic, which the operator CAN see</strong> (TLS to the relay).</p></div>
<div class="card"><h2>1 · Data</h2><p><code>deviceId/pubKey/name/lastSeen</code> (SQLite <code>devices</code>) · tunnel sessions <code>token/sid/exp/urlCode/secretHash</code> (<code>tunnel_sessions</code>) · device-token hashes + per-IP quotas · IP / User-Agent / timing / sizes (memory only) · tunnel traffic (in transit, never stored) · Discord OAuth <code>code</code> (in transit; secret never leaves) · strictly-necessary cookie <code>bundeck_s</code> (<code>HttpOnly, SameSite=Lax, Secure</code> on https). <strong>Never:</strong> <code>signal</code> contents, private keys, daemon credentials, pairing codes (5 min memory), message queues.</p></div>
<div class="card"><h2>2 · Retention</h2><p>Pairing 5 min · pending requests 120 s → denied · sessions until <code>exp</code> (max 24 h, pruned every 60 s) · idle devices 90 days → purged · rate-limits memory-only · logs are counts only, <strong>no IPs on disk</strong>.</p></div>
<div class="card"><h2>3 · Rights (EU/EEA)</h2><p>Access, erasure, objection, restriction, portability via <a href="${CONTACT_URL}" target="_blank" rel="noreferrer">contact</a> (send your <code>deviceId</code> + time window). Complaint to your supervisory authority. Full text: <code>docs/legal/privacy.md</code> (Spanish controls).</p></div>`;

const TERMS_ES = `<div class="card"><p>Servicio gratuito <strong>sin SLA</strong>: <strong>señalización WebRTC</strong> (el P2P no pasa por aquí) y <strong>relay de respaldo + túnel</strong>. Código abierto (MIT).</p></div>
<div class="card"><h2>Uso aceptable</h2><p>Nada ilícito, nada de abusar de rate-limits, suplantar dispositivos o exponer contenido ilegal por el túnel. El operador puede limitar o revocar ante abuso o requerimiento legal.</p></div>
<div class="card"><h2>Túnel: consentimiento</h2><p>Apagado por defecto. Al activarlo aceptas que <strong>el operador puede ver el tráfico tuneleado</strong>. Los <code>signal</code> E2E siguen sellados; el túnel HTTP/WS no lo está frente al operador. Corta el acceso apagando el interruptor o revocando el código/sesión.</p></div>
<div class="card"><h2>Disponibilidad y ley</h2><p>“Tal cual”, sin garantía de persistencia. Cambios materiales → nueva versión + aviso 14 días. En datos personales prevalece la <a href="/privacy">Privacidad</a>. Resolución amistosa primero; instancia pública: ley española.</p></div>`;

const TERMS_EN = `<div class="card"><p>Free service, <strong>no SLA</strong>: WebRTC signaling (P2P never goes through here) plus fallback relay/tunnel. Open source (MIT).</p></div>
<div class="card"><h2>Acceptable use</h2><p>No unlawful use, rate-limit abuse, device spoofing, or unlawful tunnel content. The operator may throttle or revoke abusive devices/sessions.</p></div>
<div class="card"><h2>Tunnel consent</h2><p>Off by default. Enabling means you accept that <strong>the operator can see tunnelled traffic</strong>. E2E <code>signal</code> stays sealed; tunnel HTTP/WS does not (vis-à-vis the operator). Cut access anytime by disabling or revoking.</p></div>
<div class="card"><h2>Availability &amp; law</h2><p>“As is”, no persistence warranty. Material changes → new version + 14-day notice. <a href="/privacy">Privacy</a> prevails on personal data. Spanish text controls.</p></div>`;

export function legalLang(req: Request): LandingLang {
  return pickLang(req);
}

export function renderPrivacyPage(req: Request): Response {
  const lang = legalLang(req);
  const title = lang === 'en' ? 'Privacy policy' : 'Política de privacidad';
  if ((req.headers.get('accept') ?? '').includes('application/json')) {
    return Response.json({ document: 'privacy', version: LEGAL_VERSION, date: LEGAL_DATE, lang });
  }
  return new Response(shell(lang, title, lang === 'en' ? PRIVACY_EN : PRIVACY_ES), {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}

export function renderTermsPage(req: Request): Response {
  const lang = legalLang(req);
  const title = lang === 'en' ? 'Relay terms' : 'Condiciones del relay';
  if ((req.headers.get('accept') ?? '').includes('application/json')) {
    return Response.json({ document: 'terms', version: LEGAL_VERSION, date: LEGAL_DATE, lang });
  }
  return new Response(shell(lang, title, lang === 'en' ? TERMS_EN : TERMS_ES), {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}

/** Legal links for footers (landing / waiting / gone pages). */
export function legalFooterLinks(lang: LandingLang): string {
  const p = lang === 'en' ? 'Privacy' : 'Privacidad';
  const t = lang === 'en' ? 'Terms' : 'Términos';
  return `<a href="/privacy">${p}</a> · <a href="/terms">${t}</a>`;
}
