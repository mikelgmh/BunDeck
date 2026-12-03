import { describe, expect, it } from 'vitest'
import {
  CAPTURE_MODES,
  DEFAULT_KEYPAD_COLS,
  DEFAULT_KEYPAD_ROWS,
  DETECT_TIMEOUT_MS,
  GENERIC_17_USAGES,
  KEYPAD_MODEL_SIZES,
  LAYOUT_PRESETS,
  LEARN_TIMEOUT_MS,
  applyBinding,
  clampLayout,
  clearPosition,
  createKeypadForKeyboard,
  defaultLayoutMap17,
  describeUsage,
  fetchKeyboards,
  findKeypadIdForKeyboard,
  formatVidPid,
  groupKeyOf,
  groupKeyboards,
  hasHwBinding,
  hasKbIdentity,
  hasPermIssue,
  isFallbackKeyboardName,
  isMouseDevice,
  liveNameForKeypad,
  loadUnassignedToastPref,
  modelForSize,
  nextFreePosition,
  normalizeLayoutMap,
  parseUsage,
  permTone,
  positionForUsage,
  shouldShowUnassignedToast,
  startDetectSession,
  stopDetectSession,
  transportKey,
  usageForPosition,
  usageKey,
  type ReqFn,
} from '../composables/useKeypads'
import { checkPageCompatibility, resolveDeckSize } from '../composables/useDevices'
import es from '../i18n/locales/es.json'
import en from '../i18n/locales/en.json'

describe('useKeypads: usages HID', () => {
  it('usageKey usa forma canónica 0x.. en mayúsculas', () => {
    expect(usageKey(4)).toBe('0x04')
    expect(usageKey(0x53)).toBe('0x53')
    expect(usageKey(255)).toBe('0xFF')
  })

  it('parseUsage acepta número, "0x.." y decimal', () => {
    expect(parseUsage(0x53)).toBe(0x53)
    expect(parseUsage('0x53')).toBe(0x53)
    expect(parseUsage('0X53')).toBe(0x53)
    expect(parseUsage('83')).toBe(83)
    expect(parseUsage('')).toBeNull()
    expect(parseUsage('zz')).toBeNull()
    expect(parseUsage(-1)).toBeNull()
    expect(parseUsage(null)).toBeNull()
  })

  it('parseUsage normaliza el usage completo del helper (0x07<<16|id) al id', () => {
    // El helper real envía 458841 (0x070059), no 89: sin esto el paso 3
    // ignoraba todas las teclas reales (null → return silencioso).
    expect(parseUsage(458841)).toBe(89)
    expect(parseUsage(0x070059)).toBe(89)
    expect(parseUsage('458841')).toBe(89)
    expect(parseUsage('0x70059')).toBe(89)
    expect(parseUsage(458759)).toBe(7)
    // Otra página: no se inventa un id.
    expect(parseUsage(0x0c0066)).toBeNull()
    expect(parseUsage('0x0C0066')).toBeNull()
  })

  it('normalizeLayoutMap cura claves viejas con usages completos', () => {
    expect(normalizeLayoutMap({ '0x70059': 0 })).toEqual({ '0x59': 0 })
    expect(normalizeLayoutMap({ '458841': 5 })).toEqual({ '0x59': 5 })
  })

  it('normalizeLayoutMap canoniza claves y descarta basura', () => {
    expect(normalizeLayoutMap({ '0x53': 0, '83': 1, xx: 2, '0x54': -1 })).toEqual({
      '0x53': 0,
    })
    expect(normalizeLayoutMap(null)).toEqual({})
    expect(normalizeLayoutMap([])).toEqual({})
  })

  it('positionForUsage / usageForPosition son inversos', () => {
    const map = { '0x53': 0, '0x54': 3 }
    expect(positionForUsage(map, 0x53)).toBe(0)
    expect(positionForUsage(map, 0x55)).toBeNull()
    expect(usageForPosition(map, 3)).toBe(0x54)
    expect(usageForPosition(map, 9)).toBeNull()
  })
})

