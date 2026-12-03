//! Protocolo NDJSON `bundeck-input` <-> daemon. CONGELADO (al byte).
//!
//! Salida (una línea JSON por evento, stdout):
//! ```text
//! {"t":"hello","helper":"bundeck-input","version":"0.1.0","caps":{"grab":true,"attr":"per-device","block":true}}
//! {"t":"devices","list":[{"id":"…","vid":4660,"pid":22136,"serial":null,"name":"…","path":"…","transport":"usb","usages":["keyboard"],"isPrimary":false}]}
//! {"t":"key","dev":"<id>","vid":0,"pid":0,"usage":458841,"code":"Numpad1","down":true,"ts":123456}
//! {"t":"grab-result","dev":"<id>","ok":true}
//! {"t":"perm","area":"input-monitoring|evdev-open|hook","status":"granted|denied|unknown","hint":"…"}
//! ```
//! `parentName`/`mi`/`hasMouseSibling` son ADITIVOS (el daemon viejo los
//! ignora; el nuevo los usa para nombre real, icono ratón y agrupado).
//! `isPrimary` lo envía el helper siempre a `false` (sin auto-marcado: se
//! conserva el campo por compatibilidad de protocolo).
//! Entrada (stdin, una línea JSON por comando):
//! ```text
//! {"c":"list"}, {"c":"grab","dev":"<id>","swallow":true},
//! {"c":"grab","dev":"<id>","swallow":true,"usages":[89,90]},
//! {"c":"release","dev":"<id>"}, {"c":"ping"}
//! ```
//! `usages` (grab) es opcional y CONGELADO al byte: ausente = legacy (tragar
//! todo si swallow=true); presente (incluso `[]`) = tragar SOLO esos HID
//! usages (ids de página 0x07: 89 = Numpad1). Si no es array de números se
//! ignora (= legacy). Los eventos `key` se emiten SIEMPRE (listados o no);
//! solo cambia el bloqueo.
//! Respuesta a `ping`: `{"t":"pong","ts":…}` (aditiva; no formaba parte del
//! contrato inicial pero el daemon necesita un keepalive con respuesta).

use serde::{Deserialize, Serialize};

use super::{DeviceInfo, HELPER_NAME, KeyEvent, PROTO_VERSION, PermInfo};

#[derive(Debug, Clone, Serialize)]
pub struct Caps {
    pub grab: bool,
    pub attr: &'static str,
    pub block: bool,
}

