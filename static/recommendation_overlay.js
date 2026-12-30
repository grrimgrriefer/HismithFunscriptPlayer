// static/recommendation_overlay.js

import { toThumbnailUrl } from './utils.js';
import {
    createStatBadgesFragment,
    createVideoTagsElement
} from './utils_ui.js';
import { getUserStats, setSettingsButtonVisible } from './player_store.js';

const state = {
    nextVideoTimer: null,
    isOverlayVisible: false
};

function clearCountdownTimer() {
    if (state.nextVideoTimer) {
        clearTimeout(state.nextVideoTimer);
        state.nextVideoTimer = null;
    }
}

function hasAnyCandidate(candidates) {
    return Boolean(
        candidates?.lower || candidates?.similar || candidates?.higher
    );
}

function resetOverlayCards(
    labels = ['Lower', 'Similar', 'Higher'],
    showReplay = true
) {
    const btnSelectors = [
        '#next-lower-btn',
        '#next-similar-btn',
        '#next-higher-btn'
    ];

    btnSelectors.forEach((selector, idx) => {
        const btn = document.querySelector(selector);
        if (!btn) return;

        btn.disabled = true;
        btn.onclick = null;

        const labelEl = btn.querySelector('.next-label');
        if (labelEl) labelEl.textContent = labels[idx];

        const infoEl = btn.querySelector('.next-info');
        infoEl?.querySelector('.next-tags')?.remove();

        const thumbImg = btn.querySelector('.next-thumb');
        if (thumbImg) {
            thumbImg.removeAttribute('src');
            thumbImg.style.display = 'none';
        }

        const statsEl = btn.querySelector('.next-stats');
        if (statsEl) statsEl.textContent = 'Loading...';
    });

    const rerollBtn = document.getElementById('next-reroll-btn');
    if (rerollBtn) {
        rerollBtn.disabled = true;
        rerollBtn.onclick = null;
        rerollBtn.textContent = '🎲 Reroll';
    }

    const replayBtn = document.getElementById('next-replay-btn');
    if (replayBtn) {
        replayBtn.style.display = showReplay ? 'inline-block' : 'none';
        replayBtn.onclick = null;
    }
}

export function isOverlayVisible() {
    return state.isOverlayVisible;
}

export function hideNextVideoOverlay() {
    state.isOverlayVisible = false;
    clearCountdownTimer();

    document.getElementById('next-video-overlay')?.classList.add('hidden');
    resetOverlayCards();
    setSettingsButtonVisible(true);
}

function updateOverlayButtons(candidates, labels, statMode, onSelectVideo) {
    document.querySelector('#next-lower-btn .next-label').textContent =
        labels[0];
    document.querySelector('#next-similar-btn .next-label').textContent =
        labels[1];
    document.querySelector('#next-higher-btn .next-label').textContent =
        labels[2];

    const formatBtn = (id, candidate) => {
        const btn = document.getElementById(id);
        if (!btn) return;

        const thumbImg = btn.querySelector('.next-thumb');
        const infoEl = btn.querySelector('.next-info');
        const statsEl = btn.querySelector('.next-stats');
        infoEl?.querySelector('.next-tags')?.remove();

        if (!candidate) {
            btn.disabled = true;
            statsEl.textContent = 'N/A';
            if (thumbImg) thumbImg.style.display = 'none';
            btn.onclick = null;
            return;
        }

        btn.disabled = false;
        if (thumbImg) {
            thumbImg.style.display = 'block';
            thumbImg.src = toThumbnailUrl(candidate.path);
        }

        const userStats = getUserStats(candidate.path);
        const views = userStats?.views ?? candidate.views ?? 0;
        const likes = userStats?.likes ?? candidate.likes ?? 0;
        const tags = userStats?.tags ?? candidate.tags ?? null;

        const tagsEl = createVideoTagsElement(tags, { className: 'next-tags' });
        if (tagsEl && infoEl) {
            infoEl.insertBefore(tagsEl, statsEl);
        }

        statsEl.replaceChildren(
            createStatBadgesFragment(candidate, {
                likes,
                views,
                mode: statMode,
                layout: 'multiline',
                decimals: 1,
                showLabels: true,
                spacedIcons: true
            })
        );
        btn.onclick = () => onSelectVideo(candidate);
    };

    formatBtn('next-lower-btn', candidates.lower);
    formatBtn('next-similar-btn', candidates.similar);
    formatBtn('next-higher-btn', candidates.higher);
}

