import { describe, it, expect } from 'vitest'
import {
  presetsFor,
  presetsForAction,
  presetOfferFor,
  mergePresetLooks,
  resolvePresetLook,
  resolvePresetLooks,
  isAutoLook,
  markLookManual,
  autoPresetSignature,
  multimediaPresetKind,
} from '../composables/useExposedVariables'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({ t: (key: string) => key }),
}))

const t = (key: string) => key

describe('multimedia operation relevance', () => {
  it('classifies operations by the state they drive', () => {
    expect(multimediaPresetKind('mute')).toBe('muted')
    expect(multimediaPresetKind('volumemute')).toBe('muted')
    expect(multimediaPresetKind('MUTE')).toBe('muted')
    expect(multimediaPresetKind('play')).toBe('playing')
    expect(multimediaPresetKind('pause')).toBe('playing')
    expect(multimediaPresetKind('playpause')).toBe('playing')
    expect(multimediaPresetKind('stop')).toBe('playing')
    expect(multimediaPresetKind('next')).toBeNull()
    expect(multimediaPresetKind('previous')).toBeNull()
    expect(multimediaPresetKind('prev')).toBeNull()
    expect(multimediaPresetKind('volumeup')).toBeNull()
    expect(multimediaPresetKind('volumedown')).toBeNull()
    expect(multimediaPresetKind('')).toBeNull()
    expect(multimediaPresetKind(undefined)).toBeNull()
    expect(multimediaPresetKind('rewind')).toBeNull()
  })

  it('mute seeds only the muted pair', () => {
    for (const action of ['mute', 'volumemute', 'MUTE']) {
      const groups = presetsForAction('multimedia.multimedia', { action })
      expect(groups.map((g) => g.varName)).toEqual(['multimediaMuted'])
    }
  })

  it('transport ops seed only the playing pair', () => {
    for (const action of ['play', 'pause', 'playpause', 'stop', 'PLAY']) {
      const groups = presetsForAction('multimedia.multimedia', { action })
      expect(groups.map((g) => g.varName)).toEqual(['multimediaPlaying'])
    }
  })

  it('navigation and volume ops seed nothing (owner report: no resume aspects)', () => {
    for (const action of ['next', 'previous', 'prev', 'volumeup', 'volumedown', 'volup', 'voldow']) {
      expect(presetsForAction('multimedia.multimedia', { action })).toEqual([])
      expect(presetOfferFor([], 'multimedia.multimedia', { action })).toBeNull()
    }
  })

  it('a fresh add without operation yet falls back to the transport pair', () => {
    // The plugin schema defaults to playpause; seeding everything (muted +
    // playing) is what showed unrelated resume aspects on plain adds.
    for (const params of [undefined, null, {}, { action: '' }]) {
      expect(presetsForAction('multimedia.multimedia', params as any).map((g) => g.varName)).toEqual([
        'multimediaPlaying',
      ])
    }
  })
})

describe('per-action relevance of other stateful types', () => {
  it('each action type seeds its own variable only', () => {
    expect(presetsForAction('discord.toggle-mute').map((g) => g.varName)).toEqual(['discordMuted'])
    expect(presetsForAction('discord.toggle-deafen').map((g) => g.varName)).toEqual(['discordDeafened'])
    expect(presetsForAction('obs.stream', { action: 'start' }).map((g) => g.varName)).toEqual(['obsStreaming'])
    expect(presetsForAction('obs.stream', { action: 'stop' }).map((g) => g.varName)).toEqual(['obsStreaming'])
    expect(presetsForAction('obs.record').map((g) => g.varName)).toEqual(['obsRecording'])
    expect(presetsForAction('audio-mixer.mic-mute').map((g) => g.varName)).toEqual(['audioMicMuted'])
    expect(presetsForAction('tuya.device', { action: 'toggle' }).map((g) => g.varName)).toEqual(['tuyaOn'])
    expect(presetsForAction('shell.exec')).toEqual([])
  })

  it('homeassistant presets follow the entity domain', () => {
    expect(presetsForAction('homeassistant.entity', { entityId: 'light.salon' })[0].varName).toBe(
      'ha_light_salon',
    )
    expect(presetsForAction('homeassistant.entity', { entityId: 'switch.cafetera' })[0].varName).toBe(
      'ha_switch_cafetera',
    )
    expect(presetsForAction('homeassistant.entity', { entityId: 'scene.noche' })).toEqual([])
  })

  it('button presets aggregate per-action without duplicates', () => {
    const groups = presetsFor({
      actions: [
        { id: 'a1', type: 'multimedia.multimedia', parameters: { action: 'mute' } },
        { id: 'a2', type: 'obs.stream', parameters: { action: 'start' } },
        { id: 'a3', type: 'multimedia.multimedia', parameters: { action: 'mute' } },
      ],
    })
    expect(groups.map((g) => g.varName)).toEqual(['multimediaMuted', 'obsStreaming'])
  })

  it('navigation-only multimedia contributes no shortcut presets to the key', () => {
    const groups = presetsFor({
      actions: [{ id: 'a1', type: 'multimedia.multimedia', parameters: { action: 'next' } }],
    })
    expect(groups).toEqual([])
  })
})

