// static/calibration.js

import { addPressListener } from './utils.js';
import { showTemporaryOverlayMessage } from './utils_ui.js';
import {
    getActiveProfileName,
    setActiveProfileName,
    fetchServerMaxLimit,
    fetchBpmMapping,
    fetchCalibrationProfiles,
    saveCalibrationProfile,
    syncActiveProfile,
    waitForCalibrationSync
} from './calibration_api.js';
import {
    PRESETS,
    roundBpm,
    createCalibrationEngine
} from './calibration_engine.js';
import { createSpinnerController } from './calibration_spinner.js';
import {
    formatMappingSummary,
    renderMappingGraph
} from './calibration_graph.js';

export { getActiveProfileName, setActiveProfileName, waitForCalibrationSync };

// ── Core Controllers & State ───────────────────────────────────────────
const engine = createCalibrationEngine();
const els = {};
let listenersBound = false;

const spinner = createSpinnerController({
    getSpinnerEl: () => els.spinner,
    getRotorEl: () => els.spinnerRotor,
    getTargetBpm: () => engine.getTargetBpm()
});

// ── DOM Initialization ─────────────────────────────────────────────────
const ELEMENT_IDS = {
    presetsContainer: 'preset-buttons',
    spinner: 'calibration-spinner',
    spinnerRotor: 'calibration-rotor',

    startBtn: 'start-button',
    stopBtn: 'stop-button',
    syncSpinnerBtn: 'sync-spinner-btn',
    savePointBtn: 'save-point-btn',

    selectedPreset: 'selected-preset',
    sentIntensity: 'sent-intensity',
    theoreticalBpm: 'theoretical-bpm',
    mappingList: 'mapping-list',
    mappingCanvas: 'mapping-canvas',

    profileSelect: 'profile-select',
    profileName: 'profile-name',
    saveProfileBtn: 'save-profile-btn',
    resetBtn: 'reset-button',
    measuredBpm: 'measured-bpm',

    bpmDec5Btn: 'bpm-dec5-btn',
    bpmDecBtn: 'bpm-dec-btn',
    bpmIncBtn: 'bpm-inc-btn',
    bpmInc5Btn: 'bpm-inc5-btn',

    beatCount: 'beat-count',
    beatAvgInterval: 'beat-avg-interval',
    beatDots: 'beat-dots'
};

function initElements() {
    for (const [key, id] of Object.entries(ELEMENT_IDS)) {
        els[key] = document.getElementById(id);
    }
}

// ── Active Profile Display & Startup Sync ──────────────────────────────
export function updateSettingsActiveProfileDisplay() {
    const el = document.getElementById('settings-active-profile');
    if (!el) return;
    const active = getActiveProfileName();
    el.textContent = active ? active : '(none)';
}

export async function initActiveProfile() {
    updateSettingsActiveProfileDisplay();
    const profiles = await fetchCalibrationProfiles();
    if (!profiles) return;

    engine.setProfiles(profiles);
    const active = getActiveProfileName();
    if (active && profiles[active]) {
        await syncActiveProfile(profiles[active]);
    }
    updateSettingsActiveProfileDisplay();
}

// ── UI Updates ─────────────────────────────────────────────────────────
function updateSaveButtonState() {
    if (!els.saveProfileBtn) return;
    const isDirty = engine.getState().isDirty;
    els.saveProfileBtn.textContent = isDirty ? '💾 Save*' : '💾 Save';
    els.saveProfileBtn.title = isDirty
        ? 'Save unsaved calibration changes'
        : 'Save Profile';
}

