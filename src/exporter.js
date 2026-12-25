/* Cutmark — offline ZIP review package exporter, Copy Markdown, and self-contained review.html sheet */
(function (global) {
  'use strict';

  const Cutmark = (global.Cutmark = global.Cutmark || {});
  const {
    formatTimecode,
    formatTimecodeFilename,
    formatDuration,
    formatFileSize,
    formatFps,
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

    const seekToFrame = (frame) =>
      new Promise((resolve) => {
        const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration || 0;
        const targetTime = clamp((Math.max(0, frame) + 0.5) / fps, 0, Math.max(0, dur - 0.001));
        if (Math.abs(vid.currentTime - targetTime) < 0.002 && vid.readyState >= 2) {
          resolve();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          vid.removeEventListener('seeked', finish);
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 1800);
        vid.addEventListener('seeked', finish);
        vid.currentTime = targetTime;
      });

    try {
      return await callback({ vid, seekToFrame });
    } finally {
      vid.removeAttribute('src');
      vid.load();
    }
  }

  function sortNotesForExport(notes) {
    return notes.slice().sort((a, b) => {
      if (a.frame !== b.frame) return a.frame - b.frame;
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  }

  function usesSimpleBreakdown(notes, uiMode) {
    if (uiMode === 'advanced') return false;
    return !notes.some((n) => n.priority === 'must' || n.priority === 'nice');
  }

  function summarizeDrawing(strokes) {
    if (!Array.isArray(strokes) || strokes.length === 0) return '';
    const labels = strokes
      .filter((s) => s.tool === 'text' && s.text)
      .map((s) => `"${s.text}"`);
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

  function buildMarkdownReport(meta, notes, general, roundTitle, frameManifest, uiMode) {
    const fps = meta.fps || 30;
    const simple = usesSimpleBreakdown(notes, uiMode);
    const padWidth = Math.max(2, String(notes.length).length);

    const lines = [];
    const heading = roundTitle ? `${meta.videoName} — ${roundTitle}` : meta.videoName;
    lines.push(`# Video Review: ${heading}`);
    lines.push('');
    lines.push(`- **File:** \`${meta.videoName}\``);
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
      const drawSummary = summarizeDrawing(n.strokes);
      if (drawSummary) {
        lines.push('');
        lines.push(`**Drawing:** ${drawSummary}`);
      }
      lines.push('');
      lines.push(n.text ? n.text : '_(drawing only)_');
      lines.push('');

      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          const rlines = String(r.text || '').split(/\r?\n/);
          lines.push(`> **${r.author || 'Reply'}:** ${rlines[0]}`);
          for (let j = 1; j < rlines.length; j++) {
            lines.push(`> ${rlines[j]}`);
          }
        }
        lines.push('');
      }

      const files = frameManifest ? frameManifest.get(n.id) : null;
      if (files) {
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

    const lines = [];
    const heading = roundTitle ? `${meta.videoName} — ${roundTitle}` : meta.videoName;
    lines.push(`VIDEO REVIEW: ${heading}`);
    lines.push('='.repeat(Math.min(72, heading.length + 14)));
    lines.push(`File:     ${meta.videoName}`);
    if (meta.width && meta.height) {
      lines.push(`Specs:    ${meta.width}x${meta.height}, ${formatFps(fps)} fps, ${formatDuration(meta.duration)}`);
    }
    if (meta.videoSize) {
      lines.push(`Size:     ${formatFileSize(meta.videoSize)}`);
    }
    lines.push(`Exported: ${new Date().toLocaleString()}`);
    lines.push(`Summary:  ${buildSummaryLine(notes, simple)}`);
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
      const drawSummary = summarizeDrawing(n.strokes);
      if (drawSummary) lines.push(`    Drawing: ${drawSummary}`);
      lines.push(`    ${n.text ? n.text.replace(/\r?\n/g, '\n    ') : '(drawing only)'}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          const rlines = String(r.text || '').split(/\r?\n/);
          lines.push(`    -> ${r.author || 'Reply'}: ${rlines[0]}`);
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
   * linking directly to relative `frames/*.jpg` images with interactive clean/annotated toggle.
   */
  function buildVisualHtmlReport(meta, notes, general, roundTitle, frameManifest, uiMode) {
    const fps = meta.fps || 30;
    const simple = usesSimpleBreakdown(notes, uiMode);
    const padWidth = Math.max(2, String(notes.length).length);
    const heading = roundTitle ? `${meta.videoName} — ${roundTitle}` : meta.videoName;

    const noteCardsHtml = notes
      .map((n, idx) => {
        const num = String(idx + 1).padStart(padWidth, '0');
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

        return `<article class="note" style="border-left-color:${badgeColor}">
          <header class="note-head">
            <span class="num">#${num}</span>
            <span class="tc">${escapeHtml(tcDisplay)}</span>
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
  body { margin: 0; padding: 32px 24px 64px; background: #16181b; color: #f2f0eb; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; font-size: 14px; line-height: 1.5; }
  .sheet { max-width: 920px; margin: 0 auto; }
  header.top { padding-bottom: 18px; border-bottom: 1px solid #2d323b; margin-bottom: 24px; }
  h1 { margin: 0 0 10px; font-family: "Bahnschrift", "DIN Alternate", system-ui, sans-serif; font-size: 24px; font-weight: 600; }
  .meta { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12.5px; color: #a7adb7; }
  .meta code { font-family: "Cascadia Mono", Consolas, monospace; color: #f2f0eb; }
  .general { background: #1e2126; border: 1px solid #2d323b; border-left: 3px solid #2eb8a6; padding: 14px 16px; border-radius: 3px; margin-bottom: 24px; }
  .general h2 { margin: 0 0 6px; font-size: 13px; color: #a7adb7; font-weight: 600; }
  .general p { margin: 0; white-space: pre-wrap; }
  .note { background: #1e2126; border: 1px solid #2d323b; border-left: 3px solid #e3a038; border-radius: 3px; padding: 14px 16px; margin-bottom: 16px; break-inside: avoid; }
  .note-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; margin-bottom: 8px; }
  .num { font-family: "Cascadia Mono", Consolas, monospace; font-size: 12px; color: #707784; }
  .tc { font-family: "Cascadia Mono", Consolas, monospace; font-size: 14px; font-weight: 600; color: #f2f0eb; }
  .frame-meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 11.5px; color: #8c93a0; }
  .tags { margin-left: auto; display: inline-flex; gap: 6px; }
  .tag { font-size: 11.5px; padding: 1px 7px; border-radius: 2px; background: #262a32; color: #c4c9d1; }
  .tag-primary { font-weight: 600; color: #f2f0eb; }
  .note-text { margin: 0; white-space: pre-wrap; }
  .draw-meta { margin-top: 6px; font-size: 12px; color: #a7adb7; }
  .replies { margin-top: 10px; padding-left: 12px; border-left: 2px solid #3c4350; font-size: 13px; color: #cfd3da; }
  .reply { margin-top: 4px; white-space: pre-wrap; }
  .note-media { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 12px; }
  .note-media.is-single { max-width: 640px; }
  .frame-fig { margin: 0; background: #101113; border: 1px solid #2d323b; border-radius: 3px; overflow: hidden; }
  .frame-fig img { display: block; width: 100%; height: auto; }
  .frame-fig figcaption { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; font-size: 11.5px; color: #a7adb7; background: #181a1e; }
  .img-toggle { border: 1px solid #3c4350; background: #242830; color: #f2f0eb; border-radius: 3px; padding: 2px 8px; font-size: 11px; cursor: pointer; }
  .img-toggle:hover { border-color: #2eb8a6; }
  @media print {
    body { background: #fff; color: #111; padding: 12px; }
    .note, .general, .frame-fig figcaption { background: #fff; border-color: #ccc; color: #111; }
    .tc, .meta code, .general h2, .replies, .reply, .draw-meta, .tag, .tag-primary { color: #111; }
    .tag { background: #eee; border: 1px solid #ccc; }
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
      <span>Exported ${escapeHtml(new Date().toLocaleString())}</span>
    </div>
  </header>
  ${(general || '').trim() ? `<section class="general"><h2>Overall notes</h2><p>${escapeHtml(general.trim())}</p></section>` : ''}
  <section class="notes">${noteCardsHtml || '<p>No timestamped notes included.</p>'}</section>
</main>
<script>
document.addEventListener('click', function (e) {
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
</script>
</body>
</html>`;
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1500);
  }

  class ExportDialog {
    constructor(opts) {
      this.el = opts.elements;
      this.onGetExportContext = opts.onGetExportContext;
      this.onClose = opts.onClose || (() => {});
      this._exporting = false;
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

      // Hide scope switcher in Easy Mode when all notes are open (zero clutter!)
      this.el.scopeBlock.classList.toggle('hidden', !hasResolvedOrSkipped);
      if (!hasResolvedOrSkipped) {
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

    _selectedScope() {
      for (const r of this.el.scopeRadios) {
        if (r.checked) return r.value;
      }
      return 'all';
    }

    _selectedScreenshotMode() {
      for (const r of this.el.shotRadios) {
        if (r.checked) return r.value;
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
      if (this.el.chkMarkdown.checked) reports++;
      if (this.el.chkText.checked) reports++;
      if (this.el.chkHtml && this.el.chkHtml.checked) reports++;
      if (this.el.chkJson.checked) reports++;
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
      this.el.error.classList.add('hidden');
      this.el.btnConfirm.disabled = true;
      this.el.btnCancel.disabled = true;
      this.el.btnClose.disabled = true;
      if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = true;
      this.el.progressWrap.classList.remove('hidden');

      const shotMode = this._selectedScreenshotMode();
      const includeMd = this.el.chkMarkdown.checked;
      const includeTxt = this.el.chkText.checked;
      const includeHtml = Boolean(this.el.chkHtml && this.el.chkHtml.checked);
      const includeJson = this.el.chkJson.checked;
      const roundTitle = this.el.roundTitle.value.trim();

      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const fps = ctx.meta.fps || 30;
      const padWidth = Math.max(2, String(chosen.length).length);
      const zip = new Cutmark.ZipBuilder();
      const frameManifest = new Map();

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
          await withFrameGrabber(ctx.blobUrl, fps, ctx.meta.duration, async (grabber) => {
            if (!grabber) return;
            for (let i = 0; i < captureJobs.length; i++) {
              const job = captureJobs[i];
              const n = job.note;
              const num = String(job.idx + 1).padStart(padWidth, '0');
              const tcSlug = formatTimecodeFilename(n.frame, fps);
              const pct = 8 + ((i + 0.5) / captureJobs.length) * 80;
              setProgress(pct, `Capturing frame ${i + 1} of ${captureJobs.length} (${formatTimecode(n.frame, fps)})…`);

              const files = { clean: null, annotated: null, end: null };
              await grabber.seekToFrame(n.frame);

              if (job.wantClean) {
                const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, null, { quality: 0.92 });
                if (bytes) {
                  const path = `frames/${num}_${tcSlug}_clean.jpg`;
                  zip.addFile(path, bytes);
                  files.clean = path;
                }
              }

              if (job.wantAnnotated) {
                const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, n.strokes, { quality: 0.92 });
                if (bytes) {
                  const path = `frames/${num}_${tcSlug}_annotated.jpg`;
                  zip.addFile(path, bytes);
                  files.annotated = path;
                }
              }

              if (job.wantEnd) {
                await grabber.seekToFrame(n.endFrame);
                const endSlug = formatTimecodeFilename(n.endFrame, fps);
                const bytes = await Cutmark.captureFrameJpegBytes(grabber.vid, null, { quality: 0.9 });
                if (bytes) {
                  const path = `frames/${num}_${endSlug}_end.jpg`;
                  zip.addFile(path, bytes);
                  files.end = path;
                }
              }

              if (files.clean || files.annotated || files.end) {
                frameManifest.set(n.id, files);
              }
            }
          });
        }

        setProgress(91, 'Writing review reports…');

        if (includeMd) {
          zip.addFile('feedback.md', buildMarkdownReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode));
        }

        if (includeTxt) {
          zip.addFile('feedback.txt', buildPlainTextReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode));
        }

        if (includeHtml) {
          zip.addFile('review.html', buildVisualHtmlReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest, ctx.uiMode));
        }

        if (includeJson) {
          const sessionExport = {
            format: 'cutmark-session-v1',
            version: Cutmark.VERSION,
            exportedAt: new Date().toISOString(),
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
              const files = frameManifest.get(n.id);
              return {
                ...cleanNote,
                timecode: formatTimecode(n.frame, fps),
                endTimecode: n.endFrame != null ? formatTimecode(n.endFrame, fps) : null,
                exportedFrames: files || null,
              };
            }),
          };
          zip.addFile('session.json', JSON.stringify(sessionExport, null, 2));
        }

        setProgress(97, 'Packaging ZIP archive…');
        const blob = zip.buildBlob();
        const dateTag = new Date().toISOString().slice(0, 10);
        const zipName = `${slugify(ctx.meta.videoName)}_review_${dateTag}.zip`;
        triggerDownload(blob, zipName);

        setProgress(100, `Downloaded ${zipName}`);
        setTimeout(() => {
          this._exporting = false;
          this.el.btnCancel.disabled = false;
          this.el.btnClose.disabled = false;
          if (this.el.btnCopyMd) this.el.btnCopyMd.disabled = false;
          this.close();
        }, 650);
      } catch (err) {
        this._exporting = false;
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
      for (const r of this.el.scopeRadios) r.addEventListener('change', refresh);
      for (const r of this.el.shotRadios) r.addEventListener('change', refresh);
      this.el.chkMarkdown.addEventListener('change', refresh);
      this.el.chkText.addEventListener('change', refresh);
      if (this.el.chkHtml) this.el.chkHtml.addEventListener('change', refresh);
      this.el.chkJson.addEventListener('change', refresh);

      if (this.el.btnCopyMd) {
        this.el.btnCopyMd.addEventListener('click', () => this._copyMarkdown());
      }
      this.el.btnConfirm.addEventListener('click', () => this._runExport());
      this.el.btnCancel.addEventListener('click', () => this.close());
      this.el.btnClose.addEventListener('click', () => this.close());
      this.el.backdrop.addEventListener('click', (e) => {
        if (e.target === this.el.backdrop) this.close();
      });
    }
  }

  Cutmark.ExportDialog = ExportDialog;
  Cutmark.buildMarkdownReport = buildMarkdownReport;
  Cutmark.triggerDownload = triggerDownload;
})(window);
