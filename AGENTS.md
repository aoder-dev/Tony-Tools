# AGENTS.md — Tony's Tools

Guidance for AI coding agents. Read this before changing code; see `README.md` for user-facing behavior.

## Architecture & file map

- `crates/tony-core/` — Rust N-API core (`tony_core.node`). Pure planning only:
  - `models.rs`: typed `#[napi(object)]` IPC structs.
  - `beats.rs`: prominence peaks, frame rounding, BPM, `[tt]` marker plans.
  - `captions.rs`: `TIMESTAMP | TEXT` parser, word wrap, silence timing.
  - `easing.rs`: idempotent cubic-bezier to `KeyframeEase` math.
  - `twixtor.rs`: time-remap and split planning.
  - `fs_tools.rs`: preset and media-cache scans (async tasks on libuv).
  - `lib.rs`: the entire `#[napi]` surface and `AsyncTask`s.
  - `legacy_bootstrap.c` + `build.rs`: Node 8.6 registration shim.
- `crates/tony-xtask/` — CLI (`cargo xtask ...`): native build, 11 checks, Windows installer, zip/zxp packaging.
  - `checks.rs`: the 11 static gates; `native.rs`: release build and copy to `native/<platform>-<arch>/`.
  - `package.rs`: runtime staging, zip and optional ZXP sign/verify; `install.rs`: CEP folder and `PlayerDebugMode`.
  - `util.rs`: repo root, platform tag, runtime allowlist and forbidden-path rules.
- `native/<platform>-<arch>/` — built addon; gitignored but shipped. Remove stale platforms before packaging.
- `index.html` — five-tab panel markup; `js/main.js` wires every control; `css/styles.css` is the dark theme.
- `js/CSInterface.js` — hand-written minimal CEP shim (ES5): `evalScript`, host environment, extension id. It has no `getSystemPath`, so `js/core.js` asks `window.__adobe_cep__.getSystemPath` first and falls back to the panel `file://` URL. Do not replace it with Adobe's full CSInterface.
- `assets/` — README media only; never shipped by `cargo xtask package`.
- `js/core.js` — ES5 loader/`TonyCore.quote`; expects `native/<platform>-<arch>/tony_core.node`.
- `jsx/host.jsx` — thin ES3 After Effects DOM bridge. Read state, apply plans, undo groups, locks. No business logic.
- `CSXS/manifest.xml` — CEP 9.0 runtime, `AEFT [17.0,99.9]`, bundle/extension version, `--enable-nodejs` + `--mixed-context`.
- `.cargo/config.toml` — defines the `xtask` alias so `cargo xtask <cmd>` works on a fresh checkout.

## Panel UI & theme (`index.html`, `js/main.js`, `css/styles.css`)

- **Host timeout and busy lock.** `HOST_CALL_TIMEOUT_MS` and `FLOW_TIMEOUT_MS` are both 20000. A second click while `busy` is set gets a "Still working" toast instead of being dropped. `beginFlow`/`finish` hold one lock across read → Rust plan → apply; a hung script times out and `body.host-busy` (dimmed buttons) is cleared. Never add per-tool timeouts or a second lock.
- **Theme tokens.** All colors are `:root` custom properties in `css/styles.css`. `applyTheme` → `applyAccent` (sets `--accent`, `--accent-soft`, `--accent-line`, `--on-accent` by luminance) and `applyDarkness` (levels 0–3 set `--bg`, `--bg2`, `--panel`, `--input`, `--border`, `--border-soft`). Presets live in `THEMES`; add a preset there and to `#sel-theme`, and style with `var(--token)`, never hard-coded colors.
- **Status bar.** `detectHost()` probes `window.__adobe_cep__`, then `cs.getHostEnvironment()`, then `evalScript("ping()")` and writes `#status-text`: `NO HOST // BROWSER PREVIEW`, `AE <version> // CONNECTING`, `AE <version> // ONLINE`, `AE <version> // SCRIPT ERROR`, `AE <version> // CORE MISSING` or `HOST // OFFLINE`. Keep new states consistent and update `#host-info` with them.
- **Settings persistence.** Every `localStorage` access is wrapped in `try/catch` with a default (`aelt_theme2`, `aelt_precompose_mode`, `aelt_preset_folder`, caption preset keys). Never let a storage exception break startup, and never store credentials.
- **Tabs and markup.** Five pages: `layers`, `captions`, `templates`, `beats`, `graphs` (`data-tab` ↔ `id="page-*"` ↔ `.tab-page.active`). Use `$id()` and `addEventListener`; no inline handlers.
- **Feedback.** `toast(title, type, description)` supports info/success/warn/error and is the visible failure channel; dialogs toggle `hidden`. Do not report success before the host callback returns.
- **CSS conventions.** Prefix component classes, reuse tokens/`--radius`/`--mono`, and preserve the `body.host-busy` and `body.no-host` states.
- **Layout.** The panel is 460px wide (minimum 340px); avoid fixed widths that clip labels at the minimum.

