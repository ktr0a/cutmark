/* Cutmark — shared utilities, constants, timecode math, and local session persistence */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});

  Cutmark.VERSION = '1.0.0';

  Cutmark.PRIORITIES = [
    { id: 'must', label: 'Must', color: '#e05252', shortcut: '1' },
    { id: 'should', label: 'Should', color: '#e3a038', shortcut: '2' },
    { id: 'nice', label: 'Nice', color: '#56a8e8', shortcut: '3' },
    { id: 'praise', label: 'Praise', color: '#4ec27a', shortcut: '4' },
  ];

  Cutmark.PRIORITY_MAP = Object.fromEntries(Cutmark.PRIORITIES.map((p) => [p.id, p]));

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

  Cutmark.FPS_PRESETS = [23.976, 24, 25, 29.97, 30, 50, 60];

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

  function formatSecondsPrecise(seconds) {
    if (!Number.isFinite(seconds)) return '0.00s';
    return `${seconds.toFixed(2)}s`;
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

  function isEditableElement(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function videoFingerprint(file) {
    if (!file) return 'unknown';
    return `${file.name}__${file.size}__${file.lastModified || 0}`;
  }

  // LocalStorage persistence for review sessions
  const SESSION_PREFIX = 'cutmark_v1:session:';
  const INDEX_KEY = 'cutmark_v1:index';
  const PREFS_KEY = 'cutmark_v1:prefs';

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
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
    return readJson(`${SESSION_PREFIX}${fingerprint}`, null);
  }

  function saveSession(fingerprint, sessionData) {
    if (!fingerprint || !sessionData) return false;
    // Strip heavy thumbnail data URLs before persisting to localStorage to stay well under quota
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

    const ok = writeJson(`${SESSION_PREFIX}${fingerprint}`, toStore);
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
      writeJson(INDEX_KEY, idx.slice(0, 16));
    }
    return ok;
  }

  function deleteSavedSession(fingerprint) {
    if (!fingerprint) return;
    try {
      localStorage.removeItem(`${SESSION_PREFIX}${fingerprint}`);
    } catch {
      // ignore
    }
    const idx = listSavedSessions().filter((item) => item.fingerprint !== fingerprint);
    writeJson(INDEX_KEY, idx);
  }

  function loadGlobalPrefs() {
    return readJson(PREFS_KEY, {});
  }

  function saveGlobalPrefs(patch) {
    const cur = loadGlobalPrefs();
    writeJson(PREFS_KEY, { ...cur, ...patch });
  }

  Cutmark.utils = {
    clamp,
    uid,
    escapeHtml,
    formatTimecode,
    formatTimecodeFilename,
    formatDuration,
    formatSecondsPrecise,
    formatFileSize,
    formatFps,
    parseTimecode,
    slugify,
    formatShortDate,
    formatShortTime,
    isEditableElement,
    videoFingerprint,
    listSavedSessions,
    loadSession,
    saveSession,
    deleteSavedSession,
    loadGlobalPrefs,
    saveGlobalPrefs,
  };
})(window);
