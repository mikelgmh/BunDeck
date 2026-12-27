/**
 * strip-image.ts — Pure composition of a touch-strip segment (canvas).
 *
 * Extracted from `streamdeck-driver.ts` (item 240) with no connection or
 * DB dependency: content resolution (title/value/percent) + canvas render
 * + RGB buffer. Used by the HW driver (delegated class methods, identical
 * output to the physical strip) and by the `virtualdeck.strip` push of
 * the GPUI Virtual Deck Plus. One composition, two consumers.
 */

import { canvasToRGBBuffer, getCanvas } from './key-image';
import { getDaemonDisplayEnv } from './key-display';
import type { Env } from '../variables/expressions';
import { renderTemplate, templateVarNames } from '../variables/templates';

/** Resolved content of ONE strip segment (item 233) to paint. */
export interface StripSegmentContent {
  title: string;
  valueText: string;
  /** 0..1 when format is percent/pct and the value is numeric; else null. */
  percent: number | null;
  sig: string;
}

/** Touch-strip geometry of the connected model (item 233). */
export interface StripGeometry {
  lcdIndex: number;
  numEncoders: number;
  windowWidth: number;
  windowHeight: number;
  segmentWidth: number;
  segmentHeight: number;
  drawRegions: boolean;
}

/**
 * Does this encoder's strip feedback reference the given variable?
 * (feedback.valueVar, {{vars}} in feedback.titleTemplate or label).
 * Shared by the HW driver's variable subscription and the GPUI Virtual
 * Deck strip push (identical repaint triggers on both consumers).
 */
export function stripEncoderRefsVar(encoderData: any, varName: string): boolean {
  const data = encoderData && typeof encoderData === 'object' ? encoderData : {};
  const fb = data.feedback && typeof data.feedback === 'object' ? data.feedback : {};
  const valueVar = String(fb.valueVar ?? '').trim().replace(/^vars\./, '');
  if (valueVar === varName) return true;
  if (templateVarNames(String(fb.titleTemplate ?? '')).includes(varName)) return true;
  return templateVarNames(String(data.label ?? '')).includes(varName);
}

export function resolveStripSegmentContent(encoderData: any, encoderIndex: number, env: Env, geo?: StripGeometry): StripSegmentContent {
  const effEnv: Env = env ?? getDaemonDisplayEnv();
  const interp = (raw: unknown): string => {
    const s = String(raw ?? '');
    if (!s || !s.includes('{{')) return s;
    try { return renderTemplate(s, (name) => (effEnv as any)[name], effEnv); } catch { return s; }
  };
  const data = encoderData && typeof encoderData === 'object' ? encoderData : {};
  const feedback = data.feedback && typeof data.feedback === 'object' ? data.feedback : {};

  let title = interp(feedback.titleTemplate ?? '').trim();
  if (!title) title = interp(data.label ?? '').trim();
  if (!title) {
    const triggers: any = data.triggers && typeof data.triggers === 'object' ? data.triggers : {};
    const lists: any[] = [
      triggers.cw, triggers.ccw, triggers.touch, triggers.longTouch, triggers.swipe,
      triggers.push?.short, triggers.push?.long, triggers.push?.double, triggers.push?.triple,
    ];
    for (const list of lists) {
      if (!Array.isArray(list)) continue;
      const first = list.find((a: any) => a && typeof a === 'object' && a.enabled !== false);
      if (!first) continue;
      const typeStr = String(first.type ?? '');
      const head = typeStr.includes('.') ? typeStr.slice(typeStr.indexOf('.') + 1) : typeStr;
      const word = (head || typeStr).replace(/[-_]+/g, ' ').trim();
      if (word) { title = word.charAt(0).toUpperCase() + word.slice(1); break; }
    }
  }
  if (!title) title = `Dial ${encoderIndex + 1}`;

  const rawVarName = String(feedback.valueVar ?? '').trim().replace(/^vars\./, '');
  let rawValue: any = undefined;
  if (rawVarName) {
    rawValue = (effEnv as any)[rawVarName] ?? (effEnv as any)?.vars?.[rawVarName];
  }
  const format = String(feedback.format ?? '').toLowerCase();
  const isPercent = format === 'percent' || format === 'pct';
  let percent: number | null = null;
  if (isPercent) {
    const n = Number(rawValue);
    percent = Number.isFinite(n) ? Math.min(1, Math.max(0, n / 100)) : null;
  }
  const valueText =
    rawValue === undefined || rawValue === null
      ? ''
      : typeof rawValue === 'boolean'
        ? (rawValue ? 'sí' : 'no')
        : String(rawValue);

  const w = geo?.segmentWidth ?? 200;
  const h = geo?.segmentHeight ?? 100;
  const sig = JSON.stringify([title, valueText, percent === null ? null : Math.round(percent * 1000), w, h]);
  return { title, valueText, percent, sig };
}

export function renderStripSegmentCanvas(canvasLib: any, content: StripSegmentContent, width: number, height: number): any {
  const canvas = canvasLib.createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#10131a';
  ctx.fillRect(0, 0, width, height);
  try {
    ctx.fillStyle = '#1a1f2b';
    ctx.fillRect(0, height - 2, width, 2);
  } catch { /* noop */ }
  const FONT_FAMILY = `Arial, "DejaVu Sans", "Liberation Sans", sans-serif`;
  const ellipsis = (text: string, maxW: number): string => {
    try {
      if (ctx.measureText(text).width <= maxW) return text;
      let t = text;
      while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
      return `${t}…`;
    } catch { return text; }
  };
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8e9eb';
  const maxW = width - 20;
  try {
    ctx.font = `bold ${Math.max(11, Math.round(height * 0.14))}px ${FONT_FAMILY}`;
    if (content.title) ctx.fillText(ellipsis(content.title, maxW), 10, height * 0.28);
  } catch { /* noop */ }
  try {
    ctx.font = `bold ${Math.max(16, Math.round(height * 0.26))}px ${FONT_FAMILY}`;
    if (content.valueText) ctx.fillText(ellipsis(content.valueText, maxW), 10, height * 0.58);
  } catch { /* noop */ }
  if (content.percent !== null) {
    try {
      const bx = 10;
      const bw = width - 20;
      const bh = Math.max(4, Math.round(height * 0.06));
      const by = height - bh - 8;
      ctx.fillStyle = '#2d3036';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, bw, bh, bh / 2);
      else ctx.rect(bx, by, bw, bh);
      ctx.fill();
      const fw = Math.max(0, Math.min(bw, bw * content.percent));
      if (fw > 0) {
        ctx.fillStyle = '#86cba5';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, fw, bh, Math.min(bh / 2, fw / 2));
        else ctx.rect(bx, by, fw, bh);
        ctx.fill();
      }
      ctx.fillStyle = '#e8e9eb';
    } catch { /* noop */ }
  }
  return canvas;
}

export async function generateStripSegmentImage(content: StripSegmentContent, width = 200, height = 100): Promise<Buffer> {
  const canvasLib = await getCanvas();
  if (!canvasLib) throw new Error('canvas no disponible: no se puede renderizar el segmento');
  const canvas = renderStripSegmentCanvas(canvasLib, content, width, height);
  return canvasToRGBBuffer(canvas);
}

