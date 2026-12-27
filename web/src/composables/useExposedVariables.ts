import { computed } from 'vue'
import { vars, getVar } from './useVars'
import { fmt } from './useExpressions'

/**
 * Web catalog mirroring the daemon contract (`variables/exposed.ts`):
 * which variable each action exposes. The source of truth for the VALUE is the
 * daemon (writes arrive over WS `variable.changed` and merge into
 * `vars` via `upsertRemoteVar`); here only the mapping is declared to list
 * "available variables" in the Appearance tab.
 */
export interface ExposedVarDecl {
  name: string
  type: 'bool' | 'numeric' | 'text'
  action: string
}

export const EXPOSED_ACTION_VARS: Record<string, ExposedVarDecl[]> = {
  'discord.toggle-mute': [{ name: 'discordMuted', type: 'bool', action: 'discord.toggle-mute' }],
  'discord.toggle-deafen': [{ name: 'discordDeafened', type: 'bool', action: 'discord.toggle-deafen' }],
  'obs.mute': [{ name: 'obsMuted', type: 'bool', action: 'obs.mute' }],
  'obs.stream': [{ name: 'obsStreaming', type: 'bool', action: 'obs.stream' }],
  'obs.record': [{ name: 'obsRecording', type: 'bool', action: 'obs.record' }],
  'audio-mixer.mic-mute': [{ name: 'audioMicMuted', type: 'bool', action: 'audio-mixer.mic-mute' }],
  'audio-mixer.app-volume': [
    { name: 'multimediaMuted', type: 'bool', action: 'audio-mixer.app-volume' },
    { name: 'multimediaVolume', type: 'numeric', action: 'audio-mixer.app-volume' },
    { name: 'audioFocusApp', type: 'text', action: 'audio-mixer.app-volume' },
    { name: 'audioFocusTitle', type: 'text', action: 'audio-mixer.app-volume' },
    { name: 'audioFocusLocked', type: 'bool', action: 'audio-mixer.app-volume' },
    { name: 'audioFocusVolume', type: 'numeric', action: 'audio-mixer.app-volume' },
    { name: 'audioFocusMuted', type: 'bool', action: 'audio-mixer.app-volume' },
  ],
  'audio-mixer.get-levels': [
    { name: 'multimediaMuted', type: 'bool', action: 'audio-mixer.get-levels' },
    { name: 'multimediaVolume', type: 'numeric', action: 'audio-mixer.get-levels' },
    { name: 'audioFocusApp', type: 'text', action: 'audio-mixer.get-levels' },
    { name: 'audioFocusTitle', type: 'text', action: 'audio-mixer.get-levels' },
    { name: 'audioFocusLocked', type: 'bool', action: 'audio-mixer.get-levels' },
    { name: 'audioFocusVolume', type: 'numeric', action: 'audio-mixer.get-levels' },
    { name: 'audioFocusMuted', type: 'bool', action: 'audio-mixer.get-levels' },
  ],
  'audio-mixer.volume-control': [
    { name: 'multimediaMuted', type: 'bool', action: 'audio-mixer.volume-control' },
    { name: 'multimediaVolume', type: 'numeric', action: 'audio-mixer.volume-control' },
    { name: 'audioFocusApp', type: 'text', action: 'audio-mixer.volume-control' },
    { name: 'audioFocusTitle', type: 'text', action: 'audio-mixer.volume-control' },
    { name: 'audioFocusLocked', type: 'bool', action: 'audio-mixer.volume-control' },
    { name: 'audioFocusVolume', type: 'numeric', action: 'audio-mixer.volume-control' },
    { name: 'audioFocusMuted', type: 'bool', action: 'audio-mixer.volume-control' },
  ],
  'audio-mixer.focus-lock': [
    { name: 'audioFocusApp', type: 'text', action: 'audio-mixer.focus-lock' },
    { name: 'audioFocusTitle', type: 'text', action: 'audio-mixer.focus-lock' },
    { name: 'audioFocusLocked', type: 'bool', action: 'audio-mixer.focus-lock' },
    { name: 'audioFocusVolume', type: 'numeric', action: 'audio-mixer.focus-lock' },
    { name: 'audioFocusMuted', type: 'bool', action: 'audio-mixer.focus-lock' },
  ],
  'audio-mixer.focus-unlock': [
    { name: 'audioFocusApp', type: 'text', action: 'audio-mixer.focus-unlock' },
    { name: 'audioFocusTitle', type: 'text', action: 'audio-mixer.focus-unlock' },
    { name: 'audioFocusLocked', type: 'bool', action: 'audio-mixer.focus-unlock' },
    { name: 'audioFocusVolume', type: 'numeric', action: 'audio-mixer.focus-unlock' },
    { name: 'audioFocusMuted', type: 'bool', action: 'audio-mixer.focus-unlock' },
  ],
  'multimedia.multimedia': [
    { name: 'multimediaMuted', type: 'bool', action: 'multimedia.multimedia' },
    { name: 'multimediaPlaying', type: 'bool', action: 'multimedia.multimedia' },
    { name: 'multimediaVolume', type: 'numeric', action: 'multimedia.multimedia' },
  ],
  'display.brightness': [{ name: 'displayBrightness', type: 'numeric', action: 'display.brightness' }],
  'display.get-brightness': [{ name: 'displayBrightness', type: 'numeric', action: 'display.get-brightness' }],
  'tuya.device': [{ name: 'tuyaOn', type: 'bool', action: 'tuya.device' }],
  'tapo.device': [{ name: 'tapoOn', type: 'bool', action: 'tapo.device' }],
  'hue-extra.toggle': [{ name: 'hueOn', type: 'bool', action: 'hue-extra.toggle' }],
  'hue-extra.brightness': [{ name: 'hueOn', type: 'bool', action: 'hue-extra.brightness' }],
  'hue-extra.color': [{ name: 'hueOn', type: 'bool', action: 'hue-extra.color' }],
  'govee.toggle': [{ name: 'goveeOn', type: 'bool', action: 'govee.toggle' }],
  'govee.brightness': [{ name: 'goveeOn', type: 'bool', action: 'govee.brightness' }],
  'govee.color': [{ name: 'goveeOn', type: 'bool', action: 'govee.color' }],
  'wled.power': [{ name: 'wledOn', type: 'bool', action: 'wled.power' }],
  'wled.brightness': [{ name: 'wledOn', type: 'bool', action: 'wled.brightness' }],
  'wled.color': [{ name: 'wledOn', type: 'bool', action: 'wled.color' }],
  'wled.effect': [{ name: 'wledOn', type: 'bool', action: 'wled.effect' }],
  'wled.segment': [{ name: 'wledOn', type: 'bool', action: 'wled.segment' }],
  'wled.status': [{ name: 'wledOn', type: 'bool', action: 'wled.status' }],
  'shelly.shelly': [{ name: 'shellyOn', type: 'bool', action: 'shelly.shelly' }],
  'nanoleaf.nanoleaf': [{ name: 'nanoleafOn', type: 'bool', action: 'nanoleaf.nanoleaf' }],
  'net.wifi': [{ name: 'netWifiOn', type: 'bool', action: 'net.wifi' }],
  'net.bluetooth': [{ name: 'netBluetoothOn', type: 'bool', action: 'net.bluetooth' }],
  'net.vpn': [{ name: 'netVpnOn', type: 'bool', action: 'net.vpn' }],
  'net.ping': [{ name: 'netHostReachable', type: 'bool', action: 'net.ping' }],
  'push-to-talk.mute': [{ name: 'pttMuted', type: 'bool', action: 'push-to-talk.mute' }],
  'push-to-talk.talk': [{ name: 'pttMuted', type: 'bool', action: 'push-to-talk.talk' }],
  'homeassistant.entity': [{ name: 'homeassistantOn', type: 'bool', action: 'homeassistant.entity' }],
  'homeassistant.light': [{ name: 'homeassistantOn', type: 'bool', action: 'homeassistant.light' }],
  'homeassistant.switch': [{ name: 'homeassistantOn', type: 'bool', action: 'homeassistant.switch' }],
}

