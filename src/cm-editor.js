// CodeMirror 6 editor wrapper: per-tab EditorState (so undo history, cursor
// and vim state survive tab switches), live-preview markdown, and vim mode.

import { EditorState, Compartment, EditorSelection, Prec } from '@codemirror/state';
import {
  EditorView,
  keymap,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  placeholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxTree,
} from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { vim, Vim, getCM } from '@replit/codemirror-vim';
import { livePreview, refreshPreviewEffect, toggleTaskAt } from './live-preview.js';
import { isLinkOpenModifier } from './platform.js';

// ---------------------------------------------------------------------------
// Vim Ex commands (registered once; they dispatch to the active editor)
// ---------------------------------------------------------------------------

let activeCallbacks = {};

Vim.defineEx('write', 'w', () => {
  activeCallbacks.onSave?.();
});
Vim.defineEx('quit', 'q', () => {
  activeCallbacks.onCloseTab?.();
});
Vim.defineEx('wq', 'wq', () => {
  activeCallbacks.onSave?.();
  activeCallbacks.onCloseTab?.();
});
Vim.defineEx('xit', 'x', () => {
  activeCallbacks.onSave?.();
  activeCallbacks.onCloseTab?.();
});
Vim.defineEx('edit', 'e', () => {
  activeCallbacks.onReloadTab?.();
});

const vimCompartment = new Compartment();
const vimExtension = vim();

// ---------------------------------------------------------------------------
// Formatting commands
// ---------------------------------------------------------------------------

function wrapSelection(before, after = before) {
  return (view) => {
    const { state } = view;
    const tr = state.changeByRange((range) => {
      const start = range.from;
      const end = range.to;
      const preStart = start - before.length;
      const isWrapped =
        preStart >= 0 &&
        state.sliceDoc(preStart, start) === before &&
        state.sliceDoc(end, end + after.length) === after;
      if (isWrapped) {
        return {
          changes: [
            { from: preStart, to: start },
            { from: end, to: end + after.length },
          ],
          range: EditorSelection.range(preStart, end - before.length),
        };
      }
      return {
        changes: [
          { from: start, insert: before },
          { from: end, insert: after },
        ],
        range: EditorSelection.range(start + before.length, end + before.length),
      };
    });
    view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  };
}

const toggleBold = wrapSelection('**');
const toggleItalic = wrapSelection('*');
const toggleStrike = wrapSelection('~~');
const toggleInlineCode = wrapSelection('`');

function computeLineEdit(text, kind, level) {
  const leadMatch = /^\s*/.exec(text);
  const lead = leadMatch ? leadMatch[0] : '';
  const base = lead.length;
  const rest = text.slice(base);

  if (kind === 'heading') {
    const m = /^(#{1,6})(\s+|$)/.exec(rest);
    if (m) {
      if (m[1].length === level) {
        return { from: 0, to: base + m[0].length, insert: '' };
      }
      return { from: base, to: base + m[1].length, insert: '#'.repeat(level) };
    }
    return { from: base, to: base, insert: '#'.repeat(level) + ' ' };
  }

  if (kind === 'quote') {
    const m = /^>\s?/.exec(rest);
    if (m) return { from: base, to: base + m[0].length, insert: '' };
    return { from: base, to: base, insert: '> ' };
  }

  if (kind === 'task') {
    const t = /^[-*+]\s+\[[ xX]\](?:\s+|$)/.exec(rest);
    if (t) return { from: base, to: base + t[0].length, insert: '' };
    const marker = /^(?:[-*+]|\d+[.)])\s+/.exec(rest);
    if (marker) return { from: base, to: base + marker[0].length, insert: '- [ ] ' };
    return { from: base, to: base, insert: '- [ ] ' };
  }

  if (kind === 'bullet') {
    const t = /^[-*+]\s+\[[ xX]\](?:\s+|$)/.exec(rest);
    if (t) return { from: base, to: base + t[0].length, insert: '- ' };
    const marker = /^[-*+]\s+/.exec(rest);
    if (marker) return { from: base, to: base + marker[0].length, insert: '' };
    const ordered = /^\d+[.)]\s+/.exec(rest);
    if (ordered) return { from: base, to: base + ordered[0].length, insert: '- ' };
    return { from: base, to: base, insert: '- ' };
  }

  if (kind === 'ordered') {
    const t = /^[-*+]\s+\[[ xX]\](?:\s+|$)/.exec(rest);
    if (t) return { from: base, to: base + t[0].length, insert: '1. ' };
    const ordered = /^\d+[.)]\s+/.exec(rest);
    if (ordered) return { from: base, to: base + ordered[0].length, insert: '' };
    const marker = /^[-*+]\s+/.exec(rest);
    if (marker) return { from: base, to: base + marker[0].length, insert: '1. ' };
    return { from: base, to: base, insert: '1. ' };
  }

  return null;
}

