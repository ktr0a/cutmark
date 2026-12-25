/* Cutmark — Easy & Advanced mode notes sidebar, inline thumbnails, lightbox, re-pinning, and frame-stamping composer */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const { uid, clamp, escapeHtml, noteEasyKind, formatTimecode, formatShortTime } = Cutmark.utils;

  const PRIORITY_IDS = Cutmark.PRIORITIES.map((p) => p.id);
  const CATEGORY_IDS = Cutmark.CATEGORIES.map((c) => c.id);
  const STATUS_IDS = Cutmark.STATUSES.map((s) => s.id);

  function autoGrowTextarea(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    const next = clamp(ta.scrollHeight, 44, 132);
    ta.style.height = `${next}px`;
  }

  class NotesController {
    constructor(opts) {
      this.el = opts.elements;
      this.onPauseVideo = opts.onPauseVideo || (() => {});
      this.onResumeVideo = opts.onResumeVideo || (() => {});
      this.onGetPlayhead = opts.onGetPlayhead || (() => ({ frame: 0, range: { inFrame: null, outFrame: null } }));
      this.onCaptureThumbnail = opts.onCaptureThumbnail || (() => null);
      this.onSelectNote = opts.onSelectNote || (() => {});
      this.onPlayNote = opts.onPlayNote || (() => {});
      this.onOpenLightbox = opts.onOpenLightbox || (() => {});
      this.onDataChanged = opts.onDataChanged || (() => {});
      this.onFiltersChanged = opts.onFiltersChanged || (() => {});
      this.onDrawModeRequest = opts.onDrawModeRequest || (() => {});
      this.onOverlayStrokesSync = opts.onOverlayStrokesSync || (() => {});
      this.onClearRange = opts.onClearRange || (() => {});
      this.onResumePrefChange = opts.onResumePrefChange || (() => {});
      this.onNotify = opts.onNotify || (() => {});

      this.uiMode = opts.initialMode === 'advanced' ? 'advanced' : 'easy';
      this.resumeAfterAdd = Boolean(opts.resumeAfterAdd);

      this.hasVideo = false;
      this.fps = 30;
      this.notes = [];
      this.general = '';
      this.activeNoteId = null;
      this.editingNoteId = null;
      this.replyingNoteId = null;

      // Separate filter spaces so Easy Mode never inherits hidden Advanced filters
      this.easyFilters = { kind: 'all', query: '' };
      this.advFilters = { status: 'all', priority: 'all', category: 'all', query: '' };
      this.searchExpanded = false;

      // Composer state
      this.composerStamped = false;
      this.composerFrame = 0;
      this.composerEndFrame = null;
      this.composerPriority = 'should'; // Easy Mode Change maps cleanly to 'should'
      this.composerCategory = 'other';
      this.composerStrokes = [];
      this.composerDrawing = false;

      // Inline edit state (tracks explicit type change for zero-data-loss Easy editing)
      this.editFrame = 0;
      this.editEndFrame = null;
      this.editStrokes = [];
      this.editDrawing = false;
      this.editEasyKind = 'change';
      this.editEasyKindTouched = false;

      // Undo delete
      this._deletedNote = null;
      this._undoTimer = null;

      this._bindEvents();
      this._syncModeUi();
      this._syncResumeToggleUi();
      this._setComposerEnabled(false);
    }

    isDrawingActive() {
      return this.composerDrawing || this.editDrawing;
    }

    /**
     * Returns draft strokes that should remain visible on the video overlay when the
     * playhead is resting on the pinned/edited frame (even after clicking "Finish drawing").
     */
    getDraftOverlayStrokes(currentFrame) {
      if (this.editingNoteId) {
        if (Math.abs(currentFrame - this.editFrame) <= 1 && this.editStrokes.length > 0) {
          return this.editStrokes;
        }
      }
      if (this.composerStamped && this.composerStrokes.length > 0) {
        if (Math.abs(currentFrame - this.composerFrame) <= 1) {
          return this.composerStrokes;
        }
      }
      return null;
    }

    setUiMode(mode) {
      const next = mode === 'advanced' ? 'advanced' : 'easy';
      if (this.uiMode === next) return;

      // Preserve any unsaved inline-edit or reply drafts across mode switch
      const editTa = this.editingNoteId ? this.el.list.querySelector('.nc-edit-text') : null;
      const savedEditDraft = editTa ? editTa.value : null;
      const replyInp = this.replyingNoteId ? this.el.list.querySelector('.nc-reply-input') : null;
      const savedReplyDraft = replyInp ? replyInp.value : null;

      this.uiMode = next;
      this._syncModeUi();
      this._syncFilterUi();
      this.renderList();

      if (savedEditDraft !== null) {
        const nextTa = this.el.list.querySelector('.nc-edit-text');
        if (nextTa) nextTa.value = savedEditDraft;
      }
      if (savedReplyDraft !== null) {
        const nextInp = this.el.list.querySelector('.nc-reply-input');
        if (nextInp) nextInp.value = savedReplyDraft;
      }

      this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
    }

    _syncModeUi() {
      const isEasy = this.uiMode === 'easy';
      this.el.sidebarRoot.dataset.mode = this.uiMode;
      this.el.composerEasyRow.classList.toggle('hidden', !isEasy);
      this.el.composerAdvMeta.classList.toggle('hidden', isEasy);
      this.el.filterEasyRow.classList.toggle('hidden', !isEasy);
      this.el.filterAdvWrap.classList.toggle('hidden', isEasy);

      const easyKind = this.composerPriority === 'praise' ? 'praise' : 'change';
      for (const btn of this.el.composerEasyKind.querySelectorAll('.seg-btn')) {
        const active = btn.dataset.kind === easyKind;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (const btn of this.el.composerPriority.querySelectorAll('.chip')) {
        const active = btn.dataset.priority === this.composerPriority;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (const btn of this.el.composerCategory.querySelectorAll('.chip')) {
        const active = btn.dataset.category === this.composerCategory;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }

    _syncResumeToggleUi() {
      if (!this.el.btnResumeToggle) return;
      this.el.btnResumeToggle.classList.toggle('is-active', this.resumeAfterAdd);
      this.el.btnResumeToggle.setAttribute('aria-pressed', String(this.resumeAfterAdd));
    }

    setSession({ hasVideo = true, fps = 30, general = '', notes = [], filters = null } = {}) {
      this.hasVideo = Boolean(hasVideo);
      this.fps = fps || 30;
      this.notes = this._sortNotes(notes || []);
      this.general = general || '';
      this.el.generalInput.value = this.general;
      this._updateGeneralPreview();

      this.activeNoteId = null;
      this.editingNoteId = null;
      this.replyingNoteId = null;
      this._hideUndo();
      this.resetComposer();
      this._setComposerEnabled(this.hasVideo);

      // Always start overall notes collapsed cleanly unless explicitly expanded by user
      this._setGeneralCollapsed(true);

      if (filters) {
        if (filters.easy) {
          this.easyFilters = {
            kind: ['all', 'change', 'praise'].includes(filters.easy.kind) ? filters.easy.kind : 'all',
            query: typeof filters.easy.query === 'string' ? filters.easy.query : '',
          };
        }
        if (filters.advanced) {
          this.advFilters = {
            status: STATUS_IDS.includes(filters.advanced.status) ? filters.advanced.status : 'all',
            priority: PRIORITY_IDS.includes(filters.advanced.priority) ? filters.advanced.priority : 'all',
            category: CATEGORY_IDS.includes(filters.advanced.category) ? filters.advanced.category : 'all',
            query: typeof filters.advanced.query === 'string' ? filters.advanced.query : '',
          };
        }
        this.searchExpanded = Boolean(this.easyFilters.query);
      } else {
        this.easyFilters = { kind: 'all', query: '' };
        this.advFilters = { status: 'all', priority: 'all', category: 'all', query: '' };
        this.searchExpanded = false;
      }

      this._syncFilterUi();
      this.renderList();
      this.onDataChanged({ persist: false });
    }

    getSerializableFilters() {
      return {
        easy: { ...this.easyFilters },
        advanced: { ...this.advFilters },
      };
    }

    /**
     * Rescale every note's frame / endFrame and composer pinned frame when FPS changes
     * so wall-clock timestamps stay anchored to the exact visual moment in the video.
     */
    updateFps(prevFps, newFps, maxFrame) {
      const oldRate = Number(prevFps) || this.fps || 30;
      const nextRate = Number(newFps) || oldRate;
      const limit = Number.isFinite(maxFrame) ? maxFrame : Infinity;
      const ratio = nextRate / oldRate;
      this.fps = nextRate;

      if (Math.abs(ratio - 1) > 1e-4) {
        for (const n of this.notes) {
          n.frame = clamp(Math.round(n.frame * ratio), 0, limit);
          if (n.endFrame !== null && n.endFrame !== undefined) {
            const scaledEnd = clamp(Math.round(n.endFrame * ratio), 0, limit);
            n.endFrame = scaledEnd > n.frame ? scaledEnd : null;
          }
          delete n._thumbUrl;
        }
        this.notes = this._sortNotes(this.notes);

        if (this.composerStamped) {
          this.composerFrame = clamp(Math.round(this.composerFrame * ratio), 0, limit);
          if (this.composerEndFrame !== null) {
            const scaledEnd = clamp(Math.round(this.composerEndFrame * ratio), 0, limit);
            this.composerEndFrame = scaledEnd > this.composerFrame ? scaledEnd : null;
          }
        }
        if (this.editingNoteId) {
          this.editFrame = clamp(Math.round(this.editFrame * ratio), 0, limit);
          if (this.editEndFrame !== null) {
            const scaledEnd = clamp(Math.round(this.editEndFrame * ratio), 0, limit);
            this.editEndFrame = scaledEnd > this.editFrame ? scaledEnd : null;
          }
        }
      }

      this._renderStampChip();
      this.renderList();
    }

    _setComposerEnabled(enabled) {
      this.el.composerText.disabled = !enabled;
      this.el.btnDrawToggle.disabled = !enabled;
      this.el.btnComposerSave.disabled = !enabled;
      this.el.composerStamp.disabled = !enabled;
      this.el.composer.classList.toggle('is-disabled', !enabled);
    }

    _sortNotes(list) {
      return [...list].sort((a, b) => {
        if (a.frame !== b.frame) return a.frame - b.frame;
        return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      });
    }

    getNotes() {
      return this.notes;
    }

    getOpenCount() {
      return this.notes.filter((n) => n.status === 'open').length;
    }

    getGeneralText() {
      return this.el.generalInput.value;
    }

    getFilteredNotes() {
      if (this.uiMode === 'easy') {
        const { kind, query } = this.easyFilters;
        const q = (query || '').trim().toLowerCase();
        return this.notes.filter((n) => {
          if (kind !== 'all' && noteEasyKind(n) !== kind) return false;
          if (q && !this._matchesQuery(n, q)) return false;
          return true;
        });
      }

      const { status, priority, category, query } = this.advFilters;
      const q = (query || '').trim().toLowerCase();
      return this.notes.filter((n) => {
        if (status !== 'all' && n.status !== status) return false;
        if (priority !== 'all' && n.priority !== priority) return false;
        if (category !== 'all' && n.category !== category) return false;
        if (q && !this._matchesQuery(n, q)) return false;
        return true;
      });
    }

    _matchesQuery(n, q) {
      const hay = [
        n.text || '',
        n.category || '',
        n.priority || '',
        noteEasyKind(n),
        formatTimecode(n.frame, this.fps),
        ...(Array.isArray(n.replies) ? n.replies.map((r) => r.text || '') : []),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    }

    onPlayheadUpdate(frame, range) {
      if (!this.composerStamped) {
        const hasRange = range && range.inFrame !== null && range.outFrame !== null && range.outFrame > range.inFrame;
        this.composerFrame = hasRange ? range.inFrame : frame;
        this.composerEndFrame = hasRange ? range.outFrame : null;
        this._renderStampChip();
      }
    }

    onAnnotatorStrokesChanged(strokes) {
      const copy = Array.isArray(strokes)
        ? strokes.map((s) => ({
            ...s,
            points: Array.isArray(s.points) ? s.points.map((p) => [...p]) : [],
          }))
        : [];
      if (this.editDrawing && this.editingNoteId) {
        this.editStrokes = copy;
        const badge = this.el.list.querySelector('.nc-edit-strokes-count');
        if (badge) badge.textContent = String(copy.length);
      } else if (this.composerDrawing) {
        this.composerStrokes = copy;
        this._syncComposerDrawUi();
      }
    }

    stopDrawingMode() {
      if (this.composerDrawing) {
        this.composerDrawing = false;
        // Keep unsaved composerStrokes rendered on canvas until saved/reset!
        this.onDrawModeRequest(false, this.composerStrokes, { keepDraftStrokes: this.composerStrokes.length > 0 });
        if (this.composerStrokes.length === 0 && !this.el.composerText.value.trim()) {
          this.composerStamped = false;
          const { frame, range } = this.onGetPlayhead();
          this.onPlayheadUpdate(frame, range);
        }
        this._syncComposerDrawUi();
      }
      if (this.editDrawing) {
        this.editDrawing = false;
        this.onDrawModeRequest(false, this.editStrokes, { keepDraftStrokes: true });
        const btn = this.el.list.querySelector('.nc-edit-draw-btn');
        if (btn) btn.classList.remove('is-active');
        this._syncComposerDrawUi();
      }
    }

    /**
     * Global `D` hotkey handler: routes cleanly to edit-drawing when editing a note,
     * otherwise toggles composer drawing.
     */
    toggleDrawingFromHotkey() {
      if (!this.hasVideo) return;
      if (this.editingNoteId) {
        const note = this.notes.find((n) => n.id === this.editingNoteId);
        if (note) {
          this._toggleEditDrawing(note);
          return;
        }
      }
      this.toggleComposerDrawing();
    }

    _toggleEditDrawing(note) {
      this.onPauseVideo();
      this.editDrawing = !this.editDrawing;
      if (this.editDrawing) {
        // Ensure we are actually looking at the note's pinned frame before drawing
        this.onSelectNote({ ...note, frame: this.editFrame, strokes: this.editStrokes }, { keepEdit: true });
      }
      const btn = this.el.list.querySelector('.nc-edit-draw-btn');
      if (btn) btn.classList.toggle('is-active', this.editDrawing);
      this.onDrawModeRequest(this.editDrawing, this.editStrokes, {
        keepDraftStrokes: true,
        frame: this.editFrame,
      });
    }

    stampCurrentFrame() {
      const { frame, range } = this.onGetPlayhead();
      if (range && range.inFrame !== null && range.outFrame !== null && range.outFrame > range.inFrame) {
        this.composerFrame = range.inFrame;
        this.composerEndFrame = range.outFrame;
      } else {
        this.composerFrame = frame;
        this.composerEndFrame = null;
      }
      this.composerStamped = true;
      this._renderStampChip();
      this._syncComposerResetBtn();
    }

    _renderStampChip() {
      const chip = this.el.composerStamp;
      const textEl = this.el.composerStampText;
      const prefix = this.composerStamped ? 'Pinned' : 'At';
      const startTc = formatTimecode(this.composerFrame, this.fps);
      if (this.composerEndFrame !== null && this.composerEndFrame > this.composerFrame) {
        textEl.textContent = `${prefix} ${startTc}–${formatTimecode(this.composerEndFrame, this.fps)}`;
      } else {
        textEl.textContent = `${prefix} ${startTc}`;
      }
      chip.title = `Frame #${this.composerFrame} — click to re-pin to current playhead`;
      chip.classList.toggle('is-stamped', this.composerStamped);
    }

    _syncComposerDrawUi() {
      this.el.btnDrawToggle.classList.toggle('is-active', this.composerDrawing);
      this.el.btnDrawToggle.setAttribute('aria-pressed', String(this.composerDrawing));
      const n = this.composerStrokes.length;
      this.el.composerStrokeCount.textContent = String(n);
      this.el.composerStrokeCount.classList.toggle('hidden', n === 0);
      this._syncComposerResetBtn();
    }

    toggleComposerDrawing() {
      if (!this.hasVideo) return;
      if (this.editDrawing) this.stopDrawingMode();
      this.composerDrawing = !this.composerDrawing;
      if (this.composerDrawing) {
        this.onPauseVideo();
        if (!this.composerStamped) this.stampCurrentFrame();
      }
      this._syncComposerDrawUi();
      this.onDrawModeRequest(this.composerDrawing, this.composerStrokes, {
        keepDraftStrokes: this.composerStrokes.length > 0,
        frame: this.composerFrame,
      });
    }

    _syncComposerResetBtn() {
      const hasDraft = Boolean(
        this.el.composerText.value.trim() || this.composerStrokes.length > 0 || this.composerStamped,
      );
      this.el.btnComposerClear.classList.toggle('hidden', !hasDraft);
    }

    resetComposer() {
      this.el.composerText.value = '';
      autoGrowTextarea(this.el.composerText);
      this.composerStamped = false;
      this.composerStrokes = [];
      if (this.composerDrawing) {
        this.composerDrawing = false;
        this.onDrawModeRequest(false, [], { keepDraftStrokes: false });
      } else {
        this.onOverlayStrokesSync();
      }
      const { frame, range } = this.onGetPlayhead();
      this.onPlayheadUpdate(frame, range);
      this._syncComposerDrawUi();
      this._syncComposerResetBtn();
    }

    /**
     * Focus composer via `C` / `Enter`: pause & stamp frame immediately so the
     * timestamp never drifts while the user begins typing.
     */
    focusComposer({ pauseAndStamp = true } = {}) {
      if (!this.hasVideo) return;
      if (pauseAndStamp && !this.composerStamped) {
        this.onPauseVideo();
        this.stampCurrentFrame();
      }
      this.el.composerText.focus();
    }

    focusSearch() {
      if (!this.hasVideo || this.notes.length === 0) return;
      if (this.uiMode === 'easy') {
        this.searchExpanded = true;
        this._syncFilterUi();
        this.el.filterEasySearch.focus();
        this.el.filterEasySearch.select();
      } else {
        this.el.filterAdvSearch.focus();
        this.el.filterAdvSearch.select();
      }
    }

    setComposerEasyKind(kind) {
      if (kind === 'praise') {
        this.setComposerPriority('praise');
      } else {
        this.setComposerPriority(this.composerPriority === 'praise' ? 'should' : this.composerPriority);
      }
    }

    setComposerPriority(prio) {
      if (!PRIORITY_IDS.includes(prio)) return;
      this.composerPriority = prio;
      const easyKind = prio === 'praise' ? 'praise' : 'change';
      for (const btn of this.el.composerEasyKind.querySelectorAll('.seg-btn')) {
        const active = btn.dataset.kind === easyKind;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (const btn of this.el.composerPriority.querySelectorAll('.chip')) {
        const active = btn.dataset.priority === prio;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }

    setComposerCategory(cat) {
      if (!CATEGORY_IDS.includes(cat)) return;
      this.composerCategory = cat;
      for (const btn of this.el.composerCategory.querySelectorAll('.chip')) {
        const active = btn.dataset.category === cat;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }

    setActiveNote(id, { scroll = false } = {}) {
      if (this.activeNoteId === id && !scroll) return;
      this.activeNoteId = id;
      for (const card of this.el.list.querySelectorAll('.note-card')) {
        const match = card.dataset.id === id;
        card.classList.toggle('is-active', match);
        if (match && scroll) {
          card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }

    getActiveNoteForFrame(frame, isPlaying) {
      const list = this.getFilteredNotes();
      if (!list.length) return null;
      let best = null;
      const windowFrames = isPlaying ? Math.round(this.fps * 1.4) : 0;
      for (const n of list) {
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        if (isRange) {
          if (frame >= n.frame && frame <= n.endFrame) best = n;
        } else if (frame >= n.frame && frame <= n.frame + windowFrames) {
          best = n;
        }
      }
      return best;
    }

    stepNote(delta, currentFrame) {
      const list = this.getFilteredNotes();
      if (!list.length) return null;
      let target = null;
      if (delta > 0) {
        target = list.find((n) => n.frame > currentFrame) || list[0];
      } else {
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].frame < currentFrame) {
            target = list[i];
            break;
          }
        }
        if (!target) target = list[list.length - 1];
      }
      if (target) {
        this.setActiveNote(target.id, { scroll: true });
        this.onSelectNote(target);
      }
      return target;
    }

    saveComposer({ forceResume = false } = {}) {
      if (!this.hasVideo) return;
      if (this.composerDrawing) this.stopDrawingMode();
      const text = this.el.composerText.value.trim();
      const strokes = this.composerStrokes;
      if (!text && strokes.length === 0) {
        this.el.composerText.focus();
        return;
      }
      if (!this.composerStamped) this.stampCurrentFrame();

      const frame = Math.max(0, Math.round(this.composerFrame));
      const endFrame =
        this.composerEndFrame !== null && this.composerEndFrame > frame
          ? Math.round(this.composerEndFrame)
          : null;

      const { frame: liveFrame } = this.onGetPlayhead();
      const thumbUrl = Math.abs(liveFrame - frame) <= 2 ? this.onCaptureThumbnail(strokes) : null;

      const category = this.uiMode === 'easy' ? 'other' : this.composerCategory;
      const priority =
        this.uiMode === 'easy'
          ? this.composerPriority === 'praise'
            ? 'praise'
            : 'should'
          : this.composerPriority;

      const note = {
        id: uid(),
        frame,
        endFrame,
        text,
        priority,
        category,
        status: 'open',
        strokes: strokes.map((s) => ({ ...s, points: s.points ? s.points.map((p) => [...p]) : [] })),
        replies: [],
        createdAt: new Date().toISOString(),
        _thumbUrl: thumbUrl,
      };

      this.notes = this._sortNotes([...this.notes, note]);
      if (endFrame !== null) this.onClearRange();
      this.resetComposer();
      if (document.activeElement === this.el.composerText) {
        this.el.composerText.blur();
      }

      this.activeNoteId = note.id;
      this.renderList();
      this.setActiveNote(note.id, { scroll: true });
      this.onDataChanged({ persist: true, createdNote: note });

      if (!this.getFilteredNotes().some((n) => n.id === note.id)) {
        this.onNotify('Note added (hidden by active filter)');
      }

      if (this.resumeAfterAdd || forceResume) {
        this.onResumeVideo();
      } else {
        this.onSelectNote(note, { keepPaused: true });
      }
    }

    _beginInlineEdit(note) {
      this.stopDrawingMode();
      this.editingNoteId = note.id;
      this.replyingNoteId = null;
      this.editFrame = note.frame;
      this.editEndFrame = note.endFrame ?? null;
      this.editStrokes = Array.isArray(note.strokes)
        ? note.strokes.map((s) => ({ ...s, points: s.points ? s.points.map((p) => [...p]) : [] }))
        : [];
      this.editEasyKind = noteEasyKind(note);
      this.editEasyKindTouched = false;
      this.activeNoteId = note.id;
      this.onSelectNote(note, { keepEdit: true });
      this.renderList();
      const ta = this.el.list.querySelector('.nc-edit-text');
      if (ta) {
        ta.focus();
        ta.selectionStart = ta.value.length;
        ta.selectionEnd = ta.value.length;
      }
    }

    _cancelInlineEdit(note) {
      this.stopDrawingMode();
      this.editingNoteId = null;
      this.renderList();
      if (note) this.onSelectNote(note);
      else this.onOverlayStrokesSync();
    }

    _deleteNote(note) {
      this.notes = this.notes.filter((n) => n.id !== note.id);
      if (this.activeNoteId === note.id) this.activeNoteId = null;
      if (this.editingNoteId === note.id) {
        this.stopDrawingMode();
        this.editingNoteId = null;
      }
      this.renderList();
      this.onDataChanged({ persist: true });
      this._showUndo(note);
    }

    _showUndo(note) {
      this._deletedNote = note;
      this.el.undoText.textContent = `Deleted note at ${formatTimecode(note.frame, this.fps)}`;
      this.el.undoBanner.classList.remove('hidden');
      if (this._undoTimer) clearTimeout(this._undoTimer);
      this._undoTimer = setTimeout(() => this._hideUndo(), 8500);
    }

    _hideUndo() {
      this._deletedNote = null;
      this.el.undoBanner.classList.add('hidden');
      if (this._undoTimer) {
        clearTimeout(this._undoTimer);
        this._undoTimer = null;
      }
    }

    _undoDelete() {
      const note = this._deletedNote;
      if (!note) return;
      this._hideUndo();
      this.notes = this._sortNotes([...this.notes, note]);
      this.activeNoteId = note.id;
      this.renderList();
      this.setActiveNote(note.id, { scroll: true });
      this.onDataChanged({ persist: true });
    }

    _setGeneralCollapsed(collapsed) {
      this.el.generalBody.classList.toggle('is-collapsed', collapsed);
      this.el.btnGeneralToggle.setAttribute('aria-expanded', String(!collapsed));
      this.el.generalBox.classList.toggle('is-collapsed', collapsed);
    }

    _updateGeneralPreview() {
      const text = (this.el.generalInput.value || '').trim().replace(/\s+/g, ' ');
      if (!text) {
        this.el.generalPreview.textContent = 'Add';
        this.el.generalPreview.classList.add('is-empty');
      } else {
        this.el.generalPreview.textContent = text;
        this.el.generalPreview.classList.remove('is-empty');
      }
    }

    _syncFilterUi() {
      for (const btn of this.el.filterEasyPills.querySelectorAll('.fpill')) {
        const active = btn.dataset.kind === this.easyFilters.kind;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      this.el.filterEasySearch.value = this.easyFilters.query;
      const searchOpen = this.searchExpanded || Boolean(this.easyFilters.query);
      this.el.filterEasySearchWrap.classList.toggle('hidden', !searchOpen);
      this.el.btnEasySearchToggle.classList.toggle('is-active', searchOpen);
      this.el.btnEasySearchToggle.setAttribute('aria-pressed', String(searchOpen));

      for (const btn of this.el.statusPills.querySelectorAll('.fpill')) {
        const active = btn.dataset.status === this.advFilters.status;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (const btn of this.el.priorityPills.querySelectorAll('.fpill')) {
        const active = btn.dataset.priority === this.advFilters.priority;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      this.el.filterCategory.value = this.advFilters.category;
      this.el.filterAdvSearch.value = this.advFilters.query;
    }

    renderList() {
      const total = this.notes.length;
      const filtered = this.getFilteredNotes();

      // Hide the entire filter chrome in Easy Mode when there are zero notes (clean calm slate!)
      const hideFilters = this.uiMode === 'easy' && total === 0;
      this.el.filtersBar.classList.toggle('hidden', hideFilters);

      const countText =
        filtered.length === total
          ? `${total} ${total === 1 ? 'note' : 'notes'}`
          : `${filtered.length} of ${total}`;
      this.el.notesCountEasy.textContent = countText;
      this.el.notesCountAdv.textContent = countText;

      const container = this.el.list;
      if (!filtered.length) {
        const msg = !this.hasVideo
          ? 'Open a video to start adding frame-accurate notes.'
          : total === 0
            ? 'No notes yet. Press C or type below to pin a moment in the video.'
            : 'No notes match this filter.';
        container.innerHTML = `<div class="notes-empty">${escapeHtml(msg)}</div>`;
        return;
      }

      container.innerHTML = filtered.map((n) => this._renderCard(n)).join('');
    }

    _renderCard(n) {
      const isEasy = this.uiMode === 'easy';
      const isActive = n.id === this.activeNoteId;
      const isEditing = n.id === this.editingNoteId;
      const isReplying = n.id === this.replyingNoteId;

      const startTc = formatTimecode(n.frame, this.fps);
      const tcLabel =
        n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame
          ? `${startTc}–${formatTimecode(n.endFrame, this.fps)}`
          : startTc;

      const easyKind = noteEasyKind(n);
      const prioObj = Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should;
      const hasStrokes = Array.isArray(n.strokes) && n.strokes.length > 0;
      const statusLabel = n.status === 'resolved' ? 'Resolved' : n.status === 'skipped' ? 'Skipped' : 'Open';

      const thumbHtml =
        n._thumbUrl && !isEditing
          ? `<button class="nc-thumb-wrap" type="button" data-action="lightbox" title="Inspect frame">${
              `<img class="nc-thumb" src="${n._thumbUrl}" alt="Frame at ${escapeHtml(startTc)}">`
            }${
              hasStrokes
                ? `<span class="nc-thumb-draw">${n.strokes.length} mark${n.strokes.length === 1 ? '' : 's'}</span>`
                : ''
            }</button>`
          : '';

      const repliesHtml =
        Array.isArray(n.replies) && n.replies.length
          ? `<div class="nc-replies">${n.replies
              .map(
                (r) => `<div class="nc-reply">
                <div class="nc-reply-meta">
                  <span class="nc-reply-author">${escapeHtml(r.author || 'Note')}</span>
                  <span>${escapeHtml(formatShortTime(r.createdAt))}</span>
                </div>
                <div class="nc-reply-text">${escapeHtml(r.text)}</div>
              </div>`,
              )
              .join('')}</div>`
          : '';

      const replyFormHtml =
        !isEasy && isReplying
          ? `<form class="nc-reply-form" data-id="${escapeHtml(n.id)}">
              <input class="nc-reply-input" type="text" placeholder="Add follow-up note…" required>
              <button class="btn btn-primary btn-xs" type="submit">Add</button>
              <button class="btn btn-ghost btn-xs" type="button" data-action="cancel-reply">Cancel</button>
            </form>`
          : '';

      let bodyOrEditHtml;
      if (isEditing) {
        const editTc =
          this.editEndFrame !== null && this.editEndFrame > this.editFrame
            ? `${formatTimecode(this.editFrame, this.fps)}–${formatTimecode(this.editEndFrame, this.fps)}`
            : formatTimecode(this.editFrame, this.fps);

        const controlsRow = isEasy
          ? `<div class="nc-edit-row">
              <div class="seg-mini" role="group" aria-label="Note type">
                <button class="seg-btn kind-change ${this.editEasyKind === 'change' ? 'is-selected' : ''}" type="button" data-action="edit-kind" data-kind="change" aria-pressed="${this.editEasyKind === 'change'}">Change</button>
                <button class="seg-btn kind-praise ${this.editEasyKind === 'praise' ? 'is-selected' : ''}" type="button" data-action="edit-kind" data-kind="praise" aria-pressed="${this.editEasyKind === 'praise'}">Praise</button>
              </div>
              <button class="btn btn-xs btn-secondary" type="button" data-action="edit-repin" title="Update timestamp to current playhead or In/Out range">Pin ${escapeHtml(editTc)}</button>
              <button class="btn btn-xs btn-secondary nc-edit-draw-btn ${this.editDrawing ? 'is-active' : ''}" type="button" data-action="edit-draw" aria-pressed="${this.editDrawing}">
                Draw (<span class="nc-edit-strokes-count">${this.editStrokes.length}</span>)
              </button>
            </div>`
          : `<div class="nc-edit-row">
              <select class="nc-edit-select" name="priority">
                ${Cutmark.PRIORITIES.map(
                  (p) => `<option value="${p.id}" ${n.priority === p.id ? 'selected' : ''}>${p.label}</option>`,
                ).join('')}
              </select>
              <select class="nc-edit-select" name="category">
                ${Cutmark.CATEGORIES.map(
                  (c) => `<option value="${c.id}" ${n.category === c.id ? 'selected' : ''}>${c.label}</option>`,
                ).join('')}
              </select>
              <select class="nc-edit-select" name="status">
                ${Cutmark.STATUSES.map(
                  (s) => `<option value="${s.id}" ${n.status === s.id ? 'selected' : ''}>${s.label}</option>`,
                ).join('')}
              </select>
              <button class="btn btn-xs btn-secondary" type="button" data-action="edit-repin" title="Update timestamp to current playhead or In/Out range">Pin ${escapeHtml(editTc)}</button>
              <button class="btn btn-xs btn-secondary nc-edit-draw-btn ${this.editDrawing ? 'is-active' : ''}" type="button" data-action="edit-draw" aria-pressed="${this.editDrawing}">
                Draw (<span class="nc-edit-strokes-count">${this.editStrokes.length}</span>)
              </button>
            </div>`;

        bodyOrEditHtml = `<form class="nc-edit-form" data-id="${escapeHtml(n.id)}">
            <textarea class="nc-edit-text" rows="3">${escapeHtml(n.text)}</textarea>
            ${controlsRow}
            <div class="nc-edit-error hidden"></div>
            <div class="nc-edit-row nc-edit-footer">
              <button class="btn btn-primary btn-xs" type="submit">Save</button>
              <button class="btn btn-ghost btn-xs" type="button" data-action="cancel-edit">Cancel</button>
              <span class="nc-edit-hint">Ctrl+Enter saves · Esc cancels</span>
            </div>
          </form>`;
      } else {
        bodyOrEditHtml = `<div class="nc-content">
            ${thumbHtml}
            <div class="nc-body" title="Double-click to edit">${escapeHtml(n.text || '(drawing only)')}</div>
          </div>`;
      }

      // Badges & actions tailored cleanly to Easy vs Advanced mode
      const badgeHtml = isEasy
        ? `<button class="nc-kind-pill kind-${easyKind}" type="button" data-action="flip-kind" title="Click to switch between Change and Praise">${
            easyKind === 'praise' ? 'Praise' : 'Change'
          }</button>${
            hasStrokes && !n._thumbUrl
              ? `<span class="nc-draw-pill">${n.strokes.length} mark${n.strokes.length === 1 ? '' : 's'}</span>`
              : ''
          }`
        : `<span class="nc-prio-tag prio-${escapeHtml(n.priority)}">${escapeHtml(prioObj.label)}</span>${
            n.category && n.category !== 'other' ? `<span class="nc-cat-tag">${escapeHtml(n.category)}</span>` : ''
          }${
            hasStrokes && !n._thumbUrl
              ? `<span class="nc-draw-pill">${n.strokes.length} mark${n.strokes.length === 1 ? '' : 's'}</span>`
              : ''
          }${n.status !== 'open' ? `<span class="nc-status-tag status-${escapeHtml(n.status)}">${escapeHtml(statusLabel)}</span>` : ''}`;

      const actionsHtml = isEasy
        ? `<button class="nc-act-btn" type="button" data-action="play-context" title="Play context">Play</button>
           <button class="nc-act-btn" type="button" data-action="edit" title="Edit note">Edit</button>
           <button class="nc-act-btn is-danger" type="button" data-action="delete" title="Delete note">Del</button>`
        : `<button class="nc-act-btn" type="button" data-action="play-context" title="Play context">Play</button>
           <button class="nc-act-btn" type="button" data-action="toggle-resolve" title="${
             n.status === 'resolved' ? 'Reopen note' : 'Mark resolved'
           }">${n.status === 'resolved' ? 'Reopen' : 'Done'}</button>
           <button class="nc-act-btn" type="button" data-action="reply" title="Add follow-up">Reply</button>
           <button class="nc-act-btn" type="button" data-action="edit" title="Edit note or drawing">Edit</button>
           <button class="nc-act-btn is-danger" type="button" data-action="delete" title="Delete note">Del</button>`;

      const accentAttr = isEasy ? `data-easy-kind="${easyKind}"` : `data-priority="${escapeHtml(n.priority)}"`;

      return `<article class="note-card ${isActive ? 'is-active' : ''} ${
        !isEasy ? `is-status-${escapeHtml(n.status)}` : ''
      }" data-id="${escapeHtml(n.id)}" ${accentAttr} role="listitem">
        <div class="nc-head">
          <div class="nc-head-left">
            <span class="nc-tc" title="Frame #${n.frame}">${escapeHtml(tcLabel)}</span>
            ${badgeHtml}
          </div>
          ${isEasy ? `<div class="nc-actions">${actionsHtml}</div>` : ''}
        </div>
        ${bodyOrEditHtml}
        ${repliesHtml}
        ${replyFormHtml}
        ${!isEasy && !isEditing ? `<div class="nc-foot"><div class="nc-actions nc-actions-foot">${actionsHtml}</div></div>` : ''}
      </article>`;
    }

    _bindEvents() {
      // Collapsible Overall Notes
      this.el.btnGeneralToggle.addEventListener('click', () => {
        const willCollapse = !this.el.generalBody.classList.contains('is-collapsed');
        this._setGeneralCollapsed(willCollapse);
        if (!willCollapse) this.el.generalInput.focus();
      });

      let genTimer = null;
      this.el.generalInput.addEventListener('input', () => {
        this.general = this.el.generalInput.value;
        this._updateGeneralPreview();
        this.onDataChanged({ persist: false });
        if (genTimer) clearTimeout(genTimer);
        genTimer = setTimeout(() => this.onDataChanged({ persist: true }), 400);
      });

      // Easy filters
      this.el.filterEasyPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.fpill');
        if (!btn) return;
        this.easyFilters.kind = btn.dataset.kind;
        this._syncFilterUi();
        this.renderList();
        this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
      });

      this.el.btnEasySearchToggle.addEventListener('click', () => {
        this.searchExpanded = !this.searchExpanded;
        if (!this.searchExpanded && this.easyFilters.query) {
          this.easyFilters.query = '';
          this.renderList();
          this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
        }
        this._syncFilterUi();
        if (this.searchExpanded) this.el.filterEasySearch.focus();
      });

      this.el.filterEasySearch.addEventListener('input', () => {
        this.easyFilters.query = this.el.filterEasySearch.value;
        this.renderList();
        this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
      });

      // Advanced filters
      this.el.statusPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.fpill');
        if (!btn) return;
        this.advFilters.status = btn.dataset.status;
        this._syncFilterUi();
        this.renderList();
        this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
      });

      this.el.priorityPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.fpill');
        if (!btn) return;
        this.advFilters.priority = btn.dataset.priority;
        this._syncFilterUi();
        this.renderList();
        this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
      });

      this.el.filterCategory.addEventListener('change', () => {
        this.advFilters.category = this.el.filterCategory.value;
        this.el.filterCategory.blur();
        this.renderList();
        this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
      });

      this.el.filterAdvSearch.addEventListener('input', () => {
        this.advFilters.query = this.el.filterAdvSearch.value;
        this.renderList();
        this.onFiltersChanged(this.getSerializableFilters(), this.getFilteredNotes());
      });

      // Undo delete banner
      this.el.btnUndoDelete.addEventListener('click', () => this._undoDelete());
      this.el.btnUndoDismiss.addEventListener('click', () => this._hideUndo());

      // Double-click note text to jump right into inline edit
      this.el.list.addEventListener('dblclick', (e) => {
        const body = e.target.closest('.nc-body');
        if (!body) return;
        const card = body.closest('.note-card');
        if (!card) return;
        const note = this.notes.find((n) => n.id === card.dataset.id);
        if (note && this.editingNoteId !== note.id) {
          this._beginInlineEdit(note);
        }
      });

      // Delegated note card interactions
      this.el.list.addEventListener('click', (e) => {
        const card = e.target.closest('.note-card');
        if (!card) return;
        const note = this.notes.find((n) => n.id === card.dataset.id);
        if (!note) return;

        const actBtn = e.target.closest('[data-action]');
        if (actBtn) {
          e.stopPropagation();
          const action = actBtn.dataset.action;
          if (action === 'delete') {
            this._deleteNote(note);
          } else if (action === 'play-context') {
            this.setActiveNote(note.id);
            this.onPlayNote(note);
          } else if (action === 'lightbox') {
            this.setActiveNote(note.id);
            this.onSelectNote(note);
            this.onOpenLightbox(note);
          } else if (action === 'flip-kind') {
            // One-click Change <-> Praise flip in Easy Mode
            note.priority = note.priority === 'praise' ? 'should' : 'praise';
            this.renderList();
            this.onDataChanged({ persist: true });
          } else if (action === 'toggle-resolve') {
            note.status = note.status === 'resolved' ? 'open' : 'resolved';
            this.renderList();
            this.onDataChanged({ persist: true });
          } else if (action === 'edit') {
            this._beginInlineEdit(note);
          } else if (action === 'cancel-edit') {
            this._cancelInlineEdit(note);
          } else if (action === 'edit-kind') {
            this.editEasyKind = actBtn.dataset.kind === 'praise' ? 'praise' : 'change';
            this.editEasyKindTouched = true;
            for (const b of card.querySelectorAll('[data-action="edit-kind"]')) {
              const sel = b.dataset.kind === this.editEasyKind;
              b.classList.toggle('is-selected', sel);
              b.setAttribute('aria-pressed', String(sel));
            }
          } else if (action === 'edit-repin') {
            const { frame, range } = this.onGetPlayhead();
            if (range && range.inFrame !== null && range.outFrame !== null && range.outFrame > range.inFrame) {
              this.editFrame = range.inFrame;
              this.editEndFrame = range.outFrame;
            } else {
              this.editFrame = frame;
              this.editEndFrame = null;
            }
            const label =
              this.editEndFrame !== null
                ? `${formatTimecode(this.editFrame, this.fps)}–${formatTimecode(this.editEndFrame, this.fps)}`
                : formatTimecode(this.editFrame, this.fps);
            actBtn.textContent = `Pinned ${label}`;
          } else if (action === 'edit-draw') {
            this._toggleEditDrawing(note);
          } else if (action === 'reply') {
            this.replyingNoteId = this.replyingNoteId === note.id ? null : note.id;
            this.editingNoteId = null;
            this.renderList();
            const inp = this.el.list.querySelector('.nc-reply-input');
            if (inp) inp.focus();
          } else if (action === 'cancel-reply') {
            this.replyingNoteId = null;
            this.renderList();
          }
          return;
        }

        if (e.target.closest('form')) return;
        this.setActiveNote(note.id);
        this.onSelectNote(note);
      });

      // Keyboard inside inline edit / reply forms: Ctrl+Enter saves, Esc cancels
      this.el.list.addEventListener('keydown', (e) => {
        const replyForm = e.target.closest('.nc-reply-form');
        if (replyForm && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.replyingNoteId = null;
          this.renderList();
          return;
        }
        const form = e.target.closest('.nc-edit-form');
        if (!form) return;
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          form.requestSubmit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          const note = this.notes.find((n) => n.id === form.dataset.id);
          this._cancelInlineEdit(note);
        }
      });

      this.el.list.addEventListener('submit', (e) => {
        e.preventDefault();
        if (e.target.classList.contains('nc-edit-form')) {
          if (this.editDrawing) this.stopDrawingMode();
          const id = e.target.dataset.id;
          const note = this.notes.find((n) => n.id === id);
          if (!note) return;

          const text = e.target.querySelector('.nc-edit-text').value.trim();
          const errEl = e.target.querySelector('.nc-edit-error');
          if (!text && this.editStrokes.length === 0) {
            if (errEl) {
              errEl.textContent = 'Add text or a drawing before saving.';
              errEl.classList.remove('hidden');
            }
            return;
          }

          const frameChanged = note.frame !== this.editFrame || (note.endFrame ?? null) !== this.editEndFrame;
          const strokesChanged = JSON.stringify(note.strokes || []) !== JSON.stringify(this.editStrokes);
          note.text = text;
          note.frame = this.editFrame;
          note.endFrame = this.editEndFrame;

          if (this.uiMode === 'easy') {
            if (this.editEasyKindTouched) {
              if (this.editEasyKind === 'praise') {
                note.priority = 'praise';
              } else if (note.priority === 'praise') {
                note.priority = 'should';
              }
            }
          } else {
            note.priority = e.target.querySelector('[name="priority"]').value;
            note.category = e.target.querySelector('[name="category"]').value;
            note.status = e.target.querySelector('[name="status"]').value;
          }

          note.strokes = this.editStrokes.map((s) => ({
            ...s,
            points: s.points ? s.points.map((p) => [...p]) : [],
          }));

          const { frame: liveFrame } = this.onGetPlayhead();
          if (Math.abs(liveFrame - note.frame) <= 2) {
            const thumb = this.onCaptureThumbnail(note.strokes);
            if (thumb) note._thumbUrl = thumb;
          } else if (frameChanged || strokesChanged) {
            delete note._thumbUrl;
          }

          this.notes = this._sortNotes(this.notes);
          this.editingNoteId = null;
          this.renderList();
          this.onDataChanged({ persist: true, createdNote: !note._thumbUrl ? note : null });
          this.onSelectNote(note);
        } else if (e.target.classList.contains('nc-reply-form')) {
          const id = e.target.dataset.id;
          const note = this.notes.find((n) => n.id === id);
          const inp = e.target.querySelector('.nc-reply-input');
          const text = inp ? inp.value.trim() : '';
          if (!note || !text) return;
          if (!Array.isArray(note.replies)) note.replies = [];
          note.replies.push({ author: 'Reviewer', text, createdAt: new Date().toISOString() });
          this.replyingNoteId = null;
          this.renderList();
          this.onDataChanged({ persist: true });
        }
      });

      // Composer events
      this.el.composerStamp.addEventListener('click', () => {
        if (!this.hasVideo) return;
        this.onPauseVideo();
        this.stampCurrentFrame();
      });

      this.el.btnDrawToggle.addEventListener('click', () => this.toggleComposerDrawing());

      if (this.el.btnResumeToggle) {
        this.el.btnResumeToggle.addEventListener('click', (e) => {
          if (e.detail > 0) this.el.btnResumeToggle.blur();
          this.resumeAfterAdd = !this.resumeAfterAdd;
          this._syncResumeToggleUi();
          this.onResumePrefChange(this.resumeAfterAdd);
        });
      }

      this.el.composerText.addEventListener('input', () => {
        autoGrowTextarea(this.el.composerText);
        if (this.el.composerText.value.length > 0 && !this.composerStamped) {
          this.onPauseVideo();
          this.stampCurrentFrame();
        }
        this._syncComposerResetBtn();
      });

      this.el.composerText.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          this.saveComposer({ forceResume: e.shiftKey });
          return;
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey) {
          if (this.uiMode === 'easy' && (e.key === '1' || e.key === '2')) {
            e.preventDefault();
            this.setComposerEasyKind(e.key === '2' ? 'praise' : 'change');
          } else if (this.uiMode === 'advanced' && ['1', '2', '3', '4'].includes(e.key)) {
            e.preventDefault();
            const prio = PRIORITY_IDS[Number(e.key) - 1];
            if (prio) this.setComposerPriority(prio);
          }
        }
      });

      this.el.composerEasyKind.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (btn) this.setComposerEasyKind(btn.dataset.kind);
      });

      this.el.composerPriority.addEventListener('click', (e) => {
        const chip = e.target.closest('.chip');
        if (chip) this.setComposerPriority(chip.dataset.priority);
      });

      this.el.composerCategory.addEventListener('click', (e) => {
        const chip = e.target.closest('.chip');
        if (chip) this.setComposerCategory(chip.dataset.category);
      });

      this.el.btnComposerSave.addEventListener('click', () => this.saveComposer());
      this.el.btnComposerClear.addEventListener('click', () => this.resetComposer());
    }
  }

  Cutmark.NotesController = NotesController;
})(window);
