import { yieldSlice } from './yieldSlice.js';
import {
  acquirePooledCanvas,
  acquireProjectRowScratch,
  acquireScratchTile,
} from './canvasPool.js';
import { createCoatExpander } from './coatMotion.js';

// Take pigment from the native seated body as the visible flank turns toward
// the viewer. The same inverse projection follows the paws, chest and tail of
// all five colored cats. The silhouette still comes from each authored pose.
function surface(width, height, readFrequently = false) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return readFrequently
    ? canvas.getContext('2d', {willReadFrequently: true})
    : canvas.getContext('2d');
}

function bodyPaintSync(native) {
  // The animated head is already a separate plate. Only sample the native
  // torso below the whiskers. Extend its color into the transparent margin.
  const x = 325, y = 293, w = native.width - x, h = native.height - y;
  const ctx = surface(w, h, true);
  ctx.drawImage(native, -x, -y);
  let data;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch (err) {
    console.warn('[KuroCat] registerGuestCoat getImageData fallback:', err);
    ctx.canvas.width = ctx.canvas.height = 1;
    return null;
  }
  ctx.canvas.width = ctx.canvas.height = 1;

  const wh = w * h;
  const wMinus1 = w - 1;
  const wBytes = w << 2;
  const lastRowStart = wh - w;
  const queue = new Int32Array(wh);
  let end = 0;
  for (let p = 0, k = 3; p < wh; p++, k += 4) {
    if (data[k] >= 180) queue[end++] = p;
    else data[k] = 0;
  }
  for (let i = 0; i < end; i++) {
    const p = queue[i];
    const p4 = p << 2;
    const r = data[p4], g = data[p4 + 1], b = data[p4 + 2];
    const col = p % w;
    if (col > 0) {
      const q4 = p4 - 4;
      if (!data[q4 + 3]) {
        data[q4] = r; data[q4 + 1] = g; data[q4 + 2] = b; data[q4 + 3] = 255;
        queue[end++] = p - 1;
      }
    }
    if (col < wMinus1) {
      const q4 = p4 + 4;
      if (!data[q4 + 3]) {
        data[q4] = r; data[q4 + 1] = g; data[q4 + 2] = b; data[q4 + 3] = 255;
        queue[end++] = p + 1;
      }
    }
    if (p >= w) {
      const q4 = p4 - wBytes;
      if (!data[q4 + 3]) {
        data[q4] = r; data[q4 + 1] = g; data[q4 + 2] = b; data[q4 + 3] = 255;
        queue[end++] = p - w;
      }
    }
    if (p < lastRowStart) {
      const q4 = p4 + wBytes;
      if (!data[q4 + 3]) {
        data[q4] = r; data[q4 + 1] = g; data[q4 + 2] = b; data[q4 + 3] = 255;
        queue[end++] = p + w;
      }
    }
  }
  return {data, w, h, originX: 502.57 - x, originY: 560 - y};
}

