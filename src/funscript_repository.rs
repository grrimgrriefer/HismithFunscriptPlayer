// src/funscript_repository.rs

//! Centralized repository for funscript path resolution, variant matching,
//! canonical path safety, parent-directory fallback, persistence, and caching.

use crate::directory_browser::{self, FileNode};
use crate::funscript::structs::{FunscriptData, FunscriptStats};
use crate::funscripts_cache::{self, FunscriptCache, FunscriptCacheEntry};
use crate::utils;
use actix_web::Error;
use std::collections::{HashMap, HashSet};
use std::fs as stdfs;
use std::path::{Path, PathBuf};
use tokio::fs;

#[derive(Debug)]
pub enum SaveFunscriptError {
    Forbidden(String),
    Internal(String),
}

#[derive(Clone, Debug)]
pub struct FunscriptRepository {
    video_base: PathBuf,
    funscript_base: PathBuf,
}

impl FunscriptRepository {
    pub fn new(video_base: PathBuf, funscript_base: PathBuf) -> Self {
        Self {
            video_base,
            funscript_base,
        }
    }

    pub fn video_base(&self) -> &Path {
        &self.video_base
    }

    pub fn funscript_base(&self) -> &Path {
        &self.funscript_base
    }

    pub fn cache_file_path(&self) -> PathBuf {
        self.funscript_base.join(funscripts_cache::CACHE_FILE_NAME)
    }

    // ── Cache Access ──────────────────────────────────────────────────────

    /// Scans/updates the funscript cache and fails if persisting the cache file fails.
    pub async fn get_cache_strict(&self) -> Result<FunscriptCache, String> {
        funscripts_cache::get_cache_for_base(&self.funscript_base).await
    }

    /// Scans/updates the funscript cache, continuing with the in-memory cache on write failure.
    pub async fn get_cache_lenient(&self) -> Result<FunscriptCache, String> {
        funscripts_cache::get_cached_or_scan(&self.funscript_base).await
    }

    // ── Path & Variant Helpers ────────────────────────────────────────────

    pub fn sanitize_video_path(raw_path: &str) -> Result<PathBuf, Error> {
        utils::sanitize_relative_path(raw_path)
    }

    pub fn is_valid_variant_suffix(suffix: &str) -> bool {
        !suffix.is_empty()
            && suffix != "original"
            && suffix
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    }

    /// Normalizes an optional variant name (`None`, `""`, and `"original"` map to `Ok(None)`).
    pub fn normalize_variant(variant: Option<&str>) -> Result<Option<String>, &'static str> {
        let Some(v) = variant
            .map(str::trim)
            .filter(|v| !v.is_empty() && *v != "original")
        else {
            return Ok(None);
        };

