import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import MediaTransportControl from '../components/bundeck/widgets/MediaTransportControl.vue'
import VoicePanelControl from '../components/bundeck/widgets/VoicePanelControl.vue'
import WorkflowControl from '../components/bundeck/widgets/WorkflowControl.vue'
import SoundboardControl from '../components/bundeck/widgets/SoundboardControl.vue'
import AudioMixerControl from '../components/bundeck/widgets/AudioMixerControl.vue'
import SpotifyPlayerControl from '../components/bundeck/widgets/SpotifyPlayerControl.vue'
import PomodoroControl from '../components/bundeck/widgets/PomodoroControl.vue'
import StreamStudioControl from '../components/bundeck/widgets/StreamStudioControl.vue'
import SmartHomeControl from '../components/bundeck/widgets/SmartHomeControl.vue'
import CalendarAgenda from '../components/bundeck/widgets/CalendarAgenda.vue'
import CreativeToolsControl from '../components/bundeck/widgets/CreativeToolsControl.vue'
import StatusCards from '../components/bundeck/widgets/StatusCards.vue'
import { executeWidgetAction } from '../composables/useWidgetAction'
import { useI18nStore } from '../composables/useI18n'

vi.mock('../composables/useWidgetAction', () => ({ executeWidgetAction: vi.fn() }))

const execute = vi.mocked(executeWidgetAction)

// Sin container queries en jsdom todo el DOM existe: las clases y
// data-cy marcan el progressive disclosure que el CSS aplica por tamaño.
// Estos tests fijan el contrato "a 1×1 nada se ve a medias": cada widget
// conserva sus iconos/acciones esenciales en el DOM y el cromo que el CSS
// oculta en ultra-compacto existe con la clase que la banda esconde
// (si el template quitara la clase, la regla CSS quedaría huérfana).

function styleOf(relativePath: string): string {
  const src = readFileSync(resolve(process.cwd(), relativePath), 'utf8')
  const m = src.match(/<style[^>]*>([\s\S]*)<\/style>/)
  return m ? m[1] : ''
}

/** Extrae los bloques completos de una `@container` (puede repetirse la
 *  misma query en el fichero: se concatenan, por conteo de llaves). */
