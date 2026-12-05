fn main() {
    #[cfg(all(windows, feature = "winui"))]
    windows_reactor_setup::as_self_contained();

    println!("cargo::rerun-if-changed=src/windows/app.manifest");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/windows/app.manifest");
        println!("cargo::rustc-link-arg-bin=agent-chat=/MANIFEST:EMBED");
        println!(
            "cargo::rustc-link-arg-bin=agent-chat=/MANIFESTINPUT:{}",
            manifest.display()
        );
    }
}
