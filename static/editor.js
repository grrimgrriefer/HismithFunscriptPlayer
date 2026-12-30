// static/editor.js

import {
    toVideoUrl,
    toFunscriptUrl,
    intensityToColor,
    volatilityToColor,
    formatDuration
} from './utils.js';
import { showTemporaryOverlayMessage } from './utils_ui.js';

// ── Constants ──────────────────────────────────────────────────────────

const VIEW_WINDOW_MS = 10000;
const CLICK_RADIUS_MS = 100;
const MAX_UNDO_HISTORY = 200;
const VARIANT_NAME_REGEX = /^[a-zA-Z0-9_-]+$/;

// ── DOM Elements ───────────────────────────────────────────────────────

const video = document.getElementById('editor-video');
const canvas = document.getElementById('editor-canvas');
const ctx = canvas.getContext('2d');
const tapBtn = document.getElementById('tap-button');
const undoBtn = document.getElementById('undo-button');
const deleteBtn = document.getElementById('delete-button');
const saveBtn = document.getElementById('save-button');
const counter = document.getElementById('action-counter');
const variantInput = document.getElementById('variant-input');
const variantList = document.getElementById('variant-list');

// ── State ──────────────────────────────────────────────────────────────

const state = {
    baseTapsMs: [],
    variant: [],
    currentVariant: '',
    diskVariants: [],
    draftVariants: new Set(),
    isCreatingVariant: false,
    selected: new Set(),
    undoStack: [],
    isDirty: false,
    videoPath: '',
    videoTags: {
        female: false,
        male: false,
        trans: false,
        female_male: false,
        male_trans: false,
        female_trans: false
    },
    tagsSaving: false,
    raf: null,
    dragging: false,
    selecting: false,
    selectionStartX: 0,
    selectionEndX: 0,
    dragStartMouseMs: 0,
    dragSnapshotEditing: [],
    dragSelectedTaps: [],
    dragUnselectedTaps: [],
    dragHasMoved: false,
    calcDebounceTimer: null,
    baseActions: [],
    editingActions: [],
    pendingVolatilityData: null
};

// ── Utilities ──────────────────────────────────────────────────────────

const isEditingVariant = () =>
    Boolean(
        state.currentVariant &&
        state.currentVariant !== '' &&
        state.currentVariant !== 'original'
    );

const getActiveVariantKey = () =>
    isEditingVariant() ? state.currentVariant : 'original';

const getEditingArray = () =>
    isEditingVariant() ? state.variant : state.baseTapsMs;

const setEditingArray = (arr) => {
    if (isEditingVariant()) state.variant = arr;
    else state.baseTapsMs = arr;
};

const dedupeAndSort = (arr) => Array.from(new Set(arr)).sort((a, b) => a - b);

function arraysEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function isTypingTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName?.toUpperCase() ?? '';
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
        const type = (target.type || 'text').toLowerCase();
        return !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(
            type
        );
    }
    return false;
}

async function fetchJson(url) {
    try {
        const resp = await fetch(url);
        if (!resp.ok) return undefined;
        return await resp.json();
    } catch (e) {
        console.error(e);
        return undefined;
    }
}

function extractActionsFromResponse(data, variantName) {
    if (!data) return [];
    if (variantName && data[variantName]?.actions)
        return data[variantName].actions;
    if (data.original?.actions) return data.original.actions;
    if (Array.isArray(data.actions)) return data.actions;
    return [];
}

function getViewStartMs() {
    return Math.max(0, video.currentTime * 1000 - VIEW_WINDOW_MS / 2);
}

function msToPx(ms) {
    return ((ms - getViewStartMs()) / VIEW_WINDOW_MS) * canvas.width;
}

function pxToMs(px) {
    return Math.round((px / canvas.width) * VIEW_WINDOW_MS + getViewStartMs());
}

function getCanvasLocalX(mouseEvent) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return 0;
    return ((mouseEvent.clientX - rect.left) / rect.width) * canvas.width;
}

function syncVariantQueryParam(variant) {
    const url = new URL(window.location.href);
    if (variant && variant !== 'original') {
        url.searchParams.set('variant', variant);
    } else {
        url.searchParams.delete('variant');
    }
    window.history.replaceState({}, '', url.toString());
}

function hslWithAlpha(hsl, alpha) {
    return hsl.replace('hsl', 'hsla').replace(')', `, ${alpha})`);
}

// ── Video Tags ─────────────────────────────────────────────────────────

function renderTagToggles() {
    const buttons = document.querySelectorAll(
        '#video-tags-controls .tag-toggle-btn'
    );
    buttons.forEach((btn) => {
        const active = Boolean(state.videoTags[btn.dataset.tag]);
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
    });
}

function normalizeTagsPayload(data) {
    return {
        female: Boolean(data?.female),
        male: Boolean(data?.male),
        trans: Boolean(data?.trans),
        female_male: Boolean(data?.female_male),
        male_trans: Boolean(data?.male_trans),
        female_trans: Boolean(data?.female_trans)
    };
}

