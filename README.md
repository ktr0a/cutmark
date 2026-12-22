# Cutmark

**Cutmark** is a standalone, offline-first video review tool that runs directly in your browser. Point it at any local video file, scrub frame by frame, leave timestamped or range-based revision notes, draw directly onto paused frames, and download a portable `.zip` review package.

No server, no build step, no uploads, and no external network requests.

## Quick start

1. Clone or download this repository.
2. Open [`index.html`](index.html) directly in any modern browser (Chrome, Edge, Firefox, Safari) — or serve the folder with any static file server.
3. Click **Choose video file** (or drag and drop a video anywhere in the window).
4. Review the cut, add notes and frame drawings, and click **Export ZIP** when you are done.

## Features

- **100% local and offline** — videos stay on your disk; nothing is uploaded anywhere.
- **Frame-accurate playback** — step `-10f` / `-1f` / `+1f` / `+10f`, J/K/L shuttle (including reverse shuttle), clickable timecode jump (`m:ss.ff`, `#frame`, or seconds), playback speed (`0.25×`–`2×`), and auto-detected or manual frame rate.
- **In / Out ranges & looping** — mark ranges with `I` / `O`, loop over a range to inspect pacing or audio, and attach notes to either a single frame or a frame range.
- **Zoomable timeline** — mouse-wheel zoom around the cursor, overview pan bar, offline Web Audio waveform decoding, live hover frame preview, and color-coded note markers.
- **Frame drawing** — freehand pen, arrow, rectangle, ellipse, and text callouts with color swatches, stroke widths, and undo/redo (`Ctrl+Z` / `Ctrl+Y`). Works in fullscreen too.
- **Structured notes** — priorities (`Must`, `Should`, `Nice`, `Praise`), categories (`Pacing`, `Story`, `Sound`, `Visual`, `Captions`, `Color`, `Other`), status tracking (`Open`, `Resolved`, `Skipped`), inline frame thumbnails, threaded replies, search, and undo on delete.
- **Session persistence** — automatically saves your progress in browser `localStorage` per video file, and lets you export/import `session.json` to resume revisions anywhere.
- **Portable ZIP export** — bundles everything into a single download with zero external dependencies.

## What's inside the exported ZIP

```text
my-video_review_2026-12-22.zip
├── feedback.md                 # Structured Markdown report with timestamps, tags, replies & frame links
├── feedback.txt                # Plain-text revision sheet for pasting into emails or editors
├── session.json                # Full re-importable Cutmark session (notes, strokes, metadata)
└── frames/
    ├── 01_0-14-08_clean.jpg    # Native-resolution clean video frame
    ├── 01_0-14-08_annotated.jpg# Native-resolution frame with your vector markup burned in
    └── 02_0-29-12_end.jpg      # Range end frame (for In–Out range notes)
```

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Space` / `K` | Play or pause |
| `J` / `L` | Shuttle backward or forward |
| `←` / `→` | Step 1 frame back or forward |
| `Shift+←` / `Shift+→` | Step 10 frames back or forward |
| `I` / `O` / `X` | Set In / Set Out / Clear range |
| `↑` / `↓` | Jump to previous or next note |
| `C` / `Enter` | Focus note composer |
| `Ctrl+Enter` | Add note while typing |
| `1`–`4` (`Alt+1`–`4` in text) | Set priority (`Must`, `Should`, `Nice`, `Praise`) |
| `D` | Toggle frame drawing mode |
| `M` / `F` | Mute / Fullscreen |
| `?` | Open shortcut sheet |

## License

MIT — see [LICENSE](LICENSE).