function updateLimitWarning() {
    if (!els.presetsContainer) return;

    let warningEl = document.getElementById('calibration-limit-warning');
    if (!warningEl) {
        warningEl = document.createElement('div');
        warningEl.id = 'calibration-limit-warning';
        warningEl.className = 'small';
        warningEl.style.marginTop = '6px';
        warningEl.style.marginBottom = '6px';
        warningEl.style.padding = '6px 8px';
        warningEl.style.borderRadius = '6px';
        warningEl.style.backgroundColor = 'rgba(255, 167, 38, 0.14)';
        warningEl.style.border = '1px solid rgba(255, 167, 38, 0.5)';
        warningEl.style.color = '#ffd54f';
        warningEl.style.textAlign = 'center';
        els.presetsContainer.insertAdjacentElement('afterend', warningEl);
    }

    const limit = engine.getEffectiveMaxLimit();
    const maxPreset = Math.max(...PRESETS);

    if (limit < maxPreset) {
        warningEl.style.display = 'block';
        warningEl.textContent =
            limit < Math.min(...PRESETS)
                ? `Max Intensity Limit is ${limit}%. All calibration presets are disabled. Raise the limit in Settings to calibrate.`
                : `Max Intensity Limit is ${limit}%. Presets above ${limit}% are disabled to prevent unsafe or inaccurate calibration. Raise the limit in Settings to calibrate higher.`;
    } else {
        warningEl.style.display = 'none';
    }
}

function updateInfoDisplays() {
    const { selectedPreset } = engine.getState();

    if (!selectedPreset) {
        if (els.selectedPreset) els.selectedPreset.textContent = '—';
        if (els.sentIntensity) els.sentIntensity.textContent = '—';
        if (els.theoreticalBpm) els.theoreticalBpm.textContent = '—';
        return;
    }

    if (els.selectedPreset) {
        els.selectedPreset.textContent = `${selectedPreset}`;
    }
    if (els.theoreticalBpm) {
        els.theoreticalBpm.textContent = String(
            roundBpm(engine.intensityToBpm(selectedPreset))
        );
    }
    if (els.sentIntensity) {
        els.sentIntensity.textContent = engine.getSentIntensityDisplay();
    }
}

function renderMappingList() {
    if (!els.mappingList) return;
    els.mappingList.innerHTML = formatMappingSummary(
        engine.getState().calibratedBpms,
        PRESETS
    );
}

export function refreshDisplays() {
    const { bpmMapping } = engine.getState();
    updateLimitWarning();
    updateInfoDisplays();
    renderMappingList();
    renderMappingGraph(els.mappingCanvas, {
        bpmMapping,
        calibratedPoints: engine.getCalibratedPoints()
    });
}

function enableManualBpmButtons(enabled) {
    if (els.bpmDec5Btn) els.bpmDec5Btn.disabled = !enabled;
    if (els.bpmDecBtn) els.bpmDecBtn.disabled = !enabled;
    if (els.bpmIncBtn) els.bpmIncBtn.disabled = !enabled;
    if (els.bpmInc5Btn) els.bpmInc5Btn.disabled = !enabled;
}

function clearTapsUi() {
    engine.clearTaps();
    if (els.measuredBpm) els.measuredBpm.textContent = '—';
    if (els.savePointBtn) els.savePointBtn.disabled = true;
    updateBeatVisualizer();
}

function updateBeatVisualizer(avgIntervalMs = null) {
    if (!els.beatCount || !els.beatDots) return;

    const count = engine.getState().tapTimes.length;
    if (count === 0) {
        els.beatCount.textContent = '0 beats';
        if (els.beatAvgInterval) els.beatAvgInterval.textContent = '';
        els.beatDots.innerHTML =
            '<span class="beat-placeholder">Tap spinner or spacebar to measure BPM</span>';
        return;
    }

    els.beatCount.textContent = `${count} beat${count > 1 ? 's' : ''}`;
    if (els.beatAvgInterval) {
        els.beatAvgInterval.textContent =
            count >= 2 && avgIntervalMs
                ? `(avg ${Math.round(avgIntervalMs)}ms / beat)`
                : '(need 1 more tap)';
    }

    els.beatDots.innerHTML = '';
    const maxDots = 20;
    const startIndex = Math.max(0, count - maxDots);

    if (startIndex > 0) {
        const moreSpan = document.createElement('span');
        moreSpan.className = 'beat-more';
        moreSpan.textContent = `+${startIndex} `;
        els.beatDots.appendChild(moreSpan);
    }

    for (let i = startIndex; i < count; i++) {
        const dot = document.createElement('span');
        dot.className = 'beat-dot';
        dot.classList.add(i === count - 1 ? 'active' : 'recorded');
        els.beatDots.appendChild(dot);
    }
}

