fn main() {
    // Only Windows has an .rc to compile; on other platforms it does nothing.
    #[cfg(windows)]
    {
        let _ = embed_resource::compile("app.rc", embed_resource::NONE);
    }
    // Exposes the canonical version (root package.json or env) for the UI.
    // CI/build.sh inject BUNDECK_VERSION; in dev the JSON is read.
    let ver = std::env::var("BUNDECK_VERSION").ok().or_else(|| {
        std::fs::read_to_string("../package.json")
            .ok()
            .and_then(|raw| {
                raw.split("\"version\"")
                    .nth(1)
                    .and_then(|rest| rest.split('"').nth(1).map(|s| s.to_string()))
            })
    });
    if let Some(v) = ver {
        println!("cargo:rustc-env=BUNDECK_VERSION={v}");
    }
    // Ed25519 pubkey to verify bundles: env wins, otherwise the committed
    // launcher/UPDATE_PUBKEY file (see scripts/gen-update-keys.mjs).
    let pubkey = std::env::var("BUNDECK_UPDATE_PUBKEY").ok().or_else(|| {
        std::fs::read_to_string("UPDATE_PUBKEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    });
    if let Some(k) = pubkey {
        println!("cargo:rustc-env=BUNDECK_UPDATE_PUBKEY={k}");
    }
}
