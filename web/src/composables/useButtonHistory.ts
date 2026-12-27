/**
 * History (undo/redo) + clipboard (copy/paste/duplicate) for keys.
 *
 * - `ButtonHistory`: stack of snapshots of the selected key's `data`
 *   (cap 50). The owner resets it when switching keys and pushes each
 *   confirmed edit; undo/redo returns the state to apply.
 * - Module-level clipboard: survives key, page or profile changes,
 *   so pasting works across pages and profiles. The clone
 *   regenerates action/rule/look `id`s so as not to collide with the
 *   source key (Swapy uses them as keys).
 */

export interface ClipboardEntry {
  data: any
  label: string
  at: number
}

const HISTORY_CAP = 50

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null))

const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? `g${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`
    : `g${Math.random().toString(36).slice(2, 8)}`

function freshIds(list: unknown): unknown {
  if (!Array.isArray(list)) return list
  return list.map((item) => {
    if (!item || typeof item !== 'object') return item
    const out: Record<string, any> = { ...(item as Record<string, any>) }
    if (typeof out.id === 'string' && out.id) out.id = uid()
    return out
  })
}

/** Deep clone of `data` with regenerated action/rule/look ids. */
export function cloneButtonData(data: any): any {
  const out = clone(data ?? {})
  if (Array.isArray(out.actions)) out.actions = freshIds(out.actions)
  if (out.pressActions && typeof out.pressActions === 'object') {
    for (const k of Object.keys(out.pressActions)) {
      out.pressActions[k] = freshIds(out.pressActions[k])
    }
  }
  if (Array.isArray(out.rules)) out.rules = freshIds(out.rules)
  if (Array.isArray(out.looks)) out.looks = freshIds(out.looks)
  return out
}

export class ButtonHistory {
  private past: any[] = []
  private future: any[] = []

  reset(initial: any): void {
    this.past = [clone(initial ?? {})]
    this.future = []
  }

  push(state: any): void {
    this.past.push(clone(state ?? {}))
    if (this.past.length > HISTORY_CAP) this.past.splice(0, this.past.length - HISTORY_CAP)
    this.future = []
  }

  canUndo(): boolean {
    return this.past.length > 1
  }

  canRedo(): boolean {
    return this.future.length > 0
  }

  undo(current: any): any | null {
    if (!this.canUndo()) return null
    this.future.push(clone(current ?? {}))
    this.past.pop()
    return clone(this.past[this.past.length - 1])
  }

  redo(current: any): any | null {
    if (!this.canRedo()) return null
    this.past.push(clone(current ?? {}))
    return clone(this.future.pop())
  }
}

// ---- Clipboard (module: crosses keys, pages and profiles) ----

let clipboard: ClipboardEntry | null = null

export function copyButtonToClipboard(data: any, label = ''): void {
  clipboard = { data: cloneButtonData(data), label, at: Date.now() }
}

export function hasClipboard(): boolean {
  return clipboard !== null
}

export function peekClipboard(): ClipboardEntry | null {
  return clipboard ? { ...clipboard, data: clone(clipboard.data) } : null
}

/** Takes a copy ready to paste (fresh ids on each paste). */
export function takeClipboardCopy(): any | null {
  if (!clipboard) return null
  return cloneButtonData(clipboard.data)
}

export function clearClipboard(): void {
  clipboard = null
}
