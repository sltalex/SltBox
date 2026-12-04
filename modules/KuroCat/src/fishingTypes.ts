export type FishingCatchId = 'drumstick' | 'salmon' | 'lobster' | 'crown';
export type FishingTreatFlavor = 'chicken' | 'salmon' | 'lobster';
export type FishingReelMode = 'bar' | 'wheel';
export type FishingPlayMode = 'companion' | 'manual';
export type FishingSceneId = 'lotus' | 'boat' | 'ice';

export const KEYS_PER_FISHING_CAST = 500;
export const INITIAL_FISHING_CASTS = 5;
export const CROWN_BONUS_CASTS = 20;
/** Optional debug flag: removes cast count limit & enables target fish picker for hands-on testing. */
export const FISHING_UNLIMITED_CASTS_TEST = false;

const ENV_TEST_CASTS_RAW = Number(import.meta.env.VITE_FISHING_TEST_CASTS ?? 0);
const ENV_TEST_CASTS_GRANT =
  Number.isFinite(ENV_TEST_CASTS_RAW) && ENV_TEST_CASTS_RAW > 0 ? Math.floor(ENV_TEST_CASTS_RAW) : 0;

/** Enables target-fish picker & instant-bite button on the fishing toolbar (off in production builds). */
export const FISHING_TEST_PICKER_ENABLED =
  FISHING_UNLIMITED_CASTS_TEST ||
  import.meta.env.VITE_FISHING_TEST_PICKER === '1' ||
  import.meta.env.VITE_FISHING_TEST_PICKER === 'true';

export interface FishingSnapshot {
  active: boolean;
  playMode: FishingPlayMode;
  reelMode: FishingReelMode;
  sceneId: FishingSceneId;
  typingCountEnabled: boolean;
  keysPerCast: number;
  typingProgress: number;
  typingTotalKeys: number;
  fishingCasts: number;
  caughtCount: number;
  perfectCount: number;
  luckyCastsLeft: number;
  ingredients: Record<FishingTreatFlavor, number>;
  treatBag: Record<FishingTreatFlavor, number>;
  crownUnlocked: boolean;
  wearCrown: boolean;
  goldRodUnlocked: boolean;
  useGoldRod: boolean;
  dexCounts: Record<FishingCatchId, number>;
}

export type FishingMenuCommand =
  | { action: 'start' }
  | { action: 'stop' }
  | { action: 'set-reel-mode'; mode: FishingReelMode }
  | { action: 'set-play-mode'; mode: FishingPlayMode }
  | { action: 'set-scene'; sceneId: FishingSceneId }
  | { action: 'set-typing-count'; enabled: boolean }
  | { action: 'exchange-treat'; flavor: FishingTreatFlavor }
  | { action: 'feed-treat'; flavor: FishingTreatFlavor }
  | { action: 'toggle-crown'; wear?: boolean }
  | { action: 'toggle-gold-rod'; use?: boolean }
  | { action: 'summon-test'; catchId?: FishingCatchId };

export interface DesktopFishingCallbacks {
  onSnapshotChange(snapshot: FishingSnapshot): void;
  onStartTreatFeeding(flavor: FishingTreatFlavor): void;
  onExitRequested(): void;
  onWearCrownChange(wear: boolean): void;
  onDragWindowRequested?: () => void;
  isSoundMuted(): boolean;
  getSoundVolume(): number;
}

export interface FishingVisualBounds {
  left: number;
  right: number;
}

export interface DesktopFishingLike {
  isActive(): boolean;
  getSnapshot(): FishingSnapshot;
  getVisualHorizontalBounds?(): FishingVisualBounds | null;
  start(): void;
  stop(): void;
  dispose(): void;
  applySnapshotFromStore(snap: FishingSnapshot): void;
  notifyEarnedCast(gainedCasts?: number): void;
  setReelMode(mode: FishingReelMode): void;
  setPlayMode(mode: FishingPlayMode): void;
  setSceneId(sceneId: FishingSceneId): void;
  setTypingCountEnabled(enabled: boolean): void;
  exchangeTreat(flavor: FishingTreatFlavor): boolean;
  feedTreat(flavor: FishingTreatFlavor): boolean;
  onTreatFeedingFinished(completed: boolean): void;
  setWearCrown(wear: boolean): void;
  setUseGoldRod(use: boolean): void;
  triggerBite(forcedId?: FishingCatchId): void;
  handleMenuCommand(cmd: FishingMenuCommand): void;
  onDisplaySleep?(sleeping: boolean): void;
  refreshLocale?(): void;
}

