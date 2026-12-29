/**
 * Tipos del motor de flujos persistente (daemon).
 *
 * Un flujo es una lista de nodos que el daemon ejecuta sin necesidad de UI.
 * Es la contrapartida servidor de `web/src/composables/useKeyEngine.ts`:
 * ambos deben mantener la misma semántica (ver `flow/migrate.ts`).
 */

/** Pulsación física/lógica que dispara un flujo de botón. */
export type PressType = 'short' | 'long' | 'double' | 'triple' | 'touch-start' | 'touch-end';

/** Triggers heredados del cliente (KeyInspector/useKeyEngine). */
export type LegacyTrigger = 'press' | 'long' | 'load' | 'timer' | 'var';

/** Mapea triggers heredados a PressType de botón. Solo press/long son de botón. */
export function legacyTriggerToPress(trigger: string): PressType | null {
  if (trigger === 'press' || trigger === 'click') return 'short';
  if (trigger === 'long') return 'long';
  if (trigger === 'double' || trigger === 'triple') return trigger;
  return null;
}

export type FlowNode =
  | { kind: 'action'; type: string; parameters?: Record<string, any>; delayMs?: number; timeout?: number; continueOnError?: boolean }
  | { kind: 'wait'; ms: number; until?: string; timeoutMs?: number; pollMs?: number }
  | { kind: 'try'; try: FlowNode[]; catch?: FlowNode[] }
  | { kind: 'if'; cond: string; then: FlowNode[]; else?: FlowNode[] }
  | { kind: 'switch'; expr: string; cases: Array<{ value?: any; cond?: string; nodes: FlowNode[] }>; default?: FlowNode[] }
  | { kind: 'repeat'; count?: number; while?: string; nodes: FlowNode[]; delayMs?: number }
  | { kind: 'parallel'; branches: FlowNode[][] }
  | { kind: 'set-var'; name: string; expr: string }
  | { kind: 'toggle-var'; name: string }
  | { kind: 'log'; level?: string; message: string }
  | { kind: 'script'; scriptId: string; inputs?: Record<string, any>; outputVar?: string }
  | { kind: 'sequence'; nodes: FlowNode[] };

/** Script reutilizable con inputs y variables propias (ámbito local). */
export interface FlowScript {
  id: string;
  name: string;
  /** Marcadores de origen por pack (C4; review es solo informativo aquí). */
  packId?: string;
  templateId?: string;
  review?: boolean;
  /** Nombres de inputs aceptados (se inyectan en el ámbito local). */
  inputs?: string[];
  /** Timeout global del script en ms (por defecto 30000). */
  timeout?: number;
  nodes: FlowNode[];
  created_at: number;
  updated_at: number;
}

/**
 * Triggers de automatización (capa A canónica).
 *
 * Forma canónica guardada en `flow_automations.data` (sin reescritura al
 * cargar: lo guardado tal cual es lo que la Fase B pinta):
 * - Legados (sin cambio de semántica): `event{event}`, `timer{everySec}`,
 *   `var{varName}`, `load{}`.
 * - `time{at:'HH:MM', days?: number[]}` — días ISO 1(lun)–7(dom); sin days
 *   (o vacío) = todos los días.
 * - `interval{everyMin}` — minutos (1–1440). Es el renombrado de UI del
 *   intervalo periódico: internamente se resuelve como el timer periódico
 *   (`timer` sigue siendo la forma en segundos para datos existentes).
 * - `change{varName}` — dispara cuando el valor de la variable difiere del
 *   último conocido (la primera lectura tras arrancar solo memoriza).
 * - `when{cond, holdSec?}` — expresión del evaluador; flanco ascendente
 *   que debe mantenerse `holdSec` segundos (defecto 0).
 * - `start{}` — una sola vez al arrancar el proceso (no al recargar por CRUD).
 * Cualquier campo fuera de estas formas lo rechaza `flow/validate.ts`.
 */
