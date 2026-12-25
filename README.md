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
  - **Easy Mode** keeps the workspace uncluttered with two clear note kinds (**Change** and **Praise**), collapsed overall notes, single-row filtering, and an `Enter`-to-submit composer.
  - **Advanced Mode** (one-click switch in the sidebar) unlocks priorities (`Must`, `Should`, `Nice`, `Praise`), categories (`Pacing`, `Story`, `Sound`, `Visual`, `Captions`, `Color`, `Other`), resolution status (`Open`, `Resolved`, `Skipped`), quick `Drawn` / `Ranges` filters, `Shift+R` quick resolve, `Shift+↑/↓` open-note stepping, and threaded replies — switching modes preserves all underlying data with zero loss.
- **Frame-accurate playback & keyboard flow** — step `-10f` / `-1f` / `+1f` / `+10f`, jump ±5 seconds (`Alt+←/→`), J/K/L shuttle (including reverse shuttle), instant timecode jump (`G`), playback speed (`0.25×`–`2.5×`, `[` / `]` stepping), auto-detected or manual FPS (automatically rescaling note frames), and one-click frame JPEG snapshots.
- **In / Out ranges & context replay** — mark ranges with `I` / `O` or `Shift+Drag` directly on the timeline, drag handles across each other smoothly, loop ranges (`Shift+L`), visually edit existing range handles inline, and press `Shift+Space` to replay a note's range or 1-second pre-roll context.
- **Zoomable timeline with interactive clusters** — `+` / `-` / `0` or scroll-wheel zoom around the cursor, overview pan minimap with note ticks, cached offline Web Audio waveform decoding, unstretched aspect-aware hover preview, stacked overlapping range lanes, hollow resolved markers (Advanced Mode), and clickable cluster popovers with one-click **Zoom to cluster**.
- **Editable vector annotations & numbered pins** — arrow (`A`, default), freehand pen (`P`), rectangle (`R`), ellipse (`E`), scalable text callouts (`T`), numbered pins (`N` — ① ② ③), and a **Select / Move (`V`)** tool to reposition strokes, double-click text to edit in place, or `Delete` individual marks with full undo/redo (`Ctrl+Z` / `Ctrl+Y`). Docks cleanly beneath the video so neither top burn-ins nor bottom captions are obscured.
- **Multi-round revision flow** — drop an exported Cutmark `.zip` directly onto the window to re-import its session, automatically detect Cut 1 → Cut 2 filename stems to carry over open notes, use **Ripple-shift timestamps** (`±seconds` or `±frames`, all notes or from playhead onward) when intros change, and enjoy 1-click local re-open from Recent Sessions in Chromium.
- **Framing & safe-zone guides** — non-destructive overlays (tucked in the `⋯` menu) for **YouTube Shorts**, **Instagram Reels**, **TikTok**, **16:9 Action / Title Safe**, and **Rule of Thirds** — never baked into clean exports.
- **Cinema Lightbox & portrait 9:16 support** — uncropped aspect-aware thumbnails keep vertical Shorts/Reels markup visible; clicking any thumbnail opens an adaptive lightbox with **Copy frame**, **Clean / Annotated** toggle, and `←` / `→` stepping.
- **Preset-driven ZIP & NLE marker export** — pick **Full review ZIP**, **Quick visual share**, or **AI / text brief**, or customize screenshots, resolution cap, **Timeline Start TC** (`00:00:00:00` or `01:00:00:00`), and NLE timeline markers (**DaVinci Resolve CMX 3600 `.edl`**, **Premiere Pro FCP7 `.xml`**, and **`.csv`**). Instant abort cancellation and one-click **Copy Markdown**.
- **Interactive offline review sheet** — the bundled `review.html` includes `All / Remaining / Addressed` filtering, persistent check-off boxes, click-to-copy NLE SMPTE timecodes, click-to-zoom frame lightbox, clean/annotated toggling, clean print CSS, and **Download updated `session.json`** to round-trip editor check-offs back into Cutmark.

## What's inside the exported ZIP

```text
my-video_review_2026-12-25.zip
├── feedback.md                 # Structured Markdown report with timestamps, spatial markup hints & inline frame previews
├── feedback.txt                # Plain-text revision sheet for pasting into emails or editors
├── review.html                 # Interactive, printable offline review sheet with check-off filter & session round-trip
├── session.json                # Full re-importable Cutmark session (notes, strokes, seconds & metadata)
├── markers.edl                 # Optional CMX 3600 EDL markers for DaVinci Resolve (supports 01:00:00:00 & drop-frame)
├── markers.xml                 # Optional FCP7 XMEML markers for Premiere Pro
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
| `Enter` (`Shift+Enter`) | Add note (new line); configurable to `Ctrl+Enter` in menu |
| `1`–`2` (Easy) / `1`–`4` (Advanced) | Set note type or priority (`Alt+1–4` while typing) |
| `D` | Toggle frame drawing mode |
| `V` `A` `P` `R` `E` `T` `N` | Select/Move, Arrow, Pen, Rect, Ellipse, Text, Numbered Pin |
| `Del` / `Ctrl+Z` / `Ctrl+Y` | Delete selected mark / Undo / Redo stroke |
| `Ctrl+F` | Search notes |
| `M` / `F` / `\` | Mute / Fullscreen / Hide or show sidebar |
| `?` | Open keyboard shortcut reference |

## License

MIT — see [LICENSE](LICENSE).