function prefixCommand(kind, level = 1) {
  return (view) => {
    const { state } = view;
    const tr = state.changeByRange((range) => {
      const startLine = state.doc.lineAt(range.from).number;
      const endLine = state.doc.lineAt(range.to).number;
      const changes = [];
      let deltaFirst = 0;
      let deltaLast = 0;
      for (let n = startLine; n <= endLine; n++) {
        const line = state.doc.line(n);
        const edit = computeLineEdit(line.text, kind, level);
        if (!edit) continue;
        const delta = edit.insert.length - (edit.to - edit.from);
        changes.push({
          from: line.from + edit.from,
          to: line.from + edit.to,
          insert: edit.insert,
        });
        if (n === startLine) deltaFirst = delta;
        if (n === endLine) deltaLast = delta;
      }
      return {
        changes,
        range: EditorSelection.range(range.from + deltaFirst, range.to + deltaLast),
      };
    });
    view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
    return true;
  };
}

function toggleCodeBlock(view) {
  const { state } = view;
  const tree = syntaxTree(state);
  const range = state.selection.main;
  let node = tree.resolveInner(range.from, 1);
  while (node && node.name !== 'FencedCode') node = node.parent;
  if (node) {
    // Remove the surrounding fence lines.
    const doc = state.doc;
    const openLine = doc.lineAt(node.from);
    const closeLine = doc.lineAt(Math.max(node.from, node.to - 1));
    const changes = [];
    if (closeLine.number > openLine.number) {
      // Delete closing fence line (with preceding newline) first, then opening line.
      changes.push({ from: openLine.from, to: openLine.to + 1, insert: '' });
    } else {
      const text = state.sliceDoc(node.from, node.to);
      const m = /^(`{3,}|~{3,})\s*([^\n]*)\n?([\s\S]*?)\n?(`{3,}|~{3,})\s*$/.exec(text);
      if (m) {
        const inner = m[3] || '';
        changes.push({ from: openLine.from, to: openLine.to, insert: inner });
      }
    }
    // Remove closing line by reconstructing: simpler approach below.
    if (closeLine.number > openLine.number) {
      view.dispatch(
        state.update({
          changes: [
            { from: openLine.from, to: openLine.to + 1, insert: '' },
            { from: closeLine.from - 1, to: closeLine.to, insert: '' },
          ],
          userEvent: 'input.format',
        })
      );
    } else {
      view.dispatch(state.update({ changes, userEvent: 'input.format' }));
    }
    return true;
  }

  const startLine = state.doc.lineAt(range.from);
  const endLine = state.doc.lineAt(range.to);
  const from = startLine.from;
  const to = endLine.to;
  const changes = [
    { from, insert: '```\n' },
    { from: to, insert: '\n```' },
  ];
  view.dispatch(
    state.update({ changes, scrollIntoView: true, userEvent: 'input.format' })
  );
  return true;
}

function insertHorizontalRule(view) {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const atEmpty = line.text.trim() === '' && range.from === range.to;
  if (atEmpty) {
    view.dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: '---' },
        selection: EditorSelection.cursor(line.from + 4),
        userEvent: 'input.format',
      })
    );
  } else {
    view.dispatch(
      state.update(state.replaceSelection('\n\n---\n\n'), {
        scrollIntoView: true,
        userEvent: 'input.format',
      })
    );
  }
  return true;
}

function insertLinkCommand(url) {
  return (view) => {
    if (!url) return;
    const { state } = view;
    const tr = state.changeByRange((range) => {
      const text = state.sliceDoc(range.from, range.to);
      const label = text || url;
      const insert = `[${label}](${url})`;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.range(range.from + 1, range.from + 1 + label.length),
      };
    });
    view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
  };
}

// ---------------------------------------------------------------------------
// Theme & syntax highlighting
// ---------------------------------------------------------------------------

