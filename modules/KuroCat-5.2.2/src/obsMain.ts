import type { PadPoint } from './trackpad';
import {
  DEFAULT_TAIL_KEY_IDS,
  KuroCatEngine,
  type KeyboardOrientation,
  type TailKeyMode,
} from './catEngine';
import { catAudio } from './audio';
import {
  AgentCompanionController,
  computeAgentBubbleAnchor,
  type AgentBubbleHeadwearTier,
  type AgentCompanionEvent,
} from './agentCompanion';
import { applyPetInteraction, type PetInteractionEvent } from './petInteraction';
import {
  DEFAULT_BUILTIN_CATS,
  isNonCatBreedId,
  isPlazaAccessorySlotSupportedForBreed,
  supportsAnyPlazaAccessories,
  type CatSkinConfig,
} from './catSkins';
import {
  buildNameTagConfigForCat,
  isNameTagMaterial,
  sanitizeTagName,
  type CatNameTagConfig,
  type CatNameTagMap,
  type NameTagMaterial,
} from './catNameTag';
import { isKeyboardLayoutId, normalizeKeyboardLayout, type KeyboardLayoutId } from './keyboardLayout';
import { onLocaleLoaded, setActiveLocale } from './i18n';
import type { CollarColorId, KuroCatEngine3D } from './catEngine3d';
import type { GamepadInputState } from './keyboard3d';
import type { AccessoryStage3D } from './wardrobeAccessories';
import type { CustomParts3DStage } from './wardrobeParts3d';
import {
  drawCustomParts2D,
  drawHeterochromiaEyeOverlay2D,
  hasAnyCustomParts2D,
} from './wardrobeParts2d';
import {
  createEmptyLoadout,
  type AccessoryLoadout,
  type AccessoryPackageSpec,
  type AccessorySlot,
  type AccessoryTabSlot,
  type CommunitySlotAccessory,
  type CustomCatParts2D,
  type CustomSlotAccessory,
  type Sprite2DSpec,
  type WardrobeSkinAssets,
  type WardrobeState,
} from './wardrobeTypes';
import type { PlazaCharacter3DInput } from './plazaCharacter3d';
import {
  KNITTING_STORAGE_KEY,
  KNITTING_TARGET_SECONDS,
  loadKnittingPersisted,
  mergeKnittingPersisted,
  type KnittingPersistedState,
} from './knittingState';
import {
  DEFAULT_OBS_EYE_ANCHOR,
  mapScreenCursorToAnchoredRel,
  normalizeObsEyeAnchor,
  obsEyeAnchorCoords,
  parseObsEyeAnchor,
  type ObsEyeAnchor,
} from './obsEyeAnchor';

type ObsRenderMode = '2d' | '3d';
type ObsHeadphoneMode = 'auto' | 'on' | 'off';
type LiveChromaColor = 'blue' | 'green' | 'magenta';

const CHROMA_HEX_MAP: Record<LiveChromaColor, string> = {
  blue: '#0047ff',
  green: '#00b140',
  magenta: '#ff00ff',
};

function parseChromaColor(raw: string | null | undefined): LiveChromaColor | null {
  const norm = raw?.trim().toLowerCase();
  if (norm === 'blue' || norm === 'green' || norm === 'magenta') {
    return norm;
  }
  return null;
}

interface ObsAppSettings {
  scale?: number;
  showKeyBubbles?: boolean;
  catBreed?: string;
  laoWuHandover?: boolean;
  keyboardLayout?: KeyboardLayoutId;
  trackpadEnabled?: boolean;
  whiteKeyboard?: boolean;
  keyboardOrientation?: KeyboardOrientation;
  tailKeyMode?: TailKeyMode;
  tailKeyIds?: string[];
  renderMode?: ObsRenderMode;
  collarColor?: CollarColorId;
  catNameTags?: CatNameTagMap;
  headphoneMode?: ObsHeadphoneMode;
  tabletMode?: 'auto' | 'mouse' | 'tablet';
  gamepadMode?: 'auto' | 'off' | 'on';
  obsEyeAnchor?: ObsEyeAnchor;
  liveChromaColor?: LiveChromaColor;
  language?: string;
}

type InputEvent =
  | { kind: 'keyDown'; vk: number; scan: number; repeat: boolean }
  | { kind: 'keyUp'; vk: number; scan: number }
  | { kind: 'trackpad'; points: PadPoint[] }
  | { kind: 'mouseDown'; button: string; point?: PadPoint }
  | { kind: 'mouseUp'; button: string }
  | { kind: 'mouseWheel'; delta: number }
  | { kind: 'mouseMove'; x: number; y: number; nx: number; ny: number }
  | { kind: 'privacyTyping' };

interface ObsStateSnapshot {
  settings?: ObsAppSettings;
  wardrobe?: WardrobeState;
  resolvedLocale?: string;
  cats?: CatSkinConfig[];
  privacy?: boolean;
  gameActive?: boolean;
  tabletActive?: boolean;
  gamepadActive?: boolean;
}

const canvas = document.getElementById('obs-canvas') as HTMLCanvasElement;
const canvas3d = document.getElementById('obs-canvas-3d') as HTMLCanvasElement;
const liveToolbarEl = document.getElementById('live-toolbar') as HTMLDivElement | null;
const liveCloseBtnEl = document.getElementById('live-close-btn') as HTMLButtonElement | null;
const liveSwatchButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('#live-toolbar [data-chroma]'),
);
const agentBubbleEl = document.getElementById('agent-bubble') as HTMLDivElement | null;
const engine = new KuroCatEngine(canvas);

let engine3d: KuroCatEngine3D | null = null;
let loading3d: Promise<void> | null = null;
let lastPadPoints: readonly PadPoint[] = [];
let active3d = false;
let webglBlocked = false;
let privacyActive = false;
let gameActive = false;
let gpuEcoActive = false;
let tabletActive = false;
let gamepadActive = false;
let appliedObsCatId: string | null = null;
let appliedObsCatSkin: CatSkinConfig | null = null;
let lastObsAgentMouseInputAt = 0;
let obsKnittingState: KnittingPersistedState = loadKnittingPersisted();
const obsKnittingChannel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('kurocat-knitting-v1') : null;

// Wardrobe state (imported Plaza skins, 2D/3D custom parts, open characters & community KCA-XXXXXX accessories)
let wardrobeState: WardrobeState = {
  plazaBaseUrl: 'https://kurocat.org/skins',
  activeAccessories: createEmptyLoadout(),
  activeAssetSkinId: null,
  importedSkins: [],
  importedAccessories: [],
};
const wardrobeAssetsCache = new Map<string, WardrobeSkinAssets>();
const wardrobeSkinTimestamps = new Map<string, number>();
const wardrobeAssetsPending = new Set<string>();
const wardrobeCommunityAccCache = new Map<string, AccessoryPackageSpec | null>();
const wardrobeCommunityAccTimestamps = new Map<string, number>();
const wardrobeCommunityAccPending = new Set<string>();
let wardrobeAcc3d: AccessoryStage3D | null = null;
let wardrobeParts3d: CustomParts3DStage | null = null;
let wardrobeAccMod: typeof import('./wardrobeAccessories') | null = null;
let wardrobeAccModPromise: Promise<typeof import('./wardrobeAccessories')> | null = null;
let wardrobe2dPhase = 0;
let wardrobe2dLastTs = performance.now();

function getObsSessionToken(): string {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="kuro-obs-token"]')
      ?.content?.trim() ?? ''
  );
}

function getActiveObsBreedId(): string {
  return overrideBreed || currentSettings.catBreed || 'black';
}

function loadWardrobeAccModule(): Promise<typeof import('./wardrobeAccessories')> {
  if (wardrobeAccMod) return Promise.resolve(wardrobeAccMod);
  if (!wardrobeAccModPromise) {
    wardrobeAccModPromise = import('./wardrobeAccessories').then((m) => {
      wardrobeAccMod = m;
      return m;
    });
  }
  return wardrobeAccModPromise;
}

