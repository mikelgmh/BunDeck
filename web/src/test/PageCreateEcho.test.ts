import { describe, expect, it } from 'vitest'
import { applyPagePayload, upsertPage } from '../utils/wsIncremental'

const pg = (id: string, name = id) => ({ id, name })

/**
 * Regression pin: creating a page must not duplicate it in the view even when
 * the `page.created` WS echo arrives BEFORE the POST resolves (or after).
 * Before, `createPage` did an unconditional `push` after the POST and the echo had already
 * done the `upsert`: the same id appeared twice until reload.
 */
describe('page.create sin duplicados (eco WS vs POST)', () => {
  it('eco primero y POST después → una sola entrada', () => {
    const mine = pg('p-new', 'Nueva')
    // 1. Daemon WS echo (arrives before the POST's 200 on localhost).
    let list = applyPagePayload([], { page: mine }).list
    expect(list.map((p) => p.id)).toEqual(['p-new'])
    // 2. The POST resolves: createPage reuses upsert (no push) → still just 1.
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
