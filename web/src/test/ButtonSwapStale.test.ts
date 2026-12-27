import { describe, it, expect } from 'vitest';

/**
 * W2 — ButtonSwapStale (pure vitest, no components mounted).
 *
 * Faithful replica of the real code in web/src/composables/useStreamDeck.ts:
 * - handleSwap sets isSwapping=true, issues PUTs and NEVER updates currentButtons;
 *   unlocks at 100ms (modeled here with a synchronous expireSwap()).
 * - WS handler 'button.updated': if isSwapping it ignores, otherwise reload via loadButtons().
 * - The swap's own PUTs trigger a button.updated broadcast from the daemon
 *   (routes.ts broadcastButtonUpdate) that reaches the same client WHILE
 *   isSwapping=true → ignored → after unlocking there is no reload anymore →
 *   currentButtons stays stale forever until a manual reload or a page reload.
 * - getButton(position) = currentButtons.find(b => b.position === position);
 *   executeButton and updateStreamDeckButtons use getButton.
 */

// ---------------------------------------------------------------------------
// Local harness: mimics the composable + the daemon (no Vue, no network).
// ---------------------------------------------------------------------------

interface FakeButton {
  id: string;
  page_id: string;
  position: number;
  data: { label: string; actions: Array<{ type: string }> };
}

type SlotMap = Record<string, string>; // 'slot-0' -> 'item-<buttonId>'

/** "Server" state (daemon DB): the truth after the PUTs. */
class FakeServer {
  positions = new Map<string, number>();

  seed(buttons: FakeButton[]) {
    this.positions = new Map(buttons.map((b) => [b.id, b.position]));
  }

  /** PUT /buttons/:id { position } + button.updated broadcast to the client. */
  put(buttonId: string, newPosition: number, onBroadcast: () => void) {
    this.positions.set(buttonId, newPosition);
    // The daemon broadcasts via broadcastButtonUpdate after each PUT (routes.ts),
    // which reaches the SAME client that made the swap.
    onBroadcast();
  }

  positionOf(id: string): number | undefined {
    return this.positions.get(id);
  }
}

class FakeClient {
  currentButtons: FakeButton[];
  isSwapping = false;
  reloads = 0;
  /** Actions "run" by executeButton (for inspection). */
  executed: Array<{ position: string; actionType: string }> = [];
  /** PUTs sent to the server (for inspection). */
  puts: Array<{ buttonId: string; newPosition: number }> = [];

  constructor(
    private server: FakeServer,
    initial: FakeButton[],
    private onLoadButtons?: () => void,
  ) {
    // Local copy as the composable would hold after loadButtons().
    this.currentButtons = initial.map((b) => ({
      ...b,
      data: { ...b.data, actions: [...b.data.actions] },
    }));
  }

  // --- Replica of loadButtons(): reloads from the "DB" ---
  loadButtons() {
    this.reloads++;
    for (const b of this.currentButtons) {
      const truth = this.server.positionOf(b.id);
      if (truth !== undefined) b.position = truth;
    }
    this.onLoadButtons?.();
  }

  // --- Replica of the real WS handler (useStreamDeck.ts) ---
  onWsButtonUpdated() {
    if (!this.isSwapping) {
      this.loadButtons();
    } else {
      // console.log('🚫 Ignoring WebSocket button update during swap')
    }
  }

  // --- Replica of the real getButton ---
  getButton(position: number): FakeButton | undefined {
    return this.currentButtons.find((b) => b.position === position);
  }

  // --- Replica of the real executeButton (collects actions via getButton) ---
  executeButton(position: number): Array<{ type: string }> {
    const button = this.getButton(position);
    if (!button?.data?.actions?.length) return [];
    const collected = button.data.actions.map((a) => ({ ...a }));
    for (const a of collected) {
      this.executed.push({ position: String(position), actionType: a.type });
    }
    return collected;
  }