function handleLimitUpdate() {
    const { selectedPreset, running } = engine.getState();

    if (selectedPreset && !engine.isPresetAllowed(selectedPreset)) {
        stopCalibration();
        engine.setSelectedPreset(null);
        clearTapsUi();
        enableManualBpmButtons(false);
    } else if (!running && els.startBtn) {
        els.startBtn.disabled =
            !selectedPreset || !engine.isPresetAllowed(selectedPreset);
    }

    buildPresetButtons();
    refreshDisplays();
}

// ── Preset & Tap Actions ───────────────────────────────────────────────
function selectPreset(preset, btn) {
    if (!engine.isPresetAllowed(preset)) {
        showTemporaryOverlayMessage(
            `Preset ${preset}% exceeds Max Intensity Limit (${engine.getEffectiveMaxLimit()}%). Raise the limit in Settings first.`,
            2500
        );
        return;
    }

    clearTapsUi();
    engine.setSelectedPreset(preset);

    if (els.presetsContainer) {
        for (const b of els.presetsContainer.children) {
            b.classList.remove('active');
        }
    }
    btn.classList.add('active');

    if (els.selectedPreset) els.selectedPreset.textContent = `${preset}`;
    if (els.theoreticalBpm) {
        els.theoreticalBpm.textContent = String(
            roundBpm(engine.intensityToBpm(preset))
        );
    }

    enableManualBpmButtons(true);
    if (!engine.getState().running && els.startBtn) {
        els.startBtn.disabled = false;
    }
    refreshDisplays();

    if (engine.getState().running) {
        engine.sendPresetIntensity(preset);
    }
}

function handleAdjustManualBpm(delta) {
    const next = engine.adjustManualBpm(delta);
    if (next === null) return;
    if (els.measuredBpm) els.measuredBpm.textContent = String(next);
    if (els.savePointBtn) els.savePointBtn.disabled = false;
}

export function handleSpinnerTap() {
    const { running } = engine.getState();
    spinner.reset(true, running);

    if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try {
            navigator.vibrate(25);
        } catch (_) {}
    }

    const tapResult = engine.recordTap(performance.now());
    if (tapResult.ignored) return;

    if (tapResult.measuredBpm === null) {
        if (els.measuredBpm) els.measuredBpm.textContent = '—';
        if (els.savePointBtn) els.savePointBtn.disabled = true;
        updateBeatVisualizer();
        return;
    }

    if (els.measuredBpm) {
        els.measuredBpm.textContent = String(tapResult.measuredBpm);
    }

    const { selectedPreset } = engine.getState();
    if (selectedPreset && engine.isPresetAllowed(selectedPreset)) {
        if (els.savePointBtn) els.savePointBtn.disabled = false;
        enableManualBpmButtons(true);
    }

    updateBeatVisualizer(tapResult.avgIntervalMs);
}

