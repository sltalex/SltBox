import * as THREE from 'three';
import type { CatSkinConfig, CatSpot } from '../vendor/kurocat/src/catSkins';
import { disposeGlbObject, loadGlbModel } from '../vendor/kurocat/src/glbCharacter3d';
import { getAccessoryMeta, renderAccessoryThumbSvg } from '../vendor/kurocat/src/wardrobeAccessories';
import type { CustomCatParts2D, Glb3DSpec, Sprite2DSpec } from '../vendor/kurocat/src/wardrobeTypes';
import { createEmptyLoadout } from '../vendor/kurocat/src/wardrobeTypes';
import {
  enqueueAccessoryThumb3D, enqueueCatThumb2D, enqueueCatThumb3D,
} from '../vendor/kurocat/src/wardrobeThumbRenderer';
import { asRecord, asset, isPartImage, normalizePlazaExtras, partNames } from './plazaAppearance';
import { normalizeCommunitySpec } from './plazaAccessorySpec';

export interface CatalogPreviewEntry {
  name: string;
  code: string;
  previewVersion: string;
  raw?: Record<string, unknown>;
  builtinAccessoryId?: string;
}

const previewCacheName = 'sevenpaws-plaza-thumbnails-v1';
const previewCacheLimit = 512;
const revisionHeader = 'X-DeskBox-Preview-Version';
let previewCache: Promise<Cache | undefined> | undefined;

function openPreviewCache() {
  return previewCache ??= typeof caches === 'undefined'
    ? Promise.resolve(undefined)
    : caches.open(previewCacheName).catch(() => undefined);
}

function previewCacheUrl(entry: CatalogPreviewEntry) {
  return new URL('/__deskbox_plaza_thumbnails/' + encodeURIComponent(entry.code), location.href).href;
}

async function cachedPreview(entry: CatalogPreviewEntry, signal: AbortSignal) {
  try {
    const cache = await openPreviewCache();
    const response = await cache?.match(previewCacheUrl(entry));
    if (!response || response.headers.get(revisionHeader) !== entry.previewVersion) return;
    signal.throwIfAborted();
    const src = URL.createObjectURL(await response.blob());
    try {
      return await loadPreviewImage(src, entry.name, signal);
    } finally {
      URL.revokeObjectURL(src);
    }
  } catch { /* Regenerate on a missing, corrupt, or unavailable cache entry. */ }
}

async function storePreview(entry: CatalogPreviewEntry, image: HTMLImageElement) {
  try {
    const cache = await openPreviewCache();
    if (!cache) return;
    const canvas = document.createElement('canvas');
    const scale = Math.min(160 / image.naturalWidth, 160 / image.naturalHeight, 1);
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .88));
    if (!blob) return;
    await cache.put(previewCacheUrl(entry), new Response(blob, {
      headers: { 'Content-Type': blob.type, [revisionHeader]: entry.previewVersion },
    }));
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - previewCacheLimit))) await cache.delete(key);
  } catch { /* Cache writes are optional and do not prevent display. */ }
}

// The appearance editor can create many table rows at once. Keep WebGL context
// creation and GLB downloads bounded even when a caller uses IntersectionObserver
// without its own scheduler.
let previewInProgress = false;
const previewSlotWaiters: Array<() => void> = [];

function acquirePreviewSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (!previewInProgress) {
    previewInProgress = true;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const ready = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      const index = previewSlotWaiters.indexOf(ready);
      if (index >= 0) previewSlotWaiters.splice(index, 1);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    previewSlotWaiters.push(ready);
  });
}

function releasePreviewSlot(): void {
  const next = previewSlotWaiters.shift();
  if (next) next();
  else previewInProgress = false;
}

function boundedNumber(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

function safeColor(value: unknown): value is string {
  return typeof value === 'string' && /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\))$/i.test(value);
}

function getSkin(entry: CatalogPreviewEntry): CatSkinConfig {
  const raw = asRecord(entry.raw?.skin) ?? {};
  const skin: CatSkinConfig = {
    id: typeof raw.id === 'string' ? raw.id : entry.code, name: entry.name, builtin: false,
    furColor: '#141314', eyeColorTop: '#d4f044',
  };
  const properties = Object.fromEntries(Object.entries(raw).filter(([key, value]) => {
    if (key === 'id' || key === 'name' || key === 'builtin' || key === 'spots') return false;
    if (key.toLowerCase().includes('color')) return value === '' || safeColor(value);
    return typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ||
      typeof value === 'string' && /^[a-z_]{1,24}$/i.test(value);
  }));
  return { ...skin, ...properties, spots: Array.isArray(raw.spots) ? raw.spots.slice(0, 16).filter(
    (spot): spot is CatSpot => (spot?.part === 'head' || spot?.part === 'body') &&
      safeColor(spot.color) && [spot.x, spot.y, spot.rx, spot.ry, spot.rotation, spot.opacity].every(Number.isFinite),
  ) : [] };
}

