// src/handlers/editor.rs

//! Funscript editor handler module
//!
//! Serves the in-browser funscript editor page and handles saving edited
//! funscript data via FunscriptRepository.

use crate::AppState;
use crate::funscript::{self, structs::FunscriptData};
use crate::funscript_repository::{FunscriptRepository, SaveFunscriptError};
use crate::utils;
use actix_files::NamedFile;
use actix_web::{Error, HttpResponse, Responder, web};
use serde::Deserialize;

/// Serve the in-browser funscript editor page (static HTML).
pub async fn handle_editor_page() -> Result<impl Responder, Error> {
    Ok(NamedFile::open("./static/editor.html")?
        .customize()
        .insert_header(("Cache-Control", "no-cache")))
}

#[derive(Deserialize)]
pub struct CalculateDraftIntensityPayload {
    pub taps: Vec<u64>,
}

/// Provide intensity values for the 'draft' funscript the user is authoring in the editor page.
pub async fn calculate_draft_intensity(
    state: web::Data<AppState>,
    payload: web::Json<CalculateDraftIntensityPayload>,
) -> impl Responder {
    let taps = payload.into_inner().taps;
    let actions = funscript::generation::generate_funscript_actions_from_taps(&taps);

    if taps.len() < 2 {
        return HttpResponse::Ok().json(serde_json::json!({
            "peak": 0.0,
            "average": 0.0,
            "volatility": 0.0,
            "sections": [],
            "actions": actions
        }));
    }

    let cal_points = state.get_active_calibration_points();
    let intensity_curve = funscript::curves::actions_to_intensity_curve(&actions, &cal_points);
    let (average, peak) = funscript::curves::calculate_intensity_stats(&intensity_curve);
    let (volatility, sections) =
        funscript::volatility::calculate_volatility_with_sections(&actions);

    HttpResponse::Ok().json(serde_json::json!({
        "peak": peak,
        "average": average,
        "volatility": volatility,
        "sections": sections,
        "actions": actions
    }))
}

#[derive(Deserialize, Debug)]
pub struct SaveFunscriptPayload {
    pub video_path: String,
    pub taps: Vec<u64>,
    pub variant: Option<String>,
}

pub async fn save_funscript(
    repo: web::Data<FunscriptRepository>,
    payload: web::Json<SaveFunscriptPayload>,
) -> impl Responder {
    let request = payload.into_inner();

    let (relative_video_path, _) =
        match utils::resolve_existing_video_path(repo.video_base(), &request.video_path).await {
            Ok(paths) => paths,
            Err(e) => {
                log::warn!("Rejected video path '{}': {}", request.video_path, e);
                let status = e.as_response_error().status_code();
                return HttpResponse::build(status).json(e.to_string());
            }
        };

    let variant = match FunscriptRepository::normalize_variant(request.variant.as_deref()) {
        Ok(v) => v,
        Err(msg) => return HttpResponse::BadRequest().json(msg),
    };

    let actions = funscript::generation::generate_funscript_actions_from_taps(&request.taps);
    let funscript_data = FunscriptData {
        actions,
        ..Default::default()
    };

    match repo
        .save_funscript(&relative_video_path, variant.as_deref(), &funscript_data)
        .await
    {
        Ok(output_path) => {
            log::info!("Saved funscript to {:?}", output_path);
            HttpResponse::Ok().json("Funscript saved successfully.")
        }
        Err(SaveFunscriptError::Forbidden(msg)) => {
            log::warn!("Rejected unsafe funscript output path: {}", msg);
            HttpResponse::Forbidden().json("Invalid output path.")
        }
        Err(SaveFunscriptError::Internal(msg)) => {
            log::error!("Failed to save funscript: {}", msg);
            HttpResponse::InternalServerError().json("Failed to save funscript file.")
        }
    }
}
