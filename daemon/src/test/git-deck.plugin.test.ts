import { describe, it, expect } from 'bun:test'
import {
    GitDeckPlugin,
    parseAheadBehind,
    parseShortstat,
    parseStatusPorcelain,
    requireRepoPath,
    validateBranchName,
    validateCommitMessage,
} from '../plugins/git-deck.plugin'

const ctx: any = { log: () => {} }

function pluginWithRun(script: Record<string, { stdout?: string; stderr?: string; exitCode?: number }>) {
    const seen: string[][] = []
    const plugin: any = new GitDeckPlugin(ctx)
    plugin.run = async (cmd: string[]) => {
        seen.push(cmd)
        const key = cmd.join(' ')
        for (const [needle, res] of Object.entries(script)) {
            if (key.includes(needle)) {
                const exitCode = res.exitCode ?? 0
                if (exitCode !== 0) return { stdout: res.stdout ?? '', stderr: res.stderr ?? 'boom', exitCode }
                return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', exitCode: 0 }
            }
        }
        return { stdout: '', stderr: '', exitCode: 0 }
    }
    return { plugin, seen }
}

function statusScript(branch = 'develop', porcelain = ' M src/a.ts\n?? new.txt\n') {
    return {
        'rev-parse --is-inside-work-tree': { stdout: 'true\n' },
        'branch --show-current': { stdout: `${branch}\n` },
        'rev-parse --short HEAD': { stdout: 'abc1234\n' },
        'status --porcelain': { stdout: porcelain },
        'diff --shortstat': { stdout: ' 2 files changed, 10 insertions(+), 3 deletions(-)\n' },
        'rev-list --left-right --count': { stdout: '1\t2\n' },
    }
}

