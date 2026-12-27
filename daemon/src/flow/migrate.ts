/**
 * Migration of the current key configuration (KeyInspector/useKeyEngine)
 * to equivalent daemon flows.
 *
 * Client format (`button.data`):
 * - `actions`: list of base actions with `mode`:
 *   'seq' | 'par' | 'alt'. It mirrors `pressActions.click` (compat).
 * - `pressActions`: { click, double, triple, long } — lists by press type
 *   (Phase B). `click` is equivalent to `actions[]`.
 * - `rules`: [{ on, when: 'press'|'double'|'triple'|'long'|'load'|'timer'|'var',
 *   cond, then, else, every, vn }]
 * - Local actions `local.set-var` / `local.toggle-var` / `local.toast`.
 *
 * Equivalence rules:
 * - press/click → pressType 'short'; long → 'long'; double/triple → same.
 *   `touch-start`/`touch-end` are new (no inherited equivalent: only
 *   rules with that `when` written by hand or created via the API).
 * - `mode: 'par'` → parallel node; `'alt'` → persistent per-key rotation
 *   (only 'short'; double/triple/long always seq/par).
 * - `local.toast` → log node (the daemon has no toasts).
 * - `load`/`timer`/`var` do not run on press: they become automations
 *   with button scope (see `syncButtonAutomations` in action-runner).
 */
import type { FlowNode, PressType } from './types';
import { legacyTriggerToPress } from './types';

export interface LegacyAction {
  id?: string;
  type: string;
  parameters?: Record<string, any>;
  delayMs?: number;
  timeout?: number;
  continueOnError?: boolean;
}

export interface LegacyRule {
  id?: string;
  on?: boolean;
  when?: string;
  /** Visible operation of the rule: 'if' (cond/then/else), 'wait-until',
   *  'loop' (count|while + then), 'try-catch' (then + else as catch). */
  op?: 'if' | 'wait-until' | 'loop' | 'try-catch';
  cond?: string;
  then?: LegacyAction[];
  else?: LegacyAction[];
  every?: number;
  vn?: string;
  /** wait-until: maximum wait time in ms (default 10000). */
  timeoutMs?: number;
  /** loop: repetitions (count) or while condition. */
  count?: number;
  while?: string;
  delayMs?: number;
}

/** Hidden legacy containers of the picker (see multiaction/utility): expanded to a sequence. */
const LEGACY_CONTAINER_TYPES = new Set(['multiaction.run-sequence', 'utility.macro']);

function containerNode(a: LegacyAction, type: string): FlowNode {
    const node: Extract<FlowNode, { kind: 'action' }> = { kind: 'action', type, parameters: a?.parameters ?? {} };
    if (typeof a?.delayMs === 'number') node.delayMs = a.delayMs;
    if (typeof a?.timeout === 'number') node.timeout = a.timeout;
    if (typeof a?.continueOnError === 'boolean') node.continueOnError = a.continueOnError;
    return node;
}

/**
 * Expands a legacy container to `{kind:'sequence'}` with the same
 * guarantees (order, previous pause per step, stopOnError/continueOnError,
 * per-step timeout). Returns `null` if not expandable (dry-run,
 * invalid or nested steps): the caller keeps the container node
 * and the historic handler runs it as before.
 */
function expandLegacyContainer(a: LegacyAction, type: string): FlowNode | null {
    const p: any = a?.parameters ?? {};
    if (p?.dryRun === true) return null;
    const rawSteps: any[] | undefined = type === 'multiaction.run-sequence' ? p?.actions : p?.steps;
    if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
    const stopOnError = p?.stopOnError !== false;
    const nodes: FlowNode[] = [];
    for (const s of rawSteps) {
        const stepType = typeof s?.type === 'string' && s.type.length > 0
            ? s.type
            : (typeof s?.pluginId === 'string' && typeof s?.actionId === 'string'
                && s.pluginId.length > 0 && s.actionId.length > 0
                ? `${s.pluginId}.${s.actionId}`
                : '');
        if (!stepType || LEGACY_CONTAINER_TYPES.has(stepType)) return null;
        const node: Extract<FlowNode, { kind: 'action' }> = {
            kind: 'action',
            type: stepType,
            parameters: (s?.params ?? s?.parameters ?? {}) as Record<string, any>,
        };
        if (typeof s?.delayMs === 'number') node.delayMs = s.delayMs;
        if (typeof s?.timeout === 'number') node.timeout = s.timeout;
        if (s?.continueOnError === true || !stopOnError) node.continueOnError = true;
        nodes.push(node);
    }
    return { kind: 'sequence', nodes };
}

