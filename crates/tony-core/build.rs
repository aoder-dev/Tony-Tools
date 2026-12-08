fn main() {
    napi_build::setup();

    cc::Build::new()
        .file("src/legacy_bootstrap.c")
        .warnings(true)
        .compile("tony_legacy_bootstrap");

    // The bootstrap has no Rust references; without an explicit symbol
    // reference the archive member (and its constructor) is dropped.
    let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target == "windows" {
        println!("cargo:rustc-link-arg=/INCLUDE:tony_legacy_bootstrap");
    } else {
        println!("cargo:rustc-link-arg=-Wl,-u,tony_legacy_bootstrap");
        if target == "linux" {
            println!("cargo:rustc-link-lib=dl");
        }
    }
}
