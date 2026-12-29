/**
 * packs — catálogo de packs opcionales del wizard (Fase 2A, tareas 2.1/2.4bis).
 *
 * Los packs son ADITIVOS y ninguno viene preseleccionado: el seed ya existe
 * desde el init del daemon y el estilo Minimal/Complete de Fase 1 sigue
 * mandando sobre él; un pack nunca es el "perfil actual". Aplicar un pack
 * crea UN perfil nuevo por pack (marcador estable `packId` en profile.data)
 * con sus páginas/botones; las páginas sueltas van al perfil `default`.
 * Nada se borra/renombra/pisa: la aplicación es idempotente por marcadores
 * (`packId` en el perfil, `packSpecId` en page.data) y por ids deterministas.
 *
 * Transporte: GET /api/v1/onboarding/packs devuelve buildPacks(locale del
 * seed vía resolveSeedLocale, mismo patrón que ensureDefaultProfile) con la
 * estructura completa de páginas/botones para la preview viva del wizard.
 * Los textos visibles del daemon siguen el patrón del seed: fuente en
 * español + diccionario a inglés (SEED_EN de default-profile + PACKS_EN), sin
 * credenciales ni rutas locales del autor en los params (solo acciones
 * genéricas y plantillas editables, como las escenas OBS del seed).
 *
 * El pack `gaming` DERIVA sus páginas de buildSeedSpecs('gaming') del seed
 * (no es copia a mano): mismas páginas/botones/acciones, nuevos ids.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseService } from './db';
import { validateAutomationInput } from './flow/validate';
import {
  buildSeedSpecs,
  resolveSeedLocale,
  SEED_EN,
  SEED_I18N_VERSION,
  DEFAULT_PROFILE_ID,
  WORK_PROFILE_ID,
  GAMING_PROFILE_ID,
  type SeedLocale,
} from './default-profile';

export interface PackButtonSpec {
  position?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  kind?: string;
  data: Record<string, any>;
}

export interface PackPageSpec {
  specId: string;
  /** Id de origen en el seed (solo pack gaming derivado); para remapear
   *  navegaciones internas `page.page` a los ids nuevos al aplicar. */
  sourcePageId?: string;
  name: string;
  description: string;
  cols: number;
  rows: number;
  layoutMode: 'classic' | 'gridstack';
  buttons: PackButtonSpec[];
}

export interface PackSpec {
  id: string;
  name: string;
  description: string;
  icon: string;
  pages: PackPageSpec[];
  /** Fase C4: ids de plantillas de automatización (web/src/automationTemplates.ts)
   *  que este pack adjunta al aplicar. Ausente = el pack no trae ninguna. */
  autos?: string[];
}

// --- Forma exacta de botón/acción del seed (ver default-profile.ts) -------
type Action = { type: string; pluginId: string; parameters: Record<string, any> };

function btn(
  label: string,
  icon: string,
  backgroundColor: string,
  actions: Action[],
  extra: Record<string, any> = {},
): any {
  return {
    label,
    icon,
    emoji: '',
    textTop: '',
    textBottom: '',
    backgroundColor,
    textColor: '#ffffff',
    actions,
    ...extra,
  };
}

const mm = (action: string): Action => ({ type: 'multimedia.multimedia', pluginId: 'multimedia', parameters: { action } });
const hk = (keys: string): Action => ({ type: 'hotkey.hotkey', pluginId: 'hotkey', parameters: { keys } });
const url = (u: string): Action => ({ type: 'browser.open-url', pluginId: 'browser', parameters: { url: u } });
const go = (target: string, pageName: string): Action => ({ type: 'page.page', pluginId: 'page', parameters: { pageId: target, pageName } });
const typ = (text: string): Action => ({ type: 'type-text.type', pluginId: 'type-text', parameters: { text } });
const obsScene = (scene: string): Action => ({ type: 'obs.scene', pluginId: 'obs', parameters: { scene } });
const obsStream = (): Action => ({ type: 'obs.stream', pluginId: 'obs', parameters: { action: 'toggle' } });
const obsRecord = (): Action => ({ type: 'obs.record', pluginId: 'obs', parameters: { action: 'toggle' } });
const obsReplay = (): Action => ({ type: 'obs.replay', pluginId: 'obs', parameters: {} });
const discMute = (): Action => ({ type: 'discord.toggle-mute', pluginId: 'discord', parameters: {} });
const discDeafen = (): Action => ({ type: 'discord.toggle-deafen', pluginId: 'discord', parameters: {} });
const discPtt = (holdMs = 1500): Action => ({ type: 'discord.push-to-talk', pluginId: 'discord', parameters: { holdMs } });
const pomo = (mode: 'work' | 'break', extra: Record<string, any> = {}): Action =>
  ({ type: 'timer.start', pluginId: 'timer', parameters: { mode, ...extra } });
const pomoStop = (): Action => ({ type: 'timer.stop', pluginId: 'timer', parameters: {} });
const meetCtl = (app: 'zoom' | 'teams' | 'meet', command: string): Action =>
  ({ type: 'meetings.control', pluginId: 'meetings', parameters: { app, command } });