async function savePoint() {
    const { selectedPreset, measuredBpmVal, savingPoint } = engine.getState();
    if (!selectedPreset || !measuredBpmVal || savingPoint) return;

    engine.setSavingPoint(true);
    const savedPreset = selectedPreset;
    const savedBpm = roundBpm(measuredBpmVal);

    try {
        const limit = await fetchServerMaxLimit();
        if (limit !== null) engine.setServerMaxLimit(limit);

        if (!engine.isPresetAllowed(savedPreset)) {
            stopCalibration();
            handleLimitUpdate();
            showTemporaryOverlayMessage(
                `Cannot save ${savedPreset}%: Max Intensity Limit was lowered to ${engine.getEffectiveMaxLimit()}%.`,
                3000
            );
            return;
        }

        const validation = engine.validatePoint(savedPreset, savedBpm);
        if (!validation.ok) {
            showTemporaryOverlayMessage(validation.error, 3000);
            return;
        }

        engine.commitPoint(savedPreset, validation.savedBpm);
        updateSaveButtonState();
        clearTapsUi();

        buildPresetButtons();
        refreshDisplays();

        if (savedBpm >= 270) {
            showTemporaryOverlayMessage(
                `Point set ${savedPreset}%: ${savedBpm} BPM (Warning: >= 270 BPM — verify you aren't tapping double-time). Click Save to persist.`,
                3000
            );
        } else {
            showTemporaryOverlayMessage(
                `Point set ${savedPreset}%: ${savedBpm} BPM (click Save to persist)`,
                1800
            );
        }
    } finally {
        engine.setSavingPoint(false);
    }
}

function buildPresetButtons() {
    if (!els.presetsContainer) return;
    els.presetsContainer.innerHTML = '';

    const limit = engine.getEffectiveMaxLimit();
    const { calibratedBpms, selectedPreset } = engine.getState();

    for (const p of PRESETS) {
        const allowed = p <= limit;
        const btn = document.createElement('button');
        btn.textContent = `${p}%`;
        btn.className = 'preset-btn';
        btn.setAttribute('data-preset', p);
        btn.disabled = !allowed;

        if (calibratedBpms[p] !== undefined && calibratedBpms[p] !== null) {
            btn.style.border = '2px solid #4CAF50';
        } else {
            btn.style.border = '2px dashed #777';
        }

        if (!allowed) {
            btn.style.opacity = '0.4';
            btn.style.cursor = 'not-allowed';
            btn.title = `Disabled: exceeds Max Intensity Limit (${limit}%)`;
        }

        if (selectedPreset === p && allowed) {
            btn.classList.add('active');
        }

        addPressListener(btn, () => selectPreset(p, btn));
        els.presetsContainer.appendChild(btn);
    }
}

// ── Calibration Start/Stop ─────────────────────────────────────────────
export async function startCalibration() {
    const state = engine.getState();
    if (!state.selectedPreset || state.running || state.starting) return;

    engine.setStarting(true);
    spinner.ensureAudio();

    if (els.startBtn) els.startBtn.disabled = true;

    try {
        const limit = await fetchServerMaxLimit();
        if (limit !== null) engine.setServerMaxLimit(limit);

        if (!engine.getState().starting) return;

        const currentPreset = engine.getState().selectedPreset;
        if (!engine.isPresetAllowed(currentPreset)) {
            const effectiveLimit = engine.getEffectiveMaxLimit();
            handleLimitUpdate();
            showTemporaryOverlayMessage(
                `Cannot start ${currentPreset}% preset: Max Intensity Limit is ${effectiveLimit}%. Increase the limit in Settings first.`,
                3000
            );
            return;
        }

        engine.setRunning(true);
        engine.sendPresetIntensity(currentPreset);

        updateInfoDisplays();
        spinner.start();
        if (els.startBtn) els.startBtn.disabled = true;
        if (els.stopBtn) els.stopBtn.disabled = false;
    } finally {
        engine.setStarting(false);
    }
}

export function stopCalibration() {
    engine.setStarting(false);
    const { running, selectedPreset } = engine.getState();

    if (!running) {
        if (els.startBtn) {
            els.startBtn.disabled =
                !selectedPreset || !engine.isPresetAllowed(selectedPreset);
        }
        if (els.stopBtn) els.stopBtn.disabled = true;
        return;
    }

    engine.setRunning(false);
    spinner.stop();
    engine.sendStopCommand();

    updateInfoDisplays();
    if (els.startBtn) {
        els.startBtn.disabled =
            !selectedPreset || !engine.isPresetAllowed(selectedPreset);
    }
    if (els.stopBtn) els.stopBtn.disabled = true;
}

