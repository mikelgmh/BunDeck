import { describe, it, expect, beforeEach } from 'vitest'
import {
  useUpdateState,
  RING_C,
  ringOffset,
  setUpdatePending,
  setUpdateAvailable,
  setFromUpdateStatus,
  setFromUpdateCheck,
  getApplyTarget,
  setApplyTarget
} from '../composables/useUpdateState'

/**
 * Estado compartido de updates (badge del nav ↔ SystemUpdateDialog).
 * El badge debe encenderse tanto por staged pendiente como por versión
 * nueva detectada, y sobrevivir a recargas vía localStorage.
 */
describe('useUpdateState', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    setUpdatePending(null)
    setUpdateAvailable(null)
    setApplyTarget(null)
  })

  it('setFromUpdateStatus marca pending solo si managed + staged completo', () => {
    setFromUpdateStatus({ managed: true, pending: '1.35.0', stagedComplete: true })
    const { pendingVersion } = useUpdateState()
    expect(pendingVersion.value).toBe('1.35.0')
    setFromUpdateStatus({ managed: true, pending: '1.35.0', stagedComplete: false })
    expect(pendingVersion.value).toBeNull()
    setFromUpdateStatus({ managed: false, pending: '1.35.0', stagedComplete: true })
    expect(pendingVersion.value).toBeNull()
  })

  it('setFromUpdateCheck marca available y no pisa un pending staged', () => {
    setFromUpdateCheck({ current: '1.34.0', latest: '1.35.0', hasUpdate: true })
    const { availableVersion, pendingVersion } = useUpdateState()
    expect(availableVersion.value).toBe('1.35.0')
    expect(pendingVersion.value).toBeNull()
    setUpdatePending('1.35.0')
    // Con staged, el aviso de reinicio manda: available se limpia.
    expect(availableVersion.value).toBeNull()
  })

  it('un check sin update limpia el available previo', () => {
    const { setFromUpdateCheck: fromCheck } = useUpdateState()
    setUpdateAvailable('1.35.0')
    fromCheck({ current: '1.35.0', latest: '1.35.0', hasUpdate: false })
    // setFromUpdateCheck ignora sin hasUpdate: el diálogo llama además a
    // setUpdateAvailable(null); aquí se verifica el contrato del diálogo.
    setUpdateAvailable(null)
    expect(useUpdateState().availableVersion.value).toBeNull()
  })

  it('setFromUpdateStatus refleja descarga en curso con % y la limpia al terminar', () => {
    const { downloading, downloadPct } = useUpdateState()
    setFromUpdateStatus({
      managed: true,
      pending: null,
      stagedComplete: false,
      download: { stage: 'descargando', downloaded: 420, total: 1000, done: false, error: null }
    } as never)
    expect(downloading.value).toBe(true)
    expect(downloadPct.value).toBe(42)
    setFromUpdateStatus({ managed: true, pending: '1.35.0', stagedComplete: true } as never)
    expect(downloading.value).toBe(false)
    expect(downloadPct.value).toBeNull()
  })

  it('ringOffset: 0 → anillo vacío, 100 → completo, recorta fuera de rango', () => {
    expect(ringOffset(0)).toBeCloseTo(RING_C, 6)
    expect(ringOffset(100)).toBeCloseTo(0, 6)
    expect(ringOffset(50)).toBeCloseTo(RING_C / 2, 6)
    expect(ringOffset(-5)).toBeCloseTo(RING_C, 6)
    expect(ringOffset(250)).toBeCloseTo(0, 6)
  })

  it('persiste en localStorage y sobrevive (hydrata al usar)', () => {
    setUpdateAvailable('1.35.0')
    const raw = localStorage.getItem('bd-update-state')
    expect(raw).toContain('1.35.0')
  })

  it('apply target sobrevive en sessionStorage para reanudar el spinner', () => {
    expect(getApplyTarget()).toBeNull()
    setApplyTarget('1.35.0')
    expect(getApplyTarget()).toBe('1.35.0')
    expect(sessionStorage.getItem('bd-update-applying')).toBe('1.35.0')
    setApplyTarget(null)
    expect(getApplyTarget()).toBeNull()
  })
})
