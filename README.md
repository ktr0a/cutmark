# Cutmark

**Cutmark** is a standalone, offline-first local video review tool that runs directly in your browser. Open any local video file, scrub frame by frame, leave timestamped or range-based revision notes, draw and reposition vector annotations on paused frames, and download a portable `.zip` review package with NLE markers.

No server, no build step, no uploads, and no external network requests.

## Quick start

1. Clone or download this repository.
2. Open [`index.html`](index.html) directly in any modern browser (Chrome, Edge, Firefox, Safari) — or serve the folder from any static file host.
3. Click **Choose video file** (or drag and drop a video, `session.json`, or a previous Cutmark `.zip` anywhere in the window).
4. Review the cut, add notes and frame drawings, and click **Export ZIP** when you are done.

## Features

- **100% local and offline** — videos stay on your disk; nothing is uploaded anywhere.
- **Easy Mode by default, Advanced Mode when you need it**
  - **Easy Mode** keeps the workspace uncluttered with two clear note kinds (**Change** and **Praise**), collapsed overall notes, single-row filtering, and an `Enter`-to-submit composer (`Alt+D` jumps straight to drawing while typing).
  - **Advanced Mode** (one-click switch in the sidebar) unlocks priorities (`Must`, `Should`, `Nice`, `Praise`), categories (`Pacing`, `Story`, `Sound`, `Visual`, `Captions`, `Color`, `Other`, taggable inline via `#sound` or `Alt+C`), resolution status (`Open`, `Resolved`, `Skipped`), multi-reviewer author attribution & auto-appearing author filter, quick `Drawn` / `Ranges` filters, `Shift+R` quick resolve, `Shift+↑/↓` open-note stepping, quiet bulk triage (*Resolve visible* / *Delete resolved*, with Undo), and threaded replies — switching modes preserves all underlying data with zero loss.
