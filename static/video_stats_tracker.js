// static/video_stats_tracker.js

import { getFunscriptDuration } from './funscript_handler.js';
import { formatVideoTitle } from './utils.js';
import {
    showTemporaryOverlayMessage,
    showAutoLikeToast,
    markAutoLikeToastPrevious
} from './utils_ui.js';
import {
    getNodeByPath,
    getUserStats,
    setNodeUserStats,
    getCurrentVideoPath,
    setCurrentVideoPath,
    hasLikedVideo,
    markVideoLiked,
    unmarkVideoLiked,
    emitLikeButtonState
} from './player_store.js';

const state = {
    viewRecorded: false,
    autoLikeRecorded: false,
    actualPlayTimeMs: 0,
    lastPlayTick: null
};

export function initVideoStats(relativePath) {
    markAutoLikeToastPrevious(relativePath);

    setCurrentVideoPath(relativePath);
    state.viewRecorded = false;
    state.actualPlayTimeMs = 0;
    state.lastPlayTick = null;

    const alreadyLikedThisSession = hasLikedVideo(relativePath);
    state.autoLikeRecorded = alreadyLikedThisSession;

    const currentLikes = getUserStats(relativePath)?.likes ?? 0;
    emitLikeButtonState({
        visible: true,
        likes: currentLikes,
        disabled: alreadyLikedThisSession,
        title: alreadyLikedThisSession
            ? 'Already liked this session'
            : 'Like Video'
    });
}

export async function likeCurrentVideo() {
    const relativePath = getCurrentVideoPath();
    if (!relativePath) return;

    if (hasLikedVideo(relativePath)) {
        showTemporaryOverlayMessage('Already liked this session!', 1000);
        return;
    }

    const currentLikes = getUserStats(relativePath)?.likes ?? 0;
    emitLikeButtonState({
        visible: true,
        likes: currentLikes,
        disabled: true,
        title: 'Like Video'
    });

    const updated = await recordLike(relativePath);
    if (updated) {
        state.autoLikeRecorded = true;
        showTemporaryOverlayMessage(`Liked ❤️ (${updated.likes})`, 1000);
    } else {
        if (getCurrentVideoPath() === relativePath) {
            emitLikeButtonState({
                visible: true,
                likes: getUserStats(relativePath)?.likes ?? 0,
                disabled: false,
                title: 'Like Video'
            });
        }
        showTemporaryOverlayMessage(
            'Failed to save like (server storage may be read-only).',
            2500
        );
    }
}

export function trackPlayTick(videoElement) {
    const now = Date.now();
    if (state.lastPlayTick) {
        const dt = Math.min(now - state.lastPlayTick, 250);
        if (!videoElement.paused && !videoElement.seeking) {
            state.actualPlayTimeMs += dt;
            checkAndTriggerAutoLike(videoElement, getCurrentVideoPath());
        }
    }
    state.lastPlayTick = now;
}

export function resetPlayTick() {
    state.lastPlayTick = null;
}

export function recordView(relativePath) {
    if (state.viewRecorded || !relativePath) return;
    state.viewRecorded = true;

    fetch('/api/video-stats/view', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ video_path: relativePath })
    })
        .then(async (res) => {
            if (!res.ok) {
                const msg = await res.text().catch(() => '');
                throw new Error(msg || `HTTP ${res.status}`);
            }
            return res.json();
        })
        .then((updated) => {
            setNodeUserStats(relativePath, updated);
        })
        .catch((err) => {
            if (getCurrentVideoPath() === relativePath) {
                state.viewRecorded = false;
            }
            console.error('Failed to record view', err);
            showTemporaryOverlayMessage(
                'Failed to save view stat (server storage may be read-only).',
                2500
            );
        });
}

export async function recordLike(relativePath) {
    if (!relativePath || hasLikedVideo(relativePath)) return null;

    try {
        const res = await fetch('/api/video-stats/like', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ video_path: relativePath })
        });
        if (!res.ok) {
            const msg = await res.text().catch(() => '');
            throw new Error(msg || `HTTP ${res.status}`);
        }

        const updated = await res.json();
        markVideoLiked(relativePath);
        setNodeUserStats(relativePath, updated);

        if (getCurrentVideoPath() === relativePath) {
            emitLikeButtonState({
                visible: true,
                likes: updated.likes,
                disabled: true,
                title: 'Already liked this session'
            });
        }
        return updated;
    } catch (err) {
        console.error('Failed to record like', err);
        return null;
    }
}

export async function recordUnlike(relativePath) {
    if (!relativePath) return null;

    try {
        const res = await fetch('/api/video-stats/unlike', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ video_path: relativePath })
        });
        if (!res.ok) {
            const msg = await res.text().catch(() => '');
            throw new Error(msg || `HTTP ${res.status}`);
        }

        const updated = await res.json();
        unmarkVideoLiked(relativePath);
        setNodeUserStats(relativePath, updated);

        if (getCurrentVideoPath() === relativePath) {
            emitLikeButtonState({
                visible: true,
                likes: updated.likes,
                disabled: false,
                title: 'Like Video'
            });
        }
        return updated;
    } catch (err) {
        console.error('Failed to record unlike', err);
        return null;
    }
}

export function checkAndTriggerAutoLike(videoElement, relativePath) {
    if (
        state.autoLikeRecorded ||
        !relativePath ||
        hasLikedVideo(relativePath)
    ) {
        return;
    }

    const durationMs =
        videoElement?.duration &&
        isFinite(videoElement.duration) &&
        videoElement.duration > 0
            ? videoElement.duration * 1000
            : getFunscriptDuration();

    if (!durationMs || durationMs <= 0) {
        return;
    }

    // Must be watched for at least 90% of the whole video duration
    const minThresholdMs = durationMs * 0.9;

    if (state.actualPlayTimeMs >= minThresholdMs) {
        state.autoLikeRecorded = true;
        const targetPath = relativePath;
        const node = getNodeByPath(targetPath);
        const videoTitle = formatVideoTitle(targetPath, node?.name);

        recordLike(targetPath).then((updated) => {
            if (updated) {
                showAutoLikeToast({
                    likes: updated.likes,
                    videoPath: targetPath,
                    videoTitle,
                    durationMs: 10000,
                    onUndo: async () => {
                        const result = await recordUnlike(targetPath);
                        if (!result) {
                            throw new Error('Failed to undo like');
                        }
                    }
                });

                if (getCurrentVideoPath() !== targetPath) {
                    markAutoLikeToastPrevious(getCurrentVideoPath());
                }
            } else {
                showTemporaryOverlayMessage(
                    'Failed to save auto-like (server storage may be read-only).',
                    2500
                );
            }
        });
    }
}
