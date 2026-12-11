import type { AccessoryLoadout, AccessoryPackageSpec } from '../vendor/kurocat/src/wardrobeTypes';
import { accessoryStorage } from './accessoryStorage';
import { asset } from './plazaAppearance';

const maxAssetBytes = 2 * 1024 * 1024;
const pending = new Map<string, Promise<string | undefined>>();
const recent = new Map<string, string>();

function remember(key: string, value: string) {
  recent.delete(key);
  recent.set(key, value);
  if (recent.size > 12) recent.delete(recent.keys().next().value!);
  return value;
}

async function readCached(key: string): Promise<string | undefined> {
  const cached = recent.get(key);
  if (cached) return remember(key, cached);
  const value = await accessoryStorage('assets', 'readonly', store => store.get(key)).catch(() => undefined);
  return typeof value === 'string' ? remember(key, value) : undefined;
}

function assetKey(spec: AccessoryPackageSpec) {
  const model = spec.mode === 'glb_3d';
  const source = model ? spec.glb : spec.sticker;
  if (!source || source.dataUrl) return;
  const url = asset(source, model)?.url;
  if (url) return { url, key: (model ? 'glb:' : 'image:') + url, model };
}

function assetMime(data: Uint8Array, model: boolean): string {
  const has = (prefix: number[], offset = 0) => prefix.every((byte, index) => data[offset + index] === byte);
  if (!model) {
    if (has([137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png';
    if (has([255, 216, 255])) return 'image/jpeg';
    if (has([82, 73, 70, 70]) && has([87, 69, 66, 80], 8)) return 'image/webp';
    throw new Error('不支持的饰品图片。');
  }
  if (data.byteLength < 20 || !has([103, 108, 84, 70])) throw new Error('饰品模型无效。');
  const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const jsonLength = header.getUint32(12, true);
  if (header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== data.byteLength ||
      header.getUint32(16, true) !== 0x4e4f534a || jsonLength > data.byteLength - 20) {
    throw new Error('饰品模型无效。');
  }
  const glb = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(20, 20 + jsonLength)));
  // A cached GLB must include its own textures and buffers to work offline.
  for (const entry of [...(glb.buffers ?? []), ...(glb.images ?? [])]) {
    if (typeof entry.uri === 'string' && !entry.uri.startsWith('data:')) throw new Error('饰品模型包含外部资源。');
  }
  return 'model/gltf-binary';
}

async function downloadAsset(url: string, model: boolean): Promise<string> {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.body) throw new Error('饰品资源暂时无法下载。');
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxAssetBytes) throw new Error('饰品资源超过离线容量。');
      chunks.push(new Uint8Array(value));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const data = new Uint8Array(await new Blob(chunks).arrayBuffer());
  const mime = assetMime(data, model);
  let binary = '';
  for (let offset = 0; offset < size; offset += 8192) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 8192));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export async function cacheAccessoryAsset(spec: AccessoryPackageSpec | undefined): Promise<boolean> {
  if (!spec) return true;
  const reference = assetKey(spec);
  if (!reference) return true;
  const { url, key, model } = reference;
  let request = pending.get(key);
  if (!request) {
    request = (async () => {
      const cached = await readCached(key);
      if (cached) return cached;
      const data = await downloadAsset(url, model);
      await accessoryStorage('assets', 'readwrite', store => store.put(data, key));
      return remember(key, data);
    })().catch(() => undefined).finally(() => pending.delete(key));
    pending.set(key, request);
  }
  return Boolean(await request);
}

export async function withCachedAccessoryAssets(loadout: AccessoryLoadout): Promise<AccessoryLoadout> {
  const community = { ...loadout.communitySlotAccessories };
  let changed = false;
  await Promise.all((['headTop', 'face', 'neck'] as const).map(async slot => {
    const item = community[slot];
    if (!item) return;
    const reference = assetKey(item.spec);
    if (!reference) return;
    const dataUrl = await readCached(reference.key);
    if (!dataUrl) return;
    changed = true;
    community[slot] = { ...item, spec: reference.model
      ? { ...item.spec, glb: { ...item.spec.glb, dataUrl } }
      : { ...item.spec, sticker: { ...item.spec.sticker, dataUrl } } };
  }));
  return changed ? { ...loadout, communitySlotAccessories: community } : loadout;
}
