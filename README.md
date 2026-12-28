# Yttrium

**Yttrium** is a tiny, fast markdown knowledge system for your desktop. Open any folder of markdown files and write with a live-preview WYSIWYG editor, link notes with `[[wikilinks]]`, explore a knowledge graph, and optionally turn on vim keybindings — all in an app that is only a few megabytes (~4MB).

I created Yttrium because I could find no existing program solving these problems:

- Editors like **Obsidian** take a lot of space on the disk. This is the biggest concern Yttrium aims to solve.
- The editors which are small in size (though very few), don't support native vim keybindings.
- Options like `zk` which integrate into vim/neovim don't have an option of WYSIWYG editing.

## Installation

> Yttrium uses your system WebView and a small Rust binary — no bundled Chromium,
> no Electron, no background services.

### Install script (Linux & macOS)

The release page includes `install.sh`, which downloads the right package for
your system, verifies its SHA-256 checksum (from `SHA256SUMS`), and installs
Yttrium plus the `ytt` CLI:

```sh
curl -fsSL https://github.com/Sanyam-Asthana/Yttrium/releases/latest/download/install.sh -o install.sh
less install.sh          # optional: inspect before running
sh install.sh            # system install (sudo used if needed)
sh install.sh --user     # no admin rights (user-level install)
sh install.sh --version release-0.1.0
sh install.sh --uninstall
```

What it does:

- **Linux:** detects your distro and CPU architecture. On Debian/Ubuntu it
  installs the `.deb` via `apt`; on Fedora/RHEL/SUSE the `.rpm` via
  `dnf`/`zypper`; on any other distro (or with `--user`) it installs the
  AppImage into `~/.local/opt/yttrium/`, adds a `~/.local/bin/ytt` wrapper and a
  desktop entry/icon. `--format deb|rpm|appimage` overrides the choice.
- **macOS:** downloads the `.dmg` for your Mac's architecture (Apple Silicon or
  Intel), mounts it, installs
  `Yttrium.app` to `/Applications` (or `~/Applications` with `--user`), clears
  the download quarantine flag, and installs the bundled `ytt` CLI to
  `/usr/local/bin/ytt` (or `~/.local/bin/ytt` with `--user`).
- **Uninstall:** `install.sh --uninstall` removes the AppImage/macOS app and
  `ytt` CLI; `.deb`/`.rpm` installs are removed with your package manager. Your
  notes and Yttrium settings/themes are never deleted.
- Works on **Linux and macOS** (not Windows; use the manual DMG/app on Mac or
  build from source on Windows). Requires `curl` or `wget`; `shasum`/`sha256sum`
  is used for checksum verification.

### macOS (Apple Silicon)