function project(ctx, rect, frame, grid, mesh, source, dxRow, dyRow) {
  const [left, top, w, h] = rect;
  const [, ox, oy, width, height] = frame;
  const paint = acquireScratchTile(ctx, w + 2, h + 2);
  const out = paint.data;
  const { cols, rows } = mesh;
  const colsM1 = cols - 1, colsM2 = cols - 2;
  const rowsM1 = rows - 1, rowsM2 = rows - 2;
  const invW = 1 / w, invH = 1 / h;
  const { xBase, xFx, xCell } = acquireProjectRowScratch(w);
  const originXOffset = ox + source.originX - 0.5;
  for (let i = 0; i < w; i++) {
    const u = (i + 0.5) * invW;
    xBase[i] = originXOffset + u * width;
    const gx = u * colsM1;
    const cx = gx | 0;
    const clamped = cx > colsM2 ? colsM2 : cx;
    xCell[i] = clamped;
    xFx[i] = gx - clamped;
  }

  const pixels = source.data;
  const swMax = source.w - 1, swLim = source.w - 2;
  const shMax = source.h - 1, shLim = source.h - 2;
  const srcStride = source.w << 2;
  const outStride = (w + 2) << 2;
  const originYOffset = oy + source.originY - 0.5;
  const rowStep = cols << 1;

  for (let j = 0; j < h; j++) {
    const v = (j + 0.5) * invH;
    const gy = v * rowsM1;
    const cyRaw = gy | 0;
    const cellY = cyRaw > rowsM2 ? rowsM2 : cyRaw;
    const fy = gy - cellY;
    const invFy = 1 - fy;
    const rowK = cellY * rowStep;
    const botK = rowK + rowStep;
    for (let c = 0; c < cols; c++) {
      const k = rowK + (c << 1);
      const b = botK + (c << 1);
      dxRow[c] = 0.5 * (invFy * grid[k] + fy * grid[b]);
      dyRow[c] = 0.5 * (invFy * grid[k + 1] + fy * grid[b + 1]);
    }
    const yBase = originYOffset + v * height;
    let dst = (j + 1) * outStride + 4;
    for (let i = 0; i < w; i++, dst += 4) {
      const cx = xCell[i], fx = xFx[i], invFx = 1 - fx;
      let sx = xBase[i] + invFx * dxRow[cx] + fx * dxRow[cx + 1];
      let sy = yBase + invFx * dyRow[cx] + fx * dyRow[cx + 1];
      if (sx < 0) sx = 0; else if (sx > swMax) sx = swMax;
      if (sy < 0) sy = 0; else if (sy > shMax) sy = shMax;
      let px = sx | 0; if (px > swLim) px = swLim;
      let py = sy | 0; if (py > shLim) py = shLim;
      const a = sx - px, invA = 1 - a;
      const b = sy - py, invB = 1 - b;
      const w00 = invA * invB, w01 = a * invB, w10 = invA * b, w11 = a * b;
      const near = py * srcStride + (px << 2);
      const far = near + srcStride;
      out[dst]     = pixels[near]     * w00 + pixels[near + 4] * w01 + pixels[far]     * w10 + pixels[far + 4] * w11;
      out[dst + 1] = pixels[near + 1] * w00 + pixels[near + 5] * w01 + pixels[far + 1] * w10 + pixels[far + 5] * w11;
      out[dst + 2] = pixels[near + 2] * w00 + pixels[near + 6] * w01 + pixels[far + 2] * w10 + pixels[far + 6] * w11;
      out[dst + 3] = 255;
    }
    const rowStart = (j + 1) * outStride;
    out.copyWithin(rowStart, rowStart + 4, rowStart + 8);
    out.copyWithin(rowStart + outStride - 4, rowStart + outStride - 8, rowStart + outStride - 4);
  }
  out.copyWithin(0, outStride, 2 * outStride);
  out.copyWithin((h + 1) * outStride, h * outStride, (h + 1) * outStride);
  ctx.putImageData(paint, left - 1, top - 1);
}

function applyLegShading(ctx, target, row, phase, weight) {
  const [x, y, w, h] = target;
  const [, ox, oy, width, height, pawX, pawY] = row;
  const advance = phase <= .25 ? phase * 150 : phase <= .75 ? (.5 - phase) * 150 : (phase - 1) * 150;
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.translate(x, y); ctx.scale(w / width, h / height); ctx.translate(-ox, -oy);
  function shade(cx, cy, rx, ry, alpha) {
    ctx.save(); ctx.translate(cx, cy); ctx.scale(rx, ry);
    const light = ctx.createRadialGradient(0, 0, .16, 0, 0, 1);
    light.addColorStop(0, 'rgba(57,53,55,' + (alpha * weight) + ')');
    light.addColorStop(1, 'rgba(57,53,55,0)');
    ctx.fillStyle = light; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
  }
  // The two tucked limbs pass behind the near shoulder and hip. Give them
  // a contact shadow on the same painted surface, following their toe marks.
  shade(-70 + advance, -42, 48, 89, .17);
  shade(46 + advance, -54, 46, 79, .27);
  shade(pawX + 11, pawY + 6, 34, 23, .12);
  ctx.restore();
}

