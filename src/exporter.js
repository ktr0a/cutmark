/* Cutmark — offline ZIP review package exporter, NLE markers (EDL/XML/CSV), Copy Markdown, and interactive review.html */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const {
    formatTimecode,
    formatTimecodeFilename,
    getDropFrameInfo,
    parseStartTcToFrames,
    formatSmpteTimecode,
    formatSessionTimecode,
    formatDuration,
    formatFileSize,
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

      const seekToFrame = async (frame) => {
        if (signal && signal.aborted) throw makeAbortError();
        const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration || 0;
        const maxTime = Math.max(0, dur - 0.001);
        const targetTime = clamp((Math.max(0, frame) + 0.5) / fps, 0, maxTime);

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
    const labels = strokes
      .filter((s) => s.tool === 'text' && s.text)
      .map((s) => `"${clean(s.text)}"`);
    const pinNums = strokes
      .filter((s) => s.tool === 'pin')
      .map((s, idx) => `#${Number.isFinite(Number(s.pinNumber)) ? Math.round(Number(s.pinNumber)) : idx + 1}`);
    const region = typeof describeStrokeRegion === 'function' ? describeStrokeRegion(strokes) : '';
    const base = `${strokes.length} ${strokes.length === 1 ? 'mark' : 'marks'}${region ? `, ${region}` : ''}`;
    const details = [];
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
    const isDropFrame =
      dfInfo.supported &&
      (Boolean(safeOpts.dropFrame) || (typeof safeOpts.startTc === 'string' && safeOpts.startTc.includes(';')));
    let startTcFrames = 0;
    if (Number.isFinite(Number(safeOpts.startTcFrames))) {
      startTcFrames = Math.max(0, Math.round(Number(safeOpts.startTcFrames)));
    } else if (Number.isFinite(Number(safeOpts.startTcOffsetFrames))) {
      startTcFrames = Math.max(0, Math.round(Number(safeOpts.startTcOffsetFrames)));
    } else if (typeof safeOpts.startTc === 'string' && safeOpts.startTc.trim()) {
      startTcFrames = parseStartTcToFrames(safeOpts.startTc, fps, isDropFrame);
    }
    const startTc =
      typeof safeOpts.startTc === 'string' && safeOpts.startTc.trim()
        ? safeOpts.startTc.trim()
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

  /**
   * Standard CMX 3600 EDL with DaVinci Resolve / Premiere compatible markers.
   */
  function buildEdlMarkers(meta, notes, roundTitle, uiMode, opts = {}) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
    const { isDropFrame, offsetFrames } = resolveTimecodeOptions(fps, opts);
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const clipName = sanitizeEdlText(safeMeta.videoName || 'Untitled video') || 'Untitled video';
    const cleanRound = sanitizeEdlText(roundTitle || '');
    const title = cleanRound ? `${clipName} - ${cleanRound}` : clipName;

    const lines = [];
    lines.push(`TITLE: ${title}`);
    lines.push(`FCM: ${isDropFrame ? 'DROP FRAME' : 'NON-DROP FRAME'}`);
    lines.push('');

    sorted.forEach((n, idx) => {
      const eventNum = String((idx % 999) + 1).padStart(3, '0');
      const num = String(idx + 1).padStart(padWidth, '0');
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const durationFrames = isRange ? Math.max(1, Math.round(n.endFrame) - startFrame + 1) : 1;
      // Always emit 1-frame CMX 3600 events so overlapping range notes never violate chronological record TC
      const outFrame = startFrame + 1;

      const inTc = formatSmpteTimecode(startFrame, fps, { dropFrame: isDropFrame, offsetFrames });
      const outTc = formatSmpteTimecode(outFrame, fps, { dropFrame: isDropFrame, offsetFrames });
      const color = noteMarkerColor(n, simple);
      const primaryLabel = simple
        ? noteEasyKind(n) === 'praise'
          ? 'Praise'
          : 'Change'
        : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;

      const markerName = sanitizeEdlText(`#${num} ${primaryLabel}`);
      const bodyParts = [];
      if (n.category && n.category !== 'other') {
        const catLabel = n.category[0].toUpperCase() + n.category.slice(1);
        bodyParts.push(`[${sanitizeEdlText(catLabel)}]`);
      }
      bodyParts.push(sanitizeEdlText(n.text || '(drawing only)'));
      const drawSummary = summarizeDrawing(n.strokes, sanitizeEdlText);
      if (drawSummary) {
        bodyParts.push(`[${sanitizeEdlText(drawSummary)}]`);
      }
      if (Array.isArray(n.replies) && n.replies.length) {
        const flattenedReplies = n.replies
          .map((r) => {
            const author = sanitizeEdlText(r.author || 'Reply') || 'Reply';
            const rText = sanitizeEdlText(r.text || '');
            return rText ? `${author}: ${rText}` : '';
          })
          .filter(Boolean)
          .join('; ');
        if (flattenedReplies) {
          bodyParts.push(`(Replies: ${flattenedReplies})`);
        }
      }
      const commentBody = sanitizeEdlText(bodyParts.join(' '));

      lines.push(`${eventNum}  001      V     C        ${inTc} ${outTc} ${inTc} ${outTc}`);
      lines.push(` ${commentBody} |C:${color.resolve} |M:${markerName} |D:${durationFrames}`);
      lines.push(`* FROM CLIP NAME: ${clipName}`);
      lines.push('');
    });

    return lines.join('\n');
  }

  /**
   * Premiere Pro / FCP7 XMEML v4 sequence marker generator.
   */
  function buildXmlMarkers(meta, notes, roundTitle, uiMode, opts = {}) {
    const safeMeta = meta || {};
    const fps = Number(safeMeta.fps) > 0 ? Number(safeMeta.fps) : 30;
    const { isDropFrame, offsetFrames } = resolveTimecodeOptions(fps, opts);
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const timebase = Math.max(1, Math.round(fps));
    const ntsc = Math.abs(fps - (timebase * 1000) / 1001) < 0.05;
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
        ? Math.ceil(Number(safeMeta.duration) * fps)
        : 0;
    const seqDuration = Math.max(1, metaDurFrames, maxOut + 1);
    const width = Number.isFinite(Number(safeMeta.width)) && Number(safeMeta.width) > 0 ? Math.round(safeMeta.width) : 1920;
    const height = Number.isFinite(Number(safeMeta.height)) && Number(safeMeta.height) > 0 ? Math.round(safeMeta.height) : 1080;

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
      '        <track></track>',
      '      </video>',
      '    </media>',
    ];

    sorted.forEach((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const outFrame = isRange ? Math.round(n.endFrame) + 1 : -1;

      const primaryLabel = simple
        ? noteEasyKind(n) === 'praise'
          ? 'Praise'
          : 'Change'
        : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
      const color = noteMarkerColor(n, simple);
      const markerName = `#${num} ${primaryLabel}`;

      const commentParts = [];
      if (n.category && n.category !== 'other') {
        commentParts.push(`[${n.category[0].toUpperCase() + n.category.slice(1)}]`);
      }
      commentParts.push(n.text ? String(n.text) : '(drawing only)');
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      if (drawSummary) commentParts.push(`Drawing: ${drawSummary}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          commentParts.push(`${sanitizeLine(r.author || 'Reply') || 'Reply'}: ${String(r.text || '')}`);
        }
      }

      lines.push('    <marker>');
      lines.push(`      <name>${escapeXml(markerName)}</name>`);
      lines.push(`      <comment>${escapeXml(commentParts.join('\n'))}</comment>`);
      lines.push(`      <in>${startFrame}</in>`);
      lines.push(`      <out>${outFrame}</out>`);
      lines.push('      <color>');
      lines.push('        <alpha>255</alpha>');
      lines.push(`        <red>${color.rgb.r}</red>`);
      lines.push(`        <green>${color.rgb.g}</green>`);
      lines.push(`        <blue>${color.rgb.b}</blue>`);
      lines.push('      </color>');
      lines.push('    </marker>');
    });

    lines.push('  </sequence>');
    lines.push('</xmeml>');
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
      ['Marker Name', 'Description', 'In', 'Out', 'Duration', 'Marker Type', 'Color', 'Category', 'Status']
        .map(csvEscape)
        .join(','),
    ];

    sorted.forEach((n, idx) => {
      const num = String(idx + 1).padStart(padWidth, '0');
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const durationFrames = isRange ? Math.max(1, Math.round(n.endFrame) - startFrame + 1) : 0;
      const outFrame = isRange ? Math.round(n.endFrame) + 1 : startFrame;

      const primaryLabel = simple
        ? noteEasyKind(n) === 'praise'
          ? 'Praise'
          : 'Change'
        : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
      const color = noteMarkerColor(n, simple);
      const catLabel = n.category
        ? n.category[0].toUpperCase() + n.category.slice(1)
        : 'Other';
      const statusLabel = n.status
        ? n.status[0].toUpperCase() + n.status.slice(1)
        : 'Open';

      const descParts = [n.text ? String(n.text) : '(drawing only)'];
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      if (drawSummary) descParts.push(`Drawing: ${drawSummary}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          descParts.push(`${sanitizeLine(r.author || 'Reply') || 'Reply'}: ${String(r.text || '')}`);
        }
      }

      const row = [
        `#${num} ${primaryLabel}`,
        descParts.join('\n'),
        formatSmpteTimecode(startFrame, fps, { dropFrame: isDropFrame, startTcFrames: offsetFrames }),
        formatSmpteTimecode(outFrame, fps, { dropFrame: isDropFrame, startTcFrames: offsetFrames }),
        formatSmpteTimecode(durationFrames, fps, { dropFrame: isDropFrame, startTcFrames: 0 }),
        'Comment',
        color.name,
        catLabel,
        statusLabel,
      ];
      rows.push(row.map(csvEscape).join(','));
    });

    return '\uFEFF' + rows.join('\r\n');
  }

  function buildMarkdownReport(meta, notes, general, roundTitle, frameManifest, uiMode, opts = {}) {
    const fps = meta.fps || 30;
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
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame})`;
      if (isRange) {
        const endTc = formatSessionTimecode(n.endFrame, fps, { startTcFrames, dropFrame: isDropFrame });
        const spanFrames = n.endFrame - n.frame + 1;
        const spanSec = (spanFrames / fps).toFixed(2);
        timing = `${startTc}–${endTc} (frames #${n.frame}–#${n.endFrame}, ${spanSec}s)`;
      }

      const tags = formatNoteBadgeText(n, simple).map((t) => `**${t}**`).join(' | ');
      lines.push(`### ${num}. ${timing}`);
      lines.push('');
      lines.push(tags);
      const drawSummary = summarizeDrawing(n.strokes, sanitizeMdInline);
      if (drawSummary) {
        lines.push('');
        lines.push(`**Drawing:** ${drawSummary}`);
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
        if (files.annotated) {
          lines.push(`![Annotated frame](${files.annotated})`);
          lines.push('');
        } else if (files.clean) {
          lines.push(`![Clean frame](${files.clean})`);
          lines.push('');
        }
        if (files.annotated) lines.push(`- [Annotated frame](${files.annotated})`);
        if (files.clean) lines.push(`- [Clean frame](${files.clean})`);
        if (files.end) lines.push(`- [Range end frame](${files.end})`);
        lines.push('');
      }
    });

    return lines.join('\n');
  }

  function buildPlainTextReport(meta, notes, general, roundTitle, frameManifest, uiMode, opts = {}) {
    const fps = meta.fps || 30;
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
        timing = `${startTc}-${endTc} (frames #${n.frame}-#${n.endFrame}, ${(spanFrames / fps).toFixed(2)}s)`;
      }
      const tags = formatNoteBadgeText(n, simple).join(' | ');
      lines.push(`[${num}] ${timing} | ${tags}`);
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
          startSeconds: round3(n.frame / fps),
          endSeconds: isRange ? round3(n.endFrame / fps) : null,
          durationSeconds: isRange ? round3((n.endFrame - n.frame + 1) / fps) : 0,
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

  /**
   * Self-contained Cutmark v5 Studio interactive review sheet bundled inside the ZIP:
   * - Native Cutmark #0d0e11 surface parity, neutral tabs, full-opacity color-accurate frames
   * - Inline Editor replies, 'skipped' status preservation, localStorage pruning (>25 keys)
   * - Keyboard triage (J/K navigate, Space toggle addressed, Escape close/blur)
   * - Unified SMPTE timecode display & copy, click-to-zoom frame lightbox, updated session.json round-trip
   */
  function buildVisualHtmlReport(meta, notes, general, roundTitle, frameManifest, uiMode, exportedAtIso, opts = {}) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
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
      frameManifest,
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

    const noteCardsHtml = notes
      .map((n, idx) => {
        const num = String(idx + 1).padStart(padWidth, '0');
        const noteKey = n.id || `note_${idx}`;
        const startTc = formatSessionTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame });
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        const endTc = isRange
          ? formatSessionTimecode(n.endFrame, fps, { startTcFrames, dropFrame: isDropFrame })
          : '';
        const tcDisplay = isRange ? `${startTc}–${endTc}` : startTc;
        const smpteTc = formatSmpteTimecode(n.frame, fps, { startTcFrames, dropFrame: isDropFrame });
        const frameMeta = isRange
          ? `Frames #${n.frame}–#${n.endFrame} (${((n.endFrame - n.frame + 1) / fps).toFixed(2)}s)`
          : `Frame #${n.frame}`;

        const badgeColor = simple
          ? noteEasyKind(n) === 'praise'
            ? '#4ec27a'
            : '#e3a038'
          : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).color;

        const toneClass = primaryTagTone(n);
        const tagsHtml = formatNoteBadgeText(n, simple)
          .map((t, i) => `<span class="tag ${i === 0 ? `tag-primary ${toneClass}` : ''}">${escapeHtml(t)}</span>`)
          .join('');

        const files = frameManifest ? frameManifest.get(n.id) : null;
        let mediaHtml = '';
        if (files && (files.annotated || files.clean || files.end)) {
          const primaryImg = files.annotated || files.clean;
          const toggleBtn =
            files.annotated && files.clean
              ? `<button class="img-toggle" type="button" data-annotated="${escapeHtml(files.annotated)}" data-clean="${escapeHtml(files.clean)}" data-showing="annotated">Show clean frame</button>`
              : '';
          const endImgHtml = files.end
            ? `<figure class="frame-fig"><img class="zoomable-img" src="${escapeHtml(files.end)}" alt="Range end frame" data-caption="#${num} · Range end (${escapeHtml(endTc)})"><figcaption><span>Range end (${escapeHtml(endTc)})</span></figcaption></figure>`
            : '';
          mediaHtml = `<div class="note-media${files.end ? '' : ' is-single'}">
            <figure class="frame-fig">
              <img class="main-img zoomable-img" src="${escapeHtml(primaryImg)}" alt="Frame at ${escapeHtml(startTc)}" data-caption="#${num} · ${escapeHtml(tcDisplay)}">
              <figcaption><span>${files.annotated ? 'Annotated frame' : 'Clean frame'}</span>${toggleBtn}</figcaption>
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
                .map((r) => `<div class="reply"><strong>${escapeHtml(r.author || 'Reply')}:</strong> ${escapeHtml(r.text)}</div>`)
                .join('')
            : '';
        const repliesHtml = `<div class="replies" data-replies-for="${escapeHtml(noteKey)}">${existingRepliesHtml}</div>`;
        const replyActionHtml = `<div class="note-actions">
            <button class="btn-reply-toggle" type="button" data-note-id="${escapeHtml(noteKey)}" aria-expanded="false">Reply</button>
            <form class="reply-form" data-note-id="${escapeHtml(noteKey)}" hidden>
              <input class="reply-input" type="text" placeholder="Add editor reply…" aria-label="Editor reply for note #${num}" maxlength="1000">
              <button class="btn-reply-add" type="submit">Add</button>
            </form>
          </div>`;

        return `<article class="note" data-note-id="${escapeHtml(noteKey)}" data-initial-status="${escapeHtml(n.status || 'open')}">
          <header class="note-head">
            <label class="note-check" title="Mark as addressed"><input class="note-check-input studio-check" type="checkbox" data-note-id="${escapeHtml(noteKey)}" aria-label="Mark note #${num} as addressed"></label>
            <span class="note-dot" style="background:${badgeColor}" aria-hidden="true"></span>
            <span class="num">#${num}</span>
            <button class="tc" type="button" data-tc="${escapeHtml(tcDisplay)}" data-smpte-tc="${escapeHtml(smpteTc)}" title="Click to copy NLE timecode (${escapeHtml(smpteTc)})">${escapeHtml(tcDisplay)}</button>
            <span class="frame-meta">${escapeHtml(frameMeta)}</span>
            <div class="tags">${tagsHtml}</div>
          </header>
          <p class="note-text">${escapeHtml(n.text || '(drawing only)')}</p>
          ${drawMetaHtml}
          ${repliesHtml}
          ${replyActionHtml}
          ${mediaHtml}
        </article>`;
      })
      .join('\n');

    const headerTitleHtml = cleanRoundTitle
      ? `<h1>${escapeHtml(cleanRoundTitle)}</h1>
        <div class="subtitle">Cutmark review — <code>${escapeHtml(videoName)}</code></div>`
      : `<h1>${escapeHtml(videoName)}</h1>
        <div class="subtitle">Cutmark review sheet</div>`;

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

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Review — ${escapeHtml(docTitle)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 24px 72px; background: #0d0e11; color: #f2f0eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; font-size: 14px; line-height: 1.5; }
  .sheet { max-width: 920px; margin: 0 auto; }
  header.top { padding-bottom: 18px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); margin-bottom: 20px; }
  .eyebrow { font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #2eb8a6; margin-bottom: 4px; }
  h1 { margin: 0 0 6px; font-family: "Bahnschrift", "DIN Alternate", system-ui, sans-serif; font-size: 24px; font-weight: 600; letter-spacing: -0.01em; color: #f2f0eb; }
  .subtitle { font-size: 13px; color: #9ea5b1; margin-bottom: 10px; }
  .subtitle code { font-family: "Cascadia Mono", Consolas, monospace; color: #e2e5ea; }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; font-size: 12px; color: #9ea5b1; }
  .spec-strip { display: inline-flex; align-items: center; font-family: "Cascadia Mono", Consolas, monospace; font-size: 11.5px; color: #cfd3da; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; overflow: hidden; }
  .spec-item { padding: 2px 8px; border-right: 1px solid rgba(255, 255, 255, 0.08); }
  .spec-item:last-child { border-right: none; }
  .check-progress { margin-left: auto; font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #2eb8a6; background: rgba(46, 184, 166, 0.12); border: 1px solid rgba(46, 184, 166, 0.28); padding: 2px 9px; border-radius: 4px; }
  .review-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 18px; padding: 8px 10px; background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; }
  .filter-group { display: inline-flex; align-items: center; gap: 4px; }
  .filter-btn { appearance: none; border: 1px solid transparent; background: transparent; color: #9ea5b1; font-size: 12px; font-weight: 500; padding: 4px 10px; border-radius: 3px; cursor: pointer; transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease; }
  .filter-btn:hover { color: #f2f0eb; background: rgba(255, 255, 255, 0.05); }
  .filter-btn.is-active { color: #eeece6; background: #22262e; border-color: rgba(255, 255, 255, 0.18); }
  .toolbar-right { display: inline-flex; align-items: center; gap: 10px; }
  .triage-hint { font-family: "Cascadia Mono", Consolas, monospace; font-size: 11px; color: #7e8694; }
  .btn-download-json { appearance: none; border: 1px solid rgba(255, 255, 255, 0.14); background: #22262e; color: #f2f0eb; font-size: 12px; font-weight: 500; padding: 5px 11px; border-radius: 4px; cursor: pointer; transition: border-color 0.12s ease, background 0.12s ease; }
  .btn-download-json:hover { border-color: #2eb8a6; background: #282d36; }
  .general { background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); padding: 14px 16px; border-radius: 4px; margin-bottom: 20px; }
  .general h2 { margin: 0 0 6px; font-size: 12.5px; color: #a9b0bc; font-weight: 600; }
  .general p { margin: 0; white-space: pre-wrap; }
  .note { background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; padding: 14px 16px; margin-bottom: 14px; break-inside: avoid; transition: border-color 0.12s ease, box-shadow 0.12s ease; }
  .note.is-hidden { display: none; }
  .note.is-focused { border-color: rgba(46, 184, 166, 0.55); box-shadow: 0 0 0 1px rgba(46, 184, 166, 0.22); }
  .note.is-checked .note-head, .note.is-checked .note-text { opacity: 0.56; transition: opacity 0.15s ease; }
  .note.is-checked .note-text { text-decoration: line-through; color: #9ea5b1; }
  .note-head { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; margin-bottom: 8px; }
  .note-check { display: inline-flex; align-items: center; cursor: pointer; }
  .studio-check { appearance: none; -webkit-appearance: none; flex-shrink: 0; width: 15px; height: 15px; margin: 0; background: #14161a; border: 1.5px solid rgba(255, 255, 255, 0.24); border-radius: 3px; cursor: pointer; position: relative; display: inline-grid; place-content: center; transition: border-color 0.1s ease, background-color 0.1s ease; }
  .studio-check:hover { border-color: rgba(255, 255, 255, 0.45); }
  .studio-check:checked { border-color: #2eb8a6; background: #2eb8a6; }
  .studio-check:checked::after { content: ""; width: 8px; height: 5px; border-left: 1.8px solid #111317; border-bottom: 1.8px solid #111317; transform: rotate(-45deg) translate(0.5px, -0.5px); }
  .note-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; display: inline-block; }
  .num { font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #7e8694; }
  .tc { font-family: "Cascadia Mono", Consolas, monospace; font-size: 13px; font-weight: 600; color: #f2f0eb; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 3px; padding: 1px 7px; cursor: pointer; line-height: 1.4; transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease; }
  .tc:hover { border-color: rgba(46, 184, 166, 0.55); background: rgba(46, 184, 166, 0.1); }
  .tc.is-copied { border-color: #2eb8a6; background: rgba(46, 184, 166, 0.18); color: #7ae5d7; }
  .frame-meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 11.5px; color: #8c93a0; }
  .tags { margin-left: auto; display: inline-flex; gap: 6px; }
  .tag { font-size: 11.5px; padding: 1px 7px; border-radius: 3px; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.08); color: #c4c9d1; }
  .tag-primary { font-weight: 600; }
  .tag-must { color: #f48787; background: rgba(224, 82, 82, 0.14); border-color: rgba(224, 82, 82, 0.3); }
  .tag-should { color: #f0bc65; background: rgba(227, 160, 56, 0.14); border-color: rgba(227, 160, 56, 0.3); }
  .tag-nice { color: #7cc0f5; background: rgba(86, 168, 232, 0.14); border-color: rgba(86, 168, 232, 0.3); }
  .tag-praise { color: #73d698; background: rgba(78, 194, 122, 0.14); border-color: rgba(78, 194, 122, 0.3); }
  .note-text { margin: 0; white-space: pre-wrap; }
  .draw-meta { margin-top: 6px; font-size: 12px; color: #9ea5b1; }
  .replies { margin-top: 10px; padding-left: 12px; border-left: 2px solid rgba(255, 255, 255, 0.14); font-size: 13px; color: #cfd3da; }
  .replies:empty { display: none; }
  .reply { margin-top: 4px; white-space: pre-wrap; }
  .reply.is-editor-reply strong { color: #7ae5d7; }
  .note-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
  .btn-reply-toggle { appearance: none; border: 1px solid rgba(255, 255, 255, 0.1); background: transparent; color: #9ea5b1; font-size: 11.5px; padding: 2px 8px; border-radius: 3px; cursor: pointer; transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease; }
  .btn-reply-toggle:hover { color: #eeece6; border-color: rgba(255, 255, 255, 0.22); background: rgba(255, 255, 255, 0.04); }
  .reply-form { display: inline-flex; align-items: center; gap: 6px; flex: 1; min-width: 220px; max-width: 480px; }
  .reply-form[hidden] { display: none; }
  .reply-input { flex: 1; min-width: 0; background: #14161a; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 3px; color: #f2f0eb; font-size: 12.5px; padding: 4px 8px; outline: none; }
  .reply-input:focus { border-color: rgba(46, 184, 166, 0.6); }
  .btn-reply-add { appearance: none; border: 1px solid rgba(255, 255, 255, 0.16); background: #22262e; color: #eeece6; font-size: 12px; font-weight: 500; padding: 4px 10px; border-radius: 3px; cursor: pointer; }
  .btn-reply-add:hover { border-color: #2eb8a6; background: #282d36; }
  .note-media { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
  .note-media.is-single { grid-template-columns: 1fr; max-width: none; }
  .frame-fig { margin: 0; background: #0b0c0f; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; overflow: hidden; }
  .frame-fig img { display: block; width: 100%; height: auto; cursor: zoom-in; }
  .note-media.is-single .frame-fig img { max-height: 500px; width: auto; max-width: 100%; margin: 0 auto; object-fit: contain; }
  .frame-fig figcaption { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; font-size: 11.5px; color: #9ea5b1; background: #14161a; border-top: 1px solid rgba(255, 255, 255, 0.08); }
  .img-toggle { border: 1px solid rgba(255, 255, 255, 0.14); background: #22262e; color: #f2f0eb; border-radius: 3px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
  .img-toggle:hover { border-color: #2eb8a6; }
  .empty-filter-msg { padding: 24px; text-align: center; color: #8c93a0; background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; display: none; }
  .empty-filter-msg.is-visible { display: block; }
  .review-lightbox { position: fixed; inset: 0; z-index: 9999; background: rgba(7, 8, 10, 0.92); display: none; flex-direction: column; align-items: center; justify-content: center; padding: 24px; }
  .review-lightbox.is-open { display: flex; }
  .review-lightbox-bar { width: min(94vw, 1280px); display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; color: #cfd3da; font-size: 13px; font-family: "Cascadia Mono", Consolas, monospace; }
  .review-lightbox-close { appearance: none; border: 1px solid rgba(255, 255, 255, 0.2); background: #1a1d22; color: #f2f0eb; border-radius: 4px; padding: 4px 10px; font-size: 13px; cursor: pointer; }
  .review-lightbox-close:hover { border-color: #2eb8a6; }
  .review-lightbox img { max-width: 94vw; max-height: 84vh; width: auto; height: auto; object-fit: contain; border-radius: 4px; border: 1px solid rgba(255, 255, 255, 0.12); background: #0b0c0f; }
  @media print {
    :root { color-scheme: light; }
    body { background: #fff; color: #111; padding: 12px; }
    header.top { border-bottom-color: #ccc; }
    .review-toolbar, .review-lightbox, .img-toggle, .note-actions { display: none !important; }
    .note, .general, .frame-fig, .frame-fig figcaption { background: #fff; border-color: #ccc; color: #111; }
    .note.is-hidden { display: block; }
    .note.is-checked .note-head, .note.is-checked .note-text { opacity: 1; }
    .note.is-checked .note-text { color: #444; }
    .tc { background: transparent; border: none; padding: 0; color: #111; }
    .spec-strip, .subtitle code, .general h2, .replies, .reply, .draw-meta, .tag, .tag-primary { color: #111; }
    .tag, .spec-strip, .check-progress { background: #eee; border-color: #ccc; color: #111; }
    .meta, .subtitle, .frame-meta, .num { color: #555; }
  }
</style>
</head>
<body>
<main class="sheet">
  <header class="top">
    ${headerTitleHtml}
    <div class="meta">
      <span class="spec-strip">${specItems.map((s) => `<span class="spec-item">${escapeHtml(s)}</span>`).join('')}</span>
      <span>${escapeHtml(buildSummaryLine(notes, simple))}</span>
      <span>Exported ${escapeHtml(formatExportTimestampShort(exportedAt))}</span>
      ${notes.length ? `<span id="check-progress" class="check-progress" aria-live="polite">0 / ${notes.length} addressed</span>` : ''}
    </div>
  </header>
  ${
    notes.length
      ? `<div class="review-toolbar" role="region" aria-label="Review actions">
    <div class="filter-group" role="group" aria-label="Filter notes">
      <button class="filter-btn is-active" type="button" data-filter="all" aria-pressed="true">All (${notes.length})</button>
      <button class="filter-btn" type="button" data-filter="remaining" aria-pressed="false">Remaining</button>
      <button class="filter-btn" type="button" data-filter="addressed" aria-pressed="false">Addressed</button>
    </div>
    <div class="toolbar-right">
      <span class="triage-hint" title="Keyboard triage: J/K navigate, Space toggle addressed, Esc close">J/K · Space</span>
      <button id="btn-download-session" class="btn-download-json" type="button">Download updated session.json</button>
    </div>
  </div>`
      : ''
  }
  ${(general || '').trim() ? `<section class="general"><h2>Overall notes</h2><p>${escapeHtml(general.trim())}</p></section>` : ''}
  <section class="notes">${noteCardsHtml || '<p>No timestamped notes included.</p>'}</section>
  <div id="empty-filter-msg" class="empty-filter-msg">No notes match this filter.</div>
</main>
<div id="review-lightbox" class="review-lightbox" role="dialog" aria-modal="true" aria-label="Zoomed frame">
  <div class="review-lightbox-bar">
    <span id="review-lightbox-caption"></span>
    <button id="review-lightbox-close" class="review-lightbox-close" type="button" aria-label="Close zoomed frame">Close (Esc)</button>
  </div>
  <img id="review-lightbox-img" src="" alt="Zoomed video frame">
</div>
<script type="application/json" id="cutmark-session-data">${safeEmbeddedJson}</script>
<script>
(function () {
  var STORAGE_PREFIX = 'cutmark_review_checks_';
  var MAX_STORED_REVIEWS = 25;
  var STORAGE_KEY = ${safeJsonForScript(storageKey)};
  var UPDATED_FILENAME = ${safeJsonForScript(updatedSessionFilename)};
  var totalNotes = ${notes.length};
  var progressEl = document.getElementById('check-progress');
  var emptyFilterEl = document.getElementById('empty-filter-msg');
  var lightboxEl = document.getElementById('review-lightbox');
  var lightboxImg = document.getElementById('review-lightbox-img');
  var lightboxCaption = document.getElementById('review-lightbox-caption');
  var lightboxClose = document.getElementById('review-lightbox-close');
  var downloadBtn = document.getElementById('btn-download-session');
  var hasOwn = Object.prototype.hasOwnProperty;
  var checkedMap = Object.create(null);
  var repliesMap = Object.create(null);
  var activeFilter = 'all';
  var focusedNoteId = null;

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

  function loadState() {
    var loadedFromStorage = false;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          checkedMap = Object.create(null);
          repliesMap = Object.create(null);
          if (parsed.checks && typeof parsed.checks === 'object') {
            for (var ck in parsed.checks) {
              if (hasOwn.call(parsed.checks, ck) && parsed.checks[ck]) {
                checkedMap[ck] = true;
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
          } else {
            for (var k in parsed) {
              if (hasOwn.call(parsed, k) && parsed[k] === true) {
                checkedMap[k] = true;
              }
            }
          }
          loadedFromStorage = true;
        }
      }
    } catch (e) {}

    if (!loadedFromStorage) {
      var cards = document.querySelectorAll('.note');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].getAttribute('data-initial-status') === 'resolved') {
          var id = cards[i].getAttribute('data-note-id');
          if (id) checkedMap[id] = true;
        }
      }
    }
  }

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ checks: checkedMap, replies: repliesMap, updatedAt: Date.now() })
      );
      pruneOldStorageKeys();
    } catch (e) {}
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
      var strong = document.createElement('strong');
      strong.textContent = (item.author || 'Editor') + ':';
      div.appendChild(strong);
      div.appendChild(document.createTextNode(' ' + String(item.text)));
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

  function syncChecksUi() {
    var boxes = document.querySelectorAll('.note-check-input');
    var count = 0;
    var visibleCount = 0;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var id = box.getAttribute('data-note-id');
      var isDone = Boolean(id && hasOwn.call(checkedMap, id) && checkedMap[id]);
      box.checked = isDone;
      var card = box.closest('.note');
      if (card) {
        card.classList.toggle('is-checked', isDone);
        var hide =
          (activeFilter === 'remaining' && isDone) ||
          (activeFilter === 'addressed' && !isDone);
        card.classList.toggle('is-hidden', hide);
        if (hide && focusedNoteId === id) {
          card.classList.remove('is-focused');
          focusedNoteId = null;
        }
        if (!hide) visibleCount++;
      }
      if (isDone) count++;
    }
    if (progressEl) {
      progressEl.textContent = count + ' / ' + totalNotes + ' addressed';
    }
    if (emptyFilterEl) {
      emptyFilterEl.classList.toggle('is-visible', totalNotes > 0 && visibleCount === 0);
    }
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

  function openLightbox(src, caption) {
    if (!lightboxEl || !lightboxImg || !src) return;
    lightboxImg.src = src;
    if (lightboxCaption) lightboxCaption.textContent = caption || '';
    lightboxEl.classList.add('is-open');
  }

  function closeLightbox() {
    if (!lightboxEl) return;
    lightboxEl.classList.remove('is-open');
    if (lightboxImg) lightboxImg.src = '';
  }

  function downloadUpdatedSession() {
    var dataEl = document.getElementById('cutmark-session-data');
    if (!dataEl) return;
    try {
      var session = JSON.parse(dataEl.textContent || '{}');
      if (Array.isArray(session.notes)) {
        for (var i = 0; i < session.notes.length; i++) {
          var n = session.notes[i];
          var id = n && n.id ? String(n.id) : 'note_' + i;
          var isChecked = Boolean(hasOwn.call(checkedMap, id) && checkedMap[id]);
          n.status = isChecked ? 'resolved' : (n.status === 'skipped' ? 'skipped' : 'open');
          var editorReplies = hasOwn.call(repliesMap, id) && Array.isArray(repliesMap[id]) ? repliesMap[id] : [];
          if (editorReplies.length) {
            if (!Array.isArray(n.replies)) n.replies = [];
            for (var r = 0; r < editorReplies.length; r++) {
              n.replies.push({
                author: editorReplies[r].author || 'Editor',
                text: String(editorReplies[r].text || ''),
                createdAt: editorReplies[r].createdAt || new Date().toISOString()
              });
            }
          }
        }
      }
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

  loadState();
  renderAllEditorReplies();
  syncChecksUi();

  if (downloadBtn) {
    downloadBtn.addEventListener('click', downloadUpdatedSession);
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
    if (e.key === 'Escape') {
      if (lightboxEl && lightboxEl.classList.contains('is-open')) {
        closeLightbox();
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

    if (lightboxEl && lightboxEl.classList.contains('is-open')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    var tag = active && active.tagName ? active.tagName.toUpperCase() : '';
    var inEditable = Boolean(
      active && (active.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
    );
    if (inEditable) return;

    var key = e.key;
    if (key === 'j' || key === 'J' || key === 'k' || key === 'K') {
      var visible = getVisibleCards();
      if (!visible.length) return;
      e.preventDefault();
      var curIdx = -1;
      for (var i = 0; i < visible.length; i++) {
        if (visible[i].getAttribute('data-note-id') === focusedNoteId) {
          curIdx = i;
          break;
        }
      }
      var nextIdx;
      if (key === 'j' || key === 'J') {
        nextIdx = curIdx === -1 ? 0 : Math.min(visible.length - 1, curIdx + 1);
      } else {
        nextIdx = curIdx === -1 ? visible.length - 1 : Math.max(0, curIdx - 1);
      }
      setFocusedCard(visible[nextIdx], true);
      return;
    }

    if (key === ' ' && tag !== 'BUTTON' && tag !== 'A') {
      if (!focusedNoteId) return;
      var cards = getVisibleCards();
      for (var c = 0; c < cards.length; c++) {
        if (cards[c].getAttribute('data-note-id') === focusedNoteId) {
          e.preventDefault();
          var box = cards[c].querySelector('.note-check-input');
          if (box) {
            box.checked = !box.checked;
            if (box.checked) checkedMap[focusedNoteId] = true;
            else delete checkedMap[focusedNoteId];
            saveState();
            syncChecksUi();
          }
          break;
        }
      }
    }
  });

  document.addEventListener('change', function (e) {
    var box = e.target.closest('.note-check-input');
    if (!box) return;
    var id = box.getAttribute('data-note-id');
    if (!id) return;
    if (box.checked) checkedMap[id] = true;
    else delete checkedMap[id];
    var card = box.closest('.note');
    if (card) setFocusedCard(card, false);
    saveState();
    syncChecksUi();
  });

  document.addEventListener('submit', function (e) {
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
    repliesMap[id].push({
      author: 'Editor',
      text: text,
      createdAt: new Date().toISOString()
    });
    input.value = '';
    form.hidden = true;
    var card = form.closest('.note');
    var toggle = card && card.querySelector('.btn-reply-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    saveState();
    renderEditorRepliesForNote(id);
  });

  document.addEventListener('click', function (e) {
    var filterBtn = e.target.closest('.filter-btn');
    if (filterBtn) {
      setFilter(filterBtn.getAttribute('data-filter') || 'all');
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
      openLightbox(zoomImg.src, zoomImg.getAttribute('data-caption') || zoomImg.alt || '');
      return;
    }

    var tcBtn = e.target.closest('.tc');
    if (tcBtn) {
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
      return;
    }

    var btn = e.target.closest('.img-toggle');
    if (btn) {
      var fig = btn.closest('.frame-fig');
      var img = fig && fig.querySelector('img.main-img');
      var cap = fig && fig.querySelector('figcaption span');
      if (!img) return;
      var next = btn.dataset.showing === 'annotated' ? 'clean' : 'annotated';
      btn.dataset.showing = next;
      img.src = next === 'annotated' ? btn.dataset.annotated : btn.dataset.clean;
      btn.textContent = next === 'annotated' ? 'Show clean frame' : 'Show annotated frame';
      if (cap) cap.textContent = next === 'annotated' ? 'Annotated frame' : 'Clean frame';
      return;
    }

    var clickedCard = e.target.closest('.note');
    if (clickedCard && !e.target.closest('button, input, label, form')) {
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
    full: { shotMode: 'all', md: true, txt: true, html: true, json: true, edl: false, csv: false, xml: false },
    visual: { shotMode: 'drawn', md: true, txt: false, html: true, json: false, edl: false, csv: false, xml: false },
    brief: { shotMode: 'drawn', md: true, txt: false, html: false, json: true, edl: false, csv: false, xml: false },
  };

  const STANDARD_START_TCS = new Set(['00:00:00:00', '01:00:00:00', '00:59:50:00', '10:00:00:00']);

  function validateCustomStartTc(rawStr, fps) {
    if (typeof rawStr !== 'string') return { valid: false, normalized: '00:00:00:00' };
    const trimmed = rawStr.trim();
    const m = trimmed.match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})([:;])(\d{1,2})$/);
    if (!m) return { valid: false, normalized: '00:00:00:00' };
    const hrs = parseInt(m[1], 10);
    const mins = parseInt(m[2], 10);
    const secs = parseInt(m[3], 10);
    const sep = m[4];
    const frames = parseInt(m[5], 10);
    const dfInfo = getDropFrameInfo(fps);
    if (hrs < 0 || hrs > 23 || mins < 0 || mins > 59 || secs < 0 || secs > 59) {
      return { valid: false, normalized: '00:00:00:00' };
    }
    if (frames < 0 || frames >= dfInfo.nominalFps) {
      return { valid: false, normalized: '00:00:00:00' };
    }
    const pad2 = (n) => String(n).padStart(2, '0');
    const safeSep = sep === ';' && dfInfo.supported ? ';' : ':';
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
      this.onExportComplete = opts.onExportComplete || null;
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

    _syncStartTcUi(rawTc) {
      const tc = typeof rawTc === 'string' && rawTc.trim() ? rawTc.trim() : '00:00:00:00';
      if (!this.el.startTcSelect) return;
      const hasPresetOption = this._selectHasOption(this.el.startTcSelect, tc);
      const hasCustomOption = this._selectHasOption(this.el.startTcSelect, 'custom');
      if (hasPresetOption && tc !== 'custom') {
        this.el.startTcSelect.value = tc;
        if (this.el.startTcCustomInput) {
          this.el.startTcCustomInput.classList.add('hidden');
          this.el.startTcCustomInput.classList.remove('is-invalid');
        }
      } else if (hasCustomOption) {
        this.el.startTcSelect.value = 'custom';
        if (this.el.startTcCustomInput) {
          this.el.startTcCustomInput.value = tc === 'custom' ? '00:00:00:00' : tc;
          this.el.startTcCustomInput.classList.remove('hidden');
          this.el.startTcCustomInput.classList.remove('is-invalid');
        }
      } else if (STANDARD_START_TCS.has(tc)) {
        this.el.startTcSelect.value = tc;
      } else {
        this.el.startTcSelect.value = '00:00:00:00';
      }
    }

    _syncDropFrameUi(fps, preferredDropFrame) {
      const dfInfo = getDropFrameInfo(fps);
      const chk = this.el.chkDropFrame;
      const wrap = this.el.dropFrameWrap;
      if (dfInfo.supported) {
        if (chk) {
          chk.disabled = false;
          chk.title = 'Use SMPTE 12M drop-frame timecode (;)';
          if (typeof preferredDropFrame === 'boolean') {
            chk.checked = preferredDropFrame;
          } else {
            // Auto-default to Drop-Frame on 29.97 / 59.94 when not explicitly set
            chk.checked = true;
          }
        }
        if (wrap) {
          wrap.classList.remove('is-disabled');
          wrap.title = 'Use SMPTE 12M drop-frame timecode (;)';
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
      }
    }

    _getEffectiveTimecodeSettings(fps) {
      const dfInfo = getDropFrameInfo(fps);
      let startTc = '00:00:00:00';
      let customValid = true;
      if (this.el.startTcSelect) {
        const selVal = String(this.el.startTcSelect.value || '00:00:00:00');
        if (selVal === 'custom' && this.el.startTcCustomInput) {
          const check = validateCustomStartTc(this.el.startTcCustomInput.value, fps);
          customValid = check.valid;
          startTc = check.valid ? check.normalized : '00:00:00:00';
          this.el.startTcCustomInput.classList.toggle('is-invalid', !check.valid);
          if (typeof this.el.startTcCustomInput.setCustomValidity === 'function') {
            this.el.startTcCustomInput.setCustomValidity(
              check.valid ? '' : `Enter valid timecode HH:MM:SS:FF (frames 00-${String(dfInfo.nominalFps - 1).padStart(2, '0')})`,
            );
          }
        } else {
          startTc = selVal;
          if (this.el.startTcCustomInput) {
            this.el.startTcCustomInput.classList.remove('is-invalid');
            if (typeof this.el.startTcCustomInput.setCustomValidity === 'function') {
              this.el.startTcCustomInput.setCustomValidity('');
            }
          }
        }
      }
      const dropFrame =
        dfInfo.supported &&
        (Boolean(this.el.chkDropFrame && !this.el.chkDropFrame.disabled && this.el.chkDropFrame.checked) ||
          startTc.includes(';'));
      const startTcFrames = parseStartTcToFrames(startTc, fps, dropFrame);
      return { startTc, dropFrame, startTcFrames, startTcOffsetFrames: startTcFrames, customValid };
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

    open() {
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;

      const notes = ctx.notes || [];
      const openNotes = notes.filter((n) => n.status === 'open');
      const hasResolvedOrSkipped = notes.some((n) => n.status !== 'open');

      this.el.allCount.textContent = String(notes.length);
      this.el.openCount.textContent = String(openNotes.length);

      // Hide scope switcher in Easy Mode or whenever all notes are open
      const hideScope = ctx.uiMode === 'easy' || !hasResolvedOrSkipped;
      if (this.el.scopeBlock) {
        this.el.scopeBlock.classList.toggle('hidden', hideScope);
      }
      if (hideScope && this.el.scopeRadios) {
        for (const r of this.el.scopeRadios) {
          r.checked = r.value === 'all';
        }
      }

      const savedPrefs =
        (ctx.exportPrefs && typeof ctx.exportPrefs === 'object' ? ctx.exportPrefs : null) ||
        (typeof loadGlobalPrefs === 'function' ? loadGlobalPrefs().exportPrefs : null);
      if (savedPrefs) {
        this._applyExportPrefs(savedPrefs);
      } else {
        this._syncPresetRadios();
      }

      const fps = ctx.meta.fps || 30;
      const preferredStartTc =
        (typeof ctx.startTc === 'string' && ctx.startTc.trim() ? ctx.startTc.trim() : null) ||
        (savedPrefs && typeof savedPrefs.startTc === 'string' && savedPrefs.startTc.trim() ? savedPrefs.startTc.trim() : '00:00:00:00');
      this._syncStartTcUi(preferredStartTc);

      const preferredDropFrame =
        typeof ctx.dropFrame === 'boolean'
          ? ctx.dropFrame
          : savedPrefs && typeof savedPrefs.dropFrame === 'boolean'
            ? savedPrefs.dropFrame
            : undefined;
      this._syncDropFrameUi(fps, preferredDropFrame);

      this.el.roundTitle.value = ctx.roundTitle || '';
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
          cur.xml === cfg.xml;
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
      if (this.el.customBadge) {
        this.el.customBadge.classList.toggle('hidden', matchedPreset !== null);
      }
    }

    _applyPreset(presetId) {
      const cfg = EXPORT_PRESETS[presetId];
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
      const filtered = scope === 'open' ? ctx.notes.filter((n) => n.status === 'open') : ctx.notes;
      return sortNotesForExport(filtered);
    }

    _countPlannedFiles(chosen) {
      const shotMode = this._selectedScreenshotMode();
      let frames = 0;
      for (const n of chosen) {
        const hasStrokes = Array.isArray(n.strokes) && n.strokes.length > 0;
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        if (shotMode === 'all') {
          frames += 1 + (hasStrokes ? 1 : 0) + (isRange ? 1 : 0);
        } else if (shotMode === 'drawn' && hasStrokes) {
          frames += 2;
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
      if (this.el.btnDirectCsv) this.el.btnDirectCsv.disabled = disabled;
    }

    _updateBreakdown() {
      const ctx = this.onGetExportContext();
      if (!ctx) return;
      const chosen = this._getChosenNotes(ctx);
      const simple = usesSimpleBreakdown(chosen, ctx.uiMode);
      const drawnCount = chosen.filter((n) => Array.isArray(n.strokes) && n.strokes.length > 0).length;
      const planned = this._countPlannedFiles(chosen);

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
      if (this.el.btnCopyMd) {
        this.el.btnCopyMd.disabled = chosen.length === 0 && !(ctx.general || '').trim();
      }
      this._setDirectButtonsDisabled(this._exporting || chosen.length === 0);
    }

    async _copyMarkdown() {
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;
      const roundTitle = this.el.roundTitle.value.trim();
      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);
      const chosen = this._getChosenNotes(ctx);
      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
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
      const roundTitle = this.el.roundTitle ? this.el.roundTitle.value.trim() : '';
      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
      let content = '';
      let filename = '';
      let mime = 'text/plain;charset=utf-8';
      if (kind === 'edl') {
        content = buildEdlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = 'markers.edl';
      } else if (kind === 'xml') {
        content = buildXmlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = 'markers.xml';
        mime = 'application/xml;charset=utf-8';
      } else if (kind === 'csv') {
        content = buildCsvMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode, tcOpts);
        filename = 'markers.csv';
        mime = 'text/csv;charset=utf-8';
      } else {
        return;
      }

      triggerDownload(new Blob([content], { type: mime }), filename);
      if (this.el.copyStatus) {
        this.el.copyStatus.textContent = `Downloaded ${filename}`;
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
      const planned = this._countPlannedFiles(chosen);
      if (planned.total === 0) {
        this.el.error.textContent = 'Select at least one report file or screenshot option.';
        this.el.error.classList.remove('hidden');
        return;
      }

      const fps = ctx.meta.fps || 30;
      const tcOpts = this._getEffectiveTimecodeSettings(fps);
      if (!tcOpts.customValid) {
        this.el.error.textContent = 'Enter a valid custom start timecode (HH:MM:SS:FF).';
        this.el.error.classList.remove('hidden');
        return;
      }

      this._exporting = true;
      this._cancelRequested = false;
      this._abortController = typeof AbortController === 'function' ? new AbortController() : null;
      const signal = this._abortController ? this._abortController.signal : null;

      this.el.error.classList.add('hidden');
      this.el.btnConfirm.disabled = true;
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
        const captureJobs = [];
        chosen.forEach((n, idx) => {
          const hasStrokes = Array.isArray(n.strokes) && n.strokes.length > 0;
          const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
          const wantClean = shotMode === 'all' || (shotMode === 'drawn' && hasStrokes);
          const wantAnnotated = shotMode !== 'none' && hasStrokes;
          const wantEnd = shotMode === 'all' && isRange;
          if (wantClean || wantAnnotated || wantEnd) {
            captureJobs.push({ note: n, idx, wantClean, wantAnnotated, wantEnd });
          }
        });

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

                  const files = { clean: null, annotated: null, end: null };
                  const seekOk = await grabber.seekToFrame(n.frame);
                  if (isAborted()) return;

                  if (seekOk) {
                    let drewVideo = false;
                    if (job.wantClean) {
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, null, {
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
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, n.strokes, {
                        canvas: exportCanvas,
                        maxEdge,
                        quality: 0.92,
                        skipVideoDraw: drewVideo,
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
                      const endSlug = formatTimecodeFilename(n.endFrame, fps);
                      const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, null, {
                        canvas: exportCanvas,
                        maxEdge,
                        quality: 0.9,
                      });
                      if (isAborted()) return;
                      if (bytes) {
                        const path = `frames/${num}_${endSlug}_end.jpg`;
                        zip.addFile(path, bytes);
                        files.end = path;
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
      if (this.el.btnCustomizeToggle && this.el.customizeBody) {
        this.el.btnCustomizeToggle.addEventListener('click', () => {
          const hidden = this.el.customizeBody.classList.toggle('hidden');
          this.el.btnCustomizeToggle.setAttribute('aria-expanded', String(!hidden));
        });
      }
      if (this.el.chkMarkdown) this.el.chkMarkdown.addEventListener('change', refreshCustomOption);
      if (this.el.chkText) this.el.chkText.addEventListener('change', refreshCustomOption);
      if (this.el.chkHtml) this.el.chkHtml.addEventListener('change', refreshCustomOption);
      if (this.el.chkJson) this.el.chkJson.addEventListener('change', refreshCustomOption);
      if (this.el.chkEdl) this.el.chkEdl.addEventListener('change', refreshCustomOption);
      if (this.el.chkCsv) this.el.chkCsv.addEventListener('change', refreshCustomOption);
      if (this.el.chkXml) this.el.chkXml.addEventListener('change', refreshCustomOption);
      if (this.el.chkFullRes) this.el.chkFullRes.addEventListener('change', refreshCustomOption);
      if (this.el.startTcSelect) this.el.startTcSelect.addEventListener('change', refreshTimecodeOption);
      if (this.el.startTcCustomInput) {
        this.el.startTcCustomInput.addEventListener('change', refreshTimecodeOption);
        this.el.startTcCustomInput.addEventListener('input', refreshTimecodeOption);
      }
      if (this.el.chkDropFrame) this.el.chkDropFrame.addEventListener('change', refreshTimecodeOption);

      if (this.el.btnDirectEdl) {
        this.el.btnDirectEdl.addEventListener('click', () => this._downloadDirectMarker('edl'));
      }
      if (this.el.btnDirectXml) {
        this.el.btnDirectXml.addEventListener('click', () => this._downloadDirectMarker('xml'));
      }
      if (this.el.btnDirectCsv) {
        this.el.btnDirectCsv.addEventListener('click', () => this._downloadDirectMarker('csv'));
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
  Cutmark.buildMarkdownReport = buildMarkdownReport;
  Cutmark.buildPlainTextReport = buildPlainTextReport;
  Cutmark.buildVisualHtmlReport = buildVisualHtmlReport;
  Cutmark.buildSessionExportPayload = buildSessionExportPayload;
  Cutmark.buildEdlMarkers = buildEdlMarkers;
  Cutmark.buildXmlMarkers = buildXmlMarkers;
  Cutmark.buildCsvMarkers = buildCsvMarkers;
  Cutmark.formatSmpteTimecode = formatSmpteTimecode;
  Cutmark.parseStartTcToFrames = parseStartTcToFrames;
  Cutmark.estimateExportZipBytes = estimateExportZipBytes;
  Cutmark.summarizeDrawing = summarizeDrawing;
  Cutmark.usesSimpleBreakdown = usesSimpleBreakdown;
  Cutmark.triggerDownload = triggerDownload;
})(window);
