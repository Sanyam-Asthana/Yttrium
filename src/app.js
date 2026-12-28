import { invoke, convertFileSrc, listen } from './tauri.js';
import { CmEditor } from './cm-editor.js';
import { GraphView } from './graph.js';
import { PdfViewer } from './pdf-viewer.js';
import { MOD_COMBO, isPrimaryMod } from './platform.js';

const $ = (id) => document.getElementById(id);

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.1;

const defaultSettings = {
  last_folder: null,
  vim_mode: true,
  show_toolbar: true,
  theme: 'default',
  zoom: 1,
  graph_folders: [],
  sidebar_width: null,
};

const state = {
  settings: { ...defaultSettings },
  folderPath: null,
  tree: [],
  filePaths: [],
  folders: [],
  fileMapLower: new Map(),
  folderSet: new Set(),
  tabs: [],
  activeTabId: null,
  sidebarView: 'files',
  collapsed: new Set(),
  selectedFolder: '',
  themes: [],
  themeCss: '',
  graphData: null,
  graphView: null,
  editor: null,
  pdfViewer: null,
  vimModeLabel: 'NORMAL',
  _resizingWidth: null,
};

let nextTabId = 1;
let settingsTimer = null;
let tabDrag = null;
let suppressTabClick = false;
let graphReloadTimer = null;
let graphSeq = 0;
let modalState = null;
let toastCounter = 0;

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function normalizeRel(p) {
  const parts = [];
  for (const part of String(p || '').replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function dirname(rel) {
  const i = rel.lastIndexOf('/');
  return i === -1 ? '' : rel.slice(0, i);
}

function basename(rel) {
  const i = rel.lastIndexOf('/');
  return i === -1 ? rel : rel.slice(i + 1);
}

function joinRel(...parts) {
  return normalizeRel(parts.filter(Boolean).join('/'));
}

function joinOsPath(root, rel) {
  if (root.includes('\\')) return root.replace(/[\\]+$/, '') + '\\' + rel.replace(/\//g, '\\');
  return root.replace(/\/+$/, '') + '/' + rel;
}

function folderDisplayName() {
  if (!state.folderPath) return 'No folder opened';
  const parts = state.folderPath.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || state.folderPath;
}

function fileKind(path) {
  if (/\.(md|markdown)$/i.test(path)) return 'md';
  if (/\.pdf$/i.test(path)) return 'pdf';
  return 'other';
}

function tabTitleForPath(path) {
  const base = basename(path);
  if (/\.(md|markdown)$/i.test(base)) return base.replace(/\.(md|markdown)$/i, '');
  return base;
}

function activeTab() {
  return state.tabs.find((t) => t.id === state.activeTabId) || null;
}

function currentNotePath() {
  const t = activeTab();
  return t && t.kind === 'md' ? t.path : null;
}

// ---------------------------------------------------------------------------
// Toasts, modals and context menus
// ---------------------------------------------------------------------------

function toast(message, type = 'info', duration = 3200) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  const id = ++toastCounter;
  el.dataset.toastId = id;
  while (container.children.length > 4) container.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  }, duration);
}

function showModalError(err) {
  const el = $('modal-error');
  el.textContent = typeof err === 'string' ? err : err?.message || String(err);
  el.hidden = false;
}

function openModal(opts) {
  return new Promise((resolve) => {
    const overlay = $('modal-overlay');
    $('modal-title').textContent = opts.title || '';
    const msg = $('modal-message');
    msg.innerHTML = '';
    if (opts.message) {
      if (typeof opts.message === 'string') msg.textContent = opts.message;
      else msg.appendChild(opts.message);
    }
    msg.hidden = !opts.message;
    const body = $('modal-body');
    body.innerHTML = '';
    body.hidden = !opts.body;
    if (opts.body) body.appendChild(opts.body);
    const err = $('modal-error');
    err.hidden = true;
    err.textContent = '';
    const confirm = $('modal-confirm');
    confirm.textContent = opts.confirmText || 'OK';
    confirm.className = 'btn ' + (opts.danger ? 'danger' : 'primary');
    confirm.hidden = !!opts.hideConfirm;
    const cancel = $('modal-cancel');
    cancel.textContent = opts.cancelText || 'Cancel';
    cancel.hidden = !!opts.hideCancel;
    const extra = $('modal-extra');
    if (opts.extraAction) {
      extra.hidden = false;
      extra.textContent = opts.extraAction.label;
      extra.onclick = async () => {
        if (!modalState || modalState.busy) return;
        modalState.busy = true;
        try {
          await opts.extraAction.onClick();
          if (modalState) modalState.busy = false;
        } catch (e) {
          if (modalState) {
            modalState.busy = false;
            showModalError(e);
          }
        }
      };
    } else {
      extra.hidden = true;
      extra.onclick = null;
    }
    modalState = { resolve, opts, busy: false };
    overlay.hidden = false;
    const focusEl = opts.focusEl || body.querySelector('input, textarea, select') || confirm;
    setTimeout(() => {
      if (!modalState) return;
      try {
        focusEl.focus();
        if (opts.selectBase && focusEl.value) {
          const base = focusEl.value.replace(/\.[^.]+$/, '');
          focusEl.setSelectionRange(0, base.length);
        } else if (focusEl.select) {
          focusEl.select();
        }
      } catch (_) { /* ignore */ }
    }, 0);
  });
}

async function modalConfirm() {
  if (!modalState || modalState.busy) return;
  const current = modalState;
  current.busy = true;
  try {
    let result = true;
    if (current.opts.onConfirm) result = await current.opts.onConfirm();
    if (result === false) {
      if (modalState === current) current.busy = false;
      return;
    }
    if (modalState === current) {
      modalState = null;
      $('modal-overlay').hidden = true;
      current.resolve(true);
    }
  } catch (e) {
    if (modalState === current) {
      current.busy = false;
      showModalError(e);
    }
  }
}

function modalCancel() {
  if (!modalState) return;
  const current = modalState;
  modalState = null;
  $('modal-overlay').hidden = true;
  current.opts.onCancel?.();
  current.resolve(false);
}

function confirmModal({ title, message, confirmText = 'Delete', danger = true, cancelText = 'Cancel' }) {
  return openModal({ title, message, confirmText, danger, cancelText });
}

function promptModal({ title, label, value = '', placeholder = '', confirmText = 'OK', validate = null, selectBase = false }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'form-field';
    const labelEl = document.createElement('label');
    labelEl.textContent = label || '';
    labelEl.htmlFor = 'modal-input';
    const input = document.createElement('input');
    input.id = 'modal-input';
    input.type = 'text';
    input.value = value;
    input.placeholder = placeholder || '';
    input.autocomplete = 'off';
    input.spellcheck = false;
    wrap.append(labelEl, input);
    openModal({
      title,
      body: wrap,
      confirmText,
      focusEl: input,
      selectBase,
      onConfirm: () => {
        const v = input.value.trim();
        if (!v) {
          showModalError('Please enter a value.');
          return false;
        }
        if (validate) {
          const err = validate(v);
          if (err) {
            showModalError(err);
            return false;
          }
        }
        resolve(v);
        return true;
      },
    }).then((ok) => {
      if (!ok) resolve(null);
    });
  });
}

function hideContextMenu() {
  $('context-menu').hidden = true;
}

