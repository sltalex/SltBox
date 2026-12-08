import { acquirePooledCanvas } from './canvasPool.js';

/** Restore the photographed angles on their original grid so eyelids and neck
 * masks stay registered. The held 45° view uses its full-resolution color. */
export async function prepareHead(id, loadArt, loadData) {
  const [color, coverage, layout] = await Promise.all([
    loadArt('cast-guest/' + id + '/face.webp'),
    loadArt('cast-guest/head-coverage.webp'),
    loadData('cast-guest/head-layout.json'),
  ]);
  // Process the RGB silhouette mask in 128px horizontal strips through a small
  // reusable software canvas (~420 KB peak) instead of one 2.35 MB LOS ImageData.
  const STRIP_H = 128;
  const { ctx: stripCtx } = acquirePooledCanvas('guest-head-strip', layout.width, STRIP_H, true);
  // Reuse the fixed-slot GPU head atlas canvas across all colored guests.
  const { canvas: atlas, ctx } = acquirePooledCanvas('guest-head', layout.width, layout.height, false);
  if (id === 'ragdoll') {
    // New 3D Ragdoll head tiles carry their own alpha silhouette (preserving cheek fluff at every yaw angle).
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingQuality = 'high';
    for (const [i, [, x, y, w, h]] of layout.views.entries()) {
      ctx.drawImage(color, ...layout.tiles[i], x, y, w, h);
    }
    return {atlas, views: layout.views};
  }
  const channel = layout.channels[id];
  let masked = true;
  try {
    for (let y = 0; y < layout.height; y += STRIP_H) {
      const sh = Math.min(STRIP_H, layout.height - y);
      stripCtx.clearRect(0, 0, layout.width, sh);
      stripCtx.drawImage(coverage, 0, y, layout.width, sh, 0, 0, layout.width, sh);
      const mask = stripCtx.getImageData(0, 0, layout.width, sh);
      const pixels = mask.data;
      for (let i = 0; i < pixels.length; i += 4) pixels[i + 3] = pixels[i + channel];
      stripCtx.putImageData(mask, 0, 0);
      ctx.drawImage(stripCtx.canvas, 0, 0, layout.width, sh, 0, y, layout.width, sh);
    }
  } catch (err) {
    console.warn('[KuroCat] prepareHead getImageData fallback:', err);
    ctx.clearRect(0, 0, layout.width, layout.height);
    masked = false;
  }
  ctx.globalCompositeOperation = masked ? 'source-atop' : 'source-over';
  ctx.imageSmoothingQuality = 'high';
  for (const [i, [, x, y, w, h]] of layout.views.entries()) {
    ctx.drawImage(color, ...layout.tiles[i], x, y, w, h);
  }
  ctx.globalCompositeOperation = 'source-over';
  return {atlas, views: layout.views};
}
