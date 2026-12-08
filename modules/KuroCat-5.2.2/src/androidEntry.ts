import type { KuroCatEngine } from './catEngine';
import type { CollarColorId, KuroCatEngine3D } from './catEngine3d';
import { buildNameTagConfigForCat, type CatNameTagMap } from './catNameTag';
import type { DesktopFishingController } from './fishingDesktop';
import type { DesktopFishingController2D } from './fishingDesktop2d';
import {
  cloneFishingSnapshot,
  consumeFishingTreatOnSnapshot,
  hasFishingTreatStock,
  loadFishingSnapshot,
  mergeFishingSnapshots,
  normalizeFishingRuleMode,
  normalizeFishingSnapshot,
  recordTypingKeyOnSnapshot,
  saveFishingSnapshot,
  type DesktopFishingCallbacks,
  type DesktopFishingLike,
  type FishingPlayMode,
  type FishingRuleMode,
  type FishingSnapshot,
} from './fishingTypes';
import { getActiveLocale, onLocaleLoaded, setActiveLocale, t } from './i18n';
import {
  loadKnittingPersisted,
  mergeKnittingPersisted,
  normalizeKnittingPersisted,
  saveKnittingPersisted,
  type KnittingPersistedState,
} from './knittingState';
import { DEFAULT_TAIL_KEY_IDS, type KeyboardOrientation, type TailKeyMode } from './tailKeyTypes';
import type { GamepadInputState } from './gamepadTypes';
import { BUILTIN_WEB_CATS } from './builtinCats';
import { isNonCatBreedId } from './catSkins';
import { catAudio } from './audio';
import {
  getKeyboardLayout,
  normalizeKeyboardLayout,
  resolveKeyByVk,
  type KeyboardLayoutId,
} from './keyboardLayout';
import type { TreatFlavor, TreatStatusSnapshot } from './treatTypes';

function normalizeTreatFlavor(raw: unknown): TreatFlavor {
  if (
    raw === 'chicken' ||
    raw === 'salmon' ||
    raw === 'lobster' ||
    raw === 'bonito' ||
    raw === 'tuna'
  ) {
    return raw;
  }
  return 'chicken';
}

type RenderMode = '2d' | '3d' | '3d-flat';
type ToggleAutoMode = 'auto' | 'on' | 'off';
type AndroidHostRole = 'preview' | 'overlay';

interface AndroidSettingsPayload {
  catBreed?: string;
  renderMode?: RenderMode;
  collarColor?: CollarColorId;
  catNameTags?: CatNameTagMap;
  language?: string;
  resolvedLocale?: string;
  laoWuHandover?: boolean;
  keyboardLayout?: KeyboardLayoutId;
  keyboardOrientation?: KeyboardOrientation;
  opacity?: number;
  showKeyBubbles?: boolean;
  soundEnabled?: boolean;
  typingSoundEnabled?: boolean;
  audioMuted?: boolean;
  privacyMode?: boolean;
  headphones?: boolean;
  tabletMode?: 'on' | 'off';
  gamepadMode?: ToggleAutoMode;
  tailKeyMode?: TailKeyMode;
  fpsCap?: number;
  showMouse?: boolean;
  treatFlavor?: TreatFlavor;
  hostRole?: AndroidHostRole;
  countTypingKeys?: boolean;
  fishingState?: Partial<FishingSnapshot>;
  knittingState?: Partial<KnittingPersistedState>;
}

const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement;
let canvas3d = document.getElementById('pet-canvas-3d') as HTMLCanvasElement;
const fishingHudCanvasEl = document.getElementById('fishing-hud-canvas') as HTMLCanvasElement | null;
const fishingTopBarEl = document.getElementById('fishing-top-bar') as HTMLElement | null;
const fishingCrownChoiceEl = document.getElementById('fishing-crown-choice') as HTMLElement | null;
const santaHatBubbleEl = document.getElementById('santa-hat-bubble') as HTMLDivElement | null;
const santaHatBubbleTextEl = document.getElementById('santa-hat-bubble-text') as HTMLSpanElement | null;
const btnSantaHatBubbleCloseEl = document.getElementById(
  'btn-santa-hat-bubble-close',
) as HTMLButtonElement | null;

let engine: KuroCatEngine | null = null;
let loading2dPromise: Promise<KuroCatEngine | null> | null = null;
let engine3d: KuroCatEngine3D | null = null;
let loading3dPromise: Promise<void> | null = null;
let webgl3dUnavailable = false;
let active3d = false;
let canvas3dDirty = false;
let dispose2dTimer: number | null = null;
let dispose3dTimer: number | null = null;
let initialSettingsReceived = false;
let memoryTrimmedOffscreen = false;
let displaySleeping = false;

const IDLE_2D_DISPOSE_MS = 12_000;
const IDLE_3D_DISPOSE_MS = 8_000;

// Natural alternating left/right home-row + occasional space/enter/backspace VKs
// used when Android Accessibility reports IME text-change deltas without physical keycodes.
const LEFT_HAND_VKS = [0x41, 0x53, 0x44, 0x46, 0x47, 0x51, 0x57, 0x45, 0x52, 0x54, 0x5a, 0x58, 0x43, 0x56];
const RIGHT_HAND_VKS = [0x48, 0x4a, 0x4b, 0x4c, 0x59, 0x55, 0x49, 0x4f, 0x50, 0x42, 0x4e, 0x4d];
const TAIL_TAILSLAP_VKS = [0x0d, 0x08, 0x20];

let burstStep = 0;
let petResetTimer: number | null = null;
let petAnimRaf: number | null = null;
let lastBreedId: string | null = null;
let lastLayout: KeyboardLayoutId | null = null;
let lastOrient: KeyboardOrientation | null = null;
let lastTailKeyMode: TailKeyMode | null = null;
let currentRenderMode: RenderMode = '2d';
let currentCollar: CollarColorId = 'none';
let currentLanguage: string | undefined;
let currentResolvedLocale: string | undefined;
let currentCatNameTags: CatNameTagMap | undefined;
let currentLaoWuHandover = true;
let currentTailKeyMode: TailKeyMode = 'smart';
let currentHeadphones = false;
let currentTabletOn = false;
let currentGamepadMode: ToggleAutoMode = 'auto';
let liveGamepadActive = false;
let currentShowMouse = true;
let currentFpsCap = 0;
let currentPrivacyMode = false;
let currentShowBubbles = true;
let currentSoundEnabled = true;
let currentAudioMuted = false;
let currentHostRole: AndroidHostRole = 'preview';
let currentCountTypingKeys = true;
let currentTreatFlavor: TreatFlavor = 'chicken';
let treatActive = false;
let suppressTreatEndSync = false;
let treatSessionId = 0;
let lastTreatFedCount2d = 0;
let lastTreatFedCount3d = 0;
let previewPettingActive = false;
let previewTouchStartedInTreat = false;
let currentSkin = BUILTIN_WEB_CATS[0];

// ---- 3D & 2D Sailboat Fishing State & Zero-Leak Controller Management ----
let fishingSnapshot: FishingSnapshot = loadFishingSnapshot();
let fishingController: DesktopFishingLike | null = null;
let fishingControllerKind: '3d' | '2d' | null = null;
let fishingControllerEngine: KuroCatEngine3D | KuroCatEngine | null = null;
let fishingLoading3dPromise: Promise<DesktopFishingController | null> | null = null;
let fishingLoading2dPromise: Promise<DesktopFishingController2D | null> | null = null;
let fishingPendingStart = false;
let fishingPersistTimer: number | null = null;
let suppressFishingHostSync = false;
let initialFishingSyncedFromHost = false;
let fishingHydrated = false;

// ---- Rest-Time 1.5h Santa Hat Knitting & One-Time Red-Heart Unlock Bubble ----
let knittingState: KnittingPersistedState = loadKnittingPersisted();
let lastKnittingHostSyncMs = 0;
let initialKnittingSyncedFromHost = false;
let knittingHydrated = false;

function shouldUseGamepadNow(): boolean {
  if (isNonCatBreedId(currentSkin.id)) return false;
  if (currentGamepadMode === 'on') return true;
  if (currentGamepadMode === 'off') return false;
  return liveGamepadActive;
}

function normalizeCollar(raw: unknown): CollarColorId {
  return raw === 'red' || raw === 'blue' || raw === 'pink' || raw === 'green' ? raw : 'none';
}

function normalizeRenderMode(raw: unknown): RenderMode {
  return raw === '3d' || raw === '3d-flat' ? raw : '2d';
}

function wants3DNow(): boolean {
  if (currentSkin.id === 'dafeiyu' || webgl3dUnavailable) return false;
  if (currentSkin.id === 'naiwa') return true;
  return currentRenderMode !== '2d';
}

function getActiveEngine(): KuroCatEngine | KuroCatEngine3D | null {
  return active3d && engine3d ? engine3d : engine;
}

function getActiveCanvas(): HTMLCanvasElement {
  return active3d && engine3d ? canvas3d : canvas;
}

