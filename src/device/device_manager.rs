// src/device/device_manager.rs

//! Device connection and control module
//!
//! This module manages communication with hardware devices through the Buttplug protocol.
//! It coordinates scanning, connects compatible devices (oscillate/vibrate), and runs a
//! small control loop that periodically sends the latest intensity values to connected devices.
//!
//! Active WebSocket sessions acquire exclusive control while driving non-zero intensities
//! and release control (resetting hardware to 0.0) upon explicit stop or disconnect.

use atomic_float::AtomicF64;
use buttplug_client::{
    ButtplugClient, ButtplugClientDevice, ButtplugClientError, ButtplugClientEvent,
    connector::ButtplugRemoteClientConnector,
    device::ClientDeviceOutputCommand,
    serializer::ButtplugClientJSONSerializer,
};
use buttplug_core::message::OutputType;
use buttplug_transport_websocket_tungstenite::ButtplugWebsocketClientTransport;
use futures::StreamExt;
use log::{error, info, warn};
use once_cell::sync::OnceCell;
use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::sync::{Mutex, Notify};

static MANAGER: OnceCell<Arc<DeviceManager>> = OnceCell::new();
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

const CONTROL_INTERVAL_MS: u64 = 100;
const SCAN_INTERVAL_SECS: u64 = 5;
const INITIAL_RECONNECT_DELAY_SECS: u64 = 2;
const MAX_RECONNECT_DELAY_SECS: u64 = 60;
const DEFAULT_MAX_INTENSITY_LIMIT: f64 = 0.6;

struct DevicePair {
    oscillator: Option<ButtplugClientDevice>,
    vibrator: Option<ButtplugClientDevice>,
}

struct ControlState {
    active_session: Option<u64>,
    oscillate_intensity: f64,
    vibrate_intensity: f64,
}

struct DeviceManager {
    devices: Arc<Mutex<DevicePair>>,
    control_state: std::sync::Mutex<ControlState>,
    max_intensity_limit: AtomicF64,
    stop_notify: Notify,
}

impl DeviceManager {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            devices: Arc::new(Mutex::new(DevicePair {
                oscillator: None,
                vibrator: None,
            })),
            control_state: std::sync::Mutex::new(ControlState {
                active_session: None,
                oscillate_intensity: 0.0,
                vibrate_intensity: 0.0,
            }),
            max_intensity_limit: AtomicF64::new(DEFAULT_MAX_INTENSITY_LIMIT),
            stop_notify: Notify::new(),
        })
    }

    async fn send_commands(&self) {
        let (raw_osc, raw_vib) = {
            let state = self.control_state.lock().unwrap_or_else(|e| e.into_inner());
            (
                state.oscillate_intensity.clamp(0.0, 1.0),
                state.vibrate_intensity.clamp(0.0, 1.0),
            )
        };

        let devices = self.devices.lock().await;

        let max_intensity_limit = self.max_intensity_limit.load(Ordering::Relaxed);
        let final_osc = raw_osc.min(max_intensity_limit).clamp(0.0, 1.0);
        let final_vib = raw_vib;

        if let Some(ref dev) = devices.oscillator {
            if let Err(e) = dev
                .run_output(&ClientDeviceOutputCommand::Oscillate(final_osc.into()))
                .await
            {
                error!("Failed to send oscillate command: {}", e);
            }
        }

        if let Some(ref dev) = devices.vibrator {
            if let Err(e) = dev
                .run_output(&ClientDeviceOutputCommand::Vibrate(final_vib.into()))
                .await
            {
                error!("Failed to send vibrate command: {}", e);
            }
        }
    }

    fn has_both(pair: &DevicePair) -> bool {
        pair.oscillator.is_some() && pair.vibrator.is_some()
    }

    async fn assign_device(&self, device: ButtplugClientDevice) {
        let mut devices = self.devices.lock().await;

        if device.output_available(OutputType::Oscillate) {
            info!("Assigned oscillator: {}", device.name());
            devices.oscillator = Some(device.clone());
        }

        if device.output_available(OutputType::Vibrate) {
            info!("Assigned vibrator: {}", device.name());
            devices.vibrator = Some(device);
        }
    }

    async fn remove_device(&self, device_index: u32) {
        let mut devices = self.devices.lock().await;

        if devices
            .oscillator
            .as_ref()
            .map(|d| d.index() == device_index)
            .unwrap_or(false)
        {
            info!("Oscillator disconnected");
            devices.oscillator = None;
        }

        if devices
            .vibrator
            .as_ref()
            .map(|d| d.index() == device_index)
            .unwrap_or(false)
        {
            info!("Vibrator disconnected");
            devices.vibrator = None;
        }
    }

    async fn needs_scan(&self) -> bool {
        let devices = self.devices.lock().await;
        !Self::has_both(&devices)
    }

    async fn clear_devices(&self) {
        {
            let mut state = self.control_state.lock().unwrap_or_else(|e| e.into_inner());
            state.active_session = None;
            state.oscillate_intensity = 0.0;
            state.vibrate_intensity = 0.0;
        }

        let mut devices = self.devices.lock().await;
        if devices.oscillator.take().is_some() {
            info!("Cleared oscillator due to server disconnect");
        }
        if devices.vibrator.take().is_some() {
            info!("Cleared vibrator due to server disconnect");
        }
    }
}