export interface AvailableVar {
  name: string
  type: string
  /** 'action' = exposed by an action of this key; 'global' = Settings -> Variables. */
  origin: 'action' | 'global'
  fromAction?: string
  live: string
}

/**
 * Preset appearance pair for a state variable (on/off).
 * `color`/`bg` are palette indexes (like looks: SWATCHES/LOOK_BGS);
 * `titleKey` is an i18n key resolved on add (respects the current language).
 */
export interface VarStatePreset {
  varName: string
  cond: string
  titleKey: string
  icon: string
  color: number | null
  bg: number
}
export interface VarStatePresetGroup {
  varName: string
  fromAction: string
  on: VarStatePreset
  off: VarStatePreset
}

/** Curation per exposed variable: which on/off pair is offered. */
const VAR_STATE_PRESET_DEFS: Record<
  string,
  { action: string; iconOn: string; iconOff: string; titleOnKey: string; titleOffKey: string; colorOn: number | null; bgOn: number }
> = {
  discordMuted: { action: 'discord.toggle-mute', iconOn: 'MicOff', iconOff: 'Mic', titleOnKey: 'bd.presetDiscordMuted', titleOffKey: 'bd.presetDiscordLive', colorOn: 4, bgOn: 1 },
  discordDeafened: { action: 'discord.toggle-deafen', iconOn: 'VolumeX', iconOff: 'Volume2', titleOnKey: 'bd.presetDiscordDeafened', titleOffKey: 'bd.presetDiscordAudio', colorOn: 4, bgOn: 1 },
  obsMuted: { action: 'obs.mute', iconOn: 'MicOff', iconOff: 'Mic', titleOnKey: 'bd.presetObsMuted', titleOffKey: 'bd.presetObsAudio', colorOn: 4, bgOn: 1 },
  obsStreaming: { action: 'obs.stream', iconOn: 'Radio', iconOff: '', titleOnKey: 'bd.presetObsLive', titleOffKey: 'bd.presetObsOffline', colorOn: 4, bgOn: 1 },
  obsRecording: { action: 'obs.record', iconOn: 'Disc', iconOff: '', titleOnKey: 'bd.presetObsRec', titleOffKey: 'bd.presetObsNotRec', colorOn: 4, bgOn: 1 },
  audioMicMuted: { action: 'audio-mixer.mic-mute', iconOn: 'MicOff', iconOff: 'Mic', titleOnKey: 'bd.presetMicMuted', titleOffKey: 'bd.presetMicOpen', colorOn: 4, bgOn: 1 },
  audioFocusLocked: { action: 'audio-mixer.focus-lock', iconOn: 'Crosshair', iconOff: 'Crosshair', titleOnKey: 'bd.presetFocusLocked', titleOffKey: 'bd.presetFocusUnlocked', colorOn: 2, bgOn: 1 },
  multimediaMuted: { action: 'multimedia.multimedia', iconOn: 'VolumeX', iconOff: 'Volume2', titleOnKey: 'bd.presetMmMuted', titleOffKey: 'bd.presetMmSound', colorOn: 4, bgOn: 1 },
  multimediaPlaying: { action: 'multimedia.multimedia', iconOn: 'Play', iconOff: 'Pause', titleOnKey: 'bd.presetMmPlaying', titleOffKey: 'bd.presetMmPaused', colorOn: 2, bgOn: 0 },
  tuyaOn: { action: 'tuya.device', iconOn: 'Lightbulb', iconOff: 'LightbulbOff', titleOnKey: 'bd.presetLightOn', titleOffKey: 'bd.presetLightOff', colorOn: 2, bgOn: 0 },
  tapoOn: { action: 'tapo.device', iconOn: 'Lightbulb', iconOff: 'LightbulbOff', titleOnKey: 'bd.presetLightOn', titleOffKey: 'bd.presetLightOff', colorOn: 2, bgOn: 0 },
  hueOn: { action: 'hue-extra.toggle', iconOn: 'Lightbulb', iconOff: 'LightbulbOff', titleOnKey: 'bd.presetLightOn', titleOffKey: 'bd.presetLightOff', colorOn: 2, bgOn: 0 },
  goveeOn: { action: 'govee.toggle', iconOn: 'Lightbulb', iconOff: 'LightbulbOff', titleOnKey: 'bd.presetLightOn', titleOffKey: 'bd.presetLightOff', colorOn: 2, bgOn: 0 },
  homeassistantOn: { action: 'homeassistant.entity', iconOn: 'Lightbulb', iconOff: 'LightbulbOff', titleOnKey: 'bd.presetLightOn', titleOffKey: 'bd.presetLightOff', colorOn: 2, bgOn: 0 },
  netWifiOn: { action: 'net.wifi', iconOn: 'Wifi', iconOff: 'WifiOff', titleOnKey: 'bd.presetWifiOn', titleOffKey: 'bd.presetWifiOff', colorOn: 2, bgOn: 0 },
  netBluetoothOn: { action: 'net.bluetooth', iconOn: 'Bluetooth', iconOff: 'BluetoothOff', titleOnKey: 'bd.presetBtOn', titleOffKey: 'bd.presetBtOff', colorOn: 2, bgOn: 0 },
  netVpnOn: { action: 'net.vpn', iconOn: 'ShieldCheck', iconOff: 'ShieldOff', titleOnKey: 'bd.presetVpnOn', titleOffKey: 'bd.presetVpnOff', colorOn: 2, bgOn: 0 },
}

