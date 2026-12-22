# AGENTS.md — Compilation Maker

## What it is
Compilation Maker makes a photo/video compilation cut on the beat of a song: a slideshow in the rhythm of the music.
The user loads an MP3 and photos/videos, taps Space while the song plays (or runs automatic beat detection) to place
cuts, and exports an MP4 where the next item starts exactly on each cut. Everything runs locally in Chrome
(desktop). It works offline, and the build is one standalone file: `dist/compilation_maker.html`.

## Working rules
- Use git. After every prompt/task: `git add -A`, `git commit` with a clear message, then **`git push`**.
  Remote: GitHub `jort-dev/compilation_maker` (public), branch `main`.
- GitHub Pages: https://jort-dev.github.io/compilation_maker/ (it redirects to `compilation_maker.html`). It's deployed by `.github/workflows/pages.yml` on every push to `main`.
  The workflow publishes the **committed** `dist/compilation_maker.html` (no build in CI), plus `favicon.svg` and a redirecting `index.html`. So always build before committing, or the live site will be stale.
- `README.md`: the title, the live link and one line. Keep it that short.
- Keep this file current. Update "What it is" when features change (keep it short), and record project-wide decisions under "Decisions".
- Run `npm run build` before committing, and commit the built `dist/compilation_maker.html` too (it is the deliverable).

## Commands
- `npm run dev`: dev server
- `npm run build`: builds `dist/compilation_maker.html` (vite + vite-plugin-singlefile, renamed from index.html in `vite.config.js`)

## Layout (`src/`)
- `main.js`: layout, wiring, keyboard shortcuts, render loop, file import, boot/restore
- `state.js`: project state, events (`on`/`emit`), localStorage persistence, undo/redo, item helpers
- `db.js`: IndexedDB for binaries (song, media files, live-photo videos, thumbnails)
- `audio.js`: Web Audio playback engine + waveform peaks
- `segments.js`: timeline math shared by preview and export (frame-quantized segments, clip time mapping, aspect suggestion)
- `compose.js`: draws one frame (fill/fit, blurred background, slow zoom). Shared by preview and export
- `preview.js`: live canvas preview (pooled `<video>` elements, photo bitmap cache)
- `render.js`: MP4 export (mediabunny + WebCodecs)
- `timeline.js`: canvas timeline (ruler, thumbnail strip, waveform, cut markers, drag/select/zoom)
- `mediaPanel.js`: media grid, selection, drag-to-reorder, sorting
- `inspector.js`: per-item and bulk settings (zoom on/speed/curve, blur, live photo, trim, too short/long behaviour, position)
- `keys.js`: configurable shortcuts (actions, default bindings, combo parsing, overrides in prefs)
- `dialogs.js`: export dialog, shortcut editor, beat detection popover, shift popover, YAML import/export
- `beats.js`: offline beat detection (spectral flux, autocorrelation tempo, DP beat tracking)
- `media.js`: import, thumbnails, motion-photo extraction, EXIF date, runtime caches
- `samples.js`: generated sample photos (identicons), clips and a synthesized beat
- `ui.js`, `util.js`: tooltips, popovers, menus, modals, toasts, controls, icons, helpers