const spotPlay = (): Action => ({ type: 'spotify.playback', pluginId: 'spotify', parameters: { action: 'play' } });
const act = (type: string, pluginId: string, parameters: Record<string, any> = {}): Action =>
  ({ type, pluginId, parameters });

const STREAM_P = { stream: '#6d28d9', record: '#be185d', voice: '#0e7490', sound: '#15803d', web: '#2f5d8a', system: '#312e81', alert: '#b91c1c' };
const OFFICE_P = { focus: '#1f5fa8', meet: '#2a7d7a', mute: '#8a3b3b', work: '#3d4a5c', web: '#2f5d8a', time: '#8a6d2f', brk: '#3a7d4f', system: '#4a4a6a' };
const HOME_P = { light: '#b45309', scene: '#7c3aed', status: '#0e7490', web: '#2f5d8a', time: '#8a6d2f', system: '#4a4a6a' };
const CREATOR_P = { stream: '#6d28d9', record: '#be185d', capture: '#0e7490', edit: '#b45309', web: '#2f5d8a', music: '#15803d', system: '#312e81' };

function classicPage(
  packId: string,
  slug: string,
  name: string,
  description: string,
  rows: number,
  buttons: Array<{ position: number; data: any }>,
): PackPageSpec {
  return {
    specId: `${packId}/${slug}`,
    sourcePageId: `${packId}/${slug}`,
    name,
    description,
    cols: 5,
    rows,
    layoutMode: 'classic',
    buttons,
  };
}

function streamingPack(): PackSpec {
  const P = STREAM_P;
  return {
    id: 'streaming',
    name: 'Streaming',
    description: 'OBS, voz, chat y sonido para transmitir sin salir del deck.',
    icon: 'Radio',
    autos: ['mic-ready', 'presentation'],
    pages: [
      classicPage('streaming', 'directo', 'Directo', 'Escenas, directo y grabación en OBS', 3, [
        { position: 0, data: btn('Directo', 'Radio', P.stream, [obsStream()]) },
        { position: 1, data: btn('Grabar', 'Disc', P.record, [obsRecord()]) },
        { position: 2, data: btn('Clip', 'History', P.record, [obsReplay()]) },
        { position: 3, data: btn('Escena Juego', 'Clapperboard', P.stream, [obsScene('Juego')]) },
        { position: 4, data: btn('Escena Pausa', 'Pause', P.stream, [obsScene('Pausa')]) },
        { position: 5, data: btn('Silenciar', 'MicOff', P.alert, [discMute()]) },
        { position: 6, data: btn('PTT', 'Radio', P.voice, [discPtt()], { textBottom: 'Hablar' }) },
        { position: 7, data: btn('Panel Twitch', 'si:twitch', P.web, [url('https://dashboard.twitch.tv')]) },
      ]),
      classicPage('streaming', 'voz', 'Voz y chat', 'Discord, espectadores y mensajes del chat', 3, [
        { position: 0, data: btn('Ensordecer', 'Headphones', P.voice, [discDeafen()]) },
        { position: 1, data: btn('Estado Discord', 'MessageCircle', P.voice, [act('discord.status', 'discord')]) },
        { position: 2, data: btn('Espectadores', 'Users', P.stream, [act('twitch.viewer-count', 'twitch')]) },
        { position: 3, data: btn('Clip Twitch', 'Scissors', P.record, [act('twitch.create-clip', 'twitch')]) },
        { position: 4, data: btn('Saludar al chat', 'MessageSquare', P.stream, [act('twitch.chat-message', 'twitch', { message: '¡Hola a todos!' })]) },
        { position: 5, data: btn('Espectadores YT', 'si:youtube', P.web, [act('youtube.viewer-count', 'youtube')]) },
        { position: 6, data: btn('Abrir Discord', 'MessageCircle', P.voice, [url('https://discord.com/channels/@me')]) },
        { position: 7, data: btn('Estado voz', 'AudioLines', P.voice, [act('voicemod.get-status', 'voicemod')]) },
      ]),
      classicPage('streaming', 'sonido', 'Sonido', 'Micrófono, niveles y volumen del sistema', 3, [
        { position: 0, data: btn('Silenciar micro', 'MicOff', P.alert, [act('audio-mixer.mic-mute', 'audio-mixer')]) },
        { position: 1, data: btn('Niveles', 'Activity', P.sound, [act('audio-mixer.get-levels', 'audio-mixer')]) },
        { position: 2, data: btn('Vol +', 'Volume2', P.sound, [mm('volumeup')]) },
        { position: 3, data: btn('Vol −', 'Volume1', P.sound, [mm('volumedown')]) },
        { position: 4, data: btn('Silencio', 'VolumeX', P.sound, [mm('mute')]) },
        { position: 5, data: btn('Play/Pausa', 'Play', P.sound, [mm('playpause')]) },
        { position: 6, data: btn('VoiceMeeter', 'SlidersHorizontal', P.system, [act('voicemeeter.device-info', 'voicemeeter')]) },
        { position: 7, data: btn('Modo estudio', 'Repeat', P.stream, [act('obs.studio-mode', 'obs')]) },
      ]),
    ],
  };
}