async function loadVideoTags() {
    const data = await fetchJson(
        `/api/video-stats/tags?video=${encodeURIComponent(state.videoPath)}`
    );
    state.videoTags = normalizeTagsPayload(data);
    renderTagToggles();
}

async function toggleVideoTag(tagKey) {
    if (state.tagsSaving || !(tagKey in state.videoTags)) return;

    const prev = { ...state.videoTags };
    state.videoTags[tagKey] = !state.videoTags[tagKey];
    state.tagsSaving = true;
    renderTagToggles();

    try {
        const res = await fetch('/api/video-stats/tags', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                video_path: state.videoPath,
                ...state.videoTags
            })
        });
        if (!res.ok) throw new Error(await res.text());
        const updated = await res.json();
        state.videoTags = normalizeTagsPayload(updated?.tags);
        renderTagToggles();
    } catch (err) {
        console.error('Failed to save video tags:', err);
        state.videoTags = prev;
        renderTagToggles();
        showTemporaryOverlayMessage(
            'Failed to save video tags (server storage may be read-only).',
            2500
        );
    } finally {
        state.tagsSaving = false;
    }
}

// ── Undo History ───────────────────────────────────────────────────────

function updateUndoButton() {
    if (undoBtn) {
        undoBtn.disabled = state.undoStack.length === 0;
    }
}

function pushUndoSnapshot(snapshot) {
    state.undoStack.push([...snapshot]);
    if (state.undoStack.length > MAX_UNDO_HISTORY) {
        state.undoStack.shift();
    }
    state.isDirty = true;
    updateUndoButton();
}

function clearUndoHistory() {
    state.undoStack = [];
    state.isDirty = false;
    updateUndoButton();
}

// ── Variant Radio UI ───────────────────────────────────────────────────

function ensureVariantStyles() {
    if (document.getElementById('editor-variant-styles')) return;

    const style = document.createElement('style');
    style.id = 'editor-variant-styles';
    style.textContent = `
        .variant-selector {
            display: inline-flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
        }
        .variant-radio-pill {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 10px;
            border-radius: 6px;
            border: 1px solid #444;
            background: #252525;
            color: #dcdcdc;
            font-size: 0.9rem;
            cursor: pointer;
            user-select: none;
            transition: border-color 0.15s, background-color 0.15s;
        }
        .variant-radio-pill:hover {
            border-color: #666;
            background: #2e2e2e;
        }
        .variant-radio-pill.active {
            border-color: #4caf50;
            background: rgba(76, 175, 80, 0.16);
            color: #fff;
            font-weight: 600;
        }
        .variant-radio-pill input[type="radio"] {
            margin: 0;
            accent-color: #4caf50;
            cursor: pointer;
        }
        .variant-badge {
            font-size: 0.72rem;
            opacity: 0.7;
            font-weight: normal;
        }
        .variant-new-btn {
            padding: 4px 10px;
            border-radius: 6px;
            border: 1px dashed #666;
            background: transparent;
            color: #ccc;
            font-size: 0.85rem;
            cursor: pointer;
        }
        .variant-new-btn:hover {
            border-color: #ffd54f;
            color: #ffd54f;
        }
        .variant-new-form {
            display: inline-flex;
            align-items: center;
            gap: 4px;
        }
        .variant-new-input {
            width: 130px;
            padding: 4px 8px;
            border-radius: 4px;
            border: 1px solid #666;
            background: #1a1a1a;
            color: #fff;
            font-size: 0.85rem;
        }
        .variant-new-action-btn {
            padding: 4px 8px;
            border-radius: 4px;
            border: 1px solid #555;
            background: #333;
            color: #fff;
            font-size: 0.8rem;
            cursor: pointer;
        }
        .variant-new-action-btn.primary {
            border-color: #4caf50;
            background: #2e7d32;
        }
    `;
    document.head.appendChild(style);
}

function getOrCreateVariantContainer() {
    let container = document.getElementById('variant-selector');
    if (container) return container;

    ensureVariantStyles();
    container = document.createElement('div');
    container.id = 'variant-selector';
    container.className = 'variant-selector';

    if (variantList) {
        variantList.remove();
    }

    if (variantInput) {
        variantInput.removeAttribute('list');
        variantInput.setAttribute('autocomplete', 'off');
        variantInput.style.display = 'none';
        variantInput.insertAdjacentElement('afterend', container);
    } else if (counter) {
        counter.insertAdjacentElement('beforebegin', container);
    }

    return container;
}

function getOrderedVariants() {
    const others = new Set();
    for (const v of state.diskVariants) {
        if (v && v !== 'original') others.add(v);
    }
    for (const v of state.draftVariants) {
        if (v && v !== 'original') others.add(v);
    }
    return [
        'original',
        ...Array.from(others).sort((a, b) => a.localeCompare(b))
    ];
}

