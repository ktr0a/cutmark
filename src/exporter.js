/* Cutmark — offline ZIP review package exporter, NLE markers (EDL/CSV), Copy Markdown, and interactive review.html */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const {
    formatTimecode,
    formatTimecodeFilename,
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
    copyTextToClipboard,
  } = Cutmark.utils;

  async function withFrameGrabber(blobUrl, fps, duration, callback) {
    if (!blobUrl) return callback(null);
    const vid = document.createElement('video');
    vid.muted = true;
    vid.preload = 'auto';
    vid.playsInline = true;
    vid.src = blobUrl;

    await new Promise((resolve, reject) => {
      const ok = () => {
        cleanup();
        resolve();
      };
      const fail = () => {
        cleanup();
        reject(new Error('Could not initialize frame capture for export'));
      };
      const cleanup = () => {
        vid.removeEventListener('loadeddata', ok);
        vid.removeEventListener('error', fail);
      };
      vid.addEventListener('loadeddata', ok);
      vid.addEventListener('error', fail);
      vid.load();
    });

    const attemptSeek = (targetTime) =>
      new Promise((resolve) => {
        if (!vid.seeking && Math.abs(vid.currentTime - targetTime) < 0.002 && vid.readyState >= 2) {
          resolve(true);
          return;
        }
        let done = false;
        const finish = (timedOut) => {
          if (done) return;
          done = true;
          vid.removeEventListener('seeked', onSeeked);
          clearTimeout(timer);
          resolve(!timedOut && !vid.seeking && Math.abs(vid.currentTime - targetTime) < 0.5);
        };
        const onSeeked = () => finish(false);
        const timer = setTimeout(() => finish(true), 8000);
        vid.addEventListener('seeked', onSeeked);
        vid.currentTime = targetTime;
      });

    const seekToFrame = async (frame) => {
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration || 0;
      const maxTime = Math.max(0, dur - 0.001);
      const targetTime = clamp((Math.max(0, frame) + 0.5) / fps, 0, maxTime);

      let ok = await attemptSeek(targetTime);
      if (!ok) {
        const nudge = targetTime + 0.002 <= maxTime ? targetTime + 0.002 : Math.max(0, targetTime - 0.002);
        ok = await attemptSeek(nudge);
        if (!ok) {
          ok = !vid.seeking && Math.abs(vid.currentTime - targetTime) < 0.5;
        }
      }
      return ok;
    };

    try {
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
    const base = `${strokes.length} ${strokes.length === 1 ? 'mark' : 'marks'}`;
    return labels.length ? `${base} (labels: ${labels.join(', ')})` : base;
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

  function formatSmpteTimecode(frame, fps) {
    const fpsInt = Math.max(1, Math.round(fps || 30));
    const f = Math.max(0, Math.round(frame || 0));
    const totalSec = Math.floor(f / fpsInt);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const remFrames = f % fpsInt;
    return (
      String(hrs).padStart(2, '0') +
      ':' +
      String(mins).padStart(2, '0') +
      ':' +
      String(secs).padStart(2, '0') +
      ':' +
      String(remFrames).padStart(2, '0')
    );
  }

  function noteMarkerColor(note, simple) {
    if (simple) {
      return noteEasyKind(note) === 'praise'
        ? { resolve: 'ResolveColorGreen', name: 'Green' }
        : { resolve: 'ResolveColorYellow', name: 'Yellow' };
    }
    switch (note && note.priority) {
      case 'must':
        return { resolve: 'ResolveColorRed', name: 'Red' };
      case 'nice':
        return { resolve: 'ResolveColorBlue', name: 'Blue' };
      case 'praise':
        return { resolve: 'ResolveColorGreen', name: 'Green' };
      case 'should':
      default:
        return { resolve: 'ResolveColorYellow', name: 'Yellow' };
    }
  }

  function csvEscape(val) {
    const str = String(val ?? '');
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
  function buildEdlMarkers(meta, notes, roundTitle, uiMode) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
    const sorted = sortNotesForExport(notes || []);
    const simple = usesSimpleBreakdown(sorted, uiMode);
    const padWidth = Math.max(2, String(sorted.length).length);

    const clipName = sanitizeLine(safeMeta.videoName || 'Untitled video') || 'Untitled video';
    const cleanRound = sanitizeLine(roundTitle || '');
    const title = cleanRound ? `${clipName} - ${cleanRound}` : clipName;

    const lines = [];
    lines.push(`TITLE: ${title}`);
    lines.push('FCM: NON-DROP FRAME');
    lines.push('');

    sorted.forEach((n, idx) => {
      const eventNum = String(idx + 1).padStart(3, '0');
      const num = String(idx + 1).padStart(padWidth, '0');
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      const startFrame = Math.max(0, Math.round(n.frame || 0));
      const durationFrames = isRange ? Math.max(1, Math.round(n.endFrame) - startFrame + 1) : 1;
      const outFrame = startFrame + durationFrames;

      const inTc = formatSmpteTimecode(startFrame, fps);
      const outTc = formatSmpteTimecode(outFrame, fps);
      const color = noteMarkerColor(n, simple);
      const primaryLabel = simple
        ? noteEasyKind(n) === 'praise'
          ? 'Praise'
          : 'Change'
        : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;

      const markerName = sanitizeLine(`#${num} ${primaryLabel}`).replace(/\|/g, '/');
      const drawSummary = summarizeDrawing(n.strokes, sanitizeLine);
      const baseText = sanitizeLine(n.text || '(drawing only)').replace(/\|/g, '/');
      const drawSuffix = drawSummary ? ` [${sanitizeLine(drawSummary).replace(/\|/g, '/')}]` : '';
      const commentBody = `${baseText}${drawSuffix}`;

      lines.push(`${eventNum}  001      V     C        ${inTc} ${outTc} ${inTc} ${outTc}`);
      lines.push(`* FROM CLIP NAME: ${clipName}`);
      lines.push(`${commentBody} |C:${color.resolve}|M:${markerName}|D:${durationFrames}`);
      lines.push('');
    });

    return lines.join('\n');
  }

  /**
   * DaVinci Resolve / Premiere compatible CSV markers with RFC-4180 escaping.
   */
  function buildCsvMarkers(meta, notes, roundTitle, uiMode) {
    const safeMeta = meta || {};
    const fps = safeMeta.fps || 30;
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
      const durationFrames = isRange ? Math.max(1, Math.round(n.endFrame) - startFrame + 1) : 1;
      const outFrame = startFrame + durationFrames;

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
        formatSmpteTimecode(startFrame, fps),
        formatSmpteTimecode(outFrame, fps),
        formatSmpteTimecode(durationFrames, fps),
        'Comment',
        color.name,
        catLabel,
        statusLabel,
      ];
      rows.push(row.map(csvEscape).join(','));
    });

    return rows.join('\r\n');
  }

  function buildMarkdownReport(meta, notes, general, roundTitle, frameManifest, uiMode) {
    const fps = meta.fps || 30;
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
      const startTc = formatTimecode(n.frame, fps);
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame})`;
      if (isRange) {
        const endTc = formatTimecode(n.endFrame, fps);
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

  function buildPlainTextReport(meta, notes, general, roundTitle, frameManifest, uiMode) {
    const fps = meta.fps || 30;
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
      const startTc = formatTimecode(n.frame, fps);
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame})`;
      if (isRange) {
        const endTc = formatTimecode(n.endFrame, fps);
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

  /**
   * Self-contained printable visual summary HTML sheet bundled inside the ZIP,
   * with interactive check-off persistence, clickable timecode copy, and clean/annotated toggle.
   */
  function buildVisualHtmlReport(meta, notes, general, roundTitle, frameManifest, uiMode, exportedAtIso) {
    const fps = meta.fps || 30;
    const simple = usesSimpleBreakdown(notes, uiMode);
    const padWidth = Math.max(2, String(notes.length).length);
    const heading = roundTitle ? `${meta.videoName} — ${roundTitle}` : meta.videoName;
    const exportedAt = exportedAtIso || new Date().toISOString();
    const storageKey = `cutmark_review_checks_${hashString32(`${meta.videoName || ''}|${exportedAt}`)}`;

    const noteCardsHtml = notes
      .map((n, idx) => {
        const num = String(idx + 1).padStart(padWidth, '0');
        const noteKey = n.id || `note_${idx}`;
        const startTc = formatTimecode(n.frame, fps);
        const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
        const tcDisplay = isRange
          ? `${startTc}–${formatTimecode(n.endFrame, fps)}`
          : startTc;
        const frameMeta = isRange
          ? `Frames #${n.frame}–#${n.endFrame} (${((n.endFrame - n.frame + 1) / fps).toFixed(2)}s)`
          : `Frame #${n.frame}`;

        const badgeColor =
          simple
            ? noteEasyKind(n) === 'praise'
              ? '#4ec27a'
              : '#e3a038'
            : (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).color;

        const tagsHtml = formatNoteBadgeText(n, simple)
          .map((t, i) => `<span class="tag ${i === 0 ? 'tag-primary' : ''}">${escapeHtml(t)}</span>`)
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
            ? `<figure class="frame-fig"><img src="${escapeHtml(files.end)}" alt="Range end frame"><figcaption>Range end (${escapeHtml(formatTimecode(n.endFrame, fps))})</figcaption></figure>`
            : '';
          mediaHtml = `<div class="note-media${files.end ? '' : ' is-single'}">
            <figure class="frame-fig">
              <img class="main-img" src="${escapeHtml(primaryImg)}" alt="Frame at ${escapeHtml(startTc)}">
              <figcaption><span>${files.annotated ? 'Annotated frame' : 'Clean frame'}</span>${toggleBtn}</figcaption>
            </figure>
            ${endImgHtml}
          </div>`;
        }

        const drawSummary = summarizeDrawing(n.strokes);
        const drawMetaHtml = drawSummary
          ? `<div class="draw-meta">Drawing: ${escapeHtml(drawSummary)}</div>`
          : '';

        const repliesHtml =
          Array.isArray(n.replies) && n.replies.length
            ? `<div class="replies">${n.replies
                .map((r) => `<div class="reply"><strong>${escapeHtml(r.author || 'Reply')}:</strong> ${escapeHtml(r.text)}</div>`)
                .join('')}</div>`
            : '';

        return `<article class="note" data-note-id="${escapeHtml(noteKey)}" style="border-left-color:${badgeColor}">
          <header class="note-head">
            <label class="note-check" title="Mark as addressed"><input class="note-check-input" type="checkbox" data-note-id="${escapeHtml(noteKey)}" aria-label="Mark note #${num} as addressed"></label>
            <span class="num">#${num}</span>
            <button class="tc" type="button" data-tc="${escapeHtml(tcDisplay)}" title="Click to copy timecode">${escapeHtml(tcDisplay)}</button>
            <span class="frame-meta">${escapeHtml(frameMeta)}</span>
            <div class="tags">${tagsHtml}</div>
          </header>
          <p class="note-text">${escapeHtml(n.text || '(drawing only)')}</p>
          ${drawMetaHtml}
          ${repliesHtml}
          ${mediaHtml}
        </article>`;
      })
      .join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Review — ${escapeHtml(heading)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 24px 64px; background: #14161a; color: #f2f0eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; font-size: 14px; line-height: 1.5; }
  .sheet { max-width: 920px; margin: 0 auto; }
  header.top { padding-bottom: 18px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); margin-bottom: 24px; }
  h1 { margin: 0 0 10px; font-family: "Bahnschrift", "DIN Alternate", system-ui, sans-serif; font-size: 24px; font-weight: 600; letter-spacing: -0.01em; }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; font-size: 12.5px; color: #9ea5b1; }
  .meta code { font-family: "Cascadia Mono", Consolas, monospace; color: #f2f0eb; }
  .check-progress { margin-left: auto; font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #2eb8a6; background: rgba(46, 184, 166, 0.12); border: 1px solid rgba(46, 184, 166, 0.28); padding: 2px 9px; border-radius: 999px; }
  .general { background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-left: 3px solid #2eb8a6; padding: 14px 16px; border-radius: 4px; margin-bottom: 24px; }
  .general h2 { margin: 0 0 6px; font-size: 13px; color: #9ea5b1; font-weight: 600; }
  .general p { margin: 0; white-space: pre-wrap; }
  .note { background: #1a1d22; border: 1px solid rgba(255, 255, 255, 0.08); border-left: 3px solid #e3a038; border-radius: 4px; padding: 14px 16px; margin-bottom: 16px; break-inside: avoid; transition: opacity 0.15s ease; }
  .note.is-checked { opacity: 0.6; }
  .note.is-checked .note-text { text-decoration: line-through; color: #9ea5b1; }
  .note-head { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 8px; }
  .note-check { display: inline-flex; align-items: center; cursor: pointer; }
  .note-check-input { width: 15px; height: 15px; margin: 0; accent-color: #2eb8a6; cursor: pointer; }
  .num { font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #6f7785; }
  .tc { font-family: "Cascadia Mono", Consolas, monospace; font-size: 13.5px; font-weight: 600; color: #f2f0eb; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 3px; padding: 1px 7px; cursor: pointer; line-height: 1.4; transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease; }
  .tc:hover { border-color: rgba(46, 184, 166, 0.55); background: rgba(46, 184, 166, 0.1); }
  .tc.is-copied { border-color: #2eb8a6; background: rgba(46, 184, 166, 0.18); color: #7ae5d7; }
  .frame-meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 11.5px; color: #8c93a0; }
  .tags { margin-left: auto; display: inline-flex; gap: 6px; }
  .tag { font-size: 11.5px; padding: 1px 7px; border-radius: 2px; background: rgba(255, 255, 255, 0.06); color: #c4c9d1; }
  .tag-primary { font-weight: 600; color: #f2f0eb; }
  .note-text { margin: 0; white-space: pre-wrap; }
  .draw-meta { margin-top: 6px; font-size: 12px; color: #9ea5b1; }
  .replies { margin-top: 10px; padding-left: 12px; border-left: 2px solid rgba(255, 255, 255, 0.14); font-size: 13px; color: #cfd3da; }
  .reply { margin-top: 4px; white-space: pre-wrap; }
  .note-media { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
  .note-media.is-single { max-width: 640px; }
  .frame-fig { margin: 0; background: #0e1013; border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 4px; overflow: hidden; }
  .frame-fig img { display: block; width: 100%; height: auto; }
  .frame-fig figcaption { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; font-size: 11.5px; color: #9ea5b1; background: #14161a; border-top: 1px solid rgba(255, 255, 255, 0.08); }
  .img-toggle { border: 1px solid rgba(255, 255, 255, 0.14); background: #22262e; color: #f2f0eb; border-radius: 3px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
  .img-toggle:hover { border-color: #2eb8a6; }
  @media print {
    :root { color-scheme: light; }
    body { background: #fff; color: #111; padding: 12px; }
    header.top { border-bottom-color: #ccc; }
    .note, .general, .frame-fig, .frame-fig figcaption { background: #fff; border-color: #ccc; color: #111; }
    .note.is-checked { opacity: 1; }
    .note.is-checked .note-text { color: #444; }
    .tc { background: transparent; border: none; padding: 0; color: #111; }
    .meta code, .general h2, .replies, .reply, .draw-meta, .tag, .tag-primary { color: #111; }
    .tag { background: #eee; border: 1px solid #ccc; }
    .check-progress { color: #111; background: #eee; border-color: #ccc; }
    .meta, .frame-meta, .num { color: #555; }
    .img-toggle { display: none; }
  }
</style>
</head>
<body>
<main class="sheet">
  <header class="top">
    <h1>${escapeHtml(heading)}</h1>
    <div class="meta">
      <span>File: <code>${escapeHtml(meta.videoName)}</code></span>
      ${meta.width && meta.height ? `<span>${meta.width}×${meta.height}, ${escapeHtml(formatFps(fps))} fps, ${escapeHtml(formatDuration(meta.duration))}</span>` : ''}
      <span>${escapeHtml(buildSummaryLine(notes, simple))}</span>
      <span>Exported ${escapeHtml(new Date(exportedAt).toLocaleString())}</span>
      ${notes.length ? `<span id="check-progress" class="check-progress" aria-live="polite">0 / ${notes.length} addressed</span>` : ''}
    </div>
  </header>
  ${(general || '').trim() ? `<section class="general"><h2>Overall notes</h2><p>${escapeHtml(general.trim())}</p></section>` : ''}
  <section class="notes">${noteCardsHtml || '<p>No timestamped notes included.</p>'}</section>
</main>
<script>
(function () {
  var STORAGE_KEY = ${JSON.stringify(storageKey)};
  var totalNotes = ${notes.length};
  var progressEl = document.getElementById('check-progress');
  var checkedMap = {};

  function loadChecked() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') checkedMap = parsed;
      }
    } catch (e) {}
  }

  function saveChecked() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(checkedMap));
    } catch (e) {}
  }

  function syncChecksUi() {
    var boxes = document.querySelectorAll('.note-check-input');
    var count = 0;
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var id = box.getAttribute('data-note-id');
      var isDone = Boolean(checkedMap[id]);
      box.checked = isDone;
      var card = box.closest('.note');
      if (card) card.classList.toggle('is-checked', isDone);
      if (isDone) count++;
    }
    if (progressEl) {
      progressEl.textContent = count + ' / ' + totalNotes + ' addressed';
    }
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

  loadChecked();
  syncChecksUi();

  document.addEventListener('change', function (e) {
    var box = e.target.closest('.note-check-input');
    if (!box) return;
    var id = box.getAttribute('data-note-id');
    if (box.checked) checkedMap[id] = true;
    else delete checkedMap[id];
    saveChecked();
    syncChecksUi();
  });

  document.addEventListener('click', function (e) {
    var tcBtn = e.target.closest('.tc');
    if (tcBtn) {
      var tc = tcBtn.getAttribute('data-tc') || tcBtn.textContent;
      copyText(tc).then(function (ok) {
        if (!ok) return;
        if (tcBtn._copyTimer) clearTimeout(tcBtn._copyTimer);
        tcBtn.textContent = 'Copied';
        tcBtn.classList.add('is-copied');
        tcBtn._copyTimer = setTimeout(function () {
          tcBtn.textContent = tc;
          tcBtn.classList.remove('is-copied');
          tcBtn._copyTimer = null;
        }, 1200);
      });
      return;
    }

    var btn = e.target.closest('.img-toggle');
    if (!btn) return;
    var fig = btn.closest('.frame-fig');
    var img = fig && fig.querySelector('img.main-img');
    var cap = fig && fig.querySelector('figcaption span');
    if (!img) return;
    var next = btn.dataset.showing === 'annotated' ? 'clean' : 'annotated';
    btn.dataset.showing = next;
    img.src = next === 'annotated' ? btn.dataset.annotated : btn.dataset.clean;
    btn.textContent = next === 'annotated' ? 'Show clean frame' : 'Show annotated frame';
    if (cap) cap.textContent = next === 'annotated' ? 'Annotated frame' : 'Clean frame';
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
    full: { shotMode: 'all', md: true, txt: true, html: true, json: true, edl: false, csv: false },
    visual: { shotMode: 'drawn', md: true, txt: false, html: true, json: false, edl: false, csv: false },
    brief: { shotMode: 'drawn', md: true, txt: false, html: false, json: true, edl: false, csv: false },
  };

  class ExportDialog {
    constructor(opts) {
      this.el = opts.elements;
      this.onGetExportContext = opts.onGetExportContext;
      this.onClose = opts.onClose || (() => {});
      this._exporting = false;
      this._cancelRequested = false;
      this._bindEvents();
    }

    isOpen() {
      return !this.el.backdrop.classList.contains('hidden');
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
      return { frames, reports, total: frames + reports };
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
        this.el.packageSummary.textContent =
          planned.total === 0
            ? 'Select at least one file or screenshot option.'
            : `ZIP will include ${planned.reports} report${planned.reports === 1 ? '' : 's'} and ${planned.frames} frame JPEG${planned.frames === 1 ? '' : 's'}.`;
      }

      this.el.btnConfirm.disabled = !hasAnythingToExport;
      if (this.el.btnCopyMd) {
        this.el.btnCopyMd.disabled = chosen.length === 0 && !(ctx.general || '').trim();
      }
    }

    async _copyMarkdown() {
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;
      const roundTitle = this.el.roundTitle.value.trim();
      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);
      const chosen = this._getChosenNotes(ctx);
      const md = buildMarkdownReport(ctx.meta, chosen, ctx.general, roundTitle, null, ctx.uiMode);
      const ok = await copyTextToClipboard(md);
      if (this.el.copyStatus) {
        this.el.copyStatus.textContent = ok ? 'Markdown copied to clipboard.' : 'Clipboard access blocked.';
      }
    }

    _resetAfterCancel() {
      this._exporting = false;
      this._cancelRequested = false;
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

      this._exporting = true;
      this._cancelRequested = false;
      this.el.error.classList.add('hidden');
      this.el.btnConfirm.disabled = true;
      this.el.btnCancel.disabled = false;
      this.el.btnClose.disabled = true;
      if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = true;
      this.el.progressWrap.classList.remove('hidden');

      const shotMode = this._selectedScreenshotMode();
      const includeMd = Boolean(this.el.chkMarkdown && this.el.chkMarkdown.checked);
      const includeTxt = Boolean(this.el.chkText && this.el.chkText.checked);
      const includeHtml = Boolean(this.el.chkHtml && this.el.chkHtml.checked);
      const includeJson = Boolean(this.el.chkJson && this.el.chkJson.checked);
      const includeEdl = Boolean(this.el.chkEdl && this.el.chkEdl.checked);
      const includeCsv = Boolean(this.el.chkCsv && this.el.chkCsv.checked);
      const fullRes = Boolean(this.el.chkFullRes && this.el.chkFullRes.checked);
      const maxEdge = fullRes ? 0 : 1920;
      const roundTitle = this.el.roundTitle.value.trim();

      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const fps = ctx.meta.fps || 30;
      const padWidth = Math.max(2, String(chosen.length).length);
      const zip = new Cutmark.ZipBuilder();
      const frameManifest = new Map();
      const exportedAt = new Date().toISOString();

      const setProgress = (pct, label) => {
        this.el.progressFill.style.width = `${clamp(Math.round(pct), 0, 100)}%`;
        this.el.progressLabel.textContent = label;
      };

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
            await withFrameGrabber(ctx.blobUrl, fps, ctx.meta.duration, async (grabber) => {
              if (!grabber) return;
              for (let i = 0; i < captureJobs.length; i++) {
                if (this._cancelRequested) return;
                const job = captureJobs[i];
                const n = job.note;
                const num = String(job.idx + 1).padStart(padWidth, '0');
                const tcSlug = formatTimecodeFilename(n.frame, fps);
                const pct = 8 + ((i + 0.5) / captureJobs.length) * 80;
                setProgress(pct, `Capturing frame ${i + 1} of ${captureJobs.length} (${formatTimecode(n.frame, fps)})…`);

                const files = { clean: null, annotated: null, end: null };
                const seekOk = await grabber.seekToFrame(n.frame);
                if (this._cancelRequested) return;

                if (seekOk) {
                  let drewVideo = false;
                  if (job.wantClean) {
                    const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, null, {
                      canvas: exportCanvas,
                      maxEdge,
                      quality: 0.92,
                    });
                    if (this._cancelRequested) return;
                    if (bytes) {
                      const path = `frames/${num}_${tcSlug}_clean.jpg`;
                      zip.addFile(path, bytes);
                      files.clean = path;
                      drewVideo = true;
                    }
                  }

                  if (job.wantAnnotated) {
                    const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, n.strokes, {
                      canvas: exportCanvas,
                      maxEdge,
                      quality: 0.92,
                      skipVideoDraw: drewVideo,
                    });
                    if (this._cancelRequested) return;
                    if (bytes) {
                      const path = `frames/${num}_${tcSlug}_annotated.jpg`;
                      zip.addFile(path, bytes);
                      files.annotated = path;
                    }
                  }
                } else if (typeof console !== 'undefined' && console.warn) {
                  console.warn(`Cutmark export: skipped stale frame capture at #${n.frame}`);
                }

                if (job.wantEnd) {
                  if (this._cancelRequested) return;
                  const endSeekOk = await grabber.seekToFrame(n.endFrame);
                  if (this._cancelRequested) return;
                  if (endSeekOk) {
                    const endSlug = formatTimecodeFilename(n.endFrame, fps);
                    const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, null, {
                      canvas: exportCanvas,
                      maxEdge,
                      quality: 0.9,
                    });
                    if (this._cancelRequested) return;
                    if (bytes) {
                      const path = `frames/${num}_${endSlug}_end.jpg`;
                      zip.addFile(path, bytes);
                      files.end = path;
                    }
                  } else if (typeof console !== 'undefined' && console.warn) {
                    console.warn(`Cutmark export: skipped stale range-end capture at #${n.endFrame}`);
                  }
                }

                if (files.clean || files.annotated || files.end) {
                  frameManifest.set(n.id, files);
                }
              }
            });
          } finally {
            exportCanvas.width = 0;
            exportCanvas.height = 0;
          }
        }

        if (this._cancelRequested) {
          this._resetAfterCancel();
          return;
        }

        setProgress(91, 'Writing review reports…');

        if (includeMd) {
          zip.addFile('feedback.md', buildMarkdownReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode));
        }

        if (includeTxt) {
          zip.addFile('feedback.txt', buildPlainTextReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode));
        }

        if (includeHtml) {
          zip.addFile('review.html', buildVisualHtmlReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode, exportedAt));
        }

        if (includeEdl) {
          zip.addFile('markers.edl', buildEdlMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode));
        }

        if (includeCsv) {
          zip.addFile('markers.csv', buildCsvMarkers(ctx.meta, chosen, roundTitle, ctx.uiMode));
        }

        if (includeJson) {
          const sessionExport = {
            format: 'cutmark-session-v1',
            version: Cutmark.VERSION,
            exportedAt,
            roundTitle,
            video: {
              name: ctx.meta.videoName,
              size: ctx.meta.videoSize,
              width: ctx.meta.width,
              height: ctx.meta.height,
              duration: ctx.meta.duration,
              fps,
            },
            general: ctx.general || '',
            notes: chosen.map((n) => {
              const cleanNote = { ...n };
              delete cleanNote._thumbUrl;
              const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
              const files = frameManifest.get(n.id);
              return {
                ...cleanNote,
                timecode: formatTimecode(n.frame, fps),
                endTimecode: isRange ? formatTimecode(n.endFrame, fps) : null,
                startSeconds: round3(n.frame / fps),
                endSeconds: isRange ? round3(n.endFrame / fps) : null,
                durationSeconds: isRange ? round3((n.endFrame - n.frame + 1) / fps) : 0,
                exportedFrames: files || null,
              };
            }),
          };
          zip.addFile('session.json', JSON.stringify(sessionExport, null, 2));
        }

        if (this._cancelRequested) {
          this._resetAfterCancel();
          return;
        }

        setProgress(97, 'Packaging ZIP archive…');
        const blob = zip.buildBlob();
        const dateTag = formatLocalDateTag();
        const zipName = `${slugify(ctx.meta.videoName)}_review_${dateTag}.zip`;
        triggerDownload(blob, zipName);

        setProgress(100, `Downloaded ${zipName}`);
        setTimeout(() => {
          this._exporting = false;
          this._cancelRequested = false;
          this.el.btnCancel.disabled = false;
          this.el.btnClose.disabled = false;
          if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
          this.close();
        }, 650);
      } catch (err) {
        this._exporting = false;
        this._cancelRequested = false;
        this.el.btnConfirm.disabled = false;
        this.el.btnCancel.disabled = false;
        this.el.btnClose.disabled = false;
        if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
        this.el.error.textContent = err.message || 'Export failed.';
        this.el.error.classList.remove('hidden');
      }
    }

    _bindEvents() {
      const refresh = () => this._updateBreakdown();
      if (this.el.scopeRadios) {
        for (const r of this.el.scopeRadios) r.addEventListener('change', refresh);
      }
      if (this.el.shotRadios) {
        for (const r of this.el.shotRadios) r.addEventListener('change', refresh);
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
      if (this.el.chkMarkdown) this.el.chkMarkdown.addEventListener('change', refresh);
      if (this.el.chkText) this.el.chkText.addEventListener('change', refresh);
      if (this.el.chkHtml) this.el.chkHtml.addEventListener('change', refresh);
      if (this.el.chkJson) this.el.chkJson.addEventListener('change', refresh);
      if (this.el.chkEdl) this.el.chkEdl.addEventListener('change', refresh);
      if (this.el.chkCsv) this.el.chkCsv.addEventListener('change', refresh);
      if (this.el.chkFullRes) this.el.chkFullRes.addEventListener('change', refresh);

      if (this.el.btnCopyMd) {
        this.el.btnCopyMd.addEventListener('click', () => this._copyMarkdown());
      }
      this.el.btnConfirm.addEventListener('click', () => this._runExport());
      this.el.btnCancel.addEventListener('click', () => {
        if (this._exporting) {
          this._cancelRequested = true;
          this.el.btnCancel.disabled = true;
          if (this.el.progressLabel) this.el.progressLabel.textContent = 'Cancelling…';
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
  Cutmark.buildEdlMarkers = buildEdlMarkers;
  Cutmark.buildCsvMarkers = buildCsvMarkers;
  Cutmark.usesSimpleBreakdown = usesSimpleBreakdown;
  Cutmark.triggerDownload = triggerDownload;
})(window);
