//! Backend Windows: Raw Input (atribución) + hook `WH_KEYBOARD_LL` (tragar).
//!
//! - **Atribución**: Raw Input con `RIDEV_INPUTSINK` (funciona en segundo
//!   plano). Cada `WM_INPUT` de teclado trae `hDevice` → id de dispositivo.
//! - **Bloqueo**: el hook global `WH_KEYBOARD_LL` traga la tecla. Como el hook
//!   no dice de qué dispositivo vino, se correlaciona con el flujo Raw
//!   (vk, ±50 ms, down/up, flag extendido) en [`crate::input::correlate`].
//!   Ante ambigüedad se deja pasar y se registra en stderr: **jamás se traga
//!   a ciegas**.
//! - **Tragado selectivo**: el hook decide el HID por scancode set-1
//!   (`scanCode` + extendido, fallback a VK) vía `keys::hook_hid` y solo
//!   traga si `swallow && hid ∈ allowlist` del dispositivo. Sin `usages` en
//!   el comando = legacy (traga toda tecla mapeada). Con `usages` (incluso
//!   vacío) = solo lo listado (vacío = nada). Los eventos `key` se emiten
//!   SIEMPRE aunque pasen (el daemon los necesita para monitor/learn).
//! - `swallow=false` emite eventos atribuidos sin instalar el hook.
//! - Además deja preparado el modo F13-F24 vía `RegisterHotKey` sin hook
//!   (`CaptureMode::Hotkey`, sin cablear al protocolo todavía).
//!
//! Sin permiso/fallo del hook: se emite `perm area:"hook"` y el helper sigue
//! vivo solo atribuyendo (fail-open: jamás deja teclas muertas).
//!
//! PROHIBIDO y no usado: drivers kernel, Interception, admin/instaladores con
//! firma especial. Todo es Win32 de usuario.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

use super::correlate::{HookKey, PendingQueue, RawKey, RawRing, Verdict};
use super::keys::{hook_hid, usage_full};
use super::naming::parse_mi;
use super::{Backend, DeviceInfo, KeyEvent, PermInfo, Transport, normalize_usages, now_ms, selective_swallow, stable_id};

// ---------------------------------------------------------------------------
// FFI Win32 mínima (a mano para no depender de features del crate `windows`)
// ---------------------------------------------------------------------------

type HWND = isize;
type HHOOK = isize;
type HINSTANCE = isize;
type BOOL = i32;

const RIDEV_INPUTSINK: u32 = 0x00000100;
const RIDEV_DEVNOTIFY: u32 = 0x00002000;
const RID_INPUT: u32 = 0x10000003;
const RIDI_DEVICENAME: u32 = 0x20000007;
const RIM_TYPEMOUSE: u32 = 0;
const RIM_TYPEKEYBOARD: u32 = 1;
const WM_INPUT: u32 = 0x00FF;
const WM_INPUT_DEVICE_CHANGE: u32 = 0x00FE;
const WM_HOTKEY: u32 = 0x0312;
const WH_KEYBOARD_LL: i32 = 13;
const HC_ACTION: i32 = 0;
const LLKHF_EXTENDED: u32 = 0x01;
const LLKHF_UP: u32 = 0x80;
const RI_KEY_BREAK: u16 = 0x01;
const RI_KEY_E0: u16 = 0x02;
const RI_KEY_E1: u16 = 0x04;
const HID_USAGE_PAGE_GENERIC: u16 = 1;
const HID_USAGE_GENERIC_KEYBOARD: u16 = 6;
const HWND_MESSAGE: HWND = -3;
const PM_REMOVE: u32 = 1;

