import { describe, test, expect } from 'bun:test'
import {
  HomeAssistantWatcher,
  baseUrlToWsUrl,
  haBoolFromState,
  collectHomeAssistantEntities,
} from '../plugins/homeassistant-watcher'

function fakeDb(buttons: any[]) {
  return {
    getProfiles: () => [{ id: 'p1' }],
    getPagesByProfile: () => [{ id: 'page1' }],
    getButtonsByPage: () => buttons,
  }
}

describe('homeassistant-watcher helpers', () => {
  test('baseUrlToWsUrl maps http/https to ws/wss', () => {
    expect(baseUrlToWsUrl('http://homeassistant.local:8123')).toBe(
      'ws://homeassistant.local:8123/api/websocket'
    )
    expect(baseUrlToWsUrl('https://ha.example.com/')).toBe(
      'wss://ha.example.com/api/websocket'
    )
  })

  test('haBoolFromState maps on/off/open/closed/climate', () => {
    expect(haBoolFromState('light.salon', 'on')).toBe(true)
    expect(haBoolFromState('light.salon', 'off')).toBe(false)
    expect(haBoolFromState('cover.salon', 'open')).toBe(true)
    expect(haBoolFromState('cover.salon', 'closed')).toBe(false)
    expect(haBoolFromState('cover.salon', 'opening')).toBe(true)
    expect(haBoolFromState('cover.salon', 'closing')).toBe(false)
    expect(haBoolFromState('climate.salon', 'heat')).toBe(true)
    expect(haBoolFromState('climate.salon', 'off')).toBe(false)
    expect(haBoolFromState('climate.salon', 'unavailable')).toBeNull()
    expect(haBoolFromState('sensor.t', '21.5')).toBeNull()
    expect(haBoolFromState('light.salon', 'unknown')).toBeNull()
  })

  test('collectHomeAssistantEntities finds entityIds in nested button data', () => {
    const db = fakeDb([
      {
        id: 'b1',
        data: {
          actions: [
            { type: 'homeassistant.entity', parameters: { entityId: 'light.salon' } },
            { type: 'shell.run', parameters: { cmd: 'x' } },
          ],
        },
      },
      {
        id: 'b2',
        data: {
          pressActions: {
            click: [{ type: 'homeassistant.entity', parameters: { entityId: 'switch.cafetera' } }],
          },
        },
      },
    ])
    expect(collectHomeAssistantEntities(db).sort()).toEqual(['light.salon', 'switch.cafetera'])
  })
})

describe('HomeAssistantWatcher publish path', () => {
  test('handleStateChanged publishes only tracked entities', async () => {
    const published: Array<[string, boolean]> = []
    const watcher = new HomeAssistantWatcher({
      getSettings: () => ({ baseUrl: 'http://ha:8123', token: 'tok' }),
      publish: async (id, v) => {
        published.push([id, v])
      },
      autoConnect: false,
    })
    const db = fakeDb([
      { id: 'b1', data: { actions: [{ type: 'homeassistant.entity', parameters: { entityId: 'light.salon' } }] } },
    ])
    await watcher.start(db as any)
    await watcher.handleStateChanged('light.salon', { state: 'on' })
    expect(published).toEqual([['light.salon', true]])
    published.length = 0
    // Untracked entity is ignored (avoids creating rows for the whole HA instance).
    await watcher.handleStateChanged('light.cocina', { state: 'on' })
    expect(published).toEqual([])
    // Non-binary states are ignored.
    await watcher.handleStateChanged('light.salon', { state: 'unavailable' })
    expect(published).toEqual([])
    watcher.stop()
  })

  test('syncAllFromRest diffs and publishes only changes', async () => {
    const published: Array<[string, boolean]> = []
    const states = [
      { entity_id: 'light.salon', state: 'on' },
      { entity_id: 'switch.cafetera', state: 'off' },
    ]
    const watcher = new HomeAssistantWatcher({
      getSettings: () => ({ baseUrl: 'http://ha:8123', token: 'tok' }),
      fetchStates: async () => states,
      publish: async (id, v) => {
        published.push([id, v])
      },
      autoConnect: false,
    })
    const db = fakeDb([
      {
        id: 'b1',
        data: {
          actions: [
            { type: 'homeassistant.entity', parameters: { entityId: 'light.salon' } },
            { type: 'homeassistant.entity', parameters: { entityId: 'switch.cafetera' } },
          ],
        },
      },
    ])
    await watcher.start(db as any)
    const updated = await watcher.syncAllFromRest()
    expect(updated).toBe(2)
    expect(published).toEqual([
      ['light.salon', true],
      ['switch.cafetera', false],
    ])
    published.length = 0
    // Second sync with identical states publishes nothing.
    const updated2 = await watcher.syncAllFromRest()
    expect(updated2).toBe(0)
    expect(published).toEqual([])
    watcher.stop()
  })
})
