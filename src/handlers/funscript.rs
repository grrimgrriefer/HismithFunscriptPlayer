// src/handlers/funscript.rs

//! Funscript request handler module
//!
//! This module handles requests for funscript files, which contain synchronized motion
//! data for videos. It loads the original funscript via FunscriptRepository and
//! generates real-time intensity data used for device control.

use crate::AppState;
use crate::funscript::{self, structs::FunscriptData};
use crate::funscript_repository::FunscriptRepository;
use actix_web::{HttpResponse, web};
use log::{info, warn};
use serde::Serialize;
use std::collections::HashMap;

#[derive(Serialize, Debug)]
pub struct FunscriptResponse {
    pub original: Option<FunscriptData>,
    pub intensity: Option<FunscriptData>,
    pub peak: f64,
    pub average: f64,
    pub volatility: f64,
    pub duration: u64,
}

pub async fn handle_funscript(
    state: web::Data<AppState>,
    repo: web::Data<FunscriptRepository>,
    path: web::Path<String>,
    query: web::Query<HashMap<String, String>>,
) -> HttpResponse {
    let video_path = path.into_inner();

    let rel_path = match FunscriptRepository::sanitize_video_path(&video_path) {
        Ok(p) => p,
        Err(e) => return e.error_response(),
    };

    let variant = match FunscriptRepository::normalize_variant(
        query.get("variant").map(|s| s.as_str()),
    ) {
        Ok(v) => v,
        Err(_) => return HttpResponse::BadRequest().body("Invalid variant parameter"),
    };

    if query.contains_key("list") {
        let variants = repo.list_variants(&rel_path).await;
        return HttpResponse::Ok().json(serde_json::json!({ "variants": variants }));
    }

    let mut original = match repo.read_funscript(&rel_path, variant.as_deref()).await {
        Ok(data) => data,
        Err(e) => {
            info!(
                "Funscript not found for {} (tried primary and parent): {}",
                video_path, e
            );
            return HttpResponse::NotFound().json(FunscriptResponse {
                original: None,
                intensity: None,
                volatility: f64::NAN,
                peak: f64::NAN,
                average: f64::NAN,
                duration: 0,
            });
        }
    };

    let speed = query.get("speed").map(|s| s.as_str()).unwrap_or("normal");
    if speed == "halfbeat" {
        original.actions = funscript::generation::half_beat_actions(&original.actions);
    } else if speed == "quarterbeat" {
        original.actions = funscript::generation::quarter_beat_actions(&original.actions);
    } else if speed == "doublebeat" {
        original.actions = funscript::generation::double_beat_actions(&original.actions);
    }

    let cal_points = state.get_active_calibration_points();
    let intensity = match generate_intensity(&original, &cal_points) {
        Ok(data) => Some(data),
        Err(e) => {
            warn!("Could not generate intensity for {}: {}", video_path, e);
            None
        }
    };

    let (average, peak) = intensity
        .as_ref()
        .map(|i| funscript::curves::calculate_intensity_stats(&i.actions))
        .unwrap_or((0.0, 0.0));

    let volatility = funscript::volatility::calculate_volatility(&original.actions);
    let duration = original.actions.last().map(|a| a.at / 1000).unwrap_or(0);

    HttpResponse::Ok().json(FunscriptResponse {
        original: Some(original),
        intensity,
        peak,
        average,
        volatility,
        duration,
    })
}

fn generate_intensity(
    original: &FunscriptData,
    cal_points: &[(f64, f64)],
) -> Result<FunscriptData, String> {
    if original.actions.len() < 2 {
        return Err("Funscript has fewer than 2 actions".to_string());
    }

    let actions = original.actions.clone();
    let intensity_actions = funscript::curves::actions_to_intensity_curve(&actions, cal_points);

    if intensity_actions.is_empty() {
        return Err(
            "Could not generate intensity curve. \
             The funscript may not be a binary (0/100) script or has insufficient data."
                .to_string(),
        );
    }

    Ok(FunscriptData {
        actions: intensity_actions,
        ..Default::default()
    })
}
