use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{Emitter, Manager, State};
use walkdir::WalkDir;

/// The default theme is kept as a standalone CSS file at `themes/default.css`
/// so the files shipped with the app and the seed used by the backend never
/// drift apart.
pub const DEFAULT_THEME_CSS: &str = include_str!("../../themes/default.css");

pub struct BuiltinTheme {
    pub id: &'static str,
    pub name: &'static str,
    pub css: &'static str,
}

/// Pre-installed themes. Every entry is backed by its own CSS file under
/// `themes/` in the repository; at runtime each one is written to its own
/// `<id>.css` file in the user's app config `themes/` directory.
pub const BUILTIN_THEMES: &[BuiltinTheme] = &[
    BuiltinTheme {
        id: "default",
        name: "Default (Yttrium)",
        css: DEFAULT_THEME_CSS,
    },
    BuiltinTheme {
        id: "github-light",
        name: "GitHub Light",
        css: include_str!("../../themes/github-light.css"),
    },
    BuiltinTheme {
        id: "github-dark",
        name: "GitHub Dark",
        css: include_str!("../../themes/github-dark.css"),
    },
    BuiltinTheme {
        id: "catppuccin-mocha",
        name: "Catppuccin Mocha",
        css: include_str!("../../themes/catppuccin-mocha.css"),
    },
    BuiltinTheme {
        id: "catppuccin-latte",
        name: "Catppuccin Latte",
        css: include_str!("../../themes/catppuccin-latte.css"),
    },
    BuiltinTheme {
        id: "monokai",
        name: "Monokai",
        css: include_str!("../../themes/monokai.css"),
    },
    BuiltinTheme {
        id: "dracula",
        name: "Dracula",
        css: include_str!("../../themes/dracula.css"),
    },
    BuiltinTheme {
        id: "nord",
        name: "Nord",
        css: include_str!("../../themes/nord.css"),
    },
    BuiltinTheme {
        id: "gruvbox-dark",
        name: "Gruvbox Dark",
        css: include_str!("../../themes/gruvbox-dark.css"),
    },
    BuiltinTheme {
        id: "gruvbox-light",
        name: "Gruvbox Light",
        css: include_str!("../../themes/gruvbox-light.css"),
    },
    BuiltinTheme {
        id: "solarized-light",
        name: "Solarized Light",
        css: include_str!("../../themes/solarized-light.css"),
    },
    BuiltinTheme {
        id: "solarized-dark",
        name: "Solarized Dark",
        css: include_str!("../../themes/solarized-dark.css"),
    },
    BuiltinTheme {
        id: "one-dark",
        name: "One Dark",
        css: include_str!("../../themes/one-dark.css"),
    },
    BuiltinTheme {
        id: "tokyo-night",
        name: "Tokyo Night",
        css: include_str!("../../themes/tokyo-night.css"),
    },
];

/// A theme file as exposed to the frontend. Every theme (built-in or custom)
/// is stored as its own `.css` file in the app config `themes/` directory.
#[derive(Debug, Clone, Serialize)]
pub struct ThemeFile {
    pub id: String,
    pub name: String,
    pub css: String,
    pub builtin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub last_folder: Option<String>,
    pub vim_mode: bool,
    /// Whether the markdown formatting toolbar is visible.
    pub show_toolbar: bool,
    /// Theme id (a built-in id or the id of a custom theme file in themes/).
    pub theme: String,
    /// Interface zoom factor (1.0 = 100%).
    pub zoom: f64,
    /// Empty vector means the whole folder (including all subfolders).
    pub graph_folders: Vec<String>,
    pub sidebar_width: Option<u32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            last_folder: None,
            vim_mode: true,
            show_toolbar: true,
            theme: "default".to_string(),
            zoom: 1.0,
            graph_folders: Vec::new(),
            sidebar_width: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Vec<FileNode>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphNode {
    pub id: String,
    pub name: String,
    pub folder: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

fn config_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Could not resolve config directory: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create config directory: {e}"))?;
    Ok(dir)
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("settings.json"))
}

fn themes_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = config_dir(app)?.join("themes");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create themes directory: {e}"))?;
    Ok(dir)
}

fn is_builtin_theme(id: &str) -> bool {
    BUILTIN_THEMES.iter().any(|t| t.id == id)
}