function normalizedToClientPoint(nx: number, ny: number): { clientX: number; clientY: number } {
  const target = getActiveCanvas();
  const rect = target.getBoundingClientRect();
  const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
  const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
  return {
    clientX: rect.left + clampedX * (rect.width || target.clientWidth || 1),
    clientY: rect.top + clampedY * (rect.height || target.clientHeight || 1),
  };
}

interface KuroAndroidHostBridge {
  onTreatEnded?: () => void;
  onTreatEndedWithSession?: (sessionId: number) => void;
  onTreatSyncActive?: (active: boolean, sessionId: number) => void;
  getFishingStateJson?: () => string;
  onFishingStateChanged?: (json: string) => void;
  onFishingDragRequested?: () => void;
  getKnittingStateJson?: () => string;
  onKnittingStateChanged?: (json: string) => void;
  onSantaBubbleVisible?: (visible: boolean) => void;
  onMemoryTrimHint?: () => void;
}

function getAndroidHost(): KuroAndroidHostBridge | undefined {
  return (window as unknown as { KuroAndroidHost?: KuroAndroidHostBridge }).KuroAndroidHost;
}

function hasStrictFishingProgressGain(
  merged: FishingSnapshot,
  baseline: FishingSnapshot,
): boolean {
  return (
    merged.caughtCount > baseline.caughtCount ||
    merged.perfectCount > baseline.perfectCount ||
    merged.typingTotalKeys > baseline.typingTotalKeys ||
    (merged.crownUnlocked && !baseline.crownUnlocked) ||
    (merged.goldRodUnlocked && !baseline.goldRodUnlocked) ||
    merged.dexCounts.drumstick > baseline.dexCounts.drumstick ||
    merged.dexCounts.salmon > baseline.dexCounts.salmon ||
    merged.dexCounts.lobster > baseline.dexCounts.lobster ||
    merged.dexCounts.crown > baseline.dexCounts.crown
  );
}

function hasStrictKnittingProgressGain(
  merged: KnittingPersistedState,
  baseline: KnittingPersistedState,
): boolean {
  return (
    merged.totalSeconds > baseline.totalSeconds + 0.01 ||
    merged.sessionsCount > baseline.sessionsCount ||
    (merged.santaHatUnlocked && !baseline.santaHatUnlocked) ||
    (merged.santaHatBubbleDismissed && !baseline.santaHatBubbleDismissed)
  );
}

function hydrateProgressFromHostSync(): void {
  const host = getAndroidHost();
  if (!host) {
    fishingHydrated = true;
    knittingHydrated = true;
    return;
  }
  if (typeof host.getFishingStateJson === 'function') {
    try {
      const rawFishing = host.getFishingStateJson();
      if (rawFishing) {
        const parsed = JSON.parse(rawFishing) as Partial<FishingSnapshot>;
        const hostNorm = normalizeFishingSnapshot(parsed);
        const merged = mergeFishingSnapshots(fishingSnapshot, hostNorm);
        merged.active = false;
        fishingSnapshot = merged;
        fishingHydrated = true;
        saveFishingSnapshot(fishingSnapshot);
        if (hasStrictFishingProgressGain(fishingSnapshot, hostNorm)) {
          notifyHostFishingState(fishingSnapshot);
        }
      }
    } catch {
      // Fall back to setSettings() host hydration
    }
  }
  if (typeof host.getKnittingStateJson === 'function') {
    try {
      const rawKnitting = host.getKnittingStateJson();
      if (rawKnitting) {
        const parsed = JSON.parse(rawKnitting) as Partial<KnittingPersistedState>;
        const hostNorm = normalizeKnittingPersisted(parsed);
        knittingState = mergeKnittingPersisted(knittingState, hostNorm);
        knittingHydrated = true;
        saveKnittingPersisted(knittingState);
        if (hasStrictKnittingProgressGain(knittingState, hostNorm)) {
          notifyHostKnittingState(knittingState);
        }
      }
    } catch {
      // Fall back to setSettings() host hydration
    }
  }
}

function notifyHostMemoryTrimHint(): void {
  try {
    getAndroidHost()?.onMemoryTrimHint?.();
  } catch {
    // optional host bridge
  }
}

function notifyHostTreatEnded(sessionId?: number): void {
  try {
    const host = getAndroidHost();
    if (!host) return;
    if (typeof host.onTreatEndedWithSession === 'function' && typeof sessionId === 'number') {
      host.onTreatEndedWithSession(sessionId);
    } else {
      host.onTreatEnded?.();
    }
  } catch {
    // optional host bridge
  }
}

function notifyHostTreatSyncActive(active: boolean, sessionId?: number): void {
  try {
    const host = getAndroidHost();
    if (!host) return;
    if (typeof host.onTreatSyncActive === 'function') {
      host.onTreatSyncActive(
        Boolean(active),
        typeof sessionId === 'number' ? sessionId : treatSessionId,
      );
    }
  } catch {
    // optional host bridge
  }
}

function notifyHostFishingState(snap: FishingSnapshot): void {
  try {
    const host = getAndroidHost();
    if (!host || typeof host.onFishingStateChanged !== 'function') return;
    host.onFishingStateChanged(JSON.stringify(snap));
  } catch {
    // optional host bridge
  }
}

function syncFishingSnapshotToHost(immediate = false): void {
  if (getAndroidHost() && !fishingHydrated) return;
  const payload = cloneFishingSnapshot(fishingSnapshot);
  if (immediate) {
    if (fishingPersistTimer !== null) {
      window.clearTimeout(fishingPersistTimer);
      fishingPersistTimer = null;
    }
    saveFishingSnapshot(payload);
    notifyHostFishingState(payload);
  } else if (fishingPersistTimer === null) {
    fishingPersistTimer = window.setTimeout(() => {
      fishingPersistTimer = null;
      const latest = cloneFishingSnapshot(fishingSnapshot);
      saveFishingSnapshot(latest);
      notifyHostFishingState(latest);
    }, 450);
  }
}

