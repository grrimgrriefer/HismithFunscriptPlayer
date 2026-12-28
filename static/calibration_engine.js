// static/calibration_engine.js

import { sendDeviceCommand } from './socket.js';
import { getAbsoluteMaximum } from './funscript_handler.js';
import { clamp } from './utils.js';

export const PRESETS = [10, 20, 30, 40, 50];

const MIN_TAP_INTERVAL_MS = 80;
const MIN_MANUAL_BPM = 1;
const MAX_MANUAL_BPM = 300;

export const roundBpm = (v) => Math.round(Number(v) || 0);

export function createCalibrationEngine() {
    const calibratedBpms = {};
    for (const p of PRESETS) {
        calibratedBpms[p] = null;
    }

    const state = {
        calibratedBpms,
        bpmMapping: [],
        bpmLut: {},
        calibrationProfiles: {},
        serverMaxLimit: 100,

        selectedPreset: null,
        running: false,
        starting: false,
        savingPoint: false,
        savingProfile: false,
        isDirty: false,

        tapTimes: [],
        measuredBpmVal: null
    };

    function getEffectiveMaxLimit() {
        return Math.min(getAbsoluteMaximum(), state.serverMaxLimit);
    }

    function isPresetAllowed(preset) {
        return (
            preset !== null &&
            preset !== undefined &&
            preset <= getEffectiveMaxLimit()
        );
    }

    function intensityToBpm(intensity) {
        const val = Math.round(clamp(intensity, 0, 100));
        return roundBpm(state.bpmLut[String(val)] ?? 0.0);
    }

    function getTargetBpm() {
        if (state.measuredBpmVal && state.measuredBpmVal > 0) {
            return state.measuredBpmVal;
        }
        if (
            state.selectedPreset &&
            state.calibratedBpms[state.selectedPreset] &&
            state.calibratedBpms[state.selectedPreset] > 0
        ) {
            return state.calibratedBpms[state.selectedPreset];
        }
        return state.selectedPreset ? intensityToBpm(state.selectedPreset) : 0;
    }

    function getSentIntensityDisplay() {
        if (!state.selectedPreset) return '—';
        const limit = getEffectiveMaxLimit();
        if (state.selectedPreset > limit) {
            return `Blocked (${limit}% limit)`;
        }
        const clampedPreset = Math.min(state.selectedPreset, limit);
        const val = state.running ? clampedPreset / 100.0 : 0;
        return val.toFixed(2);
    }

    function clearTaps() {
        state.tapTimes = [];
        state.measuredBpmVal = null;
    }

    function recordTap(now = performance.now()) {
        if (
            state.tapTimes.length > 0 &&
            now - state.tapTimes[state.tapTimes.length - 1] <
                MIN_TAP_INTERVAL_MS
        ) {
            return { ignored: true };
        }

        state.tapTimes.push(now);

        if (state.tapTimes.length < 2) {
            state.measuredBpmVal = null;
            return {
                ignored: false,
                count: state.tapTimes.length,
                measuredBpm: null,
                avgIntervalMs: null
            };
        }

        const totalDuration =
            state.tapTimes[state.tapTimes.length - 1] - state.tapTimes[0];
        const intervalsCount = state.tapTimes.length - 1;
        const avgIntervalMs = totalDuration / intervalsCount;
        const tappedBpm = roundBpm(60000 / avgIntervalMs);

        state.measuredBpmVal = tappedBpm;

        return {
            ignored: false,
            count: state.tapTimes.length,
            measuredBpm: tappedBpm,
            avgIntervalMs
        };
    }

    function adjustManualBpm(delta) {
        if (!state.selectedPreset || !isPresetAllowed(state.selectedPreset)) {
            return null;
        }

        let current = state.measuredBpmVal;
        if (current === null || isNaN(current)) {
            if (
                state.calibratedBpms[state.selectedPreset] &&
                state.calibratedBpms[state.selectedPreset] > 0
            ) {
                current = roundBpm(state.calibratedBpms[state.selectedPreset]);
            } else {
                current = roundBpm(intensityToBpm(state.selectedPreset));
            }
        }

        const next = Math.max(
            MIN_MANUAL_BPM,
            Math.min(MAX_MANUAL_BPM, current + delta)
        );
        state.measuredBpmVal = next;
        return next;
    }

    function validatePoint(preset, bpm) {
        const savedBpm = roundBpm(bpm);

        const lowerConflict = PRESETS.find(
            (p) =>
                p < preset &&
                state.calibratedBpms[p] !== undefined &&
                state.calibratedBpms[p] !== null &&
                state.calibratedBpms[p] > 0 &&
                savedBpm <= state.calibratedBpms[p]
        );
        if (lowerConflict !== undefined) {
            return {
                ok: false,
                error: `${preset}% (${savedBpm} BPM) must be faster than ${lowerConflict}% (${state.calibratedBpms[lowerConflict]} BPM). Re-tap or adjust BPM.`
            };
        }

        const higherConflict = PRESETS.find(
            (p) =>
                p > preset &&
                state.calibratedBpms[p] !== undefined &&
                state.calibratedBpms[p] !== null &&
                state.calibratedBpms[p] > 0 &&
                savedBpm >= state.calibratedBpms[p]
        );
        if (higherConflict !== undefined) {
            return {
                ok: false,
                error: `${preset}% (${savedBpm} BPM) must be slower than ${higherConflict}% (${state.calibratedBpms[higherConflict]} BPM). Re-tap or adjust BPM.`
            };
        }

        return { ok: true, savedBpm };
    }

    function commitPoint(preset, bpm) {
        const savedBpm = roundBpm(bpm);
        state.calibratedBpms[preset] = savedBpm;
        state.isDirty = true;
        clearTaps();
        return savedBpm;
    }

    function getCalibratedPoints() {
        const points = [[0.0, 0.0]];

        const activePresets = PRESETS.filter(
            (p) =>
                state.calibratedBpms[p] !== undefined &&
                state.calibratedBpms[p] !== null &&
                state.calibratedBpms[p] > 0
        );

        let prevBpm = 0;
        for (const p of activePresets) {
            const rawBpm = roundBpm(state.calibratedBpms[p]);
            const monotonicBpm = rawBpm <= prevBpm ? prevBpm + 1 : rawBpm;
            points.push([monotonicBpm, Number(p)]);
            prevBpm = monotonicBpm;
        }

        return points;
    }

    function buildSavePayloadBpms() {
        return Object.fromEntries(
            PRESETS.filter(
                (p) =>
                    state.calibratedBpms[p] !== undefined &&
                    state.calibratedBpms[p] !== null
            ).map((p) => [String(p), roundBpm(state.calibratedBpms[p])])
        );
    }

    function resetAllBpms() {
        for (const p of PRESETS) {
            state.calibratedBpms[p] = null;
        }
        state.isDirty = false;
        state.selectedPreset = null;
        clearTaps();
    }

    function applyProfileData(profile) {
        state.isDirty = false;
        for (const p of PRESETS) {
            state.calibratedBpms[p] = null;
        }
        if (profile) {
            for (const [pStr, bpmVal] of Object.entries(profile)) {
                const p = Number(pStr);
                if (PRESETS.includes(p)) {
                    state.calibratedBpms[p] = roundBpm(Number(bpmVal));
                }
            }
        }
    }

    function findFirstAllowedCalibratedPreset() {
        return (
            PRESETS.find(
                (p) =>
                    state.calibratedBpms[p] !== undefined &&
                    state.calibratedBpms[p] !== null &&
                    isPresetAllowed(p)
            ) || null
        );
    }

    function sendPresetIntensity(preset) {
        sendDeviceCommand(preset / 100.0, 0, true);
    }

    function sendStopCommand() {
        sendDeviceCommand(0, 0, true);
    }

    return {
        getState: () => state,
        setServerMaxLimit: (limit) => {
            if (Number.isFinite(limit)) {
                state.serverMaxLimit = clamp(Math.round(limit), 0, 100);
            }
        },
        setBpmMapping: (points, lut) => {
            state.bpmMapping = Array.isArray(points) ? points : [];
            state.bpmLut = lut || {};
        },
        setProfiles: (profiles) => {
            state.calibrationProfiles = profiles || {};
        },
        getProfile: (name) => state.calibrationProfiles[name] || null,
        setProfileEntry: (name, bpms) => {
            state.calibrationProfiles[name] = bpms;
        },
        setSelectedPreset: (preset) => {
            state.selectedPreset = preset;
        },
        setRunning: (running) => {
            state.running = running;
        },
        setStarting: (starting) => {
            state.starting = starting;
        },
        setSavingPoint: (saving) => {
            state.savingPoint = saving;
        },
        setSavingProfile: (saving) => {
            state.savingProfile = saving;
        },
        setDirty: (dirty) => {
            state.isDirty = dirty;
        },
        getEffectiveMaxLimit,
        isPresetAllowed,
        intensityToBpm,
        getTargetBpm,
        getSentIntensityDisplay,
        clearTaps,
        recordTap,
        adjustManualBpm,
        validatePoint,
        commitPoint,
        getCalibratedPoints,
        buildSavePayloadBpms,
        resetAllBpms,
        applyProfileData,
        findFirstAllowedCalibratedPreset,
        sendPresetIntensity,
        sendStopCommand
    };
}
