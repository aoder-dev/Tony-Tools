/* AE Layer Tools — panel frontend (ES5-compatible for CEP).
   Communication layer: callHost(fnCall) → evalScript → host.jsx, with busy-guard
   to prevent duplicate clicks during a running host operation. */

(function () {
    "use strict";

    var PANEL_VERSION = "1.1.0";
    var HOST_CALL_TIMEOUT_MS = 20000;

    var cs = new CSInterface();
    var busy = false;
    var hostState = { inHost: false, appName: "", appVersion: "", pinged: false };

    // ---------------- host bridge ----------------
    // A second click while a host call is running gets a toast (never a silent
    // drop), the panel dims its action buttons, and a hung script times out.
    function callHost(script, cb) {
        if (busy) {
            toast("Still working", "warn", "Wait for the current After Effects operation to finish.");
            return;
        }
        busy = true;
        document.body.classList.add("host-busy");
        var settled = false;
        var timer = setTimeout(function () {
            if (settled) return;
            settled = true;
            busy = false;
            document.body.classList.remove("host-busy");
            toast("After Effects did not answer", "error",
                "The script timed out after " + Math.round(HOST_CALL_TIMEOUT_MS / 1000) + "s. Reload Script and try again.");
        }, HOST_CALL_TIMEOUT_MS);
        cs.evalScript(script, function (result) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            busy = false;
            document.body.classList.remove("host-busy");
            var r = (result || "").trim();
            if (r === CSInterface.EVAL_SCRIPT_ERROR) {
                toast("Script error", "error", "ExtendScript failed to run. Reload Script and check the comp.");
                return;
            }
            cb(r);
        });
    }

    function isErr(r) { return /^error[:\s]/i.test((r || "").trim()); }

    // Build a safe double-quoted JS string literal for evalScript.
    function jsString(s) {
        return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')
            .replace(/\r/g, "\\r").replace(/\n/g, "\\n") + '"';
    }

    // Host connection: CSInterface.getHostEnvironment plus a ping() round trip.
    function setHostBanner(visible, message) {
        var banner = $id("host-banner");
        if (message) banner.querySelector("span").textContent = message;
        banner.classList.toggle("hidden", !visible);
    }

    function detectHost() {
        var hasCep = !!(window.__adobe_cep__ && typeof window.__adobe_cep__.evalScript === "function");
        if (!hasCep) {
            hostState.inHost = false;
            setHostBanner(true, "Not running inside After Effects - panel preview only. Host tools are unavailable.");
            $id("status-text").textContent = "NO HOST // BROWSER PREVIEW";
            $id("host-info").textContent = "Not running inside After Effects (window.__adobe_cep__ is unavailable).";
            document.body.classList.add("no-host");
            return;
        }
        var env = null;
        try { env = cs.getHostEnvironment(); } catch (eEnv) { env = null; }
        hostState.inHost = !!env;
        hostState.appName = env && env.appName ? String(env.appName) : "";
        hostState.appVersion = env && env.appVersion ? String(env.appVersion) : "";
        if (env) {
            document.body.classList.remove("no-host");
            setHostBanner(false);
            $id("status-text").textContent = "AE " + hostState.appVersion + " // CONNECTING";
        } else {
            setHostBanner(true, "CEP is present but After Effects did not report a host environment. Reload Script.");
            $id("status-text").textContent = "HOST // UNKNOWN";
        }
        $id("host-info").textContent = "Host: " + (hostState.appName || "unknown") + " " + (hostState.appVersion || "");
        cs.evalScript("ping()", function (r) {
            var ok = String(r || "").trim() === "pong";
            hostState.pinged = ok;
            if (ok) {
                $id("status-text").textContent = env ? "AE " + hostState.appVersion + " // ONLINE" : "AE // ONLINE";
                $id("host-info").textContent = "Host: " + (hostState.appName || "unknown") + " " + (hostState.appVersion || "") + " (ping ok)";
            } else {
                $id("status-text").textContent = env ? "AE " + hostState.appVersion + " // SCRIPT ERROR" : "HOST // OFFLINE";
                $id("host-info").textContent = "Host: " + (hostState.appName || "unknown") + " " + (hostState.appVersion || "") + " (ping failed)";
                if (env) setHostBanner(true, "Connected to CEP but the host script did not answer. Reload Script, then check Window > Extensions.");
            }
        });
    }

    // ---------------- toasts ----------------
    function toast(title, type, description) {
        var wrap = document.getElementById("toast-wrap");
        var el = document.createElement("div");
        el.className = "toast " + (type || "info");
        el.innerHTML = "<span><b>" + escapeHtml(title) + "</b>" +
            (description ? "<br/>" + escapeHtml(description) : "") + "</span>" +
            '<span class="toast-close">✕</span>';
        el.querySelector(".toast-close").onclick = function () { wrap.removeChild(el); };
        wrap.appendChild(el);
        setTimeout(function () {
            if (el.parentNode) wrap.removeChild(el);
        }, 4500);
    }

    function escapeHtml(s) {
        return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function $id(id) { return document.getElementById(id); }

    function num(id, fallback) {
        var v = parseFloat($id(id).value);
        return isNaN(v) ? fallback : v;
    }

    // ---------------- tabs ----------------
    var tabs = document.querySelectorAll(".main-tab");
    for (var t = 0; t < tabs.length; t++) {
        tabs[t].addEventListener("click", function () {
            var name = this.getAttribute("data-tab");
            for (var i = 0; i < tabs.length; i++) tabs[i].classList.remove("active");
            this.classList.add("active");
            var pages = document.querySelectorAll(".tab-page");
            for (var p = 0; p < pages.length; p++) pages[p].classList.remove("active");
            $id("page-" + name).classList.add("active");
        });
    }

    // ---------------- header ----------------
    $id("btn-reload").addEventListener("click", function () { location.reload(); });

    // settings dialog
    $id("btn-settings").addEventListener("click", function () { $id("dlg-settings").classList.remove("hidden"); });
    $id("btn-close-settings").addEventListener("click", function () { $id("dlg-settings").classList.add("hidden"); });

    // ---------------- global theme system ----------------
    // Presets coordinate accent + darkness. Custom accent/darkness override the preset.
    var THEMES = {
        charcoal:   { accent: "#C4453C", darkness: 0 },
        midnight:   { accent: "#5E8FA0", darkness: 1 },
        amber:      { accent: "#C9954B", darkness: 0 },
        violet:     { accent: "#8E6FA8", darkness: 0 },
        teal:       { accent: "#5E8FA0", darkness: 0 },
        monochrome: { accent: "#B0A090", darkness: 0 }
    };
    var DARKNESS = [
        { bg: "#000000", bg2: "#0B0C0D", panel: "#101113", input: "#08090A", border: "#2A2B2E", soft: "#1A1B1E" },
        { bg: "#000000", bg2: "#0D0F11", panel: "#131517", input: "#0A0C0D", border: "#2E3134", soft: "#1D1F22" },
        { bg: "#141618", bg2: "#1C1F21", panel: "#222527", input: "#181B1D", border: "#383C40", soft: "#2A2E32" },
        { bg: "#1E2225", bg2: "#272B2F", panel: "#2E3337", input: "#24282B", border: "#454B50", soft: "#353B40" }
    ];

    function hexToRgb(hex) {
        var h = hex.replace("#", "");
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        var n = parseInt(h, 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    function applyAccent(hex) {
        var rgb = hexToRgb(hex);
        var root = document.documentElement.style;
        root.setProperty("--accent", hex);
        root.setProperty("--accent-soft", "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", 0.13)");
        root.setProperty("--accent-line", "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", 0.38)");
        // derive readable text color on accent
        var lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
        root.setProperty("--on-accent", lum > 150 ? "#16130C" : "#F2F1EE");
        // mark active swatch
        var sw = document.querySelectorAll("#accent-swatches .swatch");
        for (var i = 0; i < sw.length; i++) {
            sw[i].classList.toggle("active", sw[i].getAttribute("data-accent").toLowerCase() === hex.toLowerCase());
        }
        try { $id("accent-picker").value = hex; } catch (e) {}
    }

    function applyDarkness(idx) {
        var d = DARKNESS[Math.max(0, Math.min(3, idx))];
        var root = document.documentElement.style;
        root.setProperty("--bg", d.bg);
        root.setProperty("--bg2", d.bg2);
        root.setProperty("--panel", d.panel);
        root.setProperty("--input", d.input);
        root.setProperty("--border", d.border);
        root.setProperty("--border-soft", d.soft);
    }

    function applyTheme(name, accentOverride, darknessOverride) {
        var t = THEMES[name] || THEMES.charcoal;
        // Themes are applied through the CSS variables; the old theme-* class
        // toggles were overridden by those inline variables and did nothing.
        applyAccent(accentOverride || t.accent);
        applyDarkness(darknessOverride !== undefined ? darknessOverride : t.darkness);
        try { localStorage.setItem("aelt_theme2", JSON.stringify({ theme: name, accent: accentOverride || t.accent, darkness: darknessOverride !== undefined ? darknessOverride : t.darkness })); } catch (e) {}
    }

    $id("sel-theme").addEventListener("change", function () {
        applyTheme(this.value);
        this.blur();
    });
    var swatches = document.querySelectorAll("#accent-swatches .swatch");
    for (var sw = 0; sw < swatches.length; sw++) {
        swatches[sw].addEventListener("click", function () {
            // keep current preset/darkness, override accent only
            var cur = { theme: "charcoal", accent: "#C4453C", darkness: 0 };
            try { cur = JSON.parse(localStorage.getItem("aelt_theme2")) || cur; } catch (e) {}
            applyTheme(cur.theme, this.getAttribute("data-accent"), cur.darkness);
        });
    }
    $id("accent-picker").addEventListener("input", function () {
        var cur = { theme: "charcoal", accent: "#C4453C", darkness: 0 };
        try { cur = JSON.parse(localStorage.getItem("aelt_theme2")) || cur; } catch (e) {}
        applyTheme(cur.theme, this.value, cur.darkness);
    });
    $id("darkness-range").addEventListener("input", function () {
        var cur = { theme: "charcoal", accent: "#C4453C", darkness: 0 };
        try { cur = JSON.parse(localStorage.getItem("aelt_theme2")) || cur; } catch (e) {}
        applyTheme(cur.theme, cur.accent, parseInt(this.value, 10));
    });

    // restore saved appearance
    try {
        var savedTheme = JSON.parse(localStorage.getItem("aelt_theme2"));
        if (savedTheme) {
            applyTheme(savedTheme.theme, savedTheme.accent, savedTheme.darkness);
            $id("sel-theme").value = savedTheme.theme || "charcoal";
            $id("darkness-range").value = String(savedTheme.darkness !== undefined ? savedTheme.darkness : 0);
        }
    } catch (e) {}

    // ---------------- cache dialog (Adobe Media Cache only, via CEP Node) ----------------
    // Reads a directory in a way that works on CEP 9 (Node 8.6, no withFileTypes).
    function readDirEntries(fs, path, dir) {
        var out = [];
        var entries = null;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { entries = null; }
        if (entries && entries.length && typeof entries[0].isDirectory === "function") {
            for (var i = 0; i < entries.length; i++) {
                out.push({ name: entries[i].name, isDir: entries[i].isDirectory(), isFile: entries[i].isFile() });
            }
            return out;
        }
        var names = [];
        try { names = fs.readdirSync(dir); } catch (e2) { return out; }
        for (var n = 0; n < names.length; n++) {
            var full = path.join(dir, names[n]);
            try {
                var st = fs.statSync(full);
                out.push({ name: names[n], isDir: st.isDirectory(), isFile: st.isFile() });
            } catch (e3) { /* skip entries we cannot stat */ }
        }
        return out;
    }

    function getNode() {
        var req = window.require || (window.cep_node && window.cep_node.require);
        if (!req) return null;
        try { return { fs: req("fs"), path: req("path"), os: req("os") }; } catch (e) { return null; }
    }

    var cacheState = { roots: [], items: [], bytes: 0 };

    function mediaCacheRoots(path, os) {
        var appData = "";
        try { appData = process.env.APPDATA || ""; } catch (eEnv) {}
        if (!appData) { try { appData = path.join(os.homedir(), "AppData", "Roaming"); } catch (eHome) { appData = ""; } }
        if (!appData) return [];
        return [
            path.join(appData, "Adobe", "Common", "Media Cache"),
            path.join(appData, "Adobe", "Common", "Media Cache Files")
        ];
    }

    function scanMediaCache() {
        cacheState = { roots: [], items: [], bytes: 0 };
        var node = getNode();
        var list = $id("cache-list");
        if (!node) {
            list.className = "status-box warn";
            list.textContent = "Node is not available in CEP, so the Media Cache cannot be scanned.";
            return;
        }
        var fs = node.fs, path = node.path;
        cacheState.roots = mediaCacheRoots(path, node.os);
        function walk(dir, depth, items) {
            if (depth > 3) return;
            var entries = readDirEntries(fs, path, dir);
            for (var i = 0; i < entries.length; i++) {
                var full = path.join(dir, entries[i].name);
                if (entries[i].isDir) items.push({ path: full, isDir: true });
                else if (entries[i].isFile) items.push({ path: full, isDir: false });
                if (entries[i].isDir) walk(full, depth + 1, items);
            }
        }
        var foundRoots = 0;
        for (var r = 0; r < cacheState.roots.length; r++) {
            if (!fs.existsSync(cacheState.roots[r])) continue;
            foundRoots++;
            walk(cacheState.roots[r], 0, cacheState.items);
        }
        if (!foundRoots) {
            list.className = "status-box warn";
            list.textContent = "No Adobe Media Cache folders found under %APPDATA%\\Adobe\\Common.";
            return;
        }
        for (var i2 = 0; i2 < cacheState.items.length; i2++) {
            try { cacheState.bytes += fs.statSync(cacheState.items[i2].path).size; } catch (eS) {}
        }
        renderCacheList();
    }

    function renderCacheList() {
        var list = $id("cache-list");
        if (!cacheState.items.length) {
            list.className = "status-box info";
            list.textContent = "Adobe's Media Cache folders are empty - nothing to clear.";
            return;
        }
        var names = [];
        for (var i = 0; i < cacheState.items.length && i < 6; i++) {
            names.push(cacheState.items[i].path.replace(/^.*[\\/]/, ""));
        }
        list.className = "status-box info";
        list.innerHTML = "<b>" + cacheState.items.length + " item(s), " + (cacheState.bytes / 1048576).toFixed(1) + " MB</b><br/>" +
            escapeHtml(names.join(", ")) + (cacheState.items.length > names.length ? ", ..." : "");
    }

    $id("btn-cache").addEventListener("click", function () {
        $id("dlg-cache").classList.remove("hidden");
        scanMediaCache();
    });
    $id("btn-close-cache").addEventListener("click", function () { $id("dlg-cache").classList.add("hidden"); });
    $id("btn-do-clear-cache").addEventListener("click", function () {
        var node = getNode();
        if (!node) { toast("Node not available", "error", "Enable Node in the CEP manifest to clear the disk cache."); return; }
        var fs = node.fs;
        // Deepest paths first so directories empty out before they are removed.
        var items = cacheState.items.slice(0).sort(function (a, b) { return b.path.length - a.path.length; });
        var removed = 0, skipped = 0, freed = 0;
        for (var i = 0; i < items.length; i++) {
            try {
                var st = fs.statSync(items[i].path);
                if (st.isDirectory()) {
                    fs.rmdirSync(items[i].path);
                } else {
                    fs.unlinkSync(items[i].path);
                    freed += st.size;
                }
                removed++;
            } catch (e) {
                // locked or still in use: leave it alone
                skipped++;
            }
        }
        $id("dlg-cache").classList.add("hidden");
        scanMediaCache();
        if (removed > 0) toast("Media Cache cleared", "success", "Removed " + removed + " item(s), freed " + (freed / 1048576).toFixed(1) + " MB." + (skipped ? " Skipped " + skipped + " locked item(s)." : ""));
        else toast(skipped ? "Media Cache busy" : "Media Cache empty", "info", skipped ? skipped + " item(s) are locked by another process. Close After Effects and try again." : "Nothing to clear.");
    });

    // Host state first, so the status bar and banner are real before any call.
    detectHost();

    // ---------------- stats ----------------
    function refreshStats() {
        if (!hostState.inHost) return;
        callHost("getCompStats()", function (r) {
            if (isErr(r)) { toast("Stats failed", "error", r); return; }
            try {
                var s = JSON.parse(r);
                $id("st-layers").textContent = s.totalLayers;
                $id("st-adj").textContent = s.adjustmentLayers;
                $id("st-nulls").textContent = s.nullLayers;
                $id("st-precomps").textContent = s.precompLayers;
                $id("st-text").textContent = s.textLayers;
                $id("st-fx").textContent = s.effectCount;
                $id("st-kf").textContent = s.keyframeCount;
                $id("st-topfx").textContent = s.mostUsedEffect || "--";
            } catch (e) {
                toast("Stats failed", "error", String(r));
            }
        });
    }
    $id("btn-refresh-stats").addEventListener("click", refreshStats);
    refreshStats();

    // ---------------- steppers ----------------
    var steppers = document.querySelectorAll(".stepper");
    for (var st = 0; st < steppers.length; st++) {
        (function (stepper) {
            var input = stepper.querySelector(".step-input");
            var btns = stepper.querySelectorAll(".step-btn");
            for (var b = 0; b < btns.length; b++) {
                btns[b].addEventListener("click", function () {
                    var dir = parseInt(this.getAttribute("data-dir"), 10);
                    var v = Math.max(1, Math.min(20, (parseInt(input.value, 10) || 1) + dir));
                    input.value = String(v);
                });
            }
            input.addEventListener("input", function () {
                input.value = input.value.replace(/[^\d]/g, "");
                if (!input.value) input.value = "1";
                var v = parseInt(input.value, 10) || 1;
                if (v < 1) { input.value = "1"; }
                if (v > 20) { input.value = "20"; }
            });
        })(steppers[st]);
    }

    // ---------------- layers tab ----------------
    $id("btn-stretch-kf").addEventListener("click", function () {
        callHost("stretchSelectedLayersKeyframesToLayer()", function (r) {
            if (isErr(r)) toast("Stretch failed", "error", r); else toast("Stretch KF", "success", r);
            refreshStats();
        });
    });
    $id("btn-trim-kf").addEventListener("click", function () {
        callHost("trimSelectedLayersToKeyframes()", function (r) {
            if (isErr(r)) toast("Trim failed", "error", r); else toast("Trim Layer", "success", r);
            refreshStats();
        });
    });
    $id("btn-precompose").addEventListener("click", function () {
        var mode = $id("sel-precomp-mode").value;
        try { localStorage.setItem("aelt_precompose_mode", mode); } catch (e) {}
        callHost('autoPreCompose("' + mode + '")', function (r) {
            if (isErr(r)) toast("Pre-compose failed", "error", r); else toast("Pre-compose", "success", r);
            refreshStats();
        });
    });
    try {
        var savedMode = localStorage.getItem("aelt_precompose_mode");
        if (savedMode) $id("sel-precomp-mode").value = savedMode;
    } catch (e) {}

    $id("btn-create-adj").addEventListener("click", function () {
        var count = parseInt($id("adj-count").value, 10) || 1;
        callHost('createAdjustmentLayers("Adjustment Layer", ' + count + ', true, "[]", false)', function (r) {
            if (isErr(r)) toast("Could not create adjustment layers", "error", r); else toast("Adjustment Layers", "success", r);
            refreshStats();
        });
    });
    $id("btn-create-null").addEventListener("click", function () {
        var count = parseInt($id("null-count").value, 10) || 1;
        callHost('createNullObjects("Null Control", ' + count + ')', function (r) {
            if (isErr(r)) toast("Could not create nulls", "error", r); else toast("Null Objects", "success", r);
            refreshStats();
        });
    });

    // ---------------- layer tools ----------------
    $id("btn-unprecompose").addEventListener("click", function () {
        callHost("unprecomposeSelected()", function (r) {
            if (isErr(r)) toast("Unprecompose failed", "error", r); else toast("Unprecompose", "success", r);
            refreshStats();
        });
    });
    $id("btn-precompose-each").addEventListener("click", function () {
        callHost("precomposeEachSelected()", function (r) {
            if (isErr(r)) toast("Pre-compose each failed", "error", r); else toast("Pre-compose each", "success", r);
            refreshStats();
        });
    });
    $id("btn-merge-layers").addEventListener("click", function () {
        callHost("mergeSelectedLayers()", function (r) {
            if (isErr(r)) toast("Merge failed", "error", r); else toast("Merge layers", "success", r);
            refreshStats();
        });
    });

    // ---------------- text utilities ----------------
    $id("btn-center-text").addEventListener("click", function () {
        callHost("centerTextLayers()", function (r) {
            if (isErr(r)) toast("Center text failed", "error", r); else toast("Text centered", "success", r);
            refreshStats();
        });
    });
    $id("btn-fit-text").addEventListener("click", function () {
        callHost("fitTextLayersToTitleSafe()", function (r) {
            if (isErr(r)) toast("Fit text failed", "error", r); else toast("Title safe", "success", r);
            refreshStats();
        });
    });
    $id("btn-copy-text-style").addEventListener("click", function () {
        callHost("copyTextStyle()", function (r) {
            if (isErr(r)) toast("Copy text style failed", "error", r); else toast("Text style copied", "success", r);
            refreshStats();
        });
    });

    // ---------------- user presets ----------------
    var presets = [];
    var PRESET_FAVS_KEY = "aelt_preset_favs";
    var PRESET_RECENTS_KEY = "aelt_preset_recents";

    function readStoredList(key) {
        try {
            var v = JSON.parse(localStorage.getItem(key));
            return v instanceof Array ? v : [];
        } catch (e) { return []; }
    }

    function writeStoredList(key, list) {
        try { localStorage.setItem(key, JSON.stringify(list)); } catch (e) {}
    }

    function toggleFavourite(path) {
        var favs = readStoredList(PRESET_FAVS_KEY);
        var at = favs.indexOf(path);
        if (at >= 0) favs.splice(at, 1); else favs.unshift(path);
        writeStoredList(PRESET_FAVS_KEY, favs.slice(0, 50));
    }

    function pushRecent(path) {
        var recents = readStoredList(PRESET_RECENTS_KEY);
        var at = recents.indexOf(path);
        if (at >= 0) recents.splice(at, 1);
        recents.unshift(path);
        writeStoredList(PRESET_RECENTS_KEY, recents.slice(0, 8));
    }

    // Favourites, recents, then category groups. Categories come from the folder
    // structure on every scan, so the grouping survives a refresh.
    function presetGroups(filtered) {
        var favs = readStoredList(PRESET_FAVS_KEY);
        var recents = readStoredList(PRESET_RECENTS_KEY);
        var byPath = {}, shown = {}, groups = [];
        for (var i = 0; i < filtered.length; i++) byPath[filtered[i].fullPath] = filtered[i];
        function addGroup(title, paths) {
            var items = [];
            for (var p = 0; p < paths.length; p++) {
                var item = byPath[paths[p]];
                if (!item || shown[item.fullPath]) continue;
                shown[item.fullPath] = true;
                items.push(item);
            }
            if (items.length) groups.push({ title: title, items: items });
        }
        addGroup("Favourites", favs);
        addGroup("Recent", recents);
        var cats = {}, names = [];
        for (var j = 0; j < filtered.length; j++) {
            var pr = filtered[j];
            if (shown[pr.fullPath]) continue;
            var cat = pr.category || "User";
            if (!cats[cat]) { cats[cat] = []; names.push(cat); }
            cats[cat].push(pr);
        }
        names.sort();
        for (var c = 0; c < names.length; c++) groups.push({ title: names[c], items: cats[names[c]] });
        return groups;
    }

    function renderPresets() {
        var q = $id("preset-search").value.trim().toLowerCase();
        $id("btn-clear-search").classList.toggle("hidden", !q);
        var list = $id("preset-list");
        var filtered = q ? presets.filter(function (p) {
            return p.name.toLowerCase().indexOf(q) >= 0 || (p.category || "").toLowerCase().indexOf(q) >= 0;
        }) : presets;
        if (presets.length === 0) {
            list.innerHTML = '<div class="empty-note">No presets</div>';
            return;
        }
        if (filtered.length === 0) {
            list.innerHTML = '<div class="empty-note">No presets match search</div>';
            return;
        }
        var groups = presetGroups(filtered);
        var favs = readStoredList(PRESET_FAVS_KEY);
        var html = "";
        for (var g = 0; g < groups.length; g++) {
            html += '<div class="preset-group">' + escapeHtml(groups[g].title) + "</div>";
            for (var i = 0; i < groups[g].items.length; i++) {
                var p = groups[g].items[i];
                var isFav = favs.indexOf(p.fullPath) >= 0;
                html += '<div class="preset-item" data-path="' + escapeHtml(p.fullPath) + '">' +
                    '<span class="preset-fav' + (isFav ? " active" : "") + '" data-fav-path="' + escapeHtml(p.fullPath) + '" title="Favourite">★</span>' +
                    '<span class="truncate">' + escapeHtml(p.name) + "</span>" +
                    '<span class="preset-cat">' + escapeHtml(p.category || "") + "</span></div>";
            }
        }
        list.innerHTML = html;
        var stars = list.querySelectorAll(".preset-fav");
        for (var s = 0; s < stars.length; s++) {
            stars[s].addEventListener("click", function (ev) {
                ev.stopPropagation();
                toggleFavourite(String(this.getAttribute("data-fav-path")));
                renderPresets();
            });
        }
        var items = list.querySelectorAll(".preset-item");
        for (var k = 0; k < items.length; k++) {
            items[k].addEventListener("click", function () {
                var path = String(this.getAttribute("data-path"));
                pushRecent(path);
                renderPresets();
                callHost("applyPresetPathToSelectedLayers(" + jsString(path) + ")", function (r) {
                    if (isErr(r)) toast("Could not apply preset", "error", r); else toast("Preset applied", "success", r);
                });
            });
        }
    }

    // Probe both the normal profile and OneDrive Documents for AE's folders.
    function presetCandidateFolders(path, os) {
        var homes = [];
        function addHome(h) { if (h && homes.indexOf(h) < 0) homes.push(h); }
        try { addHome(process.env.USERPROFILE); } catch (e1) {}
        try { addHome(os.homedir()); } catch (e2) {}
        try { addHome(process.env.OneDrive); } catch (e3) {}
        try { addHome(process.env.OneDriveConsumer); } catch (e4) {}
        var folders = [];
        for (var h = 0; h < homes.length; h++) {
            for (var y = 2026; y >= 2023; y--) {
                folders.push(path.join(homes[h], "Documents", "Adobe", "After Effects " + y, "User Presets"));
            }
            folders.push(path.join(homes[h], "Documents", "Adobe", "After Effects", "User Presets"));
        }
        return folders;
    }

    function loadPresets(folderOverride, quiet) {
        var node = getNode();
        if (!node) {
            $id("preset-list").innerHTML = '<div class="empty-note">Node not available - set the folder path from the host</div>';
            return;
        }
        var fs = node.fs, path = node.path;
        var folder = (folderOverride || "").trim() || "";
        if (!folder) {
            var candidates = presetCandidateFolders(path, node.os);
            for (var i = 0; i < candidates.length; i++) {
                try { if (fs.existsSync(candidates[i])) { folder = candidates[i]; break; } } catch (e) {}
            }
        }
        if (!folder || !fs.existsSync(folder)) {
            presets = [];
            renderPresets();
            if (!quiet) toast("No preset folder found", "info", "Use the folder button to choose your AE User Presets folder.");
            return;
        }
        try { localStorage.setItem("aelt_preset_folder", folder); } catch (e) {}
        var found = [];
        function walk(dir, cat, depth) {
            if (depth > 6) return;
            var entries = readDirEntries(fs, path, dir);
            for (var i = 0; i < entries.length; i++) {
                var full = path.join(dir, entries[i].name);
                if (entries[i].isDir) {
                    walk(full, entries[i].name || cat, depth + 1);
                } else if (entries[i].isFile && /\.ffx$/i.test(entries[i].name)) {
                    found.push({
                        id: full,
                        name: path.basename(entries[i].name, ".ffx"),
                        category: cat,
                        fullPath: full
                    });
                }
            }
        }
        walk(folder, "User", 0);
        found.sort(function (a, b) { return a.name.localeCompare(b.name); });
        presets = found;
        renderPresets();
        if (!quiet) toast("Presets loaded", "success", "Loaded " + found.length + " preset" + (found.length === 1 ? "" : "s") + ".");
    }

    $id("btn-refresh-presets").addEventListener("click", function () {
        var folder = "";
        try { folder = localStorage.getItem("aelt_preset_folder") || ""; } catch (e) {}
        loadPresets(folder);
    });
    $id("btn-choose-presets").addEventListener("click", function () {
        var cur = "";
        try { cur = localStorage.getItem("aelt_preset_folder") || ""; } catch (e) {}
        var chosen = "";
        // CEP 9 folder picker; the manual path prompt stays as the fallback.
        try {
            if (window.cep && window.cep.fs && typeof window.cep.fs.showOpenDialogEx === "function") {
                var res = window.cep.fs.showOpenDialogEx(false, true, "Choose the AE User Presets folder", cur || "", ["ffx"]);
                if (res && res.err === 0 && res.data && res.data.length) chosen = String(res.data[0]);
                else if (res && res.err === 0) return; // cancelled
            }
        } catch (ePicker) {}
        if (!chosen) {
            chosen = window.prompt("Paste the path to your AE User Presets folder:",
                cur || "C:\\Users\\<you>\\Documents\\Adobe\\After Effects 2024\\User Presets");
            if (!chosen) return;
            chosen = chosen.trim().replace(/^"(.*)"$/, "$1");
        }
        loadPresets(chosen);
    });
    var presetSearchTimer = null;
    $id("preset-search").addEventListener("input", function () {
        clearTimeout(presetSearchTimer);
        presetSearchTimer = setTimeout(renderPresets, 120);
    });
    $id("btn-clear-search").addEventListener("click", function () {
        $id("preset-search").value = "";
        renderPresets();
    });
    // auto-load on start
    (function () {
        var saved = "";
        try { saved = localStorage.getItem("aelt_preset_folder") || ""; } catch (e) {}
        loadPresets(saved, true);
    })();

    // ---------------- captions ----------------
    var CAPTION_PRESETS_KEY = "aelt_caption_presets";
    var CAPTION_LAST_KEY = "aelt_caption_preset_last";
    var CAPTION_BUILTINS = [
        { id: "clean", name: "Clean White", style: { font: "Arial-BoldMT", size: 60, fill: "#FFFFFF", strokeOn: false, strokeWidth: 0, strokeColor: "#000000", shadow: true, box: false, yPercent: 85, maxChars: 42, maxLines: 2 } },
        { id: "outline", name: "Bold Outline", style: { font: "Impact", size: 64, fill: "#FFFFFF", strokeOn: true, strokeWidth: 3, strokeColor: "#000000", shadow: false, box: false, yPercent: 85, maxChars: 38, maxLines: 2 } },
        { id: "boxed", name: "Boxed", style: { font: "Arial-BoldMT", size: 52, fill: "#FFFFFF", strokeOn: false, strokeWidth: 0, strokeColor: "#000000", shadow: false, box: true, boxColor: "#000000", boxOpacity: 60, yPercent: 82, maxChars: 40, maxLines: 2 } }
    ];
    var plannedTimings = [];

    // SS, SS.mmm, M:SS and H:MM:SS on the left of the pipe.
    function parseCaptionTime(value) {
        var s = String(value == null ? "" : value).trim().replace(",", ".");
        if (!s) return null;
        if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
        var parts = s.split(":");
        if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+(\.\d+)?$/.test(parts[1])) {
            return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
        }
        if (parts.length === 3 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1]) && /^\d+(\.\d+)?$/.test(parts[2])) {
            return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
        }
        return null;
    }

    // Rows keep their explicit times. A pipe-less line takes the next free slot,
    // so generated times never overlap (the old lines.length * 2 did).
    function readCaptionRows() {
        var raw = $id("caption-input").value;
        var rows = raw.split(/\r?\n/);
        var dur = num("caption-duration", 3);
        var out = [], nextFree = 0;
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i].trim();
            if (!row) continue;
            var start = null, text = row;
            var bar = row.indexOf("|");
            if (bar >= 0) {
                var time = parseCaptionTime(row.substring(0, bar));
                if (time !== null) {
                    start = time;
                    text = row.substring(bar + 1).trim();
                }
            }
            if (!text) continue;
            if (start === null) start = nextFree;
            out.push({ start: start, text: text });
            nextFree = Math.max(nextFree, start + dur);
        }
        return out;
    }

    function userCaptionPresets() {
        try {
            var v = JSON.parse(localStorage.getItem(CAPTION_PRESETS_KEY));
            return v instanceof Array ? v : [];
        } catch (e) { return []; }
    }

    function saveUserCaptionPresets(list) {
        try { localStorage.setItem(CAPTION_PRESETS_KEY, JSON.stringify(list)); } catch (e) {}
    }

    function allCaptionPresets() { return CAPTION_BUILTINS.concat(userCaptionPresets()); }

    function findCaptionPreset(id) {
        var list = allCaptionPresets();
        for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return null;
    }

    function captionStyleFromForm() {
        var strokeWidth = num("caption-stroke-width", 0);
        return {
            font: $id("caption-font").value || "Arial-BoldMT",
            size: num("caption-fontsize", 60),
            fill: $id("caption-fill").value || "#FFFFFF",
            strokeOn: strokeWidth > 0,
            strokeWidth: strokeWidth,
            strokeColor: $id("caption-stroke-color").value || "#000000",
            shadow: $id("caption-shadow").checked,
            box: $id("caption-box").checked,
            boxColor: "#000000",
            boxOpacity: 60,
            yPercent: num("caption-ypercent", 85),
            maxChars: Math.max(8, Math.round(num("caption-maxchars", 42))),
            maxLines: Math.max(1, Math.round(num("caption-maxlines", 2)))
        };
    }

    function applyCaptionStyleToForm(style) {
        var st = style || {};
        $id("caption-font").value = st.font || "Arial-BoldMT";
        if (st.size) $id("caption-fontsize").value = st.size;
        $id("caption-fill").value = st.fill || "#FFFFFF";
        $id("caption-stroke-width").value = st.strokeOn ? (st.strokeWidth || 2) : 0;
        $id("caption-stroke-color").value = st.strokeColor || "#000000";
        $id("caption-shadow").checked = !!st.shadow;
        $id("caption-box").checked = !!st.box;
        $id("caption-ypercent").value = st.yPercent || 85;
        if (st.maxChars) $id("caption-maxchars").value = st.maxChars;
        if (st.maxLines) $id("caption-maxlines").value = st.maxLines;
    }

    function fillCaptionPresets() {
        var sel = $id("sel-caption-preset");
        var list = allCaptionPresets();
        var html = "";
        for (var i = 0; i < list.length; i++) {
            html += '<option value="' + escapeHtml(list[i].id) + '">' + escapeHtml(list[i].name) + "</option>";
        }
        sel.innerHTML = html;
        var last = "";
        try { last = localStorage.getItem(CAPTION_LAST_KEY) || ""; } catch (e) {}
        var preset = findCaptionPreset(last) || list[0];
        if (preset) {
            sel.value = preset.id;
            applyCaptionStyleToForm(preset.style);
        }
    }

    $id("sel-caption-preset").addEventListener("change", function () {
        var preset = findCaptionPreset(this.value);
        if (!preset) return;
        applyCaptionStyleToForm(preset.style);
        try { localStorage.setItem(CAPTION_LAST_KEY, preset.id); } catch (e) {}
        // Applying a preset updates existing "Caption N -" layers in place.
        callHost("applyCaptionStyle(" + jsString(JSON.stringify(captionStyleFromForm())) + ")", function (r) {
            if (isErr(r)) toast("Caption preset", "info", "Preset loaded. " + r);
            else toast("Caption preset", "success", r);
        });
    });

    $id("btn-save-caption-preset").addEventListener("click", function () {
        var name = $id("caption-preset-name").value.trim();
        if (!name) { toast("Preset name needed", "error", "Type a name before saving."); return; }
        var id = "user-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        var list = userCaptionPresets();
        var style = captionStyleFromForm();
        var replaced = false;
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === id) { list[i] = { id: id, name: name, style: style }; replaced = true; }
        }
        if (!replaced) list.push({ id: id, name: name, style: style });
        saveUserCaptionPresets(list);
        fillCaptionPresets();
        $id("sel-caption-preset").value = id;
        try { localStorage.setItem(CAPTION_LAST_KEY, id); } catch (e) {}
        toast("Preset saved", "success", name);
    });

    $id("btn-delete-caption-preset").addEventListener("click", function () {
        var id = $id("sel-caption-preset").value;
        var list = userCaptionPresets();
        var kept = [], removed = false;
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === id) removed = true; else kept.push(list[i]);
        }
        if (!removed) { toast("Built-in preset", "info", "Built-in presets cannot be deleted."); return; }
        saveUserCaptionPresets(kept);
        fillCaptionPresets();
        toast("Preset deleted", "success");
    });

    $id("btn-apply-caption-style").addEventListener("click", function () {
        callHost("applyCaptionStyle(" + jsString(JSON.stringify(captionStyleFromForm())) + ")", function (r) {
            if (isErr(r)) toast("Caption style failed", "error", r); else toast("Caption style", "success", r);
        });
    });

    $id("btn-apply-captions").addEventListener("click", function () {
        var rows = readCaptionRows();
        if (rows.length === 0) { toast("No captions", "error", "Enter caption lines first."); return; }
        var dur = num("caption-duration", 3);
        var fs = num("caption-fontsize", 60);
        var lines = [];
        for (var i = 0; i < rows.length; i++) lines.push([rows[i].start, rows[i].text]);
        callHost("applyCaptions(" + jsString(JSON.stringify(lines)) + ", " + dur + ", " + fs + ", " +
            jsString(JSON.stringify(captionStyleFromForm())) + ")", function (r) {
            if (isErr(r)) toast("Apply captions failed", "error", r); else toast("Captions", "success", r);
            refreshStats();
        });
    });

    function requestCaptionTimings(apply) {
        var rows = readCaptionRows();
        if (rows.length === 0) { toast("No captions", "error", "Paste one caption per line first."); return; }
        var lines = [];
        for (var i = 0; i < rows.length; i++) lines.push(rows[i].text);
        var audioIdx = parseInt($id("sel-audio-layer").value, 10) || 0;
        var gap = num("caption-min-gap", 0.3);
        var block = num("caption-min-block", 0.8);
        var dur = num("caption-duration", 3);
        var box = $id("caption-timing-preview");
        callHost("planCaptionTimings(" + jsString(JSON.stringify(lines)) + ", " + gap + ", " + block + ", " + dur + ", " + audioIdx + ")", function (r) {
            if (isErr(r)) {
                var msg = String(r).replace(/^error[:\s]+/i, "");
                box.className = "status-box error";
                box.textContent = msg;
                toast("Timing failed", "error", msg);
                return;
            }
            var data;
            try { data = JSON.parse(r); } catch (e) { box.className = "status-box error"; box.textContent = String(r); return; }
            plannedTimings = data.timings || [];
            var preview = [];
            for (var p = 0; p < plannedTimings.length && p < 4; p++) {
                preview.push(Number(plannedTimings[p][0]).toFixed(2) + "s " + String(plannedTimings[p][1]).substring(0, 28));
            }
            box.className = "status-box success";
            box.textContent = "Preview: " + plannedTimings.length + " caption(s) from " + data.blocks + " block(s). " +
                preview.join(" / ") + (data.detail ? " - " + data.detail : "");
            if (apply && plannedTimings.length > 0) {
                callHost("applyCaptions(" + jsString(JSON.stringify(plannedTimings)) + ", " + dur + ", " +
                    $id("caption-fontsize").value + ", " + jsString(JSON.stringify(captionStyleFromForm())) + ")", function (r2) {
                    if (isErr(r2)) toast("Auto-time failed", "error", r2); else toast("Captions timed", "success", r2);
                    refreshStats();
                });
            }
        });
    }
    $id("btn-preview-timings").addEventListener("click", function () { requestCaptionTimings(false); });
    $id("btn-auto-timing").addEventListener("click", function () { requestCaptionTimings(true); });

    $id("btn-remove-captions").addEventListener("click", function () {
        callHost("removeCaptions()", function (r) {
            if (isErr(r)) toast("Remove captions failed", "error", r); else toast("Captions removed", "success", r);
            refreshStats();
        });
    });

    fillCaptionPresets();

    // ---------------- twixtor ----------------
    $id("btn-apply-twixtor").addEventListener("click", function () {
        var mode = $id("sel-twixtor-mode").value;
        var speed = num("twixtor-speed", 40);
        var res = $id("sel-twixtor-res").value === "source";
        callHost('applyTwixtorClips("' + mode + '", ' + speed + ", " + res + ")", function (r) {
            if (isErr(r)) toast(mode === "anime" ? "Twixtor Clips failed" : "Film Twixtor failed", "error", r);
            else toast("Twixtor", "success", r);
            refreshStats();
        });
    });
    $id("btn-align-beats").addEventListener("click", function () {
        callHost("alignClipsToBeats(false)", function (r) {
            if (isErr(r)) toast("Align to beats failed", "error", r); else toast("Aligned", "success", r);
        });
    });
    $id("btn-fit-beats").addEventListener("click", function () {
        callHost("alignClipsToBeats(true)", function (r) {
            if (isErr(r)) toast("Fit between beats failed", "error", r); else toast("Stretched", "success", r);
        });
    });
    $id("btn-split-markers").addEventListener("click", function () {
        var mode = $id("sel-split-mode").value;
        var interval = num("split-interval", 2);
        var toolOnly = $id("chk-split-tool-only").checked;
        callHost("splitLayersAtMarkers(" + jsString(mode) + ", " + interval + ", " + toolOnly + ")", function (r) {
            if (isErr(r)) toast("Split failed", "error", r); else toast("Layers split", "success", r);
            refreshStats();
        });
    });
    $id("btn-time-remap-graph").addEventListener("click", function () {
        $id("remap-card").classList.toggle("hidden");
    });
    $id("btn-close-remap").addEventListener("click", function () {
        $id("remap-card").classList.add("hidden");
    });

    // ---------------- bezier presets + canvas ----------------
    var PRESETS = [
        { id: "linear", name: "Linear", cp1x: 0.25, cp1y: 0.25, cp2x: 0.75, cp2y: 0.75 },
        { id: "ease", name: "Ease", cp1x: 0.25, cp1y: 0.1, cp2x: 0.25, cp2y: 1 },
        { id: "ease-in", name: "Ease In", cp1x: 0.42, cp1y: 0, cp2x: 1, cp2y: 1 },
        { id: "ease-out", name: "Ease Out", cp1x: 0, cp1y: 0, cp2x: 0.58, cp2y: 1 },
        { id: "ease-in-out", name: "Ease In Out", cp1x: 0.42, cp1y: 0, cp2x: 0.58, cp2y: 1 },
        { id: "smooth", name: "Smooth", cp1x: 0.4, cp1y: 0, cp2x: 0.2, cp2y: 1 },
        { id: "overshoot", name: "Overshoot", cp1x: 0.34, cp1y: 1.56, cp2x: 0.64, cp2y: 1 },
        { id: "snap", name: "Snap", cp1x: 0, cp1y: 1, cp2x: 0.5, cp2y: 1 },
        { id: "expo-out", name: "Expo Out", cp1x: 0.16, cp1y: 1, cp2x: 0.3, cp2y: 1 },
        { id: "expo-in", name: "Expo In", cp1x: 0.7, cp1y: 0, cp2x: 0.84, cp2y: 0 },
        { id: "back-in", name: "Back In", cp1x: 0.6, cp1y: -0.28, cp2x: 0.74, cp2y: 0.05 },
        { id: "back-out", name: "Back Out", cp1x: 0.26, cp1y: 0.95, cp2x: 0.4, cp2y: 1.28 }
    ];

    function fillPresetSelect(selId) {
        var sel = $id(selId);
        var html = "";
        for (var i = 0; i < PRESETS.length; i++) {
            html += '<option value="' + PRESETS[i].id + '">' + PRESETS[i].name + "</option>";
        }
        sel.innerHTML = html;
        sel.value = "ease";
    }
    fillPresetSelect("sel-remap-preset");
    fillPresetSelect("sel-graph-preset");

    function getPreset(selId) {
        var id = $id(selId).value;
        for (var i = 0; i < PRESETS.length; i++) if (PRESETS[i].id === id) return PRESETS[i];
        return PRESETS[1];
    }

    // canvas drawing
    function drawBezier(canvasId, cp, onEdit) {
        var canvas = $id(canvasId);
        var ctx = canvas.getContext("2d");
        var w = canvas.width, h = canvas.height;
        var pad = 28;
        var gridColor = "rgba(255,255,255,0.07)";
        var lineColor = "hsl(190, 90%, 55%)";
        var handleColor = "rgba(255,255,255,0.45)";

        // y range: -0.5..1.5 mapped into canvas with padding
        function toPx(x, y) {
            var px = pad + x * (w - 2 * pad);
            var py = h - pad - ((y + 0.5) / 2) * (h - 2 * pad);
            return [px, py];
        }

        function render() {
            ctx.clearRect(0, 0, w, h);
            ctx.strokeStyle = gridColor;
            ctx.lineWidth = 1;
            for (var g = 0; g <= 4; g++) {
                var gy = pad + (g / 4) * (h - 2 * pad);
                ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(w - pad, gy); ctx.stroke();
                var gx = pad + (g / 4) * (w - 2 * pad);
                ctx.beginPath(); ctx.moveTo(gx, pad); ctx.lineTo(gx, h - pad); ctx.stroke();
            }
            // axes box
            ctx.strokeStyle = "rgba(255,255,255,0.15)";
            ctx.strokeRect(pad, pad, w - 2 * pad, h - 2 * pad);

            // curve
            ctx.strokeStyle = lineColor;
            ctx.lineWidth = 2;
            ctx.beginPath();
            var steps = 80;
            for (var s = 0; s <= steps; s++) {
                var t = s / steps;
                var x = bezier(t, 0, cp.cp1x, cp.cp2x, 1);
                var y = bezier(t, 0, cp.cp1y, cp.cp2y, 1);
                var p = toPx(x, y);
                if (s === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
            }
            ctx.stroke();

            // handles
            var p0 = toPx(0, 0), p1 = toPx(cp.cp1x, cp.cp1y), p2 = toPx(cp.cp2x, cp.cp2y), p3 = toPx(1, 1);
            ctx.strokeStyle = handleColor;
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(p3[0], p3[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
            ctx.fillStyle = "hsl(190,90%,60%)";
            [p1, p2].forEach(function (pt) {
                ctx.beginPath(); ctx.arc(pt[0], pt[1], 5, 0, Math.PI * 2); ctx.fill();
            });
            ctx.fillStyle = "rgba(255,255,255,0.7)";
            [p0, p3].forEach(function (pt) {
                ctx.beginPath(); ctx.arc(pt[0], pt[1], 4, 0, Math.PI * 2); ctx.fill();
            });
        }

        function bezier(t, a, b, c, d) {
            var u = 1 - t;
            return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
        }

        // drag handles
        var dragging = null;
        function hit(mx, my) {
            var p1 = toPx(cp.cp1x, cp.cp1y), p2 = toPx(cp.cp2x, cp.cp2y);
            if (Math.abs(mx - p1[0]) < 10 && Math.abs(my - p1[1]) < 10) return 1;
            if (Math.abs(mx - p2[0]) < 10 && Math.abs(my - p2[1]) < 10) return 2;
            return null;
        }
        canvas.onmousedown = function (ev) {
            var r = canvas.getBoundingClientRect();
            var mx = (ev.clientX - r.left) * (canvas.width / r.width);
            var my = (ev.clientY - r.top) * (canvas.height / r.height);
            dragging = hit(mx, my);
        };
        canvas.onmousemove = function (ev) {
            var r = canvas.getBoundingClientRect();
            var mx = (ev.clientX - r.left) * (canvas.width / r.width);
            var my = (ev.clientY - r.top) * (canvas.height / r.height);
            if (!dragging) {
                canvas.style.cursor = hit(mx, my) ? "grab" : "crosshair";
                return;
            }
            function fromPx(px, py) {
                var x = Math.max(0, Math.min(1, (px - pad) / (w - 2 * pad)));
                var y = ((h - pad - py) / (h - 2 * pad)) * 2 - 0.5;
                return [Math.round(x * 100) / 100, Math.round(Math.max(-0.5, Math.min(1.5, y)) * 100) / 100];
            }
            var v = fromPx(mx, my);
            if (dragging === 1) { cp.cp1x = v[0]; cp.cp1y = v[1]; }
            else { cp.cp2x = v[0]; cp.cp2y = v[1]; }
            render();
            onEdit();
        };
        canvas.onmouseup = function () { dragging = null; };
        canvas.onmouseleave = function () { dragging = null; };

        render();
        return { render: render };
    }

    // remap-card editor
    var remapCp = { cp1x: 0.25, cp1y: 0.1, cp2x: 0.25, cp2y: 1 };
    var remapView = drawBezier("bezier-canvas", remapCp, function () {
        $id("bezier-input").value = remapCp.cp1x + ", " + remapCp.cp1y + ", " + remapCp.cp2x + ", " + remapCp.cp2y;
        $id("sel-remap-preset").value = "ease"; // nearest default marker; custom values remain in inputs
    });
    $id("sel-remap-preset").addEventListener("change", function () {
        var p = getPreset("sel-remap-preset");
        remapCp.cp1x = p.cp1x; remapCp.cp1y = p.cp1y; remapCp.cp2x = p.cp2x; remapCp.cp2y = p.cp2y;
        $id("bezier-input").value = p.cp1x + ", " + p.cp1y + ", " + p.cp2x + ", " + p.cp2y;
        remapView.render();
    });
    $id("bezier-input").addEventListener("change", function () {
        var parts = this.value.split(",").map(function (s) { return parseFloat(s.trim()); });
        if (parts.length === 4 && parts.every(function (n) { return !isNaN(n); })) {
            remapCp.cp1x = clamp(parts[0], 0, 1); remapCp.cp1y = clamp(parts[1], -0.5, 1.5);
            remapCp.cp2x = clamp(parts[2], 0, 1); remapCp.cp2y = clamp(parts[3], -0.5, 1.5);
            remapView.render();
        }
    });
    $id("btn-copy-bezier").addEventListener("click", function () {
        copyText("cubic-bezier(" + $id("bezier-input").value + ")");
    });
    $id("btn-read-easing").addEventListener("click", function () {
        callHost("readEasingFromAE()", function (r) {
            if (isErr(r)) { toast("Read Values failed", "error", r); return; }
            try {
                var g = JSON.parse(r);
                remapCp.cp1x = g.cp1x; remapCp.cp1y = g.cp1y; remapCp.cp2x = g.cp2x; remapCp.cp2y = g.cp2y;
                $id("bezier-input").value = g.cp1x + ", " + g.cp1y + ", " + g.cp2x + ", " + g.cp2y;
                remapView.render();
                toast("Read values from AE", "success", g.propertyName + " keys " + g.segmentStart + "-" + g.segmentEnd);
            } catch (e) {
                toast("Read Values failed", "error", String(r));
            }
        });
    });
    $id("btn-reset-easing").addEventListener("click", function () {
        $id("sel-remap-preset").dispatchEvent(new Event("change"));
        toast("Reset to preset", "success");
    });

    function easingCall(cp1x, cp1y, cp2x, cp2y) {
        // convert bezier control points to speed/influence approximation for setTemporalEaseAtKey
        var outInfluence = Math.round(clamp(cp1x, 0.01, 1) * 100 * 10) / 10;
        var inInfluence = Math.round(clamp(1 - cp2x, 0.01, 1) * 100 * 10) / 10;
        var startSlope = Math.round(clamp(cp1y / Math.max(cp1x, 0.01), 0, 3) * 100) / 100;
        var endSlope = Math.round(clamp((1 - cp2y) / Math.max(1 - cp2x, 0.01), 0, 3) * 100) / 100;
        callHost("applyEasingToKeyframes(" + cp1x + ", " + cp1y + ", " + cp2x + ", " + cp2y + ", " +
            outInfluence + ", " + inInfluence + ", " + startSlope + ", " + endSlope + ")", function (r) {
            if (isErr(r)) toast("Apply to Keyframes failed", "error", r); else toast("Easing applied", "success", r);
        });
    }
    $id("btn-apply-easing").addEventListener("click", function () {
        easingCall(remapCp.cp1x, remapCp.cp1y, remapCp.cp2x, remapCp.cp2y);
    });

    // graphs tab editor
    var graphCp = { cp1x: 0.25, cp1y: 0.1, cp2x: 0.25, cp2y: 1 };
    var graphView = drawBezier("graph-canvas", graphCp, function () {
        $id("graph-bezier-input").value = graphCp.cp1x + ", " + graphCp.cp1y + ", " + graphCp.cp2x + ", " + graphCp.cp2y;
    });
    $id("sel-graph-preset").addEventListener("change", function () {
        var p = getPreset("sel-graph-preset");
        graphCp.cp1x = p.cp1x; graphCp.cp1y = p.cp1y; graphCp.cp2x = p.cp2x; graphCp.cp2y = p.cp2y;
        $id("graph-bezier-input").value = p.cp1x + ", " + p.cp1y + ", " + p.cp2x + ", " + p.cp2y;
        graphView.render();
    });
    $id("graph-bezier-input").addEventListener("change", function () {
        var parts = this.value.split(",").map(function (s) { return parseFloat(s.trim()); });
        if (parts.length === 4 && parts.every(function (n) { return !isNaN(n); })) {
            graphCp.cp1x = clamp(parts[0], 0, 1); graphCp.cp1y = clamp(parts[1], -0.5, 1.5);
            graphCp.cp2x = clamp(parts[2], 0, 1); graphCp.cp2y = clamp(parts[3], -0.5, 1.5);
            graphView.render();
        }
    });
    $id("btn-graph-copy").addEventListener("click", function () {
        copyText("cubic-bezier(" + $id("graph-bezier-input").value + ")");
    });
    $id("btn-graph-read").addEventListener("click", function () {
        callHost("readEasingFromAE()", function (r) {
            if (isErr(r)) { toast("Read Values failed", "error", r); return; }
            try {
                var g = JSON.parse(r);
                graphCp.cp1x = g.cp1x; graphCp.cp1y = g.cp1y; graphCp.cp2x = g.cp2x; graphCp.cp2y = g.cp2y;
                $id("graph-bezier-input").value = g.cp1x + ", " + g.cp1y + ", " + g.cp2x + ", " + g.cp2y;
                graphView.render();
                toast("Read values from AE", "success", g.propertyName + " keys " + g.segmentStart + "-" + g.segmentEnd);
            } catch (e) {
                toast("Read Values failed", "error", String(r));
            }
        });
    });
    $id("btn-graph-reset").addEventListener("click", function () {
        $id("sel-graph-preset").dispatchEvent(new Event("change"));
        toast("Reset to preset", "success");
    });
    $id("btn-graph-linear").addEventListener("click", function () {
        $id("sel-graph-preset").value = "linear";
        $id("sel-graph-preset").dispatchEvent(new Event("change"));
        toast("Set to linear", "success");
    });
    $id("btn-graph-apply").addEventListener("click", function () {
        easingCall(graphCp.cp1x, graphCp.cp1y, graphCp.cp2x, graphCp.cp2y);
    });

    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

    function copyText(text) {
        try {
            var ta = document.createElement("textarea");
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
            toast("Copied", "success", text);
        } catch (e) {
            toast("Could not copy", "error", String(e));
        }
    }

    // ---------------- beats (BeatMark Pro) ----------------
    function setAmpStatus(text, cls) {
        var el = $id("amp-status");
        el.className = "status-box " + (cls || "info");
        el.textContent = text;
    }

    function refreshAudioLayers() {
        if (!hostState.inHost) return;
        var chosenAudio = parseInt($id("sel-audio-layer").value, 10) || 0;
        callHost("listAudioLayers(" + chosenAudio + ")", function (r) {
            if (isErr(r)) { setAmpStatus(String(r), "error"); return; }
            try {
                var s = JSON.parse(r);
                var sel = $id("sel-audio-layer");
                var prev = sel.value;
                var html = "";
                if (!s.layers || s.layers.length === 0) {
                    html = '<option value="">No audio layers</option>';
                } else {
                    for (var i = 0; i < s.layers.length; i++) {
                        html += '<option value="' + s.layers[i].index + '">' + escapeHtml(s.layers[i].name) + "</option>";
                    }
                }
                sel.innerHTML = html;
                // restore previous selection if still present
                for (var j = 0; j < sel.options.length; j++) {
                    if (sel.options[j].value === prev) { sel.value = prev; break; }
                }
                if (s.amp && s.amp.ok) {
                    setAmpStatus("Audio Amplitude detected - ready to analyze (" + s.amp.layerName + ", " + s.amp.numKeys + " keys)" +
                        (s.amp.candidates > 1 && s.amp.detail ? ". " + s.amp.detail : ""), "success");
                } else if (s.amp && s.amp.stage === "zero-keys") {
                    setAmpStatus("No usable amplitude keyframes found", "warn");
                } else {
                    setAmpStatus("No amplitude layer. Create it manually first.", "warn");
                }
            } catch (e) {
                setAmpStatus(String(r), "error");
            }
        });
    }
    $id("btn-refresh-audio").addEventListener("click", refreshAudioLayers);

    // Generate Audio Amplitude Layer: runs AE's real Convert Audio to Keyframes.
    // Requires the audio layer to be selected in the timeline (AE's command acts
    // on the layer selection, not a dropdown). Two-phase reuse/regenerate.
    $id("btn-gen-amp").addEventListener("click", function () {
        var audioIdx = parseInt($id("sel-audio-layer").value, 10) || 0;
        if (!audioIdx) { toast("Select an audio layer", "error", "Pick an audio layer from the dropdown first."); return; }
        callHost("generateAudioAmplitudeLayer(false, " + audioIdx + ")", function (r) {
            if (isErr(r)) { toast("Generate Audio Amplitude failed", "error", r); return; }
            try {
                var s = JSON.parse(r);
                if (s.confirm && s.reuse) {
                    var ok = window.confirm(s.message + "\n\nReuse it, or regenerate a new one?");
                    if (ok) { toast("Amplitude reused", "info", s.message); refreshAudioLayers(); return; }
                    callHost("generateAudioAmplitudeLayer(true, " + audioIdx + ")", function (r2) {
                        if (isErr(r2)) toast("Generate Audio Amplitude failed", "error", r2);
                        else toast("Audio Amplitude", "success", r2);
                        refreshAudioLayers();
                    });
                } else {
                    toast("Audio Amplitude", "success", String(r));
                    refreshAudioLayers();
                }
            } catch (e) {
                toast("Audio Amplitude", "success", String(r));
                refreshAudioLayers();
            }
        });
    });

    // naming radios: only the selected mode's input is enabled; values preserved
    var namingRadios = document.querySelectorAll('input[name="naming"]');
    function updateNamingInputs() {
        var mode = "default";
        var radios = document.querySelectorAll('input[name="naming"]');
        for (var i = 0; i < radios.length; i++) if (radios[i].checked) mode = radios[i].value;
        $id("name-custom").disabled = mode !== "custom";
        $id("name-sequential").disabled = mode !== "sequential";
    }
    for (var n2 = 0; n2 < namingRadios.length; n2++) {
        namingRadios[n2].addEventListener("change", updateNamingInputs);
    }
    updateNamingInputs();

    $id("beat-prominence").addEventListener("input", function () {
        $id("beat-prominence-val").textContent = this.value;
    });

    $id("btn-generate-beats").addEventListener("click", function () {
        var audioIdx = parseInt($id("sel-audio-layer").value, 10) || 0;
        if (!audioIdx) { toast("Select an audio layer", "error", "Pick an audio layer from the dropdown first."); return; }
        var mode = $id("sel-beat-mode").value;
        var naming = "default", nameValue = "";
        var radios = document.querySelectorAll('input[name="naming"]');
        for (var i = 0; i < radios.length; i++) if (radios[i].checked) naming = radios[i].value;
        if (naming === "custom") nameValue = $id("name-custom").value.trim() || "Drop";
        if (naming === "sequential") nameValue = $id("name-sequential").value.trim() || "Scene";
        var coloring = "single", colorValue = $id("sel-marker-color").value;
        var cradios = document.querySelectorAll('input[name="coloring"]');
        for (var c = 0; c < cradios.length; c++) if (cradios[c].checked) coloring = cradios[c].value;
        var prominence = parseInt($id("beat-prominence").value, 10) || 5;
        var everyN = parseInt($id("beat-every").value, 10) || 1;
        var target = $id("sel-marker-target").value;
        var opts = JSON.stringify({
            audioIndex: audioIdx, mode: mode, naming: naming, nameValue: nameValue,
            coloring: coloring, colorValue: colorValue, prominence: prominence, everyN: everyN, target: target
        });
        callHost("generateBeatMarkers(" + JSON.stringify(opts) + ")", function (r) {
            var data = null;
            try { data = JSON.parse(r); } catch (e) {}
            if (isErr(r)) {
                toast("Generate Beat Markers failed", "error", r);
            } else if (data && data.ok) {
                var bpm = $id("beat-bpm");
                bpm.className = "status-box success";
                bpm.textContent = "BPM: " + (data.bpm > 0 ? data.bpm : "--") + " (" + data.beats + " beat(s) detected, " +
                    data.placed + " marker(s) on " + (data.target === "layer" ? "the audio layer" : "the comp") + ")";
                toast("Beat Markers", data.placed > 0 ? "success" : "info", data.message);
            } else {
                toast("Beat Markers", "success", r);
            }
            refreshAudioLayers();
        });
    });

    $id("btn-clear-tool-markers").addEventListener("click", function () {
        // pass the current naming settings so markers generated with a custom
        // name or sequential prefix are matched too
        var naming = "default", nameValue = "";
        var radios = document.querySelectorAll('input[name="naming"]');
        for (var i = 0; i < radios.length; i++) if (radios[i].checked) naming = radios[i].value;
        if (naming === "custom") nameValue = $id("name-custom").value.trim() || "Drop";
        if (naming === "sequential") nameValue = $id("name-sequential").value.trim() || "Scene";
        var args = ', "' + naming.replace(/"/g, '\\"') + '", "' + String(nameValue).replace(/"/g, '\\"') + '"';
        callHost("clearToolMarkers(" + args.replace(/^,\s*/, "") + ")", function (r) {
            if (isErr(r)) toast("Clear Markers failed", "error", r); else toast("Clear Markers", "info", r);
        });
    });

    $id("btn-remove-amp").addEventListener("click", function () {
        // first call asks the host what would be affected; confirm before deleting
        callHost('removeAmpLayers(false)', function (r) {
            if (isErr(r)) { toast("Remove Amp Layers failed", "error", r); return; }
            try {
                var s = JSON.parse(r);
                if (s.confirm) {
                    var ok = window.confirm("Remove " + s.layers.length + " Audio Amplitude layer(s)?\n\n" + s.layers.join("\n") + "\n\nOriginal audio sources will not be deleted.");
                    if (!ok) return;
                    callHost("removeAmpLayers(true)", function (r2) {
                        if (isErr(r2)) toast("Remove Amp Layers failed", "error", r2); else toast("Amp Layers", "success", r2);
                        refreshAudioLayers();
                    });
                } else {
                    toast("Amp Layers", "info", String(r));
                }
            } catch (e) {
                toast("Amp Layers", "info", String(r));
            }
        });
    });

    // ---------------- version + diagnostics ----------------
    $id("app-version").textContent = "v" + PANEL_VERSION;

    $id("btn-run-selftest").addEventListener("click", function () {
        var out = $id("selftest-output");
        callHost("selfTest()", function (r) {
            if (isErr(r)) {
                out.classList.remove("hidden");
                out.textContent = String(r);
                return;
            }
            var report;
            try { report = JSON.parse(r); } catch (e) {
                out.classList.remove("hidden");
                out.textContent = String(r);
                return;
            }
            var lines = [];
            var host = report.host || {};
            var project = report.project || {};
            var compInfo = report.comp || {};
            lines.push("After Effects " + (host.version || "?") + " (" + (host.language || "?") + ")");
            lines.push("Project: " + (project.open ? project.name + " (" + project.items + " items)" : "none"));
            lines.push("Comp: " + (compInfo.active ? compInfo.name + " (" + compInfo.layers + " layers @ " + compInfo.frameRate + " fps)" : "none active"));
            var funcs = host.functions || [];
            var missing = host.missing || [];
            lines.push("Host functions: " + (funcs.length - missing.length) + "/" + funcs.length + " present" +
                (missing.length ? " - MISSING: " + missing.join(", ") : ""));
            lines.push("");
            for (var i = 0; i < funcs.length; i++) {
                lines.push((funcs[i].present ? "ok   " : "MISS ") + funcs[i].name);
            }
            out.classList.remove("hidden");
            out.textContent = lines.join("\n");
            toast("Self-test", missing.length ? "error" : "success",
                missing.length ? "Missing: " + missing.join(", ") : "All host functions present.");
        });
    });

    // initial load
    refreshAudioLayers();

    // ---------------- keyboard shortcuts ----------------
    document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") {
            $id("dlg-settings").classList.add("hidden");
            $id("dlg-cache").classList.add("hidden");
        }
        if (ev.ctrlKey && ev.key === "r") { ev.preventDefault(); location.reload(); }
    });

})();