function getEffectiveObsWardrobeLoadout(breedId: string): AccessoryLoadout {
  const base: AccessoryLoadout = {
    ...createEmptyLoadout(),
    ...(wardrobeState.activeAccessories || {}),
  };
  const assetOwnerId = wardrobeState.activeAssetSkinId || breedId;
  const cachedAssets = assetOwnerId ? wardrobeAssetsCache.get(assetOwnerId) : undefined;
  if (cachedAssets?.customSlotAccessories && base.customSlotMeta) {
    const activeSlots: Partial<Record<AccessoryTabSlot, CustomSlotAccessory | null>> = {};
    for (const slot of Object.keys(base.customSlotMeta) as AccessoryTabSlot[]) {
      const entry = cachedAssets.customSlotAccessories[slot];
      if (entry?.dataUrl) activeSlots[slot] = entry;
    }
    if (Object.keys(activeSlots).length > 0) {
      base.customSlotAccessories = activeSlots;
    }
  }
  if (cachedAssets?.customSticker?.dataUrl) {
    base.customSticker = cachedAssets.customSticker;
  }
  if (base.communitySlotMeta) {
    const activeCommunity: Partial<Record<AccessorySlot, CommunitySlotAccessory | null>> = {};
    for (const slot of ['headTop', 'face', 'neck'] as const) {
      const meta = base.communitySlotMeta[slot];
      if (!meta?.id) continue;
      const spec = wardrobeCommunityAccCache.get(meta.id);
      if (spec) {
        activeCommunity[slot] = {
          id: meta.id,
          shortCode: meta.shortCode,
          name: meta.name,
          spec,
        };
      }
    }
    if (Object.keys(activeCommunity).length > 0) {
      base.communitySlotAccessories = activeCommunity;
    }
  }
  return base;
}

function hasPlazaHeadTop(lo: AccessoryLoadout): boolean {
  return Boolean(
    lo.headTop ||
      lo.customSlotAccessories?.headTop?.dataUrl ||
      lo.customSlotMeta?.headTop ||
      lo.communitySlotAccessories?.headTop?.spec ||
      lo.communitySlotMeta?.headTop,
  );
}

function getRenderObsWardrobeLoadout(breedId: string): AccessoryLoadout {
  const lo = getEffectiveObsWardrobeLoadout(breedId);
  if (
    !isPlazaAccessorySlotSupportedForBreed(breedId, 'headTop') ||
    !isObsSantaHatActive() ||
    !hasPlazaHeadTop(lo)
  ) {
    return lo;
  }
  const next: AccessoryLoadout = { ...lo, headTop: null };
  if (lo.customSlotAccessories?.headTop) {
    const restSlots = { ...lo.customSlotAccessories };
    delete restSlots.headTop;
    next.customSlotAccessories = restSlots;
  }
  if (lo.communitySlotAccessories?.headTop) {
    const restCommunity = { ...lo.communitySlotAccessories };
    delete restCommunity.headTop;
    next.communitySlotAccessories = restCommunity;
  }
  if (lo.communitySlotMeta?.headTop) {
    const restMeta = { ...lo.communitySlotMeta };
    delete restMeta.headTop;
    next.communitySlotMeta = Object.keys(restMeta).length > 0 ? restMeta : undefined;
  }
  return next;
}

function filterObsWardrobeLoadoutForBreed(
  breedId: string | null | undefined,
  lo: AccessoryLoadout,
): AccessoryLoadout {
  if (!supportsAnyPlazaAccessories(breedId)) return createEmptyLoadout();
  if (!isNonCatBreedId(breedId)) return lo;

  const allowHead = isPlazaAccessorySlotSupportedForBreed(breedId, 'headTop');
  const allowFace = isPlazaAccessorySlotSupportedForBreed(breedId, 'face');
  const allowNeck = isPlazaAccessorySlotSupportedForBreed(breedId, 'neck');
  const allowHeadset = isPlazaAccessorySlotSupportedForBreed(breedId, 'headset');

  const next: AccessoryLoadout = {
    headTop: allowHead ? lo.headTop : null,
    headTopColor: allowHead ? lo.headTopColor : undefined,
    headTopAccent: allowHead ? lo.headTopAccent : undefined,
    face: allowFace ? lo.face : null,
    neck: allowNeck ? lo.neck : null,
    neckColor: allowNeck ? lo.neckColor : undefined,
    neckAccent: allowNeck ? lo.neckAccent : undefined,
    headset: allowHeadset ? lo.headset : false,
  };

  if (lo.customSlotAccessories) {
    const filteredSlots: Partial<Record<AccessoryTabSlot, CustomSlotAccessory | null>> = {};
    for (const slot of Object.keys(lo.customSlotAccessories) as AccessoryTabSlot[]) {
      if (isPlazaAccessorySlotSupportedForBreed(breedId, slot)) {
        filteredSlots[slot] = lo.customSlotAccessories[slot];
      }
    }
    if (Object.keys(filteredSlots).length > 0) next.customSlotAccessories = filteredSlots;
  }

  if (lo.customSlotMeta) {
    const filteredMeta: NonNullable<AccessoryLoadout['customSlotMeta']> = {};
    for (const slot of Object.keys(lo.customSlotMeta) as AccessoryTabSlot[]) {
      if (isPlazaAccessorySlotSupportedForBreed(breedId, slot)) {
        filteredMeta[slot] = lo.customSlotMeta[slot];
      }
    }
    if (Object.keys(filteredMeta).length > 0) next.customSlotMeta = filteredMeta;
  }

  if (lo.communitySlotAccessories) {
    const filteredCommunity: Partial<Record<AccessorySlot, CommunitySlotAccessory | null>> = {};
    for (const slot of ['headTop', 'face', 'neck'] as const) {
      if (lo.communitySlotAccessories[slot] && isPlazaAccessorySlotSupportedForBreed(breedId, slot)) {
        filteredCommunity[slot] = lo.communitySlotAccessories[slot];
      }
    }
    if (Object.keys(filteredCommunity).length > 0) next.communitySlotAccessories = filteredCommunity;
  }

  if (lo.communitySlotMeta) {
    const filteredCMeta: NonNullable<AccessoryLoadout['communitySlotMeta']> = {};
    for (const slot of ['headTop', 'face', 'neck'] as const) {
      if (lo.communitySlotMeta[slot] && isPlazaAccessorySlotSupportedForBreed(breedId, slot)) {
        filteredCMeta[slot] = lo.communitySlotMeta[slot];
      }
    }
    if (Object.keys(filteredCMeta).length > 0) next.communitySlotMeta = filteredCMeta;
  }

  if (lo.transforms) {
    const filteredTf: NonNullable<AccessoryLoadout['transforms']> = {};
    for (const slot of Object.keys(lo.transforms) as AccessoryTabSlot[]) {
      if (isPlazaAccessorySlotSupportedForBreed(breedId, slot)) {
        filteredTf[slot] = lo.transforms[slot];
      }
    }
    if (Object.keys(filteredTf).length > 0) next.transforms = filteredTf;
  }

  return next;
}

function hasAnyActiveObsWardrobeAccessory(lo: AccessoryLoadout): boolean {
  const hasCustomSlot = Boolean(
    lo.customSlotAccessories && Object.values(lo.customSlotAccessories).some((x) => Boolean(x?.dataUrl)),
  );
  const hasCommunitySlot = Boolean(
    (lo.communitySlotAccessories && Object.values(lo.communitySlotAccessories).some((x) => Boolean(x?.spec))) ||
      (lo.communitySlotMeta && Object.keys(lo.communitySlotMeta).length > 0),
  );
  return Boolean(lo.headTop || lo.face || lo.neck || hasCustomSlot || hasCommunitySlot || lo.customSticker?.dataUrl);
}

function isObsOpenCharacter(id?: string | null): boolean {
  const targetId = id || getActiveObsBreedId();
  const entry = (wardrobeState.importedSkins || []).find((s) => s.id === targetId);
  if (!entry) return false;
  return Boolean(
    entry.hasSprite2D ||
      entry.hasProcedural3D ||
      entry.hasGlb3D ||
      entry.characterKind === 'sprite_2d' ||
      entry.characterKind === 'procedural_3d' ||
      entry.characterKind === 'glb_3d',
  );
}

function getActiveObsCustomParts2D(breedId: string): CustomCatParts2D | null {
  const entry = (wardrobeState.importedSkins || []).find((s) => s.id === breedId);
  if (!entry?.hasCustomParts2D) return null;
  const cached = wardrobeAssetsCache.get(breedId);
  if (!cached?.customParts2D || !hasAnyCustomParts2D(cached.customParts2D)) return null;
  return cached.customParts2D;
}

