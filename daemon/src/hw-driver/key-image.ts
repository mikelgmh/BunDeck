/**
 * key-image.ts — Pure composition of a key image (canvas).
 *
 * Extracted from `streamdeck-driver.ts` (item 239) with no connection
 * dependency: only canvas + `resolveKeyDisplay` + size. Used by the
 * HW driver (delegated class method) and by the `virtualdeck.keys`
 * push of the GPUI Virtual Deck. Output identical to the historical
 * one: square top-down RGB buffer of `size`×`size`.
 */

import { DEFAULT_KEY_BG, DEFAULT_KEY_FG, getDaemonDisplayEnv, resolveKeyDisplay } from './key-display';
import type { Env } from '../variables/expressions';

// canvas is native too: lazy so a missing canvas does not take the daemon down.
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
    console.warn('⚠️ canvas unavailable (HW render disabled):', e instanceof Error ? e.message : e);
    return null;
  }
}

// Cache of the 'lucide' module (large package): a single import instead of
// one per button. Without it, every icon render re-parses the package
// on the main thread and delays startup by seconds with HW connected.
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

// Cache of the 'simple-icons' module (brands like YouTube/Twitch/GitHub that
// Lucide removed, so HW fell back to text). Loaded on demand, the first
// time a brand icon is requested.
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

