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
  if (parsed.layoutMode !== 'gridstack') {
    return `${prefix}: layouts require a free page (layoutMode gridstack)`;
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
