/**
 * page-layouts — validación de `pages.data.layouts` (layouts por dispositivo
 * estilo DashHub, solo páginas libres).
 *
 * Un layout por clave: { cols, rows, scroll?, view?, at: {widgetId:[x,y,w,h]} }
 * en celdas enteras. Se valida en el camino REAL de escritura del editor:
 * PUT /api/v1/pages/:id (api/pages.ts), con los ids de widgets de ESA página
 * consultados en BD en ese momento. Los flujos internos (backup/import/MCP,
 * que restauran páginas y widgets por separado) no pasan por aquí: en la
 * práctica solo el editor escribe layouts y lo hace sobre páginas ya
 * existentes con sus widgets en BD. En lectura, la resolución web es
 * defensiva e ignora entries huérfanos (p. ej. tras borrar un widget).
 */

export const MAX_PAGE_LAYOUTS = 8;
export const PAGE_LAYOUT_MAX_COLS = 24;
export const PAGE_LAYOUT_MAX_ROWS = 64;

const SIZE_KEY = /^\d+x\d+$/;
const NAME_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const isPlainObject = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

const isIntIn = (v: unknown, min: number, max: number): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function parseData(data: unknown): Record<string, any> {
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isPlainObject(data) ? data : {};
}

/** ¿Declara el objeto de datos de página algún `layouts` presente? */
export function hasPageLayouts(data: unknown): boolean {
  return parseData(data).layouts !== undefined;
}

/**
 * Valida el `layouts` de unos datos de página contra los widgets que la
 * página tiene EN BD ahora. Devuelve un mensaje de error (400) o null.
 * Sin `layouts` es válido siempre (migración cero): este validador solo
 * restringe escrituras que declaran layouts.
 */
export function validatePageLayouts(
  data: unknown,
  widgetIds: ReadonlySet<string>,
): string | null {
  const parsed = parseData(data);
  const layouts = parsed.layouts;
  if (layouts === undefined) return null;

  const prefix = 'invalid page layouts';
  if (!isPlainObject(layouts)) return `${prefix}: layouts must be an object`;
  // Layouts aplican a libre y a celdas (ambas comparten motor y widgets);
  // classic sigue rechazado (su layout lo manda el hardware).
  if (parsed.layoutMode !== 'gridstack' && parsed.layoutMode !== 'cells') {
    return `${prefix}: layouts require a free or cells page (layoutMode gridstack|cells)`;
  }
  const keys = Object.keys(layouts);
  if (keys.length > MAX_PAGE_LAYOUTS) {
    return `${prefix}: at most ${MAX_PAGE_LAYOUTS} layouts per page`;
  }

  for (const key of keys) {
    if (!SIZE_KEY.test(key) && !NAME_KEY.test(key)) {
      return `${prefix}: invalid layout key "${key}"`;
    }
    const layout = layouts[key];
    if (!isPlainObject(layout)) return `${prefix}: layout "${key}" must be an object`;
    const { cols, rows, scroll, view, at } = layout;
    if (!isIntIn(cols, 1, PAGE_LAYOUT_MAX_COLS)) {
      return `${prefix}: layout "${key}" cols must be an integer 1-${PAGE_LAYOUT_MAX_COLS}`;
    }
    if (!isIntIn(rows, 1, PAGE_LAYOUT_MAX_ROWS)) {
      return `${prefix}: layout "${key}" rows must be an integer 1-${PAGE_LAYOUT_MAX_ROWS}`;
    }
    if (scroll !== undefined && typeof scroll !== 'boolean') {
      return `${prefix}: layout "${key}" scroll must be boolean`;
    }
    if (view !== undefined && !isIntIn(view, 1, rows)) {
      return `${prefix}: layout "${key}" view must be an integer 1-rows`;
    }
    if (!isPlainObject(at)) return `${prefix}: layout "${key}" at must be an object`;
    const atIds = Object.keys(at);
    if (atIds.length > widgetIds.size) {
      return `${prefix}: layout "${key}" at has more entries than the page has widgets`;
    }

    const boxes: Array<{ id: string; x: number; y: number; w: number; h: number }> = [];
    for (const id of atIds) {
      if (!widgetIds.has(id)) return `${prefix}: layout "${key}" references unknown widget "${id}"`;
      const box = at[id];
      if (!Array.isArray(box) || box.length !== 4 || !box.every((n) => typeof n === 'number' && Number.isInteger(n))) {
        return `${prefix}: layout "${key}" box for "${id}" must be [x,y,w,h] integers`;
      }
      const [x, y, w, h] = box as number[];
      if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > cols || y + h > rows) {
        return `${prefix}: layout "${key}" box for "${id}" is out of bounds`;
      }
      boxes.push({ id, x, y, w, h });
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
          return `${prefix}: layout "${key}" boxes "${a.id}" and "${b.id}" overlap`;
        }
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Modo CELDAS: fits del conjunto de widgets de una página (docs de la fase).
// La asimetría es intencionada: celdas valida bounds+solapes (filas fijas
// declaradas); libre NO valida filas (crecen como hoy); classic conserva su
// validación actual (positions). Esto solo se invoca desde la API del
// editor (buttons/pages PUT); los flujos internos (db directo: backup,
// import, MCP, seeds, packs) quedan exentos, como con los layouts.
// ---------------------------------------------------------------------------

export interface WidgetGeomLike {
  id?: unknown;
  position?: unknown;
  x?: unknown;
  y?: unknown;
  w?: unknown;
  h?: unknown;
}

export interface WidgetBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Geometría EFECTIVA de un widget (espejo de la derivación del render en
 * StageBoard: x/y guardados o position enrollada a cols×rows, x acotado a
 * cols-w). Para widgets creados sin geometría explícita en una celdas.
 */
export function effectiveWidgetGeom(b: WidgetGeomLike, cols: number, rows: number): WidgetBox {
  const c = Math.max(1, Math.floor(Number(cols)) || 1);
  const r = Math.max(1, Math.floor(Number(rows)) || 1);
  const w = Math.min(c, Math.max(1, Math.round(Number(b.w) || 1)));
  const h = Math.max(1, Math.round(Number(b.h) || 1));
  const pos = Number.isInteger(b.position) ? (b.position as number) : 0;
  const rawX = Number.isFinite(b.x) ? Number(b.x) : pos % c;
  const rawY = Number.isFinite(b.y) ? Number(b.y) : Math.floor(pos / c) % r;
  return {
    x: Math.min(Math.max(0, Math.floor(rawX)), Math.max(0, c - w)),
    y: Math.max(0, Math.floor(rawY)),
    w,
    h,
  };
}

const boxesOverlap = (a: WidgetBox, b: WidgetBox): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const isGeomInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v);

