import { describe, it, expect } from 'bun:test';
import { isBuiltinOverrideEnabled, shouldPreferExternalOverride } from './plugin-overrides';

describe('plugin overrides: setting', () => {
  it('desactivado por defecto', () => {
    expect(isBuiltinOverrideEnabled(() => null)).toBe(false);
    expect(isBuiltinOverrideEnabled(() => '')).toBe(false);
    expect(isBuiltinOverrideEnabled(() => '0')).toBe(false);
  });
  it('opt-in con 1/true', () => {
    expect(isBuiltinOverrideEnabled(() => '1')).toBe(true);
    expect(isBuiltinOverrideEnabled(() => 'true')).toBe(true);
    expect(isBuiltinOverrideEnabled(() => 'TRUE')).toBe(true);
  });
});

describe('plugin overrides: shouldPreferExternalOverride', () => {
  const builtin = { id: 'obs', version: '1.2.3' };

  it('sin carpeta → no override', () => {
    const r = shouldPreferExternalOverride({ builtinManifest: builtin, diskManifest: null, recordSourceType: 'builtin', overrideEnabled: true });
    expect(r.overridden).toBe(false);
  });

  it('override instalado se respeta aunque el setting esté off', () => {
    const r = shouldPreferExternalOverride({
      builtinManifest: builtin,
      diskManifest: { id: 'obs', version: '1.2.3' },
      recordSourceType: 'git',
      overrideEnabled: false,
    });
    expect(r.overridden).toBe(true);
    expect(r.reason).toBe('override-instalado');
  });

  it('manual con setting off → no override', () => {
    const r = shouldPreferExternalOverride({
      builtinManifest: builtin,
      diskManifest: { id: 'obs', version: '9.9.9' },
      recordSourceType: 'builtin',
      overrideEnabled: false,
    });
    expect(r.overridden).toBe(false);
    expect(r.reason).toBe('override-desactivado');
  });

  it('manual con setting on y versión mayor → override', () => {
    const r = shouldPreferExternalOverride({
      builtinManifest: builtin,
      diskManifest: { id: 'obs', version: '2.0.0' },
      recordSourceType: 'builtin',
      overrideEnabled: true,
    });
    expect(r.overridden).toBe(true);
  });

  it('versión no mayor → no override', () => {
    const r = shouldPreferExternalOverride({
      builtinManifest: builtin,
      diskManifest: { id: 'obs', version: '1.2.3' },
      recordSourceType: 'builtin',
      overrideEnabled: true,
    });
    expect(r.overridden).toBe(false);
    expect(r.reason).toBe('version-no-mayor');
  });

  it('id distinto → no override', () => {
    const r = shouldPreferExternalOverride({
      builtinManifest: builtin,
      diskManifest: { id: 'otro', version: '9.9.9' },
      recordSourceType: 'builtin',
      overrideEnabled: true,
    });
    expect(r.overridden).toBe(false);
  });
});
