import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import ColorSwatches from '../components/bundeck/ColorSwatches.vue'
import {
  useColorFavorites,
  resetColorFavoritesForTests,
  COLOR_FAVORITES_KEY,
} from '../composables/useColorFavorites'
import { hexToHsv, hsvToHex, normalizeHex } from '../utils/color'

vi.mock('../composables/useI18n', () => ({
  useI18nStore: () => ({ t: (key: string) => key }),
}))

const SWATCHES = ['#e8e9eb', '#e8b04e', '#86cba5']

function jsonResponse(value: unknown) {
  return { ok: true, json: async () => ({ key: COLOR_FAVORITES_KEY, value }) }
}

function mountRow(props: Record<string, unknown> = {}, cy = 'bd-ut') {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const wrapper = mount(ColorSwatches as any, {
    attachTo: host,
    props: {
      swatches: SWATCHES,
      activeIndex: -1,
      customHex: null,
      customCy: `${cy}-trigger`,
      customLabel: 'Custom color',
      swatchLabel: (i: number) => `Color ${i + 1}`,
      popoverCy: cy,
      popoverColor: '#374151',
      apiBase: 'http://localhost:3001/api/v1',
      ...props,
    },
  })
  return { wrapper, host }
}

describe('color utils (shared picker math)', () => {
  it('hex <-> hsv round-trips the palette colors', () => {
    for (const hex of ['#e8e9eb', '#e8b04e', '#86cba5', '#82b4ea', '#123abc', '#000000', '#ffffff']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex)
    }
  })

  it('normalizeHex accepts case and missing hash, rejects garbage', () => {
    expect(normalizeHex('#FF8800')).toBe('#ff8800')
    expect(normalizeHex('ff8800')).toBe('#ff8800')
    expect(normalizeHex('  #123abc  ')).toBe('#123abc')
    expect(normalizeHex('#123ab')).toBeNull()
    expect(normalizeHex('red')).toBeNull()
    expect(normalizeHex('')).toBeNull()
    expect(normalizeHex(null)).toBeNull()
    expect(normalizeHex(123)).toBeNull()
  })
})

describe('useColorFavorites (one list for every selector)', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    resetColorFavoritesForTests()
    localStorage.clear()
    fetchMock = vi.fn(async () => jsonResponse(null))
    vi.stubGlobal('fetch', fetchMock)
  })

  it('starts empty, adds normalized and persists to the daemon settings key', async () => {
    const { favorites, isFavorite, toggleFavorite } = useColorFavorites('http://x/api/v1')
    await new Promise((r) => setTimeout(r, 0))
    expect(favorites.value).toEqual([])
    toggleFavorite('#FF8800')
    expect(favorites.value).toEqual(['#ff8800'])
    expect(isFavorite('#ff8800')).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://x/api/v1/settings',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining(COLOR_FAVORITES_KEY),
      }),
    )
    const posted = JSON.parse((fetchMock.mock.calls.at(-1) as any[])[1].body)
    expect(JSON.parse(posted.value)).toEqual(['#ff8800'])
  })

  it('removes on second toggle and ignores invalid input', async () => {
    const { favorites, toggleFavorite } = useColorFavorites('http://x/api/v1')
    await new Promise((r) => setTimeout(r, 0))
    toggleFavorite('#ff8800')
    toggleFavorite('#ff8800')
    expect(favorites.value).toEqual([])
    toggleFavorite('not-a-color')
    toggleFavorite('')
    expect(favorites.value).toEqual([])
  })

  it('caps at 16 and loads the daemon list on start', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(JSON.stringify(['#112233', 'BAD', '#445566'])))
    const a = useColorFavorites('http://x/api/v1')
    await a.ensureLoaded()
    expect(a.favorites.value).toEqual(['#112233', '#445566'])
    for (let i = 0; i < 20; i++) {
      a.toggleFavorite(`#${i.toString(16).padStart(6, '0')}`)
    }
    expect(a.favorites.value.length).toBeLessThanOrEqual(16)
  })

  it('two selector instances share the very same list', async () => {
    const a = useColorFavorites('http://x/api/v1')
    const b = useColorFavorites('http://x/api/v1')
    await a.ensureLoaded()
    a.toggleFavorite('#123abc')
    expect(b.favorites.value).toEqual(['#123abc'])
    expect(b.isFavorite('#123ABC')).toBe(true)
    b.toggleFavorite('#123abc')
    expect(a.favorites.value).toEqual([])
  })
})

