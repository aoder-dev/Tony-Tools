//! `cargo xtask package`: stage the CEP runtime allowlist and produce a zip
//! (optionally a signed .zxp).

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::native;
use crate::util;

#[derive(Default)]
pub struct Options {
    pub no_build: bool,
    pub sign: bool,
    pub cert: Option<PathBuf>,
    pub password_env: Option<String>,
    pub zxp_tool: Option<PathBuf>,
    pub output: Option<PathBuf>,
}

pub fn run(root: &Path, options: &Options) -> Result<(), String> {
    let native_binary = util::native_destination(root);
    if options.no_build {
        if !native_binary.is_file() {
            return Err(format!(
                "{} is missing; run `cargo xtask native` first or omit --no-build",
                native_binary.display()
            ));
        }
    } else {
        native::build(root, false)?;
    }
    if !native_binary.is_file() {
        return Err(format!(
            "native core was not produced at {}",
            native_binary.display()
        ));
    }

    let version = util::workspace_version(root)?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let stage_root =
        std::env::temp_dir().join(format!("tony-tools-package-{}-{stamp}", std::process::id()));
    let extension_root = stage_root.join(util::EXTENSION_FOLDER);
    let result = (|| -> Result<(), String> {
        fs::create_dir_all(&extension_root)
            .map_err(|e| format!("cannot create {}: {e}", extension_root.display()))?;
        util::copy_runtime_payload(root, &extension_root)?;

        let files = util::list_files(&extension_root)?;
        let required = [
            "CSXS/manifest.xml",
            "index.html",
            "css/styles.css",
            "js/CSInterface.js",
            "js/main.js",
            "jsx/host.jsx",
        ];
        for entry in required {
            if !files.iter().any(|file| file == entry) {
                return Err(format!("payload is missing {entry}"));
            }
        }
        let native_rel = format!("native/{}/tony_core.node", util::platform_tag());
        if !files.iter().any(|file| file == &native_rel) {
            return Err(format!("payload is missing {native_rel}"));
        }
        let forbidden: Vec<&String> = files
            .iter()
            .filter(|file| util::is_forbidden_runtime(file))
            .collect();
        if !forbidden.is_empty() {
            return Err(format!(
                "payload contains non-runtime files: {}",
                forbidden
                    .iter()
                    .map(|file| file.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }

        let output_dir = match &options.output {
            Some(dir) if dir.is_absolute() => dir.clone(),
            Some(dir) => root.join(dir),
            None => root.join("dist"),
        };
        fs::create_dir_all(&output_dir)
            .map_err(|e| format!("cannot create {}: {e}", output_dir.display()))?;

        if options.sign {
            sign(&extension_root, &output_dir, &version, options)?;
        } else {
            let zip_path = output_dir.join(format!("Tony-Tools-{version}.zip"));
            write_zip(&extension_root, &zip_path)?;
            let size = fs::metadata(&zip_path)
                .map(|m| m.len())
                .map_err(|e| format!("cannot stat {}: {e}", zip_path.display()))?;
            let entries = util::list_files(&extension_root)?.len();
            println!("Created {}", zip_path.display());
            println!("Version: {version}");
            println!("Entries: {entries} ({:.1} KB)", size as f64 / 1024.0);
        }
        Ok(())
    })();

    let _ = fs::remove_dir_all(&stage_root);
    result
}

fn write_zip(extension_root: &Path, zip_path: &Path) -> Result<(), String> {
    let file =
        File::create(zip_path).map_err(|e| format!("cannot create {}: {e}", zip_path.display()))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    let files = util::list_files(extension_root)?;
    for relative in &files {
        let path = extension_root.join(relative);
        let bytes = fs::read(&path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
        let name = format!("{}/{relative}", util::EXTENSION_FOLDER);
        writer
            .start_file(name, options)
            .map_err(|e| format!("cannot add {relative} to the zip: {e}"))?;
        writer
            .write_all(&bytes)
            .map_err(|e| format!("cannot write {relative} into the zip: {e}"))?;
    }
    writer
        .finish()
        .map_err(|e| format!("cannot finish {}: {e}", zip_path.display()))?;

    // Verify the archive re-opens and still contains the payload.
    let file =
        File::open(zip_path).map_err(|e| format!("cannot reopen {}: {e}", zip_path.display()))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("zip verification failed: {e}"))?;
    let mut names = Vec::new();
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|e| format!("zip entry {index} is unreadable: {e}"))?;
        names.push(entry.name().to_string());
    }
    for required in [
        "CSXS/manifest.xml",
        "index.html",
        "js/main.js",
        "jsx/host.jsx",
    ] {
        let expected = format!("{}/{required}", util::EXTENSION_FOLDER);
        if !names.iter().any(|name| name == &expected) {
            return Err(format!("archive is missing {expected}"));
        }
    }
    let forbidden: Vec<&String> = names
        .iter()
        .filter(|name| util::is_forbidden_runtime(name))
        .collect();
    if !forbidden.is_empty() {
        return Err(format!(
            "archive contains non-runtime files: {}",
            forbidden
                .iter()
                .map(|name| name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    Ok(())
}

fn sign(
    extension_root: &Path,
    output_dir: &Path,
    version: &str,
    options: &Options,
) -> Result<(), String> {
    let cert = options
        .cert
        .as_ref()
        .ok_or("--sign requires --cert <path-to-p12>")?;
    if !cert.is_file() {
        return Err(format!("certificate not found: {}", cert.display()));
    }
    let password_env = options
        .password_env
        .as_deref()
        .unwrap_or("TONY_CERT_PASSWORD");
    let password = std::env::var(password_env)
        .map_err(|_| format!("--sign requires the certificate password in ${password_env}"))?;
    if password.is_empty() {
        return Err(format!("${password_env} is empty"));
    }

    let tool = find_zxp_tool(options.zxp_tool.as_deref())?;
    let zxp_path = output_dir.join(format!("Tony-Tools-{version}.zxp"));
    let status = Command::new(&tool)
        .arg("-sign")
        .arg(extension_root)
        .arg(&zxp_path)
        .arg(cert)
        .arg(&password)
        .status()
        .map_err(|e| format!("could not run ZXPSignCmd: {e}"))?;
    if !status.success() {
        return Err(format!("ZXPSignCmd -sign failed ({status})"));
    }
    let verify = Command::new(&tool)
        .arg("-verify")
        .arg(&zxp_path)
        .status()
        .map_err(|e| format!("could not run ZXPSignCmd -verify: {e}"))?;
    if !verify.success() {
        return Err(format!("ZXPSignCmd -verify failed ({verify})"));
    }
    let size = fs::metadata(&zxp_path)
        .map(|m| m.len())
        .map_err(|e| format!("cannot stat {}: {e}", zxp_path.display()))?;
    println!("Created {}", zxp_path.display());
    println!("Version: {version}");
    println!("Signed package: {:.1} KB", size as f64 / 1024.0);
    Ok(())
}

fn find_zxp_tool(explicit: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(path) = explicit {
        if !path.is_file() {
            return Err(format!("ZXPSignCmd not found: {}", path.display()));
        }
        return Ok(path.to_path_buf());
    }
    if let Some(path) = std::env::var_os("ZXPSIGNCMD_PATH") {
        let path = PathBuf::from(path);
        if !path.is_file() {
            return Err(format!(
                "ZXPSIGNCMD_PATH points to a missing file: {}",
                path.display()
            ));
        }
        return Ok(path);
    }
    let names: &[&str] = if cfg!(windows) {
        &["ZXPSignCmd.exe"]
    } else {
        &["ZXPSignCmd"]
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            for name in names {
                let candidate = dir.join(name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err(
        "ZXPSignCmd was not found. Pass --zxp <path>, set ZXPSIGNCMD_PATH, or add it to PATH."
            .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_development_payload_paths() {
        for path in [
            "README.md",
            "install.ps1",
            ".debug/x",
            "assets/x.png",
            "ref-home.html",
            "crates/x.rs",
            "Cargo.toml",
        ] {
            assert!(util::is_forbidden_runtime(path), "{path}");
        }
    }

    #[test]
    fn accepts_runtime_payload_paths() {
        for path in [
            "CSXS/manifest.xml",
            "index.html",
            "css/styles.css",
            "js/main.js",
            "jsx/host.jsx",
            "native/win32-x64/tony_core.node",
            "LICENSE",
        ] {
            assert!(!util::is_forbidden_runtime(path), "{path}");
        }
    }
}
