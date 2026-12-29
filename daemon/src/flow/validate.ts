/**
 * Validador del contrato de automatizaciones de la capa A (Fase A1/A7).
 *
 * Decisiones (documentadas para la Fase B):
 * - Forma canónica guardada = la que declara cada kind en `flow/types.ts`.
 *   `timer{everySec}` (legado) e `interval{everyMin}` conviven: ambos son
 *   intervalos periódicos, en segundos y minutos respectivamente; NO se
 *   reescriben datos existentes.
 * - Campos desconocidos en un trigger (o en only/repeat) se **rechazan**
 *   con error, no se descartan en silencio: una UI futura no debe perder
 *   campos por guardar a medias.
 * - Todo lo nuevo es opcional: las automatizaciones existentes (solo los
 *   4 kinds legados) pasan intactas.
 * - El validador nunca persiste: quien llama valida ANTES de guardar, así
 *   un 400 jamás deja una fila parcial (la API ya traduce el throw a 400).
 */

export class FlowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FlowValidationError';
  }
}

const TRIGGER_FIELDS: Record<string, string[]> = {
  event: ['kind', 'event'],
  timer: ['kind', 'everySec'],
  var: ['kind', 'varName'],
  load: ['kind'],
  time: ['kind', 'at', 'days'],
  interval: ['kind', 'everyMin'],
  change: ['kind', 'varName'],
  when: ['kind', 'cond', 'holdSec'],
  start: ['kind'],
};

const AT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlainObject(v: any): boolean {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function rejectUnknownFields(obj: Record<string, any>, allowed: string[], where: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) {
      throw new FlowValidationError(`${where}: campo no soportado «${k}» (permitidos: ${allowed.join(', ')})`);
    }
  }
}

function validateTrigger(t: any, where: string): void {
  if (!isPlainObject(t) || typeof t.kind !== 'string' || !t.kind) {
    throw new FlowValidationError(`${where}: trigger sin kind válido`);
  }
  const allowed = TRIGGER_FIELDS[t.kind];
  if (!allowed) throw new FlowValidationError(`Trigger no soportado: ${t.kind}`);
  rejectUnknownFields(t, allowed, where);
  switch (t.kind) {
    case 'event':
      if (!String(t.event ?? '').trim()) throw new FlowValidationError('Trigger event sin event');
      break;
    case 'timer': {
      const s = Math.round(Number(t.everySec));
      if (!(s >= 1 && s <= 86400)) throw new FlowValidationError('everySec debe estar entre 1 y 86400');
      break;
    }
    case 'var':
      if (!String(t.varName ?? '').trim()) throw new FlowValidationError('Trigger var sin varName');
      break;
    case 'load':
    case 'start':
      break;
    case 'time': {
      if (!AT_RE.test(String(t.at ?? ''))) {
        throw new FlowValidationError(`Trigger time: at debe ser HH:MM válido («${t.at ?? ''}»)`);
      }
      if (t.days !== undefined) {
        if (!Array.isArray(t.days)) throw new FlowValidationError('Trigger time: days debe ser un array');
        const seen = new Set<number>();
        for (const d of t.days) {
          if (!Number.isInteger(d) || d < 1 || d > 7) {
            throw new FlowValidationError(`Trigger time: days fuera de rango ISO 1-7 («${d}»)`);
          }
          if (seen.has(d)) throw new FlowValidationError(`Trigger time: days duplicado («${d}»)`);
          seen.add(d);
        }
      }
      break;
    }
    case 'interval': {
      const m = Math.round(Number(t.everyMin));
      if (!(m >= 1 && m <= 1440)) throw new FlowValidationError('everyMin debe estar entre 1 y 1440');
      break;
    }
    case 'change':
      if (!String(t.varName ?? '').trim()) throw new FlowValidationError('Trigger change sin varName');
      break;
    case 'when': {
      if (!String(t.cond ?? '').trim()) throw new FlowValidationError('Trigger when sin cond');
      if (t.holdSec !== undefined) {
        const h = Number(t.holdSec);
        if (!Number.isFinite(h) || h < 0 || h > 3600) {
          throw new FlowValidationError('holdSec debe estar entre 0 y 3600');
        }
      }
      break;
    }
  }
}