function getActiveObsCustomParts3D(breedId: string): CustomCatParts2D | null {
  const entry = (wardrobeState.importedSkins || []).find((s) => s.id === breedId);
  if (!entry?.hasCustomParts3D) return null;
  const cached = wardrobeAssetsCache.get(breedId);
  if (!cached?.customParts3D || !hasAnyCustomParts2D(cached.customParts3D)) return null;
  return cached.customParts3D;
}

function getActiveObsPlazaSprite2D(breedId: string): Sprite2DSpec | null {
  const entry = (wardrobeState.importedSkins || []).find((s) => s.id === breedId);
  if (!entry?.hasSprite2D && entry?.characterKind !== 'sprite_2d') return null;
  const cached = wardrobeAssetsCache.get(breedId);
  if (!cached?.sprite2d || !cached.sprite2d.layers || Object.keys(cached.sprite2d.layers).length === 0) {
    return null;
  }
  return cached.sprite2d;
}

function getActiveObsPlaza3DCharacter(breedId: string): PlazaCharacter3DInput | null {
  const entry = (wardrobeState.importedSkins || []).find((s) => s.id === breedId);
  if (!entry) return null;
  const cached = wardrobeAssetsCache.get(breedId);
  if (
    (entry.hasProcedural3D || entry.characterKind === 'procedural_3d') &&
    cached?.procedural3d &&
    Array.isArray(cached.procedural3d.primitives) &&
    cached.procedural3d.primitives.length > 0
  ) {
    return { kind: 'procedural_3d', id: breedId, procedural3d: cached.procedural3d };
  }
  if (
    (entry.hasGlb3D || entry.characterKind === 'glb_3d') &&
    cached?.glb3d &&
    (cached.glb3d.dataUrl || cached.glb3d.url)
  ) {
    return { kind: 'glb_3d', id: breedId, glb3d: cached.glb3d };
  }
  return null;
}

function getActiveObsBubbleHeadwearTier(breedId: string): AgentBubbleHeadwearTier {
  if (isObsSantaHatActive()) return 'hat';
  if (isObsOpenCharacter(breedId)) return 'none';
  if (isPlazaAccessorySlotSupportedForBreed(breedId, 'headTop')) {
    const lo = getEffectiveObsWardrobeLoadout(breedId);
    const headId = lo.headTop;
    const headTf = lo.transforms?.headTop;
    const boosted = Boolean(headTf && ((headTf.scale ?? 1) > 1.25 || (headTf.y ?? 0) > 0.25));
    if (
      headId === 'witch-hat' ||
      headId === 'chef-hat' ||
      headId === 'halo' ||
      lo.communitySlotAccessories?.headTop?.spec ||
      lo.communitySlotMeta?.headTop
    ) {
      return 'tall';
    }
    if (headId || lo.customSlotAccessories?.headTop?.dataUrl || lo.customSlotMeta?.headTop) {
      return boosted ? 'tall' : 'hat';
    }
  }
  return 'none';
}

function pruneUnusedObsWardrobeAssets(activeBreedId: string): void {
  if (wardrobeAssetsCache.size > 0) {
    const keep = new Set<string>();
    if (activeBreedId) keep.add(activeBreedId);
    if (wardrobeState.activeAssetSkinId) keep.add(wardrobeState.activeAssetSkinId);
    for (const key of Array.from(wardrobeAssetsCache.keys())) {
      if (!keep.has(key)) {
        wardrobeAssetsCache.delete(key);
      }
    }
  }
  if (wardrobeCommunityAccCache.size > 0) {
    const keepAcc = new Set<string>();
    const cmeta = wardrobeState.activeAccessories?.communitySlotMeta;
    if (cmeta) {
      for (const m of Object.values(cmeta)) {
        if (m?.id) keepAcc.add(m.id);
      }
    }
    for (const key of Array.from(wardrobeCommunityAccCache.keys())) {
      if (!keepAcc.has(key)) {
        wardrobeCommunityAccCache.delete(key);
      }
    }
  }
}

async function fetchObsWardrobeSkinAssets(id: string): Promise<WardrobeSkinAssets> {
  if (isLiveMode && isTauriRuntime) {
    await tauriInitPromise;
    if (!tauriInvokeFn) return {};
    return (await tauriInvokeFn<WardrobeSkinAssets>('get_wardrobe_skin_assets', { id })) || {};
  }
  const token = getObsSessionToken();
  const res = await fetch(`/obs/wardrobe-skin-assets/${encodeURIComponent(id)}`, {
    headers: token ? { 'X-Kuro-Obs-Token': token } : undefined,
    cache: 'no-store',
  });
  if (!res.ok) return {};
  const data = (await res.json()) as WardrobeSkinAssets | null;
  return data && typeof data === 'object' ? data : {};
}

async function fetchObsCommunityAccessorySpec(id: string): Promise<AccessoryPackageSpec | null> {
  if (isLiveMode && isTauriRuntime) {
    await tauriInitPromise;
    if (!tauriInvokeFn) return null;
    const spec = await tauriInvokeFn<AccessoryPackageSpec | null>('get_wardrobe_accessory_spec', { id });
    return spec && typeof spec === 'object' ? spec : null;
  }
  const token = getObsSessionToken();
  const res = await fetch(`/obs/wardrobe-accessory/${encodeURIComponent(id)}`, {
    headers: token ? { 'X-Kuro-Obs-Token': token } : undefined,
    cache: 'no-store',
  });
  if (!res.ok) return null;
  const spec = (await res.json()) as AccessoryPackageSpec | null;
  return spec && typeof spec === 'object' ? spec : null;
}

function ensureObsWardrobeAssetsLoaded(activeBreedId: string): void {
  pruneUnusedObsWardrobeAssets(activeBreedId);
  const ids = new Set<string>();
  const curSkin = (wardrobeState.importedSkins || []).find((s) => s.id === activeBreedId);
  if (
    curSkin?.hasCustomParts2D ||
    curSkin?.hasCustomParts3D ||
    curSkin?.hasSprite2D ||
    curSkin?.hasProcedural3D ||
    curSkin?.hasGlb3D
  ) {
    ids.add(curSkin.id);
  }
  if (wardrobeState.activeAssetSkinId) {
    ids.add(wardrobeState.activeAssetSkinId);
  }

  for (const id of ids) {
    if (wardrobeAssetsCache.has(id) || wardrobeAssetsPending.has(id)) continue;
    wardrobeAssetsPending.add(id);
    void fetchObsWardrobeSkinAssets(id)
      .then((assets) => {
        if (id !== getActiveObsBreedId() && id !== wardrobeState.activeAssetSkinId) return;
        wardrobeAssetsCache.set(id, assets || {});
        applyState();
      })
      .catch(() => {})
      .finally(() => {
        wardrobeAssetsPending.delete(id);
      });
  }

  const cmeta = wardrobeState.activeAccessories?.communitySlotMeta;
  if (cmeta) {
    for (const m of Object.values(cmeta)) {
      const cid = m?.id;
      if (!cid || wardrobeCommunityAccCache.has(cid) || wardrobeCommunityAccPending.has(cid)) continue;
      wardrobeCommunityAccPending.add(cid);
      void fetchObsCommunityAccessorySpec(cid)
        .then((spec) => {
          wardrobeCommunityAccCache.set(cid, spec && typeof spec === 'object' ? spec : null);
          applyState();
        })
        .catch(() => {})
        .finally(() => {
          wardrobeCommunityAccPending.delete(cid);
        });
    }
  }

  const activeCat = catList.find((c) => c.id === activeBreedId) ?? catList[0];
  const lo = getEffectiveObsWardrobeLoadout(activeBreedId);
  const needsOverlayHeadset = computeObsHeadphonesOn(activeCat) && Boolean(curSkin?.hasCustomParts2D);
  if ((hasAnyActiveObsWardrobeAccessory(lo) || needsOverlayHeadset) && !wardrobeAccMod) {
    void loadWardrobeAccModule().then(() => {
      applyState();
    });
  }
}

