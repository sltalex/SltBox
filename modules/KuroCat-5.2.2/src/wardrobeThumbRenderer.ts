import * as THREE from 'three';
import { KuroCatEngine } from './catEngine';
import { KuroCatEngine3D } from './catEngine3d';
import type { CatSkinConfig } from './catSkins';
import {
  AccessoryStage3D,
  createAccessory3DPreviewMesh,
  createCommunityAccessory3DPreviewMesh,
  disposeObject3D,
  drawAccessories2D,
} from './wardrobeAccessories';
import {
  drawCustomParts2D,
  drawHeterochromiaEyeOverlay2D,
  hasAnyCustomParts2D,
} from './wardrobeParts2d';
import { CustomParts3DStage, hasAnyCustomParts3D } from './wardrobeParts3d';
import {
  cloneWardrobeData,
  createEmptyLoadout,
  type AccessoryLoadout,
  type AccessoryPackageSpec,
  type AccessoryTabSlot,
  type CustomCatParts2D,
  type Sprite2DSpec,
} from './wardrobeTypes';
import type { PlazaCharacter3DInput } from './plazaCharacter3d';

export interface Acc3DThumbSpec {
  slot: AccessoryTabSlot;
  id: string;
  color?: string | null;
  accent?: string | null;
  communitySpec?: AccessoryPackageSpec | null;
}

const ACC_PREVIEW_POSE: Record<string, { rx: number; ry: number; rz?: number; fill?: number }> = {
  'witch-hat': { rx: 0.22, ry: -0.32, fill: 0.80 },
  beret: { rx: 0.26, ry: 0.34, fill: 0.78 },
  sprout: { rx: 0.20, ry: 0.30, fill: 0.76 },
  halo: { rx: 0.42, ry: 0.16, fill: 0.76 },
  'straw-hat': { rx: 0.28, ry: -0.44, fill: 0.82 },
  'fish-clip': { rx: 0.12, ry: -0.22, fill: 0.76 },
  'chef-hat': { rx: 0.22, ry: 0.24, fill: 0.80 },
  'bucket-hat': { rx: 0.24, ry: 0.22, fill: 0.80 },
  'pixel-shades': { rx: 0.20, ry: -0.50, fill: 0.82 },
  'round-glasses': { rx: 0.20, ry: -0.48, fill: 0.82 },
  'heart-blush': { rx: 0.12, ry: 0.16, fill: 0.74 },
  'red-bowtie': { rx: 0.38, ry: -0.32, fill: 0.82 },
  headset: { rx: 0.16, ry: 0.44, fill: 0.82 },
};

type ThumbJob =
  | {
      kind: 'cat3d';
      key: string;
      skin: CatSkinConfig;
      loadout: AccessoryLoadout;
      customParts3D?: CustomCatParts2D;
      plazaCustom3d?: PlazaCharacter3DInput;
      listeners: Set<(dataUrl: string) => void>;
    }
  | {
      kind: 'cat2d';
      key: string;
      skin: CatSkinConfig;
      loadout: AccessoryLoadout;
      customParts2D?: CustomCatParts2D;
      sprite2d?: Sprite2DSpec;
      listeners: Set<(dataUrl: string) => void>;
    }
  | {
      kind: 'acc3d';
      key: string;
      spec: Acc3DThumbSpec;
      listeners: Set<(dataUrl: string) => void>;
    };

const memCache = new Map<string, string>();
const pendingMap = new Map<string, ThumbJob>();
const queue: ThumbJob[] = [];

let offWrap3d: HTMLDivElement | null = null;
let offCanvas3d: HTMLCanvasElement | null = null;
let eng3d: KuroCatEngine3D | null = null;
let acc3d: AccessoryStage3D | null = null;
let parts3d: CustomParts3DStage | null = null;
let accScene: THREE.Scene | null = null;
let accCamera: THREE.PerspectiveCamera | null = null;
let lastHeadset3d = false;

let offWrap2d: HTMLDivElement | null = null;
let offCanvas2d: HTMLCanvasElement | null = null;
let eng2d: KuroCatEngine | null = null;

let processing = false;
let disposeTimer: number | null = null;

function waitFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    let left = Math.max(1, n);
    const tick = () => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function preloadImageUrl(url: string): Promise<void> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = url;
  });
}

