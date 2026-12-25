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
  - **Advanced Mode** (one-click switch in the sidebar) unlocks priorities (`Must`, `Should`, `Nice`, `Praise`), categories (`Pacing`, `Story`, `Sound`, `Visual`, `Captions`, `Color`, `Other`), resolution status (`Open`, `Resolved`, `Skipped`), multi-reviewer author attribution, quick `Drawn` / `Ranges` filters, `Shift+R` quick resolve, `Shift+↑/↓` open-note stepping, quiet bulk triage (*Resolve visible* / *Delete resolved*, with Undo), and threaded replies — switching modes preserves all underlying data with zero loss.
- **Frame-accurate playback & keyboard flow** — step `-10f` / `-1f` / `+1f` / `+10f`, jump ±5 seconds (`Alt+←/→`), J/K/L shuttle (including reverse shuttle), instant timecode jump (`G`), playback speed (`0.25×`–`2.5×`, `[` / `]` stepping), auto-detected or manual FPS (automatically rescaling note frames), and one-click frame JPEG snapshots.
- **In / Out ranges & context replay** — mark ranges with `I` / `O` or `Shift+Drag` directly on the timeline, drag handles across each other smoothly, loop ranges (`Shift+L`), visually edit existing range handles inline, and press `Shift+Space` to replay a note's range or 1-second pre-roll context.
- **Zoomable timeline with streaming waveforms & interactive clusters** — `+` / `-` / `0` or scroll-wheel zoom around the cursor, overview pan minimap with note ticks, **streaming ISO-BMFF (MP4/MOV & fragmented fMP4) audio-track waveform extraction** via WebCodecs `AudioDecoder` / PCM (up to 72K peak bins, handles 1–4 GB cuts in <40 MB RAM, with QuickTime `tmcd` embedded start-timecode detection and Web Audio fallback), unified session timecodes across ruler/hover/popovers, unstretched aspect-aware hover preview, stacked overlapping range lanes, distinct drawn vs. resolved markers, and clickable cluster popovers with one-click **Zoom to cluster**.
- **Pro vector annotations, numbered pins & WYSIWYG Blur / Redact** — arrow (`A`, default), freehand pen (`P`), rectangle (`R`), ellipse (`E`), **Blur / Redact (`B`)** (live WYSIWYG stage pixelation matching borderless exported redaction 1:1), multi-line word-wrapped auto-sizing text callouts with optically centered contrast pills (`T`), numbered pins (`N` — ① ② ③), and a **Select / Move (`V`)** tool with interactive endpoint/corner resize handles, `Shift`-constrain (45° arrows, squares/circles), live color/weight restyling, double-click inline text editing, portrait 9:16 scale parity, and `Delete` individual marks with full undo/redo (`Ctrl+Z` / `Ctrl+Y`). Docks cleanly beneath the video so neither top burn-ins nor bottom captions are obscured.
- **Multi-round revision flow & pixel-locked A/B cut comparison** — drop an exported Cutmark `.zip` directly onto the window to stream-extract its `session.json` in <200 KB RAM (smart ID merge reconciles editor check-offs and replies without losing notes), automatically detect Cut 1 → Cut 2 filename stems to carry over open or all notes, compare two cuts side-by-side / vertical wipe / hold-`B` flip with pixel-locked alignment, **Audio A / B** listening toggle, click-to-type frame/second offset (`-12s` / `-360f`), and 1-click **Snapshot A|B** JPEG export; use **Ripple-shift timestamps** (with 1-click *Sync note to playhead & ripple following* plus Undo), instant LRU IndexedDB thumbnail caching on reopen, and 1-click local re-open from Recent Sessions in Chromium.
- **Broadcast-grade safe-zone guides** — non-destructive, aspect-aware overlays with crisp 1px non-scaling guides (tucked in the `⋯` menu, with 1-click stage dismiss chip) for **YouTube Shorts**, **Instagram Reels**, **TikTok**, **16:9 Action / Title Safe**, and **Rule of Thirds** — never baked into clean exports.
- **Cinema Lightbox & portrait 9:16 support** — uncropped aspect-aware thumbnails (`9:16` native for vertical cuts); clicking any thumbnail opens an adaptive lightbox with **1:1 pixel zoom & pan (`Z`)**, **Copy frame**, **Clean / Annotated (`C`)** toggle, and `←` / `→` stepping.
- **Preset-driven ZIP, Single-File HTML & broadcast NLE export** — pick **Full review ZIP**, **Quick visual share**, or **AI / text brief**, or export a **Single HTML** file honoring your chosen screenshot preset (zero-unzip sharing for clients/editors). Filter by department (e.g., Sound-only or Color-only) and export **Current filter** scope directly. Customize screenshots, resolution cap, **Timeline Start TC** (`00:00:00:00`, `01:00:00:00`, `00:59:50:00`, `10:00:00:00`, custom, or auto-detected QuickTime `tmcd` even on silent renders), **SMPTE 12M Drop-Frame (`;`)** opt-in for 29.97/59.94 fps, estimated ZIP size, and NLE timeline markers (**DaVinci Resolve CMX 3600 `.edl`**, **Premiere Pro FCP7 `.xml`**, **Final Cut Pro `.fcpxml`**, and **`.csv`** — bundled in the ZIP or downloaded directly in 1 click). Instant abort cancellation and one-click **Copy Markdown**.
- **Two-way interactive offline review sheet** — `review.html` (both bundled in ZIPs and exported as a standalone single HTML file) includes `All / Remaining / Addressed` filtering, instant text search and priority/category dropdowns, persistent 3-state status (`Open` / `Addressed` / `Skipped`) without dimming color-critical reference frames, editable reviewer/editor name, inline **Reply** with Edit/Delete on local replies, `J` / `K` / `Space` keyboard triage with cursor continuity, click-to-copy NLE SMPTE timecodes, click-to-zoom frame lightbox, clean print CSS, and **Download updated `session.json`** to merge statuses and editor replies straight back into Cutmark.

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
| `G` | Jump to timecode or frame number |
| `I` / `O` / `X` | Set In / Set Out / Clear range |
| `Shift+L` | Toggle In / Out range loop |
| `Shift+Drag` (timeline) | Paint In / Out range |
| `+` / `-` / `0` | Zoom timeline in / out / fit |
| `↑` / `↓` | Jump to previous or next note |
| `Shift+↑` / `Shift+↓` | Jump to previous or next open note (Advanced Mode) |
| `Shift+R` | Toggle Resolved on active note (Advanced Mode) |
| `C` | Pause, pin current frame, and focus note composer |
| `Enter` (`Shift+Enter`) | Add note (new line); `Ctrl+Shift+Enter` adds & resumes playback |
| `1`–`2` (Easy) / `1`–`4` (Advanced) | Set note type or priority (`Alt+1–4` while typing) |
| `D` / `Alt+D` | Toggle frame drawing mode (`Alt+D` while typing in composer) |
| `V` `A` `P` `R` `E` `B` `T` `N` | Select/Move, Arrow, Pen, Rect, Ellipse, Blur/Redact, Text, Numbered Pin |
| `Del` / `Ctrl+Z` / `Ctrl+Y` | Delete selected mark / Undo / Redo stroke |
| `Ctrl+F` | Search notes |
| `M` / `F` / `\` | Mute / Fullscreen / Hide or show sidebar |
| `B` / `Shift+B` | Hold or toggle Reference B (during A/B Compare, outside drawing mode) |
| `Z` / `C` | Toggle 1:1 native pixel zoom / Clean vs. Annotated (inside Lightbox) |
| `?` | Open keyboard shortcut reference |

## License

MIT — see [LICENSE](LICENSE).
