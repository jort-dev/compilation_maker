// Generated sample content: identicon-style photos, short animated videos and a synthesized beat.
import { Output, Mp4OutputFormat, BufferTarget, CanvasSource, getFirstEncodableVideoCodec, QUALITY_MEDIUM } from 'mediabunny';
import { canvasToBlob } from './media.js';

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function identicon(ctx, W, H, seed, t = 0) {
  const r = rng(seed);
  const hue = Math.floor(r() * 360);
  const hue2 = (hue + 40 + r() * 80) % 360;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, `hsl(${hue2} 70% 94%)`);
  g.addColorStop(1, `hsl(${hue} 60% 86%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // background rings
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.strokeStyle = `hsl(${hue} 60% 45%)`;
  ctx.lineWidth = Math.min(W, H) * 0.02;
  for (let i = 1; i < 7; i++) {
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, (Math.min(W, H) * 0.12 * i + t * 40) % (Math.max(W, H) * 0.8), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
  // 5x5 mirrored grid
  const cells = [];
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) cells.push(r() > 0.5);
  const size = Math.min(W, H) * 0.56;
  const cs = size / 5;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(Math.sin(t * Math.PI) * 0.25);
  const sc = 1 + 0.06 * Math.sin(t * Math.PI * 4);
  ctx.scale(sc, sc);
  ctx.fillStyle = `hsl(${hue} 65% 45%)`;
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const on = cells[y * 3 + (x < 3 ? x : 4 - x)];
      if (!on) continue;
      const px = -size / 2 + x * cs, py = -size / 2 + y * cs;
      ctx.beginPath();
      ctx.roundRect(px + cs * 0.04, py + cs * 0.04, cs * 0.92, cs * 0.92, cs * 0.18);
      ctx.fill();
    }
  }
  ctx.restore();
}

const SIZES = [[1600, 900], [1600, 900], [1600, 900], [1200, 1200], [900, 1600], [1600, 1200]];

export async function samplePhotos(count = 10) {
  const files = [];
  const base = Math.floor(Math.random() * 1e6);
  for (let i = 0; i < count; i++) {
    const [W, H] = SIZES[i % SIZES.length];
    const c = new OffscreenCanvas(W, H);
    identicon(c.getContext('2d'), W, H, base + i * 7919);
    const blob = await canvasToBlob(c, 'image/jpeg', 0.9);
    files.push(new File([blob], `sample-${String(i + 1).padStart(2, '0')}.jpg`, { type: 'image/jpeg', lastModified: Date.now() - (count - i) * 60000 }));
  }
  return files;
}

export async function sampleVideos(count = 3, seconds = 2.5) {
  const W = 1280, H = 720, fps = 30;
  const codec = await getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width: W, height: H });
  if (!codec) return [];
  const files = [];
  const base = Math.floor(Math.random() * 1e6);
  for (let i = 0; i < count; i++) {
    const c = new OffscreenCanvas(W, H);
    const ctx = c.getContext('2d');
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const src = new CanvasSource(c, { codec, bitrate: QUALITY_MEDIUM });
    output.addVideoTrack(src, { frameRate: fps });
    await output.start();
    const frames = Math.round(seconds * fps);
    for (let f = 0; f < frames; f++) {
      identicon(ctx, W, H, base + i * 104729, f / frames);
      // frame counter strip so motion/time is visible
      ctx.fillStyle = 'rgba(0,0,0,.35)';
      ctx.fillRect(0, H - 10, (W * (f + 1)) / frames, 10);
      await src.add(f / fps, 1 / fps);
    }
    await output.finalize();
    const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
    files.push(new File([blob], `sample-clip-${i + 1}.mp4`, { type: 'video/mp4', lastModified: Date.now() }));
  }
  return files;
}

/** Synthesized 120 BPM groove (~32 s) as a WAV file. */
export async function sampleSong() {
  const sr = 44100, bpm = 120, bars = 16, beat = 60 / bpm;
  const dur = bars * 4 * beat + 1;
  const ctx = new OfflineAudioContext(1, Math.ceil(sr * dur), sr);
  const master = ctx.createGain();
  master.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp).connect(ctx.destination);

  const noise = ctx.createBuffer(1, sr, sr);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const kick = (t) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
    g.gain.setValueAtTime(1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    o.connect(g).connect(master);
    o.start(t); o.stop(t + 0.45);
  };
  const hiss = (t, len, freq, type, vol) => {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise;
    f.type = type; f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    s.connect(f).connect(g).connect(master);
    s.start(t, Math.random() * 0.5); s.stop(t + len + 0.05);
  };
  const tone = (t, freq, len, type, vol) => {
    const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
    o.type = type; o.frequency.value = freq;
    f.type = 'lowpass'; f.frequency.value = 1800;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(f).connect(g).connect(master);
    o.start(t); o.stop(t + len + 0.05);
  };
  const roots = [55, 43.65, 65.41, 49]; // A1 F1 C2 G1
  const chords = [[220, 261.6, 329.6], [174.6, 220, 261.6], [261.6, 329.6, 392], [196, 246.9, 293.7]];
  for (let bar = 0; bar < bars; bar++) {
    const b0 = bar * 4 * beat;
    const ci = Math.floor(bar / 1) % 4;
    for (let q = 0; q < 4; q++) {
      const t = b0 + q * beat;
      kick(t);
      if (q % 2 === 1) hiss(t, 0.2, 1800, 'bandpass', 0.7);
      hiss(t + beat / 2, 0.05, 7000, 'highpass', 0.25);
      hiss(t, 0.04, 8000, 'highpass', 0.15);
      tone(t + beat / 2, roots[ci] * 2, beat * 0.45, 'sawtooth', 0.22);
    }
    if (bar >= 4) for (const f of chords[ci]) tone(b0, f, beat * 3.5, 'triangle', 0.07);
  }
  const buf = await ctx.startRendering();
  return new File([wav(buf)], 'sample-beat-120bpm.wav', { type: 'audio/wav', lastModified: Date.now() });
}

function wav(buf) {
  const ch = buf.getChannelData(0), n = ch.length;
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, buf.sampleRate, true); out.setUint32(28, buf.sampleRate * 2, true);
  out.setUint16(32, 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ch[i])) * 0x7fff, true);
  return new Blob([out.buffer], { type: 'audio/wav' });
}
