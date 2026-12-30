// src/handlers/video_stats.rs

use crate::{AppConfig, utils};
use actix_web::{HttpResponse, Responder, web};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::{mpsc, oneshot};

const VIDEO_STATS_FILE: &str = ".video_stats.json";

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct VideoUserStats {
    #[serde(default)]
    pub views: u32,
    #[serde(default, alias = "liked", deserialize_with = "deserialize_likes")]
    pub likes: u32,
    #[serde(default)]
    pub last_watched: Option<u64>,
    #[serde(default, skip_serializing_if = "VideoTags::is_empty")]
    pub tags: VideoTags,
}

fn deserialize_likes<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    use serde::de;
    struct LikesVisitor;
    impl<'de> de::Visitor<'de> for LikesVisitor {
        type Value = u32;
        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("a u32 or boolean for likes")
        }
        fn visit_u64<E>(self, v: u64) -> Result<u32, E> {
            Ok(v as u32)
        }
        fn visit_i64<E>(self, v: i64) -> Result<u32, E> {
            Ok(v.max(0) as u32)
        }
        fn visit_bool<E>(self, v: bool) -> Result<u32, E> {
            Ok(if v { 1 } else { 0 })
        }
    }
    deserializer.deserialize_any(LikesVisitor)
}

pub type VideoStatsMap = HashMap<String, VideoUserStats>;

pub enum StatsCommand {
    RecordView {
        path: String,
        responder: oneshot::Sender<Result<VideoUserStats, String>>,
    },
    RecordLike {
        path: String,
        responder: oneshot::Sender<Result<VideoUserStats, String>>,
    },
    RecordUnlike {
        path: String,
        responder: oneshot::Sender<Result<VideoUserStats, String>>,
    },
    SetTags {
        path: String,
        tags: VideoTags,
        responder: oneshot::Sender<Result<VideoUserStats, String>>,
    },
    GetVideoStats {
        path: String,
        responder: oneshot::Sender<VideoUserStats>,
    },
    GetStats {
        responder: oneshot::Sender<VideoStatsMap>,
    },
}

#[derive(Clone)]
pub struct StatsQueue {
    sender: mpsc::Sender<StatsCommand>,
}

impl StatsQueue {
    pub fn new(sender: mpsc::Sender<StatsCommand>) -> Self {
        Self { sender }
    }

    pub async fn record_view(&self, path: String) -> Result<VideoUserStats, String> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(StatsCommand::RecordView { path, responder: tx })
            .await
            .map_err(|_| "Stats worker disconnected".to_string())?;
        rx.await
            .map_err(|_| "Failed to receive worker response".to_string())?
    }

    pub async fn record_like(&self, path: String) -> Result<VideoUserStats, String> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(StatsCommand::RecordLike { path, responder: tx })
            .await
            .map_err(|_| "Stats worker disconnected".to_string())?;
        rx.await
            .map_err(|_| "Failed to receive worker response".to_string())?
    }

    pub async fn record_unlike(&self, path: String) -> Result<VideoUserStats, String> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(StatsCommand::RecordUnlike { path, responder: tx })
            .await
            .map_err(|_| "Stats worker disconnected".to_string())?;
        rx.await
            .map_err(|_| "Failed to receive worker response".to_string())?
    }

    pub async fn set_tags(&self, path: String, tags: VideoTags) -> Result<VideoUserStats, String> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(StatsCommand::SetTags {
                path,
                tags,
                responder: tx,
            })
            .await
            .map_err(|_| "Stats worker disconnected".to_string())?;
        rx.await
            .map_err(|_| "Failed to receive worker response".to_string())?
    }

    pub async fn get_video_stats(&self, path: String) -> Result<VideoUserStats, &'static str> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(StatsCommand::GetVideoStats {
                path,
                responder: tx,
            })
            .await
            .map_err(|_| "Stats worker disconnected")?;
        rx.await.map_err(|_| "Failed to receive worker response")
    }

    pub async fn get_stats(&self) -> Result<VideoStatsMap, &'static str> {
        let (tx, rx) = oneshot::channel();
        self.sender
            .send(StatsCommand::GetStats { responder: tx })
            .await
            .map_err(|_| "Stats worker disconnected")?;
        rx.await.map_err(|_| "Failed to receive worker response")
    }
}

