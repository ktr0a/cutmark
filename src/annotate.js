/* Cutmark — vector frame annotation overlay, toolbar, and full-res canvas renderer */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});

  const TOOLS = [
    {
      id: 'pen',
      label: 'Freehand pen',
      shortcut: 'P',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.8 3.2l3 3L7.2 15.8l-3.8.8.8-3.8 9.6-9.6z"/></svg>',
    },
    {
      id: 'arrow',
      label: 'Arrow',
      shortcut: 'A',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16L16 4"/><path d="M9 4h7v7"/></svg>',
    },
    {
      id: 'rect',
      label: 'Rectangle',
      shortcut: 'R',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3.5" y="4.5" width="13" height="11" rx="1"/></svg>',
    },
    {
      id: 'ellipse',
      label: 'Ellipse',
      shortcut: 'E',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="10" cy="10" rx="6.8" ry="5.2"/></svg>',
    },
    {
      id: 'text',
      label: 'Text callout',
      shortcut: 'T',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 5.5V4h11v1.5"/><path d="M10 4v12"/><path d="M7.5 16h5"/></svg>',
    },
  ];

  const COLORS = [
    { id: 'red', label: 'Red', css: '#ff453a' },
    { id: 'amber', label: 'Amber', css: '#ffd60a' },
    { id: 'teal', label: 'Teal', css: '#2eb8a6' },
    { id: 'green', label: 'Green', css: '#32d74b' },
    { id: 'white', label: 'White', css: '#ffffff' },
    { id: 'black', label: 'Black', css: '#111214' },
  ];

  const WIDTHS = [
    { id: 'thin', label: 'Fine', rel: 0.003, dot: 4 },
    { id: 'medium', label: 'Medium', rel: 0.006, dot: 7 },
    { id: 'thick', label: 'Bold', rel: 0.011, dot: 10 },
  ];

  const VALID_TOOLS = new Set(TOOLS.map((t) => t.id));
  const VALID_COLORS = new Map(COLORS.map((c) => [c.css.toLowerCase(), c.css]));
  const VALID_WIDTHS = WIDTHS.map((w) => w.rel);
  const TOOL_SHORTCUTS = new Map(TOOLS.map((t) => [t.shortcut.toLowerCase(), t.id]));
  const ANNOT_PREFS_KEY = 'cutmark_v1:annot_prefs';
  const MAX_PEN_POINTS = 220;

  function loadAnnotPrefs() {
    const prefs = {
      tool: 'arrow',
      color: COLORS[0].css,
      width: WIDTHS[1].rel,
    };
    try {
      if (typeof localStorage === 'undefined') return prefs;
      const raw = localStorage.getItem(ANNOT_PREFS_KEY);
      if (!raw) return prefs;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return prefs;
      if (typeof parsed.tool === 'string' && VALID_TOOLS.has(parsed.tool)) {
        prefs.tool = parsed.tool;
      }
      if (typeof parsed.color === 'string') {
        const matched = VALID_COLORS.get(parsed.color.trim().toLowerCase());
        if (matched) prefs.color = matched;
      }
      const wNum = Number(parsed.width);
      if (Number.isFinite(wNum)) {
        const matchedWidth = VALID_WIDTHS.find((w) => Math.abs(w - wNum) < 1e-6);
        if (matchedWidth !== undefined) prefs.width = matchedWidth;
      }
    } catch {
      // ignore storage or JSON errors
    }
    return prefs;
  }

  function saveAnnotPrefs(prefs) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(
        ANNOT_PREFS_KEY,
        JSON.stringify({
          tool: prefs.tool,
          color: prefs.color,
          width: prefs.width,
        }),
      );
    } catch {
      // ignore storage errors
    }
  }

  function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  function round4(v) {
    return Math.round(v * 10000) / 10000;
  }

  function textFontScale(relWidth) {
    const w = Number(relWidth);
    if (Number.isFinite(w)) {
      if (w <= 0.004) return 0.032;
      if (w >= 0.009) return 0.056;
    }
    return 0.042;
  }

  function cloneStroke(s) {
    const out = {
      tool: s.tool,
      color: s.color,
      width: s.width,
      points: Array.isArray(s.points) ? s.points.map((p) => [Number(p[0]), Number(p[1])]) : [],
    };
    if (s.tool === 'text') {
      out.text = typeof s.text === 'string' ? s.text : '';
    }
    return out;
  }

  function cloneStrokes(list) {
    if (!Array.isArray(list)) return [];
    return list.map(cloneStroke);
  }

  function perpDistance(pt, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
    const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
    return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
  }

  function rdp(points, eps) {
    if (points.length <= 2) return points;
    let maxDist = -1;
    let index = 0;
    const first = points[0];
    const last = points[points.length - 1];
    for (let i = 1; i < points.length - 1; i++) {
      const d = perpDistance(points[i], first, last);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > eps) {
      const left = rdp(points.slice(0, index + 1), eps);
      const right = rdp(points.slice(index), eps);
      return left.slice(0, -1).concat(right);
    }
    return [first, last];
  }

  function smoothAndThinPenPoints(rawPoints) {
    if (!rawPoints || rawPoints.length === 0) return [];
    if (rawPoints.length <= 2) {
      return rawPoints.map((p) => [round4(clamp01(p[0])), round4(clamp01(p[1]))]);
    }
    const smoothed = [rawPoints[0]];
    for (let i = 1; i < rawPoints.length - 1; i++) {
      const prev = rawPoints[i - 1];
      const curr = rawPoints[i];
      const next = rawPoints[i + 1];
      smoothed.push([
        0.25 * prev[0] + 0.5 * curr[0] + 0.25 * next[0],
        0.25 * prev[1] + 0.5 * curr[1] + 0.25 * next[1],
      ]);
    }
    smoothed.push(rawPoints[rawPoints.length - 1]);

    let eps = 0.0012;
    let result = rdp(smoothed, eps);
    let guard = 0;
    while (result.length > MAX_PEN_POINTS && guard < 18) {
      eps *= 1.45;
      result = rdp(smoothed, eps);
      guard++;
    }
    return result.map((p) => [round4(clamp01(p[0])), round4(clamp01(p[1]))]);
  }

  class Annotator {
    constructor(hostEl) {
      if (!hostEl) throw new Error('Annotator requires a host element');

      this._host = hostEl;
      this._host.style.pointerEvents = 'none';

      this._canvas = document.createElement('canvas');
      this._canvas.className = 'an-canvas';
      this._host.appendChild(this._canvas);
      this._ctx = this._canvas.getContext('2d');

      const prefs = loadAnnotPrefs();
      this._enabled = false;
      this._tool = prefs.tool;
      this._color = prefs.color;
      this._width = prefs.width;
      this._strokes = [];
      this._redoStack = [];
      this._activeStroke = null;
      this._pointerId = null;
      this._textInput = null;
      this._toolbar = null;
      this._cssW = 0;
      this._cssH = 0;
      this._dpr = 1;

      this.onchange = null;

      this._onPointerDown = this._handlePointerDown.bind(this);
      this._onPointerMove = this._handlePointerMove.bind(this);
      this._onPointerUp = this._handlePointerUp.bind(this);
      this._onPointerCancel = this._handlePointerCancel.bind(this);
      this._onKeyDown = this._handleKeyDown.bind(this);
      this._onResize = this._syncSize.bind(this);

      this._canvas.addEventListener('pointerdown', this._onPointerDown);
      this._canvas.addEventListener('pointermove', this._onPointerMove);
      this._canvas.addEventListener('pointerup', this._onPointerUp);
      this._canvas.addEventListener('pointercancel', this._onPointerCancel);
      window.addEventListener('keydown', this._onKeyDown);
      window.addEventListener('resize', this._onResize);

      if (typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(() => this._syncSize());
        this._ro.observe(this._host);
      } else {
        this._ro = null;
      }

      this._updateCanvasClasses();
      this._syncSize();
    }

    _savePrefs() {
      saveAnnotPrefs({
        tool: this._tool,
        color: this._color,
        width: this._width,
      });
    }

    setEnabled(on) {
      const next = Boolean(on);
      if (this._enabled === next) return;
      this._enabled = next;
      if (!next) {
        this._finishTextInput(true);
        this._cancelActiveStroke();
      }
      this._updateCanvasClasses();
      this._syncToolbar();
    }

    setTool(name) {
      if (!VALID_TOOLS.has(name)) return;
      if (this._tool !== name) {
        this._finishTextInput(true);
        this._cancelActiveStroke();
        this._tool = name;
        this._savePrefs();
        this._updateCanvasClasses();
        this._syncToolbar();
      }
    }

    setColor(css) {
      if (typeof css !== 'string' || !css.trim()) return;
      this._color = css.trim();
      this._savePrefs();
      if (this._textInput) {
        this._textInput.style.color = this._color;
      }
      this._syncToolbar();
    }

    setWidth(rel) {
      const v = Number(rel);
      if (!Number.isFinite(v) || v <= 0) return;
      this._width = v;
      this._savePrefs();
      if (this._textInput) {
        this._positionTextInput();
      }
      this._syncToolbar();
    }

    getStrokes() {
      return cloneStrokes(this._strokes);
    }

    setStrokes(strokes) {
      this._finishTextInput(false);
      this._cancelActiveStroke();
      this._strokes = cloneStrokes(strokes);
      this._redoStack = [];
      this._redraw();
      this._syncToolbar();
    }

    clear() {
      this._finishTextInput(false);
      this._cancelActiveStroke();
      if (this._strokes.length === 0) return;
      this._strokes = [];
      this._redoStack = [];
      this._redraw();
      this._syncToolbar();
      this._emitChange();
    }

    undo() {
      if (this._textInput) {
        this._finishTextInput(false);
        return;
      }
      if (this._strokes.length === 0) return;
      this._redoStack.push(this._strokes.pop());
      this._redraw();
      this._syncToolbar();
      this._emitChange();
    }

    redo() {
      if (this._redoStack.length === 0) return;
      this._strokes.push(this._redoStack.pop());
      this._redraw();
      this._syncToolbar();
      this._emitChange();
    }

    buildToolbar(containerEl) {
      if (!containerEl) return null;
      containerEl.innerHTML = '';

      const bar = document.createElement('div');
      bar.className = 'an-toolbar';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Frame drawing tools');

      const toolGroup = document.createElement('div');
      toolGroup.className = 'an-group';
      const toolButtons = new Map();
      for (const tool of TOOLS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-btn';
        btn.dataset.tool = tool.id;
        btn.title = `${tool.label} (${tool.shortcut})`;
        btn.setAttribute('aria-label', tool.label);
        btn.innerHTML = tool.svg;
        btn.addEventListener('click', () => this.setTool(tool.id));
        toolGroup.appendChild(btn);
        toolButtons.set(tool.id, btn);
      }
      bar.appendChild(toolGroup);
      bar.appendChild(this._makeSep());

      const preventBlur = (e) => e.preventDefault();

      const colorGroup = document.createElement('div');
      colorGroup.className = 'an-group';
      const colorButtons = new Map();
      for (const col of COLORS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-swatch';
        btn.dataset.color = col.css;
        btn.title = col.label;
        btn.setAttribute('aria-label', `Color ${col.label}`);
        const fill = document.createElement('span');
        fill.className = 'an-swatch-fill';
        fill.style.background = col.css;
        btn.appendChild(fill);
        btn.addEventListener('pointerdown', preventBlur);
        btn.addEventListener('mousedown', preventBlur);
        btn.addEventListener('click', () => this.setColor(col.css));
        colorGroup.appendChild(btn);
        colorButtons.set(col.css.toLowerCase(), btn);
      }
      bar.appendChild(colorGroup);
      bar.appendChild(this._makeSep());

      const widthGroup = document.createElement('div');
      widthGroup.className = 'an-group';
      const widthButtons = [];
      for (const w of WIDTHS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-btn an-width-btn';
        btn.dataset.width = String(w.rel);
        btn.title = `${w.label} stroke`;
        btn.setAttribute('aria-label', `${w.label} stroke`);
        const dot = document.createElement('span');
        dot.className = 'an-width-dot';
        dot.style.width = `${w.dot}px`;
        dot.style.height = `${w.dot}px`;
        btn.appendChild(dot);
        btn.addEventListener('pointerdown', preventBlur);
        btn.addEventListener('mousedown', preventBlur);
        btn.addEventListener('click', () => this.setWidth(w.rel));
        widthGroup.appendChild(btn);
        widthButtons.push({ rel: w.rel, btn });
      }
      bar.appendChild(widthGroup);
      bar.appendChild(this._makeSep());

      const actionGroup = document.createElement('div');
      actionGroup.className = 'an-group';

      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'an-btn an-action-btn';
      undoBtn.title = 'Undo (Ctrl+Z)';
      undoBtn.setAttribute('aria-label', 'Undo');
      undoBtn.innerHTML =
        '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 6L3.5 9.5 7 13"/><path d="M4 9.5h8a4.5 4.5 0 0 1 0 9h-2"/></svg>';
      undoBtn.addEventListener('pointerdown', preventBlur);
      undoBtn.addEventListener('mousedown', preventBlur);
      undoBtn.addEventListener('click', () => this.undo());
      actionGroup.appendChild(undoBtn);

      const redoBtn = document.createElement('button');
      redoBtn.type = 'button';
      redoBtn.className = 'an-btn an-action-btn';
      redoBtn.title = 'Redo (Ctrl+Y)';
      redoBtn.setAttribute('aria-label', 'Redo');
      redoBtn.innerHTML =
        '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13 6l3.5 3.5L13 13"/><path d="M16 9.5H8a4.5 4.5 0 0 0 0 9h2"/></svg>';
      redoBtn.addEventListener('pointerdown', preventBlur);
      redoBtn.addEventListener('mousedown', preventBlur);
      redoBtn.addEventListener('click', () => this.redo());
      actionGroup.appendChild(redoBtn);

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'an-btn an-action-btn an-danger';
      clearBtn.title = 'Clear drawing';
      clearBtn.setAttribute('aria-label', 'Clear drawing');
      clearBtn.innerHTML =
        '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6h11"/><path d="M8 6V4.5h4V6"/><path d="M6.5 6l.7 10h5.6l.7-10"/></svg>';
      clearBtn.addEventListener('pointerdown', preventBlur);
      clearBtn.addEventListener('mousedown', preventBlur);
      clearBtn.addEventListener('click', () => this.clear());
      actionGroup.appendChild(clearBtn);

      bar.appendChild(actionGroup);
      containerEl.appendChild(bar);

      this._toolbar = {
        root: bar,
        toolButtons,
        colorButtons,
        widthButtons,
        undoBtn,
        redoBtn,
        clearBtn,
      };
      this._syncToolbar();
      return bar;
    }

    static render(ctx, strokes, w, h) {
      if (!ctx || !Array.isArray(strokes) || w <= 0 || h <= 0) return;
      ctx.save();
      for (const stroke of strokes) {
        if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
        const tool = stroke.tool;
        const color = stroke.color || '#ff453a';
        const relWidth = Number(stroke.width) > 0 ? Number(stroke.width) : 0.006;
        const lw = Math.max(1.25, relWidth * h);

        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Subtle dark halo for visibility on bright video frames
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = Math.max(2, lw * 0.65);

        if (tool === 'pen') {
          const pts = stroke.points;
          if (pts.length === 1) {
            ctx.beginPath();
            ctx.arc(pts[0][0] * w, pts[0][1] * h, lw * 0.5, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
            for (let i = 1; i < pts.length; i++) {
              ctx.lineTo(pts[i][0] * w, pts[i][1] * h);
            }
            ctx.stroke();
          }
        } else if (tool === 'arrow') {
          const p0 = stroke.points[0];
          const p1 = stroke.points[stroke.points.length - 1];
          const x0 = p0[0] * w;
          const y0 = p0[1] * h;
          const x1 = p1[0] * w;
          const y1 = p1[1] * h;
          const dx = x1 - x0;
          const dy = y1 - y0;
          if (Math.hypot(dx, dy) >= 0.5) {
            const angle = Math.atan2(dy, dx);
            const headLen = Math.max(4 * lw, 0.022 * h);
            const spread = 0.5;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.moveTo(x1 - headLen * Math.cos(angle - spread), y1 - headLen * Math.sin(angle - spread));
            ctx.lineTo(x1, y1);
            ctx.lineTo(x1 - headLen * Math.cos(angle + spread), y1 - headLen * Math.sin(angle + spread));
            ctx.stroke();
          }
        } else if (tool === 'rect') {
          const p0 = stroke.points[0];
          const p1 = stroke.points[stroke.points.length - 1];
          const rx = Math.min(p0[0], p1[0]) * w;
          const ry = Math.min(p0[1], p1[1]) * h;
          const rw = Math.abs(p1[0] - p0[0]) * w;
          const rh = Math.abs(p1[1] - p0[1]) * h;
          if (rw >= 0.5 || rh >= 0.5) {
            ctx.strokeRect(rx, ry, rw, rh);
          }
        } else if (tool === 'ellipse') {
          const p0 = stroke.points[0];
          const p1 = stroke.points[stroke.points.length - 1];
          const cx = ((p0[0] + p1[0]) * 0.5) * w;
          const cy = ((p0[1] + p1[1]) * 0.5) * h;
          const rx = Math.abs(p1[0] - p0[0]) * 0.5 * w;
          const ry = Math.abs(p1[1] - p0[1]) * 0.5 * h;
          if (rx >= 0.5 || ry >= 0.5) {
            ctx.beginPath();
            ctx.ellipse(cx, cy, Math.max(0.5, rx), Math.max(0.5, ry), 0, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else if (tool === 'text') {
          const str = typeof stroke.text === 'string' ? stroke.text : '';
          if (str.length > 0) {
            const p0 = stroke.points[0];
            const pad = 4;
            const fontSize = Math.max(12, textFontScale(relWidth) * h);
            ctx.shadowBlur = 0;
            ctx.font = `600 ${fontSize}px "Bahnschrift", "DIN Alternate", system-ui, sans-serif`;
            ctx.textBaseline = 'top';
            ctx.textAlign = 'left';
            ctx.strokeStyle = 'rgba(10, 11, 13, 0.9)';
            ctx.lineWidth = Math.max(2.5, fontSize * 0.14);
            ctx.lineJoin = 'round';
            ctx.fillStyle = color;

            const lines = str.split('\n');
            const lineH = fontSize * 1.2;
            const maxAvailW = Math.max(1, w - pad * 2);
            let maxLineW = 0;
            if (typeof ctx.measureText === 'function') {
              for (let i = 0; i < lines.length; i++) {
                const metrics = ctx.measureText(lines[i]);
                if (metrics && Number.isFinite(metrics.width) && metrics.width > maxLineW) {
                  maxLineW = metrics.width;
                }
              }
            }
            const blockW = Math.min(maxLineW, maxAvailW);
            const blockH = lines.length * lineH;
            const maxX = Math.max(pad, w - pad - blockW);
            const maxY = Math.max(pad, h - pad - blockH);
            const x = Math.min(maxX, Math.max(pad, p0[0] * w));
            const y = Math.min(maxY, Math.max(pad, p0[1] * h));

            for (let i = 0; i < lines.length; i++) {
              const ly = y + i * lineH;
              if (maxLineW > maxAvailW) {
                ctx.strokeText(lines[i], x, ly, maxAvailW);
                ctx.fillText(lines[i], x, ly, maxAvailW);
              } else {
                ctx.strokeText(lines[i], x, ly);
                ctx.fillText(lines[i], x, ly);
              }
            }
          }
        }

        ctx.restore();
      }
      ctx.restore();
    }

    _makeSep() {
      const sep = document.createElement('span');
      sep.className = 'an-sep';
      sep.setAttribute('aria-hidden', 'true');
      return sep;
    }

    _updateCanvasClasses() {
      this._canvas.classList.toggle('an-enabled', this._enabled);
      this._canvas.classList.toggle('an-tool-text', this._tool === 'text');
    }

    _syncToolbar() {
      if (!this._toolbar) return;
      const { toolButtons, colorButtons, widthButtons, undoBtn, redoBtn, clearBtn } = this._toolbar;
      for (const [id, btn] of toolButtons) {
        const active = id === this._tool;
        btn.classList.toggle('an-btn-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      const currentCol = this._color.toLowerCase();
      for (const [css, btn] of colorButtons) {
        const active = css === currentCol;
        btn.classList.toggle('an-swatch-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (const item of widthButtons) {
        const active = Math.abs(item.rel - this._width) < 1e-6;
        item.btn.classList.toggle('an-btn-active', active);
        item.btn.setAttribute('aria-pressed', String(active));
      }
      const empty = this._strokes.length === 0;
      undoBtn.disabled = empty && !this._textInput;
      redoBtn.disabled = this._redoStack.length === 0;
      clearBtn.disabled = empty;
    }

    _syncSize() {
      const rect = this._host.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      if (w <= 0 || h <= 0) {
        this._cssW = 0;
        this._cssH = 0;
        return;
      }
      const pxW = Math.max(1, Math.round(w * dpr));
      const pxH = Math.max(1, Math.round(h * dpr));
      if (this._canvas.width !== pxW || this._canvas.height !== pxH) {
        this._canvas.width = pxW;
        this._canvas.height = pxH;
      }
      this._cssW = w;
      this._cssH = h;
      this._dpr = dpr;
      if (this._textInput) this._positionTextInput();
      this._redraw();
    }

    _redraw() {
      if (!this._ctx || this._cssW <= 0 || this._cssH <= 0) return;
      const ctx = this._ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
      ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
      Annotator.render(ctx, this._strokes, this._cssW, this._cssH);
      if (this._activeStroke) {
        Annotator.render(ctx, [this._activeStroke], this._cssW, this._cssH);
      }
    }

    _eventToNorm(e) {
      const rect = this._canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [0, 0];
      return [
        clamp01((e.clientX - rect.left) / rect.width),
        clamp01((e.clientY - rect.top) / rect.height),
      ];
    }

    _handlePointerDown(e) {
      if (!this._enabled) return;
      if (
        Cutmark.utils &&
        Cutmark.utils.isEditableElement &&
        Cutmark.utils.isEditableElement(document.activeElement) &&
        document.activeElement !== this._textInput
      ) {
        if (typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
      }
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (this._pointerId !== null) return;

      this._syncSize();
      const pt = this._eventToNorm(e);

      if (this._tool === 'text') {
        e.preventDefault();
        e.stopPropagation();
        this._finishTextInput(true);
        this._openTextInput(pt);
        return;
      }

      this._finishTextInput(true);
      e.preventDefault();
      this._pointerId = e.pointerId;
      try {
        this._canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      const startPt = [round4(pt[0]), round4(pt[1])];
      this._activeStroke = {
        tool: this._tool,
        color: this._color,
        width: this._width,
        points: this._tool === 'pen' ? [startPt] : [startPt, startPt],
      };
      this._redraw();
    }

    _handlePointerMove(e) {
      if (!this._activeStroke || e.pointerId !== this._pointerId) return;
      e.preventDefault();
      const pt = this._eventToNorm(e);
      if (this._activeStroke.tool === 'pen') {
        const pts = this._activeStroke.points;
        const last = pts[pts.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 0.002) {
          pts.push([round4(pt[0]), round4(pt[1])]);
          this._redraw();
        }
      } else {
        this._activeStroke.points[1] = [round4(pt[0]), round4(pt[1])];
        this._redraw();
      }
    }

    _handlePointerUp(e) {
      if (!this._activeStroke || e.pointerId !== this._pointerId) return;
      e.preventDefault();
      const pt = this._eventToNorm(e);
      const stroke = this._activeStroke;
      this._activeStroke = null;
      this._pointerId = null;
      try {
        if (this._canvas.hasPointerCapture(e.pointerId)) {
          this._canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }

      if (stroke.tool === 'pen') {
        const last = stroke.points[stroke.points.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 0.001) {
          stroke.points.push([round4(pt[0]), round4(pt[1])]);
        }
        stroke.points = smoothAndThinPenPoints(stroke.points);
        this._strokes.push(stroke);
        this._redoStack = [];
        this._redraw();
        this._syncToolbar();
        this._emitChange();
      } else {
        stroke.points[1] = [round4(pt[0]), round4(pt[1])];
        const dx = stroke.points[1][0] - stroke.points[0][0];
        const dy = stroke.points[1][1] - stroke.points[0][1];
        if (Math.hypot(dx, dy) >= 0.004) {
          this._strokes.push(stroke);
          this._redoStack = [];
          this._redraw();
          this._syncToolbar();
          this._emitChange();
        } else {
          this._redraw();
        }
      }
    }

    _handlePointerCancel(e) {
      if (e.pointerId !== this._pointerId) return;
      this._cancelActiveStroke();
    }

    _cancelActiveStroke() {
      this._activeStroke = null;
      this._pointerId = null;
      this._redraw();
    }

    _openTextInput(normPt) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'an-text-input';
      input.placeholder = 'Label text, press Enter';
      const rawNx = String(round4(clamp01(normPt[0])));
      const rawNy = String(round4(clamp01(normPt[1])));
      input.dataset.rawNx = rawNx;
      input.dataset.rawNy = rawNy;
      input.dataset.nx = rawNx;
      input.dataset.ny = rawNy;
      input.style.color = this._color;

      let finished = false;
      const finish = (commit) => {
        if (finished) return;
        finished = true;
        if (this._textInput === input) this._textInput = null;
        const value = input.value.trim();
        if (input.parentNode) input.parentNode.removeChild(input);
        if (commit && value.length > 0) {
          const nxRaw =
            input.dataset.rawNx !== undefined && input.dataset.rawNx !== ''
              ? input.dataset.rawNx
              : input.dataset.nx;
          const nyRaw =
            input.dataset.rawNy !== undefined && input.dataset.rawNy !== ''
              ? input.dataset.rawNy
              : input.dataset.ny;
          const nx = Number(nxRaw);
          const ny = Number(nyRaw);
          this._strokes.push({
            tool: 'text',
            color: this._color,
            width: this._width,
            points: [[round4(clamp01(nx)), round4(clamp01(ny))]],
            text: value,
          });
          this._redoStack = [];
          this._redraw();
          this._syncToolbar();
          this._emitChange();
        } else {
          this._syncToolbar();
        }
      };

      input._finish = finish;
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          finish(true);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('keyup', (ev) => ev.stopPropagation());
      input.addEventListener('keypress', (ev) => ev.stopPropagation());
      input.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      input.addEventListener('blur', () => finish(true));

      this._textInput = input;
      this._host.appendChild(input);
      this._positionTextInput();
      this._syncToolbar();
      requestAnimationFrame(() => {
        if (this._textInput === input) input.focus();
      });
    }

    _positionTextInput() {
      const input = this._textInput;
      if (!input || this._cssW <= 0 || this._cssH <= 0) return;
      const rawNx = Number(input.dataset.rawNx ?? input.dataset.nx);
      const rawNy = Number(input.dataset.rawNy ?? input.dataset.ny);
      const pad = 4;
      const fontSize = Math.round(Math.max(12, textFontScale(this._width) * this._cssH));
      const minBoxW = Math.min(110, Math.max(0, this._cssW - pad * 2));
      const maxLeft = Math.max(pad, this._cssW - minBoxW - pad);
      const left = Math.min(maxLeft, Math.max(pad, Math.round(rawNx * this._cssW)));
      const boxH = Math.ceil(fontSize * 1.2) + 6;
      const maxTop = Math.max(pad, this._cssH - boxH - pad);
      const top = Math.min(maxTop, Math.max(pad, Math.round(rawNy * this._cssH)));

      input.style.fontSize = `${fontSize}px`;
      input.style.left = `${left}px`;
      input.style.top = `${top}px`;
      input.style.maxWidth = `${Math.max(minBoxW, this._cssW - left - pad)}px`;

      input.dataset.nx = String(round4(clamp01(left / this._cssW)));
      input.dataset.ny = String(round4(clamp01(top / this._cssH)));
    }

    _commitTextInput() {
      this._finishTextInput(true);
    }

    _finishTextInput(commit) {
      if (this._textInput && typeof this._textInput._finish === 'function') {
        this._textInput._finish(commit);
      }
    }

    _handleKeyDown(e) {
      if (!this._enabled) return;
      if (document.querySelector('.modal-backdrop:not(.hidden)')) return;
      if (Cutmark.utils.isEditableElement(document.activeElement)) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          this.undo();
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          this.redo();
        }
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && typeof e.key === 'string' && e.key.length === 1) {
        const toolId = TOOL_SHORTCUTS.get(e.key.toLowerCase());
        if (toolId) {
          e.preventDefault();
          this.setTool(toolId);
        }
      }
    }

    _emitChange() {
      if (typeof this.onchange === 'function') {
        this.onchange(this.getStrokes());
      }
    }
  }

  Cutmark.Annotator = Annotator;
})(window);
