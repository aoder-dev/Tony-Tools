#![cfg_attr(not(test), deny(clippy::unwrap_used, clippy::expect_used))]

#[macro_use]
extern crate napi_derive;

pub mod beats;
pub mod captions;
pub mod easing;
pub mod fs_tools;
pub mod models;
pub mod twixtor;

use napi::bindgen_prelude::{AsyncTask, Env, Task};
use napi::Result;

use models::{
    AmplitudeSeries, BeatConfig, BeatPlan, CacheReport, CaptionLine, CaptionPlan, CaptionStyle,
    DiagnosticResult, EaseSegment, EasingPlan, PresetScan, SplitLayer, SplitPlan, TwixtorPlan,
    TwixtorShot,
};

/// Version of the native core, checked by the panel diagnostics.
#[napi]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Tiny smoke-test export used to verify the ABI on old Node runtimes.
#[napi]
pub fn core_ping(value: String) -> String {
    format!("pong:{value}")
}

/// Build a double-quoted JavaScript string literal that is safe to interpolate
/// into `evalScript()`. Everything outside printable ASCII is emitted as
/// `\uXXXX`, including U+2028/U+2029 (line separators that terminate an ES3
/// string literal) and surrogate pairs.
#[napi]
pub fn extendscript_string(value: String) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for unit in value.encode_utf16() {
        match unit {
            0x08 => out.push_str("\\b"),
            0x09 => out.push_str("\\t"),
            0x0a => out.push_str("\\n"),
            0x0b => out.push_str("\\v"),
            0x0c => out.push_str("\\f"),
            0x0d => out.push_str("\\r"),
            0x22 => out.push_str("\\\""),
            0x5c => out.push_str("\\\\"),
            0x20..=0x7e => out.push(char::from_u32(u32::from(unit)).unwrap_or('?')),
            _ => out.push_str(&format!("\\u{unit:04x}")),
        }
    }
    out.push('"');
    out
}

#[napi]
pub fn diagnostics() -> DiagnosticResult {
    DiagnosticResult {
        core_version: env!("CARGO_PKG_VERSION").to_string(),
        napi_level: 1,
        build_profile: if cfg!(debug_assertions) {
            "debug".to_string()
        } else {
            "release".to_string()
        },
        functions: [
            "planBeats",
            "parseCaptionText",
            "planCaptions",
            "planEasing",
            "planTwixtor",
            "planSplits",
            "scanPresets",
            "scanPresetsAt",
            "cleanMediaCache",
            "extendscriptString",
            "diagnostics",
        ]
        .iter()
        .map(|name| (*name).to_string())
        .collect(),
    }
}

// ---------------------------------------------------------------------------
// Beats
// ---------------------------------------------------------------------------

pub struct BeatsTask {
    series: AmplitudeSeries,
    config: BeatConfig,
}

impl Task for BeatsTask {
    type Output = BeatPlan;
    type JsValue = BeatPlan;

