import { describe, test, expect } from 'bun:test'
import {
  parsePlayerctlStatus,
  parseSmtcStatus,
  readTransportState,
} from '../plugins/media-transport-provider'

describe('media transport provider parsers', () => {
  test('playerctl: Playing -> true, Paused/Stopped -> false', () => {
    expect(parsePlayerctlStatus('Playing')).toBe(true)
    expect(parsePlayerctlStatus('playing\n')).toBe(true)
    expect(parsePlayerctlStatus('Paused')).toBe(false)
    expect(parsePlayerctlStatus('Stopped')).toBe(false)
  })

  test('playerctl: no players and garbage are unknown, never paused', () => {
    expect(parsePlayerctlStatus('No players found')).toBeNull()
    expect(parsePlayerctlStatus('')).toBeNull()
    expect(parsePlayerctlStatus('Volume: 42%')).toBeNull()
  })

  test('smtc: Playing -> true, Paused/Stopped -> false', () => {
    expect(parseSmtcStatus('transport:Playing')).toBe(true)
    expect(parseSmtcStatus('transport:Paused')).toBe(false)
    expect(parseSmtcStatus('transport:Stopped')).toBe(false)
  })

  test('smtc: opened/changing/closed/none/unknown are unknown, never stale', () => {
    for (const s of ['transport:none', 'transport:unknown', 'transport:Closed', 'transport:Opened', 'transport:Changing', '', 'garbage']) {
      expect(parseSmtcStatus(s)).toBeNull()
    }
  })
})

describe('readTransportState per OS', () => {
  test('windows parses SMTC Playing from powershell', async () => {
    const run = async (cmd: string[]) => {
      expect(cmd[0]).toBe('powershell.exe')
      return { stdout: 'transport:Playing', stderr: '', exitCode: 0 }
    }
    const st = await readTransportState('win32', run as any)
    expect(st).toMatchObject({ playing: true, simulated: false, source: 'smtc' })
  })

  test('windows maps Paused to false, no session to unknown', async () => {
    const paused = await readTransportState('win32', (async () => ({
      stdout: 'transport:Paused', stderr: '', exitCode: 0,
    })) as any)
    expect(paused.playing).toBe(false)
    expect(paused.simulated).toBe(false)

    const none = await readTransportState('win32', (async () => ({
      stdout: 'transport:none', stderr: '', exitCode: 0,
    })) as any)
    expect(none.playing).toBeNull()
    // A successful probe that found no session is still a real read.
    expect(none.simulated).toBe(false)
  })

  test('windows powershell failure degrades to simulated without throwing', async () => {
    const st = await readTransportState('win32', (async () => {
      throw Object.assign(new Error('powershell denied'), { code: 'EACCES' })
    }) as any)
    expect(st).toMatchObject({ playing: null, simulated: true, source: 'none' })
  })

  test('linux parses playerctl Playing/Paused', async () => {
    const playing = await readTransportState('linux', (async (cmd: string[]) => {
      expect(cmd[0]).toBe('playerctl')
      return { stdout: 'Playing\n', stderr: '', exitCode: 0 }
    }) as any)
    expect(playing).toMatchObject({ playing: true, simulated: false, source: 'playerctl' })

    const paused = await readTransportState('linux', (async () => ({
      stdout: 'Paused', stderr: '', exitCode: 0,
    })) as any)
    expect(paused.playing).toBe(false)
  })

  test('linux with no players is unknown, not paused', async () => {
    const st = await readTransportState('linux', (async () => ({
      stdout: 'No players found', stderr: '', exitCode: 1,
    })) as any)
    expect(st.playing).toBeNull()
    expect(st.simulated).toBe(false)
  })

  test('linux without playerctl degrades to simulated without throwing', async () => {
    const st = await readTransportState('linux', (async () => {
      throw Object.assign(new Error('spawn playerctl ENOENT'), { code: 'ENOENT' })
    }) as any)
    expect(st).toMatchObject({ playing: null, simulated: true, source: 'none' })
  })

  test('macos has no system-wide transport read (stays optimistic)', async () => {
    let calls = 0
    const st = await readTransportState('darwin', (async () => {
      calls++
      return { stdout: 'Playing', stderr: '', exitCode: 0 }
    }) as any)
    expect(st).toMatchObject({ playing: null, simulated: true, source: 'none' })
    expect(calls).toBe(0)
  })

  test('unknown platform returns simulated', async () => {
    const st = await readTransportState('sunos', (async () => {
      throw new Error('should not run')
    }) as any)
    expect(st.simulated).toBe(true)
    expect(st.playing).toBeNull()
  })
})
