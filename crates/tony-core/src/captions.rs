//! Caption parsing, word wrapping, silence detection and timeline planning.
//!
//! Everything here is pure: no AE objects, no filesystem, no globals. The
//! ExtendScript side receives only `(start, end, wrapped text)` triples.

use crate::models::{
    AmplitudeSeries, CaptionLine, CaptionPlan, CaptionStyle, PlannedCaption, SilenceBlock,
};

const EPS: f64 = 1e-9;
const DEFAULT_CAPTION_DURATION: f64 = 3.0;

/// Parse the timestamp on the left of a caption `|`.
///
/// Accepted: `SS`, `SS.mmm`, `M:SS`, `M:SS.mmm`, `H:MM:SS`, `H:MM:SS.mmm`.
/// Plain decimals are seconds. Signs, exponents and extra colons are rejected.
pub fn parse_timestamp(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let parts: Vec<&str> = s.split(':').collect();
    match parts.len() {
        1 => parse_seconds(parts[0], 6),
        2 => {
            let minutes = parse_integer(parts[0], 6)?;
            let seconds = parse_seconds(parts[1], 2)?;
            Some(minutes as f64 * 60.0 + seconds)
        }
        3 => {
            let hours = parse_integer(parts[0], 6)?;
            let minutes = parse_integer(parts[1], 2)?;
            let seconds = parse_seconds(parts[2], 2)?;
            Some(hours as f64 * 3600.0 + minutes as f64 * 60.0 + seconds)
        }
        _ => None,
    }
}

fn parse_integer(field: &str, max_digits: usize) -> Option<u64> {
    if field.is_empty() || field.len() > max_digits || !field.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    field.parse::<u64>().ok()
}

fn parse_seconds(field: &str, max_integer_digits: usize) -> Option<f64> {
    if field.is_empty() {
        return None;
    }
    let (integer, fraction) = match field.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (field, None),
    };
    if integer.is_empty()
        || integer.len() > max_integer_digits
        || !integer.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    if let Some(f) = fraction {
        if f.is_empty() || f.len() > 6 || !f.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    let value = field.parse::<f64>().ok()?;
    if value.is_finite() && value >= 0.0 {
        Some(value)
    } else {
        None
    }
}

/// Parse a pasted caption block. Empty lines are ignored.
///
/// A line with an invalid left label keeps the text after the first `|` and is
/// treated as untimed; a line without `|` is entirely untimed text.
pub fn parse_caption_text(text: &str) -> Vec<CaptionLine> {
    let mut out = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(pipe) = line.find('|') {
            let left = line[..pipe].trim();
            let right = line[pipe + 1..].trim();
            if right.is_empty() {
                continue;
            }
            out.push(CaptionLine {
                start: parse_timestamp(left),
                text: right.to_string(),
            });
        } else {
            out.push(CaptionLine {
                start: None,
                text: line.to_string(),
            });
        }
    }
    out
}

