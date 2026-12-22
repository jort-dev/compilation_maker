import './style.css';
import { state, on, emit, load, save, checkpoint, undo, redo, sortMarkers, newMarker, wipeState, prefs, setPref } from './state.js';
import { engine } from './audio.js';
import { dbPut, dbGet, dbKeys, dbDel, dbClear, K } from './db.js';
import { classify, importMedia, loadThumb, cacheBlob } from './media.js';
import { computeTimeline, segmentAt, suggestAspect, ASPECTS } from './segments.js';
import { Timeline } from './timeline.js';
import { Preview } from './preview.js';
import { MediaPanel } from './mediaPanel.js';
import { Inspector } from './inspector.js';
import { h, $, icon, iconBtn, fmtTime, pickFiles, isTyping, clamp } from './util.js';
import { actionFor, keyLabel } from './keys.js';
import { initTooltips, menu, toast, confirmDialog, modalOpen, popoverOpen, closePopover } from './ui.js';
import { showShortcuts, showExport, beatPopover, shiftPopover, exportMarkers, importMarkers } from './dialogs.js';
import { samplePhotos, sampleVideos, sampleSong } from './samples.js';

// ---------------------------------------------------------------- timeline cache
let tlCache = null;
const getTimeline = () => {
  if (!engine.buffer) return null;
  if (!tlCache) tlCache = computeTimeline(engine.duration);
  return tlCache;
};
const invalidateTl = () => { tlCache = null; timeline.invalidate(); needsDraw = true; };
['markers', 'markers-live', 'media', 'settings', 'song'].forEach((e) => on(e, invalidateTl));
on('selection', () => { timeline.invalidate(); needsDraw = true; updateSelectionTools(); });
on('beats', () => timeline.invalidate());

// ---------------------------------------------------------------- layout
initTooltips();
const app = $('#app');
const songSlot = h('div.song-slot');
const topActions = h('div.top-actions');
const header = h('header.topbar', null,
  h('div.brand', null, h('span.logo', { html: LOGO_SVG() }), h('span.brand-name', null, 'Compilation Maker')),
  songSlot, topActions);

const mediaHost = h('aside.media-panel');
const previewCanvas = h('canvas.preview-canvas');
const markFlash = h('div.mark-flash');
const previewBox = h('div.preview-box', null, previewCanvas, markFlash);
const kbdFor = (id) => h('kbd', { dataset: { keyFor: id } }, keyLabel(id));
const markHint = h('div.mark-hint', null, kbdFor('tap'), 'tap on the beat', h('span.muted', null, '·'), kbdFor('mark'), 'stop');
const startHint = h('div.start-hint', null, kbdFor('mark'), 'start tapping cuts', h('span.muted', null, 'or'),
  h('button.link-btn', { type: 'button', onclick: (e) => { if (engine.buffer) beatPopover(e.currentTarget); } }, icon('wand', 14), 'auto beats'));
const stageInfo = h('div.stage-info');
const stageBar = h('div.stage-bar');
const stage = h('section.stage', null, h('div.preview-wrap', null, previewBox, markHint, startHint), stageBar);
const inspHost = h('aside.inspector');
const workspace = h('main.workspace', null, mediaHost, stage, inspHost);

const transport = h('div.transport');
const tlHost = h('div.timeline-host');
const tlEmpty = h('button.tl-empty', { type: 'button', onclick: () => addSong() }, icon('music', 20), h('strong', null, 'Add music'), h('span.muted', null, 'MP3 or any audio file'));
const dock = h('footer.dock', null, transport, h('div.timeline-wrap', null, tlHost, tlEmpty));

const hero = buildHero();
const dropOverlay = h('div.drop-overlay', null, h('div.drop-overlay-inner', null, icon('upload', 36), h('strong', null, 'Drop to add'), h('span', null, 'music · photos · videos')));
app.append(header, workspace, dock, hero, dropOverlay);

