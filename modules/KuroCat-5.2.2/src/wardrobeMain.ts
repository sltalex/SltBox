import './style.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import dafeiyuThumbUrl from './assets/dafeiyu/notail_idle.webp';
import {
  DEFAULT_BUILTIN_CATS,
  isNonCatBreedId,
  isPlazaAccessorySlotSupportedForBreed,
  type CatSkinConfig,
} from './catSkins';
import {
  isNameTagMaterial,
  resolveCatNameTagEntry,
  sanitizeTagName,
  type CatNameTagMap,
  type NameTagMaterial,
} from './catNameTag';
import {
  DEFAULT_PLAZA_BASE_URL,
  normalizePlazaBaseUrl,
  openPackageInStudioWeb,
  resolveAccessoryCodeAsync,
  resolveAdoptCode,
} from './wardrobeCodec';
import {
  renderBuiltInCollarSvg,
  renderBuiltInHeadsetSvg,
  renderBuiltInNameTagSvg,
  renderNaiwaThumbSvg,
  renderPlazaAccessorySvg,
} from './wardrobeThumbSvgs';
import {
  cloneWardrobeData,
  createEmptyLoadout,
  type AccessoryLoadout,
  type AccessoryPackageSpec,
  type AccessorySlot,
  type AccessoryTabSlot,
  type PlazaAdoptPackage,
  type WardrobeImportedAccessory,
  type WardrobeImportedSkin,
  type WardrobeSkinAssets,
  type WardrobeState,
} from './wardrobeTypes';

interface WardrobeAppSettings {
  catBreed: string;
  laoWuHandover: boolean;
  renderMode: '2d' | '3d';
  collarColor: 'none' | 'red' | 'blue' | 'pink' | 'green';
  catNameTags?: CatNameTagMap;
  headphoneMode: 'auto' | 'on' | 'off';
  [key: string]: unknown;
}

const SLOT_LABELS: Record<AccessoryTabSlot, string> = {
  headTop: '头顶',
  face: '脸部',
  neck: '颈部',
  headset: '耳机',
};

const SLOT_ICONS: Record<AccessoryTabSlot, string> = {
  headTop: '🎩',
  face: '🕶️',
  neck: '🎀',
  headset: '🎧',
};

const SLOT_ORDER: readonly AccessoryTabSlot[] = ['headTop', 'face', 'neck', 'headset'];

interface AccessoryDefaultMeta {
  name: string;
  recolorable: boolean;
  defaultColor: string;
  defaultAccent: string;
}

const ACCESSORY_DEFAULTS: Record<string, AccessoryDefaultMeta> = {
  'witch-hat': { name: '星夜小巫师帽', recolorable: true, defaultColor: '#2d214a', defaultAccent: '#f5c842' },
  beret: { name: '法式奶油贝雷帽', recolorable: true, defaultColor: '#c44552', defaultAccent: '#f5d27a' },
  sprout: { name: '幸运小发芽', recolorable: true, defaultColor: '#66cc52', defaultAccent: '#b4f06c' },
  halo: { name: '浮空天使光环', recolorable: true, defaultColor: '#ffe066', defaultAccent: '#fff6c2' },
  'straw-hat': { name: '夏日海风草帽', recolorable: true, defaultColor: '#e9c87b', defaultAccent: '#d9483b' },
  'fish-clip': { name: '招财小鱼发卡', recolorable: true, defaultColor: '#48b8e8', defaultAccent: '#ffe27a' },
  'chef-hat': { name: '小主厨高帽', recolorable: true, defaultColor: '#f8f9fc', defaultAccent: '#e2e6f0' },
  'bucket-hat': { name: '软萌奶酪渔夫帽', recolorable: true, defaultColor: '#f0d89c', defaultAccent: '#c45b47' },
  'pixel-shades': { name: '大佬像素黑超墨镜', recolorable: false, defaultColor: '#111218', defaultAccent: '#ffffff' },
  'round-glasses': { name: '学霸金丝圆框眼镜', recolorable: false, defaultColor: '#e6be5a', defaultAccent: '#9fdcff' },
  'heart-blush': { name: '星光爱心腮红贴', recolorable: false, defaultColor: '#ff7fa8', defaultAccent: '#ffe27a' },
  'red-bowtie': { name: '绅士丝绒蝴蝶领结', recolorable: true, defaultColor: '#d93b48', defaultAccent: '#f5c842' },
};

const BUILTIN_IDS = new Set([
  'black',
  'ragdoll',
  'orange-tabby',
  'calico',
  'tuxedo',
  'siamese',
  'dafeiyu',
  'naiwa',
]);

const HIDDEN_EXPERIMENTAL_BUILTIN_IDS = new Set([
  'silver-shaded',
  'maodie',
  'banana-cat',
  'doge',
]);

let isWin7UlwMode = false;
let webglThumbsSupported: boolean | null = null;

function resolveEffectiveDim(raw?: string | null): '3d' | '2d' {
  if (isWin7UlwMode) return '2d';
  return raw === '2d' ? '2d' : '3d';
}

function canUseWebGLThumbs(): boolean {
  if (isWin7UlwMode) return false;
  if (webglThumbsSupported !== null) return webglThumbsSupported;
  try {
    const probe = document.createElement('canvas');
    probe.width = 4;
    probe.height = 4;
    const gl =
      (probe.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) as
        | WebGL2RenderingContext
        | WebGLRenderingContext
        | null) ||
      (probe.getContext('webgl', { failIfMajorPerformanceCaveat: false }) as WebGLRenderingContext | null);
    if (!gl) {
      webglThumbsSupported = false;
      return false;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    webglThumbsSupported = true;
    return true;
  } catch {
    webglThumbsSupported = false;
    return false;
  }
}

function getVisibleBuiltinCats(): CatSkinConfig[] {
  return catList.filter((c) => {
    const isBuiltin = BUILTIN_IDS.has(c.id) || c.builtin !== false;
    if (!isBuiltin) return false;
    if (HIDDEN_EXPERIMENTAL_BUILTIN_IDS.has(c.id)) return false;
    if ((isWin7UlwMode || activeDim === '2d') && c.id === 'naiwa') return false;
    return true;
  });
}

let settings: WardrobeAppSettings = {
  catBreed: 'black',
  laoWuHandover: true,
  renderMode: '3d',
  collarColor: 'none',
  catNameTags: {},
  headphoneMode: 'off',
};

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];
let wardrobe: WardrobeState = {
  plazaBaseUrl: DEFAULT_PLAZA_BASE_URL,
  activeAccessories: createEmptyLoadout(),
  activeAssetSkinId: null,
  importedSkins: [],
  importedAccessories: [],
};

let activeTab: 'presets' | 'accessories' = 'presets';
let activeDim: '3d' | '2d' = '3d';
let nameTagComposing = false;
let nameTagDebounceTimer: number | null = null;
let lastSyncedTagBreed = '';

const headerEl = document.getElementById('wardrobe-header') as HTMLDivElement;
const tabPresetsCountEl = document.getElementById('wtab-presets-count') as HTMLSpanElement;
const tabAccCountEl = document.getElementById('wtab-acc-count') as HTMLSpanElement;
const presetsTotalCountEl = document.getElementById('wardrobe-presets-total-count') as HTMLSpanElement;
const builtinPillsEl = document.getElementById('wardrobe-builtin-pills') as HTMLDivElement;
const builtinCountEl = document.getElementById('wardrobe-builtin-count') as HTMLSpanElement;
const importedLabelEl = document.getElementById('wardrobe-imported-label') as HTMLSpanElement;
const importedCountEl = document.getElementById('wardrobe-imported-count') as HTMLSpanElement;
const importedListEl = document.getElementById('wardrobe-imported-list') as HTMLDivElement;
const importedEmptyEl = document.getElementById('wardrobe-imported-empty') as HTMLDivElement;
const handoverSwitchEl = document.getElementById('sw-wardrobe-handover') as HTMLButtonElement;
const codeInputEl = document.getElementById('wardrobe-code-input') as HTMLInputElement;
const btnImportEl = document.getElementById('btn-wardrobe-import') as HTMLButtonElement;
const importStatusEl = document.getElementById('wardrobe-import-status') as HTMLDivElement;

const accTotalCountEl = document.getElementById('wardrobe-acc-total-count') as HTMLSpanElement;
const accImportedLabelEl = document.getElementById('wardrobe-acc-imported-label') as HTMLSpanElement;

const collarRowEl = document.getElementById('w-collar-row') as HTMLDivElement;
const nameTagRowEl = document.getElementById('w-nametag-row') as HTMLDivElement;
const nameTagMatRowEl = document.getElementById('w-nametag-mat-row') as HTMLDivElement;
const nameTagInputEl = document.getElementById('w-nametag-input') as HTMLInputElement;
const nameTagClearBtnEl = document.getElementById('w-nametag-clear-btn') as HTMLButtonElement;
const headphoneRowEl = document.getElementById('w-headphone-row') as HTMLDivElement;
const thumbCollarEl = document.getElementById('w-thumb-collar') as HTMLSpanElement | null;
const thumbNameTagEl = document.getElementById('w-thumb-nametag') as HTMLSpanElement | null;
const thumbHeadphoneEl = document.getElementById('w-thumb-headphone') as HTMLSpanElement | null;

// =========================================================================
// Lightweight Disk-Backed Thumbnail Pipeline (0 WebGL on cache hit!)
// =========================================================================
const thumbMemCache = new Map<string, string>();
const thumbDiskChecked = new Set<string>();
const thumbQueued = new Set<string>();
const previewAssetsMap = new Map<string, WardrobeSkinAssets>();
let thumbRendererModPromise: Promise<typeof import('./wardrobeThumbRenderer')> | null = null;

function loadThumbRenderer(): Promise<typeof import('./wardrobeThumbRenderer')> {
  if (!thumbRendererModPromise) {
    thumbRendererModPromise = import('./wardrobeThumbRenderer');
  }
  return thumbRendererModPromise;
}

function cleanHexSlug(hex?: string | null): string {
  const s = (hex || '').trim().replace(/^#/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return s || 'def';
}

function sanitizeKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 96);
}