        if Self::is_valid_variant_suffix(v) {
            Ok(Some(v.to_string()))
        } else {
            Err("Invalid variant. Use letters, numbers, '_' or '-'.")
        }
    }

    pub fn build_relative_funscript_path(
        rel_video_path: &Path,
        variant: Option<&str>,
    ) -> PathBuf {
        let extension = match variant
            .map(str::trim)
            .filter(|v| !v.is_empty() && *v != "original")
        {
            Some(v) => format!("{v}.funscript"),
            None => "funscript".to_string(),
        };
        rel_video_path.with_extension(extension)
    }

    /// Moves one directory up for parent-directory fallback:
    /// e.g. `category/nested/clip.mp4` -> `category/clip.mp4`.
    pub fn parent_fallback_video_path(rel_video_path: &Path) -> Option<PathBuf> {
        let parent = rel_video_path.parent()?;
        let grandparent = parent.parent()?;
        let file_name = rel_video_path.file_name()?;
        Some(grandparent.join(file_name))
    }

    pub fn video_stem(filename: &str) -> Option<String> {
        if !utils::is_video_filename(filename) {
            return None;
        }
        Path::new(filename)
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string())
    }

    pub fn cache_key_from_rel(rel_funscript_path: &Path) -> String {
        rel_funscript_path.to_string_lossy().replace('\\', "/")
    }

    /// Multi-dot-safe variant matching:
    /// - Exact stem match -> `"original"`
    /// - `<video_stem>.<suffix>` where `<suffix>` has no dots and `<candidate_stem>`
    ///   does not belong to a sibling video in the same directory -> `<suffix>`
    pub fn extract_matching_variant(
        candidate_stem: &str,
        video_stem: &str,
        sibling_video_stems: &HashSet<String>,
    ) -> Option<String> {
        if candidate_stem == video_stem {
            return Some("original".to_string());
        }

        let prefix = format!("{video_stem}.");
        let suffix = candidate_stem.strip_prefix(&prefix)?;

        if Self::is_valid_variant_suffix(suffix) && !sibling_video_stems.contains(candidate_stem) {
            Some(suffix.to_string())
        } else {
            None
        }
    }

    // ── Canonical Disk Resolution, Reading & Saving ───────────────────────

    async fn resolve_existing_under_base(
        canonical_base: &Path,
        rel_funscript_path: &Path,
    ) -> Result<PathBuf, String> {
        let candidate = canonical_base.join(rel_funscript_path);
        let canonical_target = fs::canonicalize(&candidate)
            .await
            .map_err(|e| format!("Canonicalize error {:?}: {}", candidate, e))?;

        if !canonical_target.starts_with(canonical_base) || !canonical_target.is_file() {
            return Err(format!(
                "Rejected funscript path outside base directory: {:?}",
                candidate
            ));
        }

        Ok(canonical_target)
    }

    /// Resolves an existing funscript path inside `funscript_base` (checking primary path first,
    /// then parent-directory fallback), returning `(relative_funscript_path, canonical_full_path)`.
    pub async fn resolve_existing_funscript_path(
        &self,
        rel_video_path: &Path,
        variant: Option<&str>,
    ) -> Result<(PathBuf, PathBuf), String> {
        let canonical_base = fs::canonicalize(&self.funscript_base)
            .await
            .map_err(|e| format!("Base dir error {:?}: {}", self.funscript_base, e))?;

        let primary_rel = Self::build_relative_funscript_path(rel_video_path, variant);
        match Self::resolve_existing_under_base(&canonical_base, &primary_rel).await {
            Ok(target) => Ok((primary_rel, target)),
            Err(primary_err) => {
                if let Some(fallback_video) = Self::parent_fallback_video_path(rel_video_path) {
                    let fallback_rel = Self::build_relative_funscript_path(&fallback_video, variant);
                    if let Ok(target) =
                        Self::resolve_existing_under_base(&canonical_base, &fallback_rel).await
                    {
                        return Ok((fallback_rel, target));
                    }
                }
                Err(primary_err)
            }
        }
    }

    async fn read_funscript_from_canonical(path: &Path) -> Result<FunscriptData, String> {
        let content = fs::read_to_string(path)
            .await
            .map_err(|e| format!("Read error {:?}: {}", path, e))?;
        serde_json::from_str(&content).map_err(|e| format!("Parse error {:?}: {}", path, e))
    }

    pub async fn read_funscript(
        &self,
        rel_video_path: &Path,
        variant: Option<&str>,
    ) -> Result<FunscriptData, String> {
        let (_, canonical_path) = self
            .resolve_existing_funscript_path(rel_video_path, variant)
            .await?;
        Self::read_funscript_from_canonical(&canonical_path).await
    }

    /// Returns the script duration in seconds using canonical path resolution (with parent fallback)
    /// and the funscript cache when populated, falling back to reading the file if needed.
    pub async fn get_script_duration_sec(
        &self,
        rel_video_path: &Path,
        cache: &FunscriptCache,
    ) -> Option<u64> {
        let (rel_funscript_path, canonical_path) = self
            .resolve_existing_funscript_path(rel_video_path, None)
            .await
            .ok()?;

        let rel_key = Self::cache_key_from_rel(&rel_funscript_path);
        if let Some(entry) = cache.get(&rel_key) {
            if entry.sample_count > 0 || entry.stats.duration > 0 {
                return Some(entry.stats.duration);
            }
        }

        let data = Self::read_funscript_from_canonical(&canonical_path)
            .await
            .ok()?;
        let last_action = data.actions.last()?;
        Some(last_action.at / 1000)
    }

    pub async fn save_funscript(
        &self,
        rel_video_path: &Path,
        variant: Option<&str>,
        data: &FunscriptData,
    ) -> Result<PathBuf, SaveFunscriptError> {
        let rel_funscript_path = Self::build_relative_funscript_path(rel_video_path, variant);
        let output_path =
            utils::resolve_relative_allow_missing(&self.funscript_base, &rel_funscript_path)
                .await
                .map_err(|e| SaveFunscriptError::Forbidden(e.to_string()))?;

        let funscript_json = serde_json::to_string_pretty(data)
            .map_err(|e| SaveFunscriptError::Internal(format!("Serialize error: {e}")))?;

        if let Some(parent_dir) = output_path.parent() {
            fs::create_dir_all(parent_dir).await.map_err(|e| {
                SaveFunscriptError::Internal(format!(
                    "Failed to create directory {:?}: {}",
                    parent_dir, e
                ))
            })?;
        }

        fs::write(&output_path, &funscript_json).await.map_err(|e| {
            SaveFunscriptError::Internal(format!(
                "Failed to write funscript file {:?}: {}",
                output_path, e
            ))
        })?;

        let cache_path = self.cache_file_path();
        let rel_key = Self::cache_key_from_rel(&rel_funscript_path);
        tokio::spawn(async move {
            if let Err(e) =
                funscripts_cache::update_single_entry(&cache_path, &rel_key, &funscript_json).await
            {
                log::warn!("Failed to update single funscript cache entry for {rel_key}: {e}");
            }
        });

        Ok(output_path)
    }

    // ── Variant Listing (Disk + Sibling Stem Filtering) ───────────────────

    pub async fn list_variants(&self, rel_video_path: &Path) -> Vec<String> {
        let funscript_base = self.funscript_base.clone();
        let video_base = self.video_base.clone();
        let rel_path = rel_video_path.to_path_buf();

        tokio::task::spawn_blocking(move || {
            Self::list_variants_sync(&funscript_base, &video_base, &rel_path)
        })
        .await
        .unwrap_or_default()
    }

    fn list_variants_sync(
        funscript_base: &Path,
        video_base: &Path,
        rel_path: &Path,
    ) -> Vec<String> {
        let Some(stem) = rel_path.file_stem().and_then(|s| s.to_str()) else {
            return Vec::new();
        };
        let mut variants = Vec::new();

        let Ok(canonical_funscript_base) = stdfs::canonicalize(funscript_base) else {
            return variants;
        };

        let primary_rel_dir = rel_path.parent().unwrap_or_else(|| Path::new(""));
        let primary_funscript_dir = canonical_funscript_base.join(primary_rel_dir);
        if let Ok(canonical_dir) = stdfs::canonicalize(&primary_funscript_dir) {
            if canonical_dir.starts_with(&canonical_funscript_base) && canonical_dir.is_dir() {
                let primary_video_dir = video_base.join(primary_rel_dir);
                let primary_sibling_stems = Self::collect_video_stems_in_dir(&primary_video_dir);
                variants.extend(Self::collect_variants_from_disk(
                    &canonical_dir,
                    &canonical_funscript_base,
                    stem,
                    &primary_sibling_stems,
                ));
            }
        }

        if let Some(fallback_rel) = Self::parent_fallback_video_path(rel_path) {
            let fallback_rel_dir = fallback_rel.parent().unwrap_or_else(|| Path::new(""));
            let fallback_funscript_dir = canonical_funscript_base.join(fallback_rel_dir);
            if let Ok(canonical_dir) = stdfs::canonicalize(&fallback_funscript_dir) {
                if canonical_dir.starts_with(&canonical_funscript_base) && canonical_dir.is_dir() {
                    let fallback_video_dir = video_base.join(fallback_rel_dir);
                    let fallback_sibling_stems =
                        Self::collect_video_stems_in_dir(&fallback_video_dir);
                    variants.extend(Self::collect_variants_from_disk(
                        &canonical_dir,
                        &canonical_funscript_base,
                        stem,
                        &fallback_sibling_stems,
                    ));
                }
            }
        }

        variants.sort();
        variants.dedup();
        variants
    }

    fn collect_video_stems_in_dir(dir: &Path) -> HashSet<String> {
        let mut stems = HashSet::new();
        let Ok(entries) = stdfs::read_dir(dir) else {
            return stems;
        };

        for entry in entries.filter_map(Result::ok) {
            if !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
                continue;
            }
            if let Some(name) = entry.file_name().to_str() {
                if let Some(stem) = Self::video_stem(name) {
                    stems.insert(stem);
                }
            }
        }
        stems
    }

    fn collect_variants_from_disk(
        dir: &Path,
        canonical_base: &Path,
        video_stem: &str,
        sibling_video_stems: &HashSet<String>,
    ) -> Vec<String> {
        let mut variants = Vec::new();
        let Ok(entries) = stdfs::read_dir(dir) else {
            return variants;
        };

        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            let Ok(canonical_path) = stdfs::canonicalize(&path) else {
                continue;
            };
            if !canonical_path.starts_with(canonical_base) || !canonical_path.is_file() {
                continue;
            }
            let is_funscript = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("funscript"))
                .unwrap_or(false);
            if !is_funscript {
                continue;
            }
            let Some(file_stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };

            if let Some(variant) =
                Self::extract_matching_variant(file_stem, video_stem, sibling_video_stems)
            {
                variants.push(variant);
            }
        }
        variants
    }

    // ── Cache Querying (With Sibling Stem Filtering & Parent Fallback) ─────

    /// Queries `cache` for all entries matching `file_path` in the same directory,
    /// excluding variant candidates whose stem belongs to another video in `sibling_video_stems`.
    /// Places the exact `"original"` match first if present.
    pub fn query_cache_for_video<'a>(
        cache: &'a FunscriptCache,
        file_path: &str,
        sibling_video_stems: &HashSet<String>,
    ) -> Vec<(&'a String, &'a FunscriptCacheEntry)> {
        let video_path = Path::new(file_path);
        let Some(video_stem) = video_path.file_stem().and_then(|s| s.to_str()) else {
            return Vec::new();
        };
        let target_dir = video_path.parent().unwrap_or_else(|| Path::new(""));

        let mut matches: Vec<(&'a String, &'a FunscriptCacheEntry)> = Vec::new();
        let mut original_idx: Option<usize> = None;

        for (key, entry) in cache {
            let key_path = Path::new(key);
            if key_path.parent().unwrap_or_else(|| Path::new("")) != target_dir {
                continue;
            }
            let is_funscript = key_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("funscript"))
                .unwrap_or(false);
            if !is_funscript {
                continue;
            }
            let Some(candidate_stem) = key_path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };

            if let Some(variant) =
                Self::extract_matching_variant(candidate_stem, video_stem, sibling_video_stems)
            {
                if variant == "original" && original_idx.is_none() {
                    original_idx = Some(matches.len());
                }
                matches.push((key, entry));
            }
        }

        if let Some(pos) = original_idx {
            if pos != 0 {
                matches.swap(0, pos);
            }
        }

        matches
    }

    /// Returns all matching cache entries for a video using a pre-built `dir_stems` map
    /// (falling back to the parent directory if no matches exist in the video's directory).
    pub fn get_cache_matches_for_video<'a>(
        &self,
        cache: &'a FunscriptCache,
        file_path: &str,
        dir_stems: &HashMap<String, HashSet<String>>,
    ) -> Vec<(&'a String, &'a FunscriptCacheEntry)> {
        let empty_stems = HashSet::new();
        let dir_key = Path::new(file_path)
            .parent()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let sibling_stems = dir_stems.get(&dir_key).unwrap_or(&empty_stems);

        let matches = Self::query_cache_for_video(cache, file_path, sibling_stems);
        if !matches.is_empty() {
            return matches;
        }

        if let Some(fallback_path) = Self::parent_fallback_video_path(Path::new(file_path)) {
            let fallback_str = fallback_path.to_string_lossy();
            let fallback_dir_key = fallback_path
                .parent()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let fallback_stems = dir_stems.get(&fallback_dir_key).unwrap_or(&empty_stems);
            return Self::query_cache_for_video(cache, &fallback_str, fallback_stems);
        }

        Vec::new()
    }

    /// Returns the primary `FunscriptStats` for a video (exact match preferred, falling back
    /// to parent directory if needed).
    pub fn get_primary_stats_for_video(
        &self,
        cache: &FunscriptCache,
        file_path: &str,
        sibling_stems: &HashSet<String>,
        fallback_sibling_stems: &HashSet<String>,
    ) -> Option<FunscriptStats> {
        if let Some((_, entry)) =
            Self::query_cache_for_video(cache, file_path, sibling_stems).first()
        {
            return Some(entry.stats);
        }

        let fallback_path = Self::parent_fallback_video_path(Path::new(file_path))?;
        let fallback_str = fallback_path.to_string_lossy();
        Self::query_cache_for_video(cache, &fallback_str, fallback_sibling_stems)
            .first()
            .map(|(_, entry)| entry.stats)
    }

    /// Loads all video files in `relative_dir` that have resolved funscript stats
    /// (applying multi-dot-safe sibling stem filtering and parent-directory fallback).
    pub async fn get_dir_videos_with_stats(
        &self,
        relative_dir: &str,
        cache: &FunscriptCache,
    ) -> std::io::Result<Vec<(FileNode, FunscriptStats)>> {
        let video_base = self.video_base.clone();
        let dir_owned = relative_dir.to_string();

        let (videos, fallback_videos) = tokio::task::spawn_blocking(move || {
            let videos = directory_browser::get_videos_in_dir(&video_base, &dir_owned)?;
            let clean_dir = dir_owned.trim_matches('/');
            let fallback_videos = if clean_dir.is_empty() {
                Vec::new()
            } else {
                let grandparent = Path::new(clean_dir)
                    .parent()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default();
                directory_browser::get_videos_in_dir(&video_base, &grandparent).unwrap_or_default()
            };
            Ok::<_, std::io::Error>((videos, fallback_videos))
        })
        .await
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))??;

        let sibling_stems = Self::collect_stems_from_nodes(&videos);
        let fallback_sibling_stems = Self::collect_stems_from_nodes(&fallback_videos);

        let mut result = Vec::new();
        for v in videos {
            if let Some(stats) = self.get_primary_stats_for_video(
                cache,
                &v.path,
                &sibling_stems,
                &fallback_sibling_stems,
            ) {
                result.push((v, stats));
            }
        }

        Ok(result)
    }

    fn collect_stems_from_nodes(nodes: &[FileNode]) -> HashSet<String> {
        nodes
            .iter()
            .filter_map(|v| Self::video_stem(&v.name))
            .collect()
    }
}