const preview = new Preview(previewCanvas);
preview.onNeedRedraw = () => { needsDraw = true; };
const timeline = new Timeline(tlHost, {
  getTimeline,
  onSeek: (t, scrubbing) => seek(t, scrubbing),
  onSelectItem: (id, e) => { panel.select(id, e); panel.reveal(id); },
});
const panel = new MediaPanel(mediaHost, { onAdd: () => addMedia(), onSamples: () => addSamples(false), onRemove: removeMedia, onActivate: (id) => jumpToItem(id), onAllSettings: () => inspector.toggleAll() });
const inspector = new Inspector(inspHost, { onRemove: removeMedia, onMove: (ids, pos) => panel.moveTo(ids, pos), getTimeline });

// ---------------------------------------------------------------- hero (empty state)
function buildHero() {
  const step = (ic, label, cls = '') => h('div.hero-step' + cls, null, h('div.hero-ic', null, icon(ic, 26)), h('span', null, label));
  return h('div.hero', null,
    h('div.hero-inner', null,
      h('div.hero-flow', null,
        step('music', 'Music'), h('span.hero-plus', null, '+'),
        step('image', 'Photos & videos'), h('span.hero-plus', null, icon('arrowRight', 18)),
        h('div.hero-step.beat', null, h('div.hero-ic.beat-ic', null, h('span'), h('span'), h('span'), h('span')), h('span', null, 'Tap the beat')),
        h('span.hero-plus', null, icon('arrowRight', 18)),
        h('a.hero-step.out', { href: 'https://youtu.be/jPan651rVMs', target: '_blank', rel: 'noopener noreferrer',
          'data-tip': 'Example and inspiration: Gimme Love by Joji (YouTube, opens in a new tab)' },
          h('div.hero-ic', null, icon('clapper', 26), icon('play', 26)), h('span', null, 'MP4'))),
      h('h1', null, 'Photos & videos, cut on the beat.'),
      h('div.hero-cards', null,
        h('button.drop-card', { type: 'button', onclick: () => addSong() }, icon('music', 30), h('strong', null, 'Add music'), h('span.muted', null, 'MP3')),
        h('button.drop-card', { type: 'button', onclick: () => addMedia() }, icon('image', 30), h('strong', null, 'Add photos & videos'), h('span.muted', null, 'or drop anywhere'))),
      h('button.btn.ghost', { type: 'button', onclick: () => addSamples(true) }, icon('sparkles', 16), 'Try with generated samples')));
}

// ---------------------------------------------------------------- header + transport
function renderHeader() {
  songSlot.replaceChildren();
  if (state.song) {
    const chip = h('button.song-chip', { type: 'button', 'data-tip': 'Music' }, icon('music', 15), h('span.song-name', null, state.song.name), h('span.muted', null, fmtTime(state.song.duration, false)), icon('chevronDown', 14));
    chip.onclick = () => menu(chip, [
      { label: 'Replace music', icon: 'upload', onClick: addSong },
      { label: 'Remove music', icon: 'trash', danger: true, onClick: removeSong },
    ], { align: 'center' });
    songSlot.append(chip);
  }
  const exportBtn = h('button.btn.primary', { type: 'button', 'data-tip': 'Export video', 'data-key-action': 'export', onclick: showExport }, icon('download', 16), h('span', null, 'Export'));
  exportBtn.disabled = !state.song || !state.media.length;
  const moreBtn = iconBtn('more', 'Project');
  moreBtn.onclick = () => menu(moreBtn, [
    { label: 'Add music', icon: 'music', onClick: addSong },
    { label: 'Add photos & videos', icon: 'image', onClick: addMedia },
    { label: 'Generate sample media', icon: 'sparkles', onClick: () => addSamples(false) },
    { sep: true },
    { label: 'Undo', icon: 'undo', hint: keyLabel('undo'), onClick: doUndo },
    { label: 'Redo', icon: 'redo', hint: keyLabel('redo'), onClick: doRedo },
    { sep: true },
    { heading: 'App settings' },
    { label: 'Click an item to jump to it', icon: 'target', toggle: prefs.jumpOnClick, tip: 'Clicking an item in the media list moves the playhead to where it shows',
      onClick: (v) => setPref('jumpOnClick', v) },
    { sep: true },
    { label: 'Start over', icon: 'reset', danger: true, onClick: clearProject },
  ], { align: 'end' });
  topActions.replaceChildren(iconBtn('keyboard', 'Keyboard shortcuts', showShortcuts, { action: 'shortcuts' }), moreBtn, exportBtn);
}

