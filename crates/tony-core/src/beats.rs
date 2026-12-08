#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

//! Deterministic beat detection and marker planning.
//!
//! This is the pure replacement for the peak loop that used to live in
//! `jsx/host.jsx` (`generateBeatMarkers`). It never touches After Effects:
//! the host reads the amplitude keyframes, this module decides where the
//! markers go, and the host applies them inside one undo group.

use std::collections::HashSet;

use crate::models::{AmplitudeSeries, BeatConfig, BeatMarker, BeatPlan};

/// Marker ownership tag. Every comment this module emits ends with it.
const MARKER_TAG: &str = "[tt]";

const COLOR_RED: u32 = 1;
const COLOR_YELLOW: u32 = 2;
const COLOR_AQUA: u32 = 3;
const COLOR_ORANGE: u32 = 11;
const COLOR_BLUE: u32 = 8;

/// Strong -> weak ladder used by the `strength` colour mode.
const STRENGTH_COLORS: [u32; 5] = [
    COLOR_RED,
    COLOR_ORANGE,
    COLOR_YELLOW,
    COLOR_AQUA,
    COLOR_BLUE,
];

fn fail<T>(message: impl Into<String>) -> napi::Result<T> {
    Err(napi::Error::from_reason(message.into()))
}

/// Plan markers from an amplitude series.
///
/// The series must come from AE in time order. All validation happens here so
/// the panel can show one actionable message instead of a half-applied edit.
pub fn plan_beats(series: &AmplitudeSeries, config: &BeatConfig) -> napi::Result<BeatPlan> {
    if series.times.len() != series.values.len() {
        return fail(format!(
            "Amplitude series is inconsistent: {} times but {} values.",
            series.times.len(),
            series.values.len()
        ));
    }
    if series.times.len() < 4 {
        return fail(format!(
            "Not enough amplitude keyframes to analyze ({}). At least 4 are required.",
            series.times.len()
        ));
    }
    if !series.frame_duration.is_finite() || series.frame_duration <= 0.0 {
        return fail(format!(
            "Invalid composition frame duration ({}). The comp may not be open.",
            series.frame_duration
        ));
    }

    for (index, (&time, &value)) in series.times.iter().zip(series.values.iter()).enumerate() {
        if !time.is_finite() || !value.is_finite() {
            return fail(format!(
                "Amplitude keyframe {} is not a finite number (time {time}, value {value}).",
                index + 1
            ));
        }
    }
    for pair in series.times.windows(2) {
        if pair[1] < pair[0] {
            return fail(
                "Amplitude keyframes are not sorted by time. Re-run Convert Audio to Keyframes.",
            );
        }
    }

    // Keep the shipping tool's specific diagnostic: a flat series is a user
    // setup problem, not simply "no peaks found".
    let mut min_value = f64::INFINITY;
    let mut max_value = f64::NEG_INFINITY;
    for &value in &series.values {
        if value < min_value {
            min_value = value;
        }
        if value > max_value {
            max_value = value;
        }
    }
    if !(max_value - min_value).is_finite() || max_value - min_value <= 0.0 {
        return fail("Amplitude data has no variation (all values equal).");
    }

    let mode = normalize_mode(&config.mode);
    let every_nth = config.every_nth.clamp(1, 16);
    let detected = detect_peaks(
        &series.times,
        &series.values,
        mode,
        config.prominence,
        every_nth,
        series.frame_duration,
    );
    if detected.is_empty() {
        return fail(
            "No qualifying amplitude peaks found. Lower Prominence or try the All Beats mode.",
        );
    }

    // `detect_peaks` already applied the every-Nth filter; this list is the
    // beat list used for BPM and for the `beats` count reported to the UI.
    let beat_times: Vec<f64> = detected.iter().map(|(time, _)| *time).collect();
    let beats = beat_times.len() as u32;
    let bpm = estimate_bpm(&beat_times);

    let mut existing = HashSet::with_capacity(config.existing_times.len());
    for &time in &config.existing_times {
        if let Some(key) = frame_key(time, series.frame_duration) {
            existing.insert(key);
        }
    }

    let naming = normalize_naming(&config.naming_mode, config.name_value.as_deref());
    let color_mode = normalize_color_mode(&config.color_mode);
    let single_color = config
        .color_value
        .as_deref()
        .and_then(color_code)
        .unwrap_or(COLOR_AQUA);

    let mut markers = Vec::with_capacity(detected.len());
    let mut skipped: u32 = 0;
    let mut placed: u32 = 0;

    for (time, strength) in detected {
        let Some(key) = frame_key(time, series.frame_duration) else {
            skipped += 1;
            continue;
        };
        // Duplicates include markers that already existed and markers planned
        // earlier in this same run (two peaks can round to one frame).
        if !existing.insert(key) {
            skipped += 1;
            continue;
        }

        let label = naming.label_for(placed);
        let label_color = match color_mode {
            ColorMode::Single => single_color,
            ColorMode::Strength => strength_color(strength),
            ColorMode::Random => deterministic_color(key),
        };

        markers.push(BeatMarker {
            time,
            comment: marker_comment(&label),
            label,
            label_color,
            strength,
        });
        placed += 1;
    }

    let message = if placed == 0 && skipped > 0 {
        format!("No new markers placed - all {beats} detected beat(s) already have markers.")
    } else if placed == 0 {
        "No markers were placed.".to_string()
    } else {
        let mut text = format!("Created {placed} marker(s).");
        if skipped > 0 {
            text.push_str(&format!(" Skipped {skipped} duplicate(s)."));
        }
        if let Some(value) = bpm {
            text.push_str(&format!(" Tempo ~{value} BPM."));
        }
        text
    };

    Ok(BeatPlan {
        markers,
        beats,
        skipped,
        bpm,
        amplitude_layer: series.layer_name.clone(),
        message,
    })
}