function showContextMenu(x, y, items) {
  const menu = $('context-menu');
  menu.innerHTML = '';
  for (const item of items) {
    if (item.separator) {
      const sep = document.createElement('div');
      sep.className = 'menu-sep';
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.className = 'menu-item' + (item.danger ? ' danger' : '');
    btn.textContent = item.label;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      hideContextMenu();
      try {
        await item.onClick?.();
      } catch (err) {
        toast(err?.message || String(err), 'error');
      }
    });
    menu.appendChild(btn);
  }
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(6, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(6, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

// ---------------------------------------------------------------------------
// Theme & settings
// ---------------------------------------------------------------------------

function applyTheme(css, { skipGraph = false } = {}) {
  let style = document.getElementById('yttrium-theme');
  if (!style) {
    style = document.createElement('style');
    style.id = 'yttrium-theme';
    document.head.appendChild(style);
  }
  style.textContent = css || '';
  if (!skipGraph) state.graphView?.refreshTheme();
}

async function loadThemes() {
  try {
    const themes = await invoke('list_themes');
    state.themes = Array.isArray(themes) ? themes : [];
  } catch (e) {
    console.warn('Could not load themes', e);
    state.themes = [];
  }
  return state.themes;
}

function findTheme(id) {
  return state.themes.find((t) => t.id === id) || null;
}

async function loadActiveTheme() {
  await loadThemes();
  const wanted = state.settings.theme || 'default';
  let theme = findTheme(wanted);
  if (!theme) {
    theme = findTheme('default') || state.themes[0] || null;
    state.settings.theme = theme ? theme.id : 'default';
  }
  state.themeCss = theme ? theme.css : '';
  applyTheme(state.themeCss, { skipGraph: true });
}

async function reloadThemesFromDisk() {
  const previousCss = state.themeCss;
  await loadThemes();
  let active = findTheme(state.settings.theme);
  if (!active) {
    active = findTheme('default') || state.themes[0] || null;
    state.settings.theme = active ? active.id : 'default';
    state.themeCss = active ? active.css : '';
    applyTheme(state.themeCss);
    saveSettingsSoon();
    return;
  }
  if (active.css !== previousCss) {
    state.themeCss = active.css;
    applyTheme(active.css);
  }
}

function saveSettingsSoon() {
  clearTimeout(settingsTimer);
  settingsTimer = setTimeout(async () => {
    try {
      await invoke('save_settings', {
        settings: {
          last_folder: state.settings.last_folder,
          vim_mode: !!state.settings.vim_mode,
          show_toolbar: state.settings.show_toolbar !== false,
          theme: state.settings.theme || 'default',
          zoom: state.settings.zoom || 1,
          graph_folders: state.settings.graph_folders || [],
          sidebar_width: state.settings.sidebar_width ?? null,
        },
      });
    } catch (e) {
      console.warn('Could not save settings', e);
    }
  }, 300);
}

function updateToolbarToggleUI() {
  const btn = $('toolbar-toggle');
  if (!btn) return;
  const on = state.settings.show_toolbar !== false;
  $('toolbar-toggle-state').textContent = on ? 'ON' : 'OFF';
  btn.classList.toggle('on', on);
}

function applySettingsToUI() {
  $('vim-toggle-state').textContent = state.settings.vim_mode ? 'ON' : 'OFF';
  $('vim-toggle').classList.toggle('on', !!state.settings.vim_mode);
  updateToolbarToggleUI();
  if (state.settings.sidebar_width) {
    document.documentElement.style.setProperty('--sidebar-width', `${state.settings.sidebar_width}px`);
  }
}

function applyPlatformLabels() {
  const setTitle = (id, text) => {
    const el = $(id);
    if (el) el.title = text;
  };
  setTitle('open-folder-btn', `Open folder (${MOD_COMBO}O)`);
  setTitle('new-note-btn', `New note (${MOD_COMBO}N)`);
  setTitle('tab-add-btn', `New note (${MOD_COMBO}N)`);
  const toolbarTitles = {
    bold: `Bold (${MOD_COMBO}B)`,
    italic: `Italic (${MOD_COMBO}I)`,
    inlineCode: `Inline code (${MOD_COMBO}E)`,
    link: `Insert link (${MOD_COMBO}K)`,
  };
  document.querySelectorAll('#toolbar [data-cmd]').forEach((btn) => {
    if (toolbarTitles[btn.dataset.cmd]) btn.title = toolbarTitles[btn.dataset.cmd];
  });
}

function clampZoom(value) {
  if (!Number.isFinite(value)) return 1;
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
  return Math.round(clamped * 100) / 100;
}

function applyZoom(value, { persist = true, notify = false } = {}) {
  const zoom = clampZoom(value);
  state.settings.zoom = zoom;
  document.body.style.zoom = String(zoom);
  // Let CodeMirror and the graph re-measure after the layout size changes.
  state.editor?.view?.requestMeasure?.();
  state.graphView?.resize();
  if (persist) saveSettingsSoon();
  if (notify) toast(`Zoom ${Math.round(zoom * 100)}%`);
  return zoom;
}

function zoomBy(delta) {
  applyZoom((state.settings.zoom || 1) + delta, { persist: true, notify: true });
}

function resetZoom() {
  applyZoom(1, { persist: true, notify: true });
}

async function openThemeModal() {
  let originalCss = state.themeCss;
  await loadThemes();
  let themes = state.themes.map((t) => ({ ...t }));
  let selected = state.settings.theme || 'default';
  if (!themes.some((t) => t.id === selected)) selected = themes[0]?.id || 'default';

  let dirPath = '';
  try {
    dirPath = await invoke('theme_dir_path');
  } catch (_) { /* ignore */ }

  const wrap = document.createElement('div');
  wrap.className = 'theme-modal-body';

  const selectRow = document.createElement('div');
  selectRow.className = 'theme-select-row';
  const selectLabel = document.createElement('label');
  selectLabel.htmlFor = 'theme-select';
  selectLabel.textContent = 'Theme';
  const select = document.createElement('select');
  select.id = 'theme-select';
  selectRow.append(selectLabel, select);

  const actionsRow = document.createElement('div');
  actionsRow.className = 'theme-actions-row';
  const newBtn = document.createElement('button');
  newBtn.type = 'button';
  newBtn.className = 'tool-btn';
  newBtn.id = 'theme-new-btn';
  newBtn.textContent = 'New Theme…';
  newBtn.title = 'Create a new custom theme file from the CSS below';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'tool-btn';
  resetBtn.id = 'theme-reset-btn';
  resetBtn.textContent = 'Reset to Built-in Default';
  resetBtn.title = 'Load the original CSS for this built-in theme';
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'tool-btn danger-text';
  deleteBtn.id = 'theme-delete-btn';
  deleteBtn.textContent = 'Delete Theme';
  deleteBtn.title = 'Delete this custom theme file';
  const modeHint = document.createElement('span');
  modeHint.className = 'theme-mode-hint';
  modeHint.id = 'theme-mode-hint';
  actionsRow.append(newBtn, resetBtn, deleteBtn, modeHint);

  const newRow = document.createElement('div');
  newRow.className = 'theme-new-row';
  newRow.id = 'theme-new-row';
  newRow.hidden = true;
  const newInput = document.createElement('input');
  newInput.type = 'text';
  newInput.id = 'theme-new-name';
  newInput.placeholder = 'New theme name (e.g. Ocean Blue)';
  newInput.autocomplete = 'off';
  newInput.spellcheck = false;
  const newCreateBtn = document.createElement('button');
  newCreateBtn.type = 'button';
  newCreateBtn.className = 'btn primary';
  newCreateBtn.id = 'theme-new-create';
  newCreateBtn.textContent = 'Create from current CSS';
  const newCancelBtn = document.createElement('button');
  newCancelBtn.type = 'button';
  newCancelBtn.className = 'btn';
  newCancelBtn.id = 'theme-new-cancel';
  newCancelBtn.textContent = 'Cancel';
  newRow.append(newInput, newCreateBtn, newCancelBtn);

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent =
    'Pick a theme to preview it. Every theme — built-in or custom — is its own .css file in your themes folder. Edit the CSS and press Save Theme to persist changes, or create as many custom themes as you like.';

  const textarea = document.createElement('textarea');
  textarea.className = 'theme-textarea';
  textarea.spellcheck = false;
  textarea.setAttribute('aria-label', 'Theme CSS');
  const pathEl = document.createElement('div');
  pathEl.className = 'theme-path';
  pathEl.textContent = dirPath ? `Themes folder: ${dirPath}` : '';
  wrap.append(selectRow, hint, actionsRow, newRow, textarea, pathEl);

  const confirmBtn = $('modal-confirm');
  let workingCss = '';
  let deleteArmed = false;
  let deleteTimer = null;

  const currentTheme = () => themes.find((t) => t.id === selected) || null;

  const rebuildSelect = () => {
    select.innerHTML = '';
    const addGroup = (label, list) => {
      if (!list.length) return;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const t of list) {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.name || t.id;
        group.appendChild(opt);
      }
      select.appendChild(group);
    };
    addGroup('Built-in themes', themes.filter((t) => t.builtin));
    addGroup('Custom themes', themes.filter((t) => !t.builtin));
    if (!themes.some((t) => t.id === selected)) selected = themes[0]?.id || '';
    select.value = selected;
  };

  const disarmDelete = () => {
    deleteArmed = false;
    clearTimeout(deleteTimer);
    deleteBtn.textContent = 'Delete Theme';
    deleteBtn.classList.remove('armed');
  };

  const updateButtons = () => {
    const theme = currentTheme();
    resetBtn.hidden = !theme || !theme.builtin;
    deleteBtn.hidden = !theme || theme.builtin;
    if (!theme || theme.builtin) disarmDelete();
    const stored = theme ? theme.css : '';
    modeHint.textContent =
      workingCss !== stored
        ? 'Unsaved preview — Save Theme to write changes'
        : theme?.builtin
          ? 'Built-in theme file (editable)'
          : 'Custom theme file';
    confirmBtn.textContent = 'Save Theme';
  };

  const loadSelection = (id, applyPreview = true) => {
    selected = id;
    select.value = id;
    const theme = currentTheme();
    workingCss = theme ? theme.css : '';
    textarea.value = workingCss;
    disarmDelete();
    updateButtons();
    if (applyPreview) applyTheme(workingCss);
  };

  rebuildSelect();
  loadSelection(selected, false);

  select.addEventListener('change', () => {
    loadSelection(select.value, true);
  });
  textarea.addEventListener('input', () => {
    workingCss = textarea.value;
    applyTheme(workingCss);
    updateButtons();
  });

  newBtn.addEventListener('click', () => {
    newRow.hidden = false;
    newInput.value = '';
    newInput.focus();
  });
  newCancelBtn.addEventListener('click', () => {
    newRow.hidden = true;
    newInput.value = '';
  });
  const createNewTheme = async () => {
    const name = newInput.value.trim();
    if (!name) {
      showModalError('Enter a name for the new theme.');
      newInput.focus();
      return;
    }
    try {
      const created = await invoke('create_theme', { name, css: workingCss });
      themes.push(created);
      selected = created.id;
      rebuildSelect();
      newRow.hidden = true;
      newInput.value = '';
      loadSelection(created.id, true);
      toast(`Created theme file ${created.id}.css`);
    } catch (e) {
      showModalError(e?.message || String(e));
    }
  };
  newCreateBtn.addEventListener('click', createNewTheme);
  newInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      createNewTheme();
    }
  });

  resetBtn.addEventListener('click', async () => {
    const theme = currentTheme();
    if (!theme || !theme.builtin) return;
    try {
      const css = await invoke('default_theme_css', { id: theme.id });
      workingCss = css;
      textarea.value = css;
      applyTheme(css);
      updateButtons();
      toast(`Loaded original ${theme.name} CSS — Save Theme to write it`);
    } catch (e) {
      showModalError(e?.message || String(e));
    }
  });

  deleteBtn.addEventListener('click', async () => {
    const theme = currentTheme();
    if (!theme || theme.builtin) return;
    if (!deleteArmed) {
      deleteArmed = true;
      deleteBtn.textContent = 'Click again to delete';
      deleteBtn.classList.add('armed');
      deleteTimer = setTimeout(disarmDelete, 3000);
      return;
    }
    disarmDelete();
    try {
      await invoke('delete_theme', { id: theme.id });
      themes = themes.filter((t) => t.id !== theme.id);
      const fallback = themes.find((t) => t.id === 'default') || themes[0] || null;
      if (state.settings.theme === theme.id) {
        const fallbackCss = fallback ? fallback.css : '';
        state.settings.theme = fallback ? fallback.id : 'default';
        state.themeCss = fallbackCss;
        originalCss = fallbackCss;
        saveSettingsSoon();
      }
      selected = fallback ? fallback.id : '';
      rebuildSelect();
      loadSelection(selected, true);
      toast(`Deleted theme file ${theme.id}.css`);
    } catch (e) {
      showModalError(e?.message || String(e));
    }
  });

  await openModal({
    title: 'Themes',
    body: wrap,
    confirmText: 'Save Theme',
    cancelText: 'Close',
    focusEl: select,
    onCancel: () => {
      disarmDelete();
      applyTheme(originalCss);
    },
    onConfirm: async () => {
      const theme = currentTheme();
      if (!theme) return false;
      const saved = await invoke('save_theme_file', { id: theme.id, css: workingCss });
      const entry = {
        id: saved.id,
        name: saved.name || theme.name,
        css: saved.css ?? workingCss,
        builtin: !!saved.builtin,
      };
      const idx = themes.findIndex((t) => t.id === entry.id);
      if (idx !== -1) themes[idx] = entry;
      else themes.push(entry);
      state.themes = themes;
      state.themeCss = workingCss;
      state.settings.theme = theme.id;
      applyTheme(workingCss);
      saveSettingsSoon();
      toast(`Saved ${theme.id}.css`);
      return true;
    },
  });
}

