//! Typed IPC payloads.
//!
//! The panel calls these through napi (plain JS objects), and the ExtendScript
//! side only receives already-planned primitives. Field names are exposed to JS
//! in camelCase by napi-derive.

use napi_derive::napi;

/// Amplitude keyframes read from AE's "Audio Amplitude" layer, in seconds.
#[napi(object)]
pub struct AmplitudeSeries {
    pub layer_name: String,
    pub times: Vec<f64>,
    pub values: Vec<f64>,
    pub frame_duration: f64,
    pub comp_duration: f64,
}

#[napi(object)]
pub struct BeatConfig {
    /// `strongest` or `all`.
    pub mode: String,
    /// 1-10, clamped by the engine.
    pub prominence: u32,
    /// 1-16, applied after detection in time order.
    pub every_nth: u32,
    /// `default`, `custom` or `sequential`.
    pub naming_mode: String,
    pub name_value: Option<String>,
    /// `random`, `single` or `strength`.
    pub color_mode: String,
    pub color_value: Option<String>,
    /// Marker times that already exist (used to skip duplicates by frame).
    pub existing_times: Vec<f64>,
}

#[napi(object)]
pub struct BeatMarker {
    pub time: f64,
    pub label: String,
    /// Always ends with the `[tt]` ownership tag.
    pub comment: String,
    /// AE label colour 1-16.
    pub label_color: u32,
    /// 0-1 relative strength, used by the strength colour mode.
    pub strength: f64,
}

#[napi(object)]
pub struct BeatPlan {
    pub markers: Vec<BeatMarker>,
    /// Beat count after the every-Nth filter, before duplicate removal.
    pub beats: u32,
    pub skipped: u32,
    pub bpm: Option<f64>,
    pub amplitude_layer: String,
    pub message: String,
}

#[napi(object)]
pub struct CaptionLine {
    /// `None` means the line had no valid timestamp.
    pub start: Option<f64>,
    pub text: String,
}

#[napi(object)]
pub struct CaptionStyle {
    pub max_chars: u32,
    pub max_lines: u32,
}

#[napi(object)]
pub struct PlannedCaption {
    pub start: f64,
    pub end: f64,
    /// Wrapped text, lines separated by `\n`.
    pub text: String,
    /// Original single-line text, used for layer names.
    pub source: String,
    pub compacted: bool,
}

#[napi(object)]
pub struct CaptionPlan {
    pub captions: Vec<PlannedCaption>,
    pub compacted: u32,
    pub blocks: u32,
    pub used: u32,
    pub untimed: u32,
    pub detail: String,
}

#[napi(object)]
pub struct SilenceBlock {
    pub start: f64,
    pub end: f64,
}

/// One keyframe-to-keyframe segment of one property.
#[napi(object)]
pub struct EaseSegment {
    pub start_time: f64,
    pub end_time: f64,
    pub start_value: Vec<f64>,
    pub end_value: Vec<f64>,
}

#[napi(object)]
pub struct EaseShape {
    pub out_influence: f64,
    pub in_influence: f64,
    pub start_slope: f64,
    pub end_slope: f64,
}

#[napi(object)]
pub struct SegmentEase {
    pub out_speeds: Vec<f64>,
    pub in_speeds: Vec<f64>,
}

#[napi(object)]
pub struct EasingPlan {
    pub eases: Vec<SegmentEase>,
    pub shape: EaseShape,
    pub affected: u32,
}

#[napi(object)]
pub struct TwixtorShot {
    pub index: i32,
    pub name: String,
    pub in_point: f64,
    pub out_point: f64,
    pub frame_duration: f64,
}

#[napi(object)]
pub struct TwixtorShotPlan {
    pub index: i32,
    pub name: String,
    pub in_time: f64,
    pub out_time: f64,
    pub remap_in: f64,
    pub remap_out: f64,
}

#[napi(object)]
pub struct TwixtorPlan {
    pub shots: Vec<TwixtorShotPlan>,
    pub skipped: Vec<String>,
    pub speed: f64,
}

#[napi(object)]
pub struct SplitLayer {
    pub id: i32,
    pub name: String,
    pub in_point: f64,
    pub out_point: f64,
}

#[napi(object)]
pub struct SplitLayerPlan {
    pub id: i32,
    pub name: String,
    pub times: Vec<f64>,
    pub skipped: bool,
}

#[napi(object)]
pub struct SplitPlan {
    pub layers: Vec<SplitLayerPlan>,
    pub total: u32,
}

#[napi(object)]
pub struct PresetEntry {
    pub name: String,
    pub path: String,
    pub category: String,
}

#[napi(object)]
pub struct PresetScan {
    pub presets: Vec<PresetEntry>,
    pub roots: Vec<String>,
    pub missing: Vec<String>,
    pub warnings: Vec<String>,
}

#[napi(object)]
pub struct CacheReport {
    pub roots: Vec<String>,
    pub found_files: u32,
    pub found_bytes: i64,
    pub deleted_files: u32,
    pub deleted_bytes: i64,
    pub skipped_files: u32,
    pub skipped_bytes: i64,
    pub errors: Vec<String>,
    pub dry_run: bool,
}

#[napi(object)]
pub struct DiagnosticResult {
    pub core_version: String,
    pub napi_level: u32,
    pub build_profile: String,
    pub functions: Vec<String>,
}
