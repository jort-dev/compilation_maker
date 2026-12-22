// Dialogs and popovers: export, keyboard shortcuts, beat detection, marker shifting, marker import/export.
import { state, emit, checkpoint, sortMarkers, newMarker } from './state.js';
import { h, icon, fmtTime, fmtBytes, downloadBlob, baseName, pickFiles } from './util.js';
import { modal, popover, segmented, toggle, field, toast, closePopover } from './ui.js';
import { engine } from './audio.js';
import { detectBeats } from './beats.js';
import { computeTimeline, suggestAspect, outputSize, ASPECTS } from './segments.js';
import { renderVideo, pickCodecs } from './render.js';
import { ACTIONS, FIXED, bindings, setBindings, comboOf, comboParts, resetKeymap, isCustomized } from './keys.js';

// ---------------- shortcuts ----------------
// Every action's keys can be changed here: click a key to replace it, + to add one, × to remove.
export function showShortcuts() {
  const body = h('div.shortcuts-wrap');
  let capture = null; // {id, index (-1 = add), el}
  const stopCapture = () => {
    window.removeEventListener('keydown', onKey, true);
    capture = null;
  };
  const onKey = (e) => {
    if (!capture) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') { stopCapture(); render(); return; }
    const c = comboOf(e);
    if (!c) return; // lone modifier: wait for the key
    const { id, index } = capture;
    stopCapture();
    const list = [...bindings(id)];
    if (index < 0) list.push(c); else list[index] = c;
    const lost = setBindings(id, list);
    if (lost.length) toast(`${comboParts(c).join(' ')} was moved from: ${lost.join(', ')}`, { ms: 3500 });
    render();
  };
  const startCapture = (id, index, el) => {
    if (capture) stopCapture();
    capture = { id, index };
    el.classList.add('capturing');
    el.replaceChildren('Press a key…');
    window.addEventListener('keydown', onKey, true);
  };
  const keyChip = (id, c, index) => {
    const chip = h('button.sc-key', { type: 'button', 'data-tip': 'Click, then press the new key' },
      ...comboParts(c).map((p) => h('kbd', null, p)));
    chip.onclick = () => startCapture(id, index, chip);
    const rm = h('button.sc-rm', { type: 'button', 'aria-label': 'Remove this key', 'data-tip': 'Remove' }, icon('x', 11));
    rm.onclick = () => { setBindings(id, bindings(id).filter((_, k) => k !== index)); render(); };
    return h('span.sc-chip', null, chip, rm);
  };
  const row = (a) => {
    const keys = bindings(a.id);
    const add = h('button.sc-add' + (keys.length ? '' : '.empty'), { type: 'button', 'aria-label': 'Add a key', 'data-tip': 'Add a key' }, icon('plus', 12), keys.length ? null : 'No key');
    add.onclick = () => startCapture(a.id, -1, add);
    return h('div.sc-row', null,
      h('span.sc-keys', null, ...keys.map((c, k) => keyChip(a.id, c, k)), keys.length < 3 ? add : null),
      h('span', null, a.label));
  };
  const render = () => {
    const groups = [...new Set(ACTIONS.map((a) => a.group))];
    const cols = groups.map((g) => h('section', null, h('h3', null, g), ...ACTIONS.filter((a) => a.group === g).map(row)));
    cols[cols.length - 1].append(h('h3.sc-fixed-title', null, 'Mouse & fixed'),
      ...FIXED.map(([k, d]) => h('div.sc-row.fixed', null, h('span.sc-keys', null, ...k.split(' ').map((x) => h('kbd', null, x))), h('span', null, d))));
    const reset = h('button.btn.small', { type: 'button', disabled: !isCustomized(), onclick: () => { resetKeymap(); render(); toast('Shortcuts reset', { ms: 1200 }); } }, icon('reset', 14), 'Reset to defaults');
    body.replaceChildren(
      h('p.muted.small.sc-help', null, 'Click a key to change it. Shortcuts are saved in this browser.'),
      h('div.shortcuts', null, ...cols),
      h('div.row.end', null, reset));
  };
  render();
  modal('Keyboard shortcuts', body, { wide: true, onClose: stopCapture });
}

