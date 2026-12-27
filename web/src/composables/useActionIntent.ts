/**
 * Intent search (ES/EN) for the action library.
 *
 * The library groups by plugin; whoever types "quiero mutear" does not know
 * that the action lives in Discord or in the mixer. This index translates
 * natural-language intents into concrete action types and is used
 * as an ADDITIVE criterion over `matchesActionQuery` (which still rules
 * for name/type/group). No redesign: intent matches
 * show as the first group ("Sugeridas").
 *
 * Open question (see report): curate this index by hand per plugin
 * or derive it from the manifest (per-action keywords)? Today it is manual and
 * deliberately short; if a plugin renames actions it must be
 * updated by hand.
 */

export interface IntentEntry {
  /** ES/EN patterns in lowercase (substrings, no regex). */
  match: string[]
  /** Suggested action types (`pid.aid`), by relevance order. */
  types: string[]
}

export const INTENT_INDEX: IntentEntry[] = [
  { match: ['mute', 'mutea', 'silencia', 'silenciar', 'micro'], types: ['discord.toggle-mute', 'audio-mixer.mic-mute', 'voicemeeter.strip-mute', 'voicemeeter.bus-mute', 'meetings.control'] },
  { match: ['sord', 'deafen', 'ensord'], types: ['discord.toggle-deafen', 'voicemeeter.strip-mute'] },
  { match: ['volumen', 'volume', 'subir', 'bajar', 'louder', 'quieter', 'volup', 'voldow'], types: ['audio-mixer.volume-control', 'multimedia.multimedia', 'voicemeeter.strip-gain'] },
  { match: ['play', 'pausa', 'pause', 'reproduc', 'siguiente', 'anterior', 'next', 'prev', 'multimedia'], types: ['multimedia.multimedia', 'spotify.now-playing', 'media-transport'] },
  { match: ['spotify', 'musica', 'música', 'music', 'cancion', 'canción', 'song'], types: ['spotify.now-playing'] },
  { match: ['obs', 'escena', 'scene', 'stream', 'directo', 'live', 'grabar', 'record'], types: ['obs.status', 'obs.scene-switch', 'shadowplay.check-status', 'twitch.viewer-count', 'youtube.viewer-count'] },
  { match: ['luz', 'luces', 'light', 'bombilla', 'bulb', 'brillo', 'brightness', 'casa', 'home', 'persiana', 'cover', 'clima', 'climate', 'temperatura'], types: ['homeassistant.light', 'homeassistant.entity', 'homeassistant.switch', 'homeassistant.cover-control', 'homeassistant.climate-set', 'hue-extra.toggle', 'govee.toggle', 'tuya.device', 'tapo.device'] },
  { match: ['camara', 'cámara', 'camera', 'webcam', 'foto'], types: ['webcam.snapshot'] },
  { match: ['temporizador', 'timer', 'pomodoro', 'cuenta atras', 'cuenta atrás', 'countdown', 'cronometro', 'cronómetro'], types: ['timer.start', 'timer.stop', 'timer.status'] },
  { match: ['portapapeles', 'clipboard', 'copiar', 'pegar', 'copy', 'paste', 'historial'], types: ['clipboard.history', 'clipboard.list-slots', 'clipboard.paste-slot', 'clipboard.save-slot'] },
  { match: ['tecla', 'hotkey', 'atajo', 'shortcut', 'pulsacion', 'keystroke', 'escribir', 'type', 'texto'], types: ['hotkey.hotkey', 'type-text.type'] },
  { match: ['abrir', 'open', 'app', 'aplicacion', 'aplicación', 'programa', 'url', 'web', 'navegador', 'browser'], types: ['open-app.open-app', 'open-url.open-url'] },
  { match: ['shell', 'comando', 'command', 'script', 'terminal', 'consola', 'ejecutar'], types: ['shell.shell'] },
  { match: ['http', 'peticion', 'petición', 'request', 'api', 'webhook'], types: ['http.http'] },
  { match: ['retraso', 'delay', 'espera', 'wait', 'pausa entre'], types: ['delay.delay'] },
  { match: ['pagina', 'página', 'page', 'carpeta', 'folder', 'navegar', 'navigate'], types: ['page.page'] },
  { match: ['variable', 'variable', 'condicion', 'condición', 'if', 'flujo', 'flow'], types: ['flow.set-var', 'flow.toggle-var', 'flow.get-var', 'local.set-var', 'local.toggle-var'] },
  { match: ['perfil', 'profile', 'cambiar'], types: ['profile-auto.switch-profile', 'profile-auto.status'] },
  { match: ['calendario', 'calendar', 'evento', 'event', 'reunion', 'reunión', 'meeting'], types: ['calendar.next-event', 'meetings.control'] },
  { match: ['clima', 'weather', 'tiempo'], types: ['weather.now', 'weather.forecast'] },
  { match: ['correo', 'email', 'mail', 'inbox', 'bandeja'], types: ['email.unread', 'email.open-inbox'] },
  { match: ['discord'], types: ['discord.toggle-mute', 'discord.status'] },
  { match: ['sonido', 'sound', 'soundboard', 'efecto'], types: ['soundboard.play'] },
  { match: ['pc', 'cpu', 'memoria', 'memory', 'sistema', 'system', 'rendimiento'], types: ['pc-vitals.summary', 'pc-vitals.monitor'] },
  { match: ['ventana', 'window', 'layout'], types: ['window-manager.layout-list', 'window-manager.layout-restore'] },
]

const norm = (s: unknown): string =>
  String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/**
 * Suggested action types for a natural-language query.
 * Returns [] if there is no recognizable intent (normal literal search).
 */
export function intentTypesFor(query: unknown): string[] {
  const q = norm(query).trim()
  if (!q) return []
  const out: string[] = []
  for (const entry of INTENT_INDEX) {
    if (entry.match.some((m) => q.includes(norm(m)))) {
      for (const t of entry.types) {
        if (!out.includes(t)) out.push(t)
      }
    }
  }
  return out
}

/** Does the query look like an intent ("quiero…", verb + object)? */
export function looksLikeIntent(query: unknown): boolean {
  const q = norm(query).trim()
  if (!q) return false
  if (/^(quiero|quieres|necesito|pon|ponme|how do i|i want|turn|set|mute|unmute)\b/.test(q)) return true
  return intentTypesFor(q).length > 0
}

/**
 * Does the action match the query, by text (name/type/group) or by
 * intent (the type is in the suggested list for the query)?
 */
export function matchesActionQueryWithIntent(
  action: { name?: unknown; type?: unknown; group?: unknown },
  query: unknown,
  matchesText: (a: { name?: unknown; type?: unknown; group?: unknown }, q: unknown) => boolean,
): boolean {
  if (matchesText(action, query)) return true
  const q = norm(query).trim()
  if (!q) return true
  const wanted = intentTypesFor(q)
  if (!wanted.length) return false
  const type = typeof action?.type === 'string' ? action.type : ''
  return wanted.includes(type)
}