const mdHighlightStyle = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700', color: 'var(--fg)' },
  { tag: t.strong, fontWeight: '700', color: 'var(--fg)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--fg-muted)' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--fg-muted)' },
  { tag: t.monospace, fontFamily: 'var(--mono-font-family)', color: 'var(--fg)' },
  { tag: t.quote, color: 'var(--fg-muted)' },
  { tag: t.meta, color: 'var(--fg-faint)' },
  { tag: t.processingInstruction, color: 'var(--fg-faint)' },
  { tag: t.contentSeparator, color: 'var(--accent)' },
]);

const cmTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--bg)',
    color: 'var(--fg)',
    fontSize: 'var(--editor-font-size)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--font-family)',
    lineHeight: 'var(--editor-line-height)',
    overflow: 'auto',
  },
  '.cm-content': {
    padding: 'var(--editor-padding-top) var(--editor-padding) 40vh',
    maxWidth: 'var(--editor-max-width)',
    margin: '0 auto',
    width: '100%',
    caretColor: 'var(--accent)',
    minHeight: '100%',
  },
  '.cm-line': { padding: '0' },
  '.cm-activeLine': { backgroundColor: 'rgba(128, 128, 128, 0.055)' },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
    borderLeftWidth: '2px',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection-bg) !important',
  },
  '.cm-selectionMatch': { backgroundColor: 'var(--accent-soft)' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--mark-bg)',
    borderRadius: '2px',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--accent-soft)',
    outline: '1px solid var(--accent)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--bg-panel)',
    color: 'var(--fg)',
    borderColor: 'var(--border)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel.cm-search': {
    padding: '8px 12px',
    fontFamily: 'var(--font-family)',
    fontSize: 'var(--font-size)',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
  },
  '.cm-panel.cm-search label': {
    fontSize: 'var(--font-size)',
    color: 'var(--fg-muted)',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
  },
  '.cm-panel.cm-search input, .cm-panel.cm-search button': {
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--fg)',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    padding: '3px 6px',
    fontSize: 'var(--font-size)',
  },
  '.cm-panel.cm-search button': { cursor: 'pointer' },
  '.cm-panel.cm-search button:hover': { backgroundColor: 'var(--bg-hover)' },
  '.cm-panel.cm-search [name="close"]': {
    position: 'static',
    marginLeft: 'auto',
    border: 'none',
    background: 'transparent',
    fontSize: '16px',
    padding: '0 4px',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--bg-elevated)',
    color: 'var(--fg)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius)',
    boxShadow: 'var(--shadow)',
  },
});