function blitStaticRect(ctx, img, srcRect, dstRect) {
  const [sx, sy, sw, sh] = srcRect;
  const [dx, dy, dw, dh] = dstRect;
  const padL = sx > 0 ? 1 : 0;
  const padT = sy > 0 ? 1 : 0;
  const padR = sx + sw + 1 <= img.width ? 1 : 0;
  const padB = sy + sh + 1 <= img.height ? 1 : 0;
  if (dw === sw && dh === sh) {
    ctx.drawImage(
      img,
      sx - padL, sy - padT, sw + padL + padR, sh + padT + padB,
      dx - padL, dy - padT, sw + padL + padR, sh + padT + padB,
    );
  } else {
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  }
}

/**
 * Creates a progressive fixed-bucket guest coat atlas.
 *
 * All atlas coordinates (`rects` / `indices`) are finalized synchronously in <1ms,
 * only the opening ~4 poses are baked before frame 0, and remaining poses + leg
 * shading + 22 seat-warp projections warm incrementally during animation playback
 * (or synchronously on-demand via `ensureRect(rectIdx)` if ever reached early).
 */
export function createGuestCoatAtlas({
  paintImage,
  keyImage,
  layout,
  rects,
  indices,
  motion,
  mesh,
  nativeBody,
  onComplete,
}) {
  const frames = [...motion.geometry.lower, ...motion.geometry.seat].filter(row => row[0] >= mesh.first);
  const stride = 2 * mesh.rows * mesh.cols;
  const meshPoseIds = new Set(frames.map(row => row[0]));
  const origRects = rects.slice();

  const targetW = layout.motion
    ? Math.max(...layout.rects.map(([x, , w]) => x + w + 1))
    : paintImage.width;
  const wholeWidth = Math.max(1536, targetW);
  let packX = 1, packY = 1, lineH = 0;
  function allocate(w, h) {
    if (packX + w + 1 > wholeWidth) { packX = 1; packY += lineH + 2; lineH = 0; }
    const tile = [packX, packY, w, h];
    packX += w + 2;
    lineH = Math.max(lineH, h);
    return tile;
  }

  const legs = [];
  const legPoseIds = new Set();
  function shadeClip(clip, weights) {
    const poses = motion.geometry[clip];
    poses.forEach((row, i) => {
      const strength = weights(i, poses.length);
      if (!strength || meshPoseIds.has(row[0])) return;
      const origBaseIdx = indices[row[0]];
      const srcRect = origRects[origBaseIdx];
      legs.push({
        row,
        origBaseIdx,
        source: srcRect,
        target: null,
        rectIdx: -1,
        phase: clip === 'walk' ? i / poses.length : 0,
        strength,
      });
      legPoseIds.add(row[0]);
    });
  }
  shadeClip('walk', () => 1);
  shadeClip('extend', i => Math.max(0, 1 - i / 5));
  shadeClip('recover', (i, n) => Math.max(0, 1 - (n - 1 - i) / 5));
  shadeClip('lower', i => Math.max(0, 1 - i / 5));

  const liveBaseIndices = new Set();
  for (const poses of Object.values(motion.geometry)) {
    for (const row of poses) {
      const poseId = row[0];
      if (!meshPoseIds.has(poseId) && !legPoseIds.has(poseId)) {
        liveBaseIndices.add(indices[poseId]);
      }
    }
  }
  const copiedBase = [];
  for (const origIdx of liveBaseIndices) {
    const origRect = origRects[origIdx];
    if (!origRect) continue;
    copiedBase.push({ origIdx, origRect, newRect: null });
  }
  const tiles = frames.map(row => ({
    row,
    origBaseIdx: indices[row[0]],
    w: Math.round(row[3] * .48),
    h: Math.round(row[4] * .48),
    rect: null,
    rectIdx: -1,
  }));

  // Shelf-pack all active rects sorted by descending height (~95% packing density).
  const packJobs = [];
  for (const item of copiedBase) packJobs.push({ w: item.origRect[2], h: item.origRect[3], assign: r => { item.newRect = r; } });
  for (const limb of legs) packJobs.push({ w: limb.source[2], h: limb.source[3], assign: r => { limb.target = r; } });
  for (const t of tiles) packJobs.push({ w: t.w, h: t.h, assign: r => { t.rect = r; } });
  packJobs.sort((a, b) => (b.h - a.h) || (b.w - a.w));
  for (const job of packJobs) job.assign(allocate(job.w, job.h));

  const requiredH = packY + lineH + 1;
  const bucketH = requiredH <= 1280 ? 1280 : Math.max(2432, requiredH);
  const { canvas, ctx } = acquirePooledCanvas('guest-coat', wholeWidth, bucketH, false);

  // Finalize rects and indices immediately so actors.js binds final coordinates up front.
  const baseGroups = new Map();
  function getGroup(origBaseIdx) {
    let g = baseGroups.get(origBaseIdx);
    if (!g) {
      g = { origBaseIdx, origRect: origRects[origBaseIdx], baseTarget: null, legs: [], done: false };
      baseGroups.set(origBaseIdx, g);
    }
    return g;
  }

  for (const item of copiedBase) {
    rects[item.origIdx] = item.newRect;
    getGroup(item.origIdx).baseTarget = { rectIdx: item.origIdx, rect: item.newRect };
  }
  for (const limb of legs) {
    limb.rectIdx = rects.push(limb.target) - 1;
    indices[limb.row[0]] = limb.rectIdx;
    getGroup(limb.origBaseIdx).legs.push(limb);
  }
  for (const t of tiles) {
    t.rectIdx = rects.push(t.rect) - 1;
    indices[t.row[0]] = t.rectIdx;
  }

  const baked = new Uint8Array(rects.length);
  const rectTasks = new Array(rects.length);
  for (const group of baseGroups.values()) {
    const task = { kind: 'group', group };
    if (group.baseTarget) rectTasks[group.baseTarget.rectIdx] = task;
    for (const limb of group.legs) rectTasks[limb.rectIdx] = task;
  }
  for (let i = 0; i < tiles.length; i++) {
    rectTasks[tiles[i].rectIdx] = { kind: 'warp', warpIdx: i };
  }

  let paintSrc = paintImage;
  let nativeSrc = nativeBody;
  let expander = layout.motion ? createCoatExpander(layout, keyImage, paintImage) : null;
  let bytes = Uint8Array.from(atob(mesh.delta), ch => ch.charCodeAt(0));
  let changes = new DataView(bytes.buffer);
  let grid = new Int16Array(stride);
  let dxRow = new Float32Array(mesh.cols);
  let dyRow = new Float32Array(mesh.cols);
  let bodySource = undefined; // undefined = not computed yet, null = readback failed
  let nextWarpIdx = 0;
  let remainingUnits = baseGroups.size + tiles.length;
  let completed = remainingUnits === 0;
  let disposed = false;

  function releaseWorkingState() {
    expander?.dispose();
    expander = null;
    paintSrc = null;
    nativeSrc = null;
    bodySource = null;
    bytes = null;
    changes = null;
    grid = null;
    dxRow = null;
    dyRow = null;
  }

  function markCompleteIfDone() {
    if (!completed && remainingUnits <= 0) {
      completed = true;
      queueIdx = queue.length;
      releaseWorkingState();
      onComplete?.();
    }
  }

  function bakeGroup(group) {
    if (group.done || disposed) return;
    group.done = true;
    remainingUnits--;
    const destRects = [];
    if (group.baseTarget) destRects.push(group.baseTarget.rect);
    for (let i = 0; i < group.legs.length; i++) destRects.push(group.legs[i].target);

    if (expander) {
      expander.paintPoseToTargets(group.origBaseIdx, ctx, destRects);
    } else if (paintSrc) {
      for (let i = 0; i < destRects.length; i++) {
        blitStaticRect(ctx, paintSrc, group.origRect, destRects[i]);
      }
    }

    if (group.baseTarget) {
      baked[group.baseTarget.rectIdx] = 1;
    }
    for (let i = 0; i < group.legs.length; i++) {
      const limb = group.legs[i];
      applyLegShading(ctx, limb.target, limb.row, limb.phase, limb.strength);
      baked[limb.rectIdx] = 1;
    }
    markCompleteIfDone();
  }

  function ensureBodyPaint() {
    if (bodySource !== undefined || disposed) return;
    bodySource = nativeSrc ? bodyPaintSync(nativeSrc) : null;
  }

  function bakeWarpUpTo(targetWarpIdx) {
    if (disposed || nextWarpIdx > targetWarpIdx) return;
    ensureBodyPaint();
    while (nextWarpIdx <= targetWarpIdx && nextWarpIdx < tiles.length) {
      const i = nextWarpIdx++;
      const t = tiles[i];
      for (let j = 0; j < stride; j++) {
        grid[j] += changes.getInt16(2 * (i * stride + j), true);
      }
      if (bodySource) {
        project(ctx, t.rect, t.row, grid, mesh, bodySource, dxRow, dyRow);
      } else if (expander) {
        expander.paintPoseToTargets(t.origBaseIdx, ctx, [t.rect]);
      } else if (paintSrc && origRects[t.origBaseIdx]) {
        blitStaticRect(ctx, paintSrc, origRects[t.origBaseIdx], t.rect);
      }
      baked[t.rectIdx] = 1;
      remainingUnits--;
    }
    markCompleteIfDone();
  }

  // Build chronological warmup queue matching exact animation playback order.
  const queue = [];
  const queuedGroups = new Set();
  function enqueueRow(row) {
    const task = rectTasks[indices[row[0]]];
    if (task && task.kind === 'group' && !queuedGroups.has(task.group)) {
      queuedGroups.add(task.group);
      queue.push(task);
    }
  }
  const clipOrder = ['walk', 'extend', 'flinch', 'watch', 'recover', 'lower'];
  for (const clip of clipOrder) {
    const rows = motion.geometry[clip];
    if (!rows) continue;
    for (let i = 0; i < rows.length; i++) enqueueRow(rows[i]);
  }
  for (const group of baseGroups.values()) {
    if (!queuedGroups.has(group)) {
      queuedGroups.add(group);
      queue.push({ kind: 'group', group });
    }
  }
  if (tiles.length > 0) {
    queue.push({ kind: 'bodyPaint' });
    for (let i = 0; i < tiles.length; i++) {
      queue.push({ kind: 'warp', warpIdx: i });
    }
  }

  let queueIdx = 0;

  function ensureRect(rectIdx) {
    if (baked[rectIdx] || disposed) return;
    const task = rectTasks[rectIdx];
    if (!task) return;
    if (task.kind === 'group') {
      bakeGroup(task.group);
    } else if (task.kind === 'warp') {
      bakeWarpUpTo(task.warpIdx);
    }
  }

  function pump(budgetMs) {
    if (completed || disposed) return;
    const deadline = performance.now() + Math.max(0.5, budgetMs);
    while (queueIdx < queue.length && !completed && !disposed) {
      const item = queue[queueIdx++];
      if (item.kind === 'group') {
        if (item.group.done) continue;
        bakeGroup(item.group);
      } else if (item.kind === 'bodyPaint') {
        if (bodySource !== undefined) continue;
        ensureBodyPaint();
      } else if (item.kind === 'warp') {
        if (nextWarpIdx > item.warpIdx) continue;
        bakeWarpUpTo(item.warpIdx);
      }
      if (performance.now() >= deadline) break;
    }
    markCompleteIfDone();
  }

  // Pre-bake only the opening 3 walk frames + extend[0] (used in narrow mode) up front
  // so frame 0 starts in ~5–15ms while all remaining ~90 poses warm smoothly during playback.
  const openingRows = [
    motion.geometry.walk?.[0],
    motion.geometry.walk?.[1],
    motion.geometry.walk?.[2],
    motion.geometry.extend?.[0],
  ];
  for (const row of openingRows) {
    if (row) ensureRect(indices[row[0]]);
  }
  markCompleteIfDone();

  return {
    canvas,
    ensureRect,
    pump,
    isComplete: () => completed,
    dispose() {
      disposed = true;
      releaseWorkingState();
    },
  };
}