// ── Profiles ───────────────────────────────────────────────────────────
async function loadProfilesFromServer() {
    const data = await fetchCalibrationProfiles();
    if (!data) return;

    engine.setProfiles(data);
    if (!els.profileSelect) return;

    els.profileSelect.innerHTML = '';

    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = '(none)';
    els.profileSelect.appendChild(noneOpt);

    for (const name of Object.keys(data)) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        els.profileSelect.appendChild(opt);
    }
}

export async function saveProfileToServer(name) {
    if (!name || engine.getState().savingProfile) return false;
    engine.setSavingProfile(true);

    const bpms = engine.buildSavePayloadBpms();

    try {
        const ok = await saveCalibrationProfile(name, bpms);
        if (!ok) return false;

        engine.setProfileEntry(name, bpms);
        engine.setDirty(false);
        updateSaveButtonState();

        await loadProfilesFromServer();
        if (els.profileSelect) els.profileSelect.value = name;
        await applyProfile(name);
        return true;
    } finally {
        engine.setSavingProfile(false);
    }
}

function resetBpmsUi() {
    engine.resetAllBpms();
    updateSaveButtonState();
    clearTapsUi();

    enableManualBpmButtons(false);
    buildPresetButtons();

    if (els.selectedPreset) els.selectedPreset.textContent = '—';
    if (els.sentIntensity) els.sentIntensity.textContent = '—';
    if (els.theoreticalBpm) els.theoreticalBpm.textContent = '—';
    if (els.measuredBpm) els.measuredBpm.textContent = '—';
    if (els.savePointBtn) els.savePointBtn.disabled = true;
    if (els.startBtn && !engine.getState().running) {
        els.startBtn.disabled = true;
    }
    refreshDisplays();
}

export async function applyProfile(name) {
    const profile = engine.getProfile(name);
    if (!profile) {
        resetBpmsUi();
        setActiveProfileName('');
        updateSettingsActiveProfileDisplay();
        await syncActiveProfile({});
        return;
    }

    engine.applyProfileData(profile);
    updateSaveButtonState();
    setActiveProfileName(name);
    updateSettingsActiveProfileDisplay();
    buildPresetButtons();

    const syncPromise = syncActiveProfile(profile);

    const first = engine.findFirstAllowedCalibratedPreset();
    if (first && els.presetsContainer) {
        const btn = els.presetsContainer.querySelector(
            `button[data-preset="${first}"]`
        );
        if (btn) selectPreset(first, btn);
    } else {
        engine.setSelectedPreset(null);
        enableManualBpmButtons(false);
        if (els.startBtn && !engine.getState().running) {
            els.startBtn.disabled = true;
        }
        updateInfoDisplays();
    }

    refreshDisplays();
    await syncPromise;
}

function getProfileName() {
    return els.profileName?.value.trim() || els.profileSelect?.value || '';
}

