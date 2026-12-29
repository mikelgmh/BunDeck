/**
 * telegram-bot.plugin.test.ts — tests for the native Telegram Bot plugin.
 * No real Telegram calls: validation errors plus happy paths with a
 * stubbed fetch. Also asserts the bot token never reaches logs.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import {
    TelegramBotPlugin,
    telegramMethodFor,
    normalizeTelegramParseMode,
    buildTelegramPayload,
    telegramErrorMessage,
} from '../plugins/telegram-bot.plugin'

const noopCtx = { log: (_l: string, _m: string, _meta?: any) => {} }
const plugin = new TelegramBotPlugin(noopCtx as any)

const realFetch = globalThis.fetch
afterEach(() => {
    globalThis.fetch = realFetch
})

function stubTelegram(result: any = { ok: true, result: { message_id: 42 } }, status = 200) {
    const seen: Array<{ url: string; init: any }> = []
    globalThis.fetch = (async (url: string, init: any) => {
        seen.push({ url, init })
        return new Response(JSON.stringify(result), { status })
    }) as typeof fetch
    return seen
}

describe('TelegramBotPlugin manifest', () => {
    it('exposes a valid manifest with the send-message action', () => {
        const manifest = plugin.getManifest()
        expect(manifest.id).toBe('telegram-bot')
        expect(manifest.name).toBe('Telegram Bot')
        expect(manifest.version).toBe('1.0.0')
        expect(manifest.author).toBe('BunDeck')
        expect(manifest.permissions).toContain('network')
        expect(manifest.actions.map((a: any) => a.id)).toEqual(['send-message'])
        const action = manifest.actions[0]
        expect(action.schema?.type).toBe('object')
        expect(action.schema.required).toEqual(['text'])
        for (const [key, prop] of Object.entries<any>(action.schema.properties)) {
            expect(prop.title, `${key} needs a title`).toBeDefined()
            expect(prop.ui, `${key} needs a ui hint`).toBeDefined()
        }
    })

    it('marks the token fields as secret', () => {
        const manifest = plugin.getManifest()
        expect(manifest.settingsSchema.properties.botToken.secret).toBe(true)
        expect(manifest.actions[0].schema.properties.botToken.secret).toBe(true)
    })

    it('exposes the send-message handler', () => {
        expect([...plugin.getActionHandlers().keys()]).toEqual(['send-message'])
    })
})

describe('TelegramBotPlugin pure helpers', () => {
    it('telegramMethodFor picks sendPhoto/sendDocument/sendMessage', () => {
        expect(telegramMethodFor({})).toBe('sendMessage')
        expect(telegramMethodFor({ photo: 'https://example.com/a.jpg' })).toBe('sendPhoto')
        expect(telegramMethodFor({ document: 'file-id-123' })).toBe('sendDocument')
        expect(() => telegramMethodFor({ photo: 'a', document: 'b' })).toThrow(/either/)
    })

    it('normalizeTelegramParseMode accepts HTML/MarkdownV2 or empty', () => {
        expect(normalizeTelegramParseMode(undefined)).toBeUndefined()
        expect(normalizeTelegramParseMode('')).toBeUndefined()
        expect(normalizeTelegramParseMode('HTML')).toBe('HTML')
        expect(normalizeTelegramParseMode('MarkdownV2')).toBe('MarkdownV2')
        expect(() => normalizeTelegramParseMode('bbcode')).toThrow(/parse mode/i)
    })

    it('buildTelegramPayload builds message, photo and document bodies', () => {
        expect(buildTelegramPayload({ text: 'hi' })).toEqual({ method: 'sendMessage', body: { text: 'hi' } })
        expect(buildTelegramPayload({ text: 'look', parseMode: 'HTML' })).toEqual({
            method: 'sendMessage',
            body: { text: 'look', parse_mode: 'HTML' },
        })
        expect(buildTelegramPayload({ text: 'cap', photo: 'https://example.com/a.jpg' })).toEqual({
            method: 'sendPhoto',
            body: { photo: 'https://example.com/a.jpg', caption: 'cap' },
        })
        expect(buildTelegramPayload({ text: 'cap', document: 'file-id-1' })).toEqual({
            method: 'sendDocument',
            body: { document: 'file-id-1', caption: 'cap' },
        })
        expect(() => buildTelegramPayload({})).toThrow(/text/)
        expect(() => buildTelegramPayload({ text: '  ' })).toThrow(/text/)
        expect(() => buildTelegramPayload({ text: 'x'.repeat(5000) })).toThrow(/too long/)
        expect(() => buildTelegramPayload({ text: 'x'.repeat(2000), photo: 'u' })).toThrow(/Caption/)
    })

    it('telegramErrorMessage maps 401/404/blocked without the token', () => {
        expect(telegramErrorMessage(401, {}, 'sendMessage')).toMatch(/token/)
        expect(telegramErrorMessage(400, { description: 'Bad Request: chat not found' }, 'sendMessage')).toMatch(/chat/)
        expect(telegramErrorMessage(403, { description: 'Forbidden: bot was blocked by the user' }, 'sendMessage')).toMatch(/blocked/)
        const generic = telegramErrorMessage(500, { description: 'oops' }, 'sendPhoto')
        expect(generic).toContain('sendPhoto')
        expect(generic).not.toContain('123:ABC')
    })
})

describe('TelegramBotPlugin without credentials', () => {
    it('send-message without text fails', async () => {
        const handler = plugin.getActionHandlers().get('send-message')!
        await expect(handler({ botToken: 't', chatId: '1' }, {})).rejects.toThrow(/text/)
    })

    it('send-message without token asks for configuration', async () => {
        const handler = plugin.getActionHandlers().get('send-message')!
        await expect(handler({ chatId: '1', text: 'hi' }, {})).rejects.toThrow(/token/)
    })

    it('send-message without chat asks for it', async () => {
        const handler = plugin.getActionHandlers().get('send-message')!
        await expect(handler({ botToken: 't', text: 'hi' }, {})).rejects.toThrow(/chatId/)
    })

    it('falls back to the settings token and chat', async () => {
        const seen = stubTelegram()
        const store = new Map([['botToken', 'tok-from-settings'], ['defaultChatId', '99']])
        const p = new TelegramBotPlugin({
            log: () => {},
            getSetting: (k: string) => store.get(k) ?? null,
        } as any)
        const res = await p.getActionHandlers().get('send-message')!({ text: 'hey' }, {})
        expect(seen[0].url).toContain('/bottok-from-settings/sendMessage')
        expect(JSON.parse(seen[0].init.body)).toMatchObject({ chat_id: '99', text: 'hey' })
        expect(res).toMatchObject({ sent: true, messageId: 42, chatId: '99' })
    })
})

describe('TelegramBotPlugin with stubbed fetch', () => {
    it('posts JSON to the Bot API without logging the token', async () => {
        const logs: string[] = []
        const p = new TelegramBotPlugin({ log: (_l, m, _meta) => { logs.push(`${m} ${JSON.stringify(_meta ?? {})}`) } } as any)
        const seen = stubTelegram()
        const res = await p.getActionHandlers().get('send-message')!({ botToken: '123:SECRET-TOKEN', chatId: '7', text: 'Hello' }, {})
        expect(seen).toHaveLength(1)
        expect(seen[0].url).toBe('https://api.telegram.org/bot123:SECRET-TOKEN/sendMessage')
        expect(seen[0].init.method).toBe('POST')
        expect(seen[0].init.headers['Content-Type']).toBe('application/json')
        expect(JSON.parse(seen[0].init.body)).toEqual({ chat_id: '7', text: 'Hello' })
        expect(res).toMatchObject({ action: 'send-message', method: 'sendMessage', sent: true })
        expect(logs.join('\n')).not.toContain('SECRET-TOKEN')
        expect(logs.join('\n')).not.toContain('123:SECRET')
    })

    it('sends photos with caption and parse mode', async () => {
        const seen = stubTelegram({ ok: true, result: { message_id: 9 } })
        const res = await plugin.getActionHandlers().get('send-message')!(
            { botToken: 't', chatId: '7', text: '<b>Hi</b>', parseMode: 'HTML', photo: 'https://example.com/a.jpg' },
            {},
        )
        expect(seen[0].url.endsWith('/sendPhoto')).toBe(true)
        expect(JSON.parse(seen[0].init.body)).toEqual({
            chat_id: '7',
            photo: 'https://example.com/a.jpg',
            caption: '<b>Hi</b>',
            parse_mode: 'HTML',
        })
        expect(res).toMatchObject({ method: 'sendPhoto', messageId: 9 })
    })

    it('maps API errors to friendly messages', async () => {
        stubTelegram({ ok: false, description: 'Unauthorized' }, 401)
        await expect(
            plugin.getActionHandlers().get('send-message')!({ botToken: 'bad', chatId: '7', text: 'hi' }, {}),
        ).rejects.toThrow(/token/)
        stubTelegram({ ok: false, description: 'Bad Request: chat not found' }, 400)
        await expect(
            plugin.getActionHandlers().get('send-message')!({ botToken: 't', chatId: 'nope', text: 'hi' }, {}),
        ).rejects.toThrow(/chat/)
    })

    it('timeout surfaces as a timeout error', async () => {
        const abortErr = new Error('aborted') as any
        abortErr.name = 'AbortError'
        globalThis.fetch = ((_url: string, _init: any) => Promise.reject(abortErr)) as typeof fetch
        await expect(
            plugin.getActionHandlers().get('send-message')!({ botToken: 't', chatId: '7', text: 'hi' }, {}),
        ).rejects.toThrow(/timeout/i)
    })
})
