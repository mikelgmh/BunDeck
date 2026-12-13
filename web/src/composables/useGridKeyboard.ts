/**
 * Atajos de teclado del grid (edición con teclado + a11y).
 *
 * - Flechas: mover la selección (lo ejecuta cada grid; aquí solo se describe).
 * - Supr/Retroceso: eliminar la tecla/widget seleccionada.
 * - Ctrl+D (o Cmd+D): duplicar la selección (con preventDefault: el
 *   navegador lo usa para marcadores).
 * - Esc: quitar la selección (nunca cierra nada por sí solo; los diálogos
 *   cierran por su propio `cancel` nativo).
 *
 * Función pura para poder testearla sin DOM; los grids la conectan a sus
 * emits (`widget-move`, `remove-widget`, `widget-duplicate`, deselección).
 */

export interface GridKeyModifiers {
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
}

export interface GridKeyOptions {
  /** Hay selección; sin ella Supr/Duplicar no hacen nada. */
  hasSelection: boolean
  /** Solo-uso: el teclado no edita. */
  readonly?: boolean
}

export type GridKeyAction = 'delete' | 'duplicate' | 'deselect' | null

/**
 * Qué acción pide una tecla. `null` = no gestionada (el grid conserva su
 * comportamiento previo, p. ej. flechas). Nunca interfiere al escribir en
 * un campo: los grids solo la llaman desde el contenedor del grid.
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

/** Descripción corta para ayuda/documentación y tests de auditoría. */
export function gridShortcutList(): Array<{ keys: string; action: string }> {
  return [
    { keys: '← ↑ ↓ →', action: 'move' },
    { keys: 'Supr / Retroceso', action: 'delete' },
    { keys: 'Ctrl+D', action: 'duplicate' },
    { keys: 'Esc', action: 'deselect' },
  ]
}