function catThumbKey(dim: '3d' | '2d', catId: string): string {
  return sanitizeKey(`cat-${dim}-${catId}`);
}

function acc3DThumbKey(item: WardrobeImportedAccessory): string {
  return sanitizeKey(
    `acc-3d-${item.accessoryId}-${cleanHexSlug(item.color)}-${cleanHexSlug(item.accent)}`,
  );
}

function accCustomThumbKey(item: WardrobeImportedAccessory): string {
  return sanitizeKey(`acc-custom-${item.id}`);
}

function patchThumbDom(key: string, dataUrl: string): void {
  const slots = document.querySelectorAll<HTMLElement>(`[data-thumb-key="${key}"]`);
  slots.forEach((slot) => {
    slot.innerHTML = '';
    const img = document.createElement('img');
    img.className = 'wardrobe-thumb-img';
    img.src = dataUrl;
    img.alt = '';
    img.draggable = false;
    slot.appendChild(img);
  });
}

function fillCatThumbSlot(slotEl: HTMLElement, key: string, cat: CatSkinConfig): void {
  slotEl.dataset.thumbKey = key;
  if (cat.id === 'dafeiyu') {
    const img = document.createElement('img');
    img.className = 'wardrobe-thumb-img';
    img.src = dafeiyuThumbUrl;
    img.alt = cat.name;
    img.draggable = false;
    slotEl.appendChild(img);
    return;
  }
  const cached = thumbMemCache.get(key);
  if (cached) {
    const img = document.createElement('img');
    img.className = 'wardrobe-thumb-img';
    img.src = cached;
    img.alt = cat.name;
    img.draggable = false;
    slotEl.appendChild(img);
  } else if (cat.id === 'naiwa') {
    slotEl.innerHTML = renderNaiwaThumbSvg();
  } else {
    const dot = document.createElement('span');
    dot.className = 'wardrobe-thumb-fallback';
    dot.style.setProperty('--fur', cat.furColor || '#24262e');
    dot.style.setProperty('--eye', cat.eyeColorTop || '#d4f044');
    slotEl.appendChild(dot);
  }
}

function persistAndApplyThumb(key: string, dataUrl: string): void {
  thumbMemCache.set(key, dataUrl);
  thumbDiskChecked.add(key);
  thumbQueued.delete(key);
  patchThumbDom(key, dataUrl);
  if (isTauriRuntime) {
    void invoke('save_wardrobe_thumb', { key, dataUrl }).catch(() => {});
  }
}

async function invalidateCatThumb(dim: '3d' | '2d', catId: string): Promise<void> {
  const key = catThumbKey(dim, catId);
  thumbMemCache.delete(key);
  thumbDiskChecked.delete(key);
  thumbQueued.delete(key);
  if (thumbRendererModPromise) {
    try {
      const mod = await thumbRendererModPromise;
      mod.invalidateMemThumb(key);
    } catch {
      // ignore
    }
  }
  if (isTauriRuntime) {
    await invoke('delete_wardrobe_thumb_prefix', { prefix: key }).catch(() => {});
  }
}

