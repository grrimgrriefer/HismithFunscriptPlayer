// static/main.js

import {
    initDirectoryTree,
    refreshDirectoryTreeStats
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

    let currentSort = localStorage.getItem('directorySortBy') || 'peak';

    const updateActiveSortButton = (sortBy) => {
        sortButtons.forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.sort === sortBy);
        });
    };

    updateActiveSortButton(currentSort);

    try {
        const response = await fetch('/api/directory-tree');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const payload = await response.json();
        currentTreeData = payload.tree || payload;

        renderCacheError(payload, treeContainer);

        initDirectoryTree(currentTreeData, treeContainer, currentSort);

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
                        currentSort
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