const playBtn = iconBtn('play', 'Play', () => togglePlay(), { action: 'play', cls: 'play', size: 20 });
const markBtn = h('button.mark-btn', { type: 'button', 'data-tip': 'Start marking cuts', 'data-key-action': 'mark', onclick: () => toggleMarking() }, h('span.rec-dot'), h('span.mark-label', null, 'Mark'));
const timeEl = h('div.time', null, h('span.time-cur'), h('span.time-total.muted'));
const cutsEl = h('span.cuts-count.muted');
const selTools = h('div.sel-tools');
const cutsMenuBtn = iconBtn('more', 'Cuts');
cutsMenuBtn.onclick = () => menu(cutsMenuBtn, [
  { label: 'Automatic beats…', icon: 'wand', onClick: () => beatPopover(cutsMenuBtn), disabled: !engine.buffer },
  { label: 'Shift cuts…', icon: 'shift', onClick: () => shiftPopover(cutsMenuBtn, shiftMarkers), disabled: !state.markers.length },
  { sep: true },
  { label: 'Import cuts (YAML)', icon: 'upload', onClick: () => importMarkers() },
  { label: 'Export cuts (YAML)', icon: 'download', onClick: exportMarkers, disabled: !state.markers.length },
  { sep: true },
  { label: 'Select all cuts', icon: 'check', hint: keyLabel('selectAll'), onClick: selectAllMarkers },
  { label: 'Delete cuts after playhead', icon: 'scissors', onClick: () => clearMarkers(engine.time()) },
  { label: 'Delete all cuts', icon: 'trash', danger: true, onClick: () => clearMarkers(-1) },
], { side: 'top', align: 'end' });
const zoomOut = iconBtn('zoomOut', 'Zoom out', () => timeline.zoom(1 / 1.5), { action: 'zoomOut' });
const zoomFit = iconBtn('fit', 'Fit song', () => timeline.fit(), { action: 'fit' });
const zoomIn = iconBtn('zoomIn', 'Zoom in', () => timeline.zoom(1.5), { action: 'zoomIn' });
transport.append(
  h('div.tp-left', null, playBtn, markBtn, timeEl, cutsEl),
  selTools,
  h('div.tp-right', null, cutsMenuBtn, h('span.vsep'), zoomOut, zoomFit, zoomIn));

function renderStageBar() {
  const sugg = suggestAspect();
  const cur = state.settings.aspect || sugg;
  const aspectBtn = h('button.chip', { type: 'button', 'data-tip': 'Aspect ratio', 'data-tip-pos': 'top' }, icon('ratio', 14), cur, icon('chevronDown', 12));
  aspectBtn.onclick = () => menu(aspectBtn, ASPECTS.map((a) => ({
    label: a + (a === sugg ? '  · suggested' : ''), checked: a === cur,
    onClick: () => { state.settings.aspect = a === sugg ? null : a; emit('settings'); },
  })), { side: 'top', align: 'center' });
  const fitBtn = h('button.chip', { type: 'button', 'data-tip': state.settings.fit === 'cover' ? 'Fill frame (crop). Click to fit' : 'Fit inside (blur). Click to fill', 'data-tip-pos': 'top' },
    icon(state.settings.fit === 'cover' ? 'fit' : 'image', 14), state.settings.fit === 'cover' ? 'Fill' : 'Fit');
  fitBtn.onclick = () => { state.settings.fit = state.settings.fit === 'cover' ? 'contain' : 'cover'; emit('settings'); };
  const blurOn = state.settings.blur !== false;
  const blurBtn = h('button.chip' + (blurOn ? '' : '.off'), { type: 'button', 'data-tip': blurOn ? 'Blurred background: on. Click to turn off for all items' : 'Blurred background: off (black bars). Click to turn on', 'data-tip-pos': 'top' },
    icon('droplet', 14), 'Blur');
  blurBtn.onclick = () => { state.settings.blur = !blurOn; emit('settings'); };
  stageBar.replaceChildren(aspectBtn, fitBtn, state.settings.fit === 'contain' ? blurBtn : '', h('div.grow'), stageInfo);
}