## Runtime rules (do not violate)

- **N-API 1 only.** CEP 9 (AE 2020.0–17.1.3) embeds Node 8.6.0, which only supports N-API 1.
  - Keep `napi = { default-features = false, features = ["napi1", "dyn-symbols"] }`.
  - Never switch to `napi4`/`napi6`; those binaries fail to load on CEP 9.
  - Never remove or rewrite the C bootstrap initializer, its `.CRT$XCU` constructor, or the build.rs symbol forcing.
  - One binary must keep loading on Node 8.6 and modern Node.
- **ES3 in `jsx/host.jsx`.** No `const`/`let`, arrow functions, template literals, classes, destructuring, default/rest/spread, `Array.prototype.map/filter/reduce/forEach`, `Object.keys`, `Array.isArray`, or `String.prototype.trim`.
  - No native `JSON`: use `ttJsonParse` for input and `ttJsonStringify` for every response. Never `JSON.stringify`/`JSON.parse` in the host.
  - Prefer `var`, classic loops, `for...in` guarded by `hasOwnProperty`, and explicit `typeof` checks.
  - Do not add `eval`; the existing `selfTest` `typeof` probe is the only intended use.
- **ES5 in `js/`.** Keep `js/main.js` and `js/core.js` free of modern syntax. The browser/CEP side may use `JSON` and Promises already present in the code.
- **No network requests, telemetry, analytics, external fonts/CDNs or credential storage.** No new JS dependencies or bundler.
- **Manifest is load-bearing.** Keep `--enable-nodejs`, `--mixed-context`, `MainPath` and `ScriptPath` in `CSXS/manifest.xml`; without them `require` and the host bridge cannot work.
- **No JS fallback for the core.** If `TonyCore` is missing, host-only tools may work, but Rust-backed tools must refuse and show `TonyCore.error()`. Never reimplement planning in JS as a silent fallback.

## Rust core conventions

- Keep `beats`, `captions`, `easing`, `twixtor` and `fs_tools` pure Rust with no `Env` or JS types; only `lib.rs` touches N-API. This keeps the modules unit-testable.
- `tony-core` denies `unwrap_used`/`expect_used` outside tests. Return `Result` (`napi::Result` at the boundary); never panic on user, AE or file input.
- Validate finite/positive inputs at entry, clamp frame math to source duration, and keep split/remap rounding deterministic through the existing helpers.
- `AsyncTask` must own its input. Never hold `Env`, `JsObject` or borrowed data across threads; resolve on the JS thread only.
- Keep `#[napi(object)]` fields and camelCase JSON stable; panel calls, host plans and tests all depend on the exact names.
- Add unit tests beside the module in `#[cfg(test)] mod tests`; cover empty, negative, `NaN` and huge inputs, not just the happy path.
- No `println!`/`eprintln!` in the library; return actionable errors and expose build facts through `diagnostics()`.
- FS scans must skip unreadable, read-only and symlink-looping paths, and stay bounded on OneDrive placeholders.
- Keep hot paths O(n log n) or better: a flow has 20 seconds for thousands of beats, markers or layers.

