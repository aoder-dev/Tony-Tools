# Tony's Tools

A dockable **Adobe After Effects** panel for layer utilities, captions, Twixtor/flowframe preparation, beat markers, easing graphs and a global theme system.

**Hybrid architecture:** a Rust native core plus a thin CEP/ExtendScript bridge.

Version **1.2.0** moves the planning work out of ExtendScript into a native Rust core. The panel still uses plain HTML/CSS/JS and ExtendScript, but caption wrapping, beat detection, easing math, Twixtor remapping, split planning and filesystem scans now run in `tony_core.node` through N-API. ExtendScript is a thin applicator: it reads AE state, and writes it back inside one paired undo group.

![Tony's Tools banner](assets/tony-tools-banner.png)

> **Target:** After Effects 2020–2026 on Windows 10/11, CEP 9–11. The native core is built for the platform it runs on and the release workflow ships `win32-x64`.

## Architecture

```text
index.html + css/styles.css        panel UI
        │
js/main.js                         UI flows, busy lock, 20 s host timeout
        │  ├── js/core.js           loads native/<platform>-<arch>/tony_core.node
        │  │        └── Rust        pure planning, async file scans
        │  └── evalScript           JSON strings only
        │            └── jsx/host.jsx   AE DOM reads + applicators (ES3)
        └── Cargo workspace
             ├── crates/tony-core   cdylib, napi-rs
             └── crates/tony-xtask  check / install / package / native
```

- **`crates/tony-core`** — `models.rs` (typed `#[napi(object)]` IPC), `beats.rs`, `captions.rs`, `easing.rs`, `twixtor.rs`, `fs_tools.rs`, `lib.rs`.
- **`crates/tony-xtask`** — cross-platform replacement for the old `check.ps1`, `install.ps1` and `package.ps1`.
- **`js/core.js`** — locates and loads the binary, exposes `TonyCore.quote()` and reports a missing core instead of failing silently.
- **`jsx/host.jsx`** — no business logic beyond AE reads/writes. Every mutation runs in `try { app.beginUndoGroup(...) } finally { app.endUndoGroup() }`, and touched layers are restored to their exact prior lock state.

### N-API level: 1, not 4 or 6

CEP 9 (After Effects 2020.0–17.1.3) embeds **Node 8.6.0**, which only implements **N-API 1**; N-API 2 arrived in Node 8.10. A `napi4` or `napi6` binary cannot load there at all. The crate therefore builds with `napi1`, and a small C bootstrap exports the modern initializer while also registering through Node 8.6's legacy `napi_module_register` constructor when the host exposes it. Node 8.6 only knows that constructor; modern Node calls the exported initializer. **One binary loads on Node 8.6 and on Node 24** (both smoke-tested, see below).

## Features

### Layers

- **Active Comp** reports layers, adjustment layers, nulls, precomps, text layers, effects, keyframes and the most-used effect.
- **Stretch KF → Layer** re-times every keyframe so the first key sits on the layer in point and the last on its out point. It walks nested property groups, skips Time Remapping and restores locks.
- **Trim Layer → KF** trims to the first/last keyframe with the same deep collector.
- **Auto Pre-Compose** supports Leave attributes, Move attributes and Adjust comp.
- **Layer Tools**
  - **Unprecompose Selected** recreates source layers (start time, in/out, position, rotation, parenting) and then removes the precomp layer. It leaves the precomp intact and names the offending layers if the source contains Text, Shape, Camera, Light, Null or Adjustment layers — no silent data loss.
  - **Pre-Compose Each Layer** and **Merge Selected Layers** restore the exact prior lock state, including on failure paths.
- **Text Utilities** center, fit to title-safe, and copy style from the top text layer.

### Captions

```text
0.0 | Hello and welcome
1:02.4 | This one starts at 62.4 seconds
Plain text with no timestamp takes the next free slot
H:MM:SS is accepted too
```

- Timestamps accept `SS`, `SS.mmm`, `M:SS` and `H:MM:SS`. Invalid or absent left sides are auto-slotted into the next non-overlapping window.
- Wrapping is computed in Rust at word boundaries; a word is never split. Overflow beyond **Max lines** is compacted onto the last line and counted in the UI.
- **Silence auto-timing** uses the amplitude layer and returns non-overlapping `(in, out)` pairs. If no window is free, the caption is reported as untimed instead of being placed on top of another.
- Caption layers and their boxes are replaced on re-apply, not stacked.

### Beats

1. Select the audio layer in AE and in the panel dropdown (matched by timing when several amplitude layers exist).
2. Generate an Audio Amplitude layer if needed.
3. Set mode, prominence (1–10), every-Nth beat, naming and colour.
4. Generate markers. Detection is deterministic local-prominence peak detection; BPM is the median inter-beat interval and is `--` with fewer than two beats.

Every generated marker's comment ends with `[tt]`. **Clear Markers**, **Align Clips To Beats** and marker-based splitting only consider tagged markers (plus the legacy `Beat` name pass), so user markers are untouched. Duplicate times are skipped by frame.

### Twixtor Studios

- **Anime/Film**, **Speed %** and source-vs-comp resolution prepare selected clips as `[Flowframe]` precomps.
- Time remap uses exactly two linear keys: source `0` at the in point and `duration × speed` at the out point.
- Comp frame blending/motion blur are enabled for the run and restored afterwards. Precomp resizing is opt-in and skipped when the comp is referenced elsewhere.
- **Split At Markers/Interval** plans splits in Rust, clamps every out point to the source duration, preserves trim/remap state and relocks previously locked layers.

### Graphs

Twelve cubic-bezier presets, a draggable canvas, manual input, copy, read-from-AE, reset and set-linear. **Apply to Keyframes** recurses into animated properties and is idempotent: the ease is derived from segment values and the curve, so applying twice produces the same values. Invalid curves return an error instead of NaN.

### Presets and cache

- Presets are scanned in Rust on the libuv worker pool, never on the UI thread. Both `Documents\Adobe` and `OneDrive`/`OneDriveConsumer`/`OneDriveCommercial` trees are probed; missing variables and unreadable folders are warnings, not failures.
- **CACHE** scans `%APPDATA%\Adobe\Common\Media Cache` and `Media Cache Files`, skips symlinks and read-only files, and reports deleted bytes versus files locked by AE.

### Status and diagnostics

- The status bar shows `AE <version> // ONLINE`, or `NO HOST // BROWSER PREVIEW` outside CEP.
- **Settings → Run Self-Test** reports the AE version, project/comp, native core version/profile/N-API level and every host applicator with `present: true/false`.
- A missing or incompatible binary shows an actionable banner; tools that need it refuse with a message instead of pretending to work.

## Build

Requirements: **Rust 1.77+** (stable), a C compiler (MSVC Build Tools on Windows), and Node.js only for the optional JS checks. After Effects is not needed to build.

```bash
cargo xtask native     # build tony-core and copy it to native/<os>-<arch>/tony_core.node
cargo xtask check      # 11 static/consistency checks
cargo xtask package    # native build + dist/Tony-Tools-<version>.zip
cargo test             # 72 core tests + 13 xtask tests
```

`cargo xtask native` writes `native/win32-x64/tony_core.node` on Windows and `native/linux-x64` or `native/darwin-<arch>` elsewhere. The loader uses `process.platform` and `process.arch`, so the folder name must match exactly.

## Install

### Installer (Windows)

```powershell
cargo xtask native
cargo xtask install
```

`install` refuses to run without a native binary for the current platform. It copies only the runtime allowlist, sets `PlayerDebugMode` to the **String** `1` for installed `CSXS.9`, `CSXS.10` and `CSXS.11` keys (it never creates keys for runtimes you do not have), and prints the restart/self-test steps.

| Command | Effect |
| --- | --- |
| `cargo xtask install --repair` | Rewrites the copied runtime folders. |
| `cargo xtask install --uninstall` | Removes the extension folder only; leaves `PlayerDebugMode`. |
| `cargo xtask install --silent` | No success/failure output. |

### Manual install

Set the String value `PlayerDebugMode = 1` under the installed runtime:

| CEP runtime | Registry key |
| --- | --- |
| CEP 11 | `HKEY_CURRENT_USER\Software\Adobe\CSXS.11` |
| CEP 10 | `HKEY_CURRENT_USER\Software\Adobe\CSXS.10` |
| CEP 9 | `HKEY_CURRENT_USER\Software\Adobe\CSXS.9` |

Extract `dist/Tony-Tools-1.2.0.zip` into `%APPDATA%\Adobe\CEP\extensions` (the archive contains a top-level `Tony-Tools/`) and restart After Effects.

### Signed install

Build a `.zxp` with a certificate you own (see [Packaging](#packaging)) and install it with Extension Manager. A self-signed certificate may still be treated as untrusted by some CEP versions.

## Checks

```bash
cargo xtask check
```

1. `CSXS/manifest.xml` parses and declares an extension id.
2. Version consistency across manifest, `PANEL_VERSION`, `index.html` and `Cargo.toml` (1.2.0).
3. No duplicate element ids.
4. Every `$id()`/`getElementById()` call site resolves.
5. Every tab has a page and every page has a tab.
6. Every host call (`callHost`, `evalScript`, `flow.host`) is defined exactly once in `host.jsx`.
7. No duplicate host function definitions.
8. Balanced braces and parentheses in `host.jsx`.
9. Balanced braces and parentheses in `main.js`.
10. Workspace version matches the manifest.
11. `tony-core` inherits the workspace version.

It exits non-zero on the first failure.

## Packaging

`cargo xtask package` builds the native core, stages the runtime allowlist (`CSXS/`, `css/`, `js/`, `jsx/`, `native/`, `index.html`, `LICENSE`) and writes `dist/Tony-Tools-1.2.0.zip` with a top-level `Tony-Tools/` folder. README, PowerShell scripts, `.debug`, `assets/`, `crates/`, `target/` and `ref-*` dumps are rejected by post-build validation. Use `--no-build` to repackage an existing native binary.

### Signed `.zxp`

```powershell
$env:TONY_CERT_PASSWORD = '<password>'   # do not commit this
cargo xtask package --sign `
  --cert C:\certs\Tony-Tools.p12 `
  --zxp C:\tools\ZXPSignCmd.exe
```

`--zxp` may be omitted when `ZXPSignCmd` is on `PATH` or `ZXPSIGNCMD_PATH` points at it. The packager stages the payload, signs it, and runs `ZXPSignCmd -verify` before reporting success. The password is read from `$TONY_CERT_PASSWORD` (or `--password-env`) and is never printed; ZXPSignCmd still receives it as an argument, so keep signing on a trusted machine.

For a self-signed certificate:

```text
ZXPSignCmd -selfSignedCert US CA "Your Company" "Tony's Tools" <password> Tony-Tools.p12
```

### Release workflow

`.github/workflows/release.yml` runs on `release: created` or manually. On `windows-latest` it installs Rust, runs `cargo xtask check`, builds the native core and zip with `cargo xtask package`, optionally downloads `ZXPSignCmd`, signs the `.zxp` with the repository secrets **`CERT_P12_BASE64`** and **`CERT_PASSWORD`**, and attaches both assets. Without the secrets it still publishes the unsigned zip and prints a warning; it never invents a certificate.

## Debugging

With `.debug` present in the extension folder, open Chrome at `http://localhost:8092` while the panel runs to inspect the DOM, console and ExtendScript responses. The panel's **Run Self-Test** also reports the native core version and every host applicator.

## Troubleshooting

| Problem | Likely cause and fix |
| --- | --- |
| Panel shows "Not running inside After Effects" | Opened in a normal browser. Install and open it from **Window > Extensions**. |
| Banner says the native core is unavailable | The `.node` binary is missing, built for another platform/arch, or failed to register. Run `cargo xtask native` on the machine that runs AE and reinstall. If the message starts with "Could not resolve the extension folder", the panel could not read its own folder, so check that it was loaded from the installed extension folder, not from a copied `index.html`. |
| Status bar says `HOST // OFFLINE` | CEP is present but `ping()` did not answer. Press **Reload Script** and run the self-test. |
| Panel missing from Window > Extensions | `PlayerDebugMode` is not set, the folder is one level too deep, or AE was not restarted. Run `cargo xtask install --repair`. |
| A tool says "Still working" | A previous call is still in flight. Wait for it; the host bridge aborts after 20 seconds. |
| Unprecompose refuses a precomp | Its source contains layers that cannot be recreated without data loss. The precomp is left intact and the layer names are reported. |
| Split At Markers splits nothing | The selected layers do not span a tool marker. Generate beat markers or use an interval shorter than the layer. |
| BPM stays `--` | Fewer than two beats detected. Lower prominence, use All Beats, or reduce Every Nth. |
| Captions report a line limit | Increase **Max lines** or **Max chars / line**; overflow is compacted, never cut mid-word. |
| Auto-time captions has no amplitude layer | Generate one on the Beats tab first. |
| Preset list is empty | Neither Documents nor OneDrive contains an `After Effects <version>` folder. Use the folder picker or paste a path. |
| Media Cache items skipped | AE has them open, or they are read-only. Close AE/stop playback and retry. |
| Twixtor speed looks wrong | Speed is constant: `duration × speed`. 100 = normal, 40 = 40% slow motion, 200 = double speed. |
| `ZXPSignCmd.exe was not found` | Pass `--zxp`, set `ZXPSIGNCMD_PATH`, or add it to `PATH`. |
| Signed `.zxp` rejected | Check the certificate/timestamp and rebuild; confirm the certificate is valid for code signing. |

## Safety and limitations

- Host operations run inside undo groups and restore the exact prior lock booleans, including mid-loop failures.
- The unprecompose preflight blocks text/shape/camera/light/null/adjustment sources and lists their names; it never drops them silently.
- Marker tools are isolated to `[tt]` markers (plus the legacy `Beat` name fallback). Manual user markers are not deleted.
- The panel makes no network requests, includes no telemetry, and stores no credentials. Settings live in `localStorage`.
- ES5 panel code and ES3 ExtendScript are intentional. All JSON string literals passed through `evalScript` are encoded by Rust (`extendscriptString`), which escapes quotes, backslashes, newlines, U+2028/U+2029 and non-ASCII.
- Heavy work (beat planning, preset scans, cache cleaning) runs in `AsyncTask` on libuv's worker pool, never on the AE UI thread.
- Windows is the shipped/tested target. The crate and CLI build on macOS/Linux, but a macOS `.node` and macOS CEP install have not been verified.

## Verification for 1.2.0

These checks were actually run in the development environment (Linux). Nothing below claims a live After Effects run.

- `cargo test -p tony-core` — **72 passed** (18 beats, 16 captions, easing/Twixtor, 12 filesystem, napi surface).
- `cargo test -p tony-xtask` — **13 passed**.
- `cargo fmt --all -- --check` — clean; `cargo clippy -p tony-core --lib` — no warnings.
- `cargo xtask check` — **all 11 checks passed**: manifest, version 1.2.0, 123 unique ids, 108 resolved call sites, 5 tabs, 33 host functions resolved, 83 definitions unique, balanced braces/parentheses in `host.jsx` and `main.js`, and matching Cargo versions.
- Native core loaded on **Node 8.6.0**, the CEP 9 runtime. All 15 exports were present; `planBeats` and `scanPresetsAt` completed asynchronously; `planEasing` rejected a malformed curve; an async beat task with mismatched arrays rejected instead of crashing.
- The same binary loaded on **Node 24.22.1**.
- ES3 serialization: 10 adversarial strings (quotes, backslashes, CR/LF, U+2028/U+2029, CJK, emoji/surrogate pairs, JSON, `</script>`) were encoded by `extendscriptString`, evaluated as ExtendScript would, and parsed back by `host.jsx`'s `ttJsonParse`. **0 failures**, including an injection string that stayed a string and malformed JSON that was rejected.
- Host responses use `ttJsonStringify` (ExtendScript has no native JSON). Tested on Node 8.6 and Node 24: arrays, nested objects, Unicode, U+2028, emoji, `undefined`/functions omitted, and `NaN` serialized as `null`; output is ASCII-only and round-trips through `JSON.parse`.
- `node --check` passed for `js/main.js`, `js/core.js` and `jsx/host.jsx` (copied to `.js`).
- `cargo xtask package --no-build` produced `dist/Tony-Tools-1.2.0.zip` with 9 entries and no README, scripts, sources or reference dumps.
- The release workflow was updated to the Rust commands but has **not** been run on GitHub Actions in this environment.

**Not tested here:** any actual After Effects host operation, the panel inside CEP, the CEP folder picker, real Media Cache deletion, OneDrive layout on a real Windows profile, Windows/macOS compilation of the C bootstrap, `cargo xtask install` (requires Windows/macOS), and `.zxp` signing. Those require After Effects, CEP, Windows/macOS and the certificate owner's `.p12`.

## License

Released under the [MIT License](LICENSE).