function officePack(): PackSpec {
  const P = OFFICE_P;
  return {
    id: 'office',
    name: 'Oficina',
    description: 'Foco, reuniones y documentos: lo esencial para trabajar.',
    icon: 'Briefcase',
    autos: ['day-end', 'meeting-mode', 'water-reminder', 'day-end-lock'],
    pages: [
      classicPage('office', 'foco', 'Foco', 'Pomodoro y utilidades de concentración', 3, [
        { position: 0, data: btn('Foco 25’', 'Timer', P.focus, [pomo('work', { label: 'Foco profundo' })]) },
        { position: 1, data: btn('Descanso', 'Coffee', P.brk, [pomo('break')]) },
        { position: 2, data: btn('Detener', 'Square', P.system, [pomoStop()]) },
        { position: 3, data: btn('Nota rápida', 'Keyboard', P.work, [typ('Seguimiento: ')]) },
        { position: 4, data: btn('Historial portapapeles', 'ClipboardList', P.work, [act('clipboard.history', 'clipboard')]) },
        { position: 5, data: btn('Calendario', 'Calendar', P.time, [url('https://calendar.google.com')]) },
        { position: 6, data: btn('Bloquear', 'Lock', P.system, [hk('win+l')]) },
        { position: 7, data: btn('Reuniones', 'Video', P.meet, [go('office/reuniones', 'Reuniones')]) },
      ]),
      classicPage('office', 'reuniones', 'Reuniones', 'Teams y Zoom sin tocar el ratón', 3, [
        { position: 0, data: btn('Silenciar Teams', 'MicOff', P.mute, [meetCtl('teams', 'mute')]) },
        { position: 1, data: btn('Cámara Teams', 'Video', P.meet, [meetCtl('teams', 'camera')]) },
        { position: 2, data: btn('Compartir', 'ScreenShare', P.meet, [meetCtl('teams', 'share')]) },
        { position: 3, data: btn('Silenciar Zoom', 'MicOff', P.mute, [meetCtl('zoom', 'mute')]) },
        { position: 4, data: btn('Entrar Zoom', 'Phone', P.meet, [meetCtl('zoom', 'join')]) },
        { position: 5, data: btn('Meet', 'Video', P.meet, [url('https://meet.google.com')]) },
        { position: 6, data: btn('Siguiente evento', 'CalendarClock', P.time, [act('calendar.next-event', 'calendar')]) },
        { position: 7, data: btn('Foco', 'Timer', P.focus, [go('office/foco', 'Foco')]) },
      ]),
      classicPage('office', 'documentos', 'Documentos', 'Correo, docs y atajos de edición', 3, [
        { position: 0, data: btn('Correo', 'Mail', P.web, [url('https://mail.google.com')]) },
        { position: 1, data: btn('Documentos', 'FileText', P.web, [url('https://docs.google.com')]) },
        { position: 2, data: btn('Drive', 'FolderOpen', P.web, [url('https://drive.google.com')]) },
        { position: 3, data: btn('GitHub', 'Github', P.web, [url('https://github.com')]) },
        { position: 4, data: btn('Copiar', 'Copy', P.work, [hk('ctrl+c')]) },
        { position: 5, data: btn('Pegar', 'ClipboardPaste', P.work, [hk('ctrl+v')]) },
        { position: 6, data: btn('Guardar slot 1', 'ClipboardCopy', P.work, [act('clipboard.save-slot', 'clipboard', { slot: 1 })]) },
        { position: 7, data: btn('Buscar', 'Search', P.work, [hk('win+s')]) },
      ]),
    ],
  };
}

function homePack(): PackSpec {
  const P = HOME_P;
  return {
    id: 'home',
    name: 'Hogar',
    description: 'Luces, estado de la casa y ambiente desde el panel.',
    icon: 'Home',
    autos: ['backup-night'],
    pages: [
      classicPage('home', 'luces', 'Luces', 'Hue y Home Assistant (ids de luz editables)', 3, [
        { position: 0, data: btn('Luz salón', 'Lightbulb', P.light, [act('hue-extra.toggle', 'hue-extra', { lightId: '1', action: 'toggle' })]) },
        { position: 1, data: btn('Brillo salón', 'Sun', P.light, [act('hue-extra.brightness', 'hue-extra', { lightId: '1', brightness: 200 })]) },
        { position: 2, data: btn('Listar luces', 'List', P.scene, [act('hue-extra.lights-list', 'hue-extra')]) },
        { position: 3, data: btn('Luz principal HA', 'Home', P.system, [act('homeassistant.light', 'homeassistant', { entityId: 'light.salon', action: 'toggle' })]) },
        { position: 4, data: btn('Color salón', 'Palette', P.scene, [act('hue-extra.color', 'hue-extra', { lightId: '1', hue: 12000, saturation: 200 })]) },
        { position: 5, data: btn('Home Assistant', 'House', P.web, [url('http://homeassistant.local:8123')]) },
      ]),
      classicPage('home', 'estado', 'Estado', 'Tiempo y salud de este equipo', 3, [
        { position: 0, data: btn('El tiempo ahora', 'CloudSun', P.time, [act('weather.now', 'weather')]) },
        { position: 1, data: btn('Previsión', 'CalendarDays', P.time, [act('weather.forecast', 'weather', { place: 'Madrid', days: 3 })]) },
        { position: 2, data: btn('Resumen PC', 'Cpu', P.status, [act('pc-vitals.summary', 'pc-vitals')]) },
        { position: 3, data: btn('Tiempo encendido', 'Timer', P.status, [act('pc-vitals.uptime', 'pc-vitals')]) },
        { position: 4, data: btn('Avisar', 'Bell', P.scene, [act('notify.show', 'notify', { message: 'Hola desde BunDeck' })]) },
        { position: 5, data: btn('Ver dispositivos', 'ListChecks', P.system, [act('tapo.device-list', 'tapo')]) },
      ]),
      classicPage('home', 'ambiente', 'Ambiente', 'Escenas y avisos para la casa', 3, [
        { position: 0, data: btn('Escena 1', 'Sparkles', P.scene, [act('hue-extra.scene', 'hue-extra', { sceneId: '1' })]) },
        { position: 1, data: btn('Entidades HA', 'LayoutList', P.system, [act('homeassistant.entity-list', 'homeassistant')]) },
        { position: 2, data: btn('Buenas noches', 'Moon', P.scene, [act('notify.show', 'notify', { message: 'Buenas noches', title: 'BunDeck' })]) },
        { position: 3, data: btn('Luces', 'Lightbulb', P.light, [go('home/luces', 'Luces')]) },
        { position: 4, data: btn('Estado', 'Activity', P.status, [go('home/estado', 'Estado')]) },
      ]),
    ],
  };
}