async function openRecommendationOverlay({
    title,
    labels,
    statMode,
    idlePrompt,
    baseExcluded = [],
    fetchCandidates,
    waitForCandidatesBeforeOpen = false,
    autoAdvance = false,
    showReplay = false,
    ensureVideoContainer = false,
    onSelectVideo,
    onReplay,
    onCancel
}) {
    if (!waitForCandidatesBeforeOpen && state.isOverlayVisible) return;

    const overlay = document.getElementById('next-video-overlay');
    const timerEl = document.getElementById('next-timer');
    if (!overlay) return;

    const excludedPaths = new Set(baseExcluded);

    const recordCandidates = (c) => {
        const paths = [c.lower?.path, c.similar?.path, c.higher?.path].filter(
            Boolean
        );
        const allAlreadyExcluded =
            paths.length > 0 && paths.every((p) => excludedPaths.has(p));
        if (allAlreadyExcluded) {
            excludedPaths.clear();
            for (const p of baseExcluded) {
                excludedPaths.add(p);
            }
        }
        paths.forEach((p) => excludedPaths.add(p));
    };

    const prepareOverlayUi = () => {
        state.isOverlayVisible = true;
        clearCountdownTimer();

        const titleEl =
            document.getElementById('next-overlay-title') ||
            overlay.querySelector('h3');
        if (titleEl) titleEl.textContent = title;
        if (timerEl) timerEl.textContent = 'Loading recommendations...';

        resetOverlayCards(labels, showReplay);
        overlay.classList.remove('hidden');
        if (ensureVideoContainer) {
            document
                .getElementById('video-container')
                ?.classList.remove('hidden');
        }

        if (document.fullscreenElement) {
            document.exitFullscreen()?.catch(() => {});
        }
    };

    let candidates;
    if (waitForCandidatesBeforeOpen) {
        candidates = await fetchCandidates(excludedPaths);
        if (!hasAnyCandidate(candidates)) return;
        prepareOverlayUi();
    } else {
        prepareOverlayUi();
        candidates = await fetchCandidates(excludedPaths);
        if (!state.isOverlayVisible) return;
    }

    recordCandidates(candidates);
    updateOverlayButtons(candidates, labels, statMode, onSelectVideo);

    const startTimer = () => {
        clearCountdownTimer();
        let timeLeft = 6;
        const fallbackCandidate =
            candidates.similar || candidates.higher || candidates.lower;

        const tick = () => {
            if (!state.isOverlayVisible) return;
            if (timerEl) {
                timerEl.textContent = `Starting random video in ${timeLeft}s...`;
            }
            if (timeLeft <= 0) {
                if (fallbackCandidate) onSelectVideo(fallbackCandidate);
                else hideNextVideoOverlay();
                return;
            }
            timeLeft--;
            state.nextVideoTimer = setTimeout(tick, 1000);
        };
        tick();
    };

    const rerollBtn = document.getElementById('next-reroll-btn');
    if (rerollBtn) {
        rerollBtn.style.display = 'inline-block';
        rerollBtn.disabled = false;
        rerollBtn.textContent = '🎲 Reroll';
        rerollBtn.onclick = async () => {
            rerollBtn.disabled = true;
            rerollBtn.textContent = '🎲 Rerolling...';
            clearCountdownTimer();
            if (timerEl) {
                timerEl.textContent = 'Finding new recommendations...';
            }

            try {
                const newCandidates = await fetchCandidates(excludedPaths);
                if (!state.isOverlayVisible) return;
                if (hasAnyCandidate(newCandidates)) {
                    candidates = newCandidates;
                    recordCandidates(candidates);
                    updateOverlayButtons(
                        candidates,
                        labels,
                        statMode,
                        onSelectVideo
                    );
                }
            } finally {
                rerollBtn.disabled = false;
                rerollBtn.textContent = '🎲 Reroll';
                if (state.isOverlayVisible) {
                    if (autoAdvance) {
                        startTimer();
                    } else if (timerEl) {
                        timerEl.textContent = idlePrompt;
                    }
                }
            }
        };
    }

    const replayBtn = document.getElementById('next-replay-btn');
    if (replayBtn) {
        replayBtn.style.display = showReplay ? 'inline-block' : 'none';
        replayBtn.onclick = showReplay
            ? () => {
                  hideNextVideoOverlay();
                  onReplay?.();
              }
            : null;
    }

    const cancelBtn = document.getElementById('next-cancel-btn');
    if (cancelBtn) {
        cancelBtn.onclick = () => {
            hideNextVideoOverlay();
            onCancel?.();
        };
    }

    if (autoAdvance) {
        startTimer();
    } else if (timerEl) {
        timerEl.textContent = idlePrompt;
    }
}

