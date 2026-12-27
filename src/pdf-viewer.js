// Embedded PDF viewer powered by PDF.js (lazy-loaded when a PDF is opened).
// Renders pages to a canvas so it works inside the system WebView without
// relying on native PDF plugins.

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

export class PdfViewer {
  constructor(host, { onOpenExternal }) {
    this.host = host;
    this.onOpenExternal = onOpenExternal;
    this.tabId = null;
    this.path = null;
    this.doc = null;
    this.pageNum = 1;
    this.pageCount = 0;
    this.scale = 1;
    this.fitWidth = true;
    this.renderToken = 0;
    this.renderTask = null;
    this.canvas = null;
    this.statusEl = null;
    this.pageLabel = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.loadingToken = 0;
    this.resizeObserver = null;
    this.resizeTimer = null;
  }

  async show(tab, bytesPromise) {
    if (this.tabId === tab.id && this.doc) return;
    this.close();
    this.tabId = tab.id;
    this.path = tab.path;
    this.buildShell(tab);
    this.setStatus('Loading PDF…');
    const loadToken = ++this.loadingToken;
    try {
      const [pdfjs, raw] = await Promise.all([loadPdfjs(), bytesPromise]);
      if (loadToken !== this.loadingToken) return;
      let data;
      if (raw instanceof Uint8Array) data = raw;
      else if (raw instanceof ArrayBuffer) data = new Uint8Array(raw);
      else if (ArrayBuffer.isView(raw)) data = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      else if (Array.isArray(raw)) data = Uint8Array.from(raw);
      else data = new Uint8Array(raw || []);
      const doc = await pdfjs.getDocument({ data }).promise;
      if (loadToken !== this.loadingToken) {
        doc.destroy();
        return;
      }
      this.doc = doc;
      this.pageCount = doc.numPages || 1;
      this.pageNum = 1;
      this.fitWidth = true;
      this.updateToolbar();
      await this.renderPage();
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
    this.prevBtn.className = 'icon-btn pdf-btn';
    this.prevBtn.textContent = '‹';
    this.prevBtn.title = 'Previous page';
    this.prevBtn.addEventListener('click', () => this.goToPage(this.pageNum - 1));
    this.pageLabel = document.createElement('span');
    this.pageLabel.className = 'pdf-page-label';
    this.pageLabel.textContent = '– / –';
    this.nextBtn = document.createElement('button');
    this.nextBtn.className = 'icon-btn pdf-btn';
    this.nextBtn.textContent = '›';
    this.nextBtn.title = 'Next page';
    this.nextBtn.addEventListener('click', () => this.goToPage(this.pageNum + 1));
    nav.append(this.prevBtn, this.pageLabel, this.nextBtn);

    const zoom = document.createElement('div');
    zoom.className = 'pdf-zoom';
    const zoomOut = document.createElement('button');
    zoomOut.className = 'icon-btn pdf-btn';
    zoomOut.textContent = '−';
    zoomOut.title = 'Zoom out';
    zoomOut.addEventListener('click', () => this.zoomBy(1 / 1.2));
    const zoomIn = document.createElement('button');
    zoomIn.className = 'icon-btn pdf-btn';
    zoomIn.textContent = '+';
    zoomIn.title = 'Zoom in';
    zoomIn.addEventListener('click', () => this.zoomBy(1.2));
    const fit = document.createElement('button');
    fit.className = 'tool-btn';
    fit.textContent = 'Fit width';
    fit.title = 'Fit page width to window';
    fit.addEventListener('click', () => {
      this.fitWidth = true;
      this.renderPage();
    });
    zoom.append(zoomOut, zoomIn, fit);

    const name = document.createElement('span');
    name.className = 'pdf-name';
    name.textContent = tab.path;
    name.title = tab.path;

    const external = document.createElement('button');
    external.className = 'tool-btn';
    external.textContent = 'Open externally';
    external.addEventListener('click', () => this.onOpenExternal?.(tab));

    bar.append(nav, zoom, name, external);

    const wrap = document.createElement('div');
    wrap.className = 'pdf-canvas-wrap';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'pdf-canvas';
    this.statusEl = document.createElement('div');
    this.statusEl.className = 'pdf-status';
    wrap.append(this.canvas, this.statusEl);
    host.append(bar, wrap);

    this.wrapEl = wrap;
    this.resizeObserver?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.doc || !this.fitWidth) return;
        clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          if (this.doc && this.fitWidth) this.renderPage();
        }, 100);
      });
      this.resizeObserver.observe(wrap);
    }
  }

  updateToolbar() {
    if (this.pageLabel) this.pageLabel.textContent = `${this.pageNum} / ${this.pageCount}`;
    if (this.prevBtn) this.prevBtn.disabled = this.pageNum <= 1;
    if (this.nextBtn) this.nextBtn.disabled = this.pageNum >= this.pageCount;
  }

  setStatus(text) {
    if (!this.statusEl) return;
    this.statusEl.textContent = text || '';
    this.statusEl.hidden = !text;
  }

  showError(err) {
    this.setStatus(`Could not display PDF: ${err}`);
    if (this.canvas) this.canvas.hidden = true;
  }

  async goToPage(n) {
    if (!this.doc) return;
    const next = Math.max(1, Math.min(this.pageCount, n));
    if (next === this.pageNum) return;
    this.pageNum = next;
    this.updateToolbar();
    await this.renderPage();
  }

  zoomBy(factor) {
    if (!this.doc) return;
    this.fitWidth = false;
    this.scale = Math.max(0.2, Math.min(5, this.scale * factor));
    this.renderPage();
  }

  async renderPage() {
    if (!this.doc || !this.canvas || !this.wrapEl) return;
    const token = ++this.renderToken;
    if (this.renderTask) {
      try { this.renderTask.cancel(); } catch (_) { /* ignore */ }
      this.renderTask = null;
    }
    try {
      this.setStatus('Rendering…');
      const page = await this.doc.getPage(this.pageNum);
      if (token !== this.renderToken) return;
      const baseViewport = page.getViewport({ scale: 1 });
      const availableWidth = Math.max(200, this.wrapEl.clientWidth - 36);
      let scale = this.scale;
      if (this.fitWidth) {
        scale = Math.max(0.2, Math.min(4, availableWidth / baseViewport.width));
        this.scale = scale;
      }
      const viewport = page.getViewport({ scale });
      const dpr = window.devicePixelRatio || 1;
      const canvas = this.canvas;
      canvas.hidden = false;
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;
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
      this.renderTask = task;
      await task.promise;
      if (token !== this.renderToken) return;
      this.renderTask = null;
      this.setStatus('');
    } catch (e) {
      if (token !== this.renderToken) return;
      if (e?.name === 'RenderingCancelledException') return;
      this.showError(e?.message || String(e));
    }
  }

  close() {
    this.loadingToken++;
    this.renderToken++;
    if (this.renderTask) {
      try { this.renderTask.cancel(); } catch (_) { /* ignore */ }
      this.renderTask = null;
    }
    clearTimeout(this.resizeTimer);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.doc) {
      try { this.doc.destroy(); } catch (_) { /* ignore */ }
      this.doc = null;
    }
    this.tabId = null;
    this.path = null;
    this.pageCount = 0;
    this.pageNum = 1;
    this.canvas = null;
    this.statusEl = null;
    this.pageLabel = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.wrapEl = null;
    if (this.host) this.host.innerHTML = '';
  }
}
