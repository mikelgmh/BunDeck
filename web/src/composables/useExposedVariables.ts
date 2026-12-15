import { computed } from 'vue'
import { vars, getVar } from './useVars'
import { fmt } from './useExpressions'

/**
 * Catálogo web espejo del contrato daemon (`variables/exposed.ts`):
 * qué variable expone cada acción. La fuente de verdad del VALOR es el
 * daemon (las escrituras llegan por WS `variable.changed` y se funden en
 * `vars` vía `upsertRemoteVar`); aquí solo se declara el mapeo para listar
 * "variables disponibles" en la pestaña Aspecto.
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
  /** 'action' = la expone una acción de esta tecla; 'global' = Ajustes → Variables. */
  origin: 'action' | 'global'
  fromAction?: string
  live: string
}

/**
 * Pareja de apariencias predefinidas para una variable de estado (on/off).
 * `color`/`bg` son índices de paleta (como los looks: SWATCHES/LOOK_BGS);
 * `titleKey` es clave i18n resuelta al añadir (respeta el idioma actual).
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

/** Curaduría por variable expuesta: qué par on/off se ofrece. */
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

/** Dominio HA (`light` de `light.salon`): decide los iconos del preset. */
export function haDomainOf(entityId: unknown): string {
  return String(entityId ?? '').split('.')[0]?.trim().toLowerCase() ?? ''
}

/** FNV-1a 32 bits (idéntico al del daemon: nombres iguales a igualdad de entidad). */
function fnv1a32(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Variable por entidad para Home Assistant (`ha_light_salon`,
 * `ha_switch_cafetera`…). Regla idéntica a la del daemon
 * (`variables/exposed.ts::haVarNameFor`): minúsculas, todo lo que no sea
 * `[a-z0-9]` → `_`, tope 40; si recorta, sufijo hash para no colisionar.
 * Sin entityId válido → null (se usa la legada `homeassistantOn`).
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

/** Variable de estado que usa el preset HA: por entidad si se conoce, legada si no. */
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
 * Iconos por dominio para `homeassistantOn` (una sola variable global por
 * compatibilidad: los looks existentes con `Lightbulb` siguen valiendo).
 * Dominios ausentes = sin semántica on/off (escena, script, automatización,
 * sensor numérico…): no se ofrece preset.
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
 * Preset HA para una entidad: sin entidad aún (recién añadida) NO se ofrece
 * ninguno (antes se ofrecía el genérico de bombilla con la variable global
 * `homeassistantOn`, que luego quedaba clavada aunque se eligiera un botón
 * u otra entidad sin on/off). Con entidad se usa su dominio y su variable
 * por entidad; con dominio sin on/off, ninguno.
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
 * Pares on/off predefinidos para las variables de estado DE ESTA TECLA.
 * Un clic añade el look correspondiente (se omite si la cond ya existe).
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
    // Home Assistant: iconos según el dominio de la entidad elegida y
    // variable POR ENTIDAD (cada botón sigue a la suya; la legada global
    // `homeassistantOn` la comparten todos y mostraba estados cruzados).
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

/** Looks válidos de una lista posiblemente corrupta. */
export function cleanLooksList(v: unknown): any[] {
  return (Array.isArray(v) ? v : []).filter((l) => l && typeof l === 'object')
}

/**
 * Decisión al añadir una acción con estados: null = no hay nada que
 * proponer (sin presets para la acción, o todo ya aplicado). Si la tecla
 * aún no tiene condiciones, `missing` trae el par completo (el llamador
 * decide entre añadir en silencio o preguntar). `params` afina el preset
 * (p. ej. el dominio de `entityId` en Home Assistant).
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
 * ¿Los looks son exactamente el par genérico auto-añadido (bombilla con la
 * variable global, sin personalizar)? Sirve para migrarlo… o retirarlo.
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
 * Mejora de iconos al elegir entidad HA: si los looks son exactamente el par
 * genérico auto-añadido (bombilla, sin personalizar) y la entidad ya tiene
 * dominio con preset propio (switch, cover, clima…), devuelve los looks con
 * los iconos/títulos del dominio; si no, null (no tocar: el usuario ya los
 * personalizó o no hay nada que mejorar). Solo se llama al editar parámetros
 * (la entidad aún está vacía al añadir la acción).
 * Además migra la condición a la variable por entidad: el par genérico usa
 * la legada global `homeassistantOn` (compartida por todas las entidades y
 * origen de estados cruzados entre botones); al concretar la entidad, cada
 * botón pasa a seguir solo a la suya (`ha_<dominio>_<nombre>`).
 * Dominios SIN semántica on/off (botón, escena, sensor…): el par genérico
 * no significa nada ahí; si está intacto se RETIRA ([]) en vez de migrar.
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

/** Apariencia base para decidir si el usuario la personalizó. */
export interface PresetBase {
  icon?: string
  textColor?: string
  backgroundColor?: string
  iconImage?: string
}

/** Icono 'Zap'/vacío + colores de fábrica + sin imagen = aspecto de fábrica.
 *  Ojo: el borrador trae textColor '#e8e9eb' de serie (equivale a vacío). */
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
 * Resuelve un preset a look definitivo: si el usuario ya personalizó la
 * tecla, la condición del estado por defecto (off) hereda SU icono para
 * que el estado normal siga pareciendo su botón; si todo es de fábrica,
 * se usan los iconos de la acción.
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

/** Acciones en todas las listas de la tecla (click/double/triple/long + reglas). */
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
 * Variables disponibles en Aspecto: primero las que exponen las acciones
 * DE ESTA TECLA (con su valor actual en vivo), luego el resto de globales.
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
    // Home Assistant: además de la legada global (compartida por todas las
    // entidades), la variable POR ENTIDAD de esta acción, que es la que de
    // verdad sigue su icono.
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
  // Variable de estados (sección Estados): se gobierna desde la tecla y sus
  // condiciones la leen; si aún no existe en Ajustes se muestra sin valor.
  const sv = String(buttonConfig?.stateVar ?? '').trim()
  if (sv && !seen.has(sv)) {
    const v = getVar(sv)
    out.push({ name: sv, type: 'num', origin: 'global', live: v ? fmt(v.v) : '' })
  }
  return out
}

/** Versión reactiva para la pestaña Aspecto. */
export function useAvailableVars(buttonConfig: () => any) {
  return computed(() => availableVarsOf(buttonConfig()))
}
