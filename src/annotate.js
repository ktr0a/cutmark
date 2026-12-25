/* Cutmark — vector frame annotation overlay, toolbar, and full-res canvas renderer */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});

  const TOOLS = [
    {
      id: 'select',
      label: 'Select / Move',
      shortcut: 'V',
      key: 'v',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3.5l10.5 6.8-4.7 1.1-2.5 4.4L5 3.5z"/></svg>',
    },
    {
      id: 'pen',
      label: 'Freehand pen',
      shortcut: 'P',
      key: 'p',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.8 3.2l3 3L7.2 15.8l-3.8.8.8-3.8 9.6-9.6z"/></svg>',
    },
    {
      id: 'arrow',
      label: 'Arrow',
      shortcut: 'A',
      key: 'a',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16L16 4"/><path d="M9 4h7v7"/></svg>',
    },
    {
      id: 'rect',
      label: 'Rectangle',
      shortcut: 'R',
      key: 'r',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3.5" y="4.5" width="13" height="11" rx="1"/></svg>',
    },
    {
      id: 'ellipse',
      label: 'Ellipse',
      shortcut: 'E',
      key: 'e',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7"><ellipse cx="10" cy="10" rx="6.8" ry="5.2"/></svg>',
    },
    {
      id: 'blur',
      label: 'Blur / redact',
      shortcut: 'B',
      key: 'b',
      svg: '<svg viewBox="0 0 20 20" fill="currentColor"><rect x="3.5" y="3.5" width="3.6" height="3.6" rx="0.6" opacity="0.95"/><rect x="8.2" y="3.5" width="3.6" height="3.6" rx="0.6" opacity="0.4"/><rect x="12.9" y="3.5" width="3.6" height="3.6" rx="0.6" opacity="0.85"/><rect x="3.5" y="8.2" width="3.6" height="3.6" rx="0.6" opacity="0.45"/><rect x="8.2" y="8.2" width="3.6" height="3.6" rx="0.6" opacity="0.95"/><rect x="12.9" y="8.2" width="3.6" height="3.6" rx="0.6" opacity="0.35"/><rect x="3.5" y="12.9" width="3.6" height="3.6" rx="0.6" opacity="0.8"/><rect x="8.2" y="12.9" width="3.6" height="3.6" rx="0.6" opacity="0.4"/><rect x="12.9" y="12.9" width="3.6" height="3.6" rx="0.6" opacity="0.95"/></svg>',
    },
    {
      id: 'text',
      label: 'Text callout',
      shortcut: 'T',
      key: 't',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 5.5V4h11v1.5"/><path d="M10 4v12"/><path d="M7.5 16h5"/></svg>',
    },
    {
      id: 'pin',
      label: 'Numbered pin',
      shortcut: 'N',
      key: 'n',
      svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="6.8"/><path d="M9.1 7.6L10.3 6.7v6.6"/><path d="M8.6 13.3h3.2"/></svg>',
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
    {
      id: 'thin',
      label: 'Thin',
      blurLabel: 'Fine mosaic',
      blurPill: 'Fine',
      blurSvg:
        '<svg class="an-blur-pill-icon" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">' +
        '<rect x="1" y="1" width="2.4" height="2.4" rx="0.4" opacity="0.95"/>' +
        '<rect x="4.8" y="1" width="2.4" height="2.4" rx="0.4" opacity="0.38"/>' +
        '<rect x="8.6" y="1" width="2.4" height="2.4" rx="0.4" opacity="0.85"/>' +
        '<rect x="1" y="4.8" width="2.4" height="2.4" rx="0.4" opacity="0.42"/>' +
        '<rect x="4.8" y="4.8" width="2.4" height="2.4" rx="0.4" opacity="0.95"/>' +
        '<rect x="8.6" y="4.8" width="2.4" height="2.4" rx="0.4" opacity="0.35"/>' +
        '<rect x="1" y="8.6" width="2.4" height="2.4" rx="0.4" opacity="0.82"/>' +
        '<rect x="4.8" y="8.6" width="2.4" height="2.4" rx="0.4" opacity="0.4"/>' +
        '<rect x="8.6" y="8.6" width="2.4" height="2.4" rx="0.4" opacity="0.95"/>' +
        '</svg>',
      rel: 0.003,
      dot: 4,
    },
    {
      id: 'medium',
      label: 'Medium',
      blurLabel: 'Coarse mosaic',
      blurPill: 'Coarse',
      blurSvg:
        '<svg class="an-blur-pill-icon" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">' +
        '<rect x="1" y="1" width="4.5" height="4.5" rx="0.6" opacity="0.95"/>' +
        '<rect x="6.5" y="1" width="4.5" height="4.5" rx="0.6" opacity="0.38"/>' +
        '<rect x="1" y="6.5" width="4.5" height="4.5" rx="0.6" opacity="0.42"/>' +
        '<rect x="6.5" y="6.5" width="4.5" height="4.5" rx="0.6" opacity="0.95"/>' +
        '</svg>',
      rel: 0.006,
      dot: 7,
    },
    {
      id: 'thick',
      label: 'Thick',
      blurLabel: 'Solid blackout',
      blurPill: 'Blackout',
      blurSvg:
        '<svg class="an-blur-pill-icon" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">' +
        '<rect x="1" y="1" width="10" height="10" rx="2"/>' +
        '</svg>',
      rel: 0.011,
      dot: 10,
    },
  ];

  const VALID_BLUR_STYLES = new Set(['fine', 'coarse', 'blackout']);
  const VALID_TOOLS = new Set(TOOLS.map((t) => t.id));
  const VALID_COLORS = new Map(COLORS.map((c) => [c.css.toLowerCase(), c.css]));
  const VALID_WIDTHS = WIDTHS.map((w) => w.rel);
  const TOOL_SHORTCUTS = new Map(TOOLS.map((t) => [(t.key || t.shortcut).toLowerCase(), t.id]));
  const ANNOT_PREFS_KEY = 'cutmark_v1:annot_prefs';
  const MAX_PEN_POINTS = 220;
  const MAX_UNDO_DEPTH = 100;

  function normalizeBlurStyle(style) {
    if (typeof style === 'string') {
      const s = style.trim().toLowerCase();
      if (VALID_BLUR_STYLES.has(s)) return s;
    }
    return 'coarse';
  }

  function widthRelToBlurStyle(rel) {
    const v = Number(rel);
    if (Number.isFinite(v)) {
      if (v <= 0.004) return 'fine';
      if (v >= 0.009) return 'blackout';
    }
    return 'coarse';
  }

  function blurStyleToWidthRel(style) {
    const s = normalizeBlurStyle(style);
    if (s === 'fine') return WIDTHS[0].rel;
    if (s === 'blackout') return WIDTHS[2].rel;
    return WIDTHS[1].rel;
  }

  function loadAnnotPrefs() {
    const prefs = {
      tool: 'arrow',
      color: COLORS[0].css,
      width: WIDTHS[1].rel,
      blurStyle: 'coarse',
    };
    try {
      if (typeof localStorage === 'undefined') return prefs;
      const raw = localStorage.getItem(ANNOT_PREFS_KEY);
      if (!raw) return prefs;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return prefs;
      if (typeof parsed.tool === 'string' && VALID_TOOLS.has(parsed.tool) && parsed.tool !== 'select') {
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
      if (typeof parsed.blurStyle === 'string' && VALID_BLUR_STYLES.has(parsed.blurStyle.trim().toLowerCase())) {
        prefs.blurStyle = parsed.blurStyle.trim().toLowerCase();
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
          blurStyle: normalizeBlurStyle(prefs.blurStyle),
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

  function pinRadiusFor(w, h) {
    return Math.max(11, Math.min(w, h) * 0.022);
  }

  function getPinCenter(stroke, w, h) {
    const p0 = stroke.points[0];
    const r = pinRadiusFor(w, h);
    const pad = r + 2;
    const minX = Math.min(pad, w * 0.5);
    const maxX = Math.max(minX, w - pad);
    const minY = Math.min(pad, h * 0.5);
    const maxY = Math.max(minY, h - pad);
    return {
      cx: Math.min(maxX, Math.max(minX, p0[0] * w)),
      cy: Math.min(maxY, Math.max(minY, p0[1] * h)),
      r,
    };
  }

  function isLightColor(css) {
    if (typeof css !== 'string') return false;
    const s = css.trim().toLowerCase();
    if (s === 'white' || s === 'yellow' || s === 'cyan' || s === 'lime' || s === 'aqua') return true;
    let hex = s.startsWith('#') ? s.slice(1) : '';
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return 0.299 * r + 0.587 * g + 0.114 * b >= 135;
    }
    return false;
  }

  function isVeryDarkColor(css) {
    if (typeof css !== 'string') return false;
    const s = css.trim().toLowerCase();
    if (s === 'black') return true;
    let hex = s.startsWith('#') ? s.slice(1) : '';
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return 0.299 * r + 0.587 * g + 0.114 * b < 42;
    }
    const rgbMatch = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (rgbMatch) {
      const r = Number(rgbMatch[1]);
      const g = Number(rgbMatch[2]);
      const b = Number(rgbMatch[3]);
      return 0.299 * r + 0.587 * g + 0.114 * b < 42;
    }
    return false;
  }

  function drawDualContrastMarquee(ctx, x, y, w, h) {
    ctx.save();
    // 1. Solid dark backing so marquee stays unmistakable over bright yellow/cyan/white bars
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([]);
    }
    ctx.lineDashOffset = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(11, 13, 17, 0.85)';
    ctx.strokeRect(x, y, w, h);
    // 2. Crisp light dash overlay so marquee stays unmistakable over black/dark shadows
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([5, 4]);
    }
    ctx.lineDashOffset = 0;
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.strokeRect(x, y, w, h);
    if (typeof ctx.setLineDash === 'function') {
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  function drawLiveBlurFrame(ctx, rx, ry, rw, rh) {
    const x = rx + 0.5;
    const y = ry + 0.5;
    const w = Math.max(0, rw - 1);
    const h = Math.max(0, rh - 1);
    drawDualContrastMarquee(ctx, x, y, w, h);
  }

  function drawRoundedRectPath(ctx, x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width * 0.5, height * 0.5));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function wrapTextLines(str, measure, maxAvailW) {
    const paragraphs = str.split('\n');
    const lines = [];

    const pushCharWrapped = (word) => {
      let chunk = '';
      for (let ci = 0; ci < word.length; ci++) {
        const ch = word[ci];
        const next = chunk + ch;
        if (chunk.length > 0 && measure(next) > maxAvailW) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = next;
        }
      }
      return chunk;
    };

    for (let pi = 0; pi < paragraphs.length; pi++) {
      const para = paragraphs[pi];
      if (!para) {
        lines.push('');
        continue;
      }
      if (measure(para) <= maxAvailW) {
        lines.push(para);
        continue;
      }
      const words = para.split(' ');
      let current = '';
      for (let wi = 0; wi < words.length; wi++) {
        const word = words[wi];
        const candidate = current.length > 0 ? `${current} ${word}` : word;
        if (measure(candidate) <= maxAvailW) {
          current = candidate;
        } else if (current.length > 0) {
          lines.push(current);
          if (measure(word) <= maxAvailW) {
            current = word;
          } else {
            current = pushCharWrapped(word);
          }
        } else {
          current = pushCharWrapped(word);
        }
      }
      if (current.length > 0) {
        lines.push(current);
      }
    }

    let maxLineW = 0;
    for (let i = 0; i < lines.length; i++) {
      const lw = measure(lines[i]);
      if (lw > maxLineW) maxLineW = lw;
    }
    return { lines: lines.length > 0 ? lines : [''], maxLineW };
  }

  function getTextLayout(ctx, stroke, w, h) {
    const str = typeof stroke.text === 'string' ? stroke.text : '';
    const p0 = stroke.points[0];
    const margin = 4;
    const baseDim = Math.min(w, h);
    const relWidth = Number(stroke.width) > 0 ? Number(stroke.width) : 0.006;
    const fontSize = Math.max(12, textFontScale(relWidth) * baseDim);
    const font = `600 ${fontSize}px "Bahnschrift", "DIN Alternate", system-ui, sans-serif`;
    const lineH = Math.round(fontSize * 1.24);
    const padX = Math.max(6, Math.round(fontSize * 0.40));
    const padY = Math.max(4, Math.round(fontSize * 0.30));
    const radius = Math.max(4, fontSize * 0.28);
    const maxPillW = Math.max(1, w - margin * 2);
    const maxAvailW = Math.min(Math.max(1, maxPillW - padX * 2), Math.max(48, w - 16 - padX * 2));

    const hasMeasure = Boolean(ctx && typeof ctx.measureText === 'function');
    const measure = (text) => {
      if (!text) return 0;
      if (hasMeasure) {
        const metrics = ctx.measureText(text);
        if (metrics && Number.isFinite(metrics.width)) return metrics.width;
      }
      return text.length * fontSize * 0.6;
    };

    let wrapped;
    if (hasMeasure) {
      ctx.save();
      ctx.font = font;
      wrapped = wrapTextLines(str, measure, maxAvailW);
      ctx.restore();
    } else {
      wrapped = wrapTextLines(str, measure, maxAvailW);
    }

    const lines = wrapped.lines;
    let maxLineW = wrapped.maxLineW;
    if (maxLineW <= 0 && str.length > 0) {
      let longest = 0;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].length > longest) longest = lines[i].length;
      }
      maxLineW = Math.max(24, longest * fontSize * 0.6);
    }

    const blockW = Math.min(maxLineW, maxAvailW);
    const blockH = lines.length <= 1 ? fontSize : (lines.length - 1) * lineH + fontSize;
    const pillW = Math.min(maxPillW, blockW + padX * 2);
    const pillH = Math.min(Math.max(1, h - margin * 2), blockH + padY * 2);
    const maxPillX = Math.max(margin, w - margin - pillW);
    const maxPillY = Math.max(margin, h - margin - pillH);
    const pillX = Math.min(maxPillX, Math.max(margin, p0[0] * w));
    const pillY = Math.min(maxPillY, Math.max(margin, p0[1] * h));
    const x = pillX + padX;
    const y = pillY + padY;

    return {
      x,
      y,
      width: blockW,
      height: blockH,
      pillX,
      pillY,
      pillW,
      pillH,
      padX,
      padY,
      radius,
      fontSize,
      font,
      lines,
      lineH,
      maxAvailW,
      maxLineW,
    };
  }

  function cloneStroke(s) {
    const out = {
      tool: s.tool,
      points: Array.isArray(s.points) ? s.points.map((p) => [Number(p[0]), Number(p[1])]) : [],
    };
    if (s.tool !== 'blur') {
      out.color = s.color;
      out.width = s.width;
    } else if (s.blurStyle === 'fine' || s.blurStyle === 'blackout') {
      out.blurStyle = s.blurStyle;
    }
    if (s.tool === 'text') {
      out.text = typeof s.text === 'string' ? s.text : '';
    }
    if (s.tool === 'pin') {
      const n = Number(s.pinNumber);
      out.pinNumber = Number.isFinite(n) && n >= 1 ? Math.round(n) : 1;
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
    constructor(hostEl, opts) {
      if (!hostEl) throw new Error('Annotator requires a host element');

      this._host = hostEl;
      this._getSource = opts && typeof opts.getSource === 'function' ? opts.getSource : null;
      this._host.style.pointerEvents = 'none';

      this._canvas = document.createElement('canvas');
      this._canvas.className = 'an-canvas';
      this._host.appendChild(this._canvas);
      this._ctx = this._canvas.getContext('2d');

      const prefs = loadAnnotPrefs();
      this._enabled = false;
      this._tool = prefs.tool;
      this._lastDrawTool = prefs.tool !== 'select' ? prefs.tool : 'arrow';
      this._color = prefs.color;
      this._width = prefs.width;
      this._blurStyle = prefs.blurStyle || 'coarse';
      this._strokes = [];
      this._undoStack = [];
      this._redoStack = [];
      this._selectedIndex = -1;
      this._dragState = null;
      this._hoverHandleCursor = null;
      this._lastDrawClient = null;
      this._measureCtx = null;
      this._editingTextIndex = -1;
      this._activeStroke = null;
      this._pointerId = null;
      this._textInput = null;
      this._toolbar = null;
      this._colorGroupEl = null;
      this._colorSepEl = null;
      this._widthGroupEl = null;
      this._blurGroupEl = null;
      this._cssW = 0;
      this._cssH = 0;
      this._dpr = 1;

      this.onchange = null;

      this._onPointerDown = this._handlePointerDown.bind(this);
      this._onPointerMove = this._handlePointerMove.bind(this);
      this._onPointerUp = this._handlePointerUp.bind(this);
      this._onPointerCancel = this._handlePointerCancel.bind(this);
      this._onDblClick = this._handleDblClick.bind(this);
      this._onKeyDown = this._handleKeyDown.bind(this);
      this._onResize = this._syncSize.bind(this);

      this._canvas.addEventListener('pointerdown', this._onPointerDown);
      this._canvas.addEventListener('pointermove', this._onPointerMove);
      this._canvas.addEventListener('pointerup', this._onPointerUp);
      this._canvas.addEventListener('pointercancel', this._onPointerCancel);
      this._canvas.addEventListener('dblclick', this._onDblClick);
      window.addEventListener('keydown', this._onKeyDown, true);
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
      const persistedTool = this._tool === 'select' ? this._lastDrawTool : this._tool;
      saveAnnotPrefs({
        tool: persistedTool || 'arrow',
        color: this._color,
        width: this._width,
        blurStyle: this._blurStyle,
      });
    }

    _pushUndoSnapshot(snapshot) {
      this._undoStack.push(snapshot ? cloneStrokes(snapshot) : cloneStrokes(this._strokes));
      if (this._undoStack.length > MAX_UNDO_DEPTH) {
        this._undoStack.shift();
      }
      this._redoStack = [];
    }

    setEnabled(on) {
      const next = Boolean(on);
      if (this._enabled === next) return;
      this._enabled = next;
      if (!next) {
        this._finishTextInput(true);
        this._cancelActiveStroke();
        this._selectedIndex = -1;
        this._hoverHandleCursor = null;
      }
      this._updateCanvasClasses();
      this._redraw();
      this._syncToolbar();
    }

    setTool(name) {
      if (!VALID_TOOLS.has(name)) return;
      if (this._tool !== name) {
        this._finishTextInput(true);
        this._cancelActiveStroke();
        this._tool = name;
        if (name !== 'select') {
          this._lastDrawTool = name;
          this._selectedIndex = -1;
          this._hoverHandleCursor = null;
        }
        this._savePrefs();
        this._updateCanvasClasses();
        this._redraw();
        this._syncToolbar();
      }
    }

    _applyTextInputColor(input, cssColor) {
      if (!input) return;
      const col = typeof cssColor === 'string' && cssColor.trim() ? cssColor.trim() : this._color;
      const darkInk = isVeryDarkColor(col);
      input.dataset.color = col;
      input.classList.toggle('an-text-input-light', darkInk);
      if (darkInk) {
        input.style.color = '#101113';
        input.style.background = 'rgba(238, 236, 230, 0.94)';
        input.style.borderColor = 'rgba(11, 13, 17, 0.24)';
        input.style.textShadow = 'none';
      } else {
        input.style.color = col.toLowerCase() === '#ff453a' ? '#ff968f' : col;
        input.style.background = 'rgba(11, 13, 17, 0.92)';
        input.style.borderColor = 'rgba(255, 255, 255, 0.28)';
        input.style.textShadow = '0 1px 3px rgba(0, 0, 0, 0.95)';
      }
    }

    setColor(css) {
      if (typeof css !== 'string' || !css.trim()) return;
      const nextColor = css.trim();
      this._color = nextColor;
      this._savePrefs();
      if (this._textInput) {
        this._applyTextInputColor(this._textInput, this._color);
      }
      if (
        this._enabled &&
        this._selectedIndex >= 0 &&
        this._selectedIndex !== this._editingTextIndex &&
        this._strokes[this._selectedIndex]
      ) {
        const stroke = this._strokes[this._selectedIndex];
        if (stroke.tool !== 'blur' && stroke.color !== nextColor) {
          this._pushUndoSnapshot();
          stroke.color = nextColor;
          this._redraw();
          this._syncToolbar();
          this._emitChange();
          return;
        }
      }
      this._syncToolbar();
    }

    setWidth(rel) {
      const v = Number(rel);
      if (!Number.isFinite(v) || v <= 0) return;

      const selectedStroke =
        this._enabled &&
        this._selectedIndex >= 0 &&
        this._selectedIndex !== this._editingTextIndex &&
        this._strokes[this._selectedIndex]
          ? this._strokes[this._selectedIndex]
          : null;
      const isBlurMode =
        this._tool === 'blur' ||
        (this._tool === 'select' && selectedStroke && selectedStroke.tool === 'blur');

      if (isBlurMode) {
        const nextStyle = widthRelToBlurStyle(v);
        this._blurStyle = nextStyle;
        this._savePrefs();
        if (selectedStroke && selectedStroke.tool === 'blur') {
          const currentStyle = normalizeBlurStyle(selectedStroke.blurStyle);
          if (currentStyle !== nextStyle) {
            this._pushUndoSnapshot();
            if (nextStyle === 'coarse') {
              delete selectedStroke.blurStyle;
            } else {
              selectedStroke.blurStyle = nextStyle;
            }
            this._redraw();
            this._syncToolbar();
            this._emitChange();
            return;
          }
        }
        this._syncToolbar();
        return;
      }

      this._width = v;
      this._savePrefs();
      if (this._textInput) {
        this._textInput.dataset.width = String(this._width);
        this._positionTextInput();
      }
      if (selectedStroke) {
        if (selectedStroke.tool !== 'blur' && Math.abs((Number(selectedStroke.width) || 0) - v) > 1e-6) {
          this._pushUndoSnapshot();
          selectedStroke.width = v;
          this._redraw();
          this._syncToolbar();
          this._emitChange();
          return;
        }
      }
      this._syncToolbar();
    }

    hasSelection() {
      return this._selectedIndex >= 0 && this._selectedIndex < this._strokes.length;
    }

    clearSelection() {
      if (this._selectedIndex === -1) return;
      this._selectedIndex = -1;
      this._hoverHandleCursor = null;
      this._updateCanvasClasses();
      this._redraw();
      this._syncToolbar();
    }

    isEditingText() {
      return Boolean(this._textInput);
    }

    commitPendingText() {
      if (!this._textInput) return false;
      this._finishTextInput(true);
      return true;
    }

    getStrokes() {
      return cloneStrokes(this._strokes);
    }

    setStrokes(strokes) {
      this._finishTextInput(false);
      this._cancelActiveStroke();
      this._strokes = cloneStrokes(strokes);
      this._undoStack = [];
      this._redoStack = [];
      this._selectedIndex = -1;
      this._hoverHandleCursor = null;
      this._updateCanvasClasses();
      this._redraw();
      this._syncToolbar();
    }

    clear() {
      this._finishTextInput(false);
      this._cancelActiveStroke();
      if (this._strokes.length === 0) return;
      this._pushUndoSnapshot();
      this._strokes = [];
      this._selectedIndex = -1;
      this._hoverHandleCursor = null;
      this._updateCanvasClasses();
      this._redraw();
      this._syncToolbar();
      this._emitChange();
    }

    undo() {
      if (this._textInput) {
        this._finishTextInput(false);
        return;
      }
      this._cancelActiveStroke();
      if (this._undoStack.length > 0) {
        this._redoStack.push(cloneStrokes(this._strokes));
        this._strokes = this._undoStack.pop();
      } else if (this._strokes.length > 0) {
        this._redoStack.push(cloneStrokes(this._strokes));
        this._strokes.pop();
      } else {
        return;
      }
      this._selectedIndex = -1;
      this._hoverHandleCursor = null;
      this._updateCanvasClasses();
      this._redraw();
      this._syncToolbar();
      this._emitChange();
    }

    redo() {
      this._finishTextInput(false);
      this._cancelActiveStroke();
      if (this._redoStack.length === 0) return;
      this._undoStack.push(cloneStrokes(this._strokes));
      this._strokes = this._redoStack.pop();
      this._selectedIndex = -1;
      this._hoverHandleCursor = null;
      this._updateCanvasClasses();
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
      colorGroup.className = 'an-group an-color-group';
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
        fill.style.backgroundColor = col.css;
        btn.appendChild(fill);
        btn.addEventListener('pointerdown', preventBlur);
        btn.addEventListener('mousedown', preventBlur);
        btn.addEventListener('click', () => this.setColor(col.css));
        colorGroup.appendChild(btn);
        colorButtons.set(col.css.toLowerCase(), btn);
      }
      bar.appendChild(colorGroup);
      const colorSep = this._makeSep();
      bar.appendChild(colorSep);

      const widthGroup = document.createElement('div');
      widthGroup.className = 'an-group an-width-group';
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
        widthButtons.push({
          rel: w.rel,
          btn,
          dotEl: dot,
          strokeLabel: `${w.label} stroke`,
        });
      }
      bar.appendChild(widthGroup);

      const blurGroup = document.createElement('div');
      blurGroup.className = 'an-group an-blur-group an-width-blur-mode an-group-hidden';
      const blurButtons = [];
      for (const w of WIDTHS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'an-btn an-width-btn an-blur-style-btn';
        btn.dataset.width = String(w.rel);
        btn.dataset.blurStyle = widthRelToBlurStyle(w.rel);
        btn.title = w.blurLabel;
        btn.setAttribute('aria-label', w.blurLabel);
        btn.innerHTML = `${w.blurSvg}<span class="an-blur-pill-label">${w.blurPill}</span>`;
        btn.addEventListener('pointerdown', preventBlur);
        btn.addEventListener('mousedown', preventBlur);
        btn.addEventListener('click', () => this.setWidth(w.rel));
        blurGroup.appendChild(btn);
        blurButtons.push({
          rel: w.rel,
          btn,
          blurLabel: w.blurLabel,
        });
      }
      bar.appendChild(blurGroup);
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

      this._colorGroupEl = colorGroup;
      this._colorSepEl = colorSep;
      this._widthGroupEl = widthGroup;
      this._blurGroupEl = blurGroup;
      this._toolbar = {
        root: bar,
        toolButtons,
        colorButtons,
        widthButtons,
        blurButtons,
        undoBtn,
        redoBtn,
        clearBtn,
      };
      this._syncToolbar();
      return bar;
    }

    static getTextLayout(ctx, stroke, w, h) {
      return getTextLayout(ctx, stroke, w, h);
    }

    static computeBounds(strokes) {
      if (!Array.isArray(strokes) || strokes.length === 0) return null;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let found = false;
      for (const stroke of strokes) {
        if (!stroke || !Array.isArray(stroke.points)) continue;
        for (const p of stroke.points) {
          if (!Array.isArray(p) || p.length < 2) continue;
          const nx = Number(p[0]);
          const ny = Number(p[1]);
          if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
          const cx = clamp01(nx);
          const cy = clamp01(ny);
          if (cx < minX) minX = cx;
          if (cy < minY) minY = cy;
          if (cx > maxX) maxX = cx;
          if (cy > maxY) maxY = cy;
          found = true;
        }
      }
      if (!found) return null;
      const x = round4(clamp01(minX));
      const y = round4(clamp01(minY));
      const x2 = round4(clamp01(maxX));
      const y2 = round4(clamp01(maxY));
      return [x, y, round4(clamp01(x2 - x)), round4(clamp01(y2 - y))];
    }

    static render(ctx, strokes, w, h, opts) {
      if (!ctx || !Array.isArray(strokes) || w <= 0 || h <= 0) return;
      const baseDim = Math.min(w, h);
      const src = opts && opts.source ? opts.source : null;
      const isLivePreview = Boolean(opts && opts.isLivePreview);
      let blurCanvas = null;
      let blurCtx = null;

      ctx.save();
      try {
        for (const stroke of strokes) {
          if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
          const tool = stroke.tool;
          const color = stroke.color || '#ff453a';
          const relWidth = Number(stroke.width) > 0 ? Number(stroke.width) : 0.006;
          const lw = Math.max(1.25, relWidth * baseDim);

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
              const px = pts[0][0] * w;
              const py = pts[0][1] * h;
              ctx.save();
              ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
              ctx.shadowBlur = Math.max(2, lw * 0.55);
              ctx.fillStyle = 'rgba(11, 13, 17, 0.52)';
              ctx.beginPath();
              ctx.arc(px, py, lw * 0.5 + 1, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();

              ctx.shadowBlur = 0;
              ctx.shadowColor = 'transparent';
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(px, py, lw * 0.5, 0, Math.PI * 2);
              ctx.fill();
            } else {
              const tracePen = () => {
                ctx.beginPath();
                ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
                for (let i = 1; i < pts.length - 1; i++) {
                  const cx = pts[i][0] * w;
                  const cy = pts[i][1] * h;
                  const mx = ((pts[i][0] + pts[i + 1][0]) * 0.5) * w;
                  const my = ((pts[i][1] + pts[i + 1][1]) * 0.5) * h;
                  ctx.quadraticCurveTo(cx, cy, mx, my);
                }
                const last = pts[pts.length - 1];
                ctx.lineTo(last[0] * w, last[1] * h);
              };

              ctx.save();
              ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
              ctx.shadowBlur = Math.max(2, lw * 0.55);
              ctx.strokeStyle = 'rgba(11, 13, 17, 0.52)';
              ctx.lineWidth = lw + 2;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              tracePen();
              ctx.stroke();
              ctx.restore();

              ctx.shadowBlur = 0;
              ctx.shadowColor = 'transparent';
              ctx.strokeStyle = color;
              ctx.lineWidth = lw;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              tracePen();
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
            const dist = Math.hypot(dx, dy);
            if (dist >= 0.5) {
              const angle = Math.atan2(dy, dx);
              const ux = Math.cos(angle);
              const uy = Math.sin(angle);
              const px = -uy;
              const py = ux;
              const headLen = Math.min(dist * 0.85, Math.max(4.4 * lw, 0.025 * baseDim));
              const halfWidth = headLen * 0.42;
              const notchLen = headLen * 0.76;
              const nx = x1 - notchLen * ux;
              const ny = y1 - notchLen * uy;
              const w1x = x1 - headLen * ux + halfWidth * px;
              const w1y = y1 - headLen * uy + halfWidth * py;
              const w2x = x1 - headLen * ux - halfWidth * px;
              const w2y = y1 - headLen * uy - halfWidth * py;

              const traceHead = () => {
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(w1x, w1y);
                ctx.lineTo(nx, ny);
                ctx.lineTo(w2x, w2y);
                ctx.closePath();
              };

              // Subtle dark keyline pass behind shaft + filled tapered arrowhead
              ctx.save();
              ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
              ctx.shadowBlur = Math.max(2, lw * 0.55);
              ctx.strokeStyle = 'rgba(11, 13, 17, 0.55)';
              ctx.fillStyle = 'rgba(11, 13, 17, 0.55)';
              ctx.lineWidth = lw + 2;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              if (dist > notchLen) {
                ctx.beginPath();
                ctx.moveTo(x0, y0);
                ctx.lineTo(nx, ny);
                ctx.stroke();
              }
              traceHead();
              ctx.lineWidth = 2;
              ctx.fill();
              ctx.stroke();
              ctx.restore();

              // Crisp foreground shaft + filled tapered arrowhead in stroke color
              ctx.shadowBlur = 0;
              ctx.shadowColor = 'transparent';
              ctx.strokeStyle = color;
              ctx.fillStyle = color;
              ctx.lineWidth = lw;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              if (dist > notchLen) {
                ctx.beginPath();
                ctx.moveTo(x0, y0);
                ctx.lineTo(nx, ny);
                ctx.stroke();
              }
              traceHead();
              ctx.fill();
            }
          } else if (tool === 'rect') {
            const p0 = stroke.points[0];
            const p1 = stroke.points[stroke.points.length - 1];
            const rx = Math.min(p0[0], p1[0]) * w;
            const ry = Math.min(p0[1], p1[1]) * h;
            const rw = Math.abs(p1[0] - p0[0]) * w;
            const rh = Math.abs(p1[1] - p0[1]) * h;
            if (rw >= 0.5 || rh >= 0.5) {
              ctx.save();
              ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
              ctx.shadowBlur = Math.max(2, lw * 0.55);
              ctx.strokeStyle = 'rgba(11, 13, 17, 0.52)';
              ctx.lineWidth = lw + 2;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.strokeRect(rx, ry, rw, rh);
              ctx.restore();

              ctx.shadowBlur = 0;
              ctx.shadowColor = 'transparent';
              ctx.strokeStyle = color;
              ctx.lineWidth = lw;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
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
              const erx = Math.max(0.5, rx);
              const ery = Math.max(0.5, ry);

              ctx.save();
              ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
              ctx.shadowBlur = Math.max(2, lw * 0.55);
              ctx.strokeStyle = 'rgba(11, 13, 17, 0.52)';
              ctx.lineWidth = lw + 2;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.beginPath();
              ctx.ellipse(cx, cy, erx, ery, 0, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();

              ctx.shadowBlur = 0;
              ctx.shadowColor = 'transparent';
              ctx.strokeStyle = color;
              ctx.lineWidth = lw;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.beginPath();
              ctx.ellipse(cx, cy, erx, ery, 0, 0, Math.PI * 2);
              ctx.stroke();
            }
          } else if (tool === 'blur') {
            const p0 = stroke.points[0];
            const p1 = stroke.points[stroke.points.length - 1];
            const nx1 = clamp01(Math.min(p0[0], p1[0]));
            const ny1 = clamp01(Math.min(p0[1], p1[1]));
            const nx2 = clamp01(Math.max(p0[0], p1[0]));
            const ny2 = clamp01(Math.max(p0[1], p1[1]));
            const rx = Math.max(0, Math.min(w, Math.round(nx1 * w)));
            const ry = Math.max(0, Math.min(h, Math.round(ny1 * h)));
            const rx2 = Math.max(0, Math.min(w, Math.round(nx2 * w)));
            const ry2 = Math.max(0, Math.min(h, Math.round(ny2 * h)));
            const rw = rx2 - rx;
            const rh = ry2 - ry;
            if (rw >= 2 && rh >= 2) {
              ctx.shadowBlur = 0;
              ctx.shadowColor = 'transparent';
              if (stroke.blurStyle === 'blackout') {
                ctx.fillStyle = '#0b0d11';
                ctx.fillRect(rx, ry, rw, rh);
                if (isLivePreview) {
                  drawLiveBlurFrame(ctx, rx, ry, rw, rh);
                }
              } else {
                const blockPx =
                  stroke.blurStyle === 'fine'
                    ? Math.max(6, Math.round(Math.min(w, h) * 0.014))
                    : Math.max(12, Math.round(Math.min(w, h) * 0.028));
                let pixelated = false;
                const srcW = src ? src.videoWidth || src.width || 0 : 0;
                const srcH = src ? src.videoHeight || src.height || 0 : 0;
                const srcReady = !(src && typeof src.readyState === 'number' && src.readyState < 2);
                if (
                  src &&
                  srcW > 0 &&
                  srcH > 0 &&
                  srcReady &&
                  typeof document !== 'undefined' &&
                  typeof document.createElement === 'function'
                ) {
                  const sx = Math.max(0, Math.min(srcW - 1, Math.floor(nx1 * srcW)));
                  const sy = Math.max(0, Math.min(srcH - 1, Math.floor(ny1 * srcH)));
                  const sw = Math.max(1, Math.min(srcW - sx, Math.ceil((nx2 - nx1) * srcW)));
                  const sh = Math.max(1, Math.min(srcH - sy, Math.ceil((ny2 - ny1) * srcH)));
                  const tw = Math.max(2, Math.round(rw / blockPx));
                  const th = Math.max(2, Math.round(rh / blockPx));
                  if (!blurCanvas) {
                    blurCanvas = document.createElement('canvas');
                    blurCtx = blurCanvas.getContext('2d');
                  }
                  if (blurCanvas && blurCtx) {
                    const prevSmooth = ctx.imageSmoothingEnabled;
                    try {
                      if (blurCanvas.width !== tw || blurCanvas.height !== th) {
                        blurCanvas.width = tw;
                        blurCanvas.height = th;
                      } else if (typeof blurCtx.clearRect === 'function') {
                        blurCtx.clearRect(0, 0, tw, th);
                      }
                      blurCtx.imageSmoothingEnabled = true;
                      blurCtx.drawImage(src, sx, sy, sw, sh, 0, 0, tw, th);
                      ctx.imageSmoothingEnabled = false;
                      ctx.drawImage(blurCanvas, 0, 0, tw, th, rx, ry, rw, rh);
                      ctx.imageSmoothingEnabled = prevSmooth;
                      if (isLivePreview) {
                        drawLiveBlurFrame(ctx, rx, ry, rw, rh);
                      }
                      pixelated = true;
                    } catch {
                      ctx.imageSmoothingEnabled = prevSmooth;
                      pixelated = false;
                    }
                  }
                }
                if (!pixelated) {
                  ctx.fillStyle = 'rgba(14, 16, 20, 0.76)';
                  ctx.fillRect(rx, ry, rw, rh);
                  ctx.save();
                  ctx.beginPath();
                  ctx.rect(rx, ry, rw, rh);
                  if (typeof ctx.clip === 'function') ctx.clip();
                  ctx.fillStyle = 'rgba(255, 255, 255, 0.09)';
                  const cols = Math.ceil(rw / blockPx);
                  const rows = Math.ceil(rh / blockPx);
                  for (let row = 0; row < rows; row++) {
                    for (let col = 0; col < cols; col++) {
                      if ((row + col) % 2 === 0) {
                        const bx = rx + col * blockPx;
                        const by = ry + row * blockPx;
                        const cw = Math.min(blockPx, rx + rw - bx);
                        const ch = Math.min(blockPx, ry + rh - by);
                        ctx.fillRect(bx, by, cw, ch);
                      }
                    }
                  }
                  ctx.restore();
                  if (isLivePreview) {
                    drawLiveBlurFrame(ctx, rx, ry, rw, rh);
                  } else {
                    ctx.lineWidth = 1;
                    ctx.strokeStyle = 'rgba(238, 236, 230, 0.45)';
                    if (typeof ctx.setLineDash === 'function') {
                      ctx.setLineDash([4, 3]);
                    }
                    ctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(0, rw - 1), Math.max(0, rh - 1));
                    if (typeof ctx.setLineDash === 'function') {
                      ctx.setLineDash([]);
                    }
                  }
                }
              }
            }
          } else if (tool === 'text') {
            const str = typeof stroke.text === 'string' ? stroke.text : '';
            if (str.length > 0) {
              const layout = getTextLayout(ctx, stroke, w, h);
              const darkInk = isVeryDarkColor(color);
              ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
              ctx.shadowBlur = 8;
              ctx.shadowOffsetX = 0;
              ctx.shadowOffsetY = 2;
              drawRoundedRectPath(ctx, layout.pillX, layout.pillY, layout.pillW, layout.pillH, layout.radius);
              ctx.fillStyle = darkInk ? 'rgba(238, 236, 230, 0.94)' : 'rgba(11, 13, 17, 0.92)';
              ctx.fill();

              ctx.shadowColor = 'transparent';
              ctx.shadowBlur = 0;
              ctx.shadowOffsetX = 0;
              ctx.shadowOffsetY = 0;
              ctx.lineWidth = 1;
              ctx.strokeStyle = darkInk ? 'rgba(11, 13, 17, 0.24)' : 'rgba(255, 255, 255, 0.14)';
              ctx.stroke();

              ctx.save();
              drawRoundedRectPath(ctx, layout.pillX, layout.pillY, layout.pillW, layout.pillH, layout.radius);
              if (typeof ctx.clip === 'function') ctx.clip();

              ctx.font = layout.font;
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'left';
              if (darkInk) {
                ctx.shadowColor = 'transparent';
                ctx.shadowBlur = 0;
                ctx.shadowOffsetX = 0;
                ctx.shadowOffsetY = 0;
                ctx.fillStyle = '#101113';
              } else {
                ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
                ctx.shadowBlur = Math.max(1.5, layout.fontSize * 0.12);
                ctx.shadowOffsetX = 0;
                ctx.shadowOffsetY = 1;
                ctx.fillStyle = color.trim().toLowerCase() === '#ff453a' ? '#ff968f' : color;
              }

              for (let i = 0; i < layout.lines.length; i++) {
                const ly = layout.y + i * layout.lineH + layout.fontSize * 0.48;
                ctx.fillText(layout.lines[i], layout.x, ly);
              }
              ctx.restore();
            }
          } else if (tool === 'pin') {
            const { cx, cy, r } = getPinCenter(stroke, w, h);
            const rawNum = Number(stroke.pinNumber);
            const numStr = String(Number.isFinite(rawNum) && rawNum >= 1 ? Math.round(rawNum) : 1);

            ctx.save();
            ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
            ctx.shadowBlur = 4;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 1;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
            ctx.restore();

            ctx.shadowColor = 'transparent';
            ctx.shadowBlur = 0;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = 0;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.lineWidth = 1.25;
            ctx.strokeStyle = 'rgba(11, 13, 17, 0.85)';
            ctx.stroke();

            const fontPx = Math.round(r * (numStr.length >= 2 ? 1.02 : 1.2));
            ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = isLightColor(color) ? '#101113' : '#ffffff';
            ctx.fillText(numStr, cx, cy + r * 0.06);
          }

          ctx.restore();
        }
      } finally {
        if (blurCanvas) {
          blurCanvas.width = 0;
          blurCanvas.height = 0;
          blurCanvas = null;
          blurCtx = null;
        }
        ctx.restore();
      }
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
      this._canvas.classList.toggle('an-tool-select', this._tool === 'select');
      this._canvas.classList.toggle('an-dragging', Boolean(this._dragState));
      const activeHandleCursor =
        this._enabled && this._tool === 'select'
          ? (this._dragState && this._dragState.mode === 'handle'
              ? this._dragState.cursorClass
              : this._hoverHandleCursor)
          : null;
      this._canvas.classList.toggle('an-handle-nwse', activeHandleCursor === 'an-handle-nwse');
      this._canvas.classList.toggle('an-handle-nesw', activeHandleCursor === 'an-handle-nesw');
      this._canvas.classList.toggle('an-handle-move', activeHandleCursor === 'an-handle-move');
      if (!this._enabled || this._tool !== 'select' || activeHandleCursor) {
        this._canvas.classList.remove('an-hover-stroke');
      }
    }

    _syncToolbar() {
      if (!this._toolbar) return;
      const { toolButtons, colorButtons, widthButtons, blurButtons, undoBtn, redoBtn, clearBtn } = this._toolbar;
      for (const [id, btn] of toolButtons) {
        const active = id === this._tool;
        btn.classList.toggle('an-btn-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      const selectedStroke =
        this._enabled &&
        this._selectedIndex >= 0 &&
        this._selectedIndex < this._strokes.length
          ? this._strokes[this._selectedIndex]
          : null;
      const blurOnly = Boolean(
        this._tool === 'blur' ||
          (this._tool === 'select' &&
            selectedStroke &&
            selectedStroke.tool === 'blur'),
      );
      const displayColor =
        selectedStroke && selectedStroke.tool !== 'blur' && typeof selectedStroke.color === 'string' && selectedStroke.color.trim()
          ? selectedStroke.color.trim()
          : this._color;
      const displayBlurStyle =
        selectedStroke && selectedStroke.tool === 'blur'
          ? normalizeBlurStyle(selectedStroke.blurStyle)
          : normalizeBlurStyle(this._blurStyle);
      const displayWidth = blurOnly
        ? blurStyleToWidthRel(displayBlurStyle)
        : selectedStroke && selectedStroke.tool !== 'blur' && Number(selectedStroke.width) > 0
          ? Number(selectedStroke.width)
          : this._width;
      const currentCol = displayColor.toLowerCase();
      for (const [css, btn] of colorButtons) {
        const active = css === currentCol;
        btn.classList.toggle('an-swatch-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (let i = 0; i < widthButtons.length; i++) {
        const item = widthButtons[i];
        const active = !blurOnly && Math.abs(item.rel - displayWidth) < 1e-6;
        item.btn.classList.toggle('an-btn-active', active);
        item.btn.setAttribute('aria-pressed', String(active));
      }
      if (Array.isArray(blurButtons)) {
        for (let i = 0; i < blurButtons.length; i++) {
          const item = blurButtons[i];
          const active = blurOnly && Math.abs(item.rel - displayWidth) < 1e-6;
          item.btn.classList.toggle('an-btn-active', active);
          item.btn.setAttribute('aria-pressed', String(active));
        }
      }
      if (this._colorGroupEl) {
        this._colorGroupEl.classList.remove('an-group-disabled');
        this._colorGroupEl.classList.toggle('an-group-hidden', blurOnly);
        this._colorGroupEl.setAttribute('aria-hidden', String(blurOnly));
      }
      if (this._colorSepEl) {
        this._colorSepEl.classList.toggle('an-group-hidden', blurOnly);
      }
      if (this._widthGroupEl) {
        this._widthGroupEl.classList.remove('an-group-disabled', 'an-width-blur-mode');
        this._widthGroupEl.classList.toggle('an-group-hidden', blurOnly);
        this._widthGroupEl.setAttribute('aria-hidden', String(blurOnly));
      }
      if (this._blurGroupEl) {
        this._blurGroupEl.classList.toggle('an-group-hidden', !blurOnly);
        this._blurGroupEl.setAttribute('aria-hidden', String(!blurOnly));
      }
      const empty = this._strokes.length === 0;
      undoBtn.disabled = this._undoStack.length === 0 && empty && !this._textInput;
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
      const visibleStrokes =
        this._editingTextIndex >= 0
          ? this._strokes.filter((_, idx) => idx !== this._editingTextIndex)
          : this._strokes;
      const hasBlur =
        visibleStrokes.some((s) => s && s.tool === 'blur') ||
        Boolean(this._activeStroke && this._activeStroke.tool === 'blur');
      const renderOpts = { isLivePreview: true };
      if (hasBlur && this._getSource) {
        const src = this._getSource();
        if (src) {
          const srcW = src.videoWidth || src.width || 0;
          const srcH = src.videoHeight || src.height || 0;
          const isVideo =
            (typeof HTMLVideoElement !== 'undefined' && src instanceof HTMLVideoElement) ||
            (typeof src.tagName === 'string' && src.tagName.toUpperCase() === 'VIDEO') ||
            typeof src.readyState === 'number';
          if (srcW > 0 && srcH > 0 && (!isVideo || src.readyState >= 2)) {
            renderOpts.source = src;
          }
        }
      }
      Annotator.render(ctx, visibleStrokes, this._cssW, this._cssH, renderOpts);
      if (this._activeStroke) {
        Annotator.render(ctx, [this._activeStroke], this._cssW, this._cssH, renderOpts);
      }
      if (
        this._enabled &&
        this._selectedIndex >= 0 &&
        this._selectedIndex < this._strokes.length &&
        this._selectedIndex !== this._editingTextIndex
      ) {
        this._drawSelectionBox(ctx, this._strokes[this._selectedIndex], this._cssW, this._cssH);
      }
    }

    _nextPinNumber() {
      const used = new Set();
      for (const s of this._strokes) {
        if (s && s.tool === 'pin') {
          const n = Number(s.pinNumber);
          if (Number.isFinite(n) && n >= 1) {
            used.add(Math.round(n));
          } else {
            used.add(1);
          }
        }
      }
      for (let i = 1; i <= 99; i++) {
        if (!used.has(i)) return i;
      }
      let next = 100;
      while (used.has(next)) next++;
      return next;
    }

    _getStrokeBounds(stroke, w, h) {
      if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return null;
      const tool = stroke.tool;
      if (tool === 'pin') {
        const { cx, cy, r } = getPinCenter(stroke, w, h);
        return { x: cx - r, y: cy - r, width: r * 2, height: r * 2 };
      }
      if (tool === 'text') {
        const layout = getTextLayout(this._ctx, stroke, w, h);
        return { x: layout.pillX, y: layout.pillY, width: layout.pillW, height: layout.pillH };
      }
      if (tool === 'blur') {
        const p0 = stroke.points[0];
        const p1 = stroke.points[stroke.points.length - 1];
        const x0 = Math.min(p0[0], p1[0]) * w;
        const y0 = Math.min(p0[1], p1[1]) * h;
        const x1 = Math.max(p0[0], p1[0]) * w;
        const y1 = Math.max(p0[1], p1[1]) * h;
        return {
          x: x0,
          y: y0,
          width: Math.max(1, x1 - x0),
          height: Math.max(1, y1 - y0),
        };
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of stroke.points) {
        const px = p[0] * w;
        const py = p[1] * h;
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      const relWidth = Number(stroke.width) > 0 ? Number(stroke.width) : 0.006;
      const lw = Math.max(1.25, relWidth * Math.min(w, h));
      const pad = lw * 0.5;
      return {
        x: minX - pad,
        y: minY - pad,
        width: Math.max(1, maxX - minX + lw),
        height: Math.max(1, maxY - minY + lw),
      };
    }

    _getHandlesForStroke(stroke, w, h) {
      if (!stroke || !Array.isArray(stroke.points) || stroke.points.length < 2) return [];
      const p0 = stroke.points[0];
      const p1 = stroke.points[stroke.points.length - 1];
      if (stroke.tool === 'arrow') {
        return [
          { id: 'start', shape: 'circle', x: p0[0] * w, y: p0[1] * h, cursorClass: 'an-handle-move' },
          { id: 'end', shape: 'circle', x: p1[0] * w, y: p1[1] * h, cursorClass: 'an-handle-move' },
        ];
      }
      if (stroke.tool === 'rect' || stroke.tool === 'ellipse' || stroke.tool === 'blur') {
        const minX = Math.min(p0[0], p1[0]) * w;
        const maxX = Math.max(p0[0], p1[0]) * w;
        const minY = Math.min(p0[1], p1[1]) * h;
        const maxY = Math.max(p0[1], p1[1]) * h;
        return [
          { id: 'nw', shape: 'square', x: minX, y: minY, cursorClass: 'an-handle-nwse' },
          { id: 'ne', shape: 'square', x: maxX, y: minY, cursorClass: 'an-handle-nesw' },
          { id: 'sw', shape: 'square', x: minX, y: maxY, cursorClass: 'an-handle-nesw' },
          { id: 'se', shape: 'square', x: maxX, y: maxY, cursorClass: 'an-handle-nwse' },
        ];
      }
      return [];
    }

    _hitTestHandle(cssX, cssY) {
      if (
        !this._enabled ||
        this._selectedIndex < 0 ||
        this._selectedIndex >= this._strokes.length ||
        this._selectedIndex === this._editingTextIndex ||
        this._cssW <= 0 ||
        this._cssH <= 0
      ) {
        return null;
      }
      const handles = this._getHandlesForStroke(this._strokes[this._selectedIndex], this._cssW, this._cssH);
      let best = null;
      let bestDist = 11;
      for (const h of handles) {
        const d = Math.hypot(cssX - h.x, cssY - h.y);
        if (d <= bestDist) {
          bestDist = d;
          best = h;
        }
      }
      return best;
    }

    _constrainPoint(tool, anchorNorm, ptNorm) {
      const w = this._cssW > 0 ? this._cssW : 1;
      const h = this._cssH > 0 ? this._cssH : 1;
      const ax = clamp01(anchorNorm[0]);
      const ay = clamp01(anchorNorm[1]);
      const axPx = ax * w;
      const ayPx = ay * h;
      const pxPx = clamp01(ptNorm[0]) * w;
      const pyPx = clamp01(ptNorm[1]) * h;
      const dx = pxPx - axPx;
      const dy = pyPx - ayPx;

      if (tool === 'arrow') {
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) return [round4(ax), round4(ay)];
        const angle = Math.atan2(dy, dx);
        const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
        const ux = Math.cos(snapped);
        const uy = Math.sin(snapped);
        let maxLen = len;
        if (ux > 1e-9) maxLen = Math.min(maxLen, (w - axPx) / ux);
        else if (ux < -1e-9) maxLen = Math.min(maxLen, -axPx / ux);
        if (uy > 1e-9) maxLen = Math.min(maxLen, (h - ayPx) / uy);
        else if (uy < -1e-9) maxLen = Math.min(maxLen, -ayPx / uy);
        maxLen = Math.max(0, maxLen);
        return [
          round4(clamp01((axPx + maxLen * ux) / w)),
          round4(clamp01((ayPx + maxLen * uy) / h)),
        ];
      }

      if (tool === 'rect' || tool === 'ellipse' || tool === 'blur') {
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        const sx = dx === 0 ? (axPx > w * 0.5 ? -1 : 1) : dx < 0 ? -1 : 1;
        const sy = dy === 0 ? (ayPx > h * 0.5 ? -1 : 1) : dy < 0 ? -1 : 1;
        const maxXDist = sx > 0 ? w - axPx : axPx;
        const maxYDist = sy > 0 ? h - ayPx : ayPx;
        const clampedSide = Math.max(0, Math.min(side, maxXDist, maxYDist));
        return [
          round4(clamp01((axPx + sx * clampedSide) / w)),
          round4(clamp01((ayPx + sy * clampedSide) / h)),
        ];
      }

      return [round4(clamp01(ptNorm[0])), round4(clamp01(ptNorm[1]))];
    }

    _drawSelectionBox(ctx, stroke, w, h) {
      const box = this._getStrokeBounds(stroke, w, h);
      if (!box) return;
      const pad = 6;
      const bx = box.x - pad;
      const by = box.y - pad;
      const bw = box.width + pad * 2;
      const bh = box.height + pad * 2;

      ctx.save();
      drawDualContrastMarquee(ctx, bx, by, bw, bh);

      const handles = this._getHandlesForStroke(stroke, w, h);
      if (handles.length > 0) {
        if (typeof ctx.setLineDash === 'function') {
          ctx.setLineDash([]);
        }
        ctx.fillStyle = '#eeece6';
        ctx.strokeStyle = '#101113';
        ctx.lineWidth = 1.5;
        for (const handle of handles) {
          if (handle.shape === 'circle') {
            ctx.beginPath();
            ctx.arc(handle.x, handle.y, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else {
            drawRoundedRectPath(ctx, handle.x - 3.5, handle.y - 3.5, 7, 7, 1.5);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    _hitTestStroke(cssX, cssY) {
      const w = this._cssW;
      const h = this._cssH;
      if (w <= 0 || h <= 0) return -1;

      const baseDim = Math.min(w, h);
      for (let i = this._strokes.length - 1; i >= 0; i--) {
        const s = this._strokes[i];
        if (!s || !Array.isArray(s.points) || s.points.length === 0) continue;
        const tool = s.tool;
        const relWidth = Number(s.width) > 0 ? Number(s.width) : 0.006;
        const lw = Math.max(1.25, relWidth * baseDim);

        if (tool === 'pin') {
          const { cx, cy, r } = getPinCenter(s, w, h);
          if (Math.hypot(cssX - cx, cssY - cy) <= r + 8) return i;
        } else if (tool === 'text') {
          const layout = getTextLayout(this._ctx, s, w, h);
          if (
            cssX >= layout.pillX - 6 &&
            cssX <= layout.pillX + layout.pillW + 6 &&
            cssY >= layout.pillY - 6 &&
            cssY <= layout.pillY + layout.pillH + 6
          ) {
            return i;
          }
        } else if (tool === 'blur') {
          const p0 = s.points[0];
          const p1 = s.points[s.points.length - 1];
          const x0 = Math.min(p0[0], p1[0]) * w;
          const x1 = Math.max(p0[0], p1[0]) * w;
          const y0 = Math.min(p0[1], p1[1]) * h;
          const y1 = Math.max(p0[1], p1[1]) * h;
          const tol = 6;
          if (cssX >= x0 - tol && cssX <= x1 + tol && cssY >= y0 - tol && cssY <= y1 + tol) {
            return i;
          }
        } else if (tool === 'rect') {
          const p0 = s.points[0];
          const p1 = s.points[s.points.length - 1];
          const x0 = Math.min(p0[0], p1[0]) * w;
          const x1 = Math.max(p0[0], p1[0]) * w;
          const y0 = Math.min(p0[1], p1[1]) * h;
          const y1 = Math.max(p0[1], p1[1]) * h;
          const tol = Math.max(11, lw + 6);
          if (cssX < x0 - tol || cssX > x1 + tol || cssY < y0 - tol || cssY > y1 + tol) continue;
          const pt = [cssX, cssY];
          if (
            perpDistance(pt, [x0, y0], [x1, y0]) <= tol ||
            perpDistance(pt, [x1, y0], [x1, y1]) <= tol ||
            perpDistance(pt, [x1, y1], [x0, y1]) <= tol ||
            perpDistance(pt, [x0, y1], [x0, y0]) <= tol
          ) {
            return i;
          }
        } else if (tool === 'ellipse') {
          const p0 = s.points[0];
          const p1 = s.points[s.points.length - 1];
          const cx = ((p0[0] + p1[0]) * 0.5) * w;
          const cy = ((p0[1] + p1[1]) * 0.5) * h;
          const rx = Math.abs(p1[0] - p0[0]) * 0.5 * w;
          const ry = Math.abs(p1[1] - p0[1]) * 0.5 * h;
          const tol = Math.max(11, lw + 6);
          if (rx < 1 && ry < 1) {
            if (Math.hypot(cssX - cx, cssY - cy) <= tol) return i;
            continue;
          }
          if (rx < 1) {
            if (perpDistance([cssX, cssY], [cx, cy - ry], [cx, cy + ry]) <= tol) return i;
            continue;
          }
          if (ry < 1) {
            if (perpDistance([cssX, cssY], [cx - rx, cy], [cx + rx, cy]) <= tol) return i;
            continue;
          }
          const dx = cssX - cx;
          const dy = cssY - cy;
          if (Math.abs(dx) > rx + tol || Math.abs(dy) > ry + tol) continue;
          const normR = Math.hypot(dx / rx, dy / ry);
          if (normR < 1e-4) {
            if (Math.min(rx, ry) <= tol) return i;
            continue;
          }
          const gradMag = Math.hypot(dx / (rx * rx), dy / (ry * ry)) / normR;
          const distPx = gradMag > 0 ? Math.abs(normR - 1) / gradMag : Infinity;
          if (distPx <= tol) return i;
        } else if (tool === 'arrow') {
          const p0 = s.points[0];
          const p1 = s.points[s.points.length - 1];
          const x0 = p0[0] * w;
          const y0 = p0[1] * h;
          const x1 = p1[0] * w;
          const y1 = p1[1] * h;
          const tol = Math.max(10, lw + 6);
          if (perpDistance([cssX, cssY], [x0, y0], [x1, y1]) <= tol) return i;
          const dx = x1 - x0;
          const dy = y1 - y0;
          if (Math.hypot(dx, dy) >= 0.5) {
            const angle = Math.atan2(dy, dx);
            const headLen = Math.max(4 * lw, 0.022 * baseDim);
            const spread = 0.5;
            const l1 = [x1 - headLen * Math.cos(angle - spread), y1 - headLen * Math.sin(angle - spread)];
            const l2 = [x1 - headLen * Math.cos(angle + spread), y1 - headLen * Math.sin(angle + spread)];
            if (
              perpDistance([cssX, cssY], [x1, y1], l1) <= tol ||
              perpDistance([cssX, cssY], [x1, y1], l2) <= tol
            ) {
              return i;
            }
          }
        } else if (tool === 'pen') {
          const pts = s.points;
          const tol = Math.max(10, lw + 6);
          if (pts.length === 1) {
            if (Math.hypot(cssX - pts[0][0] * w, cssY - pts[0][1] * h) <= tol) return i;
          } else {
            for (let j = 0; j < pts.length - 1; j++) {
              const a = [pts[j][0] * w, pts[j][1] * h];
              const b = [pts[j + 1][0] * w, pts[j + 1][1] * h];
              if (perpDistance([cssX, cssY], a, b) <= tol) return i;
            }
          }
        }
      }
      return -1;
    }

    _hitTestTextStroke(cssX, cssY) {
      const w = this._cssW;
      const h = this._cssH;
      if (w <= 0 || h <= 0) return -1;
      for (let i = this._strokes.length - 1; i >= 0; i--) {
        const s = this._strokes[i];
        if (!s || s.tool !== 'text' || !Array.isArray(s.points) || s.points.length === 0) continue;
        const layout = getTextLayout(this._ctx, s, w, h);
        if (
          cssX >= layout.pillX - 6 &&
          cssX <= layout.pillX + layout.pillW + 6 &&
          cssY >= layout.pillY - 6 &&
          cssY <= layout.pillY + layout.pillH + 6
        ) {
          return i;
        }
      }
      return -1;
    }

    _editExistingTextStroke(index) {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= this._strokes.length ||
        !this._strokes[index] ||
        this._strokes[index].tool !== 'text'
      ) {
        return false;
      }
      this._cancelActiveStroke();
      this._finishTextInput(true);
      if (
        index >= this._strokes.length ||
        !this._strokes[index] ||
        this._strokes[index].tool !== 'text'
      ) {
        return false;
      }
      if (this._tool === 'select') {
        this._selectedIndex = index;
      }
      this._openTextInput(this._strokes[index].points[0], index);
      return true;
    }

    _eventToCss(e) {
      const rect = this._canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return [0, 0];
      return [e.clientX - rect.left, e.clientY - rect.top];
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

      if (this._tool === 'select') {
        this._finishTextInput(true);
        const [cssX, cssY] = this._eventToCss(e);
        const handle = this._hitTestHandle(cssX, cssY);
        if (handle) {
          e.preventDefault();
          const stroke = this._strokes[this._selectedIndex];
          const origPoints = stroke.points.map((p) => [p[0], p[1]]);
          let anchor;
          if (stroke.tool === 'arrow') {
            anchor = handle.id === 'start' ? origPoints[origPoints.length - 1] : origPoints[0];
          } else {
            const minNx = Math.min(origPoints[0][0], origPoints[origPoints.length - 1][0]);
            const maxNx = Math.max(origPoints[0][0], origPoints[origPoints.length - 1][0]);
            const minNy = Math.min(origPoints[0][1], origPoints[origPoints.length - 1][1]);
            const maxNy = Math.max(origPoints[0][1], origPoints[origPoints.length - 1][1]);
            if (handle.id === 'nw') anchor = [maxNx, maxNy];
            else if (handle.id === 'ne') anchor = [minNx, maxNy];
            else if (handle.id === 'sw') anchor = [maxNx, minNy];
            else anchor = [minNx, minNy];
          }
          this._dragState = {
            mode: 'handle',
            index: this._selectedIndex,
            handleId: handle.id,
            cursorClass: handle.cursorClass,
            tool: stroke.tool,
            anchor: [anchor[0], anchor[1]],
            startCssX: cssX,
            startCssY: cssY,
            origPoints,
            beforeSnapshot: cloneStrokes(this._strokes),
            moved: false,
          };
          this._pointerId = e.pointerId;
          try {
            this._canvas.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          this._updateCanvasClasses();
          this._redraw();
          return;
        }
        const hit = this._hitTestStroke(cssX, cssY);
        if (hit >= 0) {
          e.preventDefault();
          this._selectedIndex = hit;
          const hitStroke = this._strokes[hit];
          let origPoints = hitStroke.points.map((p) => [p[0], p[1]]);
          if (hitStroke.tool === 'text' && this._cssW > 0 && this._cssH > 0) {
            const layout = getTextLayout(this._ctx, hitStroke, this._cssW, this._cssH);
            const clampedNx = round4(clamp01(layout.pillX / this._cssW));
            const clampedNy = round4(clamp01(layout.pillY / this._cssH));
            if (
              Math.abs(clampedNx - origPoints[0][0]) > 1e-4 ||
              Math.abs(clampedNy - origPoints[0][1]) > 1e-4
            ) {
              origPoints = [[clampedNx, clampedNy]];
            }
          } else if (hitStroke.tool === 'pin' && this._cssW > 0 && this._cssH > 0) {
            const { cx, cy } = getPinCenter(hitStroke, this._cssW, this._cssH);
            const clampedNx = round4(clamp01(cx / this._cssW));
            const clampedNy = round4(clamp01(cy / this._cssH));
            if (
              Math.abs(clampedNx - origPoints[0][0]) > 1e-4 ||
              Math.abs(clampedNy - origPoints[0][1]) > 1e-4
            ) {
              origPoints = [[clampedNx, clampedNy]];
            }
          }
          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (const p of origPoints) {
            if (p[0] < minX) minX = p[0];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] < minY) minY = p[1];
            if (p[1] > maxY) maxY = p[1];
          }
          this._dragState = {
            mode: 'body',
            index: hit,
            startCssX: cssX,
            startCssY: cssY,
            minX,
            maxX,
            minY,
            maxY,
            origPoints,
            beforeSnapshot: cloneStrokes(this._strokes),
            moved: false,
          };
          this._pointerId = e.pointerId;
          try {
            this._canvas.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          this._updateCanvasClasses();
          this._redraw();
          this._syncToolbar();
        } else if (this._selectedIndex !== -1) {
          this._selectedIndex = -1;
          this._hoverHandleCursor = null;
          this._updateCanvasClasses();
          this._redraw();
          this._syncToolbar();
        }
        return;
      }

      if (this._tool === 'pin') {
        e.preventDefault();
        this._finishTextInput(true);
        this._pushUndoSnapshot();
        this._strokes.push({
          tool: 'pin',
          color: this._color,
          width: this._width,
          points: [[round4(pt[0]), round4(pt[1])]],
          pinNumber: this._nextPinNumber(),
        });
        this._redraw();
        this._syncToolbar();
        this._emitChange();
        return;
      }

      if (this._tool === 'text') {
        e.preventDefault();
        e.stopPropagation();
        this._finishTextInput(true);
        const [cssX, cssY] = this._eventToCss(e);
        const hitText = this._hitTestTextStroke(cssX, cssY);
        if (hitText >= 0) {
          this._editExistingTextStroke(hitText);
          return;
        }
        this._openTextInput(pt, -1);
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
      this._lastDrawClient = [e.clientX, e.clientY];
      if (this._tool === 'blur') {
        const blurStroke = {
          tool: 'blur',
          points: [startPt, startPt],
        };
        if (this._blurStyle === 'fine' || this._blurStyle === 'blackout') {
          blurStroke.blurStyle = this._blurStyle;
        }
        this._activeStroke = blurStroke;
      } else {
        this._activeStroke = {
          tool: this._tool,
          color: this._color,
          width: this._width,
          points: this._tool === 'pen' ? [startPt] : [startPt, startPt],
        };
      }
      this._redraw();
    }

    _handlePointerMove(e) {
      if (this._dragState && e.pointerId === this._pointerId) {
        e.preventDefault();
        const [cssX, cssY] = this._eventToCss(e);
        const dx = cssX - this._dragState.startCssX;
        const dy = cssY - this._dragState.startCssY;
        if (Math.hypot(dx, dy) >= 1) {
          this._dragState.moved = true;
        }
        const stroke = this._strokes[this._dragState.index];
        if (stroke) {
          if (this._dragState.mode === 'handle') {
            const rawPt = this._eventToNorm(e);
            const targetPt = e.shiftKey
              ? this._constrainPoint(this._dragState.tool, this._dragState.anchor, rawPt)
              : [round4(clamp01(rawPt[0])), round4(clamp01(rawPt[1]))];
            const anchorPt = [round4(clamp01(this._dragState.anchor[0])), round4(clamp01(this._dragState.anchor[1]))];
            if (this._dragState.tool === 'arrow') {
              if (this._dragState.handleId === 'start') {
                stroke.points = [targetPt, anchorPt];
              } else {
                stroke.points = [anchorPt, targetPt];
              }
            } else {
              stroke.points = [anchorPt, targetPt];
              const prod = (targetPt[0] - anchorPt[0]) * (targetPt[1] - anchorPt[1]);
              if (prod !== 0) {
                this._dragState.cursorClass = prod > 0 ? 'an-handle-nwse' : 'an-handle-nesw';
                this._updateCanvasClasses();
              }
            }
          } else {
            const rawDnx = this._cssW > 0 ? dx / this._cssW : 0;
            const rawDny = this._cssH > 0 ? dy / this._cssH : 0;
            const dnx = Math.max(-this._dragState.minX, Math.min(1 - this._dragState.maxX, rawDnx));
            const dny = Math.max(-this._dragState.minY, Math.min(1 - this._dragState.maxY, rawDny));
            stroke.points = this._dragState.origPoints.map((p) => [
              round4(clamp01(p[0] + dnx)),
              round4(clamp01(p[1] + dny)),
            ]);
          }
        }
        this._redraw();
        return;
      }

      if (this._enabled && this._tool === 'select' && !this._activeStroke) {
        const [cssX, cssY] = this._eventToCss(e);
        const handle = this._hitTestHandle(cssX, cssY);
        const nextCursor = handle ? handle.cursorClass : null;
        if (nextCursor !== this._hoverHandleCursor) {
          this._hoverHandleCursor = nextCursor;
          this._updateCanvasClasses();
        }
        if (handle) {
          this._canvas.classList.remove('an-hover-stroke');
        } else {
          const over = this._hitTestStroke(cssX, cssY) >= 0;
          this._canvas.classList.toggle('an-hover-stroke', over);
        }
        return;
      }

      if (!this._activeStroke || e.pointerId !== this._pointerId) return;
      e.preventDefault();
      this._lastDrawClient = [e.clientX, e.clientY];
      const pt = this._eventToNorm(e);
      if (this._activeStroke.tool === 'pen') {
        const pts = this._activeStroke.points;
        const last = pts[pts.length - 1];
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 0.002) {
          pts.push([round4(pt[0]), round4(pt[1])]);
          this._redraw();
        }
      } else {
        const endPt = e.shiftKey
          ? this._constrainPoint(this._activeStroke.tool, this._activeStroke.points[0], pt)
          : [round4(pt[0]), round4(pt[1])];
        this._activeStroke.points[1] = endPt;
        this._redraw();
      }
    }

    _handlePointerUp(e) {
      if (this._dragState && e.pointerId === this._pointerId) {
        e.preventDefault();
        const drag = this._dragState;
        this._dragState = null;
        this._pointerId = null;
        try {
          if (this._canvas.hasPointerCapture(e.pointerId)) {
            this._canvas.releasePointerCapture(e.pointerId);
          }
        } catch {
          // ignore
        }
        this._updateCanvasClasses();
        if (drag.moved) {
          const stroke = this._strokes[drag.index];
          let degenerate = false;
          if (
            drag.mode === 'handle' &&
            stroke &&
            (stroke.tool === 'arrow' ||
              stroke.tool === 'rect' ||
              stroke.tool === 'ellipse' ||
              stroke.tool === 'blur') &&
            Array.isArray(stroke.points) &&
            stroke.points.length >= 2
          ) {
            const p0 = stroke.points[0];
            const p1 = stroke.points[stroke.points.length - 1];
            if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 0.004) {
              degenerate = true;
            }
          }
          if (degenerate) {
            stroke.points = drag.origPoints.map((p) => [p[0], p[1]]);
            this._redraw();
          } else {
            if (drag.mode === 'body' && stroke && this._cssW > 0 && this._cssH > 0) {
              if (stroke.tool === 'text') {
                const layout = getTextLayout(this._ctx, stroke, this._cssW, this._cssH);
                stroke.points = [
                  [round4(clamp01(layout.pillX / this._cssW)), round4(clamp01(layout.pillY / this._cssH))],
                ];
              } else if (stroke.tool === 'pin') {
                const { cx, cy } = getPinCenter(stroke, this._cssW, this._cssH);
                stroke.points = [
                  [round4(clamp01(cx / this._cssW)), round4(clamp01(cy / this._cssH))],
                ];
              }
            }
            this._pushUndoSnapshot(drag.beforeSnapshot);
            this._redraw();
            this._syncToolbar();
            this._emitChange();
          }
        } else {
          const stroke = this._strokes[drag.index];
          if (stroke) {
            const orig = drag.beforeSnapshot && drag.beforeSnapshot[drag.index];
            stroke.points = (orig ? orig.points : drag.origPoints).map((p) => [p[0], p[1]]);
          }
          this._redraw();
        }
        return;
      }

      if (!this._activeStroke || e.pointerId !== this._pointerId) return;
      e.preventDefault();
      const pt = this._eventToNorm(e);
      const stroke = this._activeStroke;
      const lastClient = this._lastDrawClient;
      this._activeStroke = null;
      this._lastDrawClient = null;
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
        this._pushUndoSnapshot();
        this._strokes.push(stroke);
        this._redraw();
        this._syncToolbar();
        this._emitChange();
      } else {
        const sameAsLastMove =
          lastClient &&
          Number.isFinite(e.clientX) &&
          Number.isFinite(e.clientY) &&
          e.clientX === lastClient[0] &&
          e.clientY === lastClient[1] &&
          (stroke.points[1][0] !== stroke.points[0][0] || stroke.points[1][1] !== stroke.points[0][1]);
        if (!sameAsLastMove) {
          stroke.points[1] = e.shiftKey
            ? this._constrainPoint(stroke.tool, stroke.points[0], pt)
            : [round4(pt[0]), round4(pt[1])];
        }
        const dx = stroke.points[1][0] - stroke.points[0][0];
        const dy = stroke.points[1][1] - stroke.points[0][1];
        if (Math.hypot(dx, dy) >= 0.004) {
          this._pushUndoSnapshot();
          this._strokes.push(stroke);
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

    _handleDblClick(e) {
      if (!this._enabled || (this._tool !== 'select' && this._tool !== 'text')) return;
      this._syncSize();
      const [cssX, cssY] = this._eventToCss(e);
      if (this._textInput && this._editingTextIndex >= 0) {
        const curHit = this._hitTestTextStroke(cssX, cssY);
        if (curHit === this._editingTextIndex) return;
      }
      this._finishTextInput(true);
      const hit =
        this._tool === 'text' ? this._hitTestTextStroke(cssX, cssY) : this._hitTestStroke(cssX, cssY);
      if (hit >= 0 && this._strokes[hit] && this._strokes[hit].tool === 'text') {
        e.preventDefault();
        e.stopPropagation();
        this._editExistingTextStroke(hit);
      }
    }

    _cancelActiveStroke() {
      if (this._pointerId !== null) {
        try {
          if (
            typeof this._canvas.hasPointerCapture === 'function' &&
            this._canvas.hasPointerCapture(this._pointerId)
          ) {
            this._canvas.releasePointerCapture(this._pointerId);
          } else if (typeof this._canvas.releasePointerCapture === 'function') {
            this._canvas.releasePointerCapture(this._pointerId);
          }
        } catch {
          // ignore
        }
      }
      if (this._dragState) {
        this._strokes = this._dragState.beforeSnapshot;
        this._dragState = null;
      }
      this._activeStroke = null;
      this._lastDrawClient = null;
      this._pointerId = null;
      this._hoverHandleCursor = null;
      this._updateCanvasClasses();
      this._redraw();
    }

    _getMeasureCtx() {
      if (!this._measureCtx) {
        try {
          const c = document.createElement('canvas');
          this._measureCtx = c.getContext('2d');
        } catch {
          this._measureCtx = null;
        }
      }
      return this._measureCtx || this._ctx;
    }

    _openTextInput(normPt, editIndex = -1) {
      const isEdit =
        Number.isInteger(editIndex) &&
        editIndex >= 0 &&
        editIndex < this._strokes.length &&
        this._strokes[editIndex] &&
        this._strokes[editIndex].tool === 'text';
      const existing = isEdit ? this._strokes[editIndex] : null;
      const strokeColor = existing ? existing.color : this._color;
      const strokeWidth = existing ? existing.width : this._width;

      const input = document.createElement('textarea');
      input.rows = 1;
      input.className = 'an-text-input';
      input.placeholder = 'Label…';
      if (existing) {
        input.value = typeof existing.text === 'string' ? existing.text : '';
      }
      const rawNx = String(round4(clamp01(normPt[0])));
      const rawNy = String(round4(clamp01(normPt[1])));
      input.dataset.rawNx = rawNx;
      input.dataset.rawNy = rawNy;
      input.dataset.nx = rawNx;
      input.dataset.ny = rawNy;
      input.dataset.width = String(strokeWidth);
      this._applyTextInputColor(input, strokeColor);

      if (isEdit) {
        this._editingTextIndex = editIndex;
      }

      let finished = false;
      const finish = (commit) => {
        if (finished) return;
        finished = true;
        if (this._textInput === input) this._textInput = null;
        if (isEdit && this._editingTextIndex === editIndex) {
          this._editingTextIndex = -1;
        }
        const value = input.value.replace(/\r\n?/g, '\n').trim();
        if (input.parentNode) input.parentNode.removeChild(input);

        if (isEdit) {
          const target = this._strokes[editIndex];
          if (commit && target && target.tool === 'text') {
            const nextColor = input.dataset.color || target.color;
            const nextWidth = Number(input.dataset.width) > 0 ? Number(input.dataset.width) : target.width;
            if (value.length === 0) {
              this._pushUndoSnapshot();
              this._strokes.splice(editIndex, 1);
              if (this._selectedIndex === editIndex) {
                this._selectedIndex = -1;
                this._hoverHandleCursor = null;
                this._updateCanvasClasses();
              } else if (this._selectedIndex > editIndex) {
                this._selectedIndex -= 1;
              }
              this._redraw();
              this._syncToolbar();
              this._emitChange();
              return;
            }
            if (value !== target.text || nextColor !== target.color || nextWidth !== target.width) {
              this._pushUndoSnapshot();
              target.text = value;
              target.color = nextColor;
              target.width = nextWidth;
              if (this._cssW > 0 && this._cssH > 0) {
                const layout = getTextLayout(this._getMeasureCtx(), target, this._cssW, this._cssH);
                target.points = [
                  [round4(clamp01(layout.pillX / this._cssW)), round4(clamp01(layout.pillY / this._cssH))],
                ];
              }
              this._redraw();
              this._syncToolbar();
              this._emitChange();
              return;
            }
          }
          this._redraw();
          this._syncToolbar();
          return;
        }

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
          const nextColor = input.dataset.color || this._color;
          const nextWidth = Number(input.dataset.width) > 0 ? Number(input.dataset.width) : this._width;
          const stroke = {
            tool: 'text',
            color: nextColor,
            width: nextWidth,
            points: [[round4(clamp01(nx)), round4(clamp01(ny))]],
            text: value,
          };
          if (this._cssW > 0 && this._cssH > 0) {
            const layout = getTextLayout(this._getMeasureCtx(), stroke, this._cssW, this._cssH);
            stroke.points = [
              [round4(clamp01(layout.pillX / this._cssW)), round4(clamp01(layout.pillY / this._cssH))],
            ];
          }
          this._pushUndoSnapshot();
          this._strokes.push(stroke);
          this._redraw();
          this._syncToolbar();
          this._emitChange();
        } else {
          this._redraw();
          this._syncToolbar();
        }
      };

      input._finish = finish;
      input.addEventListener('input', () => this._positionTextInput());
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter' && !ev.shiftKey) {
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
      if (typeof input.focus === 'function') {
        try {
          input.focus({ preventScroll: true });
        } catch {
          input.focus();
        }
      }
      if (isEdit && typeof input.select === 'function') {
        input.select();
      }
      this._redraw();
      this._syncToolbar();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (this._textInput === input && typeof input.focus === 'function') {
            try {
              input.focus({ preventScroll: true });
            } catch {
              input.focus();
            }
            if (isEdit && typeof input.select === 'function') {
              input.select();
            }
          }
        });
      }
    }

    _positionTextInput() {
      const input = this._textInput;
      if (!input || this._cssW <= 0 || this._cssH <= 0) return;
      const rawNx = Number(input.dataset.rawNx ?? input.dataset.nx);
      const rawNy = Number(input.dataset.rawNy ?? input.dataset.ny);
      const margin = 4;
      const baseDim = Math.min(this._cssW, this._cssH);
      const widthRel = Number(input.dataset.width) > 0 ? Number(input.dataset.width) : this._width;
      const fontSize = Math.max(12, textFontScale(widthRel) * baseDim);
      const font = `600 ${fontSize}px "Bahnschrift", "DIN Alternate", system-ui, sans-serif`;
      const lineH = Math.round(fontSize * 1.24);
      const padX = Math.max(6, Math.round(fontSize * 0.40));
      const padY = Math.max(4, Math.round(fontSize * 0.30));
      const radius = Math.max(4, fontSize * 0.28);
      const padXPx = padX;
      const padYPx = padY;
      const radiusPx = Math.round(radius);
      const maxPillW = Math.max(1, this._cssW - margin * 2);
      const maxWrapW = Math.min(Math.max(1, maxPillW - padX * 2), Math.max(48, this._cssW - 16 - padX * 2));
      const val = typeof input.value === 'string' ? input.value.replace(/\r\n?/g, '\n') : '';

      const measureCtx = this._getMeasureCtx();
      const hasMeasure = Boolean(measureCtx && typeof measureCtx.measureText === 'function');
      const measure = (text) => {
        if (!text) return 0;
        if (hasMeasure) {
          const metrics = measureCtx.measureText(text);
          if (metrics && Number.isFinite(metrics.width)) return metrics.width;
        }
        return text.length * fontSize * 0.6;
      };

      let wrapped;
      if (hasMeasure) {
        measureCtx.save();
        measureCtx.font = font;
        wrapped = wrapTextLines(val, measure, maxWrapW);
        measureCtx.restore();
      } else {
        wrapped = wrapTextLines(val, measure, maxWrapW);
      }

      const lines = wrapped.lines;
      const maxLineW = wrapped.maxLineW;

      const minBoxW = Math.min(68, maxPillW);
      const boxW = Math.min(maxPillW, Math.max(minBoxW, Math.ceil(maxLineW) + Math.round(padX * 2) + 26));
      const neededH = Math.ceil(lines.length * lineH + padYPx * 2 + 2);
      const maxAvailH = Math.max(Math.ceil(lineH + padYPx * 2 + 2), this._cssH - margin * 2);
      const boxH = Math.min(maxAvailH, neededH);

      const maxLeft = Math.max(margin, this._cssW - boxW - margin);
      const left = Math.min(maxLeft, Math.max(margin, Math.round(rawNx * this._cssW)));
      const maxTop = Math.max(margin, this._cssH - boxH - margin);
      const top = Math.min(maxTop, Math.max(margin, Math.round(rawNy * this._cssH)));

      input.style.fontSize = `${fontSize}px`;
      input.style.lineHeight = `${lineH}px`;
      input.style.padding = `${padYPx}px ${padXPx}px`;
      input.style.borderRadius = `${radiusPx}px`;
      input.style.width = `${boxW}px`;
      input.style.height = `${boxH}px`;
      input.style.left = `${left}px`;
      input.style.top = `${top}px`;
      input.style.maxWidth = `${maxPillW}px`;
      input.style.overflowY = neededH > maxAvailH ? 'auto' : 'hidden';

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
      if (document.querySelector('#session-menu:not(.hidden)')) return;
      const activeEl = document.activeElement;
      if (
        (Cutmark.utils && Cutmark.utils.isEditableElement && Cutmark.utils.isEditableElement(activeEl)) ||
        (activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable))
      ) {
        return;
      }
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
      if (
        this._tool === 'select' &&
        this._selectedIndex >= 0 &&
        this._selectedIndex < this._strokes.length &&
        !this._textInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        const activeRole = activeEl && typeof activeEl.getAttribute === 'function' ? activeEl.getAttribute('role') : null;
        if (activeRole === 'slider' || activeRole === 'menuitem' || activeRole === 'menuitemcheckbox') {
          return;
        }
        const stroke = this._strokes[this._selectedIndex];
        if (stroke && Array.isArray(stroke.points) && stroke.points.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const px = e.shiftKey ? 10 : 1;
          let dxPx = 0;
          let dyPx = 0;
          if (e.key === 'ArrowLeft') dxPx = -px;
          else if (e.key === 'ArrowRight') dxPx = px;
          else if (e.key === 'ArrowUp') dyPx = -px;
          else if (e.key === 'ArrowDown') dyPx = px;

          const rawDnx = dxPx / Math.max(1, this._cssW);
          const rawDny = dyPx / Math.max(1, this._cssH);

          let basePoints = stroke.points.map((p) => [Number(p[0]), Number(p[1])]);
          if (stroke.tool === 'text' && this._cssW > 0 && this._cssH > 0) {
            const layout = getTextLayout(this._ctx, stroke, this._cssW, this._cssH);
            basePoints = [[round4(clamp01(layout.pillX / this._cssW)), round4(clamp01(layout.pillY / this._cssH))]];
          } else if (stroke.tool === 'pin' && this._cssW > 0 && this._cssH > 0) {
            const { cx, cy } = getPinCenter(stroke, this._cssW, this._cssH);
            basePoints = [[round4(clamp01(cx / this._cssW)), round4(clamp01(cy / this._cssH))]];
          }

          let minX = Infinity;
          let maxX = -Infinity;
          let minY = Infinity;
          let maxY = -Infinity;
          for (const p of basePoints) {
            if (p[0] < minX) minX = p[0];
            if (p[0] > maxX) maxX = p[0];
            if (p[1] < minY) minY = p[1];
            if (p[1] > maxY) maxY = p[1];
          }

          const dnx = Math.max(-minX, Math.min(1 - maxX, rawDnx));
          const dny = Math.max(-minY, Math.min(1 - maxY, rawDny));

          const nextPoints = basePoints.map((p) => [
            round4(clamp01(p[0] + dnx)),
            round4(clamp01(p[1] + dny)),
          ]);

          let moved = false;
          for (let i = 0; i < nextPoints.length; i++) {
            if (
              Math.abs(nextPoints[i][0] - stroke.points[i][0]) > 1e-6 ||
              Math.abs(nextPoints[i][1] - stroke.points[i][1]) > 1e-6
            ) {
              moved = true;
              break;
            }
          }

          if (moved) {
            this._pushUndoSnapshot();
            stroke.points = nextPoints;
            this._redraw();
            this._syncToolbar();
            this._emitChange();
          }
          return;
        }
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        this._selectedIndex >= 0 &&
        this._selectedIndex < this._strokes.length
      ) {
        e.preventDefault();
        this._pushUndoSnapshot();
        this._strokes.splice(this._selectedIndex, 1);
        this._selectedIndex = -1;
        this._hoverHandleCursor = null;
        this._updateCanvasClasses();
        this._redraw();
        this._syncToolbar();
        this._emitChange();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && typeof e.key === 'string' && e.key.length === 1) {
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