fn restore_entry(stats: &mut VideoStatsMap, path: String, prev: Option<VideoUserStats>) {
    match prev {
        Some(old) => {
            stats.insert(path, old);
        }
        None => {
            stats.remove(&path);
        }
    }
}

pub async fn run_stats_worker(
    base_dir: PathBuf,
    mut receiver: mpsc::Receiver<StatsCommand>,
) {
    let mut stats = read_video_stats(&base_dir).await;

    while let Some(cmd) = receiver.recv().await {
        match cmd {
            StatsCommand::RecordView { path, responder } => {
                let prev = stats.get(&path).cloned();
                let updated = {
                    let entry = stats.entry(path.clone()).or_default();
                    entry.views += 1;
                    entry.last_watched = Some(
                        SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .unwrap_or_default()
                            .as_secs(),
                    );
                    entry.clone()
                };

                let result = match write_video_stats(&base_dir, &stats).await {
                    Ok(()) => Ok(updated),
                    Err(e) => {
                        log::error!("Failed to persist stats: {e}");
                        restore_entry(&mut stats, path, prev);
                        Err(e)
                    }
                };
                let _ = responder.send(result);
            }
            StatsCommand::RecordLike { path, responder } => {
                let prev = stats.get(&path).cloned();
                let updated = {
                    let entry = stats.entry(path.clone()).or_default();
                    entry.likes += 1;
                    entry.clone()
                };

                let result = match write_video_stats(&base_dir, &stats).await {
                    Ok(()) => Ok(updated),
                    Err(e) => {
                        log::error!("Failed to persist stats: {e}");
                        restore_entry(&mut stats, path, prev);
                        Err(e)
                    }
                };
                let _ = responder.send(result);
            }
            StatsCommand::RecordUnlike { path, responder } => {
                let result = if let Some(prev) = stats.get(&path).cloned() {
                    if prev.likes == 0 {
                        Ok(prev)
                    } else {
                        let updated = {
                            let entry = stats.get_mut(&path).unwrap();
                            entry.likes = entry.likes.saturating_sub(1);
                            entry.clone()
                        };

                        match write_video_stats(&base_dir, &stats).await {
                            Ok(()) => Ok(updated),
                            Err(e) => {
                                log::error!("Failed to persist stats: {e}");
                                restore_entry(&mut stats, path, Some(prev));
                                Err(e)
                            }
                        }
                    }
                } else {
                    Ok(VideoUserStats::default())
                };
                let _ = responder.send(result);
            }
            StatsCommand::SetTags {
                path,
                tags,
                responder,
            } => {
                let prev = stats.get(&path).cloned();
                let updated = {
                    let entry = stats.entry(path.clone()).or_default();
                    entry.tags = tags;
                    entry.clone()
                };

                let result = match write_video_stats(&base_dir, &stats).await {
                    Ok(()) => Ok(updated),
                    Err(e) => {
                        log::error!("Failed to persist stats: {e}");
                        restore_entry(&mut stats, path, prev);
                        Err(e)
                    }
                };
                let _ = responder.send(result);
            }
            StatsCommand::GetVideoStats { path, responder } => {
                let entry = stats.get(&path).cloned().unwrap_or_default();
                let _ = responder.send(entry);
            }
            StatsCommand::GetStats { responder } => {
                let _ = responder.send(stats.clone());
            }
        }
    }
}

fn stats_file_path(base_dir: &Path) -> PathBuf {
    base_dir.join(VIDEO_STATS_FILE)
}

pub async fn read_video_stats(base_dir: &Path) -> VideoStatsMap {
    let path = stats_file_path(base_dir);
    match utils::read_json_file::<VideoStatsMap>(&path).await {
        Ok(stats) => stats,
        Err(e) => {
            log::warn!("Failed to read video stats file {:?}: {}", path, e);
            HashMap::new()
        }
    }
}

async fn write_video_stats(base_dir: &Path, stats: &VideoStatsMap) -> Result<(), String> {
    utils::write_json_file(&stats_file_path(base_dir), stats).await
}

async fn validate_video_path(
    video_share_path: &Path,
    raw_path: &str,
) -> Result<String, HttpResponse> {
    let (relative, _) = utils::resolve_existing_video_path(video_share_path, raw_path)
        .await
        .map_err(|e| e.error_response())?;

    let normalized_rel = relative
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/");

    Ok(normalized_rel)
}