// ---------------- markers import / export ----------------
export function exportMarkers() {
  const ms = state.markers.map((m) => Math.round(m.t * 1000));
  const yaml = `# Compilation Maker cut markers (milliseconds)\n# song: ${state.song?.name || ''}\ntimestamps: [${ms.join(', ')}]\n`;
  const name = (state.song ? baseName(state.song.name) : 'song') + '.timestamps.yaml';
  downloadBlob(new Blob([yaml], { type: 'text/yaml' }), name);
  toast(`Exported ${ms.length} cuts`);
}

export async function importMarkers(file) {
  if (!file) [file] = await pickFiles('.yaml,.yml,.txt,.json', false);
  if (!file) return;
  const text = await file.text();
  let nums = [];
  const inline = text.match(/timestamps\s*:\s*\[([^\]]*)\]/);
  if (inline) nums = inline[1].split(/[\s,]+/).filter(Boolean).map(Number);
  else {
    const block = text.split(/timestamps\s*:/)[1] ?? text;
    nums = [...block.matchAll(/^\s*-\s*([\d.]+)/gm)].map((m) => Number(m[1]));
    if (!nums.length) nums = (block.match(/[\d.]+/g) || []).map(Number);
  }
  nums = nums.filter((n) => isFinite(n) && n >= 0);
  if (!nums.length) { toast('No timestamps found in that file', { type: 'error' }); return; }
  checkpoint();
  state.markers = nums.map((ms) => newMarker(ms / 1000));
  sortMarkers();
  state.ui.selMarkers = [];
  emit('markers');
  emit('selection');
  toast(`Imported ${nums.length} cuts`);
}

// ---------------- beat detection ----------------
export function beatPopover(anchor) {
  const wrap = h('div.pop-pad.beat-pop');
  let every = 1, phase = 0, range = 'all';
  const render = () => {
    const b = state.beats;
    if (!b) {
      const btn = h('button.btn.primary.block', { type: 'button' }, icon('wand', 16), 'Detect beats');
      const bar = h('div.progress', null, h('div.progress-fill'));
      btn.onclick = async () => {
        btn.disabled = true;
        btn.replaceChildren('Listening…');
        wrap.append(bar);
        try {
          const res = await detectBeats(engine.buffer, (p) => { bar.firstChild.style.width = p * 100 + '%'; });
          state.beats = res;
          emit('beats');
          render();
        } catch (e) {
          console.error(e);
          toast('Beat detection failed', { type: 'error' });
          render();
        }
      };
      wrap.replaceChildren(h('div.pop-title', null, 'Automatic beats'), h('p.muted.small', null, 'Find the beat and place cuts on it.'), btn);
      return;
    }
    const preview = () => {
      const from = range === 'after' ? engine.time() : -1;
      return b.times.filter((t, i) => i >= phase && (i - phase) % every === 0 && t > from);
    };
    const countEl = h('span.muted');
    const upd = () => { countEl.textContent = `${preview().length} cuts`; };
    const apply = (mode) => {
      checkpoint();
      const ts = preview();
      if (mode === 'replace') {
        const from = range === 'after' ? engine.time() : -1;
        state.markers = state.markers.filter((m) => m.t <= from);
      }
      state.markers.push(...ts.map(newMarker));
      sortMarkers();
      emit('markers');
      closePopover();
      toast(`${ts.length} cuts placed`, { action: { label: 'Undo', fn: () => document.dispatchEvent(new CustomEvent('gs-undo')) } });
    };
    wrap.replaceChildren(
      h('div.pop-title', null, `≈ ${Math.round(b.bpm)} BPM`, h('span.muted', null, ` · ${b.times.length} beats`)),
      field('Cut every', segmented([1, 2, 4, 8].map((v) => ({ value: v, label: v === 1 ? 'beat' : `${v}` })), every, (v) => { every = v; upd(); }, { small: true })),
      field('Start on beat', segmented([0, 1, 2, 3].map((v) => ({ value: v, label: String(v + 1) })), phase, (v) => { phase = v; upd(); }, { small: true })),
      field('Where', segmented([{ value: 'all', label: 'Whole song' }, { value: 'after', label: 'After playhead' }], range, (v) => { range = v; upd(); }, { small: true })),
      field('Snap dragged cuts to beats', toggle(state.settings.snap, (c) => { state.settings.snap = c; emit('settings'); })),
      h('div.row.end.gap', null, countEl,
        h('button.btn.small', { type: 'button', onclick: () => apply('add') }, 'Add'),
        h('button.btn.primary.small', { type: 'button', onclick: () => apply('replace') }, 'Replace cuts')),
      h('button.link.small', { type: 'button', onclick: () => { state.beats = null; emit('beats'); render(); } }, 'Clear detected beats'),
    );
    upd();
  };
  render();
  return popover(anchor, wrap, { side: 'top', align: 'center' });
}

