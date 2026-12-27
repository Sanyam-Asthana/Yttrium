// CodeMirror 6 “live preview” WYSIWYG styling for Markdown.
// Inactive lines hide markdown syntax and render formatting inline (chips for
// [[wikilinks]], checkboxes for tasks, images, etc.). The line containing the
// cursor shows raw Markdown so it stays comfortably editable.

import { ViewPlugin, Decoration, WidgetType, EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { modClickTitle } from './platform.js';

export const refreshPreviewEffect = StateEffect.define();

class TextWidget extends WidgetType {
  constructor(text, className) {
    super();
    this.text = text;
    this.className = className;
  }
  eq(other) {
    return other.text === this.text && other.className === this.className;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.className;
    span.textContent = this.text;
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

class WikiLinkWidget extends WidgetType {
  constructor(target, display, exists) {
    super();
    this.target = target;
    this.display = display;
    this.exists = exists;
  }
  eq(other) {
    return other.target === this.target && other.display === this.display && other.exists === this.exists;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = `cm-wikilink-chip${this.exists ? '' : ' missing'}`;
    span.dataset.wikilinkTarget = this.target;
    span.title = this.exists
      ? modClickTitle(`open ${this.target}`)
      : `Not found: ${this.target}`;
    span.textContent = this.display;
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }
  eq(other) {
    return other.checked === this.checked;
  }
  toDOM() {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-task-checkbox';
    input.checked = this.checked;
    input.tabIndex = -1;
    input.setAttribute('aria-label', 'Toggle task');
    return input;
  }
  ignoreEvent() {
    return false;
  }
}

class HrWidget extends WidgetType {
  eq(other) {
    return other instanceof HrWidget;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-hr-widget';
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

class ImageWidget extends WidgetType {
  constructor(url, alt, raw) {
    super();
    this.url = url;
    this.alt = alt || '';
    this.raw = raw;
  }
  eq(other) {
    return other.url === this.url && other.alt === this.alt;
  }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-image-widget';
    if (!this.url) {
      wrap.textContent = this.alt || this.raw || 'image';
      wrap.classList.add('missing');
      return wrap;
    }
    const img = document.createElement('img');
    img.src = this.url;
    img.alt = this.alt;
    img.draggable = false;
    img.loading = 'lazy';
    img.addEventListener('error', () => {
      wrap.classList.add('missing');
      wrap.textContent = `Image not found: ${this.alt || this.raw}`;
    });
    wrap.appendChild(img);
    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}

const HEADING_RE = /^( {0,3})(#{1,6})(\s+|$)/;
const HR_RE = /^( {0,3})([-*_])(?:\s*\2){2,}\s*$/;
const WIKI_RE = /\[\[([^\[\]\n]+)\]\]/g;
const TASK_LINE_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)(\[([ xX])\])(?=\s|$)/;
const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})/;
const IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)$/;

function buildDecorations(view, callbacks) {
  const { state } = view;
  const doc = state.doc;
  const decos = [];
  const activeLines = new Set();
  for (const r of state.selection.ranges) {
    const fromLine = doc.lineAt(r.from).number;
    const toLine = doc.lineAt(r.to).number;
    const capped = Math.min(toLine, fromLine + 400);
    for (let l = fromLine; l <= capped; l++) activeLines.add(l);
  }
  const isActiveLine = (lineNumber) => activeLines.has(lineNumber);
  const isActivePos = (pos) => isActiveLine(doc.lineAt(pos).number);

  const visibleLines = new Set();
  const wikilinks = [];
  const taskLines = new Set();

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      if (!visibleLines.has(line.number)) {
        visibleLines.add(line.number);
        WIKI_RE.lastIndex = 0;
        let m;
        while ((m = WIKI_RE.exec(line.text)) !== null) {
          const inner = m[1];
          const pipe = inner.indexOf('|');
          const targetRaw = pipe === -1 ? inner : inner.slice(0, pipe);
          const alias = pipe === -1 ? null : inner.slice(pipe + 1);
          const target = targetRaw.trim();
          if (!target) continue;
          wikilinks.push({
            from: line.from + m.index,
            to: line.from + m.index + m[0].length,
            lineNumber: line.number,
            target,
            alias: alias ? alias.trim() : null,
          });
        }
        if (TASK_LINE_RE.test(line.text)) taskLines.add(line.number);
      }
      if (line.to >= doc.length) break;
      pos = line.to + 1;
    }
  }

  // 1. Line level constructs (headings).
  for (const lineNumber of visibleLines) {
    const line = doc.line(lineNumber);
    const heading = HEADING_RE.exec(line.text);
    if (heading) {
      const level = heading[2].length;
      decos.push(Decoration.line({ class: `cm-heading cm-h${level}` }).range(line.from));
      const markStart = line.from + heading[1].length;
      const afterMark = markStart + heading[2].length;
      const hasSpace = line.text[afterMark - line.from] === ' ' || line.text[afterMark - line.from] === '\t';
      const markEnd = afterMark + (hasSpace ? 1 : 0);
      if (isActiveLine(lineNumber)) {
        decos.push(Decoration.mark({ class: 'cm-syntax-mark' }).range(markStart, markEnd));
      } else if (markEnd > markStart) {
        decos.push(Decoration.replace({}).range(markStart, markEnd));
      }
    }
  }

  // 2. Syntax tree constructs.
  const tree = syntaxTree(state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(ref) {
        const name = ref.name;
        const nFrom = ref.from;
        const nTo = ref.to;
        if (nTo <= nFrom) return;
        const parentName = ref.node.parent ? ref.node.parent.name : '';
        const lineNumber = doc.lineAt(nFrom).number;
        const active = isActiveLine(lineNumber);
        const text = doc.sliceString(nFrom, nTo);

        switch (name) {
          case 'ATXHeading1':
          case 'ATXHeading2':
          case 'ATXHeading3':
          case 'ATXHeading4':
          case 'ATXHeading5':
          case 'ATXHeading6':
          case 'SetextHeading1':
          case 'SetextHeading2':
            return; // Heading marks handled at line level.

          case 'HeaderMark':
            return;

          case 'StrongEmphasis':
            decos.push(Decoration.mark({ class: 'cm-strong' }).range(nFrom, nTo));
            return;

          case 'Emphasis':
            decos.push(Decoration.mark({ class: 'cm-em' }).range(nFrom, nTo));
            return;

          case 'Strikethrough':
            decos.push(Decoration.mark({ class: 'cm-strike' }).range(nFrom, nTo));
            return;

          case 'InlineCode':
            decos.push(Decoration.mark({ class: 'cm-inline-code' }).range(nFrom, nTo));
            return;

          case 'EmphasisMark':
          case 'StrikethroughMark':
          case 'CodeMark':
          case 'LinkMark':
            if (parentName === 'FencedCode' || parentName === 'Image') return;
            if (active || parentName === 'HeaderMark') {
              if (!active) return;
              decos.push(Decoration.mark({ class: 'cm-syntax-mark' }).range(nFrom, nTo));
            } else {
              decos.push(Decoration.replace({}).range(nFrom, nTo));
            }
            return;

          case 'QuoteMark':
            if (active) decos.push(Decoration.mark({ class: 'cm-syntax-mark' }).range(nFrom, nTo));
            else decos.push(Decoration.replace({}).range(nFrom, nTo));
            return;

          case 'URL':
          case 'LinkTitle':
            if (parentName === 'Image') return;
            // Autolinks display their URL as the link text; keep it visible.
            if (parentName === 'Autolink') return;
            if (active) decos.push(Decoration.mark({ class: 'cm-syntax-url' }).range(nFrom, nTo));
            else decos.push(Decoration.replace({}).range(nFrom, nTo));
            return;

          case 'Autolink': {
            const full = doc.sliceString(nFrom, nTo);
            const href =
              full.startsWith('<') && full.endsWith('>') ? full.slice(1, -1) : full;
            decos.push(
              Decoration.mark({
                class: 'cm-link',
                attributes: {
                  'data-href': href,
                  title: modClickTitle('open link'),
                },
              }).range(nFrom, nTo)
            );
            return;
          }

          case 'Link': {
            // Wikilinks are handled separately; skip links that are really [[...]].
            const full = doc.sliceString(nFrom, nTo);
            if (full.startsWith('[[') && full.endsWith(']]')) return false;
            const labelMatch = /^\[([^\]]*)\]/.exec(full);
            const urlMatch = /\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/.exec(full);
            const href = urlMatch ? urlMatch[1] : '';
            if (labelMatch && labelMatch[1].length > 0) {
              const labelFrom = nFrom + 1;
              const labelTo = labelFrom + labelMatch[1].length;
              // Only the visible link text opens the link (with Cmd/Ctrl),
              // never the surrounding line.
              decos.push(
                Decoration.mark({
                  class: 'cm-link',
                  attributes: {
                    'data-href': href,
                    title: modClickTitle('open link'),
                  },
                }).range(labelFrom, labelTo)
              );
            }
            return;
          }

          case 'Image': {
            if (parentName === 'Link') return;
            const full = doc.sliceString(nFrom, nTo);
            const m = IMAGE_RE.exec(full);
            if (!m) return;
            if (active) {
              decos.push(Decoration.mark({ class: 'cm-image-source' }).range(nFrom, nTo));
            } else {
              const alt = m[1];
              const raw = m[2];
              let url = raw;
              if (!/^(https?:|data:|asset:|blob:)/i.test(raw) && callbacks.resolveImage) {
                url = callbacks.resolveImage(raw);
              }
              decos.push(
                Decoration.replace({ widget: new ImageWidget(url, alt, raw) }).range(nFrom, nTo)
              );
            }
            return false;
          }

          case 'ListMark': {
            const isOrdered = parentName === 'OrderedList';
            if (isOrdered) {
              decos.push(Decoration.mark({ class: 'cm-list-number' }).range(nFrom, nTo));
              return;
            }
            if (taskLines.has(lineNumber)) {
              if (active) {
                decos.push(Decoration.mark({ class: 'cm-syntax-mark' }).range(nFrom, nTo));
              } else {
                const after = nTo < doc.length && doc.sliceString(nTo, nTo + 1) === ' ';
                decos.push(Decoration.replace({}).range(nFrom, after ? nTo + 1 : nTo));
              }
              return;
            }
            if (active) {
              decos.push(Decoration.mark({ class: 'cm-syntax-mark' }).range(nFrom, nTo));
            } else {
              decos.push(
                Decoration.replace({
                  widget: new TextWidget('•', 'cm-list-bullet'),
                }).range(nFrom, nTo)
              );
            }
            return;
          }

          case 'TaskMarker': {
            const checked = /x/i.test(text);
            decos.push(
              Decoration.replace({ widget: new CheckboxWidget(checked) }).range(nFrom, nTo)
            );
            return;
          }

          case 'Blockquote': {
            const startLine = doc.lineAt(nFrom).number;
            const endLine = doc.lineAt(nTo).number;
            for (let l = startLine; l <= endLine; l++) {
              decos.push(
                Decoration.line({ class: 'cm-quote-line' }).range(doc.line(l).from)
              );
            }
            return;
          }

          case 'FencedCode': {
            const startLine = doc.lineAt(nFrom).number;
            const endLine = doc.lineAt(nTo).number;
            for (let l = startLine; l <= endLine; l++) {
              const line = doc.line(l);
              const isFence = FENCE_LINE_RE.test(line.text);
              const classes = ['cm-code-line'];
              if (isFence) classes.push('cm-code-fence');
              if (isFence && !isActiveLine(l)) classes.push('cm-code-fence-collapsed');
              decos.push(Decoration.line({ class: classes.join(' ') }).range(line.from));
              if (isFence && !isActiveLine(l) && line.to > line.from) {
                decos.push(Decoration.replace({}).range(line.from, line.to));
              }
            }
            return false;
          }

          case 'CodeBlock': {
            const startLine = doc.lineAt(nFrom).number;
            const endLine = doc.lineAt(nTo).number;
            for (let l = startLine; l <= endLine; l++) {
              decos.push(Decoration.line({ class: 'cm-code-line' }).range(doc.line(l).from));
            }
            return false;
          }

          case 'Table': {
            const startLine = doc.lineAt(nFrom).number;
            const endLine = doc.lineAt(nTo).number;
            for (let l = startLine; l <= endLine; l++) {
              decos.push(Decoration.line({ class: 'cm-table-line' }).range(doc.line(l).from));
            }
            return false;
          }

          case 'HorizontalRule': {
            const line = doc.lineAt(nFrom);
            decos.push(Decoration.line({ class: 'cm-hr-line' }).range(line.from));
            if (active) {
              decos.push(Decoration.mark({ class: 'cm-syntax-mark' }).range(nFrom, nTo));
            } else {
              decos.push(Decoration.replace({ widget: new HrWidget() }).range(line.from, line.to));
            }
            return false;
          }

          default:
            return;
        }
      },
    });
  }

  // 3. Wikilinks (detected by regex since they aren't part of CommonMark).
  for (const wl of wikilinks) {
    const info = callbacks.resolveWikilink ? callbacks.resolveWikilink(wl.target) : { exists: true };
    const exists = info ? info.exists : true;
    const display = wl.alias || wl.target.replace(/\.(md|markdown)$/i, '');
    if (isActiveLine(wl.lineNumber)) {
      decos.push(
        Decoration.mark({
          class: `cm-wikilink${exists ? '' : ' cm-wikilink-missing'}`,
          attributes: {
            'data-wikilink-target': wl.target,
            title: exists ? modClickTitle(`open ${wl.target}`) : `Not found: ${wl.target}`,
          },
        }).range(wl.from, wl.to)
      );
    } else {
      decos.push(
        Decoration.replace({
          widget: new WikiLinkWidget(wl.target, display, exists),
        }).range(wl.from, wl.to)
      );
    }
  }

  return Decoration.set(decos, true);
}

export function livePreview(callbacks) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.callbacks = callbacks;
        this.decorations = buildDecorations(view, callbacks);
      }
      update(update) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(refreshPreviewEffect))
          )
        ) {
          this.decorations = buildDecorations(update.view, callbacks);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );
}

export function toggleTaskAt(view, pos) {
  const doc = view.state.doc;
  const line = doc.lineAt(Math.max(0, Math.min(pos, doc.length)));
  const m = TASK_LINE_RE.exec(line.text);
  if (!m) return;
  const markerStart = line.from + m[1].length + 1; // position of the space/x inside [ ]
  const next = m[3].toLowerCase() === 'x' ? ' ' : 'x';
  view.dispatch({
    changes: { from: markerStart, to: markerStart + 1, insert: next },
    userEvent: 'input.toggleTask',
  });
}

export { IMAGE_RE, WIKI_RE };