async function invalidateChangedSkinThumbs(
  prevSkins: WardrobeImportedSkin[] | undefined,
  nextSkins: WardrobeImportedSkin[] | undefined,
): Promise<void> {
  if (!prevSkins?.length || !nextSkins?.length) return;
  const prevAccById = new Map<string, string>();
  for (const s of prevSkins) {
    prevAccById.set(s.id, JSON.stringify(s.accessories || {}));
  }
  const tasks: Promise<void>[] = [];
  for (const s of nextSkins) {
    const prevSig = prevAccById.get(s.id);
    if (prevSig !== undefined && prevSig !== JSON.stringify(s.accessories || {})) {
      tasks.push(invalidateCatThumb('3d', s.id));
      tasks.push(invalidateCatThumb('2d', s.id));
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

async function ensureThumbsForCurrentView(): Promise<void> {
  const dim = resolveEffectiveDim(activeDim);
  const allowWebGL = canUseWebGLThumbs();
  const builtins = getVisibleBuiltinCats();
  const importedSkins = getAllImportedSkinEntries().filter((imp) => skinMatchesDim(imp, dim));
  const importedAccs = (wardrobe.importedAccessories || []).filter((a) => accessoryMatchesDim(a, dim));

  const neededKeys: string[] = [];
  for (const cat of builtins) {
    if (cat.id === 'dafeiyu') continue;
    const catDim = cat.id === 'naiwa' ? '3d' : dim;
    const k = catThumbKey(catDim, cat.id);
    if (!thumbMemCache.has(k)) neededKeys.push(k);
  }
  for (const imp of importedSkins) {
    const k = catThumbKey(dim, imp.id);
    if (!thumbMemCache.has(k)) neededKeys.push(k);
  }
  for (const acc of importedAccs) {
    if (acc.hasCustomImage) {
      const k = accCustomThumbKey(acc);
      if (!thumbMemCache.has(k)) neededKeys.push(k);
    } else if (dim === '3d' || acc.hasCommunitySpec) {
      const k = acc3DThumbKey(acc);
      if (!thumbMemCache.has(k)) neededKeys.push(k);
    }
  }

  // 1) Batch-check Rust persistent disk cache first (zero WebGL / < 2ms!)
  const toCheckDisk = neededKeys.filter((k) => !thumbDiskChecked.has(k));
  if (isTauriRuntime && toCheckDisk.length > 0) {
    toCheckDisk.forEach((k) => thumbDiskChecked.add(k));
    try {
      const diskHits = await invoke<Record<string, string>>('get_wardrobe_thumbs', {
        keys: toCheckDisk,
      });
      for (const [k, url] of Object.entries(diskHits || {})) {
        if (url) {
          thumbMemCache.set(k, url);
          patchThumbDom(k, url);
        }
      }
    } catch {
      // non-fatal
    }
  }

  // 2) Only lazily load offscreen renderer if at least 1 thumbnail is missing on disk
  const stillMissing = neededKeys.filter((k) => !thumbMemCache.has(k) && !thumbQueued.has(k));
  if (stillMissing.length === 0) return;

  const renderer = await loadThumbRenderer();

  // Queue missing built-in cats
  for (const cat of builtins) {
    if (cat.id === 'dafeiyu') continue;
    const catDim = cat.id === 'naiwa' ? '3d' : dim;
    const k = catThumbKey(catDim, cat.id);
    if (thumbMemCache.has(k) || thumbQueued.has(k)) continue;
    thumbQueued.add(k);
    const emptyLo = createEmptyLoadout();
    if (catDim === '3d' && allowWebGL) {
      renderer.enqueueCatThumb3D(k, cat, emptyLo, undefined, (url) => persistAndApplyThumb(k, url));
    } else if (cat.id !== 'naiwa') {
      renderer.enqueueCatThumb2D(k, cat, emptyLo, undefined, (url) => persistAndApplyThumb(k, url));
    } else {
      thumbQueued.delete(k);
    }
  }

  // Queue missing imported cats (loads 2D/3D custom parts & custom slot accessories if needed)
  for (const imp of importedSkins) {
    const k = catThumbKey(dim, imp.id);
    if (thumbMemCache.has(k) || thumbQueued.has(k)) continue;
    thumbQueued.add(k);
    void (async () => {
      let assets: WardrobeSkinAssets = {};
      if (
        isTauriRuntime &&
        (imp.hasCustomParts2D ||
          imp.hasCustomParts3D ||
          imp.hasSprite2D ||
          imp.hasProcedural3D ||
          imp.hasGlb3D ||
          imp.accessories?.customSlotMeta)
      ) {
        try {
          assets = await invoke<WardrobeSkinAssets>('get_wardrobe_skin_assets', { id: imp.id });
        } catch {
          assets = {};
        }
      } else if (!isTauriRuntime) {
        assets = previewAssetsMap.get(imp.id) || {};
      }
      const lo: AccessoryLoadout = cloneWardrobeData(imp.accessories || createEmptyLoadout());
      if (assets.customSlotAccessories && Object.keys(assets.customSlotAccessories).length > 0) {
        lo.customSlotAccessories = assets.customSlotAccessories;
      }
      if (assets.customSticker) {
        lo.customSticker = assets.customSticker;
      }
      if (isTauriRuntime && lo.communitySlotMeta) {
        const commSlots: NonNullable<AccessoryLoadout['communitySlotAccessories']> = {};
        for (const slot of ['headTop', 'face', 'neck'] as const) {
          const meta = lo.communitySlotMeta[slot];
          if (!meta?.id) continue;
          try {
            const spec = await invoke<AccessoryPackageSpec | null>('get_wardrobe_accessory_spec', {
              id: meta.id,
            });
            if (spec && (dim === '3d' || spec.mode === 'sticker_2d')) {
              commSlots[slot] = { id: meta.id, shortCode: meta.shortCode, name: meta.name, spec };
            }
          } catch {
            // ignore missing community spec
          }
        }
        if (Object.keys(commSlots).length > 0) {
          lo.communitySlotAccessories = commSlots;
        }
      }
      if (dim === '3d' && allowWebGL) {
        const plaza3d =
          assets.procedural3d && assets.procedural3d.primitives?.length
            ? ({ kind: 'procedural_3d', id: imp.id, procedural3d: assets.procedural3d } as const)
            : assets.glb3d && (assets.glb3d.dataUrl || assets.glb3d.url)
              ? ({ kind: 'glb_3d', id: imp.id, glb3d: assets.glb3d } as const)
              : undefined;
        renderer.enqueueCatThumb3D(
          k,
          imp.skin,
          lo,
          assets.customParts3D,
          (url) => persistAndApplyThumb(k, url),
          plaza3d,
        );
      } else if (
        !(
          imp.hasProcedural3D ||
          imp.hasGlb3D ||
          imp.characterKind === 'procedural_3d' ||
          imp.characterKind === 'glb_3d'
        )
      ) {
        renderer.enqueueCatThumb2D(
          k,
          imp.skin,
          lo,
          assets.customParts2D,
          (url) => persistAndApplyThumb(k, url),
          assets.sprite2d || undefined,
        );
      } else {
        thumbQueued.delete(k);
      }
    })();
  }

  // Queue missing imported accessories (3D real meshes + community procedural/sticker + custom uploaded PNGs)
  for (const acc of importedAccs) {
    if (acc.hasCommunitySpec) {
      const k = acc3DThumbKey(acc);
      if (thumbMemCache.has(k) || thumbQueued.has(k)) continue;
      thumbQueued.add(k);
      void (async () => {
        if (!isTauriRuntime) {
          thumbQueued.delete(k);
          return;
        }
        try {
          const spec = await invoke<AccessoryPackageSpec | null>('get_wardrobe_accessory_spec', {
            id: acc.accessoryId,
          });
          if (spec?.mode === 'sticker_2d') {
            const rawUrl = spec.sticker?.dataUrl || spec.sticker?.url;
            if (rawUrl) {
              const thumb = (await renderer.renderCustomImageToThumbWebp(rawUrl, 128)) || rawUrl;
              persistAndApplyThumb(k, thumb);
              return;
            }
          } else if (spec?.mode === 'procedural_3d' && dim === '3d' && allowWebGL) {
            renderer.enqueueAccessoryThumb3D(
              k,
              {
                slot: acc.slot,
                id: acc.accessoryId,
                color: acc.color,
                accent: acc.accent,
                communitySpec: spec,
              },
              (url) => persistAndApplyThumb(k, url),
            );
            return;
          }
        } catch {
          // ignore — keep crisp SVG fallback
        }
        thumbQueued.delete(k);
      })();
    } else if (acc.hasCustomImage) {
      const k = accCustomThumbKey(acc);
      if (thumbMemCache.has(k) || thumbQueued.has(k)) continue;
      thumbQueued.add(k);
      void (async () => {
        if (!isTauriRuntime || !acc.sourceSkinId) {
          thumbQueued.delete(k);
          return;
        }
        try {
          const assets = await invoke<WardrobeSkinAssets>('get_wardrobe_skin_assets', {
            id: acc.sourceSkinId,
          });
          const rawUrl = assets.customSlotAccessories?.[acc.slot]?.dataUrl;
          if (rawUrl) {
            const thumb = (await renderer.renderCustomImageToThumbWebp(rawUrl, 128)) || rawUrl;
            persistAndApplyThumb(k, thumb);
            return;
          }
        } catch {
          // ignore
        }
        thumbQueued.delete(k);
      })();
    } else if (dim === '3d' && allowWebGL) {
      const k = acc3DThumbKey(acc);
      if (thumbMemCache.has(k) || thumbQueued.has(k)) continue;
      thumbQueued.add(k);
      renderer.enqueueAccessoryThumb3D(
        k,
        { slot: acc.slot, id: acc.accessoryId, color: acc.color, accent: acc.accent },
        (url) => persistAndApplyThumb(k, url),
      );
    }
  }
}

const accCountEl = document.getElementById('wardrobe-acc-count') as HTMLSpanElement;
const accListEl = document.getElementById('wardrobe-acc-list') as HTMLDivElement;
const accEmptyEl = document.getElementById('wardrobe-acc-empty') as HTMLDivElement;
const accClearAllBtnEl = document.getElementById('btn-acc-clear-all') as HTMLButtonElement;
const accImportDrawerEl = document.getElementById('wardrobe-acc-import-drawer') as HTMLDivElement;
const accCodeInputEl = document.getElementById('wardrobe-acc-code-input') as HTMLInputElement;
const btnAccImportEl = document.getElementById('btn-wardrobe-acc-import') as HTMLButtonElement;
const accStatusEl = document.getElementById('wardrobe-acc-status') as HTMLDivElement;

const adjDockEl = document.getElementById('wardrobe-acc-adjust-dock') as HTMLDivElement;
const adjNameEl = document.getElementById('w-adj-name') as HTMLElement;
const adjSlotPillsEl = document.getElementById('w-adj-slot-pills') as HTMLDivElement;
const adjColorRowEl = document.getElementById('w-adj-color-row') as HTMLDivElement;
const adjPrimaryColorEl = document.getElementById('w-adj-primary-color') as HTMLInputElement;
const adjAccentColorEl = document.getElementById('w-adj-accent-color') as HTMLInputElement;
const adjResetColorBtnEl = document.getElementById('btn-w-adj-reset-color') as HTMLButtonElement;
const adjResetTfBtnEl = document.getElementById('btn-w-adj-reset-tf') as HTMLButtonElement;
const adjXEl = document.getElementById('w-adj-x') as HTMLInputElement;
const adjYEl = document.getElementById('w-adj-y') as HTMLInputElement;
const adjScaleEl = document.getElementById('w-adj-scale') as HTMLInputElement;
const adjXValEl = document.getElementById('w-adj-x-val') as HTMLElement;
const adjYValEl = document.getElementById('w-adj-y-val') as HTMLElement;
const adjScaleValEl = document.getElementById('w-adj-scale-val') as HTMLElement;

let selectedAdjSlot: AccessoryTabSlot | null = null;
let adjDockOpen = false;
let adjDragging = false;
let adjCommitTimer: number | null = null;

function showStatus(el: HTMLElement, text: string, kind: 'ok' | 'err' | 'info' = 'info'): void {
  el.textContent = text;
  el.dataset.kind = kind;
  el.classList.remove('hidden');
}

function setActiveTab(tab: 'presets' | 'accessories'): void {
  activeTab = tab;
  document.querySelectorAll<HTMLButtonElement>('[data-wtab]').forEach((btn) => {
    const active = btn.dataset.wtab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll<HTMLElement>('[data-wpanel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.wpanel !== tab);
  });
}

function syncDimToggleButtons(): void {
  const segEl = document.querySelector<HTMLElement>('.wardrobe-top-dim-seg');
  if (segEl) {
    segEl.style.display = isWin7UlwMode ? 'none' : '';
  }
  document.querySelectorAll<HTMLButtonElement>('[data-wdim]').forEach((btn) => {
    const active = btn.dataset.wdim === activeDim;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

function setActiveDim(dim: '3d' | '2d', syncPetMode = true): void {
  const effectiveDim = resolveEffectiveDim(dim);
  activeDim = effectiveDim;
  syncDimToggleButtons();
  const lockedDaFeiYu = settings.catBreed === 'dafeiyu' && effectiveDim === '3d';
  if (syncPetMode && !lockedDaFeiYu && !isWin7UlwMode) {
    const patch: Partial<WardrobeAppSettings> = {};
    if (settings.renderMode !== effectiveDim) patch.renderMode = effectiveDim;
    if (effectiveDim === '2d' && settings.catBreed === 'naiwa') patch.catBreed = 'black';
    if (Object.keys(patch).length > 0) {
      void patchSettings(patch);
      return;
    }
  }
  syncAll();
}

function getAllImportedSkinEntries(): WardrobeImportedSkin[] {
  const items = wardrobe.importedSkins || [];
  const knownIds = new Set(items.map((s) => s.id));
  const extraMcpCats = catList.filter((c) => !BUILTIN_IDS.has(c.id) && c.builtin === false && !knownIds.has(c.id));
  return [
    ...items,
    ...extraMcpCats.map((cat) => ({
      id: cat.id,
      shortCode: 'LOCAL',
      name: cat.name,
      author: '本地自定义',
      description: '',
      dimensions: ['3d', '2d'] as ('3d' | '2d')[],
      preferredMode: '3d' as const,
      skin: cat,
      accessories: createEmptyLoadout(),
      hasCustomParts2D: false,
      hasCustomParts3D: false,
      importedAt: 0,
    })),
  ];
}

function skinMatchesDim(imp: WardrobeImportedSkin, dim: '3d' | '2d'): boolean {
  if (imp.hasSprite2D || imp.characterKind === 'sprite_2d') return dim === '2d';
  if (
    imp.hasProcedural3D ||
    imp.hasGlb3D ||
    imp.characterKind === 'procedural_3d' ||
    imp.characterKind === 'glb_3d'
  ) {
    return dim === '3d';
  }
  if (imp.hasCustomParts3D && !imp.hasCustomParts2D) return dim === '3d';
  if (imp.hasCustomParts2D && !imp.hasCustomParts3D) return dim === '2d';
  if (imp.shortCode.startsWith('KC2D-')) return dim === '2d';
  if (imp.shortCode.startsWith('KC3D-')) return dim === '3d';
  if (Array.isArray(imp.dimensions) && imp.dimensions.length === 1) {
    return imp.dimensions[0] === dim;
  }
  if (imp.shortCode === 'LOCAL') return true;
  return (imp.preferredMode || '3d') === dim;
}

function resolveAccessoryDim(item: WardrobeImportedAccessory): '3d' | '2d' {
  if (item.dimension === '2d' || item.dimension === '3d') return item.dimension;
  if (item.sourceSkinId) {
    const src = wardrobe.importedSkins.find((s) => s.id === item.sourceSkinId);
    if (src) {
      if (src.hasCustomParts3D && !src.hasCustomParts2D) return '3d';
      if (src.hasCustomParts2D && !src.hasCustomParts3D) return '2d';
      return src.preferredMode === '2d' ? '2d' : '3d';
    }
    if (item.sourceSkinId.endsWith('-2d')) return '2d';
    if (item.sourceSkinId.endsWith('-3d')) return '3d';
  }
  return '3d';
}

function accessoryMatchesDim(item: WardrobeImportedAccessory, dim: '3d' | '2d'): boolean {
  return resolveAccessoryDim(item) === dim;
}

function closeWardrobe(): void {
  if (!isTauriRuntime) return;
  void invoke('close_wardrobe_window').catch(() => {});
}

async function patchSettings(partial: Partial<WardrobeAppSettings>): Promise<void> {
  const next = { ...settings, ...partial };
  settings = next;
  if (next.renderMode === '2d' || next.renderMode === '3d') {
    activeDim = resolveEffectiveDim(next.renderMode);
  }
  syncAll();
  if (!isTauriRuntime) return;
  try {
    const saved = await invoke<WardrobeAppSettings>('update_settings', { patch: next });
    if (saved) {
      settings = saved;
      activeDim = resolveEffectiveDim(saved.renderMode);
      syncAll();
    }
  } catch (err) {
    console.error('Failed to update settings from wardrobe:', err);
  }
}

function isAccessoryWorn(item: WardrobeImportedAccessory): boolean {
  const active = wardrobe.activeAccessories || createEmptyLoadout();
  if (item.hasCommunitySpec) {
    if (item.slot === 'headset') return false;
    return active.communitySlotMeta?.[item.slot]?.id === item.accessoryId;
  }
  if (item.hasCustomImage) {
    const meta = active.customSlotMeta?.[item.slot];
    return Boolean(meta && wardrobe.activeAssetSkinId === item.sourceSkinId);
  }
  if (item.slot === 'headset') {
    return Boolean(active.headset);
  }
  const slotVal = active[item.slot];
  if (slotVal !== item.accessoryId) return false;
  if (item.slot === 'headTop' && item.color && active.headTopColor && active.headTopColor !== item.color) {
    return false;
  }
  if (item.slot === 'neck' && item.color && active.neckColor && active.neckColor !== item.color) {
    return false;
  }
  return true;
}

function hasAnyActivePlazaAccessory(): boolean {
  const a = wardrobe.activeAccessories || createEmptyLoadout();
  const hasCustomSlot = Boolean(a.customSlotMeta && Object.keys(a.customSlotMeta).length > 0);
  const hasCommunitySlot = Boolean(a.communitySlotMeta && Object.keys(a.communitySlotMeta).length > 0);
  return Boolean(a.headTop || a.face || a.neck || a.headset || hasCustomSlot || hasCommunitySlot);
}

async function toggleImportedAccessory(item: WardrobeImportedAccessory): Promise<void> {
  if (
    isWin7UlwMode &&
    (!accessoryMatchesDim(item, '2d') ||
      (item.hasCommunitySpec && item.communityMode && item.communityMode !== 'sticker_2d'))
  ) {
    showStatus(
      accStatusEl,
      `「${item.name}」为 3D 专属饰品，Windows 7 兼容模式仅支持 2D 渲染`,
      'err',
    );
    return;
  }
  const cur: AccessoryLoadout = cloneWardrobeData(wardrobe.activeAccessories || createEmptyLoadout());
  const worn = isAccessoryWorn(item);
  let nextAssetSkinId: string | null | undefined = wardrobe.activeAssetSkinId ?? null;

  if (item.hasCommunitySpec && item.slot !== 'headset') {
    const slot = item.slot as AccessorySlot;
    if (!cur.communitySlotMeta) cur.communitySlotMeta = {};
    if (worn) {
      delete cur.communitySlotMeta[slot];
      if (Object.keys(cur.communitySlotMeta).length === 0) cur.communitySlotMeta = undefined;
    } else {
      cur.communitySlotMeta[slot] = {
        id: item.accessoryId,
        slot,
        name: item.name,
        mode: item.communityMode || 'procedural_3d',
        ...(item.shortCode ? { shortCode: item.shortCode } : {}),
      };
      cur[slot] = null;
      if (cur.customSlotMeta) {
        delete cur.customSlotMeta[slot];
        if (Object.keys(cur.customSlotMeta).length === 0) cur.customSlotMeta = undefined;
      }
      if (item.transform) {
        if (!cur.transforms) cur.transforms = {};
        cur.transforms[slot] = item.transform;
      } else if (cur.transforms?.[slot]) {
        delete cur.transforms[slot];
      }
    }
  } else if (item.hasCustomImage) {
    if (!cur.customSlotMeta) cur.customSlotMeta = {};
    if (worn) {
      delete cur.customSlotMeta[item.slot];
    } else {
      cur.customSlotMeta[item.slot] = { id: item.id, slot: item.slot, name: item.name };
      if (item.slot !== 'headset') {
        cur[item.slot] = null;
        if (cur.communitySlotMeta) {
          delete cur.communitySlotMeta[item.slot];
          if (Object.keys(cur.communitySlotMeta).length === 0) cur.communitySlotMeta = undefined;
        }
      }
      if (item.transform) {
        if (!cur.transforms) cur.transforms = {};
        cur.transforms[item.slot] = item.transform;
      }
      if (item.sourceSkinId) nextAssetSkinId = item.sourceSkinId;
    }
  } else if (item.slot === 'headset') {
    cur.headset = !worn;
  } else {
    if (worn) {
      cur[item.slot] = null;
    } else {
      cur[item.slot] = item.accessoryId;
      if (cur.customSlotMeta) delete cur.customSlotMeta[item.slot];
      if (cur.communitySlotMeta) {
        delete cur.communitySlotMeta[item.slot];
        if (Object.keys(cur.communitySlotMeta).length === 0) cur.communitySlotMeta = undefined;
      }
      if (item.slot === 'headTop') {
        if (item.color) cur.headTopColor = item.color;
        if (item.accent) cur.headTopAccent = item.accent;
      } else if (item.slot === 'neck') {
        if (item.color) cur.neckColor = item.color;
        if (item.accent) cur.neckAccent = item.accent;
      }
      if (item.transform) {
        if (!cur.transforms) cur.transforms = {};
        cur.transforms[item.slot] = item.transform;
      }
    }
  }

  try {
    if (worn && selectedAdjSlot === item.slot) {
      adjDockOpen = false;
      selectedAdjSlot = null;
    }
    wardrobe = await invoke<WardrobeState>('set_active_wardrobe_accessories', {
      accessories: cur,
      assetSkinId: nextAssetSkinId,
      persistToSkin: true,
    });
    if (wardrobe.importedSkins.some((s) => s.id === settings.catBreed)) {
      await invalidateCatThumb(activeDim, settings.catBreed);
    }
    syncAll();
  } catch (err) {
    console.error('Failed to toggle accessory:', err);
  }
}

async function clearAllPlazaAccessories(): Promise<void> {
  try {
    adjDockOpen = false;
    selectedAdjSlot = null;
    wardrobe = await invoke<WardrobeState>('set_active_wardrobe_accessories', {
      accessories: createEmptyLoadout(),
      assetSkinId: wardrobe.activeAssetSkinId ?? null,
      persistToSkin: true,
    });
    if (wardrobe.importedSkins.some((s) => s.id === settings.catBreed)) {
      await invalidateCatThumb(activeDim, settings.catBreed);
    }
    syncAll();
  } catch (err) {
    console.error('Failed to clear accessories:', err);
  }
}

async function buildFullPackageForSkin(imp: WardrobeImportedSkin): Promise<PlazaAdoptPackage> {
  let assets: WardrobeSkinAssets = {};
  if (isTauriRuntime) {
    try {
      assets = await invoke<WardrobeSkinAssets>('get_wardrobe_skin_assets', { id: imp.id });
    } catch {
      assets = {};
    }
  } else {
    assets = previewAssetsMap.get(imp.id) || {};
  }
  const mergedAccessories: AccessoryLoadout = cloneWardrobeData(imp.accessories || createEmptyLoadout());
  if (assets.customSlotAccessories && Object.keys(assets.customSlotAccessories).length > 0) {
    mergedAccessories.customSlotAccessories = assets.customSlotAccessories;
  }
  if (assets.customSticker) {
    mergedAccessories.customSticker = assets.customSticker;
  }
  return {
    schemaVersion: 1,
    kind: 'kurocat_skin_package',
    shortCode: imp.shortCode,
    id: imp.id,
    title: imp.name,
    author: imp.author,
    description: imp.description,
    dimensions: imp.dimensions,
    preferredMode: imp.preferredMode,
    skin: cloneWardrobeData(imp.skin),
    accessories: mergedAccessories,
    ...(assets.customParts2D && Object.keys(assets.customParts2D).length > 0
      ? { customParts2D: assets.customParts2D }
      : {}),
    ...(assets.customParts3D && Object.keys(assets.customParts3D).length > 0
      ? { customParts3D: assets.customParts3D }
      : {}),
  };
}

async function editImportedSkinInWeb(imp: WardrobeImportedSkin, options?: { tab?: 'acc'; slot?: AccessoryTabSlot }): Promise<void> {
  try {
    const pkg = await buildFullPackageForSkin(imp);
    await openPackageInStudioWeb(pkg, wardrobe.plazaBaseUrl, options);
  } catch (err) {
    showStatus(importStatusEl, `打开皮肤广场失败：${String(err)}`, 'err');
  }
}

async function editAccessoryInWeb(item: WardrobeImportedAccessory): Promise<void> {
  const sourceSkin = item.sourceSkinId
    ? wardrobe.importedSkins.find((s) => s.id === item.sourceSkinId)
    : undefined;
  if (sourceSkin) {
    await editImportedSkinInWeb(sourceSkin, { tab: 'acc', slot: item.slot });
    return;
  }
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const acc: AccessoryLoadout = cloneWardrobeData(wardrobe.activeAccessories || createEmptyLoadout());
  if (!item.hasCustomImage) {
    if (item.slot === 'headset') acc.headset = true;
    else {
      acc[item.slot] = item.accessoryId;
      if (item.slot === 'headTop') {
        if (item.color) acc.headTopColor = item.color;
        if (item.accent) acc.headTopAccent = item.accent;
      } else if (item.slot === 'neck') {
        if (item.color) acc.neckColor = item.color;
        if (item.accent) acc.neckAccent = item.accent;
      }
    }
  }
  const pkgDim = resolveAccessoryDim(item);
  const pkg: PlazaAdoptPackage = {
    schemaVersion: 1,
    kind: 'kurocat_skin_package',
    shortCode: pkgDim === '2d' ? 'KC2D-CUSTOM' : 'KC3D-CUSTOM',
    id: activeCat.id,
    title: activeCat.name,
    author: '本地修改',
    description: '',
    dimensions: [pkgDim],
    preferredMode: pkgDim,
    skin: cloneWardrobeData(activeCat),
    accessories: acc,
  };
  await openPackageInStudioWeb(pkg, wardrobe.plazaBaseUrl, { tab: 'acc', slot: item.slot });
}

async function handleImportCode(inputEl: HTMLInputElement, statusEl: HTMLElement): Promise<void> {
  const raw = inputEl.value.trim();
  if (!raw) {
    showStatus(statusEl, '请先粘贴皮肤码（KC2D-/KC3D-）或饰品码（KCA-）', 'err');
    return;
  }

  // 1) Standalone Plaza accessory code (KCA-WITCH / KCA-9KP5Y2 / KCA1-...)
  const upperRaw = raw.toUpperCase();
  if (upperRaw.startsWith('KCA-') || upperRaw.startsWith('KCA1-')) {
    showStatus(statusEl, '正在解析饰品码…', 'info');
  }
  const accHit = await resolveAccessoryCodeAsync(raw, wardrobe.plazaBaseUrl);
  if (accHit !== null) {
    if (!accHit.ok) {
      showStatus(statusEl, accHit.error, 'err');
      return;
    }
    const payload = accHit.payload;
    if (!isTauriRuntime) {
      inputEl.value = '';
      showStatus(statusEl, `预览模式解析饰品成功：「${payload.name}」`, 'ok');
      return;
    }
    if (isWin7UlwMode && !payload.dimensions.includes('2d')) {
      showStatus(
        statusEl,
        `「${payload.name}」为 3D 专属饰品，Windows 7 兼容模式仅支持 2D 渲染（可导入 2D 贴纸或通用饰品）`,
        'err',
      );
      return;
    }
    const slotSupported = isPlazaAccessorySlotSupportedForBreed(settings.catBreed, payload.slot);
    const supportsCurDim = payload.dimensions.includes(resolveEffectiveDim(activeDim));
    const shouldEquip = slotSupported && supportsCurDim;
    try {
      const res = await invoke<{ accessory: WardrobeImportedAccessory; wardrobe: WardrobeState }>(
        'import_wardrobe_accessory',
        { payload, equip: shouldEquip },
      );
      wardrobe = res.wardrobe;
      inputEl.value = '';
      setActiveTab('accessories');
      if (!supportsCurDim && payload.dimensions[0]) {
        const onlyDim = payload.dimensions[0].toUpperCase();
        showStatus(statusEl, `✓ 已收录「${payload.name}」（仅支持 ${onlyDim} 模式，切换后可佩戴）`, 'ok');
      } else if (!slotSupported) {
        showStatus(statusEl, `✓ 已收录「${payload.name}」（当前角色暂不支持该槽位，切回猫咪即可佩戴）`, 'ok');
      } else {
        showStatus(statusEl, `✓ 已导入并佩戴「${payload.name}」`, 'ok');
      }
      syncAll();
    } catch (err) {
      showStatus(statusEl, `导入失败：${String(err)}`, 'err');
    }
    return;
  }

  showStatus(statusEl, '正在解析导出码…', 'info');
  const resolved = await resolveAdoptCode(raw, wardrobe.plazaBaseUrl);
  if (!resolved.ok) {
    showStatus(statusEl, resolved.error, 'err');
    return;
  }
  if (!isTauriRuntime) {
    const pkg = resolved.pkg;
    const has2d = Boolean(pkg.customParts2D && Object.keys(pkg.customParts2D).length > 0);
    const has3d = Boolean(pkg.customParts3D && Object.keys(pkg.customParts3D).length > 0);
    const hasSprite2D = Boolean(pkg.sprite2d && Object.keys(pkg.sprite2d.layers || {}).length > 0);
    const hasProcedural3D = Boolean(pkg.procedural3d && (pkg.procedural3d.primitives || []).length > 0);
    const hasGlb3D = Boolean(pkg.glb3d && (pkg.glb3d.dataUrl || pkg.glb3d.url));
    const entry: WardrobeImportedSkin = {
      id: pkg.id,
      shortCode: pkg.shortCode,
      name: pkg.title,
      author: pkg.author,
      description: pkg.description,
      characterKind: pkg.characterKind,
      dimensions: pkg.dimensions,
      preferredMode: pkg.preferredMode,
      skin: cloneWardrobeData(pkg.skin),
      accessories: cloneWardrobeData(pkg.accessories),
      hasCustomParts2D: has2d,
      hasCustomParts3D: has3d,
      hasSprite2D,
      hasProcedural3D,
      hasGlb3D,
      importedAt: Math.floor(Date.now() / 1000),
    };
    previewAssetsMap.set(entry.id, {
      customParts2D: pkg.customParts2D,
      customParts3D: pkg.customParts3D,
      customSlotAccessories: pkg.accessories.customSlotAccessories,
      customSticker: pkg.accessories.customSticker,
      sprite2d: pkg.sprite2d ?? null,
      procedural3d: pkg.procedural3d ?? null,
      glb3d: pkg.glb3d ?? null,
    });
    wardrobe.importedSkins = [entry, ...wardrobe.importedSkins.filter((s) => s.id !== entry.id)];
    wardrobe.activeAccessories = cloneWardrobeData(pkg.accessories);
    settings = { ...settings, catBreed: entry.id, renderMode: pkg.preferredMode };
    activeDim = pkg.preferredMode;
    void invalidateCatThumb(activeDim, entry.id);
    inputEl.value = '';
    showStatus(statusEl, `✓ 已导入并换装「${entry.name}」（${entry.shortCode}）`, 'ok');
    syncAll();
    return;
  }
  try {
    const res = await invoke<{ skin: WardrobeImportedSkin; wardrobe: WardrobeState }>(
      'import_wardrobe_skin',
      { payload: resolved.pkg },
    );
    wardrobe = res.wardrobe;
    catList = await invoke<CatSkinConfig[]>('get_cats');
    settings = await invoke<WardrobeAppSettings>('get_settings');
    activeDim = resolveEffectiveDim(settings.renderMode);
    // Clear any stale in-memory thumb for the newly imported cat so its fresh look renders immediately
    void invalidateCatThumb(activeDim, res.skin.id);
    inputEl.value = '';
    showStatus(statusEl, `✓ 已导入并换装「${res.skin.name}」（${res.skin.shortCode}）`, 'ok');
    syncAll();
  } catch (err) {
    showStatus(statusEl, `导入失败：${String(err)}`, 'err');
  }
}

const ICON_ADJUST_SVG = `<svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="6" x2="20" y2="6"/><circle cx="9" cy="6" r="2.2" fill="currentColor"/><line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2.2" fill="currentColor"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="10" cy="18" r="2.2" fill="currentColor"/></svg>`;

const ICON_PEN_SVG = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`;

const ICON_MINUS_SVG = `<svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/></svg>`;

function renderBuiltinPresets(): void {
  const builtins = getVisibleBuiltinCats();
  builtinCountEl.textContent = String(builtins.length);
  handoverSwitchEl.setAttribute('aria-checked', settings.laoWuHandover ? 'true' : 'false');

  builtinPillsEl.innerHTML = '';
  for (const cat of builtins) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wardrobe-tile';
    if (cat.id === settings.catBreed) btn.classList.add('active');
    btn.dataset.breed = cat.id;
    const catDim: '3d' | '2d' = cat.id === 'naiwa' ? '3d' : cat.id === 'dafeiyu' ? '2d' : activeDim;
    btn.title = `${cat.name}（${catDim.toUpperCase()}）`;

    const stage = document.createElement('span');
    stage.className = 'wardrobe-tile-stage';
    fillCatThumbSlot(stage, catThumbKey(catDim, cat.id), cat);
    btn.appendChild(stage);

    const text = document.createElement('span');
    text.className = 'wardrobe-tile-label';
    text.textContent = cat.name;
    btn.appendChild(text);

    btn.addEventListener('click', async () => {
      const targetDim: '3d' | '2d' = cat.id === 'naiwa' ? '3d' : activeDim;
      if (!isTauriRuntime) {
        activeDim = targetDim;
        const savedKey = `${targetDim}:${cat.id}`;
        const savedLo = wardrobe.skinAccessories?.[savedKey];
        wardrobe = {
          ...wardrobe,
          activeAccessories: savedLo ? cloneWardrobeData(savedLo) : createEmptyLoadout(),
          activeAssetSkinId: savedLo?.customSlotMeta ? (wardrobe.skinAssetOwners?.[savedKey] ?? null) : null,
        };
        settings = { ...settings, catBreed: cat.id, renderMode: targetDim };
        syncAll();
        return;
      }
      try {
        const [nextSettings, nextWardrobe] = await invoke<[WardrobeAppSettings, WardrobeState]>(
          'apply_wardrobe_skin',
          { id: cat.id },
        );
        settings = nextSettings;
        wardrobe = nextWardrobe;
        activeDim = targetDim;
        if (settings.renderMode !== targetDim) {
          await patchSettings({ renderMode: targetDim });
          return;
        }
        syncAll();
      } catch (err) {
        console.error('Failed to switch built-in cat:', err);
      }
    });
    builtinPillsEl.appendChild(btn);
  }
}

function renderImportedPresets(): void {
  const allEntries = getAllImportedSkinEntries();
  const filteredEntries = allEntries.filter((imp) => skinMatchesDim(imp, activeDim));
  const dimLabel = activeDim === '2d' ? '2D' : '3D';
  const samplePrefix = activeDim === '2d' ? 'KC2D-' : 'KC3D-';

  importedLabelEl.textContent = `本地导入 · ${dimLabel}`;
  importedCountEl.textContent = String(filteredEntries.length);
  importedEmptyEl.textContent = `暂无 ${dimLabel} 导入猫咪，复制 ${samplePrefix} 导出码粘贴到上方即可换装~`;
  importedEmptyEl.classList.toggle('hidden', filteredEntries.length > 0);
  importedListEl.innerHTML = '';

  for (const imp of filteredEntries) {
    const isActive = settings.catBreed === imp.id;
    const tile = document.createElement('div');
    tile.className = `wardrobe-tile${isActive ? ' active' : ''}`;
    tile.setAttribute('role', 'button');
    tile.tabIndex = 0;
    tile.title = `点击换装：${imp.name}（${imp.shortCode}）`;

    const applySkin = async () => {
      if (!isTauriRuntime) {
        wardrobe = {
          ...wardrobe,
          activeAccessories: cloneWardrobeData(imp.accessories || createEmptyLoadout()),
          activeAssetSkinId:
            imp.hasCustomParts2D ||
            imp.hasCustomParts3D ||
            imp.hasSprite2D ||
            imp.hasProcedural3D ||
            imp.hasGlb3D ||
            imp.accessories?.customSlotMeta
              ? imp.id
              : null,
        };
        settings = { ...settings, catBreed: imp.id, renderMode: activeDim };
        syncAll();
        return;
      }
      try {
        const [nextSettings, nextWardrobe] = await invoke<[WardrobeAppSettings, WardrobeState]>(
          'apply_wardrobe_skin',
          { id: imp.id },
        );
        settings = nextSettings;
        wardrobe = nextWardrobe;
        syncAll();
      } catch (err) {
        console.error('Failed to apply imported skin:', err);
      }
    };
    tile.addEventListener('click', () => void applySkin());
    tile.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void applySkin();
      }
    });

    const actions = document.createElement('div');
    actions.className = 'wardrobe-tile-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'wardrobe-tile-act-btn';
    editBtn.title = '在捏猫网页中修改此预设';
    editBtn.setAttribute('aria-label', '修改');
    editBtn.innerHTML = ICON_PEN_SVG;
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void editImportedSkinInWeb(imp);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'wardrobe-tile-act-btn danger';
    delBtn.title = '删除此本地预设';
    delBtn.setAttribute('aria-label', '删除');
    delBtn.innerHTML = ICON_MINUS_SVG;
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const [nextSettings, nextWardrobe] = await invoke<[WardrobeAppSettings, WardrobeState]>(
          'delete_wardrobe_skin',
          { id: imp.id },
        );
        settings = nextSettings;
        wardrobe = nextWardrobe;
        catList = await invoke<CatSkinConfig[]>('get_cats');
        syncAll();
      } catch (err) {
        showStatus(importStatusEl, `删除失败：${String(err)}`, 'err');
      }
    });

    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    tile.appendChild(actions);

    const stage = document.createElement('span');
    stage.className = 'wardrobe-tile-stage';
    fillCatThumbSlot(stage, catThumbKey(activeDim, imp.id), imp.skin);
    tile.appendChild(stage);

    const titleLine = document.createElement('span');
    titleLine.className = 'wardrobe-tile-label';
    titleLine.textContent = imp.name;
    tile.appendChild(titleLine);

    const subLine = document.createElement('span');
    subLine.className = 'wardrobe-tile-sub';
    subLine.textContent = imp.hasSprite2D
      ? `2D 角色 · ${imp.shortCode}`
      : imp.hasProcedural3D
        ? `3D 积木 · ${imp.shortCode}`
        : imp.hasGlb3D
          ? `3D 模型 · ${imp.shortCode}`
          : imp.hasCustomParts3D
            ? `3D 贴图 · ${imp.shortCode}`
            : imp.hasCustomParts2D
              ? `2D 贴图 · ${imp.shortCode}`
              : imp.shortCode;
    tile.appendChild(subLine);

    importedListEl.appendChild(tile);
  }
}

function renderNativeAccessories(): void {
  const isNonCat = isNonCatBreedId(settings.catBreed);
  document.getElementById('wardrobe-noncat-note')?.classList.toggle('hidden', !isNonCat);
  document.getElementById('w-native-acc-head')?.classList.toggle('hidden', isNonCat);
  collarRowEl.classList.toggle('hidden', isNonCat);
  nameTagRowEl.classList.toggle('hidden', isNonCat);
  headphoneRowEl.classList.toggle('hidden', isNonCat);

  document.querySelectorAll<HTMLButtonElement>('#w-collar-row [data-collar]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.collar === (settings.collarColor || 'none'));
  });

  document.querySelectorAll<HTMLButtonElement>('#w-headphone-row [data-headphonemode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.headphonemode === (settings.headphoneMode || 'off'));
  });

  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const entry = resolveCatNameTagEntry(
    settings.catBreed || 'black',
    settings.catNameTags,
    activeCat?.name,
    activeCat?.builtin !== false,
  );
  const breedChanged = lastSyncedTagBreed !== settings.catBreed;
  lastSyncedTagBreed = settings.catBreed;
  if (!nameTagComposing && (breedChanged || document.activeElement !== nameTagInputEl)) {
    nameTagInputEl.value = entry.name;
  }
  const hasTag = nameTagInputEl.value.trim().length > 0;
  nameTagClearBtnEl.classList.toggle('hidden', !hasTag);
  nameTagMatRowEl.classList.toggle('hidden', isNonCat || !hasTag);
  document.querySelectorAll<HTMLButtonElement>('#w-nametag-mat-row [data-tagmat]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tagmat === entry.material);
  });

  if (thumbCollarEl) {
    thumbCollarEl.innerHTML = renderBuiltInCollarSvg(settings.collarColor || 'none');
  }
  if (thumbNameTagEl) {
    thumbNameTagEl.innerHTML = renderBuiltInNameTagSvg(entry.material, hasTag);
  }
  if (thumbHeadphoneEl) {
    thumbHeadphoneEl.innerHTML = renderBuiltInHeadsetSvg(settings.headphoneMode || 'off');
  }
}

function renderImportedAccessories(): void {
  const allItems = wardrobe.importedAccessories || [];
  const items = allItems.filter((item) => accessoryMatchesDim(item, activeDim));
  const dimLabel = activeDim === '2d' ? '2D' : '3D';
  accImportedLabelEl.textContent = `已导入饰品 · ${dimLabel}`;
  accCountEl.textContent = String(items.length);
  accEmptyEl.textContent = `暂无 ${dimLabel} 导入饰品，导入带有饰品的 ${dimLabel} 皮肤后会自动收录在这里，可自由叠戴、修改或删除。`;
  accEmptyEl.classList.toggle('hidden', items.length > 0);
  accClearAllBtnEl.classList.toggle('hidden', !hasAnyActivePlazaAccessory());
  accListEl.innerHTML = '';

  const breedId = settings.catBreed;
  for (const item of items) {
    const slotLocked = !isPlazaAccessorySlotSupportedForBreed(breedId, item.slot);
    const worn = !slotLocked && isAccessoryWorn(item);
    const tile = document.createElement('div');
    tile.className = `wardrobe-tile${worn ? ' active' : ''}${slotLocked ? ' is-dim-locked' : ''}`;
    tile.setAttribute('role', 'button');
    tile.tabIndex = slotLocked ? -1 : 0;
    tile.title = slotLocked
      ? breedId === 'naiwa'
        ? '奶蛙暂仅支持 3D 帽子与眼镜'
        : '当前角色暂不支持猫咪饰品，请先切换回猫咪角色'
      : worn
        ? `${item.name}（点击摘下）`
        : `${item.name}（点击佩戴）`;

    tile.addEventListener('click', () => {
      if (slotLocked) return;
      void toggleImportedAccessory(item);
    });
    tile.addEventListener('keydown', (e) => {
      if (slotLocked) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void toggleImportedAccessory(item);
      }
    });

    const slotBadge = document.createElement('span');
    slotBadge.className = 'wardrobe-tile-badge';
    slotBadge.textContent = worn ? '佩戴中' : SLOT_LABELS[item.slot] || item.slot;
    tile.appendChild(slotBadge);

    const actions = document.createElement('div');
    actions.className = 'wardrobe-tile-actions';

    if (worn) {
      const isAdjActive = adjDockOpen && selectedAdjSlot === item.slot;
      const adjBtn = document.createElement('button');
      adjBtn.type = 'button';
      adjBtn.className = `wardrobe-tile-act-btn${isAdjActive ? ' active' : ''}`;
      adjBtn.dataset.adjSlot = item.slot;
      adjBtn.title = isAdjActive ? '收起调节界面' : '调节此饰品的位置、大小与配色';
      adjBtn.setAttribute('aria-label', '调节');
      adjBtn.setAttribute('aria-pressed', isAdjActive ? 'true' : 'false');
      adjBtn.innerHTML = ICON_ADJUST_SVG;
      adjBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (adjDockOpen && selectedAdjSlot === item.slot) {
          adjDockOpen = false;
        } else {
          adjDockOpen = true;
          selectedAdjSlot = item.slot;
        }
        renderAccessoryAdjustDock();
        if (adjDockOpen) {
          adjDockEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
      actions.appendChild(adjBtn);
    }

    const accDef = !item.hasCustomImage && !item.hasCommunitySpec ? ACCESSORY_DEFAULTS[item.accessoryId] : undefined;
    const canRecolorEdit = Boolean(
      !item.hasCustomImage &&
        !item.hasCommunitySpec &&
        (item.slot === 'headTop' || item.slot === 'neck') &&
        accDef?.recolorable,
    );
    if (canRecolorEdit) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'wardrobe-tile-act-btn';
      editBtn.title = '在网页工坊编辑此饰品配色';
      editBtn.setAttribute('aria-label', '修改');
      editBtn.innerHTML = ICON_PEN_SVG;
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void editAccessoryInWeb(item);
      });
      actions.appendChild(editBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'wardrobe-tile-act-btn danger';
    delBtn.title = '删除此导入饰品';
    delBtn.setAttribute('aria-label', '删除');
    delBtn.innerHTML = ICON_MINUS_SVG;
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const idsToDelete =
          !item.sourceSkinId && !item.hasCustomImage
            ? (wardrobe.importedAccessories || [])
                .filter(
                  (a) =>
                    !a.sourceSkinId &&
                    !a.hasCustomImage &&
                    a.slot === item.slot &&
                    a.accessoryId === item.accessoryId,
                )
                .map((a) => a.id)
            : [item.id];
        if (!idsToDelete.includes(item.id)) idsToDelete.unshift(item.id);
        const prevSkins = wardrobe.importedSkins;
        for (const delId of idsToDelete) {
          wardrobe = await invoke<WardrobeState>('delete_wardrobe_accessory', { id: delId });
        }
        await invalidateChangedSkinThumbs(prevSkins, wardrobe.importedSkins);
        syncAll();
      } catch (err) {
        console.error('Failed to delete accessory:', err);
      }
    });

    actions.appendChild(delBtn);
    tile.appendChild(actions);

    const stage = document.createElement('span');
    stage.className = 'wardrobe-tile-stage';
    if (item.hasCustomImage) {
      const key = accCustomThumbKey(item);
      stage.dataset.thumbKey = key;
      const cached = thumbMemCache.get(key);
      if (cached) {
        const img = document.createElement('img');
        img.className = 'wardrobe-thumb-img';
        img.src = cached;
        img.alt = item.name;
        img.draggable = false;
        stage.appendChild(img);
      } else {
        stage.innerHTML = `<span class="wardrobe-thumb-svg">${renderPlazaAccessorySvg(item.slot === 'headset' ? 'headset' : 'fish-clip', '#d4f044', '#52f7d4')}</span>`;
      }
    } else if (activeDim === '3d' || item.hasCommunitySpec) {
      const key = acc3DThumbKey(item);
      stage.dataset.thumbKey = key;
      const cached = thumbMemCache.get(key);
      if (cached) {
        const img = document.createElement('img');
        img.className = 'wardrobe-thumb-img';
        img.src = cached;
        img.alt = item.name;
        img.draggable = false;
        stage.appendChild(img);
      } else {
        stage.innerHTML = `<span class="wardrobe-thumb-svg">${renderPlazaAccessorySvg(item.accessoryId, item.color, item.accent)}</span>`;
      }
    } else {
      stage.innerHTML = `<span class="wardrobe-thumb-svg">${renderPlazaAccessorySvg(item.accessoryId, item.color, item.accent)}</span>`;
    }
    tile.appendChild(stage);

    const titleLine = document.createElement('span');
    titleLine.className = 'wardrobe-tile-label';
    titleLine.textContent = item.name;
    tile.appendChild(titleLine);

    accListEl.appendChild(tile);
  }

  renderAccessoryAdjustDock();
}

interface WornSlotMeta {
  slot: AccessoryTabSlot;
  name: string;
  builtInId: string | null;
  isCustom: boolean;
}

function getWornAdjustableSlots(): WornSlotMeta[] {
  const active = wardrobe.activeAccessories || createEmptyLoadout();
  const list: WornSlotMeta[] = [];
  for (const slot of SLOT_ORDER) {
    const custom = active.customSlotMeta?.[slot];
    if (custom) {
      list.push({ slot, name: `${custom.name}（自上传）`, builtInId: null, isCustom: true });
      continue;
    }
    if (slot !== 'headset') {
      const comm = active.communitySlotMeta?.[slot];
      if (comm) {
        list.push({ slot, name: `${comm.name}（社区饰品）`, builtInId: null, isCustom: true });
        continue;
      }
    }
    if (slot === 'headset') {
      if (active.headset || settings.headphoneMode === 'on') {
        list.push({ slot: 'headset', name: '电竞耳机', builtInId: 'headset', isCustom: false });
      }
      continue;
    }
    const id = active[slot];
    if (id) {
      const meta = ACCESSORY_DEFAULTS[id];
      list.push({ slot, name: meta?.name || id, builtInId: id, isCustom: false });
    }
  }
  return list;
}

function formatSignedVal(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  if (Math.abs(rounded) < 0.005) return '0.00';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}`;
}

function syncAdjSliderReadouts(x: number, y: number, scale: number): void {
  adjXEl.value = String(x);
  adjYEl.value = String(y);
  adjScaleEl.value = String(scale);
  adjXValEl.textContent = formatSignedVal(x);
  adjYValEl.textContent = formatSignedVal(y);
  adjScaleValEl.textContent = `${Math.round(scale * 100)}%`;
}

function syncAdjButtonStates(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-adj-slot]').forEach((btn) => {
    const isActive = adjDockOpen && btn.dataset.adjSlot === selectedAdjSlot;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    btn.title = isActive ? '收起调节界面' : '调节此饰品的位置、大小与配色';
  });
}

function renderAccessoryAdjustDock(): void {
  const wornSlots = getWornAdjustableSlots();
  if (wornSlots.length === 0 || !adjDockOpen) {
    if (wornSlots.length === 0) {
      adjDockOpen = false;
      selectedAdjSlot = null;
    }
    adjDockEl.classList.add('hidden');
    syncAdjButtonStates();
    return;
  }
  adjDockEl.classList.remove('hidden');

  if (!selectedAdjSlot || !wornSlots.some((w) => w.slot === selectedAdjSlot)) {
    selectedAdjSlot = wornSlots[0].slot;
  }
  syncAdjButtonStates();
  const activeMeta = wornSlots.find((w) => w.slot === selectedAdjSlot) ?? wornSlots[0];
  adjNameEl.textContent = activeMeta.name;

  // Slot switch pills when 2+ slots are worn simultaneously
  adjSlotPillsEl.classList.toggle('hidden', wornSlots.length < 2);
  adjSlotPillsEl.innerHTML = '';
  if (wornSlots.length >= 2) {
    for (const w of wornSlots) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `wardrobe-adj-slot-pill${w.slot === activeMeta.slot ? ' active' : ''}`;
      pill.textContent = `${SLOT_ICONS[w.slot]} ${SLOT_LABELS[w.slot]}`;
      pill.addEventListener('click', () => {
        selectedAdjSlot = w.slot;
        renderAccessoryAdjustDock();
      });
      adjSlotPillsEl.appendChild(pill);
    }
  }

  const active = wardrobe.activeAccessories || createEmptyLoadout();
  const def = activeMeta.builtInId ? ACCESSORY_DEFAULTS[activeMeta.builtInId] : undefined;
  const canRecolor =
    !activeMeta.isCustom &&
    (activeMeta.slot === 'headTop' || activeMeta.slot === 'neck') &&
    Boolean(def?.recolorable);
  adjColorRowEl.classList.toggle('hidden', !canRecolor);
  if (canRecolor && def) {
    if (activeMeta.slot === 'headTop') {
      adjPrimaryColorEl.value = active.headTopColor || def.defaultColor;
      adjAccentColorEl.value = active.headTopAccent || def.defaultAccent;
    } else {
      adjPrimaryColorEl.value = active.neckColor || def.defaultColor;
      adjAccentColorEl.value = active.neckAccent || def.defaultAccent;
    }
  }

  if (!adjDragging) {
    const tf = active.transforms?.[activeMeta.slot] || { x: 0, y: 0, scale: 1 };
    const x = Number.isFinite(tf.x) ? Math.max(-1, Math.min(1, tf.x)) : 0;
    const y = Number.isFinite(tf.y) ? Math.max(-1, Math.min(1, tf.y)) : 0;
    const scale = Number.isFinite(tf.scale) ? Math.max(0.5, Math.min(1.8, tf.scale)) : 1;
    syncAdjSliderReadouts(x, y, scale);
  }
}

function commitAdjustedAccessories(immediate: boolean): void {
  const flush = () => {
    adjCommitTimer = null;
    if (!isTauriRuntime) return;
    const cur = cloneWardrobeData(wardrobe.activeAccessories || createEmptyLoadout());
    void invoke<WardrobeState>('set_active_wardrobe_accessories', {
      accessories: cur,
      assetSkinId: wardrobe.activeAssetSkinId ?? null,
      persistToSkin: true,
    })
      .then((updated) => {
        wardrobe = updated;
        if (!adjDragging) renderAccessoryAdjustDock();
        if (immediate) {
          const isImported = wardrobe.importedSkins.some((s) => s.id === settings.catBreed);
          if (isImported) {
            void invalidateCatThumb(activeDim, settings.catBreed).then(() => ensureThumbsForCurrentView());
          } else {
            void ensureThumbsForCurrentView();
          }
        }
      })
      .catch((err) => {
        console.error('Failed to sync adjusted accessories:', err);
      });
  };
  if (immediate) {
    if (adjCommitTimer !== null) {
      window.clearTimeout(adjCommitTimer);
      adjCommitTimer = null;
    }
    flush();
  } else if (adjCommitTimer === null) {
    adjCommitTimer = window.setTimeout(flush, 40);
  }
}

function syncAll(): void {
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  headerEl.textContent = activeCat ? `🎀 换装 · ${activeCat.name}` : '🎀 换装衣橱';

  const builtinCount = getVisibleBuiltinCats().length;
  const allImportedSkins = getAllImportedSkinEntries();
  const imported3dSkins = allImportedSkins.filter((s) => skinMatchesDim(s, '3d')).length;
  const imported2dSkins = allImportedSkins.filter((s) => skinMatchesDim(s, '2d')).length;
  const activeDimSkins = activeDim === '2d' ? imported2dSkins : imported3dSkins;

  const allImportedAcc = wardrobe.importedAccessories || [];
  const imported3dAcc = allImportedAcc.filter((a) => accessoryMatchesDim(a, '3d')).length;
  const imported2dAcc = allImportedAcc.filter((a) => accessoryMatchesDim(a, '2d')).length;
  const activeDimAcc = activeDim === '2d' ? imported2dAcc : imported3dAcc;

  tabPresetsCountEl.textContent = String(builtinCount + activeDimSkins);
  tabAccCountEl.textContent = String(3 + activeDimAcc);

  presetsTotalCountEl.textContent = String(builtinCount + activeDimSkins);
  accTotalCountEl.textContent = String(3 + activeDimAcc);

  syncDimToggleButtons();
  renderBuiltinPresets();
  renderImportedPresets();
  renderNativeAccessories();
  renderImportedAccessories();
  void ensureThumbsForCurrentView();
}

function commitNameTag(immediate: boolean): void {
  const hasVal = nameTagInputEl.value.trim().length > 0;
  nameTagClearBtnEl.classList.toggle('hidden', !hasVal);
  nameTagMatRowEl.classList.toggle('hidden', isNonCatBreedId(settings.catBreed) || !hasVal);

  if (nameTagDebounceTimer !== null) {
    window.clearTimeout(nameTagDebounceTimer);
    nameTagDebounceTimer = null;
  }

  const flush = () => {
    nameTagDebounceTimer = null;
    const curId = (settings.catBreed || 'black').trim();
    if (isNonCatBreedId(curId)) return;
    const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
    const curEntry = resolveCatNameTagEntry(
      curId,
      settings.catNameTags,
      activeCat?.name,
      activeCat?.builtin !== false,
    );
    const clean = sanitizeTagName(nameTagInputEl.value);
    if (clean === curEntry.name) return;
    const nextMap: CatNameTagMap = { ...(settings.catNameTags || {}) };
    nextMap[curId] = { name: clean, material: curEntry.material };
    const nextCollar =
      clean.length > 0 && settings.collarColor === 'none' ? 'red' : settings.collarColor;
    void patchSettings({ catNameTags: nextMap, collarColor: nextCollar });
  };

  if (immediate) flush();
  else nameTagDebounceTimer = window.setTimeout(flush, 180);
}

const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function refreshFromBackend(): Promise<void> {
  if (!isTauriRuntime) {
    syncAll();
    return;
  }
  try {
    const [s, cats, w] = await Promise.all([
      invoke<WardrobeAppSettings>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<WardrobeState>('get_wardrobe_state'),
    ]);
    settings = s;
    catList = cats;
    wardrobe = w;
    activeDim = resolveEffectiveDim(s.renderMode);
    syncAll();
  } catch (err) {
    console.error('Wardrobe bootstrap error:', err);
    syncAll();
  }
}

function bindEvents(): void {
  document.getElementById('btn-close-wardrobe')?.addEventListener('click', closeWardrobe);
  document.getElementById('btn-wardrobe-open-plaza')?.addEventListener('click', () => {
    void invoke('open_plaza_url', { url: normalizePlazaBaseUrl(wardrobe.plazaBaseUrl) });
  });
  document.getElementById('btn-go-studio')?.addEventListener('click', () => {
    void invoke('open_plaza_url', { url: normalizePlazaBaseUrl(wardrobe.plazaBaseUrl) });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-wtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.wtab === 'accessories' ? 'accessories' : 'presets';
      setActiveTab(tab);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-wdim]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dim = btn.dataset.wdim === '2d' ? '2d' : '3d';
      setActiveDim(dim, true);
    });
  });

  btnImportEl.addEventListener('click', () => void handleImportCode(codeInputEl, importStatusEl));
  codeInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void handleImportCode(codeInputEl, importStatusEl);
    }
  });

  document.getElementById('btn-add-preset-focus')?.addEventListener('click', () => {
    codeInputEl.focus();
    codeInputEl.select();
  });

  handoverSwitchEl.addEventListener('click', () => {
    void patchSettings({ laoWuHandover: !settings.laoWuHandover });
  });

  // Built-in client accessories: collar, fish name tag, headphones
  document.querySelectorAll<HTMLButtonElement>('#w-collar-row [data-collar]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const col = btn.dataset.collar as WardrobeAppSettings['collarColor'];
      if (col) void patchSettings({ collarColor: col });
    });
  });

  nameTagInputEl.addEventListener('compositionstart', () => {
    nameTagComposing = true;
  });
  nameTagInputEl.addEventListener('compositionend', () => {
    nameTagComposing = false;
    commitNameTag(false);
  });
  nameTagInputEl.addEventListener('input', () => {
    if (!nameTagComposing) commitNameTag(false);
  });
  nameTagInputEl.addEventListener('blur', () => {
    nameTagComposing = false;
    commitNameTag(true);
  });
  nameTagInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      commitNameTag(true);
      nameTagInputEl.blur();
    }
  });
  nameTagClearBtnEl.addEventListener('click', () => {
    nameTagInputEl.value = '';
    commitNameTag(true);
  });

  document.querySelectorAll<HTMLButtonElement>('#w-nametag-mat-row [data-tagmat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mat = btn.dataset.tagmat;
      if (!mat || !isNameTagMaterial(mat)) return;
      const curId = (settings.catBreed || 'black').trim();
      const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
      const curEntry = resolveCatNameTagEntry(
        curId,
        settings.catNameTags,
        activeCat?.name,
        activeCat?.builtin !== false,
      );
      const nextMap: CatNameTagMap = { ...(settings.catNameTags || {}) };
      nextMap[curId] = { name: curEntry.name, material: mat as NameTagMaterial };
      void patchSettings({ catNameTags: nextMap });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('#w-headphone-row [data-headphonemode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.headphonemode as WardrobeAppSettings['headphoneMode'];
      if (mode) void patchSettings({ headphoneMode: mode });
    });
  });

  accClearAllBtnEl.addEventListener('click', () => void clearAllPlazaAccessories());

  // Live Accessory Adjust Dock bindings (X / Y / Scale / Recolor + reset)
  const applyAdjSliders = (immediate: boolean) => {
    if (!selectedAdjSlot) return;
    const x = parseFloat(adjXEl.value || '0');
    const y = parseFloat(adjYEl.value || '0');
    const scale = parseFloat(adjScaleEl.value || '1');
    syncAdjSliderReadouts(x, y, scale);
    if (!wardrobe.activeAccessories) wardrobe.activeAccessories = createEmptyLoadout();
    if (!wardrobe.activeAccessories.transforms) wardrobe.activeAccessories.transforms = {};
    wardrobe.activeAccessories.transforms[selectedAdjSlot] = { x, y, scale };
    commitAdjustedAccessories(immediate);
  };
  for (const slider of [adjXEl, adjYEl, adjScaleEl]) {
    slider.addEventListener('pointerdown', () => {
      adjDragging = true;
    });
    slider.addEventListener('input', () => {
      adjDragging = true;
      applyAdjSliders(false);
    });
    slider.addEventListener('change', () => {
      adjDragging = false;
      applyAdjSliders(true);
    });
  }
  window.addEventListener('pointerup', () => {
    if (adjDragging) {
      adjDragging = false;
      commitAdjustedAccessories(true);
    }
  });

  adjResetTfBtnEl.addEventListener('click', () => {
    if (!selectedAdjSlot) return;
    if (!wardrobe.activeAccessories) wardrobe.activeAccessories = createEmptyLoadout();
    if (!wardrobe.activeAccessories.transforms) wardrobe.activeAccessories.transforms = {};
    wardrobe.activeAccessories.transforms[selectedAdjSlot] = { x: 0, y: 0, scale: 1 };
    syncAdjSliderReadouts(0, 0, 1);
    commitAdjustedAccessories(true);
  });

  // Protect native Windows color picker dialog from triggering floating-window blur-hide
  const keepOpenForColorPicker = () => {
    if (isTauriRuntime) void invoke('set_wardrobe_keep_open', { keep: true }).catch(() => {});
  };
  const releaseColorPickerKeepOpen = () => {
    if (isTauriRuntime) void invoke('set_wardrobe_keep_open', { keep: false }).catch(() => {});
  };
  for (const picker of [adjPrimaryColorEl, adjAccentColorEl]) {
    picker.addEventListener('pointerdown', keepOpenForColorPicker);
    picker.addEventListener('click', keepOpenForColorPicker);
    picker.addEventListener('change', releaseColorPickerKeepOpen);
  }
  adjPrimaryColorEl.addEventListener('input', () => {
    if (!selectedAdjSlot) return;
    if (!wardrobe.activeAccessories) wardrobe.activeAccessories = createEmptyLoadout();
    if (selectedAdjSlot === 'headTop') wardrobe.activeAccessories.headTopColor = adjPrimaryColorEl.value;
    else if (selectedAdjSlot === 'neck') wardrobe.activeAccessories.neckColor = adjPrimaryColorEl.value;
    commitAdjustedAccessories(false);
  });
  adjAccentColorEl.addEventListener('input', () => {
    if (!selectedAdjSlot) return;
    if (!wardrobe.activeAccessories) wardrobe.activeAccessories = createEmptyLoadout();
    if (selectedAdjSlot === 'headTop') wardrobe.activeAccessories.headTopAccent = adjAccentColorEl.value;
    else if (selectedAdjSlot === 'neck') wardrobe.activeAccessories.neckAccent = adjAccentColorEl.value;
    commitAdjustedAccessories(false);
  });
  adjResetColorBtnEl.addEventListener('click', () => {
    if (!selectedAdjSlot) return;
    const active = wardrobe.activeAccessories || createEmptyLoadout();
    const id = selectedAdjSlot === 'headTop' ? active.headTop : selectedAdjSlot === 'neck' ? active.neck : null;
    const def = id ? ACCESSORY_DEFAULTS[id] : undefined;
    if (!def) return;
    if (selectedAdjSlot === 'headTop') {
      active.headTopColor = def.defaultColor;
      active.headTopAccent = def.defaultAccent;
    } else if (selectedAdjSlot === 'neck') {
      active.neckColor = def.defaultColor;
      active.neckAccent = def.defaultAccent;
    }
    adjPrimaryColorEl.value = def.defaultColor;
    adjAccentColorEl.value = def.defaultAccent;
    wardrobe.activeAccessories = active;
    commitAdjustedAccessories(true);
  });
  document.getElementById('btn-acc-add-toggle')?.addEventListener('click', () => {
    accImportDrawerEl.classList.toggle('hidden');
    if (!accImportDrawerEl.classList.contains('hidden')) {
      accCodeInputEl.focus();
    }
  });
  btnAccImportEl.addEventListener('click', () => void handleImportCode(accCodeInputEl, accStatusEl));
  accCodeInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void handleImportCode(accCodeInputEl, accStatusEl);
    }
  });

  window.addEventListener('contextmenu', (e) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'input[type="text"], input[type="search"], input[type="url"], input:not([type]), textarea, [contenteditable="true"]',
      )
    ) {
      return;
    }
    e.preventDefault();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing) {
      closeWardrobe();
    }
  });
}

async function init(): Promise<void> {
  bindEvents();
  if (isTauriRuntime) {
    isWin7UlwMode = await invoke<boolean>('is_win7_ulw_mode').catch(() => false);
    if (isWin7UlwMode) {
      activeDim = '2d';
      document.documentElement.classList.add('win7-ulw-mode');
    }
  }
  await refreshFromBackend();
  setActiveTab(activeTab);

  if (!isTauriRuntime) return;

  await listen<WardrobeAppSettings>('kuro-settings', (ev) => {
    settings = ev.payload;
    activeDim = resolveEffectiveDim(settings.renderMode);
    syncAll();
  });
  await listen<CatSkinConfig[]>('kuro-cats', (ev) => {
    catList = ev.payload;
    syncAll();
  });
  await listen<WardrobeState>('kuro-wardrobe', async (ev) => {
    const prevSkins = wardrobe.importedSkins;
    wardrobe = ev.payload;
    await invalidateChangedSkinThumbs(prevSkins, wardrobe.importedSkins);
    syncAll();
  });
  await listen('kuro-wardrobe-opened', () => {
    void refreshFromBackend();
  });
}

void init();