/** HA domain (`light` of `light.salon`): decides the preset icons. */
export function haDomainOf(entityId: unknown): string {
  return String(entityId ?? '').split('.')[0]?.trim().toLowerCase() ?? ''
}

/** FNV-1a 32 bit (identical to the daemon's: equal names on entity equality). */
function fnv1a32(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Per-entity variable for Home Assistant (`ha_light_salon`,
 * `ha_switch_cafetera`...). Rule identical to the daemon's
 * (`variables/exposed.ts::haVarNameFor`): lowercase, anything not `[a-z0-9]`
 * -> `_`, cap 40; if trimmed, hash suffix so as not to collide.
 * With no valid entityId -> null (the legacy `homeassistantOn` is used).
 */
export function haVarNameFor(entityId: unknown): string | null {
  const s = String(entityId ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!s) return null
  const full = `ha_${s}`
  if (full.length <= 40) return full
  const hex = fnv1a32(s).toString(16).padStart(8, '0').slice(0, 6)
  return `ha_${s.slice(0, 40 - 3 - 1 - 6)}_${hex}`
}

/** State variable the HA preset uses: per-entity if known, legacy otherwise. */
export function haStateVarFor(entityId: unknown): string {
  return haVarNameFor(entityId) ?? 'homeassistantOn'
}

/**
 * Per-interface variable for net WiFi (`netwifi_wi_fi`, …).
 * Same rule as the daemon (`variables/exposed.ts::netWifiVarFor`):
 * lowercase, anything not `[a-z0-9]` → `_`, 40 cap; when truncated, hash
 * suffix to avoid collisions. Without a valid interface → null (the legacy
 * `netWifiOn` is used).
 */
export function netWifiVarFor(iface: unknown): string | null {
  const s = String(iface ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!s) return null
  const full = `netwifi_${s}`
  if (full.length <= 40) return full
  const hex = fnv1a32(s).toString(16).padStart(8, '0').slice(0, 6)
  return `netwifi_${s.slice(0, 40 - 8 - 1 - 6)}_${hex}`
}

/**
 * Per-connection variable for net VPN (`netvpn_my_vpn`, …).
 * Same rule as `netWifiVarFor`; without a valid name → null (the legacy
 * `netVpnOn` is used).
 */
export function netVpnVarFor(name: unknown): string | null {
  const s = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!s) return null
  const full = `netvpn_${s}`
  if (full.length <= 40) return full
  const hex = fnv1a32(s).toString(16).padStart(8, '0').slice(0, 6)
  return `netvpn_${s.slice(0, 40 - 7 - 1 - 6)}_${hex}`
}

