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
- **Frame-accurate playback & keyboard flow** — rational NTSC frame timing (`24000/1001`, `30000/1001`, `60000/1001` — zero `-1f` drift on long podcasts or feature cuts), step `-10f` / `-1f` / `+1f` / `+10f`, jump ±5 seconds (`Alt+←/→`), `Home` / `End` clip bounds, true NLE J/K/L shuttle up to `±8×` with step-down deceleration and `0.5×` slow-jog (`K+J` / `K+L`), instant timecode jump (`G`, supporting SMPTE TC, dot-separated SMPTE, colonless 8-digit NLE numpad `01021500`, and relative `+30f` / `-2s`), playback speed (`0.25×`–`2.5×`, `[` / `]` stepping), full keyboard triage (`↑`/`↓`, `E` edit, `R` reply, `Enter` lightbox, `Shift+R` resolve, `Shift+C` re-pin), container/auto-detected or manual FPS, and one-click frame JPEG snapshots.
- **In / Out ranges & context replay** — mark ranges with `I` / `O` or `Shift+Drag` directly on the timeline, jump to `Shift+I` / `Shift+O`, drag handles across each other smoothly, loop ranges (`Shift+L`), move or edge-trim range notes directly on the timeline, and press `Shift+Space` to replay a note's range or 1-second pre-roll context.
- **Zoomable timeline with streaming waveforms & interactive clusters** — `+` / `-` / `0` or scroll-wheel zoom around the cursor, `Alt+Drag` / middle-click canvas pan, direct mouse marker & range-bar drag-to-retime (with Undo, touch-safe on mobile), overview pan minimap with note ticks, **streaming ISO-BMFF (MP4/MOV & fragmented fMP4) audio-track waveform extraction** via WebCodecs `AudioDecoder` / PCM (up to 72K peak bins, handles 1–4 GB cuts in <40 MB RAM, with QuickTime `tmcd` embedded start-timecode & primary `'vide'` FPS detection and Web Audio fallback), drift-free NTSC session timecodes across ruler/hover/popovers, unstretched aspect-aware hover preview, stacked overlapping range lanes, distinct diamond drawn markers vs. hollow resolved rings, and non-occluding tethered cluster popovers with one-click **Zoom to cluster**.
- **Pro vector annotations, numbered pins & 3-level WYSIWYG Blur / Blackout** — keylined tapered arrows (`A`, default), smooth Bezier freehand pen (`P`), keylined rectangle (`R`) & ellipse (`E`), **Blur / Redact (`B`)** with labeled **Fine / Coarse / Blackout** pills (live WYSIWYG stage pixelation matching borderless exported redaction 1:1, including NDA-safe redaction across co-located/overlapping sibling notes, range end frames, and A/B snapshots), multi-line word-wrapped text callouts with contrast-inverting pills (`T`, click or double-click any label to edit), smart numbered pins (`N` — ① ② ③), and a **Select / Move (`V`)** tool with endpoint/corner resize handles, `Shift`-constrain, **Arrow-key 1px / 10px pixel nudge** (Arrow keys are protected while drawing), live restyling, portrait 9:16 scale parity, 1-click card `✎` badge editing (`D` edits active note markup; `Shift+D` starts a new drawing), and `Delete` / Undo / Redo (`Ctrl+Z` / `Ctrl+Y`). Docks cleanly beneath the video so neither top burn-ins nor bottom captions are obscured.
- **Multi-round revision flow & pixel-locked A/B cut comparison** — drop an exported Cutmark `.zip` directly onto the window to stream-extract its `session.json` in <200 KB RAM (conflict-safe multi-reviewer ID merge preserves edited fields and only updates statuses explicitly changed in `review.html`), automatically detect Cut 1 → Cut 2 filename stems to carry over open or all notes (preserving Start TC), compare two cuts via **A / B flip**, **Wipe** (with unclipped Cut A annotations visible across the seam), **Side by side**, or **Diff** (`mix-blend-mode: difference` with `1×` / `3×` gain boost) with pixel-locked alignment, **Audio A / B** listening toggle (`Shift+A`), click-to-type frame/second offset (`-12s` / `-360f`, `Shift+click ±10f` for `±1s`), pre-filled **Shift notes** ripple dialog directly from the Compare bar, and NDA-safe **Snapshot A / B** JPEG export; use **Ripple-shift timestamps** (with 1-click *Sync note to playhead & ripple following* plus Undo), instant LRU IndexedDB thumbnail caching on reopen, and 1-click local re-open from Recent Sessions in Chromium.
- **Broadcast-grade safe-zone guides** — non-destructive, aspect-aware overlays with crisp 1px non-scaling guides, a 1-click stage cycling chip, and `Shift+G` keyboard cycling for **YouTube Shorts**, **Instagram Reels**, **TikTok**, **16:9 Action / Title Safe**, **9:16 Center Crop**, and **Rule of Thirds** — never baked into clean exports.
- **Cinema Lightbox & portrait 9:16 support** — uncropped aspect-aware thumbnails (`9:16` native for vertical cuts); clicking any thumbnail (or pressing `Enter` on an active note) opens an adaptive lightbox with **Play (`Shift+Space`)**, **1:1 pixel zoom & pan (`Z`)**, **Copy frame / Save JPEG**, **Clean / Annotated (`C`)** toggle, **In / Out frame** toggle on range notes, threaded replies, inline **Resolve (`Shift+R`)** & **Edit**, and `←` / `→` stepping.
- **Preset-driven ZIP, Single-File HTML & broadcast NLE export** — client-clean Easy Mode export (**Full review ZIP**, **Quick visual share**, and **Single HTML** with zero-unzip sharing and deduplicated base64 frames) plus full Advanced Mode presets (**AI / text brief**, **Copy Markdown**, and 1-click NLE marker downloads with visible Start TC right beside `.edl`). Filter by department (e.g., Sound-only or Color-only) and export **Current filter** scope directly. Customize screenshots, resolution cap, NDA redaction options, **Timeline Start TC** (`00:00:00:00`, `01:00:00:00`, `00:59:50:00`, `10:00:00:00`, custom, or auto-detected QuickTime `tmcd` + frame rate even on silent renders), **SMPTE 12M Drop-Frame (`;`)** opt-in for 29.97/59.94 fps, estimated ZIP & HTML size, and priority-tagged NLE timeline markers (**DaVinci Resolve CMX 3600 `.edl`**, **Premiere Pro FCP7 `.xml`** sequence markers with zero duplicates, **Final Cut Pro `.fcpxml`** with `<format name>` & native To-Do markers, and **`.csv`**). Instant abort cancellation.
- **Two-way interactive offline review sheet** — `review.html` (both bundled in ZIPs and exported as a standalone single HTML file) includes live-counted `All / Remaining / Addressed` filtering, instant text search and priority/category/author dropdowns, persistent status tracking without dimming color-critical reference frames, editable reviewer name, inline **Reply** with Edit/Delete on local replies plus overall sign-off replies, `J` / `K` / `↑` / `↓` / `Space` / `Enter` / `R` / `Y` / `S` keyboard triage, click-to-copy NLE SMPTE timecodes, lightbox with `←`/`→` stepping & `C` Clean/Annotated toggle, filter-respecting print CSS, unsaved-changes close protection, and **Save replies to send back** (`session_updated.json`) for conflict-safe multi-reviewer round-trip merges back into Cutmark.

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
| `J` / `L` | Shuttle backward or forward (up to ±8×) |
| `K+J` / `K+L` | Slow-jog 0.5× reverse or forward (`Alt+J` / `Alt+L`) |
| `[` / `]` | Decrease or increase playback speed (`0.25×`–`2.5×`) |
| `←` / `→` | Step 1 frame back or forward |
| `Shift+←` / `Shift+→` | Step 10 frames back or forward |
| `Alt+←` / `Alt+→` | Jump 5 seconds back or forward |
| `Home` / `End` | Jump to clip start or end |
| `G` | Jump to timecode, 8-digit NLE TC (`01021500`), or relative (`+30f`, `-2s`) |
| `I` / `O` / `X` | Set In / Set Out / Clear range (`Shift+I` / `Shift+O` jump to In / Out) |
| `Shift+L` | Toggle In / Out range loop |
| `Shift+Drag` (timeline) | Paint In / Out range |
| `Alt+Drag` (timeline) | Pan zoomed timeline (drag marker or range bar edges to re-time) |
| `+` / `-` / `0` | Zoom timeline in / out / fit |
| `↑` / `↓` | Jump to previous or next note |
| `Shift+↑` / `Shift+↓` | Jump to previous or next open note (Advanced Mode) |
| `E` / `R` / `Enter` | Edit / Reply (Advanced) / Open Cinema Lightbox on active note |
| `Shift+R` | Toggle Resolved on active note (Advanced Mode) |
| `C` / `Shift+C` | Pause & write note / re-pin composer draft to live playhead (`Alt+P` typing) |
| `Enter` (`Shift+Enter`) | Add note (new line); `Ctrl+Shift+Enter` adds & resumes playback |
| `1`–`2` (Easy) / `1`–`4` (Advanced) | Set note type or priority (`Alt+1–4` while typing) |
| `Alt+C` / `#sound` | Cycle or inline-tag category while typing (Advanced) |
| `D` / `Shift+D` | Draw on active note / start new drawing (`Alt+D` while typing) |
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