function containerBlock(style: string, query: string): string {
  const blocks: string[] = []
  let from = 0
  while (true) {
    const start = style.indexOf(query, from)
    if (start < 0) break
    const open = style.indexOf('{', start)
    if (open < 0) break
    let depth = 0
    let end = -1
    for (let i = open; i < style.length; i++) {
      if (style[i] === '{') depth++
      else if (style[i] === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end < 0) break
    blocks.push(style.slice(open + 1, end))
    from = end + 1
  }
  return blocks.join('\n')
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** El selector aparece en el bloque con `display: none` (solo o agrupado). */
function hides(block: string, selector: string): boolean {
  return new RegExp(`${esc(selector)}[^{}]*\\{[^}]*display\\s*:\\s*none`).test(block)
}

const W = 'src/components/bundeck/widgets'

describe('Modo libre 1×1: contrato ultra-compacto (nada a medias)', () => {
  beforeEach(() => {
    execute.mockReset()
    execute.mockResolvedValue({})
    useI18nStore().setLocale('en')
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] }) as any))
  })

  it('multimedia: heading + 2 esenciales existen; la banda ultra esconde la cabecera', () => {
    const style = styleOf(`${W}/MediaTransportControl.vue`)
    const ultra = containerBlock(style, '@container media-transport (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.transport-heading')).toBe(true)

    const wrapper = mount(MediaTransportControl, {
      props: { action: { type: 'multimedia.multimedia', parameters: {} }, apiBase: '' },
    })
    expect(wrapper.find('.transport-heading').exists()).toBe(true)
    expect(wrapper.get('[aria-label="Play or pause"]').exists()).toBe(true)
    expect(wrapper.get('[aria-label="Next track"]').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('reuniones: carrusel XS + parrilla M existen; el ultra esconde cromo y la tira ancha el chip', () => {
    const style = styleOf(`${W}/VoicePanelControl.vue`)
    const ultra = containerBlock(style, '@container voice-panel (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.voice-head')).toBe(true)
    expect(hides(ultra, '.context-chip')).toBe(true)
    expect(hides(ultra, '.voice-pager')).toBe(true)
    expect(hides(ultra, '.discord-controls .ptt-control')).toBe(true)
    const wideLow = containerBlock(
      style,
      '@container voice-panel (min-width: 200px) and (max-height: 150px) and (min-aspect-ratio: 13/10)',
    )
    expect(wideLow.length).toBeGreaterThan(0)
    // A 3×1 (una sola fila de 40px) el chip y el PTT a toda fila recortarían
    // la botonera a medias: chip fuera y PTT como tercer icono.
    expect(hides(wideLow, '.context-chip')).toBe(true)

    const wrapper = mount(VoicePanelControl, {
      props: { action: { type: 'meetings.control', parameters: { app: 'meet', command: 'mute' } }, apiBase: '' },
    })
    expect(wrapper.find('[data-cy="voice-xs-pages"]').exists()).toBe(true)
    expect(wrapper.find('.m-grid').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('volver al deck (page): nombre con marquee + acción existen; tira ancha en una fila', () => {
    const style = styleOf(`${W}/WorkflowControl.vue`)
    const wideLow = containerBlock(style, '@container workflow (min-width: 200px) and (max-height: 150px)')
    expect(wideLow.length).toBeGreaterThan(0)
    expect(hides(wideLow, '.workflow-head')).toBe(true)
    expect(hides(wideLow, '.osc-address')).toBe(true)
    const ultra = containerBlock(style, '@container workflow (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.osc-address')).toBe(true)

    const wrapper = mount(WorkflowControl, {
      props: { action: { type: 'page.page', parameters: { pageId: 'p1' } }, apiBase: '' },
    })
    expect(wrapper.find('.page-name-xs').exists()).toBe(true)
    expect(wrapper.find('.hero-action').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('soundboard: héroe XS existe; ultra esconde cabecera y tira ancha el cromo', async () => {
    execute.mockResolvedValue({ result: { sounds: [{ name: 'Alarma.mp3' }] } })
    const style = styleOf(`${W}/SoundboardControl.vue`)
    const ultra = containerBlock(style, '@container soundboard (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.sound-head')).toBe(true)
    const wideLow = containerBlock(style, '@container soundboard (min-width: 200px) and (max-height: 150px)')
    expect(wideLow.length).toBeGreaterThan(0)
    expect(hides(wideLow, '.m-volume')).toBe(true)
    expect(hides(wideLow, '.sound-select-label')).toBe(true)

    const wrapper = mount(SoundboardControl, {
      props: { action: { type: 'soundboard.play', parameters: { file: 'Alarma.mp3' } }, apiBase: '' },
    })
    await flushPromises()
    expect(wrapper.find('[data-cy="soundboard-xs-hero"]').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-marquee"]').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('audio: iconos mute/unmute + héroe de salida existen; cabecera fuera en tiras', async () => {
    const style = styleOf(`${W}/AudioMixerControl.vue`)
    const wideLow = containerBlock(style, '@container audio-mixer (min-width: 200px) and (max-height: 150px)')
    expect(wideLow.length).toBeGreaterThan(0)
    expect(hides(wideLow, '.control-heading')).toBe(true)
    const ultra = containerBlock(style, '@container audio-mixer (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.control-heading')).toBe(true)

    const mic = mount(AudioMixerControl, {
      props: { action: { type: 'audio-mixer.mic-mute', parameters: {} }, apiBase: '' },
    })
    expect(mic.find('.mic-actions').exists()).toBe(true)
    expect(mic.find('.control-heading').exists()).toBe(true)
    mic.unmount()

    execute.mockResolvedValue({ result: { devices: [{ id: '2', name: 'Studio speakers' }] } })
    const out = mount(AudioMixerControl, {
      props: { action: { type: 'audio-mixer.output-switch', parameters: {} }, apiBase: '' },
    })
    await flushPromises()
    expect(out.find('[data-cy="audio-xs-hero"]').exists()).toBe(true)
    out.unmount()
    vi.unstubAllGlobals()
  })

  it('spotify: arte + controles existen; el ultra esconde arte/firma/artista', () => {
    const style = styleOf(`${W}/SpotifyPlayerControl.vue`)
    const ultra = containerBlock(style, '@container spotify (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.spotify-art')).toBe(true)
    expect(hides(ultra, '.track-artist')).toBe(true)

    const wrapper = mount(SpotifyPlayerControl, {
      props: { action: { type: 'spotify.play', parameters: {} }, apiBase: '' },
    })
    expect(wrapper.find('[data-cy="spotify-player"]').exists()).toBe(true)
    expect(wrapper.find('.spotify-art').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-marquee"]').exists()).toBe(true)
    expect(wrapper.find('.spotify-controls').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('pomodoro: controles existen; tira baja esconde cabecera y ultra etiquetas', () => {
    const style = styleOf(`${W}/PomodoroControl.vue`)
    const low = containerBlock(style, '@container pomodoro (max-height: 150px)')
    expect(low.length).toBeGreaterThan(0)
    expect(hides(low, '.pomodoro > header')).toBe(true)
    const ultra = containerBlock(style, '@container pomodoro (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.dial-status')).toBe(true)
    expect(hides(ultra, '.note')).toBe(true)

    const wrapper = mount(PomodoroControl, {
      props: { action: { type: 'timer.status', parameters: {} }, apiBase: '' },
    })
    expect(wrapper.find('.controls').exists()).toBe(true)
    expect(wrapper.find('header').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('stream: carrusel XS existe; tira baja esconde cabecera (poll silencioso cubre)', () => {
    const style = styleOf(`${W}/StreamStudioControl.vue`)
    const low = containerBlock(style, '@container stream-studio (max-height: 150px)')
    expect(low.length).toBeGreaterThan(0)
    expect(hides(low, '.ss-head')).toBe(true)

    const wrapper = mount(StreamStudioControl, {
      props: { action: { type: 'obs.status', parameters: {} }, apiBase: '' },
    })
    expect(wrapper.find('[data-cy="bd-obs-carousel"]').exists()).toBe(true)
    expect(wrapper.find('.ss-head').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('hogar: botonera existe; tira baja esconde cabecera y ultra la etiqueta de lectura', () => {
    const style = styleOf(`${W}/SmartHomeControl.vue`)
    const low = containerBlock(style, '@container smart-home (max-height: 150px)')
    expect(low.length).toBeGreaterThan(0)
    expect(hides(low, '.control-heading')).toBe(true)
    const ultra = containerBlock(style, '@container smart-home (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(hides(ultra, '.reading span')).toBe(true)

    const wrapper = mount(SmartHomeControl, {
      props: { action: { type: 'homeassistant.entity', parameters: { entityId: 'light.salon' } }, apiBase: '' },
    })
    expect(wrapper.find('.button-row').exists()).toBe(true)
    expect(wrapper.find('.control-heading').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('calendario: cabecera existe pero la tira baja la esconde (marquee + cuenta atrás mandan)', async () => {
    execute.mockResolvedValue({
      found: true,
      event: { summary: 'Daily standup', start: new Date(Date.now() + 3_600_000).toISOString() },
    })
    const style = styleOf(`${W}/CalendarAgenda.vue`)
    const low = containerBlock(style, '@container calendar-agenda (max-height: 150px)')
    expect(low.length).toBeGreaterThan(0)
    expect(hides(low, '.head')).toBe(true)

    const wrapper = mount(CalendarAgenda, {
      props: { action: { type: 'calendar.next-event', parameters: { icsPath: 'x' } }, apiBase: '' },
    })
    await flushPromises()
    expect(wrapper.find('.head').exists()).toBe(true)
    expect(wrapper.find('.event-title').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-marquee"]').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('creativas: 4 esenciales existen; tira baja esconde cabecera y ultra deja 2', () => {
    const style = styleOf(`${W}/CreativeToolsControl.vue`)
    const low = containerBlock(style, '@container creative-tools (max-height: 150px)')
    expect(low.length).toBeGreaterThan(0)
    expect(hides(low, '.creative-head')).toBe(true)
    const ultra = containerBlock(style, '@container creative-tools (max-width: 199px) and (max-height: 150px)')
    expect(ultra.length).toBeGreaterThan(0)
    expect(ultra).toContain('nth-child(n + 3)')
    expect(hides(ultra, '.creative-error')).toBe(true)

    const wrapper = mount(CreativeToolsControl, {
      props: { action: { type: 'premiere.transport', parameters: {} }, apiBase: '' },
    })
    expect(wrapper.findAll('.xs-essentials > .tool-btn').length).toBe(4)
    expect(wrapper.find('.creative-head').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('status: línea compacta existe; tira ancha baja reutiliza el compacto XS', async () => {
    execute.mockResolvedValue({ result: { count: 3 } })
    const style = styleOf(`${W}/StatusCards.vue`)
    const wideLow = containerBlock(style, '@container status-cards (min-width: 200px) and (max-height: 129px)')
    expect(wideLow.length).toBeGreaterThan(0)
    expect(hides(wideLow, '.hide-xs')).toBe(true)
    const xs = containerBlock(style, '@container status-cards (max-width: 199px)')
    expect(xs.length).toBeGreaterThan(0)
    // El icono decorativo duplicaba al del botón y a 1×1 lo empujaba fuera.
    expect(hides(xs, '.xs-action > svg')).toBe(true)

    const wrapper = mount(StatusCards, {
      props: { action: { type: 'email.unread', parameters: {} }, apiBase: '' },
    })
    await flushPromises()
    expect(wrapper.find('.xs-line').exists()).toBe(true)
    expect(wrapper.find('[data-cy="bd-marquee"]').exists()).toBe(true)
    expect(wrapper.find('.sc-head').exists()).toBe(true)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('bundeck.css: el widget libre nunca muestra mitades (overflow + ellipsis)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/bundeck.css'), 'utf8')
    expect(css).toMatch(/\.bundeck\s+\.bd-widget\s*\{[^}]*overflow:\s*hidden/s)
    expect(css).toMatch(/\.bundeck\s+\.bd-widget-timer-btns\s*\{[^}]*flex-wrap:\s*wrap/s)
  })
})
