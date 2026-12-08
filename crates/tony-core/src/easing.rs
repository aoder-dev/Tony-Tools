//! Idempotent cubic-bezier -> After Effects `KeyframeEase` solver.
//!
//! The panel's approximation is intentionally preserved: AE temporal eases are
//! stored as (speed, influence) pairs, so the curve is reduced to the two
//! control-point slopes and the influence percentages. Every value is computed
//! from the segment's own keyframe values, never from the ease already on the
//! key, which makes repeated runs bit-identical.

use crate::models::{EaseSegment, EaseShape, EasingPlan, SegmentEase};
use napi::Error;

/// Parse `cubic-bezier(x1, y1, x2, y2)` or a bare `x1,y1,x2,y2` list.
pub fn parse_curve(input: &str) -> napi::Result<(f64, f64, f64, f64)> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(Error::from_reason(
            "Curve is empty. Expected cubic-bezier(x1, y1, x2, y2).",
        ));
    }

    let lower = trimmed.to_ascii_lowercase();
    let body = if lower.starts_with("cubic-bezier") {
        let open = trimmed.find('(').ok_or_else(|| {
            Error::from_reason("Curve is missing '(' after cubic-bezier.".to_string())
        })?;
        let close = trimmed
            .rfind(')')
            .ok_or_else(|| Error::from_reason("Curve is missing the closing ')'.".to_string()))?;
        if close <= open || !trimmed[close + 1..].trim().is_empty() {
            return Err(Error::from_reason(format!(
                "Malformed cubic-bezier curve: \"{trimmed}\"."
            )));
        }
        &trimmed[open + 1..close]
    } else {
        trimmed
    };

    let parts: Vec<&str> = body.split(',').collect();
    if parts.len() != 4 {
        return Err(Error::from_reason(format!(
            "A cubic-bezier curve needs 4 numbers, got {}. Input: \"{trimmed}\".",
            parts.len()
        )));
    }

    let mut values = [0.0f64; 4];
    for (i, part) in parts.iter().enumerate() {
        let token = part.trim();
        let value: f64 = token.parse().map_err(|_| {
            Error::from_reason(format!(
                "Curve value {} (\"{}\") is not a number.",
                i + 1,
                token
            ))
        })?;
        if !value.is_finite() {
            return Err(Error::from_reason(format!(
                "Curve value {} must be finite.",
                i + 1
            )));
        }
        values[i] = value;
    }

    let (x1, y1, x2, y2) = (values[0], values[1], values[2], values[3]);
    if !(0.0..=1.0).contains(&x1) || !(0.0..=1.0).contains(&x2) {
        return Err(Error::from_reason(format!(
            "Bezier x control points must be within 0..1 (got {x1}, {x2})."
        )));
    }
    if !(-2.0..=2.0).contains(&y1) || !(-2.0..=2.0).contains(&y2) {
        return Err(Error::from_reason(format!(
            "Bezier y control points must be within -2..2 (got {y1}, {y2})."
        )));
    }

    Ok((x1, y1, x2, y2))
}