export async function registerGuestCoat(base, rects, indices, motion, mesh, native, isCancelled) {
  if (isCancelled?.()) return null;
  const frames = [...motion.geometry.lower, ...motion.geometry.seat].filter(row => row[0] >= mesh.first);
  const stride = 2 * mesh.rows * mesh.cols;
  const bytes = Uint8Array.from(atob(mesh.delta), ch => ch.charCodeAt(0));
  const changes = new DataView(bytes.buffer), grid = new Int16Array(stride);
  const source = bodyPaintSync(native);
  if (isCancelled?.()) return null;
  const hasMesh = Boolean(source);
  const meshPoseIds = new Set(hasMesh ? frames.map(row => row[0]) : []);

  const wholeWidth = Math.max(1536, base.width);
  let x = 1, y = 1, line = 0;
  function allocate(w, h) {
    if (x + w + 1 > wholeWidth) { x = 1; y += line + 2; line = 0; }
    const tile = [x, y, w, h]; x += w + 2; line = Math.max(line, h); return tile;
  }

  const legs = [];
  const legPoseIds = new Set();
  function shadeClip(clip, weights) {
    const poses = motion.geometry[clip];
    poses.forEach((row, i) => {
      const strength = weights(i, poses.length);
      if (!strength || meshPoseIds.has(row[0])) return;
      const srcRect = rects[indices[row[0]]];
      legs.push({ row, source: srcRect, target: null, phase: clip === 'walk' ? i / poses.length : 0, strength });
      legPoseIds.add(row[0]);
    });
  }
  shadeClip('walk', () => 1);
  shadeClip('extend', i => Math.max(0, 1 - i / 5));
  shadeClip('recover', (i, n) => Math.max(0, 1 - (n - 1 - i) / 5));
  shadeClip('lower', i => Math.max(0, 1 - i / 5));

  const liveBaseIndices = new Set();
  for (const poses of Object.values(motion.geometry)) {
    for (const row of poses) {
      const poseId = row[0];
      if (!meshPoseIds.has(poseId) && !legPoseIds.has(poseId)) {
        liveBaseIndices.add(indices[poseId]);
      }
    }
  }
  const copiedBase = [];
  for (const origIdx of liveBaseIndices) {
    const origRect = rects[origIdx];
    if (!origRect) continue;
    copiedBase.push({ origIdx, origRect, newRect: null });
  }
  const tiles = hasMesh
    ? frames.map(row => ({ w: Math.round(row[3] * .48), h: Math.round(row[4] * .48), rect: null }))
    : [];

  const packJobs = [];
  for (const item of copiedBase) packJobs.push({ w: item.origRect[2], h: item.origRect[3], assign: r => { item.newRect = r; } });
  for (const limb of legs) packJobs.push({ w: limb.source[2], h: limb.source[3], assign: r => { limb.target = r; } });
  for (const t of tiles) packJobs.push({ w: t.w, h: t.h, assign: r => { t.rect = r; } });
  packJobs.sort((a, b) => (b.h - a.h) || (b.w - a.w));
  for (const job of packJobs) job.assign(allocate(job.w, job.h));

  const requiredH = y + line + 1;
  const bucketH = requiredH <= 1280 ? 1280 : Math.max(2432, requiredH);
  const { ctx } = acquirePooledCanvas('guest-coat', wholeWidth, bucketH, false);
  for (const { origIdx, origRect, newRect } of copiedBase) {
    blitStaticRect(ctx, base, origRect, newRect);
    rects[origIdx] = newRect;
  }

  let since = performance.now();
  for (const limb of legs) {
    if (performance.now() - since > 16) {
      await yieldSlice();
      if (isCancelled?.()) return null;
      since = performance.now();
    }
    blitStaticRect(ctx, base, limb.source, limb.target);
    applyLegShading(ctx, limb.target, limb.row, limb.phase, limb.strength);
    indices[limb.row[0]] = rects.push(limb.target) - 1;
  }
  if (source) {
    const dxRow = new Float32Array(mesh.cols);
    const dyRow = new Float32Array(mesh.cols);
    for (const [i, row] of frames.entries()) {
      if (performance.now() - since > 16) {
        await yieldSlice();
        if (isCancelled?.()) return null;
        since = performance.now();
      }
      for (let j = 0; j < stride; j++) grid[j] += changes.getInt16(2 * (i * stride + j), true);
      const rect = tiles[i].rect;
      project(ctx, rect, row, grid, mesh, source, dxRow, dyRow);
      indices[row[0]] = rects.push(rect) - 1;
    }
  }
  return ctx.canvas;
}
