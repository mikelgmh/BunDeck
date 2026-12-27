/**
 * BunDeck external plugin template (Plugin API 2.1).
 *
 * - This file runs in its OWN Worker. There is no direct access to
 *   SQLite, the daemon's FS or the network except via `api`.
 * - `register(api)` is called once at startup. It registers actions
 *   declared in manifest.json with `api.onAction`.
 * - Actions receive (params, context). `context` carries buttonId,
 *   pageId, profileId and timestamp.
 */

export function register(api) {
  api.onAction('saludo', async (params = {}, _context = {}) => {
    const nombre = params.nombre ?? 'Mundo';
    await api.log('info', `Saludo para ${nombre}`);
    return { message: `Hola, ${nombre}!` };
  });
}
