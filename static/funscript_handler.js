// static/funscript_handler.js

const MAX_INTENSITY_LIMIT_KEY = 'maxIntensityLimit';
const VIBRATE_MODE_KEY = 'vibrateMode';
const SPEED_MODE_KEY = 'speedMode';

const DEFAULT_MAX_INTENSITY_LIMIT = 60;
const VALID_VIBRATE_MODES = ['Rate', 'Beat'];
const VALID_SPEED_MODES = ['quarterbeat', 'halfbeat', 'normal', 'doublebeat'];

function loadMaxIntensityLimit() {
    const saved = localStorage.getItem(MAX_INTENSITY_LIMIT_KEY);
    if (saved === null || saved.trim() === '') {
        return DEFAULT_MAX_INTENSITY_LIMIT;
    }
    const parsed = Number(saved);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 100) {
        return parsed;
    }
    return DEFAULT_MAX_INTENSITY_LIMIT;
}

function loadEnumSetting(key, validValues, fallback) {
    const saved = localStorage.getItem(key);
    return validValues.includes(saved) ? saved : fallback;
}

let funscriptActions = [];
let intensityActions = [];

let beatTimes = [];
let currentVideoRawMaxIntensity = 0;
let maxIntensityLimit = loadMaxIntensityLimit();
let vibrateMode = loadEnumSetting(
    VIBRATE_MODE_KEY,
    VALID_VIBRATE_MODES,
    'Rate'
);
let selectedVariant = 'original';
let selectedSpeed = loadEnumSetting(
    SPEED_MODE_KEY,
    VALID_SPEED_MODES,
    'normal'
);
let lastBeatAt = null;
let lastPeak = NaN;
let lastAvg = NaN;
let lastVolatility = NaN;
let lastDuration = 0;

function updateBeatTimes() {
    beatTimes = [];
    for (let i = 1; i < funscriptActions.length; i++) {
        const prev = funscriptActions[i - 1];
        const curr = funscriptActions[i];
        if (prev.pos === 0 && curr.pos === 100) {
            beatTimes.push(curr.at);
        }
    }
}

function findNextBeatIndex(currentTime) {
    let low = 0;
    let high = beatTimes.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (beatTimes[mid] <= currentTime) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

export async function loadFunscript(funscriptUrl) {
    funscriptActions = [];
    intensityActions = [];
    beatTimes = [];
    lastBeatAt = null;
    currentVideoRawMaxIntensity = 0;
    const url = new URL(funscriptUrl, window.location.origin);
    url.searchParams.set('variant', selectedVariant);
    url.searchParams.set('speed', selectedSpeed);
    try {
        const response = await fetch(url.toString());
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (data && data.original && Array.isArray(data.original.actions)) {
            funscriptActions = data.original.actions;
        } else {
            funscriptActions = [];
        }
        updateBeatTimes();
        if (data && data.intensity && Array.isArray(data.intensity.actions)) {
            intensityActions = data.intensity.actions;
            const positions = intensityActions.map((action) => action.pos);
            if (positions.length > 0) {
                currentVideoRawMaxIntensity = Math.max(...positions);
            }
        } else {
            intensityActions = [];
        }
        lastPeak = Number.isFinite(data?.peak) ? data.peak : NaN;
        lastAvg = Number.isFinite(data?.average) ? data.average : NaN;
        lastVolatility = Number.isFinite(data?.volatility)
            ? data.volatility
            : NaN;
        lastDuration = Number.isFinite(data?.duration) ? data.duration : 0;
    } catch (error) {
        console.error('Failed to load funscript:', error);
        funscriptActions = [];
        intensityActions = [];
        beatTimes = [];
        lastBeatAt = null;
        lastPeak = NaN;
        lastAvg = NaN;
        lastVolatility = NaN;
        lastDuration = 0;
    }
}

export function getFunscriptActions() {
    return funscriptActions;
}

export function getIntensityActions() {
    return intensityActions;
}

export function getLastIntensityStats() {
    return {
        peak: lastPeak,
        avg: lastAvg,
        volatility: lastVolatility,
        duration: lastDuration
    };
}

export function getCurrentIntensity(currentTime) {
    if (intensityActions.length === 0) return 0;

    const idx = intensityActions.findIndex((a) => a.at > currentTime);

    if (idx === 0) return intensityActions[0].pos;
    if (idx === -1) return intensityActions[intensityActions.length - 1].pos;

    const prev = intensityActions[idx - 1];
    const next = intensityActions[idx];
    const t = (currentTime - prev.at) / (next.at - prev.at);

    return prev.pos + t * (next.pos - prev.pos);
}

export function getCurrentVideoMaxIntensity() {
    return Math.floor(currentVideoRawMaxIntensity);
}

export function setVibrateMode(mode) {
    if (!VALID_VIBRATE_MODES.includes(mode)) return;
    vibrateMode = mode;
    localStorage.setItem(VIBRATE_MODE_KEY, mode);
}

export function getVibrateMode() {
    return vibrateMode;
}

export function setAbsoluteMaximum(max) {
    const parsed = Number(max);
    if (!Number.isFinite(parsed)) return;
    maxIntensityLimit = Math.round(Math.max(0, Math.min(100, parsed)));
    localStorage.setItem(MAX_INTENSITY_LIMIT_KEY, String(maxIntensityLimit));
}

export function getAbsoluteMaximum() {
    return maxIntensityLimit;
}

export function getFunscriptDuration() {
    if (intensityActions.length === 0) return 0;
    return intensityActions[intensityActions.length - 1].at;
}

export function getCurrentBeatValue(currentTime) {
    if (beatTimes.length === 0) return 0;

    const nextIdx = findNextBeatIndex(currentTime);
    const lastBeatTime = nextIdx > 0 ? beatTimes[nextIdx - 1] : null;
    const nextBeatTime = nextIdx < beatTimes.length ? beatTimes[nextIdx] : null;

    if (lastBeatTime === null) return 0;

    let vibrateValue = 0;
    if (lastBeatAt !== lastBeatTime) {
        vibrateValue = 1.0;
        lastBeatAt = lastBeatTime;
    } else {
        const nextAt = nextBeatTime || currentTime + 500;
        const t = Math.max(
            0,
            Math.min(1, (currentTime - lastBeatTime) / (nextAt - lastBeatTime))
        );
        vibrateValue = 1.0 - Math.sqrt(t);
    }
    return vibrateValue;
}

export function setSelectedFunscriptVariant(v) {
    selectedVariant = v && v.length ? v : 'original';
}

export function getSelectedFunscriptVariant() {
    return selectedVariant;
}

export function setSelectedSpeed(speed) {
    if (!VALID_SPEED_MODES.includes(speed)) return;
    selectedSpeed = speed;
    localStorage.setItem(SPEED_MODE_KEY, speed);
}

export function getSelectedSpeed() {
    return selectedSpeed;
}
