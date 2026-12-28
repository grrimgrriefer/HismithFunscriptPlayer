// src/handlers/index.rs

//! Index page and directory tree API handler module
//!
//! Serves the main index.html page and provides a JSON API endpoint that
//! returns the video directory tree (from VIDEO_SHARE_PATH) along with
//! precomputed funscript cache data (from FunscriptRepository) including
//! average/peak intensity statistics for each funscript file.

use crate::directory_browser::{self, FileNode};
use crate::funscript::structs::FunscriptStats;
use crate::funscript_repository::FunscriptRepository;
use crate::funscripts_cache::FunscriptCache;
use crate::handlers::video_stats::{StatsQueue, VideoStatsMap};
use actix_files::NamedFile;
use actix_web::{HttpResponse, Responder, Result, web};
use log::{error, info, warn};
use serde_json::json;
use std::collections::{HashMap, HashSet};

const FUNSCRIPT_PERMISSION_ERROR: &str = "Server cannot write to the funscripts directory; caching disabled. \
Please ensure the server process has write permissions to the FUNSCRIPT_SHARE_PATH.";

/// Handles the main index page request by serving the static `index.html` file.
pub async fn handle_index() -> Result<impl Responder> {
    Ok(NamedFile::open("./static/index.html")?
        .customize()
        .insert_header(("Cache-Control", "no-cache")))
}

pub async fn get_directory_tree(
    repo: web::Data<FunscriptRepository>,
    stats_queue: web::Data<StatsQueue>,
) -> impl Responder {
    info!("Building directory tree for API request.");

    let video_base = repo.video_base().to_path_buf();
    let mut directory_tree = match tokio::task::spawn_blocking(move || {
        directory_browser::build_directory_tree(&video_base, "")
    })
    .await
    {
        Ok(Ok(tree)) => tree,
        Ok(Err(e)) => {
            error!("Failed to read video directory: {}", e);
            return HttpResponse::InternalServerError().body("Failed to load video directory.");
        }
        Err(e) => {
            error!("Failed to join directory tree task: {}", e);
            return HttpResponse::InternalServerError().body("Failed to load video directory.");
        }
    };

    let (funscripts_cache, funscripts_cache_error) = load_funscripts_cache(&repo).await;
    let user_stats = stats_queue.get_stats().await.unwrap_or_default();
    let dir_stems = build_dir_stems_map(&directory_tree);

    populate_tree(
        &mut directory_tree,
        &repo,
        &funscripts_cache,
        &user_stats,
        &dir_stems,
    );

    HttpResponse::Ok().json(json!({
        "tree": directory_tree,
        "funscripts_cache_error": funscripts_cache_error
    }))
}

fn build_dir_stems_map(root: &FileNode) -> HashMap<String, HashSet<String>> {
    let mut map = HashMap::new();
    collect_dir_stems(root, &mut map);
    map
}

fn collect_dir_stems(node: &FileNode, map: &mut HashMap<String, HashSet<String>>) {
    if !node.is_dir {
        return;
    }

    let mut stems = HashSet::new();
    if let Some(children) = &node.children {
        for child in children {
            if child.is_dir {
                collect_dir_stems(child, map);
            } else if let Some(stem) = FunscriptRepository::video_stem(&child.name) {
                stems.insert(stem);
            }
        }
    }
    map.insert(node.path.clone(), stems);
}

fn populate_tree(
    node: &mut FileNode,
    repo: &FunscriptRepository,
    cache: &FunscriptCache,
    user_stats: &VideoStatsMap,
    dir_stems: &HashMap<String, HashSet<String>>,
) {
    if node.is_dir {
        if let Some(children) = &mut node.children {
            for child in children.iter_mut() {
                populate_tree(child, repo, cache, user_stats, dir_stems);
            }
        }
    } else {
        node.stats = extract_stats_for_file(repo, &node.path, cache, dir_stems);
        node.user_stats = Some(user_stats.get(&node.path).cloned().unwrap_or_default());
    }
}

fn extract_stats_for_file(
    repo: &FunscriptRepository,
    file_path: &str,
    cache: &FunscriptCache,
    dir_stems: &HashMap<String, HashSet<String>>,
) -> Option<Vec<FunscriptStats>> {
    let matches = repo.get_cache_matches_for_video(cache, file_path, dir_stems);

    let mut stats = Vec::new();
    for (_key, entry) in matches {
        let s = entry.stats;
        if s.peak.is_finite() || s.avg.is_finite() {
            let rounded_peak = if s.peak.is_finite() { s.peak.round() } else { f64::NAN };
            let rounded_avg = if s.avg.is_finite() { s.avg.round() } else { f64::NAN };
            let rounded_vol = if s.volatility.is_finite() {
                (s.volatility * 10.0).round() / 10.0
            } else {
                f64::NAN
            };
            stats.push(FunscriptStats {
                peak: rounded_peak,
                avg: rounded_avg,
                volatility: rounded_vol,
                duration: s.duration,
            });
        }
    }

    if stats.is_empty() {
        return None;
    }

    stats.sort_by(|a, b| {
        let ap = if a.peak.is_finite() { a.peak } else { f64::INFINITY };
        let bp = if b.peak.is_finite() { b.peak } else { f64::INFINITY };
        if ap != bp {
            return ap.partial_cmp(&bp).unwrap_or(std::cmp::Ordering::Equal);
        }
        let aa = if a.avg.is_finite() { a.avg } else { 0.0 };
        let ba = if b.avg.is_finite() { b.avg } else { 0.0 };
        aa.partial_cmp(&ba).unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut deduped = Vec::new();
    let mut seen = HashSet::new();
    for s in stats {
        let key = format!(
            "{}|{}",
            if s.peak.is_finite() { s.peak.to_string() } else { "_".to_string() },
            if s.avg.is_finite() { s.avg.to_string() } else { "_".to_string() }
        );
        if seen.insert(key) {
            deduped.push(s);
        }
    }

    if deduped.is_empty() {
        None
    } else {
        Some(deduped)
    }
}

async fn load_funscripts_cache(repo: &FunscriptRepository) -> (FunscriptCache, Option<String>) {
    match repo.get_cache_strict().await {
        Ok(cache_map) => (cache_map, None),
        Err(e) => {
            warn!("Funscript cache build failed: {}", e);
            let message = if is_permission_like_error(&e) {
                FUNSCRIPT_PERMISSION_ERROR.to_string()
            } else {
                "Funscript cache build failed. Check server logs for details.".to_string()
            };
            (HashMap::new(), Some(message))
        }
    }
}

fn is_permission_like_error(error_text: &str) -> bool {
    let text = error_text.to_lowercase();
    text.contains("permission denied")
        || text.contains("failed write")
        || text.contains("permission")
}