function updateTransport() {
  playBtn.replaceChildren(icon(engine.playing ? 'pause' : 'play', 20));
  playBtn.dataset.tip = engine.playing ? 'Pause' : 'Play';
  markBtn.classList.toggle('on', marking);
  markBtn.dataset.tip = marking ? 'Stop marking' : 'Start marking cuts';
  markBtn.querySelector('.mark-label').textContent = marking ? 'Marking' : 'Mark';
  document.body.classList.toggle('is-marking', marking);
  document.body.classList.toggle('show-start-hint', !marking && !!engine.buffer && state.media.length > 0 && state.markers.length === 0);
  const n = state.markers.length;
  cutsEl.textContent = n ? `${n} cut${n === 1 ? '' : 's'}` : '';
  timeEl.querySelector('.time-total').textContent = engine.buffer ? ' / ' + fmtTime(engine.duration, false) : '';
  for (const b of [playBtn, markBtn, cutsMenuBtn, zoomIn, zoomOut, zoomFit]) b.disabled = !engine.buffer;
}

function updateSelectionTools() {
  const n = state.ui.selMarkers.length;
  if (!n) { selTools.replaceChildren(); return; }
  selTools.replaceChildren(
    h('span.sel-count', null, `${n} selected`),
    iconBtn('chevronLeft', '1 frame earlier', () => nudgeSelected(-1), { action: 'nudgeBack' }),
    iconBtn('chevronRight', '1 frame later', () => nudgeSelected(1), { action: 'nudgeFwd' }),
    iconBtn('trash', 'Delete', deleteSelectedMarkers, { action: 'delete' }),
    iconBtn('x', 'Deselect', () => { state.ui.selMarkers = []; emit('selection'); }, { key: 'Esc' }));
}

function updateEmptyStates() {
  const empty = !state.song && !state.media.length;
  document.body.classList.toggle('is-empty', empty);
  document.body.classList.toggle('no-song', !state.song);
  renderHeader();
  renderStageBar();
  updateTransport();
  requestAnimationFrame(layoutPreview);
}
on('song', updateEmptyStates);
on('media', updateEmptyStates);
on('settings', () => { renderStageBar(); preview.clearPhotos(); layoutPreview(); });
on('markers', updateTransport);
on('keymap', () => { document.querySelectorAll('kbd[data-key-for]').forEach((k) => { k.textContent = keyLabel(k.dataset.keyFor); }); });

// ---------------------------------------------------------------- preview sizing
function layoutPreview() {
  const wrap = previewBox.parentElement.getBoundingClientRect();
  preview.setSize(Math.max(50, wrap.width - 32), Math.max(50, wrap.height - 24));
  needsDraw = true;
}
new ResizeObserver(layoutPreview).observe(stage);

// ---------------------------------------------------------------- playback
let marking = false;
let needsDraw = true;
let lastSeg = null;

function togglePlay() {
  if (!engine.buffer) return;
  if (engine.playing) {
    engine.pause();
    if (marking) marking = false;
    state.ui.playhead = engine.time();
    emit('ui');
  } else {
    if (engine.time() >= engine.duration - 0.05) engine.seek(0);
    engine.play();
  }
  updateTransport();
  needsDraw = true;
}

function toggleMarking() {
  if (!engine.buffer) return;
  if (marking) {
    marking = false;
    engine.pause();
    state.ui.playhead = engine.time();
    emit('ui');
  } else {
    marking = true;
    if (!engine.playing) {
      if (engine.time() >= engine.duration - 0.05) engine.seek(0);
      engine.play();
    }
  }
  updateTransport();
}

engine.onEnded = () => { marking = false; updateTransport(); needsDraw = true; };

function seek(t, scrubbing = false) {
  engine.seek(t);
  if (!engine.playing) state.ui.playhead = t;
  if (!scrubbing) emit('ui');
  needsDraw = true;
}

function addMarkAt(t) {
  checkpoint();
  const m = newMarker(clamp(t, 0, engine.duration));
  state.markers.push(m);
  sortMarkers();
  emit('markers');
  timeline.flash(m.id);
  markFlash.classList.remove('go');
  void markFlash.offsetWidth;
  markFlash.classList.add('go');
}

