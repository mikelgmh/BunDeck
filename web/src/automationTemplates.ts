/**
 * Catálogo de plantillas de automatización/secuencia del Studio (Fase C1).
 *
 * DATOS puros (sin imports de runtime): cada `make()` devuelve la forma
 * canónica de la Fase A — automatización `{trigger, nodes, only?, cooldown?,
 * repeat?}` o secuencia `{nodes}` — con acciones de NUESTROS manifiestos.
 * El nombre visible NO va en make(): viene de i18n (`bd.tpl_<id>`) y lo
 * pone quien instala (galería o packs). Los textos dentro de las acciones
 * son literales editables tras instalar (el seed del daemon usa el mismo
 * criterio: fuente ES + diccionario).
 *
 * Categorías (mapeo desde las 9 de DashHub a las 6 que encajan aquí):
 * system→sistema, work→trabajo, streaming→streaming, gaming→gaming,
 * media→media, wellbeing→bienestar. macros/developer/home no tienen
 * plantillas en C1 (sin triggers de atajo en Fase A; lo demás se cubre con
 * sistema/trabajo).
 *
 * `needs` son pluginIds: la galería bloquea cuando no están utilizables
 * (make() es estático a propósito: no hay materialización condicional).
 */

export type TemplateCategory = 'sistema' | 'trabajo' | 'streaming' | 'gaming' | 'media' | 'bienestar'

export const TEMPLATE_CATEGORIES: Array<{ id: TemplateCategory; icon: string }> = [
  { id: 'sistema', icon: 'Cpu' },
  { id: 'trabajo', icon: 'Briefcase' },
  { id: 'streaming', icon: 'Radio' },
  { id: 'gaming', icon: 'Gamepad2' },
  { id: 'media', icon: 'Clapperboard' },
  { id: 'bienestar', icon: 'Leaf' },
]

export type AutomationTemplateKind = 'automation' | 'sequence'

export interface AutomationTemplate {
  id: string
  cat: TemplateCategory
  kind: AutomationTemplateKind
  /** Nombre lucide (la galería lo resuelve como en OnboardingPacksStep). */
  icon: string
  needs?: string[]
  make: () => Record<string, any>
}

const notify = (title: string, message: string) => ({
  kind: 'action',
  type: 'notify.show',
  parameters: { title, message },
})
const act = (type: string, parameters: Record<string, any> = {}) => ({ kind: 'action', type, parameters })
const WEEKDAYS = [1, 2, 3, 4, 5]

const automation = (
  id: string,
  cat: TemplateCategory,
  icon: string,
  make: () => Record<string, any>,
  needs?: string[],
): AutomationTemplate => ({ id, cat, kind: 'automation', icon, needs, make })

const sequence = (
  id: string,
  cat: TemplateCategory,
  icon: string,
  nodes: () => any[],
  needs?: string[],
): AutomationTemplate => ({ id, cat, kind: 'sequence', icon, needs, make: () => ({ nodes: nodes() }) })

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  automation('night-close', 'sistema', 'Moon', () => ({
    trigger: { kind: 'time', at: '23:30', days: WEEKDAYS },
    nodes: [notify('Buenas noches', 'Es hora de cerrar el día.')],
  })),
  automation('water-reminder', 'bienestar', 'Droplets', () => ({
    trigger: { kind: 'interval', everyMin: 60 },
    nodes: [
      act('flow.counter', { name: 'agua', op: 'inc', step: 1 }),
      notify('Agua', 'Toca beber agua.'),
    ],
  })),
  sequence('pomodoro-start', 'bienestar', 'Timer', () => [
    act('timer.start', { mode: 'work' }),
    notify('Pomodoro', '25 minutos de foco en marcha.'),
  ], ['timer']),
  sequence('meeting-mode', 'trabajo', 'Users', () => [
    act('multimedia.multimedia', { action: 'pause' }),
    act('audio-mixer.mic-mute', { muted: true }),
    notify('Modo reunión', 'Música en pausa y micro silenciado.'),
  ], ['multimedia', 'audio-mixer']),
  sequence('gaming-mode', 'gaming', 'Gamepad2', () => [
    act('wled.power', { action: 'on' }),
    notify('Modo juego', 'A jugar.'),
  ], ['wled']),
  automation('day-end', 'trabajo', 'Briefcase', () => ({
    trigger: { kind: 'time', at: '18:00', days: WEEKDAYS },
    nodes: [notify('Fin del día', 'Jornada terminada. Revisa tus pendientes.')],
  })),
  sequence('webhook-build', 'sistema', 'Webhook', () => [
    notify('Build: {{webhook.body.sub}}', '{{webhook.body.value}}'),
  ]),
  automation('site-health', 'sistema', 'HeartPulse', () => ({
    trigger: { kind: 'when', cond: 'uptime_ejemplo_up == false', holdSec: 60 },
    cooldown: 600,
    nodes: [notify('Un sitio está caído', 'El monitor de ejemplo de Uptime ha caído: revisa sus ajustes y cambia el slug en la condición.')],
  }), ['uptime']),
  sequence('presentation', 'trabajo', 'Presentation', () => [
    act('multimedia.multimedia', { action: 'pause' }),
    notify('Presentación', 'Modo presentación activado.'),
  ], ['multimedia']),
  automation('morning-start', 'sistema', 'Sunrise', () => ({
    trigger: { kind: 'start' },
    nodes: [notify('BunDeck listo', 'Todo en marcha al arrancar.')],
  })),
  sequence('mic-ready', 'streaming', 'Mic', () => [
    act('audio-mixer.mic-mute', { muted: false }),
    notify('Micro listo', 'El micrófono está activo.'),
  ], ['audio-mixer']),
  automation('backup-night', 'sistema', 'Database', () => ({
    trigger: { kind: 'time', at: '02:00', days: [] },
    nodes: [
      act('shell.shell', { command: '' }),
      notify('Backup', 'Comando de backup ejecutado.'),
    ],
  }), ['shell']),
  automation('day-end-lock', 'sistema', 'Lock', () => ({
    trigger: { kind: 'time', at: '18:00', days: WEEKDAYS },
    nodes: [
      notify('Fin del día', 'Bloqueando la sesión.'),
      act('system-power.power', { action: 'lock' }),
    ],
  }), ['system-power']),
  sequence('cinema-night', 'media', 'Clapperboard', () => [
    act('wled.power', { action: 'off' }),
    act('multimedia.multimedia', { action: 'volumeup' }),
    notify('Cine', 'Luces tenues y volumen listo.'),
  ], ['wled', 'multimedia']),
]

export const templateById = (id: string): AutomationTemplate | undefined =>
  AUTOMATION_TEMPLATES.find((t) => t.id === id)