#[repr(C)]
struct RawInputDevice {
    usage_page: u16,
    usage: u16,
    flags: u32,
    target: HWND,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RawInputDeviceList {
    handle: isize,
    dtype: u32,
}

#[repr(C)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
struct Msg {
    hwnd: HWND,
    message: u32,
    wparam: usize,
    lparam: isize,
    time: u32,
    pt: Point,
    lprivate: u32,
}

#[repr(C)]
struct WndClassW {
    style: u32,
    wnd_proc: usize,
    cls_extra: i32,
    wnd_extra: i32,
    instance: HINSTANCE,
    icon: isize,
    cursor: isize,
    background: isize,
    menu_name: *const u16,
    class_name: *const u16,
}

#[repr(C)]
struct KbdLlHook {
    vk_code: u32,
    scan_code: u32,
    flags: u32,
    time: u32,
    extra: usize,
}

unsafe extern "system" {
    fn GetModuleHandleW(name: *const u16) -> HINSTANCE;
    fn GetTickCount64() -> u64;
}

#[link(name = "user32")]
unsafe extern "system" {
    fn RegisterClassW(cls: *const WndClassW) -> u16;
    fn CreateWindowExW(
        ex_style: u32,
        class: *const u16,
        name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: HWND,
        menu: isize,
        instance: HINSTANCE,
        param: *const std::ffi::c_void,
    ) -> HWND;
    fn DefWindowProcW(hwnd: HWND, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn GetMessageW(msg: *mut Msg, hwnd: HWND, min: u32, max: u32) -> i32;
    fn DispatchMessageW(msg: *const Msg) -> isize;
    fn DestroyWindow(hwnd: HWND) -> BOOL;
    fn RegisterRawInputDevices(devs: *const RawInputDevice, n: u32, size: u32) -> BOOL;
    fn GetRawInputData(
        hraw: isize,
        cmd: u32,
        data: *mut std::ffi::c_void,
        size: *mut u32,
        header_size: u32,
    ) -> u32;
    fn GetRawInputDeviceList(list: *mut RawInputDeviceList, n: *mut u32, size: u32) -> u32;
    fn GetRawInputDeviceInfoW(
        handle: isize,
        cmd: u32,
        data: *mut std::ffi::c_void,
        size: *mut u32,
    ) -> u32;
    fn SetWindowsHookExW(id: i32, proc: usize, hmod: HINSTANCE, thread: u32) -> HHOOK;
    fn UnhookWindowsHookEx(hhk: HHOOK) -> BOOL;
    fn CallNextHookEx(hhk: HHOOK, code: i32, wparam: usize, lparam: isize) -> isize;
    fn PeekMessageW(msg: *mut Msg, hwnd: HWND, min: u32, max: u32, remove: u32) -> BOOL;
    fn TranslateMessage(msg: *const Msg) -> BOOL;
    fn RegisterHotKey(hwnd: HWND, id: i32, modifiers: u32, vk: u32) -> BOOL;
    fn UnregisterHotKey(hwnd: HWND, id: i32) -> BOOL;
}

// ---------------------------------------------------------------------------
// FFI cfgmgr32 mínima (nombres friendly reales del árbol PnP, sin dependencias)
// ---------------------------------------------------------------------------

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

/// DEVPKEY_Device_FriendlyName {A45C254E-DF1C-4EFD-8020-67D146A850E0}, 14.
const DEVPKEY_FRIENDLY_NAME: DevPropKey = DevPropKey {
    fmtid: Guid {
        data1: 0xA45C254E,
        data2: 0xDF1C,
        data3: 0x4EFD,
        data4: [0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0],
    },
    pid: 14,
};

/// DEVPKEY_Device_DeviceDesc {A45C254E-DF1C-4EFD-8020-67D146A850E0}, 2:
/// descripción del driver ("Razer BlackWidow"). Muchos nodos USB/MI no
/// tienen FriendlyName pero sí DeviceDesc con el producto real.
const DEVPKEY_DEVICE_DESC: DevPropKey = DevPropKey {
    fmtid: Guid {
        data1: 0xA45C254E,
        data2: 0xDF1C,
        data3: 0x4EFD,
        data4: [0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0],
    },
    pid: 2,
};

const DEVPROP_TYPE_STRING: u32 = 0x00000012;

#[repr(C)]
struct DevPropKey {
    fmtid: Guid,
    pid: u32,
}

type DevInst = u32;
type ConfigRet = u32;

// ---------------------------------------------------------------------------
// Enumeración USB por SetupDi: solo se usa para el compuesto
// (`USB\VID_vvvv&PID_pppp\…`, sin `&MI_`), cuando la cadena de padres no
// llega a un nombre específico. Los nodos `MI_xx` no exponen interfaz de
// clase USB (solo el compuesto), así que los hermanos MI se buscan por
// árbol (`usb_sibling_name`), no aquí.
// ---------------------------------------------------------------------------

const DIGCF_PRESENT: u32 = 0x00000002;
const DIGCF_DEVICEINTERFACE: u32 = 0x00000010;

#[repr(C)]
struct SpDeviceInterfaceData {
    size: u32,
    class_guid: Guid,
    flags: u32,
    reserved: usize,
}

type HDevInfo = isize;

/// GUID_DEVINTERFACE_USB_DEVICE {A5DCBF10-6530-11D2-901F-00C04FB951ED}.
const GUID_DEVINTERFACE_USB_DEVICE: Guid = Guid {
    data1: 0xA5DCBF10,
    data2: 0x6530,
    data3: 0x11D2,
    data4: [0x90, 0x1F, 0x00, 0xC0, 0x4F, 0xB9, 0x51, 0xED],
};

#[link(name = "setupapi")]
unsafe extern "system" {
    fn SetupDiGetClassDevsW(
        class_guid: *const Guid,
        enumerator: *const u16,
        hwnd_parent: HWND,
        flags: u32,
    ) -> HDevInfo;
    fn SetupDiEnumDeviceInterfaces(
        dev_info_set: HDevInfo,
        dev_info_data: *const std::ffi::c_void,
        interface_class_guid: *const Guid,
        member_index: u32,
        dev_interface_data: *mut SpDeviceInterfaceData,
    ) -> BOOL;
    fn SetupDiGetDeviceInterfaceDetailW(
        dev_info_set: HDevInfo,
        dev_interface_data: *const SpDeviceInterfaceData,
        dev_interface_detail: *mut u8,
        detail_size: u32,
        required_size: *mut u32,
        dev_info_data: *mut std::ffi::c_void,
    ) -> BOOL;
    fn SetupDiDestroyDeviceInfoList(dev_info_set: HDevInfo) -> BOOL;
}

#[link(name = "cfgmgr32")]
unsafe extern "system" {
    fn CM_Locate_DevNodeW(pdn_dev_inst: *mut DevInst, device_id: *const u16, flags: u32) -> ConfigRet;
    fn CM_Get_DevNode_PropertyW(
        dn_dev_inst: DevInst,
        prop_key: *const DevPropKey,
        prop_type: *mut u32,
        buffer: *mut u8,
        buffer_size: *mut u32,
        flags: u32,
    ) -> ConfigRet;
    fn CM_Get_Parent(pdn_parent: *mut DevInst, dn_child: DevInst, flags: u32) -> ConfigRet;
    fn CM_Get_Child(pdn_child: *mut DevInst, dn_parent: DevInst, flags: u32) -> ConfigRet;
    fn CM_Get_Sibling(pdn_sibling: *mut DevInst, dn_current: DevInst, flags: u32) -> ConfigRet;
    fn CM_Get_Device_IDW(dn: DevInst, buf: *mut u16, len: u32, flags: u32) -> ConfigRet;
}

// ---------------------------------------------------------------------------
// Producto HID real (hid.dll): el string iProduct del dispositivo
// ("Razer BlackWidow", "G203 LIGHTSYNC Gaming Mouse"). Los friendly de
// SetupDi suelen ser genéricos ("Dispositivo de entrada USB") y el padre
// compuesto a menudo también; el producto HID es la fuente más fiel.
// Todo best-effort: `None` ante cualquier fallo (se usa el fallback).
// ---------------------------------------------------------------------------

type HANDLE = isize;
const INVALID_HANDLE_VALUE: HANDLE = -1;
const GENERIC_READ: u32 = 0x8000_0000;
const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const OPEN_EXISTING: u32 = 3;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateFileW(
        name: *const u16,
        access: u32,
        share: u32,
        security: *const std::ffi::c_void,
        creation: u32,
        flags: u32,
        template: HANDLE,
    ) -> HANDLE;
    fn CloseHandle(h: HANDLE) -> BOOL;
}

#[link(name = "hid")]
unsafe extern "system" {
    fn HidD_GetProductString(dev: HANDLE, buf: *mut u16, buf_bytes: u32) -> BOOL;
}

/// String iProduct del HID (`None` si no se puede abrir/leer).
fn hid_product_string(device_path: &str) -> Option<String> {
    unsafe {
        let w = wide(device_path);
        let h = CreateFileW(
            w.as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            0,
        );
        if h == INVALID_HANDLE_VALUE || h == 0 {
            return None;
        }
        let mut buf = vec![0u16; 256];
        let ok = HidD_GetProductString(h, buf.as_mut_ptr(), (buf.len() * 2) as u32);
        CloseHandle(h);
        if ok == 0 {
            return None;
        }
        let s = u16buf_to_string(&buf);
        if s.trim().is_empty() { None } else { Some(s) }
    }
}

fn wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn u16buf_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

/// Resuelve referencias INF (`@oem5.inf,%clave%;Nombre Real` → `Nombre
/// Real`): Windows guarda a veces el DeviceDesc sin localizar y la parte
/// visible va tras el último `;`. Si no hay `;` o queda vacío, original.
fn resolve_inf_string(s: &str) -> String {
    match s.rfind(';') {
        Some(i) => {
            let tail = s[i + 1..].trim();
            if tail.is_empty() {
                s.trim().to_string()
            } else {
                tail.to_string()
            }
        }
        None => s.trim().to_string(),
    }
}
fn devinst_friendly_name(dn: DevInst) -> Option<String> {
    // Nombre a mostrar del devnode: FriendlyName y, si falta, DeviceDesc
    // (muchos nodos USB/MI exponen el producto solo ahí: "Razer BlackWidow").
    // Ambas pueden venir como referencia INF sin localizar
    // (`@oem5.inf,…;Nombre`): se resuelve a la parte visible.
    // `None` ante cualquier fallo o si ambas están vacías.
    unsafe {
        for key in [&DEVPKEY_FRIENDLY_NAME, &DEVPKEY_DEVICE_DESC] {
            let mut buf = vec![0u16; 512];
            let mut proptype: u32 = 0;
            let mut size: u32 = (buf.len() * 2) as u32;
            let cr = CM_Get_DevNode_PropertyW(
                dn,
                key as *const DevPropKey,
                &mut proptype as *mut u32,
                buf.as_mut_ptr() as *mut u8,
                &mut size as *mut u32,
                0,
            );
            if cr != 0 || proptype != DEVPROP_TYPE_STRING {
                continue;
            }
            let s = u16buf_to_string(&buf);
            let resolved = resolve_inf_string(&s);
            if !resolved.is_empty() {
                return Some(resolved);
            }
        }
        None
    }
}

/// Instance ID PnP (`HID\VID_…\…`) a partir de un path Raw Input
/// (`\\?\HID#VID_…#…#{guid}`). Sin comparar rutas: localizamos el devnode
/// directamente por instancia (la comparación SetupDi↔Raw Input fallaba en
/// la práctica y dejaba todos los nombres en fallback genérico).
fn device_instance_id(raw_path: &str) -> Option<String> {
    let p = raw_path
        .strip_prefix(r"\\?\")
        .unwrap_or(raw_path);
    let no_guid = p.split("#{").next().unwrap_or(p);
    let inst = no_guid.split('#').collect::<Vec<_>>().join("\\");
    if inst.trim().is_empty() {
        None
    } else {
        Some(inst)
    }
}

/// Localiza un devnode por instance ID. `None` ante cualquier fallo.
fn locate_devnode(instance: &str) -> Option<DevInst> {
    unsafe {
        let w = wide_null(instance);
        let mut dn: DevInst = 0;
        if CM_Locate_DevNodeW(&mut dn as *mut DevInst, w.as_ptr(), 0) == 0 {
            Some(dn)
        } else {
            None
        }
    }
}

/// Devnode padre (`None` en la raíz o ante cualquier fallo).
fn parent_devnode(dn: DevInst) -> Option<DevInst> {
    unsafe {
        let mut parent: DevInst = 0;
        if CM_Get_Parent(&mut parent as *mut DevInst, dn, 0) == 0 {
            Some(parent)
        } else {
            None
        }
    }
}

/// Devnodes colección HID y sus dos ancestros (padre y abuelo):
/// la colección suele ser genérica ("Dispositivo de teclado HID"), el padre
/// es la interfaz USB (`USB\VID_…&MI_xx`, a menudo genérica) y el abuelo el
/// compuesto (`USB\VID_…`, que sí trae producto: "G203 LIGHTSYNC").
/// Todo best-effort: cada nivel es `None` ante cualquier fallo.
fn ancestor_dns(raw_path: &str) -> (Option<DevInst>, Option<DevInst>, Option<DevInst>) {
    let none = (None, None, None);
    let instance = match device_instance_id(raw_path) {
        Some(i) => i,
        None => return none,
    };
    let dn = match locate_devnode(&instance) {
        Some(d) => d,
        None => return none,
    };
    let p1 = parent_devnode(dn);
    let p2 = p1.and_then(parent_devnode);
    (Some(dn), p1, p2)
}

/// Instance ID del devnode (`USB\VID_…\…`). `None` ante cualquier fallo.
fn devnode_instance(dn: DevInst) -> Option<String> {
    unsafe {
        let mut buf = vec![0u16; 256];
        let cr = CM_Get_Device_IDW(dn, buf.as_mut_ptr(), buf.len() as u32, 0);
        if cr != 0 {
            return None;
        }
        let s = u16buf_to_string(&buf);
        if s.trim().is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

/// Hijos directos del devnode (hasta 64, anti-ciclos). `vec![]` si falla.
fn devnode_children(parent: DevInst) -> Vec<DevInst> {
    unsafe {
        let mut out: Vec<DevInst> = Vec::new();
        let mut child: DevInst = 0;
        if CM_Get_Child(&mut child as *mut DevInst, parent, 0) != 0 || child == 0 {
            return out;
        }
        out.push(child);
        for _ in 0..64 {
            let mut sib: DevInst = 0;
            let last = match out.last() {
                Some(l) => *l,
                None => break,
            };
            if CM_Get_Sibling(&mut sib as *mut DevInst, last, 0) != 0 || sib == 0 {
                break;
            }
            if out.contains(&sib) {
                break;
            }
            out.push(sib);
        }
        out
    }
}

/// Extrae el path de `SP_DEVICE_INTERFACE_DETAIL_DATA_W` sin asumir el
/// offset del header (4 u 8 bytes según el SO/SDK): busca el prefijo
/// `\\?\` en el buffer y corta en el primer NUL. El offset fijo fallaba
/// en la práctica (perdía el primer `\` y ningún path matcheaba).
fn detail_path(detail: &[u8]) -> Option<String> {
    if detail.len() < 8 {
        return None;
    }
    let u16s: &[u16] = unsafe {
        std::slice::from_raw_parts(
            detail.as_ptr().add(4) as *const u16,
            (detail.len() - 4) / 2,
        )
    };
    let is_bs = |c: u16| c == b'\\' as u16;
    let mut start: Option<usize> = None;
    for i in 0..u16s.len().saturating_sub(4) {
        if is_bs(u16s[i]) && is_bs(u16s[i + 1]) && u16s[i + 2] == '?' as u16 && is_bs(u16s[i + 3]) {
            start = Some(i);
            break;
        }
    }
    let s = start?;
    let end = u16s[s..]
        .iter()
        .position(|&c| c == 0)
        .map(|e| s + e)
        .unwrap_or(u16s.len());
    Some(String::from_utf16_lossy(&u16s[s..end]))
}

/// Todos los paths de interfaz de clase USB presentes (`\\?\USB#…`).
fn enum_usb_interface_paths() -> Vec<String> {
    unsafe {
        let mut out = Vec::new();
        let set = SetupDiGetClassDevsW(
            &GUID_DEVINTERFACE_USB_DEVICE as *const Guid,
            std::ptr::null(),
            0,
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        );
        if set == -1 {
            return out;
        }
        let mut index: u32 = 0;
        loop {
            let mut iface = SpDeviceInterfaceData {
                size: std::mem::size_of::<SpDeviceInterfaceData>() as u32,
                class_guid: GUID_DEVINTERFACE_USB_DEVICE,
                flags: 0,
                reserved: 0,
            };
            let ok = SetupDiEnumDeviceInterfaces(
                set,
                std::ptr::null(),
                &GUID_DEVINTERFACE_USB_DEVICE as *const Guid,
                index,
                &mut iface as *mut SpDeviceInterfaceData,
            );
            if ok == 0 {
                break;
            }
            index += 1;
            let mut needed: u32 = 0;
            SetupDiGetDeviceInterfaceDetailW(
                set,
                &iface as *const SpDeviceInterfaceData,
                std::ptr::null_mut(),
                0,
                &mut needed as *mut u32,
                std::ptr::null_mut(),
            );
            if needed == 0 || needed > 4096 {
                continue;
            }
            let mut detail = vec![0u8; needed as usize];
            let cbsize: u32 = if cfg!(target_pointer_width = "64") { 8 } else { 6 };
            (detail.as_mut_ptr() as *mut u32).write_unaligned(cbsize);
            let ok2 = SetupDiGetDeviceInterfaceDetailW(
                set,
                &iface as *const SpDeviceInterfaceData,
                detail.as_mut_ptr(),
                needed,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            if ok2 == 0 {
                continue;
            }
            if let Some(p) = detail_path(&detail) {
                out.push(p);
            }
        }
        SetupDiDestroyDeviceInfoList(set);
        out
    }
}

/// Nombre del compuesto `USB\VID_vvvv&PID_pppp` (nodo sin `&MI_`).
/// Red de seguridad cuando la cadena de padres no llega a un nombre
/// específico (p. ej. topologías donde el padre no se resuelve igual):
/// si el compuesto trae producto ("G203 LIGHTSYNC"), se usa. Best-effort.
fn usb_composite_name(vid: u16, pid: u16) -> Option<String> {
    use super::naming::is_generic_device_name;
    let prefix = format!("\\\\?\\USB#VID_{:04X}&PID_{:04X}#", vid, pid).to_ascii_uppercase();
    for dev_path in enum_usb_interface_paths() {
        // Solo el compuesto: el segmento tras `#VID_…&PID_…#` no es `MI_xx…`.
        let up = dev_path.to_ascii_uppercase();
        if !up.starts_with(&prefix) {
            continue;
        }
        let rest = &up[prefix.len()..];
        let seg = rest.split('#').next().unwrap_or("");
        if seg.contains("&MI_") {
            continue;
        }
        let instance = match device_instance_id(&dev_path) {
            Some(i) => i,
            None => continue,
        };
        let dn = match locate_devnode(&instance) {
            Some(d) => d,
            None => continue,
        };
        if let Some(name) = devinst_friendly_name(dn) {
            if !name.trim().is_empty() && !is_generic_device_name(&name) {
                return Some(name);
            }
        }
    }
    None
}

/// Primer friendly real entre las interfaces hermanas `USB\VID_vvvv&
/// PID_pppp&MI_xx` del mismo compuesto. Cubre el caso del teclado cuya
/// única interfaz con nombre es otra MI (p. ej. "Razer BlackWidow" vive en
/// MI_02 mientras el grab cuelga de MI_00/MI_01): se buscan los hijos del
/// abuelo compuesto en vez de enumerar interfaces USB (los nodos MI_xx no
/// exponen interfaz de clase USB). Mismo VID:PID = mismo producto; gemelos
/// idénticos comparten nombre de todos modos. Best-effort.
fn usb_sibling_name(vid: u16, pid: u16, parent_dn: Option<DevInst>, grandparent_dn: Option<DevInst>) -> Option<String> {
    use super::naming::is_generic_device_name;
    let (p1, p2) = match (parent_dn, grandparent_dn) {
        (Some(a), Some(b)) => (a, b),
        _ => return None,
    };
    // El padre debe ser una interfaz MI del producto y el abuelo su
    // compuesto (sin `&MI_`): así no se mezclan niveles de otros buses.
    let mi_prefix = format!("USB\\VID_{:04X}&PID_{:04X}&MI_", vid, pid);
    let comp_prefix = format!("USB\\VID_{:04X}&PID_{:04X}\\", vid, pid);
    let p1_inst = devnode_instance(p1).unwrap_or_default();
    let p2_inst = devnode_instance(p2).unwrap_or_default();
    if !p1_inst.to_ascii_uppercase().starts_with(&mi_prefix)
        || !p2_inst.to_ascii_uppercase().starts_with(&comp_prefix)
    {
        return None;
    }
    for child in devnode_children(p2) {
        if let Some(name) = devinst_friendly_name(child) {
            if !name.trim().is_empty() && !is_generic_device_name(&name) {
                return Some(name);
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Estado compartido hilos Raw / hook / principal
// ---------------------------------------------------------------------------

/// Modo de captura futuro (preparado, sin cablear al protocolo todavía):
/// registrar F13-F24 con `RegisterHotKey` evita el hook global para numpads
/// que solo usan esas teclas.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[allow(dead_code)]
pub enum CaptureMode {
    /// Raw Input + hook LL (actual).
    #[default]
    Raw,
    /// Solo F13-F24 vía RegisterHotKey, sin hook (futuro).
    Hotkey,
}

struct Shared {
    devices: Vec<DeviceInfo>,
    handle_to_id: HashMap<usize, String>,
    id_vidpid: HashMap<String, (u16, u16)>,
    grabbed: HashMap<String, GrabState>, // id -> swallow + allowlist
    ring: RawRing,
    /// Hooks sin Raw coincidente (hook procesado antes que el WM_INPUT):
    /// se re-evalúan al llegar Raw nuevo y caducan en `PENDING_RETRY_MS`.
    /// Sin esto, un tap rápido (down+up en <10 ms, más rápido que el
    /// `pump_messages` del hilo main cada ~10 ms) se perdía en Pass mudo:
    /// con swallow=true el Raw no emite y el hook era la única vía.
    pending: PendingQueue,
    queue: VecDeque<KeyEvent>,
    hook: Option<HHOOK>,
    hook_permanent_error: Option<String>,
    raw_error: Option<String>,
    #[allow(dead_code)]
    capture_mode: CaptureMode,
}

/// Estado de grab por dispositivo: `swallow` + allowlist selectiva.
/// `allowlist=None` = legacy (tragar todo); `Some(set)` = solo esos HIDs.
#[derive(Debug, Clone, Default)]
struct GrabState {
    swallow: bool,
    allowlist: Option<HashSet<u32>>,
}

impl GrabState {
    fn wants(&self, hid: u32) -> bool {
        selective_swallow(self.swallow, self.allowlist.as_ref(), hid)
    }
}

impl Shared {
    fn new() -> Self {
        Self {
            devices: Vec::new(),
            handle_to_id: HashMap::new(),
            id_vidpid: HashMap::new(),
            grabbed: HashMap::new(),
            ring: RawRing::new(),
            pending: PendingQueue::new(),
            queue: VecDeque::new(),
            hook: None,
            hook_permanent_error: None,
            raw_error: None,
            capture_mode: CaptureMode::default(),
        }
    }

    /// Re-evalúa los hooks pendientes contra el anillo actual (ver
    /// `PendingQueue::resolve`). Método en `Shared` (y no llamada directa a
    /// `pending.resolve(&ring)`) para que los préstamos disjuntos de campos
    /// pasen el borrow checker a través del `MutexGuard`.
    fn resolve_pending(&mut self, now: u64) -> Vec<(HookKey, String)> {
        self.pending.resolve(&self.ring, now)
    }
}

static HOOK_SHARED: OnceLock<Arc<Mutex<Shared>>> = OnceLock::new();

pub struct WindowsBackend {
    shared: Arc<Mutex<Shared>>,
    threads: bool,
}

impl WindowsBackend {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(Mutex::new(Shared::new())),
            threads: false,
        }
    }

    /// Arranca los hilos Raw/hook (perezoso: solo al primer `grab`, nunca en
    /// `list` ni en tests). Infalible: si algo falla queda registrado y el
    /// helper sigue vivo.
    fn ensure_running(&mut self) {
        if self.threads {
            return;
        }
        self.threads = true;
        // Disponible para el hilo raw y para el hook (siempre el mismo Arc;
        // se fija antes del spawn, así que el hilo raw lo ve seguro).
        HOOK_SHARED.get_or_init(|| Arc::clone(&self.shared));
        let shared = Arc::clone(&self.shared);
        std::thread::Builder::new()
            .name("bundeck-input-raw".into())
            .spawn(move || raw_thread(shared))
            .ok();
    }

    /// Instala el hook LL si hay algún grab con `swallow=true`; lo desinstala
    /// cuando ya no queda ninguno. (Con allowlist vacía tampoco se traga
    /// nada, pero el hook sigue instalado para EMITIR: el flujo raw se
    /// suprime con swallow=true y el hook es quien emite.)
    fn sync_hook(&mut self) {
        let want = self
            .shared
            .lock()
            .map(|s| s.grabbed.values().any(|g| g.swallow))
            .unwrap_or(false);
        let mut s = match self.shared.lock() {
            Ok(s) => s,
            Err(_) => return,
        };
        if want && s.hook.is_none() && s.hook_permanent_error.is_none() {
            HOOK_SHARED.get_or_init(|| Arc::clone(&self.shared));
            let hmod = unsafe { GetModuleHandleW(std::ptr::null()) };
            let hook = unsafe {
                SetWindowsHookExW(
                    WH_KEYBOARD_LL,
                    hook_proc as *const () as usize,
                    hmod,
                    0,
                )
            };
            if hook == 0 {
                s.hook_permanent_error = Some(
                    "SetWindowsHookExW falló; el bloqueo queda desactivado (solo atribución)".into(),
                );
                eprintln!("[bundeck-input] hook LL no instalado: sin bloqueo, solo atribución");
            } else {
                eprintln!("[bundeck-input] hook LL instalado");
            }
            s.hook = if hook == 0 { None } else { Some(hook) };
            // El hook LL lo despacha el sistema en el hilo que lo instaló;
            // necesita que ese hilo bombee mensajes: el hilo raw ya tiene su
            // GetMessage en marcha (se arrancó en `ensure_running`).
        } else if !want {
            if let Some(h) = s.hook.take() {
                unsafe {
                    UnhookWindowsHookEx(h);
                }
                eprintln!("[bundeck-input] hook LL desinstalado (sin grabs con bloqueo)");
            }
        }
    }

    fn refresh_devices(&mut self) {
        let (mut devs, err) = enumerate_keyboards();
        devs.sort_by(|a, b| a.id.cmp(&b.id));
        // Sin marca de primario: el helper no auto-marca (siempre `false`).
        let mut handle_to_id = HashMap::new();
        let mut id_vidpid = HashMap::new();
        for d in &devs {
            if let Some(h) = handle_from_path(&d.path) {
                handle_to_id.insert(h, d.id.clone());
            }
            id_vidpid.insert(d.id.clone(), (d.vid, d.pid));
        }
        let mut s = match self.shared.lock() {
            Ok(s) => s,
            Err(_) => return,
        };
        s.raw_error = err;
        s.devices = devs;
        s.handle_to_id = handle_to_id;
        s.id_vidpid = id_vidpid;
    }
}

impl Default for WindowsBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl Backend for WindowsBackend {
    fn list(&mut self) -> Vec<DeviceInfo> {
        self.refresh_devices();
        self.shared.lock().map(|s| s.devices.clone()).unwrap_or_default()
    }

    fn grab(&mut self, dev: &str, swallow: bool, usages: Option<Vec<u32>>) -> bool {
        self.refresh_devices();
        let known = self
            .shared
            .lock()
            .map(|s| s.devices.iter().any(|d| d.id == dev))
            .unwrap_or(false);
        if !known {
            return false;
        }
        self.ensure_running();
        if let Ok(mut s) = self.shared.lock() {
            s.grabbed.insert(
                dev.to_string(),
                GrabState {
                    swallow,
                    allowlist: normalize_usages(usages),
                },
            );
        }
        self.sync_hook();
        true
    }

    fn release(&mut self, dev: &str) {
        if let Ok(mut s) = self.shared.lock() {
            s.grabbed.remove(dev);
        }
        self.sync_hook();
    }

    fn release_all(&mut self) {
        if let Ok(mut s) = self.shared.lock() {
            s.grabbed.clear();
            if let Some(h) = s.hook.take() {
                unsafe {
                    UnhookWindowsHookEx(h);
                }
            }
        }
    }

    fn poll(&mut self) -> Vec<KeyEvent> {
        let mut s = match self.shared.lock() {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        // Seguridad + caducidad: si el Raw tardío llegó por `handle_wm_input`
        // ya resolvió allí; aquí solo caducan los pendientes sin Raw (tap de
        // un teclado sin grab o con vk sin mapear) y se rescata cualquier
        // pendiente que entretanto correlacione.
        let now = now_tick();
        for (hook, pdev) in s.resolve_pending(now) {
            let Some((code, hid)) = hook_hid(hook.scancode, hook.extended, hook.vk) else {
                continue;
            };
            let (vid, pid) = s.id_vidpid.get(&pdev).copied().unwrap_or((0, 0));
            s.queue.push_back(KeyEvent {
                dev: pdev.clone(),
                vid,
                pid,
                usage: usage_full(hid),
                code: code.to_string(),
                down: hook.down,
                ts: now_ms(),
            });
            eprintln!("[bundeck-input] tardía {code} de {pdev} (retry tras Pass sin raw)");
        }
        s.queue.drain(..).collect()
    }

    fn should_swallow(&self, dev: &str, hid: u32) -> bool {
        self.shared
            .lock()
            .map(|s| s.grabbed.get(dev).is_some_and(|g| g.wants(hid)))
            .unwrap_or(false)
    }

    /// El hook LL se ejecuta en este hilo (lo instaló `sync_hook`): hay que
    /// bombear mensajes o la entrada del sistema se cuelga. Lo llama el bucle
    /// principal en cada iteración; `PeekMessageW` no bloquea.
    fn pump_messages(&mut self) {
        unsafe {
            let mut msg = std::mem::zeroed::<Msg>();
            while PeekMessageW(&mut msg, 0, 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    fn perm_probe(&mut self) -> Vec<PermInfo> {
        let s = match self.shared.lock() {
            Ok(s) => s,
            Err(_) => return Vec::new(),
        };
        let mut out = Vec::new();
        if s.hook.is_some() {
            out.push(PermInfo {
                area: "hook".into(),
                status: "granted".into(),
                hint: "hook WH_KEYBOARD_LL activo".into(),
            });
        } else if let Some(e) = &s.hook_permanent_error {
            out.push(PermInfo {
                area: "hook".into(),
                status: "denied".into(),
                hint: e.clone(),
            });
        }
        if let Some(e) = &s.raw_error {
            out.push(PermInfo {
                area: "hook".into(),
                status: "unknown".into(),
                hint: format!("enumeración Raw Input incompleta: {e}"),
            });
        }
        out
    }
}

impl Drop for WindowsBackend {
    fn drop(&mut self) {
        self.release_all();
    }
}

// ---------------------------------------------------------------------------
// Enumeración Raw Input
// ---------------------------------------------------------------------------

/// Extrae `(vid, pid)` de un path `\\?\HID#VID_1234&PID_5678#…`.
pub fn parse_vid_pid(path: &str) -> Option<(u16, u16)> {
    let up = path.to_ascii_uppercase();
    let vid = up.split("VID_").nth(1)?.get(..4)?;
    let pid = up.split("PID_").nth(1)?.get(..4)?;
    Some((u16::from_str_radix(vid, 16).ok()?, u16::from_str_radix(pid, 16).ok()?))
}

pub fn transport_from_path(path: &str) -> Transport {
    let up = path.to_ascii_uppercase();
    if up.contains("BTHENUM") || up.contains("BTHHFENUM") || up.contains("BLUETOOTH") {
        Transport::Bluetooth
    } else if up.contains("HID#") || up.contains("USB#") || up.contains("USBVID_") {
        Transport::Usb
    } else {
        Transport::Unknown
    }
}

/// hDevice numérico embebido en `DeviceInfo.path` (`#handle:<n>`).
fn handle_from_path(path: &str) -> Option<usize> {
    path.rsplit("#handle:").next()?.parse().ok()
}

/// Resuelve `(nombre, parent_name)` para un teclado. Regla general:
/// si el friendly de la colección es genérico, SIEMPRE se sube (padre →
/// abuelo compuesto → hermanos MI → compuesto USB) y se usa el primer
/// nombre específico; producto HID real primero; fallback
/// `Teclado HID (vid:pid)` SOLO como último recurso.
/// Lógica de "qué es genérico" en `naming` (pura y testeada).
fn resolve_names(path: &str, vid: u16, pid: u16) -> (String, Option<String>) {
    use super::naming::{is_generic_device_name, pick_real_name};
    let product = hid_product_string(path);
    let (d0, d1, d2) = ancestor_dns(path);
    let collection = d0.and_then(devinst_friendly_name);
    let parent = d1.and_then(devinst_friendly_name);
    let grandparent = d2.and_then(devinst_friendly_name);
    let mut sibling: Option<String> = None;
    let mut composite: Option<String> = None;
    let needs_climb = [&product, &collection, &parent, &grandparent]
        .iter()
        .all(|n| match n {
            None => true,
            Some(s) => s.trim().is_empty() || is_generic_device_name(s),
        });
    if needs_climb {
        // Hermanos MI del mismo compuesto (p. ej. MI_02 "Razer BlackWidow").
        sibling = usb_sibling_name(vid, pid, d1, d2);
        // Red de seguridad: el compuesto USB en sí, por si la cadena de
        // padres no se resuelve igual en alguna topología.
        if sibling.is_none() {
            composite = usb_composite_name(vid, pid);
        }
    }
    let name = pick_real_name(
        &[
            product.as_deref(),
            collection.as_deref(),
            parent.as_deref(),
            grandparent.as_deref(),
            sibling.as_deref(),
            composite.as_deref(),
        ],
        vid,
        pid,
    );
    (name, parent)
}

/// Paths Raw Input (`handle`, `path`) de un tipo (`RIM_TYPEKEYBOARD`/`MOUSE`).
fn raw_input_paths(dtype: u32) -> Vec<(isize, String)> {
    unsafe {
        let mut count: u32 = 0;
        let r = GetRawInputDeviceList(
            std::ptr::null_mut(),
            &mut count,
            std::mem::size_of::<RawInputDeviceList>() as u32,
        );
        if r == u32::MAX || count == 0 {
            return Vec::new();
        }
        let mut list = vec![
            RawInputDeviceList {
                handle: 0,
                dtype: 0,
            };
            count as usize
        ];
        let mut n = count;
        let r2 = GetRawInputDeviceList(
            list.as_mut_ptr(),
            &mut n,
            std::mem::size_of::<RawInputDeviceList>() as u32,
        );
        if r2 == u32::MAX {
            return Vec::new();
        }
        list.truncate(n as usize);
        let mut out = Vec::new();
        for item in list {
            if item.dtype != dtype {
                continue;
            }
            let mut size: u32 = 0;
            let rc = GetRawInputDeviceInfoW(
                item.handle,
                RIDI_DEVICENAME,
                std::ptr::null_mut(),
                &mut size,
            );
            if rc != 0 || size == 0 || size > 512 {
                continue;
            }
            let mut buf = vec![0u16; size as usize];
            let mut size2 = size;
            let rc2 = GetRawInputDeviceInfoW(
                item.handle,
                RIDI_DEVICENAME,
                buf.as_mut_ptr() as *mut std::ffi::c_void,
                &mut size2,
            );
            if rc2 == u32::MAX {
                continue;
            }
            let path = String::from_utf16_lossy(&buf[..size2.saturating_sub(1) as usize]);
            out.push((item.handle, path));
        }
        out
    }
}

/// Conjunto `vid:pid` con colección de ratón (para `has_mouse_sibling`).
fn mouse_vidpids(paths: &[(isize, String)]) -> std::collections::HashSet<(u16, u16)> {
    paths
        .iter()
        .filter_map(|(_, p)| parse_vid_pid(p))
        .collect()
}

/// Id del dispositivo: hash del path BASE sin el sufijo volátil `#handle:`.
///
/// El handle de Raw Input cambia entre arranques/reconexiones; si entrara en
/// el hash, el id rotaría y daemon/web perderían la pista del aparato
/// (grabs a ids muertos, listas rancias). El `path` completo (con handle)
/// se conserva en `DeviceInfo.path` para la atribución en caliente.
fn device_id_for_path(vid: u16, pid: u16, path: &str) -> String {
    let base = path.split("#handle:").next().unwrap_or(path);
    stable_id(vid, pid, None, base)
}

fn enumerate_keyboards() -> (Vec<DeviceInfo>, Option<String>) {
    // Ratones primero: un ratón con botones programables (p. ej. G203)
    // expone colección de TECLADO para esos botones; el sibling de ratón
    // del mismo compuesto permite iconizarlo como ratón en la web.
    // Solo se ENUMERA RIM_TYPEKEYBOARD (el Stream Deck Elgato, p. ej., no
    // sale aquí); los ratones solo aportan el conjunto vid:pid.
    let mouse_set = mouse_vidpids(&raw_input_paths(RIM_TYPEMOUSE));
    let kb_paths = raw_input_paths(RIM_TYPEKEYBOARD);
    let mut out = Vec::new();
    for (handle, path) in kb_paths {
        let (vid, pid) = parse_vid_pid(&path).unwrap_or((0, 0));
        // El handle identifica la instancia viva (dos teclados idénticos sin
        // serial solo se distinguen por puerto: el path base ya incluye el
        // sufijo de instancia). El id hashea el path base SIN el handle
        // (ver `device_id_for_path`): estable entre arranques.
        let tagged = format!("{}#handle:{}", path, handle as usize);
        let (name, parent_name) = resolve_names(&path, vid, pid);
        out.push(DeviceInfo {
            id: device_id_for_path(vid, pid, &path),
            vid,
            pid,
            serial: None,
            name,
            path: tagged,
            transport: transport_from_path(&path),
            usages: vec!["keyboard".to_string()],
            is_primary: false,
            parent_name,
            mi: parse_mi(&path),
            has_mouse_sibling: mouse_set.contains(&(vid, pid)),
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    // Sin marca de primario: el helper no auto-marca (siempre `false`).
    (out, None)
}

// ---------------------------------------------------------------------------
// Hilo Raw Input
// ---------------------------------------------------------------------------

unsafe extern "system" fn raw_wnd_proc(hwnd: HWND, msg: u32, wparam: usize, lparam: isize) -> isize {
    unsafe {
        match msg {
            WM_INPUT => {
                handle_wm_input(lparam);
                0
            }
            WM_INPUT_DEVICE_CHANGE => {
                // La re-enumeración la hace el bucle principal cada 2 s.
                eprintln!("[bundeck-input] cambio de dispositivo; re-enumerando en el próximo ciclo");
                0
            }
            WM_HOTKEY => {
                handle_wm_hotkey(wparam);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn raw_thread(shared: Arc<Mutex<Shared>>) {
    unsafe {
        let hmod = GetModuleHandleW(std::ptr::null());
        let class = wide("BundeckInputMsg");
        let wc = WndClassW {
            style: 0,
            wnd_proc: raw_wnd_proc as *const () as usize,
            cls_extra: 0,
            wnd_extra: 0,
            instance: hmod,
            icon: 0,
            cursor: 0,
            background: 0,
            menu_name: std::ptr::null(),
            class_name: class.as_ptr(),
        };
        if RegisterClassW(&wc) == 0 {
            // Clase ya registrada por otra instancia del helper: no pasa nada.
        }
        let hwnd = CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            0,
            hmod,
            std::ptr::null(),
        );
        if hwnd == 0 {
            eprintln!("[bundeck-input] CreateWindowExW falló: sin Raw Input (lista vacía)");
            if let Ok(mut s) = shared.lock() {
                s.raw_error = Some("no se pudo crear la ventana de mensajes Raw Input".into());
            }
            return;
        }
        let rid = RawInputDevice {
            usage_page: HID_USAGE_PAGE_GENERIC,
            usage: HID_USAGE_GENERIC_KEYBOARD,
            flags: RIDEV_INPUTSINK | RIDEV_DEVNOTIFY,
            target: hwnd,
        };
        if RegisterRawInputDevices(&rid, 1, std::mem::size_of::<RawInputDevice>() as u32) == 0 {
            eprintln!("[bundeck-input] RegisterRawInputDevices falló: sin Raw Input");
            if let Ok(mut s) = shared.lock() {
                s.raw_error = Some("RegisterRawInputDevices falló".into());
            }
            DestroyWindow(hwnd);
            return;
        }
        // Modo hotkey futuro: F13-F24 sin hook (ver CaptureMode). Dormido por
        // defecto: registrarlos robaría foco de depuración sin aportar nada.
        let hotkey_mode = shared
            .lock()
            .map(|s| s.capture_mode == CaptureMode::Hotkey)
            .unwrap_or(false);
        if hotkey_mode {
            register_f13_hotkeys(hwnd);
        }
        let mut msg = std::mem::zeroed::<Msg>();
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            DispatchMessageW(&msg);
        }
        DestroyWindow(hwnd);
    }
}

/// Registra F13-F24 con `RegisterHotKey` (camino preparado para
/// `CaptureMode::Hotkey`). Hoy se registra pero el bucle principal no lo usa.
#[allow(dead_code)]
fn register_f13_hotkeys(hwnd: HWND) {
    unsafe {
        for (i, vk) in (0x7Cu32..=0x87).enumerate() {
            // 100+i evita colisionar con otros ids del proceso.
            RegisterHotKey(hwnd, 100 + i as i32, 0, vk);
        }
    }
}

#[allow(dead_code)]
fn unregister_f13_hotkeys(hwnd: HWND) {
    unsafe {
        for i in 0..12 {
            UnregisterHotKey(hwnd, 100 + i);
        }
    }
}

fn handle_wm_hotkey(id: usize) {
    // WM_HOTKEY id 100+i <-> F13+i. Solo en modo Hotkey (futuro); en modo Raw
    // el flujo normal ya emite estos eventos y esto duplicaría.
    // Sin atribución por dispositivo: se atribuye al primer teclado con grab
    // (best-effort documentado).
    if !(100..112).contains(&id) {
        return;
    }
    let Some(shared) = HOOK_SHARED.get() else {
        return;
    };
    let hotkey_mode = shared
        .lock()
        .map(|s| s.capture_mode == CaptureMode::Hotkey)
        .unwrap_or(false);
    if !hotkey_mode {
        return;
    }
    let vk = 0x7C + (id - 100) as u16;
    let Some((code, hid)) = crate::input::keys::vk_to_canonical(vk, false) else {
        return;
    };
    let mut s = match shared.lock() {
        Ok(s) => s,
        Err(_) => return,
    };
    let target = s.grabbed.keys().next().cloned();
    if let Some(dev) = target {
        let (vid, pid) = s.id_vidpid.get(&dev).copied().unwrap_or((0, 0));
        s.queue.push_back(KeyEvent {
            dev,
            vid,
            pid,
            usage: usage_full(hid),
            code: code.to_string(),
            down: true,
            ts: now_ms(),
        });
        // El up llegará igual por hotkey (cada pulsación = down+up del SO);
        // RegisterHotKey no da ups: emitimos down y el daemon lo trata como
        // tap. Limitación documentada del modo futuro.
    }
}

fn now_tick() -> u64 {
    unsafe { GetTickCount64() }
}

unsafe fn handle_wm_input(lparam: isize) {
    unsafe {
        let mut size: u32 = 0;
        let rc = GetRawInputData(
            lparam,
            RID_INPUT,
            std::ptr::null_mut(),
            &mut size,
            24,
        );
        if rc == u32::MAX || size == 0 || size > 4096 {
            return;
        }
        let mut buf = vec![0u8; size as usize];
        let mut size2 = size;
        let rc2 = GetRawInputData(
            lparam,
            RID_INPUT,
            buf.as_mut_ptr() as *mut std::ffi::c_void,
            &mut size2,
            24,
        );
        if rc2 == u32::MAX {
            return;
        }
        let base = buf.as_ptr();
        let dtype = (base as *const u32).read_unaligned();
        if dtype != RIM_TYPEKEYBOARD {
            return;
        }
        let hdevice = ((base.add(8)) as *const usize).read_unaligned();
        // RAWKEYBOARD tras RAWINPUTHEADER (24 bytes en 64 bits):
        // MakeCode u16 @24, Flags u16 @26, VKey u16 @30.
        let make = ((base.add(24)) as *const u16).read_unaligned();
        let flags = ((base.add(26)) as *const u16).read_unaligned();
        let vkey = ((base.add(30)) as *const u16).read_unaligned();
        let down = (flags & RI_KEY_BREAK) == 0;
        let extended = (flags & (RI_KEY_E0 | RI_KEY_E1)) != 0;
        let tick = now_tick();
        let Some(shared) = HOOK_SHARED.get() else {
            return;
        };
        let mut sh = match shared.lock() {
            Ok(sh) => sh,
            Err(_) => return,
        };
        let Some(dev) = sh.handle_to_id.get(&hdevice).cloned() else {
            return;
        };
        if !sh.grabbed.contains_key(&dev) {
            return;
        }
        // Anillo de correlación siempre (el hook lo necesita).
        sh.ring.push(RawKey {
            vk: vkey,
            scancode: (make & 0xFF) as u8,
            extended,
            down,
            tick,
            dev: dev.clone(),
        });
        // Reintento diferido: si el hook se procesó antes que este WM_INPUT
        // (tap rápido), el Pass quedó en `pending`; ahora el Raw tardío lo
        // rescata emitiendo el evento atribuido (tragar ya es imposible: el
        // hook devolvió Pass y la tecla llegó al sistema, pero el wizard
        // sí puede bindear con el evento tardío).
        for (hook, pdev) in sh.resolve_pending(tick) {
            let Some((code, hid)) = hook_hid(hook.scancode, hook.extended, hook.vk) else {
                continue;
            };
            let (vid, pid) = sh.id_vidpid.get(&pdev).copied().unwrap_or((0, 0));
            sh.queue.push_back(KeyEvent {
                dev: pdev.clone(),
                vid,
                pid,
                usage: usage_full(hid),
                code: code.to_string(),
                down: hook.down,
                ts: now_ms(),
            });
            eprintln!("[bundeck-input] tardía {code} de {pdev} (retry tras Pass sin raw)");
        }
        let swallow = sh.grabbed.get(&dev).is_some_and(|g| g.swallow);
        if swallow {
            return; // el hook emitirá (trague o pase) para no duplicar.
        }
        let Some((code, hid)) = hook_hid((make & 0xFF) as u8, extended, vkey) else {
            return;
        };
        let (vid, pid) = sh.id_vidpid.get(&dev).copied().unwrap_or((0, 0));
        sh.queue.push_back(KeyEvent {
            dev,
            vid,
            pid,
            usage: usage_full(hid),
            code: code.to_string(),
            down,
            ts: now_ms(),
        });
    }
}

/// El hilo raw arranca después de fijar `HOOK_SHARED`, así que lo usa
/// directamente (también para la cola de eventos, no solo el hook).

// ---------------------------------------------------------------------------
// Hook LL
// ---------------------------------------------------------------------------

unsafe extern "system" fn hook_proc(ncode: i32, wparam: usize, lparam: isize) -> isize {
    unsafe {
        if ncode != HC_ACTION {
            return CallNextHookEx(0, ncode, wparam, lparam);
        }
        let kb = &*(lparam as *const KbdLlHook);
        let vk = (kb.vk_code & 0xFFFF) as u16;
        let down = (kb.flags & LLKHF_UP) == 0;
        let extended = (kb.flags & LLKHF_EXTENDED) != 0;
        let make = (kb.scan_code & 0xFF) as u8;
        let hook = HookKey {
            vk,
            scancode: make,
            extended,
            down,
            tick: kb.time as u64,
        };
        let shared = match HOOK_SHARED.get() {
            Some(s) => s,
            None => return CallNextHookEx(0, ncode, wparam, lparam),
        };
        // Veredicto con el lock cogido solo para correlacionar; la decisión
        // de tragar exige además que el dispositivo siga en grab+swallow.
        // Se captura el tamaño del anillo para el diagnóstico ("sin raw"
        // con ring=0 = el Raw no llega; con ring>0 = desajuste vk/flags).
        let (verdict, ring_len) = {
            let sh = match shared.lock() {
                Ok(sh) => sh,
                Err(_) => return CallNextHookEx(0, ncode, wparam, lparam),
            };
            let n = sh.ring.len();
            (sh.ring.correlate(&hook), n)
        };
        match verdict {
            Verdict::Swallow { dev } => {
                let mut sh = match shared.lock() {
                    Ok(sh) => sh,
                    Err(_) => return CallNextHookEx(0, ncode, wparam, lparam),
                };
                // HID por scancode (fallback VK) + allowlist del dispositivo.
                let Some((code, hid)) = hook_hid(make, extended, vk) else {
                    // No mapeada: pasa siempre (ni se traga ni se emite).
                    return CallNextHookEx(0, ncode, wparam, lparam);
                };
                let wants_swallow = sh.grabbed.get(&dev).is_some_and(|g| g.wants(hid));
                {
                    let (vid, pid) = sh.id_vidpid.get(&dev).copied().unwrap_or((0, 0));
                    sh.queue.push_back(KeyEvent {
                        dev: dev.clone(),
                        vid,
                        pid,
                        usage: usage_full(hid),
                        code: code.to_string(),
                        down,
                        ts: now_ms(),
                    });
                }
                if wants_swallow {
                    eprintln!("[bundeck-input] tragada {code} de {dev}");
                    return 1; // tragar
                }
                eprintln!("[bundeck-input] hook pasa {code} de {dev} (fuera de allowlist)");
                CallNextHookEx(0, ncode, wparam, lparam)
            }
            Verdict::Pass { reason } => {
                // Sin Raw coincidente = el hook corrió antes que el WM_INPUT
                // (tap más rápido que el pump del hilo main): no se descarta,
                // se re-evalúa al llegar Raw nuevo (ver `pending` en
                // `handle_wm_input` + `poll`). La tecla ya pasó al sistema
                // (tragar tardío es imposible), pero el evento tardío sí
                // permite bindear en el wizard. La ambigüedad no se reintenta.
                if reason == "sin raw coincidente" {
                    if let Ok(mut sh) = shared.lock() {
                        let now = now_tick();
                        sh.pending.push(hook, now);
                    }
                    eprintln!("[bundeck-input] hook pasa tecla vk={vk:#x} ({reason}, ring={ring_len}, reintento)");
                } else {
                    eprintln!("[bundeck-input] hook pasa tecla vk={vk:#x} ({reason}, ring={ring_len})");
                }
                CallNextHookEx(0, ncode, wparam, lparam)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hid_vid_pid() {
        assert_eq!(
            parse_vid_pid(r"\\?\HID#VID_046D&PID_C52B#7&abc#{guid}"),
            Some((0x046d, 0xc52b))
        );
        assert_eq!(parse_vid_pid(r"\\?\ACPI#PNP0303#0#{guid}"), None);
    }

    #[test]
    fn infers_transport() {
        assert!(matches!(
            transport_from_path(r"\\?\HID#VID_046D&PID_C52B#x"),
            Transport::Usb
        ));
        assert!(matches!(
            transport_from_path(r"\\?\BTHENUM#{00001124-0000-1000-8000-00805f9b34fb}_LOCALMFG&0002#x"),
            Transport::Bluetooth
        ));
        assert!(matches!(
            transport_from_path(r"\\?\ACPI#PNP0303#0"),
            Transport::Unknown
        ));
    }

    #[test]
    fn resolve_inf_string_takes_visible_tail() {
        assert_eq!(resolve_inf_string("@oem5.inf,%razer024e.devicedesc%;Razer BlackWidow"), "Razer BlackWidow");
        assert_eq!(resolve_inf_string("@oem49.inf,%g102_g203name%;G203 LIGHTSYNC"), "G203 LIGHTSYNC");
        assert_eq!(resolve_inf_string("Razer BlackWidow"), "Razer BlackWidow");
        assert_eq!(resolve_inf_string("  con espacios  "), "con espacios");
        assert_eq!(resolve_inf_string("@algo;"), "@algo;");
    }

    #[test]
    fn device_instance_id_from_raw_path() {
        // Paths reales de la máquina (Razer MI_00/MI_01 + G203 MI_01).
        assert_eq!(
            device_instance_id(
                r"\\?\HID#VID_1532&PID_024E&MI_00#8&16efb873&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}"
            ),
            Some(r"HID\VID_1532&PID_024E&MI_00\8&16efb873&0&0000".to_string())
        );
        assert_eq!(
            device_instance_id(
                r"\\?\HID#VID_1532&PID_024E&MI_01&Col01#8&3ac6f635&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}"
            ),
            Some(r"HID\VID_1532&PID_024E&MI_01&Col01\8&3ac6f635&0&0000".to_string())
        );
        assert_eq!(
            device_instance_id(
                r"\\?\HID#VID_046D&PID_C092&MI_01&Col01#8&2ef00208&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}"
            ),
            Some(r"HID\VID_046D&PID_C092&MI_01&Col01\8&2ef00208&0&0000".to_string())
        );
        assert_eq!(
            device_instance_id(r"\\?\USB#VID_1532&PID_024E&MI_02#7&29762436&0&0002#{a5dcbf10-6530-11d2-901f-00c04fb951ed}"),
            Some(r"USB\VID_1532&PID_024E&MI_02\7&29762436&0&0002".to_string())
        );
        assert_eq!(device_instance_id(""), None);
    }

    #[test]
    fn detail_path_parses_with_either_header_size() {
        let path = r"\\?\USB#VID_1532&PID_024E&MI_02#7&29762436&0&0002#{a5dcbf10-6530-11d2-901f-00c04fb951ed}";
        let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        // Header de 8 bytes (x64): el path empieza en el byte 8.
        let mut buf8 = vec![0u8; 8 + wide.len() * 2];
        buf8[0..4].copy_from_slice(&8u32.to_le_bytes());
        for (i, w) in wide.iter().enumerate() {
            buf8[8 + i * 2..8 + i * 2 + 2].copy_from_slice(&w.to_le_bytes());
        }
        assert_eq!(detail_path(&buf8).as_deref(), Some(path));
        // Header de 4 bytes: el path empieza en el byte 4.
        let mut buf4 = vec![0u8; 4 + wide.len() * 2];
        buf4[0..4].copy_from_slice(&4u32.to_le_bytes());
        for (i, w) in wide.iter().enumerate() {
            buf4[4 + i * 2..4 + i * 2 + 2].copy_from_slice(&w.to_le_bytes());
        }
        assert_eq!(detail_path(&buf4).as_deref(), Some(path));
        assert_eq!(detail_path(&[]), None);
        assert_eq!(detail_path(&[0u8; 4]), None);
    }

    #[test]
    fn handle_tag_roundtrip() {
        let p = r"\\?\HID#VID_046D&PID_C52B#x#handle:12345";
        assert_eq!(handle_from_path(p), Some(12345));
        assert_eq!(handle_from_path("sin handle"), None);
    }

    #[test]
    fn device_id_stable_across_handles() {
        // Mismo aparato, handle distinto (reconexión/arranque): mismo id.
        let a = device_id_for_path(
            0x1532,
            0x024e,
            r"\\?\HID#VID_1532&PID_024E&MI_00#8&16efb873&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}",
        );
        let tagged_a = format!("{a_base}#handle:111", a_base = r"\\?\HID#VID_1532&PID_024E&MI_00#8&16efb873&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}");
        let tagged_b = format!("{a_base}#handle:222", a_base = r"\\?\HID#VID_1532&PID_024E&MI_00#8&16efb873&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}");
        assert_eq!(
            device_id_for_path(0x1532, 0x024e, &tagged_a),
            device_id_for_path(0x1532, 0x024e, &tagged_b)
        );
        assert_eq!(device_id_for_path(0x1532, 0x024e, &tagged_a), a);
        // MI distinta = aparato distinto (aunque el handle coincida).
        let mi01 = device_id_for_path(
            0x1532,
            0x024e,
            r"\\?\HID#VID_1532&PID_024E&MI_01&Col01#8&3ac6f635&0&0000#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}#handle:111",
        );
        assert_ne!(a, mi01);
    }

    #[test]
    fn mouse_sibling_set_matches_same_composite() {
        // Construido desde paths de RIM_TYPEMOUSE (fixture, sin HW).
        let set = mouse_vidpids(&[
            (1, r"\\?\HID#VID_046D&PID_C092&MI_02#x".to_string()),
            (2, r"\\?\HID#VID_1532&PID_024E&MI_02#y".to_string()),
        ]);
        assert!(set.contains(&(0x046d, 0xc092)));
        assert!(set.contains(&(0x1532, 0x024e)));
        assert!(!set.contains(&(0x1234, 0x5678)));
        // Paths sin VID:PID no aportan.
        assert!(mouse_vidpids(&[(3, r"\\?\ACPI#PNP0303#0".to_string())]).is_empty());
    }

    /// Decisión de tragado sintética: correlación + HID por scancode +
    /// allowlist. No toca Win32: pura lógica testeable en CI.
    #[test]
    fn selective_swallow_needs_correlation_and_allowlist() {
        use crate::input::correlate::{HookKey, RawKey, correlate};
        use crate::input::keys::hook_hid;
        use std::collections::{HashSet, VecDeque};

        // Raw: Numpad1 (vk 0x61, scancode set-1 0x4F, no extendido).
        let ring: VecDeque<RawKey> = vec![RawKey {
            vk: 0x61,
            scancode: 0x4F,
            extended: false,
            down: true,
            tick: 1000,
            dev: "devA".into(),
        }]
        .into_iter()
        .collect();
        let hook = HookKey {
            vk: 0x61,
            scancode: 0x4F,
            extended: false,
            down: true,
            tick: 1020,
        };
        // 1. Atribución: correlaciona.
        let dev = match correlate(&ring, &hook) {
            Verdict::Swallow { dev } => dev,
            Verdict::Pass { .. } => panic!("debió correlacionar"),
        };
        assert_eq!(dev, "devA");
        // 2. HID por scancode.
        let (code, hid) = hook_hid(hook.scancode, hook.extended, hook.vk).unwrap();
        assert_eq!((code, hid), ("Numpad1", 0x59));

        // 3. Allowlist [89]: Numpad1 se traga, Numpad2 (0x5A) pasa.
        let allow: HashSet<u32> = [0x59u32].into_iter().collect();
        assert!(selective_swallow(true, Some(&allow), hid));
        assert!(!selective_swallow(true, Some(&allow), 0x5A));
        // Legacy (None) traga todo; vacía no traga nada.
        assert!(selective_swallow(true, None, hid));
        assert!(!selective_swallow(true, Some(&HashSet::new()), hid));
        // Enter vs NumpadEnter: mismo vk, distinto extendido/scancode.
        let (_, hid_enter) = hook_hid(0x1C, false, 0x0D).unwrap();
        let (_, hid_kpenter) = hook_hid(0x1C, true, 0x0D).unwrap();
        assert_eq!((hid_enter, hid_kpenter), (0x28, 0x58));
        assert!(selective_swallow(true, Some(&allow), hid));
        assert!(!selective_swallow(true, Some(&allow), hid_kpenter));
    }
}