/**
 * Valida UNA escritura de widget sobre una página celdas: la caja candidata
 * (explícita, sin clamp) debe estar en bounds y no solapar la geometría
 * efectiva del resto de widgets de la página. Error legible o null.
 */
export function validateCellsCandidate(
  existing: WidgetGeomLike[],
  candidate: WidgetBox & { id?: string },
  cols: number,
  rows: number,
): string | null {
  const { x, y, w, h } = candidate;
  if (![x, y, w, h].every(isGeomInt)) return 'Geometría inválida en página de celdas: x/y/w/h deben ser enteros';
  if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > cols || y + h > rows) {
    return `Geometría inválida en página de celdas: la caja ${x},${y} ${w}x${h} sale de la rejilla ${cols}x${rows}`;
  }
  for (const other of existing) {
    if (candidate.id && String((other as any).id) === candidate.id) continue;
    const ob = effectiveWidgetGeom(other, cols, rows);
    if (boxesOverlap(candidate, ob)) {
      return `Geometría inválida en página de celdas: se solapa con otro widget de la página`;
    }
  }
  return null;
}

/**
 * ¿Cabe el conjunto actual en cols×rows? (bounds por widget, sin mirar
 * solapes: sirve para rechazar reducciones de tamaño en celdas).
 */
export function cellsPageFitError(
  widgets: WidgetGeomLike[],
  cols: number,
  rows: number,
): string | null {
  for (const b of widgets) {
    const g = effectiveWidgetGeom(b, cols, rows);
    // La derivación acota x a cols-w; el desborde real es vertical (y+h) o
    // un x/y explícito almacenado fuera de rango que el clamp ocultaría en
    // x: se revisa también el crudo cuando viene explícito.
    if (g.y + g.h > rows) {
      return 'La página tiene widgets fuera de las filas declaradas: reduce el contenido antes de encoger';
    }
    if (Number.isFinite(b.x) && Number(b.x) + g.w > cols) {
      return 'La página tiene widgets fuera de las columnas declaradas: reduce el contenido antes de encoger';
    }
  }
  return null;
}
