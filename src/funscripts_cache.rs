// src/funscripts_cache.rs

//! Funscript cache utilities
//!
//! This module provides a lightweight cache for precomputing intensity statistics
//! for funscript files under a base directory. The cache is stored as a JSON file
//! (.funscripts_cache.json) beside the funscript base and maps relative file paths
//! to computed entries (sha256, file metadata, average/peak intensity, sample counts, timestamp).

use crate::funscript::{
    self,
    structs::{FunscriptData, FunscriptStats},
};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::{
    fs,
    sync::{Mutex, RwLock},
};
use walkdir::WalkDir;

const CURRENT_CACHE_VERSION: u32 = 4;
pub const CACHE_FILE_NAME: &str = ".funscripts_cache.json";

struct MemoryCacheState {
    base: PathBuf,
    entries: FunscriptCache,
}

static MEMORY_CACHE: Lazy<RwLock<Option<MemoryCacheState>>> = Lazy::new(|| RwLock::new(None));
static CACHE_UPDATE_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FunscriptCacheFile {
    pub version: u32,
    pub entries: HashMap<String, FunscriptCacheEntry>,
}

#[derive(Serialize)]
struct FunscriptCacheFileRef<'a> {
    version: u32,
    entries: &'a HashMap<String, FunscriptCacheEntry>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FunscriptCacheEntry {
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_secs: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_nanos: Option<u32>,
    #[serde(flatten)]
    pub stats: FunscriptStats,
    pub sample_count: usize,
    pub last_updated: u64,
}

impl FunscriptCacheEntry {
    fn matches_metadata(&self, size: u64, modified: Option<(u64, u32)>) -> bool {
        let Some((secs, nanos)) = modified else {
            return false;
        };
        self.file_size == Some(size)
            && self.modified_secs == Some(secs)
            && self.modified_nanos == Some(nanos)
    }

    fn set_metadata(&mut self, size: u64, modified: Option<(u64, u32)>) {
        self.file_size = Some(size);
        self.modified_secs = modified.map(|m| m.0);
        self.modified_nanos = modified.map(|m| m.1);
    }
}

pub type FunscriptCache = HashMap<String, FunscriptCacheEntry>;

fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn file_mtime_and_size(meta: &std::fs::Metadata) -> (Option<(u64, u32)>, u64) {
    let size = meta.len();
    let mtime = meta.modified().ok().and_then(|t| {
        t.duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| (d.as_secs(), d.subsec_nanos()))
    });
    (mtime, size)
}

fn has_funscript_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.eq_ignore_ascii_case("funscript"))
        .unwrap_or(false)
}

pub fn cache_key(base: &Path, file: &Path) -> String {
    let raw = file
        .strip_prefix(base)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| file.to_string_lossy().into_owned());
    raw.replace('\\', "/")
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn build_entry(
    content: &str,
    sha256: String,
    file_size: Option<u64>,
    modified: Option<(u64, u32)>,
) -> Result<FunscriptCacheEntry, String> {
    let data: FunscriptData = serde_json::from_str(content)
        .map_err(|e| format!("Failed to parse funscript json: {}", e))?;
    let duration = data.actions.last().map(|a| a.at / 1000).unwrap_or(0);

    if data.actions.len() < 2 {
        return Ok(FunscriptCacheEntry {
            sha256,
            file_size,
            modified_secs: modified.map(|m| m.0),
            modified_nanos: modified.map(|m| m.1),
            stats: FunscriptStats {
                peak: 0.0,
                avg: 0.0,
                volatility: 0.0,
                duration,
            },
            sample_count: 0,
            last_updated: unix_now_secs(),
        });
    }

    let actions = data.actions.clone();
    let intensity = funscript::curves::actions_to_intensity_curve(&actions, &[]);
    let (avg, peak) = funscript::curves::calculate_intensity_stats(&intensity);
    let volatility = funscript::volatility::calculate_volatility(&actions);

    Ok(FunscriptCacheEntry {
        sha256,
        file_size,
        modified_secs: modified.map(|m| m.0),
        modified_nanos: modified.map(|m| m.1),
        stats: FunscriptStats {
            peak,
            avg,
            volatility,
            duration,
        },
        sample_count: intensity.len(),
        last_updated: unix_now_secs(),
    })
}

