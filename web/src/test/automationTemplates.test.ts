import { describe, it, expect } from 'vitest'
import {
  AUTOMATION_TEMPLATES, TEMPLATE_CATEGORIES, templateById,
} from '../automationTemplates'
import { isTriggerReady } from '../utils/automationText'
import es from '../i18n/locales/es.json'
import en from '../i18n/locales/en.json'

describe('automationTemplates (C1)', () => {
  it('ids únicos, categorías cerradas y plantilla obligada nocturna presente', () => {
    const ids = AUTOMATION_TEMPLATES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    const cats = new Set(TEMPLATE_CATEGORIES.map((c) => c.id))
    for (const t of AUTOMATION_TEMPLATES) expect(cats.has(t.cat)).toBe(true)
    expect(templateById('night-close')?.kind).toBe('automation')
  })

  it('cada plantilla tiene nombre y descripción i18n en es y en', () => {
    const bdEs: Record<string, string> = (es as any).bd ?? {}
    const bdEn: Record<string, string> = (en as any).bd ?? {}
    for (const t of AUTOMATION_TEMPLATES) {
      expect(bdEs[`tpl_${t.id}`], `es tpl_${t.id}`).toBeTruthy()
      expect(bdEs[`tpl_${t.id}Desc`], `es tpl_${t.id}Desc`).toBeTruthy()
      expect(bdEn[`tpl_${t.id}`], `en tpl_${t.id}`).toBeTruthy()
      expect(bdEn[`tpl_${t.id}Desc`], `en tpl_${t.id}Desc`).toBeTruthy()
    }
  })

  it('make() materializa la forma canónica (automatización: trigger listo + nodes; secuencia: nodes)', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      const data = t.make()
      expect(Array.isArray(data.nodes) && data.nodes.length > 0, t.id).toBe(true)
      if (t.kind === 'automation') {
        expect(isTriggerReady(data.trigger), `${t.id} trigger`).toBe(true)
      }
      for (const n of data.nodes) {
        expect(n && typeof n === 'object', t.id).toBe(true)
      }
    }
  })

  it('sin needs o con needs de strings no vacíos', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      for (const need of t.needs ?? []) expect(need.trim().length).toBeGreaterThan(0)
    }
  })
})