/// Greedy word wrapping with the shipping 1.1.0 compaction rule.
///
/// Returns `(wrapped, compacted)`. Words are never split, and all counting is
/// by Unicode scalar value so a multi-byte character is never cut in half.
pub fn wrap_text(text: &str, max_chars: u32, max_lines: u32) -> (String, bool) {
    let clean = collapse_whitespace(text);
    if clean.is_empty() || max_chars < 8 || max_lines < 1 {
        return (clean, false);
    }
    let limit = max_chars as usize;
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_len = 0usize;

    for word in clean.split(' ') {
        if word.is_empty() {
            continue;
        }
        let word_len = word.chars().count();
        if current.is_empty() {
            current.push_str(word);
            current_len = word_len;
        } else if current_len + 1 + word_len <= limit {
            current.push(' ');
            current.push_str(word);
            current_len += 1 + word_len;
        } else {
            lines.push(current);
            current = word.to_string();
            current_len = word_len;
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }

    let mut compacted = false;
    let allowed = max_lines as usize;
    if lines.len() > allowed {
        compacted = true;
        let mut compact: Vec<String> = lines[..allowed - 1].to_vec();
        compact.push(lines[allowed - 1..].join(" "));
        lines = compact;
    }
    (lines.join("\n"), compacted)
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn sane_floor(value: f64, floor: f64, fallback: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value.max(floor)
    } else {
        fallback
    }
}

/// Detect speech blocks from an amplitude series by walking above-threshold
/// runs and closing them at silences of at least `min_gap` seconds.
pub fn detect_silence_blocks(
    series: &AmplitudeSeries,
    min_gap: f64,
    min_block: f64,
    max_duration: f64,
) -> napi::Result<Vec<SilenceBlock>> {
    let min_gap = sane_floor(min_gap, 0.05, 0.3);
    let min_block = sane_floor(min_block, 0.1, 0.8);
    let max_duration = sane_floor(max_duration, 0.5, 3.0);

    if !series.comp_duration.is_finite() || series.comp_duration <= 0.0 {
        return Err(napi::Error::from_reason(
            "The composition duration must be a finite value greater than zero.",
        ));
    }
    if series.times.len() != series.values.len() {
        return Err(napi::Error::from_reason(format!(
            "Amplitude times ({}) and values ({}) must have the same length.",
            series.times.len(),
            series.values.len()
        )));
    }
    if series.times.len() < 4 {
        return Err(napi::Error::from_reason(format!(
            "Amplitude data needs at least 4 keyframes to find speech blocks (found {}).",
            series.times.len()
        )));
    }
    if series
        .times
        .iter()
        .chain(series.values.iter())
        .any(|v| !v.is_finite())
    {
        return Err(napi::Error::from_reason(
            "Amplitude data contains NaN or infinite values.",
        ));
    }

    let mut samples: Vec<(f64, f64)> = series
        .times
        .iter()
        .copied()
        .zip(series.values.iter().copied())
        .collect();
    samples.sort_by(|a, b| a.0.total_cmp(&b.0));

    let min_value = samples.iter().map(|s| s.1).fold(f64::INFINITY, f64::min);
    let max_value = samples
        .iter()
        .map(|s| s.1)
        .fold(f64::NEG_INFINITY, f64::max);
    let range = max_value - min_value;
    if !range.is_finite() || range <= 0.0 {
        return Err(napi::Error::from_reason(
            "Amplitude data has no variation, so speech blocks cannot be separated.",
        ));
    }

    let step = samples
        .windows(2)
        .map(|pair| pair[1].0 - pair[0].0)
        .find(|gap| *gap > EPS)
        .or_else(|| {
            if series.frame_duration.is_finite() && series.frame_duration > 0.0 {
                Some(series.frame_duration)
            } else {
                None
            }
        })
        .ok_or_else(|| {
            napi::Error::from_reason(
                "No positive sample interval or frame duration is available for the amplitude data.",
            )
        })?;

    let threshold = min_value + range * 0.10;
    let mut raw: Vec<(f64, f64)> = Vec::new();
    let mut run_start: Option<f64> = None;
    let mut last_above = 0.0f64;
    let mut index = 0usize;
    while index < samples.len() {
        if samples[index].1 >= threshold {
            if run_start.is_none() {
                run_start = Some(samples[index].0);
            }
            last_above = samples[index].0;
            index += 1;
            continue;
        }
        let mut next = index;
        while next < samples.len() && samples[next].1 < threshold {
            next += 1;
        }
        let silence_start = samples[index].0;
        let silence_end = if next < samples.len() {
            samples[next].0
        } else {
            samples[samples.len() - 1].0 + step
        };
        if let Some(start) = run_start {
            if silence_end - silence_start >= min_gap {
                raw.push((start, last_above + step));
                run_start = None;
            }
        }
        index = next;
    }
    if let Some(start) = run_start {
        raw.push((start, last_above + step));
    }

    let mut blocks: Vec<SilenceBlock> = Vec::new();
    for (i, (raw_start, raw_end)) in raw.iter().enumerate() {
        let start = raw_start.max(0.0);
        let mut end = raw_end.min(series.comp_duration);
        if end - start < min_block {
            continue;
        }
        if end - start > max_duration {
            end = start + max_duration;
        }
        if i + 1 < raw.len() {
            let next_start = raw[i + 1].0;
            end = end.min(next_start.max(start + step));
        }
        if end > start + EPS {
            blocks.push(SilenceBlock {
                start: round_milliseconds(start),
                end,
            });
        }
    }
    Ok(blocks)
}

fn round_milliseconds(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// Assign final times and wrapped text to parsed caption lines.
#[allow(clippy::too_many_arguments)] // napi signature mirrors the panel's request.
pub fn plan_captions(
    lines: &[CaptionLine],
    style: &CaptionStyle,
    caption_duration: f64,
    min_gap: f64,
    min_block: f64,
    series: Option<&AmplitudeSeries>,
    comp_duration: f64,
    frame_duration: f64,
) -> napi::Result<CaptionPlan> {
    if !comp_duration.is_finite() || comp_duration <= 0.0 {
        return Err(napi::Error::from_reason(
            "The composition duration must be a finite value greater than zero.",
        ));
    }
    if !frame_duration.is_finite() || frame_duration <= 0.0 {
        return Err(napi::Error::from_reason(
            "The frame duration must be a finite value greater than zero.",
        ));
    }
    if lines.is_empty() {
        return Err(napi::Error::from_reason("No caption lines were provided."));
    }

    let duration = if caption_duration.is_finite() {
        caption_duration.max(0.5)
    } else {
        DEFAULT_CAPTION_DURATION
    };

    let starts: Vec<Option<f64>> = lines
        .iter()
        .map(|line| {
            line.start
                .filter(|value| value.is_finite())
                .map(|value| value.clamp(0.0, comp_duration))
        })
        .collect();

    let mut timed: Vec<(f64, usize)> = starts
        .iter()
        .enumerate()
        .filter_map(|(index, start)| start.map(|value| (value, index)))
        .collect();
    timed.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut placed: Vec<Option<(f64, f64)>> = vec![None; lines.len()];
    let mut occupied: Vec<(f64, f64)> = Vec::new();

    for position in 0..timed.len() {
        let (start, index) = timed[position];
        let limit = timed
            .get(position + 1)
            .map(|item| item.0)
            .unwrap_or(comp_duration);
        let end = (start + duration).min(comp_duration).min(limit);
        if end > start + EPS {
            placed[index] = Some((start, end));
            occupied.push((start, end));
        }
    }

    let untimed = starts.iter().filter(|start| start.is_none()).count() as u32;
    let mut series_blocks: Vec<SilenceBlock> = Vec::new();
    // Explicitly timed captions must not fail just because the comp has no
    // amplitude layer; silence blocks are only needed for untimed lines.
    if untimed > 0 {
        if let Some(amplitude) = series {
            series_blocks = detect_silence_blocks(amplitude, min_gap, min_block, duration)?;
        }
    }
    let mut used_blocks = vec![false; series_blocks.len()];

    if series.is_some() {
        for index in 0..lines.len() {
            if starts[index].is_some() {
                continue;
            }
            for block_index in 0..series_blocks.len() {
                if used_blocks[block_index] {
                    continue;
                }
                let start = series_blocks[block_index].start.max(0.0);
                let end = series_blocks[block_index].end.min(comp_duration);
                if end <= start + EPS {
                    continue;
                }
                if overlaps_any(&occupied, start, end) {
                    continue;
                }
                placed[index] = Some((start, end));
                occupied.push((start, end));
                used_blocks[block_index] = true;
                break;
            }
        }
    } else {
        let mut cursor = 0.0f64;
        for index in 0..lines.len() {
            match starts[index] {
                Some(_) => {
                    if let Some((_, end)) = placed[index] {
                        cursor = cursor.max(end);
                    }
                }
                None => {
                    let mut start = cursor.max(0.0);
                    let mut guard = 0usize;
                    let mut slot: Option<(f64, f64)> = None;
                    while start < comp_duration - EPS {
                        let end = (start + duration).min(comp_duration);
                        if let Some(hit) = occupied.iter().find(|(other_start, other_end)| {
                            start < *other_end - EPS && end > *other_start + EPS
                        }) {
                            start = hit.1;
                            guard += 1;
                            if guard > occupied.len() + 2 {
                                break;
                            }
                            continue;
                        }
                        slot = Some((start, end));
                        break;
                    }
                    if let Some((start, end)) = slot {
                        placed[index] = Some((start, end));
                        occupied.push((start, end));
                        cursor = end;
                    }
                }
            }
        }
    }

    let mut captions: Vec<PlannedCaption> = Vec::new();
    let mut compacted_count = 0u32;
    for (index, line) in lines.iter().enumerate() {
        let (start, end) = match placed[index] {
            Some(slot) => slot,
            None => continue,
        };
        let source = collapse_whitespace(&line.text);
        if source.is_empty() {
            continue;
        }
        let (text, compacted) = wrap_text(&line.text, style.max_chars, style.max_lines);
        if text.is_empty() {
            continue;
        }
        if compacted {
            compacted_count += 1;
        }
        captions.push(PlannedCaption {
            start,
            end,
            text,
            source,
            compacted,
        });
    }

    if captions.is_empty() {
        return Err(napi::Error::from_reason(
            "No caption text could be placed within the composition duration.",
        ));
    }

    let used = captions.len() as u32;
    let dropped = lines.len() as u32 - used;
    let mut detail = String::new();
    if let Some(amplitude) = series {
        detail = format!(
            "Used \"{}\" ({} amplitude keys).",
            amplitude.layer_name,
            amplitude.times.len()
        );
    }
    if dropped > 0 {
        if !detail.is_empty() {
            detail.push(' ');
        }
        if series.is_some() {
            detail.push_str(&format!(
                "{dropped} caption(s) had no speech block or free time slot."
            ));
        } else {
            detail.push_str(&format!("{dropped} caption(s) had no free time window."));
        }
    }

    Ok(CaptionPlan {
        captions,
        compacted: compacted_count,
        blocks: series_blocks.len() as u32,
        used,
        untimed,
        detail,
    })
}

fn overlaps_any(occupied: &[(f64, f64)], start: f64, end: f64) -> bool {
    occupied
        .iter()
        .any(|(other_start, other_end)| start < *other_end - EPS && end > *other_start + EPS)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok<T>(result: napi::Result<T>) -> T {
        match result {
            Ok(value) => value,
            Err(error) => panic!("expected Ok, got: {error}"),
        }
    }

    fn some<T>(value: Option<T>) -> T {
        match value {
            Some(value) => value,
            None => panic!("expected Some"),
        }
    }

    fn close(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() < 1e-6,
            "expected {expected}, got {actual}"
        );
    }

    fn style(max_chars: u32, max_lines: u32) -> CaptionStyle {
        CaptionStyle {
            max_chars,
            max_lines,
        }
    }

    fn line(start: Option<f64>, text: &str) -> CaptionLine {
        CaptionLine {
            start,
            text: text.to_string(),
        }
    }

    #[test]
    fn timestamps_accept_every_documented_form() {
        close(some(parse_timestamp("12")), 12.0);
        close(some(parse_timestamp("12.5")), 12.5);
        close(some(parse_timestamp("12.250")), 12.25);
        close(some(parse_timestamp("1:02")), 62.0);
        close(some(parse_timestamp("1:02.5")), 62.5);
        close(some(parse_timestamp("01:02:03.250")), 3723.25);
        close(some(parse_timestamp("  7  ")), 7.0);
    }

    #[test]
    fn timestamps_reject_invalid_forms() {
        for raw in [
            "",
            "   ",
            "abc",
            "-1",
            "1e3",
            "1:",
            ":2",
            "1:2:3:4",
            "1.2.3",
            "1:02:",
            "1::02",
            ".5",
            "1.",
            "1:2:3.4.5",
        ] {
            assert!(
                parse_timestamp(raw).is_none(),
                "expected {raw:?} to be rejected"
            );
        }
    }

    #[test]
    fn caption_text_splits_pipes_and_keeps_untimed_lines() {
        let text = "0.5 | Hello\nnot a time | World\nNo pipe here\n| lonely\n2 | \n1:02.5 | Minute";
        let lines = parse_caption_text(text);
        assert_eq!(lines.len(), 5);
        close(some(lines[0].start), 0.5);
        assert_eq!(lines[0].text, "Hello");
        assert!(lines[1].start.is_none());
        assert_eq!(lines[1].text, "World");
        assert!(lines[2].start.is_none());
        assert_eq!(lines[2].text, "No pipe here");
        assert!(lines[3].start.is_none());
        assert_eq!(lines[3].text, "lonely");
        close(some(lines[4].start), 62.5);
        assert_eq!(lines[4].text, "Minute");
    }

    #[test]
    fn caption_text_preserves_internal_spacing() {
        let lines = parse_caption_text("1 | a  b");
        assert_eq!(lines[0].text, "a  b");
    }

    #[test]
    fn wrap_is_greedy_and_compacts_the_tail() {
        let (text, compacted) = wrap_text("one two three four", 9, 2);
        assert_eq!(text, "one two\nthree four");
        assert!(compacted);
    }

    #[test]
    fn wrap_never_splits_a_long_word() {
        let (text, compacted) = wrap_text("supercalifragilistic", 8, 1);
        assert_eq!(text, "supercalifragilistic");
        assert!(!compacted);
    }

    #[test]
    fn wrap_respects_limits_and_collapses_whitespace() {
        let (text, compacted) = wrap_text("  a\n\tb  ", 20, 2);
        assert_eq!(text, "a b");
        assert!(!compacted);

        let (short, _) = wrap_text("one two three", 7, 1);
        assert_eq!(short, "one two three");
    }

    #[test]
    fn wrap_counts_unicode_characters_not_bytes() {
        let (text, compacted) = wrap_text("😀😀😀😀 😀😀😀😀", 8, 2);
        assert_eq!(text, "😀😀😀😀\n😀😀😀😀");
        assert!(!compacted);
    }

    fn series(times: Vec<f64>, values: Vec<f64>, step: f64) -> AmplitudeSeries {
        AmplitudeSeries {
            layer_name: "Audio Amplitude".to_string(),
            times,
            values,
            frame_duration: step,
            comp_duration: 4.0,
        }
    }

    #[test]
    fn silence_blocks_close_on_a_long_enough_gap() {
        let amplitude = series(
            vec![0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0],
            vec![1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0],
            0.5,
        );
        let blocks = ok(detect_silence_blocks(&amplitude, 0.4, 0.2, 3.0));
        assert_eq!(blocks.len(), 2);
        close(blocks[0].start, 0.0);
        close(blocks[0].end, 1.5);
        close(blocks[1].start, 2.5);
        close(blocks[1].end, 3.5);
    }

    #[test]
    fn silence_blocks_reject_flat_and_short_data() {
        let flat = series(vec![0.0, 0.5, 1.0, 1.5], vec![1.0; 4], 0.5);
        assert!(detect_silence_blocks(&flat, 0.3, 0.2, 3.0).is_err());

        let short = series(vec![0.0, 0.5, 1.0], vec![0.0, 1.0, 0.0], 0.5);
        assert!(detect_silence_blocks(&short, 0.3, 0.2, 3.0).is_err());
    }

    #[test]
    fn plan_fills_gaps_after_timed_captions() {
        let lines = vec![line(Some(3.0), "A"), line(None, "B"), line(None, "C")];
        let plan = ok(plan_captions(
            &lines,
            &style(20, 2),
            2.0,
            0.3,
            0.8,
            None,
            20.0,
            0.5,
        ));
        assert_eq!(plan.captions.len(), 3);
        close(plan.captions[0].start, 3.0);
        close(plan.captions[0].end, 5.0);
        close(plan.captions[1].start, 5.0);
        close(plan.captions[2].start, 7.0);
    }

    #[test]
    fn plan_trims_timed_captions_at_the_next_start() {
        let lines = vec![line(Some(1.0), "A"), line(Some(2.5), "B")];
        let plan = ok(plan_captions(
            &lines,
            &style(20, 2),
            3.0,
            0.3,
            0.8,
            None,
            20.0,
            0.5,
        ));
        close(plan.captions[0].start, 1.0);
        close(plan.captions[0].end, 2.5);
    }

    #[test]
    fn plan_drops_captions_that_cannot_fit() {
        let lines = vec![line(None, "A"), line(None, "B"), line(None, "C")];
        let plan = ok(plan_captions(
            &lines,
            &style(20, 2),
            3.0,
            0.3,
            0.8,
            None,
            5.0,
            0.5,
        ));
        assert_eq!(plan.captions.len(), 2);
        assert!(plan.detail.contains("1 caption"));
    }

    #[test]
    fn plan_uses_silence_blocks_for_untimed_lines() {
        let amplitude = series(
            vec![0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0],
            vec![1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0],
            0.5,
        );
        let lines = vec![line(Some(0.0), "A"), line(None, "B")];
        let plan = ok(plan_captions(
            &lines,
            &style(20, 2),
            2.0,
            0.4,
            0.2,
            Some(&amplitude),
            4.0,
            0.5,
        ));
        assert_eq!(plan.blocks, 2);
        assert_eq!(plan.captions.len(), 2);
        close(plan.captions[0].start, 0.0);
        close(plan.captions[0].end, 2.0);
        close(plan.captions[1].start, 2.5);
        close(plan.captions[1].end, 3.5);
        assert!(plan.detail.contains("amplitude keys"));
    }

    #[test]
    fn plan_reports_compaction() {
        let lines = vec![line(Some(0.0), "one two three four")];
        let plan = ok(plan_captions(
            &lines,
            &style(9, 2),
            2.0,
            0.3,
            0.8,
            None,
            20.0,
            0.5,
        ));
        assert_eq!(plan.compacted, 1);
        assert!(plan.captions[0].compacted);
    }

    #[test]
    fn plan_validates_duration_and_lines() {
        let lines = vec![line(None, "A")];
        assert!(plan_captions(&lines, &style(20, 2), 2.0, 0.3, 0.8, None, 0.0, 0.5).is_err());
        assert!(plan_captions(&lines, &style(20, 2), 2.0, 0.3, 0.8, None, 10.0, 0.0).is_err());
        assert!(plan_captions(&[], &style(20, 2), 2.0, 0.3, 0.8, None, 10.0, 0.5).is_err());
    }
}
