// Embedded PDF viewer powered by PDF.js (lazy-loaded when a PDF is opened).
// Supports single-page and continuous scrolling modes, selectable text layers,
// toolbar/pinch zooming, and per-tab view state restoration.

let pdfjsPromise = null;

async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import('pdfjs-dist');
      const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

const MIN_PDF_SCALE = 0.2;
const MAX_PDF_SCALE = 5;

function clampPdfScale(value) {
  return Math.max(MIN_PDF_SCALE, Math.min(MAX_PDF_SCALE, value));
}

export class PdfViewer {
  constructor(host, { onOpenExternal, onStateChange } = {}) {
    this.host = host;
    this.onOpenExternal = onOpenExternal;
    this.onStateChange = onStateChange;
    this.tabId = null;
    this.path = null;
    this.doc = null;
    this.pdfjs = null;
    this.pageNum = 1;
    this.pageCount = 0;
    this.scale = 1;
    this.fitWidth = true;
    this.mode = 'single';
    this.darkMode = false;
    this.renderToken = 0;
    this.renderTasks = new Set();
    this.textLayers = new Set();
    this.loadingToken = 0;
    this.canvas = null;
    this.statusEl = null;
    this.pageLabel = null;
    this.zoomLabel = null;
    this.darkBtn = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.modeBtns = { single: null, scroll: null };
    this.wrapEl = null;
    this.pagesEl = null;
    this.pageViews = [];
    this.resizeObserver = null;
    this.resizeTimer = null;
    this.pinchTimer = null;
    this.zoomTimer = null;
    this.gestureStartScale = 1;
    this.scrollRaf = 0;
    this.pendingScrollTop = 0;
    this.pendingScrollLeft = 0;
    this.touchPointers = new Map();
    this.touchPinch = null;
  }

  getState() {
    return {
      mode: this.mode,
      pageNum: this.pageNum,
      scale: this.scale,
      fitWidth: this.fitWidth,
      dark: this.darkMode,
      scrollTop: this.wrapEl ? this.wrapEl.scrollTop : 0,
      scrollLeft: this.wrapEl ? this.wrapEl.scrollLeft : 0,
    };
  }

  emitState() {
    if (this.tabId !== null && this.doc) {
      this.onStateChange?.(this.tabId, this.getState());
    }
  }

  flushState() {
    if (!this.doc) return;
    if (this.mode === 'scroll') this.updateCurrentPageFromScroll();
    this.emitState();
  }

  async show(tab, bytesPromise, initialState = null) {
    if (this.tabId === tab.id && this.doc) return;
    const saved = initialState && typeof initialState === 'object' ? { ...initialState } : null;
    this.close();
    this.tabId = tab.id;
    this.path = tab.path;
    this.mode = saved?.mode === 'scroll' ? 'scroll' : 'single';
    this.pageNum =
      Number.isFinite(saved?.pageNum) && saved.pageNum > 0 ? Math.floor(saved.pageNum) : 1;
    this.scale = clampPdfScale(Number.isFinite(saved?.scale) ? saved.scale : 1);
    this.fitWidth = saved ? saved.fitWidth !== false : true;
    this.darkMode = !!saved?.dark;
    this.pendingScrollTop = Number.isFinite(saved?.scrollTop)
      ? Math.max(0, saved.scrollTop)
      : 0;
    this.pendingScrollLeft = Number.isFinite(saved?.scrollLeft)
      ? Math.max(0, saved.scrollLeft)
      : 0;
    this.buildShell(tab);
    this.setStatus('Loading PDF…');
    const loadToken = ++this.loadingToken;
    try {
      const [pdfjs, raw] = await Promise.all([loadPdfjs(), bytesPromise]);
      if (loadToken !== this.loadingToken) return;
      let data;
      if (raw instanceof Uint8Array) data = raw;
      else if (raw instanceof ArrayBuffer) data = new Uint8Array(raw);
      else if (ArrayBuffer.isView(raw)) {
        data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      } else if (Array.isArray(raw)) data = Uint8Array.from(raw);
      else data = new Uint8Array(raw || []);
      const doc = await pdfjs.getDocument({ data }).promise;
      if (loadToken !== this.loadingToken) {
        doc.destroy();
        return;
      }
      this.pdfjs = pdfjs;
      this.doc = doc;
      this.pageCount = doc.numPages || 1;
      this.pageNum = Math.min(this.pageCount, Math.max(1, this.pageNum));
      this.updateToolbar();
      await this.renderView();
      if (loadToken !== this.loadingToken) return;
      this.emitState();
    } catch (e) {
      if (loadToken === this.loadingToken) {
        this.showError(e?.message || String(e));
      }
    }
  }

