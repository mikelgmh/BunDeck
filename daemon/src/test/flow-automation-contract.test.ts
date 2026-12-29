/**
 * A1 — contrato de automatizaciones de la capa A (flow/validate.ts).
 * Solo validación pura + startsOf: sin BD ni runner.
 */
import { describe, it, expect } from 'bun:test';
import { validateAutomationInput, FlowValidationError } from '../flow/validate';
import { startsOfAutomation } from '../flow/types';

const ok = (a: any) => expect(() => validateAutomationInput(a)).not.toThrow();
const bad = (a: any, rx?: RegExp) =>
  expect(() => validateAutomationInput(a)).toThrow(rx ? new RegExp(rx.source) : FlowValidationError);

describe('A1: kinds legados siguen válidos', () => {
  it('event/timer/var/load', () => {
    ok({ trigger: { kind: 'event', event: 'x' } });
    ok({ trigger: { kind: 'timer', everySec: 5 } });
    ok({ trigger: { kind: 'var', varName: 'contador' } });
    ok({ trigger: { kind: 'load' } });
  });

  it('rechaza mensajes legados conocidos', () => {
    bad({ trigger: { kind: 'timer', everySec: 0 } }, /everySec debe estar entre 1 y 86400/);
    bad({ trigger: { kind: 'var' } }, /Trigger var sin varName/);
    bad({ trigger: { kind: 'event' } }, /Trigger event sin event/);
    bad({ trigger: { kind: 'nope' } }, /Trigger no soportado: nope/);
    bad({}, /sin kind válido/);
  });
});

describe('A1: kinds nuevos', () => {
  it('time con at y days ISO válidos', () => {
    ok({ trigger: { kind: 'time', at: '09:30', days: [1, 3, 5] } });
    ok({ trigger: { kind: 'time', at: '00:00' } });
  });

  it('time rechaza at inválido, days fuera de rango y duplicados', () => {
    bad({ trigger: { kind: 'time', at: '25:00' } }, /HH:MM válido/);
    bad({ trigger: { kind: 'time', at: '9:30' } }, /HH:MM válido/);
    bad({ trigger: { kind: 'time', at: '09:30', days: [0] } }, /ISO 1-7/);
    bad({ trigger: { kind: 'time', at: '09:30', days: [8] } }, /ISO 1-7/);
    bad({ trigger: { kind: 'time', at: '09:30', days: [1, 1] } }, /duplicado/);
    bad({ trigger: { kind: 'time', at: '09:30', days: 'lun' } }, /days debe ser un array/);
  });

  it('interval everyMin 1–1440', () => {
    ok({ trigger: { kind: 'interval', everyMin: 30 } });
    bad({ trigger: { kind: 'interval', everyMin: 0 } }, /everyMin debe estar entre 1 y 1440/);
    bad({ trigger: { kind: 'interval', everyMin: 1441 } }, /everyMin/);
  });

  it('when exige cond; holdSec acotado', () => {
    ok({ trigger: { kind: 'when', cond: 'contador > 3', holdSec: 10 } });
    bad({ trigger: { kind: 'when', cond: '  ' } }, /when sin cond/);
    bad({ trigger: { kind: 'when', cond: 'x', holdSec: -1 } }, /holdSec/);
    bad({ trigger: { kind: 'when', cond: 'x', holdSec: 3601 } }, /holdSec/);
  });

  it('change exige varName; start sin campos', () => {
    ok({ trigger: { kind: 'change', varName: 'temp' } });
    bad({ trigger: { kind: 'change', varName: '' } }, /change sin varName/);
    ok({ trigger: { kind: 'start' } });
  });

  it('campo desconocido en trigger se rechaza (no se descarta)', () => {
    bad({ trigger: { kind: 'start', foo: 1 } }, /campo no soportado «foo»/);
    bad({ trigger: { kind: 'time', at: '09:00', everyMin: 5 } }, /campo no soportado/);
    bad({ trigger: { kind: 'when', cond: 'x', days: [1] } }, /campo no soportado/);
  });
});

describe('A1: also/only/cooldown/repeat', () => {
  it('also valida cada elemento con la misma regla', () => {
    ok({ trigger: { kind: 'start' }, also: [{ kind: 'time', at: '08:00' }, { kind: 'interval', everyMin: 15 }] });
    bad({ trigger: { kind: 'start' }, also: [{ kind: 'time', at: '99:99' }] }, /HH:MM/);
    bad({ trigger: { kind: 'start' }, also: 'no' }, /also debe ser un array/);
  });

  it('only exige {cond} sin campos extra', () => {
    ok({ trigger: { kind: 'start' }, only: { cond: 'contador > 0' } });
    bad({ trigger: { kind: 'start' }, only: {} }, /only sin cond/);
    bad({ trigger: { kind: 'start' }, only: { cond: 'x', join: 'and' } }, /campo no soportado/);
  });

  it('cooldown ≥ 0 segundos', () => {
    ok({ trigger: { kind: 'start' }, cooldown: 60 });
    bad({ trigger: { kind: 'start' }, cooldown: -5 }, /cooldown debe ser ≥ 0/);
  });

  it('repeat again sin criterios; until exige al menos uno', () => {
    ok({ trigger: { kind: 'start' }, repeat: { mode: 'again' } });
    ok({ trigger: { kind: 'start' }, repeat: { mode: 'again', pauseSec: 0.5 } });
    ok({ trigger: { kind: 'start' }, repeat: { mode: 'until', times: 3 } });
    ok({ trigger: { kind: 'start' }, repeat: { mode: 'until', cond: 'contador > 9' } });
    bad({ trigger: { kind: 'start' }, repeat: { mode: 'until' } }, /al menos un criterio/);
    bad({ trigger: { kind: 'start' }, repeat: { mode: 'again', times: 2 } }, /again no admite/);
    bad({ trigger: { kind: 'start' }, repeat: { mode: 'held' } }, /again\|until/);
    bad({ trigger: { kind: 'start' }, repeat: { mode: 'again', pauseSec: 0.01 } }, /pauseSec/);
    bad({ trigger: { kind: 'start' }, repeat: { mode: 'until', times: 0 } }, /repeat\.times/);
    bad({ trigger: { kind: 'start' }, repeat: { mode: 'again', wat: 1 } }, /campo no soportado/);
  });
});

describe('A1: startsOfAutomation', () => {
  it('devuelve [trigger, ...also] filtrando basura', () => {
    const a: any = { trigger: { kind: 'start' }, also: [{ kind: 'interval', everyMin: 5 }, null, { nope: 1 }] };
    expect(startsOfAutomation(a).map((t) => t.kind)).toEqual(['start', 'interval']);
    expect(startsOfAutomation({ trigger: { kind: 'load' } } as any).map((t) => t.kind)).toEqual(['load']);
  });
});
