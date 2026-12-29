/**
 * Preview de ficha (T3): acción/widget principal derivado del manifiesto,
 * consumido por la página demo de la web (web/DemoWidgetHost) vía postMessage.
 * Aditivo: el detalle de la API lo expone como `preview` (o null si no hay
 * nada presentable). Sin datos → sin sección de preview, nunca un hueco roto.
 */
import { explicitCatalogSizeSafe } from './semver';

export interface PreviewSize { w: number; h: number }

export type PreviewData =
  | {
      kind: 'control';
      action: { type: string; parameters: Record<string, unknown> };
      label: string;
      icon: string | null;
      size: PreviewSize;
    }
  | {
      kind: 'widget';
      widget: { id: string; kind: 'action'; x: 0; y: 0; w: number; h: number; label: string; icon?: string };
      label: string;
      icon: string | null;
      size: PreviewSize;
    };

function sizeOf(raw: any): PreviewSize {
  const explicit = explicitCatalogSizeSafe(raw?.size);
  if (explicit) return explicit;
  const kind = raw?.widgetKind ?? raw?.kind;
  return kind === 'slider' ? { w: 2, h: 1 } : { w: 1, h: 1 };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Deriva la preview desde un manifest.json (sync). */
export function previewFromManifest(manifest: any, slug: string): PreviewData | null {
  const actions: any[] = Array.isArray(manifest?.actions) ? manifest.actions : [];
  const control = actions.find((a) => a?.surface === 'control' && typeof a?.id === 'string' && a.id);
  if (control) {
    return {
      kind: 'control',
      action: { type: `${slug}.${control.id}`, parameters: {} },
      label: typeof control.name === 'string' ? control.name : String(control.id),
      icon: str(control.icon),
      size: sizeOf(control),
    };
  }
  const widgets: any[] = Array.isArray(manifest?.widgets) ? manifest.widgets : [];
  const widget = widgets.find((w) => w && typeof w.id === 'string' && w.id);
  if (widget) {
    const size = sizeOf(widget);
    const sourceAction = actions.find((a) => a?.id === widget.sourceAction);
    const label = str(widget.title) ?? str(sourceAction?.name) ?? String(widget.id);
    const icon = str(sourceAction?.icon);
    return {
      kind: 'widget',
      widget: { id: `preview-${slug}`, kind: 'action', x: 0, y: 0, w: size.w, h: size.h, label, ...(icon ? { icon } : {}) },
      label,
      icon,
      size,
    };
  }
  const first = actions.find((a) => a && typeof a.id === 'string' && a.id);
  if (first) {
    const size = sizeOf(first);
    const label = typeof first.name === 'string' ? first.name : String(first.id);
    const icon = str(first.icon);
    return {
      kind: 'widget',
      widget: { id: `preview-${slug}`, kind: 'action', x: 0, y: 0, w: size.w, h: size.h, label, ...(icon ? { icon } : {}) },
      label,
      icon,
      size,
    };
  }
  return null;
}

/** Deriva la preview desde una entrada del catálogo del daemon (seed). */
export function previewFromCatalogEntry(entry: any, slug: string): PreviewData | null {
  const actions: any[] = Array.isArray(entry?.actions) ? entry.actions : [];
  const control = actions.find((a) => a?.surface === 'control' && a?.component && typeof a?.id === 'string' && a.id);
  if (control) {
    return {
      kind: 'control',
      action: { type: `${slug}.${control.id}`, parameters: {} },
      label: typeof control.name === 'string' ? control.name : String(control.id),
      icon: str(control.icon),
      size: sizeOf(control),
    };
  }
  const widgets: any[] = Array.isArray(entry?.widgetDetails) ? entry.widgetDetails : [];
  const widget = widgets.find((w) => w && typeof w.id === 'string' && w.id);
  if (widget) {
    const size = sizeOf(widget);
    const sourceAction = actions.find((a) => a?.id === widget.sourceAction);
    const label = str(widget.title) ?? str(sourceAction?.name) ?? String(widget.id);
    const icon = str(sourceAction?.icon);
    return {
      kind: 'widget',
      widget: { id: `preview-${slug}`, kind: 'action', x: 0, y: 0, w: size.w, h: size.h, label, ...(icon ? { icon } : {}) },
      label,
      icon,
      size,
    };
  }
  const first = actions.find((a) => a && typeof a?.id === 'string' && a.id);
  if (first) {
    const size = sizeOf(first);
    const label = typeof first.name === 'string' ? first.name : String(first.id);
    const icon = str(first.icon);
    return {
      kind: 'widget',
      widget: { id: `preview-${slug}`, kind: 'action', x: 0, y: 0, w: size.w, h: size.h, label, ...(icon ? { icon } : {}) },
      label,
      icon,
      size,
    };
  }
  return null;
}