impl Default for Caps {
    fn default() -> Self {
        Self {
            grab: true,
            attr: "per-device",
            block: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t")]
pub enum OutEvent {
    #[serde(rename = "hello")]
    Hello {
        helper: &'static str,
        version: &'static str,
        caps: Caps,
    },
    #[serde(rename = "devices")]
    Devices { list: Vec<OutDevice> },
    #[serde(rename = "key")]
    Key {
        dev: String,
        vid: u16,
        pid: u16,
        usage: u32,
        code: String,
        down: bool,
        ts: u64,
    },
    #[serde(rename = "grab-result")]
    GrabResult { dev: String, ok: bool },
    #[serde(rename = "perm")]
    Perm {
        area: String,
        status: String,
        hint: String,
    },
    /// Aditivo (ver cabecera): respuesta a `{"c":"ping"}`.
    #[serde(rename = "pong")]
    Pong { ts: u64 },
}

#[derive(Debug, Clone, Serialize)]
pub struct OutDevice {
    pub id: String,
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    pub name: String,
    pub path: String,
    pub transport: &'static str,
    pub usages: Vec<String>,
    #[serde(rename = "isPrimary")]
    pub is_primary: bool,
    /// Friendly del compuesto padre (`None` donde el SO no lo expone).
    #[serde(rename = "parentName")]
    pub parent_name: Option<String>,
    /// Nº de interfaz MI_xx (`None` si no aplica).
    #[serde(rename = "mi")]
    pub mi: Option<u32>,
    /// El mismo compuesto expone además colección de ratón.
    #[serde(rename = "hasMouseSibling")]
    pub has_mouse_sibling: bool,
}

impl From<&DeviceInfo> for OutDevice {
    fn from(d: &DeviceInfo) -> Self {
        Self {
            id: d.id.clone(),
            vid: d.vid,
            pid: d.pid,
            serial: d.serial.clone(),
            name: d.name.clone(),
            path: d.path.clone(),
            transport: d.transport.as_str(),
            usages: d.usages.clone(),
            is_primary: d.is_primary,
            parent_name: d.parent_name.clone(),
            mi: d.mi,
            has_mouse_sibling: d.has_mouse_sibling,
        }
    }
}

impl OutEvent {
    pub fn hello() -> Self {
        OutEvent::Hello {
            helper: HELPER_NAME,
            version: PROTO_VERSION,
            caps: Caps::default(),
        }
    }

    pub fn devices(list: &[DeviceInfo]) -> Self {
        OutEvent::Devices {
            list: list.iter().map(OutDevice::from).collect(),
        }
    }

    pub fn key(k: &KeyEvent) -> Self {
        OutEvent::Key {
            dev: k.dev.clone(),
            vid: k.vid,
            pid: k.pid,
            usage: k.usage,
            code: k.code.clone(),
            down: k.down,
            ts: k.ts,
        }
    }

    pub fn grab_result(dev: &str, ok: bool) -> Self {
        OutEvent::GrabResult {
            dev: dev.to_string(),
            ok,
        }
    }

    pub fn perm(p: &PermInfo) -> Self {
        OutEvent::Perm {
            area: p.area.clone(),
            status: p.status.clone(),
            hint: p.hint.clone(),
        }
    }

    /// Una línea NDJSON (sin `\n` final).
    pub fn to_line(&self) -> String {
        serde_json::to_string(self).expect("OutEvent siempre serializa")
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "c")]
pub enum InCmd {
    #[serde(rename = "list")]
    List,
    #[serde(rename = "grab")]
    Grab {
        dev: String,
        #[serde(default)]
        swallow: bool,
        /// Allowlist de HID usages (ids de página 0x07, p.ej. 89 = Numpad1)
        /// a tragar. Ausente = legacy (tragar todo si swallow=true).
        /// Presente (incluso vacía) = tragar SOLO esos usages.
        /// Si el valor no es un array de números se ignora (= None, legacy).
        #[serde(default, deserialize_with = "de_usages_opt")]
        usages: Option<Vec<u32>>,
    },
    #[serde(rename = "release")]
    Release { dev: String },
    #[serde(rename = "ping")]
    Ping,
}

/// Deserializador tolerante para `usages`: ausente/null/no-array/no-números
/// → `None` (legacy) en vez de fallar todo el comando.
fn de_usages_opt<'de, D>(deserializer: D) -> Result<Option<Vec<u32>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::Deserialize;
    let v = Option::<serde_json::Value>::deserialize(deserializer)?;
    match v {
        None => Ok(None),
        Some(serde_json::Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                match item {
                    serde_json::Value::Number(n) => {
                        if let Some(u) = n.as_u64().and_then(|x| u32::try_from(x).ok()) {
                            out.push(u);
                        } else {
                            return Ok(None);
                        }
                    }
                    _ => return Ok(None),
                }
            }
            Ok(Some(out))
        }
        // `null` explícito = ausente = legacy.
        Some(serde_json::Value::Null) => Ok(None),
        // Cualquier otro tipo (string, objeto…) se ignora.
        Some(_) => Ok(None),
    }
}

impl InCmd {
    /// Parsea una línea de stdin. `None` = línea vacía; `Err` = JSON inválido
    /// (el llamador lo registra en stderr y sigue vivo).
    pub fn parse(line: &str) -> Option<Result<InCmd, String>> {
        let t = line.trim();
        if t.is_empty() {
            return None;
        }
        Some(serde_json::from_str::<InCmd>(t).map_err(|e| e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Transport, now_ms};
    use super::*;

    fn dev() -> DeviceInfo {
        DeviceInfo {
            id: "046d:c52b:ABC".into(),
            vid: 0x046d,
            pid: 0xc52b,
            serial: Some("ABC".into()),
            name: "USB HID Keyboard".into(),
            path: "/dev/input/event5".into(),
            transport: Transport::Usb,
            usages: vec!["keyboard".into()],
            is_primary: false,
            parent_name: Some("USB Composite".into()),
            mi: Some(0),
            has_mouse_sibling: false,
        }
    }

    #[test]
    fn hello_matches_frozen_contract() {
        let v: serde_json::Value =
            serde_json::from_str(&OutEvent::hello().to_line()).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "t": "hello",
                "helper": "bundeck-input",
                "version": "0.1.0",
                "caps": {"grab": true, "attr": "per-device", "block": true}
            })
        );
    }