async fn read_cache(path: &Path) -> Result<(FunscriptCache, bool), String> {
    match fs::read_to_string(path).await {
        Ok(raw) => {
            if let Ok(wrapper) = serde_json::from_str::<FunscriptCacheFile>(&raw) {
                if wrapper.version == CURRENT_CACHE_VERSION {
                    return Ok((wrapper.entries, false));
                }
                log::info!(
                    "Cache schema version changed (v{} -> v{}). Rebuilding cache...",
                    wrapper.version,
                    CURRENT_CACHE_VERSION
                );
                return Ok((HashMap::new(), true));
            }
            Ok((HashMap::new(), true))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((HashMap::new(), true)),
        Err(e) => Err(format!("Failed read cache file {:?}: {}", path, e)),
    }
}

async fn write_cache(path: &Path, cache: &FunscriptCache) -> Result<(), String> {
    let wrapper = FunscriptCacheFileRef {
        version: CURRENT_CACHE_VERSION,
        entries: cache,
    };

    crate::utils::write_json_file(path, &wrapper)
        .await
        .map_err(|e| format!("Failed write cache {:?}: {}", path, e))
}

async fn load_base_cache(base: &Path, cache_path: &Path) -> Result<(FunscriptCache, bool), String> {
    {
        let guard = MEMORY_CACHE.read().await;
        if let Some(ref mem) = *guard {
            if mem.base == base {
                return Ok((mem.entries.clone(), false));
            }
        }
    }

    read_cache(cache_path).await
}

pub async fn update_single_entry(
    cache_path: &Path,
    rel_key: &str,
    content: &str,
) -> Result<(), String> {
    let _lock = CACHE_UPDATE_LOCK.lock().await;

    let cache_base = cache_path.parent().map(|p| p.to_path_buf());
    let (file_size, modified) = match cache_base.as_ref() {
        Some(base) => match fs::metadata(base.join(rel_key)).await {
            Ok(meta) => {
                let (mtime, size) = file_mtime_and_size(&meta);
                (Some(size), mtime)
            }
            Err(_) => (None, None),
        },
        None => (None, None),
    };

    let sha = sha256_hex(content.as_bytes());
    let entry = build_entry(content, sha, file_size, modified)?;

    let mut cache = match cache_base.as_deref() {
        Some(base) => load_base_cache(base, cache_path).await?.0,
        None => read_cache(cache_path).await?.0,
    };
    cache.insert(rel_key.to_string(), entry.clone());
    write_cache(cache_path, &cache).await?;

    let mut guard = MEMORY_CACHE.write().await;
    if let Some(ref mut mem) = *guard {
        if cache_base.as_ref().map_or(true, |b| mem.base == *b) {
            mem.entries.insert(rel_key.to_string(), entry);
        }
    } else if let Some(base) = cache_base {
        *guard = Some(MemoryCacheState {
            base,
            entries: cache,
        });
    }

    Ok(())
}

async fn scan_and_update_cache_internal(
    base: &Path,
    cache_path: &Path,
    ignore_write_error: bool,
) -> Result<FunscriptCache, String> {
    let _lock = CACHE_UPDATE_LOCK.lock().await;

    let (mut cache, mut dirty) = load_base_cache(base, cache_path).await?;
    let base_owned = base.to_path_buf();

    let discovered: Vec<(String, PathBuf, u64, Option<(u64, u32)>)> =
        tokio::task::spawn_blocking(move || {
            let mut files = Vec::new();
            let walker = WalkDir::new(&base_owned)
                .into_iter()
                .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'))
                .filter_map(|e| e.ok());

            for entry in walker {
                let path = entry.path();
                if has_funscript_extension(path) {
                    if let Ok(meta) = std::fs::metadata(path) {
                        if meta.is_file() {
                            let key = cache_key(&base_owned, path);
                            let (mtime, size) = file_mtime_and_size(&meta);
                            files.push((key, path.to_path_buf(), size, mtime));
                        }
                    }
                }
            }
            files
        })
        .await
        .map_err(|e| format!("spawn_blocking join error: {}", e))?;

    let mut seen_keys = HashSet::with_capacity(discovered.len());

    for (key, path, size, mtime) in &discovered {
        seen_keys.insert(key.clone());

        if let Some(existing) = cache.get(key) {
            if existing.matches_metadata(*size, *mtime) {
                continue;
            }
        }

        let content = match fs::read_to_string(path).await {
            Ok(c) => c,
            Err(e) => {
                log::warn!("Skipping {}: failed to read: {}", key, e);
                continue;
            }
        };

        let sha = sha256_hex(content.as_bytes());

        if let Some(existing) = cache.get_mut(key) {
            if existing.sha256 == sha {
                existing.set_metadata(*size, *mtime);
                dirty = true;
                continue;
            }
        }

        match build_entry(&content, sha, Some(*size), *mtime) {
            Ok(entry) => {
                cache.insert(key.clone(), entry);
                dirty = true;
            }
            Err(e) => {
                log::warn!("Skipping {}: {}", key, e);
            }
        }
    }

    // Remove entries for files that no longer exist
    let prev_len = cache.len();
    cache.retain(|k, _| seen_keys.contains(k));
    if cache.len() != prev_len {
        dirty = true;
    }

    {
        let mut guard = MEMORY_CACHE.write().await;
        *guard = Some(MemoryCacheState {
            base: base.to_path_buf(),
            entries: cache.clone(),
        });
    }

    if dirty {
        if let Err(e) = write_cache(cache_path, &cache).await {
            if !ignore_write_error {
                return Err(e);
            }
            log::warn!(
                "Failed to persist funscript cache (continuing with in-memory cache): {}",
                e
            );
        }
    }

    Ok(cache)
}

pub async fn scan_and_update_cache(
    base: &Path,
    cache_path: &Path,
) -> Result<FunscriptCache, String> {
    scan_and_update_cache_internal(base, cache_path, false).await
}

pub async fn get_cache_for_base(funscript_base: &Path) -> Result<FunscriptCache, String> {
    let cache_path = funscript_base.join(CACHE_FILE_NAME);
    scan_and_update_cache_internal(funscript_base, &cache_path, false).await
}

pub async fn get_cached_or_scan(funscript_base: &Path) -> Result<FunscriptCache, String> {
    let cache_path = funscript_base.join(CACHE_FILE_NAME);
    scan_and_update_cache_internal(funscript_base, &cache_path, true).await
}
