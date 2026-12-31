// static/main.js

import {
    initDirectoryTree,
    refreshDirectoryTreeStats,
    DEFAULT_TAG_FILTERS,
    normalizeTagFilters,
    nextTagState
} from './directory_tree.js';
import { initWebSocket } from './socket.js';
import {
    createSettingsMenu,
    toggleSettingsMenu,
    openCalibrationOverlay
} from './settings_menu.js';
import { initActiveProfile } from './calibration.js';
import { STORE_EVENTS } from './player_store.js';
import { playVideo, showFolderStartOverlay } from './video_player.js';
import { likeCurrentVideo } from './video_stats_tracker.js';

let currentTreeData = null;

function bindStoreEvents() {
    window.addEventListener(STORE_EVENTS.VIDEO_SELECTED, (e) => {
        const { videoUrl, funscriptUrl, relativePath, autoplay } =
            e.detail || {};
        if (videoUrl && funscriptUrl && relativePath) {
            playVideo(videoUrl, funscriptUrl, relativePath, Boolean(autoplay));
        }
    });

    window.addEventListener(STORE_EVENTS.FOLDER_OPENED, (e) => {
        const { folderPath } = e.detail || {};
        if (folderPath !== undefined) {
            showFolderStartOverlay(folderPath);
        }
    });

    window.addEventListener(STORE_EVENTS.SETTINGS_BUTTON_VISIBILITY, (e) => {
        const settingsBtn = document.getElementById('settings-button');
        if (!settingsBtn) return;
        settingsBtn.style.display = e.detail?.visible ? 'block' : 'none';
    });

    window.addEventListener(STORE_EVENTS.LIKE_BUTTON_STATE, (e) => {
        const likeBtn = document.getElementById('like-button');
        if (!likeBtn) return;

        const { visible, likes, disabled, title } = e.detail || {};
        likeBtn.style.display = visible ? 'block' : 'none';
        if (likes !== undefined) {
            likeBtn.textContent = `❤️ ${likes}`;
        }
        if (disabled !== undefined) {
            likeBtn.disabled = Boolean(disabled);
        }
        if (title !== undefined) {
            likeBtn.title = title;
        }
    });
}

function initializeUI() {
    createSettingsMenu();

    const settingsBtn = document.getElementById('settings-button');
    if (settingsBtn) {
        settingsBtn.onclick = toggleSettingsMenu;
    }

    const likeBtn = document.getElementById('like-button');
    if (likeBtn) {
        likeBtn.onclick = likeCurrentVideo;
    }

    bindStoreEvents();

    document.getElementById('toggle-directory').onclick = async () => {
        const dirContainer = document.getElementById('directory-container');
        const willBeVisible = dirContainer.classList.contains('hidden');
        dirContainer.classList.toggle('hidden');
        if (willBeVisible) {
            await refreshDirectoryTreeStats();
        }
    };
}

function renderCacheError(payload, treeContainer) {
    if (payload?.funscripts_cache_error) {
        const container = document.getElementById('directory-container');
        if (!container) return;

        let errEl = document.getElementById('funscript-cache-error');
        if (!errEl) {
            errEl = document.createElement('div');
            errEl.id = 'funscript-cache-error';
            container.insertBefore(errEl, treeContainer);
        }
        errEl.textContent = payload.funscripts_cache_error;
    } else {
        document.getElementById('funscript-cache-error')?.remove();
    }
}

const FILTER_STATE_META = {
    neutral: {
        ariaPressed: 'false',
        hint: 'Neutral (click to include)'
    },
    include: {
        ariaPressed: 'true',
        hint: 'Include (click to exclude)'
    },
    exclude: {
        ariaPressed: 'mixed',
        hint: 'Exclude (click to reset)'
    }
};

const loadTagFilters = () => {
    try {
        const raw = localStorage.getItem('directoryTagFilters');
        if (!raw) return { ...DEFAULT_TAG_FILTERS };
        return normalizeTagFilters(JSON.parse(raw));
    } catch {
        return { ...DEFAULT_TAG_FILTERS };
    }
};

async function main() {
    initializeUI();
    initWebSocket();
    await initActiveProfile();

    const urlParams = new URLSearchParams(window.location.search);
    if (
        urlParams.has('calibration') ||
        window.location.hash === '#calibration'
    ) {
        openCalibrationOverlay();
    }

    const treeContainer = document.getElementById('directory-tree');
    const sortButtons = document.querySelectorAll('#sort-buttons .sort-btn');
    const filterButtons = document.querySelectorAll(
        '#tag-filter-buttons .filter-btn'
    );

    let currentSort = localStorage.getItem('directorySortBy') || 'peak';
    const currentTagFilters = loadTagFilters();

    const updateActiveSortButton = (sortBy) => {
        sortButtons.forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.sort === sortBy);
        });
    };

    const updateFilterButtons = () => {
        filterButtons.forEach((btn) => {
            const state = currentTagFilters[btn.dataset.tag] || 'neutral';
            const meta = FILTER_STATE_META[state] || FILTER_STATE_META.neutral;
            const baseTitle = btn.dataset.baseTitle || btn.title;
            btn.dataset.baseTitle = baseTitle;

            btn.classList.remove(
                'active',
                'state-neutral',
                'state-include',
                'state-exclude'
            );
            btn.classList.add(`state-${state}`);
            btn.dataset.state = state;
            btn.setAttribute('aria-pressed', meta.ariaPressed);
            btn.title = `${baseTitle} — ${meta.hint}`;
        });
    };

    updateActiveSortButton(currentSort);
    updateFilterButtons();

    try {
        const response = await fetch('/api/directory-tree');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const payload = await response.json();
        currentTreeData = payload.tree || payload;

        renderCacheError(payload, treeContainer);

        initDirectoryTree(
            currentTreeData,
            treeContainer,
            currentSort,
            currentTagFilters
        );

        sortButtons.forEach((btn) => {
            btn.onclick = () => {
                const sortBy = btn.dataset.sort;
                if (sortBy === currentSort) return;
                currentSort = sortBy;
                localStorage.setItem('directorySortBy', currentSort);
                updateActiveSortButton(currentSort);
                if (currentTreeData) {
                    initDirectoryTree(
                        currentTreeData,
                        treeContainer,
                        currentSort,
                        currentTagFilters
                    );
                }
            };
        });

        filterButtons.forEach((btn) => {
            btn.onclick = () => {
                const tag = btn.dataset.tag;
                if (!(tag in currentTagFilters)) return;
                currentTagFilters[tag] = nextTagState(currentTagFilters[tag]);
                localStorage.setItem(
                    'directoryTagFilters',
                    JSON.stringify(currentTagFilters)
                );
                updateFilterButtons();
                if (currentTreeData) {
                    initDirectoryTree(
                        currentTreeData,
                        treeContainer,
                        currentSort,
                        currentTagFilters
                    );
                }
            };
        });
        
    } catch (error) {
        console.error(error);
        treeContainer.innerHTML =
            '<p class="directory-error">Error loading directory.</p>';
    }
}

document.addEventListener('DOMContentLoaded', main);
