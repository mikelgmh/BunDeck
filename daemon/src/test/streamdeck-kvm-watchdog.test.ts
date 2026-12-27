/**
 * streamdeck-kvm-watchdog.test.ts — automatic reconnection after a KVM switch.
 *
 * Covers the fix for "PC swap with a KVM and on return it is not detected without
 * re-assigning or restarting":
 * - `hwWatchMs` (server.ts): watchdog interval with the HW connected.
 * - `checkHwPresenceAndReconnect` (driver): closes the dead handle when
 *   the USB disappears (KVM to the other PC), reopens when it returns (even if the
 *   path changed) and reopens on a dead HID with the same path.
 */

import { describe, it, expect, beforeEach } from 'bun:test';
import { hwWatchMs } from '../server';
import { streamDeckDriver } from '../hw-driver/streamdeck-driver';

function fakeDeck() {
  return {
    removeAllListeners() {},
    async close() {},
    on() {},
  };
}

describe('hw watch interval (server)', () => {
  it('por defecto 10s y override por env (>=2000)', () => {
    expect(hwWatchMs({} as NodeJS.ProcessEnv)).toBe(10_000);
    expect(hwWatchMs({ BUNDECK_HW_WATCH_MS: '5000' } as NodeJS.ProcessEnv)).toBe(5_000);
    expect(hwWatchMs({ BUNDECK_HW_WATCH_MS: '100' } as NodeJS.ProcessEnv)).toBe(10_000);
  });
});