// ---------------- shift markers ----------------
export function shiftPopover(anchor, onShift) {
  const sel = new Set(state.ui.selMarkers);
  let onlySel = sel.size > 0;
  const input = h('input.num.wide', { type: 'number', step: 10, value: 0, 'aria-label': 'Shift in milliseconds' });
  let pending = false;
  const doShift = (ms) => {
    if (!ms) return;
    if (!pending) { checkpoint(); pending = true; }
    onShift(ms / 1000, onlySel ? sel : null);
  };
  const nudge = (ms) => h('button.btn.small', { type: 'button', onclick: () => doShift(ms) }, (ms > 0 ? '+' : '−') + Math.abs(ms));
  const comp = h('input.num.wide', { type: 'number', step: 5, value: state.settings.markOffsetMs, 'aria-label': 'Reaction delay compensation in ms' });
  comp.addEventListener('change', () => { state.settings.markOffsetMs = Number(comp.value) || 0; emit('settings'); });
  const body = h('div.pop-pad',
    null,
    h('div.pop-title', null, 'Shift cuts'),
    sel.size ? field(`Only the ${sel.size} selected`, toggle(onlySel, (c) => { onlySel = c; })) : null,
    h('div.row.gap', null, nudge(-50), nudge(-10), nudge(10), nudge(50)),
    h('div.row.gap', null, input, h('span.muted', null, 'ms'),
      h('button.btn.primary.small', { type: 'button', onclick: () => { doShift(Number(input.value) || 0); input.value = 0; } }, 'Shift')),
    h('div.sep'),
    field('Reaction delay', h('div.row.gap', null, comp, h('span.muted', null, 'ms')), 'Subtracted from every new tap. If your cuts land late, raise this (typical 30–120 ms).'),
  );
  return popover(anchor, body, { side: 'top', align: 'center' });
}

// ---------------- export ----------------
let exporting = null;