function creatorPack(): PackSpec {
  const P = CREATOR_P;
  return {
    id: 'creator',
    name: 'Creador',
    description: 'Escenas, captura y proyecto para grabar y editar.',
    icon: 'Clapperboard',
    pages: [
      classicPage('creator', 'directo', 'Directo', 'OBS y plataformas para salir en vivo', 3, [
        { position: 0, data: btn('Directo', 'Radio', P.stream, [obsStream()]) },
        { position: 1, data: btn('Grabar', 'Disc', P.record, [obsRecord()]) },
        { position: 2, data: btn('Clip', 'History', P.record, [obsReplay()]) },
        { position: 3, data: btn('Escena Juego', 'Clapperboard', P.stream, [obsScene('Juego')]) },
        { position: 4, data: btn('Escena Pausa', 'Pause', P.stream, [obsScene('Pausa')]) },
        { position: 5, data: btn('Studio YouTube', 'si:youtube', P.web, [url('https://studio.youtube.com')]) },
        { position: 6, data: btn('Panel Twitch', 'si:twitch', P.web, [url('https://dashboard.twitch.tv')]) },
        { position: 7, data: btn('Música', 'Music', P.music, [spotPlay()]) },
      ]),
      classicPage('creator', 'captura', 'Captura', 'Instantáneas y cámaras', 3, [
        { position: 0, data: btn('Foto OBS', 'Camera', P.capture, [act('obs.screenshot', 'obs')]) },
        { position: 1, data: btn('Foto webcam', 'Webcam', P.capture, [act('webcam.snapshot', 'webcam')]) },
        { position: 2, data: btn('Cámaras', 'Video', P.capture, [act('webcam.list-cameras', 'webcam')]) },
        { position: 3, data: btn('Repetir NV', 'History', P.record, [act('shadowplay.instant-replay-save', 'shadowplay')]) },
        { position: 4, data: btn('Historial PS', 'History', P.edit, [act('photoshop.history', 'photoshop')]) },
        { position: 5, data: btn('Historial PR', 'History', P.edit, [act('premiere.history', 'premiere')]) },
      ]),
      classicPage('creator', 'proyecto', 'Proyecto', 'Guardar estado y repasar el trabajo', 3, [
        { position: 0, data: btn('Guardar proyecto', 'Save', P.edit, [act('davinci.save-project', 'davinci')]) },
        { position: 1, data: btn('Guardar escena', 'Save', P.edit, [act('blender.save', 'blender')]) },
        { position: 2, data: btn('Estado OBS', 'Activity', P.capture, [act('obs.status', 'obs')]) },
        { position: 3, data: btn('Foco 25’', 'Timer', P.system, [pomo('work', { label: 'Foco profundo' })]) },
        { position: 4, data: btn('YouTube Studio', 'si:youtube', P.web, [url('https://studio.youtube.com')]) },
      ]),
    ],
  };
}

function gamingPack(locale: SeedLocale): PackSpec {
  const spec = buildSeedSpecs(locale).find((s) => s.profileId === GAMING_PROFILE_ID)!;
  return {
    id: 'gaming',
    name: 'Gaming',
    description: locale === 'en'
      ? 'The seed gaming profile as an optional pack: OBS, Discord, ShadowPlay and Steam.'
      : 'El perfil gaming del seed como pack opcional: OBS, Discord, ShadowPlay y Steam.',
    icon: 'Gamepad2',
    autos: ['gaming-mode'],
    pages: spec.pages.map((pg) => ({
      specId: `gaming/${pg.id}`,
      sourcePageId: pg.id,
      name: pg.name,
      description: pg.description,
      cols: pg.cols,
      rows: pg.rows,
      layoutMode: pg.layoutMode,
      buttons: pg.widgets
        ? pg.widgets.map((w) => ({ x: w.x, y: w.y, w: w.w, h: w.h, kind: (w as any).kind, data: w.data }))
        : pg.buttons.map((b) => ({ position: b.position, data: b.data })),
    })),
  };
}

