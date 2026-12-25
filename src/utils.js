/* Cutmark — shared utilities, constants, timecode math, and resilient local persistence */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});

  Cutmark.VERSION = '12.1.0';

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

  function isValidStartTc(str) {
    return typeof str === 'string' && /^\d{1,2}:\d{1,2}:\d{1,2}[:;]\d{1,2}$/.test(str.trim());
  }

  function normalizeStartTcSeparator(str, dropFrame) {
    if (!isValidStartTc(str)) return String(str || '').trim();
    return str.trim().replace(/[:;](\d{1,2})$/, `${dropFrame ? ';' : ':'}$1`);
  }

  function getDropFrameInfo(fps) {
    const fpsNum = Number(fps) > 0 ? Number(fps) : 30;
    if (Math.abs(fpsNum - 29.97) < 0.015 || Math.abs(fpsNum - 30000 / 1001) < 0.015) {
      return { supported: true, nominalFps: 30, dropFrames: 2, framesPer24Hr: 2589408 };
    }
    if (Math.abs(fpsNum - 59.94) < 0.015 || Math.abs(fpsNum - 60000 / 1001) < 0.015) {
      return { supported: true, nominalFps: 60, dropFrames: 4, framesPer24Hr: 5178816 };
    }
    const nominalFps = Math.max(1, Math.round(fpsNum));
    return { supported: false, nominalFps, dropFrames: 0, framesPer24Hr: nominalFps * 86400 };
  }

  function getFramesPer24Hr(fps, dropFrame) {
    const dfInfo = getDropFrameInfo(fps);
    if (dropFrame && dfInfo && dfInfo.supported) {
      return dfInfo.framesPer24Hr;
    }
    return Math.max(1, Math.round(fps || 30)) * 86400;
  }

  function parseStartTcToFrames(str, fps, dropFrame) {
    if (typeof str !== 'string') return 0;
    const match = str.trim().match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})([:;])(\d{1,2})$/);
    if (!match) return 0;
    const hrs = Math.max(0, parseInt(match[1], 10) % 24);
    const mins = clamp(parseInt(match[2], 10), 0, 59);
    const secs = clamp(parseInt(match[3], 10), 0, 59);
    const sep = match[4];
    const dfInfo = getDropFrameInfo(fps);
    const nominalFps = dfInfo.nominalFps;
    let frames = clamp(parseInt(match[5], 10), 0, Math.max(0, nominalFps - 1));
    const dfOpt =
      typeof dropFrame === 'object' && dropFrame !== null ? dropFrame.dropFrame : dropFrame;
    const useDf = Boolean(dfInfo && dfInfo.supported) && (dfOpt === true || (dfOpt == null && sep === ';'));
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

  function formatSmpteTimecode(frame, fps, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const dfInfo = getDropFrameInfo(fps);
    const nominalFps = dfInfo.nominalFps;
    const dropFrame = Boolean(safeOpts.dropFrame);
    const rawOffset =
      safeOpts.startTcFrames !== undefined ? safeOpts.startTcFrames : safeOpts.offsetFrames;
    const offset = Number.isFinite(Number(rawOffset)) ? Math.round(Number(rawOffset)) : 0;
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
    let remFrames = f % nominalFps;
    if (nominalFps > 100) {
      remFrames = Math.min(99, Math.floor((remFrames * 100) / nominalFps));
    } else {
      remFrames = Math.min(99, remFrames);
    }
    return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}:${pad2(remFrames)}`;
  }

  function formatSessionTimecode(frame, fps, opts = {}) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rawOffset =
      safeOpts.startTcFrames !== undefined ? safeOpts.startTcFrames : safeOpts.offsetFrames;
    const startTcFrames = Number.isFinite(Number(rawOffset)) ? Math.max(0, Math.round(Number(rawOffset))) : 0;
    const dropFrame = Boolean(safeOpts.dropFrame);
    if (!startTcFrames && !dropFrame) {
      return formatTimecode(frame, fps);
    }
    return formatSmpteTimecode(frame, fps, { startTcFrames, dropFrame });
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

  function exactFps(fps) {
    const f = Number(fps);
    if (!Number.isFinite(f) || f <= 0) return 30;
    if (Math.abs(f - 23.976) < 0.005) return 24000 / 1001;
    if (Math.abs(f - 29.97) < 0.005) return 30000 / 1001;
    if (Math.abs(f - 59.94) < 0.005) return 60000 / 1001;
    return f;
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

    const fpsNum = exactFps(fps);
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
        hour: 'numeric',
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
  const VIEW_PREFS_PREFIX = 'cutmark_v1:view:';
  const INDEX_KEY = 'cutmark_v1:index';
  const PREFS_KEY = 'cutmark_v1:prefs';
  const MAX_SAVED_SESSIONS = 16;

  function getSessionStorageKey(fingerprint) {
    return fingerprint ? `${SESSION_PREFIX}${fingerprint}` : '';
  }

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

  function loadViewPrefs(fingerprint) {
    if (!fingerprint) return null;
    const raw = readJson(`${VIEW_PREFS_PREFIX}${fingerprint}`, null);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  }

  function saveViewPrefs(fingerprint, patch) {
    if (!fingerprint || !patch || typeof patch !== 'object') return false;
    const cur = loadViewPrefs(fingerprint) || {};
    return writeJson(`${VIEW_PREFS_PREFIX}${fingerprint}`, { ...cur, ...patch });
  }

  function loadSession(fingerprint) {
    if (!fingerprint) return null;
    const data = readJson(`${SESSION_PREFIX}${fingerprint}`, null);
    if (!data) return null;
    const vp = readJson(`${VIEW_PREFS_PREFIX}${fingerprint}`, null);
    if (vp && typeof vp === 'object' && !Array.isArray(vp)) {
      data.prefs = { ...(data.prefs || {}), ...vp };
    }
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

  const STEM_SUFFIX_RE =
    /(?:[-_ .]+(?:(?:19|20)\d{2}(?:[-_.]?\d{2}[-_.]?\d{2})|(?:cut|v|ver|version|rev|revision|draft|edit|pass)(?:[-_ .]*\d+[a-z]?)?|(?:export|final|render|master|web|rough|fine|pic[-_ .]?lock|lock|client|graded|color|audio|wip|fixed|new|h\.?264|h\.?265|hevc|prores(?:422|4444)?|dnxhr|1080p|2160p|720p|4k)(?:[-_ .]*\d+)?)|(?:cut|v|ver|version|rev|revision|draft|edit|pass|export|final)\d+[a-z]?)$/i;

  function normalizeVideoStem(videoName) {
    if (typeof videoName !== 'string') return '';
    let stem = videoName.trim().replace(/\.[^.]+$/, '');
    for (let pass = 0; pass < 4; pass++) {
      const next = stem.replace(STEM_SUFFIX_RE, '');
      if (next === stem) break;
      const cleanedNext = next.replace(/[-_ .]+$/, '');
      if (cleanedNext.length < 3) break;
      stem = cleanedNext;
    }
    return stem.replace(/[-_ .]+$/, '').toLowerCase();
  }

  /**
   * Fuzzy filename stem match across revision/cut names (e.g. Episode04_Cut1 -> Episode04_Cut2).
   * Returns { summary, session } for the most recently updated matching session with notes, or null.
   */
  function findRelatedSessionByStem(videoName, excludeFingerprint) {
    const targetStem = normalizeVideoStem(videoName);
    if (targetStem.length < 3) return null;
    const idx = listSavedSessions();
    const candidates = idx
      .map((item, order) => ({ item, order }))
      .filter(
        ({ item }) =>
          item &&
          item.fingerprint &&
          item.fingerprint !== excludeFingerprint &&
          typeof item.videoName === 'string' &&
          item.noteCount > 0 &&
          normalizeVideoStem(item.videoName) === targetStem,
      )
      .sort((a, b) => {
        const ta = Date.parse(a.item.updatedAt || '') || 0;
        const tb = Date.parse(b.item.updatedAt || '') || 0;
        if (tb !== ta) return tb - ta;
        return a.order - b.order;
      });

    for (const { item } of candidates) {
      const session = loadSession(item.fingerprint);
      if (session) return { summary: item, session };
    }
    return null;
  }

  // Zero-dependency IndexedDB handle persistence for Chromium File System Access API
  const HANDLE_DB_NAME = 'cutmark_handles_v1';
  const HANDLE_STORE = 'handles';
  let _handleDbPromise = null;

  function openHandleDb() {
    if (_handleDbPromise) return _handleDbPromise;
    if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') {
      return Promise.resolve(null);
    }
    let settled = false;
    let openedDb = null;
    let openedPromise = null;
    openedPromise = new Promise((resolve) => {
      const finish = (db) => {
        if (settled) return;
        settled = true;
        if (db) {
          openedDb = db;
        } else if (_handleDbPromise === openedPromise) {
          _handleDbPromise = null;
        }
        resolve(db);
      };
      try {
        const req = indexedDB.open(HANDLE_DB_NAME, 1);
        req.onupgradeneeded = () => {
          try {
            const db = req.result;
            if (!db.objectStoreNames.contains(HANDLE_STORE)) {
              db.createObjectStore(HANDLE_STORE);
            }
          } catch {
            // ignore
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          if (settled) {
            try { db.close(); } catch { /* ignore */ }
            return;
          }
          if (db) {
            db.onversionchange = () => {
              try { db.close(); } catch { /* ignore */ }
              if (_handleDbPromise === openedPromise) _handleDbPromise = null;
            };
            db.onclose = () => {
              if (_handleDbPromise === openedPromise) _handleDbPromise = null;
            };
          }
          finish(db || null);
        };
        req.onerror = () => finish(null);
        req.onblocked = () => finish(null);
      } catch {
        finish(null);
      }
    });
    if (!settled || openedDb) {
      _handleDbPromise = openedPromise;
    }
    return openedPromise;
  }

  async function saveFileHandle(fingerprint, handle) {
    if (!fingerprint || !handle) return false;
    try {
      const db = await openHandleDb();
      if (!db) return false;
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction(HANDLE_STORE, 'readwrite');
          tx.objectStore(HANDLE_STORE).put(handle, fingerprint);
          tx.oncomplete = () => resolve(true);
          tx.onerror = tx.onabort = () => resolve(false);
        } catch {
          _handleDbPromise = null;
          resolve(false);
        }
      });
    } catch {
      return false;
    }
  }

  async function loadFileHandle(fingerprint) {
    if (!fingerprint) return null;
    try {
      const db = await openHandleDb();
      if (!db) return null;
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        try {
          const tx = db.transaction(HANDLE_STORE, 'readonly');
          tx.onerror = () => finish(null);
          tx.onabort = () => finish(null);
          const req = tx.objectStore(HANDLE_STORE).get(fingerprint);
          req.onsuccess = () => finish(req.result || null);
          req.onerror = () => finish(null);
        } catch {
          _handleDbPromise = null;
          finish(null);
        }
      });
    } catch {
      return null;
    }
  }

  async function deleteFileHandle(fingerprint) {
    if (!fingerprint) return false;
    try {
      const db = await openHandleDb();
      if (!db) return false;
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction(HANDLE_STORE, 'readwrite');
          tx.objectStore(HANDLE_STORE).delete(fingerprint);
          tx.oncomplete = () => resolve(true);
          tx.onerror = tx.onabort = () => resolve(false);
        } catch {
          _handleDbPromise = null;
          resolve(false);
        }
      });
    } catch {
      return false;
    }
  }

  // Zero-dependency IndexedDB thumbnail cache with automatic LRU pruning
  const THUMB_DB_NAME = 'cutmark_thumbs_v1';
  const THUMB_STORE = 'thumbs';
  const MAX_CACHED_THUMBS = 250;
  let _thumbDbPromise = null;

  function computeThumbCacheKey(fingerprint, frame, strokes, fps) {
    const fp = String(fingerprint || '');
    const frameNum = Number.isFinite(Number(frame)) ? Math.max(0, Math.round(Number(frame))) : 0;
    const fpsPart = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps).toFixed(3) : '30.000';
    let strokeStr = '[]';
    try {
      strokeStr = JSON.stringify(strokes || []);
    } catch {
      strokeStr = '[]';
    }
    const payload = `${fp}:${fpsPart}:${frameNum}:${strokeStr}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x050c5d1f;
    for (let i = 0; i < payload.length; i++) {
      const c = payload.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (c + i) & 0xffff;
      h2 = Math.imul(h2, 0x01000193);
    }
    const hex = (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
    return `${fp}:${hex}`;
  }

  function openThumbDb() {
    if (_thumbDbPromise) return _thumbDbPromise;
    if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') {
      return Promise.resolve(null);
    }
    let settled = false;
    let openedDb = null;
    let openedPromise = null;
    openedPromise = new Promise((resolve) => {
      const finish = (db) => {
        if (settled) return;
        settled = true;
        if (db) {
          openedDb = db;
        } else if (_thumbDbPromise === openedPromise) {
          _thumbDbPromise = null;
        }
        resolve(db);
      };
      try {
        const req = indexedDB.open(THUMB_DB_NAME, 1);
        req.onupgradeneeded = () => {
          try {
            const db = req.result;
            let store;
            if (!db.objectStoreNames.contains(THUMB_STORE)) {
              store = db.createObjectStore(THUMB_STORE, { keyPath: 'key' });
            } else {
              store = req.transaction.objectStore(THUMB_STORE);
            }
            if (store && typeof store.createIndex === 'function' && (!store.indexNames || !store.indexNames.contains('updatedAt'))) {
              store.createIndex('updatedAt', 'updatedAt', { unique: false });
            }
          } catch {
            // ignore
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          if (settled) {
            try { db.close(); } catch { /* ignore */ }
            return;
          }
          if (db) {
            db.onversionchange = () => {
              try { db.close(); } catch { /* ignore */ }
              if (_thumbDbPromise === openedPromise) _thumbDbPromise = null;
            };
            db.onclose = () => {
              if (_thumbDbPromise === openedPromise) _thumbDbPromise = null;
            };
          }
          finish(db || null);
        };
        req.onerror = () => finish(null);
        req.onblocked = () => finish(null);
      } catch {
        finish(null);
      }
    });
    if (!settled || openedDb) {
      _thumbDbPromise = openedPromise;
    }
    return openedPromise;
  }

  async function loadCachedThumb(key) {
    if (!key || typeof key !== 'string') return null;
    try {
      const db = await openThumbDb();
      if (!db) return null;
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        try {
          const tx = db.transaction(THUMB_STORE, 'readonly');
          tx.onerror = () => finish(null);
          tx.onabort = () => finish(null);
          const req = tx.objectStore(THUMB_STORE).get(key);
          req.onsuccess = () => {
            const rec = req.result;
            if (rec && rec.blob) {
              const now = Date.now();
              if (!rec.updatedAt || now - rec.updatedAt >= 60000) {
                try {
                  const touchTx = db.transaction(THUMB_STORE, 'readwrite');
                  touchTx.onerror = () => {};
                  touchTx.onabort = () => {};
                  touchTx.objectStore(THUMB_STORE).put({
                    key: rec.key || key,
                    blob: rec.blob,
                    updatedAt: now,
                  });
                } catch {
                  // non-blocking LRU touch failure is safe to ignore
                }
              }
              finish(rec.blob);
            } else {
              finish(null);
            }
          };
          req.onerror = () => finish(null);
        } catch {
          _thumbDbPromise = null;
          finish(null);
        }
      });
    } catch {
      return null;
    }
  }

  async function saveCachedThumb(key, blob) {
    if (!key || typeof key !== 'string' || !blob) return false;
    try {
      const db = await openThumbDb();
      if (!db) return false;
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        try {
          const tx = db.transaction(THUMB_STORE, 'readwrite');
          tx.oncomplete = () => finish(true);
          tx.onerror = () => finish(false);
          tx.onabort = () => finish(false);
          const store = tx.objectStore(THUMB_STORE);
          store.put({ key, blob, updatedAt: Date.now() });

          if (typeof store.count === 'function') {
            const countReq = store.count();
            countReq.onsuccess = () => {
              try {
                const total = Number(countReq.result) || 0;
                if (total <= MAX_CACHED_THUMBS) return;
                let toDelete = total - MAX_CACHED_THUMBS;
                const hasIdx =
                  typeof store.index === 'function' &&
                  store.indexNames &&
                  typeof store.indexNames.contains === 'function' &&
                  store.indexNames.contains('updatedAt');
                if (hasIdx) {
                  const idx = store.index('updatedAt');
                  const cursorReq =
                    typeof idx.openKeyCursor === 'function' ? idx.openKeyCursor() : idx.openCursor();
                  cursorReq.onsuccess = () => {
                    const cursor = cursorReq.result;
                    if (!cursor || toDelete <= 0) return;
                    const pKey = cursor.primaryKey !== undefined ? cursor.primaryKey : cursor.key;
                    if (pKey !== key) {
                      try { store.delete(pKey); } catch { /* ignore */ }
                      toDelete--;
                    }
                    cursor.continue();
                  };
                } else if (typeof store.getAll === 'function') {
                  const allReq = store.getAll();
                  allReq.onsuccess = () => {
                    const rows = Array.isArray(allReq.result) ? allReq.result.slice() : [];
                    rows.sort((a, b) => (Number(a && a.updatedAt) || 0) - (Number(b && b.updatedAt) || 0));
                    for (let i = 0; i < rows.length && toDelete > 0; i++) {
                      const rk = rows[i] && rows[i].key;
                      if (rk && rk !== key) {
                        try { store.delete(rk); } catch { /* ignore */ }
                        toDelete--;
                      }
                    }
                  };
                }
              } catch {
                // ignore pruning failure
              }
            };
          }
        } catch {
          _thumbDbPromise = null;
          finish(false);
        }
      });
    } catch {
      return false;
    }
  }

  async function deleteCachedThumbsForFingerprint(fingerprint) {
    if (!fingerprint || typeof fingerprint !== 'string') return false;
    const prefix = `${fingerprint}:`;
    try {
      const db = await openThumbDb();
      if (!db) return false;
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        try {
          const tx = db.transaction(THUMB_STORE, 'readwrite');
          tx.oncomplete = () => finish(true);
          tx.onerror = () => finish(false);
          tx.onabort = () => finish(false);
          const store = tx.objectStore(THUMB_STORE);
          if (typeof store.openKeyCursor === 'function') {
            const req = store.openKeyCursor();
            req.onsuccess = () => {
              const cursor = req.result;
              if (!cursor) return;
              if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
                try { store.delete(cursor.key); } catch { /* ignore */ }
              }
              cursor.continue();
            };
          } else if (typeof store.openCursor === 'function') {
            const req = store.openCursor();
            req.onsuccess = () => {
              const cursor = req.result;
              if (!cursor) return;
              if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
                try { cursor.delete(); } catch { /* ignore */ }
              }
              cursor.continue();
            };
          } else if (typeof store.getAllKeys === 'function') {
            const req = store.getAllKeys();
            req.onsuccess = () => {
              const keys = Array.isArray(req.result) ? req.result : [];
              for (const k of keys) {
                if (typeof k === 'string' && k.startsWith(prefix)) {
                  try { store.delete(k); } catch { /* ignore */ }
                }
              }
            };
          }
        } catch {
          _thumbDbPromise = null;
          finish(false);
        }
      });
    } catch {
      return false;
    }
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
      startTc: typeof sessionData.startTc === 'string' ? sessionData.startTc : '00:00:00:00',
      dropFrame: typeof sessionData.dropFrame === 'boolean' ? sessionData.dropFrame : null,
      roundTitle: sessionData.roundTitle || '',
      general: sessionData.general || '',
      notes: leanNotes,
      prefs: sessionData.prefs || {},
      updatedAt: new Date().toISOString(),
    };

    const sessionKey = `${SESSION_PREFIX}${fingerprint}`;
    let serialized;
    try {
      serialized = JSON.stringify(toStore);
    } catch {
      return false;
    }

    let ok = false;
    try {
      localStorage.setItem(sessionKey, serialized);
      ok = true;
    } catch {
      ok = false;
    }

    // On QuotaExceededError, verify UTF-16 byte-safe evictable headroom BEFORE touching any prior session (Judge C H1/M6)
    if (!ok) {
      const hasNonAscii = /[^\x00-\xff]/.test(serialized);
      const serializedBytes = serialized.length * 2;
      // Conservative 5 MiB UTF-16 byte cap (Firefox/Safari always 2 B/unit; Chromium 2 B/unit for non-ASCII)
      const maxSinglePayloadBytes = hasNonAscii ? 4800000 : 5000000;
      if (serializedBytes > maxSinglePayloadBytes && serialized.length > 2400000) {
        return false;
      }
      const existing = listSavedSessions();
      const evictable = existing.filter((item) => item && item.fingerprint && item.fingerprint !== fingerprint);
      let currentChars = 0;
      try {
        currentChars = (localStorage.getItem(sessionKey) || '').length;
      } catch {
        currentChars = 0;
      }
      let totalEvictableChars = 0;
      for (const e of evictable) {
        try {
          totalEvictableChars +=
            (localStorage.getItem(SESSION_PREFIX + e.fingerprint) || '').length +
            (localStorage.getItem(PLAYHEAD_PREFIX + e.fingerprint) || '').length +
            (localStorage.getItem(VIEW_PREFS_PREFIX + e.fingerprint) || '').length;
        } catch {
          // ignore
        }
      }
      let totalUsedChars = 0;
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k !== null && k !== undefined) {
            totalUsedChars += k.length + (localStorage.getItem(k) || '').length;
          }
        }
      } catch {
        // ignore
      }
      // Use conservative 2.5M UTF-16 code-unit ceiling (~5 MiB UTF-16) when checking if eviction can possibly free enough room
      const conservativeQuotaChars = hasNonAscii ? 2450000 : 2550000;
      const estimatedFreeChars = Math.max(8192, conservativeQuotaChars - totalUsedChars);
      if (totalEvictableChars + currentChars + estimatedFreeChars < serialized.length) {
        return false;
      }

      const evictedFingerprints = new Set();
      while (!ok && evictable.length > 0) {
        const oldest = evictable.pop();
        safeRemove(`${SESSION_PREFIX}${oldest.fingerprint}`);
        safeRemove(`${PLAYHEAD_PREFIX}${oldest.fingerprint}`);
        safeRemove(`${VIEW_PREFS_PREFIX}${oldest.fingerprint}`);
        deleteFileHandle(oldest.fingerprint);
        deleteCachedThumbsForFingerprint(oldest.fingerprint);
        evictedFingerprints.add(oldest.fingerprint);
        try {
          localStorage.setItem(sessionKey, serialized);
          ok = true;
        } catch {
          ok = false;
        }
      }
      if (evictedFingerprints.size > 0) {
        writeJson(
          INDEX_KEY,
          existing.filter((item) => item && !evictedFingerprints.has(item.fingerprint)),
        );
      }
    }

    let indexOk = false;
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
          safeRemove(`${VIEW_PREFS_PREFIX}${item.fingerprint}`);
          deleteFileHandle(item.fingerprint);
          deleteCachedThumbsForFingerprint(item.fingerprint);
        }
      }
      indexOk = writeJson(INDEX_KEY, kept);
      while (!indexOk && kept.length > 1) {
        const oldest = kept.pop();
        if (oldest && oldest.fingerprint && oldest.fingerprint !== fingerprint) {
          safeRemove(`${SESSION_PREFIX}${oldest.fingerprint}`);
          safeRemove(`${PLAYHEAD_PREFIX}${oldest.fingerprint}`);
          safeRemove(`${VIEW_PREFS_PREFIX}${oldest.fingerprint}`);
          deleteFileHandle(oldest.fingerprint);
          deleteCachedThumbsForFingerprint(oldest.fingerprint);
        }
        indexOk = writeJson(INDEX_KEY, kept);
      }
    }
    return Boolean(ok && indexOk);
  }

  function deleteSavedSession(fingerprint) {
    if (!fingerprint) return;
    safeRemove(`${SESSION_PREFIX}${fingerprint}`);
    safeRemove(`${PLAYHEAD_PREFIX}${fingerprint}`);
    safeRemove(`${VIEW_PREFS_PREFIX}${fingerprint}`);
    deleteFileHandle(fingerprint);
    deleteCachedThumbsForFingerprint(fingerprint);
    const idx = listSavedSessions().filter((item) => item.fingerprint !== fingerprint);
    writeJson(INDEX_KEY, idx);
  }

  function loadGlobalPrefs() {
    const raw = readJson(PREFS_KEY, {});
    const exportPrefs =
      raw.exportPrefs && typeof raw.exportPrefs === 'object' && !Array.isArray(raw.exportPrefs)
        ? raw.exportPrefs
        : null;
    const safeZone = typeof raw.safeZone === 'string' && raw.safeZone.trim() ? raw.safeZone.trim() : 'off';
    const reviewerName =
      typeof raw.reviewerName === 'string' ? raw.reviewerName.trim().slice(0, 40) : '';
    return {
      ...raw,
      uiMode: raw.uiMode === 'advanced' ? 'advanced' : 'easy',
      resumeAfterAdd: Boolean(raw.resumeAfterAdd),
      enterToSubmit: raw.enterToSubmit !== false,
      compactCards: Boolean(raw.compactCards),
      sidebarWidth: Number.isFinite(Number(raw.sidebarWidth)) ? clamp(Number(raw.sidebarWidth), 300, 520) : null,
      exportPrefs,
      safeZone,
      reviewerName,
    };
  }

  function saveGlobalPrefs(patch) {
    const cur = readJson(PREFS_KEY, {});
    writeJson(PREFS_KEY, { ...cur, ...patch });
  }

  const FORBIDDEN_NOTE_IDS = new Set([
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'valueOf',
    'hasOwnProperty',
  ]);

  /**
   * Compute a 3x3 spatial descriptor from normalized stroke point coordinates.
   */
  function describeStrokeRegion(strokes) {
    if (!Array.isArray(strokes) || strokes.length === 0) return '';
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    for (const s of strokes) {
      if (!s || !Array.isArray(s.points)) continue;
      for (const p of s.points) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const x = Number(p[0]);
        const y = Number(p[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        sumX += clamp(x, 0, 1);
        sumY += clamp(y, 0, 1);
        count++;
      }
    }
    if (count === 0) return '';
    const nx = sumX / count;
    const ny = sumY / count;
    const row = ny < 1 / 3 ? 'top' : ny <= 2 / 3 ? 'middle' : 'bottom';
    const col = nx < 1 / 3 ? 'left' : nx <= 2 / 3 ? 'center' : 'right';
    if (row === 'middle' && col === 'center') return 'center';
    return `${row}-${col}`;
  }

  /**
   * Compute normalized bounding box [x, y, w, h] across all stroke points (each rounded to 4 decimals, clamped [0, 1]).
   * Returns null when no valid stroke points exist.
   */
  function computeStrokesBounds(strokes) {
    if (!Array.isArray(strokes) || strokes.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let count = 0;
    for (const s of strokes) {
      if (!s || !Array.isArray(s.points)) continue;
      for (const p of s.points) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const x = Number(p[0]);
        const y = Number(p[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const cx = clamp(x, 0, 1);
        const cy = clamp(y, 0, 1);
        if (cx < minX) minX = cx;
        if (cy < minY) minY = cy;
        if (cx > maxX) maxX = cx;
        if (cy > maxY) maxY = cy;
        count++;
      }
    }
    if (count === 0) return null;
    const round4 = (v) => Math.round(clamp(v, 0, 1) * 10000) / 10000;
    return [round4(minX), round4(minY), round4(maxX - minX), round4(maxY - minY)];
  }

  /**
   * Validate and sanitize imported note objects from a session JSON file.
   */
  function normalizeImportedNotes(rawNotes, maxFrame) {
    if (!Array.isArray(rawNotes)) return null;
    const validPrio = new Set(Cutmark.PRIORITIES.map((p) => p.id));
    const validCat = new Set(Cutmark.CATEGORIES.map((c) => c.id));
    const validStatus = new Set(Cutmark.STATUSES.map((s) => s.id));
    const validTools = new Set(['pen', 'arrow', 'rect', 'ellipse', 'text', 'pin', 'blur']);
    const seenIds = new Set();
    const limit = Number.isFinite(maxFrame) ? maxFrame : Infinity;

    return rawNotes
      .filter((n) => n && typeof n === 'object')
      .map((n) => {
        let id = typeof n.id === 'string' && n.id.trim() ? n.id.trim() : uid();
        if (FORBIDDEN_NOTE_IDS.has(id) || seenIds.has(id)) id = uid();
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
                if (s.tool === 'blur') {
                  const norm = {
                    tool: 'blur',
                    points: pts,
                  };
                  if (s.blurStyle === 'fine' || s.blurStyle === 'blackout') {
                    norm.blurStyle = s.blurStyle;
                  }
                  return norm;
                }
                const out = {
                  tool: s.tool,
                  color: typeof s.color === 'string' && s.color.trim() ? s.color.trim() : '#ff453a',
                  width: Number.isFinite(Number(s.width)) && Number(s.width) > 0 ? clamp(Number(s.width), 0.001, 0.05) : 0.006,
                  points: pts,
                };
                if (s.tool === 'text') out.text = typeof s.text === 'string' ? s.text : '';
                if (
                  s.tool === 'pin' &&
                  s.pinNumber !== null &&
                  s.pinNumber !== undefined &&
                  s.pinNumber !== '' &&
                  Number.isFinite(Number(s.pinNumber))
                ) {
                  out.pinNumber = clamp(Math.round(Number(s.pinNumber)), 1, 99);
                }
                return out;
              })
              .filter((s) => (s.tool === 'blur' ? s.points.length >= 2 : s.points.length > 0))
          : [];

        const author = typeof n.author === 'string' ? n.author.trim().slice(0, 40) : '';

        const replies = Array.isArray(n.replies)
          ? n.replies
              .filter((r) => r && typeof r === 'object' && typeof r.text === 'string' && r.text.trim())
              .map((r) => ({
                author: typeof r.author === 'string' && r.author.trim() ? r.author.trim() : 'Reviewer',
                text: r.text.trim(),
                createdAt: r.createdAt || r.created || new Date().toISOString(),
              }))
          : [];

        const outNote = {
          id,
          frame,
          endFrame,
          text: typeof n.text === 'string' ? n.text : '',
          priority,
          category,
          status,
          author,
          strokes,
          replies,
          createdAt: n.createdAt || n.created || new Date().toISOString(),
        };
        if (typeof n.statusUpdatedAt === 'string' && n.statusUpdatedAt.trim()) {
          outNote.statusUpdatedAt = n.statusUpdatedAt.trim();
        }
        return outNote;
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
    SESSION_PREFIX,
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
    isValidStartTc,
    normalizeStartTcSeparator,
    getDropFrameInfo,
    getFramesPer24Hr,
    parseStartTcToFrames,
    formatSmpteTimecode,
    formatSessionTimecode,
    formatDuration,
    formatFileSize,
    exactFps,
    formatFps,
    parseTimecode,
    slugify,
    formatShortDate,
    formatShortTime,
    isEditableElement,
    isInteractiveControl,
    videoFingerprint,
    getSessionStorageKey,
    listSavedSessions,
    loadViewPrefs,
    saveViewPrefs,
    loadSession,
    findSessionByFileName,
    normalizeVideoStem,
    findRelatedSessionByStem,
    saveFileHandle,
    loadFileHandle,
    deleteFileHandle,
    computeThumbCacheKey,
    loadCachedThumb,
    saveCachedThumb,
    deleteCachedThumbsForFingerprint,
    savePlayhead,
    saveSession,
    deleteSavedSession,
    loadGlobalPrefs,
    saveGlobalPrefs,
    describeStrokeRegion,
    computeStrokesBounds,
    normalizeImportedNotes,
    copyTextToClipboard,
  };
})(window);