/** Converts an inherited action (including `local.*`) to a flow node. */
export function legacyActionToNode(a: LegacyAction): FlowNode {
  const type = String(a?.type ?? '');
  if (type === 'local.set-var') {
    return { kind: 'set-var', name: String(a?.parameters?.name ?? ''), expr: String(a?.parameters?.expr ?? '') };
  }
  if (type === 'local.toggle-var') {
    return { kind: 'toggle-var', name: String(a?.parameters?.name ?? '') };
  }
  if (type === 'local.toast') {
    return { kind: 'log', level: 'info', message: String(a?.parameters?.text ?? '(mensaje vacío)') };
  }
  if (LEGACY_CONTAINER_TYPES.has(type)) {
    return expandLegacyContainer(a, type) ?? containerNode(a, type);
  }
  const node: Extract<FlowNode, { kind: 'action' }> = { kind: 'action', type, parameters: a?.parameters ?? {} };
  if (typeof a?.delayMs === 'number') node.delayMs = a.delayMs;
  if (typeof a?.timeout === 'number') node.timeout = a.timeout;
  if (typeof a?.continueOnError === 'boolean') node.continueOnError = a.continueOnError;
  return node;
}

function ruleToNode(r: LegacyRule): FlowNode | null {
  if (!r || r.on === false) return null;
  // Disabled rows (`enabled: false`): they do not run on the real press.
  const then = (r.then ?? []).filter((a) => (a as any)?.enabled !== false).map(legacyActionToNode);
  const els = (r.else ?? []).filter((a) => (a as any)?.enabled !== false).map(legacyActionToNode);
  const op = r.op ?? 'if';
  if (op === 'wait-until') {
    const cond = (r.cond ?? '').trim();
    if (!cond) return null;
    const timeoutMs = Number.isFinite(Number(r.timeoutMs)) ? Math.min(Math.max(0, Number(r.timeoutMs)), 120000) : 10000;
    if (!then.length && !els.length) return { kind: 'wait', ms: 0, until: cond, timeoutMs, pollMs: 100 };
    return { kind: 'sequence', nodes: [{ kind: 'wait', ms: 0, until: cond, timeoutMs, pollMs: 100 }, ...then] };
  }
  if (op === 'loop') {
    if (!then.length) return null;
    const delayMs = Number.isFinite(Number(r.delayMs)) ? Math.min(Math.max(0, Number(r.delayMs)), 60000) : 0;
    if (Number.isFinite(Number(r.count))) {
      return { kind: 'repeat', count: Math.min(Math.max(0, Math.floor(Number(r.count))), 1000), nodes: then, delayMs };
    }
    const whileCond = (r.while ?? r.cond ?? '').trim();
    if (!whileCond) return null;
    return { kind: 'repeat', while: whileCond, nodes: then, delayMs };
  }
  if (op === 'try-catch') {
    if (!then.length) return null;
    return { kind: 'try', try: then, catch: els };
  }
  const cond = (r.cond ?? '').trim();
  if (!cond) {
    if (!then.length && !els.length) return null;
    return { kind: 'sequence', nodes: then };
  }
  return { kind: 'if', cond, then, else: els };
}

/**
 * Builds the flow nodes for a specific press.
 * Also returns whether the key has executable content.
 *
 * Direct lists come from `pressActions[click|double|triple|long]`
 * (`actions[]` legacy = click); the `when` rules of the pressType are added
 * afterwards, same as in the client (useKeyEngine).
 */
export function buttonDataToNodes(data: any, pressType: PressType): { nodes: FlowNode[]; hasContent: boolean; mode: string } {
  const rawPa = data?.pressActions && typeof data.pressActions === 'object' ? data.pressActions : {};
  const shortActs: LegacyAction[] = Array.isArray(rawPa.click) && rawPa.click.length
    ? rawPa.click
    : (Array.isArray(data?.actions) ? data.actions : []);
  const kindActs: LegacyAction[] = pressType === 'short' ? shortActs
    : pressType === 'double' && Array.isArray(rawPa.double) ? rawPa.double
    : pressType === 'triple' && Array.isArray(rawPa.triple) ? rawPa.triple
    : pressType === 'long' && Array.isArray(rawPa.long) ? rawPa.long
    : pressType === 'touch-start' && (Array.isArray(rawPa['touch-start']) || Array.isArray((rawPa as any).touchStart) || Array.isArray((rawPa as any).press)) ? ((rawPa as any)['touch-start'] ?? (rawPa as any).touchStart ?? (rawPa as any).press)
    : pressType === 'touch-end' && (Array.isArray(rawPa['touch-end']) || Array.isArray((rawPa as any).touchEnd) || Array.isArray((rawPa as any).release)) ? ((rawPa as any)['touch-end'] ?? (rawPa as any).touchEnd ?? (rawPa as any).release)
    : [];
  const rules: LegacyRule[] = Array.isArray(data?.rules) ? data.rules : [];
  const mode = data?.mode ?? 'seq';
  const nodes: FlowNode[] = [];
  // Disabled rows (`enabled: false`): they do not run on the real press.
  const isOn = (a: any): boolean => (a as any)?.enabled !== false;

  // Base actions: they only belong to their pressType (same as the client).
  if (kindActs.length) {
    const onActs = kindActs.filter(isOn);
    if (mode === 'par') {
      nodes.push({ kind: 'parallel', branches: onActs.map((a) => [legacyActionToNode(a)]) });
    } else if (mode !== 'alt' || pressType !== 'short') {
      for (const a of onActs) nodes.push(legacyActionToNode(a));
    }
    // mode 'alt': the runner resolves it (persistent rotation) only on
    // 'short'. It is not expanded here; see executeButtonFlow.
  }

  // Rules whose `when` corresponds to this pressType.
  for (const r of rules) {
    if (!r || r.on === false) continue;
    const when = r.when ?? 'press';
    if (when === 'load' || when === 'timer' || when === 'var') continue; // -> automations
    const mapped = legacyTriggerToPress(when);
    // Physical-press alias for hold-to-mute (keep pressed):
    // 'touch-start'/'touchStart' and 'touch-end'/'touchEnd'/'release'.
    // NOTE: bare 'press' still means click/short (legacy compat).
    const alias: PressType | null =
      when === 'touchStart' || when === 'touch-start' ? 'touch-start'
      : when === 'release' || when === 'touchEnd' || when === 'touch-end' ? 'touch-end'
      : null;
    const rulePress: PressType | null = mapped ?? alias ?? (when as PressType);
    if (rulePress !== pressType) continue;
    const n = ruleToNode(r);
    if (n) nodes.push(n);
  }

  const hasContent = nodes.length > 0 || (mode === 'alt' && pressType === 'short' && shortActs.length > 0);
  return { nodes, hasContent, mode };
}