async function switchVariant(targetVariant) {
    const normalized =
        targetVariant === 'original' || !targetVariant ? '' : targetVariant;
    const currentKey = getActiveVariantKey();
    const nextKey = normalized || 'original';

    if (nextKey === currentKey) return;

    if (state.isDirty) {
        const proceed = window.confirm(
            'You have unsaved changes. Discard them and switch variant?'
        );
        if (!proceed) {
            renderVariantSelector();
            return;
        }
    }

    // Remove abandoned empty draft variants when switching away
    if (
        isEditingVariant() &&
        !state.diskVariants.includes(state.currentVariant)
    ) {
        state.draftVariants.delete(state.currentVariant);
    }

    state.currentVariant = normalized;
    if (variantInput) {
        variantInput.value = normalized;
    }

    clearUndoHistory();
    syncVariantQueryParam(normalized);
    await loadFunscript();
}

function renderVariantSelector() {
    const container = getOrCreateVariantContainer();
    container.replaceChildren();

    const activeKey = getActiveVariantKey();
    const variants = getOrderedVariants();

    for (const v of variants) {
        const label = document.createElement('label');
        label.className = `variant-radio-pill${v === activeKey ? ' active' : ''}`;

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'funscript-variant-radio';
        radio.value = v;
        radio.checked = v === activeKey;
        radio.addEventListener('change', () => {
            radio.blur();
            switchVariant(v);
        });

        const textSpan = document.createElement('span');
        textSpan.textContent = v;

        label.appendChild(radio);
        label.appendChild(textSpan);

        const existsOnDisk = state.diskVariants.includes(v);
        if (!existsOnDisk) {
            const badge = document.createElement('span');
            badge.className = 'variant-badge';
            badge.textContent = v === 'original' ? '(new)' : '(unsaved)';
            label.appendChild(badge);
        }

        container.appendChild(label);
    }

    if (state.isCreatingVariant) {
        const form = document.createElement('div');
        form.className = 'variant-new-form';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'variant-new-input';
        input.name = `new-variant-${Date.now()}`;
        input.placeholder = 'e.g. hard, chill';
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('autocorrect', 'off');
        input.setAttribute('autocapitalize', 'off');
        input.setAttribute('spellcheck', 'false');

        const confirmCreate = async () => {
            const name = input.value.trim();
            if (!name) {
                state.isCreatingVariant = false;
                renderVariantSelector();
                return;
            }
            if (name !== 'original' && !VARIANT_NAME_REGEX.test(name)) {
                showTemporaryOverlayMessage(
                    "Invalid variant name. Use letters, numbers, '_' or '-'."
                );
                input.focus();
                return;
            }

            if (name !== 'original' && !state.diskVariants.includes(name)) {
                state.draftVariants.add(name);
            }
            state.isCreatingVariant = false;
            await switchVariant(name);
        };

        const createBtn = document.createElement('button');
        createBtn.type = 'button';
        createBtn.className = 'variant-new-action-btn primary';
        createBtn.textContent = 'Create';
        createBtn.addEventListener('click', confirmCreate);

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'variant-new-action-btn';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
            state.isCreatingVariant = false;
            renderVariantSelector();
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmCreate();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                state.isCreatingVariant = false;
                renderVariantSelector();
            }
        });

        form.appendChild(input);
        form.appendChild(createBtn);
        form.appendChild(cancelBtn);
        container.appendChild(form);

        requestAnimationFrame(() => input.focus());
    } else {
        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.className = 'variant-new-btn';
        newBtn.textContent = '+ New';
        newBtn.title = 'Create a new funscript variant for this video';
        newBtn.addEventListener('click', () => {
            newBtn.blur();
            state.isCreatingVariant = true;
            renderVariantSelector();
        });
        container.appendChild(newBtn);
    }
}

// ── Data Loading ───────────────────────────────────────────────────────

async function loadFunscript() {
    const baseUrl = toFunscriptUrl(state.videoPath);

    const listData = await fetchJson(`${baseUrl}?list=1`);
    state.diskVariants = Array.isArray(listData?.variants)
        ? listData.variants
        : [];

    if (
        isEditingVariant() &&
        state.diskVariants.includes(state.currentVariant)
    ) {
        state.draftVariants.delete(state.currentVariant);
    }

    renderVariantSelector();

    const baseData = await fetchJson(baseUrl);
    state.baseTapsMs = (extractActionsFromResponse(baseData, 'original') || [])
        .filter((a) => a.pos === 100)
        .map((a) => a.at)
        .sort((a, b) => a - b);

    const baseStats = await fetchDraftIntensity(state.baseTapsMs);
    state.baseActions = baseStats?.actions || [];

    state.variant = [];
    if (isEditingVariant()) {
        if (state.diskVariants.includes(state.currentVariant)) {
            const vdata = await fetchJson(
                `${baseUrl}?variant=${encodeURIComponent(state.currentVariant)}`
            );
            state.variant = (
                extractActionsFromResponse(vdata, state.currentVariant) || []
            )
                .filter((a) => a.pos === 100)
                .map((a) => a.at)
                .sort((a, b) => a - b);
        }

        const variantStats = await fetchDraftIntensity(state.variant);
        applyIntensityStats(variantStats);
    } else {
        applyIntensityStats(baseStats);
    }

    state.selected.clear();
    clearUndoHistory();
    updateCounter(false);
    draw();
}