/** slug (lowercase) → simple-icons icon, built once. */
let simpleIconsBySlugCache: Map<string, any> | null = null;
/** normalized title (no spaces/punctuation) → icon. */
let simpleIconsByTitleCache: Map<string, any> | null = null;
/** list for word-of-title search (`Chrome` → Google Chrome). */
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
 * Resolves a simple-icons brand icon from the stored name:
 * - `si:<slug>` (the selector's "Simple Icons" tab): e.g. `si:youtube`.
 * - Removed Lucide brand name (legacy profiles): `Youtube`,
 *   `Twitch`, `Github` → slugs `youtube`, `twitch`, `github`.
 * - Brand PascalCase name from the "Icons" tab (`Facebook`,
 *   `Chrome`…): slug, title or title word (`Google Chrome`).
 * Returns the SVG `path` (solid 24×24 glyph) or null if not a brand.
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
    // Brand with PascalCase name (the Lucide lookup already failed): try slug,
    // normalized title and single title word. Lowercase only for
    // leftovers (one-letter names like `X` resolve via Lucide first).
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

// Cache of the '@mdi/js' module ("Material" tab: `mdi:<kebab>`, e.g.
// `mdi:home-assistant`). Exports are direct SVG paths
// (`mdiHomeAssistant: "M..."`), no metadata: the kebab is converted to
// PascalCase with the `mdi` prefix to look up the export.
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
 * Resolves a Material icon (`mdi:<kebab>`, "Material" tab of the
 * selector) to its SVG `path` (solid filled 24×24 glyph) or null if not MDI.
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
 * Generates a key image replicating StageBoard (web): background
 * `backgroundColor` (+ `backgroundImage` in cover), center
 * (`dynamicValue` > `iconImage` > tinted Lucide icon > `emoji`),
 * `textTop` at top and `textBottom`/`label` at bottom (if `showTitle`).
 * Icon and text coexist (before, the icon was painted without text).
   *
 * `buttonData` may arrive raw (with `looks`/`{{vars}}`): it is resolved
 * with `resolveKeyDisplay`. The buffer is native-size top-down RGB.
   */
  export async function generateButtonImage(buttonData: any, size: number, env?: Env): Promise<Buffer> {
    const s = size && Number.isInteger(size) && size > 0 ? size : 72;
    const width = s;
    const height = s;

    const canvasLib = await getCanvas();
    if (!canvasLib) throw new Error('canvas unavailable: cannot render the key');

    const eff = resolveKeyDisplay(buttonData ?? {}, env ?? getDaemonDisplayEnv());

    const canvas = canvasLib.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const U = s / 72;

  // Solid background (the web uses a gradient; HW asks for flat color).
    ctx.fillStyle = eff.backgroundColor || DEFAULT_KEY_BG;
    ctx.fillRect(0, 0, width, height);

  // Background image in cover (best-effort).
    await tryDrawKeyImage(ctx, canvasLib, eff.backgroundImage, width, height, true);

  // Text/icon color.
    const fg = eff.textColor || DEFAULT_KEY_FG;
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  // Relief: subtle bottom shadow (same effect as web text-shadow).
    try {
      if ((eff as any).textRelief === true) {
        (ctx as any).shadowColor = 'rgba(0,0,0,0.65)';
        (ctx as any).shadowBlur = 0;
        (ctx as any).shadowOffsetY = Math.max(1, Math.round(1 * U));
      } else {
        (ctx as any).shadowColor = 'transparent';
        try { (ctx as any).shadowOffsetY = 0; } catch { /* noop */ }
      }
    } catch { /* canvas without shadows */ }
    
  // Web-style layout: textTop at top, center (dynamic/image/icon/emoji)
  // and textBottom/label at bottom. Icon and text coexist.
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
      } catch { /* measurement unavailable: base size */ }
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
    // Dynamic value: large and centered (web: .bd-dyn mono).
      fitFont(dyn, dyn.length > 6 ? 16 * U : 22 * U, 'bold');
      ctx.fillText(ellipsis(dyn), cx, centerY);
    } else {
    // Center: iconImage (contain) > tinted Lucide icon > emoji.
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
      // No central visual: large text (classic by-text keys).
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

  // textTop at top (web: .bd-tt).
    if (hasTop) {
      fitFont(eff.textTop.trim(), Math.max(10 * U, eff.fontSize * U * 0.85));
      ctx.fillText(ellipsis(eff.textTop.trim()), cx, topH / 2 + 1 * U);
    }
  // textBottom/label at bottom (web: .bd-tb/small, dimmed tone).
    if (hasBottom) {
      fitFont(bottomText, Math.max(10 * U, eff.fontSize * U * 0.8));
      const prevAlpha = ctx.globalAlpha;
      try { ctx.globalAlpha = 0.92; } catch { /* noop */ }
      ctx.fillText(ellipsis(bottomText), cx, height - botH / 2);
      try { ctx.globalAlpha = prevAlpha; } catch { /* noop */ }
    }

  // Fixed-mode badge/counter (e.g. unread mail count):
  // pill at top-right OVER icon/text, without replacing the center
  // (dynamicValue does take the center). Supports {{vars}} (already interpolated).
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
        try { tw = ctx.measureText(short).width; } catch { /* estimate */ }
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
      } catch { /* best-effort: the badge never breaks the render */ }
    }

  // Native top-down RGB buffer (what fillKeyBuffer expects by default).
    return canvasToRGBBuffer(canvas);
  }

  /**
 * Draws a Lucide icon centered at (cx, cy) inside a `box` square,
 * tinted with `color` (= textColor, like the web via currentColor).
 * Uses @napi-rs/canvas `Path2D`: the global does not exist in Bun and was
 * the reason no icon ever reached the StreamDeck.
   */
  async function tryDrawLucideIcon(
    ctx: any, canvasLib: any, iconName: string, cx: number, cy: number, box: number, color: string,
  ): Promise<boolean> {
    try {
      // Normalize name: ArrowBigDown -> ArrowBigDown, arrow-big-down -> ArrowBigDown
      // Lucide uses PascalCase in the 'lucide' package. The `Lucide*` alias
      // prefix shown by the web selector is also accepted
      // (`LucideActivity` -> `Activity`): it does not exist as such on HW.
      const normalized = iconName.replace(/-/g, '').replace(/^./, (c: string) => c.toUpperCase());
      const stripLucide = (s: string) => s.replace(/^Lucide(?=[A-Z])/, '');
      // Also try the name as-is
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
      // Try kebab-case to PascalCase
          const pascal = cand.split('-').map((p: string) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
          if (mod[pascal]) {
            iconData = mod[pascal];
            foundName = pascal;
            break;
          }
        } catch {}
      }
      
      if (!iconData || !Array.isArray(iconData) || iconData.length === 0) {
        // Lucide removed the brands (YouTube/Twitch/GitHub…): try
        // simple-icons (`si:<slug>` or the inherited name) and MDI
        // (`mdi:<kebab>`). Without this HW fell back to text
        // while the web did show the logo.
        return await tryDrawSimpleIcon(ctx, canvasLib, iconName, cx, cy, box, color);
      }

      // iconData is an array of [tag, attrs] like [["path", {d: "..."}]]
      // Draw centered at (cx, cy) inside the `box` square (viewBox 24).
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
 * Draws a simple-icons brand icon centered at (cx, cy) inside a `box`
 * square, tinted with `color`. simple-icons glyphs are solid
 * (a single filled path), unlike Lucide strokes.
 * If it is not a brand, falls back to MDI (`mdi:<kebab>`, same fill technique).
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
 * Draws a Material icon (`mdi:<kebab>`, "Material" tab) centered at
 * (cx, cy) inside a `box` square, tinted with `color`. MDI glyphs are
 * solid (a single filled 24×24 path), like simple-icons ones.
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
 * Draws `iconImage` contained (fit) and centered at (cx, cy) inside a
 * `box` square (web: `.bd-kimg` 40px with cover and radius). Returns false
 * if it could not be loaded: the caller tries icon/emoji/text.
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
 * Draws the key's custom image (`iconImage`/`backgroundImage`,
 * `/assets/<file>` URLs) cover-cropped to 72x72.
 * Best-effort: GIF → first frame; if it cannot load, draws nothing
 * and the caller continues with color + text/icon.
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

  // Top-down RGB: what fillKeyBuffer expects by default
  // (format 'rgb': row 0 = top, stride width*3). It used to emit
  // bottom-up BGR from the BMP era and reds/blues came out swapped.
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
