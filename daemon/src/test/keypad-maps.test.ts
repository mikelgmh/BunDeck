/**
 * keypad-maps.test.ts — Mapas y compatibilidad de keypads (todo puro).
 *
 * - DeviceKind 'keypad' tratado como deck (classic + tamaño exacto).
 * - resolveKeypadSize: override > layout_model > defecto 4×5.
 * - Mapa por defecto del numpad genérico de 17 teclas en grid 4×5.
 * - validateKeypadLayout: claves, rango y duplicados.
 * - resolveKeypadPosition: layout_map del dispositivo > defecto.
 */
import { describe, it, expect } from 'bun:test';
import {
  checkPageCompatibility,
  resolveKeypadSize,
  resolveKeypadPosition,
  parseLayoutMap,
  validateKeypadLayout,
  hidFromUsageId,
  DEFAULT_KEYPAD_USAGE_MAP,
  KEYPAD_CODE_TO_USAGE,
  KEYPAD_USAGE_TO_CODE,
  KEYPAD_MODELS,
  DEFAULT_KEYPAD_MODEL,
  isKeypadCaptureMode,
  type LogicalDevice,
  type PageView,
} from '../devices';

let n = 0;
const keypad = (patch?: Partial<LogicalDevice>): LogicalDevice => {
  n += 1;
  return {
    id: `kp-${n}`, name: 'Keypad', kind: 'keypad', model: null,
    cols: null, rows: null, hw_path: null,
    hw_vid: null, hw_pid: null, hw_serial: null,
    capture_mode: 'exclusive', swallow: 1,
    layout_model: 'generic-17', layout_map: null,
    ...patch,
  };
};
const page = (patch?: Partial<PageView>): PageView => ({
  id: `pg-${Math.random().toString(36).slice(2, 8)}`, profile_id: 'prof',
  name: 'P', is_folder: 0, parent_id: null,
  grid_cols: 4, grid_rows: 5, data: {}, ...patch,
});

describe('keypad tratado como deck (classic + tamaño exacto)', () => {
  it('acepta cuadrícula 4×5 con el modelo genérico', () => {
    expect(checkPageCompatibility(page(), keypad()).ok).toBe(true);
  });
  it('rechaza modo libre', () => {
    const r = checkPageCompatibility(page({ data: { layoutMode: 'gridstack' } }), keypad());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('modo libre');
    expect(r.why).toMatch(/keypad/);
  });
  it('rechaza otro tamaño', () => {
    const r = checkPageCompatibility(page({ grid_cols: 5, grid_rows: 3 }), keypad());
    expect(r.ok).toBe(false);
    expect(r.short).toBe('tamaño 5×3');
  });
  it('hwGrid manda sobre el modelo configurado', () => {
    const p = page({ grid_cols: 3, grid_rows: 2 });
    const kp = keypad({ layout_model: 'macropad-12' });
    expect(checkPageCompatibility(p, kp, undefined, { cols: 3, rows: 2 }).ok).toBe(true);
    expect(checkPageCompatibility(p, kp, undefined, { cols: 5, rows: 3 }).ok).toBe(false);
  });
  it('override cols/rows manda sobre el modelo', () => {
    const kp = keypad({ cols: 5, rows: 3, layout_model: 'generic-17' });
    expect(checkPageCompatibility(page({ grid_cols: 5, grid_rows: 3 }), kp).ok).toBe(true);
    expect(checkPageCompatibility(page(), kp).ok).toBe(false);
  });
});

describe('resolveKeypadSize', () => {
  it('defecto 4×5 (generic-17)', () => {
    expect(resolveKeypadSize(keypad())).toEqual({ cols: 4, rows: 5 });
    expect(DEFAULT_KEYPAD_MODEL).toBe('generic-17');
  });
  it('modelos conocidos resuelven su tamaño', () => {
    for (const m of KEYPAD_MODELS) {
      const s = resolveKeypadSize(keypad({ layout_model: m.id, layout_map: null }));
      expect(s).toEqual({ cols: m.cols, rows: m.rows });
    }
  });
  it('hay al menos 3 modelos semilla y son documentados', () => {
    expect(KEYPAD_MODELS.length).toBeGreaterThanOrEqual(3);
  });
  it('override explícito manda', () => {
    expect(resolveKeypadSize(keypad({ cols: 8, rows: 4 }))).toEqual({ cols: 8, rows: 4 });
  });
});