/** Traducciones ES→EN propias de los packs nuevos (las del seed van en SEED_EN). */
const PACKS_EN: Record<string, string> = {
  'OBS, voz, chat y sonido para transmitir sin salir del deck.': 'OBS, voice, chat and sound to stream without leaving the deck.',
  'Foco, reuniones y documentos: lo esencial para trabajar.': 'Focus, meetings and documents: the essentials for work.',
  'Luces, estado de la casa y ambiente desde el panel.': 'Lights, home status and atmosphere from the board.',
  'Escenas, captura y proyecto para grabar y editar.': 'Scenes, capture and project to record and edit.',
  'Escenas, directo y grabación en OBS': 'Scenes, live and recording in OBS',
  'Discord, espectadores y mensajes del chat': 'Discord, viewers and chat messages',
  'Micrófono, niveles y volumen del sistema': 'Microphone, levels and system volume',
  'Pomodoro y utilidades de concentración': 'Pomodoro and focus utilities',
  'Teams y Zoom sin tocar el ratón': 'Teams and Zoom without touching the mouse',
  'Correo, docs y atajos de edición': 'Mail, docs and editing shortcuts',
  'Hue y Home Assistant (ids de luz editables)': 'Hue and Home Assistant (editable light ids)',
  'Tiempo y salud de este equipo': 'Weather and this computer’s health',
  'Escenas y avisos para la casa': 'Scenes and notices for the home',
  'OBS y plataformas para salir en vivo': 'OBS and platforms to go live',
  'Instantáneas y cámaras': 'Snapshots and cameras',
  'Guardar estado y repasar el trabajo': 'Save state and review the work',
  'Voz y chat': 'Voice and chat',
  'Foco': 'Focus',
  'Reuniones': 'Meetings',
  'Documentos': 'Documents',
  'Luces': 'Lights',
  'Estado': 'Status',
  'Ambiente': 'Atmosphere',
  'Captura': 'Capture',
  'Proyecto': 'Project',
  'Panel Twitch': 'Twitch panel',
  'Espectadores': 'Viewers',
  'Clip Twitch': 'Twitch clip',
  'Saludar al chat': 'Greet the chat',
  '¡Hola a todos!': 'Hello everyone!',
  'Espectadores YT': 'YT viewers',
  'Abrir Discord': 'Open Discord',
  'Estado Discord': 'Discord status',
  'Estado voz': 'Voice status',
  'Silenciar micro': 'Mute mic',
  'Niveles': 'Levels',
  'Silencio': 'Mute',
  'VoiceMeeter': 'VoiceMeeter',
  'Modo estudio': 'Studio mode',
  'Historial portapapeles': 'Clipboard history',
  'Silenciar Teams': 'Mute Teams',
  'Cámara Teams': 'Teams camera',
  'Silenciar Zoom': 'Mute Zoom',
  'Entrar Zoom': 'Join Zoom',
  'Siguiente evento': 'Next event',
  'Guardar slot 1': 'Save slot 1',
  'Luz salón': 'Living room light',
  'Brillo salón': 'Living room brightness',
  'Listar luces': 'List lights',
  'Luz principal HA': 'Main HA light',
  'Color salón': 'Living room color',
  'El tiempo ahora': 'Weather now',
  'Previsión': 'Forecast',
  'Resumen PC': 'PC summary',
  'Tiempo encendido': 'Uptime',
  'Avisar': 'Notify',
  'Ver dispositivos': 'List devices',
  'Escena 1': 'Scene 1',
  'Entidades HA': 'HA entities',
  'Buenas noches': 'Good night',
  'Foto OBS': 'OBS photo',
  'Foto webcam': 'Webcam photo',
  'Cámaras': 'Cameras',
  'Repetir NV': 'NV replay',
  'Historial PS': 'PS history',
  'Historial PR': 'PR history',
  'Guardar proyecto': 'Save project',
  'Guardar escena': 'Save scene',
  'Estado OBS': 'OBS status',
  'Studio YouTube': 'YouTube Studio',
  'Hola desde BunDeck': 'Hello from BunDeck',
  'Buenas noches': 'Good night',
};

function localizePackValue(value: any): any {
  if (typeof value === 'string') return PACKS_EN[value] ?? SEED_EN[value] ?? value;
  if (Array.isArray(value)) return value.map(localizePackValue);
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) out[k] = localizePackValue(v);
    return out;
  }
  return value;
}

function authoredPacks(): PackSpec[] {
  return [streamingPack(), officePack(), homePack(), creatorPack()];
}

/** Catálogo completo en el locale pedido (patrón del seed: fuente ES + dict EN
 *  para los packs nuevos; gaming deriva de buildSeedSpecs(locale) ya localizado). */
export function buildPacks(locale: SeedLocale): PackSpec[] {
  const authored = authoredPacks();
  const localized = locale === 'en' ? (localizePackValue(authored) as PackSpec[]) : authored;
  return [...localized, gamingPack(locale)];
}

