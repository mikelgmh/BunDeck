import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import GitDeckControl from '../components/bundeck/widgets/GitDeckControl.vue'
import { executeWidgetAction } from '../composables/useWidgetAction'
import { useI18nStore } from '../composables/useI18n'

vi.mock('../composables/useWidgetAction', () => ({
  executeWidgetAction: vi.fn(),
}))

const runAction = vi.mocked(executeWidgetAction)
const props = (parameters: Record<string, any> = {}) => ({
  action: { type: 'git-deck.status', parameters },
  apiBase: 'http://localhost:3001',
})

describe('GitDeckControl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    useI18nStore().setLocale('en')
  })

  it('shows branch plus dirty state and diff summary', async () => {
    runAction.mockResolvedValue({
      branch: 'develop', dirty: true, diffSummary: '2 files +10 -3',
      staged: 1, unstaged: 1, untracked: 0, ahead: 1, behind: 0,
      files: [{ path: 'src/a.ts', staged: true, unstaged: false }],
    })
    const wrapper = mount(GitDeckControl, { props: props({ repoPath: 'C:/r' }) })
    await flushPromises()
    expect(wrapper.text()).toContain('develop')
    expect(wrapper.text()).toContain('Dirty')
    expect(wrapper.text()).toContain('2 files +10 -3')
    expect(wrapper.find('[data-cy="widget-git-deck"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('opens the commit dialog and commits through the action API', async () => {
    runAction.mockImplementation(async (_base, type) => {
      if (type === 'git-deck.status') {
        return { branch: 'main', dirty: true, diffSummary: '1 file +5', files: [], ahead: 0, behind: 0 }
      }
      return { committed: true }
    })
    const wrapper = mount(GitDeckControl, { props: props({ repoPath: 'C:/r' }) })
    await flushPromises()
    await wrapper.get('[data-cy="git-commit-open"]').trigger('click')
    expect(wrapper.find('[data-cy="git-commit-dialog"]').exists()).toBe(true)
    await wrapper.get('[data-cy="git-commit-message"]').setValue('feat: add search')
    await wrapper.get('[data-cy="git-commit-dialog"]').trigger('submit')
    await flushPromises()
    expect(runAction).toHaveBeenCalledWith('http://localhost:3001', 'git-deck.commit', {
      repoPath: 'C:/r', message: 'feat: add search',
    })
    wrapper.unmount()
  })

  it('pushes and pulls through the widget actions', async () => {
    runAction.mockResolvedValue({ branch: 'main', dirty: false, diffSummary: 'clean', files: [], ahead: 0, behind: 0 })
    const wrapper = mount(GitDeckControl, { props: props({ repoPath: 'C:/r' }) })
    await flushPromises()
    await wrapper.get('[data-cy="git-push"]').trigger('click')
    await flushPromises()
    expect(runAction).toHaveBeenCalledWith('http://localhost:3001', 'git-deck.push', { repoPath: 'C:/r' })
    await wrapper.get('[data-cy="git-pull"]').trigger('click')
    await flushPromises()
    expect(runAction).toHaveBeenCalledWith('http://localhost:3001', 'git-deck.pull', { repoPath: 'C:/r' })
    wrapper.unmount()
  })

  it('uses Spanish copy when the app locale is Spanish', async () => {
    useI18nStore().setLocale('es')
    runAction.mockResolvedValue({ branch: 'develop', dirty: false, diffSummary: 'clean', files: [], ahead: 0, behind: 0 })
    const wrapper = mount(GitDeckControl, { props: props({ repoPath: 'C:/r' }) })
    await flushPromises()
    expect(wrapper.text()).toContain('Limpio')
    wrapper.unmount()
  })

  it('asks for configuration without repoPath', async () => {
    runAction.mockRejectedValue(new Error('No repo configured'))
    const wrapper = mount(GitDeckControl, { props: props({}) })
    await flushPromises()
    expect(wrapper.find('[data-cy="bd-needs-config"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