describe('mapa por defecto del numpad de 17 teclas', () => {
  it('cubre las 17 teclas en celdas 0..19 sin duplicados', () => {
    const vals = Object.values(DEFAULT_KEYPAD_USAGE_MAP);
    expect(vals).toHaveLength(17);
    expect(new Set(vals).size).toBe(17);
    for (const v of vals) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(20);
    }
  });
  it('Numpad1..0 y Enter caen en posiciones de numpad real', () => {
    // Fila 7-8-9, 4-5-6, 1-2-3, 0 ancho + Enter lateral.
    expect(DEFAULT_KEYPAD_USAGE_MAP['95']).toBe(4); // Numpad7
    expect(DEFAULT_KEYPAD_USAGE_MAP['89']).toBe(12); // Numpad1
    expect(DEFAULT_KEYPAD_USAGE_MAP['98']).toBe(16); // Numpad0
    expect(DEFAULT_KEYPAD_USAGE_MAP['88']).toBe(15); // Enter
    expect(DEFAULT_KEYPAD_USAGE_MAP['83']).toBe(0); // NumLock
  });
  it('códigos y usages son inversos consistentes', () => {
    expect(KEYPAD_CODE_TO_USAGE['Numpad1']).toBe(89);
    expect(KEYPAD_USAGE_TO_CODE[89]).toBe('Numpad1');
    expect(KEYPAD_CODE_TO_USAGE['F13']).toBe(104);
    expect(KEYPAD_USAGE_TO_CODE[115]).toBe('F24');
  });
});

describe('resolveKeypadPosition', () => {
  it('por defecto: usage → posición', () => {
    expect(resolveKeypadPosition(keypad(), 89, 'Numpad1')).toBe(12);
    expect(resolveKeypadPosition(keypad(), 224, 'NumpadEnter')).toBe(15);
  });
  it('usage sin tecla → null', () => {
    expect(resolveKeypadPosition(keypad(), 4, 'a')).toBeNull();
    expect(resolveKeypadPosition(keypad(), 9999, null)).toBeNull();
  });
  it('layout_map del dispositivo manda (por usage y por código)', () => {
    const kp = keypad({ layout_map: { '89': 3, F13: 7 } });
    expect(resolveKeypadPosition(kp, 89, 'Numpad1')).toBe(3);
    expect(resolveKeypadPosition(kp, 104, 'F13')).toBe(7);
    // El resto sigue al defecto.
    expect(resolveKeypadPosition(kp, 90, 'Numpad2')).toBe(13);
  });
  it('layout_map serializado (JSON-as-TEXT) también vale', () => {
    const kp = keypad({ layout_map: JSON.stringify({ '89': 5 }) as any });
    expect(resolveKeypadPosition(kp, 89, 'Numpad1')).toBe(5);
  });
});

describe('parseLayoutMap', () => {
  it('acepta objeto y JSON, descarta basura', () => {
    expect(parseLayoutMap({ '89': 3 })).toEqual({ '89': 3 });
    expect(parseLayoutMap(JSON.stringify({ '89': 3 }))).toEqual({ '89': 3 });
    expect(parseLayoutMap(null)).toEqual({});
    expect(parseLayoutMap('no-json')).toEqual({});
    expect(parseLayoutMap([1, 2])).toEqual({});
    expect(parseLayoutMap({ '89': 'x' })).toEqual({});
  });
});

describe('hidFromUsageId (escala helper → id corto)', () => {
  it('ids cortos pasan intactos (hex en cualquier caja)', () => {
    expect(hidFromUsageId(89)).toBe(89);
    expect(hidFromUsageId('89')).toBe(89);
    expect(hidFromUsageId('0x59')).toBe(89);
    expect(hidFromUsageId('0X59')).toBe(89);
    expect(hidFromUsageId('0x5E')).toBe(94);
  });
  it('usages completos del helper (0x07<<16|id) curan al id', () => {
    expect(hidFromUsageId(0x070059)).toBe(89); // 458841, Numpad1 real del log
    expect(hidFromUsageId('458841')).toBe(89);
    expect(hidFromUsageId('0x70059')).toBe(89); // clave vieja del bug de escala
    expect(hidFromUsageId(458759)).toBe(7); // tecla 'd' del log vivo
  });
  it('códigos canónicos y basura → null (no son usages)', () => {
    expect(hidFromUsageId('Numpad1')).toBeNull();
    expect(hidFromUsageId('F13')).toBeNull();
    expect(hidFromUsageId(null)).toBeNull();
    expect(hidFromUsageId('')).toBeNull();
    expect(hidFromUsageId(-1)).toBeNull();
    expect(hidFromUsageId('zz')).toBeNull();
    expect(hidFromUsageId(0x0c0066)).toBeNull(); // otra página: no inventar
  });
});