function validateRepeat(r: any): void {
  if (!isPlainObject(r)) throw new FlowValidationError('repeat debe ser un objeto');
  rejectUnknownFields(r, ['mode', 'pauseSec', 'times', 'seconds', 'cond'], 'repeat');
  if (r.mode !== 'again' && r.mode !== 'until') {
    throw new FlowValidationError(`repeat.mode no soportado: ${r.mode ?? ''} (usa again|until)`);
  }
  if (r.pauseSec !== undefined) {
    const p = Number(r.pauseSec);
    if (!Number.isFinite(p) || p < 0.05 || p > 3600) {
      throw new FlowValidationError('repeat.pauseSec debe estar entre 0.05 y 3600');
    }
  }
  const hasTimes = r.times !== undefined;
  const hasSeconds = r.seconds !== undefined;
  const hasCond = r.cond !== undefined && String(r.cond ?? '').trim() !== '';
  if (r.mode === 'until' && !hasTimes && !hasSeconds && !hasCond) {
    throw new FlowValidationError('repeat until necesita al menos un criterio (times, seconds o cond)');
  }
  if (r.mode === 'again' && (hasTimes || hasSeconds || hasCond)) {
    throw new FlowValidationError('repeat again no admite criterios times/seconds/cond (usa until)');
  }
  if (hasTimes && (!Number.isInteger(Number(r.times)) || Number(r.times) < 1)) {
    throw new FlowValidationError('repeat.times debe ser un entero ≥ 1');
  }
  if (hasSeconds && !(Number(r.seconds) > 0)) {
    throw new FlowValidationError('repeat.seconds debe ser > 0');
  }
  if (r.cond !== undefined && !hasCond) {
    throw new FlowValidationError('repeat.cond no puede estar vacío');
  }
}

/** Recoge los scriptId referenciados por nodos script (recursivo). */
export function scriptRefsInNodes(nodes: any): string[] {
  const out = new Set<string>();
  const visitList = (list: any): void => {
    if (!Array.isArray(list)) return;
    for (const n of list) {
      if (!n || typeof n !== 'object') continue;
      if (n.kind === 'script' && typeof n.scriptId === 'string' && n.scriptId) out.add(n.scriptId);
      visitList(n.then); visitList(n.else); visitList(n.try); visitList(n.catch);
      visitList(n.nodes); visitList(n.default);
      if (Array.isArray(n.branches)) {
        for (const b of n.branches) {
          if (Array.isArray(b)) visitList(b);
          else if (b && typeof b === 'object') { visitList(b.then); visitList(b.nodes); }
        }
      }
      if (Array.isArray(n.cases)) for (const c of n.cases) visitList(c?.nodes);
    }
  };
  visitList(nodes);
  return [...out];
}

/**
 * Busca un ciclo script→script alcanzable desde la entrada (A7).
 * `scripts` es el grafo candidato COMPLETO (con el cambio ya aplicado en
 * memoria); la entrada es un scriptId y/o nodos sueltos (automatización).
 * Devuelve el camino del ciclo (ids, con el primero repetido al final)
 * o null. Un ciclo preexistente en otra parte del grafo no bloquea
 * guardados que no lo alcanzan.
 */
export function findReachableScriptCycle(
  scripts: Array<{ id: string; name?: string; nodes?: any[] }>,
  entry: { scriptId?: string; nodes?: any[] },
): string[] | null {
  const byId = new Map(scripts.map((s) => [s.id, s]));
  const refsOf = (id: string): string[] => scriptRefsInNodes(byId.get(id)?.nodes ?? []);
  const entries: string[] = [];
  if (entry.scriptId) entries.push(entry.scriptId);
  entries.push(...scriptRefsInNodes(entry.nodes ?? []));
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    const at = path.indexOf(id);
    if (at >= 0) return [...path.slice(at), id];
    if (done.has(id)) return null;
    path.push(id);
    for (const next of refsOf(id)) {
      const found = visit(next);
      if (found) return found;
    }
    path.pop();
    done.add(id);
    return null;
  };
  for (const e of entries) {
    const found = visit(e);
    if (found) return found;
  }
  return null;
}

/** Formatea un ciclo como «A -> B -> A» con nombres si se conocen. */
export function formatScriptCycle(cycle: string[], scripts: Array<{ id: string; name?: string }>): string {
  const names = new Map(scripts.map((s) => [s.id, s.name || s.id]));
  return cycle.map((id) => names.get(id) ?? id).join(' -> ');
}

/** Valida el input de create/update de una automatización de la capa A. */
export function validateAutomationInput(a: any): void {
  if (!isPlainObject(a)) throw new FlowValidationError('Automatización sin trigger válido');
  validateTrigger(a.trigger, 'trigger');
  if (a.also !== undefined) {
    if (!Array.isArray(a.also)) throw new FlowValidationError('also debe ser un array de triggers');
    a.also.forEach((t: any, i: number) => validateTrigger(t, `also[${i}]`));
  }
  if (a.only !== undefined) {
    if (!isPlainObject(a.only)) throw new FlowValidationError('only debe ser un objeto {cond}');
    rejectUnknownFields(a.only, ['cond'], 'only');
    if (!String(a.only.cond ?? '').trim()) throw new FlowValidationError('only sin cond');
  }
  if (a.cooldown !== undefined) {
    const c = Number(a.cooldown);
    if (!Number.isFinite(c) || c < 0) throw new FlowValidationError('cooldown debe ser ≥ 0 (segundos)');
  }
  if (a.repeat !== undefined) validateRepeat(a.repeat);
}
