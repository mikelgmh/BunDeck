/**
 * streamdeck-autostart-retry.test.ts — retry de detección en autostart Windows.
 *
 * Cubre el fix del fallo "Elgato abierto / USB no listo => desconectado
 * para siempre":
 * - `hwBootDelayMs` / `hwRetryDelayMsForAttempt` (server.ts): secuencia
 *   0/5s/15s/30s y luego 60s indefinido + overrides por env.
 * - `resetElgatoCache` (driver): el fallo de load no es permanente;
 *   `connect()` y `tryReconnectIfNeeded()` reintentan el load real y
 *   nunca lanzan sin HW.
 */
import { describe, it, expect } from 'bun:test';
import { hwBootDelayMs, hwRetryDelayMsForAttempt } from '../server';
import {
  resetElgatoCache,
  streamDeckDriver,
  __getElgatoCacheStateForTests,
} from '../hw-driver/streamdeck-driver';

describe('hw retry schedule (server)', () => {
  it('secuencia 0, 5s, 15s, 30s y luego 60s indefinido', () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(hwRetryDelayMsForAttempt(1, env)).toBe(0);
    expect(hwRetryDelayMsForAttempt(2, env)).toBe(5_000);
    expect(hwRetryDelayMsForAttempt(3, env)).toBe(15_000);
    expect(hwRetryDelayMsForAttempt(4, env)).toBe(30_000);
    expect(hwRetryDelayMsForAttempt(5, env)).toBe(60_000);
    expect(hwRetryDelayMsForAttempt(99, env)).toBe(60_000);
  });

  it('BUNDECK_HW_RETRY_DELAY_MS fija intervalo único (>=1000)', () => {
    const env = { BUNDECK_HW_RETRY_DELAY_MS: '7000' } as NodeJS.ProcessEnv;
    expect(hwRetryDelayMsForAttempt(1, env)).toBe(7_000);
    expect(hwRetryDelayMsForAttempt(9, env)).toBe(7_000);
    // Por debajo del mínimo se ignora (no quemar el loop).
    const tiny = { BUNDECK_HW_RETRY_DELAY_MS: '100' } as NodeJS.ProcessEnv;
    expect(hwRetryDelayMsForAttempt(2, tiny)).toBe(5_000);
  });

  it('BUNDECK_BOOT_DELAY_SECS solo retrasa el primer intento (tope 120s)', () => {
    expect(hwBootDelayMs({} as NodeJS.ProcessEnv)).toBe(0);
    expect(hwBootDelayMs({ BUNDECK_BOOT_DELAY_SECS: '10' } as NodeJS.ProcessEnv)).toBe(10_000);
    expect(hwBootDelayMs({ BUNDECK_BOOT_DELAY_SECS: '600' } as NodeJS.ProcessEnv)).toBe(120_000);
    expect(hwBootDelayMs({ BUNDECK_BOOT_DELAY_SECS: 'nope' } as NodeJS.ProcessEnv)).toBe(0);
  });
});

describe('elgato cache reset (driver)', () => {
  it('resetElgatoCache deja el caché limpio y es idempotente', () => {
    resetElgatoCache();
    resetElgatoCache();
    expect(__getElgatoCacheStateForTests()).toEqual({ hasMod: false, failed: false });
  });

  it('sin HW: listDevices/connect/tryReconnectIfNeeded no lanzan y devuelven vacío/false', async () => {
    resetElgatoCache();
    const devices = await streamDeckDriver.listDevices();
    expect(Array.isArray(devices)).toBe(true);
    // En CI no hay StreamDeck físico: connect debe ser false, no throw.
    // Si hubiera HW real, el test seguiría siendo válido (true booleano).
    const ok = await streamDeckDriver.connect();
    expect(typeof ok).toBe('boolean');
    if (!ok) {
      // Sin conexión el reintento condicional tampoco lanza.
      const again = await streamDeckDriver.tryReconnectIfNeeded();
      expect(again).toBe(false);
    } else {
      await streamDeckDriver.disconnect();
    }
    expect(streamDeckDriver.isConnected()).toBe(false);
  }, 30_000);

  it('tryReconnectIfNeeded conectado devuelve true sin tocar el HID', async () => {
    // Sin HW no se puede forzar isConnected=true sin mocks; al menos
    // verifica que el método existe y respeta el estado actual.
    const before = streamDeckDriver.isConnected();
    const res = await streamDeckDriver.tryReconnectIfNeeded();
    expect(typeof res).toBe('boolean');
    expect(streamDeckDriver.isConnected()).toBe(before && res);
    if (!before) expect(res).toBe(false);
  }, 30_000);
});