// ---------------------------------------------------------------- markers ops
function nudgeSelected(frames) {
  const sel = new Set(state.ui.selMarkers);
  if (!sel.size) {
    // step the playhead by one frame instead
    seek(clamp(engine.time() + frames / state.settings.fps, 0, engine.duration));
    return;
  }
  checkpoint();
  const d = frames / state.settings.fps;
  for (const m of state.markers) if (sel.has(m.id)) m.t = clamp(Math.round((m.t + d) * state.settings.fps) / state.settings.fps, 0, engine.duration);
  sortMarkers();
  emit('markers');
  const first = state.markers.find((m) => sel.has(m.id));
  if (first) { timeline.reveal(first.t); if (!engine.playing) seek(first.t); }
}

function shiftMarkers(dt, onlySet) {
  for (const m of state.markers) if (!onlySet || onlySet.has(m.id)) m.t = clamp(m.t + dt, 0, engine.duration);
  sortMarkers();
  emit('markers');
  toast(`Shifted ${dt > 0 ? '+' : ''}${Math.round(dt * 1000)} ms`, { ms: 1200 });
}

function deleteSelectedMarkers() {
  const sel = new Set(state.ui.selMarkers);
  if (!sel.size) return;
  checkpoint();
  state.markers = state.markers.filter((m) => !sel.has(m.id));
  state.ui.selMarkers = [];
  emit('markers');
  emit('selection');
}

function selectAllMarkers() {
  state.ui.selMarkers = state.markers.map((m) => m.id);
  emit('selection');
}

function clearMarkers(after) {
  if (!state.markers.length) return;
  checkpoint();
  const n = state.markers.length;
  state.markers = state.markers.filter((m) => m.t <= after);
  state.ui.selMarkers = [];
  emit('markers');
  emit('selection');
  toast(`Deleted ${n - state.markers.length} cuts`, { action: { label: 'Undo', fn: doUndo } });
}

/** Media panel click: move the playhead to where the item shows (again: its next appearance). */
function jumpToItem(id) {
  if (!prefs.jumpOnClick || !engine.buffer) return;
  const tl = getTimeline();
  if (!tl) return;
  const segs = tl.segments.filter((s) => s.item?.id === id);
  if (!segs.length) { toast('Not in the video yet: add more cuts', { ms: 1600 }); return; }
  const t = engine.time();
  const cur = segmentAt(tl, t);
  const target = (cur?.item?.id === id && segs.find((s) => s.start > t + 1e-6)) || segs[0];
  seek(target.start);
  timeline.reveal(target.start);
}

function jumpMarker(dir) {
  const t = engine.time();
  const ms = state.markers;
  const target = dir > 0 ? ms.find((m) => m.t > t + 0.002) : [...ms].reverse().find((m) => m.t < t - 0.002);
  if (target) { seek(target.t); timeline.reveal(target.t); }
  else seek(dir > 0 ? engine.duration : 0);
}

function doUndo() { if (undo()) toast('Undone', { ms: 900 }); }
function doRedo() { if (redo()) toast('Redone', { ms: 900 }); }
document.addEventListener('gs-undo', doUndo);

// ---------------------------------------------------------------- files
async function addSong(file) {
  if (!file) [file] = await pickFiles('audio/*,.mp3,.wav,.m4a,.ogg,.flac', false);
  if (!file) return;
  try {
    await engine.load(file);
  } catch (e) {
    console.error(e);
    toast('Could not read that audio file', { type: 'error' });
    return;
  }
  await dbPut(K.song, file);
  const replacing = !!state.song;
  state.song = { name: file.name, size: file.size, duration: engine.duration };
  state.beats = null;
  state.ui.playhead = 0;
  state.ui.pxPerSec = 0;
  if (replacing && state.markers.some((m) => m.t > engine.duration)) {
    state.markers = state.markers.filter((m) => m.t <= engine.duration);
  }
  emit('song');
  emit('beats');
  emit('markers');
  timeline.resize();
  toast(`Press ${keyLabel('mark') || 'Mark'}, then tap ${keyLabel('tap') || 'the beat'} on the beat`, { ms: 4000 });
}

async function removeSong() {
  const ok = await confirmDialog('Remove music?', 'Your cuts stay, so you can load the song again.', { ok: 'Remove', danger: true });
  if (!ok) return;
  engine.unload();
  marking = false;
  await dbDel(K.song);
  state.song = null;
  state.beats = null;
  emit('song');
  emit('beats');
}

