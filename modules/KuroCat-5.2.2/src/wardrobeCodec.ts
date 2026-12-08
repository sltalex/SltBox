import { invoke } from '@tauri-apps/api/core';
import { findOfflinePlazaPreset } from './plazaSeedPresets';
import type {
  AccessoryAnimKind,
  AccessoryLoadout,
  AccessoryPackageSpec,
  AccessorySlot,
  AccessorySubmissionMode,
  AccessoryTabSlot,
  CatDimension,
  CustomCatParts2D,
  Glb3DSpec,
  PlazaAdoptPackage,
  PlazaCharacterKind,
  Procedural3DSpec,
  Sprite2DSpec,
} from './wardrobeTypes';
import type { CatSkinConfig } from './catSkins';

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deflateBytes(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  await writer.write(copy);
  await writer.close();
  const ab = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function inflateBytes(input: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  await writer.write(copy);
  await writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function resolvePlazaAssetUrl(rawUrl: string | undefined, assetId: string | undefined, plazaBaseUrl: string): string | undefined {
  const origin = (() => {
    try {
      return new URL(plazaBaseUrl).origin;
    } catch {
      return 'https://kurocat.org';
    }
  })();
  const clean = (rawUrl || '').trim();
  if (clean.startsWith('data:')) return clean;
  if (clean.startsWith('https://') || clean.startsWith('http://')) return clean;
  if (clean.startsWith('/')) return `${origin}${clean}`;
  if (assetId && assetId.trim()) return `${origin}/api/v1/assets/${encodeURIComponent(assetId.trim())}`;
  return undefined;
}

async function fetchUrlAsDataUrl(url: string, timeoutMs = 10_000): Promise<string | null> {
  if (!url || url.startsWith('data:')) return url || null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const ab = await blob.arrayBuffer();
    const bytes = new Uint8Array(ab);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const mime = blob.type || (url.endsWith('.glb') ? 'model/gltf-binary' : 'image/png');
    return `data:${mime};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

async function hydrateOpenCharacterAssetsOffline(pkg: PlazaAdoptPackage, plazaBaseUrl: string): Promise<PlazaAdoptPackage> {
  if (pkg.sprite2d && pkg.sprite2d.layers) {
    const hydratedLayers: Sprite2DSpec['layers'] = {};
    const entries = Object.entries(pkg.sprite2d.layers);
    await Promise.all(
      entries.map(async ([k, ref]) => {
        if (!ref) return;
        const absUrl = resolvePlazaAssetUrl(ref.url, ref.assetId, plazaBaseUrl);
        const dataUrl = ref.dataUrl || (absUrl ? await fetchUrlAsDataUrl(absUrl, 10_000) : null);
        hydratedLayers[k as keyof Sprite2DSpec['layers']] = {
          ...ref,
          ...(absUrl ? { url: absUrl } : {}),
          ...(dataUrl ? { dataUrl } : {}),
        };
      }),
    );
    return {
      ...pkg,
      sprite2d: {
        ...pkg.sprite2d,
        layers: hydratedLayers,
      },
    };
  }
  if (pkg.glb3d) {
    const absUrl = resolvePlazaAssetUrl(pkg.glb3d.url, pkg.glb3d.assetId, plazaBaseUrl);
    const dataUrl = pkg.glb3d.dataUrl || (absUrl ? await fetchUrlAsDataUrl(absUrl, 15_000) : null);
    return {
      ...pkg,
      glb3d: {
        ...pkg.glb3d,
        ...(absUrl ? { url: absUrl } : {}),
        ...(dataUrl ? { dataUrl } : {}),
      },
    };
  }
  return pkg;
}

export function normalizeAdoptPackage(raw: unknown, plazaBaseUrl = DEFAULT_PLAZA_BASE_URL): PlazaAdoptPackage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const skin = obj.skin as CatSkinConfig | undefined;
  if (!skin || typeof skin !== 'object' || !skin.furColor) return null;
  const meta = (obj.meta && typeof obj.meta === 'object' ? obj.meta : {}) as Record<string, unknown>;
  const shortCode = String(obj.shortCode || meta.shortCode || 'KC-CUSTOM').trim().toUpperCase();
  const title = String(obj.title || meta.title || skin.name || '导入小猫').trim().slice(0, 32);
  const id = String(obj.id || meta.id || skin.id || `plaza-${shortCode.toLowerCase()}`).trim();
  const accessories = (obj.accessories && typeof obj.accessories === 'object'
    ? obj.accessories
    : { headTop: null, face: null, neck: null }) as AccessoryLoadout;
  const customParts2D =
    obj.customParts2D && typeof obj.customParts2D === 'object' && !Array.isArray(obj.customParts2D)
      ? (obj.customParts2D as CustomCatParts2D)
      : undefined;
  const customParts3D =
    obj.customParts3D && typeof obj.customParts3D === 'object' && !Array.isArray(obj.customParts3D)
      ? (obj.customParts3D as CustomCatParts2D)
      : undefined;

  const rawSprite2d =
    obj.sprite2d && typeof obj.sprite2d === 'object' && !Array.isArray(obj.sprite2d)
      ? (obj.sprite2d as Sprite2DSpec)
      : undefined;
  let sprite2d: Sprite2DSpec | undefined;
  if (rawSprite2d && rawSprite2d.layers && typeof rawSprite2d.layers === 'object' && Object.keys(rawSprite2d.layers).length > 0) {
    const normLayers: Sprite2DSpec['layers'] = {};
    for (const [k, ref] of Object.entries(rawSprite2d.layers)) {
      if (!ref || typeof ref !== 'object') continue;
      const absUrl = resolvePlazaAssetUrl(ref.url, ref.assetId, plazaBaseUrl);
      normLayers[k as keyof Sprite2DSpec['layers']] = {
        ...ref,
        ...(absUrl ? { url: absUrl } : {}),
      };
    }
    if (Object.keys(normLayers).length > 0) {
      sprite2d = { ...rawSprite2d, layers: normLayers };
    }
  }

  const rawProc3d =
    obj.procedural3d && typeof obj.procedural3d === 'object' && !Array.isArray(obj.procedural3d)
      ? (obj.procedural3d as Procedural3DSpec)
      : undefined;
  const procedural3d =
    rawProc3d && Array.isArray(rawProc3d.primitives) && rawProc3d.primitives.length > 0
      ? rawProc3d
      : undefined;

  const rawGlb3d =
    obj.glb3d && typeof obj.glb3d === 'object' && !Array.isArray(obj.glb3d)
      ? (obj.glb3d as Glb3DSpec)
      : undefined;
  const glb3d: Glb3DSpec | undefined =
    rawGlb3d && (rawGlb3d.assetId || rawGlb3d.url || rawGlb3d.dataUrl)
      ? {
          ...rawGlb3d,
          ...(resolvePlazaAssetUrl(rawGlb3d.url, rawGlb3d.assetId, plazaBaseUrl)
            ? { url: resolvePlazaAssetUrl(rawGlb3d.url, rawGlb3d.assetId, plazaBaseUrl) }
            : {}),
        }
      : undefined;

  const rawKind = String(obj.characterKind || obj.kind || '').trim();
  const characterKind: PlazaCharacterKind =
    rawKind === 'sprite_2d' || sprite2d
      ? 'sprite_2d'
      : rawKind === 'procedural_3d' || procedural3d
        ? 'procedural_3d'
        : rawKind === 'glb_3d' || glb3d
          ? 'glb_3d'
          : 'parametric_cat';

  const hasParts2D = Boolean(customParts2D && Object.keys(customParts2D).length > 0);
  const hasParts3D = Boolean(customParts3D && Object.keys(customParts3D).length > 0);
  const codeMode: CatDimension | null = shortCode.startsWith('KC2D-')
    ? '2d'
    : shortCode.startsWith('KC3D-')
      ? '3d'
      : null;
  const dimsRaw = Array.isArray(obj.dimensions) ? obj.dimensions : null;
  const parsedDims: CatDimension[] = dimsRaw
    ? dimsRaw.filter((d): d is CatDimension => d === '3d' || d === '2d')
    : [];
  const preferredMode: CatDimension =
    characterKind === 'sprite_2d'
      ? '2d'
      : characterKind === 'procedural_3d' || characterKind === 'glb_3d'
        ? '3d'
        : obj.preferredMode === '2d' || obj.preferredMode === '3d'
          ? obj.preferredMode
          : codeMode
            ? codeMode
            : hasParts3D && !hasParts2D
              ? '3d'
              : hasParts2D && !hasParts3D
                ? '2d'
                : parsedDims.includes('2d') && !parsedDims.includes('3d')
                  ? '2d'
                  : '3d';
  const dimensions: CatDimension[] =
    characterKind === 'sprite_2d'
      ? ['2d']
      : characterKind === 'procedural_3d' || characterKind === 'glb_3d'
        ? ['3d']
        : parsedDims.length > 0
          ? parsedDims
          : codeMode
            ? [codeMode]
            : hasParts3D && !hasParts2D
              ? ['3d']
              : hasParts2D && !hasParts3D
                ? ['2d']
                : ['3d', '2d'];

  return {
    schemaVersion: 1,
    kind: 'kurocat_skin_package',
    characterKind,
    shortCode,
    id,
    title,
    author: String(obj.author || meta.author || '社区创作者').trim().slice(0, 24),
    description: String(obj.description || meta.description || '').trim().slice(0, 160),
    dimensions: dimensions.length > 0 ? dimensions : ['3d', '2d'],
    preferredMode,
    skin: { ...skin, id, name: title, builtin: false },
    accessories,
    ...(customParts2D ? { customParts2D } : {}),
    ...(customParts3D ? { customParts3D } : {}),
    ...(sprite2d ? { sprite2d } : {}),
    ...(procedural3d ? { procedural3d } : {}),
    ...(glb3d ? { glb3d } : {}),
  };
}

export async function encodeOfflineAdoptCode(pkg: PlazaAdoptPackage): Promise<string> {
  const slim: PlazaAdoptPackage = {
    ...pkg,
    accessories: {
      ...pkg.accessories,
      customSticker: null,
      customSlotAccessories: undefined,
    },
    customParts2D: undefined,
    customParts3D: undefined,
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(slim));
  try {
    if (typeof CompressionStream !== 'undefined') {
      const deflated = await deflateBytes(jsonBytes);
      return `KCAT1-${bytesToBase64Url(deflated)}`;
    }
  } catch {
    // fallback below
  }
  return `KCAT0-${bytesToBase64Url(jsonBytes)}`;
}

export async function decodeOfflineAdoptCode(raw: string): Promise<PlazaAdoptPackage | null> {
  const text = raw.trim();
  if (!text) return null;
  try {
    if (text.startsWith('KCAT1-')) {
      const compressed = base64UrlToBytes(text.slice(6));
      const inflated = await inflateBytes(compressed);
      return normalizeAdoptPackage(JSON.parse(new TextDecoder().decode(inflated)));
    }
    if (text.startsWith('KCAT0-')) {
      const bytes = base64UrlToBytes(text.slice(6));
      return normalizeAdoptPackage(JSON.parse(new TextDecoder().decode(bytes)));
    }
    if (text.startsWith('{')) {
      return normalizeAdoptPackage(JSON.parse(text));
    }
  } catch {
    return null;
  }
  return null;
}

export const DEFAULT_PLAZA_BASE_URL = 'https://kurocat.org/skins';

export function normalizePlazaBaseUrl(raw?: string | null): string {
  const clean = (raw || '').trim().replace(/\/+$/, '');
  const lower = clean.toLowerCase();
  if (!clean || lower === 'http://127.0.0.1:5179' || lower === 'http://localhost:5179') {
    return DEFAULT_PLAZA_BASE_URL;
  }
  return clean;
}

/**
 * Resolves ANY user-pasted adopt/export code:
 * 1) Offline self-contained code (`KCAT1-...`, `KCAT0-...`, or raw `.kurocat.json`)
 * 2) 9-char short code (`KC-XXXXXX`) via local/cloud Plaza API (`GET /api/skins/code/:code`)
 * 3) Offline fallback for all 12 official Skin Plaza preset cats (`KC-WITCH1`, `KC-ORNG14`, etc.)
 */
export async function resolveAdoptCode(
  rawInput: string,
  plazaBaseUrl = DEFAULT_PLAZA_BASE_URL,
): Promise<{ ok: true; pkg: PlazaAdoptPackage; source: 'offline' | 'plaza' | 'seed' } | { ok: false; error: string }> {
  const text = rawInput.trim();
  if (!text) return { ok: false, error: '请先粘贴导出码或领养码' };

  const offline = await decodeOfflineAdoptCode(text);
  if (offline) {
    return { ok: true, pkg: offline, source: 'offline' };
  }

  const code = text.toUpperCase();
  const base = normalizePlazaBaseUrl(plazaBaseUrl);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(`${base}/api/skins/code/${encodeURIComponent(code)}`, {
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const data = (await resp.json()) as { ok?: boolean; item?: unknown };
      const parsed = data.ok ? normalizeAdoptPackage(data.item, base) : null;
      if (parsed) {
        const hydrated = await hydrateOpenCharacterAssetsOffline(parsed, base);
        return { ok: true, pkg: hydrated, source: 'plaza' };
      }
    }
  } catch {
    // Plaza server offline or unreachable; fall through to offline seed presets
  }

  const seedHit = findOfflinePlazaPreset(code);
  if (seedHit) {
    return { ok: true, pkg: seedHit, source: 'seed' };
  }

  return {
    ok: false,
    error: `未找到导出码「${code.slice(0, 18)}」。请确认导出码拼写无误，或检查网络连接（${base}）。`,
  };
}

async function openStudioUrl(url: string): Promise<void> {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    await invoke('open_plaza_url', { url });
  } else if (typeof window !== 'undefined') {
    window.location.assign(url);
  }
}

/**
 * Hands off a local skin package from the KuroCat desktop client back to the Web Studio (`?edit=<id>`)
 * so clicking「修改」opens the exact cat (including 2D/3D custom cropped parts & accessories) ready to edit!
 */
export async function openPackageInStudioWeb(
  pkg: PlazaAdoptPackage,
  plazaBaseUrl = DEFAULT_PLAZA_BASE_URL,
  options?: { tab?: 'acc'; slot?: AccessoryTabSlot },
): Promise<{ ok: boolean; viaSession: boolean }> {
  const base = normalizePlazaBaseUrl(plazaBaseUrl);
  const queryTail =
    options?.tab === 'acc'
      ? `&tab=acc${options.slot ? `&slot=${encodeURIComponent(options.slot)}` : ''}`
      : '';

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(`${base}/api/studio/edit-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pkg),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (resp.ok) {
      const data = (await resp.json()) as { ok?: boolean; editId?: string };
      if (data.ok && data.editId) {
        const url = `${base}/?edit=${encodeURIComponent(data.editId)}${queryTail}`;
        await openStudioUrl(url);
        return { ok: true, viaSession: true };
      }
    }
  } catch {
    // Fallback to offline hash payload when local plaza server is unreachable
  }

  const offlineCode = await encodeOfflineAdoptCode(pkg);
  const hashQuery = options?.tab === 'acc' ? `?tab=acc${options.slot ? `&slot=${encodeURIComponent(options.slot)}` : ''}` : '';
  const url = `${base}/${hashQuery}#edit-b64=${encodeURIComponent(offlineCode)}`;
  await openStudioUrl(url);
  return { ok: true, viaSession: false };
}