function applyCrownVisibilityToEngines(): void {
  const visible = Boolean(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
  engine3d?.setCrownVisible(visible);
  engine?.setCrownVisible(visible);
}

function isSantaHatActive(): boolean {
  const crownActive = Boolean(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
  return Boolean(knittingState.santaHatUnlocked && knittingState.wearSantaHat && !crownActive);
}

function notifyHostKnittingState(state: KnittingPersistedState): void {
  try {
    const host = getAndroidHost();
    if (!host || typeof host.onKnittingStateChanged !== 'function') return;
    host.onKnittingStateChanged(JSON.stringify(normalizeKnittingPersisted(state)));
  } catch {
    // optional host bridge
  }
}

function syncKnittingStateToHost(force = false): void {
  if (getAndroidHost() && !knittingHydrated) return;
  const now = performance.now();
  if (!force && now - lastKnittingHostSyncMs < 15_000) return;
  lastKnittingHostSyncMs = now;
  const clean = normalizeKnittingPersisted(knittingState);
  knittingState = clean;
  saveKnittingPersisted(clean);
  notifyHostKnittingState(clean);
}

function syncSantaHatBubbleUI(): void {
  if (!santaHatBubbleEl) return;
  if (santaHatBubbleTextEl) {
    santaHatBubbleTextEl.textContent = t('knitting.unlock_bubble');
  }
  if (btnSantaHatBubbleCloseEl) {
    btnSantaHatBubbleCloseEl.setAttribute('aria-label', t('knitting.close_title'));
    btnSantaHatBubbleCloseEl.title = t('knitting.close_title');
  }
  const show = Boolean(
    knittingState.santaHatUnlocked &&
      !knittingState.santaHatBubbleDismissed &&
      !currentPrivacyMode &&
      !treatActive &&
      !fishingSnapshot.active,
  );
  const wasHidden = santaHatBubbleEl.classList.contains('hidden');
  santaHatBubbleEl.classList.toggle('hidden', !show);
  if (show !== !wasHidden) {
    try {
      getAndroidHost()?.onSantaBubbleVisible?.(show);
    } catch {
      // optional host bridge
    }
  }
}

function dismissSantaHatBubble(): void {
  if (knittingState.santaHatBubbleDismissed) {
    syncSantaHatBubbleUI();
    return;
  }
  knittingState = { ...knittingState, santaHatBubbleDismissed: true };
  engine3d?.setKnittingState({ santaHatBubbleDismissed: true });
  syncKnittingStateToHost(true);
  syncSantaHatBubbleUI();
}

function applySantaHatVisibilityToEngines(animate = false): void {
  if (engine3d) {
    if (animate) {
      engine3d.setSantaHatVisible(isSantaHatActive(), true);
    } else {
      engine3d.setKnittingState(knittingState);
    }
  }
  engine?.setSantaHatVisible(isSantaHatActive());
  syncSantaHatBubbleUI();
}

function mergeExternalKnittingState(raw: Partial<KnittingPersistedState> | null | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const next = mergeKnittingPersisted(knittingState, raw);
  const prevWear = knittingState.wearSantaHat;
  const prevUnlocked = knittingState.santaHatUnlocked;
  knittingState = next;
  knittingHydrated = true;
  saveKnittingPersisted(next);
  if (next.wearSantaHat && next.santaHatUnlocked && fishingSnapshot.wearCrown) {
    fishingSnapshot.wearCrown = false;
    applyCrownVisibilityToEngines();
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    syncFishingSnapshotToHost(true);
  }
  applySantaHatVisibilityToEngines(
    next.santaHatUnlocked === prevUnlocked && next.wearSantaHat !== prevWear,
  );
}

if (btnSantaHatBubbleCloseEl) {
  const onSantaClose = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    dismissSantaHatBubble();
  };
  btnSantaHatBubbleCloseEl.addEventListener('pointerdown', onSantaClose);
  btnSantaHatBubbleCloseEl.addEventListener('click', onSantaClose);
}

function mergeExternalFishingSnapshot(raw: Partial<FishingSnapshot> | null | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const keepActive = Boolean(fishingController?.isActive() || fishingSnapshot.active);
  const hasFullProgressFields =
    'dexCounts' in raw ||
    'caughtCount' in raw ||
    'crownUnlocked' in raw ||
    'goldRodUnlocked' in raw ||
    'treatBag' in raw ||
    'typingTotalKeys' in raw;
  const incoming = hasFullProgressFields
    ? normalizeFishingSnapshot(raw)
    : normalizeFishingSnapshot({
        ...fishingSnapshot,
        ...raw,
        ingredients: {
          ...fishingSnapshot.ingredients,
          ...(raw.ingredients || {}),
        },
        treatBag: {
          ...fishingSnapshot.treatBag,
          ...(raw.treatBag || {}),
        },
        dexCounts: {
          ...fishingSnapshot.dexCounts,
          ...(raw.dexCounts || {}),
        },
      });
  const merged = mergeFishingSnapshots(fishingSnapshot, incoming);
  merged.active = keepActive;
  fishingSnapshot = merged;
  fishingHydrated = true;
  saveFishingSnapshot(fishingSnapshot);
  if (
    knittingHydrated &&
    fishingSnapshot.crownUnlocked &&
    fishingSnapshot.wearCrown &&
    knittingState.wearSantaHat
  ) {
    knittingState = { ...knittingState, wearSantaHat: false };
    syncKnittingStateToHost(true);
    applySantaHatVisibilityToEngines(false);
  }
  applyCrownVisibilityToEngines();
  fishingController?.applySnapshotFromStore(fishingSnapshot);
}

hydrateProgressFromHostSync();

function onAndroidTreatFinished(flavor?: string): void {
  consumeFishingTreatOnSnapshot(fishingSnapshot, flavor ?? currentTreatFlavor);
  fishingSnapshot.luckyCastsLeft = 3;
  fishingController?.applySnapshotFromStore(fishingSnapshot);
  fishingController?.onTreatFeedingFinished(true);
  syncFishingSnapshotToHost(true);
}

function stopTreatEnginesSilently(): void {
  suppressTreatEndSync = true;
  try {
    engine?.stopTreatMode();
    engine3d?.stopTreatMode();
  } finally {
    suppressTreatEndSync = false;
  }
}

function handleTreatUpdate(source: '2d' | '3d', st: TreatStatusSnapshot): void {
  if (source === '2d' && st.fedCount > lastTreatFedCount2d) {
    lastTreatFedCount2d = st.fedCount;
    if (!st.autoDemo) {
      onAndroidTreatFinished(st.flavor);
    }
  } else if (source === '3d' && st.fedCount > lastTreatFedCount3d) {
    lastTreatFedCount3d = st.fedCount;
    if (!st.autoDemo) {
      onAndroidTreatFinished(st.flavor);
    }
  }

  if (suppressTreatEndSync) return;
  const isActiveSource = source === '3d' ? Boolean(active3d && engine3d) : !(active3d && engine3d);
  if (!isActiveSource) return;
  if (!st.active && treatActive) {
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
    syncSantaHatBubbleUI();
  }
}

function buildFishingCallbacks(): DesktopFishingCallbacks {
  return {
    onSnapshotChange(nextSnap) {
      const merged = mergeFishingSnapshots(fishingSnapshot, nextSnap);
      merged.active = Boolean(nextSnap.active);
      fishingSnapshot = merged;
      if (!suppressFishingHostSync) {
        syncFishingSnapshotToHost(true);
      }
    },
    onStartTreatFeeding(flavor) {
      stopFishingAndroid();
      if (currentSkin.id !== 'dafeiyu') {
        bridge.startTreat(flavor);
      }
    },
    onExitRequested() {
      stopFishingAndroid();
    },
    onWearCrownChange(wear) {
      const visible = Boolean(fishingSnapshot.crownUnlocked && wear);
      fishingSnapshot.wearCrown = visible;
      if (visible && knittingState.wearSantaHat) {
        knittingState = { ...knittingState, wearSantaHat: false };
        syncKnittingStateToHost(true);
        applySantaHatVisibilityToEngines(false);
      }
      applyCrownVisibilityToEngines();
      syncFishingSnapshotToHost(true);
    },
    onDragWindowRequested() {
      if (currentHostRole !== 'overlay') return;
      try {
        getAndroidHost()?.onFishingDragRequested?.();
      } catch {
        // optional host bridge
      }
    },
    isSoundMuted() {
      return currentAudioMuted || !currentSoundEnabled;
    },
    getSoundVolume() {
      return 1.0;
    },
  };
}

function disposeFishingController(handoff = false): void {
  const prevKind = fishingControllerKind;
  const wasActive = Boolean(fishingController?.isActive() || fishingSnapshot.active);
  if (fishingController) {
    suppressFishingHostSync = handoff;
    try {
      fishingController.dispose();
    } catch {
      // ignore dispose errors
    } finally {
      suppressFishingHostSync = false;
    }
    fishingController = null;
    fishingControllerKind = null;
    fishingControllerEngine = null;
  }
  if (prevKind === '3d' || prevKind === null) {
    engine3d?.setExternalRenderHook(null);
    if (prevKind === '3d') {
      engine3d?.onExternalResourcesDisposed();
    }
    canvas3d.classList.remove('fishing-mode');
  }
  if (prevKind === '2d' || prevKind === null) {
    engine?.setFishing2DHook(null);
    canvas.classList.remove('fishing-mode');
  }
  if (handoff) {
    fishingPendingStart = true;
    return;
  }
  fishingPendingStart = false;
  if (wasActive || fishingSnapshot.active) {
    fishingSnapshot.active = false;
    syncFishingSnapshotToHost(true);
  }
  syncSantaHatBubbleUI();
  if (prevKind !== null) {
    notifyHostMemoryTrimHint();
  }
}

function stopFishingAndroid(): void {
  disposeFishingController(false);
  syncSantaHatBubbleUI();
}

async function ensureFishingController3D(): Promise<DesktopFishingController | null> {
  if (!engine3d || !fishingHudCanvasEl || !fishingTopBarEl || !fishingCrownChoiceEl) {
    return null;
  }
  if (fishingController && fishingControllerKind === '3d' && fishingControllerEngine === engine3d) {
    return fishingController as DesktopFishingController;
  }
  if (fishingController) {
    disposeFishingController(false);
  }
  if (!fishingLoading3dPromise) {
    const targetEngine = engine3d;
    fishingLoading3dPromise = import('./fishingDesktop')
      .then(({ DesktopFishingController: Fishing3DCtor }) => {
        if (!engine3d || engine3d !== targetEngine || engine3d.isContextLost()) {
          return null;
        }
        const ctrl = new Fishing3DCtor(
          engine3d,
          fishingHudCanvasEl,
          fishingTopBarEl,
          fishingCrownChoiceEl,
          cloneFishingSnapshot(fishingSnapshot),
          buildFishingCallbacks(),
        );
        fishingController = ctrl;
        fishingControllerKind = '3d';
        fishingControllerEngine = engine3d;
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load 3D fishing module:', err);
        return null;
      })
      .finally(() => {
        fishingLoading3dPromise = null;
      });
  }
  return await fishingLoading3dPromise;
}

async function ensureFishingController2D(): Promise<DesktopFishingController2D | null> {
  if (!engine || !fishingHudCanvasEl || !fishingTopBarEl || !fishingCrownChoiceEl) {
    return null;
  }
  if (fishingController && fishingControllerKind === '2d' && fishingControllerEngine === engine) {
    return fishingController as DesktopFishingController2D;
  }
  if (fishingController) {
    disposeFishingController(false);
  }
  if (!fishingLoading2dPromise) {
    const targetEngine = engine;
    fishingLoading2dPromise = import('./fishingDesktop2d')
      .then(({ DesktopFishingController2D: Fishing2DCtor }) => {
        if (!engine || engine !== targetEngine) {
          return null;
        }
        const ctrl = new Fishing2DCtor(
          engine,
          fishingHudCanvasEl,
          fishingTopBarEl,
          fishingCrownChoiceEl,
          cloneFishingSnapshot(fishingSnapshot),
          buildFishingCallbacks(),
        );
        fishingController = ctrl;
        fishingControllerKind = '2d';
        fishingControllerEngine = engine;
        return ctrl;
      })
      .catch((err) => {
        console.error('[KuroCat-Android] failed to load 2D fishing module:', err);
        return null;
      })
      .finally(() => {
        fishingLoading2dPromise = null;
      });
  }
  return await fishingLoading2dPromise;
}

async function startFishingAndroid(): Promise<void> {
  if (currentPrivacyMode || memoryTrimmedOffscreen) {
    fishingPendingStart = false;
    if (fishingSnapshot.active) {
      fishingSnapshot.active = false;
      syncFishingSnapshotToHost(true);
    }
    syncSantaHatBubbleUI();
    return;
  }
  cancelPetBurst();
  engine3d?.cancelHandover();
  if (treatActive) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
  }

  const use3d = wants3DNow();
  if (use3d) {
    if (!engine3d || !active3d) {
      fishingPendingStart = true;
      activateRenderEngine();
      return;
    }
    const ctrl = await ensureFishingController3D();
    if (!ctrl || !engine3d || !active3d || currentPrivacyMode || memoryTrimmedOffscreen) {
      fishingSnapshot.active = false;
      syncFishingSnapshotToHost(true);
      syncSantaHatBubbleUI();
      return;
    }
    ctrl.applySnapshotFromStore(fishingSnapshot);
    applyCrownVisibilityToEngines();
    engine3d.setExternalRenderHook((dt) => {
      ctrl.stepFrame(dt);
    });
    canvas3d.classList.add('fishing-mode');
    ctrl.start();
    fishingSnapshot = cloneFishingSnapshot(ctrl.getSnapshot());
    fishingSnapshot.active = true;
    syncFishingSnapshotToHost(true);
    syncSantaHatBubbleUI();
    return;
  }

  if (active3d || !engine) {
    fishingPendingStart = true;
    activateRenderEngine();
    const loaded = await ensureEngine2D();
    if (!loaded || wants3DNow() || currentPrivacyMode || memoryTrimmedOffscreen) {
      fishingPendingStart = false;
      fishingSnapshot.active = false;
      syncFishingSnapshotToHost(true);
      syncSantaHatBubbleUI();
      return;
    }
    canvas3d.classList.add('hidden');
    canvas.classList.remove('hidden');
    syncEngine2DState();
    if (!displaySleeping) {
      loaded.start();
    }
  }
  const ctrl2d = await ensureFishingController2D();
  if (!ctrl2d || !engine || active3d || currentPrivacyMode || memoryTrimmedOffscreen) {
    fishingSnapshot.active = false;
    syncFishingSnapshotToHost(true);
    syncSantaHatBubbleUI();
    return;
  }
  fishingPendingStart = false;
  ctrl2d.applySnapshotFromStore(fishingSnapshot);
  applyCrownVisibilityToEngines();
  canvas.classList.add('fishing-mode');
  ctrl2d.start();
  fishingSnapshot = cloneFishingSnapshot(ctrl2d.getSnapshot());
  fishingSnapshot.active = true;
  syncFishingSnapshotToHost(true);
  syncSantaHatBubbleUI();
}