// ── Unified Intensity Draft API Helper ─────────────────────────────────

async function fetchDraftIntensity(taps) {
    try {
        const res = await fetch('/api/funscripts/calculate-draft-intensity', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taps })
        });
        if (!res.ok) return null;
        return await res.json();
    } catch (e) {
        console.error('Failed to calculate draft intensity:', e);
        return null;
    }
}

function applyIntensityStats(stats) {
    const s = stats || {
        peak: 0,
        average: 0,
        volatility: 0,
        actions: [],
        sections: []
    };
    state.editingActions = s.actions || [];

    const peakEl = document.getElementById('editor-peak-val');
    const avgEl = document.getElementById('editor-avg-val');

    if (peakEl) {
        peakEl.textContent = Math.round(s.peak || 0);
        peakEl.style.color = intensityToColor(s.peak || 0);
    }
    if (avgEl) {
        avgEl.textContent = Math.round(s.average || 0);
        avgEl.style.color = intensityToColor(s.average || 0);
    }

    state.pendingVolatilityData = {
        volatility: s.volatility || 0,
        sections: s.sections || []
    };

    if (video.paused) {
        applyVolatilityUI();
    }

    draw();
}

// ── UI Updates ─────────────────────────────────────────────────────────

function updateCounter(triggerFetch = true) {
    const editing = getEditingArray();
    counter.textContent = isEditingVariant()
        ? `Taps: ${editing.length} (variant: ${state.currentVariant}) — Original: ${state.baseTapsMs.length}`
        : `Taps: ${editing.length}`;

    if (triggerFetch) {
        clearTimeout(state.calcDebounceTimer);
        state.calcDebounceTimer = setTimeout(async () => {
            applyIntensityStats(await fetchDraftIntensity(editing));
        }, 150);
    }
}

// ── Actions ────────────────────────────────────────────────────────────

function handleTap() {
    const now = Math.round(video.currentTime * 1000);
    const editing = getEditingArray();
    if (editing.includes(now)) return;

    pushUndoSnapshot(editing);
    editing.push(now);
    setEditingArray(dedupeAndSort(editing));
    updateCounter();
    draw();
}

function handleUndo() {
    if (state.undoStack.length === 0) return;

    const previous = state.undoStack.pop();
    setEditingArray(previous);

    const restoredSet = new Set(previous);
    state.selected = new Set(
        Array.from(state.selected).filter((t) => restoredSet.has(t))
    );
    state.isDirty = state.undoStack.length > 0;

    updateUndoButton();
    updateCounter();
    draw();
}

function handleDeleteSelected() {
    if (state.selected.size === 0) return;

    const editing = getEditingArray();
    const filtered = editing.filter((t) => !state.selected.has(t));
    if (filtered.length === editing.length) return;

    pushUndoSnapshot(editing);
    setEditingArray(dedupeAndSort(filtered));
    state.selected.clear();
    updateCounter();
    draw();
}

async function handleSave() {
    const taps = dedupeAndSort(getEditingArray());
    if (taps.length < 1) {
        showTemporaryOverlayMessage('Not enough taps to create a funscript.');
        return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    try {
        const variantVal = isEditingVariant() ? state.currentVariant : null;
        const res = await fetch('/api/funscripts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                video_path: state.videoPath,
                taps,
                variant: variantVal
            })
        });
        if (!res.ok) throw new Error(`Failed to save: ${await res.text()}`);

        if (variantVal) {
            state.draftVariants.delete(variantVal);
        }
        syncVariantQueryParam(variantVal);
        clearUndoHistory();
        await loadFunscript();
        showTemporaryOverlayMessage('Funscript saved successfully!');
    } catch (err) {
        console.error(err);
        alert(err.message);
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save Funscript';
    }
}

// ── Volatility heatmap──────────────────────────────────────────────────