  /**
   * Faithful replica of the real handleSwap: computes updates from currentButtons +
   * slotMap, issues PUTs (each generates a broadcast that arrives with
   * isSwapping=true → ignored) and does NOT touch currentButtons.
   */
  async handleSwapBuggy(slotMap: SlotMap): Promise<void> {
    this.isSwapping = true;
    try {
      const updates: Array<{ button: FakeButton; newPosition: number }> = [];
      for (const button of this.currentButtons) {
        const newSlot = Object.keys(slotMap).find(
          (slot) => slotMap[slot] === `item-${button.id}`,
        );
        if (newSlot) {
          const newPosition = parseInt(newSlot.replace('slot-', ''), 10);
          if (button.position !== newPosition) {
            updates.push({ button, newPosition });
          }
        }
      }
      for (const { button, newPosition } of updates) {
        this.puts.push({ buttonId: button.id, newPosition });
        this.server.put(button.id, newPosition, () => this.onWsButtonUpdated());
        // Real BUG: button.position is not updated here.
      }
    } finally {
      // The real code unlocks with setTimeout(..., 100).
      // The test expires it explicitly with expireSwap().
    }
  }

  /** Models the real finally's setTimeout(..., 100). No reload pending. */
  expireSwap() {
    this.isSwapping = false;
    // The real code schedules NO reload on unlock:
    // the 'button.updated' loadButtons() was already lost.
  }

  /**
   * FIXED version (specification of the solution): after OK PUTs applies
   * newPosition to the local state, as handleSwap should do.
   */
  async handleSwapFixed(slotMap: SlotMap): Promise<void> {
    this.isSwapping = true;
    try {
      const updates: Array<{ button: FakeButton; newPosition: number }> = [];
      for (const button of this.currentButtons) {
        const newSlot = Object.keys(slotMap).find(
          (slot) => slotMap[slot] === `item-${button.id}`,
        );
        if (newSlot) {
          const newPosition = parseInt(newSlot.replace('slot-', ''), 10);
          if (button.position !== newPosition) {
            updates.push({ button, newPosition });
          }
        }
      }
      for (const { button, newPosition } of updates) {
        this.puts.push({ buttonId: button.id, newPosition });
        this.server.put(button.id, newPosition, () => this.onWsButtonUpdated());
        button.position = newPosition; // <-- FIX: local state current
      }
    } finally {
      this.isSwapping = false;
    }
  }
}

function makeButtons(): FakeButton[] {
  return [
    {
      id: 'A',
      page_id: 'p1',
      position: 0,
      data: { label: 'Alpha', actions: [{ type: 'shell' }] },
    },
    {
      id: 'B',
      page_id: 'p1',
      position: 1,
      data: { label: 'Beta', actions: [{ type: 'http' }] },
    },
    {
      id: 'C',
      page_id: 'p1',
      position: 2,
      data: { label: 'Gamma', actions: [{ type: 'hotkey' }] },
    },
  ];
}

function setup() {
  const server = new FakeServer();
  const initial = makeButtons();
  server.seed(initial);
  const client = new FakeClient(server, initial);
  return { server, client };
}

// Swap A@0 <-> B@1 : Swapy's visual post-swap map.
const SWAP_A_B: SlotMap = {
  'slot-0': 'item-B',
  'slot-1': 'item-A',
  'slot-2': 'item-C',
};