describe('ColorSwatches + popover (shared component)', () => {
  beforeEach(() => {
    resetColorFavoritesForTests()
    localStorage.clear()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(null)),
    )
  })

  it('opens the popover and emits a picked custom color', async () => {
    const { wrapper, host } = mountRow()
    try {
      await wrapper.find('[data-cy="bd-ut-trigger"]').trigger('click')
      expect(wrapper.find('[data-cy="bd-ut-popover"]').exists()).toBe(true)
      await wrapper.find('[data-cy="bd-ut-hex"]').setValue('#123abc')
      expect(wrapper.emitted('custom')).toContainEqual(['#123abc'])
    } finally {
      wrapper.unmount()
      host.remove()
    }
  })

  it('starring adds a favorite visible in a second selector instance', async () => {
    const first = mountRow({}, 'bd-ut-a')
    const second = mountRow({}, 'bd-ut-b')
    try {
      await first.wrapper.find('[data-cy="bd-ut-a-trigger"]').trigger('click')
      await first.wrapper.find('[data-cy="bd-ut-a-hex"]').setValue('#123abc')
      // The parent stores the pick and re-renders (popover opens with it).
      await first.wrapper.setProps({ popoverColor: '#123abc' })
      await first.wrapper.find('[data-cy="bd-ut-a-star"]').trigger('click')
      expect(first.wrapper.find('[data-cy="bd-ut-a-star"]').attributes('aria-pressed')).toBe('true')
      expect(first.wrapper.find('[data-cy="bd-ut-a-fav-#123abc"]').exists()).toBe(true)
      // Opening the other selector shows the same favorite (shared store).
      await second.wrapper.find('[data-cy="bd-ut-b-trigger"]').trigger('click')
      const fav = second.wrapper.find('[data-cy="bd-ut-b-fav-#123abc"]')
      expect(fav.exists()).toBe(true)
      // …and picking it there re-emits the color.
      await fav.trigger('click')
      expect(second.wrapper.emitted('custom')).toContainEqual(['#123abc'])
      // Opening B closed A (single popover): reopen A to unstar.
      await second.wrapper.find('[data-cy="bd-ut-b-popover"]').trigger('keydown.esc')
      await first.wrapper.find('[data-cy="bd-ut-a-trigger"]').trigger('click')
      // Unstarring removes it everywhere.
      await first.wrapper.find('[data-cy="bd-ut-a-star"]').trigger('click')
      expect(first.wrapper.find('[data-cy="bd-ut-a-fav-#123abc"]').exists()).toBe(false)
      expect(second.wrapper.find('[data-cy="bd-ut-b-fav-#123abc"]').exists()).toBe(false)
    } finally {
      first.wrapper.unmount()
      first.host.remove()
      second.wrapper.unmount()
      second.host.remove()
    }
  })

  it('Esc closes the popover and returns focus to the trigger', async () => {
    const { wrapper, host } = mountRow()
    try {
      const trigger = wrapper.find('[data-cy="bd-ut-trigger"]')
      await trigger.trigger('click')
      expect(wrapper.find('[data-cy="bd-ut-popover"]').exists()).toBe(true)
      await wrapper.find('[data-cy="bd-ut-popover"]').trigger('keydown.esc')
      expect(wrapper.find('[data-cy="bd-ut-popover"]').exists()).toBe(false)
      expect(document.activeElement).toBe(trigger.element)
    } finally {
      wrapper.unmount()
      host.remove()
    }
  })

  it('opening one picker closes the other (single popover on screen)', async () => {
    const first = mountRow({}, 'bd-ut-a')
    const second = mountRow({}, 'bd-ut-b')
    try {
      await first.wrapper.find('[data-cy="bd-ut-a-trigger"]').trigger('click')
      expect(first.wrapper.find('[data-cy="bd-ut-a-popover"]').exists()).toBe(true)
      await second.wrapper.find('[data-cy="bd-ut-b-trigger"]').trigger('click')
      expect(first.wrapper.find('[data-cy="bd-ut-a-popover"]').exists()).toBe(false)
      expect(second.wrapper.find('[data-cy="bd-ut-b-popover"]').exists()).toBe(true)
    } finally {
      first.wrapper.unmount()
      first.host.remove()
      second.wrapper.unmount()
      second.host.remove()
    }
  })
})