function createSectionListItem(sec, idx) {
    const avgColor = intensityToColor(sec.mean_intensity);
    const peakColor = intensityToColor(sec.peak_intensity);

    const item = document.createElement('div');
    item.className = 'section-item';
    item.style.borderLeftColor = avgColor;

    const idxSpan = document.createElement('span');
    idxSpan.className = 'section-idx';
    idxSpan.textContent = `#${idx + 1}`;

    const timingDiv = document.createElement('div');
    timingDiv.className = 'section-timing';

    const rangeSpan = document.createElement('span');
    rangeSpan.className = 'section-range';
    rangeSpan.textContent = `${formatDuration(sec.start)} – ${formatDuration(sec.end)}`;

    const durSpan = document.createElement('span');
    durSpan.className = 'section-dur';
    durSpan.textContent = `(${sec.duration.toFixed(1)}s)`;

    timingDiv.append(rangeSpan, durSpan);

    const avgBadge = document.createElement('span');
    avgBadge.className = 'section-avg-badge';
    avgBadge.style.backgroundColor = hslWithAlpha(avgColor, 0.18);
    avgBadge.style.borderColor = hslWithAlpha(avgColor, 0.6);
    avgBadge.style.color = avgColor;
    avgBadge.textContent = `🌡️ ${Math.round(sec.mean_intensity)}`;

    const peakBtn = document.createElement('button');
    peakBtn.type = 'button';
    peakBtn.className = 'section-peak-btn';
    peakBtn.style.backgroundColor = hslWithAlpha(peakColor, 0.22);
    peakBtn.style.borderColor = hslWithAlpha(peakColor, 0.75);
    peakBtn.style.color = peakColor;
    peakBtn.title = 'Click to jump to Peak on timeline';
    peakBtn.textContent = `🔺 ${Math.round(sec.peak_intensity)}`;

    peakBtn.onclick = (e) => {
        e.stopPropagation();
        const peakPair = getSectionPeakTaps(sec, getEditingArray());
        if (peakPair) {
            video.currentTime = (peakPair.t1 + peakPair.t2) / 2000;
            draw();
        }
    };

    item.append(idxSpan, timingDiv, avgBadge, peakBtn);
    item.onclick = () => {
        video.currentTime = sec.start;
        draw();
    };

    return item;
}

function updateActiveSectionHighlight(currentTimeSec) {
    if (!state.pendingVolatilityData?.sections) return;
    const sections = state.pendingVolatilityData.sections;

    let activeIdx = -1;
    sections.forEach((sec, idx) => {
        if (currentTimeSec >= sec.start && currentTimeSec < sec.end) {
            activeIdx = idx;
        }
    });

    const heatmap = document.getElementById('volatility-heatmap');
    if (heatmap) {
        Array.from(heatmap.children).forEach((child, idx) => {
            child.classList.toggle('active', idx === activeIdx);
        });
    }

    const listEl = document.getElementById('volatility-sections-list');
    if (listEl) {
        Array.from(listEl.children).forEach((child, idx) => {
            const isActive = idx === activeIdx;
            child.classList.toggle('active', isActive);
        });
    }

    const activeTextEl = document.getElementById('active-sec-text');
    if (activeTextEl) {
        if (activeIdx >= 0) {
            const sec = sections[activeIdx];
            const idxEl = document.createElement('strong');
            idxEl.style.color = 'var(--accent-yellow)';
            idxEl.textContent = `#${activeIdx + 1}`;

            const durEl = document.createElement('strong');
            durEl.textContent = `${sec.duration.toFixed(1)}s`;

            const avgEl = document.createElement('strong');
            avgEl.textContent = String(Math.round(sec.mean_intensity));

            const peakEl = document.createElement('strong');
            peakEl.textContent = String(Math.round(sec.peak_intensity));

            activeTextEl.replaceChildren(
                idxEl,
                document.createTextNode(
                    ` (${formatDuration(sec.start)}–${formatDuration(sec.end)}, Duration: `
                ),
                durEl,
                document.createTextNode(', 🌡️ Avg: '),
                avgEl,
                document.createTextNode(', 🔺 Peak: '),
                peakEl,
                document.createTextNode(')')
            );
        } else {
            activeTextEl.textContent = '—';
        }
    }
}

function applyVolatilityUI() {
    if (!state.pendingVolatilityData) return;
    const { volatility, sections } = state.pendingVolatilityData;

    const volEl = document.getElementById('editor-vol-val');
    const heatmapEl = document.getElementById('volatility-heatmap');
    const statusEl = document.getElementById('volatility-status');
    const sectionsCountEl = document.getElementById('editor-sections-count');
    const sectionsListEl = document.getElementById('volatility-sections-list');

    if (volEl) {
        volEl.textContent = Number(volatility || 0).toFixed(1);
        volEl.style.color = volatilityToColor(volatility || 0);
    }

    if (statusEl) {
        statusEl.textContent = video.paused
            ? '(updated)'
            : '(updates when paused)';
    }

    if (sectionsCountEl) {
        sectionsCountEl.textContent = sections ? sections.length : 0;
    }

    if (heatmapEl) heatmapEl.replaceChildren();
    if (sectionsListEl) sectionsListEl.replaceChildren();

    if (!sections || sections.length === 0) {
        updateActiveSectionHighlight(video.currentTime);
        return;
    }

    const totalDuration = sections.reduce((acc, s) => acc + s.duration, 0);
    if (totalDuration <= 0) {
        updateActiveSectionHighlight(video.currentTime);
        return;
    }

    sections.forEach((sec, idx) => {
        const div = document.createElement('div');
        div.className = 'heatmap-section';
        const pct = (sec.duration / totalDuration) * 100;
        div.style.width = `${pct.toFixed(2)}%`;
        div.style.backgroundColor = intensityToColor(sec.mean_intensity);

        const titleText = `Section #${idx + 1}: ${formatDuration(sec.start)} – ${formatDuration(sec.end)}\nDuration: ${sec.duration.toFixed(1)}s\n🌡️ Avg: ${Math.round(sec.mean_intensity)} | 🔺 Peak: ${Math.round(sec.peak_intensity)}`;
        div.setAttribute('title', titleText);
        div.onclick = () => {
            video.currentTime = sec.start;
            draw();
        };

        if (heatmapEl) heatmapEl.appendChild(div);
        if (sectionsListEl) {
            sectionsListEl.appendChild(createSectionListItem(sec, idx));
        }
    });

    updateActiveSectionHighlight(video.currentTime);
}

