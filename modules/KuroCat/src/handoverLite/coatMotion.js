import { yieldSlice } from './yieldSlice.js';
import {
  acquireExpandRowScratch,
  acquirePooledCanvas,
  acquireScratchTile,
} from './canvasPool.js';

// Read one small tile rectangle at a time through a tiny software canvas so
// we never allocate full 8 MB + 3 MB Large Object Space ImageData buffers per click.
// Skip clearing the pooled canvas since opaque RGB coat tiles overwrite the full (sw x sh) box.
function readRegion(scratchRole, image, sx, sy, sw, sh, onFail) {
  const { ctx } = acquirePooledCanvas(scratchRole, Math.max(440, sw), Math.max(320, sh), true, false);
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  try {
    return ctx.getImageData(0, 0, sw, sh).data;
  } catch (err) {
    onFail(err);
    return null;
  }
}

function correction(value) {
  const delta = value - 128;
  return delta + Math.sign(delta) * 2 * Math.max(0, Math.abs(delta) - 64);
}

// Reuse a small look-up table rather than decoding the signed residual for
// each color channel of each reconstructed pixel.
const corrections = Int16Array.from({length: 256}, (_, value) => correction(value));

// The shift at a grid point usually matches its left or upper neighbor.
// Small differences take a single printable character in the shared pose data.
function readFlow(steps, count, cols, rows) {
  const values = new Int8Array(count * cols * rows * 2);
  let cursor = 0;
  for (let i = 0; i < values.length; i++) {
    let code = steps.charCodeAt(cursor++) - 35;
    if (code === 56) code = (steps.charCodeAt(cursor++) - 35) * 56 + steps.charCodeAt(cursor++) - 35;
    const left = i % cols ? values[i-1] : 0;
    const above = Math.floor(i / cols) % rows ? values[i-cols] : 0;
    const corner = i % cols && Math.floor(i / cols) % rows ? values[i-cols-1] : 0;
    const prediction = Math.min(Math.max(left, above), Math.max(Math.min(left, above), left + above - corner));
    values[i] = prediction + ((code >>> 1) ^ -(code & 1));
  }
  return values;
}

/**
 * Per-pose on-demand coat expander that writes directly into target rects on the
 * final guest atlas, eliminating both the 10 MB intermediate expand canvas and
 * blocking startup on poses that will not be drawn for seconds.
 */
