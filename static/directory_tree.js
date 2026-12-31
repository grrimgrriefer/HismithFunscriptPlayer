// static/directory_tree.js

import { toVideoUrl, toFunscriptUrl } from './utils.js';
import {
    createStatBadgesFragment,
    createVideoTagsElement
} from './utils_ui.js';
import {
    STORE_EVENTS,
    normalizePath,
    indexTree,
    updateAllUserStats,
    getCurrentVideoPath,
    hasPlayedVideo,
    requestPlayVideo,
    requestFolderStart
} from './player_store.js';

// ── Local Tree UI State ────────────────────────────────────────────────

export const TAG_STATES = ['neutral', 'include', 'exclude'];

export const TAG_KEYS = [
    'female',
    'male',
    'trans',
    'female_male',
    'male_trans',
    'female_trans'
];

export const DEFAULT_TAG_FILTERS = {
    female: 'neutral',
    male: 'neutral',
    trans: 'neutral',
    female_male: 'neutral',
    male_trans: 'neutral',
    female_trans: 'neutral'
};

let currentRootData = null;
let currentContainer = null;
let currentSortKey = 'peak';
let currentTagFilters = { ...DEFAULT_TAG_FILTERS };

function ensureParentFoldersOpen(path, openFolders) {
    if (!path) return;
    const normalized = normalizePath(path);
    const parts = normalized.split('/');
    let acc = '';
    for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        openFolders.add(acc);
    }
}

function matchesTagFilters(userStats, tagFilters = DEFAULT_TAG_FILTERS) {
    const tags = userStats?.tags;

    let hasIncludeFilter = false;
    let matchedInclude = false;

    for (const key of TAG_KEYS) {
        const filterState = normalizeTagState(tagFilters?.[key]);
        const videoHasTag = Boolean(tags?.[key]);

        // Red (exclude) always wins over green (include)
        if (filterState === 'exclude' && videoHasTag) {
            return false;
        }
        if (filterState === 'include') {
            hasIncludeFilter = true;
            if (videoHasTag) {
                matchedInclude = true;
            }
        }
    }

    return !hasIncludeFilter || matchedInclude;
}

function hasVisibleNode(node, tagFilters) {
    if (!node.is_dir) {
        return matchesTagFilters(node.user_stats, tagFilters);
    }
    return (node.children || []).some((child) =>
        hasVisibleNode(child, tagFilters)
    );
}

export function normalizeTagState(value) {
    return TAG_STATES.includes(value) ? value : 'neutral';
}

export function normalizeTagFilters(tagFilters) {
    const normalized = { ...DEFAULT_TAG_FILTERS };
    if (!tagFilters || typeof tagFilters !== 'object') return normalized;
    for (const key of TAG_KEYS) {
        normalized[key] = normalizeTagState(tagFilters[key]);
    }
    return normalized;
}

export function nextTagState(value) {
    const idx = TAG_STATES.indexOf(normalizeTagState(value));
    return TAG_STATES[(idx + 1) % TAG_STATES.length];
}

// ── Active Video DOM Synchronization ───────────────────────────────────

function updateDirectoryActiveStates() {
    const container =
        currentContainer || document.getElementById('directory-tree');
    if (!container) return;

    const currentPath = getCurrentVideoPath();
    const normCurrent = currentPath ? normalizePath(currentPath) : null;

    const items = container.querySelectorAll('li[data-path]');
    items.forEach((li) => {
        const p = li.getAttribute('data-path');
        const normP = normalizePath(p);
        const isCurrent = normCurrent !== null && normP === normCurrent;
        const isWatched = hasPlayedVideo(p);

        li.classList.toggle('is-current-video', Boolean(isCurrent));
        li.classList.toggle('is-watched', Boolean(isWatched));

        const row = li.querySelector('.file-row');
        if (row) {
            row.querySelector('.current-video-indicator')?.remove();
            row.querySelector('.watched-video-indicator')?.remove();

            const link = row.querySelector('a');
            if (isCurrent) {
                const icon = document.createElement('span');
                icon.className = 'current-video-indicator';
                icon.textContent = '▶';
                icon.title = 'Currently Playing';
                row.insertBefore(icon, link);
            } else if (isWatched) {
                const icon = document.createElement('span');
                icon.className = 'watched-video-indicator';
                icon.textContent = '✓';
                icon.title = 'Watched this session';
                row.insertBefore(icon, link);
            }
        }
    });
}