function recordAndroidTypingKeys(
  count: number,
  vk?: number,
  repeat = false,
  kind: 'key' | 'mouse' = 'key',
): void {
  if (
    !currentCountTypingKeys ||
    fishingSnapshot.ruleMode !== 'focus' ||
    !fishingSnapshot.typingCountEnabled
  ) {
    return;
  }
  const prevProgress = fishingSnapshot.typingProgress;
  const prevTotal = fishingSnapshot.typingTotalKeys;
  const gained = recordTypingKeyOnSnapshot(fishingSnapshot, {
    vk,
    repeat,
    privacyActive: currentPrivacyMode,
    count,
    kind,
  });
  if (gained > 0) {
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    fishingController?.notifyEarnedCast(gained);
    syncFishingSnapshotToHost(true);
  } else if (
    fishingSnapshot.typingProgress !== prevProgress ||
    fishingSnapshot.typingTotalKeys !== prevTotal
  ) {
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    syncFishingSnapshotToHost(false);
  }
}

function setDisplaySleeping(sleeping: boolean): void {
  const next = Boolean(sleeping);
  if (displaySleeping === next) return;
  displaySleeping = next;
  fishingController?.onDisplaySleep?.(next);
  engine?.setDisplaySleeping(next);
  engine3d?.setDisplaySleeping(next);
  if (active3d && engine3d) {
    if (next) {
      engine3d.stop();
    } else if (wants3DNow() && !memoryTrimmedOffscreen) {
      engine3d.start();
    }
  }
  if (!next) {
    catAudio.onSystemResume();
  }
}

function buildCurrentNameTagConfig() {
  return buildNameTagConfigForCat({
    catId: currentSkin.id,
    customCatName: currentSkin.name,
    builtin: currentSkin.builtin !== false,
    collarColor: currentCollar,
    catNameTags: currentCatNameTags,
    locale: getActiveLocale(),
  });
}

function replaceCanvas3d(): HTMLCanvasElement {
  const old = canvas3d;
  const fresh = document.createElement('canvas');
  fresh.id = 'pet-canvas-3d';
  fresh.className = old.className;
  fresh.style.opacity = old.style.opacity;
  old.replaceWith(fresh);
  canvas3d = fresh;
  canvas3dDirty = false;
  return fresh;
}

function cancelPending3dDispose(): void {
  if (dispose3dTimer !== null) {
    window.clearTimeout(dispose3dTimer);
    dispose3dTimer = null;
  }
}

function disposeEngine3D(): void {
  cancelPending3dDispose();
  if (fishingControllerKind === '3d') {
    disposeFishingController(false);
  }
  if (!engine3d) return;
  const old = engine3d;
  engine3d = null;
  active3d = false;
  lastTreatFedCount3d = 0;
  old.onDeepSleep = null;
  old.onTreatUpdate = null;
  old.onKnittingChange = null;
  old.dispose();
  replaceCanvas3d();
  canvas3d.classList.add('hidden');
}

function schedule3dDisposeIf2D(): void {
  cancelPending3dDispose();
  if (!engine3d || active3d || wants3DNow()) return;
  dispose3dTimer = window.setTimeout(() => {
    dispose3dTimer = null;
    if (engine3d && !active3d && !wants3DNow()) {
      disposeEngine3D();
      notifyHostMemoryTrimHint();
    }
  }, IDLE_3D_DISPOSE_MS);
}

function cancelPending2dDispose(): void {
  if (dispose2dTimer !== null) {
    window.clearTimeout(dispose2dTimer);
    dispose2dTimer = null;
  }
}

function disposeEngine2D(): void {
  cancelPending2dDispose();
  if (fishingControllerKind === '2d') {
    disposeFishingController(false);
  }
  if (!engine) return;
  const old = engine;
  engine = null;
  lastTreatFedCount2d = 0;
  old.onDeepSleep = null;
  old.onTreatUpdate = null;
  old.stop();
  old.releaseCachedResources();
  canvas.width = 1;
  canvas.height = 1;
  canvas.classList.add('hidden');
}

function schedule2dDisposeIf3D(): void {
  cancelPending2dDispose();
  if (!engine || !active3d || !wants3DNow()) return;
  dispose2dTimer = window.setTimeout(() => {
    dispose2dTimer = null;
    if (engine && active3d && wants3DNow()) {
      disposeEngine2D();
      notifyHostMemoryTrimHint();
    }
  }, IDLE_2D_DISPOSE_MS);
}

function syncEngine2DState(): void {
  if (!engine) return;
  engine.setRenderScale(1.0);
  engine.syncPrivacyLabel();
  engine.setCatAppearance(currentSkin.id, currentSkin);
  engine.setNameTag(buildCurrentNameTagConfig());
  engine.setCrownVisible(Boolean(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown));
  engine.setSantaHatVisible(isSantaHatActive());
  engine.setKeyboardConfig(lastLayout ?? '65', lastOrient ?? 'cat');
  engine.showKeyBubbles = currentShowBubbles;
  engine.setPrivacyMode(currentPrivacyMode);
  engine.setHeadphones(currentHeadphones && !isNonCatBreedId(currentSkin.id));
  engine.setTabletActive(currentTabletOn && !isNonCatBreedId(currentSkin.id));
  engine.setGamepadActive(shouldUseGamepadNow());
  engine.setTailKeyConfig(currentTailKeyMode, DEFAULT_TAIL_KEY_IDS);
  engine.setFpsCap(currentFpsCap === 30 ? 30 : 0);
  engine.setMouseVisible(currentShowMouse);
  engine.setDisplaySleeping(displaySleeping);
  engine.resize();
}

function ensureEngine2D(): Promise<KuroCatEngine | null> {
  if (engine) return Promise.resolve(engine);
  if (loading2dPromise) return loading2dPromise;
  loading2dPromise = import('./catEngine')
    .then(({ KuroCatEngine: Engine2DCtor }) => {
      loading2dPromise = null;
      if (engine) return engine;
      if (memoryTrimmedOffscreen || (wants3DNow() && engine3d)) return null;
      const created = new Engine2DCtor(canvas, { embedded: true, allowDeepSleepFreeze: true });
      lastTreatFedCount2d = 0;
      created.onTreatUpdate = (st) => handleTreatUpdate('2d', st);
      created.onDeepSleep = () => {
        notifyHostMemoryTrimHint();
      };
      engine = created;
      syncEngine2DState();
      return engine;
    })
    .catch((err) => {
      loading2dPromise = null;
      console.error('Android 2D chunk load failed:', err);
      return null;
    });
  return loading2dPromise;
}