const livePreviewTheme = EditorView.baseTheme({
  '.cm-heading': { fontWeight: '700', color: 'var(--fg)' },
  '.cm-h1': { fontSize: '1.95em', lineHeight: '1.3', paddingTop: '0.45em', paddingBottom: '0.1em' },
  '.cm-h2': { fontSize: '1.6em', lineHeight: '1.35', paddingTop: '0.4em', paddingBottom: '0.08em' },
  '.cm-h3': { fontSize: '1.32em', lineHeight: '1.4', paddingTop: '0.35em', paddingBottom: '0.05em' },
  '.cm-h4': { fontSize: '1.15em', lineHeight: '1.5', paddingTop: '0.25em' },
  '.cm-h5': { fontSize: '1.04em', lineHeight: '1.55', paddingTop: '0.2em' },
  '.cm-h6': { fontSize: '1em', color: 'var(--fg-muted)', paddingTop: '0.15em' },
  '.cm-strong': { fontWeight: '700' },
  '.cm-em': { fontStyle: 'italic' },
  '.cm-strike': { textDecoration: 'line-through', color: 'var(--fg-muted)' },
  '.cm-inline-code': {
    fontFamily: 'var(--mono-font-family)',
    fontSize: '0.9em',
    backgroundColor: 'var(--code-bg)',
    border: '1px solid var(--code-border)',
    borderRadius: '4px',
    padding: '0.12em 0.32em',
  },
  '.cm-syntax-mark': { color: 'var(--fg-faint)' },
  '.cm-syntax-url': { color: 'var(--fg-faint)', fontSize: '0.92em' },
  '.cm-link': {
    color: 'var(--accent)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
  },
  '.cm-image-source': { color: 'var(--fg-muted)' },
  '.cm-quote-line': {
    borderLeft: '3px solid var(--accent)',
    paddingLeft: '12px !important',
    color: 'var(--fg-muted)',
    backgroundColor: 'color-mix(in srgb, var(--accent) 5%, transparent)',
  },
  '.cm-code-line': {
    fontFamily: 'var(--mono-font-family)',
    fontSize: '0.9em',
    backgroundColor: 'var(--code-bg)',
  },
  '.cm-code-fence': {
    color: 'var(--fg-faint)',
    fontSize: '0.82em',
  },
  '.cm-code-fence-collapsed': {
    fontSize: '0',
    lineHeight: '0',
    height: '0',
    padding: '0 !important',
    overflow: 'hidden',
    border: 'none',
  },
  '.cm-table-line': {
    fontFamily: 'var(--mono-font-family)',
    fontSize: '0.9em',
    color: 'var(--fg-muted)',
  },
  '.cm-table-widget': {
    padding: '0.5em 6px',
    overflowX: 'auto',
  },
  '.cm-table-frame': {
    position: 'relative',
    width: '100%',
  },
  '.cm-table-resize-handle': {
    position: 'absolute',
    zIndex: '3',
    background: 'transparent',
    touchAction: 'none',
  },
  '.cm-table-resize-v': {
    width: '9px',
    marginLeft: '-4.5px',
    cursor: 'col-resize',
  },
  '.cm-table-resize-row': {
    height: '9px',
    marginTop: '-4.5px',
    cursor: 'row-resize',
  },
  '.cm-table-resize-v:hover, .cm-table-resize-v.dragging': {
    background:
      'linear-gradient(to right, transparent 3px, var(--accent) 3px, var(--accent) 6px, transparent 6px)',
  },
  '.cm-table-resize-row:hover, .cm-table-resize-row.dragging': {
    background:
      'linear-gradient(to bottom, transparent 3px, var(--accent) 3px, var(--accent) 6px, transparent 6px)',
  },
  '.cm-table-widget table': {
    borderCollapse: 'collapse',
    width: '100%',
    fontSize: '0.95em',
    lineHeight: '1.5',
  },
  '.cm-table-widget th, .cm-table-widget td': {
    border: '1px solid var(--border)',
    padding: '6px 10px',
    verticalAlign: 'top',
    textAlign: 'left',
  },
  '.cm-table-widget th': {
    background: 'var(--bg-panel)',
    fontWeight: '600',
    color: 'var(--fg)',
  },
  '.cm-table-widget tbody tr:nth-child(even) td': {
    background: 'color-mix(in srgb, var(--bg-panel) 50%, transparent)',
  },
  '.cm-table-widget [data-align="center"]': { textAlign: 'center' },
  '.cm-table-widget [data-align="right"]': { textAlign: 'right' },
  '.cm-table-widget code': {
    fontFamily: 'var(--mono-font-family)',
    fontSize: '0.9em',
    backgroundColor: 'var(--code-bg)',
    border: '1px solid var(--code-border)',
    borderRadius: '4px',
    padding: '0.08em 0.3em',
  },
  '.cm-table-widget strong': { fontWeight: '700' },
  '.cm-table-widget em': { fontStyle: 'italic' },
  '.cm-table-widget del': { textDecoration: 'line-through', color: 'var(--fg-muted)' },
  '.cm-table-widget .cm-table-link': {
    color: 'var(--accent)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
  },
  '.cm-table-widget .cm-wikilink': {
    color: 'var(--accent)',
    backgroundColor: 'var(--accent-soft)',
    borderRadius: '4px',
    padding: '0.08em 0.28em',
    cursor: 'pointer',
  },
  '.cm-hr-line': { padding: '0.35em 0' },
  '.cm-hr-widget': {
    display: 'inline-block',
    width: '100%',
    height: '1px',
    borderTop: '1px solid var(--border-strong)',
    verticalAlign: 'middle',
  },
  '.cm-list-bullet': {
    color: 'var(--accent)',
    fontWeight: '700',
    display: 'inline-block',
  },
  '.cm-list-number': { color: 'var(--accent)', fontWeight: '600' },
  '.cm-wikilink': {
    color: 'var(--accent)',
    backgroundColor: 'var(--accent-soft)',
    borderRadius: '4px',
    padding: '0.1em 0.28em',
    cursor: 'pointer',
    fontWeight: '500',
  },
  '.cm-wikilink.missing, .cm-wikilink-missing': {
    color: 'var(--fg-faint)',
    backgroundColor: 'var(--code-bg)',
    textDecoration: 'underline dotted',
  },
  '.cm-wikilink-chip': {
    color: 'var(--accent)',
    backgroundColor: 'var(--accent-soft)',
    borderRadius: '5px',
    padding: '0.1em 0.42em',
    cursor: 'pointer',
    fontWeight: '500',
    display: 'inline',
    boxDecorationBreak: 'clone',
    WebkitBoxDecorationBreak: 'clone',
  },
  '.cm-wikilink-chip:hover': { backgroundColor: 'var(--accent)', color: 'var(--fg-on-accent)' },
  '.cm-wikilink-chip.missing': {
    color: 'var(--fg-faint)',
    backgroundColor: 'var(--code-bg)',
    textDecoration: 'underline dotted',
  },
  '.cm-wikilink-chip.missing:hover': { backgroundColor: 'var(--bg-hover)', color: 'var(--fg-muted)' },
  '.cm-task-checkbox': {
    width: '15px',
    height: '15px',
    margin: '0 0.35em 0 0',
    verticalAlign: '-2px',
    accentColor: 'var(--accent)',
    cursor: 'pointer',
  },
  '.cm-image-widget': {
    display: 'inline-block',
    maxWidth: '100%',
    padding: '0.25em 0',
  },
  '.cm-image-widget img': {
    display: 'block',
    maxWidth: '100%',
    maxHeight: '520px',
    borderRadius: 'var(--radius)',
    border: '1px solid var(--border)',
  },
  '.cm-image-widget.missing': { color: 'var(--fg-faint)', fontSize: '0.9em', fontStyle: 'italic' },
  '.cm-placeholder': { color: 'var(--fg-faint)' },
});