if (typeof window !== 'undefined') {
    window.addEventListener(STORE_EVENTS.VIDEO_PLAYED, () => {
        updateDirectoryActiveStates();
    });
}

// ── Rendering ──────────────────────────────────────────────────────────

function toggleFolder(ul, folderPath) {
    if (!ul) return;

    const parentUl = ul.parentElement?.parentElement;
    if (parentUl) {
        for (const siblingUl of parentUl.querySelectorAll(':scope > li > ul')) {
            if (siblingUl !== ul) siblingUl.classList.add('hidden');
        }
    }

    const wasHidden = ul.classList.contains('hidden');
    ul.classList.toggle('hidden');

    if (wasHidden) {
        requestFolderStart(folderPath);
    }
}

function buildIntensityBadge(stats, userStats) {
    const uStats = userStats || { views: 0, likes: 0 };
    const views = uStats.views ?? 0;
    const likes = uStats.likes ?? 0;

    const statEntries =
        stats && stats.length > 0
            ? stats
            : [{ peak: NaN, avg: NaN, volatility: NaN, duration: 0 }];

    const badge = document.createElement('span');
    badge.className = 'file-intensity';

    for (const e of statEntries) {
        const entrySpan = document.createElement('span');
        entrySpan.appendChild(createStatBadgesFragment(e, { likes, views }));
        badge.appendChild(entrySpan);
    }

    return badge;
}

function renderTree(
    node,
    parent,
    openFolders = new Set(),
    tagFilters = DEFAULT_TAG_FILTERS
) {
    if (!hasVisibleNode(node, tagFilters)) return;

    const li = document.createElement('li');

    if (node.is_dir) {
        const ul = document.createElement('ul');
        ul.dataset.folderPath = node.path;
        if (!openFolders.has(node.path)) {
            ul.classList.add('hidden');
        }

        const folder = document.createElement('span');
        folder.textContent = node.name;
        folder.className = 'folder';
        folder.setAttribute('data-id', node.path);
        folder.onclick = () => toggleFolder(ul, node.path);
        li.appendChild(folder);

        (node.children || []).forEach((child) =>
            renderTree(child, ul, openFolders, tagFilters)
        );
        li.appendChild(ul);
    } else {
        li.setAttribute('data-path', node.path);

        const currentVideoPath = getCurrentVideoPath();
        const normPath = normalizePath(node.path);

        const isCurrent =
            currentVideoPath && normPath === normalizePath(currentVideoPath);
        const isWatched = hasPlayedVideo(node.path);

        if (isCurrent) {
            li.classList.add('is-current-video');
        }
        if (isWatched) {
            li.classList.add('is-watched');
        }

        const row = document.createElement('div');
        row.className = 'file-row';

        const badge = buildIntensityBadge(node.stats, node.user_stats);
        if (badge) row.appendChild(badge);

        const tagsEl = createVideoTagsElement(node.user_stats?.tags, {
            className: 'file-tags'
        });
        if (tagsEl) row.appendChild(tagsEl);

        if (isCurrent) {
            const icon = document.createElement('span');
            icon.className = 'current-video-indicator';
            icon.textContent = '▶';
            icon.title = 'Currently Playing';
            row.appendChild(icon);
        } else if (isWatched) {
            const icon = document.createElement('span');
            icon.className = 'watched-video-indicator';
            icon.textContent = '✓';
            icon.title = 'Watched this session';
            row.appendChild(icon);
        }

        const link = document.createElement('a');
        link.textContent = node.name;
        link.href = '#';
        link.onclick = (e) => {
            e.preventDefault();
            requestPlayVideo({
                videoUrl: toVideoUrl(node.path),
                funscriptUrl: toFunscriptUrl(node.path),
                relativePath: node.path,
                autoplay: false
            });
        };
        row.appendChild(link);
        li.appendChild(row);
    }

    parent.appendChild(li);
}

