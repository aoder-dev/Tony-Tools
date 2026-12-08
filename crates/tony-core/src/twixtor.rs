//! Time-remap and split math.
//!
//! Kept independent from After Effects: callers pass keyframe times and layer
//! ranges, and receive exact values to apply. This is what makes the same two
//! keys idempotent across runs and trivially testable without a host.

use crate::models::{
    SplitLayer, SplitLayerPlan, SplitPlan, TwixtorPlan, TwixtorShot, TwixtorShotPlan,
};
use napi::Error;

const MIN_SPLIT_INTERVAL: f64 = 1e-6;
const MAX_SPLIT_POINTS: usize = 10_000;

/// Compute the two-key linear remap for every valid selected shot.
pub fn plan_twixtor(shots: &[TwixtorShot], speed_percent: f64) -> napi::Result<TwixtorPlan> {
    if shots.is_empty() {
        return Err(Error::from_reason(
            "No layers to process. Select normal source clips first.",
        ));
    }

    let raw_speed = if speed_percent.is_finite() {
        speed_percent
    } else {
        100.0
    };
    let speed = raw_speed.clamp(1.0, 400.0) / 100.0;

    let mut planned = Vec::with_capacity(shots.len());
    let mut skipped = Vec::new();

    for shot in shots {
        let valid_index = shot.index > 0;
        let valid_time = shot.in_point.is_finite()
            && shot.out_point.is_finite()
            && shot.frame_duration.is_finite()
            && shot.frame_duration > 0.0
            && shot.out_point > shot.in_point;

        if !valid_index || !valid_time {
            skipped.push(shot.name.clone());
            continue;
        }

        let duration = shot.out_point - shot.in_point;
        let remap_out = duration * speed;
        if !remap_out.is_finite() {
            skipped.push(shot.name.clone());
            continue;
        }

        planned.push(TwixtorShotPlan {
            index: shot.index,
            name: shot.name.clone(),
            in_time: shot.in_point,
            out_time: shot.out_point,
            remap_in: 0.0,
            remap_out,
        });
    }

    Ok(TwixtorPlan {
        shots: planned,
        skipped,
        speed,
    })
}

/// Split points inside one layer, from `[tt]` markers and/or a fixed interval.
pub fn plan_split_times(
    in_point: f64,
    out_point: f64,
    markers: &[f64],
    interval: f64,
    frame_duration: f64,
) -> napi::Result<Vec<f64>> {
    if !frame_duration.is_finite() || frame_duration <= 0.0 {
        return Err(Error::from_reason(format!(
            "Frame duration must be greater than 0 (got {frame_duration})."
        )));
    }
    if !in_point.is_finite() || !out_point.is_finite() || out_point <= in_point {
        return Err(Error::from_reason(
            "Layer range is invalid: the out point must be after the in point.",
        ));
    }

    let edge = frame_duration * 0.5;
    let low = in_point + edge;
    let high = out_point - edge;
    if high <= low {
        return Ok(Vec::new());
    }

    let mut times = Vec::new();

    for marker in markers {
        if marker.is_finite() && *marker > low && *marker < high {
            times.push(*marker);
        }
    }

    if interval.is_finite() && interval > 0.0 {
        if interval < MIN_SPLIT_INTERVAL {
            return Err(Error::from_reason(
                "Split interval is too small to compute safe split points.",
            ));
        }
        let mut t = in_point + interval;
        while t < high && times.len() < MAX_SPLIT_POINTS {
            if t > low {
                times.push(t);
            }
            t += interval;
        }
    }

    times.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));

    // AE splitSource() must not receive two identical times; keep the first.
    let mut deduped: Vec<f64> = Vec::with_capacity(times.len());
    for t in times {
        let duplicate = deduped
            .last()
            .map(|last| (t - last).abs() <= MIN_SPLIT_INTERVAL)
            .unwrap_or(false);
        if !duplicate {
            deduped.push(t);
        }
    }

    Ok(deduped)
}

