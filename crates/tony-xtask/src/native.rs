//! `cargo xtask native`: build the napi cdylib and place it where the panel
//! loader expects it.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::util;

pub fn build(root: &Path, silent: bool) -> Result<PathBuf, String> {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_string());
    if !silent {
        println!("Building tony-core (release)...");
    }
    let status = Command::new(&cargo)
        .args(["build", "-p", "tony-core", "--release"])
        .current_dir(root)
        .status()
        .map_err(|e| format!("could not run {cargo}: {e}"))?;
    if !status.success() {
        return Err(format!(
            "cargo build -p tony-core --release failed ({status})"
        ));
    }

    let target_dir = match std::env::var_os("CARGO_TARGET_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => root.join("target"),
    };
    let artifact = target_dir
        .join("release")
        .join(util::native_artifact_name());
    if !artifact.is_file() {
        return Err(format!(
            "native artifact is missing: {} (did the crate build as a cdylib?)",
            artifact.display()
        ));
    }

    let destination = util::native_destination(root);
    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
    }
    fs::copy(&artifact, &destination).map_err(|e| {
        format!(
            "cannot copy {} to {}: {e}",
            artifact.display(),
            destination.display()
        )
    })?;
    let size = fs::metadata(&destination)
        .map(|m| m.len())
        .map_err(|e| format!("cannot stat {}: {e}", destination.display()))?;
    if !silent {
        println!("Native core: {} ({} bytes)", destination.display(), size);
    }
    Ok(destination)
}
