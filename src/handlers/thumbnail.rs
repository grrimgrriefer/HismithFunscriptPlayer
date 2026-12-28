// src/handlers/thumbnail.rs

use crate::AppConfig;
use crate::utils;
use actix_files::NamedFile;
use actix_web::{
    Error, HttpRequest, HttpResponse,
    error::{ErrorBadRequest, ErrorForbidden, ErrorInternalServerError, ErrorNotFound},
    web,
};
use log::error;
use once_cell::sync::Lazy;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::fs;
use tokio::sync::{Semaphore, watch};

const MAX_CONCURRENT_FFMPEG: usize = 4;
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(15);

static THUMB_SEMAPHORE: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(MAX_CONCURRENT_FFMPEG));
static IN_FLIGHT_THUMBS: Lazy<Mutex<HashMap<PathBuf, watch::Receiver<Option<bool>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static TMP_THUMB_COUNTER: AtomicU64 = AtomicU64::new(0);

enum GenerationSlot {
    Leader(InFlightGuard),
    Follower(watch::Receiver<Option<bool>>),
}

struct InFlightGuard {
    key: PathBuf,
    tx: watch::Sender<Option<bool>>,
    succeeded: bool,
}

impl InFlightGuard {
    fn mark_success(&mut self) {
        self.succeeded = true;
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        {
            let mut map = IN_FLIGHT_THUMBS.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&self.key);
        }
        let _ = self.tx.send(Some(self.succeeded));
    }
}

fn acquire_generation_slot(thumb_full_path: &Path) -> GenerationSlot {
    let mut map = IN_FLIGHT_THUMBS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(rx) = map.get(thumb_full_path) {
        return GenerationSlot::Follower(rx.clone());
    }

    let (tx, rx) = watch::channel(None);
    map.insert(thumb_full_path.to_path_buf(), rx);
    GenerationSlot::Leader(InFlightGuard {
        key: thumb_full_path.to_path_buf(),
        tx,
        succeeded: false,
    })
}

fn build_temp_thumb_path(thumb_full_path: &Path) -> PathBuf {
    let parent = thumb_full_path.parent();
    let stem = thumb_full_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("thumb");
    let seq = TMP_THUMB_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(".{stem}.tmp.{}.{}.jpg", std::process::id(), seq);

    match parent {
        Some(dir) if !dir.as_os_str().is_empty() => dir.join(temp_name),
        _ => PathBuf::from(temp_name),
    }
}

pub async fn handle_thumbnail(
    config: web::Data<AppConfig>,
    req: HttpRequest,
    path: web::Path<String>,
) -> Result<HttpResponse, Error> {
    let requested = path.into_inner();

    if !requested.ends_with(".jpg") {
        return Err(ErrorBadRequest("Invalid thumbnail format"));
    }
    let video_rel_path = &requested[..requested.len() - 4];

    let sanitized_video_rel = utils::sanitize_relative_path(video_rel_path)?;
    if !utils::is_allowed_video_path(&sanitized_video_rel) {
        return Err(ErrorForbidden("Invalid video file type"));
    }

    let video_root = &config.video_share_path;
    let video_full_path = utils::resolve_safe_existing_path(video_root, video_rel_path).await?;
    if !video_full_path.is_file() {
        return Err(ErrorNotFound("Source video not found"));
    }

    let safe_thumb_root =
        utils::ensure_safe_subdir(&config.funscript_share_path, ".thumbnails").await?;
    let thumb_full_path =
        utils::resolve_safe_path_allow_missing(&safe_thumb_root, &requested).await?;

    if thumb_full_path.is_file() {
        return serve_file(thumb_full_path, &req).await;
    }

    let mut guard = match acquire_generation_slot(&thumb_full_path) {
        GenerationSlot::Follower(mut rx) => {
            let _ = rx.wait_for(|v| v.is_some()).await;
            if thumb_full_path.is_file() {
                return serve_file(thumb_full_path, &req).await;
            }
            return Err(ErrorInternalServerError("Failed to generate thumbnail"));
        }
        GenerationSlot::Leader(guard) => guard,
    };

    if thumb_full_path.is_file() {
        guard.mark_success();
        drop(guard);
        return serve_file(thumb_full_path, &req).await;
    }

    let _permit = THUMB_SEMAPHORE
        .acquire()
        .await
        .map_err(|_| ErrorInternalServerError("Thumbnail worker unavailable"))?;

    if thumb_full_path.is_file() {
        guard.mark_success();
        drop(guard);
        return serve_file(thumb_full_path, &req).await;
    }

    if let Some(parent) = thumb_full_path.parent() {
        fs::create_dir_all(parent).await.map_err(|e| {
            error!("Failed to create thumbnail directory {:?}: {}", parent, e);
            ErrorInternalServerError("Failed to prepare thumbnail storage")
        })?;
    }

    let temp_thumb_path = build_temp_thumb_path(&thumb_full_path);

    let generated = run_ffmpeg_thumbnail("00:00:05", &video_full_path, &temp_thumb_path).await?
        || run_ffmpeg_thumbnail("00:00:00", &video_full_path, &temp_thumb_path).await?;

    if !generated {
        let _ = fs::remove_file(&temp_thumb_path).await;
        return Err(ErrorInternalServerError("Failed to generate thumbnail"));
    }

    if let Err(e) = fs::rename(&temp_thumb_path, &thumb_full_path).await {
        let _ = fs::remove_file(&temp_thumb_path).await;
        error!(
            "Failed to move generated thumbnail {:?} -> {:?}: {}",
            temp_thumb_path, thumb_full_path, e
        );
        return Err(ErrorInternalServerError("Failed to finalize thumbnail"));
    }

    guard.mark_success();
    drop(guard);

    serve_file(thumb_full_path, &req).await
}

async fn run_ffmpeg_thumbnail(
    seek: &str,
    video_path: &Path,
    temp_thumb_path: &Path,
) -> Result<bool, Error> {
    let mut cmd = tokio::process::Command::new("ffmpeg");
    cmd.arg("-ss")
        .arg(seek)
        .arg("-i")
        .arg(video_path)
        .arg("-vframes")
        .arg("1")
        .arg("-vf")
        .arg("scale=-1:400")
        .arg("-y")
        .arg(temp_thumb_path)
        .kill_on_drop(true);

    let output = match tokio::time::timeout(FFMPEG_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            error!("Failed to execute ffmpeg: {}", e);
            let _ = fs::remove_file(temp_thumb_path).await;
            return Err(ErrorInternalServerError("Failed to generate thumbnail"));
        }
        Err(_) => {
            error!("ffmpeg timed out for {:?} (seek {})", video_path, seek);
            let _ = fs::remove_file(temp_thumb_path).await;
            return Ok(false);
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        error!(
            "ffmpeg failed for {:?} (seek {}): {}",
            video_path,
            seek,
            stderr.trim()
        );
        let _ = fs::remove_file(temp_thumb_path).await;
        return Ok(false);
    }

    let is_non_empty = match fs::metadata(temp_thumb_path).await {
        Ok(meta) => meta.is_file() && meta.len() > 0,
        Err(_) => false,
    };
    if !is_non_empty {
        let _ = fs::remove_file(temp_thumb_path).await;
    }

    Ok(is_non_empty)
}

async fn serve_file(path: PathBuf, req: &HttpRequest) -> Result<HttpResponse, Error> {
    let file = NamedFile::open(&path).map_err(|_| ErrorNotFound("File lost"))?;
    Ok(file.into_response(req))
}