fn builtin_theme(id: &str) -> Option<&'static BuiltinTheme> {
    BUILTIN_THEMES.iter().find(|t| t.id == id)
}

fn valid_theme_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn sanitize_theme_display_name(name: &str) -> Result<String, String> {
    let cleaned: String = name
        .chars()
        .map(|c| if c == '\n' || c == '\r' || c == '\t' { ' ' } else { c })
        .collect();
    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() {
        return Err("Theme name cannot be empty".into());
    }
    if cleaned.chars().count() > 60 {
        return Err("Theme name is too long (maximum 60 characters)".into());
    }
    if cleaned.contains("*/") {
        return Err("Theme name may not contain */".into());
    }
    Ok(cleaned)
}

fn slugify_theme_name(name: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = true;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            slug.push('-');
            last_dash = true;
        }
    }
    slug.trim_matches('-').to_string()
}

fn theme_name_from_css(css: &str, fallback: &str) -> String {
    for line in css.lines().take(5) {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("/* Name:") {
            if let Some(name) = rest.strip_suffix("*/") {
                let name = name.trim();
                if !name.is_empty() {
                    return name.to_string();
                }
            }
        }
    }
    fallback.to_string()
}

fn strip_theme_name_header(css: &str) -> String {
    let mut lines = css.lines();
    if let Some(first) = lines.next() {
        let trimmed = first.trim();
        if trimmed.starts_with("/* Name:") && trimmed.ends_with("*/") {
            return lines.collect::<Vec<_>>().join("\n");
        }
    }
    css.to_string()
}

fn theme_file_path_for(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_theme_id(id) {
        return Err(format!("Invalid theme id: {id}"));
    }
    Ok(themes_dir(app)?.join(format!("{id}.css")))
}

/// Ensures the user's themes directory exists and contains a `.css` file for
/// every pre-installed theme. Also migrates the old single `theme.css` custom
/// file into `themes/custom.css` when it differs from the default theme.
fn seed_builtin_themes(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = themes_dir(app)?;

    let legacy = config_dir(app)?.join("theme.css");
    let migrated = dir.join("custom.css");
    if legacy.exists() && !migrated.exists() {
        if let Ok(old_css) = fs::read_to_string(&legacy) {
            if !old_css.trim().is_empty() && old_css.trim() != DEFAULT_THEME_CSS.trim() {
                let body = strip_theme_name_header(&old_css);
                let wrapped = format!("/* Name: Custom */\n{body}");
                if fs::write(&migrated, wrapped).is_ok() {
                    let _ = fs::remove_file(&legacy);
                }
            }
        }
    }

    for theme in BUILTIN_THEMES {
        let path = dir.join(format!("{}.css", theme.id));
        if !path.exists() {
            fs::write(&path, theme.css)
                .map_err(|e| format!("Could not write built-in theme {}: {e}", theme.id))?;
        } else if let Some(block) = graph_vars_block(theme.css) {
            ensure_graph_vars(&path, &block);
        }
    }

    // Upgrade existing custom themes with graph variables if they predate them.
    if let Some(default_block) = graph_vars_block(DEFAULT_THEME_CSS) {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let file_name = entry.file_name();
                let file_name = file_name.to_string_lossy();
                if !file_name.ends_with(".css") {
                    continue;
                }
                let id = file_name.strip_suffix(".css").unwrap_or("");
                if id.is_empty() || !valid_theme_id(id) || is_builtin_theme(id) {
                    continue;
                }
                let path = entry.path();
                if path.is_file() {
                    ensure_graph_vars(&path, &default_block);
                }
            }
        }
    }
    Ok(dir)
}

/// Extracts the `/* Knowledge graph */` variable block from a built-in theme's
/// CSS (everything from the marker to just before the closing `}`).
fn graph_vars_block(css: &str) -> Option<String> {
    let start = css.find("  /* Knowledge graph */")?;
    let rest = &css[start..];
    let end = rest.rfind('}')?;
    let block = rest[..end].trim_end();
    if block.contains("--graph-node-color") {
        Some(block.to_string())
    } else {
        None
    }
}

/// Older theme files created before graph variables existed are upgraded in
/// place by appending the missing graph block (existing variables are kept).
fn ensure_graph_vars(path: &Path, default_block: &str) {
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };
    if content.contains("--graph-node-color") {
        return;
    }
    let mut updated = content.trim_end().to_string();
    updated.push_str("\n\n:root {\n");
    updated.push_str(default_block);
    updated.push_str("\n}\n");
    let _ = fs::write(path, updated);
}