let importing = false;
async function addMedia(files) {
  if (!files) files = await pickFiles('image/*,video/*,.heic,.mov', true);
  if (!files?.length || importing) return;
  importing = true;
  const t = toastProgress(`Adding ${files.length} files…`);
  try {
    const items = await importMedia(files, (d, n) => t.set(`Adding ${d}/${n}…`, d / n));
    if (!items.length) { toast('No usable photos or videos found', { type: 'error' }); return; }
    checkpoint();
    state.media.push(...items);
    emit('media');
    if (!state.manualOrder && state.sortKey && state.sortKey !== 'shuffle') await panel.sort(state.sortKey);
    const lives = items.filter((m) => m.live).length;
    toast(`Added ${items.length} item${items.length === 1 ? '' : 's'}` + (lives ? ` · ${lives} live photo${lives === 1 ? '' : 's'}` : ''));
  } finally {
    t.done();
    importing = false;
  }
}

async function removeMedia(ids) {
  const set = new Set(ids);
  checkpoint();
  state.media = state.media.filter((m) => !set.has(m.id));
  state.ui.selMedia = state.ui.selMedia.filter((id) => !set.has(id));
  preview.forget(ids);
  emit('media');
  emit('selection');
  toast(`Removed ${ids.length} item${ids.length === 1 ? '' : 's'}`, { action: { label: 'Undo', fn: doUndo } });
}

async function addSamples(withSong) {
  const t = toastProgress('Generating samples…');
  try {
    if (withSong && !state.song) {
      t.set('Composing a beat…', 0.1);
      await addSong(await sampleSong());
    }
    t.set('Drawing photos…', 0.3);
    const photos = await samplePhotos(10);
    t.set('Rendering clips…', 0.6);
    let videos = [];
    try { videos = await sampleVideos(3); } catch (e) { console.warn('sample videos failed', e); }
    t.done();
    await addMedia([...photos, ...videos]);
  } finally {
    t.done();
  }
}

function toastProgress(text) {
  const el = h('div.busy', null, h('span.spinner'), h('span.busy-text', null, text), h('div.progress.tiny', null, h('div.progress-fill')));
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  return {
    set(tx, p) { el.querySelector('.busy-text').textContent = tx; if (p != null) el.querySelector('.progress-fill').style.width = p * 100 + '%'; },
    done() { el.classList.remove('show'); setTimeout(() => el.remove(), 200); },
  };
}

async function clearProject() {
  const ok = await confirmDialog('Start over?', 'This removes the music, all media and all cuts from this browser.', { ok: 'Start over', danger: true });
  if (!ok) return;
  engine.unload();
  await dbClear();
  wipeState();
  location.reload();
}

// drag & drop anywhere
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('drop-active'); } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('drop-active'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('drop-active');
  const files = [...(e.dataTransfer?.files || [])];
  const yaml = files.find((f) => /\.ya?ml$/i.test(f.name));
  if (yaml) { await importMarkers(yaml); return; }
  const { audio, media } = classify(files);
  if (audio.length) await addSong(audio[0]);
  if (media.length) await addMedia(media);
});

// ---------------------------------------------------------------- keyboard
const ACTIONS_RUN = {
  tap: (e) => {
    if (e.repeat) return;
    if (document.activeElement?.tagName === 'BUTTON') document.activeElement.blur();
    if (marking) addMarkAt(engine.time(e.timeStamp) - state.settings.markOffsetMs / 1000);
    else togglePlay();
  },
  mark: () => toggleMarking(),
  play: () => togglePlay(),
  start: () => { seek(0); timeline.reveal(0); },
  end: () => { seek(engine.duration); timeline.reveal(engine.duration); },
  back: () => seekBy(-1),
  fwd: () => seekBy(1),
  backFar: () => seekBy(-5),
  fwdFar: () => seekBy(5),
  prevCut: () => jumpMarker(-1),
  nextCut: () => jumpMarker(1),
  nudgeBack: () => nudgeSelected(-1),
  nudgeFwd: () => nudgeSelected(1),
  nudgeBackFar: () => nudgeSelected(-10),
  nudgeFwdFar: () => nudgeSelected(10),
  delete: () => {
    if (state.ui.selMarkers.length) deleteSelectedMarkers();
    else if (state.ui.selMedia.length) removeMedia([...state.ui.selMedia]);
  },
  selectAll: () => selectAllMarkers(),
  zoomIn: () => timeline.zoom(1.5),
  zoomOut: () => timeline.zoom(1 / 1.5),
  fit: () => timeline.fit(),
  undo: () => doUndo(),
  redo: () => doRedo(),
  export: () => showExport(),
  shortcuts: () => showShortcuts(),
};