export interface StandaloneAccessoryPayload {
  slot: AccessoryTabSlot;
  accessoryId: string;
  name: string;
  shortCode?: string;
  color?: string;
  accent?: string;
  dimensions: Array<'3d' | '2d'>;
  transform?: { x: number; y: number; scale: number };
  communitySpec?: AccessoryPackageSpec;
}

const STANDALONE_ACCESSORY_CATALOG: Record<string, StandaloneAccessoryPayload> = {
  'KCA-WITCH': {
    slot: 'headTop',
    accessoryId: 'witch-hat',
    name: '星夜小巫师帽',
    color: '#2d214a',
    accent: '#f5c842',
    dimensions: ['3d', '2d'],
  },
  'KCA-BERET': {
    slot: 'headTop',
    accessoryId: 'beret',
    name: '法式奶油贝雷帽',
    color: '#c44552',
    accent: '#f5d27a',
    dimensions: ['3d', '2d'],
  },
  'KCA-SPROUT': {
    slot: 'headTop',
    accessoryId: 'sprout',
    name: '幸运小发芽',
    color: '#66cc52',
    accent: '#b4f06c',
    dimensions: ['3d', '2d'],
  },
  'KCA-HALO': {
    slot: 'headTop',
    accessoryId: 'halo',
    name: '浮空天使光环',
    color: '#ffe066',
    accent: '#fff6c2',
    dimensions: ['3d'],
  },
  'KCA-STRAW': {
    slot: 'headTop',
    accessoryId: 'straw-hat',
    name: '夏日海风草帽',
    color: '#e9c87b',
    accent: '#d9483b',
    dimensions: ['3d', '2d'],
  },
  'KCA-FISH': {
    slot: 'headTop',
    accessoryId: 'fish-clip',
    name: '招财小鱼发卡',
    color: '#48b8e8',
    accent: '#ffe27a',
    dimensions: ['2d'],
  },
  'KCA-CHEF': {
    slot: 'headTop',
    accessoryId: 'chef-hat',
    name: '小主厨高帽',
    color: '#f8f9fc',
    accent: '#e2e6f0',
    dimensions: ['3d', '2d'],
  },
  'KCA-BUCKET': {
    slot: 'headTop',
    accessoryId: 'bucket-hat',
    name: '软萌奶酪渔夫帽',
    color: '#f0d89c',
    accent: '#c45b47',
    dimensions: ['3d', '2d'],
  },
  'KCA-SHADES': {
    slot: 'face',
    accessoryId: 'pixel-shades',
    name: '大佬像素黑超墨镜',
    color: '#111218',
    accent: '#ffffff',
    dimensions: ['3d', '2d'],
  },
  'KCA-GLASSES': {
    slot: 'face',
    accessoryId: 'round-glasses',
    name: '学霸金丝圆框眼镜',
    color: '#e6be5a',
    accent: '#9fdcff',
    dimensions: ['3d', '2d'],
  },
  'KCA-BLUSH': {
    slot: 'face',
    accessoryId: 'heart-blush',
    name: '星光爱心腮红贴',
    color: '#ff7fa8',
    accent: '#ffe27a',
    dimensions: ['2d'],
  },
  'KCA-BOWTIE': {
    slot: 'neck',
    accessoryId: 'red-bowtie',
    name: '绅士丝绒蝴蝶领结',
    color: '#d93b48',
    accent: '#f5c842',
    dimensions: ['3d', '2d'],
  },
};

