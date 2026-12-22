// Offline beat detection: spectral-flux onset envelope -> tempo by autocorrelation ->
// dynamic-programming beat tracking (Ellis 2007). Runs in small chunks to keep the UI responsive.

const N = 1024;      // FFT size (at ~22 kHz)
const HOP = 128;     // ~5.8 ms resolution

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

const yieldUI = () => new Promise((r) => setTimeout(r, 0));

/**
 * @param {AudioBuffer} buffer
 * @param {(p:number)=>void} [onProgress]
 * @returns {Promise<{bpm:number, times:number[]}>}
 */
export async function detectBeats(buffer, onProgress) {
  // mono + downsample by 2 (to ~22 kHz)
  const ds = buffer.sampleRate > 30000 ? 2 : 1;
  const sr = buffer.sampleRate / ds;
  const len = Math.floor(buffer.length / ds);
  const mono = new Float32Array(len);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[i * ds] / buffer.numberOfChannels;
  }

  const frames = Math.max(0, Math.floor((len - N) / HOP));
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const bins = N / 2;
  const maxBin = Math.floor((8000 / sr) * N); // ignore very high frequencies
  let prev = new Float32Array(bins);
  let cur = new Float32Array(bins);
  const env = new Float32Array(frames);
  const re = new Float32Array(N), im = new Float32Array(N);

  for (let f = 0; f < frames; f++) {
    const o = f * HOP;
    for (let i = 0; i < N; i++) { re[i] = mono[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    let flux = 0;
    for (let k = 1; k < maxBin; k++) {
      const mag = Math.log1p(100 * Math.hypot(re[k], im[k]));
      cur[k] = mag;
      const d = mag - prev[k];
      if (d > 0) flux += d;
    }
    env[f] = flux;
    [prev, cur] = [cur, prev];
    if ((f & 2047) === 0) { onProgress?.(f / frames * 0.8); await yieldUI(); }
  }

  // detrend (subtract local mean), rectify, normalize
  const fps = sr / HOP;
  const w = Math.round(fps * 0.4);
  const on = new Float32Array(frames);
  let acc = 0;
  const pre = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) { acc += env[i]; pre[i + 1] = acc; }
  let sum = 0, sq = 0;
  for (let i = 0; i < frames; i++) {
    const a = Math.max(0, i - w), b = Math.min(frames, i + w + 1);
    const mean = (pre[b] - pre[a]) / (b - a);
    on[i] = Math.max(0, env[i] - mean);
    sum += on[i]; sq += on[i] * on[i];
  }
  const mu = sum / frames, sd = Math.sqrt(Math.max(1e-9, sq / frames - mu * mu));
  for (let i = 0; i < frames; i++) on[i] /= sd;
  onProgress?.(0.85);
  await yieldUI();

  // tempo: autocorrelation weighted around 120 BPM
  const minLag = Math.floor((fps * 60) / 200), maxLag = Math.ceil((fps * 60) / 55);
  const ac = new Float32Array(maxLag + 2);
  const M = Math.min(frames, Math.round(fps * 90)); // analyse up to 90s from the middle
  const s0 = Math.max(0, Math.floor(frames / 2 - M / 2));
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = s0; i < s0 + M - lag; i++) s += on[i] * on[i + lag];
    ac[lag] = s / (M - lag);
  }
  let best = minLag, bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const wgt = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    const sc = ac[lag] * wgt;
    if (sc > bestScore) { bestScore = sc; best = lag; }
  }
  // parabolic refinement of the period
  const y0 = ac[best - 1] || 0, y1 = ac[best], y2 = ac[best + 1] || 0;
  const denom = y0 - 2 * y1 + y2;
  const period = best + (denom !== 0 ? (0.5 * (y0 - y2)) / denom : 0);
  const bpm = (60 * fps) / period;
  onProgress?.(0.9);
  await yieldUI();

  // DP beat tracking
  const alpha = 100;
  const score = new Float32Array(frames);
  const back = new Int32Array(frames).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let i = 0; i < frames; i++) {
    let bestV = 0, bestJ = -1;
    for (let d = lo; d <= hi; d++) {
      const j = i - d;
      if (j < 0) break;
      const pen = Math.log(d / period);
      const v = score[j] - alpha * pen * pen;
      if (v > bestV) { bestV = v; bestJ = j; }
    }
    score[i] = on[i] + bestV;
    back[i] = bestJ;
  }
  // start from best score in the last period
  let end = frames - 1, endV = -Infinity;
  for (let i = Math.max(0, frames - Math.round(period)); i < frames; i++) if (score[i] > endV) { endV = score[i]; end = i; }
  const idx = [];
  for (let i = end; i >= 0; i = back[i]) idx.push(i);
  idx.reverse();

  // frame index -> seconds (window centre), refined with parabolic peak of the onset curve
  const times = idx.map((i) => {
    let p = i;
    for (let k = Math.max(0, i - 2); k <= Math.min(frames - 1, i + 2); k++) if (on[k] > on[p]) p = k;
    const a = on[p - 1] || 0, b = on[p], c = on[p + 1] || 0;
    const dd = a - 2 * b + c;
    const frac = dd !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / dd)) : 0;
    return ((p + frac) * HOP + N / 2) / sr;
  });
  onProgress?.(1);
  return { bpm: Math.round(bpm * 10) / 10, times };
}
