# Tony's Tools

A dockable **Adobe After Effects** panel for layer utilities, captions, Twixtor/flowframe preparation, beat markers, easing graphs and a global theme system. It is a CEP extension built from plain HTML/CSS/JavaScript and ExtendScript: no build step, no package manager and no runtime dependencies.

![Tony's Tools banner](assets/tony-tools-banner.png)

> **Target:** After Effects 2024 (24.x) on Windows. The CEP manifest accepts AE 2020-2026 and the CEP 9 runtime. Version **1.1.0**.

## What the panel does

### Layers

- **Active Comp** reports layers, adjustment layers, nulls, precomps, text layers, effects, keyframes and the most-used effect.
- **Stretch KF → Layer** re-times every keyframe of the selected layers so the first key sits on the layer in point and the last on its out point. It walks nested property groups (effects, masks, shape contents), skips Time Remapping and keeps locked layers locked.
- **Trim Layer → KF** trims the selected layers to their first and last keyframes. It uses the same deep collector as Stretch (one code path), skips Time Remapping and restores each layer's lock state.
- **Auto Pre-Compose** pre-composes the selection with **Leave attributes**, **Move attributes** or **Adjust comp**. The new layer is found by its source comp id, not by a layer index.
- **Layer Tools**
  - **Unprecompose Selected** recreates a precomp's source layers in the parent comp (start time, in/out points, position offset, rotation, parenting), then removes the precomp layer. It warns when the source comp is used by more than one layer, and leaves a precomp intact (reporting the layer names) when a source layer cannot be recreated without losing data — text, shapes, cameras, lights, nulls and adjustment layers are not silently dropped.
  - **Pre-Compose Each Layer** pre-composes every selected layer individually as `<layer name> [Pre-Comp]`.
  - **Merge Selected Layers** merges the selection into one precomp named `<top layer name> [Merged]`.
- **Text Utilities**
  - **Center Text Layers** moves selected text layers to the comp centre.
  - **Fit Text To Title-Safe** scales text down (never up) until it fits the 90% title-safe area.
  - **Copy Style From Top Text Layer** copies font, size, fill, stroke, tracking and justification from the topmost selected text layer to the others.
  - Non-text layers are skipped and the skipped count is reported.
- **User Presets** scans AE's User Presets folder for `.ffx` files, with favourites, recents and category groups, search, and a CEP folder picker (with a manual path fallback). It probes both the normal profile and OneDrive Documents for AE version folders.

### Captions

Paste one caption per line:

```text
0.0 | Hello and welcome
1:02.4 | This one starts at 62.4 seconds
Plain text with no timestamp takes the next free slot
H:MM:SS is accepted too
```

- **Times** may be `SS`, `SS.mmm`, `M:SS` or `H:MM:SS` on the left of the pipe. A line without a timestamp (or with a left side that is not a time) takes the next free slot, so generated times never overlap.
- **Wrapping** splits text at word boundaries using **Max chars / line** and **Max lines**. A word is never split mid-word; captions that need more lines than allowed are compacted into the allowed number of lines and the count is reported.
- **Style presets** store font, size, fill, stroke width/colour, drop shadow, box background and the vertical position as a percentage of comp height. There are three built-in presets (Clean White, Bold Outline, Boxed) and any number of user presets saved from the panel in `localStorage`. Choosing a preset re-styles existing `Caption N -` layers in place; **Apply To Existing** re-applies the current form values.
- **Apply Captions** creates centred AE text layers near the chosen safe-area line. Re-applying **replaces** the caption layers and their boxes instead of stacking duplicates, and numbering follows input order.
- **Silence auto-timing** uses the amplitude layer from the Beats tab (no transcription, no network). Set **Min silence gap** and **Min block length**, then **Preview Timings** to see the in/out points or **Auto-Time Captions** to apply them. If no amplitude layer exists, the readout explains how to create one in the Beats tab.

### Twixtor Studios

- **Anime / Film mode**, **Speed %** and source vs composition resolution prepare the selected clips as `[Flowframe]` precomps.
- The time remap uses exactly **two linear keys**: source time `0` at the in point and `duration × speed` at the out point, so the speed is constant (a 40% setting plays at 40% speed).
- Comp-level frame blending and motion blur are enabled for the run and restored afterwards. The precomp is only resized when *Use clip source resolution* is selected **and** nothing else references that comp.
- **Align Clips To Beats** and **Fit Between Beats** only use markers this tool created, restore locked layers, and clamp out points to the source duration.
- **Split At Markers / Interval** splits the selected layers at tool-generated beat markers (or at a fixed interval), is undoable, preserves trim/remap state and relocks layers that were locked.
- The inline time-remap graph editor reads and writes cubic-bezier ease.

### Beats

1. Select the audio layer in the AE timeline and in the panel dropdown (the amplitude layer is matched to it by timing when several exist).
2. Use **Generate Audio Amplitude Layer** if needed. The panel selects the chosen layer itself, runs AE's **Convert Audio to Keyframes**, restores the previous selection, and explains how to run the command manually if the English menu id is unavailable.
3. Set **Mode**, **Prominence** (1-10, replacing the old fixed thresholds), **Every Nth beat** and whether markers go on the **comp** or on the **audio layer**.
4. Marker naming (Default / Custom / Sequential) and colours (Single / Random / Strength) work as before.
5. **Generate Beat Markers** is undoable and duplicate-safe. The BPM readout shows the tempo estimated from the median gap of the beats that were marked.

Markers created by this tool carry a hidden `[tt]` tag in their comment. **Clear Markers**, **Align Clips To Beats** and marker-based splitting only consider tagged markers (plus a legacy name pass for markers created by older builds), so unrelated user markers are left alone. **Remove Amp Layers** checks the effect parade rather than the layer name before deleting anything.

### Graphs

Twelve cubic-bezier presets, a draggable canvas, manual `cubic-bezier(...)` input, copy, read-from-AE, reset and set-linear. **Apply to Keyframes** recurses into every animated property (effects, masks, text animators, shape contents) and is idempotent: each ease is computed from the segment values and the requested curve, so applying twice gives the same result.

### Status, diagnostics and theme

- On load the panel reads `CSInterface.getHostEnvironment()` and round-trips `ping()`. The status bar shows `AE <version> // ONLINE`, and a plain browser shows a **"Not running inside After Effects"** banner instead of pretending to be connected.
- **Settings → Diagnostics → Run Self-Test** calls the host `selfTest()` and lists the AE version, project/comp state and every host function with `present: true/false`.
- Six theme presets, six accent swatches plus a colour picker, and four darkness levels persist in `localStorage`.

## Project structure

```text
Tony-Tools/
├── CSXS/
│   └── manifest.xml              # CEP manifest (AEFT 17.0-99.9, CEP 9 runtime, v1.1.0)
├── css/styles.css                # dark theme built on CSS variables
├── js/
│   ├── CSInterface.js            # minimal CEP bridge
│   └── main.js                   # panel logic, evalScript bridge, host detection
├── jsx/host.jsx                  # ExtendScript host operations
├── assets/                       # README banner only (never packaged)
├── index.html                    # five-tab panel UI
├── install.ps1                   # local installer / uninstaller (Windows)
├── check.ps1                     # static consistency checks
├── package.ps1                   # zip and signed .zxp packager
├── .github/workflows/release.yml # release asset build + optional signing
├── README.md
├── LICENSE
├── .debug                        # remote debugging port 8092 (dev only)
├── dist/                         # generated archives (ignored by Git)
└── ref-*.{js,css,html}           # development reference dumps (never packaged)
```

## Requirements

- After Effects **2024 (24.x)** is the primary target; the manifest range `[17.0,99.9]` covers AE 2020-2026.
- **CEP 9 or newer**; the panel JavaScript is ES5 and the host script is ES3-compatible ExtendScript.
- **Windows 10 or 11.** The panel is not tested on macOS.
- **PowerShell 5.1 or newer** for `install.ps1`, `check.ps1` and `package.ps1`.
- Optional: Adobe's `ZXPSignCmd` and a PKCS#12 certificate for a signed `.zxp`.

There is no Node.js, npm, Python or build requirement for the panel itself. CEP 9 ships Node 8.6, which is why directory scans try `readdirSync(..., { withFileTypes: true })` first and fall back to `readdirSync` + `statSync`.

## 1. Install the panel

### 1.1 Installer (recommended)

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

The installer:

- copies only the runtime allowlist (`CSXS`, `css`, `js`, `jsx`, `index.html`, `LICENSE`) into
  `%APPDATA%\Adobe\CEP\extensions\Tony-Tools`;
- sets `PlayerDebugMode` to the **String** value `1` for every installed `CSXS.9`, `CSXS.10` and `CSXS.11` runtime;
- prints the next steps (restart AE, open **Window > Extensions > Tony's Tools**, run the self-test).

Switches:

| Switch | Effect |
| --- | --- |
| `-Repair` | Removes and rewrites the copied runtime folders (use after updating the repository). |
| `-Uninstall` | Removes the extension folder only. `PlayerDebugMode` is left unchanged. |
| `-Silent` | Prints nothing on success or failure. |

It never copies the README, `*.ps1`, `.debug`, `dist/`, `assets/` or the `ref-*` dumps.

### 1.2 Manual install

Enable CEP debug mode by setting the **String** value `PlayerDebugMode = 1` under each installed runtime:

| CEP runtime | Registry key |
| --- | --- |
| CEP 11 | `HKEY_CURRENT_USER\Software\Adobe\CSXS.11` |
| CEP 10 | `HKEY_CURRENT_USER\Software\Adobe\CSXS.10` |
| CEP 9 | `HKEY_CURRENT_USER\Software\Adobe\CSXS.9` |

Then extract `dist/Tony-Tools-1.1.0.zip` into `%APPDATA%\Adobe\CEP\extensions` (it contains a top-level `Tony-Tools/` folder) and restart After Effects.

### 1.3 Signed installation

Build a signed package with `package.ps1 -Sign` (see [Packaging](#4-packaging)) and install it with Extension Manager. A self-signed certificate may still be treated as untrusted by some CEP versions; if so, trust the certificate or use the development install.

## 2. Use the panel

### Header and status

- **Reload Script** reloads the panel and the ExtendScript host.
- **CACHE** scans Adobe's shared **Media Cache** folders (`%APPDATA%\Adobe\Common\Media Cache` and `...\Media Cache Files`), lists the items and deletes only what is there. Files locked by After Effects are skipped and reported. No other folder is touched.
- **Settings** changes theme, accent and darkness, and hosts the Diagnostics self-test.
- The status bar shows the AE version or `NO HOST // BROWSER PREVIEW` when opened outside CEP, and the panel version (`v1.1.0`).

### Host calls

Every host call runs inside one paired undo group and restores layer locks. A second click while a call is running gets a "Still working" toast (never a silent drop), the action buttons dim, and a call that never returns times out after 20 seconds with an error toast.

## 3. Checks

```powershell
powershell -ExecutionPolicy Bypass -File check.ps1
```

`check.ps1` verifies:

1. `CSXS/manifest.xml` parses and declares an extension id.
2. Version consistency: manifest bundle version, manifest extension version, `PANEL_VERSION` in `js/main.js` and `data-version` in `index.html` all agree (1.1.0).
3. No duplicate element ids in `index.html`.
4. Every `$id("...")` / `getElementById("...")` call site in `js/main.js` exists in `index.html`.
5. Every `data-tab` has a matching `page-*` element, and every `page-*` has a tab.
6. Every host function parsed from `main.js` (`callHost`, `evalScript`) is defined exactly once in `host.jsx`, and no host function is defined twice.
7. Braces and parentheses balance with comments, string literals and regex literals removed.

It exits non-zero when a check fails.

## 4. Packaging

`package.ps1` builds from an explicit runtime allowlist: `CSXS`, `css`, `js`, `jsx`, `index.html` and the MIT `LICENSE`. The README, any `*.ps1`, `.debug`, `dist/`, `assets/` and the `ref-*` dumps are rejected by the post-build validation.

### Unsigned zip

```powershell
powershell -ExecutionPolicy Bypass -File package.ps1
```

Writes `dist/Tony-Tools-<version>.zip` with a top-level `Tony-Tools/` folder, then re-opens the archive, checks every required entry is present and fails if any non-runtime file is inside.

### Signed .zxp

```powershell
powershell -ExecutionPolicy Bypass -File package.ps1 -Sign `
  -CertificatePath C:\certs\Tony-Tools.p12 `
  -CertificatePassword '<password>' `
  -ZXPSignCmdPath C:\tools\ZXPSignCmd.exe `
  -TimestampUrl http://timestamp.digicert.com
```

`-CertificatePath` and `-CertificatePassword` are required with `-Sign`. `-ZXPSignCmdPath` can be omitted when `ZXPSignCmd.exe` is on `PATH` or `ZXPSIGNCMD_PATH` points at it. The script stages the payload, signs it, then runs `ZXPSignCmd -verify` before reporting success. Signing is not possible on Linux and must never be faked: a `.zxp` needs the certificate owner's `.p12` and password.

For a self-signed certificate:

```text
ZXPSignCmd -selfSignedCert US CA "Your Company" "Tony's Tools" <password> Tony-Tools.p12
```

### Release workflow

`.github/workflows/release.yml` runs on `release: created` (and manually via `workflow_dispatch` with a tag). On `windows-latest` it builds the zip with `package.ps1`, downloads `ZXPSignCmd` from `Adobe-CEP/CEP-Resources`, and signs the `.zxp` with `package.ps1 -Sign` when the repository secrets **`CERT_P12_BASE64`** and **`CERT_PASSWORD`** exist. Both assets are attached with `softprops/action-gh-release`.

If the secrets are absent, the workflow still builds the zip, prints a warning that no signed `.zxp` was produced, and attaches the zip only. It never invents a certificate.

## 5. Debugging

With `.debug` present in the extension folder, open Chrome at `http://localhost:8092` while the panel runs to inspect the DOM, console and ExtendScript responses.

## 6. Troubleshooting

| Problem | Likely cause and fix |
| --- | --- |
| The panel shows "Not running inside After Effects" | The page is open in a normal browser, not in CEP. Install the panel and open it from **Window > Extensions**. |
| The status bar says `HOST // OFFLINE` or `SCRIPT ERROR` | CEP is present but `ping()` did not answer. Press **Reload Script**; if it persists, check that `jsx/host.jsx` is present and run **Settings → Run Self-Test**. |
| The panel is missing from **Window > Extensions** | `PlayerDebugMode` is not set for the installed CEP runtime, the folder is one level too deep, or AE was not restarted. `install.ps1 -Repair` fixes the folder and the registry value. |
| A tool reports skipped layers | Locked layers, layers without enough keyframes, or unprecompose targets that contain text/shape/camera/light/null/adjustment layers are skipped by design and named in the result. |
| **Unprecompose** refuses a precomp | Its source contains layers that cannot be recreated without data loss. The precomp is left intact; the result names those layers. |
| **Split At Markers** splits nothing | The selected layers do not span any tool marker. Generate beat markers first, or switch to the fixed interval (and check the interval is shorter than the layer). |
| **Align/Fit Clips To Beats** says there are no beat markers | Only markers created by this tool count. Regenerate them on the Beats tab; user markers are ignored on purpose. |
| The BPM readout stays at `--` | Fewer than two beats were detected. Lower **Prominence**, try **All Beats**, or reduce **Every Nth beat**. |
| Captions say a line limit was hit | The caption needed more lines than **Max lines** allows. Those captions are compacted; increase **Max lines** or **Max chars / line** for cleaner wrapping. |
| Auto-time captions reports no amplitude layer | Open the Beats tab and run **Generate Audio Amplitude Layer** (or Animation > Keyframe Assistant > Convert Audio to Keyframes), then retry. |
| "Convert Audio to Keyframes" is not found | The menu id is English-only. The tool selects the layer and reports the AE UI language; run the command manually on the named layer and refresh. |
| The presets list is empty | AE's User Presets folder was not found. Use the folder button (CEP picker) or paste the path; both Documents and OneDrive Documents are probed. |
| Media Cache items are skipped | After Effects has those files open. Close AE (or stop playback) and run **CACHE** again. |
| Twixtor speed looks wrong | Speed is a constant remap: `duration × speed`. 100 = normal, 40 = 40% slow motion, 200 = double speed. |
| Easing was applied to unexpected keys | The tool recurses into all animated properties. Select the keys first to limit the pass; re-running is safe (idempotent). |
| `ZXPSignCmd.exe was not found` | Pass `-ZXPSignCmdPath`, set `ZXPSIGNCMD_PATH`, or add it to `PATH`. |
| The signed `.zxp` is rejected | Check the certificate and timestamp, rebuild with `-TimestampUrl`, and confirm the certificate is valid for code signing. |

## 7. Safety and limitations

- Host operations run inside undo groups and restore layer lock state. Test new workflows on a copy of the project.
- Tools act on the active comp and current selection. Locked layers are unlocked only where required and relocked afterwards.
- Twixtor precomp resizing is opt-in and is skipped when the comp is referenced elsewhere. Comp frame blending/motion blur are restored after the run.
- Marker tagging: generated markers end their comment with `[tt]`. Clear/align/split ignore untagged markers (a legacy name pass still removes old `Beat` markers created by earlier versions).
- User presets are `.ffx` files from your own presets folder. Apply only presets you trust.
- The panel makes no network requests, includes no telemetry, and stores no credentials. Settings and prompt preferences live in the panel's `localStorage`.
- ES5 panel JavaScript and ES3-compatible ExtendScript are intentional (CEP 9 / Chromium and ExtendScript).
- The certificate password is passed to ZXPSignCmd on its command line; keep release signing on a trusted machine.

## 8. What was checked locally

This release was prepared on Linux, without After Effects and without PowerShell. The checks below were actually run; nothing here claims live AE verification.

- `node --check js/main.js` — **passed**.
- `node --check js/CSInterface.js` — **passed**.
- `node --check jsx/host.jsx` — Node 24 refuses the `.jsx` extension (`ERR_UNKNOWN_FILE_EXTENSION`), so the byte-identical file was copied to `/tmp/host-check.js` and `node --check /tmp/host-check.js` **passed**.
- `check.ps1` — **not run**: `pwsh`/`powershell` is not installed in this environment. Its seven checks were ported one-to-one to a throwaway Node script (`/tmp/check-port.js`) and run against the repository: manifest parse, version consistency (1.1.0 in manifest, `main.js`, `index.html`), 123 unique element ids, 108 `$id(...)` call sites resolved, 5 tab/page pairs, 29 host functions defined exactly once, no duplicate definitions, and balanced braces/parentheses in both scripts. **All passed.** The real `check.ps1` has not been executed.
- Runtime archive — built with `zip` using exactly `package.ps1`'s allowlist. `dist/Tony-Tools-1.1.0.zip` has **12 entries** (7 files plus 5 directory entries), all required files present, and no README, `*.ps1`, `.debug`, `dist/`, `assets/` or `ref-*` entries.
- `package.ps1` — not run interactively (no PowerShell here), but it **did run on `windows-latest` in the release workflow** and built the published `Tony-Tools-1.1.0.zip`. Downloaded back, that archive contains exactly the seven runtime files (`CSXS/manifest.xml`, `index.html`, `css/styles.css`, `js/CSInterface.js`, `js/main.js`, `jsx/host.jsx`, `LICENSE`) and nothing else. `check.ps1` has still never been executed.
- `index.html` — rendered once in Chromium with `styles.css`, `CSInterface.js` and `main.js` inlined: the panel draws, the **"Not running inside After Effects"** banner is visible, the status bar reads `NO HOST // BROWSER PREVIEW`, the displayed version is `v1.1.0`, and the page reported no JavaScript errors. The static preview URL itself required sign-in, so the browser check used the local files.

**Not tested here:** any After Effects host operation (captions, unprecompose, split, beats, Twixtor, easing), CEP 9 on Node 8.6, the CEP folder picker, Media Cache deletion, and `.zxp` signing. Those require After Effects, CEP and the certificate owner's `.p12`.

## 9. License

Released under the [MIT License](LICENSE).

## Quick command reference

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1 -Repair
powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
powershell -ExecutionPolicy Bypass -File check.ps1
powershell -ExecutionPolicy Bypass -File package.ps1
powershell -ExecutionPolicy Bypass -File package.ps1 -Sign -CertificatePath .\cert.p12 -CertificatePassword '<password>'
```
