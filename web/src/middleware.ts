/**
 * middleware.ts - LAN veto on the dev server (`:4321`).
 *
 * The real veto lives on the daemon (lan-guard: each API/WS call validates the
 * session), but the Astro dev-server would serve the static shell with no
 * check. This middleware vetoes it like the production embedded frontend
 * (`:3002`):
 * - Loopback (dev on this machine) -> always passes.
 * - Request with a session cookie (`ld_lan`) or an invitation code
 *   (`?invite=` from the QR/link) -> passes (VALIDITY is still checked by the
 *   daemon on each call; here only presence is required).
 * - Rest from LAN -> 403 with the same "Sin permiso" screen as the daemon.
 *
 * Without this, a tablet on the network loaded the dev UI with no invitation.
 * In production this file is unused (the daemon serves the UI).
 */
import type { MiddlewareHandler } from 'astro';

const LOOPBACKS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'localhost']);
const INVITE_KEYS = ['invite', 'lanInvite', 'lan_invite', 'token'];

function isLoopbackHost(host: string | null): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase().split(':')[0].replace(/^\[|\]$/g, '');
  return LOOPBACKS.has(h);
}

function hasLanCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  return /(?:^|;\s*)ld_lan=/.test(cookieHeader);
}

function lockPage(): string {
  const title = 'No permission — Sin permiso';
  const msg =
    'No permission: ask the host to show you the QR from Settings → Remote access or via the QR button in the top bar, or to send you the invite link, and try again.';
  const msgEs =
    'Sin permiso: entra con el QR del anfitrión. Pide al anfitrión que te lo enseñe desde Ajustes → Acceso remoto o con el botón de QR de la barra superior (Abrir en el móvil), o que te pase el enlace de invitación, y vuelve a intentarlo.';
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title}</title>` +
    `<style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#111827;color:#f9fafb}` +
    `.card{max-width:26rem;padding:2rem;border:1px solid #374151;border-radius:1rem;background:#1f2937;text-align:center}` +
    `h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#d1bebe;line-height:1.5}</style></head>` +
    `<body data-cy="lan-denied"><div class="card"><h1>🔒 No permission</h1>` +
    `<p>${msg}</p>` +
    `<p lang="es">${msgEs}</p>` +
    `</div></body></html>`
  );
}

export const onRequest: MiddlewareHandler = async (context, next) => {
  try {
    const clientIp = String((context as any).clientAddress ?? '').trim().toLowerCase();
    const host = context.request.headers.get('host');
    if (isLoopbackHost(host) || LOOPBACKS.has(clientIp)) return next();
    const url = new URL(context.request.url);
    if (hasLanCookie(context.request.headers.get('cookie'))) return next();
    for (const k of INVITE_KEYS) {
      if ((url.searchParams.get(k) ?? '').trim() !== '') return next();
    }
    return new Response(lockPage(), {
      status: 403,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  } catch {
    return next();
  }
};
