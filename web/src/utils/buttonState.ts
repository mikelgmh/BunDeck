/**
 * Maintenance (dry-run) state of a key.
 *
 * `data.disabled === true` disables the key without deleting it: the daemon
 * (`executeButtonFlow`) and the web engine (`useKeyEngine`) skip it and the UI
 * shows it dimmed with a badge. Everything else (`false`, absent, other
 * type) means active key.
 */

export function isButtonDisabled(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as Record<string, unknown>).disabled === true
}

/** Returns a copy of `data` with the maintenance flag pinned. */
export function withButtonDisabled<T extends Record<string, any>>(data: T, disabled: boolean): T {
  const base = data && typeof data === 'object' ? data : ({} as T)
  if (disabled) return { ...base, disabled: true }
  const next = { ...base } as Record<string, any>
  delete next.disabled
  return next as T
}