const STANDALONE_ACCESSORY_BY_ID: Record<string, StandaloneAccessoryPayload> = Object.fromEntries(
  Object.values(STANDALONE_ACCESSORY_CATALOG).map((item) => [item.accessoryId, item]),
);

/**
 * Resolves a standalone Plaza accessory code (`KCA-WITCH`, `KCA-SHADES`, or `KCA1-<base64url>`).
 * Returns `null` if the input is NOT a standalone accessory code (so caller can fall through to full skin codes).
 */
export function resolveAccessoryCode(
  rawInput: string,
): { ok: true; payload: StandaloneAccessoryPayload } | { ok: false; error: string } | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();

  // 1) Self-contained base64url accessory code: KCA1-<base64url-json>
  if (upper.startsWith('KCA1-')) {
    try {
      const b64 = trimmed.slice(5).replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
      const bin = atob(b64 + pad);
      const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<StandaloneAccessoryPayload> & {
        id?: string;
      };
      const slot = parsed.slot;
      const accessoryId = (parsed.accessoryId || parsed.id || '').trim();
      if (slot !== 'headTop' && slot !== 'face' && slot !== 'neck' && slot !== 'headset') {
        return { ok: false, error: '饰品码槽位无效' };
      }
      if (!accessoryId) {
        return { ok: false, error: '饰品码缺少饰品 ID' };
      }
      const baseMeta = STANDALONE_ACCESSORY_BY_ID[accessoryId];
      const dims = Array.isArray(parsed.dimensions)
        ? parsed.dimensions.filter((d): d is '3d' | '2d' => d === '3d' || d === '2d')
        : baseMeta?.dimensions || ['3d', '2d'];
      return {
        ok: true,
        payload: {
          slot,
          accessoryId,
          name: (parsed.name || baseMeta?.name || accessoryId).trim(),
          color: parsed.color || baseMeta?.color,
          accent: parsed.accent || baseMeta?.accent,
          dimensions: dims.length > 0 ? dims : ['3d', '2d'],
          transform: parsed.transform,
        },
      };
    } catch {
      return { ok: false, error: 'KCA1 饰品码解析失败，请确认已完整复制' };
    }
  }

  // 2) Short code: KCA-WITCH / KCA-WITCH-HAT / etc.
  if (upper.startsWith('KCA-')) {
    const direct = STANDALONE_ACCESSORY_CATALOG[upper];
    if (direct) return { ok: true, payload: { ...direct, dimensions: [...direct.dimensions] } };
    const tailId = trimmed.slice(4).trim().toLowerCase();
    const byId = STANDALONE_ACCESSORY_BY_ID[tailId];
    if (byId) return { ok: true, payload: { ...byId, dimensions: [...byId.dimensions] } };
    return {
      ok: false,
      error: `未识别的饰品码「${upper.slice(0, 18)}」，请在皮肤广场饰品库复制最新饰品码`,
    };
  }

  return null;
}

