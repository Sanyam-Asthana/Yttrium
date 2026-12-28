// CodeMirror 6 “live preview” WYSIWYG styling for Markdown.
// Inactive lines hide markdown syntax and render formatting inline (chips for
// [[wikilinks]], checkboxes for tasks, images, etc.). The line containing the
// cursor shows raw Markdown so it stays comfortably editable.

import { ViewPlugin, Decoration, WidgetType, EditorView } from '@codemirror/view';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import { StateEffect, StateField } from '@codemirror/state';
import { LINK_FOLLOW_TIP } from './platform.js';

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
    span.title = LINK_FOLLOW_TIP;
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

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function splitTableRow(line) {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseMarkdownTable(raw) {
  const lines = String(raw || '').split('\n');
  if (lines.length < 2) return null;
  if (!lines[1].includes('|') && !/^\s*\|?\s*:?-+/.test(lines[1])) return null;
  const header = splitTableRow(lines[0]);
  const delimiters = splitTableRow(lines[1]);
  if (!delimiters.length || !delimiters.every((d) => /^:?-{1,}:?$/.test(d.trim()))) return null;
  const aligns = delimiters.map((d) => {
    const t = d.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return '';
  });
  const rows = lines.slice(2).filter((l) => l.trim()).map(splitTableRow);
  return { header, aligns, rows };
}

function renderCellHtml(text) {
  let s = escapeHtml(String(text || ''));
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\[\[([^\[\]]+)\]\]/g, (_, inner) => {
    const pipe = inner.indexOf('|');
    const targetRaw = pipe === -1 ? inner : inner.slice(0, pipe);
    const alias = pipe === -1 ? null : inner.slice(pipe + 1);
    const target = targetRaw.trim();
    const label = (alias || target.replace(/\.(md|markdown)$/i, '')).trim();
    return `<span class="cm-wikilink" data-wikilink-target="${target}" title="${LINK_FOLLOW_TIP}">${label}</span>`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const safe = /^\s*javascript:/i.test(url) ? '#' : url;
    return `<a href="#" class="cm-table-link" data-href="${safe}" title="${LINK_FOLLOW_TIP}">${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_])_([^_]+)_/g, '$1<em>$2</em>');
  return s;
}

const TABLE_MIN_COL_WIDTH = 48;
const TABLE_MIN_ROW_HEIGHT = 26;
// In-memory per-table sizing (markdown tables don't encode widths/heights).
// Keyed by raw Markdown so the size survives widget teardown and re-renders.
const tableSizes = new Map();

class TableWidget extends WidgetType {
  constructor(raw) {
    super();
    this.raw = raw;
  }
  eq(other) {
    return other.raw === this.raw;
  }
  toDOM() {
    const wrap = document.createElement('div');
    wrap.className = 'cm-table-widget';
    const data = parseMarkdownTable(this.raw);
    if (!data) {
      wrap.textContent = this.raw;
      return wrap;
    }
    const frame = document.createElement('div');
    frame.className = 'cm-table-frame';
    const table = document.createElement('table');
    const cols = [];
    const colgroup = document.createElement('colgroup');
    for (let i = 0; i < data.header.length; i++) {
      const col = document.createElement('col');
      colgroup.appendChild(col);
      cols.push(col);
    }
    table.appendChild(colgroup);

    const rowEls = [];
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    data.header.forEach((cell, idx) => {
      const th = document.createElement('th');
      const align = data.aligns[idx] || '';
      if (align) th.setAttribute('data-align', align);
      th.innerHTML = renderCellHtml(cell) || '&nbsp;';
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    rowEls.push(headRow);

    if (data.rows.length) {
      const tbody = document.createElement('tbody');
      data.rows.forEach((row) => {
        const tr = document.createElement('tr');
        for (let idx = 0; idx < data.header.length; idx++) {
          const td = document.createElement('td');
          const align = data.aligns[idx] || '';
          if (align) td.setAttribute('data-align', align);
          td.innerHTML = renderCellHtml(row[idx] || '') || '&nbsp;';
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
        rowEls.push(tr);
      });
      table.appendChild(tbody);
    }

    const applyStoredSizes = () => {
      const stored = tableSizes.get(this.raw);
      if (!stored) return;
      if (stored.widths && stored.widths.length === cols.length) {
        table.style.tableLayout = 'fixed';
        let total = 0;
        cols.forEach((col, i) => {
          const width = Math.max(TABLE_MIN_COL_WIDTH, Number(stored.widths[i]) || 0);
          col.style.width = `${width}px`;
          total += width;
        });
        if (total > 0) {
          table.style.width = `${total}px`;
          frame.style.width = `${total}px`;
        }
      }
      if (stored.heights) {
        rowEls.forEach((row, i) => {
          const height = Number(stored.heights[i]);
          if (height > 0) {
            row.style.height = `${Math.max(TABLE_MIN_ROW_HEIGHT, height)}px`;
          }
        });
      }
    };
    applyStoredSizes();
    frame.appendChild(table);

    const vHandles = [];
    for (let i = 0; i <= cols.length; i++) {
      const handle = document.createElement('div');
      handle.className = 'cm-table-resize-handle cm-table-resize-v';
      handle.dataset.axis = 'col';
      handle.dataset.boundary = String(i);
      handle.setAttribute('aria-hidden', 'true');
      frame.appendChild(handle);
      vHandles.push(handle);
    }
    const hHandles = [];
    for (let i = 0; i <= rowEls.length; i++) {
      const handle = document.createElement('div');
      handle.className = 'cm-table-resize-handle cm-table-resize-row';
      handle.dataset.axis = 'row';
      handle.dataset.boundary = String(i);
      handle.setAttribute('aria-hidden', 'true');
      frame.appendChild(handle);
      hHandles.push(handle);
    }
    wrap.appendChild(frame);

    // getBoundingClientRect() includes CSS interface zoom, while handle
    // left/top/width/height live in the frame's unscaled local CSS pixels.
    const getZoomScale = () => {
      const frameRect = frame.getBoundingClientRect();
      return {
        x: frame.offsetWidth ? frameRect.width / frame.offsetWidth : 1,
        y: frame.offsetHeight ? frameRect.height / frame.offsetHeight : 1,
      };
    };

    const layout = () => {
      if (!frame.isConnected) return;
      const frameRect = frame.getBoundingClientRect();
      const tableRect = table.getBoundingClientRect();
      if (!frameRect.width || !tableRect.width) return;
      const zoom = getZoomScale();
      const top = (tableRect.top - frameRect.top) / zoom.y;
      const height = tableRect.height / zoom.y;
      const left = (tableRect.left - frameRect.left) / zoom.x;
      const width = tableRect.width / zoom.x;

      const colBounds = [];
      const headCells = headRow.children;
      if (headCells.length) {
        colBounds.push(
          (headCells[0].getBoundingClientRect().left - frameRect.left) / zoom.x
        );
        for (let i = 1; i < headCells.length; i++) {
          colBounds.push(
            (headCells[i - 1].getBoundingClientRect().right - frameRect.left) / zoom.x
          );
        }
        colBounds.push(
          (headCells[headCells.length - 1].getBoundingClientRect().right - frameRect.left) /
            zoom.x
        );
      }
      vHandles.forEach((handle, i) => {
        const x = colBounds[i] ?? (i === 0 ? left : left + width);
        handle.style.left = `${x}px`;
        handle.style.top = `${top}px`;
        handle.style.height = `${height}px`;
      });

      const rowBounds = [];
      if (rowEls.length) {
        rowBounds.push(
          (rowEls[0].getBoundingClientRect().top - frameRect.top) / zoom.y
        );
        for (let i = 1; i < rowEls.length; i++) {
          rowBounds.push(
            (rowEls[i - 1].getBoundingClientRect().bottom - frameRect.top) / zoom.y
          );
        }
        rowBounds.push(
          (rowEls[rowEls.length - 1].getBoundingClientRect().bottom - frameRect.top) /
            zoom.y
        );
      }
      hHandles.forEach((handle, i) => {
        const y = rowBounds[i] ?? (i === 0 ? top : top + height);
        handle.style.top = `${y}px`;
        handle.style.left = `${left}px`;
        handle.style.width = `${width}px`;
      });
    };

    let rafId = 0;
    const scheduleLayout = () => {
      if (typeof requestAnimationFrame !== 'function') {
        layout();
        return;
      }
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        layout();
      });
    };

    const beginResize = (downEvent, axis, boundary) => {
      downEvent.preventDefault();
      downEvent.stopPropagation();
      const handle = downEvent.currentTarget;
      handle.classList.add('dragging');
      const startX = downEvent.clientX;
      const startY = downEvent.clientY;
      const prevUserSelect = document.body.style.userSelect;
      const prevCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = axis === 'col' ? 'col-resize' : 'row-resize';
      const isCol = axis === 'col';
      const idx = boundary === 0 ? 0 : boundary - 1;
      const factor = boundary === 0 ? -1 : 1;
      const zoom = getZoomScale();
      const axisZoom = isCol ? zoom.x : zoom.y;
      let values;
      let startValue;
      if (isCol) {
        values = Array.from(headRow.children).map(
          (cell) => cell.getBoundingClientRect().width / zoom.x
        );
        startValue = values[idx] || 100;
        table.style.tableLayout = 'fixed';
        let total = 0;
        values.forEach((width, i) => {
          cols[i].style.width = `${width}px`;
          total += width;
        });
        table.style.width = `${total}px`;
        frame.style.width = `${total}px`;
      } else {
        values = rowEls.map((row) => row.getBoundingClientRect().height / zoom.y);
        startValue = values[idx] || TABLE_MIN_ROW_HEIGHT;
      }
      layout();

      const onMove = (ev) => {
        const delta = (isCol ? ev.clientX - startX : ev.clientY - startY) / axisZoom;
        const min = isCol ? TABLE_MIN_COL_WIDTH : TABLE_MIN_ROW_HEIGHT;
        const next = Math.max(min, startValue + factor * delta);
        values[idx] = next;
        if (isCol) {
          cols[idx].style.width = `${next}px`;
          const total = values.reduce((a, b) => a + b, 0);
          table.style.width = `${total}px`;
          frame.style.width = `${total}px`;
        } else {
          rowEls[idx].style.height = `${next}px`;
        }
        const stored = tableSizes.get(this.raw) || {};
        if (isCol) stored.widths = values.slice();
        else stored.heights = values.slice();
        tableSizes.set(this.raw, stored);
        layout();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        handle.classList.remove('dragging');
        document.body.style.userSelect = prevUserSelect;
        document.body.style.cursor = prevCursor;
        layout();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };

    vHandles.forEach((handle, i) =>
      handle.addEventListener('mousedown', (e) => beginResize(e, 'col', i))
    );
    hHandles.forEach((handle, i) =>
      handle.addEventListener('mousedown', (e) => beginResize(e, 'row', i))
    );
    scheduleLayout();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (!frame.isConnected) {
          observer.disconnect();
          return;
        }
        scheduleLayout();
      });
      observer.observe(table);
    }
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
                  title: LINK_FOLLOW_TIP,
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
                    title: LINK_FOLLOW_TIP,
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

          case 'Table':
            // Rendered as a block widget by tableField (block decorations are
            // not allowed from ViewPlugins). Skip children either way.
            return false;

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
            title: LINK_FOLLOW_TIP,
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

function buildTableDecorations(state) {
  const { doc } = state;
  const decos = [];
  const activeLines = new Set();
  for (const r of state.selection.ranges) {
    const fromLine = doc.lineAt(r.from).number;
    const toLine = doc.lineAt(r.to).number;
    const capped = Math.min(toLine, fromLine + 400);
    for (let l = fromLine; l <= capped; l++) activeLines.add(l);
  }
  const tree = ensureSyntaxTree(state, doc.length, 250) || syntaxTree(state);
  tree.iterate({
    enter(ref) {
      if (ref.name !== 'Table') return;
      const startLine = doc.lineAt(ref.from);
      const endLine = doc.lineAt(Math.max(ref.from, ref.to - 1));
      let tableActive = false;
      for (let l = startLine.number; l <= endLine.number; l++) {
        if (activeLines.has(l)) {
          tableActive = true;
          break;
        }
      }
      if (tableActive) {
        // While editing a table, show its raw Markdown source.
        for (let l = startLine.number; l <= endLine.number; l++) {
          decos.push(Decoration.line({ class: 'cm-table-line' }).range(doc.line(l).from));
        }
      } else {
        const raw = doc.sliceString(startLine.from, endLine.to);
        if (parseMarkdownTable(raw)) {
          const rangeTo =
            endLine.to < doc.length && doc.sliceString(endLine.to, endLine.to + 1) === '\n'
              ? endLine.to + 1
              : endLine.to;
          decos.push(
            Decoration.replace({
              widget: new TableWidget(raw),
              block: true,
            }).range(startLine.from, rangeTo)
          );
        }
      }
      return false;
    },
  });
  return Decoration.set(decos, true);
}

// Block replacements (the rendered table) must come from a StateField, not a
// ViewPlugin. Rebuild when the document, selection, or preview refresh changes.
const tableField = StateField.define({
  create(state) {
    return buildTableDecorations(state);
  },
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      tr.effects.some((e) => e.is(refreshPreviewEffect))
    ) {
      return buildTableDecorations(tr.state);
    }
    return value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function livePreview(callbacks) {
  const plugin = ViewPlugin.fromClass(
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
  return [plugin, tableField];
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
