//! Fallback for unsupported OSes: empty list, failed grabs, always alive.
//! In practice `create_backend` only reaches here outside
//! Linux/Windows/macOS.

use super::{Backend, DeviceInfo, KeyEvent};

#[derive(Debug, Default)]
pub struct StubBackend;

impl StubBackend {
    pub fn new() -> Self {
        Self
    }
}

impl Backend for StubBackend {
    fn list(&mut self) -> Vec<DeviceInfo> {
        Vec::new()
    }
    fn grab(&mut self, _dev: &str, _swallow: bool, _usages: Option<Vec<u32>>) -> bool {
        false
    }
    fn release(&mut self, _dev: &str) {}
    fn release_all(&mut self) {}
    fn poll(&mut self) -> Vec<KeyEvent> {
        Vec::new()
    }
}
