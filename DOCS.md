# Yttrium — Developer Documentation

This document describes how Yttrium is built, how its modules fit together, and
what to know when changing the code. For the user-facing overview, see
[README.md](README.md).

## Stack overview

- **Shell/backend:** Tauri 2 + Rust (`src-tauri/`)
  - Native window/menu, filesystem commands with vault path validation, folder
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
vite.config.js             static build config + plugin that copies themes/ to dist/themes
package.json               scripts + frontend dependencies
themes/                    built-in themes as individual CSS files
  default.css              Default (Yttrium) theme — also compiled into Rust via include_str!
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
tests/
  mock-tauri.js            in-browser mock of the Rust IPC layer (reads themes/default.css)
  e2e.mjs                  Playwright end-to-end test (107 checks)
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

`vite.config.js` includes a small `yttrium-themes` plugin: during builds it
copies every `themes/*.css` file verbatim to `dist/themes/` (and it serves
`/themes/*.css` from the source folder under `vite`/`vite preview`). The
frontend loads a preset with `fetch('./themes/<id>.css')`, so each theme remains
a separate CSS file in the bundle rather than being bundled into one stylesheet.

Release profile in `src-tauri/Cargo.toml`: `opt-level = "s"`, `lto = true`,
`codegen-units = 1`, `panic = "abort"`, `strip = true`. The current macOS build
is arm64 only (3.8 MB `.app`); for other architectures use
`rustup target add x86_64-apple-darwin` and
`cargo tauri build --target universal-apple-darwin`.

### Tests

`npm test` runs `vite build` then `node tests/e2e.mjs`.

- The static server in `tests/e2e.mjs` serves `dist/` on a random localhost port.
- `tests/mock-tauri.js` injects `window.__TAURI__` via `page.addInitScript` before
  app code runs. It implements an in-memory vault for every command; `files` is a
  map of relative path → text, `dirs` is a list of folder paths, `pdfBase64`
  supplies bytes for `.pdf` files, and `calls` records every invocation so tests
  can assert backend interactions. `mock.settings` / `mock.theme` reflect saved
  settings/theme. Its `DEFAULT_THEME` export is read directly from
  `themes/default.css`.
- Preset themes are fetched from the static server at
  `http://127.0.0.1:<port>/themes/<id>.css`, so the build must have copied them
  into `dist/themes/`. The theme tests cover preset selection/preview/cancel,
  persistence of `settings.theme`, copying a preset to Custom CSS, live custom
  editing, saving/resetting custom CSS, and switching back to Default.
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
- Rust unit tests in `src-tauri/src/lib.rs` cover wikilink extraction, path
  normalization, folder filtering and link resolution.

## Backend (`src-tauri/src/lib.rs`)

### Vault safety

