// src/utils.rs

//! Utility functions that are used across many different handlers.

use actix_web::{
    HttpRequest,
    error::{
        Error, ErrorBadRequest, ErrorForbidden, ErrorInternalServerError, ErrorNotFound,
    },
    http::header,
};
use serde::{Serialize, de::DeserializeOwned};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::fs;
use tokio::io::AsyncWriteExt;

static ATOMIC_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Allowed video file extensions (case-insensitive).
pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "m4v", "webm", "mov", "mkv", "avi", "ogv"];

/// Validates that the request's `Origin` header matches the expected `scheme://host`.
pub fn is_valid_same_origin(req: &HttpRequest) -> bool {
    let Some(origin_header) = req.headers().get(header::ORIGIN) else {
        return false;
    };

    let Ok(origin_str) = origin_header.to_str() else {
        return false;
    };

    let conn = req.connection_info();
    let expected_origin = format!("{}://{}", conn.scheme(), conn.host());

    origin_str.eq_ignore_ascii_case(&expected_origin)
}

/// Returns `true` if `name` is a non-hidden filename with an allowed video extension.
pub fn is_video_filename(name: &str) -> bool {
    if name.starts_with('.') {
        return false;
    }
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            VIDEO_EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
        .unwrap_or(false)
}

/// Returns `true` if `path` ends in a non-hidden filename with an allowed video extension.
pub fn is_allowed_video_path(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(is_video_filename)
        .unwrap_or(false)
}

/// Checks if a path is a safe relative path (no absolute components, parent directories, or hidden segments).
pub fn is_safe_relative_path(path: &Path) -> bool {
    !path.is_absolute()
        && path.components().all(|c| match c {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                !s.starts_with('.') && !s.contains('\\') && !s.contains('\0')
            }
            _ => false,
        })
}

/// Lexically validates a user-supplied relative path string and rejects hidden (`.`-prefixed) segments.
pub fn sanitize_relative_path(requested: &str) -> Result<PathBuf, Error> {
    let trimmed = requested.trim_start_matches(['/', '\\']);
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(ErrorBadRequest("Missing or empty path"));
    }

    let mut relative = PathBuf::new();
    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(part) => {
                let s = part.to_string_lossy();
                if s.starts_with('.') || s.contains('\\') {
                    return Err(ErrorForbidden("Access to hidden or invalid paths is forbidden"));
                }
                relative.push(part);
            }
            Component::CurDir => {}
            _ => return Err(ErrorBadRequest("Invalid path components")),
        }
    }

    if relative.as_os_str().is_empty() {
        return Err(ErrorBadRequest("Invalid path"));
    }

    Ok(relative)
}

/// Resolves an *existing* path inside `base_dir`, canonicalizing both `base_dir` and the target
/// so symlinks pointing outside `base_dir` are rejected.
pub async fn resolve_safe_existing_path(base_dir: &Path, requested: &str) -> Result<PathBuf, Error> {
    let relative = sanitize_relative_path(requested)?;
    let canonical_base = fs::canonicalize(base_dir)
        .await
        .map_err(|_| ErrorNotFound("Base directory not found"))?;

    let candidate = canonical_base.join(relative);
    let canonical_target = fs::canonicalize(&candidate).await.map_err(|e| match e.kind() {
        ErrorKind::NotFound => ErrorNotFound("File not found"),
        _ => ErrorBadRequest("Invalid path"),
    })?;

    if !canonical_target.starts_with(&canonical_base) {
        return Err(ErrorForbidden("Access denied"));
    }

    Ok(canonical_target)
}

/// Validates a user-supplied relative video path, ensuring it is safe,
/// has an allowed video extension, and resolves to an existing regular file
/// inside `video_share_path`. Returns `(relative_path, canonical_full_path)`.
pub async fn resolve_existing_video_path(
    video_share_path: &Path,
    raw_path: &str,
) -> Result<(PathBuf, PathBuf), Error> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(ErrorBadRequest("Missing video path"));
    }

    let relative = sanitize_relative_path(trimmed)?;
    if !is_safe_relative_path(&relative) {
        return Err(ErrorForbidden("Unsafe video path"));
    }

    if !is_allowed_video_path(&relative) {
        return Err(ErrorForbidden("Not an allowed video file"));
    }

    let full_path = resolve_safe_existing_path(video_share_path, trimmed).await?;
    if !full_path.is_file() || !is_allowed_video_path(&full_path) {
        return Err(ErrorNotFound("Video file not found"));
    }

    Ok((relative, full_path))
}

/// Resolves a path inside `base_dir` where the target file or intermediate directories
/// may not exist yet (e.g. thumbnails or newly created funscripts).
/// Verifies the deepest existing ancestor (including broken symlinks) stays inside `base_dir`.
pub async fn resolve_safe_path_allow_missing(
    base_dir: &Path,
    requested: &str,
) -> Result<PathBuf, Error> {
    let relative = sanitize_relative_path(requested)?;
    resolve_relative_allow_missing(base_dir, &relative).await
}

