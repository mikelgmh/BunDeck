import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import SystemUpdateDialog from '../components/bundeck/SystemUpdateDialog.vue'
import {
  useUpdateState,
  setUpdatePending,
  setUpdateAvailable,
  setApplyTarget,
  clearDownloadRequested
} from '../composables/useUpdateState'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (params && typeof params.msg !== 'undefined') return `${key}:${params.msg}`
      return key
    },
    currentLocale: { value: 'es' },
    setLocale: () => {},
    loadSavedLocale: () => {}
  })
}))

const API = 'http://localhost:3001/api/v1'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const okJson = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  }) as Response

type DownloadState = {
  stage?: string | null
  downloaded?: number | null
  total?: number | null
  done?: boolean
  error?: string | null
} | null

const statusBody = (download: DownloadState, pending: string | null = null) => ({
  managed: true,
  current: '1.0.0',
  active: '1.0.0',
  pending,
  stagedComplete: pending != null,
  download,
  logTail: []
})

const checkBody = { current: '1.0.0', latest: '2.0.0', hasUpdate: true }

/**
 * Mounts the dialog with URL-routed fetch. `getStatus` lets you change
 * what /update/status returns between the click and the later refresh;
 * `downloadImpl` controls the POST /update/download promise.
 */
async function mountDialog(opts: {
  getStatus: () => unknown
  downloadImpl: () => Promise<Response>
}) {
  const downloadCalls: string[] = []
  const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
    const u = String(url)
    if (u.endsWith('/update/download')) {
      downloadCalls.push(u)
      return opts.downloadImpl()
    }
    if (u.endsWith('/update/status')) return okJson(opts.getStatus())
    if (u.endsWith('/update/check')) return okJson(checkBody)
    return okJson({})
  })
  vi.stubGlobal('fetch', fetchMock)
  const wrapper = mount(SystemUpdateDialog, { props: { apiBase: API } })
  await (wrapper.vm as unknown as { show: () => Promise<void> }).show()
  await flushPromises()
  return { wrapper, downloadCalls }
}

const downloadBtn = (wrapper: VueWrapper) =>
  wrapper.find('[data-cy="bd-sysupdate-download"]') as unknown as VueWrapper<HTMLButtonElement>

const isDisabled = (wrapper: VueWrapper) =>
  (downloadBtn(wrapper).element as HTMLButtonElement).disabled

