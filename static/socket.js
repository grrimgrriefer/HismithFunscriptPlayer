// static/socket.js

import { getAbsoluteMaximum, getVibrateMode } from './funscript_handler.js';
import { showTemporaryOverlayMessage } from './utils_ui.js';

const WS_PORT = 5441;
const RECONNECT_DELAY_MS = 1000;
const SEND_INTERVAL_MS = 50;
const VIBRATE_DEADZONE = 0.03;
const VIBRATE_SCALE = 1.5;
const REJECTION_TOAST_COOLDOWN_MS = 3000;

let ws = null;
let lastSendTime = 0;
let lastSentO = null;
let lastSentV = null;
let lastRejectionToastAt = 0;

export function initWebSocket() {
    if (
        ws &&
        (ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CONNECTING)
    ) {
        return;
    }

    try {
        const port = window.location.port ? window.location.port : WS_PORT;
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(
            `${protocol}//${window.location.hostname}:${port}/ws`
        );
        ws.onopen = () => {
            console.log('WebSocket connected');
            lastSendTime = 0;
            lastSentO = null;
            lastSentV = null;
            window.dispatchEvent(
                new CustomEvent('ws-status', {
                    detail: { status: 'connected' }
                })
            );
        };
        ws.onerror = (error) => {
            console.error('WebSocket error:', error);
            window.dispatchEvent(
                new CustomEvent('ws-status', {
                    detail: { status: 'disconnected' }
                })
            );
        };
        ws.onclose = (event) => {
            console.log(`WebSocket closed: ${event.code} ${event.reason}`);
            window.dispatchEvent(
                new CustomEvent('ws-status', {
                    detail: { status: 'disconnected' }
                })
            );
            setTimeout(initWebSocket, RECONNECT_DELAY_MS);
        };
        ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data?.type === 'session_rejected') {
                    lastSentO = null;
                    lastSentV = null;
                    const now = Date.now();
                    if (
                        now - lastRejectionToastAt >=
                        REJECTION_TOAST_COOLDOWN_MS
                    ) {
                        lastRejectionToastAt = now;
                        showTemporaryOverlayMessage(
                            data.error ||
                                'Device is currently controlled by another active session.',
                            2500
                        );
                    }
                    return;
                }
            } catch (_) {
                // Non-JSON payload
            }
            console.log('WebSocket message:', event.data);
        };
    } catch (e) {
        console.error('WebSocket initialization error:', e);
        window.dispatchEvent(
            new CustomEvent('ws-status', { detail: { status: 'disconnected' } })
        );
    }
}

export function isWebSocketConnected() {
    return ws !== null && ws.readyState === WebSocket.OPEN;
}

export function sendDeviceCommand(
    thrustIntensity,
    vibrateIntensity,
    immediate = false
) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    const maxOscillate = getAbsoluteMaximum() / 100;
    let vibrateValue = vibrateIntensity;

    if (getVibrateMode() === 'Rate') {
        vibrateValue =
            vibrateValue < VIBRATE_DEADZONE
                ? 0.0
                : (vibrateValue - VIBRATE_DEADZONE) * VIBRATE_SCALE;
    }

    const o = Math.max(0, Math.min(thrustIntensity, maxOscillate));
    const v = Math.max(0, Math.min(vibrateValue, 1.0));

    if (o === lastSentO && v === lastSentV) return;

    const now = performance.now();
    const isStop = o === 0 && v === 0;
    if (!immediate && !isStop && now - lastSendTime < SEND_INTERVAL_MS) {
        return;
    }

    lastSendTime = now;
    lastSentO = o;
    lastSentV = v;

    ws.send(JSON.stringify({ o, v }));
}
