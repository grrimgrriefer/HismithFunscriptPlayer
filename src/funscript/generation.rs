// src/funscript/generation.rs

use crate::funscript::structs::Action;
use std::collections::BTreeMap;

/// Generate full funscript actions from raw tap timestamps (ms).
/// Inserts down-thrusts halfway between taps, edge padding, and deduplicates identical timestamps.
pub fn generate_funscript_actions_from_taps(taps: &[u64]) -> Vec<Action> {
    if taps.is_empty() {
        return vec![Action { at: 0, pos: 0.0 }];
    }

    let mut sorted_taps = taps.to_vec();
    sorted_taps.sort_unstable();
    sorted_taps.dedup();

    let mut actions = Vec::new();
    let mut last = 0u64;

    for &t in &sorted_taps {
        let down = (last + t) / 2;
        if !actions.is_empty() || down > 0 {
            actions.push(Action { at: down, pos: 0.0 });
        }
        actions.push(Action { at: t, pos: 100.0 });
        last = t;
    }

    actions.push(Action {
        at: last + 500,
        pos: 0.0,
    });
    if actions.first().map_or(false, |a| a.at > 0) {
        actions.insert(0, Action { at: 0, pos: 0.0 });
    }

    let mut seen = BTreeMap::new();
    for action in actions {
        seen.insert(action.at, action);
    }
    seen.into_values().collect()
}

/// Merge runs of same-position actions within `max_gap_ms` into one action at the averaged timestamp.
pub fn merge_same_position_runs(actions: &mut Vec<Action>, max_gap_ms: u64) {
    if actions.is_empty() {
        return;
    }

    let mut result = Vec::new();
    let mut run_start = 0;

    for i in 1..=actions.len() {
        let end_of_run = i == actions.len()
            || actions[i].pos != actions[run_start].pos
            || actions[i].at - actions[i - 1].at > max_gap_ms;

        if end_of_run {
            let run = &actions[run_start..i];
            let avg_time = run.iter().map(|a| a.at as u128).sum::<u128>() / run.len() as u128;
            result.push(Action {
                at: avg_time as u64,
                pos: run[0].pos,
            });
            run_start = i;
        }
    }
    *actions = result;
}

fn pos_differs(a: &Action, b: &Action) -> bool {
    (a.pos - b.pos).abs() > f64::EPSILON
}

/// Splits `actions` into contiguous active runs (where adjacent points change position)
/// while preserving stationary/pause points in place.
fn process_runs<F>(actions: &[Action], mut on_active_run: F) -> Vec<Action>
where
    F: FnMut(&[Action], &mut Vec<Action>),
{
    if actions.len() < 2 {
        return actions.to_vec();
    }

    let mut result = Vec::with_capacity(actions.len());
    let mut i = 0;

    while i < actions.len() {
        if i + 1 < actions.len() && pos_differs(&actions[i], &actions[i + 1]) {
            let start = i;
            let mut end = i + 1;
            while end + 1 < actions.len() && pos_differs(&actions[end], &actions[end + 1]) {
                end += 1;
            }
            on_active_run(&actions[start..=end], &mut result);
            i = end + 1;
        } else {
            result.push(actions[i].clone());
            i += 1;
        }
    }

    merge_same_position_runs(&mut result, 2);
    result
}

pub fn double_beat_actions(actions: &[Action]) -> Vec<Action> {
    process_runs(actions, |run, result| {
        let base_pos = run[0].pos;
        let peak_pos = run[1].pos;

        // Ramp into the first peak on the second half of the lead-in segment
        let first_mid = run[0].at + run[1].at.saturating_sub(run[0].at) / 2;
        result.push(Action {
            at: run[0].at,
            pos: base_pos,
        });
        result.push(Action {
            at: first_mid,
            pos: base_pos,
        });

        // Each subsequent segment executes a full cycle (peak -> base)
        for seg in run[1..].windows(2) {
            let a = &seg[0];
            let b = &seg[1];
            let mid = a.at + b.at.saturating_sub(a.at) / 2;

            result.push(Action {
                at: a.at,
                pos: peak_pos,
            });
            result.push(Action {
                at: mid,
                pos: base_pos,
            });
        }

        result.push(run.last().unwrap().clone());
    })
}

/// Subsamples active runs by taking every `step`-th interior transition point while
/// alternating positions and keeping run start/end pause boundaries anchored.
pub fn subsample_beat_actions(actions: &[Action], step: usize) -> Vec<Action> {
    if actions.len() < 2 || step <= 1 {
        return actions.to_vec();
    }

    process_runs(actions, |run, result| {
        let base_pos = run[0].pos;
        let peak_pos = run[1].pos;

        result.push(run[0].clone());

        let mut use_peak = true;
        let mut idx = 1;
        while idx < run.len() - 1 {
            result.push(Action {
                at: run[idx].at,
                pos: if use_peak { peak_pos } else { base_pos },
            });
            use_peak = !use_peak;
            idx += step;
        }

        result.push(run.last().unwrap().clone());
    })
}

pub fn half_beat_actions(actions: &[Action]) -> Vec<Action> {
    subsample_beat_actions(actions, 2)
}

pub fn quarter_beat_actions(actions: &[Action]) -> Vec<Action> {
    subsample_beat_actions(actions, 4)
}
