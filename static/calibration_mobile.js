// static/calibration_mobile.js

import { initWebSocket, isWebSocketConnected } from './socket.js';
import { addPressListener } from './utils.js';
import {
    setupCalibration,
    refreshDisplays,
    stopCalibration,
    handleSpinnerTap
} from './calibration.js';

function updateWsBadge(status) {
    const badge = document.getElementById('ws-status-badge');
    if (!badge) return;

    if (status === 'connected') {
        badge.textContent = 'Socket Online';
        badge.className = 'mobile-ws-badge connected';
    } else if (status === 'connecting') {
        badge.textContent = 'Connecting...';
        badge.className = 'mobile-ws-badge';
    } else {
        badge.textContent = 'Socket Offline';
        badge.className = 'mobile-ws-badge disconnected';
    }
}

export function autoScaleToFit() {
    const card = document.querySelector('.mobile-cal-card');
    if (!card) return;

    card.style.transform = 'none';

    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const cardH = card.scrollHeight;
    const cardW = card.scrollWidth;

    const margin = 10;
    const scaleY = (vh - margin) / cardH;
    const scaleX = (vw - margin) / cardW;
    const scale = Math.min(1.0, scaleY, scaleX);

    if (scale < 0.99) {
        card.style.transform = `scale(${scale.toFixed(4)})`;
    } else {
        card.style.transform = 'none';
    }
}

function bindMobileTapPad() {
    const tapPad = document.getElementById('tap-pad');
    if (!tapPad) return;

    // #calibration-spinner sits inside #tap-pad and has its own listener in calibration.js,
    // so skip events originating from the spinner to avoid double-triggering.
    addPressListener(tapPad, (e) => {
        if (e.target.closest('#calibration-spinner')) return;
        handleSpinnerTap();
    });

    tapPad.addEventListener('keydown', (e) => {
        if (e.target.closest('#calibration-spinner')) return;
        if (e.key === ' ' || e.key === 'Spacebar') {
            e.preventDefault();
            handleSpinnerTap();
        }
    });
}

async function initMobileCalibration() {
    updateWsBadge('connecting');

    try {
        initWebSocket();
    } catch (e) {
        console.warn('WebSocket init error:', e);
    }

    if (isWebSocketConnected?.()) {
        updateWsBadge('connected');
    }

    window.addEventListener('ws-status', (e) => {
        updateWsBadge(e.detail?.status || 'disconnected');
    });

    // Safety: stop hardware if the user closes the tab or switches apps
    window.addEventListener('beforeunload', () => stopCalibration());
    window.addEventListener('pagehide', () => stopCalibration());

    // Redraw graph crispness on orientation change or window resize
    window.addEventListener('resize', () => {
        autoScaleToFit();
        refreshDisplays();
    });

    window.addEventListener('orientationchange', () => {
        setTimeout(() => {
            autoScaleToFit();
            refreshDisplays();
        }, 120);
    });

    const curveDrawer = document.getElementById('curve-details');
    if (curveDrawer) {
        curveDrawer.addEventListener('toggle', () => {
            if (curveDrawer.open) {
                refreshDisplays();
            }
            autoScaleToFit();
        });
    }

    bindMobileTapPad();

    // Initialize calibration components and profiles
    await setupCalibration();

    autoScaleToFit();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMobileCalibration);
} else {
    initMobileCalibration();
}
