/**
 * jobs/manager.ts — Anti-hang system for long-running operations.
 *
 * Problem it solves: `git clone`, `bun/npm install`, `bun run build` and the
 * Elgato runtime startup can take minutes or hang (slow network,
 * interactive prompt, zombie child process). Previously each call site used its own
 * `Promise.race` with timeout, with no heartbeat or global cancellation: a hang
 * left staging dangling and the UI not knowing if it was still alive.
 *
 * Design:
 * - `JobManager.run(key, fn, opts)`: registers the job, runs `fn(ctx)` with
 *   `ctx.beat(msg)` to heartbeat, and a watchdog that every `checkMs` checks
 *   `Date.now() - lastBeat > timeoutMs` → marks timeout, calls
 *   `opts.onTimeout?.()` (e.g. `proc.kill()`), and rejects. `ctx.cancelled`
 *   + `ctx.throwIfCancelled()` enable cooperative cancellation.
 * - `spawnJob argv`: helper for `Bun.spawn` with a real timeout (SIGTERM +
 *   SIGKILL after a grace period), bounded stderr capture and optional heartbeat.
 * - API: `list()` for `GET /api/v1/jobs`, `cancel(id)` for
 *   `POST /api/v1/jobs/:id/cancel`. WS: the importer already emits
 *   `plugin.install-progress`; the manager exposes `onEvent` to bridge it to
 *   `job.progress` if desired.
 */

export interface JobInfo {
  id: string;
  key: string;
  stage: string;
  message: string;
  startedAt: number;
  lastBeatAt: number;
  timeoutMs: number;
  status: 'running' | 'done' | 'error' | 'timeout' | 'cancelled';
  error?: string | null;
}

export interface JobContext {
  /** Updates heartbeat + stage/message visible at GET /api/v1/jobs. */
  beat: (stage?: string, message?: string) => void;
  /** True if someone called cancel(id). */
  readonly cancelled: boolean;
  /** Throws if cancelled (to abort long loops). */
  throwIfCancelled: () => void;
  /** Job id (for logs). */
  readonly jobId: string;
}

export interface RunOpts {
  timeoutMs?: number;
  /** How often the watchdog checks the heartbeat (ms). */
  checkMs?: number;
  /** Called on expiry: kill the child process, close the server, etc. */
  onTimeout?: () => void;
  /** Progress bridge (e.g. WS broadcast). */
  onEvent?: (info: JobInfo) => void;
}

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000; // 15 min by default (including the DeckCal build)
const DEFAULT_CHECK_MS = 5_000;

let seq = 0;

export class JobManager {
  private jobs = new Map<string, JobInfo & { cancelRequested: boolean; timer: ReturnType<typeof setInterval> | null }>();

  public list(): JobInfo[] {
    return [...this.jobs.values()].map(({ cancelRequested: _c, timer: _t, ...info }) => ({ ...info }));
  }

  public get(id: string): JobInfo | null {
    const j = this.jobs.get(id);
    if (!j) return null;
    const { cancelRequested: _c, timer: _t, ...info } = j;
    return { ...info };
  }

