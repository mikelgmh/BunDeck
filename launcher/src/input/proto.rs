//! `bundeck-input` <-> daemon NDJSON protocol. FROZEN (byte-for-byte).
//!
//! Output (one JSON line per event, stdout):
//! ```text
//! {"t":"hello","helper":"bundeck-input","version":"0.1.0","caps":{"grab":true,"attr":"per-device","block":true}}
//! {"t":"devices","list":[{"id":"…","vid":4660,"pid":22136,"serial":null,"name":"…","path":"…","transport":"usb","usages":["keyboard"],"isPrimary":false}]}
//! {"t":"key","dev":"<id>","vid":0,"pid":0,"usage":458841,"code":"Numpad1","down":true,"ts":123456}
//! {"t":"grab-result","dev":"<id>","ok":true}
//! {"t":"perm","area":"input-monitoring|evdev-open|hook","status":"granted|denied|unknown","hint":"…"}
//! ```
//! `parentName`/`mi`/`hasMouseSibling` are ADDITIVE (an old daemon
//! ignores them; the new one uses them for real name, mouse icon and grouping).
//! The helper always sends `isPrimary` as `false` (no auto-marking: the
//! field is kept for protocol compatibility).
//! Input (stdin, one JSON line per command):
//! ```text
//! {"c":"list"}, {"c":"grab","dev":"<id>","swallow":true},
//! {"c":"grab","dev":"<id>","swallow":true,"usages":[89,90]},
//! {"c":"release","dev":"<id>"}, {"c":"ping"}
//! ```
//! `usages` (grab) is optional and FROZEN byte-for-byte: absent = legacy (swallow
//! everything when swallow=true); present (even `[]`) = swallow ONLY those HID
//! usages (page-0x07 ids: 89 = Numpad1). When it is not a numeric array it
//! is ignored (= legacy). `key` events are ALWAYS emitted (listed or not);
//! only the blocking changes.
//! Reply to `ping`: `{"t":"pong","ts":…}` (additive; it was not part of the
//! initial contract but the daemon needs an answered keepalive).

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
    /// Additive (see header): reply to `{"c":"ping"}`.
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
    /// Parent-composite friendly name (`None` where the OS does not expose it).
    #[serde(rename = "parentName")]
    pub parent_name: Option<String>,
    /// MI_xx interface number (`None` when not applicable).
    #[serde(rename = "mi")]
    pub mi: Option<u32>,
    /// The same composite also exposes a mouse collection.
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

    /// One NDJSON line (no trailing `\n`).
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
        /// HID-usage allowlist (page-0x07 ids, e.g. 89 = Numpad1)
        /// to swallow. Absent = legacy (swallow everything when swallow=true).
        /// Present (even empty) = swallow ONLY those usages.
        /// A non-numeric-array value is ignored (= None, legacy).
        #[serde(default, deserialize_with = "de_usages_opt")]
        usages: Option<Vec<u32>>,
    },
    #[serde(rename = "release")]
    Release { dev: String },
    #[serde(rename = "ping")]
    Ping,
}

/// Tolerant deserializer for `usages`: absent/null/not-an-array/non-numeric
/// → `None` (legacy) instead of failing the whole command.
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
        // Explicit `null` = absent = legacy.
        Some(serde_json::Value::Null) => Ok(None),
        // Any other type (string, object…) is ignored.
        Some(_) => Ok(None),
    }
}

impl InCmd {
    /// Parses one stdin line. `None` = empty line; `Err` = invalid JSON
    /// (the caller logs it to stderr and stays alive).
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
        // No parent/mi/sibling: null/null/false (tolerant with the daemon).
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
        // swallow defaults to false.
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
        // With allowlist: swallow only those usages.
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true,"usages":[89,90]}"#) {
            Some(Ok(InCmd::Grab { dev, swallow, usages })) => {
                assert_eq!(dev, "d1");
                assert!(swallow);
                assert_eq!(usages, Some(vec![89, 90]));
            }
            other => panic!("grab con usages: {other:?}"),
        }
        // Present but empty = swallow NOTHING (empty Some, not legacy).
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true,"usages":[]}"#) {
            Some(Ok(InCmd::Grab { usages, .. })) => {
                assert_eq!(usages, Some(vec![]));
            }
            other => panic!("grab usages vacía: {other:?}"),
        }
        // Absent = legacy (None = swallow everything).
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true}"#) {
            Some(Ok(InCmd::Grab { usages, .. })) => assert_eq!(usages, None),
            other => panic!("grab sin usages: {other:?}"),
        }
        // `null` = absent = legacy.
        match InCmd::parse(r#"{"c":"grab","dev":"d1","swallow":true,"usages":null}"#) {
            Some(Ok(InCmd::Grab { usages, .. })) => assert_eq!(usages, None),
            other => panic!("grab usages null: {other:?}"),
        }
        // Not a numeric array → ignored (= legacy, not an error).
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
