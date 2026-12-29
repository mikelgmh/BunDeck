import { describe, it, expect, vi, beforeEach } from 'vitest'

function stubMatchMedia(light: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((q: string) => ({
      matches: String(q).includes('prefers-color-scheme: light') ? light : false,
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  })
}

async function loadUi(pathname: string, light: boolean) {
  vi.resetModules()
  localStorage.clear()
  window.history.pushState({}, '', pathname)
  stubMatchMedia(light)
  return await import('../composables/useBunDeckUi')
}

describe('ui appearance sync host → remote', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('el host es localhost', async () => {
    const ui = await loadUi('/', false)
    expect(ui.isHostClient()).toBe(true)
  })

  it('el túnel (/t/<token>/) no es host', async () => {
    const ui = await loadUi('/t/abc123/', false)
    expect(ui.isHostClient()).toBe(false)
  })

  it('remoto en claro sigue al host en oscuro con auto', async () => {
    const ui = await loadUi('/t/abc123/', true) // iPad con el sistema en claro
    expect(ui.bdPalette.value).toBe('auto')
    const ok = ui.applyRemoteAppearance({
      palette: 'auto',
      labelMode: 'a',
      keySize: 76,
      radius: 16,
      brightness: 80,
      animations: true,
      longPressMs: 500,
      systemLight: false, // el `auto` del host resolvió oscuro
      updatedAt: 1000,
      updatedBy: 'host'
    })
    expect(ok).toBe(true)
    // Aunque el sistema local sea claro, manda el del host.
    expect(ui.bdResolvedPalette.value).toBe('grafito')
  })

  it('ignora broadcasts obsoletos (no pisa cambios más recientes)', async () => {
    const ui = await loadUi('/', false)
    expect(ui.applyRemoteAppearance({ palette: 'papel', updatedAt: 2000 })).toBe(true)
    expect(ui.bdPalette.value).toBe('papel')
    expect(ui.applyRemoteAppearance({ palette: 'grafito', updatedAt: 1000 })).toBe(false)
    expect(ui.bdPalette.value).toBe('papel')
  })

  it('la paleta explícita manda sobre el sistema local', async () => {
    const ui = await loadUi('/', false)
    ui.applyRemoteAppearance({ palette: 'medianoche', updatedAt: 5 })
    expect(ui.bdResolvedPalette.value).toBe('medianoche')
  })
})

describe('re-sync de apariencia tras desconexión (sin recarga)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function stubSettingsGet(serverValue: unknown) {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(init?.method ?? 'GET').toUpperCase() === 'POST') {
        return { ok: true, json: async () => ({}) }
      }
      return { ok: true, json: async () => ({ key: 'ui.appearance', value: serverValue }) }
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('refresh aplica el snapshot del servidor cuando es más nuevo', async () => {
    const ui = await loadUi('/', false)
    expect(ui.applyRemoteAppearance({ palette: 'papel', updatedAt: 2000 })).toBe(true)
    stubSettingsGet(JSON.stringify({ palette: 'medianoche', updatedAt: 3000 }))
    await ui.refreshAppearanceFromServer()
    expect(ui.bdPalette.value).toBe('medianoche')
  })

  it('refresh ignora el snapshot obsoleto (no pisa cambios locales)', async () => {
    const ui = await loadUi('/', false)
    expect(ui.applyRemoteAppearance({ palette: 'papel', updatedAt: 5000 })).toBe(true)
    stubSettingsGet(JSON.stringify({ palette: 'grafito', updatedAt: 1000 }))
    await ui.refreshAppearanceFromServer()
    expect(ui.bdPalette.value).toBe('papel')
  })

  it('refresh descarta el push local encolado (el servidor manda)', async () => {
    vi.useFakeTimers()
    const ui = await loadUi('/', false)
    expect(ui.applyRemoteAppearance({ palette: 'papel', updatedAt: 2000 })).toBe(true)
    const fetchMock = stubSettingsGet(JSON.stringify({ palette: 'medianoche', updatedAt: 3000 }))
    // Cambio local que encola un push con la foto vieja (dispara a los 400 ms).
    ui.bdSetPalette('grafito')
    // Antes de que dispare, reconecta: el snapshot del host debe ganar y el
    // push obsoleto no debe emitirse (cero POST).
    await ui.refreshAppearanceFromServer()
    expect(ui.bdPalette.value).toBe('medianoche')
    await vi.advanceTimersByTimeAsync(800)
    const posts = fetchMock.mock.calls.filter((c) => String(c[1]?.method ?? '').toUpperCase() === 'POST')
    expect(posts).toHaveLength(0)
    vi.useRealTimers()
  })

  it('bdSetPanels no emite nada al servidor (layout local de cada pantalla)', async () => {
    vi.useFakeTimers()
    const ui = await loadUi('/', false)
    const fetchMock = stubSettingsGet(null)
    ui.bdSetPanels(false, true)
    await vi.advanceTimersByTimeAsync(800)
    expect(fetchMock).not.toHaveBeenCalled()
    // Sanidad: un cambio de tema real sí sigue emitiéndose.
    ui.bdSetPalette('papel')
    await vi.advanceTimersByTimeAsync(800)
    const posts = fetchMock.mock.calls.filter((c) => String(c[1]?.method ?? '').toUpperCase() === 'POST')
    expect(posts.length).toBeGreaterThan(0)
    vi.useRealTimers()
  })

  it('throttle: dos refresh seguidos → un solo GET (sin bucles)', async () => {
    const ui = await loadUi('/', false)
    const fetchMock = stubSettingsGet(JSON.stringify({ palette: 'medianoche', updatedAt: 3000 }))
    await ui.refreshAppearanceFromServer()
    await ui.refreshAppearanceFromServer()
    const gets = fetchMock.mock.calls.filter((c) => String(c[1]?.method ?? 'GET').toUpperCase() !== 'POST')
    expect(gets).toHaveLength(1)
    expect(ui.bdPalette.value).toBe('medianoche')
  })
})