/// Detect local amplitude peaks.
///
/// Returns `(frame-rounded time, strength 0..1)` in time order. Invalid input
/// yields an empty result rather than a panic; `plan_beats` is responsible for
/// turning that into a user-facing error.
pub fn detect_peaks(
    times: &[f64],
    values: &[f64],
    mode: &str,
    prominence: u32,
    every_nth: u32,
    frame_duration: f64,
) -> Vec<(f64, f64)> {
    if times.len() != values.len() || times.len() < 4 {
        return Vec::new();
    }
    if !frame_duration.is_finite() || frame_duration <= 0.0 {
        return Vec::new();
    }
    if times
        .iter()
        .chain(values.iter())
        .any(|value| !value.is_finite())
    {
        return Vec::new();
    }

    let strongest = normalize_mode(mode) == "strongest";
    let mut min_value = f64::INFINITY;
    let mut max_value = f64::NEG_INFINITY;
    for &value in values {
        if value < min_value {
            min_value = value;
        }
        if value > max_value {
            max_value = value;
        }
    }
    let range = max_value - min_value;
    if !range.is_finite() || range <= 0.0 {
        return Vec::new();
    }

    let clamped_prominence = prominence.clamp(1, 10) as f64;
    let mut factor = 0.30 + (clamped_prominence - 1.0) * 0.055;
    factor += if strongest { 0.10 } else { -0.05 };
    factor = factor.clamp(0.05, 0.99);
    let threshold = min_value + range * factor;
    let min_gap = if strongest { 0.30 } else { 0.15 };
    let every_nth = every_nth.clamp(1, 16) as usize;

    let mut detected: Vec<(f64, f64)> = Vec::new();
    let mut last_beat = f64::NEG_INFINITY;

    for index in 1..times.len() - 1 {
        let current = values[index];
        if current < threshold || current < values[index - 1] || current < values[index + 1] {
            continue;
        }
        let Some(time) = round_to_frame(times[index], frame_duration) else {
            continue;
        };
        if time - last_beat < min_gap {
            continue;
        }
        let strength = ((current - min_value) / range).clamp(0.0, 1.0);
        detected.push((time, strength));
        last_beat = time;
    }

    if every_nth <= 1 {
        return detected;
    }
    detected
        .into_iter()
        .enumerate()
        .filter_map(|(index, beat)| (index % every_nth == 0).then_some(beat))
        .collect()
}