Build from the repository folder (requires Rust, Node.js and the Tauri CLI — see
[DOCS.md](DOCS.md#development-workflow)):

```sh
npm install
cargo tauri build --bundles app
cp -R src-tauri/target/release/bundle/macos/Yttrium.app /Applications/
```

The built app is at `src-tauri/target/release/bundle/macos/Yttrium.app`; you can
also drag it into `Applications` in Finder.

Yttrium is built locally and ad-hoc signed, so macOS will not quarantine a
local build. If you download a `.dmg` from GitHub Releases manually and see an
“unidentified developer” / unverified-app warning (the release is ad-hoc signed,
not Apple-notarized), right-click the app → **Open** or allow it in **System
Settings → Privacy & Security → Open Anyway**, or clear the download quarantine:

```sh
xattr -dr com.apple.quarantine /Applications/Yttrium.app
```

The `install.sh` script and the in-app `ytt` installer clear the quarantine
flag automatically.

The app bundle includes the `ytt` CLI at
`Yttrium.app/Contents/Resources/ytt`. To put `ytt` on your `PATH`, use the menu
**Yttrium → Install ytt Command-Line Tool…** (installs to `/usr/local/bin/ytt`,
asking for administrator privileges on macOS), or from a checkout run:

```sh
./scripts/install-cli.sh          # system-wide (/usr/local/bin), sudo if needed
./scripts/install-cli.sh --user   # or just for your user (~/.local/bin)
```

### Linux

Linux packages are built from the same codebase with Tauri 2. Install the Tauri
system prerequisites first, then build and install a bundle.

**Ubuntu / Debian**

```sh
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libayatana-appindicator3-dev librsvg2-dev
```

**Fedora**

```sh
sudo dnf install webkit2gtk4.1-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel
sudo dnf group install "c-development"
```

**Arch Linux**

```sh
sudo pacman -Syu base-devel webkit2gtk-4.1 curl wget file \
  libayatana-appindicator librsvg xdotool
```

You also need Rust (via [rustup](https://rustup.rs)), Node.js + npm, and the
Tauri CLI:

```sh
cargo install tauri-cli --version "^2"
```

Build and package from the repository folder:

```sh
npm install
cargo tauri build                 # builds deb, rpm and appimage bundles where supported
# or pick one: cargo tauri build --bundles deb | rpm | appimage
```

Bundles are written to `src-tauri/target/release/bundle/`. Install one with:

```sh
# Debian / Ubuntu (.deb)
sudo apt install ./src-tauri/target/release/bundle/deb/*.deb

# Fedora (.rpm)
sudo dnf install ./src-tauri/target/release/bundle/rpm/*.rpm

# AppImage (any distribution)
chmod +x src-tauri/target/release/bundle/appimage/*.AppImage
./src-tauri/target/release/bundle/appimage/*.AppImage
```

Linux notes:

- Default keybindings follow Linux conventions: **Ctrl** is used everywhere
  instead of `⌘` (`Ctrl+O`, `Ctrl+N`, `Ctrl+S`, `Ctrl+W`, `Ctrl+B`, `Ctrl+I`,
  `Ctrl+E`, `Ctrl+K`, `Ctrl++`/`Ctrl+-`/`Ctrl+0` for zoom), and tooltips/hints
  show `Ctrl` instead of `⌘`. Links open with **Ctrl+click** (Meta/`⌘` does
  not apply on Linux). On macOS both `⌘`-click and `Ctrl`-click open links.
- The `.deb` and `.rpm` packages install the `ytt` CLI to `/usr/bin/ytt`. For
  AppImage or source builds, run `./scripts/install-cli.sh` (or
  `./scripts/install-cli.sh --user`) once to put `ytt` on your `PATH`, or set
  `YTTRIUM_BIN` to the Yttrium binary path.
- Yttrium uses `xdg-open` to open external links and non-markdown files with
  your default application.
- On Wayland and X11 the UI runs in WebKitGTK; every theme is a separate `.css`
  file under `~/.config/com.yttrium.app/themes/` (see [Themes](#themes)).
- If your distribution ships an older WebKitGTK, install `webkit2gtk-4.1` (not
  the 4.0 series); Tauri 2 requires the 4.1 API.

## Getting started

1. Launch Yttrium and click **Open a folder** (or press `⌘O`). Pick any folder containing markdown files; subfolders are supported.
2. Open a note from the **Files** panel, or create one with **+ Note** / `⌘N`. Notes autosave as you type.
3. To link to another note or file, type `[[filename.md]]` (for example `[[subfolder/filename.pdf]]`). **⌘-click** (Cmd-click on macOS, Ctrl-click on Linux/Windows) the link text to open it in a new tab; a plain click just lets you edit.
4. Open the **Graph** tab in the sidebar to see a draggable knowledge graph of your notes and links.
5. Use the **Toolbar** button in the sidebar footer to show or hide the markdown formatting toolbar.
6. Click **Theme** to pick a built-in theme (GitHub Light/Dark, Catppuccin, Monokai, Dracula, Nord, Gruvbox, Solarized, One Dark, Tokyo Night…), or create as many custom themes as you like — each one is its own `.css` file.
7. Zoom the interface with `⌘+` / `⌘-` (Ctrl + / Ctrl - on Linux) and reset with `⌘0` / `Ctrl+0`.
8. Toggle **Vim** in the sidebar footer if you want modal vim keybindings.

The last folder you opened is remembered and reopened the next time you launch the app.

## Opening folders from the terminal (`ytt`)

`ytt` opens any folder in Yttrium straight from your shell:

```sh
ytt                 # open the current directory
ytt ~/notes         # open a specific folder
ytt ~/notes/wiki    # relative and absolute paths both work
```

- If Yttrium is not running, it launches the app with that folder open.
- If Yttrium is already running, `ytt` forwards the folder to the existing
  window (no second copy of the app is started), opens it there and brings the
  window to the front. Running `ytt` on the already-open folder just refreshes
  the file tree and keeps your tabs.
- The folder becomes the remembered last folder, so the next normal launch
  reopens it.
- Works the same on macOS and Linux:
  - **macOS:** `ytt` lives inside the app bundle at
    `Yttrium.app/Contents/Resources/ytt`; use **Yttrium → Install ytt
    Command-Line Tool…** or `scripts/install-cli.sh` to add it to `PATH` (or set
    `YTTRIUM_APP` to the bundle path).
  - **Linux:** bundled into the `.deb`/`.rpm` at `/usr/bin/ytt`, or install with
    `scripts/install-cli.sh` for AppImage/source builds (or set `YTTRIUM_BIN` to
    the binary path).
- Run `ytt --help` for usage. Environment overrides: `YTTRIUM_APP` (macOS bundle
  path), `YTTRIUM_BIN` (Linux binary path), `YTTRIUM_CLI_DIR` (destination used
  by the in-app installer).

## Features

### Writing

- **Live-preview editor**: the line with your cursor shows raw Markdown; all other lines render inline — headings, **bold**, *italic*, ~~strikethrough~~, `inline code`, code blocks, quotes, lists, clickable task checkboxes, tables, horizontal rules and images.
- **Formatting toolbar** for headings, bold, italic, strikethrough, inline code, bullet/numbered/task lists, quotes, code blocks, horizontal rules, links and wikilinks. Show or hide it anytime with the **Toolbar** button in the lower sidebar panel.
- **Tabs** with their own undo history, cursor and scroll positions; drag tabs to reorder them. Dirty tabs show a dot while changes are waiting to save.
- **Autosave** shortly after you stop typing, plus `⌘S` to save immediately.
- **Explorer**: folders and files in a tree, with subfolder contents indented; right-click for rename, delete, copy path, copy wiki link, or create notes inside a subfolder.

### Wikilinks and files

- `[[filename.md]]` — link by name or path from the folder root.
- `[[subfolder/filename.md]]` — links use normal relative paths.
- `[[subfolder/filename.pdf]]` — links to PDFs open the PDF in an embedded viewer tab with page navigation, **Single Page** / **Scrolling** modes, selectable text, smooth toolbar and pinch-to-zoom, fit-width, a **Dark** toggle (flips black/white while keeping colour hues), an “Open externally” button, and per-tab view state (page, mode, zoom, scroll position and dark mode are restored when you switch tabs or notes).
- `[[filename.md|Custom label]]` — show custom text for a link.
- Links try the folder root first, then the current note's folder, then a unique filename anywhere in the folder. `[[filename.md]]` therefore works from subfolders too.
- **Opening links:** `⌘`-click (Cmd on macOS; `Ctrl`-click also works on macOS) or `Ctrl`-click (Linux/Windows) **only on the link text** opens the target in a new tab, external URL, or jumps to a heading for section links such as `[Jump](#my-heading)` and `[Other](note.md#section)`. Hovering any link shows a pointer cursor and an OS-specific tooltip (“Cmd+Click to follow” on macOS, “Ctrl+Click to follow” on Linux/Windows). A plain click — even on a link — just moves the cursor so you can edit; clicking elsewhere on a line that contains a link never opens it.
- **Tables:** GFM pipe tables render as real HTML tables (alignment, bold, italic, code, links and wikilink labels). Drag any table edge or column/row border to resize columns and rows (sizes are kept while the app is running). Clicking a rendered table shows its raw Markdown for editing; move the cursor to another line to render it again.
- Cmd/Ctrl-clicking a missing `.md` link asks whether to create the note.
- Other non-markdown files (images, etc.) open with your default system app (`open` on macOS, `xdg-open` on Linux).
- Images embedded in notes with `![alt](path)` render inline.

### Knowledge graph

- The **Graph** tab shows markdown files as nodes and wikilink references as arrows. Nodes are coloured by top-level folder.
- Drag nodes to rearrange them; drag the empty background to pan; scroll or pinch to zoom; click a node to open its note; **Re-layout** restarts the force layout and **Fit** centres the graph.
- **Graph scope** (in the sidebar while the graph is open):
  - **Whole folder** shows all notes in the folder, including every subfolder.
  - Or tick specific subfolders to graph only those notes (selecting a parent folder automatically includes its subfolders).

### Vim keybindings

- Toggle vim mode with the **Vim** button in the sidebar footer. No restart or configuration needed.
- Includes Normal, Insert, Visual and Visual Line modes, motions, counts, operators (`d`, `c`, `y`), text objects (`iw`, `aw`, `i"`, `a(` etc.), search (`/pattern`, `n`/`N`), undo/redo (`u`, `Ctrl-R`), and Ex commands: `:w`, `:q`, `:wq`, `:x`, `:e`, `:<line-number>`, `:set novim`.
- The current vim mode is shown at the bottom right of the window.

### Themes

Every theme — built-in or custom — is stored as its **own `.css` file** in your
themes folder:

- macOS: `~/Library/Application Support/com.yttrium.app/themes/`
- Linux: `~/.config/com.yttrium.app/themes/`
- Windows: `%APPDATA%\com.yttrium.app\themes\`

On first launch the pre-installed themes are written there as individual files
(`default.css`, `github-dark.css`, `monokai.css`, …) so you can inspect or edit
them with any editor. The full theme picker lives under **Theme** in the sidebar.

**Built-in themes:**

| Theme | File in `themes/` |
| --- | --- |
| Default (Yttrium) | `default.css` |
| GitHub Light | `github-light.css` |
| GitHub Dark | `github-dark.css` |
| Catppuccin Mocha | `catppuccin-mocha.css` |
| Catppuccin Latte | `catppuccin-latte.css` |
| Monokai | `monokai.css` |
| Dracula | `dracula.css` |
| Nord | `nord.css` |
| Gruvbox Dark | `gruvbox-dark.css` |
| Gruvbox Light | `gruvbox-light.css` |
| Solarized Light | `solarized-light.css` |
| Solarized Dark | `solarized-dark.css` |
| One Dark | `one-dark.css` |
| Tokyo Night | `tokyo-night.css` |

Pick a theme in the **Theme** dropdown to preview it immediately. The CSS editor
shows that theme's file and you can edit it directly; press **Save Theme** to
write changes back to its `.css` file and make it active, or **Close**/`Esc` to
discard the preview. Built-in themes can be modified too — **Reset to Built-in
Default** reloads the original CSS for the selected built-in theme (press Save
Theme to write it).

**Multiple custom themes:** click **New Theme…**, enter a name (for example
*Ocean Blue*), and **Create from current CSS** duplicates the currently shown CSS
into a new file such as `ocean-blue.css` (with a `/* Name: Ocean Blue */`
header). Edit it, press **Save Theme**, and repeat to create as many custom
themes as you like. Custom themes appear under **Custom themes** in the dropdown
and can be selected, edited, or deleted (**Delete Theme** asks for a second
click to confirm). Creating a custom theme from an existing one is the easiest
way to start — or click **New Theme…** while viewing Default for a clean base.

You can also edit any file in `themes/` outside Yttrium; changes are picked up
when the window regains focus (and the app reloads the theme list each time the
Theme modal opens). If you previously used the old single `theme.css` custom
file, a non-default copy is migrated to `themes/custom.css` automatically.

Themes are simply CSS variables on `:root`:

```css
:root {
  --bg: #fbfaf7;              /* app background */
  --bg-panel: #f3f1eb;        /* sidebar / status bar */
  --bg-elevated: #ffffff;     /* modals, menus, active tab */
  --fg: #24221f;              /* main text */
  --fg-muted: #757067;        /* secondary text */
  --accent: #c2410c;          /* links, highlights, focus */
  --accent-soft: rgba(194, 65, 12, 0.12);
  --border: #e2ded4;
  --font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  --mono-font-family: "SF Mono", ui-monospace, Menlo, Consolas, monospace;
  --editor-font-size: 16px;
  --editor-line-height: 1.7;
  --sidebar-width: 256px;
  --editor-max-width: 780px;
  --editor-padding: 56px;
  --editor-padding-top: 40px;
  --radius: 7px;
  --panel-padding: 12px;
  /* …plus hover/active/overlay, danger/success, code, selection, shadow vars */

  /* Knowledge graph */
  --graph-node-color: #c2410c;                  /* notes in the folder root / fallback */
  --graph-node-palette: #c2410c, #0f766e, #7c3aed, #2563eb, #be123c,
    #a16207, #0e7490, #4d7c0f, #9333ea, #b45309; /* one colour per top-level folder */
  --graph-edge-color: #cdc7ba;                  /* link lines and arrowheads */
  --graph-edge-highlight-color: #c2410c;        /* hovered node's links */
  --graph-edge-width: 1.25px;                   /* link line thickness */
}
```

Graph node colours, edge colours and edge thickness are all theme variables —
edit them in the Theme modal (or a theme `.css` file) to restyle the knowledge
graph live. `--graph-node-palette` is a comma-separated list assigned to
top-level folders in alphabetical order; notes directly in the folder root use
`--graph-node-color`. Hovered edges use `--graph-edge-highlight-color` and are
drawn 1.6× thicker.

Use any file in your `themes/` folder (or the Default theme) as a starting point
— every built-in theme defines the full set of colour variables, and
typography/layout variables fall back to the defaults in the app.

## Keyboard shortcuts

On macOS use `⌘`; on Linux and Windows use `Ctrl` everywhere.

| Shortcut | Action |
| --- | --- |
| `⌘O` / `Ctrl+O` | Open a folder |
| `⌘N` / `Ctrl+N` | New note |
| `⌘S` / `Ctrl+S` | Save current note |
| `⌘W` / `Ctrl+W` | Close current tab |
| `⌘F` / `Ctrl+F` | Find in note |
| `⌘+` / `Ctrl++` | Zoom interface in (10% steps, up to 200%) |
| `⌘-` / `Ctrl+-` | Zoom interface out (down to 60%) |
| `⌘0` / `Ctrl+0` | Reset interface zoom to 100% |
| `⌘B` / `Ctrl+B` | Bold |
| `⌘I` / `Ctrl+I` | Italic |
| `⌘E` / `Ctrl+E` | Inline code |
| `⌘K` / `Ctrl+K` | Insert link |
| `⌘`-click / `Ctrl`-click on link text | Open a wikilink, markdown link or PDF link |
| Plain click on link text | Edit (moves caret; does not open) |
| Middle-click tab | Close tab |

Tooltips and in-app hints show the correct modifier for your platform (`⌘` on
macOS, `Ctrl+` on Linux).

## Tips

- Yttrium is folder-first: each markdown file is a plain `.md` file on disk, so your notes work with any other editor or git.
- The sidebar edge can be dragged to resize it; double-click the edge to reset.
- **Refresh** (circular arrow in the explorer) reloads the folder tree. The tree also refreshes automatically when the window regains focus.
- PDFs are rendered with a bundled PDF.js engine, so they do not need Preview, Evince or any external viewer.
- The **Toolbar** toggle, **Vim** mode, active theme, zoom level and sidebar width are all remembered between launches.
- Theme files live under `<config dir>/themes/` — back them up or copy a `.css` file to another machine to share a theme.
- `ytt .` from inside a notes folder is the quickest way to open it; it reuses the already-running window (`ytt --help` shows options).

## Building, testing and contributing

Developer documentation — architecture, build commands, tests and internals — lives in [DOCS.md](DOCS.md).

### Releasing

The GitHub Actions workflow (`.github/workflows/release.yml`) runs **only when
a tag starting with `release` is pushed** (for example `release-0.1.0`). It
builds Linux `.deb`/`.rpm`/`.AppImage` bundles and separate Apple Silicon
(`aarch64`) and Intel (`x64`) macOS `.dmg`s,
generates `SHA256SUMS`, and publishes a GitHub Release with all artifacts plus
`install.sh`. See [DOCS.md](DOCS.md#release-pipeline--installsh) for the full
release checklist.

⚠️ This is a project I engineered using AI, with the primary specification written solely by me. DeepSeek V4.1 Flash 1214 was primarily used for the coding part, along with OpenCode as the harness.
