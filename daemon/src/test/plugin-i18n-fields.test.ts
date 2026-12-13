/**
 * plugin-i18n-fields.test.ts — anti-regresión de cobertura i18n en CAMPOS.
 *
 * Complementa a plugin-i18n.test.ts (que solo miraba name/description de
 * acciones): aquí se exige que TODO campo visible tenga dict es+en real y
 * que ningún par en==es sea una traducción pendiente.
 *
 * Cubre: manifiesto (name/description/instructions), acciones
 * (name/description), schema y settingsSchema (title/description/
 * placeholder/options), states y variables (label).
 *
 * Un par en==es solo se permite si es neutro (números, URLs, hotkeys,
 * siglas, cognados/marcas en NEUTRAL_WORDS...). Si este test falla con un
 * valor nuevo, o se traduce o se justifica en NEUTRAL_WORDS: nunca se
 * silencia con en=es.
 *
 * Tampoco puede quedar ningún `TODO i18n` en los plugins nativos.
 */
import { describe, it, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getNativeManifests } from '../plugins/index';

/** Palabras idénticas en ambos idiomas (cognados, marcas, siglas,
 *  términos técnicos que en ES se usan en inglés, topónimos...).
 *  Entradas verificadas a mano: NO añadir traducciones pendientes aquí. */
const NEUTRAL_WORDS: Set<string> = new Set([
  'PNG', 'JPG', 'JPEG', 'CPU', 'GPU', 'RAM', 'URL', 'API', 'MIDI', 'OSC',
  'ICS', 'HTTP', 'HTTPS', 'JSON', 'X', 'Y', 'Slot', 'Preset', 'Strip', 'Bus',
  'SteamID64', 'Client ID', 'Refresh token', 'Gmail', 'Outlook',
  'Outlook / Microsoft 365', 'Google Meet', 'Microsoft Teams', 'Just Chatting',
  'Sunset', 'Madrid', 'Error', 'Info', 'Zoom', 'Zoom (Z)', 'Pause', 'Monitor',
  'Color', 'Variable', 'Visible', 'Normal', 'Jog / Shuffle', 'Jog / Shuttle', 'API key',
  'Auto (RPC + fallback)', 'Celsius (°C)', 'Fahrenheit (°F)',
  // Nombres propios de plugins (marcas): idénticos en ambos idiomas.
  'PC Vitals', 'OBS Studio', 'Home Assistant', 'Spotify', 'Slack', 'Discord',
  'Twitch', 'YouTube', 'Soundboard', 'Voicemod', 'VoiceMeeter',
  'ShadowPlay (NVIDIA)', 'Webcam', 'Adobe Photoshop', 'Adobe Premiere Pro',
  'DaVinci Resolve', 'Blender', 'MIDI / OSC', 'Steam', 'Minecraft',
  'Philips Hue Extra', 'Govee', 'Tuya', 'Tapo', 'BunDeck', 'Nanoleaf', 'Shelly',
  // Marcas de la hornada P1-diff (verificadas: nombres propios de producto).
  'PowerPoint', 'Google Slides', 'Keynote', 'Impress', 'Streaming Extra',
  'Key Light', 'Epic Games', 'GOG Galaxy', 'Xbox', 'pihole', 'Bits',
  // Unidades con nombre propio (precedente: Celsius/Fahrenheit).
  'Kelvin',
  // Marcas de la hornada de huecos VLC/Telegram (nombres propios de producto).
  'VLC Pro',
  // Marcas de la hornada sim/vtuber (nombres propios de producto).
  'VTube Studio',
  // Nombres de presets/layouts: etiquetas propias, no se traducen.
  'Streaming',
  // Tokens de ejemplo en minúsculas (apps/hosts/comandos).
  'obs', 'notepad', 'streaming', 'localhost',
  // Nombres de presets/layouts: etiquetas propias, no se traducen.
  // Términos técnicos idénticos en ES/EN del lote P0 de sistema
  // (siglas de conectores, marcas de radio y ruta de ejemplo de herramienta).
  // 'es'/'base' = código ISO 639-1 y modelo Whisper (idénticos por definición).
  'HDMI 1', 'HDMI 2', 'DisplayPort', 'WiFi', 'Bluetooth',
  'C:\\tools\\ControlMyMonitor.exe',
  'Streaming', 'es', 'base',
]);