  public cancel(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j || j.status !== 'running') return false;
    j.cancelRequested = true;
    j.stage = 'cancel';
    j.message = 'Cancelación solicitada…';
    j.lastBeatAt = Date.now();
    this.emit({ ...j });
    return true;
  }

  private emit(info: JobInfo): void {
    try { this.onEvent?.(info); } catch {}
  }

  public onEvent: ((info: JobInfo) => void) | null = null;

  /** Runs fn with a watchdog. Rejects with Error('timeout' | 'cancelado'). */
  public async run<T>(key: string, fn: (ctx: JobContext) => Promise<T>, opts: RunOpts = {}): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const checkMs = opts.checkMs ?? DEFAULT_CHECK_MS;
    const id = `job_${Date.now()}_${(seq += 1)}`;
    const rec = {
      id, key, stage: 'start', message: 'Iniciando…',
      startedAt: Date.now(), lastBeatAt: Date.now(), timeoutMs,
      status: 'running' as const, error: null as string | null,
      cancelRequested: false, timer: null as ReturnType<typeof setInterval> | null,
    };
    this.jobs.set(id, rec);
    const snapshot = (): JobInfo => {
      const { cancelRequested: _c, timer: _t, ...info } = rec;
      return { ...info };
    };
    if (opts.onEvent) {
      try { opts.onEvent(snapshot()); } catch {}
    }
    this.emit(snapshot());

    const ctx: JobContext = {
      jobId: id,
      get cancelled() { return rec.cancelRequested; },
      throwIfCancelled: () => {
        if (rec.cancelRequested) throw new Error(`Job ${id} (${key}) cancelado`);
      },
      beat: (stage?: string, message?: string) => {
        rec.lastBeatAt = Date.now();
        if (stage) rec.stage = stage;
        if (message !== undefined) rec.message = message;
        if (opts.onEvent) {
          try { opts.onEvent(snapshot()); } catch {}
        }
        this.emit(snapshot());
      },
    };

    let settled = false;
    const finish = (status: JobInfo['status'], error?: string | null): void => {
      if (settled) return;
      settled = true;
      rec.status = status;
      rec.error = error ?? null;
      if (rec.timer) { clearInterval(rec.timer); rec.timer = null; }
      if (opts.onEvent) {
        try { opts.onEvent(snapshot()); } catch {}
      }
      this.emit(snapshot());
      // Keep the record for 5 min for diagnostics, then purge it.
      setTimeout(() => { this.jobs.delete(id); }, 5 * 60 * 1000).unref?.();
    };

    return new Promise<T>((resolve, reject) => {
      rec.timer = setInterval(() => {
        if (settled) return;
        if (rec.cancelRequested) {
          finish('cancelled', 'Cancelado por el usuario');
          try { opts.onTimeout?.(); } catch {}
          reject(new Error(`Job ${id} (${key}) cancelado`));
          return;
        }
        if (Date.now() - rec.lastBeatAt > timeoutMs) {
          finish('timeout', `Timeout ${Math.round(timeoutMs / 1000)}s sin progreso en ${key} (stage: ${rec.stage})`);
          try { opts.onTimeout?.(); } catch {}
          reject(new Error(`Timeout ${Math.round(timeoutMs / 1000)}s sin progreso en ${key} (stage: ${rec.stage})`));
        }
      }, checkMs);
      // Unref so tests do not keep the daemon alive.
      (rec.timer as any)?.unref?.();

      fn(ctx).then(
        (v) => { finish('done'); resolve(v); },
        (e) => {
          if (rec.cancelRequested) finish('cancelled', e instanceof Error ? e.message : String(e));
          else finish('error', e instanceof Error ? e.message : String(e));
          reject(e);
        }
      );
    });
  }
}

/** Daemon singleton (shared by the loader/importer). */
let singleton: JobManager | null = null;
export function getJobManager(): JobManager {
  if (!singleton) singleton = new JobManager();
  return singleton;
}

export interface SpawnResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  stderrTail: string;
}

/**
 * `Bun.spawn` with a REAL timeout + cooperative cancellation + heartbeat.
 * Kills with SIGTERM and, after a 2 s grace period, SIGKILL. Never leaves zombies.
 */
export async function spawnJob(
  argv: string[],
  opts: {
    cwd?: string;
    env?: Record<string, string>;
    timeoutMs: number;
    ctx?: JobContext;
    /** Heartbeat every N bytes on stderr/stdout (for long builds). */
    beatOnOutput?: (stage: string, message: string) => void;
  }
): Promise<SpawnResult> {
  let proc: any;
  try {
    proc = Bun.spawn(argv, { windowsHide: true, 
      cwd: opts.cwd,
      env: opts.env as any,
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (e) {
    throw new Error(`No se pudo lanzar ${argv[0]}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const deadline = Date.now() + opts.timeoutMs;
  let stderrTail = '';
  const pump = (async () => {
    try {
      const reader = (proc.stderr as any)?.getReader?.();
      if (!reader) {
        try { stderrTail = (await new Response(proc.stderr).text()).slice(-800); } catch {}
        return;
      }
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stderrTail = (stderrTail + dec.decode(value)).slice(-800);
        opts.beatOnOutput?.('deps', `…${stderrTail.slice(-120)}`);
        if (Date.now() > deadline) break;
      }
    } catch {}
  })();

  const exited: Promise<number> = proc.exited;
  let timedOut = false;
  const winner = await Promise.race([
    exited.then(() => 'done' as const),
    (async () => {
      for (;;) {
        await new Promise((r) => setTimeout(r, 500));
        if (opts.ctx?.cancelled) return 'cancel' as const;
        if (Date.now() > deadline) return 'timeout' as const;
        try {
          const code = proc.exitCode;
          if (code !== null && code !== undefined) return 'done' as const;
        } catch {}
      }
    })(),
  ]);
  if (winner !== 'done') {
    timedOut = winner === 'timeout';
    try { proc.kill('SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 2000));
    try {
      if (proc.exitCode === null || proc.exitCode === undefined) proc.kill('SIGKILL');
    } catch {}
    try { await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]); } catch {}
  } else {
    try { await exited; } catch {}
  }
  try { await Promise.race([pump, new Promise((r) => setTimeout(r, 1000))]); } catch {}
  return {
    exitCode: (proc.exitCode ?? null) as number | null,
    timedOut,
    cancelled: winner === 'cancel' || !!opts.ctx?.cancelled,
    stderrTail,
  };
}
