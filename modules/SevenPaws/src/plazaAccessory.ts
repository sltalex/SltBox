import type {
  AccessoryLoadout, AccessoryPackageSpec, AccessoryTabSlot, AccessoryTransform,
  CatDimension, CustomSlotAccessory,
} from '../vendor/kurocat/src/wardrobeTypes';
import { asRecord, localPlazaLimit, normalizePlazaExtras, plazaOrigin } from './plazaAppearance';
import { STANDALONE_ACCESSORY_BY_ID, STANDALONE_ACCESSORY_CATALOG } from './plazaAccessoryCatalog';
import type { CustomCat } from './types';
import { accessoryColor, accessoryShortCode, accessoryTransform, normalizeCommunitySpec } from './plazaAccessorySpec';

export const accessorySlots = ['headTop', 'face', 'neck', 'headset'] as const;
const maxCodeBytes = 64 * 1024;
const maxResponseBytes = 128 * 1024;

export interface StandaloneAccessoryPayload {
  slot: AccessoryTabSlot;
  accessoryId: string;
  name: string;
  shortCode?: string;
  color?: string;
  accent?: string;
  dimensions: CatDimension[];
  transform?: AccessoryTransform;
  communitySpec?: AccessoryPackageSpec;
  custom?: CustomSlotAccessory;
  thumbnail?: string;
}

function communityPayload(raw: Record<string, unknown> | undefined, code: string): StandaloneAccessoryPayload | undefined {
  const input = asRecord(raw?.accessory ?? raw?.communitySpec);
  const slot = input?.slot;
  if (slot !== 'headTop' && slot !== 'face' && slot !== 'neck') return;
  const spec = normalizeCommunitySpec(input, slot);
  if (!spec) return;
  const rawId = raw?.id ?? raw?.accessoryId;
  const id = typeof rawId === 'string' ? rawId.replace(/^community:/, '').replace(/[^\w-]/g, '-').slice(0, 64) : '';
  if (!id && !code) return;
  const title = raw?.title ?? raw?.name;
  return {
    slot, accessoryId: 'community:' + (id || code.toLowerCase()), shortCode: code || undefined,
    name: (typeof title === 'string' ? title.trim().slice(0, 32) : '') || code || id,
    color: spec.defaultColor, accent: spec.defaultAccent, transform: spec.transform,
    dimensions: spec.mode === 'sticker_2d' ? ['3d', '2d'] : ['3d'],
    communitySpec: spec,
  };
}

async function readResponse(response: Response) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return asRecord(JSON.parse(text + decoder.decode()));
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error('饰品内容过大。');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function isAccessoryCode(input: string) {
  return /^KCA1?-/i.test(input.trim());
}

export async function importPlazaAccessory(input: string): Promise<StandaloneAccessoryPayload> {
  const text = input.trim();
  if (text.length > maxCodeBytes) throw new Error('饰品码过大。');
  const code = text.toUpperCase();
  if (code.startsWith('KCA1-')) {
    let raw: Record<string, unknown> | undefined;
    try {
      const encoded = text.slice(5);
      if (!/^[\w-]+={0,2}$/.test(encoded)) throw new Error('Invalid base64url');
      const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
      raw = asRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    } catch {
      throw new Error('KCA1 饰品码解析失败，请确认已完整复制。');
    }
    const spec = communityPayload(raw, '');
    if (spec) return spec;
    const id = raw?.accessoryId ?? raw?.id;
    const base = typeof id === 'string' && Object.hasOwn(STANDALONE_ACCESSORY_BY_ID, id) ? STANDALONE_ACCESSORY_BY_ID[id] : undefined;
    if (base && raw?.slot === base.slot) return {
      ...base, name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 32) || base.name : base.name,
      color: accessoryColor(raw.color) ?? base.color, accent: accessoryColor(raw.accent) ?? base.accent, transform: accessoryTransform(raw.transform),
    };
    if (raw?.slot === 'headset' && id === 'headset') return {
      slot: 'headset', accessoryId: 'headset', name: '耳机', dimensions: ['3d', '2d'], transform: accessoryTransform(raw.transform),
    };
    throw new Error('离线饰品的槽位或资源无效。');
  }

  if (!accessoryShortCode.test(code)) throw new Error('请输入完整的 KCA 饰品码。');
  const alias = code.slice(4).toLowerCase();
  const local = STANDALONE_ACCESSORY_CATALOG[code] ??
    (Object.hasOwn(STANDALONE_ACCESSORY_BY_ID, alias) ? STANDALONE_ACCESSORY_BY_ID[alias] : undefined);
  if (local) return local;
  let failed = false;
  for (const endpoint of ['/api/v1/accessories/code/', '/api/skins/code/']) {
    try {
      const response = await fetch(plazaOrigin + endpoint + encodeURIComponent(code), {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
      });
      if (response.status === 404) continue;
      if (!response.ok) { failed = true; continue; }
      const result = await readResponse(response);
      const payload = communityPayload(asRecord(result?.item) ?? result, code);
      if (payload) return payload;
    } catch {
      failed = true;
    }
  }
  throw new Error(failed ? '无法读取皮肤广场饰品，请稍后重试。' : '未找到有效饰品，请从皮肤广场重新复制饰品码。');
}

export function removePlazaAccessory(cat: CustomCat, slot: AccessoryTabSlot) {
  const loadout = cat.plaza?.accessories;
  if (!loadout) return;
  if (slot === 'headset') loadout.headset = false;
  else {
    loadout[slot] = null;
    delete loadout.communitySlotAccessories?.[slot];
    delete loadout.communitySlotMeta?.[slot];
  }
  delete loadout.customSlotAccessories?.[slot];
  delete loadout.customSlotMeta?.[slot];
  delete loadout.transforms?.[slot];
}

export function equipPlazaAccessory(cat: CustomCat, item: StandaloneAccessoryPayload) {
  const draft = structuredClone(cat);
  const { slot } = item;
  removePlazaAccessory(draft, slot);
  const plaza = draft.plaza ??= {};
  const loadout: AccessoryLoadout = plaza.accessories ??= { headTop: null, face: null, neck: null };
  if (item.custom) {
    (loadout.customSlotAccessories ??= {})[slot] = item.custom;
    (loadout.customSlotMeta ??= {})[slot] = { id: item.accessoryId, name: item.name, slot };
  } else if (slot === 'headset') loadout.headset = true;
  else if (item.communitySpec) {
    (loadout.communitySlotAccessories ??= {})[slot] = {
      id: item.accessoryId, name: item.name, shortCode: item.shortCode, spec: item.communitySpec,
    };
    (loadout.communitySlotMeta ??= {})[slot] = {
      id: item.accessoryId, name: item.name, shortCode: item.shortCode, mode: item.communitySpec.mode, slot,
    };
  } else loadout[slot] = item.accessoryId;
  if (item.transform) (loadout.transforms ??= {})[slot] = item.transform;
  if (slot === 'headTop') { loadout.headTopColor = item.color; loadout.headTopAccent = item.accent; }
  if (slot === 'neck') { loadout.neckColor = item.color; loadout.neckAccent = item.accent; }
  if (new TextEncoder().encode(JSON.stringify(plaza)).length > localPlazaLimit || !normalizePlazaExtras(plaza)) {
    throw new Error('饰品和当前外观合计超过本机容量。');
  }
  return draft;
}