describe('W2 ButtonSwapStale', () => {
  it('1. durante isSwapping=true, un broadcast button.updated NO dispara reload', async () => {
    const { client } = setup();
    expect(client.isSwapping).toBe(false);

    await client.handleSwapBuggy(SWAP_A_B);

    // The 2 PUTs generated 2 broadcasts, both with isSwapping=true → ignored.
    expect(client.isSwapping).toBe(true);
    expect(client.puts).toHaveLength(2);
    expect(client.reloads).toBe(0);
  });

  it('2. tras expirar isSwapping sin más broadcasts, NO hay reload pendiente (stale permanente)', async () => {
    const { server, client } = setup();
    await client.handleSwapBuggy(SWAP_A_B);
    expect(client.reloads).toBe(0);

    // Expires the real finally's 100ms lock. No late broadcast arrives
    // (the swap's own were already lost) and the code does not retry.
    client.expireSwap();

    expect(client.isSwapping).toBe(false);
    expect(client.reloads).toBe(0); // documents the bug: nothing reloads
    // The DB did change, but the local state did not:
    expect(server.positionOf('A')).toBe(1);
    expect(server.positionOf('B')).toBe(0);
    expect(client.getButton(0)?.id).toBe('A'); // stale
    expect(client.getButton(1)?.id).toBe('B'); // stale
  });

  it('3. getButton tras swap con estado stale devuelve el botón VIEJO (equivocado)', async () => {
    const { client } = setup();
    await client.handleSwapBuggy(SWAP_A_B);
    client.expireSwap();

    // Server truth: B@0, A@1. Stale local state: A@0, B@1.
    expect(client.getButton(0)?.id).toBe('A'); // wrong, should be B
    expect(client.getButton(1)?.id).toBe('B'); // wrong, should be A
    expect(client.getButton(2)?.id).toBe('C'); // not moved, still fine
  });

  it('4. executeButton(pos) con estado stale recoge las acciones del botón equivocado', async () => {
    const { client } = setup();
    await client.handleSwapBuggy(SWAP_A_B);
    client.expireSwap();

    // The user presses slot 0, where visually (and in the DB) B/http is,
    // but getButton(0) returns A/shell due to the stale state.
    const collected = client.executeButton(0);
    expect(collected.map((a) => a.type)).toEqual(['shell']); // wrong
    expect(collected.map((a) => a.type)).not.toContain('http'); // the correct one
    expect(client.executed).toEqual([{ position: '0', actionType: 'shell' }]);
  });

  it('5. FIX hipotético: aplicar newPosition al estado local tras PUTs OK deja getButton correcto', async () => {
    const { server, client } = setup();
    await client.handleSwapFixed(SWAP_A_B);

    expect(client.isSwapping).toBe(false);
    // Local state matches the DB with no reload needed.
    expect(server.positionOf('A')).toBe(1);
    expect(server.positionOf('B')).toBe(0);
    expect(client.getButton(0)?.id).toBe('B');
    expect(client.getButton(1)?.id).toBe('A');
    // And executeButton already picks the right action.
    expect(client.executeButton(0).map((a) => a.type)).toEqual(['http']);
    expect(client.executeButton(1).map((a) => a.type)).toEqual(['shell']);
  });

  it('6. doble swap rápido: el segundo cálculo parte de estado stale y genera posiciones incorrectas', async () => {
    const { server, client } = setup();

    // Swap1 (buggy): A<->B. DB: A@1 B@0. Stale local: A@0 B@1. No reload.
    await client.handleSwapBuggy(SWAP_A_B);
    client.expireSwap();
    expect(client.reloads).toBe(0);

    // The user drags 0<->1 again to revert what they SEE
    // (visually B@0 A@1 → wants A@0 B@1). Swapy emits the reverted map:
    const REVERT_MAP: SlotMap = {
      'slot-0': 'item-A',
      'slot-1': 'item-B',
      'slot-2': 'item-C',
    };
    client.puts.length = 0;
    await client.handleSwapBuggy(REVERT_MAP);
    client.expireSwap();

    // Computed from the stale state (A@0 B@1) the "reverted" map looks like
    // changing nothing → 0 PUTs → the DB keeps swap1.
    expect(client.puts).toHaveLength(0);
    expect(server.positionOf('A')).toBe(1); // corruption: the revert never arrived
    expect(server.positionOf('B')).toBe(0);
    // Local and server silently diverge: the user believes they
    // reverted (Swapy moves the DOM) but the DB keeps A@1 B@0.
    expect(client.getButton(0)?.id).toBe('A');
    expect(server.positionOf('A')).not.toBe(0);
  });
});
