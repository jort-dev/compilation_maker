// Global project state, change events, persistence (localStorage) and undo/redo.
import { debounce, uid } from './util.js';

const LS_KEY = 'compilation_maker:v1';

export const DEFAULT_ITEM = Object.freeze({
  zoom: true,       // photos: slow zoom in
  zoomAmount: 0.12, // photos: how far the slow zoom goes over the slot (0.12 = +12%)
  zoomCurve: 'soft',// photos: linear | soft | out | inout
  blur: true,       // blurred background behind the item in Fit mode (also needs the global setting)
  useLive: true,    // live/motion photos: use the video part
  trimStart: 0,     // videos: seconds
  trimEnd: null,    // videos: seconds (null = end of clip)
  longer: 'slow',   // segment longer than clip: slow | loop | bounce | freeze
  shorter: 'cut',   // segment shorter than clip: cut | speed
});

export const DEFAULT_SETTINGS = Object.freeze({
  fps: 30,
  aspect: null,     // null = follow suggestion, else '16:9' etc.
  res: 1080,        // short side in px
  fit: 'cover',     // cover | contain (blurred background)
  blur: true,       // contain: fill the bars with a blurred copy (per item too)
  endMode: 'item',  // item (after last item done) | song (hold until song end) | marker (end at last marker)
  photoMax: 2,      // seconds a photo shows in the final segment when endMode = item
  intro: 'song',    // song (start at 0) | first (start video at first marker)
  runOut: 'repeat', // more segments than media: repeat | end
  markOffsetMs: 0,  // reaction-delay compensation subtracted from new marks
  snap: true,       // snap dragged markers to detected beats
  itemDefaults: {}, // item settings chosen in "All items": applied to newly added items too
});

function fresh() {
  return {
    song: null,       // {name, size, duration}
    media: [],        // [{id, name, size, date, type:'photo'|'video', w, h, duration, live:{duration,w,h}|null, s:{...DEFAULT_ITEM}}]
    manualOrder: false,
    sortKey: null,
    markers: [],      // [{id, t}] sorted by t (seconds)
    beats: null,      // {bpm, times:[...] }
    settings: { ...DEFAULT_SETTINGS },
    ui: { pxPerSec: 0, scroll: 0, playhead: 0, selMedia: [], selMarkers: [] },
  };
}

export const state = fresh();

// ---- app preferences (per browser, not part of the project; survive "Start over") ----
const PREFS_KEY = 'compilation_maker:prefs';
export const DEFAULT_PREFS = Object.freeze({
  jumpOnClick: true, // clicking an item in the media panel moves the playhead to it
  keymap: {},        // keyboard shortcut overrides, see keys.js
});
export const prefs = (() => {
  try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return { ...DEFAULT_PREFS }; }
})();
export function setPref(k, v) {
  prefs[k] = v;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

// ---- events ----
const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function emit(evt, data) {
  listeners.get(evt)?.forEach((fn) => fn(data));
  if (evt !== 'any') listeners.get('any')?.forEach((fn) => fn(evt));
  if (PERSISTED_EVENTS.has(evt)) save();
}
const PERSISTED_EVENTS = new Set(['song', 'media', 'markers', 'settings', 'ui', 'beats', 'selection']);

// ---- persistence ----
export const save = debounce(() => {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('save failed', e);
  }
}, 250);

export function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    const f = fresh();
    Object.assign(state, f, s);
    state.settings = { ...f.settings, ...(s.settings || {}) };
    state.ui = { ...f.ui, ...(s.ui || {}) };
    state.media = (state.media || []).map((m) => ({ ...m, s: { ...DEFAULT_ITEM, ...(m.s || {}) } }));
    state.markers = (state.markers || []).filter((m) => m && isFinite(m.t));
    return true;
  } catch (e) {
    console.warn('load failed', e);
    return false;
  }
}

export function wipeState() {
  localStorage.removeItem(LS_KEY);
  Object.assign(state, fresh());
}

// ---- markers helpers ----
export const sortMarkers = () => state.markers.sort((a, b) => a.t - b.t);
export const newMarker = (t) => ({ id: uid(), t });

// ---- undo / redo (markers + media list) ----
const undoStack = [];
const redoStack = [];
const snap = () => JSON.stringify({ markers: state.markers, media: state.media, manualOrder: state.manualOrder, sortKey: state.sortKey });

export function checkpoint() {
  undoStack.push(snap());
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
}

function restore(json) {
  const s = JSON.parse(json);
  state.markers = s.markers;
  state.media = s.media;
  state.manualOrder = s.manualOrder;
  state.sortKey = s.sortKey;
  const ids = new Set(state.media.map((m) => m.id));
  state.ui.selMedia = state.ui.selMedia.filter((id) => ids.has(id));
  const mids = new Set(state.markers.map((m) => m.id));
  state.ui.selMarkers = state.ui.selMarkers.filter((id) => mids.has(id));
  emit('markers');
  emit('media');
  emit('selection');
}

export function undo() {
  if (!undoStack.length) return false;
  redoStack.push(snap());
  restore(undoStack.pop());
  return true;
}
export function redo() {
  if (!redoStack.length) return false;
  undoStack.push(snap());
  restore(redoStack.pop());
  return true;
}

// ---- derived helpers ----
export const itemById = (id) => state.media.find((m) => m.id === id);

/** Whether an item plays as video in the compilation (video file, or live photo with useLive on). */
export const playsAsVideo = (m) => m.type === 'video' || (!!m.live && m.s.useLive);

/** Duration of the underlying clip used in the compilation (seconds) */
export const clipDuration = (m) => (m.type === 'video' ? m.duration : m.live?.duration) || 0;

/** Usable [start, end] of the clip after trimming */
export function clipRange(m) {
  const d = clipDuration(m);
  const a = Math.min(Math.max(0, m.s.trimStart || 0), Math.max(0, d - 0.05));
  let b = m.s.trimEnd == null ? d : Math.min(d, m.s.trimEnd);
  if (b <= a + 0.04) b = Math.min(d, a + 0.04);
  return [a, b];
}

/** Display dims of the item as it appears in the compilation */
export function itemDims(m) {
  if (m.type === 'photo' && m.live && m.s.useLive && m.live.w) return { w: m.live.w, h: m.live.h };
  return { w: m.w || 1, h: m.h || 1 };
}
