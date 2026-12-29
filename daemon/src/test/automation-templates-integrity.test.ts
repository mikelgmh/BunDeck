/**
 * C1 — integridad del catálogo de plantillas (web/src/automationTemplates.ts)
 * contra los manifiestos REALES del daemon (mismo registro que alimenta al
 * editor vía /plugins) y contra el validador de Fase A (el que usa
 * saveAutomation al guardar). Si una plantilla referencia una acción que
 * no existe, una variable no creatable o un trigger inválido, esto falla.
 */
import { describe, it, expect } from 'bun:test';
import { AUTOMATION_TEMPLATES, TEMPLATE_CATEGORIES } from '../../../web/src/automationTemplates';
import { getNativeManifests } from '../plugins/index';
import { validateAutomationInput } from '../flow/validate';

const manifests: any[] = getNativeManifests();
const pluginIds = new Set<string>(manifests.map((m) => String(m?.id)));
const actionTypes = new Set<string>();
const exposedVars = new Set<string>();
for (const m of manifests) {
  for (const a of m?.actions ?? []) {
    actionTypes.add(`${m.id}.${a.id}`);
    for (const v of a?.variables ?? []) {
      if (v?.name) exposedVars.add(String(v.name));
    }
  }
}

const BUILTIN_VARS = new Set(['hora', 'minuto', 'segundo', 'dia', 'perfil', 'pagina']);
const FN_NAMES = new Set(['abs', 'min', 'max', 'round', 'floor', 'ceil', 'aleatorio', 'longitud', 'mayus', 'minus', 'contiene', 'texto', 'numero']);
const KEYWORDS = new Set(['y', 'o', 'no', 'and', 'or', 'not', 'true', 'false', 'verdadero', 'falso']);

function walkNodes(value: any, fn: (node: any) => void): void {
  if (Array.isArray(value)) { for (const v of value) walkNodes(v, fn); return; }
  if (value && typeof value === 'object') {
    if (typeof value.kind === 'string') fn(value);
    for (const v of Object.values(value)) walkNodes(v, fn);
  }
}

function actionTypesOf(data: any): string[] {
  const out: string[] = [];
  walkNodes(data?.nodes ?? [], (n) => { if (n.kind === 'action' && typeof n.type === 'string') out.push(n.type); });
  return out;
}

/** Variables escritas por la propia plantilla (flow.counter / flow.set-var). */
function writtenVars(data: any): Set<string> {
  const out = new Set<string>();
  walkNodes(data?.nodes ?? [], (n) => {
    if (n.kind === 'action' && (n.type === 'flow.counter' || n.type === 'flow.set-var') && typeof n.parameters?.name === 'string') {
      out.add(n.parameters.name);
    }
  });
  return out;
}

/** Referencias a variables en condiciones y textos {{...}}. */
function referencedVars(data: any): string[] {
  const texts: string[] = [];
  const conds: string[] = [];
  if (data?.trigger?.cond) conds.push(String(data.trigger.cond));
  if (data?.only?.cond) conds.push(String(data.only.cond));
  if (data?.repeat?.cond) conds.push(String(data.repeat.cond));
  walkNodes(data?.nodes ?? [], (n) => {
    if (n.kind === 'action') {
      for (const v of Object.values(n.parameters ?? {})) if (typeof v === 'string') texts.push(v);
    }
    if (typeof n.cond === 'string') conds.push(n.cond);
    if (typeof n.while === 'string') conds.push(n.while);
  });
  const out = new Set<string>();
  for (const c of conds) {
    for (const m of c.matchAll(/[\p{L}_][\p{L}\p{N}_]*/gu)) {
      const name = m[0];
      if (!KEYWORDS.has(name.toLowerCase()) && !FN_NAMES.has(name)) out.add(name);
    }
  }
  for (const tx of texts) {
    for (const m of tx.matchAll(/\{\{\s*([\p{L}_][\p{L}\p{N}_]*)(?:\.[\p{L}\p{N}_]+)?\s*(?:\|[^}]*)?\}\}/gu)) {
      out.add(m[1]);
    }
  }
  return [...out];
}

function varIsCreatable(name: string, written: Set<string>): boolean {
  if (name === 'webhook') return true; // namespace por disparo (A9)
  if (BUILTIN_VARS.has(name)) return true;
  if (written.has(name)) return true;
  if (exposedVars.has(name)) return true;
  // Patrón documentado del plugin uptime: uptime_<slug>_up/_status/_ms/_transition
  if (/^uptime_[a-z0-9_]+_(up|status|ms|transition)$/.test(name)) return true;
  return false;
}

describe('C1: catálogo de plantillas', () => {
  it('tiene entre 12 y 15 plantillas, ids únicos y categorías cerradas', () => {
    expect(AUTOMATION_TEMPLATES.length).toBeGreaterThanOrEqual(12);
    expect(AUTOMATION_TEMPLATES.length).toBeLessThanOrEqual(15);
    const ids = AUTOMATION_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    const cats = new Set(TEMPLATE_CATEGORIES.map((c) => c.id));
    for (const t of AUTOMATION_TEMPLATES) expect(cats.has(t.cat)).toBe(true);
  });

  it('cada needs es un plugin real de los manifiestos', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      for (const need of t.needs ?? []) {
        expect(pluginIds.has(need), `${t.id} needs ${need}`).toBe(true);
      }
    }
  });

  it('cada acción referenciada existe en los manifiestos reales', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      const types = actionTypesOf(t.make());
      expect(types.length, `${t.id} sin acciones`).toBeGreaterThan(0);
      for (const ty of types) {
        expect(actionTypes.has(ty), `${t.id} usa acción inexistente ${ty}`).toBe(true);
      }
    }
  });

  it('cada variable referenciada es creatable (expuesta, builtin, escrita por la plantilla, webhook o uptime_*)', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      const data = t.make();
      const written = writtenVars(data);
      for (const name of referencedVars(data)) {
        expect(varIsCreatable(name, written), `${t.id} referencia variable no creatable «${name}»`).toBe(true);
      }
    }
  });

  it('las automatizaciones pasan el validador de Fase A (el de saveAutomation)', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      if (t.kind !== 'automation') continue;
      expect(() => validateAutomationInput({ name: 'Test', ...t.make() }), t.id).not.toThrow();
    }
  });

  it('las secuencias materializan nodos no vacíos de la forma canónica', () => {
    for (const t of AUTOMATION_TEMPLATES) {
      if (t.kind !== 'sequence') continue;
      const data = t.make();
      expect(Array.isArray(data.nodes) && data.nodes.length > 0, t.id).toBe(true);
    }
  });
});