/// Estimate tempo from beat times using the median inter-beat interval.
///
/// Returns `None` when fewer than two usable beats exist. The result is folded
/// into 60..180 BPM and rounded to one decimal, matching the panel readout.
pub fn estimate_bpm(times: &[f64]) -> Option<f64> {
    let mut sorted: Vec<f64> = times
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect();
    if sorted.len() < 2 {
        return None;
    }
    sorted.sort_by(f64::total_cmp);

    let mut gaps: Vec<f64> = Vec::with_capacity(sorted.len() - 1);
    for pair in sorted.windows(2) {
        let gap = pair[1] - pair[0];
        if gap.is_finite() && gap > 0.0 {
            gaps.push(gap);
        }
    }
    if gaps.is_empty() {
        return None;
    }
    gaps.sort_by(f64::total_cmp);

    let median = if gaps.len() % 2 == 0 {
        let middle = gaps.len() / 2;
        (gaps[middle - 1] + gaps[middle]) / 2.0
    } else {
        gaps[gaps.len() / 2]
    };
    if !median.is_finite() || median <= 0.0 {
        return None;
    }

    let mut bpm = 60.0 / median;
    if !bpm.is_finite() || bpm <= 0.0 {
        return None;
    }
    // Bounded folding: a zero/huge division must not hang the AE thread.
    let mut guard = 0;
    while bpm < 60.0 && guard < 16 {
        bpm *= 2.0;
        guard += 1;
    }
    guard = 0;
    while bpm > 180.0 && guard < 16 {
        bpm /= 2.0;
        guard += 1;
    }
    if !bpm.is_finite() || bpm <= 0.0 {
        return None;
    }
    Some((bpm * 10.0).round() / 10.0)
}

/// Build the marker comment. Labels never carry the ownership tag themselves.
pub fn marker_comment(label: &str) -> String {
    format!("{} {MARKER_TAG}", clean_label(label))
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum ColorMode {
    Single,
    Strength,
    Random,
}

enum Naming {
    Default,
    Custom(String),
    Sequential(String),
}

impl Naming {
    fn label_for(&self, placed: u32) -> String {
        match self {
            Naming::Default => "Beat".to_string(),
            Naming::Custom(base) => clean_label(base),
            Naming::Sequential(prefix) => {
                format!("{} {}", clean_label(prefix), placed + 1)
            }
        }
    }
}

fn normalize_mode(mode: &str) -> &'static str {
    if mode.trim().eq_ignore_ascii_case("strongest") {
        "strongest"
    } else {
        "all"
    }
}

fn normalize_naming(mode: &str, value: Option<&str>) -> Naming {
    match mode.trim().to_ascii_lowercase().as_str() {
        "custom" => Naming::Custom(
            value
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .unwrap_or("Beat")
                .to_string(),
        ),
        "sequential" => Naming::Sequential(
            value
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .unwrap_or("Scene")
                .to_string(),
        ),
        _ => Naming::Default,
    }
}

fn normalize_color_mode(mode: &str) -> ColorMode {
    match mode.trim().to_ascii_lowercase().as_str() {
        "strength" => ColorMode::Strength,
        "random" => ColorMode::Random,
        _ => ColorMode::Single,
    }
}

