//! Shared filesystem and repository helpers for xtask.

use std::fs;
use std::path::{Path, PathBuf};

/// Folder used by install.ps1 since 1.0. CEP identifies the extension by the
/// manifest id, not the folder name; keeping it lets `xtask install --uninstall`
/// remove installs made by the old PowerShell script.
pub const EXTENSION_FOLDER: &str = "Tony-Tools";

pub fn find_repo_root() -> Result<PathBuf, String> {
    let mut dir =
        std::env::current_dir().map_err(|e| format!("cannot read the current directory: {e}"))?;
    for _ in 0..10 {
        if dir.join("CSXS/manifest.xml").is_file() && dir.join("js/main.js").is_file() {
            return Ok(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    Err("run xtask from inside the Tony-Tools repository (CSXS/manifest.xml was not found)".into())
}

pub fn read_utf8(path: &Path) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))
}

pub fn workspace_version(root: &Path) -> Result<String, String> {
    let text = read_utf8(&root.join("Cargo.toml"))?;
    workspace_version_from_toml(&text)
        .ok_or_else(|| "Cargo.toml has no [workspace.package] version".to_string())
}

/// Extract `[workspace.package] version = "x"` without pulling in a TOML crate.
pub fn workspace_version_from_toml(text: &str) -> Option<String> {
    let mut in_section = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with('[') {
            in_section = line == "[workspace.package]";
            continue;
        }
        if !in_section || line.starts_with('#') {
            continue;
        }
        let Some(rest) = line.strip_prefix("version") else {
            continue;
        };
        let rest = rest.trim_start();
        let Some(rest) = rest.strip_prefix('=') else {
            continue;
        };
        return toml_string(rest.trim());
    }
    None
}

fn toml_string(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    let quote = bytes[0] as char;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let end = value[1..].find(quote)? + 1;
    Some(value[1..end].to_string())
}

pub fn platform_tag() -> String {
    let os = match std::env::consts::OS {
        "windows" => "win32".to_string(),
        "macos" => "darwin".to_string(),
        other => other.to_string(),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64".to_string(),
        "aarch64" => "arm64".to_string(),
        "x86" => "ia32".to_string(),
        other => other.to_string(),
    };
    format!("{os}-{arch}")
}

pub fn native_artifact_name() -> &'static str {
    if cfg!(windows) {
        "tony_core.dll"
    } else if cfg!(target_os = "macos") {
        "libtony_core.dylib"
    } else {
        "libtony_core.so"
    }
}

pub fn native_destination(root: &Path) -> PathBuf {
    root.join("native")
        .join(platform_tag())
        .join("tony_core.node")
}

pub fn runtime_dirs() -> &'static [&'static str] {
    &["CSXS", "css", "js", "jsx", "native"]
}

pub fn runtime_files() -> &'static [&'static str] {
    &["index.html", "LICENSE"]
}

/// Paths that must never reach the CEP payload.
pub fn is_forbidden_runtime(relative: &str) -> bool {
    let lower = relative.to_ascii_lowercase();
    for component in lower.split('/') {
        if matches!(
            component,
            "readme.md"
                | ".debug"
                | "dist"
                | "assets"
                | "crates"
                | "target"
                | "node_modules"
                | ".git"
                | "cargo.toml"
        ) {
            return true;
        }
        if component.ends_with(".ps1") || component.ends_with(".rs") {
            return true;
        }
        if component.starts_with("ref-") {
            return true;
        }
    }
    false
}

/// Recursively copy a directory, refusing symlinks so a package can never
/// smuggle in content from outside the repository.
pub fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    let meta =
        fs::symlink_metadata(src).map_err(|e| format!("cannot inspect {}: {e}", src.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!("refusing to copy symlink {}", src.display()));
    }
    if !meta.is_dir() {
        return Err(format!("{} is not a directory", src.display()));
    }
    fs::create_dir_all(dst).map_err(|e| format!("cannot create {}: {e}", dst.display()))?;
    let entries = fs::read_dir(src).map_err(|e| format!("cannot list {}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("cannot read an entry of {}: {e}", src.display()))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&from)
            .map_err(|e| format!("cannot inspect {}: {e}", from.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!("refusing to copy symlink {}", from.display()));
        }
        if meta.is_dir() {
            copy_tree(&from, &to)?;
        } else if meta.is_file() {
            fs::copy(&from, &to)
                .map_err(|e| format!("cannot copy {} to {}: {e}", from.display(), to.display()))?;
        }
    }
    Ok(())
}

/// Copy exactly the runtime allowlist into `dest_root` (which becomes the
/// extension root). `LICENSE` is copied when present.
pub fn copy_runtime_payload(root: &Path, dest_root: &Path) -> Result<(), String> {
    fs::create_dir_all(dest_root)
        .map_err(|e| format!("cannot create {}: {e}", dest_root.display()))?;
    for dir in runtime_dirs() {
        let source = root.join(dir);
        if !source.is_dir() {
            return Err(format!("missing runtime directory: {dir}"));
        }
        copy_tree(&source, &dest_root.join(dir))?;
    }
    for file in runtime_files() {
        let source = root.join(file);
        if !source.is_file() {
            return Err(format!("missing runtime file: {file}"));
        }
        fs::copy(&source, dest_root.join(file)).map_err(|e| format!("cannot copy {file}: {e}"))?;
    }
    Ok(())
}

/// Collect files below `dir` as slash-separated relative paths, sorted.
pub fn list_files(dir: &Path) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    collect_files(dir, dir, &mut out)?;
    out.sort();
    Ok(out)
}

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<String>) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("cannot list {}: {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("cannot read an entry of {}: {e}", dir.display()))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|e| format!("cannot inspect {}: {e}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!("refusing to package symlink {}", path.display()));
        }
        if meta.is_dir() {
            collect_files(root, &path, out)?;
        } else if meta.is_file() {
            let rel = path
                .strip_prefix(root)
                .map_err(|_| format!("{} escaped the staging root", path.display()))?;
            let rel = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push(rel);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_workspace_version_only_from_its_section() {
        let toml = "[package]\nversion = \"0.0.1\"\n\n[workspace.package]\nversion = \"1.2.0\"\n\n[dependencies]\nversion = \"9\"\n";
        assert_eq!(workspace_version_from_toml(toml).as_deref(), Some("1.2.0"));
    }

    #[test]
    fn rejects_missing_workspace_version() {
        assert_eq!(
            workspace_version_from_toml("[package]\nname = \"x\"\n"),
            None
        );
    }

    #[test]
    fn allowlist_rejects_development_files() {
        for path in [
            "README.md",
            "check.ps1",
            ".debug/foo",
            "assets/logo.png",
            "dist/x.zip",
            "crates/tony-core/src/lib.rs",
            "ref-home.html",
            "target/release/x",
            "native/win32-x64/tony_core.node",
        ] {
            let forbidden = is_forbidden_runtime(path);
            let expected = path != "native/win32-x64/tony_core.node";
            assert_eq!(forbidden, expected, "path {path}");
        }
    }

    #[test]
    fn platform_tag_has_os_and_arch() {
        let tag = platform_tag();
        assert!(tag.contains('-'), "tag {tag}");
        assert!(!tag.is_empty());
    }
}