/**
 * Tight-crops non-transparent pixels from a source canvas into a crisp square 128x128 transparent WebP
 * (~4-8 KB) so every cat & accessory fills the avatar cleanly with minimal disk/RAM usage.
 */
function cropCanvasToThumbWebp(src: HTMLCanvasElement, size = 160, padFrac = 0.08): string | null {
  const sw = src.width;
  const sh = src.height;
  if (sw < 2 || sh < 2) return null;

  const probe = document.createElement('canvas');
  probe.width = sw;
  probe.height = sh;
  const pCtx = probe.getContext('2d', { willReadFrequently: true });
  if (!pCtx) return null;
  pCtx.drawImage(src, 0, 0);

  let data: Uint8ClampedArray;
  try {
    data = pCtx.getImageData(0, 0, sw, sh).data;
  } catch {
    return null;
  }

  let minX = sw;
  let minY = sh;
  let maxX = -1;
  let maxY = -1;
  // Step by 2px for ultra-fast alpha bounds detection
  for (let y = 0; y < sh; y += 2) {
    const rowOff = y * sw * 4;
    for (let x = 0; x < sw; x += 2) {
      if (data[rowOff + x * 4 + 3] > 14) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX <= minX || maxY <= minY) return null;

  const bw = Math.min(sw, maxX - minX + 4);
  const bh = Math.min(sh, maxY - minY + 4);
  const bx = Math.max(0, minX - 2);
  const by = Math.max(0, minY - 2);

  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const oCtx = out.getContext('2d');
  if (!oCtx) return null;
  oCtx.clearRect(0, 0, size, size);
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';

  const avail = size * (1 - padFrac * 2);
  const scale = Math.min(avail / bw, avail / bh);
  const dw = bw * scale;
  const dh = bh * scale;
  const dx = (size - dw) / 2;
  const dy = (size - dh) / 2;
  oCtx.drawImage(src, bx, by, bw, bh, dx, dy, dw, dh);

  const webp = out.toDataURL('image/webp', 0.84);
  if (webp.startsWith('data:image/webp;base64,')) return webp;
  return out.toDataURL('image/png');
}

export async function renderCustomImageToThumbWebp(dataUrl: string, size = 128): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 128;
      const h = img.naturalHeight || 128;
      const tmp = document.createElement('canvas');
      tmp.width = Math.min(256, Math.max(32, w));
      tmp.height = Math.min(256, Math.max(32, h));
      const ctx = tmp.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, 0, 0, tmp.width, tmp.height);
      resolve(cropCanvasToThumbWebp(tmp, size, 0.08));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

let webgl3dFailed = false;

function ensure3DEngine(): {
  canvas: HTMLCanvasElement;
  engine: KuroCatEngine3D;
  acc: AccessoryStage3D;
  parts: CustomParts3DStage;
} | null {
  if (webgl3dFailed) return null;
  if (!eng3d || !acc3d || !parts3d || !offCanvas3d) {
    offWrap3d = document.createElement('div');
    offWrap3d.setAttribute('aria-hidden', 'true');
    offWrap3d.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:300px;height:300px;pointer-events:none;opacity:0;overflow:hidden;';
    offCanvas3d = document.createElement('canvas');
    offCanvas3d.style.cssText = 'width:100%;height:100%;display:block;';
    offWrap3d.appendChild(offCanvas3d);
    document.body.appendChild(offWrap3d);

    try {
      eng3d = new KuroCatEngine3D(offCanvas3d, { embedded: true });
      eng3d.showKeyBubbles = false;
      acc3d = new AccessoryStage3D(eng3d);
      parts3d = new CustomParts3DStage(eng3d);
      lastHeadset3d = false;
    } catch {
      webgl3dFailed = true;
      offWrap3d.remove();
      offWrap3d = null;
      offCanvas3d = null;
      eng3d = null;
      acc3d = null;
      parts3d = null;
      return null;
    }
  }
  return { canvas: offCanvas3d, engine: eng3d, acc: acc3d, parts: parts3d };
}

