// Live preview: draws the frame for the current song time into a canvas using the same
// timeline math and compositing as the export. Videos play through pooled <video> elements
// that get re-synced when they drift; the next segment's video is pre-seeked so cuts are instant.
import { state, playsAsVideo } from './state.js';
import { segmentAt, sampleItem, outputSize } from './segments.js';
import { drawFrame, zoomFor, blurFor } from './compose.js';
import { getPhotoBitmap, getUrl, videoKey, thumbs, loadThumb } from './media.js';

const POOL_MAX = 6;

export class Preview {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.pool = new Map(); // item id -> {el, key, ready}
    this.photos = new Map(); // id -> ImageBitmap (resolved)
    this.size = { w: 0, h: 0 };
    this.onNeedRedraw = null;
  }

  setSize(maxW, maxH) {
    const { w, h } = outputSize();
    const s = Math.min(maxW / w, maxH / h);
    const cssW = Math.max(1, Math.floor(w * s)), cssH = Math.max(1, Math.floor(h * s));
    const dpr = Math.min(2, devicePixelRatio || 1);
    const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.size = { w: pw, h: ph };
  }

  video(item) {
    let v = this.pool.get(item.id);
    const key = videoKey(item);
    if (v && v.key === key) {
      this.pool.delete(item.id); this.pool.set(item.id, v); // LRU bump
      return v;
    }
    if (v) this.drop(item.id);
    const el = document.createElement('video');
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    v = { el, key, ready: false };
    el.addEventListener('loadeddata', () => { v.ready = true; this.onNeedRedraw?.(); });
    el.addEventListener('seeked', () => this.onNeedRedraw?.());
    getUrl(key).then((u) => { if (u) el.src = u; });
    this.pool.set(item.id, v);
    while (this.pool.size > POOL_MAX) this.drop(this.pool.keys().next().value);
    return v;
  }

  drop(id) {
    const v = this.pool.get(id);
    if (!v) return;
    v.el.pause();
    v.el.removeAttribute('src');
    v.el.load();
    this.pool.delete(id);
  }

  photo(item) {
    const b = this.photos.get(item.id);
    if (b !== undefined) return b;
    this.photos.set(item.id, null);
    const max = Math.max(this.size.w, this.size.h) * 1.2;
    getPhotoBitmap(item, Math.max(800, Math.ceil(max / 400) * 400)).then((bmp) => {
      this.photos.set(item.id, bmp);
      this.onNeedRedraw?.();
    });
    return null;
  }

  clearPhotos() { this.photos.clear(); }

  render(tl, t, playing) {
    const { ctx } = this;
    const W = this.canvas.width, H = this.canvas.height;
    const fit = state.settings.fit;
    // outside the video range: show the nearest edge frame, dimmed
    let dim = false;
    if (tl && tl.segments.length && (t < tl.start || t >= tl.end)) {
      dim = true;
      playing = false;
      t = t < tl.start ? tl.start : tl.end - 1 / tl.fps;
    }
    const seg = tl ? segmentAt(tl, t) : null;
    const activeIds = new Set();
    if (!seg || !seg.item) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      this.pauseAllExcept(activeIds);
      return null;
    }
    const item = seg.item;
    const local = t - seg.start;
    const dur = seg.end - seg.start;
    const smp = sampleItem(item, local, dur);
    const blur = blurFor(state.settings, item);
    activeIds.add(item.id);

    if (smp.video) {
      const v = this.video(item);
      const el = v.el;
      if (playing && smp.rate > 0) {
        const rate = Math.min(16, Math.max(0.0625, smp.rate));
        if (Math.abs(el.playbackRate - rate) > 0.001) el.playbackRate = rate;
        const drift = Math.abs(el.currentTime - smp.t);
        if (!el.seeking && (drift > 0.15 || (el.paused && drift > 0.04))) el.currentTime = smp.t;
        if (el.paused) el.play().catch(() => {});
      } else {
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - smp.t) > 0.02) el.currentTime = smp.t;
      }
      if (v.ready && el.readyState >= 2) drawFrame(ctx, el, el.videoWidth, el.videoHeight, { W, H, fit, blur });
      else this.drawThumb(item, { W, H, fit, blur });
    } else {
      const bmp = this.photo(item);
      const o = { W, H, fit, blur, zoom: zoomFor(item, smp.progress) };
      if (bmp) drawFrame(ctx, bmp, bmp.width, bmp.height, o);
      else this.drawThumb(item, o);
    }

    // pre-roll the next segment's video
    const next = tl.segments[seg.i + 1];
    if (next?.item && playsAsVideo(next.item) && next.item.id !== item.id) {
      activeIds.add(next.item.id);
      const nv = this.video(next.item);
      const ns = sampleItem(next.item, 0, next.end - next.start);
      if (!nv.el.paused) nv.el.pause();
      if (!nv.el.seeking && Math.abs(nv.el.currentTime - ns.t) > 0.03) nv.el.currentTime = ns.t;
    }
    this.pauseAllExcept(activeIds);
    if (dim) { ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(0, 0, W, H); }
    return dim ? null : seg;
  }

  drawThumb(item, o) {
    const img = thumbs.get(item.id);
    if (img) drawFrame(this.ctx, img, img.naturalWidth, img.naturalHeight, o);
    else {
      this.ctx.fillStyle = '#000';
      this.ctx.fillRect(0, 0, o.W, o.H);
      loadThumb(item.id).then(() => this.onNeedRedraw?.());
    }
  }

  pauseAllExcept(ids) {
    for (const [id, v] of this.pool) if (!ids.has(id) && !v.el.paused) v.el.pause();
  }

  forget(ids) {
    for (const id of ids) { this.drop(id); this.photos.delete(id); }
  }
}