function applyIncomingWardrobeState(next: WardrobeState, triggerApply: boolean): void {
  wardrobeState = {
    plazaBaseUrl: next.plazaBaseUrl || 'https://kurocat.org/skins',
    activeAccessories: next.activeAccessories || createEmptyLoadout(),
    activeAssetSkinId: next.activeAssetSkinId ?? null,
    importedSkins: Array.isArray(next.importedSkins) ? next.importedSkins : [],
    importedAccessories: Array.isArray(next.importedAccessories) ? next.importedAccessories : [],
  };
  for (const s of wardrobeState.importedSkins) {
    const prevTs = wardrobeSkinTimestamps.get(s.id);
    const cached = wardrobeAssetsCache.get(s.id);
    const missingOpenAssets =
      (s.hasSprite2D && !cached?.sprite2d) ||
      (s.hasProcedural3D && !cached?.procedural3d) ||
      (s.hasGlb3D && !cached?.glb3d);
    if ((prevTs !== undefined && prevTs !== s.importedAt) || (cached && missingOpenAssets)) {
      wardrobeAssetsCache.delete(s.id);
    }
    wardrobeSkinTimestamps.set(s.id, s.importedAt);
  }
  for (const a of wardrobeState.importedAccessories) {
    if (!a.hasCommunitySpec) continue;
    const prevTs = wardrobeCommunityAccTimestamps.get(a.accessoryId);
    if (prevTs !== undefined && prevTs !== a.importedAt) {
      wardrobeCommunityAccCache.delete(a.accessoryId);
    }
    wardrobeCommunityAccTimestamps.set(a.accessoryId, a.importedAt);
  }
  if (triggerApply) {
    applyState();
  }
}

engine.onAfterRender = () => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const breedId = getActiveObsBreedId();
  if (isNonCatBreedId(breedId) || isObsOpenCharacter(breedId)) return;
  const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
  const parts2d = getActiveObsCustomParts2D(breedId);
  const hasParts = Boolean(parts2d);
  if (parts2d && activeCat) {
    drawCustomParts2D(ctx, engine, parts2d, activeCat, {
      inCatSpace: false,
      skipArms: false,
      skipOverlays: false,
    });
  }
  if (activeCat) {
    drawHeterochromiaEyeOverlay2D(ctx, engine, activeCat, { inCatSpace: false });
  }
  const lo: AccessoryLoadout = {
    ...filterObsWardrobeLoadoutForBreed(breedId, getRenderObsWardrobeLoadout(breedId)),
    headset: computeObsHeadphonesOn(activeCat),
  };
  const needsOverlayHeadset =
    Boolean(lo.headset) &&
    Boolean(wardrobeAccMod) &&
    !wardrobeAccMod!.shouldUseNative2DHeadset(lo, hasParts);
  if ((hasAnyActiveObsWardrobeAccessory(lo) || needsOverlayHeadset) && wardrobeAccMod) {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0, (now - wardrobe2dLastTs) / 1000));
    wardrobe2dLastTs = now;
    wardrobe2dPhase = (wardrobe2dPhase + dt) % 628;
    wardrobeAccMod.drawAccessories2D(ctx, engine, lo, wardrobe2dPhase, hasParts, false);
  }
};

function syncObsAgentBubbleLayout(): void {
  if (!agentBubbleEl) return;
  const peek = engine.getPeekEdge();
  agentBubbleEl.dataset.peek = peek;
  const stageH = Math.max(1, window.innerHeight);
  const breedId = overrideBreed || currentSettings.catBreed || 'black';
  const activeCat =
    catList.find((c) => c.id === breedId) ??
    catList.find((c) => c.id === 'black') ??
    catList[0];
  const anchor = computeAgentBubbleAnchor({
    stageHeight: stageH,
    peekEdge: peek,
    is3D: Boolean(active3d && engine3d),
    keyboardLayout: overrideLayout || normalizeKeyboardLayout(currentSettings.keyboardLayout),
    headphonesOn: computeObsHeadphonesOn(activeCat),
    catBreed: breedId,
    headwear: getActiveObsBubbleHeadwearTier(breedId),
  });
  const visible =
    !agentBubbleEl.classList.contains('hidden') && obsAgentCompanion.getActiveSessionCount() > 0;
  const stackH = visible ? agentBubbleEl.offsetHeight : 0;
  const maxSafeBottom = Math.max(0, Math.floor(stageH - stackH - 6));
  const finalBottom = visible
    ? Math.min(anchor.desiredBottomPx, maxSafeBottom)
    : anchor.desiredBottomPx;
  agentBubbleEl.style.setProperty('--agent-bubble-bottom', `${finalBottom}px`);
}

const obsAgentCompanion = new AgentCompanionController({
  bubbleEl: agentBubbleEl,
  getTarget: () => (active3d && engine3d ? engine3d : engine),
  is3DTarget: () => Boolean(active3d && engine3d),
  allowSound: () => false,
  onLayoutChange: () => requestAnimationFrame(syncObsAgentBubbleLayout),
});
window.addEventListener('resize', () => requestAnimationFrame(syncObsAgentBubbleLayout));

// Mute audio inside OBS Browser Source and Live Companion Capture Window so sounds never double-play on stream
catAudio.setEnabled(false);
catAudio.setTypingSoundEnabled(false);

// Optional query overrides for streamers (e.g. /obs?mode=3d&collar=red&scale=1.15&bubbles=0&breed=ragdoll&layout=108&orient=viewer&bg=blue&anchor=bottom-left)
const params = new URLSearchParams(window.location.search);
const isLiveMode = params.get('live') === '1' || params.get('live') === 'true';
const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const overrideEyeAnchor: ObsEyeAnchor | null =
  parseObsEyeAnchor(params.get('anchor')) ??
  parseObsEyeAnchor(params.get('pos')) ??
  parseObsEyeAnchor(params.get('eyeAnchor'));
const overrideBg = parseChromaColor(params.get('bg'));
const overrideBreed = params.get('breed')?.trim() || null;
const overrideModeRaw = params.get('mode')?.trim().toLowerCase() || null;
const overrideMode: ObsRenderMode | null =
  overrideModeRaw === '3d' || overrideModeRaw === '3d-flat'
    ? '3d'
    : overrideModeRaw === '2d'
      ? '2d'
      : null;
const overrideCollarRaw = params.get('collar')?.trim().toLowerCase() || null;
const overrideCollar: CollarColorId | null =
  overrideCollarRaw === 'none' ||
  overrideCollarRaw === 'red' ||
  overrideCollarRaw === 'blue' ||
  overrideCollarRaw === 'pink' ||
  overrideCollarRaw === 'green'
    ? overrideCollarRaw
    : null;
const overrideNameTagRaw = params.get('nametag');
const overrideNameTag: string | null =
  overrideNameTagRaw !== null ? sanitizeTagName(overrideNameTagRaw) : null;
const overrideLang: string | null = params.get('lang')?.trim() || null;
const overrideTagMatRaw = params.get('tagmat')?.trim().toLowerCase() || null;
const overrideTagMat: NameTagMaterial | null = isNameTagMaterial(overrideTagMatRaw)
  ? overrideTagMatRaw
  : null;
const overrideHeadphoneRaw = params.get('headphones')?.trim().toLowerCase() || null;
const overrideHeadphones: ObsHeadphoneMode | null =
  overrideHeadphoneRaw === 'auto' || overrideHeadphoneRaw === 'on' || overrideHeadphoneRaw === 'off'
    ? overrideHeadphoneRaw
    : null;
const overrideTabletRaw = params.get('tablet')?.trim().toLowerCase() || null;
const overrideTablet: 'auto' | 'mouse' | 'tablet' | null =
  overrideTabletRaw === 'auto' || overrideTabletRaw === 'mouse' || overrideTabletRaw === 'tablet'
    ? overrideTabletRaw
    : null;
const overrideGamepadRaw = params.get('gamepad')?.trim().toLowerCase() || null;
const overrideGamepad: 'auto' | 'off' | 'on' | null =
  overrideGamepadRaw === 'auto' || overrideGamepadRaw === 'off' || overrideGamepadRaw === 'on'
    ? overrideGamepadRaw
    : null;
const overrideLayoutRaw = params.get('layout');
const overrideLayout: KeyboardLayoutId | null = isKeyboardLayoutId(overrideLayoutRaw)
  ? overrideLayoutRaw
  : null;
const overrideOrient = params.get('orient') === 'viewer' ? 'viewer' : params.get('orient') === 'cat' ? 'cat' : null;
const overrideBubbles = params.has('bubbles') ? params.get('bubbles') !== '0' && params.get('bubbles') !== 'false' : null;
const overrideHat = params.get('hat')?.trim().toLowerCase() === 'santa' ? 'santa' : null;
const rawScaleParam = params.get('scale');
const overrideScale =
  rawScaleParam !== null && Number.isFinite(Number(rawScaleParam))
    ? Math.max(0.2, Math.min(2.0, Number(rawScaleParam)))
    : null;