describe('useKeypads: bindings del wizard', () => {
  it('nextFreePosition devuelve la primera celda libre', () => {
    expect(nextFreePosition({}, 20)).toBe(0)
    expect(nextFreePosition({ '0x53': 0, '0x54': 1 }, 3)).toBe(2)
    expect(nextFreePosition({ '0x53': 0, '0x54': 1 }, 2)).toBeNull()
  })

  it('applyBinding mueve un usage ya enlazado (avisa, no duplica)', () => {
    const r = applyBinding({ '0x53': 0 }, 0x53, 5)
    expect(r.map).toEqual({ '0x53': 5 })
    expect(r.movedFrom).toBe(0)
    expect(r.evictedUsage).toBeNull()
  })

  it('applyBinding desaloja al ocupante de la celda (caso tecla ya enlazada)', () => {
    const r = applyBinding({ '0x53': 2 }, 0x54, 2)
    expect(r.map).toEqual({ '0x54': 2 })
    expect(r.movedFrom).toBeNull()
    expect(r.evictedUsage).toBe(0x53)
  })

  it('applyBinding idempotente si ya estaba ahí', () => {
    const r = applyBinding({ '0x53': 2 }, 0x53, 2)
    expect(r.map).toEqual({ '0x53': 2 })
    expect(r.movedFrom).toBeNull()
    expect(r.evictedUsage).toBeNull()
  })

  it('clearPosition libera la celda', () => {
    const r = clearPosition({ '0x53': 0, '0x54': 1 }, 0)
    expect(r.map).toEqual({ '0x54': 1 })
    expect(r.freed).toBe(0x53)
    expect(clearPosition({}, 3).freed).toBeNull()
  })
})

describe('useKeypads: plantilla 17 + descripciones', () => {
  it('la plantilla genérica tiene 17 teclas únicas', () => {
    const m = defaultLayoutMap17()
    expect(Object.keys(m)).toHaveLength(17)
    expect(new Set(Object.values(m)).size).toBe(17)
    expect(GENERIC_17_USAGES).toHaveLength(17)
  })

  it('describeUsage marca conocidos y desconocidos (caso "Uso 0x..")', () => {
    const known = describeUsage(0x53)
    expect(known.known).toBe(true)
    expect(known.code).toBe('0x53')
    const unknown = describeUsage(0xf1)
    expect(unknown.known).toBe(false)
    expect(unknown.name).toBeNull()
    expect(unknown.code).toBe('0xF1')
  })

  it('el timeout del wizard es 30 s', () => {
    expect(LEARN_TIMEOUT_MS).toBe(30_000)
  })

  it('geometría por defecto 4x5 y modos de captura válidos', () => {
    expect(DEFAULT_KEYPAD_COLS).toBe(4)
    expect(DEFAULT_KEYPAD_ROWS).toBe(5)
    expect(CAPTURE_MODES).toEqual(['exclusive', 'shared', 'hotkey'])
  })
})

describe('useKeypads: presentación', () => {
  it('formatVidPid formatea VID:PID', () => {
    expect(formatVidPid(0x05ac, 0x024)).toBe('05AC:0024')
    expect(formatVidPid('05ac', '24')).toBe('05AC:0024')
    expect(formatVidPid(null, null)).toBeNull()
    expect(formatVidPid(0x1234, null)).toBe('1234')
  })

  it('transportKey normaliza transports', () => {
    expect(transportKey('usb')).toBe('usb')
    expect(transportKey('bluetooth')).toBe('bt')
    expect(transportKey('2.4g')).toBe('2.4g')
    expect(transportKey('dongle')).toBe('2.4g')
    expect(transportKey('zzz')).toBe('unknown')
  })

  it('permTone y hasPermIssue detectan permisos pendientes', () => {
    expect(permTone('granted')).toBe('ok')
    expect(permTone('denied')).toBe('err')
    expect(permTone('required')).toBe('err')
    expect(permTone('pending')).toBe('warn')
    expect(hasPermIssue({ udev: 'granted' })).toBe(false)
    expect(hasPermIssue({ udev: 'required' })).toBe(true)
    expect(hasPermIssue(null)).toBe(false)
  })
})