async function hydrateCommunityAccessorySpecOffline(
  spec: AccessoryPackageSpec,
  plazaBaseUrl: string,
): Promise<AccessoryPackageSpec> {
  if (spec.mode === 'sticker_2d' && spec.sticker) {
    const absUrl = resolvePlazaAssetUrl(spec.sticker.url, spec.sticker.assetId, plazaBaseUrl);
    const dataUrl = spec.sticker.dataUrl || (absUrl ? await fetchUrlAsDataUrl(absUrl, 10_000) : null);
    return {
      ...spec,
      sticker: {
        ...spec.sticker,
        ...(absUrl ? { url: absUrl } : {}),
        ...(dataUrl ? { dataUrl } : {}),
      },
    };
  }
  if (spec.mode === 'glb_3d' && spec.glb) {
    const absUrl = resolvePlazaAssetUrl(spec.glb.url, spec.glb.assetId, plazaBaseUrl);
    const dataUrl = spec.glb.dataUrl || (absUrl ? await fetchUrlAsDataUrl(absUrl, 15_000) : null);
    return {
      ...spec,
      glb: {
        ...spec.glb,
        ...(absUrl ? { url: absUrl } : {}),
        ...(dataUrl ? { dataUrl } : {}),
      },
    };
  }
  return spec;
}

