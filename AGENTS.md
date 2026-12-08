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
- `index.html` — five-tab panel markup; `js/main.js` wires every control; `css/styles.css` is the dark theme.
- `js/core.js` — ES5 loader/`TonyCore.quote`; expects `native/<platform>-<arch>/tony_core.node`.
- `jsx/host.jsx` — thin ES3 After Effects DOM bridge. Read state, apply plans, undo groups, locks. No business logic.
- `CSXS/manifest.xml` — CEP/AE host range, Node flags, versions. `.cargo/config.toml` defines the `xtask` alias.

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
- **All JS→host strings** go through `TonyCore.quote(...)` (Rust `extendscriptString`) so quotes, newlines, U+2028/U+2029 and non-ASCII cannot break `evalScript`.
- **No network requests, telemetry, analytics, external fonts/CDNs or credential storage.** No new JS dependencies or bundler.

## After Effects host safety (`jsx/host.jsx`)

- Every mutation must use:
  `try { app.beginUndoGroup("..."); ... } finally { app.endUndoGroup(); }`
  (existing reads may stay outside).
- Snapshot exact prior lock booleans by layer id before touching layers (`ttSnapshotLocks`) and restore on success, failure and early returns (`ttRestoreLocks`). New layers from splits/precomposes need explicit name/id-based relocking too.
- Do not leave a layer unlocked because an operation failed halfway. Test the failure path.
- Keep computation in Rust. Host code should only read AE state and apply returned plans; do not port DSP, wrapping, bezier or filesystem logic into ExtendScript.
- Unprecompose must keep its preflight: leave the precomp intact and name Text, Shape, Camera, Light, Null and Adjustment layers instead of dropping data.
- Marker isolation is strict:
  - Generated comments end with `[tt]` (`ttMarkerIsTool` checks the suffix).
  - Clear/Align/Split may also accept legacy `Beat` / `Beat N` comments (`ttMarkerIsLegacyBeat`).
  - Never clear, move or split on arbitrary user markers.
- Return user-facing failures as `"Error: ..."`; `main.js` uses the `Error:` prefix. Do not swallow errors silently.
- When adding/removing a host applicator, update `selfTest()`'s required list; `cargo xtask check` validates calls against definitions.

## Mandatory verification

Run before handing off:

```bash
cargo xtask check          # alias; or: cargo run --package tony-xtask -- check
cargo test                 # tony-core + tony-xtask tests
cargo fmt --all -- --check
cargo clippy -p tony-core --lib
```

`cargo xtask check` must pass all 11 checks: manifest parse, version sync, unique HTML ids, `$id()` resolution, tab/page mapping, unique host calls/definitions (`callHost`, `evalScript`, `flow.host`), balanced braces/parens in both scripts, and Cargo workspace version.

Native/package checks when the change touches Rust or packaging:

```bash
cargo xtask native         # writes native/<os>-<arch>/tony_core.node
cargo xtask package        # builds + writes dist/Tony-Tools-<version>.zip
```

Packaging uses only `CSXS/`, `css/`, `js/`, `jsx/`, `native/`, `index.html`, `LICENSE`. Root Markdown (`README.md`, `AGENTS.md`), scripts, `crates/`, `target/`, `assets/`, `dist/` and `ref-*` are excluded. Never claim AE/CEP behavior was tested when After Effects was not actually run.

## Cross-layer change checklist

- **New/changed IPC:** `models.rs` struct → `lib.rs` `#[napi]` signature → `js/main.js` call shape → `jsx/host.jsx` `ttJsonParse`/applicator → `selfTest` list → `cargo xtask check`.
- **New UI control:** `index.html` id/data-tab → `js/main.js` `$id()` + listener → `css/styles.css` → `cargo xtask check` (ids and tabs).
- **New host call:** use `callHost(...)` for legacy single-step or `flow.host("fn(...")` inside a flow; `checks.rs` parses both, and the function must exist exactly once in `host.jsx`.
- **Version bump:** `Cargo.toml` workspace → `CSXS/manifest.xml` (bundle and extension) → `PANEL_VERSION` in `js/main.js` → `data-version` in `index.html` → README/release notes. `cargo xtask check` must stay green.
- **New runtime file:** add its directory/file to `crates/tony-xtask/src/util.rs` allowlist, then verify with `cargo xtask package`; otherwise it will not ship.
- **Native path change:** keep `process.platform`/`process.arch` (`win32-x64`, `darwin-arm64`, `linux-x64`) aligned with `util::platform_tag()` and `js/core.js`.
- **Host behavior change:** update `README.md` and the release notes; keep `AGENTS.md` constraints current.

## Generated artifacts

`target/`, `dist/`, `native/**/*.node` and `.debug` are local/generated and ignored by Git. Do not commit binaries, build output or temporary patch scripts.