let activeChromaColor: LiveChromaColor = overrideBg ?? 'blue';
let hasLocalChromaOverride = overrideBg !== null;
let fullSettings: Record<string, unknown> | null = null;
let settingsPatchSeq = 0;

let tauriInvokeFn: (<T>(cmd: string, args?: Record<string, unknown>) => Promise<T>) | null = null;
let tauriCloseFallbackFn: (() => Promise<void>) | null = null;
let resolveTauriInit!: () => void;
const tauriInitPromise = new Promise<void>((resolve) => {
  resolveTauriInit = resolve;
});

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];
let resolvedObsLocale: string | null = null;
let currentSettings: ObsAppSettings = {
  scale: 1,
  showKeyBubbles: true,
  catBreed: 'black',
  keyboardLayout: '65',
  keyboardOrientation: 'cat',
  tailKeyMode: 'smart',
  tailKeyIds: [...DEFAULT_TAIL_KEY_IDS],
  renderMode: '3d',
  collarColor: 'none',
  catNameTags: {},
  headphoneMode: 'off',
  tabletMode: 'auto',
  obsEyeAnchor: DEFAULT_OBS_EYE_ANCHOR,
  liveChromaColor: 'blue',
  language: 'auto',
};

let lastObsMouseNX: number | null = null;
let lastObsMouseNY: number | null = null;

function isObsSantaHatActive(): boolean {
  if (overrideHat === 'santa') return true;
  return Boolean(obsKnittingState.santaHatUnlocked && obsKnittingState.wearSantaHat);
}

function getEffectiveObsKnittingState(): KnittingPersistedState {
  if (overrideHat === 'santa') {
    return {
      ...obsKnittingState,
      totalSeconds: KNITTING_TARGET_SECONDS,
      santaHatUnlocked: true,
      wearSantaHat: true,
    };
  }
  return obsKnittingState;
}

function applyObsKnittingState(raw: unknown): void {
  obsKnittingState = mergeKnittingPersisted(obsKnittingState, raw);
  engine3d?.setKnittingState(getEffectiveObsKnittingState());
  engine.setSantaHatVisible(isObsSantaHatActive());
  if (active3d && engine3d && wardrobeAcc3d) {
    const breedId = getActiveObsBreedId();
    const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
    const isOpenChar = isObsOpenCharacter(breedId);
    const effectiveAcc = isOpenChar
      ? createEmptyLoadout()
      : filterObsWardrobeLoadoutForBreed(breedId, getRenderObsWardrobeLoadout(breedId));
    wardrobeAcc3d.apply({
      ...effectiveAcc,
      headset: isNonCatBreedId(breedId) || isOpenChar ? false : computeObsHeadphonesOn(activeCat),
    });
  }
  requestAnimationFrame(syncObsAgentBubbleLayout);
}

if (obsKnittingChannel) {
  obsKnittingChannel.onmessage = (ev) => {
    const msg = ev.data as { type?: string; state?: unknown } | null;
    if (msg?.type === 'set-state' && msg.state) {
      applyObsKnittingState(msg.state);
    }
  };
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === KNITTING_STORAGE_KEY && ev.newValue) {
      try {
        applyObsKnittingState(JSON.parse(ev.newValue));
      } catch {}
    }
  });
}

function resolveActiveObsEyeAnchor(): ObsEyeAnchor {
  return overrideEyeAnchor ?? normalizeObsEyeAnchor(currentSettings.obsEyeAnchor);
}

function getActiveChromaHex(): string | null {
  if (isLiveMode) {
    return CHROMA_HEX_MAP[activeChromaColor];
  }
  if (overrideBg) {
    return CHROMA_HEX_MAP[overrideBg];
  }
  return null;
}

function syncChromaAppearance(): void {
  const chromaHex = getActiveChromaHex();
  const pageBg = chromaHex ?? 'transparent';
  document.documentElement.style.background = pageBg;
  document.body.style.background = pageBg;

  engine.setChromaKeyBg(chromaHex);
  engine3d?.setChromaKeyBg(chromaHex);

  if (isLiveMode) {
    for (const btn of liveSwatchButtons) {
      const isActive = btn.dataset.chroma === activeChromaColor;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }
}

async function persistLiveChromaColor(nextColor: LiveChromaColor): Promise<void> {
  if (!isLiveMode || !isTauriRuntime) return;
  const seq = ++settingsPatchSeq;
  await tauriInitPromise;
  if (!tauriInvokeFn) return;
  try {
    let base = fullSettings;
    if (!base) {
      base = await tauriInvokeFn<Record<string, unknown>>('get_settings');
      fullSettings = { ...base };
    }
    const patchPayload = { ...base, liveChromaColor: nextColor };
    const updated = await tauriInvokeFn<ObsAppSettings & Record<string, unknown>>('update_settings', {
      patch: patchPayload,
    });
    if (seq !== settingsPatchSeq) return;
    if (updated && typeof updated === 'object') {
      fullSettings = { ...updated };
      currentSettings = { ...currentSettings, ...updated };
      const persistedColor = parseChromaColor(updated.liveChromaColor);
      if (persistedColor) {
        activeChromaColor = persistedColor;
      }
      applyState();
    }
  } catch (err) {
    console.warn('[KuroCat Live] Failed to persist chroma color:', err);
  }
}

function setupLiveModeUI(): void {
  if (!isLiveMode) return;
  document.title = 'KuroCat Live';
  document.body.classList.add('live-mode');
  liveToolbarEl?.classList.remove('hidden');

  window.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
  });

  for (const btn of liveSwatchButtons) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const nextColor = parseChromaColor(btn.dataset.chroma);
      if (!nextColor) return;
      activeChromaColor = nextColor;
      hasLocalChromaOverride = true;
      currentSettings = { ...currentSettings, liveChromaColor: nextColor };
      syncChromaAppearance();
      btn.blur();
      if (isTauriRuntime) {
        void persistLiveChromaColor(nextColor);
      }
    });
  }

  liveCloseBtnEl?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    liveCloseBtnEl.blur();
    if (isTauriRuntime) {
      const doClose = () => {
        if (tauriInvokeFn) {
          void tauriInvokeFn('close_live_capture_window').catch(() => {
            void tauriCloseFallbackFn?.().catch(() => {});
          });
        } else {
          void tauriCloseFallbackFn?.().catch(() => {});
        }
      };
      if (tauriInvokeFn) {
        doClose();
      } else {
        void tauriInitPromise.then(doClose);
      }
    } else {
      window.close();
    }
  });
}

function computeObsHeadphonesOn(activeCat: CatSkinConfig | undefined): boolean {
  if (isNonCatBreedId(activeCat?.id) || isObsOpenCharacter(activeCat?.id)) return false;
  const hm: ObsHeadphoneMode =
    overrideHeadphones ||
    (currentSettings.headphoneMode === 'auto' || currentSettings.headphoneMode === 'on'
      ? currentSettings.headphoneMode
      : 'off');
  if (hm === 'on') return true;
  if (hm === 'off') return false;
  return gameActive || gamepadActive;
}

function computeObsTabletOn(activeCat: CatSkinConfig | undefined): boolean {
  if (isNonCatBreedId(activeCat?.id)) return false;
  const tm =
    overrideTablet ||
    (currentSettings.tabletMode === 'mouse' || currentSettings.tabletMode === 'tablet'
      ? currentSettings.tabletMode
      : 'auto');
  if (tm === 'tablet') return true;
  if (tm === 'mouse') return false;
  return tabletActive;
}

function computeObsGamepadOn(activeCat: CatSkinConfig | undefined): boolean {
  if (isNonCatBreedId(activeCat?.id)) return false;
  const gm =
    overrideGamepad ||
    (currentSettings.gamepadMode === 'off' || currentSettings.gamepadMode === 'on'
      ? currentSettings.gamepadMode
      : 'auto');
  if (gm === 'on') return true;
  if (gm === 'off') return false;
  return gamepadActive;
}

function wantsObs3D(activeCat: CatSkinConfig | undefined, mode: ObsRenderMode): boolean {
  if (webglBlocked || activeCat?.id === 'dafeiyu') return false;
  if (activeCat?.id === 'naiwa') return true;
  const activeImported = activeCat
    ? (wardrobeState.importedSkins || []).find((s) => s.id === activeCat.id)
    : undefined;
  if (activeImported?.hasSprite2D || activeImported?.characterKind === 'sprite_2d') {
    return false;
  }
  if (
    activeImported?.hasProcedural3D ||
    activeImported?.hasGlb3D ||
    activeImported?.characterKind === 'procedural_3d' ||
    activeImported?.characterKind === 'glb_3d'
  ) {
    return true;
  }
  return mode === '3d';
}

