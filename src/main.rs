// src/main.rs

//! Main entry point for the Video Player web server.
//!
//! Loads .env and initializes logging. Spawns background tasks for:
//! - funscript cache initialization via FunscriptRepository
//! - Intiface initialization via device::device_manager::initialize()
//!
//! Configures Actix HTTP server with logging. Bind address is
//! controlled by HOST_IP and SERVER_PORT environment variables.

use actix_web::{App, HttpServer, middleware::Logger, web};
use env_logger::Env;
use hismith_player_site::{
    AppConfig,
    AppState,
    device::device_manager,
    funscript_repository::FunscriptRepository,
    handlers::video_stats::{self, StatsQueue},
    routes,
};
use log::{error, info};
use tokio::sync::mpsc;

#[actix_web::main]
async fn main() -> std::io::Result<()> {
    dotenvy::dotenv().ok();
    env_logger::init_from_env(Env::default().default_filter_or("info"));

    let config = AppConfig::from_env().expect("Failed to load application configuration");

    let funscript_repo = FunscriptRepository::new(
        config.video_share_path.clone(),
        config.funscript_share_path.clone(),
    );

    info!("Starting background cache");
    let repo_for_cache = funscript_repo.clone();
    tokio::spawn(async move {
        match repo_for_cache.get_cache_strict().await {
            Ok(_) => info!("Funscript cache ready"),
            Err(e) => error!("Funscript cache error: {}", e),
        }
    });

    info!("Starting intiface initialization...");
    let intiface_url = config.intiface_server_url.clone();
    tokio::spawn(async move {
        if let Err(e) = device_manager::initialize(&intiface_url).await {
            error!("Intiface initialization error: {}", e);
        } else {
            info!("Intiface initialization completed");
        }
    });

    let bind_address = config.bind_address();
    let config_data = web::Data::new(config);
    let app_state = web::Data::new(AppState::new());
    let repo_data = web::Data::new(funscript_repo);

    info!("Starting stats worker...");
    let (stats_tx, stats_rx) = mpsc::channel(256);
    let stats_queue = web::Data::new(StatsQueue::new(stats_tx));
    let stats_base = config_data.funscript_share_path.clone();
    tokio::spawn(async move {
        video_stats::run_stats_worker(stats_base, stats_rx).await;
    });

    info!("Starting HTTP server on {}...", bind_address);
    HttpServer::new(move || {
        App::new()
            .app_data(config_data.clone())
            .app_data(app_state.clone())
            .app_data(repo_data.clone())
            .app_data(stats_queue.clone())
            .wrap(Logger::default())
            .configure(routes::setup_routes)
    })
    .bind(&bind_address)?
    .run()
    .await
}