fn read_theme_file(path: &Path, id: &str, builtin: bool) -> Result<ThemeFile, String> {
    let css = fs::read_to_string(path).map_err(|e| format!("Could not read theme {id}: {e}"))?;
    let name = if builtin {
        builtin_theme(id)
            .map(|t| t.name.to_string())
            .unwrap_or_else(|| id.to_string())
    } else {
        theme_name_from_css(&css, id)
    };
    Ok(ThemeFile {
        id: id.to_string(),
        name,
        css,
        builtin,
    })
}

fn validate_root(root: &str) -> Result<PathBuf, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err(format!("Folder does not exist: {root}"));
    }
    root_path
        .canonicalize()
        .map_err(|e| format!("Invalid folder: {e}"))
}

/// Join a folder-relative path onto the folder root, rejecting anything that
/// could escape the folder (absolute paths, `..`, prefixes, NUL bytes).
fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if rel.is_empty() {
        return Err("Path cannot be empty".into());
    }
    if rel.contains('\0') {
        return Err("Invalid path".into());
    }
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        return Err("Path must be relative".into());
    }
    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) => {}
            _ => return Err("Path may not contain '..' or root components".into()),
        }
    }
    Ok(root.join(rel_path))
}

fn rel_to_string(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn is_hidden(name: &str) -> bool {
    name.starts_with('.')
}

fn build_tree(dir: &Path, root: &Path) -> Result<Vec<FileNode>, String> {
    let mut nodes = Vec::new();
    let entries = fs::read_dir(dir).map_err(|e| format!("Could not read folder: {e}"))?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_hidden(&name) {
            continue;
        }
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        // Never follow symlinks while walking to avoid cycles.
        if file_type.is_symlink() {
            continue;
        }
        let rel = rel_to_string(root, &path);
        if file_type.is_dir() {
            let children = build_tree(&path, root)?;
            nodes.push(FileNode {
                name,
                path: rel,
                is_dir: true,
                children,
            });
        } else if file_type.is_file() {
            nodes.push(FileNode {
                name,
                path: rel,
                is_dir: false,
                children: Vec::new(),
            });
        }
    }
    nodes.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(nodes)
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

#[tauri::command]
async fn pick_folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Open a folder of markdown files")
        .pick_folder()
        .await
        .map(|handle| handle.path().to_string_lossy().to_string())
}

#[tauri::command]
fn list_tree(root: String) -> Result<Vec<FileNode>, String> {
    let root_path = validate_root(&root)?;
    build_tree(&root_path, &root_path)
}

#[tauri::command]
fn read_file(root: String, rel: String) -> Result<String, String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    if !path.is_file() {
        return Err(format!("File not found: {rel}"));
    }
    fs::read_to_string(&path).map_err(|e| format!("Could not read {rel}: {e}"))
}

#[tauri::command]
fn read_file_bytes(root: String, rel: String) -> Result<tauri::ipc::Response, String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    if !path.is_file() {
        return Err(format!("File not found: {rel}"));
    }
    let bytes = fs::read(&path).map_err(|e| format!("Could not read {rel}: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn write_file(root: String, rel: String, content: String) -> Result<(), String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create parent folder: {e}"))?;
    }
    fs::write(&path, content).map_err(|e| format!("Could not save {rel}: {e}"))
}

#[tauri::command]
fn create_file(root: String, rel: String) -> Result<(), String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    if path.exists() {
        return Err(format!("Already exists: {rel}"));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create parent folder: {e}"))?;
    }
    fs::write(&path, "").map_err(|e| format!("Could not create {rel}: {e}"))
}

#[tauri::command]
fn create_dir(root: String, rel: String) -> Result<(), String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    if path.exists() {
        return Err(format!("Already exists: {rel}"));
    }
    fs::create_dir_all(&path).map_err(|e| format!("Could not create folder: {e}"))
}

