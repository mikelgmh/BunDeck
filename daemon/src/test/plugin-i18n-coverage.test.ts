/**
 * plugin-i18n-coverage.test.ts — plugin localization regression test.
 *
 * Every native manifest and every action must declare the full set
 * `i18n: { es: { name, description }, en: { name, description } }`
 * (+ `instructions` in both languages when the manifest carries plain
 * `instructions`). Without the full set, the drawer and the library
 * fall back to the plain value (Spanish by default) even when the app is in English.
 *
 * If this test fails when you add a plugin/action, add the missing
 * translations (faithful English, never delete the Spanish) in `daemon/src/plugins/`.
 */
import { describe, it, expect } from 'bun:test';
import { getNativeManifests } from '../plugins/index';

const manifests = getNativeManifests();

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

describe('i18n coverage: todos los plugins nativos tienen es+en', () => {
  it('hay manifiestos que auditar (el test no puede pasar en vacío)', () => {
    expect(manifests.length).toBeGreaterThan(0);
    const actions = manifests.reduce((n: number, m: any) => n + (m?.actions?.length ?? 0), 0);
    expect(actions).toBeGreaterThan(0);
  });

  for (const m of manifests) {
    const pid = (m as any)?.id ?? '?';
    describe(`plugin ${pid}`, () => {
      for (const field of ['name', 'description'] as const) {
        it(`manifiesto tiene i18n es.${field} e en.${field}`, () => {
          const es = (m as any)?.i18n?.es?.[field];
          const en = (m as any)?.i18n?.en?.[field];
          expect(nonEmpty(es), `${pid}: falta i18n.es.${field} (plano=${JSON.stringify((m as any)?.[field])})`).toBe(true);
          expect(nonEmpty(en), `${pid}: falta i18n.en.${field} (plano=${JSON.stringify((m as any)?.[field])})`).toBe(true);
        });
      }
      if (typeof (m as any)?.instructions === 'string' && (m as any).instructions.length > 0) {
        it('manifiesto con instructions planas tiene es+en instructions', () => {
          const es = (m as any)?.i18n?.es?.instructions;
          const en = (m as any)?.i18n?.en?.instructions;
          expect(nonEmpty(es), `${pid}: falta i18n.es.instructions`).toBe(true);
          expect(nonEmpty(en), `${pid}: falta i18n.en.instructions`).toBe(true);
        });
      }
      for (const a of (m as any)?.actions ?? []) {
        for (const field of ['name', 'description'] as const) {
          it(`acción ${pid}.${(a as any)?.id} tiene i18n es.${field} e en.${field}`, () => {
            const es = (a as any)?.i18n?.es?.[field];
            const en = (a as any)?.i18n?.en?.[field];
            expect(nonEmpty(es), `${pid}.${(a as any)?.id}: falta i18n.es.${field} (plano=${JSON.stringify((a as any)?.[field])})`).toBe(true);
            expect(nonEmpty(en), `${pid}.${(a as any)?.id}: falta i18n.en.${field} (plano=${JSON.stringify((a as any)?.[field])})`).toBe(true);
          });
        }
      }
    });
  }
});