- **Frame-accurate playback & keyboard flow** — rational NTSC frame timing (`24000/1001`, `30000/1001`, `60000/1001` — zero `-1f` drift on long podcasts or feature cuts), step `-10f` / `-1f` / `+1f` / `+10f`, jump ±5 seconds (`Alt+←/→`), true NLE J/K/L shuttle with step-down deceleration (including reverse shuttle), instant timecode jump (`G`, supporting SMPTE TC, colonless 8-digit NLE numpad `01021500`, and relative `+30f` / `-2s`), playback speed (`0.25×`–`2.5×`, `[` / `]` stepping), container/auto-detected or manual FPS, and one-click frame JPEG snapshots.
- **In / Out ranges & context replay** — mark ranges with `I` / `O` or `Shift+Drag` directly on the timeline, drag handles across each other smoothly, loop ranges (`Shift+L`), visually edit existing range handles inline, and press `Shift+Space` to replay a note's range or 1-second pre-roll context.
- **Zoomable timeline with streaming waveforms & interactive clusters** — `+` / `-` / `0` or scroll-wheel zoom around the cursor, `Alt+Drag` / middle-click canvas pan, direct marker drag-to-retime (with Undo), overview pan minimap with note ticks, **streaming ISO-BMFF (MP4/MOV & fragmented fMP4) audio-track waveform extraction** via WebCodecs `AudioDecoder` / PCM (up to 72K peak bins, handles 1–4 GB cuts in <40 MB RAM, with QuickTime `tmcd` embedded start-timecode & fractional `vide` FPS detection and Web Audio fallback), unified session timecodes across ruler/hover/popovers, unstretched aspect-aware hover preview, stacked overlapping range lanes, distinct diamond drawn markers vs. hollow resolved rings, and tethered cluster popovers with one-click **Zoom to cluster**.
- **Pro vector annotations, numbered pins & 3-level WYSIWYG Blur / Blackout** — keylined tapered arrows (`A`, default), smooth Bezier freehand pen (`P`), keylined rectangle (`R`) & ellipse (`E`), **Blur / Redact (`B`)** with labeled **Fine / Coarse / Blackout** pills (live WYSIWYG stage pixelation matching borderless exported redaction 1:1, including automatic redaction of range end frames), multi-line word-wrapped text callouts with contrast-inverting pills (`T`, click or double-click any label to edit), smart numbered pins (`N` — ① ② ③), and a **Select / Move (`V`)** tool with endpoint/corner resize handles, `Shift`-constrain, **Arrow-key 1px / 10px pixel nudge** (Arrow keys are protected while drawing), live restyling, portrait 9:16 scale parity, 1-click card `✎` badge editing, and `Delete` / Undo / Redo (`Ctrl+Z` / `Ctrl+Y`). Docks cleanly beneath the video so neither top burn-ins nor bottom captions are obscured.
- **Multi-round revision flow & pixel-locked A/B cut comparison** — drop an exported Cutmark `.zip` directly onto the window to stream-extract its `session.json` in <200 KB RAM (conflict-safe multi-reviewer ID merge only updates statuses actually changed by each reviewer), automatically detect Cut 1 → Cut 2 filename stems to carry over open or all notes (preserving Start TC), compare two cuts via **A / B flip**, **Wipe** (with Side-A clipped annotations matching exported snapshots 1:1), **Side by side**, or **Diff** (`mix-blend-mode: difference`) with pixel-locked alignment, **Audio A / B** listening toggle (`Shift+A`), click-to-type frame/second offset (`-12s` / `-360f`, `Shift+click ±10f` for `±1s`), 1-click **Shift notes** alignment directly from the Compare bar, and **Snapshot A / B** JPEG export; use **Ripple-shift timestamps** (with 1-click *Sync note to playhead & ripple following* plus Undo), instant LRU IndexedDB thumbnail caching on reopen, and 1-click local re-open from Recent Sessions in Chromium.
- **Broadcast-grade safe-zone guides** — non-destructive, aspect-aware overlays with crisp 1px non-scaling guides, a 1-click stage cycling chip, and `Shift+G` keyboard cycling for **YouTube Shorts**, **Instagram Reels**, **TikTok**, **16:9 Action / Title Safe**, **9:16 Center Crop**, and **Rule of Thirds** — never baked into clean exports.
- **Cinema Lightbox & portrait 9:16 support** — uncropped aspect-aware thumbnails (`9:16` native for vertical cuts); clicking any thumbnail opens an adaptive lightbox with **1:1 pixel zoom & pan (`Z`)**, **Copy frame**, **Clean / Annotated (`C`)** toggle, inline **Resolve (`Shift+R`)** & **Edit**, and `←` / `→` stepping.
- **Preset-driven ZIP, Single-File HTML & broadcast NLE export** — pick **Full review ZIP**, **Quick visual share**, or **AI / text brief**, or export a **Single HTML** file honoring your chosen screenshot & resolution settings (zero-unzip sharing with deduplicated base64 frames). Filter by department (e.g., Sound-only or Color-only) and export **Current filter** scope directly. Customize screenshots, resolution cap, **Timeline Start TC** (`00:00:00:00`, `01:00:00:00`, `00:59:50:00`, `10:00:00:00`, custom, or auto-detected QuickTime `tmcd` + frame rate even on silent renders), **SMPTE 12M Drop-Frame (`;`)** opt-in for 29.97/59.94 fps, estimated ZIP & HTML size, and NLE timeline markers (**DaVinci Resolve CMX 3600 `.edl`**, **Premiere Pro FCP7 `.xml`** with mirrored sequence + reference clip markers, **Final Cut Pro `.fcpxml`** with `<format name>` & native To-Do markers, and **`.csv`** — bundled in the ZIP or downloaded directly with video-prefixed filenames in 1 click). Instant abort cancellation and one-click **Copy Markdown**.
- **Two-way interactive offline review sheet** — `review.html` (both bundled in ZIPs and exported as a standalone single HTML file) includes live-counted `All / Remaining / Addressed` filtering, instant text search and priority/category/author dropdowns, persistent 3-state status (`Open` / `Addressed` / `Skipped`) without dimming color-critical reference frames, editable reviewer/editor name, inline **Reply** with Edit/Delete on local replies plus overall sign-off replies, `J` / `K` / `Space` / `R` / `Y` / `S` keyboard triage with cursor continuity, click-to-copy NLE SMPTE timecodes, lightbox with `←`/`→` stepping & `C` Clean/Annotated toggle, filter-respecting print CSS, unsaved-changes close protection, and **Download updated `session.json`** for conflict-safe multi-reviewer round-trip merges back into Cutmark.

