# Cutmark

**Cutmark** is a standalone, offline-first local video review tool that runs directly in your browser. Open any local video file, scrub frame by frame, leave timestamped or range-based revision notes, draw directly onto paused frames, and download a portable `.zip` review package.

No server, no build step, no uploads, and no external network requests.

## Quick start

1. Clone or download this repository.
2. Open [`index.html`](index.html) directly in any modern browser (Chrome, Edge, Firefox, Safari) — or serve the folder from any static file host.
3. Click **Choose video file** (or drag and drop a video anywhere in the window).
4. Review the cut, add notes and frame drawings, and click **Export ZIP** when you are done.

## Features

- **100% local and offline** — videos stay on your disk; nothing is uploaded anywhere.
- **Easy Mode by default, Advanced Mode when you need it**
  - **Easy Mode** keeps the workspace quiet with two clear note kinds (**Change** and **Praise**), collapsed overall notes, single-row filtering, and an `Enter`-to-submit composer.
  - **Advanced Mode** (one-click switch in the sidebar) unlocks priorities (`Must`, `Should`, `Nice`, `Praise`), categories (`Pacing`, `Story`, `Sound`, `Visual`, `Captions`, `Color`, `Other`), resolution status (`Open`, `Resolved`, `Skipped`), quick `Drawn` / `Ranges` filters, and threaded replies — switching modes preserves all underlying data with zero loss.
- **Frame-accurate playback & keyboard flow** — step `-10f` / `-1f` / `+1f` / `+10f`, jump ±5 seconds (`Alt+←/→`), J/K/L shuttle (including reverse shuttle), instant timecode jump (`G`), playback speed (`0.25×`–`2×`), auto-detected or manual FPS (automatically rescaling note frames to keep timestamps anchored), and one-click frame snapshot export.
- **In / Out ranges & context replay** — mark ranges with `I` / `O` or `Shift+Drag` directly on the timeline, drag range handles across each other smoothly, toggle loop (`Shift+L`), visually edit existing range handles inline, and press `Shift+Space` (or click Play) to replay a note's range or 1-second pre-roll context.
- **Zoomable timeline with interactive clusters** — `+` / `-` / `0` or mouse-wheel zoom around the cursor, overview pan minimap with note ticks, cached offline Web Audio waveform decoding, unstretched aspect-aware hover frame preview, stacked overlapping range lanes, and clickable cluster popovers with one-click **Zoom to cluster**.
- **Zero-occlusion frame drawing** — arrow (`A`, default), freehand pen (`P`), rectangle (`R`), ellipse (`E`), and scalable text callouts (`T`) with persistent tool/color/width preferences and undo/redo (`Ctrl+Z` / `Ctrl+Y`). Docks cleanly beneath the video so neither top burn-ins nor bottom captions are obscured, and returns focus straight to the note composer when done.
- **Cinema Lightbox & portrait 9:16 support** — aspect-aware uncropped thumbnails keep vertical Shorts/Reels markup visible; clicking any thumbnail opens an edge-to-edge lightbox with **Clean / Annotated** toggle and `←` / `→` frame stepping.
- **Preset-driven ZIP & NLE marker export** — pick **Full review ZIP**, **Quick visual share**, or **AI / text brief** (or customize individual files, resolution cap, and **DaVinci Resolve / Premiere Pro `.edl` & `.csv`** timeline markers), cancel long captures cleanly at any time, or click **Copy Markdown** for quick chat feedback.
- **Interactive offline review sheet** — the bundled `review.html` includes persistent note check-off boxes, click-to-copy timecodes, clean/annotated frame toggling, and clean print styling.

## What's inside the exported ZIP

```text
my-video_review_2026-12-25.zip
├── feedback.md                 # Structured Markdown report with timestamps, tags, replies & inline frame previews
├── feedback.txt                # Plain-text revision sheet for pasting into emails or editors
├── review.html                 # Interactive, printable offline review sheet with check-off boxes & clean/annotated toggle
├── session.json                # Full re-importable Cutmark session (notes, strokes, seconds & metadata)
├── markers.edl                 # Optional CMX 3600 EDL timeline markers for DaVinci Resolve / Premiere Pro
├── markers.csv                 # Optional NLE marker CSV for DaVinci Resolve / Premiere Pro
└── frames/
    ├── 01_0-14-08_clean.jpg    # Clean video frame (1920px max edge default, or full native resolution)
    ├── 01_0-14-08_annotated.jpg# Frame with your vector markup burned in
    └── 02_0-29-12_end.jpg      # Range end frame (for In–Out range notes)
```

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Space` / `K` | Play or pause |
| `Shift+Space` | Play active note context (range or 1s pre-roll) |
| `J` / `L` | Shuttle backward or forward |
| `←` / `→` | Step 1 frame back or forward |
| `Shift+←` / `Shift+→` | Step 10 frames back or forward |
| `Alt+←` / `Alt+→` | Jump 5 seconds back or forward |
| `G` | Jump to timecode or frame number |
| `I` / `O` / `X` | Set In / Set Out / Clear range |
| `Shift+L` | Toggle In / Out range loop |
| `Shift+Drag` (timeline) | Paint In / Out range |
| `+` / `-` / `0` | Zoom timeline in / out / fit |
| `↑` / `↓` | Jump to previous or next note |
| `C` | Pause, pin current frame, and focus note composer |
| `Enter` (`Shift+Enter`) | Add note (new line); configurable to `Ctrl+Enter` in menu |
| `1`–`2` (Easy) / `1`–`4` (Advanced) | Set note type or priority (`Alt+1–4` while typing) |
| `D` | Toggle frame drawing mode |
| `P` `A` `R` `E` `T` | Pen, Arrow, Rect, Ellipse, Text (while drawing) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo drawing stroke |
| `Ctrl+F` | Search notes |
| `M` / `F` / `\` | Mute / Fullscreen / Hide or show sidebar |
| `?` | Open keyboard shortcut reference |

## License

MIT — see [LICENSE](LICENSE).
