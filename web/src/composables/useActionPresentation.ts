/**
 * Presentation an action brings to the key.
 *
 * - `plain`: run action. Does something on press, changes nothing visible.
 * - `data`: dynamic datum (`dynamic: true` in the manifest). Its value is
 *   shown INSIDE the standard key (icon/text/image are kept).
 *   Several may coexist; the first wins (same as current polling).
 * - `control`: interactive control (`surface: 'control'` + known
 *   `component`). OWNS the surface: replaces the key's content with an
 *   own component. Only one control per key fits.
 *
 * The render only uses the closed CONTROL_ACTION_COMPONENTS list (action
 * type -> component). The daemon never sends HTML/JS to render.
 */

/** Visual components the UI knows how to render for a control. */
export const CONTROL_COMPONENTS = [
  'volume-range',
  'audio-control',
  'media-transport',
  'smart-home',
  'spotify-player',
  'voice-panel',
  'soundboard',
  'stream-studio',
  'creative-tools',
  'calendar-agenda',
  'pomodoro',
  'status-cards',
  'workflow-control',
  'input-macro',
  'git-deck',
] as const
export type ControlComponent = (typeof CONTROL_COMPONENTS)[number]

/**
 * Does an action match the user's search? Library and palette use
 * the SAME criterion (name + type + group): before, the library looked at
 * name+type and the palette at name+group, so `toast` gave 0 in the palette and
 * `home assistant` 0 in the library even though the action existed.
 */
export function matchesActionQuery(
  action: { name?: unknown; type?: unknown; group?: unknown },
  query: unknown,
): boolean {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return true
  const haystack = [action?.name, action?.type, action?.group]
    .map((v) => (typeof v === 'string' ? v : ''))
    .join(' ')
    .toLowerCase()
  return q.split(/\s+/).every((token) => token.length === 0 || haystack.includes(token))
}

/**
 * Which action type each control component renders.
 * Source of truth for rendering and compatibility rules.
 */
export const CONTROL_ACTION_COMPONENTS: Record<string, ControlComponent> = {
  'audio-mixer.volume-control': 'volume-range',
  'audio-mixer.mic-mute': 'audio-control',
  'audio-mixer.output-switch': 'audio-control',
  'multimedia.multimedia': 'media-transport',
  'homeassistant.entity': 'smart-home',
  'homeassistant.light': 'smart-home',
  'homeassistant.switch': 'smart-home',
  'homeassistant.cover-control': 'smart-home',
  'homeassistant.climate-set': 'smart-home',
  'homeassistant.sensor-value': 'smart-home',
  'homeassistant.get-state': 'smart-home',
  'hue-extra.toggle': 'smart-home',
  'hue-extra.brightness': 'smart-home',
  'hue-extra.color': 'smart-home',
  'hue-extra.scene': 'smart-home',
  'govee.toggle': 'smart-home',
  'govee.brightness': 'smart-home',
  'govee.color': 'smart-home',
  'govee.scene': 'smart-home',
  'tuya.device': 'smart-home',
  'tapo.device': 'smart-home',
  'wled.power': 'smart-home',
  'wled.brightness': 'smart-home',
  'wled.color': 'smart-home',
  'wled.preset': 'smart-home',
  'wled.effect': 'smart-home',
  'wled.segment': 'smart-home',
  'wled.status': 'smart-home',
  'nanoleaf.nanoleaf': 'smart-home',
  'nanoleaf.pair': 'smart-home',
  'shelly.shelly': 'smart-home',
  'spotify.now-playing': 'spotify-player',
  'discord.toggle-mute': 'voice-panel',
  'discord.status': 'voice-panel',
  'meetings.control': 'voice-panel',
  'push-to-talk.mute': 'voice-panel',
  'voicemod.get-status': 'voice-panel',
  'voicemeeter.strip-mute': 'voice-panel',
  'voicemeeter.bus-mute': 'voice-panel',
  'soundboard.play': 'soundboard',
  'obs.status': 'stream-studio',
  'obs.scene-preview': 'stream-studio',
  'obs.screenshot': 'status-cards',
  'twitch.viewer-count': 'stream-studio',
  'youtube.viewer-count': 'stream-studio',
  'shadowplay.check-status': 'stream-studio',
  'premiere.transport': 'creative-tools',
  'davinci.transport': 'creative-tools',
  'photoshop.brush-size': 'creative-tools',
  'blender.viewport': 'creative-tools',
  'calendar.next-event': 'calendar-agenda',
  'timer.start': 'pomodoro',
  'timer.stop': 'pomodoro',
  'timer.status': 'pomodoro',
  'timer.pause': 'pomodoro',
  'timer.resume': 'pomodoro',
  'timer.toggle': 'pomodoro',
  'timer.reset': 'pomodoro',
  'input-macro.play': 'input-macro',
  'input-macro.stop': 'input-macro',
  'input-macro.list': 'input-macro',
  'pc-vitals.summary': 'status-cards',
  'pc-vitals.monitor': 'status-cards',
  'pc-vitals.fan-speed': 'status-cards',
  'pc-vitals.disk-usage': 'status-cards',
  'pc-vitals.net-speed': 'status-cards',
  'net.ping': 'status-cards',
  'pc-vitals.uptime': 'status-cards',
  'pc-vitals.process-top': 'status-cards',
  'weather.now': 'status-cards',
  'weather.forecast': 'status-cards',
  'email.unread': 'status-cards',
  'email.open-inbox': 'status-cards',
  'slack.unread-count': 'status-cards',
  'slack.open-channel': 'status-cards',
  'minecraft.server-status': 'status-cards',
  'minecraft.query-latency': 'status-cards',
  'steam.presence': 'status-cards',
  'steam.server-status': 'status-cards',
  'webcam.snapshot': 'status-cards',
  'clipboard.history': 'workflow-control',
  'clipboard.list-slots': 'workflow-control',
  'clipboard.paste-slot': 'workflow-control',
  'clipboard.save-slot': 'workflow-control',
  'clipboard.search': 'workflow-control',
  'flow.set-var': 'workflow-control',
  'flow.toggle-var': 'workflow-control',
  'flow.get-var': 'workflow-control',
  'flow.wait': 'workflow-control',
  'flow.wait-until': 'workflow-control',
  'flow.if-else': 'workflow-control',
  'flow.loop': 'workflow-control',
  'flow.try-catch': 'workflow-control',
  'flow.counter': 'workflow-control',
  'flow.random': 'workflow-control',
  'flow.cycle': 'workflow-control',
  'voice.speak-clipboard': 'workflow-control',
  'git-deck.status': 'git-deck',
  'profile-auto.status': 'workflow-control',
  'profile-auto.switch-profile': 'workflow-control',
  'page.page': 'workflow-control',
  'window-manager.layout-list': 'workflow-control',
  'window-manager.layout-restore': 'workflow-control',
  'midi-osc.send-osc': 'workflow-control',
}

