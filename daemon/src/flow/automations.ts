/**
 * Gestor de automatizaciones globales: eventos, timers y cambios de variable.
 *
 * - `timer`: un setInterval por automatización (unref, no bloquea la salida).
 * - `var`: se evalúa vía `handleVariableChange(name)`.
 * - `event`: se evalúa vía `handleEvent(event, payload)`.
 * - `load`: se evalúa vía `handlePageLoad(pageId)` (página abierta).
 * - `time`/`interval`/`when` (A2): los evalúa un tick interno de 1s
 *   (unref) sobre la última lista cargada con `startGlobal`/`reload`.
 * - `change`: como `var`, pero comparando contra el último valor conocido
 *   por (automatización, trigger); la primera lectura tras arrancar solo
 *   memoriza.
 * - `start`: una vez al primer `startGlobal` del proceso; `reload` (CRUD)
 *   nunca lo re-dispara.
 *
 * `startsOf = [trigger, ...also]`: todo handler itera esa lista.
 *
 * Además sincroniza las reglas de botón `load`/`timer`/`var` (KeyInspector)
 * como automatizaciones con scope, para que funcionen con la UI cerrada.
 *
 * Costura de tests: `deps.now` inyecta el reloj (defecto `Date.now`);
 * `tick()` ejecuta una pasada de evaluación sin timers reales.
 */
import type { Automation, AutomationTrigger, FlowContext, FlowNode, FlowVar } from './types';
import { startsOfAutomation } from './types';
import { buttonDataToAutomations } from './migrate';
import { baseEnv, ev } from './expressions';

export interface AutomationRunner {
  execute(nodes: FlowNode[], ctx: FlowContext, opts?: { runLabel?: string; timeout?: number; runId?: string; automationId?: string; source?: string; times?: number }): Promise<{ success: boolean; error?: string; runId?: string; cancelled?: boolean; duration?: number }>;
  log(level: string, message: string, meta?: any): void;
  emit(event: string, payload: any): void;
  getButtonsByPage?(pageId: string): Array<{ id: string; page_id: string; position: number; data: any }>;
  listPages?(): Array<{ id: string; profile_id: string }>;
  /** Variables globales del motor (para `when`/`change`); opcionales en fakes. */
  getVar?(name: string): FlowVar | undefined;
  listVars?(): FlowVar[];
  /** Registra un gate (busy/only/cooldown) en el historial; opcional en fakes. */
  recordGate?(info: { automationId: string; name: string; at: number; reason: string }): void;
  /** Cancela un run en curso por runId (stop de A4/A6); opcional en fakes. */
  cancel?(runId: string): boolean;
}

export interface AutomationManagerDeps {
  /** Reloj inyectable (tests con reloj falso). Defecto: Date.now. */
  now?: () => number;
  /** Espera entre rondas de repeat (A4). Defecto: setTimeout real. */
  sleep?: (ms: number) => Promise<void>;
  setIntervalFn?: (fn: () => void, ms: number) => any;
  clearIntervalFn?: (h: any) => void;
}

interface TimerEntry {
  timer: ReturnType<typeof setInterval>;
  automationId: string;
}

const BUTTON_AUTO_PREFIX = 'btn:';

export class AutomationManager {
  private runner: AutomationRunner;
  private deps: AutomationManagerDeps;
  private timers = new Map<string, TimerEntry>();
  private buttonAutos: Automation[] = [];
  /** Última lista global cargada (startGlobal/reload): la evalúa el tick. */
  private globals: Automation[] = [];
  private tickTimer: any = null;
  /** `start` solo en el primer startGlobal del proceso (no en reloads). */
  private processStarted = false;
  // Estado por trigger (clave `${autoId}#${indice en startsOf}`).
  private timeFired = new Map<string, string>();
  private intervalDue = new Map<string, { everyMs: number; dueAt: number }>();
  private whenState = new Map<string, { armed: boolean; since?: number; lastError?: string }>();
  private changeSeen = new Map<string, string>();
  /** A3: una ejecución viva por automatización; lastRun para cooldown. */
  private runningByAuto = new Map<string, { stopRequested: boolean; runId?: string; promise: Promise<any> }>();
  private lastRunAt = new Map<string, number>();