// ── Section Peak Detection ─────────────────────────────────────────────

/**
 * Finds the two consecutive taps with the shortest interval (highest BPM/intensity)
 * belonging to the given section.
 */
function getSectionPeakTaps(section, taps) {
    if (!taps || taps.length < 2) return null;

    const secStartMs = section.start * 1000;
    const secEndMs = section.end * 1000;

    let bestPair = null;
    let minInterval = Infinity;

    for (let i = 0; i < taps.length - 1; i++) {
        const t1 = taps[i];
        const t2 = taps[i + 1];
        const interval = t2 - t1;
        if (interval <= 0) continue;

        const mid = (t1 + t2) / 2;
        const inside =
            (mid >= secStartMs && mid <= secEndMs) ||
            (t1 >= secStartMs - 50 && t2 <= secEndMs + 50);

        if (inside && interval < minInterval) {
            minInterval = interval;
            bestPair = {
                t1,
                t2,
                interval,
                bpm: Math.round(60000 / interval)
            };
        }
    }

    if (!bestPair) {
        for (let i = 0; i < taps.length; i++) {
            if (taps[i] >= secStartMs && taps[i] <= secEndMs) {
                if (i > 0 && taps[i] - taps[i - 1] < minInterval) {
                    const intv = taps[i] - taps[i - 1];
                    minInterval = intv;
                    bestPair = {
                        t1: taps[i - 1],
                        t2: taps[i],
                        interval: intv,
                        bpm: Math.round(60000 / intv)
                    };
                }
                if (
                    i < taps.length - 1 &&
                    taps[i + 1] - taps[i] < minInterval
                ) {
                    const intv = taps[i + 1] - taps[i];
                    minInterval = intv;
                    bestPair = {
                        t1: taps[i],
                        t2: taps[i + 1],
                        interval: intv,
                        bpm: Math.round(60000 / intv)
                    };
                }
            }
        }
    }

    return bestPair;
}

/**
 * Renders the peak caliper bracket, badge, and glowing rings for each visible section.
 */
