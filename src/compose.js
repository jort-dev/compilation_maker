// Draws one media frame into a canvas. Shared by preview and export.

export const ZOOM_AMOUNT = 0.12; // default slow zoom: scale 1 -> 1.12 over the segment
export const ZOOM_MAX = 0.5;

// Blurred background. The source is drawn into a small canvas through a real blur filter, then
// scaled up. The small canvas is kept large enough (area >= ~200²) that Chrome keeps it on the
// GPU: tiny canvases are CPU-backed, which forced a GPU->CPU readback of every video frame in the
// live preview (the stutter). Still images (photos, thumbnails) are blurred once and cached.
const BLUR_AREA = 200 * 200;
const blurCache = new WeakMap(); // ImageBitmap | HTMLImageElement -> {bw, bh, canvas}
let blurScratch = null;

const isStill = (src) =>
  (typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap) ||
  (typeof HTMLImageElement !== 'undefined' && src instanceof HTMLImageElement);

function blurred(src, sw, sh, W, H) {
  const k = Math.sqrt(BLUR_AREA / (W * H));
  const bw = Math.max(16, Math.round(W * k)), bh = Math.max(16, Math.round(H * k));
  const still = isStill(src);
  if (still) {
    const c = blurCache.get(src);
    if (c && c.bw === bw && c.bh === bh) return c.canvas;
  }
  let canvas;
  if (still) canvas = new OffscreenCanvas(bw, bh);
  else {
    if (!blurScratch) blurScratch = new OffscreenCanvas(bw, bh);
    canvas = blurScratch;
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
  }
  const b = canvas.getContext('2d');
  // overscan so the transparent edge of the blur never shows
  const bc = Math.max(bw / sw, bh / sh) * 1.35;
  b.filter = `blur(${Math.max(3, bw / 22).toFixed(1)}px)`;
  b.drawImage(src, (bw - sw * bc) / 2, (bh - sh * bc) / 2, sw * bc, sh * bc);
  b.filter = 'none';
  if (still) blurCache.set(src, { bw, bh, canvas });
  return canvas;
}

/**
 * @param {CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D} ctx
 * @param {CanvasImageSource} src
 * @param {number} sw source width
 * @param {number} sh source height
 * @param {{W:number,H:number,fit:'cover'|'contain',zoom?:number,blur?:boolean}} o
 *   zoom: extra scale factor (0 = none). blur: fill the bars with a blurred copy (contain only).
 */
export function drawFrame(ctx, src, sw, sh, { W, H, fit, zoom = 0, blur = true }) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (!src || !sw || !sh) return;
  const cover = Math.max(W / sw, H / sh);
  const contain = Math.min(W / sw, H / sh);
  const z = 1 + zoom;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (fit === 'contain' && Math.abs(cover - contain) > 1e-3) {
    if (blur) {
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.drawImage(blurred(src, sw, sh, W, H), -W * 0.05, -H * 0.05, W * 1.1, H * 1.1);
      ctx.restore();
    }
    const s = contain * z;
    ctx.drawImage(src, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s);
  } else {
    const s = cover * z;
    ctx.drawImage(src, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s);
  }
}

/** Whether an item gets a blurred background (global setting and the item's own). */
export const blurFor = (settings, item) => settings.blur !== false && item?.s?.blur !== false;

export const ZOOM_CURVES = {
  linear: (p) => p,
  soft: (p) => p * (2 - p) * 0.5 + p * 0.5, // mostly linear, gently slowing down
  out: (p) => 1 - (1 - p) ** 3,               // fast start, slow end
  inout: (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2),
};

/** Slow zoom of a photo item at progress 0..1 through its segment (0 when zoom is off). */
export function zoomFor(item, progress) {
  if (!item?.s?.zoom) return 0;
  const amount = item.s.zoomAmount ?? ZOOM_AMOUNT;
  const curve = ZOOM_CURVES[item.s.zoomCurve] || ZOOM_CURVES.soft;
  return amount * curve(Math.min(1, Math.max(0, progress)));
}
