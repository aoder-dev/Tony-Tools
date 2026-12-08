//! Port of check.ps1's seven static checks, plus the Cargo version check.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use quick_xml::events::Event;

use crate::util;

#[derive(Default, Debug)]
struct ManifestInfo {
    parsed: bool,
    has_manifest: bool,
    bundle_version: Option<String>,
    extension_id: Option<String>,
    extension_version: Option<String>,
}

pub fn run(root: &Path) -> Result<bool, String> {
    let html = util::read_utf8(&root.join("index.html"))?;
    let js = util::read_utf8(&root.join("js/main.js"))?;
    let jsx = util::read_utf8(&root.join("jsx/host.jsx"))?;
    let manifest_text = util::read_utf8(&root.join("CSXS/manifest.xml"))?;

    let mut failures = 0usize;
    let ok = |message: String| println!("OK:   {message}");
    let fail = |message: String, failures: &mut usize| {
        *failures += 1;
        println!("FAIL: {message}");
    };

    // 1. Manifest.
    let manifest = match parse_manifest(&manifest_text) {
        Ok(info) => info,
        Err(error) => {
            fail(format!("manifest does not parse: {error}"), &mut failures);
            ManifestInfo::default()
        }
    };
    if manifest.parsed {
        if !manifest.has_manifest {
            fail(
                "manifest has no ExtensionManifest root".into(),
                &mut failures,
            );
        } else if manifest.extension_id.as_deref().unwrap_or("").is_empty() {
            fail("manifest has no extension id".into(), &mut failures);
        } else {
            ok(format!(
                "manifest parses (extension={})",
                manifest.extension_id.as_deref().unwrap_or("")
            ));
        }
    }

    // 2. Version consistency across the panel files (check.ps1's four-way check).
    let panel_version = extract_panel_version(&js);
    if panel_version.is_none() {
        fail(
            "js/main.js has no PANEL_VERSION constant".into(),
            &mut failures,
        );
    }
    let html_version = extract_data_version(&html);
    if html_version.is_none() {
        fail(
            "index.html has no data-version on the version element".into(),
            &mut failures,
        );
    }
    match (&manifest.bundle_version, &manifest.extension_version) {
        (Some(_), Some(_)) => {}
        _ => fail(
            "manifest is missing ExtensionBundleVersion or Extension.Version".into(),
            &mut failures,
        ),
    }
    if let (Some(bundle), Some(extension), Some(panel), Some(html_version)) = (
        manifest.bundle_version.as_deref(),
        manifest.extension_version.as_deref(),
        panel_version.as_deref(),
        html_version.as_deref(),
    ) {
        let versions = [bundle, extension, panel, html_version];
        if versions.iter().all(|v| *v == versions[0]) {
            ok(format!(
                "version consistent ({} in manifest, main.js and index.html)",
                versions[0]
            ));
        } else {
            fail(
                format!(
                    "version mismatch: manifest bundle={bundle}, manifest extension={extension}, main.js={panel}, index.html={html_version}"
                ),
                &mut failures,
            );
        }
    }
    if let Some(html_version) = html_version.as_deref() {
        if !html.contains(&format!("v{html_version}")) {
            fail(
                format!("index.html does not display v{html_version}"),
                &mut failures,
            );
        }
    }

    // 3. Duplicate ids.
    let html_ids = extract_ids(&html);
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for id in &html_ids {
        *counts.entry(id.as_str()).or_insert(0) += 1;
    }
    let mut duplicates: Vec<&str> = counts
        .iter()
        .filter(|(_, count)| **count > 1)
        .map(|(id, _)| *id)
        .collect();
    duplicates.sort_unstable();
    if duplicates.is_empty() {
        ok(format!("element ids unique ({} ids)", html_ids.len()));
    } else {
        fail(
            format!("duplicate element ids: {}", duplicates.join(", ")),
            &mut failures,
        );
    }

    // 4. Every id referenced from main.js exists in index.html.
    let mut id_refs: BTreeSet<String> = BTreeSet::new();
    id_refs.extend(quoted_call_args(&js, "$id("));
    id_refs.extend(quoted_call_args(&js, "getElementById("));
    let id_set: BTreeSet<&str> = html_ids.iter().map(String::as_str).collect();
    let missing: Vec<&str> = id_refs
        .iter()
        .filter(|id| !id_set.contains(id.as_str()))
        .map(String::as_str)
        .collect();
    if missing.is_empty() {
        ok(format!(
            "element ids OK ({} call sites resolved)",
            id_refs.len()
        ));
    } else {
        fail(
            format!(
                "ids referenced from main.js but missing in index.html: {}",
                missing.join(", ")
            ),
            &mut failures,
        );
    }

    // 5. data-tab -> page-* mapping, both directions.
    let tabs = extract_attribute_values(&html, "data-tab");
    let tab_set: BTreeSet<&str> = tabs.iter().map(String::as_str).collect();
    let page_ids: BTreeSet<&str> = html_ids
        .iter()
        .filter_map(|id| id.strip_prefix("page-"))
        .collect();
    let mut tab_problems = Vec::new();
    for tab in &tab_set {
        if !page_ids.contains(tab) {
            tab_problems.push(format!("tab '{tab}' has no page-{tab}"));
        }
    }
    for page in &page_ids {
        if !tab_set.contains(page) {
            tab_problems.push(format!("page-{page} has no data-tab"));
        }
    }
    if tab_problems.is_empty() {
        ok(format!("tab/page mapping OK ({} tabs)", tab_set.len()));
    } else {
        fail(tab_problems.join("; "), &mut failures);
    }

    // 6. Host functions called from main.js are defined exactly once.
    let mut host_calls = quoted_identifier_args(&js, "callHost(");
    host_calls.extend(quoted_identifier_args(&js, "evalScript("));
    // The Rust-core bridge evaluates host applicators through a thin helper. If
    // it is present, it is still a host call and must resolve in host.jsx.
    host_calls.extend(quoted_identifier_args(&js, "evalHost("));
    host_calls.extend(quoted_identifier_args(&js, "hostEval("));
    // The native bridge runs applicators through `flow.host("fn(...")`.
    host_calls.extend(quoted_identifier_args(&js, "flow.host("));
    let host_calls: BTreeSet<String> = host_calls.into_iter().collect();
    if host_calls.is_empty() {
        fail("no host calls parsed from js/main.js".into(), &mut failures);
    }
    let mut definitions: HashMap<String, usize> = HashMap::new();
    for function in host_definitions(&jsx) {
        *definitions.entry(function).or_insert(0) += 1;
    }
    let mut host_problems = Vec::new();
    for function in &host_calls {
        let count = definitions.get(function).copied().unwrap_or(0);
        if count != 1 {
            host_problems.push(format!(
                "host function {function} is defined {count} times (expected 1)"
            ));
        }
    }
    if host_problems.is_empty() {
        ok(format!(
            "host functions called from main.js are defined once ({} functions)",
            host_calls.len()
        ));
    } else {
        for problem in host_problems {
            fail(problem, &mut failures);
        }
    }
    let mut duplicates: Vec<(&String, &usize)> = definitions
        .iter()
        .filter(|(_, count)| **count > 1)
        .collect();
    duplicates.sort_by(|a, b| a.0.cmp(b.0));
    if duplicates.is_empty() {
        ok(format!(
            "no duplicate host function definitions ({} functions)",
            definitions.len()
        ));
    } else {
        fail(
            format!(
                "host functions defined more than once: {}",
                duplicates
                    .iter()
                    .map(|(name, _)| name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
            &mut failures,
        );
    }

    // 7. Balance with comments, strings and regex literals stripped.
    for (name, text) in [("host.jsx", jsx.as_str()), ("main.js", js.as_str())] {
        let b = balance(text);
        if b.ob == b.cb && b.op == b.cp {
            ok(format!(
                "{name} balanced (braces {}/{}, parens {}/{})",
                b.ob, b.cb, b.op, b.cp
            ));
        } else {
            fail(
                format!(
                    "{name} UNBALANCED (braces {}/{}, parens {}/{})",
                    b.ob, b.cb, b.op, b.cp
                ),
                &mut failures,
            );
        }
    }

    // 8. Cargo workspace version: the single source the native core reports.
    match util::workspace_version(root) {
        Ok(cargo_version) => {
            let manifest_version = manifest.bundle_version.as_deref().unwrap_or("");
            if cargo_version == manifest_version {
                ok(format!(
                    "Cargo workspace version matches the manifest ({cargo_version})"
                ));
            } else {
                fail(
                    format!(
                        "Cargo workspace version {cargo_version} does not match manifest {manifest_version}"
                    ),
                    &mut failures,
                );
            }
            let core_manifest = root.join("crates/tony-core/Cargo.toml");
            match util::read_utf8(&core_manifest) {
                Ok(text) if text.contains("version.workspace = true") => {
                    ok("tony-core inherits the workspace version".into());
                }
                Ok(_) => fail(
                    "crates/tony-core/Cargo.toml does not inherit the workspace version".into(),
                    &mut failures,
                ),
                Err(error) => fail(error, &mut failures),
            }
        }
        Err(error) => fail(
            format!("Cargo workspace version check failed: {error}"),
            &mut failures,
        ),
    }

    println!();
    if failures > 0 {
        println!("{failures} check(s) failed.");
        Ok(false)
    } else {
        println!("All checks passed.");
        Ok(true)
    }
}

fn parse_manifest(xml: &str) -> Result<ManifestInfo, String> {
    let mut reader = quick_xml::Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut info = ManifestInfo {
        parsed: true,
        ..ManifestInfo::default()
    };
    let mut in_extension_list = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(event)) => {
                let local = event.name().local_name();
                let local: &[u8] = local.as_ref();
                if local == b"ExtensionManifest" {
                    info.has_manifest = true;
                    info.bundle_version = attribute(&event, "ExtensionBundleVersion")?;
                } else if local == b"ExtensionList" {
                    in_extension_list = true;
                } else if local == b"Extension" && in_extension_list {
                    info.extension_id = attribute(&event, "Id")?;
                    info.extension_version = attribute(&event, "Version")?;
                }
            }
            Ok(Event::Empty(event)) => {
                let local = event.name().local_name();
                let local: &[u8] = local.as_ref();
                if local == b"ExtensionManifest" {
                    info.has_manifest = true;
                    info.bundle_version = attribute(&event, "ExtensionBundleVersion")?;
                } else if local == b"Extension" && in_extension_list {
                    info.extension_id = attribute(&event, "Id")?;
                    info.extension_version = attribute(&event, "Version")?;
                }
            }
            Ok(Event::End(event)) => {
                if event.name().local_name().as_ref() == b"ExtensionList" {
                    in_extension_list = false;
                }
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(error) => return Err(format!("{error} (near byte {})", reader.buffer_position())),
        }
    }
    Ok(info)
}

