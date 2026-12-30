// src/routes.rs

//! Route configuration for the Video Player web server.
//!
//! Registers endpoints used by the frontend and API:
//! - / -> redirects to /site/
//! - /ws -> WebSocket handshake to client_socket::handle_ws_start
//! - /api/* -> REST API endpoints (directory-tree, funscripts, calibration, stats,
//!   recommendations) with Cache-Control: no-store and same-origin enforcement on mutations
//! - /site/* -> UI pages and static assets; /site/funscripts/* applies
//!   Cache-Control: no-store and /site/static serves files from ./static with
//!   Cache-Control: no-cache applied.

use crate::{
    client_socket,
    handlers::{
        analysis, calibration, editor, funscript, index, recommendations, thumbnail, video,
        video_stats,
    },
    utils,
};
use actix_files::Files;
use actix_web::{
    Error, HttpResponse, Responder,
    body::EitherBody,
    dev::{Service, ServiceRequest, ServiceResponse, Transform, forward_ready},
    http::{Method, header},
    middleware::DefaultHeaders,
    web,
};
use futures::future::{LocalBoxFuture, Ready, ok};
use log::warn;

struct SameOriginMutation;

impl<S, B> Transform<S, ServiceRequest> for SameOriginMutation
where
    S: Service<ServiceRequest, Response = ServiceResponse<B>, Error = Error> + 'static,
    S::Future: 'static,
    B: 'static,
{
    type Response = ServiceResponse<EitherBody<B>>;
    type Error = Error;
    type InitError = ();
    type Transform = SameOriginMutationMiddleware<S>;
    type Future = Ready<Result<Self::Transform, Self::InitError>>;

    fn new_transform(&self, service: S) -> Self::Future {
        ok(SameOriginMutationMiddleware { service })
    }
}

struct SameOriginMutationMiddleware<S> {
    service: S,
}

impl<S, B> Service<ServiceRequest> for SameOriginMutationMiddleware<S>
where
    S: Service<ServiceRequest, Response = ServiceResponse<B>, Error = Error> + 'static,
    S::Future: 'static,
    B: 'static,
{
    type Response = ServiceResponse<EitherBody<B>>;
    type Error = Error;
    type Future = LocalBoxFuture<'static, Result<Self::Response, Self::Error>>;

    forward_ready!(service);

    fn call(&self, req: ServiceRequest) -> Self::Future {
        let method = req.method().clone();
        let is_mutating = matches!(
            method,
            Method::POST | Method::PUT | Method::DELETE | Method::PATCH
        );

        if is_mutating && !utils::is_valid_same_origin(req.request()) {
            warn!(
                "Rejected {} {} with invalid/missing Origin: {:?}",
                method,
                req.path(),
                req.headers().get(header::ORIGIN)
            );
            let resp = HttpResponse::Forbidden()
                .body("Forbidden origin")
                .map_into_right_body();
            return Box::pin(ok(req.into_response(resp)));
        }

        let fut = self.service.call(req);
        Box::pin(async move {
            let res = fut.await?;
            Ok(res.map_into_left_body())
        })
    }
}

async fn redirect_to_site() -> impl Responder {
    HttpResponse::Found()
        .insert_header((header::LOCATION, "/site/"))
        .finish()
}

pub fn setup_routes(cfg: &mut web::ServiceConfig) {
    cfg.route("/", web::get().to(redirect_to_site))
        .service(web::resource("/ws").route(web::get().to(client_socket::handle_ws_start)))
        .service(
            web::scope("/api")
                .wrap(DefaultHeaders::new().add((header::CACHE_CONTROL, "no-store")))
                .wrap(SameOriginMutation)
                .route("/directory-tree", web::get().to(index::get_directory_tree))
                .route("/funscripts", web::post().to(editor::save_funscript))
                .route("/funscripts/calculate-draft-intensity", web::post().to(editor::calculate_draft_intensity))
                .route("/calibration-mapping", web::get().to(calibration::get_bpm_mapping))
                .route("/calibration-profiles", web::get().to(calibration::get_profiles))
                .route("/calibration-profiles", web::post().to(calibration::save_profile))
                .route("/calibration-activate", web::post().to(calibration::set_active_profile))
                .route("/max-intensity-limit", web::get().to(calibration::get_max_intensity_limit))
                .route("/max-intensity-limit", web::post().to(calibration::set_max_intensity_limit))
                .route("/recommendations/next", web::get().to(recommendations::get_next_recommendations))
                .route("/recommendations/folder-start", web::get().to(recommendations::get_folder_start_recommendations))
                .route("/video-stats", web::get().to(video_stats::get_stats))
                .route("/video-stats/view", web::post().to(video_stats::record_view))
                .route("/video-stats/like", web::post().to(video_stats::record_like))
                .route("/video-stats/unlike", web::post().to(video_stats::record_unlike))
                .route("/video-stats/tags", web::get().to(video_stats::get_video_tags))
                .route("/video-stats/tags", web::post().to(video_stats::set_video_tags))
        )
        .service(
            web::scope("/site")
                .route("/", web::get().to(index::handle_index))
                .route("/analysis/durations", web::get().to(analysis::handle_check_durations))
                .route("/editor", web::get().to(editor::handle_editor_page))
                .route("/calibration", web::get().to(calibration::handle_calibration_page))
                .route("/calibration/mobile", web::get().to(calibration::handle_mobile_calibration_page))
                .route("/video/{filename:.*}", web::get().to(video::handle_video))
                .service(
                    web::resource("/funscripts/{filename:.*}")
                        .wrap(DefaultHeaders::new().add((header::CACHE_CONTROL, "no-store")))
                        .route(web::get().to(funscript::handle_funscript)),
                )
                .route("/thumbnails/{filename:.*}", web::get().to(thumbnail::handle_thumbnail))
                .service(
                    web::scope("/static")
                        .wrap(DefaultHeaders::new().add(("Cache-Control", "no-cache")))
                        .default_service(
                            Files::new("", "./static")
                                .use_last_modified(true)
                                .prefer_utf8(true),
                        ),
                ),
        );
}
