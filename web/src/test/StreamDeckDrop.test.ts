import { describe, it, expect } from 'vitest'
import {
  extractProfileFiles,
  hasFileDrag,
  isStreamDeckProfileFile,
  summarizeImportPlan,
} from '../composables/useStreamDeckImport'

const file = (name: string) => ({ name }) as File

describe('arrastre de .streamDeckProfile', () => {
  it('filtra solo perfiles Elgato', () => {
    const out = extractProfileFiles([
      file('mio.streamDeckProfile'),
      file('foto.png'),
      file('notas.txt'),
      file('otro.ZIP'),
    ])
    expect(out.map((f) => f.name)).toEqual(['mio.streamDeckProfile', 'otro.ZIP'])
  })

  it('tolera drags sin ficheros', () => {
    expect(extractProfileFiles(null)).toEqual([])
    expect(extractProfileFiles(undefined)).toEqual([])
    expect(hasFileDrag(null)).toBe(false)
    expect(hasFileDrag({ dataTransfer: null })).toBe(false)
  })

  it('detecta el drag de ficheros (no el de acciones)', () => {
    expect(hasFileDrag({ dataTransfer: { types: ['Files'] } })).toBe(true)
    expect(hasFileDrag({ dataTransfer: { types: ['application/json'] } })).toBe(false)
    expect(isStreamDeckProfileFile('a.streamDeckProfile')).toBe(true)
    expect(isStreamDeckProfileFile('a.json')).toBe(false)
  })

  it('resume el plan para el toast', () => {
    const sum = summarizeImportPlan({
      dryRun: false,
      profileId: 'x',
      profileName: 'Y (importado)',
      name: 'Y',
      counts: { native: 3, bridge: 1, placeholder: 2, buttons: 6 },
      warnings: [],
      profiles: [],
    })
    expect(sum).toEqual({ total: 6, native: 3, bridge: 1, pending: 2, warnings: 0 })
  })
})