## Serialization & error contracts

- **JS → host:** build the call string, escape every user value with `TonyCore.quote(...)` (Rust `extendscriptString`, fallback quote in `js/core.js`). It escapes quotes, backslashes and all non-ASCII as `\uXXXX`, so raw U+2028/U+2029 cannot throw "Unterminated string constant" in ExtendScript.
- **Host → JS:** return `ttJsonStringify(...)`. Output is pure ASCII, control characters and surrogates escaped, `NaN`/`Infinity` become `null`, `undefined`/functions are omitted from objects and `null` inside arrays, nesting beyond 64 throws. Input uses `ttJsonParse`, never `eval`.
- **Panel side:** parse with `parseHostJson`/`JSON.parse`, and only after the result was checked. A malformed payload is a toast, not a silent `undefined`.
- **Errors:** host functions return a string beginning with `Error: ` (e.g. `"Error: Open a comp first."`). `isErr` matches `/^error[:\s]/i`, flows strip the prefix before toasting. Never return a bare `false` or throw across `evalScript`.

## After Effects host safety (`jsx/host.jsx`)

- Start with `getActiveComp()`/`requireComp()`; every tool must refuse cleanly when no comp, layer or audio is selected.
- Every mutation must use:
  `try { app.beginUndoGroup("..."); ... } finally { app.endUndoGroup(); }`
  (existing reads may stay outside). Never open two undo groups for one action.
- Snapshot exact prior lock booleans by layer id before touching layers (`ttSnapshotLocks`) and restore on success, failure and early returns (`ttRestoreLocks`). New layers from splits/precomposes need explicit name/id-based relocking via `lockedNewNames`, or they stay unlocked.
- Do not leave a layer unlocked because an operation failed halfway. Test the failure path.
- Keep computation in Rust. Host code should only read AE state and apply returned plans; do not port DSP, wrapping, bezier or filesystem logic into ExtendScript.
- Unprecompose must keep its preflight: leave the precomp intact and name Text, Shape, Camera, Light, Null and Adjustment layers instead of dropping data.
- Marker isolation is strict:
  - Generated comments end with `[tt]` (`ttMarkerIsTool` checks the suffix).
  - Clear/Align/Split may also accept legacy `Beat` / `Beat N` comments (`ttMarkerIsLegacyBeat`).
  - Never clear, move or split on arbitrary user markers.
- When adding/removing a host applicator, update `selfTest()`'s required list; `cargo xtask check` validates calls against definitions.

## Mandatory verification

```bash
cargo xtask check          # alias; or: cargo run --package tony-xtask -- check
cargo test                 # tony-core + tony-xtask tests
cargo fmt --all -- --check
cargo clippy -p tony-core --lib
```

`cargo xtask check` must pass all 11 checks: manifest parse, version sync, unique HTML ids, `$id()` resolution, tab/page mapping, unique host calls/definitions (`callHost`, `evalScript`, `flow.host`), balanced braces/parens in both scripts, and the Cargo workspace version.

```bash
cargo xtask native              # writes native/<os>-<arch>/tony_core.node
cargo xtask package             # builds + writes dist/Tony-Tools-<version>.zip
cargo xtask package --no-build  # reuse the existing native binary
```

Packaging ships only `CSXS/`, `css/`, `js/`, `jsx/`, `native/`, `index.html`, `LICENSE`. Root Markdown (`README.md`, `AGENTS.md`), scripts, `crates/`, `target/`, `assets/`, `dist/` and `ref-*` are excluded. Never claim AE/CEP behavior was tested when After Effects was not actually run.