// ---------------------------------------------------------------------------
// File index, tree & explorer
// ---------------------------------------------------------------------------

function rebuildFileIndex() {
  const files = [];
  const folders = [];
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (n.is_dir) {
        folders.push(n.path);
        walk(n.children || []);
      } else {
        files.push(n.path);
      }
    }
  };
  walk(state.tree);
  state.filePaths = files;
  state.folders = folders;
  state.fileMapLower = new Map(files.map((p) => [p.toLowerCase(), p]));
  state.folderSet = new Set(folders);
}

function iconSvg(kind) {
  if (kind === 'folder') {
    return '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h3.6l1.7 2H16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
  }
  if (kind === 'md') {
    return '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M5 2.8h6.2L15 6.6v10.6H5z"/><path d="M11 2.8v4h4"/><path d="M7.2 10h5.6M7.2 13h4"/></svg>';
  }
  if (kind === 'pdf') {
    return '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M5 2.8h6.2L15 6.6v10.6H5z"/><path d="M7.2 12.5h5.6M7.2 9.5h5.6"/></svg>';
  }
  if (kind === 'image') {
    return '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4" width="14" height="12" rx="1.6"/><circle cx="7.3" cy="8.2" r="1.2"/><path d="m4 14 4-4 3 3 2-2 3 3"/></svg>';
  }
  return '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M5 2.8h6.2L15 6.6v10.6H5z"/><path d="M11 2.8v4h4"/></svg>';
}

function fileIconKind(path) {
  if (/\.(md|markdown)$/i.test(path)) return 'md';
  if (/\.pdf$/i.test(path)) return 'pdf';
  if (/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(path)) return 'image';
  return 'file';
}

function renderTree() {
  const host = $('file-tree');
  host.innerHTML = '';
  if (!state.folderPath) {
    const msg = document.createElement('div');
    msg.className = 'tree-placeholder clickable';
    msg.textContent = 'Open a folder of markdown files to get started.';
    msg.addEventListener('click', pickAndOpenFolder);
    host.appendChild(msg);
    return;
  }
  if (!state.tree.length) {
    const msg = document.createElement('div');
    msg.className = 'tree-placeholder';
    msg.textContent = 'This folder is empty. Create a note to get started.';
    host.appendChild(msg);
    return;
  }

  const activePath = activeTab()?.path || null;
  const build = (nodes, container, depth) => {
    for (const node of nodes) {
      const row = document.createElement('div');
      row.className = 'tree-row' + (node.is_dir ? ' folder' : ' file');
      row.dataset.path = node.path;
      row.dataset.dir = node.is_dir ? '1' : '0';
      row.style.setProperty('--depth', depth);
      row.style.paddingLeft = `${6 + depth * 14}px`;
      if (node.is_dir) {
        const collapsed = state.collapsed.has(node.path);
        row.classList.toggle('collapsed', collapsed);
        row.classList.toggle('selected', state.selectedFolder === node.path);
        const chev = document.createElement('span');
        chev.className = 'chevron';
        chev.textContent = collapsed ? '▸' : '▾';
        const icon = document.createElement('span');
        icon.className = 'tree-icon folder-icon';
        icon.innerHTML = iconSvg('folder');
        const name = document.createElement('span');
        name.className = 'tree-name';
        name.textContent = node.name;
        row.append(chev, icon, name);
        container.appendChild(row);
        if (!collapsed && node.children && node.children.length) {
          const childrenWrap = document.createElement('div');
          childrenWrap.className = 'tree-children';
          build(node.children, childrenWrap, depth + 1);
          container.appendChild(childrenWrap);
        }
      } else {
        row.classList.toggle('active', node.path === activePath);
        const icon = document.createElement('span');
        const kind = fileIconKind(node.path);
        icon.className = `tree-icon file-icon kind-${kind}`;
        icon.innerHTML = iconSvg(kind);
        const name = document.createElement('span');
        name.className = 'tree-name';
        name.textContent = node.name;
        row.append(icon, name);
        container.appendChild(row);
      }
    }
  };
  const frag = document.createDocumentFragment();
  build(state.tree, frag, 0);
  host.appendChild(frag);
}

function updateTreeActive() {
  const activePath = activeTab()?.path || null;
  document.querySelectorAll('#file-tree .tree-row.file').forEach((row) => {
    row.classList.toggle('active', row.dataset.path === activePath);
  });
}

function handleTreeClick(e) {
  const row = e.target.closest('.tree-row');
  if (!row) return;
  const path = row.dataset.path;
  if (row.dataset.dir === '1') {
    if (state.collapsed.has(path)) state.collapsed.delete(path);
    else state.collapsed.add(path);
    state.selectedFolder = path;
    renderTree();
  } else {
    state.selectedFolder = dirname(path);
    openFile(path).catch((err) => toast(err?.message || String(err), 'error'));
  }
}

function handleTreeContextMenu(e) {
  e.preventDefault();
  e.stopPropagation();
  const row = e.target.closest('.tree-row');
  if (!row) {
    showContextMenu(e.clientX, e.clientY, [
      { label: 'New Note', onClick: () => createNoteIn('') },
      { label: 'New Folder', onClick: () => createFolderIn('') },
      { separator: true },
      { label: 'Refresh', onClick: () => refreshTree() },
    ]);
    return;
  }
  const path = row.dataset.path;
  const isDir = row.dataset.dir === '1';
  if (isDir) {
    showContextMenu(e.clientX, e.clientY, [
      { label: 'New Note Here', onClick: () => createNoteIn(path) },
      { label: 'New Subfolder', onClick: () => createFolderIn(path) },
      { separator: true },
      { label: 'Rename…', onClick: () => renamePathInteractive(path) },
      { label: 'Delete', danger: true, onClick: () => deletePathInteractive(path) },
    ]);
  } else {
    const kind = fileKind(path);
    const items = [{ label: 'Open', onClick: () => openFile(path) }];
    if (kind === 'other') {
      items.push({
        label: 'Open with Default App',
        onClick: () => invoke('open_in_default_app', { root: state.folderPath, rel: path }),
      });
    }
    items.push(
      {
        label: 'Copy Wiki Link',
        onClick: async () => {
          await copyToClipboard(`[[${path}]]`);
          toast(`Copied [[${path}]]`);
        },
      },
      {
        label: 'Copy Path',
        onClick: async () => {
          await copyToClipboard(path);
          toast('Copied path');
        },
      },
      { separator: true },
      { label: 'Rename…', onClick: () => renamePathInteractive(path) },
      { label: 'Delete', danger: true, onClick: () => deletePathInteractive(path) }
    );
    showContextMenu(e.clientX, e.clientY, items);
  }
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_e) { /* ignore */ }
    ta.remove();
  }
}