/** State variable used by the net preset: per-interface when known, legacy otherwise. */
export function netWifiStateVarFor(iface: unknown): string {
  return netWifiVarFor(iface) ?? 'netWifiOn'
}

/** State variable used by the VPN preset: per-name when known, legacy otherwise. */
export function netVpnStateVarFor(name: unknown): string {
  return netVpnVarFor(name) ?? 'netVpnOn'
}

interface HaPresetDef {
  iconOn: string
  iconOff: string
  titleOnKey: string
  titleOffKey: string
  colorOn: number | null
  bgOn: number
}

/**
 * Icons by domain for `homeassistantOn` (a single global variable for
 * compat: existing looks with `Lightbulb` stay valid).
 * Missing domains = no on/off semantics (scene, script, automation,
 * numeric sensor...): no preset offered.
 */
const HA_PRESET_BY_DOMAIN: Record<string, HaPresetDef> = {
  light: { iconOn: 'Lightbulb', iconOff: 'LightbulbOff', titleOnKey: 'bd.presetLightOn', titleOffKey: 'bd.presetLightOff', colorOn: 2, bgOn: 0 },
  switch: { iconOn: 'Plug', iconOff: 'PlugZap', titleOnKey: 'bd.presetSwitchOn', titleOffKey: 'bd.presetSwitchOff', colorOn: 2, bgOn: 0 },
  fan: { iconOn: 'Fan', iconOff: 'PowerOff', titleOnKey: 'bd.presetFanOn', titleOffKey: 'bd.presetFanOff', colorOn: 2, bgOn: 0 },
  input_boolean: { iconOn: 'Plug', iconOff: 'PlugZap', titleOnKey: 'bd.presetSwitchOn', titleOffKey: 'bd.presetSwitchOff', colorOn: 2, bgOn: 0 },
  group: { iconOn: 'Plug', iconOff: 'PlugZap', titleOnKey: 'bd.presetSwitchOn', titleOffKey: 'bd.presetSwitchOff', colorOn: 2, bgOn: 0 },
  cover: { iconOn: 'ChevronsUp', iconOff: 'ChevronsDown', titleOnKey: 'bd.presetCoverOpen', titleOffKey: 'bd.presetCoverClosed', colorOn: 2, bgOn: 0 },
  climate: { iconOn: 'Thermometer', iconOff: 'PowerOff', titleOnKey: 'bd.presetClimateOn', titleOffKey: 'bd.presetClimateOff', colorOn: 2, bgOn: 0 },
  binary_sensor: { iconOn: 'Eye', iconOff: 'EyeOff', titleOnKey: 'bd.presetBinaryOn', titleOffKey: 'bd.presetBinaryOff', colorOn: 2, bgOn: 0 },
}

/**
 * HA preset for an entity: with no entity yet (just added) NONE is offered
 * (before, the generic light-bulb one was offered with the global variable
 * `homeassistantOn`, which then stayed pinned even if a button was chosen
 * or another entity with no on/off). With an entity its domain and per-entity
 * variable are used; with a domain with no on/off, none.
 */
export function haPresetDefFor(entityId: unknown): HaPresetDef | null {
  const domain = haDomainOf(entityId)
  if (!domain) return null
  return HA_PRESET_BY_DOMAIN[domain] ?? null
}

/**
 * Provenance for auto-seeded conditional aspects ("looks").
 *
 * An auto-seeded look carries `auto: true` plus `autoAction` (the action type
 * that seeded it) and `autoVar` (the state variable). Anything the user
 * creates by hand (Aspect preset buttons, "add condition", clause edits) has
 * no `auto` flag, and any content edit clears it. Later merges can therefore
 * tell pristine auto-seeds from user-owned aspects and never delete or
 * overwrite the latter.
 *
 * Policy (documented behaviour, see mergePresetLooks):
 * - A fresh add seeds only defaults relevant to the concrete action and
 *   operation (e.g. multimedia `mute` seeds the muted pair only, `next`
 *   seeds nothing).
 * - Merges never touch user-owned looks: `add` appends missing conditions
 *   only; `replace` swaps pristine auto-seeds for the new set and keeps every
 *   manual look, even when a condition string collides (the user version wins).
 * - Changing an action's operation afterwards never rewrites looks: the user
 *   keeps everything and adds new presets from the Aspect tab if wanted.
 */
