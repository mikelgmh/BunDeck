/**
 * Estado de mantenimiento (dry-run) de una tecla.
 *
 * `data.disabled === true` desactiva la tecla sin borrarla: el daemon
 * (`executeButtonFlow`) y el motor web (`useKeyEngine`) la omiten y la UI
 * la muestra atenuada con insignia. Todo lo demás (`false`, ausente, otro
 * tipo) significa tecla activa.
 */

export function isButtonDisabled(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as Record<string, unknown>).disabled === true
}

/** Devuelve una copia de `data` con el flag de mantenimiento fijado. */
export function withButtonDisabled<T extends Record<string, any>>(data: T, disabled: boolean): T {
  const base = data && typeof data === 'object' ? data : ({} as T)
  if (disabled) return { ...base, disabled: true }
  const next = { ...base } as Record<string, any>
  delete next.disabled
  return next as T
}
