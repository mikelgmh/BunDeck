/**
 * key-image.ts — Composición pura de la imagen de una tecla (canvas).
 *
 * Extraído de `streamdeck-driver.ts` (item 239) sin dependencia de
 * conexión: solo canvas + `resolveKeyDisplay` + tamaño. Lo usan el
 * driver HW (método delegado en la clase) y el empuje `virtualdeck.keys`
 * del Virtual Deck GPUI. Salida idéntica a la histórica: buffer RGB
 * top-down cuadrado de `size`×`size`.
 */

import { DEFAULT_KEY_BG, DEFAULT_KEY_FG, getDaemonDisplayEnv, resolveKeyDisplay } from './key-display';
import type { Env } from '../variables/expressions';

// canvas también es nativo: perezoso para no tumbar el daemon sin él.
let canvasMod: any = null;
let canvasFailed = false;
export async function getCanvas(): Promise<any | null> {
  if (canvasMod) return canvasMod;
  if (canvasFailed) return null;
  try {
    canvasMod = await import('@napi-rs/canvas');
    return canvasMod;
  } catch (e) {
    canvasFailed = true;
    console.warn('⚠️ canvas no disponible (render HW desactivado):', e instanceof Error ? e.message : e);
    return null;
  }
}

// Cache del módulo 'lucide' (paquete grande): un solo import en vez de
// uno por botón. Sin esto, cada render de icono re-parsea el paquete
// en el hilo principal y retrasa segundos el arranque con HW conectado.
let lucideModulePromise: Promise<any> | null = null;
function getLucideModule(): Promise<any> {
  if (!lucideModulePromise) {
    lucideModulePromise = import('lucide').catch((e) => {
      lucideModulePromise = null;
      throw e;
    });
  }
  return lucideModulePromise;
}

// Cache del módulo 'simple-icons' (marcas como YouTube/Twitch/GitHub que
// Lucide eliminó y por eso en el HW caían al fallback de texto). Solo se
// carga bajo demanda, la primera vez que se pide un icono de marca.
let simpleIconsModulePromise: Promise<any> | null = null;
function getSimpleIconsModule(): Promise<any> {
  if (!simpleIconsModulePromise) {
    simpleIconsModulePromise = import('simple-icons').catch((e) => {
      simpleIconsModulePromise = null;
      throw e;
    });
  }
  return simpleIconsModulePromise;
}

/** slug (minúsculas) → icono simple-icons, construido una sola vez. */
let simpleIconsBySlugCache: Map<string, any> | null = null;
/** título normalizado (sin espacios/puntuación) → icono. */
let simpleIconsByTitleCache: Map<string, any> | null = null;
/** lista para búsqueda por palabra del título (`Chrome` → Google Chrome). */
let simpleIconsListCache: Array<any> | null = null;
const normBrandText = (s: string) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
async function getSimpleIconsIndex(): Promise<{ bySlug: Map<string, any>; byTitle: Map<string, any>; all: Array<any> }> {
  if (simpleIconsBySlugCache && simpleIconsByTitleCache && simpleIconsListCache) {
    return { bySlug: simpleIconsBySlugCache, byTitle: simpleIconsByTitleCache, all: simpleIconsListCache };
  }
  const mod: any = await getSimpleIconsModule();
  const bySlug = new Map<string, any>();
  const byTitle = new Map<string, any>();
  const all: Array<any> = [];
  for (const v of Object.values(mod)) {
    const icon: any = v;
    if (icon && typeof icon.slug === 'string' && typeof icon.path === 'string') {
      bySlug.set(String(icon.slug).toLowerCase(), icon);
      if (typeof icon.title === 'string') {
        const t = normBrandText(icon.title);
        if (t && !byTitle.has(t)) byTitle.set(t, icon);
      }
      all.push(icon);
    }
  }
  simpleIconsBySlugCache = bySlug;
  simpleIconsByTitleCache = byTitle;
  simpleIconsListCache = all;
  return { bySlug, byTitle, all };
}
async function getSimpleIconsBySlug(): Promise<Map<string, any>> {
  return (await getSimpleIconsIndex()).bySlug;
}