    fn compute(&mut self) -> Result<Self::Output> {
        beats::plan_beats(&self.series, &self.config)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Peak detection is O(samples) but can see tens of thousands of keyframes on
/// long comps; run it on libuv's pool so the CEP UI thread stays responsive.
#[napi]
pub fn plan_beats(series: AmplitudeSeries, config: BeatConfig) -> AsyncTask<BeatsTask> {
    AsyncTask::new(BeatsTask { series, config })
}

// ---------------------------------------------------------------------------
// Captions
// ---------------------------------------------------------------------------

#[napi]
pub fn parse_caption_text(text: String) -> Vec<CaptionLine> {
    captions::parse_caption_text(&text)
}

#[napi]
#[allow(clippy::too_many_arguments)] // one flat IPC signature is simpler for the JS bridge.
pub fn plan_captions(
    lines: Vec<CaptionLine>,
    style: CaptionStyle,
    caption_duration: f64,
    min_gap: f64,
    min_block: f64,
    series: Option<AmplitudeSeries>,
    comp_duration: f64,
    frame_duration: f64,
) -> Result<CaptionPlan> {
    captions::plan_captions(
        &lines,
        &style,
        caption_duration,
        min_gap,
        min_block,
        series.as_ref(),
        comp_duration,
        frame_duration,
    )
}

// ---------------------------------------------------------------------------
// Easing and Twixtor
// ---------------------------------------------------------------------------

#[napi]
pub fn plan_easing(
    segments: Vec<EaseSegment>,
    curve: String,
    frame_duration: f64,
) -> Result<EasingPlan> {
    easing::plan_easing(&segments, &curve, frame_duration)
}

#[napi]
pub fn plan_twixtor(shots: Vec<TwixtorShot>, speed_percent: f64) -> Result<TwixtorPlan> {
    twixtor::plan_twixtor(&shots, speed_percent)
}

#[napi]
pub fn plan_splits(
    layers: Vec<SplitLayer>,
    markers: Vec<f64>,
    interval: f64,
    frame_duration: f64,
    use_markers: bool,
) -> Result<SplitPlan> {
    twixtor::plan_splits(&layers, &markers, interval, frame_duration, use_markers)
}

// ---------------------------------------------------------------------------
// Filesystem (libuv worker pool)
// ---------------------------------------------------------------------------

pub struct PresetTask;

impl Task for PresetTask {
    type Output = PresetScan;
    type JsValue = PresetScan;

    fn compute(&mut self) -> Result<Self::Output> {
        let roots = fs_tools::default_preset_roots();
        Ok(fs_tools::scan_presets(&roots))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn scan_presets() -> AsyncTask<PresetTask> {
    AsyncTask::new(PresetTask)
}

pub struct PresetAtTask {
    roots: Vec<std::path::PathBuf>,
}

impl Task for PresetAtTask {
    type Output = PresetScan;
    type JsValue = PresetScan;

    fn compute(&mut self) -> Result<Self::Output> {
        Ok(fs_tools::scan_presets(&self.roots))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

/// Scan one explicitly chosen preset folder (the panel's folder picker).
#[napi]
pub fn scan_presets_at(roots: Vec<String>) -> AsyncTask<PresetAtTask> {
    AsyncTask::new(PresetAtTask {
        roots: roots.into_iter().map(std::path::PathBuf::from).collect(),
    })
}

pub struct CacheTask {
    dry_run: bool,
}

impl Task for CacheTask {
    type Output = CacheReport;
    type JsValue = CacheReport;

    fn compute(&mut self) -> Result<Self::Output> {
        let roots = fs_tools::default_cache_roots();
        Ok(fs_tools::clean_cache(&roots, self.dry_run))
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn clean_media_cache(dry_run: bool) -> AsyncTask<CacheTask> {
    AsyncTask::new(CacheTask { dry_run })
}

/// Exposed so the panel can show which folders the cleaner will touch before
/// the user commits to a deletion.
#[napi]
pub fn preset_roots() -> Vec<String> {
    fs_tools::default_preset_roots()
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

#[napi]
pub fn cache_roots() -> Vec<String> {
    fs_tools::default_cache_roots()
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ext_quotes_quotes_backslashes_and_newlines() {
        let encoded = extendscript_string("he said \"hi\"\\\nnext".to_string());
        assert_eq!(encoded, "\"he said \\\"hi\\\"\\\\\\nnext\"");
    }

    #[test]
    fn ext_escapes_line_separators_and_non_ascii() {
        assert_eq!(extendscript_string("\u{2028}".to_string()), "\"\\u2028\"");
        assert_eq!(extendscript_string("\u{2029}".to_string()), "\"\\u2029\"");
        assert_eq!(extendscript_string("é".to_string()), "\"\\u00e9\"");
        assert_eq!(
            extendscript_string("😀".to_string()),
            "\"\\ud83d\\ude00\"",
            "astral characters must be escaped as a surrogate pair"
        );
    }

    #[test]
    fn ext_never_emits_raw_control_characters() {
        let encoded = extendscript_string("a\u{0}b\u{1f}c".to_string());
        assert!(encoded
            .chars()
            .all(|c| c == '"' || (' '..='~').contains(&c) || c == '\\' || c == 'u'));
        assert!(encoded.contains("\\u0000"));
    }

    #[test]
    fn diagnostics_lists_the_public_surface() {
        let result = diagnostics();
        assert_eq!(result.core_version, env!("CARGO_PKG_VERSION"));
        assert_eq!(result.napi_level, 1);
        assert!(result.functions.contains(&"planBeats".to_string()));
    }
}
