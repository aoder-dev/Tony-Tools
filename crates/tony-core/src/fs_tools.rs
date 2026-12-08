//! Preset scanning and media-cache cleaning.
//!
//! All filesystem work here is best-effort: an unreadable directory, a missing
//! OneDrive variable or a cache file locked by After Effects must never abort a
//! scan or panic. The panel renders the structured result, including warnings.

use crate::models::{CacheReport, PresetEntry, PresetScan};
use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// Deep enough for Adobe's preset trees, shallow enough to avoid pathological
/// junctions that are not reported as symlinks.
const MAX_DEPTH: usize = 12;
/// Keep IPC payloads bounded when a whole tree is unreadable.
const MAX_MESSAGES: usize = 50;

/// `%USERPROFILE%\Documents\Adobe` plus every OneDrive Documents\Adobe.
///
/// Windows environment lookups are case-insensitive; the separate OneDrive
/// variable names cover personal, consumer and commercial installations.
pub fn default_preset_roots() -> Vec<PathBuf> {
    let mut documents: Vec<PathBuf> = Vec::new();

    if let Some(profile) = env::var_os("USERPROFILE") {
        documents.push(PathBuf::from(profile).join("Documents"));
    } else if let Some(home) = env::var_os("HOME") {
        // Non-Windows fallback, useful for development and for the xtask tests.
        documents.push(PathBuf::from(home).join("Documents"));
    }

    for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Some(value) = env::var_os(var) {
            documents.push(PathBuf::from(value).join("Documents"));
        }
    }

    dedup_paths(documents.into_iter().map(|d| d.join("Adobe")).collect())
}

/// `%APPDATA%\Adobe\Common\Media Cache` and `Media Cache Files`.
pub fn default_cache_roots() -> Vec<PathBuf> {
    let Some(appdata) = env::var_os("APPDATA") else {
        return Vec::new();
    };
    let common = PathBuf::from(appdata).join("Adobe").join("Common");
    dedup_paths(vec![
        common.join("Media Cache"),
        common.join("Media Cache Files"),
    ])
}

/// Recursively collect `.ffx` presets below every `After Effects *` folder.
///
/// `roots` are Adobe document folders (what [`default_preset_roots`] returns).
/// An `After Effects *` folder passed directly is also accepted.
pub fn scan_presets(roots: &[PathBuf]) -> PresetScan {
    let requested = dedup_paths(roots.to_vec());
    let mut report = PresetScan {
        presets: Vec::new(),
        roots: Vec::new(),
        missing: Vec::new(),
        warnings: Vec::new(),
    };
    let mut messages = Messages::default();
    let mut ae_roots: Vec<PathBuf> = Vec::new();

    for root in &requested {
        let root = absolute(root);
        if !root.exists() {
            report.missing.push(root.to_string_lossy().into_owned());
            continue;
        }
        if !root.is_dir() {
            messages.push(format!("not a directory: {}", root.display()));
            continue;
        }

        if is_after_effects_dir_name(&root) {
            ae_roots.push(root);
            continue;
        }

        let entries = match fs::read_dir(&root) {
            Ok(entries) => entries,
            Err(err) => {
                messages.push(format!("cannot read {}: {}", root.display(), err));
                continue;
            }
        };

        let mut found_any = false;
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(err) => {
                    messages.push(format!(
                        "cannot read an entry in {}: {}",
                        root.display(),
                        err
                    ));
                    continue;
                }
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_after_effects_name(&name) {
                continue;
            }
            match entry.file_type() {
                Ok(file_type) if file_type.is_dir() && !file_type.is_symlink() => {}
                Ok(_) => continue,
                Err(err) => {
                    messages.push(format!(
                        "cannot inspect {}: {}",
                        entry.path().display(),
                        err
                    ));
                    continue;
                }
            }
            found_any = true;
            ae_roots.push(entry.path());
        }

        if !found_any {
            messages.push(format!(
                "no \"After Effects <version>\" folder in {}",
                root.display()
            ));
        }
    }

    ae_roots = dedup_paths(ae_roots);
    report.roots = ae_roots
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();

    let mut seen_files: HashSet<String> = HashSet::new();
    for root in &ae_roots {
        scan_preset_tree(root, &mut report.presets, &mut seen_files, &mut messages);
    }

    report.presets.sort_by(|a, b| {
        a.category
            .to_lowercase()
            .cmp(&b.category.to_lowercase())
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.path.cmp(&b.path))
    });
    report.warnings = messages.finish();
    report
}

