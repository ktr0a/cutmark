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
  - **Easy Mode** keeps the workspace uncluttered with just two clear note types (**Change** and **Praise**), collapsed overall notes, single-row filtering, and a streamlined auto-growing composer.
  - **Advanced Mode** (one-click switch in the sidebar) unlocks granular priorities (`Must`, `Should`, `Nice`, `Praise`), categories (`Pacing`, `Story`, `Sound`, `Visual`, `Captions`, `Color`, `Other`), resolution status (`Open`, `Resolved`, `Skipped`), and threaded replies — switching modes preserves all underlying data without loss.
- **Frame-accurate playback** — step `-10f` / `-1f` / `+1f` / `+10f`, jump ±5 seconds (`Alt+←/→`), J/K/L shuttle (including reverse shuttle), clickable timecode jump (`m:ss.ff`, `#frame`, or seconds), playback speed (`0.25×`–`2×`), auto-detected or manual FPS (automatically rescaling note frames to keep timestamps anchored), and one-click frame snapshot export.
- **In / Out ranges & context replay** — mark ranges with `I` / `O` or `Shift+Drag` directly on the timeline, drag range handles, loop ranges, and click **Play** on any note to preview its range or 1-second pre-roll context.
- **Zoomable timeline** — mouse-wheel zoom around the cursor, overview pan bar, offline Web Audio waveform decoding, live hover frame preview, dedicated range sub-track, and clustered note markers.
- **Docked frame drawing** — freehand pen (`P`), arrow (`A`), rectangle (`R`), ellipse (`E`), and scalable text callouts (`T`) with color swatches, stroke widths, and undo/redo (`Ctrl+Z` / `Ctrl+Y`). Docks cleanly beneath the picture so bottom captions stay unobstructed.
- **Fluid review ergonomics** — pressing `C` pauses and pins the frame immediately, optional **Auto-play** resumes playback after adding a note, double-clicking note text edits inline (with one-click frame re-pinning), clicking thumbnails opens a full-resolution lightbox, and `\` toggles distraction-free Theater mode alongside a resizable sidebar divider.
- **Session persistence & portability** — automatically saves progress in browser `localStorage` per video, supports exporting/importing `session.json` (with Merge / Replace handling and pre-video staging), and offers one-click **Copy Markdown** for fast chat feedback.

## What's inside the exported ZIP

```text
my-video_review_2026-12-25.zip
├── feedback.md                 # Structured Markdown report with timestamps, tags, replies & frame links
├── feedback.txt                # Plain-text revision sheet for pasting into emails or editors
├── review.html                 # Printable, offline visual review sheet with clean/annotated frame toggle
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
| `Alt+←` / `Alt+→` | Jump 5 seconds back or forward |
| `I` / `O` / `X` | Set In / Set Out / Clear range |
| `Shift+Drag` (timeline) | Paint In / Out range |
| `↑` / `↓` | Jump to previous or next note |
| `C` | Pause, pin current frame, and focus note composer |
| `Ctrl+Enter` (`+Shift`) | Add note (`Shift` resumes playback) |
| `1`–`2` (Easy) / `1`–`4` (Advanced) | Set note type or priority (`Alt+1–4` while typing) |
| `D` | Toggle frame drawing mode |
| `P` `A` `R` `E` `T` | Pen, Arrow, Rect, Ellipse, Text (while drawing) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo drawing stroke |
| `Ctrl+F` | Search notes |
| `M` / `F` / `\` | Mute / Fullscreen / Hide or show sidebar |
| `?` | Open keyboard shortcut reference |

## License

MIT — see [LICENSE](LICENSE).