function validateEntryName(v, { requireMd = false, originalExt = '' } = {}) {
  const norm = v.replace(/\\/g, '/');
  if (norm.startsWith('/') || norm.endsWith('/')) return 'Path may not start or end with a slash.';
  const segments = norm.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return 'Invalid path.';
    if (/[<>:"|?*\u0000-\u001f]/.test(seg)) return 'Name contains invalid characters.';
  }
  const last = segments[segments.length - 1];
  if (requireMd) {
    if (!/\.[^.]+$/.test(last)) {
      // Auto append .md in caller; allow.
    } else if (!/\.(md|markdown)$/i.test(last)) {
      return 'Notes must use the .md extension.';
    }
  }
  return null;
}

async function createNoteIn(folder = '') {
  if (!state.folderPath) {
    await pickAndOpenFolder();
    if (!state.folderPath) return;
  }
  const value = await promptModal({
    title: 'New note',
    label: folder ? `File name in ${folder}/ (you can include a subpath)` : 'File name (you can include a subpath like subfolder/note.md)',
    value: 'untitled.md',
    confirmText: 'Create',
    selectBase: true,
    validate: (v) => validateEntryName(v, { requireMd: true }),
  });
  if (!value) return;
  let relName = value.replace(/\\/g, '/');
  const last = relName.split('/').pop();
  if (!/\.[^.]+$/.test(last)) relName += '.md';
  const rel = joinRel(folder || '', relName);
  if (!rel) return;
  try {
    await invoke('create_file', { root: state.folderPath, rel });
    await refreshTree();
    await openFile(rel);
    if (folder) state.collapsed.delete(folder);
    renderTree();
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}

async function createFolderIn(folder = '') {
  if (!state.folderPath) {
    await pickAndOpenFolder();
    if (!state.folderPath) return;
  }
  const value = await promptModal({
    title: 'New folder',
    label: folder ? `Folder name in ${folder}/` : 'Folder name',
    value: 'notes',
    confirmText: 'Create',
    validate: (v) => validateEntryName(v),
  });
  if (!value) return;
  const rel = joinRel(folder || '', value.replace(/\\/g, '/'));
  if (!rel) return;
  try {
    await invoke('create_dir', { root: state.folderPath, rel });
    await refreshTree();
    state.collapsed.delete(rel);
    if (folder) state.collapsed.delete(folder);
    state.selectedFolder = rel;
    renderTree();
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}

async function renamePathInteractive(path) {
  const base = basename(path);
  const dir = dirname(path);
  const isFile = state.filePaths.includes(path);
  const originalExtMatch = /\.[^.]+$/.exec(base);
  const newName = await promptModal({
    title: isFile ? 'Rename file' : 'Rename folder',
    label: isFile ? 'New name' : 'New folder name',
    value: base,
    confirmText: 'Rename',
    selectBase: isFile,
    validate: (v) => {
      const norm = v.replace(/\\/g, '/');
      if (norm.includes('/')) return 'Name may not contain slashes.';
      if (!norm || norm === '.' || norm === '..') return 'Invalid name.';
      if (/[<>:"|?*\u0000-\u001f]/.test(norm)) return 'Name contains invalid characters.';
      return null;
    },
  });
  if (!newName) return;
  let finalName = newName;
  if (isFile && originalExtMatch && !/\.[^.]+$/.test(finalName)) {
    finalName += originalExtMatch[0];
  }
  if (finalName === base) return;
  const to = joinRel(dir, finalName);
  try {
    await invoke('rename_path', { root: state.folderPath, from: path, to });
    applyRenameToState(path, to);
    await refreshTree();
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}

function updateGraphFoldersAfterRename(from, to) {
  const folders = state.settings.graph_folders || [];
  if (!folders.length) return;
  let changed = false;
  const next = [];
  for (const f of folders) {
    if (f === from) { next.push(to); changed = true; }
    else if (f.startsWith(from + '/')) { next.push(to + f.slice(from.length)); changed = true; }
    else next.push(f);
  }
  if (changed) {
    state.settings.graph_folders = Array.from(new Set(next));
    saveSettingsSoon();
  }
}

function applyRenameToState(from, to) {
  // Collapsed folders
  const newCollapsed = new Set();
  for (const c of state.collapsed) {
    if (c === from) newCollapsed.add(to);
    else if (c.startsWith(from + '/')) newCollapsed.add(to + c.slice(from.length));
    else newCollapsed.add(c);
  }
  state.collapsed = newCollapsed;
  if (state.selectedFolder === from) state.selectedFolder = to;
  else if (state.selectedFolder.startsWith(from + '/')) state.selectedFolder = to + state.selectedFolder.slice(from.length);
  updateGraphFoldersAfterRename(from, to);
  // Open tabs
  let pdfToRefresh = null;
  for (const tab of state.tabs) {
    let newPath = null;
    if (tab.path === from) newPath = to;
    else if (tab.path.startsWith(from + '/')) newPath = to + tab.path.slice(from.length);
    if (newPath) {
      tab.path = newPath;
      tab.title = tabTitleForPath(newPath);
      if (tab.kind === 'pdf') pdfToRefresh = tab;
    }
  }
  if (pdfToRefresh && activeTab() === pdfToRefresh) {
    state.pdfViewer?.flushState();
    state.pdfViewer?.close();
    showPdfTab(pdfToRefresh);
  }
  renderTabs();
  updateTreeActive();
  updateStatus();
  if (currentNotePath()) state.editor?.refreshPreview();
}

async function deletePathInteractive(path) {
  const isDir = !state.filePaths.includes(path);
  const name = basename(path);
  const ok = await confirmModal({
    title: isDir ? 'Delete folder' : 'Delete file',
    message: isDir
      ? `Delete the folder "${name}" and everything inside it? This cannot be undone.`
      : `Delete "${name}"? This cannot be undone.`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await invoke('delete_path', { root: state.folderPath, rel: path });
    // Close tabs that lived inside the deleted path.
    const matching = state.tabs.filter((t) => t.path === path || t.path.startsWith(path + '/'));
    for (const tab of matching) {
      await closeTab(tab, { skipSave: true });
    }
    if (state.selectedFolder === path || state.selectedFolder.startsWith(path + '/')) state.selectedFolder = '';
    for (const c of Array.from(state.collapsed)) {
      if (c === path || c.startsWith(path + '/')) state.collapsed.delete(c);
    }
    state.settings.graph_folders = (state.settings.graph_folders || []).filter(
      (f) => f !== path && !f.startsWith(path + '/')
    );
    saveSettingsSoon();
    await refreshTree();
    updateStatus();
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}

async function refreshTree() {
  if (!state.folderPath) return;
  let tree;
  try {
    tree = await invoke('list_tree', { root: state.folderPath });
  } catch (e) {
    toast(e?.message || String(e), 'error');
    return;
  }
  state.tree = tree;
  rebuildFileIndex();
  if ((state.settings.graph_folders || []).length) {
    const existing = state.settings.graph_folders.filter((f) => state.folderSet.has(f));
    if (existing.length !== state.settings.graph_folders.length) {
      state.settings.graph_folders = existing;
      saveSettingsSoon();
    }
  }
  renderTree();
  state.editor?.refreshPreview();
  if (state.sidebarView === 'graph') {
    refreshGraphScopeUI();
    refreshGraph();
  }
}

// ---------------------------------------------------------------------------
// Tabs, documents & autosave
// ---------------------------------------------------------------------------

function createTabRecord(path, kind, content) {
  const savedContent = kind === 'md' ? content : '';
  return {
    id: nextTabId++,
    path,
    kind,
    title: tabTitleForPath(path),
    content,
    savedContent,
    dirty: false,
    state: null,
    stateVim: undefined,
    selection: null,
    scrollTop: 0,
    pdfState: null,
    saveTimer: null,
    saving: false,
    pendingSave: false,
  };
}

function showPdfTab(tab) {
  if (!state.pdfViewer || !state.folderPath) return;
  state.pdfViewer.show(
    tab,
    invoke('read_file_bytes', { root: state.folderPath, rel: tab.path }),
    tab.pdfState
  );
}

function renderTabs() {
  const host = $('tabs');
  host.innerHTML = '';
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === state.activeTabId ? ' active' : '');
    if (tabDrag && tabDrag.id === tab.id && tabDrag.moved) el.classList.add('dragging');
    el.dataset.tabId = tab.id;
    el.title = tab.path;
    el.setAttribute('role', 'tab');
    const icon = document.createElement('span');
    icon.className = 'tab-icon kind-' + tab.kind;
    icon.textContent = tab.kind === 'pdf' ? 'PDF' : 'Md';
    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.title;
    const dirty = document.createElement('span');
    dirty.className = 'tab-dirty';
    dirty.textContent = '●';
    dirty.hidden = !tab.dirty;
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.innerHTML = '×';
    close.title = `Close tab (${MOD_COMBO}W)`;
    close.setAttribute('aria-label', 'Close tab');
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(tab);
    });
    el.append(icon, title, dirty, close);
    el.addEventListener('click', () => {
      if (suppressTabClick) return;
      activateTab(tab.id).catch((err) => toast(err?.message || String(err), 'error'));
    });
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab);
      }
    });
    host.appendChild(el);
  }
  const activeEl = host.querySelector('.tab.active');
  if (activeEl) activeEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  $('tab-add-btn').hidden = !state.folderPath;
}

function updateTabDirtyDot(tab) {
  const el = document.querySelector(`.tab[data-tab-id="${tab.id}"] .tab-dirty`);
  if (el) el.hidden = !tab.dirty;
}

function setTabDirty(tab, dirty) {
  if (!!tab.dirty === !!dirty) {
    updateStatusSave();
    return;
  }
  tab.dirty = !!dirty;
  updateTabDirtyDot(tab);
  updateStatusSave();
}

function scheduleSave(tab) {
  if (tab.saveTimer) clearTimeout(tab.saveTimer);
  tab.saveTimer = setTimeout(() => {
    tab.saveTimer = null;
    saveTab(tab);
  }, 600);
  updateStatusSave();
}

async function saveTab(tab, { force = false } = {}) {
  if (!tab || tab.kind !== 'md' || !state.folderPath) return;
  if (tab.saveTimer) {
    clearTimeout(tab.saveTimer);
    tab.saveTimer = null;
  }
  if (tab.saving) {
    tab.pendingSave = true;
    return;
  }
  const snapshot = tab.content;
  if (snapshot === tab.savedContent) {
    if (!force) setTabDirty(tab, false);
    updateStatusSave();
    return;
  }
  tab.saving = true;
  updateStatusSave();
  try {
    await invoke('write_file', { root: state.folderPath, rel: tab.path, content: snapshot });
    tab.savedContent = snapshot;
    const stillDirty = tab.content !== snapshot;
    tab.dirty = stillDirty;
    updateTabDirtyDot(tab);
    if (stillDirty && !tab.saveTimer) scheduleSave(tab);
    if (state.sidebarView === 'graph') scheduleGraphReload();
  } catch (e) {
    toast(`Could not save ${tab.path}: ${e?.message || e}`, 'error');
  } finally {
    tab.saving = false;
    updateStatusSave();
    if (tab.pendingSave) {
      tab.pendingSave = false;
      saveTab(tab);
    }
  }
}

