// Settings for the selected media item(s). Works for one item or many at once (bulk edit);
// only settings that apply to the selection are shown, mixed values show as indeterminate.
import { state, emit, on, checkpoint, itemById, playsAsVideo, clipDuration, clipRange, DEFAULT_ITEM } from './state.js';
import { h, icon, iconBtn, fmtTime, fmtBytes, fmtDur, clamp } from './util.js';
import { thumbs, getUrl, videoKey } from './media.js';
import { segmented, toggle, field, toast } from './ui.js';
import { ZOOM_AMOUNT, ZOOM_MAX } from './compose.js';

const LONGER = [
  { value: 'slow', label: 'Slow down', tip: 'Stretch the clip to fill the slot' },
  { value: 'loop', label: 'Loop', tip: 'Play again from the start' },
  { value: 'bounce', label: 'Bounce', tip: 'Play forward, then backward' },
  { value: 'freeze', label: 'Freeze', tip: 'Hold the last frame' },
];
const CURVES = [
  { value: 'linear', label: 'Even', tip: 'Same speed all the way' },
  { value: 'soft', label: 'Soft', tip: 'Gently slows down (default)' },
  { value: 'out', label: 'Out', tip: 'Fast start, slow finish' },
  { value: 'inout', label: 'In-out', tip: 'Slow start and finish, fast in the middle' },
];
const SHORTER = [
  { value: 'cut', label: 'Cut', tip: 'Cut the clip off at the next beat' },
  { value: 'speed', label: 'Speed up', tip: 'Play faster so the whole clip fits' },
];

export class Inspector {
  constructor(host, { onRemove, onMove, getTimeline }) {
    this.host = host;
    this.onRemove = onRemove;
    this.onMove = onMove;
    this.getTimeline = getTimeline;
    this.all = false; // "All items" mode: edit every item (and the defaults for new ones)
    this.keepCustom = true; // All items: leave items whose setting was changed on its own
    on('selection', () => { if (state.ui.selMedia.length) this.all = false; this.render(); });
    on('media', () => this.render());
    on('settings', () => this.render());
  }

  items() { return this.all ? [...state.media] : state.ui.selMedia.map(itemById).filter(Boolean); }

  /** Toggle "All items" mode */
  toggleAll(on = !this.all) {
    if (on && !state.media.length) return;
    if (on && state.ui.selMedia.length) { state.ui.selMedia = []; emit('selection'); }
    this.all = on;
    this.render();
  }

  /** The "all items" value of a setting (what new items get) */
  defaultOf(key) { return state.settings.itemDefaults?.[key] ?? DEFAULT_ITEM[key]; }

  /** Items whose setting was changed on its own (differs from the all-items value) */
  customs(key, filter = () => true) {
    const def = this.defaultOf(key);
    return state.media.filter((m) => filter(m) && m.s[key] !== def);
  }

  /** Items a change applies to. All items + keep: skips the custom ones (returned as `kept`). */
  targets(key, filter) {
    const list = this.items().filter(filter);
    if (!this.all || !this.keepCustom) return { list, kept: [] };
    const custom = new Set(this.customs(key, filter));
    return { list: list.filter((m) => !custom.has(m)), kept: list.filter((m) => custom.has(m)) };
  }

  setDefault(key, value) {
    state.settings.itemDefaults = { ...(state.settings.itemDefaults || {}), [key]: value };
  }

  keptToast(key, value, kept) {
    if (!kept.length) return;
    const n = kept.length;
    toast(`Kept the own setting of ${n} item${n === 1 ? '' : 's'}`, {
      ms: 4000,
      action: { label: 'Overwrite', fn: () => { checkpoint(); for (const m of kept) m.s[key] = value; emit('media'); } },
    });
  }

  /** apply a settings change to all applicable selected items */
  set(key, value, filter = () => true) {
    checkpoint();
    const { list, kept } = this.targets(key, filter);
    for (const m of list) m.s[key] = value;
    if (this.all) this.setDefault(key, value);
    emit('media');
    this.keptToast(key, value, kept);
  }