describe('SystemUpdateDialog (descarga)', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setUpdatePending(null)
    setUpdateAvailable(null)
    setApplyTarget(null)
    clearDownloadRequested()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('deshabilita el botón en el mismo tick del clic, antes de resolver el POST y antes del toast', async () => {
    const post = deferred<Response>()
    const { wrapper } = await mountDialog({
      getStatus: () => statusBody(null),
      downloadImpl: () => post.promise
    })
    try {
      const btn = downloadBtn(wrapper)
      expect(btn.exists()).toBe(true)
      expect(isDisabled(wrapper)).toBe(false)

      await btn.trigger('click')
      // The POST is still in flight: no toast out yet, launcher not back.
      expect(isDisabled(wrapper)).toBe(true)
      expect(wrapper.emitted('notify')).toBeUndefined()

      post.resolve(okJson({ success: true, queued: 'download' }))
      await flushPromises()
      // After the POST (toast emitted) but with no real progress yet (download: null),
      // the button must stay disabled via the latch, not re-enable.
      expect(wrapper.emitted('notify')?.[0]).toEqual(['bd.sysUpdateDownloadStarted'])
      expect(isDisabled(wrapper)).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('un segundo clic con la descarga en curso no vuelve a POSTear', async () => {
    const post = deferred<Response>()
    const { wrapper, downloadCalls } = await mountDialog({
      getStatus: () => statusBody(null),
      downloadImpl: () => post.promise
    })
    try {
      await downloadBtn(wrapper).trigger('click')
      await downloadBtn(wrapper).trigger('click')
      expect(downloadCalls).toHaveLength(1)

      post.resolve(okJson({ success: true, queued: 'download' }))
      await flushPromises()
      expect(downloadCalls).toHaveLength(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('con el terminal de la descarga anterior en status (done:true rancio) el botón no se re-habilita al salir el toast', async () => {
    const staleDone: DownloadState = {
      stage: 'Lista la versión 1.0.0',
      downloaded: null,
      total: null,
      done: true,
      error: null
    }
    const post = deferred<Response>()
    const { wrapper } = await mountDialog({
      getStatus: () => statusBody(staleDone),
      downloadImpl: () => post.promise
    })
    try {
      await downloadBtn(wrapper).trigger('click')
      expect(isDisabled(wrapper)).toBe(true)

      post.resolve(okJson({ success: true, queued: 'download' }))
      await flushPromises()
      // The immediate refresh sees the previous done:true (the launcher has not yet
      // picked up the request): that must not release the latch nor re-enable the
      // button while the toast is visible.
      expect(wrapper.emitted('notify')?.[0]).toEqual(['bd.sysUpdateDownloadStarted'])
      expect(isDisabled(wrapper)).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('si el POST de descarga falla, rehabilita el botón para reintentar', async () => {
    const post = deferred<Response>()
    const { wrapper } = await mountDialog({
      getStatus: () => statusBody(null),
      downloadImpl: () => post.promise
    })
    try {
      await downloadBtn(wrapper).trigger('click')
      expect(isDisabled(wrapper)).toBe(true)

      post.reject(new Error('network down'))
      await flushPromises()
      expect(isDisabled(wrapper)).toBe(false)
      expect(wrapper.find('[role="alert"]').text()).toContain('network down')
    } finally {
      wrapper.unmount()
    }
  })

  it('F1: si el poll adopta progreso real durante el POST y luego el POST rechaza, el progreso se conserva y el botón sigue deshabilitado', async () => {
    vi.useFakeTimers()
    const realProgress: DownloadState = {
      stage: 'Descargando bundle.zip...',
      downloaded: 420,
      total: 1000,
      done: false,
      error: null
    }
    let currentStatus = statusBody(null)
    const post = deferred<Response>()
    const { wrapper, downloadCalls } = await mountDialog({
      getStatus: () => currentStatus,
      downloadImpl: () => post.promise
    })
    try {
      await downloadBtn(wrapper).trigger('click')
      expect(downloadCalls).toHaveLength(1)
      expect(isDisabled(wrapper)).toBe(true)

      // The launcher picks up the request right away and writes real progress;
      // the show() poll (2 s) adopts it while the POST is still in flight.
      currentStatus = statusBody(realProgress)
      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
      expect(useUpdateState().downloadPct.value).toBe(42)
      expect(isDisabled(wrapper)).toBe(true)

      // The POST response is lost (ambiguous rejection): the catch must not
      // erase the real progress adopted by the poll. It stays in the
      // modal state: button disabled with the downloading label
      // (with totals), not the download one. (The shared badge
      // is cleaned by the catch's clearDownloadRequested(); the next poll
      // restores it from the real progress.)
      post.reject(new Error('network down'))
      await flushPromises()
      expect(isDisabled(wrapper)).toBe(true)
      expect(downloadBtn(wrapper).exists()).toBe(true)
      expect(downloadBtn(wrapper).text()).toContain('bd.sysUpdateDownloading')
    } finally {
      wrapper.unmount()
    }
  })

  it('camino de éxito: stale → progreso real → done distinto con pending muestra Apply y oculta Download', async () => {
    vi.useFakeTimers()
    const staleDone: DownloadState = {
      stage: 'Lista la versión 1.0.0',
      downloaded: null,
      total: null,
      done: true,
      error: null
    }
    let currentStatus = statusBody(staleDone)
    const post = deferred<Response>()
    const { wrapper } = await mountDialog({
      getStatus: () => currentStatus,
      downloadImpl: () => post.promise
    })
    try {
      await downloadBtn(wrapper).trigger('click')
      expect(isDisabled(wrapper)).toBe(true)

      // The launcher starts: the POST refresh adopts real progress.
      currentStatus = statusBody({
        stage: 'Descargando bundle.zip...',
        downloaded: 420,
        total: 1000,
        done: false,
        error: null
      })
      post.resolve(okJson({ success: true, queued: 'download' }))
      await flushPromises()
      expect(wrapper.emitted('notify')?.[0]).toEqual(['bd.sysUpdateDownloadStarted'])
      expect(downloadBtn(wrapper).exists()).toBe(true)
      expect(isDisabled(wrapper)).toBe(true)
      expect(wrapper.find('[data-cy="bd-sysupdate-apply"]').exists()).toBe(false)

      // It finishes and stays staged (pending): a terminal state distinct from the stale one, with
      // pending. The next poll adopts it: Apply appears, Download does not.
      currentStatus = statusBody(
        { stage: 'Lista la versión 2.0.0', downloaded: null, total: null, done: true, error: null },
        '2.0.0'
      )
      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
      expect(wrapper.find('[data-cy="bd-sysupdate-apply"]').exists()).toBe(true)
      expect(downloadBtn(wrapper).exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('camino de éxito con error: stale → progreso real → error distinto muestra applyError y rehabilita el botón', async () => {
    vi.useFakeTimers()
    const staleDone: DownloadState = {
      stage: 'Lista la versión 1.0.0',
      downloaded: null,
      total: null,
      done: true,
      error: null
    }
    let currentStatus = statusBody(staleDone)
    const post = deferred<Response>()
    const { wrapper } = await mountDialog({
      getStatus: () => currentStatus,
      downloadImpl: () => post.promise
    })
    try {
      await downloadBtn(wrapper).trigger('click')
      expect(isDisabled(wrapper)).toBe(true)

      currentStatus = statusBody({
        stage: 'Descargando bundle.zip...',
        downloaded: 420,
        total: 1000,
        done: false,
        error: null
      })
      post.resolve(okJson({ success: true, queued: 'download' }))
      await flushPromises()
      expect(isDisabled(wrapper)).toBe(true)

      // The download fails in the launcher with an error distinct from the stale one:
      // the poll adopts it, applyError shows and it can be retried.
      currentStatus = statusBody({
        stage: 'Fallo de actualizacion: boom distinta',
        downloaded: 420,
        total: 1000,
        done: false,
        error: 'boom distinta'
      })
      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
      const applyError = wrapper.find('[data-cy="bd-sysupdate-apply-error"]')
      expect(applyError.exists()).toBe(true)
      expect(applyError.text()).toContain('boom distinta')
      expect(downloadBtn(wrapper).exists()).toBe(true)
      expect(isDisabled(wrapper)).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
})

/**
 * Item 227: the progress block itself. Same mountDialog/statusBody harness
 * as above; these cases only assert rendering of
 * `[data-cy="bd-sysupdate-progress"]`.
 */
describe('SystemUpdateDialog (progress block)', () => {
  const REAL_STAGE = 'Descargando paquete…'

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setUpdatePending(null)
    setUpdateAvailable(null)
    setApplyTarget(null)
    clearDownloadRequested()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('renders the progress block with real download progress', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { wrapper } = await mountDialog({
      getStatus: () =>
        statusBody({ stage: REAL_STAGE, downloaded: 42, total: 100, done: false, error: null }),
      downloadImpl: () => Promise.resolve(okJson({ ok: true }))
    })
    try {
      const progress = wrapper.find('[data-cy="bd-sysupdate-progress"]')
      expect(progress.exists()).toBe(true)
      expect(progress.text()).toContain(REAL_STAGE)
      expect(progress.text()).not.toContain('queued')
      expect(progress.text()).toContain('42%')
      const bar = progress.find('[role="progressbar"]')
      expect(bar.exists()).toBe(true)
      expect(bar.attributes('aria-valuenow')).toBe('42')

      const warnings = [...warn.mock.calls, ...err.mock.calls]
        .map((c) => c.map(String).join(' '))
        .join('\n')
      expect(warnings).not.toContain('downloadReal')
    } finally {
      wrapper.unmount()
    }
  })

  it('hides the progress block for the optimistic queued download', async () => {
    // No real progress from the launcher yet: status stays without download
    // and the dialog keeps its optimistic `{ stage: 'queued' }` latch.
    const { wrapper } = await mountDialog({
      getStatus: () => statusBody(null),
      downloadImpl: () => Promise.resolve(okJson({ ok: true }))
    })
    try {
      const btn = downloadBtn(wrapper)
      expect(btn.exists()).toBe(true)
      await btn.trigger('click')
      await flushPromises()
      await wrapper.vm.$nextTick()

      expect(wrapper.find('[data-cy="bd-sysupdate-progress"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('queued')
    } finally {
      wrapper.unmount()
    }
  })

  it('hides the progress block when there is no download', async () => {
    const { wrapper } = await mountDialog({
      getStatus: () => statusBody(null),
      downloadImpl: () => Promise.resolve(okJson({ ok: true }))
    })
    try {
      expect(wrapper.find('[data-cy="bd-sysupdate-progress"]').exists()).toBe(false)
      expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })
})
