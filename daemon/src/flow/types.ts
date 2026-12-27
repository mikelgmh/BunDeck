/**
 * Types of the persistent flows engine (daemon).
 *
 * A flow is a list of nodes the daemon runs without needing a UI.
 * It is the server counterpart of `web/src/composables/useKeyEngine.ts`:
 * both must keep the same semantics (see `flow/migrate.ts`).
 */

/** Physical/logical press that triggers a button flow. */
export type PressType = 'short' | 'long' | 'double' | 'triple' | 'touch-start' | 'touch-end';

/** Triggers inherited from the client (KeyInspector/useKeyEngine). */
export type LegacyTrigger = 'press' | 'long' | 'load' | 'timer' | 'var';

/** Maps inherited triggers to button PressType. Only press/long are button ones. */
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

/** Reusable script with its own inputs and variables (local scope). */
export interface FlowScript {
  id: string;
  name: string;
  /** Names of accepted inputs (injected into the local scope). */
  inputs?: string[];
  /** Global script timeout in ms (default 30000). */
  timeout?: number;
  nodes: FlowNode[];
  created_at: number;
  updated_at: number;
}

export type AutomationTrigger =
  | { kind: 'event'; event: string }
  | { kind: 'timer'; everySec: number }
  | { kind: 'var'; varName: string }
  | { kind: 'load' };

/** Global automation: triggered by event/timer/variable change. */
export interface Automation {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  /** Referenced script (or inline nodes if there is no scriptId). */
  scriptId?: string;
  nodes?: FlowNode[];
  inputs?: Record<string, any>;
  /** Optional scope: synced button rule (load/timer/var per key). */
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
}

/** Execution context (compatible with the existing ActionContext). */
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
  /** Dial/encoder (item 232): index, id and continuous rotation gesture. */
  encoderIndex?: number;
  encoderId?: string;
  /** Signed ticks from the rotation report (push: 0). */
  ticks?: number;
  /** Was the dial pressed while turning? (push and turn at the same time). */
  pressed?: boolean;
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
