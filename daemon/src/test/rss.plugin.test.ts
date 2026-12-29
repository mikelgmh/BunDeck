/**
 * rss.plugin.test.ts — RSS/Atom feeds:
 * minimal parser fixtures (RSS + Atom, CDATA, escaped entities,
 * RFC822/ISO dates, invalid XML) and handlers with stubbed fetch.
 * Never touches the real network or the user's data dir.
 */
import { describe, it, expect, afterEach, beforeAll, beforeEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-rss-test-'));
process.env.BUNDECK_DATA_DIR = TMP;
fs.mkdirSync(path.join(TMP, 'plugins'), { recursive: true });

import { initDatabase } from '../db';
import { getNativeManifests } from '../plugins/index';
import { validateManifest } from '../plugin-system/validator';
import { resetVariableStore, getVariableStore } from '../variables/store';

import {
    RssPlugin,
    normalizeFeeds,
    rssVarNames,
    decodeEntities,
    xmlInnerText,
    parseFeed,
} from '../plugins/rss.plugin';

function memContext(settings: Record<string, string> = {}) {
    const store = new Map<string, string>(Object.entries(settings));
    const logs: Array<{ level: string; message: string }> = [];
    return {
        store,
        logs,
        log: (level: string, message: string) => { logs.push({ level, message }); },
        getSetting: (k: string) => store.get(k) ?? null,
        setSetting: (k: string, v: string) => { store.set(k, v); },
        deleteSetting: (k: string) => { store.delete(k); },
    };
}

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

beforeAll(async () => {
    process.env.BUNDECK_DATA_DIR = TMP;
    try { await initDatabase(); } catch { /* suite already booted */ }
});

beforeEach(() => {
    try { resetVariableStore(); } catch { /* shared mock */ }
});

function stubFetch(handler: (url: string, init: any) => { status: number; text?: string }) {
    const seen: Array<{ url: string; init: any }> = [];
    (globalThis as any).fetch = async (url: string, init: any) => {
        seen.push({ url, init });
        const res = handler(url, init);
        return new Response(res.text ?? '', { status: res.status, headers: { 'Content-Type': 'application/xml' } });
    };
    return seen;
}

const FEEDS = JSON.stringify([
    { name: 'tech-news', url: 'https://example.com/feed.xml', intervalSec: 900 },
    { name: 'broken', url: 'https://example.com/broken.xml', intervalSec: 900 },
]);

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Example News</title><link>https://example.com/</link>
<item>
  <title><![CDATA[Release 1.0 &amp; notes]]></title>
  <link>https://example.com/release-1</link>
  <pubDate>Mon, 29 Dec 2025 10:00:00 GMT</pubDate>
  <description>&lt;p&gt;First &amp;amp; foremost&lt;/p&gt;</description>
</item>
<item>
  <title>Second &quot;story&quot; &#8212; updated</title>
  <link>https://example.com/second</link>
  <pubDate>Sun, 28 Dec 2025 09:30:00 +0100</pubDate>
  <description>Plain summary</description>
</item>
</channel></rss>`;

const ATOM_XML = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>Atom Example</title>
<entry>
  <title>Atom post</title>
  <link rel="self" href="https://example.com/feed.atom"/>
  <link rel="alternate" href="https://example.com/atom-post"/>
  <published>2025-12-29T11:00:00Z</published>
  <summary>Atom &lt;summary&gt; text</summary>
</entry>
<entry>
  <title><![CDATA[Second <b>atom</b>]]></title>
  <link href="https://example.com/atom-2"/>
  <updated>2025-12-28T08:00:00+01:00</updated>
</entry>
</feed>`;

// ---------- pure helpers ----------

describe('rss: pure helpers', () => {
    it('normalizes feeds, variables and names', () => {
        const feeds = normalizeFeeds(FEEDS);
        expect(feeds).toHaveLength(2);
        expect(feeds[0]).toMatchObject({ name: 'tech-news', intervalSec: 900 });
        expect(normalizeFeeds([{ name: 'bad name!', url: 'https://x.example/f' }])).toEqual([]);
        expect(normalizeFeeds([{ name: 'ok', url: 'ftp://x.example/f' }])).toEqual([]);
        expect(normalizeFeeds('nope')).toEqual([]);
        expect(rssVarNames('tech-news')).toEqual({ count: 'rss_tech_news_count', latestTitle: 'rss_tech_news_latestTitle' });
        expect(rssVarNames('tech-news').latestTitle.length).toBeLessThanOrEqual(40);
    });

    it('decodes entities and unwraps CDATA raw', () => {
        expect(decodeEntities('a &amp; b &lt;x&gt; &#65; &#x42; &unknown;')).toBe('a & b <x> A B &unknown;');
        expect(xmlInnerText('<![CDATA[a &amp; <b>raw</b>]]>')).toBe('a &amp; <b>raw</b>');
        expect(xmlInnerText('x <b>y</b>  z')).toBe('x y z');
    });
});

// ---------- parser fixtures ----------

describe('rss: parser', () => {
    it('parses RSS 2.0 with CDATA, entities and RFC822 dates', () => {
        const items = parseFeed(RSS_XML);
        expect(items).toHaveLength(2);
        expect(items[0].title).toBe('Release 1.0 &amp; notes');
        expect(items[0].link).toBe('https://example.com/release-1');
        expect(items[0].date).toBe('2025-12-29T10:00:00.000Z');
        expect(items[0].summary).toBe('First &amp; foremost');
        expect(items[1].title).toBe('Second "story" — updated');
        expect(items[1].dateRaw).toContain('28 Dec 2025');
        expect(items[1].date).not.toBeNull();
    });

    it('parses Atom entries with alternate link and ISO dates', () => {
        const items = parseFeed(ATOM_XML);
        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({ title: 'Atom post', link: 'https://example.com/atom-post', date: '2025-12-29T11:00:00.000Z' });
        expect(items[0].summary).toBe('Atom text');
        expect(items[1].title).toBe('Second <b>atom</b>');
        expect(items[1].link).toBe('https://example.com/atom-2');
    });

    it('caps items and rejects non-feed XML', () => {
        expect(parseFeed(RSS_XML, 1)).toHaveLength(1);
        expect(() => parseFeed('<html><body>not a feed</body></html>')).toThrow(/no parece un feed/i);
        expect(() => parseFeed('')).toThrow(/no parece un feed/i);
        expect(parseFeed('<rss version="2.0"><channel><title>Empty</title></channel></rss>')).toEqual([]);
    });
});

// ---------- registration ----------

describe('rss: registration', () => {
    it('manifest is registered, valid and declares the list widget', () => {
        const manifests = getNativeManifests() as any[];
        expect(manifests.map((m) => m.id)).toContain('rss');
        const manifest = manifests.find((m) => m.id === 'rss');
        expect(validateManifest(manifest).errors).toEqual([]);
        expect(manifest.widgets[0]).toMatchObject({ kind: 'list', sourceAction: 'latest' });
        const plugin = new RssPlugin(memContext());
        const handlers = plugin.getActionHandlers();
        for (const a of ['refresh', 'latest', 'feed-list']) expect(handlers.has(a)).toBe(true);
        expect(() => plugin.dispose()).not.toThrow();
    });

    it('without settings the error is actionable', async () => {
        const plugin = new RssPlugin(memContext());
        stubFetch(() => ({ status: 200, text: RSS_XML }));
        await expect(plugin.getActionHandlers().get('refresh')!({}, {}))
            .rejects.toThrow(/feeds.*ajustes del plugin RSS/i);
    });
});

// ---------- actions ----------

describe('rss: actions', () => {
    it('refresh publishes variables and latest serves items', async () => {
        const plugin = new RssPlugin(memContext({ feeds: FEEDS }));
        stubFetch((url) => url.includes('broken')
            ? { status: 200, text: '<html>nope</html>' }
            : { status: 200, text: RSS_XML });
        const res = await plugin.getActionHandlers().get('refresh')!({ feed: 'tech-news' }, {});
        expect(res).toMatchObject({ success: true, state: 'ok' });
        expect(res.feeds[0]).toMatchObject({ name: 'tech-news', ok: true, count: 2 });
        expect(getVariableStore().get('rss_tech_news_count')?.value).toBe(2);
        expect(getVariableStore().get('rss_tech_news_latestTitle')?.value).toBe('Release 1.0 &amp; notes');

        const latest = await plugin.getActionHandlers().get('latest')!({ feed: 'tech-news', count: 1 }, {});
        expect(latest.count).toBe(1);
        expect(latest.items[0].title).toBe('Release 1.0 &amp; notes');
        expect(latest.widget).toMatchObject({ kind: 'list', label: 'tech-news' });
        expect(latest.widget.items[0]).toMatchObject({ url: 'https://example.com/release-1' });
    });

    it('invalid XML is a per-feed error and does not crash other feeds', async () => {
        const plugin = new RssPlugin(memContext({ feeds: FEEDS }));
        stubFetch((url) => url.includes('broken')
            ? { status: 200, text: '<html>nope</html>' }
            : { status: 200, text: RSS_XML });
        const res = await plugin.getActionHandlers().get('refresh')!({}, {});
        expect(res.success).toBe(true);
        const byName = Object.fromEntries(res.feeds.map((f: any) => [f.name, f]));
        expect(byName['tech-news'].ok).toBe(true);
        expect(byName['broken'].ok).toBe(false);
        expect(byName['broken'].error).toMatch(/no parece un feed/i);
        // The healthy feed still published its variables.
        expect(getVariableStore().get('rss_tech_news_count')?.value).toBe(2);
        expect(getVariableStore().get('rss_broken_count')).toBeNull();
    });

    it('latest lazily fetches a never-refreshed feed; feed-list feeds the picker', async () => {
        const plugin = new RssPlugin(memContext({ feeds: FEEDS }));
        stubFetch(() => ({ status: 200, text: RSS_XML }));
        const latest = await plugin.getActionHandlers().get('latest')!({ feed: 'tech-news' }, {});
        expect(latest.count).toBe(2);
        const list = await plugin.getActionHandlers().get('feed-list')!({}, {});
        expect(list.options.map((o: any) => o.value)).toEqual(['tech-news', 'broken']);
    });

    it('refresh without feed only re-fetches due feeds', async () => {
        let now = 0;
        const plugin = new RssPlugin(memContext({ feeds: FEEDS }), { now: () => now });
        const seen = stubFetch(() => ({ status: 200, text: RSS_XML }));
        await plugin.getActionHandlers().get('refresh')!({}, {});
        const first = seen.length;
        expect(first).toBe(2);
        now = 60_000; // 1 min < intervalSec 900
        const res = await plugin.getActionHandlers().get('refresh')!({}, {});
        expect(res.feeds).toHaveLength(0);
        expect(seen.length).toBe(first);
        now = 901_000;
        await plugin.getActionHandlers().get('refresh')!({}, {});
        expect(seen.length).toBeGreaterThan(first);
    });

    it('network failure keeps previous items and reports per-feed error', async () => {
        const plugin = new RssPlugin(memContext({ feeds: FEEDS }));
        stubFetch(() => ({ status: 200, text: RSS_XML }));
        await plugin.getActionHandlers().get('refresh')!({ feed: 'tech-news' }, {});
        (globalThis as any).fetch = async () => { throw new Error('fetch failed'); };
        const res = await plugin.getActionHandlers().get('refresh')!({ feed: 'tech-news' }, {});
        expect(res.feeds[0]).toMatchObject({ ok: false, count: 2 });
        expect(getVariableStore().get('rss_tech_news_count')?.value).toBe(2);
        const latest = await plugin.getActionHandlers().get('latest')!({ feed: 'tech-news' }, {});
        expect(latest.count).toBe(2);
        expect(latest.error).toBeDefined();
    });

    it('unknown feed error lists configured feeds', async () => {
        const plugin = new RssPlugin(memContext({ feeds: FEEDS }));
        stubFetch(() => ({ status: 200, text: RSS_XML }));
        await expect(plugin.getActionHandlers().get('latest')!({ feed: 'nope' }, {}))
            .rejects.toThrow(/tech-news.*broken/);
    });
});
