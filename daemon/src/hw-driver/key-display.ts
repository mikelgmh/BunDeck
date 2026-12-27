/**
 * key-display.ts — Effective appearance of a key for the hardware.
 *
 * Replica in the daemon of `resolveDisplay()` (web: `useKeyEngine.ts`):
 * the first conditional appearance (`looks`) whose condition holds
 * wins; otherwise, base values. Texts with `{{…}}` are interpolated with
 * the daemon's same engine (`variables/templates.ts`, a superset
 * of the web `intp`: it accepts `{{name}}`, `{{vars.name}}` and filters).
 *
 * The environment includes global + built-in variables
 * (hora/minuto/segundo/dia/perfil/pagina) via `VariableStore.envFor`.
 */

import { baseEnv, evb, type Env } from '../variables/expressions';
import { renderTemplate } from '../variables/templates';
import { getVariableStore } from '../variables/store';

/** Icon/text color palette (same as the web: useKeyEngine.COLORS). */
export const KEY_COLORS = ['#e8e9eb', '#e8b04e', '#86cba5', '#82b4ea', '#ec8e7f', '#c7a6e0'];
/** Conditional backgrounds (same as the web: BGS; index 0 = no change). */
export const KEY_BGS: Array<string | undefined> = [undefined, '#5a2b2b', '#2b5a3a', '#2b3f5a', '#5a4a24', '#4b315e'];
/** Free color `#rrggbb` in a look (as opposed to a palette index). */
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const asHex = (v: unknown): string | undefined =>
  (typeof v === 'string' && HEX_RE.test(v) ? v : undefined);

export const DEFAULT_KEY_BG = '#2d3036';
export const DEFAULT_KEY_FG = '#e8e9eb';
export const DEFAULT_KEY_ICON = 'Zap';

export interface KeyLookLike {
  cond?: string;
  t?: string;
  /** Alternative top text (string = override, absent = inherits base). */
  tt?: string;
  /** Alternative bottom text (string = override, absent = inherits base). */
  tb?: string;
  i?: string;
  /** Palette index (0-5) or free color `#rrggbb`. */
  c?: number | string | null;
  /** Background index (0 = base) or free color `#rrggbb`. */
  bg?: number | string;
  /** Alternative font size (number = override, null/absent = inherits). */
  fs?: number | null;
  /** Alternative relief (boolean = override, null/absent = inherits). */
  sh?: boolean | null;
}

export interface KeyDisplayInput {
  label?: string;
  textTop?: string;
  textBottom?: string;
  title?: string;
  icon?: string;
  iconImage?: string;
  backgroundImage?: string;
  emoji?: string;
  textColor?: string;
  backgroundColor?: string;
  fontSize?: number;
  /** Emboss/shadow on the key's texts. */
  textRelief?: boolean;
  showTitle?: boolean;
  dynamicValue?: string | number | null;
  /**
   * Optional counter/badge for fixed mode (e.g. no. of unread emails
   * in `email.unread`): painted over the icon without replacing it
   * (unlike `dynamicValue`, which occupies the center). Accepts
   * `{{…}}` like the rest of the texts.
   */
  badge?: string | number | null;
  looks?: KeyLookLike[];
}

export interface ResolvedKeyDisplay {
  label: string;
  textTop: string;
  textBottom: string;
  icon: string;
  iconImage: string;
  backgroundImage: string;
  emoji: string;
  textColor: string;
  backgroundColor: string;
  fontSize: number;
  textRelief: boolean;
  showTitle: boolean;
  dynamicValue: string;
  badge: string;
}

/** Built-ins that change over time: they require periodic re-rendering. */
const TIME_RE = /(^|[^\p{L}\p{N}_])(hora|minuto|segundo|dia)(?![\p{L}\p{N}_])/u;
/** perfil/pagina also go into the env: if they change, the cache must invalidate. */
const SCOPE_RE = /(^|[^\p{L}\p{N}_])(perfil|pagina)(?![\p{L}\p{N}_])/u;

/**
 * Evaluation environment for the HW: daemon global variables +
 * built-ins. `perfil`/`pagina` are the visible names (HW session).
 */
export function getDaemonDisplayEnv(perfil = '', pagina = ''): Env {
  try {
    return getVariableStore().envFor('global', '', perfil, pagina);
  } catch {
    return baseEnv([], perfil, pagina);
  }
}

function interp(raw: unknown, env: Env): string {
  const s = String(raw ?? '');
  if (!s || !s.includes('{{')) return s;
  try {
    return renderTemplate(s, (name) => (env as any)[name], env);
  } catch {
    return s;
  }
}