function syncEngine3DState(prevSkinForHandover?: typeof currentSkin): void {
  if (!engine3d) return;
  const style = currentRenderMode === '3d-flat' ? '2d' : '3d';
  engine3d.setRenderStyle(style);
  if (
    prevSkinForHandover &&
    prevSkinForHandover.id !== currentSkin.id &&
    currentLaoWuHandover &&
    style === '3d' &&
    !fishingSnapshot.active &&
    !isNonCatBreedId(currentSkin.id) &&
    !isNonCatBreedId(prevSkinForHandover.id)
  ) {
    engine3d.transitionToSkin(currentSkin, prevSkinForHandover);
  } else {
    engine3d.setCatSkin(currentSkin);
  }
  engine3d.setCollar(isNonCatBreedId(currentSkin.id) ? 'none' : currentCollar);
  engine3d.setNameTag(buildCurrentNameTagConfig());
  engine3d.setCrownVisible(Boolean(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown));
  engine3d.setKnittingState(knittingState);
  engine3d.setKeyboardConfig(lastLayout ?? '65', lastOrient ?? 'cat', false);
  engine3d.showKeyBubbles = currentShowBubbles;
  engine3d.setPrivacyMode(currentPrivacyMode);
  engine3d.setHeadphones(currentHeadphones && !isNonCatBreedId(currentSkin.id));
  engine3d.setTabletActive(currentTabletOn && !isNonCatBreedId(currentSkin.id));
  engine3d.setGamepadActive(shouldUseGamepadNow());
  engine3d.setTailKeyConfig(currentTailKeyMode, DEFAULT_TAIL_KEY_IDS);
  engine3d.setFpsCap(currentFpsCap === 30 ? 30 : 0);
  engine3d.setDisplaySleeping(displaySleeping);
  engine3d.resize();
}

function activateRenderEngine(prevSkinForHandover?: typeof currentSkin): void {
  memoryTrimmedOffscreen = false;
  if (treatActive && (currentPrivacyMode || isNonCatBreedId(currentSkin.id))) {
    stopTreatEnginesSilently();
    treatActive = false;
    notifyHostTreatEnded(treatSessionId);
    syncSantaHatBubbleUI();
  }

  const want3d = wants3DNow();
  if (want3d) {
    const handoffFrom2d = fishingSnapshot.active && fishingControllerKind === '2d';
    if (handoffFrom2d) {
      disposeFishingController(true);
    }
    cancelPending3dDispose();
    if (engine3d && engine3d.isContextLost()) {
      disposeEngine3D();
    }
    if (!engine3d) {
      if (!loading3dPromise) {
        loading3dPromise = import('./catEngine3d')
          .then(({ KuroCatEngine3D: Engine3DCtor }) => {
            loading3dPromise = null;
            if (webgl3dUnavailable || memoryTrimmedOffscreen || !wants3DNow()) return;
            try {
              if (canvas3dDirty) {
                replaceCanvas3d();
              }
              canvas3dDirty = true;
              // Use embedded: false so 3D engine enables 10-min progressive 0-FPS deep sleep on mobile too!
              engine3d = new Engine3DCtor(canvas3d, { embedded: false });
              lastTreatFedCount3d = 0;
              engine3d.setRenderScale(1.0);
              engine3d.setDisplaySleeping(displaySleeping);
              engine3d.onTreatUpdate = (st) => handleTreatUpdate('3d', st);
              engine3d.onDeepSleep = () => {
                notifyHostMemoryTrimHint();
              };
              engine3d.setKnittingState(knittingState);
              engine3d.onKnittingChange = (snap, reason) => {
                knittingState = mergeKnittingPersisted(knittingState, snap);
                syncKnittingStateToHost(reason !== 'progress');
                if (reason === 'unlocked' || reason === 'hat') {
                  if (knittingState.wearSantaHat && fishingSnapshot.wearCrown) {
                    fishingSnapshot.wearCrown = false;
                    applyCrownVisibilityToEngines();
                    fishingController?.applySnapshotFromStore(fishingSnapshot);
                    syncFishingSnapshotToHost(true);
                  }
                  engine?.setSantaHatVisible(isSantaHatActive());
                  syncSantaHatBubbleUI();
                }
              };
              syncEngine3DState();
              activateRenderEngine();
            } catch (err) {
              console.warn('Android 3D WebGL unavailable, falling back to 2D:', err);
              webgl3dUnavailable = true;
              engine3d = null;
              replaceCanvas3d();
              activateRenderEngine();
            }
          })
          .catch((err) => {
            loading3dPromise = null;
            console.warn('Android 3D chunk load failed, falling back to 2D:', err);
            webgl3dUnavailable = true;
            activateRenderEngine();
          });
      }
      if (treatActive && engine) {
        const st2d = engine.getTreatStatus();
        if (st2d.active && st2d.flavor !== currentTreatFlavor) {
          engine.setTreatFlavor(currentTreatFlavor);
        }
      }
      return;
    }

    const was3d = active3d;
    const switched = !was3d;
    if (switched && engine) {
      suppressTreatEndSync = true;
      try {
        engine.stopTreatMode();
      } finally {
        suppressTreatEndSync = false;
      }
    }
    active3d = true;
    if (engine) {
      engine.stop();
      engine.releaseCachedResources();
    }
    canvas.classList.add('hidden');
    if (canvas.width > 1 || canvas.height > 1) {
      canvas.width = 1;
      canvas.height = 1;
    }
    canvas3d.classList.remove('hidden');
    syncEngine3DState(was3d ? prevSkinForHandover : undefined);
    if (!displaySleeping) {
      engine3d.start();
    }
    schedule2dDisposeIf3D();
    if (treatActive) {
      const st = engine3d.getTreatStatus();
      if (switched || !st.active) {
        suppressTreatEndSync = true;
        try {
          engine3d.startTreatMode(currentTreatFlavor);
        } finally {
          suppressTreatEndSync = false;
        }
      } else if (st.flavor !== currentTreatFlavor) {
        engine3d.setTreatFlavor(currentTreatFlavor);
      }
    }
    if (fishingPendingStart) {
      fishingPendingStart = false;
      void startFishingAndroid();
    }
  } else {
    const handoffFrom3d = fishingSnapshot.active && fishingControllerKind === '3d';
    if (handoffFrom3d) {
      disposeFishingController(true);
    }
    cancelPending2dDispose();
    const was3d = active3d;
    const switched = was3d;
    if (switched) {
      suppressTreatEndSync = true;
      try {
        engine3d?.stopTreatMode();
      } finally {
        suppressTreatEndSync = false;
      }
    }
    active3d = false;
    if (engine3d) {
      engine3d.stop();
    }
    canvas3d.classList.add('hidden');
    canvas.classList.remove('hidden');
    if (!engine) {
      void ensureEngine2D().then((loaded) => {
        if (!loaded || memoryTrimmedOffscreen || wants3DNow()) return;
        activateRenderEngine();
      });
      schedule3dDisposeIf2D();
      return;
    }
    engine.resize();
    if (!displaySleeping) {
      engine.start();
    }
    schedule3dDisposeIf2D();
    if (treatActive) {
      const st = engine.getTreatStatus();
      if (switched || !st.active) {
        suppressTreatEndSync = true;
        try {
          engine.startTreatMode(currentTreatFlavor);
        } finally {
          suppressTreatEndSync = false;
        }
      } else if (st.flavor !== currentTreatFlavor) {
        engine.setTreatFlavor(currentTreatFlavor);
      }
    }
    if (fishingPendingStart) {
      fishingPendingStart = false;
      void startFishingAndroid();
    }
  }
}

function computeKeySoundPan(vk: number): number {
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(lastLayout ?? '65');
  const spec = resolveKeyByVk(vk, kbLayout);
  if (!spec) return 0;
  const layout = getKeyboardLayout(kbLayout);
  const centerU = spec.uStart + spec.uWidth * 0.5;
  const normX = Math.max(0, Math.min(1, centerU / layout.totalUnits));
  return (normX * 2 - 1) * 0.35;
}

