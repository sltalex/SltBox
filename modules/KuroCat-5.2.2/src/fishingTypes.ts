export type FishingCatchId = 'drumstick' | 'salmon' | 'lobster' | 'crown';
export type FishingTreatFlavor = 'chicken' | 'salmon' | 'lobster';
export type FishingReelMode = 'bar' | 'wheel';
export type FishingPlayMode = 'companion' | 'manual';
export type FishingRuleMode = 'casual' | 'focus';
export type FishingSceneId = 'lotus' | 'boat' | 'ice';

export const KEYS_PER_FISHING_CAST = 500;
export const INITIAL_FISHING_CASTS = 5;
export const CROWN_BONUS_CASTS = 20;
/** Casual mode: unlimited casts, slower 10–15s random bite wait. */
export const CASUAL_BITE_WAIT_MIN_S = 10.0;
export const CASUAL_BITE_WAIT_MAX_S = 15.0;
/** Focus (anti-slack) mode: 500 key+mouse inputs = 1 cast, unchanged 6–10s bite wait. */
export const FOCUS_BITE_WAIT_MIN_S = 6.0;
export const FOCUS_BITE_WAIT_MAX_S = 10.0;
/** Optional debug flag: removes cast count limit & enables target fish picker for hands-on testing. */
export const FISHING_UNLIMITED_CASTS_TEST = false;

const ENV_TEST_CASTS_RAW = Number(import.meta.env?.VITE_FISHING_TEST_CASTS ?? 0);
const ENV_TEST_CASTS_GRANT =
  Number.isFinite(ENV_TEST_CASTS_RAW) && ENV_TEST_CASTS_RAW > 0 ? Math.floor(ENV_TEST_CASTS_RAW) : 0;

/** Enables target-fish picker & instant-bite button on the fishing toolbar (off in production builds). */
export const FISHING_TEST_PICKER_ENABLED =
  FISHING_UNLIMITED_CASTS_TEST ||
  import.meta.env?.VITE_FISHING_TEST_PICKER === '1' ||
  import.meta.env?.VITE_FISHING_TEST_PICKER === 'true';