/**
 * Resolves the effective appearance (looks + {{vars}}). Does not touch
 * `dynamicValue` (the driver sets it with the metrics already obtained).
 */
export function resolveKeyDisplay(raw: KeyDisplayInput, env: Env): ResolvedKeyDisplay {
  const looks = Array.isArray(raw?.looks) ? raw.looks : [];
  const hit = looks.find((l) => l?.cond && evb(l.cond, env));

  // The web distinguishes an explicitly empty icon ('') from an absent one: only the latter
  // gets the default Zap (ensureDefaultIcon on create).
  const rawIcon = (raw as any)?.icon;
  const icon = (hit?.i || (typeof rawIcon === 'string' ? rawIcon : DEFAULT_KEY_ICON)) as string;
  const colorIdx = hit && hit.c != null ? hit.c : null;
  const bgIdx = hit?.bg ?? null;
  const textColor =
    asHex(colorIdx) ?? (colorIdx != null && KEY_COLORS[colorIdx as number] ? KEY_COLORS[colorIdx as number] as string : (raw.textColor || DEFAULT_KEY_FG));
  const bgFromLook = asHex(bgIdx) ?? (bgIdx ? KEY_BGS[bgIdx as number] : undefined);
  const backgroundColor = bgFromLook ?? raw.backgroundColor ?? '';

  // On the web the visible title is label || textTop || textBottom; here all three
  // are interpolated (the web only interpolates label: this is a superset).
  const label = interp(hit?.t || raw.label || '', env);
  const textTop = interp(typeof hit?.tt === 'string' ? hit.tt : (raw.textTop || ''), env);
  const textBottom = interp(typeof hit?.tb === 'string' ? hit.tb : (raw.textBottom || ''), env);
  const badge = interp(raw.badge ?? '', env).trim();
  const lookFs = Number(hit?.fs ?? (hit as any)?.fontSize);
  const lookSh = hit?.sh ?? (hit as any)?.relief;

  return {
    label,
    textTop,
    textBottom,
    icon: typeof icon === 'string' ? icon : DEFAULT_KEY_ICON,
    iconImage: typeof raw.iconImage === 'string' ? raw.iconImage : '',
    backgroundImage: typeof raw.backgroundImage === 'string' ? raw.backgroundImage : '',
    emoji: typeof raw.emoji === 'string' ? raw.emoji : '',
    textColor,
    backgroundColor,
    fontSize: Number.isFinite(lookFs) && lookFs > 0
      ? Math.min(48, Math.max(8, Math.round(lookFs)))
      : (Number.isFinite(Number(raw.fontSize)) && Number(raw.fontSize) > 0 ? Number(raw.fontSize) : 14),
    textRelief: typeof lookSh === 'boolean' ? lookSh : raw.textRelief === true,
    showTitle: raw.showTitle !== false,
    dynamicValue: raw.dynamicValue == null ? '' : String(raw.dynamicValue),
    badge,
  };
}

/** Compact signature to detect changes and avoid useless repaints. */
export function resolvedSignature(eff: ResolvedKeyDisplay): string {
  return JSON.stringify([
    eff.label, eff.textTop, eff.textBottom, eff.icon, eff.iconImage,
    eff.backgroundImage, eff.emoji, eff.textColor, eff.backgroundColor,
    eff.fontSize, eff.textRelief, eff.showTitle, eff.dynamicValue, eff.badge,
  ]);
}

function displayTextOf(raw: KeyDisplayInput): string {
  const parts: string[] = [];
  for (const l of raw?.looks ?? []) parts.push(String(l?.cond ?? ''), String(l?.t ?? ''), String(l?.tt ?? ''), String(l?.tb ?? ''));
  parts.push(String(raw?.label ?? ''), String(raw?.textTop ?? ''), String(raw?.textBottom ?? ''), String(raw?.badge ?? ''));
  return parts.join('\n');
}

/**
 * Does the key need periodic re-rendering (1 s)? Conditions or texts with
 * built-ins for time/perfil/pagina, any `{{var}}` template
 * (e.g. `{{glucose}}` published by http.api-poll/http.http: without looks
 * the title must also follow the live variable). pc-vitals goes through
 * its own metrics polling (not covered here).
 */
export function displayNeedsLiveUpdate(raw: KeyDisplayInput): boolean {
  try {
    const text = displayTextOf(raw);
    if (TIME_RE.test(text) || SCOPE_RE.test(text)) return true;
    if (text.includes('{{')) return true;
    // A look with a condition (even a static one) can change via vars.
    return (raw?.looks ?? []).some((l) => !!l?.cond);
  } catch {
    return false;
  }
}
