// Media import: metadata, thumbnails, motion-photo (live photo) detection, EXIF dates.
// Also holds runtime caches for blobs, thumbnails and decoded photos.
import { dbGet, dbPut, K } from './db.js';
import { DEFAULT_ITEM, state } from './state.js';
import { uid, baseName } from './util.js';

const THUMB = 240;

// ---------- runtime caches ----------
const blobCache = new Map();   // key -> Blob
const urlCache = new Map();    // key -> object URL
export const thumbs = new Map(); // id -> HTMLImageElement (decoded)

export async function getBlob(key) {
  if (blobCache.has(key)) return blobCache.get(key);
  const b = await dbGet(key);
  if (b) blobCache.set(key, b);
  return b;
}
export function cacheBlob(key, blob) { blobCache.set(key, blob); }

export async function getUrl(key) {
  if (urlCache.has(key)) return urlCache.get(key);
  const b = await getBlob(key);
  if (!b) return null;
  const u = URL.createObjectURL(b);
  urlCache.set(key, u);
  return u;
}

/** Blob for what plays in the compilation: video file, or the live part of a photo */
export const videoKey = (m) => (m.type === 'video' ? K.file(m.id) : K.live(m.id));

export async function loadThumb(id) {
  if (thumbs.has(id)) return thumbs.get(id);
  const b = await getBlob(K.thumb(id));
  if (!b) return null;
  const img = new Image();
  img.src = URL.createObjectURL(b);
  await img.decode().catch(() => {});
  thumbs.set(id, img);
  return img;
}

// photo bitmaps for preview, LRU
const PHOTO_LRU = 40;
const photoCache = new Map(); // id -> Promise<ImageBitmap>
export function getPhotoBitmap(m, maxSide = 1600) {
  const key = m.id + '@' + maxSide;
  if (photoCache.has(key)) {
    const p = photoCache.get(key);
    photoCache.delete(key);
    photoCache.set(key, p);
    return p;
  }
  const p = (async () => {
    const blob = await getBlob(K.file(m.id));
    if (!blob) return null;
    return decodeImage(blob, maxSide, m);
  })().catch(() => null);
  photoCache.set(key, p);
  while (photoCache.size > PHOTO_LRU) {
    const [k, old] = photoCache.entries().next().value;
    photoCache.delete(k);
    old.then((b) => b?.close?.());
  }
  return p;
}

export async function decodeImage(blob, maxSide, m) {
  const w = m?.w, hh = m?.h;
  const opts = { imageOrientation: 'from-image' };
  if (w && hh && Math.max(w, hh) > maxSide) {
    const s = maxSide / Math.max(w, hh);
    opts.resizeWidth = Math.round(w * s);
    opts.resizeHeight = Math.round(hh * s);
    opts.resizeQuality = 'high';
  }
  return createImageBitmap(blob, opts);
}

// ---------- import ----------
const isAudio = (f) => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|oga|flac|opus)$/i.test(f.name);
const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv)$/i.test(f.name);
const isImage = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(f.name);

export function classify(files) {
  const audio = [], media = [];
  for (const f of files) {
    if (isAudio(f)) audio.push(f);
    else if (isVideo(f) || isImage(f)) media.push(f);
  }
  return { audio, media };
}

/**
 * Import photo/video files. iPhone live photos (IMG_1.HEIC + IMG_1.MOV) are paired.
 * @param {File[]} files
 * @param {(done:number,total:number)=>void} onProgress
 * @returns {Promise<object[]>} new media items
 */
export async function importMedia(files, onProgress) {
  // Pair photo+short video with the same base name (Apple live photos)
  const byBase = new Map();
  for (const f of files) {
    const b = baseName(f.name).toLowerCase();
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(f);
  }
  const jobs = [];
  const paired = new Set();
  for (const group of byBase.values()) {
    const img = group.find(isImage);
    const vid = group.find(isVideo);
    if (img && vid && /\.(mov|mp4)$/i.test(vid.name)) {
      jobs.push({ file: img, liveFile: vid });
      paired.add(img); paired.add(vid);
    }
  }
  for (const f of files) if (!paired.has(f)) jobs.push({ file: f });

  const out = [];
  let done = 0;
  for (const job of jobs) {
    try {
      const item = isVideo(job.file) ? await importVideo(job.file) : await importPhoto(job.file, job.liveFile);
      if (item) out.push(item);
    } catch (e) {
      console.warn('import failed', job.file.name, e);
    }
    onProgress?.(++done, jobs.length);
  }
  return out;
}

function baseItem(file, type) {
  return {
    id: uid(), name: file.name, size: file.size, date: file.lastModified || Date.now(),
    type, w: 0, h: 0, duration: 0, live: null, s: { ...DEFAULT_ITEM, ...(state.settings.itemDefaults || {}) },
  };
}

