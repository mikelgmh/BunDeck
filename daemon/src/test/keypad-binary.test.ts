import { describe, it, expect, afterEach } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { helperBinaryCandidates, resolveHelperBinary } from '../input/keypad-manager'

const EXE = process.platform === 'win32' ? 'bundeck-input.exe' : 'bundeck-input'

describe('helperBinaryCandidates', () => {
  const prev = process.env.BUNDECK_INPUT_BIN
  const prevRoot = process.env.BUNDECK_INSTALL_DIR
  afterEach(() => {
    if (prev === undefined) delete process.env.BUNDECK_INPUT_BIN
    else process.env.BUNDECK_INPUT_BIN = prev
    if (prevRoot === undefined) delete process.env.BUNDECK_INSTALL_DIR
    else process.env.BUNDECK_INSTALL_DIR = prevRoot
  })

  it('BUNDECK_INPUT_BIN manda sobre todo (dev/layouts raros)', () => {
    process.env.BUNDECK_INPUT_BIN = '/tmp/custom/bundeck-input'
    expect(helperBinaryCandidates('/cualquiera')).toEqual(['/tmp/custom/bundeck-input'])
  })

  it('incluye los target de cargo para dev (debug y release)', () => {
    delete process.env.BUNDECK_INPUT_BIN
    const cands = helperBinaryCandidates()
    expect(cands.some((c) => c.endsWith(join('launcher', 'target', 'debug', EXE)))).toBe(true)
    expect(cands.some((c) => c.endsWith(join('launcher', 'target', 'release', EXE)))).toBe(true)
  })

  it('incluye el dir versionado del layout gestionado (shim en raíz)', () => {
    // Regression of the stable anti-firewall shim: bundeck-input only
    // installs into versions/<ver>/; without this candidate external keypads
    // would not start after updating.
    delete process.env.BUNDECK_INPUT_BIN
    const root = mkdtempSync(join(tmpdir(), 'bundeck-input-managed-'))
    try {
      const bin = join(root, 'versions', '4.0.1', EXE)
      mkdirSync(join(root, 'versions', '4.0.1'), { recursive: true })
      writeFileSync(bin, 'x')
      writeFileSync(join(root, 'active.json'), JSON.stringify({ version: '4.0.1' }))
      process.env.BUNDECK_INSTALL_DIR = root
      const cands = helperBinaryCandidates(join(root, 'otro'))
      expect(cands).toContain(bin)
      expect(resolveHelperBinary(join(root, 'otro'))).toBe(bin)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('resolveHelperBinary respeta el override cuando el fichero existe', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bundeck-input-bin-'))
    try {
      const bin = join(dir, EXE)
      writeFileSync(bin, 'x')
      process.env.BUNDECK_INPUT_BIN = bin
      expect(resolveHelperBinary()).toBe(bin)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolveHelperBinary devuelve null sin binario (degradado, no crash)', () => {
    process.env.BUNDECK_INPUT_BIN = join(tmpdir(), 'bundeck-input-no-existe', EXE)
    expect(resolveHelperBinary('/dir-que-no-existe')).toBeNull()
  })
})
