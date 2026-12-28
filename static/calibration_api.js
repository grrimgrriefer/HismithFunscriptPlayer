// static/calibration_api.js

import { loadFunscript } from './funscript_handler.js';
import { clamp, getCurrentFunscriptUrl } from './utils.js';

export const ACTIVE_PROFILE_KEY = 'activeCalibrationProfile';

let pendingSyncPromise = Promise.resolve();
let latestSyncId = 0;

export function getActiveProfileName() {
    return localStorage.getItem(ACTIVE_PROFILE_KEY) || '';
}

export function setActiveProfileName(name) {
    if (name) {
        localStorage.setItem(ACTIVE_PROFILE_KEY, name);
    } else {
        localStorage.removeItem(ACTIVE_PROFILE_KEY);
    }
}

export async function fetchServerMaxLimit() {
    try {
        const resp = await fetch('/api/max-intensity-limit');
        if (!resp.ok) return null;
        const data = await resp.json();
        const val = Number(data?.max_intensity_limit);
        if (Number.isFinite(val)) {
            return clamp(Math.round(val), 0, 100);
        }
    } catch (err) {
        console.error('Failed to fetch max intensity limit:', err);
    }
    return null;
}

export async function fetchBpmMapping() {
    try {
        const resp = await fetch('/api/calibration-mapping');
        if (!resp.ok) return null;
        const data = await resp.json();
        const points = Array.isArray(data?.points)
            ? data.points.map((pt) => [
                  Math.round(Number(pt.bpm) || 0),
                  Number(pt.intensity)
              ])
            : [];
        const lut = data?.lut || {};
        return { points, lut };
    } catch (err) {
        console.error('Failed to load BPM mapping', err);
        return null;
    }
}

export async function fetchCalibrationProfiles() {
    try {
        const resp = await fetch('/api/calibration-profiles');
        if (!resp.ok) return null;
        return (await resp.json()) || {};
    } catch (err) {
        console.error('Failed to load calibration profiles:', err);
        return null;
    }
}

export async function saveCalibrationProfile(name, bpms) {
    try {
        const resp = await fetch('/api/calibration-profiles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, bpms })
        });
        return resp.ok;
    } catch (err) {
        console.error('Failed to save profile', err);
        return false;
    }
}

export function syncActiveProfile(bpms) {
    const mySyncId = ++latestSyncId;
    const task = pendingSyncPromise.then(async () => {
        try {
            const resp = await fetch('/api/calibration-activate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bpms })
            });
            if (!resp.ok) {
                console.error(
                    `Failed to sync active profile to server: HTTP ${resp.status}`
                );
                return;
            }
            if (mySyncId === latestSyncId && getCurrentFunscriptUrl()) {
                await loadFunscript(getCurrentFunscriptUrl());
            }
        } catch (err) {
            console.error('Failed to sync active profile to server', err);
        }
    });

    pendingSyncPromise = task;
    return task;
}

export async function waitForCalibrationSync() {
    await pendingSyncPromise;
}