pub async fn initialize(server_url: &str) -> Result<(), ButtplugClientError> {
    let mgr = DeviceManager::new();
    MANAGER.set(mgr.clone()).ok();

    let server_url = server_url.to_string();

    // Connection, event, and scan lifecycle loop (auto-reconnects with exponential backoff)
    let m = mgr.clone();
    tokio::spawn(async move {
        let mut reconnect_delay = INITIAL_RECONNECT_DELAY_SECS;

        loop {
            let client = ButtplugClient::new("Video Player");
            let mut events = client.event_stream();
            let connector = ButtplugRemoteClientConnector::<
                ButtplugWebsocketClientTransport,
                ButtplugClientJSONSerializer,
            >::new(ButtplugWebsocketClientTransport::new_insecure_connector(&server_url));

            match client.connect(connector).await {
                Ok(_) => {
                    info!("Connected to Intiface server at {}", server_url);
                    reconnect_delay = INITIAL_RECONNECT_DELAY_SECS;

                    let mut scan_interval =
                        tokio::time::interval(Duration::from_secs(SCAN_INTERVAL_SECS));
                    scan_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

                    loop {
                        tokio::select! {
                            event = events.next() => {
                                match event {
                                    Some(ButtplugClientEvent::DeviceAdded(dev)) => {
                                        m.assign_device(dev).await;
                                    }
                                    Some(ButtplugClientEvent::DeviceRemoved(dev)) => {
                                        m.remove_device(dev.index()).await;
                                    }
                                    Some(ButtplugClientEvent::ServerDisconnect) => {
                                        warn!("Intiface server disconnected");
                                        break;
                                    }
                                    Some(ButtplugClientEvent::Error(err)) => {
                                        warn!("Intiface client error: {:?}", err);
                                    }
                                    None => {
                                        warn!("Intiface event stream closed");
                                        break;
                                    }
                                    _ => {}
                                }
                            }
                            _ = scan_interval.tick() => {
                                if m.needs_scan().await {
                                    if let Err(e) = client.start_scanning().await {
                                        warn!("Scan failed: {}", e);
                                    }
                                }
                            }
                        }
                    }

                    m.clear_devices().await;
                    info!("Reconnecting to Intiface in {}s...", reconnect_delay);
                    tokio::time::sleep(Duration::from_secs(reconnect_delay)).await;
                }
                Err(e) => {
                    warn!(
                        "Failed to connect to Intiface (retrying in {}s): {}",
                        reconnect_delay, e
                    );
                    tokio::time::sleep(Duration::from_secs(reconnect_delay)).await;
                    reconnect_delay = reconnect_delay
                        .saturating_mul(2)
                        .min(MAX_RECONNECT_DELAY_SECS);
                }
            }
        }
    });

    // Control loop
    let m = mgr.clone();
    tokio::spawn(async move {
        loop {
            m.send_commands().await;
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(CONTROL_INTERVAL_MS)) => {}
                _ = m.stop_notify.notified() => {}
            }
        }
    });

    Ok(())
}

/// Allocates a unique ID for a WebSocket control session.
pub fn register_session() -> u64 {
    NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed)
}

/// Applies oscillate/vibrate updates if no other session holds active control.
/// Returns `Err(owner_session_id)` if another session currently owns the device.
pub fn apply_session_command(
    session_id: u64,
    oscillate: Option<f64>,
    vibrate: Option<f64>,
) -> Result<(), u64> {
    let Some(m) = MANAGER.get() else {
        return Ok(());
    };

    let mut state = m.control_state.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(owner) = state.active_session {
        if owner != session_id {
            return Err(owner);
        }
    }

    let new_osc = oscillate
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(0.0, 1.0))
        .unwrap_or(state.oscillate_intensity);
    let new_vib = vibrate
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(0.0, 1.0))
        .unwrap_or(state.vibrate_intensity);

    state.oscillate_intensity = new_osc;
    state.vibrate_intensity = new_vib;

    if new_osc == 0.0 && new_vib == 0.0 {
        state.active_session = None;
    } else {
        state.active_session = Some(session_id);
    }

    Ok(())
}

/// Releases control and resets hardware intensities to 0.0 if `session_id` was the active owner.
pub fn release_session(session_id: u64) {
    let Some(m) = MANAGER.get() else {
        return;
    };

    let released = {
        let mut state = m.control_state.lock().unwrap_or_else(|e| e.into_inner());
        if state.active_session == Some(session_id) {
            state.active_session = None;
            state.oscillate_intensity = 0.0;
            state.vibrate_intensity = 0.0;
            true
        } else {
            false
        }
    };

    if released {
        info!(
            "Session {} disconnected; hardware intensities reset to 0.0",
            session_id
        );
        m.stop_notify.notify_one();
    }
}

pub fn set_max_intensity_limit(limit: f64) {
    if !limit.is_finite() {
        return;
    }
    if let Some(m) = MANAGER.get() {
        m.max_intensity_limit
            .store(limit.clamp(0.0, 1.0), Ordering::Relaxed);
    }
}

pub fn get_max_intensity_limit() -> f64 {
    if let Some(m) = MANAGER.get() {
        m.max_intensity_limit.load(Ordering::Relaxed).clamp(0.0, 1.0)
    } else {
        DEFAULT_MAX_INTENSITY_LIMIT
    }
}
