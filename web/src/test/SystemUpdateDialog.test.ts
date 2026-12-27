import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import SystemUpdateDialog from '../components/bundeck/SystemUpdateDialog.vue'
import {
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
 * Monta el diálogo con fetch enrutado por URL. `getStatus` permite cambiar
 * lo que devuelve /update/status entre el clic y el refresh posterior;
 * `downloadImpl` controla la promesa del POST /update/download.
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
      // El POST sigue en vuelo: no ha salido el toast ni ha vuelto el launcher.
      expect(isDisabled(wrapper)).toBe(true)
      expect(wrapper.emitted('notify')).toBeUndefined()

      post.resolve(okJson({ success: true, queued: 'download' }))
      await flushPromises()
      // Tras el POST (toast emitido) pero sin progreso real aún (download: null),
      // el botón debe seguir deshabilitado por el latch, no re-habilitarse.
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
      // El refresh inmediato ve el done:true anterior (el launcher aún no ha
      // cogido la petición): eso no debe soltar el latch ni re-habilitar el
      // botón mientras el toast está visible.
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
})
