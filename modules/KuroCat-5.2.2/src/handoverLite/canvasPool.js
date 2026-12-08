/**
 * Fixed-slot reusable Canvas2D pool for the "Lao Wu" handover pipeline.
 *
 * Reusing one fixed-bucket canvas per logical role prevents Chromium Skia
 * GrResourceCache misses across consecutive cat switches of slightly varying
 * dimensions, keeping `gpu-process` texture memory strictly O(1).
 */

const pool = new Map();
const pooledCanvases = new WeakSet();
let scratchTileBuf = null;
let scratchFlowF32A = null;
let scratchFlowF32B = null;
let scratchFlowU8 = null;
let scratchProjBase = null;
let scratchProjFx = null;
let scratchProjCell = null;

/**
 * Acquires a zero-allocation scratch ImageData backed by a single reusable
 * Uint8ClampedArray so tight per-tile loops never create dozens of Large Object
 * Space ArrayBuffers per click.
 */
export function acquireScratchTile(ctx, width, height) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const byteLen = w * h * 4;
  if (typeof ImageData === 'function') {
    if (!scratchTileBuf || scratchTileBuf.length < byteLen) {
      scratchTileBuf = new Uint8ClampedArray(byteLen);
    }
    const view = scratchTileBuf.length === byteLen
      ? scratchTileBuf
      : scratchTileBuf.subarray(0, byteLen);
    return new ImageData(view, w, h);
  }
  return ctx.createImageData(w, h);
}

/** Acquires reusable 1D per-column interpolation scratch buffers for expandCoat. */
export function acquireExpandRowScratch(width) {
  const n = Math.max(1, width | 0);
  if (!scratchFlowF32A || scratchFlowF32A.length < n) {
    scratchFlowF32A = new Float32Array(n);
    scratchFlowF32B = new Float32Array(n);
    scratchFlowU8 = new Uint8Array(n);
  }
  return { xBase: scratchFlowF32A, xMix: scratchFlowF32B, xCell: scratchFlowU8 };
}

/** Acquires reusable 1D per-column projection scratch buffers for guestCoatTurn.project(). */
export function acquireProjectRowScratch(width) {
  const n = Math.max(1, width | 0);
  if (!scratchProjBase || scratchProjBase.length < n) {
    scratchProjBase = new Float32Array(n);
    scratchProjFx = new Float32Array(n);
    scratchProjCell = new Uint8Array(n);
  }
  return { xBase: scratchProjBase, xFx: scratchProjFx, xCell: scratchProjCell };
}

export function acquirePooledCanvas(role, minWidth, minHeight, readFrequently = false, clear = true) {
  const w = Math.max(1, Math.ceil(minWidth));
  const h = Math.max(1, Math.ceil(minHeight));
  let entry = pool.get(role);

  if (entry && entry.readFrequently !== readFrequently) {
    entry.canvas.width = 1;
    entry.canvas.height = 1;
    pool.delete(role);
    entry = undefined;
  }

  if (!entry) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = readFrequently
      ? canvas.getContext('2d', { willReadFrequently: true })
      : canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable for handover pool role ' + role);
    entry = { canvas, ctx, readFrequently };
    pool.set(role, entry);
    pooledCanvases.add(canvas);
  } else if (entry.canvas.width < w || entry.canvas.height < h) {
    entry.canvas.width = Math.max(entry.canvas.width, w);
    entry.canvas.height = Math.max(entry.canvas.height, h);
  }

  const { canvas, ctx } = entry;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  if (clear) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  return { canvas, ctx };
}

export function isPooledCanvas(el) {
  return Boolean(el && typeof el === 'object' && pooledCanvases.has(el));
}

export function releaseCanvasPool() {
  for (const entry of pool.values()) {
    entry.canvas.width = 1;
    entry.canvas.height = 1;
  }
  pool.clear();
  scratchTileBuf = null;
  scratchFlowF32A = null;
  scratchFlowF32B = null;
  scratchFlowU8 = null;
  scratchProjBase = null;
  scratchProjFx = null;
  scratchProjCell = null;
}

export function getCanvasPoolSize() {
  return pool.size;
}