async function saveActiveTab() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'md') return;
  tab.content = state.editor.getContent();
  await saveTab(tab, { force: true });
}

async function saveAllTabs() {
  const mdTabs = state.tabs.filter((t) => t.kind === 'md');
  await Promise.all(mdTabs.map((t) => saveTab(t)));
}

function onEditorDocChanged() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'md') return;
  tab.content = state.editor.getContent();
  const dirty = tab.content !== tab.savedContent;
  setTabDirty(tab, dirty);
  if (dirty) scheduleSave(tab);
  else if (tab.saveTimer) {
    clearTimeout(tab.saveTimer);
    tab.saveTimer = null;
    updateStatusSave();
  }
  if (state.sidebarView === 'graph') scheduleGraphReload();
}

function onEditorCursorChanged() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'md' || state.sidebarView === 'graph' || !state.folderPath) return;
  const info = state.editor.getCursorInfo();
  $('status-cursor').textContent = `Ln ${info.line}, Col ${info.col}${info.selected ? ` · ${info.selected} selected` : ''}`;
  $('status-words').textContent = `${info.words} word${info.words === 1 ? '' : 's'}`;
  updateVimStatus();
}

function displayActiveTab() {
  const tab = activeTab();
  if (tab && tab.kind === 'md') {
    state.pdfViewer?.close();
    state.editor.showTab(tab);
    state.editor.refreshPreview();
  } else if (tab && tab.kind === 'pdf') {
    showPdfTab(tab);
  } else {
    state.pdfViewer?.close();
  }
}

async function openFile(path, opts = {}) {
  if (!state.folderPath) return null;
  path = normalizeRel(path);
  const existing = state.tabs.find((t) => t.path === path);
  if (existing) {
    await activateTab(existing.id);
    return existing;
  }
  const kind = fileKind(path);
  if (kind === 'other') {
    try {
      await invoke('open_in_default_app', { root: state.folderPath, rel: path });
    } catch (e) {
      toast(e?.message || String(e), 'error');
    }
    return null;
  }
  if (kind === 'pdf') {
    const tab = createTabRecord(path, 'pdf', '');
    state.tabs.push(tab);
    renderTabs();
    await activateTab(tab.id);
    return tab;
  }
  let content;
  try {
    content = await invoke('read_file', { root: state.folderPath, rel: path });
  } catch (e) {
    toast(e?.message || String(e), 'error');
    return null;
  }
  content = content.replace(/\r\n?/g, '\n');
  const tab = createTabRecord(path, 'md', content);
  state.tabs.push(tab);
  renderTabs();
  await activateTab(tab.id);
  return tab;
}

async function activateTab(id) {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return;
  if (state.sidebarView === 'graph') {
    state.sidebarView = 'files';
    updateSidebarTabsUI();
  }
  const prev = activeTab();
  if (prev && prev.kind === 'md' && prev.id !== id) {
    state.editor.saveTabState(prev);
  }
  if (prev && prev.kind === 'pdf' && prev.id !== id) {
    state.pdfViewer?.flushState();
  }
  if (prev && prev.kind === 'md' && prev.id === id && state.editor.currentTabId === id) {
    // Already displayed; just make sure relevant views are visible.
    syncMainVisibility();
    state.editor.focus();
    renderTabs();
    updateTreeActive();
    updateStatus();
    return;
  }
  state.activeTabId = id;
  syncMainVisibility();
  displayActiveTab();
  renderTabs();
  updateTreeActive();
  updateToolbarVisibility();
  updateStatus();
  if (tab.kind === 'md') state.editor.focus();
}

async function closeTab(tabOrId, { skipSave = false } = {}) {
  const tab = typeof tabOrId === 'object' ? tabOrId : state.tabs.find((t) => t.id === tabOrId);
  if (!tab) return;
  if (tab.saveTimer) {
    clearTimeout(tab.saveTimer);
    tab.saveTimer = null;
  }
  if (!skipSave && tab.kind === 'md' && tab.content !== tab.savedContent) {
    try {
      await saveTab(tab, { force: true });
    } catch (_) { /* saveTab reports via toast */ }
  }
  const idx = state.tabs.indexOf(tab);
  if (idx === -1) return;
  const wasActive = state.activeTabId === tab.id;
  state.tabs.splice(idx, 1);
  if (!wasActive) {
    renderTabs();
    updateStatus();
    return;
  }
  const graphOpen = state.sidebarView === 'graph';
  state.activeTabId = null;
  const next = state.tabs[idx] || state.tabs[idx - 1] || null;
  if (next) {
    if (graphOpen) {
      state.activeTabId = next.id;
      renderTabs();
      updateTreeActive();
      updateStatus();
    } else {
      await activateTab(next.id);
    }
  } else {
    renderTabs();
    syncMainVisibility();
    updateTreeActive();
    updateToolbarVisibility();
    updateStatus();
  }
}

async function closeActiveTab() {
  const tab = activeTab();
  if (tab) await closeTab(tab);
}