  buildShell(tab) {
    const host = this.host;
    host.innerHTML = '';
    const bar = document.createElement('div');
    bar.className = 'pdf-toolbar';

    const nav = document.createElement('div');
    nav.className = 'pdf-nav';
    this.prevBtn = document.createElement('button');
    this.prevBtn.type = 'button';
    this.prevBtn.className = 'icon-btn pdf-btn';
    this.prevBtn.textContent = '‹';
    this.prevBtn.title = 'Previous page';
    this.prevBtn.addEventListener('click', () => this.goToPage(this.pageNum - 1));
    this.pageLabel = document.createElement('span');
    this.pageLabel.className = 'pdf-page-label';
    this.pageLabel.textContent = '– / –';
    this.nextBtn = document.createElement('button');
    this.nextBtn.type = 'button';
    this.nextBtn.className = 'icon-btn pdf-btn';
    this.nextBtn.textContent = '›';
    this.nextBtn.title = 'Next page';
    this.nextBtn.addEventListener('click', () => this.goToPage(this.pageNum + 1));
    nav.append(this.prevBtn, this.pageLabel, this.nextBtn);

    const zoom = document.createElement('div');
    zoom.className = 'pdf-zoom';
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'icon-btn pdf-btn';
    zoomOut.textContent = '−';
    zoomOut.title = 'Zoom out';
    zoomOut.addEventListener('click', () => this.zoomBy(1 / 1.2));
    this.zoomLabel = document.createElement('span');
    this.zoomLabel.className = 'pdf-zoom-label';
    this.zoomLabel.textContent = '100%';
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'icon-btn pdf-btn';
    zoomIn.textContent = '+';
    zoomIn.title = 'Zoom in';
    zoomIn.addEventListener('click', () => this.zoomBy(1.2));
    const fit = document.createElement('button');
    fit.type = 'button';
    fit.className = 'tool-btn';
    fit.textContent = 'Fit width';
    fit.title = 'Fit page width to window';
    fit.addEventListener('click', () => {
      this.fitWidth = true;
      this.renderView({ preserveScroll: true }).then(() => this.emitState());
    });
    zoom.append(zoomOut, this.zoomLabel, zoomIn, fit);

    const viewMode = document.createElement('div');
    viewMode.className = 'pdf-view-mode';
    const singleBtn = document.createElement('button');
    singleBtn.type = 'button';
    singleBtn.className = 'tool-btn pdf-mode-btn';
    singleBtn.dataset.pdfMode = 'single';
    singleBtn.textContent = 'Single Page';
    singleBtn.title = 'Show one page at a time';
    singleBtn.addEventListener('click', () => this.setMode('single'));
    const scrollBtn = document.createElement('button');
    scrollBtn.type = 'button';
    scrollBtn.className = 'tool-btn pdf-mode-btn';
    scrollBtn.dataset.pdfMode = 'scroll';
    scrollBtn.textContent = 'Scrolling';
    scrollBtn.title = 'Scroll through all pages';
    scrollBtn.addEventListener('click', () => this.setMode('scroll'));
    this.modeBtns = { single: singleBtn, scroll: scrollBtn };
    viewMode.append(singleBtn, scrollBtn);

    this.darkBtn = document.createElement('button');
    this.darkBtn.type = 'button';
    this.darkBtn.className = 'tool-btn pdf-mode-btn pdf-dark-btn';
    this.darkBtn.textContent = 'Dark';
    this.darkBtn.title = 'Toggle dark PDF mode (flips black and white, keeps colours)';
    this.darkBtn.addEventListener('click', () => this.toggleDarkMode());

    const name = document.createElement('span');
    name.className = 'pdf-name';
    name.textContent = tab.path;
    name.title = tab.path;

    const external = document.createElement('button');
    external.type = 'button';
    external.className = 'tool-btn';
    external.textContent = 'Open externally';
    external.addEventListener('click', () => this.onOpenExternal?.(tab));

    bar.append(nav, zoom, viewMode, this.darkBtn, name, external);

    const wrap = document.createElement('div');
    wrap.className = 'pdf-canvas-wrap';
    const pages = document.createElement('div');
    pages.className = 'pdf-pages';
    this.statusEl = document.createElement('div');
    this.statusEl.className = 'pdf-status';
    wrap.append(pages, this.statusEl);
    host.append(bar, wrap);

    this.wrapEl = wrap;
    this.pagesEl = pages;
    this.canvas = null;
    this.updateDarkModeUI();

    wrap.addEventListener('scroll', () => this.handleScroll(), { passive: true });
    wrap.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey || !this.doc) return;
        e.preventDefault();
        const factor = Math.max(0.75, Math.min(1.35, Math.exp(-e.deltaY * 0.003)));
        if (!Number.isFinite(factor) || factor === 1) return;
        this.fitWidth = false;
        const next = clampPdfScale(this.scale * factor);
        if (next === this.scale) return;
        this.scale = next;
        this.updateToolbar();
        this.applyVisualScale(next);
        this.schedulePinchRender();
      },
      { passive: false }
    );
    wrap.addEventListener(
      'gesturestart',
      (e) => {
        if (!this.doc) return;
        e.preventDefault();
        this.gestureStartScale = this.scale;
      },
      { passive: false }
    );
    wrap.addEventListener(
      'gesturechange',
      (e) => {
        if (!this.doc) return;
        e.preventDefault();
        this.fitWidth = false;
        const next = clampPdfScale(this.gestureStartScale * (Number(e.scale) || 1));
        if (next === this.scale) return;
        this.scale = next;
        this.updateToolbar();
        this.applyVisualScale(next);
        this.schedulePinchRender();
      },
      { passive: false }
    );
    wrap.addEventListener(
      'gestureend',
      (e) => {
        if (!this.doc) return;
        e.preventDefault();
        this.finalizeZoom();
      },
      { passive: false }
    );
    wrap.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      this.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touchPointers.size === 2) {
        this.touchPinch = {
          dist: this.touchDistance() || 1,
          scale: this.scale,
        };
      }
    });
    wrap.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType !== 'touch' || !this.touchPointers.has(e.pointerId)) return;
        this.touchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.touchPointers.size === 2 && this.touchPinch) {
          if (e.cancelable) e.preventDefault();
          const factor = (this.touchDistance() || this.touchPinch.dist) / this.touchPinch.dist;
          this.fitWidth = false;
          const next = clampPdfScale(this.touchPinch.scale * factor);
          if (next === this.scale) return;
          this.scale = next;
          this.updateToolbar();
          this.applyVisualScale(next);
          this.schedulePinchRender();
        }
      },
      { passive: false }
    );
    const endTouch = (e) => {
      if (e.pointerType !== 'touch') return;
      this.touchPointers.delete(e.pointerId);
      if (this.touchPointers.size < 2 && this.touchPinch) {
        this.touchPinch = null;
        this.finalizeZoom();
      }
    };
    wrap.addEventListener('pointerup', endTouch);
    wrap.addEventListener('pointercancel', endTouch);

    this.resizeObserver?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.doc || !this.fitWidth) return;
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          if (this.doc && this.fitWidth) {
            this.renderView({ preserveScroll: true }).then(() => this.emitState());
          }
        }, 100);
      });
      this.resizeObserver.observe(wrap);
    }
  }

  touchDistance() {
    if (this.touchPointers.size < 2) return 0;
    const pts = Array.from(this.touchPointers.values());
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  // Smooth zoom: scale the already-rendered canvases/text layers with CSS
  // immediately, then re-render at the final resolution once the gesture stops.
  applyVisualScale(scale) {
    if (!this.wrapEl) return;
    const wrap = this.wrapEl;
    const oldCenterY = (wrap.scrollTop + wrap.clientHeight / 2) / Math.max(1, wrap.scrollHeight);
    const oldCenterX = (wrap.scrollLeft + wrap.clientWidth / 2) / Math.max(1, wrap.scrollWidth);
    for (const view of this.pageViews) {
      if (!view.scale || !view.viewport) continue;
      const ratio = scale / view.scale;
      const width = view.viewport.width * ratio;
      const height = view.viewport.height * ratio;
      view.canvas.style.width = `${width}px`;
      view.canvas.style.height = `${height}px`;
      view.textLayerEl.style.width = `${width}px`;
      view.textLayerEl.style.height = `${height}px`;
      view.pageEl.style.setProperty('--total-scale-factor', String(scale));
      view.textLayerEl.style.setProperty('--total-scale-factor', String(scale));
    }
    wrap.scrollTop = Math.max(0, oldCenterY * wrap.scrollHeight - wrap.clientHeight / 2);
    wrap.scrollLeft = Math.max(0, oldCenterX * wrap.scrollWidth - wrap.clientWidth / 2);
    if (this.mode === 'scroll') this.updateCurrentPageFromScroll();
    this.emitState();
  }

  schedulePinchRender() {
    this.scheduleZoomRender(180);
  }

  scheduleZoomRender(delay = 180) {
    clearTimeout(this.zoomTimer);
    this.zoomTimer = setTimeout(() => {
      this.zoomTimer = null;
      if (!this.doc) return;
      this.renderView({ preserveScroll: true }).then(() => this.emitState());
    }, delay);
  }

  finalizeZoom() {
    if (this.zoomTimer) {
      clearTimeout(this.zoomTimer);
      this.zoomTimer = null;
    }
    clearTimeout(this.pinchTimer);
    this.pinchTimer = null;
    if (!this.doc) return;
    this.renderView({ preserveScroll: true }).then(() => this.emitState());
  }

  toggleDarkMode() {
    if (!this.doc) return;
    this.darkMode = !this.darkMode;
    this.updateDarkModeUI();
    this.emitState();
  }

  updateDarkModeUI() {
    if (this.host) this.host.classList.toggle('pdf-dark-mode', !!this.darkMode);
    if (this.darkBtn) {
      this.darkBtn.classList.toggle('active', !!this.darkMode);
      this.darkBtn.setAttribute('aria-pressed', this.darkMode ? 'true' : 'false');
    }
  }

  updateToolbar() {
    if (this.pageLabel) this.pageLabel.textContent = `${this.pageNum} / ${this.pageCount}`;
    if (this.zoomLabel) this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`;
    if (this.prevBtn) this.prevBtn.disabled = this.pageNum <= 1;
    if (this.nextBtn) this.nextBtn.disabled = this.pageNum >= this.pageCount;
    for (const mode of ['single', 'scroll']) {
      const btn = this.modeBtns[mode];
      if (!btn) continue;
      const active = this.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  setStatus(text) {
    if (!this.statusEl) return;
    this.statusEl.textContent = text || '';
    this.statusEl.hidden = !text;
  }

  showError(err) {
    this.setStatus(`Could not display PDF: ${err}`);
    if (this.pagesEl) this.pagesEl.hidden = true;
    if (this.canvas) this.canvas.hidden = true;
  }

  availableWidth() {
    const width = this.wrapEl ? this.wrapEl.clientWidth : 0;
    return Math.max(200, width - 36);
  }

  async setMode(mode) {
    if (mode !== 'single' && mode !== 'scroll') return;
    if (!this.doc || this.mode === mode) return;
    const targetPage = this.pageNum;
    this.mode = mode;
    this.pendingScrollTop = 0;
    this.pendingScrollLeft = 0;
    this.updateToolbar();
    await this.renderView();
    if (mode === 'scroll') {
      this.pageNum = targetPage;
      this.updateToolbar();
      this.scrollToPage(targetPage);
    }
    this.emitState();
  }

  async goToPage(n) {
    if (!this.doc) return;
    const next = Math.max(1, Math.min(this.pageCount, n));
    if (this.mode === 'scroll') {
      this.pageNum = next;
      this.updateToolbar();
      this.scrollToPage(next);
      this.emitState();
      return;
    }
    if (next === this.pageNum) return;
    this.pageNum = next;
    this.updateToolbar();
    await this.renderView();
    this.emitState();
  }

  scrollToPage(n) {
    if (!this.wrapEl || this.mode !== 'scroll') return;
    const view = this.pageViews.find((v) => v.pageNum === n);
    if (!view) return;
    this.wrapEl.scrollTop = Math.max(0, view.pageEl.offsetTop - 18);
  }

  zoomBy(factor) {
    if (!this.doc) return;
    const next = clampPdfScale(this.scale * factor);
    if (next === this.scale) return;
    this.fitWidth = false;
    this.scale = next;
    this.updateToolbar();
    this.applyVisualScale(next);
    this.scheduleZoomRender(180);
  }

  cancelRenderWork() {
    for (const task of this.renderTasks) {
      try {
        task.cancel();
      } catch (_) {
        /* ignore */
      }
    }
    this.renderTasks.clear();
    for (const layer of this.textLayers) {
      try {
        layer.cancel();
      } catch (_) {
        /* ignore */
      }
    }
    this.textLayers.clear();
    for (const view of this.pageViews) {
      view.renderTask = null;
      view.textLayer = null;
    }
  }

  createPageView(pageNum, scale, page) {
    const viewport = page.getViewport({ scale });
    const dpr = window.devicePixelRatio || 1;
    const pageEl = document.createElement('div');
    pageEl.className = 'pdf-page';
    pageEl.dataset.page = String(pageNum);
    pageEl.style.setProperty('--total-scale-factor', String(scale));
    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    const textLayerEl = document.createElement('div');
    textLayerEl.className = 'textLayer';
    textLayerEl.style.setProperty('--total-scale-factor', String(scale));
    textLayerEl.style.setProperty('--scale-round-x', '1px');
    textLayerEl.style.setProperty('--scale-round-y', '1px');
    pageEl.append(canvas, textLayerEl);
    return {
      pageNum,
      pageEl,
      canvas,
      textLayerEl,
      page,
      scale,
      viewport,
      renderTask: null,
      textLayer: null,
    };
  }

  async renderPageView(view, page, token) {
    const viewport = page.getViewport({ scale: view.scale });
    view.viewport = viewport;
    const dpr = window.devicePixelRatio || 1;
    const canvas = view.canvas;
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    canvas.hidden = false;
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const task = page.render({
      canvasContext: ctx,
      canvas,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    view.renderTask = task;
    this.renderTasks.add(task);
    try {
      await task.promise;
    } finally {
      this.renderTasks.delete(task);
      if (view.renderTask === task) view.renderTask = null;
    }
    if (token !== this.renderToken) return;

    let textContent;
    try {
      textContent = await page.getTextContent();
    } catch (e) {
      if (token !== this.renderToken) return;
      throw e;
    }
    if (token !== this.renderToken) return;
    view.textLayerEl.innerHTML = '';
    view.textLayerEl.style.setProperty('--total-scale-factor', String(view.scale));
    const textLayer = new this.pdfjs.TextLayer({
      textContentSource: textContent,
      container: view.textLayerEl,
      viewport,
    });
    view.textLayerEl.style.width = `${Math.floor(viewport.width)}px`;
    view.textLayerEl.style.height = `${Math.floor(viewport.height)}px`;
    view.textLayer = textLayer;
    this.textLayers.add(textLayer);
    try {
      await textLayer.render();
    } catch (e) {
      if (
        token !== this.renderToken ||
        e?.name === 'AbortException' ||
        e?.name === 'RenderingCancelledException'
      ) {
        return;
      }
      throw e;
    } finally {
      this.textLayers.delete(textLayer);
      if (view.textLayer === textLayer) view.textLayer = null;
    }
  }

  async renderView({ preserveScroll = false } = {}) {
    if (!this.doc || !this.pagesEl || !this.wrapEl) return;
    if (this.zoomTimer) {
      clearTimeout(this.zoomTimer);
      this.zoomTimer = null;
    }
    const token = ++this.renderToken;
    this.cancelRenderWork();
    const prevScrollTop = preserveScroll ? this.wrapEl.scrollTop : this.pendingScrollTop;
    const prevScrollLeft = preserveScroll ? this.wrapEl.scrollLeft : this.pendingScrollLeft;
    this.pendingScrollTop = 0;
    this.pendingScrollLeft = 0;
    this.pageViews = [];
    this.pagesEl.innerHTML = '';
    this.pagesEl.hidden = false;
    this.canvas = null;
    this.setStatus('Rendering…');
    try {
      if (this.mode === 'single') {
        const page = await this.doc.getPage(this.pageNum);
        if (token !== this.renderToken) return;
        const base = page.getViewport({ scale: 1 });
        const scale = this.fitWidth
          ? clampPdfScale(this.availableWidth() / base.width)
          : clampPdfScale(this.scale);
        this.scale = scale;
        this.updateToolbar();
        const view = this.createPageView(this.pageNum, scale, page);
        this.pagesEl.appendChild(view.pageEl);
        this.pageViews.push(view);
        this.canvas = view.canvas;
        await this.renderPageView(view, page, token);
        if (token !== this.renderToken) return;
      } else {
        const pages = [];
        for (let n = 1; n <= this.pageCount; n++) {
          const page = await this.doc.getPage(n);
          if (token !== this.renderToken) return;
          pages.push(page);
        }
        const baseWidths = pages.map((page) => page.getViewport({ scale: 1 }).width);
        const maxWidth = Math.max(...baseWidths);
        const scale = this.fitWidth
          ? clampPdfScale(this.availableWidth() / maxWidth)
          : clampPdfScale(this.scale);
        this.scale = scale;
        this.updateToolbar();
        pages.forEach((page, idx) => {
          const view = this.createPageView(idx + 1, scale, page);
          this.pagesEl.appendChild(view.pageEl);
          this.pageViews.push(view);
        });
        if (this.pageViews.length) this.canvas = this.pageViews[0].canvas;
        if (prevScrollTop > 0 || prevScrollLeft > 0) {
          this.wrapEl.scrollTop = prevScrollTop;
          this.wrapEl.scrollLeft = prevScrollLeft;
        } else if (this.pageNum > 1) {
          const targetView = this.pageViews.find((v) => v.pageNum === this.pageNum);
          if (targetView) {
            this.wrapEl.scrollTop = Math.max(0, targetView.pageEl.offsetTop - 18);
          }
        }
        for (const view of this.pageViews) {
          if (token !== this.renderToken) return;
          await this.renderPageView(view, view.page, token);
        }
        if (token !== this.renderToken) return;
      }
      if (prevScrollTop > 0 || prevScrollLeft > 0) {
        this.wrapEl.scrollTop = prevScrollTop;
        this.wrapEl.scrollLeft = prevScrollLeft;
      }
      this.setStatus('');
      if (token !== this.renderToken) return;
      if (this.mode === 'scroll') this.updateCurrentPageFromScroll();
      this.emitState();
    } catch (e) {
      if (token !== this.renderToken) return;
      if (
        e?.name === 'RenderingCancelledException' ||
        e?.name === 'AbortException'
      ) {
        return;
      }
      this.showError(e?.message || String(e));
    }
  }

  handleScroll() {
    if (!this.doc || !this.wrapEl) return;
    if (this.scrollRaf) return;
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0;
      if (!this.doc || !this.wrapEl) return;
      if (this.mode === 'scroll') this.updateCurrentPageFromScroll();
      this.emitState();
    });
  }

  updateCurrentPageFromScroll() {
    if (this.mode !== 'scroll' || !this.wrapEl || !this.pageViews.length) return;
    const wrapRect = this.wrapEl.getBoundingClientRect();
    const anchor = wrapRect.top + Math.min(wrapRect.height * 0.3, 140);
    let current = this.pageViews[0].pageNum;
    for (const view of this.pageViews) {
      const rect = view.pageEl.getBoundingClientRect();
      if (rect.top <= anchor + 1) current = view.pageNum;
      else break;
    }
    if (current !== this.pageNum) {
      this.pageNum = current;
      this.updateToolbar();
    }
  }

  close() {
    this.loadingToken++;
    this.renderToken++;
    this.cancelRenderWork();
    if (this.scrollRaf) {
      cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = 0;
    }
    clearTimeout(this.resizeTimer);
    clearTimeout(this.pinchTimer);
    clearTimeout(this.zoomTimer);
    this.pinchTimer = null;
    this.zoomTimer = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.doc) {
      try {
        this.doc.destroy();
      } catch (_) {
        /* ignore */
      }
      this.doc = null;
    }
    this.pdfjs = null;
    this.tabId = null;
    this.path = null;
    this.pageCount = 0;
    this.pageNum = 1;
    this.scale = 1;
    this.fitWidth = true;
    this.mode = 'single';
    this.darkMode = false;
    if (this.host) this.host.classList.remove('pdf-dark-mode');
    this.canvas = null;
    this.statusEl = null;
    this.pageLabel = null;
    this.zoomLabel = null;
    this.darkBtn = null;
    this.darkBtn = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.modeBtns = { single: null, scroll: null };
    this.wrapEl = null;
    this.pagesEl = null;
    this.pageViews = [];
    this.pendingScrollTop = 0;
    this.pendingScrollLeft = 0;
    this.touchPointers.clear();
    this.touchPinch = null;
    if (this.host) this.host.innerHTML = '';
  }
}
