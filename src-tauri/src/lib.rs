use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use tauri::menu::{MenuBuilder, SubmenuBuilder};
use tauri::Manager;
use walkdir::WalkDir;

pub const DEFAULT_THEME_CSS: &str = r#"/* Yttrium theme — edit any of these variables to customize the look. */
:root {
  /* Surfaces */
  --bg: #fbfaf7;
  --bg-panel: #f3f1eb;
  --bg-elevated: #ffffff;
  --bg-hover: #eae7de;
  --bg-active: #e0dcd0;
  --bg-overlay: rgba(28, 25, 23, 0.32);
  --border: #e2ded4;
  --border-strong: #cdc7ba;

  /* Text */
  --fg: #24221f;
  --fg-muted: #757067;
  --fg-faint: #a49e93;
  --fg-on-accent: #ffffff;

  /* Accent */
  --accent: #c2410c;
  --accent-hover: #9a3412;
  --accent-soft: rgba(194, 65, 12, 0.12);
  --danger: #b91c1c;
  --success: #15803d;

  /* Typography */
  --font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --mono-font-family: "SF Mono", ui-monospace, Menlo, Consolas, "Liberation Mono", monospace;
  --font-size: 13px;
  --editor-font-size: 16px;
  --editor-line-height: 1.7;
  --line-height: 1.5;

  /* Layout & spacing */
  --sidebar-width: 256px;
  --tab-height: 38px;
  --status-height: 26px;
  --radius: 7px;
  --panel-padding: 12px;
  --editor-max-width: 780px;
  --editor-padding: 56px;
  --editor-padding-top: 40px;

  /* Code & selection */
  --code-bg: #efede6;
  --code-border: #e2ded4;
  --selection-bg: rgba(194, 65, 12, 0.2);
  --shadow: 0 8px 28px rgba(28, 25, 23, 0.14);
  --mark-bg: rgba(250, 204, 21, 0.35);
}
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub last_vault: Option<String>,
    pub vim_mode: bool,
    /// Empty vector means the whole vault (including all subfolders).
    pub graph_folders: Vec<String>,
    pub sidebar_width: Option<u32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            last_vault: None,
            vim_mode: true,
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

fn theme_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("theme.css"))
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(config_dir(app)?.join("settings.json"))
}

fn ensure_theme(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = theme_path(app)?;
    if !path.exists() {
        fs::write(&path, DEFAULT_THEME_CSS).map_err(|e| format!("Could not write theme: {e}"))?;
    }
    Ok(path)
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

/// Join a vault-relative path onto the vault root, rejecting anything that
/// could escape the vault (absolute paths, `..`, prefixes, NUL bytes).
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
fn get_theme(app: tauri::AppHandle) -> Result<String, String> {
    let path = ensure_theme(&app)?;
    fs::read_to_string(&path).map_err(|e| format!("Could not read theme: {e}"))
}

#[tauri::command]
fn save_theme(app: tauri::AppHandle, css: String) -> Result<(), String> {
    let path = ensure_theme(&app)?;
    fs::write(&path, css).map_err(|e| format!("Could not save theme: {e}"))
}

#[tauri::command]
fn reset_theme(app: tauri::AppHandle) -> Result<String, String> {
    let path = ensure_theme(&app)?;
    fs::write(&path, DEFAULT_THEME_CSS).map_err(|e| format!("Could not write theme: {e}"))?;
    Ok(DEFAULT_THEME_CSS.to_string())
}

#[tauri::command]
fn theme_file_path(app: tauri::AppHandle) -> Result<String, String> {
    let path = ensure_theme(&app)?;
    Ok(path.to_string_lossy().to_string())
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

    // 1. Relative to the vault root.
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
            return true; // root selection means the whole vault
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
// App entry
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // Minimal macOS menu: keep clipboard actions, but leave Cmd+Z and
            // Cmd+W to the webview so CodeMirror/vim and tab closing can use them.
            let app_menu = SubmenuBuilder::new(app, "Yttrium")
                .about(None)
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
            get_theme,
            save_theme,
            reset_theme,
            theme_file_path,
            scan_graph
        ])
        .run(tauri::generate_context!())
        .expect("error while running Yttrium");
}

#[cfg(test)]
mod tests {
    use super::*;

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