## Decisions
- **Name:** the app is "Compilation Maker" everywhere (title, file `compilation_maker.html`, storage keys `compilation_maker:*`, IndexedDB `compilation_maker`). The old name is gone, also from git history (repo recreated 2026-12-22).
- **Stack:** plain JavaScript + CSS, no framework. Vite only to bundle and inline everything. The single runtime dependency is `mediabunny` (MP4 muxing, decoding, WebCodecs encoding). No ffmpeg.wasm: too heavy, and it needs separate worker/wasm files.
- **Single file / offline:** no CDN, no runtime fetches, no external fonts (system font stack). The favicon is an inline SVG data URI (source: `favicon.svg`).
- **Design:** white theme, single accent `#32a852`. Minimal visible text: icons with tooltips (`data-tip="Label  Key"`), settings behind popovers, menus and the inspector. The empty state shows only the hero (music + media -> tap the beat -> MP4).
- **Frame accuracy:** cuts snap to the nearest output frame (`round(t*fps)`). Frame `f` shows the segment with the greatest start frame <= f. The preview and export share `computeTimeline`, `sampleItem` and `drawFrame`. Export decodes video frames at exact timestamps with `CanvasSink.canvasesAtTimestamps`.
- **Marking timing:** audio plays on the Web Audio thread (no stutter from UI work). Mark time = `getOutputTimestamp()` interpolated to the key event's `timeStamp`, minus the user's "reaction delay" setting.
- **Segments:** boundaries are `[start, ...cuts]`. Segment *i* shows item `i % N` (or the video ends when media runs out, if chosen). End modes: after the last item (video length, or photo max N s), song end, or the last cut.
- **Clip timing:** slot longer than clip: slow down (default) / loop / bounce / freeze. Slot shorter than clip: cut (default) / speed up. Trim is per item.
- **Live photos:** Google/Samsung motion photos are found by scanning a JPEG for an embedded `ftyp` MP4. Apple live photos are paired by base name (IMG_1.HEIC + IMG_1.MOV). Use motion is on by default.
- **Persistence:** JSON state in `localStorage` (`compilation_maker:v1`). Binaries go in IndexedDB. Removed items' blobs stay until the next load so undo works, then orphans are garbage-collected at boot.
- **Undo:** snapshot based (cuts + media list/settings), via `checkpoint()` before each change.
- **Markers file:** YAML `timestamps: [123, 456]` in ms. The filename is `<song name>.timestamps.yaml`.
- **Preview outside the video range** (before the start or after the end) shows the nearest edge frame, dimmed, instead of black.
- **Blurred background** (Fit mode): on when the global `settings.blur` AND the item's `s.blur` are on (both default on). The blur is drawn through `ctx.filter` into a ~200×200 canvas (big enough to stay GPU-backed; a tiny CPU canvas forced a GPU→CPU readback per video frame and made the preview stutter). Still images are blurred once and cached in a WeakMap.
- **Slow zoom:** per item `zoomAmount` (total zoom over the slot, default 0.12) and `zoomCurve` (linear/soft/out/inout, default soft). `zoomFor()` in `compose.js`.
- **Timeline pointer:** click/drag anywhere moves the playhead, also over unselected cut lines. Only selected cuts drag. Select a cut by its handle in the ruler, Shift/Ctrl+click, box select or Ctrl+A.
- **Menus/popovers** toggle: clicking the anchor button again closes them. Beat detection and Shift cuts live in the Cuts (⋯) menu.
- **App preferences** (per browser, not per project, survive Start over) live in `localStorage` `compilation_maker:prefs` (`prefs`/`setPref` in `state.js`), shown in the Project menu under "App settings". `jumpOnClick` (default on): clicking a media tile moves the playhead to it (again: its next appearance).
- **All items** (sliders button in the media panel header): the inspector edits every item at once, and each change is also stored in `settings.itemDefaults`, which new imports start from. An item whose value differs from `itemDefaults` (or `DEFAULT_ITEM`) counts as changed on its own: All items shows an "N own" badge per setting and a Keep those (default) / Overwrite choice; with Keep, a toast offers Overwrite afterwards.
- **Shortcuts** are all rebindable (Esc and mouse gestures are fixed) in the shortcuts dialog, stored as overrides in `prefs.keymap`. A key taken from another action is moved. Tooltips get the current key via `data-key-action`; never hardcode a key in UI text, use `keyLabel(id)`. Defaults: 0/Home jump to start, F fits the timeline.
- **Hero:** the MP4 step links to an example (Joji, Gimme Love on YouTube) in a new tab. This is the only outbound link; nothing is fetched.
- **Export bitrate** is `W*H*fps*0.1` bps (about 2.8 Mbps at 720p30, 6.2 Mbps at 1080p30). The export loop yields to the UI every ~50 ms.

## Verifying
- Frame accuracy check: export, then `ffmpeg -i out.mp4 -vf "select='gt(scene,0.25)',metadata=print:file=-" -an -f null -`. The scene-change pts (timebase 1/fps) must equal `round(marker*fps)`.
