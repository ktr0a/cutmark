/* Cutmark — main application coordinator (v2: Easy/Advanced modes, resilient persistence, full-stage welcome, theater & split pane) */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const {
    clamp,
    formatTimecode,
    formatTimecodeFilename,
    formatDuration,
    formatFileSize,
    formatFps,
    formatShortDate,
    slugify,
    escapeHtml,
    noteDisplayColor,
    isEditableElement,
    isInteractiveControl,
    videoFingerprint,
    listSavedSessions,
    loadSession,
    findSessionByFileName,
    savePlayhead,
    saveSession,
    deleteSavedSession,
    loadGlobalPrefs,
    saveGlobalPrefs,
    normalizeImportedNotes,
    copyTextToClipboard,
  } = Cutmark.utils;

  const AUTO_WAVEFORM_MAX_BYTES = 180 * 1024 * 1024;
  const $ = (id) => document.getElementById(id);

  function init() {
    const globalPrefs = loadGlobalPrefs();

    const state = {
      uiMode: globalPrefs.uiMode === 'advanced' ? 'advanced' : 'easy',
      theater: false,
      file: null,
      blobUrl: null,
      fingerprint: null,
      meta: null,
      roundTitle: '',
      pendingImport: null, // Holds session JSON imported BEFORE a video is opened
      pendingConflict: null, // Holds { data, fileName } when importing over existing notes
      annotator: null,
      selectedNoteForDisplay: null,
      persistTimer: null,
      playheadTimer: null,
      wasPlayingBeforeScrub: false,
      openJobId: 0,
      lightboxReqId: 0,
      lastModalOpener: null,
    };

    const appEl = $('app');
    const workspaceEl = $('workspace');
    const notesColumnEl = $('notes-column');
    const splitterEl = $('workspace-splitter');

    const fileInputVideo = $('file-input-video');
    const fileInputSession = $('file-input-session');
    const btnOpenVideo = $('btn-open-video');
    const btnEmptyOpen = $('btn-empty-open');
    const btnEmptyImport = $('btn-empty-import');
    const btnSessionMenu = $('btn-session-menu');
    const sessionMenu = $('session-menu');
    const btnExport = $('btn-export');
    const exportCountBadge = $('export-count');
    const btnShortcuts = $('btn-shortcuts');
    const shortcutsModal = $('shortcuts-modal');
    const btnShortcutsClose = $('btn-shortcuts-close');
    const btnCollapseSidebar = $('btn-collapse-sidebar');
    const btnShowSidebar = $('btn-show-sidebar');
    const modeSwitchEl = $('mode-switch');

    const headerFileTitle = $('header-file-title');
    const headerSpecs = $('header-specs');
    const fpsSelect = $('fps-select');
    const mobileFileName = $('mobile-file-name');
    const mobileFpsSelect = $('mobile-fps-select');
    const saveIndicator = $('save-indicator');

    const videoEmpty = $('video-empty');
    const pendingImportCard = $('pending-import-card');
    const pendingImportTitle = $('pending-import-title');
    const btnClearPending = $('btn-clear-pending');
    const recentSessionsWrap = $('recent-sessions');
    const recentSessionsList = $('recent-sessions-list');
    const dropOverlay = $('drop-overlay');
    const stageToast = $('stage-toast');

    const annotHostEl = $('annot-host');
    const annotToolsEl = $('annot-tools');
    const annotToolsWrap = $('annot-tools-wrap');
    const btnAnnotDone = $('btn-annot-done');
    const drawBanner = $('draw-banner');
    const drawBannerText = $('draw-banner-text');
    const activeNotePill = $('active-note-pill');

    // Conflict & Lightbox modals
    const conflictModal = $('import-conflict-modal');
    const conflictMsg = $('import-conflict-msg');
    const btnConflictClose = $('btn-conflict-close');
    const btnConflictCancel = $('btn-conflict-cancel');
    const btnConflictMerge = $('btn-conflict-merge');
    const btnConflictReplace = $('btn-conflict-replace');

    const lightboxModal = $('lightbox-modal');
    const lightboxTitle = $('lightbox-title');
    const lightboxImg = $('lightbox-img');
    const lightboxCaption = $('lightbox-caption');
    const btnLightboxClose = $('btn-lightbox-close');

    // Accessible modal focus management: trap Tab inside active dialog and restore opener focus on close
    const FOCUSABLE_SEL = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    function openManagedModal(backdropEl, initialFocusEl) {
      state.lastModalOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      backdropEl.classList.remove('hidden');
      const target = initialFocusEl || backdropEl.querySelector(FOCUSABLE_SEL);
      if (target && typeof target.focus === 'function') {
        requestAnimationFrame(() => target.focus());
      }
    }

    function restoreModalFocus() {
      const opener = state.lastModalOpener;
      state.lastModalOpener = null;
      if (opener && opener.isConnected && opener.offsetParent !== null && typeof opener.focus === 'function') {
        opener.focus();
      }
    }

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const openBackdrop = document.querySelector('.modal-backdrop:not(.hidden)');
      if (!openBackdrop) return;
      const items = Array.from(openBackdrop.querySelectorAll(FOCUSABLE_SEL)).filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !openBackdrop.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !openBackdrop.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    });

    // Restore persisted sidebar width if any
    if (globalPrefs.sidebarWidth) {
      document.documentElement.style.setProperty('--sidebar-w', `${globalPrefs.sidebarWidth}px`);
      splitterEl.setAttribute('aria-valuenow', String(globalPrefs.sidebarWidth));
    }

    let toastTimer = null;
    function showToast(msg, isError) {
      stageToast.textContent = msg;
      stageToast.classList.toggle('is-error', Boolean(isError));
      stageToast.classList.remove('hidden');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => stageToast.classList.add('hidden'), isError ? 4600 : 2500);
    }

    function setSaveStatus(label, stateName) {
      saveIndicator.dataset.state = stateName || 'idle';
      saveIndicator.querySelector('.status-text').textContent = label;
    }

    function syncShortcutsModalForMode() {
      const k = $('sc-type-keys');
      const d = $('sc-type-desc');
      if (!k || !d) return;
      if (state.uiMode === 'easy') {
        k.innerHTML = '<kbd>1</kbd> / <kbd>2</kbd>';
        d.textContent = 'Change / Praise (Alt+1–2 while typing)';
      } else {
        k.innerHTML = '<kbd>1</kbd>–<kbd>4</kbd>';
        d.textContent = 'Must / Should / Nice / Praise (Alt+1–4 while typing)';
      }
    }

    function setUiMode(mode, { persist = true } = {}) {
      const next = mode === 'advanced' ? 'advanced' : 'easy';
      state.uiMode = next;
      for (const btn of modeSwitchEl.querySelectorAll('.mode-btn')) {
        const active = btn.dataset.mode === next;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      notesCtrl.setUiMode(next);
      timeline.setUiMode(next);
      syncShortcutsModalForMode();
      if (persist) saveGlobalPrefs({ uiMode: next });
    }

    function setTheaterMode(on) {
      if (!state.meta) return;
      state.theater = Boolean(on);
      appEl.classList.toggle('is-theater', state.theater);
      btnShowSidebar.classList.toggle('hidden', !state.theater);
      requestAnimationFrame(() => player.updateAnnotRect());
    }

    // Annotator
    state.annotator = new Cutmark.Annotator(annotHostEl);
    state.annotator.setEnabled(false);
    state.annotator.buildToolbar(annotToolsEl);

    function syncOverlayStrokesForCurrentFrame() {
      if (notesCtrl.isDrawingActive()) return;
      const frame = player.getCurrentFrame();
      const draft = notesCtrl.getDraftOverlayStrokes(frame);
      if (draft) {
        state.annotator.setStrokes(draft);
        return;
      }
      const active =
        (!player.isPlaying && state.selectedNoteForDisplay && state.selectedNoteForDisplay.frame === frame
          ? state.selectedNoteForDisplay
          : notesCtrl.getActiveNoteForFrame(frame, player.isPlaying)) || null;
      state.annotator.setStrokes(active && Array.isArray(active.strokes) ? active.strokes : []);
    }

    function updateActiveNotePill(note) {
      if (!note || notesCtrl.isDrawingActive()) {
        activeNotePill.classList.add('hidden');
        return;
      }
      activeNotePill.querySelector('.anp-dot').style.background = noteDisplayColor(note, state.uiMode);
      activeNotePill.querySelector('.anp-tc').textContent = formatTimecode(note.frame, player.fps);
      activeNotePill.querySelector('.anp-text').textContent = note.text || '(drawing)';
      activeNotePill.classList.remove('hidden');
    }

    function updateHeaderExportBadge() {
      const count = notesCtrl.getNotes().length;
      const hasGeneral = Boolean(notesCtrl.getGeneralText().trim());
      exportCountBadge.textContent = String(count);
      btnExport.disabled = !state.meta || (count === 0 && !hasGeneral);
    }

    function updateHeaderMeta() {
      if (!state.meta) {
        headerFileTitle.textContent = 'No video loaded';
        if (mobileFileName) mobileFileName.textContent = '';
        headerSpecs.classList.add('hidden');
        fpsSelect.disabled = true;
        if (mobileFpsSelect) mobileFpsSelect.disabled = true;
        return;
      }
      headerFileTitle.textContent = state.meta.videoName;
      headerFileTitle.title = state.meta.videoName;
      if (mobileFileName) mobileFileName.textContent = state.meta.videoName;
      $('spec-res').textContent =
        state.meta.width && state.meta.height ? `${state.meta.width}×${state.meta.height}` : '';
      $('spec-dur').textContent = state.meta.duration ? formatDuration(state.meta.duration) : '';
      $('spec-size').textContent = state.meta.videoSize ? formatFileSize(state.meta.videoSize) : '';
      headerSpecs.classList.remove('hidden');
      fpsSelect.disabled = false;
      if (mobileFpsSelect) mobileFpsSelect.disabled = false;
      syncFpsSelectValue(state.meta.fps);
    }

    function syncFpsSelectValue(fps) {
      const target = String(Number(Number(fps).toFixed(3)));
      for (const sel of [fpsSelect, mobileFpsSelect]) {
        if (!sel) continue;
        let found = false;
        for (const opt of sel.options) {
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
          sel.appendChild(custom);
        }
      }
    }

    function persistSessionNow() {
      if (state.persistTimer) {
        clearTimeout(state.persistTimer);
        state.persistTimer = null;
      }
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
          speed: player._normalSpeed,
          volume: player.videoEl.volume,
          muted: player.videoEl.muted,
          zoom: timeline.zoom,
          fpsManual: player.fpsManual,
          filters: notesCtrl.getSerializableFilters(),
        },
      });
      savePlayhead(state.fingerprint, player.getCurrentFrame());
      if (ok) {
        setSaveStatus('Saved locally', 'saved');
      } else {
        setSaveStatus('Storage full', 'warn');
        showToast('Browser storage is full. Use Session menu → Save session JSON to back up.', true);
      }
    }

    function schedulePersist(delayMs) {
      if (!state.fingerprint) return;
      if (state.persistTimer) clearTimeout(state.persistTimer);
      state.persistTimer = setTimeout(() => {
        state.persistTimer = null;
        persistSessionNow();
      }, delayMs ?? 250);
    }

    function schedulePlayheadPersist() {
      if (!state.fingerprint) return;
      if (state.playheadTimer) clearTimeout(state.playheadTimer);
      state.playheadTimer = setTimeout(() => {
        state.playheadTimer = null;
        savePlayhead(state.fingerprint, player.getCurrentFrame());
      }, 650);
    }

    // Flush any pending edits synchronously on tab close or hide
    window.addEventListener('pagehide', () => persistSessionNow());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') persistSessionNow();
    });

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
      waveformStatusEl: $('tl-waveform-status'),
      btnLoadWaveform: $('btn-load-waveform'),
      zoomReadoutEl: $('zoom-readout'),
      btnZoomOut: $('btn-zoom-out'),
      btnZoomIn: $('btn-zoom-in'),
      btnZoomFit: $('btn-zoom-fit'),
      onScrubStart: () => {
        if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
        state.wasPlayingBeforeScrub = player.isPlaying;
        if (state.wasPlayingBeforeScrub) player.pause();
      },
      onSeek: (frame) => {
        state.selectedNoteForDisplay = null;
        player.seekToFrame(frame, { pause: false });
      },
      onScrubEnd: () => {
        if (state.wasPlayingBeforeScrub) {
          state.wasPlayingBeforeScrub = false;
          player.play();
        }
      },
      onRangeDrag: (inF, outF, dragging) => {
        player.setRange(inF, outF, { silent: dragging });
      },
      onSelectNote: (note) => selectNoteAndJump(note),
      onZoomChange: () => schedulePersist(500),
      onRequestWaveform: () => {
        if (state.file) buildWaveform(state.file);
      },
    });
    timeline.setUiMode(state.uiMode);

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
        btnSnapshot: $('btn-snapshot'),
        btnFullscreen: $('btn-fullscreen'),
      },
      onFrameChange: (frame) => {
        timeline.setCurrentFrame(frame, { followPlayhead: true });
        notesCtrl.onPlayheadUpdate(frame, player.getRange());
        schedulePlayheadPersist();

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
          syncOverlayStrokesForCurrentFrame();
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
      onFpsDetected: ({ prevFps, newFps, maxFrame }) => {
        if (!state.meta) return;
        state.meta.fps = newFps;
        state.meta.totalFrames = player.totalFrames;
        syncFpsSelectValue(newFps);
        timeline.updateTiming({ fps: newFps, totalFrames: player.totalFrames });
        notesCtrl.updateFps(prevFps, newFps, maxFrame);
        player.showHud(`Detected ${formatFps(newFps)} fps`);
        schedulePersist(300);
        if (notesCtrl.getNotes().length && state.blobUrl) {
          hydrateNoteThumbnails(state.blobUrl, newFps, state.meta.duration, notesCtrl.getNotes());
        }
      },
      onSnapshotRequest: () => downloadCurrentFrameSnapshot(),
      onBeforeStep: () => {
        if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
      },
    });

    async function downloadCurrentFrameSnapshot() {
      if (!player.loaded || !state.meta) return;
      player.pause();
      const strokes = state.annotator.getStrokes();
      const bytes = await Cutmark.captureFrameJpegBytes(player.videoEl, strokes, { quality: 0.94 });
      if (!bytes) {
        showToast('Could not capture frame.', true);
        return;
      }
      const tc = formatTimecodeFilename(player.getCurrentFrame(), player.fps);
      const suffix = strokes.length ? '_annotated' : '';
      const filename = `${slugify(state.meta.videoName)}_${tc}${suffix}.jpg`;
      Cutmark.triggerDownload(new Blob([bytes], { type: 'image/jpeg' }), filename);
      player.showHud('Frame saved');
    }

    // Notes controller
    const notesCtrl = new Cutmark.NotesController({
      initialMode: state.uiMode,
      resumeAfterAdd: Boolean(globalPrefs.resumeAfterAdd),
      elements: {
        sidebarRoot: notesColumnEl,
        generalBox: $('general-box'),
        generalInput: $('general-input'),
        generalBody: $('general-body'),
        generalPreview: $('general-preview'),
        btnGeneralToggle: $('btn-general-toggle'),
        filtersBar: $('filters-bar'),
        filterEasyRow: $('filter-easy-row'),
        filterEasyPills: $('filter-easy-pills'),
        btnEasySearchToggle: $('btn-easy-search-toggle'),
        filterEasySearchWrap: $('filter-easy-search-wrap'),
        filterEasySearch: $('filter-easy-search'),
        notesCountEasy: $('notes-count-easy'),
        filterAdvWrap: $('filter-adv-wrap'),
        notesCountAdv: $('notes-count-adv'),
        statusPills: $('filter-status-pills'),
        priorityPills: $('filter-priority-pills'),
        filterCategory: $('filter-category'),
        filterAdvSearch: $('filter-adv-search'),
        undoBanner: $('undo-banner'),
        undoText: $('undo-text'),
        btnUndoDelete: $('btn-undo-delete'),
        btnUndoDismiss: $('btn-undo-dismiss'),
        list: $('notes-list'),
        composer: $('composer'),
        composerStamp: $('composer-stamp'),
        composerStampText: $('composer-stamp-text'),
        btnResumeToggle: $('btn-resume-toggle'),
        btnDrawToggle: $('btn-draw-toggle'),
        composerStrokeCount: $('composer-stroke-count'),
        composerText: $('composer-text'),
        composerEasyRow: $('composer-easy-row'),
        composerEasyKind: $('composer-easy-kind'),
        composerAdvMeta: $('composer-adv-meta'),
        composerPriority: $('composer-priority'),
        composerCategory: $('composer-category'),
        btnComposerClear: $('btn-composer-clear'),
        btnComposerSave: $('btn-composer-save'),
      },
      onPauseVideo: () => player.pause(),
      onResumeVideo: () => player.play(),
      onGetPlayhead: () => ({ frame: player.getCurrentFrame(), range: player.getRange() }),
      onCaptureThumbnail: (strokes) =>
        Cutmark.captureFrameDataUrl(player.videoEl, strokes, { maxWidth: 260, quality: 0.78 }),
      onSelectNote: (note, opts) => selectNoteAndJump(note, opts),
      onPlayNote: (note) => {
        if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
        state.selectedNoteForDisplay = note;
        timeline.setActiveNote(note.id);
        player.playNoteContext(note);
      },
      onOpenLightbox: (note) => openFrameLightbox(note),
      onDataChanged: ({ persist, createdNote }) => {
        const all = notesCtrl.getNotes();
        if (state.selectedNoteForDisplay && !all.some((n) => n.id === state.selectedNoteForDisplay.id)) {
          state.selectedNoteForDisplay = null;
        }
        timeline.setNotes(all, notesCtrl.getFilteredNotes());
        updateHeaderExportBadge();
        syncOverlayStrokesForCurrentFrame();
        if (persist) schedulePersist(200);
        if (createdNote && !createdNote._thumbUrl && state.blobUrl && state.meta) {
          hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, [createdNote]);
        }
      },
      onNotify: (msg) => showToast(msg),
      onFiltersChanged: (_filters, filtered) => {
        timeline.setNotes(notesCtrl.getNotes(), filtered);
        schedulePersist(500);
      },
      onDrawModeRequest: (enabled, initialStrokes, opts) => {
        const options = opts || {};
        annotHostEl.classList.toggle('is-drawing', enabled);
        annotToolsWrap.classList.toggle('hidden', !enabled);
        drawBanner.classList.toggle('hidden', !enabled);
        state.annotator.setEnabled(enabled);

        if (enabled) {
          const targetFrame = options.frame !== undefined ? options.frame : player.getCurrentFrame();
          drawBannerText.textContent = `Drawing on ${formatTimecode(targetFrame, player.fps)}`;
          requestAnimationFrame(() => player.updateAnnotRect());
          state.annotator.setStrokes(Array.isArray(initialStrokes) ? initialStrokes : []);
          updateActiveNotePill(null);
        } else {
          requestAnimationFrame(() => player.updateAnnotRect());
          if (options.keepDraftStrokes && Array.isArray(initialStrokes) && initialStrokes.length > 0) {
            state.annotator.setStrokes(initialStrokes);
          } else {
            syncOverlayStrokesForCurrentFrame();
          }
        }
      },
      onOverlayStrokesSync: () => syncOverlayStrokesForCurrentFrame(),
      onClearRange: () => {
        if (!player.getRange().loop) player.clearRange({ silent: true });
      },
      onResumePrefChange: (val) => {
        saveGlobalPrefs({ resumeAfterAdd: Boolean(val) });
        player.showHud(val ? 'Auto-play after note: ON' : 'Auto-play after note: OFF');
      },
    });

    state.annotator.onchange = (strokes) => {
      notesCtrl.onAnnotatorStrokesChanged(strokes);
    };

    btnAnnotDone.addEventListener('click', (e) => {
      if (e.detail > 0) btnAnnotDone.blur();
      notesCtrl.stopDrawingMode();
    });

    function selectNoteAndJump(note, opts) {
      if (!note || !player.loaded) return;
      const options = opts || {};
      if (notesCtrl.isDrawingActive() && !options.keepEdit && notesCtrl.editingNoteId !== note.id) {
        notesCtrl.stopDrawingMode();
      }
      state.selectedNoteForDisplay = note;
      notesCtrl.setActiveNote(note.id, { scroll: true });
      timeline.setActiveNote(note.id);
      player.seekToFrame(note.frame, { pause: true });
      if (!notesCtrl.isDrawingActive()) {
        state.annotator.setStrokes(Array.isArray(note.strokes) ? note.strokes : []);
      }
    }

    // Lightbox full-res preview for any note thumbnail (race-safe with lightboxReqId)
    function openFrameLightbox(note) {
      if (!note || !player.loaded) return;
      const reqId = ++state.lightboxReqId;
      const tc = formatTimecode(note.frame, player.fps);
      lightboxTitle.textContent = `Frame at ${tc} (#${note.frame})`;
      lightboxCaption.textContent = note.text || '(drawing only)';

      const captureNow = () => {
        if (reqId !== state.lightboxReqId) return;
        const hiRes =
          Cutmark.captureFrameDataUrl(player.videoEl, note.strokes, { maxWidth: 1440, quality: 0.92 }) ||
          note._thumbUrl;
        if (hiRes) {
          lightboxImg.src = hiRes;
          openManagedModal(lightboxModal, btnLightboxClose);
        }
      };

      const targetTime = player.frameToMidpointTime(note.frame);
      if (Math.abs(player.videoEl.currentTime - targetTime) < 0.002 && !player.videoEl.seeking && player.videoEl.readyState >= 2) {
        captureNow();
      } else {
        player.videoEl.addEventListener('seeked', captureNow, { once: true });
        player.seekToFrame(note.frame, { pause: true });
      }
    }

    function closeLightbox() {
      state.lightboxReqId++;
      lightboxModal.classList.add('hidden');
      restoreModalFocus();
    }

    btnLightboxClose.addEventListener('click', closeLightbox);
    lightboxModal.addEventListener('click', (e) => {
      if (e.target === lightboxModal) closeLightbox();
    });

    // Export dialog
    const exportDialog = new Cutmark.ExportDialog({
      elements: {
        backdrop: $('export-modal'),
        scopeBlock: $('export-scope-block'),
        scopeRadios: document.querySelectorAll('input[name="export-scope"]'),
        shotRadios: document.querySelectorAll('input[name="export-shots"]'),
        allCount: $('export-all-count'),
        openCount: $('export-open-count'),
        breakdown: $('export-breakdown'),
        roundTitle: $('export-round-title'),
        chkMarkdown: $('chk-export-md'),
        chkText: $('chk-export-txt'),
        chkHtml: $('chk-export-html'),
        chkJson: $('chk-export-json'),
        packageSummary: $('export-package-summary'),
        progressWrap: $('export-progress'),
        progressFill: $('export-progress-fill'),
        progressLabel: $('export-progress-label'),
        error: $('export-error'),
        btnCopyMd: $('btn-export-copy-md'),
        copyStatus: $('export-copy-status'),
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
        uiMode: state.uiMode,
        onRoundTitleChange: (title) => {
          state.roundTitle = title;
          schedulePersist(150);
        },
      }),
      onClose: () => restoreModalFocus(),
    });

    // Background waveform decoding
    let waveformJobId = 0;
    async function buildWaveform(file) {
      const myJob = ++waveformJobId;
      timeline.setWaveformState('loading', 'Decoding waveform…');
      try {
        const res = await Cutmark.extractWaveformFromFile(file, state.meta?.duration || 0);
        if (myJob !== waveformJobId) return;
        timeline.setWaveform(res.peaks, res.perSecond);
      } catch (err) {
        if (myJob !== waveformJobId) return;
        const msg = err && err.message && err.message.includes('too large') ? 'File >450 MB (waveform skipped)' : 'No audio track';
        timeline.setWaveformState('unavailable', msg);
      }
    }

    // Lazily populate missing thumbnails without disturbing the main playhead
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
          if (Math.abs(vid.currentTime - t) >= 0.002 || vid.readyState < 2) {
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
          }
          if (myJob !== thumbHydrateJob) break;
          const url = Cutmark.captureFrameDataUrl(vid, n.strokes, { maxWidth: 260, quality: 0.76 });
          if (url) {
            n._thumbUrl = url;
            const card = $('notes-list').querySelector(`.note-card[data-id="${CSS.escape(n.id)}"]`);
            if (card && !card.querySelector('.nc-thumb-wrap') && !card.querySelector('.nc-edit-form')) {
              // Remove text-only draw badge so we never show duplicate "N marks" indicators
              const dupPill = card.querySelector('.nc-draw-pill');
              if (dupPill) dupPill.remove();

              const content = card.querySelector('.nc-content');
              if (content) {
                const btn = document.createElement('button');
                btn.className = 'nc-thumb-wrap';
                btn.type = 'button';
                btn.dataset.action = 'lightbox';
                btn.title = 'Inspect frame';
                const strokesLen = Array.isArray(n.strokes) ? n.strokes.length : 0;
                btn.innerHTML =
                  `<img class="nc-thumb" src="${url}" alt="Frame thumbnail">` +
                  (strokesLen ? `<span class="nc-thumb-draw">${strokesLen} mark${strokesLen === 1 ? '' : 's'}</span>` : '');
                content.insertBefore(btn, content.firstChild);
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

    function updatePendingImportUi() {
      if (!state.pendingImport) {
        pendingImportCard.classList.add('hidden');
        return;
      }
      const n = state.pendingImport.notes.length;
      pendingImportTitle.textContent = `Staged ${n} ${n === 1 ? 'note' : 'notes'} from ${state.pendingImport.fileName}`;
      pendingImportCard.classList.remove('hidden');
    }

    btnClearPending.addEventListener('click', () => {
      state.pendingImport = null;
      updatePendingImportUi();
    });

    function applyImportedData(data, mode) {
      state.selectedNoteForDisplay = null;
      if (data.video && Number(data.video.fps) > 0 && player.loaded) {
        const res = player.setFps(Number(data.video.fps), { manual: true });
        if (res) {
          state.meta.fps = res.newFps;
          state.meta.totalFrames = player.totalFrames;
          syncFpsSelectValue(res.newFps);
          timeline.updateTiming({ fps: res.newFps, totalFrames: player.totalFrames });
          if (mode === 'merge') {
            notesCtrl.updateFps(res.prevFps, res.newFps, res.maxFrame);
          }
        }
      }

      const normalized = normalizeImportedNotes(data.notes, player.loaded ? player.maxFrame : Infinity);
      if (!normalized) return;

      if (typeof data.roundTitle === 'string' && data.roundTitle.trim()) {
        state.roundTitle = data.roundTitle;
      }

      if (mode === 'merge') {
        const existing = notesCtrl.getNotes();
        const existingIds = new Set(existing.map((n) => n.id));
        const toAdd = normalized.filter((n) => !existingIds.has(n.id));
        const mergedGeneral =
          notesCtrl.getGeneralText().trim() && (data.general || '').trim()
            ? `${notesCtrl.getGeneralText().trim()}\n\n${data.general.trim()}`
            : notesCtrl.getGeneralText() || data.general || '';
        notesCtrl.setSession({
          hasVideo: true,
          fps: player.fps,
          general: mergedGeneral,
          notes: [...existing, ...toAdd],
        });
        showToast(`Merged ${toAdd.length} imported ${toAdd.length === 1 ? 'note' : 'notes'}`);
      } else {
        notesCtrl.setSession({
          hasVideo: true,
          fps: player.fps,
          general: typeof data.general === 'string' ? data.general : '',
          notes: normalized,
        });
        showToast(`Imported ${normalized.length} ${normalized.length === 1 ? 'note' : 'notes'}`);
      }

      persistSessionNow();
      syncOverlayStrokesForCurrentFrame();
      hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, notesCtrl.getNotes());
    }

    function openConflictModal(data, fileName, existingCount) {
      state.pendingConflict = { data, fileName };
      const incoming = data.notes.length;
      conflictMsg.textContent = `You already have ${existingCount} ${
        existingCount === 1 ? 'note' : 'notes'
      } on this video. How do you want to import ${incoming} ${incoming === 1 ? 'note' : 'notes'} from ${fileName}?`;
      openManagedModal(conflictModal, btnConflictMerge);
    }

    function closeConflictModal() {
      state.pendingConflict = null;
      conflictModal.classList.add('hidden');
      restoreModalFocus();
    }

    btnConflictClose.addEventListener('click', closeConflictModal);
    btnConflictCancel.addEventListener('click', closeConflictModal);
    conflictModal.addEventListener('click', (e) => {
      if (e.target === conflictModal) closeConflictModal();
    });
    btnConflictMerge.addEventListener('click', () => {
      const pending = state.pendingConflict;
      closeConflictModal();
      if (pending) applyImportedData(pending.data, 'merge');
    });
    btnConflictReplace.addEventListener('click', () => {
      const pending = state.pendingConflict;
      closeConflictModal();
      if (pending) applyImportedData(pending.data, 'replace');
    });

    // Open local video file (race-safe & atomic: keeps previous video intact on decode failure)
    async function openVideoFile(file) {
      if (!file) return;
      persistSessionNow();
      notesCtrl.stopDrawingMode();
      const myOpenJob = ++state.openJobId;
      waveformJobId++;
      thumbHydrateJob++;

      const prevBlobUrl = state.blobUrl;
      const prevMeta = state.meta;
      const prevFrame = player.loaded ? player.getCurrentFrame() : 0;
      const prevFpsManual = player.fpsManual;

      const blobUrl = URL.createObjectURL(file);
      const fp = videoFingerprint(file);
      const exactSaved = loadSession(fp);
      const fallbackSaved = !exactSaved ? findSessionByFileName(file.name, fp) : null;
      const saved = exactSaved || fallbackSaved;
      const prefsNow = loadGlobalPrefs();

      const pending = state.pendingImport;
      const initialFps = pending?.fps || saved?.fps || 30;
      const initialPrefs = {
        fps: initialFps,
        fpsManual: Boolean(pending?.fps || saved?.prefs?.fpsManual),
        frame: exactSaved?.prefs?.frame || 0,
        speed: saved?.prefs?.speed ?? prefsNow.speed ?? 1,
        volume: saved?.prefs?.volume ?? prefsNow.volume ?? 1,
        muted: saved?.prefs?.muted ?? prefsNow.muted ?? false,
      };

      try {
        const meta = await player.loadBlobUrl(blobUrl, initialPrefs);
        if (myOpenJob !== state.openJobId) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        if (prevBlobUrl) URL.revokeObjectURL(prevBlobUrl);

        state.file = file;
        state.blobUrl = blobUrl;
        state.fingerprint = fp;
        state.selectedNoteForDisplay = null;
        state.annotator.setStrokes([]);
        state.meta = {
          videoName: file.name,
          videoSize: file.size,
          width: meta.width,
          height: meta.height,
          duration: meta.duration,
          fps: meta.fps,
          totalFrames: meta.totalFrames,
        };

        appEl.classList.remove('is-empty');
        videoEmpty.classList.add('hidden');
        updateHeaderMeta();

        timeline.setVideo({
          blobUrl,
          fps: meta.fps,
          duration: meta.duration,
          totalFrames: meta.totalFrames,
          savedZoom: saved?.prefs?.zoom || 1,
        });

        if (pending) {
          state.pendingImport = null;
          updatePendingImportUi();
          const clampedNotes = normalizeImportedNotes(pending.notes, player.maxFrame) || [];
          state.roundTitle = pending.roundTitle || '';
          notesCtrl.setSession({
            hasVideo: true,
            fps: meta.fps,
            general: pending.general || '',
            notes: clampedNotes,
            filters: null,
          });
          persistSessionNow();
          showToast(`Loaded ${file.name} with ${clampedNotes.length} imported ${clampedNotes.length === 1 ? 'note' : 'notes'}`);
        } else {
          state.roundTitle = saved?.roundTitle || '';
          notesCtrl.setSession({
            hasVideo: true,
            fps: meta.fps,
            general: saved?.general || '',
            notes: saved?.notes || [],
            filters: saved?.prefs?.filters || null,
          });
          setSaveStatus(saved ? 'Session restored' : 'Ready', 'saved');
          if (exactSaved && exactSaved.notes && exactSaved.notes.length) {
            showToast(`Restored ${exactSaved.notes.length} saved ${exactSaved.notes.length === 1 ? 'note' : 'notes'}`);
          } else if (fallbackSaved && fallbackSaved.notes && fallbackSaved.notes.length) {
            showToast(`Matched ${fallbackSaved.notes.length} prior notes for "${file.name}"`);
          } else {
            showToast(`Opened ${file.name}`);
          }
        }

        updateHeaderExportBadge();
        syncOverlayStrokesForCurrentFrame();
        requestAnimationFrame(() => player.updateAnnotRect());

        if (notesCtrl.getNotes().length) {
          hydrateNoteThumbnails(blobUrl, meta.fps, meta.duration, notesCtrl.getNotes());
        }

        if (file.size <= AUTO_WAVEFORM_MAX_BYTES) {
          buildWaveform(file);
        } else {
          timeline.setWaveformState('deferred');
        }
      } catch (err) {
        URL.revokeObjectURL(blobUrl);
        if (err && err.aborted) return;
        // Restore previous video cleanly so a failed replacement never leaves a zombie state
        if (prevBlobUrl && prevMeta && myOpenJob === state.openJobId) {
          player
            .loadBlobUrl(prevBlobUrl, {
              fps: prevMeta.fps,
              fpsManual: prevFpsManual,
              frame: prevFrame,
              speed: player._normalSpeed,
              volume: player.videoEl.volume,
              muted: player.videoEl.muted,
            })
            .catch(() => {});
        }
        showToast(err.message || 'Could not open video file', true);
      }
    }

    async function importSessionFile(file) {
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        // Do not clamp against old FPS maxFrame yet; applyImportedData rescales/sets FPS first
        const normalized = normalizeImportedNotes(data.notes, Infinity);
        if (!normalized) {
          throw new Error('This file is not a valid Cutmark session JSON.');
        }
        const sanitized = {
          ...data,
          notes: normalized,
          fps: data.video && Number(data.video.fps) > 0 ? Number(data.video.fps) : null,
        };

        if (!player.loaded) {
          // Stage cleanly until the user opens the video!
          state.pendingImport = {
            fileName: file.name,
            notes: normalized,
            general: typeof data.general === 'string' ? data.general : '',
            roundTitle: typeof data.roundTitle === 'string' ? data.roundTitle : '',
            fps: sanitized.fps,
          };
          updatePendingImportUi();
          showToast(`Staged ${normalized.length} notes from ${file.name}. Now choose the video file.`);
          return;
        }

        const existingCount = notesCtrl.getNotes().length;
        if (existingCount > 0) {
          openConflictModal(sanitized, file.name, existingCount);
        } else {
          applyImportedData(sanitized, 'replace');
        }
      } catch (err) {
        showToast(err.message || 'Could not read session JSON', true);
      }
    }

    function downloadStandaloneSessionJson() {
      if (!state.meta) return;
      const payload = {
        format: 'cutmark-session-v1',
        version: Cutmark.VERSION,
        exportedAt: new Date().toISOString(),
        roundTitle: state.roundTitle,
        video: {
          name: state.meta.videoName,
          size: state.meta.videoSize,
          width: state.meta.width,
          height: state.meta.height,
          duration: state.meta.duration,
          fps: player.fps,
        },
        general: notesCtrl.getGeneralText(),
        notes: notesCtrl.getNotes().map((n) => {
          const copy = { ...n };
          delete copy._thumbUrl;
          return copy;
        }),
      };
      const filename = `${slugify(state.meta.videoName)}_session.json`;
      Cutmark.triggerDownload(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
      showToast(`Saved ${filename}`);
    }

    // Recent sessions list on empty viewfinder stage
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
            <button class="recent-main" type="button" data-open-recent="true">
              <span class="recent-name" title="${escapeHtml(item.videoName)}">${escapeHtml(item.videoName)}</span>
              <span class="recent-meta">${item.noteCount} ${item.noteCount === 1 ? 'note' : 'notes'} · ${escapeHtml(formatShortDate(item.updatedAt))}</span>
            </button>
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
      const openBtn = e.target.closest('[data-open-recent]');
      if (openBtn) {
        showToast('Select that video file to resume its saved notes.');
        fileInputVideo.click();
      }
    });

    // Mode switcher & Theater toggle
    modeSwitchEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.mode-btn');
      if (!btn) return;
      if (e.detail > 0) btn.blur();
      setUiMode(btn.dataset.mode);
    });

    btnCollapseSidebar.addEventListener('click', (e) => {
      if (e.detail > 0) btnCollapseSidebar.blur();
      setTheaterMode(true);
    });
    btnShowSidebar.addEventListener('click', (e) => {
      if (e.detail > 0) btnShowSidebar.blur();
      setTheaterMode(false);
    });

    // Resizable split-pane divider (pointer + keyboard accessible, keeps stage >= 640px)
    function applySidebarWidth(px, { persist = false } = {}) {
      const rect = workspaceEl.getBoundingClientRect();
      const maxAllowed = Math.max(300, Math.min(540, Math.round(rect.width - 640)));
      const clamped = clamp(Math.round(px), 300, maxAllowed);
      document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`);
      splitterEl.setAttribute('aria-valuenow', String(clamped));
      player.updateAnnotRect();
      if (persist) saveGlobalPrefs({ sidebarWidth: clamped });
    }

    let resizingSplit = false;
    splitterEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || state.theater) return;
      resizingSplit = true;
      splitterEl.classList.add('is-dragging');
      splitterEl.setPointerCapture(e.pointerId);
      document.body.style.cursor = 'col-resize';
    });
    splitterEl.addEventListener('pointermove', (e) => {
      if (!resizingSplit) return;
      const rect = workspaceEl.getBoundingClientRect();
      applySidebarWidth(rect.right - e.clientX);
    });
    const endSplitDrag = (e) => {
      if (!resizingSplit) return;
      resizingSplit = false;
      splitterEl.classList.remove('is-dragging');
      document.body.style.cursor = '';
      try {
        splitterEl.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      const currentW = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'), 10);
      if (Number.isFinite(currentW)) saveGlobalPrefs({ sidebarWidth: currentW });
    };
    splitterEl.addEventListener('pointerup', endSplitDrag);
    splitterEl.addEventListener('pointercancel', endSplitDrag);

    splitterEl.addEventListener('keydown', (e) => {
      if (state.theater) return;
      const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'), 10) || 384;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        applySidebarWidth(cur + 20, { persist: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        applySidebarWidth(cur - 20, { persist: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        applySidebarWidth(300, { persist: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        applySidebarWidth(540, { persist: true });
      }
    });

    // Topbar Session dropdown menu with keyboard navigation
    function isSessionMenuOpen() {
      return !sessionMenu.classList.contains('hidden');
    }

    function openSessionMenu({ focusFirst = false } = {}) {
      sessionMenu.classList.remove('hidden');
      btnSessionMenu.setAttribute('aria-expanded', 'true');
      if (focusFirst) {
        const first = sessionMenu.querySelector('[role="menuitem"]');
        if (first) first.focus();
      }
    }

    function closeSessionMenu({ restoreFocus = false } = {}) {
      sessionMenu.classList.add('hidden');
      btnSessionMenu.setAttribute('aria-expanded', 'false');
      if (restoreFocus) btnSessionMenu.focus();
    }

    btnSessionMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isSessionMenuOpen()) closeSessionMenu();
      else openSessionMenu({ focusFirst: e.detail === 0 });
    });

    btnSessionMenu.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isSessionMenuOpen()) openSessionMenu({ focusFirst: false });
        const items = Array.from(sessionMenu.querySelectorAll('[role="menuitem"]'));
        if (items.length) {
          (e.key === 'ArrowUp' ? items[items.length - 1] : items[0]).focus();
        }
      }
    });

    sessionMenu.addEventListener('keydown', (e) => {
      const items = Array.from(sessionMenu.querySelectorAll('[role="menuitem"]'));
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(idx + 1 + items.length) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSessionMenu({ restoreFocus: true });
      }
    });

    document.addEventListener('click', (e) => {
      if (isSessionMenuOpen() && !e.target.closest('.menu-wrap')) {
        closeSessionMenu();
      }
    });

    sessionMenu.addEventListener('click', async (e) => {
      const item = e.target.closest('[data-menu-action]');
      if (!item) return;
      const action = item.dataset.menuAction;
      closeSessionMenu();

      if (action === 'import-json') {
        fileInputSession.click();
      } else if (action === 'save-json') {
        downloadStandaloneSessionJson();
      } else if (action === 'copy-md') {
        if (!state.meta) return;
        const md = Cutmark.buildMarkdownReport(
          { ...state.meta, fps: player.fps },
          notesCtrl.getNotes().slice().sort((a, b) => a.frame - b.frame),
          notesCtrl.getGeneralText(),
          state.roundTitle,
          null,
          state.uiMode,
        );
        const ok = await copyTextToClipboard(md);
        showToast(ok ? 'Copied Markdown summary to clipboard' : 'Clipboard access blocked', !ok);
      } else if (action === 'toggle-theater') {
        setTheaterMode(!state.theater);
      } else if (action === 'clear-notes') {
        if (!notesCtrl.getNotes().length && !notesCtrl.getGeneralText().trim()) return;
        if (global.confirm('Clear all notes and overall notes for this video?')) {
          state.selectedNoteForDisplay = null;
          notesCtrl.setSession({ hasVideo: true, fps: player.fps, general: '', notes: [] });
          syncOverlayStrokesForCurrentFrame();
          persistSessionNow();
          showToast('All notes cleared');
        }
      }
    });

    // File pickers
    btnOpenVideo.addEventListener('click', (e) => {
      if (e.detail > 0) btnOpenVideo.blur();
      fileInputVideo.click();
    });
    btnEmptyOpen.addEventListener('click', () => fileInputVideo.click());
    btnEmptyImport.addEventListener('click', () => fileInputSession.click());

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

    // Global Drag & Drop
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

    // Manual FPS override (desktop & mobile selects) — cleanly rescales all note frames
    function handleFpsManualChange(selectEl) {
      const val = parseFloat(selectEl.value);
      selectEl.blur();
      if (!Number.isFinite(val) || !state.meta) return;
      const info = player.setFps(val, { manual: true });
      if (!info) return;
      state.meta.fps = info.newFps;
      state.meta.totalFrames = player.totalFrames;
      syncFpsSelectValue(info.newFps);
      timeline.updateTiming({ fps: info.newFps, totalFrames: player.totalFrames });
      notesCtrl.updateFps(info.prevFps, info.newFps, info.maxFrame);
      player.showHud(`Frame rate ${formatFps(info.newFps)} fps`);
      schedulePersist(200);
      if (notesCtrl.getNotes().length && state.blobUrl) {
        hydrateNoteThumbnails(state.blobUrl, info.newFps, state.meta.duration, notesCtrl.getNotes());
      }
    }

    fpsSelect.addEventListener('change', () => handleFpsManualChange(fpsSelect));
    if (mobileFpsSelect) {
      mobileFpsSelect.addEventListener('change', () => handleFpsManualChange(mobileFpsSelect));
    }

    // Export & shortcuts modals
    btnExport.addEventListener('click', (e) => {
      if (e.detail > 0) btnExport.blur();
      if (!state.meta) return;
      player.pause();
      if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
      state.lastModalOpener = btnExport;
      exportDialog.open();
    });

    function openShortcutsModal() {
      openManagedModal(shortcutsModal, btnShortcutsClose);
    }
    function closeShortcutsModal() {
      shortcutsModal.classList.add('hidden');
      restoreModalFocus();
    }

    btnShortcuts.addEventListener('click', (e) => {
      if (e.detail > 0) btnShortcuts.blur();
      if (shortcutsModal.classList.contains('hidden')) openShortcutsModal();
      else closeShortcutsModal();
    });
    btnShortcutsClose.addEventListener('click', closeShortcutsModal);
    shortcutsModal.addEventListener('click', (e) => {
      if (e.target === shortcutsModal) closeShortcutsModal();
    });

    function anyModalOpen() {
      return (
        exportDialog.isOpen() ||
        !shortcutsModal.classList.contains('hidden') ||
        !conflictModal.classList.contains('hidden') ||
        !lightboxModal.classList.contains('hidden')
      );
    }

    // Global Keyboard Shortcuts (focus-safe & fullscreen-safe!)
    document.addEventListener('keydown', (e) => {
      const activeEl = document.activeElement;
      const inField = isEditableElement(activeEl);

      if (e.key === 'Escape') {
        if (isSessionMenuOpen()) {
          e.preventDefault();
          closeSessionMenu({ restoreFocus: true });
          return;
        }
        if (!lightboxModal.classList.contains('hidden')) {
          e.preventDefault();
          closeLightbox();
          return;
        }
        if (!conflictModal.classList.contains('hidden')) {
          e.preventDefault();
          closeConflictModal();
          return;
        }
        if (exportDialog.isOpen()) {
          e.preventDefault();
          exportDialog.close();
          return;
        }
        if (!shortcutsModal.classList.contains('hidden')) {
          e.preventDefault();
          closeShortcutsModal();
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

      // Ctrl+F focuses note search cleanly when a video & notes are loaded (exits fullscreen if needed)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f' && player.loaded && notesCtrl.getNotes().length > 0 && !anyModalOpen()) {
        e.preventDefault();
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        if (state.theater) setTheaterMode(false);
        notesCtrl.focusSearch();
        return;
      }

      if (inField) return;
      if (anyModalOpen() || isSessionMenuOpen()) return;

      // Alt+Left / Alt+Right jumps ±5 seconds for fast long-video navigation
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          player.jumpSeconds(-5);
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          player.jumpSeconds(5);
          return;
        }
        return;
      }

      if (e.ctrlKey || e.metaKey) return;

      const inFullscreen = Boolean(document.fullscreenElement);

      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        if (inFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
        if (shortcutsModal.classList.contains('hidden')) openShortcutsModal();
        else closeShortcutsModal();
        return;
      }

      // Never steal Enter or Space from a keyboard-focused button/link/checkbox
      if ((e.key === 'Enter' || e.key === ' ') && isInteractiveControl(activeEl)) {
        return;
      }

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

      // While drawing mode is active, let Annotator handle single-key tool shortcuts (p/a/r/e/t)
      if (notesCtrl.isDrawingActive() && ['p', 'a', 'r', 'e', 't'].includes(key)) {
        return;
      }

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
          e.preventDefault();
          if (inFullscreen) {
            document.exitFullscreen().catch(() => {});
          }
          if (state.theater) setTheaterMode(false);
          notesCtrl.focusComposer({ pauseAndStamp: true });
          break;
        case 'm':
          e.preventDefault();
          player.toggleMute();
          break;
        case 'f':
          e.preventDefault();
          player.toggleFullscreen();
          break;
        case '\\':
          e.preventDefault();
          setTheaterMode(!state.theater);
          break;
        case 'd':
          e.preventDefault();
          notesCtrl.toggleDrawingFromHotkey();
          break;
        case '1':
        case '2':
        case '3':
        case '4': {
          if (state.uiMode === 'easy') {
            if (key === '1' || key === '2') {
              e.preventDefault();
              const kind = key === '2' ? 'praise' : 'change';
              notesCtrl.setComposerEasyKind(kind);
              player.showHud(kind === 'praise' ? 'Type: Praise' : 'Type: Change');
            }
          } else {
            e.preventDefault();
            const p = Cutmark.PRIORITIES[Number(key) - 1];
            if (p) {
              notesCtrl.setComposerPriority(p.id);
              player.showHud(`Priority: ${p.label}`);
            }
          }
          break;
        }
        default:
          break;
      }
    });

    // Boot UI state
    setUiMode(state.uiMode, { persist: false });
    renderRecentSessions();
    updateHeaderMeta();
    updateHeaderExportBadge();
    notesCtrl.renderList();
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