export type AutomationTrigger =
  | { kind: 'event'; event: string }
  | { kind: 'timer'; everySec: number }
  | { kind: 'var'; varName: string }
  | { kind: 'load' }
  | { kind: 'time'; at: string; days?: number[] }
  | { kind: 'interval'; everyMin: number }
  | { kind: 'change'; varName: string }
  | { kind: 'when'; cond: string; holdSec?: number }
  | { kind: 'start' };

/** Repetición envolvente (sin `held` en v1: requiere soltar tecla del SO). */
export interface AutomationRepeat {
  mode: 'again' | 'until';
  /** Pausa entre rondas en segundos, [0.05, 3600]; defecto 1. */
  pauseSec?: number;
  /** until: nº máximo de rondas (≥1). */
  times?: number;
  /** until: duración total máxima en segundos (>0). */
  seconds?: number;
  /** until: condición de fin (expresión), evaluada entre rondas. */
  cond?: string;
}

/** Todos los triggers que arrancan la automatización: principal + `also`. */
export function startsOfAutomation(a: Pick<Automation, 'trigger' | 'also'>): AutomationTrigger[] {
  const also = Array.isArray(a.also) ? a.also : [];
  return [a.trigger, ...also].filter(
    (t): t is AutomationTrigger => !!t && typeof (t as any).kind === 'string',
  );
}

/** Automatización global: se dispara por trigger(s), con puerta/repetición opcionales. */
export interface Automation {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  /** Triggers adicionales OR (mismos kinds que `trigger`). */
  also?: AutomationTrigger[];
  /** Puerta previa: expresión del evaluador que debe ser cierta. */
  only?: { cond: string };
  /** Segundos mínimos entre ejecuciones (0/ausente = sin límite). */
  cooldown?: number;
  repeat?: AutomationRepeat;
  /** Review (Fase C): creada desde plantilla/pack sensible; nace apagada hasta revisar. */
  review?: boolean;
  /** Venida de un pack sensible: se activa sola al aprobar el perfil (info). */
  onApproval?: boolean;
  /** Marcadores de origen por pack (idempotencia C4). */
  packId?: string;
  templateId?: string;
  /** Script referenciado (o nodos en línea si no hay scriptId). */
  scriptId?: string;
  nodes?: FlowNode[];
  inputs?: Record<string, any>;
  /** Alcance opcional: regla de botón sincronizada (load/timer/var por tecla). */
  scope?: { buttonId?: string; pageId?: string; position?: number };
  created_at: number;
  updated_at: number;
}

export interface FlowVar {
  name: string;
  type: 'num' | 'bool' | 'txt';
  value: any;
}

export type FlowRunStatus = 'running' | 'finished' | 'error' | 'cancelled' | 'interrupted';

export interface FlowRun {
  id: string;
  kind: string;
  label: string;
  status: FlowRunStatus;
  started_at: number;
  finished_at?: number;
  error?: string;
  /** A5: automatización dueña del run (null en runs de botones/scripts). */
  automation_id?: string | null;
  /** A5: 'trigger' | 'manual' | 'gate' (gates de A3) en runs de automatización. */
  source?: string | null;
  /** A5: mensajes de error de la ejecución ([] si ok; gates: [motivo]). */
  errors?: string[];
  /** A4/A5: nº de ronda dentro de un repeat (1 en la primera). */
  times?: number | null;
}

/** Contexto de ejecución (compatible con ActionContext existente). */
export interface FlowContext {
  buttonId?: string;
  pageId?: string;
  profileId?: string;
  position?: number;
  userId?: string;
  timestamp: number;
  pressType?: PressType;
  trigger?: string;
  source?: string;
  [k: string]: any;
}

export function isFlowNode(v: any): v is FlowNode {
  return !!v && typeof v === 'object' && typeof v.kind === 'string';
}

export function normalizeNodes(input: unknown): FlowNode[] {
  if (Array.isArray(input)) return input.filter(isFlowNode);
  if (isFlowNode(input)) return [input];
  return [];
}