export interface FishingSnapshot {
  active: boolean;
  ruleMode: FishingRuleMode;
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
  | { action: 'set-rule-mode'; mode: FishingRuleMode }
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
  /** Returns true when a Skin Plaza / wardrobe headTop accessory is worn so the temporary fishing straw hat yields cleanly. */
  hasCustomHeadAccessory?: () => boolean;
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
  setRuleMode(mode: FishingRuleMode): void;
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
  ruleMode: 'casual',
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

export function normalizeFishingRuleMode(
  raw: unknown,
  _legacyTypingEnabled?: unknown,
): FishingRuleMode {
  if (raw === 'focus' || raw === 'anti_slack' || raw === 'anti-slack') return 'focus';
  // Default all new installs and upgrading legacy snapshots (without explicit ruleMode) to 'casual'!
  return 'casual';
}

export function isFishingUnlimitedCasts(
  snap: Pick<FishingSnapshot, 'ruleMode'>,
): boolean {
  return FISHING_UNLIMITED_CASTS_TEST || snap.ruleMode === 'casual';
}

export function rollFishingWaitDuration(
  ruleMode: FishingRuleMode,
  luckyCastsLeft = 0,
  rng: () => number = Math.random,
): number {
  const u = Math.max(0, Math.min(1, rng()));
  const base =
    ruleMode === 'casual'
      ? CASUAL_BITE_WAIT_MIN_S + u * (CASUAL_BITE_WAIT_MAX_S - CASUAL_BITE_WAIT_MIN_S)
      : FOCUS_BITE_WAIT_MIN_S + u * (FOCUS_BITE_WAIT_MAX_S - FOCUS_BITE_WAIT_MIN_S);
  return base * (luckyCastsLeft > 0 ? 0.8 : 1.0);
}

export function normalizeFishingTreatFlavor(raw: unknown): FishingTreatFlavor {
  if (raw === 'salmon' || raw === 'lobster') return raw;
  return 'chicken';
}

export function getFishingTreatStock(
  snap: Pick<FishingSnapshot, 'treatBag' | 'ingredients'>,
  flavor: unknown,
): number {
  const flv = normalizeFishingTreatFlavor(flavor);
  const bag = Math.max(0, Math.floor(Number(snap.treatBag?.[flv] ?? 0) || 0));
  const ing = Math.max(0, Math.floor(Number(snap.ingredients?.[flv] ?? 0) || 0));
  return bag + ing;
}

export function hasFishingTreatStock(
  snap: Pick<FishingSnapshot, 'treatBag' | 'ingredients'>,
  flavor: unknown,
): boolean {
  return getFishingTreatStock(snap, flavor) >= 1;
}

/**
 * Consumes 1 treat of `flavor` ONLY after feeding actually succeeds (#239).
 * Returns `true` if a treat was deducted from `treatBag` (or legacy `ingredients`).
 */
export function consumeFishingTreatOnSnapshot(
  snap: Pick<FishingSnapshot, 'treatBag' | 'ingredients'>,
  flavor: unknown,
): boolean {
  const flv = normalizeFishingTreatFlavor(flavor);
  if (snap.treatBag[flv] >= 1) {
    snap.treatBag[flv] -= 1;
    return true;
  }
  if (snap.ingredients[flv] >= 1) {
    snap.ingredients[flv] -= 1;
    return true;
  }
  return false;
}

export function normalizeFishingSceneId(_raw: unknown): FishingSceneId {
  // Deep-Sea Sailboat ('boat') is the sole active production scene (lotus & ice backed up locally).
  return 'boat';
}

export const FISHING_STORAGE_KEY = 'kurocat_fishing_v1';
const DEV_TEST_CASTS_GRANT_KEY = 'kurocat_dev_fishing_casts_1000_v1';

export function cloneFishingSnapshot(snap: FishingSnapshot): FishingSnapshot {
  const ruleMode = normalizeFishingRuleMode(snap.ruleMode, snap.typingCountEnabled);
  const dexCounts = { ...snap.dexCounts };
  const crownUnlocked = Boolean(snap.crownUnlocked || (dexCounts.crown ?? 0) > 0);
  const goldRodUnlocked = Boolean(snap.goldRodUnlocked || crownUnlocked);
  return {
    ...snap,
    ruleMode,
    reelMode: 'bar',
    sceneId: normalizeFishingSceneId(snap.sceneId),
    typingCountEnabled: ruleMode === 'focus',
    keysPerCast: KEYS_PER_FISHING_CAST,
    crownUnlocked,
    wearCrown: Boolean(crownUnlocked && snap.wearCrown),
    goldRodUnlocked,
    useGoldRod: goldRodUnlocked ? (typeof snap.useGoldRod === 'boolean' ? snap.useGoldRod : true) : false,
    ingredients: { ...snap.ingredients },
    treatBag: { ...snap.treatBag },
    dexCounts,
  };
}

function hasFishingProgress(snap: FishingSnapshot): boolean {
  return (
    snap.caughtCount > 0 ||
    snap.perfectCount > 0 ||
    snap.typingTotalKeys > 0 ||
    snap.typingProgress > 0 ||
    snap.crownUnlocked ||
    snap.goldRodUnlocked ||
    snap.dexCounts.drumstick > 0 ||
    snap.dexCounts.salmon > 0 ||
    snap.dexCounts.lobster > 0 ||
    snap.dexCounts.crown > 0
  );
}

/**
 * Normalizes an arbitrary persisted fishing payload (from `localStorage` or Rust
 * `get_fishing_state`) into a clean `FishingSnapshot` with monotonic invariants enforced
 * (e.g. `dexCounts.crown > 0` guarantees `crownUnlocked = true` and `goldRodUnlocked = true`).
 */
export function normalizeFishingSnapshot(raw: unknown): FishingSnapshot {
  const base = cloneFishingSnapshot(DEFAULT_FISHING_SNAPSHOT);
  if (raw && typeof raw === 'object') {
    const p = raw as Partial<FishingSnapshot>;
    if (p.playMode === 'companion' || p.playMode === 'manual') base.playMode = p.playMode;
    base.ruleMode = normalizeFishingRuleMode(p.ruleMode, p.typingCountEnabled);
    base.reelMode = 'bar';
    base.sceneId = normalizeFishingSceneId(p.sceneId);
    base.typingCountEnabled = base.ruleMode === 'focus';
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
    if (p.dexCounts && typeof p.dexCounts === 'object') {
      for (const id of ['drumstick', 'salmon', 'lobster', 'crown'] as const) {
        const v = (p.dexCounts as Partial<Record<FishingCatchId, unknown>>)[id];
        if (typeof v === 'number' && Number.isFinite(v)) base.dexCounts[id] = Math.max(0, Math.floor(v));
      }
    }
    const inferredCrown = base.dexCounts.crown > 0;
    const explicitCrown = Boolean(p.crownUnlocked);
    const explicitGoldRod = Boolean(p.goldRodUnlocked || explicitCrown);
    base.crownUnlocked = explicitCrown || inferredCrown;
    if (typeof p.wearCrown === 'boolean') base.wearCrown = base.crownUnlocked && p.wearCrown;
    base.goldRodUnlocked = explicitGoldRod || base.crownUnlocked;
    base.useGoldRod = base.goldRodUnlocked
      ? typeof p.useGoldRod === 'boolean' && (explicitGoldRod || p.useGoldRod)
        ? p.useGoldRod
        : true
      : false;
  }
  base.active = false;
  return base;
}

/**
 * Monotonically merges two fishing snapshots (`a` = existing/base, `b` = incoming/newer):
 * - Sticky unlocks (`crownUnlocked`, `goldRodUnlocked`, also inferred when `dexCounts.crown > 0`)
 * - Monotonic counters (`caughtCount`, `perfectCount`, `typingTotalKeys`, `dexCounts[*]`)
 * - Authoritative user state (`treatBag`, `wearCrown`, `useGoldRod`, `ruleMode`, `playMode`,
 *   `fishingCasts`, `typingProgress`, `luckyCastsLeft`) taken from `b`, UNLESS `b` is an
 *   unhydrated zero-progress default while `a` already has real progress.
 */
export function mergeFishingSnapshots(
  a: FishingSnapshot,
  b: FishingSnapshot,
): FishingSnapshot {
  const existing = normalizeFishingSnapshot(a);
  const incoming = normalizeFishingSnapshot(b);
  const existingHasProgress = hasFishingProgress(existing);
  const incomingHasProgress = hasFishingProgress(incoming);
  const preferExistingMutable = existingHasProgress && !incomingHasProgress;
  const auth = preferExistingMutable ? existing : incoming;

  const dexCounts: Record<FishingCatchId, number> = {
    drumstick: Math.max(existing.dexCounts.drumstick, incoming.dexCounts.drumstick),
    salmon: Math.max(existing.dexCounts.salmon, incoming.dexCounts.salmon),
    lobster: Math.max(existing.dexCounts.lobster, incoming.dexCounts.lobster),
    crown: Math.max(existing.dexCounts.crown, incoming.dexCounts.crown),
  };

  const crownUnlocked = Boolean(
    existing.crownUnlocked || incoming.crownUnlocked || dexCounts.crown > 0,
  );
  const goldRodUnlocked = Boolean(
    existing.goldRodUnlocked || incoming.goldRodUnlocked || crownUnlocked,
  );

  const wearCrown = crownUnlocked
    ? auth.crownUnlocked
      ? auth.wearCrown
      : existing.crownUnlocked
        ? existing.wearCrown
        : incoming.crownUnlocked
          ? incoming.wearCrown
          : false
    : false;

  const useGoldRod = goldRodUnlocked
    ? auth.goldRodUnlocked
      ? auth.useGoldRod
      : existing.goldRodUnlocked
        ? existing.useGoldRod
        : incoming.goldRodUnlocked
          ? incoming.useGoldRod
          : true
    : false;

  const ruleMode = auth.ruleMode;
  return {
    active: Boolean(a.active || b.active),
    ruleMode,
    playMode: auth.playMode,
    reelMode: 'bar',
    sceneId: normalizeFishingSceneId(auth.sceneId),
    typingCountEnabled: ruleMode === 'focus',
    keysPerCast: KEYS_PER_FISHING_CAST,
    typingProgress: auth.typingProgress,
    typingTotalKeys: Math.max(existing.typingTotalKeys, incoming.typingTotalKeys),
    fishingCasts: auth.fishingCasts,
    caughtCount: Math.max(existing.caughtCount, incoming.caughtCount),
    perfectCount: Math.max(existing.perfectCount, incoming.perfectCount),
    luckyCastsLeft: auth.luckyCastsLeft,
    ingredients: { chicken: 0, salmon: 0, lobster: 0 },
    treatBag: { ...auth.treatBag },
    crownUnlocked,
    wearCrown,
    goldRodUnlocked,
    useGoldRod,
    dexCounts,
  };
}

export function loadFishingSnapshot(): FishingSnapshot {
  let base = cloneFishingSnapshot(DEFAULT_FISHING_SNAPSHOT);
  try {
    const raw = window.localStorage.getItem(FISHING_STORAGE_KEY);
    if (raw) {
      base = normalizeFishingSnapshot(JSON.parse(raw));
    }
  } catch {
    // ignore storage errors
  }
  base.active = false;
  const grantCastsTarget =
    ENV_TEST_CASTS_GRANT > 0 ? ENV_TEST_CASTS_GRANT : import.meta.env?.DEV ? 1000 : 0;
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
 * Strictly opt-in (off in default Casual mode, auto-enabled in Focus / anti-slack mode):
 * ignores all input unless `snap.ruleMode === 'focus' && snap.typingCountEnabled === true`,
 * and always ignores key-repeats, bare modifier/system keys, and ANY input during password privacy mode!
 * Counts both real keyboard presses (`kind: 'key'`) and mouse clicks (`kind: 'mouse'`).
 * Returns how many new fishing casts were earned (+1 per 500 inputs).
 */
export function recordTypingKeyOnSnapshot(
  snap: FishingSnapshot,
  opts: { vk?: number; repeat?: boolean; privacyActive: boolean; count?: number; kind?: 'key' | 'mouse' },
): number {
  if (snap.ruleMode !== 'focus' || !snap.typingCountEnabled || opts.privacyActive || opts.repeat) return 0;
  const inputKind = opts.kind ?? 'key';
  if (inputKind === 'key' && typeof opts.vk === 'number' && isModifierVk(opts.vk)) return 0;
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
