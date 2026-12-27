/**
 * lan-bind.test.ts — loopback by default, LAN only with an explicit opt-in.
 *
 * Windows firewall regression: each update installed into `versions/<ver>/`
 * (new path+hash) listening on 0.0.0.0 → Windows asked again.
 * The effective bind is now loopback unless opted in (`network.lan_enabled=1`
 * in the DB or env BUNDECK_BIND_LAN=1 / BUNDECK_BIND=0.0.0.0), and the WS uses the
 * same hostname as the API/frontend.
 */
import { describe, it, expect } from 'bun:test';
import { effectiveBindHost, parseLanEnabled, LAN_ENABLED_SETTING_KEY } from '../config';

describe('parseLanEnabled', () => {
  it('apagado por defecto', () => {
    expect(parseLanEnabled(null)).toBe(false);
    expect(parseLanEnabled(undefined)).toBe(false);
    expect(parseLanEnabled('')).toBe(false);
    expect(parseLanEnabled('0')).toBe(false);
  });
  it('acepta 1/true/on', () => {
    expect(parseLanEnabled('1')).toBe(true);
    expect(parseLanEnabled('true')).toBe(true);
    expect(parseLanEnabled('on')).toBe(true);
  });
  it('clave canónica', () => {
    expect(LAN_ENABLED_SETTING_KEY).toBe('network.lan_enabled');
  });
});

describe('effectiveBindHost', () => {
  it('loopback sin env ni setting', () => {
    expect(effectiveBindHost(() => null, {} as any)).toBe('127.0.0.1');
  });
  it('setting 1 abre LAN', () => {
    expect(effectiveBindHost(() => '1', {} as any)).toBe('0.0.0.0');
    expect(effectiveBindHost(() => 'true', {} as any)).toBe('0.0.0.0');
  });
  it('env BIND_LAN=1 abre LAN aunque el setting esté apagado', () => {
    expect(effectiveBindHost(() => '0', { BUNDECK_BIND_LAN: '1' } as any)).toBe('0.0.0.0');
  });
  it('env BIND_LAN=0 fuerza loopback aunque el setting pida LAN', () => {
    expect(effectiveBindHost(() => '1', { BUNDECK_BIND_LAN: '0' } as any)).toBe('127.0.0.1');
  });
  it('BUNDECK_BIND explícito manda sobre todo', () => {
    expect(effectiveBindHost(() => '1', { BUNDECK_BIND: '127.0.0.1' } as any)).toBe('127.0.0.1');
    expect(effectiveBindHost(() => null, { BUNDECK_BIND: '0.0.0.0' } as any)).toBe('0.0.0.0');
  });
  it('typo fail-closed a loopback', () => {
    expect(effectiveBindHost(() => '1', { BUNDECK_BIND: '0.0.0' } as any)).toBe('127.0.0.1');
  });
});