/// Delete everything under the media cache roots.
///
/// `dry_run` counts what would be removed but leaves the filesystem untouched.
/// Locked/read-only files are reported as skipped so the panel can explain why
/// the cache did not shrink to zero.
pub fn clean_cache(roots: &[PathBuf], dry_run: bool) -> CacheReport {
    let requested = dedup_paths(roots.to_vec());
    let mut report = CacheReport {
        roots: requested
            .iter()
            .map(|p| absolute(p).to_string_lossy().into_owned())
            .collect(),
        found_files: 0,
        found_bytes: 0,
        deleted_files: 0,
        deleted_bytes: 0,
        skipped_files: 0,
        skipped_bytes: 0,
        errors: Vec::new(),
        dry_run,
    };
    let mut messages = Messages::default();

    for root in &requested {
        let root = absolute(root);
        if !root.exists() {
            messages.push(format!("missing cache root: {}", root.display()));
            continue;
        }
        if !root.is_dir() {
            messages.push(format!("cache root is not a directory: {}", root.display()));
            continue;
        }

        let mut directories: Vec<PathBuf> = Vec::new();
        let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
        while let Some((dir, depth)) = stack.pop() {
            if depth > 0 {
                directories.push(dir.clone());
            }
            let entries = match fs::read_dir(&dir) {
                Ok(entries) => entries,
                Err(err) => {
                    messages.push(format!("cannot read {}: {}", dir.display(), err));
                    continue;
                }
            };
            for entry in entries {
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(err) => {
                        messages.push(format!(
                            "cannot read an entry in {}: {}",
                            dir.display(),
                            err
                        ));
                        continue;
                    }
                };
                let file_type = match entry.file_type() {
                    Ok(file_type) => file_type,
                    Err(err) => {
                        messages.push(format!(
                            "cannot inspect {}: {}",
                            entry.path().display(),
                            err
                        ));
                        continue;
                    }
                };
                if file_type.is_symlink() {
                    continue;
                }
                let path = entry.path();
                if file_type.is_dir() {
                    if depth < MAX_DEPTH {
                        stack.push((path, depth + 1));
                    }
                    continue;
                }
                if !file_type.is_file() {
                    continue;
                }

                let metadata = match entry.metadata() {
                    Ok(metadata) => metadata,
                    Err(err) => {
                        messages.push(format!("cannot stat {}: {}", path.display(), err));
                        continue;
                    }
                };
                let len = metadata.len();
                report.found_files = report.found_files.saturating_add(1);
                add_bytes(&mut report.found_bytes, len);

                if dry_run {
                    continue;
                }
                if metadata.permissions().readonly() {
                    report.skipped_files = report.skipped_files.saturating_add(1);
                    add_bytes(&mut report.skipped_bytes, len);
                    messages.push(format!("read-only, left in place: {}", path.display()));
                    continue;
                }

                match fs::remove_file(&path) {
                    Ok(()) => {
                        report.deleted_files = report.deleted_files.saturating_add(1);
                        add_bytes(&mut report.deleted_bytes, len);
                    }
                    Err(err) => {
                        report.skipped_files = report.skipped_files.saturating_add(1);
                        add_bytes(&mut report.skipped_bytes, len);
                        messages.push(describe_io_error(&path, &err));
                    }
                }
            }
        }

        if !dry_run {
            // Deepest first: `remove_dir` only succeeds on empty directories, so
            // a directory holding a skipped file simply stays in place.
            directories.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
            directories.dedup();
            for dir in directories {
                let _ = fs::remove_dir(&dir);
            }
        }
    }

    report.errors = messages.finish();
    report
}

fn scan_preset_tree(
    root: &Path,
    out: &mut Vec<PresetEntry>,
    seen: &mut HashSet<String>,
    messages: &mut Messages,
) {
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(err) => {
                messages.push(format!("cannot read {}: {}", dir.display(), err));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(err) => {
                    messages.push(format!(
                        "cannot read an entry in {}: {}",
                        dir.display(),
                        err
                    ));
                    continue;
                }
            };
            let file_type = match entry.file_type() {
                Ok(file_type) => file_type,
                Err(err) => {
                    messages.push(format!(
                        "cannot inspect {}: {}",
                        entry.path().display(),
                        err
                    ));
                    continue;
                }
            };
            if file_type.is_symlink() {
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                if depth < MAX_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !file_type.is_file() || !has_ffx_extension(&path) {
                continue;
            }

            let name = path
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
                .filter(|stem| !stem.is_empty())
                .or_else(|| {
                    path.file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                })
                .unwrap_or_else(|| "(unnamed preset)".to_string());
            let category = category_for(&path, root);
            let absolute_path = absolute(&path);
            let key = path_key(&absolute_path);
            if !seen.insert(key) {
                continue;
            }
            out.push(PresetEntry {
                name,
                path: absolute_path.to_string_lossy().into_owned(),
                category,
            });
        }
    }
}

fn category_for(path: &Path, root: &Path) -> String {
    let relative = path.strip_prefix(root).unwrap_or(path);
    let mut components = relative.components();
    match components.next() {
        Some(Component::Normal(first)) if components.next().is_some() => {
            first.to_string_lossy().into_owned()
        }
        _ => "Uncategorized".to_string(),
    }
}