function seekBy(d) {
  seek(clamp(engine.time() + d, 0, engine.duration));
  timeline.reveal(engine.time());
}

window.addEventListener('keydown', (e) => {
  if (isTyping(e)) return;
  if (modalOpen()) return;
  if (e.key === 'Escape') {
    if (marking) toggleMarking();
    else if (popoverOpen()) closePopover();
    else if (state.ui.selMarkers.length) { state.ui.selMarkers = []; emit('selection'); }
    else if (state.ui.selMedia.length) { state.ui.selMedia = []; emit('selection'); }
    else if (inspector.all) inspector.toggleAll(false);
    return;
  }
  const action = actionFor(e);
  if (!action) return;
  // while a popover is open only the tap key works (so marking keeps going)
  if (popoverOpen() && action !== 'tap') return;
  e.preventDefault();
  ACTIONS_RUN[action]?.(e);
}, false);
// ---------------------------------------------------------------- render loop
let lastTimeText = '';
function frame() {
  const t = engine.time();
  if (engine.playing) {
    timeline.follow(t);
    needsDraw = true;
  }
  timeline.draw(t);
  if (needsDraw) {
    needsDraw = false;
    const tl = getTimeline();
    const seg = preview.render(tl, t, engine.playing);
    const id = seg?.item?.id || null;
    if (seg !== lastSeg) {
      lastSeg = seg;
      panel.setCurrent(id);
      stageInfo.textContent = seg && tl ? `${seg.i + 1} / ${tl.segments.length}` : '';
    }
  }
  const tt = fmtTime(t);
  if (tt !== lastTimeText) { lastTimeText = tt; timeEl.querySelector('.time-cur').textContent = tt; }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- boot
async function boot() {
  const had = load();
  renderHeader();
  renderStageBar();
  panel.render();
  inspector.render();
  updateSelectionTools();
  updateEmptyStates();
  requestAnimationFrame(frame);
  if (!had) return;
  // restore song
  if (state.song) {
    try {
      const blob = await dbGet(K.song);
      if (blob) {
        await engine.load(blob);
        engine.seek(Math.min(state.ui.playhead || 0, engine.duration));
      } else state.song = null;
    } catch (e) {
      console.warn('restore song failed', e);
      state.song = null;
    }
    emit('song');
    timeline.resize();
  }
  // preload thumbnails, then drop orphaned blobs (removed items kept for undo until reload)
  await Promise.all(state.media.map((m) => loadThumb(m.id)));
  emit('selection'); // re-render inspector/grid now that thumbnails are decoded
  timeline.invalidate();
  needsDraw = true;
  const keep = new Set([K.song]);
  for (const m of state.media) { keep.add(K.file(m.id)); keep.add(K.thumb(m.id)); keep.add(K.live(m.id)); }
  const keys = await dbKeys();
  for (const k of keys) if (!keep.has(k)) dbDel(k);
}

window.addEventListener('beforeunload', () => { state.ui.playhead = engine.time(); localStorage.setItem('compilation_maker:v1', JSON.stringify(state)); });
void cacheBlob; void save;
boot();

function LOGO_SVG() {
  return '<svg viewBox="0 0 64 64" width="26" height="26" aria-hidden="true"><rect width="64" height="64" rx="16" fill="#32a852"/><g fill="#fff"><rect x="12" y="25" width="6" height="14" rx="3"/><rect x="22" y="17" width="6" height="30" rx="3"/><rect x="32" y="22" width="6" height="20" rx="3"/><path d="M44 21.5v21a1.5 1.5 0 0 0 2.3 1.3l9.4-10.5a1.5 1.5 0 0 0 0-1.9l-9.4-11.2A1.5 1.5 0 0 0 44 21.5z"/></g></svg>';
}
