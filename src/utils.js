/* Cutmark — shared utilities, constants, timecode math, and resilient local persistence */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});

  Cutmark.VERSION = '3.0.0';

  Cutmark.PRIORITIES = [
    { id: 'must', label: 'Must', color: '#e05252', shortcut: '1' },
    { id: 'should', label: 'Should', color: '#e3a038', shortcut: '2' },
    { id: 'nice', label: 'Nice', color: '#56a8e8', shortcut: '3' },
    { id: 'praise', label: 'Praise', color: '#4ec27a', shortcut: '4' },
  ];

  Cutmark.PRIORITY_MAP = Object.fromEntries(Cutmark.PRIORITIES.map((p) => [p.id, p]));

  // Easy-mode projection: 2 clear note kinds (Change vs Praise) with zero data loss
  Cutmark.EASY_KINDS = [
    { id: 'change', label: 'Change', color: '#e3a038', shortcut: '1' },
    { id: 'praise', label: 'Praise', color: '#4ec27a', shortcut: '2' },
  ];

  Cutmark.CATEGORIES = [
    { id: 'pacing', label: 'Pacing' },
    { id: 'story', label: 'Story' },
    { id: 'sound', label: 'Sound' },
    { id: 'visual', label: 'Visual' },
    { id: 'captions', label: 'Captions' },
    { id: 'color', label: 'Color' },
    { id: 'other', label: 'Other' },
  ];

  Cutmark.STATUSES = [
    { id: 'open', label: 'Open' },
    { id: 'resolved', label: 'Resolved' },
    { id: 'skipped', label: 'Skipped' },
  ];

  Cutmark.FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

  function noteEasyKind(note) {
    return note && note.priority === 'praise' ? 'praise' : 'change';
  }

  function noteDisplayColor(note, uiMode) {
    if (!note) return '#e3a038';
    if (uiMode === 'easy') {
      return note.priority === 'praise' ? '#4ec27a' : '#e3a038';
    }
    const prio = Cutmark.PRIORITY_MAP[note.priority] || Cutmark.PRIORITY_MAP.should;
    return prio.color;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'n_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    }
    return 'n_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatLocalDateTag(date = new Date()) {
    const d = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function sanitizeLine(str) {
    return String(str ?? '')
      .replace(/[\r\n]+/g, ' ')
      .trim();
  }

  function sanitizeMdInline(str) {
    return String(str ?? '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/`/g, "'")
      .replace(/\*{2,}/g, '*')
      .trim();
  }

  function formatTimecode(frame, fps) {
    const fpsInt = Math.max(1, Math.round(fps || 30));
    const f = Math.max(0, Math.round(frame || 0));
    const totalSec = Math.floor(f / fpsInt);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const remFrames = f % fpsInt;
    const padF = fpsInt >= 100 ? 3 : 2;
    const fStr = String(remFrames).padStart(padF, '0');
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${fStr}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}.${fStr}`;
  }

  function formatTimecodeFilename(frame, fps) {
    return formatTimecode(frame, fps).replace(/[:.]/g, '-');
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function formatFps(fps) {
    const n = Number(fps) || 30;
    return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)));
  }

  /**
   * Parse timecode or frame string into an integer frame index.
   * Supports: "#120", "f120", "120", "1:23.45", "1:23:45", "1:23", "0:01:23.45", "12.5s"
   */
  function parseTimecode(raw, fps, maxFrame) {
    if (typeof raw !== 'string') return null;
    const str = raw.trim();
    if (!str) return null;

    const fpsNum = fps > 0 ? fps : 30;
    const fpsInt = Math.max(1, Math.round(fpsNum));
    const limit = Number.isFinite(maxFrame) ? maxFrame : Infinity;

    const frameMatch = str.match(/^[#fF]?(\d+)$/);
    if (frameMatch) {
      return clamp(parseInt(frameMatch[1], 10), 0, limit);
    }

    const secMatch = str.match(/^(\d+(?:\.\d+)?)s$/i) || str.match(/^(\d+\.\d+)$/);
    if (secMatch) {
      return clamp(Math.round(parseFloat(secMatch[1]) * fpsNum), 0, limit);
    }

    const tcMatch = str.match(/^(?:(\d+):)?(\d+):(\d{1,2})(?:[.:](\d+))?$/);
    if (tcMatch) {
      const hours = tcMatch[1] ? parseInt(tcMatch[1], 10) : 0;
      const mins = parseInt(tcMatch[2], 10);
      const secs = parseInt(tcMatch[3], 10);
      const frames = tcMatch[4] ? parseInt(tcMatch[4], 10) : 0;
      const total = (hours * 3600 + mins * 60 + secs) * fpsInt + frames;
      return clamp(total, 0, limit);
    }

    return null;
  }

  function slugify(name) {
    const base = String(name || 'video').replace(/\.[^.]+$/, '');
    const cleaned = base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return cleaned || 'video';
  }

  function formatShortDate(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function formatShortTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'number', 'email', 'url', 'password', 'tel']);

  /**
   * True only when keyboard focus is inside a text-entry control or dropdown.
   * Excludes range sliders, checkboxes, and radio inputs so playback hotkeys stay responsive.
   */
  function isEditableElement(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const type = String(el.type || 'text').toLowerCase();
      return TEXT_INPUT_TYPES.has(type);
    }
    return false;
  }

  function isInteractiveControl(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'A') return true;
    if (tag === 'INPUT') {
      const type = String(el.type || '').toLowerCase();
      return type === 'checkbox' || type === 'radio' || type === 'button' || type === 'submit';
    }
    const role = el.getAttribute && el.getAttribute('role');
    return role === 'button' || role === 'menuitem' || role === 'tab' || role === 'radio';
  }

  function videoFingerprint(file) {
    if (!file) return 'unknown';
    return `${file.name}__${file.size}__${file.lastModified || 0}`;
  }

  // LocalStorage persistence with clean pruning & quota recovery
  const SESSION_PREFIX = 'cutmark_v1:session:';
  const PLAYHEAD_PREFIX = 'cutmark_v1:playhead:';
  const INDEX_KEY = 'cutmark_v1:index';
  const PREFS_KEY = 'cutmark_v1:prefs';
  const MAX_SAVED_SESSIONS = 16;

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function safeRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }

  function writeJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch {
      return false;
    }
  }

  function listSavedSessions() {
    const idx = readJson(INDEX_KEY, []);
    return Array.isArray(idx) ? idx : [];
  }

  function loadSession(fingerprint) {
    if (!fingerprint) return null;
    const data = readJson(`${SESSION_PREFIX}${fingerprint}`, null);
    if (!data) return null;
    const ph = readJson(`${PLAYHEAD_PREFIX}${fingerprint}`, null);
    if (ph && typeof ph.frame === 'number') {
      data.prefs = { ...(data.prefs || {}), frame: ph.frame };
    }
    return data;
  }

  /**
   * Look up the most recently updated saved session matching an exact videoName
   * (useful when a video is re-exported with the same filename).
   */
  function findSessionByFileName(videoName, excludeFingerprint) {
    if (!videoName) return null;
    const lower = videoName.toLowerCase();
    const idx = listSavedSessions();
    const match = idx.find(
      (item) =>
        item.fingerprint !== excludeFingerprint &&
        typeof item.videoName === 'string' &&
        item.videoName.toLowerCase() === lower &&
        item.noteCount > 0,
    );
    return match ? loadSession(match.fingerprint) : null;
  }

  function savePlayhead(fingerprint, frame) {
    if (!fingerprint || !Number.isFinite(frame)) return;
    writeJson(`${PLAYHEAD_PREFIX}${fingerprint}`, { frame: Math.max(0, Math.round(frame)) });
  }

  function saveSession(fingerprint, sessionData) {
    if (!fingerprint || !sessionData) return false;
    const leanNotes = (sessionData.notes || []).map((n) => {
      const copy = { ...n };
      delete copy._thumbUrl;
      return copy;
    });
    const toStore = {
      version: Cutmark.VERSION,
      fingerprint,
      videoName: sessionData.videoName || 'Untitled video',
      videoSize: sessionData.videoSize || 0,
      width: sessionData.width || 0,
      height: sessionData.height || 0,
      duration: sessionData.duration || 0,
      fps: sessionData.fps || 30,
      roundTitle: sessionData.roundTitle || '',
      general: sessionData.general || '',
      notes: leanNotes,
      prefs: sessionData.prefs || {},
      updatedAt: new Date().toISOString(),
    };

    const sessionKey = `${SESSION_PREFIX}${fingerprint}`;
    let ok = writeJson(sessionKey, toStore);

    // On QuotaExceededError, evict oldest non-current sessions and retry
    if (!ok) {
      const existing = listSavedSessions();
      const evictable = existing.filter((item) => item && item.fingerprint && item.fingerprint !== fingerprint);
      const evictedFingerprints = new Set();
      while (!ok && evictable.length > 0) {
        const oldest = evictable.pop();
        safeRemove(`${SESSION_PREFIX}${oldest.fingerprint}`);
        safeRemove(`${PLAYHEAD_PREFIX}${oldest.fingerprint}`);
        evictedFingerprints.add(oldest.fingerprint);
        ok = writeJson(sessionKey, toStore);
      }
      if (evictedFingerprints.size > 0) {
        writeJson(
          INDEX_KEY,
          existing.filter((item) => item && !evictedFingerprints.has(item.fingerprint)),
        );
      }
    }

    if (ok) {
      const idx = listSavedSessions().filter((item) => item.fingerprint !== fingerprint);
      idx.unshift({
        fingerprint,
        videoName: toStore.videoName,
        videoSize: toStore.videoSize,
        duration: toStore.duration,
        noteCount: leanNotes.length,
        openCount: leanNotes.filter((n) => n.status === 'open').length,
        updatedAt: toStore.updatedAt,
      });
      // Cleanly remove evicted session data so localStorage never leaks quota
      const kept = idx.slice(0, MAX_SAVED_SESSIONS);
      const evicted = idx.slice(MAX_SAVED_SESSIONS);
      for (const item of evicted) {
        if (item && item.fingerprint) {
          safeRemove(`${SESSION_PREFIX}${item.fingerprint}`);
          safeRemove(`${PLAYHEAD_PREFIX}${item.fingerprint}`);
        }
      }
      writeJson(INDEX_KEY, kept);
    }
    return ok;
  }

  function deleteSavedSession(fingerprint) {
    if (!fingerprint) return;
    safeRemove(`${SESSION_PREFIX}${fingerprint}`);
    safeRemove(`${PLAYHEAD_PREFIX}${fingerprint}`);
    const idx = listSavedSessions().filter((item) => item.fingerprint !== fingerprint);
    writeJson(INDEX_KEY, idx);
  }

  function loadGlobalPrefs() {
    const raw = readJson(PREFS_KEY, {});
    return {
      ...raw,
      uiMode: raw.uiMode === 'advanced' ? 'advanced' : 'easy',
      resumeAfterAdd: Boolean(raw.resumeAfterAdd),
      enterToSubmit: raw.enterToSubmit !== false,
      compactCards: Boolean(raw.compactCards),
      sidebarWidth: Number.isFinite(Number(raw.sidebarWidth)) ? clamp(Number(raw.sidebarWidth), 300, 520) : null,
    };
  }

  function saveGlobalPrefs(patch) {
    const cur = readJson(PREFS_KEY, {});
    writeJson(PREFS_KEY, { ...cur, ...patch });
  }

  /**
   * Validate and sanitize imported note objects from a session JSON file.
   */
  function normalizeImportedNotes(rawNotes, maxFrame) {
    if (!Array.isArray(rawNotes)) return null;
    const validPrio = new Set(Cutmark.PRIORITIES.map((p) => p.id));
    const validCat = new Set(Cutmark.CATEGORIES.map((c) => c.id));
    const validStatus = new Set(Cutmark.STATUSES.map((s) => s.id));
    const validTools = new Set(['pen', 'arrow', 'rect', 'ellipse', 'text']);
    const seenIds = new Set();
    const limit = Number.isFinite(maxFrame) ? maxFrame : Infinity;

    return rawNotes
      .filter((n) => n && typeof n === 'object')
      .map((n) => {
        let id = typeof n.id === 'string' && n.id.trim() ? n.id.trim() : uid();
        if (seenIds.has(id)) id = uid();
        seenIds.add(id);

        const rawFrame = Number(n.frame);
        const frame = Number.isFinite(rawFrame) ? clamp(Math.round(rawFrame), 0, limit) : 0;

        const rawEnd = n.endFrame !== undefined ? n.endFrame : n.end_frame;
        let endFrame = null;
        if (rawEnd !== null && rawEnd !== undefined && rawEnd !== '') {
          const parsedEnd = Number(rawEnd);
          if (Number.isFinite(parsedEnd)) {
            const clampedEnd = clamp(Math.round(parsedEnd), 0, limit);
            if (clampedEnd > frame) endFrame = clampedEnd;
          }
        }

        const rawPrio = n.priority ?? n.severity;
        const priority = validPrio.has(rawPrio) ? rawPrio : 'should';
        const category = validCat.has(n.category) ? n.category : 'other';
        const status = validStatus.has(n.status) ? n.status : 'open';

        const strokes = Array.isArray(n.strokes)
          ? n.strokes
              .filter((s) => s && typeof s === 'object' && validTools.has(s.tool) && Array.isArray(s.points))
              .map((s) => {
                const pts = s.points
                  .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
                  .map((p) => [clamp(Number(p[0]), 0, 1), clamp(Number(p[1]), 0, 1)]);
                const out = {
                  tool: s.tool,
                  color: typeof s.color === 'string' && s.color.trim() ? s.color.trim() : '#ff453a',
                  width: Number.isFinite(Number(s.width)) && Number(s.width) > 0 ? clamp(Number(s.width), 0.001, 0.05) : 0.006,
                  points: pts,
                };
                if (s.tool === 'text') out.text = typeof s.text === 'string' ? s.text : '';
                return out;
              })
              .filter((s) => s.points.length > 0)
          : [];

        const replies = Array.isArray(n.replies)
          ? n.replies
              .filter((r) => r && typeof r === 'object' && typeof r.text === 'string' && r.text.trim())
              .map((r) => ({
                author: typeof r.author === 'string' && r.author.trim() ? r.author.trim() : 'Reviewer',
                text: r.text.trim(),
                createdAt: r.createdAt || r.created || new Date().toISOString(),
              }))
          : [];

        return {
          id,
          frame,
          endFrame,
          text: typeof n.text === 'string' ? n.text : '',
          priority,
          category,
          status,
          strokes,
          replies,
          createdAt: n.createdAt || n.created || new Date().toISOString(),
        };
      });
  }

  async function copyTextToClipboard(text) {
    const str = String(text ?? '');
    const prevFocus = typeof document !== 'undefined' ? document.activeElement : null;
    if (global.isSecureContext && typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(str);
        return true;
      } catch {
        // fallback below
      }
    }
    const ta = document.createElement('textarea');
    ta.readOnly = true;
    ta.value = str;
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    try {
      ta.focus({ preventScroll: true });
    } catch {
      ta.focus();
    }
    ta.setSelectionRange(0, str.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
      try {
        prevFocus.focus({ preventScroll: true });
      } catch {
        prevFocus.focus();
      }
    }
    return ok;
  }

  Cutmark.utils = {
    clamp,
    uid,
    escapeHtml,
    formatLocalDateTag,
    sanitizeMdInline,
    sanitizeLine,
    noteEasyKind,
    noteDisplayColor,
    formatTimecode,
    formatTimecodeFilename,
    formatDuration,
    formatFileSize,
    formatFps,
    parseTimecode,
    slugify,
    formatShortDate,
    formatShortTime,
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
  };
})(window);