export function createCoatExpander(layout, keyImage, patchImage) {
  const {frames, keys, patches, steps, grid} = layout.motion;
  const [cols, rows] = grid;
  const flow = readFlow(steps, layout.motion.flows ?? patches.length, cols, rows);
  const gridSize = cols * rows;
  const shiftsX = new Float32Array(cols);
  const shiftsY = new Float32Array(cols);
  const keyCache = new Map();
  let keySrc = keyImage;
  let patchSrc = patchImage;
  let readbackFailed = false;
  let disposed = false;

  const onReadbackFail = (err) => {
    if (!readbackFailed) {
      readbackFailed = true;
      console.warn('[KuroCat] expandCoat getImageData fallback:', err);
    }
  };

  function paintPoseToTargets(pose, dstCtx, targets) {
    if (disposed || !targets.length) return;
    const frame = frames[pose];
    const rect = layout.rects[pose];
    if (!frame || !rect) return;
    const [key, patch] = frame;
    const [, , w, h] = rect;
    if (key < 0) {
      const [px, py] = patches[patch];
      for (let t = 0; t < targets.length; t++) {
        const [dx, dy, dw, dh] = targets[t];
        dstCtx.drawImage(patchSrc, px - 1, py - 1, w + 2, h + 2, dx - 1, dy - 1, dw + 2, dh + 2);
      }
      return;
    }
    const [kx, ky, kw, kh] = keys[key];
    if (patch === undefined || readbackFailed) {
      for (let t = 0; t < targets.length; t++) {
        const [dx, dy, dw, dh] = targets[t];
        dstCtx.drawImage(keySrc, kx - 1, ky - 1, kw + 2, kh + 2, dx - 1, dy - 1, dw + 2, dh + 2);
      }
      return;
    }
    let keyTile = keyCache.get(key);
    if (keyTile === undefined) {
      keyTile = readRegion('expand-key-read', keySrc, kx, ky, kw, kh, onReadbackFail);
      keyCache.set(key, keyTile);
    }
    const [px, py] = patches[patch];
    const patchTile = readbackFailed
      ? null
      : readRegion('expand-patch-read', patchSrc, px, py, w, h, onReadbackFail);
    if (!keyTile || !patchTile) {
      for (let t = 0; t < targets.length; t++) {
        const [dx, dy, dw, dh] = targets[t];
        dstCtx.drawImage(keySrc, kx - 1, ky - 1, kw + 2, kh + 2, dx - 1, dy - 1, dw + 2, dh + 2);
      }
      return;
    }

    const tile = acquireScratchTile(dstCtx, w + 2, h + 2);
    const pixels = tile.data;
    const stride = (w + 2) << 2;
    const keyStride = kw << 2;
    const { xBase, xCell, xMix } = acquireExpandRowScratch(w);
    const kwOverW = kw / w;
    const colsM1 = cols - 1;
    const colsM2 = cols - 2;
    const wM1 = Math.max(1, w - 1);
    const rowsM1 = rows - 1;
    const rowsM2 = rows - 2;
    const hM1 = Math.max(1, h - 1);
    const khOverH = kh / h;
    for (let i = 0; i < w; i++) {
      xBase[i] = (i + .5) * kwOverW - .5;
      const u = i * colsM1 / wM1;
      const cell = u | 0;
      const clamped = cell > colsM2 ? colsM2 : cell;
      xCell[i] = clamped;
      xMix[i] = u - clamped;
    }
    const kwMax = kw - 1, kwLim = kw - 2, khMax = kh - 1, khLim = kh - 2;
    const patchBaseOffset = patch * 2 * gridSize;
    for (let j = 0; j < h; j++) {
      const v = j * rowsM1 / hM1;
      const rowRaw = v | 0;
      const row = rowRaw > rowsM2 ? rowsM2 : rowRaw;
      const mix = v - row;
      const invMix = 1 - mix;
      const iy = patchBaseOffset + row * cols;
      const ix = iy + gridSize;
      for (let c = 0; c < cols; c++) {
        shiftsY[c] = .5 * (flow[iy + c] * invMix + flow[iy + c + cols] * mix);
        shiftsX[c] = .5 * (flow[ix + c] * invMix + flow[ix + c + cols] * mix);
      }
      const yBase = (j + .5) * khOverH - .5;
      let p = (j * w) << 2;
      let dst = (1 + j) * stride + 4;
      for (let i = 0; i < w; i++, p += 4, dst += 4) {
        const k = xCell[i], a = xMix[i], b = 1 - a;
        let sx = xBase[i] + shiftsX[k] * b + shiftsX[k + 1] * a;
        let sy = yBase + shiftsY[k] * b + shiftsY[k + 1] * a;
        if (sx < 0) sx = 0; else if (sx > kwMax) sx = kwMax;
        if (sy < 0) sy = 0; else if (sy > khMax) sy = khMax;
        let left = sx | 0; if (left > kwLim) left = kwLim;
        let top = sy | 0; if (top > khLim) top = khLim;
        const fx = sx - left, invFx = 1 - fx, fy = sy - top, invFy = 1 - fy;
        const w00 = invFx * invFy, w01 = fx * invFy, w10 = invFx * fy, w11 = fx * fy;
        const c00 = top * keyStride + (left << 2);
        const c10 = c00 + keyStride;
        pixels[dst]     = (keyTile[c00]     * w00 + keyTile[c00 + 4] * w01 + keyTile[c10]     * w10 + keyTile[c10 + 4] * w11 + 0.5 | 0) + corrections[patchTile[p]];
        pixels[dst + 1] = (keyTile[c00 + 1] * w00 + keyTile[c00 + 5] * w01 + keyTile[c10 + 1] * w10 + keyTile[c10 + 5] * w11 + 0.5 | 0) + corrections[patchTile[p + 1]];
        pixels[dst + 2] = (keyTile[c00 + 2] * w00 + keyTile[c00 + 6] * w01 + keyTile[c10 + 2] * w10 + keyTile[c10 + 6] * w11 + 0.5 | 0) + corrections[patchTile[p + 2]];
        pixels[dst + 3] = 255;
      }
      const start = (j + 1) * stride;
      pixels.copyWithin(start, start + 4, start + 8);
      pixels.copyWithin(start + stride - 4, start + stride - 8, start + stride - 4);
    }
    pixels.copyWithin(0, stride, 2 * stride);
    pixels.copyWithin((h + 1) * stride, h * stride, (h + 1) * stride);

    for (let t = 0; t < targets.length; t++) {
      const [dx, dy, dw, dh] = targets[t];
      if (dw === w && dh === h) {
        dstCtx.putImageData(tile, dx - 1, dy - 1);
      } else {
        const { canvas: tmpCanvas, ctx: tmpCtx } = acquirePooledCanvas(
          'expand-patch-read',
          Math.max(440, w + 2),
          Math.max(320, h + 2),
          true,
          false,
        );
        tmpCtx.putImageData(tile, 0, 0);
        dstCtx.drawImage(tmpCanvas, 0, 0, w + 2, h + 2, dx - 1, dy - 1, dw + 2, dh + 2);
      }
    }
  }

  function dispose() {
    disposed = true;
    keyCache.clear();
    keySrc = null;
    patchSrc = null;
  }

  return { paintPoseToTargets, dispose };
}

export async function expandCoat(layout, keyImage, patchImage, isCancelled) {
  const {frames} = layout.motion;
  if (isCancelled?.()) return null;

  const targetW = Math.max(...layout.rects.map(([x,,w]) => x + w + 1));
  const targetH = Math.max(...layout.rects.map(([,y,,h]) => y + h + 1));
  // Short-lived intermediate scratch canvas (shrunk or reused without GPU backing).
  const { canvas, ctx } = acquirePooledCanvas(
    'guest-expand-scratch',
    Math.max(1536, targetW),
    Math.max(1680, targetH),
    true,
  );
  const expander = createCoatExpander(layout, keyImage, patchImage);
  try {
    let sliceStart = performance.now();
    for (let pose = 0; pose < frames.length; pose++) {
      if (performance.now() - sliceStart > 16) {
        await yieldSlice();
        if (isCancelled?.()) return null;
        sliceStart = performance.now();
      }
      expander.paintPoseToTargets(pose, ctx, [layout.rects[pose]]);
    }
    return canvas;
  } finally {
    expander.dispose();
  }
}
