import { describe, expect, test } from 'bun:test';
import { RtcManager, buildTurnCreds } from './rtc';

describe('rtc turn creds', () => {
  test('returns null without TURN_SECRET', () => {
    expect(buildTurnCreds('ab'.repeat(32), Date.now(), {} as NodeJS.ProcessEnv)).toBeNull();
  });

  test('generates exp username + hmac with secret', () => {
    const creds = buildTurnCreds('ab'.repeat(32), 1_000_000, {
      TURN_SECRET: 's3cr3t',
      TURN_URLS: 'turn:a.example:3478, turn:b.example:3478',
    } as NodeJS.ProcessEnv);
    expect(creds).not.toBeNull();
    expect(creds!.urls).toEqual(['turn:a.example:3478', 'turn:b.example:3478']);
    expect(creds!.username).toMatch(/^\d+:/);
    expect(creds!.credential.length).toBeGreaterThan(10);
  });
});

type MockDc = {
  sent: string[];
  send(payload: string): void;
  close(): void;
};

type MockEntry = {
  pc: { close(): void };
  dc: MockDc | null;
  bridgeId: string;
  sessionToken: string | null;
  rtcClientId: string | null;
  closed: boolean;
};

function makeDc(): MockDc {
  return {
    sent: [],
    send(payload: string) {
      this.sent.push(String(payload));
    },
    close() {},
  };
}

function makeEntry(overrides: Partial<MockEntry> = {}): { entry: MockEntry; dc: MockDc } {
  const dc = makeDc();
  return {
    dc,
    entry: {
      pc: { close() {} },
      dc,
      bridgeId: 'mock-bridge',
      sessionToken: null,
      rtcClientId: null,
      closed: false,
      ...overrides,
    },
  };
}

function makeMgr(opts: {
  session?: { exp?: number; revoked?: boolean } | null;
  handleApi?: (req: Request) => Promise<Response>;
  broadcastCalls?: unknown[][];
  tunnelCalls?: { created: string[]; messages: Array<{ id: string; text: string }> };
} = {}) {
  const apiCalls: string[] = [];
  const broadcastCalls: unknown[][] = opts.broadcastCalls ?? [];
  const tunnelCalls = opts.tunnelCalls ?? { created: [], messages: [] };
  const mgr = new RtcManager({
    handleApi:
      opts.handleApi ??
      (async (req: Request) => {
        apiCalls.push(`${req.method} ${new URL(req.url).pathname}`);
        return Response.json({ ok: true, via: 'rtc' });
      }),
    wsManager: {
      createTunnelClient: (id: string, _send: (text: string) => void) => {
        tunnelCalls.created.push(id);
        return id;
      },
      removeTunnelClient: (_id: string) => {},
      handleTunnelMessage: (id: string, text: string) => {
        tunnelCalls.messages.push({ id, text });
      },
      broadcast: (...args: unknown[]) => {
        broadcastCalls.push(args);
      },
    } as unknown as null,
    db: {
      getSetting: (k: string) =>
        k.startsWith('remote.ui.session.')
          ? opts.session === undefined
            ? JSON.stringify({ exp: Date.now() + 3600_000 })
            : opts.session === null
              ? null
              : JSON.stringify(opts.session)
          : null,
    },
  });
  const onDcMessage = (entry: MockEntry, text: string): Promise<void> =>
    (mgr as unknown as { onDcMessage(e: unknown, t: string): Promise<void> }).onDcMessage(entry, text);
  return { mgr, apiCalls, broadcastCalls, tunnelCalls, onDcMessage };
}