#[tauri::command]
fn rename_path(root: String, from: String, to: String) -> Result<(), String> {
    let root_path = validate_root(&root)?;
    let from_path = safe_join(&root_path, &from)?;
    let to_path = safe_join(&root_path, &to)?;
    if !from_path.exists() {
        return Err(format!("Not found: {from}"));
    }
    if to_path.exists() {
        return Err(format!("Already exists: {to}"));
    }
    if let Some(parent) = to_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create parent folder: {e}"))?;
    }
    fs::rename(&from_path, &to_path).map_err(|e| format!("Could not rename {from}: {e}"))
}

#[tauri::command]
fn delete_path(root: String, rel: String) -> Result<(), String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    let meta = fs::symlink_metadata(&path).map_err(|e| format!("Not found: {rel} ({e})"))?;
    if meta.is_dir() {
        fs::remove_dir_all(&path).map_err(|e| format!("Could not delete folder: {e}"))
    } else {
        fs::remove_file(&path).map_err(|e| format!("Could not delete file: {e}"))
    }
}

fn spawn_open(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(target).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(target).spawn();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("cmd")
        .args(["/C", "start", "", target])
        .spawn();
    result.map(|_| ()).map_err(|e| format!("Could not open: {e}"))
}

#[tauri::command]
fn absolute_path(root: String, rel: String) -> Result<String, String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn open_in_default_app(root: String, rel: String) -> Result<(), String> {
    let root_path = validate_root(&root)?;
    let path = safe_join(&root_path, &rel)?;
    if !path.exists() {
        return Err(format!("Not found: {rel}"));
    }
    spawn_open(&path.to_string_lossy())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let allowed = ["http://", "https://", "mailto:"];
    if !allowed.iter().any(|p| trimmed.starts_with(p)) {
        return Err("Only http, https, and mailto links can be opened externally".into());
    }
    spawn_open(trimmed)
}

#[tauri::command]
fn get_settings(app: tauri::AppHandle) -> Result<Settings, String> {
    let path = settings_path(&app)?;
    if !path.exists() {
        return Ok(Settings::default());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Could not read settings: {e}"))?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    let path = settings_path(&app)?;
    let raw = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, raw).map_err(|e| format!("Could not save settings: {e}"))
}

#[tauri::command]
fn list_themes(app: tauri::AppHandle) -> Result<Vec<ThemeFile>, String> {
    let dir = seed_builtin_themes(&app)?;
    let mut themes = Vec::new();

    for theme in BUILTIN_THEMES {
        let path = dir.join(format!("{}.css", theme.id));
        if let Ok(file) = read_theme_file(&path, theme.id, true) {
            themes.push(file);
        }
    }

    let mut custom = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let file_name = entry.file_name();
            let file_name = file_name.to_string_lossy();
            let Some(id) = file_name.strip_suffix(".css") else {
                continue;
            };
            if id.is_empty() || !valid_theme_id(id) || is_builtin_theme(id) {
                continue;
            }
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if let Ok(file) = read_theme_file(&path, id, false) {
                custom.push(file);
            }
        }
    }
    custom.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    themes.extend(custom);
    Ok(themes)
}

#[tauri::command]
fn create_theme(
    app: tauri::AppHandle,
    name: String,
    css: String,
) -> Result<ThemeFile, String> {
    let dir = seed_builtin_themes(&app)?;
    let display_name = sanitize_theme_display_name(&name)?;
    let base_id = slugify_theme_name(&display_name);
    if base_id.is_empty() {
        return Err("Theme name must contain at least one letter or number.".into());
    }

    let mut id = base_id.clone();
    let mut suffix = 2;
    while dir.join(format!("{id}.css")).exists() || is_builtin_theme(&id) {
        id = format!("{base_id}-{suffix}");
        suffix += 1;
    }

    let body = strip_theme_name_header(&css);
    let content = format!("/* Name: {display_name} */\n{body}");
    let path = dir.join(format!("{id}.css"));
    fs::write(&path, &content).map_err(|e| format!("Could not create theme: {e}"))?;
    Ok(ThemeFile {
        id,
        name: display_name,
        css: content,
        builtin: false,
    })
}

#[tauri::command]
fn save_theme_file(app: tauri::AppHandle, id: String, css: String) -> Result<ThemeFile, String> {
    let _ = seed_builtin_themes(&app)?;
    let path = theme_file_path_for(&app, &id)?;
    if !path.exists() {
        return Err(format!("Theme not found: {id}"));
    }
    fs::write(&path, &css).map_err(|e| format!("Could not save theme: {e}"))?;
    let builtin = is_builtin_theme(&id);
    let name = if builtin {
        builtin_theme(&id)
            .map(|t| t.name.to_string())
            .unwrap_or_else(|| id.clone())
    } else {
        theme_name_from_css(&css, &id)
    };
    Ok(ThemeFile {
        id,
        name,
        css,
        builtin,
    })
}