- `validate_root` ensures the vault path exists, is a directory, and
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
| `get_theme` / `save_theme` / `reset_theme` | `css` | Custom theme file at app config dir `theme.css`, seeded from `DEFAULT_THEME_CSS`. The UI uses `get_theme`/`save_theme` for Custom CSS; `reset_theme` resets the file to `DEFAULT_THEME_CSS` (the Theme modal's “Reset Custom CSS” loads the same default CSS into the editor slot and saves via `save_theme` when confirmed). |
| `theme_file_path` | — | Absolute path of the custom `theme.css` shown in the Theme modal |
| `scan_graph` | `root`, `folders` | Returns `{ nodes, edges }` for markdown files |

`DEFAULT_THEME_CSS` is `include_str!("../../themes/default.css")`, so the Rust
seed/reset CSS and the frontend `themes/default.css` are a single source of
truth. Built-in preset themes (`github-dark`, `monokai`, …) are not handled by
the backend: they are separate CSS files served by the frontend from
`themes/`/`dist/themes/` and selected by id.

Settings shape (`Settings`, snake_case JSON; `#[serde(default)]` fills missing
fields from `Default` so older `settings.json` files keep working):

```json
{
  "last_vault": "/path/to/vault",
  "vim_mode": true,
  "show_toolbar": true,
  "theme": "default",
  "graph_folders": [],
  "sidebar_width": null
}
```

- `graph_folders: []` means the whole vault.
- `sidebar_width` is `null` unless the user dragged the resizer.
- `show_toolbar` controls visibility of the markdown formatting toolbar (toggled
  from the sidebar footer button).
- `theme` is a built-in preset id from `PRESET_THEMES` in `src/app.js`
  (`default`, `github-light`, `github-dark`, `catppuccin-mocha`,
  `catppuccin-latte`, `monokai`, `dracula`, `nord`, `gruvbox-dark`,
  `gruvbox-light`, `solarized-light`, `solarized-dark`, `one-dark`,
  `tokyo-night`) or `"custom"` to use the custom `theme.css`.

Config directory is Tauri's `app_config_dir()` for identifier
`com.yttrium.app`. Settings saved to disk by the frontend always include all of
the fields above (`saveSettingsSoon`).

### Graph scanning

- `WalkDir` over the vault skipping hidden names and symlinks; keeps `.md` and
  `.markdown` (case-insensitive).
- Folder filter: a file is included if any selected folder is empty (root ⇒ all)
  or the relative path starts with `folder/`. Selecting a folder implicitly
  includes its subfolders.
- `collect_links` scans for `[[...]]` (no newlines or nested `[`), strips
  `|alias` and `#heading`, trims whitespace.
- Node ids are vault-relative paths; display names strip `.md`/`.markdown`;
  `folder` is the dirname.
- `resolve_link` order:
  1. vault-root-relative (exact path; if last segment has no `.` extension, also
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
  images can be loaded with `convertFileSrc` from any vault location. The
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

## Frontend

### `src/app.js`

Holds the single mutable `state` object and all UI orchestration:

- **State:** `settings` (defaults: `last_vault: null`, `vim_mode: true`,
  `show_toolbar: true`, `theme: 'default'`, `graph_folders: []`,
  `sidebar_width: null`), `vaultPath`, `tree`, file/folder indexes
  (`filePaths`, `folders`, `fileMapLower`, `folderSet`), `tabs`,
  `activeTabId`, `sidebarView` (`files` | `graph`), collapsed folders,
  `selectedFolder`, `themeCss` (currently applied CSS), `customThemeCss`
  (cached contents of the custom `theme.css`), `graphData`, `graphView`,
  `editor`, `pdfViewer`, `vimModeLabel`.
- **Tab records:** `{ id, path, kind: 'md' | 'pdf', title, content,
  savedContent, dirty, state (CM EditorState), stateVim, selection, scrollTop,
  saveTimer, saving, pendingSave }`. The active tab's state lives in the
  CodeMirror view; switching away calls `editor.saveTabState(tab)` (stores
  `view.state`, selection and scroll). Switching back calls `editor.showTab(tab)`.
- **Autosave:** `onEditorDocChanged` updates `tab.content` from the editor,
  computes dirty, marks the tab dot, and schedules `saveTab` after 600 ms.
  `saveTab` writes via `write_file`, handles races with `saving/pendingSave`, and
  reschedules if the document changed mid-write. `saveAllTabs` runs on window
  blur / visibility hidden / vault switch. Closing a dirty tab awaits save unless
  `skipSave` (delete) or file is PDF.
- **Explorer:** `renderTree` builds rows recursively from `state.tree` (depth CSS
  var for indentation); click toggles folders or opens files; context menu items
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
  paths to `convertFileSrc(vaultRoot + path)` (absolute URLs/data URLs pass
  through).
- **Tabs & views:** `openFile` deduplicates by path, `activateTab` saves the
  previous tab state, toggles views and focuses; `syncMainVisibility` shows
  editor / PDF / graph / empty state and closes the PDF viewer when hidden.
  `setSidebarView('graph')` saves the editor state, refreshes scope UI and scans
  the graph; switching back shows the active tab. `renderEmptyState` produces
  the first-run welcome or “No note open” panel depending on `vaultPath`.
- **Graph scope:** `refreshGraphScopeUI` renders the whole-folder checkbox and
  folder checkbox list with indentation; implied subfolders are checked+disabled
  when a parent is selected. Changes update
  `settings.graph_folders`, save settings, and rescan. `refreshGraph` uses a
  sequence counter to discard stale responses; `scheduleGraphReload` debounces
  rescans after edits/saves while the graph is open.
- **Themes:** `PRESET_THEMES` lists the built-in theme ids/labels and
  `CUSTOM_THEME_ID = 'custom'`; `presetThemeCache` memoizes fetched CSS.
  `loadPresetTheme(name)` fetches `./themes/<name>.css` (falling back to
  `default`), and `loadActiveTheme()` resolves `settings.theme` at boot —
  preset id via fetch, or `custom` via `invoke('get_theme')` — then calls
  `applyTheme` (which updates `<style id="yttrium-theme">` and refreshes the
  graph theme). `openThemeModal` builds a modal with a `<select id="theme-select">`
  (built-ins + “Custom CSS (editable)”), read-only CSS preview for presets
  (previewing immediately on select), editable textarea + live preview for
  Custom CSS, **Copy to Custom CSS** (copies the currently shown CSS into the
  custom slot and switches to custom), and **Reset Custom CSS** (loads
  `themes/default.css` into the custom slot). Confirm saves `settings.theme`
  (preset) or `save_theme` + `settings.theme = 'custom'` (custom); Cancel calls
  `applyTheme(originalCss)` so previews never leak. On window focus, the app
  reloads `theme.css` from disk only when the active theme is `custom`, and
  refreshes the folder tree.
- **Toolbar toggle:** the `#toolbar-toggle` button in the sidebar footer flips
  `settings.show_toolbar`, updates its ON/OFF pill, calls
  `updateToolbarVisibility()` (which also requires an active markdown tab and no
  open graph), and persists through `saveSettingsSoon`.
- **Modals & menus:** `openModal`/`modalConfirm`/`modalCancel` back
  `confirmModal`, `promptModal` (validation, error slot, base-name selection) and
  the theme modal. `showContextMenu` builds custom menus. Global `Escape`/
  `Enter` handling lives in the window keydown listener.
- **Shortcuts (window bubble listener, skips `defaultPrevented`):** `⌘S` save,
  `⌘O` pick/open vault, `⌘N` new note, `⌘W` close tab. CodeMirror handles
  `Mod-b/i/e/k`, search `Mod-f`, and undo/redo; the window listener deliberately
  does not intercept `⌘Z` so CodeMirror/vim history works.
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
  - `mousedown` on `[data-wikilink-target]` (rendered chips): prevent default,
    stop propagation, open target. This must happen on mousedown because
    CodeMirror would otherwise move the cursor to that line and replace the chip
    before `click` fires.
  - `mousedown` on `.cm-task-checkbox`: prevent default, `view.posAtDOM`,
    `toggleTaskAt`.
  - `click`: chip fallback; `Cmd/Ctrl`-click on `<a>` (rare) opens externally;
    otherwise `view.posAtCoords` + line regex checks for raw `[[...]]` wikilinks
    (click opens) and `Cmd/Ctrl`-click on markdown links `[text](url)`.
- **API used by app:** `showTab`, `saveTabState`, `setVimEnabled`, `getContent`,
  `setContent`, `focus`, `refreshPreview`, `insertText`, `insertLink`,
  `insertWikilink`, `runCommand(name)` (bold, italic, strike, inlineCode,
  codeBlock, hr, h1–h3, paragraph, bullet, ordered, task, quote),
  `getCursorInfo` (line/col/selection/word count), `countWords`.

### `src/live-preview.js`

Exports `livePreview(callbacks)`, `refreshPreviewEffect`, `toggleTaskAt`,
`IMAGE_RE`, `WIKI_RE`. Rebuilds all decorations from scratch on doc change,
selection change, viewport change, or a `refreshPreviewEffect` dispatch.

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
   | `Autolink`, `Link` (not `[[…]]`) | `cm-link` mark over node; wikilink-shaped `Link` nodes skipped so regex handling wins |
   | `Image` | inactive: replace with `ImageWidget` (resolve relative via `callbacks.resolveImage`, data/http passed through); active: `cm-image-source`; children skipped |
   | `ListMark` | ordered: `cm-list-number`; bullet inactive: replace with `•` `TextWidget`; active: dimmed; on task lines: hidden plus following space |
   | `TaskMarker` | always replaced with `CheckboxWidget` (checked from text) |
   | `Blockquote` | `cm-quote-line` on each line; children still visited for `QuoteMark` |
   | `FencedCode` | `cm-code-line` on all lines; fence lines get `cm-code-fence`; inactive fence lines get `cm-code-fence-collapsed` + text replaced with empty (CSS collapses height); children skipped |
   | `CodeBlock` | `cm-code-line` lines; children skipped |
   | `Table` | `cm-table-line` (raw monospace styling, no cell WYSIWYG); children skipped |
   | `HorizontalRule` | `cm-hr-line`; inactive replaced with `HrWidget`; active dimmed |

5. Wikilink pass (outside syntax tree): for each regex match in visible lines,
   resolve existence via `callbacks.resolveWikilink`. Inactive lines become a
   `WikiLinkWidget` chip (`span.cm-wikilink-chip[data-wikilink-target]`, `.missing`
   when unresolved, alias or filename minus `.md` as label); active lines get a
   `cm-wikilink` mark over the raw `[[…]]` text.

Decorations are combined with `Decoration.set(decos, true)` (sorting handled by
CodeMirror). Widgets: `TextWidget`, `WikiLinkWidget`, `CheckboxWidget`,
`HrWidget`, `ImageWidget` (error state shows “Image not found”). `eq` methods
allow reuse. `ignoreEvent` returns `false` on text/wikilink/image widgets so
clicks can move the cursor onto that line and reveal raw Markdown; checkbox and
chip interactions are intercepted in capture-phase mousedown handlers in
`cm-editor.js`.

`toggleTaskAt(view, pos)` finds the task marker on the line and replaces the
space/`x` char between brackets with the toggled value using a normal transaction
(`userEvent: 'input.toggleTask'`).

### `src/graph.js` — `GraphView`

- Plain `CanvasRenderingContext2D`, DPR scaled, sized to container via
  `ResizeObserver`/window resize.
- `setData({nodes, edges})`: dedupes edges, computes degrees and folder colours
  (palette by top-level folder), preserves existing node positions by id, places
  new nodes near positioned neighbours or on a golden-angle spiral, hops to new
  positions map, cools `alpha = 1`, fits camera on first data/relayout, and only
  runs the RAF loop while `visible`.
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
  drawn with arrowheads near targets.
- `readTheme()` snapshots CSS variables (`--bg`, `--panel`, `--fg`, `--muted`,
  `--border`, `--border-strong`, `--accent`, `--font` from `--font-family`);
  `refreshTheme()` called by app when theme changes.
- `relayout()` clears positions and refits; `resetView()` refits camera.
- `setVisible(false)` stops the loop and clears drag/pan state.

### `src/pdf-viewer.js` — `PdfViewer`

- `loadPdfjs()` lazy-imports `pdfjs-dist` and the worker via
  `import('pdfjs-dist/build/pdf.worker.min.mjs?url')`, setting
  `GlobalWorkerOptions.workerSrc`. This creates separate Vite chunks loaded only
  when a PDF is opened.
- `show(tab, bytesPromise)` avoids reloading the same tab, builds the toolbar
  (prev/next + page label, zoom −/+, Fit width, filename, Open externally), then
  awaits bytes (`read_file_bytes` → ArrayBuffer) and `getDocument({data})`.
  Loading/render tokens prevent stale async work; `close()` destroys the doc,
  cancels tasks, disconnects the resize observer and clears the host.
- `renderPage()` cancels the previous render task, computes fit-width scale from
  the wrap width (or uses manual zoom), sizes the canvas at devicePixelRatio,
  fills white, calls `page.render({canvasContext, canvas, viewport, transform})`.
- A debounced `ResizeObserver` re-renders fit-width pages on container resize.
- Errors show in `.pdf-status`; canvas hidden.

### `src/tauri.js`

Thin wrappers over the global Tauri API (`withGlobalTauri`):

- `invoke(cmd, args)` → `window.__TAURI__.core.invoke` (falls back to
  `window.__TAURI_INTERNALS__.invoke`).
- `convertFileSrc(path)` → `window.__TAURI__.core.convertFileSrc`.
- `listen` helper (currently unused, kept for future events).

### `src/styles.css` & theming

- `:root` declares fallback values for every theme variable; the injected
  `<style id="yttrium-theme">` (from the selected preset file or the custom
  `theme.css`) is appended after the stylesheet and overrides them.
- Built-in themes live as one CSS file each in `themes/` (e.g.
  `themes/github-dark.css`, `themes/catppuccin-mocha.css`). Each sets the colour
  variables; typography/layout variables inherit from the `:root` fallbacks.
  `themes/default.css` also sets typography/layout and is the complete reference
  theme.
- Layout: flex `#app` → fixed-width resizable `#sidebar`, 4px `#resizer`,
  flexible `#main` with tab bar, formatting toolbar, content area and status bar.
  The sidebar footer holds compact **Vim**, **Toolbar**, and **Theme** buttons
  (wrapping onto multiple rows when the sidebar is narrow).
- `[hidden] { display: none !important; }` is relied on heavily by JS toggles.
- CodeMirror chrome (search panel, selection, panels, cursor) is themed via
  `EditorView.theme` in `cm-editor.js`; WYSIWYG styles live in
  `livePreviewTheme` (`EditorView.baseTheme`) plus a small styles.css block
  overriding the vim block cursor (`.cm-fat-cursor`) with the accent theme.
- Theme modal chrome lives in `styles.css`: `.theme-select-row`, `#theme-select`,
  `.theme-actions-row`, `.theme-mode-hint`, `.theme-textarea.readonly`.
- Modals/context menu/toasts use CSS vars and simple keyframes. Modal bodies
  scroll (`overflow-y: auto`) so the theme modal fits small windows.

#### Changing / adding themes

- **Default theme variables** are defined once in `themes/default.css`. Rust
  embeds the same file with `include_str!("../../themes/default.css")` as
  `DEFAULT_THEME_CSS`, and the test mock reads it too. Only the fallback `:root`
  in `src/styles.css` and documentation still list variables separately — update
  all of these when adding a new variable: `themes/default.css`,
  `src/styles.css` fallbacks (plus component rules that consume it), and docs.
- **Adding a built-in preset:**
  1. Create `themes/<id>.css` with a `:root { … }` block of variables (copy
     `themes/default.css` or another theme as a starting point).
  2. Add `{ id: '<id>', label: 'Display Name' }` to `PRESET_THEMES` in
     `src/app.js` (order is the dropdown order).
  3. Document it in `README.md`'s theme table and `DOCS.md`.
  4. `npm run build` copies the new CSS file into `dist/themes/`; no Rust change
     is needed because preset themes are frontend assets fetched by id.
- **Custom theme:** the user's custom CSS lives in app config dir `theme.css`
  (never bundled). `Custom CSS` in the modal edits it via `get_theme`/
  `save_theme`; `Copy to Custom CSS` seeds it from any preset; `Reset Custom CSS`
  loads `themes/default.css` into the editor slot. Selecting a built-in theme
  does not overwrite the custom file.
- **Precedence:** on boot `loadActiveTheme()` picks exactly one source — the
  preset CSS file named by `settings.theme`, or the custom `theme.css` when
  `theme === 'custom'` — and replaces the contents of `<style id="yttrium-theme">`.
- **Preset CSS fetch:** `fetch('./themes/<id>.css', { cache: 'no-store' })`; in
  production this resolves under Tauri's asset origin, and in tests the static
  server serves `dist/themes/`.

## Common tasks & gotchas

- **Rename/move:** Renaming files/folders updates open tabs, collapsed state,
  selected folder and graph folder selection, but does **not** rewrite
  `[[wikilinks]]` inside notes. After rename, missing-link chips reflect the new
  file index via `editor.refreshPreview()`.
- **External file changes:** there is no filesystem watcher. Window focus
  refreshes the tree and, when the active theme is Custom CSS, reloads
  `theme.css`; open note contents are not reloaded automatically (use `:e` in
  vim or reopen the tab). Autosave could overwrite concurrent external edits.
- **Git/LFS:** `node_modules/`, `dist/`, `src-tauri/target/`, `src-tauri/gen/`
  are ignored. Build artifacts including `Yttrium.app` live under
  `src-tauri/target/release/bundle/`.
- **Linux:** Tauri 2 requires `webkit2gtk-4.1`, `librsvg2`, `libxdo`,
  `libappindicator` and OpenSSL development packages (see the Linux section of
  `README.md` for distro commands). `cargo tauri build` produces `.deb`, `.rpm`
  and `.AppImage` bundles under `src-tauri/target/release/bundle/`. Platform
  openers are cfg-gated (`open`, `xdg-open`, `cmd /C start`); config lives at
  `~/.config/com.yttrium.app/`; tooltips still display macOS `⌘` glyphs, but
  shortcuts use `Ctrl` on Linux/Windows. The asset protocol scope may need
  adjusting for non-home drives.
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
- **UI debug handle:** `window.__yttriumDebug` is intentionally available for
  diagnostics and e2e tests; it is not used by app logic.
