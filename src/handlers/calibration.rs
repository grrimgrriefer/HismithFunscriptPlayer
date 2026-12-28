// src/handlers/calibration.rs

//! Calibration profile and BPM mapping handler module
//!
//! This module exposes API endpoints for managing device calibration profiles
//! and redirects requests for the calibration page to the in-app modal overlay.
//! Profiles are stored as a JSON file (.calibration_profiles.json) under
//! FUNSCRIPT_SHARE_PATH and map named profiles to per-range intensity actual
//! measured BPMs.

use crate::{AppConfig, AppState, utils};
use actix_files::NamedFile;
use actix_web::{Error, http::header, HttpResponse, Responder, web};
use log::{error, info};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::{Path, PathBuf}};

type ProfileBpms = HashMap<String, f64>;
pub type CalibrationProfiles = HashMap<String, ProfileBpms>;

const CALIBRATION_FILE_NAME: &str = ".calibration_profiles.json";

#[derive(Deserialize, Serialize)]
pub struct SaveProfilePayload {
    pub name: String,
    pub bpms: ProfileBpms,
}

fn profile_store_path(base_dir: &Path) -> PathBuf {
    base_dir.join(CALIBRATION_FILE_NAME)
}

async fn read_profiles_file(base_dir: &Path) -> Result<CalibrationProfiles, String> {
    utils::read_json_file(&profile_store_path(base_dir)).await
}

async fn write_profiles_file(base_dir: &Path, profiles: &CalibrationProfiles) -> Result<(), String> {
    utils::write_json_file(&profile_store_path(base_dir), profiles).await
}

pub async fn handle_calibration_page() -> impl Responder {
    HttpResponse::Found()
        .insert_header((header::LOCATION, "/site/?calibration=1"))
        .finish()
}

/// Serves the dedicated mobile calibration page (static HTML).
pub async fn handle_mobile_calibration_page() -> Result<impl Responder, Error> {
    Ok(NamedFile::open("./static/calibration_mobile.html")?
        .customize()
        .insert_header(("Cache-Control", "no-cache")))
}

#[derive(Serialize)]
pub struct BpmMappingResponse {
    pub points: Vec<crate::funscript::structs::BpmIntensityPoint>,
    pub lut: HashMap<String, f64>,
}

pub async fn get_bpm_mapping() -> impl Responder {
    let points = crate::funscript::curves::get_bpm_intensity_mapping();
    let mut lut = HashMap::new();
    for i in 0..=100 {
        let bpm = crate::funscript::curves::intensity_to_bpm(i as f64);
        lut.insert(i.to_string(), bpm);
    }
    HttpResponse::Ok().json(BpmMappingResponse { points, lut })
}

pub async fn get_profiles(config: web::Data<AppConfig>) -> impl Responder {
    match read_profiles_file(&config.funscript_share_path).await {
        Ok(profiles) => HttpResponse::Ok().json(profiles),
        Err(e) => {
            error!("Failed to load calibration profiles: {e}");
            HttpResponse::InternalServerError().body("Failed to load calibration profiles")
        }
    }
}

pub async fn save_profile(
    config: web::Data<AppConfig>,
    payload: web::Json<SaveProfilePayload>,
) -> impl Responder {
    let profile_name = payload.name.trim();
    if profile_name.is_empty() {
        return HttpResponse::BadRequest().body("Profile name cannot be empty");
    }

    let mut profiles = match read_profiles_file(&config.funscript_share_path).await {
        Ok(p) => p,
        Err(e) => {
            error!("Failed to load existing calibration profiles before save: {e}");
            return HttpResponse::InternalServerError().body("Failed to save calibration profile");
        }
    };

    profiles.insert(profile_name.to_string(), payload.bpms.clone());

    match write_profiles_file(&config.funscript_share_path, &profiles).await {
        Ok(()) => {
            info!("Saved calibration profile: {profile_name}");
            HttpResponse::Ok().json(serde_json::json!({ "ok": true }))
        }
        Err(e) => {
            error!("Failed to save calibration profile {profile_name}: {e}");
            HttpResponse::InternalServerError().body("Failed to save calibration profile")
        }
    }
}

#[derive(Deserialize)]
pub struct SetActiveProfilePayload {
    pub bpms: HashMap<String, f64>,
}

pub async fn set_active_profile(
    state: web::Data<AppState>,
    payload: web::Json<SetActiveProfilePayload>,
) -> impl Responder {
    let mut raw_points: Vec<(f64, f64)> = payload
        .bpms
        .iter()
        .filter_map(|(preset_str, &bpm_val)| {
            let preset_intensity = preset_str.parse::<f64>().ok()?;
            if preset_intensity.is_finite()
                && preset_intensity > 0.0
                && bpm_val.is_finite()
                && bpm_val > 0.0
            {
                Some((bpm_val, preset_intensity))
            } else {
                None
            }
        })
        .collect();

    // Sort by preset intensity (e.g. 10, 20, 30, 40, 50) rather than measured BPM
    raw_points.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));

    // Enforce strictly increasing BPMs so interpolation never goes backward or divides by zero
    let mut points = vec![(0.0, 0.0)];
    let mut prev_bpm = 0.0_f64;
    for (bpm, intensity) in raw_points {
        let clamped_bpm = if bpm <= prev_bpm { prev_bpm + 1.0 } else { bpm };
        points.push((clamped_bpm, intensity));
        prev_bpm = clamped_bpm;
    }

    state.set_active_calibration_points(points);

    HttpResponse::Ok().json(serde_json::json!({ "ok": true }))
}

#[derive(Deserialize)]
pub struct SetMaxLimitPayload {
    pub max_intensity_limit: f64,
}

pub async fn get_max_intensity_limit() -> impl Responder {
    let limit = crate::device::device_manager::get_max_intensity_limit();
    let limit_percent = (limit * 100.0).round();
    HttpResponse::Ok().json(serde_json::json!({
        "max_intensity_limit": limit_percent
    }))
}

pub async fn set_max_intensity_limit(payload: web::Json<SetMaxLimitPayload>) -> impl Responder {
    let normalized_limit = (payload.max_intensity_limit / 100.0).clamp(0.0, 1.0);
    crate::device::device_manager::set_max_intensity_limit(normalized_limit);
    HttpResponse::Ok().json(serde_json::json!({ "ok": true }))
}