describe('useKeypads: toast de tecla sin asignar (primary)', () => {
  it('se muestra con unassigned + keypad no primario', () => {
    expect(shouldShowUnassignedToast({ unassigned: true, primary: false })).toBe(true)
  })

  it('NO se muestra si primary=true aunque unassigned', () => {
    expect(shouldShowUnassignedToast({ unassigned: true, primary: true })).toBe(false)
  })

  it('sin `primary` mantiene el comportamiento anterior (compat)', () => {
    expect(shouldShowUnassignedToast({ unassigned: true } as any)).toBe(true)
    expect(shouldShowUnassignedToast({ unassigned: true, primary: undefined })).toBe(true)
    expect(shouldShowUnassignedToast({ unassigned: false } as any)).toBe(false)
    expect(shouldShowUnassignedToast({} as any)).toBe(false)
    expect(shouldShowUnassignedToast(null)).toBe(false)
    expect(shouldShowUnassignedToast(undefined)).toBe(false)
  })

  it('apagado POR DEFECTO; respeta lo ya guardado', () => {
    localStorage.clear()
    expect(loadUnassignedToastPref()).toBe(false)
    localStorage.setItem('bundeck:keypad-unassigned-toast', '1')
    expect(loadUnassignedToastPref()).toBe(true)
    localStorage.setItem('bundeck:keypad-unassigned-toast', '0')
    expect(loadUnassignedToastPref()).toBe(false)
    localStorage.clear()
  })
})

