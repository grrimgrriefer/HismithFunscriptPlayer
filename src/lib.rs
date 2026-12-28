// src/lib.rs

//! # Interactive Video Player
//!
//! A web application that provides synchronized video playback with hardware control
//! through funscript files. Features include:
//!
//! - Video streaming and playback
//! - Funscript parsing and processing
//! - Real-time hardware synchronization
//! - Interactive UI controls
//!
//! ## Architecture
//!
//! The application is split into several modules:
//!
//! - `routes`: HTTP routing configuration
//! - `handlers`: Request handlers for videos and funscripts
//! - `directory_browser`: File system navigation
//! - `funscript_repository`: Centralized funscript path resolution, variant matching, and caching
//! - `client_socket`: WebSocket handler for device communication
//! - `funscript`: Mathematical funscript parsing, curve processing, and volatility calculations
//! - `device`: Hardware device manager and control loop

use std::sync::RwLock;

pub mod routes;
pub mod handlers {
    pub mod analysis;
    pub mod calibration;
    pub mod editor;
    pub mod funscript;
    pub mod index;
    pub mod recommendations;
    pub mod thumbnail;
    pub mod video;
    pub mod video_stats;
}

pub mod config;
pub use config::AppConfig;

pub mod directory_browser;
pub mod funscript_repository;
pub mod funscripts_cache;
pub mod client_socket;
pub mod utils;

pub mod device {
    pub mod device_manager;
}

pub mod funscript {
    pub mod curves;
    pub mod generation;
    pub mod structs;
    pub mod volatility;
}

/// Shared application state managed by Actix (`web::Data<AppState>`).
pub struct AppState {
    active_calibration_points: RwLock<Vec<(f64, f64)>>, // [(bpm, intensity)]
}

impl AppState {
    pub fn new() -> Self {
        Self {
            active_calibration_points: RwLock::new(vec![(0.0, 0.0)]),
        }
    }

    pub fn set_active_calibration_points(&self, points: Vec<(f64, f64)>) {
        let mut guard = self
            .active_calibration_points
            .write()
            .unwrap_or_else(|e| e.into_inner());
        *guard = points;
    }

    pub fn get_active_calibration_points(&self) -> Vec<(f64, f64)> {
        self.active_calibration_points
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}