/** Catálogo plano de páginas sueltas (specId → página+pack), deduplicado. */
export function buildPackPageCatalog(locale: SeedLocale): Array<{ packId: string; page: PackPageSpec }> {
  const out: Array<{ packId: string; page: PackPageSpec }> = [];
  const seen = new Set<string>();
  for (const pack of buildPacks(locale)) {
    for (const page of pack.pages) {
      if (seen.has(page.specId)) continue;
      seen.add(page.specId);
      out.push({ packId: pack.id, page });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Aplicación en finish (2.4bis): aditiva, idempotente, nunca pisa lo existente.
// ---------------------------------------------------------------------------

export interface ApplyPacksResult {
  createdProfileIds: string[];
  createdPageIds: string[];
  skippedPageSpecIds: string[];
  /** Fase C4 (aditivo): contadores de automatizaciones/secuencias de pack. */
  automationsCreated: number;
  automationsSkippedExisting: number;
  automationsSkippedBlocked: number;
  sequencesCreated: number;
  sequencesSkippedExisting: number;
  sequencesSkippedBlocked: number;
}

/**
 * Entrada de plantilla resuelta por el wizard (opción (b) de C4: el
 * catálogo vive en web; el servidor valida forma/refs y persiste, sin
 * confiar en `needs` del cliente — solo adjunta si el pack declara el id
 * en su `autos` y los plugins están utilizables en esta instalación).
 */
export interface PackAutomationEntry {
  templateId: string;
  packId: string;
  kind: 'automation' | 'sequence';
  name?: string;
  needs?: string[];
  data: Record<string, any>;
}

/**
 * Lista EXPLÍCITA de acciones sensibles de pack (C4). Una automatización
 * con alguna (o con un parámetro obligatorio vacío de la lista TODO) nace
 * apagada + review + onApproval; una secuencia sensible se crea igual con
 * review informativo (no se ejecuta sola).
 */
export const PACK_SENSITIVE_ACTION_RE =
  /^(shell\.|system-power\.|http\.|homeassistant\.|twitch\.|youtube\.|kick\.|type-text\.|hotkey\.|input-macro\.record)/;
const PACK_TODO_PARAMS = ['command', 'url', 'host', 'scriptId', 'pageId', 'profileId', 'keys'];

function packEntryIsSensitive(data: Record<string, any>): boolean {
  let found = false;
  const walk = (v: any): void => {
    if (found || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    const type = typeof v.type === 'string' ? v.type : '';
    const params = v.parameters && typeof v.parameters === 'object' ? v.parameters : null;
    if (type && PACK_SENSITIVE_ACTION_RE.test(type)) { found = true; return; }
    if (type && params) {
      for (const k of PACK_TODO_PARAMS) {
        if (params[k] === '') { found = true; return; }
      }
    }
    for (const x of Object.values(v)) walk(x);
  };
  walk(data?.nodes ?? []);
  return found;
}

function packEntryNeeds(entry: PackAutomationEntry): string[] {
  const needs = new Set<string>(Array.isArray(entry.needs) ? entry.needs.filter((n) => typeof n === 'string' && n) : []);
  const walk = (v: any): void => {
    if (v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x); return; }
    if (typeof v.type === 'string' && v.type.includes('.')) needs.add(v.type.slice(0, v.type.indexOf('.')));
    for (const x of Object.values(v)) walk(x);
  };
  walk(entry.data?.nodes ?? []);
  return [...needs];
}

function uniqueAutomationName(db: DatabaseService, base: string): string {
  const taken = new Set(db.listFlowAutomations().map((a: any) => a.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

function uniqueScriptName(db: DatabaseService, base: string): string {
  const taken = new Set(db.listFlowScripts().map((s: any) => s.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

function parseData(raw: any): any {
  if (raw == null) return {};
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return {}; }
  }
  return raw;
}

function sanitizeId(s: string): string {
  return s.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
}

function remapPageRefs(value: any, remap: Map<string, string>, depth = 0): any {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => remapPageRefs(v, remap, depth + 1));
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'pageId' && typeof v === 'string' && remap.has(v)) out[k] = remap.get(v);
    else out[k] = remapPageRefs(v, remap, depth + 1);
  }
  return out;
}

function findProfileByPackId(db: DatabaseService, packId: string): any | null {
  return db.getProfiles().find((p: any) => parseData(p.data)?.packId === packId) ?? null;
}

function findPageBySpecId(db: DatabaseService, profileId: string, specId: string): any | null {
  return db.getPagesByProfile(profileId).find((p: any) => parseData(p.data)?.packSpecId === specId) ?? null;
}

function uniqueProfileId(db: DatabaseService, base: string): string {
  let candidate = base;
  let n = 2;
  while (db.getProfile(candidate)) candidate = `${base}-${n++}`;
  return candidate;
}

function resolveDestPageId(db: DatabaseService, baseCandidate: string, specId: string): string {
  let candidate = baseCandidate;
  let n = 2;
  // Si el id determinista lo ocupa otra página (otra spec), sufijo hasta libre.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const existing: any = db.getPage(candidate);
    if (!existing) return candidate;
    if (parseData(existing.data)?.packSpecId === specId) return candidate;
    candidate = `${baseCandidate}-${n++}`;
  }
}

function ensurePackPageButtons(
  db: DatabaseService,
  profileId: string,
  page: PackPageSpec,
  destPageId: string,
  remap: Map<string, string>,
) {
  let widgetIndex = 0;
  for (const b of page.buttons) {
    const isWidget = page.layoutMode === 'gridstack' || b.x !== undefined;
    const buttonId = isWidget
      ? `${destPageId}-w-${widgetIndex}`
      : `${destPageId}-btn-${String(b.position ?? widgetIndex).padStart(2, '0')}`;
    if (isWidget) widgetIndex++;
    if (db.getButton(buttonId)) continue;
    const data = remapPageRefs(structuredClone(b.data ?? {}), remap);
    if (isWidget) {
      db.createButtonWidget({
        id: buttonId,
        page_id: destPageId,
        kind: b.kind ?? 'action_button',
        x: b.x ?? 0,
        y: b.y ?? 0,
        w: b.w ?? 1,
        h: b.h ?? 1,
        data,
      });
    } else {
      db.createButtonWidget({
        id: buttonId,
        page_id: destPageId,
        position: b.position,
        kind: b.kind ?? 'action_button',
        data,
      });
    }
    void profileId;
  }
}

/**
 * Crea perfiles de packs y/o páginas sueltas en `default`, idempotentemente.
 * Orden interno: primero perfiles de pack (con todas sus paginas registradas
 * en el mapa de remapeo), luego paginas sueltas excluyendo las de packs
 * seleccionados (guard en codigo aunque la UI ya excluya). Si algo falla a
 * mitad el error se propaga: lo ya creado queda marcado por packId/packSpecId
 * y un reintento completa lo que falta sin duplicar.
 */
export function applyOnboardingPacks(
  db: DatabaseService,
  input: { packIds?: string[]; pageSpecIds?: string[]; autosEnabled?: boolean; packAutomations?: PackAutomationEntry[] },
  locale?: SeedLocale,
  opts?: { isPluginUsable?: (pluginId: string) => boolean },
): ApplyPacksResult {
  const loc = locale ?? resolveSeedLocale(db);
  const packs = buildPacks(loc);
  const packById = new Map(packs.map((p) => [p.id, p]));
  const catalog = new Map<string, { packId: string; page: PackPageSpec }>();
  for (const pack of packs) {
    for (const page of pack.pages) catalog.set(page.specId, { packId: pack.id, page });
  }

  const requestedPacks = [...new Set(input.packIds ?? [])];
  for (const id of requestedPacks) {
    if (!packById.has(id)) throw new Error(`Unknown pack: ${id}`);
  }
  const requestedPages = [...new Set(input.pageSpecIds ?? [])];
  for (const specId of requestedPages) {
    if (!catalog.has(specId)) throw new Error(`Unknown page spec: ${specId}`);
  }
  const selectedPackSpecIds = new Set(
    requestedPacks.flatMap((id) => packById.get(id)!.pages.map((p) => p.specId)),
  );
  const looseSpecIds = requestedPages.filter((s) => !selectedPackSpecIds.has(s));

  const result: ApplyPacksResult = {
    createdProfileIds: [], createdPageIds: [], skippedPageSpecIds: [],
    automationsCreated: 0, automationsSkippedExisting: 0, automationsSkippedBlocked: 0,
    sequencesCreated: 0, sequencesSkippedExisting: 0, sequencesSkippedBlocked: 0,
  };
  const remap = new Map<string, string>();

  const registerRemap = (page: PackPageSpec, destId: string) => {
    remap.set(page.specId, destId);
    if (page.sourcePageId) remap.set(page.sourcePageId, destId);
  };

  const createOrCompletePage = (
    profileId: string,
    pack: PackSpec,
    page: PackPageSpec,
    destId: string,
    orderIdx: number,
  ) => {
    const existing = findPageBySpecId(db, profileId, page.specId);
    if (!existing) {
      db.createPage({
        id: destId,
        profile_id: profileId,
        name: page.name,
        order_idx: orderIdx,
        is_folder: 0,
        grid_cols: page.cols,
        grid_rows: page.rows,
        data: {
          layoutMode: page.layoutMode,
          description: page.description,
          packId: pack.id,
          packSpecId: page.specId,
        },
      } as any);
      result.createdPageIds.push(destId);
    } else {
      result.skippedPageSpecIds.push(page.specId);
    }
    ensurePackPageButtons(db, profileId, page, existing?.id ?? destId, remap);
  };

  for (const packId of requestedPacks) {
    const pack = packById.get(packId)!;
    let profile = findProfileByPackId(db, packId);
    if (!profile) {
      const profileId = uniqueProfileId(db, `pack-${packId}`);
      profile = db.createProfile({
        id: profileId,
        name: pack.name,
        data: {
          description: pack.description,
          gridCols: 5,
          gridRows: 3,
          packId,
        },
      }) as any;
      result.createdProfileIds.push(profileId);
    }
    const profileId = String((profile as any).id);
    // Primera pasada: ids destino de TODAS las páginas (remapeo completo
    // para navegaciones internas entre páginas del pack).
    const destIds = pack.pages.map((page) => {
      const existing = findPageBySpecId(db, profileId, page.specId);
      const key = sanitizeId(page.sourcePageId ? page.sourcePageId.split('/').pop() ?? page.specId : page.specId.split('/')[1] ?? page.specId);
      const destId = existing?.id ?? resolveDestPageId(db, `${profileId}-${key}`, page.specId);
      registerRemap(page, destId);
      return destId;
    });
    pack.pages.forEach((page, i) => createOrCompletePage(profileId, pack, page, destIds[i], i));
  }

  if (looseSpecIds.length) {
    const defaultProfile = db.getProfile(DEFAULT_PROFILE_ID);
    if (!defaultProfile) {
      throw new Error(`Default profile (${DEFAULT_PROFILE_ID}) not found for loose pages`);
    }
    const destProfileId = DEFAULT_PROFILE_ID;
    // Registro previo de destinos para remapeo entre páginas sueltas.
    const destBySpec = new Map<string, string>();
    for (const specId of looseSpecIds) {
      const { page } = catalog.get(specId)!;
      const existing = findPageBySpecId(db, destProfileId, specId);
      const key = sanitizeId(page.specId.split('/')[1] ?? page.specId);
      const destId = existing?.id ?? resolveDestPageId(db, `${destProfileId}-pack-${key}`, specId);
      destBySpec.set(specId, destId);
      registerRemap(page, destId);
    }
    const baseOrder = db.getPagesByProfile(destProfileId).length;
    looseSpecIds.forEach((specId, i) => {
      const { packId, page } = catalog.get(specId)!;
      createOrCompletePage(destProfileId, packById.get(packId)!, page, destBySpec.get(specId)!, baseOrder + i);
    });
  }

  // Fase C4: automatizaciones/secuencias de los packs aplicados (opción b:
  // el wizard materializa las plantillas; aquí se valida y persiste con
  // marcadores packId+templateId para idempotencia). Un fallo por entrada
  // cuenta como bloqueada y no tumba el resto del apply.
  if (input.autosEnabled !== false && Array.isArray(input.packAutomations) && input.packAutomations.length) {
    const isUsable = opts?.isPluginUsable ?? ((id: string) => {
      const row: any = db.getPlugin(id);
      return !!row && row.enabled !== 0 && row.enabled !== false;
    });
    const requested = new Set(requestedPacks);
    for (const entry of input.packAutomations.slice(0, 100)) {
      if (!entry || typeof entry.templateId !== 'string' || typeof entry.packId !== 'string') continue;
      if (!requested.has(entry.packId)) continue;
      const pack = packById.get(entry.packId);
      if (!pack?.autos?.includes(entry.templateId)) continue;
      const needs = packEntryNeeds(entry);
      const blocked = needs.some((id) => !isUsable(id));
      const sensitive = packEntryIsSensitive(entry.data ?? {});
      if (entry.kind === 'automation') {
        const exists = db.listFlowAutomations().some((a: any) => a.packId === entry.packId && a.templateId === entry.templateId);
        if (exists) { result.automationsSkippedExisting++; continue; }
        if (blocked) { result.automationsSkippedBlocked++; continue; }
        try {
          validateAutomationInput({ name: entry.name || entry.templateId, ...(entry.data ?? {}) });
        } catch { result.automationsSkippedBlocked++; continue; }
        const data: any = entry.data ?? {};
        db.saveFlowAutomation({
          id: randomUUID(),
          name: uniqueAutomationName(db, String(entry.name || entry.templateId).slice(0, 120)),
          enabled: sensitive ? false : true,
          trigger: data.trigger,
          ...(Array.isArray(data.also) && data.also.length ? { also: data.also } : {}),
          ...(data.only ? { only: data.only } : {}),
          ...(data.cooldown ? { cooldown: Number(data.cooldown) } : {}),
          ...(data.repeat ? { repeat: data.repeat } : {}),
          ...(sensitive ? { review: true, onApproval: true } : {}),
          packId: entry.packId,
          templateId: entry.templateId,
          scriptId: data.scriptId,
          nodes: Array.isArray(data.nodes) ? data.nodes : [],
          inputs: data.inputs ?? {},
        } as any);
        result.automationsCreated++;
      } else if (entry.kind === 'sequence') {
        const exists = db.listFlowScripts().some((s: any) => s.packId === entry.packId && s.templateId === entry.templateId);
        if (exists) { result.sequencesSkippedExisting++; continue; }
        if (blocked || !Array.isArray(entry.data?.nodes)) { result.sequencesSkippedBlocked++; continue; }
        db.saveFlowScript({
          id: randomUUID(),
          name: uniqueScriptName(db, String(entry.name || entry.templateId).slice(0, 120)),
          inputs: Array.isArray(entry.data.inputs) ? entry.data.inputs : [],
          timeout: typeof entry.data.timeout === 'number' ? entry.data.timeout : undefined,
          nodes: entry.data.nodes,
          packId: entry.packId,
          templateId: entry.templateId,
          ...(sensitive ? { review: true } : {}),
        } as any);
        result.sequencesCreated++;
      }
    }
  }

  return result;
}

export { WORK_PROFILE_ID, GAMING_PROFILE_ID, SEED_I18N_VERSION };
