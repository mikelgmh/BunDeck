/**
 * IconPicker: recents, búsqueda ES/EN por palabra clave y auto-sugerencia
 * por tipo de acción.
 *
 * - `suggestIconsForAction`: iconos Lucide (PascalCase, como los que guarda
 *   la tecla) según el tipo de acción que se está configurando.
 * - `ICON_SEARCH_ALIASES`: la búsqueda del diálogo entiende ES/EN
 *   ("microfono" → Mic/MicOff, "luz" → Lightbulb…), no solo el nombre
 *   inglés del icono.
 * - Recents en localStorage (`bundeck:icon-recents-v1`, máx 12).
 *
 * Pregunta abierta (ver informe): ¿curar sugerencias por plugin desde el
 * manifest (p. ej. `iconHints` por acción) en vez de esta tabla manual?
 */

export interface IconHint {
  /** Subcadenas del tipo (`pid`, `aid` o `pid.aid`, minúsculas). */
  match: string[]
  /** Nombres Lucide PascalCase por orden de relevancia. */
  icons: string[]
}

export const ICON_ACTION_HINTS: IconHint[] = [
  { match: ['discord', 'mute', 'mic'], icons: ['Mic', 'MicOff', 'Headphones', 'Headset'] },
  { match: ['deafen', 'sord'], icons: ['Headphones', 'VolumeX', 'EarOff'] },
  { match: ['volume', 'volumen', 'audio-mixer', 'voicemeeter'], icons: ['Volume2', 'VolumeX', 'Volume1', 'SlidersHorizontal'] },
  { match: ['multimedia', 'media-transport', 'play', 'pause'], icons: ['Play', 'Pause', 'SkipForward', 'SkipBack'] },
  { match: ['spotify', 'music', 'musica'], icons: ['Music', 'Disc3', 'Radio'] },
  { match: ['obs', 'scene', 'escena', 'stream', 'twitch', 'youtube', 'shadowplay'], icons: ['Video', 'MonitorPlay', 'Clapperboard', 'CircleDot'] },
  { match: ['light', 'luz', 'hue', 'govee', 'bulb'], icons: ['Lightbulb', 'LightbulbOff', 'Lamp', 'Sun'] },
  { match: ['switch', 'enchufe', 'plug', 'tapo', 'tuya'], icons: ['Plug', 'PlugZap', 'Power'] },
  { match: ['cover', 'persiana', 'blind'], icons: ['Blinds', 'PanelTopOpen', 'ArrowUpDown'] },
  { match: ['climate', 'clima', 'temperature', 'temperatura', 'thermostat'], icons: ['Thermometer', 'Snowflake', 'Flame'] },
  { match: ['camera', 'camara', 'webcam', 'foto'], icons: ['Camera', 'Webcam', 'Image'] },
  { match: ['timer', 'pomodoro', 'clock', 'reloj', 'cronometro'], icons: ['Timer', 'Hourglass', 'Clock', 'AlarmClock'] },
  { match: ['calendar', 'calendario', 'event'], icons: ['Calendar', 'CalendarDays', 'BellRing'] },
  { match: ['clipboard', 'portapapeles', 'copy', 'paste'], icons: ['Clipboard', 'ClipboardCopy', 'ClipboardPaste', 'History'] },
  { match: ['hotkey', 'keyboard', 'tecla', 'type'], icons: ['Keyboard', 'Command', 'Type'] },
  { match: ['shell', 'terminal', 'command', 'script'], icons: ['Terminal', 'SquareTerminal', 'Code'] },
  { match: ['http', 'request', 'webhook', 'api'], icons: ['Globe', 'Webhook', 'ArrowLeftRight'] },
  { match: ['open-app', 'app', 'program'], icons: ['AppWindow', 'Rocket', 'MonitorSmartphone'] },
  { match: ['open-url', 'url', 'browser', 'link'], icons: ['Link', 'ExternalLink', 'Globe'] },
  { match: ['page', 'pagina', 'folder', 'carpeta'], icons: ['Folder', 'Files', 'LayoutGrid'] },
  { match: ['profile', 'perfil', 'switch'], icons: ['User', 'Users', 'Repeat'] },
  { match: ['variable', 'flow', 'flujo', 'logic'], icons: ['Variable', 'GitBranch', 'Workflow'] },
  { match: ['delay', 'wait', 'espera', 'retraso'], icons: ['Hourglass', 'TimerOff', 'Pause'] },
  { match: ['notification', 'notify', 'toast', 'aviso'], icons: ['Bell', 'BellRing', 'Megaphone'] },
  { match: ['weather', 'clima', 'tiempo'], icons: ['CloudSun', 'Sun', 'CloudRain'] },
  { match: ['email', 'mail', 'correo', 'inbox'], icons: ['Mail', 'Inbox', 'Send'] },
  { match: ['sound', 'soundboard', 'efecto'], icons: ['AudioLines', 'Music', 'Speaker'] },
  { match: ['game', 'juego', 'minecraft', 'steam'], icons: ['Gamepad2', 'Joystick', 'Trophy'] },
  { match: ['window', 'ventana', 'layout'], icons: ['AppWindow', 'LayoutTemplate', 'Maximize'] },
  { match: ['sensor', 'sensor', 'stats', 'vitals', 'cpu'], icons: ['Activity', 'Gauge', 'Cpu'] },
  { match: ['meeting', 'reunion', 'call'], icons: ['Video', 'Phone', 'Users'] },
]