/** ¿El valor es neutro (no necesita traducción)? */
export function isNeutralI18nValue(input: unknown): boolean {
  if (typeof input !== 'string') return true;
  const t = input.trim();
  if (!t) return true;
  if (NEUTRAL_WORDS.has(t)) return true;
  // Sin letras: números, símbolos, puntuación, espacios.
  if (/^[\d\s.,;:_%+\-*/\\()[\]{}=|&@#'"…°µ×÷→←↑↓⏻⏼⏽◉●○■▲▼◆◇★☆♪♫🔊🔇🎙️⏯️⏸️⏹️⏭️⏮️🔀🔁!?¡¿§$€£¥~^<>\n\r\t]*$/.test(t)) return true;
  // URLs / ejemplos con esquema.
  if (t.includes('://')) return true;
  // JSON de ejemplo (p. ej. {"pressType": "short"}).
  if (/^[[{]/.test(t)) {
    try { JSON.parse(t); return true; } catch { /* no es JSON: sigue */ }
  }
  // Rutas absolutas / direcciones OSC.
  if (t.startsWith('/')) return true;
  // Atajos de teclado (ctrl+shift+m, alt+f10...).
  if (t.includes('+') && /^[a-z0-9+\-,.;:()\/\\ \[\]]+$/i.test(t)) return true;
  // Siglas e IDs en mayúsculas (GET, C012345, A1, ES, H6159...).
  if (/^[A-Z0-9_.\-:]+$/.test(t)) return true;
  // Cantidad + unidad (30 s, 4000 ms...).
  if (/^\d+(\.\d+)?\s*[a-zA-Z°%µΩ/]+$/.test(t)) return true;
  // Tokens de ejemplo (IDs, versiones, hosts, máscaras…): sin espacios,
  // con algún carácter no alfabético (dígitos, puntos, •, …).
  if (/^[\w•.…:+\-/]+$/.test(t) && /[^a-zA-Z]/.test(t)) return true;
  // Token técnico en minúsculas con dígitos/puntos/guiones (hosts,
  // ejecutables, versiones, MACs...). Los tokens solo-alfabéticos van a
  // NEUTRAL_WORDS para no colar palabras sin traducir.
  if (/^[a-z][a-z0-9_.\-/]*$/i.test(t) && /[^a-zA-Z]/.test(t)) return true;
  // Identificadores camelCase de ejemplo (micSilenciado...).
  if (/^[a-z][A-Za-z0-9_]*$/.test(t) && /[A-Z]/.test(t.slice(1))) return true;
  return false;
}

interface Pair { where: string; es: string; en: string }

function pushPair(out: Pair[], where: string, es: unknown, en: unknown) {
  if (typeof es === 'string' && es && typeof en === 'string' && en) {
    out.push({ where, es, en });
  }
}

/** Todos los pares es/en presentes en los manifiestos nativos. */
function collectPairs(): Pair[] {
  const out: Pair[] = [];
  for (const m of getNativeManifests() as any[]) {
    pushPair(out, `${m.id} manifest.name`, m?.i18n?.es?.name, m?.i18n?.en?.name);
    pushPair(out, `${m.id} manifest.description`, m?.i18n?.es?.description, m?.i18n?.en?.description);
    pushPair(out, `${m.id} manifest.instructions`, m?.i18n?.es?.instructions, m?.i18n?.en?.instructions);
    for (const a of m.actions ?? []) {
      pushPair(out, `${m.id}.${a?.id} action.name`, a?.i18n?.es?.name, a?.i18n?.en?.name);
      pushPair(out, `${m.id}.${a?.id} action.description`, a?.i18n?.es?.description, a?.i18n?.en?.description);
      const schemas: Array<[string, any]> = [
        ['schema', a?.schema],
        ['settingsSchema', m?.settingsSchema],
      ];
      for (const [kind, schema] of schemas) {
        for (const [pk, p] of Object.entries((schema?.properties ?? {}) as Record<string, any>)) {
          const tag = kind === 'settingsSchema' ? `${m.id}#settings.${pk}` : `${m.id}.${a?.id}.${pk}`;
          pushPair(out, `${tag} prop.title`, p?.i18n?.es?.title, p?.i18n?.en?.title);
          pushPair(out, `${tag} prop.description`, p?.i18n?.es?.description, p?.i18n?.en?.description);
          pushPair(out, `${tag} prop.placeholder`, p?.i18n?.es?.placeholder, p?.i18n?.en?.placeholder);
          // Opciones: dict de la prop (mapa o array) y/o i18n por opción.
          const esO = p?.i18n?.es?.options;
          const enO = p?.i18n?.en?.options;
          const optKeys = new Set([...Object.keys(esO ?? {}), ...Object.keys(enO ?? {})]);
          if (Array.isArray(esO) || Array.isArray(enO)) {
            const arr = (Array.isArray(esO) ? esO : enO) as Array<any>;
            for (const o of arr) pushPair(out, `${tag} opt.${o?.value}`, o?.i18n?.es?.label ?? (esO as any)?.[o?.value], o?.i18n?.en?.label ?? (enO as any)?.[o?.value]);
          } else {
            for (const k of optKeys) pushPair(out, `${tag} opt.${k}`, (esO as any)?.[k], (enO as any)?.[k]);
          }
          for (const o of p?.ui?.options ?? []) {
            pushPair(out, `${tag} uiopt.${o?.value}`, o?.i18n?.es?.label, o?.i18n?.en?.label);
          }
        }
      }
      for (const s of a?.states ?? []) {
        pushPair(out, `${m.id}.${a?.id} state.${s?.value}`, s?.i18n?.es?.label, s?.i18n?.en?.label);
      }
      for (const v of a?.variables ?? []) {
        pushPair(out, `${m.id}.${a?.id} var.${v?.name}`, v?.i18n?.es?.label, v?.i18n?.en?.label);
      }
    }
  }
  return out;
}

describe('i18n de campos (anti-regresión)', () => {
  it('sin TODO i18n en plugins nativos', () => {
    const dir = join(import.meta.dir, '..', 'plugins');
    const bad: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.plugin.ts'))) {
      const src = readFileSync(join(dir, f), 'utf8');
      if (src.includes('TODO i18n')) bad.push(f);
    }
    expect(bad).toEqual([]);
  });

  it('todo campo visible tiene dict es+en (no solo name/description)', () => {
    const missing: string[] = [];
    for (const m of getNativeManifests() as any[]) {
      for (const f of ['name', 'description'] as const) {
        if (typeof m?.[f] === 'string' && m[f] && (typeof m?.i18n?.es?.[f] !== 'string' || typeof m?.i18n?.en?.[f] !== 'string')) {
          missing.push(`${m.id} manifest.${f}`);
        }
      }
      if (typeof m?.instructions === 'string' && m.instructions && (typeof m?.i18n?.es?.instructions !== 'string' || typeof m?.i18n?.en?.instructions !== 'string')) {
        missing.push(`${m.id} manifest.instructions`);
      }
      const checkProps = (props: Record<string, any>, tag: (pk: string) => string) => {
        for (const [pk, p] of Object.entries(props ?? {})) {
          if (typeof p?.title === 'string' && p.title && (typeof p?.i18n?.es?.title !== 'string' || typeof p?.i18n?.en?.title !== 'string')) {
            missing.push(`${tag(pk)} prop.title`);
          }
          if (typeof p?.description === 'string' && p.description && (typeof p?.i18n?.es?.description !== 'string' || typeof p?.i18n?.en?.description !== 'string')) {
            missing.push(`${tag(pk)} prop.description`);
          }
          if (typeof p?.ui?.placeholder === 'string' && p.ui.placeholder && (typeof p?.i18n?.es?.placeholder !== 'string' || typeof p?.i18n?.en?.placeholder !== 'string')) {
            missing.push(`${tag(pk)} prop.placeholder`);
          }
          // Opciones: vale i18n por opción o dict de la prop en ambos idiomas.
          const esO = p?.i18n?.es?.options;
          const enO = p?.i18n?.en?.options;
          for (const o of p?.ui?.options ?? []) {
            const perOpt = typeof o?.i18n?.es?.label === 'string' && typeof o?.i18n?.en?.label === 'string';
            const viaDict = esO != null && enO != null && (
              (typeof esO === 'object' && !Array.isArray(esO) && typeof (esO as any)?.[String(o.value)] === 'string' &&
               typeof enO === 'object' && !Array.isArray(enO) && typeof (enO as any)?.[String(o.value)] === 'string') ||
              (Array.isArray(esO) && Array.isArray(enO))
            );
            if (!perOpt && !viaDict) missing.push(`${tag(pk)} opt.${String(o?.value)}`);
          }
        }
      };
      for (const a of m.actions ?? []) {
        for (const f of ['name', 'description'] as const) {
          if (typeof a?.[f] === 'string' && a[f] && (typeof a?.i18n?.es?.[f] !== 'string' || typeof a?.i18n?.en?.[f] !== 'string')) {
            missing.push(`${m.id}.${a?.id} action.${f}`);
          }
        }
        checkProps(a?.schema?.properties ?? {}, (pk) => `${m.id}.${a?.id}.${pk}`);
        for (const s of a?.states ?? []) {
          if (typeof s?.label === 'string' && s.label && (typeof s?.i18n?.es?.label !== 'string' || typeof s?.i18n?.en?.label !== 'string')) {
            missing.push(`${m.id}.${a?.id} state.${String(s?.value)}`);
          }
        }
        for (const v of a?.variables ?? []) {
          if (typeof v?.label === 'string' && v.label && (typeof v?.i18n?.es?.label !== 'string' || typeof v?.i18n?.en?.label !== 'string')) {
            missing.push(`${m.id}.${a?.id} var.${String(v?.name)}`);
          }
        }
      }
      checkProps(m?.settingsSchema?.properties ?? {}, (pk) => `${m.id}#settings.${pk}`);
    }
    expect(missing).toEqual([]);
  });

  it('ningún en==es salvo valores neutros (allowlist explícita)', () => {
    const bad = collectPairs().filter(
      ({ es, en }) => es === en && !isNeutralI18nValue(es)
    );
    expect(bad.map(({ where, es }) => `${where} = ${JSON.stringify(es)}`)).toEqual([]);
  });
});
