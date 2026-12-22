// Horizontal timeline: ruler, segment strip with thumbnails, waveform, markers and playhead.
// Click or drag anywhere places the playhead (also on top of an unselected marker line).
// Markers: click the handle in the ruler to select (Shift/Ctrl+click anywhere on a marker toggles),
// only selected markers can be dragged (after a small threshold, so a click never nudges one),
// Esc during a drag cancels. Shift+drag box-selects. Wheel scrolls, Ctrl+wheel zooms.
// The scrollbar at the bottom (when zoomed in) drags, or jumps when its track is clicked.
import { state, emit, checkpoint, sortMarkers } from './state.js';
import { engine, PEAK_BLOCK } from './audio.js';
import { thumbs, loadThumb } from './media.js';
import { fmtTime, clamp } from './util.js';

const GREEN = '#32a852';
const RULER = 20;
const STRIP_TOP = 24;
const STRIP_H = 46;
const WAVE_TOP = STRIP_TOP + STRIP_H + 6;
const SCROLLBAR = 12;
const DRAG_THRESHOLD = 5;
const HIT = 6;

export class Timeline {
  constructor(host, { onSeek, onSelectItem, getTimeline }) {
    this.host = host;
    this.onSeek = onSeek;
    this.onSelectItem = onSelectItem;
    this.getTimeline = getTimeline;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'tl-canvas';
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Timeline');
    host.append(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.W = 0; this.H = 0;
    this.t = 0;
    this.drag = null;
    this.hover = null;
    this.flashes = new Map();
    this.dirty = true;
    new ResizeObserver(() => this.resize()).observe(host);
    this.bind();
  }

  get dur() { return engine.duration || 0; }
  get pps() {
    const fit = this.W > 0 && this.dur > 0 ? (this.W - 16) / this.dur : 50;
    return state.ui.pxPerSec > 0 ? Math.max(fit, state.ui.pxPerSec) : fit;
  }
  get scroll() { return state.ui.pxPerSec > 0 ? state.ui.scroll : 0; }
  set scroll(v) {
    const maxS = Math.max(0, this.dur - (this.W - 16) / this.pps);
    state.ui.scroll = clamp(v, 0, maxS);
  }
  x(t) { return 8 + (t - this.scroll) * this.pps; }
  tAt(x) { return (x - 8) / this.pps + this.scroll; }

  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = devicePixelRatio || 1;
    this.W = r.width; this.H = r.height;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.canvas.style.width = r.width + 'px';
    this.canvas.style.height = r.height + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.scroll = this.scroll;
    this.invalidate();
  }

  invalidate() { this.dirty = true; }

  zoom(factor, anchorX) {
    if (!this.dur) return;
    if (anchorX == null) {
      // keep the playhead in place when it is visible
      const px = this.x(this.t);
      anchorX = px >= 0 && px <= this.W ? px : this.W / 2;
    }
    const tAnchor = this.tAt(anchorX);
    const fit = (this.W - 16) / this.dur;
    const next = clamp(this.pps * factor, fit, 2000);
    state.ui.pxPerSec = next <= fit * 1.001 ? 0 : next;
    this.scroll = tAnchor - (anchorX - 8) / this.pps;
    emit('ui');
    this.invalidate();
  }
  fit() { state.ui.pxPerSec = 0; state.ui.scroll = 0; emit('ui'); this.invalidate(); }

  /** keep playhead visible while playing */
  follow(t) {
    if (state.ui.pxPerSec <= 0 || this.drag) return;
    const x = this.x(t);
    if (x > this.W * 0.92 || x < 0) { this.scroll = t - (this.W * 0.08) / this.pps; this.invalidate(); }
  }
  reveal(t) {
    if (state.ui.pxPerSec <= 0) return;
    const x = this.x(t);
    if (x < 20 || x > this.W - 20) { this.scroll = t - (this.W * 0.5) / this.pps; this.invalidate(); }
  }

  flash(id) { this.flashes.set(id, performance.now()); this.invalidate(); }

