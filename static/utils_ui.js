// static/utils_ui.js

import {
    toThumbnailUrl,
    formatVideoTitle,
    formatDuration,
    intensityToColor,
    volatilityToColor,
    relativeIntensityToColor
} from './utils.js';

export const VIDEO_TAG_DEFS = [
    { key: 'female', symbol: '♀️', label: 'Female (solo)' },
    { key: 'male', symbol: '♂️', label: 'Male (solo)' },
    { key: 'trans', symbol: '⚧️', label: 'Trans (solo)' },
    { key: 'female_male', symbol: '♂️♀️', label: 'Male & Female' },
    { key: 'male_trans', symbol: '♂️⚧️', label: 'Male & Trans' },
    { key: 'female_trans', symbol: '♀️⚧️', label: 'Female & Trans' }
];

export function createVideoTagsElement(
    tags,
    { className = 'video-tags' } = {}
) {
    if (!tags) return null;

    const active = VIDEO_TAG_DEFS.filter((t) => Boolean(tags[t.key]));
    if (active.length === 0) return null;

    const container = document.createElement('span');
    container.className = className;

    for (const def of active) {
        const span = document.createElement('span');
        span.className = `video-tag video-tag-${def.key}`;
        span.textContent = def.symbol;
        span.title = def.label;
        container.appendChild(span);
    }

    return container;
}

export function createColoredSpan(text, color, title = null) {
    const span = document.createElement('span');
    if (color) span.style.color = color;
    if (title) span.title = title;
    span.textContent = text;
    return span;
}

export function createUserStatsFragment(
    likes = 0,
    views = 0,
    { spaced = false } = {}
) {
    const frag = document.createDocumentFragment();
    const safeLikes = likes ?? 0;
    const safeViews = views ?? 0;
    const sep = spaced ? ' ' : '';

    frag.appendChild(
        createColoredSpan(
            `❤️${sep}${safeLikes}`,
            '#ff4081',
            `${safeLikes} likes`
        )
    );
    frag.appendChild(document.createTextNode(' '));
    frag.appendChild(
        createColoredSpan(`👁️${sep}${safeViews}`, '#aaa', `${safeViews} views`)
    );
    return frag;
}

export function createStatBadgesFragment(
    stats,
    {
        likes = 0,
        views = 0,
        mode = 'absolute',
        layout = 'inline',
        decimals = 0,
        showLabels = false,
        spacedIcons = false
    } = {}
) {
    const frag = document.createDocumentFragment();
    const s = stats || {};
    const isRelative = mode === 'relative';
    const iconSep = spacedIcons ? ' ' : '';

    const formatMetric = (
        val,
        { isVol = false, fallbackColor = 'rgba(255,255,255,0.75)' } = {}
    ) => {
        if (isRelative) {
            const num = Number(val ?? 0);
            const prefix = num > 0 ? '+' : '';
            return {
                text: `${prefix}${num.toFixed(decimals)}`,
                color: relativeIntensityToColor(num)
            };
        }
        if (!Number.isFinite(val)) {
            return {
                text: '—',
                color: fallbackColor
            };
        }
        const num = Number(val);
        const text =
            decimals > 0 || isVol
                ? num.toFixed(isVol && decimals === 0 ? 1 : decimals)
                : String(num);
        const color = isVol ? volatilityToColor(num) : intensityToColor(num);
        return { text, color };
    };

    const peakVal = isRelative ? s.delta_peak : s.peak;
    const avgVal = isRelative ? s.delta_avg : s.avg;
    const volVal = isRelative ? s.delta_volatility : s.volatility;

    const peak = formatMetric(peakVal, {
        fallbackColor: 'rgba(255,255,255,0.75)'
    });
    const avg = formatMetric(avgVal, {
        fallbackColor: 'rgba(255,255,255,0.5)'
    });
    const vol = formatMetric(volVal, {
        isVol: true,
        fallbackColor: 'rgba(255,255,255,0.5)'
    });

    const durText = s.duration ? formatDuration(s.duration) : '—';
    const durColor =
        layout === 'multiline'
            ? 'rgba(255,255,255,0.85)'
            : 'rgba(255,255,255,0.75)';

    const items = [
        createColoredSpan(
            `🔺${iconSep}${peak.text}${showLabels ? ' Peak' : ''}`,
            peak.color
        ),
        createColoredSpan(
            `🌡️${iconSep}${avg.text}${showLabels ? ' Avg' : ''}`,
            avg.color
        ),
        createColoredSpan(
            `⚡️${iconSep}${vol.text}${showLabels ? ' Vol' : ''}`,
            vol.color
        ),
        createColoredSpan(`⏱️${iconSep}${durText}`, durColor)
    ];

    const userStatsFrag = createUserStatsFragment(likes, views, {
        spaced: spacedIcons
    });
    if (layout === 'multiline') {
        const userWrapper = document.createElement('span');
        userWrapper.appendChild(userStatsFrag);
        items.push(userWrapper);
    } else {
        items.push(userStatsFrag);
    }

    items.forEach((item, idx) => {
        if (idx > 0) {
            frag.appendChild(
                layout === 'multiline'
                    ? document.createElement('br')
                    : document.createTextNode(' ')
            );
        }
        frag.appendChild(item);
    });

    return frag;
}