async function reloadActiveTab() {
  const tab = activeTab();
  if (!tab || tab.kind !== 'md' || !state.folderPath) return;
  try {
    let content = await invoke('read_file', { root: state.folderPath, rel: tab.path });
    content = content.replace(/\r\n?/g, '\n');
    tab.savedContent = content;
    tab.content = content;
    state.editor.setContent(content);
    setTabDirty(tab, false);
    toast(`Reloaded ${tab.path}`);
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}



// ---------------------------------------------------------------------------
// Wikilinks, links & images
// ---------------------------------------------------------------------------

function resolveWikilink(rawTarget, fromPath = currentNotePath()) {
  const cleaned = String(rawTarget || '')
    .split('|')[0]
    .split('#')[0]
    .trim()
    .replace(/\\/g, '/');
  if (!cleaned) return { exists: false, path: null, target: '' };
  const normalized = normalizeRel(cleaned);
  if (!normalized) return { exists: false, path: null, target: '' };
  const candidates = [normalized];
  const last = normalized.split('/').pop();
  if (!/\.[A-Za-z0-9]+$/.test(last)) {
    candidates.push(`${normalized}.md`, `${normalized}.markdown`);
  }
  const tryPath = (p) => {
    if (!p) return null;
    return state.fileMapLower.get(p.toLowerCase()) || null;
  };
  for (const c of candidates) {
    const hit = tryPath(c);
    if (hit) return { exists: true, path: hit, target: c };
  }
  const fromDir = fromPath ? dirname(fromPath) : '';
  if (fromDir) {
    for (const c of candidates) {
      const joined = joinRel(fromDir, c);
      const hit = tryPath(joined);
      if (hit) return { exists: true, path: hit, target: joined };
    }
  }
  for (const c of candidates) {
    const base = c.split('/').pop().toLowerCase();
    const matches = state.filePaths.filter((p) => p.split('/').pop().toLowerCase() === base);
    if (matches.length === 1) return { exists: true, path: matches[0], target: matches[0] };
    const suffix = '/' + c.toLowerCase();
    const suffixMatches = state.filePaths.filter((p) => p.toLowerCase().endsWith(suffix));
    if (suffixMatches.length === 1) return { exists: true, path: suffixMatches[0], target: suffixMatches[0] };
  }
  return { exists: false, path: null, target: normalized };
}

function resolveImage(src, fromPath) {
  if (!src) return null;
  if (/^(https?:|data:|asset:|blob:)/i.test(src)) return src;
  if (!state.folderPath) return src;
  let decoded = src;
  try { decoded = decodeURI(src); } catch (_) { /* ignore */ }
  const dir = fromPath ? dirname(fromPath) : '';
  const rel = joinRel(dir, decoded);
  if (!rel) return src;
  return convertFileSrc(joinOsPath(state.folderPath, rel));
}

async function handleOpenWikilink(rawTarget) {
  if (!state.folderPath) return;
  const target = String(rawTarget || '').trim();
  if (!target) return;
  const hashIdx = target.indexOf('#');
  const anchor = hashIdx === -1 ? '' : target.slice(hashIdx + 1).trim();
  const fromPath = currentNotePath();
  const info = resolveWikilink(target, fromPath);
  if (info.exists) {
    const tab = await openFile(info.path);
    if (anchor && tab && tab.kind === 'md') {
      const found = state.editor.scrollToAnchor(anchor);
      if (!found) toast(`Section not found: #${anchor}`, 'info', 2200);
    }
    return;
  }
  const pathPart = target.split('|')[0].split('#')[0].trim().replace(/\\/g, '/');
  const hasOtherExt = /\.[A-Za-z0-9]+$/.test(pathPart) && !/\.(md|markdown)$/i.test(pathPart);
  if (hasOtherExt) {
    toast(`File not found: ${target}`, 'error');
    return;
  }
  const withExt = /\.(md|markdown)$/i.test(pathPart) ? pathPart : `${pathPart}.md`;
  const rel = pathPart.includes('/') ? normalizeRel(withExt) : joinRel(dirname(fromPath || ''), withExt);
  if (!rel) {
    toast(`Invalid link target: ${target}`, 'error');
    return;
  }
  const ok = await confirmModal({
    title: 'Note not found',
    message: `"${target}" does not exist yet. Create it?`,
    confirmText: 'Create note',
    danger: false,
  });
  if (!ok) return;
  try {
    await invoke('create_file', { root: state.folderPath, rel });
    await refreshTree();
    await openFile(rel);
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}

async function handleOpenLink(rawHref) {
  if (!rawHref) return;
  const href = String(rawHref).trim();
  if (!href) return;
  if (/^(https?:|mailto:)/i.test(href)) {
    try {
      await invoke('open_url', { url: href });
    } catch (e) {
      toast(e?.message || String(e), 'error');
    }
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) {
    toast(`Unsupported link: ${href}`, 'error');
    return;
  }
  const hashIdx = href.indexOf('#');
  const pathPart = hashIdx === -1 ? href : href.slice(0, hashIdx);
  let anchor = hashIdx === -1 ? '' : href.slice(hashIdx + 1);
  try {
    anchor = decodeURIComponent(anchor);
  } catch (_) { /* keep raw anchor */ }

  // Same-document anchor link: `[text](#some-heading)`.
  if (!pathPart) {
    if (!anchor) return;
    const tab = activeTab();
    if (tab && tab.kind === 'md') {
      const found = state.editor.scrollToAnchor(anchor);
      if (!found) toast(`Section not found: #${anchor}`, 'info', 2200);
    }
    return;
  }

  let decoded = pathPart;
  try { decoded = decodeURI(pathPart); } catch (_) { /* ignore */ }
  const fromDir = dirname(currentNotePath() || '');
  let rel;
  if (decoded.startsWith('/')) rel = normalizeRel(decoded.replace(/^\/+/, ''));
  else rel = joinRel(fromDir, decoded);
  if (!rel) return;
  const actual = state.fileMapLower.get(rel.toLowerCase());
  if (!actual) {
    toast(`File not found: ${rel}`, 'error');
    return;
  }
  const tab = await openFile(actual);
  if (anchor && tab && tab.kind === 'md') {
    const found = state.editor.scrollToAnchor(anchor);
    if (!found) toast(`Section not found: #${anchor}`, 'info', 2200);
  }
}

async function requestLinkInsert() {
  if (!state.folderPath) return;
  const url = await promptModal({
    title: 'Insert link',
    label: 'URL or path (relative paths resolve from the current note)',
    placeholder: 'https://example.com or other-note.md',
    confirmText: 'Insert',
  });
  if (url) state.editor.insertLink(url);
}

async function requestWikilinkInsert() {
  if (!state.folderPath) return;
  const target = await promptModal({
    title: 'Link to note or file',
    label: 'Path — e.g. filename.md or subfolder/filename.pdf (use | for a custom label)',
    placeholder: 'filename.md',
    confirmText: 'Insert link',
  });
  if (target) state.editor.insertWikilink(target);
}

const editorCallbacks = {
  resolveWikilink: (target) => resolveWikilink(target, currentNotePath()),
  resolveImage: (src) => resolveImage(src, currentNotePath()),
  onOpenWikilink: (target) => {
    handleOpenWikilink(target).catch((e) => toast(e?.message || String(e), 'error'));
  },
  onOpenLink: (href) => {
    handleOpenLink(href).catch((e) => toast(e?.message || String(e), 'error'));
  },
  onOpenExternal: (href) => {
    handleOpenLink(href).catch((e) => toast(e?.message || String(e), 'error'));
  },
  onRequestLink: () => {
    requestLinkInsert();
  },
  onDocChanged: () => onEditorDocChanged(),
  onCursorChanged: () => onEditorCursorChanged(),
  onVimMode: (mode) => {
    state.vimModeLabel = mode;
    updateVimStatus();
  },
  onSave: () => {
    saveActiveTab();
  },
  onCloseTab: () => {
    closeActiveTab();
  },
  onReloadTab: () => {
    reloadActiveTab();
  },
};

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

function initGraph() {
  state.graphView = new GraphView({
    canvas: $('graph-canvas'),
    container: $('graph-canvas-wrap'),
    emptyEl: $('graph-empty'),
    onOpenNode: (id) => {
      openFile(id).catch((e) => toast(e?.message || String(e), 'error'));
    },
  });
}

function graphScopeSummary() {
  const folders = state.settings.graph_folders || [];
  if (!folders.length) return 'whole folder';
  if (folders.length === 1) return `folder: ${folders[0]}`;
  return `${folders.length} folders`;
}

function refreshGraphScopeUI() {
  const host = $('graph-scope');
  host.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'graph-scope-title';
  title.textContent = 'Graph scope';
  const hint = document.createElement('div');
  hint.className = 'graph-scope-hint';
  hint.textContent = 'Show the whole folder (with all subfolders) or pick specific subfolders to include.';
  host.append(title, hint);
  if (!state.folderPath) return;

  const selected = state.settings.graph_folders || [];
  const applyScope = (next) => {
    state.settings.graph_folders = next;
    saveSettingsSoon();
    refreshGraphScopeUI();
    refreshGraph();
  };

  const allWrap = document.createElement('label');
  allWrap.className = 'scope-row scope-all';
  const allCb = document.createElement('input');
  allCb.type = 'checkbox';
  allCb.checked = selected.length === 0;
  allCb.addEventListener('change', () => {
    if (allCb.checked) applyScope([]);
    else if (selected.length === 0) allCb.checked = true;
    else applyScope([]);
  });
  const allText = document.createElement('span');
  allText.textContent = 'Whole folder';
  allWrap.append(allCb, allText);
  host.appendChild(allWrap);

  if (!state.folders.length) {
    const none = document.createElement('div');
    none.className = 'graph-scope-empty';
    none.textContent = 'No subfolders in this folder.';
    host.appendChild(none);
    return;
  }

  const subhead = document.createElement('div');
  subhead.className = 'graph-scope-subhead';
  subhead.textContent = 'Select subfolders';
  host.appendChild(subhead);

  const list = document.createElement('div');
  list.className = 'scope-list';
  for (const folder of state.folders) {
    const depth = folder.split('/').length - 1;
    const row = document.createElement('label');
    row.className = 'scope-row';
    row.style.setProperty('--depth', depth);
    row.style.paddingLeft = `${6 + depth * 14}px`;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    const included = selected.length > 0 && selected.some((s) => folder === s || folder.startsWith(s + '/'));
    const implied = selected.length > 0 && selected.some((s) => s !== folder && folder.startsWith(s + '/'));
    cb.checked = included;
    cb.disabled = implied;
    cb.addEventListener('change', () => {
      let next = [...(state.settings.graph_folders || [])];
      if (cb.checked) {
        if (next.length === 0) next = [folder];
        else if (!next.includes(folder)) next.push(folder);
      } else {
        next = next.filter((f) => f !== folder);
      }
      applyScope(next);
    });
    const text = document.createElement('span');
    text.className = 'scope-name';
    text.textContent = basename(folder);
    const pathHint = document.createElement('span');
    pathHint.className = 'scope-path';
    pathHint.textContent = depth > 0 ? folder : '';
    row.append(cb, text);
    if (depth > 0) row.appendChild(pathHint);
    list.appendChild(row);
  }
  host.appendChild(list);
}

function scheduleGraphReload() {
  if (graphReloadTimer) clearTimeout(graphReloadTimer);
  graphReloadTimer = setTimeout(() => {
    graphReloadTimer = null;
    if (state.sidebarView === 'graph') refreshGraph();
  }, 650);
}

async function refreshGraph() {
  graphReloadTimer = null;
  if (!state.folderPath || state.sidebarView !== 'graph') return;
  const seq = ++graphSeq;
  let data;
  try {
    data = await invoke('scan_graph', {
      root: state.folderPath,
      folders: state.settings.graph_folders || [],
    });
  } catch (e) {
    toast(e?.message || String(e), 'error');
    return;
  }
  if (seq !== graphSeq || state.sidebarView !== 'graph') return;
  state.graphData = data;
  state.graphView.setData(data);
  const n = data.nodes.length;
  const e = data.edges.length;
  $('graph-counts').textContent = `${n} note${n === 1 ? '' : 's'} · ${e} link${e === 1 ? '' : 's'} · ${graphScopeSummary()}`;
  $('graph-empty').hidden = n > 0;
  if (n === 0) {
    $('graph-empty-sub').textContent =
      (state.settings.graph_folders || []).length > 0
        ? 'No markdown notes in the selected subfolders. Pick another folder or choose “Whole folder”.'
        : 'Create a note and link it with [[filename.md]] to see connections.';
  }
  updateStatus();
}

// ---------------------------------------------------------------------------
// View switching, status bar & empty state
// ---------------------------------------------------------------------------

function updateSidebarTabsUI() {
  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.sidebarView);
  });
  $('explorer-pane').hidden = state.sidebarView !== 'files';
  $('graph-pane').hidden = state.sidebarView !== 'graph';
}

function updateToolbarVisibility() {
  const graphOpen = state.folderPath && state.sidebarView === 'graph';
  const tab = activeTab();
  const show =
    !!state.folderPath &&
    !graphOpen &&
    tab &&
    tab.kind === 'md' &&
    state.settings.show_toolbar !== false;
  $('toolbar').hidden = !show;
}

function syncMainVisibility() {
  const hasFolder = !!state.folderPath;
  const graphOpen = hasFolder && state.sidebarView === 'graph';
  const tab = activeTab();
  const showEditor = !graphOpen && hasFolder && tab && tab.kind === 'md';
  const showPdf = !graphOpen && hasFolder && tab && tab.kind === 'pdf';
  const showEmpty = !graphOpen && (!hasFolder || !tab);
  // Capture PDF scroll/page state while the PDF view is still visible;
  // hiding it first can reset scrollTop to 0.
  if (!showPdf) state.pdfViewer?.flushState();
  $('graph-view').hidden = !graphOpen;
  $('editor-scroll').hidden = !showEditor;
  $('pdf-view').hidden = !showPdf;
  $('empty-state').hidden = !showEmpty;
  $('tab-bar').hidden = !hasFolder;
  if (!showPdf) state.pdfViewer?.close();
  if (showEmpty) renderEmptyState();
  state.graphView?.setVisible(graphOpen);
  updateToolbarVisibility();
  $('tab-add-btn').hidden = !hasFolder;
}

