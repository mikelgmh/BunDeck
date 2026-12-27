/**
 * button-swap-serialized.test.ts — regression test for the bounce when moving keys.
 * Pure replica (no imports) of the problem and the fix:
 *  - bug: two in-flight POST /buttons/reorder calls for the SAME button could land
 *    in the DB in reverse start order (network) and the stale intent would overwrite the
 *    latest one → on reload the key "bounced back" to its previous position.
 *  - fix: the frontend chains them FIFO (swapChain) + the broadcast carries a
 *    mutationId so its own echo is ignored without reloading.
 * Buttons carry ACTIONS to prove the reorder only touches positions.
 */

import { describe, it, expect } from 'bun:test';

interface Action { id: string; type: string; parameters: Record<string, unknown> }
interface Row { id: string; pageId: string; position: number; label: string; actions: Action[] }

const shell = (command: string): Action => ({ id: `a-${command}`, type: 'shell.shell', parameters: { command } });
const http = (url: string): Action => ({ id: `a-${url}`, type: 'http.http', parameters: { url, method: 'GET' } });

function seed(): Row[] {
  return [
    { id: 'A', pageId: 'p1', position: 0, label: 'Shell', actions: [shell('notepad.exe')] },
    { id: 'B', pageId: 'p1', position: 1, label: 'HTTP', actions: [http('http://luz/salon')] },
  ];
}

// Replica of DatabaseService.reorderButtons (atomic transaction per request)
function makeDb(initial: Row[]) {
  let rows: Row[] = initial.map((r) => ({ ...r, actions: r.actions.map((a) => ({ ...a })) }));
  return {
    reorder(pageId: string, order: Array<{ id: string; position: number }>) {
      const seen = new Set<number>();
      for (const o of order) {
        if (seen.has(o.position)) throw new Error(`duplicada: ${o.position}`);
        seen.add(o.position);
      }
      for (const o of order) {
        const row = rows.find((r) => r.id === o.id);
        if (!row) throw new Error(`no encontrado: ${o.id}`);
        if (row.pageId !== pageId) throw new Error(`no pertenece: ${o.id}`);
      }
      ordersLog.push(order.map((o) => ({ ...o })));
      for (const o of order) rows.find((r) => r.id === o.id)!.position = -1;
      for (const o of order) rows.find((r) => r.id === o.id)!.position = o.position;
    },
    pos: (id: string) => rows.find((r) => r.id === id)!.position,
    data: (id: string) => rows.find((r) => r.id === id)!,
  };
}
let ordersLog: Array<Array<{ id: string; position: number }>> = [];

// Visible grid to see them move (slot -> "label[nActions]")
function renderGrid(rows: Row[], slots: number): string[] {
  return Array.from({ length: slots }, (_, i) => {
    const b = rows.find((r) => r.position === i);
    return b ? `${b.label}[${b.actions.length}]` : '·';
  });
}

// WS echo with mutationId (replica of the daemon broadcast)
function makeEchoServer() {
  const broadcasts: Array<{ pageId: string; mutationId?: string }> = [];
  return {
    broadcasts,
    emitReordered(pageId: string, mutationId?: string) {
      broadcasts.push({ pageId, mutationId });
    },
    // The client ignores its own echo; someone else's triggers a reload
    shouldReload(pending: Set<string>, payload: { mutationId?: string }): boolean {
      if (payload.mutationId && pending.has(payload.mutationId)) {
        pending.delete(payload.mutationId);
        return false;
      }
      return true;
    },
  };
}

describe('button swap serializado (fix rebote)', () => {
  it('1. en vuelo sin orden: el intent stale pisa al último (rebote documentado)', async () => {
    ordersLog = [];
    const db = makeDb(seed());
    // Two concurrent reorders of the SAME button with actions (A: 0→5, A: 5→2).
    // The network reverses arrival: the latest lands first, then the stale one.
    const r2 = [{ id: 'A', position: 2 }]; // user's latest intent
    const r1 = [{ id: 'A', position: 5 }]; // first (stale)
    db.reorder('p1', r2);
    db.reorder('p1', r1);
    expect(db.pos('A')).toBe(5); // the stale one wins!
    expect(renderGrid([{ ...db.data('A') }, { ...db.data('B') }], 6)[2]).toBe('·');
    // Actions are not touched (the reorder only moves positions)…
    expect(db.data('A').actions).toEqual([shell('notepad.exe')]);
    // …but the final position is NOT the one the user left: it bounces back on reload.
  });

  it('2. cadena FIFO: el último movimiento gana y las acciones siguen intactas', async () => {
    ordersLog = [];
    const db = makeDb(seed());
    let chain: Promise<void> = Promise.resolve();
    const queue = (order: Array<{ id: string; position: number }>) => {
      chain = chain.then(async () => {
        db.reorder('p1', order);
      });
      return chain;
    };
    await queue([{ id: 'A', position: 5 }]);
    await queue([{ id: 'A', position: 2 }]);
    expect(ordersLog).toEqual([[{ id: 'A', position: 5 }], [{ id: 'A', position: 2 }]]);
    expect(db.pos('A')).toBe(2);
    expect(db.data('A').label).toBe('Shell');
    expect(db.data('A').actions).toEqual([shell('notepad.exe')]);
    expect(db.data('B').actions).toEqual([http('http://luz/salon')]);
    expect(renderGrid([{ ...db.data('A') }, { ...db.data('B') }], 6)).toEqual(
      ['·', 'HTTP[1]', 'Shell[1]', '·', '·', '·'],
    );
  });

  it('3. el broadcast lleva mutationId: eco propio se ignora, ajeno recarga', () => {
    const srv = makeEchoServer();
    const pending = new Set<string>(['mid-mio']);
    srv.emitReordered('p1', 'mid-mio');
    expect(srv.shouldReload(pending, srv.broadcasts[0])).toBe(false);
    expect(pending.size).toBe(0);
    srv.emitReordered('p1', 'mid-otro-cliente');
    expect(srv.shouldReload(pending, srv.broadcasts[1])).toBe(true);
    // Without mutationId (old clients/CLI): also reloads, breaking nothing
    srv.emitReordered('p1', undefined);
    expect(srv.shouldReload(pending, srv.broadcasts[2])).toBe(true);
  });
});