function normalizeCommunityAccessorySpec(
  rawSpec: unknown,
  plazaBaseUrl: string,
): AccessoryPackageSpec | null {
  if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) return null;
  const obj = rawSpec as Record<string, unknown>;
  const slot = obj.slot as AccessorySlot | undefined;
  const mode = obj.mode as AccessorySubmissionMode | undefined;
  if (slot !== 'headTop' && slot !== 'face' && slot !== 'neck') return null;
  if (mode !== 'procedural_3d' && mode !== 'sticker_2d' && mode !== 'glb_3d') return null;

  const rawAnim = obj.anim;
  const anim: AccessoryAnimKind | undefined =
    rawAnim === 'none' || rawAnim === 'float' || rawAnim === 'sway' || rawAnim === 'spin'
      ? rawAnim
      : undefined;

  const rawTf = obj.transform && typeof obj.transform === 'object' ? (obj.transform as Record<string, unknown>) : null;
  const transform =
    rawTf &&
    typeof rawTf.x === 'number' &&
    typeof rawTf.y === 'number' &&
    typeof rawTf.scale === 'number'
      ? { x: rawTf.x, y: rawTf.y, scale: rawTf.scale }
      : undefined;

  const spec: AccessoryPackageSpec = {
    slot,
    mode,
    ...(anim ? { anim } : {}),
    ...(typeof obj.defaultColor === 'string' && obj.defaultColor.trim() ? { defaultColor: obj.defaultColor.trim() } : {}),
    ...(typeof obj.defaultAccent === 'string' && obj.defaultAccent.trim() ? { defaultAccent: obj.defaultAccent.trim() } : {}),
    ...(transform ? { transform } : {}),
  };

  if (mode === 'procedural_3d') {
    const p3d = obj.procedural3d as { primitives?: unknown } | undefined;
    if (!p3d || !Array.isArray(p3d.primitives) || p3d.primitives.length === 0) return null;
    spec.procedural3d = {
      primitives: p3d.primitives as NonNullable<AccessoryPackageSpec['procedural3d']>['primitives'],
    };
  } else if (mode === 'sticker_2d') {
    const st = obj.sticker as NonNullable<AccessoryPackageSpec['sticker']> | undefined;
    if (!st || (!st.assetId && !st.url && !st.dataUrl)) return null;
    const absUrl = resolvePlazaAssetUrl(st.url, st.assetId, plazaBaseUrl);
    spec.sticker = {
      ...st,
      ...(absUrl ? { url: absUrl } : {}),
    };
  } else if (mode === 'glb_3d') {
    const glb = obj.glb as NonNullable<AccessoryPackageSpec['glb']> | undefined;
    if (!glb || (!glb.assetId && !glb.url && !glb.dataUrl)) return null;
    const absUrl = resolvePlazaAssetUrl(glb.url, glb.assetId, plazaBaseUrl);
    spec.glb = {
      ...glb,
      ...(absUrl ? { url: absUrl } : {}),
    };
  }

  return spec;
}

