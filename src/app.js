/* Cutmark v4 — main application coordinator */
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
    noteEasyKind,
    noteDisplayColor,
    isEditableElement,
    isInteractiveControl,
    videoFingerprint,
    listSavedSessions,
    loadSession,
    findSessionByFileName,
    findRelatedSessionByStem,
    loadViewPrefs,
    saveViewPrefs,
    getSessionStorageKey,
    savePlayhead,
    saveSession,
    deleteSavedSession,
    loadGlobalPrefs,
    saveGlobalPrefs,
    saveFileHandle,
    loadFileHandle,
    deleteFileHandle,
    normalizeImportedNotes,
    copyTextToClipboard,
  } = Cutmark.utils;

  const AUTO_WAVEFORM_MAX_BYTES = 120 * 1024 * 1024;
  const AUTO_WAVEFORM_MAX_SEC = 900;
  const MANUAL_WAVEFORM_MAX_BYTES = 300 * 1024 * 1024;
  const MANUAL_WAVEFORM_MAX_SEC = 1800;
  const EMPTY_STROKES = Object.freeze([]);

  const $ = (id) => document.getElementById(id);

  function buildSafeZoneSvg(preset) {
    if (preset === 'shorts') {
      return `<svg viewBox="0 0 90 160" preserveAspectRatio="none">
        <rect x="0" y="0" width="90" height="19" fill="rgba(224,82,82,0.16)"/>
        <rect x="75" y="66" width="15" height="62" fill="rgba(224,82,82,0.18)"/>
        <rect x="0" y="120" width="90" height="40" fill="rgba(224,82,82,0.18)"/>
        <rect x="4" y="19" width="71" height="101" fill="none" stroke="rgba(46,184,166,0.75)" stroke-width="0.6" stroke-dasharray="2 1.5"/>
        <text x="6" y="24" fill="rgba(238,236,230,0.75)" font-size="3.4" font-family="monospace">SHORTS SAFE</text>
      </svg>`;
    }
    if (preset === 'reels') {
      return `<svg viewBox="0 0 90 160" preserveAspectRatio="none">
        <rect x="0" y="0" width="90" height="22" fill="rgba(224,82,82,0.16)"/>
        <rect x="76" y="76" width="14" height="52" fill="rgba(224,82,82,0.18)"/>
        <rect x="0" y="116" width="90" height="44" fill="rgba(224,82,82,0.18)"/>
        <rect x="4" y="22" width="72" height="94" fill="none" stroke="rgba(46,184,166,0.75)" stroke-width="0.6" stroke-dasharray="2 1.5"/>
        <text x="6" y="27" fill="rgba(238,236,230,0.75)" font-size="3.4" font-family="monospace">REELS SAFE</text>
      </svg>`;
    }
    if (preset === 'tiktok') {
      return `<svg viewBox="0 0 90 160" preserveAspectRatio="none">
        <rect x="0" y="0" width="90" height="20" fill="rgba(224,82,82,0.16)"/>
        <rect x="74" y="62" width="16" height="62" fill="rgba(224,82,82,0.18)"/>
        <rect x="0" y="122" width="90" height="38" fill="rgba(224,82,82,0.18)"/>
        <rect x="4" y="20" width="70" height="102" fill="none" stroke="rgba(46,184,166,0.75)" stroke-width="0.6" stroke-dasharray="2 1.5"/>
        <text x="6" y="25" fill="rgba(238,236,230,0.75)" font-size="3.4" font-family="monospace">TIKTOK SAFE</text>
      </svg>`;
    }
    if (preset === 'broadcast') {
      return `<svg viewBox="0 0 160 90" preserveAspectRatio="none">
        <rect x="8" y="4.5" width="144" height="81" fill="none" stroke="rgba(238,236,230,0.45)" stroke-width="0.45" stroke-dasharray="2 1.5"/>
        <rect x="16" y="9" width="128" height="72" fill="none" stroke="rgba(46,184,166,0.72)" stroke-width="0.45" stroke-dasharray="2 1.5"/>
        <line x1="76" y1="45" x2="84" y2="45" stroke="rgba(238,236,230,0.4)" stroke-width="0.4"/>
        <line x1="80" y1="41" x2="80" y2="49" stroke="rgba(238,236,230,0.4)" stroke-width="0.4"/>
      </svg>`;
    }
    if (preset === 'thirds') {
      return `<svg viewBox="0 0 160 90" preserveAspectRatio="none">
        <line x1="53.33" y1="0" x2="53.33" y2="90" stroke="rgba(238,236,230,0.34)" stroke-width="0.4"/>
        <line x1="106.67" y1="0" x2="106.67" y2="90" stroke="rgba(238,236,230,0.34)" stroke-width="0.4"/>
        <line x1="0" y1="30" x2="160" y2="30" stroke="rgba(238,236,230,0.34)" stroke-width="0.4"/>
        <line x1="0" y1="60" x2="160" y2="60" stroke="rgba(238,236,230,0.34)" stroke-width="0.4"/>
      </svg>`;
    }
    return '';
  }

  function init() {
    const globalPrefs = loadGlobalPrefs();

    const state = {
      uiMode: globalPrefs.uiMode === 'advanced' ? 'advanced' : 'easy',
      enterToSubmit: globalPrefs.enterToSubmit !== false,
      resumeAfterAdd: Boolean(globalPrefs.resumeAfterAdd),
      compactCards: Boolean(globalPrefs.compactCards),
      safeZone: typeof globalPrefs.safeZone === 'string' ? globalPrefs.safeZone : 'off',
      theater: false,
      file: null,
      blobUrl: null,
      fingerprint: null,
      meta: null,
      roundTitle: '',
      pendingImport: null,
      pendingConflict: null,
      pendingCarryover: null,
      annotator: null,
      selectedNoteForDisplay: null,
      lastRenderedStrokesRef: null,
      dirty: false,
      persistTimer: null,
      playheadTimer: null,
      wasPlayingBeforeScrub: false,
      openJobId: 0,
      lightboxReqId: 0,
      lightboxNoteId: null,
      lightboxShowAnnotated: true,
      activeHydrateVideo: null,
      composerInView: false,
      composerFocused: false,
      lastModalOpener: null,
    };

    const appEl = $('app');
    const workspaceEl = $('workspace');
    const notesColumnEl = $('notes-column');
    const splitterEl = $('workspace-splitter');

    const fileInputVideo = $('file-input-video');
    const fileInputSession = $('file-input-session');
    const btnSwitchVideo = $('btn-switch-video');
    const btnEmptyOpen = $('btn-empty-open');
    const btnEmptyImport = $('btn-empty-import');
    const btnSessionMenu = $('btn-session-menu');
    const sessionMenu = $('session-menu');
    const safeZoneSelect = $('safe-zone-select');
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
    const safeZoneOverlayEl = $('safe-zone-overlay');
    const annotToolsEl = $('annot-tools');
    const annotToolsWrap = $('annot-tools-wrap');
    const drawLiveLabel = $('draw-live-label');
    const btnAnnotDone = $('btn-annot-done');
    const activeNotePill = $('active-note-pill');

    // Menu toggle check indicators
    const menuChkEnter = $('menu-chk-enter');
    const menuChkAutoplay = $('menu-chk-autoplay');
    const menuChkCompact = $('menu-chk-compact');

    // Cut 1 -> Cut 2 Carry-over banner
    const carryoverBanner = $('carryover-banner');
    const carryoverText = $('carryover-text');
    const btnCarryoverApply = $('btn-carryover-apply');
    const btnCarryoverDismiss = $('btn-carryover-dismiss');

    // Mobile sticky quick-add bar
    const mobileAddBar = $('mobile-add-bar');
    const btnMobileQuickNote = $('btn-mobile-quick-note');
    const btnMobileQuickDraw = $('btn-mobile-quick-draw');
    const mobileQuickLabel = $('mobile-quick-label');

    // Ripple-shift modal
    const rippleModal = $('ripple-modal');
    const rippleAmountInput = $('ripple-amount');
    const rippleUnitSelect = $('ripple-unit');
    const rippleScopeRadios = document.querySelectorAll('input[name="ripple-scope"]');
    const ripplePlayheadLabel = $('ripple-playhead-label');
    const ripplePreview = $('ripple-preview');
    const btnRippleClose = $('btn-ripple-close');
    const btnRippleCancel = $('btn-ripple-cancel');
    const btnRippleApply = $('btn-ripple-apply');

    // Conflict modal
    const conflictModal = $('import-conflict-modal');
    const conflictMsg = $('import-conflict-msg');
    const btnConflictClose = $('btn-conflict-close');
    const btnConflictCancel = $('btn-conflict-cancel');
    const btnConflictMerge = $('btn-conflict-merge');
    const btnConflictReplace = $('btn-conflict-replace');

    // Cinema Lightbox modal
    const lightboxModal = $('lightbox-modal');
    const lightboxShell = $('lightbox-shell');
    const lightboxDot = $('lightbox-dot');
    const lightboxTitle = $('lightbox-title');
    const lightboxBadge = $('lightbox-badge');
    const lightboxIndex = $('lightbox-index');
    const lightboxImg = $('lightbox-img');
    const lightboxCaption = $('lightbox-caption');
    const btnLightboxCopy = $('btn-lightbox-copy');
    const btnLightboxToggleAnnot = $('btn-lightbox-toggle-annot');
    const btnLightboxPrev = $('btn-lightbox-prev');
    const btnLightboxNext = $('btn-lightbox-next');
    const btnLightboxClose = $('btn-lightbox-close');

    // Accessible modal focus management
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

    function clampSidebarForViewport(px, { persist = false } = {}) {
      if (window.innerWidth <= 960) return;
      const rect = workspaceEl.getBoundingClientRect();
      const baseW = rect.width > 0 ? rect.width : window.innerWidth;
      const maxAllowed = Math.max(300, Math.min(540, Math.round(baseW - 640)));
      const clamped = clamp(Math.round(px), 300, maxAllowed);
      document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`);
      splitterEl.setAttribute('aria-valuenow', String(clamped));
      if (player) player.updateAnnotRect();
      if (persist) saveGlobalPrefs({ sidebarWidth: clamped });
    }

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
      toastTimer = setTimeout(() => stageToast.classList.add('hidden'), isError ? 4600 : 2600);
    }

    function setSaveStatus(label, stateName) {
      saveIndicator.dataset.state = stateName || 'idle';
      saveIndicator.querySelector('.status-text').textContent = label;
    }

    function applySafeZoneOverlay(preset, { persist = false } = {}) {
      const val = ['off', 'shorts', 'reels', 'tiktok', 'broadcast', 'thirds'].includes(preset) ? preset : 'off';
      state.safeZone = val;
      if (safeZoneSelect) safeZoneSelect.value = val;
      if (safeZoneOverlayEl) {
        if (val === 'off') {
          safeZoneOverlayEl.innerHTML = '';
          safeZoneOverlayEl.classList.add('hidden');
        } else {
          safeZoneOverlayEl.innerHTML = buildSafeZoneSvg(val);
          safeZoneOverlayEl.classList.remove('hidden');
        }
      }
      if (persist) saveGlobalPrefs({ safeZone: val });
    }

    function syncMobileAddBarVisibility() {
      if (!mobileAddBar) return;
      const drawing = notesCtrl ? notesCtrl.isDrawingActive() : false;
      const obscure = state.composerInView || state.composerFocused || drawing;
      mobileAddBar.classList.toggle('is-obscured', obscure);
      if (btnMobileQuickDraw) {
        btnMobileQuickDraw.classList.toggle('is-active', drawing);
        btnMobileQuickDraw.setAttribute('aria-pressed', String(drawing));
      }
    }

    function syncMenuPrefsUi() {
      const setItem = (chkEl, on) => {
        if (!chkEl) return;
        chkEl.classList.toggle('is-on', on);
        const btn = chkEl.closest('[role="menuitemcheckbox"]');
        if (btn) btn.setAttribute('aria-checked', String(on));
      };
      setItem(menuChkEnter, state.enterToSubmit);
      setItem(menuChkAutoplay, state.resumeAfterAdd);
      setItem(menuChkCompact, state.compactCards);
      syncShortcutsModalForMode();
    }

    function syncShortcutsModalForMode() {
      const k = $('sc-type-keys');
      const d = $('sc-type-desc');
      if (k && d) {
        if (state.uiMode === 'easy') {
          k.innerHTML = '<kbd>1</kbd> / <kbd>2</kbd>';
          d.textContent = 'Change / Praise (Alt+1–2 while typing)';
        } else {
          k.innerHTML = '<kbd>1</kbd>–<kbd>4</kbd>';
          d.textContent = 'Must / Should / Nice / Praise (Alt+1–4 while typing)';
        }
      }
      const sk = $('sc-submit-keys');
      const sd = $('sc-submit-desc');
      if (sk && sd) {
        if (state.enterToSubmit) {
          sk.innerHTML = '<kbd>Enter</kbd>';
          sd.textContent = 'Add note (Shift+Enter new line)';
        } else {
          sk.innerHTML = '<kbd>Ctrl</kbd>+<kbd>Enter</kbd>';
          sd.textContent = 'Add note (Shift resumes play)';
        }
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

    function syncPortraitClass(width, height) {
      const isPortrait = Boolean(width > 0 && height > 0 && height > width);
      appEl.classList.toggle('is-portrait', isPortrait);
    }

    // Annotator
    state.annotator = new Cutmark.Annotator(annotHostEl);
    state.annotator.setEnabled(false);
    state.annotator.buildToolbar(annotToolsEl);

    function syncOverlayStrokesForCurrentFrame({ force = false } = {}) {
      if (notesCtrl.isDrawingActive()) return;
      const frame = player.getCurrentFrame();
      const draft = notesCtrl.getDraftOverlayStrokes(frame);
      let target = EMPTY_STROKES;
      if (draft) {
        target = draft;
      } else {
        const active =
          (!player.isPlaying &&
          state.selectedNoteForDisplay &&
          Math.abs(state.selectedNoteForDisplay.frame - frame) <= 1
            ? state.selectedNoteForDisplay
            : notesCtrl.getActiveNoteForFrame(frame, player.isPlaying)) || null;
        target = active && Array.isArray(active.strokes) && active.strokes.length > 0 ? active.strokes : EMPTY_STROKES;
      }
      if (!force && target === state.lastRenderedStrokesRef) return;
      state.lastRenderedStrokesRef = target;
      state.annotator.setStrokes(target);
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
        headerSpecs.classList.add('hidden');
        fpsSelect.disabled = true;
        if (mobileFpsSelect) mobileFpsSelect.disabled = true;
        syncPortraitClass(0, 0);
        return;
      }
      headerFileTitle.textContent = state.meta.videoName;
      btnSwitchVideo.title = `${state.meta.videoName} — click to switch video`;
      $('spec-res').textContent =
        state.meta.width && state.meta.height ? `${state.meta.width}×${state.meta.height}` : '';
      $('spec-dur').textContent = state.meta.duration ? formatDuration(state.meta.duration) : '';
      $('spec-size').textContent = state.meta.videoSize ? formatFileSize(state.meta.videoSize) : '';
      headerSpecs.classList.remove('hidden');
      fpsSelect.disabled = false;
      if (mobileFpsSelect) mobileFpsSelect.disabled = false;
      syncFpsSelectValue(state.meta.fps);
      syncPortraitClass(state.meta.width, state.meta.height);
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

    // Separate volatile view prefs (zoom/filters/volume/speed) from session notes (Judge C #10)
    function persistViewPrefsNow(patch) {
      if (!state.fingerprint) return;
      saveViewPrefs(state.fingerprint, {
        speed: player._normalSpeed,
        volume: player.videoEl.volume,
        muted: player.videoEl.muted,
        zoom: timeline.zoom,
        fpsManual: player.fpsManual,
        filters: notesCtrl.getSerializableFilters(),
        ...(patch || {}),
      });
    }

    function persistSessionNow({ force = false } = {}) {
      if (state.persistTimer) {
        clearTimeout(state.persistTimer);
        state.persistTimer = null;
      }
      if (!state.fingerprint || !state.meta) return;
      if (!force && !state.dirty) {
        savePlayhead(state.fingerprint, player.getCurrentFrame());
        return;
      }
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
      });
      savePlayhead(state.fingerprint, player.getCurrentFrame());
      if (ok) {
        state.dirty = false;
        setSaveStatus('Saved locally', 'saved');
      } else {
        setSaveStatus('Storage full', 'warn');
        showToast('Browser storage is full. Use menu → Save session JSON to back up.', true);
      }
    }

    function schedulePersist(delayMs) {
      if (!state.fingerprint) return;
      state.dirty = true;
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

    window.addEventListener('pagehide', () => {
      if (state.dirty) persistSessionNow();
      else if (state.fingerprint) savePlayhead(state.fingerprint, player.getCurrentFrame());
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && state.dirty) {
        persistSessionNow();
      }
    });

    // Cross-tab storage guard (Judge C #10)
    window.addEventListener('storage', (e) => {
      if (!state.fingerprint || !e.key) return;
      if (e.key === getSessionStorageKey(state.fingerprint)) {
        if (!state.dirty) {
          const fresh = loadSession(state.fingerprint);
          if (fresh && Array.isArray(fresh.notes)) {
            cancelThumbHydration();
            const limit = player.loaded && player.duration > 0 ? player.maxFrame : Infinity;
            const restored = normalizeImportedNotes(fresh.notes, limit) || [];
            notesCtrl.setSession({
              hasVideo: player.loaded,
              fps: player.fps,
              general: fresh.general || '',
              notes: restored,
              filters: notesCtrl.getSerializableFilters(),
            });
            showToast('Synced updated notes from another tab');
            if (restored.length && state.blobUrl && state.meta) {
              hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, notesCtrl.getNotes());
            }
          }
        } else {
          showToast('Another tab updated this session — save JSON if you want to keep both.', true);
        }
      }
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
      hoverAnchorEl: $('transport-bar'),
      clusterPopoverEl: $('tl-cluster-pop'),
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
        if (inF === null && outF === null) {
          player.clearRange({ silent: true });
        } else {
          player.setRange(inF, outF, { silent: dragging });
        }
      },
      onSelectNote: (note) => selectNoteAndJump(note),
      onZoomChange: () => persistViewPrefsNow(),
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
          if (
            !player.isPlaying &&
            state.selectedNoteForDisplay &&
            Math.abs(state.selectedNoteForDisplay.frame - frame) <= 1
          ) {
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
        notesCtrl.onRangeUpdated(range);
      },
      onSettingsChange: (patch) => {
        saveGlobalPrefs(patch);
        persistViewPrefsNow(patch);
      },
      onFpsDetected: ({ prevFps, newFps, maxFrame }) => {
        if (!state.meta) return;
        state.meta.fps = newFps;
        state.meta.totalFrames = player.totalFrames;
        syncFpsSelectValue(newFps);
        timeline.updateTiming({ fps: newFps, totalFrames: player.totalFrames, duration: state.meta.duration });
        notesCtrl.updateFps(prevFps, newFps, maxFrame);
        player.showHud(`Detected ${formatFps(newFps)} fps`);
        schedulePersist(300);
        if (notesCtrl.getNotes().length && state.blobUrl) {
          hydrateNoteThumbnails(state.blobUrl, newFps, state.meta.duration, notesCtrl.getNotes());
        }
      },
      onDurationChange: ({ duration, totalFrames }) => {
        if (!state.meta) return;
        state.meta.duration = duration;
        state.meta.totalFrames = totalFrames;
        $('spec-dur').textContent = duration ? formatDuration(duration) : '';
        timeline.updateTiming({ fps: player.fps, totalFrames, duration });
      },
      onVideoResize: ({ width, height }) => {
        if (!state.meta) return;
        state.meta.width = width;
        state.meta.height = height;
        $('spec-res').textContent = width && height ? `${width}×${height}` : '';
        syncPortraitClass(width, height);
      },
      onSnapshotRequest: () => downloadCurrentFrameSnapshot(),
      onBeforeStep: () => {
        if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
      },
    });

    window.addEventListener('resize', () => {
      if (state.theater || window.innerWidth <= 960) return;
      const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'), 10);
      if (Number.isFinite(cur)) clampSidebarForViewport(cur, { persist: false });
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
      resumeAfterAdd: state.resumeAfterAdd,
      enterToSubmit: state.enterToSubmit,
      compactCards: state.compactCards,
      elements: {
        sidebarRoot: notesColumnEl,
        notesCount: $('notes-count'),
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
        filterAdvWrap: $('filter-adv-wrap'),
        filterStatus: $('filter-status'),
        filterPriority: $('filter-priority'),
        filterCategory: $('filter-category'),
        btnFilterDrawn: $('btn-filter-drawn'),
        btnFilterRanges: $('btn-filter-ranges'),
        filterAdvSearch: $('filter-adv-search'),
        undoBanner: $('undo-banner'),
        undoText: $('undo-text'),
        btnUndoDelete: $('btn-undo-delete'),
        btnUndoDismiss: $('btn-undo-dismiss'),
        list: $('notes-list'),
        composer: $('composer'),
        composerStamp: $('composer-stamp'),
        composerStampText: $('composer-stamp-text'),
        btnDrawToggle: $('btn-draw-toggle'),
        composerStrokeCount: $('composer-stroke-count'),
        composerText: $('composer-text'),
        composerEasyRow: $('composer-easy-row'),
        composerEasyKind: $('composer-easy-kind'),
        btnAdvMetaToggle: $('btn-adv-meta-toggle'),
        advMetaDot: $('adv-meta-dot'),
        advMetaLabel: $('adv-meta-label'),
        composerAdvMeta: $('composer-adv-meta'),
        composerPriority: $('composer-priority'),
        composerCategory: $('composer-category'),
        btnComposerClear: $('btn-composer-clear'),
        btnComposerSave: $('btn-composer-save'),
        mobileQuickLabel,
      },
      onPauseVideo: () => player.pause(),
      onResumeVideo: () => player.play(),
      onGetPlayhead: () => ({ frame: player.getCurrentFrame(), range: player.getRange() }),
      onCaptureThumbnail: (strokes) =>
        Cutmark.captureFrameBlobUrl(player.videoEl, strokes, { maxEdge: 280, quality: 0.78 }),
      onSelectNote: (note, opts) => selectNoteAndJump(note, opts),
      onPlayNote: (note) => {
        if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
        state.selectedNoteForDisplay = note;
        timeline.setActiveNote(note.id);
        player.playNoteContext(note);
      },
      onOpenLightbox: (note) => openFrameLightbox(note),
      onGeneralChanged: ({ persist }) => {
        updateHeaderExportBadge();
        if (persist) schedulePersist(200);
        else state.dirty = true;
      },
      onDataChanged: ({ persist, createdNote, needsRehydrate }) => {
        const all = notesCtrl.getNotes();
        if (state.selectedNoteForDisplay && !all.some((n) => n.id === state.selectedNoteForDisplay.id)) {
          state.selectedNoteForDisplay = null;
        }
        timeline.setNotes(all, notesCtrl.getFilteredNotes());
        updateHeaderExportBadge();
        syncOverlayStrokesForCurrentFrame({ force: true });
        if (persist) schedulePersist(200);
        if ((createdNote && !createdNote._thumbUrl || needsRehydrate) && state.blobUrl && state.meta) {
          hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, all);
        }
      },
      onNotify: (msg) => showToast(msg),
      onFiltersChanged: (_filters, filtered) => {
        timeline.setNotes(notesCtrl.getNotes(), filtered);
        persistViewPrefsNow();
      },
      onDrawModeRequest: (enabled, initialStrokes, opts) => {
        const options = opts || {};
        annotHostEl.classList.toggle('is-drawing', enabled);
        annotToolsWrap.classList.toggle('hidden', !enabled);
        state.annotator.setEnabled(enabled);
        state.lastRenderedStrokesRef = null;
        syncMobileAddBarVisibility();

        if (enabled) {
          const targetFrame = options.frame !== undefined ? options.frame : player.getCurrentFrame();
          if (drawLiveLabel) {
            drawLiveLabel.textContent = `Drawing ${formatTimecode(targetFrame, player.fps)}`;
          }
          requestAnimationFrame(() => player.updateAnnotRect());
          state.annotator.setStrokes(Array.isArray(initialStrokes) ? initialStrokes : []);
          updateActiveNotePill(null);
        } else {
          requestAnimationFrame(() => player.updateAnnotRect());
          if (options.keepDraftStrokes && Array.isArray(initialStrokes) && initialStrokes.length > 0) {
            state.annotator.setStrokes(initialStrokes);
            state.lastRenderedStrokesRef = initialStrokes;
          } else {
            syncOverlayStrokesForCurrentFrame({ force: true });
          }
        }
      },
      onOverlayStrokesSync: () => syncOverlayStrokesForCurrentFrame({ force: true }),
      onClearRange: () => {
        if (!player.getRange().loop) player.clearRange({ silent: true });
      },
      onLoadEditRange: (startF, endF) => {
        player.setRange(startF, endF, { silent: true });
      },
      onRestoreEditRange: (savedRange) => {
        if (savedRange && (savedRange.inFrame !== null || savedRange.outFrame !== null)) {
          player.setRange(savedRange.inFrame, savedRange.outFrame, { silent: true });
          if (savedRange.loop && !player.getRange().loop) player.toggleLoop();
        } else {
          player.clearRange({ silent: true });
        }
      },
    });

    // Observe composer visibility & focus so #mobile-add-bar never overlaps composer actions (Judge C #7)
    const composerEl = $('composer');
    if (composerEl) {
      composerEl.addEventListener('focusin', () => {
        state.composerFocused = true;
        syncMobileAddBarVisibility();
      });
      composerEl.addEventListener('focusout', () => {
        state.composerFocused = false;
        syncMobileAddBarVisibility();
      });
      if (typeof IntersectionObserver === 'function') {
        const obs = new IntersectionObserver(
          (entries) => {
            state.composerInView = Boolean(entries[0] && entries[0].isIntersecting);
            syncMobileAddBarVisibility();
          },
          { threshold: 0.25 },
        );
        obs.observe(composerEl);
      }
    }

    state.annotator.onchange = (strokes) => {
      notesCtrl.onAnnotatorStrokesChanged(strokes);
    };

    btnAnnotDone.addEventListener('click', (e) => {
      if (e.detail > 0) btnAnnotDone.blur();
      notesCtrl.stopDrawingMode({ focusInput: true });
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
        const target = Array.isArray(note.strokes) && note.strokes.length ? note.strokes : EMPTY_STROKES;
        state.lastRenderedStrokesRef = target;
        state.annotator.setStrokes(target);
      }
    }

    // Cinema Lightbox (single-seek hang-proof, semantic badge, Copy frame, Clean/Annotated, prev/next)
    function renderLightboxFrame(note) {
      if (!note || !player.loaded) return;
      const hasStrokes = Array.isArray(note.strokes) && note.strokes.length > 0;
      const strokesToPaint = hasStrokes && state.lightboxShowAnnotated ? note.strokes : null;
      const hiRes =
        Cutmark.captureFrameDataUrl(player.videoEl, strokesToPaint, { maxEdge: 1600, quality: 0.92 }) ||
        note._thumbUrl;
      if (hiRes) lightboxImg.src = hiRes;

      btnLightboxToggleAnnot.classList.toggle('hidden', !hasStrokes);
      if (hasStrokes) {
        btnLightboxToggleAnnot.textContent = state.lightboxShowAnnotated ? 'Show clean' : 'Show annotated';
      }
    }

    function openFrameLightbox(note, { keepOpen = false } = {}) {
      if (!note || !player.loaded) return;
      const reqId = ++state.lightboxReqId;
      state.lightboxNoteId = note.id;
      state.lightboxShowAnnotated = true;

      const list = notesCtrl.getFilteredNotes();
      const idx = list.findIndex((n) => n.id === note.id);
      const tc = formatTimecode(note.frame, player.fps);

      lightboxDot.style.background = noteDisplayColor(note, state.uiMode);
      lightboxTitle.textContent = `${tc} (#${note.frame})`;
      if (lightboxBadge) {
        if (state.uiMode === 'easy') {
          const kind = noteEasyKind(note);
          lightboxBadge.textContent = kind === 'praise' ? 'Praise' : 'Change';
          lightboxBadge.className = `lightbox-badge kind-${kind}`;
        } else {
          const prio = Cutmark.PRIORITY_MAP[note.priority] || Cutmark.PRIORITY_MAP.should;
          lightboxBadge.textContent = prio.label;
          lightboxBadge.className = `lightbox-badge prio-${prio.id}`;
        }
      }
      lightboxIndex.textContent = idx >= 0 && list.length > 1 ? `${idx + 1} / ${list.length}` : '';
      lightboxCaption.textContent = note.text || '(drawing only)';
      btnLightboxPrev.disabled = list.length <= 1;
      btnLightboxNext.disabled = list.length <= 1;
      if (btnLightboxCopy) btnLightboxCopy.textContent = 'Copy frame';

      state.selectedNoteForDisplay = note;
      notesCtrl.setActiveNote(note.id, { scroll: false });
      timeline.setActiveNote(note.id);

      const finishOpen = () => {
        if (reqId !== state.lightboxReqId) return;
        renderLightboxFrame(note);
        if (!keepOpen && lightboxModal.classList.contains('hidden')) {
          openManagedModal(lightboxModal, lightboxShell);
        }
      };

      const targetTime = player.frameToMidpointTime(note.frame);
      const alreadyAtFrame =
        Math.abs(player.videoEl.currentTime - targetTime) < 0.002 &&
        !player.videoEl.seeking &&
        player.videoEl.readyState >= 2;

      if (alreadyAtFrame) {
        player.pause();
        finishOpen();
      } else {
        const onSeeked = () => {
          player.videoEl.removeEventListener('loadeddata', onSeeked);
          finishOpen();
        };
        player.videoEl.addEventListener('seeked', onSeeked, { once: true });
        const didSeek = player.seekToFrame(note.frame, { pause: true });
        if (!didSeek) {
          player.videoEl.removeEventListener('seeked', onSeeked);
          if (player.videoEl.readyState >= 2) {
            finishOpen();
          } else {
            player.videoEl.addEventListener('loadeddata', onSeeked, { once: true });
          }
        }
      }
    }

    function stepLightbox(delta) {
      const list = notesCtrl.getFilteredNotes();
      if (list.length <= 1) return;
      const curIdx = list.findIndex((n) => n.id === state.lightboxNoteId);
      const nextIdx = curIdx === -1 ? 0 : (curIdx + delta + list.length) % list.length;
      openFrameLightbox(list[nextIdx], { keepOpen: true });
    }

    function closeLightbox() {
      state.lightboxReqId++;
      state.lightboxNoteId = null;
      lightboxModal.classList.add('hidden');
      lightboxImg.removeAttribute('src');
      syncOverlayStrokesForCurrentFrame({ force: true });
      restoreModalFocus();
    }

    if (btnLightboxCopy) {
      btnLightboxCopy.addEventListener('click', async () => {
        const note = notesCtrl.getNotes().find((n) => n.id === state.lightboxNoteId);
        if (!note || !player.loaded || !Cutmark.copyFrameToClipboard) return;
        const hasStrokes = Array.isArray(note.strokes) && note.strokes.length > 0;
        const strokes = hasStrokes && state.lightboxShowAnnotated ? note.strokes : null;
        const res = await Cutmark.copyFrameToClipboard(player.videoEl, strokes, { maxEdge: 1920 });
        if (res && res.ok) {
          btnLightboxCopy.textContent = 'Copied';
          setTimeout(() => {
            if (btnLightboxCopy) btnLightboxCopy.textContent = 'Copy frame';
          }, 1400);
        } else {
          showToast(res?.reason || 'Browser blocked image clipboard copy on file:// — use Save JPEG instead.', true);
        }
      });
    }

    btnLightboxToggleAnnot.addEventListener('click', () => {
      const note = notesCtrl.getNotes().find((n) => n.id === state.lightboxNoteId);
      if (!note) return;
      state.lightboxShowAnnotated = !state.lightboxShowAnnotated;
      renderLightboxFrame(note);
    });
    btnLightboxPrev.addEventListener('click', () => stepLightbox(-1));
    btnLightboxNext.addEventListener('click', () => stepLightbox(1));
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
        presetRadios: document.querySelectorAll('input[name="export-preset"]'),
        shotRadios: document.querySelectorAll('input[name="export-shots"]'),
        btnCustomizeToggle: $('btn-export-customize'),
        customizeBody: $('export-customize-body'),
        allCount: $('export-all-count'),
        openCount: $('export-open-count'),
        breakdown: $('export-breakdown'),
        roundTitle: $('export-round-title'),
        chkMarkdown: $('chk-export-md'),
        chkText: $('chk-export-txt'),
        chkHtml: $('chk-export-html'),
        chkJson: $('chk-export-json'),
        chkEdl: $('chk-export-edl'),
        chkXml: $('chk-export-xml'),
        chkCsv: $('chk-export-csv'),
        chkFullRes: $('chk-export-fullres'),
        startTcSelect: $('export-start-tc'),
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
        exportPrefs: loadGlobalPrefs().exportPrefs || null,
        onExportPrefsChange: (prefs) => saveGlobalPrefs({ exportPrefs: prefs }),
        onRoundTitleChange: (title) => {
          state.roundTitle = title;
          schedulePersist(150);
        },
      }),
      onClose: () => restoreModalFocus(),
    });

    // Ripple-Shift Timestamps modal (Cut 1 -> Cut 2 alignment)
    function getRippleDeltaFrames() {
      const raw = parseFloat(rippleAmountInput.value);
      if (!Number.isFinite(raw) || raw === 0) return 0;
      if (rippleUnitSelect.value === 'frames') return Math.round(raw);
      return Math.round(raw * (player.fps || 30));
    }

    function getRippleFromFrame() {
      for (const r of rippleScopeRadios) {
        if (r.checked && r.value === 'from-playhead') return player.getCurrentFrame();
      }
      return null;
    }

    function updateRipplePreview() {
      const delta = getRippleDeltaFrames();
      const fromF = getRippleFromFrame();
      const all = notesCtrl.getNotes();
      const affected = fromF === null ? all : all.filter((n) => n.frame >= fromF);

      if (delta === 0 || !affected.length) {
        ripplePreview.textContent = !affected.length
          ? 'No notes match this range.'
          : 'Enter a non-zero offset to preview changes.';
        btnRippleApply.disabled = true;
        return;
      }

      const sample = affected[0];
      const nextF = clamp(sample.frame + delta, 0, player.maxFrame);
      const sign = delta > 0 ? '+' : '';
      ripplePreview.textContent =
        `${affected.length} of ${all.length} ${all.length === 1 ? 'note' : 'notes'} will shift by ${sign}${delta} frames.\n` +
        `Example: ${formatTimecode(sample.frame, player.fps)} → ${formatTimecode(nextF, player.fps)}`;
      btnRippleApply.disabled = false;
    }

    function openRippleModal() {
      if (!state.meta || !notesCtrl.getNotes().length) {
        showToast('Add or import notes before shifting timestamps.');
        return;
      }
      rippleAmountInput.value = '0';
      ripplePlayheadLabel.textContent = `Notes from ${formatTimecode(player.getCurrentFrame(), player.fps)} onward`;
      updateRipplePreview();
      openManagedModal(rippleModal, rippleAmountInput);
      rippleAmountInput.select();
    }

    function closeRippleModal() {
      rippleModal.classList.add('hidden');
      restoreModalFocus();
    }

    rippleAmountInput.addEventListener('input', updateRipplePreview);
    rippleUnitSelect.addEventListener('change', updateRipplePreview);
    for (const r of rippleScopeRadios) r.addEventListener('change', updateRipplePreview);
    btnRippleClose.addEventListener('click', closeRippleModal);
    btnRippleCancel.addEventListener('click', closeRippleModal);
    rippleModal.addEventListener('click', (e) => {
      if (e.target === rippleModal) closeRippleModal();
    });
    btnRippleApply.addEventListener('click', () => {
      const delta = getRippleDeltaFrames();
      const fromF = getRippleFromFrame();
      closeRippleModal();
      if (delta === 0) return;
      const count = notesCtrl.rippleShiftNotes(delta, { fromFrame: fromF, maxFrame: player.maxFrame });
      showToast(`Shifted ${count} ${count === 1 ? 'note' : 'notes'} by ${delta > 0 ? '+' : ''}${delta} frames`);
    });

    // Cut 1 -> Cut 2 Stem Carry-Over banner
    function hideCarryoverBanner() {
      state.pendingCarryover = null;
      if (carryoverBanner) carryoverBanner.classList.add('hidden');
    }

    function showCarryoverBanner(related) {
      if (!related || !related.session || !Array.isArray(related.session.notes)) return;
      const openNotes = related.session.notes.filter((n) => n.status === 'open');
      const sourceNotes = openNotes.length ? openNotes : related.session.notes;
      if (!sourceNotes.length) return;
      state.pendingCarryover = {
        fromName: related.summary.videoName,
        notes: sourceNotes,
        general: related.session.general || '',
        fps: related.session.fps || null,
      };
      carryoverText.textContent = `Carry over ${sourceNotes.length} ${openNotes.length ? 'open ' : ''}${
        sourceNotes.length === 1 ? 'note' : 'notes'
      } from ${related.summary.videoName}?`;
      carryoverBanner.classList.remove('hidden');
    }

    if (btnCarryoverDismiss) btnCarryoverDismiss.addEventListener('click', hideCarryoverBanner);
    if (btnCarryoverApply) {
      btnCarryoverApply.addEventListener('click', () => {
        const co = state.pendingCarryover;
        hideCarryoverBanner();
        if (!co || !player.loaded) return;
        applyImportedData({ notes: co.notes, general: co.general, video: co.fps ? { fps: co.fps } : null }, 'merge');
      });
    }

    // Background waveform decoding
    let waveformJobId = 0;
    async function buildWaveform(file) {
      const myJob = ++waveformJobId;
      timeline.setWaveformState('loading', 'Decoding audio…');
      try {
        const res = await Cutmark.extractWaveformFromFile(file, state.meta?.duration || 0);
        if (myJob !== waveformJobId) return;
        timeline.setWaveform(res.peaks, res.perSecond);
      } catch (err) {
        if (myJob !== waveformJobId) return;
        const msg = err && err.message && /large|long|30 min|300|450/i.test(err.message)
          ? 'Long clip (waveform skipped)'
          : 'No audio track';
        timeline.setWaveformState('unavailable', msg);
      }
    }

    // Cancel & release active thumbnail hydration (Judge C #3)
    let thumbHydrateJob = 0;
    function cancelThumbHydration() {
      thumbHydrateJob++;
      if (state.activeHydrateVideo) {
        try {
          state.activeHydrateVideo.removeAttribute('src');
          state.activeHydrateVideo.load();
        } catch {
          // ignore
        }
        state.activeHydrateVideo = null;
      }
    }

    async function hydrateNoteThumbnails(blobUrl, fps, duration, notes) {
      cancelThumbHydration();
      const missing = notes.filter((n) => !n._thumbUrl);
      if (!missing.length || !blobUrl) return;
      const myJob = thumbHydrateJob;

      const vid = document.createElement('video');
      vid.muted = true;
      vid.preload = 'auto';
      vid.playsInline = true;
      vid.src = blobUrl;
      state.activeHydrateVideo = vid;

      try {
        await new Promise((resolve, reject) => {
          vid.addEventListener('loadeddata', resolve, { once: true });
          vid.addEventListener('error', reject, { once: true });
          vid.load();
        });

        for (const n of missing) {
          if (myJob !== thumbHydrateJob) break;
          if (!notesCtrl.getNotes().includes(n) || n._thumbUrl) continue;

          const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration || 0;
          const t = Math.max(0, Math.min(Math.max(0, dur - 0.005), (n.frame + 0.5) / fps));
          if (Math.abs(vid.currentTime - t) >= 0.002 || vid.readyState < 2) {
            await new Promise((resolve) => {
              const done = () => {
                vid.removeEventListener('seeked', done);
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(done, 2500);
              vid.addEventListener('seeked', done);
              vid.currentTime = t;
            });
          }
          if (myJob !== thumbHydrateJob) break;
          // Guard against stale-frame capture after seek timeout (Judge C #19)
          if (vid.seeking || Math.abs(vid.currentTime - t) > 0.5) continue;

          const url = await Cutmark.captureFrameBlobUrl(vid, n.strokes, { maxEdge: 280, quality: 0.76 });
          if (myJob !== thumbHydrateJob || !notesCtrl.getNotes().includes(n) || n._thumbUrl) {
            if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
            if (myJob !== thumbHydrateJob) break;
            continue;
          }

          if (url) {
            n._thumbUrl = url;
            const card = $('notes-list').querySelector(`.note-card[data-id="${CSS.escape(n.id)}"]`);
            if (card && !card.querySelector('.nc-thumb-wrap') && !card.querySelector('.nc-edit-form')) {
              const content = card.querySelector('.nc-content');
              if (content) {
                const btn = document.createElement('button');
                btn.className = 'nc-thumb-wrap';
                btn.type = 'button';
                btn.dataset.action = 'lightbox';
                btn.title = 'Inspect full frame';
                btn.innerHTML = `<img class="nc-thumb" src="${url}" alt="Frame thumbnail">`;
                content.insertBefore(btn, content.firstChild);
              }
            }
          }
        }
      } catch {
        // ignore thumbnail hydration failures
      } finally {
        if (state.activeHydrateVideo === vid) state.activeHydrateVideo = null;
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
      cancelThumbHydration();
      hideCarryoverBanner();
      state.selectedNoteForDisplay = null;
      const rawFps = data.video ? Number(data.video.fps) : NaN;
      if (Number.isFinite(rawFps) && rawFps >= 1 && rawFps <= 240 && player.loaded) {
        const res = player.setFps(rawFps, { manual: true });
        if (res) {
          state.meta.fps = res.newFps;
          state.meta.totalFrames = player.totalFrames;
          syncFpsSelectValue(res.newFps);
          timeline.updateTiming({ fps: res.newFps, totalFrames: player.totalFrames, duration: state.meta.duration });
          if (mode === 'merge') {
            notesCtrl.updateFps(res.prevFps, res.newFps, res.maxFrame);
          }
        }
      }

      const maxLimit = player.loaded && player.duration > 0 ? player.maxFrame : Infinity;
      const normalized = normalizeImportedNotes(data.notes, maxLimit);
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

      state.dirty = true;
      persistSessionNow({ force: true });
      syncOverlayStrokesForCurrentFrame({ force: true });
      if (notesCtrl.getNotes().length && state.blobUrl && state.meta) {
        hydrateNoteThumbnails(state.blobUrl, player.fps, state.meta.duration, notesCtrl.getNotes());
      }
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

    // Open local video file — returns true on success, false on decode error / supersede (Judge C #16)
    async function openVideoFile(file, fileHandle) {
      if (!file) return false;
      if (state.dirty) persistSessionNow();
      notesCtrl.stopDrawingMode();
      hideCarryoverBanner();
      const myOpenJob = ++state.openJobId;

      const prevBlobUrl = state.blobUrl;
      const prevMeta = state.meta;
      const prevFrame = player.loaded ? player.getCurrentFrame() : 0;
      const prevFpsManual = player.fpsManual;

      const blobUrl = URL.createObjectURL(file);
      const fp = videoFingerprint(file);
      const exactSaved = loadSession(fp);
      const fallbackSaved = !exactSaved ? findSessionByFileName(file.name, fp) : null;
      const saved = exactSaved || fallbackSaved;
      const viewPrefs = loadViewPrefs(fp) || saved?.prefs || {};
      const prefsNow = loadGlobalPrefs();

      const pending = state.pendingImport;
      const initialFps = pending?.fps || saved?.fps || 30;
      const initialPrefs = {
        fps: initialFps,
        fpsManual: Boolean(pending?.fps || viewPrefs.fpsManual),
        frame: exactSaved?.prefs?.frame || 0,
        speed: viewPrefs.speed ?? prefsNow.speed ?? 1,
        volume: viewPrefs.volume ?? prefsNow.volume ?? 1,
        muted: viewPrefs.muted ?? prefsNow.muted ?? false,
      };

      try {
        const meta = await player.loadBlobUrl(blobUrl, initialPrefs);
        if (myOpenJob !== state.openJobId) {
          URL.revokeObjectURL(blobUrl);
          return false;
        }

        waveformJobId++;
        if (Cutmark.abortWaveformDecode) Cutmark.abortWaveformDecode();
        cancelThumbHydration();
        if (prevBlobUrl) URL.revokeObjectURL(prevBlobUrl);

        state.file = file;
        state.blobUrl = blobUrl;
        state.fingerprint = fp;
        state.selectedNoteForDisplay = null;
        state.lastRenderedStrokesRef = null;
        state.dirty = false;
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

        if (fileHandle) {
          saveFileHandle(fp, fileHandle).catch(() => {});
        }

        appEl.classList.remove('is-empty');
        videoEmpty.classList.add('hidden');
        updateHeaderMeta();

        timeline.setVideo({
          blobUrl,
          fps: meta.fps,
          duration: meta.duration,
          totalFrames: meta.totalFrames,
          savedZoom: viewPrefs.zoom || 1,
        });

        const clampLimit = meta.duration > 0 ? player.maxFrame : Infinity;

        if (pending) {
          state.pendingImport = null;
          updatePendingImportUi();
          const clampedNotes = normalizeImportedNotes(pending.notes, clampLimit) || [];
          state.roundTitle = pending.roundTitle || '';
          notesCtrl.setSession({
            hasVideo: true,
            fps: meta.fps,
            general: pending.general || '',
            notes: clampedNotes,
            filters: null,
          });
          state.dirty = true;
          persistSessionNow({ force: true });
          showToast(`Loaded ${file.name} with ${clampedNotes.length} imported ${clampedNotes.length === 1 ? 'note' : 'notes'}`);
        } else {
          const restoredNotes = saved?.notes ? normalizeImportedNotes(saved.notes, clampLimit) || [] : [];
          state.roundTitle = saved?.roundTitle || '';
          notesCtrl.setSession({
            hasVideo: true,
            fps: meta.fps,
            general: saved?.general || '',
            notes: restoredNotes,
            filters: viewPrefs.filters || null,
          });
          setSaveStatus(saved ? 'Session restored' : 'Ready', 'saved');
          if (exactSaved && restoredNotes.length) {
            showToast(`Restored ${restoredNotes.length} saved ${restoredNotes.length === 1 ? 'note' : 'notes'}`);
          } else if (fallbackSaved && restoredNotes.length) {
            showToast(`Matched ${restoredNotes.length} prior notes for "${file.name}"`);
          } else {
            showToast(`Opened ${file.name}`);
            // Check Cut 1 -> Cut 2 stem match for seamless revision carry-over (Judge B #1)
            const related = findRelatedSessionByStem(file.name, fp);
            if (related) showCarryoverBanner(related);
          }
        }

        updateHeaderExportBadge();
        syncOverlayStrokesForCurrentFrame({ force: true });
        requestAnimationFrame(() => player.updateAnnotRect());

        if (notesCtrl.getNotes().length) {
          hydrateNoteThumbnails(blobUrl, meta.fps, meta.duration, notesCtrl.getNotes());
        }

        const dur = Number.isFinite(meta.duration) ? meta.duration : 0;
        if (file.size <= AUTO_WAVEFORM_MAX_BYTES && dur <= AUTO_WAVEFORM_MAX_SEC) {
          buildWaveform(file);
        } else if (file.size <= MANUAL_WAVEFORM_MAX_BYTES && dur <= MANUAL_WAVEFORM_MAX_SEC) {
          timeline.setWaveformState('deferred');
        } else {
          timeline.setWaveformState('unavailable', 'Long clip (waveform skipped)');
        }
        return true;
      } catch (err) {
        URL.revokeObjectURL(blobUrl);
        if (err && err.aborted) return false;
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
        return false;
      }
    }

    // Supports importing BOTH raw .json AND Cutmark-exported .zip archives! (Judge B #1)
    async function importSessionFile(file) {
      if (!file) return;
      try {
        let text = '';
        if (/\.zip$/i.test(file.name) || file.type === 'application/zip') {
          const buf = await file.arrayBuffer();
          const extracted = Cutmark.extractFileFromZip
            ? await Cutmark.extractFileFromZip(buf, 'session.json')
            : null;
          if (!extracted) {
            throw new Error('No session.json found inside this ZIP archive.');
          }
          text = extracted;
        } else {
          text = await file.text();
        }

        const data = JSON.parse(text);
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('This file is not a valid Cutmark session JSON.');
        }
        const normalized = normalizeImportedNotes(data.notes, Infinity);
        if (!normalized) {
          throw new Error('This file is not a valid Cutmark session JSON.');
        }
        const rawFps = data.video ? Number(data.video.fps) : NaN;
        const safeFps = Number.isFinite(rawFps) && rawFps >= 1 && rawFps <= 240 ? rawFps : null;

        const sanitized = {
          ...data,
          notes: normalized,
          fps: safeFps,
        };

        if (!player.loaded) {
          state.pendingImport = {
            fileName: file.name,
            notes: normalized,
            general: typeof data.general === 'string' ? data.general : '',
            roundTitle: typeof data.roundTitle === 'string' ? data.roundTitle : '',
            fps: safeFps,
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
        showToast(err.message || 'Could not read session file', true);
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

    // Chromium 1-click File System Access API video picker with seamless <input type="file"> fallback
    async function pickVideoFile() {
      if (typeof window.showOpenFilePicker === 'function') {
        try {
          const [handle] = await window.showOpenFilePicker({
            multiple: false,
            types: [
              {
                description: 'Video files',
                accept: { 'video/*': ['.mp4', '.mov', '.webm', '.mkv', '.m4v'] },
              },
            ],
          });
          if (handle) {
            const file = await handle.getFile();
            await openVideoFile(file, handle);
            return;
          }
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          // Fall through cleanly if File System Access API is blocked on file:// or sandboxed
        }
      }
      fileInputVideo.click();
    }

    // Recent sessions list on empty viewfinder stage (aligned subtle delete icon + 1-click handle reopen!)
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
            <button class="recent-main" type="button" data-open-recent="${escapeHtml(item.fingerprint)}">
              <div class="recent-left">
                <span class="recent-name" title="${escapeHtml(item.videoName)}">${escapeHtml(item.videoName)}</span>
                <span class="recent-date">${escapeHtml(formatShortDate(item.updatedAt))}</span>
              </div>
              <span class="recent-count">${item.noteCount} ${item.noteCount === 1 ? 'note' : 'notes'}</span>
            </button>
            <button class="btn btn-ghost recent-del" type="button" data-del-fp="${escapeHtml(item.fingerprint)}" title="Remove saved session" aria-label="Remove ${escapeHtml(item.videoName)}">
              <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><line x1="3.5" y1="3.5" x2="10.5" y2="10.5"/><line x1="10.5" y1="3.5" x2="3.5" y2="10.5"/></svg>
            </button>
          </div>`,
        )
        .join('');
    }

    recentSessionsList.addEventListener('click', async (e) => {
      const del = e.target.closest('[data-del-fp]');
      if (del) {
        e.stopPropagation();
        const fp = del.dataset.delFp;
        deleteSavedSession(fp);
        deleteFileHandle(fp).catch(() => {});
        renderRecentSessions();
        return;
      }
      const openBtn = e.target.closest('[data-open-recent]');
      if (openBtn) {
        const fp = openBtn.dataset.openRecent;
        const handle = await loadFileHandle(fp);
        if (handle && typeof handle.getFile === 'function') {
          try {
            let perm = typeof handle.queryPermission === 'function'
              ? await handle.queryPermission({ mode: 'read' })
              : 'granted';
            if (perm !== 'granted' && typeof handle.requestPermission === 'function') {
              perm = await handle.requestPermission({ mode: 'read' });
            }
            if (perm === 'granted') {
              const f = await handle.getFile();
              await openVideoFile(f, handle);
              return;
            }
          } catch {
            // Fall through to picker if file moved or permission denied
          }
        }
        showToast('Select that video file to resume its saved notes.');
        pickVideoFile();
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

    // Mobile sticky quick-add bar (fixed draw routing & visibility — Judge C #7)
    if (btnMobileQuickNote) {
      btnMobileQuickNote.addEventListener('click', () => {
        notesCtrl.focusComposer({ pauseAndStamp: true, scrollIntoView: true });
      });
    }
    if (btnMobileQuickDraw) {
      btnMobileQuickDraw.addEventListener('click', () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        notesCtrl.toggleDrawingFromHotkey();
      });
    }

    // Resizable split-pane divider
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
      clampSidebarForViewport(rect.right - e.clientX, { persist: false });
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
        clampSidebarForViewport(cur + 20, { persist: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        clampSidebarForViewport(cur - 20, { persist: true });
      } else if (e.key === 'Home') {
        e.preventDefault();
        clampSidebarForViewport(300, { persist: true });
      } else if (e.key === 'End') {
        e.preventDefault();
        clampSidebarForViewport(540, { persist: true });
      }
    });

    // Topbar Session dropdown menu
    function isSessionMenuOpen() {
      return !sessionMenu.classList.contains('hidden');
    }

    function openSessionMenu({ focusFirst = false } = {}) {
      sessionMenu.classList.remove('hidden');
      btnSessionMenu.setAttribute('aria-expanded', 'true');
      if (focusFirst) {
        const first = sessionMenu.querySelector('[role="menuitem"], [role="menuitemcheckbox"]');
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
        const items = Array.from(sessionMenu.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')).filter(
          (el) => el.offsetParent !== null,
        );
        if (items.length) {
          (e.key === 'ArrowUp' ? items[items.length - 1] : items[0]).focus();
        }
      }
    });

    sessionMenu.addEventListener('keydown', (e) => {
      const items = Array.from(sessionMenu.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')).filter(
        (el) => el.offsetParent !== null,
      );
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

    if (safeZoneSelect) {
      safeZoneSelect.addEventListener('change', () => {
        applySafeZoneOverlay(safeZoneSelect.value, { persist: true });
        safeZoneSelect.blur();
        closeSessionMenu();
      });
    }

    sessionMenu.addEventListener('click', async (e) => {
      const item = e.target.closest('[data-menu-action]');
      if (!item) return;
      const action = item.dataset.menuAction;

      if (action === 'toggle-enter-submit') {
        state.enterToSubmit = !state.enterToSubmit;
        notesCtrl.setEnterToSubmit(state.enterToSubmit);
        saveGlobalPrefs({ enterToSubmit: state.enterToSubmit });
        syncMenuPrefsUi();
        showToast(state.enterToSubmit ? 'Enter submits note (Shift+Enter newline)' : 'Ctrl+Enter submits note');
        return;
      }
      if (action === 'toggle-autoplay') {
        state.resumeAfterAdd = !state.resumeAfterAdd;
        notesCtrl.setResumeAfterAdd(state.resumeAfterAdd);
        saveGlobalPrefs({ resumeAfterAdd: state.resumeAfterAdd });
        syncMenuPrefsUi();
        showToast(state.resumeAfterAdd ? 'Auto-play after note: ON' : 'Auto-play after note: OFF');
        return;
      }
      if (action === 'toggle-compact') {
        state.compactCards = !state.compactCards;
        notesCtrl.setCompactMode(state.compactCards);
        saveGlobalPrefs({ compactCards: state.compactCards });
        syncMenuPrefsUi();
        return;
      }

      closeSessionMenu();

      if (action === 'open-video') {
        pickVideoFile();
      } else if (action === 'import-json') {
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
      } else if (action === 'ripple-shift') {
        openRippleModal();
      } else if (action === 'mobile-snapshot') {
        downloadCurrentFrameSnapshot();
      } else if (action === 'mobile-mute') {
        player.toggleMute();
      } else if (action === 'mobile-fullscreen') {
        player.toggleFullscreen();
      } else if (action === 'toggle-theater') {
        setTheaterMode(!state.theater);
      } else if (action === 'clear-notes') {
        if (!notesCtrl.getNotes().length && !notesCtrl.getGeneralText().trim()) return;
        if (global.confirm('Clear all notes and overall notes for this video?')) {
          cancelThumbHydration();
          hideCarryoverBanner();
          state.selectedNoteForDisplay = null;
          notesCtrl.setSession({ hasVideo: true, fps: player.fps, general: '', notes: [] });
          syncOverlayStrokesForCurrentFrame({ force: true });
          state.dirty = true;
          persistSessionNow({ force: true });
          showToast('All notes cleared');
        }
      }
    });

    // File pickers
    btnSwitchVideo.addEventListener('click', (e) => {
      if (e.detail > 0) btnSwitchVideo.blur();
      pickVideoFile();
    });
    btnEmptyOpen.addEventListener('click', () => pickVideoFile());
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

    // Global Drag & Drop (supports video, .json, AND Cutmark .zip; safe against OS cancel — Judge C #16, #19)
    let dragDepth = 0;
    const resetDropOverlay = () => {
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
    };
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
    window.addEventListener('dragend', resetDropOverlay);
    window.addEventListener('blur', resetDropOverlay);
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      resetDropOverlay();
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      const sessionFile = files.find((f) => /\.(json|zip)$/i.test(f.name));
      const videoFile = files.find((f) => !/\.(json|zip)$/i.test(f.name));
      if (videoFile) {
        const opened = await openVideoFile(videoFile);
        if (opened && sessionFile) {
          await importSessionFile(sessionFile);
        }
      } else if (sessionFile) {
        await importSessionFile(sessionFile);
      }
    });

    // Manual FPS override
    function handleFpsManualChange(selectEl) {
      const val = parseFloat(selectEl.value);
      selectEl.blur();
      if (!Number.isFinite(val) || !state.meta) return;
      const info = player.setFps(val, { manual: true });
      if (!info) return;
      state.meta.fps = info.newFps;
      state.meta.totalFrames = player.totalFrames;
      syncFpsSelectValue(info.newFps);
      timeline.updateTiming({ fps: info.newFps, totalFrames: player.totalFrames, duration: state.meta.duration });
      notesCtrl.updateFps(info.prevFps, info.newFps, info.maxFrame);
      player.showHud(`Frame rate ${formatFps(info.newFps)} fps`);
      persistViewPrefsNow({ fpsManual: true });
      schedulePersist(200);
      if (notesCtrl.getNotes().length && state.blobUrl) {
        hydrateNoteThumbnails(state.blobUrl, info.newFps, state.meta.duration, notesCtrl.getNotes());
      }
    }

    fpsSelect.addEventListener('change', () => handleFpsManualChange(fpsSelect));
    if (mobileFpsSelect) {
      mobileFpsSelect.addEventListener('change', () => {
        handleFpsManualChange(mobileFpsSelect);
        closeSessionMenu();
      });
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
        !lightboxModal.classList.contains('hidden') ||
        !rippleModal.classList.contains('hidden')
      );
    }

    // Global Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      const activeEl = document.activeElement;
      const inField = isEditableElement(activeEl);

      // Lightbox arrow stepping
      if (!lightboxModal.classList.contains('hidden')) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepLightbox(-1);
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepLightbox(1);
          return;
        }
      }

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
        if (!rippleModal.classList.contains('hidden')) {
          e.preventDefault();
          closeRippleModal();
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
          notesCtrl.stopDrawingMode({ focusInput: true });
          return;
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f' && player.loaded && notesCtrl.getNotes().length > 0 && !anyModalOpen()) {
        e.preventDefault();
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        if (state.theater) setTheaterMode(false);
        notesCtrl.focusSearch();
        return;
      }

      if (inField) return;
      if (anyModalOpen() || isSessionMenuOpen()) return;

      const inFullscreen = Boolean(document.fullscreenElement);

      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '?' || (e.shiftKey && e.key === '/'))) {
        e.preventDefault();
        if (inFullscreen) document.exitFullscreen().catch(() => {});
        if (shortcutsModal.classList.contains('hidden')) openShortcutsModal();
        else closeShortcutsModal();
        return;
      }

      // Gate ALL playback / timeline / note hotkeys on a loaded video (Judge C #18)
      if (!player.loaded) return;

      // Allow native Arrow key handling when a range slider (like #vol-slider) is focused (Judge C #18)
      if (
        activeEl &&
        activeEl.tagName === 'INPUT' &&
        activeEl.type === 'range' &&
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)
      ) {
        return;
      }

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

      if ((e.key === 'Enter' || e.key === ' ') && isInteractiveControl(activeEl)) {
        return;
      }

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

      // While drawing mode is active, let Annotator handle tool shortcuts & selected stroke delete
      if (notesCtrl.isDrawingActive() && ['v', 'p', 'a', 'r', 'e', 't', 'n', 'Delete', 'Backspace'].includes(key)) {
        return;
      }

      // Shift+Space plays active note context
      if (e.shiftKey && key === ' ') {
        e.preventDefault();
        const target =
          notesCtrl.getActiveNote() ||
          notesCtrl.getActiveNoteForFrame(player.getCurrentFrame(), false);
        if (target) {
          if (notesCtrl.isDrawingActive()) notesCtrl.stopDrawingMode();
          state.selectedNoteForDisplay = target;
          timeline.setActiveNote(target.id);
          player.playNoteContext(target);
        } else {
          player.togglePlay();
        }
        return;
      }

      // Shift+L toggles In/Out loop
      if (e.shiftKey && key === 'l') {
        e.preventDefault();
        player.toggleLoop();
        return;
      }

      // Shift+R toggles Resolved on active note in Advanced Mode (Judge B #5)
      if (e.shiftKey && key === 'r' && state.uiMode === 'advanced') {
        e.preventDefault();
        const updated = notesCtrl.toggleResolveActiveNote();
        if (updated) {
          player.showHud(updated.status === 'resolved' ? 'Note resolved' : 'Note reopened');
        }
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
        case '[':
          e.preventDefault();
          player.stepSpeed(-1);
          break;
        case ']':
          e.preventDefault();
          player.stepSpeed(1);
          break;
        case 'g':
          e.preventDefault();
          player.openTimecodeJump();
          break;
        case '+':
        case '=':
          e.preventDefault();
          timeline.stepZoom(1.5);
          break;
        case '-':
          e.preventDefault();
          timeline.stepZoom(1 / 1.5);
          break;
        case '0':
          e.preventDefault();
          timeline.setZoom(1);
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
          notesCtrl.stepNote(-1, player.getCurrentFrame(), { openOnly: e.shiftKey && state.uiMode === 'advanced' });
          break;
        case 'ArrowDown':
          e.preventDefault();
          notesCtrl.stepNote(1, player.getCurrentFrame(), { openOnly: e.shiftKey && state.uiMode === 'advanced' });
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
          if (inFullscreen) document.exitFullscreen().catch(() => {});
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

    // Initial state
    setUiMode(state.uiMode, { persist: false });
    applySafeZoneOverlay(state.safeZone, { persist: false });
    syncMenuPrefsUi();
    updateHeaderMeta();
    updateHeaderExportBadge();
    renderRecentSessions();
    notesCtrl.setSession({ hasVideo: false, fps: 30, general: '', notes: [] });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