function sortTreeNodes(node, sortBy = 'peak') {
    if (!node.children || node.children.length === 0) return;

    const getMetric = (fileNode, key) => {
        if (!fileNode.stats || fileNode.stats.length === 0) return Infinity;
        const vals = fileNode.stats.map((s) => s[key]).filter(Number.isFinite);
        return vals.length > 0 ? Math.min(...vals) : Infinity;
    };

    node.children.sort((a, b) => {
        if (a.is_dir !== b.is_dir) {
            return a.is_dir ? -1 : 1;
        }

        if (!a.is_dir) {
            const statsKeys = {
                likes: ['likes', 'views'],
                views: ['views', 'likes']
            };

            if (statsKeys[sortBy]) {
                const [primary, secondary] = statsKeys[sortBy];
                const diffPrimary =
                    (b.user_stats?.[primary] || 0) -
                    (a.user_stats?.[primary] || 0);
                if (diffPrimary !== 0) return diffPrimary;
                const diffSecondary =
                    (b.user_stats?.[secondary] || 0) -
                    (a.user_stats?.[secondary] || 0);
                if (diffSecondary !== 0) return diffSecondary;
            }

            // intensity sort fallback
            if (sortBy !== 'name' && sortBy !== 'likes' && sortBy !== 'views') {
                const aPrimary = getMetric(a, sortBy);
                const bPrimary = getMetric(b, sortBy);

                if (Math.abs(aPrimary - bPrimary) > 1e-5) {
                    return aPrimary - bPrimary;
                }

                if (sortBy !== 'peak') {
                    const aPeak = getMetric(a, 'peak');
                    const bPeak = getMetric(b, 'peak');
                    if (Math.abs(aPeak - bPeak) > 1e-5) {
                        return aPeak - bPeak;
                    }
                }
            }
        }

        return a.name.localeCompare(b.name, undefined, {
            numeric: true,
            sensitivity: 'base'
        });
    });

    for (const child of node.children) {
        if (child.is_dir) {
            sortTreeNodes(child, sortBy);
        }
    }
}

// ── Public API ─────────────────────────────────────────────────────────

export function initDirectoryTree(
    treeData,
    containerElement,
    sortBy = 'peak',
    tagFilters = currentTagFilters
) {
    if (!treeData || !containerElement) {
        console.error('Directory tree data or container element is missing.');
        return;
    }

    currentRootData = treeData;
    currentContainer = containerElement;
    currentSortKey = sortBy;
    currentTagFilters = normalizeTagFilters(tagFilters);

    indexTree(treeData);

    const openFolders = new Set(
        Array.from(containerElement.querySelectorAll('ul:not(.hidden)'))
            .map((el) => el.dataset.folderPath)
            .filter(Boolean)
    );

    const currentPath = getCurrentVideoPath();
    if (currentPath) {
        ensureParentFoldersOpen(currentPath, openFolders);
    }

    sortTreeNodes(treeData, sortBy);

    containerElement.replaceChildren();
    const rootUl = document.createElement('ul');
    rootUl.id = 'directory-tree-root';

    (treeData.children || []).forEach((child) =>
        renderTree(child, rootUl, openFolders, currentTagFilters)
    );

    if (rootUl.children.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'directory-empty';
        empty.textContent = 'No videos match the active filters.';
        containerElement.appendChild(empty);
    } else {
        containerElement.appendChild(rootUl);
    }
}

export async function refreshDirectoryTreeStats() {
    if (!currentRootData) return;

    try {
        const resp = await fetch('/api/video-stats');
        if (resp.ok) {
            const statsMap = await resp.json();
            updateAllUserStats(statsMap);
        }
    } catch (err) {
        console.error('Failed to refresh video stats for directory tree:', err);
    }

    const container =
        currentContainer || document.getElementById('directory-tree');
    const dirContainer = document.getElementById('directory-container');
    const prevScrollTop = dirContainer ? dirContainer.scrollTop : 0;

    if (container) {
        initDirectoryTree(
            currentRootData,
            container,
            currentSortKey,
            currentTagFilters
        );
    }

    if (dirContainer) {
        dirContainer.scrollTop = prevScrollTop;
        if (!dirContainer.classList.contains('hidden')) {
            const currentEl = container?.querySelector('li.is-current-video');
            if (currentEl) {
                currentEl.scrollIntoView({
                    block: 'nearest',
                    behavior: 'smooth'
                });
            }
        }
    }
}