#[derive(Deserialize)]
pub struct VideoActionPayload {
    pub video_path: String,
}

#[derive(Deserialize)]
pub struct VideoQuery {
    pub video: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct VideoTags {
    #[serde(default)]
    pub female: bool,
    #[serde(default)]
    pub male: bool,
    #[serde(default)]
    pub trans: bool,
    #[serde(default)]
    pub female_male: bool,
    #[serde(default)]
    pub male_trans: bool,
    #[serde(default)]
    pub female_trans: bool,
}

impl VideoTags {
    pub fn is_empty(&self) -> bool {
        !self.female
            && !self.male
            && !self.trans
            && !self.female_male
            && !self.male_trans
            && !self.female_trans
    }
}

pub async fn get_stats(queue: web::Data<StatsQueue>) -> impl Responder {
    match queue.get_stats().await {
        Ok(stats) => HttpResponse::Ok().json(stats),
        Err(e) => {
            log::error!("Failed to get video stats: {}", e);
            HttpResponse::InternalServerError().body("Failed to load video stats")
        }
    }
}

pub async fn record_view(
    config: web::Data<AppConfig>,
    queue: web::Data<StatsQueue>,
    payload: web::Json<VideoActionPayload>,
) -> impl Responder {
    let path = match validate_video_path(&config.video_share_path, &payload.video_path).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    match queue.record_view(path).await {
        Ok(entry) => HttpResponse::Ok().json(entry),
        Err(e) => {
            log::error!("Failed to record view stats: {}", e);
            HttpResponse::InternalServerError().body("Failed to persist video stats")
        }
    }
}

pub async fn record_like(
    config: web::Data<AppConfig>,
    queue: web::Data<StatsQueue>,
    payload: web::Json<VideoActionPayload>,
) -> impl Responder {
    let path = match validate_video_path(&config.video_share_path, &payload.video_path).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    match queue.record_like(path).await {
        Ok(entry) => HttpResponse::Ok().json(entry),
        Err(e) => {
            log::error!("Failed to record like stats: {}", e);
            HttpResponse::InternalServerError().body("Failed to persist video stats")
        }
    }
}

pub async fn record_unlike(
    config: web::Data<AppConfig>,
    queue: web::Data<StatsQueue>,
    payload: web::Json<VideoActionPayload>,
) -> impl Responder {
    let path = match validate_video_path(&config.video_share_path, &payload.video_path).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    match queue.record_unlike(path).await {
        Ok(entry) => HttpResponse::Ok().json(entry),
        Err(e) => {
            log::error!("Failed to record unlike stats: {}", e);
            HttpResponse::InternalServerError().body("Failed to persist video stats")
        }
    }
}

pub async fn get_video_tags(
    config: web::Data<AppConfig>,
    queue: web::Data<StatsQueue>,
    query: web::Query<VideoQuery>,
) -> impl Responder {
    let path = match validate_video_path(&config.video_share_path, &query.video).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    match queue.get_video_stats(path).await {
        Ok(entry) => HttpResponse::Ok().json(entry.tags),
        Err(e) => {
            log::error!("Failed to get video tags: {}", e);
            HttpResponse::InternalServerError().body("Failed to load video tags")
        }
    }
}

#[derive(Deserialize)]
pub struct SetVideoTagsPayload {
    pub video_path: String,
    #[serde(default)]
    pub female: bool,
    #[serde(default)]
    pub male: bool,
    #[serde(default)]
    pub trans: bool,
    #[serde(default)]
    pub female_male: bool,
    #[serde(default)]
    pub male_trans: bool,
    #[serde(default)]
    pub female_trans: bool,
}

pub async fn set_video_tags(
    config: web::Data<AppConfig>,
    queue: web::Data<StatsQueue>,
    payload: web::Json<SetVideoTagsPayload>,
) -> impl Responder {
    let path = match validate_video_path(&config.video_share_path, &payload.video_path).await {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let tags = VideoTags {
        female: payload.female,
        male: payload.male,
        trans: payload.trans,
        female_male: payload.female_male,
        male_trans: payload.male_trans,
        female_trans: payload.female_trans,
    };

    match queue.set_tags(path, tags).await {
        Ok(entry) => HttpResponse::Ok().json(entry),
        Err(e) => {
            log::error!("Failed to save video tags: {}", e);
            HttpResponse::InternalServerError().body("Failed to persist video tags")
        }
    }
}