export const DEFAULT_FISHING_SNAPSHOT: FishingSnapshot = {
  active: false,
  playMode: 'companion',
  reelMode: 'bar',
  sceneId: 'boat',
  typingCountEnabled: false,
  keysPerCast: KEYS_PER_FISHING_CAST,
  typingProgress: 0,
  typingTotalKeys: 0,
  fishingCasts: INITIAL_FISHING_CASTS,
  caughtCount: 0,
  perfectCount: 0,
  luckyCastsLeft: 0,
  ingredients: {
    chicken: 0,
    salmon: 0,
    lobster: 0,
  },
  treatBag: {
    chicken: 2,
    salmon: 2,
    lobster: 2,
  },
  crownUnlocked: false,
  wearCrown: false,
  goldRodUnlocked: false,
  useGoldRod: false,
  dexCounts: {
    drumstick: 0,
    salmon: 0,
    lobster: 0,
    crown: 0,
  },
};

export function normalizeFishingTreatFlavor(raw: unknown): FishingTreatFlavor {
  if (raw === 'salmon' || raw === 'lobster') return raw;
  return 'chicken';
}

export function normalizeFishingSceneId(_raw: unknown): FishingSceneId {
  // Deep-Sea Sailboat ('boat') is the sole active production scene (lotus & ice backed up locally).
  return 'boat';
}

export const FISHING_STORAGE_KEY = 'kurocat_fishing_v1';
const DEV_TEST_CASTS_GRANT_KEY = 'kurocat_dev_fishing_casts_1000_v1';

export function cloneFishingSnapshot(snap: FishingSnapshot): FishingSnapshot {
  const crownUnlocked = Boolean(snap.crownUnlocked);
  const goldRodUnlocked = Boolean(snap.goldRodUnlocked || crownUnlocked);
  return {
    ...snap,
    reelMode: 'bar',
    sceneId: normalizeFishingSceneId(snap.sceneId),
    typingCountEnabled: Boolean(snap.typingCountEnabled),
    keysPerCast: KEYS_PER_FISHING_CAST,
    crownUnlocked,
    wearCrown: Boolean(crownUnlocked && snap.wearCrown),
    goldRodUnlocked,
    useGoldRod: goldRodUnlocked ? (typeof snap.useGoldRod === 'boolean' ? snap.useGoldRod : true) : false,
    ingredients: { ...snap.ingredients },
    treatBag: { ...snap.treatBag },
    dexCounts: { ...snap.dexCounts },
  };
}