fn is_after_effects_dir_name(path: &Path) -> bool {
    path.file_name()
        .map(|name| is_after_effects_name(&name.to_string_lossy()))
        .unwrap_or(false)
}

fn is_after_effects_name(name: &str) -> bool {
    name == "After Effects" || name.starts_with("After Effects ")
}

fn has_ffx_extension(path: &Path) -> bool {
    path.extension()
        .map(|ext| ext.to_string_lossy().eq_ignore_ascii_case("ffx"))
        .unwrap_or(false)
}

fn absolute(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    {
        text.replace('/', "\\").to_lowercase()
    }
    #[cfg(not(windows))]
    {
        text.into_owned()
    }
}

fn dedup_paths(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for path in paths {
        if seen.insert(path_key(&path)) {
            out.push(path);
        }
    }
    out
}

fn add_bytes(total: &mut i64, len: u64) {
    *total = total.saturating_add(i64::try_from(len).unwrap_or(i64::MAX));
}

fn describe_io_error(path: &Path, err: &std::io::Error) -> String {
    match err.raw_os_error() {
        Some(32) | Some(33) => format!("in use by another process: {}", path.display()),
        _ if err.kind() == std::io::ErrorKind::PermissionDenied => {
            format!("permission denied: {}", path.display())
        }
        _ => format!("{}: {}", path.display(), err),
    }
}

/// Bounded message collector: a fully unreadable tree cannot produce an
/// unbounded payload, but the summary still says how much was hidden.
#[derive(Default)]
struct Messages {
    items: Vec<String>,
    overflow: usize,
}

impl Messages {
    fn push(&mut self, message: String) {
        if self.items.len() < MAX_MESSAGES {
            self.items.push(message);
        } else {
            self.overflow += 1;
        }
    }

    fn finish(mut self) -> Vec<String> {
        if self.overflow > 0 {
            self.items
                .push(format!("... and {} more message(s)", self.overflow));
        }
        self.items
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempTree(PathBuf);

    impl TempTree {
        fn new(tag: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock")
                .as_nanos();
            let path = env::temp_dir().join(format!(
                "tony_tools_fs_{}_{}_{}_{}",
                tag,
                std::process::id(),
                nanos,
                sequence
            ));
            fs::create_dir_all(&path).expect("temp root");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn file(&self, relative: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(relative);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).expect("parent directory");
            }
            fs::write(&path, bytes).expect("write fixture");
            path
        }
    }

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn scans_ffx_files_and_categories() {
        let tree = TempTree::new("presets");
        tree.file("adobe/After Effects 2024/Presets/Text/A.ffx", b"a");
        tree.file("adobe/After Effects 2024/Presets/Text/B.ffx", b"b");
        tree.file("adobe/After Effects 2024/Top.FFX", b"top");
        tree.file("adobe/After Effects 2024/notes.txt", b"ignored");
        tree.file("adobe/Not After/ignored.ffx", b"ignored");
        tree.file("elsewhere/other.ffx", b"ignored");

        let adobe = tree.path().join("adobe");
        let report = scan_presets(&[adobe.clone(), adobe]);

        assert_eq!(report.roots.len(), 1, "duplicate root must be deduped");
        assert_eq!(report.presets.len(), 3);
        assert!(report.missing.is_empty());
        let mut names: Vec<&str> = report.presets.iter().map(|p| p.name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, ["A", "B", "Top"]);

        let top = report
            .presets
            .iter()
            .find(|p| p.name == "Top")
            .expect("top preset");
        assert_eq!(top.category, "Uncategorized");
        let a = report
            .presets
            .iter()
            .find(|p| p.name == "A")
            .expect("A preset");
        assert_eq!(a.category, "Presets");
        assert!(a.path.ends_with("A.ffx"));
        assert!(Path::new(&a.path).is_absolute());
    }

    #[test]
    fn handles_unicode_names_and_missing_roots() {
        let tree = TempTree::new("unicode");
        tree.file("adobe/After Effects 2024/Été 日本語/クリップ.ffx", b"x");
        let missing = tree.path().join("does-not-exist");

        let report = scan_presets(&[missing.clone(), tree.path().join("adobe")]);

        assert_eq!(report.presets.len(), 1);
        assert_eq!(report.presets[0].name, "クリップ");
        assert_eq!(report.presets[0].category, "Été 日本語");
        assert_eq!(report.missing, vec![missing.to_string_lossy().into_owned()]);
    }

    #[test]
    fn accepts_after_effects_folder_as_root() {
        let tree = TempTree::new("direct-root");
        tree.file("After Effects 2025/Group/Preset.ffx", b"x");
        let report = scan_presets(&[tree.path().join("After Effects 2025")]);
        assert_eq!(report.presets.len(), 1);
        assert_eq!(report.presets[0].category, "Group");
    }