fn clean_label(label: &str) -> String {
    let mut rest = label;
    let mut without_tag = String::with_capacity(label.len());
    loop {
        let lower = rest.to_ascii_lowercase();
        match lower.find(MARKER_TAG) {
            Some(index) => {
                without_tag.push_str(&rest[..index]);
                rest = &rest[index + MARKER_TAG.len()..];
            }
            None => {
                without_tag.push_str(rest);
                break;
            }
        }
    }
    let cleaned = without_tag.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        "Beat".to_string()
    } else {
        cleaned
    }
}

fn round_to_frame(time: f64, frame_duration: f64) -> Option<f64> {
    if !time.is_finite() || !frame_duration.is_finite() || frame_duration <= 0.0 {
        return None;
    }
    let rounded = (time / frame_duration).round() * frame_duration;
    rounded.is_finite().then_some(rounded)
}

fn frame_key(time: f64, frame_duration: f64) -> Option<i64> {
    if !time.is_finite() || !frame_duration.is_finite() || frame_duration <= 0.0 {
        return None;
    }
    let frames = (time / frame_duration).round();
    if !frames.is_finite() || frames < i64::MIN as f64 || frames > i64::MAX as f64 {
        return None;
    }
    Some(frames as i64)
}

fn color_code(name: &str) -> Option<u32> {
    match name.trim().to_ascii_lowercase().as_str() {
        "red" => Some(1),
        "yellow" => Some(2),
        "aqua" => Some(3),
        "pink" => Some(4),
        "lavender" => Some(5),
        "peach" => Some(6),
        "seafoam" => Some(7),
        "blue" => Some(8),
        "green" => Some(9),
        "purple" => Some(10),
        "orange" => Some(11),
        "brown" => Some(12),
        "fuchsia" => Some(13),
        "cyan" => Some(14),
        "sandstone" => Some(15),
        "darkgreen" => Some(16),
        _ => None,
    }
}

fn strength_color(strength: f64) -> u32 {
    let clamped = strength.clamp(0.0, 1.0);
    let index = ((1.0 - clamped) * STRENGTH_COLORS.len() as f64).floor() as usize;
    STRENGTH_COLORS[index.min(STRENGTH_COLORS.len() - 1)]
}

