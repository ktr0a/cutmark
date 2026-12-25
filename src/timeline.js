/* Cutmark — zoomable canvas timeline: waveform, Shift+drag ranges, draggable In/Out handles, clustered markers, and live scrub preview */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const { clamp, formatTimecode, formatDuration, noteDisplayColor } = Cutmark.utils;

  const RULER_H = 20;
  const RANGE_TRACK_H = 7;
  const MARKERS_H = 24;
  const CLUSTER_PX = 15;

  class Timeline {
    constructor(opts) {
      this.viewportEl = opts.viewportEl;
      this.canvasEl = opts.canvasEl;
      this.ctx = this.canvasEl.getContext('2d');

      this.hoverEl = opts.hoverEl;
      this.hoverCanvasEl = opts.hoverCanvasEl;
      this.hoverCtx = this.hoverCanvasEl ? this.hoverCanvasEl.getContext('2d') : null;
      this.hoverTcEl = opts.hoverTcEl;
      this.hoverFrameEl = opts.hoverFrameEl;
      this.hoverNoteEl = opts.hoverNoteEl;

      this.overviewEl = opts.overviewEl;
      this.overviewWindowEl = opts.overviewWindowEl;
      this.waveformStatusEl = opts.waveformStatusEl;
      this.btnLoadWaveform = opts.btnLoadWaveform;
      this.zoomReadoutEl = opts.zoomReadoutEl;
      this.btnZoomOut = opts.btnZoomOut;
      this.btnZoomIn = opts.btnZoomIn;
      this.btnZoomFit = opts.btnZoomFit;

      this.onScrubStart = opts.onScrubStart || (() => {});
      this.onSeek = opts.onSeek || (() => {});
      this.onScrubEnd = opts.onScrubEnd || (() => {});
      this.onRangeDrag = opts.onRangeDrag || (() => {});
      this.onSelectNote = opts.onSelectNote || (() => {});
      this.onZoomChange = opts.onZoomChange || (() => {});
      this.onRequestWaveform = opts.onRequestWaveform || (() => {});

      this.loaded = false;
      this.uiMode = 'easy';
      this.fps = 30;
      this.totalFrames = 1;
      this.duration = 0;
      this.currentFrame = 0;
      this.range = { inFrame: null, outFrame: null };

      this.allNotes = [];
      this.filteredIds = new Set();
      this.activeNoteId = null;

      this.waveformPeaks = null;
      this.waveformPerSecond = 80;

      // Secondary hidden video for live offline hover preview
      this._previewVideo = document.createElement('video');
      this._previewVideo.muted = true;
      this._previewVideo.preload = 'metadata';
      this._previewVideo.playsInline = true;
      this._previewReady = false;
      this._previewSeeking = false;
      this._previewQueuedTime = null;
      this._previewLastReqAt = 0;
      this._previewDrainTimer = null;

      this._previewVideo.addEventListener('loadedmetadata', () => {
        this._previewReady = true;
      });
      this._previewVideo.addEventListener('seeked', () => {
        this._previewSeeking = false;
        this._paintHoverPreview();
        if (this._previewQueuedTime !== null) {
          const next = this._previewQueuedTime;
          this._previewQueuedTime = null;
          this._seekPreview(next);
        }
      });

      this.zoom = 1;
      this.viewStart = 0;

      this._width = 0;
      this._height = 0;
      this._dpr = window.devicePixelRatio || 1;
      this._raf = null;

      // Pointer drag state: 'scrub' | 'range-paint' | 'handle-in' | 'handle-out' | null
      this._dragMode = null;
      this._rangeAnchorFrame = null;
      this._panningOverview = false;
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

    setUiMode(mode) {
      this.uiMode = mode === 'advanced' ? 'advanced' : 'easy';
      this.requestRender();
    }

    setVideo({ blobUrl, fps, duration, totalFrames, savedZoom = 1 }) {
      this.loaded = true;
      this.fps = fps || 30;
      this.duration = duration || 0;
      this.totalFrames = Math.max(1, totalFrames || Math.round(this.duration * this.fps) || 1);
      this.currentFrame = 0;
      this.range = { inFrame: null, outFrame: null };
      this.waveformPeaks = null;
      this.viewStart = 0;
      this.zoom = clamp(Number(savedZoom) || 1, 1, this.maxZoom);

      this._previewReady = false;
      this._previewSeeking = false;
      this._previewQueuedTime = null;
      if (this._previewDrainTimer) {
        clearTimeout(this._previewDrainTimer);
        this._previewDrainTimer = null;
      }
      if (blobUrl) {
        this._previewVideo.src = blobUrl;
        this._previewVideo.load();
      }

      this._syncZoomUi();
      this.requestRender();
    }

    updateTiming({ fps, totalFrames }) {
      if (!this.loaded) return;
      const frac = this.totalFrames > 0 ? this.viewStart / this.totalFrames : 0;
      this.fps = fps || this.fps;
      this.totalFrames = Math.max(1, totalFrames || this.totalFrames);
      this.viewStart = clamp(frac * this.totalFrames, 0, Math.max(0, this.totalFrames - this.viewSpan));
      this._syncZoomUi();
      this.requestRender();
    }

    setWaveformState(state, detail) {
      if (!this.waveformStatusEl) return;
      if (state === 'loading') {
        this.waveformStatusEl.textContent = detail || 'Decoding waveform…';
        this.waveformStatusEl.classList.remove('hidden');
        this.btnLoadWaveform.classList.add('hidden');
      } else if (state === 'deferred') {
        this.waveformStatusEl.textContent = '';
        this.waveformStatusEl.classList.add('hidden');
        this.btnLoadWaveform.classList.remove('hidden');
      } else if (state === 'unavailable') {
        this.waveformStatusEl.textContent = detail || 'No audio track';
        this.waveformStatusEl.classList.remove('hidden');
        this.btnLoadWaveform.classList.add('hidden');
      } else {
        this.waveformStatusEl.textContent = '';
        this.waveformStatusEl.classList.add('hidden');
        this.btnLoadWaveform.classList.add('hidden');
      }
    }

    setWaveform(peaks, perSecond) {
      this.waveformPeaks = peaks || null;
      this.waveformPerSecond = perSecond || 80;
      if (peaks) this.setWaveformState('ready');
      this.requestRender();
    }

    setNotes(allNotes, filteredNotes) {
      this.allNotes = allNotes || [];
      this.filteredIds = new Set((filteredNotes || allNotes || []).map((n) => n.id));
      this.requestRender();
    }

    setCurrentFrame(frame, { followPlayhead = true } = {}) {
      this.currentFrame = clamp(Math.round(frame), 0, this.maxFrame);
      if (followPlayhead && this.zoom > 1 && !this._dragMode && !this._panningOverview) {
        this._ensurePlayheadVisible();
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
      this._syncZoomUi();
      this.requestRender();
      if (persist) this.onZoomChange(this.zoom);
    }

    _ensurePlayheadVisible() {
      const span = this.viewSpan;
      const margin = span * 0.08;
      if (this.currentFrame < this.viewStart + margin || this.currentFrame > this.viewStart + span - margin) {
        this.viewStart = clamp(this.currentFrame - span * 0.2, 0, Math.max(0, this.totalFrames - span));
        this._syncOverviewBar();
      }
    }

    _syncZoomUi() {
      const label = this.zoom >= 10 ? `${Math.round(this.zoom)}×` : `${this.zoom.toFixed(1)}×`;
      this.zoomReadoutEl.textContent = label;
      this.overviewEl.classList.toggle('hidden', this.zoom <= 1.01);
      this._syncOverviewBar();
    }

    _syncOverviewBar() {
      if (this.zoom <= 1.01) return;
      const leftPct = (this.viewStart / this.totalFrames) * 100;
      const widthPct = Math.max(3, (this.viewSpan / this.totalFrames) * 100);
      this.overviewWindowEl.style.left = `${clamp(leftPct, 0, 100 - widthPct)}%`;
      this.overviewWindowEl.style.width = `${widthPct}%`;
    }

    frameToX(frame) {
      return ((frame - this.viewStart) / this.viewSpan) * this._width;
    }

    xToFrame(x) {
      const frac = clamp(x / Math.max(1, this._width), 0, 1);
      return clamp(Math.round(this.viewStart + frac * this.viewSpan), 0, this.maxFrame);
    }

    requestRender() {
      if (this._raf !== null) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = null;
        this._renderNow();
      });
    }

    _renderNow() {
      const w = this._width;
      const h = this._height;
      if (!w || !h) return;

      const ctx = this.ctx;
      ctx.save();
      ctx.scale(this._dpr, this._dpr);

      ctx.fillStyle = '#15171a';
      ctx.fillRect(0, 0, w, h);

      const waveTop = RULER_H;
      const markerAreaH = RANGE_TRACK_H + MARKERS_H;
      const rangeTrackTop = Math.max(waveTop + 14, h - markerAreaH);
      const pointTrackTop = rangeTrackTop + RANGE_TRACK_H;
      const waveH = Math.max(12, rangeTrackTop - waveTop);

      this._drawRuler(ctx, w, RULER_H);
      this._drawWaveform(ctx, w, waveTop, waveH);
      this._drawRange(ctx, w, RULER_H, h - RULER_H);
      this._drawMarkers(ctx, w, waveTop, rangeTrackTop, pointTrackTop, h - pointTrackTop);

      if (this._hoverX !== null && !this._dragMode && this.loaded) {
        ctx.strokeStyle = 'rgba(242, 240, 235, 0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(this._hoverX + 0.5, RULER_H);
        ctx.lineTo(this._hoverX + 0.5, h);
        ctx.stroke();
      }

      if (this.loaded) {
        const px = this.frameToX(this.currentFrame);
        if (px >= -2 && px <= w + 2) {
          ctx.strokeStyle = '#f2f0eb';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(px, 0);
          ctx.lineTo(px, h);
          ctx.stroke();

          ctx.fillStyle = '#2eb8a6';
          ctx.beginPath();
          ctx.moveTo(px - 5, 0);
          ctx.lineTo(px + 5, 0);
          ctx.lineTo(px + 5, 6);
          ctx.lineTo(px, 11);
          ctx.lineTo(px - 5, 6);
          ctx.closePath();
          ctx.fill();
        }
      }

      ctx.restore();
    }

    _drawRuler(ctx, w, h) {
      ctx.fillStyle = '#1b1e22';
      ctx.fillRect(0, 0, w, h);

      if (this.loaded) {
        const viewSec = this.viewSpan / this.fps;
        const pxPerSec = w / Math.max(0.001, viewSec);
        const stepsSec = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
        let stepSec = stepsSec[stepsSec.length - 1];
        for (const s of stepsSec) {
          if (s * pxPerSec >= 82) {
            stepSec = s;
            break;
          }
        }

        const startSec = this.viewStart / this.fps;
        const endSec = (this.viewStart + this.viewSpan) / this.fps;
        const firstTick = Math.ceil(startSec / stepSec) * stepSec;

        ctx.font = '10px "Cascadia Mono", "SF Mono", Consolas, monospace';
        ctx.textBaseline = 'top';

        for (let t = firstTick; t <= endSec + stepSec * 0.01; t += stepSec) {
          const f = Math.round(t * this.fps);
          const x = this.frameToX(f);
          if (x < -30 || x > w + 30) continue;

          ctx.strokeStyle = '#333840';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(Math.round(x) + 0.5, h - 6);
          ctx.lineTo(Math.round(x) + 0.5, h);
          ctx.stroke();

          ctx.fillStyle = '#8b919c';
          const label =
            stepSec < 1
              ? formatTimecode(f, this.fps)
              : formatDuration(Math.floor(t));
          ctx.fillText(label, x + 4, 4);
        }

        const pxPerFrame = w / this.viewSpan;
        if (pxPerFrame >= 4) {
          const fStart = Math.floor(this.viewStart);
          const fEnd = Math.ceil(this.viewStart + this.viewSpan);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
          ctx.beginPath();
          for (let f = fStart; f <= fEnd; f++) {
            const x = Math.round(this.frameToX(f)) + 0.5;
            ctx.moveTo(x, h - 3);
            ctx.lineTo(x, h);
          }
          ctx.stroke();
        }
      }

      ctx.strokeStyle = '#2b2f36';
      ctx.beginPath();
      ctx.moveTo(0, h - 0.5);
      ctx.lineTo(w, h - 0.5);
      ctx.stroke();
    }

    _drawWaveform(ctx, w, top, h) {
      const midY = top + h / 2;
      ctx.strokeStyle = 'rgba(242, 240, 235, 0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(midY) + 0.5);
      ctx.lineTo(w, Math.round(midY) + 0.5);
      ctx.stroke();

      const peaks = this.waveformPeaks;
      if (!peaks || !peaks.length) return;

      const perSec = this.waveformPerSecond;
      const halfAmp = h / 2 - 4;
      const playheadX = this.frameToX(this.currentFrame);
      const stepPx = 2;

      for (let x = 0; x < w; x += stepPx) {
        const f0 = this.viewStart + (x / w) * this.viewSpan;
        const f1 = this.viewStart + ((x + stepPx) / w) * this.viewSpan;
        const idx0 = clamp(Math.floor((f0 / this.fps) * perSec), 0, peaks.length - 1);
        const idx1 = clamp(Math.ceil((f1 / this.fps) * perSec), idx0 + 1, peaks.length);

        let peak = 0;
        for (let i = idx0; i < idx1; i++) {
          if (peaks[i] > peak) peak = peaks[i];
        }

        const barH = Math.max(1, peak * halfAmp);
        ctx.fillStyle = x <= playheadX ? 'rgba(46, 184, 166, 0.7)' : 'rgba(130, 138, 150, 0.42)';
        ctx.fillRect(x, midY - barH, Math.max(1, stepPx - 0.5), barH * 2);
      }
    }

    _drawRange(ctx, w, top, h) {
      const { inFrame, outFrame } = this.range;
      if (inFrame === null && outFrame === null) return;

      if (inFrame !== null && outFrame !== null && outFrame >= inFrame) {
        const x0 = this.frameToX(inFrame);
        const x1 = this.frameToX(outFrame + 1);
        if (x1 >= 0 && x0 <= w) {
          const rx = Math.max(0, x0);
          const rw = Math.min(w, x1) - rx;
          ctx.fillStyle = 'rgba(46, 184, 166, 0.14)';
          ctx.fillRect(rx, top, rw, h);
        }
      }

      const drawBracket = (frame, isIn) => {
        if (frame === null) return;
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
      drawBracket(outFrame, false);
    }

    _drawMarkers(ctx, w, waveTop, rangeTop, pointTop, pointH) {
      // Marker lane background
      ctx.fillStyle = '#181b1f';
      ctx.fillRect(0, rangeTop, w, RANGE_TRACK_H + pointH);
      ctx.strokeStyle = '#2a2e35';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, rangeTop + 0.5);
      ctx.lineTo(w, rangeTop + 0.5);
      ctx.stroke();

      this._rangeHits = [];
      this._pointHits = [];

      const rangeNotes = [];
      const pointNotes = [];
      for (const n of this.allNotes) {
        if (n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame) {
          rangeNotes.push(n);
        } else {
          pointNotes.push(n);
        }
      }

      // 1. Dedicated 7px sub-track for range bars so they never occlude point dots
      const sortedRanges = rangeNotes.sort((a, b) => {
        const aRank = a.id === this.activeNoteId ? 2 : this.filteredIds.has(a.id) ? 1 : 0;
        const bRank = b.id === this.activeNoteId ? 2 : this.filteredIds.has(b.id) ? 1 : 0;
        return aRank - bRank;
      });

      for (const n of sortedRanges) {
        const isVisible = this.filteredIds.has(n.id);
        const isActive = n.id === this.activeNoteId;
        const color = noteDisplayColor(n, this.uiMode);
        const alpha = isActive ? 1 : isVisible ? 0.9 : 0.2;

        const x0 = this.frameToX(n.frame);
        const x1 = this.frameToX(n.endFrame);
        if (x1 < -6 || x0 > w + 6) continue;
        const rx = Math.max(-4, x0);
        const rw = Math.max(8, Math.min(w + 4, x1) - rx);

        ctx.save();
        if (isActive) {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.13;
          ctx.fillRect(rx, waveTop, rw, rangeTop - waveTop);
        }
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(rx, rangeTop + 2, rw, 4, 2);
        ctx.fill();
        if (isActive) {
          ctx.strokeStyle = '#f2f0eb';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        ctx.restore();

        this._rangeHits.push({
          notes: [n],
          x0: rx - 2,
          x1: rx + rw + 2,
          y0: rangeTop,
          y1: rangeTop + RANGE_TRACK_H + 1,
        });
      }

      // 2. Cluster nearby point markers within CLUSTER_PX so dense notes remain readable & clickable
      const visiblePoints = pointNotes
        .map((n) => ({ note: n, x: this.frameToX(n.frame), visible: this.filteredIds.has(n.id) }))
        .filter((item) => item.x >= -10 && item.x <= w + 10)
        .sort((a, b) => a.x - b.x);

      const clusters = [];
      for (const item of visiblePoints) {
        const last = clusters[clusters.length - 1];
        if (last && item.x - last.anchorX <= CLUSTER_PX && item.visible === last.visible) {
          last.items.push(item);
          last.cx = last.items.reduce((s, it) => s + it.x, 0) / last.items.length;
        } else {
          clusters.push({
            anchorX: item.x,
            cx: item.x,
            visible: item.visible,
            items: [item],
          });
        }
      }

      // Render non-active first, active cluster on top
      clusters.sort((a, b) => {
        const aAct = a.items.some((i) => i.note.id === this.activeNoteId) ? 2 : a.visible ? 1 : 0;
        const bAct = b.items.some((i) => i.note.id === this.activeNoteId) ? 2 : b.visible ? 1 : 0;
        return aAct - bAct;
      });

      const midY = pointTop + pointH / 2;

      for (const cl of clusters) {
        const notes = cl.items.map((i) => i.note);
        const activeNote = notes.find((n) => n.id === this.activeNoteId) || null;
        const rep = activeNote || notes[0];
        const color = noteDisplayColor(rep, this.uiMode);
        const isActive = Boolean(activeNote);
        const alpha = isActive ? 1 : cl.visible ? 0.94 : 0.2;
        const x = cl.cx;

        ctx.save();
        // Vertical cue line into waveform
        ctx.strokeStyle = color;
        ctx.globalAlpha = isActive ? 0.55 : cl.visible ? 0.2 : 0.05;
        ctx.lineWidth = isActive ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(x, waveTop);
        ctx.lineTo(x, rangeTop);
        ctx.stroke();

        ctx.globalAlpha = alpha;
        if (notes.length === 1) {
          const r = isActive ? 5.2 : 4.2;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(x, midY, r, 0, Math.PI * 2);
          ctx.fill();

          if (Array.isArray(rep.strokes) && rep.strokes.length > 0) {
            ctx.fillStyle = '#15171a';
            ctx.beginPath();
            ctx.arc(x, midY, 1.8, 0, Math.PI * 2);
            ctx.fill();
          }
          if (isActive) {
            ctx.strokeStyle = '#f2f0eb';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.arc(x, midY, r + 0.5, 0, Math.PI * 2);
            ctx.stroke();
          }
          this._pointHits.push({ notes, x0: x - 7, x1: x + 7, y0: pointTop - 1, y1: pointTop + pointH });
        } else {
          // Multi-note cluster pill with count
          const label = String(notes.length);
          const pw = Math.max(16, 8 + label.length * 6);
          const ph = 13;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.roundRect(x - pw / 2, midY - ph / 2, pw, ph, 6.5);
          ctx.fill();
          if (isActive) {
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
      if (y < RULER_H || y > RULER_H + 22) return null;
      const { inFrame, outFrame } = this.range;
      if (inFrame !== null && Math.abs(x - this.frameToX(inFrame)) <= 10) return 'handle-in';
      if (outFrame !== null && Math.abs(x - this.frameToX(outFrame)) <= 10) return 'handle-out';
      return null;
    }

    _hitTestMarker(x, y) {
      // Point markers always win over range bars
      for (let i = this._pointHits.length - 1; i >= 0; i--) {
        const m = this._pointHits[i];
        if (x >= m.x0 && x <= m.x1 && y >= m.y0 && y <= m.y1) return m.notes;
      }
      for (let i = this._rangeHits.length - 1; i >= 0; i--) {
        const m = this._rangeHits[i];
        if (x >= m.x0 && x <= m.x1 && y >= m.y0 && y <= m.y1) return m.notes;
      }
      return null;
    }

    _seekPreview(timeSec) {
      if (!this._previewReady || !this.loaded) return;
      const clamped = clamp(timeSec, 0, Math.max(0, this.duration - 0.01));
      if (this._previewSeeking) {
        this._previewQueuedTime = clamped;
        return;
      }
      const now = performance.now();
      const elapsed = now - this._previewLastReqAt;
      if (elapsed < 55) {
        this._previewQueuedTime = clamped;
        if (!this._previewDrainTimer) {
          this._previewDrainTimer = setTimeout(() => {
            this._previewDrainTimer = null;
            if (!this._previewSeeking && this._previewQueuedTime !== null) {
              const next = this._previewQueuedTime;
              this._previewQueuedTime = null;
              this._seekPreview(next);
            }
          }, 60 - elapsed);
        }
        return;
      }
      this._previewLastReqAt = now;
      if (Math.abs(this._previewVideo.currentTime - clamped) < 0.02) {
        this._paintHoverPreview();
        return;
      }
      this._previewSeeking = true;
      try {
        this._previewVideo.currentTime = clamped;
      } catch {
        this._previewSeeking = false;
      }
    }

    _paintHoverPreview() {
      if (!this.hoverCtx || !this.hoverCanvasEl || !this._previewReady) return;
      const vw = this._previewVideo.videoWidth;
      const vh = this._previewVideo.videoHeight;
      if (!vw || !vh) return;
      const cw = 192;
      const ch = Math.max(60, Math.min(130, Math.round(cw * (vh / vw))));
      if (this.hoverCanvasEl.width !== cw || this.hoverCanvasEl.height !== ch) {
        this.hoverCanvasEl.width = cw;
        this.hoverCanvasEl.height = ch;
      }
      this.hoverCtx.drawImage(this._previewVideo, 0, 0, cw, ch);
      this.hoverCanvasEl.classList.remove('hidden');
      this._positionHoverPopover(this._lastClientX);
    }

    _positionHoverPopover(clientX) {
      if (this.hoverEl.classList.contains('hidden')) return;
      const vpRect = this.viewportEl.getBoundingClientRect();
      const popW = this.hoverEl.offsetWidth || 196;
      const left = clamp(clientX - popW / 2, 8, window.innerWidth - popW - 8);
      // Anchor via bottom so popover height changes never drop over the timeline
      const bottom = Math.max(8, window.innerHeight - vpRect.top + 10);
      this.hoverEl.style.left = `${Math.round(left)}px`;
      this.hoverEl.style.top = 'auto';
      this.hoverEl.style.bottom = `${Math.round(bottom)}px`;
    }

    _updateHover(clientX, relX, relY) {
      if (!this.loaded) return;
      this._lastClientX = clientX;
      const frame = this.xToFrame(relX);
      const hitNotes = this._hitTestMarker(relX, relY);

      this.hoverTcEl.textContent = formatTimecode(frame, this.fps);
      this.hoverFrameEl.textContent = `#${frame}`;

      if (this._previewReady) {
        this._seekPreview((frame + 0.5) / this.fps);
      } else if (this.hoverCanvasEl) {
        this.hoverCanvasEl.classList.add('hidden');
      }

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

      this.hoverEl.classList.remove('hidden');
      this._positionHoverPopover(clientX);
    }

    _hideHover() {
      this._hoverX = null;
      this.hoverEl.classList.add('hidden');
      this.requestRender();
    }

    _bindEvents() {
      const vp = this.viewportEl;

      vp.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !this.loaded) return;
        const rect = vp.getBoundingClientRect();
        const relX = clamp(e.clientX - rect.left, 0, rect.width);
        const relY = clamp(e.clientY - rect.top, 0, rect.height);

        // 1. Check In/Out drag handles
        const handle = this._hitTestRangeHandle(relX, relY);
        if (handle) {
          this._dragMode = handle;
          vp.setPointerCapture(e.pointerId);
          this.onScrubStart();
          return;
        }

        // 2. Shift+Drag paints a fresh In/Out range directly on the timeline
        if (e.shiftKey) {
          const anchor = this.xToFrame(relX);
          this._dragMode = 'range-paint';
          this._rangeAnchorFrame = anchor;
          vp.setPointerCapture(e.pointerId);
          this.onScrubStart();
          this.onRangeDrag(anchor, anchor, true);
          this.onSeek(anchor);
          return;
        }

        // 3. Direct click on a note marker or cluster
        const hitNotes = this._hitTestMarker(relX, relY);
        if (hitNotes && hitNotes.length) {
          let chosen = hitNotes[0];
          if (hitNotes.length > 1) {
            const idx = hitNotes.findIndex((n) => n.id === this.activeNoteId);
            chosen = hitNotes[(idx + 1) % hitNotes.length];
          }
          this.onSelectNote(chosen);
          return;
        }

        // 4. Normal playhead scrubbing
        this._dragMode = 'scrub';
        vp.setPointerCapture(e.pointerId);
        this.onScrubStart();
        this.onSeek(this.xToFrame(relX));
        this._updateHover(e.clientX, relX, relY);
      });

      vp.addEventListener('pointermove', (e) => {
        if (!this.loaded) return;
        const rect = vp.getBoundingClientRect();
        const relX = clamp(e.clientX - rect.left, 0, rect.width);
        const relY = clamp(e.clientY - rect.top, 0, rect.height);
        this._hoverX = relX;

        if (this._dragMode === 'scrub') {
          this.onSeek(this.xToFrame(relX));
        } else if (this._dragMode === 'range-paint') {
          const f = this.xToFrame(relX);
          this.onRangeDrag(Math.min(this._rangeAnchorFrame, f), Math.max(this._rangeAnchorFrame, f), true);
          this.onSeek(f);
        } else if (this._dragMode === 'handle-in') {
          const f = this.xToFrame(relX);
          const outF = this.range.outFrame;
          this.onRangeDrag(f, outF, true);
          this.onSeek(f);
        } else if (this._dragMode === 'handle-out') {
          const f = this.xToFrame(relX);
          const inF = this.range.inFrame;
          this.onRangeDrag(inF, f, true);
          this.onSeek(f);
        } else {
          // Cursor affordance for In/Out handles
          const handle = this._hitTestRangeHandle(relX, relY);
          vp.style.cursor = handle ? 'ew-resize' : 'pointer';
        }

        this._updateHover(e.clientX, relX, relY);
        this.requestRender();
      });

      const endDrag = (e) => {
        if (!this._dragMode) return;
        const prevMode = this._dragMode;
        this._dragMode = null;
        this._rangeAnchorFrame = null;
        try {
          vp.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        if (prevMode === 'range-paint' || prevMode === 'handle-in' || prevMode === 'handle-out') {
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
        if (!this._dragMode) this._hideHover();
      });

      vp.addEventListener(
        'wheel',
        (e) => {
          if (!this.loaded) return;
          e.preventDefault();
          const rect = vp.getBoundingClientRect();
          const anchorFrac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);

          if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            const panFrames = (delta / 240) * this.viewSpan;
            this.viewStart = clamp(this.viewStart + panFrames, 0, Math.max(0, this.totalFrames - this.viewSpan));
            this._syncOverviewBar();
            this.requestRender();
          } else {
            const factor = e.deltaY < 0 ? 1.28 : 1 / 1.28;
            this.setZoom(this.zoom * factor, anchorFrac);
          }
        },
        { passive: false },
      );

      this.btnZoomIn.addEventListener('click', (e) => {
        if (e.detail > 0) this.btnZoomIn.blur();
        const anchor = clamp((this.currentFrame - this.viewStart) / this.viewSpan, 0, 1);
        this.setZoom(this.zoom * 1.5, anchor);
      });
      this.btnZoomOut.addEventListener('click', (e) => {
        if (e.detail > 0) this.btnZoomOut.blur();
        const anchor = clamp((this.currentFrame - this.viewStart) / this.viewSpan, 0, 1);
        this.setZoom(this.zoom / 1.5, anchor);
      });
      this.btnZoomFit.addEventListener('click', (e) => {
        if (e.detail > 0) this.btnZoomFit.blur();
        this.setZoom(1, 0);
      });

      if (this.btnLoadWaveform) {
        this.btnLoadWaveform.addEventListener('click', () => this.onRequestWaveform());
      }

      const ov = this.overviewEl;
      ov.addEventListener('pointerdown', (e) => {
        if (!this.loaded || this.zoom <= 1.01) return;
        this._panningOverview = true;
        ov.setPointerCapture(e.pointerId);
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
          this._syncOverviewBar();
          this.requestRender();
        }
      });

      ov.addEventListener('pointermove', (e) => {
        if (!this._panningOverview) return;
        const rect = ov.getBoundingClientRect();
        const frac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        this.viewStart = clamp(
          (frac - this._panOffsetFrac) * this.totalFrames,
          0,
          Math.max(0, this.totalFrames - this.viewSpan),
        );
        this._syncOverviewBar();
        this.requestRender();
      });

      const endPan = (e) => {
        if (!this._panningOverview) return;
        this._panningOverview = false;
        try {
          ov.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      };
      ov.addEventListener('pointerup', endPan);
      ov.addEventListener('pointercancel', endPan);
    }

    _bindResize() {
      const sync = () => {
        const rect = this.viewportEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        this._width = rect.width;
        this._height = rect.height;
        this._dpr = Math.max(1, window.devicePixelRatio || 1);
        this.canvasEl.width = Math.round(rect.width * this._dpr);
        this.canvasEl.height = Math.round(rect.height * this._dpr);
        this.requestRender();
      };
      if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(sync).observe(this.viewportEl);
      }
      window.addEventListener('resize', sync);
      sync();
    }
  }

  /**
   * Decode audio track from a local video File using Web Audio API.
   * Caps maximum buffer decoding to 450 MB to avoid browser OOM crashes on raw 4K files.
   */
  const MAX_DECODE_BYTES = 450 * 1024 * 1024;

  async function extractWaveformFromFile(file, durationSec) {
    if (file && file.size > MAX_DECODE_BYTES) {
      throw new Error('File too large for in-browser waveform decoding');
    }
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) throw new Error('Web Audio unavailable');
    const buf = await file.arrayBuffer();
    const ctx = new AudioCtx();
    try {
      const audioBuf = await ctx.decodeAudioData(buf);
      const dur = durationSec || audioBuf.duration || 1;
      const perSec = clamp(Math.round(4000 / Math.max(1, dur)), 10, 100);
      const totalBins = Math.max(120, Math.min(8000, Math.ceil(dur * perSec)));
      const peaks = new Float32Array(totalBins);
      const channels = audioBuf.numberOfChannels;
      const len = audioBuf.length;
      const samplesPerBin = Math.max(1, Math.floor(len / totalBins));

      for (let ch = 0; ch < channels; ch++) {
        const data = audioBuf.getChannelData(ch);
        for (let b = 0; b < totalBins; b++) {
          const start = b * samplesPerBin;
          const end = Math.min(len, start + samplesPerBin);
          const stride = Math.max(1, Math.floor((end - start) / 48));
          let max = peaks[b];
          for (let i = start; i < end; i += stride) {
            const v = Math.abs(data[i]);
            if (v > max) max = v;
          }
          peaks[b] = max;
        }
      }

      let globalMax = 0;
      for (let i = 0; i < peaks.length; i++) {
        if (peaks[i] > globalMax) globalMax = peaks[i];
      }
      if (globalMax > 0.001) {
        for (let i = 0; i < peaks.length; i++) {
          peaks[i] = Math.min(1, peaks[i] / globalMax);
        }
      }
      return { peaks, perSecond: totalBins / dur };
    } finally {
      ctx.close().catch(() => {});
    }
  }

  Cutmark.Timeline = Timeline;
  Cutmark.extractWaveformFromFile = extractWaveformFromFile;
})(window);
