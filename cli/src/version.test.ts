/**
 * version.test.ts — the CLI already exposes `--version`/`-V` via
 * `program.version(getVersion())` (cli.ts); here we pin down that getVersion
 * honours BUNDECK_VERSION (what --define bakes in CI), just like the daemon.
 */
import { describe, expect, test } from 'bun:test';
import { getVersion } from './version';

describe('cli getVersion', () => {
  test('respeta BUNDECK_VERSION (versión horneada en el binario)', () => {
    const prev = process.env.BUNDECK_VERSION;
    process.env.BUNDECK_VERSION = '9.9.9-test';
    try {
      expect(getVersion()).toBe('9.9.9-test');
    } finally {
      if (prev === undefined) delete process.env.BUNDECK_VERSION;
      else process.env.BUNDECK_VERSION = prev;
    }
  });

  test('sin env devuelve la versión del root package.json', () => {
    const prev = process.env.BUNDECK_VERSION;
    delete process.env.BUNDECK_VERSION;
    try {
      const v = getVersion();
      expect(typeof v).toBe('string');
      expect(v.length).toBeGreaterThan(0);
      expect(v).not.toBe('9.9.9-test');
    } finally {
      if (prev !== undefined) process.env.BUNDECK_VERSION = prev;
    }
  });
});
