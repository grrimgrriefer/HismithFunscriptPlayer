// src/client_socket.rs

//! WebSocket handler that forwards hardware requests (o, v) from the client (/ws endpoint) to the device manager.

use crate::device::device_manager;
use crate::utils;

use actix_web::{Error, HttpRequest, HttpResponse, http::header, web};
use actix_ws::Message;
use futures::StreamExt;
use log::{debug, error, info, warn};
use serde::Deserialize;
use std::time::Duration;
use tokio::time::{self, Instant};

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(5);
const CLIENT_TIMEOUT: Duration = Duration::from_secs(15);
const CONFLICT_NOTICE_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Deserialize)]
struct ControlCommand {
    o: Option<f64>,
    v: Option<f64>,
}

struct SessionGuard(u64);

impl Drop for SessionGuard {
    fn drop(&mut self) {
        device_manager::release_session(self.0);
    }
}

pub async fn handle_ws_start(
    req: HttpRequest,
    stream: web::Payload,
) -> Result<HttpResponse, Error> {
    if !utils::is_valid_same_origin(&req) {
        warn!(
            "Rejected WebSocket connection with invalid origin: {:?}",
            req.headers().get(header::ORIGIN)
        );
        return Ok(HttpResponse::Forbidden().body("Forbidden origin"));
    }

    let addr = req
        .peer_addr()
        .map(|addr| addr.to_string())
        .unwrap_or_else(|| String::from("unknown"));
    let session_id = device_manager::register_session();
    info!(
        "WebSocket connection attempt from {} (session {})",
        addr, session_id
    );

    let (response, mut session, mut msg_stream) = actix_ws::handle(&req, stream)?;
    info!(
        "WebSocket connection established with {} (session {})",
        addr, session_id
    );

    actix_web::rt::spawn(async move {
        let _guard = SessionGuard(session_id);
        let mut last_activity = Instant::now();
        let mut last_conflict_notice: Option<Instant> = None;
        let mut heartbeat = time::interval(HEARTBEAT_INTERVAL);
        heartbeat.set_missed_tick_behavior(time::MissedTickBehavior::Delay);

        loop {
            tokio::select! {
                msg_opt = msg_stream.next() => {
                    let Some(msg_res) = msg_opt else {
                        break;
                    };

                    let msg = match msg_res {
                        Ok(m) => m,
                        Err(e) => {
                            warn!(
                                "WebSocket read error for {} (session {}): {}",
                                addr, session_id, e
                            );
                            break;
                        }
                    };

                    last_activity = Instant::now();

                    match msg {
                        Message::Text(text) => match serde_json::from_str::<ControlCommand>(&text) {
                            Ok(cmd) => {
                                if let Err(owner_id) = device_manager::apply_session_command(
                                    session_id,
                                    cmd.o,
                                    cmd.v,
                                ) {
                                    let should_notify = last_conflict_notice
                                        .map(|t| t.elapsed() >= CONFLICT_NOTICE_INTERVAL)
                                        .unwrap_or(true);
                                    if should_notify {
                                        last_conflict_notice = Some(Instant::now());
                                        let _ = session
                                            .text(
                                                serde_json::json!({
                                                    "type": "session_rejected",
                                                    "error": "Device is currently controlled by another active session",
                                                    "owner_session": owner_id
                                                })
                                                .to_string(),
                                            )
                                            .await;
                                    }
                                }
                            }
                            Err(e) => {
                                error!("Invalid JSON command: {}", e);
                                let _ = session
                                    .text(
                                        serde_json::json!({ "error": format!("invalid JSON: {}", e) })
                                            .to_string(),
                                    )
                                    .await;
                            }
                        },
                        Message::Ping(bytes) => {
                            debug!("Received ping");
                            if session.pong(&bytes).await.is_err() {
                                break;
                            }
                        }
                        Message::Pong(_) => {
                            debug!("Received pong from {}", addr);
                        }
                        Message::Close(reason) => {
                            info!("Received close message: {:?}", reason);
                            let _ = session.close(reason).await;
                            break;
                        }
                        Message::Binary(bin) => {
                            error!("Unexpected binary message of {} bytes", bin.len());
                            let _ = session
                                .text(
                                    serde_json::json!({ "error": "binary messages not supported" })
                                        .to_string(),
                                )
                                .await;
                        }
                        _ => {}
                    }
                }
                _ = heartbeat.tick() => {
                    if last_activity.elapsed() >= CLIENT_TIMEOUT {
                        warn!(
                            "WebSocket client {} (session {}) timed out; closing connection",
                            addr, session_id
                        );
                        let _ = session.close(None).await;
                        break;
                    }
                    if session.ping(b"").await.is_err() {
                        warn!(
                            "Failed to ping WebSocket client {} (session {}); closing connection",
                            addr, session_id
                        );
                        break;
                    }
                }
            }
        }

        info!(
            "WebSocket connection closed for {} (session {})",
            addr, session_id
        );
    });

    Ok(response)
}