function syncObs3D(
  activeCat: CatSkinConfig | undefined,
  mode: ObsRenderMode,
  collar: CollarColorId,
  nameTagCfg: CatNameTagConfig,
  layout: KeyboardLayoutId,
  orient: KeyboardOrientation,
  tailMode: TailKeyMode,
  tailIds: string[],
  showBubbles: boolean,
): void {
  if (!wantsObs3D(activeCat, mode)) {
    if (active3d) {
      engine3d?.setThinkingMode(false);
      engine3d?.stop();
      canvas3d.classList.add('hidden');
      canvas.classList.remove('hidden');
      engine.setChromaKeyBg(getActiveChromaHex());
      engine.resize();
      engine.start();
      active3d = false;
      obsAgentCompanion.syncExternalActivityState();
    }
    return;
  }

  if (engine3d) {
    const activeBreedId = activeCat?.id || getActiveObsBreedId();
    engine3d.showKeyBubbles = showBubbles;
    engine3d.setRenderStyle('3d');
    if (activeCat && !engine3d.isHandoverActive()) engine3d.setCatSkin(activeCat);
    const plaza3d = isNonCatBreedId(activeBreedId) ? null : getActiveObsPlaza3DCharacter(activeBreedId);
    engine3d.setPlazaCustomCharacter(plaza3d);
    const isOpenChar = Boolean(plaza3d) || isObsOpenCharacter(activeBreedId);
    const isNonCat = isNonCatBreedId(activeBreedId) || isOpenChar;
    if (activeCat && wardrobeParts3d) {
      void wardrobeParts3d.apply(isNonCat ? null : getActiveObsCustomParts3D(activeBreedId), activeCat);
    }
    const effectiveAcc = isOpenChar
      ? createEmptyLoadout()
      : filterObsWardrobeLoadoutForBreed(activeBreedId, getRenderObsWardrobeLoadout(activeBreedId));
    const hasPlazaNeck = Boolean(
      effectiveAcc.neck ||
        effectiveAcc.customSlotAccessories?.neck?.dataUrl ||
        effectiveAcc.communitySlotAccessories?.neck?.spec ||
        effectiveAcc.communitySlotMeta?.neck,
    );
    const headphonesOn = isNonCat ? false : computeObsHeadphonesOn(activeCat);
    if (wardrobeAcc3d) {
      wardrobeAcc3d.apply({
        ...effectiveAcc,
        headset: headphonesOn,
      });
    } else {
      engine3d.setHeadphones(headphonesOn);
    }
    engine3d.setCollar(isNonCat || hasPlazaNeck ? 'none' : collar);
    engine3d.setNameTag(isNonCat || hasPlazaNeck ? { enabled: false, name: '' } : nameTagCfg);
    engine3d.setTabletActive(computeObsTabletOn(activeCat));
    engine3d.setGamepadActive(computeObsGamepadOn(activeCat));
    if (!currentSettings.trackpadEnabled) lastPadPoints = [];
    engine3d.setTrackpad(currentSettings.trackpadEnabled === true);
    engine3d.onTrackpad(lastPadPoints);
    engine3d.setKeyboardConfig(layout, orient, currentSettings.whiteKeyboard === true);
    engine3d.setTailKeyConfig(tailMode, tailIds);
    engine3d.setRenderScale(overrideScale ?? 1.0);
    engine3d.setPrivacyMode(privacyActive);
    engine3d.setGameActive(gameActive || gpuEcoActive);
    engine3d.setEyeGazeMode('screen');
    engine3d.setScreenGazeAnchor(obsEyeAnchorCoords(resolveActiveObsEyeAnchor()));
    engine3d.setChromaKeyBg(getActiveChromaHex());
    engine3d.setKnittingState(getEffectiveObsKnittingState());
    if (!active3d) {
      engine.setThinkingMode(false);
      engine.stop();
      canvas.classList.add('hidden');
      canvas3d.classList.remove('hidden');
      engine3d.resize();
      engine3d.start();
      active3d = true;
      obsAgentCompanion.syncExternalActivityState();
    }
    return;
  }

  if (!loading3d) {
    loading3d = Promise.all([
      import('./catEngine3d'),
      loadWardrobeAccModule(),
      import('./wardrobeParts3d'),
    ])
      .then(([{ KuroCatEngine3D }, accMod, parts3dMod]) => {
        const created = new KuroCatEngine3D(canvas3d, { embedded: false });
        engine3d = created;
        wardrobeAcc3d = new accMod.AccessoryStage3D(created);
        wardrobeParts3d = new parts3dMod.CustomParts3DStage(created);
        engine3d.setChromaKeyBg(getActiveChromaHex());
        engine3d.setKnittingState(getEffectiveObsKnittingState());
        window.addEventListener('resize', () => engine3d?.resize());
        applyState();
      })
      .catch(() => {
        webglBlocked = true;
      })
      .finally(() => {
        loading3d = null;
      });
  }
}

