/**
 * The MCP server's own history/undo.
 *
 * Each MCP mutation records its inverse (e.g. create → delete with the
 * same id, delete → recreate the snapshot, update → restore the
 * previous snapshot). `undo_last` applies the inverse of the last not-yet-undone
 * entry for the same token (or global for internal unauthenticated calls).
 *
 * In memory and bounded (last 200 entries): it is the MCP's "own", it does not
 * touch the DB except when undoing. Best-effort: if the inverse fails (e.g.
 * the object no longer exists), it is marked as undone with the error.
 */
import { randomUUID } from 'node:crypto';

export interface HistoryInverse {
  /** Tool to invoke to undo. */
  tool: string;
  arguments: any;
  /** Extra entries for a batch (apply in reverse order). */
  batch?: HistoryInverse[];
}

export interface HistoryEntry {
  seq: number;
  id: string;
  ts: number;
  tokenId: string | null;
  tokenName: string | null;
  /** Original tool that mutated (e.g. 'create_button', 'execute_batch'). */
  tool: string;
  label: string;
  inverse: HistoryInverse;
  undone: boolean;
  undoneAt?: number | null;
  undoError?: string | null;
}

const MAX_ENTRIES = 200;
let seq = 0;
const entries: HistoryEntry[] = [];

function owner(auth: { tokenId?: string; tokenName?: string } | null | undefined): { tokenId: string | null; tokenName: string | null } {
  if (!auth) return { tokenId: null, tokenName: 'internal' };
  return { tokenId: auth.tokenId ?? null, tokenName: auth.tokenName ?? null };
}

export function pushHistory(
  auth: { tokenId?: string; tokenName?: string } | null | undefined,
  tool: string,
  label: string,
  inverse: HistoryInverse
): HistoryEntry {
  const o = owner(auth);
  const entry: HistoryEntry = {
    seq: ++seq,
    id: randomUUID(),
    ts: Date.now(),
    tokenId: o.tokenId,
    tokenName: o.tokenName,
    tool,
    label,
    inverse,
    undone: false,
  };
  entries.push(entry);
  while (entries.length > MAX_ENTRIES) entries.shift();
  return entry;
}

export function listHistory(auth: { tokenId?: string } | null | undefined, limit = 50): HistoryEntry[] {
  const n = Math.min(Math.max(Number(limit) || 50, 1), MAX_ENTRIES);
  const mine = !auth?.tokenId ? entries : entries.filter((e) => e.tokenId === auth.tokenId);
  return mine.slice(-n).reverse().map((e) => ({ ...e }));
}

/** Last not-yet-undone entry for the token (or global if there is no auth). */
export function peekUndo(auth: { tokenId?: string } | null | undefined): HistoryEntry | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.undone) continue;
    if (!auth?.tokenId) {
      if (e.tokenId === null) return e;
      continue;
    }
    if (e.tokenId === auth.tokenId) return e;
  }
  // Admin tokens (with no scope list, or with history.write + everything) can also
  // undo the last global entry if they have none of their own: resolved in
  // server.ts by passing auth=null for internal calls only. Here: strict per token.
  return null;
}

export function markUndone(entry: HistoryEntry, error?: string): void {
  entry.undone = true;
  entry.undoneAt = Date.now();
  entry.undoError = error ?? null;
}

export function clearHistory(auth: { tokenId?: string } | null | undefined): number {
  if (!auth?.tokenId) {
    const n = entries.length;
    entries.length = 0;
    return n;
  }
  let n = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].tokenId === auth.tokenId) { entries.splice(i, 1); n++; }
  }
  return n;
}

/** Tests only: clears the entire global history. */
export function __resetHistoryForTests(): void {
  entries.length = 0;
  seq = 0;
}