fn attribute(
    event: &quick_xml::events::BytesStart<'_>,
    name: &str,
) -> Result<Option<String>, String> {
    for attr in event.attributes().flatten() {
        if attr.key.local_name().as_ref() == name.as_bytes() {
            let value = attr
                .unescape_value()
                .map_err(|e| format!("attribute {name} is not valid XML text: {e}"))?;
            return Ok(Some(value.into_owned()));
        }
    }
    Ok(None)
}

/// `PANEL_VERSION = "x"`
pub fn extract_panel_version(js: &str) -> Option<String> {
    let index = js.find("PANEL_VERSION")?;
    let rest = &js[index + "PANEL_VERSION".len()..];
    let equals = rest.find('=')?;
    let rest = rest[equals + 1..].trim_start();
    js_string(rest)
}

/// `data-version="x"`
pub fn extract_data_version(html: &str) -> Option<String> {
    extract_attribute_values(html, "data-version")
        .into_iter()
        .next()
}

fn js_string(text: &str) -> Option<String> {
    let mut chars = text.chars();
    let quote = chars.next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let mut out = String::new();
    let mut escaped = false;
    for ch in chars {
        if escaped {
            out.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == quote {
            return Some(out);
        } else {
            out.push(ch);
        }
    }
    None
}

/// Attribute values for `name="..."` (or single quotes), ignoring `data-id`.
pub fn extract_attribute_values(html: &str, name: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(found) = html[from..].find(name) {
        let start = from + found;
        let after_name = &html[start + name.len()..];
        let Some(rest) = after_name.strip_prefix('=') else {
            from = start + name.len();
            continue;
        };
        let rest = rest.trim_start();
        let Some(quote) = rest.chars().next() else {
            break;
        };
        if quote != '"' && quote != '\'' {
            from = start + name.len();
            continue;
        }
        let value_start = start + name.len() + 1 + (after_name.len() - rest.len());
        let value_text = &html[value_start..];
        if let Some(end) = value_text.find(quote) {
            out.push(value_text[..end].to_string());
            from = value_start + 1 + end;
        } else {
            break;
        }
    }
    out
}

pub fn extract_ids(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(found) = html[from..].find("id=") {
        let start = from + found;
        // Only count a real `id` attribute, not `data-id` or `grid-id`.
        let before = html[..start].chars().next_back();
        if !matches!(before, Some(c) if c.is_whitespace() || c == '<' || c == '/') {
            from = start + 3;
            continue;
        }
        let rest = html[start + 3..].trim_start();
        let Some(quote) = rest.chars().next() else {
            break;
        };
        if quote != '"' && quote != '\'' {
            from = start + 3;
            continue;
        }
        let value_start = html.len() - rest.len() + 1;
        let value_text = &html[value_start..];
        if let Some(end) = value_text.find(quote) {
            out.push(value_text[..end].to_string());
            from = value_start + end + 1;
        } else {
            break;
        }
    }
    out
}

/// Arguments of `needle("...")` calls, e.g. `$id(`.
pub fn quoted_call_args(text: &str, needle: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(found) = text[from..].find(needle) {
        let start = from + found + needle.len();
        let rest = text[start..].trim_start();
        let Some(quote) = rest.chars().next() else {
            break;
        };
        if quote != '"' && quote != '\'' {
            from = start;
            continue;
        }
        let value_text = &rest[1..];
        if let Some(end) = value_text.find(quote) {
            // Only a literal argument: `$id("page-" + tab)` is built at runtime
            // and must not be reported as a missing id.
            let after = &value_text[end + 1..];
            if !after.trim_start().starts_with(')') {
                from = start + 1 + end + 1;
                continue;
            }
            out.push(value_text[..end].to_string());
            from = start + 1 + end + 1;
        } else {
            break;
        }
    }
    out
}

/// First identifier argument of `needle("name"` calls, e.g. `callHost(`.
pub fn quoted_identifier_args(text: &str, needle: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(found) = text[from..].find(needle) {
        let start = from + found + needle.len();
        let rest = text[start..].trim_start();
        let Some(quote) = rest.chars().next() else {
            break;
        };
        if quote != '"' && quote != '\'' {
            from = start;
            continue;
        }
        let value_text = &rest[1..];
        let Some(end) = value_text.find(quote) else {
            break;
        };
        let value = &value_text[..end];
        if let Some(identifier) = identifier_prefix(value) {
            out.push(identifier.to_string());
        }
        from = start + 1 + end + 1;
    }
    out
}

fn identifier_prefix(value: &str) -> Option<&str> {
    let mut chars = value.char_indices();
    let (_, first) = chars.next()?;
    if !(first.is_ascii_alphabetic() || first == '_') {
        return None;
    }
    let mut end = first.len_utf8();
    for (index, ch) in chars {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            end = index + ch.len_utf8();
        } else {
            break;
        }
    }
    Some(&value[..end])
}

