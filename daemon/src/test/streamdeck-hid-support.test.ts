import { describe, it, expect, beforeEach } from 'bun:test'
import { join } from 'node:path'
import {
  candidateHidDirs,
  classifyHidModuleError,
  findHidEntry,
  hidEntryFor,
  hidNodeLibEntryFor,
  hidUnavailableMessage,
  getHidStatus,
  setHidStatus,
  resetHidStatus,
} from '../hw-driver/hid-support'

describe('hid-support', () => {
  beforeEach(() => resetHidStatus())

  it('candidatos: junto al exe en standalone, nunca el cwd', () => {
    const dirs = candidateHidDirs({
      execPath: 'C:\\inst\\versions\\1.2.3\\bundeck-daemon.exe',
      sourceDir: 'B:\\~BUN\\root',
    })
    expect(dirs).toEqual(['C:\\inst\\versions\\1.2.3\\hid'])
    // El cwd nunca decide: el launcher hereda el suyo (raíz de instalación).
    expect(dirs.join('|')).not.toContain(process.cwd())
  })

  it('candidatos: `bun run` no usa el dir del runtime bun', () => {
    const dirs = candidateHidDirs({
      execPath: 'C:\\Users\\x\\.bun\\bin\\bun.exe',
      sourceDir: 'C:\\repo\\daemon\\src\\hw-driver',
    })
    expect(dirs.some((d) => d.includes('.bun'))).toBe(false)
    expect(dirs).toContain('C:\\repo\\daemon\\hid')
  })

  it('candidatos: dedup y orden exe > fuentes', () => {
    // Rutas construidas con join: en Windows node:path normaliza a `\`.
    const exeDir = join('/opt', 'bundeck', 'versions', '1.0.0')
    const dirs = candidateHidDirs({
      execPath: join(exeDir, 'bundeck-daemon'),
      sourceDir: join('/repo', 'daemon', 'src', 'hw-driver'),
    })
    expect(dirs[0]).toBe(join(exeDir, 'hid'))
    expect(dirs).toEqual([...new Set(dirs)])
  })

  it('findHidEntry devuelve el primer candidato con entry real', () => {
    const hidDir = join('/a', 'hid')
    const entry = join(hidDir, 'node_modules', '@elgato-stream-deck', 'node', 'dist', 'index.js')
    const existing = new Set([entry])
    const found = findHidEntry([join('/missing', 'hid'), hidDir], (p) => existing.has(p))
    expect(found).toEqual({ hidDir, entry })
    expect(findHidEntry([join('/missing', 'hid')], (p) => existing.has(p))).toBeNull()
  })

  it('hidEntryFor tolera exists que lanza', () => {
    expect(hidEntryFor('/a/hid', () => { throw new Error('EACCES') })).toBeNull()
  })

  it('hidNodeLibEntryFor resuelve lib.js cuando existe', () => {
    const hidDir = join('/a', 'hid')
    const lib = join(hidDir, 'node_modules', '@elgato-stream-deck', 'node-lib', 'dist', 'lib.js')
    const existing = new Set([lib])
    expect(hidNodeLibEntryFor(hidDir, (p) => existing.has(p))).toBe(lib)
    expect(hidNodeLibEntryFor(join('/b', 'hid'), (p) => existing.has(p))).toBeNull()
  })

  it('clasifica módulo ausente vs error USB', () => {
    expect(classifyHidModuleError(new Error("Cannot find module 'node-hid'"))).toBe('missing-binding')
    expect(classifyHidModuleError(new Error('Failed to find binding for HID'))).toBe('missing-binding')
    expect(classifyHidModuleError(new Error('ENOENT: no such file or directory, open x.node'))).toBe(
      'missing-binding',
    )
    expect(classifyHidModuleError(new Error('hid/ no encontrado (buscado en: C:\\x\\hid)'))).toBe(
      'missing-binding',
    )
    expect(classifyHidModuleError(new Error('could not open device: access denied'))).toBe('usb-error')
    expect(classifyHidModuleError(new Error('LIBUSB_ERROR_BUSY'))).toBe('usb-error')
  })

  it('estado en memoria con roundtrip y mensaje legible', () => {
    expect(getHidStatus()).toEqual({ available: false, origin: 'none' })
    setHidStatus({ available: true, origin: 'external-hid' })
    expect(getHidStatus().available).toBe(true)
    setHidStatus({ available: false, origin: 'none', error: 'missing-binding', detail: 'x' })
    const msg = hidUnavailableMessage()
    expect(msg).toContain('Sin soporte HID')
    expect(msg).toContain('binding nativo no encontrado')
  })
})
