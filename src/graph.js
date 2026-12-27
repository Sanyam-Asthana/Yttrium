// Lightweight force-directed knowledge graph rendered on a canvas.
// No dependencies: nodes can be dragged, the canvas pans with a drag and
// zooms with the mouse wheel / trackpad pinch, and clicking a node opens note.

const FOLDER_PALETTE = [
  '#c2410c', '#0f766e', '#7c3aed', '#2563eb', '#be123c',
  '#a16207', '#0e7490', '#4d7c0f', '#9333ea', '#b45309',
];

function topFolder(path) {
  const idx = path.indexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

function truncate(str, max) {
  if (str.length <= max) return str;
  return str.slice(0, max - 1) + '…';
}

export class GraphView {
  constructor({ canvas, container, emptyEl, onOpenNode }) {
    this.canvas = canvas;
    this.container = container;
    this.emptyEl = emptyEl || null;
    this.onOpenNode = onOpenNode;
    this.ctx = canvas.getContext('2d');

    this.nodes = [];
    this.edges = [];
    this.nodeById = new Map();
    this.positions = new Map(); // id -> {x, y, vx, vy}
    this.adj = new Map();

    this.camera = { x: 0, y: 0, zoom: 1 };
    this.hasCamera = false;
    this.width = 0;
    this.height = 0;
    this.dpr = window.devicePixelRatio || 1;

    this.dragging = null;
    this.panning = null;
    this.hovered = null;
    this.visible = false;
    this.raf = null;
    this.alpha = 1;
    this.theme = this.readTheme();

    this._onPointerDown = (e) => this.handlePointerDown(e);
    this._onPointerMove = (e) => this.handlePointerMove(e);
    this._onPointerUp = (e) => this.handlePointerUp(e);
    this._onPointerLeave = () => { this.hovered = null; this.updateCursor(); };
    this._onWheel = (e) => this.handleWheel(e);
    this._onDblClick = (e) => this.handleDoubleClick(e);
    this._onResize = () => this.resize();

    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerUp);
    canvas.addEventListener('pointerleave', this._onPointerLeave);
    canvas.addEventListener('wheel', this._onWheel, { passive: false });
    canvas.addEventListener('dblclick', this._onDblClick);
    window.addEventListener('resize', this._onResize);
    this.resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(container);
    }
    this.resize();
  }

  readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const get = (name, fallback) => (cs.getPropertyValue(name) || '').trim() || fallback;
    const accent = get('--accent', '#c2410c');
    const borderStrong = get('--border-strong', '#cdc7ba');
    const paletteRaw = get('--graph-node-palette', '');
    const palette = paletteRaw
      .split(',')
      .map((color) => color.trim())
      .filter(Boolean);
    const edgeWidthRaw = parseFloat(get('--graph-edge-width', '1.25'));
    return {
      bg: get('--bg', '#fbfaf7'),
      panel: get('--bg-panel', '#f3f1eb'),
      elevated: get('--bg-elevated', '#ffffff'),
      fg: get('--fg', '#24221f'),
      muted: get('--fg-muted', '#757067'),
      faint: get('--fg-faint', '#a49e93'),
      border: get('--border', '#e2ded4'),
      borderStrong,
      accent,
      font: get('--font-family', 'sans-serif'),
      nodeColor: get('--graph-node-color', accent),
      nodePalette: palette.length ? palette : FOLDER_PALETTE,
      edgeColor: get('--graph-edge-color', borderStrong),
      edgeHighlight: get('--graph-edge-highlight-color', accent),
      edgeWidth: Number.isFinite(edgeWidthRaw) && edgeWidthRaw > 0 ? edgeWidthRaw : 1.25,
    };
  }

  refreshTheme() {
    this.theme = this.readTheme();
    this.updateNodeColors();
    this.draw();
  }

  setVisible(visible) {
    this.visible = visible;
    if (visible) {
      this.theme = this.readTheme();
      this.updateNodeColors();
      this.resize();
      this.startLoop();
    } else {
      this.stopLoop();
      this.dragging = null;
      this.panning = null;
    }
  }

  updateNodeColors() {
    if (!this.nodes.length) return;
    const folders = [];
    for (const n of this.nodes) {
      const folder = topFolder(n.folder || '');
      if (!folders.includes(folder)) folders.push(folder);
    }
    folders.sort();
    const palette =
      this.theme.nodePalette && this.theme.nodePalette.length
        ? this.theme.nodePalette
        : FOLDER_PALETTE;
    const fallbackColor = this.theme.nodeColor || palette[0];
    const folderColor = new Map();
    let paletteIndex = 0;
    for (const folder of folders) {
      if (!folder) {
        folderColor.set('', fallbackColor);
      } else {
        folderColor.set(folder, palette[paletteIndex % palette.length]);
        paletteIndex++;
      }
    }
    for (const n of this.nodes) {
      n.color = folderColor.get(topFolder(n.folder || '')) || fallbackColor;
    }
  }

  startLoop() {
    if (this.raf !== null) return;
    const tick = () => {
      if (!this.visible) {
        this.raf = null;
        return;
      }
      this.step();
      this.draw();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stopLoop() {
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf);
      this.raf = null;
    }
  }

  resize() {
    if (!this.container) return;
    // Use layout (unzoomed) CSS pixels. getBoundingClientRect() includes CSS
    // body zoom, which would double-scale the canvas and break pointer math.
    const w = Math.max(1, Math.floor(this.container.clientWidth || 1));
    const h = Math.max(1, Math.floor(this.container.clientHeight || 1));
    this.dpr = window.devicePixelRatio || 1;
    this.width = w;
    this.height = h;
    if (this.canvas.width !== Math.floor(w * this.dpr) || this.canvas.height !== Math.floor(h * this.dpr)) {
      this.canvas.width = Math.floor(w * this.dpr);
      this.canvas.height = Math.floor(h * this.dpr);
    }
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    if (this.visible) this.draw();
  }

  setData(data) {
    const rawNodes = data?.nodes || [];
    const rawEdges = data?.edges || [];
    const ids = new Set(rawNodes.map((n) => n.id));

    // Preserve positions for nodes that are still present.
    const nextPositions = new Map();
    const oldPositions = this.positions;

    const degree = new Map();
    const adj = new Map();
    for (const id of ids) adj.set(id, new Set());
    const edges = [];
    const seen = new Set();
    for (const e of rawEdges) {
      if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
      const key = `${e.source}\u0000${e.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: e.source, target: e.target });
      degree.set(e.source, (degree.get(e.source) || 0) + 1);
      degree.set(e.target, (degree.get(e.target) || 0) + 1);
      adj.get(e.source).add(e.target);
      adj.get(e.target).add(e.source);
    }

    const theme = this.readTheme();
    this.theme = theme;

    const count = rawNodes.length;
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const initialRadius = Math.max(90, Math.min(360, 42 * Math.sqrt(count)));

    const nodes = rawNodes.map((n, i) => {
      let pos = oldPositions.get(n.id);
      if (!pos) {
        const angle = i * goldenAngle;
        const r = initialRadius * Math.sqrt((i + 1) / Math.max(1, count));
        pos = { x: Math.cos(angle) * r, y: Math.sin(angle) * r, vx: 0, vy: 0 };
      }
      const newPos = { x: pos.x, y: pos.y, vx: pos.vx || 0, vy: pos.vy || 0 };
      nextPositions.set(n.id, newPos);
      const deg = degree.get(n.id) || 0;
      return {
        id: n.id,
        name: n.name || n.id,
        folder: n.folder || '',
        x: newPos.x,
        y: newPos.y,
        vx: newPos.vx,
        vy: newPos.vy,
        degree: deg,
        radius: 7 + Math.min(11, deg * 1.7),
        color: theme.nodeColor,
      };
    });

    // Give brand-new nodes a pull towards any already-positioned neighbour so
    // the layout stays stable when rescanned.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
      if (oldPositions.has(n.id)) continue;
      const neighbours = Array.from(adj.get(n.id) || []).map((id) => byId.get(id)).filter(Boolean);
      const known = neighbours.filter((m) => oldPositions.has(m.id));
      if (known.length) {
        n.x = known.reduce((s, m) => s + m.x, 0) / known.length + (Math.random() - 0.5) * 30;
        n.y = known.reduce((s, m) => s + m.y, 0) / known.length + (Math.random() - 0.5) * 30;
        const p = nextPositions.get(n.id);
        p.x = n.x;
        p.y = n.y;
      }
    }

    this.positions = nextPositions;
    this.nodes = nodes;
    this.edges = edges;
    this.nodeById = byId;
    this.adj = adj;
    this.degree = degree;
    this.updateNodeColors();
    this.alpha = 1;
    this.hovered = null;
    this.dragging = null;

    if (this.emptyEl) {
      this.emptyEl.hidden = nodes.length > 0;
    }

    if (nodes.length > 0 && (!this.hasCamera || !this.visible || oldPositions.size === 0)) {
      this.fitView();
    }
    if (this.visible) {
      this.startLoop();
      this.draw();
    }
  }

  fitView() {
    if (this.nodes.length === 0) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of this.nodes) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }
    const w = this.width || 800;
    const h = this.height || 600;
    const bw = Math.max(1, maxX - minX) + 180;
    const bh = Math.max(1, maxY - minY) + 140;
    const zoom = Math.max(0.25, Math.min(1.35, Math.min(w / bw, h / bh)));
    this.camera = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      zoom,
    };
    this.hasCamera = true;
  }

  relayout() {
    this.positions.clear();
    this.hasCamera = false;
    const oldNodes = this.nodes.map((n) => ({ id: n.id, name: n.name, folder: n.folder }));
    const oldEdges = this.edges.map((e) => ({ ...e }));
    this.setData({ nodes: oldNodes, edges: oldEdges });
  }

  resetView() {
    this.fitView();
    this.alpha = Math.max(this.alpha, 0.3);
    this.draw();
  }

  // -----------------------------------------------------------------------
  // Coordinate transforms
  // -----------------------------------------------------------------------

  worldToScreen(x, y) {
    return {
      x: (x - this.camera.x) * this.camera.zoom + this.width / 2,
      y: (y - this.camera.y) * this.camera.zoom + this.height / 2,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.width / 2) / this.camera.zoom + this.camera.x,
      y: (sy - this.height / 2) / this.camera.zoom + this.camera.y,
    };
  }

  pointerPos(e) {
    const rect = this.canvas.getBoundingClientRect();
    // Map viewport coordinates into the canvas' logical CSS coordinate space.
    // Using the rect size normalizes for interface zoom/transforms so hover and
    // drag hit-testing stay aligned with what is drawn.
    const rectW = rect.width || this.width || 1;
    const rectH = rect.height || this.height || 1;
    return {
      x: ((e.clientX - rect.left) / rectW) * this.width,
      y: ((e.clientY - rect.top) / rectH) * this.height,
    };
  }

  hitTest(sx, sy) {
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const n = this.nodes[i];
      const s = this.worldToScreen(n.x, n.y);
      const r = n.radius * this.camera.zoom + 5;
      const dx = sx - s.x;
      const dy = sy - s.y;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  }

  // -----------------------------------------------------------------------
  // Physics
  // -----------------------------------------------------------------------

  step() {
    if (this.nodes.length === 0) return;
    const dragging = this.dragging && this.dragging.node;
    if (this.alpha < 0.004 && !dragging) return;

    const nodes = this.nodes;
    const n = nodes.length;
    const repulsion = 5200;
    const springLength = 150;
    const springK = 0.018;
    const gravity = 0.012;
    const damping = dragging ? 0.82 : 0.86;

    // Cap forces for large graphs while keeping them interactive.
    const substeps = n > 220 ? 1 : 1;

    for (let s = 0; s < substeps; s++) {
      // Repulsion
      for (let i = 0; i < n; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < n; j++) {
          const b = nodes[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = (Math.random() - 0.5) * 2;
            dy = (Math.random() - 0.5) * 2;
            d2 = dx * dx + dy * dy + 0.01;
          }
          const d = Math.sqrt(d2);
          // Soften repulsion at long range so the graph doesn't explode.
          const force = Math.min(repulsion / (d2 + 40), 60) * this.alpha;
          const fx = (dx / d) * force;
          const fy = (dy / d) * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      // Springs
      for (const e of this.edges) {
        const a = this.nodeById.get(e.source);
        const b = this.nodeById.get(e.target);
        if (!a || !b) continue;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const force = (d - springLength) * springK * this.alpha;
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }

      // Gravity to center + velocity integration
      for (const node of nodes) {
        node.vx -= node.x * gravity * this.alpha;
        node.vy -= node.y * gravity * this.alpha;
        if (dragging === node) {
          node.vx = 0;
          node.vy = 0;
          node.x = this.dragging.x;
          node.y = this.dragging.y;
        } else {
          node.vx *= damping;
          node.vy *= damping;
          const maxSpeed = 24;
          const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
          if (speed > maxSpeed) {
            node.vx = (node.vx / speed) * maxSpeed;
            node.vy = (node.vy / speed) * maxSpeed;
          }
          node.x += node.vx;
          node.y += node.vy;
        }
        const p = this.positions.get(node.id);
        if (p) {
          p.x = node.x;
          p.y = node.y;
          p.vx = node.vx;
          p.vy = node.vy;
        }
      }

      if (!dragging) this.alpha *= 0.985;
    }
    this.alpha = Math.max(0, this.alpha);
  }

  // -----------------------------------------------------------------------
  // Interactions
  // -----------------------------------------------------------------------

  updateCursor(hit) {
    if (this.dragging) this.canvas.style.cursor = 'grabbing';
    else if (this.panning) this.canvas.style.cursor = 'grabbing';
    else if (hit) this.canvas.style.cursor = 'grab';
    else this.canvas.style.cursor = 'default';
  }

  handlePointerDown(e) {
    if (e.button !== 0) return;
    const p = this.pointerPos(e);
    const hit = this.hitTest(p.x, p.y);
    this.canvas.setPointerCapture?.(e.pointerId);
    if (hit) {
      const world = this.screenToWorld(p.x, p.y);
      this.dragging = {
        node: hit,
        offsetX: hit.x - world.x,
        offsetY: hit.y - world.y,
        x: hit.x,
        y: hit.y,
        startX: p.x,
        startY: p.y,
        moved: false,
      };
      this.panning = null;
      this.alpha = Math.max(this.alpha, 0.35);
    } else {
      this.dragging = null;
      this.panning = {
        startX: p.x,
        startY: p.y,
        camX: this.camera.x,
        camY: this.camera.y,
        moved: false,
      };
    }
    this.updateCursor(hit);
  }

  handlePointerMove(e) {
    const p = this.pointerPos(e);
    if (this.dragging) {
      const d = this.dragging;
      if (Math.hypot(p.x - d.startX, p.y - d.startY) > 3) d.moved = true;
      const world = this.screenToWorld(p.x, p.y);
      d.x = world.x + d.offsetX;
      d.y = world.y + d.offsetY;
      d.node.x = d.x;
      d.node.y = d.y;
      this.alpha = Math.max(this.alpha, 0.3);
      return;
    }
    if (this.panning) {
      const pan = this.panning;
      if (Math.hypot(p.x - pan.startX, p.y - pan.startY) > 3) pan.moved = true;
      this.camera.x = pan.camX - (p.x - pan.startX) / this.camera.zoom;
      this.camera.y = pan.camY - (p.y - pan.startY) / this.camera.zoom;
      return;
    }
    const hit = this.hitTest(p.x, p.y);
    if (hit !== this.hovered) {
      this.hovered = hit;
      this.updateCursor(hit);
    }
  }

  handlePointerUp(e) {
    const d = this.dragging;
    const pan = this.panning;
    this.dragging = null;
    this.panning = null;
    this.updateCursor(this.hovered);
    if (d && !d.moved) {
      this.onOpenNode?.(d.node.id);
    } else if (pan && pan.moved) {
      this.onUserMovedCamera?.();
    }
  }

  handleWheel(e) {
    e.preventDefault();
    const p = this.pointerPos(e);
    const before = this.screenToWorld(p.x, p.y);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const nextZoom = Math.max(0.15, Math.min(4, this.camera.zoom * factor));
    if (nextZoom === this.camera.zoom) return;
    this.camera.zoom = nextZoom;
    // Keep the world point under the cursor fixed.
    this.camera.x = before.x - (p.x - this.width / 2) / nextZoom;
    this.camera.y = before.y - (p.y - this.height / 2) / nextZoom;
    this.draw();
  }

  handleDoubleClick(e) {
    const p = this.pointerPos(e);
    if (!this.hitTest(p.x, p.y)) {
      this.resetView();
    }
  }

  // -----------------------------------------------------------------------
  // Drawing
  // -----------------------------------------------------------------------

  draw() {
    const ctx = this.ctx;
    if (!ctx) return;
    const { width, height, dpr, theme } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (this.nodes.length === 0) {
      // The HTML empty state overlay handles the message.
      return;
    }

    const hoveredId = this.hovered ? this.hovered.id : null;
    const neighbourIds = hoveredId ? this.adj.get(hoveredId) || new Set() : null;
    const edgeWidth = theme.edgeWidth || 1.25;
    const hoverEdgeWidth = edgeWidth * 1.6;

    // Edges
    for (const e of this.edges) {
      const a = this.nodeById.get(e.source);
      const b = this.nodeById.get(e.target);
      if (!a || !b) continue;
      const sa = this.worldToScreen(a.x, a.y);
      const sb = this.worldToScreen(b.x, b.y);
      const isHot = hoveredId && (e.source === hoveredId || e.target === hoveredId);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.strokeStyle = isHot ? theme.edgeHighlight : theme.edgeColor;
      ctx.globalAlpha = isHot ? 0.9 : hoveredId ? 0.35 : 0.7;
      ctx.lineWidth = isHot ? hoverEdgeWidth : edgeWidth;
      ctx.stroke();

      // Arrowhead near target node.
      const dx = sb.x - sa.x;
      const dy = sb.y - sa.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        const r = b.radius * this.camera.zoom + 2;
        const ux = dx / dist;
        const uy = dy / dist;
        const tipX = sb.x - ux * r;
        const tipY = sb.y - uy * r;
        const size =
          Math.max(4, (4 + edgeWidth * 1.5) * Math.min(1.3, this.camera.zoom));
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * size - uy * size * 0.55, tipY - uy * size + ux * size * 0.55);
        ctx.lineTo(tipX - ux * size + uy * size * 0.55, tipY - uy * size - ux * size * 0.55);
        ctx.closePath();
        ctx.fillStyle = isHot ? theme.edgeHighlight : theme.edgeColor;
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // Nodes
    for (const n of this.nodes) {
      const s = this.worldToScreen(n.x, n.y);
      const r = n.radius * this.camera.zoom;
      if (s.x < -r - 80 || s.x > width + r + 80 || s.y < -r - 40 || s.y > height + r + 40) continue;

      const isHovered = n.id === hoveredId;
      const isNeighbour = neighbourIds && neighbourIds.has(n.id);
      const dimmed = hoveredId && !isHovered && !isNeighbour;

      ctx.globalAlpha = dimmed ? 0.35 : 1;
      if (isHovered) {
        ctx.beginPath();
        ctx.arc(s.x, s.y, r + 4, 0, Math.PI * 2);
        ctx.fillStyle = theme.bg;
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.fill();
      ctx.lineWidth = isHovered ? 2 : 1.2;
      ctx.strokeStyle = isHovered ? theme.fg : theme.bg;
      ctx.globalAlpha = dimmed ? 0.35 : isHovered ? 1 : 0.85;
      ctx.stroke();

      // Label
      const showLabel = !dimmed || isNeighbour;
      if (showLabel) {
        ctx.globalAlpha = dimmed ? 0.55 : 1;
        ctx.font = `${isHovered ? '600 ' : ''}12px ${theme.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const label = truncate(n.name, 26);
        const ly = s.y + r + 5;
        ctx.lineWidth = 3;
        ctx.strokeStyle = theme.bg;
        ctx.lineJoin = 'round';
        ctx.strokeText(label, s.x, ly);
        ctx.fillStyle = isHovered ? theme.fg : theme.muted;
        ctx.fillText(label, s.x, ly);
      }
      ctx.globalAlpha = 1;
    }
  }

  destroy() {
    this.stopLoop();
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
    this.canvas.removeEventListener('wheel', this._onWheel);
    this.canvas.removeEventListener('dblclick', this._onDblClick);
    window.removeEventListener('resize', this._onResize);
    this.resizeObserver?.disconnect();
  }
}