/** Button rules that must become automations (load/timer/var). */
export function buttonDataToAutomations(data: any, scope: { buttonId: string; pageId?: string; position?: number }): Array<{ when: string; node: FlowNode; everySec?: number; varName?: string }> {
  const out: Array<{ when: string; node: FlowNode; everySec?: number; varName?: string }> = [];
  const rules: LegacyRule[] = Array.isArray(data?.rules) ? data.rules : [];
  for (const r of rules) {
    if (!r || r.on === false) continue;
    if (r.when !== 'load' && r.when !== 'timer' && r.when !== 'var') continue;
    const n = ruleToNode(r);
    if (!n) continue;
    if (r.when === 'timer') out.push({ when: 'timer', node: n, everySec: Math.max(1, Math.round(Number(r.every) || 5)) });
    else if (r.when === 'var' && r.vn) out.push({ when: 'var', node: n, varName: r.vn });
    else if (r.when === 'load') out.push({ when: 'load', node: n });
  }
  return out;
}

/** Does the key have rules/actions for a pressType (for the HW driver)? */
export function buttonHasTrigger(data: any, pressType: PressType): boolean {
  const { hasContent } = buttonDataToNodes(data, pressType);
  return hasContent;
}

/* ------------------------------------------------------------------ *
 * Encoder/dial triggers (item 232, Phase 2 of the plan +).
 *
 * Persisted form (Phase 4, `EncoderData` in db.ts): lists in
 * `data.triggers.cw` / `.ccw` and `data.triggers.push.{short,long,double,
 * triple}`. Deliberately OUTSIDE the button `PressType` union
 * (adding `rotate` there would break existing logs/UI). Each list accepts
 * TWO forms, same as the rest of the system:
 * - already-built flow nodes (`{kind:'action', ...}`, the Phase 4
 *   example form) → used as-is;
 * - legacy UI actions (`{type, parameters}`, the form the
 *   web inspector produces) → converted with `legacyActionToNode`.
 * Rows with `enabled === false` do not count (same rule as
 * `buttonDataToNodes`). `touch`/`longTouch`/`swipe` are reserved
 * for the touch strip (item 233): from that phase they run as
 * flat lists (`touch` short tap, `longTouch` long press,
 * `swipe` sweep with from/to).
 * ------------------------------------------------------------------ */

export type EncoderRotateTrigger = 'cw' | 'ccw';
export type EncoderStripTrigger = 'touch' | 'longTouch' | 'swipe';
export type EncoderPushPressType = Extract<PressType, 'short' | 'long' | 'double' | 'triple'>;
export type EncoderTriggerKey =
  | EncoderRotateTrigger
  | EncoderStripTrigger
  | { push: EncoderPushPressType };

function encoderListToNodes(raw: unknown): FlowNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: FlowNode[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    if ((item as any).enabled === false) continue;
    if (typeof (item as any).kind === 'string') {
      nodes.push(item as FlowNode);
    } else if (typeof (item as any).type === 'string' && (item as any).type) {
      nodes.push(legacyActionToNode(item as LegacyAction));
    }
  }
  return nodes;
}

/** Executable nodes of the indicated encoder trigger (empty = no flow). */
export function encoderDataToNodes(
  data: any,
  trigger: EncoderTriggerKey,
): { nodes: FlowNode[]; hasContent: boolean } {
  const triggers = data?.triggers && typeof data.triggers === 'object' ? data.triggers : {};
  const raw = typeof trigger === 'string'
    ? triggers[trigger]
    : (triggers.push && typeof triggers.push === 'object' ? triggers.push[trigger.push] : undefined);
  const nodes = encoderListToNodes(raw);
  return { nodes, hasContent: nodes.length > 0 };
}

/** Does the encoder have a flow for this gesture? (HW driver + Test). */
export function encoderHasTrigger(data: any, trigger: EncoderTriggerKey): boolean {
  return encoderDataToNodes(data, trigger).hasContent;
}
