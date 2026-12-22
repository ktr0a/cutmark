/* Cutmark — offline ZIP review package exporter (Markdown, plain text, JSON, and frame screenshots) */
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
  } = Cutmark.utils;

  /**
   * Dedicated offscreen video seeker for crisp native-resolution frame extraction
   * without disturbing the user's live playhead.
   */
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
        reject(new Error('Could not initialize frame grabber'));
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

  function summarizeDrawing(strokes) {
    if (!Array.isArray(strokes) || strokes.length === 0) return '';
    const labels = strokes
      .filter((s) => s.tool === 'text' && s.text)
      .map((s) => `"${s.text}"`);
    const base = `${strokes.length} ${strokes.length === 1 ? 'mark' : 'marks'}`;
    return labels.length ? `${base} (labels: ${labels.join(', ')})` : base;
  }

  function buildMarkdownReport(meta, notes, general, roundTitle, frameManifest) {
    const fps = meta.fps || 30;
    const counts = { must: 0, should: 0, nice: 0, praise: 0 };
    for (const n of notes) {
      if (n.priority in counts) counts[n.priority]++;
    }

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
    lines.push(
      `- **Summary:** ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} ` +
        `(Must: ${counts.must}, Should: ${counts.should}, Nice: ${counts.nice}, Praise: ${counts.praise})`,
    );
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
      const num = String(idx + 1).padStart(2, '0');
      const startTc = formatTimecode(n.frame, fps);
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame})`;
      if (isRange) {
        const endTc = formatTimecode(n.endFrame, fps);
        const spanFrames = n.endFrame - n.frame + 1;
        const spanSec = (spanFrames / fps).toFixed(2);
        timing = `${startTc}–${endTc} (frames #${n.frame}–#${n.endFrame}, ${spanSec}s)`;
      }

      const prio = (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label;
      lines.push(`### ${num}. ${timing}`);
      lines.push('');
      lines.push(`**Priority:** ${prio} | **Category:** ${n.category} | **Status:** ${n.status}`);
      const drawSummary = summarizeDrawing(n.strokes);
      if (drawSummary) {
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

      const files = frameManifest.get(n.id);
      if (files) {
        if (files.annotated) lines.push(`- [Annotated frame](${files.annotated})`);
        if (files.clean) lines.push(`- [Clean frame](${files.clean})`);
        if (files.end) lines.push(`- [Range end frame](${files.end})`);
        lines.push('');
      }
    });

    return lines.join('\n');
  }

  function buildPlainTextReport(meta, notes, general, roundTitle, frameManifest) {
    const fps = meta.fps || 30;
    const counts = { must: 0, should: 0, nice: 0, praise: 0 };
    for (const n of notes) {
      if (n.priority in counts) counts[n.priority]++;
    }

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
    lines.push(
      `Summary:  ${notes.length} notes (Must: ${counts.must}, Should: ${counts.should}, Nice: ${counts.nice}, Praise: ${counts.praise})`,
    );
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
      const num = String(idx + 1).padStart(2, '0');
      const startTc = formatTimecode(n.frame, fps);
      const isRange = n.endFrame !== null && n.endFrame !== undefined && n.endFrame > n.frame;
      let timing = `${startTc} (frame #${n.frame})`;
      if (isRange) {
        const endTc = formatTimecode(n.endFrame, fps);
        const spanFrames = n.endFrame - n.frame + 1;
        timing = `${startTc}-${endTc} (frames #${n.frame}-#${n.endFrame}, ${(spanFrames / fps).toFixed(2)}s)`;
      }
      const prio = (Cutmark.PRIORITY_MAP[n.priority] || Cutmark.PRIORITY_MAP.should).label.toUpperCase();
      lines.push(`[${num}] ${timing} | ${prio} | ${n.category} | ${n.status}`);
      const drawSummary = summarizeDrawing(n.strokes);
      if (drawSummary) lines.push(`    Drawing: ${drawSummary}`);
      lines.push(`    ${n.text ? n.text.replace(/\r?\n/g, '\n    ') : '(drawing only)'}`);
      if (Array.isArray(n.replies) && n.replies.length) {
        for (const r of n.replies) {
          lines.push(`    -> ${r.author || 'Reply'}: ${r.text}`);
        }
      }
      const files = frameManifest.get(n.id);
      if (files) {
        const refs = [files.annotated, files.clean, files.end].filter(Boolean);
        if (refs.length) lines.push(`    Frames: ${refs.join(', ')}`);
      }
      lines.push('');
    });

    return lines.join('\n');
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
      this.el.allCount.textContent = String(notes.length);
      this.el.openCount.textContent = String(openNotes.length);

      this.el.roundTitle.value = ctx.roundTitle || '';
      this.el.progressWrap.classList.add('hidden');
      this.el.error.classList.add('hidden');
      this.el.btnConfirm.disabled = false;
      this.el.btnConfirm.textContent = 'Download ZIP';

      this._updateBreakdown();
      this.el.backdrop.classList.remove('hidden');
      this.el.roundTitle.focus();
    }

    close() {
      if (this._exporting) return;
      this.el.backdrop.classList.add('hidden');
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

    _updateBreakdown() {
      const ctx = this.onGetExportContext();
      if (!ctx) return;
      const scope = this._selectedScope();
      const chosen = scope === 'open' ? ctx.notes.filter((n) => n.status === 'open') : ctx.notes;
      const drawnCount = chosen.filter((n) => Array.isArray(n.strokes) && n.strokes.length > 0).length;

      const counts = { must: 0, should: 0, nice: 0, praise: 0 };
      for (const n of chosen) {
        if (n.priority in counts) counts[n.priority]++;
      }

      if (chosen.length === 0 && !(ctx.general || '').trim()) {
        this.el.breakdown.innerHTML = '<span class="muted">No notes in this selection.</span>';
        this.el.btnConfirm.disabled = true;
      } else {
        const pills = Cutmark.PRIORITIES.map(
          (p) => `<span class="exp-pill prio-${p.id}">${p.label}: <strong>${counts[p.id]}</strong></span>`,
        ).join('');
        this.el.breakdown.innerHTML =
          `<span class="exp-total"><strong>${chosen.length}</strong> ${chosen.length === 1 ? 'note' : 'notes'}` +
          (drawnCount ? ` (${drawnCount} drawn)` : '') +
          `</span><div class="exp-pills">${pills}</div>`;
        this.el.btnConfirm.disabled = false;
      }
    }

    async _runExport() {
      if (this._exporting) return;
      const ctx = this.onGetExportContext();
      if (!ctx || !ctx.meta) return;

      this._exporting = true;
      this.el.error.classList.add('hidden');
      this.el.btnConfirm.disabled = true;
      this.el.btnCancel.disabled = true;
      this.el.progressWrap.classList.remove('hidden');

      const scope = this._selectedScope();
      const shotMode = this._selectedScreenshotMode();
      const includeMd = this.el.chkMarkdown.checked;
      const includeTxt = this.el.chkText.checked;
      const includeJson = this.el.chkJson.checked;
      const roundTitle = this.el.roundTitle.value.trim();

      if (ctx.onRoundTitleChange) ctx.onRoundTitleChange(roundTitle);

      const chosen = (scope === 'open' ? ctx.notes.filter((n) => n.status === 'open') : ctx.notes)
        .slice()
        .sort((a, b) => a.frame - b.frame);

      const fps = ctx.meta.fps || 30;
      const zip = new Cutmark.ZipBuilder();
      const frameManifest = new Map();

      const setProgress = (pct, label) => {
        this.el.progressFill.style.width = `${clamp(Math.round(pct), 0, 100)}%`;
        this.el.progressLabel.textContent = label;
      };

      try {
        // Count how many frames need capturing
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
          setProgress(5, `Preparing to capture ${captureJobs.length} frame${captureJobs.length === 1 ? '' : 's'}…`);
          await withFrameGrabber(ctx.blobUrl, fps, ctx.meta.duration, async (grabber) => {
            if (!grabber) return;
            for (let i = 0; i < captureJobs.length; i++) {
              const job = captureJobs[i];
              const n = job.note;
              const num = String(job.idx + 1).padStart(2, '0');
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

        setProgress(92, 'Writing feedback reports…');

        if (includeMd) {
          const md = buildMarkdownReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest);
          zip.addFile('feedback.md', md);
        }

        if (includeTxt) {
          const txt = buildPlainTextReport(ctx.meta, chosen, ctx.general, roundTitle, frameManifest);
          zip.addFile('feedback.txt', txt);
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

        setProgress(98, 'Packaging ZIP archive…');
        const blob = zip.buildBlob();
        const dateTag = new Date().toISOString().slice(0, 10);
        const zipName = `${slugify(ctx.meta.videoName)}_review_${dateTag}.zip`;
        triggerDownload(blob, zipName);

        setProgress(100, `Downloaded ${zipName}`);
        setTimeout(() => {
          this._exporting = false;
          this.el.btnCancel.disabled = false;
          this.close();
        }, 700);
      } catch (err) {
        this._exporting = false;
        this.el.btnConfirm.disabled = false;
        this.el.btnCancel.disabled = false;
        this.el.error.textContent = err.message || 'Export failed.';
        this.el.error.classList.remove('hidden');
      }
    }

    _bindEvents() {
      for (const r of this.el.scopeRadios) {
        r.addEventListener('change', () => this._updateBreakdown());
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
  Cutmark.triggerDownload = triggerDownload;
})(window);
