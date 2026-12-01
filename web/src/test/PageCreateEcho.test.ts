import { describe, expect, it } from 'vitest'
import { applyPagePayload, upsertPage } from '../utils/wsIncremental'

const pg = (id: string, name = id) => ({ id, name })

/**
 * Pin de regresión: crear una página no debe duplicarla en la vista aunque
 * el eco WS `page.created` llegue ANTES de que resuelva el POST (o después).
 * Antes, `createPage` hacía `push` incondicional tras el POST y el eco ya
 * había hecho `upsert`: la misma id aparecía dos veces hasta recargar.
 */
describe('page.create sin duplicados (eco WS vs POST)', () => {
  it('eco primero y POST después → una sola entrada', () => {
    const mine = pg('p-new', 'Nueva')
    // 1. Eco WS del daemon (llega antes que el 200 del POST en localhost).
    let list = applyPagePayload([], { page: mine }).list
    expect(list.map((p) => p.id)).toEqual(['p-new'])
    // 2. Resuelve el POST: createPage reusa upsert (no push) → sigue habiendo 1.
    list = upsertPage(list, mine)
    expect(list.map((p) => p.id)).toEqual(['p-new'])
  })

  it('POST primero y eco después → una sola entrada', () => {
    const mine = pg('p-new', 'Nueva')
    let list = upsertPage([], mine)
    const { list: next, handled } = applyPagePayload(list, { page: mine })
    expect(handled).toBe(true)
    expect(next.map((p) => p.id)).toEqual(['p-new'])
  })

  it('upsert conserva el resto de páginas y actualiza la existente', () => {
    const list = [pg('p1', 'A'), pg('p2', 'B')]
    const next = upsertPage(list, { id: 'p2', name: 'B2' })
    expect(next.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(next.find((p) => p.id === 'p2')).toMatchObject({ name: 'B2' })
    expect(upsertPage(list, { id: 'p3', name: 'C' })).toHaveLength(3)
  })
})