describe('color mode + custom palette sync (3.1/3.2)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('por defecto: modo auto y variante nativa (sin tokens inline, como hasta hoy)', async () => {
    const ui = await loadUi('/', false)
    expect(ui.bdColorMode.value).toBe('auto')
    expect(ui.bdResolvedVariant.value).toBe('dark')
    expect(ui.bdVariantTokenStyle.value).toEqual({})
  })

  it('modo oscuro/claro explícito cambia la variante y deriva tokens', async () => {
    const ui = await loadUi('/', true) // sistema claro ⇒ auto resolvería papel
    expect(ui.bdResolvedPalette.value).toBe('papel')
    ui.bdSetColorMode('dark')
    expect(ui.bdResolvedVariant.value).toBe('dark')
    // papel es claro nativo: la variante oscura viene derivada por tokens inline.
    expect(ui.bdVariantTokenStyle.value['--bd-bg']).toBeTruthy()
    expect(ui.bdVariantTokenStyle.value.colorScheme).toBe('dark')
    ui.bdSetColorMode('auto')
    expect(ui.bdResolvedVariant.value).toBe('light')
    expect(ui.bdVariantTokenStyle.value).toEqual({})
  })

  it('horas y custom llegan por el snapshot remoto y persisten en localStorage', async () => {
    const ui = await loadUi('/', false)
    const custom = { accent: '#3366ff', bg: '#101014', tile: '#1c1c22', text: '#eeeeee', radius: 12, variant: 'dark' }
    const ok = ui.applyRemoteAppearance({
      palette: 'custom',
      colorMode: 'hours',
      colorFrom: '20:00',
      colorTo: '08:00',
      customPalette: custom,
      updatedAt: 9000,
    })
    expect(ok).toBe(true)
    expect(ui.bdColorMode.value).toBe('hours')
    expect(ui.bdColorFrom.value).toBe('20:00')
    expect(ui.bdColorTo.value).toBe('08:00')
    expect(ui.bdCustomPalette.value).toEqual(custom)
    expect(ui.bdPalette.value).toBe('custom')
    const stored = JSON.parse(localStorage.getItem('bundeck:ui') ?? '{}')
    expect(stored.colorMode).toBe('hours')
    expect(stored.customPalette).toEqual(custom)
  })

  it('bdSetCustomPalette guarda corregida, selecciona custom y persiste', async () => {
    const ui = await loadUi('/', false)
    ui.bdSetCustomPalette({ accent: '#777777', bg: '#101014', tile: '#1c1c22', text: '#555555', radius: 20 })
    expect(ui.bdPalette.value).toBe('custom')
    expect(ui.bdCustomPalette.value?.variant).toBe('dark')
    expect(ui.bdCustomPalette.value?.radius).toBe(20)
    // Texto ilegible de entrada quedó corregido a ≥7 contra fondo.
    const stored = JSON.parse(localStorage.getItem('bundeck:ui') ?? '{}')
    expect(stored.palette).toBe('custom')
    expect(stored.customPalette.text).not.toBe('#555555')
  })
})

describe('nav prefs sync + override local (B2)', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('la nav global llega por applyRemote y persiste en bundeck:ui', async () => {
    const ui = await loadUi('/', false)
    expect(ui.bdResolvedNav.value).toMatchObject({ bar: 'show', side: 'left', size: 60 })
    const ok = ui.applyRemoteAppearance({
      nav: { bar: 'button', side: 'right', size: 76 },
      updatedAt: 7000,
    })
    expect(ok).toBe(true)
    expect(ui.bdNavPrefs.value).toEqual({ bar: 'button', side: 'right', size: 76 })
    expect(ui.bdResolvedNav.value).toMatchObject({ bar: 'button', side: 'right', size: 76 })
    const stored = JSON.parse(localStorage.getItem('bundeck:ui') ?? '{}')
    expect(stored.nav).toEqual({ bar: 'button', side: 'right', size: 76 })
  })

  it('bdSetNavPrefs persiste global; el override local NO entra en el snapshot', async () => {
    const ui = await loadUi('/', false)
    ui.bdSetNavPrefs({ bar: 'swipe', dots: false })
    ui.bdSetNavLocal({ side: 'bottom', size: 48 })
    // Resolución: el local gana en sus campos, el global en el resto.
    expect(ui.bdResolvedNav.value).toMatchObject({ bar: 'swipe', dots: false, side: 'bottom', size: 48 })
    const stored = JSON.parse(localStorage.getItem('bundeck:ui') ?? '{}')
    expect(stored.nav).toEqual({ bar: 'swipe', dots: false })
    const localRaw = JSON.parse(localStorage.getItem(ui.NAV_LOCAL_KEY) ?? '{}')
    expect(localRaw).toEqual({ side: 'bottom', size: 48 })
    expect(ui.NAV_LOCAL_KEY).toMatch(/^bundeck:nav-local:/)
  })

  it('valores corruptos en storage caen a defaults sin romper el arranque', async () => {
    vi.resetModules()
    localStorage.clear()
    window.history.pushState({}, '', '/')
    stubMatchMedia(false)
    localStorage.setItem('bundeck:ui', JSON.stringify({
      palette: 'grafito',
      nav: { bar: 'inventada', size: 'enorme', dots: 'sí' },
      updatedAt: 10,
    }))
    const ui = await import('../composables/useBunDeckUi')
    expect(ui.bdNavPrefs.value).toEqual({})
    expect(ui.bdResolvedNav.value).toMatchObject({ bar: 'show', side: 'left', size: 60 })
  })
})