const norm = (s: unknown): string =>
  String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Iconos sugeridos para un tipo de acción (`pid.aid`). Máx `limit`. */
export function suggestIconsForAction(type: unknown, limit = 8): string[] {
  const t = norm(type)
  if (!t) return []
  const out: string[] = []
  for (const hint of ICON_ACTION_HINTS) {
    if (hint.match.some((m) => t.includes(norm(m)))) {
      for (const icon of hint.icons) {
        if (!out.includes(icon)) out.push(icon)
        if (out.length >= limit) return out
      }
    }
  }
  return out
}

/**
 * Alias ES/EN para la búsqueda: palabra escrita → nombres que también
 * valen. Se suma a la coincidencia literal (kebab del icono o título).
 */
export const ICON_SEARCH_ALIASES: Record<string, string[]> = {
  microfono: ['Mic', 'MicOff', 'Headset'],
  micro: ['Mic', 'MicOff'],
  mute: ['MicOff', 'VolumeX'],
  silenciar: ['MicOff', 'VolumeX'],
  sonido: ['Volume2', 'Volume1', 'Speaker', 'AudioLines'],
  volumen: ['Volume2', 'Volume1', 'VolumeX'],
  altavoz: ['Speaker', 'Volume2'],
  auriculares: ['Headphones', 'Headset'],
  camara: ['Camera', 'Webcam'],
  foto: ['Camera', 'Image'],
  luz: ['Lightbulb', 'Lamp', 'Sun'],
  luces: ['Lightbulb', 'Lamp'],
  bombilla: ['Lightbulb'],
  brillo: ['Sun', 'Lightbulb'],
  enchufe: ['Plug', 'PlugZap', 'Power'],
  persiana: ['Blinds'],
  temperatura: ['Thermometer'],
  clima: ['Thermometer', 'CloudSun'],
  reloj: ['Clock', 'AlarmClock', 'Timer'],
  temporizador: ['Timer', 'Hourglass'],
  calendario: ['Calendar', 'CalendarDays'],
  correo: ['Mail', 'Inbox'],
  musica: ['Music'],
  cancion: ['Music'],
  video: ['Video', 'MonitorPlay'],
  juego: ['Gamepad2'],
  ventana: ['AppWindow'],
  teclado: ['Keyboard'],
  terminal: ['Terminal', 'SquareTerminal'],
  enlace: ['Link', 'ExternalLink'],
  carpeta: ['Folder'],
  campana: ['Bell'],
  aviso: ['Bell', 'Megaphone'],
  // EN → iconos con nombre poco obvio
  mic: ['Mic'],
  camera: ['Camera'],
  bulb: ['Lightbulb'],
  plug: ['Plug'],
  bell: ['Bell'],
  clock: ['Clock'],
  keyboard: ['Keyboard'],
  link: ['Link'],
}

/** Agujas de búsqueda: la literal + alias ES/EN (normalizadas). */
export function expandIconQuery(query: unknown): string[] {
  const q = norm(query).trim()
  if (!q) return []
  const needles = new Set<string>([q])
  for (const token of q.split(/\s+/)) {
    const aliases = ICON_SEARCH_ALIASES[token]
    if (aliases) for (const a of aliases) needles.add(norm(a))
  }
  return [...needles]
}

/**
 * ¿Coincide el icono con alguna aguja? `name` en PascalCase (se compara
 * también su kebab), `title` opcional (marcas/MDI).
 */
export function iconMatchesNeedles(name: unknown, title: unknown, needles: string[]): boolean {
  if (!needles.length) return true
  const kebab = norm(String(name ?? '')).replace(/([a-z0-9])([A-Z])/g, '$1-$2')
  const hay = `${norm(name)} ${kebab} ${norm(title)}`
  return needles.some((n) => n && hay.includes(n))
}

/* ---------- Recientes ---------- */

const RECENTS_KEY = 'bundeck:icon-recents-v1'
const RECENTS_MAX = 12

export function loadIconRecents(): string[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY)
    const data = raw ? JSON.parse(raw) : []
    return Array.isArray(data) ? data.filter((x) => typeof x === 'string').slice(0, RECENTS_MAX) : []
  } catch {
    return []
  }
}

export function pushIconRecent(name: string): string[] {
  const clean = String(name ?? '').trim()
  if (!clean) return loadIconRecents()
  const next = [clean, ...loadIconRecents().filter((x) => x !== clean)].slice(0, RECENTS_MAX)
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next))
  } catch { /* mejor esfuerzo */ }
  return next
}
