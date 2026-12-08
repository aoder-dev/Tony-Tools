//! `cargo xtask install`: copy the runtime payload into the user's CEP
//! extensions folder and enable PlayerDebugMode where the CSXS keys exist.

use std::fs;
use std::path::{Path, PathBuf};

use crate::util;

pub fn target_dir() -> Result<PathBuf, String> {
    if cfg!(windows) {
        let appdata = std::env::var_os("APPDATA")
            .ok_or("APPDATA is not set; cannot locate the CEP extensions folder")?;
        Ok(PathBuf::from(appdata)
            .join("Adobe")
            .join("CEP")
            .join("extensions")
            .join(util::EXTENSION_FOLDER))
    } else if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME").ok_or("HOME is not set; cannot locate ~/Library")?;
        Ok(PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("Adobe")
            .join("CEP")
            .join("extensions")
            .join(util::EXTENSION_FOLDER))
    } else {
        Err("CEP extensions are only installed on Windows and macOS; use `cargo xtask package` here".into())
    }
}

pub fn run(root: &Path, repair: bool, uninstall: bool, silent: bool) -> Result<(), String> {
    if repair && uninstall {
        return Err("--repair and --uninstall cannot be combined".into());
    }
    let target = target_dir()?;
    if target.file_name().and_then(|name| name.to_str()) != Some(util::EXTENSION_FOLDER) {
        return Err("refusing to touch an unexpected CEP extension folder".into());
    }

    let say = |message: String| {
        if !silent {
            println!("{message}");
        }
    };

    if uninstall {
        match fs::symlink_metadata(&target) {
            Ok(meta) if meta.file_type().is_symlink() => {
                fs::remove_file(&target)
                    .map_err(|e| format!("cannot remove symlink {}: {e}", target.display()))?;
                say(format!("Removed {}", target.display()));
            }
            Ok(meta) if meta.is_dir() => {
                fs::remove_dir_all(&target)
                    .map_err(|e| format!("cannot remove {}: {e}", target.display()))?;
                say(format!("Removed {}", target.display()));
            }
            Ok(_) => return Err(format!("{} is not a directory", target.display())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                say(format!(
                    "Nothing to remove: {} does not exist.",
                    target.display()
                ));
            }
            Err(error) => return Err(format!("cannot inspect {}: {error}", target.display())),
        }
        say("PlayerDebugMode was left unchanged.".into());
        return Ok(());
    }

    if !util::native_destination(root).is_file() {
        return Err(
            "the native core is missing; run `cargo xtask native` before installing".into(),
        );
    }
    for dir in util::runtime_dirs() {
        if !root.join(dir).is_dir() {
            return Err(format!("missing runtime directory: {dir}"));
        }
    }

    fs::create_dir_all(&target).map_err(|e| format!("cannot create {}: {e}", target.display()))?;
    if repair {
        for dir in util::runtime_dirs() {
            let dest = target.join(dir);
            if dest.exists() {
                fs::remove_dir_all(&dest)
                    .map_err(|e| format!("cannot remove {}: {e}", dest.display()))?;
            }
        }
    }
    util::copy_runtime_payload(root, &target)?;
    say(format!("Installed to {}", target.display()));

    configure_debug_mode(silent)?;

    say(String::new());
    say("Next steps:".into());
    say("  1. Restart After Effects.".into());
    say("  2. Open Window > Extensions > Tony's Tools.".into());
    say("  3. Check the status bar: it should read AE <version> // ONLINE.".into());
    say("  4. Open Settings > Run Self-Test to confirm the native core and host functions.".into());
    say(String::new());
    say("Remove the panel with: cargo xtask install --uninstall".into());
    Ok(())
}

#[cfg(windows)]
fn configure_debug_mode(silent: bool) -> Result<(), String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let mut configured = Vec::new();
    for runtime in ["CSXS.9", "CSXS.10", "CSXS.11"] {
        let path = format!("Software\\Adobe\\{runtime}");
        // Match install.ps1: only touch keys that already exist, never create
        // CSXS keys for runtimes the user does not have.
        if let Ok(key) = hkcu.open_subkey(&path) {
            key.set_value("PlayerDebugMode", &"1")
                .map_err(|e| format!("cannot set PlayerDebugMode in {path}: {e}"))?;
            configured.push(runtime);
        }
    }
    if silent {
        return Ok(());
    }
    if configured.is_empty() {
        println!("No CSXS.9/10/11 registry keys found. Start After Effects once, then run `cargo xtask install --repair`.");
    } else {
        println!("PlayerDebugMode=1 set for: {}", configured.join(", "));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn configure_debug_mode(silent: bool) -> Result<(), String> {
    let mut configured = Vec::new();
    for version in [9, 10, 11] {
        let domain = format!("com.adobe.CSXS.{version}");
        let status = std::process::Command::new("defaults")
            .args(["write", &domain, "PlayerDebugMode", "1"])
            .status()
            .map_err(|e| format!("could not run defaults for {domain}: {e}"))?;
        if status.success() {
            configured.push(domain);
        }
    }
    if !silent && !configured.is_empty() {
        println!("PlayerDebugMode=1 set for: {}", configured.join(", "));
    }
    Ok(())
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn configure_debug_mode(_silent: bool) -> Result<(), String> {
    Ok(())
}
