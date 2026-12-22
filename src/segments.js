// Timeline math shared by preview and export, so the preview shows exactly what gets rendered.
//
// Frame rule: markers are snapped to the nearest output frame (round(t*fps)). Output frame f
// (time f/fps) shows the segment whose start frame is the greatest one <= f.
import { state, playsAsVideo, clipRange } from './state.js';

export const qFrame = (t, fps) => Math.round(t * fps);

/**
 * @returns {{start:number,end:number,segments:Array<{i:number,start:number,end:number,item:object|null}>}}
 * start/end: video range in song seconds (frame aligned).
 */
export function computeTimeline(songDur) {
  const { fps, intro, endMode, photoMax, runOut } = state.settings;
  const media = state.media;
  const N = media.length;
  const songFrames = Math.floor(songDur * fps);

  // unique, frame-quantized boundaries inside (0, song)
  const frames = [];
  let prev = -1;
  for (const m of state.markers) {
    const f = qFrame(m.t, fps);
    if (f <= 0 || f >= songFrames || f === prev) continue;
    frames.push(f);
    prev = f;
  }
  frames.sort((a, b) => a - b);

  let startF = 0;
  if (intro === 'first' && frames.length) startF = frames[0];
  let bounds = [startF, ...frames.filter((f) => f > startF)];

  let endF = songFrames;
  let truncated = false;
  if (runOut === 'end' && N && bounds.length > N) {
    truncated = true;
    endF = bounds[N];
    bounds = bounds.slice(0, N);
  } else if (endMode === 'marker' && bounds.length > 1) {
    endF = bounds[bounds.length - 1];
    bounds = bounds.slice(0, -1);
  }

  const segments = bounds.map((f, i) => ({
    i,
    startF: f,
    endF: i + 1 < bounds.length ? bounds[i + 1] : endF,
    item: N ? media[i % N] : null,
  }));

  if (endMode === 'item' && segments.length && !truncated) {
    const last = segments[segments.length - 1];
    if (last.item) {
      let natural = photoMax;
      if (playsAsVideo(last.item)) {
        const [a, b] = clipRange(last.item);
        natural = b - a;
      }
      last.endF = Math.min(songFrames, last.startF + Math.max(1, Math.round(natural * fps)));
      endF = last.endF;
    }
  }

  for (const s of segments) {
    s.start = s.startF / fps;
    s.end = s.endF / fps;
  }
  return { start: startF / fps, end: endF / fps, startF, endF, segments, fps };
}

/** Segment that is on screen at song time t (or null outside the video range). */
export function segmentAt(tl, t) {
  const f = Math.floor(t * tl.fps + 1e-6);
  if (f < tl.startF || f >= tl.endF) return null;
  const segs = tl.segments;
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].startF <= f) lo = mid; else hi = mid - 1;
  }
  return segs[lo] || null;
}

/**
 * Where in the item to sample at `local` seconds into a segment of length `dur`.
 * Videos: {t: source seconds, rate}; photos: {progress 0..1}.
 */
export function sampleItem(item, local, dur) {
  if (!playsAsVideo(item)) return { video: false, progress: dur > 0 ? Math.min(1, Math.max(0, local / dur)) : 0 };
  const [a, b] = clipRange(item);
  const L = b - a;
  const eps = 0.001;
  let t, rate = 1;
  if (dur > L + 1e-3) {
    switch (item.s.longer) {
      case 'loop': t = a + (local % L); break;
      case 'bounce': {
        const p = local % (2 * L);
        t = a + (p < L ? p : 2 * L - p);
        rate = p < L ? 1 : -1;
        break;
      }
      case 'freeze': t = a + Math.min(local, L - eps); if (local >= L) rate = 0; break;
      default: rate = L / dur; t = a + local * rate; // slow
    }
  } else if (dur < L - 1e-3 && item.s.shorter === 'speed') {
    rate = L / dur;
    t = a + local * rate;
  } else {
    t = a + local;
  }
  return { video: true, t: Math.min(Math.max(a, t), b - eps), rate };
}

/** Aspect ratio suggestion from media orientations. */
export function suggestAspect() {
  let land = 0, port = 0, sq = 0;
  for (const m of state.media) {
    const r = (m.w || 1) / (m.h || 1);
    if (r > 1.1) land++;
    else if (r < 0.9) port++;
    else sq++;
  }
  if (!land && !port && !sq) return '16:9';
  if (port > land && port >= sq) return '9:16';
  if (land >= port && land >= sq) return '16:9';
  return '1:1';
}

export const ASPECTS = ['16:9', '9:16', '1:1', '4:5', '4:3'];

export function outputSize() {
  const aspect = state.settings.aspect || suggestAspect();
  const [aw, ah] = aspect.split(':').map(Number);
  const short = state.settings.res;
  let w, h;
  if (aw >= ah) { h = short; w = (short * aw) / ah; } else { w = short; h = (short * ah) / aw; }
  const even = (v) => Math.round(v / 2) * 2;
  return { w: even(w), h: even(h), aspect };
}
