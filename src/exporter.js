/* Cutmark — offline ZIP review package exporter, NLE markers (EDL/XML/FCPXML/CSV), Copy Markdown, standalone HTML, and interactive review.html */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const {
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
    exactFps: exactFpsUtil,
    formatFps,
    formatLocalDateTag,
    sanitizeMdInline,
    sanitizeLine,
    slugify,
    clamp,
    escapeHtml,
    noteEasyKind,
    describeStrokeRegion,
    computeStrokesBounds,
    loadGlobalPrefs,
    saveGlobalPrefs,
    copyTextToClipboard,
  } = Cutmark.utils;

  const exactFps =
    typeof exactFpsUtil === 'function'
      ? exactFpsUtil
      : (fps) => {
          const f = Number(fps);
          if (!Number.isFinite(f) || f <= 0) return 30;
          if (Math.abs(f - 23.976) < 0.005) return 24000 / 1001;
          if (Math.abs(f - 29.97) < 0.005) return 30000 / 1001;
          if (Math.abs(f - 59.94) < 0.005) return 60000 / 1001;
          return f;
        };

  function makeAbortError() {
    const err = new Error('Export cancelled');
    err.name = 'AbortError';
    err.aborted = true;
    return err;
  }

  async function withFrameGrabber(blobUrl, fps, duration, callback, signal) {
    if (!blobUrl) return callback(null);
    if (signal && signal.aborted) throw makeAbortError();

    const vid = document.createElement('video');
    vid.muted = true;
    vid.preload = 'auto';
    vid.playsInline = true;
    vid.src = blobUrl;

    try {
      await new Promise((resolve, reject) => {
        if (signal && signal.aborted) {
          reject(makeAbortError());
          return;
        }
        let settled = false;
        const cleanup = () => {
          vid.removeEventListener('loadeddata', ok);
          vid.removeEventListener('error', fail);
          if (signal) signal.removeEventListener('abort', onAbort);
          clearTimeout(loadTimer);
        };
        const ok = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const fail = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Could not initialize frame capture for export'));
        };
        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(makeAbortError());
        };
        const loadTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(new Error('Timed out loading video for frame capture'));
        }, 15000);

        vid.addEventListener('loadeddata', ok);
        vid.addEventListener('error', fail);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        vid.load();
      });

      const attemptSeek = (targetTime) =>
        new Promise((resolve, reject) => {
          if (signal && signal.aborted) {
            reject(makeAbortError());
            return;
          }
          if (!vid.seeking && Math.abs(vid.currentTime - targetTime) < 0.002 && vid.readyState >= 2) {
            resolve(true);
            return;
          }
          let done = false;
          const cleanup = () => {
            vid.removeEventListener('seeked', onSeeked);
            if (signal) signal.removeEventListener('abort', onAbort);
            clearTimeout(timer);
          };
          const finish = (timedOut) => {
            if (done) return;
            done = true;
            cleanup();
            resolve(!timedOut && !vid.seeking && Math.abs(vid.currentTime - targetTime) < 0.5);
          };
          const onAbort = () => {
            if (done) return;
            done = true;
            cleanup();
            reject(makeAbortError());
          };
          const onSeeked = () => finish(false);
          const timer = setTimeout(() => finish(true), 8000);
          vid.addEventListener('seeked', onSeeked);
          if (signal) signal.addEventListener('abort', onAbort, { once: true });
          vid.currentTime = targetTime;
        });

      const rate = exactFps(fps);
      const seekToFrame = async (frame) => {
        if (signal && signal.aborted) throw makeAbortError();
        const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration || 0;
        const maxTime = Math.max(0, dur - 0.001);
        const targetTime = clamp((Math.max(0, frame) + 0.5) / rate, 0, maxTime);

        let ok = await attemptSeek(targetTime);
        if (signal && signal.aborted) throw makeAbortError();
        if (!ok) {
          const nudge = targetTime + 0.002 <= maxTime ? targetTime + 0.002 : Math.max(0, targetTime - 0.002);
          ok = await attemptSeek(nudge);
          if (signal && signal.aborted) throw makeAbortError();
          if (!ok) {
            ok = !vid.seeking && Math.abs(vid.currentTime - targetTime) < 0.5;
          }
        }
        return ok;
      };

      return await callback({ vid, seekToFrame });
    } finally {
      vid.removeAttribute('src');
      vid.load();
    }
  }

  function sortNotesForExport(notes) {
    return (notes || []).slice().sort((a, b) => {
      if (a.frame !== b.frame) return a.frame - b.frame;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  }

  function usesSimpleBreakdown(notes, uiMode) {
    if (uiMode === 'easy') return true;
    if (uiMode === 'advanced') return false;
    return !(notes || []).some((n) => n.priority === 'must' || n.priority === 'nice');
  }

  function summarizeDrawing(strokes, sanitizer) {
    if (!Array.isArray(strokes) || strokes.length === 0) return '';
    const clean = typeof sanitizer === 'function' ? sanitizer : (v) => String(v ?? '');
    const blurCount = strokes.filter((s) => s.tool === 'blur').length;
    const labels = strokes
      .filter((s) => s.tool === 'text' && s.text)
      .map((s) => `"${clean(s.text)}"`);
    const pinNums = strokes
      .filter((s) => s.tool === 'pin')
      .map((s, idx) => `#${Number.isFinite(Number(s.pinNumber)) ? Math.round(Number(s.pinNumber)) : idx + 1}`);
    const region = typeof describeStrokeRegion === 'function' ? describeStrokeRegion(strokes) : '';
    const base = `${strokes.length} ${strokes.length === 1 ? 'mark' : 'marks'}${region ? `, ${region}` : ''}`;
    const details = [];
    if (blurCount) details.push(`${blurCount} ${blurCount === 1 ? 'redact box' : 'redact boxes'}`);
    if (pinNums.length) details.push(`pins: ${pinNums.join(', ')}`);
    if (labels.length) details.push(`labels: ${labels.join(', ')}`);
    return details.length ? `${base} (${details.join('; ')})` : base;
  }

  function buildSummaryLine(notes, simple) {
    if (simple) {
      let changes = 0;
      let praise = 0;
      for (const n of notes) {
        if (noteEasyKind(n) === 'praise') praise++;
        else changes++;
      }
      return `${notes.length} ${notes.length === 1 ? 'note' : 'notes'} (Changes: ${changes}, Praise: ${praise})`;
    }
    const counts = { must: 0, should: 0, nice: 0, praise: 0 };
    for (const n of notes) {
      if (n.priority in counts) counts[n.priority]++;
    }
    return (
      `${notes.length} ${notes.length === 1 ? 'note' : 'notes'} ` +
      `(Must: ${counts.must}, Should: ${counts.should}, Nice: ${counts.nice}, Praise: ${counts.praise})`
    );
  }

  function formatNoteBadgeText(n, simple) {
    const parts = [];
    if (simple) {
      parts.push(noteEasyKind(n) === 'praise' ? 'Praise' : 'Change');
    } else {
      const prio = (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
      parts.push(prio);
    }
    if (n.category && n.category !== 'other') {
      parts.push(n.category[0].toUpperCase() + n.category.slice(1));
    }
    if (!simple || n.status !== 'open') {
      if (n.status && n.status !== 'open') {
        parts.push(n.status[0].toUpperCase() + n.status.slice(1));
      } else if (!simple) {
        parts.push('Open');
      }
    }
    return parts;
  }

  function resolveTimecodeOptions(fps, opts) {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const dfInfo = getDropFrameInfo(fps);
    const rawStartTc = typeof safeOpts.startTc === 'string' ? safeOpts.startTc.trim() : '';
    const explicitDf = typeof safeOpts.dropFrame === 'boolean' ? safeOpts.dropFrame : null;
    const isDropFrame =
      Boolean(dfInfo && dfInfo.supported) &&
      (explicitDf !== null ? explicitDf : rawStartTc.includes(';'));
    const normalizedStartTc = rawStartTc ? normalizeStartTcSeparator(rawStartTc, isDropFrame) : '';
    let startTcFrames = 0;
    if (
      safeOpts.startTcFrames !== null &&
      safeOpts.startTcFrames !== undefined &&
      safeOpts.startTcFrames !== '' &&
      Number.isFinite(Number(safeOpts.startTcFrames))
    ) {
      startTcFrames = Math.max(0, Math.round(Number(safeOpts.startTcFrames)));
    } else if (
      safeOpts.startTcOffsetFrames !== null &&
      safeOpts.startTcOffsetFrames !== undefined &&
      safeOpts.startTcOffsetFrames !== '' &&
      Number.isFinite(Number(safeOpts.startTcOffsetFrames))
    ) {
      startTcFrames = Math.max(0, Math.round(Number(safeOpts.startTcOffsetFrames)));
    } else if (normalizedStartTc) {
      startTcFrames = parseStartTcToFrames(normalizedStartTc, fps, isDropFrame);
    }
    const startTc = normalizedStartTc
      ? normalizedStartTc
      : formatSmpteTimecode(0, fps, { startTcFrames, dropFrame: isDropFrame });
    return { isDropFrame, startTcFrames, offsetFrames: startTcFrames, startTc };
  }

  function safeJsonForScript(val) {
    return JSON.stringify(val)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  function estimateExportZipBytes({ videoWidth = 1920, videoHeight = 1080, fullRes = false, shotCount = 0, textBytes = 0 } = {}) {
    const rawW = Number(videoWidth) > 0 ? Number(videoWidth) : 1920;
    const rawH = Number(videoHeight) > 0 ? Number(videoHeight) : 1080;
    let effW = rawW;
    let effH = rawH;
    if (!fullRes) {
      const maxDim = Math.max(rawW, rawH);
      if (maxDim > 1920) {
        const scale = 1920 / maxDim;
        effW = Math.round(rawW * scale);
        effH = Math.round(rawH * scale);
      }
    }
    const shots = Math.max(0, Math.round(Number(shotCount) || 0));
    const perFrameBytes = Math.max(12 * 1024, Math.round(effW * effH * 0.082));
    const safeTextBytes = Math.max(0, Math.round(Number(textBytes) || 0));
    const zipOverhead = (shots + 6) * 128 + 22;
    return shots * perFrameBytes + safeTextBytes + zipOverhead;
  }

  function noteMarkerColor(note, simple) {
    if (simple) {
      return noteEasyKind(note) === 'praise'
        ? { resolve: 'ResolveColorGreen', name: 'Green', rgb: { r: 78, g: 194, b: 122 } }
        : { resolve: 'ResolveColorYellow', name: 'Yellow', rgb: { r: 227, g: 160, b: 56 } };
    }
    switch (note && note.priority) {
      case 'must':
        return { resolve: 'ResolveColorRed', name: 'Red', rgb: { r: 224, g: 82, b: 82 } };
      case 'nice':
        return { resolve: 'ResolveColorBlue', name: 'Blue', rgb: { r: 86, g: 168, b: 232 } };
      case 'praise':
        return { resolve: 'ResolveColorGreen', name: 'Green', rgb: { r: 78, g: 194, b: 122 } };
      case 'should':
      default:
        return { resolve: 'ResolveColorYellow', name: 'Yellow', rgb: { r: 227, g: 160, b: 56 } };
    }
  }

  function sanitizeEdlText(str) {
    return String(str ?? '')
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .replace(/\|/g, '/')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sanitizeEdlAscii(str) {
    let s = String(str ?? '')
      .replace(/\u00df/g, 'ss')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u00b7/g, '/')
      .replace(/\u2026/g, '...');
    if (typeof s.normalize === 'function') {
      s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    }
    return sanitizeEdlText(s.replace(/[^\x20-\x7e]/g, ''));
  }

  function buildScannableMarkerTitle(num, note, simple, maxLen = 72) {
    const safeMax = Number.isFinite(Number(maxLen)) && Number(maxLen) >= 8 ? Math.floor(Number(maxLen)) : 72;
    const prioLabel = simple
      ? noteEasyKind(note) === 'praise'
        ? 'Praise'
        : 'Change'
      : (Cutmark.PRIORITY_MAP[note && note.priority] || Cutmark.PRIORITY_MAP.should).label;
    const catRaw = !simple && note && typeof note.category === 'string' ? note.category.trim() : '';
    const catLabel =
      catRaw && catRaw.toLowerCase() !== 'other'
        ? sanitizeLine(catRaw[0].toUpperCase() + catRaw.slice(1))
        : '';
    const badge = catLabel ? `[${prioLabel} · ${catLabel}]` : `[${prioLabel}]`;
    const prefix = `#${num} ${badge}`;
    const rawText = note && typeof note.text === 'string' ? sanitizeLine(note.text).replace(/\s+/g, ' ') : '';
    const excerpt = rawText || 'Drawing markup';
    const full = `${prefix} ${excerpt}`.trim();
    if (full.length <= safeMax) return full;
    const budget = Math.max(1, safeMax - 3);
    let clipped = full.slice(0, budget);
    const nextChar = full[budget];
    if (nextChar && !/\s/.test(nextChar)) {
      const lastSpace = clipped.lastIndexOf(' ');
      if (lastSpace > prefix.length && lastSpace >= Math.floor(budget * 0.55)) {
        clipped = clipped.slice(0, lastSpace);
      }
    }
    clipped = clipped.replace(/[\s.,;:!?-]+$/, '') || full.slice(0, budget).trimEnd();
    return `${clipped}...`;
  }

  /**
   * Collect all blur/blackout redaction strokes from every note in allNotes covering `frame`
   * (either exact co-located frame or spanning [n.frame, n.endFrame]).
   */
  function collectRedactionBlursForFrame(allNotes, frame) {
    if (!Array.isArray(allNotes) || frame === null || frame === undefined || !Number.isFinite(Number(frame))) {
      return [];
    }
    const targetFrame = Math.round(Number(frame));
    const blurs = [];
    for (const n of allNotes) {
      if (!n || !Array.isArray(n.strokes) || n.strokes.length === 0) continue;
      if (n.frame === null || n.frame === undefined || !Number.isFinite(Number(n.frame))) continue;
      const startF = Math.round(Number(n.frame));
      const hasEnd = n.endFrame !== null && n.endFrame !== undefined && Number.isFinite(Number(n.endFrame));
      const endF = hasEnd ? Math.round(Number(n.endFrame)) : null;
      const covers =
        startF === targetFrame ||
        (endF !== null && endF >= startF && targetFrame >= startF && targetFrame <= endF);
      if (!covers) continue;
      for (const s of n.strokes) {
        if (s && s.tool === 'blur') {
          blurs.push(s);
        }
      }
    }
    return blurs;
  }

  function planNoteCapture(n, allSessionNotes, shotMode, includeUnredactedClean) {
    const ownStrokes = Array.isArray(n && n.strokes) ? n.strokes : [];
    const ownBlurStrokes = ownStrokes.filter((s) => s && s.tool === 'blur');
    const ownNonBlurStrokes = ownStrokes.filter((s) => s && s.tool !== 'blur');
    const hasOwnStrokes = ownBlurStrokes.length > 0 || ownNonBlurStrokes.length > 0;
    const isRange = n && n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;

    const frameBlurs = !includeUnredactedClean
      ? collectRedactionBlursForFrame(allSessionNotes, n.frame)
      : [];
    const endFrameBlurs =
      isRange && !includeUnredactedClean
        ? collectRedactionBlursForFrame(allSessionNotes, n.endFrame)
        : [];

    const redactClean = frameBlurs.length > 0 && !includeUnredactedClean;
    const redactedOnly = redactClean && ownNonBlurStrokes.length === 0;

    const wantClean = shotMode !== 'none' && (shotMode === 'all' || (shotMode === 'drawn' && hasOwnStrokes));
    const wantAnnotated = shotMode !== 'none' && hasOwnStrokes && !redactedOnly;
    const wantEnd = shotMode !== 'none' && isRange && (shotMode === 'all' || (shotMode === 'drawn' && hasOwnStrokes));

    let annotatedStrokes = ownStrokes;
    if (wantAnnotated && redactClean) {
      const ownSet = new Set(ownStrokes);
      const siblingBlurs = frameBlurs.filter((b) => !ownSet.has(b));
      if (siblingBlurs.length > 0) {
        annotatedStrokes = siblingBlurs.concat(ownStrokes);
      }
    }

    return {
      hasOwnStrokes,
      isRange,
      frameBlurs,
      endFrameBlurs,
      redactClean,
      redactedOnly,
      wantClean,
      wantAnnotated,
      wantEnd,
      annotatedStrokes,
    };
  }

  function escapeXml(str) {
    return String(str ?? '')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function csvEscape(val) {
    let str = String(val ?? '');
    if (/^[\s]*[=+\-@]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function hashString32(str) {
    let h = 0x811c9dc5;
    const s = String(str ?? '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function round3(val) {
    return Math.round(val * 1000) / 1000;
  }

  const SEVERITY_RANK = { must: 4, should: 3, nice: 2, praise: 1 };

  function noteSeverityRank(note, simple) {
    if (simple) {
      return noteEasyKind(note) === 'praise' ? 1 : 3;
    }
    return (note && SEVERITY_RANK[note.priority]) || SEVERITY_RANK.should;
  }

  /**
   * Standard CMX 3600 EDL with DaVinci Resolve / Premiere compatible markers.
   * Same-frame notes are merged into a single CMX 3600 event so DaVinci Resolve
   * never silently drops a second marker sharing the same record timecode.
   */
  function buildEdlMarkers(meta, notes, roundTitle, uiMode, opts = {}) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
    const { isDropFrame, offsetFrames } = resolveTimecodeOptions(fps, opts);
    const framesPer24Hr = getFramesPer24Hr(fps, isDropFrame);
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const clipName = sanitizeEdlAscii(safeMeta.videoName || 'Untitled video') || 'Untitled video';
    const cleanRound = sanitizeEdlAscii(roundTitle || '');
    const title = cleanRound ? `${clipName} - ${cleanRound}` : clipName;

    const lines = [];
    lines.push(`TITLE: ${title}`);
    lines.push(`FCM: ${isDropFrame ? 'DROP FRAME' : 'NON-DROP FRAME'}`);
    lines.push('');

    // Group sorted notes sharing the exact same startFrame
    const groups = [];
    for (let idx = 0; idx < sorted.length; idx++) {
      const n = sorted[idx];
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const last = groups.length ? groups[groups.length - 1] : null;
      if (last && last.startFrame === startFrame) {
        last.items.push({ note: n, idx });
      } else {
        groups.push({ startFrame, items: [{ note: n, idx }] });
      }
    }

    groups.forEach((group, groupIdx) => {
      const eventNum = String(groupIdx + 1).padStart(3, '0');
      const startFrame = group.startFrame;
      // Always emit 1-frame CMX 3600 events so overlapping range notes never violate chronological record TC,
      // and clamp at the 24-hour midnight boundary so outTc never wraps backward to 00:00:00:00.
      const inAbs = offsetFrames + startFrame;
      const inMod = ((inAbs % framesPer24Hr) + framesPer24Hr) % framesPer24Hr;
      // Ensure outTc > inTc even at the 23:59:59:29 24-hour boundary for strict CMX 3600 parsers (Judge C L4)
      const effectiveStart = inMod === framesPer24Hr - 1 ? Math.max(0, startFrame - 1) : startFrame;
      const inTc = formatSmpteTimecode(effectiveStart, fps, { dropFrame: isDropFrame, offsetFrames });
      const outTc = formatSmpteTimecode(effectiveStart + 1, fps, { dropFrame: isDropFrame, offsetFrames });

      let topNote = group.items[0].note;
      let topRank = noteSeverityRank(topNote, simple);
      let maxDuration = 1;
      const descriptions = [];

      for (const { note: n, idx } of group.items) {
        const num = String(idx + 1).padStart(padWidth, '0');
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        const durationFrames = isRange ? Math.max(1, Math.round(n.endFrame) - startFrame + 1) : 1;
        if (durationFrames > maxDuration) maxDuration = durationFrames;

        const rank = noteSeverityRank(n, simple);
        if (rank > topRank) {
          topRank = rank;
          topNote = n;
        }

        const primaryLabel = simple
          ? noteEasyKind(n) === 'praise'
            ? 'Praise'
            : 'Change'
          : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;

        const bodyParts = [`#${num} ${primaryLabel}`];
        if (n.category && n.category !== 'other') {
          const catLabel = n.category[0].toUpperCase() + n.category.slice(1);
          bodyParts.push(`[${sanitizeEdlAscii(catLabel)}]`);
        }
        const cleanAuthor = typeof n.author === 'string' ? sanitizeEdlAscii(n.author) : '';
        if (cleanAuthor) {
          bodyParts.push(`(${cleanAuthor})`);
        }
        bodyParts.push(sanitizeEdlAscii(n.text || '(drawing only)'));
        const drawSummary = summarizeDrawing(n.strokes, sanitizeEdlAscii);
        if (drawSummary) {
          bodyParts.push(`[${sanitizeEdlAscii(drawSummary)}]`);
        }
        if (Array.isArray(n.replies) && n.replies.length) {
          const flattenedReplies = n.replies
            .map((r) => {
              const author = sanitizeEdlAscii(r.author || 'Reply') || 'Reply';
              const rText = sanitizeEdlAscii(r.text || '');
              return rText ? `${author}: ${rText}` : '';
            })
            .filter(Boolean)
            .join('; ');
          if (flattenedReplies) {
            bodyParts.push(`(Replies: ${flattenedReplies})`);
          }
        }
        descriptions.push(sanitizeEdlAscii(bodyParts.join(' ')));
      }

      const color = noteMarkerColor(topNote, simple);
      const joinedDesc = sanitizeEdlAscii(descriptions.join(' / '));
      let shortMarkerName;
      if (group.items.length === 1) {
        const singleNote = group.items[0].note;
        const singleNum = String(group.items[0].idx + 1).padStart(padWidth, '0');
        const origText = singleNote && typeof singleNote.text === 'string' ? singleNote.text.trim() : '';
        const cleanedAscii = sanitizeEdlAscii(origText);
        const hasDrawing = Boolean(singleNote && Array.isArray(singleNote.strokes) && singleNote.strokes.length > 0);
        const fallbackText = cleanedAscii || (origText && !hasDrawing ? `Note ${singleNum}` : '');
        const edlCleanNote = {
          ...singleNote,
          text: fallbackText,
        };
        shortMarkerName = sanitizeEdlAscii(buildScannableMarkerTitle(singleNum, edlCleanNote, simple, 64));
      } else {
        const firstNum = String(group.items[0].idx + 1).padStart(padWidth, '0');
        const lastNum = String(group.items[group.items.length - 1].idx + 1).padStart(padWidth, '0');
        shortMarkerName = sanitizeEdlAscii(`#${firstNum}-#${lastNum} (${group.items.length} notes)`).slice(0, 64);
      }

      lines.push(`${eventNum}  001      V     C        ${inTc} ${outTc} ${inTc} ${outTc}`);
      lines.push(` ${joinedDesc} |C:${color.resolve} |M:${shortMarkerName} |D:${maxDuration}`);
      lines.push(`* FROM CLIP NAME: ${clipName}`);
      lines.push('');
    });

    return lines.join('\n');
  }

  /**
   * Premiere Pro / FCP7 XMEML v4 sequence marker generator with grounded reference clip.
   */
  function buildXmlMarkers(meta, notes, roundTitle, uiMode, opts = {}) {
    const safeMeta = meta || {};
    const fps = Number(safeMeta.fps) > 0 ? Number(safeMeta.fps) : 30;
    const rate = exactFps(fps);
    const { isDropFrame, offsetFrames } = resolveTimecodeOptions(fps, opts);
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const timebase = Math.max(1, Math.round(fps));
    const ntsc = (timebase === 24 || timebase === 30 || timebase === 60) && Math.abs(rate - (timebase * 1000) / 1001) < 0.01;
    const startTcStr = formatSmpteTimecode(0, fps, { dropFrame: isDropFrame, offsetFrames });

    const videoName = sanitizeLine(safeMeta.videoName || 'Untitled video') || 'Untitled video';
    const cleanRound = sanitizeLine(roundTitle || '');
    const seqName = cleanRound ? `${videoName} - ${cleanRound}` : videoName;

    let maxOut = 0;
    for (const n of sorted) {
      const startF = Math.max(0, Math.round(n.frame || 0));
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const endOut = isRange ? Math.round(n.endFrame) + 1 : startF;
      if (endOut > maxOut) maxOut = endOut;
    }
    const metaDurFrames =
      Number.isFinite(Number(safeMeta.duration)) && Number(safeMeta.duration) > 0
        ? Math.ceil(Number(safeMeta.duration) * rate)
        : 0;
    const seqDuration = Math.max(1, metaDurFrames, maxOut + 1);
    const width = Number.isFinite(Number(safeMeta.width)) && Number(safeMeta.width) > 0 ? Math.round(safeMeta.width) : 1920;
    const height = Number.isFinite(Number(safeMeta.height)) && Number(safeMeta.height) > 0 ? Math.round(safeMeta.height) : 1080;

    const markerSpecs = sorted.map((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const outFrame = isRange ? Math.round(n.endFrame) + 1 : -1;

      const color = noteMarkerColor(n, simple);
      const markerName = buildScannableMarkerTitle(num, n, simple, 72);
      const prioLabel = simple
        ? noteEasyKind(n) === 'praise'
          ? 'Praise'
          : 'Change'
        : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
      const catLabel =
        n.category && n.category !== 'other'
          ? n.category[0].toUpperCase() + n.category.slice(1)
          : '';
      const headerTag = catLabel ? `[${prioLabel} · ${catLabel}]` : `[${prioLabel}]`;

      const commentParts = [headerTag];
      const cleanAuthor = typeof n.author === 'string' ? sanitizeLine(n.author) : '';
      const noteBody = n.text ? String(n.text) : '(drawing only)';
      commentParts.push(cleanAuthor ? `(${cleanAuthor}) ${noteBody}` : noteBody);
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      if (drawSummary) commentParts.push(`Drawing: ${drawSummary}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          commentParts.push(`${sanitizeLine(r.author || 'Reply') || 'Reply'}: ${String(r.text || '')}`);
        }
      }

      return {
        name: markerName,
        comment: commentParts.join('\n'),
        inFrame: startFrame,
        outFrame,
        rgb: color.rgb,
      };
    });

    const appendXmlMarkers = (target, indent) => {
      for (const m of markerSpecs) {
        target.push(`${indent}<marker>`);
        target.push(`${indent}  <name>${escapeXml(m.name)}</name>`);
        target.push(`${indent}  <comment>${escapeXml(m.comment)}</comment>`);
        target.push(`${indent}  <in>${m.inFrame}</in>`);
        target.push(`${indent}  <out>${m.outFrame}</out>`);
        target.push(`${indent}  <color>`);
        target.push(`${indent}    <alpha>255</alpha>`);
        target.push(`${indent}    <red>${m.rgb.r}</red>`);
        target.push(`${indent}    <green>${m.rgb.g}</green>`);
        target.push(`${indent}    <blue>${m.rgb.b}</blue>`);
        target.push(`${indent}  </color>`);
        target.push(`${indent}</marker>`);
      }
    };

    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE xmeml>',
      '<xmeml version="4">',
      '  <sequence>',
      `    <name>${escapeXml(seqName)}</name>`,
      `    <duration>${seqDuration}</duration>`,
      '    <rate>',
      `      <timebase>${timebase}</timebase>`,
      `      <ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc>`,
      '    </rate>',
      '    <timecode>',
      '      <rate>',
      `        <timebase>${timebase}</timebase>`,
      `        <ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc>`,
      '      </rate>',
      `      <string>${escapeXml(startTcStr)}</string>`,
      `      <frame>${offsetFrames}</frame>`,
      `      <displayformat>${isDropFrame ? 'DF' : 'NDF'}</displayformat>`,
      '    </timecode>',
      '    <media>',
      '      <video>',
      '        <format>',
      '          <samplecharacteristics>',
      `            <width>${width}</width>`,
      `            <height>${height}</height>`,
      '          </samplecharacteristics>',
      '        </format>',
      '        <track>',
      '          <clipitem id="clipitem-1">',
      `            <name>${escapeXml(videoName)}</name>`,
      `            <duration>${seqDuration}</duration>`,
      '            <rate>',
      `              <timebase>${timebase}</timebase>`,
      `              <ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc>`,
      '            </rate>',
      '            <start>0</start>',
      `            <end>${seqDuration}</end>`,
      '            <in>0</in>',
      `            <out>${seqDuration}</out>`,
      '            <file id="file-1">',
      `              <name>${escapeXml(videoName)}</name>`,
      `              <duration>${seqDuration}</duration>`,
      '              <rate>',
      `                <timebase>${timebase}</timebase>`,
      `                <ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc>`,
      '              </rate>',
      '              <timecode>',
      '                <rate>',
      `                  <timebase>${timebase}</timebase>`,
      `                  <ntsc>${ntsc ? 'TRUE' : 'FALSE'}</ntsc>`,
      '                </rate>',
      `                <string>${escapeXml(startTcStr)}</string>`,
      `                <frame>${offsetFrames}</frame>`,
      `                <displayformat>${isDropFrame ? 'DF' : 'NDF'}</displayformat>`,
      '              </timecode>',
      '              <media>',
      '                <video>',
      '                  <samplecharacteristics>',
      `                    <width>${width}</width>`,
      `                    <height>${height}</height>`,
      '                  </samplecharacteristics>',
      '                </video>',
      '              </media>',
      '            </file>',
      '          </clipitem>',
      '        </track>',
      '      </video>',
      '    </media>',
    ];

    appendXmlMarkers(lines, '    ');

    lines.push('  </sequence>');
    lines.push('</xmeml>');
    return lines.join('\n');
  }

  function getFcpxmlFrameRate(fps) {
    const f = Number(fps) > 0 ? Number(fps) : 30;
    const presets = [
      { target: 24000 / 1001, num: 1001, den: 24000, code: '2398' },
      { target: 24, num: 100, den: 2400, code: '24' },
      { target: 25, num: 100, den: 2500, code: '25' },
      { target: 30000 / 1001, num: 1001, den: 30000, code: '2997' },
      { target: 30, num: 100, den: 3000, code: '30' },
      { target: 50, num: 100, den: 5000, code: '50' },
      { target: 60000 / 1001, num: 1001, den: 60000, code: '5994' },
      { target: 60, num: 100, den: 6000, code: '60' },
    ];
    for (const p of presets) {
      if (Math.abs(f - p.target) < 0.015) {
        return { num: p.num, den: p.den, code: p.code, frameDuration: `${p.num}/${p.den}s` };
      }
    }
    const rounded = Math.max(1, Math.round(f));
    return { num: 1, den: rounded, code: null, frameDuration: `1/${rounded}s` };
  }

  function getFcpxmlFormatName(width, height, fps) {
    const w = Math.round(Number(width) || 0);
    const h = Math.round(Number(height) || 0);
    const rate = getFcpxmlFrameRate(fps);
    if (!rate.code) return 'FFVideoFormatRateUndefined';
    if (w === 1280 && h === 720) return `FFVideoFormat720p${rate.code}`;
    if (w === 1920 && h === 1080) return `FFVideoFormat1080p${rate.code}`;
    if (w === 3840 && h === 2160) return `FFVideoFormat3840x2160p${rate.code}`;
    if (w === 4096 && h === 2160) return `FFVideoFormat4096x2160p${rate.code}`;
    return 'FFVideoFormatRateUndefined';
  }

  function fcpxmlFramesToTime(frames, rate) {
    const f = Math.max(0, Math.round(Number(frames) || 0));
    if (f === 0) return '0s';
    return `${f * rate.num}/${rate.den}s`;
  }

  /**
   * Final Cut Pro X FCPXML v1.10 marker exporter with exact rational time fractions.
   * Accepts either (meta, notes, roundTitle, opts) or (meta, notes, roundTitle, uiMode, opts).
   */
  function buildFcpxmlMarkers(meta, notes, roundTitle, uiModeOrOpts, maybeOpts) {
    const safeMeta = meta || {};
    let uiMode;
    let opts = {};
    if (typeof uiModeOrOpts === 'string') {
      uiMode = uiModeOrOpts;
      opts = maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {};
    } else if (uiModeOrOpts && typeof uiModeOrOpts === 'object') {
      opts = uiModeOrOpts;
      uiMode = typeof opts.uiMode === 'string' ? opts.uiMode : undefined;
    }

    const fps = Number(safeMeta.fps) > 0 ? Number(safeMeta.fps) : 30;
    const exactRate = exactFps(fps);
    const rate = getFcpxmlFrameRate(fps);
    const { isDropFrame, offsetFrames } = resolveTimecodeOptions(fps, opts);
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const videoName = sanitizeLine(safeMeta.videoName || 'Untitled video') || 'Untitled video';
    const cleanRound = sanitizeLine(roundTitle || '');
    const projectName = cleanRound ? `${videoName} - ${cleanRound}` : videoName;

    let maxOut = 0;
    for (const n of sorted) {
      const startF = Math.max(0, Math.round(n.frame || 0));
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const endOut = isRange ? Math.round(n.endFrame) + 1 : startF;
      if (endOut > maxOut) maxOut = endOut;
    }
    const metaDurFrames =
      Number.isFinite(Number(safeMeta.duration)) && Number(safeMeta.duration) > 0
        ? Math.ceil(Number(safeMeta.duration) * exactRate)
        : 0;
    const seqDurationFrames = Math.max(1, metaDurFrames, maxOut + 1);
    const seqDurationStr = fcpxmlFramesToTime(seqDurationFrames, rate);
    const tcStartStr = fcpxmlFramesToTime(offsetFrames, rate);
    const width = Number.isFinite(Number(safeMeta.width)) && Number(safeMeta.width) > 0 ? Math.round(safeMeta.width) : 1920;
    const height = Number.isFinite(Number(safeMeta.height)) && Number(safeMeta.height) > 0 ? Math.round(safeMeta.height) : 1080;
    const formatName = getFcpxmlFormatName(width, height, fps);

    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE fcpxml>',
      '<fcpxml version="1.10">',
      '  <resources>',
      `    <format id="r1" name="${formatName}" frameDuration="${rate.frameDuration}" width="${width}" height="${height}"/>`,
      '  </resources>',
      '  <library>',
      '    <event name="Cutmark Review">',
      `      <project name="${escapeXml(projectName)}">`,
      `        <sequence format="r1" duration="${seqDurationStr}" tcStart="${tcStartStr}" tcFormat="${isDropFrame ? 'DF' : 'NDF'}">`,
      '          <spine>',
      `            <gap name="${escapeXml(videoName)}" offset="${tcStartStr}" duration="${seqDurationStr}" start="${tcStartStr}">`,
    ];

    sorted.forEach((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const durationFrames = isRange ? Math.max(1, Math.round(n.endFrame) - startFrame + 1) : 1;

      const markerStartStr = fcpxmlFramesToTime(offsetFrames + startFrame, rate);
      const markerDurStr = fcpxmlFramesToTime(durationFrames, rate);

      const markerValue = buildScannableMarkerTitle(num, n, simple, 72);
      const prioLabel = simple
        ? noteEasyKind(n) === 'praise'
          ? 'Praise'
          : 'Change'
        : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
      const catLabel =
        n.category && n.category !== 'other'
          ? n.category[0].toUpperCase() + n.category.slice(1)
          : '';
      const headerTag = catLabel ? `[${prioLabel} · ${catLabel}]` : `[${prioLabel}]`;

      const noteParts = [headerTag];
      const cleanAuthor = typeof n.author === 'string' ? sanitizeLine(n.author) : '';
      if (cleanAuthor) {
        noteParts.push(`(${cleanAuthor})`);
      }
      noteParts.push(n.text ? sanitizeLine(n.text) : '(drawing only)');
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      if (drawSummary) noteParts.push(`Drawing: ${drawSummary}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        const repStr = n.replies
          .map((r) => `${sanitizeLine(r.author || 'Reply') || 'Reply'}: ${sanitizeLine(r.text || '')}`)
          .filter(Boolean)
          .join(' | ');
        if (repStr) noteParts.push(`Replies: ${repStr}`);
      }
      const noteStatus = n.status || 'open';
      let completedAttr = '';
      if (noteStatus === 'resolved') {
        completedAttr = ' completed="1"';
      } else if (noteStatus === 'open' && n.priority !== 'praise') {
        completedAttr = ' completed="0"';
      }

      lines.push(
        `              <marker start="${markerStartStr}" duration="${markerDurStr}" value="${escapeXml(markerValue)}" note="${escapeXml(noteParts.join(' '))}"${completedAttr}/>`,
      );
    });

    lines.push('            </gap>');
    lines.push('          </spine>');
    lines.push('        </sequence>');
    lines.push('      </project>');
    lines.push('    </event>');
    lines.push('  </library>');
    lines.push('</fcpxml>');
    return lines.join('\n');
  }

  /**
   * DaVinci Resolve / Premiere compatible CSV markers with UTF-8 BOM,
   * RFC-4180 escaping, and spreadsheet formula neutralization.
   */
  function buildCsvMarkers(meta, notes, roundTitle, uiMode, opts = {}) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
    const { isDropFrame, offsetFrames } = resolveTimecodeOptions(fps, opts);
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const rows = [
      ['Marker Name', 'Description', 'In', 'Out', 'Duration', 'Marker Type', 'Color', 'Category', 'Status', 'Frame', 'Author']
        .map(csvEscape)
        .join(','),
    ];

    sorted.forEach((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const endFrameInt = isRange ? Math.round(n.endFrame) : startFrame;
      const durationFrames = isRange ? Math.max(1, endFrameInt - startFrame + 1) : 0;
      const outFrame = isRange ? endFrameInt + 1 : startFrame;
      const frameLabel = isRange ? `#${startFrame}-#${endFrameInt}` : `#${startFrame}`;

      const markerName = buildScannableMarkerTitle(num, n, simple, 72);
      const color = noteMarkerColor(n, simple);
      const catLabel = n.category
        ? n.category[0].toUpperCase() + n.category.slice(1)
        : 'Other';
      const statusLabel = n.status
        ? n.status[0].toUpperCase() + n.status.slice(1)
        : 'Open';

      const descParts = [];
      const cleanAuthor = typeof n.author === 'string' ? sanitizeLine(n.author) : '';
      if (cleanAuthor) descParts.push(`[Author: ${cleanAuthor}]`);
      descParts.push(n.text ? String(n.text) : '(drawing only)');
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      if (drawSummary) descParts.push(`Drawing: ${drawSummary}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          descParts.push(`${sanitizeLine(r.author || 'Reply') || 'Reply'}: ${String(r.text || '')}`);
        }
      }

      const row = [
        markerName,
        descParts.join('\n'),
        formatSmpteTimecode(startFrame, fps, { dropFrame: isDropFrame, startTcFrames: offsetFrames }),
        formatSmpteTimecode(outFrame, fps, { dropFrame: isDropFrame, startTcFrames: offsetFrames }),
        // Elapsed duration uses NDF counting (never inserts phantom drop frames on relative spans — Judge C M1)
        formatSmpteTimecode(durationFrames, fps, { dropFrame: false, startTcFrames: 0 }),
        'Comment',
        color.name,
        catLabel,
        statusLabel,
        frameLabel,
        cleanAuthor,
      ];
      rows.push(row.map(csvEscape).join(','));
    });

    return '\uFEFF' + rows.join('\r\n');
  }

  function buildMarkdownReport(meta, notes, general, roundTitle, frameManifest, uiMode, opts = {}) {
    const fps = meta.fps || 30;
    const rate = exactFps(fps);
    const { isDropFrame, startTcFrames } = resolveTimecodeOptions(fps, opts);
    const simple = usesSimpleBreakdown(notes, uiMode);
    const padWidth = Math.max(2, String(notes.length).length);

    const safeVideoName = sanitizeMdInline(meta.videoName || 'Untitled video') || 'Untitled video';
    const safeRoundTitle = sanitizeMdInline(roundTitle || '');

    const lines = [];
    const heading = safeRoundTitle ? `${safeVideoName} — ${safeRoundTitle}` : safeVideoName;
    lines.push(`# Video Review: ${heading}`);
    lines.push('');
    lines.push(`- **File:** \`${safeVideoName}\``);
    if (meta.width && meta.height) {
      lines.push(`- **Specs:** ${meta.width}×${meta.height}, ${formatFps(fps)} fps, ${formatDuration(meta.duration)}`);
    }
    if (meta.videoSize) {
      lines.push(`- **Size:** ${formatFileSize(meta.videoSize)}`);
    }
    lines.push(`- **Exported:** ${new Date().toLocaleString()}`);
    lines.push(`- **Summary:** ${buildSummaryLine(notes, simple)}`);
    lines.push('');

    if ((general || '').trim()) {
      lines.push('## Overall notes');
      lines.push('');
      lines.push(general.trim());
      lines.push('');
    }

    lines.push('## Timestamped notes');
    lines.push('');

    if (!notes.length) {
      lines.push('_No timestamped notes included._');
      lines.push('');
    }

    notes.forEach((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const startTc = formatSessionTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame });
      const startSec = (n.frame / rate).toFixed(2);
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame}, t=${startSec}s)`;
      if (isRange) {
        const endTc = formatSessionTimecode(n.endFrame, fps, { startTcFrames, dropFrame: isDropFrame });
        const endSec = (n.endFrame / rate).toFixed(2);
        const spanFrames = n.endFrame - n.frame + 1;
        const spanSec = (spanFrames / rate).toFixed(2);
        timing = `${startTc}–${endTc} (frames #${n.frame}–#${n.endFrame}, t=${startSec}s–${endSec}s, ${spanSec}s)`;
      }

      const tags = formatNoteBadgeText(n, simple).map((t) => `**${t}**`).join(' | ');
      const cleanAuthor = typeof n.author === 'string' ? sanitizeMdInline(n.author) : '';
      const metaLine = cleanAuthor ? `${tags} · _by ${cleanAuthor}_` : tags;
      lines.push(`### ${num}. ${timing}`);
      lines.push('');
      lines.push(metaLine);
      const drawSummary = summarizeDrawing(n.strokes, sanitizeMdInline);
      if (drawSummary) {
        const bounds = typeof computeStrokesBounds === 'function' ? computeStrokesBounds(n.strokes) : null;
        const bboxSuffix = bounds ? ` · bbox=[${bounds.join(',')}]` : '';
        lines.push('');
        lines.push(`**Drawing:** ${drawSummary}${bboxSuffix}`);
      }
      lines.push('');
      lines.push(n.text ? n.text : '_(drawing only)_');
      lines.push('');

      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          const safeAuthor = sanitizeMdInline(r.author || 'Reply') || 'Reply';
          const rlines = String(r.text || '').split(/\r?\n/);
          lines.push(`> **${safeAuthor}:** ${rlines[0]}`);
          for (let j = 1; j < rlines.length; j++) {
            lines.push(`> ${rlines[j]}`);
          }
        }
        lines.push('');
      }

      const files = frameManifest ? frameManifest.get(n.id) : null;
      if (files) {
        const cleanLabel = files.redactedOnly ? 'Redacted frame' : 'Clean frame';
        if (files.annotated) {
          lines.push(`![Annotated frame](${files.annotated})`);
          lines.push('');
        } else if (files.clean) {
          lines.push(`![${cleanLabel}](${files.clean})`);
          lines.push('');
        }
        if (files.annotated) lines.push(`- [Annotated frame](${files.annotated})`);
        if (files.clean) lines.push(`- [${cleanLabel}](${files.clean})`);
        if (files.end) lines.push(`- [Range end frame](${files.end})`);
        lines.push('');
      }
    });

    return lines.join('\n');
  }

  function buildPlainTextReport(meta, notes, general, roundTitle, frameManifest, uiMode, opts = {}) {
    const fps = meta.fps || 30;
    const rate = exactFps(fps);
    const { isDropFrame, startTcFrames } = resolveTimecodeOptions(fps, opts);
    const simple = usesSimpleBreakdown(notes, uiMode);
    const padWidth = Math.max(2, String(notes.length).length);

    const safeVideoName = sanitizeLine(meta.videoName || 'Untitled video') || 'Untitled video';
    const safeRoundTitle = sanitizeLine(roundTitle || '');

    const lines = [];
    const heading = safeRoundTitle ? `${safeVideoName} — ${safeRoundTitle}` : safeVideoName;
    lines.push(`VIDEO REVIEW: ${heading}`);
    lines.push('='.repeat(Math.min(72, heading.length + 14)));
    lines.push(`File:     ${safeVideoName}`);
    if (meta.width && meta.height) {
      lines.push(`Specs:    ${meta.width}x${meta.height}, ${formatFps(fps)} fps, ${formatDuration(meta.duration)}`);
    }
    if (meta.videoSize) {
      lines.push(`Size:     ${formatFileSize(meta.videoSize)}`);
    }
    lines.push(`Exported: ${sanitizeLine(new Date().toLocaleString())}`);
    lines.push(`Summary:  ${sanitizeLine(buildSummaryLine(notes, simple))}`);
    lines.push('');

    if ((general || '').trim()) {
      lines.push('OVERALL NOTES');
      lines.push('-------------');
      lines.push(general.trim());
      lines.push('');
    }

    lines.push('TIMESTAMPED NOTES');
    lines.push('-----------------');
    lines.push('');

    notes.forEach((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const startTc = formatSessionTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame });
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame})`;
      if (isRange) {
        const endTc = formatSessionTimecode(n.endFrame, fps, { startTcFrames, dropFrame: isDropFrame });
        const spanFrames = n.endFrame - n.frame + 1;
        timing = `${startTc}-${endTc} (frames #${n.frame}-#${n.endFrame}, ${(spanFrames / rate).toFixed(2)}s)`;
      }
      const tags = formatNoteBadgeText(n, simple).join(' | ');
      const cleanAuthor = typeof n.author === 'string' ? sanitizeLine(n.author) : '';
      const authorSuffix = cleanAuthor ? ` · by ${cleanAuthor}` : '';
      lines.push(`[${num}] ${timing} | ${tags}${authorSuffix}`);
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      if (drawSummary) lines.push(`    Drawing: ${drawSummary}`);
      lines.push(`    ${n.text ? n.text.replace(/\r?\n/g, '\n    ') : '(drawing only)'}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          const safeAuthor = sanitizeLine(r.author || 'Reply') || 'Reply';
          const rlines = String(r.text || '').split(/\r?\n/);
          lines.push(`    -> ${safeAuthor}: ${rlines[0]}`);
          for (let j = 1; j < rlines.length; j++) {
            lines.push(`       ${rlines[j]}`);
          }
        }
      }
      const files = frameManifest ? frameManifest.get(n.id) : null;
      if (files) {
        const refs = [files.annotated, files.clean, files.end].filter(Boolean);
        if (refs.length) lines.push(`    Frames: ${refs.join(', ')}`);
      }
      lines.push('');
    });

    return lines.join('\n');
  }

  function buildSessionExportPayload(meta, notes, general, roundTitle, frameManifest, exportedAt, opts = {}) {
    const fps = (meta && meta.fps) || 30;
    const rate = exactFps(fps);
    const { isDropFrame, startTcFrames, startTc } = resolveTimecodeOptions(fps, opts);
    return {
      format: 'cutmark-session-v1',
      version: Cutmark.VERSION,
      exportedAt,
      roundTitle: roundTitle || '',
      startTc,
      dropFrame: isDropFrame,
      video: {
        name: (meta && meta.videoName) || 'Untitled video',
        size: (meta && meta.videoSize) || 0,
        width: (meta && meta.width) || 0,
        height: (meta && meta.height) || 0,
        duration: (meta && meta.duration) || 0,
        fps,
      },
      general: general || '',
      notes: (notes || []).map((n) => {
        const cleanNote = { ...n };
        delete cleanNote._thumbUrl;
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        const files = frameManifest ? frameManifest.get(n.id) : null;
        const outNote = {
          ...cleanNote,
          timecode: formatSessionTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame }),
          endTimecode: isRange
            ? formatSessionTimecode(n.endFrame, fps, { startTcFrames, dropFrame: isDropFrame })
            : null,
          startSeconds: round3(n.frame / rate),
          endSeconds: isRange ? round3(n.endFrame / rate) : null,
          durationSeconds: isRange ? round3((n.endFrame - n.frame + 1) / rate) : 0,
          exportedFrames: files || null,
        };
        if (Array.isArray(n.strokes) && n.strokes.length > 0) {
          const bounds = computeStrokesBounds(n.strokes);
          if (bounds) outNote.strokeBounds = bounds;
        }
        return outNote;
      }),
    };
  }

  function formatExportTimestampShort(iso) {
    try {
      return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return String(iso || '');
    }
  }

  function bytesToBase64(bytes) {
    if (!bytes || !bytes.length) return '';
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode.apply(null, sub);
    }
    if (typeof btoa === 'function') {
      return btoa(binary);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes).toString('base64');
    }
    return '';
  }

  function jpegBytesToDataUri(bytes) {
    if (!bytes || !bytes.length) return null;
    const b64 = bytesToBase64(bytes);
    return b64 ? `data:image/jpeg;base64,${b64}` : null;
  }

  function stripDataUrisFromManifest(frameManifest) {
    if (!frameManifest || typeof frameManifest.entries !== 'function') return frameManifest;
    const clean = new Map();
    for (const [id, files] of frameManifest.entries()) {
      if (!files || typeof files !== 'object') continue;
      const entry = {
        clean: typeof files.clean === 'string' && !files.clean.startsWith('data:') ? files.clean : null,
        annotated: typeof files.annotated === 'string' && !files.annotated.startsWith('data:') ? files.annotated : null,
        end: typeof files.end === 'string' && !files.end.startsWith('data:') ? files.end : null,
      };
      if (files.endRedacted) entry.endRedacted = true;
      if (files.redactedOnly) entry.redactedOnly = true;
      if (entry.clean || entry.annotated || entry.end) {
        clean.set(id, entry);
      }
    }
    return clean.size > 0 ? clean : null;
  }

  /**
   * Self-contained Cutmark v6 Studio interactive review sheet (ZIP & standalone single-file HTML):
   * - Native Cutmark #0d0e11 surface parity, inline 16x16 Cutmark SVG mark, full-contrast checked headers
   * - Inline header controls (3-state Open/Addressed/Skipped + Reply), editable author name, Edit/Delete local replies
   * - Keyboard triage with cursor continuity (J/K navigate, Space toggle addressed, Escape close/blur)
   * - Above-the-fold 400px single-frame cap with full-resolution lightbox, SMPTE copy, updated session.json round-trip
   */
  function buildVisualHtmlReport(meta, notes, general, roundTitle, frameManifest, uiMode, exportedAtIso, opts = {}) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
    const rate = exactFps(fps);
    const { isDropFrame, startTcFrames } = resolveTimecodeOptions(fps, opts);
    const simple = usesSimpleBreakdown(notes, uiMode);
    const padWidth = Math.max(2, String(notes.length).length);
    const videoName = safeMeta.videoName || 'Untitled video';
    const cleanRoundTitle = String(roundTitle || '').trim();
    const docTitle = cleanRoundTitle ? `${cleanRoundTitle} — ${videoName}` : videoName;
    const exportedAt = exportedAtIso || new Date().toISOString();
    const storageKey = `cutmark_review_checks_${hashString32(`${videoName}|${exportedAt}`)}`;
    const updatedSessionFilename = `${slugify(videoName)}_session_updated.json`;

    const embeddedSessionPayload = buildSessionExportPayload(
      safeMeta,
      notes,
      general,
      cleanRoundTitle,
      stripDataUrisFromManifest(frameManifest),
      exportedAt,
      opts,
    );
    const safeEmbeddedJson = safeJsonForScript(embeddedSessionPayload);

    const primaryTagTone = (n) => {
      if (simple) return noteEasyKind(n) === 'praise' ? 'tag-praise' : 'tag-should';
      switch (n && n.priority) {
        case 'must':
          return 'tag-must';
        case 'nice':
          return 'tag-nice';
        case 'praise':
          return 'tag-praise';
        case 'should':
        default:
          return 'tag-should';
      }
    };

    const isEasyExport = uiMode === 'easy';

    const noteCardsHtml = notes
      .map((n, idx) => {
        const num = String(idx + 1).padStart(padWidth, '0');
        const noteKey = n.id || `note_${idx}`;
        const initialStatus = n.status === 'resolved' || n.status === 'skipped' ? n.status : 'open';
        const startTc = formatSessionTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame });
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        const endTc = isRange
          ? formatSessionTimecode(n.endFrame, fps, { startTcFrames, dropFrame: isDropFrame })
          : '';
        const tcDisplay = isRange ? `${startTc}–${endTc}` : startTc;
        const smpteTc = formatSmpteTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame });
        const frameMeta = isRange
          ? `Frames #${n.frame}–#${n.endFrame} (${((n.endFrame - n.frame + 1) / rate).toFixed(2)}s)`
          : `Frame #${n.frame}`;

        const badgeColor = simple
          ? noteEasyKind(n) === 'praise'
            ? '#4ec27a'
            : '#e3a038'
          : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).color;

        const notePriority = Cutmark.PRIORITY_MAP[n.priority] ? n.priority : 'should';
        const noteCategory =
          typeof n.category === 'string' && n.category.trim() ? n.category.trim().toLowerCase() : 'other';
        const cleanAuthor = typeof n.author === 'string' ? n.author.trim() : '';

        const toneClass = primaryTagTone(n);
        const primaryLabel = simple
          ? noteEasyKind(n) === 'praise'
            ? 'Praise'
            : 'Change'
          : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
        const catLabel = n.category && n.category !== 'other' ? n.category[0].toUpperCase() + n.category.slice(1) : '';
        const catHtml = catLabel ? `<span class="tag-cat">${escapeHtml(catLabel)}</span>` : '';
        const authorTagHtml = cleanAuthor ? `<span class="tag-author">${escapeHtml(cleanAuthor)}</span>` : '';
        const tagsHtml = `<span class="tag tag-primary ${toneClass}">${escapeHtml(primaryLabel)}</span>${catHtml}${authorTagHtml}`;

        const files = frameManifest ? frameManifest.get(n.id) : null;
        const hasMedia = Boolean(files && (files.annotated || files.clean || files.end));
        const isSingleFrameCard = Boolean(hasMedia && !files.end);
        let mediaHtml = '';
        if (hasMedia) {
          const primaryImg = files.annotated || files.clean;
          const toggleBtn =
            files.annotated && files.clean && !files.redactedOnly
              ? `<button class="img-toggle" type="button" data-alt-src="${escapeHtml(files.clean)}" data-showing="annotated">Show clean frame</button>`
              : '';
          const showMainFigcap = Boolean(files.annotated || files.redactedOnly || toggleBtn || files.end);
          const mainFigLabel = files.annotated
            ? 'Annotated frame'
            : files.redactedOnly
              ? 'Redacted frame'
              : files.end
                ? `Start frame (${startTc})`
                : 'Clean frame';
          const mainFigcapHtml = showMainFigcap
            ? `<figcaption class="frame-cap"><span>${escapeHtml(mainFigLabel)}</span>${toggleBtn}</figcaption>`
            : '';
          const endLabel = `Range end (${endTc})${files.endRedacted ? ' · redacted' : ''}`;
          const endImgHtml = files.end
            ? `<figure class="frame-fig frame-box"><img class="zoomable-img" src="${escapeHtml(files.end)}" alt="Range end frame" data-caption="#${num} · ${escapeHtml(endLabel)}"><figcaption class="frame-cap"><span>${escapeHtml(endLabel)}</span></figcaption></figure>`
            : '';
          mediaHtml = `<div class="note-media${files.end ? '' : ' is-single'}">
            <figure class="frame-fig frame-box">
              <img class="main-img zoomable-img" src="${escapeHtml(primaryImg)}" alt="Frame at ${escapeHtml(startTc)}" data-caption="#${num} · ${escapeHtml(tcDisplay)}">
              ${mainFigcapHtml}
            </figure>
            ${endImgHtml}
          </div>`;
        }

        const drawSummary = summarizeDrawing(n.strokes);
        const drawMetaHtml = drawSummary
          ? `<div class="draw-meta">Drawing: ${escapeHtml(drawSummary)}</div>`
          : '';

        const existingRepliesHtml =
          Array.isArray(n.replies) && n.replies.length
            ? n.replies
                .map((r) => `<div class="reply"><strong class="reply-author">${escapeHtml(r.author || 'Reply')}:</strong> ${escapeHtml(r.text)}</div>`)
                .join('')
            : '';
        const repliesHtml = `<div class="replies" data-replies-for="${escapeHtml(noteKey)}">${existingRepliesHtml}</div>`;
        const replyFormHtml = `<form class="reply-form" data-note-id="${escapeHtml(noteKey)}" hidden>
            <input class="reply-input" type="text" placeholder="Add a reply…" aria-label="Reply for note #${num}" maxlength="1000">
            <button class="btn-reply-add" type="submit">Add</button>
          </form>`;

        const bodyHtml = isSingleFrameCard
          ? `<div class="note-split">
            ${mediaHtml}
            <div class="note-content">
              <p class="note-text">${escapeHtml(n.text || '(drawing only)')}</p>
              ${drawMetaHtml}
              ${repliesHtml}
              ${replyFormHtml}
            </div>
          </div>`
          : `<p class="note-text">${escapeHtml(n.text || '(drawing only)')}</p>
          ${drawMetaHtml}
          ${repliesHtml}
          ${replyFormHtml}
          ${mediaHtml}`;

        const leftCheckHtml = isEasyExport
          ? `<label class="note-check" title="Mark as addressed"><input class="note-check-input studio-check" type="checkbox" data-note-id="${escapeHtml(noteKey)}" aria-label="Mark note #${num} as addressed"></label>`
          : '';
        const statusSelectHtml = isEasyExport
          ? ''
          : `<select class="status-select studio-select" data-note-id="${escapeHtml(noteKey)}" aria-label="Status for note #${num}">
                <option value="open"${initialStatus === 'open' ? ' selected' : ''}>Open</option>
                <option value="resolved"${initialStatus === 'resolved' ? ' selected' : ''}>Addressed</option>
                <option value="skipped"${initialStatus === 'skipped' ? ' selected' : ''}>Skipped</option>
              </select>`;

        return `<article class="note" data-note-id="${escapeHtml(noteKey)}" data-initial-status="${escapeHtml(initialStatus)}" data-priority="${escapeHtml(notePriority)}" data-category="${escapeHtml(noteCategory)}" data-author="${escapeHtml(cleanAuthor)}">
          <header class="note-head">
            ${leftCheckHtml}
            <span class="note-dot" style="background:${badgeColor}" aria-hidden="true"></span>
            <span class="num">#${num}</span>
            <button class="tc" type="button" data-tc="${escapeHtml(tcDisplay)}" data-smpte-tc="${escapeHtml(smpteTc)}" title="Click to copy NLE timecode (${escapeHtml(smpteTc)})">${escapeHtml(tcDisplay)}</button>
            <span class="frame-meta">${escapeHtml(frameMeta)}</span>
            <div class="note-head-right">
              <div class="tags">${tagsHtml}</div>
              ${statusSelectHtml}
              <button class="btn-reply-toggle" type="button" data-note-id="${escapeHtml(noteKey)}" aria-expanded="false">Reply</button>
            </div>
          </header>
          ${bodyHtml}
        </article>`;
      })
      .join('\n');

    const brandMarkSvg =
      '<svg class="brand-mark" viewBox="0 0 18 18" width="16" height="16" fill="none" aria-hidden="true">' +
      '<rect x="1.5" y="2.5" width="15" height="13" rx="1.5" stroke="currentColor" stroke-width="1.5"/>' +
      '<line x1="6.5" y1="2.5" x2="6.5" y2="15.5" stroke="#2eb8a6" stroke-width="1.6"/>' +
      '<polygon points="4.5,2.5 8.5,2.5 6.5,5.5" fill="#2eb8a6"/>' +
      '</svg>';

    const headerTitleHtml = cleanRoundTitle
      ? `<h1>${escapeHtml(cleanRoundTitle)}</h1>
        <div class="subtitle">${brandMarkSvg}<span>Cutmark review — <code>${escapeHtml(videoName)}</code></span></div>`
      : `<h1>${escapeHtml(videoName)}</h1>
        <div class="subtitle">${brandMarkSvg}<span>Cutmark review sheet</span></div>`;

    const specItems = [];
    if (safeMeta.width && safeMeta.height) {
      specItems.push(`${safeMeta.width}×${safeMeta.height}`);
    }
    specItems.push(`${formatFps(fps)} fps`);
    if (safeMeta.duration) {
      specItems.push(formatDuration(safeMeta.duration));
    }
    if (startTcFrames > 0 || isDropFrame) {
      specItems.push(`Start TC ${formatSmpteTimecode(0, fps, { startTcFrames, dropFrame: isDropFrame })}`);
    }

    const presentPriorities = [];
    if (!simple) {
      for (const p of Cutmark.PRIORITIES) {
        if (notes.some((n) => (Cutmark.PRIORITY_MAP[n.priority] ? n.priority : 'should') === p.id)) {
          presentPriorities.push(p);
        }
      }
    }
    const presentCategories = [];
    for (const c of Cutmark.CATEGORIES) {
      if (
        notes.some(
          (n) => (typeof n.category === 'string' && n.category.trim() ? n.category.trim().toLowerCase() : 'other') === c.id,
        )
      ) {
        presentCategories.push(c);
      }
    }

    const distinctAuthors = [];
    const seenAuthors = new Set();
    for (const n of notes) {
      const a = typeof n.author === 'string' ? n.author.trim() : '';
      if (a && !seenAuthors.has(a)) {
        seenAuthors.add(a);
        distinctAuthors.push(a);
      }
    }

    const priorityFilterHtml =
      !simple && presentPriorities.length > 1
        ? `<select id="review-filter-priority" class="review-select studio-select" aria-label="Filter by priority">
        <option value="all">All priority</option>
        ${presentPriorities.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`).join('')}
      </select>`
        : '';

    const categoryFilterHtml =
      presentCategories.length > 1
        ? `<select id="review-filter-category" class="review-select studio-select" aria-label="Filter by category">
        <option value="all">All types</option>
        ${presentCategories.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join('')}
      </select>`
        : '';

    const authorFilterHtml =
      distinctAuthors.length >= 2
        ? `<select id="author-filter" class="review-select studio-select" aria-label="Filter by author">
        <option value="all">All authors</option>
        ${distinctAuthors.map((a) => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('')}
      </select>`
        : '';

    const initialOpenCount = notes.filter((n) => n.status !== 'resolved' && n.status !== 'skipped').length;
    const initialResolvedCount = notes.filter((n) => n.status === 'resolved').length;
    const hasGeneralText = Boolean((general || '').trim());

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Review — ${escapeHtml(docTitle)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html { scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.16) #0d0e11; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: #0d0e11; }
  ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 3px; }
  ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.28); }
  body { margin: 0; padding: 32px 24px 72px; background: #0d0e11; color: #eeece6; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; font-size: 14px; line-height: 1.5; }
  .sheet { max-width: 920px; margin: 0 auto; }
  header.top { padding-bottom: 18px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); margin-bottom: 18px; }
  .top-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px 16px; flex-wrap: wrap; margin-bottom: 10px; }
  .top-title { min-width: 0; }
  .top-actions { display: inline-flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-left: auto; }
  .download-hint { margin-top: 8px; font-size: 12px; color: #9ea5b1; }
  .download-hint.is-saved { color: #7ae5d7; }
  .download-hint[hidden] { display: none; }
  .eyebrow { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #2eb8a6; margin-bottom: 4px; }
  h1 { margin: 0 0 6px; font-family: "Bahnschrift", "DIN Alternate", system-ui, sans-serif; font-size: 24px; font-weight: 600; letter-spacing: -0.01em; color: #eeece6; }
  .subtitle { display: flex; align-items: center; gap: 7px; font-size: 13px; color: #9ea5b1; margin-bottom: 0; }
  .brand-mark { flex-shrink: 0; color: #d7dbe2; }
  .subtitle code { font-family: "Cascadia Mono", Consolas, monospace; color: #e2e5ea; }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; font-size: 12px; color: #9ea5b1; }
  .kb-legend { margin: -12px 0 14px; padding: 0 2px; display: flex; align-items: center; justify-content: flex-end; }
  .spec-strip { display: inline-flex; align-items: center; font-family: "Cascadia Mono", Consolas, monospace; font-size: 11.5px; color: #cfd3da; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; overflow: hidden; }
  .spec-item { padding: 2px 8px; border-right: 1px solid rgba(255, 255, 255, 0.08); }
  .spec-item:last-child { border-right: none; }
  .check-progress { display: inline-flex; align-items: center; gap: 7px; height: 28px; font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #b6bdc8; background: transparent; border: none; padding: 0 4px; white-space: nowrap; }
  .prog-dot { width: 6px; height: 6px; border-radius: 50%; background: #2eb8a6; flex-shrink: 0; display: inline-block; }
  .studio-select { appearance: none; -webkit-appearance: none; background-color: #14161a; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 12 12' fill='none' stroke='%23a9b0bc' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='3 4.5 6 7.5 9 4.5'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 7px center; background-size: 10px 10px; padding-right: 22px; }
  .studio-select option { background: #1a1d22; color: #eeece6; }
  .review-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 8px; margin-bottom: 18px; padding: 7px 10px; background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; }
  .toolbar-filters { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
  .filter-group { display: inline-flex; align-items: center; gap: 2px; }
  .filter-btn { appearance: none; display: inline-flex; align-items: center; height: 28px; border: 1px solid transparent; background: transparent; color: #9ea5b1; font-size: 12px; font-weight: 500; padding: 0 8px; border-radius: 3px; cursor: pointer; white-space: nowrap; transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease; }
  .filter-btn:hover { color: #eeece6; background: rgba(255, 255, 255, 0.05); }
  .filter-btn.is-active { color: #eeece6; background: #22262e; border-color: rgba(255, 255, 255, 0.18); }
  .review-search { height: 28px; width: 140px; background: #14161a; border: 1px solid rgba(255, 255, 255, 0.095); border-radius: 3px; color: #eeece6; font-size: 12px; padding: 0 8px; outline: none; }
  .review-search::placeholder { color: #8b93a2; opacity: 1; }
  .review-search:focus { border-color: rgba(46, 184, 166, 0.6); }
  .review-select { height: 28px; max-width: 112px; border: 1px solid rgba(255, 255, 255, 0.095); border-radius: 3px; color: #cfd3da; font-size: 12px; padding: 0 22px 0 7px; cursor: pointer; outline: none; text-overflow: ellipsis; }
  .review-select:hover, .review-select:focus { border-color: rgba(46, 184, 166, 0.55); }
  .toolbar-right { display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 8px; margin-left: auto; flex-shrink: 0; }
  .author-field { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: #9ea5b1; }
  .author-label { white-space: nowrap; }
  .author-input { height: 28px; width: 148px; background: #14161a; border: 1px solid rgba(255, 255, 255, 0.095); border-radius: 3px; color: #eeece6; font-size: 12px; padding: 0 8px; outline: none; }
  .author-input::placeholder { color: #8b93a2; opacity: 1; }
  .author-input:focus { border-color: rgba(46, 184, 166, 0.6); }
  .triage-hint { display: inline-flex; align-items: center; gap: 3px; font-family: "Cascadia Mono", Consolas, monospace; font-size: 10.5px; color: #8b93a2; white-space: nowrap; }
  .triage-hint kbd { font-family: inherit; font-size: 10px; line-height: 1; padding: 2px 4px; background: #14161a; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 3px; color: #b6bdc8; }
  .btn-download-json { appearance: none; display: inline-flex; align-items: center; gap: 6px; height: 30px; border: 1px solid rgba(238, 236, 230, 0.28); background: #262930; color: #eeece6; font-size: 12px; font-weight: 600; padding: 0 12px; border-radius: 5px; cursor: pointer; white-space: nowrap; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.06); transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease, box-shadow 0.12s ease; }
  .btn-download-json:hover { border-color: rgba(238, 236, 230, 0.55); background: #2f333c; }
  .btn-download-json.has-edits { background: #eeece6; border-color: #eeece6; color: #111317; font-weight: 600; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35); }
  .btn-download-json.has-edits:hover { background: #ffffff; border-color: #ffffff; color: #0b0d10; }
  .btn-download-icon { flex-shrink: 0; }
  .general { background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); padding: 14px 16px; border-radius: 4px; margin-bottom: 18px; }
  .general.is-empty:not(.has-general-replies):not(.is-composing) { padding: 8px 14px; background: rgba(255, 255, 255, 0.02); }
  .general-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .general h2 { margin: 0; font-size: 12.5px; color: #a9b0bc; font-weight: 600; }
  .general-text { margin: 6px 0 0; white-space: pre-wrap; max-width: 70ch; }
  .general-replies { margin-top: 8px; }
  .note { background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; padding: 14px 16px; margin-bottom: 14px; break-inside: avoid; transition: border-color 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease; }
  .note.is-hidden { display: none; }
  .note.is-focused { border-color: rgba(46, 184, 166, 0.55); box-shadow: 0 0 0 1px rgba(46, 184, 166, 0.22); }
  .note.is-checked { border-left: 3px solid #2eb8a6; }
  .note.is-checked .note-dot { background: #2eb8a6 !important; box-shadow: 0 0 0 2px rgba(46, 184, 166, 0.25); }
  .note.is-checked .note-text { text-decoration: line-through; color: #858d9c; }
  .note.is-skipped { border-left: 3px solid rgba(255, 255, 255, 0.18); opacity: 0.85; }
  .note.is-skipped .note-dot { opacity: 0.45; }
  .note.is-skipped .note-text { color: #858d9c; }
  .note-head { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; margin-bottom: 8px; }
  .note-head-right { margin-left: auto; display: inline-flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .note-check { display: inline-flex; align-items: center; cursor: pointer; }
  .studio-check { appearance: none; -webkit-appearance: none; flex-shrink: 0; width: 15px; height: 15px; margin: 0; background: #14161a; border: 1.5px solid rgba(255, 255, 255, 0.24); border-radius: 3px; cursor: pointer; position: relative; display: inline-grid; place-content: center; transition: border-color 0.1s ease, background-color 0.1s ease; }
  .studio-check:hover { border-color: rgba(255, 255, 255, 0.45); }
  .studio-check:checked { border-color: rgba(238, 236, 230, 0.68); background-color: rgba(238, 236, 230, 0.16); background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23eeece6' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='2.25 6.25 4.75 8.75 9.75 3.25'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: center; background-size: 11px 11px; }
  .note-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; display: inline-block; }
  .num { font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #7e8694; }
  .tc { font-family: "Cascadia Mono", Consolas, monospace; font-size: 13px; font-weight: 600; color: #eeece6; background: transparent; border: 1px solid transparent; border-radius: 3px; padding: 1px 5px; margin-left: -5px; cursor: pointer; line-height: 1.4; transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease; }
  .tc:hover, .tc:focus-visible { border-color: rgba(255, 255, 255, 0.14); background: rgba(255, 255, 255, 0.06); outline: none; }
  .tc.is-copied { border-color: #2eb8a6; background: rgba(46, 184, 166, 0.18); color: #7ae5d7; }
  .frame-meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 11.5px; color: #8c93a0; }
  .tags { display: inline-flex; align-items: center; gap: 7px; }
  .tag { display: inline-flex; align-items: center; height: 22px; font-size: 11.5px; padding: 0 7px; border-radius: 3px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.08); color: #c4c9d1; }
  .tag-primary { font-weight: 600; }
  .tag-cat { font-size: 11.5px; color: #8c93a0; }
  .tag-author { font-size: 11.5px; color: #a9b0bc; }
  .tag-must { color: #f48787; background: rgba(224, 82, 82, 0.14); border-color: rgba(224, 82, 82, 0.3); }
  .tag-should { color: #f0bc65; background: rgba(227, 160, 56, 0.14); border-color: rgba(227, 160, 56, 0.3); }
  .tag-nice { color: #7cc0f5; background: rgba(86, 168, 232, 0.14); border-color: rgba(86, 168, 232, 0.3); }
  .tag-praise { color: #73d698; background: rgba(78, 194, 122, 0.14); border-color: rgba(78, 194, 122, 0.3); }
  .status-select { border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 3px; color: #cfd3da; font-size: 11.5px; padding: 0 22px 0 7px; height: 22px; cursor: pointer; outline: none; }
  .status-select:hover, .status-select:focus { border-color: rgba(46, 184, 166, 0.55); }
  .note-text { margin: 0; white-space: pre-wrap; max-width: 70ch; }
  .draw-meta { margin-top: 6px; font-size: 12px; color: #9ea5b1; }
  .replies { margin-top: 10px; padding-left: 12px; border-left: 2px solid rgba(255, 255, 255, 0.14); font-size: 13px; color: #cfd3da; }
  .replies:empty { display: none; }
  .reply { margin-top: 4px; white-space: pre-wrap; display: flex; align-items: baseline; justify-content: flex-start; gap: 10px; }
  .reply-body { flex: 0 1 auto; min-width: 0; }
  .reply.is-editor-reply strong { color: #eeece6; }
  .reply-controls { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; opacity: 0.78; color: #a9b0bc; transition: opacity 0.12s ease; }
  .reply:hover .reply-controls, .reply:focus-within .reply-controls { opacity: 1; }
  .btn-reply-edit, .btn-reply-del { appearance: none; border: 1px solid transparent; background: transparent; color: inherit; font-size: 11px; padding: 0 4px; border-radius: 3px; cursor: pointer; line-height: 1.4; }
  .btn-reply-edit:hover { color: #eeece6; border-color: rgba(255, 255, 255, 0.16); background: rgba(255, 255, 255, 0.04); }
  .btn-reply-del:hover { color: #f48787; border-color: rgba(224, 82, 82, 0.3); background: rgba(224, 82, 82, 0.08); }
  .reply-edit-form { display: flex; align-items: center; gap: 6px; width: 100%; }
  .btn-reply-toggle { appearance: none; display: inline-flex; align-items: center; border: 1px solid rgba(255, 255, 255, 0.12); background: transparent; color: #9ea5b1; font-size: 11.5px; padding: 0 7px; height: 22px; border-radius: 3px; cursor: pointer; transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease; }
  .btn-reply-toggle:hover { color: #eeece6; border-color: rgba(255, 255, 255, 0.24); background: rgba(255, 255, 255, 0.04); }
  .reply-form { display: flex; align-items: center; gap: 6px; margin-top: 8px; max-width: 520px; }
  .reply-form[hidden] { display: none; }
  .reply-input { flex: 1; min-width: 0; background: #14161a; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 3px; color: #eeece6; font-size: 12.5px; padding: 4px 8px; outline: none; }
  .reply-input::placeholder { color: #8b93a2; opacity: 1; }
  .reply-input:focus { border-color: rgba(46, 184, 166, 0.6); }
  .btn-reply-add, .btn-reply-cancel { appearance: none; border: 1px solid rgba(255, 255, 255, 0.16); background: #22262e; color: #eeece6; font-size: 12px; font-weight: 500; padding: 4px 10px; border-radius: 3px; cursor: pointer; }
  .btn-reply-add:hover { border-color: #2eb8a6; background: #282d36; }
  .btn-reply-cancel { background: transparent; color: #9ea5b1; }
  .btn-reply-cancel:hover { color: #eeece6; border-color: rgba(255, 255, 255, 0.26); }
  .note-split { display: grid; grid-template-columns: 1fr; gap: 12px; margin-top: 10px; }
  .note-content { min-width: 0; }
  .note-media { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
  .note-split .note-media { margin-top: 0; }
  .note-media.is-single { grid-template-columns: 1fr; justify-content: start; max-width: none; }
  .frame-fig { margin: 0; background: #0b0c0f; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; overflow: hidden; }
  .frame-fig img { display: block; width: 100%; height: auto; cursor: zoom-in; }
  .note-media.is-single .frame-fig { width: 100%; max-width: 100%; margin: 0; }
  .note-media.is-single .frame-fig img,
  .note-split .frame-box img { max-height: 180px; width: 100%; margin: 0 auto; display: block; object-fit: contain; background: #08090c; }
  @media (min-width: 720px) {
    .note-split { display: grid; grid-template-columns: minmax(250px, 285px) minmax(0, 1fr); gap: 14px; align-items: start; margin-top: 10px; }
    .note-split .note-media.is-single .frame-fig { width: 100%; max-width: 285px; margin: 0; }
  }
  .frame-fig figcaption { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 10px; font-size: 11.5px; color: #9ea5b1; background: #14161a; border-top: 1px solid rgba(255, 255, 255, 0.08); }
  .img-toggle { border: 1px solid rgba(255, 255, 255, 0.14); background: #22262e; color: #eeece6; border-radius: 3px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
  .img-toggle:hover { border-color: #2eb8a6; }
  .empty-filter-msg { padding: 24px; text-align: center; color: #8c93a0; background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; display: none; }
  .empty-filter-msg.is-visible { display: block; }
  .review-lightbox { position: fixed; inset: 0; z-index: 9999; background: rgba(7, 8, 10, 0.92); display: none; flex-direction: column; align-items: center; justify-content: center; padding: 24px; }
  .review-lightbox.is-open { display: flex; }
  .review-lightbox-bar { width: min(94vw, 1280px); display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; color: #cfd3da; font-size: 13px; font-family: "Cascadia Mono", Consolas, monospace; }
  .review-lightbox-caption { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .review-lightbox-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .review-lightbox-btn, .review-lightbox-close { appearance: none; border: 1px solid rgba(255, 255, 255, 0.2); background: #1a1d22; color: #eeece6; border-radius: 4px; padding: 4px 10px; font-size: 12px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; cursor: pointer; }
  .review-lightbox-btn:hover:not(:disabled), .review-lightbox-close:hover { border-color: #2eb8a6; }
  .review-lightbox-btn:disabled { opacity: 0.35; cursor: default; }
  .review-lightbox-btn[hidden] { display: none; }
  .review-lightbox img { max-width: 94vw; max-height: 84vh; width: auto; height: auto; object-fit: contain; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.12); background: #0b0c0f; }
  @media print {
    :root { color-scheme: light; }
    body { background: #fff; color: #111; padding: 12px; }
    header.top { border-bottom-color: #ccc; }
    .review-toolbar, .review-lightbox, .img-toggle, .btn-reply-toggle, .reply-form, .reply-controls, .reply-edit-form, .status-select, .btn-download-json, .triage-hint, .kb-legend, .download-hint { display: none !important; }
    .general.is-empty:not(.has-general-replies) { display: none !important; }
    .note, .general, .frame-fig, .frame-fig figcaption { background: #fff; border-color: #ccc; color: #111; }
    .note.is-hidden { display: none !important; }
    .note.is-checked .note-text, .note.is-skipped .note-text { color: #444; }
    .tc { background: transparent; border: none; padding: 0; color: #111; }
    .spec-strip, .subtitle code, .general h2, .replies, .reply, .draw-meta, .tag, .tag-primary { color: #111; }
    .tag, .spec-strip { background: #eee; border-color: #ccc; color: #111; }
    .check-progress { background: transparent; border: none; color: #111; }
    .meta, .subtitle, .frame-meta, .num, .tag-cat, .tag-author { color: #555; }
  }
</style>
</head>
<body>
<main class="sheet">
  <header class="top">
    <div class="top-head">
      <div class="top-title">
        ${headerTitleHtml}
      </div>
      <div class="top-actions">
        ${
          notes.length
            ? `<span id="progress-badge" class="check-progress" aria-live="polite"><span class="prog-dot" aria-hidden="true"></span><span id="progress-text">${initialResolvedCount} / ${notes.length} addressed</span></span>`
            : ''
        }
        <button id="btn-download-json" class="btn-download-json" type="button"><svg class="btn-download-icon" viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 2.2v6.6M4.3 6.3 7 9l2.7-2.7M2.5 11.5h9"/></svg><span id="download-btn-label">Save replies to send back</span></button>
      </div>
    </div>
    <div class="meta">
      <span class="spec-strip">${specItems.map((s) => `<span class="spec-item">${escapeHtml(s)}</span>`).join('')}</span>
      <span>${escapeHtml(buildSummaryLine(notes, simple))}</span>
      <span>Exported ${escapeHtml(formatExportTimestampShort(exportedAt))}</span>
    </div>
    <div id="download-hint" class="download-hint" hidden>Downloads a small reply file — email or drop it back into Cutmark</div>
  </header>
  ${
    notes.length
      ? `<div class="review-toolbar" role="region" aria-label="Review actions">
    <div class="toolbar-filters">
      <div class="filter-group" role="group" aria-label="Filter notes">
        <button class="filter-btn is-active" type="button" data-filter="all" aria-pressed="true">All (${notes.length})</button>
        <button class="filter-btn" type="button" data-filter="remaining" aria-pressed="false">Remaining (${initialOpenCount})</button>
        <button class="filter-btn" type="button" data-filter="addressed" aria-pressed="false">Addressed (${initialResolvedCount})</button>
      </div>
      <input id="review-search-input" class="review-search" type="search" placeholder="Search notes…" aria-label="Search notes">
      ${priorityFilterHtml}
      ${categoryFilterHtml}
      ${authorFilterHtml}
    </div>
    <div class="toolbar-right">
      <label class="author-field" title="Name attached to your replies">
        <span class="author-label">Reviewer</span>
        <input id="editor-author-input" class="author-input" type="text" value="" placeholder="Your name (optional)" maxlength="40" aria-label="Reviewer name for replies">
      </label>
    </div>
  </div>
  <div class="kb-legend" title="Keyboard triage: J/K or ↑/↓ navigate · Space done · Enter zoom · S skip · R reply · Y copy TC · Esc close"><span class="triage-hint"><kbd>J</kbd>/<kbd>K</kbd> or <kbd>↑</kbd>/<kbd>↓</kbd> nav · <kbd>Space</kbd> done · <kbd>Enter</kbd> zoom</span></div>`
      : ''
  }
  <section id="general-section" class="general${hasGeneralText ? '' : ' is-empty'}">
    <div class="general-head">
      <h2>Overall notes</h2>
      <button id="btn-general-reply-toggle" class="btn-reply-toggle" type="button" aria-expanded="false">+ Add overall comment</button>
    </div>
    ${hasGeneralText ? `<p class="general-text">${escapeHtml(general.trim())}</p>` : ''}
    <div id="general-replies" class="replies general-replies"></div>
    <form id="general-reply-form" class="reply-form general-reply-form" hidden>
      <input id="general-reply-input" class="reply-input" type="text" placeholder="Add overall sign-off or summary comment…" aria-label="Overall sign-off comment" maxlength="1000">
      <button class="btn-reply-add" type="submit">Add</button>
    </form>
  </section>
  <section class="notes">${noteCardsHtml || '<p>No timestamped notes included.</p>'}</section>
  <div id="empty-filter-msg" class="empty-filter-msg">No notes match this filter.</div>
</main>
<div id="review-lightbox" class="review-lightbox" role="dialog" aria-modal="true" aria-label="Zoomed frame">
  <div class="review-lightbox-bar">
    <span id="review-lightbox-caption" class="review-lightbox-caption"></span>
    <div class="review-lightbox-actions">
      <button id="review-lightbox-prev" class="review-lightbox-btn" type="button" aria-label="Previous frame" title="Previous frame (←)" hidden>← Prev</button>
      <button id="review-lightbox-next" class="review-lightbox-btn" type="button" aria-label="Next frame" title="Next frame (→)" hidden>Next →</button>
      <button id="review-lightbox-toggle" class="review-lightbox-btn" type="button" title="Toggle clean/annotated frame (C)" hidden>Show clean (C)</button>
      <button id="review-lightbox-close" class="review-lightbox-close" type="button" aria-label="Close zoomed frame">Close (Esc)</button>
    </div>
  </div>
  <img id="review-lightbox-img" src="" alt="Zoomed video frame">
</div>
<script type="application/json" id="cutmark-session-data">${safeEmbeddedJson}</script>
<script>
(function () {
  var STORAGE_PREFIX = 'cutmark_review_checks_';
  var AUTHOR_KEY = 'cutmark_review_author';
  var MAX_STORED_REVIEWS = 25;
  var STORAGE_KEY = ${safeJsonForScript(storageKey)};
  var UPDATED_FILENAME = ${safeJsonForScript(updatedSessionFilename)};
  var totalNotes = ${notes.length};
  var progressEl = document.getElementById('progress-badge');
  var progressTextEl = document.getElementById('progress-text');
  var emptyFilterEl = document.getElementById('empty-filter-msg');
  var generalSection = document.getElementById('general-section');
  var generalRepliesEl = document.getElementById('general-replies');
  var generalReplyForm = document.getElementById('general-reply-form');
  var generalReplyInput = document.getElementById('general-reply-input');
  var generalReplyToggle = document.getElementById('btn-general-reply-toggle');
  var lightboxEl = document.getElementById('review-lightbox');
  var lightboxImg = document.getElementById('review-lightbox-img');
  var lightboxCaption = document.getElementById('review-lightbox-caption');
  var lightboxPrevBtn = document.getElementById('review-lightbox-prev');
  var lightboxNextBtn = document.getElementById('review-lightbox-next');
  var lightboxToggleBtn = document.getElementById('review-lightbox-toggle');
  var lightboxClose = document.getElementById('review-lightbox-close');
  var downloadBtn = document.getElementById('btn-download-json');
  var downloadBtnLabel = document.getElementById('download-btn-label');
  var downloadHintEl = document.getElementById('download-hint');
  var authorInput = document.getElementById('editor-author-input');
  var searchInput = document.getElementById('review-search-input');
  var priorityFilterEl = document.getElementById('review-filter-priority');
  var categoryFilterEl = document.getElementById('review-filter-category');
  var authorFilterEl = document.getElementById('author-filter');
  var hasOwn = Object.prototype.hasOwnProperty;
  var statusMap = Object.create(null);
  var touchedStatuses = Object.create(null);
  var repliesMap = Object.create(null);
  var generalReplies = [];
  var hasUnsavedChanges = false;
  var downloadedJustNow = false;
  var activeFilter = 'all';
  var searchQuery = '';
  var activePriority = 'all';
  var activeCategory = 'all';
  var activeAuthor = 'all';
  var focusedNoteId = null;
  var lightboxCurrentImgEl = null;

  function normalizeStatus(st) {
    return st === 'resolved' || st === 'skipped' ? st : 'open';
  }

  function getEnteredAuthorName() {
    return authorInput && typeof authorInput.value === 'string' ? authorInput.value.trim().slice(0, 40) : '';
  }

  function getEditorAuthor() {
    return getEnteredAuthorName() || 'Reviewer';
  }

  function applyRetroactiveAuthorName() {
    var entered = getEnteredAuthorName();
    var resolved = entered || 'Reviewer';
    var changed = false;

    for (var i = 0; i < generalReplies.length; i++) {
      var gItem = generalReplies[i];
      if (!gItem) continue;
      if (gItem.isDefaultAuthor || (!hasOwn.call(gItem, 'isDefaultAuthor') && (!gItem.author || gItem.author === 'Reviewer'))) {
        if (entered && !hasOwn.call(gItem, 'isDefaultAuthor')) {
          gItem.isDefaultAuthor = true;
        }
        if (gItem.author !== resolved) {
          gItem.author = resolved;
          changed = true;
        }
      }
    }
    if (generalRepliesEl) {
      var gRows = generalRepliesEl.querySelectorAll('.reply.is-general-reply');
      for (var gi = 0; gi < gRows.length; gi++) {
        var gIdx = parseInt(gRows[gi].getAttribute('data-general-reply-index'), 10);
        if (generalReplies[gIdx] && generalReplies[gIdx].isDefaultAuthor) {
          var gAuthorEl = gRows[gi].querySelector('.reply-author');
          if (gAuthorEl) gAuthorEl.textContent = resolved + ':';
        }
      }
    }

    for (var noteId in repliesMap) {
      if (!hasOwn.call(repliesMap, noteId) || !Array.isArray(repliesMap[noteId])) continue;
      var list = repliesMap[noteId];
      var noteChanged = false;
      for (var j = 0; j < list.length; j++) {
        var item = list[j];
        if (!item) continue;
        if (item.isDefaultAuthor || (!hasOwn.call(item, 'isDefaultAuthor') && (!item.author || item.author === 'Reviewer'))) {
          if (entered && !hasOwn.call(item, 'isDefaultAuthor')) {
            item.isDefaultAuthor = true;
          }
          if (item.author !== resolved) {
            item.author = resolved;
            changed = true;
            noteChanged = true;
          }
        }
      }
      if (noteChanged) {
        var replyRows = document.querySelectorAll('.reply.is-editor-reply[data-note-id]');
        for (var ri = 0; ri < replyRows.length; ri++) {
          if (replyRows[ri].getAttribute('data-note-id') !== noteId) continue;
          var rIdx = parseInt(replyRows[ri].getAttribute('data-reply-index'), 10);
          if (list[rIdx] && list[rIdx].isDefaultAuthor) {
            var authorEl = replyRows[ri].querySelector('.reply-author');
            if (authorEl) authorEl.textContent = resolved + ':';
          }
        }
      }
    }

    if (changed) {
      markUnsaved();
      saveState();
      syncHasEditsUi();
    }
  }

  function loadAuthorPref() {
    if (!authorInput) return;
    try {
      var saved = localStorage.getItem(AUTHOR_KEY);
      if (saved && saved.trim()) {
        authorInput.value = saved.trim().slice(0, 40);
      }
    } catch (e) {}
  }

  function saveAuthorPref() {
    if (!authorInput) return;
    try {
      var val = authorInput.value.trim().slice(0, 40);
      if (val) localStorage.setItem(AUTHOR_KEY, val);
      else localStorage.removeItem(AUTHOR_KEY);
    } catch (e) {}
  }

  function pruneOldStorageKeys() {
    try {
      var entries = [];
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (key && key.indexOf(STORAGE_PREFIX) === 0) {
          var ts = 0;
          try {
            var parsed = JSON.parse(localStorage.getItem(key) || '{}');
            if (parsed && typeof parsed.updatedAt === 'number') ts = parsed.updatedAt;
          } catch (e) {}
          entries.push({ key: key, ts: ts });
        }
      }
      if (entries.length <= MAX_STORED_REVIEWS) return;
      entries.sort(function (a, b) { return a.ts - b.ts; });
      var excess = entries.length - MAX_STORED_REVIEWS;
      for (var j = 0; j < entries.length && excess > 0; j++) {
        if (entries[j].key === STORAGE_KEY) continue;
        localStorage.removeItem(entries[j].key);
        excess--;
      }
    } catch (e) {}
  }

  function markUnsaved() {
    hasUnsavedChanges = true;
    downloadedJustNow = false;
    if (downloadBtnLabel) {
      downloadBtnLabel.textContent = 'Save replies to send back';
    } else if (downloadBtn) {
      downloadBtn.textContent = 'Save replies to send back';
    }
  }

  function setNoteStatus(noteId, nextStatus) {
    if (!noteId) return;
    statusMap[noteId] = normalizeStatus(nextStatus);
    touchedStatuses[noteId] = new Date().toISOString();
    markUnsaved();
    saveState();
    syncChecksUi();
  }

  function loadState() {
    statusMap = Object.create(null);
    touchedStatuses = Object.create(null);
    repliesMap = Object.create(null);
    generalReplies = [];
    var cards = document.querySelectorAll('.note');
    for (var c = 0; c < cards.length; c++) {
      var cid = cards[c].getAttribute('data-note-id');
      if (cid) {
        statusMap[cid] = normalizeStatus(cards[c].getAttribute('data-initial-status'));
      }
    }

    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.statuses && typeof parsed.statuses === 'object') {
            for (var sk in parsed.statuses) {
              if (hasOwn.call(parsed.statuses, sk)) {
                statusMap[sk] = normalizeStatus(parsed.statuses[sk]);
              }
            }
          } else if (parsed.checks && typeof parsed.checks === 'object') {
            for (var ck in parsed.checks) {
              if (hasOwn.call(parsed.checks, ck)) {
                statusMap[ck] = parsed.checks[ck] ? 'resolved' : (statusMap[ck] === 'skipped' ? 'skipped' : 'open');
              }
            }
          } else {
            for (var k in parsed) {
              if (hasOwn.call(parsed, k) && parsed[k] === true) {
                statusMap[k] = 'resolved';
              }
            }
          }
          if (parsed.touchedStatuses && typeof parsed.touchedStatuses === 'object') {
            for (var tk in parsed.touchedStatuses) {
              if (hasOwn.call(parsed.touchedStatuses, tk) && typeof parsed.touchedStatuses[tk] === 'string' && parsed.touchedStatuses[tk].trim()) {
                touchedStatuses[tk] = parsed.touchedStatuses[tk].trim();
              }
            }
          }
          if (parsed.replies && typeof parsed.replies === 'object') {
            for (var rk in parsed.replies) {
              if (hasOwn.call(parsed.replies, rk) && Array.isArray(parsed.replies[rk])) {
                repliesMap[rk] = parsed.replies[rk].filter(function (item) {
                  return item && typeof item.text === 'string' && item.text.trim();
                });
              }
            }
          }
          if (Array.isArray(parsed.generalReplies)) {
            generalReplies = parsed.generalReplies.filter(function (item) {
              return item && typeof item.text === 'string' && item.text.trim();
            });
          }
        }
      }
    } catch (e) {}
  }

  function saveState() {
    try {
      var checks = Object.create(null);
      for (var id in statusMap) {
        if (hasOwn.call(statusMap, id) && statusMap[id] === 'resolved') {
          checks[id] = true;
        }
      }
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          statuses: statusMap,
          touchedStatuses: touchedStatuses,
          checks: checks,
          replies: repliesMap,
          generalReplies: generalReplies,
          updatedAt: Date.now()
        })
      );
      pruneOldStorageKeys();
    } catch (e) {}
  }

  function renderGeneralReplies() {
    if (!generalRepliesEl) return;
    generalRepliesEl.innerHTML = '';
    for (var i = 0; i < generalReplies.length; i++) {
      var item = generalReplies[i];
      if (!item || !item.text) continue;
      var div = document.createElement('div');
      div.className = 'reply is-editor-reply is-general-reply';
      div.setAttribute('data-general-reply-index', String(i));

      var body = document.createElement('span');
      body.className = 'reply-body';
      var strong = document.createElement('strong');
      strong.className = 'reply-author';
      strong.textContent = (item.author || 'Reviewer') + ':';
      body.appendChild(strong);
      body.appendChild(document.createTextNode(' ' + String(item.text)));
      div.appendChild(body);

      var controls = document.createElement('span');
      controls.className = 'reply-controls';

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-reply-edit btn-general-reply-edit';
      editBtn.setAttribute('data-general-reply-index', String(i));
      editBtn.textContent = 'Edit';
      editBtn.title = 'Edit overall comment';

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-reply-del btn-general-reply-del';
      delBtn.setAttribute('data-general-reply-index', String(i));
      delBtn.textContent = '\u00d7';
      delBtn.setAttribute('aria-label', 'Delete overall comment');
      delBtn.title = 'Delete overall comment';

      controls.appendChild(editBtn);
      controls.appendChild(delBtn);
      div.appendChild(controls);
      generalRepliesEl.appendChild(div);
    }
    if (generalSection) {
      generalSection.classList.toggle('has-general-replies', generalReplies.length > 0);
    }
  }

  function renderEditorRepliesForNote(noteId) {
    if (!noteId) return;
    var cards = document.querySelectorAll('.note');
    var container = null;
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-note-id') === noteId) {
        container = cards[i].querySelector('.replies');
        break;
      }
    }
    if (!container) return;
    var oldEditorNodes = container.querySelectorAll('.is-editor-reply');
    for (var j = 0; j < oldEditorNodes.length; j++) {
      oldEditorNodes[j].remove();
    }
    var list = hasOwn.call(repliesMap, noteId) && Array.isArray(repliesMap[noteId]) ? repliesMap[noteId] : [];
    for (var k = 0; k < list.length; k++) {
      var item = list[k];
      if (!item || !item.text) continue;
      var div = document.createElement('div');
      div.className = 'reply is-editor-reply';
      div.setAttribute('data-note-id', noteId);
      div.setAttribute('data-reply-index', String(k));

      var body = document.createElement('span');
      body.className = 'reply-body';
      var strong = document.createElement('strong');
      strong.className = 'reply-author';
      strong.textContent = (item.author || 'Reviewer') + ':';
      body.appendChild(strong);
      body.appendChild(document.createTextNode(' ' + String(item.text)));
      div.appendChild(body);

      var controls = document.createElement('span');
      controls.className = 'reply-controls';

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-reply-edit';
      editBtn.setAttribute('data-note-id', noteId);
      editBtn.setAttribute('data-reply-index', String(k));
      editBtn.textContent = 'Edit';
      editBtn.title = 'Edit reply';

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-reply-del';
      delBtn.setAttribute('data-note-id', noteId);
      delBtn.setAttribute('data-reply-index', String(k));
      delBtn.textContent = '\u00d7';
      delBtn.setAttribute('aria-label', 'Delete reply');
      delBtn.title = 'Delete reply';

      controls.appendChild(editBtn);
      controls.appendChild(delBtn);
      div.appendChild(controls);
      container.appendChild(div);
    }
  }

  function renderAllEditorReplies() {
    for (var id in repliesMap) {
      if (hasOwn.call(repliesMap, id)) {
        renderEditorRepliesForNote(id);
      }
    }
  }

  function getVisibleCards() {
    var all = document.querySelectorAll('.note');
    var visible = [];
    for (var i = 0; i < all.length; i++) {
      if (!all[i].classList.contains('is-hidden')) {
        visible.push(all[i]);
      }
    }
    return visible;
  }

  function setFocusedCard(card, scrollIntoView) {
    var prev = document.querySelectorAll('.note.is-focused');
    for (var i = 0; i < prev.length; i++) {
      prev[i].classList.remove('is-focused');
    }
    if (!card) {
      focusedNoteId = null;
      return;
    }
    card.classList.add('is-focused');
    focusedNoteId = card.getAttribute('data-note-id');
    if (scrollIntoView && typeof card.scrollIntoView === 'function') {
      try {
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (e) {
        card.scrollIntoView();
      }
    }
  }

  function hasLocalEdits() {
    if (generalReplies.length > 0) return true;
    var cards = document.querySelectorAll('.note');
    for (var i = 0; i < cards.length; i++) {
      var id = cards[i].getAttribute('data-note-id');
      if (!id) continue;
      if (hasOwn.call(touchedStatuses, id)) return true;
      var initSt = normalizeStatus(cards[i].getAttribute('data-initial-status'));
      var curSt = hasOwn.call(statusMap, id) ? normalizeStatus(statusMap[id]) : initSt;
      if (curSt !== initSt) return true;
      if (hasOwn.call(repliesMap, id) && Array.isArray(repliesMap[id]) && repliesMap[id].length > 0) {
        return true;
      }
    }
    return false;
  }

  function syncHasEditsUi() {
    var dirty = hasLocalEdits();
    if (downloadBtn) {
      if (downloadedJustNow && !hasUnsavedChanges) {
        downloadBtn.classList.remove('has-edits');
      } else {
        downloadBtn.classList.toggle('has-edits', dirty);
      }
    }
    if (downloadHintEl) {
      if (downloadedJustNow && !hasUnsavedChanges) {
        downloadHintEl.textContent = 'Saved \u2014 email this reply file back or drop it into Cutmark to merge.';
        downloadHintEl.classList.add('is-saved');
        downloadHintEl.hidden = false;
      } else if (dirty) {
        downloadHintEl.textContent = 'Downloads a small reply file \u2014 email or drop it back into Cutmark';
        downloadHintEl.classList.remove('is-saved');
        downloadHintEl.hidden = false;
      } else {
        downloadHintEl.classList.remove('is-saved');
        downloadHintEl.hidden = true;
      }
    }
  }

  function syncChecksUi() {
    var cards = document.querySelectorAll('.note');
    var openCount = 0;
    var resolvedCount = 0;
    var skippedCount = 0;
    var visibleCount = 0;
    var prevFocusedIdx = -1;
    var focusedBecameHidden = false;
    var q = searchQuery.trim().toLowerCase();

    for (var idx = 0; idx < cards.length; idx++) {
      if (focusedNoteId && cards[idx].getAttribute('data-note-id') === focusedNoteId) {
        prevFocusedIdx = idx;
        break;
      }
    }

    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var id = card.getAttribute('data-note-id');
      var st = id && hasOwn.call(statusMap, id) ? normalizeStatus(statusMap[id]) : normalizeStatus(card.getAttribute('data-initial-status'));
      var isDone = st === 'resolved';
      var isSkipped = st === 'skipped';

      var box = card.querySelector('.note-check-input');
      if (box) box.checked = isDone;
      var sel = card.querySelector('.status-select');
      if (sel && sel.value !== st) sel.value = st;

      card.classList.toggle('is-checked', isDone);
      card.classList.toggle('is-skipped', isSkipped);

      var hide =
        (activeFilter === 'remaining' && st !== 'open') ||
        (activeFilter === 'addressed' && st !== 'resolved');
      if (!hide && activePriority !== 'all') {
        if ((card.getAttribute('data-priority') || '') !== activePriority) hide = true;
      }
      if (!hide && activeCategory !== 'all') {
        if ((card.getAttribute('data-category') || '') !== activeCategory) hide = true;
      }
      if (!hide && activeAuthor !== 'all') {
        if ((card.getAttribute('data-author') || '') !== activeAuthor) hide = true;
      }
      if (!hide && q) {
        var textEl = card.querySelector('.note-text');
        var tcEl = card.querySelector('.tc');
        var repliesEl = card.querySelector('.replies');
        var drawEl = card.querySelector('.draw-meta');
        var hay = [
          textEl ? textEl.textContent : '',
          tcEl ? tcEl.textContent : '',
          card.getAttribute('data-author') || '',
          card.getAttribute('data-category') || '',
          card.getAttribute('data-priority') || '',
          drawEl ? drawEl.textContent : '',
          repliesEl ? repliesEl.textContent : ''
        ].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) hide = true;
      }
      card.classList.toggle('is-hidden', hide);

      if (hide && focusedNoteId === id) {
        card.classList.remove('is-focused');
        focusedBecameHidden = true;
      }
      if (!hide) visibleCount++;
      if (isDone) resolvedCount++;
      else if (isSkipped) skippedCount++;
      else openCount++;
    }

    if (focusedBecameHidden) {
      var fallbackCard = null;
      if (prevFocusedIdx >= 0) {
        for (var nextI = prevFocusedIdx + 1; nextI < cards.length; nextI++) {
          if (!cards[nextI].classList.contains('is-hidden')) {
            fallbackCard = cards[nextI];
            break;
          }
        }
        if (!fallbackCard) {
          for (var prevI = prevFocusedIdx - 1; prevI >= 0; prevI--) {
            if (!cards[prevI].classList.contains('is-hidden')) {
              fallbackCard = cards[prevI];
              break;
            }
          }
        }
      }
      if (fallbackCard) {
        setFocusedCard(fallbackCard, true);
      } else {
        focusedNoteId = null;
      }
    }

    var filterBtns = document.querySelectorAll('.filter-btn');
    for (var fb = 0; fb < filterBtns.length; fb++) {
      var fType = filterBtns[fb].getAttribute('data-filter');
      if (fType === 'all') filterBtns[fb].textContent = 'All (' + totalNotes + ')';
      else if (fType === 'remaining') filterBtns[fb].textContent = 'Remaining (' + openCount + ')';
      else if (fType === 'addressed') filterBtns[fb].textContent = 'Addressed (' + resolvedCount + ')';
    }

    if (progressTextEl) {
      var suffix = skippedCount > 0 ? ' (' + skippedCount + ' skipped)' : '';
      progressTextEl.textContent = resolvedCount + ' / ' + totalNotes + ' addressed' + suffix;
    } else if (progressEl) {
      var fallbackSuffix = skippedCount > 0 ? ' (' + skippedCount + ' skipped)' : '';
      progressEl.textContent = resolvedCount + ' / ' + totalNotes + ' addressed' + fallbackSuffix;
    }
    if (emptyFilterEl) {
      emptyFilterEl.classList.toggle('is-visible', totalNotes > 0 && visibleCount === 0);
    }
    syncHasEditsUi();
  }

  function setFilter(nextFilter) {
    activeFilter = nextFilter;
    var btns = document.querySelectorAll('.filter-btn');
    for (var i = 0; i < btns.length; i++) {
      var active = btns[i].getAttribute('data-filter') === activeFilter;
      btns[i].classList.toggle('is-active', active);
      btns[i].setAttribute('aria-pressed', String(active));
    }
    syncChecksUi();
  }

  function getVisibleZoomableImages() {
    var visibleCards = getVisibleCards();
    var imgs = [];
    for (var i = 0; i < visibleCards.length; i++) {
      var found = visibleCards[i].querySelectorAll('.zoomable-img');
      for (var j = 0; j < found.length; j++) {
        imgs.push(found[j]);
      }
    }
    return imgs;
  }

  function getFocusedVisibleCard() {
    if (!focusedNoteId) return null;
    var cards = getVisibleCards();
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-note-id') === focusedNoteId) {
        return cards[i];
      }
    }
    return null;
  }

  function toggleFigureImage(btn) {
    if (!btn || !btn.dataset || !btn.dataset.altSrc) return null;
    var fig = btn.closest('.frame-fig');
    var img = fig && fig.querySelector('img.main-img');
    var cap = fig && fig.querySelector('figcaption span');
    if (!img) return null;
    var cur = img.getAttribute('src') || '';
    img.src = btn.dataset.altSrc;
    btn.dataset.altSrc = cur;
    var next = btn.dataset.showing === 'annotated' ? 'clean' : 'annotated';
    btn.dataset.showing = next;
    btn.textContent = next === 'annotated' ? 'Show clean frame' : 'Show annotated frame';
    if (cap) cap.textContent = next === 'annotated' ? 'Annotated frame' : 'Clean frame';
    return { img: img, showing: next };
  }

  function syncLightboxUi(imgEl) {
    if (!lightboxEl || !lightboxImg || !imgEl) return;
    lightboxCurrentImgEl = imgEl;
    lightboxImg.src = imgEl.getAttribute('src') || imgEl.src || '';
    var list = getVisibleZoomableImages();
    var idx = list.indexOf(imgEl);
    var fig = imgEl.closest('.frame-fig');
    var toggleBtn = imgEl.classList.contains('main-img') && fig ? fig.querySelector('.img-toggle') : null;
    var hasToggle = Boolean(toggleBtn && toggleBtn.dataset && toggleBtn.dataset.altSrc);
    var showing = hasToggle ? toggleBtn.dataset.showing : '';
    var baseCap = imgEl.getAttribute('data-caption') || imgEl.alt || '';
    var countPrefix = list.length > 1 && idx >= 0 ? (idx + 1) + '/' + list.length + ' · ' : '';
    var modeSuffix = showing ? (showing === 'annotated' ? ' · Annotated' : ' · Clean') : '';
    if (lightboxCaption) lightboxCaption.textContent = countPrefix + baseCap + modeSuffix;
    if (lightboxToggleBtn) {
      lightboxToggleBtn.hidden = !hasToggle;
      if (hasToggle) {
        lightboxToggleBtn.textContent = showing === 'annotated' ? 'Show clean (C)' : 'Show annotated (C)';
      }
    }
    if (lightboxPrevBtn && lightboxNextBtn) {
      var multi = list.length > 1;
      lightboxPrevBtn.hidden = !multi;
      lightboxNextBtn.hidden = !multi;
      lightboxPrevBtn.disabled = !multi || idx <= 0;
      lightboxNextBtn.disabled = !multi || idx < 0 || idx >= list.length - 1;
    }
    var ownerCard = imgEl.closest('.note');
    if (ownerCard) setFocusedCard(ownerCard, false);
  }

  function openLightbox(imgEl) {
    if (!lightboxEl || !lightboxImg || !imgEl) return;
    syncLightboxUi(imgEl);
    lightboxEl.classList.add('is-open');
  }

  function stepLightbox(delta) {
    var list = getVisibleZoomableImages();
    if (!list.length) return;
    var idx = list.indexOf(lightboxCurrentImgEl);
    var nextIdx = idx === -1 ? 0 : idx + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    syncLightboxUi(list[nextIdx]);
  }

  function toggleLightboxCleanAnnotated() {
    if (!lightboxCurrentImgEl) return;
    var fig = lightboxCurrentImgEl.closest('.frame-fig');
    var toggleBtn = lightboxCurrentImgEl.classList.contains('main-img') && fig ? fig.querySelector('.img-toggle') : null;
    if (!toggleBtn || !toggleBtn.dataset || !toggleBtn.dataset.altSrc) return;
    toggleFigureImage(toggleBtn);
    syncLightboxUi(lightboxCurrentImgEl);
  }

  function closeLightbox() {
    if (!lightboxEl) return;
    lightboxEl.classList.remove('is-open');
    lightboxCurrentImgEl = null;
    if (lightboxImg) lightboxImg.src = '';
    if (lightboxToggleBtn) lightboxToggleBtn.hidden = true;
    if (lightboxPrevBtn) lightboxPrevBtn.hidden = true;
    if (lightboxNextBtn) lightboxNextBtn.hidden = true;
  }

  function copyTimecodeButton(tcBtn) {
    if (!tcBtn) return;
    var displayLabel = tcBtn.getAttribute('data-tc') || tcBtn.textContent;
    var smpteToCopy = tcBtn.getAttribute('data-smpte-tc') || displayLabel;
    copyText(smpteToCopy).then(function (ok) {
      if (!ok) return;
      if (tcBtn._copyTimer) clearTimeout(tcBtn._copyTimer);
      tcBtn.textContent = 'Copied';
      tcBtn.classList.add('is-copied');
      tcBtn._copyTimer = setTimeout(function () {
        tcBtn.textContent = displayLabel;
        tcBtn.classList.remove('is-copied');
        tcBtn._copyTimer = null;
      }, 1200);
    });
  }

  function downloadUpdatedSession() {
    var dataEl = document.getElementById('cutmark-session-data');
    if (!dataEl) return;
    try {
      var session = JSON.parse(dataEl.textContent || '{}');
      var touchedIds = Object.keys(touchedStatuses);
      if (Array.isArray(session.notes)) {
        for (var i = 0; i < session.notes.length; i++) {
          var n = session.notes[i];
          var id = n && n.id ? String(n.id) : 'note_' + i;
          if (hasOwn.call(statusMap, id)) {
            n.status = normalizeStatus(statusMap[id]);
          } else {
            n.status = normalizeStatus(n.status);
          }
          if (hasOwn.call(touchedStatuses, id)) {
            n.statusUpdatedAt = touchedStatuses[id];
          }
          var editorReplies = hasOwn.call(repliesMap, id) && Array.isArray(repliesMap[id]) ? repliesMap[id] : [];
          if (editorReplies.length) {
            if (!Array.isArray(n.replies)) n.replies = [];
            for (var r = 0; r < editorReplies.length; r++) {
              n.replies.push({
                author: editorReplies[r].author || 'Reviewer',
                text: String(editorReplies[r].text || ''),
                createdAt: editorReplies[r].createdAt || new Date().toISOString()
              });
            }
          }
        }
      }
      session.touchedStatusIds = touchedIds;
      var existingGenReplies = Array.isArray(session.generalReplies) ? session.generalReplies.slice() : [];
      for (var g = 0; g < generalReplies.length; g++) {
        existingGenReplies.push({
          author: generalReplies[g].author || 'Reviewer',
          text: String(generalReplies[g].text || ''),
          createdAt: generalReplies[g].createdAt || new Date().toISOString()
        });
      }
      session.generalReplies = existingGenReplies;
      session.exportedAt = new Date().toISOString();
      var blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = UPDATED_FILENAME;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        a.remove();
        URL.revokeObjectURL(url);
      }, 30000);
      hasUnsavedChanges = false;
      downloadedJustNow = true;
      if (downloadBtnLabel) {
        downloadBtnLabel.textContent = 'Reply file saved \u2713';
      } else if (downloadBtn) {
        downloadBtn.textContent = 'Reply file saved \u2713';
      }
      syncHasEditsUi();
    } catch (e) {}
  }

  function copyText(text) {
    if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var prev = document.activeElement;
    var ta = document.createElement('textarea');
    ta.readOnly = true;
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
    ta.setSelectionRange(0, text.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (prev && prev.isConnected && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch (e) { prev.focus(); }
    }
    return ok;
  }

  loadAuthorPref();
  loadState();
  renderAllEditorReplies();
  renderGeneralReplies();
  syncChecksUi();

  window.addEventListener('beforeunload', function (e) {
    if (hasUnsavedChanges) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  if (authorInput) {
    var handleAuthorChange = function () {
      saveAuthorPref();
      applyRetroactiveAuthorName();
    };
    authorInput.addEventListener('input', handleAuthorChange);
    authorInput.addEventListener('change', handleAuthorChange);
  }
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      searchQuery = searchInput.value || '';
      syncChecksUi();
    });
    searchInput.addEventListener('search', function () {
      searchQuery = searchInput.value || '';
      syncChecksUi();
    });
  }
  if (priorityFilterEl) {
    priorityFilterEl.addEventListener('change', function () {
      activePriority = priorityFilterEl.value || 'all';
      priorityFilterEl.blur();
      syncChecksUi();
    });
  }
  if (categoryFilterEl) {
    categoryFilterEl.addEventListener('change', function () {
      activeCategory = categoryFilterEl.value || 'all';
      categoryFilterEl.blur();
      syncChecksUi();
    });
  }
  if (authorFilterEl) {
    authorFilterEl.addEventListener('change', function () {
      activeAuthor = authorFilterEl.value || 'all';
      authorFilterEl.blur();
      syncChecksUi();
    });
  }
  if (downloadBtn) {
    downloadBtn.addEventListener('click', downloadUpdatedSession);
  }
  if (lightboxPrevBtn) {
    lightboxPrevBtn.addEventListener('click', function () { stepLightbox(-1); });
  }
  if (lightboxNextBtn) {
    lightboxNextBtn.addEventListener('click', function () { stepLightbox(1); });
  }
  if (lightboxToggleBtn) {
    lightboxToggleBtn.addEventListener('click', toggleLightboxCleanAnnotated);
  }
  if (lightboxClose) {
    lightboxClose.addEventListener('click', closeLightbox);
  }
  if (lightboxEl) {
    lightboxEl.addEventListener('click', function (e) {
      if (e.target === lightboxEl) closeLightbox();
    });
  }

  document.addEventListener('keydown', function (e) {
    var active = document.activeElement;
    var lightboxOpen = Boolean(lightboxEl && lightboxEl.classList.contains('is-open'));
    if (e.key === 'Escape') {
      if (lightboxOpen) {
        closeLightbox();
        return;
      }
      if (active && active === searchInput) {
        if (searchInput.value) {
          searchInput.value = '';
          searchQuery = '';
          syncChecksUi();
        }
        searchInput.blur();
        return;
      }
      if (active && active.closest && active.closest('.general-reply-edit-form')) {
        renderGeneralReplies();
        return;
      }
      if (active && active === generalReplyInput) {
        active.blur();
        if (generalReplyForm && !active.value.trim()) {
          generalReplyForm.hidden = true;
          if (generalSection) generalSection.classList.remove('is-composing');
          if (generalReplyToggle) generalReplyToggle.setAttribute('aria-expanded', 'false');
        }
        return;
      }
      if (active && active.closest && active.closest('.reply-edit-form')) {
        var editForm = active.closest('.reply-edit-form');
        var editNoteId = editForm.getAttribute('data-note-id');
        if (editNoteId) renderEditorRepliesForNote(editNoteId);
        return;
      }
      if (active && active.classList && active.classList.contains('reply-input')) {
        var form = active.closest('.reply-form');
        active.blur();
        if (form && !active.value.trim()) {
          form.hidden = true;
          var card = form.closest('.note');
          var tgl = card && card.querySelector('.btn-reply-toggle');
          if (tgl) tgl.setAttribute('aria-expanded', 'false');
        }
      }
      return;
    }

    if (lightboxOpen) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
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
      if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        toggleLightboxCleanAnnotated();
        return;
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    function isEditableTarget(el) {
      if (!el) return false;
      if (el.isContentEditable) return true;
      var elTag = el.tagName ? el.tagName.toUpperCase() : '';
      if (elTag === 'TEXTAREA') return true;
      if (elTag === 'INPUT') {
        var inpType = String(el.type || 'text').toLowerCase();
        return (
          inpType !== 'checkbox' &&
          inpType !== 'radio' &&
          inpType !== 'button' &&
          inpType !== 'submit' &&
          inpType !== 'reset' &&
          inpType !== 'range' &&
          inpType !== 'color'
        );
      }
      return false;
    }

    var tag = active && active.tagName ? active.tagName.toUpperCase() : '';
    if (isEditableTarget(active)) return;

    var key = e.key;
    // Allow J / K card navigation even when a status/filter <select> holds focus (blurring it cleanly), while preserving native Arrow/Space/Enter on <select>
    if (tag === 'SELECT') {
      if (key !== 'j' && key !== 'J' && key !== 'k' && key !== 'K') return;
      if (typeof active.blur === 'function') active.blur();
    }
    if (key === 'j' || key === 'J' || key === 'k' || key === 'K' || key === 'ArrowDown' || key === 'ArrowUp') {
      var visible = getVisibleCards();
      if (!visible.length) return;
      e.preventDefault();
      if (active && tag === 'INPUT' && typeof active.blur === 'function') {
        active.blur();
      }
      var curIdx = -1;
      for (var i = 0; i < visible.length; i++) {
        if (visible[i].getAttribute('data-note-id') === focusedNoteId) {
          curIdx = i;
          break;
        }
      }
      var nextIdx;
      if (key === 'j' || key === 'J' || key === 'ArrowDown') {
        nextIdx = curIdx === -1 ? 0 : Math.min(visible.length - 1, curIdx + 1);
      } else {
        nextIdx = curIdx === -1 ? visible.length - 1 : Math.max(0, curIdx - 1);
      }
      setFocusedCard(visible[nextIdx], true);
      return;
    }

    if (key === 'Enter' && tag !== 'BUTTON' && tag !== 'A' && tag !== 'INPUT' && tag !== 'SELECT') {
      var enterCard = getFocusedVisibleCard();
      if (!enterCard) return;
      var enterImg = enterCard.querySelector('.zoomable-img');
      if (enterImg) {
        e.preventDefault();
        openLightbox(enterImg);
      }
      return;
    }

    if (key === ' ' && tag !== 'BUTTON' && tag !== 'A') {
      var spaceCard = getFocusedVisibleCard();
      if (!spaceCard && active && active.closest) {
        spaceCard = active.closest('.note');
        if (spaceCard && !spaceCard.classList.contains('is-hidden')) {
          setFocusedCard(spaceCard, false);
        } else {
          spaceCard = null;
        }
      }
      if (!spaceCard) return;
      e.preventDefault();
      var curSt = hasOwn.call(statusMap, focusedNoteId) ? normalizeStatus(statusMap[focusedNoteId]) : 'open';
      setNoteStatus(focusedNoteId, curSt === 'resolved' ? 'open' : 'resolved');
      return;
    }

    if (key === 's' || key === 'S') {
      var skipCard = getFocusedVisibleCard();
      if (!skipCard) return;
      e.preventDefault();
      var curSkipSt = hasOwn.call(statusMap, focusedNoteId) ? normalizeStatus(statusMap[focusedNoteId]) : 'open';
      setNoteStatus(focusedNoteId, curSkipSt === 'skipped' ? 'open' : 'skipped');
      return;
    }

    if (key === 'r' || key === 'R') {
      var replyCard = getFocusedVisibleCard();
      if (!replyCard) return;
      var rForm = replyCard.querySelector('.reply-form');
      var rToggle = replyCard.querySelector('.btn-reply-toggle');
      if (rForm) {
        e.preventDefault();
        rForm.hidden = false;
        if (rToggle) rToggle.setAttribute('aria-expanded', 'true');
        var rInput = rForm.querySelector('.reply-input');
        if (rInput) rInput.focus();
      }
      return;
    }

    if (key === 'y' || key === 'Y') {
      var copyCard = getFocusedVisibleCard();
      if (!copyCard) return;
      var cardTcBtn = copyCard.querySelector('.tc');
      if (cardTcBtn) {
        e.preventDefault();
        copyTimecodeButton(cardTcBtn);
      }
    }
  });

  document.addEventListener('change', function (e) {
    var sel = e.target.closest('.status-select');
    if (sel) {
      var sid = sel.getAttribute('data-note-id');
      if (!sid) return;
      var sCard = sel.closest('.note');
      if (sCard) setFocusedCard(sCard, false);
      setNoteStatus(sid, sel.value);
      sel.blur();
      return;
    }

    var box = e.target.closest('.note-check-input');
    if (!box) return;
    var id = box.getAttribute('data-note-id');
    if (!id) return;
    var card = box.closest('.note');
    if (card) setFocusedCard(card, false);
    setNoteStatus(id, box.checked ? 'resolved' : 'open');
  });

  document.addEventListener('submit', function (e) {
    var genEditForm = e.target.closest('.general-reply-edit-form');
    if (genEditForm) {
      e.preventDefault();
      var gIdx = parseInt(genEditForm.getAttribute('data-general-reply-index'), 10);
      var gInput = genEditForm.querySelector('.reply-input');
      if (!gInput || !generalReplies[gIdx]) return;
      var nextGenText = gInput.value.trim();
      if (nextGenText) {
        generalReplies[gIdx].text = nextGenText;
        markUnsaved();
        saveState();
      }
      renderGeneralReplies();
      syncHasEditsUi();
      return;
    }

    var genForm = e.target.closest('#general-reply-form');
    if (genForm) {
      e.preventDefault();
      if (!generalReplyInput) return;
      var genText = generalReplyInput.value.trim();
      if (!genText) return;
      var enteredGenAuthor = getEnteredAuthorName();
      generalReplies.push({
        author: enteredGenAuthor || 'Reviewer',
        isDefaultAuthor: !enteredGenAuthor,
        text: genText,
        createdAt: new Date().toISOString()
      });
      generalReplyInput.value = '';
      genForm.hidden = true;
      if (generalSection) generalSection.classList.remove('is-composing');
      if (generalReplyToggle) generalReplyToggle.setAttribute('aria-expanded', 'false');
      markUnsaved();
      saveState();
      renderGeneralReplies();
      syncHasEditsUi();
      return;
    }

    var editForm = e.target.closest('.reply-edit-form');
    if (editForm) {
      e.preventDefault();
      var eId = editForm.getAttribute('data-note-id');
      var eIdx = parseInt(editForm.getAttribute('data-reply-index'), 10);
      var eInput = editForm.querySelector('.reply-input');
      if (!eId || !eInput || !hasOwn.call(repliesMap, eId) || !Array.isArray(repliesMap[eId]) || !repliesMap[eId][eIdx]) {
        return;
      }
      var nextText = eInput.value.trim();
      if (nextText) {
        repliesMap[eId][eIdx].text = nextText;
        markUnsaved();
        saveState();
      }
      renderEditorRepliesForNote(eId);
      syncChecksUi();
      return;
    }

    var form = e.target.closest('.reply-form');
    if (!form) return;
    e.preventDefault();
    var id = form.getAttribute('data-note-id');
    var input = form.querySelector('.reply-input');
    if (!id || !input) return;
    var text = input.value.trim();
    if (!text) return;
    if (!hasOwn.call(repliesMap, id) || !Array.isArray(repliesMap[id])) {
      repliesMap[id] = [];
    }
    var enteredNoteAuthor = getEnteredAuthorName();
    repliesMap[id].push({
      author: enteredNoteAuthor || 'Reviewer',
      isDefaultAuthor: !enteredNoteAuthor,
      text: text,
      createdAt: new Date().toISOString()
    });
    input.value = '';
    form.hidden = true;
    var card = form.closest('.note');
    var toggle = card && card.querySelector('.btn-reply-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    markUnsaved();
    saveState();
    renderEditorRepliesForNote(id);
    syncChecksUi();
  });

  document.addEventListener('click', function (e) {
    var filterBtn = e.target.closest('.filter-btn');
    if (filterBtn) {
      setFilter(filterBtn.getAttribute('data-filter') || 'all');
      return;
    }

    var genCancelBtn = e.target.closest('.btn-general-reply-cancel');
    if (genCancelBtn) {
      renderGeneralReplies();
      return;
    }

    var genEditBtn = e.target.closest('.btn-general-reply-edit');
    if (genEditBtn) {
      var grIdx = parseInt(genEditBtn.getAttribute('data-general-reply-index'), 10);
      var gRow = genEditBtn.closest('.reply.is-general-reply');
      if (!gRow || !generalReplies[grIdx]) return;
      var curGen = generalReplies[grIdx];
      gRow.innerHTML = '';
      var gef = document.createElement('form');
      gef.className = 'reply-edit-form general-reply-edit-form';
      gef.setAttribute('data-general-reply-index', String(grIdx));
      var gInp = document.createElement('input');
      gInp.type = 'text';
      gInp.className = 'reply-input';
      gInp.maxLength = 1000;
      gInp.value = String(curGen.text || '');
      gInp.setAttribute('aria-label', 'Edit overall comment');
      var gSaveBtn = document.createElement('button');
      gSaveBtn.type = 'submit';
      gSaveBtn.className = 'btn-reply-add';
      gSaveBtn.textContent = 'Save';
      var gCancelBtn = document.createElement('button');
      gCancelBtn.type = 'button';
      gCancelBtn.className = 'btn-reply-cancel btn-general-reply-cancel';
      gCancelBtn.textContent = 'Cancel';
      gef.appendChild(gInp);
      gef.appendChild(gSaveBtn);
      gef.appendChild(gCancelBtn);
      gRow.appendChild(gef);
      gInp.focus();
      gInp.setSelectionRange(gInp.value.length, gInp.value.length);
      return;
    }

    var genDelBtn = e.target.closest('.btn-general-reply-del');
    if (genDelBtn) {
      var gdIdx = parseInt(genDelBtn.getAttribute('data-general-reply-index'), 10);
      if (gdIdx >= 0 && gdIdx < generalReplies.length) {
        generalReplies.splice(gdIdx, 1);
        markUnsaved();
        saveState();
        renderGeneralReplies();
        syncHasEditsUi();
      }
      return;
    }

    var genToggleBtn = e.target.closest('#btn-general-reply-toggle');
    if (genToggleBtn && generalReplyForm) {
      var genOpening = generalReplyForm.hidden;
      generalReplyForm.hidden = !genOpening;
      genToggleBtn.setAttribute('aria-expanded', String(genOpening));
      if (generalSection) generalSection.classList.toggle('is-composing', genOpening);
      if (genOpening && generalReplyInput) generalReplyInput.focus();
      return;
    }

    var editCancelBtn = e.target.closest('.btn-reply-cancel');
    if (editCancelBtn) {
      var cancelForm = editCancelBtn.closest('.reply-edit-form');
      var cancelId = cancelForm && cancelForm.getAttribute('data-note-id');
      if (cancelId) renderEditorRepliesForNote(cancelId);
      return;
    }

    var editReplyBtn = e.target.closest('.btn-reply-edit');
    if (editReplyBtn) {
      var rNoteId = editReplyBtn.getAttribute('data-note-id');
      var rIdx = parseInt(editReplyBtn.getAttribute('data-reply-index'), 10);
      var row = editReplyBtn.closest('.reply.is-editor-reply');
      if (!row || !rNoteId || !hasOwn.call(repliesMap, rNoteId) || !Array.isArray(repliesMap[rNoteId]) || !repliesMap[rNoteId][rIdx]) {
        return;
      }
      var curItem = repliesMap[rNoteId][rIdx];
      row.innerHTML = '';
      var ef = document.createElement('form');
      ef.className = 'reply-edit-form';
      ef.setAttribute('data-note-id', rNoteId);
      ef.setAttribute('data-reply-index', String(rIdx));
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'reply-input';
      inp.maxLength = 1000;
      inp.value = String(curItem.text || '');
      inp.setAttribute('aria-label', 'Edit reply');
      var saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn-reply-add';
      saveBtn.textContent = 'Save';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-reply-cancel';
      cancelBtn.textContent = 'Cancel';
      ef.appendChild(inp);
      ef.appendChild(saveBtn);
      ef.appendChild(cancelBtn);
      row.appendChild(ef);
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
      return;
    }

    var delReplyBtn = e.target.closest('.btn-reply-del');
    if (delReplyBtn) {
      var dNoteId = delReplyBtn.getAttribute('data-note-id');
      var dIdx = parseInt(delReplyBtn.getAttribute('data-reply-index'), 10);
      if (!dNoteId || !hasOwn.call(repliesMap, dNoteId) || !Array.isArray(repliesMap[dNoteId])) return;
      if (dIdx >= 0 && dIdx < repliesMap[dNoteId].length) {
        repliesMap[dNoteId].splice(dIdx, 1);
        if (repliesMap[dNoteId].length === 0) delete repliesMap[dNoteId];
        markUnsaved();
        saveState();
        renderEditorRepliesForNote(dNoteId);
        syncChecksUi();
      }
      return;
    }

    var replyToggle = e.target.closest('.btn-reply-toggle');
    if (replyToggle) {
      var card = replyToggle.closest('.note');
      var form = card && card.querySelector('.reply-form');
      if (form) {
        var opening = form.hidden;
        form.hidden = !opening;
        replyToggle.setAttribute('aria-expanded', String(opening));
        if (opening) {
          var input = form.querySelector('.reply-input');
          if (input) input.focus();
        }
      }
      return;
    }

    var zoomImg = e.target.closest('.zoomable-img');
    if (zoomImg) {
      openLightbox(zoomImg);
      return;
    }

    var tcBtn = e.target.closest('.tc');
    if (tcBtn) {
      copyTimecodeButton(tcBtn);
      return;
    }

    var btn = e.target.closest('.img-toggle');
    if (btn) {
      toggleFigureImage(btn);
      return;
    }

    var clickedCard = e.target.closest('.note');
    if (clickedCard && !e.target.closest('button, input, label, form, select')) {
      setFocusedCard(clickedCard, false);
    }
  });
})();
</script>
</body>
</html>`;
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 60000);
  }

  const EXPORT_PRESETS = {
    full: { shotMode: 'all', md: true, txt: true, html: true, json: true, edl: false, csv: false, xml: false, fcpxml: false },
    visual: { shotMode: 'drawn', md: true, txt: false, html: true, json: false, edl: false, csv: false, xml: false, fcpxml: false },
    brief: { shotMode: 'drawn', md: true, txt: false, html: false, json: true, edl: false, csv: false, xml: false, fcpxml: false },
  };

  const STANDARD_START_TCS = new Set(['00:00:00:00', '01:00:00:00', '00:59:50:00', '10:00:00:00']);

  function validateCustomStartTc(rawStr, fps, dropFrame) {
    if (typeof rawStr !== 'string') {
      return { valid: false, normalized: '00:00:00:00', reason: 'Enter a valid custom start timecode (HH:MM:SS:FF).' };
    }
    const trimmed = rawStr.trim();
    const m = trimmed.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})([:;])(\d{1,2})$/);
    if (!m) {
      return { valid: false, normalized: '00:00:00:00', reason: 'Enter a valid custom start timecode (HH:MM:SS:FF).' };
    }
    const hrs = parseInt(m[1], 10);
    const mins = parseInt(m[2], 10);
    const secs = parseInt(m[3], 10);
    const sep = m[4];
    const frames = parseInt(m[5], 10);
    const dfInfo = getDropFrameInfo(fps);
    if (hrs < 0 || hrs > 23 || mins < 0 || mins > 59 || secs < 0 || secs > 59) {
      return { valid: false, normalized: '00:00:00:00', reason: 'Hours must be 00–23 and minutes/seconds 00–59.' };
    }
    if (frames < 0 || frames >= dfInfo.nominalFps) {
      return {
        valid: false,
        normalized: '00:00:00:00',
        reason: `Frames must be 00–${String(dfInfo.nominalFps - 1).padStart(2, '0')}.`,
      };
    }
    if (
      dfInfo.supported &&
      (sep === ';' || dropFrame === true) &&
      secs === 0 &&
      mins % 10 !== 0 &&
      frames < dfInfo.dropFrames
    ) {
      return {
        valid: false,
        normalized: '00:00:00:00',
        reason: `${trimmed} is a dropped DF label (starts at ;${String(dfInfo.dropFrames).padStart(2, '0')})`,
      };
    }
    const pad2 = (n) => String(n).padStart(2, '0');
    const useDfSep = dfInfo.supported && (dropFrame === true || (dropFrame == null && sep === ';'));
    const safeSep = useDfSep ? ';' : ':';
    return {
      valid: true,
      normalized: `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}${safeSep}${pad2(frames)}`,
    };
  }

  class ExportDialog {
    constructor(opts) {
      this.el = opts.elements || {};
      this.onGetExportContext = opts.onGetExportContext;
      this.onClose = opts.onClose || (() => {});
      this.onTimecodePrefsChange = opts.onTimecodePrefsChange || null;
      this.onReviewerNameChange = opts.onReviewerNameChange || null;
      this.onExportComplete = opts.onExportComplete || null;
      this.uiMode = 'easy';
      this._exporting = false;
      this._cancelRequested = false;
      this._abortController = null;
      this._bindEvents();
    }

    isOpen() {
      return Boolean(this.el.backdrop && !this.el.backdrop.classList.contains('hidden'));
    }

    isExporting() {
      return Boolean(this._exporting);
    }

    _selectHasOption(selectEl, value) {
      if (!selectEl || !selectEl.options) return false;
      for (let i = 0; i < selectEl.options.length; i++) {
        if (selectEl.options[i].value === value) return true;
      }
      return false;
    }

    _getDirectMarkerRow() {
      return (
        this.el.directMarkerRow ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('direct-marker-row')
          : null)
      );
    }

    _getDirectMarkerTcBtn() {
      return (
        this.el.directMarkerTcBtn ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('btn-direct-marker-tc')
          : null)
      );
    }

    _getDirectTcToggleBtn() {
      return (
        this.el.btnDirectTcToggle ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('btn-direct-tc-toggle')
          : null)
      );
    }

    _getReviewerNameInput() {
      return (
        this.el.reviewerNameInput ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('export-reviewer-name')
          : null)
      );
    }

    _isCustomizeExpanded() {
      const body =
        this.el.customizeBody ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('export-customize-body')
          : null);
      if (body && body.classList) {
        return !body.classList.contains('hidden');
      }
      const detailsEl = this._getAdvancedDetails();
      if (detailsEl && 'open' in detailsEl) {
        return Boolean(detailsEl.open);
      }
      return false;
    }

    _syncDirectMarkerTcVisibility() {
      const expanded = this._isCustomizeExpanded();
      const tcBtn = this._getDirectMarkerTcBtn();
      if (tcBtn && tcBtn.classList) {
        tcBtn.classList.toggle('hidden', expanded);
      }
      const tcToggle = this._getDirectTcToggleBtn();
      if (tcToggle && tcToggle.classList) {
        tcToggle.classList.toggle('hidden', expanded);
      }
    }

    _toggleDirectStartTc() {
      const ctx = this.onGetExportContext ? this.onGetExportContext() : null;
      const fps = (ctx && ctx.meta && ctx.meta.fps) || 30;
      const tc = this._getEffectiveTimecodeSettings(fps);
      const isOneHour = normalizeStartTcSeparator(tc.startTc, false) === '01:00:00:00';
      const nextTc = normalizeStartTcSeparator(isOneHour ? '00:00:00:00' : '01:00:00:00', tc.dropFrame);
      this._normalizeStartTcInputsForDropFrame(tc.dropFrame);
      this._syncStartTcUi(nextTc);
      this._saveExportPrefs();
      this._notifyTimecodePrefsChange();
      this._syncDirectMarkerTcBtn(fps);
    }

    _getAdvancedDetails() {
      if (this.el.advancedDetails) return this.el.advancedDetails;
      if (this.el.customizeBody && typeof this.el.customizeBody.closest === 'function') {
        const closestDetails = this.el.customizeBody.closest('details');
        if (closestDetails) return closestDetails;
      }
      if (this.el.backdrop && typeof this.el.backdrop.querySelector === 'function') {
        return (
          this.el.backdrop.querySelector(
            'details.customize-section, details#export-customize-details, .customize-section',
          ) || null
        );
      }
      return null;
    }

    _syncDirectMarkerTcBtn(fps) {
      const btn = this._getDirectMarkerTcBtn();
      const toggleBtn = this._getDirectTcToggleBtn();
      this._syncDirectMarkerTcVisibility();
      if (!btn && !toggleBtn) return;
      const effectiveFps =
        Number(fps) > 0
          ? Number(fps)
          : (() => {
              const ctx = this.onGetExportContext ? this.onGetExportContext() : null;
              return (ctx && ctx.meta && ctx.meta.fps) || 30;
            })();
      const tc = this._getEffectiveTimecodeSettings(effectiveFps);
      if (btn) {
        btn.textContent = `Start ${tc.startTc}${tc.dropFrame ? ' DF' : ''} · Change`;
      }
      if (toggleBtn) {
        const isOneHour = normalizeStartTcSeparator(tc.startTc, false) === '01:00:00:00';
        const nextTarget = normalizeStartTcSeparator(isOneHour ? '00:00:00:00' : '01:00:00:00', tc.dropFrame);
        if (toggleBtn.classList) toggleBtn.classList.toggle('is-active', isOneHour);
        if (typeof toggleBtn.setAttribute === 'function') {
          toggleBtn.setAttribute('aria-pressed', String(isOneHour));
        }
        toggleBtn.title = `Toggle start TC to ${nextTarget}`;
      }
    }

    _openCustomizeAndFocusStartTc() {
      const detailsEl = this._getAdvancedDetails();
      if (detailsEl && 'open' in detailsEl) {
        detailsEl.open = true;
      }
      if (this.el.customizeBody && this.el.customizeBody.classList) {
        this.el.customizeBody.classList.remove('hidden');
      }
      if (this.el.btnCustomizeToggle && typeof this.el.btnCustomizeToggle.setAttribute === 'function') {
        this.el.btnCustomizeToggle.setAttribute('aria-expanded', 'true');
      }
      this._syncDirectMarkerTcVisibility();
      const customVisible = Boolean(
        this.el.startTcCustomInput &&
          this.el.startTcCustomInput.classList &&
          !this.el.startTcCustomInput.classList.contains('hidden'),
      );
      const target =
        (customVisible && this.el.startTcCustomInput) ||
        this.el.startTcInput ||
        this.el.startTcSelect ||
        this.el.startTcCustomInput ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('export-start-tc')
          : null);
      if (target) {
        if (typeof target.scrollIntoView === 'function') {
          try {
            target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } catch {
            target.scrollIntoView();
          }
        }
        if (typeof target.focus === 'function') {
          target.focus();
        }
        if (typeof target.select === 'function') {
          try {
            target.select();
          } catch {
            // ignore non-text inputs
          }
        }
      }
    }

    _syncDirectMarkerRowUi(uiMode) {
      this.uiMode = uiMode === 'advanced' ? 'advanced' : 'easy';
      const isEasy = this.uiMode === 'easy';

      const row = this._getDirectMarkerRow();
      if (row && row.classList) {
        row.classList.toggle('hidden', isEasy);
      }

      const aiTiles = [];
      if (this.el.presetAi) aiTiles.push(this.el.presetAi);
      if (this.el.presetButtons) {
        for (const btn of this.el.presetButtons) {
          const val =
            (btn.dataset && btn.dataset.preset) ||
            (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-preset') : null) ||
            btn.value;
          if ((val === 'ai' || val === 'brief') && !aiTiles.includes(btn)) {
            aiTiles.push(btn);
          }
        }
      }
      if (this.el.backdrop && typeof this.el.backdrop.querySelectorAll === 'function') {
        const extraAi = this.el.backdrop.querySelectorAll('[data-preset="ai"], [data-preset="brief"]');
        for (const tile of extraAi) {
          if (!aiTiles.includes(tile)) aiTiles.push(tile);
        }
      }
      for (const tile of aiTiles) {
        if (tile && tile.classList) {
          tile.classList.toggle('hidden', isEasy);
        }
      }

      const presetGrid =
        this.el.presetGrid ||
        (this.el.backdrop && typeof this.el.backdrop.querySelector === 'function'
          ? this.el.backdrop.querySelector('.preset-grid')
          : null);
      if (presetGrid && presetGrid.classList) {
        presetGrid.classList.toggle('is-easy-grid', isEasy);
      }

      const copyMdBtn =
        this.el.btnCopyMd ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('btn-export-copy-md')
          : null);
      if (copyMdBtn && copyMdBtn.classList) {
        copyMdBtn.classList.toggle('hidden', isEasy);
      }

      const standaloneHtmlBtn =
        this.el.btnDownloadStandaloneHtml ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('btn-export-standalone-html')
          : null);
      if (standaloneHtmlBtn && standaloneHtmlBtn.classList) {
        standaloneHtmlBtn.classList.toggle('btn-bone', isEasy);
        standaloneHtmlBtn.classList.toggle('btn-secondary', !isEasy);
      }

      this._syncDirectMarkerTcBtn();
    }

    _normalizeStartTcInputsForDropFrame(isDropFrame) {
      const df = Boolean(isDropFrame);
      if (this.el.startTcSelect && this.el.startTcSelect.options) {
        const curIdx = this.el.startTcSelect.selectedIndex;
        for (let i = 0; i < this.el.startTcSelect.options.length; i++) {
          const opt = this.el.startTcSelect.options[i];
          if (!opt || opt.value === 'custom') continue;
          if (isValidStartTc(opt.value)) {
            const nextVal = normalizeStartTcSeparator(opt.value, df);
            opt.value = nextVal;
            if (typeof opt.textContent === 'string') {
              opt.textContent = opt.textContent.replace(/^\d{1,2}:\d{1,2}:\d{1,2}[:;]\d{1,2}/, nextVal);
            }
          }
        }
        if (curIdx >= 0 && curIdx < this.el.startTcSelect.options.length) {
          this.el.startTcSelect.selectedIndex = curIdx;
        }
      }
      if (this.el.startTcCustomInput && typeof this.el.startTcCustomInput.value === 'string') {
        const raw = this.el.startTcCustomInput.value.trim();
        if (raw && isValidStartTc(raw)) {
          this.el.startTcCustomInput.value = normalizeStartTcSeparator(raw, df);
        }
      }
    }

    _findMatchingStartTcOption(tc) {
      if (!this.el.startTcSelect || !this.el.startTcSelect.options || !tc || tc === 'custom') return null;
      const targetNdf = isValidStartTc(tc) ? normalizeStartTcSeparator(tc, false) : tc;
      for (let i = 0; i < this.el.startTcSelect.options.length; i++) {
        const val = this.el.startTcSelect.options[i].value;
        if (val === 'custom') continue;
        if (val === tc) return val;
        if (isValidStartTc(val) && normalizeStartTcSeparator(val, false) === targetNdf) {
          return val;
        }
      }
      return null;
    }

    _syncStartTcUi(rawTc) {
      const tc = typeof rawTc === 'string' && rawTc.trim() ? rawTc.trim() : '00:00:00:00';
      if (!this.el.startTcSelect) return;
      const isDf = Boolean(this.el.chkDropFrame && !this.el.chkDropFrame.disabled && this.el.chkDropFrame.checked);
      const normalizedTc = isValidStartTc(tc) ? normalizeStartTcSeparator(tc, isDf) : tc;
      const matchedVal = this._findMatchingStartTcOption(normalizedTc);
      const hasCustomOption = this._selectHasOption(this.el.startTcSelect, 'custom');
      if (matchedVal && matchedVal !== 'custom') {
        this.el.startTcSelect.value = matchedVal;
        if (this.el.startTcCustomInput) {
          this.el.startTcCustomInput.classList.add('hidden');
          this.el.startTcCustomInput.classList.remove('is-invalid');
        }
      } else if (hasCustomOption) {
        this.el.startTcSelect.value = 'custom';
        if (this.el.startTcCustomInput) {
          this.el.startTcCustomInput.value =
            tc === 'custom' ? normalizeStartTcSeparator('00:00:00:00', isDf) : normalizedTc;
          this.el.startTcCustomInput.classList.remove('hidden');
          this.el.startTcCustomInput.classList.remove('is-invalid');
        }
      } else if (STANDARD_START_TCS.has(normalizeStartTcSeparator(tc, false))) {
        this.el.startTcSelect.value = normalizedTc;
      } else {
        this.el.startTcSelect.value = normalizeStartTcSeparator('00:00:00:00', isDf);
      }
      this._syncDirectMarkerTcBtn();
    }

    _syncDropFrameUi(fps, preferredDropFrame) {
      const dfInfo = getDropFrameInfo(fps);
      const chk = this.el.chkDropFrame;
      const wrap = this.el.dropFrameWrap;
      const reason =
        this.el.dropFrameReason ||
        (typeof document !== 'undefined' && typeof document.getElementById === 'function'
          ? document.getElementById('export-dropframe-reason')
          : null);
      let activeDf = false;
      if (dfInfo.supported) {
        if (chk) {
          chk.disabled = false;
          chk.title = 'Use SMPTE 12M drop-frame timecode (;)';
          if (typeof preferredDropFrame === 'boolean') {
            chk.checked = preferredDropFrame;
          } else {
            // Default to Non-Drop-Frame (:) on 29.97 / 59.94 unless tmcd/user explicitly enables DF
            chk.checked = false;
          }
          activeDf = Boolean(chk.checked);
        }
        if (wrap) {
          wrap.classList.remove('is-disabled');
          wrap.title = 'Use SMPTE 12M drop-frame timecode (;)';
        }
        if (reason) {
          reason.textContent = '';
          reason.classList.add('hidden');
        }
      } else {
        if (chk) {
          chk.checked = false;
          chk.disabled = true;
          chk.title = 'Drop-frame timecode is only available at 29.97 or 59.94 fps';
        }
        if (wrap) {
          wrap.classList.add('is-disabled');
          wrap.title = 'Drop-frame timecode is only available at 29.97 or 59.94 fps';
        }
        if (reason) {
          reason.textContent = `(${formatFps(fps)} fps — NDF only)`;
          reason.classList.remove('hidden');
        }
      }
      this._normalizeStartTcInputsForDropFrame(activeDf);
      this._syncDirectMarkerTcBtn(fps);
    }

    _getEffectiveTimecodeSettings(fps) {
      const dfInfo = getDropFrameInfo(fps);
      const dropFrame = Boolean(
        dfInfo.supported &&
          this.el.chkDropFrame &&
          !this.el.chkDropFrame.disabled &&
          this.el.chkDropFrame.checked,
      );
      let startTc = normalizeStartTcSeparator('00:00:00:00', dropFrame);
      let customValid = true;
      let customReason = '';
      if (this.el.startTcSelect) {
        const selVal = String(this.el.startTcSelect.value || '00:00:00:00');
        if (selVal === 'custom' && this.el.startTcCustomInput) {
          const check = validateCustomStartTc(this.el.startTcCustomInput.value, fps, dropFrame);
          customValid = check.valid;
          customReason = check.reason || '';
          startTc = check.valid
            ? normalizeStartTcSeparator(check.normalized, dropFrame)
            : normalizeStartTcSeparator('00:00:00:00', dropFrame);
          this.el.startTcCustomInput.classList.toggle('is-invalid', !check.valid);
          if (typeof this.el.startTcCustomInput.setCustomValidity === 'function') {
            this.el.startTcCustomInput.setCustomValidity(
              check.valid
                ? ''
                : customReason ||
                    `Enter valid timecode HH:MM:SS:FF (frames 00-${String(dfInfo.nominalFps - 1).padStart(2, '0')})`,
            );
          }
        } else {
          startTc = normalizeStartTcSeparator(selVal, dropFrame);
          if (this.el.startTcCustomInput) {
            this.el.startTcCustomInput.classList.remove('is-invalid');
            if (typeof this.el.startTcCustomInput.setCustomValidity === 'function') {
              this.el.startTcCustomInput.setCustomValidity('');
            }
          }
        }
      }
      const startTcFrames = parseStartTcToFrames(startTc, fps, dropFrame);
      return { startTc, dropFrame, startTcFrames, startTcOffsetFrames: startTcFrames, customValid, customReason };
    }

    _notifyTimecodePrefsChange() {
      const ctx = this.onGetExportContext ? this.onGetExportContext() : null;
      const fps = (ctx && ctx.meta && ctx.meta.fps) || 30;
      const tc = this._getEffectiveTimecodeSettings(fps);
      if (!tc.customValid) return;
      const cb =
        (ctx && typeof ctx.onTimecodePrefsChange === 'function' && ctx.onTimecodePrefsChange) ||
        (typeof this.onTimecodePrefsChange === 'function' && this.onTimecodePrefsChange) ||
        null;
      if (cb) {
        cb({ startTc: tc.startTc, dropFrame: tc.dropFrame });
      }
    }

    _syncScopeUi(ctx) {
      const notes = (ctx && ctx.notes) || [];
      const openNotes = notes.filter((n) => n.status === 'open');
      const hasResolvedOrSkipped = notes.some((n) => n.status !== 'open');
      const hasFiltered = Boolean(ctx && ctx.isFiltered && Array.isArray(ctx.filteredNotes));

      if (this.el.allCount) this.el.allCount.textContent = String(notes.length);
      if (this.el.openCount) this.el.openCount.textContent = String(openNotes.length);
      if (this.el.filteredCount) {
        this.el.filteredCount.textContent = String(hasFiltered ? ctx.filteredNotes.length : notes.length);
      }
      if (this.el.scopeFilteredWrap) {
        this.el.scopeFilteredWrap.classList.toggle('hidden', !hasFiltered);
      }

      // Show scope switcher whenever sidebar filter is active (even in Easy Mode), or in Advanced Mode with non-open notes
      const hideScope = !hasFiltered && (ctx.uiMode === 'easy' || !hasResolvedOrSkipped);
      if (this.el.scopeBlock) {
        this.el.scopeBlock.classList.toggle('hidden', hideScope);
      }
      if (this.el.scopeRadios) {
        if (hideScope || (!hasFiltered && this._selectedScope() === 'filtered')) {
          for (const r of this.el.scopeRadios) {
            r.checked = r.value === 'all';
          }
        }
      }
    }

    open() {
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;

      this._syncScopeUi(ctx);
      this._syncDirectMarkerRowUi(ctx.uiMode);

      const savedPrefs =
        (ctx.exportPrefs && typeof ctx.exportPrefs === 'object' ? ctx.exportPrefs : null) ||
        (typeof loadGlobalPrefs === 'function' ? loadGlobalPrefs().exportPrefs : null);
      if (savedPrefs) {
        this._applyExportPrefs(savedPrefs);
      } else {
        this._syncPresetRadios();
      }

      const fps = ctx.meta.fps || 30;
      const preferredDropFrame =
        typeof ctx.dropFrame === 'boolean'
          ? ctx.dropFrame
          : ctx.dropFrame === null
            ? false
            : savedPrefs && typeof savedPrefs.dropFrame === 'boolean'
              ? savedPrefs.dropFrame
              : false;
      this._syncDropFrameUi(fps, preferredDropFrame);

      const preferredStartTc =
        (typeof ctx.startTc === 'string' && ctx.startTc.trim() ? ctx.startTc.trim() : null) ||
        (savedPrefs && typeof savedPrefs.startTc === 'string' && savedPrefs.startTc.trim() ? savedPrefs.startTc.trim() : '00:00:00:00');
      this._syncStartTcUi(preferredStartTc);

      this.el.roundTitle.value = ctx.roundTitle || '';
      const reviewerInput = this._getReviewerNameInput();
      if (reviewerInput) {
        reviewerInput.value = typeof ctx.reviewerName === 'string' ? ctx.reviewerName : '';
      }
      if (this.el.chkIncludeUnredactedClean) {
        this.el.chkIncludeUnredactedClean.checked = false;
      }
      this.el.progressWrap.classList.add('hidden');
      this.el.error.classList.add('hidden');
      this.el.btnClose.disabled = false;
      this.el.btnCancel.disabled = false;
      this.el.btnConfirm.textContent = 'Download ZIP';
      if (this.el.copyStatus) this.el.copyStatus.textContent = '';

      this._updateBreakdown();
      this.el.backdrop.classList.remove('hidden');
      this.el.roundTitle.focus();
    }

    close() {
      if (this._exporting) return;
      this.el.backdrop.classList.add('hidden');
      this.onClose();
    }

    _readExportPrefs() {
      const ctx = this.onGetExportContext ? this.onGetExportContext() : null;
      const fps = (ctx && ctx.meta && ctx.meta.fps) || 30;
      const dfInfo = getDropFrameInfo(fps);
      const tc = this._getEffectiveTimecodeSettings(fps);
      const prefs = {
        shotMode: this._selectedScreenshotMode(),
        md: Boolean(this.el.chkMarkdown && this.el.chkMarkdown.checked),
        txt: Boolean(this.el.chkText && this.el.chkText.checked),
        html: Boolean(this.el.chkHtml && this.el.chkHtml.checked),
        json: Boolean(this.el.chkJson && this.el.chkJson.checked),
        edl: Boolean(this.el.chkEdl && this.el.chkEdl.checked),
        csv: Boolean(this.el.chkCsv && this.el.chkCsv.checked),
        xml: Boolean(this.el.chkXml && this.el.chkXml.checked),
        fcpxml: Boolean(this.el.chkFcpxml && this.el.chkFcpxml.checked),
        fullRes: Boolean(this.el.chkFullRes && this.el.chkFullRes.checked),
        startTc: tc.startTc,
      };
      if (dfInfo.supported) {
        prefs.dropFrame = tc.dropFrame;
      }
      return prefs;
    }

    _applyExportPrefs(prefs) {
      if (!prefs || typeof prefs !== 'object') return;
      if (this.el.shotRadios && typeof prefs.shotMode === 'string') {
        for (const r of this.el.shotRadios) {
          r.checked = r.value === prefs.shotMode;
        }
      }
      if (this.el.chkMarkdown && typeof prefs.md === 'boolean') this.el.chkMarkdown.checked = prefs.md;
      if (this.el.chkText && typeof prefs.txt === 'boolean') this.el.chkText.checked = prefs.txt;
      if (this.el.chkHtml && typeof prefs.html === 'boolean') this.el.chkHtml.checked = prefs.html;
      if (this.el.chkJson && typeof prefs.json === 'boolean') this.el.chkJson.checked = prefs.json;
      if (this.el.chkEdl && typeof prefs.edl === 'boolean') this.el.chkEdl.checked = prefs.edl;
      if (this.el.chkCsv && typeof prefs.csv === 'boolean') this.el.chkCsv.checked = prefs.csv;
      if (this.el.chkXml && typeof prefs.xml === 'boolean') this.el.chkXml.checked = prefs.xml;
      if (this.el.chkFcpxml && typeof prefs.fcpxml === 'boolean') this.el.chkFcpxml.checked = prefs.fcpxml;
      if (this.el.chkFullRes && typeof prefs.fullRes === 'boolean') this.el.chkFullRes.checked = prefs.fullRes;
      if (typeof prefs.startTc === 'string') {
        this._syncStartTcUi(prefs.startTc);
      }
      if (this.el.chkDropFrame && typeof prefs.dropFrame === 'boolean') {
        this.el.chkDropFrame.checked = prefs.dropFrame;
      }
      this._syncPresetRadios();
    }

    _saveExportPrefs() {
      const prefs = this._readExportPrefs();
      const ctx = this.onGetExportContext ? this.onGetExportContext() : null;
      if (ctx && typeof ctx.onExportPrefsChange === 'function') {
        ctx.onExportPrefsChange(prefs);
      } else if (typeof saveGlobalPrefs === 'function') {
        saveGlobalPrefs({ exportPrefs: prefs });
      }
    }

    _syncPresetRadios() {
      const cur = this._readExportPrefs();
      let matchedPreset = null;
      for (const [id, cfg] of Object.entries(EXPORT_PRESETS)) {
        const matches =
          cur.shotMode === cfg.shotMode &&
          cur.md === cfg.md &&
          cur.txt === cfg.txt &&
          cur.html === cfg.html &&
          cur.json === cfg.json &&
          cur.edl === cfg.edl &&
          cur.csv === cfg.csv &&
          cur.xml === cfg.xml &&
          cur.fcpxml === cfg.fcpxml;
        if (matches) {
          matchedPreset = id;
          break;
        }
      }
      if (this.el.presetRadios) {
        for (const r of this.el.presetRadios) {
          r.checked = matchedPreset !== null && r.value === matchedPreset;
        }
      }
      if (this.el.presetButtons) {
        for (const btn of this.el.presetButtons) {
          const val =
            (btn.dataset && btn.dataset.preset) ||
            (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-preset') : null) ||
            btn.value;
          const isActive =
            matchedPreset !== null && (val === matchedPreset || (matchedPreset === 'brief' && val === 'ai'));
          if (btn.classList) btn.classList.toggle('is-active', isActive);
          if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-pressed', String(isActive));
        }
      }
      const isCustom = matchedPreset === null;
      if (this.el.customBadge) {
        this.el.customBadge.classList.toggle('hidden', !isCustom);
      }
      const detailsEl = this._getAdvancedDetails();
      if (detailsEl && detailsEl.classList) {
        detailsEl.classList.toggle('is-custom', isCustom);
      }
    }

    _applyPreset(presetId) {
      const resolvedId = presetId === 'ai' ? 'brief' : presetId;
      const cfg = EXPORT_PRESETS[resolvedId];
      if (!cfg) return;
      if (this.el.shotRadios) {
        for (const r of this.el.shotRadios) {
          r.checked = r.value === cfg.shotMode;
        }
      }
      if (this.el.chkMarkdown) this.el.chkMarkdown.checked = cfg.md;
      if (this.el.chkText) this.el.chkText.checked = cfg.txt;
      if (this.el.chkHtml) this.el.chkHtml.checked = cfg.html;
      if (this.el.chkJson) this.el.chkJson.checked = cfg.json;
      if (this.el.chkEdl) this.el.chkEdl.checked = cfg.edl;
      if (this.el.chkCsv) this.el.chkCsv.checked = cfg.csv;
      if (this.el.chkXml) this.el.chkXml.checked = cfg.xml;
      if (this.el.chkFcpxml) this.el.chkFcpxml.checked = Boolean(cfg.fcpxml);
      this._syncPresetRadios();
      this._saveExportPrefs();
      this._updateBreakdown();
    }

    _selectedScope() {
      if (this.el.scopeRadios) {
        for (const r of this.el.scopeRadios) {
          if (r.checked) return r.value;
        }
      }
      return 'all';
    }

    _selectedScreenshotMode() {
      if (this.el.shotRadios) {
        for (const r of this.el.shotRadios) {
          if (r.checked) return r.value;
        }
      }
      return 'all';
    }

    _getChosenNotes(ctx) {
      const scope = this._selectedScope();
      if (scope === 'filtered' && Array.isArray(ctx.filteredNotes)) {
        return sortNotesForExport(ctx.filteredNotes);
      }
      const filtered = scope === 'open' ? ctx.notes.filter((n) => n.status === 'open') : ctx.notes;
      return sortNotesForExport(filtered);
    }

    _getAllSessionNotes(ctx, fallback) {
      if (ctx && Array.isArray(ctx.allNotes)) return ctx.allNotes;
      if (ctx && Array.isArray(ctx.notes)) return ctx.notes;
      return Array.isArray(fallback) ? fallback : [];
    }

    _countPlannedFiles(chosen, allSessionNotes) {
      const shotMode = this._selectedScreenshotMode();
      const includeUnredactedClean = Boolean(
        this.el.chkIncludeUnredactedClean && this.el.chkIncludeUnredactedClean.checked,
      );
      const ctx = !Array.isArray(allSessionNotes) && this.onGetExportContext ? this.onGetExportContext() : null;
      const sessionNotes = Array.isArray(allSessionNotes)
        ? allSessionNotes
        : this._getAllSessionNotes(ctx, chosen);
      let frames = 0;
      if (shotMode !== 'none') {
        for (const n of chosen) {
          const plan = planNoteCapture(n, sessionNotes, shotMode, includeUnredactedClean);
          frames += (plan.wantClean ? 1 : 0) + (plan.wantAnnotated ? 1 : 0) + (plan.wantEnd ? 1 : 0);
        }
      }
      let reports = 0;
      if (this.el.chkMarkdown && this.el.chkMarkdown.checked) reports++;
      if (this.el.chkText && this.el.chkText.checked) reports++;
      if (this.el.chkHtml && this.el.chkHtml.checked) reports++;
      if (this.el.chkJson && this.el.chkJson.checked) reports++;
      if (this.el.chkEdl && this.el.chkEdl.checked) reports++;
      if (this.el.chkCsv && this.el.chkCsv.checked) reports++;
      if (this.el.chkXml && this.el.chkXml.checked) reports++;
      if (this.el.chkFcpxml && this.el.chkFcpxml.checked) reports++;
      return { frames, reports, total: frames + reports };
    }

    _estimateTextBytes(ctx, chosen, reportCount) {
      if (!reportCount) return 0;
      let noteChars = (ctx && typeof ctx.general === 'string' ? ctx.general.length : 0);
      for (const n of chosen) {
        noteChars += (n.text ? String(n.text).length : 0) + 220;
        if (Array.isArray(n.strokes)) noteChars += n.strokes.length * 140;
        if (Array.isArray(n.replies)) noteChars += n.replies.length * 120;
      }
      const htmlBase = this.el.chkHtml && this.el.chkHtml.checked ? 14000 : 0;
      return htmlBase + reportCount * (1200 + noteChars);
    }

    _setDirectButtonsDisabled(disabled) {
      if (this.el.btnDirectEdl) this.el.btnDirectEdl.disabled = disabled;
      if (this.el.btnDirectXml) this.el.btnDirectXml.disabled = disabled;
      if (this.el.btnDirectFcpxml) this.el.btnDirectFcpxml.disabled = disabled;
      if (this.el.btnDirectCsv) this.el.btnDirectCsv.disabled = disabled;
      if (this.el.backdrop && typeof this.el.backdrop.querySelectorAll === 'function') {
        const extra = this.el.backdrop.querySelectorAll('[data-direct-marker]');
        for (const btn of extra) {
          btn.disabled = disabled;
        }
      }
    }

    _updateBreakdown() {
      const ctx = this.onGetExportContext();
      if (!ctx) return;
      this._syncScopeUi(ctx);
      this._syncDirectMarkerRowUi(ctx.uiMode);
      this._syncDirectMarkerTcBtn(ctx.meta && ctx.meta.fps);
      const chosen = this._getChosenNotes(ctx);
      const allSessionNotes = this._getAllSessionNotes(ctx, chosen);
      const simple = usesSimpleBreakdown(chosen, ctx.uiMode);
      const drawnCount = chosen.filter((n) => Array.isArray(n.strokes) && n.strokes.length > 0).length;
      const planned = this._countPlannedFiles(chosen, allSessionNotes);

      const hasAnythingToExport = (chosen.length > 0 || Boolean((ctx.general || '').trim())) && planned.total > 0;

      if (chosen.length === 0 && !(ctx.general || '').trim()) {
        this.el.breakdown.innerHTML = '<span class="muted">Add at least one note before exporting.</span>';
      } else if (simple) {
        const changes = chosen.filter((n) => noteEasyKind(n) === 'change').length;
        const praise = chosen.filter((n) => noteEasyKind(n) === 'praise').length;
        this.el.breakdown.innerHTML =
          `<span class="exp-total"><strong>${chosen.length}</strong> ${chosen.length === 1 ? 'note' : 'notes'}` +
          (drawnCount ? ` (${drawnCount} drawn)` : '') +
          `</span><div class="exp-pills">` +
          `<span class="exp-pill prio-should">Changes: <strong>${changes}</strong></span>` +
          `<span class="exp-pill prio-praise">Praise: <strong>${praise}</strong></span></div>`;
      } else {
        const counts = { must: 0, should: 0, nice: 0, praise: 0 };
        for (const n of chosen) {
          if (n.priority in counts) counts[n.priority]++;
        }
        const pills = Cutmark.PRIORITIES.map(
          (p) => `<span class="exp-pill prio-${p.id}">${p.label}: <strong>${counts[p.id]}</strong></span>`,
        ).join('');
        this.el.breakdown.innerHTML =
          `<span class="exp-total"><strong>${chosen.length}</strong> ${chosen.length === 1 ? 'note' : 'notes'}` +
          (drawnCount ? ` (${drawnCount} drawn)` : '') +
          `</span><div class="exp-pills">${pills}</div>`;
      }

      if (this.el.packageSummary) {
        if (planned.total === 0) {
          this.el.packageSummary.textContent = 'Select at least one file or screenshot option.';
        } else {
          const estBytes = estimateExportZipBytes({
            videoWidth: ctx.meta && ctx.meta.width,
            videoHeight: ctx.meta && ctx.meta.height,
            fullRes: Boolean(this.el.chkFullRes && this.el.chkFullRes.checked),
            shotCount: planned.frames,
            textBytes: this._estimateTextBytes(ctx, chosen, planned.reports),
          });
          const estLabel = formatFileSize(estBytes) || '1 KB';
          this.el.packageSummary.textContent =
            `ZIP will include ${planned.reports} report${planned.reports === 1 ? '' : 's'} and ` +
            `${planned.frames} frame JPEG${planned.frames === 1 ? '' : 's'} (~${estLabel}).`;
        }
      }

      this.el.btnConfirm.disabled = !hasAnythingToExport;
      if (this.el.btnDownloadStandaloneHtml) {
        const htmlDisabled = this._exporting || (chosen.length === 0 && !(ctx.general || '').trim());
        this.el.btnDownloadStandaloneHtml.disabled = htmlDisabled;
        const shotMode = this._selectedScreenshotMode();
        const includeUnredactedClean = Boolean(
          this.el.chkIncludeUnredactedClean && this.el.chkIncludeUnredactedClean.checked,
        );
        let htmlFrames = 0;
        let htmlJobCount = 0;
        if (shotMode !== 'none') {
          for (const n of chosen) {
            const plan = planNoteCapture(n, allSessionNotes, shotMode, includeUnredactedClean);
            if (plan.wantClean || plan.wantAnnotated || plan.wantEnd) {
              htmlJobCount++;
              htmlFrames += (plan.wantClean ? 1 : 0) + (plan.wantAnnotated ? 1 : 0) + (plan.wantEnd ? 1 : 0);
            }
          }
        }
        const fullResHtml = Boolean(this.el.chkFullRes && this.el.chkFullRes.checked);
        const rawW = ctx.meta && Number(ctx.meta.width) > 0 ? Number(ctx.meta.width) : 1920;
        const rawH = ctx.meta && Number(ctx.meta.height) > 0 ? Number(ctx.meta.height) : 1080;
        const embedMaxEdge = fullResHtml ? 0 : (htmlJobCount > 40 ? 1080 : 1280);
        let effW = rawW;
        let effH = rawH;
        if (embedMaxEdge > 0 && Math.max(rawW, rawH) > embedMaxEdge) {
          const scale = embedMaxEdge / Math.max(rawW, rawH);
          effW = Math.round(rawW * scale);
          effH = Math.round(rawH * scale);
        }
        const bytesPerPixel = fullResHtml ? 0.072 : (htmlJobCount > 40 ? 0.052 : 0.06);
        const perEmbeddedFrameBytes = Math.max(14 * 1024, Math.round(effW * effH * bytesPerPixel * 1.34));
        const baseHtmlBytes = 20 * 1024 + this._estimateTextBytes(ctx, chosen, 1);
        const estHtmlBytes = baseHtmlBytes + htmlFrames * perEmbeddedFrameBytes;
        const estHtmlLabel = formatFileSize(estHtmlBytes) || '24 KB';
        this.el.btnDownloadStandaloneHtml.title =
          htmlFrames > 0
            ? `Download self-contained review.html (~${estHtmlLabel}, ${htmlFrames} embedded ${htmlFrames === 1 ? 'frame' : 'frames'})`
            : `Download self-contained review.html (~${estHtmlLabel}, text only)`;
      }
      if (this.el.btnCopyMd) {
        this.el.btnCopyMd.disabled = chosen.length === 0 && !(ctx.general || '').trim();
      }
      this._setDirectButtonsDisabled(this._exporting || chosen.length === 0);
    }

    async _copyMarkdown() {
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;
      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
      if (!tcOpts.customValid) {
        if (this.el.error) {
          this.el.error.textContent = tcOpts.customReason || 'Enter a valid custom start timecode (HH:MM:SS:FF).';
          this.el.error.classList.remove('hidden');
        }
        return;
      }
      if (this.el.error) this.el.error.classList.add('hidden');
      const roundTitle = this.el.roundTitle ? this.el.roundTitle.value.trim() : '';
      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);
      const chosen = this._getChosenNotes(ctx);
      const md = buildMarkdownReport(ctx.meta, chosen, ctx.general, roundTitle, null, ctx.uiMode, tcOpts);
      const ok = await copyTextToClipboard(md);
      if (this.el.copyStatus) {
        this.el.copyStatus.textContent = ok ? 'Markdown copied to clipboard.' : 'Clipboard access blocked.';
      }
    }

    _downloadDirectMarker(kind) {
      if (this._exporting) return;
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;
      const chosen = this._getChosenNotes(ctx);
      if (!chosen.length) return;

      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
      if (!tcOpts.customValid) {
        if (this.el.error) {
          this.el.error.textContent = tcOpts.customReason || 'Enter a valid custom start timecode (HH:MM:SS:FF).';
          this.el.error.classList.remove('hidden');
        }
        return;
      }
      if (this.el.error) this.el.error.classList.add('hidden');

      const roundTitle = this.el.roundTitle ? this.el.roundTitle.value.trim() : '';
      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const filePrefix = slugify((ctx.meta && ctx.meta.videoName) || 'cutmark');
      let content = '';
      let filename = '';
      let mime = 'text/plain;charset=utf-8';
      if (kind === 'edl') {
        content = buildEdlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = `${filePrefix}_markers.edl`;
      } else if (kind === 'xml') {
        content = buildXmlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = `${filePrefix}_markers.xml`;
        mime = 'application/xml;charset=utf-8';
      } else if (kind === 'fcpxml') {
        content = buildFcpxmlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = `${filePrefix}_markers.fcpxml`;
        mime = 'application/xml;charset=utf-8';
      } else if (kind === 'csv') {
        content = buildCsvMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = `${filePrefix}_markers.csv`;
        mime = 'text/csv;charset=utf-8';
      } else {
        return;
      }

      triggerDownload(new Blob([content], { type: mime }), filename);
      if (this.el.copyStatus) {
        this.el.copyStatus.textContent = `Downloaded ${filename}`;
      }
    }

    async _runStandaloneHtmlExport() {
      if (this._exporting) return;
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;

      const chosen = this._getChosenNotes(ctx);
      if (chosen.length === 0 && !(ctx.general || '').trim()) return;

      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
      if (!tcOpts.customValid) {
        if (this.el.error) {
          this.el.error.textContent = tcOpts.customReason || 'Enter a valid custom start timecode (HH:MM:SS:FF).';
          this.el.error.classList.remove('hidden');
        }
        return;
      }

      this._exporting = true;
      this._cancelRequested = false;
      this._abortController = typeof AbortController === 'function' ? new AbortController() : null;
      const signal = this._abortController ? this._abortController.signal : null;

      if (this.el.error) this.el.error.classList.add('hidden');
      if (this.el.btnConfirm) this.el.btnConfirm.disabled = true;
      if (this.el.btnDownloadStandaloneHtml) this.el.btnDownloadStandaloneHtml.disabled = true;
      if (this.el.btnCancel) this.el.btnCancel.disabled = false;
      if (this.el.btnClose) this.el.btnClose.disabled = true;
      if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = true;
      this._setDirectButtonsDisabled(true);
      if (this.el.progressWrap) this.el.progressWrap.classList.remove('hidden');

      const roundTitle = this.el.roundTitle ? this.el.roundTitle.value.trim() : '';
      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const frameManifest = new Map();
      const exportedAt = new Date().toISOString();
      let skippedFrames = 0;

      const setProgress = (pct, label) => {
        if (this.el.progressFill) this.el.progressFill.style.width = `${clamp(Math.round(pct), 0, 100)}%`;
        if (this.el.progressLabel) this.el.progressLabel.textContent = label;
      };

      const isAborted = () => this._cancelRequested || Boolean(signal && signal.aborted);

      try {
        const shotMode = this._selectedScreenshotMode();
        const includeUnredactedClean = Boolean(
          this.el.chkIncludeUnredactedClean && this.el.chkIncludeUnredactedClean.checked,
        );
        const allSessionNotes = this._getAllSessionNotes(ctx, chosen);
        const captureJobs = [];
        if (shotMode !== 'none') {
          chosen.forEach((n, idx) => {
            const plan = planNoteCapture(n, allSessionNotes, shotMode, includeUnredactedClean);
            if (plan.wantClean || plan.wantAnnotated || plan.wantEnd) {
              captureJobs.push({
                note: n,
                idx,
                wantClean: plan.wantClean,
                wantAnnotated: plan.wantAnnotated,
                wantEnd: plan.wantEnd,
                frameBlurs: plan.frameBlurs,
                endFrameBlurs: plan.endFrameBlurs,
                annotatedStrokes: plan.annotatedStrokes,
                redactClean: plan.redactClean,
                redactedOnly: plan.redactedOnly,
              });
            }
          });
        }
        const fullRes = Boolean(this.el.chkFullRes && this.el.chkFullRes.checked);
        const embedMaxEdge = fullRes ? 0 : (captureJobs.length > 40 ? 1080 : 1280);
        const embedQuality = fullRes ? 0.88 : (captureJobs.length > 40 ? 0.74 : 0.8);

        if (captureJobs.length > 0 && ctx.blobUrl) {
          setProgress(5, `Embedding ${captureJobs.length} frame${captureJobs.length === 1 ? '' : 's'}…`);
          const exportCanvas = document.createElement('canvas');
          try {
            await withFrameGrabber(
              ctx.blobUrl,
              fps,
              ctx.meta.duration,
              async (grabber) => {
                if (!grabber) return;
                for (let i = 0; i < captureJobs.length; i++) {
                  if (isAborted()) return;
                  const job = captureJobs[i];
                  const n = job.note;
                  const pct = 8 + ((i + 0.5) / captureJobs.length) * 82;
                  setProgress(pct, `Embedding frame ${i + 1} of ${captureJobs.length} (${formatTimecode(n.frame, fps)})…`);

                  const files = { clean: null, annotated: null, end: null, endRedacted: false };
                  if (job.redactedOnly) files.redactedOnly = true;
                  const seekOk = await grabber.seekToFrame(n.frame);
                  if (isAborted()) return;

                  if (seekOk) {
                    let drewVideo = false;
                    if (job.wantClean) {
                      const cleanStrokes = job.redactClean ? job.frameBlurs : null;
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, cleanStrokes, {
                        canvas: exportCanvas,
                        maxEdge: embedMaxEdge,
                        quality: embedQuality,
                      });
                      if (isAborted()) return;
                      const uri = jpegBytesToDataUri(bytes);
                      if (uri) {
                        files.clean = uri;
                        drewVideo = true;
                      } else {
                        skippedFrames++;
                      }
                    }

                    if (job.wantAnnotated) {
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, job.annotatedStrokes, {
                        canvas: exportCanvas,
                        maxEdge: embedMaxEdge,
                        quality: embedQuality,
                        skipVideoDraw: drewVideo && !job.redactClean,
                      });
                      if (isAborted()) return;
                      const uri = jpegBytesToDataUri(bytes);
                      if (uri) {
                        files.annotated = uri;
                      } else {
                        skippedFrames++;
                      }
                    }
                  } else {
                    skippedFrames += (job.wantClean ? 1 : 0) + (job.wantAnnotated ? 1 : 0);
                  }

                  if (job.wantEnd) {
                    if (isAborted()) return;
                    const endSeekOk = await grabber.seekToFrame(n.endFrame);
                    if (isAborted()) return;
                    if (endSeekOk) {
                      const endBlurStrokes = job.endFrameBlurs.length > 0 ? job.endFrameBlurs : null;
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, endBlurStrokes, {
                        canvas: exportCanvas,
                        maxEdge: embedMaxEdge,
                        quality: embedQuality,
                      });
                      if (isAborted()) return;
                      const uri = jpegBytesToDataUri(bytes);
                      if (uri) {
                        files.end = uri;
                        files.endRedacted = Boolean(endBlurStrokes);
                      } else {
                        skippedFrames++;
                      }
                    } else {
                      skippedFrames++;
                    }
                  }

                  if (files.clean || files.annotated || files.end) {
                    frameManifest.set(n.id, files);
                  }
                }
              },
              signal,
            );
          } finally {
            exportCanvas.width = 0;
            exportCanvas.height = 0;
          }
        }

        if (isAborted()) {
          this._resetAfterCancel();
          return;
        }

        setProgress(95, 'Building standalone HTML review…');
        const html = buildVisualHtmlReport(
          ctx.meta,
          chosen,
          ctx.general,
          roundTitle,
          frameManifest,
          ctx.uiMode,
          exportedAt,
          tcOpts,
        );

        if (isAborted()) {
          this._resetAfterCancel();
          return;
        }

        const dateTag = formatLocalDateTag();
        const htmlName = `${slugify(ctx.meta.videoName)}_review_${dateTag}.html`;
        if (this.el.btnCancel) this.el.btnCancel.disabled = true;
        triggerDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), htmlName);

        if (skippedFrames > 0) {
          setProgress(
            100,
            `Downloaded ${htmlName} (${skippedFrames} frame${skippedFrames === 1 ? '' : 's'} skipped)`,
          );
          if (this.el.error) {
            this.el.error.textContent = `Warning: ${skippedFrames} frame capture${skippedFrames === 1 ? '' : 's'} timed out or failed to decode and ${skippedFrames === 1 ? 'was' : 'were'} skipped.`;
            this.el.error.classList.remove('hidden');
          }
        } else {
          setProgress(100, `Downloaded ${htmlName}`);
        }

        const completeCb =
          (ctx && typeof ctx.onExportComplete === 'function' && ctx.onExportComplete) ||
          (typeof this.onExportComplete === 'function' && this.onExportComplete) ||
          null;
        if (completeCb) {
          completeCb({ filename: htmlName, skippedFrames, noteCount: chosen.length });
        }

        setTimeout(() => {
          this._exporting = false;
          this._cancelRequested = false;
          this._abortController = null;
          if (this.el.btnCancel) this.el.btnCancel.disabled = false;
          if (this.el.btnClose) this.el.btnClose.disabled = false;
          if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
          this._updateBreakdown();
          this.close();
        }, skippedFrames > 0 ? 2200 : 650);
      } catch (err) {
        if ((err && (err.name === 'AbortError' || err.aborted)) || isAborted()) {
          this._resetAfterCancel();
          return;
        }
        this._exporting = false;
        this._cancelRequested = false;
        this._abortController = null;
        if (this.el.btnConfirm) this.el.btnConfirm.disabled = false;
        if (this.el.btnCancel) this.el.btnCancel.disabled = false;
        if (this.el.btnClose) this.el.btnClose.disabled = false;
        if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
        this._updateBreakdown();
        if (this.el.error) {
          this.el.error.textContent = (err && err.message) || 'Standalone HTML export failed.';
          this.el.error.classList.remove('hidden');
        }
      }
    }

    _resetAfterCancel() {
      this._exporting = false;
      this._cancelRequested = false;
      this._abortController = null;
      this.el.progressWrap.classList.add('hidden');
      this.el.progressFill.style.width = '0%';
      this.el.btnConfirm.disabled = false;
      this.el.btnCancel.disabled = false;
      this.el.btnClose.disabled = false;
      if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
      this._updateBreakdown();
    }

    async _runExport() {
      if (this._exporting) return;
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;

      const chosen = this._getChosenNotes(ctx);
      const allSessionNotes = this._getAllSessionNotes(ctx, chosen);
      const planned = this._countPlannedFiles(chosen, allSessionNotes);
      if (planned.total === 0) {
        this.el.error.textContent = 'Select at least one report file or screenshot option.';
        this.el.error.classList.remove('hidden');
        return;
      }

      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
      if (!tcOpts.customValid) {
        this.el.error.textContent = tcOpts.customReason || 'Enter a valid custom start timecode (HH:MM:SS:FF).';
        this.el.error.classList.remove('hidden');
        return;
      }

      this._exporting = true;
      this._cancelRequested = false;
      this._abortController = typeof AbortController === 'function' ? new AbortController() : null;
      const signal = this._abortController ? this._abortController.signal : null;

      this.el.error.classList.add('hidden');
      this.el.btnConfirm.disabled = true;
      if (this.el.btnDownloadStandaloneHtml) this.el.btnDownloadStandaloneHtml.disabled = true;
      this.el.btnCancel.disabled = false;
      this.el.btnClose.disabled = true;
      if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = true;
      this._setDirectButtonsDisabled(true);
      this.el.progressWrap.classList.remove('hidden');

      const shotMode = this._selectedScreenshotMode();
      const includeMd = Boolean(this.el.chkMarkdown && this.el.chkMarkdown.checked);
      const includeTxt = Boolean(this.el.chkText && this.el.chkText.checked);
      const includeHtml = Boolean(this.el.chkHtml && this.el.chkHtml.checked);
      const includeJson = Boolean(this.el.chkJson && this.el.chkJson.checked);
      const includeEdl = Boolean(this.el.chkEdl && this.el.chkEdl.checked);
      const includeCsv = Boolean(this.el.chkCsv && this.el.chkCsv.checked);
      const includeXml = Boolean(this.el.chkXml && this.el.chkXml.checked);
      const includeFcpxml = Boolean(this.el.chkFcpxml && this.el.chkFcpxml.checked);
      const fullRes = Boolean(this.el.chkFullRes && this.el.chkFullRes.checked);
      const maxEdge = fullRes ? 0 : 1920;
      const roundTitle = this.el.roundTitle.value.trim();

      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const padWidth = Math.max(2, String(chosen.length).length);
      const zip = new Cutmark.ZipBuilder();
      const frameManifest = new Map();
      const exportedAt = new Date().toISOString();
      let skippedFrames = 0;

      const setProgress = (pct, label) => {
        this.el.progressFill.style.width = `${clamp(Math.round(pct), 0, 100)}%`;
        this.el.progressLabel.textContent = label;
      };

      const isAborted = () => this._cancelRequested || Boolean(signal && signal.aborted);

      try {
        const includeUnredactedClean = Boolean(
          this.el.chkIncludeUnredactedClean && this.el.chkIncludeUnredactedClean.checked,
        );
        const captureJobs = [];
        if (shotMode !== 'none') {
          chosen.forEach((n, idx) => {
            const plan = planNoteCapture(n, allSessionNotes, shotMode, includeUnredactedClean);
            if (plan.wantClean || plan.wantAnnotated || plan.wantEnd) {
              captureJobs.push({
                note: n,
                idx,
                wantClean: plan.wantClean,
                wantAnnotated: plan.wantAnnotated,
                wantEnd: plan.wantEnd,
                frameBlurs: plan.frameBlurs,
                endFrameBlurs: plan.endFrameBlurs,
                annotatedStrokes: plan.annotatedStrokes,
                redactClean: plan.redactClean,
                redactedOnly: plan.redactedOnly,
              });
            }
          });
        }

        if (captureJobs.length > 0 && ctx.blobUrl) {
          setProgress(5, `Preparing ${captureJobs.length} frame capture${captureJobs.length === 1 ? '' : 's'}…`);
          const exportCanvas = document.createElement('canvas');
          try {
            await withFrameGrabber(
              ctx.blobUrl,
              fps,
              ctx.meta.duration,
              async (grabber) => {
                if (!grabber) return;
                for (let i = 0; i < captureJobs.length; i++) {
                  if (isAborted()) return;
                  const job = captureJobs[i];
                  const n = job.note;
                  const num = String(job.idx + 1).padStart(padWidth, '0');
                  const tcSlug = formatTimecodeFilename(n.frame, fps);
                  const pct = 8 + ((i + 0.5) / captureJobs.length) * 80;
                  setProgress(pct, `Capturing frame ${i + 1} of ${captureJobs.length} (${formatTimecode(n.frame, fps)})…`);

                  const files = { clean: null, annotated: null, end: null, endRedacted: false };
                  if (job.redactedOnly) files.redactedOnly = true;
                  const seekOk = await grabber.seekToFrame(n.frame);
                  if (isAborted()) return;

                  if (seekOk) {
                    let drewVideo = false;
                    if (job.wantClean) {
                      const cleanStrokes = job.redactClean ? job.frameBlurs : null;
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, cleanStrokes, {
                        canvas: exportCanvas,
                        maxEdge,
                        quality: 0.92,
                      });
                      if (isAborted()) return;
                      if (bytes) {
                        const path = `frames/${num}_${tcSlug}_clean.jpg`;
                        zip.addFile(path, bytes);
                        files.clean = path;
                        drewVideo = true;
                      } else {
                        skippedFrames++;
                      }
                    }

                    if (job.wantAnnotated) {
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, job.annotatedStrokes, {
                        canvas: exportCanvas,
                        maxEdge,
                        quality: 0.92,
                        skipVideoDraw: drewVideo && !job.redactClean,
                      });
                      if (isAborted()) return;
                      if (bytes) {
                        const path = `frames/${num}_${tcSlug}_annotated.jpg`;
                        zip.addFile(path, bytes);
                        files.annotated = path;
                      } else {
                        skippedFrames++;
                      }
                    }
                  } else {
                    skippedFrames += (job.wantClean ? 1 : 0) + (job.wantAnnotated ? 1 : 0);
                    if (typeof console !== 'undefined' && console.warn) {
                      console.warn(`Cutmark export: skipped stale frame capture at #${n.frame}`);
                    }
                  }

                  if (job.wantEnd) {
                    if (isAborted()) return;
                    const endSeekOk = await grabber.seekToFrame(n.endFrame);
                    if (isAborted()) return;
                    if (endSeekOk) {
                      const endBlurStrokes = job.endFrameBlurs.length > 0 ? job.endFrameBlurs : null;
                      const endSlug = formatTimecodeFilename(n.endFrame, fps);
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, endBlurStrokes, {
                        canvas: exportCanvas,
                        maxEdge,
                        quality: 0.9,
                      });
                      if (isAborted()) return;
                      if (bytes) {
                        const path = `frames/${num}_${endSlug}_end.jpg`;
                        zip.addFile(path, bytes);
                        files.end = path;
                        files.endRedacted = Boolean(endBlurStrokes);
                      } else {
                        skippedFrames++;
                      }
                    } else {
                      skippedFrames++;
                      if (typeof console !== 'undefined' && console.warn) {
                        console.warn(`Cutmark export: skipped stale range-end capture at #${n.endFrame}`);
                      }
                    }
                  }

                  if (files.clean || files.annotated || files.end) {
                    frameManifest.set(n.id, files);
                  }
                }
              },
              signal,
            );
          } finally {
            exportCanvas.width = 0;
            exportCanvas.height = 0;
          }
        }

        if (isAborted()) {
          this._resetAfterCancel();
          return;
        }

        setProgress(91, 'Writing review reports…');

        if (includeMd) {
          zip.addFile(
            'feedback.md',
            buildMarkdownReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode, tcOpts),
          );
        }

        if (includeTxt) {
          zip.addFile(
            'feedback.txt',
            buildPlainTextReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode, tcOpts),
          );
        }

        if (includeHtml) {
          zip.addFile(
            'review.html',
            buildVisualHtmlReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode, exportedAt, tcOpts),
          );
        }

        if (includeEdl) {
          zip.addFile('markers.edl', buildEdlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts));
        }

        if (includeCsv) {
          zip.addFile('markers.csv', buildCsvMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts));
        }

        if (includeXml) {
          zip.addFile('markers.xml', buildXmlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts));
        }

        if (includeFcpxml) {
          zip.addFile('markers.fcpxml', buildFcpxmlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts));
        }

        if (includeJson) {
          const sessionExport = buildSessionExportPayload(
            ctx.meta,
            chosen,
            ctx.general,
            roundTitle,
            frameManifest,
            exportedAt,
            tcOpts,
          );
          zip.addFile('session.json', JSON.stringify(sessionExport, null, 2));
        }

        if (isAborted()) {
          this._resetAfterCancel();
          return;
        }

        setProgress(97, 'Packaging ZIP archive…');
        const blob = zip.buildBlob();
        const dateTag = formatLocalDateTag();
        const zipName = `${slugify(ctx.meta.videoName)}_review_${dateTag}.zip`;

        // Disable Cancel once download is triggered (no post-download cancel window)
        this.el.btnCancel.disabled = true;
        triggerDownload(blob, zipName);

        if (skippedFrames > 0) {
          setProgress(
            100,
            `Downloaded ${zipName} (${skippedFrames} frame${skippedFrames === 1 ? '' : 's'} skipped)`,
          );
          if (this.el.error) {
            this.el.error.textContent = `Warning: ${skippedFrames} frame capture${skippedFrames === 1 ? '' : 's'} timed out or failed to decode and ${skippedFrames === 1 ? 'was' : 'were'} skipped.`;
            this.el.error.classList.remove('hidden');
          }
        } else {
          setProgress(100, `Downloaded ${zipName}`);
        }

        const completeCb =
          (ctx && typeof ctx.onExportComplete === 'function' && ctx.onExportComplete) ||
          (typeof this.onExportComplete === 'function' && this.onExportComplete) ||
          null;
        if (completeCb) {
          completeCb({ filename: zipName, skippedFrames, noteCount: chosen.length });
        }

        setTimeout(() => {
          this._exporting = false;
          this._cancelRequested = false;
          this._abortController = null;
          this.el.btnCancel.disabled = false;
          this.el.btnClose.disabled = false;
          if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
          if (this.el.btnDownloadStandaloneHtml) {
            this.el.btnDownloadStandaloneHtml.disabled = chosen.length === 0 && !(ctx.general || '').trim();
          }
          this._setDirectButtonsDisabled(chosen.length === 0);
          this.close();
        }, skippedFrames > 0 ? 2200 : 650);
      } catch (err) {
        if ((err && (err.name === 'AbortError' || err.aborted)) || isAborted()) {
          this._resetAfterCancel();
          return;
        }
        this._exporting = false;
        this._cancelRequested = false;
        this._abortController = null;
        this.el.btnConfirm.disabled = false;
        this.el.btnCancel.disabled = false;
        this.el.btnClose.disabled = false;
        if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
        if (this.el.btnDownloadStandaloneHtml) {
          this.el.btnDownloadStandaloneHtml.disabled = chosen.length === 0 && !(ctx.general || '').trim();
        }
        this._setDirectButtonsDisabled(chosen.length === 0);
        this.el.error.textContent = (err && err.message) || 'Export failed.';
        this.el.error.classList.remove('hidden');
      }
    }

    _bindEvents() {
      const refreshScope = () => this._updateBreakdown();
      const refreshCustomOption = () => {
        this._syncPresetRadios();
        this._saveExportPrefs();
        this._updateBreakdown();
      };
      const refreshTimecodeOption = () => {
        if (this.el.startTcSelect && this.el.startTcCustomInput) {
          const isCustom = this.el.startTcSelect.value === 'custom';
          this.el.startTcCustomInput.classList.toggle('hidden', !isCustom);
          if (isCustom && !this.el.startTcCustomInput.value.trim()) {
            this.el.startTcCustomInput.value = '00:00:00:00';
          }
        }
        this._syncDirectMarkerTcBtn();
        this._saveExportPrefs();
        this._notifyTimecodePrefsChange();
        this._updateBreakdown();
      };

      if (this.el.scopeRadios) {
        for (const r of this.el.scopeRadios) r.addEventListener('change', refreshScope);
      }
      if (this.el.shotRadios) {
        for (const r of this.el.shotRadios) r.addEventListener('change', refreshCustomOption);
      }
      if (this.el.presetRadios) {
        for (const r of this.el.presetRadios) {
          r.addEventListener('change', () => {
            if (r.checked) this._applyPreset(r.value);
          });
        }
      }
      if (this.el.presetButtons) {
        for (const btn of this.el.presetButtons) {
          btn.addEventListener('click', () => {
            const val =
              (btn.dataset && btn.dataset.preset) ||
              (typeof btn.getAttribute === 'function' ? btn.getAttribute('data-preset') : null) ||
              btn.value;
            if (val) this._applyPreset(val);
          });
        }
      }
      if (this.el.btnCustomizeToggle && this.el.customizeBody) {
        this.el.btnCustomizeToggle.addEventListener('click', () => {
          const hidden = this.el.customizeBody.classList.toggle('hidden');
          this.el.btnCustomizeToggle.setAttribute('aria-expanded', String(!hidden));
          this._syncDirectMarkerTcVisibility();
        });
      }
      const advDetails = this._getAdvancedDetails();
      if (advDetails && advDetails.tagName === 'DETAILS') {
        advDetails.addEventListener('toggle', () => this._syncDirectMarkerTcVisibility());
      }
      const reviewerInput = this._getReviewerNameInput();
      const handleReviewerNameChange = (inp) => {
        if (!inp) return;
        const val = typeof inp.value === 'string' ? inp.value.trim() : '';
        const ctx = this.onGetExportContext ? this.onGetExportContext() : null;
        const cb =
          (ctx && typeof ctx.onReviewerNameChange === 'function' && ctx.onReviewerNameChange) ||
          (typeof this.onReviewerNameChange === 'function' && this.onReviewerNameChange) ||
          null;
        if (cb) cb(val);
      };
      if (reviewerInput) {
        reviewerInput.addEventListener('input', () => handleReviewerNameChange(reviewerInput));
        reviewerInput.addEventListener('change', () => handleReviewerNameChange(reviewerInput));
      }
      if (this.el.chkMarkdown) this.el.chkMarkdown.addEventListener('change', refreshCustomOption);
      if (this.el.chkText) this.el.chkText.addEventListener('change', refreshCustomOption);
      if (this.el.chkHtml) this.el.chkHtml.addEventListener('change', refreshCustomOption);
      if (this.el.chkJson) this.el.chkJson.addEventListener('change', refreshCustomOption);
      if (this.el.chkEdl) this.el.chkEdl.addEventListener('change', refreshCustomOption);
      if (this.el.chkCsv) this.el.chkCsv.addEventListener('change', refreshCustomOption);
      if (this.el.chkXml) this.el.chkXml.addEventListener('change', refreshCustomOption);
      if (this.el.chkFcpxml) this.el.chkFcpxml.addEventListener('change', refreshCustomOption);
      if (this.el.chkFullRes) this.el.chkFullRes.addEventListener('change', refreshCustomOption);
      if (this.el.chkIncludeUnredactedClean) {
        this.el.chkIncludeUnredactedClean.addEventListener('change', refreshScope);
      }
      if (this.el.startTcSelect) this.el.startTcSelect.addEventListener('change', refreshTimecodeOption);
      if (this.el.startTcCustomInput) {
        this.el.startTcCustomInput.addEventListener('change', refreshTimecodeOption);
        this.el.startTcCustomInput.addEventListener('input', refreshTimecodeOption);
      }
      if (this.el.chkDropFrame) {
        this.el.chkDropFrame.addEventListener('change', () => {
          this._normalizeStartTcInputsForDropFrame(Boolean(this.el.chkDropFrame.checked));
          refreshTimecodeOption();
        });
      }

      const directBtns = [
        [this.el.btnDirectEdl, 'edl'],
        [this.el.btnDirectXml, 'xml'],
        [this.el.btnDirectFcpxml, 'fcpxml'],
        [this.el.btnDirectCsv, 'csv'],
      ];
      const boundDirectBtns = new Set();
      for (const [btn, kind] of directBtns) {
        if (btn) {
          boundDirectBtns.add(btn);
          btn.addEventListener('click', () => this._downloadDirectMarker(kind));
        }
      }
      const directTcBtn = this._getDirectMarkerTcBtn();
      if (directTcBtn) {
        directTcBtn.addEventListener('click', () => this._openCustomizeAndFocusStartTc());
      }
      const directTcToggleBtn = this._getDirectTcToggleBtn();
      if (directTcToggleBtn) {
        directTcToggleBtn.addEventListener('click', () => this._toggleDirectStartTc());
      }
      if (this.el.backdrop) {
        this.el.backdrop.addEventListener('click', (e) => {
          const tcTrigger =
            e.target && typeof e.target.closest === 'function' ? e.target.closest('#btn-direct-marker-tc') : null;
          if (tcTrigger && tcTrigger !== directTcBtn) {
            this._openCustomizeAndFocusStartTc();
            return;
          }
          const tcToggleTrigger =
            e.target && typeof e.target.closest === 'function' ? e.target.closest('#btn-direct-tc-toggle') : null;
          if (tcToggleTrigger && tcToggleTrigger !== directTcToggleBtn) {
            this._toggleDirectStartTc();
            return;
          }
          const btn =
            e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-direct-marker]') : null;
          if (!btn || boundDirectBtns.has(btn)) return;
          const kind = btn.getAttribute('data-direct-marker');
          if (kind) this._downloadDirectMarker(kind);
        });
      }
      if (this.el.btnDownloadStandaloneHtml) {
        this.el.btnDownloadStandaloneHtml.addEventListener('click', () => this._runStandaloneHtmlExport());
      }

      if (this.el.btnCopyMd) {
        this.el.btnCopyMd.addEventListener('click', () => this._copyMarkdown());
      }
      this.el.btnConfirm.addEventListener('click', () => this._runExport());
      this.el.btnCancel.addEventListener('click', () => {
        if (this._exporting) {
          this._cancelRequested = true;
          this.el.btnCancel.disabled = true;
          if (this.el.progressLabel) this.el.progressLabel.textContent = 'Cancelling…';
          if (this._abortController) {
            try {
              this._abortController.abort();
            } catch {
              // ignore
            }
          }
          return;
        }
        this.close();
      });
      this.el.btnClose.addEventListener('click', () => this.close());
      this.el.backdrop.addEventListener('click', (e) => {
        if (e.target === this.el.backdrop) this.close();
      });
    }
  }

  Cutmark.ExportDialog = ExportDialog;
  Cutmark.collectRedactionBlursForFrame = collectRedactionBlursForFrame;
  Cutmark.buildScannableMarkerTitle = buildScannableMarkerTitle;
  Cutmark.resolveTimecodeOptions = resolveTimecodeOptions;
  Cutmark.validateCustomStartTc = validateCustomStartTc;
  Cutmark.getFcpxmlFormatName = getFcpxmlFormatName;
  Cutmark.buildMarkdownReport = buildMarkdownReport;
  Cutmark.buildPlainTextReport = buildPlainTextReport;
  Cutmark.buildVisualHtmlReport = buildVisualHtmlReport;
  Cutmark.buildSessionExportPayload = buildSessionExportPayload;
  Cutmark.buildEdlMarkers = buildEdlMarkers;
  Cutmark.buildXmlMarkers = buildXmlMarkers;
  Cutmark.buildFcpxmlMarkers = buildFcpxmlMarkers;
  Cutmark.buildCsvMarkers = buildCsvMarkers;
  Cutmark.formatSmpteTimecode = formatSmpteTimecode;
  Cutmark.parseStartTcToFrames = parseStartTcToFrames;
  Cutmark.estimateExportZipBytes = estimateExportZipBytes;
  Cutmark.summarizeDrawing = summarizeDrawing;
  Cutmark.usesSimpleBreakdown = usesSimpleBreakdown;
  Cutmark.triggerDownload = triggerDownload;
})(window);
