// Song playback with the Web Audio API. Playback runs on the audio thread, so UI work
// (drawing, marking) can never make the music stutter. Time is read from the output clock
// (getOutputTimestamp) so marks match what the user actually hears.

class AudioEngine {
  constructor() {
    this.ctx = null;
    this.buffer = null;
    this.src = null;
    this.gain = null;
    this.playing = false;
    this.offset = 0;      // song position when paused / at start of play
    this.startCtx = 0;    // ctx time at which offset was scheduled
    this.onEnded = null;
    this.peaks = null;    // Float32Array of [min,max] pairs per PEAK_BLOCK samples
  }

  ensureCtx() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  async load(blob) {
    const ctx = this.ensureCtx();
    this.stop();
    const buf = await blob.arrayBuffer();
    this.buffer = await ctx.decodeAudioData(buf);
    this.offset = 0;
    this.peaks = computePeaks(this.buffer);
    return this.buffer;
  }

  unload() {
    this.stop();
    this.buffer = null;
    this.peaks = null;
    this.offset = 0;
  }

  get duration() { return this.buffer ? this.buffer.duration : 0; }

  play(from = this.offset) {
    if (!this.buffer) return;
    const ctx = this.ensureCtx();
    if (ctx.state === 'suspended') ctx.resume();
    this._killSource();
    from = Math.max(0, Math.min(from, this.duration - 0.001));
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.gain);
    const when = ctx.currentTime + 0.01;
    src.start(when, from);
    src.onended = () => {
      if (this.src !== src) return;
      this.playing = false;
      this.offset = this.duration;
      this.src = null;
      this.onEnded?.();
    };
    this.src = src;
    this.startCtx = when;
    this.offset = from;
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    const t = this.time();
    this._killSource();
    this.playing = false;
    this.offset = Math.min(t, this.duration);
  }

  stop() {
    this._killSource();
    this.playing = false;
  }

  seek(t) {
    t = Math.max(0, Math.min(t, this.duration));
    if (this.playing) this.play(t);
    else this.offset = t;
  }

  _killSource() {
    if (this.src) {
      const s = this.src;
      this.src = null;
      try { s.onended = null; s.stop(); s.disconnect(); } catch { /* already stopped */ }
    }
  }

  /**
   * Song position currently heard at the speakers.
   * @param {number} [perfNow] performance.now()-based timestamp (e.g. KeyboardEvent.timeStamp) for precise marking.
   */
  time(perfNow) {
    if (!this.playing) return this.offset;
    const ctx = this.ctx;
    let ctxTime;
    const ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    if (ts && ts.performanceTime > 0 && ts.contextTime > 0) {
      const now = perfNow ?? performance.now();
      ctxTime = ts.contextTime + (now - ts.performanceTime) / 1000;
    } else {
      ctxTime = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    }
    return Math.max(0, Math.min(this.duration, this.offset + (ctxTime - this.startCtx)));
  }
}

export const PEAK_BLOCK = 256;

function computePeaks(buffer) {
  const n = Math.ceil(buffer.length / PEAK_BLOCK);
  const out = new Float32Array(n * 2);
  const chans = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let mn = 1, mx = -1;
    const a = i * PEAK_BLOCK, b = Math.min(buffer.length, a + PEAK_BLOCK);
    for (const ch of chans) {
      for (let j = a; j < b; j += 2) {
        const v = ch[j];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
    }
    out[i * 2] = mn;
    out[i * 2 + 1] = mx;
  }
  return out;
}

export const engine = new AudioEngine();
