fn main() {
    println!("cargo::rerun-if-changed=setup.manifest");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("setup.manifest");
        println!("cargo::rustc-link-arg-bin=agent-chat-package=/MANIFEST:EMBED");
        println!(
            "cargo::rustc-link-arg-bin=agent-chat-package=/MANIFESTINPUT:{}",
            manifest.display()
        );
    }
}