describe('useKeypads: agrupado de interfaces HID por aparato', () => {
  const iface = (over: any = {}) => ({
    id: 'a',
    vid: '1532',
    pid: '024e',
    serial: 'S1',
    name: 'Razer Numpad',
    path: '/dev/hidraw0',
    transport: 'usb',
    usages: [],
    ...over,
  })

  it('el representante es la MI más baja aunque llegue desordenada', () => {
    const groups = groupKeyboards([
      iface({ id: 'mi1', path: 'p1', mi: 1, hasMouseSibling: true }),
      iface({ id: 'mi0', path: 'p0', mi: 0, hasMouseSibling: false }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].rep.id).toBe('mi0')
  })

  it('MI_00/MI_01 del mismo aparato forman UN grupo', () => {
    const groups = groupKeyboards([
      iface({ id: 'mi0', path: 'p0' }),
      iface({ id: 'mi1', path: 'p1' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(2)
    expect(groups[0].rep.id).toBe('mi0')
    expect(groups[0].members.map((m) => m.id)).toEqual(['mi0', 'mi1'])
  })

  it('distinta serie o distinto nombre no se agrupan', () => {
    expect(groupKeyboards([iface({ id: 'a' }), iface({ id: 'b', serial: 'S2' })])).toHaveLength(2)
    expect(groupKeyboards([iface({ id: 'a' }), iface({ id: 'b', name: 'Otro' })])).toHaveLength(2)
  })

  it('gemelos idénticos sin serie se fusionan (limitación conocida)', () => {
    const groups = groupKeyboards([
      iface({ id: 't1', serial: null }),
      iface({ id: 't2', serial: null }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].count).toBe(2)
  })

  it('groupKeyOf es estable ante mayúsculas y transporte alias', () => {
    expect(groupKeyOf(iface())).toBe(groupKeyOf(iface({ transport: 'USB', name: ' razer numpad ' })))
  })
})

describe('useDevices: keypad como deck clásico de tamaño exacto', () => {
  const keypad: any = { id: 'k1', name: 'Numpad', kind: 'keypad', model: null, cols: 4, rows: 5, hw_path: null }

  it('resolveDeckSize resuelve keypad por cols/rows', () => {
    expect(resolveDeckSize(keypad)).toEqual({ cols: 4, rows: 5 })
    expect(resolveDeckSize({ ...keypad, cols: null, rows: null })).toEqual({ cols: 4, rows: 5 })
  })

  it('checkPageCompatibility exige clásico exacto también en keypad', () => {
    const page = (cols: number | null, rows: number | null, free = false): any => ({
      id: 'p',
      name: 'P',
      is_folder: 0,
      parent_id: null,
      grid_cols: cols,
      grid_rows: rows,
      data: free ? { layoutMode: 'gridstack' } : {},
    })
    expect(checkPageCompatibility(page(4, 5), keypad, {}).ok).toBe(true)
    expect(checkPageCompatibility(page(5, 3), keypad, {}).ok).toBe(false)
    expect(checkPageCompatibility(page(4, 5, true), keypad, {}).ok).toBe(false)
  })
})

describe('useKeypads: detección y geometría del wizard', () => {
  it('DETECT_TIMEOUT_MS es 60 s', () => {
    expect(DETECT_TIMEOUT_MS).toBe(60_000)
  })

  it('clampLayout sanea a 1–12 cols y 1–8 filas', () => {
    expect(clampLayout(4, 5)).toEqual({ cols: 4, rows: 5 })
    expect(clampLayout(99, 99)).toEqual({ cols: 12, rows: 8 })
    expect(clampLayout(0, -3)).toEqual({ cols: 1, rows: 1 })
    expect(clampLayout(NaN, undefined)).toEqual({ cols: 4, rows: 5 })
    expect(clampLayout('6', '3')).toEqual({ cols: 6, rows: 3 })
  })

  it('modelForSize resuelve modelos conocidos o null (tamaño libre)', () => {
    expect(modelForSize(4, 5)).toBe('generic-17')
    expect(modelForSize(3, 4)).toBe('macropad-12')
    expect(modelForSize(4, 3)).toBe('fpad-12')
    expect(modelForSize(4, 4)).toBeNull()
    expect(modelForSize(6, 3)).toBeNull()
    expect(KEYPAD_MODEL_SIZES['generic-17']).toEqual({ cols: 4, rows: 5 })
  })

  it('LAYOUT_PRESETS sigue el mockup (4×5, 4×4, 3×3, 6×3)', () => {
    expect(LAYOUT_PRESETS).toEqual([
      { cols: 4, rows: 5 },
      { cols: 4, rows: 4 },
      { cols: 3, rows: 3 },
      { cols: 6, rows: 3 },
    ])
  })

  it('startDetectSession devuelve sessionId o null (best-effort)', async () => {
    const ok: ReqFn = async () => ({ ok: true, sessionId: 's1' })
    await expect(startDetectSession(ok)).resolves.toBe('s1')
    const fail: ReqFn = async () => {
      throw new Error('down')
    }
    await expect(startDetectSession(fail)).resolves.toBeNull()
  })

  it('stopDetectSession es best-effort (nunca lanza)', async () => {
    const fail: ReqFn = async () => {
      throw new Error('down')
    }
    await expect(stopDetectSession(fail)).resolves.toBeUndefined()
  })

  it('createKeypadForKeyboard aplica nombre+geometría del paso 2 (modelo válido)', async () => {
    const seen: any[] = []
    const req: ReqFn = async (_path, init) => {
      seen.push(JSON.parse(String((init as any)?.body ?? '{}')))
      return { id: 'kp-1' }
    }
    const kb: any = { id: 'kb1', vid: 4660, pid: 22136, serial: 'S', name: 'Numpad', path: null, transport: 'usb', usages: [] }
    await createKeypadForKeyboard(req, kb, { name: 'Mi pad', cols: 6, rows: 3 })
    expect(seen[0]).toMatchObject({ name: 'Mi pad', kind: 'keypad', cols: 6, rows: 3, layout_model: null })
    await createKeypadForKeyboard(req, kb, { name: 'Std', cols: 4, rows: 5 })
    expect(seen[1]).toMatchObject({ cols: 4, rows: 5, layout_model: 'generic-17' })
  })

  it('findKeypadIdForKeyboard evita el adopt duplicado (serie > vid+pid > path)', () => {
    const kb: any = { id: 'kb1', vid: 5426, pid: 590, serial: null, name: 'Razer BlackWidow', path: null, transport: 'usb', usages: [] }
    const rows: any[] = [
      { id: 'kp-a', kind: 'keypad', hw_vid: 5426, hw_pid: 590, hw_serial: null, hw_path: null },
      { id: 'kp-b', kind: 'keypad', hw_vid: 5426, hw_pid: 590, hw_serial: null, hw_path: null },
      { id: 'orphan', kind: 'keypad', hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null },
    ]
    // Devuelve la primera vinculada (el wizard hace PUT sobre ella).
    expect(findKeypadIdForKeyboard(rows, kb)).toBe('kp-a')
    expect(findKeypadIdForKeyboard([], kb)).toBeNull()
    // Serie exacta manda; con serie no cae al loose de otra fila.
    const withSerial: any = { ...kb, serial: 'S1' }
    expect(findKeypadIdForKeyboard(rows, withSerial)).toBeNull()
    expect(findKeypadIdForKeyboard(
      [{ id: 'kp-s', kind: 'keypad', hw_vid: 5426, hw_pid: 590, hw_serial: 'S1', hw_path: null }],
      withSerial,
    )).toBe('kp-s')
    // Huérfana sin enlace jamás matchea (evita re-link fantasma).
    expect(findKeypadIdForKeyboard(
      [{ id: 'orphan', kind: 'keypad', hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null }],
      kb,
    )).toBeNull()
  })
})

describe('useKeypads: icono ratón/teclado (isMouseDevice)', () => {
  it('G203: MI_01 + sibling + producto con ratón → ratón', () => {
    expect(isMouseDevice({
      name: 'G203 LIGHTSYNC Gaming Mouse',
      parentName: null,
      mi: 1,
      hasMouseSibling: true,
    })).toBe(true)
  })

  it('G203 por sibling aunque el nombre ya resolviera al padre', () => {
    expect(isMouseDevice({
      name: 'Logitech G203 LIGHTSYNC',
      parentName: null,
      mi: 1,
      hasMouseSibling: true,
    })).toBe(true)
  })

  it('Razer BlackWidow en MI_00 sin sibling → teclado', () => {
    expect(isMouseDevice({
      name: 'Razer BlackWidow',
      parentName: 'Razer BlackWidow',
      mi: 0,
      hasMouseSibling: false,
    })).toBe(false)
  })

  it('solo texto de ratón (maus/souris/ratón) sin sibling → ratón', () => {
    expect(isMouseDevice({ name: 'USB Maus' })).toBe(true)
    expect(isMouseDevice({ parentName: 'Souris Logitech' })).toBe(true)
    expect(isMouseDevice({ name: 'Ratón gaming' })).toBe(true)
  })

  it('fallback sin parentName ni MI: teclado (no inventa ratón)', () => {
    expect(isMouseDevice({
      name: 'Teclado HID (046d:c092)',
      parentName: null,
      mi: null,
      hasMouseSibling: false,
    })).toBe(false)
    expect(isMouseDevice({
      name: 'Teclado HID (046d:c092)',
      parentName: null,
      mi: null,
      hasMouseSibling: true,
    })).toBe(false)
  })

  it('sin excepciones: sibling + MI>0 manda aunque el nombre parezca teclado', () => {
    expect(isMouseDevice({
      name: 'Razer BlackWidow',
      parentName: 'Razer BlackWidow',
      mi: 1,
      hasMouseSibling: true,
    })).toBe(true)
  })

  it('tolerante a nulos y formas raras', () => {
    expect(isMouseDevice(null)).toBe(false)
    expect(isMouseDevice(undefined)).toBe(false)
    expect(isMouseDevice({})).toBe(false)
    expect(isMouseDevice({ name: null, mi: 'x', hasMouseSibling: 'sí' } as any)).toBe(false)
  })
})

describe('useKeypads: fetchKeyboards conserva parentName/mi/sibling', () => {
  it('los campos del icono sobreviven al fetch (daemon nuevo)', async () => {
    const req: ReqFn = async () => ({
      keyboards: [{
        id: 'g203', vid: 0x046d, pid: 0xc092, serial: null,
        name: 'G203 LIGHTSYNC Gaming Mouse', path: 'p', transport: 'usb',
        usages: [],
        parentName: 'G203 LIGHTSYNC Gaming Mouse', mi: 1, hasMouseSibling: true,
      }],
      helper: { alive: true, version: '0.1.0', caps: [] },
      permissions: {},
    })
    const r = await fetchKeyboards(req)
    expect(r.keyboards[0]).toMatchObject({
      parentName: 'G203 LIGHTSYNC Gaming Mouse', mi: 1, hasMouseSibling: true,
    })
  })

  it('daemon viejo sin campos → null/false (icono teclado por defecto)', async () => {
    const req: ReqFn = async () => ({
      keyboards: [{ id: 'k', name: 'Teclado HID (046d:c092)' }],
    })
    const r = await fetchKeyboards(req)
    expect(r.keyboards[0]).toMatchObject({ parentName: null, mi: null, hasMouseSibling: false })
    expect(isMouseDevice(r.keyboards[0])).toBe(false)
  })

  it('transportKey cubre pt24g del helper', () => {
    expect(transportKey('pt24g')).toBe('2.4g')
  })
})

describe('useKeypads: nombre vivo para filas vinculadas con fallback', () => {
  const kb = (over: any = {}) => ({
    id: 'kb1', vid: 0x1532, pid: 0x024e, serial: null,
    name: 'Razer BlackWidow', path: 'p', transport: 'usb',
    usages: [],
    parentName: 'Dispositivo de entrada USB', mi: 0, hasMouseSibling: true,
    ...over,
  })

  it('isFallbackKeyboardName solo marca el formato exacto del helper', () => {
    expect(isFallbackKeyboardName('Teclado HID (1532:024e)')).toBe(true)
    expect(isFallbackKeyboardName('teclado hid (046D:C092)')).toBe(true)
    expect(isFallbackKeyboardName('Razer BlackWidow')).toBe(false)
    expect(isFallbackKeyboardName('Numpad externo')).toBe(false)
    expect(isFallbackKeyboardName('Teclado macro')).toBe(false)
    expect(isFallbackKeyboardName('')).toBe(false)
    expect(isFallbackKeyboardName(null)).toBe(false)
  })

  it('fallback congelado + vivo específico → vivo (caso Razer)', () => {
    expect(liveNameForKeypad(
      { name: 'Teclado HID (1532:024e)', hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null },
      [kb()],
    )).toBe('Razer BlackWidow')
  })

  it('nombre propio o de usuario nunca se toca', () => {
    expect(liveNameForKeypad(
      { name: 'Mi pad', hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null },
      [kb()],
    )).toBe('Mi pad')
    expect(liveNameForKeypad(
      { name: 'Numpad externo', hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null },
      [kb()],
    )).toBe('Numpad externo')
  })

  it('sin match en vivo o vivo genérico → se queda el guardado', () => {
    expect(liveNameForKeypad(
      { name: 'Teclado HID (1532:024e)', hw_vid: 0x1532, hw_pid: 0x024e, hw_serial: null },
      [kb({ name: 'Teclado HID (1532:024e)' })],
    )).toBe('Teclado HID (1532:024e)')
    expect(liveNameForKeypad(
      { name: 'Teclado HID (1532:024e)', hw_vid: 1, hw_pid: 2, hw_serial: null },
      [kb()],
    )).toBe('Teclado HID (1532:024e)')
  })
})

describe('useKeypads: enlace HW (unlink sin duplicar)', () => {
  it('huérfana tras unlink (todo nulo) → sin enlace', () => {
    expect(hasHwBinding({ hw_vid: null, hw_pid: null, hw_serial: null, hw_path: null })).toBe(false)
    expect(hasHwBinding({})).toBe(false)
    expect(hasHwBinding(null)).toBe(false)
    expect(hasHwBinding(undefined)).toBe(false)
  })

  it('cualquier resto de enlace cuenta (vid, pid, serie o path)', () => {
    expect(hasHwBinding({ hw_vid: 0x1532, hw_pid: null, hw_serial: null, hw_path: null })).toBe(true)
    expect(hasHwBinding({ hw_vid: null, hw_pid: 0x024e, hw_serial: null, hw_path: null })).toBe(true)
    expect(hasHwBinding({ hw_vid: null, hw_pid: null, hw_serial: 'S1', hw_path: null })).toBe(true)
    expect(hasHwBinding({ hw_vid: null, hw_pid: null, hw_serial: null, hw_path: 'hid#mi_00' })).toBe(true)
  })

  it('cadenas vacías no enlazan', () => {
    expect(hasHwBinding({ hw_vid: '', hw_pid: '  ', hw_serial: '', hw_path: '' } as any)).toBe(false)
  })
})

describe('useKeypads: identidad HW del wizard (sin filas huérfanas)', () => {
  it('vid+pid numéricos o en texto identifican', () => {
    expect(hasKbIdentity({ vid: 5426, pid: 590 })).toBe(true)
    expect(hasKbIdentity({ vid: '5426', pid: '590' })).toBe(true)
  })

  it('path solo también identifica (fallback por base sin #handle:)', () => {
    expect(hasKbIdentity({ vid: null, pid: null, path: 'hid#mi_00' })).toBe(true)
  })

  it('sin nada, ceros o vacíos → sin identidad (no avanzar)', () => {
    expect(hasKbIdentity(null)).toBe(false)
    expect(hasKbIdentity({})).toBe(false)
    expect(hasKbIdentity({ vid: null, pid: null, path: null })).toBe(false)
    expect(hasKbIdentity({ vid: 0, pid: 0 })).toBe(false)
    expect(hasKbIdentity({ vid: 5426, pid: null })).toBe(false)
  })
})

describe('i18n keypad (es+en)', () => {
  const get = (obj: any, path: string): unknown =>
    path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj)

  const keys = [
    'keypad.title',
    'keypad.intro',
    'keypad.step1Title',
    'keypad.step1Text',
    'keypad.step2Title',
    'keypad.step2Text',
    'keypad.step3Title',
    'keypad.step3Text',
    'keypad.techDetails',
    'keypad.techText',
    'keypad.detected',
    'keypad.refresh',
    'keypad.noneFound',
    'keypad.daemonMissing',
    'keypad.helperOff',
    'keypad.trUsb',
    'keypad.trBt',
    'keypad.tr24',
    'keypad.trUnknown',
    'keypad.tapToAdopt',
    'keypad.devicesN',
    'keypad.noDevices',
    'keypad.linkedAs',
    'keypad.mine',
    'keypad.created',
    'keypad.captureMode',
    'keypad.captureHint',
    'keypad.capExclusive',
    'keypad.capShared',
    'keypad.capHotkey',
    'keypad.capExclusiveInfo',
    'keypad.capSharedInfo',
    'keypad.capHotkeyInfo',
    'keypad.swallow',
    'keypad.swallowHint',
    'keypad.openWizard',
    'keypad.unlink',
    'keypad.unlinked',
    'keypad.delete',
    'keypad.deleted',
    'keypad.permOk',
    'keypad.permFix',
    'keypad.permPending',
    'keypad.permHint',
    'keypad.permHelp',
    'keypad.unassignedToast',
    'keypad.unassignedToastHint',
    'keypad.unassignedFound',
    'keypad.noKeypadYet',
    'keypad.wizardTitle',
    'keypad.wizardSub',
    'keypad.autoMode',
    'keypad.autoHint',
    'keypad.manualHint',
    'keypad.lastSeen',
    'keypad.unknownUsage',
    'keypad.cellEmpty',
    'keypad.cellLabel',
    'keypad.cellLabelMapped',
    'keypad.cellWaiting',
    'keypad.pickCellFirst',
    'keypad.preselected',
    'keypad.reassigned',
    'keypad.cellReplaced',
    'keypad.mapFull',
    'keypad.mapSaved',
    'keypad.fillTemplate',
    'keypad.templateFilled',
    'keypad.clearMap',
    'keypad.pressHint',
    'keypad.liveHint',
    'keypad.liveKey',
    'keypad.timeLeft',
    'keypad.saving',
    'keypad.cancel',
    'keypad.save',
    'keypad.addKeypad',
    'keypad.pressHintBanner',
    'keypad.ifacesN',
    'keypad.connectedLive',
    'keypad.detectedN',
    'keypad.mappedCount',
    'keypad.reconfigure',
    'keypad.editRelearn',
    'keypad.stepDetect',
    'keypad.stepLayout',
    'keypad.stepRecord',
    'keypad.stepLayoutRecord',
    'keypad.modeRecord',
    'keypad.modeEdit',
    'keypad.editHint',
    'keypad.editSwitchHint',
    'keypad.addKey',
    'keypad.removeKey',
    'keypad.atLeastOne',
    'keypad.gridResizeHintShort',
    'keypad.detectTitle',
    'keypad.detectText',
    'keypad.listening',
    'keypad.listeningHint',
    'keypad.detectedAs',
    'keypad.receivedKey',
    'keypad.manualPick',
    'keypad.noKeyboardsManual',
    'keypad.lockedOn',
    'keypad.change',
    'keypad.friendlyName',
    'keypad.namePh',
    'keypad.layoutLabel',
    'keypad.presetCells',
    'keypad.presetStandard',
    'keypad.colsLabel',
    'keypad.rowsLabel',
    'keypad.wizardNext',
    'keypad.wizardBack',
    'keypad.skipCell',
    'keypad.allMapped',
    'keypad.waitingCell',
    'keypad.saveKeypad',
    'keypad.newKeypadDefault',
    'keypad.detectError',
    'keypad.unknownDevice',
    'keypad.noBinding',
    'keypad.adoptError',
    'keypad.learnError',
    'keypad.pressToLink',
    'bd.deviceSettings',
    'bd.deviceSettingsSub',
    'bd.deviceOpenSettings',
    'bd.deviceConnected',
    'bd.deviceDisconnected',
    'bd.deviceLinked',
    'bd.deviceNotLinked',
    'bd.deviceDeckSize',
  ]

  it.each(keys)('existe %s en es y en', (k) => {
    expect(get(es, k), `es.${k}`).toBeTruthy()
    expect(get(en, k), `en.${k}`).toBeTruthy()
  })

  it('el copy principal evita jerga (sin VID/PID)', () => {
    for (const k of ['keypad.step1Text', 'keypad.step2Text', 'keypad.step3Text']) {
      expect(String(get(es, k))).not.toMatch(/VID/i)
      expect(String(get(en, k))).not.toMatch(/VID/i)
    }
  })

  it('no queda ningún «Usar como BunDeck» en la UI (la única vía es el wizard)', () => {    const hay = (obj: any, re: RegExp): string[] => {
      const out: string[] = []
      const walk = (o: any, path: string) => {
        if (typeof o === 'string') {
          if (re.test(o)) out.push(path)
        } else if (o && typeof o === 'object') {
          for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k)
        }
      }
      walk(obj, '')
      return out
    }
    expect(hay(es, /usar como bundeck/i)).toEqual([])
    expect(hay(en, /use as bundeck/i)).toEqual([])
  })
})