/// Stable pseudo-random colour so re-running a plan is byte-for-byte identical.
fn deterministic_color(frame: i64) -> u32 {
    let mut seed = frame as u64 ^ 0x9E37_79B9_7F4A_7C15;
    seed = (seed ^ (seed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    seed = (seed ^ (seed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    seed ^= seed >> 31;
    (seed % 16 + 1) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_series() -> AmplitudeSeries {
        let mut times = Vec::new();
        let mut values = Vec::new();
        for frame in 0..=120 {
            times.push(frame as f64 / 60.0);
            values.push(if frame % 30 == 0 && frame != 0 && frame != 120 {
                1.0
            } else {
                0.0
            });
        }
        AmplitudeSeries {
            layer_name: "Audio Amplitude".to_string(),
            times,
            values,
            frame_duration: 1.0 / 60.0,
            comp_duration: 2.0,
        }
    }

    fn config(mode: &str) -> BeatConfig {
        BeatConfig {
            mode: mode.to_string(),
            prominence: 5,
            every_nth: 1,
            naming_mode: "default".to_string(),
            name_value: None,
            color_mode: "single".to_string(),
            color_value: Some("aqua".to_string()),
            existing_times: Vec::new(),
        }
    }

    #[test]
    fn detects_120_bpm_at_60fps() {
        let series = base_series();
        let plan = plan_beats(&series, &config("strongest")).unwrap();
        assert_eq!(plan.beats, 3);
        assert_eq!(plan.markers.len(), 3);
        assert_eq!(plan.bpm, Some(120.0));
        let times: Vec<f64> = plan.markers.iter().map(|marker| marker.time).collect();
        assert_eq!(times, vec![0.5, 1.0, 1.5]);
        assert!(plan.message.contains("Created 3 marker(s)"));
        assert!(plan.message.contains("120"));
    }

    #[test]
    fn strongest_and_all_use_different_thresholds() {
        let mut series = base_series();
        // Add weaker peaks between the strong ones.
        for frame in [15usize, 45, 75, 105] {
            series.values[frame] = 0.5;
        }
        let strongest = plan_beats(&series, &config("strongest")).unwrap();
        let all = plan_beats(&series, &config("all")).unwrap();
        assert_eq!(strongest.beats, 3);
        assert_eq!(all.beats, 7);
    }

    #[test]
    fn every_nth_filters_after_detection() {
        let series = base_series();
        let mut cfg = config("strongest");
        cfg.every_nth = 2;
        let plan = plan_beats(&series, &cfg).unwrap();
        assert_eq!(plan.beats, 2);
        let times: Vec<f64> = plan.markers.iter().map(|marker| marker.time).collect();
        assert_eq!(times, vec![0.5, 1.5]);
        assert_eq!(plan.bpm, Some(60.0));
    }

    #[test]
    fn duplicates_are_skipped_by_frame() {
        let series = base_series();
        let mut cfg = config("strongest");
        cfg.existing_times = vec![0.5];
        let plan = plan_beats(&series, &cfg).unwrap();
        assert_eq!(plan.markers.len(), 2);
        assert_eq!(plan.skipped, 1);
        assert!(plan.message.contains("Skipped 1 duplicate"));
    }

    #[test]
    fn duplicate_free_run_reports_tempo() {
        let series = base_series();
        let plan = plan_beats(&series, &config("all")).unwrap();
        assert_eq!(plan.skipped, 0);
        assert!(plan.message.contains("Tempo ~120 BPM"));
    }

    #[test]
    fn rejects_flat_amplitude() {
        let mut series = base_series();
        for value in &mut series.values {
            *value = 0.5;
        }
        let error = plan_beats(&series, &config("all")).err().unwrap();
        assert!(error.to_string().to_lowercase().contains("no variation"));
    }

    #[test]
    fn rejects_short_series() {
        let series = AmplitudeSeries {
            layer_name: "Audio Amplitude".to_string(),
            times: vec![0.0, 0.1, 0.2],
            values: vec![0.0, 1.0, 0.0],
            frame_duration: 1.0 / 60.0,
            comp_duration: 1.0,
        };
        let error = plan_beats(&series, &config("all")).err().unwrap();
        assert!(error.to_string().contains("At least 4"));
    }

    #[test]
    fn rejects_mismatched_series_and_bad_frame_duration() {
        let mut series = base_series();
        series.values.pop();
        assert!(plan_beats(&series, &config("all")).is_err());

        let series = base_series();
        let cfg = config("all");
        let mut broken = series;
        broken.frame_duration = 0.0;
        assert!(plan_beats(&broken, &cfg).is_err());
    }

    #[test]
    fn bpm_none_with_fewer_than_two_beats() {
        assert_eq!(estimate_bpm(&[]), None);
        assert_eq!(estimate_bpm(&[1.0]), None);
    }

    #[test]
    fn bpm_folds_into_60_180() {
        assert_eq!(estimate_bpm(&[0.0, 0.25, 0.5]), Some(120.0));
        assert_eq!(estimate_bpm(&[0.0, 2.0, 4.0]), Some(60.0));
    }

    #[test]
    fn bpm_uses_median_for_even_gap_counts() {
        assert_eq!(estimate_bpm(&[0.0, 0.4, 0.9, 1.5, 2.2]), Some(109.1));
    }

    #[test]
    fn marker_comment_always_carries_the_tag_once() {
        assert_eq!(marker_comment("Beat"), "Beat [tt]");
        assert_eq!(marker_comment("Beat [tt]"), "Beat [tt]");
        assert_eq!(marker_comment("  [TT]  "), "Beat [tt]");
        assert!(marker_comment("Custom").ends_with(" [tt]"));
    }

    #[test]
    fn labels_never_contain_the_tag() {
        let mut series = base_series();
        for frame in [15usize, 45, 75, 105] {
            series.values[frame] = 0.5;
        }
        let mut cfg = config("all");
        cfg.naming_mode = "custom".to_string();
        cfg.name_value = Some("Hit [tt]".to_string());
        let plan = plan_beats(&series, &cfg).unwrap();
        for marker in &plan.markers {
            assert!(!marker.label.contains("[tt]"));
            assert!(marker.comment.ends_with(" [tt]"));
        }
    }

    #[test]
    fn strength_mode_maps_strong_to_red_and_weak_to_cooler() {
        let mut series = base_series();
        for frame in [15usize, 45, 75, 105] {
            series.values[frame] = 0.5;
        }
        let mut cfg = config("all");
        cfg.color_mode = "strength".to_string();
        let plan = plan_beats(&series, &cfg).unwrap();
        // 0.5 strength -> index 2 (yellow); 1.0 -> index 0 (red).
        assert_eq!(plan.markers[0].label_color, COLOR_YELLOW);
        assert_eq!(plan.markers[1].label_color, COLOR_RED);
    }

    #[test]
    fn random_colours_are_deterministic_and_in_range() {
        let mut series = base_series();
        let mut cfg = config("all");
        cfg.color_mode = "random".to_string();
        let first = plan_beats(&series, &cfg).unwrap();
        let second = plan_beats(&series, &cfg).unwrap();
        for marker in first.markers.iter().chain(second.markers.iter()) {
            assert!((1..=16).contains(&marker.label_color));
        }
        let first_colors: Vec<u32> = first.markers.iter().map(|m| m.label_color).collect();
        let second_colors: Vec<u32> = second.markers.iter().map(|m| m.label_color).collect();
        assert_eq!(first_colors, second_colors);

        // Change one value so the peak set shifts; colours must still be valid.
        series.values[30] = 0.0;
        let third = plan_beats(&series, &cfg).unwrap();
        assert!(third
            .markers
            .iter()
            .all(|m| (1..=16).contains(&m.label_color)));
    }

    #[test]
    fn rounds_to_23976_frames() {
        let frame_duration = 1.0 / 23.976;
        let times: Vec<f64> = (0..=48)
            .map(|frame| frame as f64 * frame_duration)
            .collect();
        let mut values = vec![0.0; times.len()];
        values[12] = 1.0;
        let peaks = detect_peaks(&times, &values, "all", 5, 1, frame_duration);
        assert_eq!(peaks.len(), 1);
        let frame = (peaks[0].0 / frame_duration).round();
        assert!((frame - 12.0).abs() < 1e-6);
    }

    #[test]
    fn detect_peaks_is_defensive_on_bad_input() {
        assert!(detect_peaks(&[0.0, 1.0], &[0.0, 1.0], "all", 5, 1, 1.0 / 60.0).is_empty());
        assert!(detect_peaks(
            &[0.0, 0.1, 0.2, 0.3],
            &[0.0, f64::NAN, 1.0, 0.0],
            "all",
            5,
            1,
            1.0 / 60.0
        )
        .is_empty());
        assert!(detect_peaks(
            &[0.0, 0.1, 0.2, 0.3],
            &[0.0, 1.0, 0.0, 1.0],
            "all",
            5,
            1,
            0.0
        )
        .is_empty());
    }

    #[test]
    fn sequential_numbering_has_no_gaps_after_duplicates() {
        let series = base_series();
        let mut cfg = config("strongest");
        cfg.naming_mode = "sequential".to_string();
        cfg.name_value = Some("Scene".to_string());
        cfg.existing_times = vec![0.5];
        let plan = plan_beats(&series, &cfg).unwrap();
        assert_eq!(plan.markers.len(), 2);
        assert_eq!(plan.markers[0].label, "Scene 1");
        assert_eq!(plan.markers[1].label, "Scene 2");
    }
}