#[tauri::command]
fn delete_theme(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let _ = seed_builtin_themes(&app)?;
    if is_builtin_theme(&id) {
        return Err("Built-in themes cannot be deleted; use Reset to Default instead.".into());
    }
    let path = theme_file_path_for(&app, &id)?;
    if !path.exists() {
        return Err(format!("Theme not found: {id}"));
    }
    fs::remove_file(&path).map_err(|e| format!("Could not delete theme: {e}"))
}

#[tauri::command]
fn default_theme_css(id: String) -> Result<String, String> {
    builtin_theme(&id)
        .map(|t| t.css.to_string())
        .ok_or_else(|| format!("No built-in theme named {id}"))
}

#[tauri::command]
fn theme_dir_path(app: tauri::AppHandle) -> Result<String, String> {
    let dir = seed_builtin_themes(&app)?;
    Ok(dir.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

fn collect_links(content: &str) -> Vec<String> {
    let mut links = Vec::new();
    let bytes = content.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b'[' && bytes[i + 1] == b'[' {
            let start = i + 2;
            let mut j = start;
            let mut found = None;
            while j + 1 < bytes.len() {
                if bytes[j] == b'\n' || bytes[j] == b'[' {
                    break;
                }
                if bytes[j] == b']' && bytes[j + 1] == b']' {
                    found = Some(j);
                    break;
                }
                j += 1;
            }
            if let Some(end) = found {
                let inner = &content[start..end];
                let target = inner.split('|').next().unwrap_or(inner);
                let target = target.split('#').next().unwrap_or(target).trim();
                if !target.is_empty() {
                    links.push(target.to_string());
                }
                i = end + 2;
                continue;
            }
        }
        i += 1;
    }
    links
}

fn normalize_rel(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    let replaced = path.replace('\\', "/");
    for part in replaced.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn looks_like_markdown(rel: &str) -> bool {
    let lower = rel.to_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn resolve_link(
    source_id: &str,
    raw_target: &str,
    ids: &HashSet<String>,
    by_basename: &HashMap<String, Vec<String>>,
) -> Option<String> {
    let target = raw_target.trim().replace('\\', "/");
    if target.is_empty() {
        return None;
    }

    let mut candidates: Vec<String> = Vec::new();
    let normalized = normalize_rel(&target)?;
    candidates.push(normalized.clone());

    // If the link has no extension, also try appending .md / .markdown.
    let last_segment = normalized.rsplit('/').next().unwrap_or(&normalized);
    if !last_segment.contains('.') {
        candidates.push(format!("{normalized}.md"));
        candidates.push(format!("{normalized}.markdown"));
    }

    // 1. Relative to the folder root.
    for candidate in &candidates {
        if ids.contains(candidate) {
            return Some(candidate.clone());
        }
    }

    // 2. Relative to the folder containing the source note.
    let source_dir = match source_id.rfind('/') {
        Some(idx) => &source_id[..idx],
        None => "",
    };
    if !source_dir.is_empty() {
        for candidate in &candidates {
            if let Some(joined) = normalize_rel(&format!("{source_dir}/{candidate}")) {
                if ids.contains(&joined) {
                    return Some(joined);
                }
            }
        }
    }

    // 3. Unique basename match anywhere in the graph.
    for candidate in &candidates {
        let base = candidate.rsplit('/').next().unwrap_or(candidate).to_lowercase();
        if let Some(matches) = by_basename.get(&base) {
            if matches.len() == 1 {
                return Some(matches[0].clone());
            }
        }
    }

    // 4. Unique path-suffix match (e.g. [[folder/note.md]] → a/folder/note.md).
    for candidate in &candidates {
        let suffix = format!("/{}", candidate.to_lowercase());
        let matches: Vec<&String> = ids
            .iter()
            .filter(|id| id.to_lowercase().ends_with(&suffix))
            .collect();
        if matches.len() == 1 {
            return Some(matches[0].clone());
        }
    }

    None
}

fn folder_selected(rel: &str, folders: &[String]) -> bool {
    if folders.is_empty() {
        return true;
    }
    for folder in folders {
        let f = folder.trim_matches('/').to_lowercase();
        if f.is_empty() {
            return true; // root selection means the whole folder
        }
        let lower = rel.to_lowercase();
        if lower.starts_with(&(f + "/")) {
            return true;
        }
    }
    false
}

#[tauri::command]
fn scan_graph(root: String, folders: Vec<String>) -> Result<GraphData, String> {
    let root_path = validate_root(&root)?;
    let mut files: Vec<(String, String)> = Vec::new();

    for entry in WalkDir::new(&root_path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !is_hidden(&name)
        })
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = rel_to_string(&root_path, entry.path());
        if !looks_like_markdown(&rel) {
            continue;
        }
        if !folder_selected(&rel, &folders) {
            continue;
        }
        files.push((rel, entry.path().to_string_lossy().to_string()));
    }

    files.sort_by(|a, b| a.0.cmp(&b.0));

    let ids: HashSet<String> = files.iter().map(|(rel, _)| rel.clone()).collect();
    let mut by_basename: HashMap<String, Vec<String>> = HashMap::new();
    for id in &ids {
        let base = id.rsplit('/').next().unwrap_or(id).to_lowercase();
        by_basename.entry(base).or_default().push(id.clone());
    }

    let mut nodes = Vec::with_capacity(files.len());
    let mut edges = Vec::new();
    let mut seen_edges: HashSet<(String, String)> = HashSet::new();

    for (rel, abs) in &files {
        let file_name = rel.rsplit('/').next().unwrap_or(rel);
        let name = file_name
            .strip_suffix(".md")
            .or_else(|| file_name.strip_suffix(".markdown"))
            .or_else(|| file_name.strip_suffix(".MD"))
            .unwrap_or(file_name)
            .to_string();
        let folder = match rel.rfind('/') {
            Some(idx) => rel[..idx].to_string(),
            None => String::new(),
        };
        nodes.push(GraphNode {
            id: rel.clone(),
            name,
            folder,
        });

        let content = match fs::read_to_string(abs) {
            Ok(c) => c,
            Err(_) => continue,
        };
        for raw_target in collect_links(&content) {
            if let Some(target) = resolve_link(rel, &raw_target, &ids, &by_basename) {
                if &target == rel {
                    continue;
                }
                if seen_edges.insert((rel.clone(), target.clone())) {
                    edges.push(GraphEdge {
                        source: rel.clone(),
                        target,
                    });
                }
            }
        }
    }

    Ok(GraphData { nodes, edges })
}

// ---------------------------------------------------------------------------
// CLI (`ytt`) support
// ---------------------------------------------------------------------------

/// Folder passed on the command line (`--open-folder <path>` / `ytt <folder>`),
/// held until the frontend picks it up during startup.
pub struct PendingFolder(pub Mutex<Option<String>>);

fn parse_open_folder_arg(args: &[String], cwd: &Path) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        let value = if arg == "--open-folder" {
            i += 1;
            args.get(i).map(String::as_str)
        } else if let Some(rest) = arg.strip_prefix("--open-folder=") {
            Some(rest)
        } else {
            None
        };
        if let Some(value) = value {
            let value = value.trim();
            if value.is_empty() {
                return None;
            }
            let path = Path::new(value);
            let abs = if path.is_absolute() {
                path.to_path_buf()
            } else {
                cwd.join(path)
            };
            return Some(abs.to_string_lossy().to_string());
        }
        i += 1;
    }
    // Also accept a bare folder argument: `Yttrium /path/to/folder`.
    for arg in args.iter().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        let path = Path::new(arg);
        let abs = if path.is_absolute() {
            path.to_path_buf()
        } else {
            cwd.join(path)
        };
        if abs.is_dir() {
            return Some(abs.to_string_lossy().to_string());
        }
    }
    None
}

