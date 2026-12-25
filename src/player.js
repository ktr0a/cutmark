/* Cutmark — frame-exact HTML5 video player, auto-FPS detector, pre-roll replay, and snapshot capture */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const { clamp, formatTimecode, parseTimecode } = Cutmark.utils;

  const FORWARD_SHUTTLE = [1, 2, 4, 8];
  const REVERSE_SHUTTLE = [-1, -2, -4, -8];
  const SPEED_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];
  const STANDARD_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
  const SMPTE_4PART_RE = /^(\d{1,2}):(\d{1,2}):(\d{1,2})([:;.])(\d{1,2})$/;
  const SMPTE_3PART_RE = /^(\d{1,2}):(\d{1,2}):(\d{1,2})$/;
  const SHORT_DF_TC_RE = /^(\d{1,2}):(\d{1,2})([.;])(\d{1,2})$/;

  function _exactRate(fps) {
    if (Cutmark.utils && typeof Cutmark.utils.exactFps === 'function') {
      return Cutmark.utils.exactFps(fps);
    }
    const f = Number(fps);
    if (!Number.isFinite(f) || f <= 0) return 30;
    if (Math.abs(f - 23.976) < 0.005) return 24000 / 1001;
    if (Math.abs(f - 29.97) < 0.005) return 30000 / 1001;
    if (Math.abs(f - 59.94) < 0.005) return 60000 / 1001;
    return f;
  }

  function getDropFrameInfo(fps) {
    const fpsNum = Number(fps) > 0 ? Number(fps) : 30;
    if (Math.abs(fpsNum - 29.97) < 0.015 || Math.abs(fpsNum - 30000 / 1001) < 0.015) {
      return { supported: true, nominalFps: 30, dropFrames: 2 };
    }
    if (Math.abs(fpsNum - 59.94) < 0.015 || Math.abs(fpsNum - 60000 / 1001) < 0.015) {
      return { supported: true, nominalFps: 60, dropFrames: 4 };
    }
    return { supported: false, nominalFps: Math.max(1, Math.round(fpsNum)), dropFrames: 0 };
  }

  function formatFallbackSmpte(frame, fps, { startTcFrames = 0, dropFrame = false } = {}) {
    const dfInfo = getDropFrameInfo(fps);
    const nominalFps = dfInfo.nominalFps;
    const offset = Number.isFinite(Number(startTcFrames)) ? Math.max(0, Math.round(Number(startTcFrames))) : 0;
    const f = Math.max(0, Math.round(frame || 0) + offset);
    const pad2 = (n) => String(n).padStart(2, '0');

    if (dropFrame && dfInfo.supported) {
      const dropFrames = dfInfo.dropFrames;
      const framesPer10Min = nominalFps * 600 - dropFrames * 9;
      const framesPerMin = nominalFps * 60 - dropFrames;
      const framesPer24Hr = framesPer10Min * 144;
      const f24 = f % framesPer24Hr;
      const d = Math.floor(f24 / framesPer10Min);
      const m = f24 % framesPer10Min;
      const extraDrops = m < dropFrames ? 0 : Math.floor((m - dropFrames) / framesPerMin);
      const adjusted = f24 + dropFrames * 9 * d + dropFrames * extraDrops;

      const remFrames = adjusted % nominalFps;
      const totalSec = Math.floor(adjusted / nominalFps);
      const secs = totalSec % 60;
      const mins = Math.floor(totalSec / 60) % 60;
      const hrs = Math.floor(totalSec / 3600) % 24;
      return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)};${pad2(remFrames)}`;
    }

    const totalSec = Math.floor(f / nominalFps);
    const hrs = Math.floor(totalSec / 3600) % 24;
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const remFrames = Math.min(99, f % nominalFps);
    return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}:${pad2(remFrames)}`;
  }

  function parseFallbackStartTcToFrames(str, fps, dropFrame) {
    if (typeof str !== 'string') return 0;
    const match = str.trim().match(SMPTE_4PART_RE);
    if (!match) return 0;
    const hrs = Math.max(0, parseInt(match[1], 10) % 24);
    const mins = clamp(parseInt(match[2], 10), 0, 59);
    const secs = clamp(parseInt(match[3], 10), 0, 59);
    const sep = match[4];
    const dfInfo = getDropFrameInfo(fps);
    const nominalFps = dfInfo.nominalFps;
    let frames = clamp(parseInt(match[5], 10), 0, Math.max(0, nominalFps - 1));
    const explicitDf =
      typeof dropFrame === 'boolean'
        ? dropFrame
        : typeof dropFrame === 'object' && dropFrame !== null && typeof dropFrame.dropFrame === 'boolean'
          ? dropFrame.dropFrame
          : null;
    const useDf = dfInfo.supported && (explicitDf !== null ? explicitDf : sep === ';');
    if (useDf && secs === 0 && mins % 10 !== 0 && frames < dfInfo.dropFrames) {
      frames = dfInfo.dropFrames;
    }
    const totalMinutes = hrs * 60 + mins;
    const rawFrames = (hrs * 3600 + mins * 60 + secs) * nominalFps + frames;
    if (useDf) {
      const dropped = dfInfo.dropFrames * (totalMinutes - Math.floor(totalMinutes / 10));
      return Math.max(0, rawFrames - dropped);
    }
    return Math.max(0, rawFrames);
  }

  function snapFps(measured) {
    if (!Number.isFinite(measured) || measured < 10 || measured > 125) return null;
    let bestRate = null;
    let bestErr = 0.025;
    for (const rate of STANDARD_RATES) {
      const err = Math.abs(measured - rate) / rate;
      if (err < bestErr) {
        bestErr = err;
        bestRate = rate;
      }
    }
    if (bestRate !== null) return bestRate;
    return Math.round(measured);
  }

  function renderFrameToCanvas(videoEl, strokes, opts) {
    const options = opts || {};
    const vw = (videoEl && videoEl.videoWidth) || (options.skipVideoDraw && options.canvas ? options.canvas.width : 0) || 0;
    const vh = (videoEl && videoEl.videoHeight) || (options.skipVideoDraw && options.canvas ? options.canvas.height : 0) || 0;
    if (!vw || !vh) return null;

    let w = vw;
    let h = vh;
    let scale = 1;
    if (Number.isFinite(options.maxEdge) && options.maxEdge > 0 && Math.max(vw, vh) > options.maxEdge) {
      scale = Math.min(scale, options.maxEdge / Math.max(vw, vh));
    }
    if (Number.isFinite(options.maxWidth) && options.maxWidth > 0 && vw > options.maxWidth) {
      scale = Math.min(scale, options.maxWidth / vw);
    }
    if (scale < 1) {
      w = Math.max(1, Math.round(vw * scale));
      h = Math.max(1, Math.round(vh * scale));
    }

    const reusedCanvas = Boolean(options.canvas);
    const canvas = options.canvas || document.createElement('canvas');
    const sizeMatches = reusedCanvas && canvas.width === w && canvas.height === h;
    if (!sizeMatches) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (!(options.skipVideoDraw && sizeMatches)) {
      if (reusedCanvas && sizeMatches && typeof ctx.clearRect === 'function') {
        ctx.clearRect(0, 0, w, h);
      }
      ctx.drawImage(videoEl, 0, 0, w, h);
    }

    if (Array.isArray(strokes) && strokes.length > 0 && Cutmark.Annotator) {
      const canUseVideo =
        Boolean(videoEl) &&
        (!options.skipVideoDraw || typeof videoEl.readyState !== 'number' || videoEl.readyState >= 2);
      Cutmark.Annotator.render(ctx, strokes, w, h, { source: canUseVideo ? videoEl : canvas });
    }
    return canvas;
  }

  function captureFrameDataUrl(videoEl, strokes, opts) {
    const options = opts || {};
    const canvas = renderFrameToCanvas(videoEl, strokes, options);
    if (!canvas) return null;
    try {
      return canvas.toDataURL('image/jpeg', options.quality ?? 0.8);
    } catch {
      return null;
    } finally {
      if (!options.canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }

  function captureFrameBlobUrl(videoEl, strokes, opts) {
    const options = opts || {};
    const canvas = renderFrameToCanvas(videoEl, strokes, options);
    if (!canvas) return Promise.resolve(null);
    const ownsCanvas = !options.canvas;
    const releaseCanvas = () => {
      if (ownsCanvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    return new Promise((resolve) => {
      try {
        canvas.toBlob(
          (blob) => {
            releaseCanvas();
            if (!blob) {
              resolve(null);
              return;
            }
            try {
              resolve(URL.createObjectURL(blob));
            } catch {
              resolve(null);
            }
          },
          'image/jpeg',
          options.quality ?? 0.8,
        );
      } catch {
        releaseCanvas();
        resolve(null);
      }
    });
  }

  function captureFrameJpegBytes(videoEl, strokes, opts) {
    const options = opts || {};
    const canvas = renderFrameToCanvas(videoEl, strokes, options);
    if (!canvas) return Promise.resolve(null);
    const ownsCanvas = !options.canvas;
    const releaseCanvas = () => {
      if (ownsCanvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    return new Promise((resolve) => {
      try {
        canvas.toBlob(
          (blob) => {
            releaseCanvas();
            if (!blob) {
              resolve(null);
              return;
            }
            blob
              .arrayBuffer()
              .then((buf) => resolve(new Uint8Array(buf)))
              .catch(() => resolve(null));
          },
          'image/jpeg',
          options.quality ?? 0.92,
        );
      } catch {
        releaseCanvas();
        resolve(null);
      }
    });
  }

  async function copyFrameToClipboard(videoEl, strokes, opts) {
    const nav = typeof navigator !== 'undefined' ? navigator : global.navigator;
    const ClipboardItemCtor = typeof ClipboardItem !== 'undefined' ? ClipboardItem : global.ClipboardItem;
    if (global.isSecureContext === false) {
      return { ok: false, reason: 'Clipboard image copy requires a secure context (HTTPS or localhost).' };
    }
    if (!nav || !nav.clipboard || typeof nav.clipboard.write !== 'function' || typeof ClipboardItemCtor !== 'function') {
      return { ok: false, reason: 'Clipboard image copy is not supported in this browser.' };
    }

    const options = opts || {};
    const canvas = renderFrameToCanvas(videoEl, strokes, options);
    if (!canvas) {
      return { ok: false, reason: 'No video frame available to copy.' };
    }

    const ownsCanvas = !options.canvas;
    const releaseCanvas = () => {
      if (ownsCanvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };

    try {
      const blob = await new Promise((resolve) => {
        try {
          canvas.toBlob((b) => resolve(b || null), 'image/png');
        } catch {
          resolve(null);
        }
      });
      releaseCanvas();
      if (!blob) {
        return { ok: false, reason: 'Could not encode frame as PNG.' };
      }
      const item = new ClipboardItemCtor({ 'image/png': blob });
      await nav.clipboard.write([item]);
      return { ok: true };
    } catch (err) {
      releaseCanvas();
      return {
        ok: false,
        reason: (err && err.message) || 'Clipboard write was blocked by the browser.',
      };
    }
  }

  function blurIfMouseClick(e, btn) {
    if (e && e.detail > 0 && btn && typeof btn.blur === 'function') {
      btn.blur();
    }
  }

  class Player {
    constructor(opts) {
      this.videoEl = opts.videoEl;
      this.stageEl = opts.stageEl;
      this.containerEl = opts.containerEl;
      this.annotHostEl = opts.annotHostEl;
      this.hudEl = opts.hudEl;
      this.controls = opts.controls;

      this.onFrameChange = opts.onFrameChange || (() => {});
      this.onPlayStateChange = opts.onPlayStateChange || (() => {});
      this.onRangeChange = opts.onRangeChange || (() => {});
      this.onSettingsChange = opts.onSettingsChange || (() => {});
      this.onFpsDetected = opts.onFpsDetected || (() => {});
      this.onMetadataReady = opts.onMetadataReady || (() => {});
      this.onDurationChange = opts.onDurationChange || (() => {});
      this.onVideoResize = opts.onVideoResize || (() => {});
      this.onSnapshotRequest = opts.onSnapshotRequest || (() => {});
      this.onBeforeStep = opts.onBeforeStep || (() => {});
      this.onAnnotRectChange = opts.onAnnotRectChange || null;
      this.onMuteToggle = opts.onMuteToggle || null;
      this._videoDisplayRect = { left: 0, top: 0, width: 0, height: 0, stageWidth: 0, stageHeight: 0 };

      this.loaded = false;
      this.fps = 30;
      this.fpsManual = false;
      this.totalFrames = 1;
      this.duration = 0;
      this.currentFrame = 0;
      this.startTcFrames = 0;
      this.dropFrame = false;

      this._abortPendingLoad = null;
      this._probingDuration = false;
      this._pendingFrame = null;
      this._normalSpeed = 1;
      this._shuttleRate = 0;
      this._reverseTimer = null;
      this._reverseLastTs = 0;
      this._reverseAccum = 0;
      this._hudTimer = null;
      this._rvfcHandle = null;
      this._lastRvfcAt = 0;
      this._rafFallback = null;
      this._hasRvfc =
        typeof HTMLVideoElement !== 'undefined' &&
        'requestVideoFrameCallback' in HTMLVideoElement.prototype;

      // Auto-FPS detection (cumulative frame/time baseline across >= 24 frames)
      this._fpsFirstMediaTime = null;
      this._fpsFirstPresentedFrames = null;
      this._fpsLastMediaTime = null;
      this._fpsDtSum = 0;
      this._fpsDtCount = 0;
      this._fpsDetected = false;

      // One-shot range replay stop frame (used when replaying a note)
      this._stopAtFrame = null;
      this._playingNoteContext = false;

      this.inFrame = null;
      this.outFrame = null;
      this.loopRange = false;

      this._bindVideoEvents();
      this._bindControlEvents();
      this._bindResizeObserver();
      this._syncVolumeUi();
    }

    get maxFrame() {
      return Math.max(0, this.totalFrames - 1);
    }

    isPlaying() {
      return Boolean(this.loaded && ((!this.videoEl.paused && !this.videoEl.ended) || this._shuttleRate < 0));
    }

    setTimecodeDisplay({ startTcFrames, dropFrame } = {}) {
      if (startTcFrames !== undefined) {
        const n = Number(startTcFrames);
        this.startTcFrames = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
      }
      if (dropFrame !== undefined) {
        this.dropFrame = Boolean(dropFrame);
      }
      this._refreshAllTimecodeUi();
    }

    getTimecodeDisplay() {
      return {
        startTcFrames: this.startTcFrames,
        dropFrame: this.dropFrame,
      };
    }

    _formatDisplayTimecode(frame) {
      if (this.startTcFrames > 0 || this.dropFrame) {
        const utils = Cutmark.utils;
        if (utils && typeof utils.formatSessionTimecode === 'function') {
          return utils.formatSessionTimecode(frame, this.fps, {
            startTcFrames: this.startTcFrames,
            dropFrame: this.dropFrame,
          });
        }
        return formatFallbackSmpte(frame, this.fps, {
          startTcFrames: this.startTcFrames,
          dropFrame: this.dropFrame,
        });
      }
      return formatTimecode(frame, this.fps);
    }

    parseTimecodeInput(raw) {
      if (typeof raw !== 'string') return null;
      const str = raw.trim();
      if (!str) return null;

      if (str[0] === '+' || str[0] === '-') {
        const relSecMatch = str.match(/^([+-]\d+(?:\.\d+)?)\s*s$/i);
        if (relSecMatch) {
          return clamp(
            this.currentFrame + Math.round(parseFloat(relSecMatch[1]) * _exactRate(this.fps)),
            0,
            this.maxFrame,
          );
        }
        const relFrameMatch = str.match(/^([+-]\d+)\s*f?$/i);
        if (relFrameMatch) {
          return clamp(this.currentFrame + parseInt(relFrameMatch[1], 10), 0, this.maxFrame);
        }
        return null;
      }

      const resolveRelative = (absFrames) => {
        if (this.startTcFrames <= 0) {
          return clamp(Math.round(absFrames), 0, this.maxFrame);
        }
        let rel = absFrames - this.startTcFrames;
        if (rel < 0) {
          const utils = Cutmark.utils;
          const dfInfo = getDropFrameInfo(this.fps);
          const framesPer24Hr =
            utils && typeof utils.getFramesPer24Hr === 'function'
              ? utils.getFramesPer24Hr(this.fps, this.dropFrame)
              : this.dropFrame && dfInfo.supported
                ? Math.round(this.fps) >= 50
                  ? 5178816
                  : 2589408
                : Math.max(1, Math.round(this.fps || 30)) * 86400;
          if (rel + framesPer24Hr >= 0 && rel + framesPer24Hr <= this.maxFrame) {
            rel += framesPer24Hr;
          }
        }
        return clamp(Math.round(rel), 0, this.maxFrame);
      };

      if (/^\d{8}$/.test(str)) {
        const sep = this.dropFrame ? ';' : ':';
        const smpteStr = `${str.slice(0, 2)}:${str.slice(2, 4)}:${str.slice(4, 6)}${sep}${str.slice(6, 8)}`;
        const dfArg = Boolean(this.dropFrame);
        const utils = Cutmark.utils;
        const absFrames =
          utils && typeof utils.parseStartTcToFrames === 'function'
            ? utils.parseStartTcToFrames(smpteStr, this.fps, dfArg)
            : parseFallbackStartTcToFrames(smpteStr, this.fps, dfArg);
        return resolveRelative(absFrames);
      }

      const m4 = str.match(SMPTE_4PART_RE);
      if (m4) {
        const sep = m4[4];
        const dfInfo = getDropFrameInfo(this.fps);
        const dfArg = sep === ';' && dfInfo.supported ? true : Boolean(this.dropFrame);
        const normalizedStr =
          sep === '.'
            ? `${m4[1]}:${m4[2]}:${m4[3]}${this.dropFrame ? ';' : ':'}${m4[5]}`
            : str;
        const utils = Cutmark.utils;
        const absFrames =
          utils && typeof utils.parseStartTcToFrames === 'function'
            ? utils.parseStartTcToFrames(normalizedStr, this.fps, dfArg)
            : parseFallbackStartTcToFrames(normalizedStr, this.fps, dfArg);
        return resolveRelative(absFrames);
      }

      if (this.startTcFrames > 0 && SMPTE_3PART_RE.test(str)) {
        const sep = this.dropFrame ? ';' : ':';
        const smpteStr = `${str}${sep}00`;
        const dfArg = Boolean(this.dropFrame);
        const utils = Cutmark.utils;
        const absFrames =
          utils && typeof utils.parseStartTcToFrames === 'function'
            ? utils.parseStartTcToFrames(smpteStr, this.fps, dfArg)
            : parseFallbackStartTcToFrames(smpteStr, this.fps, dfArg);
        return resolveRelative(absFrames);
      }

      const mShort = str.match(SHORT_DF_TC_RE);
      if (mShort && this.dropFrame) {
        const utils = Cutmark.utils;
        const dfInfo =
          utils && typeof utils.getDropFrameInfo === 'function'
            ? utils.getDropFrameInfo(this.fps)
            : getDropFrameInfo(this.fps);
        if (dfInfo && dfInfo.supported) {
          const totalMins = parseInt(mShort[1], 10);
          const hh = String(Math.floor(totalMins / 60) % 24).padStart(2, '0');
          const mm = String(totalMins % 60).padStart(2, '0');
          const ss = mShort[2].padStart(2, '0');
          const ff = mShort[4].padStart(2, '0');
          const smpteStr = `${hh}:${mm}:${ss};${ff}`;
          const frames =
            utils && typeof utils.parseStartTcToFrames === 'function'
              ? utils.parseStartTcToFrames(smpteStr, this.fps, true)
              : parseFallbackStartTcToFrames(smpteStr, this.fps, true);
          return clamp(Math.round(frames), 0, this.maxFrame);
        }
      }

      return parseTimecode(str, this.fps, this.maxFrame);
    }

    _refreshAllTimecodeUi() {
      this._updateTimecodeUi(this.currentFrame);
      if (this.loaded && this.controls && this.controls.tcTotal) {
        this.controls.tcTotal.textContent = `/ ${this._formatDisplayTimecode(this.maxFrame)}`;
      }
      if (this.controls && this.controls.rangeReadout) {
        this._syncRangeUi();
      }
    }

    frameToMidpointTime(frame) {
      const f = clamp(Math.round(frame), 0, this.maxFrame);
      const mid = (f + 0.5) / _exactRate(this.fps);
      const dur =
        Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0
          ? this.videoEl.duration
          : this.duration;
      if (dur > 0) {
        return clamp(mid, 0, Math.max(0, dur - 0.0005));
      }
      return Math.max(0, mid);
    }

    mediaTimeToFrame(mediaTime) {
      if (!Number.isFinite(mediaTime) || mediaTime < 0) return 0;
      return clamp(Math.floor(mediaTime * _exactRate(this.fps) + 0.05), 0, this.maxFrame);
    }

    currentTimeToFrame(t) {
      if (!Number.isFinite(t) || t < 0) return 0;
      return clamp(Math.floor(t * _exactRate(this.fps) + 0.05), 0, this.maxFrame);
    }

    loadBlobUrl(url, opts) {
      const options = opts || {};
      if (this._abortPendingLoad) {
        this._abortPendingLoad();
        this._abortPendingLoad = null;
      }
      this.stopShuttle();
      this.pause();
      this.loaded = false;
      this.fps = Number(options.fps) || 30;
      this.fpsManual = Boolean(options.fpsManual);
      this._resetFpsSampling();
      this._fpsDetected = this.fpsManual;
      this._stopAtFrame = null;
      this._playingNoteContext = false;

      this.inFrame = null;
      this.outFrame = null;
      this.loopRange = false;
      this._probingDuration = false;
      this._pendingFrame = null;
      this.currentFrame = 0;

      const speed = Number(options.speed) || 1;
      this.setSpeed(speed, { persist: false });

      const vol = options.volume !== undefined ? clamp(Number(options.volume), 0, 1) : 1;
      this.videoEl.volume = vol;
      this.controls.volSlider.value = String(vol);

      this.videoEl.muted = Boolean(options.muted);
      this._syncMuteUi();
      this._syncRangeUi();

      const startFrame = Math.max(0, Math.round(options.frame || 0));

      return new Promise((resolve, reject) => {
        let settled = false;
        let probeTimer = null;
        let probeCleanup = null;

        const cleanup = () => {
          this.videoEl.removeEventListener('loadedmetadata', onLoaded);
          this.videoEl.removeEventListener('error', onError);
          if (probeCleanup) {
            probeCleanup();
            probeCleanup = null;
          }
          this._probingDuration = false;
          if (this._abortPendingLoad === abort) this._abortPendingLoad = null;
        };

        const abort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          const err = new Error('Video load superseded');
          err.aborted = true;
          reject(err);
        };

        const finishLoad = () => {
          if (settled) return;
          settled = true;
          cleanup();
          this.loaded = true;
          let resolvedDuration = 0;
          if (Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0) {
            resolvedDuration = this.videoEl.duration;
          } else if (
            Number.isFinite(this.videoEl.currentTime) &&
            this.videoEl.currentTime > 0 &&
            this.videoEl.currentTime < 1e6
          ) {
            resolvedDuration = this.videoEl.currentTime;
          }
          this.duration = resolvedDuration;
          this.totalFrames = Math.max(1, Math.round(this.duration * _exactRate(this.fps)));
          if (this.controls && this.controls.tcTotal) {
            this.controls.tcTotal.textContent = `/ ${this._formatDisplayTimecode(this.maxFrame)}`;
          }
          this.updateAnnotRect();
          this.seekToFrame(clamp(startFrame, 0, this.maxFrame), { pause: true });
          this._scheduleFrameMonitor();
          const meta = {
            width: this.videoEl.videoWidth || 0,
            height: this.videoEl.videoHeight || 0,
            duration: this.duration,
            fps: this.fps,
            totalFrames: this.totalFrames,
          };
          this.onMetadataReady(meta);
          resolve(meta);
        };

        const onLoaded = () => {
          if (settled) return;
          this.videoEl.removeEventListener('loadedmetadata', onLoaded);
          if (!Number.isFinite(this.videoEl.duration)) {
            this._probingDuration = true;
            const onProbeDone = () => {
              if (settled) return;
              if (probeCleanup) {
                probeCleanup();
                probeCleanup = null;
              }
              this._probingDuration = false;
              finishLoad();
            };
            probeCleanup = () => {
              if (probeTimer !== null) {
                clearTimeout(probeTimer);
                probeTimer = null;
              }
              this.videoEl.removeEventListener('seeked', onProbeDone);
              this._probingDuration = false;
            };
            this.videoEl.addEventListener('seeked', onProbeDone);
            probeTimer = setTimeout(onProbeDone, 1500);
            try {
              this.videoEl.currentTime = 1e7;
            } catch {
              onProbeDone();
            }
            return;
          }
          finishLoad();
        };

        const onError = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('This browser could not decode the selected video file. Try MP4 (H.264) or WebM.'));
        };

        this._abortPendingLoad = abort;
        this.videoEl.addEventListener('loadedmetadata', onLoaded);
        this.videoEl.addEventListener('error', onError);
        this.videoEl.src = url;
        this.videoEl.load();
      });
    }

    setFps(newFps, { manual = true, detected = false } = {}) {
      const f = Number(newFps);
      if (!Number.isFinite(f) || f <= 0) return null;
      const prevFps = this.fps;
      const curTime = this.loaded ? this.videoEl.currentTime : 0;
      this.fps = f;
      if (manual) {
        this.fpsManual = true;
        this._fpsDetected = true;
        this._resetFpsSampling();
      } else if (detected) {
        this._fpsDetected = true;
        this._resetFpsSampling();
      }
      if (this.loaded) {
        const prevExact = _exactRate(prevFps);
        const nextExact = _exactRate(this.fps);
        this.totalFrames = Math.max(1, Math.round(this.duration * nextExact));
        if (this.inFrame !== null) {
          this.inFrame = clamp(Math.round((this.inFrame / prevExact) * nextExact), 0, this.maxFrame);
        }
        if (this.outFrame !== null) {
          this.outFrame = clamp(Math.round((this.outFrame / prevExact) * nextExact), 0, this.maxFrame);
        }
        if (!this._hasValidRange()) {
          this.loopRange = false;
        }
        if (this.controls && this.controls.tcTotal) {
          this.controls.tcTotal.textContent = `/ ${this._formatDisplayTimecode(this.maxFrame)}`;
        }
        this._syncRangeUi();
        this.onRangeChange(this.getRange());
        const nextFrame = this.currentTimeToFrame(curTime);
        this.currentFrame = nextFrame;
        this._updateTimecodeUi(nextFrame);
      }
      return { prevFps, newFps: this.fps, maxFrame: this.maxFrame };
    }

    _resetFpsSampling() {
      this._fpsFirstMediaTime = null;
      this._fpsFirstPresentedFrames = null;
      this._fpsLastMediaTime = null;
      this._fpsDtSum = 0;
      this._fpsDtCount = 0;
    }

    _maybeSampleFps(metadata) {
      if (this._fpsDetected || this.fpsManual) return;
      if (
        !metadata ||
        this.videoEl.paused ||
        this.videoEl.seeking ||
        Math.abs(this.videoEl.playbackRate - 1) > 0.01
      ) {
        this._resetFpsSampling();
        return;
      }

      const mt = metadata.mediaTime;
      if (!Number.isFinite(mt) || mt < 0) return;

      if (this._fpsLastMediaTime !== null) {
        const stepDt = mt - this._fpsLastMediaTime;
        if (stepDt < 0 || stepDt > 0.5) {
          this._resetFpsSampling();
        } else if (stepDt === 0) {
          return;
        }
      }

      const pf = metadata.presentedFrames;
      const hasPresentedFrames = typeof pf === 'number' && Number.isFinite(pf);

      if (this._fpsFirstMediaTime === null) {
        this._fpsFirstMediaTime = mt;
        this._fpsFirstPresentedFrames = hasPresentedFrames ? pf : null;
        this._fpsLastMediaTime = mt;
        this._fpsDtSum = 0;
        this._fpsDtCount = 0;
        return;
      }

      let avgFps = null;
      if (hasPresentedFrames && this._fpsFirstPresentedFrames !== null) {
        const deltaFrames = pf - this._fpsFirstPresentedFrames;
        const deltaTime = mt - this._fpsFirstMediaTime;
        if (deltaFrames < 0 || deltaTime <= 0) {
          this._resetFpsSampling();
          return;
        }
        if (deltaFrames >= 24 && deltaTime > 0.1) {
          avgFps = deltaFrames / deltaTime;
        }
      } else {
        const dt = mt - this._fpsLastMediaTime;
        if (dt > 0.004 && dt < 0.2) {
          this._fpsDtSum += dt;
          this._fpsDtCount += 1;
        }
        if (this._fpsDtCount >= 24 && this._fpsDtSum > 0.1) {
          avgFps = this._fpsDtCount / this._fpsDtSum;
        }
      }

      this._fpsLastMediaTime = mt;

      if (avgFps !== null) {
        const snapped = snapFps(avgFps);
        this._fpsDetected = true;
        this._resetFpsSampling();
        if (snapped && Math.abs(snapped - this.fps) > 0.01) {
          const info = this.setFps(snapped, { manual: false });
          if (info) this.onFpsDetected(info);
        }
      }
    }

    _bindVideoEvents() {
      const v = this.videoEl;

      v.addEventListener('play', () => {
        this._resetFpsSampling();
        this._syncPlayUi();
        this.onPlayStateChange(true);
        this._scheduleFrameMonitor();
      });

      v.addEventListener('pause', () => {
        this._resetFpsSampling();
        if (!v.ended) {
          this._stopAtFrame = null;
          this._playingNoteContext = false;
        }
        if (this._shuttleRate >= 0) {
          this._shuttleRate = 0;
          this.videoEl.playbackRate = this._normalSpeed;
          if (this._pendingFrame === null && this.loaded) {
            const ctFrame = this.currentTimeToFrame(v.currentTime);
            if (performance.now() - this._lastRvfcAt > 100 || Math.abs(ctFrame - this.currentFrame) > 1) {
              this._setCurrentFrame(ctFrame);
            }
          }
        }
        this._syncPlayUi();
        this.onPlayStateChange(this.isPlaying());
      });

      v.addEventListener('ended', () => {
        const wasNoteCtx = this._playingNoteContext;
        this._stopAtFrame = null;
        this._playingNoteContext = false;
        if (!wasNoteCtx && this.loopRange && this._hasValidRange()) {
          this.seekToFrame(this.inFrame, { pause: false });
          v.play().catch(() => {});
          return;
        }
        this.stopShuttle();
        this._syncPlayUi();
        this.onPlayStateChange(false);
      });

      v.addEventListener('seeking', () => {
        if (this._probingDuration) return;
        this._resetFpsSampling();
      });

      v.addEventListener('seeked', () => {
        if (this._probingDuration) return;
        this._resetFpsSampling();
        if (this._pendingFrame !== null) {
          const f = this.currentTimeToFrame(v.currentTime);
          const resolved = Math.abs(f - this._pendingFrame) <= 1 ? this._pendingFrame : f;
          this._pendingFrame = null;
          this._setCurrentFrame(resolved);
        } else if (this.loaded) {
          this._setCurrentFrame(this.currentTimeToFrame(v.currentTime));
        }
      });

      v.addEventListener('durationchange', () => {
        if (
          this.loaded &&
          Number.isFinite(v.duration) &&
          v.duration > 0 &&
          Math.abs(v.duration - this.duration) > 0.01
        ) {
          this.duration = v.duration;
          this.totalFrames = Math.max(1, Math.round(this.duration * _exactRate(this.fps)));
          if (this.controls && this.controls.tcTotal) {
            this.controls.tcTotal.textContent = `/ ${this._formatDisplayTimecode(this.maxFrame)}`;
          }
          this.onDurationChange({ duration: this.duration, totalFrames: this.totalFrames });
        }
      });

      v.addEventListener('resize', () => {
        this.updateAnnotRect();
        if (v.videoWidth && v.videoHeight) {
          this.onVideoResize({ width: v.videoWidth, height: v.videoHeight });
        }
      });

      v.addEventListener('timeupdate', () => {
        if (this._probingDuration || !this.loaded || this._pendingFrame !== null || this._shuttleRate < 0) return;
        if (!this._hasRvfc || performance.now() - this._lastRvfcAt > 120) {
          this._setCurrentFrame(this.currentTimeToFrame(v.currentTime));
        }
        this._checkPlaybackBounds();
      });

      v.addEventListener('click', () => {
        if (this.loaded && !this.annotHostEl.classList.contains('is-drawing')) {
          this.togglePlay();
        }
      });
    }

    _scheduleFrameMonitor() {
      if (this._hasRvfc) {
        if (this._rvfcHandle !== null) {
          try {
            this.videoEl.cancelVideoFrameCallback(this._rvfcHandle);
          } catch {
            // ignore
          }
          this._rvfcHandle = null;
        }
        const tick = (_now, metadata) => {
          this._rvfcHandle = null;
          this._lastRvfcAt = performance.now();
          if (this.loaded) {
            this._maybeSampleFps(metadata);
            const decoded = this.mediaTimeToFrame(metadata.mediaTime);
            if (this._pendingFrame === null) {
              if (
                !(
                  this.videoEl.paused &&
                  this._shuttleRate === 0 &&
                  Math.abs(decoded - this.currentFrame) <= 1
                )
              ) {
                this._setCurrentFrame(decoded);
              }
            } else if (decoded === this._pendingFrame || !this.videoEl.seeking) {
              const target = this._pendingFrame;
              this._pendingFrame = null;
              if (this.videoEl.paused && this._shuttleRate === 0 && Math.abs(decoded - target) <= 1) {
                this._setCurrentFrame(target);
              } else {
                this._setCurrentFrame(decoded);
              }
            }
            this._checkPlaybackBounds();
          }
          this._rvfcHandle = this.videoEl.requestVideoFrameCallback(tick);
        };
        this._rvfcHandle = this.videoEl.requestVideoFrameCallback(tick);
      } else if (!this._rafFallback) {
        const loop = () => {
          this._rafFallback = requestAnimationFrame(loop);
          if (!this.loaded || this.videoEl.paused || this._pendingFrame !== null) return;
          this._setCurrentFrame(this.currentTimeToFrame(this.videoEl.currentTime));
          this._checkPlaybackBounds();
        };
        this._rafFallback = requestAnimationFrame(loop);
      }
    }

    _checkPlaybackBounds() {
      if (this.videoEl.paused) return;
      if (this._stopAtFrame !== null && this.currentFrame >= this._stopAtFrame) {
        const target = this._stopAtFrame;
        this._stopAtFrame = null;
        this._playingNoteContext = false;
        this.seekToFrame(target, { pause: true });
        return;
      }
      if (!this._playingNoteContext && this.loopRange && this._hasValidRange()) {
        if (
          this.currentFrame >= this.outFrame ||
          this.videoEl.currentTime >= (this.outFrame + 0.5) / _exactRate(this.fps)
        ) {
          this.seekToFrame(this.inFrame, { pause: false });
        }
      }
    }

    _setCurrentFrame(frame) {
      const f = clamp(Math.round(frame), 0, this.maxFrame);
      const changed = f !== this.currentFrame;
      this.currentFrame = f;
      this._updateTimecodeUi(f);
      if (changed) {
        this.onFrameChange(f);
      }
    }

    _updateTimecodeUi(frame) {
      if (this.controls && this.controls.tcTime) {
        this.controls.tcTime.textContent = this._formatDisplayTimecode(frame);
      }
      if (this.controls && this.controls.tcFrame) {
        this.controls.tcFrame.textContent = `#${frame}`;
      }
    }

    play() {
      if (!this.loaded) return;
      this._stopReverseShuttle();
      this._shuttleRate = 0;
      this._stopAtFrame = null;
      this._playingNoteContext = false;
      this.videoEl.playbackRate = this._normalSpeed;
      if (this.loopRange && this._hasValidRange()) {
        if (this.currentFrame < this.inFrame || this.currentFrame >= this.outFrame) {
          this.seekToFrame(this.inFrame, { pause: false });
        }
      }
      this.videoEl.play().catch(() => {});
    }

    /**
     * Play a note's context: if it has an endFrame, plays frame..endFrame and stops at endFrame;
     * otherwise rewinds ~1 second pre-roll and plays forward past the note.
     */
    playNoteContext(note) {
      if (!this.loaded || !note) return;
      this._stopReverseShuttle();
      this._shuttleRate = 0;
      this._playingNoteContext = true;
      this.videoEl.playbackRate = this._normalSpeed;
      const isRange = note.endFrame !== null && note.endFrame !== undefined && note.endFrame > note.frame;
      if (isRange) {
        this._stopAtFrame = clamp(note.endFrame, 0, this.maxFrame);
        this.seekToFrame(note.frame, { pause: false });
        this.showHud(`Playing range ${this._formatDisplayTimecode(note.frame)}–${this._formatDisplayTimecode(note.endFrame)}`);
      } else {
        const preRoll = Math.max(0, note.frame - Math.round(_exactRate(this.fps) * 1.0));
        this._stopAtFrame = null;
        this.seekToFrame(preRoll, { pause: false });
        this.showHud(`1s pre-roll to ${this._formatDisplayTimecode(note.frame)}`);
      }
      this.videoEl.play().catch(() => {});
    }

    pause() {
      this._stopReverseShuttle();
      this._shuttleRate = 0;
      this._stopAtFrame = null;
      this._playingNoteContext = false;
      this.videoEl.playbackRate = this._normalSpeed;
      if (!this.videoEl.paused) {
        this.videoEl.pause();
      }
      this._syncPlayUi();
      this.onPlayStateChange(false);
    }

    togglePlay() {
      if (this.isPlaying()) this.pause();
      else this.play();
    }

    _applyPlaybackRate(rate) {
      const target = clamp(Number(rate) || 1, 0.25, 8);
      try {
        this.videoEl.playbackRate = target;
        return Number.isFinite(this.videoEl.playbackRate) && this.videoEl.playbackRate > 0
          ? this.videoEl.playbackRate
          : target;
      } catch {
        const fallbacks = [4, 2, 1];
        for (const fb of fallbacks) {
          if (fb < target) {
            try {
              this.videoEl.playbackRate = fb;
              return Number.isFinite(this.videoEl.playbackRate) && this.videoEl.playbackRate > 0
                ? this.videoEl.playbackRate
                : fb;
            } catch {
              // try next fallback rate
            }
          }
        }
        return Number.isFinite(this.videoEl.playbackRate) && this.videoEl.playbackRate > 0
          ? this.videoEl.playbackRate
          : 1;
      }
    }

    stopShuttle() {
      const wasReverse = this._shuttleRate < 0;
      this._stopReverseShuttle();
      if (this._shuttleRate !== 0) {
        this._shuttleRate = 0;
        this.videoEl.playbackRate = this._normalSpeed;
      }
      if (wasReverse) {
        this._syncPlayUi();
        this.onPlayStateChange(this.isPlaying());
      }
    }

    slowJog(dir) {
      if (!this.loaded) return;
      const d = Number(dir);
      if (!Number.isFinite(d) || d === 0) return;
      this._stopAtFrame = null;
      this._playingNoteContext = false;
      if (d > 0) {
        this._stopReverseShuttle();
        const appliedRate = this._applyPlaybackRate(0.5);
        this._shuttleRate = appliedRate;
        this.videoEl.play().catch(() => {});
        this.showHud(`${appliedRate}×`);
        return;
      }
      if (!this.videoEl.paused) this.videoEl.pause();
      this._shuttleRate = -0.5;
      this.showHud('-0.5×');
      this._startReverseShuttle(0.5);
    }

    shuttleForward() {
      if (!this.loaded) return;
      this._stopAtFrame = null;
      if (this._shuttleRate < -1) {
        let revIdx = REVERSE_SHUTTLE.indexOf(this._shuttleRate);
        if (revIdx === -1) {
          revIdx = 0;
          for (let i = REVERSE_SHUTTLE.length - 1; i >= 0; i--) {
            if (REVERSE_SHUTTLE[i] > this._shuttleRate) {
              revIdx = i;
              break;
            }
          }
        } else {
          revIdx = Math.max(0, revIdx - 1);
        }
        const rate = REVERSE_SHUTTLE[revIdx];
        this._shuttleRate = rate;
        this.showHud(`${rate}×`);
        this._startReverseShuttle();
        return;
      }
      this._stopReverseShuttle();
      let idx = FORWARD_SHUTTLE.indexOf(this._shuttleRate);
      if (idx === -1) {
        // If already playing normally at >= 1x (not slow-jogging), immediately bump to 2x instead of no-op
        idx =
          this._shuttleRate === 0 && !this.videoEl.paused && this.videoEl.playbackRate >= 1
            ? 1
            : 0;
      } else {
        idx = Math.min(idx + 1, FORWARD_SHUTTLE.length - 1);
      }
      const appliedRate = this._applyPlaybackRate(FORWARD_SHUTTLE[idx]);
      this._shuttleRate = appliedRate;
      this.videoEl.play().catch(() => {});
      this.showHud(`${appliedRate}×`);
    }

    shuttleBackward() {
      if (!this.loaded) return;
      this._stopAtFrame = null;
      if (this._shuttleRate > 1) {
        let fwdIdx = FORWARD_SHUTTLE.indexOf(this._shuttleRate);
        if (fwdIdx === -1) {
          fwdIdx = 0;
          for (let i = FORWARD_SHUTTLE.length - 1; i >= 0; i--) {
            if (FORWARD_SHUTTLE[i] < this._shuttleRate) {
              fwdIdx = i;
              break;
            }
          }
        } else {
          fwdIdx = Math.max(0, fwdIdx - 1);
        }
        const appliedRate = this._applyPlaybackRate(FORWARD_SHUTTLE[fwdIdx]);
        this._shuttleRate = appliedRate;
        if (this.videoEl.paused) {
          this.videoEl.play().catch(() => {});
        }
        this.showHud(`${appliedRate}×`);
        return;
      }
      if (!this.videoEl.paused) this.videoEl.pause();
      let idx = REVERSE_SHUTTLE.indexOf(this._shuttleRate);
      idx = idx === -1 ? 0 : Math.min(idx + 1, REVERSE_SHUTTLE.length - 1);
      const rate = REVERSE_SHUTTLE[idx];
      this._shuttleRate = rate;
      this.showHud(`${rate}×`);
      this._startReverseShuttle();
    }

    _startReverseShuttle(rate) {
      if (Number.isFinite(rate) && rate > 0) {
        this._shuttleRate = -Math.abs(rate);
      }
      if (this._reverseTimer !== null) return;
      this._reverseLastTs = performance.now();
      this._reverseAccum = 0;
      this._syncPlayUi();
      this.onPlayStateChange(true);

      const step = () => {
        if (this._shuttleRate >= 0) {
          this._stopReverseShuttle();
          return;
        }
        const ts = performance.now();
        const dt = Math.min(0.15, (ts - this._reverseLastTs) / 1000);
        this._reverseLastTs = ts;
        const exactFps = _exactRate(this.fps);
        const speedAbs = Math.abs(this._shuttleRate);
        this._reverseAccum += dt * speedAbs * exactFps;

        const minStepFrames = Math.max(1, Math.round((exactFps * Math.min(1, speedAbs)) / 20));
        if (this._reverseAccum >= minStepFrames) {
          const framesBack = Math.floor(this._reverseAccum);
          this._reverseAccum -= framesBack;
          const next = Math.max(0, (this._pendingFrame ?? this.currentFrame) - framesBack);
          this.seekToFrame(next, { pause: false, keepShuttle: true });
          if (next <= 0) {
            this.pause();
            this.showHud('Start of clip');
          }
        }
      };
      this._reverseTimer = setInterval(step, 50);
    }

    _stopReverseShuttle() {
      if (this._reverseTimer !== null) {
        clearInterval(this._reverseTimer);
        this._reverseTimer = null;
      }
    }

    seekToFrame(frame, { pause = false, keepShuttle = false } = {}) {
      if (!this.loaded) return false;
      this._resetFpsSampling();
      if (!keepShuttle) this._stopReverseShuttle();
      if (pause) {
        this._shuttleRate = 0;
        this._stopAtFrame = null;
        this.videoEl.playbackRate = this._normalSpeed;
        if (!this.videoEl.paused) this.videoEl.pause();
      }

      const target = clamp(Math.round(frame), 0, this.maxFrame);
      this._pendingFrame = target;
      const changed = target !== this.currentFrame;
      this.currentFrame = target;
      this._updateTimecodeUi(target);
      if (changed) {
        this.onFrameChange(target);
      }

      const targetTime = this.frameToMidpointTime(target);
      if (Math.abs(this.videoEl.currentTime - targetTime) > 1e-5) {
        this.videoEl.currentTime = targetTime;
        return true;
      }
      this._pendingFrame = null;
      return false;
    }

    stepFrames(delta) {
      if (!this.loaded) return;
      this.onBeforeStep();
      this.stopShuttle();
      if (!this.videoEl.paused) this.videoEl.pause();
      const base = this._pendingFrame !== null ? this._pendingFrame : this.currentFrame;
      this.seekToFrame(base + delta, { pause: true });
    }

    jumpSeconds(deltaSec) {
      if (!this.loaded) return;
      this.onBeforeStep();
      const base = this._pendingFrame !== null ? this._pendingFrame : this.currentFrame;
      const framesDelta = Math.round(deltaSec * _exactRate(this.fps));
      this.seekToFrame(base + framesDelta, { pause: false });
      this.showHud(`${deltaSec > 0 ? '+' : ''}${deltaSec}s`);
    }

    setSpeed(rate, { persist = true } = {}) {
      const r = clamp(Number(rate) || 1, 0.25, 2.5);
      this._normalSpeed = r;
      if (this._shuttleRate === 0) {
        this.videoEl.playbackRate = r;
      }
      if (this.controls && this.controls.speedSelect) {
        this.controls.speedSelect.value = String(r);
      }
      if (persist) this.onSettingsChange({ speed: r });
    }

    stepSpeed(delta) {
      const dir = delta > 0 ? 1 : delta < 0 ? -1 : 0;
      if (!dir) return this._normalSpeed;
      const cur = this._normalSpeed;
      let exactIdx = -1;
      for (let i = 0; i < SPEED_STEPS.length; i++) {
        if (Math.abs(SPEED_STEPS[i] - cur) < 1e-6) {
          exactIdx = i;
          break;
        }
      }
      let nextIdx;
      if (exactIdx !== -1) {
        nextIdx = clamp(exactIdx + dir, 0, SPEED_STEPS.length - 1);
      } else if (dir > 0) {
        nextIdx = SPEED_STEPS.findIndex((s) => s > cur);
        if (nextIdx === -1) nextIdx = SPEED_STEPS.length - 1;
      } else {
        nextIdx = 0;
        for (let i = SPEED_STEPS.length - 1; i >= 0; i--) {
          if (SPEED_STEPS[i] < cur) {
            nextIdx = i;
            break;
          }
        }
      }
      const next = SPEED_STEPS[nextIdx];
      this.setSpeed(next);
      this.showHud(`${next}×`);
      return next;
    }

    setVolume(vol, { persist = true } = {}) {
      const v = clamp(Number(vol), 0, 1);
      this.videoEl.volume = v;
      if (v > 0 && this.videoEl.muted) this.videoEl.muted = false;
      this.controls.volSlider.value = String(v);
      this._syncMuteUi();
      if (persist) this.onSettingsChange({ volume: v, muted: this.videoEl.muted });
    }

    toggleMute() {
      if (typeof this.onMuteToggle === 'function' && this.onMuteToggle() === true) {
        return;
      }
      this.videoEl.muted = !this.videoEl.muted;
      this._syncMuteUi();
      this.showHud(this.videoEl.muted ? 'Muted' : `Volume ${Math.round(this.videoEl.volume * 100)}%`);
      this.onSettingsChange({ muted: this.videoEl.muted });
    }

    toggleFullscreen() {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if (this.containerEl.requestFullscreen) {
        this.containerEl.requestFullscreen().catch(() => {});
      }
    }

    setRange(inFrame, outFrame, { silent = false } = {}) {
      if (!this.loaded) return;
      const a = inFrame === null || inFrame === undefined ? null : clamp(Math.round(inFrame), 0, this.maxFrame);
      const b = outFrame === null || outFrame === undefined ? null : clamp(Math.round(outFrame), 0, this.maxFrame);
      if (a !== null && b !== null && b < a) {
        this.inFrame = b;
        this.outFrame = a;
      } else {
        this.inFrame = a;
        this.outFrame = b;
      }
      if (!this._hasValidRange()) this.loopRange = false;
      this._syncRangeUi();
      if (!silent && this._hasValidRange()) {
        this.showHud(`Range ${this._formatDisplayTimecode(this.inFrame)}–${this._formatDisplayTimecode(this.outFrame)}`);
      }
      this.onRangeChange(this.getRange());
    }

    setIn(frame = this.currentFrame) {
      if (!this.loaded) return;
      const f = clamp(Math.round(frame), 0, this.maxFrame);
      this.inFrame = f;
      if (this.outFrame !== null && this.outFrame < f) this.outFrame = null;
      this._syncRangeUi();
      this.showHud(`In ${this._formatDisplayTimecode(f)}`);
      this.onRangeChange(this.getRange());
    }

    setOut(frame = this.currentFrame) {
      if (!this.loaded) return;
      const f = clamp(Math.round(frame), 0, this.maxFrame);
      if (this.inFrame !== null && f < this.inFrame) {
        this.outFrame = this.inFrame;
        this.inFrame = f;
      } else {
        this.outFrame = f;
      }
      this._syncRangeUi();
      this.showHud(`Out ${this._formatDisplayTimecode(this.outFrame)}`);
      this.onRangeChange(this.getRange());
    }

    clearRange({ silent = false } = {}) {
      if (this.inFrame === null && this.outFrame === null) return;
      this.inFrame = null;
      this.outFrame = null;
      this.loopRange = false;
      this._syncRangeUi();
      if (!silent) this.showHud('Range cleared');
      this.onRangeChange(this.getRange());
    }

    toggleLoop() {
      if (!this._hasValidRange()) {
        this.showHud('Set In (I) and Out (O) first');
        return;
      }
      this.loopRange = !this.loopRange;
      this._syncRangeUi();
      this.showHud(this.loopRange ? 'Loop on' : 'Loop off');
    }

    _hasValidRange() {
      return this.inFrame !== null && this.outFrame !== null && this.outFrame > this.inFrame;
    }

    getRange() {
      return { inFrame: this.inFrame, outFrame: this.outFrame, loop: this.loopRange };
    }

    getCurrentFrame() {
      return this.currentFrame;
    }

    showHud(text) {
      if (!this.hudEl) return;
      this.hudEl.textContent = text;
      this.hudEl.classList.remove('hidden');
      if (this._hudTimer) clearTimeout(this._hudTimer);
      this._hudTimer = setTimeout(() => {
        this.hudEl.classList.add('hidden');
      }, 1100);
    }

    _syncPlayUi() {
      const btn = this.controls && this.controls.btnPlay;
      if (!btn) return;
      const playing = this.isPlaying();
      const iconPlay = btn.querySelector('.icon-play');
      const iconPause = btn.querySelector('.icon-pause');
      if (iconPlay) iconPlay.classList.toggle('hidden', playing);
      if (iconPause) iconPause.classList.toggle('hidden', !playing);
    }

    _syncVolumeUi(overrideMuted) {
      const slider = this.controls && this.controls.volSlider;
      if (!slider || !slider.style || typeof slider.style.setProperty !== 'function') return;
      const rawVol =
        this.videoEl && Number.isFinite(this.videoEl.volume)
          ? this.videoEl.volume
          : Number(slider.value);
      const vol = Number.isFinite(rawVol) ? clamp(rawVol, 0, 1) : 1;
      const muted =
        typeof overrideMuted === 'boolean'
          ? overrideMuted
          : Boolean(this.videoEl && this.videoEl.muted) || vol === 0;
      slider.style.setProperty('--vol-pct', `${Math.round((muted ? 0 : vol) * 100)}%`);
    }

    syncMuteUi(overrideMuted) {
      this._syncMuteUi(overrideMuted);
    }

    _syncMuteUi(overrideMuted) {
      const muted =
        typeof overrideMuted === 'boolean'
          ? overrideMuted
          : this.videoEl.muted || this.videoEl.volume === 0;
      this._syncVolumeUi(muted);
      const btn = this.controls && this.controls.btnMute;
      if (!btn) return;
      const iconVol = btn.querySelector('.icon-vol');
      const iconMuted = btn.querySelector('.icon-muted');
      if (iconVol) iconVol.classList.toggle('hidden', muted);
      if (iconMuted) iconMuted.classList.toggle('hidden', !muted);
      btn.setAttribute('aria-pressed', String(muted));
      btn.title = muted ? 'Unmute (M)' : 'Mute (M)';
    }

    _syncRangeUi() {
      const { btnIn, btnOut, btnClearRange, btnLoop, rangeReadout } = this.controls;
      const hasAny = this.inFrame !== null || this.outFrame !== null;
      const hasBoth = this._hasValidRange();
      const transportBar =
        btnIn && typeof btnIn.closest === 'function' ? btnIn.closest('.transport-bar') : null;
      if (transportBar && transportBar.classList) {
        transportBar.classList.toggle('has-range', hasAny);
      }
      btnIn.classList.toggle('is-active', this.inFrame !== null);
      btnOut.classList.toggle('is-active', this.outFrame !== null);
      btnClearRange.classList.toggle('hidden', !hasAny);
      btnLoop.classList.toggle('hidden', !hasBoth);
      btnLoop.classList.toggle('is-active', this.loopRange && hasBoth);
      btnLoop.setAttribute('aria-pressed', String(this.loopRange && hasBoth));

      if (hasAny) {
        const a = this.inFrame !== null ? this._formatDisplayTimecode(this.inFrame) : '…';
        const b = this.outFrame !== null ? this._formatDisplayTimecode(this.outFrame) : '…';
        rangeReadout.textContent = `${a}–${b}`;
        rangeReadout.classList.remove('hidden');
      } else {
        rangeReadout.classList.add('hidden');
      }
    }

    openTimecodeJump() {
      if (!this.loaded) return;
      const c = this.controls;
      if (!c || !c.tcDisplay || !c.tcInput) return;
      this.pause();
      c.tcDisplay.classList.add('hidden');
      c.tcInput.classList.remove('hidden');
      c.tcInput.value = this._formatDisplayTimecode(this.currentFrame);
      c.tcInput.focus();
      c.tcInput.select();
    }

    _bindControlEvents() {
      const c = this.controls;
      const bindBtn = (btn, fn) => {
        if (!btn) return;
        btn.addEventListener('click', (e) => {
          blurIfMouseClick(e, btn);
          fn();
        });
      };

      bindBtn(c.btnPlay, () => this.togglePlay());
      bindBtn(c.btnStepM10, () => this.stepFrames(-10));
      bindBtn(c.btnStepM1, () => this.stepFrames(-1));
      bindBtn(c.btnStepP1, () => this.stepFrames(1));
      bindBtn(c.btnStepP10, () => this.stepFrames(10));

      bindBtn(c.btnIn, () => this.setIn());
      bindBtn(c.btnOut, () => this.setOut());
      bindBtn(c.btnClearRange, () => this.clearRange());
      bindBtn(c.btnLoop, () => this.toggleLoop());
      bindBtn(c.btnMute, () => this.toggleMute());
      bindBtn(c.btnSnapshot, () => this.onSnapshotRequest());
      bindBtn(c.btnFullscreen, () => this.toggleFullscreen());

      c.speedSelect.addEventListener('change', () => {
        this.setSpeed(parseFloat(c.speedSelect.value));
        c.speedSelect.blur();
      });

      c.volSlider.addEventListener('input', () => this.setVolume(parseFloat(c.volSlider.value)));
      c.volSlider.addEventListener('pointerup', () => c.volSlider.blur());
      c.volSlider.addEventListener('change', () => c.volSlider.blur());

      const closeTcInput = (apply) => {
        if (c.tcInput.classList.contains('hidden')) return;
        if (apply) {
          const parsed = this.parseTimecodeInput(c.tcInput.value);
          if (parsed !== null) this.seekToFrame(parsed, { pause: true });
        }
        c.tcInput.blur();
        c.tcInput.classList.add('hidden');
        c.tcDisplay.classList.remove('hidden');
      };

      c.tcDisplay.addEventListener('click', () => this.openTimecodeJump());
      c.tcInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          closeTcInput(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeTcInput(false);
        }
      });
      c.tcInput.addEventListener('blur', () => closeTcInput(false));
    }

    _bindResizeObserver() {
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => this.updateAnnotRect());
        ro.observe(this.stageEl);
        if (this.videoEl && this.videoEl !== this.stageEl) {
          ro.observe(this.videoEl);
        }
      }
      window.addEventListener('resize', () => this.updateAnnotRect());
      document.addEventListener('fullscreenchange', () => {
        this.updateAnnotRect();
        requestAnimationFrame(() => this.updateAnnotRect());
        setTimeout(() => this.updateAnnotRect(), 100);
      });
    }

    getVideoDisplayRect() {
      return { ...this._videoDisplayRect };
    }

    updateAnnotRect() {
      const stage = this.stageEl;
      const video = this.videoEl;
      const host = this.annotHostEl;
      if (!stage || !video || !host) return;

      const sRect = stage.getBoundingClientRect();
      const vRect = video.getBoundingClientRect();
      if (!sRect || !vRect || !sRect.width || !sRect.height || !vRect.width || !vRect.height) return;

      const vw = video.videoWidth || 16;
      const vh = video.videoHeight || 9;
      const boxRatio = vRect.width / vRect.height;
      const videoRatio = vw / vh;

      let fitW;
      let fitH;
      if (videoRatio > boxRatio) {
        fitW = vRect.width;
        fitH = fitW / videoRatio;
      } else {
        fitH = vRect.height;
        fitW = fitH * videoRatio;
      }

      const offsetLeft = vRect.left - sRect.left + (vRect.width - fitW) / 2;
      const offsetTop = vRect.top - sRect.top + (vRect.height - fitH) / 2;

      const left = Math.round(offsetLeft);
      const top = Math.round(offsetTop);
      const width = Math.round(fitW);
      const height = Math.round(fitH);

      host.style.left = `${left}px`;
      host.style.top = `${top}px`;
      host.style.width = `${width}px`;
      host.style.height = `${height}px`;

      this._videoDisplayRect = {
        left,
        top,
        width,
        height,
        stageWidth: Math.round(sRect.width),
        stageHeight: Math.round(sRect.height),
      };

      if (typeof this.onAnnotRectChange === 'function') {
        this.onAnnotRectChange(this.getVideoDisplayRect());
      }
    }
  }

  Cutmark.Player = Player;
  Cutmark.SPEED_STEPS = SPEED_STEPS;
  Cutmark.snapFps = snapFps;
  Cutmark.renderFrameToCanvas = renderFrameToCanvas;
  Cutmark.captureFrameDataUrl = captureFrameDataUrl;
  Cutmark.captureFrameBlobUrl = captureFrameBlobUrl;
  Cutmark.captureFrameJpegBytes = captureFrameJpegBytes;
  Cutmark.copyFrameToClipboard = copyFrameToClipboard;
})(window);