function ensure2DEngine(): { canvas: HTMLCanvasElement; engine: KuroCatEngine } {
  if (!eng2d || !offCanvas2d) {
    offWrap2d = document.createElement('div');
    offWrap2d.setAttribute('aria-hidden', 'true');
    offWrap2d.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:300px;height:300px;pointer-events:none;opacity:0;overflow:hidden;';
    offCanvas2d = document.createElement('canvas');
    offCanvas2d.style.cssText = 'width:100%;height:100%;display:block;';
    offWrap2d.appendChild(offCanvas2d);
    document.body.appendChild(offWrap2d);

    eng2d = new KuroCatEngine(offCanvas2d, { embedded: true });
    eng2d.showKeyBubbles = false;
  }
  return { canvas: offCanvas2d, engine: eng2d };
}

function disposeAllOffscreenEngines(): void {
  if (disposeTimer !== null) {
    window.clearTimeout(disposeTimer);
    disposeTimer = null;
  }
  if (parts3d) {
    parts3d.dispose();
    parts3d = null;
  }
  if (acc3d) {
    acc3d.dispose();
    acc3d = null;
  }
  if (eng3d) {
    try {
      const raw = eng3d as unknown as { renderer?: THREE.WebGLRenderer };
      const gl = raw.renderer?.getContext();
      eng3d.dispose();
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // ignore disposal errors
    }
    eng3d = null;
  }
  accScene = null;
  accCamera = null;
  lastHeadset3d = false;
  if (offWrap3d) {
    offWrap3d.remove();
    offWrap3d = null;
    offCanvas3d = null;
  }
  if (eng2d) {
    eng2d.onAfterRender = null;
    eng2d.stop();
    eng2d = null;
  }
  if (offWrap2d) {
    offWrap2d.remove();
    offWrap2d = null;
    offCanvas2d = null;
  }
}

function scheduleIdleDispose(): void {
  if (disposeTimer !== null) window.clearTimeout(disposeTimer);
  disposeTimer = window.setTimeout(() => {
    disposeTimer = null;
    if (!processing && queue.length === 0) {
      disposeAllOffscreenEngines();
    }
  }, 450);
}

function renderAcc3DShot(canvas: HTMLCanvasElement, engine: KuroCatEngine3D, spec: Acc3DThumbSpec): string | null {
  const raw = engine as unknown as { renderer?: THREE.WebGLRenderer };
  const renderer = raw.renderer;
  if (!renderer) return null;

  if (!accScene) accScene = new THREE.Scene();
  if (!accCamera) accCamera = new THREE.PerspectiveCamera(28, 1, 0.05, 50);

  engine.stop();
  engine.resize();

  const mesh =
    spec.communitySpec && spec.communitySpec.mode === 'procedural_3d'
      ? createCommunityAccessory3DPreviewMesh(spec.communitySpec)
      : createAccessory3DPreviewMesh(
          spec.slot,
          spec.id,
          spec.color || undefined,
          spec.accent || undefined,
        );
  mesh.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(mesh);
  if (rawBox.isEmpty()) {
    disposeObject3D(mesh);
    return null;
  }

  const rawCenter = rawBox.getCenter(new THREE.Vector3());
  mesh.position.sub(rawCenter);

  const holder = new THREE.Group();
  holder.add(mesh);

  const pose = ACC_PREVIEW_POSE[spec.id] || { rx: 0.22, ry: -0.28, fill: 0.78 };
  holder.rotation.set(pose.rx, pose.ry, pose.rz ?? 0, 'YXZ');
  holder.updateMatrixWorld(true);

  const rotBox = new THREE.Box3().setFromObject(holder);
  const rotCenter = rotBox.getCenter(new THREE.Vector3());
  holder.position.sub(rotCenter);
  holder.updateMatrixWorld(true);

  const size = rotBox.getSize(new THREE.Vector3());
  const fill = pose.fill ?? 0.78;
  const fovRad = THREE.MathUtils.degToRad(accCamera.fov);
  const tanHalf = Math.tan(fovRad / 2);
  const distH = (Math.max(0.05, size.y) / 2) / (tanHalf * fill) + size.z / 2;
  const distW = (Math.max(0.05, size.x) / 2) / (tanHalf * accCamera.aspect * fill) + size.z / 2;
  const dist = Math.max(distH, distW);

  accCamera.position.set(0, 0, dist);
  accCamera.lookAt(0, 0, 0);
  accCamera.updateProjectionMatrix();

  accScene.add(holder);
  renderer.setScissorTest(false);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  renderer.render(accScene, accCamera);
  const thumb = cropCanvasToThumbWebp(canvas, 160, 0.09);

  accScene.remove(holder);
  disposeObject3D(holder);
  return thumb;
}