async function importPhoto(file, liveFile) {
  const item = baseItem(file, 'photo');
  const head = await file.slice(0, 256 * 1024).arrayBuffer();
  const exifDate = readExifDate(head);
  if (exifDate) item.date = exifDate;

  // motion photo: embedded MP4 after the JPEG data (Google / Samsung)
  let liveBlob = liveFile || null;
  if (!liveBlob && /jpe?g|heic|heif/i.test(file.type + file.name)) {
    const off = await findEmbeddedMp4(file);
    if (off > 0) liveBlob = new Blob([file.slice(off)], { type: 'video/mp4' });
  }

  let bmp = null;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch { /* e.g. HEIC in Chrome */ }

  let liveMeta = null;
  if (liveBlob) {
    liveMeta = await probeVideo(liveBlob).catch(() => null);
    if (liveMeta && liveMeta.duration > 0.2) {
      item.live = { duration: liveMeta.duration, w: liveMeta.w, h: liveMeta.h };
    } else liveBlob = null;
  }

  if (bmp) {
    item.w = bmp.width; item.h = bmp.height;
    await saveThumb(item.id, bmp, bmp.width, bmp.height);
    bmp.close();
  } else if (liveMeta?.poster) {
    // photo not decodable: use the first frame of the live video as the photo
    item.w = liveMeta.w; item.h = liveMeta.h;
    const blob = await canvasToBlob(liveMeta.poster, 'image/jpeg', 0.92);
    await dbPut(K.file(item.id), blob);
    cacheBlob(K.file(item.id), blob);
    await saveThumb(item.id, liveMeta.poster, liveMeta.w, liveMeta.h);
    if (liveBlob) await storeLive(item.id, liveBlob);
    return item;
  } else {
    return null;
  }
  await dbPut(K.file(item.id), file);
  cacheBlob(K.file(item.id), file);
  if (liveBlob) await storeLive(item.id, liveBlob);
  return item;
}

async function storeLive(id, blob) {
  await dbPut(K.live(id), blob);
  cacheBlob(K.live(id), blob);
}

async function importVideo(file) {
  const item = baseItem(file, 'video');
  const meta = await probeVideo(file);
  item.w = meta.w; item.h = meta.h; item.duration = meta.duration;
  if (meta.poster) await saveThumb(item.id, meta.poster, meta.w, meta.h);
  await dbPut(K.file(item.id), file);
  cacheBlob(K.file(item.id), file);
  return item;
}

/** Load a video in an element to read duration, display size and a poster frame. */
export function probeVideo(blob) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    const url = URL.createObjectURL(blob);
    const cleanup = () => { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('video probe timeout')); }, 15000);
    v.onerror = () => { clearTimeout(timer); cleanup(); reject(new Error('video not decodable')); };
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(0.15, (v.duration || 1) / 3);
    };
    v.onseeked = () => {
      clearTimeout(timer);
      const w = v.videoWidth, hh = v.videoHeight;
      let poster = null;
      try {
        poster = new OffscreenCanvas(w, hh);
        poster.getContext('2d').drawImage(v, 0, 0, w, hh);
      } catch { poster = null; }
      const duration = v.duration;
      cleanup();
      resolve({ w, h: hh, duration, poster });
    };
    v.src = url;
  });
}

async function saveThumb(id, src, w, hh) {
  const s = Math.min(1, THUMB / Math.min(w, hh));
  const tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(hh * s));
  const c = new OffscreenCanvas(tw, th);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, tw, th);
  const blob = await canvasToBlob(c, 'image/jpeg', 0.82);
  await dbPut(K.thumb(id), blob);
  cacheBlob(K.thumb(id), blob);
}

export function canvasToBlob(c, type, quality) {
  if (c.convertToBlob) return c.convertToBlob({ type, quality });
  return new Promise((r) => c.toBlob(r, type, quality));
}

/** Find an MP4 ('ftyp' box) appended to a JPEG. Returns byte offset or -1. */
async function findEmbeddedMp4(file) {
  if (file.size < 4096) return -1;
  const buf = new Uint8Array(await file.arrayBuffer());
  const brands = ['mp4', 'iso', 'qt ', 'avc', 'hei', 'MSN', 'M4V', '3gp'];
  for (let i = 1024; i < buf.length - 12; i++) {
    if (buf[i] === 0x66 && buf[i + 1] === 0x74 && buf[i + 2] === 0x79 && buf[i + 3] === 0x70) { // 'ftyp'
      const size = (buf[i - 4] << 24) | (buf[i - 3] << 16) | (buf[i - 2] << 8) | buf[i - 1];
      const brand = String.fromCharCode(buf[i + 4], buf[i + 5], buf[i + 6]);
      if (size >= 8 && size <= 256 && brands.some((b) => brand.startsWith(b.slice(0, 3)))) {
        if (!brand.startsWith('hei')) return i - 4; // skip HEIC container's own ftyp
      }
    }
  }
  return -1;
}

/** Minimal EXIF DateTimeOriginal reader for JPEGs. Returns ms timestamp or null. */
function readExifDate(ab) {
  try {
    const v = new DataView(ab);
    if (v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off < v.byteLength - 4) {
      const marker = v.getUint16(off);
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) { // 'Exif'
        const tiff = off + 10;
        const le = v.getUint16(tiff) === 0x4949;
        const u16 = (o) => v.getUint16(o, le);
        const u32 = (o) => v.getUint32(o, le);
        const readIfd = (ifdOff, want) => {
          const n = u16(tiff + ifdOff);
          for (let i = 0; i < n; i++) {
            const e = tiff + ifdOff + 2 + i * 12;
            if (u16(e) === want) return e;
          }
          return -1;
        };
        const ifd0 = u32(tiff + 4);
        let entry = -1;
        const exifPtr = readIfd(ifd0, 0x8769);
        if (exifPtr > 0) entry = readIfd(u32(exifPtr + 8), 0x9003);
        if (entry < 0) entry = readIfd(ifd0, 0x0132);
        if (entry < 0) return null;
        const strOff = tiff + u32(entry + 8);
        let s = '';
        for (let i = 0; i < 19; i++) s += String.fromCharCode(v.getUint8(strOff + i));
        const m = s.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
        if (!m) return null;
        return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
      }
      if ((marker & 0xff00) !== 0xff00) break;
      off += 2 + len;
    }
  } catch { /* ignore */ }
  return null;
}