describe('checkHwPresenceAndReconnect (driver, sin HID real)', () => {
  beforeEach(() => {
    streamDeckDriver.__resetHwPaintStateForTests();
    (streamDeckDriver as any).streamDeck = null;
    (streamDeckDriver as any).connectedDevice = null;
    (streamDeckDriver as any).hidFailCount = 0;
    (streamDeckDriver as any).hidCooldownUntil = 0;
  });

  it('sin handle y sin dispositivos → false sin lanzar', async () => {
    const origList = streamDeckDriver.listDevices.bind(streamDeckDriver);
    const origTry = streamDeckDriver.tryReconnectIfNeeded.bind(streamDeckDriver);
    (streamDeckDriver as any).listDevices = async () => [];
    (streamDeckDriver as any).tryReconnectIfNeeded = async () => false;
    try {
      expect(await streamDeckDriver.checkHwPresenceAndReconnect()).toBe(false);
    } finally {
      (streamDeckDriver as any).listDevices = origList;
      (streamDeckDriver as any).tryReconnectIfNeeded = origTry;
    }
  });

  it('con handle pero lista vacía (KVM al otro PC) → cierra y devuelve false', async () => {
    (streamDeckDriver as any).streamDeck = fakeDeck();
    (streamDeckDriver as any).connectedDevice = 'path-viejo';
    let disconnected = false;
    const origDisconnect = streamDeckDriver.disconnect.bind(streamDeckDriver);
    const origList = streamDeckDriver.listDevices.bind(streamDeckDriver);
    (streamDeckDriver as any).listDevices = async () => [];
    (streamDeckDriver as any).disconnect = async () => {
      disconnected = true;
      (streamDeckDriver as any).streamDeck = null;
      (streamDeckDriver as any).connectedDevice = null;
    };
    try {
      expect(await streamDeckDriver.checkHwPresenceAndReconnect()).toBe(false);
      expect(disconnected).toBe(true);
      expect(streamDeckDriver.isConnected()).toBe(false);
    } finally {
      (streamDeckDriver as any).listDevices = origList;
      (streamDeckDriver as any).disconnect = origDisconnect;
    }
  });

  it('path cambiado al volver del KVM → reabre sobre el nuevo path', async () => {
    (streamDeckDriver as any).streamDeck = fakeDeck();
    (streamDeckDriver as any).connectedDevice = 'path-viejo';
    const origList = streamDeckDriver.listDevices.bind(streamDeckDriver);
    const origConnect = streamDeckDriver.connect.bind(streamDeckDriver);
    const origDisconnect = streamDeckDriver.disconnect.bind(streamDeckDriver);
    let openedWith: string | undefined;
    (streamDeckDriver as any).listDevices = async () => [{ path: 'path-nuevo' }];
    (streamDeckDriver as any).disconnect = async () => {
      (streamDeckDriver as any).streamDeck = null;
      (streamDeckDriver as any).connectedDevice = null;
    };
    (streamDeckDriver as any).connect = async (p?: string) => {
      openedWith = p;
      (streamDeckDriver as any).streamDeck = fakeDeck();
      (streamDeckDriver as any).connectedDevice = p ?? 'path-nuevo';
      (streamDeckDriver as any).hidFailCount = 0;
      (streamDeckDriver as any).hidCooldownUntil = 0;
      return true;
    };
    try {
      expect(await streamDeckDriver.checkHwPresenceAndReconnect()).toBe(true);
      expect(openedWith).toBe('path-nuevo');
    } finally {
      (streamDeckDriver as any).listDevices = origList;
      (streamDeckDriver as any).connect = origConnect;
      (streamDeckDriver as any).disconnect = origDisconnect;
      (streamDeckDriver as any).streamDeck = null;
      (streamDeckDriver as any).connectedDevice = null;
    }
  });

  it('mismo path presente y HID sano → true sin reabrir', async () => {
    (streamDeckDriver as any).streamDeck = fakeDeck();
    (streamDeckDriver as any).connectedDevice = 'path-1';
    const origList = streamDeckDriver.listDevices.bind(streamDeckDriver);
    const origConnect = streamDeckDriver.connect.bind(streamDeckDriver);
    let connects = 0;
    (streamDeckDriver as any).listDevices = async () => [{ path: 'path-1' }];
    (streamDeckDriver as any).connect = async () => {
      connects += 1;
      return true;
    };
    try {
      expect(await streamDeckDriver.checkHwPresenceAndReconnect()).toBe(true);
      expect(connects).toBe(0);
    } finally {
      (streamDeckDriver as any).listDevices = origList;
      (streamDeckDriver as any).connect = origConnect;
      (streamDeckDriver as any).streamDeck = null;
      (streamDeckDriver as any).connectedDevice = null;
    }
  });

  it('mismo path pero HID muerto (2 fallos en cooldown) → reabre una vez', async () => {
    (streamDeckDriver as any).streamDeck = fakeDeck();
    (streamDeckDriver as any).connectedDevice = 'path-1';
    (streamDeckDriver as any).hidFailCount = 3;
    (streamDeckDriver as any).hidCooldownUntil = Date.now() + 10_000;
    const origList = streamDeckDriver.listDevices.bind(streamDeckDriver);
    const origConnect = streamDeckDriver.connect.bind(streamDeckDriver);
    const origDisconnect = streamDeckDriver.disconnect.bind(streamDeckDriver);
    let connects = 0;
    (streamDeckDriver as any).listDevices = async () => [{ path: 'path-1' }];
    (streamDeckDriver as any).disconnect = async () => {
      (streamDeckDriver as any).streamDeck = null;
      (streamDeckDriver as any).connectedDevice = null;
    };
    (streamDeckDriver as any).connect = async () => {
      connects += 1;
      (streamDeckDriver as any).streamDeck = fakeDeck();
      (streamDeckDriver as any).connectedDevice = 'path-1';
      (streamDeckDriver as any).hidFailCount = 0;
      (streamDeckDriver as any).hidCooldownUntil = 0;
      return true;
    };
    try {
      expect(await streamDeckDriver.checkHwPresenceAndReconnect()).toBe(true);
      expect(connects).toBe(1);
    } finally {
      (streamDeckDriver as any).listDevices = origList;
      (streamDeckDriver as any).connect = origConnect;
      (streamDeckDriver as any).disconnect = origDisconnect;
      (streamDeckDriver as any).streamDeck = null;
      (streamDeckDriver as any).connectedDevice = null;
      (streamDeckDriver as any).hidFailCount = 0;
      (streamDeckDriver as any).hidCooldownUntil = 0;
    }
  });
});