  constructor(runner: AutomationRunner, deps: AutomationManagerDeps = {}) {
    this.runner = runner;
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** Arranca timers de automatizaciones globales (llamar tras init). */
  startGlobal(automations: Automation[]): void {
    this.globals = automations ?? [];
    const firstStart = !this.processStarted;
    this.processStarted = true;
    for (const a of this.globals) {
      if (!a || a.enabled === false) continue;
      startsOfAutomation(a).forEach((t, i) => {
        if (t.kind === 'timer') this.startTimer(a, i);
        else if (t.kind === 'start' && firstStart) {
          void this.fire(a, { trigger: 'start', timestamp: this.now(), source: 'trigger' });
        }
      });
    }
    this.ensureTick();
  }

  /** Tick interno de 1s para time/interval/when (unref; solo si hay triggers de reloj). */
  private ensureTick(): void {
    if (this.tickTimer) return;
    const needsTick = (list: Automation[]) =>
      list.some((a) => a && a.enabled !== false && startsOfAutomation(a).some((t) => t.kind === 'time' || t.kind === 'interval' || t.kind === 'when'));
    if (!needsTick(this.globals)) return;
    const setFn = this.deps.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
    this.tickTimer = setFn(() => this.tick(), 1000);
    if (typeof this.tickTimer?.unref === 'function') this.tickTimer.unref();
  }

  /** Una pasada de evaluación de triggers de reloj (tests: llamarla a mano). */
  tick(): void {
    const now = this.now();
    const date = new Date(now);
    const minuteKey = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()} ${date.getHours()}:${date.getMinutes()}`;
    const hhmm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    const isoDay = ((date.getDay() + 6) % 7) + 1;
    for (const a of this.globals) {
      if (!a || a.enabled === false) continue;
      startsOfAutomation(a).forEach((t, i) => {
        const key = `${a.id}#${i}`;
        if (t.kind === 'time') this.checkTime(a, t, key, minuteKey, hhmm, isoDay);
        else if (t.kind === 'interval') this.checkInterval(a, t, key, now);
        else if (t.kind === 'when') this.checkWhen(a, t, key, now);
      });
    }
  }

  private checkTime(a: Automation, t: Extract<AutomationTrigger, { kind: 'time' }>, key: string, minuteKey: string, hhmm: string, isoDay: number): void {
    if (hhmm !== t.at) return;
    if (t.days?.length && !t.days.includes(isoDay)) return;
    if (this.timeFired.get(key) === minuteKey) return;
    this.timeFired.set(key, minuteKey);
    void this.fire(a, { trigger: 'time', timestamp: this.now(), source: 'trigger' });
  }

  private checkInterval(a: Automation, t: Extract<AutomationTrigger, { kind: 'interval' }>, key: string, now: number): void {
    const everyMs = Math.max(1, Math.round(Number(t.everyMin) || 0)) * 60_000;
    const plan = this.intervalDue.get(key);
    // Sin plan o con otro everyMin: (re)arma sin disparar (DashHub igual).
    if (!plan || plan.everyMs !== everyMs) {
      this.intervalDue.set(key, { everyMs, dueAt: now + everyMs });
      return;
    }
    if (now >= plan.dueAt) {
      this.intervalDue.set(key, { everyMs, dueAt: now + everyMs });
      void this.fire(a, { trigger: 'interval', timestamp: now, source: 'trigger' });
    }
  }

  private evalExpression(cond: string): boolean {
    const vars = (this.runner.listVars?.() ?? []).map((v) => ({ n: v.name, v: v.value }));
    return !!ev(cond, baseEnv(vars, '', ''));
  }

  private evalCond(cond: string, key?: string): boolean {
    try {
      const ok = this.evalExpression(cond);
      if (key) {
        const st = this.whenState.get(key);
        if (st) st.lastError = undefined;
      }
      return ok;
    } catch (e) {
      // Log solo al cambiar el error (un tick de 1s no debe spamear el log).
      const msg = e instanceof Error ? e.message : String(e);
      if (key) {
        const st = this.whenState.get(key);
        if (st && st.lastError !== msg) {
          st.lastError = msg;
          this.runner.log('error', `Condición inválida «${cond}»: ${msg}`, {});
        }
      }
      return false;
    }
  }

  private checkWhen(a: Automation, t: Extract<AutomationTrigger, { kind: 'when' }>, key: string, now: number): void {
    let st = this.whenState.get(key);
    if (!st) {
      st = { armed: true };
      this.whenState.set(key, st);
    }
    const trueNow = this.evalCond(t.cond, key);
    if (!trueNow) {
      st.armed = true;
      st.since = undefined;
      return;
    }
    if (st.since === undefined) st.since = now;
    const holdMs = Math.max(0, Number(t.holdSec ?? 0)) * 1000;
    if (st.armed && now - st.since >= holdMs) {
      st.armed = false;
      void this.fire(a, { trigger: 'when', timestamp: now, source: 'trigger' });
    }
  }

  /** (Re)sincroniza reglas load/timer/var de teclas como automatizaciones. */
  syncButtons(
    buttons: Array<{ id: string; page_id: string; position: number; data: any }>,
  ): void {
    // Parar timers de botón anteriores.
    for (const [key, entry] of [...this.timers.entries()]) {
      if (entry.automationId.startsWith(BUTTON_AUTO_PREFIX)) {
        clearInterval(entry.timer);
        this.timers.delete(key);
      }
    }
    this.buttonAutos = [];
    for (const b of buttons ?? []) {
      let rules: Array<{ when: string; node: FlowNode; everySec?: number; varName?: string }>;
      try {
        rules = buttonDataToAutomations(b.data, { buttonId: b.id, pageId: b.page_id, position: b.position });
      } catch { continue; }
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        const auto: Automation = {
          id: `${BUTTON_AUTO_PREFIX}${b.id}:${r.when}:${i}`,
          name: `Tecla ${b.position} (${r.when})`,
          enabled: true,
          trigger: r.when === 'timer'
            ? { kind: 'timer', everySec: r.everySec ?? 5 }
            : r.when === 'var'
              ? { kind: 'var', varName: r.varName ?? '' }
              : { kind: 'load' },
          nodes: [r.node],
          scope: { buttonId: b.id, pageId: b.page_id, position: b.position },
          created_at: this.now(),
          updated_at: this.now(),
        };
        this.buttonAutos.push(auto);
        if (r.when === 'timer') this.startTimer(auto, 0);
      }
    }
  }

  stopAll(): void {
    for (const [, entry] of this.timers) clearInterval(entry.timer);
    this.timers.clear();
    if (this.tickTimer) {
      (this.deps.clearIntervalFn ?? clearInterval)(this.tickTimer);
      this.tickTimer = null;
    }
  }

  /** Releer globales (tras CRUD): para timers viejos y arranca de nuevo. */
  reload(automations: Automation[]): void {
    for (const [key, entry] of [...this.timers.entries()]) {
      if (!entry.automationId.startsWith(BUTTON_AUTO_PREFIX)) {
        clearInterval(entry.timer);
        this.timers.delete(key);
      }
    }
    this.startGlobal(automations);
  }

  private varValue(name: string): { known: boolean; value: any } {
    const list = this.runner.listVars?.();
    if (Array.isArray(list)) {
      const v = list.find((x) => x.name === name);
      return { known: !!v, value: v?.value };
    }
    const v = this.runner.getVar?.(name);
    return { known: v !== undefined, value: v?.value };
  }

  handleVariableChange(varName: string, automations: Automation[]): void {
    const all = [...automations, ...this.buttonAutos];
    const now = this.now();
    for (const a of all) {
      if (!a || a.enabled === false) continue;
      startsOfAutomation(a).forEach((t, i) => {
        if (t.kind === 'var' && t.varName === varName) {
          void this.fire(a, { trigger: 'var', varName, timestamp: now, source: 'trigger' });
        } else if (t.kind === 'change' && t.varName === varName) {
          const cur = this.varValue(varName);
          // Sin lectura de vars (fake sin deps): degrada a `var` (dispara).
          if (!this.runner.listVars && !this.runner.getVar) {
            void this.fire(a, { trigger: 'change', varName, timestamp: now, source: 'trigger' });
            return;
          }
          const key = `${a.id}#${i}`;
          const serialized = cur.known ? JSON.stringify(cur.value ?? null) : '__ausente__';
          const prev = this.changeSeen.get(key);
          this.changeSeen.set(key, serialized);
          if (prev === undefined) return; // primera lectura: solo memoriza
          if (prev !== serialized) {
            void this.fire(a, { trigger: 'change', varName, timestamp: now, source: 'trigger' });
          }
        }
      });
    }
  }

  handleEvent(event: string, payload: any, automations: Automation[]): void {
    for (const a of automations ?? []) {
      if (!a || a.enabled === false) continue;
      if (startsOfAutomation(a).some((t) => t.kind === 'event' && t.event === event)) {
        void this.fire(a, { trigger: `event:${event}`, timestamp: this.now(), source: 'trigger', ...(payload ?? {}) });
      }
    }
  }

  handlePageLoad(pageId: string, globals: Automation[] = []): void {
    for (const a of this.buttonAutos) {
      if (a.trigger?.kind !== 'load') continue;
      if (a.scope?.pageId && a.scope.pageId !== pageId) continue;
      void this.fire(a, { trigger: 'load', pageId, buttonId: a.scope?.buttonId, position: a.scope?.position, timestamp: this.now(), source: 'trigger' });
    }
    for (const a of globals ?? []) {
      if (!a || a.enabled === false) continue;
      if (startsOfAutomation(a).some((t) => t.kind === 'load')) {
        void this.fire(a, { trigger: 'load', pageId, timestamp: this.now(), source: 'trigger' });
      }
    }
  }

  private startTimer(a: Automation, triggerIndex: number): void {
    const t = startsOfAutomation(a)[triggerIndex];
    const everySec = Math.max(1, Math.round(Number((t as any)?.everySec) || 5));
    const key = `${a.id}#${triggerIndex}`;
    if (this.timers.has(key)) return;
    const timer = setInterval(() => {
      void this.fire(a, {
        trigger: 'timer',
        pageId: a.scope?.pageId,
        buttonId: a.scope?.buttonId,
        position: a.scope?.position,
        timestamp: this.now(),
        source: 'trigger',
      });
    }, everySec * 1000);
    if (typeof (timer as any).unref === 'function') (timer as any).unref();
    this.timers.set(key, { timer, automationId: a.id });
  }

  /** Registra un gate en el historial (best-effort) + log informativo. */
  private recordGate(a: Automation, reason: string): void {
    const at = this.now();
    try {
      this.runner.recordGate?.({ automationId: a.id, name: a.name, at, reason });
    } catch { /* el historial nunca tumba el disparo */ }
    this.runner.log('info', `Automatización gate ${reason}: ${a.name}`, { automationId: a.id, reason });
  }

  /**
   * Disparo con puertas (orden fijado en A3: busy → only → cooldown).
   * - busy: ya corre (si hay repeat y el disparo es por trigger, es la
   *   señal de stop de A4: se marca stopRequested y se intenta cancelar).
   * - only: expresión falsa o inválida ⇒ no ejecuta (manual también respeta).
   * - cooldown: solo disparos por trigger (manual lo salta: lo pide ahora).
   */
  private fire(a: Automation, ctx: FlowContext): void {
    this.launch(a, ctx);
  }

  private launch(a: Automation, ctx: FlowContext):
    | { kind: 'started'; entry: { stopRequested: boolean; runId?: string; promise: Promise<any> }; promise: Promise<any> }
    | { kind: 'skipped'; reason: string; detail?: string } {
    const source = (ctx as any)?.source === 'manual' ? 'manual' : 'trigger';
    const running = this.runningByAuto.get(a.id);
    if (running) {
      if (a.repeat && source === 'trigger') {
        // Re-disparar un loop again/until en curso = parar (semántica DashHub).
        this.requestStop(a.id);
        return { kind: 'skipped', reason: 'busy' };
      }
      this.recordGate(a, 'busy');
      return { kind: 'skipped', reason: 'busy' };
    }
    if (a.only?.cond) {
      let ok = false;
      try {
        ok = this.evalExpression(a.only.cond);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.runner.log('error', `Puerta only inválida en ${a.name}: ${msg}`, { automationId: a.id });
        this.recordGate(a, `only:error:${msg}`);
        return { kind: 'skipped', reason: 'only', detail: `only:error:${msg}` };
      }
      if (!ok) {
        this.recordGate(a, 'only:false');
        return { kind: 'skipped', reason: 'only' };
      }
    }
    if (source !== 'manual' && a.cooldown) {
      const last = this.lastRunAt.get(a.id);
      if (last !== undefined && this.now() - last < a.cooldown * 1000) {
        this.recordGate(a, 'cooldown');
        return { kind: 'skipped', reason: 'cooldown' };
      }
    }
    const entry: { stopRequested: boolean; runId?: string; promise: Promise<any> } = {
      stopRequested: false,
      promise: Promise.resolve(undefined),
    };
    this.runningByAuto.set(a.id, entry);
    this.lastRunAt.set(a.id, this.now());
    const promise = this.executeWithRepeat(a, { ...ctx, source }, entry);
    entry.promise = promise;
    const cleanup = () => {
      if (this.runningByAuto.get(a.id) === entry) this.runningByAuto.delete(a.id);
    };
    promise.then(cleanup, cleanup);
    return { kind: 'started', entry, promise };
  }

  /**
   * Run-manual (A6): respeta `only`, salta `cooldown` (decisión PM).
   * - busy (ya corre, también en loops) ⇒ {skipped:'busy'}
   * - only ⇒ {skipped:'conditions', errors:['only:false'|error]}
   * - loop again/until ⇒ {started:true, runId} sin esperar
   * - resto: espera hasta 5s por la ronda y devuelve su resultado;
   *   si no termina, {started:true, runId}.
   * No mira `enabled`: el endpoint es una orden explícita del usuario.
   */
  async runNow(a: Automation): Promise<any> {
    const out = this.launch(a, { trigger: 'manual', source: 'manual', timestamp: this.now() });
    if (out.kind === 'skipped') {
      if (out.reason === 'busy') return { skipped: 'busy', errors: [] as string[] };
      if (out.reason === 'cooldown') return { started: true }; // inalcanzable: manual salta cooldown
      return { skipped: 'conditions', errors: [out.detail ?? 'only:false'] };
    }
    const isLoop = !!a.repeat && (a.repeat.mode === 'again' || a.repeat.mode === 'until');
    if (isLoop) return { started: true, runId: out.entry.runId };
    const TIMEOUT = Symbol('timeout');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), 5000);
      if (typeof (timer as any).unref === 'function') (timer as any).unref();
    });
    try {
      const res: any = await Promise.race([out.promise, timeoutPromise]);
      if (res === TIMEOUT) return { started: true, runId: out.entry.runId };
      return {
        success: res?.success !== false,
        cancelled: !!res?.cancelled,
        runId: res?.runId ?? out.entry.runId,
        duration: res?.duration ?? 0,
        results: res?.results ?? [],
        errors: res?.error ? [res.error] : [],
        times: res?.times ?? 1,
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Detiene la ejecución viva de una automatización: marca stop (corta
   * entre rondas) y cancela el run en curso si hay runId asignado.
   * Devuelve false si no había nada corriendo.
   */
  requestStop(automationId: string): boolean {
    const entry = this.runningByAuto.get(automationId);
    if (!entry) return false;
    entry.stopRequested = true;
    if (entry.runId) {
      try { this.runner.cancel?.(entry.runId); } catch { /* noop */ }
    }
    return true;
  }

  /** IDs de automatizaciones en ejecución (actividad A5/A6). */
  runningIds(): string[] {
    return [...this.runningByAuto.keys()];
  }

  private sleepMs(ms: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(ms);
    return new Promise((r) => { const t = setTimeout(r, ms); if (typeof (t as any).unref === 'function') (t as any).unref(); });
  }

  /**
   * Ejecuta la automatización (1 ronda sin repeat; bucle con repeat).
   * again: hasta stop/error. until: hasta times/seconds/cond entre rondas.
   * Pausa clamp [0.05, 3600]s (respiro mínimo anti-CPU de DashHub).
   * Cada ronda lleva runId propio (cancelable) y `times` = nº de ronda.
   */
  private async executeWithRepeat(a: Automation, ctx: FlowContext, entry: { stopRequested: boolean; runId?: string }): Promise<any> {
    this.runner.emit('automation.triggered', { automationId: a.id, name: a.name, trigger: a.trigger, timestamp: this.now() });
    const nodes = a.scriptId ? [{ kind: 'script', scriptId: a.scriptId, inputs: a.inputs } as FlowNode] : (a.nodes ?? []);
    const repeat = a.repeat ?? null;
    const pauseMs = Math.min(Math.max(Number(repeat?.pauseSec ?? 1) || 1, 0.05), 3600) * 1000;
    const begun = this.now();
    let rounds = 0;
    let last: any = { success: true, cancelled: false, results: [], duration: 0 };
    try {
      for (;;) {
        if (entry.stopRequested) break;
        const runId = globalThis.crypto?.randomUUID?.() ?? `run-${this.now()}-${rounds}`;
        entry.runId = runId;
        const r: any = await this.runner.execute(nodes, ctx, {
          runLabel: `automation:${a.id}`, runId,
          automationId: a.id, source: (ctx as any)?.source,
          ...(repeat ? { times: rounds + 1 } : {}),
        });
        rounds += 1;
        last = r ?? { success: true };
        entry.runId = undefined;
        if (!last.success || entry.stopRequested) break;
        if (!repeat) break;
        if (repeat.mode === 'until') {
          if (repeat.times !== undefined && rounds >= repeat.times) break;
          if (repeat.seconds !== undefined && this.now() - begun >= repeat.seconds * 1000) break;
          if (repeat.cond) {
            let done = false;
            try { done = this.evalExpression(repeat.cond); }
            catch (e) {
              this.runner.log('error', `repeat.cond inválida en ${a.name}: ${e instanceof Error ? e.message : e}`, { automationId: a.id });
              break;
            }
            if (done) break;
          }
        }
        await this.sleepMs(pauseMs);
        if (entry.stopRequested) break;
      }
    } catch (error) {
      this.runner.log('error', `Automatización error: ${a.name} - ${error instanceof Error ? error.message : error}`, { automationId: a.id });
      return { success: false, cancelled: false, error: error instanceof Error ? error.message : String(error), times: rounds };
    }
    if (!last?.success) {
      this.runner.log('error', `Automatización fallida: ${a.name}`, { automationId: a.id, error: last?.error });
    }
    return { ...last, times: rounds };
  }
}
