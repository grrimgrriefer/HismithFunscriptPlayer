// src/directory_browser.rs

//! File system directory browser module
//!
//! This module provides functionality to recursively scan directories and build
//! a tree structure representing the file system hierarchy. It's primarily used
//! to display video files in the web interface.

use crate::funscript::structs::FunscriptStats;
use crate::handlers::video_stats::VideoUserStats;
use serde::Serialize;
use std::{fs, io, path::Path};

#[derive(Serialize, Debug, Clone)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<Vec<FunscriptStats>>,
    pub user_stats: Option<VideoUserStats>,
    pub children: Option<Vec<FileNode>>,
}

impl FileNode {
    /// Recursively search for a node matching the specified relative path.
    pub fn find_by_path(&self, path: &str) -> Option<&FileNode> {
        let clean_path = path.trim_matches('/');
        self.find_by_path_internal(clean_path)
    }

    fn find_by_path_internal(&self, path: &str) -> Option<&FileNode> {
        if self.path == path {
            return Some(self);
        }
        if let Some(ref children) = self.children {
            for child in children {
                if let Some(found) = child.find_by_path_internal(path) {
                    return Some(found);
                }
            }
        }
        None
    }
}

fn join_relative_path(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

pub fn build_directory_tree(path: &Path, relative_path: &str) -> io::Result<FileNode> {
    let mut children = Vec::new();

    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let name = entry.file_name().to_string_lossy().to_string();

        if name.starts_with('.') || file_type.is_symlink() {
            continue;
        }

        if file_type.is_dir() && name.eq_ignore_ascii_case("funscripts") {
            continue;
        }

        let child_relative_path = join_relative_path(relative_path, &name);

        let node = if file_type.is_dir() {
            build_directory_tree(&entry.path(), &child_relative_path)?
        } else if file_type.is_file() && crate::utils::is_video_filename(&name) {
            FileNode {
                name,
                path: child_relative_path,
                is_dir: false,
                stats: None,
                user_stats: None,
                children: None,
            }
        } else {
            continue;
        };

        children.push(node);
    }

    children.sort_by_cached_key(|n| (!n.is_dir, n.name.to_lowercase()));

    Ok(FileNode {
        name: path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        path: relative_path.to_string(),
        is_dir: true,
        stats: None,
        user_stats: None,
        children: Some(children),
    })
}

pub fn get_videos_in_dir(base_path: &Path, relative_dir: &str) -> io::Result<Vec<FileNode>> {
    let clean_rel = relative_dir.trim_matches('/');
    let target_dir = if clean_rel.is_empty() {
        fs::canonicalize(base_path)?
    } else {
        crate::utils::resolve_safe_existing_dir_sync(base_path, clean_rel)?
    };

    let mut files = Vec::new();
    for entry in fs::read_dir(&target_dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_file() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !crate::utils::is_video_filename(&name) {
                continue;
            }
            let path = join_relative_path(clean_rel, &name);
            files.push(FileNode {
                name,
                path,
                is_dir: false,
                stats: None,
                user_stats: None,
                children: None,
            });
        }
    }

    Ok(files)
}