describe('auto-seed provenance', () => {
  const groups = presetsForAction('discord.toggle-mute')

  it('resolvePresetLooks flags auto seeds with action and variable', () => {
    const resolved = resolvePresetLooks(groups, { icon: 'Zap' }, t)
    expect(resolved).toHaveLength(2)
    for (const r of resolved) {
      expect(r).toMatchObject({ auto: true, autoAction: 'discord.toggle-mute', autoVar: 'discordMuted' })
      expect(isAutoLook(r)).toBe(true)
    }
  })

  it('manual shortcuts stay unmarked', () => {
    expect(isAutoLook(resolvePresetLook(groups[0].on, false, { icon: 'Zap' }, t))).toBe(false)
  })

  it('legacy looks without the flag count as manual', () => {
    expect(isAutoLook({ cond: 'discordMuted', t: 'x', i: 'MicOff', c: 4, bg: 1 })).toBe(false)
    expect(isAutoLook(null)).toBe(false)
    expect(isAutoLook(undefined)).toBe(false)
  })

  it('any content edit marks the look manual', () => {
    const [seeded] = resolvePresetLooks(groups, { icon: 'Zap' }, t)
    expect(isAutoLook(markLookManual({ ...seeded, t: 'My title' }))).toBe(false)
    const stripped = markLookManual(seeded)
    expect(stripped).not.toHaveProperty('auto')
    expect(stripped).not.toHaveProperty('autoAction')
    expect(stripped).not.toHaveProperty('autoVar')
    // Content survives the strip.
    expect(stripped).toMatchObject({ cond: 'discordMuted', i: 'MicOff' })
  })

  it('autoPresetSignature is stable and discriminates sets', () => {
    const a = autoPresetSignature(groups)
    const b = autoPresetSignature(presetsForAction('discord.toggle-mute'))
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{8}$/)
    expect(autoPresetSignature(presetsForAction('obs.stream'))).not.toBe(a)
    expect(autoPresetSignature([])).not.toBe(a)
  })
})

describe('no-clobber merge', () => {
  const DISCORD = [{ cond: 'discordMuted', t: 'Muted', i: 'MicOff', c: 4, bg: 1 }]
  const USER = [{ cond: 'myVar == 1', t: 'Mine', i: 'Star', c: 2, bg: 3 }]
  const t2 = (key: string) => key
  const groups = presetsForAction('discord.toggle-mute')
  const autoSeeded = () => resolvePresetLooks(groups, { icon: 'Zap' }, t2)

  it('add appends missing and keeps user content byte-identical', () => {
    const merged = mergePresetLooks(USER, DISCORD, 'add')
    expect(merged).toEqual([...USER, ...DISCORD])
    expect(merged[0]).toBe(USER[0])
  })

  it('add never duplicates or rewrites existing conditions', () => {
    const both = [...USER, ...DISCORD]
    expect(mergePresetLooks(both, DISCORD, 'add')).toEqual(both)
    const customized = [{ ...DISCORD[0], i: 'Star', t: 'Mine' }]
    expect(mergePresetLooks(customized, DISCORD, 'add')).toEqual(customized)
  })

  it('replace swaps pristine auto seeds but keeps every manual look', () => {
    const current = [...autoSeeded(), ...USER]
    const incoming = [{ cond: 'multimediaPlaying', t: 'Playing', i: 'Play', c: 2, bg: 0 }]
    const merged = mergePresetLooks(current, incoming, 'replace')
    expect(merged.map((l: any) => l.cond)).toEqual(['myVar == 1', 'multimediaPlaying'])
    expect(merged[0]).toMatchObject({ t: 'Mine', i: 'Star' })
  })

  it('replace never overwrites a manual look on condition collision', () => {
    const mine = [{ cond: 'discordMuted', t: 'Mine', i: 'Star', c: 2, bg: 3 }]
    const merged = mergePresetLooks(mine, DISCORD, 'replace')
    expect(merged).toEqual(mine)
  })

  it('legacy unmarked looks survive replace', () => {
    const legacy = [{ cond: 'discordMuted', t: 'Old', i: 'MicOff', c: 4, bg: 1 }]
    const incoming = [{ cond: 'obsStreaming', t: 'Live', i: 'Radio', c: 4, bg: 1 }]
    expect(mergePresetLooks(legacy, incoming, 'replace')).toEqual([...legacy, ...incoming])
  })

  it('ignore keeps everything', () => {
    const current = [...autoSeeded(), ...USER]
    expect(mergePresetLooks(current, DISCORD, 'ignore')).toEqual(current)
  })

  it('changing operation later only appends: customized aspects stay intact', () => {
    // Seed playing pair, user customizes the title (now manual), then the
    // operation changes to mute: merging the mute offer must append without
    // touching the customized playing looks.
    const playing = resolvePresetLooks(presetsForAction('multimedia.multimedia', { action: 'play' }), { icon: 'Zap' }, t2)
    const customized = playing.map((l) => markLookManual({ ...l, t: l.cond.includes('==') ? 'Paused mine' : 'Playing mine' }))
    const muteOffer = resolvePresetLooks(presetsForAction('multimedia.multimedia', { action: 'mute' }), { icon: 'Zap' }, t2)
    const merged = mergePresetLooks(customized, muteOffer, 'add')
    expect(merged.slice(0, 2)).toEqual(customized)
    expect(merged.map((l: any) => l.cond)).toEqual([
      'multimediaPlaying',
      'multimediaPlaying == falso',
      'multimediaMuted',
      'multimediaMuted == falso',
    ])
  })
})