    #[test]
    fn empty_adobe_root_warns() {
        let tree = TempTree::new("no-ae");
        let adobe = tree.path().join("adobe");
        fs::create_dir_all(adobe.join("Photoshop")).expect("create");
        let report = scan_presets(&[adobe]);
        assert!(report.presets.is_empty());
        assert!(!report.warnings.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn skips_symlinked_directories() {
        use std::os::unix::fs::symlink;

        let tree = TempTree::new("symlink");
        let outside = tree.path().join("outside");
        fs::create_dir_all(&outside).expect("outside");
        fs::write(outside.join("Hidden.ffx"), b"x").expect("write");
        let ae = tree.path().join("adobe/After Effects 2024");
        fs::create_dir_all(&ae).expect("ae root");
        symlink(&outside, ae.join("Linked")).expect("symlink");

        let report = scan_presets(&[tree.path().join("adobe")]);
        assert!(report.presets.is_empty());
    }

    #[test]
    fn cache_dry_run_counts_without_deleting() {
        let tree = TempTree::new("cache-dry");
        tree.file("Media Cache/a.bin", b"12345");
        tree.file("Media Cache/Sub/b.bin", b"abc");
        let root = tree.path().join("Media Cache");

        let report = clean_cache(&[root.clone()], true);

        assert!(report.dry_run);
        assert_eq!(report.found_files, 2);
        assert_eq!(report.found_bytes, 8);
        assert_eq!(report.deleted_files, 0);
        assert_eq!(report.deleted_bytes, 0);
        assert!(root.join("a.bin").exists());
        assert!(root.join("Sub/b.bin").exists());
    }

    #[test]
    fn cache_clean_deletes_files_and_empty_directories() {
        let tree = TempTree::new("cache-clean");
        tree.file("Media Cache/a.bin", b"12345");
        tree.file("Media Cache/Sub/b.bin", b"abc");
        let root = tree.path().join("Media Cache");

        let report = clean_cache(&[root.clone()], false);

        assert_eq!(report.found_files, 2);
        assert_eq!(report.deleted_files, 2);
        assert_eq!(report.deleted_bytes, 8);
        assert_eq!(report.skipped_files, 0);
        assert!(!root.join("a.bin").exists());
        assert!(!root.join("Sub/b.bin").exists());
        assert!(root.exists(), "the root itself must survive");
        assert!(!root.join("Sub").exists(), "empty directory is removed");
    }

    #[cfg(unix)]
    #[test]
    fn cache_skips_read_only_files() {
        use std::os::unix::fs::PermissionsExt;

        let tree = TempTree::new("cache-readonly");
        let locked = tree.file("Media Cache/locked.bin", b"abcd");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o444)).expect("chmod");
        let root = tree.path().join("Media Cache");

        let report = clean_cache(&[root], false);

        assert_eq!(report.found_files, 1);
        assert_eq!(report.deleted_files, 0);
        assert_eq!(report.skipped_files, 1);
        assert_eq!(report.skipped_bytes, 4);
        assert!(locked.exists());
        assert!(!report.errors.is_empty());
    }

    #[test]
    fn missing_cache_root_is_reported() {
        let tree = TempTree::new("cache-missing");
        let missing = tree.path().join("no-cache");
        let report = clean_cache(&[missing.clone()], true);
        assert_eq!(report.found_files, 0);
        assert!(report
            .errors
            .iter()
            .any(|message| message.contains("missing cache root")));
        assert!(report.roots.iter().any(|root| root.contains("no-cache")));
    }

    #[test]
    fn duplicate_cache_roots_are_scanned_once() {
        let tree = TempTree::new("cache-dup");
        tree.file("Media Cache/only.bin", b"x");
        let root = tree.path().join("Media Cache");
        let report = clean_cache(&[root.clone(), root], true);
        assert_eq!(report.found_files, 1);
        assert_eq!(report.roots.len(), 1);
    }

    #[test]
    fn message_limit_is_bounded() {
        let mut messages = Messages::default();
        for i in 0..(MAX_MESSAGES + 7) {
            messages.push(format!("message {i}"));
        }
        let out = messages.finish();
        assert_eq!(out.len(), MAX_MESSAGES + 1);
        assert!(out.last().map(|m| m.contains("7 more")).unwrap_or(false));
    }

    #[test]
    fn extension_matching_is_case_insensitive() {
        assert!(has_ffx_extension(Path::new("x.ffx")));
        assert!(has_ffx_extension(Path::new("x.FFX")));
        assert!(!has_ffx_extension(Path::new("x.ffxx")));
        assert!(!has_ffx_extension(Path::new("ffx")));
    }
}
