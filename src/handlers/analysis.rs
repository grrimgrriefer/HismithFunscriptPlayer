// src/handlers/analysis.rs

//! Analysis handlers for checking video/funscript duration gaps.
//! Uses bounded `ffprobe` concurrency, per-process timeouts, metadata-keyed caching,
//! and request coalescing so repeated or concurrent loads do not exhaust CPU/I/O.

use crate::funscript_repository::FunscriptRepository;
use crate::utils;
use actix_web::{HttpResponse, Responder, web};
use futures::stream::{self, StreamExt};
use log::warn;
use once_cell::sync::Lazy;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use tokio::fs;
use tokio::sync::{Mutex, RwLock, Semaphore};
use walkdir::WalkDir;

const MAX_CONCURRENT_FFPROBE: usize = 4;
const FFPROBE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
struct CachedVideoDuration {
    file_size: u64,
    modified: Option<(u64, u32)>,
    duration_sec: u64,
}

static ANALYSIS_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
static FFPROBE_SEMAPHORE: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(MAX_CONCURRENT_FFPROBE));
static VIDEO_DURATION_CACHE: Lazy<RwLock<HashMap<PathBuf, CachedVideoDuration>>> =
    Lazy::new(|| RwLock::new(HashMap::new()));

struct DurationResult {
    filename: String,
    video_sec: u64,
    script_sec: u64,
    delta: i64,
}

fn extract_metadata_key(meta: &std::fs::Metadata) -> (u64, Option<(u64, u32)>) {
    let size = meta.len();
    let mtime = meta.modified().ok().and_then(|t| {
        t.duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| (d.as_secs(), d.subsec_nanos()))
    });
    (size, mtime)
}

async fn get_video_duration_ffprobe(video_path: &Path) -> Option<u64> {
    let meta = fs::metadata(video_path).await.ok()?;
    let (file_size, modified) = extract_metadata_key(&meta);

    if modified.is_some() {
        let guard = VIDEO_DURATION_CACHE.read().await;
        if let Some(cached) = guard.get(video_path) {
            if cached.file_size == file_size && cached.modified == modified {
                return Some(cached.duration_sec);
            }
        }
    }

    let _permit = FFPROBE_SEMAPHORE.acquire().await.ok()?;

    let path_str = video_path.to_str()?;
    let mut cmd = tokio::process::Command::new("ffprobe");
    cmd.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        path_str,
    ])
    .kill_on_drop(true);

    let output = match tokio::time::timeout(FFPROBE_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            warn!("Failed to execute ffprobe for {:?}: {}", video_path, e);
            return None;
        }
        Err(_) => {
            warn!("ffprobe timed out for {:?}", video_path);
            return None;
        }
    };

    if !output.status.success() {
        return None;
    }

    let stdout_str = std::str::from_utf8(&output.stdout).ok()?.trim();
    let seconds_f64 = stdout_str.parse::<f64>().ok()?;
    if !seconds_f64.is_finite() || seconds_f64 < 0.0 {
        return None;
    }
    let duration_sec = seconds_f64.round() as u64;

    if modified.is_some() {
        let mut guard = VIDEO_DURATION_CACHE.write().await;
        guard.insert(
            video_path.to_path_buf(),
            CachedVideoDuration {
                file_size,
                modified,
                duration_sec,
            },
        );
    }

    Some(duration_sec)
}

pub async fn handle_check_durations(repo: web::Data<FunscriptRepository>) -> impl Responder {
    let _scan_guard = ANALYSIS_LOCK.lock().await;

    let cache = repo.get_cache_lenient().await.unwrap_or_default();
    let video_dir = repo.video_base().to_path_buf();

    let video_entries = tokio::task::spawn_blocking(move || {
        WalkDir::new(&video_dir)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'))
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
            .filter_map(|entry| {
                let path = entry.into_path();
                if !utils::is_allowed_video_path(&path) {
                    return None;
                }
                let rel_path = path.strip_prefix(&video_dir).ok()?.to_path_buf();
                Some((path, rel_path))
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();

    {
        let existing_paths: HashSet<PathBuf> =
            video_entries.iter().map(|(p, _)| p.clone()).collect();
        let mut guard = VIDEO_DURATION_CACHE.write().await;
        guard.retain(|p, _| existing_paths.contains(p));
    }

    let repo_ref = repo.get_ref();
    let cache_ref = &cache;

    let mut results: Vec<DurationResult> = stream::iter(video_entries)
        .map(|(path, rel_path)| async move {
            let s_sec = repo_ref.get_script_duration_sec(&rel_path, cache_ref).await?;
            let v_sec = get_video_duration_ffprobe(&path).await?;
            let filename = rel_path.to_string_lossy().to_string();
            let delta = v_sec as i64 - s_sec as i64;
            Some(DurationResult {
                filename,
                video_sec: v_sec,
                script_sec: s_sec,
                delta,
            })
        })
        .buffer_unordered(MAX_CONCURRENT_FFPROBE)
        .filter_map(|res| async move { res })
        .collect()
        .await;

    results.sort_by(|a, b| b.delta.cmp(&a.delta));

    let mut rows_html = String::new();
    for item in &results {
        let delta_text = if item.delta > 0 {
            format!("{}s shorter", item.delta)
        } else if item.delta < 0 {
            format!("{}s longer", item.delta.unsigned_abs())
        } else {
            "0s (exact match)".to_string()
        };

        rows_html.push_str(&format!(
            "<tr><td>{}</td><td>{}s</td><td>{}s</td><td><strong>{}</strong></td></tr>",
            html_escape(&item.filename),
            item.video_sec,
            item.script_sec,
            delta_text
        ));
    }

    let html = format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <title>Duration Gaps Analysis</title>
    <style>
        body {{ font-family: monospace, sans-serif; background: #1a1a1a; color: #dcdcdc; padding: 20px; }}
        h1 {{ color: #ffd54f; }}
        table {{ border-collapse: collapse; width: 100%; margin-top: 15px; }}
        th, td {{ padding: 10px; border: 1px solid #444; text-align: left; }}
        th {{ background: #252525; color: #4caf50; }}
        tr:nth-child(even) {{ background: #232323; }}
        tr:hover {{ background: #333; }}
    </style>
</head>
<body>
    <h1>Duration Gaps Analysis ({count} files)</h1>
    <table>
        <thead>
            <tr><th>File Name</th><th>Video Duration</th><th>Script Duration</th><th>Gap (Delta)</th></tr>
        </thead>
        <tbody>
            {rows}
        </tbody>
    </table>
</body>
</html>"#,
        count = results.len(),
        rows = rows_html
    );

    HttpResponse::Ok()
        .content_type("text/html; charset=utf-8")
        .body(html)
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
