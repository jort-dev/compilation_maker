// MP4 export with mediabunny + WebCodecs. Frame-exact: output frame f is composed from the
// segment computed in segments.js, video frames are decoded at exact source timestamps.
import {
  Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource, Input, BlobSource, ALL_FORMATS,
  CanvasSink, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from 'mediabunny';
import { state, playsAsVideo, itemDims } from './state.js';
import { computeTimeline, sampleItem, outputSize } from './segments.js';
import { drawFrame, zoomFor, blurFor, ZOOM_AMOUNT } from './compose.js';
import { getBlob, videoKey, decodeImage, thumbs, loadThumb } from './media.js';
import { engine } from './audio.js';
import { K } from './db.js';

export async function pickCodecs(W, H) {
  const video = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: W, height: H });
  const audio = await getFirstEncodableAudioCodec(['aac', 'opus']);
  return { video, audio };
}

/**
 * @param {{onProgress:(p:{frame:number,total:number})=>void, signal:AbortSignal}} o
 * @returns {Promise<Blob>}
 */
export async function renderVideo({ onProgress, signal }) {
  const buffer = engine.buffer;
  if (!buffer) throw new Error('No music loaded');
  const tl = computeTimeline(buffer.duration);
  if (!tl.segments.length || !state.media.length) throw new Error('Add photos or videos first');
  const fps = tl.fps;
  const { w: W, h: H } = outputSize();
  const fit = state.settings.fit;
  const total = tl.endF - tl.startF;

  const codecs = await pickCodecs(W, H);
  if (!codecs.video) throw new Error('This browser cannot encode video at this size. Try a lower resolution.');

  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const vsrc = new CanvasSource(canvas, { codec: codecs.video, bitrate: Math.round(W * H * fps * 0.1), keyFrameInterval: 2 });
  output.addVideoTrack(vsrc, { frameRate: fps });
  let asrc = null;
  if (codecs.audio) {
    asrc = new AudioBufferSource({ codec: codecs.audio, bitrate: 192000 });
    output.addAudioTrack(asrc);
  }
  output.setMetadataTags({ title: state.song?.name ? `Compilation Maker - ${state.song.name}` : 'Compilation Maker' });
  await output.start();

  // ----- audio, written in 1 s chunks interleaved with video -----
  const sr = buffer.sampleRate;
  const aStart = Math.round(tl.start * sr), aEnd = Math.min(buffer.length, Math.round(tl.end * sr));
  let aPos = aStart;
  const writeAudioUntil = async (sec) => {
    if (!asrc) return;
    const until = Math.min(aEnd, aStart + Math.round(sec * sr));
    while (aPos < until) {
      const n = Math.min(sr, until - aPos);
      const chunk = new AudioBuffer({ length: n, numberOfChannels: buffer.numberOfChannels, sampleRate: sr });
      for (let c = 0; c < buffer.numberOfChannels; c++) chunk.copyToChannel(buffer.getChannelData(c).subarray(aPos, aPos + n), c);
      await asrc.add(chunk);
      aPos += n;
    }
  };

  const inputs = new Map(); // blob key -> {input, track, first}
  const cleanup = () => { for (const v of inputs.values()) v.input.dispose?.(); };

  try {
    let frameNo = 0;
    let lastYield = performance.now();
    const emitFrame = async () => {
      if (signal?.aborted) throw new DOMException('Canceled', 'AbortError');
      await vsrc.add(frameNo / fps, 1 / fps);
      frameNo++;
      if (frameNo % fps === 0) await writeAudioUntil(frameNo / fps + 1);
      if (frameNo % 3 === 0 || frameNo === total) onProgress?.({ frame: frameNo, total });
      // let the UI breathe (progress bar, cancel button)
      if (performance.now() - lastYield > 50) { await new Promise((r) => setTimeout(r, 0)); lastYield = performance.now(); }
    };

    for (const seg of tl.segments) {
      const item = seg.item;
      const dur = seg.end - seg.start;
      const frames = seg.endF - seg.startF;
      if (!item) {
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
        for (let k = 0; k < frames; k++) await emitFrame();
        continue;
      }
      const blur = blurFor(state.settings, item);
      if (playsAsVideo(item)) {
        const ok = await renderVideoSegment(item, seg, frames, dur, fps, { W, H, fit, blur }, ctx, inputs, emitFrame);
        if (ok) continue;
        console.warn('video decode failed, falling back to thumbnail', item.name);
        const img = thumbs.get(item.id) || await loadThumb(item.id);
        for (let k = 0; k < frames; k++) {
          drawFrame(ctx, img, img?.naturalWidth, img?.naturalHeight, { W, H, fit, blur });
          await emitFrame();
        }
        continue;
      }
      // photo
      const { w, h } = itemDims(item);
      const scale = (fit === 'contain' ? Math.min(W / w, H / h) : Math.max(W / w, H / h)) * (1 + (item.s.zoom ? (item.s.zoomAmount ?? ZOOM_AMOUNT) : 0));
      const maxSide = Math.ceil(Math.max(w, h) * Math.min(1, scale * 1.05));
      const blob = await getBlob(K.file(item.id));
      const bmp = await decodeImage(blob, maxSide, item);
      for (let k = 0; k < frames; k++) {
        const local = k / fps;
        const smp = sampleItem(item, local, dur);
        drawFrame(ctx, bmp, bmp.width, bmp.height, { W, H, fit, blur, zoom: zoomFor(item, smp.progress) });
        await emitFrame();
      }
      bmp.close();
    }

    await writeAudioUntil(tl.end - tl.start + 1);
    await output.finalize();
  } catch (e) {
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    throw e;
  } finally {
    cleanup();
  }
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

async function renderVideoSegment(item, seg, frames, dur, fps, o, ctx, inputs, emitFrame) {
  const { W, H, fit } = o;
  const key = videoKey(item);
  let rec = inputs.get(key);
  if (!rec) {
    try {
      const blob = await getBlob(key);
      const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) return false;
      const first = await track.getFirstTimestamp();
      const dw = await track.getDisplayWidth(), dh = await track.getDisplayHeight();
      rec = { input, track, first, dw, dh };
      inputs.set(key, rec);
    } catch (e) {
      console.warn(e);
      return false;
    }
  }
  const s = fit === 'contain' ? Math.min(W / rec.dw, H / rec.dh) : Math.max(W / rec.dw, H / rec.dh);
  const sw = Math.max(2, Math.round(rec.dw * s)), sh = Math.max(2, Math.round(rec.dh * s));
  const sink = new CanvasSink(rec.track, { width: sw, height: sh, fit: 'fill', poolSize: 2 });
  const stamps = [];
  for (let k = 0; k < frames; k++) stamps.push(rec.first + sampleItem(item, k / fps, dur).t);
  let last = null;
  let k = 0;
  for await (const wc of sink.canvasesAtTimestamps(stamps)) {
    if (wc) last = wc.canvas;
    drawFrame(ctx, last, sw, sh, o);
    await emitFrame();
    if (++k >= frames) break;
  }
  // in case the iterator ended early
  for (; k < frames; k++) { drawFrame(ctx, last, sw, sh, o); await emitFrame(); }
  return true;
}