async function readAsset(url: string, maxBytes: number, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal });
  if (!response.ok || !response.body) throw new Error('Preview asset unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('Preview asset too large');
      chunks.push(new Uint8Array(value));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return new Blob(chunks, { type: response.headers.get('Content-Type') ?? '' });
}

function withSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function loadPreviewImage(src: string, name: string, signal: AbortSignal) {
  const image = document.createElement('img');
  image.alt = name + '图例';
  image.width = 160;
  image.height = 160;
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  if (/^https?:/i.test(src)) image.crossOrigin = 'anonymous';
  image.src = src;
  try {
    await withSignal(image.decode(), signal);
    return image;
  } catch (error) {
    image.removeAttribute('src');
    throw error;
  }
}

async function renderModel(spec: Pick<Glb3DSpec, 'url' | 'dataUrl' | 'facingYaw'>, accessory: boolean, signal: AbortSignal) {
  const url = spec.dataUrl ?? spec.url;
  if (!url) throw new Error('Preview model unavailable');
  const localUrl = URL.createObjectURL(await readAsset(url, 15 * 1024 * 1024, signal));
  let root: THREE.Group | undefined;
  let renderer: THREE.WebGLRenderer | undefined;
  try {
    const { gltf } = await loadGlbModel(localUrl, {
      embeddedOnly: true, isCancelled: () => signal.aborted,
      materialTuning: { emissiveFill: .2, faceEmissiveFill: .24, minRoughness: .55, maxMetalness: .65 },
    });
    root = gltf.scene;
    signal.throwIfAborted();
    root.rotation.y += spec.facingYaw ?? 0;
    const holder = new THREE.Group();
    holder.add(root);
    holder.rotation.set(accessory ? .22 : .16, accessory ? -.32 : -.08, 0, 'YXZ');
    holder.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(holder);
    if (bounds.isEmpty()) throw new Error('Empty preview model');
    holder.position.sub(bounds.getCenter(new THREE.Vector3()));
    const size = bounds.getSize(new THREE.Vector3());
    const scene = new THREE.Scene();
    const key = new THREE.DirectionalLight('#ffffff', 1.25);
    key.position.set(2.4, 4.2, 3.6);
    scene.add(holder, key, new THREE.HemisphereLight('#fffaf2', '#263148', 1.35));
    const camera = new THREE.PerspectiveCamera(34, 1);
    const distance = Math.max(size.x, size.y, .05) / (2 * .82 * Math.tan(THREE.MathUtils.degToRad(17))) + size.z / 2;
    camera.near = Math.max(.001, distance * .01);
    camera.far = distance * 8;
    camera.position.set(0, 0, distance);
    camera.updateProjectionMatrix();
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setSize(192, 192, false);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/webp');
  } finally {
    URL.revokeObjectURL(localUrl);
    if (root) disposeGlbObject(root);
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
}

async function createPreview(entry: CatalogPreviewEntry, timeout: AbortSignal, urls: string[]) {
  const key = `catalog:${entry.code}:${entry.previewVersion}`;
  if (entry.builtinAccessoryId) {
    const builtIn = getAccessoryMeta(entry.builtinAccessoryId);
    if (!builtIn) throw new Error('Unknown accessory');
    const svg = renderAccessoryThumbSvg(builtIn).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }
  const raw = entry.raw ?? {};
  const accessory = asRecord(raw.accessory);
  if (accessory) {
    const slot = accessory.slot;
    const spec = slot === 'headTop' || slot === 'face' || slot === 'neck'
      ? normalizeCommunitySpec(accessory, slot)
      : undefined;
    if (!spec) throw new Error('Unknown accessory preview');
    if (spec.mode === 'sticker_2d') return spec.sticker?.dataUrl ?? spec.sticker?.url;
    if (spec.mode === 'glb_3d') return spec.glb && renderModel(spec.glb, true, timeout);
    return withSignal(new Promise<string>(done => enqueueAccessoryThumb3D(key, {
      slot: spec.slot, id: key, communitySpec: spec,
    }, done)), timeout);
  }

  const extras = normalizePlazaExtras({ ...raw, customParts2D: undefined, customParts3D: undefined });
  if (extras?.glb3d) return renderModel(extras.glb3d, false, timeout);
  const skin = getSkin(entry);
  const loadout = extras?.accessories ?? createEmptyLoadout();
  const mode = entry.code.startsWith('KC2D-') || extras?.sprite2d ? '2d' : '3d';
  // The original engines read part pixels from a canvas. A local URL keeps it origin-clean.
  const localImage = async (src: string) => {
    if (isPartImage(src)) return src;
    const image = await readAsset(src, 4 * 1024 * 1024, timeout);
    if (!/^image\/(?:png|webp|jpeg)(?:$|;)/i.test(image.type)) throw new Error('Invalid preview image');
    timeout.throwIfAborted();
    const url = URL.createObjectURL(image);
    urls.push(url);
    return url;
  };
  const parts: CustomCatParts2D = {};
  if (!extras?.sprite2d && !extras?.procedural3d) {
    const source = asRecord(raw[mode === '2d' ? 'customParts2D' : 'customParts3D']);
    await Promise.all(partNames.map(async part => {
      const value = asRecord(source?.[part]);
      if (!value) return;
      const crop = value.croppedDataUrl;
      const ref = asset(asRecord(value.croppedAsset) ?? {
        url: value.croppedUrl ?? value.croppedImageUrl ?? crop,
        assetId: value.croppedAssetId ?? value.assetId,
      });
      const src = isPartImage(crop) ? crop : ref?.dataUrl ?? ref?.url;
      if (!src) return;
      const croppedDataUrl = await localImage(src).catch(() => undefined);
      if (!croppedDataUrl) return;
      parts[part] = {
        part, sourceDataUrl: '', croppedDataUrl,
        offsetX: boundedNumber(value.offsetX, -4096, 4096, 0), offsetY: boundedNumber(value.offsetY, -4096, 4096, 0),
        scale: boundedNumber(value.scale, .01, 20, 1), rotationDeg: boundedNumber(value.rotationDeg, -360, 360, 0),
        flipX: value.flipX === true,
        ...(typeof value.keepDynamicFace === 'boolean' ? { keepDynamicFace: value.keepDynamicFace } : {}),
      };
    }));
  }

  let sprite = extras?.sprite2d;
  if (sprite) {
    const layers: Sprite2DSpec['layers'] = {};
    await Promise.all(Object.entries(sprite.layers).map(async ([key, layer]) => {
      if (!['base', 'leftPaw', 'rightPaw', 'tail', 'eyes', 'overlay'].includes(key)) return;
      const src = layer?.dataUrl ?? layer?.url;
      if (!layer || !src) return;
      const image = await localImage(src).catch(() => undefined);
      if (image) layers[key as keyof typeof layers] = { ...layer, dataUrl: image, url: undefined };
    }));
    if (!layers.base) return sprite.layers.base?.dataUrl ?? sprite.layers.base?.url;
    sprite = { ...sprite, layers };
  }

  timeout.throwIfAborted();
  const body = sprite?.layers.base?.dataUrl;
  const preferredMode = mode === '3d' && Array.isArray(raw.dimensions) && raw.dimensions.includes('2d')
    ? AbortSignal.any([timeout, AbortSignal.timeout(2400)])
    : timeout;
  const thumbnail = new Promise<string>(done => {
    if (mode === '2d') enqueueCatThumb2D(key, skin, loadout, parts, done, sprite);
    else enqueueCatThumb3D(key, skin, loadout, parts, done, extras?.procedural3d
      ? { kind: 'procedural_3d', id: key, procedural3d: extras.procedural3d } : undefined);
  });
  try {
    return await withSignal(thumbnail, body ? AbortSignal.any([timeout, AbortSignal.timeout(2400)]) : preferredMode);
  } catch (error) {
    timeout.throwIfAborted();
    if (body) return body;
    if (preferredMode !== timeout) {
      return createPreview({ ...entry, code: entry.code.replace(/^KC3D-/, 'KC2D-') }, timeout, urls);
    }
    throw error;
  }
}

export async function renderCatalogPreview(target: HTMLElement, entry: CatalogPreviewEntry, signal: AbortSignal): Promise<void> {
  const cached = await cachedPreview(entry, signal);
  signal.throwIfAborted();
  if (cached) {
    target.replaceChildren(cached);
    return;
  }
  if (!entry.raw && !entry.builtinAccessoryId) throw new Error('Preview unavailable offline');
  await acquirePreviewSlot(signal);
  const cancel = new AbortController();
  const timeout = AbortSignal.any([signal, cancel.signal, AbortSignal.timeout(10000)]);
  const urls: string[] = [];
  try {
    timeout.throwIfAborted();
    const src = await withSignal(createPreview(entry, timeout, urls), timeout);
    if (!src) throw new Error('Preview unavailable');
    const image = await loadPreviewImage(src, entry.name, timeout);
    timeout.throwIfAborted();
    target.replaceChildren(image);
    await storePreview(entry, image);
  } finally {
    cancel.abort();
    for (const url of urls) URL.revokeObjectURL(url);
    releasePreviewSlot();
  }
}