export function showExport() {
  if (!engine.buffer) { toast(state.song ? 'Music is still loading…' : 'Add music first'); return; }
  if (!state.media.length) { toast('Add photos or videos first'); return; }
  const s = state.settings;
  const body = h('div.export');
  const summary = h('div.export-summary');
  const sugg = suggestAspect();

  let sumToken = 0;
  const updSummary = async () => {
    const token = ++sumToken;
    const tl = computeTimeline(engine.duration);
    const { w, h: hh } = outputSize();
    const codecs = await pickCodecs(w, hh);
    if (token !== sumToken) return; // a newer update is on its way
    summary.replaceChildren(
      stat(fmtTime(tl.end - tl.start, false), 'length'),
      stat(tl.segments.length, 'shots'),
      stat(`${w}×${hh}`, 'pixels'),
      stat((codecs.video || '—').toUpperCase(), 'codec'),
    );
  };
  const set = (k) => (v) => { s[k] = v; emit('settings'); updSummary(); };

  const aspectOpts = ASPECTS.map((a) => ({ value: a, label: a, badge: a === sugg ? '•' : null, tip: a === sugg ? 'Suggested for your media' : null }));
  const photoMax = h('input.num', { type: 'number', min: 0.2, max: 30, step: 0.5, value: s.photoMax });
  photoMax.addEventListener('change', () => set('photoMax')(Math.max(0.2, Number(photoMax.value) || 2)));

  const settingsEl = h('div.export-grid', null,
    field('Aspect ratio', segmented(aspectOpts, s.aspect || sugg, set('aspect')), 'The dot marks the ratio that fits most of your media'),
    field('Resolution', segmented([{ value: 720, label: '720p' }, { value: 1080, label: '1080p' }, { value: 1440, label: '1440p' }, { value: 2160, label: '4K' }], s.res, set('res'))),
    field('Frame rate', segmented([24, 25, 30, 50, 60].map((v) => ({ value: v, label: String(v) })), s.fps, set('fps')), 'Cuts snap to the nearest frame'),
    field('Framing', segmented([{ value: 'cover', label: 'Fill', tip: 'Crop to fill the frame' }, { value: 'contain', label: 'Fit', tip: 'Show everything, blurred background' }], s.fit, set('fit'))),
    field('Video starts', segmented([{ value: 'song', label: 'Song start' }, { value: 'first', label: 'First cut' }], s.intro, set('intro'))),
    field('Video ends', h('div.stack', null,
      segmented([
        { value: 'item', label: 'After last item', tip: 'Video plays out; photos show for a set time' },
        { value: 'song', label: 'Song end', tip: 'Keep showing the last item until the song ends' },
        { value: 'marker', label: 'Last cut', tip: 'End exactly at the last cut' },
      ], s.endMode, (v) => { set('endMode')(v); photoRow.style.display = v === 'item' ? '' : 'none'; }),
    )),
    field('More cuts than media', segmented([{ value: 'repeat', label: 'Repeat media' }, { value: 'end', label: 'End video' }], s.runOut, set('runOut'))),
  );
  const photoRow = h('div.row.gap.muted.small', null, 'Last photo shows', photoMax, 's');
  photoRow.style.display = s.endMode === 'item' ? '' : 'none';
  settingsEl.children[5].append(photoRow);

  const goBtn = h('button.btn.primary.big', { type: 'button' }, icon('download', 18), 'Export MP4');
  const prog = h('div.export-progress');
  body.append(summary, settingsEl, prog, h('div.row.end', null, goBtn));
  updSummary();

  const m = modal('Export video', body, { wide: true, onClose: () => exporting?.abort() });

  goBtn.onclick = async () => {
    const ac = new AbortController();
    exporting = ac;
    settingsEl.classList.add('disabled');
    goBtn.style.display = 'none';
    const fill = h('div.progress-fill');
    const label = h('span');
    const cancel = h('button.btn.small', { type: 'button', onclick: () => ac.abort() }, 'Cancel');
    prog.replaceChildren(h('div.progress.big', null, fill), h('div.row.between', null, label, cancel));
    const t0 = performance.now();
    try {
      const blob = await renderVideo({
        signal: ac.signal,
        onProgress: ({ frame, total }) => {
          const p = frame / total;
          fill.style.width = p * 100 + '%';
          const el = (performance.now() - t0) / 1000;
          const eta = p > 0.02 ? el / p - el : NaN;
          label.textContent = `${Math.round(p * 100)}%` + (isFinite(eta) ? ` · ${fmtTime(eta, false)} left` : '');
        },
      });
      const name = (state.song ? baseName(state.song.name) : 'compilation') + '.mp4';
      downloadBlob(blob, name);
      fill.style.width = '100%';
      prog.replaceChildren(h('div.export-done', null, icon('check', 18), h('span', null, `Saved ${name} · ${fmtBytes(blob.size)}`),
        h('button.btn.small', { type: 'button', onclick: () => downloadBlob(blob, name) }, 'Download again')));
    } catch (e) {
      if (e.name === 'AbortError' || ac.signal.aborted) {
        prog.replaceChildren(h('span.muted', null, 'Export canceled'));
      } else {
        console.error(e);
        prog.replaceChildren(h('div.export-err', null, icon('info', 16), String(e.message || e)));
      }
    } finally {
      exporting = null;
      settingsEl.classList.remove('disabled');
      goBtn.style.display = '';
    }
  };
  return m;
}

function stat(v, l) { return h('div.stat', null, h('strong', null, v), h('span', null, l)); }
