# Yttrium — Developer Documentation

This document describes how Yttrium is built, how its modules fit together, and
what to know when changing the code. For the user-facing overview, see
[README.md](README.md).

## Stack overview

- **Shell/backend:** Tauri 2 + Rust (`src-tauri/`)
  - Native window/menu, filesystem commands with folder path validation, folder
    tree, file CRUD, settings, theme file management, graph scanning, folder
    picker (`rfd`), and opening URLs/files with the OS.
- **Frontend:** Vanilla JavaScript + Vite (`src/`), built to `dist/` and served
  by Tauri as static assets.
  - CodeMirror 6 (`codemirror` meta package + explicit `@codemirror/*` deps)
    for editing, markdown parsing (`@codemirror/lang-markdown` / Lezer) and
    search/history.
  - `@replit/codemirror-vim` for modal vim keybindings.
  - Custom `ViewPlugin` decorations for the WYSIWYG “live preview”.
  - Dependency-free canvas force-directed graph.
  - `pdfjs-dist` lazy-loaded when a PDF tab is opened.
- **Tests:** Playwright (`playwright-core`) driving the built bundle in headless
  Helium/Chromium against an in-browser Tauri IPC mock, plus Rust unit tests.

No frontend framework, no CSS framework, no state library. The entire initial
JS bundle is ~750 KB minified (~250 KB gzipped); PDF.js (~490 KB + 1.27 MB
worker) and the vim/Lezer chunks load on demand as separate chunks.

## Repository layout

```
index.html                 app shell markup (sidebar, tabs, toolbar, modals, …)
vite.config.js             static build config (outDir dist/, base ./)
package.json               scripts + frontend dependencies
themes/                    embedded sources for built-in themes, one CSS file each
  default.css              Default (Yttrium) theme — compiled into Rust via include_str!
  github-light.css         GitHub Light
  github-dark.css          GitHub Dark
  catppuccin-mocha.css     Catppuccin Mocha
  catppuccin-latte.css     Catppuccin Latte
  monokai.css              Monokai
  dracula.css              Dracula
  nord.css                 Nord
  gruvbox-dark.css         Gruvbox Dark
  gruvbox-light.css        Gruvbox Light
  solarized-light.css      Solarized Light
  solarized-dark.css       Solarized Dark
  one-dark.css             One Dark
  tokyo-night.css          Tokyo Night
src/                       frontend modules (loaded from src/main.js)
  main.js                  imports styles.css and app.js
  app.js                   state, tabs, explorer, wikilinks, graph scope, UI glue
  cm-editor.js             CodeMirror 6 wrapper, commands, vim compartment, Ex
  live-preview.js          live-preview decorations/widgets + task toggle
  graph.js                 canvas graph view (physics, camera, interactions)
  pdf-viewer.js            lazy PDF.js canvas viewer
  platform.js              IS_MAC / MOD_LABEL / MOD_COMBO / isPrimaryMod / isLinkOpenModifier / modClick helpers
  styles.css               base UI styling + fallback CSS variables
  tauri.js                 thin bridge to window.__TAURI__ (invoke/convertFileSrc)
src-tauri/
  Cargo.toml               tauri features ("protocol-asset"), dependencies, release profile
  build.rs                 tauri_build::build()
  tauri.conf.json          window, bundle, security/assetProtocol config
  capabilities/default.json  core:default capability for the "main" window
  icons/                   generated app icons (png/icns/ico)
  src/main.rs              calls yttrium_lib::run()
  src/lib.rs               all Tauri commands, graph scanning, menu setup, tests
scripts/
  ytt                      `ytt [folder]` CLI wrapper (macOS bundle-aware + Linux binary lookup)
  install-cli.sh           installs ytt into /usr/local/bin or ~/.local/bin
  install.sh               full Linux + macOS app installer (downloads a release, verifies SHA256SUMS)
.github/workflows/
  release.yml              tag-triggered release pipeline (Linux + macOS arm64/x64, assets, SHA256SUMS)
tests/
  mock-tauri.js            in-browser mock of the Rust IPC layer + event bus (themes fixtures from themes/*.css)
  e2e.mjs                  Playwright end-to-end test (171 checks, incl. Linux keybindings, CLI flows, zoomed graph drag)
  install-sh.test.mjs      install.sh tests with a mock GitHub Releases API + fake OS tools (5 tests)
SPEC.md                    original specification
```

## Development workflow