async function parseCommunityAccessoryApiResponse(
  rawData: unknown,
  fallbackCode: string,
  plazaBaseUrl: string,
): Promise<StandaloneAccessoryPayload | null> {
  if (!rawData || typeof rawData !== 'object') return null;
  const envelope = rawData as Record<string, unknown>;
  const item = (
    envelope.item && typeof envelope.item === 'object'
      ? envelope.item
      : envelope.accessory
        ? envelope
        : null
  ) as Record<string, unknown> | null;
  if (!item) return null;

  const spec = normalizeCommunityAccessorySpec(item.accessory, plazaBaseUrl);
  if (!spec) return null;
  const hydratedSpec = await hydrateCommunityAccessorySpecOffline(spec, plazaBaseUrl);
  if (
    hydratedSpec.mode === 'sticker_2d' &&
    !hydratedSpec.sticker?.dataUrl &&
    !hydratedSpec.sticker?.url
  ) {
    return null;
  }
  if (
    hydratedSpec.mode === 'glb_3d' &&
    !hydratedSpec.glb?.dataUrl &&
    !hydratedSpec.glb?.url
  ) {
    return null;
  }

  const shortCode = String(item.shortCode || fallbackCode).trim().toUpperCase();
  const rawId = String(item.id || shortCode.toLowerCase()).trim();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || shortCode.toLowerCase();
  const name = String(item.title || item.name || shortCode).trim().slice(0, 32) || shortCode;

  return {
    slot: hydratedSpec.slot,
    accessoryId: `community:${safeId}`,
    shortCode,
    name,
    color: hydratedSpec.defaultColor,
    accent: hydratedSpec.defaultAccent,
    dimensions: hydratedSpec.mode === 'sticker_2d' ? ['3d', '2d'] : ['3d'],
    transform: hydratedSpec.transform,
    communitySpec: hydratedSpec,
  };
}