// ── Event Binding ──────────────────────────────────────────────────────
function bindEventListeners() {
    if (listenersBound) return;
    listenersBound = true;

    if (els.startBtn) addPressListener(els.startBtn, startCalibration);
    if (els.stopBtn) addPressListener(els.stopBtn, stopCalibration);
    if (els.resetBtn) addPressListener(els.resetBtn, clearTapsUi);
    if (els.syncSpinnerBtn) {
        addPressListener(els.syncSpinnerBtn, () =>
            spinner.reset(true, engine.getState().running)
        );
    }
    if (els.savePointBtn) addPressListener(els.savePointBtn, savePoint);

    if (els.bpmDec5Btn) {
        addPressListener(els.bpmDec5Btn, () => handleAdjustManualBpm(-5));
    }
    if (els.bpmDecBtn) {
        addPressListener(els.bpmDecBtn, () => handleAdjustManualBpm(-1));
    }
    if (els.bpmIncBtn) {
        addPressListener(els.bpmIncBtn, () => handleAdjustManualBpm(1));
    }
    if (els.bpmInc5Btn) {
        addPressListener(els.bpmInc5Btn, () => handleAdjustManualBpm(5));
    }

    if (els.spinner) {
        addPressListener(els.spinner, handleSpinnerTap);
        els.spinner.addEventListener('keydown', (e) => {
            if (e.key === ' ' || e.key === 'Spacebar') {
                e.preventDefault();
                handleSpinnerTap();
            }
        });
    }

    if (els.profileSelect) {
        els.profileSelect.addEventListener('change', () => {
            void applyProfile(els.profileSelect.value);
        });
    }

    if (els.profileName) {
        els.profileName.addEventListener('keyup', async (e) => {
            if (e.key === 'Enter') {
                const name = els.profileName.value.trim();
                if (!name) return;
                const saved = await saveProfileToServer(name);
                if (saved) {
                    els.profileName.value = '';
                    showTemporaryOverlayMessage(
                        `Profile "${name}" saved & active!`,
                        2500
                    );
                } else {
                    showTemporaryOverlayMessage(
                        `Failed to save profile "${name}".`,
                        2500
                    );
                }
            }
        });
    }

    if (els.saveProfileBtn) {
        addPressListener(els.saveProfileBtn, async () => {
            const name = getProfileName();
            if (!name) {
                showTemporaryOverlayMessage(
                    'Please enter a profile name',
                    2000
                );
                return;
            }
            const saved = await saveProfileToServer(name);
            if (saved) {
                if (els.profileName) els.profileName.value = '';
                showTemporaryOverlayMessage(
                    `Profile "${name}" saved & active!`,
                    2500
                );
            } else {
                showTemporaryOverlayMessage(
                    `Failed to save profile "${name}".`,
                    2500
                );
            }
        });
    }

    window.addEventListener('max-intensity-limit-changed', (e) => {
        const val = Number(e.detail?.limit);
        if (Number.isFinite(val)) {
            engine.setServerMaxLimit(val);
        }
        handleLimitUpdate();
    });

    window.addEventListener('ws-status', async (e) => {
        if (e.detail?.status === 'connected') {
            const limit = await fetchServerMaxLimit();
            if (limit !== null) engine.setServerMaxLimit(limit);
            handleLimitUpdate();
        }
    });
}

// ── Public API ─────────────────────────────────────────────────────────
export async function setupCalibration() {
    initElements();
    bindEventListeners();

    engine.resetAllBpms();
    updateSaveButtonState();

    const limit = await fetchServerMaxLimit();
    if (limit !== null) engine.setServerMaxLimit(limit);

    buildPresetButtons();
    renderMappingList();

    const mapping = await fetchBpmMapping();
    if (mapping) {
        engine.setBpmMapping(mapping.points, mapping.lut);
    }

    await loadProfilesFromServer();

    const activeName = getActiveProfileName();
    if (activeName && engine.getProfile(activeName)) {
        if (els.profileSelect) els.profileSelect.value = activeName;
        await applyProfile(activeName);
    } else if (els.profileSelect && els.profileSelect.value) {
        await applyProfile(els.profileSelect.value);
    } else {
        updateSettingsActiveProfileDisplay();
    }

    const { selectedPreset } = engine.getState();

    if (els.stopBtn) els.stopBtn.disabled = true;
    if (els.startBtn) {
        els.startBtn.disabled =
            !selectedPreset || !engine.isPresetAllowed(selectedPreset);
    }
    if (els.savePointBtn) els.savePointBtn.disabled = true;
    enableManualBpmButtons(
        Boolean(selectedPreset) && engine.isPresetAllowed(selectedPreset)
    );

    if (els.selectedPreset) {
        els.selectedPreset.textContent = selectedPreset
            ? `${selectedPreset}`
            : '—';
    }
    if (els.sentIntensity) els.sentIntensity.textContent = '—';
    if (els.theoreticalBpm) {
        els.theoreticalBpm.textContent = selectedPreset
            ? String(roundBpm(engine.intensityToBpm(selectedPreset)))
            : '—';
    }
    if (els.measuredBpm) els.measuredBpm.textContent = '—';

    clearTapsUi();
    refreshDisplays();
}