  /** Field label; in All items mode with a badge for items that have their own value */
  label(text, key, filter = () => true) {
    if (!this.all) return text;
    const own = this.customs(key, filter);
    if (!own.length) return text;
    const n = own.length;
    const badge = h('button.own-badge', {
      type: 'button',
      'data-tip': `${n} item${n === 1 ? ' has its' : 's have their'} own setting. Click to give ${n === 1 ? 'it' : 'them'} this value too`,
      onclick: (e) => {
        e.preventDefault(); e.stopPropagation();
        checkpoint();
        const def = this.defaultOf(key);
        for (const m of own) m.s[key] = def;
        emit('media');
        toast(`Overwrote ${n} item${n === 1 ? '' : 's'}`, { ms: 1500 });
      },
    }, `${n} own`);
    return h('span.lbl-ic', null, text, badge);
  }

  render() {
    const items = this.items();
    document.body.classList.toggle('has-inspector', items.length > 0);
    document.body.classList.toggle('inspect-all', this.all && items.length > 0);
    if (!items.length) { this.all = false; this.host.replaceChildren(); this.trimVideo = null; return; }
    // Avoid rebuilding while user drags a trim handle
    if (this.busy) return;
    const all = this.all;
    const single = !all && items.length === 1 ? items[0] : null;
    const photos = items.filter((m) => !playsAsVideo(m));
    const lives = items.filter((m) => m.live);
    const videos = items.filter(playsAsVideo);
    // All items mode shows the all-items value; items with their own value get a badge instead
    const common = (arr, k) => {
      if (all) return this.defaultOf(k);
      const v = arr[0]?.s[k]; return arr.every((m) => m.s[k] === v) ? v : undefined;
    };

    const head = h('div.insp-head', null,
      h('div.insp-thumbs', null, ...items.slice(0, 3).map((m) => {
        const t = thumbs.get(m.id);
        return h('img', { src: t?.src || '', alt: '' });
      })),
      h('div.insp-title', null,
        h('strong', null, all ? 'All items' : single ? single.name : `${items.length} items`),
        h('span.muted', null, all ? 'Also used for items you add later' : single ? meta(single) : summary(photos.length, videos.length))),
      all ? iconBtn('x', 'Close', () => this.toggleAll(false), { key: 'Esc' })
        : iconBtn('x', 'Deselect', () => { state.ui.selMedia = []; emit('selection'); }, { key: 'Esc' }));

    const body = h('div.insp-body');

    const isPhoto = (m) => !playsAsVideo(m);
    const isLive = (m) => !!m.live;
    const fitMode = state.settings.fit === 'contain';
    if (all) {
      const keys = [['zoom', isPhoto], ['zoomAmount', isPhoto], ['zoomCurve', isPhoto], ['useLive', isLive], ['longer', playsAsVideo], ['shorter', playsAsVideo]];
      if (fitMode) keys.push(['blur', () => true]);
      const own = new Set(keys.flatMap(([k, f]) => this.customs(k, f)));
      if (own.size) {
        body.append(h('div.own-box', null,
          h('div.own-text', null, icon('info', 13), `${own.size} item${own.size === 1 ? ' has' : 's have'} settings changed on ${own.size === 1 ? 'its' : 'their'} own`),
          segmented([
            { value: true, label: 'Keep those', tip: 'Changes here skip settings that an item has on its own' },
            { value: false, label: 'Overwrite', tip: 'Changes here apply to every item' },
          ], this.keepCustom, (v) => { this.keepCustom = v; }, { small: true })));
      }
    }
    if (photos.length) {
      const v = common(photos, 'zoom');
      body.append(field(this.label('Slow zoom', 'zoom', isPhoto), toggle(v ?? true, (c) => this.set('zoom', c, isPhoto), { mixed: v === undefined }), 'Photos slowly zoom in while they show'));
      if (v !== false) {
        const amt = common(photos, 'zoomAmount');
        body.append(field(this.label('Zoom speed', 'zoomAmount', isPhoto), this.slider(amt, ZOOM_AMOUNT, 0.02, ZOOM_MAX, 0.01, (x) => `+${Math.round(x * 100)}%`, 'zoomAmount', isPhoto),
          'How far the photo zooms in during its slot. Higher is faster.'));
        body.append(field(this.label('Zoom curve', 'zoomCurve', isPhoto), segmented(CURVES, common(photos, 'zoomCurve'), (c) => this.set('zoomCurve', c, isPhoto), { small: true })));
      }
    }
    if (fitMode) {
      const v = common(items, 'blur');
      const globalOff = state.settings.blur === false;
      body.append(field(this.label(h('span.lbl-ic', null, icon('droplet', 14), 'Blurred background'), 'blur'),
        toggle(v ?? true, (c) => this.set('blur', c), { mixed: v === undefined }),
        globalOff ? 'Turned off for all items by the Blur button under the preview' : 'Fill the bars around the item with a blurred copy. Off: black bars'));
    }
    if (lives.length) {
      const v = common(lives, 'useLive');
      body.append(field(this.label(h('span.lbl-ic', null, icon('live', 14), 'Live photo motion'), 'useLive', isLive), toggle(v ?? true, (c) => this.set('useLive', c, isLive), { mixed: v === undefined }), 'Use the short video of a live/motion photo instead of the still'));
    }
    if (videos.length) {
      if (single && playsAsVideo(single)) body.append(this.trimUI(single));
      const lv = common(videos, 'longer');
      body.append(field(this.label('Clip shorter than its slot', 'longer', playsAsVideo), segmented(LONGER, lv, (v) => this.set('longer', v, playsAsVideo), { small: true })));
      const sv = common(videos, 'shorter');
      body.append(field(this.label('Clip longer than its slot', 'shorter', playsAsVideo), segmented(SHORTER, sv, (v) => this.set('shorter', v, playsAsVideo), { small: true })));
      if (single) body.append(this.slotInfo(single));
    }

    if (all) { this.host.replaceChildren(head, body); return; }

    // position
    const firstIdx = state.media.indexOf(items[0]) + 1;
    const posInput = h('input.num', { type: 'number', min: 1, max: state.media.length, value: firstIdx, 'aria-label': 'Position' });
    const go = () => {
      const v = clamp(parseInt(posInput.value, 10) || 1, 1, state.media.length);
      this.onMove(items.map((m) => m.id), v);
    };
    posInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); posInput.blur(); } });
    body.append(field('Position', h('div.row', null, posInput, h('button.btn.small', { type: 'button', onclick: go }, 'Move'))));

    const foot = h('div.insp-foot', null,
      h('button.btn.danger-ghost.small', { type: 'button', onclick: () => this.onRemove(items.map((m) => m.id)) }, icon('trash', 15), single ? 'Remove' : `Remove ${items.length}`));

    this.host.replaceChildren(head, body, foot);
  }

  /** Range slider for a numeric item setting. Live preview while dragging, one undo step. */
  slider(value, def, min, max, step, fmt, key, filter) {
    const input = h('input.range', { type: 'range', min, max, step, 'aria-label': key });
    input.value = value ?? def;
    const out = h('span.range-val', null, value === undefined ? 'mixed' : fmt(value));
    let started = false, tg = null;
    input.addEventListener('input', () => {
      if (!started) { checkpoint(); started = true; }
      const x = Number(input.value);
      out.textContent = fmt(x);
      if (!tg) tg = this.targets(key, filter); // decided once per drag, before the default moves
      for (const m of tg.list) m.s[key] = x;
      if (this.all) this.setDefault(key, x);
      this.busy = true; emit('media'); this.busy = false;
    });
    input.addEventListener('change', () => {
      started = false;
      if (tg) { this.keptToast(key, Number(input.value), tg.kept); tg = null; }
      emit('media'); // refresh badges
    });
    return h('div.range-row', null, input, out);
  }

  slotInfo(m) {
    const tl = this.getTimeline();
    if (!tl) return h('div');
    const slots = tl.segments.filter((s) => s.item === m);
    if (!slots.length) return h('div.insp-note', null, icon('info', 13), 'Not used: add more cuts on the timeline');
    const [a, b] = clipRange(m);
    const L = b - a;
    const parts = slots.slice(0, 4).map((s) => fmtDur(s.end - s.start));
    return h('div.insp-note', null, icon('scissors', 13),
      `Clip ${fmtDur(L)} · slot${slots.length > 1 ? 's' : ''} ${parts.join(', ')}${slots.length > 4 ? '…' : ''}`);
  }

  trimUI(m) {
    const D = clipDuration(m);
    const video = h('video.trim-video', { muted: true, playsInline: true, preload: 'auto' });
    getUrl(videoKey(m)).then((u) => { if (u) { video.src = u; video.currentTime = clipRange(m)[0]; } });
    const track = h('div.trim-track');
    const sel = h('div.trim-sel');
    const hA = h('div.trim-h', { tabIndex: 0, role: 'slider', 'aria-label': 'Trim start' });
    const hB = h('div.trim-h', { tabIndex: 0, role: 'slider', 'aria-label': 'Trim end' });
    const play = h('div.trim-play');
    track.append(sel, play, hA, hB);
    const label = h('div.trim-label');
    let [a, b] = clipRange(m);
    const layout = () => {
      const pa = (a / D) * 100, pb = (b / D) * 100;
      hA.style.left = pa + '%';
      hB.style.left = pb + '%';
      sel.style.left = pa + '%';
      sel.style.width = pb - pa + '%';
      label.replaceChildren(h('span', null, fmtTime(a)), h('span.muted', null, fmtDur(b - a)), h('span', null, fmtTime(b)));
    };
    layout();
    const dragHandle = (which) => (e) => {
      e.preventDefault();
      e.target.setPointerCapture(e.pointerId);
      this.busy = true;
      video.pause();
      const r = track.getBoundingClientRect();
      const mv = (ev) => {
        const t = clamp(((ev.clientX - r.left) / r.width) * D, 0, D);
        if (which === 'a') a = clamp(t, 0, b - 0.1); else b = clamp(t, a + 0.1, D);
        video.currentTime = which === 'a' ? a : b;
        layout();
      };
      const upH = () => {
        e.target.removeEventListener('pointermove', mv);
        e.target.removeEventListener('pointerup', upH);
        this.busy = false;
        checkpoint();
        m.s.trimStart = a < 0.01 ? 0 : a;
        m.s.trimEnd = b > D - 0.01 ? null : b;
        emit('media');
      };
      e.target.addEventListener('pointermove', mv);
      e.target.addEventListener('pointerup', upH);
    };
    hA.addEventListener('pointerdown', dragHandle('a'));
    hB.addEventListener('pointerdown', dragHandle('b'));
    const keyH = (which) => (e) => {
      const step = e.shiftKey ? 1 : 0.1;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); e.stopPropagation();
      const d = e.key === 'ArrowLeft' ? -step : step;
      if (which === 'a') a = clamp(a + d, 0, b - 0.1); else b = clamp(b + d, a + 0.1, D);
      layout();
      checkpoint();
      m.s.trimStart = a; m.s.trimEnd = b >= D - 0.01 ? null : b;
      this.busy = true; emit('media'); this.busy = false;
    };
    hA.addEventListener('keydown', keyH('a'));
    hB.addEventListener('keydown', keyH('b'));

    // hover the video: preview the trimmed range
    let raf = 0;
    const loop = () => {
      if (video.currentTime >= b || video.currentTime < a - 0.05) video.currentTime = a;
      play.style.left = (video.currentTime / D) * 100 + '%';
      raf = requestAnimationFrame(loop);
    };
    const wrap = h('div.trim-wrap', {
      onpointerenter: () => { if (!this.busy) { video.currentTime = a; video.play().catch(() => {}); raf = requestAnimationFrame(loop); play.classList.add('on'); } },
      onpointerleave: () => { video.pause(); cancelAnimationFrame(raf); play.classList.remove('on'); },
    }, video);
    return field('Trim', h('div.trim', null, wrap, track, label), 'Drag the handles. Hover the video to preview.');
  }
}

function meta(m) {
  const parts = [`${m.w}×${m.h}`];
  if (m.type === 'video') parts.push(fmtDur(m.duration));
  if (m.live) parts.push(`live ${fmtDur(m.live.duration)}`);
  parts.push(fmtBytes(m.size));
  return parts.join(' · ');
}
function summary(p, v) {
  const parts = [];
  if (p) parts.push(`${p} photo${p > 1 ? 's' : ''}`);
  if (v) parts.push(`${v} video${v > 1 ? 's' : ''}`);
  return parts.join(' · ');
}