export type SurfaceKind = 'plain' | 'data' | 'control'

/** Looks up the definition (adata) of an action type in the plugin list. */
export function findActionAdata(plugins: any[] | undefined, type: string): any | null {
  if (!type || typeof type !== 'string') return null
  for (const entry of plugins ?? []) {
    const [pid, pdata] = entry as [string, any]
    for (const [aid, adata] of pdata?.actions ?? []) {
      if (`${pid}.${aid}` === type) return adata ?? null
    }
  }
  // Type with no prefix or legacy: matches by suffix.
  for (const entry of plugins ?? []) {
    const [, pdata] = entry as [string, any]
    for (const [aid, adata] of pdata?.actions ?? []) {
      if (aid === type) return adata ?? null
    }
  }
  return null
}

/** Presentation class of an action from its manifest adata. */
export function actionSurfaceKind(adata: any): SurfaceKind {
  if (!adata || typeof adata !== 'object') return 'plain'
  if (adata.surface === 'control' && typeof adata.component === 'string' &&
    (CONTROL_COMPONENTS as readonly string[]).includes(adata.component)) {
    return 'control'
  }
  if (adata.dynamic === true) return 'data'
  return 'plain'
}

/**
 * Declared Elgato controllers of an action (`['Keypad']`, `['Encoder']`,
 * both). Absent/empty = unspecified (native BunDeck actions), which every
 * surface may offer.
 */
export function actionControllersOf(adata: any): string[] | null {
  if (!adata || !Array.isArray(adata.controllers)) return null
  const list = adata.controllers.map((c: unknown) => String(c)).filter(Boolean)
  return list.length > 0 ? list : null
}

/**
 * May this action be offered on the given surface? Encoder mode (dial
 * inspector palette) requires a declared `Encoder` controller when
 * controllers are declared; key mode requires `Keypad`. Unspecified
 * controllers are offered everywhere (native actions run on any list).
 */
export function isActionOfferedOnSurface(adata: any, encoderMode: boolean): boolean {
  const controllers = actionControllersOf(adata)
  if (!controllers) return true
  return encoderMode ? controllers.includes('Encoder') : controllers.includes('Keypad')
}

/** Presentation class of an action type (`pid.aid`). */
export function actionTypeSurfaceKind(plugins: any[] | undefined, type: string): SurfaceKind {
  // Closed map first: valid even if the manifest has not arrived yet.
  if (typeof type === 'string' && CONTROL_ACTION_COMPONENTS[type]) return 'control'
  return actionSurfaceKind(findActionAdata(plugins, type))
}

/** Is this saved action object a surface control? */
export function isControlAction(action: any): boolean {
  if (!action || typeof action.type !== 'string') return false
  return !!CONTROL_ACTION_COMPONENTS[action.type]
}

/** First surface control in an action list (or undefined). */
export function findControlAction(actions: any): any | undefined {
  if (!Array.isArray(actions)) return undefined
  return actions.find(isControlAction)
}

/** Component that should render a control action type (or null). */
export function controlComponentOf(type: string): ControlComponent | null {
  return (typeof type === 'string' && CONTROL_ACTION_COMPONENTS[type]) || null
}
