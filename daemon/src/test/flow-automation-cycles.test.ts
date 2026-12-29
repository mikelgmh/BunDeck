/**
 * A7 — detección de ciclos script→script al guardar (DFS alcanzable).
 * Guardar A→B→A o A→A se rechaza sin persistir; A→B vale; un ciclo
 * preexistente en otra parte no bloquea guardados que no lo alcanzan.
 */
import { describe, it, expect, beforeEach } from 'bun:test';
import { ActionRunner } from '../action-runner';
import type { PluginLoader } from '../plugin-loader';
import { findReachableScriptCycle, scriptRefsInNodes } from '../flow/validate';

async function ensureDb(): Promise<void> {
  const dbMod: any = await import('../db');
  try {
    new dbMod.DatabaseService();
  } catch {
    const { mkdtempSync } = await import('fs');
    const { tmpdir } = await import('os');
    const { join } = await import('path');
    process.env.BUNDECK_DATA_DIR = mkdtempSync(join(tmpdir(), 'flow-cycles-'));
    await dbMod.initDatabase();
  }
}

const scriptNode = (scriptId: string) => ({ kind: 'script', scriptId } as any);
const logNode = { kind: 'log', message: 'x' } as any;

describe('A7: findReachableScriptCycle (puro)', () => {
  it('detecta A->B->A y A->A; no detecta cadenas sanas ni ciclos ajenos', () => {
    const cyclic = [
      { id: 'A', name: 'Alpha', nodes: [scriptNode('B')] },
      { id: 'B', name: 'Beta', nodes: [scriptNode('A')] },
    ];
    expect(findReachableScriptCycle(cyclic, { scriptId: 'A' })).toEqual(['A', 'B', 'A']);
    expect(findReachableScriptCycle([{ id: 'A', nodes: [scriptNode('A')] }], { scriptId: 'A' })).toEqual(['A', 'A']);
    const healthy = [
      { id: 'A', nodes: [scriptNode('B')] },
      { id: 'B', nodes: [logNode] },
    ];
    expect(findReachableScriptCycle(healthy, { scriptId: 'A' })).toBeNull();
    // Ciclo ajeno no alcanzable desde C: no bloquea.
    const withOther = [...cyclic, { id: 'C', nodes: [logNode] }];
    expect(findReachableScriptCycle(withOther, { scriptId: 'C' })).toBeNull();
    // refs anidadas (if/try/sequence)
    expect(scriptRefsInNodes([{ kind: 'if', cond: 'true', then: [scriptNode('Z')], else: [] }])).toEqual(['Z']);
    expect(scriptRefsInNodes([{ kind: 'sequence', nodes: [scriptNode('Y')] }])).toEqual(['Y']);
  });
});

describe('A7: guardado vía ActionRunner', () => {
  let runner: ActionRunner;

  beforeEach(async () => {
    await ensureDb();
    runner = new ActionRunner({ setActionCallbacks: () => {} } as unknown as PluginLoader);
    await runner.initFlows();
  });

  it('A->B ok; actualizar A para cerrar ciclo se rechaza sin persistir', () => {
    const a = runner.saveFlowScript({ id: 'cyc-a', name: 'Alpha', nodes: [logNode] });
    const b = runner.saveFlowScript({ id: 'cyc-b', name: 'Beta', nodes: [scriptNode('cyc-a')] });
    expect(b.id).toBe('cyc-b');
    expect(() => runner.saveFlowScript({ id: 'cyc-a', name: 'Alpha', nodes: [scriptNode('cyc-b')] }))
      .toThrow(/Ciclo de scripts detectado: Alpha -> Beta -> Alpha/);
    const after = runner.listFlowScripts().find((s) => s.id === 'cyc-a')!;
    expect(after.nodes).toEqual([logNode]); // intacto
  });

  it('auto-referencia rechazada al crear', () => {
    expect(() => runner.saveFlowScript({ id: 'cyc-self', name: 'Yo', nodes: [scriptNode('cyc-self')] }))
      .toThrow(/Ciclo de scripts/);
    expect(runner.listFlowScripts().some((s) => s.id === 'cyc-self')).toBe(false);
  });

  it('una automatización que alcanza un ciclo preexistente se rechaza al guardar', () => {
    // Semilla directa saltándose el validador (como datos previos a A7).
    const store: any = (runner as any).flowStore;
    store.saveScript({ id: 'seed-a', name: 'SeedA', nodes: [scriptNode('seed-b')], created_at: 1, updated_at: 1 });
    store.saveScript({ id: 'seed-b', name: 'SeedB', nodes: [scriptNode('seed-a')], created_at: 1, updated_at: 1 });
    expect(() => runner.saveAutomation({
      name: 'Auto cíclica', trigger: { kind: 'start' }, scriptId: 'seed-a',
    } as any)).toThrow(/Ciclo de scripts/);
    expect(runner.listAutomations().some((a: any) => a.name === 'Auto cíclica')).toBe(false);
    runner.dispose();
  });
});
