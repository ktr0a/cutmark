/* Cutmark — review notes sidebar, filters, inline thumbnails, replies, undo delete, and frame-stamping composer */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const { uid, escapeHtml, formatTimecode, formatShortTime } = Cutmark.utils;

  const PRIORITY_IDS = Cutmark.PRIORITIES.map((p) => p.id);
  const CATEGORY_IDS = Cutmark.CATEGORIES.map((c) => c.id);
  const STATUS_IDS = Cutmark.STATUSES.map((s) => s.id);

  class NotesController {
    constructor(opts) {
      this.el = opts.elements;
      this.onPauseVideo = opts.onPauseVideo || (() => {});
      this.onGetPlayhead = opts.onGetPlayhead || (() => ({ frame: 0, range: { inFrame: null, outFrame: null } }));
      this.onCaptureThumbnail = opts.onCaptureThumbnail || (() => null);
      this.onSelectNote = opts.onSelectNote || (() => {});
      this.onDataChanged = opts.onDataChanged || (() => {});
      this.onFiltersChanged = opts.onFiltersChanged || (() => {});
      this.onDrawModeRequest = opts.onDrawModeRequest || (() => {});
      this.onClearRange = opts.onClearRange || (() => {});

      this.hasVideo = false;
      this.fps = 30;
      this.notes = [];
      this.general = '';
      this.activeNoteId = null;
      this.editingNoteId = null;
      this.replyingNoteId = null;

      this.filters = { status: 'all', priority: 'all', category: 'all', query: '' };

      // Composer state
      this.composerStamped = false;
      this.composerFrame = 0;
      this.composerEndFrame = null;
      this.composerPriority = 'should';
      this.composerCategory = 'other';
      this.composerStrokes = [];
      this.composerDrawing = false;

      // Inline edit drawing state
      this.editStrokes = [];
      this.editDrawing = false;

      // Undo delete
      this._deletedNote = null;
      this._undoTimer = null;

      this._bindEvents();
      this._setComposerEnabled(false);
    }

    isDrawingActive() {
      return this.composerDrawing || this.editDrawing;
    }

    setSession({ hasVideo = true, fps = 30, general = '', notes = [], filters = null } = {}) {
      this.hasVideo = Boolean(hasVideo);
      this.fps = fps || 30;
      this.notes = this._sortNotes(notes || []);
      this.general = general || '';
      this.el.generalInput.value = this.general;

      this.activeNoteId = null;
      this.editingNoteId = null;
      this.replyingNoteId = null;
      this._hideUndo();
      this.resetComposer();
      this._setComposerEnabled(this.hasVideo);

      if (filters) {
        this.filters = {
          status: STATUS_IDS.includes(filters.status) ? filters.status : 'all',
          priority: PRIORITY_IDS.includes(filters.priority) ? filters.priority : 'all',
          category: CATEGORY_IDS.includes(filters.category) ? filters.category : 'all',
          query: typeof filters.query === 'string' ? filters.query : '',
        };
        this._syncFilterUi();
      }

      this.renderList();
      this.onDataChanged({ persist: false });
    }

    updateFps(newFps) {
      this.fps = newFps || this.fps;
      this._renderStampChip();
      this.renderList();
    }

    _setComposerEnabled(enabled) {
      this.el.composerText.disabled = !enabled;
      this.el.btnDrawToggle.disabled = !enabled;
      this.el.btnComposerSave.disabled = !enabled;
      this.el.composerStamp.disabled = !enabled;
      if (this.el.btnTransportDraw) this.el.btnTransportDraw.disabled = !enabled;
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
      const { status, priority, category, query } = this.filters;
      const q = (query || '').trim().toLowerCase();
      return this.notes.filter((n) => {
        if (status !== 'all' && n.status !== status) return false;
        if (priority !== 'all' && n.priority !== priority) return false;
        if (category !== 'all' && n.category !== category) return false;
        if (q) {
          const hay = [
            n.text || '',
            n.category || '',
            n.priority || '',
            formatTimecode(n.frame, this.fps),
            ...(Array.isArray(n.replies) ? n.replies.map((r) => r.text || '') : []),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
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
        this.onDrawModeRequest(false, this.composerStrokes);
        this.composerDrawing = false;
        if (this.composerStrokes.length === 0 && !this.el.composerText.value.trim()) {
          this.composerStamped = false;
          const { frame, range } = this.onGetPlayhead();
          this.onPlayheadUpdate(frame, range);
        }
        this._syncComposerDrawUi();
      }
      if (this.editDrawing) {
        this.onDrawModeRequest(false, this.editStrokes);
        this.editDrawing = false;
        const btn = this.el.list.querySelector('.nc-edit-draw-btn');
        if (btn) btn.classList.remove('is-active');
        this._syncComposerDrawUi();
      }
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
        textEl.textContent = `${prefix} ${startTc} (#${this.composerFrame})`;
      }
      chip.classList.toggle('is-stamped', this.composerStamped);
    }

    _syncComposerDrawUi() {
      this.el.btnDrawToggle.classList.toggle('is-active', this.composerDrawing);
      if (this.el.btnTransportDraw) {
        this.el.btnTransportDraw.classList.toggle('is-active', this.composerDrawing || this.editDrawing);
      }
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
      this.onDrawModeRequest(this.composerDrawing, this.composerStrokes);
    }

    _syncComposerResetBtn() {
      const hasDraft = Boolean(
        this.el.composerText.value.trim() || this.composerStrokes.length > 0 || this.composerStamped,
      );
      this.el.btnComposerClear.classList.toggle('hidden', !hasDraft);
    }

    resetComposer() {
      this.el.composerText.value = '';
      this.composerStamped = false;
      this.composerStrokes = [];
      if (this.composerDrawing) {
        this.composerDrawing = false;
        this.onDrawModeRequest(false, []);
      }
      const { frame, range } = this.onGetPlayhead();
      this.onPlayheadUpdate(frame, range);
      this._syncComposerDrawUi();
      this._syncComposerResetBtn();
    }

    focusComposer() {
      if (!this.hasVideo) return;
      this.el.composerText.focus();
    }

    setComposerPriority(prio) {
      if (!PRIORITY_IDS.includes(prio)) return;
      this.composerPriority = prio;
      for (const btn of this.el.composerPriority.querySelectorAll('.chip')) {
        btn.classList.toggle('is-selected', btn.dataset.priority === prio);
      }
    }

    setComposerCategory(cat) {
      if (!CATEGORY_IDS.includes(cat)) return;
      this.composerCategory = cat;
      for (const btn of this.el.composerCategory.querySelectorAll('.chip')) {
        btn.classList.toggle('is-selected', btn.dataset.category === cat);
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

    saveComposer() {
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

      // Capture an immediate thumbnail for the note card if we're currently on that frame
      const { frame: liveFrame } = this.onGetPlayhead();
      const thumbUrl = Math.abs(liveFrame - frame) <= 2 ? this.onCaptureThumbnail(strokes) : null;

      const note = {
        id: uid(),
        frame,
        endFrame,
        text,
        priority: this.composerPriority,
        category: this.composerCategory,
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
      this.onSelectNote(note, { keepPaused: true });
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

    _syncFilterUi() {
      for (const btn of this.el.statusPills.querySelectorAll('.fpill')) {
        btn.classList.toggle('is-active', btn.dataset.status === this.filters.status);
      }
      for (const btn of this.el.priorityPills.querySelectorAll('.fpill')) {
        btn.classList.toggle('is-active', btn.dataset.priority === this.filters.priority);
      }
      this.el.filterCategory.value = this.filters.category;
      if (this.el.filterSearch) this.el.filterSearch.value = this.filters.query;
    }

    renderList() {
      const filtered = this.getFilteredNotes();
      const total = this.notes.length;
      this.el.notesCount.textContent =
        filtered.length === total
          ? `${total} ${total === 1 ? 'note' : 'notes'}`
          : `${filtered.length} of ${total} notes`;

      const container = this.el.list;
      if (!filtered.length) {
        const msg = !this.hasVideo
          ? 'Open a video to start adding frame-accurate notes.'
          : total === 0
            ? 'No notes yet. Press C or start typing below to pin a frame.'
            : 'No notes match the current filter.';
        container.innerHTML = `<div class="notes-empty">${escapeHtml(msg)}</div>`;
        return;
      }

      container.innerHTML = filtered.map((n) => this._renderCard(n)).join('');
    }

    _renderCard(n) {
      const isActive = n.id === this.activeNoteId;
      const isEditing = n.id === this.editingNoteId;
      const isReplying = n.id === this.replyingNoteId;

      const startTc = formatTimecode(n.frame, this.fps);
      const tcLabel =
        n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame
          ? `${startTc}–${formatTimecode(n.endFrame, this.fps)}`
          : startTc;

      const prioObj = Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should;
      const hasStrokes = Array.isArray(n.strokes) && n.strokes.length > 0;
      const statusLabel = n.status === 'resolved' ? 'Resolved' : n.status === 'skipped' ? 'Skipped' : 'Open';

      const thumbHtml =
        n._thumbUrl && !isEditing
          ? `<div class="nc-thumb-wrap"><img class="nc-thumb" src="${n._thumbUrl}" alt="Frame at ${escapeHtml(startTc)}">${
              hasStrokes ? `<span class="nc-thumb-draw">${n.strokes.length} mark${n.strokes.length === 1 ? '' : 's'}</span>` : ''
            }</div>`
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

      const replyFormHtml = isReplying
        ? `<form class="nc-reply-form" data-id="${escapeHtml(n.id)}">
            <input class="nc-reply-input" type="text" placeholder="Add follow-up note…" required>
            <button class="btn btn-primary btn-xs" type="submit">Add</button>
            <button class="btn btn-ghost btn-xs" type="button" data-action="cancel-reply">Cancel</button>
          </form>`
        : '';

      const bodyOrEditHtml = isEditing
        ? `<form class="nc-edit-form" data-id="${escapeHtml(n.id)}">
            <textarea class="nc-edit-text" rows="3">${escapeHtml(n.text)}</textarea>
            <div class="nc-edit-row">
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
              <button class="btn btn-xs btn-secondary nc-edit-draw-btn ${this.editDrawing ? 'is-active' : ''}" type="button" data-action="edit-draw">
                Draw (<span class="nc-edit-strokes-count">${this.editStrokes.length}</span>)
              </button>
            </div>
            <div class="nc-edit-row">
              <button class="btn btn-primary btn-xs" type="submit">Save changes</button>
              <button class="btn btn-ghost btn-xs" type="button" data-action="cancel-edit">Cancel</button>
            </div>
          </form>`
        : `<div class="nc-content">
            ${thumbHtml}
            <div class="nc-body">${escapeHtml(n.text || '(drawing only)')}</div>
          </div>`;

      return `<article class="note-card ${isActive ? 'is-active' : ''} is-status-${escapeHtml(n.status)}"
                       data-id="${escapeHtml(n.id)}" data-priority="${escapeHtml(n.priority)}" role="listitem">
        <div class="nc-head">
          <div class="nc-head-left">
            <span class="nc-tc" title="Frame #${n.frame}">${escapeHtml(tcLabel)}</span>
            <span class="nc-prio-tag prio-${escapeHtml(n.priority)}">${escapeHtml(prioObj.label)}</span>
            <span class="nc-cat-tag">${escapeHtml(n.category)}</span>
            ${hasStrokes && !n._thumbUrl ? `<span class="nc-draw-pill">${n.strokes.length} mark${n.strokes.length === 1 ? '' : 's'}</span>` : ''}
            ${n.status !== 'open' ? `<span class="nc-status-tag status-${escapeHtml(n.status)}">${escapeHtml(statusLabel)}</span>` : ''}
          </div>
          <div class="nc-actions">
            <button class="nc-act-btn" type="button" data-action="toggle-resolve" title="${n.status === 'resolved' ? 'Reopen note' : 'Mark resolved'}">${n.status === 'resolved' ? 'Reopen' : 'Done'}</button>
            <button class="nc-act-btn" type="button" data-action="reply" title="Add follow-up">Reply</button>
            <button class="nc-act-btn" type="button" data-action="edit" title="Edit note or drawing">Edit</button>
            <button class="nc-act-btn is-danger" type="button" data-action="delete" title="Delete note">Del</button>
          </div>
        </div>
        ${bodyOrEditHtml}
        ${repliesHtml}
        ${replyFormHtml}
      </article>`;
    }

    _bindEvents() {
      this.el.btnGeneralToggle.addEventListener('click', () => {
        const collapsed = this.el.generalBody.classList.toggle('is-collapsed');
        this.el.btnGeneralToggle.setAttribute('aria-expanded', String(!collapsed));
        this.el.btnGeneralToggle.querySelector('.chevron').textContent = collapsed ? '▸' : '▾';
      });

      let genTimer = null;
      this.el.generalInput.addEventListener('input', () => {
        this.general = this.el.generalInput.value;
        if (genTimer) clearTimeout(genTimer);
        genTimer = setTimeout(() => this.onDataChanged({ persist: true }), 400);
      });

      this.el.statusPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.fpill');
        if (!btn) return;
        this.filters.status = btn.dataset.status;
        this._syncFilterUi();
        this.renderList();
        this.onFiltersChanged(this.filters, this.getFilteredNotes());
      });

      this.el.priorityPills.addEventListener('click', (e) => {
        const btn = e.target.closest('.fpill');
        if (!btn) return;
        this.filters.priority = btn.dataset.priority;
        this._syncFilterUi();
        this.renderList();
        this.onFiltersChanged(this.filters, this.getFilteredNotes());
      });

      this.el.filterCategory.addEventListener('change', () => {
        this.filters.category = this.el.filterCategory.value;
        this.el.filterCategory.blur();
        this.renderList();
        this.onFiltersChanged(this.filters, this.getFilteredNotes());
      });

      if (this.el.filterSearch) {
        this.el.filterSearch.addEventListener('input', () => {
          this.filters.query = this.el.filterSearch.value;
          this.renderList();
          this.onFiltersChanged(this.filters, this.getFilteredNotes());
        });
      }

      this.el.btnUndoDelete.addEventListener('click', () => this._undoDelete());
      this.el.btnUndoDismiss.addEventListener('click', () => this._hideUndo());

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
          } else if (action === 'toggle-resolve') {
            note.status = note.status === 'resolved' ? 'open' : 'resolved';
            this.renderList();
            this.onDataChanged({ persist: true });
          } else if (action === 'edit') {
            this.stopDrawingMode();
            this.editingNoteId = note.id;
            this.replyingNoteId = null;
            this.editStrokes = Array.isArray(note.strokes)
              ? note.strokes.map((s) => ({ ...s, points: s.points ? s.points.map((p) => [...p]) : [] }))
              : [];
            this.activeNoteId = note.id;
            this.onSelectNote(note);
            this.renderList();
            const ta = this.el.list.querySelector('.nc-edit-text');
            if (ta) ta.focus();
          } else if (action === 'cancel-edit') {
            this.stopDrawingMode();
            this.editingNoteId = null;
            this.renderList();
            this.onSelectNote(note);
          } else if (action === 'edit-draw') {
            this.onPauseVideo();
            this.editDrawing = !this.editDrawing;
            actBtn.classList.toggle('is-active', this.editDrawing);
            this.onDrawModeRequest(this.editDrawing, this.editStrokes);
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

      this.el.list.addEventListener('submit', (e) => {
        e.preventDefault();
        if (e.target.classList.contains('nc-edit-form')) {
          if (this.editDrawing) this.stopDrawingMode();
          const id = e.target.dataset.id;
          const note = this.notes.find((n) => n.id === id);
          if (!note) return;
          note.text = e.target.querySelector('.nc-edit-text').value.trim();
          note.priority = e.target.querySelector('[name="priority"]').value;
          note.category = e.target.querySelector('[name="category"]').value;
          note.status = e.target.querySelector('[name="status"]').value;
          note.strokes = this.editStrokes.map((s) => ({
            ...s,
            points: s.points ? s.points.map((p) => [...p]) : [],
          }));
          const { frame: liveFrame } = this.onGetPlayhead();
          if (Math.abs(liveFrame - note.frame) <= 2) {
            const thumb = this.onCaptureThumbnail(note.strokes);
            if (thumb) note._thumbUrl = thumb;
          }
          this.editingNoteId = null;
          this.renderList();
          this.onDataChanged({ persist: true });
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
      if (this.el.btnTransportDraw) {
        this.el.btnTransportDraw.addEventListener('click', () => this.toggleComposerDrawing());
      }

      this.el.composerText.addEventListener('input', () => {
        if (this.el.composerText.value.length > 0 && !this.composerStamped) {
          this.onPauseVideo();
          this.stampCurrentFrame();
        }
        this._syncComposerResetBtn();
      });

      this.el.composerText.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          this.saveComposer();
          return;
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey && ['1', '2', '3', '4'].includes(e.key)) {
          e.preventDefault();
          const prio = PRIORITY_IDS[Number(e.key) - 1];
          if (prio) this.setComposerPriority(prio);
        }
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
