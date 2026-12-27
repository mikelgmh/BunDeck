import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { join, sep } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

const savedInstallDir = process.env.BUNDECK_INSTALL_DIR
afterEach(() => {
  if (savedInstallDir === undefined) delete process.env.BUNDECK_INSTALL_DIR
  else process.env.BUNDECK_INSTALL_DIR = savedInstallDir
})

describe('hid-support', () => {
  beforeEach(() => resetHidStatus())

  it('candidatos: junto al exe en standalone, nunca el cwd', () => {
    // join-built paths: platform-agnostic (CI runs on Linux,
    // where `node:path` does not understand `C:\...` nor `\` as separators).
    const exeDir = join('inst', 'versions', '1.2.3')
    const dirs = candidateHidDirs({
      execPath: join(exeDir, 'bundeck-daemon.exe'),
      sourceDir: join('~BUN', 'root'),
    })
    expect(dirs).toEqual([join(exeDir, 'hid')])
    // The cwd never decides: the launcher inherits its own (install root).
    expect(dirs.join('|')).not.toContain(process.cwd())
    if (process.platform === 'win32') {
      const wdirs = candidateHidDirs({
        execPath: 'C:\\inst\\versions\\1.2.3\\bundeck-daemon.exe',
        sourceDir: 'B:\\~BUN\\root',
      })
      expect(wdirs).toEqual(['C:\\inst\\versions\\1.2.3\\hid'])
    }
  })

  it('candidatos: `bun run` no usa el dir del runtime bun', () => {
    const dirs = candidateHidDirs({
      execPath: join('Users', 'x', '.bun', 'bin', 'bun'),
      sourceDir: join('repo', 'daemon', 'src', 'hw-driver'),
    })
    expect(dirs.some((d) => d.split(sep).includes('.bun'))).toBe(false)
    expect(dirs).toContain(join('repo', 'daemon', 'hid'))
  })

  it('candidatos: dedup y orden exe > fuentes', () => {
    // Paths built with join: on Windows node:path normalizes to `\`.
    const exeDir = join('/opt', 'bundeck', 'versions', '1.0.0')
    const dirs = candidateHidDirs({
      execPath: join(exeDir, 'bundeck-daemon'),
      sourceDir: join('/repo', 'daemon', 'src', 'hw-driver'),
    })
    expect(dirs[0]).toBe(join(exeDir, 'hid'))
    expect(dirs).toEqual([...new Set(dirs)])
  })

  it('candidatos: shim en raíz resuelve versions/<activa>/hid vía active.json', () => {
    // Regression of the stable anti-firewall shim: the exe runs from the root
    // and `hid/` is no longer beside it; without this candidate the StreamDeck
    // was left "sin soporte HID" after updating.
    const root = mkdtempSync(join(tmpdir(), 'ld-managed-hid-'))
    try {
      writeFileSync(join(root, 'active.json'), JSON.stringify({ version: '3.1.4' }))
      process.env.BUNDECK_INSTALL_DIR = root
      const dirs = candidateHidDirs({
        execPath: join(root, 'bundeck-daemon'),
        sourceDir: join('~BUN', 'root'),
      })
      expect(dirs[0]).toBe(join(root, 'versions', '3.1.4', 'hid'))
      expect(dirs).toEqual([...new Set(dirs)])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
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