    #[test]
    fn devices_line_field_names() {
        let v: serde_json::Value =
            serde_json::from_str(&OutEvent::devices(&[dev()]).to_line()).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "t": "devices",
                "list": [{
                    "id": "046d:c52b:ABC", "vid": 0x046d, "pid": 0xc52b,
                    "serial": "ABC", "name": "USB HID Keyboard",
                    "path": "/dev/input/event5", "transport": "usb",
                    "usages": ["keyboard"], "isPrimary": false,
                    "parentName": "USB Composite", "mi": 0,
                    "hasMouseSibling": false
                }]
            })
        );
    }

    #[test]
    fn devices_line_null_serial() {
        let mut d = dev();
        d.serial = None;
        let v: serde_json::Value =
            serde_json::from_str(&OutEvent::devices(&[d]).to_line()).unwrap();
        assert_eq!(v["list"][0]["serial"], serde_json::Value::Null);
    }

    #[test]
    fn devices_line_new_fields_defaults() {
        // Sin parent/mi/sibling: null/null/false (tolerante con el daemon).
        let mut d = dev();
        d.parent_name = None;
        d.mi = None;
        d.has_mouse_sibling = false;
        let v: serde_json::Value =
            serde_json::from_str(&OutEvent::devices(&[d]).to_line()).unwrap();
        let o = &v["list"][0];
        assert_eq!(o["parentName"], serde_json::Value::Null);
        assert_eq!(o["mi"], serde_json::Value::Null);
        assert_eq!(o["hasMouseSibling"], serde_json::Value::Bool(false));
    }

    #[test]
    fn key_line_field_names_and_order_shape() {
        let k = KeyEvent {
            dev: "046d:c52b:ABC".into(),
            vid: 0x046d,
            pid: 0xc52b,
            usage: 0x070059,
            code: "Numpad1".into(),
            down: true,
            ts: 123456,
        };
        let v: serde_json::Value = serde_json::from_str(&OutEvent::key(&k).to_line()).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "t": "key", "dev": "046d:c52b:ABC",
                "vid": 0x046d, "pid": 0xc52b,
                "usage": 0x070059, "code": "Numpad1",
                "down": true, "ts": 123456
            })
        );
    }

    #[test]
    fn grab_result_and_perm_shapes() {
        let g: serde_json::Value =
            serde_json::from_str(&OutEvent::grab_result("d1", true).to_line()).unwrap();
        assert_eq!(g, serde_json::json!({"t":"grab-result","dev":"d1","ok":true}));
        let p = PermInfo {
            area: "hook".into(),
            status: "unknown".into(),
            hint: "h".into(),
        };
        let v: serde_json::Value = serde_json::from_str(&OutEvent::perm(&p).to_line()).unwrap();
        assert_eq!(
            v,
            serde_json::json!({"t":"perm","area":"hook","status":"unknown","hint":"h"})
        );
    }

    #[test]
    fn parses_all_incoming_commands() {
        assert!(matches!(
            InCmd::parse(r#"{"c":"list"}"#),
            Some(Ok(InCmd::List))
        ));
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true}"#) {
            Some(Ok(InCmd::Grab { dev, swallow, usages })) => {
                assert_eq!(dev, "d1");
                assert!(swallow);
                assert_eq!(usages, None);
            }
            other => panic!("grab: {other:?}"),
        }
        // swallow por defecto false.
        match InCmd::parse(r#"{"c":"grab","dev":"d1"}"#) {
            Some(Ok(InCmd::Grab { swallow, usages, .. })) => {
                assert!(!swallow);
                assert_eq!(usages, None);
            }
            other => panic!("grab sin swallow: {other:?}"),
        }
        assert!(matches!(
            InCmd::parse(r#"{"c":"release","dev":"d1"}"#),
            Some(Ok(InCmd::Release { .. }))
        ));
        assert!(matches!(
            InCmd::parse(r#"{"c":"ping"}"#),
            Some(Ok(InCmd::Ping))
        ));
        assert!(InCmd::parse("").is_none());
        assert!(InCmd::parse("   ").is_none());
        assert!(InCmd::parse("{no json").unwrap().is_err());
        let _ = now_ms;
    }

    #[test]
    fn grab_usages_contract_byte_level() {
        // Con allowlist: tragar solo esos usages.
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true,"usages":[89,90]}"#) {
            Some(Ok(InCmd::Grab { dev, swallow, usages })) => {
                assert_eq!(dev, "d1");
                assert!(swallow);
                assert_eq!(usages, Some(vec![89, 90]));
            }
            other => panic!("grab con usages: {other:?}"),
        }
        // Presente pero vacía = tragar NADA (Some vacío, no legacy).
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true,"usages":[]}"#) {
            Some(Ok(InCmd::Grab { usages, .. })) => {
                assert_eq!(usages, Some(vec![]));
            }
            other => panic!("grab usages vacía: {other:?}"),
        }
        // Ausente = legacy (None = tragar todo).
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true}"#) {
            Some(Ok(InCmd::Grab { usages, .. })) => assert_eq!(usages, None),
            other => panic!("grab sin usages: {other:?}"),
        }
        // `null` = ausente = legacy.
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true,"usages":null}"#) {
            Some(Ok(InCmd::Grab { usages, .. })) => assert_eq!(usages, None),
            other => panic!("grab usages null: {other:?}"),
        }
        // No array de números → se ignora (= legacy, no error).
        for bad in [
            r#"{"c":"grab","dev":"d1","swallow":true,"usages":"89"}"#,
            r#"{"c":"grab","dev":"d1","swallow":true,"usages":{}}"#,
            r#"{"c":"grab","dev":"d1","swallow":true,"usages":[89,"x"]}"#,
            r#"{"c":"grab","dev":"d1","swallow":true,"usages":[-1]}"#,
            r#"{"c":"grab","dev":"d1","swallow":true,"usages":[89.5]}"#,
        ] {
            match InCmd::parse(bad) {
                Some(Ok(InCmd::Grab { usages, .. })) => {
                    assert_eq!(usages, None, "debió ignorarse: {bad}")
                }
                other => panic!("grab usages inválido {bad}: {other:?}"),
            }
        }
    }
}
