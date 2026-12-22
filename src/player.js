/* Cutmark — frame-exact HTML5 video player, auto-FPS detector, and frame capture helpers */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const { clamp, formatTimecode, parseTimecode } = Cutmark.utils;

  const FORWARD_SHUTTLE = [1, 1.5, 2, 4];
  const REVERSE_SHUTTLE = [-1, -2, -4, -8];
  const STANDARD_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

  function snapFps(measured) {
    if (!Number.isFinite(measured) || measured < 10 || measured > 125) return null;
    for (const rate of STANDARD_RATES) {
      if (Math.abs(measured - rate) / rate < 0.03) return rate;
    }
    return Math.round(measured);
  }

  /**
   * Capture current frame of a <video> element onto an offscreen canvas,
   * optionally compositing vector strokes on top.
   */
  function renderFrameToCanvas(videoEl, strokes, opts) {
    const options = opts || {};
    const vw = videoEl.videoWidth || 0;
    const vh = videoEl.videoHeight || 0;
    if (!vw || !vh) return null;

    let w = vw;
    let h = vh;
    if (options.maxWidth && vw > options.maxWidth) {
      const scale = options.maxWidth / vw;
      w = Math.max(1, Math.round(vw * scale));
      h = Math.max(1, Math.round(vh * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(videoEl, 0, 0, w, h);

    if (Array.isArray(strokes) && strokes.length > 0 && Cutmark.Annotator) {
      Cutmark.Annotator.render(ctx, strokes, w, h);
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
    }
  }

  function captureFrameJpegBytes(videoEl, strokes, opts) {
    const options = opts || {};
    const canvas = renderFrameToCanvas(videoEl, strokes, options);
    if (!canvas) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        canvas.toBlob(
          (blob) => {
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
        resolve(null);
      }
    });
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

      this.loaded = false;
      this.fps = 30;
      this.fpsManual = false;
      this.totalFrames = 1;
      this.duration = 0;
      this.currentFrame = 0;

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
      this._hasRvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

      // Auto-FPS detection samples
      this._fpsSamples = [];
      this._lastSampleMediaTime = null;
      this._fpsDetected = false;

      this.inFrame = null;
      this.outFrame = null;
      this.loopRange = false;

      this._bindVideoEvents();
      this._bindControlEvents();
      this._bindResizeObserver();
    }

    get maxFrame() {
      return Math.max(0, this.totalFrames - 1);
    }

    get isPlaying() {
      return (!this.videoEl.paused && !this.videoEl.ended) || this._shuttleRate < 0;
    }

    frameToMidpointTime(frame) {
      const f = clamp(Math.round(frame), 0, this.maxFrame);
      const mid = (f + 0.5) / this.fps;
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
      return clamp(Math.round(mediaTime * this.fps), 0, this.maxFrame);
    }

    currentTimeToFrame(t) {
      if (!Number.isFinite(t) || t < 0) return 0;
      return clamp(Math.floor(t * this.fps + 1e-4), 0, this.maxFrame);
    }

    loadBlobUrl(url, opts) {
      const options = opts || {};
      this.stopShuttle();
      this.pause();
      this.loaded = false;
      this.fps = Number(options.fps) || 30;
      this.fpsManual = Boolean(options.fpsManual);
      this._fpsSamples = [];
      this._lastSampleMediaTime = null;
      this._fpsDetected = this.fpsManual;

      this.inFrame = null;
      this.outFrame = null;
      this.loopRange = false;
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
        const onLoaded = () => {
          cleanup();
          this.loaded = true;
          this.duration = Number.isFinite(this.videoEl.duration) ? this.videoEl.duration : 0;
          this.totalFrames = Math.max(1, Math.round(this.duration * this.fps));
          this.controls.tcTotal.textContent = `/ ${formatTimecode(this.maxFrame, this.fps)}`;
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

        const onError = () => {
          cleanup();
          reject(new Error('This browser could not decode the selected video file. Try MP4 (H.264) or WebM.'));
        };

        const cleanup = () => {
          this.videoEl.removeEventListener('loadedmetadata', onLoaded);
          this.videoEl.removeEventListener('error', onError);
        };

        this.videoEl.addEventListener('loadedmetadata', onLoaded);
        this.videoEl.addEventListener('error', onError);
        this.videoEl.src = url;
        this.videoEl.load();
      });
    }

    setFps(newFps, { manual = true } = {}) {
      const f = Number(newFps);
      if (!Number.isFinite(f) || f <= 0) return;
      const curTime = this.loaded ? this.videoEl.currentTime : 0;
      const prevFps = this.fps;
      this.fps = f;
      if (manual) {
        this.fpsManual = true;
        this._fpsDetected = true;
      }
      if (this.loaded) {
        this.totalFrames = Math.max(1, Math.round(this.duration * this.fps));
        if (this.inFrame !== null) {
          this.inFrame = clamp(Math.round((this.inFrame / prevFps) * this.fps), 0, this.maxFrame);
        }
        if (this.outFrame !== null) {
          this.outFrame = clamp(Math.round((this.outFrame / prevFps) * this.fps), 0, this.maxFrame);
        }
        this.controls.tcTotal.textContent = `/ ${formatTimecode(this.maxFrame, this.fps)}`;
        this._syncRangeUi();
        this._setCurrentFrame(this.currentTimeToFrame(curTime));
      }
    }

    _maybeSampleFps(metadata) {
      if (this._fpsDetected || this.fpsManual) return;
      if (this.videoEl.paused || Math.abs(this.videoEl.playbackRate - 1) > 0.01) {
        this._lastSampleMediaTime = null;
        return;
      }
      const mt = metadata.mediaTime;
      if (this._lastSampleMediaTime !== null) {
        const dt = mt - this._lastSampleMediaTime;
        if (dt > 0.005 && dt < 0.12) {
          this._fpsSamples.push(dt);
          if (this._fpsSamples.length >= 12) {
            const sorted = [...this._fpsSamples].sort((a, b) => a - b);
            const median = sorted[Math.floor(sorted.length / 2)];
            const snapped = snapFps(1 / median);
            this._fpsDetected = true;
            if (snapped && Math.abs(snapped - this.fps) > 0.2) {
              this.setFps(snapped, { manual: false });
              this.onFpsDetected(snapped);
            }
          }
        }
      }
      this._lastSampleMediaTime = mt;
    }

    _bindVideoEvents() {
      const v = this.videoEl;

      v.addEventListener('play', () => {
        this._lastSampleMediaTime = null;
        this._syncPlayUi();
        this.onPlayStateChange(true);
        this._scheduleFrameMonitor();
      });

      v.addEventListener('pause', () => {
        this._lastSampleMediaTime = null;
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
        this.onPlayStateChange(this.isPlaying);
      });

      v.addEventListener('ended', () => {
        if (this.loopRange && this._hasValidRange()) {
          this.seekToFrame(this.inFrame, { pause: false });
          v.play().catch(() => {});
          return;
        }
        this.stopShuttle();
        this._syncPlayUi();
        this.onPlayStateChange(false);
      });

      v.addEventListener('seeked', () => {
        if (this._pendingFrame !== null) {
          const f = this.currentTimeToFrame(v.currentTime);
          const resolved = Math.abs(f - this._pendingFrame) <= 1 ? this._pendingFrame : f;
          this._pendingFrame = null;
          this._setCurrentFrame(resolved);
        } else if (this.loaded) {
          this._setCurrentFrame(this.currentTimeToFrame(v.currentTime));
        }
      });

      v.addEventListener('timeupdate', () => {
        if (!this.loaded || this._pendingFrame !== null || this._shuttleRate < 0) return;
        if (!this._hasRvfc || performance.now() - this._lastRvfcAt > 120) {
          this._setCurrentFrame(this.currentTimeToFrame(v.currentTime));
        }
        this._checkLoopBoundary();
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
              this._setCurrentFrame(decoded);
            } else if (decoded === this._pendingFrame || !this.videoEl.seeking) {
              this._pendingFrame = null;
              this._setCurrentFrame(decoded);
            }
            this._checkLoopBoundary();
          }
          this._rvfcHandle = this.videoEl.requestVideoFrameCallback(tick);
        };
        this._rvfcHandle = this.videoEl.requestVideoFrameCallback(tick);
      } else if (!this._rafFallback) {
        const loop = () => {
          this._rafFallback = requestAnimationFrame(loop);
          if (!this.loaded || this.videoEl.paused || this._pendingFrame !== null) return;
          this._setCurrentFrame(this.currentTimeToFrame(this.videoEl.currentTime));
          this._checkLoopBoundary();
        };
        this._rafFallback = requestAnimationFrame(loop);
      }
    }

    _checkLoopBoundary() {
      if (!this.loopRange || !this._hasValidRange() || this.videoEl.paused) return;
      if (this.currentFrame >= this.outFrame || this.videoEl.currentTime >= (this.outFrame + 0.5) / this.fps) {
        this.seekToFrame(this.inFrame, { pause: false });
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
      this.controls.tcTime.textContent = formatTimecode(frame, this.fps);
      this.controls.tcFrame.textContent = `#${frame}`;
    }

    play() {
      if (!this.loaded) return;
      this._stopReverseShuttle();
      this._shuttleRate = 0;
      this.videoEl.playbackRate = this._normalSpeed;
      if (this.loopRange && this._hasValidRange()) {
        if (this.currentFrame < this.inFrame || this.currentFrame >= this.outFrame) {
          this.seekToFrame(this.inFrame, { pause: false });
        }
      }
      this.videoEl.play().catch(() => {});
    }

    pause() {
      this._stopReverseShuttle();
      this._shuttleRate = 0;
      this.videoEl.playbackRate = this._normalSpeed;
      if (!this.videoEl.paused) {
        this.videoEl.pause();
      }
      this._syncPlayUi();
      this.onPlayStateChange(false);
    }

    togglePlay() {
      if (this.isPlaying) this.pause();
      else this.play();
    }

    stopShuttle() {
      this._stopReverseShuttle();
      if (this._shuttleRate !== 0) {
        this._shuttleRate = 0;
        this.videoEl.playbackRate = this._normalSpeed;
      }
    }

    shuttleForward() {
      if (!this.loaded) return;
      this._stopReverseShuttle();
      let idx = FORWARD_SHUTTLE.indexOf(this._shuttleRate);
      idx = idx === -1 ? 0 : Math.min(idx + 1, FORWARD_SHUTTLE.length - 1);
      const rate = FORWARD_SHUTTLE[idx];
      this._shuttleRate = rate;
      this.videoEl.playbackRate = rate;
      this.videoEl.play().catch(() => {});
      this.showHud(`Forward ${rate}×`);
    }

    shuttleBackward() {
      if (!this.loaded) return;
      if (!this.videoEl.paused) this.videoEl.pause();
      let idx = REVERSE_SHUTTLE.indexOf(this._shuttleRate);
      idx = idx === -1 ? 0 : Math.min(idx + 1, REVERSE_SHUTTLE.length - 1);
      const rate = REVERSE_SHUTTLE[idx];
      this._shuttleRate = rate;
      this.showHud(`Reverse ${Math.abs(rate)}×`);
      this._startReverseShuttle();
    }

    _startReverseShuttle() {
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
        this._reverseAccum += dt * Math.abs(this._shuttleRate) * this.fps;

        if (this._reverseAccum >= Math.max(1, Math.round(this.fps / 20))) {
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
      if (!this.loaded) return;
      if (!keepShuttle) this._stopReverseShuttle();
      if (pause) {
        this._shuttleRate = 0;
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
      } else {
        this._pendingFrame = null;
      }
    }

    stepFrames(delta) {
      if (!this.loaded) return;
      this.stopShuttle();
      if (!this.videoEl.paused) this.videoEl.pause();
      const base = this._pendingFrame !== null ? this._pendingFrame : this.currentFrame;
      this.seekToFrame(base + delta, { pause: true });
    }

    setSpeed(rate, { persist = true } = {}) {
      const r = clamp(Number(rate) || 1, 0.25, 2);
      this._normalSpeed = r;
      if (this._shuttleRate === 0) {
        this.videoEl.playbackRate = r;
      }
      this.controls.speedSelect.value = String(r);
      if (persist) this.onSettingsChange({ speed: r });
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

    setIn(frame = this.currentFrame) {
      if (!this.loaded) return;
      const f = clamp(Math.round(frame), 0, this.maxFrame);
      this.inFrame = f;
      if (this.outFrame !== null && this.outFrame < f) this.outFrame = null;
      this._syncRangeUi();
      this.showHud(`In ${formatTimecode(f, this.fps)}`);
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
      this.showHud(`Out ${formatTimecode(this.outFrame, this.fps)}`);
      this.onRangeChange(this.getRange());
    }

    clearRange() {
      if (this.inFrame === null && this.outFrame === null) return;
      this.inFrame = null;
      this.outFrame = null;
      this.loopRange = false;
      this._syncRangeUi();
      this.showHud('Range cleared');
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
      const playing = this.isPlaying;
      this.controls.btnPlay.querySelector('.icon-play').classList.toggle('hidden', playing);
      this.controls.btnPlay.querySelector('.icon-pause').classList.toggle('hidden', !playing);
    }

    _syncMuteUi() {
      const muted = this.videoEl.muted || this.videoEl.volume === 0;
      this.controls.btnMute.querySelector('.icon-vol').classList.toggle('hidden', muted);
      this.controls.btnMute.querySelector('.icon-muted').classList.toggle('hidden', !muted);
    }

    _syncRangeUi() {
      const { btnIn, btnOut, btnClearRange, btnLoop, rangeReadout } = this.controls;
      const hasAny = this.inFrame !== null || this.outFrame !== null;
      const hasBoth = this._hasValidRange();
      btnIn.classList.toggle('is-active', this.inFrame !== null);
      btnOut.classList.toggle('is-active', this.outFrame !== null);
      btnClearRange.classList.toggle('hidden', !hasAny);
      btnLoop.classList.toggle('is-active', this.loopRange && hasBoth);
      btnLoop.setAttribute('aria-pressed', String(this.loopRange && hasBoth));

      if (hasAny) {
        const a = this.inFrame !== null ? formatTimecode(this.inFrame, this.fps) : '…';
        const b = this.outFrame !== null ? formatTimecode(this.outFrame, this.fps) : '…';
        const span = hasBoth ? ` (${this.outFrame - this.inFrame + 1}f)` : '';
        rangeReadout.textContent = `${a}–${b}${span}`;
        rangeReadout.classList.remove('hidden');
      } else {
        rangeReadout.classList.add('hidden');
      }
    }

    _bindControlEvents() {
      const c = this.controls;
      c.btnPlay.addEventListener('click', () => this.togglePlay());
      c.btnStepM10.addEventListener('click', () => this.stepFrames(-10));
      c.btnStepM1.addEventListener('click', () => this.stepFrames(-1));
      c.btnStepP1.addEventListener('click', () => this.stepFrames(1));
      c.btnStepP10.addEventListener('click', () => this.stepFrames(10));

      c.btnIn.addEventListener('click', () => this.setIn());
      c.btnOut.addEventListener('click', () => this.setOut());
      c.btnClearRange.addEventListener('click', () => this.clearRange());
      c.btnLoop.addEventListener('click', () => this.toggleLoop());

      c.speedSelect.addEventListener('change', () => {
        this.setSpeed(parseFloat(c.speedSelect.value));
        c.speedSelect.blur();
      });

      c.btnMute.addEventListener('click', () => this.toggleMute());
      c.volSlider.addEventListener('input', () => this.setVolume(parseFloat(c.volSlider.value)));
      c.volSlider.addEventListener('change', () => c.volSlider.blur());
      c.btnFullscreen.addEventListener('click', () => this.toggleFullscreen());

      const openTcInput = () => {
        if (!this.loaded) return;
        this.pause();
        c.tcDisplay.classList.add('hidden');
        c.tcInput.classList.remove('hidden');
        c.tcInput.value = formatTimecode(this.currentFrame, this.fps);
        c.tcInput.focus();
        c.tcInput.select();
      };

      const closeTcInput = (apply) => {
        if (c.tcInput.classList.contains('hidden')) return;
        if (apply) {
          const parsed = parseTimecode(c.tcInput.value, this.fps, this.maxFrame);
          if (parsed !== null) this.seekToFrame(parsed, { pause: true });
        }
        c.tcInput.blur();
        c.tcInput.classList.add('hidden');
        c.tcDisplay.classList.remove('hidden');
      };

      c.tcDisplay.addEventListener('click', openTcInput);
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
      }
      window.addEventListener('resize', () => this.updateAnnotRect());
      document.addEventListener('fullscreenchange', () => {
        this.updateAnnotRect();
        requestAnimationFrame(() => this.updateAnnotRect());
        setTimeout(() => this.updateAnnotRect(), 100);
      });
    }

    updateAnnotRect() {
      const rect = this.stageEl.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const vw = this.videoEl.videoWidth || 16;
      const vh = this.videoEl.videoHeight || 9;
      const stageRatio = rect.width / rect.height;
      const videoRatio = vw / vh;

      let w, h, left, top;
      if (videoRatio > stageRatio) {
        w = rect.width;
        h = w / videoRatio;
        left = 0;
        top = (rect.height - h) / 2;
      } else {
        h = rect.height;
        w = h * videoRatio;
        top = 0;
        left = (rect.width - w) / 2;
      }

      const host = this.annotHostEl;
      host.style.left = `${Math.round(left)}px`;
      host.style.top = `${Math.round(top)}px`;
      host.style.width = `${Math.round(w)}px`;
      host.style.height = `${Math.round(h)}px`;
    }
  }

  Cutmark.Player = Player;
  Cutmark.captureFrameDataUrl = captureFrameDataUrl;
  Cutmark.captureFrameJpegBytes = captureFrameJpegBytes;
})(window);