function drawSectionPeakIndicators() {
    if (!state.pendingVolatilityData?.sections) return;
    const sections = state.pendingVolatilityData.sections;
    const taps = getEditingArray();
    if (!taps || taps.length < 2) return;

    const viewStartMs = getViewStartMs();
    const viewEndMs = viewStartMs + VIEW_WINDOW_MS;
    const yDot = canvas.height * 0.1;

    sections.forEach((sec) => {
        const secStartMs = sec.start * 1000;
        const secEndMs = sec.end * 1000;
        if (secEndMs < viewStartMs || secStartMs > viewEndMs) return;

        const peak = getSectionPeakTaps(sec, taps);
        if (!peak) return;

        const x1 = msToPx(peak.t1);
        const x2 = msToPx(peak.t2);

        if (Math.max(x1, x2) < -80 || Math.min(x1, x2) > canvas.width + 80)
            return;

        const xMid = (x1 + x2) / 2;

        ctx.save();

        ctx.fillStyle = 'rgba(0, 229, 255, 0.07)';
        ctx.fillRect(
            x1,
            yDot - 14,
            Math.max(2, x2 - x1),
            canvas.height - yDot + 14
        );

        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(x1, yDot - 3);
        ctx.lineTo(x1, yDot - 11);
        ctx.lineTo(x2, yDot - 11);
        ctx.lineTo(x2, yDot - 3);
        ctx.stroke();

        const peakVal = Math.round(sec.peak_intensity || 0);
        const label = peakVal > 0 ? `▲ PEAK ${peakVal}` : '▲ PEAK';
        ctx.font = 'bold 9px sans-serif';
        const metrics = ctx.measureText(label);
        const badgeW = metrics.width + 8;
        const badgeH = 13;
        const badgeX = xMid - badgeW / 2;
        const badgeY = Math.max(1, yDot - 25);

        ctx.fillStyle = 'rgba(20, 25, 30, 0.9)';
        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 3);
        } else {
            ctx.rect(badgeX, badgeY, badgeW, badgeH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#00e5ff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, xMid, badgeY + badgeH / 2);

        ctx.strokeStyle = '#00e5ff';
        ctx.lineWidth = 2;
        ctx.shadowColor = '#00e5ff';
        ctx.shadowBlur = 6;
        ctx.beginPath();
        ctx.arc(x1, yDot, 8.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(x2, yDot, 8.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.restore();
    });
}

// ── Drawing ────────────────────────────────────────────────────────────

function drawWave(actions, color = '#4CAF50') {
    if (!actions || actions.length === 0) return;

    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;

    for (let i = 0; i < actions.length; i++) {
        const x = msToPx(actions[i].at);
        const y =
            canvas.height -
            (actions[i].pos / 100) * (canvas.height * 0.8) -
            canvas.height * 0.1;
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }

    ctx.stroke();
}

function drawTaps(list, interactive) {
    const y = canvas.height * 0.1;

    for (const at of list) {
        ctx.beginPath();
        ctx.arc(msToPx(at), y, 5, 0, Math.PI * 2);
        ctx.fillStyle = state.selected.has(at)
            ? 'yellow'
            : interactive
              ? '#f44336'
              : '#999';
        ctx.fill();
    }
}

function drawSectionsOnCanvas() {
    if (!state.pendingVolatilityData?.sections) return;
    const sections = state.pendingVolatilityData.sections;
    const viewStartMs = getViewStartMs();
    const viewEndMs = viewStartMs + VIEW_WINDOW_MS;

    sections.forEach((sec, idx) => {
        const secStartMs = sec.start * 1000;
        const secEndMs = sec.end * 1000;

        if (secEndMs < viewStartMs || secStartMs > viewEndMs) return;

        const xStart = Math.max(0, msToPx(secStartMs));
        const xEnd = Math.min(canvas.width, msToPx(secEndMs));
        const width = xEnd - xStart;

        if (width <= 0) return;

        ctx.save();
        ctx.fillStyle = intensityToColor(sec.mean_intensity);
        ctx.globalAlpha = 0.12;
        ctx.fillRect(xStart, 0, width, canvas.height);
        ctx.restore();

        const lineX = msToPx(secStartMs);
        if (lineX >= 0 && lineX <= canvas.width) {
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(lineX, 0);
            ctx.lineTo(lineX, canvas.height);
            ctx.stroke();
            ctx.restore();
        }

        const labelX = Math.max(lineX + 4, xStart + 4);
        if (labelX < xEnd - 20) {
            ctx.save();
            ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
            ctx.font = '10px sans-serif';
            ctx.fillText(
                `Sec #${idx + 1} (🌡️ Avg ${Math.round(sec.mean_intensity)}, 🔺 Peak ${Math.round(sec.peak_intensity)})`,
                labelX,
                14
            );
            ctx.restore();
        }
    });
}

function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const currentTimeMs = video.currentTime * 1000;

    drawSectionsOnCanvas();

    if (isEditingVariant() && state.baseActions && state.baseActions.length > 0)
        drawWave(state.baseActions, '#666');
    if (state.editingActions && state.editingActions.length > 0)
        drawWave(state.editingActions, '#4CAF50');

    drawSectionPeakIndicators();

    if (isEditingVariant()) {
        drawTaps(state.baseTapsMs, false);
        drawTaps(state.variant, true);
    } else {
        drawTaps(state.baseTapsMs, true);
    }

    // Playhead
    const playX = msToPx(currentTimeMs);
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, canvas.height);
    ctx.strokeStyle = 'red';
    ctx.stroke();

    // Selection box
    if (state.selecting) {
        ctx.fillStyle = 'rgba(255, 255, 0, 0.2)';
        ctx.fillRect(
            Math.min(state.selectionStartX, state.selectionEndX),
            0,
            Math.abs(state.selectionEndX - state.selectionStartX),
            canvas.height
        );
    }

    updateActiveSectionHighlight(video.currentTime);
}

// ── Animation Frame ────────────────────────────────────────────────────

function startRaf() {
    if (state.raf) cancelAnimationFrame(state.raf);
    const loop = () => {
        draw();
        state.raf = requestAnimationFrame(loop);
    };
    state.raf = requestAnimationFrame(loop);
}

function stopRaf() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = null;
}

// ── Canvas Interaction ─────────────────────────────────────────────────

function findPointAt(px) {
    const clickMs = pxToMs(px);
    let closest = null;
    let closestDist = CLICK_RADIUS_MS;

    for (const t of getEditingArray()) {
        const dist = Math.abs(t - clickMs);
        if (dist < closestDist) {
            closestDist = dist;
            closest = t;
        }
    }
    return closest;
}

