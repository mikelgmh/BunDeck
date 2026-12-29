import { describe, it, expect, vi } from 'vitest'
import {
  parseOnboardedSetting,
  isExplicitlyNotOnboarded,
  hasLegacyWelcomeSeen,
  shouldShowOnboardingWizard,
  decideOnboardingWizard,
  LEGACY_WELCOME_SEEN_KEY,
} from '../composables/useOnboarding'

/**
 * Guard de primera ejecución (Fase 0): la decisión pura extraída de
 * BunDeckApp.vue para poder testearla sin montar el monolito.
 * Criterios: BD limpia ⇒ wizard; onboarded=true ⇒ dashboard;
 * legacy welcome-seen ⇒ migra a servidor y nunca wizard.
 */
const HOST = { isHost: true, kiosk: false, tunnel: false }
const KIOSK = { isHost: true, kiosk: true, tunnel: false }
const TUNNEL = { isHost: false, kiosk: false, tunnel: true }
const REMOTE = { isHost: false, kiosk: false, tunnel: false }

function fakeStorage(data: Record<string, string>) {
  return { getItem: (k: string) => (k in data ? data[k] : null) }
}

describe('parseOnboardedSetting', () => {
  it('acepta variantes tolerantes y rechaza el resto', () => {
    expect(parseOnboardedSetting('true')).toBe(true)
    expect(parseOnboardedSetting('TRUE')).toBe(true)
    expect(parseOnboardedSetting('1')).toBe(true)
    expect(parseOnboardedSetting(true)).toBe(true)
    expect(parseOnboardedSetting(1)).toBe(true)

    expect(parseOnboardedSetting('false')).toBe(false)
    expect(parseOnboardedSetting('0')).toBe(false)
    expect(parseOnboardedSetting(null)).toBe(false)
    expect(parseOnboardedSetting(undefined)).toBe(false)
    expect(parseOnboardedSetting('')).toBe(false)
  })

  it('isExplicitlyNotOnboarded: solo false/0 explícitos (fail-open si falta)', () => {
    expect(isExplicitlyNotOnboarded('false')).toBe(true)
    expect(isExplicitlyNotOnboarded('FALSE')).toBe(true)
    expect(isExplicitlyNotOnboarded(false)).toBe(true)
    expect(isExplicitlyNotOnboarded('0')).toBe(true)

    expect(isExplicitlyNotOnboarded(null)).toBe(false)
    expect(isExplicitlyNotOnboarded(undefined)).toBe(false)
    expect(isExplicitlyNotOnboarded('true')).toBe(false)
    expect(isExplicitlyNotOnboarded('banana')).toBe(false)
  })
})

describe('hasLegacyWelcomeSeen', () => {
  it('solo welcome-seen cuenta (welcome-step era progreso a mitad)', () => {
    expect(hasLegacyWelcomeSeen(fakeStorage({ [LEGACY_WELCOME_SEEN_KEY]: '1' }))).toBe(true)
    expect(hasLegacyWelcomeSeen(fakeStorage({ 'bundeck:welcome-step': '3' }))).toBe(false)
    expect(hasLegacyWelcomeSeen(fakeStorage({}))).toBe(false)
    expect(hasLegacyWelcomeSeen(null)).toBe(false)
    expect(
      hasLegacyWelcomeSeen({
        getItem: () => {
          throw new Error('bloqueado')
        },
      }),
    ).toBe(false)
  })
})

describe('shouldShowOnboardingWizard (superficie)', () => {
  it('solo host local de edición sin onboarded', () => {
    expect(shouldShowOnboardingWizard({ onboarded: false, surface: HOST })).toBe(true)
    expect(shouldShowOnboardingWizard({ onboarded: true, surface: HOST })).toBe(false)
    expect(shouldShowOnboardingWizard({ onboarded: false, surface: KIOSK })).toBe(false)
    expect(shouldShowOnboardingWizard({ onboarded: false, surface: TUNNEL })).toBe(false)
    expect(shouldShowOnboardingWizard({ onboarded: false, surface: REMOTE })).toBe(false)
  })
})

describe('decideOnboardingWizard', () => {
  it('BD limpia en host: muestra wizard sin persistir nada', async () => {
    const persist = vi.fn(async () => {})
    const decision = await decideOnboardingWizard({
      fetchOnboarded: async () => 'false',
      persistOnboarded: persist,
      hasLegacySeen: false,
      surface: HOST,
    })
    expect(decision).toEqual({ showWizard: true, onboarded: false, migratedLegacy: false })
    expect(persist).not.toHaveBeenCalled()
  })

  it('sin clave en servidor (null) o valor desconocido: fail-open al dashboard', async () => {
    const persist = vi.fn(async () => {})
    for (const raw of [null, undefined, '', 'banana']) {
      const decision = await decideOnboardingWizard({
        fetchOnboarded: async () => raw,
        persistOnboarded: persist,
        hasLegacySeen: false,
        surface: HOST,
      })
      expect(decision.showWizard).toBe(false)
      expect(decision.onboarded).toBe(true)
    }
    expect(persist).not.toHaveBeenCalled()
  })

  it('legacy welcome-seen: migra una vez a servidor y nunca muestra wizard', async () => {
    const persist = vi.fn(async () => {})
    const decision = await decideOnboardingWizard({
      fetchOnboarded: async () => 'false',
      persistOnboarded: persist,
      hasLegacySeen: true,
      surface: HOST,
    })
    expect(persist).toHaveBeenCalledTimes(1)
    expect(decision).toEqual({ showWizard: false, onboarded: true, migratedLegacy: true })
  })

  it('legacy con persistencia fallida: esta sesión va como onboarded (sin wizard)', async () => {
    const decision = await decideOnboardingWizard({
      fetchOnboarded: async () => 'false',
      persistOnboarded: async () => {
        throw new Error('daemon caído')
      },
      hasLegacySeen: true,
      surface: HOST,
    })
    expect(decision).toEqual({ showWizard: false, onboarded: true, migratedLegacy: true })
  })

  it('onboarded=true: nunca wizard ni migración, en cualquier superficie', async () => {
    const persist = vi.fn(async () => {})
    for (const surface of [HOST, KIOSK, TUNNEL, REMOTE]) {
      const decision = await decideOnboardingWizard({
        fetchOnboarded: async () => 'true',
        persistOnboarded: persist,
        hasLegacySeen: true,
        surface,
      })
      expect(decision.showWizard).toBe(false)
      expect(decision.migratedLegacy).toBe(false)
    }
    expect(persist).not.toHaveBeenCalled()
  })

  it('no onboarded fuera del host: sin wizard (la migración legacy sí corre)', async () => {
    const persist = vi.fn(async () => {})
    const decision = await decideOnboardingWizard({
      fetchOnboarded: async () => 'false',
      persistOnboarded: persist,
      hasLegacySeen: true,
      surface: TUNNEL,
    })
    expect(decision.showWizard).toBe(false)
    expect(decision.migratedLegacy).toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
  })
})
