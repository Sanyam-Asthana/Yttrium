# Yttrium

⚠️ This is a project I engineered using AI, with the primary specification written solely by me. DeepSeek V4.1 Flash 1214 was primarily used, along with OpenCode as the harness.

**Yttrium** is a tiny, fast markdown knowledge system for your desktop. Open any folder of markdown files and write with a live-preview WYSIWYG editor, link notes with `[[wikilinks]]`, explore a knowledge graph, and optionally turn on vim keybindings — all in an app that is only a few megabytes (~4MB).

I created Yttrium because I could find no existing program solving these problems:

- Editors like **Obsidian** take a lot of space on the disk. This is the biggest concern Yttrium aims to solve.
- The editors which are small in size (though very few), don't support native vim keybindings.
- Options like `zk` which integrate into vim/neovim don't have an option of WYSIWYG editing.

## Installation

> Yttrium uses your system WebView and a small Rust binary — no bundled Chromium,
> no Electron, no background services.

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

Yttrium is built locally (ad-hoc signed), so macOS will not quarantine it. If you move it to another Mac and see an “unidentified developer” warning, right-click the app → **Open**, or run:

```sh
xattr -dr com.apple.quarantine /Applications/Yttrium.app
```

### Linux

Linux packages are built from the same codebase with Tauri 2. Install the Tauri
system prerequisites first, then build and install a bundle.

**Ubuntu / Debian**

```sh
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

**Fedora**

```sh
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel
sudo dnf group install "c-development"
```

**Arch Linux**

```sh
sudo pacman -Syu base-devel webkit2gtk-4.1 curl wget file openssl \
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

- Yttrium uses `xdg-open` to open external links and non-markdown files with
  your default application.
- Use `Ctrl` instead of `⌘` for all shortcuts listed below.
- On Wayland and X11 the UI runs in WebKitGTK; the theme CSS file is at
  `~/.config/com.yttrium.app/theme.css`.
- If your distribution ships an older WebKitGTK, install `webkit2gtk-4.1` (not
  the 4.0 series); Tauri 2 requires the 4.1 API.

## Getting started

1. Launch Yttrium and click **Open a folder** (or press `⌘O`). Pick any folder containing markdown files; subfolders are supported.
2. Open a note from the **Files** panel, or create one with **+ Note** / `⌘N`. Notes autosave as you type.
3. To link to another note or file, type `[[filename.md]]` (for example `[[subfolder/filename.pdf]]`). Click the rendered link to open it in a new tab.
4. Open the **Graph** tab in the sidebar to see a draggable knowledge graph of your notes and links.
5. Use the **Toolbar** button in the sidebar footer to show or hide the markdown formatting toolbar.
6. Click **Theme** to pick a built-in theme (GitHub Light/Dark, Catppuccin, Monokai, Dracula, Nord, Gruvbox, Solarized, One Dark, Tokyo Night…), or switch to **Custom CSS** to write your own.
7. Toggle **Vim** in the sidebar footer if you want modal vim keybindings.

The last folder you opened is remembered and reopened the next time you launch the app.

## Features

### Writing

- **Live-preview editor**: the line with your cursor shows raw Markdown; all other lines render inline — headings, **bold**, *italic*, ~~strikethrough~~, `inline code`, code blocks, quotes, lists, clickable task checkboxes, tables, horizontal rules and images.
- **Formatting toolbar** for headings, bold, italic, strikethrough, inline code, bullet/numbered/task lists, quotes, code blocks, horizontal rules, links and wikilinks. Show or hide it anytime with the **Toolbar** button in the lower sidebar panel.
- **Tabs** with their own undo history, cursor and scroll positions. Dirty tabs show a dot while changes are waiting to save.
- **Autosave** shortly after you stop typing, plus `⌘S` to save immediately.
- **Explorer**: folders and files in a tree; right-click for rename, delete, copy path, copy wiki link, or create notes inside a subfolder.

### Wikilinks and files

- `[[filename.md]]` — link by name or path from the vault root.
- `[[subfolder/filename.md]]` — links use normal relative paths.
- `[[subfolder/filename.pdf]]` — links to PDFs open the PDF in an embedded viewer tab with page navigation, zoom, fit-width and an “Open externally” button.
- `[[filename.md|Custom label]]` — show custom text for a link.
- Links try the vault root first, then the current note's folder, then a unique filename anywhere in the vault. `[[filename.md]]` therefore works from subfolders too.
- Clicking a missing `.md` link asks whether to create the note.
- Other non-markdown files (images, etc.) open with your default system app (`open` on macOS, `xdg-open` on Linux).
- Images embedded in notes with `![alt](path)` render inline.