// ---------------------------------------------------------------------------
// Editor manager
// ---------------------------------------------------------------------------

export class CmEditor {
  constructor({ parent, callbacks }) {
    this.parent = parent;
    this.callbacks = callbacks;
    activeCallbacks = callbacks;
    this.vimEnabled = true;
    this.lastCm = null;
    this.currentVimMode = 'NORMAL';
    this.currentTabId = null;

    this.updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        this.callbacks.onDocChanged?.(update);
      }
      if (update.docChanged || update.selectionSet) {
        this.callbacks.onCursorChanged?.(update.state);
      }
      this.ensureVimListener(update.view);
    });

    this.view = new EditorView({
      parent,
      state: this.createState('', true),
    });
    this.installDomHandlers();
  }

  buildExtensions() {
    return [
      vimCompartment.of(this.vimEnabled ? vimExtension : []),
      history(),
      drawSelection(),
      dropCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(mdHighlightStyle),
      EditorView.lineWrapping,
      search({ top: true }),
      placeholder('Start writing in Markdown…  Type [[note.md]] to link to another note.'),
      Prec.high(
        keymap.of([
          { key: 'Mod-b', run: toggleBold, preventDefault: true },
          { key: 'Mod-i', run: toggleItalic, preventDefault: true },
          { key: 'Mod-e', run: toggleInlineCode, preventDefault: true },
          { key: 'Mod-k', run: (view) => { this.callbacks.onRequestLink?.(); return true; }, preventDefault: true },
        ])
      ),
      keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
      livePreview(this.callbacks),
      cmTheme,
      livePreviewTheme,
      this.updateListener,
    ];
  }

  createState(doc, vimEnabled) {
    const prev = this.vimEnabled;
    this.vimEnabled = vimEnabled;
    try {
      return EditorState.create({ doc, extensions: this.buildExtensions() });
    } finally {
      this.vimEnabled = prev;
    }
  }

  reconcileStateVim(state, vimEnabled) {
    return state.update({
      effects: vimCompartment.reconfigure(vimEnabled ? vimExtension : []),
    }).state;
  }

  setVimEnabled(enabled) {
    this.vimEnabled = !!enabled;
    this.view.dispatch({
      effects: vimCompartment.reconfigure(this.vimEnabled ? vimExtension : []),
    });
    this.afterViewUpdate();
  }

  // Show a tab: expects { state } or creates one from { content }.
  showTab(tab) {
    if (tab.state && tab.stateVim !== this.vimEnabled) {
      tab.state = this.reconcileStateVim(tab.state, this.vimEnabled);
      tab.stateVim = this.vimEnabled;
    }
    if (!tab.state) {
      tab.state = this.createState(tab.content || '', this.vimEnabled);
      tab.stateVim = this.vimEnabled;
      tab.selection = { anchor: 0, head: 0 };
      tab.scrollTop = 0;
    }
    if (this.currentTabId === tab.id && this.view.state === tab.state) {
      this.afterViewUpdate();
      return;
    }
    this.view.setState(tab.state);
    this.currentTabId = tab.id;
    // Restore selection and scroll position saved on the tab.
    if (tab.selection) {
      try {
        const len = this.view.state.doc.length;
        const anchor = Math.max(0, Math.min(tab.selection.anchor, len));
        const head = Math.max(0, Math.min(tab.selection.head, len));
        this.view.dispatch({
          selection: EditorSelection.single(anchor, head),
          scrollIntoView: false,
        });
      } catch (_) { /* ignore */ }
    }
    const scroll = tab.scrollTop || 0;
    requestAnimationFrame(() => {
      this.view.scrollDOM.scrollTop = scroll;
    });
    this.afterViewUpdate();
  }

  // Save active editor state into tab before switching away.
  saveTabState(tab) {
    if (!tab) return;
    tab.state = this.view.state;
    tab.stateVim = this.vimEnabled;
    const sel = this.view.state.selection.main;
    tab.selection = { anchor: sel.anchor, head: sel.head };
    tab.scrollTop = this.view.scrollDOM.scrollTop;
    tab.content = this.view.state.doc.toString();
  }

  afterViewUpdate() {
    this.ensureVimListener(this.view);
    this.callbacks.onCursorChanged?.(this.view.state);
  }

  ensureVimListener(view) {
    const cm = getCM(view);
    if (cm && cm !== this.lastCm) {
      this.lastCm = cm;
      this.currentVimMode = 'NORMAL';
      cm.on('vim-mode-change', (e) => {
        let mode = (e.mode || 'normal').toUpperCase();
        if (e.subMode === 'linewise') mode = 'VISUAL LINE';
        else if (e.subMode === 'blockwise') mode = 'VISUAL BLOCK';
        else if (mode === 'NORMAL') mode = 'NORMAL';
        this.currentVimMode = mode;
        this.callbacks.onVimMode?.(mode);
      });
      this.callbacks.onVimMode?.(this.currentVimMode);
    } else if (!cm && this.lastCm) {
      this.lastCm = null;
      this.currentVimMode = 'INSERT';
      this.callbacks.onVimMode?.(this.currentVimMode);
    }
  }

  installDomHandlers() {
    const dom = this.view.dom;

    // Links open only on a platform-modifier click (⌘ on macOS, Ctrl on
    // Linux/Windows) on the link text/widget itself. Plain clicks fall through
    // to CodeMirror so the caret moves to the line for editing.
    dom.addEventListener(
      'mousedown',
      (e) => {
        if (e.button !== 0) return;
        const mod = isLinkOpenModifier(e);

        // Table border/edge handles resize columns/rows; let their own
        // mousedown listener manage the drag.
        if (e.target.closest && e.target.closest('.cm-table-resize-handle')) return;

        const tableLink = e.target.closest && e.target.closest('.cm-table-link');
        if (tableLink && mod) {
          e.preventDefault();
          e.stopPropagation();
          const href = tableLink.dataset.href;
          if (href) this.callbacks.onOpenLink?.(href);
          return;
        }

        const wiki = e.target.closest && e.target.closest('[data-wikilink-target]');
        if (wiki && mod) {
          e.preventDefault();
          e.stopPropagation();
          const target = wiki.dataset.wikilinkTarget;
          if (target) this.callbacks.onOpenWikilink?.(target);
          return;
        }

        const link = e.target.closest && e.target.closest('.cm-link');
        if (link && mod) {
          e.preventDefault();
          e.stopPropagation();
          const href = link.dataset.href;
          if (href) this.callbacks.onOpenLink?.(href);
          return;
        }

        // Clicking a rendered table puts the caret on its first source line,
        // which switches that block back to editable raw Markdown.
        const tableWidget = e.target.closest && e.target.closest('.cm-table-widget');
        if (tableWidget) {
          e.preventDefault();
          e.stopPropagation();
          try {
            const pos = this.view.posAtDOM(tableWidget);
            const line = this.view.state.doc.lineAt(pos);
            this.view.dispatch({
              selection: EditorSelection.cursor(line.from),
              scrollIntoView: true,
              userEvent: 'select.pointer',
            });
            this.view.focus();
          } catch (_) { /* ignore */ }
          return;
        }

        const checkbox = e.target.closest && e.target.closest('.cm-task-checkbox');
        if (checkbox) {
          e.preventDefault();
          e.stopPropagation();
          try {
            const pos = this.view.posAtDOM(checkbox);
            toggleTaskAt(this.view, pos);
          } catch (_) { /* ignore */ }
        }
      },
      true
    );

    dom.addEventListener(
      'click',
      (e) => {
        const checkbox = e.target.closest && e.target.closest('.cm-task-checkbox');
        if (checkbox) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true
    );
  }

  getContent() {
    return this.view.state.doc.toString();
  }

  setContent(content) {
    const state = this.view.state;
    this.view.dispatch({
      changes: { from: 0, to: state.doc.length, insert: content },
    });
  }

  focus() {
    this.view.focus();
  }

  refreshPreview() {
    this.view.dispatch({ effects: refreshPreviewEffect.of(null) });
  }

  // Scroll to (and place the caret on) a heading matching a `#anchor` link.
  scrollToAnchor(rawAnchor) {
    if (!rawAnchor) return false;
    let anchor = String(rawAnchor).replace(/^#/, '');
    try {
      anchor = decodeURIComponent(anchor);
    } catch (_) { /* keep raw */ }
    const stripMd = (s) =>
      String(s)
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .replace(/\s+#+\s*$/, '')
        .trim();
    const slugify = (s) =>
      stripMd(s)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-');
    const targetSlug = slugify(anchor);
    const targetLower = anchor.toLowerCase().trim();
    let targetPos = null;
    const counts = new Map();
    for (let i = 1; i <= this.view.state.doc.lines; i++) {
      const line = this.view.state.doc.line(i);
      const m = /^( {0,3})(#{1,6})[ \t]+(.*?)\s*$/.exec(line.text);
      if (!m) continue;
      const text = stripMd(m[3]);
      let slug = slugify(text);
      const count = counts.get(slug) || 0;
      counts.set(slug, count + 1);
      if (count > 0) slug = `${slug}-${count}`;
      if (
        slug === targetSlug ||
        text.toLowerCase() === targetLower
      ) {
        targetPos = line.from + m[1].length + m[2].length + 1;
        break;
      }
    }
    if (targetPos === null) return false;
    this.view.dispatch({
      selection: EditorSelection.cursor(targetPos),
      effects: EditorView.scrollIntoView(targetPos, { y: 'center' }),
      userEvent: 'select',
    });
    this.view.focus();
    return true;
  }

  insertText(text) {
    this.view.dispatch(this.view.state.replaceSelection(text), {
      scrollIntoView: true,
      userEvent: 'input',
    });
    this.view.focus();
  }

  insertLink(url) {
    insertLinkCommand(url)(this.view);
    this.view.focus();
  }

  insertWikilink(target) {
    if (!target) return;
    this.insertText(`[[${target}]]`);
  }

  runCommand(name, arg) {
    const commands = {
      bold: toggleBold,
      italic: toggleItalic,
      strike: toggleStrike,
      inlineCode: toggleInlineCode,
      codeBlock: toggleCodeBlock,
      hr: insertHorizontalRule,
      h1: prefixCommand('heading', 1),
      h2: prefixCommand('heading', 2),
      h3: prefixCommand('heading', 3),
      paragraph: prefixCommand('heading', 0),
      bullet: prefixCommand('bullet'),
      ordered: prefixCommand('ordered'),
      task: prefixCommand('task'),
      quote: prefixCommand('quote'),
    };
    if (name === 'paragraph') {
      return this.clearHeading();
    }
    const fn = commands[name];
    if (!fn) return;
    fn(this.view);
    this.view.focus();
  }

  clearHeading() {
    const { state } = this.view;
    const tr = state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      const m = /^( {0,3})(#{1,6})(\s+)/.exec(line.text);
      if (!m) return { changes: [], range };
      const from = line.from + m[1].length;
      const to = from + m[0].length - m[1].length;
      const delta = -(to - from);
      return { changes: { from, to, insert: '' }, range: EditorSelection.range(range.from + delta, range.to + delta) };
    });
    this.view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
    this.view.focus();
  }

  getCursorInfo() {
    const state = this.view.state;
    const sel = state.selection.main;
    const line = state.doc.lineAt(sel.head);
    return {
      line: line.number,
      col: sel.head - line.from + 1,
      selected: Math.abs(sel.to - sel.from),
      words: countWords(state.doc.toString()),
    };
  }
}

export function countWords(text) {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export { insertLinkCommand };