export function showTemporaryOverlayMessage(message, durationMs = 2000) {
    let overlay = document.getElementById('temporary-message-overlay');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'temporary-message-overlay';
        overlay.classList.add('temporary-message-overlay');
        document.body.appendChild(overlay);
    }

    overlay.textContent = message;
    overlay.style.whiteSpace = 'pre-wrap';

    void overlay.offsetWidth;
    overlay.style.opacity = '1';

    if (overlay.timeoutId) clearTimeout(overlay.timeoutId);
    if (overlay.removeTimeoutId) clearTimeout(overlay.removeTimeoutId);

    overlay.timeoutId = setTimeout(() => {
        overlay.style.opacity = '0';
        overlay.removeTimeoutId = setTimeout(() => {
            if (overlay.parentNode) {
                overlay.parentNode.removeChild(overlay);
            }
        }, 300); // fade out matches CSS transition
    }, durationMs);
}

let activeToast = null;
let activeToastVideoPath = null;
let toastDismissTimeout = null;

function dismissAutoLikeToast() {
    if (activeToast) {
        if (toastDismissTimeout) {
            clearTimeout(toastDismissTimeout);
            toastDismissTimeout = null;
        }
        const el = activeToast;
        activeToast = null;
        activeToastVideoPath = null;
        el.classList.add('fade-out');
        setTimeout(() => {
            if (el.parentNode) {
                el.parentNode.removeChild(el);
            }
        }, 300);
    }
}

export function markAutoLikeToastPrevious(newVideoPath) {
    if (
        activeToast &&
        activeToastVideoPath &&
        activeToastVideoPath !== newVideoPath
    ) {
        activeToast.classList.add('previous-video');
        const textEl = activeToast.querySelector('.autolike-text');
        if (textEl && !activeToast.classList.contains('cancelled')) {
            textEl.textContent = 'Auto-liked previous';
        }
        const tagEl = activeToast.querySelector('.autolike-thumb-tag');
        if (tagEl) {
            tagEl.textContent = 'Previous Video';
        }
    }
}

