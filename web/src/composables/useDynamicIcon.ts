import { defineAsyncComponent, type Component } from 'vue'
import { simpleIcon } from './useSimpleIcons'
import { mdiIcon } from './useMdiIcons'

/**
 * Is this name offerable in the «Iconos» tab (Lucide)? The physical Stream Deck
 * only draws the canonical one: duplicate `Lucide*` aliases do not
 * (`LucideActivity` falls back to text while `Activity` does paint).
 */
export function isHwSafeLucideName(name: unknown): boolean {
  return (
    typeof name === 'string' &&
    /^[A-Z][A-Za-z0-9]*$/.test(name) &&
    !/^Lucide(?=[A-Z])/.test(name)
  )
}

/**
 * Lucide icons by dynamic name (the name comes from data: key, plugin...).
 *
 * An `import * as LucideIcons from 'lucide-vue-next'` in a component of the
 * initial bundle prevents tree-shaking and drags the whole library
 * (~700KB) into the boot chunk. This helper resolves each icon with a
 * deferred `import()` (separate `lucide-vue-next` chunk, shared by all
 * consumers) and caches the resulting component.
 *
 * Static template icons keep named imports, which do prune
 * in the build.
 */
const cache = new Map<string, Component>()

export function dynamicIcon(name: unknown): Component | null {
  if (typeof name !== 'string' || !name) return null
  // Simple Icons brands (`si:<slug>`, selector «Marcas» tab).
  const si = simpleIcon(name)
  if (si) return si
  // Material Design Icons icons (`mdi:<kebab>`, «Material» tab).
  const mdi = mdiIcon(name)
  if (mdi) return mdi
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return null
  let c = cache.get(name)
  if (!c) {
    c = defineAsyncComponent(() =>
      import('lucide-vue-next').then((m: Record<string, any>) => m[name] ?? m['Settings'])
    )
    cache.set(name, c)
  }
  return c
}

/** Tests only: clears the resolved-icon cache. */
export function clearDynamicIconCache(): void {
  cache.clear()
}