### Knowledge graph

- The **Graph** tab shows markdown files as nodes and wikilink references as arrows. Nodes are coloured by top-level folder.
- Drag nodes to rearrange them; drag the empty background to pan; scroll or pinch to zoom; click a node to open its note; **Re-layout** restarts the force layout and **Fit** centres the graph.
- **Graph scope** (in the sidebar while the graph is open):
  - **Whole folder** shows all notes in the vault, including every subfolder.
  - Or tick specific subfolders to graph only those notes (selecting a parent folder automatically includes its subfolders).

### Vim keybindings

- Toggle vim mode with the **Vim** button in the sidebar footer. No restart or configuration needed.
- Includes Normal, Insert, Visual and Visual Line modes, motions, counts, operators (`d`, `c`, `y`), text objects (`iw`, `aw`, `i"`, `a(` etc.), search (`/pattern`, `n`/`N`), undo/redo (`u`, `Ctrl-R`), and Ex commands: `:w`, `:q`, `:wq`, `:x`, `:e`, `:<line-number>`, `:set novim`.
- The current vim mode is shown at the bottom right of the window.

### Themes

Click **Theme** in the sidebar to open the theme picker.

**Built-in themes** ship as individual CSS files in the `themes/` folder of the
repository (and are bundled with the app):

| Theme | CSS file |
| --- | --- |
| Default (Yttrium) | `themes/default.css` |
| GitHub Light | `themes/github-light.css` |
| GitHub Dark | `themes/github-dark.css` |
| Catppuccin Mocha | `themes/catppuccin-mocha.css` |
| Catppuccin Latte | `themes/catppuccin-latte.css` |
| Monokai | `themes/monokai.css` |
| Dracula | `themes/dracula.css` |
| Nord | `themes/nord.css` |
| Gruvbox Dark | `themes/gruvbox-dark.css` |
| Gruvbox Light | `themes/gruvbox-light.css` |
| Solarized Light | `themes/solarized-light.css` |
| Solarized Dark | `themes/solarized-dark.css` |
| One Dark | `themes/one-dark.css` |
| Tokyo Night | `themes/tokyo-night.css` |

Pick one in the **Theme** dropdown: it previews immediately and its CSS is shown
read-only. Press **Use Theme** to keep it, or **Close**/`Esc` to restore the
previous theme.

**Your own theme:** choose **Custom CSS** in the dropdown (or click **Copy to
Custom CSS** while viewing any built-in theme), edit the CSS variables in the
editor, and press **Save Custom CSS**. Live preview updates as you type, and
**Reset Custom CSS** loads the Default theme CSS into the custom slot so you can
start from a clean base. Your custom CSS is stored in its own file:

- macOS: `~/Library/Application Support/com.yttrium.app/theme.css`
- Linux: `~/.config/com.yttrium.app/theme.css`
- Windows: `%APPDATA%\com.yttrium.app\theme.css`

You can edit that file outside Yttrium too — changes are picked up when the
window regains focus while the Custom CSS theme is active.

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
}
```

Use any file in `themes/` (or the Default theme) as a starting point — every
built-in theme defines the full set of colour variables, and typography/layout
variables fall back to the defaults in the app.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘O` | Open a folder |
| `⌘N` | New note |
| `⌘S` | Save current note |
| `⌘W` | Close current tab |
| `⌘F` | Find in note |
| `⌘B` / `⌘I` | Bold / italic |
| `⌘E` | Inline code |
| `⌘K` | Insert link |
| `⌘`/`Ctrl` + click | Open a markdown or external link |
| Middle-click tab | Close tab |

On Linux/Windows, use `Ctrl` instead of `⌘`.

## Tips

- Yttrium is folder-first: each markdown file is a plain `.md` file on disk, so your notes work with any other editor or git.
- The sidebar edge can be dragged to resize it; double-click the edge to reset.
- **Refresh** (circular arrow in the explorer) reloads the folder tree. The tree also refreshes automatically when the window regains focus.
- PDFs are rendered with a bundled PDF.js engine, so they do not need Preview, Evince or any external viewer.
- The **Toolbar** toggle, **Vim** mode, active theme and sidebar width are all remembered between launches.

## Building, testing and contributing

Developer documentation — architecture, build commands, tests and internals — lives in [DOCS.md](DOCS.md).