/// `^function name(` definitions, one per line.
pub fn host_definitions(jsx: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in jsx.lines() {
        let trimmed = line.trim_start();
        let Some(rest) = trimmed.strip_prefix("function ") else {
            continue;
        };
        let rest = rest.trim_start();
        if let Some(identifier) = identifier_prefix(rest) {
            let after = &rest[identifier.len()..];
            if after.trim_start().starts_with('(') {
                out.push(identifier.to_string());
            }
        }
    }
    out
}

#[derive(Debug, PartialEq, Eq)]
pub struct Balance {
    pub ob: usize,
    pub cb: usize,
    pub op: usize,
    pub cp: usize,
}

/// Balance braces and parentheses with comments, strings and regex literals
/// removed, using check.ps1's previous-significant-character heuristic.
pub fn balance(text: &str) -> Balance {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut last_sig: Option<char> = None;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        if c == '/' {
            let is_regex = match last_sig {
                None => true,
                Some(previous) => "([{,;:=!&|?+-*%~^<>".contains(previous),
            } || ends_with_keyword(&out);
            if is_regex {
                i += 1;
                let mut in_class = false;
                while i < chars.len() {
                    let ch = chars[i];
                    if ch == '\\' {
                        i += 2;
                        continue;
                    }
                    if ch == '[' {
                        in_class = true;
                    } else if ch == ']' {
                        in_class = false;
                    } else if ch == '/' && !in_class {
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                while i < chars.len() && chars[i].is_ascii_alphabetic() {
                    i += 1;
                }
                continue;
            }
        }
        if c == '"' || c == '\'' || c == '`' {
            let quote = c;
            i += 1;
            while i < chars.len() {
                if chars[i] == '\\' {
                    i += 2;
                    continue;
                }
                if chars[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        out.push(c);
        if !c.is_whitespace() {
            last_sig = Some(c);
        }
        i += 1;
    }
    Balance {
        ob: out.matches('{').count(),
        cb: out.matches('}').count(),
        op: out.matches('(').count(),
        cp: out.matches(')').count(),
    }
}

fn ends_with_keyword(code: &str) -> bool {
    let tail = code.trim_end();
    for keyword in [
        "return",
        "typeof",
        "instanceof",
        "case",
        "delete",
        "void",
        "in",
        "of",
        "throw",
        "else",
        "do",
        "yield",
        "await",
    ] {
        if let Some(prefix) = tail.strip_suffix(keyword) {
            if prefix.is_empty()
                || !prefix
                    .chars()
                    .next_back()
                    .is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$')
            {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const JS: &str = r#"
        var PANEL_VERSION = "1.2.0";
        $id("a");
        document.getElementById('b');
        callHost("doThing(" + x + ")");
        cs.evalScript("ping()", cb);
        flow.host("readCompTiming()", cb);
    "#;

    #[test]
    fn extracts_panel_version() {
        assert_eq!(extract_panel_version(JS).as_deref(), Some("1.2.0"));
        assert_eq!(extract_panel_version("var x = 1;"), None);
    }

    #[test]
    fn extracts_html_ids_without_data_attributes() {
        let html = r#"<div id="a" data-id="no"></div><div id='b'></div>"#;
        assert_eq!(extract_ids(html), vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn finds_duplicate_ids() {
        let html = r#"<div id="a"></div><span id="a"></span><b id="b"></b>"#;
        let ids = extract_ids(html);
        let mut counts = HashMap::new();
        for id in ids {
            *counts.entry(id).or_insert(0) += 1;
        }
        assert_eq!(counts.get("a"), Some(&2));
        assert_eq!(counts.get("b"), Some(&1));
    }

    #[test]
    fn resolves_id_calls_and_tabs() {
        assert_eq!(quoted_call_args(JS, "$id("), vec!["a".to_string()]);
        assert_eq!(
            quoted_call_args(JS, "getElementById("),
            vec!["b".to_string()]
        );
        let html = r#"<div id="page-layers"></div><button data-tab="layers"></button>"#;
        assert_eq!(extract_attribute_values(html, "data-tab"), vec!["layers"]);
        assert!(quoted_call_args(r#"$id("page-" + tab)"#, "$id(").is_empty());
    }

    #[test]
    fn finds_host_calls_and_definitions() {
        assert_eq!(
            quoted_identifier_args(JS, "callHost("),
            vec!["doThing".to_string()]
        );
        assert_eq!(
            quoted_identifier_args(JS, "evalScript("),
            vec!["ping".to_string()]
        );
        assert_eq!(
            quoted_identifier_args(JS, "flow.host("),
            vec!["readCompTiming".to_string()]
        );
        let jsx = "function ping() {}\nfunction doThing(a) {}\n  function ping() {}\n";
        let defs = host_definitions(jsx);
        assert_eq!(defs, vec!["ping", "doThing", "ping"]);
    }

    #[test]
    fn balance_ignores_comments_strings_and_regex() {
        let text = r#"
            // } ( fake
            var a = "}{(";
            var b = /[{(]/g;
            var c = a / b;
            function f() { return (1 + 2); }
        "#;
        let result = balance(text);
        assert_eq!(result.ob, result.cb);
        assert_eq!(result.op, result.cp);
        assert_eq!(result.ob, 1);
    }

    #[test]
    fn balance_reports_unbalanced_code() {
        let result = balance("function f() { if (x) { }");
        assert_ne!(result.ob, result.cb);
    }
}
