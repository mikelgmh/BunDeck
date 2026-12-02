/**
 * version-flag.test.ts — gate `--version` del daemon (anti "1.33 que dice 1.30").
 * Solo testea el parseo y getVersion: nunca arranca el server ni toca la DB
 * (importar server.ts ejecutaría el entrypoint solo con import.meta.main).
 */
import { describe, it, expect } from 'bun:test';
import { isVersionFlag, formatVersionLine, getVersion, getUpdateChannel } from '../version';

describe('daemon --version (parseo puro, sin server ni DB)', () => {
  it('--version y -V se detectan; el resto no', () => {
    expect(isVersionFlag(['--version'])).toBe(true);
    expect(isVersionFlag(['-V'])).toBe(true);
    expect(isVersionFlag(['bundeck-daemon', '--version'])).toBe(true);
    expect(isVersionFlag(['bun', 'src/server.ts', '-V'])).toBe(true);
    expect(isVersionFlag([])).toBe(false);
    expect(isVersionFlag(['--port', '3001'])).toBe(false);
    expect(isVersionFlag(['--minimized'])).toBe(false);
  });

  it('formatVersionLine incluye nombre, versión y canal', () => {
    const line = formatVersionLine('bundeck-daemon', '1.33.0', 'beta');
    expect(line).toContain('bundeck-daemon');
    expect(line).toContain('1.33.0');
    expect(line).toContain('beta');
  });

  it('getVersion respeta BUNDECK_VERSION (lo que hornea --define en CI)', () => {
    const prev = process.env.BUNDECK_VERSION;
    process.env.BUNDECK_VERSION = '9.9.9-test';
    try {
      expect(getVersion()).toBe('9.9.9-test');
      expect(isVersionFlag(['--version'])).toBe(true);
      expect(formatVersionLine()).toContain('9.9.9-test');
    } finally {
      if (prev === undefined) delete process.env.BUNDECK_VERSION;
      else process.env.BUNDECK_VERSION = prev;
    }
  });

  it('getUpdateChannel por defecto es beta', () => {
    const prev = process.env.BUNDECK_UPDATE_CHANNEL;
    delete process.env.BUNDECK_UPDATE_CHANNEL;
    try {
      expect(getUpdateChannel()).toBe('beta');
    } finally {
      if (prev !== undefined) process.env.BUNDECK_UPDATE_CHANNEL = prev;
    }
  });
});