async function processQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  if (disposeTimer !== null) {
    window.clearTimeout(disposeTimer);
    disposeTimer = null;
  }

  try {
    while (queue.length > 0) {
      const job = queue.shift()!;
      if (job.listeners.size === 0) {
        pendingMap.delete(job.key);
        continue;
      }
      const hit = memCache.get(job.key);
      if (hit) {
        pendingMap.delete(job.key);
        job.listeners.forEach((fn) => fn(hit));
        continue;
      }

      let dataUrl: string | null = null;
      try {
        if (job.kind === 'acc3d') {
          const ctx3d = ensure3DEngine();
          if (ctx3d) {
            dataUrl = renderAcc3DShot(ctx3d.canvas, ctx3d.engine, job.spec);
          }
        } else if (job.kind === 'cat3d') {
          const ctx3d = ensure3DEngine();
          if (!ctx3d) {
            dataUrl = null;
          } else {
          const { canvas, engine, acc, parts } = ctx3d;
          const nextHeadset = Boolean(job.loadout.headset);
          const headsetChanged = nextHeadset !== lastHeadset3d;
          const hasParts3d = hasAnyCustomParts3D(job.customParts3D);
          const hasCustomImg = Boolean(
            hasParts3d ||
              job.loadout.customSticker?.dataUrl ||
              (job.loadout.customSlotAccessories &&
                Object.values(job.loadout.customSlotAccessories).some((x) => Boolean(x?.dataUrl))),
          );

          engine.resetOrbit();
          engine.setCatSkin(job.skin);
          engine.setPlazaCustomCharacter(job.plazaCustom3d ?? null);
          const isOpenChar = Boolean(job.plazaCustom3d);
          const isNonCat = job.skin.id === 'naiwa' || job.skin.id === 'dafeiyu' || isOpenChar;
          acc.apply(isNonCat ? createEmptyLoadout() : job.loadout);
          await parts.apply(isNonCat ? undefined : job.customParts3D, job.skin);
          engine.resize();
          engine.start();

          if (job.plazaCustom3d) {
            await waitMs(job.plazaCustom3d.kind === 'glb_3d' ? 420 : 140);
            await waitFrames(3);
          } else if (hasCustomImg || isNonCat) {
            await waitMs(110);
          }
          if (headsetChanged && !isNonCat) {
            await waitMs(420);
            await waitFrames(2);
            lastHeadset3d = nextHeadset;
          } else {
            await waitFrames(3);
          }

          engine.renderSnapshot();
          dataUrl = cropCanvasToThumbWebp(canvas, 160, 0.07);
          engine.setPlazaCustomCharacter(null);
          engine.stop();
          }
        } else if (job.kind === 'cat2d') {
          const { canvas, engine } = ensure2DEngine();
          const urlsToPreload: string[] = [];
          if (job.sprite2d?.layers) {
            for (const ref of Object.values(job.sprite2d.layers)) {
              const src = ref?.dataUrl || ref?.url;
              if (src) urlsToPreload.push(src);
            }
          }
          if (job.customParts2D) {
            for (const p of Object.values(job.customParts2D)) {
              if (p?.croppedDataUrl) urlsToPreload.push(p.croppedDataUrl);
            }
          }
          if (job.loadout.customSlotAccessories) {
            for (const a of Object.values(job.loadout.customSlotAccessories)) {
              if (a?.dataUrl) urlsToPreload.push(a.dataUrl);
            }
          }
          if (job.loadout.communitySlotAccessories) {
            for (const item of Object.values(job.loadout.communitySlotAccessories)) {
              if (item?.spec?.mode === 'sticker_2d') {
                const src = item.spec.sticker?.dataUrl || item.spec.sticker?.url;
                if (src) urlsToPreload.push(src);
              }
            }
          }
          if (job.loadout.customSticker?.dataUrl) {
            urlsToPreload.push(job.loadout.customSticker.dataUrl);
          }
          if (urlsToPreload.length > 0) {
            await Promise.all(urlsToPreload.map(preloadImageUrl));
          }

          const hasSprite = Boolean(job.sprite2d && Object.keys(job.sprite2d.layers || {}).length > 0);
          const hasParts = !hasSprite && Boolean(job.customParts2D && hasAnyCustomParts2D(job.customParts2D));
          engine.setCatAppearance(job.skin.id, job.skin);
          engine.setPlazaSprite2D(hasSprite ? job.sprite2d! : null);
          engine.setHeadphones(hasSprite ? false : Boolean(job.loadout.headset));
          engine.setNameTag({ enabled: false, name: '' });
          engine.onAfterRender = hasSprite
            ? null
            : () => {
                const ctx = canvas.getContext('2d');
                if (!ctx) return;
                if (hasParts && job.customParts2D) {
                  drawCustomParts2D(ctx, engine, job.customParts2D, job.skin);
                }
                drawHeterochromiaEyeOverlay2D(ctx, engine, job.skin);
                drawAccessories2D(ctx, engine, job.loadout, 0, hasParts);
              };
          engine.resize();
          engine.start();
          await waitFrames(hasSprite || hasParts || urlsToPreload.length > 0 ? 4 : 3);
          dataUrl = cropCanvasToThumbWebp(canvas, 160, 0.07);
          engine.setPlazaSprite2D(null);
          engine.stop();
          engine.onAfterRender = null;
        }
      } catch (err) {
        console.warn('Wardrobe thumb render failed for', job.key, err);
      }

      pendingMap.delete(job.key);
      if (dataUrl) {
        memCache.set(job.key, dataUrl);
        job.listeners.forEach((fn) => fn(dataUrl!));
      }
      await waitFrames(1);
    }
  } finally {
    processing = false;
    scheduleIdleDispose();
  }
}