function tapVk(vk: number, delayMs: number, holdMs = 82, fromDirectClick = false): void {
  const fire = () => {
    if (!currentPrivacyMode) {
      catAudio.playKeyDown(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyDown(vk, false, fromDirectClick);
    else engine?.onKeyDown(vk, false, fromDirectClick);
    window.setTimeout(() => {
      if (!currentPrivacyMode) {
        catAudio.playKeyUp(vk, computeKeySoundPan(vk));
      }
      if (active3d && engine3d) engine3d.onKeyUp(vk);
      engine?.onKeyUp(vk);
    }, holdMs);
  };
  if (delayMs <= 0) fire();
  else window.setTimeout(fire, delayMs);
}

onLocaleLoaded(() => {
  engine3d?.syncPrivacyLabel();
  engine?.syncPrivacyLabel();
  syncSantaHatBubbleUI();
  if (fishingController?.isActive()) {
    fishingController.refreshLocale?.();
    fishingController.applySnapshotFromStore(fishingSnapshot);
  }
});

function applySettings(payload: AndroidSettingsPayload): void {
  if (!payload || typeof payload !== 'object') return;
  initialSettingsReceived = true;
  if (payload.hostRole === 'preview' || payload.hostRole === 'overlay') {
    currentHostRole = payload.hostRole;
    document.body.classList.toggle('kuro-preview-mode', currentHostRole === 'preview');
  }
  if (typeof payload.countTypingKeys === 'boolean') {
    currentCountTypingKeys = payload.countTypingKeys;
  }
  if (payload.language !== undefined) {
    currentLanguage = payload.language;
  }
  if (payload.resolvedLocale !== undefined) {
    currentResolvedLocale = payload.resolvedLocale;
  }
  setActiveLocale(currentLanguage, currentResolvedLocale);
  engine3d?.syncPrivacyLabel();
  engine?.syncPrivacyLabel();
  if (payload.catNameTags !== undefined) {
    currentCatNameTags = payload.catNameTags;
  }
  if (
    !initialFishingSyncedFromHost &&
    payload.fishingState &&
    typeof payload.fishingState === 'object'
  ) {
    initialFishingSyncedFromHost = true;
    const hostBaseline = normalizeFishingSnapshot(payload.fishingState);
    mergeExternalFishingSnapshot(payload.fishingState);
    if (hasStrictFishingProgressGain(fishingSnapshot, hostBaseline)) {
      notifyHostFishingState(fishingSnapshot);
    }
  }
  if (
    !initialKnittingSyncedFromHost &&
    payload.knittingState &&
    typeof payload.knittingState === 'object'
  ) {
    initialKnittingSyncedFromHost = true;
    const hostBaseline = normalizeKnittingPersisted(payload.knittingState);
    mergeExternalKnittingState(payload.knittingState);
    if (hasStrictKnittingProgressGain(knittingState, hostBaseline)) {
      notifyHostKnittingState(knittingState);
    }
  }
  syncSantaHatBubbleUI();

  const prevSkin = currentSkin;
  const breedId = payload.catBreed || lastBreedId || 'black';
  const skin = BUILTIN_WEB_CATS.find((c) => c.id === breedId) ?? BUILTIN_WEB_CATS[0];
  currentSkin = skin;
  let needsResize = false;

  if (payload.renderMode !== undefined) {
    const nextMode = normalizeRenderMode(payload.renderMode);
    if (nextMode !== currentRenderMode) {
      currentRenderMode = nextMode;
      if (nextMode !== '2d') webgl3dUnavailable = false;
    }
  }
  if (payload.collarColor !== undefined) {
    currentCollar = normalizeCollar(payload.collarColor);
  }
  if (typeof payload.laoWuHandover === 'boolean') {
    currentLaoWuHandover = payload.laoWuHandover;
  }
  if (payload.treatFlavor !== undefined) {
    currentTreatFlavor = normalizeTreatFlavor(payload.treatFlavor);
  }

  if (skin.id !== lastBreedId) {
    engine?.setCatAppearance(skin.id, skin);
    lastBreedId = skin.id;
    needsResize = true;
  }

  const nameTagCfg = buildCurrentNameTagConfig();
  engine?.setNameTag(nameTagCfg);
  applyCrownVisibilityToEngines();

  const layout: KeyboardLayoutId =
    payload.keyboardLayout !== undefined
      ? normalizeKeyboardLayout(payload.keyboardLayout)
      : (lastLayout ?? '65');
  const orient: KeyboardOrientation =
    payload.keyboardOrientation === 'viewer'
      ? 'viewer'
      : payload.keyboardOrientation === 'cat'
        ? 'cat'
        : (lastOrient ?? 'cat');
  if (layout !== lastLayout || orient !== lastOrient) {
    engine?.setKeyboardConfig(layout, orient);
    lastLayout = layout;
    lastOrient = orient;
    needsResize = true;
  }

  if (typeof payload.opacity === 'number' && Number.isFinite(payload.opacity)) {
    const clampedOpacity = Math.max(0.2, Math.min(1.0, payload.opacity));
    const opacityStr = clampedOpacity >= 0.999 ? '' : String(clampedOpacity);
    canvas.style.opacity = opacityStr;
    canvas3d.style.opacity = opacityStr;
  }
  if (typeof payload.showKeyBubbles === 'boolean') {
    currentShowBubbles = payload.showKeyBubbles;
    if (engine) engine.showKeyBubbles = currentShowBubbles;
  }
  if (typeof payload.audioMuted === 'boolean') {
    currentAudioMuted = payload.audioMuted;
  }
  if (typeof payload.soundEnabled === 'boolean') {
    currentSoundEnabled = payload.soundEnabled;
    catAudio.setEnabled(payload.soundEnabled);
  }
  if (typeof payload.typingSoundEnabled === 'boolean') {
    catAudio.setTypingSoundEnabled(payload.typingSoundEnabled);
  }
  if (typeof payload.privacyMode === 'boolean' && payload.privacyMode !== currentPrivacyMode) {
    currentPrivacyMode = payload.privacyMode;
    engine?.setPrivacyMode(currentPrivacyMode);
    if (currentPrivacyMode) {
      if (
        treatActive ||
        Boolean(engine?.getTreatStatus().active) ||
        Boolean(engine3d?.getTreatStatus().active)
      ) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
      }
      if (fishingSnapshot.active || fishingController?.isActive()) {
        stopFishingAndroid();
      }
    }
    syncSantaHatBubbleUI();
  }
  if (typeof payload.headphones === 'boolean') {
    currentHeadphones = payload.headphones;
  }
  engine?.setHeadphones(currentHeadphones && !isNonCatBreedId(skin.id));

  if (payload.tabletMode !== undefined) {
    currentTabletOn = payload.tabletMode === 'on';
  }
  engine?.setTabletActive(currentTabletOn && !isNonCatBreedId(skin.id));

  if (payload.gamepadMode !== undefined) {
    currentGamepadMode =
      payload.gamepadMode === 'on' || payload.gamepadMode === 'off' ? payload.gamepadMode : 'auto';
  }
  engine?.setGamepadActive(shouldUseGamepadNow());

  if (payload.tailKeyMode !== undefined) {
    const mode: TailKeyMode =
      payload.tailKeyMode === 'custom' ||
      payload.tailKeyMode === 'edge' ||
      payload.tailKeyMode === 'off'
        ? payload.tailKeyMode
        : 'smart';
    currentTailKeyMode = mode;
    if (mode !== lastTailKeyMode) {
      engine?.setTailKeyConfig(mode, DEFAULT_TAIL_KEY_IDS);
      lastTailKeyMode = mode;
    }
  } else if (lastTailKeyMode === null) {
    engine?.setTailKeyConfig(currentTailKeyMode, DEFAULT_TAIL_KEY_IDS);
    lastTailKeyMode = currentTailKeyMode;
  }

  if (payload.fpsCap !== undefined) {
    currentFpsCap = payload.fpsCap === 30 ? 30 : 0;
    engine?.setFpsCap(currentFpsCap);
  }

  if (typeof payload.showMouse === 'boolean' && payload.showMouse !== currentShowMouse) {
    currentShowMouse = payload.showMouse;
    engine?.setMouseVisible(currentShowMouse);
    needsResize = true;
  }

  activateRenderEngine(prevSkin);
  if (needsResize && !active3d) {
    engine?.resize();
  }
}

function cancelPetBurst(): void {
  const hadActive = petAnimRaf !== null || petResetTimer !== null;
  if (petAnimRaf !== null) {
    cancelAnimationFrame(petAnimRaf);
    petAnimRaf = null;
  }
  if (petResetTimer !== null) {
    window.clearTimeout(petResetTimer);
    petResetTimer = null;
  }
  if (hadActive) {
    if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
    else engine?.onWindowCursor(-1, -1, false, 'touch');
  }
}

function triggerPetBurst(): void {
  if (fishingSnapshot.active || fishingController?.isActive()) return;
  if (petAnimRaf !== null) {
    cancelAnimationFrame(petAnimRaf);
    petAnimRaf = null;
  }
  if (petResetTimer !== null) {
    window.clearTimeout(petResetTimer);
    petResetTimer = null;
  }
  const start = performance.now();
  const duration = 680;
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    const wave = Math.sin(t * Math.PI * 4.0) * 0.14;
    if (active3d && engine3d) engine3d.onWindowCursor(0.48 + wave, 0.36, true);
    else engine?.onWindowCursor(0.48 + wave, 0.36, true, 'touch');
    if (t < 1) {
      petAnimRaf = requestAnimationFrame(step);
    } else {
      petAnimRaf = null;
      petResetTimer = window.setTimeout(() => {
        petResetTimer = null;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      }, 320);
    }
  };
  petAnimRaf = requestAnimationFrame(step);
}