export async function showNextVideoOverlay({
    currentVideoRelativePath,
    playedVideos,
    autoAdvance = true,
    onSelectVideo,
    onReplay,
    onCancel
}) {
    await openRecommendationOverlay({
        title: 'Up Next',
        labels: ['Lower', 'Similar', 'Higher'],
        statMode: 'relative',
        idlePrompt: 'Select a video to play...',
        baseExcluded: playedVideos,
        waitForCandidatesBeforeOpen: false,
        autoAdvance,
        showReplay: true,
        ensureVideoContainer: false,
        onSelectVideo,
        onReplay,
        onCancel,
        fetchCandidates: async (excludedPaths) => {
            const excludeStr = Array.from(excludedPaths).join(',');
            try {
                const resp = await fetch(
                    `/api/recommendations/next?video=${encodeURIComponent(currentVideoRelativePath)}&exclude=${encodeURIComponent(excludeStr)}`
                );
                if (resp.ok) {
                    return await resp.json();
                }
            } catch (err) {
                console.error('Failed to fetch next recommendations:', err);
            }
            return { lower: null, similar: null, higher: null };
        }
    });
}

export async function showFolderStartOverlay(
    folderPath,
    { onSelectVideo, onCancel }
) {
    await openRecommendationOverlay({
        title: 'Select Starting Video',
        labels: ['Low', 'Medium', 'High'],
        statMode: 'absolute',
        idlePrompt: 'Select a starting intensity to begin...',
        baseExcluded: [],
        waitForCandidatesBeforeOpen: true,
        autoAdvance: false,
        showReplay: false,
        ensureVideoContainer: true,
        onSelectVideo,
        onCancel: () => {
            const activeVideo = document.querySelector('#video-player video');
            if (!activeVideo?.src) {
                document
                    .getElementById('video-container')
                    ?.classList.add('hidden');
            }
            onCancel?.();
        },
        fetchCandidates: async (excludedPaths) => {
            const excludeStr = Array.from(excludedPaths).join(',');
            try {
                const resp = await fetch(
                    `/api/recommendations/folder-start?folder=${encodeURIComponent(folderPath)}&exclude=${encodeURIComponent(excludeStr)}`
                );
                if (resp.ok) {
                    const data = await resp.json();
                    return {
                        lower: data.low,
                        similar: data.med,
                        higher: data.high
                    };
                }
            } catch (err) {
                console.error(
                    'Failed to fetch folder start recommendations:',
                    err
                );
            }
            return { lower: null, similar: null, higher: null };
        }
    });
}
