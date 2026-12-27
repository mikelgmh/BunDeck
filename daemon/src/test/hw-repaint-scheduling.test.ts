/**
 * hw-repaint-scheduling.test.ts — regression for the bug "Emptying / moving keys
 * takes forever on the physical StreamDeck".
 *
 * Cause (daemon/src/hw-driver/streamdeck-driver.ts + api/routes.ts):
 *  - Every PUT/POST/DELETE/reorder did `await updateFromPage(pageId)` BEFORE
 *    responding: a FULL repaint (15-32 keys, canvas render + sequential
 *    USB) blocking the HTTP response → the UI looked frozen and emptying
 *    "never finished".
 *  - updateButtonsWithData fetched /api/v1/system/metrics
 *    (PowerShell, ~s) FOR EACH dynamic key, sequentially.
 *  - The frontend called updateStreamDeckButtons() even when SELECTING
 *    a key (each click = a full repaint).
 *
 * Fix (pure replicas here, no HID):
 *  1. routes respond first and repaint via scheduleUpdateFromPage()
 *     (150 ms debounce, coalesced).
 *  2. updateFromPage coalesces concurrent repaints (in-flight + queued).
 *  3. updateButtonsWithData fetches metrics ONCE per repaint.
 */

import { describe, it, expect } from 'bun:test';

// --- Replica of scheduleUpdateFromPage (debounce + coalesced) ---
function makeScheduler(execute: (pageId: string) => Promise<void>, delayMs = 20) {
  let pending: { pageId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  const schedule = (pageId: string) => {
    if (pending) clearTimeout(pending.timer);
    pending = {
      pageId,
      timer: setTimeout(() => {
        pending = null;
        void execute(pageId);
      }, delayMs),
    };
  };
  const pendingPage = () => pending?.pageId ?? null;
  return { schedule, pendingPage };
}

// --- Replica of updateFromPage with an in-flight + queued guard ---
function makeCoalescedUpdater(render: (pageId: string) => Promise<void>) {
  let inFlight = false;
  let queued: string | null = null;
  let calls = 0;
  const update = async (pageId: string): Promise<void> => {
    if (inFlight) {
      queued = pageId;
      return;
    }
    inFlight = true;
    try {
      calls += 1;
      await render(pageId);
    } finally {
      inFlight = false;
      const q = queued;
      queued = null;
      if (q) await update(q);
    }
  };
  return { update, calls: () => calls, isInFlight: () => inFlight };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('hw repaint scheduling (fix vaciar/reorder lento)', () => {
  it('1. N cambios seguidos colapsan en UN solo repintado diferido', async () => {
    let executions = 0;
    let lastPage = '';
    const { schedule } = makeScheduler(async (pageId) => {
      executions += 1;
      lastPage = pageId;
    }, 20);
    // Emptying + moving + editing in a burst (as the UI does when dragging)
    schedule('p1');
    schedule('p1');
    schedule('p1');
    schedule('p1');
    // The HTTP response would already be back: nothing ran yet (non-blocking)
    expect(executions).toBe(0);
    await sleep(60);
    expect(executions).toBe(1);
    expect(lastPage).toBe('p1');
  });

  it('2. la última página manda si cambia durante el debounce', async () => {
    const seen: string[] = [];
    const { schedule } = makeScheduler(async (pageId) => {
      seen.push(pageId);
    }, 20);
    schedule('p1');
    await sleep(5);
    schedule('p2');
    await sleep(60);
    expect(seen).toEqual(['p2']);
  });

  it('3. repintado concurrente: el 2º se encola, no se solapa', async () => {
    const order: string[] = [];
    const { update, calls } = makeCoalescedUpdater(async (pageId) => {
      order.push(`start:${pageId}`);
      await sleep(30);
      order.push(`end:${pageId}`);
    });
    const a = update('p1');
    // Another change arrives mid-flight (reorder right after emptying)
    await sleep(5);
    await update('p1');
    await a;
    // Two sequential renders, never overlapping: start,end,start,end
    expect(order).toEqual(['start:p1', 'end:p1', 'start:p1', 'end:p1']);
    expect(calls()).toBe(2);
  });

  it('4. métricas del sistema: UN fetch por repintado, no uno por tecla', async () => {
    let fetches = 0;
    const fetchMetrics = async () => {
      fetches += 1;
      await sleep(5);
      return { cpu: { usage: 42 } };
    };
    // Replica of the OLD loop: a fetch per dynamic key
    const oldRepaint = async (dynamicCount: number) => {
      fetches = 0;
      for (let i = 0; i < dynamicCount; i++) await fetchMetrics();
      return fetches;
    };
    // Replica of the NEW loop: one fetch reused by all
    const newRepaint = async (dynamicCount: number) => {
      fetches = 0;
      const metrics = dynamicCount > 0 ? await fetchMetrics() : null;
      for (let i = 0; i < dynamicCount; i++) {
        if (!metrics) throw new Error('sin métricas');
      }
      return fetches;
    };
    expect(await oldRepaint(8)).toBe(8); // the bug: 8 sequential PowerShell calls
    expect(await newRepaint(8)).toBe(1); // the fix: just 1
    expect(await newRepaint(0)).toBe(0); // no dynamics: 0 fetches
  });

  it('5. DELETE/vaciar responde sin esperar al repintado (no bloquea)', async () => {
    // Replica of the OLD handler: await updateFromPage before responding
    const oldDelete = async (repaint: () => Promise<void>) => {
      const t0 = Date.now();
      await repaint(); // blocks
      return Date.now() - t0;
    };
    // Replica of the NEW handler: schedule + immediate response
    const newDelete = async (scheduleFn: () => void) => {
      const t0 = Date.now();
      scheduleFn(); // does not block
      return Date.now() - t0;
    };
    const slowRepaint = () => sleep(80);
    const oldMs = await oldDelete(slowRepaint);
    let scheduled = false;
    const newMs = await newDelete(() => {
      scheduled = true;
      void slowRepaint();
    });
    expect(oldMs).toBeGreaterThanOrEqual(70); // blocked ~80 ms (in reality: seconds)
    expect(newMs).toBeLessThan(30); // responds instantly
    expect(scheduled).toBe(true); // but the repaint was scheduled
  });
});
