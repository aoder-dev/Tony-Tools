/* Tony's Tools - native core loader (ES5, CEP 9-11).
 *
 * The panel's business logic lives in tony_core.node (Rust, Node-API 1). CEP
 * panels only expose require() when the manifest enables Node and mixed
 * context, so every failure path is explicit: the panel shows the reason and
 * refuses to run the Rust-backed tools rather than silently doing nothing.
 */
var TonyCore = (function () {
    "use strict";

    var core = null;
    var loadError = "";
    var loaded = false;

    var SYSTEM_PATH_EXTENSION = "extension";

    // CEP returns a file:// URI (e.g. file:///C:/...). Node needs a plain path.
    function plainPath(value) {
        var path = String(value == null ? "" : value);
        if (!path) return "";
        try { path = decodeURI(path); } catch (e) { /* keep the raw value */ }
        if (path.indexOf("file://") === 0) path = path.slice(7);
        // Windows keeps a leading slash (file:///C:/... -> /C:/...). macOS needs it.
        if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
        return path;
    }

    // js/CSInterface.js is a minimal shim and does not implement getSystemPath,
    // so ask the CEP bridge first, then fall back to the panel document URL.
    function extensionDirectory() {
        var cep = null;
        try { cep = window.__adobe_cep__; } catch (e0) { cep = null; }
        if (cep && typeof cep.getSystemPath === "function") {
            try {
                var fromCep = plainPath(cep.getSystemPath(SYSTEM_PATH_EXTENSION));
                if (fromCep) return fromCep.replace(/\\/g, "/");
            } catch (e1) { /* fall through */ }
        }
        try {
            var cs = new CSInterface();
            if (cs && typeof cs.getSystemPath === "function") {
                var fromCs = plainPath(cs.getSystemPath(SYSTEM_PATH_EXTENSION));
                if (fromCs) return fromCs.replace(/\\/g, "/");
            }
        } catch (e2) { /* fall through */ }
        try {
            var loc = window.location || location;
            var href = String((loc && loc.href) || "");
            if (href.indexOf("file://") === 0) {
                var file = plainPath(href);
                var cut = file.lastIndexOf("/");
                if (cut > 0) return file.slice(0, cut);
            }
        } catch (e3) { /* no usable location */ }
        return "";
    }

    function platformTag() {
        var platform = "", arch = "";
        try {
            platform = String(process.platform || "");
            arch = String(process.arch || "");
        } catch (e) {
            return "";
        }
        if (!platform) return "";
        return platform + "-" + (arch || "x64");
    }

    function nodeRequire() {
        try {
            if (typeof require === "function") return require;
        } catch (e1) { /* fall through to the CEP bridge */ }
        try {
            if (window.cep_node && typeof window.cep_node.require === "function") {
                return window.cep_node.require;
            }
        } catch (e2) { /* not available */ }
        return null;
    }

    function load() {
        if (loaded) return core;
        loaded = true;

        var req = nodeRequire();
        if (!req) {
            loadError = "Node.js is not available in this panel. The manifest must enable --enable-nodejs and --mixed-context.";
            return null;
        }
        var tag = platformTag();
        if (!tag) {
            loadError = "Could not detect the operating system from the CEP Node runtime.";
            return null;
        }
        var base = extensionDirectory();
        if (!base) {
            loadError = "Could not resolve the extension folder. The CEP bridge did not report a path (getSystemPath) and the panel location is not a file URL.";
            return null;
        }
        var sep = base.indexOf("\\") >= 0 ? "\\" : "/";
        var file = base + sep + "native" + sep + tag + sep + "tony_core.node";

        try {
            core = req(file);
        } catch (e) {
            core = null;
            loadError = "The native core failed to load: " + (e && e.message ? e.message : String(e)) +
                ". Expected " + file + ".";
            return null;
        }
        if (!core || typeof core.planBeats !== "function" || typeof core.coreVersion !== "function") {
            core = null;
            loadError = "The native core loaded but does not expose the expected engine (rebuilt for the wrong platform?).";
            return null;
        }
        return core;
    }

    function quote(value) {
        var c = load();
        if (c) return c.extendscriptString(String(value == null ? "" : value));
        // Only used for plain host tools that do not need the core; keeps them
        // working if the binary is missing while the Rust-backed tools refuse.
        return '"' + String(value == null ? "" : value)
            .replace(/\\/g, "\\\\").replace(/"/g, '\\"')
            .replace(/\r/g, "\\r").replace(/\n/g, "\\n")
            .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + '"';
    }

    return {
        load: load,
        get: load,
        available: function () { return !!load(); },
        error: function () { return loadError; },
        version: function () { var c = load(); return c ? c.coreVersion() : ""; },
        quote: quote
    };
})();