  // ---------- hit testing ----------
  markerAt(x, filter) {
    let best = null, bd = HIT + 1;
    for (const m of state.markers) {
      if (filter && !filter(m)) continue;
      const d = Math.abs(this.x(m.t) - x);
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }

  get hasScrollbar() { return state.ui.pxPerSec > 0; }
  inScrollbar(y) { return this.hasScrollbar && y > this.H - SCROLLBAR - 2; }
  thumb() {
    const vis = (this.W - 16) / this.pps;
    const bw = Math.max(32, (vis / this.dur) * this.W);
    const bx = (this.scroll / Math.max(1e-6, this.dur - vis)) * (this.W - bw);
    return { bx, bw };
  }

  /**
   * What a press at (x, y) would do: grab a marker (selected ones anywhere on their line, any
   * marker by its handle in the ruler or with Shift/Ctrl), or place the playhead.
   */
  hit(x, y, additive) {
    const sel = new Set(state.ui.selMarkers);
    const selM = this.markerAt(x, (m) => sel.has(m.id));
    if (selM) return { marker: selM, selected: true };
    if (additive || y <= RULER + 3) {
      const m = this.markerAt(x);
      if (m) return { marker: m, selected: false };
    }
    return null;
  }

  segmentAtX(x, y) {
    if (y < STRIP_TOP || y > STRIP_TOP + STRIP_H) return null;
    const tl = this.getTimeline();
    if (!tl) return null;
    const t = this.tAt(x);
    return tl.segments.find((s) => t >= s.start && t < s.end) || null;
  }

  // ---------- events ----------
  bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.down(e));
    c.addEventListener('pointermove', (e) => this.move(e));
    c.addEventListener('pointerup', (e) => this.up(e));
    c.addEventListener('pointercancel', () => this.cancelDrag());
    c.addEventListener('pointerleave', () => { if (!this.drag) { this.hover = null; this.invalidate(); } });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        this.zoom(Math.exp(-e.deltaY * 0.0025), e.offsetX);
      } else if (state.ui.pxPerSec > 0) {
        const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        this.scroll = this.scroll + d / this.pps;
        emit('ui');
        this.invalidate();
      }
    }, { passive: false });
    c.addEventListener('dblclick', (e) => {
      if (this.markerAt(e.offsetX) || this.inScrollbar(e.offsetY)) return;
      // double click empty space: add a marker there
      const t = clamp(this.tAt(e.offsetX), 0, this.dur);
      checkpoint();
      const m = { id: Math.random().toString(36).slice(2, 10), t };
      state.markers.push(m);
      sortMarkers();
      state.ui.selMarkers = [m.id];
      this.flash(m.id);
      emit('markers');
      emit('selection');
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.drag?.type === 'marker' && this.drag.active) { e.stopImmediatePropagation(); this.cancelDrag(); }
    }, true);
  }

  down(e) {
    if (e.button !== 0 || !this.dur) return;
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(e.pointerId);
    const x = e.offsetX, y = e.offsetY;
    // scrollbar: drag the thumb, or click the track to jump there
    if (this.inScrollbar(y)) {
      const { bx, bw } = this.thumb();
      if (x < bx || x > bx + bw) {
        const vis = (this.W - 16) / this.pps;
        this.scroll = ((x - bw / 2) / Math.max(1, this.W - bw)) * (this.dur - vis);
        emit('ui');
      }
      this.drag = { type: 'scrollbar', x0: x, s0: this.scroll };
      this.invalidate();
      return;
    }
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const hit = this.hit(x, y, additive);
    if (hit) {
      const m = hit.marker;
      const sel = new Set(state.ui.selMarkers);
      let deselectOnUp = false;
      if (additive) {
        if (sel.has(m.id)) deselectOnUp = true; else sel.add(m.id);
      } else if (!sel.has(m.id)) {
        sel.clear(); sel.add(m.id);
      }
      state.ui.selMarkers = [...sel];
      emit('selection');
      const orig = new Map(state.markers.filter((k) => sel.has(k.id)).map((k) => [k.id, k.t]));
      // only markers that were already selected can be dragged
      this.drag = { type: 'marker', x0: x, primary: m, orig, active: false, deselectOnUp, additive, canMove: hit.selected };
      this.invalidate();
      return;
    }
    if (e.shiftKey) {
      this.drag = { type: 'box', x0: x, x1: x, base: new Set(state.ui.selMarkers) };
      return;
    }
    const seg = this.segmentAtX(x, y);
    this.drag = { type: 'scrub', x0: x, seg, moved: false };
    this.onSeek(clamp(this.tAt(x), 0, this.dur), true);
  }

  move(e) {
    const x = e.offsetX, y = e.offsetY;
    const d = this.drag;
    if (!d) {
      if (this.inScrollbar(y)) {
        this.canvas.style.cursor = 'default';
        const hv = { scrollbar: true };
        if (JSON.stringify(hv) !== JSON.stringify(this.hover)) { this.hover = hv; this.invalidate(); }
        return;
      }
      const hit = this.hit(x, y, e.shiftKey || e.ctrlKey || e.metaKey);
      const seg = hit ? null : this.segmentAtX(x, y);
      const nearPlayhead = !hit && Math.abs(x - this.x(this.t)) <= 6;
      this.canvas.style.cursor = hit ? (hit.selected ? 'ew-resize' : 'pointer') : nearPlayhead ? 'ew-resize' : 'text';
      const hv = { x, marker: hit?.marker.id, seg: seg?.i };
      if (JSON.stringify(hv) !== JSON.stringify(this.hover)) { this.hover = hv; this.invalidate(); }
      return;
    }
    if (d.type === 'scrollbar') {
      const { bw } = this.thumb();
      const vis = (this.W - 16) / this.pps;
      const ratio = (this.dur - vis) / Math.max(1, this.W - bw);
      this.scroll = d.s0 + (x - d.x0) * ratio;
      emit('ui');
      this.invalidate();
    } else if (d.type === 'marker') {
      if (!d.canMove || (!d.active && Math.abs(x - d.x0) < DRAG_THRESHOLD)) return;
      if (!d.active) { d.active = true; checkpoint(); d.deselectOnUp = false; }
      let dt = (x - d.x0) / this.pps;
      let target = d.orig.get(d.primary.id) + dt;
      // snap to detected beats (hold Alt to disable)
      if (state.settings.snap && state.beats?.times?.length && !e.altKey) {
        const near = nearest(state.beats.times, target);
        if (Math.abs(this.x(near) - this.x(target)) < 8) target = near;
      }
      dt = target - d.orig.get(d.primary.id);
      for (const mk of state.markers) {
        if (d.orig.has(mk.id)) mk.t = clamp(d.orig.get(mk.id) + dt, 0, this.dur);
      }
      d.hoverX = x;
      emit('markers-live');
      this.invalidate();
    } else if (d.type === 'box') {
      d.x1 = x;
      const [a, b] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const sel = new Set(d.base);
      for (const mk of state.markers) { const mx = this.x(mk.t); if (mx >= a && mx <= b) sel.add(mk.id); }
      state.ui.selMarkers = [...sel];
      emit('selection');
      this.invalidate();
    } else if (d.type === 'scrub') {
      if (Math.abs(x - d.x0) > 3) d.moved = true;
      // drag past the edges: scroll along
      if (this.hasScrollbar && (x < 0 || x > this.W)) { this.scroll = this.scroll + (x < 0 ? x : x - this.W) / this.pps * 0.2; emit('ui'); }
      this.onSeek(clamp(this.tAt(x), 0, this.dur), true);
      this.invalidate();
    }
  }

  up(e) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.type === 'marker') {
      if (d.active) { sortMarkers(); emit('markers'); }
      else if (d.deselectOnUp) {
        state.ui.selMarkers = state.ui.selMarkers.filter((id) => id !== d.primary.id);
        emit('selection');
      }
    } else if (d.type === 'scrub') {
      if (!d.moved) {
        if (state.ui.selMarkers.length && !e.shiftKey) { state.ui.selMarkers = []; emit('selection'); }
        if (d.seg?.item) this.onSelectItem(d.seg.item.id, e);
      }
      this.onSeek(clamp(this.tAt(e.offsetX), 0, this.dur), false);
    }
    this.invalidate();
  }

  cancelDrag() {
    const d = this.drag;
    this.drag = null;
    if (d?.type === 'marker' && d.active) {
      for (const mk of state.markers) if (d.orig.has(mk.id)) mk.t = d.orig.get(mk.id);
      sortMarkers();
      emit('markers');
    }
    this.invalidate();
  }

  // ---------- drawing ----------
  draw(t) {
    if (t !== this.t) { this.t = t; this.dirty = true; }
    if (this.flashes.size) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    const { ctx, W, H } = this;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    if (!this.dur) return;
    const tl = this.getTimeline();
    const t0 = this.tAt(0), t1 = this.tAt(W);

    this.drawRuler(t0, t1);
    this.drawSegments(tl, t0, t1);
    this.drawWave(t);

    // outside of the video range
    if (tl) {
      ctx.fillStyle = 'rgba(246,247,249,.78)';
      const xs = this.x(tl.start), xe = this.x(tl.end);
      if (xs > 0) ctx.fillRect(0, RULER, xs, H - RULER);
      if (xe < W) ctx.fillRect(xe, RULER, W - xe, H - RULER);
      if (xe < W && xe > 0) {
        ctx.fillStyle = '#9aa1ab';
        ctx.fillRect(xe, RULER, 1, H - RULER);
      }
    }

    // detected beats
    if (state.beats?.times?.length) {
      ctx.fillStyle = 'rgba(50,168,82,.35)';
      const wy = H - SCROLLBAR - 8;
      for (const b of state.beats.times) {
        if (b < t0 || b > t1) continue;
        ctx.fillRect(Math.round(this.x(b)) - 0.5, wy, 1, 5);
      }
    }

    // hover: where a click would put the playhead
    const hv = this.hover;
    if (!this.drag && hv && hv.x != null && !hv.marker) {
      const hx = Math.round(hv.x) + 0.5;
      ctx.strokeStyle = 'rgba(22,24,29,.35)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(hx, RULER); ctx.lineTo(hx, H - SCROLLBAR); ctx.stroke();
      ctx.setLineDash([]);
    }

    this.drawMarkers();

    // box selection
    if (this.drag?.type === 'box') {
      const a = Math.min(this.drag.x0, this.drag.x1), b = Math.max(this.drag.x0, this.drag.x1);
      ctx.fillStyle = 'rgba(50,168,82,.10)';
      ctx.strokeStyle = 'rgba(50,168,82,.6)';
      ctx.fillRect(a, RULER, b - a, H - RULER - SCROLLBAR);
      ctx.strokeRect(a + 0.5, RULER + 0.5, b - a, H - RULER - SCROLLBAR - 1);
    }

    // playhead
    const px = Math.round(this.x(t));
    if (px >= -10 && px <= W + 10) {
      const scrubbing = this.drag?.type === 'scrub';
      ctx.fillStyle = scrubbing ? GREEN : '#16181d';
      ctx.fillRect(px - (scrubbing ? 1 : 0.75), 4, scrubbing ? 2 : 1.5, H - 4 - SCROLLBAR);
      ctx.beginPath();
      ctx.moveTo(px - 6, 2); ctx.lineTo(px + 6, 2); ctx.lineTo(px + 6, 9); ctx.lineTo(px, 14); ctx.lineTo(px - 6, 9);
      ctx.closePath();
      ctx.fill();
    }

    // drag tooltip
    if (this.drag?.type === 'marker' && this.drag.active) {
      const mt = this.drag.primary.t;
      const label = fmtTime(mt) + (this.drag.orig.size > 1 ? `  (${this.drag.orig.size})` : '');
      this.pill(this.x(mt), RULER + 4, label, '#16181d', '#fff');
    } else if (this.drag?.type === 'scrub') {
      this.pill(this.x(t), RULER + 4, fmtTime(t), GREEN, '#fff');
    } else if (this.hover?.marker) {
      const mk = state.markers.find((m) => m.id === this.hover.marker);
      if (mk) this.pill(this.x(mk.t), RULER + 4, fmtTime(mk.t), '#fff', '#16181d', true);
    } else if (!this.drag && hv && hv.x != null) {
      this.pill(hv.x, RULER + 4, fmtTime(clamp(this.tAt(hv.x), 0, this.dur)), 'rgba(255,255,255,.92)', '#5b626d', true);
    }

    // scrollbar
    if (this.hasScrollbar) {
      const { bx, bw } = this.thumb();
      const active = this.drag?.type === 'scrollbar';
      const hot = active || this.hover?.scrollbar;
      ctx.fillStyle = '#eceef1';
      ctx.fillRect(0, H - SCROLLBAR, W, SCROLLBAR);
      ctx.fillStyle = '#dde1e6';
      ctx.fillRect(0, H - SCROLLBAR, W, 1);
      // where the playhead is, as a tick in the track
      ctx.fillStyle = 'rgba(22,24,29,.45)';
      const vis = (W - 16) / this.pps;
      ctx.fillRect(Math.round(bw / 2 + ((t - vis / 2) / Math.max(1e-6, this.dur - vis)) * (W - bw)), H - SCROLLBAR + 2, 1.5, SCROLLBAR - 4);
      ctx.fillStyle = active ? '#5b626d' : hot ? '#7d848f' : '#a3aab4';
      ctx.beginPath();
      ctx.roundRect(bx + 1, H - SCROLLBAR + 2, bw - 2, SCROLLBAR - 3, 4);
      ctx.fill();
      // grip lines
      if (bw > 40) {
        ctx.fillStyle = 'rgba(255,255,255,.8)';
        const cx = Math.round(bx + bw / 2);
        for (const o of [-4, 0, 4]) ctx.fillRect(cx + o, H - SCROLLBAR + 4, 1, SCROLLBAR - 7);
      }
    }
  }

  pill(x, y, text, bg, fg, border = false) {
    const ctx = this.ctx;
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    const w = ctx.measureText(text).width + 12;
    const bx = clamp(x - w / 2, 2, this.W - w - 2);
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(bx, y, w, 18, 9);
    ctx.fill();
    if (border) { ctx.strokeStyle = '#d6dae0'; ctx.stroke(); }
    ctx.fillStyle = fg;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + 6, y + 9.5);
  }

  drawRuler(t0, t1) {
    const { ctx, W } = this;
    const pps = this.pps;
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const step = steps.find((s) => s * pps >= 70) || 300;
    ctx.font = '10px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#8a919c';
    ctx.strokeStyle = '#e3e6ea';
    const start = Math.floor(t0 / step) * step;
    for (let s = start; s <= t1; s += step) {
      const x = Math.round(this.x(s)) + 0.5;
      if (x < 0) continue;
      ctx.beginPath(); ctx.moveTo(x, RULER - 5); ctx.lineTo(x, RULER); ctx.stroke();
      ctx.fillText(step < 1 ? fmtTime(s).replace(/0+$/, '') : fmtTime(s, false), x + 3, RULER / 2 - 1);
      const sub = step / 5;
      for (let k = 1; k < 5; k++) {
        const xs = Math.round(this.x(s + sub * k)) + 0.5;
        ctx.beginPath(); ctx.moveTo(xs, RULER - 2); ctx.lineTo(xs, RULER); ctx.stroke();
      }
    }
    ctx.fillStyle = '#eceef1';
    ctx.fillRect(0, RULER, W, 1);
  }

  drawSegments(tl, t0, t1) {
    const { ctx } = this;
    const y = STRIP_TOP, hh = STRIP_H;
    if (!tl || !tl.segments.length) return;
    const playing = tl.segments.find((s) => this.t >= s.start && this.t < s.end);
    const selected = new Set(state.ui.selMedia);
    for (const s of tl.segments) {
      if (s.end < t0 || s.start > t1) continue;
      const xa = this.x(s.start), xb = this.x(s.end);
      const w = xb - xa;
      if (w < 0.5) continue;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(xa + 0.5, y, Math.max(1, w - 1), hh, Math.min(6, w / 2));
      ctx.clip();
      ctx.fillStyle = s.i % 2 ? '#e9ecef' : '#f1f3f5';
      ctx.fillRect(xa, y, w, hh);
      const img = s.item ? thumbs.get(s.item.id) : null;
      if (s.item && !img) loadThumb(s.item.id).then(() => this.invalidate());
      if (img && img.naturalWidth) {
        const tw = hh * (img.naturalWidth / img.naturalHeight);
        const cw = Math.min(tw, Math.max(w, hh));
        // tile thumbnails across the segment
        const startX = Math.max(xa, -tw);
        for (let x = xa; x < Math.min(xb, this.W); x += cw) {
          if (x + cw < startX) continue;
          const sw = (cw / tw) * img.naturalWidth;
          ctx.drawImage(img, (img.naturalWidth - sw) / 2, 0, sw, img.naturalHeight, x, y, cw, hh);
        }
      }
      if (s !== playing) { ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(xa, y, w, hh); }
      if (this.hover?.seg === s.i) { ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fillRect(xa, y, w, hh); }
      ctx.restore();
      if (s.item && selected.has(s.item.id)) {
        ctx.strokeStyle = GREEN; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.roundRect(xa + 1.5, y + 1, Math.max(1, w - 3), hh - 2, Math.min(5, w / 2)); ctx.stroke();
        ctx.lineWidth = 1;
      }
      if (w > 22 && s.item) {
        const n = String(state.media.indexOf(s.item) + 1);
        ctx.font = '600 10px Inter, system-ui, sans-serif';
        const tw = ctx.measureText(n).width + 8;
        ctx.fillStyle = 'rgba(22,24,29,.65)';
        ctx.beginPath(); ctx.roundRect(xa + 4, y + 4, tw, 15, 7.5); ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textBaseline = 'middle';
        ctx.fillText(n, xa + 8, y + 12);
      }
    }
  }

  drawWave(t) {
    const { ctx, W, H } = this;
    const peaks = engine.peaks;
    if (!peaks) return;
    const top = WAVE_TOP, bottom = H - SCROLLBAR - 10;
    const mid = (top + bottom) / 2, amp = (bottom - top) / 2;
    const sr = engine.buffer.sampleRate;
    const blocks = peaks.length / 2;
    const playX = this.x(t);
    for (let x = 0; x < W; x++) {
      const ta = this.tAt(x), tb = this.tAt(x + 1);
      if (tb < 0 || ta > this.dur) continue;
      let a = Math.floor((ta * sr) / PEAK_BLOCK), b = Math.ceil((tb * sr) / PEAK_BLOCK);
      a = clamp(a, 0, blocks - 1); b = clamp(b, a + 1, blocks);
      let mn = 1, mx = -1;
      for (let i = a; i < b; i++) {
        if (peaks[i * 2] < mn) mn = peaks[i * 2];
        if (peaks[i * 2 + 1] > mx) mx = peaks[i * 2 + 1];
      }
      ctx.fillStyle = x < playX ? '#9fd3ad' : '#cfd4db';
      const y1 = mid - mx * amp, y2 = mid - mn * amp;
      ctx.fillRect(x, y1, 1, Math.max(1, y2 - y1));
    }
  }

  drawMarkers() {
    const { ctx, H, W } = this;
    const sel = new Set(state.ui.selMarkers);
    const now = performance.now();
    for (const m of state.markers) {
      const x = Math.round(this.x(m.t)) + 0.5;
      if (x < -10 || x > W + 10) continue;
      const isSel = sel.has(m.id);
      const isHover = this.hover?.marker === m.id;
      const fl = this.flashes.get(m.id);
      if (fl != null) {
        const a = 1 - (now - fl) / 450;
        if (a <= 0) this.flashes.delete(m.id);
        else {
          ctx.fillStyle = `rgba(50,168,82,${0.35 * a})`;
          ctx.fillRect(x - 6, RULER, 12, H - RULER - SCROLLBAR);
        }
      }
      ctx.fillStyle = isSel ? GREEN : isHover ? '#16181d' : 'rgba(22,24,29,.55)';
      ctx.fillRect(x - (isSel ? 1 : 0.5), RULER, isSel ? 2 : 1, H - RULER - SCROLLBAR);
      // handle
      ctx.beginPath();
      ctx.moveTo(x - 5, RULER - 9); ctx.lineTo(x + 5, RULER - 9); ctx.lineTo(x + 5, RULER - 3); ctx.lineTo(x, RULER + 2); ctx.lineTo(x - 5, RULER - 3);
      ctx.closePath();
      ctx.fill();
    }
  }
}

function nearest(arr, v) {
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; }
  const a = arr[Math.max(0, lo - 1)], b = arr[lo];
  return Math.abs(a - v) < Math.abs(b - v) ? a : b;
}