describe('rtc datachannel logic (mocked transport, no ICE)', () => {
  const TOKEN = 'ab'.repeat(32);

  test('hello with valid session replies welcome and broadcasts rtc-connected', async () => {
    const { broadcastCalls, onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry();
    await onDcMessage(entry, JSON.stringify({ t: 'hello', sessionToken: TOKEN }));
    expect(entry.sessionToken).toBe(TOKEN);
    expect(dc.sent.some((m) => m.includes('"welcome"'))).toBe(true);
    expect(broadcastCalls.some((a) => a[0] === 'remote.rtc-connected')).toBe(true);
  });

  test('hello with malformed token replies bye bad-token', async () => {
    const { onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry();
    await onDcMessage(entry, JSON.stringify({ t: 'hello', sessionToken: 'not-hex' }));
    expect(entry.sessionToken).toBeNull();
    expect(dc.sent.some((m) => m.includes('bad-token'))).toBe(true);
  });

  test('hello with unknown session replies bye unknown', async () => {
    const { onDcMessage } = makeMgr({ session: null });
    const { entry, dc } = makeEntry();
    await onDcMessage(entry, JSON.stringify({ t: 'hello', sessionToken: TOKEN }));
    expect(dc.sent.some((m) => m.includes('"unknown"'))).toBe(true);
  });

  test('hello with expired session replies bye expired', async () => {
    const { onDcMessage } = makeMgr({ session: { exp: Date.now() - 1000 } });
    const { entry, dc } = makeEntry();
    await onDcMessage(entry, JSON.stringify({ t: 'hello', sessionToken: TOKEN }));
    expect(dc.sent.some((m) => m.includes('"expired"'))).toBe(true);
  });

  test('message before hello is rejected with hello-required', async () => {
    const { onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry();
    await onDcMessage(entry, JSON.stringify({ t: 'api-req', id: 'req-0', method: 'GET', path: '/api/v1/profiles' }));
    expect(dc.sent.some((m) => m.includes('hello-required'))).toBe(true);
  });

  test('ping replies pong', async () => {
    const { onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry({ sessionToken: TOKEN });
    await onDcMessage(entry, JSON.stringify({ t: 'ping' }));
    expect(dc.sent.some((m) => m.includes('"pong"'))).toBe(true);
  });

  test('api-req after hello returns api-res via handleApi', async () => {
    const { apiCalls, onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry();
    await onDcMessage(entry, JSON.stringify({ t: 'hello', sessionToken: TOKEN }));
    await onDcMessage(entry, JSON.stringify({ t: 'api-req', id: 'req-1', method: 'GET', path: '/api/v1/profiles', headers: {} }));
    expect(apiCalls).toContain('GET /api/v1/profiles');
    expect(dc.sent.some((m) => m.includes('req-1') && m.includes('api-res'))).toBe(true);
  });

  test('api-req with disallowed method returns 405', async () => {
    const { onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry({ sessionToken: TOKEN });
    await onDcMessage(entry, JSON.stringify({ t: 'api-req', id: 'req-2', method: 'TRACE', path: '/' }));
    const res = dc.sent.map((s) => JSON.parse(s)).find((m) => m.id === 'req-2');
    expect(res?.status).toBe(405);
  });

  test('api-req to webhooks path returns 403', async () => {
    const { onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry({ sessionToken: TOKEN });
    await onDcMessage(entry, JSON.stringify({ t: 'api-req', id: 'req-3', method: 'GET', path: '/api/v1/webhooks' }));
    const res = dc.sent.map((s) => JSON.parse(s)).find((m) => m.id === 'req-3');
    expect(res?.status).toBe(403);
  });

  test('sub creates a tunnel client and replies subbed', async () => {
    const { tunnelCalls, onDcMessage } = makeMgr();
    const { entry, dc } = makeEntry({ sessionToken: TOKEN });
    await onDcMessage(entry, JSON.stringify({ t: 'sub', topics: ['buttons'] }));
    expect(entry.rtcClientId).toBe('rtc:mock-bridge');
    expect(tunnelCalls.created).toContain('rtc:mock-bridge');
    expect(tunnelCalls.messages.some((m) => m.text.includes('buttons'))).toBe(true);
    expect(dc.sent.some((m) => m.includes('"subbed"'))).toBe(true);
  });

  test('closeBySessionToken closes only matching peers', () => {
    const { mgr } = makeMgr();
    const peers = (mgr as unknown as { peers: Map<string, MockEntry> }).peers;
    const a = makeEntry({ bridgeId: 'a', sessionToken: TOKEN }).entry;
    const b = makeEntry({ bridgeId: 'b', sessionToken: 'cd'.repeat(32) }).entry;
    peers.set('a', a);
    peers.set('b', b);
    expect(mgr.closeBySessionToken(TOKEN)).toBe(1);
    expect(peers.has('a')).toBe(false);
    expect(peers.has('b')).toBe(true);
    mgr.closeAll();
  });
});

async function loopbackUdpAvailable(timeoutMs = 2000): Promise<boolean> {
  const dgram = await import('node:dgram');
  return new Promise((resolve) => {
    let settled = false;
    let a: ReturnType<typeof dgram.createSocket> | null = null;
    let b: ReturnType<typeof dgram.createSocket> | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        a?.close();
      } catch {
        /* noop */
      }
      try {
        b?.close();
      } catch {
        /* noop */
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      a = dgram.createSocket('udp4');
      b = dgram.createSocket('udp4');
      a.on('error', () => finish(false));
      b.on('error', () => finish(false));
      // Ping-pong proves bidirectional loopback UDP. Note: the sender must
      // be explicitly bound too — an unbound sender silently drops on some
      // platforms (observed on Bun/Windows), which is not an environment ban.
      a.on('message', () => finish(true));
      b.on('message', (_msg, rinfo) => {
        b!.send(Buffer.from('bundeck-rtc-pong'), rinfo.port, rinfo.address, (err) => {
          if (err) finish(false);
        });
      });
      a.bind(0, '127.0.0.1', () => {
        b!.bind(0, '127.0.0.1', () => {
          const port = (b!.address() as { port: number }).port;
          a!.send(Buffer.from('bundeck-rtc-ping'), port, '127.0.0.1', (err) => {
            if (err) finish(false);
          });
        });
      });
    } catch {
      finish(false);
    }
  });
}

function sdpCandidateLines(sdp: string): string[] {
  return sdp
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('a=candidate:'));
}

async function waitFor(cond: () => boolean, timeoutMs: number, stepMs = 50): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (cond()) return true;
    if (Date.now() - start >= timeoutMs) return cond();
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

describe('rtc p2p werift (loopback ICE)', () => {
  test('offer browser-mock → answer daemon + DataChannel hello/api', async () => {
    // Real ICE needs UDP loopback. If the sandbox blocks even 127.0.0.1/UDP,
    // werift can never connect: skip loudly instead of timing out opaquely.
    // Tracked: follow-up to PR #55 (same 15s "browser dc open timeout" in CI);
    // hello/api logic stays covered by the mocked-transport suite above.
    if (!(await loopbackUdpAvailable())) {
      console.warn(
        '[rtc-p2p] SKIP: loopback UDP (127.0.0.1) unavailable in this sandbox, ' +
          'real-ICE coverage deferred. Reason code: RTC_P2P_UNAVAILABLE=loopback-udp-blocked.',
      );
      return;
    }

    const { RTCPeerConnection } = await import('werift');

    // Hermetic: no STUN anywhere. werift falls back to a built-in public STUN
    // server even with iceServers: [] unless iceUseDefaultStunServer is false
    // (that hidden dependency cost ~5s locally and stalls in CI), and it
    // excludes loopback host candidates unless explicitly added.
    const prevStun = process.env.RTC_STUN_URLS;
    const prevHosts = process.env.RTC_ICE_ADDITIONAL_HOSTS;
    process.env.RTC_STUN_URLS = '';
    process.env.RTC_ICE_ADDITIONAL_HOSTS = '127.0.0.1';
    const t0 = Date.now();
    let browser: unknown = null;
    const mgrRef: { current: RtcManager | null } = { current: null };
    try {
      const apiCalls: string[] = [];
      const mgr = new RtcManager({
        handleApi: async (req: Request) => {
          apiCalls.push(`${req.method} ${new URL(req.url).pathname}`);
          return Response.json({ ok: true, via: 'rtc' });
        },
        wsManager: null,
        db: { getSetting: (k: string) => (k.startsWith('remote.ui.session.') ? JSON.stringify({ exp: Date.now() + 3600_000 }) : null) },
      });
      mgrRef.current = mgr;

      const rtcConfig = {
        iceServers: [],
        iceUseDefaultStunServer: false,
        iceAdditionalHostAddresses: ['127.0.0.1'],
      };
      const pc = new RTCPeerConnection(rtcConfig);
      browser = pc;
      const dcBrowser = pc.createDataChannel('bundeck-rpc', { ordered: true });
      const browserOpen = new Promise<void>((resolve, reject) => {
        const to = setTimeout(() => {
          let offerCount = -1;
          let answerCount = -1;
          try {
            const ld = pc.localDescription as unknown as string | { sdp?: string };
            const sdp = typeof ld === 'string' ? ld : (ld?.sdp ?? '');
            offerCount = sdpCandidateLines(sdp).length;
          } catch {
            /* best effort */
          }
          reject(
            new Error(
              `browser dc open timeout (connectionState=${pc.connectionState} ` +
                `iceGathering=${pc.iceGatheringState} offerCandidates=${offerCount} ` +
                `answerCandidates=${answerCount} — expected loopback host candidates on both sides)`,
            ),
          );
        }, 15000);
        const check = (s: unknown) => {
          const st = Array.isArray(s) ? (s[0] as string) : (s as string);
          if (st === 'open') {
            clearTimeout(to);
            resolve();
          }
        };
        try {
          (dcBrowser as unknown as { stateChange: { subscribe: (fn: (s: unknown) => void) => void } }).stateChange.subscribe(check);
        } catch {
          /* noop */
        }
        try {
          if ((dcBrowser as unknown as { readyState?: string }).readyState === 'open') {
            clearTimeout(to);
            resolve();
          }
        } catch {
          /* noop */
        }
      });
      const browserMsgs: string[] = [];
      (dcBrowser as unknown as { onMessage: { subscribe: (fn: (v: unknown) => void) => void } }).onMessage.subscribe((raw: unknown) => {
        const v = Array.isArray(raw) ? raw[0] : raw;
        browserMsgs.push(String(v));
      });

      // Non-trickle handshake: wait for the offerer gathering to complete so
      // the offer SDP already carries its host candidates.
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if ((pc.iceGatheringState as string) !== 'complete') {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 8000);
          try {
            pc.iceGatheringStateChange.subscribe((s: unknown) => {
              const st = (Array.isArray(s) ? s[0] : s) as string;
              if (st === 'complete') {
                clearTimeout(timer);
                resolve();
              }
            });
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }
      const local = pc.localDescription as unknown as string | { sdp?: string };
      const offerSdp = typeof local === 'string' ? local : ((local as { sdp?: string })?.sdp ?? offer.sdp);
      const res = await mgr.handleOffer('bridge-test-1', offerSdp);
      expect('sdp' in res).toBe(true);
      const answerSdp = (res as { sdp: string }).sdp;
      expect(sdpCandidateLines(answerSdp).length).toBeGreaterThan(0);
      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp } as never);

      await browserOpen;
      console.log(`[rtc-p2p] DataChannel open in ${Date.now() - t0}ms (loopback, hermetic)`);

      // hello → welcome
      dcBrowser.send(JSON.stringify({ t: 'hello', sessionToken: 'ab'.repeat(32) }));
      expect(await waitFor(() => browserMsgs.some((m) => m.includes('"welcome"')), 5000)).toBe(true);

      // api-req → api-res
      dcBrowser.send(JSON.stringify({ t: 'api-req', id: 'req-1', method: 'GET', path: '/api/v1/profiles', headers: {} }));
      expect(await waitFor(() => apiCalls.includes('GET /api/v1/profiles'), 5000)).toBe(true);
      expect(browserMsgs.some((m) => m.includes('req-1') && m.includes('api-res'))).toBe(true);
    } finally {
      if (prevStun === undefined) delete process.env.RTC_STUN_URLS;
      else process.env.RTC_STUN_URLS = prevStun;
      if (prevHosts === undefined) delete process.env.RTC_ICE_ADDITIONAL_HOSTS;
      else process.env.RTC_ICE_ADDITIONAL_HOSTS = prevHosts;
      try {
        mgrRef.current?.close('bridge-test-1');
      } catch {
        /* noop */
      }
      try {
        await (browser as { close?: () => Promise<void> } | null)?.close?.();
      } catch {
        /* noop */
      }
    }
  }, 30000);
});