function setSidebarView(view) {
  if (view === 'graph' && !state.folderPath) {
    toast('Open a folder first to view its knowledge graph.');
    return;
  }
  if (state.sidebarView === view) return;
  const prevTab = activeTab();
  if (view === 'graph' && prevTab && prevTab.kind === 'md' && state.editor.currentTabId === prevTab.id) {
    state.editor.saveTabState(prevTab);
  }
  state.sidebarView = view;
  updateSidebarTabsUI();
  if (view === 'graph') {
    syncMainVisibility();
    refreshGraphScopeUI();
    refreshGraph();
    hideContextMenu();
  } else {
    if (state.folderPath) displayActiveTab();
    syncMainVisibility();
    updateStatus();
    if (activeTab()?.kind === 'md') state.editor.focus();
  }
}

function renderEmptyState() {
  const host = $('empty-state');
  host.innerHTML = '';
  if (!state.folderPath) {
    const wrap = document.createElement('div');
    wrap.className = 'welcome';
    const mark = document.createElement('div');
    mark.className = 'welcome-mark';
    mark.textContent = 'Y';
    const title = document.createElement('h1');
    title.textContent = 'Yttrium';
    const sub = document.createElement('p');
    sub.textContent =
      'A tiny, fast markdown knowledge system. Open any folder of markdown files to write with live preview, link notes with [[filename.md]], use vim keybindings, and explore your knowledge graph.';
    const btn = document.createElement('button');
    btn.className = 'btn primary big';
    btn.textContent = 'Open a folder';
    btn.addEventListener('click', pickAndOpenFolder);
    const hint = document.createElement('div');
    hint.className = 'welcome-hint';
    hint.textContent = `${MOD_COMBO}O to open a folder`;
    wrap.append(mark, title, sub, btn, hint);
    host.appendChild(wrap);
  } else {
    const wrap = document.createElement('div');
    wrap.className = 'empty-folder';
    const title = document.createElement('h2');
    title.textContent = 'No note open';
    const sub = document.createElement('p');
    sub.textContent =
      'Create a new note or choose a file in the sidebar. Link notes together with [[filename.md]] and click the Graph tab in the sidebar to see connections.';
    const actions = document.createElement('div');
    actions.className = 'empty-actions';
    const newBtn = document.createElement('button');
    newBtn.className = 'btn primary';
    newBtn.textContent = '+ New note';
    newBtn.addEventListener('click', () => createNoteIn(state.selectedFolder || ''));
    const openBtn = document.createElement('button');
    openBtn.className = 'btn';
    openBtn.textContent = 'Open another folder';
    openBtn.addEventListener('click', pickAndOpenFolder);
    actions.append(newBtn, openBtn);
    wrap.append(title, sub, actions);
    host.appendChild(wrap);
  }
}

function updateVimStatus() {
  const badge = $('status-vim-mode');
  const tab = activeTab();
  const show =
    !!state.folderPath &&
    state.sidebarView !== 'graph' &&
    !!state.settings.vim_mode &&
    tab &&
    tab.kind === 'md';
  if (!show) {
    badge.hidden = true;
    badge.textContent = '';
    return;
  }
  badge.hidden = false;
  badge.textContent = state.vimModeLabel || 'NORMAL';
  badge.dataset.mode = (state.vimModeLabel || 'NORMAL').toLowerCase();
}

function updateStatusSave() {
  if (state.sidebarView === 'graph' || !state.folderPath) return;
  const tab = activeTab();
  const saveEl = $('status-save');
  const dirtyDot = $('status-dirty');
  if (!tab || tab.kind !== 'md') {
    saveEl.textContent = '';
    dirtyDot.hidden = true;
    return;
  }
  dirtyDot.hidden = !tab.dirty;
  saveEl.textContent = tab.saving ? 'Saving…' : tab.dirty ? 'Unsaved' : 'Saved';
}

function updateStatus() {
  const tab = activeTab();
  const fileEl = $('status-file');
  const dirtyDot = $('status-dirty');
  const cursorEl = $('status-cursor');
  const wordsEl = $('status-words');
  const saveEl = $('status-save');
  const graphOpen = state.folderPath && state.sidebarView === 'graph';
  if (graphOpen) {
    fileEl.textContent = 'Knowledge graph';
    dirtyDot.hidden = true;
    cursorEl.textContent = '';
    wordsEl.textContent = state.graphData
      ? `${state.graphData.nodes.length} note${state.graphData.nodes.length === 1 ? '' : 's'} · ${state.graphData.edges.length} link${state.graphData.edges.length === 1 ? '' : 's'}`
      : '';
    saveEl.textContent = state.folderPath || '';
  } else if (!tab) {
    fileEl.textContent = state.folderPath ? folderDisplayName() : '';
    dirtyDot.hidden = true;
    cursorEl.textContent = '';
    wordsEl.textContent = '';
    saveEl.textContent = '';
  } else {
    fileEl.textContent = tab.path;
    if (tab.kind === 'md') {
      updateStatusSave();
      onEditorCursorChanged();
    } else {
      dirtyDot.hidden = true;
      cursorEl.textContent = '';
      wordsEl.textContent = '';
      saveEl.textContent = '';
    }
  }
  updateVimStatus();
}

// ---------------------------------------------------------------------------
// Folder operations
// ---------------------------------------------------------------------------

async function pickAndOpenFolder() {
  let folder;
  try {
    folder = await invoke('pick_folder');
  } catch (e) {
    toast(e?.message || String(e), 'error');
    return;
  }
  if (!folder) return;
  try {
    await openFolder(folder);
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }
}

function sameFolderPath(a, b) {
  if (!a || !b) return false;
  const norm = (p) => String(p).replace(/[\\/]+$/, '');
  return norm(a) === norm(b);
}

async function openFolder(folder) {
  if (state.folderPath && sameFolderPath(folder, state.folderPath)) {
    // Already open (e.g. `ytt .` from the same folder): keep tabs, refresh files.
    state.settings.last_folder = folder;
    saveSettingsSoon();
    await refreshTree();
    return;
  }
  let tree;
  try {
    tree = await invoke('list_tree', { root: folder });
  } catch (e) {
    throw new Error(e?.message || String(e));
  }
  await saveAllTabs();
  for (const tab of state.tabs) {
    if (tab.saveTimer) clearTimeout(tab.saveTimer);
  }
  hideContextMenu();
  state.pdfViewer?.close();
  state.folderPath = folder;
  state.tree = tree;
  rebuildFileIndex();
  state.tabs = [];
  state.activeTabId = null;
  state.collapsed.clear();
  state.selectedFolder = '';
  state.graphData = null;
  state.sidebarView = 'files';
  state.editor.currentTabId = null;
  state.editor.lastCm = null;
  if ((state.settings.graph_folders || []).length) {
    state.settings.graph_folders = state.settings.graph_folders.filter((f) => state.folderSet.has(f));
  }
  state.settings.last_folder = folder;
  saveSettingsSoon();
  $('folder-name').textContent = folderDisplayName();
  $('folder-name').title = folder;
  updateSidebarTabsUI();
  renderTabs();
  renderTree();
  syncMainVisibility();
  updateStatus();
  updateVimStatus();
}

async function closeAllTabsAndShowWelcome() {
  state.folderPath = null;
  state.tree = [];
  state.filePaths = [];
  state.folders = [];
  state.fileMapLower = new Map();
  state.folderSet = new Set();
  state.tabs = [];
  state.activeTabId = null;
  state.settings.last_folder = null;
  saveSettingsSoon();
  $('folder-name').textContent = 'No folder opened';
  $('folder-name').title = 'No folder opened';
  renderTabs();
  renderTree();
  syncMainVisibility();
  updateStatus();
}

// ---------------------------------------------------------------------------
// Vim toggle, sidebar sizing & events
// ---------------------------------------------------------------------------

function updateVimToggleUI() {
  $('vim-toggle-state').textContent = state.settings.vim_mode ? 'ON' : 'OFF';
  $('vim-toggle').classList.toggle('on', !!state.settings.vim_mode);
  updateVimStatus();
}

function setVimEnabled(enabled, { persist = true } = {}) {
  state.settings.vim_mode = !!enabled;
  state.editor.setVimEnabled(!!enabled);
  const tab = activeTab();
  if (tab && tab.kind === 'md') {
    tab.stateVim = !!enabled;
    tab.state = state.editor.view.state;
  }
  updateVimToggleUI();
  if (persist) saveSettingsSoon();
}

function installTabDragging() {
  const host = $('tabs');
  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.isPrimary === false) return;
    const tabEl = e.target.closest('.tab');
    if (!tabEl || e.target.closest('.tab-close')) return;
    const tabId = Number(tabEl.dataset.tabId);
    const startX = e.clientX;
    const pointerId = e.pointerId;
    let moved = false;

    const onMove = (ev) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 6) return;
      if (!moved) {
        moved = true;
        tabDrag = { id: tabId, moved: true };
        document.body.classList.add('tab-dragging');
        const current = host.querySelector(`.tab[data-tab-id="${tabId}"]`);
        if (current) current.classList.add('dragging');
      }
      ev.preventDefault();
      const others = Array.from(host.querySelectorAll('.tab')).filter(
        (node) => Number(node.dataset.tabId) !== tabId
      );
      let insertAt = others.length;
      for (let i = 0; i < others.length; i++) {
        const rect = others[i].getBoundingClientRect();
        if (ev.clientX < rect.left + rect.width / 2) {
          insertAt = i;
          break;
        }
      }
      const currentIndex = state.tabs.findIndex((t) => t.id === tabId);
      if (currentIndex === -1) return;
      if (currentIndex !== insertAt) {
        const [movedTab] = state.tabs.splice(currentIndex, 1);
        state.tabs.splice(insertAt, 0, movedTab);
        renderTabs();
        const draggedEl = host.querySelector(`.tab[data-tab-id="${tabId}"]`);
        if (draggedEl) draggedEl.classList.add('dragging');
      }
    };
    const onUp = (ev) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('tab-dragging');
      if (moved) {
        suppressTabClick = true;
        setTimeout(() => {
          suppressTabClick = false;
        }, 100);
        tabDrag = null;
        renderTabs();
      } else {
        tabDrag = null;
      }
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
}