export function loadFishingSnapshot(): FishingSnapshot {
  const base = cloneFishingSnapshot(DEFAULT_FISHING_SNAPSHOT);
  try {
    const raw = window.localStorage.getItem(FISHING_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<FishingSnapshot>;
      if (p.playMode === 'companion' || p.playMode === 'manual') base.playMode = p.playMode;
      base.reelMode = 'bar';
      base.sceneId = normalizeFishingSceneId(p.sceneId);
      base.typingCountEnabled = Boolean(p.typingCountEnabled);
      base.keysPerCast = KEYS_PER_FISHING_CAST;
      if (typeof p.typingProgress === 'number' && Number.isFinite(p.typingProgress)) {
        base.typingProgress = Math.max(0, Math.min(KEYS_PER_FISHING_CAST - 1, Math.floor(p.typingProgress)));
      }
      if (typeof p.typingTotalKeys === 'number' && Number.isFinite(p.typingTotalKeys)) {
        base.typingTotalKeys = Math.max(0, Math.floor(p.typingTotalKeys));
      }
      if (typeof p.fishingCasts === 'number' && Number.isFinite(p.fishingCasts)) {
        base.fishingCasts = Math.max(0, Math.floor(p.fishingCasts));
      }
      if (typeof p.caughtCount === 'number' && Number.isFinite(p.caughtCount)) {
        base.caughtCount = Math.max(0, Math.floor(p.caughtCount));
      }
      if (typeof p.perfectCount === 'number' && Number.isFinite(p.perfectCount)) {
        base.perfectCount = Math.max(0, Math.floor(p.perfectCount));
      }
      if (typeof p.luckyCastsLeft === 'number' && Number.isFinite(p.luckyCastsLeft)) {
        base.luckyCastsLeft = Math.max(0, Math.floor(p.luckyCastsLeft));
      }
      if (p.treatBag && typeof p.treatBag === 'object') {
        for (const flv of ['chicken', 'salmon', 'lobster'] as const) {
          const v = (p.treatBag as Partial<Record<FishingTreatFlavor, unknown>>)[flv];
          if (typeof v === 'number' && Number.isFinite(v)) base.treatBag[flv] = Math.max(0, Math.floor(v));
        }
      }
      // Auto-convert any legacy saved ingredients directly into ready-to-feed treats
      if (p.ingredients && typeof p.ingredients === 'object') {
        for (const flv of ['chicken', 'salmon', 'lobster'] as const) {
          const v = (p.ingredients as Partial<Record<FishingTreatFlavor, unknown>>)[flv];
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
            base.treatBag[flv] += Math.floor(v);
          }
          base.ingredients[flv] = 0;
        }
      }
      if (typeof p.crownUnlocked === 'boolean') base.crownUnlocked = p.crownUnlocked;
      if (typeof p.wearCrown === 'boolean') base.wearCrown = base.crownUnlocked && p.wearCrown;
      base.goldRodUnlocked = Boolean(p.goldRodUnlocked || base.crownUnlocked);
      base.useGoldRod = base.goldRodUnlocked
        ? typeof p.useGoldRod === 'boolean'
          ? p.useGoldRod
          : true
        : false;
      if (p.dexCounts && typeof p.dexCounts === 'object') {
        for (const id of ['drumstick', 'salmon', 'lobster', 'crown'] as const) {
          const v = (p.dexCounts as Partial<Record<FishingCatchId, unknown>>)[id];
          if (typeof v === 'number' && Number.isFinite(v)) base.dexCounts[id] = Math.max(0, Math.floor(v));
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  base.active = false;
  const grantCastsTarget =
    ENV_TEST_CASTS_GRANT > 0 ? ENV_TEST_CASTS_GRANT : import.meta.env.DEV ? 1000 : 0;
  if (grantCastsTarget > 0) {
    const grantKey =
      ENV_TEST_CASTS_GRANT > 0
        ? `kurocat_test_fishing_casts_${grantCastsTarget}_v1`
        : DEV_TEST_CASTS_GRANT_KEY;
    try {
      if (window.localStorage.getItem(grantKey) !== '1') {
        base.fishingCasts = Math.max(grantCastsTarget, base.fishingCasts);
        window.localStorage.setItem(grantKey, '1');
        saveFishingSnapshot(base);
      }
    } catch {
      base.fishingCasts = Math.max(grantCastsTarget, base.fishingCasts);
    }
  }
  return base;
}

export function saveFishingSnapshot(snap: FishingSnapshot): void {
  try {
    const persisted = cloneFishingSnapshot(snap);
    persisted.active = false;
    window.localStorage.setItem(FISHING_STORAGE_KEY, JSON.stringify(persisted));
  } catch {
    // ignore storage errors
  }
}

const MODIFIER_OR_SYSTEM_VK_SET = new Set<number>([
  0x09, // Tab
  0x10, // Shift
  0x11, // Control
  0x12, // Alt / Option
  0x13, // Pause
  0x14, // CapsLock
  0x1b, // Escape
  0x2c, // PrintScreen
  0x5b, // Left Win / Command
  0x5c, // Right Win / Command
  0x5d, // Context Menu / Apps
  0x90, // NumLock
  0x91, // ScrollLock
  0xa0, // Left Shift
  0xa1, // Right Shift
  0xa2, // Left Control
  0xa3, // Right Control
  0xa4, // Left Alt / Option
  0xa5, // Right Alt / Option
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, // Browser keys
  0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb2, 0xb3, // Volume / Media keys
  0xb4, 0xb5, 0xb6, 0xb7, // App launch keys
]);

/** Excludes bare modifier / lock / system / media keys from typing count. */
export function isModifierVk(vk: number): boolean {
  return MODIFIER_OR_SYSTEM_VK_SET.has(vk);
}

/**
 * Strictly opt-in (off by default): ignores all keystrokes unless `snap.typingCountEnabled === true`,
 * and always ignores key-repeats, modifier keys, and ANY input during password privacy mode!
 * Returns how many new fishing casts were earned (+1 per 500 real keystrokes).
 */
export function recordTypingKeyOnSnapshot(
  snap: FishingSnapshot,
  opts: { vk?: number; repeat?: boolean; privacyActive: boolean; count?: number },
): number {
  if (!snap.typingCountEnabled || opts.privacyActive || opts.repeat) return 0;
  if (typeof opts.vk === 'number' && isModifierVk(opts.vk)) return 0;
  const n = Math.max(1, Math.floor(opts.count ?? 1));
  snap.typingTotalKeys += n;
  snap.typingProgress += n;
  const per = Math.max(1, snap.keysPerCast || KEYS_PER_FISHING_CAST);
  let gained = 0;
  while (snap.typingProgress >= per) {
    snap.typingProgress -= per;
    snap.fishingCasts += 1;
    gained += 1;
  }
  return gained;
}