/// Build the split plan for every selected layer.
pub fn plan_splits(
    layers: &[SplitLayer],
    markers: &[f64],
    interval: f64,
    frame_duration: f64,
    use_markers: bool,
) -> napi::Result<SplitPlan> {
    if layers.is_empty() {
        return Err(Error::from_reason(
            "No layers to split. Select at least one layer.",
        ));
    }
    if !frame_duration.is_finite() || frame_duration <= 0.0 {
        return Err(Error::from_reason(format!(
            "Frame duration must be greater than 0 (got {frame_duration})."
        )));
    }

    let mut planned = Vec::with_capacity(layers.len());
    let mut total: usize = 0;

    for layer in layers {
        let mut skipped = false;
        let times = if !layer.in_point.is_finite()
            || !layer.out_point.is_finite()
            || layer.out_point <= layer.in_point
        {
            skipped = true;
            Vec::new()
        } else {
            let (marker_slice, interval_value) = if use_markers {
                (markers, 0.0)
            } else {
                (&[][..], interval)
            };
            match plan_split_times(
                layer.in_point,
                layer.out_point,
                marker_slice,
                interval_value,
                frame_duration,
            ) {
                Ok(times) => times,
                Err(_) => {
                    skipped = true;
                    Vec::new()
                }
            }
        };

        total = total.saturating_add(times.len());
        planned.push(SplitLayerPlan {
            id: layer.id,
            name: layer.name.clone(),
            times,
            skipped,
        });
    }

    Ok(SplitPlan {
        layers: planned,
        total: total.min(u32::MAX as usize) as u32,
    })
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

    fn shot(index: i32, name: &str, start: f64, end: f64) -> TwixtorShot {
        TwixtorShot {
            index,
            name: name.to_string(),
            in_point: start,
            out_point: end,
            frame_duration: 1.0 / 24.0,
        }
    }

    fn layer(id: i32, name: &str, start: f64, end: f64) -> SplitLayer {
        SplitLayer {
            id,
            name: name.to_string(),
            in_point: start,
            out_point: end,
        }
    }

    #[test]
    fn remap_uses_duration_times_speed() {
        let plan = must(plan_twixtor(&[shot(3, "clip", 2.0, 7.0)], 40.0));
        assert_eq!(plan.shots.len(), 1);
        let s = &plan.shots[0];
        assert_eq!(s.in_time, 2.0);
        assert_eq!(s.out_time, 7.0);
        assert_eq!(s.remap_in, 0.0);
        assert!((s.remap_out - 2.0).abs() < 1e-12);
        assert!((plan.speed - 0.4).abs() < 1e-12);
    }

    #[test]
    fn speed_is_clamped_and_nan_defaults() {
        let slow = must(plan_twixtor(&[shot(1, "a", 0.0, 1.0)], 0.0));
        assert!((slow.speed - 0.01).abs() < 1e-12);
        assert!((slow.shots[0].remap_out - 0.01).abs() < 1e-12);

        let fast = must(plan_twixtor(&[shot(1, "a", 0.0, 1.0)], 9999.0));
        assert!((fast.speed - 4.0).abs() < 1e-12);

        let nan = must(plan_twixtor(&[shot(1, "a", 0.0, 1.0)], f64::NAN));
        assert!((nan.speed - 1.0).abs() < 1e-12);
    }

    #[test]
    fn invalid_shots_are_skipped_not_fatal() {
        let plan = must(plan_twixtor(
            &[
                shot(1, "good", 0.0, 2.0),
                shot(2, "zero-duration", 1.0, 1.0),
                shot(-1, "bad-index", 0.0, 2.0),
                shot(3, "nan", f64::NAN, 2.0),
            ],
            100.0,
        ));
        assert_eq!(plan.shots.len(), 1);
        assert_eq!(plan.shots[0].name, "good");
        assert_eq!(plan.skipped, vec!["zero-duration", "bad-index", "nan"]);
    }

    #[test]
    fn empty_shot_list_errors() {
        assert!(plan_twixtor(&[], 100.0).is_err());
    }

    #[test]
    fn split_markers_exclude_edges_and_sort() {
        let times = must(plan_split_times(
            0.0,
            10.0,
            &[9.99, 5.0, 0.01, 2.0],
            0.0,
            1.0 / 25.0,
        ));
        assert_eq!(times, vec![2.0, 5.0]);
    }

    #[test]
    fn split_interval_skips_head_and_tail() {
        let times = must(plan_split_times(0.0, 10.0, &[], 2.0, 1.0 / 25.0));
        assert_eq!(times, vec![2.0, 4.0, 6.0, 8.0]);
    }

    #[test]
    fn split_markers_are_deduped_and_empty_is_ok() {
        let times = must(plan_split_times(
            0.0,
            10.0,
            &[3.0, 3.0 + 1e-9, 4.0],
            0.0,
            0.1,
        ));
        assert_eq!(times.len(), 2);
        assert_eq!(times[0], 3.0);
        assert_eq!(times[1], 4.0);

        assert!(must(plan_split_times(0.0, 0.1, &[], 1.0, 1.0)).is_empty());
    }

    #[test]
    fn split_rejects_zero_frame_and_backwards_range() {
        assert!(plan_split_times(0.0, 5.0, &[], 1.0, 0.0).is_err());
        assert!(plan_split_times(5.0, 5.0, &[], 1.0, 0.1).is_err());
        assert!(plan_split_times(5.0, 4.0, &[], 1.0, 0.1).is_err());
        assert!(plan_split_times(0.0, 5.0, &[], 1.0, f64::NAN).is_err());
    }

    #[test]
    fn split_interval_too_small_errors() {
        assert!(plan_split_times(0.0, 10.0, &[], 1e-9, 0.1).is_err());
    }

    #[test]
    fn split_plan_totals_and_skipped_layers() {
        let layers = vec![
            layer(1, "a", 0.0, 4.0),
            layer(2, "b", 1.0, 2.0),
            layer(3, "bad", 2.0, 2.0),
        ];
        let plan = must(plan_splits(&layers, &[1.0], 0.0, 0.1, true));
        assert_eq!(plan.layers.len(), 3);
        assert_eq!(plan.layers[0].times, vec![1.0]);
        assert!(plan.layers[1].times.is_empty());
        assert!(plan.layers[2].skipped);
        assert_eq!(plan.total, 1);
    }

    #[test]
    fn split_plan_interval_path_ignores_markers() {
        let layers = vec![layer(1, "a", 0.0, 2.0)];
        let plan = must(plan_splits(&layers, &[0.5], 0.5, 0.1, false));
        assert_eq!(plan.layers[0].times, vec![0.5, 1.0, 1.5]);
        assert_eq!(plan.total, 3);
    }

    #[test]
    fn empty_layers_error() {
        assert!(plan_splits(&[], &[], 1.0, 0.1, true).is_err());
    }

    #[test]
    fn huge_duration_remap_stays_finite() {
        let plan = must(plan_twixtor(&[shot(1, "long", 0.0, 1.0e9)], 400.0));
        assert!(plan.shots[0].remap_out.is_finite());
    }
}