/// Evaluate the CSS cubic-bezier at parameter `t` (clamped to 0..1).
pub fn bezier_point(t: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> (f64, f64) {
    let t = finite_or(t, 0.0).clamp(0.0, 1.0);
    let x1 = finite_or(x1, 0.0).clamp(0.0, 1.0);
    let x2 = finite_or(x2, 1.0).clamp(0.0, 1.0);
    let y1 = finite_or(y1, 0.0);
    let y2 = finite_or(y2, 1.0);

    let u = 1.0 - t;
    let a = 3.0 * u * u * t;
    let b = 3.0 * u * t * t;
    let c = t * t * t;

    (a * x1 + b * x2 + c, a * y1 + b * y2 + c)
}

/// Reduce a curve to the panel's speed/influence approximation.
///
/// All outputs are finite for any finite input. The denominators are clamped
/// away from zero so x1 == 0 and x2 == 1 cannot produce NaN or infinity.
pub fn ease_shape(x1: f64, y1: f64, x2: f64, y2: f64) -> EaseShape {
    let x1 = finite_or(x1, 0.0).clamp(0.0, 1.0);
    let x2 = finite_or(x2, 1.0).clamp(0.0, 1.0);
    let y1 = finite_or(y1, 0.0);
    let y2 = finite_or(y2, 1.0);

    let out_influence = round_to(clamp_f64(x1.clamp(0.01, 1.0) * 100.0, 1.0, 100.0), 10.0);
    let in_influence = round_to(
        clamp_f64((1.0 - x2).clamp(0.01, 1.0) * 100.0, 1.0, 100.0),
        10.0,
    );
    let start_slope = round_to(clamp_f64(y1 / x1.max(0.01), 0.0, 3.0), 100.0);
    let end_slope = round_to(
        clamp_f64((1.0 - y2) / (1.0 - x2).max(0.01), 0.0, 3.0),
        100.0,
    );

    EaseShape {
        out_influence,
        in_influence,
        start_slope,
        end_slope,
    }
}

/// Build one ease per segment. Invalid keyframe ranges are skipped; structural
/// problems (dimension mismatch, bad frame duration) fail with a clear message.
pub fn plan_easing(
    segments: &[EaseSegment],
    curve: &str,
    frame_duration: f64,
) -> napi::Result<EasingPlan> {
    if !frame_duration.is_finite() || frame_duration <= 0.0 {
        return Err(Error::from_reason(format!(
            "Frame duration must be greater than 0 (got {frame_duration})."
        )));
    }

    let (x1, y1, x2, y2) = parse_curve(curve)?;
    let shape = ease_shape(x1, y1, x2, y2);

    let mut eases = Vec::with_capacity(segments.len());
    let mut affected: usize = 0;

    for (index, segment) in segments.iter().enumerate() {
        if !segment.start_time.is_finite()
            || !segment.end_time.is_finite()
            || segment.start_value.iter().any(|v| !v.is_finite())
            || segment.end_value.iter().any(|v| !v.is_finite())
        {
            return Err(Error::from_reason(format!(
                "Easing segment {} contains a non-finite time or value.",
                index + 1
            )));
        }

        if segment.start_value.is_empty() || segment.end_value.is_empty() {
            return Err(Error::from_reason(format!(
                "Easing segment {} has an empty value array.",
                index + 1
            )));
        }
        if segment.start_value.len() != segment.end_value.len() {
            return Err(Error::from_reason(format!(
                "Easing segment {} has {} start dimensions but {} end dimensions.",
                index + 1,
                segment.start_value.len(),
                segment.end_value.len()
            )));
        }

        // A key pair with no positive duration is not a segment; skip it rather
        // than producing an infinite speed.
        if segment.end_time <= segment.start_time {
            continue;
        }

        let duration = (segment.end_time - segment.start_time).max(frame_duration);
        if !duration.is_finite() || duration <= 0.0 {
            return Err(Error::from_reason(format!(
                "Easing segment {} has an invalid duration.",
                index + 1
            )));
        }

        let mut out_speeds = Vec::with_capacity(segment.start_value.len());
        let mut in_speeds = Vec::with_capacity(segment.start_value.len());
        for (start, end) in segment.start_value.iter().zip(segment.end_value.iter()) {
            let base_speed = (end - start) / duration;
            let out_speed = base_speed * shape.start_slope;
            let in_speed = base_speed * shape.end_slope;
            if !out_speed.is_finite() || !in_speed.is_finite() {
                return Err(Error::from_reason(format!(
                    "Easing segment {} produces a non-finite speed.",
                    index + 1
                )));
            }
            out_speeds.push(out_speed);
            in_speeds.push(in_speed);
        }

        eases.push(SegmentEase {
            out_speeds,
            in_speeds,
        });
        affected += 1;
    }

    Ok(EasingPlan {
        eases,
        shape,
        affected: affected.min(u32::MAX as usize) as u32,
    })
}

fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

fn clamp_f64(value: f64, min: f64, max: f64) -> f64 {
    let value = finite_or(value, min);
    value.max(min).min(max)
}

fn round_to(value: f64, factor: f64) -> f64 {
    let rounded = (finite_or(value, 0.0) * factor).round() / factor;
    if rounded == 0.0 {
        0.0 // normalise -0.0
    } else {
        rounded
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn must<T>(result: napi::Result<T>) -> T {
        match result {
            Ok(value) => value,
            Err(error) => panic!("unexpected error: {error}"),
        }
    }

    fn segment(start: f64, end: f64, from: &[f64], to: &[f64]) -> EaseSegment {
        EaseSegment {
            start_time: start,
            end_time: end,
            start_value: from.to_vec(),
            end_value: to.to_vec(),
        }
    }

    #[test]
    fn parses_function_and_bare_forms() {
        for input in [
            "cubic-bezier(0.25, 0.1, 0.25, 1)",
            "CUBIC-BEZIER( 0.25 , 0.1 , 0.25 , 1 )",
            "0.25,0.1,0.25,1",
            "  cubic-bezier(0.25,0.1,0.25,1)  ",
        ] {
            let (x1, y1, x2, y2) = must(parse_curve(input));
            assert_eq!((x1, y1, x2, y2), (0.25, 0.1, 0.25, 1.0));
        }
    }

    #[test]
    fn parses_panel_presets() {
        let linear = must(parse_curve("cubic-bezier(0.25, 0.25, 0.75, 0.75)"));
        let shape = ease_shape(linear.0, linear.1, linear.2, linear.3);
        assert_eq!(shape.out_influence, 25.0);
        assert_eq!(shape.in_influence, 25.0);
        assert_eq!(shape.start_slope, 1.0);
        assert_eq!(shape.end_slope, 1.0);

        let back = must(parse_curve("cubic-bezier(0.26, 0.95, 0.4, 1.28)"));
        assert_eq!(ease_shape(back.0, back.1, back.2, back.3).end_slope, 0.0);

        let overshoot = must(parse_curve("cubic-bezier(0.34, 1.56, 0.64, 1)"));
        assert_eq!(
            ease_shape(overshoot.0, overshoot.1, overshoot.2, overshoot.3).start_slope,
            3.0
        );
    }

    #[test]
    fn rejects_malformed_curves() {
        for input in [
            "",
            "cubic-bezier(1,2,3)",
            "cubic-bezier(0.2, 0.3, 0.4, 0.5",
            "cubic-bezier(0.2, 0.3, 0.4, 0.5) junk",
            "cubic-bezier(-0.1, 0, 0.5, 1)",
            "cubic-bezier(0.1, 0, 1.5, 1)",
            "cubic-bezier(0.1, NaN, 0.5, 1)",
            "cubic-bezier(0.1, 0, 0.5, -3)",
        ] {
            assert!(parse_curve(input).is_err(), "accepted {input:?}");
        }
    }

    #[test]
    fn influences_stay_finite_at_degenerate_x() {
        let shape = ease_shape(0.0, 0.4, 1.0, 0.9);
        assert!(shape.out_influence.is_finite());
        assert!(shape.in_influence.is_finite());
        assert!(shape.start_slope.is_finite());
        assert!(shape.end_slope.is_finite());
        assert_eq!(shape.out_influence, 1.0);
        assert_eq!(shape.in_influence, 1.0);
    }

    #[test]
    fn bezier_endpoints_and_symmetric_midpoint() {
        let (x, y) = bezier_point(0.0, 0.25, 0.1, 0.25, 1.0);
        assert_eq!((x, y), (0.0, 0.0));
        let (x, y) = bezier_point(1.0, 0.25, 0.1, 0.25, 1.0);
        assert!((x - 1.0).abs() < 1e-12 && (y - 1.0).abs() < 1e-12);

        let (x, y) = bezier_point(0.5, 0.25, 0.25, 0.75, 0.75);
        assert!((x - 0.5).abs() < 1e-12);
        assert!((y - 0.5).abs() < 1e-12);
    }

    #[test]
    fn plan_is_idempotent_for_1d_and_3d() {
        let segments = vec![
            segment(0.0, 1.0, &[0.0], &[100.0]),
            segment(1.0, 2.5, &[0.0, 50.0, -20.0], &[10.0, -50.0, 20.0]),
        ];
        let curve = "cubic-bezier(0.42, 0, 0.58, 1)";
        let first = must(plan_easing(&segments, curve, 1.0 / 24.0));
        let second = must(plan_easing(&segments, curve, 1.0 / 24.0));

        assert_eq!(first.affected, 2);
        assert_eq!(first.shape.out_influence, second.shape.out_influence);
        assert_eq!(first.shape.in_influence, second.shape.in_influence);
        assert_eq!(first.shape.start_slope, second.shape.start_slope);
        assert_eq!(first.shape.end_slope, second.shape.end_slope);

        assert_eq!(first.eases.len(), second.eases.len());
        for (a, b) in first.eases.iter().zip(second.eases.iter()) {
            assert_eq!(a.out_speeds, b.out_speeds);
            assert_eq!(a.in_speeds, b.in_speeds);
        }
        // 100 units over 1s, ease-in-out slopes are symmetric.
        assert!((first.eases[0].out_speeds[0] - 0.0).abs() < 1e-9);
        assert!((first.eases[0].in_speeds[0] - 0.0).abs() < 1e-9);
        assert_eq!(first.eases[1].out_speeds.len(), 3);
    }

    #[test]
    fn zero_length_segment_is_skipped_and_tiny_segment_uses_one_frame() {
        let skipped = must(plan_easing(
            &[segment(2.0, 2.0, &[0.0], &[1.0])],
            "0.25,0.1,0.25,1",
            1.0 / 25.0,
        ));
        assert_eq!(skipped.affected, 0);
        assert!(skipped.eases.is_empty());

        let tiny = must(plan_easing(
            &[segment(0.0, 0.0001, &[0.0], &[50.0])],
            "0.25,0.1,0.25,1",
            1.0 / 25.0,
        ));
        assert_eq!(tiny.affected, 1);
        // duration is clamped to one frame (0.04), slope 0.3 -> 50/0.04*0.3
        assert!((tiny.eases[0].out_speeds[0] - 500.0).abs() < 1e-6);
    }

    #[test]
    fn rejects_dimension_mismatch_and_bad_frame_duration() {
        let mismatch = vec![segment(0.0, 1.0, &[1.0, 2.0], &[3.0])];
        assert!(plan_easing(&mismatch, "0,0,1,1", 1.0 / 24.0).is_err());

        let empty = vec![segment(0.0, 1.0, &[], &[])];
        assert!(plan_easing(&empty, "0,0,1,1", 1.0 / 24.0).is_err());

        assert!(plan_easing(&[], "0,0,1,1", 0.0).is_err());
        assert!(plan_easing(&[], "0,0,1,1", f64::NAN).is_err());
    }

    #[test]
    fn rejects_non_finite_segment_values() {
        let bad = vec![segment(0.0, 1.0, &[f64::INFINITY], &[1.0])];
        assert!(plan_easing(&bad, "0,0,1,1", 1.0 / 24.0).is_err());
    }
}