#[tauri::command]
fn take_initial_folder(state: State<'_, PendingFolder>) -> Result<Option<String>, String> {
    let pending = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "Folder state lock poisoned".to_string())?;
        guard.take()
    };
    match pending {
        None => Ok(None),
        Some(folder) => {
            validate_root(&folder)?;
            Ok(Some(folder))
        }
    }
}

fn cli_source_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Ok(resource_dir) = app.path().resource_dir() {
        let bundled = resource_dir.join("ytt");
        if bundled.is_file() {
            return Some(bundled);
        }
    }
    // Development fallback when running from the repository (`cargo tauri dev`).
    let repo_script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("scripts")
        .join("ytt");
    if repo_script.is_file() {
        return Some(repo_script);
    }
    None
}

fn write_cli_file(dir: &Path, content: &[u8]) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let tmp = dir.join(format!(".ytt.tmp.{}", std::process::id()));
    fs::write(&tmp, content).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("Could not make ytt executable: {e}"))?;
    }
    let dest = dir.join("ytt");
    fs::rename(&tmp, &dest).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not install {}: {e}", dest.display())
    })?;
    Ok(dest)
}

fn install_cli_impl(app: &tauri::AppHandle) -> Result<String, String> {
    let source = cli_source_path(app)
        .ok_or_else(|| "Could not find the bundled ytt script.".to_string())?;
    let content =
        fs::read(&source).map_err(|e| format!("Could not read {}: {e}", source.display()))?;

    if let Some(dir) = std::env::var_os("YTTRIUM_CLI_DIR") {
        let dir = PathBuf::from(dir);
        let dest = write_cli_file(&dir, &content)?;
        return Ok(format!("Installed ytt to {}", dest.display()));
    }

    if let Ok(dest) = write_cli_file(Path::new("/usr/local/bin"), &content) {
        return Ok(format!("Installed ytt to {}", dest.display()));
    }

    #[cfg(target_os = "macos")]
    {
        // macOS: ask for administrator privileges through the standard prompt so
        // `ytt` lands in /usr/local/bin (already on PATH for most users).
        let tmp = std::env::temp_dir().join(format!("ytt-install-{}", std::process::id()));
        if fs::write(&tmp, &content).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755));
            }
            let escaped = tmp
                .to_string_lossy()
                .replace('\\', "\\\\")
                .replace('"', "\\\"");
            let shell = format!(
                "mkdir -p /usr/local/bin && cp \"{escaped}\" /usr/local/bin/ytt && chmod 755 /usr/local/bin/ytt"
            );
            let script = format!(
                "do shell script \"{}\" with administrator privileges",
                shell.replace('\\', "\\\\").replace('"', "\\\"")
            );
            let status = std::process::Command::new("osascript")
                .arg("-e")
                .arg(&script)
                .status();
            let _ = fs::remove_file(&tmp);
            if let Ok(status) = status {
                if status.success() {
                    return Ok("Installed ytt to /usr/local/bin/ytt".to_string());
                }
            }
        }
    }

    let home = std::env::var_os("HOME")
        .ok_or_else(|| "Could not determine the home directory.".to_string())?;
    let dir = PathBuf::from(home).join(".local").join("bin");
    let dest = write_cli_file(&dir, &content)?;
    let in_path = std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|p| p == dir))
        .unwrap_or(false);
    if in_path {
        Ok(format!("Installed ytt to {}", dest.display()))
    } else {
        Ok(format!(
            "Installed ytt to {}. Add {} to your PATH to run `ytt` from any terminal.",
            dest.display(),
            dir.display()
        ))
    }
}