/**
 * Resolves built-in (`KCA-WITCH`), offline (`KCA1-...`), AND community Plaza accessory codes
 * (`KCA-XXXXXX`, backed by `/api/v1/accessories/code/:code` with fallback to `/api/skins/code/:code`).
 * Returns `null` if the input is NOT an accessory code so caller can fall through to full skin codes.
 */
export async function resolveAccessoryCodeAsync(
  rawInput: string,
  plazaBaseUrl = DEFAULT_PLAZA_BASE_URL,
): Promise<{ ok: true; payload: StandaloneAccessoryPayload } | { ok: false; error: string } | null> {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();

  // 1) Fast local path for KCA1- offline codes and built-in KCA-WITCH etc.
  const local = resolveAccessoryCode(trimmed);
  if (local === null) return null;
  if (local.ok) return local;
  if (upper.startsWith('KCA1-')) return local;

  // 2) Remote lookup for community accessory codes (e.g. KCA-9KP5Y2)
  const base = normalizePlazaBaseUrl(plazaBaseUrl);
  const origin = (() => {
    try {
      return new URL(base).origin;
    } catch {
      return 'https://kurocat.org';
    }
  })();

  const endpoints = [
    `${origin}/api/v1/accessories/code/${encodeURIComponent(upper)}`,
    `${origin}/api/skins/code/${encodeURIComponent(upper)}`,
  ];

  let sawNetworkError = false;
  for (const url of endpoints) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      const resp = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (resp.status === 404) continue;
      if (!resp.ok) {
        sawNetworkError = true;
        continue;
      }
      const data = await resp.json();
      const payload = await parseCommunityAccessoryApiResponse(data, upper, base);
      if (payload) {
        return { ok: true, payload };
      }
    } catch {
      sawNetworkError = true;
    }
  }

  if (sawNetworkError) {
    return {
      ok: false,
      error: `无法连接皮肤广场拉取饰品「${upper.slice(0, 18)}」，请检查网络后重试`,
    };
  }
  return {
    ok: false,
    error: `未找到饰品码「${upper.slice(0, 18)}」，请确认已在皮肤广场饰品库复制最新饰品码`,
  };
}