function applyState(): void {
  const breedId = overrideBreed || currentSettings.catBreed || 'black';
  const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
  const layout: KeyboardLayoutId =
    overrideLayout || normalizeKeyboardLayout(currentSettings.keyboardLayout);
  const orient: KeyboardOrientation =
    overrideOrient || (currentSettings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat');
  const tailMode: TailKeyMode =
    currentSettings.tailKeyMode === 'custom' ||
    currentSettings.tailKeyMode === 'edge' ||
    currentSettings.tailKeyMode === 'off'
      ? currentSettings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(currentSettings.tailKeyIds)
    ? currentSettings.tailKeyIds
    : [...DEFAULT_TAIL_KEY_IDS];
  const showBubbles =
    overrideBubbles !== null ? overrideBubbles : currentSettings.showKeyBubbles !== false;
  const mode: ObsRenderMode =
    overrideMode || (currentSettings.renderMode === '2d' ? '2d' : '3d');
  const collar: CollarColorId =
    overrideCollar ||
    (currentSettings.collarColor === 'red' ||
    currentSettings.collarColor === 'blue' ||
    currentSettings.collarColor === 'pink' ||
    currentSettings.collarColor === 'green'
      ? currentSettings.collarColor
      : 'none');
  const resolvedTagCollar: CollarColorId =
    overrideNameTag && overrideCollar === null && collar === 'none' ? 'red' : collar;
  const tagLocale =
    overrideLang ||
    (currentSettings.language && currentSettings.language !== 'auto'
      ? currentSettings.language
      : resolvedObsLocale);
  setActiveLocale(overrideLang || currentSettings.language, resolvedObsLocale);
  engine3d?.syncPrivacyLabel();
  engine.syncPrivacyLabel();
  const nameTagCfg = buildNameTagConfigForCat({
    catId: activeCat?.id ?? breedId,
    customCatName: activeCat?.name,
    builtin: activeCat?.builtin !== false,
    collarColor: resolvedTagCollar,
    catNameTags: currentSettings.catNameTags,
    overrideName: overrideNameTag,
    overrideMaterial: overrideTagMat,
    locale: tagLocale,
  });

  syncChromaAppearance();
  engine.showKeyBubbles = showBubbles;
  const nextObsId = activeCat?.id || 'black';
  const prevObsId = appliedObsCatId;
  const prevObsSkin = appliedObsCatSkin;
  const obsBreedChanged = prevObsId !== null && prevObsId !== nextObsId;
  const allowObsHandover = currentSettings.laoWuHandover !== false && !privacyActive;

  engine.setCatAppearance(nextObsId, activeCat);
  ensureObsWardrobeAssetsLoaded(nextObsId);
  const plazaSprite2d = isNonCatBreedId(nextObsId) ? null : getActiveObsPlazaSprite2D(nextObsId);
  engine.setPlazaSprite2D(plazaSprite2d);
  const isOpenObs = Boolean(plazaSprite2d) || isObsOpenCharacter(nextObsId);
  const wasOpenObs = Boolean(prevObsId && isObsOpenCharacter(prevObsId));
  if (
    !allowObsHandover ||
    !wantsObs3D(activeCat, mode) ||
    isNonCatBreedId(nextObsId) ||
    isOpenObs ||
    webglBlocked
  ) {
    engine3d?.cancelHandover();
  } else if (
    obsBreedChanged &&
    active3d &&
    engine3d &&
    !engine3d.isContextLost() &&
    !isNonCatBreedId(prevObsId) &&
    !wasOpenObs &&
    activeCat
  ) {
    engine3d.transitionToSkin(activeCat, prevObsSkin ?? undefined);
  }
  appliedObsCatId = nextObsId;
  appliedObsCatSkin = activeCat ? { ...activeCat } : null;

  const effectiveAcc2d = isOpenObs
    ? createEmptyLoadout()
    : filterObsWardrobeLoadoutForBreed(nextObsId, getRenderObsWardrobeLoadout(nextObsId));
  const hasParts2d = Boolean(getActiveObsCustomParts2D(nextObsId));
  const hasPlazaNeck2d = Boolean(
    effectiveAcc2d.neck ||
      effectiveAcc2d.customSlotAccessories?.neck?.dataUrl ||
      effectiveAcc2d.communitySlotAccessories?.neck?.spec ||
      effectiveAcc2d.communitySlotMeta?.neck,
  );
  const rawHeadphonesOn = computeObsHeadphonesOn(activeCat);
  const useNative2dHeadset = isOpenObs
    ? false
    : wardrobeAccMod
      ? wardrobeAccMod.shouldUseNative2DHeadset(
          { ...effectiveAcc2d, headset: rawHeadphonesOn },
          hasParts2d,
        )
      : rawHeadphonesOn && !hasParts2d;
  engine.setHeadphones(useNative2dHeadset);
  engine.setSantaHatVisible(isObsSantaHatActive());
  engine.setNameTag(isOpenObs || hasPlazaNeck2d ? { enabled: false, name: '' } : nameTagCfg);
  engine.setTabletActive(computeObsTabletOn(activeCat));
  engine.setGamepadActive(computeObsGamepadOn(activeCat));
  if (!currentSettings.trackpadEnabled) lastPadPoints = [];
  engine.setTrackpad(currentSettings.trackpadEnabled === true);
  engine.onTrackpad(lastPadPoints);
  engine.setKeyboardConfig(layout, orient, currentSettings.whiteKeyboard === true);
  engine.setTailKeyConfig(tailMode, tailIds);
  engine.setRenderScale(overrideScale ?? 1.0);
  engine.setGameActive(gameActive || gpuEcoActive);
  const anchorCoords = obsEyeAnchorCoords(resolveActiveObsEyeAnchor());
  engine.setEyeGazeMode('screen');
  engine.setScreenGazeAnchor(anchorCoords);
  if (lastObsMouseNX !== null && lastObsMouseNY !== null) {
    const anchoredRel = mapScreenCursorToAnchoredRel(lastObsMouseNX, lastObsMouseNY, anchorCoords);
    engine.onWindowCursor(anchoredRel.relX, anchoredRel.relY, false);
    engine3d?.onWindowCursor(anchoredRel.relX, anchoredRel.relY, false);
  }
  syncObs3D(activeCat, mode, resolvedTagCollar, nameTagCfg, layout, orient, tailMode, tailIds, showBubbles);
  requestAnimationFrame(syncObsAgentBubbleLayout);
}

function handleInput(p: InputEvent): void {
  switch (p.kind) {
    case 'keyDown':
      obsAgentCompanion.notifyRealUserInput();
      if (active3d && engine3d) engine3d.onKeyDown(p.vk, p.repeat);
      else engine.onKeyDown(p.vk, p.repeat);
      break;
    case 'keyUp':
      if (active3d && engine3d) engine3d.onKeyUp(p.vk);
      else engine.onKeyUp(p.vk);
      break;
    case 'mouseMove': {
      const moveNow = performance.now();
      if (moveNow - lastObsAgentMouseInputAt >= 180) {
        lastObsAgentMouseInputAt = moveNow;
        obsAgentCompanion.notifyRealUserInput();
      }
      lastObsMouseNX = p.nx;
      lastObsMouseNY = p.ny;
      const anchoredRel = mapScreenCursorToAnchoredRel(
        p.nx,
        p.ny,
        obsEyeAnchorCoords(resolveActiveObsEyeAnchor()),
      );
      if (active3d && engine3d) {
        engine3d.onGlobalMouseMove(p.nx, p.ny);
        engine3d.onWindowCursor(anchoredRel.relX, anchoredRel.relY, false);
      } else {
        engine.onGlobalMouseMove(p.nx, p.ny);
        engine.onWindowCursor(anchoredRel.relX, anchoredRel.relY, false);
      }
      break;
    }
    case 'trackpad':
      lastPadPoints = p.points;
      if (active3d && engine3d) engine3d.onTrackpad(p.points);
      else engine.onTrackpad(p.points);
      break;
    case 'mouseDown':
      obsAgentCompanion.notifyRealUserInput();
      if (active3d && engine3d) engine3d.onMouseDown(p.button, p.point);
      else engine.onMouseDown(p.button, p.point);
      break;
    case 'mouseUp':
      if (active3d && engine3d) engine3d.onMouseUp(p.button);
      else engine.onMouseUp(p.button);
      break;
    case 'mouseWheel':
      obsAgentCompanion.notifyRealUserInput();
      if (active3d && engine3d) engine3d.onMouseWheel(p.delta);
      else engine.onMouseWheel(p.delta);
      break;
    case 'privacyTyping':
      if (active3d && engine3d) engine3d.onPrivacyTyping();
      else engine.onPrivacyTyping();
      break;
  }
}

async function connectTauriLive(): Promise<void> {
  try {
    const [{ invoke }, { listen }, { getCurrentWindow }] = await Promise.all([
      import('@tauri-apps/api/core'),
      import('@tauri-apps/api/event'),
      import('@tauri-apps/api/window'),
    ]);

    const currentWin = getCurrentWindow();
    tauriInvokeFn = invoke;
    tauriCloseFallbackFn = () => currentWin.close();

    window.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest('button, .live-swatch, #live-close-btn')) return;
      ev.preventDefault();
      void currentWin.startDragging().catch(() => {});
    });

    const [
      loadedSettings,
      loadedCats,
      loadedWardrobe,
      loadedGameActive,
      loadedTabletActive,
      loadedGamepadActive,
      loadedResolvedLocale,
    ] = await Promise.all([
      invoke<ObsAppSettings & Record<string, unknown>>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<WardrobeState>('get_wardrobe_state').catch(() => null),
      invoke<boolean>('get_game_active').catch(() => false),
      invoke<boolean>('get_tablet_active').catch(() => false),
      invoke<boolean>('get_gamepad_active').catch(() => false),
      invoke<string>('get_resolved_locale').catch(() => null),
    ]);

    if (typeof loadedResolvedLocale === 'string' && loadedResolvedLocale.trim()) {
      resolvedObsLocale = loadedResolvedLocale.trim();
    }

    if (loadedSettings && typeof loadedSettings === 'object') {
      fullSettings = { ...loadedSettings };
      currentSettings = { ...currentSettings, ...loadedSettings };
      if (settingsPatchSeq === 0 && !overrideBg) {
        const savedColor = parseChromaColor(loadedSettings.liveChromaColor);
        if (savedColor) {
          activeChromaColor = savedColor;
        }
      }
    }
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = loadedCats;
    }
    if (loadedWardrobe && typeof loadedWardrobe === 'object') {
      applyIncomingWardrobeState(loadedWardrobe, false);
    }
    gameActive = Boolean(loadedGameActive);
    tabletActive = Boolean(loadedTabletActive);
    gamepadActive = Boolean(loadedGamepadActive);
    resolveTauriInit();
    applyState();

    await Promise.all([
      listen<InputEvent>('kuro-input', (ev) => {
        if (ev.payload) handleInput(ev.payload);
      }),
      listen<ObsAppSettings & Record<string, unknown>>('kuro-settings', (ev) => {
        if (!ev.payload || typeof ev.payload !== 'object') return;
        fullSettings = { ...ev.payload };
        currentSettings = { ...currentSettings, ...ev.payload };
        if (!overrideBg) {
          const nextColor = parseChromaColor(ev.payload.liveChromaColor);
          if (nextColor) {
            activeChromaColor = nextColor;
          }
        }
        applyState();
      }),
      listen<CatSkinConfig[]>('kuro-cats', (ev) => {
        if (Array.isArray(ev.payload) && ev.payload.length > 0) {
          catList = ev.payload;
          applyState();
        }
      }),
      listen<WardrobeState>('kuro-wardrobe', (ev) => {
        if (ev.payload && typeof ev.payload === 'object') {
          applyIncomingWardrobeState(ev.payload, true);
        }
      }),
      listen<boolean>('kuro-privacy', (ev) => {
        privacyActive = Boolean(ev.payload);
        engine.setPrivacyMode(privacyActive);
        engine3d?.setPrivacyMode(privacyActive);
        obsAgentCompanion.setPrivacyMode(privacyActive);
      }),
      listen<boolean | { active?: boolean; gpuEco?: boolean }>('kuro-game-active', (ev) => {
        const parsed = ev.payload;
        gameActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
        gpuEcoActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.gpuEco) || gameActive;
        applyState();
      }),
      listen<boolean | { active?: boolean }>('kuro-tablet-active', (ev) => {
        const parsed = ev.payload;
        tabletActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
        applyState();
      }),
      listen<GamepadInputState>('kuro-gamepad', (ev) => {
        const p = ev.payload;
        if (!p) return;
        const prev = gamepadActive;
        gamepadActive = Boolean(p.active);
        if (gamepadActive !== prev) applyState();
        const breedId = overrideBreed || currentSettings.catBreed || 'black';
        const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
        if (computeObsGamepadOn(activeCat)) {
          obsAgentCompanion.notifyRealUserInput();
          if (active3d && engine3d) engine3d.onGamepadState(p);
          else engine.onGamepadState(p);
        }
      }),
      listen<AgentCompanionEvent>('kuro-agent-event', (ev) => {
        if (ev.payload) obsAgentCompanion.handleEvent(ev.payload);
      }),
      listen<PetInteractionEvent>('kuro-pet-interaction', (ev) => {
        if (!ev.payload || privacyActive) return;
        applyPetInteraction(
          active3d && engine3d ? engine3d : engine,
          Boolean(active3d && engine3d),
          ev.payload,
        );
      }),
    ]);
  } catch (err) {
    resolveTauriInit();
    console.warn('[KuroCat Live] Failed to attach Tauri IPC:', err);
  }
}