/// Same as `resolve_safe_path_allow_missing`, taking an already-sanitized relative `Path`.
pub async fn resolve_relative_allow_missing(
    base_dir: &Path,
    relative: &Path,
) -> Result<PathBuf, Error> {
    let canonical_base = fs::canonicalize(base_dir)
        .await
        .map_err(|_| ErrorNotFound("Base directory not found"))?;

    let joined = canonical_base.join(relative);
    let mut existing = joined.as_path();
    let mut missing_tail = Vec::new();

    loop {
        match fs::symlink_metadata(existing).await {
            Ok(_) => break,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                let Some(name) = existing.file_name() else {
                    return Err(ErrorBadRequest("Invalid path"));
                };
                missing_tail.push(name.to_os_string());
                existing = existing
                    .parent()
                    .ok_or_else(|| ErrorBadRequest("Invalid path"))?;
            }
            Err(_) => return Err(ErrorForbidden("Access denied")),
        }
    }

    let canonical_existing = fs::canonicalize(existing)
        .await
        .map_err(|_| ErrorForbidden("Invalid or broken symlink path"))?;

    if !canonical_existing.starts_with(&canonical_base) {
        return Err(ErrorForbidden("Path escapes base directory"));
    }

    let mut final_path = canonical_existing;
    for part in missing_tail.into_iter().rev() {
        final_path.push(part);
    }

    Ok(final_path)
}

/// Ensures an internal subdirectory (such as `.thumbnails`) exists inside `base_dir`
/// and is not a symlink escaping `base_dir`.
pub async fn ensure_safe_subdir(base_dir: &Path, subdir_name: &str) -> Result<PathBuf, Error> {
    let canonical_base = fs::canonicalize(base_dir)
        .await
        .map_err(|_| ErrorNotFound("Base directory not found"))?;

    let subdir = canonical_base.join(subdir_name);
    if fs::symlink_metadata(&subdir).await.is_err() {
        fs::create_dir_all(&subdir)
            .await
            .map_err(|_| ErrorInternalServerError("Failed to create subdirectory"))?;
    }

    let canonical_sub = fs::canonicalize(&subdir)
        .await
        .map_err(|_| ErrorForbidden("Invalid subdirectory"))?;

    if !canonical_sub.starts_with(&canonical_base) || !canonical_sub.is_dir() {
        return Err(ErrorForbidden("Subdirectory escapes base directory"));
    }

    Ok(canonical_sub)
}

/// Synchronous directory resolver for `directory_browser::get_videos_in_dir`.
pub fn resolve_safe_existing_dir_sync(base_dir: &Path, requested: &str) -> std::io::Result<PathBuf> {
    let relative = sanitize_relative_path(requested)
        .map_err(|e| std::io::Error::new(ErrorKind::InvalidInput, e.to_string()))?;
    let canonical_base = std::fs::canonicalize(base_dir)?;
    let canonical_target = std::fs::canonicalize(canonical_base.join(relative))?;

    if !canonical_target.starts_with(&canonical_base) || !canonical_target.is_dir() {
        return Err(std::io::Error::new(
            ErrorKind::PermissionDenied,
            "Access denied",
        ));
    }

    Ok(canonical_target)
}

/// Asynchronously reads and deserializes a JSON file.
///
/// If the file does not exist, returns `Ok(T::default())`.
/// Returns an error string if reading fails or JSON parsing fails.
pub async fn read_json_file<T>(path: &Path) -> Result<T, String>
where
    T: DeserializeOwned + Default,
{
    match fs::read_to_string(path).await {
        Ok(raw_json) => serde_json::from_str(&raw_json)
            .map_err(|e| format!("Failed to parse JSON file {:?}: {e}", path)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(format!("Failed to read JSON file {:?}: {e}", path)),
    }
}

/// Asynchronously serializes data to pretty JSON and atomically writes it to a file
/// via a hidden temporary file in the same directory followed by `fs::rename`.
///
/// Ensures any missing parent directories are created first.
pub async fn write_json_file<T>(path: &Path, data: &T) -> Result<(), String>
where
    T: Serialize + ?Sized,
{
    let json = serde_json::to_string_pretty(data)
        .map_err(|e| format!("Failed to serialize data for {:?}: {e}", path))?;

    let parent_dir = path.parent().filter(|p| !p.as_os_str().is_empty());
    if let Some(dir) = parent_dir {
        fs::create_dir_all(dir)
            .await
            .map_err(|e| format!("Failed to create directory {:?}: {e}", dir))?;
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = ATOMIC_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(".{file_name}.tmp.{pid}.{nanos}.{seq}");
    let temp_path = match parent_dir {
        Some(dir) => dir.join(temp_name),
        None => PathBuf::from(temp_name),
    };

    let write_result: Result<(), std::io::Error> = async {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .await?;
        file.write_all(json.as_bytes()).await?;
        file.flush().await?;

        if let Err(e) = file.sync_all().await {
            if e.kind() != ErrorKind::Unsupported {
                return Err(e);
            }
            log::debug!(
                "sync_all unsupported for {:?} ({e}); continuing without F_FULLFSYNC",
                path
            );
        }

        drop(file);
        fs::rename(&temp_path, path).await?;
        Ok(())
    }
    .await;

    if let Err(e) = write_result {
        let _ = fs::remove_file(&temp_path).await;
        return Err(format!("Failed to write file {:?}: {e}", path));
    }

    Ok(())
}
