// AE Layer Tools — ExtendScript host (After Effects 2020-2026, ExtendScript / ES3)
// All functions are called via csInterface.evalScript("fnName(args)").

function getActiveComp() {
    var proj = app.project;
    if (!proj) return null;
    var item = proj.activeItem;
    if (item && item instanceof CompItem) return item;
    return null;
}

function requireComp() {
    var comp = getActiveComp();
    if (!comp) return { error: "Error: Open a composition first." };
    return comp;
}

function esc(s) {
    if (s === null || s === undefined) return "";
    return String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// ---- shared helpers ----

// Every tool that unlocks a layer must put the lock back. These two helpers
// keep the unlock/relock pairs symmetric and never throw.
function layerIsLocked(layer) {
    try { return !!layer.locked; } catch (e) { return false; }
}

function setLayerLocked(layer, locked) {
    try { layer.locked = !!locked; return true; } catch (e) { return false; }
}

// ES3-safe JSON parser. ExtendScript has no guaranteed JSON.parse, and eval()
// would turn caption text into executable script. This accepts the subset that
// JSON.stringify emits (objects, arrays, strings, numbers, true/false/null).
function ttJsonParse(text) {
    var src = String(text == null ? "" : text);
    var i = 0, n = src.length;

    function fail(message) { throw new Error(message + " at character " + i); }
    function ws() {
        while (i < n) {
            var c = src.charAt(i);
            if (c === " " || c === "\n" || c === "\r" || c === "\t") i++;
            else break;
        }
    }
    function literal(word, value) {
        if (src.substring(i, i + word.length) !== word) fail("Invalid token");
        i += word.length;
        return value;
    }
    function parseString() {
        i++;
        var out = "";
        while (i < n) {
            var ch = src.charAt(i++);
            if (ch === '"') return out;
            if (ch === "\\") {
                if (i >= n) fail("Unterminated escape");
                var e = src.charAt(i++);
                if (e === '"') out += '"';
                else if (e === "\\") out += "\\";
                else if (e === "/") out += "/";
                else if (e === "b") out += "\b";
                else if (e === "f") out += "\f";
                else if (e === "n") out += "\n";
                else if (e === "r") out += "\r";
                else if (e === "t") out += "\t";
                else if (e === "u") {
                    var hex = src.substring(i, i + 4);
                    if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("Invalid unicode escape");
                    out += String.fromCharCode(parseInt(hex, 16));
                    i += 4;
                } else fail("Invalid escape");
            } else {
                if (ch < " ") fail("Control character in string");
                out += ch;
            }
        }
        fail("Unterminated string");
    }
    function parseNumber() {
        var start = i;
        if (src.charAt(i) === "-") i++;
        while (i < n && /[0-9]/.test(src.charAt(i))) i++;
        if (src.charAt(i) === ".") {
            i++;
            while (i < n && /[0-9]/.test(src.charAt(i))) i++;
        }
        var exp = src.charAt(i);
        if (exp === "e" || exp === "E") {
            i++;
            if (src.charAt(i) === "+" || src.charAt(i) === "-") i++;
            while (i < n && /[0-9]/.test(src.charAt(i))) i++;
        }
        if (i === start) fail("Invalid number");
        var value = Number(src.substring(start, i));
        if (isNaN(value)) fail("Invalid number");
        return value;
    }
    function parseValue(depth) {
        if (depth > 64) fail("JSON is nested too deeply");
        ws();
        if (i >= n) fail("Unexpected end of input");
        var c = src.charAt(i);
        if (c === "{") return parseObject(depth + 1);
        if (c === "[") return parseArray(depth + 1);
        if (c === '"') return parseString();
        if (c === "t") return literal("true", true);
        if (c === "f") return literal("false", false);
        if (c === "n") return literal("null", null);
        return parseNumber();
    }
    function parseArray(depth) {
        i++;
        var out = [];
        ws();
        if (src.charAt(i) === "]") { i++; return out; }
        while (true) {
            out.push(parseValue(depth));
            ws();
            var c = src.charAt(i);
            if (c === ",") { i++; continue; }
            if (c === "]") { i++; return out; }
            fail("Expected , or ]");
        }
    }
    function parseObject(depth) {
        i++;
        var out = {};
        ws();
        if (src.charAt(i) === "}") { i++; return out; }
        while (true) {
            ws();
            if (src.charAt(i) !== '"') fail("Expected an object key");
            var key = parseString();
            ws();
            if (src.charAt(i) !== ":") fail("Expected :");
            i++;
            out[key] = parseValue(depth);
            ws();
            var c = src.charAt(i);
            if (c === ",") { i++; continue; }
            if (c === "}") { i++; return out; }
            fail("Expected , or }");
        }
    }

    var value = parseValue(0);
    ws();
    if (i !== n) fail("Unexpected trailing data");
    return value;
}

// ES3-safe JSON serializer. ExtendScript has no native JSON object (Adobe's AE
// team confirms any JSON seen there was injected by another panel), so host
// responses must never call JSON.stringify. Output is pure ASCII with control
// characters, U+2028/U+2029 and surrogate pairs escaped; JSON.parse in the
// panel reconstructs it, and evalScript never sees a raw line separator.
function ttJsonStringify(value) {
    function hex4(code) {
        var hex = Number(code).toString(16);
        while (hex.length < 4) hex = "0" + hex;
        return hex;
    }
    function quote(text) {
        var s = String(text), out = '"';
        for (var i = 0; i < s.length; i++) {
            var ch = s.charAt(i), code = s.charCodeAt(i);
            if (ch === '"') out += '\\"';
            else if (ch === "\\") out += "\\\\";
            else if (ch === "\b") out += "\\b";
            else if (ch === "\f") out += "\\f";
            else if (ch === "\n") out += "\\n";
            else if (ch === "\r") out += "\\r";
            else if (ch === "\t") out += "\\t";
            else if (code < 0x20 || code > 0x7e) out += "\\u" + hex4(code);
            else out += ch;
        }
        return out + '"';
    }
    function encode(v, depth) {
        if (v === null) return "null";
        var kind = typeof v;
        if (kind === "string") return quote(v);
        if (kind === "number") return isFinite(v) ? String(v) : "null";
        if (kind === "boolean") return v ? "true" : "false";
        if (kind === "undefined" || kind === "function") return null;
        if (depth > 64) throw new Error("JSON is nested too deeply");
        if (Object.prototype.toString.call(v) === "[object Array]") {
            var items = [];
            for (var i = 0; i < v.length; i++) {
                var item = encode(v[i], depth + 1);
                items.push(item === null ? "null" : item);
            }
            return "[" + items.join(",") + "]";
        }
        var fields = [];
        for (var key in v) {
            if (!Object.prototype.hasOwnProperty.call(v, key)) continue;
            var encoded = encode(v[key], depth + 1);
            if (encoded !== null) fields.push(quote(key) + ":" + encoded);
        }
        return "{" + fields.join(",") + "}";
    }
    var result = encode(value, 0);
    return result === null ? "null" : result;
}

// Snapshot/restore the exact lock state of every layer. Restoring by id (not
// by name) means a split or precompose can never relock an unrelated layer.
function ttSnapshotLocks(comp) {
    var snapshot = {};
    for (var i = 1; i <= comp.numLayers; i++) {
        try { snapshot[comp.layer(i).id] = !!comp.layer(i).locked; } catch (e) {}
    }
    return snapshot;
}

function ttRestoreLocks(comp, snapshot, lockedNewNames) {
    for (var i = 1; i <= comp.numLayers; i++) {
        var layer = null, id = null;
        try { layer = comp.layer(i); id = layer.id; } catch (e) { continue; }
        if (snapshot[id] !== undefined) {
            setLayerLocked(layer, snapshot[id]);
        } else if (lockedNewNames && lockedNewNames[layer.name]) {
            setLayerLocked(layer, true);
        }
    }
}

// Markers created by this tool carry a trailing tag so Clear Markers and the
// marker-driven tools can tell them apart from user-created markers.
var TT_MARKER_TAG = " [tt]";

function ttMarkerComment(label) { return String(label) + TT_MARKER_TAG; }

function ttMarkerIsTool(value) {
    if (!value) return false;
    var c = "";
    try { c = String(value.comment || ""); } catch (e) { return false; }
    // Strict suffix: a user marker that merely mentions [tt] mid-comment is not ours.
    return /\[tt\]\s*$/.test(c);
}

function ttMarkerLabel(value) {
    var c = "";
    try { c = String(value.comment || ""); } catch (e) {}
    return c.replace(/\s*\[tt\]\s*$/, "");
}

// Markers from builds before the [tt] tag used a plain "Beat" / "Beat N"
// comment. They are accepted only by the marker tools, never by Clear All.
function ttMarkerIsLegacyBeat(value) {
    if (!value) return false;
    var c = "";
    try { c = String(value.comment || ""); } catch (e) { return false; }
    return /^Beat(\s+\d+)?$/i.test(c);
}

// ========================= STATS =========================

function getCompStats() {
    var proj = app.project;
    if (!proj) return "Error: No active project.";
    var comp = proj.activeItem;
    if (!comp || !(comp instanceof CompItem)) {
        return ttJsonStringify({ compName: "(no comp selected)", totalLayers: 0, adjustmentLayers: 0, nullLayers: 0, precompLayers: 0, textLayers: 0, effectCount: 0, keyframeCount: 0, mostUsedEffect: "--" });
    }
    var stats = { compName: comp.name, totalLayers: comp.numLayers, adjustmentLayers: 0, nullLayers: 0, precompLayers: 0, textLayers: 0, effectCount: 0, keyframeCount: 0, mostUsedEffect: "--" };
    var fxMap = {};
    for (var i = 1; i <= comp.numLayers; i++) {
        var layer = comp.layer(i);
        try { if (layer.adjustmentLayer) stats.adjustmentLayers++; } catch (eA) {}
        try { if (layer.nullLayer) stats.nullLayers++; } catch (eN) {}
        try { if (layer.source && layer.source instanceof CompItem) stats.precompLayers++; } catch (eP) {}
        try { if (layer instanceof TextLayer) stats.textLayers++; } catch (eT) {}
        try {
            var fx = layer.property("ADBE Effect Parade");
            if (fx) {
                stats.effectCount += fx.numProperties;
                for (var j = 1; j <= fx.numProperties; j++) {
                    var nm = fx.property(j).name || fx.property(j).matchName;
                    fxMap[nm] = (fxMap[nm] || 0) + 1;
                }
            }
        } catch (eFx) {}
        try {
            for (var pi = 1; pi <= layer.numProperties; pi++) {
                var pg = layer.property(pi);
                if (pg && pg.numProperties) {
                    for (var k = 1; k <= pg.numProperties; k++) {
                        try { if (pg.property(k).numKeys) stats.keyframeCount += pg.property(k).numKeys; } catch (e2) {}
                    }
                }
            }
        } catch (e3) {}
    }
    var topFx = "--", topCount = 0;
    for (var key in fxMap) { if (fxMap[key] > topCount) { topCount = fxMap[key]; topFx = key; } }
    stats.mostUsedEffect = topFx;
    return ttJsonStringify(stats);
}

// ========================= LAYER CREATION =========================

function createAdjustmentLayers(name, count, selectCreated, jsonRanges, applyColours) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    count = Math.max(1, Math.min(20, parseInt(count, 10) || 1));
    app.beginUndoGroup("Create Adjustment Layers");
    try {
        var created = [];
        for (var i = 0; i < count; i++) {
            var adj = comp.layers.addSolid([1, 1, 1], name || "Adjustment Layer", comp.width, comp.height, comp.pixelAspect);
            adj.adjustmentLayer = true;
            try { adj.moveToBeginning(); } catch (eM) {}
            created.push(adj.index);
        }
        if (selectCreated !== false) {
            try {
                for (var l = 1; l <= comp.numLayers; l++) { comp.layer(l).selected = false; }
                for (var c = 0; c < created.length; c++) { comp.layer(created[c]).selected = true; }
            } catch (eS) {}
        }
        return "Created " + count + " adjustment layer" + (count === 1 ? "" : "s") + ".";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

function createNullObjects(name, count) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    count = Math.max(1, Math.min(20, parseInt(count, 10) || 1));
    app.beginUndoGroup("Create Null Objects");
    try {
        for (var i = 0; i < count; i++) {
            var nul = comp.layers.addNull();
            if (name) nul.name = name;
            try { nul.moveToBeginning(); } catch (eM) {}
        }
        return "Created " + count + " null object" + (count === 1 ? "" : "s") + ".";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= KF ASSISTANT =========================

// ---- KF Assistant helpers ----

// Collect every keyed property under a layer or property group, including
// nested groups such as effects, masks and shape contents. Time Remapping is
// skipped: its keys describe source time, not animation timing.
function collectKeyedProperties(group, out) {
    if (!group) return out;
    for (var i = 1; i <= group.numProperties; i++) {
        var p = null;
        try { p = group.property(i); } catch (eP) { continue; }
        if (!p) continue;
        try {
            if (p.propertyType === PropertyType.PROPERTY) {
                if (p.numKeys > 0 && p.matchName !== "ADBE Time Remapping") out.push(p);
            } else if (p.numProperties > 0) {
                collectKeyedProperties(p, out);
            }
        } catch (eC) {}
    }
    return out;
}

// Move one property's keys to targetT + (t - originT) * factor, carrying over
// values, interpolation and temporal ease. New keys are written before the old
// ones are removed, so a failed write can never leave the property empty.
function retimePropertyKeys(prop, originT, targetT, factor) {
    var n = prop.numKeys;
    if (!n) return false;
    var keys = [];
    for (var i = 1; i <= n; i++) {
        var k = { t: prop.keyTime(i), v: prop.keyValue(i), nv: 0, idx: 0 };
        try { k.inType = prop.keyInInterpolationType(i); } catch (e1) { k.inType = null; }
        try { k.outType = prop.keyOutInterpolationType(i); } catch (e2) { k.outType = null; }
        try { k.inEase = prop.keyInTemporalEase(i); } catch (e3) { k.inEase = null; }
        try { k.outEase = prop.keyOutTemporalEase(i); } catch (e4) { k.outEase = null; }
        try { k.cont = prop.keyTemporalContinuous(i); } catch (e5) { k.cont = null; }
        try { k.auto = prop.keyTemporalAutoBezier(i); } catch (e6) { k.auto = null; }
        k.nv = targetT + (k.t - originT) * factor;
        keys.push(k);
    }
    var added = 0;
    for (var a = 0; a < keys.length; a++) {
        try {
            var idx = prop.setValueAtTime(keys[a].nv, keys[a].v);
            if (idx !== null && idx !== undefined) { keys[a].idx = idx; added++; }
        } catch (eAdd) {}
    }
    if (added === 0) return false;
    for (var b = 0; b < keys.length; b++) {
        if (!keys[b].idx) continue;
        var ki = keys[b].idx;
        try {
            if (keys[b].inType !== null && keys[b].outType !== null) {
                prop.setInterpolationTypeAtKey(ki, keys[b].inType, keys[b].outType);
            }
        } catch (eI) {}
        try {
            if (keys[b].inEase && keys[b].outEase && keys[b].inEase.length === keys[b].outEase.length) {
                prop.setTemporalEaseAtKey(ki, keys[b].inEase, keys[b].outEase);
            }
        } catch (eE) {}
        try { if (keys[b].cont !== null) prop.setTemporalContinuousAtKey(ki, keys[b].cont); } catch (eCont) {}
        try { if (keys[b].auto !== null) prop.setTemporalAutoBezierAtKey(ki, keys[b].auto); } catch (eAuto) {}
    }
    for (var c = 0; c < keys.length; c++) {
        if (!keys[c].idx) continue;
        var oldT = keys[c].t;
        var moved = false;
        for (var d = 0; d < keys.length; d++) {
            if (keys[d].idx && Math.abs(keys[d].nv - oldT) < 0.0001) { moved = true; break; }
        }
        if (moved) continue;
        var live = -1;
        for (var e = 1; e <= prop.numKeys; e++) {
            if (Math.abs(prop.keyTime(e) - oldT) < 0.0001) { live = e; break; }
        }
        if (live > 0) { try { prop.removeKey(live); } catch (eRm) {} }
    }
    return true;
}

// Stretch KF -> Layer: re-time every keyframe of the selected layers so the
// first key lands on each layer's in point and the last on its out point. The
// layer duration, in/out points and stretch are left untouched.
function stretchSelectedLayersKeyframesToLayer() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) with keyframes first.";
    app.beginUndoGroup("Stretch KF To Layer");
    try {
        var stretched = 0, skipped = 0;
        for (var i = 0; i < sel.length; i++) {
            var layer = sel[i];
            var wasLocked = false;
            try { wasLocked = !!layer.locked; } catch (eLk) {}
            if (wasLocked) { try { layer.locked = false; } catch (eUl) { skipped++; continue; } }

            var props = [];
            try { collectKeyedProperties(layer, props); } catch (eCol) {}
            if (props.length === 0) {
                if (wasLocked) { try { layer.locked = true; } catch (eRl) {} }
                skipped++;
                continue;
            }

            var firstT = null, lastT = null;
            for (var p = 0; p < props.length; p++) {
                try {
                    var t0 = props[p].keyTime(1);
                    var tn = props[p].keyTime(props[p].numKeys);
                    if (firstT === null || t0 < firstT) firstT = t0;
                    if (lastT === null || tn > lastT) lastT = tn;
                } catch (eT) {}
            }
            var span = (firstT === null) ? 0 : lastT - firstT;
            var layerDur = 0;
            try { layerDur = layer.outPoint - layer.inPoint; } catch (eD) {}
            if (firstT === null || span <= 0 || layerDur <= 0) {
                if (wasLocked) { try { layer.locked = true; } catch (eRl2) {} }
                skipped++;
                continue;
            }

            var factor = layerDur / span;
            var changed = 0;
            for (var p2 = 0; p2 < props.length; p2++) {
                try { if (retimePropertyKeys(props[p2], firstT, layer.inPoint, factor)) changed++; } catch (eR) {}
            }
            if (wasLocked) { try { layer.locked = true; } catch (eRl3) {} }
            if (changed > 0) stretched++; else skipped++;
        }
        if (stretched < 1) return "Error: No keyframes could be stretched." + (skipped > 0 ? " Skipped " + skipped + " layer(s)." : "");
        return "Stretched keyframes to the layer duration on " + stretched + " layer(s)." + (skipped > 0 ? " Skipped " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Trim the selected layer(s) to the span of their keyframes (in point at first
// key, out at last key). Uses the same deep collector as Stretch (effects,
// masks, shape contents) and skips Time Remapping. Locked layers stay locked.
function trimSelectedLayersToKeyframes() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) with keyframes first.";
    app.beginUndoGroup("Trim Layer To KF");
    try {
        var trimmed = 0, skipped = 0, lockFailures = 0;
        for (var i = 0; i < sel.length; i++) {
            var layer = sel[i];
            var wasLocked = layerIsLocked(layer);
            if (wasLocked && !setLayerLocked(layer, false)) { skipped++; lockFailures++; continue; }
            var firstT = null, lastT = null;
            var props = [];
            try { collectKeyedProperties(layer, props); } catch (eCol) {}
            for (var p = 0; p < props.length; p++) {
                var pr = props[p];
                if (!pr || pr.numKeys < 2) continue;
                var t0 = null, t1 = null;
                try { t0 = pr.keyTime(1); t1 = pr.keyTime(pr.numKeys); } catch (eK) { continue; }
                if (firstT === null || t0 < firstT) firstT = t0;
                if (lastT === null || t1 > lastT) lastT = t1;
            }
            if (firstT === null || lastT === null) {
                setLayerLocked(layer, wasLocked);
                skipped++;
                continue;
            }
            try {
                layer.inPoint = Math.max(layer.startTime, firstT);
                layer.outPoint = Math.min(layer.outPoint, lastT + comp.frameDuration);
                trimmed++;
            } catch (eT) { skipped++; }
            setLayerLocked(layer, wasLocked);
        }
        if (trimmed < 1) return "Error: No layers with 2+ keyframes found." + (skipped > 0 ? " Skipped " + skipped + " layer(s)." : "");
        return "Layer trimmed to keyframes on " + trimmed + " layer(s)." + (skipped > 0 ? " Skipped " + skipped + "." : "") +
            (lockFailures > 0 ? " " + lockFailures + " locked layer(s) could not be unlocked." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= PRE-COMPOSE =========================

// Snapshot the ids of every comp source already in the comp, so the layer
// created by precompose() can be told apart from pre-existing precomp layers.
function collectCompSourceIds(comp) {
    var ids = {};
    for (var i = 1; i <= comp.numLayers; i++) {
        try {
            var src = comp.layer(i).source;
            if (src && src instanceof CompItem) ids[src.id] = true;
        } catch (e) {}
    }
    return ids;
}

// Locate the layer precompose() just created. Matching on the source comp id
// avoids relying on layer indices, which shift as layers leave the parent comp.
// Falls back to a source-name match.
function findPrecompLayer(comp, knownSourceIds, compName) {
    var unknown = null;
    for (var i = 1; i <= comp.numLayers; i++) {
        var layer = null, src = null;
        try { layer = comp.layer(i); src = layer.source; } catch (e1) { continue; }
        if (!src || !(src instanceof CompItem)) continue;
        if (knownSourceIds[src.id]) continue;
        if (src.name === compName) return layer;
        if (!unknown) unknown = layer;
    }
    if (unknown) return unknown;
    for (var j = 1; j <= comp.numLayers; j++) {
        try {
            var l2 = comp.layer(j);
            var s2 = l2.source;
            if (s2 && s2 instanceof CompItem && s2.name === compName) return l2;
        } catch (e2) {}
    }
    return null;
}

function autoPreCompose(mode) {
    var comp = getActiveComp();
    if (!comp) return "Error: Select a composition first.";
    var selected = comp.selectedLayers;
    if (!selected || selected.length === 0) return "Error: Select layer(s) to pre-compose.";
    app.beginUndoGroup("Auto Pre-Compose");
    try {
        var layerIndices = [];
        var minIn = selected[0].inPoint;
        var maxOut = selected[0].outPoint;
        for (var i = 0; i < selected.length; i++) {
            var l = selected[i];
            layerIndices.push(l.index);
            if (l.inPoint < minIn) minIn = l.inPoint;
            if (l.outPoint > maxOut) maxOut = l.outPoint;
        }
        layerIndices.sort(function (a, b) { return a - b; });
        var baseName = selected.length === 1 ? selected[0].name : "Precomp";
        var compName = baseName + " [Pre-Comp]";
        var moveAttrs = (mode === "move" || mode === "adjust");

        var knownSourceIds = collectCompSourceIds(comp);
        comp.layers.precompose(layerIndices, compName, moveAttrs);

        var newLayer = findPrecompLayer(comp, knownSourceIds, compName);
        if (!newLayer) return "Error: Pre-compose ran but the new pre-comp layer could not be found.";

        if (mode === "adjust") {
            var preComp = null;
            try { preComp = newLayer.source; } catch (eSrc) {}
            if (preComp && preComp instanceof CompItem) {
                var newDuration = Math.max(1 / comp.frameRate, maxOut - minIn);
                for (var j = 1; j <= preComp.numLayers; j++) {
                    try { preComp.layer(j).startTime -= minIn; } catch (eS) {}
                }
                try { preComp.displayStartTime = 0; } catch (eDs) {}
                try { preComp.workAreaStart = 0; } catch (eWs) {}
                try { preComp.workAreaDuration = newDuration; } catch (eWd) {}
                try { preComp.duration = newDuration; } catch (eDur) {}
            }
            try {
                newLayer.startTime = minIn;
                newLayer.outPoint = Math.max(newLayer.inPoint + 1 / comp.frameRate, maxOut);
            } catch (eO) {}
        }
        return "Pre-composed " + selected.length + " layer(s).";
    } catch (err) {
        return "Error: Pre-compose failed: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= LAYER TOOLS =========================

function findLayerById(comp, id) {
    for (var i = 1; i <= comp.numLayers; i++) {
        try { if (comp.layer(i).id === id) return comp.layer(i); } catch (e) {}
    }
    return null;
}

// Recreate a precomp layer's source layers in the parent comp, then remove the
// precomp layer. Layers that cannot be rebuilt without losing data (text, shapes,
// cameras, lights, adjustments, ...) stop that layer's conversion instead of
// being silently dropped.
function unprecomposeSelected() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select pre-comp layer(s) to unprecompose.";
    var targets = [];
    for (var i = 0; i < sel.length; i++) {
        var src = null;
        try { src = sel[i].source; } catch (eSrc) {}
        if (!src || !(src instanceof CompItem)) continue;
        targets.push({
            id: sel[i].id, name: sel[i].name, src: src, layer: sel[i],
            inPoint: sel[i].inPoint, outPoint: sel[i].outPoint, startTime: sel[i].startTime
        });
    }
    if (targets.length === 0) return "Error: Select pre-comp layers (layers whose source is a composition).";

    var warnings = [];
    app.beginUndoGroup("Unprecompose Layer");
    try {
        var converted = 0, recreated = 0, skippedLayers = 0, skippedSources = 0;
        for (var t = 0; t < targets.length; t++) {
            var target = targets[t];
            var usage = countCompUsage(target.src);
            if (usage > 1) {
                warnings.push("\"" + target.name + "\": its source comp is used by " + usage + " layer(s) in the project.");
            }

            var planned = [], unsupported = [];
            for (var s = target.src.numLayers; s >= 1; s--) {
                var sl = target.src.layer(s);
                var canRecreate = false;
                try {
                    canRecreate = (sl instanceof AVLayer) && !!sl.source && !sl.adjustmentLayer && !sl.nullLayer;
                } catch (eCan) { canRecreate = false; }
                if (!canRecreate) { unsupported.push(sl.name); continue; }
                planned.push(sl);
            }
            if (unsupported.length > 0) {
                warnings.push("\"" + target.name + "\" was left intact: cannot recreate " + unsupported.length +
                    " layer(s) without losing data (" + unsupported.join(", ") + ").");
                skippedLayers += unsupported.length;
                skippedSources++;
                continue;
            }

            var created = [], map = {};
            for (var p = 0; p < planned.length; p++) {
                var srcLayer = planned[p];
                var nl = null;
                // layers.add() takes an AVItem, not a layer: recreate from the source item.
                try { nl = comp.layers.add(srcLayer.source); } catch (eAdd) { nl = null; }
                if (!nl) { unsupported.push(srcLayer.name); break; }
                var newStart = target.startTime + srcLayer.startTime;
                try { nl.startTime = newStart; } catch (eSt) {}
                try {
                    nl.inPoint = Math.max(target.inPoint, newStart);
                    nl.outPoint = Math.min(target.outPoint, newStart + (srcLayer.outPoint - srcLayer.startTime));
                } catch (eIn) {}
                // Transform offset: the precomp layer's position moved the whole
                // comp, so add it to the source layer's position (centred comp).
                try {
                    var lp = target.layer.property("ADBE Transform Group").property("ADBE Position").value;
                    var sp = srcLayer.property("ADBE Transform Group").property("ADBE Position").value;
                    nl.property("ADBE Transform Group").property("ADBE Position").setValue([
                        lp[0] + sp[0] - target.src.width / 2,
                        lp[1] + sp[1] - target.src.height / 2
                    ]);
                } catch (eTf) {}
                try {
                    var rot = srcLayer.property("ADBE Transform Group").property("ADBE Rotate Z").value;
                    nl.property("ADBE Transform Group").property("ADBE Rotate Z").setValue(rot);
                } catch (eRot) {}
                map[srcLayer.id] = nl;
                created.push(nl);
            }

            if (unsupported.length > 0 || created.length !== planned.length) {
                for (var rb = 0; rb < created.length; rb++) {
                    try { created[rb].remove(); } catch (eRollback) {}
                }
                warnings.push("\"" + target.name + "\" was left intact: not every source layer could be recreated.");
                skippedSources++;
                continue;
            }

            // Rebuild parenting between the new layers.
            for (var q = 0; q < planned.length; q++) {
                try {
                    if (planned[q].parent && map[planned[q].parent.id]) created[q].parent = map[planned[q].parent.id];
                } catch (ePar) {}
            }

            var live = findLayerById(comp, target.id);
            if (live) { try { live.remove(); } catch (eRm) {} }
            converted++;
            recreated += created.length;
        }
        if (converted < 1) {
            return "Error: No pre-comp layer could be unprecomposed." + (warnings.length > 0 ? " " + warnings.join(" ") : "");
        }
        return "Unprecomposed " + converted + " layer(s) into " + recreated + " source layer(s)." +
            (skippedSources > 0 ? " Skipped " + skippedSources + " pre-comp(s), " + skippedLayers + " source layer(s)." : "") +
            (warnings.length > 0 ? " " + warnings.join(" ") : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Pre-compose each selected layer on its own, named "<layer name> [Pre-Comp]".
function precomposeEachSelected() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) to pre-compose.";
    var targets = [];
    for (var i = 0; i < sel.length; i++) targets.push({ index: sel[i].index, name: sel[i].name });
    // Bottom-up: precomposing removes a layer and inserts a new one on top, so
    // only indices below the current one stay valid.
    targets.sort(function (a, b) { return b.index - a.index; });

    app.beginUndoGroup("Pre-Compose Each Layer");
    try {
        var created = 0, skipped = 0;
        for (var t = 0; t < targets.length; t++) {
            var layer = null;
            try { layer = comp.layer(targets[t].index); } catch (eL) { layer = null; }
            if (!layer) { skipped++; continue; }
            var wasLocked = layerIsLocked(layer);
            if (!setLayerLocked(layer, false)) { skipped++; continue; }
            var preName = layer.name + " [Pre-Comp]";
            var knownIds = collectCompSourceIds(comp);
            try {
                comp.layers.precompose([layer.index], preName, true);
                var newLayer = findPrecompLayer(comp, knownIds, preName);
                if (!newLayer) { setLayerLocked(layer, wasLocked); skipped++; continue; }
                try { newLayer.name = preName; } catch (eN) {}
                setLayerLocked(newLayer, wasLocked);
                created++;
            } catch (ePre) {
                // A failed precompose must not leave the source layer unlocked.
                setLayerLocked(layer, wasLocked);
                skipped++;
            }
        }
        if (created < 1) return "Error: No layers could be pre-composed." + (skipped > 0 ? " Skipped " + skipped + "." : "");
        return "Pre-composed " + created + " layer(s) individually." + (skipped > 0 ? " Skipped " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Merge the selected layers into one precomp named after the top layer.
function mergeSelectedLayers() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length < 2) return "Error: Select at least two layers to merge.";
    var indices = [], top = null;
    for (var i = 0; i < sel.length; i++) {
        indices.push(sel[i].index);
        if (!top || sel[i].index < top.index) top = sel[i];
    }
    indices.sort(function (a, b) { return a - b; });
    var mergedName = (top ? top.name : "Merged") + " [Merged]";
    app.beginUndoGroup("Merge Layers");
    var lockedCount = 0;
    // Exact per-layer lock snapshot. The old failure path relocked every
    // selected layer, turning originally unlocked layers locked.
    var lockSnapshot = {};
    for (var ls = 0; ls < sel.length; ls++) {
        try { lockSnapshot[sel[ls].id] = !!sel[ls].locked; } catch (eLockSnap) {}
    }
    function restoreMergeLocks() {
        for (var rl = 0; rl < sel.length; rl++) {
            var id = null;
            try { id = sel[rl].id; } catch (eId) { continue; }
            if (lockSnapshot[id] !== undefined) setLayerLocked(sel[rl], lockSnapshot[id]);
        }
    }
    try {
        // precompose() needs the layers editable; remember which ones were locked.
        for (var u = 0; u < sel.length; u++) {
            if (layerIsLocked(sel[u]) && setLayerLocked(sel[u], false)) lockedCount++;
        }
        var knownIds = collectCompSourceIds(comp);
        comp.layers.precompose(indices, mergedName, true);
        var newLayer = findPrecompLayer(comp, knownIds, mergedName);
        if (!newLayer) {
            restoreMergeLocks();
            return "Error: Merge ran but the merged pre-comp layer could not be found.";
        }
        try { newLayer.name = mergedName; } catch (eN) {}
        if (lockedCount > 0) setLayerLocked(newLayer, true);
        return "Merged " + indices.length + " layer(s) into \"" + mergedName + "\"." +
            (lockedCount > 0 ? " The merged layer is locked because its source layers were." : "");
    } catch (err) {
        // Put the exact original lock state back if precompose() failed halfway.
        restoreMergeLocks();
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Split planning happens in Rust; this reads the selection/markers and applies
// the returned per-layer time list. Lock state is restored by layer id.
function readSplitInputs(mode, intervalSec, toolOnly) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) to split.";
    var useMarkers = (String(mode || "markers").toLowerCase() !== "interval");
    var onlyTool = (toolOnly === true || toolOnly === "true" || toolOnly === 1);
    var markers = [];
    if (useMarkers) {
        var mk = comp.markerProperty;
        for (var k = 1; k <= mk.numKeys; k++) {
            try {
                if (onlyTool) {
                    var mv = mk.keyValue(k);
                    if (!ttMarkerIsTool(mv) && !ttMarkerIsLegacyBeat(mv)) continue;
                }
                markers.push(mk.keyTime(k));
            } catch (eM) {}
        }
        if (markers.length === 0) return "Error: No suitable comp markers found. Generate beat markers first or choose a fixed interval.";
    }
    var fd = 0;
    try { fd = comp.frameDuration; } catch (eF) {}
    if (!(fd > 0)) return "Error: The comp has no valid frame duration.";
    var layers = [];
    for (var i = 0; i < sel.length; i++) {
        try {
            var inPoint = sel[i].inPoint, outPoint = sel[i].outPoint;
            // A normal clip cannot be split past its source media. Remapped
            // layers are left alone: their layer time and source time differ.
            try {
                if (!sel[i].timeRemapEnabled && sel[i].source && sel[i].source.duration > 0) {
                    var sourceEnd = inPoint + sel[i].source.duration;
                    if (sourceEnd < outPoint) outPoint = sourceEnd;
                }
            } catch (eSrcEnd) {}
            if (!(outPoint > inPoint)) continue;
            layers.push({ id: sel[i].id, name: sel[i].name, inPoint: inPoint, outPoint: outPoint });
        } catch (eL) {}
    }
    if (layers.length === 0) return "Error: No selected layer has a valid time range.";
    return ttJsonStringify({
        layers: layers, markers: markers, useMarkers: useMarkers,
        interval: parseFloat(intervalSec) || 0, frameDuration: fd
    });
}

function applySplitPlan(planJson) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var plan = null;
    try { plan = ttJsonParse(planJson); } catch (eP) { return "Error: Invalid split data."; }
    var layers = (plan && plan.layers) || [];
    if (layers.length === 0) return "Error: No layers to split.";
    var oldTime = comp.time;
    var snapshot = ttSnapshotLocks(comp);
    var lockedNames = {};
    var lockedBases = {};
    for (var q = 0; q < layers.length; q++) {
        var orig = findLayerById(comp, layers[q].id);
        if (orig && layerIsLocked(orig)) {
            lockedNames[layers[q].name] = true;
            lockedBases[layers[q].name] = true;
        }
    }
    app.beginUndoGroup("Split Layers At Markers");
    try {
        var splits = 0, processed = 0, skipped = 0;
        for (var i = 0; i < layers.length; i++) {
            var item = layers[i];
            var times = item.times || [];
            if (times.length === 0) continue;
            var layer = findLayerById(comp, item.id);
            if (!layer) { skipped++; continue; }
            var wasLocked = layerIsLocked(layer);
            if (wasLocked && !setLayerLocked(layer, false)) { skipped++; continue; }
            var count = 0;
            for (var t = times.length - 1; t >= 0; t--) {
                var live = findLayerById(comp, item.id);
                if (!live) break;
                try {
                    comp.time = times[t];
                    live.splitSource();
                    splits++;
                    count++;
                } catch (eSplit) {}
            }
            try { comp.time = oldTime; } catch (eT) {}
            if (count > 0) processed++; else skipped++;
        }
        if (splits < 1) return "Error: No splits were made. Check the layer ranges and marker times.";
        return "Split " + processed + " layer(s) at " + splits + " point(s)." + (skipped > 0 ? " Skipped " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        try { comp.time = oldTime; } catch (eTime) {}
        app.endUndoGroup();
        ttRestoreLocks(comp, snapshot, lockedNames);
        // splitSource() creates new layers with new ids ("Name 2", ...).
        // The snapshot cannot cover them, so relock every piece derived from
        // a source layer that was originally locked.
        for (var base in lockedBases) {
            for (var li = 1; li <= comp.numLayers; li++) {
                var piece = null, pieceName = "";
                try { piece = comp.layer(li); pieceName = String(piece.name); } catch (ePiece) { continue; }
                if (pieceName === base || pieceName.indexOf(base + " ") === 0) setLayerLocked(piece, true);
            }
        }
    }
}

// ========================= TEXT UTILITIES =========================

function centerTextLayers() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select text layer(s).";
    app.beginUndoGroup("Center Text Layers");
    try {
        var centered = 0, skipped = 0;
        for (var i = 0; i < sel.length; i++) {
            var layer = sel[i];
            if (!(layer instanceof TextLayer)) { skipped++; continue; }
            try {
                layer.property("ADBE Transform Group").property("ADBE Position").setValue([comp.width / 2, comp.height / 2]);
                centered++;
            } catch (eP) { skipped++; }
        }
        if (centered < 1) return "Error: No text layers were centered." + (skipped > 0 ? " Skipped " + skipped + " non-text layer(s)." : "");
        return "Centered " + centered + " text layer(s)." + (skipped > 0 ? " Skipped " + skipped + " non-text layer(s)." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

function fitTextLayersToTitleSafe() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select text layer(s).";
    var safeW = comp.width * 0.9;
    var safeH = comp.height * 0.9;
    app.beginUndoGroup("Fit Text To Title Safe");
    try {
        var fitted = 0, fitting = 0, skipped = 0;
        for (var i = 0; i < sel.length; i++) {
            var layer = sel[i];
            if (!(layer instanceof TextLayer)) { skipped++; continue; }
            try {
                var rect = layer.sourceRectAtTime(comp.time, false);
                var scaleProp = layer.property("ADBE Transform Group").property("ADBE Scale");
                var cur = scaleProp.value;
                var actualW = Math.abs(rect.width) * Math.abs(cur[0]) / 100;
                var actualH = Math.abs(rect.height) * Math.abs(cur[1]) / 100;
                if (!(actualW > 0) || !(actualH > 0)) { skipped++; continue; }
                var factor = Math.min(safeW / actualW, safeH / actualH);
                if (factor >= 1) { fitting++; continue; }
                scaleProp.setValue([cur[0] * factor, cur[1] * factor]);
                fitted++;
            } catch (eFit) { skipped++; }
        }
        if (fitted < 1 && fitting < 1) return "Error: No text layers could be fitted." + (skipped > 0 ? " Skipped " + skipped + "." : "");
        return "Fitted " + fitted + " text layer(s) to the title-safe area." +
            (fitting > 0 ? " " + fitting + " already inside." : "") +
            (skipped > 0 ? " Skipped " + skipped + " non-text layer(s)." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

function copyTextStyle() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length < 2) return "Error: Select two or more text layers (the source first in the timeline).";
    var source = null;
    var targets = [];
    for (var i = 0; i < sel.length; i++) {
        if (!(sel[i] instanceof TextLayer)) continue;
        if (!source || sel[i].index < source.index) source = sel[i];
    }
    if (!source) return "Error: No text layers selected.";
    for (var t = 0; t < sel.length; t++) {
        if (sel[t] instanceof TextLayer && sel[t].id !== source.id) targets.push(sel[t]);
    }
    if (targets.length === 0) return "Error: Select at least two text layers.";
    app.beginUndoGroup("Copy Text Style");
    try {
        var srcDoc = source.property("Source Text").value;
        var copied = 0;
        for (var c = 0; c < targets.length; c++) {
            try {
                var doc = targets[c].property("Source Text").value;
                doc.font = srcDoc.font;
                doc.fontSize = srcDoc.fontSize;
                doc.applyFill = srcDoc.applyFill;
                doc.fillColor = srcDoc.fillColor;
                doc.applyStroke = srcDoc.applyStroke;
                doc.strokeColor = srcDoc.strokeColor;
                doc.strokeWidth = srcDoc.strokeWidth;
                doc.tracking = srcDoc.tracking;
                doc.justification = srcDoc.justification;
                targets[c].property("Source Text").setValue(doc);
                copied++;
            } catch (eDoc) {}
        }
        if (copied < 1) return "Error: Could not copy the style to any text layer.";
        return "Copied the text style from \"" + source.name + "\" to " + copied + " text layer(s).";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= USER PRESETS (.ffx) =========================

function applyPresetPathToSelectedLayers(presetPath) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) to apply the preset to.";
    var f = new File(presetPath);
    if (!f.exists) return "Error: Preset file not found: " + presetPath;
    app.beginUndoGroup("Apply Preset");
    try {
        var applied = 0;
        for (var i = 0; i < sel.length; i++) {
            try {
                sel[i].applyPreset(f);
                applied++;
            } catch (eAp) {}
        }
        if (applied < 1) return "Error: Could not apply preset to any selected layer.";
        return "Applied preset to " + applied + " layer(s).";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= TWIXTOR / FLOWFRAME =========================

function isGeneratedFlowframeName(name) { return /\[flowframe\]/i.test(name || ""); }

function isValidFlowframeLayer(l) {
    if (!l) return false;
    try {
        if (!(l instanceof AVLayer)) return false;
        if (l.nullLayer || l.adjustmentLayer) return false;
        if (l.hasVideo === false) return false;
        if (isGeneratedFlowframeName(l.name)) return false;
        try {
            var src = l.source;
            if (src && src instanceof CompItem && isGeneratedFlowframeName(src.name)) return false;
        } catch (eSrc) {}
        return true;
    } catch (e1) { return false; }
}

// Count how many layers across the project use a comp as their source. Used to
// make sure a tool never rewrites a source comp that is shared elsewhere.
function countCompUsage(compItem) {
    var count = 0;
    if (!compItem || !app.project) return count;
    for (var i = 1; i <= app.project.numItems; i++) {
        var item = null;
        try { item = app.project.item(i); } catch (e) { continue; }
        if (!item || !(item instanceof CompItem)) continue;
        for (var l = 1; l <= item.numLayers; l++) {
            try { if (item.layer(l).source === compItem) count++; } catch (e2) {}
        }
    }
    return count;
}

// Rust computes the remap; this applies it together with the AE-only precompose
// and resolution work. Source dimensions are read before each precompose.
function readTwixtorShots() {
    var comp = getActiveComp();
    if (!comp) return "Error: Select a composition first.";
    if (isGeneratedFlowframeName(comp.name)) {
        return "Error: Open the main comp before running Twixtor Clips. This is already a generated Twixtor clip comp.";
    }
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select your flowframe clip(s) first.";
    var fd = 0;
    try { fd = comp.frameDuration; } catch (eF) {}
    if (!(fd > 0)) return "Error: The comp has no valid frame duration.";
    var shots = [];
    for (var i = 0; i < sel.length; i++) {
        if (!isValidFlowframeLayer(sel[i])) continue;
        try {
            shots.push({
                index: sel[i].index, name: sel[i].name,
                inPoint: sel[i].inPoint, outPoint: sel[i].outPoint, frameDuration: fd
            });
        } catch (eL) {}
    }
    if (shots.length === 0) {
        return "Error: No layers were processed. Select normal source clips in the main comp, not already-generated Twixtor clips.";
    }
    return ttJsonStringify({ shots: shots });
}

function applyTwixtorPlan(planJson, mode, useSourceResolution) {
    var comp = getActiveComp();
    if (!comp) return "Error: Select a composition first.";
    var plan = null;
    try { plan = ttJsonParse(planJson); } catch (eP) { return "Error: Invalid Twixtor data."; }
    var shots = (plan && plan.shots) || [];
    if (shots.length === 0) return "Error: No layers were processed.";
    var useSource = (useSourceResolution === true || useSourceResolution === "true" || useSourceResolution === 1);
    var prevCompFrameBlending = false, prevCompMotionBlur = false;
    try { prevCompFrameBlending = !!comp.frameBlending; prevCompMotionBlur = !!comp.motionBlur; } catch (ePref) {}
    var snapshot = ttSnapshotLocks(comp);
    var lockedPrecomps = {};
    app.beginUndoGroup("Auto Flowframe");
    try {
        var applied = 0, skipped = 0;
        try { comp.frameBlending = true; comp.motionBlur = true; } catch (eCompFb) {}
        shots.sort(function (a, b) { return b.index - a.index; });

        for (var s = 0; s < shots.length; s++) {
            var shot = shots[s];
            var layer = null;
            try { layer = comp.layer(shot.index); } catch (eL) { layer = null; }
            if (!layer || !isValidFlowframeLayer(layer)) { skipped++; continue; }
            var wasLocked = layerIsLocked(layer);
            if (wasLocked && !setLayerLocked(layer, false)) { skipped++; continue; }

            var sourceWidth = 0, sourceHeight = 0, sourcePixelAspect = 0;
            try {
                if (layer.source) {
                    sourceWidth = layer.source.width || 0;
                    sourceHeight = layer.source.height || 0;
                    sourcePixelAspect = layer.source.pixelAspect || 0;
                }
            } catch (eSrcDims) {}

            try { layer.motionBlur = true; } catch (eMb) {}
            try { layer.frameBlending = true; } catch (eFb) {}
            if (mode === "anime") {
                try { layer.frameBlendingType = FrameBlendingType.PIXEL_MOTION; } catch (eFbt) {}
            }

            var preName = shot.name + " [Flowframe]";
            if (wasLocked) lockedPrecomps[preName] = true;
            var knownIds = collectCompSourceIds(comp);
            try {
                comp.layers.precompose([shot.index], preName, true);
            } catch (ePre) {
                setLayerLocked(layer, wasLocked);
                skipped++;
                continue;
            }
            var newLayer = findPrecompLayer(comp, knownIds, preName);
            if (!newLayer) { skipped++; continue; }
            if (wasLocked) setLayerLocked(newLayer, false);

            var srcComp = null;
            try { srcComp = newLayer.source; } catch (eSrc2) {}
            if (srcComp && srcComp instanceof CompItem) {
                var exclusiveSource = true;
                try { exclusiveSource = countCompUsage(srcComp) <= 1; } catch (eUse) {}
                if (useSource && exclusiveSource) {
                    try { if (sourceWidth > 0) srcComp.width = Math.round(sourceWidth); } catch (eW) {}
                    try { if (sourceHeight > 0) srcComp.height = Math.round(sourceHeight); } catch (eH) {}
                    try { if (sourcePixelAspect > 0) srcComp.pixelAspect = sourcePixelAspect; } catch (ePA) {}
                }
                if (exclusiveSource) {
                    try { srcComp.displayStartTime = shot.inTime; } catch (eSD) {}
                }

                try { if (!newLayer.timeRemapEnabled) newLayer.timeRemapEnabled = true; } catch (eTrOn) {}
                var tr = null;
                try { tr = newLayer.property("ADBE Time Remapping"); } catch (eTr) {}
                if (tr) {
                    try { while (tr.numKeys > 0) tr.removeKey(1); } catch (eClear) {}
                    try {
                        tr.setValueAtTime(shot.inTime, shot.remapIn);
                        try {
                            tr.setValueAtTime(shot.outTime, shot.remapOut);
                        } catch (eOutPt) {
                            tr.setValueAtTime(shot.outTime - comp.frameDuration, shot.remapOut);
                        }
                        for (var k = 1; k <= tr.numKeys; k++) {
                            tr.setInterpolationTypeAtKey(k, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
                        }
                    } catch (eRemap) {}
                }
            }
            try { newLayer.name = shot.name + " [Flowframe]"; } catch (eNm) {}
            setLayerLocked(newLayer, wasLocked);
            applied++;
        }
        if (applied < 1) return "Error: No layers were processed." + (skipped > 0 ? " Skipped: " + skipped + "." : "");
        return "Auto Flowframe applied to " + applied + " layer(s). [Engine v2]" + (skipped > 0 ? " Skipped: " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
        try { comp.frameBlending = prevCompFrameBlending; } catch (eRestoreFb) {}
        try { comp.motionBlur = prevCompMotionBlur; } catch (eRestoreMb) {}
        ttRestoreLocks(comp, snapshot, lockedPrecomps);
    }
}

// ========================= AUDIO AMPLITUDE / BEAT MARKERS =========================

// Robustly find the Audio Amplitude layer + Both Channels slider.
// AE 2024 Convert Audio to Keyframes creates:
//   layer "Audio Amplitude" -> effect "Both Channels" (matchName ADBE Audio Amp Slider)
//   -> slider property (matchName ADBE Slider Control-0001, displayed as "Slider")
// Fallbacks handle renamed/localized effects by scanning the effect parade for
// any slider-control effect whose slider has keyframes.
// Returns { ok, stage, layer, effects, slider, candidates, numKeys, detail }
function layerHasAmpEffect(layer) {
    try {
        var fx = layer.property("ADBE Effect Parade");
        if (!fx) return false;
        for (var f = 1; f <= fx.numProperties; f++) {
            var eff = fx.property(f);
            if (eff && eff.matchName === "ADBE Audio Amp Slider") return true;
        }
    } catch (e) {}
    return false;
}

// When several amplitude layers exist, prefer the one whose timing matches the
// audio layer chosen in the panel, and always report which layer was used.
function findAmplitudeSlider(comp, audioIndex) {
    var result = { ok: false, stage: "none", layer: "", effects: 0, effectNames: [], candidates: 0, sliderFound: false, numKeys: 0, detail: "", matched: false };

    var audioLayer = null;
    var ai = parseInt(audioIndex, 10);
    if (ai >= 1) {
        try { audioLayer = comp.layer(ai); } catch (eAudio) { audioLayer = null; }
    }

    var found = [];
    for (var i = 1; i <= comp.numLayers; i++) {
        var l = comp.layer(i);
        var byName = false, byEffect = false;
        try { byName = /audio amplitude/i.test(l.name); } catch (eName) {}
        byEffect = layerHasAmpEffect(l);
        if (byName || byEffect) found.push({ layer: l, byName: byName, byEffect: byEffect });
    }
    if (found.length === 0) {
        result.stage = "layer";
        result.detail = "No Audio Amplitude layer found in comp.";
        return result;
    }

    var ampLayer = null;
    if (audioLayer) {
        for (var m = 0; m < found.length; m++) {
            var cand = found[m].layer, same = true;
            try {
                if (Math.abs(cand.inPoint - audioLayer.inPoint) > 0.01) same = false;
                if (Math.abs(cand.outPoint - audioLayer.outPoint) > 0.01) same = false;
                if (Math.abs(cand.startTime - audioLayer.startTime) > 0.01) same = false;
            } catch (eTime) { same = false; }
            if (same) { ampLayer = cand; result.matched = true; break; }
        }
    }
    if (!ampLayer) {
        for (var n = 0; n < found.length; n++) {
            if (found[n].byEffect) { ampLayer = found[n].layer; break; }
        }
    }
    if (!ampLayer) ampLayer = found[0].layer;

    result.candidates = found.length;
    result.layer = ampLayer.name;
    if (found.length > 1) {
        result.detail = "Used \"" + ampLayer.name + "\" of " + found.length + " amplitude layer(s)" +
            (result.matched ? " (timing matches the selected audio layer)." : " (no timing match with the selected audio layer).");
    }

    var effects = null;
    try { effects = ampLayer.property("ADBE Effect Parade"); } catch (ePar) {}
    if (!effects) {
        result.stage = "effect-parade";
        result.detail = "Layer has no effect parade.";
        return result;
    }
    result.effects = effects.numProperties;
    for (var f2 = 1; f2 <= effects.numProperties; f2++) {
        try { result.effectNames.push(effects.property(f2).name); } catch (eNm) {}
    }

    // 3) find the slider: prefer "Both Channels" / ADBE Audio Amp Slider, then any
    //    slider-control effect with keyframes, collecting candidates for diagnostics
    var slider = null;
    var primary = null;
    try { primary = effects.property("Both Channels"); } catch (eBC) {}
    if (!primary) { try { primary = effects.property("ADBE Audio Amp Slider"); } catch (eBC2) {} }

    if (primary) {
        var sl = null;
        try { sl = primary.property("ADBE Slider Control-0001"); } catch (eSl) {}
        if (!sl) { try { sl = primary.property(1); } catch (eSl2) {} }
        if (sl && sl.numKeys > 0) {
            slider = sl;
            result.candidates++;
        } else {
            result.stage = "zero-keys";
            result.numKeys = sl ? sl.numKeys : -1;
            result.sliderFound = !!sl;
            result.detail = "Both Channels found but slider has " + (sl ? sl.numKeys : "no") + " keyframes.";
        }
    }

    // fallback: scan every effect for a slider property with keyframes
    if (!slider) {
        for (var f3 = 1; f3 <= effects.numProperties; f3++) {
            var eff3 = effects.property(f3);
            if (!eff3) continue;
            for (var sp = 1; sp <= eff3.numProperties; sp++) {
                var sub = eff3.property(sp);
                try {
                    if (sub && sub.matchName === "ADBE Slider Control-0001" && sub.numKeys > 0) {
                        result.candidates++;
                        if (!slider) slider = sub;
                    }
                } catch (eSub) {}
            }
        }
        if (!slider && result.stage !== "zero-keys") {
            result.stage = "slider";
            result.detail = "No slider property with keyframes found in any effect.";
        }
    }

    if (!slider) return result;

    result.ok = true;
    result.sliderFound = true;
    result.numKeys = slider.numKeys;
    result.stage = "ok";
    result.slider = slider;
    return result;
}

// Diagnostic: report every lookup stage for the current comp. Shown in the
// panel when the property still cannot be found.
function diagnoseAudioAmplitude() {
    var comp = getActiveComp();
    if (!comp) return ttJsonStringify({ ok: false, compName: null, error: "No active composition." });
    var d = findAmplitudeSlider(comp);
    return ttJsonStringify({
        ok: d.ok,
        compName: comp.name,
        stage: d.stage,
        layerFound: !!d.layer,
        layerName: d.layer,
        effectCount: d.effects,
        effectNames: d.effectNames,
        candidates: d.candidates,
        sliderFound: d.sliderFound,
        numKeys: d.numKeys,
        detail: d.detail
    });
}

// Find an existing "Audio Amplitude" layer in the active comp and check its
// Both Channels Slider keyframes. Returns JSON status for the panel.
function checkAudioAmplitude() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var d = findAmplitudeSlider(comp);
    if (!d.ok) {
        if (d.stage === "layer") {
            return ttJsonStringify({ found: false, ready: false, status: "Audio Amplitude layer not found", detail: d.detail });
        }
        if (d.stage === "zero-keys") {
            return ttJsonStringify({ found: true, ready: false, status: "No usable amplitude keyframes found", layerName: d.layer, keyCount: Math.max(0, d.numKeys), detail: d.detail });
        }
        return ttJsonStringify({ found: true, ready: false, status: "No usable amplitude keyframes found", layerName: d.layer, keyCount: 0, detail: d.detail });
    }
    return ttJsonStringify({ found: true, ready: true, status: "Audio Amplitude detected — ready to analyze", layerName: d.layer, keyCount: d.numKeys });
}

// ========================= BEATMARK PRO =========================

// List audio layers in the active comp + amplitude availability for the panel dropdown.
function listAudioLayers(audioIndex) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var d = findAmplitudeSlider(comp, audioIndex);
    var items = [];
    for (var i = 1; i <= comp.numLayers; i++) {
        var l = comp.layer(i);
        try {
            if (l instanceof AVLayer && l.hasAudio && !(l.nullLayer)) {
                items.push({ index: l.index, name: l.name, hasAmp: false });
            }
        } catch (eL) {}
    }
    return ttJsonStringify({
        layers: items,
        amp: { ok: d.ok, layerName: d.layer, numKeys: d.numKeys, stage: d.stage, detail: d.detail, candidates: d.candidates, matched: d.matched }
    });
}

// The panel reads the series, plans in Rust, and only then asks this to place
// markers. Nothing here decides thresholds or times.
function readCompTiming() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var fd = 0;
    try { fd = comp.frameDuration; } catch (eF) {}
    if (!(fd > 0)) return "Error: The comp has no valid frame duration.";
    return ttJsonStringify({ duration: comp.duration, frameDuration: fd, time: comp.time, name: comp.name });
}

function readAmplitudeSeries(audioIndex) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var ai = parseInt(audioIndex, 10) || 0;
    var d = findAmplitudeSlider(comp, ai);
    if (!d.ok) return "Error: " + (d.detail || "No usable amplitude keyframes found.");
    var slider = d.slider;
    var times = [], values = [];
    for (var k = 1; k <= slider.numKeys; k++) {
        try {
            var t = slider.keyTime(k), v = slider.keyValue(k);
            if (isFinite(t) && isFinite(v)) { times.push(t); values.push(v); }
        } catch (eK) {}
    }
    if (times.length < 4) return "Error: Not enough amplitude keyframes to analyze (" + times.length + ").";
    var fd = 0;
    try { fd = comp.frameDuration; } catch (eF2) {}
    if (!(fd > 0)) return "Error: The comp has no valid frame duration.";
    var compTimes = [], layerTimes = [];
    try {
        var cm = comp.markerProperty;
        for (var c = 1; c <= cm.numKeys; c++) compTimes.push(cm.keyTime(c));
    } catch (eC) {}
    try {
        if (ai >= 1) {
            var audioLayer = comp.layer(ai);
            var lm = audioLayer.markerProperty;
            for (var l = 1; l <= lm.numKeys; l++) layerTimes.push(lm.keyTime(l));
        }
    } catch (eL) {}
    return ttJsonStringify({
        ok: true, layerName: d.layer, times: times, values: values,
        frameDuration: fd, compDuration: comp.duration,
        existingCompTimes: compTimes, existingLayerTimes: layerTimes
    });
}

function applyBeatMarkers(markersJson, target, audioIndex) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var markers = null;
    try { markers = ttJsonParse(markersJson); } catch (eP) { return "Error: Invalid marker data."; }
    if (!markers || markers.length === 0) return ttJsonStringify({ placed: 0, skipped: 0 });
    var onLayer = (String(target || "comp").toLowerCase() === "layer");
    var audioLayer = null;
    if (onLayer) {
        try { audioLayer = comp.layer(parseInt(audioIndex, 10)); } catch (eA) { audioLayer = null; }
        if (!audioLayer) return "Error: Audio layer not found.";
    }
    var markerProp = onLayer ? audioLayer.markerProperty : comp.markerProperty;
    var fd = 0;
    try { fd = comp.frameDuration; } catch (eF) {}
    if (!(fd > 0)) return "Error: The comp has no valid frame duration.";
    var existing = {};
    try {
        for (var k = 1; k <= markerProp.numKeys; k++) {
            existing[Math.round(markerProp.keyTime(k) / fd)] = true;
        }
    } catch (eM) {}

    app.beginUndoGroup("Generate Beat Markers");
    try {
        var placed = 0, skipped = 0;
        for (var i = 0; i < markers.length; i++) {
            var marker = markers[i];
            var time = Number(marker.time);
            var frame = Math.round(time / fd);
            if (!isFinite(time) || existing[frame]) { skipped++; continue; }
            try {
                var label = String(marker.label || "Beat");
                var mv = new MarkerValue(label);
                var comment = String(marker.comment || "");
                if (comment.indexOf(TT_MARKER_TAG) < 0) comment = ttMarkerComment(label);
                mv.comment = comment;
                var color = parseInt(marker.labelColor, 10);
                mv.labelColor = (color >= 1 && color <= 16) ? color : 3;
                markerProp.setValueAtTime(time, mv);
                existing[frame] = true;
                placed++;
            } catch (eSet) {
                skipped++;
            }
        }
        return ttJsonStringify({ placed: placed, skipped: skipped });
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Generate the Audio Amplitude layer for the chosen audio layer using AE's real
// Convert Audio to Keyframes menu command. Two-phase: if a usable amplitude layer
// already exists, returns a reuse/regenerate prompt instead of duplicating.
function generateAudioAmplitudeLayer(regenerate, audioIndex) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";

    var ai = parseInt(audioIndex, 10) || 0;

    // existing usable amplitude layer?
    var existing = findAmplitudeSlider(comp, ai);
    if (existing.ok && regenerate !== true && regenerate !== "true") {
        return ttJsonStringify({ confirm: true, reuse: true, layerName: existing.layer, numKeys: existing.numKeys,
            message: "A usable Audio Amplitude layer already exists (" + existing.layer + ", " + existing.numKeys + " keys)." });
    }

    // Chosen layer from the panel dropdown, else the first selected audio layer.
    var audioLayer = null;
    if (ai >= 1) { try { audioLayer = comp.layer(ai); } catch (eA) { audioLayer = null; } }
    if (audioLayer && !((audioLayer instanceof AVLayer) && audioLayer.hasAudio)) audioLayer = null;
    if (!audioLayer) {
        var sel = comp.selectedLayers;
        for (var s = 0; s < sel.length; s++) {
            if (sel[s] instanceof AVLayer && sel[s].hasAudio && !sel[s].nullLayer) { audioLayer = sel[s]; break; }
        }
    }
    if (!audioLayer) return "Error: Select an audio layer in the timeline or pick one in the panel's Audio Layer dropdown first.";

    var preName = audioLayer.name;

    // The tool changes the selection; put the user's selection back afterwards.
    var previousSelection = [];
    try {
        var prevSel = comp.selectedLayers;
        for (var ps = 0; ps < prevSel.length; ps++) previousSelection.push(prevSel[ps]);
    } catch (ePrev) {}

    var cmdId = -1;
    var failure = "";
    var language = "";
    try { language = String(app.language); } catch (eLang) {}
    app.beginUndoGroup("Generate Audio Amplitude Layer");
    try {
        try { cmdId = app.findMenuCommandId("Convert Audio to Keyframes"); } catch (eMenu) { cmdId = -1; }
        if (!cmdId || cmdId <= 0) {
            failure = "Error: AE's English menu command \"Convert Audio to Keyframes\" was not found (AE UI language: " + (language || "unknown") +
                "). Run Animation > Keyframe Assistant > Convert Audio to Keyframes manually on \"" + preName + "\", then press Refresh.";
        } else {
            try {
                for (var u = 1; u <= comp.numLayers; u++) { try { comp.layer(u).selected = false; } catch (eD) {} }
                audioLayer.selected = true;
                app.executeCommand(cmdId);
            } catch (eCmd) {
                failure = "Error: Convert Audio to Keyframes failed for \"" + preName + "\": " + eCmd.toString();
            }
        }
    } finally {
        app.endUndoGroup();
        try {
            for (var r = 1; r <= comp.numLayers; r++) { comp.layer(r).selected = false; }
            for (var ps2 = 0; ps2 < previousSelection.length; ps2++) {
                try { previousSelection[ps2].selected = true; } catch (eSel) {}
            }
        } catch (eRestoreSel) {}
    }
    if (failure) return failure;

    // locate the resulting amplitude layer
    var d = findAmplitudeSlider(comp, ai);
    if (!d.ok) {
        if (d.stage === "layer") return "Error: Convert Audio to Keyframes ran but no Audio Amplitude layer was created.";
        return "Error: Audio Amplitude layer created but no usable keyframes found on it. " + (d.detail || "");
    }
    return "Generated " + d.layer + " with " + d.numKeys + " amplitude keyframes from \"" + preName + "\".";
}

// Legacy name patterns, kept only to clean up markers generated by older builds
// (before markers were tagged). New markers are removed by tag alone.
function legacyMarkerPatterns(naming, nameValue) {
    var patterns = [/^Beat$/i, /^Beat \d+$/i];
    if (naming === "custom" && nameValue) {
        var esc2 = String(nameValue).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        patterns.push(new RegExp("^" + esc2 + "$", "i"));
    } else if (naming === "sequential" && nameValue) {
        var esc3 = String(nameValue).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        patterns.push(new RegExp("^" + esc3 + " \\d+$", "i"));
    }
    return patterns;
}

// Remove tagged tool markers (plus legacy untagged names) from one marker property.
function clearMarkersByTag(markerProp, legacyPatterns) {
    var removed = 0;
    if (!markerProp) return removed;
    for (var k = markerProp.numKeys; k >= 1; k--) {
        var v = null, t = 0;
        try { v = markerProp.keyValue(k); t = markerProp.keyTime(k); } catch (eK) { continue; }
        var match = ttMarkerIsTool(v);
        if (!match && legacyPatterns) {
            var label = ttMarkerLabel(v);
            for (var p = 0; p < legacyPatterns.length; p++) {
                if (legacyPatterns[p].test(label)) { match = true; break; }
            }
        }
        if (match) {
            try { markerProp.deleteKeyAtTime(t); removed++; } catch (eDel) {}
        }
    }
    return removed;
}

// Clear tool-generated beat markers from the comp and any selected layer.
function clearToolMarkers(naming, nameValue) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    app.beginUndoGroup("Clear Beat Markers");
    try {
        var patterns = legacyMarkerPatterns(naming, nameValue);
        var removed = clearMarkersByTag(comp.markerProperty, patterns);
        var sel = comp.selectedLayers;
        for (var i = 0; i < sel.length; i++) {
            var lm = null;
            try { lm = sel[i].property("ADBE Marker"); } catch (eM) { lm = null; }
            if (!lm) { try { lm = sel[i].property("Marker"); } catch (eM2) { lm = null; } }
            if (lm) removed += clearMarkersByTag(lm, patterns);
        }
        if (removed < 1) return "No tool markers found (user markers preserved).";
        return "Removed " + removed + " tool marker(s). User markers preserved.";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// True only when the layer's effect parade carries the Audio Amplitude slider.
// A layer that merely happens to be named "Audio Amplitude" is not enough.
function isAmplitudeLayer(layer) {
    if (!layer) return false;
    return layerHasAmpEffect(layer);
}

// Remove Audio Amplitude layers after an explicit confirmation step (confirmed=true).
function removeAmpLayers(confirmed) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    if (confirmed !== true && confirmed !== "true") {
        // first call: report what would be affected, no deletion
        var names = [];
        for (var i = 1; i <= comp.numLayers; i++) {
            var l = comp.layer(i);
            try { if (isAmplitudeLayer(l)) names.push(l.name); } catch (eL) {}
        }
        if (names.length === 0) return "No Audio Amplitude layers found (the effect parade is checked, not just the name).";
        return ttJsonStringify({ confirm: true, layers: names });
    }
    app.beginUndoGroup("Remove Amp Layers");
    try {
        var removed = 0;
        for (var j = comp.numLayers; j >= 1; j--) {
            var l2 = comp.layer(j);
            try {
                if (isAmplitudeLayer(l2)) { comp.layer(j).remove(); removed++; }
            } catch (eR) {}
        }
        if (removed < 1) return "No Audio Amplitude layers found.";
        return "Removed " + removed + " Audio Amplitude layer(s). Original audio sources untouched.";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= ALIGN CLIPS TO BEATS =========================

// Align selected clip layers to beat intervals defined by comp beat markers.
// fitSpan=true stretches each clip to fill the whole beat interval; false only snaps in points.
function alignClipsToBeats(fitSpan) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var mk = comp.markerProperty;
    if (!mk) return "Error: No comp markers found. Run Generate Beat Markers first.";
    // Only tool-tagged beat markers define beats; user markers are ignored.
    var beats = [];
    for (var k = 1; k <= mk.numKeys; k++) {
        var v = null, t = 0;
        try { v = mk.keyValue(k); t = mk.keyTime(k); } catch (eV) { continue; }
        if (v && (ttMarkerIsTool(v) || ttMarkerIsLegacyBeat(v))) beats.push(t);
    }
    if (beats.length < 2) return "Error: Need at least 2 tool-generated beat markers on the comp. Run Generate Beat Markers first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select your clip layer(s) first (higher layer index = lower in timeline).";
    var layers = [];
    for (var i = 0; i < sel.length; i++) layers.push(sel[i]);
    layers.sort(function (a, b) { return b.index - a.index; });
    app.beginUndoGroup(fitSpan ? "Stretch To Fit Beats" : "Align Clips To Beats");
    try {
        var aligned = 0, skipped = 0, clamped = 0;
        var fd = comp.frameDuration;
        for (var li = 0; li < layers.length; li++) {
            var layer = layers[li];
            if (li >= beats.length - 1) break;
            var b1 = beats[li], b2 = beats[li + 1];
            var wasLocked = layerIsLocked(layer);
            if (wasLocked && !setLayerLocked(layer, false)) { skipped++; continue; }
            try {
                var clipSpan = layer.outPoint - layer.inPoint;
                if (fitSpan && clipSpan > 0) {
                    // retime clip to fit beat interval; a remap property without
                    // a usable key pair must not abort the in/out alignment
                    try { layer.timeRemapEnabled = true; } catch (eTr) {}
                    var tr = null;
                    try { tr = layer.property("ADBE Time Remapping"); } catch (eTrp) {}
                    if (tr) {
                        var v1 = 0, v2 = clipSpan;
                        try { if (layer.source && layer.source.duration > 0) v2 = layer.source.duration; } catch (eDur) {}
                        if (tr.numKeys >= 2) {
                            try { v1 = tr.keyValue(1); v2 = tr.keyValue(tr.numKeys); } catch (eKv) {}
                        }
                        try {
                            tr.setValueAtTime(b1, v1);
                            tr.setValueAtTime(b2, v2);
                        } catch (eSet) {}
                    }
                }
                // Never push the out point past the end of the source clip.
                var outPoint = b2;
                try {
                    if (layer.source && !layer.timeRemapEnabled && layer.source.duration > 0) {
                        var maxOut = layer.startTime + layer.source.duration;
                        if (maxOut < outPoint) { outPoint = maxOut; clamped++; }
                    }
                } catch (eClamp) {}
                if (outPoint <= b1 + fd * 0.5) outPoint = b2;
                layer.startTime = layer.startTime + (b1 - layer.inPoint);
                layer.inPoint = b1;
                layer.outPoint = outPoint;
                aligned++;
            } catch (eA) { skipped++; }
            setLayerLocked(layer, wasLocked);
        }
        if (aligned < 1) return "Error: No clips aligned. Check beat markers and selection.";
        return (fitSpan ? "Stretched " : "Aligned ") + aligned + " clip(s) to beats." +
            (clamped > 0 ? " " + clamped + " clip(s) clamped to their source duration." : "") +
            (skipped > 0 ? " Skipped " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= EASING / GRAPHS =========================

function buildEaseArrayFromSpeeds(speeds, influence) {
    // AE accepts influence only in 0.1..100; clamp so unusual curves degrade
    // to the nearest legal ease instead of throwing.
    var inf = parseFloat(influence);
    if (isNaN(inf)) inf = 33.33;
    inf = Math.max(0.1, Math.min(100, inf));
    var arr = [];
    for (var d = 0; d < speeds.length; d++) {
        arr.push(new KeyframeEase(speeds[d], inf));
    }
    return arr;
}

function toValueArray(v, dim) {
    if (v instanceof Array) return v;
    var arr = [];
    for (var d = 0; d < dim; d++) arr.push(v);
    return arr;
}

// Read the segment geometry once; Rust turns the curve into speeds, then
// applyEasingPlan walks the same properties in the same order and writes them.
function readEasingSegments() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) with keyframes.";
    var segments = [];
    for (var i = 0; i < sel.length; i++) {
        var props = [];
        try { collectKeyedProperties(sel[i], props); } catch (eCol) {}
        for (var p = 0; p < props.length; p++) {
            var prop = props[p];
            if (!prop || prop.numKeys < 2) continue;
            var keys = null;
            try {
                if (prop.selectedKeys && prop.selectedKeys.length > 0) keys = prop.selectedKeys;
            } catch (eSelKeys) {}
            if (!keys) {
                keys = [];
                for (var kk = 1; kk <= prop.numKeys; kk++) keys.push(kk);
            }
            if (keys.length < 2) continue;
            for (var k = 0; k < keys.length - 1; k++) {
                var a = keys[k], b = keys[k + 1];
                if (b <= a) continue;
                var t1 = 0, t2 = 0, v1 = null, v2 = null;
                try {
                    t1 = prop.keyTime(a); t2 = prop.keyTime(b);
                    v1 = prop.keyValue(a); v2 = prop.keyValue(b);
                } catch (eRead) { continue; }
                var d1 = (v1 instanceof Array) ? v1 : [v1];
                var d2 = (v2 instanceof Array) ? v2 : [v2];
                if (d1.length !== d2.length || d1.length === 0) continue;
                segments.push({ startTime: t1, endTime: t2, startValue: d1, endValue: d2 });
            }
        }
    }
    var fd = 0;
    try { fd = comp.frameDuration; } catch (eF) {}
    return ttJsonStringify({ segments: segments, frameDuration: fd, count: segments.length });
}

function applyEasingPlan(segmentsJson, planJson) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var segments = null, plan = null;
    try {
        segments = ttJsonParse(segmentsJson);
        plan = ttJsonParse(planJson);
    } catch (eP) { return "Error: Invalid easing data."; }
    if (!segments || !plan || !plan.eases || plan.eases.length !== segments.length) {
        return "Error: The keyframe selection changed. Run the easing tool again.";
    }
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) with keyframes.";
    var outInf = Number(plan.shape && plan.shape.outInfluence);
    var inInf = Number(plan.shape && plan.shape.inInfluence);
    if (!(outInf > 0)) outInf = 33.33;
    if (!(inInf > 0)) inInf = 33.33;
    outInf = Math.max(0.1, Math.min(100, outInf));
    inInf = Math.max(0.1, Math.min(100, inInf));

    app.beginUndoGroup("Apply Easing To Keyframes");
    try {
        var index = 0, affected = 0;
        for (var i = 0; i < sel.length; i++) {
            var props = [];
            try { collectKeyedProperties(sel[i], props); } catch (eCol) {}
            for (var p = 0; p < props.length; p++) {
                var prop = props[p];
                if (!prop || prop.numKeys < 2) continue;
                var keys = null;
                try {
                    if (prop.selectedKeys && prop.selectedKeys.length > 0) keys = prop.selectedKeys;
                } catch (eSelKeys) {}
                if (!keys) {
                    keys = [];
                    for (var kk = 1; kk <= prop.numKeys; kk++) keys.push(kk);
                }
                if (keys.length < 2) continue;
                for (var k = 0; k < keys.length - 1; k++) {
                    var a = keys[k], b = keys[k + 1];
                    if (b <= a) continue;
                    if (index >= plan.eases.length) break;
                    var ease = plan.eases[index];
                    index++;
                    if (!ease || !(ease.outSpeeds instanceof Array) || !(ease.inSpeeds instanceof Array)) continue;
                    if (ease.outSpeeds.length !== ease.inSpeeds.length || ease.outSpeeds.length === 0) continue;
                    var zero = [];
                    for (var z = 0; z < ease.outSpeeds.length; z++) zero.push(0);
                    var neutral = buildEaseArrayFromSpeeds(zero, 33.33);
                    var outEase = buildEaseArrayFromSpeeds(ease.outSpeeds, outInf);
                    var inEase = buildEaseArrayFromSpeeds(ease.inSpeeds, inInf);
                    try {
                        prop.setInterpolationTypeAtKey(a, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);
                        prop.setTemporalContinuousAtKey(a, false);
                        prop.setTemporalAutoBezierAtKey(a, false);
                        prop.setTemporalEaseAtKey(a, neutral, outEase);
                        prop.setInterpolationTypeAtKey(b, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);
                        prop.setTemporalContinuousAtKey(b, false);
                        prop.setTemporalAutoBezierAtKey(b, false);
                        prop.setTemporalEaseAtKey(b, inEase, neutral);
                        affected++;
                    } catch (eSet) {}
                }
            }
        }
        if (index !== segments.length) return "Error: The keyframe selection changed. Run the easing tool again.";
        if (affected < 1) return "Error: No editable keyframe segments found.";
        return "Applied easing to " + affected + " keyframe segment(s).";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Read the current ease curve of the first selected keyframe pair (or first two keys of first animated prop).
function readEasingFromAE() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select a layer with keyframes.";
    var layer = sel[0];
    var props = [];
    function collect(pg) {
        if (!pg) return;
        if (pg.propertyType === PropertyType.PROPERTY && pg.numKeys >= 2) { props.push(pg); return; }
        if (pg.numProperties) {
            for (var i = 1; i <= pg.numProperties; i++) collect(pg.property(i));
        }
    }
    for (var p = 1; p <= layer.numProperties; p++) collect(layer.property(p));
    if (props.length < 1) return "Error: No animated properties found on the selected layer.";
    var prop = props[0];
    var k1 = (prop.selectedKeys && prop.selectedKeys.length >= 2) ? prop.selectedKeys[0] : 1;
    var k2 = (prop.selectedKeys && prop.selectedKeys.length >= 2) ? prop.selectedKeys[1] : 2;
    var t1 = prop.keyTime(k1), t2 = prop.keyTime(k2);
    var span = Math.max(t2 - t1, comp.frameDuration);
    var v1 = prop.keyValue(k1), v2 = prop.keyValue(k2);
    var v1a = (v1 instanceof Array) ? v1 : [v1];
    var v2a = (v2 instanceof Array) ? v2 : [v2];
    var outEase, inEase;
    try { outEase = prop.keyOutTemporalEase(k1); } catch (eO) { outEase = null; }
    try { inEase = prop.keyInTemporalEase(k2); } catch (eI) { inEase = null; }
    var startSpeed = 0, endSpeed = 0, outInf = 33.33, inInf = 33.33;
    if (outEase && outEase.length > 0) { startSpeed = outEase[0].speed; outInf = outEase[0].influence; }
    if (inEase && inEase.length > 0) { endSpeed = inEase[0].speed; inInf = inEase[0].influence; }
    var baseSpeed = (v2a[0] - v1a[0]) / span;
    // convert speed+influence to approximate bezier control points
    var startSlope = baseSpeed !== 0 ? startSpeed / baseSpeed : 0;
    var endSlope = baseSpeed !== 0 ? endSpeed / baseSpeed : 0;
    var cp1y = startSlope / 3;
    var cp2y = 1 - endSlope / 3;
    var cp1x = outInf / 100;
    var cp2x = 1 - inInf / 100;
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
    return ttJsonStringify({
        propertyName: prop.name,
        segmentStart: t1.toFixed(2),
        segmentEnd: t2.toFixed(2),
        cp1x: clamp(Math.round(cp1x * 100) / 100, 0, 1),
        cp1y: clamp(Math.round(cp1y * 100) / 100, -0.5, 1.5),
        cp2x: clamp(Math.round(cp2x * 100) / 100, 0, 1),
        cp2y: clamp(Math.round(cp2y * 100) / 100, -0.5, 1.5)
    });
}

// ========================= CAPTIONS =========================

// Caption layers this tool owns: "Caption N - ..." and "Caption N Box - ...".
function isCaptionLayerName(name) {
    return /^Caption \d+ (?:Box )?- /i.test(String(name || ""));
}

function removeCaptionLayers(comp) {
    var removed = 0;
    for (var i = comp.numLayers; i >= 1; i--) {
        var l = comp.layer(i);
        try {
            if (isCaptionLayerName(l.name)) { l.remove(); removed++; }
        } catch (e) {}
    }
    return removed;
}

function hexToRgb01(hex, fallback) {
    var h = String(hex == null ? "" : hex).replace("#", "");
    if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return fallback || [1, 1, 1];
    var n = parseInt(h, 16);
    if (isNaN(n)) return fallback || [1, 1, 1];
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Add an effect once, by matchName, so re-applying a style never stacks effects.
function ensureLayerEffect(layer, matchNames) {
    try {
        var fx = layer.property("ADBE Effect Parade");
        if (!fx) return false;
        for (var i = 1; i <= fx.numProperties; i++) {
            var eff = null;
            try { eff = fx.property(i); } catch (eE) { continue; }
            for (var m = 0; m < matchNames.length; m++) {
                if (eff && eff.matchName === matchNames[m]) return true;
            }
        }
        for (var n = 0; n < matchNames.length; n++) {
            try { fx.addProperty(matchNames[n]); return true; } catch (eAdd) {}
        }
    } catch (e) {}
    return false;
}

function addCaptionBox(comp, txtLayer, style, ordinal) {
    try {
        var rect = txtLayer.sourceRectAtTime(txtLayer.inPoint, false);
        var w = Math.max(40, rect.width + 36);
        var h = Math.max(20, rect.height + 18);
        var pos = txtLayer.property("ADBE Transform Group").property("ADBE Position").value;
        var cx = pos[0] + rect.left + rect.width / 2;
        var cy = pos[1] + rect.top + rect.height / 2;
        var box = comp.layers.addSolid(hexToRgb01(style.boxColor, [0, 0, 0]),
            "Caption " + (ordinal + 1) + " Box - " + txtLayer.name, w, h, 1);
        try { box.moveAfter(txtLayer); } catch (eMove) {}
        try { box.property("ADBE Transform Group").property("ADBE Position").setValue([cx, cy]); } catch (ePos) {}
        var op = parseFloat(style.boxOpacity);
        if (isNaN(op)) op = 60;
        try { box.property("ADBE Transform Group").property("ADBE Opacity").setValue(Math.max(0, Math.min(100, op))); } catch (eOp) {}
        try { box.inPoint = txtLayer.inPoint; box.outPoint = txtLayer.outPoint; } catch (eTime) {}
    } catch (eBox) {}
}

// Apply a style preset to one text layer.
function applyCaptionStyleToLayer(comp, txtLayer, style, ordinal) {
    var yPercent = parseFloat(style.yPercent);
    if (isNaN(yPercent)) yPercent = 85;
    yPercent = Math.max(5, Math.min(95, yPercent));
    var srcText = txtLayer.property("Source Text");
    try {
        var doc = srcText.value;
        if (style.font) doc.font = String(style.font);
        var size = parseFloat(style.size);
        if (size > 0) doc.fontSize = Math.max(8, size);
        doc.applyFill = true;
        doc.fillColor = hexToRgb01(style.fill, [1, 1, 1]);
        if (style.strokeOn) {
            doc.applyStroke = true;
            doc.strokeWidth = Math.max(0, parseFloat(style.strokeWidth) || 0);
            doc.strokeColor = hexToRgb01(style.strokeColor, [0, 0, 0]);
            doc.strokeOverFill = true;
        } else {
            doc.applyStroke = false;
        }
        doc.justification = ParagraphJustification.CENTER_JUSTIFY;
        srcText.setValue(doc);
    } catch (eDoc) {}
    try { txtLayer.property("ADBE Transform Group").property("ADBE Position").setValue([comp.width / 2, comp.height * (yPercent / 100)]); } catch (eP) {}
    if (style.box) addCaptionBox(comp, txtLayer, style, ordinal);
    if (style.shadow) ensureLayerEffect(txtLayer, ["ADBE Drop Shadow", "ADBE DropShadow"]);
    if (style.glow) ensureLayerEffect(txtLayer, ["ADBE Glo2", "ADBE Glow"]);
}

// The plan already contains wrapped text and non-overlapping in/out times.
function applyCaptionPlan(captionsJson, styleJson) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var captions = null, style = {};
    try { captions = ttJsonParse(captionsJson); } catch (eC) { return "Error: Invalid caption data."; }
    try { style = styleJson ? ttJsonParse(styleJson) : {}; } catch (eS) { style = {}; }
    if (!captions || captions.length === 0) return "Error: No captions to apply.";
    app.beginUndoGroup("Apply Captions");
    try {
        var removed = removeCaptionLayers(comp);
        var created = 0, compacted = 0;
        for (var i = 0; i < captions.length; i++) {
            var caption = captions[i];
            var text = String(caption.text || "");
            if (!text) continue;
            var start = Number(caption.start);
            if (!isFinite(start)) start = 0;
            var end = Number(caption.end);
            if (!isFinite(end) || end <= start) end = start + 1;
            var txtLayer = comp.layers.addText(text.replace(/\n/g, "\r"));
            var source = String(caption.source || text).replace(/[\r\n]+/g, " ");
            txtLayer.name = "Caption " + (i + 1) + " - " + source.substring(0, 24);
            try {
                txtLayer.inPoint = Math.max(0, start);
                txtLayer.outPoint = Math.min(comp.duration, end);
            } catch (eT) {}
            applyCaptionStyleToLayer(comp, txtLayer, style, i);
            if (caption.compacted) compacted++;
            created++;
        }
        if (created < 1) return "Error: No valid caption lines found.";
        return "Applied " + created + " caption(s)." + (removed > 0 ? " Replaced " + removed + " existing." : "") +
            (compacted > 0 ? " " + compacted + " caption(s) exceeded the line limit and were compacted." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Re-style every caption layer this tool created, in place.
function applyCaptionStyle(styleJson) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var style = {};
    // ES3 runtime: use the same safe parser as every other new applicator.
    try { style = styleJson ? ttJsonParse(styleJson) : {}; } catch (eS) { return "Error: Invalid style data."; }
    app.beginUndoGroup("Apply Caption Style");
    try {
        var updated = 0;
        for (var i = comp.numLayers; i >= 1; i--) {
            var l = comp.layer(i);
            if (l instanceof TextLayer && /^Caption \d+ - /i.test(l.name)) {
                applyCaptionStyleToLayer(comp, l, style, updated);
                updated++;
            }
        }
        if (updated < 1) return "Error: No caption layers found. Apply captions first.";
        return "Updated the style of " + updated + " caption layer(s).";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

function removeCaptions() {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    app.beginUndoGroup("Remove Captions");
    try {
        var removed = removeCaptionLayers(comp);
        if (removed < 1) return "Error: No caption layers found (layers named \"Caption N - ...\").";
        return "Removed " + removed + " caption layer(s).";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// ========================= DISK CACHE (via Node) =========================
// Clearing cache is done from the panel via window.ceph Node fs (see main.js), not ExtendScript.

// ========================= MISC =========================

function ping() { return "pong"; }

// Host-side self test: environment, project/comp state and the presence of every
// host function the panel calls. Rendered by the panel's Settings > Diagnostics.
function selfTest() {
    var required = [
        "getCompStats", "createAdjustmentLayers", "createNullObjects",
        "stretchSelectedLayersKeyframesToLayer", "trimSelectedLayersToKeyframes",
        "autoPreCompose", "unprecomposeSelected", "precomposeEachSelected", "mergeSelectedLayers",
        "applyPresetPathToSelectedLayers", "alignClipsToBeats",
        "readTwixtorShots", "applyTwixtorPlan", "readSplitInputs", "applySplitPlan",
        "readEasingSegments", "applyEasingPlan", "readEasingFromAE",
        "readCompTiming", "readAmplitudeSeries", "applyBeatMarkers",
        "applyCaptionPlan", "applyCaptionStyle", "removeCaptions",
        "listAudioLayers", "clearToolMarkers", "removeAmpLayers",
        "generateAudioAmplitudeLayer", "centerTextLayers", "fitTextLayersToTitleSafe", "copyTextStyle",
        "selfTest", "ping"
    ];
    var report = {
        ok: true, host: { name: "After Effects", version: "", language: "", functions: [], missing: [] },
        project: { open: false, name: "", items: 0 },
        comp: { active: false, name: "", layers: 0, frameRate: 0 }
    };
    try { report.host.version = String(app.version); } catch (eV) {}
    try { report.host.language = String(app.language); } catch (eL) {}
    try {
        if (app.project) {
            report.project.open = true;
            report.project.name = String(app.project.file ? app.project.file.name : app.project.name || "(unsaved project)");
            report.project.items = app.project.numItems;
        }
    } catch (eP) {}
    try {
        var comp = getActiveComp();
        if (comp) {
            report.comp.active = true;
            report.comp.name = comp.name;
            report.comp.layers = comp.numLayers;
            report.comp.frameRate = Math.round(comp.frameRate * 100) / 100;
        }
    } catch (eC) {}
    for (var i = 0; i < required.length; i++) {
        var name = required[i];
        var present = false;
        try { present = (eval("typeof " + name) === "function"); } catch (eEval) { present = false; }
        report.host.functions.push({ name: name, present: present });
        if (!present) { report.host.missing.push(name); report.ok = false; }
    }
    return ttJsonStringify(report);
}