export function showAutoLikeToast({
    likes,
    onUndo,
    videoPath = '',
    videoTitle = '',
    durationMs = 10000
}) {
    dismissAutoLikeToast();

    activeToastVideoPath = videoPath;

    const toast = document.createElement('div');
    toast.id = 'autolike-toast';
    toast.className = 'autolike-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const displayTitle =
        videoTitle || formatVideoTitle(videoPath, null, 'Video');
    const thumbUrl = videoPath ? toThumbnailUrl(videoPath) : '';

    // Popover
    const popover = document.createElement('div');
    popover.className = 'autolike-thumb-popover';

    const thumbHeader = document.createElement('div');
    thumbHeader.className = 'autolike-thumb-header';

    const thumbTag = document.createElement('span');
    thumbTag.className = 'autolike-thumb-tag';
    thumbTag.textContent = 'Liked Video';
    thumbHeader.appendChild(thumbTag);
    popover.appendChild(thumbHeader);

    if (thumbUrl) {
        const thumbWrapper = document.createElement('div');
        thumbWrapper.className = 'autolike-thumb-img-wrapper';

        const thumbImg = document.createElement('img');
        thumbImg.className = 'autolike-thumb-img';
        thumbImg.src = thumbUrl;
        thumbImg.alt = displayTitle;
        thumbImg.loading = 'lazy';
        thumbImg.addEventListener('error', () => {
            thumbWrapper.style.display = 'none';
        });

        thumbWrapper.appendChild(thumbImg);
        popover.appendChild(thumbWrapper);
    }

    const thumbTitle = document.createElement('div');
    thumbTitle.className = 'autolike-thumb-title';
    thumbTitle.title = displayTitle;
    thumbTitle.textContent = displayTitle;
    popover.appendChild(thumbTitle);

    // Pill
    const pill = document.createElement('div');
    pill.className = 'autolike-pill';
    pill.title = 'Click or hover to expand';

    const heartEl = document.createElement('span');
    heartEl.className = 'autolike-heart';
    heartEl.textContent = '❤️';

    const textEl = document.createElement('span');
    textEl.className = 'autolike-text';
    textEl.textContent = 'Auto-liked';

    const expandable = document.createElement('div');
    expandable.className = 'autolike-expandable';

    const countEl = document.createElement('span');
    countEl.className = 'autolike-count';
    countEl.textContent = `(${likes})`;

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'autolike-undo-btn';
    undoBtn.textContent = 'Undo';

    expandable.appendChild(countEl);
    expandable.appendChild(undoBtn);
    pill.appendChild(heartEl);
    pill.appendChild(textEl);
    pill.appendChild(expandable);

    // Progress bar
    const progressTrack = document.createElement('div');
    progressTrack.className = 'autolike-progress-track';

    const progressBar = document.createElement('div');
    progressBar.className = 'autolike-progress-bar';
    progressTrack.appendChild(progressBar);

    toast.appendChild(popover);
    toast.appendChild(pill);
    toast.appendChild(progressTrack);

    document.body.appendChild(toast);
    activeToast = toast;

    let remainingMs = durationMs;
    let timerStart = Date.now();
    let isPaused = false;
    let isUndone = false;

    progressBar.style.animationDuration = `${durationMs}ms`;

    function startTimer() {
        if (isPaused || isUndone) return;
        timerStart = Date.now();
        toastDismissTimeout = setTimeout(() => {
            dismissAutoLikeToast();
        }, remainingMs);
        progressBar.style.animationPlayState = 'running';
    }

    function pauseTimer() {
        if (toastDismissTimeout) {
            clearTimeout(toastDismissTimeout);
            toastDismissTimeout = null;
        }
        const elapsed = Date.now() - timerStart;
        remainingMs = Math.max(500, remainingMs - elapsed);
        progressBar.style.animationPlayState = 'paused';
    }

    toast.addEventListener('mouseenter', () => {
        isPaused = true;
        pauseTimer();
    });

    toast.addEventListener('mouseleave', () => {
        isPaused = false;
        startTimer();
    });

    pill.addEventListener('click', () => {
        toast.classList.toggle('expanded');
    });

    undoBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (isUndone) return;
        isUndone = true;

        undoBtn.disabled = true;
        undoBtn.textContent = 'Undoing...';

        try {
            if (onUndo) await onUndo();
            undoBtn.textContent = 'Undone';
            textEl.textContent = 'Cancelled';
            toast.classList.add('cancelled');

            setTimeout(() => {
                dismissAutoLikeToast();
            }, 1200);
        } catch (err) {
            console.error('Failed to undo auto-like:', err);
            isUndone = false;
            undoBtn.disabled = false;
            undoBtn.textContent = 'Undo';
            showTemporaryOverlayMessage(
                'Failed to undo like (server storage may be read-only).',
                2500
            );
        }
    });

    startTimer();
}
