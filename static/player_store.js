// static/player_store.js

export const STORE_EVENTS = {
    VIDEO_PLAYED: 'video-played',
    VIDEO_SELECTED: 'player:video-selected',
    FOLDER_OPENED: 'player:folder-opened',
    USER_STATS_UPDATED: 'player:user-stats-updated',
    SETTINGS_BUTTON_VISIBILITY: 'player:settings-button-visibility',
    LIKE_BUTTON_STATE: 'player:like-button-state'
};

const nodeMap = new Map();
const userStatsMap = new Map();
const playedVideos = new Set();
const likedVideos = new Set();
let currentVideoPath = null;

export const normalizePath = (p) => (p ? p.replace(/^\/+|\/+$/g, '') : '');

function dispatch(eventName, detail) {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(eventName, { detail }));
    }
}

// ── Tree & User Stats State ────────────────────────────────────────────

export function indexTree(root) {
    nodeMap.clear();
    if (!root) return;

    function traverse(node) {
        if (node.path !== undefined) {
            const norm = normalizePath(node.path);
            nodeMap.set(norm, node);
            if (!node.is_dir && node.user_stats) {
                userStatsMap.set(norm, node.user_stats);
            }
        }
        if (node.children) {
            for (const child of node.children) {
                traverse(child);
            }
        }
    }
    traverse(root);
}

export function getNodeByPath(path) {
    if (!path) return null;
    return nodeMap.get(normalizePath(path)) || null;
}

export function getUserStats(path) {
    if (!path) return null;
    const norm = normalizePath(path);
    return userStatsMap.get(norm) || nodeMap.get(norm)?.user_stats || null;
}

export function setNodeUserStats(path, stats) {
    if (!path || !stats) return;
    const norm = normalizePath(path);
    userStatsMap.set(norm, stats);

    const node = nodeMap.get(norm);
    if (node) {
        node.user_stats = stats;
    }

    dispatch(STORE_EVENTS.USER_STATS_UPDATED, { path, stats });
}

export function updateAllUserStats(statsMap) {
    if (!statsMap) return;

    for (const [rawPath, stats] of Object.entries(statsMap)) {
        if (stats) {
            userStatsMap.set(normalizePath(rawPath), stats);
        }
    }

    for (const [normPath, node] of nodeMap.entries()) {
        if (!node.is_dir) {
            const s = statsMap[node.path] || statsMap[normPath];
            if (s) {
                node.user_stats = s;
                userStatsMap.set(normPath, s);
            }
        }
    }

    dispatch(STORE_EVENTS.USER_STATS_UPDATED, { statsMap });
}

// ── Playback & Session State ───────────────────────────────────────────

export function getCurrentVideoPath() {
    return currentVideoPath;
}

export function setCurrentVideoPath(relativePath) {
    currentVideoPath = relativePath;
    if (relativePath) {
        playedVideos.add(relativePath);
        dispatch(STORE_EVENTS.VIDEO_PLAYED, { path: relativePath });
    }
}

export function getPlayedVideos() {
    return playedVideos;
}

export function hasPlayedVideo(path) {
    if (!path) return false;
    return playedVideos.has(path) || playedVideos.has(normalizePath(path));
}

export function markVideoPlayed(path) {
    if (path) playedVideos.add(path);
}

export function hasLikedVideo(path) {
    if (!path) return false;
    return likedVideos.has(path);
}

export function markVideoLiked(path) {
    if (path) likedVideos.add(path);
}

export function unmarkVideoLiked(path) {
    if (path) likedVideos.delete(path);
}

// ── Navigation & UI Control Events ─────────────────────────────────────

export function requestPlayVideo({
    videoUrl,
    funscriptUrl,
    relativePath,
    autoplay = false
}) {
    dispatch(STORE_EVENTS.VIDEO_SELECTED, {
        videoUrl,
        funscriptUrl,
        relativePath,
        autoplay
    });
}

export function requestFolderStart(folderPath) {
    dispatch(STORE_EVENTS.FOLDER_OPENED, { folderPath });
}

export function setSettingsButtonVisible(visible) {
    dispatch(STORE_EVENTS.SETTINGS_BUTTON_VISIBILITY, { visible });
}

export function emitLikeButtonState({ visible, likes, disabled, title }) {
    dispatch(STORE_EVENTS.LIKE_BUTTON_STATE, {
        visible,
        likes,
        disabled,
        title
    });
}