const bridge = {
  setSettings(payloadOrJson: AndroidSettingsPayload | string): void {
    try {
      const data =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as AndroidSettingsPayload)
          : payloadOrJson;
      applySettings(data);
    } catch (e) {
      console.error('KuroAndroid.setSettings error', e);
    }
  },

  setLocale(language?: string, resolvedLocale?: string): void {
    if (language !== undefined) currentLanguage = language;
    if (resolvedLocale !== undefined) currentResolvedLocale = resolvedLocale;
    setActiveLocale(currentLanguage, currentResolvedLocale);
    engine3d?.syncPrivacyLabel();
    engine?.syncPrivacyLabel();
    syncSantaHatBubbleUI();
    if (fishingController?.isActive()) {
      fishingController.refreshLocale?.();
      fishingController.applySnapshotFromStore(fishingSnapshot);
    }
  },

  setDisplaySleeping(sleeping: boolean): void {
    setDisplaySleeping(sleeping);
  },

  startFishing(): void {
    void startFishingAndroid();
  },

  stopFishing(): void {
    stopFishingAndroid();
  },

  setFishingRuleMode(mode: string): void {
    const next: FishingRuleMode = normalizeFishingRuleMode(mode);
    fishingSnapshot.ruleMode = next;
    fishingSnapshot.typingCountEnabled = next === 'focus';
    fishingController?.setRuleMode(next);
    syncFishingSnapshotToHost(true);
  },

  setFishingPlayMode(mode: string): void {
    const next: FishingPlayMode = mode === 'manual' ? 'manual' : 'companion';
    fishingSnapshot.playMode = next;
    fishingController?.setPlayMode(next);
    syncFishingSnapshotToHost(true);
  },

  setFishingTypingCount(enabled: boolean): void {
    this.setFishingRuleMode(enabled ? 'focus' : 'casual');
  },

  setWearCrown(wear: boolean): void {
    if (!fishingSnapshot.crownUnlocked) return;
    const next = Boolean(wear);
    fishingSnapshot.wearCrown = next;
    if (next && knittingState.wearSantaHat) {
      knittingState = { ...knittingState, wearSantaHat: false };
      syncKnittingStateToHost(true);
      applySantaHatVisibilityToEngines(false);
    }
    applyCrownVisibilityToEngines();
    if (fishingController) {
      fishingController.setWearCrown(next);
    } else {
      syncFishingSnapshotToHost(true);
    }
  },

  setWearSantaHat(wear: boolean): void {
    if (!knittingState.santaHatUnlocked) return;
    const next = Boolean(wear);
    knittingState = { ...knittingState, wearSantaHat: next };
    if (next && fishingSnapshot.wearCrown) {
      fishingSnapshot.wearCrown = false;
      applyCrownVisibilityToEngines();
      fishingController?.applySnapshotFromStore(fishingSnapshot);
      syncFishingSnapshotToHost(true);
    }
    syncKnittingStateToHost(true);
    applySantaHatVisibilityToEngines(true);
  },

  syncKnittingState(payloadOrJson: Partial<KnittingPersistedState> | string): void {
    try {
      const data =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as Partial<KnittingPersistedState>)
          : payloadOrJson;
      mergeExternalKnittingState(data);
    } catch (e) {
      console.error('KuroAndroid.syncKnittingState error', e);
    }
  },

  dismissSantaHatBubble(): void {
    dismissSantaHatBubble();
  },

  getKnittingStateJson(): string {
    return JSON.stringify(normalizeKnittingPersisted(knittingState));
  },

  setUseGoldRod(use: boolean): void {
    if (!fishingSnapshot.goldRodUnlocked) return;
    const next = Boolean(use);
    fishingSnapshot.useGoldRod = next;
    fishingController?.setUseGoldRod(next);
    syncFishingSnapshotToHost(true);
  },

  syncFishingState(payloadOrJson: Partial<FishingSnapshot> | string): void {
    try {
      const data =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as Partial<FishingSnapshot>)
          : payloadOrJson;
      mergeExternalFishingSnapshot(data);
    } catch (e) {
      console.error('KuroAndroid.syncFishingState error', e);
    }
  },

  getFishingStateJson(): string {
    return JSON.stringify(cloneFishingSnapshot(fishingSnapshot));
  },

  onTrimMemory(severe = false): void {
    if (severe) {
      memoryTrimmedOffscreen = true;
      cancelPetBurst();
      if (treatActive) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
        syncSantaHatBubbleUI();
      }
      if (fishingController || fishingSnapshot.active) {
        stopFishingAndroid();
      }
      disposeEngine3D();
      disposeEngine2D();
      return;
    }
    if (!fishingSnapshot.active && fishingController) {
      disposeFishingController(false);
    }
    if (active3d) {
      disposeEngine2D();
      engine3d?.releaseCachedResources();
    } else {
      disposeEngine3D();
      engine?.releaseCachedResources();
    }
  },

  onTypingBurst(count = 1, kind: 'char' | 'delete' | 'enter' | 'space' = 'char'): void {
    if (currentPrivacyMode) {
      if (active3d && engine3d) engine3d.onPrivacyTyping();
      else engine?.onPrivacyTyping();
      return;
    }
    const taps = Math.max(1, Math.min(4, Math.round(count)));
    recordAndroidTypingKeys(taps);
    if (fishingSnapshot.active || fishingController?.isActive()) {
      return;
    }
    for (let i = 0; i < taps; i++) {
      let vk: number;
      if (kind === 'delete') {
        vk = 0x08;
      } else if (kind === 'enter') {
        vk = 0x0d;
      } else if (kind === 'space') {
        vk = 0x20;
      } else {
        burstStep++;
        if (currentTailKeyMode !== 'off' && burstStep % 7 === 0) {
          vk = TAIL_TAILSLAP_VKS[burstStep % TAIL_TAILSLAP_VKS.length];
        } else if (burstStep % 2 === 0) {
          vk = LEFT_HAND_VKS[(burstStep * 3) % LEFT_HAND_VKS.length];
        } else {
          vk = RIGHT_HAND_VKS[(burstStep * 5) % RIGHT_HAND_VKS.length];
        }
      }
      tapVk(vk, i * 52, 78);
    }
  },

  onKeyDown(vk: number, repeat = false): void {
    const isRepeat = Boolean(repeat);
    if (currentPrivacyMode) {
      if (!isRepeat) {
        if (active3d && engine3d) engine3d.onPrivacyTyping();
        else engine?.onPrivacyTyping();
      }
      return;
    }
    recordAndroidTypingKeys(1, vk, isRepeat);
    if (fishingSnapshot.active || fishingController?.isActive()) {
      return;
    }
    if (!isRepeat) {
      catAudio.playKeyDown(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyDown(vk, isRepeat);
    else engine?.onKeyDown(vk, isRepeat);
  },

  onKeyUp(vk: number): void {
    if (fishingSnapshot.active || fishingController?.isActive()) {
      return;
    }
    if (!currentPrivacyMode) {
      catAudio.playKeyUp(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyUp(vk);
    engine?.onKeyUp(vk);
  },

  onScreenTap(nx = 0.5, ny = 0.5, rightBtn = false): void {
    if (!currentPrivacyMode) {
      recordAndroidTypingKeys(1, undefined, false, 'mouse');
    }
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    if (!currentShowMouse) return;
    if (currentPrivacyMode) {
      if (active3d && engine3d) engine3d.onPrivacyTyping();
      else engine?.onPrivacyTyping();
      return;
    }
    const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
    const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
    const btn = rightBtn ? 'right' : 'left';
    if (active3d && engine3d) {
      engine3d.onGlobalMouseMove(clampedX, clampedY);
      catAudio.playMouseDown(btn);
      engine3d.onMouseDown(btn);
      window.setTimeout(() => {
        if (!currentPrivacyMode) catAudio.playMouseUp(btn);
        engine3d?.onMouseUp(btn);
      }, 95);
    } else if (engine) {
      engine.onGlobalMouseMove(clampedX, clampedY);
      catAudio.playMouseDown(btn);
      engine.onMouseDown(btn);
      window.setTimeout(() => {
        if (!currentPrivacyMode) catAudio.playMouseUp(btn);
        engine?.onMouseUp(btn);
      }, 95);
    }
  },

  onGamepadState(payloadOrJson: (GamepadInputState & { active?: boolean }) | string): void {
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    try {
      const p =
        typeof payloadOrJson === 'string'
          ? (JSON.parse(payloadOrJson) as GamepadInputState & { active?: boolean })
          : payloadOrJson;
      if (!p) return;
      const nextLive = Boolean(p.active);
      if (nextLive !== liveGamepadActive) {
        liveGamepadActive = nextLive;
        const useGp = shouldUseGamepadNow();
        engine?.setGamepadActive(useGp);
        engine3d?.setGamepadActive(useGp);
      }
      if (shouldUseGamepadNow()) {
        if (active3d && engine3d) engine3d.onGamepadState(p);
        else engine?.onGamepadState(p);
      }
    } catch (e) {
      console.error('KuroAndroid.onGamepadState error', e);
    }
  },

  startTreat(flavor?: string, sessionId?: number): void {
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
      treatSessionId = sessionId;
    }
    const nextFlavor = normalizeTreatFlavor(flavor ?? currentTreatFlavor);
    if (
      currentPrivacyMode ||
      isNonCatBreedId(currentSkin.id) ||
      !hasFishingTreatStock(fishingSnapshot, nextFlavor)
    ) {
      stopTreatEnginesSilently();
      treatActive = false;
      notifyHostTreatEnded(treatSessionId);
      syncSantaHatBubbleUI();
      return;
    }
    if (fishingSnapshot.active || fishingController?.isActive()) {
      stopFishingAndroid();
    }
    cancelPetBurst();
    currentTreatFlavor = nextFlavor;
    suppressTreatEndSync = true;
    try {
      treatActive = true;
      if (active3d && engine3d) {
        engine?.stopTreatMode();
        engine3d.startTreatMode(currentTreatFlavor);
      } else if (engine) {
        engine3d?.stopTreatMode();
        engine.startTreatMode(currentTreatFlavor);
      }
    } finally {
      suppressTreatEndSync = false;
    }
    syncSantaHatBubbleUI();
  },

  stopTreat(sessionId?: number): void {
    if (typeof sessionId === 'number' && Number.isFinite(sessionId)) {
      treatSessionId = sessionId;
    }
    treatActive = false;
    stopTreatEnginesSilently();
    syncSantaHatBubbleUI();
  },

  setTreatPointer(nx: number, ny: number, pressed = true): void {
    const activeEngine = getActiveEngine();
    if (!activeEngine) return;
    if (!treatActive) {
      if (activeEngine.getTreatStatus().active) {
        treatActive = true;
        notifyHostTreatSyncActive(true, treatSessionId);
        syncSantaHatBubbleUI();
      } else {
        return;
      }
    }
    const { clientX, clientY } = normalizedToClientPoint(nx, ny);
    activeEngine.setTreatPointer(clientX, clientY, Boolean(pressed));
  },

  onPreviewTouch(
    phase: 'down' | 'move' | 'up' | 'cancel',
    nx: number,
    ny: number,
    rubbing = false,
    isTap = false,
  ): void {
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    const activeEngine = getActiveEngine();
    if (!activeEngine) return;
    const engineTreatActive = activeEngine.getTreatStatus().active;
    if (!treatActive && engineTreatActive) {
      treatActive = true;
      notifyHostTreatSyncActive(true, treatSessionId);
      syncSantaHatBubbleUI();
    } else if (treatActive && !engineTreatActive) {
      treatActive = false;
      notifyHostTreatEnded(treatSessionId);
      syncSantaHatBubbleUI();
    }

    if (phase === 'down') {
      previewTouchStartedInTreat = treatActive;
      previewPettingActive = false;
    }

    if (treatActive) {
      if (previewPettingActive) {
        previewPettingActive = false;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      }
      const { clientX, clientY } = normalizedToClientPoint(nx, ny);
      activeEngine.setTreatPointer(clientX, clientY, phase === 'down' || phase === 'move');
      if (phase === 'up' || phase === 'cancel') {
        previewTouchStartedInTreat = false;
      }
      return;
    }

    if (phase === 'down') {
      return;
    }
    if (phase === 'move') {
      if (rubbing) {
        previewPettingActive = true;
        const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
        const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
        if (active3d && engine3d) engine3d.onWindowCursor(clampedX, clampedY, true);
        else engine?.onWindowCursor(clampedX, clampedY, true, 'touch');
      }
      return;
    }
    if (phase === 'up') {
      const startedInTreat = previewTouchStartedInTreat;
      previewTouchStartedInTreat = false;
      if (rubbing || previewPettingActive) {
        previewPettingActive = false;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      } else if (isTap && !startedInTreat) {
        bridge.tapAt(nx, ny);
      }
      return;
    }
    if (phase === 'cancel') {
      previewTouchStartedInTreat = false;
      if (rubbing || previewPettingActive) {
        previewPettingActive = false;
        if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
        else engine?.onWindowCursor(-1, -1, false, 'touch');
      }
    }
  },

  setPrivacyMode(active: boolean): void {
    currentPrivacyMode = Boolean(active);
    engine?.setPrivacyMode(currentPrivacyMode);
    engine3d?.setPrivacyMode(currentPrivacyMode);
    if (currentPrivacyMode) {
      if (
        treatActive ||
        Boolean(engine?.getTreatStatus().active) ||
        Boolean(engine3d?.getTreatStatus().active)
      ) {
        stopTreatEnginesSilently();
        treatActive = false;
        notifyHostTreatEnded(treatSessionId);
      }
      if (fishingSnapshot.active || fishingController?.isActive()) {
        stopFishingAndroid();
      }
    }
    syncSantaHatBubbleUI();
  },

  onPrivacyTyping(): void {
    if (active3d && engine3d) engine3d.onPrivacyTyping();
    else engine?.onPrivacyTyping();
  },

  tapAt(nx: number, ny: number): void {
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    const activeEngine = getActiveEngine();
    if (!activeEngine) return;
    const clampedX = Number.isFinite(nx) ? Math.max(0, Math.min(1, nx)) : 0.5;
    const clampedY = Number.isFinite(ny) ? Math.max(0, Math.min(1, ny)) : 0.5;
    const target = active3d && engine3d ? canvas3d : canvas;
    const rect = target.getBoundingClientRect();
    const clientX = rect.left + clampedX * (rect.width || target.clientWidth || 1);
    const clientY = rect.top + clampedY * (rect.height || target.clientHeight || 1);

    // Tapping × (with generous touch slop) on the one-time Santa Hat bubble dismisses it immediately
    if (
      santaHatBubbleEl &&
      !santaHatBubbleEl.classList.contains('hidden') &&
      btnSantaHatBubbleCloseEl
    ) {
      const br = btnSantaHatBubbleCloseEl.getBoundingClientRect();
      const pad = 10;
      if (
        clientX >= br.left - pad &&
        clientX <= br.right + pad &&
        clientY >= br.top - pad &&
        clientY <= br.bottom + pad
      ) {
        dismissSantaHatBubble();
        return;
      }
    }

    // Tapping the fish name tag calls the cat by name (same as desktop)
    if (!currentPrivacyMode && !treatActive && currentCollar !== 'none' && !isNonCatBreedId(currentSkin.id)) {
      if (activeEngine.hitTestNameTagAtClientPoint(clientX, clientY)) {
        cancelPetBurst();
        activeEngine.callCatByName();
        return;
      }
    }

    // Direct clickable keyboard on Android (pure visual + audio animation, never injects OS text!)
    if (!currentPrivacyMode && !treatActive && !shouldUseGamepadNow()) {
      const keyHit = activeEngine.hitTestKeyAtClientPoint(clientX, clientY);
      if (keyHit && keyHit.vkCodes.length > 0) {
        cancelPetBurst();
        tapVk(keyHit.vkCodes[0], 0, 115, true);
        return;
      }
    }

    const zone = activeEngine.onCatTapAtClientPoint(clientX, clientY);
    if (currentSkin.id !== 'naiwa' && (zone === 'head' || zone === null || currentSkin.id === 'dafeiyu')) {
      triggerPetBurst();
    } else {
      cancelPetBurst();
    }
  },

  setDragging(dragging: boolean, velX = 0): void {
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    const isDragging = Boolean(dragging);
    if (isDragging) {
      cancelPetBurst();
    }
    const vx = Number.isFinite(velX) ? velX : 0;
    if (active3d && engine3d) engine3d.setDragging(isDragging, vx);
    else engine?.setDragging(isDragging, vx);
  },

  updateDragVelocity(velX: number, velY = 0): void {
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    const vx = Number.isFinite(velX) ? velX : 0;
    const vy = Number.isFinite(velY) ? velY : 0;
    if (active3d && engine3d) engine3d.updateDragVelocity(vx, vy);
    else engine?.updateDragVelocity(vx, vy);
  },

  petHead(): void {
    triggerPetBurst();
  },

  petMove(relX: number, relY: number, active: boolean): void {
    if (fishingSnapshot.active || fishingController?.isActive()) return;
    if (active3d && engine3d) engine3d.onWindowCursor(relX, relY, Boolean(active));
    else engine?.onWindowCursor(relX, relY, Boolean(active), 'touch');
  },

  resize(): void {
    if (active3d && engine3d) engine3d.resize();
    else engine?.resize();
  },
};

(window as unknown as {
  KuroAndroid: typeof bridge;
  __kuroSetDisplaySleeping?: (sleeping: boolean) => void;
}).KuroAndroid = bridge;
(window as unknown as {
  __kuroSetDisplaySleeping?: (sleeping: boolean) => void;
}).__kuroSetDisplaySleeping = setDisplaySleeping;

const ro = new ResizeObserver(() => {
  if (active3d && engine3d) engine3d.resize();
  else engine?.resize();
});
ro.observe(document.documentElement);

// Standalone browser fallback: if native Android never pushes setSettings() within 900ms,
// bootstrap the default 2D engine so opening android-web.html directly still previews the cat.
window.setTimeout(() => {
  if (!initialSettingsReceived && !engine && !engine3d && !memoryTrimmedOffscreen) {
    activateRenderEngine();
  }
}, 900);
