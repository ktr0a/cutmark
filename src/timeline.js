/* Cutmark — zoomable canvas timeline: cached waveform, Shift+drag ranges, stacked range lanes, clustered markers + popover, minimap ticks, and live scrub preview */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const { clamp, formatTimecode, noteDisplayColor } = Cutmark.utils;

  const TRACK_PAD_X = 8;
  const RANGE_LANE_H = 5;
  const RANGE_MAX_LANES = 3;
  const MARKERS_H = 24;
  const CLUSTER_PX = 15;

  // Studio v3 surface & waveform tokens
  const COLOR_CANVAS_BG = '#14161a';
  const COLOR_RULER_BG = '#1a1d22';
  const COLOR_MARKER_BG = '#16181d';
  const COLOR_HAIRLINE = 'rgba(255, 255, 255, 0.07)';
  const COLOR_RULER_TICK = 'rgba(255, 255, 255, 0.16)';
  const COLOR_RULER_LABEL = '#8f97a6';
  const COLOR_WAVE_NEUTRAL = 'rgba(148, 156, 170, 0.36)';
  const COLOR_WAVE_PLAYED = 'rgba(46, 184, 166, 0.72)';

  function roundedRectPath(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r || 0, Math.abs(w) / 2, Math.abs(h) / 2));
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, radius);
      return;
    }
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function diamondPath(ctx, cx, cy, r) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
  }

  class Timeline {
    constructor(opts) {
      this.viewportEl = opts.viewportEl;
      this.canvasEl = opts.canvasEl;
      this.ctx = this.canvasEl.getContext('2d');

      this.hoverEl = opts.hoverEl || null;
      this.hoverCanvasEl = opts.hoverCanvasEl || null;
      this.hoverCtx = this.hoverCanvasEl ? this.hoverCanvasEl.getContext('2d') : null;
      this.hoverTcEl = opts.hoverTcEl || null;
      this.hoverFrameEl = opts.hoverFrameEl || null;
      this.hoverNoteEl = opts.hoverNoteEl || null;
      this.hoverAnchorEl = opts.hoverAnchorEl || null;

      this.clusterPopoverEl = opts.clusterPopoverEl || null;

      this.overviewEl = opts.overviewEl || null;
      this.overviewWindowEl = opts.overviewWindowEl || null;
      this.waveformStatusEl = opts.waveformStatusEl || null;
      this.btnLoadWaveform = opts.btnLoadWaveform || null;
      this.zoomReadoutEl = opts.zoomReadoutEl || null;
      this.btnZoomOut = opts.btnZoomOut || null;
      this.btnZoomIn = opts.btnZoomIn || null;
      this.btnZoomFit = opts.btnZoomFit || null;

      this.onScrubStart = opts.onScrubStart || (() => {});
      this.onSeek = opts.onSeek || (() => {});
      this.onScrubEnd = opts.onScrubEnd || (() => {});
      this.onRangeDrag = opts.onRangeDrag || (() => {});
      this.onSelectNote = opts.onSelectNote || (() => {});
      this.onNoteRetimed = opts.onNoteRetimed || null;
      this.onNoteRangeRetime = opts.onNoteRangeRetime || null;
      this.onZoomChange = opts.onZoomChange || (() => {});
      this.onRequestWaveform = opts.onRequestWaveform || (() => {});
      this.isMainPlaying = typeof opts.isMainPlaying === 'function' ? opts.isMainPlaying : () => false;

      this.loaded = false;
      this.uiMode = 'easy';
      this.fps = 30;
      this.startTcFrames = 0;
      this.dropFrame = false;
      this.totalFrames = 1;
      this.duration = 0;
      this.currentFrame = 0;
      this.range = { inFrame: null, outFrame: null };

      this.allNotes = [];
      this.filteredIds = new Set();
      this.activeNoteId = null;

      this.waveformPeaks = null;
      this.waveformPerSecond = 80;

      // Dual offscreen waveform caches (neutral + played teal) built in a single pass per cacheKey
      this._waveNeutralCanvas = null;
      this._wavePlayedCanvas = null;
      this._waveCacheCanvas = null;
      this._waveCacheKey = '';
      this._wavePeaksVersion = 0;

      // Zoomed overview minimap canvas
      this._overviewCanvas = null;
      this._overviewCtx = null;
      this._overviewDirty = false;

      // Cluster popover state
      this._clusterOpen = false;
      this._openClusterKey = null;
      this._openClusterFrame = null;
      this._clusterFocusables = [];

      // Secondary hidden video for live offline hover preview
      this._previewVideo = document.createElement('video');
      this._previewVideo.muted = true;
      this._previewVideo.preload = 'metadata';
      this._previewVideo.playsInline = true;
      this._previewReady = false;
      this._previewSeeking = false;
      this._previewQueuedTime = null;
      this._previewLastReqAt = 0;
      this._previewSeekStartedAt = 0;
      this._previewLastSeekEndAt = 0;
      this._previewLastSeekMs = 0;
      this._previewDrainTimer = null;
      this._previewSeekTimer = null;

      this._previewVideo.addEventListener('loadedmetadata', () => {
        this._previewReady = true;
      });
      this._previewVideo.addEventListener('seeked', () => {
        this._clearPreviewSeekTimer();
        this._previewSeeking = false;
        const finishedAt = performance.now();
        this._previewLastSeekEndAt = finishedAt;
        if (this._previewSeekStartedAt > 0) {
          const elapsed = finishedAt - this._previewSeekStartedAt;
          if (Number.isFinite(elapsed) && elapsed >= 0) {
            this._previewLastSeekMs = elapsed;
          }
          this._previewSeekStartedAt = 0;
        }
        if (this.isMainPlaying()) {
          this._previewQueuedTime = null;
          if (this.hoverCanvasEl) this.hoverCanvasEl.classList.add('hidden');
          return;
        }
        this._paintHoverPreview();
        if (this._previewQueuedTime !== null) {
          const next = this._previewQueuedTime;
          this._previewQueuedTime = null;
          this._seekPreview(next);
        }
      });
      this._previewVideo.addEventListener('error', () => {
        this._clearPreviewSeekTimer();
        this._previewSeeking = false;
        this._previewSeekStartedAt = 0;
        if (this.hoverCanvasEl) this.hoverCanvasEl.classList.add('hidden');
        if (
          this._previewQueuedTime !== null &&
          Number.isFinite(this._previewQueuedTime) &&
          this._previewReady &&
          !this.isMainPlaying()
        ) {
          const next = this._previewQueuedTime;
          this._previewQueuedTime = null;
          this._seekPreview(next);
        } else {
          this._previewQueuedTime = null;
        }
      });

      this.zoom = 1;
      this.viewStart = 0;

      this._width = 0;
      this._height = 0;
      this._dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      this._raf = null;

      // Pointer drag state: 'scrub' | 'range-paint' | 'handle-in' | 'handle-out' | 'retime-note' | 'retime-range' | 'canvas-pan' | null
      this._dragMode = null;
      this._dragPointerId = null;
      this._rangeAnchorFrame = null;
      this._pendingRetime = null;
      this._pendingRangeRetime = null;
      this._panStartX = 0;
      this._panStartViewStart = 0;
      this._panningOverview = false;
      this._overviewPointerId = null;
      this._panOffsetFrac = 0;
      this._hoverX = null;
      this._lastClientX = 0;
      this._pointHits = [];
      this._rangeHits = [];

      this._bindEvents();
      this._bindResize();
    }

    get maxFrame() {
      return Math.max(0, this.totalFrames - 1);
    }

    get viewSpan() {
      return Math.max(1, this.totalFrames / this.zoom);
    }

    get maxZoom() {
      return Math.max(20, Math.min(400, Math.ceil(this.totalFrames / 25)));
    }

    _getRulerH() {
      return this._width <= 640 ? 24 : 20;
    }

    _invalidateWaveCache() {
      this._waveCacheKey = '';
    }

    _releaseWaveCache() {
      this._waveCacheKey = '';
      if (this._waveNeutralCanvas) {
        this._waveNeutralCanvas.width = 0;
        this._waveNeutralCanvas.height = 0;
      }
      if (this._wavePlayedCanvas) {
        this._wavePlayedCanvas.width = 0;
        this._wavePlayedCanvas.height = 0;
      }
    }

    setUiMode(mode) {
      this.uiMode = mode === 'advanced' ? 'advanced' : 'easy';
      this._overviewDirty = true;
      this._renderOverviewTicks();
      this.requestRender();
    }

    setTimecodeDisplay({ startTcFrames = 0, dropFrame = false } = {}) {
      this.startTcFrames = Math.max(0, Math.round(Number(startTcFrames) || 0));
      this.dropFrame = Boolean(dropFrame);
      this.requestRender();
    }

    _exactFps() {
      return Cutmark.utils && typeof Cutmark.utils.exactFps === 'function'
        ? Cutmark.utils.exactFps(this.fps)
        : this.fps || 30;
    }

    _fmtTc(frame) {
      if (Cutmark.utils && typeof Cutmark.utils.formatSessionTimecode === 'function') {
        return Cutmark.utils.formatSessionTimecode(frame, this.fps, {
          startTcFrames: this.startTcFrames,
          dropFrame: this.dropFrame,
        });
      }
      return formatTimecode(frame, this.fps);
    }

    setVideo({ blobUrl, fps, duration, totalFrames, savedZoom = 1, initialFrame = 0 }) {
      this.loaded = true;
      this.fps = fps || 30;
      const rate = this._exactFps();
      this.duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
      this.totalFrames = Math.max(1, totalFrames || Math.round(this.duration * rate) || 1);
      this.currentFrame = clamp(Math.round(initialFrame || 0), 0, this.maxFrame);
      this.range = { inFrame: null, outFrame: null };
      this.waveformPeaks = null;
      this._wavePeaksVersion += 1;
      this._releaseWaveCache();
      this._closeClusterPopover();
      this._pendingRetime = null;
      this._pendingRangeRetime = null;
      this.viewStart = 0;
      this.zoom = clamp(Number(savedZoom) || 1, 1, this.maxZoom);
      if (this.zoom > 1) {
        this._ensurePlayheadVisible();
      }

      this._previewReady = false;
      this._previewSeeking = false;
      this._previewQueuedTime = null;
      this._previewSeekStartedAt = 0;
      this._previewLastSeekEndAt = 0;
      this._previewLastSeekMs = 0;
      this._clearPreviewSeekTimer();
      if (this._previewDrainTimer) {
        clearTimeout(this._previewDrainTimer);
        this._previewDrainTimer = null;
      }
      if (blobUrl) {
        this._previewVideo.src = blobUrl;
        this._previewVideo.load();
      }

      this._overviewDirty = true;
      this._syncZoomUi();
      this.requestRender();
    }

    _clearPreviewSeekTimer() {
      if (this._previewSeekTimer) {
        clearTimeout(this._previewSeekTimer);
        this._previewSeekTimer = null;
      }
    }

    destroy() {
      this._clearPreviewSeekTimer();
      if (this._previewDrainTimer) {
        clearTimeout(this._previewDrainTimer);
        this._previewDrainTimer = null;
      }
      if (this._raf !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this._raf);
        this._raf = null;
      }
      this._closeClusterPopover();
      this._pendingRetime = null;
      this._pendingRangeRetime = null;
      this._releaseWaveCache();
    }

    updateTiming({ fps, totalFrames, duration }) {
      if (!this.loaded) return;
      const frac = this.totalFrames > 0 ? this.viewStart / this.totalFrames : 0;
      this.fps = fps || this.fps;
      if (Number.isFinite(duration) && duration > 0) {
        this.duration = duration;
      }
      this.totalFrames = Math.max(1, totalFrames || this.totalFrames);
      this.viewStart = clamp(frac * this.totalFrames, 0, Math.max(0, this.totalFrames - this.viewSpan));
      this._invalidateWaveCache();
      this._overviewDirty = true;
      this._syncZoomUi();
      this.requestRender();
    }

    setWaveformState(state, detail) {
      const statusEl = this.waveformStatusEl;
      const btnEl = this.btnLoadWaveform;
      if (state === 'loading') {
        if (statusEl) {
          statusEl.textContent = detail || 'Decoding waveform…';
          statusEl.classList.remove('hidden');
        }
        if (btnEl) btnEl.classList.add('hidden');
      } else if (state === 'deferred') {
        if (statusEl) {
          statusEl.textContent = '';
          statusEl.classList.add('hidden');
        }
        if (btnEl) btnEl.classList.remove('hidden');
      } else if (state === 'unavailable') {
        this.waveformPeaks = null;
        this._releaseWaveCache();
        if (statusEl) {
          statusEl.textContent = detail || 'No audio track';
          statusEl.classList.remove('hidden');
        }
        if (btnEl) btnEl.classList.add('hidden');
      } else {
        if (statusEl) {
          statusEl.textContent = '';
          statusEl.classList.add('hidden');
        }
        if (btnEl) btnEl.classList.add('hidden');
      }
      this.requestRender();
    }

    setWaveform(peaks, perSecond) {
      this.waveformPeaks = peaks || null;
      this.waveformPerSecond = perSecond || 80;
      this._wavePeaksVersion += 1;
      if (!this.waveformPeaks) {
        this._releaseWaveCache();
      } else {
        this._invalidateWaveCache();
        this.setWaveformState('ready');
      }
      this.requestRender();
    }

    setNotes(allNotes, filteredNotes) {
      this._closeClusterPopover();
      this.allNotes = allNotes || [];
      this.filteredIds = new Set((filteredNotes || allNotes || []).map((n) => n.id));
      this._overviewDirty = true;
      this._renderOverviewTicks();
      this.requestRender();
    }

    setCurrentFrame(frame, { followPlayhead = true } = {}) {
      const nextFrame = clamp(Math.round(frame), 0, this.maxFrame);
      const changed = nextFrame !== this.currentFrame;
      this.currentFrame = nextFrame;
      if (followPlayhead && this.zoom > 1 && !this._dragMode && !this._panningOverview) {
        this._ensurePlayheadVisible();
      }
      if (changed && this.zoom > 1.001) {
        this._overviewDirty = true;
      }
      this.requestRender();
    }

    setRange(range) {
      this.range = range || { inFrame: null, outFrame: null };
      this.requestRender();
    }

    setActiveNote(id) {
      if (this.activeNoteId === id) return;
      this.activeNoteId = id;
      this.requestRender();
    }

    setZoom(newZoom, anchorFraction = 0.5, { persist = true } = {}) {
      const clamped = clamp(Number(newZoom) || 1, 1, this.maxZoom);
      const anchorFrame = this.viewStart + anchorFraction * this.viewSpan;
      this.zoom = clamped;
      const newSpan = this.viewSpan;
      this.viewStart = clamp(anchorFrame - anchorFraction * newSpan, 0, Math.max(0, this.totalFrames - newSpan));
      this._invalidateWaveCache();
      this._closeClusterPopover();
      this._overviewDirty = true;
      this._syncZoomUi();
      this.requestRender();
      if (persist) this.onZoomChange(this.zoom);
    }

    stepZoom(factor) {
      const f = Number(factor);
      if (!Number.isFinite(f) || f <= 0) return;
      const playheadFrac = (this.currentFrame - this.viewStart) / this.viewSpan;
      const anchor = playheadFrac >= 0 && playheadFrac <= 1 ? playheadFrac : 0.5;
      this.setZoom(this.zoom * f, anchor);
    }

    fitToView({ persist = true } = {}) {
      this.setZoom(1, 0, { persist });
    }

    zoomToFrameRange(startFrame, endFrame, { persist = true } = {}) {
      const a = clamp(Math.round(Math.min(startFrame, endFrame)), 0, this.maxFrame);
      const b = clamp(Math.round(Math.max(startFrame, endFrame)), 0, this.maxFrame);
      const rawSpan = Math.max(1, b - a);
      const pad = Math.max(2, Math.round(rawSpan * 0.15));
      const paddedSpan = rawSpan + pad * 2;
      const desiredViewSpan = paddedSpan / 0.65;
      const targetZoom = clamp(this.totalFrames / Math.max(1, desiredViewSpan), 1, this.maxZoom);

      this.zoom = targetZoom;
      const newSpan = this.viewSpan;
      const mid = (a + b) / 2;
      this.viewStart = clamp(mid - newSpan / 2, 0, Math.max(0, this.totalFrames - newSpan));
      this._invalidateWaveCache();
      this._closeClusterPopover();
      this._overviewDirty = true;
      this._syncZoomUi();
      this.requestRender();
      if (persist) this.onZoomChange(this.zoom);
    }

    _ensurePlayheadVisible() {
      const span = this.viewSpan;
      const margin = span * 0.08;
      if (this.currentFrame < this.viewStart + margin || this.currentFrame > this.viewStart + span - margin) {
        this.viewStart = clamp(this.currentFrame - span * 0.2, 0, Math.max(0, this.totalFrames - span));
        this._invalidateWaveCache();
        this._syncOverviewBar();
      }
    }

    _ensureOverviewCanvas() {
      if (!this.overviewEl || typeof document === 'undefined') return null;
      if (!this._overviewCanvas) {
        const existing = this.overviewEl.querySelector
          ? this.overviewEl.querySelector('.tl-overview-canvas')
          : null;
        const canvas = existing || document.createElement('canvas');
        canvas.className = 'tl-overview-canvas';
        canvas.style.position = 'absolute';
        canvas.style.inset = '0';
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        canvas.style.pointerEvents = 'none';
        if (!existing) {
          if (this.overviewWindowEl && this.overviewWindowEl.parentNode === this.overviewEl) {
            this.overviewEl.insertBefore(canvas, this.overviewWindowEl);
          } else {
            this.overviewEl.appendChild(canvas);
          }
        }
        this._overviewCanvas = canvas;
        this._overviewCtx = canvas.getContext('2d');
      }
      return this._overviewCanvas;
    }

    _renderOverviewTicks() {
      if (!this.overviewEl || this.zoom <= 1.001) return;
      if (this.overviewEl.classList && this.overviewEl.classList.contains('hidden')) return;
      const canvas = this._ensureOverviewCanvas();
      if (!canvas || !this._overviewCtx) return;

      const rect = this.overviewEl.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) {
        this._overviewDirty = true;
        return;
      }

      const dpr = Math.max(1, this._dpr || 1);
      const pw = Math.max(1, Math.round(rect.width * dpr));
      const ph = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      const ctx = this._overviewCtx;
      ctx.save();
      ctx.clearRect(0, 0, pw, ph);
      ctx.scale(dpr, dpr);

      const w = rect.width;
      const h = rect.height;
      const total = Math.max(1, this.totalFrames);
      const tickH = Math.max(2, h - 4);

      for (const n of this.allNotes) {
        if (!this.filteredIds.has(n.id)) continue;
        const frac = clamp(n.frame, 0, total) / total;
        const x = Math.round(frac * Math.max(0, w - 2));
        ctx.fillStyle = noteDisplayColor(n, this.uiMode);
        ctx.fillRect(x, 2, 2, tickH);
      }

      if (this.loaded) {
        const px = clamp(
          Math.round((this.currentFrame / Math.max(1, this.maxFrame)) * w) + 0.5,
          0.5,
          Math.max(0.5, w - 0.5),
        );
        ctx.strokeStyle = '#22b8a6';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();

        ctx.strokeStyle = '#f2f0eb';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, Math.min(3, h));
        ctx.stroke();
      }

      ctx.restore();
      this._overviewDirty = false;
    }

    _syncZoomUi() {
      const isZoomed = this.zoom > 1.01;
      const canResetZoom = this.zoom > 1.001;
      const label = this.zoom >= 10 ? `${Math.round(this.zoom)}×` : `${this.zoom.toFixed(1)}×`;
      if (this.zoomReadoutEl) {
        this.zoomReadoutEl.textContent = label;
        if (this.zoomReadoutEl.classList) {
          this.zoomReadoutEl.classList.toggle('is-zoomed', canResetZoom);
        }
        this.zoomReadoutEl.title = canResetZoom ? 'Click to fit entire clip (0)' : '';
        if (this.zoomReadoutEl.style) {
          this.zoomReadoutEl.style.cursor = canResetZoom ? 'pointer' : '';
        }
      }
      if (this.overviewEl) {
        this.overviewEl.classList.toggle('hidden', !isZoomed);
      }
      const panelEl = this.viewportEl && this.viewportEl.parentElement;
      if (panelEl && panelEl.classList) {
        panelEl.classList.toggle('has-overview', isZoomed);
        panelEl.classList.toggle('is-zoomed', isZoomed);
      }
      this._syncOverviewBar();
      if (isZoomed) {
        this._renderOverviewTicks();
      }
    }

    _syncOverviewBar() {
      if (!this.overviewWindowEl || this.zoom <= 1.01) return;
      const leftPct = (this.viewStart / this.totalFrames) * 100;
      const widthPct = Math.max(3, (this.viewSpan / this.totalFrames) * 100);
      this.overviewWindowEl.style.left = `${clamp(leftPct, 0, 100 - widthPct)}%`;
      this.overviewWindowEl.style.width = `${widthPct}%`;
    }

    frameToX(frame) {
      const rightX = Math.max(TRACK_PAD_X + 1, this._width - TRACK_PAD_X);
      const usableW = rightX - TRACK_PAD_X;
      return TRACK_PAD_X + ((frame - this.viewStart) / this.viewSpan) * usableW;
    }

    xToFrame(x) {
      const rightX = Math.max(TRACK_PAD_X + 1, this._width - TRACK_PAD_X);
      const usableW = rightX - TRACK_PAD_X;
      const frac = clamp((x - TRACK_PAD_X) / usableW, 0, 1);
      return clamp(Math.round(this.viewStart + frac * this.viewSpan), 0, this.maxFrame);
    }

    _xToVisualFrame(x) {
      const rightX = Math.max(TRACK_PAD_X + 1, this._width - TRACK_PAD_X);
      const usableW = rightX - TRACK_PAD_X;
      const frac = clamp((x - TRACK_PAD_X) / usableW, 0, 1);
      return clamp(Math.round(this.viewStart + frac * this.viewSpan), 0, this.totalFrames);
    }

    requestRender() {
      if (this._raf !== null) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = null;
        this._renderNow();
      });
    }

    _layoutRangeNotes(rangeNotes, w) {
      const items = [];
      for (const n of rangeNotes) {
        const x0 = this.frameToX(n.frame);
        const x1 = this.frameToX(n.endFrame);
        if (x1 < -6 || x0 > w + 6) continue;
        const rx = Math.max(-4, x0);
        const rw = Math.max(8, Math.min(w + 4, x1) - rx);
        items.push({
          note: n,
          rx,
          rw,
          rxEnd: rx + rw,
          lane: 0,
          visible: this.filteredIds.has(n.id),
          active: n.id === this.activeNoteId,
        });
      }

      // Greedy interval packing into up to RANGE_MAX_LANES (3) sub-lanes
      items.sort((a, b) => a.rx - b.rx || a.note.frame - b.note.frame || b.rxEnd - a.rxEnd);
      const laneEnds = new Array(RANGE_MAX_LANES).fill(-Infinity);
      let maxUsedLanes = 0;

      for (const item of items) {
        let chosen = -1;
        for (let l = 0; l < RANGE_MAX_LANES; l++) {
          if (laneEnds[l] + 2 <= item.rx) {
            chosen = l;
            break;
          }
        }
        if (chosen === -1) {
          // More than 3 overlapping ranges: reuse the lane that finishes earliest
          chosen = 0;
          for (let l = 1; l < RANGE_MAX_LANES; l++) {
            if (laneEnds[l] < laneEnds[chosen]) chosen = l;
          }
        }
        item.lane = chosen;
        laneEnds[chosen] = Math.max(laneEnds[chosen], item.rxEnd);
        if (chosen + 1 > maxUsedLanes) maxUsedLanes = chosen + 1;
      }

      const laneCount = Math.min(RANGE_MAX_LANES, maxUsedLanes);
      return { items, laneCount };
    }

    _clusterPoints(items, visible) {
      const clusters = [];
      for (const item of items) {
        const last = clusters[clusters.length - 1];
        if (last && item.x - last.anchorX <= CLUSTER_PX) {
          last.items.push(item);
          last.cx = last.items.reduce((s, it) => s + it.x, 0) / last.items.length;
        } else {
          clusters.push({
            anchorX: item.x,
            cx: item.x,
            visible,
            items: [item],
          });
        }
      }
      return clusters;
    }

    _ensureWaveCache(w, h) {
      const peaks = this.waveformPeaks;
      if (!peaks || !peaks.length) return false;
      if (typeof document === 'undefined' || !document.createElement) return false;

      const dpr = Math.max(1, this._dpr || 1);
      const rulerH = this._getRulerH();
      const pw = Math.max(1, Math.round(w * dpr));
      const ph = Math.max(1, Math.round(h * dpr));
      const key = `${pw}|${ph}|${dpr}|${rulerH}|${this.viewStart.toFixed(4)}|${this.viewSpan.toFixed(4)}|${this.fps}|${this.waveformPerSecond}|${this._wavePeaksVersion}|${peaks.length}`;

      if (this._waveCacheKey === key && this._waveNeutralCanvas && this._wavePlayedCanvas) {
        return true;
      }

      if (!this._waveNeutralCanvas) {
        this._waveNeutralCanvas = document.createElement('canvas');
        this._waveCacheCanvas = this._waveNeutralCanvas;
      }
      if (!this._wavePlayedCanvas) {
        this._wavePlayedCanvas = document.createElement('canvas');
      }

      const nc = this._waveNeutralCanvas;
      const pc = this._wavePlayedCanvas;
      if (nc.width !== pw || nc.height !== ph) {
        nc.width = pw;
        nc.height = ph;
      }
      if (pc.width !== pw || pc.height !== ph) {
        pc.width = pw;
        pc.height = ph;
      }

      const nctx = nc.getContext('2d');
      const pctx = pc.getContext('2d');
      if (!nctx || !pctx) return false;

      nctx.save();
      pctx.save();
      nctx.clearRect(0, 0, pw, ph);
      pctx.clearRect(0, 0, pw, ph);
      nctx.scale(dpr, dpr);
      pctx.scale(dpr, dpr);

      nctx.fillStyle = COLOR_WAVE_NEUTRAL;
      pctx.fillStyle = COLOR_WAVE_PLAYED;

      const midY = h / 2;
      const halfAmp = Math.max(1, h / 2 - 3);
      const perSec = this.waveformPerSecond;
      const rate = this._exactFps();
      const stepPx = 2;
      const barW = Math.max(1, stepPx - 0.5);
      const xStart = TRACK_PAD_X;
      const xEnd = Math.max(TRACK_PAD_X + 1, w - TRACK_PAD_X);
      const usableW = xEnd - xStart;

      for (let x = xStart; x < xEnd; x += stepPx) {
        const f0 = this.viewStart + ((x - xStart) / usableW) * this.viewSpan;
        const f1 = this.viewStart + ((Math.min(xEnd, x + stepPx) - xStart) / usableW) * this.viewSpan;
        const raw0 = Math.floor((f0 / rate) * perSec);
        const raw1 = Math.ceil((f1 / rate) * perSec);

        let peak = 0;
        if (raw1 > 0 && raw0 < peaks.length) {
          const idx0 = Math.max(0, raw0);
          const idx1 = Math.min(peaks.length, Math.max(idx0 + 1, raw1));
          for (let i = idx0; i < idx1; i++) {
            if (peaks[i] > peak) peak = peaks[i];
          }
        }

        const bw = Math.min(barW, xEnd - x);
        if (bw <= 0) continue;
        const barH = Math.max(1, peak * halfAmp);
        const by = midY - barH;
        const bh = barH * 2;
        nctx.fillRect(x, by, bw, bh);
        pctx.fillRect(x, by, bw, bh);
      }

      nctx.restore();
      pctx.restore();

      this._waveCacheKey = key;
      return true;
    }

    _getRulerControlsClearance(w) {
      let ctrlW = 0;
      if (this.zoomReadoutEl && typeof this.zoomReadoutEl.closest === 'function') {
        const controls = this.zoomReadoutEl.closest('.tl-floating-controls');
        if (controls) {
          ctrlW = controls.offsetWidth || 0;
        }
      }
      if (ctrlW <= 0) return 0;
      return clamp(ctrlW + 10, 0, w * 0.65);
    }

    _buildPointClusters(pointNotes, w) {
      // Cluster visible point notes separately from dimmed point notes so hidden notes never split visible clusters
      const visiblePts = [];
      const dimmedPts = [];
      for (const n of pointNotes) {
        const x = this.frameToX(n.frame);
        if (x < -10 || x > w + 10) continue;
        const isVis = this.filteredIds.has(n.id);
        (isVis ? visiblePts : dimmedPts).push({ note: n, x, visible: isVis });
      }
      visiblePts.sort((a, b) => a.x - b.x);
      dimmedPts.sort((a, b) => a.x - b.x);

      const clusters = [
        ...this._clusterPoints(dimmedPts, false),
        ...this._clusterPoints(visiblePts, true),
      ];

      // Render dimmed first (0), visible non-active second (1), active cluster on top (2)
      clusters.sort((a, b) => {
        const aRank = a.items.some((i) => i.note.id === this.activeNoteId) ? 2 : a.visible ? 1 : 0;
        const bRank = b.items.some((i) => i.note.id === this.activeNoteId) ? 2 : b.visible ? 1 : 0;
        return aRank - bRank;
      });
      return clusters;
    }

    _getPointMarkerY(pointTop, pointH) {
      const canvasH = pointTop + pointH;
      const bottomPad = this.zoom > 1.001 ? 9 : 8;
      // Cluster pills are 13px tall (half-height 6.5px); keep >= 8–9px clearance from bottom/minimap hairline
      const maxMidY = canvasH - bottomPad - 6.5;
      const minMidY = Math.min(pointTop + 7, maxMidY);
      const frac = this.zoom > 1.001 ? 0.36 : 0.40;
      return clamp(Math.round(pointTop + pointH * frac), minMidY, maxMidY);
    }

    _renderNow() {
      if (this._overviewDirty && this.zoom > 1.001) {
        this._renderOverviewTicks();
      }

      const w = this._width;
      const h = this._height;
      if (!w || !h) return;

      const rulerH = this._getRulerH();

      const rangeNotes = [];
      const pointNotes = [];
      for (const n of this.allNotes) {
        if (n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame) {
          rangeNotes.push(n);
        } else {
          pointNotes.push(n);
        }
      }

      const { items: packedRanges, laneCount } = this._layoutRangeNotes(rangeNotes, w);
      const rangeTrackH = laneCount > 0 ? laneCount * RANGE_LANE_H + 2 : 0;
      const pointClusters = this._buildPointClusters(pointNotes, w);

      const ctx = this.ctx;
      ctx.save();
      ctx.scale(this._dpr, this._dpr);

      ctx.fillStyle = COLOR_CANVAS_BG;
      ctx.fillRect(0, 0, w, h);

      const markerBottomPad = this.zoom > 1.001 ? 9 : 8;
      const waveTop = rulerH;
      const markerAreaH = rangeTrackH + MARKERS_H + markerBottomPad;
      const rangeTrackTop = Math.max(waveTop + 12, h - markerAreaH);
      const pointTrackTop = rangeTrackTop + rangeTrackH;
      const pointH = h - pointTrackTop;
      const pointMidY = this._getPointMarkerY(pointTrackTop, pointH);
      const waveH = Math.max(10, rangeTrackTop - waveTop);

      this._drawRuler(ctx, w, rulerH);
      this._drawWaveform(ctx, w, waveTop, waveH);
      this._drawRange(ctx, w, rulerH, h - rulerH);

      // Marker lane background sits beneath the vertical playhead line so markers draw cleanly on top of the line
      ctx.fillStyle = COLOR_MARKER_BG;
      ctx.fillRect(0, rangeTrackTop, w, h - rangeTrackTop);
      ctx.strokeStyle = COLOR_HAIRLINE;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, rangeTrackTop + 0.5);
      ctx.lineTo(w, rangeTrackTop + 0.5);
      ctx.stroke();

      const playheadX = this.loaded ? this.frameToX(this.currentFrame) : null;
      const playheadVisible = playheadX !== null && playheadX >= -2 && playheadX <= w + 2;
      const playheadStemX = playheadVisible ? Math.round(playheadX) + 0.5 : null;

      if (playheadVisible) {
        const pointLaneTop = Math.max(10, pointMidY - 7);
        let stemEndY = Math.max(10, h - 4);
        const nearPointMarker = pointClusters.some((cl) => {
          const isActiveCl =
            this.activeNoteId !== null &&
            this.activeNoteId !== undefined &&
            cl.items.some((it) => it.note.id === this.activeNoteId);
          return (isActiveCl || cl.visible) && Math.abs(cl.cx - playheadX) <= 2;
        });
        if (nearPointMarker) {
          stemEndY = Math.min(stemEndY, pointLaneTop);
        }
        ctx.strokeStyle = 'rgba(46, 184, 166, 0.78)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(playheadStemX, 10);
        ctx.lineTo(playheadStemX, stemEndY);
        ctx.stroke();
      }

      this._drawMarkers(
        ctx,
        w,
        waveTop,
        rangeTrackTop,
        rangeTrackH,
        pointTrackTop,
        pointH,
        packedRanges,
        pointNotes,
        pointClusters,
      );

      if (
        this._dragMode === 'retime-range' &&
        this._pendingRangeRetime &&
        this._pendingRangeRetime.active &&
        this.loaded
      ) {
        const pr = this._pendingRangeRetime;
        const gx0 = this.frameToX(pr.previewStart);
        const gx1 = this.frameToX(pr.previewEnd);
        if (gx1 >= -10 && gx0 <= w + 10) {
          const grx = Math.max(-4, gx0);
          const grw = Math.max(8, Math.min(w + 4, gx1) - grx);
          const lane = clamp(Number(pr.lane) || 0, 0, Math.max(0, RANGE_MAX_LANES - 1));
          const barY = rangeTrackTop + 2 + lane * RANGE_LANE_H;
          const barH = 4;
          const ghostColor = noteDisplayColor(pr.note, this.uiMode);

          ctx.save();
          ctx.fillStyle = ghostColor;
          ctx.globalAlpha = 0.16;
          ctx.fillRect(grx, waveTop, grw, Math.max(0, rangeTrackTop - waveTop));

          ctx.strokeStyle = ghostColor;
          ctx.globalAlpha = 0.65;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          if (gx0 >= 0 && gx0 <= w) {
            const sx = Math.round(gx0) + 0.5;
            ctx.beginPath();
            ctx.moveTo(sx, rulerH);
            ctx.lineTo(sx, barY);
            ctx.stroke();
          }
          if (gx1 >= 0 && gx1 <= w) {
            const ex = Math.round(gx1) + 0.5;
            ctx.beginPath();
            ctx.moveTo(ex, rulerH);
            ctx.lineTo(ex, barY);
            ctx.stroke();
          }
          ctx.setLineDash([]);

          ctx.globalAlpha = 0.78;
          ctx.fillStyle = ghostColor;
          roundedRectPath(ctx, grx, barY, grw, barH, 2);
          ctx.fill();
          ctx.globalAlpha = 0.96;
          ctx.strokeStyle = '#f2f0eb';
          ctx.lineWidth = 1.4;
          ctx.stroke();

          const labelText = `${this._fmtTc(pr.previewStart)} – ${this._fmtTc(pr.previewEnd)}`;
          ctx.font = '600 10px "Cascadia Mono", "SF Mono", Consolas, monospace';
          const textW = ctx.measureText(labelText).width;
          const pillW = Math.ceil(textW) + 12;
          const pillH = 16;
          const centerX = clamp((gx0 + gx1) / 2, pillW / 2 + 6, Math.max(pillW / 2 + 6, w - pillW / 2 - 6));
          const pillX = Math.round(centerX - pillW / 2);
          const pillY = Math.max(rulerH + 2, rangeTrackTop - pillH - 4);
          ctx.globalAlpha = 1;
          ctx.fillStyle = 'rgba(11, 13, 17, 0.90)';
          roundedRectPath(ctx, pillX, pillY, pillW, pillH, 4);
          ctx.fill();
          ctx.strokeStyle = 'rgba(238, 236, 230, 0.28)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = '#eeece6';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(labelText, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
          ctx.restore();
        }
      }

      if (this._dragMode === 'retime-note' && this._pendingRetime && this._pendingRetime.active && this.loaded) {
        const pr = this._pendingRetime;
        const gx = this.frameToX(pr.currentFrame);
        const ox = this.frameToX(pr.origFrame);
        const ghostColor = noteDisplayColor(pr.note, this.uiMode);
        const hasDraw = pr.note && Array.isArray(pr.note.strokes) && pr.note.strokes.length > 0;
        if (gx >= -10 && gx <= w + 10) {
          ctx.save();
          ctx.strokeStyle = ghostColor;
          ctx.globalAlpha = 0.45;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(clamp(ox, 0, w), pointMidY);
          ctx.lineTo(gx, pointMidY);
          ctx.stroke();

          ctx.globalAlpha = 0.55;
          ctx.beginPath();
          ctx.moveTo(Math.round(gx) + 0.5, rulerH);
          ctx.lineTo(Math.round(gx) + 0.5, Math.max(rulerH, pointMidY - 7));
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.globalAlpha = 0.72;
          ctx.fillStyle = ghostColor;
          if (hasDraw) {
            diamondPath(ctx, gx, pointMidY, 5.5);
          } else {
            ctx.beginPath();
            ctx.arc(gx, pointMidY, 5, 0, Math.PI * 2);
          }
          ctx.fill();
          ctx.globalAlpha = 0.95;
          ctx.strokeStyle = '#f2f0eb';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.restore();
        }
      }

      if (this._hoverX !== null && !this._dragMode && this.loaded) {
        ctx.strokeStyle = 'rgba(242, 240, 235, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(this._hoverX + 0.5, rulerH);
        ctx.lineTo(this._hoverX + 0.5, h);
        ctx.stroke();
      }

      if (playheadVisible) {
        ctx.fillStyle = '#2eb8a6';
        ctx.beginPath();
        ctx.moveTo(playheadStemX - 5, 0);
        ctx.lineTo(playheadStemX + 5, 0);
        ctx.lineTo(playheadStemX + 5, 6);
        ctx.lineTo(playheadStemX, 11);
        ctx.lineTo(playheadStemX - 5, 6);
        ctx.closePath();
        ctx.fill();
      }

      ctx.restore();
    }

    _drawRuler(ctx, w, h) {
      const rulerH = Number.isFinite(h) ? h : this._getRulerH();
      ctx.fillStyle = COLOR_RULER_BG;
      ctx.fillRect(0, 0, w, rulerH);

      if (this.loaded) {
        const usableW = Math.max(1, w - TRACK_PAD_X * 2);
        const rate = this._exactFps();
        const fpsInt = Math.max(1, Math.round(this.fps || 30));
        const dfInfo =
          Cutmark.utils && typeof Cutmark.utils.getDropFrameInfo === 'function'
            ? Cutmark.utils.getDropFrameInfo(this.fps)
            : { supported: false, nominalFps: fpsInt, dropFrames: 0, framesPer24Hr: fpsInt * 86400 };
        const isDropFrame = Boolean(this.dropFrame && dfInfo && dfInfo.supported);
        const viewSec = this.viewSpan / rate;
        const pxPerSec = usableW / Math.max(0.001, viewSec);
        const useSessionTc = this.startTcFrames > 0 || this.dropFrame;
        const minStepPx = useSessionTc ? 96 : 82;
        const stepsSec = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
        let stepSec = stepsSec[stepsSec.length - 1];
        for (const s of stepsSec) {
          if (s * pxPerSec >= minStepPx) {
            stepSec = s;
            break;
          }
        }

        const rightSafeX = this._getRulerControlsClearance(w);
        const playheadX = this.frameToX(this.currentFrame);
        const labelClearance = useSessionTc ? (stepSec < 1 ? 72 : 56) : 36;
        const labelY = Math.max(4, Math.round((rulerH - 12) / 2));

        const ticks = [];
        const absStart = this.startTcFrames + this.viewStart;
        const absEnd = this.startTcFrames + this.viewStart + this.viewSpan;

        if (stepSec >= 1 && !isDropFrame) {
          const stepFrames = Math.max(1, Math.round(stepSec)) * fpsInt;
          const firstAbs = Math.ceil(absStart / stepFrames) * stepFrames;
          for (let absF = firstAbs; absF <= absEnd + stepFrames * 0.01; absF += stepFrames) {
            ticks.push(absF - this.startTcFrames);
          }
        } else if (stepSec >= 1 && isDropFrame) {
          const stepSecInt = Math.max(1, Math.round(stepSec));
          const nominalFps = dfInfo.nominalFps;
          const dropFrames = dfInfo.dropFrames;
          const framesPer10Min = nominalFps * 600 - dropFrames * 9;
          const framesPerMin = nominalFps * 60 - dropFrames;
          const framesPer24Hr = dfInfo.framesPer24Hr;

          const dfFrameToNomSec = (af) => {
            const safeAf = Math.max(0, Math.floor(af));
            const days = Math.floor(safeAf / framesPer24Hr);
            const f24 = safeAf % framesPer24Hr;
            const d = Math.floor(f24 / framesPer10Min);
            const m = f24 % framesPer10Min;
            const extraDrops = m < dropFrames ? 0 : Math.floor((m - dropFrames) / framesPerMin);
            const adjusted = f24 + dropFrames * 9 * d + dropFrames * extraDrops;
            return Math.floor(adjusted / nominalFps) + days * 86400;
          };

          const nomSecToDfFrame = (s) => {
            const safeS = Math.max(0, Math.floor(s));
            const days = Math.floor(safeS / 86400);
            const s24 = safeS % 86400;
            const hrs = Math.floor(s24 / 3600);
            const mins = Math.floor((s24 % 3600) / 60);
            const secs = s24 % 60;
            const totalMinutes = hrs * 60 + mins;
            const remFrame = secs === 0 && mins % 10 !== 0 ? dropFrames : 0;
            const rawFrames = s24 * nominalFps + remFrame;
            const dropped = dropFrames * (totalMinutes - Math.floor(totalMinutes / 10));
            return days * framesPer24Hr + (rawFrames - dropped);
          };

          const startNomSec = dfFrameToNomSec(absStart);
          let nomSec = Math.floor(startNomSec / stepSecInt) * stepSecInt;
          const absEndGuard = absEnd + stepSecInt * nominalFps * 0.01;
          for (let guard = 0; guard < 2000; guard++) {
            const absF = nomSecToDfFrame(nomSec);
            if (absF > absEndGuard) break;
            if (absF >= absStart - 0.5) {
              ticks.push(absF - this.startTcFrames);
            }
            nomSec += stepSecInt;
          }
        } else {
          const pxPerFrame = usableW / this.viewSpan;
          const frameCandidates = fpsInt > 30 ? [1, 2, 5, 10, 15, 30] : [1, 2, 5, 10, 15];
          let fStep = frameCandidates[frameCandidates.length - 1];
          for (const cand of frameCandidates) {
            if (cand * pxPerFrame >= minStepPx) {
              fStep = cand;
              break;
            }
          }
          const firstAbs = Math.ceil(absStart / fStep) * fStep;
          for (let absF = firstAbs; absF <= absEnd + fStep * 0.01; absF += fStep) {
            ticks.push(absF - this.startTcFrames);
          }
        }

        ctx.font = '10px "Cascadia Mono", "SF Mono", Consolas, monospace';
        ctx.textBaseline = 'top';
        let lastLabel = null;

        for (let i = 0; i < ticks.length; i++) {
          const f = ticks[i];
          const x = this.frameToX(f);
          if (x < -30 || x > w + 30) continue;
          if (rightSafeX > 0 && x >= w - rightSafeX + 4) continue;

          ctx.strokeStyle = COLOR_RULER_TICK;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, rulerH - 6);
          ctx.lineTo(Math.round(x) + 0.5, rulerH);
          ctx.stroke();

          const overlapsPlayhead = x + 4 < playheadX + 8 && x + labelClearance > playheadX - 8;
          if (x + labelClearance <= w - rightSafeX && !overlapsPlayhead) {
            let label;
            if (useSessionTc) {
              const smpte =
                Cutmark.utils && typeof Cutmark.utils.formatSmpteTimecode === 'function'
                  ? Cutmark.utils.formatSmpteTimecode(f, this.fps, {
                      startTcFrames: this.startTcFrames,
                      dropFrame: this.dropFrame,
                    })
                  : this._fmtTc(f);
              label = stepSec >= 1 ? smpte.replace(/[:;]\d{2}$/, '') : smpte;
            } else {
              const tc = formatTimecode(f, this.fps);
              label = stepSec >= 1 ? tc.replace(/\.\d+$/, '') : tc;
            }
            if (label !== lastLabel) {
              ctx.fillStyle = COLOR_RULER_LABEL;
              ctx.fillText(label, x + 4, labelY);
              lastLabel = label;
            }
          }
        }

        const pxPerFrame = usableW / this.viewSpan;
        if (pxPerFrame >= 4) {
          const fStart = Math.floor(this.viewStart);
          const fEnd = Math.ceil(this.viewStart + this.viewSpan);
          ctx.strokeStyle = COLOR_HAIRLINE;
          ctx.beginPath();
          for (let f = fStart; f <= fEnd; f++) {
            const x = Math.round(this.frameToX(f)) + 0.5;
            if (rightSafeX > 0 && x >= w - rightSafeX + 4) continue;
            ctx.moveTo(x, rulerH - 3);
            ctx.lineTo(x, rulerH);
          }
          ctx.stroke();
        }
      }

      ctx.strokeStyle = COLOR_HAIRLINE;
      ctx.beginPath();
      ctx.moveTo(0, rulerH - 0.5);
      ctx.lineTo(w, rulerH - 0.5);
      ctx.stroke();
    }

    _drawWaveform(ctx, w, top, h) {
      const midY = top + h / 2;
      ctx.strokeStyle = COLOR_HAIRLINE;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(midY) + 0.5);
      ctx.lineTo(w, Math.round(midY) + 0.5);
      ctx.stroke();

      const peaks = this.waveformPeaks;
      if (!peaks || !peaks.length) return;

      const playheadX = this.frameToX(this.currentFrame);

      if (this._ensureWaveCache(w, h)) {
        const clipX = clamp(playheadX, 0, w);
        const pw = this._waveNeutralCanvas.width;
        const ph = this._waveNeutralCanvas.height;

        if (clipX > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, top, clipX, h);
          ctx.clip();
          ctx.drawImage(this._wavePlayedCanvas, 0, 0, pw, ph, 0, top, w, h);
          ctx.restore();
        }
        if (clipX < w) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(clipX, top, w - clipX, h);
          ctx.clip();
          ctx.drawImage(this._waveNeutralCanvas, 0, 0, pw, ph, 0, top, w, h);
          ctx.restore();
        }
        return;
      }

      // Direct fallback if offscreen canvases are unavailable
      const perSec = this.waveformPerSecond;
      const rate = this._exactFps();
      const halfAmp = Math.max(1, h / 2 - 3);
      const stepPx = 2;
      const barW = Math.max(1, stepPx - 0.5);
      const xStart = TRACK_PAD_X;
      const xEnd = Math.max(TRACK_PAD_X + 1, w - TRACK_PAD_X);
      const usableW = xEnd - xStart;

      for (let x = xStart; x < xEnd; x += stepPx) {
        const f0 = this.viewStart + ((x - xStart) / usableW) * this.viewSpan;
        const f1 = this.viewStart + ((Math.min(xEnd, x + stepPx) - xStart) / usableW) * this.viewSpan;
        const raw0 = Math.floor((f0 / rate) * perSec);
        const raw1 = Math.ceil((f1 / rate) * perSec);

        let peak = 0;
        if (raw1 > 0 && raw0 < peaks.length) {
          const idx0 = Math.max(0, raw0);
          const idx1 = Math.min(peaks.length, Math.max(idx0 + 1, raw1));
          for (let i = idx0; i < idx1; i++) {
            if (peaks[i] > peak) peak = peaks[i];
          }
        }

        const bw = Math.min(barW, xEnd - x);
        if (bw <= 0) continue;
        const barH = Math.max(1, peak * halfAmp);
        ctx.fillStyle = x <= playheadX ? COLOR_WAVE_PLAYED : COLOR_WAVE_NEUTRAL;
        ctx.fillRect(x, midY - barH, bw, barH * 2);
      }
    }

    _getRangeOutVisualFrame() {
      const { inFrame, outFrame } = this.range;
      if (outFrame === null || outFrame === undefined) return null;
      if (inFrame !== null && inFrame !== undefined && outFrame >= inFrame) {
        return Math.min(this.totalFrames, outFrame + 1);
      }
      return outFrame;
    }

    _drawRange(ctx, w, top, h) {
      const { inFrame, outFrame } = this.range;
      if (inFrame === null && outFrame === null) return;

      const outVisualFrame = this._getRangeOutVisualFrame();

      if (inFrame !== null && outFrame !== null && outFrame >= inFrame) {
        const x0 = this.frameToX(inFrame);
        const x1 = this.frameToX(outVisualFrame);
        if (x1 >= 0 && x0 <= w) {
          const rx = Math.max(0, x0);
          const rw = Math.min(w, x1) - rx;
          ctx.fillStyle = 'rgba(46, 184, 166, 0.14)';
          ctx.fillRect(rx, top, rw, h);
        }
      }

      const drawBracket = (frame, isIn) => {
        if (frame === null || frame === undefined) return;
        const x = this.frameToX(frame);
        if (x < -8 || x > w + 8) return;
        ctx.strokeStyle = '#2eb8a6';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + h);
        ctx.stroke();

        // Grab handle tab at top of range bracket
        ctx.fillStyle = '#2eb8a6';
        ctx.fillRect(isIn ? x : x - 8, top, 8, 8);
      };

      drawBracket(inFrame, true);
      drawBracket(outVisualFrame, false);
    }

    _drawMarkers(ctx, w, waveTop, rangeTop, rangeTrackH, pointTop, pointH, packedRanges, pointNotes, prebuiltClusters) {
      this._rangeHits = [];
      this._pointHits = [];
      const playheadX = this.loaded ? this.frameToX(this.currentFrame) : null;

      // 1. Auto-stacked range sub-lanes (up to 3 lanes, 5px slot pitch) so overlapping ranges stay visible & clickable
      const renderOrderRanges = packedRanges.slice().sort((a, b) => {
        const aRank = a.active ? 2 : a.visible ? 1 : 0;
        const bRank = b.active ? 2 : b.visible ? 1 : 0;
        return aRank - bRank;
      });

      for (const item of renderOrderRanges) {
        const n = item.note;
        const isVisible = item.visible;
        const isActive = item.active;
        const isDone = this.uiMode === 'advanced' && (n.status === 'resolved' || n.status === 'skipped');
        const color = noteDisplayColor(n, this.uiMode);
        const alpha = isActive ? 1 : isVisible ? (isDone ? 0.38 : 0.9) : 0.2;
        const rx = item.rx;
        const rw = item.rw;
        const barY = rangeTop + 2 + item.lane * RANGE_LANE_H;
        const barH = 4;
        const barMidY = barY + barH / 2;
        const hasDraw = Array.isArray(n.strokes) && n.strokes.length > 0;

        ctx.save();
        if (isActive) {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.13;
          ctx.fillRect(rx, waveTop, rw, rangeTop - waveTop);
        }
        // Subtle vertical start cue line into the waveform at the range start edge (never clashes over playhead stem)
        if (rx >= 0 && rx <= w && (playheadX === null || Math.abs(rx - playheadX) > 2)) {
          const cueX = Math.round(rx) + 0.5;
          ctx.strokeStyle = color;
          ctx.globalAlpha = isActive ? 0.55 : isVisible ? (isDone ? 0.12 : 0.26) : 0.06;
          ctx.lineWidth = isActive ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(cueX, waveTop);
          ctx.lineTo(cueX, rangeTop);
          ctx.stroke();
        }

        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        roundedRectPath(ctx, rx, barY, rw, barH, 2);
        ctx.fill();
        if (isActive) {
          ctx.strokeStyle = '#f2f0eb';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        if (hasDraw) {
          const pipX = clamp(rx, 4, Math.max(4, w - 4));
          const d = 3.5;
          ctx.globalAlpha = isActive
            ? 1
            : isDone
              ? isVisible
                ? 0.65
                : 0.24
              : isVisible
                ? 0.98
                : 0.28;
          diamondPath(ctx, pipX, barMidY, d);
          ctx.strokeStyle = '#16181d';
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fill();
          ctx.fillStyle = '#eeece6';
          ctx.beginPath();
          ctx.arc(pipX, barMidY, 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        this._rangeHits.push({
          kind: 'range',
          note: n,
          notes: [n],
          isPoint: false,
          lane: item.lane,
          cx: rx + rw / 2,
          cy: barMidY,
          x1: rx,
          x2: rx + rw,
          y0: barY - 2,
          y1: barY + barH + 2,
          barY,
          barH,
        });
      }

      // 2. Cluster visible point notes separately from dimmed point notes so hidden notes never split visible clusters
      const clusters = Array.isArray(prebuiltClusters)
        ? prebuiltClusters
        : this._buildPointClusters(pointNotes, w);

      const midY = this._getPointMarkerY(pointTop, pointH);

      for (const cl of clusters) {
        const notes = cl.items.map((i) => i.note);
        const activeNote = notes.find((n) => n.id === this.activeNoteId) || null;
        const rep =
          activeNote ||
          (this.uiMode === 'advanced'
            ? notes.find((n) => n.status !== 'resolved' && n.status !== 'skipped') || notes[0]
            : notes[0]);
        const color = noteDisplayColor(rep, this.uiMode);
        const isActive = Boolean(activeNote);
        const isSingleDone =
          notes.length === 1 &&
          this.uiMode === 'advanced' &&
          (rep.status === 'resolved' || rep.status === 'skipped');
        const alpha = isActive ? 1 : cl.visible ? 0.94 : 0.2;
        const x = cl.cx;

        ctx.save();
        // Vertical cue line into waveform (suppressed directly under playhead stem so teal needle never clashes)
        if (playheadX === null || Math.abs(x - playheadX) > 2) {
          ctx.strokeStyle = color;
          ctx.globalAlpha = isActive ? 0.55 : cl.visible ? (isSingleDone ? 0.1 : 0.2) : 0.05;
          ctx.lineWidth = isActive ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(x, waveTop);
          ctx.lineTo(x, rangeTop);
          ctx.stroke();
        }

        ctx.globalAlpha = alpha;
        if (notes.length === 1) {
          const hasDraw = Array.isArray(rep.strokes) && rep.strokes.length > 0;

          if (hasDraw) {
            const d = isActive ? 6 : 5;
            if (isSingleDone) {
              // Opaque marker-lane backing masks vertical cue cleanly behind hollow diamond ring
              ctx.globalAlpha = 1;
              ctx.fillStyle = COLOR_MARKER_BG;
              diamondPath(ctx, x, midY, d + 0.6);
              ctx.fill();

              ctx.globalAlpha = isActive ? 0.95 : cl.visible ? 0.68 : 0.25;
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.5;
              diamondPath(ctx, x, midY, d - 0.5);
              ctx.stroke();

              ctx.fillStyle = '#eeece6';
              ctx.beginPath();
              ctx.arc(x, midY, 1.4, 0, Math.PI * 2);
              ctx.fill();

              if (isActive) {
                ctx.globalAlpha = 1;
                ctx.strokeStyle = '#f2f0eb';
                ctx.lineWidth = 1.5;
                diamondPath(ctx, x, midY, d + 1.1);
                ctx.stroke();
              }
            } else {
              // Crisp rotated diamond marker with #16181d halo, semantic fill, and 1.4px #eeece6 center pip
              diamondPath(ctx, x, midY, d);
              ctx.strokeStyle = '#16181d';
              ctx.lineWidth = 2.4;
              ctx.stroke();

              ctx.fillStyle = color;
              ctx.fill();

              if (isActive) {
                ctx.strokeStyle = '#f2f0eb';
                ctx.lineWidth = 1.5;
                diamondPath(ctx, x, midY, d + 0.6);
                ctx.stroke();
              }

              ctx.fillStyle = '#eeece6';
              ctx.beginPath();
              ctx.arc(x, midY, 1.4, 0, Math.PI * 2);
              ctx.fill();
            }
          } else {
            const r = isActive ? 5.2 : 4.2;
            if (isSingleDone) {
              // Opaque marker-lane backing masks vertical playhead line cleanly behind hollow ring
              ctx.globalAlpha = 1;
              ctx.fillStyle = COLOR_MARKER_BG;
              ctx.beginPath();
              ctx.arc(x, midY, r, 0, Math.PI * 2);
              ctx.fill();

              ctx.globalAlpha = isActive ? 0.95 : cl.visible ? 0.68 : 0.25;
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(x, midY, r - 0.5, 0, Math.PI * 2);
              ctx.stroke();

              if (isActive) {
                ctx.globalAlpha = 1;
                ctx.strokeStyle = '#f2f0eb';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(x, midY, r + 1.1, 0, Math.PI * 2);
                ctx.stroke();
              }
            } else {
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(x, midY, r, 0, Math.PI * 2);
              ctx.fill();

              if (isActive) {
                ctx.strokeStyle = '#f2f0eb';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(x, midY, r + 0.5, 0, Math.PI * 2);
                ctx.stroke();
              }
            }
          }

          this._pointHits.push({
            notes,
            isPoint: true,
            cx: x,
            cy: midY,
            visible: cl.visible,
            x0: x - 7,
            x1: x + 7,
            y0: pointTop - 1,
            y1: pointTop + pointH,
          });
        } else {
          // Multi-note cluster pill with count
          const label = String(notes.length);
          const pw = Math.max(16, 8 + label.length * 6);
          const ph = 13;
          const clusterKey = this._getClusterKey(notes);
          const isOpenCluster =
            this._clusterOpen && this._openClusterKey !== null && this._openClusterKey === clusterKey;
          if (isOpenCluster) {
            ctx.save();
            ctx.globalAlpha = 1;
            ctx.strokeStyle = 'rgba(238, 236, 230, 0.28)';
            ctx.lineWidth = 1;
            const tetherX = Math.round(x) + 0.5;
            ctx.beginPath();
            ctx.moveTo(tetherX, 0);
            ctx.lineTo(tetherX, Math.max(0, midY - 9));
            ctx.stroke();
            ctx.restore();
          }
          ctx.fillStyle = color;
          roundedRectPath(ctx, x - pw / 2, midY - ph / 2, pw, ph, 6.5);
          ctx.fill();
          if (isOpenCluster) {
            ctx.strokeStyle = '#f2f0eb';
            ctx.lineWidth = 1.6;
            roundedRectPath(ctx, x - pw / 2 - 1, midY - ph / 2 - 1, pw + 2, ph + 2, 7.5);
            ctx.stroke();
          } else if (isActive) {
            ctx.strokeStyle = '#f2f0eb';
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
          ctx.fillStyle = '#101113';
          ctx.font = '700 9.5px "Cascadia Mono", Consolas, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, x, midY + 0.5);
          this._pointHits.push({
            notes,
            isPoint: true,
            cx: x,
            cy: midY,
            visible: cl.visible,
            x0: x - pw / 2 - 2,
            x1: x + pw / 2 + 2,
            y0: pointTop - 1,
            y1: pointTop + pointH,
          });
        }
        ctx.restore();
      }
    }

    _hitTestRangeHandle(x, y) {
      const rulerH = this._getRulerH();
      if (y < rulerH || y > rulerH + 22) return null;
      const { inFrame } = this.range;
      const outVisualFrame = this._getRangeOutVisualFrame();
      if (inFrame !== null && Math.abs(x - this.frameToX(inFrame)) <= 10) return 'handle-in';
      if (outVisualFrame !== null && Math.abs(x - this.frameToX(outVisualFrame)) <= 10) return 'handle-out';
      return null;
    }

    _getRangeHitMode(hit, relX) {
      if (!hit || hit.kind !== 'range') return null;
      const x1 = hit.x1;
      const x2 = hit.x2;
      const spanPx = x2 - x1;
      const distLeft = Math.abs(relX - x1);
      const distRight = Math.abs(relX - x2);
      if (spanPx < 18) {
        if (distLeft <= 7 || distRight <= 7) {
          return distLeft <= distRight ? 'start' : 'end';
        }
        return null;
      }
      if (distLeft <= 7 && distLeft <= distRight) return 'start';
      if (distRight <= 7) return 'end';
      if (relX >= x1 && relX <= x2) return 'move';
      return null;
    }

    _hitTestMarkerHit(x, y, opts) {
      const isTouch =
        typeof opts === 'boolean'
          ? opts
          : typeof opts === 'string'
            ? opts === 'touch'
            : Boolean(opts && (opts.isTouch || opts.pointerType === 'touch'));

      // Point markers always win over range bars
      for (let i = this._pointHits.length - 1; i >= 0; i--) {
        const m = this._pointHits[i];
        if (x >= m.x0 && x <= m.x1 && y >= m.y0 && y <= m.y1) return m;
      }

      if (!isTouch) {
        for (let i = this._rangeHits.length - 1; i >= 0; i--) {
          const m = this._rangeHits[i];
          if (x >= m.x1 - 5 && x <= m.x2 + 5 && y >= m.y0 && y <= m.y1) return m;
        }
        return null;
      }

      // Generous ±12px vertical tolerance for touch taps on 4px range bars; pick nearest lane
      const touchYPad = 12;
      let bestRange = null;
      let bestDist = Infinity;
      for (let i = this._rangeHits.length - 1; i >= 0; i--) {
        const m = this._rangeHits[i];
        const y0 = (Number.isFinite(m.barY) ? m.barY : m.y0) - touchYPad;
        const y1 = (Number.isFinite(m.barY) && Number.isFinite(m.barH) ? m.barY + m.barH : m.y1) + touchYPad;
        if (x >= m.x1 - 5 && x <= m.x2 + 5 && y >= y0 && y <= y1) {
          const dist = Math.abs(y - m.cy);
          if (dist < bestDist) {
            bestDist = dist;
            bestRange = m;
          }
        }
      }
      return bestRange;
    }

    _hitTestMarker(x, y, opts) {
      const hit = this._hitTestMarkerHit(x, y, opts);
      return hit ? hit.notes : null;
    }

    _getClusterKey(notes) {
      if (!Array.isArray(notes) || notes.length < 2) return null;
      return notes
        .map((n) => String(n.id))
        .sort()
        .join(',');
    }

    _openClusterPopover(hit, viaPointer = false) {
      const pop = this.clusterPopoverEl;
      if (!pop || !hit || !hit.notes || hit.notes.length < 2) return;

      const sorted = hit.notes.slice().sort((a, b) => a.frame - b.frame);
      const minF = sorted[0].frame;
      const maxF = sorted[sorted.length - 1].frame;
      const targetEl =
        (typeof pop.querySelector === 'function' && pop.querySelector('.tl-cluster-inner')) || pop;

      pop.tabIndex = -1;
      targetEl.textContent = '';

      const header = document.createElement('div');
      header.className = 'tl-cluster-header';

      const title = document.createElement('span');
      title.className = 'tl-cluster-title';
      title.textContent = `${sorted.length} notes`;

      const zoomBtn = document.createElement('button');
      zoomBtn.type = 'button';
      zoomBtn.className = 'tl-cluster-zoom';
      zoomBtn.textContent = 'Zoom to cluster';
      zoomBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._closeClusterPopover();
        this.zoomToFrameRange(minF, maxF);
      });

      header.appendChild(title);
      header.appendChild(zoomBtn);
      targetEl.appendChild(header);

      const list = document.createElement('div');
      list.className = 'tl-cluster-list';
      const itemBtns = [];

      for (const n of sorted) {
        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = 'tl-cluster-item' + (n.id === this.activeNoteId ? ' is-active' : '');

        const dot = document.createElement('span');
        dot.className = 'tl-cluster-dot';
        dot.style.background = noteDisplayColor(n, this.uiMode);

        const tc = document.createElement('span');
        tc.className = 'tl-cluster-tc';
        tc.textContent = this._fmtTc(n.frame);

        const txt = document.createElement('span');
        txt.className = 'tl-cluster-text';
        txt.textContent = n.text || '(drawing)';

        itemBtn.appendChild(dot);
        itemBtn.appendChild(tc);
        itemBtn.appendChild(txt);
        if (Array.isArray(n.strokes) && n.strokes.length > 0) {
          const mark = document.createElement('span');
          mark.className = 'tl-cluster-mark';
          mark.title = 'Has drawing';
          mark.setAttribute('aria-label', 'Has drawing');
          mark.innerHTML =
            '<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M9.8 2.2l2 2-6.8 6.8-2.6.6.6-2.6 6.8-6.8z"/>' +
            '</svg>';
          itemBtn.appendChild(mark);
        }
        itemBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this._closeClusterPopover();
          this.onSelectNote(n);
        });
        list.appendChild(itemBtn);
        itemBtns.push(itemBtn);
      }

      targetEl.appendChild(list);
      this._clusterFocusables = [...itemBtns, zoomBtn];

      this._hideHover();
      this._clusterOpen = true;
      this._openClusterKey = this._getClusterKey(sorted);
      this._openClusterFrame = Number.isFinite(minF) ? minF : null;
      pop.classList.remove('hidden');

      this._positionClusterPopover(hit);
      this.requestRender();

      const focusTarget = viaPointer === true ? pop : itemBtns[0] || pop;
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus({ preventScroll: true });
        } catch {
          focusTarget.focus();
        }
      }
    }

    _positionClusterPopover(hit) {
      const pop = this.clusterPopoverEl;
      if (!pop) return;
      const canvasRect =
        this.canvasEl && typeof this.canvasEl.getBoundingClientRect === 'function'
          ? this.canvasEl.getBoundingClientRect()
          : this.viewportEl.getBoundingClientRect();
      const anchorEl = this.hoverAnchorEl || this.viewportEl;
      const anchorTop =
        anchorEl && typeof anchorEl.getBoundingClientRect === 'function'
          ? anchorEl.getBoundingClientRect().top
          : canvasRect.top;
      const hitCx = hit && Number.isFinite(hit.cx) ? hit.cx : canvasRect.width / 2;
      const anchorClientX = canvasRect.left + hitCx;
      const popW = pop.offsetWidth || 328;
      const popH = pop.offsetHeight || 180;
      const winW = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const winH = typeof window !== 'undefined' ? window.innerHeight : 768;

      const popLeft = clamp(anchorClientX - popW / 2, 8, Math.max(8, winW - popW - 8));
      const maxBottom = Math.max(8, winH - popH - 8);
      // Anchor cleanly above hoverAnchorEl (#transport-bar) with 8px gap and viewport top clamping
      const bottom = Math.min(Math.max(8, winH - (anchorTop - 8)), maxBottom);
      const caretX = Math.round(clamp(anchorClientX - popLeft, 18, Math.max(18, popW - 18)));

      const isTransportAnchored = Boolean(this.hoverAnchorEl && this.hoverAnchorEl !== this.viewportEl);
      if (pop.classList) {
        pop.classList.toggle('is-transport-anchored', isTransportAnchored);
      }

      pop.style.left = `${Math.round(popLeft)}px`;
      pop.style.top = 'auto';
      pop.style.bottom = `${Math.round(bottom)}px`;
      if (pop.style && typeof pop.style.setProperty === 'function') {
        pop.style.setProperty('--caret-x', `${caretX}px`);
      }
    }

    _closeClusterPopover() {
      if (!this._clusterOpen && this._openClusterKey === null && this._openClusterFrame === null) return;
      this._clusterOpen = false;
      this._openClusterKey = null;
      this._openClusterFrame = null;
      this._clusterFocusables = [];
      if (this.clusterPopoverEl) {
        this.clusterPopoverEl.classList.add('hidden');
        if (this.clusterPopoverEl.classList) {
          this.clusterPopoverEl.classList.remove('is-transport-anchored');
        }
      }
      this.requestRender();
    }

    _seekPreview(timeSec) {
      if (!this._previewReady || !this.loaded || this.isMainPlaying()) {
        this._previewQueuedTime = null;
        if (this._previewDrainTimer) {
          clearTimeout(this._previewDrainTimer);
          this._previewDrainTimer = null;
        }
        if (this.isMainPlaying() && this.hoverCanvasEl) {
          this.hoverCanvasEl.classList.add('hidden');
        }
        return;
      }
      const clamped = clamp(timeSec, 0, Math.max(0, this.duration - 0.01));
      if (this._previewSeeking) {
        this._previewQueuedTime = clamped;
        return;
      }
      const isSlowSeek = this._previewLastSeekMs > 120;
      const minIntervalMs = isSlowSeek ? 95 : 16;
      const now = performance.now();
      const refTime = isSlowSeek
        ? Math.max(this._previewLastReqAt, this._previewLastSeekEndAt)
        : this._previewLastReqAt;
      const elapsed = now - refTime;
      if (elapsed < minIntervalMs) {
        this._previewQueuedTime = clamped;
        if (!this._previewDrainTimer) {
          this._previewDrainTimer = setTimeout(() => {
            this._previewDrainTimer = null;
            if (!this.isMainPlaying() && !this._previewSeeking && this._previewQueuedTime !== null) {
              const next = this._previewQueuedTime;
              this._previewQueuedTime = null;
              this._seekPreview(next);
            }
          }, Math.max(1, minIntervalMs - elapsed));
        }
        return;
      }
      this._previewLastReqAt = now;
      if (Math.abs(this._previewVideo.currentTime - clamped) < 0.02) {
        if (this._previewVideo && this._previewVideo.readyState >= 2) {
          this._paintHoverPreview();
          return;
        }
        if (this.hoverCanvasEl) this.hoverCanvasEl.classList.add('hidden');
      }
      this._previewSeekStartedAt = performance.now();
      this._previewSeeking = true;
      this._clearPreviewSeekTimer();
      this._previewSeekTimer = setTimeout(() => {
        this._previewSeekTimer = null;
        if (!this._previewSeeking) return;
        this._previewSeeking = false;
        this._previewSeekStartedAt = 0;
        if (this.hoverCanvasEl) this.hoverCanvasEl.classList.add('hidden');
        if (
          this._previewQueuedTime !== null &&
          Number.isFinite(this._previewQueuedTime) &&
          !this.isMainPlaying()
        ) {
          const next = this._previewQueuedTime;
          this._previewQueuedTime = null;
          this._seekPreview(next);
        } else {
          this._previewQueuedTime = null;
        }
      }, 2500);
      try {
        this._previewVideo.currentTime = clamped;
      } catch {
        this._clearPreviewSeekTimer();
        this._previewSeeking = false;
        this._previewSeekStartedAt = 0;
      }
    }

    _paintHoverPreview() {
      if (
        !this.hoverCtx ||
        !this.hoverCanvasEl ||
        !this._previewReady ||
        !this._previewVideo ||
        this._previewVideo.readyState < 2
      ) {
        if (this.hoverCanvasEl) this.hoverCanvasEl.classList.add('hidden');
        return;
      }
      const vw = this._previewVideo.videoWidth;
      const vh = this._previewVideo.videoHeight;
      if (!vw || !vh) return;
      const scale = Math.min(192 / vw, 120 / vh);
      const cw = Math.max(48, Math.round(vw * scale));
      const ch = Math.max(48, Math.round(vh * scale));
      if (this.hoverCanvasEl.width !== cw || this.hoverCanvasEl.height !== ch) {
        this.hoverCanvasEl.width = cw;
        this.hoverCanvasEl.height = ch;
      }
      this.hoverCtx.drawImage(this._previewVideo, 0, 0, cw, ch);
      this.hoverCanvasEl.classList.remove('hidden');
      this._positionHoverPopover(this._lastClientX);
    }

    _positionHoverPopover(clientX) {
      if (!this.hoverEl || this.hoverEl.classList.contains('hidden')) return;
      const anchorEl = this.hoverAnchorEl || this.viewportEl;
      const anchorTop = anchorEl.getBoundingClientRect().top;
      const popW = this.hoverEl.offsetWidth || 196;
      const winW = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const winH = typeof window !== 'undefined' ? window.innerHeight : 768;
      const left = clamp(clientX - popW / 2, 8, Math.max(8, winW - popW - 8));
      // Anchor via bottom above hoverAnchorEl (e.g. transport bar) so #tl-hover never occludes controls
      const bottom = Math.max(8, winH - anchorTop + 8);
      this.hoverEl.style.left = `${Math.round(left)}px`;
      this.hoverEl.style.top = 'auto';
      this.hoverEl.style.bottom = `${Math.round(bottom)}px`;
    }

    _updateHover(clientX, relX, relY, isTouch = false) {
      if (!this.loaded || !this.hoverEl || this._dragMode || this._clusterOpen) return;
      this._lastClientX = clientX;
      const frame = this.xToFrame(relX);
      const hitNotes = this._hitTestMarker(relX, relY, { isTouch });

      if (this.hoverTcEl) this.hoverTcEl.textContent = this._fmtTc(frame);
      if (this.hoverFrameEl) this.hoverFrameEl.textContent = `#${frame}`;

      if (this.isMainPlaying()) {
        this._previewQueuedTime = null;
        if (this._previewDrainTimer) {
          clearTimeout(this._previewDrainTimer);
          this._previewDrainTimer = null;
        }
        if (this.hoverCanvasEl) this.hoverCanvasEl.classList.add('hidden');
      } else if (this._previewReady) {
        this._seekPreview((frame + 0.5) / this._exactFps());
      } else if (this.hoverCanvasEl) {
        this.hoverCanvasEl.classList.add('hidden');
      }

      if (this.hoverNoteEl) {
        if (hitNotes && hitNotes.length) {
          if (hitNotes.length === 1) {
            const n = hitNotes[0];
            const label =
              this.uiMode === 'easy'
                ? n.priority === 'praise'
                  ? 'Praise'
                  : 'Change'
                : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
            this.hoverNoteEl.textContent = `${label}: ${n.text || '(drawing)'}`;
          } else {
            const first = hitNotes[0];
            this.hoverNoteEl.textContent = `${hitNotes.length} notes here — ${first.text || '(drawing)'}`;
          }
          this.hoverNoteEl.classList.remove('hidden');
        } else {
          this.hoverNoteEl.classList.add('hidden');
        }
      }

      this.hoverEl.classList.remove('hidden');
      this._positionHoverPopover(clientX);
    }

    _hideHover() {
      this._hoverX = null;
      if (this.hoverEl) this.hoverEl.classList.add('hidden');
      this.requestRender();
    }

    _bindEvents() {
      const vp = this.viewportEl;

      if (this.clusterPopoverEl) {
        this.clusterPopoverEl.tabIndex = -1;
        this.clusterPopoverEl.addEventListener('keydown', (ev) => {
          if (!this._clusterOpen) return;
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            this._closeClusterPopover();
            return;
          }
          if (
            ev.key !== 'ArrowDown' &&
            ev.key !== 'ArrowUp' &&
            ev.key !== 'Home' &&
            ev.key !== 'End'
          ) {
            return;
          }
          const focusables = this._clusterFocusables || [];
          if (!focusables.length) return;
          const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
          const idx = focusables.indexOf(activeEl);
          let nextIdx = 0;
          if (ev.key === 'ArrowDown') {
            nextIdx = idx < 0 ? 0 : (idx + 1) % focusables.length;
          } else if (ev.key === 'ArrowUp') {
            nextIdx = idx < 0 ? focusables.length - 1 : (idx - 1 + focusables.length) % focusables.length;
          } else if (ev.key === 'Home') {
            nextIdx = 0;
          } else if (ev.key === 'End') {
            nextIdx = focusables.length - 1;
          }
          ev.preventDefault();
          ev.stopPropagation();
          if (typeof focusables[nextIdx].focus === 'function') {
            focusables[nextIdx].focus();
          }
        });
      }

      if (typeof document !== 'undefined') {
        document.addEventListener('pointerdown', (e) => {
          if (!this._clusterOpen) return;
          if (this.clusterPopoverEl && this.clusterPopoverEl.contains(e.target)) return;
          if (vp && vp.contains(e.target)) return;
          this._closeClusterPopover();
        });

        document.addEventListener(
          'keydown',
          (e) => {
            if (e.key === 'Escape' && this._clusterOpen) {
              e.preventDefault();
              e.stopPropagation();
              this._closeClusterPopover();
            }
          },
          true,
        );
      }

      if (typeof window !== 'undefined') {
        window.addEventListener(
          'scroll',
          (e) => {
            if (!this._clusterOpen) return;
            const t = e && e.target;
            if (this.clusterPopoverEl && t && this.clusterPopoverEl.contains(t)) return;
            // Only close when the page or an ancestor of #tl-viewport scrolls (not unrelated #notes-list scrolls!)
            const affectsTimeline =
              t === window ||
              t === document ||
              t === document.documentElement ||
              t === document.body ||
              (t && typeof t.contains === 'function' && this.viewportEl && t.contains(this.viewportEl));
            if (affectsTimeline) this._closeClusterPopover();
          },
          { passive: true, capture: true },
        );
        window.addEventListener('resize', () => {
          if (this._clusterOpen) this._closeClusterPopover();
        });
      }

      vp.addEventListener('mousedown', (e) => {
        if (e.target === this.canvasEl && e.button === 1 && this.loaded && this.zoom > 1) {
          e.preventDefault();
        }
      });

      vp.addEventListener('pointerdown', (e) => {
        if (e.target !== this.canvasEl) return;
        if (!this.loaded) return;
        if (this._dragMode || this._pendingRetime || this._pendingRangeRetime || this._dragPointerId !== null) return;

        // 0. Zoomed canvas pan via middle-click or Alt+Click
        if (this.zoom > 1 && (e.button === 1 || (e.altKey && e.button === 0))) {
          e.preventDefault();
          this._closeClusterPopover();
          this._hideHover();
          this._dragMode = 'canvas-pan';
          this._dragPointerId = e.pointerId;
          this._panStartX = e.clientX;
          this._panStartViewStart = this.viewStart;
          vp.style.cursor = 'grabbing';
          try {
            if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          return;
        }

        if (e.button !== 0) return;
        const rect = vp.getBoundingClientRect();
        const relX = clamp(e.clientX - rect.left, 0, rect.width);
        const relY = clamp(e.clientY - rect.top, 0, rect.height);

        // 1. Check In/Out drag handles
        const handle = this._hitTestRangeHandle(relX, relY);
        if (handle) {
          this._closeClusterPopover();
          this._hideHover();
          this._dragMode = handle;
          this._dragPointerId = e.pointerId;
          this._rangeAnchorFrame = handle === 'handle-in' ? this.range.outFrame : this.range.inFrame;
          try {
            if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          this.onScrubStart();
          return;
        }

        // 2. Shift+Drag paints a fresh In/Out range directly on the timeline
        if (e.shiftKey) {
          this._closeClusterPopover();
          this._hideHover();
          const anchor = this.xToFrame(relX);
          this._dragMode = 'range-paint';
          this._dragPointerId = e.pointerId;
          this._rangeAnchorFrame = anchor;
          try {
            if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          this.onScrubStart();
          this.onRangeDrag(anchor, anchor, true);
          this.onSeek(anchor);
          return;
        }

        // 3. Direct click / drag-to-retime on a note marker or cluster
        const hit = this._hitTestMarkerHit(relX, relY, { isTouch: e.pointerType === 'touch' });
        if (hit && hit.notes && hit.notes.length) {
          const hitNotes = hit.notes;
          if (hitNotes.length > 1 && this.clusterPopoverEl) {
            e.preventDefault();
            this._openClusterPopover(hit, true);
            return;
          }
          this._closeClusterPopover();
          const isSinglePointHit =
            hitNotes.length === 1 &&
            hit.isPoint !== false &&
            !(
              hitNotes[0].endFrame !== null &&
              hitNotes[0].endFrame !== undefined &&
              hitNotes[0].endFrame > hitNotes[0].frame
            );
          if (isSinglePointHit && e.pointerType !== 'touch' && typeof this.onNoteRetimed === 'function') {
            const note = hitNotes[0];
            this._pendingRetime = {
              note,
              noteId: note.id,
              origFrame: note.frame,
              startX: e.clientX,
              currentFrame: note.frame,
              active: false,
            };
            this._dragPointerId = e.pointerId;
            try {
              if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
            return;
          }
          const isSingleRangeHit =
            hitNotes.length === 1 &&
            hit.kind === 'range' &&
            Number.isFinite(hitNotes[0].endFrame) &&
            hitNotes[0].endFrame > hitNotes[0].frame;
          if (isSingleRangeHit && e.pointerType !== 'touch' && typeof this.onNoteRangeRetime === 'function') {
            const rangeMode = this._getRangeHitMode(hit, relX);
            if (rangeMode) {
              const note = hitNotes[0];
              this._pendingRangeRetime = {
                note,
                noteId: note.id,
                mode: rangeMode,
                startX: e.clientX,
                origStart: note.frame,
                origEnd: note.endFrame,
                previewStart: note.frame,
                previewEnd: note.endFrame,
                lane: hit.lane,
                active: false,
              };
              this._dragPointerId = e.pointerId;
              try {
                if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
              } catch {
                // ignore
              }
              return;
            }
          }
          let chosen = hitNotes[0];
          if (hitNotes.length > 1) {
            const idx = hitNotes.findIndex((n) => n.id === this.activeNoteId);
            chosen = hitNotes[(idx + 1) % hitNotes.length];
          }
          this.onSelectNote(chosen);
          return;
        }

        // 4. Normal playhead scrubbing (suppress hover popover during drag)
        this._closeClusterPopover();
        this._hideHover();
        this._dragMode = 'scrub';
        this._dragPointerId = e.pointerId;
        try {
          if (vp.setPointerCapture) vp.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        this.onScrubStart();
        this.onSeek(this.xToFrame(relX));
      });

      vp.addEventListener('pointermove', (e) => {
        if ((this._dragMode || this._pendingRetime || this._pendingRangeRetime) && e.pointerId !== this._dragPointerId) return;
        if (e.target !== this.canvasEl && !this._dragMode && !this._pendingRetime && !this._pendingRangeRetime) {
          this._hideHover();
          return;
        }
        if (!this.loaded) return;
        const rect = vp.getBoundingClientRect();
        const relX = clamp(e.clientX - rect.left, 0, rect.width);
        const relY = clamp(e.clientY - rect.top, 0, rect.height);
        this._hoverX = relX;

        if (this._pendingRetime && !this._pendingRetime.active) {
          if (Math.abs(e.clientX - this._pendingRetime.startX) > 6) {
            this._pendingRetime.active = true;
            this._dragMode = 'retime-note';
            vp.style.cursor = 'grabbing';
          } else {
            return;
          }
        }

        if (this._pendingRangeRetime && !this._pendingRangeRetime.active) {
          if (Math.abs(e.clientX - this._pendingRangeRetime.startX) > 6) {
            this._pendingRangeRetime.active = true;
            this._dragMode = 'retime-range';
            vp.style.cursor = this._pendingRangeRetime.mode === 'move' ? 'grabbing' : 'ew-resize';
          } else {
            return;
          }
        }

        if (this._dragMode === 'canvas-pan') {
          const usableW = Math.max(1, rect.width - TRACK_PAD_X * 2);
          const dxPx = e.clientX - this._panStartX;
          const dxFrames = (dxPx / usableW) * this.viewSpan;
          this.viewStart = clamp(
            this._panStartViewStart - dxFrames,
            0,
            Math.max(0, this.totalFrames - this.viewSpan),
          );
          this._invalidateWaveCache();
          this._syncOverviewBar();
        } else if (this._dragMode === 'retime-note' && this._pendingRetime) {
          const nextFrame = clamp(this.xToFrame(relX), 0, this.maxFrame);
          this._pendingRetime.currentFrame = nextFrame;
          if (this.hoverEl) {
            this._lastClientX = e.clientX;
            if (this.hoverTcEl) this.hoverTcEl.textContent = this._fmtTc(nextFrame);
            if (this.hoverFrameEl) this.hoverFrameEl.textContent = `#${nextFrame}`;
            if (this.hoverNoteEl) {
              this.hoverNoteEl.textContent = `Move note → ${this._fmtTc(nextFrame)}`;
              this.hoverNoteEl.classList.remove('hidden');
            }
            if (this.hoverCanvasEl && this._previewReady && !this.isMainPlaying()) {
              this._seekPreview((nextFrame + 0.5) / this._exactFps());
            } else if (this.hoverCanvasEl) {
              this.hoverCanvasEl.classList.add('hidden');
            }
            this.hoverEl.classList.remove('hidden');
            this._positionHoverPopover(e.clientX);
          }
        } else if (this._dragMode === 'retime-range' && this._pendingRangeRetime) {
          const pr = this._pendingRangeRetime;
          const maxF = Math.max(1, this.totalFrames - 1);
          if (pr.mode === 'start') {
            pr.previewStart = clamp(this.xToFrame(relX), 0, Math.max(0, pr.origEnd - 1));
            pr.previewEnd = pr.origEnd;
          } else if (pr.mode === 'end') {
            pr.previewStart = pr.origStart;
            pr.previewEnd = clamp(this.xToFrame(relX), Math.min(maxF, pr.origStart + 1), maxF);
          } else {
            const usableW = Math.max(1, rect.width - TRACK_PAD_X * 2);
            const dxPx = e.clientX - pr.startX;
            const deltaFrames = Math.round((dxPx / usableW) * this.viewSpan);
            const span = Math.max(1, pr.origEnd - pr.origStart);
            const maxStart = Math.max(0, this.maxFrame - span);
            const nextStart = clamp(pr.origStart + deltaFrames, 0, maxStart);
            pr.previewStart = nextStart;
            pr.previewEnd = Math.min(this.maxFrame, nextStart + span);
          }
          if (this.hoverEl) {
            this._lastClientX = e.clientX;
            const rangeTc = `${this._fmtTc(pr.previewStart)} – ${this._fmtTc(pr.previewEnd)}`;
            const focusFrame = pr.mode === 'end' ? pr.previewEnd : pr.previewStart;
            if (this.hoverTcEl) this.hoverTcEl.textContent = rangeTc;
            if (this.hoverFrameEl) this.hoverFrameEl.textContent = `#${pr.previewStart}–#${pr.previewEnd}`;
            if (this.hoverNoteEl) {
              const verb = pr.mode === 'start' ? 'Trim start' : pr.mode === 'end' ? 'Trim end' : 'Move range';
              this.hoverNoteEl.textContent = `${verb} → ${rangeTc}`;
              this.hoverNoteEl.classList.remove('hidden');
            }
            if (this.hoverCanvasEl && this._previewReady && !this.isMainPlaying()) {
              this._seekPreview((focusFrame + 0.5) / this._exactFps());
            } else if (this.hoverCanvasEl) {
              this.hoverCanvasEl.classList.add('hidden');
            }
            this.hoverEl.classList.remove('hidden');
            this._positionHoverPopover(e.clientX);
          }
        } else if (this._dragMode === 'scrub') {
          this.onSeek(this.xToFrame(relX));
        } else if (this._dragMode === 'range-paint') {
          const f = this.xToFrame(relX);
          this.onRangeDrag(Math.min(this._rangeAnchorFrame, f), Math.max(this._rangeAnchorFrame, f), true);
          this.onSeek(f);
        } else if (this._dragMode === 'handle-in') {
          const f = this.xToFrame(relX);
          const anchor = this._rangeAnchorFrame;
          if (anchor === null || anchor === undefined) {
            this.onRangeDrag(f, null, true);
          } else {
            this.onRangeDrag(Math.min(f, anchor), Math.max(f, anchor), true);
          }
          this.onSeek(f);
        } else if (this._dragMode === 'handle-out') {
          const anchor = this._rangeAnchorFrame;
          if (anchor === null || anchor === undefined) {
            const f = this.xToFrame(relX);
            this.onRangeDrag(null, f, true);
            this.onSeek(f);
          } else {
            const f = this._xToVisualFrame(relX);
            const rawOut = clamp(f > anchor ? f - 1 : f, 0, this.maxFrame);
            this.onRangeDrag(Math.min(anchor, rawOut), Math.max(anchor, rawOut), true);
            this.onSeek(rawOut);
          }
        } else {
          // Cursor affordance for In/Out handles, draggable point markers, range trim/move, and zoomed pan
          const handle = this._hitTestRangeHandle(relX, relY);
          if (handle) {
            vp.style.cursor = 'ew-resize';
          } else if (e.altKey && this.zoom > 1) {
            vp.style.cursor = 'grab';
          } else if (e.pointerType !== 'touch') {
            const hoverHit = this._hitTestMarkerHit(relX, relY);
            if (
              hoverHit &&
              hoverHit.isPoint !== false &&
              hoverHit.notes &&
              hoverHit.notes.length === 1 &&
              typeof this.onNoteRetimed === 'function'
            ) {
              vp.style.cursor = 'grab';
            } else if (
              hoverHit &&
              hoverHit.kind === 'range' &&
              typeof this.onNoteRangeRetime === 'function'
            ) {
              const rangeMode = this._getRangeHitMode(hoverHit, relX);
              vp.style.cursor =
                rangeMode === 'start' || rangeMode === 'end'
                  ? 'ew-resize'
                  : rangeMode === 'move'
                    ? 'grab'
                    : 'pointer';
            } else {
              vp.style.cursor = 'pointer';
            }
          } else {
            vp.style.cursor = 'pointer';
          }
          this._updateHover(e.clientX, relX, relY, e.pointerType === 'touch');
        }

        this.requestRender();
      });

      const endDrag = (e) => {
        if (!this._dragMode && !this._pendingRetime && !this._pendingRangeRetime) return;
        if (e.pointerId !== this._dragPointerId) return;
        const prevMode = this._dragMode;
        const pendingRetime = this._pendingRetime;
        const pendingRangeRetime = this._pendingRangeRetime;
        this._dragMode = null;
        this._dragPointerId = null;
        this._rangeAnchorFrame = null;
        this._pendingRetime = null;
        this._pendingRangeRetime = null;
        try {
          if (vp.releasePointerCapture) vp.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }

        if (pendingRetime) {
          vp.style.cursor = 'pointer';
          if (e.type !== 'pointercancel') {
            if (prevMode === 'retime-note' && pendingRetime.active) {
              this._hideHover();
              if (
                pendingRetime.currentFrame !== pendingRetime.origFrame &&
                typeof this.onNoteRetimed === 'function'
              ) {
                this.onNoteRetimed(pendingRetime.noteId, pendingRetime.currentFrame);
              }
            } else {
              this.onSelectNote(pendingRetime.note);
            }
          } else {
            this._hideHover();
          }
          this.requestRender();
          return;
        }

        if (pendingRangeRetime) {
          vp.style.cursor = 'pointer';
          if (e.type !== 'pointercancel') {
            if (prevMode === 'retime-range' && pendingRangeRetime.active) {
              this._hideHover();
              if (
                (pendingRangeRetime.previewStart !== pendingRangeRetime.origStart ||
                  pendingRangeRetime.previewEnd !== pendingRangeRetime.origEnd) &&
                typeof this.onNoteRangeRetime === 'function'
              ) {
                this.onNoteRangeRetime(
                  pendingRangeRetime.noteId,
                  pendingRangeRetime.previewStart,
                  pendingRangeRetime.previewEnd,
                );
              }
            } else {
              this.onSelectNote(pendingRangeRetime.note);
            }
          } else {
            this._hideHover();
          }
          this.requestRender();
          return;
        }

        if (prevMode === 'canvas-pan') {
          vp.style.cursor = 'pointer';
          this.requestRender();
          return;
        }

        if (prevMode === 'range-paint') {
          if (this.range.inFrame !== null && this.range.inFrame === this.range.outFrame) {
            this.onRangeDrag(null, null, false);
          } else {
            this.onRangeDrag(this.range.inFrame, this.range.outFrame, false);
          }
        } else if (prevMode === 'handle-in' || prevMode === 'handle-out') {
          this.onRangeDrag(this.range.inFrame, this.range.outFrame, false);
        }
        this.onScrubEnd();

        // Hide hover popover on touch/pen release or if pointer ended outside viewport
        const rect = vp.getBoundingClientRect();
        if (
          e.pointerType !== 'mouse' ||
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        ) {
          this._hideHover();
        }
      };

      vp.addEventListener('pointerup', endDrag);
      vp.addEventListener('pointercancel', endDrag);
      vp.addEventListener('pointerleave', () => {
        if (!this._dragMode && !this._pendingRetime && !this._pendingRangeRetime) this._hideHover();
      });

      vp.addEventListener(
        'wheel',
        (e) => {
          if (e.target !== this.canvasEl) return;
          if (!this.loaded) return;
          e.preventDefault();
          this._closeClusterPopover();
          const rect = vp.getBoundingClientRect();
          const usableW = Math.max(1, rect.width - TRACK_PAD_X * 2);
          const anchorFrac = clamp((e.clientX - rect.left - TRACK_PAD_X) / usableW, 0, 1);

          if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            const panFrames = (delta / 240) * this.viewSpan;
            this.viewStart = clamp(this.viewStart + panFrames, 0, Math.max(0, this.totalFrames - this.viewSpan));
            this._invalidateWaveCache();
            this._syncOverviewBar();
            this.requestRender();
          } else {
            const factor = e.deltaY < 0 ? 1.28 : 1 / 1.28;
            this.setZoom(this.zoom * factor, anchorFrac);
          }
        },
        { passive: false },
      );

      if (this.btnZoomIn) {
        this.btnZoomIn.addEventListener('click', (e) => {
          if (e.detail > 0) this.btnZoomIn.blur();
          this.stepZoom(1.5);
        });
      }
      if (this.btnZoomOut) {
        this.btnZoomOut.addEventListener('click', (e) => {
          if (e.detail > 0) this.btnZoomOut.blur();
          this.stepZoom(1 / 1.5);
        });
      }
      if (this.btnZoomFit) {
        this.btnZoomFit.addEventListener('click', (e) => {
          if (e.detail > 0) this.btnZoomFit.blur();
          this.fitToView();
        });
      }
      if (this.zoomReadoutEl) {
        this.zoomReadoutEl.addEventListener('click', (e) => {
          if (this.zoom > 1.001) {
            if (e && e.detail > 0 && typeof this.zoomReadoutEl.blur === 'function') {
              this.zoomReadoutEl.blur();
            }
            this.fitToView();
          }
        });
      }

      if (this.btnLoadWaveform) {
        this.btnLoadWaveform.addEventListener('click', () => this.onRequestWaveform());
      }

      const ov = this.overviewEl;
      if (ov) {
        ov.addEventListener('pointerdown', (e) => {
          if (!this.loaded || this.zoom <= 1.01) return;
          if (this._panningOverview || this._overviewPointerId !== null) return;
          this._closeClusterPopover();
          this._panningOverview = true;
          this._overviewPointerId = e.pointerId;
          try {
            if (ov.setPointerCapture) ov.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          const rect = ov.getBoundingClientRect();
          const clickFrac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
          const winStartFrac = this.viewStart / this.totalFrames;
          const winWidthFrac = this.viewSpan / this.totalFrames;
          if (clickFrac >= winStartFrac && clickFrac <= winStartFrac + winWidthFrac) {
            this._panOffsetFrac = clickFrac - winStartFrac;
          } else {
            this._panOffsetFrac = winWidthFrac / 2;
            this.viewStart = clamp(
              (clickFrac - this._panOffsetFrac) * this.totalFrames,
              0,
              Math.max(0, this.totalFrames - this.viewSpan),
            );
            this._invalidateWaveCache();
            this._syncOverviewBar();
            this.requestRender();
          }
        });

        ov.addEventListener('pointermove', (e) => {
          if (!this._panningOverview || e.pointerId !== this._overviewPointerId) return;
          const rect = ov.getBoundingClientRect();
          const frac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
          this.viewStart = clamp(
            (frac - this._panOffsetFrac) * this.totalFrames,
            0,
            Math.max(0, this.totalFrames - this.viewSpan),
          );
          this._invalidateWaveCache();
          this._syncOverviewBar();
          this.requestRender();
        });

        const endPan = (e) => {
          if (!this._panningOverview || e.pointerId !== this._overviewPointerId) return;
          this._panningOverview = false;
          this._overviewPointerId = null;
          try {
            if (ov.releasePointerCapture) ov.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        };
        ov.addEventListener('pointerup', endPan);
        ov.addEventListener('pointercancel', endPan);
      }
    }

    _bindResize() {
      const sync = () => {
        const rect = this.viewportEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        this._width = rect.width;
        this._height = rect.height;
        this._dpr = Math.max(1, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
        this.canvasEl.width = Math.round(rect.width * this._dpr);
        this.canvasEl.height = Math.round(rect.height * this._dpr);
        this._invalidateWaveCache();
        this._overviewDirty = true;
        this._renderOverviewTicks();
        this.requestRender();
      };
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(sync).observe(this.viewportEl);
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', sync);
      }
      sync();
    }
  }

  Cutmark.roundedRectPath = roundedRectPath;
  Cutmark.Timeline = Timeline;
})(typeof window !== 'undefined' ? window : globalThis);