describe('git-deck pure helpers', () => {
    it('requires repoPath', () => {
        expect(requireRepoPath({ repoPath: ' C:/r ' })).toBe('C:/r')
        expect(requireRepoPath({}, ' C:/d ')).toBe('C:/d')
        expect(() => requireRepoPath({})).toThrow(/repoPath/i)
        expect(() => requireRepoPath({ repoPath: '  ' })).toThrow(/repoPath/i)
    })

    it('validates branch names', () => {
        expect(validateBranchName('develop')).toBe('develop')
        expect(validateBranchName('feature/gaps-gitdeck')).toBe('feature/gaps-gitdeck')
        expect(() => validateBranchName('')).toThrow(/branch/i)
        expect(() => validateBranchName('has space')).toThrow(/Invalid branch/i)
        expect(() => validateBranchName('a..b')).toThrow(/Invalid branch/i)
        expect(() => validateBranchName('-lead')).toThrow(/Invalid branch/i)
    })

    it('validates commit messages', () => {
        expect(validateCommitMessage('feat: x')).toBe('feat: x')
        expect(() => validateCommitMessage('  ')).toThrow(/message/i)
        expect(() => validateCommitMessage('x'.repeat(2001))).toThrow(/too long/i)
    })

    it('parses porcelain status', () => {
        const p = parseStatusPorcelain(' M src/a.ts\nA  src/b.ts\n?? new.txt\n')
        expect(p.staged).toBe(1)
        expect(p.unstaged).toBe(1)
        expect(p.untracked).toBe(1)
        expect(p.dirty).toBe(true)
        expect(p.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.ts', 'new.txt'])
        expect(parseStatusPorcelain('').dirty).toBe(false)
    })

    it('parses shortstat and ahead/behind', () => {
        expect(parseShortstat(' 2 files changed, 10 insertions(+), 3 deletions(-)\n')).toMatchObject({
            filesChanged: 2, insertions: 10, deletions: 3,
        })
        expect(parseShortstat('').summary).toBe('clean')
        expect(parseAheadBehind('1\t2\n')).toEqual({ ahead: 1, behind: 2 })
        expect(parseAheadBehind('nope')).toEqual({ ahead: 0, behind: 0 })
    })
})

describe('GitDeckPlugin manifest', () => {
    it('exposes six guided actions with full es+en i18n', () => {
        const manifest = new GitDeckPlugin(ctx).getManifest()
        expect(manifest.id).toBe('git-deck')
        expect(manifest.actions.map((a: any) => a.id).sort()).toEqual(
            ['commit', 'pull', 'push', 'stash', 'status', 'switch-branch'].sort(),
        )
        for (const a of manifest.actions) {
            expect(a.i18n.es.name).toBeTruthy()
            expect(a.i18n.en.name).toBeTruthy()
            expect(a.i18n.es.description).toBeTruthy()
            expect(a.i18n.en.description).toBeTruthy()
        }
        expect(manifest.widgets).toHaveLength(1)
        expect(manifest.widgets[0]).toMatchObject({ kind: 'text', sourceAction: 'status' })
    })

    it('registers all handlers', () => {
        const handlers = new GitDeckPlugin(ctx).getActionHandlers()
        for (const id of ['status', 'commit', 'push', 'pull', 'switch-branch', 'stash']) {
            expect(handlers.has(id)).toBe(true)
        }
    })
})

describe('GitDeckPlugin actions', () => {
    it('status returns branch plus dirty widget', async () => {
        const { plugin } = pluginWithRun(statusScript())
        const res = await plugin.getActionHandlers().get('status')!({ repoPath: 'C:/r' }, {})
        expect(res.branch).toBe('develop')
        expect(res.dirty).toBe(true)
        expect(res.state).toBe('dirty')
        expect(res.widget).toMatchObject({ kind: 'text', value: 'develop' })
        expect(res.diffSummary).toContain('2 files')
        expect(res.ahead).toBe(1)
        expect(res.behind).toBe(2)
    })

    it('status reports clean trees', async () => {
        const { plugin } = pluginWithRun(statusScript('main', ''))
        const res = await plugin.getActionHandlers().get('status')!({ repoPath: 'C:/r' }, {})
        expect(res.clean).toBe(true)
        expect(res.state).toBe('clean')
        expect(res.widget.label).toBe('clean')
    })

    it('commit stages and commits dirty trees', async () => {
        const { plugin, seen } = pluginWithRun(statusScript())
        const res = await plugin.getActionHandlers().get('commit')!({ repoPath: 'C:/r', message: 'feat: x' }, {})
        expect(res.committed).toBe(true)
        expect(res.message).toBe('feat: x')
        expect(seen.some((c) => c.join(' ').includes('add -A'))).toBe(true)
        expect(seen.some((c) => c.join(' ').includes('commit -m'))).toBe(true)
    })

    it('commit refuses clean trees', async () => {
        const { plugin } = pluginWithRun(statusScript('main', ''))
        await expect(plugin.getActionHandlers().get('commit')!({ repoPath: 'C:/r', message: 'feat: x' }, {})).rejects.toThrow(/Nothing to commit/i)
    })

    it('push and pull call the network commands', async () => {
        const push = pluginWithRun(statusScript())
        const pr = await push.plugin.getActionHandlers().get('push')!({ repoPath: 'C:/r' }, {})
        expect(pr.pushed).toBe(true)
        expect(push.seen.some((c) => c.join(' ').includes(' push'))).toBe(true)

        const pull = pluginWithRun(statusScript())
        const lr = await pull.plugin.getActionHandlers().get('pull')!({ repoPath: 'C:/r' }, {})
        expect(lr.pulled).toBe(true)
        expect(pull.seen.some((c) => c.join(' ').includes('pull --ff-only'))).toBe(true)
    })

    it('switch-branch validates and checks out', async () => {
        const { plugin, seen } = pluginWithRun(statusScript())
        const res = await plugin.getActionHandlers().get('switch-branch')!({ repoPath: 'C:/r', branch: 'develop' }, {})
        expect(res.switched).toBe(true)
        expect(seen.some((c) => c.join(' ').includes('checkout develop'))).toBe(true)
        await expect(plugin.getActionHandlers().get('switch-branch')!({ repoPath: 'C:/r', branch: 'bad name' }, {})).rejects.toThrow(/Invalid branch/i)
    })

    it('stash parks dirty trees with a default message', async () => {
        const { plugin, seen } = pluginWithRun(statusScript())
        const res = await plugin.getActionHandlers().get('stash')!({ repoPath: 'C:/r' }, {})
        expect(res.stashed).toBe(true)
        expect(res.message).toBe('bundeck stash')
        expect(seen.some((c) => c.join(' ').includes('stash push'))).toBe(true)
    })

    it('stash refuses clean trees', async () => {
        const { plugin } = pluginWithRun(statusScript('main', ''))
        await expect(plugin.getActionHandlers().get('stash')!({ repoPath: 'C:/r' }, {})).rejects.toThrow(/Nothing to stash/i)
    })

    it('reports missing git with a friendly error', async () => {
        const plugin: any = new GitDeckPlugin(ctx)
        plugin.run = async () => { throw new Error('spawn ENOENT') }
        await expect(plugin.getActionHandlers().get('status')!({ repoPath: 'C:/r' }, {})).rejects.toThrow(/Git is not available/i)
    })
})
