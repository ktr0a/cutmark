/* Cutmark — main application coordinator */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const {
    formatTimecode,
    formatDuration,
    formatFileSize,
    formatFps,
    formatShortDate,
    escapeHtml,
    isEditableElement,
    videoFingerprint,
    listSavedSessions,
    loadSession,
    saveSession,
    deleteSavedSession,
    loadGlobalPrefs,
    saveGlobalPrefs,
  } = Cutmark.utils;

  const AUTO_WAVEFORM_MAX_BYTES = 180 * 1024 * 1024; // 180 MB auto-decode cap
  const $ = (id) => document.getElementById(id);

  function init() {
    const state = {
      file: null,
      blobUrl: null,
      fingerprint: null,
      meta: null, // { videoName, videoSize, width, height, duration, fps, totalFrames }
      roundTitle: '',
      annotator: null,
      selectedNoteForDisplay: null,
      persistTimer: null,
      zoom: 1,
    };

    // Header & shell elements
    const fileInputVideo = $('file-input-video');
    const fileInputSession = $('file-input-session');
    const btnOpenVideo = $('btn-open-video');
    const btnEmptyOpen = $('btn-empty-open');
    const btnEmptyImport = $('btn-empty-import');
    const btnImportSession = $('btn-import-session');
    const btnExport = $('btn-export');
    const exportCountBadge = $('export-count');
    const btnShortcuts = $('btn-shortcuts');
    const shortcutsModal = $('shortcuts-modal');
    const btnShortcutsClose = $('btn-shortcuts-close');

    const headerFileTitle = $('header-file-title');
    const headerSpecs = $('header-specs');
    const fpsSelect = $('fps-select');
    const saveIndicator = $('save-indicator');

    const videoEmpty = $('video-empty');
    const recentSessionsWrap = $('recent-sessions');
    const recentSessionsList = $('recent-sessions-list');
    const dropOverlay = $('drop-overlay');
    const stageToast = $('stage-toast');

    const annotHostEl = $('annot-host');
    const annotToolsEl = $('annot-tools');
    const annotToolsWrap = $('annot-tools-wrap');
    const btnAnnotDone = $('btn-annot-done');
    const activeNotePill = $('active-note-pill');

    let toastTimer = null;
    function showToast(msg, isError) {
      stageToast.textContent = msg;
      stageToast.classList.toggle('is-error', Boolean(isError));
      stageToast.classList.remove('hidden');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => stageToast.classList.add('hidden'), isError ? 4200 : 2400);
    }

    function setSaveStatus(label, stateName) {
      saveIndicator.dataset.state = stateName || 'idle';
      saveIndicator.querySelector('.status-text').textContent = label;
    }

    // Initialize Annotator
    state.annotator = new Cutmark.Annotator(annotHostEl);
    state.annotator.setEnabled(false);
    state.annotator.buildToolbar(annotToolsEl);

    function showStrokesOnOverlay(strokes) {
      if (notesCtrl.isDrawingActive()) return;
      state.annotator.setStrokes(Array.isArray(strokes) ? strokes : []);
    }

    function updateActiveNotePill(note) {
      if (!note || notesCtrl.isDrawingActive()) {
        activeNotePill.classList.add('hidden');
        return;
      }
      const prio = Cutmark.PRIORITY_MAP[note.priority] || Cutmark.PRIORITY_MAP.should;
      activeNotePill.querySelector('.anp-dot').style.background = prio.color;
      activeNotePill.querySelector('.anp-tc').textContent = formatTimecode(note.frame, player.fps);
      activeNotePill.querySelector('.anp-text').textContent = note.text || '(drawing)';
      activeNotePill.classList.remove('hidden');
    }

    function updateHeaderExportBadge() {
      const count = notesCtrl.getNotes().length;
      exportCountBadge.textContent = String(count);
      btnExport.disabled = !state.meta;
      btnImportSession.disabled = !state.meta;
    }

    function updateHeaderMeta() {
      if (!state.meta) {
        headerFileTitle.textContent = 'No video loaded';
        headerSpecs.classList.add('hidden');
        fpsSelect.disabled = true;
        return;
      }
      headerFileTitle.textContent = state.meta.videoName;
      headerFileTitle.title = state.meta.videoName;
      const parts = [];
      if (state.meta.width && state.meta.height) parts.push(`${state.meta.width}×${state.meta.height}`);
      if (state.meta.duration) parts.push(formatDuration(state.meta.duration));
      if (state.meta.videoSize) parts.push(formatFileSize(state.meta.videoSize));
      $('spec-res').textContent = parts[0] || '';
      $('spec-dur').textContent = parts[1] || '';
      $('spec-size').textContent = parts[2] || '';
      headerSpecs.classList.remove('hidden');
      fpsSelect.disabled = false;
      syncFpsSelectValue(state.meta.fps);
    }

    function syncFpsSelectValue(fps) {
      const target = String(Number(Number(fps).toFixed(3)));
      let found = false;
      for (const opt of fpsSelect.options) {
        if (Math.abs(parseFloat(opt.value) - parseFloat(target)) < 0.005) {
          opt.selected = true;
          found = true;
          break;
        }
      }
      if (!found) {
        const custom = document.createElement('option');
        custom.value = target;
        custom.textContent = `${formatFps(fps)} fps`;
        custom.selected = true;
        fpsSelect.appendChild(custom);
      }
    }

    function persistSessionNow() {
      if (!state.fingerprint || !state.meta) return;
      const ok = saveSession(state.fingerprint, {
        videoName: state.meta.videoName,
        videoSize: state.meta.videoSize,
        width: state.meta.width,
        height: state.meta.height,
        duration: state.meta.duration,
        fps: player.fps,
        roundTitle: state.roundTitle,
        general: notesCtrl.getGeneralText(),
        notes: notesCtrl.getNotes(),
        prefs: {
          frame: player.getCurrentFrame(),
          speed: player._normalSpeed,
          volume: player.videoEl.volume,
          muted: player.videoEl.muted,
          zoom: timeline.zoom,
          fpsManual: player.fpsManual,
          filters: notesCtrl.filters,
        },
      });
      setSaveStatus(ok ? 'Saved locally' : 'Storage full', ok ? 'saved' : 'warn');
    }

    function schedulePersist(delayMs) {
      if (!state.fingerprint) return;
      if (state.persistTimer) clearTimeout(state.persistTimer);
      state.persistTimer = setTimeout(() => {
        state.persistTimer = null;
        persistSessionNow();
      }, delayMs ?? 300);
    }

    // Timeline
    const timeline = new Cutmark.Timeline({
      viewportEl: $('tl-viewport'),
      canvasEl: $('tl-canvas'),
      hoverEl: $('tl-hover'),
      hoverCanvasEl: $('tl-hover-canvas'),
      hoverTcEl: $('tl-hover-tc'),
      hoverFrameEl: $('tl-hover-frame'),
      hoverNoteEl: $('tl-hover-note'),
      overviewEl: $('tl-overview'),
      overviewWindowEl: $('tl-overview-window'),
      readoutEl: $('tl-readout'),
      waveformStatusEl: $('tl-waveform-status'),
      btnLoadWaveform: $('btn-load-waveform'),
      zoomReadoutEl: $('zoom-readout'),
      btnZoomOut: $('btn-zoom-out'),
      btnZoomIn: $('btn-zoom-in'),
      btnZoomFit: $('btn-zoom-fit'),
      onSeek: (frame) => {
        state.selectedNoteForDisplay = null;
        player.seekToFrame(frame, { pause: false });
      },
      onSelectNote: (note) => selectNoteAndJump(note),
      onZoomChange: () => schedulePersist(500),
      onRequestWaveform: () => {
        if (state.file) buildWaveform(state.file);
      },
    });

    // Player
    const player = new Cutmark.Player({
      videoEl: $('video-el'),
      stageEl: $('player-stage'),
      containerEl: $('player-container'),
      annotHostEl,
      hudEl: $('player-hud'),
      controls: {
        btnPlay: $('btn-play'),
        btnStepM10: $('btn-step-m10'),
        btnStepM1: $('btn-step-m1'),
        btnStepP1: $('btn-step-p1'),
        btnStepP10: $('btn-step-p10'),
        tcDisplay: $('tc-display'),
        tcTime: $('tc-time'),
        tcFrame: $('tc-frame'),
        tcInput: $('tc-input'),
        tcTotal: $('tc-total'),
        btnIn: $('btn-in'),
        btnOut: $('btn-out'),
        btnClearRange: $('btn-clear-range'),
        btnLoop: $('btn-loop'),
        rangeReadout: $('range-readout'),
        speedSelect: $('speed-select'),
        btnMute: $('btn-mute'),
        volSlider: $('vol-slider'),
        btnFullscreen: $('btn-fullscreen'),
      },
      onFrameChange: (frame) => {
        timeline.setCurrentFrame(frame, { followPlayhead: true });
        notesCtrl.onPlayheadUpdate(frame, player.getRange());
        schedulePersist(550);

        if (!notesCtrl.isDrawingActive()) {
          let active = null;
          if (!player.isPlaying && state.selectedNoteForDisplay && state.selectedNoteForDisplay.frame === frame) {
            active = state.selectedNoteForDisplay;
          } else {
            if (player.isPlaying) state.selectedNoteForDisplay = null;
            active = notesCtrl.getActiveNoteForFrame(frame, player.isPlaying);
          }

          const activeId = active ? active.id : null;
          notesCtrl.setActiveNote(activeId, { scroll: player.isPlaying && Boolean(activeId) });
          timeline.setActiveNote(activeId);
          showStrokesOnOverlay(active ? active.strokes : []);
          updateActiveNotePill(player.isPlaying ? active : null);
        }
      },
      onPlayStateChange: (playing) => {
        if (playing && notesCtrl.isDrawingActive()) {
          notesCtrl.stopDrawingMode();
        }
        if (!playing) updateActiveNotePill(null);
      },
      onRangeChange: (range) => {
        timeline.setRange(range);
        notesCtrl.onPlayheadUpdate(player.getCurrentFrame(), range);
      },
      onSettingsChange: (patch) => {
        saveGlobalPrefs(patch);
        schedulePersist(400);
      },
      onFpsDetected: (detected) => {
        if (!state.meta) return;
        state.meta.fps = detected;
        state.meta.totalFrames = player.totalFrames;
        syncFpsSelectValue(detected);
        timeline.updateTiming({ fps: detected, totalFrames: player.totalFrames });
        notesCtrl.updateFps(detected);
        player.showHud(`Detected ${formatFps(detected)} fps`);
        schedulePersist(400);
      },
    });

    // Notes controller
    const notesCtrl = new Cutmark.NotesController({
      elements: {
        generalInput: $('general-input'),
        generalBody: $('general-body'),
        btnGeneralToggle: $('btn-general-toggle'),
        notesCount: $('notes-count'),
        statusPills: $('filter-status-pills'),
        priorityPills: $('filter-priority-pills'),
        filterCategory: $('filter-category'),
        filterSearch: $('filter-search'),
        undoBanner: $('undo-banner'),
        undoText: $('undo-text'),
        btnUndoDelete: $('btn-undo-delete'),
        btnUndoDismiss: $('btn-undo-dismiss'),
        list: $('notes-list'),
        composer: $('composer'),
        composerStamp: $('composer-stamp'),
        composerStampText: $('composer-stamp-text'),
        btnDrawToggle: $('btn-draw-toggle'),
        btnTransportDraw: $('btn-transport-draw'),
        composerStrokeCount: $('composer-stroke-count'),
        composerText: $('composer-text'),
        composerPriority: $('composer-priority'),
        composerCategory: $('composer-category'),
        btnComposerClear: $('btn-composer-clear'),
        btnComposerSave: $('btn-composer-save'),
      },
      onPauseVideo: () => player.pause(),
      onGetPlayhead: () => ({ frame: player.getCurrentFrame(), range: player.getRange() }),
      onCaptureThumbnail: (strokes) =>
        Cutmark.captureFrameDataUrl(player.videoEl, strokes, { maxWidth: 260, quality: 0.78 }),
      onSelectNote: (note) => selectNoteAndJump(note),
      onDataChanged: ({ persist, createdNote }) => {
        timeline.setNotes(notesCtrl.getNotes(), notesCtrl.getFilteredNotes());
        updateHeaderExportBadge();
        if (persist) schedulePersist(200);
        if (createdNote && !createdNote._thumbUrl && state.blobUrl && state.meta) {
          hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, [createdNote]);
        }
      },
      onFiltersChanged: (_filters, filtered) => {
        timeline.setNotes(notesCtrl.getNotes(), filtered);
        schedulePersist(500);
      },
      onDrawModeRequest: (enabled, initialStrokes) => {
        annotHostEl.classList.toggle('is-drawing', enabled);
        annotToolsWrap.classList.toggle('hidden', !enabled);
        state.annotator.setEnabled(enabled);
        if (enabled) {
          player.updateAnnotRect();
          state.annotator.setStrokes(Array.isArray(initialStrokes) ? initialStrokes : []);
          updateActiveNotePill(null);
        } else {
          const active =
            state.selectedNoteForDisplay || notesCtrl.getActiveNoteForFrame(player.getCurrentFrame(), false);
          state.annotator.setStrokes(active ? active.strokes : []);
        }
      },
      onClearRange: () => {
        if (!player.getRange().loop) player.clearRange();
      },
    });

    state.annotator.onchange = (strokes) => {
      notesCtrl.onAnnotatorStrokesChanged(strokes);
    };

    btnAnnotDone.addEventListener('click', () => notesCtrl.stopDrawingMode());

    function selectNoteAndJump(note) {
      if (!note || !player.loaded) return;
      if (notesCtrl.isDrawingActive() && notesCtrl.editingNoteId !== note.id) {
        notesCtrl.stopDrawingMode();
      }
      state.selectedNoteForDisplay = note;
      notesCtrl.setActiveNote(note.id, { scroll: true });
      timeline.setActiveNote(note.id);
      player.seekToFrame(note.frame, { pause: true });
      showStrokesOnOverlay(note.strokes || []);
    }

    // Export dialog
    const exportDialog = new Cutmark.ExportDialog({
      elements: {
        backdrop: $('export-modal'),
        scopeRadios: document.querySelectorAll('input[name="export-scope"]'),
        shotRadios: document.querySelectorAll('input[name="export-shots"]'),
        allCount: $('export-all-count'),
        openCount: $('export-open-count'),
        breakdown: $('export-breakdown'),
        roundTitle: $('export-round-title'),
        chkMarkdown: $('chk-export-md'),
        chkText: $('chk-export-txt'),
        chkJson: $('chk-export-json'),
        progressWrap: $('export-progress'),
        progressFill: $('export-progress-fill'),
        progressLabel: $('export-progress-label'),
        error: $('export-error'),
        btnConfirm: $('btn-export-confirm'),
        btnCancel: $('btn-export-cancel'),
        btnClose: $('btn-export-close'),
      },
      onGetExportContext: () => ({
        meta: state.meta ? { ...state.meta, fps: player.fps } : null,
        blobUrl: state.blobUrl,
        notes: notesCtrl.getNotes(),
        general: notesCtrl.getGeneralText(),
        roundTitle: state.roundTitle,
        onRoundTitleChange: (title) => {
          state.roundTitle = title;
          schedulePersist(150);
        },
      }),
    });

    // Background waveform decoding
    let waveformJobId = 0;
    async function buildWaveform(file) {
      const myJob = ++waveformJobId;
      timeline.setWaveformState('loading', 'Building waveform…');
      try {
        const res = await Cutmark.extractWaveformFromFile(file, state.meta?.duration || 0);
        if (myJob !== waveformJobId) return;
        timeline.setWaveform(res.peaks, res.perSecond);
      } catch {
        if (myJob !== waveformJobId) return;
        timeline.setWaveformState('unavailable', 'No audio track');
      }
    }

    // Lazily populate missing thumbnails for restored notes without moving the live playhead
    let thumbHydrateJob = 0;
    async function hydrateNoteThumbnails(blobUrl, fps, duration, notes) {
      const missing = notes.filter((n) => !n._thumbUrl);
      if (!missing.length || !blobUrl) return;
      const myJob = ++thumbHydrateJob;
      const vid = document.createElement('video');
      vid.muted = true;
      vid.preload = 'auto';
      vid.playsInline = true;
      vid.src = blobUrl;

      try {
        await new Promise((resolve, reject) => {
          vid.addEventListener('loadeddata', resolve, { once: true });
          vid.addEventListener('error', reject, { once: true });
          vid.load();
        });

        for (const n of missing) {
          if (myJob !== thumbHydrateJob) break;
          const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration || 0;
          const t = Math.max(0, Math.min(Math.max(0, dur - 0.005), (n.frame + 0.5) / fps));
          await new Promise((resolve) => {
            const done = () => {
              vid.removeEventListener('seeked', done);
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(done, 1200);
            vid.addEventListener('seeked', done);
            vid.currentTime = t;
          });
          if (myJob !== thumbHydrateJob) break;
          const url = Cutmark.captureFrameDataUrl(vid, n.strokes, { maxWidth: 240, quality: 0.74 });
          if (url) {
            n._thumbUrl = url;
            // Patch DOM card if currently rendered, avoiding full re-render flicker
            const card = $('notes-list').querySelector(`.note-card[data-id="${CSS.escape(n.id)}"]`);
            if (card && !card.querySelector('.nc-thumb-wrap') && !card.querySelector('.nc-edit-form')) {
              const content = card.querySelector('.nc-content');
              if (content) {
                const wrap = document.createElement('div');
                wrap.className = 'nc-thumb-wrap';
                const strokesLen = Array.isArray(n.strokes) ? n.strokes.length : 0;
                wrap.innerHTML =
                  `<img class="nc-thumb" src="${url}" alt="Frame thumbnail">` +
                  (strokesLen ? `<span class="nc-thumb-draw">${strokesLen} mark${strokesLen === 1 ? '' : 's'}</span>` : '');
                content.insertBefore(wrap, content.firstChild);
              }
            }
          }
        }
      } catch {
        // ignore thumbnail hydration failures
      } finally {
        vid.removeAttribute('src');
        vid.load();
      }
    }

    // Open local video file
    async function openVideoFile(file) {
      if (!file) return;
      notesCtrl.stopDrawingMode();
      waveformJobId++;
      thumbHydrateJob++;

      if (state.blobUrl) {
        URL.revokeObjectURL(state.blobUrl);
        state.blobUrl = null;
      }

      const blobUrl = URL.createObjectURL(file);
      const fp = videoFingerprint(file);
      const saved = loadSession(fp);
      const globalPrefs = loadGlobalPrefs();

      const initialFps = saved?.fps || 30;
      const initialPrefs = {
        fps: initialFps,
        fpsManual: Boolean(saved?.prefs?.fpsManual),
        frame: saved?.prefs?.frame || 0,
        speed: saved?.prefs?.speed ?? globalPrefs.speed ?? 1,
        volume: saved?.prefs?.volume ?? globalPrefs.volume ?? 1,
        muted: saved?.prefs?.muted ?? globalPrefs.muted ?? false,
      };

      try {
        const meta = await player.loadBlobUrl(blobUrl, initialPrefs);
        state.file = file;
        state.blobUrl = blobUrl;
        state.fingerprint = fp;
        state.roundTitle = saved?.roundTitle || '';
        state.meta = {
          videoName: file.name,
          videoSize: file.size,
          width: meta.width,
          height: meta.height,
          duration: meta.duration,
          fps: meta.fps,
          totalFrames: meta.totalFrames,
        };

        videoEmpty.classList.add('hidden');
        updateHeaderMeta();

        timeline.setVideo({
          blobUrl,
          fps: meta.fps,
          duration: meta.duration,
          totalFrames: meta.totalFrames,
          savedZoom: saved?.prefs?.zoom || 1,
        });

        notesCtrl.setSession({
          hasVideo: true,
          fps: meta.fps,
          general: saved?.general || '',
          notes: saved?.notes || [],
          filters: saved?.prefs?.filters || null,
        });

        updateHeaderExportBadge();
        setSaveStatus(saved ? 'Session restored' : 'Ready', 'saved');

        if (saved && saved.notes && saved.notes.length) {
          showToast(`Restored ${saved.notes.length} saved ${saved.notes.length === 1 ? 'note' : 'notes'} for ${file.name}`);
          hydrateNoteThumbnails(blobUrl, meta.fps, meta.duration, notesCtrl.getNotes());
        } else {
          showToast(`Loaded ${file.name}`);
        }

        if (file.size <= AUTO_WAVEFORM_MAX_BYTES) {
          buildWaveform(file);
        } else {
          timeline.setWaveformState('deferred');
        }
      } catch (err) {
        URL.revokeObjectURL(blobUrl);
        showToast(err.message || 'Could not open video file', true);
      }
    }

    // Import a previously exported session.json
    async function importSessionFile(file) {
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const importedNotes = Array.isArray(data.notes) ? data.notes : null;
        if (!importedNotes) {
          throw new Error('This file does not look like a Cutmark session JSON.');
        }

        const normalized = importedNotes.map((n) => ({
          id: n.id || Cutmark.utils.uid(),
          frame: Math.max(0, Math.round(Number(n.frame) || 0)),
          endFrame:
            n.endFrame !== undefined && n.endFrame !== null
              ? Math.max(0, Math.round(Number(n.endFrame)))
              : n.end_frame !== undefined && n.end_frame !== null
                ? Math.max(0, Math.round(Number(n.end_frame)))
                : null,
          text: String(n.text || ''),
          priority: Cutmark.PRIORITY_MAP[n.priority]
            ? n.priority
            : Cutmark.PRIORITY_MAP[n.severity]
              ? n.severity
              : 'should',
          category: Cutmark.CATEGORIES.some((c) => c.id === n.category) ? n.category : 'other',
          status: Cutmark.STATUSES.some((s) => s.id === n.status) ? n.status : 'open',
          strokes: Array.isArray(n.strokes) ? n.strokes : [],
          replies: Array.isArray(n.replies) ? n.replies : [],
          createdAt: n.createdAt || n.created || new Date().toISOString(),
        }));

        if (data.video && Number(data.video.fps) > 0 && player.loaded) {
          player.setFps(Number(data.video.fps), { manual: true });
          state.meta.fps = player.fps;
          state.meta.totalFrames = player.totalFrames;
          syncFpsSelectValue(player.fps);
          timeline.updateTiming({ fps: player.fps, totalFrames: player.totalFrames });
        }

        if (typeof data.roundTitle === 'string') state.roundTitle = data.roundTitle;

        notesCtrl.setSession({
          hasVideo: player.loaded,
          fps: player.loaded ? player.fps : data.video?.fps || 30,
          general: typeof data.general === 'string' ? data.general : '',
          notes: normalized,
        });

        if (player.loaded) {
          persistSessionNow();
          hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, notesCtrl.getNotes());
          showToast(`Imported ${normalized.length} ${normalized.length === 1 ? 'note' : 'notes'} from ${file.name}`);
        } else {
          showToast(
            `Loaded ${normalized.length} notes from ${file.name}. Now open the matching video to scrub and export.`,
          );
        }
      } catch (err) {
        showToast(err.message || 'Could not read session JSON', true);
      }
    }

    // Recent sessions list on empty stage
    function renderRecentSessions() {
      const items = listSavedSessions();
      if (!items.length) {
        recentSessionsWrap.classList.add('hidden');
        return;
      }
      recentSessionsWrap.classList.remove('hidden');
      recentSessionsList.innerHTML = items
        .slice(0, 5)
        .map(
          (item) => `<div class="recent-row" data-fp="${escapeHtml(item.fingerprint)}">
            <div class="recent-main">
              <span class="recent-name" title="${escapeHtml(item.videoName)}">${escapeHtml(item.videoName)}</span>
              <span class="recent-meta">${item.noteCount} ${item.noteCount === 1 ? 'note' : 'notes'} · ${escapeHtml(formatShortDate(item.updatedAt))}</span>
            </div>
            <button class="btn btn-ghost btn-xs recent-del" type="button" data-del-fp="${escapeHtml(item.fingerprint)}" title="Remove saved session">Remove</button>
          </div>`,
        )
        .join('');
    }

    recentSessionsList.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-fp]');
      if (del) {
        e.stopPropagation();
        deleteSavedSession(del.dataset.delFp);
        renderRecentSessions();
        return;
      }
      const row = e.target.closest('.recent-row');
      if (row) {
        showToast('Drop or pick that video file to resume its saved notes.');
        fileInputVideo.click();
      }
    });

    // File pickers
    btnOpenVideo.addEventListener('click', () => fileInputVideo.click());
    btnEmptyOpen.addEventListener('click', () => fileInputVideo.click());
    btnEmptyImport.addEventListener('click', () => fileInputSession.click());
    btnImportSession.addEventListener('click', () => fileInputSession.click());

    fileInputVideo.addEventListener('change', () => {
      const f = fileInputVideo.files && fileInputVideo.files[0];
      fileInputVideo.value = '';
      if (f) openVideoFile(f);
    });

    fileInputSession.addEventListener('change', () => {
      const f = fileInputSession.files && fileInputSession.files[0];
      fileInputSession.value = '';
      if (f) importSessionFile(f);
    });

    // Drag & drop anywhere on window
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      dropOverlay.classList.remove('hidden');
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add('hidden');
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      const jsonFile = files.find((f) => /\.json$/i.test(f.name));
      const videoFile = files.find((f) => !/\.json$/i.test(f.name));
      if (videoFile) {
        openVideoFile(videoFile).then(() => {
          if (jsonFile) importSessionFile(jsonFile);
        });
      } else if (jsonFile) {
        importSessionFile(jsonFile);
      }
    });

    // FPS manual override
    fpsSelect.addEventListener('change', () => {
      const val = parseFloat(fpsSelect.value);
      fpsSelect.blur();
      if (!Number.isFinite(val) || !state.meta) return;
      player.setFps(val, { manual: true });
      state.meta.fps = val;
      state.meta.totalFrames = player.totalFrames;
      timeline.updateTiming({ fps: val, totalFrames: player.totalFrames });
      notesCtrl.updateFps(val);
      player.showHud(`Frame rate ${formatFps(val)} fps`);
      schedulePersist(200);
    });

    // Export & shortcuts modals
    btnExport.addEventListener('click', () => {
      if (!state.meta) return;
      player.pause();
      if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
      exportDialog.open();
    });

    btnShortcuts.addEventListener('click', () => shortcutsModal.classList.toggle('hidden'));
    btnShortcutsClose.addEventListener('click', () => shortcutsModal.classList.add('hidden'));
    shortcutsModal.addEventListener('click', (e) => {
      if (e.target === shortcutsModal) shortcutsModal.classList.add('hidden');
    });

    // Global keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const activeEl = document.activeElement;
      const inField = isEditableElement(activeEl);

      if (e.key === 'Escape') {
        if (exportDialog.isOpen()) {
          e.preventDefault();
          exportDialog.close();
          return;
        }
        if (!shortcutsModal.classList.contains('hidden')) {
          e.preventDefault();
          shortcutsModal.classList.add('hidden');
          return;
        }
        if (inField) {
          e.preventDefault();
          activeEl.blur();
          return;
        }
        if (notesCtrl.isDrawingActive()) {
          e.preventDefault();
          notesCtrl.stopDrawingMode();
          return;
        }
        return;
      }

      if (inField) return;
      if (exportDialog.isOpen()) return;

      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        shortcutsModal.classList.toggle('hidden');
        return;
      }
      if (!shortcutsModal.classList.contains('hidden')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      switch (key) {
        case ' ':
        case 'k':
          e.preventDefault();
          player.togglePlay();
          break;
        case 'j':
          e.preventDefault();
          player.shuttleBackward();
          break;
        case 'l':
          e.preventDefault();
          player.shuttleForward();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          player.stepFrames(e.shiftKey ? -10 : -1);
          break;
        case 'ArrowRight':
          e.preventDefault();
          player.stepFrames(e.shiftKey ? 10 : 1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          notesCtrl.stepNote(-1, player.getCurrentFrame());
          break;
        case 'ArrowDown':
          e.preventDefault();
          notesCtrl.stepNote(1, player.getCurrentFrame());
          break;
        case 'i':
          e.preventDefault();
          player.setIn();
          break;
        case 'o':
          e.preventDefault();
          player.setOut();
          break;
        case 'x':
          e.preventDefault();
          player.clearRange();
          break;
        case 'c':
        case 'Enter':
          e.preventDefault();
          notesCtrl.focusComposer();
          break;
        case 'm':
          e.preventDefault();
          player.toggleMute();
          break;
        case 'f':
          e.preventDefault();
          player.toggleFullscreen();
          break;
        case 'd':
          e.preventDefault();
          notesCtrl.toggleComposerDrawing();
          break;
        case '1':
        case '2':
        case '3':
        case '4': {
          e.preventDefault();
          const p = Cutmark.PRIORITIES[Number(key) - 1];
          if (p) {
            notesCtrl.setComposerPriority(p.id);
            player.showHud(`Priority: ${p.label}`);
          }
          break;
        }
        default:
          break;
      }
    });

    // Initial UI render
    renderRecentSessions();
    updateHeaderMeta();
    updateHeaderExportBadge();
    notesCtrl.renderList();
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