function setupCanvasEvents() {
    canvas.addEventListener('mousedown', (e) => {
        const localX = getCanvasLocalX(e);
        const hit = findPointAt(localX);

        if (hit !== null) {
            if (!state.selected.has(hit)) {
                if (!e.ctrlKey && !e.metaKey) state.selected.clear();
                state.selected.add(hit);
            }

            const editing = getEditingArray();
            state.dragging = true;
            state.dragHasMoved = false;
            state.dragStartMouseMs = pxToMs(localX);
            state.dragSnapshotEditing = [...editing];
            state.dragSelectedTaps = editing.filter((t) =>
                state.selected.has(t)
            );
            state.dragUnselectedTaps = editing.filter(
                (t) => !state.selected.has(t)
            );
        } else {
            state.selecting = true;
            if (!e.ctrlKey && !e.metaKey) state.selected.clear();
            state.selectionStartX = localX;
            state.selectionEndX = localX;
        }

        draw();
    });

    window.addEventListener('mousemove', (e) => {
        if (!state.dragging && !state.selecting) return;

        const localX = getCanvasLocalX(e);

        if (state.dragging) {
            const delta = Math.round(pxToMs(localX) - state.dragStartMouseMs);
            if (delta !== 0) {
                state.dragHasMoved = true;
            }

            const movedSelected = state.dragSelectedTaps.map((t) =>
                Math.max(0, t + delta)
            );
            const combined = [
                ...state.dragUnselectedTaps,
                ...movedSelected
            ].sort((a, b) => a - b);

            setEditingArray(combined);
            state.selected = new Set(movedSelected);
            updateCounter();
        } else if (state.selecting) {
            state.selectionEndX = localX;
        }

        draw();
    });

    window.addEventListener('mouseup', () => {
        if (!state.dragging && !state.selecting) return;

        if (state.dragging) {
            const finalized = dedupeAndSort(getEditingArray());
            setEditingArray(finalized);

            const finalizedSet = new Set(finalized);
            state.selected = new Set(
                Array.from(state.selected).filter((t) => finalizedSet.has(t))
            );

            if (
                state.dragHasMoved &&
                !arraysEqual(state.dragSnapshotEditing, finalized)
            ) {
                pushUndoSnapshot(state.dragSnapshotEditing);
            }

            state.dragSnapshotEditing = [];
            state.dragSelectedTaps = [];
            state.dragUnselectedTaps = [];
            state.dragHasMoved = false;
        } else if (state.selecting) {
            const startMs = pxToMs(
                Math.min(state.selectionStartX, state.selectionEndX)
            );
            const endMs = pxToMs(
                Math.max(state.selectionStartX, state.selectionEndX)
            );

            for (const t of getEditingArray()) {
                if (t >= startMs && t <= endMs) state.selected.add(t);
            }
        }

        state.dragging = false;
        state.selecting = false;
        updateCounter();
        draw();
    });
}

// ── Event Binding ──────────────────────────────────────────────────────

function resizeCanvas() {
    canvas.width = canvas.offsetWidth;
    canvas.height = canvas.offsetHeight;
    draw();
}

function bind() {
    tapBtn.addEventListener('click', handleTap);
    undoBtn.addEventListener('click', handleUndo);
    deleteBtn.addEventListener('click', handleDeleteSelected);
    saveBtn.addEventListener('click', handleSave);

    document
        .querySelectorAll('#video-tags-controls .tag-toggle-btn')
        .forEach((btn) => {
            btn.addEventListener('click', () => {
                btn.blur();
                toggleVideoTag(btn.dataset.tag);
            });
        });

    document.addEventListener('keydown', (e) => {
        if (isTypingTarget(e.target)) return;

        if (
            (e.ctrlKey || e.metaKey) &&
            !e.shiftKey &&
            e.key.toLowerCase() === 'z'
        ) {
            e.preventDefault();
            handleUndo();
        } else if (e.code === 'Space') {
            e.preventDefault();
            handleTap();
        } else if (e.code === 'Delete' || e.code === 'Backspace') {
            e.preventDefault();
            handleDeleteSelected();
        }
    });

    window.addEventListener('beforeunload', (e) => {
        if (state.isDirty) {
            e.preventDefault();
            e.returnValue = '';
        }
    });

    video.addEventListener('play', startRaf);
    video.addEventListener('pause', () => {
        stopRaf();
        applyVolatilityUI();
    });
    video.addEventListener('seeked', draw);
    window.addEventListener('resize', resizeCanvas);

    setupCanvasEvents();
}

// ── Init ───────────────────────────────────────────────────────────────

async function init() {
    const params = new URLSearchParams(window.location.search);
    state.videoPath = params.get('video');

    if (!state.videoPath) {
        const errTitle = document.createElement('h1');
        errTitle.textContent = 'Error: No video specified.';
        document.body.replaceChildren(errTitle);
        return;
    }

    const urlVariant = (params.get('variant') || '').trim();
    if (urlVariant && urlVariant !== 'original') {
        state.currentVariant = urlVariant;
        state.draftVariants.add(urlVariant);
    }

    if (variantInput) {
        variantInput.value = state.currentVariant;
    }

    video.src = toVideoUrl(state.videoPath);
    await Promise.all([loadFunscript(), loadVideoTags()]);
    bind();
    resizeCanvas();
    draw();
}

document.addEventListener('DOMContentLoaded', init);