export function invalidateMemThumb(key: string): void {
  memCache.delete(key);
}

export function enqueueCatThumb3D(
  key: string,
  skin: CatSkinConfig,
  loadout: AccessoryLoadout,
  customParts3D: CustomCatParts2D | undefined,
  onReady: (dataUrl: string) => void,
  plazaCustom3d?: PlazaCharacter3DInput,
): void {
  const hit = memCache.get(key);
  if (hit) {
    onReady(hit);
    return;
  }
  const existing = pendingMap.get(key);
  if (existing) {
    existing.listeners.add(onReady);
    return;
  }
  const job: ThumbJob = {
    kind: 'cat3d',
    key,
    skin: cloneWardrobeData(skin),
    loadout: cloneWardrobeData(loadout),
    customParts3D: customParts3D ? cloneWardrobeData(customParts3D) : undefined,
    plazaCustom3d: plazaCustom3d ? cloneWardrobeData(plazaCustom3d) : undefined,
    listeners: new Set([onReady]),
  };
  pendingMap.set(key, job);
  queue.push(job);
  void processQueue();
}

export function enqueueCatThumb2D(
  key: string,
  skin: CatSkinConfig,
  loadout: AccessoryLoadout,
  customParts2D: CustomCatParts2D | undefined,
  onReady: (dataUrl: string) => void,
  sprite2d?: Sprite2DSpec,
): void {
  const hit = memCache.get(key);
  if (hit) {
    onReady(hit);
    return;
  }
  const existing = pendingMap.get(key);
  if (existing) {
    existing.listeners.add(onReady);
    return;
  }
  const job: ThumbJob = {
    kind: 'cat2d',
    key,
    skin: cloneWardrobeData(skin),
    loadout: cloneWardrobeData(loadout),
    customParts2D: customParts2D ? cloneWardrobeData(customParts2D) : undefined,
    sprite2d: sprite2d ? cloneWardrobeData(sprite2d) : undefined,
    listeners: new Set([onReady]),
  };
  pendingMap.set(key, job);
  queue.push(job);
  void processQueue();
}

export function enqueueAccessoryThumb3D(
  key: string,
  spec: Acc3DThumbSpec,
  onReady: (dataUrl: string) => void,
): void {
  const hit = memCache.get(key);
  if (hit) {
    onReady(hit);
    return;
  }
  const existing = pendingMap.get(key);
  if (existing) {
    existing.listeners.add(onReady);
    return;
  }
  const job: ThumbJob = {
    kind: 'acc3d',
    key,
    spec: { ...spec },
    listeners: new Set([onReady]),
  };
  pendingMap.set(key, job);
  queue.push(job);
  void processQueue();
}