## What's inside the exported ZIP

```text
my-video_review_2026-12-25.zip
├── feedback.md                 # Structured Markdown report with timestamps, spatial markup hints & inline frame previews
├── feedback.txt                # Plain-text revision sheet for pasting into emails or editors
├── review.html                 # Interactive, printable offline review sheet with check-off filter & session round-trip
├── session.json                # Full re-importable Cutmark session (notes, strokes, seconds & metadata)
├── markers.edl                 # Optional CMX 3600 EDL markers for DaVinci Resolve (supports 01:00:00:00 & drop-frame)
├── markers.xml                 # Optional FCP7 XMEML markers for Premiere Pro (with reference clip track)
├── markers.fcpxml              # Optional FCPXML v1.10 markers for Final Cut Pro
├── markers.csv                 # Optional UTF-8 NLE marker CSV
└── frames/
    ├── 01_0-14-08_clean.jpg    # Clean video frame (1920px max edge default, or native resolution)
    ├── 01_0-14-08_annotated.jpg# Frame with your vector markup & numbered pins burned in
    └── 02_0-29-12_end.jpg      # Range end frame (for In–Out range notes)
```

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Space` / `K` | Play or pause |
| `Shift+Space` | Play active note context (range or 1s pre-roll) |
| `J` / `L` | Shuttle backward or forward |
| `[` / `]` | Decrease or increase playback speed (`0.25×`–`2.5×`) |
| `←` / `→` | Step 1 frame back or forward |
| `Shift+←` / `Shift+→` | Step 10 frames back or forward |
| `Alt+←` / `Alt+→` | Jump 5 seconds back or forward |
| `G` | Jump to timecode, 8-digit NLE TC (`01021500`), or relative (`+30f`, `-2s`) |
| `I` / `O` / `X` | Set In / Set Out / Clear range |
| `Shift+L` | Toggle In / Out range loop |
| `Shift+Drag` (timeline) | Paint In / Out range |
| `Alt+Drag` (timeline) | Pan zoomed timeline (drag a marker to re-time directly) |
| `+` / `-` / `0` | Zoom timeline in / out / fit |
| `↑` / `↓` | Jump to previous or next note |
| `Shift+↑` / `Shift+↓` | Jump to previous or next open note (Advanced Mode) |
| `Shift+R` | Toggle Resolved on active note (Advanced Mode) |
| `C` | Pause, pin current frame, and focus note composer |
| `Enter` (`Shift+Enter`) | Add note (new line); `Ctrl+Shift+Enter` adds & resumes playback |
| `1`–`2` (Easy) / `1`–`4` (Advanced) | Set note type or priority (`Alt+1–4` while typing) |
| `Alt+C` / `#sound` | Cycle or inline-tag category while typing (Advanced) |
| `D` / `Alt+D` | Toggle frame drawing (`Alt+D` while typing; click card `✎` to edit existing marks) |
| `V` `A` `P` `R` `E` `B` `T` `N` | Select/Move, Arrow, Pen, Rect, Ellipse, Blur/Blackout, Text, Numbered Pin |
| `←` `↑` `↓` `→` (Select) | Nudge selected mark 1px (`Shift` = 10px) |
| `Del` / `Ctrl+Z` / `Ctrl+Y` | Delete selected mark / Undo / Redo stroke |
| `Ctrl+F` | Search notes |
| `M` / `F` / `\` | Mute / Fullscreen / Hide or show sidebar |
| `Shift+G` | Toggle or cycle safe-zone guides |
| `B` / `Shift+B` / `Shift+A` | Hold/toggle Reference B / switch Audio A–B (during A/B Compare) |
| `Z` / `C` / `Shift+R` (Lightbox) | 1:1 pixel zoom / Clean vs. Annotated / Resolve note |
| `?` | Open keyboard shortcut reference |

## License

MIT — see [LICENSE](LICENSE).