function installSidebarResizer() {
  const resizer = $('resizer');
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.setPointerCapture?.(e.pointerId);
    const startX = e.clientX;
    const startWidth = $('sidebar').getBoundingClientRect().width;
    const onMove = (ev) => {
      const w = Math.max(170, Math.min(520, startWidth + ev.clientX - startX));
      state._resizingWidth = Math.round(w);
      document.documentElement.style.setProperty('--sidebar-width', `${state._resizingWidth}px`);
    };
    const onUp = () => {
      resizer.removeEventListener('pointermove', onMove);
      resizer.removeEventListener('pointerup', onUp);
      resizer.removeEventListener('pointercancel', onUp);
      if (state._resizingWidth) {
        state.settings.sidebar_width = state._resizingWidth;
        saveSettingsSoon();
      }
      state.graphView?.resize();
    };
    resizer.addEventListener('pointermove', onMove);
    resizer.addEventListener('pointerup', onUp);
    resizer.addEventListener('pointercancel', onUp);
  });
  resizer.addEventListener('dblclick', () => {
    document.documentElement.style.removeProperty('--sidebar-width');
    state.settings.sidebar_width = null;
    saveSettingsSoon();
    state.graphView?.resize();
  });
}

function bindEvents() {
  $('open-folder-btn').addEventListener('click', pickAndOpenFolder);
  $('new-note-btn').addEventListener('click', () => createNoteIn(state.selectedFolder || ''));
  $('new-folder-btn').addEventListener('click', () => createFolderIn(state.selectedFolder || ''));
  $('refresh-tree-btn').addEventListener('click', () => refreshTree());
  $('tab-add-btn').addEventListener('click', () => {
    const tab = activeTab();
    const folder = tab ? dirname(tab.path) : state.selectedFolder || '';
    createNoteIn(folder);
  });
  $('vim-toggle').addEventListener('click', () => setVimEnabled(!state.settings.vim_mode));
  $('toolbar-toggle').addEventListener('click', () => {
    state.settings.show_toolbar = state.settings.show_toolbar === false;
    updateToolbarToggleUI();
    updateToolbarVisibility();
    saveSettingsSoon();
    if (activeTab()?.kind === 'md' && state.sidebarView !== 'graph') state.editor.focus();
  });
  $('theme-btn').addEventListener('click', () => {
    openThemeModal().catch((e) => toast(e?.message || String(e), 'error'));
  });

  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => setSidebarView(btn.dataset.view));
  });

  const treeHost = $('file-tree');
  treeHost.addEventListener('click', handleTreeClick);
  treeHost.addEventListener('contextmenu', handleTreeContextMenu);

  document.querySelectorAll('#toolbar [data-cmd]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', async () => {
      const tab = activeTab();
      if (!tab || tab.kind !== 'md') return;
      const cmd = btn.dataset.cmd;
      if (cmd === 'link') {
        await requestLinkInsert();
        return;
      }
      if (cmd === 'wikilink') {
        await requestWikilinkInsert();
        return;
      }
      state.editor.runCommand(cmd);
    });
  });

  $('graph-relayout-btn').addEventListener('click', () => {
    state.graphView?.relayout();
  });
  $('graph-fit-btn').addEventListener('click', () => {
    state.graphView?.resetView();
  });

  $('modal-confirm').addEventListener('click', () => modalConfirm());
  $('modal-cancel').addEventListener('click', () => modalCancel());
  $('modal-overlay').addEventListener('mousedown', (e) => {
    if (e.target === $('modal-overlay')) modalCancel();
  });

  document.addEventListener('mousedown', (e) => {
    const menu = $('context-menu');
    if (!menu.hidden && !menu.contains(e.target)) hideContextMenu();
  });
  document.addEventListener('contextmenu', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (!$('context-menu').contains(e.target)) e.preventDefault();
  });
  window.addEventListener('scroll', hideContextMenu, true);
  window.addEventListener('resize', hideContextMenu);

  window.addEventListener('keydown', (e) => {
    const modalOpen = !$('modal-overlay').hidden;
    // Interface zoom works everywhere, including inside modals.
    if (isPrimaryMod(e) && !e.altKey) {
      if (e.key === '+' || e.key === '=' || e.key === 'Add') {
        e.preventDefault();
        zoomBy(ZOOM_STEP);
        return;
      }
      if (e.key === '-' || e.key === '_' || e.key === 'Subtract') {
        e.preventDefault();
        zoomBy(-ZOOM_STEP);
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        resetZoom();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (modalOpen) {
        e.preventDefault();
        modalCancel();
        return;
      }
      hideContextMenu();
      return;
    }
    if (modalOpen) {
      if (e.key === 'Enter' && !e.shiftKey && e.target?.tagName !== 'TEXTAREA' && e.target?.tagName !== 'BUTTON') {
        e.preventDefault();
        modalConfirm();
      }
      return;
    }
    if (e.defaultPrevented) return;
    const mod = isPrimaryMod(e);
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') {
      e.preventDefault();
      saveActiveTab();
    } else if (k === 'o') {
      e.preventDefault();
      pickAndOpenFolder();
    } else if (k === 'n') {
      e.preventDefault();
      createNoteIn(state.selectedFolder || (activeTab() ? dirname(activeTab().path) : ''));
    } else if (k === 'w') {
      e.preventDefault();
      closeActiveTab();
    }
  });

  window.addEventListener('blur', () => {
    saveAllTabs();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveAllTabs();
  });

  window.addEventListener('focus', async () => {
    if (!$('modal-overlay').hidden) return;
    await reloadThemesFromDisk();
    if (state.folderPath) refreshTree();
  });

  installTabDragging();
  installSidebarResizer();
}

function setupNativeEventListeners() {
  listen('open-folder', async (event) => {
    const folder = event?.payload;
    if (!folder || typeof folder !== 'string') return;
    try {
      await openFolder(folder);
      toast(`Opened ${folderDisplayName()} from ytt`, 'info', 2500);
    } catch (e) {
      toast(e?.message || String(e), 'error');
    }
  }).catch((e) => console.warn('Could not subscribe to open-folder', e));
  listen('cli-install-result', (event) => {
    const payload = event?.payload || {};
    toast(payload.message || 'CLI install finished', payload.ok === false ? 'error' : 'info', 6000);
  }).catch((e) => console.warn('Could not subscribe to cli-install-result', e));
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function init() {
  try {
    const loaded = await invoke('get_settings');
    state.settings = { ...defaultSettings, ...(loaded || {}) };
    if (!Array.isArray(state.settings.graph_folders)) state.settings.graph_folders = [];
    if (typeof state.settings.vim_mode !== 'boolean') state.settings.vim_mode = true;
    if (typeof state.settings.show_toolbar !== 'boolean') state.settings.show_toolbar = true;
    if (typeof state.settings.theme !== 'string' || !state.settings.theme) state.settings.theme = 'default';
    state.settings.zoom = clampZoom(Number(state.settings.zoom));
  } catch (e) {
    console.error('Failed to load settings', e);
    state.settings = { ...defaultSettings };
  }
  await loadActiveTheme();
  initGraph();
  state.pdfViewer = new PdfViewer($('pdf-view'), {
    onOpenExternal: (tab) => {
      invoke('open_in_default_app', { root: state.folderPath, rel: tab.path }).catch((e) =>
        toast(e?.message || String(e), 'error')
      );
    },
    onStateChange: (tabId, pdfState) => {
      const tab = state.tabs.find((t) => t.id === tabId);
      if (tab && tab.kind === 'pdf') tab.pdfState = pdfState;
    },
  });
  state.editor = new CmEditor({ parent: $('editor-host'), callbacks: editorCallbacks });
  // Lightweight debug handle (useful for diagnostics and automated tests).
  window.__yttriumDebug = { state, openFile, setSidebarView, refreshGraph };
  applyPlatformLabels();
  applySettingsToUI();
  applyZoom(state.settings.zoom, { persist: false });
  bindEvents();
  setupNativeEventListeners();
  // Apply the persisted vim setting to the active editor state.
  state.editor.setVimEnabled(!!state.settings.vim_mode);
  state.settings.vim_mode = !!state.settings.vim_mode;
  updateVimToggleUI();
  updateSidebarTabsUI();
  renderTabs();
  renderTree();
  syncMainVisibility();
  updateStatus();

  // A folder passed via `ytt` / `--open-folder` wins over the remembered folder.
  let openedFromCli = false;
  try {
    const initialFolder = await invoke('take_initial_folder');
    if (initialFolder) {
      try {
        await openFolder(initialFolder);
        openedFromCli = true;
      } catch (e) {
        toast(e?.message || String(e), 'error');
      }
    }
  } catch (e) {
    toast(e?.message || String(e), 'error');
  }

  if (!openedFromCli) {
    if (state.settings.last_folder) {
      try {
        await openFolder(state.settings.last_folder);
      } catch (e) {
        state.settings.last_folder = null;
        saveSettingsSoon();
        state.folderPath = null;
        renderTree();
        syncMainVisibility();
        updateStatus();
      }
    } else {
      renderEmptyState();
    }
  }
}

init().catch((e) => {
  console.error(e);
  toast(`Could not start Yttrium: ${e?.message || e}`, 'error', 8000);
});