/**
 * Resuelve un icono de marca simple-icons a partir del nombre guardado:
 * - `si:<slug>` (pestaña «Simple Icons» del selector): p. ej. `si:youtube`.
 * - Nombre Lucide de marca eliminada (perfiles antiguos): `Youtube`,
 *   `Twitch`, `Github` → slugs `youtube`, `twitch`, `github`.
 * - Nombre PascalCase de marca de la pestaña «Iconos» (`Facebook`,
 *   `Chrome`…): slug, título o palabra del título (`Google Chrome`).
 * Devuelve el `path` SVG (glifo sólido 24×24) o null si no es una marca.
 */
async function getSimpleIconPath(iconName: string): Promise<string | null> {
  const raw = iconName.trim();
  const siPrefixed = /^si:([a-z0-9]+)$/.exec(raw);
  const slug = siPrefixed
    ? siPrefixed[1]
    : /^[A-Za-z][A-Za-z0-9]*$/.test(iconName) && /^(youtube|twitch|github)$/i.test(iconName)
      ? iconName.toLowerCase()
      : null;
  try {
    const { bySlug, byTitle, all } = await getSimpleIconsIndex();
    if (slug) {
      const icon = bySlug.get(slug);
      return icon && typeof icon.path === 'string' ? icon.path : null;
    }
    // Marca con nombre PascalCase (el lookup Lucide ya falló): probar slug,
    // título normalizado y palabra suelta del título. Solo minúsculas de
    // sobra (nombres de 1 letra como `X` se resuelven por Lucide antes).
    if (/^[A-Z][A-Za-z0-9]*$/.test(raw) && raw.length >= 2) {
      const low = raw.toLowerCase();
      const direct = bySlug.get(low) ?? byTitle.get(normBrandText(raw));
      if (direct && typeof direct.path === 'string') return direct.path;
      for (const icon of all) {
        const words = String(icon?.title ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
        if (words.includes(low) && typeof icon.path === 'string') return icon.path;
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Cache del módulo '@mdi/js' (pestaña «Material»: `mdi:<kebab>`, p. ej.
// `mdi:home-assistant`). Las exportaciones son paths SVG directos
// (`mdiHomeAssistant: "M..."`), sin metadatos: el kebab se convierte a
// PascalCase con prefijo `mdi` para buscar la exportación.
let mdiModulePromise: Promise<any> | null = null;
function getMdiModule(): Promise<any> {
  if (!mdiModulePromise) {
    mdiModulePromise = import('@mdi/js').catch((e) => {
      mdiModulePromise = null;
      throw e;
    });
  }
  return mdiModulePromise;
}

/** `mdi:home-assistant` → `mdiHomeAssistant`. */
function mdiKebabToExport(kebab: string): string {
  return 'mdi' + kebab.split('-').map((p) => (p ? p[0].toUpperCase() + p.slice(1) : '')).join('');
}

/**
 * Resuelve un icono Material (`mdi:<kebab>`, pestaña «Material» del
 * selector) a su `path` SVG (glifo relleno 24×24) o null si no es MDI.
 */
async function getMdiIconPath(iconName: string): Promise<string | null> {
  const m = /^mdi:([a-z0-9]+(-[a-z0-9]+)*)$/.exec(iconName.trim());
  if (!m) return null;
  try {
    const mod: any = await getMdiModule();
    const path = mod[mdiKebabToExport(m[1])];
    return typeof path === 'string' && path.length > 0 ? path : null;
  } catch {
    return null;
  }
}

  /**
   * Genera la imagen de una tecla replicando StageBoard (web): fondo
   * `backgroundColor` (+ `backgroundImage` en cover), centro
   * (`dynamicValue` > `iconImage` > icono Lucide tintado > `emoji`),
   * `textTop` arriba y `textBottom`/`label` abajo (si `showTitle`).
   * Icono y texto coexisten (antes el icono solo se pintaba sin texto).
   *
   * `buttonData` puede venir en crudo (con `looks`/`{{vars}}`): se resuelve
   * con `resolveKeyDisplay`. El buffer es RGB top-down del tamaño nativo.
   */
  export async function generateButtonImage(buttonData: any, size: number, env?: Env): Promise<Buffer> {
    const s = size && Number.isInteger(size) && size > 0 ? size : 72;
    const width = s;
    const height = s;

    const canvasLib = await getCanvas();
    if (!canvasLib) throw new Error('canvas no disponible: no se puede renderizar la tecla');

    const eff = resolveKeyDisplay(buttonData ?? {}, env ?? getDaemonDisplayEnv());

    const canvas = canvasLib.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const U = s / 72;

    // Fondo sólido (la web usa gradiente; el HW pide color plano).
    ctx.fillStyle = eff.backgroundColor || DEFAULT_KEY_BG;
    ctx.fillRect(0, 0, width, height);

    // Imagen de fondo en cover (best-effort).
    await tryDrawKeyImage(ctx, canvasLib, eff.backgroundImage, width, height, true);

    // Color de texto/icono.
    const fg = eff.textColor || DEFAULT_KEY_FG;
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Relieve: sombra inferior sutil (mismo efecto que la web con text-shadow).
    try {
      if ((eff as any).textRelief === true) {
        (ctx as any).shadowColor = 'rgba(0,0,0,0.65)';
        (ctx as any).shadowBlur = 0;
        (ctx as any).shadowOffsetY = Math.max(1, Math.round(1 * U));
      } else {
        (ctx as any).shadowColor = 'transparent';
        try { (ctx as any).shadowOffsetY = 0; } catch { /* noop */ }
      }
    } catch { /* canvas sin sombras */ }
    
    // Layout tipo web: textTop arriba, centro (dinámico/imagen/icono/emoji)
    // y textBottom/label abajo. Icono y texto coexisten.
    const cx = width / 2;
    const hasTop = eff.textTop.trim() !== '';
    const bottomText = eff.textBottom.trim() || eff.label.trim();
    const hasBottom = eff.showTitle && bottomText !== '';

    const topH = hasTop ? 16 * U : 5 * U;
    const botH = hasBottom ? 16 * U : 5 * U;
    const centerY = topH + (height - topH - botH) / 2;
    const maxW = width - 10 * U;

    const FONT_FAMILY = `Arial, "DejaVu Sans", "Liberation Sans", sans-serif`;
    const fitFont = (text: string, base: number, weight = ''): number => {
      let fs = base;
      try {
        ctx.font = `${weight ? weight + ' ' : ''}${fs}px ${FONT_FAMILY}`;
        while (fs > 7 * U && ctx.measureText(text).width > maxW) {
          fs -= 1;
          ctx.font = `${weight ? weight + ' ' : ''}${fs}px ${FONT_FAMILY}`;
        }
      } catch { /* medida no disponible: tamaño base */ }
      return fs;
    };
    const ellipsis = (text: string): string => {
      try {
        if (ctx.measureText(text).width <= maxW) return text;
        let t = text;
        while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
        return `${t}…`;
      } catch {
        return text;
      }
    };

    const dyn = eff.dynamicValue.trim();
    if (dyn !== '') {
      // Valor dinámico: grande y centrado (web: .bd-dyn mono).
      fitFont(dyn, dyn.length > 6 ? 16 * U : 22 * U, 'bold');
      ctx.fillText(ellipsis(dyn), cx, centerY);
    } else {
      // Centro: iconImage (contain) > icono Lucide tintado > emoji.
      const box = Math.min((hasBottom ? 34 : 42) * U, (height - topH - botH) * 0.92);
      let centerDone = false;
      if (eff.iconImage) {
        centerDone = await tryDrawKeyImageBox(ctx, canvasLib, eff.iconImage, cx, centerY, box);
      }
      if (!centerDone && eff.icon.trim() !== '') {
        centerDone = await tryDrawLucideIcon(
          ctx, canvasLib, eff.icon.replace(/Icon$/, ''), cx, centerY, box, fg,
        );
      }
      if (!centerDone && eff.emoji.trim() !== '') {
        fitFont(eff.emoji.trim(), 26 * U);
        ctx.fillText(eff.emoji.trim(), cx, centerY);
        centerDone = true;
      }
      if (!centerDone) {
        // Sin visual central: texto grande (clásico por texto).
        const t = bottomText || eff.textTop.trim();
        if (t !== '') {
          if (t.length > 8 && t.includes(' ')) {
            const parts = t.split(' ');
            const mid = Math.ceil(parts.length / 2);
            ctx.font = `${12 * U}px Arial, "DejaVu Sans", "Liberation Sans", sans-serif`;
            ctx.fillText(ellipsis(parts.slice(0, mid).join(' ')), cx, centerY - 8 * U);
            ctx.fillText(ellipsis(parts.slice(mid).join(' ')), cx, centerY + 8 * U);
          } else {
            fitFont(t, t.length > 10 ? 13 * U : t.length > 5 ? 17 * U : 22 * U);
            ctx.fillText(ellipsis(t), cx, centerY);
          }
        }
      }
    }

    // textTop arriba (web: .bd-tt).
    if (hasTop) {
      fitFont(eff.textTop.trim(), Math.max(10 * U, eff.fontSize * U * 0.85));
      ctx.fillText(ellipsis(eff.textTop.trim()), cx, topH / 2 + 1 * U);
    }
    // textBottom/label abajo (web: .bd-tb/small, tono atenuado).
    if (hasBottom) {
      fitFont(bottomText, Math.max(10 * U, eff.fontSize * U * 0.8));
      const prevAlpha = ctx.globalAlpha;
      try { ctx.globalAlpha = 0.92; } catch { /* noop */ }
      ctx.fillText(ellipsis(bottomText), cx, height - botH / 2);
      try { ctx.globalAlpha = prevAlpha; } catch { /* noop */ }
    }

    // Badge/contador de modo fijo (p. ej. nº de correos sin leer):
    // píldora arriba-derecha SOBRE icono/texto, sin reemplazar el centro
    // (dynamicValue sí ocupa el centro). Admite {{vars}} (ya interpolado).
    try {
      (ctx as any).shadowColor = 'transparent';
      try { (ctx as any).shadowOffsetY = 0; } catch { /* noop */ }
    } catch { /* noop */ }
    const badge = eff.badge.trim();
    if (badge !== '') {
      try {
        const short = badge.length > 4 ? `${badge.slice(0, 3)}…` : badge;
        const fs = 12 * U;
        ctx.font = `bold ${fs}px ${FONT_FAMILY}`;
        let tw = fs * 0.9;
        try { tw = ctx.measureText(short).width; } catch { /* estimación */ }
        const padX = 5 * U;
        const bw = Math.min(width - 8 * U, tw + padX * 2);
        const bh = 17 * U;
        const bx = width - bw - 4 * U;
        const by = 4 * U;
        ctx.save();
        try {
          ctx.fillStyle = '#d43d3d';
          ctx.beginPath();
          if (typeof (ctx as any).roundRect === 'function') {
            (ctx as any).roundRect(bx, by, bw, bh, bh / 2);
          } else {
            ctx.rect(bx, by, bw, bh);
          }
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(short, bx + bw / 2, by + bh / 2 + 0.5 * U);
        } finally {
          ctx.restore();
        }
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
      } catch { /* best-effort: el badge nunca rompe el render */ }
    }

    // Buffer RGB top-down nativo (lo que fillKeyBuffer espera por defecto).
    return canvasToRGBBuffer(canvas);
  }

  /**
   * Dibuja un icono Lucide centrado en (cx, cy) dentro de un cuadrado `box`,
   * tintado con `color` (= textColor, como la web vía currentColor).
   * Usa el `Path2D` de @napi-rs/canvas: el global no existe en Bun y era
   * la causa de que ningún icono llegase al StreamDeck.
   */
  async function tryDrawLucideIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      // Normalizar nombre: ArrowBigDown -> ArrowBigDown, arrow-big-down -> ArrowBigDown
      // Lucide usa PascalCase en el paquete 'lucide'. Además se acepta el
      // prefijo de alias `Lucide*` que muestra el selector web
      // (`LucideActivity` -> `Activity`): en el HW no existe como tal.
      const normalized = iconName.replace(/-/g, '').replace(/^./, (c: string) => c.toUpperCase());
      const stripLucide = (s: string) => s.replace(/^Lucide(?=[A-Z])/, '');
      // También probar con el nombre tal cual
      const candidates = [iconName, normalized, iconName.replace(/Icon$/, ''), normalized.replace(/Icon$/, ''), stripLucide(iconName), stripLucide(normalized)];
      
      let iconData: any = null;
      let foundName = '';
      for (const cand of candidates) {
        try {
          const mod: any = await getLucideModule();
          if (mod[cand]) {
            iconData = mod[cand];
            foundName = cand;
            break;
          }
          // Probar kebab-case a PascalCase
          const pascal = cand.split('-').map((p: string) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
          if (mod[pascal]) {
            iconData = mod[pascal];
            foundName = pascal;
            break;
          }
        } catch {}
      }
      
      if (!iconData || !Array.isArray(iconData) || iconData.length === 0) {
        // Lucide eliminó las marcas (YouTube/Twitch/GitHub…): probar con
        // simple-icons (`si:<slug>` o el nombre heredado) y con MDI
        // (`mdi:<kebab>`). Sin esto el HW caía al fallback de texto
        // mientras la web sí mostraba el logo.
        return await tryDrawSimpleIcon(ctx, canvasLib, iconName, cx, cy, box, color);
      }

      // iconData es array de [tag, attrs] como [["path", {d: "..."}]]
      // Dibujar centrado en (cx, cy) dentro del cuadrado `box` (viewBox 24).
      const scale = box / 24;
      const offsetX = cx - (24 * scale) / 2;
      const offsetY = cy - (24 * scale) / 2;

      const P2D = (canvasLib as any)?.Path2D ?? (globalThis as any)?.Path2D;
      
      ctx.save();
      let ok = true;
      ctx.translate(offsetX, offsetY);
        ctx.scale(scale, scale);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (const [tag, attrs] of iconData) {
          if (tag === 'path' && attrs.d) {
            if (!P2D) { ok = false; break; }
            try {
              const path = new P2D(attrs.d);
              if (attrs.fill && attrs.fill !== 'none') {
                ctx.fill(path);
              } else {
                ctx.stroke(path);
              }
            } catch {
              ok = false;
              break;
            }
          } else if (tag === 'circle' && attrs.cx) {
          ctx.beginPath();
          ctx.arc(Number(attrs.cx), Number(attrs.cy), Number(attrs.r), 0, Math.PI * 2);
          if (attrs.fill && attrs.fill !== 'none') ctx.fill();
          else ctx.stroke();
        } else if (tag === 'rect' && attrs.x !== undefined) {
          if (attrs.fill && attrs.fill !== 'none') {
            ctx.fillRect(Number(attrs.x), Number(attrs.y), Number(attrs.width), Number(attrs.height));
          } else {
            ctx.strokeRect(Number(attrs.x), Number(attrs.y), Number(attrs.width), Number(attrs.height));
          }
        } else if (tag === 'line') {
          ctx.beginPath();
          ctx.moveTo(Number(attrs.x1), Number(attrs.y1));
          ctx.lineTo(Number(attrs.x2), Number(attrs.y2));
          ctx.stroke();
        } else if (tag === 'polyline' && attrs.points) {
          const points = attrs.points.split(' ').map((p: string) => p.split(',').map(Number));
          ctx.beginPath();
          points.forEach(([x, y]: number[], i: number) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
          ctx.stroke();
        } else if (tag === 'polygon' && attrs.points) {
          const points = attrs.points.split(' ').map((p: string) => p.split(',').map(Number));
          ctx.beginPath();
          points.forEach(([x, y]: number[], i: number) => i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
          ctx.closePath();
          if (attrs.fill && attrs.fill !== 'none') ctx.fill();
          else ctx.stroke();
        }
      }
      ctx.restore();
      return ok;
    } catch (e) {
      // console.error('Failed to draw lucide icon', iconName, e);
      try { ctx.restore(); } catch { /* noop */ }
      return false;
    }
  }

  /**
   * Dibuja un icono de marca simple-icons centrado en (cx, cy) dentro de un
   * cuadrado `box`, tintado con `color`. Los glifos de simple-icons son
   * sólidos (una sola ruta con relleno), al contrario que los trazos Lucide.
   * Si no es una marca, cae a MDI (`mdi:<kebab>`, misma técnica de relleno).
   */
  async function tryDrawSimpleIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      const path = await getSimpleIconPath(iconName);
      if (!path) return await tryDrawMdiIcon(ctx, canvasLib, iconName, cx, cy, box, color);
      const P2D = (canvasLib as any)?.Path2D ?? (globalThis as any)?.Path2D;
      if (!P2D) return false;
      const scale = box / 24;
      ctx.save();
      try {
        ctx.translate(cx - (24 * scale) / 2, cy - (24 * scale) / 2);
        ctx.scale(scale, scale);
        ctx.fillStyle = color;
        ctx.fill(new P2D(path));
      } finally {
        ctx.restore();
      }
      return true;
    } catch {
      try { ctx.restore(); } catch { /* noop */ }
      return false;
    }
  }

  /**
   * Dibuja un icono Material (`mdi:<kebab>`, pestaña «Material») centrado en
   * (cx, cy) dentro de un cuadrado `box`, tintado con `color`. Los glifos de
   * MDI son sólidos (una sola ruta con relleno 24×24), como los de
   * simple-icons.
   */
  async function tryDrawMdiIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      const path = await getMdiIconPath(iconName);
      if (!path) return false;
      const P2D = (canvasLib as any)?.Path2D ?? (globalThis as any)?.Path2D;
      if (!P2D) return false;
      const scale = box / 24;
      ctx.save();
      try {
        ctx.translate(cx - (24 * scale) / 2, cy - (24 * scale) / 2);
        ctx.scale(scale, scale);
        ctx.fillStyle = color;
        ctx.fill(new P2D(path));
      } finally {
        ctx.restore();
      }
      return true;
    } catch {
      try { ctx.restore(); } catch { /* noop */ }
      return false;
    }
  }

  /**
   * Dibuja `iconImage` contenida (fit) y centrada en (cx, cy) dentro de un
   * cuadrado `box` (web: `.bd-kimg` 40px con cover y radio). Devuelve false
   * si no se pudo cargar: el llamador prueba con icono/emoji/texto.
   */
  async function tryDrawKeyImageBox(
    ctx: any,
    canvasLib: any,
    rel: unknown,
    cx: number,
    cy: number,
    box: number,
  ): Promise<boolean> {
    try {
      if (typeof rel !== 'string' || !rel) return false;
      const name = rel.split('?')[0].replace(/^\/assets\//, '');
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) return false;
      const { getDataDir } = await import('../paths');
      const { default: path } = await import('path');
      const file = Bun.file(path.join(getDataDir(), 'assets', name));
      if (!(await file.exists())) return false;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.byteLength) return false;
      const loader = (canvasLib as any)?.loadImage;
      if (typeof loader !== 'function') return false;
      const img: any = await loader(bytes);
      const iw = Number(img?.width) || 0;
      const ih = Number(img?.height) || 0;
      if (!iw || !ih) return false;
      const s = Math.min(box / iw, box / ih);
      const dw = Math.max(1, iw * s);
      const dh = Math.max(1, ih * s);
      const x = cx - dw / 2;
      const y = cy - dh / 2;
      ctx.save();
      try {
        if (typeof (ctx as any).roundRect === 'function') {
          const r = Math.min(8 * (box / 40), dw / 2, dh / 2);
          ctx.beginPath();
          (ctx as any).roundRect(x, y, dw, dh, r);
          ctx.clip();
        }
        ctx.drawImage(img, x, y, dw, dh);
      } finally {
        ctx.restore();
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Dibuja la imagen personalizada de la tecla (`iconImage`/`backgroundImage`,
   * URLs `/assets/<fichero>`) con recorte «cover» a 72x72.
   * Best-effort: GIF → primer frame; si no se puede cargar, no dibuja nada
   * y el llamador sigue con color + texto/icono.
   */
  async function tryDrawKeyImage(
    ctx: any,
    canvasLib: any,
    rel: unknown,
    width: number,
    height: number,
    cover: boolean
  ): Promise<boolean> {
    try {
      if (typeof rel !== 'string' || !rel) return false;
      const name = rel.split('?')[0].replace(/^\/assets\//, '');
      if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return false;
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) return false;
      const { getDataDir } = await import('../paths');
      const { default: path } = await import('path');
      const file = Bun.file(path.join(getDataDir(), 'assets', name));
      if (!(await file.exists())) return false;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.byteLength) return false;
      const loader = (canvasLib as any)?.loadImage;
      if (typeof loader !== 'function') return false;
      const img: any = await loader(bytes);
      const iw = Number(img?.width) || 0;
      const ih = Number(img?.height) || 0;
      if (!iw || !ih) return false;
      if (cover) {
        const s = Math.max(width / iw, height / ih);
        const dw = iw * s;
        const dh = ih * s;
        ctx.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
      } else {
        ctx.drawImage(img, 0, 0, width, height);
      }
      return true;
    } catch {
      return false;
    }
  }

  export function canvasToRGBBuffer(canvas: any): Buffer {
    const width = canvas.width;
    const height = canvas.height;

    // Get image data
    const imageData = canvas.getContext('2d').getImageData(0, 0, width, height);
    const data = imageData.data;

    // RGB top-down: es lo que fillKeyBuffer espera por defecto
    // (format 'rgb': fila 0 = arriba, stride width*3). Antes se emitía
    // BGR bottom-up de la era BMP y los rojos/azules salían cruzados.
    const buffer = Buffer.alloc(width * height * 3);
    let offset = 0;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixelIndex = (y * width + x) * 4;
        buffer[offset++] = data[pixelIndex]; // Red
        buffer[offset++] = data[pixelIndex + 1]; // Green
        buffer[offset++] = data[pixelIndex + 2]; // Blue
      }
    }

    return buffer;
  }