Prerequisites: Rust stable + Cargo, Node.js + npm, Tauri CLI v2
(`cargo install tauri-cli --version "^2"`), and platform Tauri requirements
(Xcode command line tools on macOS; on Linux the WebKitGTK 4.1 development
packages, `librsvg`, `libxdo`, etc. — see the Linux section in
[README.md](README.md#linux)).

```sh
npm install
cargo tauri dev              # runs `npm run build`, compiles Rust, launches app
cargo tauri build                    # all bundles for current platform
cargo tauri build --bundles app      # just Yttrium.app (macOS)
cargo tauri build --bundles dmg      # .app + .dmg
npm run build                # frontend only, into dist/
npm test                     # build + full Playwright UI suite
cd src-tauri && cargo test   # Rust unit tests
```

`tauri.conf.json` sets `beforeDevCommand`/`beforeBuildCommand` to
`npm run build` and `frontendDist` to `../dist`; there is no Vite dev server
configured in Tauri. After changing frontend code while `cargo tauri dev` is
running, rebuild/reload the app (restart `cargo tauri dev`) so the embedded dist
is refreshed.

Built-in theme CSS files are **not** shipped as frontend assets. They are
compiled into the Rust binary with `include_str!("../../themes/<id>.css")` (see
`BUILTIN_THEMES` in `src-tauri/src/lib.rs`) and written out as individual
`<id>.css` files into the user's config `themes/` directory on startup/list.
The frontend receives every theme's CSS from the backend (`list_themes`) rather
than fetching files from `dist/`.

Release profile in `src-tauri/Cargo.toml`: `opt-level = "s"`, `lto = true`,
`codegen-units = 1`, `panic = "abort"`, `strip = true`. A native macOS build is
arm64 only (~3.9 MiB `.app`); the release workflow builds separate arm64 and
x64 `.dmg`s (~4 MiB app each, ~2–3 MiB compressed DMG). If you need a single
universal app locally, run `rustup target add x86_64-apple-darwin` and
`cargo tauri build --target universal-apple-darwin` (roughly double the binary
size since it contains both architectures).

### Tests

`npm test` runs `vite build` then `node tests/e2e.mjs`.

- The static server in `tests/e2e.mjs` serves `dist/` on a random localhost port.
- `tests/mock-tauri.js` injects `window.__TAURI__` via `page.addInitScript` before
  app code runs. It implements an in-memory folder and an in-memory themes map
  for every command; `files` is a map of relative path → text, `dirs` is a list
  of folder paths, `pdfBase64` supplies bytes for `.pdf` files, `themes` is an
  array of `{ id, name, css, builtin, defaultCss }` seeded by the test from
  `themes/*.css`, and `calls` records every invocation so tests can assert
  backend interactions. `mock.settings` and `mock.themes` reflect saved
  settings/theme files. Its `DEFAULT_THEME` export reads `themes/default.css`.
- The theme tests cover selecting/editing built-in theme files, cancel/restore,
  creating multiple custom theme files, grouping in the dropdown, external file
  edits reloading on focus, two-step delete, resetting built-in themes to their
  embedded default CSS, and persistence of `settings.theme`.
- A third browser context overrides `navigator.platform`/`userAgent` to Linux
  and verifies Ctrl-based tooltips/hints, Ctrl+`+`/`-`/`0` zoom (Meta does not
  zoom), Ctrl-only wikilink opening, and Ctrl+W close-tab handling.
- Other checks cover interface zoom persistence, plain-click vs Cmd/Ctrl-click
  behavior for wikilinks and markdown links (including clicking elsewhere on the
  same line), external URL opening, same-document `#heading` links,
  cross-note `note.md#heading` links, GFM tables (`thead`/`tbody`, column
  alignment, bold/code cells, click-to-edit raw Markdown and re-render),
  toolbar show/hide persistence, link cursor/tooltip, subfolder tree
  indentation, draggable tabs, PDF selectable text, Single Page/Scrolling
  modes, pinch zoom, per-tab PDF state restoration, and image/PDF/theme
  rendering.
- CLI coverage in `e2e.mjs`:
  - `sh -n` syntax checks for `scripts/ytt`/`scripts/install-cli.sh`;
    `ytt --help`, missing-folder and too-many-arguments errors; installs into a
    temp dir with `--dest` and verifies the executable mode/content.
  - Fake `uname`/`open` (macOS branch) and fake `uname` + `YTTRIUM_BIN` (Linux
    branch) verify the launch command and `--open-folder <absolute path>` args.
  - Browser context with `initialFolder` verifies initial CLI folder beats
    `last_folder`, that `take_initial_folder` is invoked, and that `last_folder`
    is saved. Emitting `open-folder` events verifies same-folder tab preservation,
    switching folders, and `cli-install-result` toast.
- `mock-tauri.js` now includes a simple event bus (`event.listen`) and a
  `take_initial_folder` handler (returns `fixture.initialFolder` once).
- `tests/install-sh.test.mjs` (`node --test`, also run by `npm test`) spins up a
  local mock GitHub Releases API and fake platform tools (`uname`, `hdiutil`,
  `ditto`, `sudo`, `apt-get`) to exercise `scripts/install.sh` on any host:
  help/arg validation; Linux `--user` AppImage install (wrapper, desktop file,
  icon, wrapper invocation with `--open-folder`, uninstall); Linux `.deb`
  selection + apt-get invocation; macOS `--user` DMG mount/install of
  `Yttrium.app` + `ytt` + uninstall; and checksum-mismatch rejection. Tests set
  `YTTRIUM_API_BASE` to the mock server and use isolated `HOME` temp dirs.
- The suite launches Chromium via `playwright-core` using
  `/Applications/Helium.app/Contents/MacOS/Helium` by default. Change
  `executablePath` in `tests/e2e.mjs` (or install Playwright's Chromium) on
  other machines.
- Screenshots from each stage are written to `/tmp/yttrium-e2e/`.
- `window.__yttriumDebug = { state, openFile, setSidebarView, refreshGraph }` is
  exposed in `app.js` for diagnostics and tests (e.g. reading graph node
  positions).
- When adding a Rust command that the frontend invokes, add a matching handler to
  `tests/mock-tauri.js`, otherwise the UI suite will throw “Unknown mock command”.
- Rust unit tests in `src-tauri/src/lib.rs` (7 tests) cover wikilink extraction,
  path normalization, folder filtering, link resolution, CLI `--open-folder`
  argument parsing and that every built-in theme defines the graph variables. Run `npm run build` once before `cargo test` in a fresh
  checkout: the Tauri `generate_context!` macro requires `dist/` to exist even
  for unit tests.

## Backend (`src-tauri/src/lib.rs`)

### Folder safety

- `validate_root` ensures the folder path exists, is a directory, and
  canonicalizes it.
- `safe_join(root, rel)` rejects empty paths, NUL bytes, absolute paths, `..`,
  root/prefix components; every path-taking command uses it.
- `build_tree` lists a folder recursively, skipping hidden entries (`.` prefix)
  and symlinks (to avoid cycles), sorting directories before files then
  case-insensitively by name. Returns `FileNode { name, path, is_dir, children }`
  with forward-slash relative paths.

### Commands

Registered in `run()` via `tauri::generate_handler!`:

| Command | JS args | Behavior |
| --- | --- | --- |
| `pick_folder` | — | Async `rfd` folder dialog; returns `Option<String>` path |
| `list_tree` | `root` | Recursive `FileNode[]` for the explorer |
| `read_file` | `root`, `rel` | UTF-8 text (markdown/source) |
| `read_file_bytes` | `root`, `rel` | Raw bytes via `tauri::ipc::Response` (ArrayBuffer in JS); used by the PDF viewer |
| `write_file` | `root`, `rel`, `content` | Creates parent dirs, writes text |
| `create_file` | `root`, `rel` | Fails if exists; creates empty file |
| `create_dir` | `root`, `rel` | Fails if exists; creates folder |
| `rename_path` | `root`, `from`, `to` | Fails if target exists; creates target parent |
| `delete_path` | `root`, `rel` | File or recursive folder delete (UI confirms first) |
| `absolute_path` | `root`, `rel` | Absolute path string (currently unused by UI; kept for extensions) |
| `open_in_default_app` | `root`, `rel` | `open` / `xdg-open` / `cmd /C start` |
| `open_url` | `url` | Only `http://`, `https://`, `mailto:` |
| `get_settings` / `save_settings` | `settings` | JSON at app config dir `settings.json` |
| `list_themes` | — | Seeds built-in themes if missing, reads every `.css` in config `themes/`, returns `ThemeFile[] { id, name, css, builtin }` (built-ins first, then custom sorted by name) |
| `create_theme` | `name`, `css` | Sanitizes display name, slugifies to a unique safe id (`ocean-blue`, `ocean-blue-2`, …), writes `themes/<id>.css` with a leading `/* Name: … */` header, returns the new `ThemeFile` |
| `save_theme_file` | `id`, `css` | Overwrites existing `themes/<id>.css` (built-in or custom) and returns the updated `ThemeFile` |
| `delete_theme` | `id` | Removes a custom theme file; built-in ids are rejected |
| `default_theme_css` | `id` | Returns the embedded original CSS for a built-in theme (used by “Reset to Built-in Default” without writing the file) |
| `theme_dir_path` | — | Absolute path of the config `themes/` directory, shown in the Theme modal |
| `scan_graph` | `root`, `folders` | Returns `{ nodes, edges }` for markdown files |
| `take_initial_folder` | — | Takes (and clears) the folder passed on the command line via `--open-folder`, validates it with `validate_root`, returns `Result<Option<String>, String>` |

**Theme file storage:** Every theme — including all pre-installed presets — is
stored as its own `.css` file under `<app_config_dir>/themes/`:

- `BUILTIN_THEMES` in `lib.rs` lists `(id, display name, include_str!("../../themes/<id>.css"))`
  for all 14 built-in themes. `DEFAULT_THEME_CSS` is
  `include_str!("../../themes/default.css")`.
- `seed_builtin_themes()` creates `themes/` and writes each built-in file if it
  is missing (existing files are never overwritten, so user edits persist).
- **Legacy migration:** if the old single `<app_config_dir>/theme.css` exists,
  differs from the default CSS, and `themes/custom.css` does not exist, its body
  is migrated to `themes/custom.css` with a `/* Name: Custom */` header and the
  legacy file is removed. A previous `settings.theme == "custom"` then resolves
  to that file.
- Custom file ids are restricted to `[a-z0-9_-]` (max 80 chars); display names
  are read from a leading `/* Name: … */` comment, falling back to the file
  stem. The file stem remains the stable id used in `settings.theme`.
- Theme file read/write errors are returned as `Err(String)` → toast in the UI.

Settings shape (`Settings`, snake_case JSON; `#[serde(default)]` fills missing
fields from `Default` so older `settings.json` files keep working):

```json
{
  "last_folder": "/path/to/folder",
  "vim_mode": true,
  "show_toolbar": true,
  "theme": "default",
  "zoom": 1.0,
  "graph_folders": [],
  "sidebar_width": null
}
```

- `graph_folders: []` means the whole folder.
- `sidebar_width` is `null` unless the user dragged the resizer.
- `show_toolbar` controls visibility of the markdown formatting toolbar (toggled
  from the sidebar footer button).
- `theme` is the id of a theme file in config `themes/` — a built-in id
  (`default`, `github-light`, `github-dark`, `catppuccin-mocha`,
  `catppuccin-latte`, `monokai`, `dracula`, `nord`, `gruvbox-dark`,
  `gruvbox-light`, `solarized-light`, `solarized-dark`, `one-dark`,
  `tokyo-night`) or a custom id such as `ocean-blue`.
- `zoom` is the interface zoom factor (clamped 0.6–2.0 in 0.1 steps, default 1).

Config directory is Tauri's `app_config_dir()` for identifier
`com.yttrium.app`. Settings saved to disk by the frontend always include all of
the fields above (`saveSettingsSoon`).

### Graph scanning

- `WalkDir` over the folder skipping hidden names and symlinks; keeps `.md` and
  `.markdown` (case-insensitive).
- Folder filter: a file is included if any selected folder is empty (root ⇒ all)
  or the relative path starts with `folder/`. Selecting a folder implicitly
  includes its subfolders.
- `collect_links` scans for `[[...]]` (no newlines or nested `[`), strips
  `|alias` and `#heading`, trims whitespace.
- Node ids are folder-relative paths; display names strip `.md`/`.markdown`;
  `folder` is the dirname.
- `resolve_link` order:
  1. folder-root-relative (exact path; if last segment has no `.` extension, also
     try `.md` and `.markdown`)
  2. relative to the source note's directory
  3. unique basename match (case-insensitive)
  4. unique path-suffix match (case-insensitive)
- Self-links and duplicate edges are dropped. Links to non-markdown files (e.g.
  PDFs) don't resolve to a node so they don't appear as graph edges.

### Menu & Tauri config

- A custom macOS menu is built in `.setup()` (`Yttrium` app menu with
  About/Hide/Quit, `Edit` with Cut/Copy/Paste/Select All, `Window` with
  Minimize/Maximize). Close Window and Undo/Redo menu items are deliberately
  omitted so `⌘W` reaches the webview (close tab) and `⌘Z` reaches
  CodeMirror/vim/history rather than native menu undo. Clipboard items remain in
  the Edit menu so `⌘C`/`⌘V` work in the webview.
- `tauri.conf.json`: `withGlobalTauri: true` (frontend uses `window.__TAURI__`
  without `@tauri-apps/api` npm packages), `csp: null` (theme CSS and data URLs),
  `assetProtocol` enabled with scope `["**", "/**", "$HOME/**"]` so markdown
  images can be loaded with `convertFileSrc` from any folder location. The
  `protocol-asset` Cargo feature is required for this to build.
- Capability file `capabilities/default.json` grants `core:default` to the main
  window. Custom commands don't require extra permissions.

### Adding a backend command

1. Add a `#[tauri::command]` fn in `lib.rs` (use `validate_root`/`safe_join` for
   any path input; return `Result<T, String>`).
2. Add it to `generate_handler![…]`.
3. Wrap calls in JS through `src/tauri.js` `invoke('cmd', args)` (top-level arg
   names match Rust parameter names; struct fields use serde names).
4. Add a mock handler in `tests/mock-tauri.js`; add an assertion in
   `tests/e2e.mjs` if user-visible.

## CLI (`ytt`) & single-instance forwarding

### Flow

```
ytt [folder]  (scripts/ytt)
  ├─ resolve folder to absolute real path (default: cwd)
  ├─ macOS:  open -n -a Yttrium.app --args --open-folder <abs>
  └─ Linux:  nohup <yttrium-binary> --open-folder <abs> &   (detached)
        ├─ no running instance → app starts and opens the folder
        └─ running instance → tauri-plugin-single-instance invokes the callback
           in the first process, second process exits; callback focuses the
           window and emits `open-folder` with the folder path
```

### Backend (`lib.rs`)

- `parse_open_folder_arg(args, cwd)` handles `--open-folder <path>`,
  `--open-folder=<path>`, and a bare positional directory (resolved relative to
  `cwd`). Tested with unit tests.
- `run()` parses `std::env::args()` before building; the result is stored in
  managed state `PendingFolder(Mutex<Option<String>>)`. `take_initial_folder`
  takes and validates it on first frontend boot.
- `tauri-plugin-single-instance` is registered first on the builder. Its
  callback receives `(app, argv, cwd)`, focuses/unminimizes the `main` window,
  and emits `open-folder` when argv contains a folder. (No JS package or
  capability permissions needed beyond core events.)
- **Install CLI menu:** the `Yttrium` menu includes **Install ytt
  Command-Line Tool…** (`MenuItemBuilder::with_id("install-cli", …)`).
  `on_menu_event` spawns a thread running `install_cli_impl`:
  1. Finds the script: `resource_dir()/ytt` (bundled) or
     `CARGO_MANIFEST_DIR/../scripts/ytt` (dev).
  2. Tries `YTTRIUM_CLI_DIR` if set, then `/usr/local/bin` (direct write).
  3. On macOS, if `/usr/local/bin` isn't writable, runs `osascript` with
     `administrator privileges` to copy `ytt` there (standard password prompt).
  4. Otherwise installs to `~/.local/bin/ytt` (and mentions adding it to PATH if
     needed). For `.deb`/`.rpm` packages this menu path isn't needed because
     `ytt` is installed directly to `/usr/bin/ytt`.
  5. Emits `cli-install-result` with `{ ok, message }`; the frontend shows it as
     a toast.
- **Packaging (`tauri.conf.json`):**
  - `bundle.resources` maps `"../scripts/ytt": "ytt"` → macOS app bundle gets
    `Contents/Resources/ytt` (resources config paths are relative to
    `src-tauri/`).
  - `bundle.linux.deb.files` / `rpm.files` map `"/usr/bin/ytt":
    "../scripts/ytt"` (Tauri's `files` map is destination package path → local
    source path).
  - The source script is executable (`chmod +x`); Tauri's resource copy
    preserves the mode.
- **`scripts/install-cli.sh`:** copies `scripts/ytt` into `/usr/local/bin`
  (via sudo when interactive) or `--user` → `~/.local/bin`, with `--dest` and
  `--source` options (e.g. install directly from
  `Yttrium.app/Contents/Resources/ytt`).

### CLI script (`scripts/ytt`)

- POSIX `sh`; supports `--help`, `--version`, one optional folder argument;
  expands lone `~` / `~/…`; errors on missing folders or extra args.
- Resolves its own path through symlinks (`readlink` loop). On macOS, if it
  lives at `…/Yttrium.app/Contents/Resources/ytt`, the bundle is derived from
  that path; otherwise it checks `YTTRIUM_APP`, `/Applications/Yttrium.app`,
  `~/Applications/Yttrium.app`, and the repo release bundle.
- On Unix-like non-Darwin systems it searches `YTTRIUM_BIN`, repo release
  binaries, `yttrium`/`Yttrium` on `PATH`, and common `/usr/bin`,
  `/usr/local/bin`, `~/.local/bin` locations, then launches detached with
  `nohup` (so the terminal returns immediately). A second invocation forwards
  to the first via the single-instance plugin and exits.
- The folder is canonicalized (`cd … && pwd -P`) before being passed, so the app
  never depends on the CLI's working directory (important with macOS `open`).

### Frontend (`app.js` / `tauri.js`)

- `setupNativeEventListeners()` registers `listen('open-folder', …)` (calls
  `openFolder(folder)` and shows a toast) and `listen('cli-install-result', …)`
  (toast with `payload.message`, error style when `ok === false`).
- `init()` calls `invoke('take_initial_folder')` after setup; if a folder is
  returned it is opened and overrides `settings.last_folder`; if that fails (or
  returns null) the remembered folder/welcome screen is used as before.
- `openFolder(folder)` compares the normalized path with the current
  `state.folderPath` (`sameFolderPath`); reopening the same folder only refreshes
  the file tree and keeps tabs open, while a different folder saves/closes tabs
  and switches folders as usual. `settings.last_folder` is updated either way.
- `src/tauri.js`'s `listen(event, handler)` wraps
  `window.__TAURI__.event.listen` (previously unused) and returns its
  `Promise<UnlistenFn>`.

## Frontend

### `src/app.js`

Holds the single mutable `state` object and all UI orchestration:

- **State:** `settings` (defaults: `last_folder: null`, `vim_mode: true`,
  `show_toolbar: true`, `theme: 'default'`, `zoom: 1`, `graph_folders: []`,
  `sidebar_width: null`), `folderPath`, `tree`, file/folder indexes
  (`filePaths`, `folders`, `fileMapLower`, `folderSet`), `tabs`,
  `activeTabId`, `sidebarView` (`files` | `graph`), collapsed folders,
  `selectedFolder`, `themes` (array of `{ id, name, css, builtin }` from
  `list_themes`), `themeCss` (currently applied CSS), `graphData`, `graphView`,
  `editor`, `pdfViewer`, `vimModeLabel`.
- **Tab records:** `{ id, path, kind: 'md' | 'pdf', title, content,
  savedContent, dirty, state (CM EditorState), stateVim, selection, scrollTop,
  pdfState, saveTimer, saving, pendingSave }`. The active tab's state lives in
  the CodeMirror view; switching away calls `editor.saveTabState(tab)` (stores
  `view.state`, selection and scroll). Switching back calls `editor.showTab(tab)`.
  For PDFs, `PdfViewer` continuously reports `{ mode, pageNum, scale, fitWidth,
  dark, scrollTop, scrollLeft }` through `onStateChange` into `tab.pdfState`; before
  switching/covering/closing a PDF tab `flushState()` is called, and
  `showPdfTab` passes `tab.pdfState` back to `PdfViewer.show()` so each PDF tab
  restores its page, view mode, zoom and scroll position independently.
- **Tab dragging:** `installTabDragging()` installs a delegated pointerdown
  listener on `#tabs`; movement past 6px starts a drag, live-reorders
  `state.tabs` based on pointer position relative to tab midpoints, adds
  `.dragging`/`body.tab-dragging`, and suppresses the click that follows the
  drag. A plain pointerdown without movement still activates the tab normally.
- **Autosave:** `onEditorDocChanged` updates `tab.content` from the editor,
  computes dirty, marks the tab dot, and schedules `saveTab` after 600 ms.
  `saveTab` writes via `write_file`, handles races with `saving/pendingSave`, and
  reschedules if the document changed mid-write. `saveAllTabs` runs on window
  blur / visibility hidden / folder switch. Closing a dirty tab awaits save unless
  `skipSave` (delete) or file is PDF.
- **Explorer:** `renderTree` builds rows recursively from `state.tree`, setting
  each row's `paddingLeft` from its depth (`6 + depth * 14` px, mirrored for
  graph-scope rows) so subfolder contents are visibly indented; click toggles
  folders or opens files; context menu items
  call create/rename/delete/copy helpers. Non-md, non-pdf files are sent to
  `open_in_default_app` and never produce tabs.
- **File operations:** `createNoteIn`, `createFolderIn`, `renamePathInteractive`
  (appends the original extension if omitted), `deletePathInteractive` (closes
  affected tabs, prunes graph folder selection/collapsed state).
  `applyRenameToState` rewrites open tab paths, collapsed folders, selected
  folder and `graph_folders`; links inside notes are intentionally **not**
  rewritten on rename.
- **Wikilinks:** `resolveWikilink(target, fromPath)` mirrors the Rust resolution
  order synchronously using the file index (lower-case map + basename/suffix
  scan) so live-preview decorations can know if a target is missing.
  `handleOpenWikilink` opens existing targets (PDFs included) or prompts to
  create missing `.md` files, placing relative targets relative to the current
  note's folder.
- **Links/images:** `handleOpenLink` handles external URLs via `open_url`, and
  local relative paths via the file index. `resolveImage` maps relative image
  paths to `convertFileSrc(folderRoot + path)` (absolute URLs/data URLs pass
  through).
- **Tabs & views:** `openFile` deduplicates by path, `activateTab` saves the
  previous tab state (including flushing PDF state before switching), toggles
  views and focuses; `syncMainVisibility` shows editor / PDF / graph / empty
  state, flushes PDF state *before* hiding the PDF view, and closes the PDF
  viewer when hidden.
  `setSidebarView('graph')` saves the editor state, refreshes scope UI and scans
  the graph; switching back shows the active tab. `renderEmptyState` produces
  the first-run welcome or “No note open” panel depending on `folderPath`.
- **Graph scope:** `refreshGraphScopeUI` renders the whole-folder checkbox and
  folder checkbox list with indentation; implied subfolders are checked+disabled
  when a parent is selected. Changes update
  `settings.graph_folders`, save settings, and rescan. `refreshGraph` uses a
  sequence counter to discard stale responses; `scheduleGraphReload` debounces
  rescans after edits/saves while the graph is open.
- **Themes:** all themes come from the backend (`list_themes` returns every
  theme file with its CSS). `loadThemes()` fills `state.themes`,
  `findTheme(id)` looks one up, and `loadActiveTheme()` picks
  `settings.theme` (falling back to `default`/first) then calls `applyTheme`
  (updates `<style id="yttrium-theme">` and refreshes the graph). On window
  focus, `reloadThemesFromDisk()` re-reads the theme files and re-applies the
  active theme if its CSS changed (or falls back to Default if the file was
  deleted); `openThemeModal` also reloads the list every time it opens.
  `openThemeModal` builds a modal with:
  - `<select id="theme-select">` with `Built-in themes` and `Custom themes`
    optgroups; selecting a theme previews its CSS immediately; the textarea is
    editable for every theme and live-previews changes; an “Unsaved preview”
    hint appears when the editor differs from the stored file.
  - **New Theme…** toggles an inline name form; **Create from current CSS**
    invokes `create_theme({ name, css })`, appends the returned theme, selects
    and previews it (the `.css` file is written immediately).
  - **Reset to Built-in Default** (built-ins only) loads
    `default_theme_css(id)` into the editor; **Delete Theme** (customs only) is
    a two-step button that calls `delete_theme`, removing the file and falling
    back to Default if it was active.
  - **Save Theme** writes the current textarea via `save_theme_file(id, css)`,
    updates the in-memory list, sets `settings.theme`, applies the CSS and
    persists settings; Cancel/Close calls `applyTheme(originalCss)` so previews
    do not leak.
- **Toolbar toggle:** the `#toolbar-toggle` button in the sidebar footer flips
  `settings.show_toolbar`, updates its ON/OFF pill, calls
  `updateToolbarVisibility()` (which also requires an active markdown tab and no
  open graph), and persists through `saveSettingsSoon`.
- **Interface zoom:** `applyZoom(value)` clamps to 0.6–2.0 (0.1 steps),
  sets `document.body.style.zoom`, requests a CodeMirror re-measure and
  resizes the graph; `zoomBy`/`resetZoom` wrap it for the keyboard shortcuts
  and show a toast. Zoom is persisted in `settings.zoom` and applied at boot.
  CSS sizes `#app` with `width/height: 100%` (not `vw/vh`) so zooming the body
  scales the interface without overflow.
- **Platform-aware labels:** `applyPlatformLabels()` rewrites toolbar/sidebar
  tooltips using `MOD_COMBO` (`⌘` on macOS, `Ctrl+` elsewhere); tab close and
  welcome hints use the same helpers from `src/platform.js`.
- **Modals & menus:** `openModal`/`modalConfirm`/`modalCancel` back
  `confirmModal`, `promptModal` (validation, error slot, base-name selection) and
  the theme modal. `showContextMenu` builds custom menus. Global `Escape`/
  `Enter` handling lives in the window keydown listener.
- **Shortcuts (window bubble listener, skips `defaultPrevented`):** uses
  `isPrimaryMod(e)` from `src/platform.js` (Meta on macOS, Ctrl on Linux/Windows).
  `Mod+S` save, `Mod+O` pick/open folder, `Mod+N` new note, `Mod+W` close tab.
  Zoom shortcuts run before the modal-open check so they work everywhere:
  `Mod` + `+`/`=` zoom in, `Mod` + `-`/`_` zoom out, `Mod` + `0` reset.
  CodeMirror handles `Mod-b/i/e/k`, search `Mod-f`, and undo/redo (its `Mod-`
  keymap is platform-aware); the window listener deliberately does not intercept
  `Mod+Z` so CodeMirror/vim history works.
- **Vim toggle:** `setVimEnabled(enabled)` sets `settings.vim_mode`, calls
  `editor.setVimEnabled` (reconfigures the CM compartment), records the active
  tab's `stateVim`/state, saves settings. `CmEditor.showTab` reconciles inactive
  tabs whose `stateVim` differs from the current setting.
- **Sidebar resizer:** pointer drag updates `--sidebar-width` and persists;
  double-click resets.

### `src/cm-editor.js`

Owns the single `EditorView` mounted in `#editor-host` and swaps
`EditorState`s per tab.

- **Extensions** (`buildExtensions()`):
  - `vimCompartment.of(vimEnabled ? vim() : [])` — must come before other keymaps.
  - `history()`, `drawSelection()`, `dropCursor()`, `highlightActiveLine()`,
    `highlightSelectionMatches()`, multiple selections, `indentOnInput()`,
    `bracketMatching()`.
  - `markdown({ base: markdownLanguage })` (GFM: tables, task lists,
    strikethrough, autolinks), custom `HighlightStyle` using CSS variables, no
    default highlight style.
  - `EditorView.lineWrapping`, `search({ top: true })` + `searchKeymap`,
    `historyKeymap`, `defaultKeymap`, `indentWithTab`.
  - High-precedence formatting keymap: `Mod-b` bold, `Mod-i` italic, `Mod-e`
    inline code, `Mod-k` asks app to prompt for a link.
  - `livePreview(callbacks)` (from `live-preview.js`), `cmTheme` and
    `livePreviewTheme` (`EditorView.theme`/`baseTheme` using CSS vars), and the
    update listener that forwards doc/cursor changes and maintains the vim mode
    listener.
- **State swapping:** `createState(doc, vimEnabled)`, `showTab(tab)` (reconciles
  vim compartment if needed, creates state if absent, early-returns if the same
  tab state is already mounted, otherwise `view.setState`, restores selection and
  scroll, refreshes preview), `saveTabState(tab)` (saves state/selection/scroll).
- **Vim integration:**
  - `getCM(view)` returns the CodeMirror-vim adapter; `ensureVimListener`
    attaches a `vim-mode-change` listener once per adapter (recreated when the
    compartment is toggled) and reports `NORMAL`/`INSERT`/`VISUAL`/
    `VISUAL LINE`/`VISUAL BLOCK` to the app status badge.
  - Ex commands are registered once at module load with `Vim.defineEx` and
    dispatch through module-level `activeCallbacks` (set in the constructor):
    `:w`, `:q`, `:wq`, `:x`, `:e`.
- **Formatting commands:** `wrapSelection(before, after)` toggles emphasis
  markers around each selection range (unwraps if already wrapped);
  `prefixCommand(kind, level)` handles heading/bullet/ordered/task/quote line
  prefixes including conversions between list types and toggling off;
  `toggleCodeBlock` wraps lines in fences or removes the enclosing
  `FencedCode` node's fence lines; `insertHorizontalRule`; `insertLinkCommand`;
  `clearHeading`.
- **DOM event handlers (capture phase on `view.dom`):**
  - `mousedown` on `.cm-table-resize-handle`: return immediately so the
    handle's own mousedown listener can drag table column/row borders without
    switching the table to raw Markdown.
  - `mousedown` on `.cm-table-link` (links inside rendered tables): with the
    link modifier, prevent default, stop propagation and call `onOpenLink(href)`;
    otherwise let CodeMirror/table handling switch the table to raw Markdown.
  - `mousedown` on `[data-wikilink-target]` (chip widget, active-line
    `cm-wikilink` mark, or wikilink label inside a rendered table): if
    `isLinkOpenModifier(e)` (Ctrl everywhere, plus ⌘ on macOS), prevent default,
    stop propagation and call `onOpenWikilink(target)`. Plain clicks fall
    through to CodeMirror/table handling so the caret moves to the line or the
    table reveals raw Markdown for editing. Handling on mousedown avoids
    CodeMirror replacing the chip before `click` fires.
  - `mousedown` on `.cm-link`: same rule — `isLinkOpenModifier(e)` opens
    `dataset.href`; plain clicks just edit. Only the label text is wrapped in
    `.cm-link`, so there is no line-wide regex/position fallback anymore; clicking
    elsewhere on a line with a link can never open it. (An earlier
    `posAtCoords` + line regex could match when clicking at line start/end.)
  - `mousedown` on `.cm-table-widget`: prevent default, resolve its document
    position with `posAtDOM`, move the caret to the table's first source line
    (and focus), which makes the state field drop the block widget and show raw
    Markdown for editing.
  - `mousedown` on `.cm-task-checkbox`: prevent default, `view.posAtDOM`,
    `toggleTaskAt` (plain click is intended for checkboxes).
  - `click`: only guards checkbox clicks so the widget does not toggle twice.
- **API used by app:** `showTab`, `saveTabState`, `setVimEnabled`, `getContent`,
  `setContent`, `focus`, `refreshPreview`, `insertText`, `insertLink`,
  `insertWikilink`, `runCommand(name)` (bold, italic, strike, inlineCode,
  codeBlock, hr, h1–h3, paragraph, bullet, ordered, task, quote),
  `getCursorInfo` (line/col/selection/word count), `countWords`,
  `scrollToAnchor(rawAnchor)` (slugifies headings — GitHub-style lowercase
  dashes, with duplicate `-1`, `-2` suffixes — moves the caret there and scrolls
  it into view; also matches literal heading text case-insensitively).

### `src/live-preview.js`

Exports `livePreview(callbacks)`, `refreshPreviewEffect`, `toggleTaskAt`,
`IMAGE_RE`, `WIKI_RE`. Returns a `ViewPlugin` plus a `StateField`
(`tableField`) because CodeMirror only allows block decorations from state
fields, not view plugins. Both rebuild on doc change, selection change,
viewport change (plugin), or a `refreshPreviewEffect` dispatch.

`buildDecorations(view, callbacks)`:

1. Computes active line numbers from all selection ranges (up to 400 lines per
   range). Active lines keep raw Markdown; inactive lines render WYSIWYG.
2. Scans visible lines once for `[[wikilinks]]` (regex) and task-list lines.
3. Line-level decorations: ATX headings get `cm-h1..cm-h6` line classes; the
   `#`+space marker is hidden on inactive lines (`Decoration.replace({})`) or
   dimmed `cm-syntax-mark` on active lines.
4. Iterates `syntaxTree(state)` over visible ranges:

   | Node | Decoration |
   | --- | --- |
   | `ATXHeading*`, `SetextHeading*`, `HeaderMark` | skipped here (ATX handled above) |
   | `StrongEmphasis` / `Emphasis` / `Strikethrough` / `InlineCode` | mark classes (`cm-strong`, `cm-em`, `cm-strike`, `cm-inline-code`) |
   | `EmphasisMark`, `StrikethroughMark`, `CodeMark`, `LinkMark` (not in fence/image) | hidden inactive / dimmed active |
   | `QuoteMark` | hidden inactive / dimmed active |
   | `URL`, `LinkTitle` (not Image/Autolink) | hidden inactive / dimmed active; autolink URL kept visible |
   | `Autolink` | `cm-link` mark over the node with `data-href` and platform-specific `title` (`Cmd+Click to follow` on macOS, `Ctrl+Click to follow` elsewhere) |
   | `Link` (not `[[…]]`) | `cm-link` mark only over the label text between `[` and `]` with `data-href`/`title`; marks/URL still hidden inactive, dimmed active; wikilink-shaped `Link` nodes skipped so regex handling wins |
   | `Image` | inactive: replace with `ImageWidget` (resolve relative via `callbacks.resolveImage`, data/http passed through); active: `cm-image-source`; children skipped |
   | `ListMark` | ordered: `cm-list-number`; bullet inactive: replace with `•` `TextWidget`; active: dimmed; on task lines: hidden plus following space |
   | `TaskMarker` | always replaced with `CheckboxWidget` (checked from text) |
   | `Blockquote` | `cm-quote-line` on each line; children still visited for `QuoteMark` |
   | `FencedCode` | `cm-code-line` on all lines; fence lines get `cm-code-fence`; inactive fence lines get `cm-code-fence-collapsed` + text replaced with empty (CSS collapses height); children skipped |
   | `CodeBlock` | `cm-code-line` lines; children skipped |
   | `Table` | handled by `tableField` (see below); children skipped |
   | `HorizontalRule` | `cm-hr-line`; inactive replaced with `HrWidget`; active dimmed |

5. Wikilink pass (outside syntax tree): for each regex match in visible lines,
   resolve existence via `callbacks.resolveWikilink`. Inactive lines become a
   `WikiLinkWidget` chip (`span.cm-wikilink-chip[data-wikilink-target]`, `.missing`
   when unresolved, alias or filename minus `.md` as label, title
   the platform-specific follow tooltip); active lines get a `cm-wikilink` mark over
   the raw `[[…]]` text **with `data-wikilink-target` and the same title**, so
   the click handler can identify the exact link element on both active and
   inactive lines.

Decorations are combined with `Decoration.set(decos, true)` (sorting handled by
CodeMirror). Widgets: `TextWidget`, `WikiLinkWidget`, `CheckboxWidget`,
`HrWidget`, `ImageWidget` (error state shows “Image not found”), `TableWidget`.
`eq` methods allow reuse. `ignoreEvent` returns `false` on text/wikilink/image/
table widgets so plain clicks move the cursor onto that line and reveal raw
Markdown; checkbox clicks and Cmd/Ctrl-clicks on links are intercepted in
capture-phase mousedown handlers in `cm-editor.js`.

`tableField` scans `Table` nodes with `ensureSyntaxTree`. If any table line is
active (cursor/selection), the lines get `cm-table-line` and stay raw Markdown.
Otherwise a `TableWidget` block `Decoration.replace` covers the full table
(including its trailing newline) and renders `<table>` HTML: GFM header/body
rows, `:---`/`:---:`/`---:` column alignment via `data-align`, and inline cell
formatting (bold, italic, strikethrough, code, markdown links as
`.cm-table-link[data-href]`, wikilinks as `.cm-wikilink[data-wikilink-target]`
labels). Clicking a rendered table moves the caret to its first line to edit
the source. The widget wraps the table in `.cm-table-frame` with absolutely
positioned `.cm-table-resize-handle` elements on every column edge/border
(`.cm-table-resize-v`, boundaries `0..columnCount`) and row edge/border
(`.cm-table-resize-row`, boundaries `0..rowCount`). Dragging reads the current
cell sizes, switches the table to `table-layout: fixed`, applies explicit
`<col>` widths / row heights (min 48px column, 26px row), updates table width
and frame width, and saves `{widths, heights}` in the in-memory `tableSizes`
map keyed by raw Markdown so sizes survive widget teardown/re-render (markdown
itself stores no dimensions). All link elements (`.cm-link`,
`.cm-wikilink*`, `.cm-table-link`) use `cursor: pointer` and the
platform-specific follow title tooltip. Handle layout and drag deltas divide
`getBoundingClientRect()` coordinates by the CSS interface-zoom scale (using
`frame.offsetWidth`/`offsetHeight`) so borders stay aligned and track the
pointer at non-100% zoom.

`toggleTaskAt(view, pos)` finds the task marker on the line and replaces the
space/`x` char between brackets with the toggled value using a normal transaction
(`userEvent: 'input.toggleTask'`).

### `src/graph.js` — `GraphView`

- Plain `CanvasRenderingContext2D`, DPR scaled, sized to container via
  `ResizeObserver`/window resize. `resize()` uses `container.clientWidth`/
  `clientHeight` (layout CSS pixels, *not* `getBoundingClientRect()`), because
  `getBoundingClientRect()` includes the CSS interface zoom and would
  double-scale the canvas.
- `pointerPos(e)` maps viewport coordinates proportionally into the canvas'
  logical space: `((clientX - rect.left) / rect.width) * width` (same for Y).
  This normalizes for interface zoom/transforms so hit-testing, hover and
  dragging stay aligned with the drawn nodes at any zoom level.
- `setData({nodes, edges})`: dedupes edges, computes degrees, reads the current
  theme, preserves existing node positions by id, places new nodes near
  positioned neighbours or on a golden-angle spiral, hops to new positions map,
  applies node colours (`updateNodeColors()`), cools `alpha = 1`, fits camera on
  first data/relayout, and only runs the RAF loop while `visible`.
- Node colouring: notes whose top-level folder is empty use
  `theme.nodeColor` (`--graph-node-color`); named top-level folders are sorted
  alphabetically and assigned `theme.nodePalette[i % len]`
  (`--graph-node-palette`, a comma-separated colour list). `updateNodeColors()`
  is called from `setData`, `setVisible`, and `refreshTheme` so theme changes
  recolor existing nodes without a rescan.
- Physics (`step()`): O(n²) repulsion (softened at long range), spring forces
  along edges (rest length 150), gravity to origin, velocity damping/cap; skips
  when `alpha < 0.004` unless dragging; dragging pins the node and re-heats.
- Camera: world → screen via `(world - cam) * zoom + size/2`; initial `fitView`
  frames node bounds with padding; pan changes `cam`, wheel/pinch zooms around
  pointer (`deltaY`, ctrlKey pinch factor 0.01); double-click background resets
  view.
- Interactions: pointer down hit-tests nodes; dragging moves a node and marks
  `moved` after 3px (click without movement opens node via `onOpenNode(id)`);
  background drag pans; hover highlights node + adjacent edges and dims others;
  tooltips/labels drawn in screen space with bg stroke for legibility; edges
  drawn with arrowheads near targets using `theme.edgeColor` and
  `theme.edgeWidth` (hovered edges use `theme.edgeHighlight` and
  `edgeWidth * 1.6`).
- `readTheme()` snapshots CSS variables: chrome/UI colours (`--bg`, `--panel`,
  `--fg`, `--muted`, `--border`, `--border-strong`, `--accent`,
  `--font-family`) plus graph-specific variables:
  - `--graph-node-color` (root-level/fallback node fill, default `--accent`)
  - `--graph-node-palette` (comma-separated folder colours, default built-in
    10-colour palette)
  - `--graph-edge-color` (default `--border-strong`)
  - `--graph-edge-highlight-color` (default `--accent`)
  - `--graph-edge-width` (CSS length/number parsed with `parseFloat`, default
    `1.25px`)
  `refreshTheme()` is called by app when the theme changes; it re-reads the
  variables, recolors nodes and redraws.
- `relayout()` clears positions and refits; `resetView()` refits camera.
- `setVisible(false)` stops the loop and clears drag/pan state.

### `src/pdf-viewer.js` — `PdfViewer`

- `loadPdfjs()` lazy-imports `pdfjs-dist` and the worker via
  `import('pdfjs-dist/build/pdf.worker.min.mjs?url')`, setting
  `GlobalWorkerOptions.workerSrc`. This creates separate Vite chunks loaded only
  when a PDF is opened.
- `show(tab, bytesPromise, initialState)` avoids reloading the same tab, reads
  `initialState` (`{ mode, pageNum, scale, fitWidth, dark, scrollTop,
  scrollLeft }`) supplied from `tab.pdfState`, builds the toolbar (prev/next + page label,
  zoom −/percentage/+, Fit width, **Single Page** / **Scrolling** toggle,
  **Dark** toggle, filename, Open externally), awaits bytes
  (`read_file_bytes` → ArrayBuffer)
  and `getDocument({data})`. Loading/render tokens prevent stale async work.
- **Modes:** `mode = 'single'` renders one `.pdf-page` for `pageNum`;
  `mode = 'scroll'` renders every page in `.pdf-pages` in a vertical stack.
  `setMode()` cancels stale work and preserves the current page; prev/next
  scroll to the page in scrolling mode or re-render in single mode. A scroll
  listener uses `requestAnimationFrame` to derive the visible page from page
  bounding rects and update the page label.
- **Selectable text:** every page creates a `.pdf-page` wrapper containing a
  DPR-scaled `<canvas class="pdf-canvas">` plus a transparent
  `<div class="textLayer">` populated with `new pdfjs.TextLayer({ textContentSource:
  page.getTextContent(), container, viewport })`. The CSS in `styles.css`
  mirrors PDF.js's minimal `.textLayer` rules (`--total-scale-factor`,
  `--min-font-size`, `--font-height`, `--scale-x`, `--rotate`, positioned
  transparent spans with `user-select: text`) so mouse drags select real PDF
  text aligned over the canvas.
- **Zoom:** toolbar ± sets manual scale; `Fit width` calculates scale from the
  wrap width (max page width in scrolling mode). Pinch gestures are handled by
  `wheel` with `ctrlKey` (trackpad/mouse pinch), Safari-style
  `gesturestart`/`gesturechange`/`gestureend`, and two-pointer touch pinch;
  scale is clamped to 0.2–5×. For smooth interaction, zoom updates immediately
  scale the existing canvases and text layers with CSS (`applyVisualScale`,
  updating backing-store-independent style sizes and `--total-scale-factor`
  while preserving the scroll centre) without running PDF.js rendering. A
  debounced timer (180ms after the last change, or `gestureend`/touch end) then
  re-renders once at the final resolution (`scheduleZoomRender`/`finalizeZoom`)
  to restore crispness and preserve scroll.
- **Dark mode:** the toolbar **Dark** button toggles `.pdf-dark-mode` on the
  host and emits state (`dark`). CSS applies
  `filter: invert(1) hue-rotate(180deg)` to `.pdf-canvas` (and a dark page
  background), flipping black/white luminance while rotating hues back so
  coloured text and graphics stay coloured instead of becoming complements.
  The filter is GPU-composited, so it works during CSS-scaled zoom too.
- **State:** `getState()` / `emitState()` / `flushState()` report mode, page,
  scale, fit width, dark mode and scroll offsets through
  `onStateChange(tabId, state)`. `flushState()` first derives the current
  scrolling page from the scroll position. `close()` destroys the document,
  cancels all render/text-layer tasks, disconnects the observer and clears the
  host. The app calls `flushState()` before hiding `#pdf-view` or switching
  away; hiding the scroll container can reset `scrollTop` to 0, so flushing
  must happen while it is still visible.
- A debounced `ResizeObserver` re-renders fit-width pages on container resize;
  errors show in `.pdf-status` and hide the pages.

### `src/tauri.js`

Thin wrappers over the global Tauri API (`withGlobalTauri`):

- `invoke(cmd, args)` → `window.__TAURI__.core.invoke` (falls back to
  `window.__TAURI_INTERNALS__.invoke`).
- `convertFileSrc(path)` → `window.__TAURI__.core.convertFileSrc`.
- `listen(event, handler)` → `window.__TAURI__.event.listen(event, handler)`;
  used for `open-folder` and `cli-install-result`, mocked by an event bus in
  `tests/mock-tauri.js` (`window.__mock.emit(event, payload)`).

### `src/platform.js`

Tiny platform-detection module (imported by `app.js`, `cm-editor.js`,
`live-preview.js`):

- `IS_MAC` — regex on `navigator.platform + navigator.userAgent`.
- `MOD_LABEL` (`⌘` / `Ctrl`) and `MOD_COMBO` (`⌘` / `Ctrl+`, for tooltips like
  `Ctrl+O`).
- `isPrimaryMod(event)` — Meta on macOS, Ctrl on Linux/Windows. Used for
  app shortcuts and zoom.
- `isLinkOpenModifier(event)` — Ctrl everywhere, plus Meta on macOS. Used for
  Cmd/Ctrl-click link opening (Ctrl+click also works on macOS).
- `LINK_FOLLOW_TIP` — OS-specific follow tooltip (`Cmd+Click to follow` on
  macOS, `Ctrl+Click to follow` elsewhere) used as the title on every clickable
  link element.
- `modClickLabel()` / `modClickTitle(action)` — legacy platform-specific
  click-hint helpers (`⌘-click` vs `Ctrl-click`).

Tests override `navigator.platform`/`userAgent` to exercise the Linux path.

### `src/styles.css` & theming

- `:root` declares fallback values for every theme variable; the injected
  `<style id="yttrium-theme">` (from the active theme file's CSS) is appended
  after the stylesheet and overrides them.
- Built-in theme sources live as one CSS file each in `themes/` (e.g.
  `themes/github-dark.css`, `themes/catppuccin-mocha.css`). Each sets the colour
  variables; typography/layout variables inherit from the `:root` fallbacks.
  `themes/default.css` also sets typography/layout and is the complete reference
  theme. At runtime **all** themes (built-in and custom) are individual `.css`
  files in `<app_config_dir>/themes/`; the backend seeds/reads/writes those files
  and the frontend never fetches theme CSS from `dist/`.
- Layout: flex `#app` → fixed-width resizable `#sidebar`, 4px `#resizer`,
  flexible `#main` with tab bar, formatting toolbar, content area and status bar.
  The sidebar footer holds compact **Vim**, **Toolbar**, and **Theme** buttons
  (wrapping onto multiple rows when the sidebar is narrow).
- `html`, `body` and `#app` use `width/height: 100%` (not `vw`/`vh`) so
  `document.body.style.zoom` scales the whole interface (including fixed
  modals/menus) without overflow; zoom is applied in `app.js` (`applyZoom`).
  Canvas-based code must not assume `getBoundingClientRect()` equals layout
  pixels while zoomed — `GraphView` uses `clientWidth/clientHeight` for sizing
  and proportional mapping in `pointerPos()` (see above); keep that pattern
  when adding canvas interactions.
- `[hidden] { display: none !important; }` is relied on heavily by JS toggles.
- CodeMirror chrome (search panel, selection, panels, cursor) is themed via
  `EditorView.theme` in `cm-editor.js`; WYSIWYG styles live in
  `livePreviewTheme` (`EditorView.baseTheme`) plus a small styles.css block
  overriding the vim block cursor (`.cm-fat-cursor`) with the accent theme.
- Theme modal chrome lives in `styles.css`: `.theme-select-row`, `#theme-select`,
  `.theme-actions-row`, `.theme-new-row`, `#theme-new-name`,
  `.theme-mode-hint`, `.theme-textarea` (always editable now), danger button
  styling, and `.theme-path`.
- Only **link label text** is wrapped in `.cm-link`/`.cm-wikilink` spans (and
  inactive wikilinks are `.cm-wikilink-chip` widgets); the click handlers in
  `cm-editor.js` depend on those elements plus their `data-href` /
  `data-wikilink-target` attributes.
- Modals/context menu/toasts use CSS vars and simple keyframes. Modal bodies
  scroll (`overflow-y: auto`) so the theme modal fits small windows.

#### Changing / adding themes

- **Default theme variables** are defined once in `themes/default.css`. Rust
  embeds the same file with `include_str!("../../themes/default.css")` as
  `DEFAULT_THEME_CSS`, and the test mock reads it too. Only the fallback `:root`
  in `src/styles.css` and documentation still list variables separately — update
  all of these when adding a new variable: `themes/default.css`,
  `src/styles.css` fallbacks (plus component rules that consume it), and docs.
  Graph styling variables (`--graph-node-color`, `--graph-node-palette`,
  `--graph-edge-color`, `--graph-edge-highlight-color`, `--graph-edge-width`)
  live in `themes/default.css` and every built-in preset theme (each preset
  gets its own palette); custom themes inherit the graph fallbacks if they omit
  them.
- **Adding a built-in preset:**
  1. Create `themes/<id>.css` with a `:root { … }` block of variables (copy
     `themes/default.css` or another theme as a starting point).
  2. Add a `BuiltinTheme { id, name, css: include_str!("../../themes/<id>.css") }`
     entry to `BUILTIN_THEMES` in `src-tauri/src/lib.rs` (order is the dropdown
     order). No frontend list needs editing — the frontend renders whatever
     `list_themes` returns.
  3. Add the id to `BUILTIN_THEME_ORDER` / `BUILTIN_THEME_NAMES` in
     `tests/e2e.mjs` so the mock exposes it, and document it in `README.md` and
     `DOCS.md`.
  4. Rebuild; existing users get the new file seeded into their `themes/`
     directory on next launch. Do not modify files in a user's `themes/` folder
     unless adding a previously missing built-in.
- **Custom themes (multiple):** created via `create_theme(name, css)` — the
  backend slugifies the display name into a unique safe file id and writes
  `themes/<id>.css` containing a `/* Name: Display Name */` header followed by
  the CSS. Users can edit any theme file (built-in or custom) in the modal; Save
  Theme writes via `save_theme_file`. Custom themes can be deleted; built-ins
  can be reset in the editor to their embedded default via
  `default_theme_css(id)`. Legacy single `theme.css` files that differ from the
  default are migrated to `themes/custom.css` by `seed_builtin_themes`.
- **Precedence / loading:** on boot `loadActiveTheme()` calls `list_themes` and
  applies the CSS of the theme named by `settings.theme` (falling back to
  `default` if the id is missing). `reloadThemesFromDisk()` repeats this on
  window focus. There is no `fetch()` of theme files from the frontend.

## Release pipeline & `install.sh`

### GitHub Actions workflow (`.github/workflows/release.yml`)

- **Trigger:** `on.push.tags: ['release*']` — the workflow runs **only** when a
  tag whose name starts with `release` is pushed (`release`, `release-0.1.0`,
  …). It never runs on branch pushes or pull requests.
- **Permissions:** `contents: write` (to create the GitHub Release); concurrency
  group keyed by tag so duplicate runs don't race.
- **`build-linux` (ubuntu-22.04):** installs WebKitGTK 4.1 / GTK build
  prerequisites (no OpenSSL needed), Node 20, Rust stable, caches Cargo, runs
  `npm ci`, builds the frontend (`npm run build` — required before `cargo test`
  because Tauri's `generate_context!` checks that `frontendDist` (`../dist`)
  exists), runs `cargo test --manifest-path src-tauri/Cargo.toml`, builds with
  `npx --yes "@tauri-apps/cli@^2" build --bundles deb,rpm,appimage`, and uploads
  the three Linux bundles from `artifacts/` as the `linux-artifacts` artifact.
- **`build-macos` (matrix, separate per-architecture builds):**
  - `macos-15-intel` → `--target aarch64-apple-darwin` → `Yttrium_<ver>_aarch64.dmg`
    uploaded as `macos-artifacts-arm64` (cross-compiled on the Intel runner;
    the free `macos-15` arm64 runner queue has been unreliable and cancels jobs
    before they start — Intel macOS cross-compiles arm64 with Apple's clang).
  - `macos-15-intel` → `--target x86_64-apple-darwin` → `Yttrium_<ver>_x64.dmg`
    uploaded as `macos-artifacts-x64`.
  Each job installs its target via `dtolnay/rust-toolchain`, runs `npm ci`,
  builds with `--bundles app,dmg` (`CI: true` avoids Finder automation issues in
  `create-dmg`, and `APPLE_SIGNING_IDENTITY: "-"` makes Tauri codesign the whole
  `.app` bundle ad-hoc — without it only the Rust binary has a linker signature
  and macOS reports downloaded builds as “damaged and can’t be opened”; for full
  Gatekeeper trust add a Developer ID certificate and notarization secrets
  later), and uploads its `.dmg` from `artifacts/`. `fail-fast: false` so
  one architecture failing does not cancel the other. Separate builds keep each
  app ~4 MB instead of ~8.5 MB for a universal binary; `install.sh` picks the
  matching `aarch64`/`x64` DMG using `uname -m`. (`macos-14` was retired by
  GitHub in Nov 2026; if the arm64 runner pool recovers, the arm64 job can be
  moved back to `macos-15` for native compilation.)
- **`release` (ubuntu-latest, after both builds):** merges artifacts into
  `artifacts/` (kept separate from the frontend `dist/` output so frontend files
  are never attached to the release), copies `scripts/install.sh` and
  `src-tauri/icons/128x128@2x.png` as `icon.png`, generates `SHA256SUMS` for
  every top-level file, and creates a GitHub Release for the tag via
  `softprops/action-gh-release@v2` with all files attached (`install.sh`,
  `SHA256SUMS`, `icon.png`, `.deb`, `.rpm`, `.AppImage`, `.dmg`).
- **Cutting a release:**
  1. Bump the version consistently in `package.json`, `src-tauri/Cargo.toml`
     (and `Cargo.lock` via `cargo check`), and `src-tauri/tauri.conf.json`.
  2. Commit the change and run `npm test` + `cargo test`.
  3. Tag and push: `git tag release-0.1.0 && git push origin release-0.1.0`
     (any tag starting with `release` triggers the workflow).
  4. Watch the Actions run; the Release page gets the artifacts, `install.sh`,
     and checksums. Artifact file names include the version from
     `tauri.conf.json`, not the tag text — `install.sh` discovers assets through
     the GitHub Releases API so the tag can be anything starting with `release`.
- **Not yet done by CI:** macOS Developer ID signing/notarization (the app is
  ad-hoc signed as a complete bundle via `APPLE_SIGNING_IDENTITY="-"`;
  `install.sh` clears the quarantine attribute on install, and manual DMG users
  can use right-click Open / Open Anyway),
  Windows builds, and UI e2e in CI (Playwright's executable is currently
  hard-coded to macOS Helium in `tests/e2e.mjs`).

### `scripts/install.sh`

Bash installer for Linux and macOS (Windows unsupported). Typical flow:

1. Parse flags: `--version TAG` (default latest), `--user` / `--system`,
   `--format auto|deb|rpm|appimage` (Linux), `--repo OWNER/REPO`, `--uninstall`.
   Env overrides: `YTTRIUM_REPO` (default `Sanyam-Asthana/Yttrium`),
   `YTTRIUM_VERSION`, `YTTRIUM_FORMAT`, `YTTRIUM_API_BASE` (default
   `https://api.github.com`; used by tests to point at a mock). Detects
   `uname -s`/`-m`, requires Linux or Darwin.
2. Fetches release metadata (`/repos/:repo/releases/latest` or `/tags/:tag`),
   parses asset names + `browser_download_url`s with `awk` (pretty-printed
   GitHub JSON), and optionally downloads the `SHA256SUMS` asset.
3. `download_asset` downloads via `curl` (or `wget`) into a temp dir and
   verifies the SHA-256 hash (`sha256sum`, `shasum -a 256`, or `openssl dgst`).
   Checksum mismatch aborts; a missing `SHA256SUMS`/entry warns and continues.
4. **Linux:**
   - Chooses format: `auto` → `--user` forces AppImage; otherwise Debian/Ubuntu
     (`ID`/`ID_LIKE`) → deb, Fedora/RHEL/CentOS/SUSE → rpm, else AppImage.
   - Matches asset filenames case-insensitively with architecture regexes
     (`amd64|x86_64` or `arm64|aarch64`); falls back to extension match.
   - `.deb`: `apt-get install -y` (or `apt`, or `dpkg -i` + `apt-get -f`);
     `.rpm`: `dnf` / `yum` / `zypper` / `rpm`; both via `run_privileged`
     (`sudo` unless root). Packages already contain `/usr/bin/ytt`.
   - AppImage: installs to `~/.local/opt/yttrium/Yttrium.AppImage`; writes a
     `~/.local/bin/ytt` wrapper (resolves `~`/relative folder to absolute and
     `exec`s the AppImage with `--open-folder`; sets
     `APPIMAGE_EXTRACT_AND_RUN=1` automatically when `/dev/fuse` is missing);
     creates `~/.local/share/applications/yttrium.desktop` and installs the
     optional `icon.png` release asset to hicolor icons; runs
     `update-desktop-database` if present; warns if `~/.local/bin` is not on
     `PATH`.
5. **macOS:** selects a `.dmg` matching architecture (`aarch64|arm64|universal`
   on Apple Silicon; `x64|x86_64|intel|universal` on Intel; falls back to any
   `.dmg`), downloads/verifies, mounts with `hdiutil -nobrowse -mountpoint`,
   copies `Yttrium.app` with `ditto` to `/Applications` (default, via `sudo` if
   needed) or `~/Applications` (`--user`), clears
   `com.apple.quarantine`, detaches the DMG (also on EXIT via trap), and copies
   the bundled `Contents/Resources/ytt` to `/usr/local/bin/ytt` or
   `~/.local/bin/ytt`.
6. `--uninstall`: removes AppImage directory/desktop/icon/user CLI (Linux) or
   macOS app + CLI. Respects `--user` (user-level paths only); default also
   removes `/Applications/Yttrium.app` (via sudo if needed) and
   `/usr/local/bin/ytt`. Never deletes user notes or
   `<config dir>/com.yttrium.app` settings/themes. For `.deb`/`.rpm`, prints the
   package-manager remove command.

## Common tasks & gotchas

- **Rename/move:** Renaming files/folders updates open tabs, collapsed state,
  selected folder and graph folder selection, but does **not** rewrite
  `[[wikilinks]]` inside notes. After rename, missing-link chips reflect the new
  file index via `editor.refreshPreview()`.
- **External file changes:** there is no filesystem watcher. Window focus
  refreshes the tree and reloads the theme list/files from disk (re-applying the
  active theme if its CSS changed); open note contents are not reloaded
  automatically (use `:e` in vim or reopen the tab). Autosave could overwrite
  concurrent external edits.
- **Links require a platform-modifier click on the link text only:** use
  `isLinkOpenModifier` (Ctrl everywhere, plus ⌘ on macOS) for `.cm-link`,
  `.cm-table-link` and `[data-wikilink-target]` elements; never reintroduce
  line-level regex or `posAtCoords` matching, which caused clicks anywhere on a
  line (especially at line start/end) to open links. Plain clicks must fall
  through to CodeMirror. `handleOpenLink` resolves external URLs, folder-relative
  file paths, and `#section` anchors (`scrollToAnchor`) for same-document and
  `note.md#section` links. `Table` block decorations must live in a
  `StateField` (ViewPlugin block decorations throw at runtime).
- **Zoom** is CSS `zoom` on `document.body` (not Tauri's webview zoom API), so it
  works identically in Chromium tests and WKWebView/WebKitGTK. Keep `#app` at
  100% width/height rather than `100vw/100vh` or zooming causes overflow. Zoom
  shortcuts check `isPrimaryMod` (Meta on macOS, Ctrl on Linux; Meta is ignored
  on Linux).
- **Git/LFS:** `node_modules/`, `dist/`, `src-tauri/target/`, `src-tauri/gen/`
  are ignored. Build artifacts including `Yttrium.app` live under
  `src-tauri/target/release/bundle/`.
- **Linux:** Tauri 2 requires `webkit2gtk-4.1`, `librsvg2`, `libxdo` and
  `libappindicator` development packages (see the Linux section of `README.md`
  for distro commands). OpenSSL dev packages are **not** needed: Yttrium has no
  TLS/HTTP crate in its dependency tree and opens URLs via the OS. `cargo tauri build` produces `.deb`, `.rpm`
  and `.AppImage` bundles under `src-tauri/target/release/bundle/`. Platform
  openers are cfg-gated (`open`, `xdg-open`, `cmd /C start`); config lives at
  `~/.config/com.yttrium.app/` with themes in `themes/*.css`. Default
  keybindings/tooltips are platform-aware via `src/platform.js`: Ctrl+letter
  shortcuts, Ctrl+`+`/`-`/`0` zoom, Ctrl+click to open links (Meta/`⌘` is ignored
  on Linux), and tooltips show `Ctrl+O` etc. Note the Linux test context
  dispatches Ctrl+W synthetically because headless Chromium intercepts the
  browser-level accelerator. The asset protocol scope may need adjusting for
  non-home drives.
- **Windows:** platform opener is `cmd /C start`; config lives under
  `%APPDATA%\com.yttrium.app\`; not currently packaged/tested in CI.
- **Signing/distribution:** builds are ad-hoc/linker-signed and arm64 on this
  machine. Public distribution requires Apple Developer ID signing +
  notarization; cross-platform builds need the usual Tauri prerequisites per
  platform.
- **CodeMirror/vim ordering:** `vimCompartment` must stay first in the
  extension array; state swaps must keep `stateVim` in sync or vim can appear
  enabled/disabled incorrectly.
- **Wikilinks are outside CommonMark:** they are regex-detected by line, so an
  inactive-line decoration from the syntax tree that covers the same text (e.g. a
  `Link` node parsed from `[[...]]`) is explicitly skipped.
- **PDF bytes:** the frontend expects `read_file_bytes` to resolve to an
  `ArrayBuffer`/`Uint8Array`; the Rust side uses `tauri::ipc::Response::new`.
  The UI test's mock returns an `ArrayBuffer` and includes a tiny generated PDF
  verifying PDF.js renders.
- **Clipboard:** menu items for Cut/Copy/Paste remain in the native Edit menu
  because WKWebView needs them for clipboard shortcuts; do not remove them when
  editing the menu.
- **CLI packaging:** `tauri.conf.json` resource/file paths are relative to
  `src-tauri/` (hence `../scripts/ytt`). `bundle.resources` map is source →
  destination in `Contents/Resources`; Linux `deb`/`rpm` `files` map is
  destination package path → source path. `scripts/ytt` must stay executable
  (resource copies rely on its mode). Adding new resources requires rebuilding
  the app bundle (`cargo tauri build --bundles app` on macOS) and verifying
  `Contents/Resources/ytt` exists.
- **Single instance:** `tauri-plugin-single-instance` must be registered before
  other plugins; the callback runs in the existing process with the second
  process's `argv`/`cwd`. `take_initial_folder` is consumed once at boot; later
  requests arrive through the `open-folder` event. On macOS the CLI uses
  `open -n -a <bundle> --args --open-folder <abs>` (the `-n` is required so
  arguments reach a new process even when Yttrium is already running).
- **UI debug handle:** `window.__yttriumDebug` is intentionally available for
  diagnostics and e2e tests; it is not used by app logic.