function connectStream(): void {
  if (typeof EventSource === 'undefined') return;
  const obsToken = getObsSessionToken();
  const eventsUrl = obsToken
    ? `/obs/events?token=${encodeURIComponent(obsToken)}`
    : '/obs/events';
  let es: EventSource;
  try {
    es = new EventSource(eventsUrl);
  } catch {
    return;
  }

  let reloadScheduled = false;
  es.addEventListener('error', () => {
    // In standalone browser preview (?live=1 without OBS HTTP backend), close quietly on fatal error
    if (isLiveMode && es.readyState === EventSource.CLOSED) {
      es.close();
      return;
    }
    // When KuroCat restarts the OBS server with a fresh per-session token, EventSource transitions
    // to CLOSED on HTTP 403. Gently reload once so OBS Browser Source fetches the new token automatically.
    if (!isLiveMode && es.readyState === EventSource.CLOSED && !reloadScheduled) {
      reloadScheduled = true;
      const now = Date.now();
      let lastReload = 0;
      try {
        lastReload = Number(sessionStorage.getItem('kurocat_obs_token_reload') || '0');
      } catch {}
      const delayMs = now - lastReload < 5000 ? 5000 : 1500;
      window.setTimeout(() => {
        try {
          sessionStorage.setItem('kurocat_obs_token_reload', String(Date.now()));
        } catch {}
        window.location.reload();
      }, delayMs);
    }
  });

  es.addEventListener('state', (ev) => {
    try {
      const snap = JSON.parse((ev as MessageEvent).data) as ObsStateSnapshot;
      if (Array.isArray(snap.cats) && snap.cats.length > 0) {
        catList = snap.cats;
      }
      if (typeof snap.resolvedLocale === 'string' && snap.resolvedLocale.trim()) {
        resolvedObsLocale = snap.resolvedLocale.trim();
      }
      if (snap.settings) {
        currentSettings = { ...currentSettings, ...snap.settings };
        if (isLiveMode && !hasLocalChromaOverride) {
          const savedColor = parseChromaColor(snap.settings.liveChromaColor);
          if (savedColor) activeChromaColor = savedColor;
        }
      }
      if (snap.wardrobe && typeof snap.wardrobe === 'object') {
        applyIncomingWardrobeState(snap.wardrobe, false);
      }
      if (typeof snap.privacy === 'boolean') {
        privacyActive = snap.privacy;
      }
      if (typeof snap.gameActive === 'boolean') {
        gameActive = snap.gameActive;
      }
      if (typeof snap.tabletActive === 'boolean') {
        tabletActive = snap.tabletActive;
      }
      if (typeof snap.gamepadActive === 'boolean') {
        gamepadActive = snap.gamepadActive;
      }
      applyState();
      if (typeof snap.privacy === 'boolean') {
        engine.setPrivacyMode(privacyActive);
        engine3d?.setPrivacyMode(privacyActive);
        obsAgentCompanion.setPrivacyMode(privacyActive);
      }
    } catch {}
  });

  es.addEventListener('settings', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as ObsAppSettings;
      currentSettings = { ...currentSettings, ...next };
      if (isLiveMode && !hasLocalChromaOverride) {
        const savedColor = parseChromaColor(next.liveChromaColor);
        if (savedColor) activeChromaColor = savedColor;
      }
      applyState();
    } catch {}
  });

  es.addEventListener('cats', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as CatSkinConfig[];
      if (Array.isArray(next) && next.length > 0) {
        catList = next;
        applyState();
      }
    } catch {}
  });

  es.addEventListener('wardrobe', (ev) => {
    try {
      const next = JSON.parse((ev as MessageEvent).data) as WardrobeState;
      if (next && typeof next === 'object') {
        applyIncomingWardrobeState(next, true);
      }
    } catch {}
  });

  es.addEventListener('privacy', (ev) => {
    try {
      const active = JSON.parse((ev as MessageEvent).data) === true;
      privacyActive = active;
      engine.setPrivacyMode(active);
      engine3d?.setPrivacyMode(active);
      obsAgentCompanion.setPrivacyMode(active);
    } catch {}
  });

  es.addEventListener('agentEvent', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as AgentCompanionEvent;
      obsAgentCompanion.handleEvent(payload);
    } catch {}
  });

  es.addEventListener('petInteraction', (ev) => {
    try {
      if (privacyActive) return;
      const payload = JSON.parse((ev as MessageEvent).data) as PetInteractionEvent;
      applyPetInteraction(
        active3d && engine3d ? engine3d : engine,
        Boolean(active3d && engine3d),
        payload,
      );
    } catch {}
  });

  es.addEventListener('gameActive', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as boolean | { active?: boolean; gpuEco?: boolean };
      gameActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
      gpuEcoActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.gpuEco) || gameActive;
      applyState();
    } catch {}
  });

  es.addEventListener('tabletActive', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as boolean | { active?: boolean };
      tabletActive = typeof parsed === 'boolean' ? parsed : Boolean(parsed?.active);
      applyState();
    } catch {}
  });

  es.addEventListener('gamepad', (ev) => {
    try {
      const parsed = JSON.parse((ev as MessageEvent).data) as GamepadInputState;
      const prev = gamepadActive;
      gamepadActive = Boolean(parsed?.active);
      if (gamepadActive !== prev) applyState();
      const breedId = overrideBreed || currentSettings.catBreed || 'black';
      const activeCat = catList.find((c) => c.id === breedId) ?? catList[0];
      if (computeObsGamepadOn(activeCat)) {
        obsAgentCompanion.notifyRealUserInput();
        if (active3d && engine3d) engine3d.onGamepadState(parsed);
        else engine.onGamepadState(parsed);
      }
    } catch {}
  });

  es.addEventListener('input', (ev) => {
    try {
      const payload = JSON.parse((ev as MessageEvent).data) as InputEvent;
      handleInput(payload);
    } catch {}
  });
}

onLocaleLoaded(() => {
  engine3d?.syncPrivacyLabel();
  engine.syncPrivacyLabel();
});

setupLiveModeUI();
applyState();
engine.start();

if (isLiveMode && isTauriRuntime) {
  void connectTauriLive();
} else {
  resolveTauriInit();
  connectStream();
}
