/**
 * C4 — packs con autos[]: aplicación en servidor (opción b: el wizard
 * materializa la data; el daemon valida contra pack.autos, clasifica
 * sensibles y persiste con marcadores packId+templateId, idempotente).
 * Patrón UNDER_MOCK/itReal de packs.test.ts (BD real; en suite completa el
 * mock global de ../db los salta como el resto de tests físicos de packs).
 */
import { describe, it, expect, beforeAll } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-packs-autos-test-'));
process.env.BUNDECK_DATA_DIR = TMP;

import { initDatabase, DatabaseService } from '../db';
import { ensureDefaultProfile } from '../default-profile';
import { applyOnboardingPacks, buildPacks } from '../packs';
import { templateById } from '../../../web/src/automationTemplates';

const UNDER_MOCK = DatabaseService.name !== 'DatabaseService';
const itReal: typeof it = UNDER_MOCK ? (it.skip as any) : it;

let db: DatabaseService;

beforeAll(async () => {
  process.env.BUNDECK_DATA_DIR = TMP;
  await initDatabase();
  db = new DatabaseService();
  ensureDefaultProfile(db, { locale: 'es' });
}, 120_000);

function entry(packId: string, templateId: string, name?: string) {
  const tpl = templateById(templateId)!;
  return {
    templateId,
    packId,
    kind: tpl.kind,
    name: name ?? templateId,
    needs: tpl.needs ?? [],
    data: tpl.make(),
  } as any;
}

function findAuto(packId: string, templateId: string) {
  return db.listFlowAutomations().find((a: any) => a.packId === packId && a.templateId === templateId);
}
function findScript(packId: string, templateId: string) {
  return db.listFlowScripts().find((s: any) => s.packId === packId && s.templateId === templateId);
}

describe('C4: packs con autos[]', () => {
  itReal('el catálogo expone autos en streaming/office/gaming/home y no en creator', () => {
    const packs = buildPacks('es');
    const byId = new Map(packs.map((p) => [p.id, p]));
    expect(byId.get('streaming')?.autos).toContain('mic-ready');
    expect(byId.get('office')?.autos).toContain('day-end-lock');
    expect(byId.get('gaming')?.autos).toContain('gaming-mode');
    expect(byId.get('home')?.autos).toContain('backup-night');
    expect(byId.get('creator')?.autos ?? []).toEqual([]);
  });

  itReal('automatización segura: nace activada con marcadores packId/templateId', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['office'],
      packAutomations: [entry('office', 'day-end', 'Fin del día')],
    });
    expect(res.automationsCreated).toBe(1);
    expect(res.automationsSkippedExisting).toBe(0);
    const created: any = findAuto('office', 'day-end');
    expect(created).toBeTruthy();
    expect(created.enabled).toBe(true);
    expect(created.review).toBeUndefined();
    expect(created.trigger.kind).toBe('time');
  });

  itReal('re-aplicar el mismo pack no duplica (skippedExisting)', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['office'],
      packAutomations: [entry('office', 'day-end', 'Fin del día')],
    });
    expect(res.automationsCreated).toBe(0);
    expect(res.automationsSkippedExisting).toBe(1);
    const count = db.listFlowAutomations().filter((a: any) => a.packId === 'office' && a.templateId === 'day-end').length;
    expect(count).toBe(1);
  });

  itReal('sensible (system-power.lock): nace apagada con review + onApproval', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['office'],
      packAutomations: [entry('office', 'day-end-lock', 'Fin del día bloqueando')],
    });
    expect(res.automationsCreated).toBe(1);
    const created: any = findAuto('office', 'day-end-lock');
    expect(created.enabled).toBe(false);
    expect(created.review).toBe(true);
    expect(created.onApproval).toBe(true);
  });

  itReal('sensible con todo vacío (shell sin comando): también review', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['home'],
      packAutomations: [entry('home', 'backup-night', 'Backup nocturno')],
    });
    expect(res.automationsCreated).toBe(1);
    const created: any = findAuto('home', 'backup-night');
    expect(created.enabled).toBe(false);
    expect(created.review).toBe(true);
  });

  itReal('bloqueada por needs: se salta y cuenta', () => {
    const before = db.listFlowAutomations().length;
    const res = applyOnboardingPacks(db, {
      packIds: ['streaming'],
      packAutomations: [entry('streaming', 'mic-ready', 'Micro listo')],
    }, undefined, { isPluginUsable: (id) => id !== 'audio-mixer' });
    // mic-ready es secuencia ⇾ contador de secuencias.
    expect(res.automationsCreated).toBe(0);
    expect(res.sequencesSkippedBlocked).toBe(1);
    expect(db.listFlowAutomations().length).toBe(before);
  });

  itReal('secuencia de pack: se crea con marcadores y re-aplicar no duplica', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['streaming'],
      packAutomations: [entry('streaming', 'presentation', 'Presentación')],
    });
    expect(res.sequencesCreated).toBe(1);
    const created: any = findScript('streaming', 'presentation');
    expect(created).toBeTruthy();
    expect(Array.isArray(created.nodes) && created.nodes.length).toBeGreaterThan(0);
    const again = applyOnboardingPacks(db, {
      packIds: ['streaming'],
      packAutomations: [entry('streaming', 'presentation', 'Presentación')],
    });
    expect(again.sequencesCreated).toBe(0);
    expect(again.sequencesSkippedExisting).toBe(1);
  });

  itReal('autosEnabled:false no crea ninguna y pack sin autos conserva el shape', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['creator'],
      autosEnabled: false,
      packAutomations: [entry('creator', 'day-end', 'X')],
    });
    expect(res.automationsCreated).toBe(0);
    expect(res.sequencesCreated).toBe(0);
    expect(res.createdProfileIds).toContain('pack-creator');
    expect(findAuto('creator', 'day-end')).toBeUndefined();
  });

  itReal('entrada con templateId fuera de pack.autos se ignora (sin contar creada)', () => {
    const res = applyOnboardingPacks(db, {
      packIds: ['office'],
      packAutomations: [entry('office', 'backup-night', 'Backup')],
    });
    expect(res.automationsCreated).toBe(0);
    expect(findAuto('office', 'backup-night')).toBeUndefined();
  });

  itReal('data inválida para el validador de Fase A cuenta como bloqueada', () => {
    // water-reminder aún no existe (day-end ya se creó en el primer test y
    // saltaría como existing antes de validar).
    const bad = entry('office', 'water-reminder', 'Rota');
    bad.data = { trigger: { kind: 'interval', everyMin: 0 }, nodes: [] };
    const res = applyOnboardingPacks(db, { packIds: ['office'], packAutomations: [bad] });
    expect(res.automationsCreated).toBe(0);
    expect(res.automationsSkippedBlocked).toBe(1);
  });
});