describe('resolveKeypadPosition con usages completos y mapas viejos', () => {
  it('usage completo del helper resuelve igual que el id', () => {
    expect(resolveKeypadPosition(keypad(), 0x070059, 'Numpad1')).toBe(12);
    expect(resolveKeypadPosition(keypad(), 458841, 'Numpad1')).toBe(12);
  });
  it('mapa viejo con claves completas se cura en caliente (cualquier caja)', () => {
    const kp = keypad({ layout_map: { '0x70059': 3 } as any });
    expect(resolveKeypadPosition(kp, 89, 'Numpad1')).toBe(3);
    expect(resolveKeypadPosition(kp, 458841, 'Numpad1')).toBe(3);
    const kp2 = keypad({ layout_map: { '458841': 5 } as any });
    expect(resolveKeypadPosition(kp2, 89, 'Numpad1')).toBe(5);
    const kp3 = keypad({ layout_map: { '0x5E': 7 } as any });
    expect(resolveKeypadPosition(kp3, 94, 'Numpad6')).toBe(7);
  });
});

describe('validateKeypadLayout', () => {
  const size = { cols: 4, rows: 5 };
  it('mapa válido pasa', () => {
    const r = validateKeypadLayout({ '89': 12, Numpad2: 13 }, size);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.parsed).toEqual({ '89': 12, Numpad2: 13 });
  });
  it('rechaza no-objetos', () => {
    expect(validateKeypadLayout(null, size).ok).toBe(false);
    expect(validateKeypadLayout('x', size).ok).toBe(false);
    expect(validateKeypadLayout([], size).ok).toBe(false);
  });
  it('rechaza claves desconocidas', () => {
    const r = validateKeypadLayout({ NoExiste: 3 }, size);
    expect(r.ok).toBe(false);
    expect(r.errors[0].problem).toMatch(/usage|código/);
  });
  it('rechaza posiciones fuera de rango', () => {
    const r = validateKeypadLayout({ '89': 20, '90': -1 }, size);
    expect(r.ok).toBe(false);
    expect(r.errors).toHaveLength(2);
  });
  it('rechaza posiciones duplicadas', () => {
    const r = validateKeypadLayout({ '89': 3, Numpad2: 3 }, size);
    expect(r.ok).toBe(false);
    expect(r.errors[0].problem).toMatch(/duplicada/);
  });
  it('acepta hex 0x.. en cualquier caja y usages completos (los normaliza al id corto)', () => {
    // El wizard bindea con `usageKey` en mayúsculas (`0x59`); antes el PUT
    // lo rechazaba y el wizard se cerraba con error sin guardar.
    const size = { cols: 4, rows: 5 };
    expect(validateKeypadLayout({ '0x59': 0 } as any, size)).toEqual({
      ok: true, errors: [], parsed: { '89': 0 },
    });
    expect(validateKeypadLayout({ '0X59': 1 } as any, size).parsed).toEqual({ '89': 1 });
    expect(validateKeypadLayout({ '0x70059': 3 } as any, size).parsed).toEqual({ '89': 3 });
    expect(validateKeypadLayout({ '458841': 3 } as any, size).parsed).toEqual({ '89': 3 });
    expect(validateKeypadLayout({ '89': 3 }, size).parsed).toEqual({ '89': 3 });
    // Misma tecla en dos formatos = clave duplicada.
    const dup = validateKeypadLayout({ '89': 3, '0x59': 4 } as any, size);
    expect(dup.ok).toBe(false);
    expect(dup.errors[0].problem).toMatch(/duplicada/);
    // Fuera de rango o basura sigue rechazado.
    expect(validateKeypadLayout({ '0x00': 3 } as any, size).ok).toBe(false);
    expect(validateKeypadLayout({ '0x0C0066': 3 } as any, size).ok).toBe(false);
  });
});

describe('isKeypadCaptureMode', () => {
  it('acepta los tres modos y nada más', () => {
    expect(isKeypadCaptureMode('exclusive')).toBe(true);
    expect(isKeypadCaptureMode('shared')).toBe(true);
    expect(isKeypadCaptureMode('hotkey')).toBe(true);
    expect(isKeypadCaptureMode('grab')).toBe(false);
    expect(isKeypadCaptureMode(null)).toBe(false);
    expect(isKeypadCaptureMode(undefined)).toBe(false);
  });
});