Do not weaken, delete or skip a failing check to get green; fix the code or report the blocker. Before a release, load the built binary under Node 8.6 and a modern Node and confirm every export resolves on both. Add a Rust test for new planning logic.

Signed ZXP: `cargo xtask package --sign --cert <p12> --zxp <tool>` reads `TONY_CERT_PASSWORD` (or `--password-env`), verifies with `ZXPSignCmd -verify`, and never prints the secret. Never commit `.p12` files, passwords, tokens or generated `.zxp`; CI uses repository secrets only.

## Debugging & smoke testing

- `.debug` in the extension folder enables Chrome DevTools over CEP at `http://localhost:8092`; inspect the DOM, console and raw `evalScript` responses there.
- **Settings → Run Self-Test** calls `selfTest()`: reports AE version/language, project, active comp and every required host function (missing names fail the report); `coreInfo()` shows the native core version, build profile and N-API level.
- Local iteration: `cargo xtask native`, then `cargo xtask install --repair` to refresh an existing install (or `--uninstall`, `--silent`). Windows/macOS only; use `--no-build` when the binary is already current.
- Install targets: `%APPDATA%\Adobe\CEP\extensions` (Windows) or `~/Library/Application Support/Adobe/CEP/extensions` (macOS); set `PlayerDebugMode=1` under CSXS.9/10/11 for an unsigned panel.
- Smoke path: open the panel, run Self-Test, exercise one read-only tool, then one mutating tool with undo. If the panel is blank, check `http://localhost:8092`, `TonyCore.error()` and **Reload Script**. Never ship with `.debug` present.

## Release hygiene

- `.github/workflows/release.yml` is the source of shipped artifacts: `windows-latest`, `cargo xtask check`, `cargo xtask package`.
- Never upload a local Linux/macOS build as the Windows asset; the zip must contain `native/win32-x64/tony_core.node`.
- If the workflow fails, fix the workflow or source and rerun; never hand-edit or fabricate release assets.
- Keep release name `X.Y.Z` and tag `vX.Y.Z` aligned with the workspace version, and inspect the published zip after upload.

## Cross-layer change checklist

- **New/changed IPC:** `models.rs` struct → `lib.rs` `#[napi]` signature → `js/main.js` call shape → `jsx/host.jsx` `ttJsonParse`/applicator → `selfTest` list → `cargo xtask check`.
- **New UI control:** `index.html` id/data-tab → `js/main.js` `$id()` + listener → `css/styles.css` → `cargo xtask check` (ids and tabs).
- **New host call:** `callHost(...)` for single-step or `flow.host("fn(...")` inside a flow; `checks.rs` parses both, and the function must exist exactly once in `host.jsx`.
- **Version bump:** `Cargo.toml` workspace → `CSXS/manifest.xml` (bundle and extension) → `PANEL_VERSION` in `js/main.js` → `data-version` in `index.html` → README/release notes.
- **New runtime file:** add its directory/file to `crates/tony-xtask/src/util.rs` allowlist, then verify with `cargo xtask package`.
- **Marker changes:** update `TT_MARKER_TAG`, `ttMarkerIsTool`, `ttMarkerIsLegacyBeat` and the clear/align/split callers together; test strict `[tt]` and legacy `Beat`.
- **Reads vs writes:** reads return JSON for Rust planning; writes accept a Rust-emitted plan and stay idempotent. Never add planning logic to a host applicator.
- **Docs/tests:** update README behavior/troubleshooting and add a pure Rust test when planning rules change; this file stays the constraint source.
- **Native path change:** keep `process.platform`/`process.arch` (`win32-x64`, `darwin-arm64`, `linux-x64`) aligned with `util::platform_tag()` and `js/core.js`.

## Generated artifacts

`target/`, `dist/`, `native/**/*.node` and `.debug` are local/generated and ignored by Git. Do not commit binaries, build output or temporary patch scripts.