fn run_cli_install(app: tauri::AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        let (ok, message) = match install_cli_impl(&app) {
            Ok(message) => (true, message),
            Err(message) => (false, message),
        };
        let _ = handle.emit(
            "cli-install-result",
            serde_json::json!({ "ok": ok, "message": message }),
        );
    });
}

// ---------------------------------------------------------------------------
// App entry
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let initial_folder = parse_open_folder_arg(&args, &cwd);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            if let Some(folder) = parse_open_folder_arg(&argv, Path::new(&cwd)) {
                let _ = app.emit("open-folder", folder);
            }
        }))
        .manage(PendingFolder(Mutex::new(initial_folder)))
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "install-cli" {
                run_cli_install(app.clone());
            }
        })
        .setup(|app| {
            // Minimal menu: keep clipboard actions, but leave Cmd+Z and Cmd+W to
            // the webview so CodeMirror/vim and tab closing can use them.
            let install_cli_item =
                MenuItemBuilder::with_id("install-cli", "Install ytt Command-Line Tool…")
                    .build(app)?;
            let app_menu = SubmenuBuilder::new(app, "Yttrium")
                .about(None)
                .separator()
                .item(&install_cli_item)
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .cut()
                .copy()
                .paste()
                .separator()
                .select_all()
                .build()?;
            let window_menu = SubmenuBuilder::new(app, "Window")
                .minimize()
                .maximize()
                .build()?;
            let menu = MenuBuilder::new(app)
                .items(&[&app_menu, &edit_menu, &window_menu])
                .build()?;
            app.set_menu(menu)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pick_folder,
            list_tree,
            read_file,
            read_file_bytes,
            write_file,
            create_file,
            create_dir,
            rename_path,
            delete_path,
            absolute_path,
            open_in_default_app,
            open_url,
            get_settings,
            save_settings,
            list_themes,
            create_theme,
            save_theme_file,
            delete_theme,
            default_theme_css,
            theme_dir_path,
            scan_graph,
            take_initial_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yttrium");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_themes_define_graph_variables() {
        for theme in BUILTIN_THEMES {
            let block = graph_vars_block(theme.css)
                .unwrap_or_else(|| panic!("{} is missing graph variables", theme.id));
            assert!(block.contains("--graph-node-color"));
            assert!(block.contains("--graph-node-palette"));
            assert!(block.contains("--graph-edge-color"));
            assert!(block.contains("--graph-edge-highlight-color"));
            assert!(block.contains("--graph-edge-width"));
        }
    }

    #[test]
    fn links_are_extracted() {
        let content = "See [[note.md]] and [[sub/other.md|alias]] and [[bad\nlink]].";
        assert_eq!(collect_links(content), vec!["note.md", "sub/other.md"]);
    }

    #[test]
    fn normalize_handles_dot_segments() {
        assert_eq!(normalize_rel("./a/b/../c.md").as_deref(), Some("a/c.md"));
        assert_eq!(normalize_rel("../outside.md"), None);
    }

    #[test]
    fn parses_open_folder_flag() {
        let args: Vec<String> = ["yttrium", "--open-folder", "notes", "--other"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            parse_open_folder_arg(&args, Path::new("/tmp/work")).as_deref(),
            Some("/tmp/work/notes")
        );
        let args: Vec<String> = ["yttrium", "--open-folder=/abs/dir"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            parse_open_folder_arg(&args, Path::new("/tmp/work")).as_deref(),
            Some("/abs/dir")
        );
        let args: Vec<String> = ["yttrium", "--open-folder"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(parse_open_folder_arg(&args, Path::new("/tmp/work")), None);
    }

    #[test]
    fn parses_bare_folder_argument() {
        let tmp = std::env::temp_dir();
        let args: Vec<String> = ["yttrium".to_string(), tmp.to_string_lossy().to_string()].to_vec();
        assert_eq!(
            parse_open_folder_arg(&args, Path::new("/tmp")),
            Some(tmp.to_string_lossy().to_string())
        );
        let args: Vec<String> = ["yttrium", "--not-a-folder"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(parse_open_folder_arg(&args, Path::new("/tmp")), None);
    }

    #[test]
    fn folder_filter_works() {
        let folders = vec!["sub".to_string()];
        assert!(folder_selected("sub/a.md", &folders));
        assert!(folder_selected("sub/deep/a.md", &folders));
        assert!(!folder_selected("subway/a.md", &folders));
        assert!(!folder_selected("a.md", &folders));
    }

    #[test]
    fn resolve_links_relative_and_by_basename() {
        let ids: HashSet<String> = ["a.md", "sub/b.md", "sub/deep/c.md"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let mut by_basename: HashMap<String, Vec<String>> = HashMap::new();
        for id in &ids {
            let base = id.rsplit('/').next().unwrap().to_lowercase();
            by_basename.entry(base).or_default().push(id.clone());
        }
        assert_eq!(
            resolve_link("sub/b.md", "a.md", &ids, &by_basename).as_deref(),
            Some("a.md")
        );
        assert_eq!(
            resolve_link("a.md", "deep/c.md", &ids, &by_basename).as_deref(),
            Some("sub/deep/c.md")
        );
        assert_eq!(
            resolve_link("sub/b.md", "c", &ids, &by_basename).as_deref(),
            Some("sub/deep/c.md")
        );
        assert_eq!(resolve_link("a.md", "missing.md", &ids, &by_basename), None);
    }
}
