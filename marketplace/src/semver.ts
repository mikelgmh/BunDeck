/** Semver mínimo propio (core X.Y.Z, sin dependencias): parse, compare, rangos inclusivos. */

export type Semver = [number, number, number];

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;

export function parseSemver(v: unknown): Semver | null {
  if (typeof v !== 'string') return null;
  const m = SEMVER_RE.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isSemver(v: unknown): boolean {
  return parseSemver(v) !== null;
}

/** Quita la `v` inicial si la hay (`v1.2.3` → `1.2.3`). */
export function stripTagV(tag: string): string {
  return tag.replace(/^v/, '');
}

/** -1 si a<b, 0 si iguales, 1 si a>b. null si alguna no es semver. */
export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/** Tamaño explícito válido {w,h} enteros 1-24 (preview), o null. */
export function explicitCatalogSizeSafe(v: unknown): { w: number; h: number } | null {
  const s = v as any;
  if (!s || typeof s !== 'object') return null;
  const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 24;
  return ok(s.w) && ok(s.h) ? { w: s.w, h: s.h } : null;
}

/** Rango inclusivo [from, to] sobre el core semver (los breaks de install-info). */
export function semverInRange(v: string, from: string, to: string): boolean {
  const lo = compareSemver(v, from);
  const hi = compareSemver(v, to);
  return lo !== null && hi !== null && lo >= 0 && hi <= 0;
}
