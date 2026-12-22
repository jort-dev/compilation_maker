// Configurable keyboard shortcuts. Each action has default bindings; the user's changes are
// stored in the app preferences (prefs.keymap: {actionId: [combo, ...]}), not in the project.
//
// A combo is "Ctrl+Shift+Z", "Alt+K", "Space", "ArrowLeft", "0", "?". Shift is only part of the
// combo for letters, digits typed as such, and named keys (arrows, Home...): for symbols the
// character already says it ("?" is Shift+/ on most layouts). Escape is fixed (cancel/close).
import { prefs, setPref, emit } from './state.js';

export const ACTIONS = [
  { id: 'tap', group: 'Playback', label: 'Play / pause (tap a cut while marking)', keys: ['Space'] },
  { id: 'mark', group: 'Playback', label: 'Start / stop marking cuts', keys: ['M'] },
  { id: 'play', group: 'Playback', label: 'Play / pause', keys: ['K'] },
  { id: 'start', group: 'Playback', label: 'Jump to start', keys: ['0', 'Home'] },
  { id: 'end', group: 'Playback', label: 'Jump to end', keys: ['End'] },
  { id: 'back', group: 'Playback', label: 'Back 1 s', keys: ['ArrowLeft'] },
  { id: 'fwd', group: 'Playback', label: 'Forward 1 s', keys: ['ArrowRight'] },
  { id: 'backFar', group: 'Playback', label: 'Back 5 s', keys: ['Shift+ArrowLeft'] },
  { id: 'fwdFar', group: 'Playback', label: 'Forward 5 s', keys: ['Shift+ArrowRight'] },
  { id: 'prevCut', group: 'Playback', label: 'Previous cut', keys: ['['] },
  { id: 'nextCut', group: 'Playback', label: 'Next cut', keys: [']'] },
  { id: 'nudgeBack', group: 'Cuts', label: 'Selected cuts 1 frame earlier', keys: [','] },
  { id: 'nudgeFwd', group: 'Cuts', label: 'Selected cuts 1 frame later', keys: ['.'] },
  { id: 'nudgeBackFar', group: 'Cuts', label: 'Selected cuts 10 frames earlier', keys: ['<'] },
  { id: 'nudgeFwdFar', group: 'Cuts', label: 'Selected cuts 10 frames later', keys: ['>'] },
  { id: 'delete', group: 'Cuts', label: 'Delete selected cuts / items', keys: ['Delete', 'Backspace'] },
  { id: 'selectAll', group: 'Cuts', label: 'Select all cuts', keys: ['Ctrl+A'] },
  { id: 'zoomIn', group: 'Timeline & project', label: 'Zoom timeline in', keys: ['+', '='] },
  { id: 'zoomOut', group: 'Timeline & project', label: 'Zoom timeline out', keys: ['-', '_'] },
  { id: 'fit', group: 'Timeline & project', label: 'Fit whole song', keys: ['F'] },
  { id: 'undo', group: 'Timeline & project', label: 'Undo', keys: ['Ctrl+Z'] },
  { id: 'redo', group: 'Timeline & project', label: 'Redo', keys: ['Ctrl+Shift+Z', 'Ctrl+Y'] },
  { id: 'export', group: 'Timeline & project', label: 'Export video', keys: ['E'] },
  { id: 'shortcuts', group: 'Timeline & project', label: 'Keyboard shortcuts', keys: ['?'] },
];

/** Fixed mouse/keyboard gestures, shown for reference only. */
export const FIXED = [
  ['Esc', 'Stop marking / cancel drag / deselect / close'],
  ['Double-click', 'Add a cut on the timeline'],
  ['Click', 'Cut handle (top): select it. Anywhere else: move the playhead'],
  ['Drag', 'Selected cut: move it. Anywhere else: scrub'],
  ['Shift click', 'Select / deselect a cut'],
  ['Shift drag', 'Box-select cuts'],
  ['Alt drag', 'Move a cut without snapping to beats'],
  ['Ctrl wheel', 'Zoom at the mouse'],
];

const byId = new Map(ACTIONS.map((a) => [a.id, a]));
const MODS = ['Ctrl', 'Alt', 'Shift'];

/** Current bindings of an action */
export const bindings = (id) => prefs.keymap?.[id] ?? byId.get(id)?.keys ?? [];

let lookup = null;
function buildLookup() {
  lookup = new Map();
  for (const a of ACTIONS) for (const c of bindings(a.id)) lookup.set(c, a.id);
}

/** Combo string for a keydown event (null for a lone modifier) */
export function comboOf(e) {
  const k = e.key;
  if (!k || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Dead', 'Unidentified'].includes(k)) return null;
  const printable = k.length === 1 && k !== ' ';
  const alnum = /^[a-z0-9]$/i.test(k);
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey && (!printable || alnum)) mods.push('Shift');
  const name = k === ' ' ? 'Space' : printable ? k.toUpperCase() : k;
  return [...mods, name].join('+');
}

/** Action bound to a keydown event, or null */
export function actionFor(e) {
  if (!lookup) buildLookup();
  const c = comboOf(e);
  return c ? lookup.get(c) || null : null;
}

/** Action currently using a combo */
export function actionOfCombo(combo) {
  if (!lookup) buildLookup();
  return lookup.get(combo) || null;
}

function store(map) {
  // only keep actions that differ from the defaults
  const out = {};
  for (const a of ACTIONS) {
    const v = map[a.id] ?? a.keys;
    if (v.join('|') !== a.keys.join('|')) out[a.id] = v;
  }
  setPref('keymap', out);
  lookup = null;
  emit('keymap');
}

/**
 * Set the bindings of an action. A combo taken by another action is removed there.
 * @returns {string[]} labels of actions that lost the combo
 */
export function setBindings(id, combos) {
  const map = {};
  for (const a of ACTIONS) map[a.id] = [...bindings(a.id)];
  const lost = [];
  for (const c of combos) {
    for (const a of ACTIONS) {
      if (a.id !== id && map[a.id].includes(c)) { map[a.id] = map[a.id].filter((x) => x !== c); lost.push(a.label); }
    }
  }
  map[id] = [...new Set(combos)];
  store(map);
  return lost;
}

export function resetKeymap() { store({}); }
export const isCustomized = () => Object.keys(prefs.keymap || {}).length > 0;

/** Split a combo into display parts: "Ctrl+Shift+Z" -> ["Ctrl", "⇧", "Z"] */
export function comboParts(c) {
  const parts = [];
  let rest = c;
  for (;;) {
    const m = MODS.find((x) => rest.startsWith(x + '+') && rest.length > x.length + 1);
    if (!m) break;
    parts.push(m === 'Shift' ? '⇧' : m);
    rest = rest.slice(m.length + 1);
  }
  const NAMES = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Delete: 'Del', Backspace: '⌫', Escape: 'Esc', PageUp: 'PgUp', PageDown: 'PgDn', '-': '−' };
  parts.push(NAMES[rest] || rest);
  return parts;
}

/** Short label of an action's first binding, for tooltips and menus ("" when unbound) */
export const keyLabel = (id) => { const c = bindings(id)[0]; return c ? comboParts(c).join(' ') : ''; };
