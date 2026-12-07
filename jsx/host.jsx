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

// Markers created by this tool carry a trailing tag so Clear Markers and the
// marker-driven tools can tell them apart from user-created markers.
var TT_MARKER_TAG = " [tt]";

function ttMarkerComment(label) { return String(label) + TT_MARKER_TAG; }

function ttMarkerIsTool(value) {
    if (!value) return false;
    var c = "";
    try { c = String(value.comment || ""); } catch (e) { return false; }
    return c.indexOf(TT_MARKER_TAG) >= 0;
}

function ttMarkerLabel(value) {
    var c = "";
    try { c = String(value.comment || ""); } catch (e) {}
    return c.replace(/\s*\[tt\]\s*$/, "");
}

// ========================= STATS =========================

function getCompStats() {
    var proj = app.project;
    if (!proj) return "Error: No active project.";
    var comp = proj.activeItem;
    if (!comp || !(comp instanceof CompItem)) {
        return JSON.stringify({ compName: "(no comp selected)", totalLayers: 0, adjustmentLayers: 0, nullLayers: 0, precompLayers: 0, textLayers: 0, effectCount: 0, keyframeCount: 0, mostUsedEffect: "--" });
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
    return JSON.stringify(stats);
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
                if (!newLayer) { skipped++; continue; }
                try { newLayer.name = preName; } catch (eN) {}
                setLayerLocked(newLayer, wasLocked);
                created++;
            } catch (ePre) { skipped++; }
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
    try {
        // precompose() needs the layers editable; remember which ones were locked.
        for (var u = 0; u < sel.length; u++) {
            if (layerIsLocked(sel[u]) && setLayerLocked(sel[u], false)) lockedCount++;
        }
        var knownIds = collectCompSourceIds(comp);
        comp.layers.precompose(indices, mergedName, true);
        var newLayer = findPrecompLayer(comp, knownIds, mergedName);
        if (!newLayer) return "Error: Merge ran but the merged pre-comp layer could not be found.";
        try { newLayer.name = mergedName; } catch (eN) {}
        if (lockedCount > 0) setLayerLocked(newLayer, true);
        return "Merged " + indices.length + " layer(s) into \"" + mergedName + "\"." +
            (lockedCount > 0 ? " The merged layer is locked because its source layers were." : "");
    } catch (err) {
        // Put the locks back if precompose() failed halfway.
        if (lockedCount > 0) {
            for (var rl = 0; rl < sel.length; rl++) { try { sel[rl].locked = true; } catch (eRelock) {} }
        }
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

// Split selected layers at comp markers (optionally only this tool's markers)
// or at a fixed interval. Trim/remap state is left to AE's splitSource().
function splitLayersAtMarkers(mode, intervalSec, toolOnly) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) to split.";
    var useMarkers = (String(mode || "markers").toLowerCase() !== "interval");
    var onlyTool = (toolOnly === true || toolOnly === "true" || toolOnly === 1);
    var interval = parseFloat(intervalSec);
    if (!useMarkers && !(interval > 0)) return "Error: Enter a split interval greater than 0 seconds.";

    var markerTimes = [];
    if (useMarkers) {
        var mk = comp.markerProperty;
        for (var k = 1; k <= mk.numKeys; k++) {
            var v = null, mt = 0;
            try { v = mk.keyValue(k); mt = mk.keyTime(k); } catch (eM) { continue; }
            if (onlyTool && !ttMarkerIsTool(v)) continue;
            markerTimes.push(mt);
        }
        markerTimes.sort(function (a, b) { return a - b; });
        if (markerTimes.length === 0) return "Error: No suitable comp markers found. Generate beat markers first or choose a fixed interval.";
    }

    var layers = [];
    for (var i = 0; i < sel.length; i++) layers.push({ id: sel[i].id, name: sel[i].name });
    var oldTime = comp.time;
    var fd = comp.frameDuration;

    app.beginUndoGroup("Split Layers At Markers");
    try {
        var splits = 0, processed = 0, skipped = 0;
        for (var li = 0; li < layers.length; li++) {
            var layer = findLayerById(comp, layers[li].id);
            if (!layer) { skipped++; continue; }
            var wasLocked = layerIsLocked(layer);
            if (wasLocked && !setLayerLocked(layer, false)) { skipped++; continue; }
            var inP = 0, outP = 0;
            try { inP = layer.inPoint; outP = layer.outPoint; } catch (eT) { skipped++; continue; }
            var points = [];
            if (useMarkers) {
                for (var m = 0; m < markerTimes.length; m++) {
                    if (markerTimes[m] > inP + fd * 0.5 && markerTimes[m] < outP - fd * 0.5) points.push(markerTimes[m]);
                }
            } else {
                for (var t2 = inP + interval; t2 < outP - fd * 0.5; t2 += interval) points.push(t2);
            }
            var layerSplits = 0;
            for (var p = points.length - 1; p >= 0; p--) {
                var live = findLayerById(comp, layers[li].id);
                if (!live) break;
                try {
                    comp.time = points[p];
                    live.splitSource();
                    splits++;
                    layerSplits++;
                } catch (eSplit) {}
            }
            comp.time = oldTime;
            if (layerSplits > 0) processed++;
            if (wasLocked) {
                for (var rl = 1; rl <= comp.numLayers; rl++) {
                    try { if (comp.layer(rl).name === layers[li].name) comp.layer(rl).locked = true; } catch (eRl) {}
                }
            }
        }
        if (splits < 1) return "Error: No splits were made. Check the layer ranges and marker times.";
        return "Split " + processed + " layer(s) at " + splits + " point(s)." + (skipped > 0 ? " Skipped " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        try { comp.time = oldTime; } catch (eTime) {}
        app.endUndoGroup();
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

// anime mode: frame blend + pixel motion + precomp + time remap speed
function applyTwixtorClips(mode, speedPercent, useSourceResolution) {
    var comp = getActiveComp();
    if (!comp) return "Error: Select a composition first.";
    if (isGeneratedFlowframeName(comp.name)) {
        return "Error: Open the main comp before running Twixtor Clips. This is already a generated Twixtor clip comp.";
    }
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select your flowframe clip(s) first.";
    var speed = Math.max(1, Math.min(400, parseFloat(speedPercent) || 100)) / 100;
    // Comp-level frame blending / motion blur are switched on for the operation
    // and restored afterwards, so the project is left as it was before the run.
    var prevCompFrameBlending = false, prevCompMotionBlur = false;
    try { prevCompFrameBlending = !!comp.frameBlending; prevCompMotionBlur = !!comp.motionBlur; } catch (ePref) {}
    app.beginUndoGroup("Auto Flowframe");
    try {
        var applied = 0, skipped = 0;
        try { comp.frameBlending = true; comp.motionBlur = true; } catch (eCompFb) {}
        var shots = [];
        for (var i = 0; i < sel.length; i++) {
            var sl = sel[i];
            if (!isValidFlowframeLayer(sl)) continue;
            shots.push({ index: sl.index, name: sl.name, inPt: sl.inPoint, outPt: sl.outPoint,
                sourceWidth: (sl.source && sl.source.width) ? sl.source.width : comp.width,
                sourceHeight: (sl.source && sl.source.height) ? sl.source.height : comp.height,
                sourcePixelAspect: (sl.source && sl.source.pixelAspect) ? sl.source.pixelAspect : comp.pixelAspect });
        }
        if (shots.length < 1) return "Error: No layers were processed. Select normal source clips in the main comp, not already-generated Twixtor clips.";
        shots.sort(function (a, b) { return b.index - a.index; });

        for (var s = 0; s < shots.length; s++) {
            var shot = shots[s];
            try {
                var layer = comp.layer(shot.index);
                if (!isValidFlowframeLayer(layer)) { skipped++; continue; }
                var wasLocked = false;
                try { wasLocked = !!layer.locked; } catch (eLR) {}
                if (wasLocked) { try { layer.locked = false; } catch (eLU) {} }

                try { layer.motionBlur = true; } catch (eMb) {}
                try { layer.frameBlending = true; } catch (eFb) {}
                if (mode === "anime") {
                    try { layer.frameBlendingType = FrameBlendingType.PIXEL_MOTION; } catch (eFbt) {}
                }

                var preName = shot.name + " [Flowframe]";
                var knownIds = collectCompSourceIds(comp);
                try { comp.layers.precompose([shot.index], preName, true); } catch (ePre) {
                    if (wasLocked) { try { layer.locked = true; } catch (eRl) {} }
                    skipped++;
                    continue;
                }
                var newLayer = findPrecompLayer(comp, knownIds, preName);
                if (!newLayer) { skipped++; continue; }
                if (wasLocked) { setLayerLocked(newLayer, false); }

                var srcComp = null;
                try { srcComp = newLayer.source; } catch (eSrc2) {}
                if (srcComp && srcComp instanceof CompItem) {
                    // The precomp was just created for this layer. Only resize it
                    // when the user asked for source resolution and nothing else
                    // references the comp.
                    var exclusiveSource = true;
                    try { exclusiveSource = countCompUsage(srcComp) <= 1; } catch (eUse) {}
                    if (useSourceResolution && exclusiveSource) {
                        try { if (shot.sourceWidth > 0) srcComp.width = Math.round(shot.sourceWidth); } catch (eW) {}
                        try { if (shot.sourceHeight > 0) srcComp.height = Math.round(shot.sourceHeight); } catch (eH) {}
                        try { if (shot.sourcePixelAspect > 0) srcComp.pixelAspect = shot.sourcePixelAspect; } catch (ePA) {}
                    }
                    if (exclusiveSource) {
                        try { srcComp.displayStartTime = shot.inPt; } catch (eSD) {}
                    }

                    // Time remap: two keys, source time 0 at the in point and
                    // (duration * speed) at the out point, LINEAR interpolation.
                    try { if (!newLayer.timeRemapEnabled) newLayer.timeRemapEnabled = true; } catch (eTrOn) {}
                    var tr = null;
                    try { tr = newLayer.property("ADBE Time Remapping"); } catch (eTr) {}
                    if (tr) {
                        var layerDur = 0;
                        try { layerDur = newLayer.outPoint - newLayer.inPoint; } catch (eLd) {}
                        if (layerDur > 0) {
                            try {
                                while (tr.numKeys > 0) tr.removeKey(1);
                            } catch (eClear) {}
                            try {
                                tr.setValueAtTime(newLayer.inPoint, 0);
                                var remapOut = layerDur * speed;
                                try {
                                    tr.setValueAtTime(newLayer.outPoint, remapOut);
                                } catch (eOutPt) {
                                    tr.setValueAtTime(newLayer.outPoint - comp.frameDuration, remapOut);
                                }
                                for (var k = 1; k <= tr.numKeys; k++) {
                                    tr.setInterpolationTypeAtKey(k, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);
                                }
                            } catch (eRemap) {}
                        }
                    }
                }
                try { newLayer.name = shot.name + " [Flowframe]"; } catch (eNm) {}
                setLayerLocked(newLayer, wasLocked);
                applied++;
            } catch (eShot) {
                skipped++;
            }
        }
        if (applied < 1) return "Error: No layers were processed." + (skipped > 0 ? " Skipped: " + skipped + "." : "");
        return "Auto Flowframe applied to " + applied + " layer(s). [Engine v1]" + (skipped > 0 ? " Skipped: " + skipped + "." : "");
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
        try { comp.frameBlending = prevCompFrameBlending; } catch (eRestoreFb) {}
        try { comp.motionBlur = prevCompMotionBlur; } catch (eRestoreMb) {}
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
    if (!comp) return JSON.stringify({ ok: false, compName: null, error: "No active composition." });
    var d = findAmplitudeSlider(comp);
    return JSON.stringify({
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
            return JSON.stringify({ found: false, ready: false, status: "Audio Amplitude layer not found", detail: d.detail });
        }
        if (d.stage === "zero-keys") {
            return JSON.stringify({ found: true, ready: false, status: "No usable amplitude keyframes found", layerName: d.layer, keyCount: Math.max(0, d.numKeys), detail: d.detail });
        }
        return JSON.stringify({ found: true, ready: false, status: "No usable amplitude keyframes found", layerName: d.layer, keyCount: 0, detail: d.detail });
    }
    return JSON.stringify({ found: true, ready: true, status: "Audio Amplitude detected — ready to analyze", layerName: d.layer, keyCount: d.numKeys });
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
    return JSON.stringify({
        layers: items,
        amp: { ok: d.ok, layerName: d.layer, numKeys: d.numKeys, stage: d.stage, detail: d.detail, candidates: d.candidates, matched: d.matched }
    });
}

// Generate beat markers from real amplitude keyframes.
// opts: { audioIndex, mode ("strongest"|"all"), naming ("default"|"custom"|"sequential"),
//         nameValue, coloring ("random"|"single"|"strength"), colorValue,
//         prominence (1-10), everyN (1-16), target ("comp"|"layer") }
function generateBeatMarkers(optsJson) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var opts;
    try { opts = JSON.parse(optsJson); } catch (eO) { return "Error: Invalid options."; }

    // validate selected audio layer
    var audioLayer = null;
    var ai = parseInt(opts.audioIndex, 10);
    if (ai >= 1) {
        try { audioLayer = comp.layer(ai); } catch (eA) { audioLayer = null; }
        if (audioLayer && !((audioLayer instanceof AVLayer) && audioLayer.hasAudio)) {
            return "Error: Selected layer \"" + audioLayer.name + "\" is not an audio layer. Pick an audio layer from the dropdown.";
        }
    }
    if (!audioLayer) return "Error: Select an audio layer first.";

    // locate amplitude slider (real keyframes, not simulated). The selected
    // audio layer is used to prefer the matching amplitude layer when several exist.
    var d = findAmplitudeSlider(comp, ai);
    if (!d.ok) {
        if (d.stage === "layer") return "Error: No amplitude layer. Create one from the Beats tab (Generate Audio Amplitude Layer) or with Animation > Keyframe Assistant > Convert Audio to Keyframes.";
        return "Error: No usable amplitude keyframes found on " + (d.layer || "the Audio Amplitude layer") + ". " + (d.detail || "");
    }
    var slider = d.slider;

    var prominence = Math.max(1, Math.min(10, parseFloat(opts.prominence) || 5));
    var everyN = Math.max(1, Math.min(16, parseInt(opts.everyN, 10) || 1));
    var target = (String(opts.target || "comp").toLowerCase() === "layer") ? "layer" : "comp";

    app.beginUndoGroup("Generate Beat Markers");
    try {
        // read real keyframes
        var samples = [];
        var maxV = -9999, minV = 9999, sumV = 0;
        for (var k = 1; k <= slider.numKeys; k++) {
            var t = slider.keyTime(k);
            var v = slider.keyValue(k);
            samples.push({ t: t, v: v });
            sumV += v;
            if (v > maxV) maxV = v;
            if (v < minV) minV = v;
        }
        if (samples.length < 4) return "Error: Not enough amplitude keyframes to analyze.";
        var avgV = sumV / samples.length;
        var range = maxV - minV;
        if (range <= 0) return "Error: Amplitude data has no variation (all values equal).";

        // Threshold derived from the Prominence slider (1-10), which replaces the
        // old fixed sens = 3 / 8 magic numbers.
        var factor = 0.30 + (prominence - 1) * 0.055;
        factor += (opts.mode === "strongest") ? 0.10 : -0.05;
        factor = Math.max(0.05, Math.min(0.99, factor));
        var strongThreshold = minV + range * factor;
        var minGap = opts.mode === "strongest" ? 0.30 : 0.15; // seconds between beats

        var detected = [];
        var lastBeat = -99;
        for (var p = 1; p < samples.length - 1; p++) {
            var cur = samples[p];
            var prev = samples[p - 1], next = samples[p + 1];
            if (cur.v >= strongThreshold && cur.v >= prev.v && cur.v >= next.v) {
                var tFrame = Math.round(cur.t / comp.frameDuration) * comp.frameDuration;
                if (tFrame - lastBeat >= minGap) {
                    detected.push({ t: tFrame, strength: range > 0 ? (cur.v - minV) / range : 0 });
                    lastBeat = tFrame;
                }
            }
        }
        if (detected.length < 1) return "Error: No qualifying amplitude peaks found. Lower Prominence or try All Beats.";

        // "every Nth beat" filter, applied after detection in time order.
        var beatTimes = [];
        for (var e = 0; e < detected.length; e++) {
            if (everyN <= 1 || (e % everyN) === 0) beatTimes.push(detected[e]);
        }

        // BPM readout from the median gap between the beats that will be marked.
        var bpm = 0;
        if (beatTimes.length >= 2) {
            var gaps = [];
            for (var g = 1; g < beatTimes.length; g++) gaps.push(beatTimes[g].t - beatTimes[g - 1].t);
            gaps.sort(function (a, b) { return a - b; });
            var median = gaps[Math.floor(gaps.length / 2)];
            if (median > 0) {
                bpm = 60 / median;
                while (bpm < 60) bpm *= 2;
                while (bpm > 180) bpm /= 2;
                bpm = Math.round(bpm * 10) / 10;
            }
        }

        // Marker target: comp markers or the chosen audio layer's own markers.
        var markerProp = (target === "layer") ? audioLayer.markerProperty : comp.markerProperty;
        if (!markerProp) return "Error: Could not access the marker property on the selected target.";

        // existing markers on the target (avoid duplicates, preserve unrelated markers)
        var existing = {};
        for (var k2 = 1; k2 <= markerProp.numKeys; k2++) {
            existing[Math.round(markerProp.keyTime(k2) / comp.frameDuration)] = true;
        }

        // marker colors: AE comp/layer MarkerValue supports LabelColors 0-16.
        var COLORS = {
            red: 1, yellow: 2, aqua: 3, pink: 4, lavender: 5,
            peach: 6, seafoam: 7, blue: 8, green: 9, purple: 10,
            orange: 11, brown: 12, fuchsia: 13, cyan: 14,
            sandstone: 15, darkgreen: 16
        };
        var STRENGTH_LADDER = [COLORS.red, COLORS.orange, COLORS.yellow, COLORS.aqua, COLORS.blue]; // strong -> weak

        var naming = opts.naming || "default";
        var baseName = naming === "custom" ? String(opts.nameValue || "Beat") : "Beat";
        var prefix = naming === "sequential" ? String(opts.nameValue || "Scene") : "";
        var coloring = opts.coloring || "single";
        var singleColor = COLORS[(opts.colorValue || "aqua").toLowerCase()];
        if (singleColor === undefined) singleColor = COLORS.aqua;

        var placed = 0, skipped = 0;
        for (var b = 0; b < beatTimes.length; b++) {
            var bt = beatTimes[b];
            var frameIdx = Math.round(bt.t / comp.frameDuration);
            if (existing[frameIdx]) { skipped++; continue; }
            try {
                var label = "Beat";
                if (naming === "custom") label = baseName;
                else if (naming === "sequential") label = prefix + " " + (placed + 1);
                var mv = new MarkerValue(label);
                // The trailing tag identifies tool-created markers so Clear Markers
                // (and the align/split tools) can leave user markers alone.
                mv.comment = ttMarkerComment(label);
                if (coloring === "single") {
                    mv.labelColor = singleColor;
                } else if (coloring === "strength") {
                    // Red = strong, progressively weaker beats get cooler colors
                    var ladderIdx = Math.min(STRENGTH_LADDER.length - 1, Math.floor((1 - bt.strength) * STRENGTH_LADDER.length));
                    mv.labelColor = STRENGTH_LADDER[ladderIdx];
                } else if (coloring === "random") {
                    mv.labelColor = 1 + Math.floor(Math.random() * 16);
                }
                markerProp.setValueAtTime(bt.t, mv);
                existing[frameIdx] = true;
                placed++;
            } catch (eM) {}
        }
        var where = (target === "layer") ? (" on layer \"" + audioLayer.name + "\"") : " at comp level";
        if (placed < 1 && skipped > 0) {
            return JSON.stringify({ ok: true, placed: 0, skipped: skipped, beats: beatTimes.length, bpm: bpm, target: target, ampLayer: d.layer,
                message: "No new markers placed — all detected beat times already have markers" + where + "." });
        }
        var msg = "Created " + placed + " marker(s)" + where + "." + (skipped > 0 ? " Skipped " + skipped + " duplicate(s)." : "") +
            (bpm > 0 ? " Tempo ~" + bpm + " BPM." : "") + (d.candidates > 1 ? " " + d.detail : "");
        return JSON.stringify({ ok: true, placed: placed, skipped: skipped, beats: beatTimes.length, bpm: bpm, target: target,
            ampLayer: d.layer, ampMatched: d.matched, message: msg });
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
        return JSON.stringify({ confirm: true, reuse: true, layerName: existing.layer, numKeys: existing.numKeys,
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
        return JSON.stringify({ confirm: true, layers: names });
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
        if (v && ttMarkerIsTool(v)) beats.push(t);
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

// Apply cubic-bezier easing (cp1x, cp1y, cp2x, cp2y) to selected keyframe segments.
function applyEasingToKeyframes(cp1x, cp1y, cp2x, cp2y, outInfluence, inInfluence, startSlope, endSlope) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var sel = comp.selectedLayers;
    if (!sel || sel.length === 0) return "Error: Select layer(s) with keyframes. Selected keys are used when present; keys do not need to be selected.";
    app.beginUndoGroup("Apply Easing To Keyframes");
    try {
        var affectedSegments = 0;
        for (var i = 0; i < sel.length; i++) {
            var layer = sel[i];
            // Full recursion: effects, masks, text animators and shape contents.
            var props = [];
            try { collectKeyedProperties(layer, props); } catch (eCol) {}
            for (var p = 0; p < props.length; p++) {
                affectedSegments += applyEasingToProperty(props[p], cp1x, cp1y, cp2x, cp2y, outInfluence, inInfluence, startSlope, endSlope, comp);
            }
        }
        if (affectedSegments < 1) return "Error: No editable keyframe segments found.";
        return "Applied easing to " + affectedSegments + " keyframe segment(s).";
    } catch (err) {
        return "Error: " + err.toString();
    } finally {
        app.endUndoGroup();
    }
}

function applyEasingToProperty(prop, cp1x, cp1y, cp2x, cp2y, outInfluence, inInfluence, startSlope, endSlope, comp) {
    if (!prop || prop.propertyType !== PropertyType.PROPERTY || prop.numKeys < 2) return 0;
    var keys = (prop.selectedKeys && prop.selectedKeys.length > 0) ? prop.selectedKeys : null;
    if (!keys) {
        keys = [];
        for (var kk = 1; kk <= prop.numKeys; kk++) keys.push(kk);
    }
    if (keys.length < 2) return 0;
    var affected = 0;
    for (var k = 0; k < keys.length - 1; k++) {
        var startKeyIndex = keys[k], endKeyIndex = keys[k + 1];
        if (endKeyIndex <= startKeyIndex) continue;
        var dim = 1, startTime = 0, endTime = 0, startValue = 0, endValue = 0;
        try {
            var startKv = prop.keyValue(startKeyIndex);
            var endKv = prop.keyValue(endKeyIndex);
            if (startKv instanceof Array) dim = startKv.length;
            startTime = prop.keyTime(startKeyIndex);
            endTime = prop.keyTime(endKeyIndex);
            startValue = startKv;
            endValue = endKv;
        } catch (eRead) { continue; }
        var segmentDuration = Math.max(endTime - startTime, comp.frameDuration);
        var startValues = toValueArray(startValue, dim);
        var endValues = toValueArray(endValue, dim);
        var outSpeeds = [], inSpeeds = [];
        for (var d = 0; d < dim; d++) {
            var baseSpeed = (endValues[d] - startValues[d]) / segmentDuration;
            outSpeeds.push(baseSpeed * startSlope);
            inSpeeds.push(baseSpeed * endSlope);
        }
        // Idempotent: every ease is computed from the segment's own values and
        // the requested curve, never from the ease already on the key, so running
        // the tool twice produces exactly the same curve.
        var zeroSpeeds = [];
        for (var z = 0; z < dim; z++) zeroSpeeds.push(0);
        var neutralEase = buildEaseArrayFromSpeeds(zeroSpeeds, 33.33);
        var startOutEase = buildEaseArrayFromSpeeds(outSpeeds, outInfluence);
        var endInEase = buildEaseArrayFromSpeeds(inSpeeds, inInfluence);
        try {
            prop.setInterpolationTypeAtKey(startKeyIndex, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);
            prop.setTemporalContinuousAtKey(startKeyIndex, false);
            prop.setTemporalAutoBezierAtKey(startKeyIndex, false);
            prop.setTemporalEaseAtKey(startKeyIndex, neutralEase, startOutEase);
            prop.setInterpolationTypeAtKey(endKeyIndex, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);
            prop.setTemporalContinuousAtKey(endKeyIndex, false);
            prop.setTemporalAutoBezierAtKey(endKeyIndex, false);
            prop.setTemporalEaseAtKey(endKeyIndex, endInEase, neutralEase);
            affected++;
        } catch (eSet) {}
    }
    return affected;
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
    return JSON.stringify({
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

// Word-boundary wrapping. A word longer than the limit is never split; captions
// with too many lines are compacted into the allowed number of lines.
function wrapCaptionText(text, maxChars, maxLines) {
    var limit = parseInt(maxChars, 10);
    var maxL = parseInt(maxLines, 10);
    var clean = String(text == null ? "" : text).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
    if (!limit || limit < 8 || !maxL || maxL < 1) return { text: clean, repaired: false };
    var words = clean.split(" ");
    var out = [], cur = "";
    for (var i = 0; i < words.length; i++) {
        var w = words[i];
        if (!w) continue;
        if (!cur) cur = w;
        else if ((cur + " " + w).length <= limit) cur += " " + w;
        else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    var repaired = false;
    if (out.length > maxL) {
        repaired = true;
        var compact = out.slice(0, maxL - 1);
        compact.push(out.slice(maxL - 1).join(" "));
        out = compact;
    }
    return { text: out.join("\n"), repaired: repaired };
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

// captionLinesJson: [["0.0","Hello"],["2.5","World"], ...] ; each becomes a text layer.
// Re-applying replaces the caption layers this tool created earlier.
function applyCaptions(captionLinesJson, durationSec, fontSize, styleJson) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var lines;
    try { lines = JSON.parse(captionLinesJson); } catch (eJ) { return "Error: Invalid caption data."; }
    if (!lines || lines.length === 0) return "Error: No captions to apply.";
    var dur = Math.max(0.5, parseFloat(durationSec) || 3);
    var fs = Math.max(8, parseFloat(fontSize) || 60);
    var style = {};
    try { style = styleJson ? JSON.parse(styleJson) : {}; } catch (eS) { style = {}; }
    if (!(parseFloat(style.size) > 0)) style.size = fs;
    app.beginUndoGroup("Apply Captions");
    try {
        // Replace, never stack: previous caption layers and their boxes go first.
        var removed = removeCaptionLayers(comp);
        var created = 0, repaired = 0;
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            var startT = parseFloat(line[0]);
            if (isNaN(startT)) startT = 0;
            var text = String(line[1] || "");
            if (!text) continue;
            var wrapped = wrapCaptionText(text, style.maxChars, style.maxLines);
            if (wrapped.repaired) repaired++;
            var txtLayer = comp.layers.addText(wrapped.text.replace(/\n/g, "\r"));
            txtLayer.name = "Caption " + (i + 1) + " - " + text.substring(0, 24);
            try {
                txtLayer.inPoint = startT;
                txtLayer.outPoint = Math.min(comp.duration, startT + dur);
            } catch (eT) {}
            applyCaptionStyleToLayer(comp, txtLayer, style, i);
            created++;
        }
        if (created < 1) return "Error: No valid caption lines found.";
        return "Applied " + created + " caption(s)." + (removed > 0 ? " Replaced " + removed + " existing." : "") +
            (repaired > 0 ? " " + repaired + " caption(s) exceeded the line limit and were compacted." : "");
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
    try { style = styleJson ? JSON.parse(styleJson) : {}; } catch (eS) { return "Error: Invalid style data."; }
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

// Silence-based auto timing (no transcription, no network). Uses the amplitude
// keyframes and the minimum silence gap / minimum block length controls.
function planCaptionTimings(textLinesJson, minGapSec, minBlockSec, durationSec, audioIndex) {
    var comp = getActiveComp();
    if (!comp) return "Error: Open a comp first.";
    var lines;
    try { lines = JSON.parse(textLinesJson); } catch (eJ) { return "Error: Invalid caption text data."; }
    if (!lines || lines.length === 0) return "Error: No caption lines to time.";
    var minGap = Math.max(0.05, parseFloat(minGapSec) || 0.3);
    var minBlock = Math.max(0.1, parseFloat(minBlockSec) || 0.8);
    var maxDur = Math.max(0.5, parseFloat(durationSec) || 3);
    var d = findAmplitudeSlider(comp, audioIndex);
    if (!d.ok) {
        if (d.stage === "layer") return "Error: No Audio Amplitude layer. Open the Beats tab and run Generate Audio Amplitude Layer first.";
        return "Error: No usable amplitude keyframes on " + (d.layer || "the Audio Amplitude layer") + ". Open the Beats tab and check the amplitude layer. " + (d.detail || "");
    }
    var slider = d.slider;
    var samples = [];
    var maxV = -9999, minV = 9999;
    for (var k = 1; k <= slider.numKeys; k++) {
        var t = 0, v = 0;
        try { t = slider.keyTime(k); v = slider.keyValue(k); } catch (eK) { continue; }
        samples.push({ t: t, v: v });
        if (v > maxV) maxV = v;
        if (v < minV) minV = v;
    }
    if (samples.length < 4) return "Error: Not enough amplitude keyframes to analyze (" + samples.length + ").";
    var range = maxV - minV;
    if (range <= 0) return "Error: Amplitude data has no variation, so speech blocks cannot be separated.";
    var step = samples.length > 1 ? (samples[1].t - samples[0].t) : comp.frameDuration;
    if (!(step > 0)) step = comp.frameDuration;
    var threshold = minV + range * 0.10;

    var blocks = [];
    var runStart = -1, lastAbove = 0;
    var i = 0;
    while (i < samples.length) {
        if (samples[i].v >= threshold) {
            if (runStart < 0) runStart = samples[i].t;
            lastAbove = samples[i].t;
            i++;
            continue;
        }
        var j = i;
        while (j < samples.length && samples[j].v < threshold) j++;
        var silenceStart = samples[i].t;
        var silenceEnd = (j < samples.length) ? samples[j].t : samples[samples.length - 1].t + step;
        if (runStart >= 0 && (silenceEnd - silenceStart) >= minGap) {
            blocks.push({ start: runStart, end: lastAbove + step });
            runStart = -1;
        }
        i = j;
    }
    if (runStart >= 0) blocks.push({ start: runStart, end: lastAbove + step });
    if (blocks.length === 0) return "Error: No speech blocks found at this minimum silence gap (" + minGap + "s). Lower the gap and try again.";

    var kept = [];
    for (var b = 0; b < blocks.length; b++) {
        var start = Math.max(0, blocks[b].start);
        var end = Math.min(comp.duration, blocks[b].end);
        if (end - start < minBlock) continue;
        if (end - start > maxDur) end = start + maxDur;
        if (b + 1 < blocks.length) end = Math.min(end, Math.max(start + step, blocks[b + 1].start));
        kept.push([Math.round(start * 1000) / 1000, end]);
    }
    if (kept.length === 0) return "Error: Every detected block is shorter than the minimum block length (" + minBlock + "s).";

    var timings = [];
    var used = Math.min(lines.length, kept.length);
    for (var c = 0; c < used; c++) {
        timings.push([kept[c][0], String(lines[c])]);
    }
    return JSON.stringify({
        ok: true,
        timings: timings,
        blocks: kept.length,
        used: used,
        amplitudeLayer: d.layer,
        amplitudeMatched: d.matched,
        detail: "Used \"" + d.layer + "\" (" + samples.length + " amplitude keys)." +
            (used < lines.length ? " " + (lines.length - used) + " caption(s) have no speech block and will not be used." : "")
    });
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
        "applyPresetPathToSelectedLayers", "applyTwixtorClips", "alignClipsToBeats", "splitLayersAtMarkers",
        "applyEasingToKeyframes", "readEasingFromAE",
        "applyCaptions", "applyCaptionStyle", "removeCaptions", "planCaptionTimings",
        "listAudioLayers", "generateBeatMarkers", "clearToolMarkers", "removeAmpLayers",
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
    return JSON.stringify(report);
}
