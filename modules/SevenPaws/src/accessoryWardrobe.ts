import type { CustomCat } from './types';
import { accessoryStorage } from './accessoryStorage';
import { cacheAccessoryAsset } from './accessoryAssets';
import { accessorySlots, importPlazaAccessory, type StandaloneAccessoryPayload } from './plazaAccessory';
import { normalizePlazaExtras } from './plazaAppearance';
import { accessoryShortCode } from './plazaAccessorySpec';
import { STANDALONE_ACCESSORY_BY_ID } from './plazaAccessoryCatalog';

export const slotNames = { headTop: '头饰', face: '面饰', neck: '颈饰', headset: '耳机' };
export const wardrobeKey = (item: StandaloneAccessoryPayload) => `${item.slot}:${item.accessoryId}`;

export async function saveWardrobeItem(item: StandaloneAccessoryPayload) {
  const offline = await cacheAccessoryAsset(item.communitySpec);
  const key = wardrobeKey(item);
  const existing = await accessoryStorage('items', 'readonly', store => store.get(key)) as StandaloneAccessoryPayload | undefined;
  const image = item.custom?.dataUrl ?? item.communitySpec?.sticker?.dataUrl;
  if (image && !item.thumbnail && !existing?.thumbnail) {
    const { renderCustomImageToThumbWebp } = await import('../vendor/kurocat/src/wardrobeThumbRenderer');
    item = { ...item, thumbnail: await renderCustomImageToThumbWebp(image).catch(() => null) ?? undefined };
  }
  await accessoryStorage('items', 'readwrite', store => store.put({
    ...item, thumbnail: item.thumbnail ?? existing?.thumbnail,
  }, key));
  return offline;
}

export function removeWardrobeItem(item: StandaloneAccessoryPayload) {
  return accessoryStorage('items', 'readwrite', store => store.delete(wardrobeKey(item)));
}

export function getWardrobeItems(): Promise<StandaloneAccessoryPayload[]> {
  return accessoryStorage('items', 'readonly', store => store.getAll());
}

// Recover accessory packages from saved skins, including older metadata-only imports.
export function wornAccessories(cats: readonly CustomCat[]) {
  const items = new Map<string, StandaloneAccessoryPayload>();
  const legacy = new Set<string>();
  for (const cat of cats) {
    const raw = cat.plaza?.accessories;
    const loadout = normalizePlazaExtras(cat.plaza)?.accessories;
    for (const slot of accessorySlots) {
      const custom = loadout?.customSlotAccessories?.[slot];
      const transform = loadout?.transforms?.[slot];
      let item: StandaloneAccessoryPayload | undefined;
      if (custom) {
        item = { slot, accessoryId: custom.id, name: custom.name, custom, transform, dimensions: ['2d', '3d'] };
      } else if (slot === 'headset') {
        if (loadout?.headset) item = { slot, accessoryId: slot, name: '耳机', transform, dimensions: ['2d', '3d'] };
      } else {
        const community = loadout?.communitySlotAccessories?.[slot];
        const builtIn = loadout?.[slot];
        if (community) {
          item = { slot, accessoryId: community.id, shortCode: community.shortCode, name: community.name, transform,
            color: community.spec.defaultColor, accent: community.spec.defaultAccent, communitySpec: community.spec,
            dimensions: community.spec.mode === 'sticker_2d' ? ['2d', '3d'] : ['3d'] };
        } else if (builtIn && Object.hasOwn(STANDALONE_ACCESSORY_BY_ID, builtIn)) {
          const base = STANDALONE_ACCESSORY_BY_ID[builtIn];
          item = { ...base, transform,
            color: (slot === 'neck' ? loadout?.neckColor : loadout?.headTopColor) ?? base.color,
            accent: (slot === 'neck' ? loadout?.neckAccent : loadout?.headTopAccent) ?? base.accent };
        } else {
          const code = raw?.communitySlotMeta?.[slot]?.shortCode?.toUpperCase();
          if (code && accessoryShortCode.test(code)) legacy.add(code);
        }
      }
      if (item && !items.has(wardrobeKey(item))) items.set(wardrobeKey(item), item);
    }
  }
  const restored = new Set([...items.values()].map(item => item.shortCode));
  return { items: [...items.values()], legacy: [...legacy].filter(code => !restored.has(code)) };
}

export async function restoreWardrobe(cats: readonly CustomCat[]) {
  const existing = await getWardrobeItems();
  const keys = new Set(existing.map(wardrobeKey));
  const codes = new Set(existing.map(item => item.shortCode));
  const { items, legacy } = wornAccessories(cats);
  let saved = 0, unavailable = 0;
  for (const item of items) {
    if (keys.has(wardrobeKey(item))) continue;
    if (!await saveWardrobeItem(item)) unavailable++;
    saved++;
  }
  for (const code of legacy) {
    if (codes.has(code)) continue;
    try {
      const item = await importPlazaAccessory(code);
      if (!await saveWardrobeItem(item)) unavailable++;
      saved++;
    } catch { unavailable++; }
  }
  return { saved, unavailable };
}