export interface AutoLookProvenance {
  auto?: boolean
  autoAction?: string
  autoVar?: string
}

/** A look is a pristine auto-seed only when explicitly flagged (legacy looks lack the flag and count as manual). */
export function isAutoLook(look: unknown): boolean {
  return !!look && typeof look === 'object' && (look as Record<string, unknown>).auto === true
}

/** Strip provenance: mark a look as user-owned after any content edit. */
export function markLookManual<T extends object>(look: T): T {
  const next = { ...(look as Record<string, unknown>) } as Record<string, unknown>
  delete next.auto
  delete next.autoAction
  delete next.autoVar
  return next as T
}

/**
 * Stable signature of an auto preset set (sorted conditions, FNV-1a hex).
 * Lets callers detect divergence between the seeded set and current looks.
 */
export function autoPresetSignature(
  groups: VarStatePresetGroup[],
): string {
  const conds = groups.flatMap((g) => [g.on.cond, g.off.cond]).sort()
  let h = 0x811c9dc5
  const s = conds.join('\n')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Which multimedia state (if any) an operation actually drives. Mirrors the
 * daemon runtime (`variables/exposed.ts::extractExposedValues`) and the
 * Aspect variable list below: `mute` toggles the muted flag, transport
 * operations drive the playing flag, and navigation/volume steps expose no
 * useful state, so they seed no conditional aspects.
 */
const MM_MUTE_OPS = new Set(['mute', 'volumemute'])
const MM_PLAY_OPS = new Set(['play', 'pause', 'playpause', 'stop'])

export function multimediaPresetKind(actionParam: unknown): 'muted' | 'playing' | null {
  const a = String(actionParam ?? '').toLowerCase()
  if (MM_MUTE_OPS.has(a)) return 'muted'
  if (MM_PLAY_OPS.has(a)) return 'playing'
  return null
}

/**
 * Preset on/off pairs for THIS KEY's state variables.
 * One click adds the matching look (skipped if the cond already exists).
 */
export function presetsFor(buttonConfig: any): VarStatePresetGroup[] {
  const seen = new Set<string>()
  const out: VarStatePresetGroup[] = []
  for (const a of keyActionsOf(buttonConfig)) {
    for (const g of presetsForAction(String(a?.type ?? ''), (a as any)?.parameters)) {
      if (seen.has(g.varName)) continue
      seen.add(g.varName)
      out.push(g)
    }
  }
  return out
}

/** on/off pairs of ONE action (what it contributes when added to the key). Only those relevant to the concrete operation: e.g. multimedia `mute` contributes the muted pair, `play`/`pause` the playing pair, and `next`/`previous`/volume none. */
export function presetsForAction(type: string, params?: Record<string, any> | null): VarStatePresetGroup[] {
  const out: VarStatePresetGroup[] = []
  const t = String(type ?? '')
  // Multimedia: filter by operation. Navigation (`next`/`previous`) and
  // volume steps expose no state, so they seed nothing; `mute` seeds only
  // the muted pair and transport ops only the playing pair. Without an
  // operation yet (action just added, defaults apply) fall back to the
  // default operation's pair instead of seeding everything.
  let mmKind: 'muted' | 'playing' | null | undefined
  if (t === 'multimedia.multimedia') {
    const raw = (params as Record<string, any> | null | undefined)?.action
    mmKind = raw == null || String(raw).trim() === '' ? 'playing' : multimediaPresetKind(raw)
    if (mmKind == null) return []
  }
  for (const d of EXPOSED_ACTION_VARS[t] ?? []) {
    if (d.type !== 'bool') continue
    if (t === 'multimedia.multimedia') {
      if (d.name === 'multimediaMuted' && mmKind !== 'muted') continue
      if (d.name === 'multimediaPlaying' && mmKind !== 'playing') continue
    }
    // Home Assistant: icons by the chosen entity's domain and
    // per-entity variable (each button follows its own; the global legacy one
    // `homeassistantOn` is shared by all and showed crossed states).
    if (d.name === 'homeassistantOn') {
      const ha = haPresetDefFor(params?.entityId)
      if (!ha) continue
      const varName = haStateVarFor(params?.entityId)
      out.push({
        varName,
        fromAction: String(type ?? ''),
        on: { varName, cond: varName, titleKey: ha.titleOnKey, icon: ha.iconOn, color: ha.colorOn, bg: ha.bgOn },
        off: { varName, cond: `${varName} == falso`, titleKey: ha.titleOffKey, icon: ha.iconOff, color: null, bg: 0 },
      })
      continue
    }
    // Net: with an interface/name the per-interface/per-VPN variable is used
    // (each button follows its own, HA per-entity style); without one, the
    // legacy global from the `def`.
    if (d.name === 'netWifiOn') {
      const varName = netWifiStateVarFor(params?.interface)
      const def = VAR_STATE_PRESET_DEFS.netWifiOn
      if (!def) continue
      out.push({
        varName,
        fromAction: String(type ?? ''),
        on: { varName, cond: varName, titleKey: def.titleOnKey, icon: def.iconOn, color: def.colorOn, bg: def.bgOn },
        off: { varName, cond: `${varName} == falso`, titleKey: def.titleOffKey, icon: def.iconOff, color: null, bg: 0 },
      })
      continue
    }
    if (d.name === 'netVpnOn') {
      const varName = netVpnStateVarFor(params?.name)
      const def = VAR_STATE_PRESET_DEFS.netVpnOn
      if (!def) continue
      out.push({
        varName,
        fromAction: String(type ?? ''),
        on: { varName, cond: varName, titleKey: def.titleOnKey, icon: def.iconOn, color: def.colorOn, bg: def.bgOn },
        off: { varName, cond: `${varName} == falso`, titleKey: def.titleOffKey, icon: def.iconOff, color: null, bg: 0 },
      })
      continue
    }
    const def = VAR_STATE_PRESET_DEFS[d.name]
    if (!def) continue
    out.push({
      varName: d.name,
      fromAction: String(type ?? ''),
      on: { varName: d.name, cond: d.name, titleKey: def.titleOnKey, icon: def.iconOn, color: def.colorOn, bg: def.bgOn },
      off: { varName: d.name, cond: `${d.name} == falso`, titleKey: def.titleOffKey, icon: def.iconOff, color: null, bg: 0 },
    })
  }
  return out
}

export type PresetMergeMode = 'ignore' | 'add' | 'replace'

/** Valid looks of a possibly-corrupt list. */
export function cleanLooksList(v: unknown): any[] {
  return (Array.isArray(v) ? v : []).filter((l) => l && typeof l === 'object')
}

/**
 * Decision when adding a stateful action: null = nothing to
 * propose (no presets for the action, or everything already applied). If the key
 * still has no conditions, `missing` carries the full pair (the caller
 * decides between adding silently or asking). `params` tunes the preset
 * (e.g. the `entityId` domain in Home Assistant).
 */
export function presetOfferFor(
  currentLooks: unknown,
  actionType: string,
  params?: Record<string, any> | null,
): { groups: VarStatePresetGroup[]; missing: VarStatePreset[] } | null {
  const groups = presetsForAction(actionType, params)
  if (!groups.length) return null
  const current = cleanLooksList(currentLooks)
  const have = new Set(current.map((l) => String(l?.cond ?? '').trim()).filter(Boolean))
  const missing = groups.flatMap((g) => [g.on, g.off]).filter((p) => !have.has(p.cond))
  if (!missing.length) return null
  return { groups, missing }
}

/**
 * Are the looks exactly the auto-added generic pair (light bulb with the
 * global variable, uncustomized)? Serves to migrate it... or remove it.
 */
function isUnmodifiedGenericPair(
  current: Array<{ cond?: unknown; t?: unknown; i?: unknown }>,
  t: (key: string) => string,
): boolean {
  const generic = HA_PRESET_BY_DOMAIN.light
  if (current.length !== 2) return false
  const conds = current.map((l) => String(l?.cond ?? '').trim())
  if (conds[0] !== 'homeassistantOn' || conds[1] !== 'homeassistantOn == falso') return false
  const [on, off] = current
  return (
    String(on?.i ?? '') === generic.iconOn &&
    String(off?.i ?? '') === generic.iconOff &&
    String(on?.t ?? '') === t(generic.titleOnKey) &&
    String(off?.t ?? '') === t(generic.titleOffKey)
  )
}

/**
 * Icon improvement when choosing an HA entity: if the looks are exactly the
 * auto-added generic pair (light bulb, uncustomized) and the entity already has
 * a domain with its own preset (switch, cover, weather...), it returns the looks with
 * the domain icons/titles; otherwise null (do not touch: the user already
 * customized them or there is nothing to improve). Only called when editing parameters
 * (the entity is still empty when adding the action).
 * It also migrates the condition to the per-entity variable: the generic pair uses
 * the legacy global `homeassistantOn` (shared by all entities and the
 * origin of crossed states between buttons); on concretizing the entity, each
 * button follows only its own (`ha_<domain>_<name>`).
 * Domains with NO on/off semantics (button, scene, sensor...): the generic pair
 * means nothing there; if intact it is REMOVED ([]) instead of migrated.
 */
export function upgradeHaLooksForEntity(
  currentLooks: unknown,
  entityId: unknown,
  t: (key: string) => string,
): any[] | null {
  const domain = haDomainOf(entityId)
  const ha = HA_PRESET_BY_DOMAIN[domain]
  const current = cleanLooksList(currentLooks)
  if (!ha) {
    if (domain && isUnmodifiedGenericPair(current, t)) return []
    return null
  }
  if (domain === 'light') return null
  const generic = HA_PRESET_BY_DOMAIN.light
  if (current.length !== 2) return null
  const varName = haVarNameFor(entityId) ?? 'homeassistantOn'
  const conds = current.map((l) => String(l?.cond ?? '').trim())
  const isLegacyPair = conds[0] === 'homeassistantOn' && conds[1] === 'homeassistantOn == falso'
  const isOwnPair = conds[0] === varName && conds[1] === `${varName} == falso`
  if (!isLegacyPair && !isOwnPair) return null
  const [on, off] = current
  if (String(on?.i ?? '') !== generic.iconOn || String(off?.i ?? '') !== generic.iconOff) return null
  if (String(on?.t ?? '') !== t(generic.titleOnKey) || String(off?.t ?? '') !== t(generic.titleOffKey)) return null
  // Keep provenance when the source pair was a pristine auto-seed (re-point
  // the variable; the looks stay automatic). Manual pairs never reach here
  // (content checks above reject them), so user content is never rewritten.
  const keepAuto = isAutoLook(on) && isAutoLook(off)
  const autoAction = String((on as any)?.autoAction ?? (off as any)?.autoAction ?? 'homeassistant.entity')
  return [
    { ...on, cond: varName, t: t(ha.titleOnKey), i: ha.iconOn, c: ha.colorOn, bg: ha.bgOn, ...(keepAuto ? { auto: true, autoAction, autoVar: varName } : {}) },
    { ...off, cond: `${varName} == falso`, t: t(ha.titleOffKey), i: ha.iconOff, c: null, bg: 0, ...(keepAuto ? { auto: true, autoAction, autoVar: varName } : {}) },
  ]
}

/** Base appearance to decide whether the user customized it. */
export interface PresetBase {
  icon?: string
  textColor?: string
  backgroundColor?: string
  iconImage?: string
}

/** 'Zap' icon/empty + factory colors + no image = factory aspect.
 *  Note: the draft carries textColor '#e8e9eb' by default (equals empty). */
export function isDefaultAppearance(base: PresetBase | null | undefined): boolean {
  if (!base || typeof base !== 'object') return true
  if (String(base.iconImage ?? '') !== '') return false
  const icon = String(base.icon ?? '')
  if (icon !== '' && icon !== 'Zap') return false
  const fg = String(base.textColor ?? '').toLowerCase()
  if (fg !== '' && fg !== '#e8e9eb') return false
  if (String(base.backgroundColor ?? '') !== '') return false
  return true
}

/**
 * Resolves a preset to a definitive look: if the user already customized the
 * key, the default-state (off) condition inherits THEIR icon so the
 * normal state keeps looking like their button; if everything is factory,
 * the action icons are used.
 */
export function resolvePresetLook(
  p: VarStatePreset,
  isOff: boolean,
  base: PresetBase | null | undefined,
  t: (key: string) => string,
): { cond: string; t: string; i: string; c: number | null; bg: number } {
  const customized = !isDefaultAppearance(base)
  return {
    cond: p.cond,
    t: t(p.titleKey),
    i: isOff && customized ? String((base as PresetBase)?.icon ?? '') : p.icon,
    c: p.color,
    bg: p.bg,
  }
}

/** Resolve the on/off pair of several groups (order: on, off, on, off…). Auto-seeded looks carry provenance (`auto`); looks the user adds from the Aspect shortcuts use resolvePresetLook (unmarked) and stay manual. */
export function resolvePresetLooks(
  groups: VarStatePresetGroup[],
  base: PresetBase | null | undefined,
  t: (key: string) => string,
): Array<{ cond: string; t: string; i: string; c: number | null; bg: number; auto: true; autoAction: string; autoVar: string }> {
  return groups.flatMap((g) => [
    { ...resolvePresetLook(g.on, false, base, t), auto: true as const, autoAction: g.fromAction, autoVar: g.varName },
    { ...resolvePresetLook(g.off, true, base, t), auto: true as const, autoAction: g.fromAction, autoVar: g.varName },
  ])
}

/**
 * Pure preset merge for the dialog mode:
 * - ignore: keep everything as is.
 * - add: append missing conditions only (existing ones are never touched).
 * - replace: swap pristine auto-seeds for the new pair and keep EVERYTHING
 *   manual (created or edited by the user, or unmarked legacy looks): even a
 *   condition collision keeps the user version (never overwritten).
 * Unmarked legacy looks count as manual (always kept).
 */
export function mergePresetLooks(
  currentLooks: unknown,
  resolved: Array<{ cond: string; t: string; i: string; c: number | null; bg: number }>,
  mode: PresetMergeMode,
): any[] {
  const current = cleanLooksList(currentLooks)
  if (mode === 'ignore') return current
  if (mode === 'replace') {
    // Only pristine auto-seeds are swapped out; every manual look survives,
    // and on a condition collision the user version wins (never overwritten).
    const manual = current.filter((l) => !isAutoLook(l))
    const manualConds = new Set(manual.map((l) => String(l?.cond ?? '').trim()))
    return [...manual, ...resolved.filter((r) => !manualConds.has(String(r?.cond ?? '').trim()))]
  }
  const have = new Set(current.map((l) => String(l?.cond ?? '').trim()))
  return [...current, ...resolved.filter((r) => !have.has(String(r?.cond ?? '').trim()))]
}

function asList(v: unknown): any[] {
  return Array.isArray(v) ? v : []
}

/** Actions in all of the key's lists (click/double/triple/long + rules). */
export function keyActionsOf(buttonConfig: any): any[] {
  const out: any[] = []
  out.push(...asList(buttonConfig?.actions))
  const pa = buttonConfig?.pressActions
  if (pa && typeof pa === 'object') {
    for (const k of ['click', 'double', 'triple', 'long'] as const) out.push(...asList((pa as any)[k]))
  }
  for (const r of asList(buttonConfig?.rules)) {
    out.push(...asList((r as any)?.then), ...asList((r as any)?.else))
  }
  return out.filter((a) => a && typeof a === 'object')
}

/**
 * Variables available in Appearance: first those exposed by THIS KEY's actions
 * (with their live current value), then the rest of the globals.
 */
export function availableVarsOf(buttonConfig: any): AvailableVar[] {
  const seen = new Set<string>()
  const out: AvailableVar[] = []
  for (const a of keyActionsOf(buttonConfig)) {
    const t = String(a?.type ?? '')
    // Only `multimedia` that actually changes state counts: same criterion
    // as presetsForAction (mute → muted; play/pause/stop → playing;
    // next/previous expose nothing), plus the live volume for any
    // volume-affecting op (mute/volume steps; the watcher fills the value).
    const decls = (EXPOSED_ACTION_VARS[t] ?? []).filter((d) => {
      if (t !== 'multimedia.multimedia') return true
      const act = String((a as any)?.parameters?.action ?? '').toLowerCase()
      if (d.name === 'multimediaMuted') return multimediaPresetKind((a as any)?.parameters?.action) === 'muted'
      if (d.name === 'multimediaVolume')
        return ['mute', 'volumemute', 'volumeup', 'volumedown'].includes(act)
      return multimediaPresetKind((a as any)?.parameters?.action) === 'playing'
    })
    for (const d of decls) {
      if (seen.has(d.name)) continue
      seen.add(d.name)
      const v = getVar(d.name)
      out.push({
        name: d.name,
        type: d.type,
        origin: 'action',
        fromAction: t,
        live: v ? fmt(v.v) : '',
      })
    }
    // Home Assistant: besides the legacy global one (shared by all
    // entities), this action's per-entity variable, which is the one that truly
    // follows its icon.
    if (t === 'homeassistant.entity' || t === 'homeassistant.light' || t === 'homeassistant.switch') {
      const perEntity = haVarNameFor((a as any)?.parameters?.entityId)
      if (perEntity && !seen.has(perEntity)) {
        seen.add(perEntity)
        const v = getVar(perEntity)
        out.push({
          name: perEntity,
          type: 'bool',
          origin: 'action',
          fromAction: t,
          live: v ? fmt(v.v) : '',
        })
      }
    }
    // Net: besides the legacy global, the per-interface/per-VPN variable of
    // this action (each button follows its own).
    if (t === 'net.wifi') {
      const perIface = netWifiVarFor((a as any)?.parameters?.interface)
      if (perIface && !seen.has(perIface)) {
        seen.add(perIface)
        const v = getVar(perIface)
        out.push({
          name: perIface,
          type: 'bool',
          origin: 'action',
          fromAction: t,
          live: v ? fmt(v.v) : '',
        })
      }
    }
    if (t === 'net.vpn') {
      const perVpn = netVpnVarFor((a as any)?.parameters?.name)
      if (perVpn && !seen.has(perVpn)) {
        seen.add(perVpn)
        const v = getVar(perVpn)
        out.push({
          name: perVpn,
          type: 'bool',
          origin: 'action',
          fromAction: t,
          live: v ? fmt(v.v) : '',
        })
      }
    }
  }
  for (const v of vars.value) {
    if (seen.has(v.n)) continue
    seen.add(v.n)
    out.push({ name: v.n, type: v.t, origin: 'global', live: fmt(v.v) })
  }
  // State variable (States section): governed from the key and its
  // conditions read it; if it does not exist in Settings yet it shows valueless.
  const sv = String(buttonConfig?.stateVar ?? '').trim()
  if (sv && !seen.has(sv)) {
    const v = getVar(sv)
    out.push({ name: sv, type: 'num', origin: 'global', live: v ? fmt(v.v) : '' })
  }
  return out
}

/** Reactive version for the Appearance tab. */
export function useAvailableVars(buttonConfig: () => any) {
  return computed(() => availableVarsOf(buttonConfig()))
}
