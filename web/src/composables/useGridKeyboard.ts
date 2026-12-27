/**
 * Grid keyboard shortcuts (keyboard editing + a11y).
 *
 * - Arrows: move the selection (each grid runs it; here it is only described).
 * - Del/Backspace: delete the selected key/widget.
 * - Ctrl+D (or Cmd+D): duplicate the selection (with preventDefault: the
 *   browser uses it for bookmarks).
 * - Esc: clear the selection (never closes anything by itself; dialogs
 *   close via their own native `cancel`).
 *
 * Pure function so it can be tested with no DOM; grids wire it to their
 * emits (`widget-move`, `remove-widget`, `widget-duplicate`, deselection).
 */

export interface GridKeyModifiers {
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

export interface GridKeyOptions {
  /** There is a selection; without it Del/Duplicate do nothing. */
  hasSelection: boolean
  /** Use-only: the keyboard does not edit. */
  readonly?: boolean
}

export type GridKeyAction = 'delete' | 'duplicate' | 'deselect' | null

/**
 * What action a key requests. `null` = unhandled (the grid keeps its
 * previous behavior, e.g. arrows). Never interferes when typing in a
 * field: grids only call it from the grid container.
 */
export function interpretGridKey(
  key: string,
  mods: GridKeyModifiers = {},
  opts: GridKeyOptions,
): GridKeyAction {
  if (opts.readonly) return null
  if (key === 'Escape') return 'deselect'
  if (!opts.hasSelection) return null
  if (key === 'Delete' || key === 'Backspace') return 'delete'
  if ((key === 'd' || key === 'D') && !!(mods.ctrlKey || mods.metaKey) && !mods.altKey) {
    return 'duplicate'
  }
  return null
}

/** Short description for help/documentation and audit tests. */
export function gridShortcutList(): Array<{ keys: string; action: string }> {
  return [
    { keys: '← ↑ ↓ →', action: 'move' },
    { keys: 'Supr / Retroceso', action: 'delete' },
    { keys: 'Ctrl+D', action: 'duplicate' },
    { keys: 'Esc', action: 'deselect' },
  ]
}
