import './pet.css';
import type { PadPoint } from './trackpad';
import { syncDeskOptions } from './deskOptions';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  DEFAULT_TAIL_KEY_IDS,
  type KeyboardOrientation,
  type TailKeyMode,
} from './tailKeyTypes';
import type { KuroCatEngine, PeekEdge } from './catEngine';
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
  resolveCatNameTagEntry,
  sanitizeTagName,
  type CatNameTagEntry,
  type CatNameTagMap,
} from './catNameTag';
import {
  getKeyboardLayout,
  isKeyboardLayoutId,
  normalizeKeyboardLayout,
  resolveKeyByVk,
  type KeyboardLayoutDef,
  type KeyboardLayoutId,
  type KeySpec,
} from './keyboardLayout';
import type { CollarColorId, KuroCatEngine3D } from './catEngine3d';
import {
  KNITTING_STORAGE_KEY,
  KNITTING_TARGET_SECONDS,
  loadKnittingPersisted,
  mergeKnittingPersisted,
  normalizeKnittingPersisted,
  saveKnittingPersisted,
  type KnittingPersistedState,
} from './knittingState';
import type { AccessoryStage3D } from './wardrobeAccessories';
import type { CustomParts3DStage } from './wardrobeParts3d';
import {
  drawCustomFishingArm2D,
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
import { resolveAdoptCode } from './wardrobeCodec';
import type { PlazaCharacter3DInput } from './plazaCharacter3d';
import type { DesktopFishingController } from './fishingDesktop';
import type { DesktopFishingController2D } from './fishingDesktop2d';
import {
  FISHING_STORAGE_KEY,
  cloneFishingSnapshot,
  consumeFishingTreatOnSnapshot,
  hasFishingTreatStock,
  isModifierVk,
  loadFishingSnapshot,
  mergeFishingSnapshots,
  normalizeFishingRuleMode,
  normalizeFishingSnapshot,
  normalizeFishingTreatFlavor,
  recordTypingKeyOnSnapshot,
  saveFishingSnapshot,
  type DesktopFishingCallbacks,
  type DesktopFishingLike,
  type FishingCatchId,
  type FishingMenuCommand,
  type FishingRuleMode,
  type FishingSnapshot,
  type FishingTreatFlavor,
} from './fishingTypes';
import type { HandoverStageGeometry, HandoverStageHost } from './handoverStage';
import { TREAT_FLAVORS, type TreatFlavor, type TreatStatusSnapshot } from './treatTypes';
import {
  applyDomTranslations,
  isMacPlatform,
  isWindowsPlatform,
  localizeBreedName,
  normalizeLanguageSetting,
  onLocaleLoaded,
  setActiveLocale,
  setActiveLocaleAsync,
  t,
} from './i18n';

type DesktopRenderMode = '2d' | '3d';
type HeadphoneMode = 'auto' | 'on' | 'off';

interface AppSettings {
  x: number | null;
  y: number | null;
  scale: number;
  opacity?: number;
  alwaysOnTop: boolean;
  yieldOnFullscreen?: boolean;
  clickThroughLocked: boolean;
  showKeyBubbles: boolean;
  soundEnabled: boolean;
  idlePurrEnabled?: boolean;
  typingSoundEnabled?: boolean;
  soundVolume?: number;
  soundMuted?: boolean;
  expressionHotkeys?: boolean;
  pauseHotkey?: string;
  autostart: boolean;
  autostartAdmin?: boolean;
  catBreed: string;
  laoWuHandover?: boolean;
  mcpEnabled: boolean;
  mcpPort: number;
  keyboardLayout: KeyboardLayoutId;
  trackpadEnabled?: boolean;
  whiteKeyboard?: boolean;
  keyboardOrientation: KeyboardOrientation;
  privacyPasswordGuard: boolean;
  tailKeyMode: TailKeyMode;
  tailKeyIds: string[];
  obsEnabled?: boolean;
  obsPort?: number;
  obsHidePet?: boolean;
  obsEyeAnchor?: string;
  liveCaptureEnabled?: boolean;
  liveChromaColor?: 'blue' | 'green' | 'magenta';
  liveHidePet?: boolean;
  renderMode?: DesktopRenderMode;
  collarColor?: CollarColorId;
  catNameTags?: CatNameTagMap;
  headphoneMode?: HeadphoneMode;
  tabletMode?: 'auto' | 'mouse' | 'tablet';
  gamepadMode?: 'auto' | 'off' | 'on';
  eyeGazeMode?: 'screen' | 'window';
  hoverFadeMode?: 'off' | 'ctrl' | 'locked';
  fpsCap?: number;
  language?: string;
  treatFlavor?: TreatFlavor;
  treatFedCount?: number;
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

interface WindowCursorInfo {
  relX: number;
  relY: number;
  insideWindow: boolean;
  overCat: boolean;
  altOverride?: boolean;
  hoverFade?: boolean;
}

interface GamepadPayload {
  active?: boolean;
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  lt: number;
  rt: number;
  buttons: number;
}

interface KuroWindowDispatchBridge extends Window {
  __kuroDispatchInput?: (payload: InputEvent) => void;
  __kuroDispatchCursor?: (payload: WindowCursorInfo) => void;
  __kuroDispatchGamepad?: (payload: GamepadPayload | null | undefined) => void;
}

interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  changelogUrl?: string;
  assetName: string | null;
  downloadUrl: string | null;
  assetSha256: string | null;
  assetSize: number | null;
  installKind: string;
  notesSummary: string;
  releaseNotes?: string[];
}

interface UpdateProgressEvent {
  stage: string;
  message: string;
  info: UpdateInfo | null;
}

const DISMISSED_UPDATE_STORAGE_KEY = 'kurocat_dismissed_update_version';

function loadDismissedVersion(): string | null {
  try {
    const saved = window.localStorage.getItem(DISMISSED_UPDATE_STORAGE_KEY);
    return saved && saved.trim() ? saved.trim() : null;
  } catch {
    return null;
  }
}

function saveDismissedVersion(version: string): void {
  try {
    window.localStorage.setItem(DISMISSED_UPDATE_STORAGE_KEY, version);
  } catch {
    // Ignore storage quota/sandbox errors
  }
}

let appVersion = '5.2.0';
let latestUpdateInfo: UpdateInfo | null = null;
let updateBusy = false;
let dismissedVersion: string | null = loadDismissedVersion();
let currentToastKind: 'update' | 'admin' | 'wayland' | 'transient' | null = null;
let toastAutoHideTimer: number | null = null;
const ADMIN_HINT_DISMISSED_KEY = 'kurocat_admin_game_hint_dismissed';
const WAYLAND_HINT_DISMISSED_KEY = 'kurocat_wayland_input_hint_dismissed';
const WAYLAND_INPUT_FIX_CMD = 'sudo usermod -aG input "$USER"';
let adminHintShownThisSession = false;
let sliderDragging = false;
let opacitySliderDragging = false;
let volumeSliderDragging = false;
let altOverride = false;
const HOVER_FADE_TARGET_OPACITY = 0.14;
const HOVER_FADE_RESTORE_DELAY_MS = 160;
let hoverFadeBackendActive = false;
let hoverFadeVisualActive = false;
let hoverFadeRestoreTimer: number | null = null;
let previewOpacityOverride: number | null = null;
let opacityPreviewDragTimer: number | null = null;
let displaySleeping = false;
let lastKnownLockState: boolean | null = null;
let syncWin7OverlayFn: ((focusMenu?: boolean) => void) | null = null;
let tailPickerOpen = false;
let tailPickerLoading = false;
let tailPickerSaving = false;
let tailPickerSelection = new Set<string>();
let tailPickerStatusOverride: string | null = null;
let resolvedBackendLocale: string | null = null;
const ARROW_KEY_IDS = new Set(['up', 'down', 'left', 'right']);

let settings: AppSettings = {
  x: null,
  y: null,
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  yieldOnFullscreen: false,
  clickThroughLocked: false,
  showKeyBubbles: true,
  soundEnabled: true,
  idlePurrEnabled: false,
  typingSoundEnabled: false,
  soundVolume: 1,
  soundMuted: false,
  expressionHotkeys: true,
  pauseHotkey: 'Alt+Shift+P',
  autostart: false,
  autostartAdmin: false,
  catBreed: 'black',
  laoWuHandover: true,
  mcpEnabled: true,
  mcpPort: 27420,
  keyboardLayout: isMacPlatform() ? 'macbook' : '65',
  trackpadEnabled: false,
  whiteKeyboard: false,
  keyboardOrientation: 'cat',
  privacyPasswordGuard: true,
  tailKeyMode: 'smart',
  tailKeyIds: [...DEFAULT_TAIL_KEY_IDS],
  obsEyeAnchor: 'center',
  liveCaptureEnabled: false,
  liveChromaColor: 'blue',
  liveHidePet: false,
  renderMode: '3d',
  collarColor: 'none',
  catNameTags: {},
  headphoneMode: 'off',
  tabletMode: 'auto',
  gamepadMode: 'auto',
  eyeGazeMode: 'screen',
  hoverFadeMode: 'off',
  fpsCap: 0,
  language: 'auto',
  treatFlavor: 'tuna',
  treatFedCount: 0,
};

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];

const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement;
let canvas3d = document.getElementById('pet-canvas-3d') as HTMLCanvasElement;
let canvas3dMouseDownListener: ((e: MouseEvent) => void) | null = null;
let canvas3dMouseMoveListener: ((e: MouseEvent) => void) | null = null;
let canvas3dMouseLeaveListener: (() => void) | null = null;
let canvas3dContextMenuListener: ((e: MouseEvent) => void) | null = null;
let canvas3dDblClickListener: (() => void) | null = null;
let canvas3dDirty = false;
let settingsPatchSeq = 0;
let menuEl: HTMLDivElement | null = null;
let breedPillsEl: HTMLDivElement | null = null;
let scaleSliderEl: HTMLInputElement | null = null;
let scaleValueEl: HTMLButtonElement | null = null;
let opacitySliderEl: HTMLInputElement | null = null;
let opacityValueEl: HTMLButtonElement | null = null;
let volumeSliderEl: HTMLInputElement | null = null;
let volumeValueEl: HTMLButtonElement | null = null;
let btnVolumeMuteEl: HTMLButtonElement | null = null;
const updateToastEl = document.getElementById('update-toast') as HTMLDivElement;
const updateToastTextEl = document.getElementById('update-toast-text') as HTMLSpanElement;
const updateToastDrawerEl = document.getElementById('update-toast-drawer') as HTMLDivElement | null;
const updateToastNotesEl = document.getElementById('update-toast-notes') as HTMLUListElement | null;
const btnToastInstallEl = document.getElementById('btn-toast-install') as HTMLButtonElement;
const btnToastDetailsEl = document.getElementById('btn-toast-details') as HTMLButtonElement | null;
const btnToastChangelogLinkEl = document.getElementById('btn-toast-changelog-link') as HTMLButtonElement | null;
const btnToastUnlockEl = document.getElementById('btn-toast-unlock') as HTMLButtonElement;
const btnToastAdminEl = document.getElementById('btn-toast-admin') as HTMLButtonElement | null;
const btnToastOpenEl = document.getElementById('btn-toast-open') as HTMLButtonElement;
const btnToastCloseEl = document.getElementById('btn-toast-close') as HTMLButtonElement;
const tailPickerBarEl = document.getElementById('tail-picker-bar') as HTMLDivElement;
const tailPickerTitleEl = document.getElementById('tail-picker-title') as HTMLSpanElement;
const tailPresetButtons = tailPickerBarEl.querySelectorAll<HTMLButtonElement>('.tail-picker-presets [data-tailpreset]');
const btnTailDoneEl = document.getElementById('btn-tail-done') as HTMLButtonElement;
const btnTailCancelEl = document.getElementById('btn-tail-cancel') as HTMLButtonElement;
let tailModeBadgeEl: HTMLSpanElement | null = null;
let tailKeysCountEl: HTMLSpanElement | null = null;
let nameTagSwitch: HTMLInputElement | null = null;
let nameTagRowEl: HTMLDivElement | null = null;
let nameTagInputEl: HTMLInputElement | null = null;
let nameTagClearBtnEl: HTMLButtonElement | null = null;
let nameTagMatRowEl: HTMLDivElement | null = null;
let inlineMenuListenersBound = false;
let bindInlineMenuSliderListeners: (() => void) | null = null;
let bindInlineMenuActionListeners: (() => void) | null = null;
let inlineMenuMountPromise: Promise<HTMLDivElement | null> | null = null;

async function ensureInlineContextMenuMounted(): Promise<HTMLDivElement | null> {
  if (menuEl) return menuEl;
  if (inlineMenuMountPromise) return inlineMenuMountPromise;
  inlineMenuMountPromise = (async () => {
    const tpl = document.getElementById('context-menu-tpl') as HTMLTemplateElement | null;
    if (!tpl) return null;
    await import('./style.css');
    document.body.appendChild(tpl.content.cloneNode(true));
    menuEl = document.getElementById('context-menu') as HTMLDivElement | null;
    breedPillsEl = document.getElementById('breed-pills') as HTMLDivElement | null;
    scaleSliderEl = document.getElementById('scale-slider') as HTMLInputElement | null;
    scaleValueEl = document.getElementById('scale-value') as HTMLButtonElement | null;
    opacitySliderEl = document.getElementById('opacity-slider') as HTMLInputElement | null;
    opacityValueEl = document.getElementById('opacity-value') as HTMLButtonElement | null;
    volumeSliderEl = document.getElementById('volume-slider') as HTMLInputElement | null;
    volumeValueEl = document.getElementById('volume-value') as HTMLButtonElement | null;
    btnVolumeMuteEl = document.getElementById('btn-volume-mute') as HTMLButtonElement | null;
    tailModeBadgeEl = document.getElementById('tail-mode-badge') as HTMLSpanElement | null;
    tailKeysCountEl = document.getElementById('tail-keys-count') as HTMLSpanElement | null;
    nameTagSwitch = document.querySelector<HTMLInputElement>('#nametag-enabled');
    nameTagRowEl = document.getElementById('nametag-row') as HTMLDivElement | null;
    nameTagInputEl = document.getElementById('nametag-input') as HTMLInputElement | null;
    nameTagClearBtnEl = document.getElementById('nametag-clear-btn') as HTMLButtonElement | null;
    nameTagMatRowEl = document.getElementById('nametag-mat-row') as HTMLDivElement | null;
    if (!isWindowsPlatform()) {
      const shortcutBtn = document.getElementById('btn-desktop-shortcut');
      if (shortcutBtn) shortcutBtn.style.display = 'none';
    }
    if (menuEl && !inlineMenuListenersBound) {
      inlineMenuListenersBound = true;
      bindInlineMenuSliderListeners?.();
      bindInlineMenuActionListeners?.();
    }
    syncMenuUI();
    return menuEl;
  })();
  return inlineMenuMountPromise;
}
let nameTagComposing = false;
let nameTagDebounceTimer: number | null = null;
let lastSyncedTagBreed = '';
const petStageEl = document.getElementById('pet-stage') as HTMLDivElement | null;
const agentBubbleEl = document.getElementById('agent-bubble') as HTMLDivElement | null;
const santaHatBubbleEl = document.getElementById('santa-hat-bubble') as HTMLDivElement | null;
const btnSantaHatBubbleCloseEl = document.getElementById(
  'btn-santa-hat-bubble-close',
) as HTMLButtonElement | null;
const treatHudPillEl = document.getElementById('treat-hud-pill') as HTMLDivElement | null;
const treatHudDotEl = document.getElementById('treat-hud-dot') as HTMLSpanElement | null;
const treatHudTextEl = document.getElementById('treat-hud-text') as HTMLSpanElement | null;
const treatHudBarFillEl = document.getElementById('treat-hud-bar-fill') as HTMLSpanElement | null;
// Lazy-loaded 2D Canvas engine (NEVER imported or instantiated in default 3D mode -> saves JS parse/bytecode + 2D canvas surface!)
let engine: KuroCatEngine | null = null;
let loading2dPromise: Promise<KuroCatEngine | null> | null = null;
let dispose2dTimer: number | null = null;
const IDLE_2D_DISPOSE_MS = 12000;
let currentPeekEdge: PeekEdge = 'none';
let currentPeekPreviewEdge: PeekEdge = 'none';
let win7AfterRenderHook: (() => void) | null = null;
const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const stageHost: HandoverStageHost | undefined = isTauriRuntime
  ? {
      begin: async (stageId) => {
        const domW = Math.max(1, Math.round(petStageEl?.clientWidth || window.innerWidth));
        const g = await invoke<HandoverStageGeometry>('begin_handover_stage', { stageId });
        if (
          g &&
          Number.isFinite(g.baseWidth) &&
          g.baseWidth > 0 &&
          Number.isFinite(g.width) &&
          g.width > g.baseWidth + 2
        ) {
          document.documentElement.style.removeProperty('--bubble-stage-w');
          document.documentElement.style.removeProperty('--bubble-pad-left');
          document.documentElement.style.removeProperty('--bubble-pad-right');
          document.documentElement.style.setProperty(
            '--pet-stage-w',
            `${Math.min(domW, g.baseWidth)}px`,
          );
        }
        return g;
      },
      end: async (stageId) => {
        await invoke('end_handover_stage', { stageId });
      },
      onSettled: () => {
        document.documentElement.style.removeProperty('--pet-stage-w');
      },
    }
  : undefined;
let appliedCatId: string | null = null;
let appliedCatSkin: CatSkinConfig | null = null;

// Wardrobe state (locally imported plaza skins, 2D/3D custom parts & 2D/3D accessories)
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

function getEffectiveWardrobeLoadout(): AccessoryLoadout {
  const base: AccessoryLoadout = {
    ...createEmptyLoadout(),
    ...(wardrobeState.activeAccessories || {}),
  };
  const assetOwnerId = wardrobeState.activeAssetSkinId || settings.catBreed;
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

function getPlazaHeadTopSignature(state: WardrobeState): string {
  const acc = state.activeAccessories;
  if (!acc) return '';
  const customMeta = acc.customSlotMeta?.headTop;
  const customKey = customMeta ? `${customMeta.name || 'custom'}:${state.activeAssetSkinId || ''}` : '';
  const communityMeta = acc.communitySlotMeta?.headTop;
  const communityKey = communityMeta ? `${communityMeta.id}:${communityMeta.shortCode || ''}` : '';
  return `${acc.headTop || ''}|${customKey}|${communityKey}`;
}

let knittingPersisted: KnittingPersistedState = loadKnittingPersisted();
let lastKnittingSaveMs = 0;
let progressHydrated = false;
const knittingChannel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('kurocat-knitting-v1') : null;

function persistKnittingState(force = false): void {
  const now = performance.now();
  if (!force && now - lastKnittingSaveMs < 15_000) return;
  lastKnittingSaveMs = now;
  saveKnittingPersisted(knittingPersisted);
  if (isTauriRuntime && progressHydrated) {
    void invoke('sync_knitting_state', { snapshot: knittingPersisted }).catch(() => {});
  }
  try {
    knittingChannel?.postMessage({ type: 'set-state', state: knittingPersisted });
  } catch {
    // ignore closed channel
  }
}

function syncTopInteractiveBannerState(): void {
  const toastOpen = Boolean(updateToastEl && !updateToastEl.classList.contains('hidden'));
  const santaBubbleOpen = Boolean(
    santaHatBubbleEl && !santaHatBubbleEl.classList.contains('hidden'),
  );
  if (toastOpen) {
    requestAnimationFrame(() => {
      const stillOpen = Boolean(updateToastEl && !updateToastEl.classList.contains('hidden'));
      if (!stillOpen) {
        void invoke('set_update_banner_open', { open: false, heightLog: 54 }).catch(() => {});
        return;
      }
      const rect = updateToastEl.getBoundingClientRect();
      const rawH = Math.ceil(rect.bottom - appliedBubbleHeadroomLog + 8);
      const heightLog = Math.max(54, Math.min(240, Number.isFinite(rawH) ? rawH : 54));
      void invoke('set_update_banner_open', { open: true, heightLog }).catch(() => {});
    });
  } else {
    void invoke('set_update_banner_open', { open: false, heightLog: 54 }).catch(() => {});
  }
  void invoke('set_headroom_banner_open', { open: santaBubbleOpen }).catch(() => {});
}

function shouldShowSantaHatBubble(): boolean {
  return Boolean(
    knittingPersisted.santaHatUnlocked &&
      !knittingPersisted.santaHatBubbleDismissed &&
      !privacyActive &&
      !treatModeActive &&
      !fishingSnapshot.active &&
      !tailPickerOpen,
  );
}

function syncSantaHatBubbleUI(): void {
  if (!santaHatBubbleEl) return;
  const show = shouldShowSantaHatBubble();
  const wasHidden = santaHatBubbleEl.classList.contains('hidden');
  if (show === !wasHidden) return;
  santaHatBubbleEl.classList.toggle('hidden', !show);
  syncTopInteractiveBannerState();
  scheduleAgentBubbleLayout();
  requestAnimationFrame(() => syncWin7OverlayFn?.(false));
}

function dismissSantaHatBubble(): void {
  if (knittingPersisted.santaHatBubbleDismissed) {
    syncSantaHatBubbleUI();
    return;
  }
  knittingPersisted = { ...knittingPersisted, santaHatBubbleDismissed: true };
  engine3d?.setKnittingState({ santaHatBubbleDismissed: true });
  persistKnittingState(true);
  syncSantaHatBubbleUI();
}

if (santaHatBubbleEl) {
  const stopBubbleEvent = (e: Event) => {
    e.stopPropagation();
  };
  santaHatBubbleEl.addEventListener('mousedown', stopBubbleEvent);
  santaHatBubbleEl.addEventListener('pointerdown', stopBubbleEvent);
  santaHatBubbleEl.addEventListener('click', stopBubbleEvent);
}
if (btnSantaHatBubbleCloseEl) {
  const handleSantaBubbleClose = (e: Event) => {
    if (e instanceof MouseEvent && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dismissSantaHatBubble();
  };
  btnSantaHatBubbleCloseEl.addEventListener('pointerdown', handleSantaBubbleClose);
  btnSantaHatBubbleCloseEl.addEventListener('click', handleSantaBubbleClose);
}

function applyExternalKnittingState(nextRaw: unknown, forceReplace = false): void {
  const next = forceReplace
    ? normalizeKnittingPersisted(nextRaw)
    : mergeKnittingPersisted(knittingPersisted, nextRaw);
  const prevWear = knittingPersisted.wearSantaHat;
  const prevUnlocked = knittingPersisted.santaHatUnlocked;
  knittingPersisted = next;

  if (next.wearSantaHat && next.santaHatUnlocked && fishingSnapshot.wearCrown) {
    fishingSnapshot.wearCrown = false;
    engine3d?.setCrownVisible(false);
    engine?.setCrownVisible(false);
    fishingController?.applySnapshotFromStore(fishingSnapshot);
    syncFishingSnapshotToBackend(true);
  }
  if (engine3d) {
    if (next.santaHatUnlocked === prevUnlocked && next.wearSantaHat !== prevWear) {
      engine3d.setSantaHatVisible(next.wearSantaHat, true);
    } else {
      engine3d.setKnittingState(next);
    }
  }
  engine?.setSantaHatVisible(isSantaHatActive());
  if (active3d && engine3d && wardrobeAcc3d) {
    const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
    const effectiveAcc = filterWardrobeLoadoutForBreed(activeCat?.id, getRenderWardrobeLoadout());
    wardrobeAcc3d.apply({
      ...effectiveAcc,
      headset: isNonCatBreedId(activeCat?.id) ? false : shouldWearHeadphonesNow(),
    });
  }
  syncSantaHatBubbleUI();
  scheduleAgentBubbleLayout();
}

if (knittingChannel) {
  knittingChannel.onmessage = (ev) => {
    const msg = ev.data as { type?: string; state?: unknown } | null;
    if (msg?.type === 'set-state' && msg.state) {
      applyExternalKnittingState(msg.state);
    }
  };
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === KNITTING_STORAGE_KEY && ev.newValue) {
      try {
        applyExternalKnittingState(JSON.parse(ev.newValue));
      } catch {
        // ignore malformed storage
      }
    }
  });
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__kurocatKnittingDev = {
      unlock: () => {
        const next: KnittingPersistedState = {
          ...knittingPersisted,
          totalSeconds: KNITTING_TARGET_SECONDS,
          santaHatUnlocked: true,
          wearSantaHat: true,
          santaHatBubbleDismissed: false,
        };
        applyExternalKnittingState(next, true);
        persistKnittingState(true);
      },
      setProgress: (pct: number) => {
        const p = Math.max(0, Math.min(1, pct));
        const next: KnittingPersistedState = {
          ...knittingPersisted,
          totalSeconds: Math.round(p * KNITTING_TARGET_SECONDS),
          santaHatUnlocked: p >= 1,
          wearSantaHat: p >= 1,
          santaHatBubbleDismissed: false,
        };
        applyExternalKnittingState(next, true);
        persistKnittingState(true);
      },
      reset: () => {
        const next: KnittingPersistedState = {
          enabled: true,
          totalSeconds: 0,
          santaHatUnlocked: false,
          wearSantaHat: false,
          santaHatBubbleDismissed: false,
          sessionsCount: 0,
        };
        applyExternalKnittingState(next, true);
        persistKnittingState(true);
      },
      fastKnit: (scale = 360) => {
        engine3d?.setKnittingTimeScale(scale);
        engine3d?.startKnittingDemo();
      },
    };
  }
}

function isGoldenCrownActive(): boolean {
  return Boolean(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
}

function isSantaHatActive(): boolean {
  return Boolean(
    knittingPersisted.santaHatUnlocked &&
      knittingPersisted.wearSantaHat &&
      !isGoldenCrownActive(),
  );
}

function getRenderWardrobeLoadout(): AccessoryLoadout {
  const lo = getEffectiveWardrobeLoadout();
  if (
    !isPlazaAccessorySlotSupportedForBreed(settings.catBreed, 'headTop') ||
    (!isGoldenCrownActive() && !isSantaHatActive()) ||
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

function filterWardrobeLoadoutForBreed(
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

function hasAnyActiveWardrobeAccessory(lo: AccessoryLoadout): boolean {
  const hasCustomSlot = Boolean(
    lo.customSlotAccessories && Object.values(lo.customSlotAccessories).some((x) => Boolean(x?.dataUrl)),
  );
  const hasCommunitySlot = Boolean(
    (lo.communitySlotAccessories && Object.values(lo.communitySlotAccessories).some((x) => Boolean(x?.spec))) ||
      (lo.communitySlotMeta && Object.keys(lo.communitySlotMeta).length > 0),
  );
  return Boolean(lo.headTop || lo.face || lo.neck || hasCustomSlot || hasCommunitySlot || lo.customSticker?.dataUrl);
}

function getActiveCustomParts2D(): CustomCatParts2D | null {
  const curId = settings.catBreed || 'black';
  const entry = wardrobeState.importedSkins.find((s) => s.id === curId);
  if (!entry?.hasCustomParts2D) return null;
  const cached = wardrobeAssetsCache.get(curId);
  if (!cached?.customParts2D || !hasAnyCustomParts2D(cached.customParts2D)) return null;
  return cached.customParts2D;
}

function getActiveCustomParts3D(): CustomCatParts2D | null {
  const curId = settings.catBreed || 'black';
  const entry = wardrobeState.importedSkins.find((s) => s.id === curId);
  if (!entry?.hasCustomParts3D) return null;
  const cached = wardrobeAssetsCache.get(curId);
  if (!cached?.customParts3D || !hasAnyCustomParts2D(cached.customParts3D)) return null;
  return cached.customParts3D;
}

function isActiveOpenCharacter(id?: string): boolean {
  const targetId = id || settings.catBreed || 'black';
  const entry = wardrobeState.importedSkins.find((s) => s.id === targetId);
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

function getActivePlazaSprite2D(): Sprite2DSpec | null {
  const curId = settings.catBreed || 'black';
  const entry = wardrobeState.importedSkins.find((s) => s.id === curId);
  if (!entry?.hasSprite2D && entry?.characterKind !== 'sprite_2d') return null;
  const cached = wardrobeAssetsCache.get(curId);
  if (!cached?.sprite2d || !cached.sprite2d.layers || Object.keys(cached.sprite2d.layers).length === 0) {
    return null;
  }
  return cached.sprite2d;
}

function getActivePlaza3DCharacter(): PlazaCharacter3DInput | null {
  const curId = settings.catBreed || 'black';
  const entry = wardrobeState.importedSkins.find((s) => s.id === curId);
  if (!entry) return null;
  const cached = wardrobeAssetsCache.get(curId);
  if (
    (entry.hasProcedural3D || entry.characterKind === 'procedural_3d') &&
    cached?.procedural3d &&
    Array.isArray(cached.procedural3d.primitives) &&
    cached.procedural3d.primitives.length > 0
  ) {
    return { kind: 'procedural_3d', id: curId, procedural3d: cached.procedural3d };
  }
  if (
    (entry.hasGlb3D || entry.characterKind === 'glb_3d') &&
    cached?.glb3d &&
    (cached.glb3d.dataUrl || cached.glb3d.url)
  ) {
    return { kind: 'glb_3d', id: curId, glb3d: cached.glb3d };
  }
  return null;
}

const legacyOpenSkinRepairAttempted = new Set<string>();

function maybeAutoHealLegacyOpenSkin(curSkin: WardrobeState['importedSkins'][number] | undefined): void {
  if (!curSkin || !isTauriRuntime) return;
  if (
    curSkin.hasSprite2D ||
    curSkin.hasProcedural3D ||
    curSkin.hasGlb3D ||
    curSkin.hasCustomParts2D ||
    curSkin.hasCustomParts3D
  ) {
    return;
  }
  if (!/^KC(?:2D|3D)-[A-Z0-9]{4,12}$/i.test(curSkin.shortCode || '')) return;
  if ((curSkin.skin?.furColor || '').toLowerCase() !== '#17161c') return;
  if (legacyOpenSkinRepairAttempted.has(curSkin.id)) return;
  legacyOpenSkinRepairAttempted.add(curSkin.id);

  void resolveAdoptCode(curSkin.shortCode, wardrobeState.plazaBaseUrl)
    .then((resolved) => {
      if (!resolved.ok) return;
      const pkg = resolved.pkg;
      if (!pkg.sprite2d && !pkg.procedural3d && !pkg.glb3d) return;
      return invoke('import_wardrobe_skin', { payload: pkg });
    })
    .catch(() => {});
}

function pruneUnusedWardrobeAssets(): void {
  if (wardrobeAssetsCache.size > 0) {
    const keep = new Set<string>();
    if (settings.catBreed) keep.add(settings.catBreed);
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

function ensureWardrobeAssetsLoaded(): void {
  pruneUnusedWardrobeAssets();
  const ids = new Set<string>();
  const curSkin = wardrobeState.importedSkins.find((s) => s.id === settings.catBreed);
  maybeAutoHealLegacyOpenSkin(curSkin);
  if (
    curSkin?.hasCustomParts2D ||
    curSkin?.hasCustomParts3D ||
    curSkin?.hasSprite2D ||
    curSkin?.hasProcedural3D ||
    curSkin?.hasGlb3D
  ) {
    ids.add(curSkin.id);
  }
  if (wardrobeState.activeAssetSkinId) ids.add(wardrobeState.activeAssetSkinId);

  for (const id of ids) {
    if (wardrobeAssetsCache.has(id) || wardrobeAssetsPending.has(id)) continue;
    wardrobeAssetsPending.add(id);
    void invoke<WardrobeSkinAssets>('get_wardrobe_skin_assets', { id })
      .then((assets) => {
        if (id !== settings.catBreed && id !== wardrobeState.activeAssetSkinId) return;
        wardrobeAssetsCache.set(id, assets || {});
        if (active3d && engine3d) {
          syncEngine3DState();
        } else if (engine) {
          syncEngine2DState();
        }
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
      void invoke<AccessoryPackageSpec | null>('get_wardrobe_accessory_spec', { id: cid })
        .then((spec) => {
          wardrobeCommunityAccCache.set(cid, spec && typeof spec === 'object' ? spec : null);
          if (active3d && engine3d) {
            syncEngine3DState();
          } else if (engine) {
            syncEngine2DState();
          }
        })
        .catch(() => {})
        .finally(() => {
          wardrobeCommunityAccPending.delete(cid);
        });
    }
  }

  const lo = getEffectiveWardrobeLoadout();
  const needsOverlayHeadset = shouldWearHeadphonesNow() && Boolean(curSkin?.hasCustomParts2D);
  if ((hasAnyActiveWardrobeAccessory(lo) || needsOverlayHeadset) && !wardrobeAccMod) {
    void loadWardrobeAccModule().then(() => {
      if (active3d && engine3d) syncEngine3DState();
      else if (engine) syncEngine2DState();
    });
  }
}

function renderWardrobe2DPass(
  ctx: CanvasRenderingContext2D,
  target: KuroCatEngine,
  opts: { inCatSpace: boolean; skipArms: boolean; skipOverlays: boolean },
): void {
  if (isNonCatBreedId(settings.catBreed) || isActiveOpenCharacter(settings.catBreed)) return;
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const parts2d = getActiveCustomParts2D();
  const hasParts = Boolean(parts2d);
  if (parts2d && activeCat) {
    drawCustomParts2D(ctx, target, parts2d, activeCat, opts);
  }
  if (activeCat) {
    drawHeterochromiaEyeOverlay2D(ctx, target, activeCat, { inCatSpace: opts.inCatSpace });
  }
  const lo: AccessoryLoadout = {
    ...getRenderWardrobeLoadout(),
    headset: shouldWearHeadphonesNow(),
  };
  const needsOverlayHeadset =
    Boolean(lo.headset) &&
    Boolean(wardrobeAccMod) &&
    !wardrobeAccMod!.shouldUseNative2DHeadset(lo, hasParts);
  if ((hasAnyActiveWardrobeAccessory(lo) || needsOverlayHeadset) && wardrobeAccMod) {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0, (now - wardrobe2dLastTs) / 1000));
    wardrobe2dLastTs = now;
    wardrobe2dPhase = (wardrobe2dPhase + dt) % 628;
    wardrobeAccMod.drawAccessories2D(ctx, target, lo, wardrobe2dPhase, hasParts, opts.inCatSpace);
  }
}

function attachEngine2DAfterRender(target: KuroCatEngine): void {
  target.onRenderFishingCatOverlay = (ctx, fishingActive) => {
    renderWardrobe2DPass(ctx, target, {
      inCatSpace: true,
      skipArms: fishingActive,
      skipOverlays: true,
    });
  };
  target.onDrawCustomFishingArm = (ctx, side, sx, sy, px, py, squash) => {
    if (isNonCatBreedId(settings.catBreed) || isActiveOpenCharacter(settings.catBreed)) return false;
    const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
    const parts2d = getActiveCustomParts2D();
    if (!parts2d || !activeCat) return false;
    return drawCustomFishingArm2D(ctx, target, parts2d, activeCat, side, sx, sy, px, py, squash);
  };
  target.onAfterRender = () => {
    if (!target.isFishing2DSceneActive()) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        renderWardrobe2DPass(ctx, target, {
          inCatSpace: false,
          skipArms: false,
          skipOverlays: false,
        });
      }
    }
    win7AfterRenderHook?.();
  };
}

function setAllPeekEdge(edge: PeekEdge): void {
  currentPeekEdge = edge;
  engine?.setPeekEdge(edge);
  engine3d?.setPeekEdge(edge);
}

function setAllPeekPreview(edge: PeekEdge): void {
  currentPeekPreviewEdge = edge;
  engine?.setPeekPreview(edge);
  engine3d?.setPeekPreview(edge);
}

let lastPetSyncAt = 0;
let lastDragVelSyncAt = 0;
function syncPetInteractionToLive(ev: PetInteractionEvent): void {
  const now = performance.now();
  if (ev.kind === 'pet') {
    if (now - lastPetSyncAt < 140) return;
    lastPetSyncAt = now;
  } else if (ev.kind === 'drag' && (typeof ev.vx === 'number' || typeof ev.vy === 'number')) {
    if (now - lastDragVelSyncAt < 45) return;
    lastDragVelSyncAt = now;
  }
  void invoke('broadcast_pet_interaction', { payload: ev, excludeMain: true }).catch(() => {});
}

let treatModeActive = false;
let treatActiveFlavor: TreatFlavor = 'tuna';
let treatPointerDown = false;
let lastTreatClientX = 0;
let lastTreatClientY = 0;
let lastTreatDomMoveAt = 0;
let lastTreatFedCount2d = 0;
let lastTreatFedCount3d = 0;
let suppressTreatEndSync = false;

function normalizeTreatFlavor(raw: string | undefined): TreatFlavor {
  if (raw === 'chicken' || raw === 'salmon' || raw === 'bonito' || raw === 'lobster') return raw;
  return 'chicken';
}

function getActiveTreatEngine(): KuroCatEngine | KuroCatEngine3D | null {
  return active3d && engine3d ? engine3d : engine;
}

function renderTreatHud(st: TreatStatusSnapshot): void {
  if (!treatHudPillEl) return;
  if (!st.active) {
    if (!treatHudPillEl.classList.contains('hidden')) {
      treatHudPillEl.classList.add('hidden');
      syncWin7OverlayFn?.(false);
    }
    return;
  }

  const spec = TREAT_FLAVORS[st.flavor] ?? TREAT_FLAVORS.tuna;
  const pct = Math.round(Math.max(0, Math.min(1, st.amount)) * 100);
  if (treatHudDotEl) {
    treatHudDotEl.style.background = spec.tubePrimary;
  }
  if (treatHudBarFillEl) {
    treatHudBarFillEl.style.width = `${pct}%`;
    treatHudBarFillEl.style.background = `linear-gradient(90deg, ${spec.tubePrimary}, ${spec.pureeColor})`;
  }
  if (treatHudTextEl) {
    const compact = window.innerWidth < 250;
    if (st.phase === 'licking') {
      treatHudTextEl.textContent = compact ? `😋 ${pct}%` : t('toast.treat_hint_licking', { pct });
    } else if (st.phase === 'impatient') {
      treatHudTextEl.textContent = compact ? '💢' : t('toast.treat_hint_impatient');
    } else if (st.phase === 'afterglow') {
      treatHudTextEl.textContent = compact ? '✨ 💛' : t('toast.treat_hint_afterglow');
    } else {
      treatHudTextEl.textContent = compact ? `${spec.icon} ${pct}%` : t('toast.treat_hint_track');
    }
  }
  treatHudPillEl.dataset.phase = st.phase;
  const wasHidden = treatHudPillEl.classList.contains('hidden');
  treatHudPillEl.classList.remove('hidden');
  if (wasHidden) {
    requestAnimationFrame(() => syncWin7OverlayFn?.(false));
  }
}

function cleanupTreatModeDesktop(stopEngines: boolean): void {
  const wasActive = treatModeActive;
  treatModeActive = false;
  treatPointerDown = false;
  canvas.classList.remove('treat-mode');
  canvas3d.classList.remove('treat-mode');
  if (stopEngines) {
    suppressTreatEndSync = true;
    engine?.stopTreatMode();
    engine3d?.stopTreatMode();
    suppressTreatEndSync = false;
  }
  if (treatHudPillEl && !treatHudPillEl.classList.contains('hidden')) {
    treatHudPillEl.classList.add('hidden');
  }
  if (wasActive || stopEngines) {
    void invoke('set_treat_active', { active: false }).catch(() => {});
  }
  syncSantaHatBubbleUI();
  syncWin7OverlayFn?.(false);
}

function handleTreatEngineUpdate(source: '2d' | '3d', st: TreatStatusSnapshot): void {
  if (source === '2d' && st.fedCount > lastTreatFedCount2d) {
    lastTreatFedCount2d = st.fedCount;
    if (!st.autoDemo) {
      void invoke('record_treat_fed', { flavor: st.flavor }).catch(() => {});
      onDesktopTreatFinished(st.flavor);
    }
  } else if (source === '3d' && st.fedCount > lastTreatFedCount3d) {
    lastTreatFedCount3d = st.fedCount;
    if (!st.autoDemo) {
      void invoke('record_treat_fed', { flavor: st.flavor }).catch(() => {});
      onDesktopTreatFinished(st.flavor);
    }
  }

  const activeSource: '2d' | '3d' = active3d && engine3d ? '3d' : '2d';
  if (source !== activeSource) return;

  treatActiveFlavor = st.flavor;
  if (!st.active) {
    if (suppressTreatEndSync) return;
    if (treatModeActive) {
      cleanupTreatModeDesktop(false);
    } else {
      renderTreatHud(st);
    }
    return;
  }
  renderTreatHud(st);
}

function startTreatModeDesktop(flavor?: string): void {
  const resolved = normalizeTreatFlavor(flavor ?? settings.treatFlavor);
  if (
    privacyActive ||
    isNonCatBreedId(settings.catBreed) ||
    !hasFishingTreatStock(fishingSnapshot, resolved)
  ) {
    void invoke('set_treat_active', { active: false }).catch(() => {});
    return;
  }
  closeContextMenu();
  engine3d?.cancelHandover();
  if (tailPickerOpen) closeTailPicker();
  if (currentPeekEdge !== 'none' || (engine?.getPeekEdge() ?? 'none') !== 'none' || (engine3d?.getPeekEdge() ?? 'none') !== 'none') {
    setAllPeekEdge('none');
    scheduleAgentBubbleLayout();
    void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
  }

  treatActiveFlavor = resolved;
  treatModeActive = true;
  treatPointerDown = false;
  lastTreatDomMoveAt = 0;
  canvas.classList.add('treat-mode');
  canvas3d.classList.add('treat-mode');
  void invoke('set_treat_active', { active: true }).catch(() => {});

  suppressTreatEndSync = true;
  if (active3d && engine3d) {
    engine?.stopTreatMode();
    engine3d.startTreatMode(resolved);
  } else {
    engine3d?.stopTreatMode();
    engine?.startTreatMode(resolved);
  }
  suppressTreatEndSync = false;
  const activeTreatEngine = getActiveTreatEngine();
  if (activeTreatEngine) {
    renderTreatHud(activeTreatEngine.getTreatStatus());
  }
  syncSantaHatBubbleUI();
}

// ---- Desktop 3D & 2D Fishing Mode (Cats + DaFeiYu) & Typing-to-Cast Bridge ----
const fishingHudCanvasEl = document.getElementById('fishing-hud-canvas') as HTMLCanvasElement | null;
const fishingTopBarEl = document.getElementById('fishing-top-bar') as HTMLElement | null;
const fishingCrownChoiceEl = document.getElementById('fishing-crown-choice') as HTMLElement | null;

let fishingSnapshot: FishingSnapshot = loadFishingSnapshot();
let fishingController: DesktopFishingLike | null = null;
let fishingControllerKind: '3d' | '2d' | null = null;
let fishingControllerEngine: KuroCatEngine3D | KuroCatEngine | null = null;
let fishingLoading3dPromise: Promise<DesktopFishingController | null> | null = null;
let fishingLoading2dPromise: Promise<DesktopFishingController2D | null> | null = null;
let fishingPersistTimer: number | null = null;
let fishingIdleDisposeTimer: number | null = null;
let fishingPostTrimTimer: number | null = null;
const IDLE_FISHING_DISPOSE_MS = 8000;
let fishingPendingStart = false;
let fishingPendingTestCatch: FishingCatchId | null = null;
let requestFishingWindowDrag: (() => void) | null = null;

function buildFishingCallbacks(): DesktopFishingCallbacks {
  return {
    onSnapshotChange(nextSnap) {
      fishingSnapshot = cloneFishingSnapshot(nextSnap);
      syncFishingSnapshotToBackend(true);
    },
    onStartTreatFeeding(flavor) {
      stopFishingDesktop();
      if (!isNonCatBreedId(settings.catBreed)) {
        startTreatModeDesktop(flavor);
      }
    },
    onExitRequested() {
      stopFishingDesktop();
    },
    onWearCrownChange(wear) {
      const visible = fishingSnapshot.crownUnlocked && wear;
      fishingSnapshot.wearCrown = visible;
      if (visible && knittingPersisted.wearSantaHat) {
        knittingPersisted = { ...knittingPersisted, wearSantaHat: false };
        persistKnittingState(true);
      }
      engine3d?.setCrownVisible(visible);
      engine?.setCrownVisible(visible);
      engine?.setSantaHatVisible(isSantaHatActive());
      if (active3d && engine3d) syncEngine3DState();
      else if (engine) syncEngine2DState();
      syncFishingSnapshotToBackend(true);
    },
    onDragWindowRequested() {
      requestFishingWindowDrag?.();
    },
    hasCustomHeadAccessory() {
      if (!isPlazaAccessorySlotSupportedForBreed(settings.catBreed, 'headTop')) return false;
      return hasPlazaHeadTop(getEffectiveWardrobeLoadout());
    },
    isSoundMuted() {
      return Boolean(settings.soundMuted);
    },
    getSoundVolume() {
      const v = settings.soundVolume;
      if (typeof v !== 'number' || !Number.isFinite(v)) return 1;
      return v > 1 ? Math.max(0, Math.min(1, v / 100)) : Math.max(0, Math.min(1, v));
    },
  };
}

function cancelPendingFishingDispose(): void {
  if (fishingIdleDisposeTimer !== null) {
    window.clearTimeout(fishingIdleDisposeTimer);
    fishingIdleDisposeTimer = null;
  }
  if (fishingPostTrimTimer !== null) {
    window.clearTimeout(fishingPostTrimTimer);
    fishingPostTrimTimer = null;
  }
}

function scheduleFishingIdleDispose(): void {
  cancelPendingFishingDispose();
  if (!fishingController || fishingSnapshot.active) return;
  fishingIdleDisposeTimer = window.setTimeout(() => {
    fishingIdleDisposeTimer = null;
    if (!fishingSnapshot.active && fishingController) {
      disposeFishingController();
      void invoke('trim_idle_memory', { force: true }).catch(() => {});
      // Follow-up OS working-set trim once V8 GC settles freed WebGL/2D fishing buffers
      fishingPostTrimTimer = window.setTimeout(() => {
        fishingPostTrimTimer = null;
        if (!fishingSnapshot.active && !fishingController) {
          void invoke('trim_idle_memory', { force: true }).catch(() => {});
        }
      }, 1800);
    }
  }, IDLE_FISHING_DISPOSE_MS);
}

function syncFishingSnapshotToBackend(immediate = false): void {
  if (isTauriRuntime && !progressHydrated) return;
  const payload = cloneFishingSnapshot(fishingSnapshot);
  if (isTauriRuntime) {
    void invoke('sync_fishing_state', { snapshot: payload }).catch(() => {});
  }
  if (immediate) {
    if (fishingPersistTimer !== null) {
      window.clearTimeout(fishingPersistTimer);
      fishingPersistTimer = null;
    }
    saveFishingSnapshot(fishingSnapshot);
  } else if (fishingPersistTimer === null) {
    fishingPersistTimer = window.setTimeout(() => {
      fishingPersistTimer = null;
      saveFishingSnapshot(fishingSnapshot);
    }, 300);
  }
}

function onDesktopTreatFinished(flavor?: string): void {
  consumeFishingTreatOnSnapshot(fishingSnapshot, flavor ?? treatActiveFlavor);
  fishingSnapshot.luckyCastsLeft = 3;
  fishingController?.applySnapshotFromStore(fishingSnapshot);
  fishingController?.onTreatFeedingFinished(true);
  syncFishingSnapshotToBackend(true);
}

function disposeFishingController(): void {
  cancelPendingFishingDispose();
  const prevKind = fishingControllerKind;
  if (fishingController) {
    try {
      fishingController.dispose();
    } catch {
      // ignore dispose errors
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
  fishingPendingStart = false;
  fishingPendingTestCatch = null;
  if (fishingSnapshot.active) {
    fishingSnapshot.active = false;
    if (isTauriRuntime) {
      void invoke('set_fishing_active', { active: false }).catch(() => {});
    }
    syncFishingSnapshotToBackend(true);
  }
  agentCompanion.syncExternalActivityState();
}

function stopFishingDesktop(): void {
  fishingPendingStart = false;
  fishingPendingTestCatch = null;
  if (fishingController?.isActive()) {
    fishingController.stop();
  }
  engine3d?.setExternalRenderHook(null);
  engine?.setFishing2DHook(null);
  canvas3d.classList.remove('fishing-mode');
  canvas.classList.remove('fishing-mode');
  if (fishingSnapshot.active) {
    fishingSnapshot.active = false;
  }
  if (isTauriRuntime) {
    void invoke('set_fishing_active', { active: false }).catch(() => {});
  }
  syncFishingSnapshotToBackend(true);
  agentCompanion.syncExternalActivityState();
  syncSantaHatBubbleUI();
  scheduleFishingIdleDispose();
}

async function ensureFishingController3D(): Promise<DesktopFishingController | null> {
  if (!engine3d || !fishingHudCanvasEl || !fishingTopBarEl || !fishingCrownChoiceEl) {
    return null;
  }
  if (fishingController && fishingControllerKind === '3d' && fishingControllerEngine === engine3d) {
    return fishingController as DesktopFishingController;
  }
  if (fishingController) {
    disposeFishingController();
  }
  if (!fishingLoading3dPromise) {
    const targetEngine = engine3d;
    fishingLoading3dPromise = import('./fishingDesktop')
      .then(({ DesktopFishingController }) => {
        if (!engine3d || engine3d !== targetEngine || engine3d.isContextLost()) {
          return null;
        }
        const ctrl = new DesktopFishingController(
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
        console.error('[KuroCat-Fishing] failed to load 3D fishing module:', err);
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
    disposeFishingController();
  }
  if (!fishingLoading2dPromise) {
    const targetEngine = engine;
    fishingLoading2dPromise = import('./fishingDesktop2d')
      .then(({ DesktopFishingController2D }) => {
        if (!engine || engine !== targetEngine) {
          return null;
        }
        const ctrl = new DesktopFishingController2D(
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
        console.error('[KuroCat-Fishing] failed to load 2D fishing module:', err);
        return null;
      })
      .finally(() => {
        fishingLoading2dPromise = null;
      });
  }
  return await fishingLoading2dPromise;
}

async function startFishingDesktop(testCatchId?: FishingCatchId): Promise<void> {
  cancelPendingFishingDispose();
  if (privacyActive) {
    void invoke('set_fishing_active', { active: false }).catch(() => {});
    return;
  }
  closeContextMenu();
  engine3d?.cancelHandover();
  if (tailPickerOpen) closeTailPicker();
  if (treatModeActive) cleanupTreatModeDesktop(true);
  if (
    currentPeekEdge !== 'none' ||
    (engine?.getPeekEdge() ?? 'none') !== 'none' ||
    (engine3d?.getPeekEdge() ?? 'none') !== 'none'
  ) {
    setAllPeekEdge('none');
    scheduleAgentBubbleLayout();
    void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
  }

  const use3d = wants3DNow();
  if (use3d) {
    if (!engine3d || !active3d) {
      fishingPendingStart = true;
      fishingPendingTestCatch = testCatchId ?? null;
      activateRenderEngine();
      return;
    }
    const ctrl = await ensureFishingController3D();
    if (!ctrl || !engine3d || !active3d) {
      void invoke('set_fishing_active', { active: false }).catch(() => {});
      return;
    }
    ctrl.applySnapshotFromStore(fishingSnapshot);
    engine3d.setCrownVisible(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
    engine3d.setExternalRenderHook((dt) => {
      ctrl.stepFrame(dt);
    });
    canvas3d.classList.add('fishing-mode');
    ctrl.start();
    if (testCatchId) {
      ctrl.triggerBite(testCatchId);
    } else if (import.meta.env.DEV && !isTauriRuntime) {
      const q = new URLSearchParams(window.location.search);
      const qPhase = q.get('fishingPhase');
      const qCatch = q.get('catch') as FishingCatchId | null;
      if (qPhase === 'reeling' || qPhase === 'caught') {
        const catchId: FishingCatchId =
          qCatch === 'drumstick' || qCatch === 'salmon' || qCatch === 'lobster' || qCatch === 'crown'
            ? qCatch
            : 'salmon';
        ctrl.debugForcePhase(qPhase, catchId);
      }
    }
    fishingSnapshot = cloneFishingSnapshot(ctrl.getSnapshot());
    fishingSnapshot.active = true;
    agentCompanion.syncExternalActivityState();
    syncSantaHatBubbleUI();
    if (isTauriRuntime) {
      void invoke('set_fishing_active', { active: true }).catch(() => {});
    }
    syncFishingSnapshotToBackend(true);
    return;
  }

  // Native pure-2D Fishing path (works for 2D Cats, DaFeiYu, Win7, and WebGL-fallback machines!)
  if (active3d || !engine) {
    activateRenderEngine();
    const loaded = await ensureEngine2D();
    if (!loaded || wants3DNow()) {
      void invoke('set_fishing_active', { active: false }).catch(() => {});
      return;
    }
    canvas3d.classList.add('hidden');
    canvas.classList.remove('hidden');
    syncEngine2DState();
    loaded.start();
  }
  const ctrl2d = await ensureFishingController2D();
  if (!ctrl2d || !engine || active3d) {
    void invoke('set_fishing_active', { active: false }).catch(() => {});
    return;
  }
  ctrl2d.applySnapshotFromStore(fishingSnapshot);
  engine.setCrownVisible(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
  canvas.classList.add('fishing-mode');
  ctrl2d.start();
  if (testCatchId) {
    ctrl2d.triggerBite(testCatchId);
  }
  fishingSnapshot = cloneFishingSnapshot(ctrl2d.getSnapshot());
  fishingSnapshot.active = true;
  agentCompanion.syncExternalActivityState();
  syncSantaHatBubbleUI();
  if (isTauriRuntime) {
    void invoke('set_fishing_active', { active: true }).catch(() => {});
  }
  syncFishingSnapshotToBackend(true);
}

function handleFishingMenuCommand(cmd: FishingMenuCommand): void {
  if (!cmd || typeof cmd.action !== 'string') return;
  switch (cmd.action) {
    case 'start':
      void startFishingDesktop();
      break;
    case 'stop':
      stopFishingDesktop();
      break;
    case 'set-rule-mode': {
      const nextMode: FishingRuleMode = normalizeFishingRuleMode(cmd.mode);
      fishingSnapshot.ruleMode = nextMode;
      fishingSnapshot.typingCountEnabled = nextMode === 'focus';
      fishingController?.setRuleMode(nextMode);
      syncFishingSnapshotToBackend(true);
      break;
    }
    case 'set-reel-mode':
      fishingSnapshot.reelMode = 'bar';
      fishingController?.setReelMode('bar');
      syncFishingSnapshotToBackend(true);
      break;
    case 'set-play-mode':
      if (cmd.mode === 'companion' || cmd.mode === 'manual') {
        fishingSnapshot.playMode = cmd.mode;
        fishingController?.setPlayMode(cmd.mode);
        syncFishingSnapshotToBackend(true);
      }
      break;
    case 'set-scene':
      fishingSnapshot.sceneId = 'boat';
      fishingController?.setSceneId('boat');
      syncFishingSnapshotToBackend(true);
      break;
    case 'set-typing-count': {
      const nextMode: FishingRuleMode = cmd.enabled ? 'focus' : 'casual';
      fishingSnapshot.ruleMode = nextMode;
      fishingSnapshot.typingCountEnabled = nextMode === 'focus';
      fishingController?.setRuleMode(nextMode);
      syncFishingSnapshotToBackend(true);
      break;
    }
    case 'exchange-treat': {
      const flv: FishingTreatFlavor = normalizeFishingTreatFlavor(cmd.flavor);
      if (fishingController) {
        fishingController.exchangeTreat(flv);
        fishingSnapshot = cloneFishingSnapshot(fishingController.getSnapshot());
        syncFishingSnapshotToBackend(true);
      } else if (fishingSnapshot.ingredients[flv] >= 1) {
        fishingSnapshot.ingredients[flv] -= 1;
        fishingSnapshot.treatBag[flv] += 1;
        syncFishingSnapshotToBackend(true);
      }
      break;
    }
    case 'feed-treat': {
      // Strictly forbid non-cat characters (e.g. Naiwa, DaFeiYu) from eating or consuming cat treats!
      const flv: FishingTreatFlavor = normalizeFishingTreatFlavor(cmd.flavor);
      if (
        privacyActive ||
        isNonCatBreedId(settings.catBreed) ||
        !hasFishingTreatStock(fishingSnapshot, flv)
      ) {
        syncFishingSnapshotToBackend(true);
        return;
      }
      // Do NOT deduct stock upfront (#239): consume 1 treat only in `onDesktopTreatFinished()`
      // once the cat actually finishes eating!
      if (fishingSnapshot.active) {
        stopFishingDesktop();
      }
      startTreatModeDesktop(flv);
      break;
    }
    case 'toggle-crown': {
      if (!fishingSnapshot.crownUnlocked) return;
      const nextWear = typeof cmd.wear === 'boolean' ? cmd.wear : !fishingSnapshot.wearCrown;
      fishingSnapshot.wearCrown = nextWear;
      if (nextWear && knittingPersisted.wearSantaHat) {
        knittingPersisted = { ...knittingPersisted, wearSantaHat: false };
        persistKnittingState(true);
      }
      engine3d?.setCrownVisible(nextWear);
      engine?.setCrownVisible(nextWear);
      engine?.setSantaHatVisible(isSantaHatActive());
      if (fishingController) {
        fishingController.setWearCrown(nextWear);
      } else {
        if (active3d && engine3d) syncEngine3DState();
        else if (engine) syncEngine2DState();
        syncFishingSnapshotToBackend(true);
      }
      break;
    }
    case 'toggle-gold-rod': {
      if (!fishingSnapshot.goldRodUnlocked) return;
      const nextUse = typeof cmd.use === 'boolean' ? cmd.use : !fishingSnapshot.useGoldRod;
      fishingSnapshot.useGoldRod = nextUse;
      fishingController?.setUseGoldRod(nextUse);
      syncFishingSnapshotToBackend(true);
      break;
    }
    case 'summon-test':
      void startFishingDesktop(cmd.catchId);
      break;
  }
}

// Lazy-loaded Three.js 3D engine (NEVER imported when user stays in 2D mode -> +0 MB overhead!)
let engine3d: KuroCatEngine3D | null = null;
let loading3dPromise: Promise<void> | null = null;
let dispose3dTimer: number | null = null;
const IDLE_3D_DISPOSE_MS = 8000;
let webgl3dUnavailable = false;
let isWin7Ulw = false;
let lastPadPoints: readonly PadPoint[] = [];
let padUnavailable = false;
let active3d = false;
let privacyActive = false;
let gameActive = false;
let gpuEcoActive = false;
let tabletActive = false;
let gamepadActive = false;

const MIN_BUBBLE_STAGE_W_LOG = 280;

type BubbleHeadroomInsets = {
  top: number;
  left: number;
  right: number;
  epoch?: number;
  stale?: boolean;
  baseWidth?: number;
  baseHeight?: number;
};
type BubbleHeadroomRequest = { top: number; horiz: number };

let appliedBubbleHeadroomLog = 0;
let appliedBubbleLeftLog = 0;
let appliedBubbleRightLog = 0;
let canonicalBaseStageW = 0;
let canonicalBaseStageH = 0;
let bubbleHeadroomEpoch = 0;
let lastBubbleReqTop = 0;
let lastBubbleReqHoriz = 0;
let bubbleHeadroomInFlight = false;
let pendingResizeAfterHeadroom = false;
let bubbleHeadroomQueuedReq: BubbleHeadroomRequest | null = null;
let bubbleHeadroomShrinkTimer: number | null = null;
let bubbleLayoutRafId: number | null = null;

function isBubbleHeadroomActiveOrInFlight(): boolean {
  return (
    bubbleHeadroomInFlight ||
    appliedBubbleHeadroomLog > 0 ||
    appliedBubbleLeftLog > 0 ||
    appliedBubbleRightLog > 0
  );
}

function updateCanonicalBaseStage(baseWidth?: number, baseHeight?: number): void {
  if (typeof baseWidth === 'number' && Number.isFinite(baseWidth) && baseWidth > 0) {
    canonicalBaseStageW = Math.max(1, Math.round(baseWidth));
  }
  if (typeof baseHeight === 'number' && Number.isFinite(baseHeight) && baseHeight > 0) {
    canonicalBaseStageH = Math.max(1, Math.round(baseHeight));
  }
}

function syncBubblePadCssFromApplied(): void {
  if (appliedBubbleLeftLog > 0 || appliedBubbleRightLog > 0) {
    document.documentElement.style.setProperty('--bubble-pad-left', `${appliedBubbleLeftLog}px`);
    document.documentElement.style.setProperty('--bubble-pad-right', `${appliedBubbleRightLog}px`);
  } else {
    document.documentElement.style.removeProperty('--bubble-pad-left');
    document.documentElement.style.removeProperty('--bubble-pad-right');
  }
}

/**
 * Mirrors Rust `compute_horizontal_extension` (symmetric split with bezel spill) so in-flight
 * CSS `--bubble-pad-left` matches Rust's exact `left / (left + right)` ratio even when parked
 * against the right/left screen bezel (#232).
 */
function estimateInFlightLeftRatio(baseStageW: number, requestedHoriz: number): number {
  if (requestedHoriz <= 0 || typeof window === 'undefined' || !window.screen) {
    return 0.5;
  }
  const scr = window.screen as Screen & { availLeft?: number };
  const winLeft = Number.isFinite(window.screenX) ? window.screenX : NaN;
  const availLeft =
    typeof scr.availLeft === 'number' && Number.isFinite(scr.availLeft) ? scr.availLeft : 0;
  const availWidth =
    Number.isFinite(scr.availWidth) && scr.availWidth > 0 ? scr.availWidth : NaN;
  if (!Number.isFinite(winLeft) || !Number.isFinite(availWidth)) {
    return 0.5;
  }
  const workLeft = availLeft;
  const workRight = availLeft + availWidth;
  if (winLeft + baseStageW < workLeft - 2 || winLeft > workRight + 2) {
    return 0.5;
  }
  const petLeft = winLeft + appliedBubbleLeftLog;
  const availL = Math.max(0, petLeft - workLeft);
  const availR = Math.max(0, workRight - (petLeft + baseStageW));
  const total = Math.min(requestedHoriz, availL + availR);
  if (total <= 0) {
    return 0.5;
  }
  const idealLeft = total / 2;
  const idealRight = total - idealLeft;
  let estLeft: number;
  if (idealLeft > availL) {
    estLeft = availL;
  } else if (idealRight > availR) {
    const estRight = availR;
    estLeft = Math.min(total - estRight, availL);
  } else {
    estLeft = idealLeft;
  }
  const ratio = estLeft / total;
  return Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0.5;
}

function setInFlightBubblePadLeft(baseStageW: number, ratio: number): void {
  if (ratio <= 0.001) {
    document.documentElement.style.setProperty('--bubble-pad-left', '0px');
  } else if (ratio >= 0.999) {
    document.documentElement.style.setProperty(
      '--bubble-pad-left',
      `calc(100vw - ${baseStageW}px)`,
    );
  } else {
    document.documentElement.style.setProperty(
      '--bubble-pad-left',
      `calc((100vw - ${baseStageW}px) * ${ratio.toFixed(6)})`,
    );
  }
}

function clearTransientStageLocks(): void {
  document.documentElement.style.removeProperty('--pet-stage-h');
  document.documentElement.style.removeProperty('--bubble-stage-w');
}

function resetBubbleHeadroomCss(nextEpoch?: number): void {
  if (typeof nextEpoch === 'number' && Number.isFinite(nextEpoch) && nextEpoch > bubbleHeadroomEpoch) {
    bubbleHeadroomEpoch = nextEpoch;
  } else {
    bubbleHeadroomEpoch += 1;
  }
  appliedBubbleHeadroomLog = 0;
  appliedBubbleLeftLog = 0;
  appliedBubbleRightLog = 0;
  canonicalBaseStageW = 0;
  canonicalBaseStageH = 0;
  lastBubbleReqTop = 0;
  lastBubbleReqHoriz = 0;
  bubbleHeadroomQueuedReq = null;
  if (bubbleHeadroomShrinkTimer !== null) {
    window.clearTimeout(bubbleHeadroomShrinkTimer);
    bubbleHeadroomShrinkTimer = null;
  }
  document.documentElement.style.setProperty('--bubble-headroom', '0px');
  document.documentElement.style.removeProperty('--bubble-pad-left');
  document.documentElement.style.removeProperty('--bubble-pad-right');
  clearTransientStageLocks();
}

function applyBubbleHeadroomSync(raw: BubbleHeadroomInsets | null): void {
  if (!raw || typeof raw !== 'object' || raw.stale) return;
  const nextEpoch = typeof raw.epoch === 'number' && Number.isFinite(raw.epoch) ? raw.epoch : 0;
  if (nextEpoch < bubbleHeadroomEpoch) return;

  const nextTop = Number.isFinite(raw.top) && raw.top > 0 ? raw.top : 0;
  const nextLeft = Number.isFinite(raw.left) && raw.left > 0 ? raw.left : 0;
  const nextRight = Number.isFinite(raw.right) && raw.right > 0 ? raw.right : 0;

  const insetsChanged =
    Math.abs(nextTop - appliedBubbleHeadroomLog) > 0.01 ||
    Math.abs(nextLeft - appliedBubbleLeftLog) > 0.01 ||
    Math.abs(nextRight - appliedBubbleRightLog) > 0.01;

  const epochAdvanced = nextEpoch > bubbleHeadroomEpoch;
  bubbleHeadroomEpoch = nextEpoch;
  appliedBubbleHeadroomLog = nextTop;
  appliedBubbleLeftLog = nextLeft;
  appliedBubbleRightLog = nextRight;
  lastBubbleReqTop = Math.round(nextTop);
  lastBubbleReqHoriz = Math.round(nextLeft + nextRight);
  if (epochAdvanced) {
    bubbleHeadroomQueuedReq = null;
  }
  if (nextTop <= 0 && nextLeft <= 0 && nextRight <= 0 && bubbleHeadroomShrinkTimer !== null) {
    window.clearTimeout(bubbleHeadroomShrinkTimer);
    bubbleHeadroomShrinkTimer = null;
  }
  updateCanonicalBaseStage(raw.baseWidth, raw.baseHeight);

  document.documentElement.style.setProperty('--bubble-headroom', `${nextTop}px`);
  syncBubblePadCssFromApplied();
  clearTransientStageLocks();
  if (insetsChanged) {
    engine?.resize();
    engine3d?.resize();
  }
  applyAgentBubbleStackPosition();
}

function getPetStageHeight(): number {
  if (!isBubbleHeadroomActiveOrInFlight()) {
    if (window.innerHeight > 0) {
      canonicalBaseStageH = Math.max(1, Math.round(window.innerHeight));
    }
    const raw = petStageEl?.clientHeight
      ? Math.min(petStageEl.clientHeight, window.innerHeight)
      : Math.max(1, Math.round(window.innerHeight));
    return Math.max(1, raw);
  }
  if (canonicalBaseStageH > 0) {
    return canonicalBaseStageH;
  }
  const insetDerived = Math.max(1, Math.round(window.innerHeight - appliedBubbleHeadroomLog));
  const raw = petStageEl?.clientHeight ? Math.min(petStageEl.clientHeight, window.innerHeight) : insetDerived;
  return Math.max(1, raw);
}

function getPetStageWidth(): number {
  if (!isBubbleHeadroomActiveOrInFlight()) {
    const handoverActive = Boolean(document.documentElement.style.getPropertyValue('--pet-stage-w'));
    if (!handoverActive && window.innerWidth > 0) {
      canonicalBaseStageW = Math.max(1, Math.round(window.innerWidth));
    }
    const raw = petStageEl?.clientWidth
      ? Math.min(petStageEl.clientWidth, window.innerWidth)
      : Math.max(1, Math.round(window.innerWidth));
    return Math.max(1, raw);
  }
  if (canonicalBaseStageW > 0) {
    return canonicalBaseStageW;
  }
  const insetDerived = Math.max(
    1,
    Math.round(window.innerWidth - appliedBubbleLeftLog - appliedBubbleRightLog),
  );
  const raw = petStageEl?.clientWidth ? Math.min(petStageEl.clientWidth, window.innerWidth) : insetDerived;
  return Math.max(1, raw);
}

function getActiveBubbleHeadwearTier(): AgentBubbleHeadwearTier {
  const breedId = settings.catBreed;
  if (isGoldenCrownActive()) {
    return 'crown';
  }
  if (isSantaHatActive()) {
    return 'hat';
  }
  if (isPlazaAccessorySlotSupportedForBreed(breedId, 'headTop')) {
    const lo = getEffectiveWardrobeLoadout();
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
  if (!isNonCatBreedId(breedId) && Boolean(fishingController?.isActive() || fishingSnapshot.active)) {
    return 'hat';
  }
  return 'none';
}

function applyAgentBubbleStackPosition(): {
  neededHeadroomLog: number;
  neededHorizLog: number;
  visible: boolean;
} {
  if (!agentBubbleEl && !santaHatBubbleEl) {
    return { neededHeadroomLog: 0, neededHorizLog: 0, visible: false };
  }
  const peek = currentPeekEdge;
  if (agentBubbleEl) agentBubbleEl.dataset.peek = peek;
  if (santaHatBubbleEl) santaHatBubbleEl.dataset.peek = peek;

  const stageH = getPetStageHeight();
  const stageW = getPetStageWidth();
  const anchor = computeAgentBubbleAnchor({
    stageHeight: stageH,
    peekEdge: peek,
    is3D: Boolean(active3d && engine3d),
    keyboardLayout: settings.keyboardLayout,
    headphonesOn: isNonCatBreedId(settings.catBreed) ? false : shouldWearHeadphonesNow(),
    catBreed: settings.catBreed,
    headwear: getActiveBubbleHeadwearTier(),
  });

  const agentVisible = Boolean(
    agentBubbleEl &&
      !agentBubbleEl.classList.contains('hidden') &&
      agentCompanion.getActiveSessionCount() > 0,
  );
  const santaVisible = Boolean(
    santaHatBubbleEl && !santaHatBubbleEl.classList.contains('hidden'),
  );
  const visible = agentVisible || santaVisible;
  const agentH = agentVisible && agentBubbleEl ? agentBubbleEl.offsetHeight : 0;
  const santaH = santaVisible && santaHatBubbleEl ? santaHatBubbleEl.offsetHeight : 0;
  const santaTailPx = santaVisible && !agentVisible ? 6 : 0;
  const stackGap = agentVisible && santaVisible ? 6 : 0;
  const totalStackH = agentH + stackGap + santaH + santaTailPx;
  const topMargin = 6;
  const neededHeadroomLog = visible
    ? Math.max(0, Math.ceil(totalStackH - anchor.builtInHeadroomPx))
    : 0;
  const handoverActive = Boolean(document.documentElement.style.getPropertyValue('--pet-stage-w'));
  const neededHorizLog =
    visible && !handoverActive
      ? Math.max(0, Math.ceil(MIN_BUBBLE_STAGE_W_LOG - stageW))
      : 0;

  // Clamp bottom against the actual window height so even when parked at the top bezel of the
  // monitor (where native headroom expansion clamps to work_area.top), the top pill never clips.
  const effectiveWinH = Math.max(stageH, window.innerHeight, stageH + appliedBubbleHeadroomLog);
  const maxSafeBottom = Math.max(0, Math.floor(effectiveWinH - totalStackH - topMargin));
  const baseBottom = visible
    ? Math.min(anchor.desiredBottomPx, maxSafeBottom)
    : anchor.desiredBottomPx;
  if (agentBubbleEl) {
    agentBubbleEl.style.setProperty('--agent-bubble-bottom', `${baseBottom}px`);
  }
  if (santaHatBubbleEl) {
    santaHatBubbleEl.dataset.stacked = agentVisible ? 'above' : 'solo';
    const santaBottom = agentVisible ? baseBottom + agentH + stackGap : baseBottom + santaTailPx;
    santaHatBubbleEl.style.setProperty('--santa-bubble-bottom', `${santaBottom}px`);
  }

  return { neededHeadroomLog, neededHorizLog, visible };
}

function flushBubbleHeadroomRequest(req: BubbleHeadroomRequest): void {
  if (!isTauriRuntime) return;
  const targetTop = Math.max(0, Math.round(req.top));
  const targetHoriz = Math.max(0, Math.round(req.horiz));
  const curTop = Math.round(appliedBubbleHeadroomLog);
  const curHoriz = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);
  if (
    !bubbleHeadroomInFlight &&
    ((targetTop === curTop && targetHoriz === curHoriz) ||
      (targetTop === lastBubbleReqTop && targetHoriz === lastBubbleReqHoriz))
  ) {
    return;
  }
  if (bubbleHeadroomInFlight) {
    bubbleHeadroomQueuedReq = { top: targetTop, horiz: targetHoriz };
    return;
  }

  // Temporarily lock `#pet-stage` dimensions across EVERY in-flight transition (0->N, N->M, N->0)
  // while native expansion or collapse runs, then release immediately once resolved so `.pet-stage`
  // stays driven by reactive `calc(100vw - left - right)` / `calc(100vh - top)` with zero bounce (#177, #232).
  if (targetTop !== curTop) {
    const baseStageH = Math.max(1, Math.round(getPetStageHeight()));
    document.documentElement.style.setProperty('--pet-stage-h', `${baseStageH}px`);
  }
  const hasHorizApplied = appliedBubbleLeftLog > 0 || appliedBubbleRightLog > 0;
  if (targetHoriz !== curHoriz) {
    const baseStageW = Math.max(1, Math.round(getPetStageWidth()));
    document.documentElement.style.setProperty('--bubble-stage-w', `${baseStageW}px`);
    if (targetHoriz > 0 && !hasHorizApplied) {
      const estRatio = estimateInFlightLeftRatio(baseStageW, targetHoriz);
      setInFlightBubblePadLeft(baseStageW, estRatio);
    } else if (hasHorizApplied) {
      if (appliedBubbleLeftLog <= 0.5) {
        setInFlightBubblePadLeft(baseStageW, 0);
      } else if (appliedBubbleRightLog <= 0.5) {
        setInFlightBubblePadLeft(baseStageW, 1);
      } else {
        const appliedTotal = appliedBubbleLeftLog + appliedBubbleRightLog;
        setInFlightBubblePadLeft(
          baseStageW,
          appliedTotal > 0 ? appliedBubbleLeftLog / appliedTotal : 0.5,
        );
      }
    }
  }

  const reqEpoch = bubbleHeadroomEpoch;
  lastBubbleReqTop = targetTop;
  lastBubbleReqHoriz = targetHoriz;
  bubbleHeadroomInFlight = true;
  pendingResizeAfterHeadroom = false;
  void invoke<BubbleHeadroomInsets | number>('set_agent_bubble_headroom', {
    requestedLog: targetTop,
    requestedHorizLog: targetHoriz,
    expectedEpoch: reqEpoch,
  })
    .then((raw) => {
      if (reqEpoch !== bubbleHeadroomEpoch) {
        clearTransientStageLocks();
        if (pendingResizeAfterHeadroom) {
          pendingResizeAfterHeadroom = false;
          engine?.resize();
          engine3d?.resize();
        }
        return;
      }
      if (typeof raw !== 'number' && raw?.stale) {
        if (typeof raw.epoch === 'number' && raw.epoch > bubbleHeadroomEpoch) {
          bubbleHeadroomEpoch = raw.epoch;
        }
        updateCanonicalBaseStage(raw.baseWidth, raw.baseHeight);
        syncBubblePadCssFromApplied();
        clearTransientStageLocks();
        if (pendingResizeAfterHeadroom) {
          pendingResizeAfterHeadroom = false;
          engine?.resize();
          engine3d?.resize();
        }
        scheduleAgentBubbleLayout();
        return;
      }
      const parsed: BubbleHeadroomInsets =
        typeof raw === 'number'
          ? { top: Number.isFinite(raw) && raw > 0 ? raw : 0, left: 0, right: 0 }
          : {
              top: Number.isFinite(raw?.top) && raw.top > 0 ? raw.top : 0,
              left: Number.isFinite(raw?.left) && raw.left > 0 ? raw.left : 0,
              right: Number.isFinite(raw?.right) && raw.right > 0 ? raw.right : 0,
              epoch: raw?.epoch,
              baseWidth: raw?.baseWidth,
              baseHeight: raw?.baseHeight,
            };
      if (typeof parsed.epoch === 'number' && parsed.epoch > bubbleHeadroomEpoch) {
        bubbleHeadroomEpoch = parsed.epoch;
      }
      updateCanonicalBaseStage(parsed.baseWidth, parsed.baseHeight);
      appliedBubbleHeadroomLog = parsed.top;
      appliedBubbleLeftLog = parsed.left;
      appliedBubbleRightLog = parsed.right;

      document.documentElement.style.setProperty('--bubble-headroom', `${parsed.top}px`);
      syncBubblePadCssFromApplied();
      // Always release temporary px locks so `.pet-stage` tracks real viewport dimensions
      // via `calc(100vw - left - right)` / `calc(100vh - top)`.
      clearTransientStageLocks();
      pendingResizeAfterHeadroom = false;
      engine?.resize();
      engine3d?.resize();
      const after = applyAgentBubbleStackPosition();
      const appliedTopRound = Math.round(appliedBubbleHeadroomLog);
      const appliedHorizRound = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);
      const needsFollowUpGrow =
        after.visible &&
        ((appliedTopRound > 0
          ? after.neededHeadroomLog > appliedTopRound + 1
          : after.neededHeadroomLog > 0) ||
          (appliedHorizRound > 0
            ? after.neededHorizLog > appliedHorizRound + 1
            : after.neededHorizLog > 0));
      const needsFollowUpCollapse =
        !after.visible && (appliedTopRound > 0 || appliedHorizRound > 0);
      if (needsFollowUpGrow || needsFollowUpCollapse) {
        scheduleAgentBubbleLayout();
      }
    })
    .catch(() => {
      syncBubblePadCssFromApplied();
      clearTransientStageLocks();
      pendingResizeAfterHeadroom = false;
      engine?.resize();
      engine3d?.resize();
    })
    .finally(() => {
      bubbleHeadroomInFlight = false;
      const queued = bubbleHeadroomQueuedReq;
      bubbleHeadroomQueuedReq = null;
      if (
        queued !== null &&
        reqEpoch === bubbleHeadroomEpoch &&
        (queued.top !== Math.round(appliedBubbleHeadroomLog) ||
          queued.horiz !== Math.round(appliedBubbleLeftLog + appliedBubbleRightLog))
      ) {
        flushBubbleHeadroomRequest(queued);
      }
    });
}

function syncAgentBubbleLayout(): void {
  const { neededHeadroomLog, neededHorizLog, visible } = applyAgentBubbleStackPosition();
  if (isWin7Ulw) {
    // Win7 ULW keeps a fixed-size presenter window (bubble_headroom is a no-op on Win7);
    // skip headroom IPC/stage-lock churn and immediately refresh the clipped overlay HRGN
    // for single-line / two-line `[data-has-meta='1']` agent bubbles & Santa bubble.
    syncWin7OverlayFn?.(false);
    return;
  }
  const currentTop = Math.round(appliedBubbleHeadroomLog);
  const currentHoriz = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);

  if (visible) {
    // Sticky high-water-mark while bubbles are visible: never shrink mid-session (the transparent
    // apron is click-through) and require a >=2px deadband when already expanded (#232).
    if (bubbleHeadroomShrinkTimer !== null) {
      window.clearTimeout(bubbleHeadroomShrinkTimer);
      bubbleHeadroomShrinkTimer = null;
    }
    if (
      bubbleHeadroomQueuedReq !== null &&
      bubbleHeadroomQueuedReq.top === 0 &&
      bubbleHeadroomQueuedReq.horiz === 0
    ) {
      bubbleHeadroomQueuedReq = null;
    }
    const baseTop = bubbleHeadroomInFlight
      ? (bubbleHeadroomQueuedReq?.top ?? lastBubbleReqTop)
      : currentTop;
    const baseHoriz = bubbleHeadroomInFlight
      ? (bubbleHeadroomQueuedReq?.horiz ?? lastBubbleReqHoriz)
      : currentHoriz;
    const topNeedsGrow =
      baseTop > 0 ? neededHeadroomLog > baseTop + 1 : neededHeadroomLog > 0;
    const horizNeedsGrow =
      baseHoriz > 0 ? neededHorizLog > baseHoriz + 1 : neededHorizLog > 0;
    if (topNeedsGrow || horizNeedsGrow) {
      flushBubbleHeadroomRequest({
        top: topNeedsGrow ? Math.max(neededHeadroomLog, baseTop) : baseTop,
        horiz: horizNeedsGrow ? Math.max(neededHorizLog, baseHoriz) : baseHoriz,
      });
    }
    return;
  }

  // No bubbles visible: collapse back to zero only after the 260ms fade-out / churn grace window.
  const hasPendingExpand =
    bubbleHeadroomInFlight && (lastBubbleReqTop > 0 || lastBubbleReqHoriz > 0);
  if (currentTop > 0 || currentHoriz > 0 || hasPendingExpand) {
    if (bubbleHeadroomShrinkTimer !== null) {
      window.clearTimeout(bubbleHeadroomShrinkTimer);
    }
    bubbleHeadroomShrinkTimer = window.setTimeout(() => {
      bubbleHeadroomShrinkTimer = null;
      const latest = applyAgentBubbleStackPosition();
      if (latest.visible) return;
      const curT = Math.round(appliedBubbleHeadroomLog);
      const curH = Math.round(appliedBubbleLeftLog + appliedBubbleRightLog);
      const pendingGrow =
        bubbleHeadroomInFlight && (lastBubbleReqTop > 0 || lastBubbleReqHoriz > 0);
      if (curT > 0 || curH > 0 || pendingGrow) {
        flushBubbleHeadroomRequest({ top: 0, horiz: 0 });
      }
    }, 260);
  } else if (bubbleHeadroomShrinkTimer !== null) {
    window.clearTimeout(bubbleHeadroomShrinkTimer);
    bubbleHeadroomShrinkTimer = null;
  }
}

function scheduleAgentBubbleLayout(immediate = false): void {
  if (immediate) {
    if (bubbleLayoutRafId !== null) {
      cancelAnimationFrame(bubbleLayoutRafId);
      bubbleLayoutRafId = null;
    }
    syncAgentBubbleLayout();
    return;
  }
  if (bubbleLayoutRafId !== null) return;
  bubbleLayoutRafId = requestAnimationFrame(() => {
    bubbleLayoutRafId = null;
    syncAgentBubbleLayout();
  });
}

const agentCompanion = new AgentCompanionController({
  bubbleEl: agentBubbleEl,
  getTarget: () => (active3d && engine3d ? engine3d : engine),
  is3DTarget: () => Boolean(active3d && engine3d),
  allowSound: () =>
    settings.soundEnabled !== false &&
    !settings.soundMuted &&
    normalizeVolume(settings.soundVolume) > 0.001,
  isTypingBlocked: () => Boolean(fishingSnapshot.active || fishingController?.isActive() || treatModeActive),
  onLayoutChange: () => scheduleAgentBubbleLayout(),
});

window.addEventListener('resize', () => {
  // Gate canvas resize & bubble layout while native headroom frame change is in-flight;
  // `.then()` / `.catch()` releases stage locks and resizes engines once CSS insets match (#232).
  if (bubbleHeadroomInFlight) {
    pendingResizeAfterHeadroom = true;
    return;
  }
  // Self-heal if native window shrank underneath stale bubble insets or transient px locks.
  if (
    (appliedBubbleHeadroomLog > 0 && window.innerHeight <= appliedBubbleHeadroomLog + 32) ||
    (appliedBubbleLeftLog + appliedBubbleRightLog > 0 &&
      window.innerWidth <= appliedBubbleLeftLog + appliedBubbleRightLog + 32)
  ) {
    resetBubbleHeadroomCss();
  } else if (
    appliedBubbleHeadroomLog <= 0 &&
    appliedBubbleLeftLog <= 0 &&
    appliedBubbleRightLog <= 0
  ) {
    const handoverActive = Boolean(document.documentElement.style.getPropertyValue('--pet-stage-w'));
    if (!handoverActive && window.innerWidth > 0) {
      canonicalBaseStageW = Math.max(1, Math.round(window.innerWidth));
    }
    if (window.innerHeight > 0) {
      canonicalBaseStageH = Math.max(1, Math.round(window.innerHeight));
    }
  }
  engine?.resize();
  engine3d?.resize();
  scheduleAgentBubbleLayout();
});
if (petStageEl && typeof ResizeObserver !== 'undefined') {
  const stageResizeObserver = new ResizeObserver(() => {
    if (bubbleHeadroomInFlight) {
      pendingResizeAfterHeadroom = true;
      return;
    }
    engine?.resize();
    engine3d?.resize();
  });
  stageResizeObserver.observe(petStageEl);
}
window.addEventListener('pagehide', () => engine3d?.cancelHandover());

function bindCanvas3dListeners(el: HTMLCanvasElement): void {
  if (canvas3dMouseDownListener) {
    el.addEventListener('mousedown', canvas3dMouseDownListener);
  }
  if (canvas3dMouseMoveListener) {
    el.addEventListener('mousemove', canvas3dMouseMoveListener);
  }
  if (canvas3dMouseLeaveListener) {
    el.addEventListener('mouseleave', canvas3dMouseLeaveListener);
  }
  if (canvas3dContextMenuListener) {
    el.addEventListener('contextmenu', canvas3dContextMenuListener);
  }
  if (canvas3dDblClickListener) {
    el.addEventListener('dblclick', canvas3dDblClickListener);
  }
  el.addEventListener('webglcontextlost', (ev) => {
    ev.preventDefault();
    if (el !== canvas3d) return;
    canvas3dDirty = true;
    if (engine3d) {
      const dead = engine3d;
      engine3d = null;
      wardrobeParts3d?.dispose();
      wardrobeParts3d = null;
      wardrobeAcc3d?.dispose();
      wardrobeAcc3d = null;
      dead.stop();
      if (active3d) {
        active3d = false;
        canvas3d.classList.add('hidden');
        canvas.classList.remove('hidden');
        if (engine) {
          syncEngine2DState();
          engine.start();
        } else {
          void ensureEngine2D().then((loaded) => {
            if (!loaded || active3d) return;
            canvas3d.classList.add('hidden');
            canvas.classList.remove('hidden');
            syncEngine2DState();
            loaded.start();
          });
        }
      }
      window.setTimeout(() => {
        if (wants3DNow() && !engine3d && !loading3dPromise) {
          activateRenderEngine();
        }
      }, 300);
    }
  });
}

function replaceCanvas3d(): HTMLCanvasElement {
  const old = canvas3d;
  if (canvas3dMouseDownListener) {
    old.removeEventListener('mousedown', canvas3dMouseDownListener);
  }
  if (canvas3dContextMenuListener) {
    old.removeEventListener('contextmenu', canvas3dContextMenuListener);
  }
  if (canvas3dDblClickListener) {
    old.removeEventListener('dblclick', canvas3dDblClickListener);
  }
  const fresh = document.createElement('canvas');
  fresh.id = 'pet-canvas-3d';
  fresh.className = old.className;
  fresh.style.opacity = old.style.opacity;
  fresh.classList.remove('pet-hover', 'pet-dragging', 'webgl-probe-init');
  old.replaceWith(fresh);
  canvas3d = fresh;
  canvas3dDirty = false;
  bindCanvas3dListeners(fresh);
  return fresh;
}

function disposeEngine3D(): void {
  if (!engine3d) return;
  wardrobeParts3d?.dispose();
  wardrobeParts3d = null;
  wardrobeAcc3d?.dispose();
  wardrobeAcc3d = null;
  if (fishingControllerKind === '3d') {
    disposeFishingController();
  }
  const old = engine3d;
  engine3d = null;
  active3d = false;
  old.dispose();
  // Calling forceContextLoss() permanently loses the old <canvas>'s WebGL context per spec;
  // immediately swap in a brand-new <canvas id="pet-canvas-3d"> so switching back to 3D
  // always acquires a fresh WebGL2 context while the old canvas & GPU buffers are GC'd.
  replaceCanvas3d();
  canvas3d.classList.add('hidden');
}

function cancelPending3dDispose(): void {
  if (dispose3dTimer !== null) {
    window.clearTimeout(dispose3dTimer);
    dispose3dTimer = null;
  }
}

function schedule3dDisposeIf2D(): void {
  cancelPending3dDispose();
  if (!engine3d || active3d || tailPickerOpen || wants3DNow()) return;
  dispose3dTimer = window.setTimeout(() => {
    dispose3dTimer = null;
    if (engine3d && !active3d && !tailPickerOpen && !wants3DNow()) {
      disposeEngine3D();
      void invoke('trim_idle_memory').catch(() => {});
    }
  }, IDLE_3D_DISPOSE_MS);
}

function shouldWearHeadphonesNow(): boolean {
  if (isNonCatBreedId(settings.catBreed)) return false;
  if (wardrobeState.activeAccessories?.headset) return true;
  const hm: HeadphoneMode =
    settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
      ? settings.headphoneMode
      : 'off';
  if (hm === 'on') return true;
  if (hm === 'off') return false;
  return gameActive || gamepadActive;
}

function shouldUseTabletNow(): boolean {
  if (isNonCatBreedId(settings.catBreed)) return false;
  const tm =
    settings.tabletMode === 'mouse' || settings.tabletMode === 'tablet'
      ? settings.tabletMode
      : 'auto';
  if (tm === 'tablet') return true;
  if (tm === 'mouse') return false;
  return tabletActive;
}

function shouldUseGamepadNow(): boolean {
  if (isNonCatBreedId(settings.catBreed)) return false;
  const gm =
    settings.gamepadMode === 'off' || settings.gamepadMode === 'on'
      ? settings.gamepadMode
      : 'auto';
  if (gm === 'on') return true;
  if (gm === 'off') return false;
  return gamepadActive;
}

function wants3DNow(): boolean {
  if (settings.catBreed === 'dafeiyu' || tailPickerOpen || isWin7Ulw || webgl3dUnavailable) {
    return false;
  }
  // Naiwa is strictly 3D-only (always uses 3D engine even when global renderMode is '2d')
  if (settings.catBreed === 'naiwa') return true;
  const activeImported = wardrobeState.importedSkins.find((s) => s.id === settings.catBreed);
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
  return settings.renderMode !== '2d';
}

function syncEngine3DState(): void {
  if (!engine3d) return;
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  const collar: CollarColorId =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';

  engine3d.showKeyBubbles = settings.showKeyBubbles;
  engine3d.setRenderStyle('3d');
  ensureWardrobeAssetsLoaded();
  if (activeCat && !engine3d.isHandoverActive()) {
    engine3d.setCatSkin(activeCat);
  }
  const plaza3d = isNonCatBreedId(activeCat?.id) ? null : getActivePlaza3DCharacter();
  engine3d.setPlazaCustomCharacter(plaza3d);
  const isOpenChar = Boolean(plaza3d) || isActiveOpenCharacter(activeCat?.id);
  const isNonCat = isNonCatBreedId(activeCat?.id) || isOpenChar;
  if (activeCat && wardrobeParts3d) {
    void wardrobeParts3d.apply(isNonCat ? null : getActiveCustomParts3D(), activeCat);
  }
  const effectiveAcc = isOpenChar
    ? createEmptyLoadout()
    : filterWardrobeLoadoutForBreed(activeCat?.id, getRenderWardrobeLoadout());
  const hasPlazaNeck = Boolean(effectiveAcc.neck || effectiveAcc.customSlotAccessories?.neck?.dataUrl);
  const headphonesOn = isNonCat ? false : shouldWearHeadphonesNow();

  if (wardrobeAcc3d) {
    wardrobeAcc3d.apply({
      ...effectiveAcc,
      headset: headphonesOn,
    });
  } else {
    engine3d.setHeadphones(headphonesOn);
  }
  engine3d.setCollar(isNonCat || hasPlazaNeck ? 'none' : collar);
  engine3d.setNameTag(
    isNonCat || hasPlazaNeck
      ? { enabled: false, name: '' }
      : buildNameTagConfigForCat({
          catId: activeCat?.id ?? settings.catBreed,
          customCatName: activeCat?.name,
          builtin: activeCat?.builtin !== false,
          collarColor: collar,
          catNameTags: settings.catNameTags,
        }),
  );
  engine3d.setTabletActive(shouldUseTabletNow());
  engine3d.setGamepadActive(shouldUseGamepadNow());
  engine3d.setGameActive(gameActive || gpuEcoActive);
  if (!settings.trackpadEnabled) lastPadPoints = [];
  engine3d.setTrackpad(settings.trackpadEnabled === true);
  engine3d.onTrackpad(lastPadPoints);
  engine3d.setKeyboardConfig(kbLayout, kbOrient, settings.whiteKeyboard === true);
  engine3d.setTailKeyConfig(tailMode, tailIds);
  engine3d.setPrivacyMode(privacyActive);
  engine3d.setCrownVisible(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
  engine3d.setEyeGazeMode(settings.eyeGazeMode === 'window' ? 'window' : 'screen');
  engine3d.setFpsCap(settings.fpsCap === 30 ? 30 : settings.fpsCap === 60 ? 60 : 0);
  engine3d.setPeekEdge(currentPeekEdge);
  engine3d.setPeekPreview(currentPeekPreviewEdge);
  engine3d.resize();
  scheduleAgentBubbleLayout();
}

function syncEngine2DState(): void {
  if (!engine) return;
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const nextCatId = activeCat?.id || 'black';
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  const collarColor: CollarColorId =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';
  const eyeGazeMode: 'screen' | 'window' = settings.eyeGazeMode === 'window' ? 'window' : 'screen';
  const fpsCapNum = settings.fpsCap === 30 ? 30 : settings.fpsCap === 60 ? 60 : 0;

  engine.syncPrivacyLabel();
  engine.showKeyBubbles = settings.showKeyBubbles;
  engine.setCatAppearance(nextCatId, activeCat);
  ensureWardrobeAssetsLoaded();
  const plazaSprite2d = isNonCatBreedId(nextCatId) ? null : getActivePlazaSprite2D();
  engine.setPlazaSprite2D(plazaSprite2d);
  const isOpen2d = Boolean(plazaSprite2d) || isActiveOpenCharacter(nextCatId);
  const effectiveAcc2d = getRenderWardrobeLoadout();
  const hasParts2d = Boolean(getActiveCustomParts2D());
  const hasPlazaNeck2d = Boolean(effectiveAcc2d.neck || effectiveAcc2d.customSlotAccessories?.neck?.dataUrl);
  const useNative2dHeadset = isOpen2d
    ? false
    : wardrobeAccMod
      ? wardrobeAccMod.shouldUseNative2DHeadset(
          { ...effectiveAcc2d, headset: shouldWearHeadphonesNow() },
          hasParts2d,
        )
      : shouldWearHeadphonesNow() && !hasParts2d;
  engine.setHeadphones(useNative2dHeadset);
  engine.setNameTag(
    isOpen2d || hasPlazaNeck2d
      ? { enabled: false, name: '' }
      : buildNameTagConfigForCat({
          catId: activeCat?.id ?? settings.catBreed,
          customCatName: activeCat?.name,
          builtin: activeCat?.builtin !== false,
          collarColor,
          catNameTags: settings.catNameTags,
        }),
  );
  engine.setTabletActive(shouldUseTabletNow());
  engine.setGamepadActive(shouldUseGamepadNow());
  engine.setGameActive(gameActive || gpuEcoActive);
  if (!settings.trackpadEnabled) lastPadPoints = [];
  engine.setTrackpad(settings.trackpadEnabled === true);
  engine.onTrackpad(lastPadPoints);
  engine.setKeyboardConfig(kbLayout, kbOrient, settings.whiteKeyboard === true);
  engine.setTailKeyConfig(tailMode, tailIds);
  engine.setPrivacyMode(privacyActive);
  engine.setCrownVisible(fishingSnapshot.crownUnlocked && fishingSnapshot.wearCrown);
  engine.setSantaHatVisible(isSantaHatActive());
  engine.setEyeGazeMode(eyeGazeMode);
  engine.setFpsCap(fpsCapNum);
  engine.setPeekEdge(currentPeekEdge);
  engine.setPeekPreview(currentPeekPreviewEdge);
  engine.setDisplaySleeping(displaySleeping);
  if (!sliderDragging) {
    engine.setRenderScale(settings.scale);
  }
  if (tailPickerOpen) {
    engine.setTailPickerActive(true, tailPickerSelection);
  }
  engine.resize();
  scheduleAgentBubbleLayout();
}

function disposeEngine2D(): void {
  if (!engine) return;
  if (fishingControllerKind === '2d') {
    disposeFishingController();
  }
  const old = engine;
  engine = null;
  old.onDeepSleep = null;
  old.onInteractionSync = null;
  old.onTreatUpdate = null;
  old.onRenderFishingCatOverlay = null;
  old.onDrawCustomFishingArm = null;
  old.onAfterRender = null;
  old.stop();
  old.releaseCachedResources();
  canvas.width = 1;
  canvas.height = 1;
  canvas.classList.add('hidden');
}

function cancelPending2dDispose(): void {
  if (dispose2dTimer !== null) {
    window.clearTimeout(dispose2dTimer);
    dispose2dTimer = null;
  }
}

function schedule2dDisposeIf3D(): void {
  cancelPending2dDispose();
  if (!engine || !active3d || tailPickerOpen || !wants3DNow()) return;
  dispose2dTimer = window.setTimeout(() => {
    dispose2dTimer = null;
    if (engine && active3d && !tailPickerOpen && wants3DNow()) {
      disposeEngine2D();
      void invoke('trim_idle_memory').catch(() => {});
    }
  }, IDLE_2D_DISPOSE_MS);
}

function ensureEngine2D(): Promise<KuroCatEngine | null> {
  if (engine) return Promise.resolve(engine);
  if (loading2dPromise) return loading2dPromise;
  loading2dPromise = import('./catEngine')
    .then(({ KuroCatEngine }) => {
      if (engine) return engine;
      const created = new KuroCatEngine(canvas);
      created.onDeepSleep = () => {
        pruneUnusedWardrobeAssets();
        void invoke('trim_idle_memory').catch(() => {});
      };
      created.onInteractionSync = syncPetInteractionToLive;
      created.onTreatUpdate = (st) => handleTreatEngineUpdate('2d', st);
      attachEngine2DAfterRender(created);
      lastTreatFedCount2d = 0;
      engine = created;
      syncEngine2DState();
      return created;
    })
    .catch((err) => {
      console.error('Failed to lazy-load 2D engine:', err);
      return null;
    })
    .finally(() => {
      loading2dPromise = null;
    });
  return loading2dPromise;
}

function activateRenderEngine(): void {
  const want3d = wants3DNow();
  if (!want3d) {
    const handoffFrom3d = fishingSnapshot.active && fishingControllerKind === '3d';
    if (handoffFrom3d) {
      stopFishingDesktop();
      fishingPendingStart = true;
    }
    cancelPending2dDispose();
    if (active3d) {
      if (treatModeActive) {
        suppressTreatEndSync = true;
        engine3d?.stopTreatMode();
        suppressTreatEndSync = false;
      }
      engine3d?.setThinkingMode(false);
      engine3d?.stop();
      canvas3d.classList.remove('webgl-probe-init');
      canvas3d.classList.add('hidden');
      active3d = false;
    }
    canvas3d.classList.remove('webgl-probe-init');
    canvas.classList.remove('hidden');
    if (engine) {
      syncEngine2DState();
      engine.start();
      agentCompanion.syncExternalActivityState();
      scheduleAgentBubbleLayout();
      if (treatModeActive) {
        suppressTreatEndSync = true;
        engine.startTreatMode(treatActiveFlavor);
        suppressTreatEndSync = false;
        renderTreatHud(engine.getTreatStatus());
      }
      if (tailPickerOpen) {
        syncTailPickerSelection();
      }
      if (fishingPendingStart) {
        const pendingCatch = fishingPendingTestCatch ?? undefined;
        fishingPendingStart = false;
        fishingPendingTestCatch = null;
        void startFishingDesktop(pendingCatch);
      }
    } else {
      void ensureEngine2D().then((loaded) => {
        if (!loaded || wants3DNow()) return;
        canvas3d.classList.add('hidden');
        canvas.classList.remove('hidden');
        syncEngine2DState();
        loaded.start();
        agentCompanion.syncExternalActivityState();
        scheduleAgentBubbleLayout();
        if (treatModeActive) {
          suppressTreatEndSync = true;
          loaded.startTreatMode(treatActiveFlavor);
          suppressTreatEndSync = false;
          renderTreatHud(loaded.getTreatStatus());
        }
        if (tailPickerOpen) {
          syncTailPickerSelection();
        }
        if (fishingPendingStart) {
          const pendingCatch = fishingPendingTestCatch ?? undefined;
          fishingPendingStart = false;
          fishingPendingTestCatch = null;
          void startFishingDesktop(pendingCatch);
        }
      });
    }
    schedule3dDisposeIf2D();
    return;
  }

  const handoffFrom2d = fishingSnapshot.active && fishingControllerKind === '2d';
  if (handoffFrom2d) {
    stopFishingDesktop();
    fishingPendingStart = true;
  }
  cancelPending3dDispose();

  if (engine3d && engine3d.isContextLost()) {
    disposeEngine3D();
  }

  if (engine3d) {
    syncEngine3DState();
    if (!active3d) {
      if (engine) {
        if (treatModeActive) {
          suppressTreatEndSync = true;
          engine.stopTreatMode();
          suppressTreatEndSync = false;
        }
        engine.setThinkingMode(false);
        engine.stop();
        engine.releaseCachedResources();
        canvas.width = 1;
        canvas.height = 1;
      }
      canvas.classList.add('hidden');
      canvas3d.classList.remove('hidden', 'webgl-probe-init');
      engine3d.resize();
      if (!displaySleeping) {
        engine3d.start();
      }
      active3d = true;
      agentCompanion.syncExternalActivityState();
      scheduleAgentBubbleLayout();
      if (treatModeActive) {
        suppressTreatEndSync = true;
        engine3d.startTreatMode(treatActiveFlavor);
        suppressTreatEndSync = false;
        renderTreatHud(engine3d.getTreatStatus());
      }
    }
    if (fishingPendingStart) {
      const pendingCatch = fishingPendingTestCatch ?? undefined;
      fishingPendingStart = false;
      fishingPendingTestCatch = null;
      void startFishingDesktop(pendingCatch);
    }
    schedule2dDisposeIf3D();
    return;
  }

  if (!loading3dPromise) {
    if (canvas3dDirty) {
      replaceCanvas3d();
    }
    loading3dPromise = Promise.all([
      import('./catEngine3d'),
      loadWardrobeAccModule(),
      import('./wardrobeParts3d'),
    ])
      .then(([{ KuroCatEngine3D }, accMod, parts3dMod]) => {
        if (canvas3dDirty) {
          replaceCanvas3d();
        }
        // WebKitGTK with ON_DEMAND hardware acceleration can fail or lose WebGL context
        // when getContext() is called on a `display: none` (0x0) canvas. Give #pet-canvas-3d
        // a real non-zero invisible layout box during context acquisition.
        const wasHidden = canvas3d.classList.contains('hidden');
        if (wasHidden) {
          canvas3d.classList.remove('hidden');
          canvas3d.classList.add('webgl-probe-init');
        }
        const stage = canvas3d.parentElement;
        const initW = Math.max(1, stage ? stage.clientWidth : canvas3d.clientWidth || window.innerWidth || 420);
        const initH = Math.max(1, stage ? stage.clientHeight : canvas3d.clientHeight || window.innerHeight || 440);
        if (canvas3d.width < 2 || canvas3d.height < 2) {
          canvas3d.width = initW;
          canvas3d.height = initH;
        }
        const created = new KuroCatEngine3D(canvas3d, { embedded: false, stageHost });
        if (created.isContextLost()) {
          created.dispose();
          replaceCanvas3d();
          throw new Error('WebGL context lost immediately after creation');
        }
        engine3d = created;
        wardrobeAcc3d = new accMod.AccessoryStage3D(created);
        wardrobeParts3d = new parts3dMod.CustomParts3DStage(created);
        engine3d.setDisplaySleeping(displaySleeping);
        lastTreatFedCount3d = 0;
        engine3d.onDeepSleep = () => {
          pruneUnusedWardrobeAssets();
          void invoke('trim_idle_memory').catch(() => {});
        };
        engine3d.onInteractionSync = syncPetInteractionToLive;
        engine3d.onTreatUpdate = (st) => handleTreatEngineUpdate('3d', st);
        engine3d.setKnittingState(knittingPersisted);
        engine3d.onKnittingChange = (snap, reason) => {
          knittingPersisted = {
            enabled: snap.enabled,
            totalSeconds: snap.totalSeconds,
            santaHatUnlocked: snap.santaHatUnlocked,
            wearSantaHat: snap.wearSantaHat,
            santaHatBubbleDismissed: snap.santaHatBubbleDismissed,
            sessionsCount: snap.sessionsCount,
          };
          const immediate = reason !== 'progress';
          persistKnittingState(immediate);
          if (reason === 'unlocked' || reason === 'hat') {
            if (snap.wearSantaHat && fishingSnapshot.wearCrown) {
              fishingSnapshot.wearCrown = false;
              fishingController?.applySnapshotFromStore(fishingSnapshot);
              syncFishingSnapshotToBackend(true);
            }
            engine?.setSantaHatVisible(isSantaHatActive());
            if (active3d && engine3d && wardrobeAcc3d) {
              const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
              const effectiveAcc = filterWardrobeLoadoutForBreed(activeCat?.id, getRenderWardrobeLoadout());
              wardrobeAcc3d.apply({
                ...effectiveAcc,
                headset: isNonCatBreedId(activeCat?.id) ? false : shouldWearHeadphonesNow(),
              });
            }
            syncSantaHatBubbleUI();
            scheduleAgentBubbleLayout();
          }
        };
        activateRenderEngine();
        if (fishingPendingStart) {
          const pendingCatch = fishingPendingTestCatch ?? undefined;
          fishingPendingStart = false;
          fishingPendingTestCatch = null;
          void startFishingDesktop(pendingCatch);
        }
      })
      .catch((err) => {
        console.warn('[KuroCat-3D] unavailable, falling back to 2D mode:', err);
        webgl3dUnavailable = true;
        active3d = false;
        replaceCanvas3d();
        canvas3d.classList.remove('webgl-probe-init');
        canvas3d.classList.add('hidden');
        canvas.classList.remove('hidden');
        activateRenderEngine();
      })
      .finally(() => {
        loading3dPromise = null;
      });
  }
}

function formatBreedPillLabel(cat: CatSkinConfig): string {
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  if (cat.emoji) {
    return displayName.startsWith(cat.emoji) ? displayName : `${cat.emoji} ${displayName}`;
  }
  return `🐱 ${displayName}`;
}

function formatHeaderCatName(cat: CatSkinConfig): string {
  const emoji = cat.emoji || '🐱';
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  const bareName =
    cat.emoji && displayName.startsWith(cat.emoji)
      ? displayName.slice(cat.emoji.length).trimStart()
      : displayName;
  return `${emoji} KuroCat ${bareName}`;
}

function renderBreedPills(): void {
  if (!breedPillsEl) return;
  breedPillsEl.innerHTML = '';
  const hideNaiwa = isWin7Ulw || settings.renderMode === '2d';
  const visibleCats = hideNaiwa ? catList.filter((c) => c.id !== 'naiwa') : catList;
  for (const cat of visibleCats) {
    const btn = document.createElement('button');
    btn.className = 'breed-pill';
    btn.dataset.breed = cat.id;
    const label = formatBreedPillLabel(cat);
    btn.textContent = label;
    btn.title = label;
    const accent = cat.accentColor || (cat.id === 'ragdoll' ? '#7ac7ff' : '#c8f538');
    btn.style.setProperty('--pill-accent', accent);
    btn.classList.toggle('active', cat.id === settings.catBreed);
    breedPillsEl.appendChild(btn);
  }
}

function updateScaleSliderVisual(scaleVal: number): void {
  const pctNum = Math.round(Math.max(20, Math.min(150, scaleVal * 100)));
  if (scaleSliderEl) {
    scaleSliderEl.value = String(pctNum);
    const fillPct = ((pctNum - 20) / (150 - 20)) * 100;
    scaleSliderEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
  }
  if (scaleValueEl) {
    scaleValueEl.textContent = `${pctNum}%`;
  }
}

function normalizeOpacity(opacityVal: number | undefined): number {
  if (typeof opacityVal !== 'number' || !Number.isFinite(opacityVal)) return 1;
  const normalized = opacityVal >= 10 && opacityVal <= 100 ? opacityVal / 100 : opacityVal;
  return Math.max(0.2, Math.min(1, normalized));
}

function updateOpacitySliderVisual(opacityVal: number | undefined): void {
  const pctNum = Math.round(normalizeOpacity(opacityVal) * 100);
  if (opacitySliderEl) {
    opacitySliderEl.value = String(pctNum);
    const fillPct = ((pctNum - 20) / (100 - 20)) * 100;
    opacitySliderEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
  }
  if (opacityValueEl) {
    opacityValueEl.textContent = `${pctNum}%`;
  }
}

function normalizeVolume(volumeVal: number | undefined): number {
  if (typeof volumeVal !== 'number' || !Number.isFinite(volumeVal)) return 1;
  const normalized = volumeVal >= 10 && volumeVal <= 100 ? volumeVal / 100 : volumeVal;
  return Math.max(0, Math.min(1, normalized));
}

function updateVolumeSliderVisual(volumeVal: number | undefined, mutedFlag: boolean | undefined): void {
  const norm = normalizeVolume(volumeVal);
  const pctNum = Math.round(norm * 100);
  const effectivelyMuted = Boolean(mutedFlag) || pctNum === 0;
  if (volumeSliderEl) {
    volumeSliderEl.value = String(pctNum);
    volumeSliderEl.style.setProperty('--pct', `${pctNum}%`);
    volumeSliderEl.classList.toggle('is-muted', effectivelyMuted);
  }
  if (volumeValueEl) {
    volumeValueEl.textContent = effectivelyMuted ? t('menu.muted_short') : `${pctNum}%`;
    volumeValueEl.classList.toggle('is-muted', effectivelyMuted);
  }
  if (btnVolumeMuteEl) {
    btnVolumeMuteEl.classList.toggle('is-muted', effectivelyMuted);
    btnVolumeMuteEl.setAttribute('aria-pressed', effectivelyMuted ? 'true' : 'false');
  }
}

function isHoverFadeSuppressedLocally(): boolean {
  const draggingNow =
    canvas.classList.contains('pet-dragging') || canvas3d.classList.contains('pet-dragging');
  return (
    privacyActive ||
    treatModeActive ||
    fishingSnapshot.active ||
    tailPickerOpen ||
    opacitySliderDragging ||
    draggingNow ||
    (settings.hoverFadeMode !== 'ctrl' && settings.hoverFadeMode !== 'locked')
  );
}

function clearHoverFadeRestoreTimer(): void {
  if (hoverFadeRestoreTimer !== null) {
    window.clearTimeout(hoverFadeRestoreTimer);
    hoverFadeRestoreTimer = null;
  }
}

function setOpacityDraggingClass(dragging: boolean): void {
  canvas.classList.toggle('opacity-dragging', dragging);
  canvas3d.classList.toggle('opacity-dragging', dragging);
}

function applyPetOpacity(opacityVal: number | undefined): void {
  const clamped = normalizeOpacity(opacityVal);
  const faded = hoverFadeVisualActive && !isHoverFadeSuppressedLocally();
  const effective = faded ? Math.min(clamped, HOVER_FADE_TARGET_OPACITY) : clamped;
  // On Win7/8 ULW mode, transparency is composited natively via UpdateLayeredWindow
  // SourceConstantAlpha, so keep the offscreen 2D canvas opaque to preserve alpha precision.
  const cssOpacity = isWin7Ulw ? '1' : effective.toFixed(3);
  canvas.style.opacity = cssOpacity;
  canvas3d.style.opacity = cssOpacity;
  if (agentBubbleEl) {
    agentBubbleEl.style.opacity = faded ? HOVER_FADE_TARGET_OPACITY.toFixed(3) : '';
  }
}

function setHoverFadeState(nextActive: boolean, immediateRestore = false): void {
  hoverFadeBackendActive = nextActive;
  const effectiveNext = nextActive && !isHoverFadeSuppressedLocally();
  if (effectiveNext) {
    clearHoverFadeRestoreTimer();
    if (!hoverFadeVisualActive) {
      hoverFadeVisualActive = true;
      applyPetOpacity(previewOpacityOverride ?? settings.opacity);
    }
    return;
  }
  if (!hoverFadeVisualActive) {
    clearHoverFadeRestoreTimer();
    return;
  }
  if (immediateRestore) {
    clearHoverFadeRestoreTimer();
    hoverFadeVisualActive = false;
    applyPetOpacity(previewOpacityOverride ?? settings.opacity);
    return;
  }
  if (hoverFadeRestoreTimer === null) {
    hoverFadeRestoreTimer = window.setTimeout(() => {
      hoverFadeRestoreTimer = null;
      if (!hoverFadeBackendActive || isHoverFadeSuppressedLocally()) {
        hoverFadeVisualActive = false;
        applyPetOpacity(previewOpacityOverride ?? settings.opacity);
      }
    }, HOVER_FADE_RESTORE_DELAY_MS);
  }
}

let adminStatus: { supported: boolean; elevated: boolean } = { supported: false, elevated: false };

function syncMenuUI(): void {
  setActiveLocale(settings.language, resolvedBackendLocale);
  applyDomTranslations();
  btnSantaHatBubbleCloseEl?.setAttribute('aria-label', t('knitting.close_title'));
  syncSantaHatBubbleUI();
  engine3d?.syncPrivacyLabel();
  engine?.syncPrivacyLabel();
  fishingController?.refreshLocale?.();

  if (settings.hoverFadeMode !== 'ctrl' && settings.hoverFadeMode !== 'locked') {
    setHoverFadeState(false, true);
  }
  if (!opacitySliderDragging) {
    applyPetOpacity(settings.opacity);
  }

  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  const collarColor: CollarColorId =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';
  const isNonCat = isNonCatBreedId(settings.catBreed);
  const eyeGazeMode: 'screen' | 'window' = settings.eyeGazeMode === 'window' ? 'window' : 'screen';
  if (isNonCat && treatModeActive) {
    cleanupTreatModeDesktop(true);
  }

  if (menuEl) {
    const btnRestartAdmin = document.getElementById('btn-restart-admin') as HTMLButtonElement | null;
    const adminRestartLabel = document.getElementById('admin-restart-label');
    const adminText = t(adminStatus.elevated ? 'menu.admin_ready' : 'menu.admin_restart');
    if (btnRestartAdmin) {
      btnRestartAdmin.classList.toggle('hidden', !adminStatus.supported);
      btnRestartAdmin.disabled = adminStatus.elevated;
    }
    if (adminRestartLabel) {
      adminRestartLabel.textContent = adminText;
    }

    const setCheck = (id: string, on: boolean) => {
      const el = document.getElementById(id);
      if (el) el.textContent = on ? '✓' : '';
    };
    setCheck('chk-privacy', settings.privacyPasswordGuard !== false);
    setCheck('chk-bubbles', settings.showKeyBubbles);
    setCheck('chk-lock', settings.clickThroughLocked);
    setCheck('chk-sound', settings.soundEnabled);
    setCheck('chk-idle-purr', Boolean(settings.idlePurrEnabled));
    setCheck('chk-typing-sound', Boolean(settings.typingSoundEnabled));
    document
      .getElementById('chk-switch-animation')
      ?.setAttribute('aria-checked', String(settings.laoWuHandover !== false));
    setCheck('chk-mute', Boolean(settings.soundMuted) || normalizeVolume(settings.soundVolume) <= 0.001);
    setCheck('chk-top', settings.alwaysOnTop);
    setCheck('chk-yield-fullscreen', Boolean(settings.yieldOnFullscreen));
    setCheck('chk-autostart', settings.autostart);
    setCheck('chk-autostart-admin', Boolean(settings.autostart && settings.autostartAdmin));
    const btnAutostartAdmin = document.getElementById('btn-autostart-admin') as HTMLButtonElement | null;
    if (btnAutostartAdmin) {
      btnAutostartAdmin.classList.toggle('hidden', !adminStatus.supported);
    }
    setCheck('chk-mcp', settings.mcpEnabled);

    if (!sliderDragging) {
      updateScaleSliderVisual(settings.scale);
    }
    if (!opacitySliderDragging) {
      updateOpacitySliderVisual(settings.opacity);
    }
    if (!volumeSliderDragging) {
      updateVolumeSliderVisual(settings.soundVolume, settings.soundMuted);
    }

    syncDeskOptions(settings, isMacPlatform(), padUnavailable);
    menuEl.querySelectorAll<HTMLButtonElement>('[data-kblayout]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.kblayout === kbLayout);
    });
    menuEl.querySelectorAll<HTMLButtonElement>('[data-kborient]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.kborient === kbOrient);
    });
    menuEl.querySelectorAll<HTMLButtonElement>('[data-tailmode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tailmode === tailMode);
    });
    const fpsCapStr = settings.fpsCap === 30 ? '30' : settings.fpsCap === 60 ? '60' : '0';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-fpscap]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fpscap === fpsCapStr);
    });
    const langSetting = normalizeLanguageSetting(settings.language);
    menuEl.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === langSetting);
    });
    if (tailModeBadgeEl) {
      tailModeBadgeEl.textContent = t(`menu.tail_badge_${tailMode}`);
    }
    if (tailKeysCountEl) {
      tailKeysCountEl.textContent = t('menu.tail_keys_count', { count: tailIds.length });
    }
    renderBreedPills();

    const renderMode: DesktopRenderMode = settings.renderMode === '2d' ? '2d' : '3d';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-rendermode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rendermode === renderMode);
    });
    menuEl.querySelectorAll<HTMLButtonElement>('[data-collar]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.collar === collarColor);
    });
    const curBreedId = (settings.catBreed || 'black').trim();
    const activeTagEntry: CatNameTagEntry = resolveCatNameTagEntry(
      curBreedId,
      settings.catNameTags,
      activeCat?.name,
      activeCat?.builtin !== false,
    );
    const breedSwitched = lastSyncedTagBreed !== curBreedId;
    lastSyncedTagBreed = curBreedId;
    const legacyTreatBtnEl = document.getElementById('btn-legacy-feed-treat');
    if (legacyTreatBtnEl) {
      legacyTreatBtnEl.classList.toggle('hidden', isNonCat);
    }
    const isDafeiyu = settings.catBreed === 'dafeiyu';
    const renderModeRowEl = document.getElementById('render-mode-row');
    if (renderModeRowEl) {
      // DaFeiYu is 2D-only and Naiwa is 3D-only — hide render mode switcher for both!
      renderModeRowEl.classList.toggle('hidden', isNonCat);
    }
    const collarRowEl = document.getElementById('collar-row');
    if (collarRowEl) {
      collarRowEl.classList.toggle('hidden', isNonCat);
    }
    if (nameTagSwitch) nameTagSwitch.checked = !activeTagEntry.hidden;
    if (nameTagInputEl?.parentElement) nameTagInputEl.parentElement.hidden = !!activeTagEntry.hidden;
    if (nameTagRowEl) {
      nameTagRowEl.classList.toggle('hidden', isNonCat);
    }
    if (
      nameTagInputEl &&
      (breedSwitched || (!nameTagComposing && document.activeElement !== nameTagInputEl))
    ) {
      nameTagInputEl.value = activeTagEntry.name;
    }
    if (nameTagClearBtnEl) {
      const displayedVal = nameTagInputEl ? nameTagInputEl.value.trim() : activeTagEntry.name;
      nameTagClearBtnEl.classList.toggle('hidden', displayedVal.length === 0);
    }
    if (nameTagMatRowEl) {
      nameTagMatRowEl.classList.toggle(
        'hidden',
        isNonCat || !!activeTagEntry.hidden || activeTagEntry.name.length === 0 || collarColor === 'none',
      );
    }
    menuEl.querySelectorAll<HTMLButtonElement>('[data-tagmat]').forEach((btn) => {
      const isActive = btn.dataset.tagmat === activeTagEntry.material;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
    });

    const headphoneMode: HeadphoneMode =
      settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
        ? settings.headphoneMode
        : 'off';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-headphonemode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.headphonemode === headphoneMode);
    });
    const headphoneRowEl = document.getElementById('headphone-row');
    if (headphoneRowEl) {
      headphoneRowEl.classList.toggle('hidden', isNonCat);
    }

    const tabletMode =
      settings.tabletMode === 'mouse' || settings.tabletMode === 'tablet'
        ? settings.tabletMode
        : 'auto';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-tabletmode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tabletmode === tabletMode);
    });
    const tabletRowEl = document.getElementById('tablet-row');
    if (tabletRowEl) {
      tabletRowEl.classList.toggle('hidden', isNonCat);
    }

    const gamepadMode =
      settings.gamepadMode === 'off' || settings.gamepadMode === 'on'
        ? settings.gamepadMode
        : 'auto';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-gamepadmode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gamepadmode === gamepadMode);
    });

    menuEl.querySelectorAll<HTMLButtonElement>('[data-eyegazemode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.eyegazemode === eyeGazeMode);
    });
    const hoverFadeMode: 'off' | 'ctrl' | 'locked' =
      settings.hoverFadeMode === 'ctrl' || settings.hoverFadeMode === 'locked'
        ? settings.hoverFadeMode
        : 'off';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-hoverfade]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.hoverfade === hoverFadeMode);
    });
    const eyeGazeRowEl = document.getElementById('eye-gaze-row');
    if (eyeGazeRowEl) {
      eyeGazeRowEl.classList.toggle('hidden', isDafeiyu);
    }
    const gamepadRowEl = document.getElementById('gamepad-row');
    if (gamepadRowEl) {
      gamepadRowEl.classList.toggle('hidden', isNonCat);
    }

    const headerEl = document.getElementById('menu-header');
    if (headerEl && activeCat) {
      headerEl.textContent = formatHeaderCatName(activeCat);
      headerEl.style.color = activeCat.accentColor || '#c8f538';
    }

    const updateLabelEl = document.getElementById('update-btn-label');
    if (updateLabelEl) {
      updateLabelEl.textContent = t('menu.check_update', { ver: appVersion }).replace(/\s*v[\d.]+$/i, '');
    }
  }

  const fpsCapNum = settings.fpsCap === 30 ? 30 : settings.fpsCap === 60 ? 60 : 0;
  if (engine) {
    engine.showKeyBubbles = settings.showKeyBubbles;
  }
  const nextCatId = activeCat?.id || 'black';
  const prevCatId = appliedCatId;
  const prevCatSkin = appliedCatSkin;
  const breedChanged = prevCatId !== null && prevCatId !== nextCatId;
  const draggingNow =
    canvas.classList.contains('pet-dragging') || canvas3d.classList.contains('pet-dragging');
  const peekingNow =
    currentPeekEdge !== 'none' ||
    (engine?.getPeekEdge() ?? 'none') !== 'none' ||
    (engine3d?.getPeekEdge() ?? 'none') !== 'none';
  const fishingNow = Boolean(fishingController?.isActive() || fishingSnapshot.active);
  const allowHandover =
    settings.laoWuHandover !== false &&
    !privacyActive &&
    !tailPickerOpen &&
    !treatModeActive &&
    !fishingNow &&
    !draggingNow &&
    !peekingNow;

  engine?.setCatAppearance(nextCatId, activeCat);
  const nextIsOpenChar = isActiveOpenCharacter(nextCatId);
  const prevIsOpenChar = isActiveOpenCharacter(prevCatId ?? undefined);
  if (!allowHandover || !wants3DNow() || isNonCatBreedId(nextCatId) || nextIsOpenChar) {
    engine3d?.cancelHandover();
  } else if (
    breedChanged &&
    active3d &&
    engine3d &&
    !engine3d.isContextLost() &&
    !isNonCatBreedId(prevCatId) &&
    !prevIsOpenChar &&
    activeCat
  ) {
    engine3d.transitionToSkin(activeCat, prevCatSkin ?? undefined);
  }
  appliedCatId = nextCatId;
  appliedCatSkin = activeCat ? { ...activeCat } : null;

  ensureWardrobeAssetsLoaded();
  const plazaSprite2d = isNonCatBreedId(nextCatId) ? null : getActivePlazaSprite2D();
  engine?.setPlazaSprite2D(plazaSprite2d);
  engine3d?.setPlazaCustomCharacter(isNonCatBreedId(nextCatId) ? null : getActivePlaza3DCharacter());
  const isOpen2d = Boolean(plazaSprite2d) || nextIsOpenChar;
  const effectiveAcc2d = getRenderWardrobeLoadout();
  const hasParts2d = Boolean(getActiveCustomParts2D());
  const hasPlazaNeck2d = Boolean(effectiveAcc2d.neck || effectiveAcc2d.customSlotAccessories?.neck?.dataUrl);
  const useNative2dHeadset = isOpen2d
    ? false
    : wardrobeAccMod
      ? wardrobeAccMod.shouldUseNative2DHeadset(
          { ...effectiveAcc2d, headset: shouldWearHeadphonesNow() },
          hasParts2d,
        )
      : shouldWearHeadphonesNow() && !hasParts2d;
  engine?.setHeadphones(useNative2dHeadset);
  engine?.setNameTag(
    isOpen2d || hasPlazaNeck2d
      ? { enabled: false, name: '' }
      : buildNameTagConfigForCat({
          catId: activeCat?.id ?? settings.catBreed,
          customCatName: activeCat?.name,
          builtin: activeCat?.builtin !== false,
          collarColor,
          catNameTags: settings.catNameTags,
        }),
  );
  engine?.setTabletActive(shouldUseTabletNow());
  engine3d?.setTabletActive(shouldUseTabletNow());
  engine?.setGamepadActive(shouldUseGamepadNow());
  engine3d?.setGamepadActive(shouldUseGamepadNow());
  if (!settings.trackpadEnabled) lastPadPoints = [];
  engine?.setTrackpad(settings.trackpadEnabled === true);
  engine?.onTrackpad(lastPadPoints);
  engine?.setKeyboardConfig(kbLayout, kbOrient, settings.whiteKeyboard === true);
  engine?.setTailKeyConfig(tailMode, tailIds);
  engine?.setEyeGazeMode(eyeGazeMode);
  engine3d?.setEyeGazeMode(eyeGazeMode);
  engine?.setFpsCap(fpsCapNum);
  engine3d?.setFpsCap(fpsCapNum);
  if (!sliderDragging) {
    engine?.setRenderScale(settings.scale);
  }
  catAudio.setMasterVolume(normalizeVolume(settings.soundVolume));
  catAudio.setMuted(Boolean(settings.soundMuted));
  catAudio.setEnabled(settings.soundEnabled);
  catAudio.setIdlePurrEnabled(nextCatId === 'naiwa' ? false : Boolean(settings.idlePurrEnabled));
  catAudio.setTypingSoundEnabled(Boolean(settings.typingSoundEnabled));
  activateRenderEngine();
  if (tailPickerOpen) syncTailPickerSelection();
  scheduleAgentBubbleLayout();
}

function syncWindowInteractiveState(): void {
  const open = Boolean(menuEl && !menuEl.classList.contains('hidden'));
  void invoke('set_menu_open', { open });
}

function syncTailPickerBounds(): void {
  if (!tailPickerOpen) {
    void invoke('set_tail_picker_bounds', { bounds: null });
    return;
  }

  const stageRect = petStageEl?.getBoundingClientRect();
  const baseLeft = stageRect && stageRect.width >= 4 ? stageRect.left : 0;
  const baseTop = stageRect && stageRect.height >= 4 ? stageRect.top : 0;
  const baseW = stageRect && stageRect.width >= 4 ? stageRect.width : window.innerWidth;
  const baseH = stageRect && stageRect.height >= 4 ? stageRect.height : window.innerHeight;
  const normalized = (rect: DOMRect) => [
    (rect.left - baseLeft) / baseW,
    (rect.top - baseTop) / baseH,
    (rect.right - baseLeft) / baseW,
    (rect.bottom - baseTop) / baseH,
  ];
  if (!engine) return;
  void invoke('set_tail_picker_bounds', {
    bounds: {
      toolbar: normalized(tailPickerBarEl.getBoundingClientRect()),
      keyboard: normalized(engine.getKeyboardClientBounds()),
      closeButton: normalized(btnTailCancelEl.getBoundingClientRect()),
    },
  });
}

function syncTailPickerSelection(): void {
  const layout = getKeyboardLayout(settings.keyboardLayout);
  const visibleCount = layout.keys.filter(({ id }) => tailPickerSelection.has(id)).length;
  tailPickerTitleEl.textContent =
    tailPickerStatusOverride ?? t('toast.tail_picker_hint', { count: visibleCount });
  for (const button of tailPresetButtons) {
    const presetKeys = getTailPresetKeys(button.dataset.tailpreset ?? '', layout);
    button.setAttribute('aria-pressed', String(isTailPresetSelected(presetKeys)));
  }
  engine?.setTailPickerActive(true, tailPickerSelection);
  syncTailPickerBounds();
}

function closeContextMenu(): void {
  if (menuEl && !menuEl.classList.contains('hidden')) {
    menuEl.classList.add('hidden');
    syncWindowInteractiveState();
    syncWin7OverlayFn?.(false);
  }
  void invoke('close_context_menu');
}

function openContextMenu(clientX: number, clientY: number): void {
  if (treatModeActive) {
    cleanupTreatModeDesktop(true);
  }
  // Always pop the dedicated non-overlapping side menu window beside the cat so it NEVER blocks the pet!
  if (menuEl && !menuEl.classList.contains('hidden')) {
    menuEl.classList.add('hidden');
    syncWindowInteractiveState();
    syncWin7OverlayFn?.(false);
  }
  const visualBounds = fishingController?.isActive()
    ? (fishingController.getVisualHorizontalBounds?.() ?? null)
    : null;
  void invoke('open_context_menu', visualBounds ? { visualBounds } : {}).catch(() => {
    // Defensive fallback to inline menu if side-window creation ever fails on an unsupported WM
    void ensureInlineContextMenuMounted().then((el) => {
      if (!el) return;
      el.classList.remove('hidden');
      const mw = el.offsetWidth || 236;
      const mh = el.offsetHeight || 360;
      const left = Math.max(8, Math.min(window.innerWidth - mw - 8, clientX));
      const top = Math.max(8, Math.min(window.innerHeight - mh - 8, clientY));
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      syncWindowInteractiveState();
      syncWin7OverlayFn?.(true);
    });
  });
}

async function openTailPicker(): Promise<void> {
  if (tailPickerOpen || tailPickerLoading) return;
  if (treatModeActive) {
    cleanupTreatModeDesktop(true);
  }
  if (fishingSnapshot.active) {
    stopFishingDesktop();
  }
  tailPickerLoading = true;
  try {
    settings = await invoke<AppSettings>('get_settings');
    tailPickerSelection = new Set(settings.tailKeyIds ?? DEFAULT_TAIL_KEY_IDS);
    tailPickerStatusOverride = null;
    tailPickerOpen = true;
    closeContextMenu();
    syncSantaHatBubbleUI();
    tailPickerBarEl.classList.remove('hidden');
    await ensureEngine2D();
    syncMenuUI();
    requestAnimationFrame(() => syncWin7OverlayFn?.(true));
  } catch (error) {
    console.error('加载自定义尾巴按键失败', error);
  } finally {
    tailPickerLoading = false;
  }
}

function closeTailPicker(): void {
  if (!tailPickerOpen || tailPickerSaving) return;
  tailPickerOpen = false;
  tailPickerStatusOverride = null;
  tailPickerSelection.clear();
  tailPickerBarEl.classList.add('hidden');
  syncSantaHatBubbleUI();
  canvas.classList.remove('tail-key-hover');
  engine?.setTailPickerActive(false);
  syncTailPickerBounds();
  activateRenderEngine();
  syncWin7OverlayFn?.(false);
}

function toggleTailKeyId(specId: string): void {
  if (tailPickerSaving) return;
  if (!tailPickerSelection.delete(specId)) tailPickerSelection.add(specId);
  tailPickerStatusOverride = null;
  syncTailPickerSelection();
}

function getTailPresetKeys(presetKey: string, { keys, totalUnits, totalRows }: KeyboardLayoutDef): KeySpec[] {
  return keys.filter((key) => {
    switch (presetKey) {
      case 'office':
        return key.id === 'enter' || key.id === 'space';
      case 'rightFn':
        return ARROW_KEY_IDS.has(key.id) || key.id === 'numlk' || key.id.startsWith('np_');
      case 'edgeMods': {
        const top = key.rowY ?? key.row;
        const bottom = top + (key.rowSpan ?? 1);
        return key.uStart === 0 || key.uStart + key.uWidth >= totalUnits - 0.001 ||
          top === 0 || bottom >= totalRows - 0.001;
      }
      default:
        return false;
    }
  });
}

function isTailPresetSelected(keys: KeySpec[]): boolean {
  return keys.length > 0 && keys.every(({ id }) => tailPickerSelection.has(id));
}

function applyTailPreset(presetKey: string): void {
  if (tailPickerSaving) return;
  if (presetKey === 'clear') {
    tailPickerSelection.clear();
  } else {
    const presetKeys = getTailPresetKeys(presetKey, getKeyboardLayout(settings.keyboardLayout));
    if (isTailPresetSelected(presetKeys)) {
      for (const { id } of presetKeys) tailPickerSelection.delete(id);
    } else {
      for (const { id } of presetKeys) tailPickerSelection.add(id);
    }
  }
  tailPickerStatusOverride = null;
  syncTailPickerSelection();
}

async function confirmTailPicker(): Promise<void> {
  if (!tailPickerOpen || tailPickerSaving) return;
  tailPickerSaving = true;
  btnTailDoneEl.disabled = true;
  btnTailCancelEl.disabled = true;
  try {
    settings = await invoke<AppSettings>('save_tail_picker_selection', {
      keyIds: [...tailPickerSelection],
    });
  } catch (error) {
    console.error('保存自定义尾巴按键失败', error);
    tailPickerStatusOverride = '保存失败，请重试';
    syncTailPickerSelection();
    return;
  } finally {
    tailPickerSaving = false;
    btnTailDoneEl.disabled = false;
    btnTailCancelEl.disabled = false;
  }
  closeTailPicker();
  syncMenuUI();
}

async function applySettingsPatch(patch: Partial<AppSettings>): Promise<void> {
  if (patch.renderMode === '3d') {
    webgl3dUnavailable = false;
  }
  const seq = ++settingsPatchSeq;
  settings = { ...settings, ...patch };
  syncMenuUI();
  const updated = await invoke<AppSettings>('update_settings', { patch: settings });
  if (seq !== settingsPatchSeq) return;
  settings = updated;
  syncMenuUI();
}

async function copyMcpConfig(): Promise<void> {
  const hint = document.getElementById('mcp-copy-hint');
  try {
    const jsonText = await invoke<string>('get_mcp_config');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(jsonText);
    } else {
      const ta = document.createElement('textarea');
      ta.value = jsonText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.mcp_hint');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy MCP config:', err);
  }
}

async function copyAgentHooksConfig(): Promise<void> {
  const hint = document.getElementById('hooks-copy-hint');
  try {
    const jsonText = await invoke<string>('get_agent_hooks_config');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(jsonText);
    } else {
      const ta = document.createElement('textarea');
      ta.value = jsonText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.hooks_hint');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Agent hooks config:', err);
  }
}

async function createDesktopShortcut(): Promise<void> {
  const hint = document.getElementById('shortcut-hint');
  try {
    await invoke<string>('create_desktop_shortcut');
    if (hint) {
      hint.textContent = t('menu.created_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = 'KuroCat';
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to create desktop shortcut:', err);
  }
}

function setUpdateHint(text: string, mode: 'default' | 'ready' | 'error' = 'default'): void {
  const hint = document.getElementById('update-hint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.remove('update-ready', 'update-error');
  if (mode === 'ready') hint.classList.add('update-ready');
  else if (mode === 'error') hint.classList.add('update-error');
}

function formatAvailableUpdateText(ver: string): string {
  return window.innerWidth < 250 ? `⬆ v${ver}` : `✨ ${t('toast.available', { ver })}`;
}

function formatLockedToastText(_startup = false): string {
  if (window.innerWidth < 260) {
    return '🔒';
  }
  return isMacPlatform() ? `🔒 ${t('toast.locked_macos')}` : `🔒 ${t('toast.locked_windows')}`;
}

function formatAdminGameToastText(): string {
  if (window.innerWidth < 260) {
    return '🛡️';
  }
  return `🛡️ ${t('toast.game_admin_hint')}`;
}

function isAdminHintDismissed(): boolean {
  try {
    return window.localStorage.getItem(ADMIN_HINT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveAdminHintDismissed(): void {
  try {
    window.localStorage.setItem(ADMIN_HINT_DISMISSED_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

function isWaylandHintDismissed(): boolean {
  try {
    return window.localStorage.getItem(WAYLAND_HINT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveWaylandHintDismissed(): void {
  try {
    window.localStorage.setItem(WAYLAND_HINT_DISMISSED_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

function getUpdateNotesList(info: UpdateInfo | null): string[] {
  if (!info) return [];
  if (Array.isArray(info.releaseNotes) && info.releaseNotes.length > 0) {
    return info.releaseNotes.filter((line) => typeof line === 'string' && line.trim().length > 0).slice(0, 4);
  }
  const summary = (info.notesSummary || '').trim();
  return summary ? [summary] : [];
}

let updateToastDetailsExpanded = false;
let updateToastHasNotes = false;

let updateToastDomBound = false;

function openUpdateChangelogUrl(): void {
  const url =
    latestUpdateInfo?.changelogUrl ||
    latestUpdateInfo?.releaseUrl ||
    'https://github.com/qianyiai/KuroCat/releases/latest';
  if (isTauriRuntime) {
    void invoke('open_release_page', { url });
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

function bindUpdateToastDetailsAndCloseListeners(): void {
  if (updateToastDomBound) return;
  updateToastDomBound = true;
  btnToastDetailsEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    setUpdateToastDetailsExpanded(!updateToastDetailsExpanded);
  });
  btnToastChangelogLinkEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    openUpdateChangelogUrl();
  });
  btnToastCloseEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentToastKind === 'update' && latestUpdateInfo?.hasUpdate) {
      dismissedVersion = latestUpdateInfo.latestVersion;
      saveDismissedVersion(latestUpdateInfo.latestVersion);
      hideUpdateToast(false);
    } else if (currentToastKind === 'admin') {
      saveAdminHintDismissed();
      hideUpdateToast(true);
    } else if (currentToastKind === 'wayland') {
      saveWaylandHintDismissed();
      hideUpdateToast(true);
    } else {
      hideUpdateToast(true);
    }
  });
}

function setUpdateToastDetailsExpanded(expanded: boolean): void {
  const next = Boolean(expanded && updateToastHasNotes);
  updateToastDetailsExpanded = next;
  updateToastDrawerEl?.classList.toggle('hidden', !next);
  updateToastEl.classList.toggle('has-notes', next);
  if (btnToastDetailsEl) {
    btnToastDetailsEl.setAttribute('aria-expanded', next ? 'true' : 'false');
    btnToastDetailsEl.textContent = next
      ? `${t('toast.btn_details_collapse')} ▴`
      : `${t('toast.btn_details')} ▾`;
  }
  syncTopInteractiveBannerState();
  syncWin7OverlayFn?.(false);
  requestAnimationFrame(() => syncWin7OverlayFn?.(false));
}

function showPendingUpdateToast(): boolean {
  if (
    updateBusy ||
    !latestUpdateInfo?.hasUpdate ||
    dismissedVersion === latestUpdateInfo.latestVersion
  ) {
    return false;
  }
  const hasDownload = Boolean(latestUpdateInfo.downloadUrl);
  const notes = getUpdateNotesList(latestUpdateInfo);
  showUpdateToast(formatAvailableUpdateText(latestUpdateInfo.latestVersion), {
    showInstall: hasDownload,
    showOpen: !hasDownload || notes.length === 0,
    openLabel: hasDownload ? t('toast.btn_changelog') : t('toast.btn_open'),
    notes,
    kind: 'update',
  });
  return true;
}

function hideUpdateToast(restorePendingUpdate = false): void {
  if (toastAutoHideTimer !== null) {
    window.clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  const prevKind = currentToastKind;
  currentToastKind = null;
  if (
    restorePendingUpdate &&
    (prevKind === 'transient' || prevKind === 'admin' || prevKind === 'wayland') &&
    showPendingUpdateToast()
  ) {
    return;
  }
  if (!updateToastEl.classList.contains('hidden')) {
    updateToastEl.classList.add('hidden');
    updateToastHasNotes = false;
    updateToastDetailsExpanded = false;
    updateToastEl.classList.remove('has-notes');
    updateToastDrawerEl?.classList.add('hidden');
    btnToastDetailsEl?.classList.add('hidden');
    syncTopInteractiveBannerState();
    syncWin7OverlayFn?.(false);
  }
}

function showUpdateToast(
  text: string,
  options: {
    showInstall?: boolean;
    showUnlock?: boolean;
    showAdmin?: boolean;
    adminLabel?: string;
    showOpen?: boolean;
    openLabel?: string;
    notes?: string[];
    autoHideMs?: number;
    busy?: boolean;
    kind?: 'update' | 'admin' | 'wayland' | 'transient';
  } = {},
): void {
  if (toastAutoHideTimer !== null) {
    window.clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  currentToastKind = options.kind ?? 'transient';
  updateToastTextEl.textContent = text;
  btnToastInstallEl.classList.toggle('hidden', !options.showInstall);
  btnToastInstallEl.disabled = Boolean(options.busy);
  btnToastUnlockEl.classList.toggle('hidden', !options.showUnlock);
  if (btnToastAdminEl) {
    btnToastAdminEl.textContent = options.adminLabel ?? t('toast.btn_admin');
    btnToastAdminEl.classList.toggle('hidden', !options.showAdmin);
  }
  btnToastOpenEl.textContent = options.openLabel ?? t('toast.btn_open');
  btnToastOpenEl.title = options.kind === 'update' ? t('toast.changelog_title') : '';
  btnToastOpenEl.classList.toggle('hidden', !options.showOpen);

  const cleanNotes =
    options.kind === 'update' && Array.isArray(options.notes)
      ? options.notes.map((s) => s.trim()).filter(Boolean).slice(0, 4)
      : [];
  updateToastHasNotes = cleanNotes.length > 0;
  updateToastDetailsExpanded = false;
  if (updateToastNotesEl) {
    updateToastNotesEl.textContent = '';
    for (const line of cleanNotes) {
      const li = document.createElement('li');
      li.textContent = line;
      updateToastNotesEl.appendChild(li);
    }
  }
  if (btnToastDetailsEl) {
    btnToastDetailsEl.classList.toggle('hidden', !updateToastHasNotes);
    btnToastDetailsEl.setAttribute('aria-expanded', 'false');
    btnToastDetailsEl.textContent = `${t('toast.btn_details')} ▾`;
    btnToastDetailsEl.title = t('toast.changelog_title');
  }
  if (btnToastChangelogLinkEl) {
    btnToastChangelogLinkEl.textContent = `${t('toast.changelog_title')} ↗`;
  }
  updateToastDrawerEl?.classList.add('hidden');
  updateToastEl.classList.remove('has-notes');

  updateToastEl.classList.remove('hidden');
  syncTopInteractiveBannerState();
  requestAnimationFrame(() => syncWin7OverlayFn?.(false));

  if (options.autoHideMs && options.autoHideMs > 0) {
    toastAutoHideTimer = window.setTimeout(() => {
      hideUpdateToast(true);
    }, options.autoHideMs);
  }
}

function handleUpdateProgressEvent(ev: UpdateProgressEvent, fromManual = false): void {
  if (ev.info) {
    latestUpdateInfo = ev.info;
    appVersion = ev.info.currentVersion || appVersion;
  }

  switch (ev.stage) {
    case 'checking':
      updateBusy = true;
      setUpdateHint(t('menu.checking_short'));
      showUpdateToast(t('toast.checking'), { busy: true, kind: 'transient' });
      break;
    case 'available':
      updateBusy = false;
      if (latestUpdateInfo?.hasUpdate) {
        const ver = latestUpdateInfo.latestVersion;
        setUpdateHint(`⬆ v${ver}`, 'ready');
        if (fromManual || dismissedVersion !== ver) {
          const hasDownload = Boolean(latestUpdateInfo.downloadUrl);
          const notes = getUpdateNotesList(latestUpdateInfo);
          showUpdateToast(formatAvailableUpdateText(ver), {
            showInstall: hasDownload,
            showOpen: !hasDownload || notes.length === 0,
            openLabel: hasDownload ? t('toast.btn_changelog') : t('toast.btn_open'),
            notes,
            kind: 'update',
          });
        }
      }
      break;
    case 'up_to_date':
      updateBusy = false;
      setUpdateHint(`✓ v${appVersion}`);
      showUpdateToast(`✓ ${t('toast.up_to_date', { ver: appVersion })}`, { autoHideMs: 2600, kind: 'transient' });
      break;
    case 'downloading':
    case 'verifying':
    case 'installing':
      updateBusy = true;
      setUpdateHint(t('menu.checking_short'), 'ready');
      showUpdateToast(`⏳ ${ev.message}`, { busy: true, kind: 'transient' });
      break;
    case 'error':
      updateBusy = false;
      setUpdateHint('⚠', 'error');
      showUpdateToast(`⚠ ${ev.message}`, {
        showOpen: true,
        autoHideMs: 5200,
        kind: 'transient',
      });
      break;
  }
}

async function triggerInstallUpdate(): Promise<void> {
  if (updateBusy || !latestUpdateInfo || !latestUpdateInfo.hasUpdate) return;
  updateBusy = true;
  closeContextMenu();
  showUpdateToast(`⏳ 正在下载 v${latestUpdateInfo.latestVersion}...`, { busy: true });
  setUpdateHint('下载中...', 'ready');
  try {
    await invoke('install_update', { info: latestUpdateInfo });
  } catch (err) {
    updateBusy = false;
    const msg = typeof err === 'string' ? err : String(err);
    setUpdateHint('更新失败', 'error');
    showUpdateToast(`⚠ ${msg}`, { showOpen: true, autoHideMs: 6500 });
  }
}

async function triggerManualUpdateCheck(): Promise<void> {
  if (updateBusy) return;
  // If we already know an update is ready, clicking the menu item immediately starts installing it!
  if (latestUpdateInfo?.hasUpdate && latestUpdateInfo.downloadUrl) {
    await triggerInstallUpdate();
    return;
  }
  updateBusy = true;
  setUpdateHint(t('menu.checking_short'));
  closeContextMenu();
  showUpdateToast(t('toast.checking'), { busy: true });
  try {
    const info = await invoke<UpdateInfo>('check_for_update');
    handleUpdateProgressEvent(
      {
        stage: info.hasUpdate ? 'available' : 'up_to_date',
        message: info.hasUpdate
          ? t('toast.available', { ver: info.latestVersion })
          : t('toast.up_to_date', { ver: info.currentVersion }),
        info,
      },
      true,
    );
  } catch (err) {
    const msg = typeof err === 'string' ? err : String(err);
    handleUpdateProgressEvent({ stage: 'error', message: msg, info: null }, true);
  }
}

async function bootstrap(): Promise<void> {
  try {
    const [
      loadedSettings,
      loadedCats,
      loadedWardrobe,
      loadedVer,
      resolvedLoc,
      loadedAdmin,
      loadedFishing,
      loadedKnitting,
    ] = await Promise.all([
      invoke<AppSettings>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<WardrobeState>('get_wardrobe_state').catch(() => wardrobeState),
      invoke<string>('get_app_version'),
      invoke<string>('get_resolved_locale').catch(() => ''),
      invoke<{ supported: boolean; elevated: boolean }>('get_admin_status').catch(() => ({
        supported: false,
        elevated: false,
      })),
      invoke<unknown>('get_fishing_state').catch(() => null),
      invoke<unknown>('get_knitting_state').catch(() => null),
    ]);
    wardrobeState = loadedWardrobe;
    settings = loadedSettings;
    adminStatus = loadedAdmin;
    lastKnownLockState = settings.clickThroughLocked;
    // Preload active open-character assets (e.g. sprite_2d / animeChibi) before first render so frame 0 has zero fallback flash
    const bootSkin = (wardrobeState.importedSkins || []).find((s) => s.id === settings.catBreed);
    if (
      bootSkin &&
      (bootSkin.hasSprite2D ||
        bootSkin.hasProcedural3D ||
        bootSkin.hasGlb3D ||
        bootSkin.hasCustomParts2D ||
        bootSkin.hasCustomParts3D)
    ) {
      const bootAssets = await invoke<WardrobeSkinAssets>('get_wardrobe_skin_assets', {
        id: bootSkin.id,
      }).catch(() => null);
      if (bootAssets) {
        wardrobeAssetsCache.set(bootSkin.id, bootAssets);
      }
    }
    if (loadedFishing && typeof loadedFishing === 'object') {
      let hasLocalFishing = false;
      try {
        hasLocalFishing = Boolean(window.localStorage.getItem(FISHING_STORAGE_KEY));
      } catch {
        hasLocalFishing = false;
      }
      fishingSnapshot = hasLocalFishing
        ? mergeFishingSnapshots(normalizeFishingSnapshot(loadedFishing), fishingSnapshot)
        : normalizeFishingSnapshot(loadedFishing);
    }
    if (loadedKnitting && typeof loadedKnitting === 'object') {
      let hasLocalKnitting = false;
      try {
        hasLocalKnitting = Boolean(window.localStorage.getItem(KNITTING_STORAGE_KEY));
      } catch {
        hasLocalKnitting = false;
      }
      knittingPersisted = hasLocalKnitting
        ? mergeKnittingPersisted(normalizeKnittingPersisted(loadedKnitting), knittingPersisted)
        : normalizeKnittingPersisted(loadedKnitting);
    }
    progressHydrated = true;
    saveFishingSnapshot(fishingSnapshot);
    saveKnittingPersisted(knittingPersisted);
    if (isTauriRuntime) {
      void invoke('sync_fishing_state', { snapshot: cloneFishingSnapshot(fishingSnapshot) }).catch(() => {});
      void invoke('sync_knitting_state', { snapshot: knittingPersisted }).catch(() => {});
    }
    const filterRemovedBuiltins = (list: CatSkinConfig[]) =>
      list.filter(
        (c) =>
          c.builtin === false ||
          (c.id !== 'silver-shaded' && c.id !== 'maodie' && c.id !== 'banana-cat' && c.id !== 'doge'),
      );
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = filterRemovedBuiltins(loadedCats);
    }
    if (loadedVer) {
      appVersion = loadedVer;
      setUpdateHint(`v${appVersion}`);
    }
    if (resolvedLoc) {
      resolvedBackendLocale = resolvedLoc;
    }
    await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
    onLocaleLoaded(() => {
      syncMenuUI();
    });
    syncMenuUI();
  } catch (err) {
    progressHydrated = true;
    if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
      const q = new URLSearchParams(window.location.search);
      const qCat = q.get('cat')?.trim();
      if (qCat) settings.catBreed = qCat;
      settings.renderMode = q.get('mode') === '2d' ? '2d' : '3d';
      await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
      onLocaleLoaded(() => {
        syncMenuUI();
      });
      syncMenuUI();
      const mapCodeToVk = (e: KeyboardEvent): number => {
        if (e.code === 'Space') return 0x20;
        if (e.code === 'Enter') return 0x0d;
        if (e.code === 'Backspace') return 0x08;
        const ch = e.key.toUpperCase();
        if (ch.length === 1 && ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9'))) {
          return ch.charCodeAt(0);
        }
        return e.keyCode || 0;
      };
      window.addEventListener('keydown', (e) => {
        const vk = mapCodeToVk(e);
        if (vk && engine3d) engine3d.onKeyDown(vk, e.repeat, false);
      });
      window.addEventListener('keyup', (e) => {
        const vk = mapCodeToVk(e);
        if (vk && engine3d) engine3d.onKeyUp(vk);
      });
      const isInsideOverlayUi = (target: EventTarget | null): boolean =>
        Boolean(target instanceof HTMLElement && target.closest('#update-toast'));
      window.addEventListener('pointermove', (e) => {
        if (!engine3d || isInsideOverlayUi(e.target)) return;
        const nx = e.clientX / Math.max(1, window.innerWidth);
        const ny = e.clientY / Math.max(1, window.innerHeight);
        engine3d.onGlobalMouseMove(nx, ny);
      });
      window.addEventListener('mousedown', (e) => {
        if (!engine3d || isInsideOverlayUi(e.target)) return;
        if (e.button === 0) engine3d.onMouseDown('left');
        if (e.button === 2) engine3d.onMouseDown('right');
      });
      window.addEventListener('mouseup', (e) => {
        if (!engine3d || isInsideOverlayUi(e.target)) return;
        if (e.button === 0) engine3d.onMouseUp('left');
        if (e.button === 2) engine3d.onMouseUp('right');
      });
      window.addEventListener('click', (e) => {
        if (!engine3d || fishingSnapshot.active || isInsideOverlayUi(e.target)) return;
        engine3d.onCatTapAtClientPoint(e.clientX, e.clientY);
      });
      if (q.get('fishing') === '1') {
        void startFishingDesktop().then(() => {
          (window as unknown as Record<string, unknown>).__kurocatFishingDev = {
            triggerBite: (id?: FishingCatchId) => {
              fishingController?.handleMenuCommand({ action: 'summon-test', catchId: id });
            },
            controller: () => fishingController,
          };
        });
      }
      const qPeek = q.get('peek');
      if (qPeek === 'left' || qPeek === 'right') {
        setAllPeekEdge(qPeek);
      }
      if (q.get('privacy') === '1') {
        privacyActive = true;
        engine?.setPrivacyMode(true);
        engine3d?.setPrivacyMode(true);
      }
      if (q.get('santaBubble') === '1') {
        const next: KnittingPersistedState = {
          ...knittingPersisted,
          totalSeconds: KNITTING_TARGET_SECONDS,
          santaHatUnlocked: true,
          wearSantaHat: true,
          santaHatBubbleDismissed: false,
        };
        applyExternalKnittingState(next);
        persistKnittingState(true);
      } else {
        syncSantaHatBubbleUI();
      }
      bindUpdateToastDetailsAndCloseListeners();
      return;
    }
    console.error('Failed to load settings or cats:', err);
    await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
    onLocaleLoaded(() => {
      syncMenuUI();
    });
    syncMenuUI();
  }

  bindUpdateToastDetailsAndCloseListeners();

  await listen<UpdateProgressEvent>('kuro-update-status', (ev) => {
    handleUpdateProgressEvent(ev.payload, false);
  });

  btnToastInstallEl.addEventListener('click', (e) => {
    e.stopPropagation();
    void triggerInstallUpdate();
  });

  btnToastUnlockEl.addEventListener('click', (e) => {
    e.stopPropagation();
    hideUpdateToast(false);
    void applySettingsPatch({ clickThroughLocked: false });
  });

  btnToastAdminEl?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentToastKind === 'wayland') {
      void copyTextToClipboard(WAYLAND_INPUT_FIX_CMD).catch(() => {});
      showUpdateToast(`✓ ${t('menu.copied_hint')}: ${WAYLAND_INPUT_FIX_CMD}`, {
        autoHideMs: 4200,
        kind: 'transient',
      });
      return;
    }
    hideUpdateToast(false);
    void invoke('restart_as_admin');
  });

  btnToastOpenEl.addEventListener('click', (e) => {
    e.stopPropagation();
    openUpdateChangelogUrl();
  });

  // On Linux Wayland without readable `/dev/input/event*` (#178), show a one-time dismissible
  // toast with a 1-click copyable fix command (`sudo usermod -aG input "$USER"`).
  if (!isWindowsPlatform() && !isMacPlatform() && !isWaylandHintDismissed()) {
    window.setTimeout(() => {
      void invoke<{ linuxWaylandInputHint?: boolean }>('get_admin_status')
        .then((st) => {
          if (st?.linuxWaylandInputHint && !updateBusy && currentToastKind === null) {
            showUpdateToast(`🐧 ${t('toast.wayland_input_hint')}`, {
              showAdmin: true,
              adminLabel: t('toast.wayland_copy_cmd'),
              autoHideMs: 16000,
              kind: 'wayland',
            });
          }
        })
        .catch(() => {});
    }, 2200);
  }

  window.addEventListener('resize', () => {
    if (
      !updateToastEl.classList.contains('hidden') &&
      currentToastKind === 'update' &&
      latestUpdateInfo?.hasUpdate &&
      !updateBusy
    ) {
      updateToastTextEl.textContent = formatAvailableUpdateText(latestUpdateInfo.latestVersion);
    }
  });

  if (isMacPlatform()) {
    await listen<boolean>('kuro-trackpad-unavailable', (ev) => {
      padUnavailable = ev.payload;
      syncMenuUI();
    });
    padUnavailable = await invoke<boolean>('trackpad_unavailable').catch(() => false);
    syncMenuUI();
  }

  bindInlineMenuSliderListeners = () => {
  if (scaleSliderEl) {
    const slider = scaleSliderEl;
    slider.addEventListener('pointerdown', () => {
      sliderDragging = true;
    });
    slider.addEventListener('input', () => {
      sliderDragging = true;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(slider.value) / 100));
      updateScaleSliderVisual(nextScale);
      engine?.setRenderScale(nextScale);
    });
    const commitSliderScale = () => {
      sliderDragging = false;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(slider.value) / 100));
      void applySettingsPatch({ scale: nextScale });
    };
    slider.addEventListener('change', commitSliderScale);
    slider.addEventListener('pointerup', () => {
      sliderDragging = false;
    });
  }

  if (scaleValueEl) {
    scaleValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      sliderDragging = false;
      updateScaleSliderVisual(1.0);
      void applySettingsPatch({ scale: 1.0 });
    });
  }

  if (opacitySliderEl) {
    const slider = opacitySliderEl;
    slider.addEventListener('pointerdown', () => {
      opacitySliderDragging = true;
      setOpacityDraggingClass(true);
      setHoverFadeState(false, true);
    });
    slider.addEventListener('input', () => {
      opacitySliderDragging = true;
      setOpacityDraggingClass(true);
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(slider.value) / 100));
      previewOpacityOverride = nextOpacity;
      updateOpacitySliderVisual(nextOpacity);
      applyPetOpacity(nextOpacity);
      void invoke('preview_opacity', { opacity: nextOpacity }).catch(() => {});
    });
    const commitSliderOpacity = () => {
      opacitySliderDragging = false;
      previewOpacityOverride = null;
      setOpacityDraggingClass(false);
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(slider.value) / 100));
      void applySettingsPatch({ opacity: nextOpacity });
    };
    slider.addEventListener('change', commitSliderOpacity);
    slider.addEventListener('pointerup', () => {
      opacitySliderDragging = false;
      setOpacityDraggingClass(false);
    });
  }

  if (opacityValueEl) {
    opacityValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      opacitySliderDragging = false;
      previewOpacityOverride = null;
      setOpacityDraggingClass(false);
      updateOpacitySliderVisual(1.0);
      applyPetOpacity(1.0);
      void invoke('preview_opacity', { opacity: 1.0 }).catch(() => {});
      void applySettingsPatch({ opacity: 1.0 });
    });
  }

  if (volumeSliderEl) {
    const slider = volumeSliderEl;
    slider.addEventListener('pointerdown', () => {
      volumeSliderDragging = true;
    });
    slider.addEventListener('input', () => {
      volumeSliderDragging = true;
      const nextVol = Math.max(0, Math.min(1, Number(slider.value) / 100));
      const nextMuted = nextVol <= 0.001;
      updateVolumeSliderVisual(nextVol, nextMuted);
      catAudio.setMasterVolume(nextVol);
      catAudio.setMuted(nextMuted);
    });
    const commitSliderVolume = () => {
      volumeSliderDragging = false;
      const nextVol = Math.max(0, Math.min(1, Number(slider.value) / 100));
      const nextMuted = nextVol <= 0.001;
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: nextMuted });
    };
    slider.addEventListener('change', commitSliderVolume);
    slider.addEventListener('pointerup', () => {
      volumeSliderDragging = false;
    });
  }

  if (volumeValueEl) {
    volumeValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      volumeSliderDragging = false;
      const curVol = normalizeVolume(settings.soundVolume);
      const currentlyMuted = Boolean(settings.soundMuted) || curVol <= 0.001;
      const nextVol = currentlyMuted ? (curVol <= 0.001 ? 1.0 : curVol) : 1.0;
      updateVolumeSliderVisual(nextVol, false);
      catAudio.setMasterVolume(nextVol);
      catAudio.setMuted(false);
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: false });
    });
  }
  };

  await listen<AppSettings>('kuro-settings', (ev) => {
    const prevLock = lastKnownLockState;
    const prevRenderMode = settings.renderMode;
    previewOpacityOverride = null;
    settings = ev.payload;
    if (prevRenderMode === '2d' && settings.renderMode !== '2d') {
      webgl3dUnavailable = false;
    }
    lastKnownLockState = settings.clickThroughLocked;
    syncMenuUI();
    if (prevLock !== null && prevLock !== settings.clickThroughLocked) {
      if (settings.clickThroughLocked) {
        showUpdateToast(formatLockedToastText(false), {
          showUnlock: true,
          autoHideMs: 4200,
          kind: 'transient',
        });
      } else {
        showUpdateToast(
          window.innerWidth < 260 ? '🔓' : `🔓 ${t('toast.unlocked')}`,
          { autoHideMs: 2200, kind: 'transient' },
        );
      }
    }
  });

  await listen<CatSkinConfig[]>('kuro-cats', (ev) => {
    if (Array.isArray(ev.payload) && ev.payload.length > 0) {
      catList = ev.payload.filter(
        (c) =>
          c.builtin === false ||
          (c.id !== 'silver-shaded' && c.id !== 'maodie' && c.id !== 'banana-cat' && c.id !== 'doge'),
      );
      syncMenuUI();
    }
  });

  await listen<WardrobeState>('kuro-wardrobe', (ev) => {
    if (ev.payload) {
      const prevHeadSig = getPlazaHeadTopSignature(wardrobeState);
      wardrobeState = ev.payload;
      const nextHeadSig = getPlazaHeadTopSignature(wardrobeState);
      const nextHasHead = Boolean(
        wardrobeState.activeAccessories?.headTop ||
          wardrobeState.activeAccessories?.customSlotMeta?.headTop ||
          wardrobeState.activeAccessories?.communitySlotMeta?.headTop,
      );
      // If user actively equips/changes a Plaza headTop hat while wearing the Fishing Golden Crown,
      // yield wearCrown cleanly (keeping crownUnlocked in bag) so the newly chosen hat displays with zero overlap!
      if (
        nextHasHead &&
        nextHeadSig !== prevHeadSig &&
        fishingSnapshot.crownUnlocked &&
        fishingSnapshot.wearCrown
      ) {
        fishingSnapshot.wearCrown = false;
        engine3d?.setCrownVisible(false);
        engine?.setCrownVisible(false);
        fishingController?.applySnapshotFromStore(fishingSnapshot);
        syncFishingSnapshotToBackend(true);
      }
      if (
        nextHasHead &&
        nextHeadSig !== prevHeadSig &&
        knittingPersisted.santaHatUnlocked &&
        knittingPersisted.wearSantaHat
      ) {
        knittingPersisted = { ...knittingPersisted, wearSantaHat: false };
        persistKnittingState(true);
        engine3d?.setSantaHatVisible(false, false);
        engine?.setSantaHatVisible(false);
      }
      // Only invalidate cached binary assets when a skin's importedAt changed or newly gained open-character assets
      for (const s of wardrobeState.importedSkins || []) {
        const prevTs = wardrobeSkinTimestamps.get(s.id);
        const cached = wardrobeAssetsCache.get(s.id);
        const missingNewAssets = Boolean(
          cached &&
            ((s.hasSprite2D && !cached.sprite2d) ||
              (s.hasProcedural3D && !cached.procedural3d) ||
              (s.hasGlb3D && !cached.glb3d)),
        );
        if ((prevTs !== undefined && prevTs !== s.importedAt) || missingNewAssets) {
          wardrobeAssetsCache.delete(s.id);
        }
        wardrobeSkinTimestamps.set(s.id, s.importedAt);
      }
      for (const a of wardrobeState.importedAccessories || []) {
        if (!a.hasCommunitySpec) continue;
        const prevTs = wardrobeCommunityAccTimestamps.get(a.accessoryId);
        if (prevTs !== undefined && prevTs !== a.importedAt) {
          wardrobeCommunityAccCache.delete(a.accessoryId);
        }
        wardrobeCommunityAccTimestamps.set(a.accessoryId, a.importedAt);
      }
      ensureWardrobeAssetsLoaded();
      syncMenuUI();
      activateRenderEngine();
      if (active3d && engine3d) syncEngine3DState();
      else if (engine) syncEngine2DState();
      engine?.resize();
    }
  });

  await listen('kuro-open-tail-picker', () => {
    setHoverFadeState(false, true);
    void openTailPicker();
  });

  await listen<{ action?: string; flavor?: string }>('kuro-treat-feed', (ev) => {
    if (ev.payload?.action === 'stop') {
      cleanupTreatModeDesktop(true);
    } else {
      setHoverFadeState(false, true);
      startTreatModeDesktop(ev.payload?.flavor);
    }
  });

  await listen<FishingMenuCommand>('kuro-fishing-cmd', (ev) => {
    handleFishingMenuCommand(ev.payload);
  });
  syncFishingSnapshotToBackend(true);

  window.addEventListener('mousemove', (e) => {
    if (!treatModeActive) return;
    lastTreatDomMoveAt = performance.now();
    lastTreatClientX = e.clientX;
    lastTreatClientY = e.clientY;
    getActiveTreatEngine()?.setTreatPointer(e.clientX, e.clientY, treatPointerDown);
  });

  window.addEventListener('mouseup', (e) => {
    if (!treatModeActive || e.button !== 0 || !treatPointerDown) return;
    treatPointerDown = false;
    getActiveTreatEngine()?.setTreatPointer(e.clientX, e.clientY, false);
  });

  await listen<number>('kuro-scale-preview', (ev) => {
    if (typeof ev.payload === 'number' && Number.isFinite(ev.payload)) {
      engine?.setRenderScale(Math.max(0.2, Math.min(1.5, ev.payload)));
    }
  });

  await listen<number>('kuro-opacity-preview', (ev) => {
    if (typeof ev.payload === 'number' && Number.isFinite(ev.payload)) {
      previewOpacityOverride = ev.payload;
      setHoverFadeState(false, true);
      setOpacityDraggingClass(true);
      if (opacityPreviewDragTimer !== null) {
        window.clearTimeout(opacityPreviewDragTimer);
      }
      opacityPreviewDragTimer = window.setTimeout(() => {
        opacityPreviewDragTimer = null;
        if (!opacitySliderDragging) {
          setOpacityDraggingClass(false);
        }
      }, 220);
      applyPetOpacity(ev.payload);
    }
  });

  await listen<{ volume?: number; muted?: boolean }>('kuro-volume-preview', (ev) => {
    if (!ev.payload) return;
    if (typeof ev.payload.volume === 'number' && Number.isFinite(ev.payload.volume)) {
      catAudio.setMasterVolume(normalizeVolume(ev.payload.volume));
    }
    if (typeof ev.payload.muted === 'boolean') {
      catAudio.setMuted(ev.payload.muted);
    }
  });

  btnTailDoneEl.addEventListener('click', (e) => {
    e.stopPropagation();
    void confirmTailPicker();
  });

  btnTailCancelEl.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTailPicker();
  });

  window.addEventListener('resize', () => {
    if (tailPickerOpen) syncTailPickerBounds();
  });
  tailPickerBarEl.addEventListener('animationend', () => {
    if (!tailPickerOpen) return;
    syncTailPickerBounds();
    syncWin7OverlayFn?.(false);
  });

  tailPickerBarEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-tailpreset]');
    if (!btn) return;
    e.stopPropagation();
    const preset = btn.dataset.tailpreset;
    if (preset) applyTailPreset(preset);
  });

  let lastDragGlobalX: number | null = null;
  let lastDragGlobalY: number | null = null;
  let dragInFlight = false;
  let nativeDragActive = false;
  let cancelPendingTapVsDrag: (() => void) | null = null;
  let completePendingTapOnGlobalMouseUp: (() => void) | null = null;
  let resolveLinuxMouseUp: (() => void) | null = null;
  let lastCatTapAt = 0;
  let lastAgentMouseInputAt = 0;
  let lastGlobalMouseMoveAt = 0;
  let lastPointerClientX = -1;
  let lastPointerClientY = -1;
  let lastKbKeyHover = false;
  let activeVirtualKeyVk: number | null = null;
  let virtualKeyAutoReleaseTimer: number | null = null;
  let lastVirtualKeyDownAt = 0;
  let suppressGlobalLeftMouseUp = false;

  const syncKeyboardHoverCursor = (overKey: boolean) => {
    if (overKey === lastKbKeyHover) return;
    lastKbKeyHover = overKey;
    canvas.classList.toggle('kb-key-hover', overKey);
    canvas3d.classList.toggle('kb-key-hover', overKey);
  };

  const hitTestClickableKey = (
    clientX: number,
    clientY: number,
    altKey = false,
  ): KeySpec | null => {
    if (
      privacyActive ||
      treatModeActive ||
      fishingSnapshot.active ||
      tailPickerOpen ||
      nativeDragActive ||
      dragInFlight ||
      shouldUseGamepadNow()
    ) {
      return null;
    }
    if (settings.clickThroughLocked && !altOverride && !altKey) return null;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || clientX < 0 || clientY < 0) {
      return null;
    }
    const hit =
      active3d && engine3d
        ? engine3d.hitTestKeyAtClientPoint(clientX, clientY)
        : engine?.hitTestKeyAtClientPoint(clientX, clientY) ?? null;
    return hit && hit.vkCodes.length > 0 ? hit : null;
  };

  const computeKeySoundPan = (vk: number): number => {
    const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
    const spec = resolveKeyByVk(vk, kbLayout);
    if (!spec) return 0;
    const layout = getKeyboardLayout(kbLayout);
    const centerU = spec.uStart + spec.uWidth * 0.5;
    const normX = Math.max(0, Math.min(1, centerU / layout.totalUnits));
    return (normX * 2 - 1) * 0.35;
  };

  const releaseVirtualKey = (silent = false) => {
    if (virtualKeyAutoReleaseTimer !== null) {
      window.clearTimeout(virtualKeyAutoReleaseTimer);
      virtualKeyAutoReleaseTimer = null;
    }
    const vk = activeVirtualKeyVk;
    if (vk === null) return;
    activeVirtualKeyVk = null;
    if (!silent && settings.typingSoundEnabled) {
      catAudio.playKeyUp(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyUp(vk);
    engine?.onKeyUp(vk);
  };

  const pressVirtualKey = (spec: KeySpec, autoReleaseMs?: number) => {
    const vk = spec.vkCodes[0];
    if (typeof vk !== 'number') return;
    releaseVirtualKey(true);
    activeVirtualKeyVk = vk;
    lastVirtualKeyDownAt = performance.now();
    agentCompanion.notifyRealUserInput();
    if (settings.typingSoundEnabled) {
      catAudio.playKeyDown(vk, computeKeySoundPan(vk));
    }
    if (active3d && engine3d) engine3d.onKeyDown(vk, false, true);
    else engine?.onKeyDown(vk, false, true);
    if (typeof autoReleaseMs === 'number' && autoReleaseMs > 0) {
      virtualKeyAutoReleaseTimer = window.setTimeout(() => {
        virtualKeyAutoReleaseTimer = null;
        releaseVirtualKey(false);
      }, autoReleaseMs);
    }
  };

  const fireCatTap = (clientX: number, clientY: number) => {
    const now = performance.now();
    if (now - lastCatTapAt < 140) return;
    lastCatTapAt = now;
    const hitTag =
      active3d && engine3d
        ? engine3d.hitTestNameTagAtClientPoint(clientX, clientY)
        : engine?.hitTestNameTagAtClientPoint(clientX, clientY) ?? false;
    if (hitTag) {
      if (active3d && engine3d) engine3d.callCatByName();
      else engine?.callCatByName();
      if (!privacyActive) {
        syncPetInteractionToLive({ kind: 'callName' });
      }
      return;
    }
    const zone =
      active3d && engine3d
        ? engine3d.onCatTapAtClientPoint(clientX, clientY)
        : engine?.onCatTapAtClientPoint(clientX, clientY) ?? null;
    if (zone && !privacyActive) {
      syncPetInteractionToLive({ kind: 'tap', zone });
    }
  };

  const recordFocusFishingInput = (opts: {
    kind: 'key' | 'mouse';
    vk?: number;
    repeat?: boolean;
  }): void => {
    if (
      fishingSnapshot.ruleMode !== 'focus' ||
      !fishingSnapshot.typingCountEnabled ||
      privacyActive
    ) {
      return;
    }
    const prevTotal = fishingSnapshot.typingTotalKeys;
    const gainedCasts = recordTypingKeyOnSnapshot(fishingSnapshot, {
      ...opts,
      privacyActive,
    });
    if (fishingSnapshot.typingTotalKeys === prevTotal && gainedCasts === 0) return;
    if (fishingController) {
      fishingController.applySnapshotFromStore(fishingSnapshot);
      if (gainedCasts > 0) {
        fishingController.notifyEarnedCast(gainedCasts);
      }
    }
    syncFishingSnapshotToBackend(gainedCasts > 0);
  };

  // Zero-clone macOS WKWebView eval dispatch bridge (#161): Rust hot paths call
  // `window.__kuroDispatchInput(<json>)` directly to avoid `tao`'s `Proxy::clone` leak,
  // while `listen('kuro-input')` remains active for Windows, Linux, and fallback paths.
  const handleKuroInput = (p: InputEvent): void => {
    if (!p) return;
    switch (p.kind) {
      case 'keyDown': {
        const isFocusedFishingControl =
          fishingSnapshot.active &&
          document.hasFocus() &&
          (p.vk === 27 || p.vk === 32 || p.vk === 38 || p.vk === 87);
        if (!p.repeat && !isModifierVk(p.vk) && !isFocusedFishingControl) {
          recordFocusFishingInput({ kind: 'key', vk: p.vk, repeat: p.repeat });
        }
        if (fishingSnapshot.active) {
          break;
        }
        agentCompanion.notifyRealUserInput();
        if (treatModeActive && p.vk === 27) {
          cleanupTreatModeDesktop(true);
          break;
        }
        if (tailPickerOpen) {
          if (!p.repeat) {
            const spec = resolveKeyByVk(p.vk, settings.keyboardLayout);
            if (spec) {
              toggleTailKeyId(spec.id);
            }
          }
          break;
        }
        if (!p.repeat && settings.typingSoundEnabled) {
          catAudio.playKeyDown(p.vk, computeKeySoundPan(p.vk));
        }
        if (active3d && engine3d) engine3d.onKeyDown(p.vk, p.repeat);
        else engine?.onKeyDown(p.vk, p.repeat);
        break;
      }
      case 'keyUp':
        if (fishingSnapshot.active) {
          break;
        }
        if (!tailPickerOpen && settings.typingSoundEnabled) {
          catAudio.playKeyUp(p.vk, computeKeySoundPan(p.vk));
        }
        if (active3d || tailPickerOpen) engine3d?.onKeyUp(p.vk);
        if (!active3d) {
          engine?.onKeyUp(p.vk);
        }
        break;
      case 'trackpad':
        if (fishingSnapshot.active) {
          break;
        }
        lastPadPoints = p.points;
        if (active3d && engine3d) engine3d.onTrackpad(p.points);
        else engine?.onTrackpad(p.points);
        break;
      case 'mouseMove': {
        if (fishingSnapshot.active) {
          break;
        }
        const moveNow = performance.now();
        lastGlobalMouseMoveAt = moveNow;
        if (moveNow - lastAgentMouseInputAt >= 180) {
          lastAgentMouseInputAt = moveNow;
          agentCompanion.notifyRealUserInput();
        }
        if (canvas.classList.contains('pet-dragging') || canvas3d.classList.contains('pet-dragging')) {
          const hasPx = Number.isFinite(p.x) && Number.isFinite(p.y);
          const curX = hasPx ? p.x : p.nx;
          const curY = hasPx ? p.y : p.ny;
          const prevX = lastDragGlobalX;
          const prevY = lastDragGlobalY;
          lastDragGlobalX = curX;
          lastDragGlobalY = curY;
          if (prevX !== null && prevY !== null) {
            const vx = hasPx ? (curX - prevX) / 28 : (curX - prevX) * 68;
            const vy = hasPx ? (curY - prevY) / 28 : (curY - prevY) * 40;
            if (active3d && engine3d) engine3d.updateDragVelocity(vx, vy);
            else engine?.updateDragVelocity(vx, vy);
            if (!privacyActive) {
              syncPetInteractionToLive({ kind: 'drag', active: true, vx, vy });
            }
          }
        }
        if (active3d && engine3d) engine3d.onGlobalMouseMove(p.nx, p.ny);
        else engine?.onGlobalMouseMove(p.nx, p.ny);
        break;
      }
      case 'mouseDown': {
        const isFishingSelfClick =
          fishingSnapshot.active && (document.hasFocus() || lastPointerClientX !== -1);
        if (!isFishingSelfClick) {
          recordFocusFishingInput({ kind: 'mouse' });
        }
        if (fishingSnapshot.active) {
          break;
        }
        agentCompanion.notifyRealUserInput();
        if (
          p.button === 'left' &&
          hitTestClickableKey(lastPointerClientX, lastPointerClientY, altOverride) !== null
        ) {
          // Clicking KuroCat's own desktop keyboard triggers pure visual/audio key animation
          // without hijacking the cat's left paw onto the desk mouse or double-playing mouse click SFX.
          suppressGlobalLeftMouseUp = true;
          break;
        }
        if (settings.typingSoundEnabled) {
          catAudio.playMouseDown(p.button);
        }
        if (active3d && engine3d) engine3d.onMouseDown(p.button, p.point);
        else engine?.onMouseDown(p.button, p.point);
        break;
      }
      case 'mouseUp':
        if (p.button === 'left') {
          if (treatModeActive && treatPointerDown) {
            treatPointerDown = false;
            getActiveTreatEngine()?.setTreatPointer(lastTreatClientX, lastTreatClientY, false);
          }
          resolveLinuxMouseUp?.();
          // IMPORTANT: Do NOT cancel pending tap here! The global OS hook delivers `mouseUp`
          // BEFORE WebView2/WKWebView dispatches DOM `mouseup`, so cancelling killed every tap.
          // Instead, disarm the drag hold timer and complete the tap if DOM `mouseup` is dropped.
          completePendingTapOnGlobalMouseUp?.();
          if (activeVirtualKeyVk !== null && virtualKeyAutoReleaseTimer === null) {
            releaseVirtualKey(false);
          }
          if (suppressGlobalLeftMouseUp) {
            suppressGlobalLeftMouseUp = false;
            break;
          }
        }
        if (fishingSnapshot.active) {
          break;
        }
        if (settings.typingSoundEnabled) {
          catAudio.playMouseUp(p.button);
        }
        if (active3d && engine3d) engine3d.onMouseUp(p.button);
        else engine?.onMouseUp(p.button);
        break;
      case 'mouseWheel':
        if (fishingSnapshot.active) {
          break;
        }
        agentCompanion.notifyRealUserInput();
        if (active3d && engine3d) engine3d.onMouseWheel(p.delta);
        else engine?.onMouseWheel(p.delta);
        break;
      case 'privacyTyping':
        if (active3d && engine3d) engine3d.onPrivacyTyping();
        else engine?.onPrivacyTyping();
        break;
    }
  };
  (window as KuroWindowDispatchBridge).__kuroDispatchInput = handleKuroInput;
  await listen<InputEvent>('kuro-input', (ev) => {
    handleKuroInput(ev.payload);
  });

  await listen<{ stageId: number }>('kuro-handover-stage-cancelled', (ev) => {
    document.documentElement.style.removeProperty('--pet-stage-w');
    engine3d?.onDesktopStageCancelled(ev.payload.stageId);
  });

  await listen<number | null>('kuro-bubble-headroom-reset', (ev) => {
    const nextEpoch = typeof ev.payload === 'number' && Number.isFinite(ev.payload) ? ev.payload : undefined;
    resetBubbleHeadroomCss(nextEpoch);
    engine?.resize();
    engine3d?.resize();
    scheduleAgentBubbleLayout();
  });

  await listen<BubbleHeadroomInsets | null>('kuro-bubble-headroom-sync', (ev) => {
    applyBubbleHeadroomSync(ev.payload ?? null);
  });

  await listen<boolean>('kuro-privacy', (ev) => {
    privacyActive = Boolean(ev.payload);
    if (privacyActive) {
      setHoverFadeState(false, true);
      releaseVirtualKey(true);
      syncKeyboardHoverCursor(false);
      if (treatModeActive) {
        cleanupTreatModeDesktop(true);
      }
    }
    engine?.setPrivacyMode(privacyActive);
    engine3d?.setPrivacyMode(privacyActive);
    agentCompanion.setPrivacyMode(privacyActive);
    syncSantaHatBubbleUI();
  });

  const cleanupTransientPetOverlays = () => {
    setHoverFadeState(false, true);
    releaseVirtualKey(true);
    syncKeyboardHoverCursor(false);
    if (treatModeActive) {
      cleanupTreatModeDesktop(true);
    }
    if (fishingSnapshot.active) {
      stopFishingDesktop();
    }
    if (tailPickerOpen) {
      closeTailPicker();
    }
    if (menuEl && !menuEl.classList.contains('hidden')) {
      closeContextMenu();
    }
  };

  await listen<boolean>('kuro-pet-visibility', (ev) => {
    if (!Boolean(ev.payload)) {
      cleanupTransientPetOverlays();
    }
  });

  await listen<boolean>('kuro-pause-guard', (ev) => {
    if (Boolean(ev.payload)) {
      cleanupTransientPetOverlays();
    }
  });

  await listen<boolean>('kuro-display-sleep', (ev) => {
    const sleeping = Boolean(ev.payload);
    if (displaySleeping === sleeping) return;
    displaySleeping = sleeping;
    fishingController?.onDisplaySleep?.(sleeping);
    engine?.setDisplaySleeping(sleeping);
    engine3d?.setDisplaySleeping(sleeping);
    if (active3d && engine3d) {
      if (sleeping) {
        engine3d.stop();
      } else if (wants3DNow()) {
        engine3d.start();
      }
    }
    if (!sleeping) {
      catAudio.onSystemResume();
    }
  });

  await listen<AgentCompanionEvent>('kuro-agent-event', (ev) => {
    agentCompanion.handleEvent(ev.payload);
  });

  await listen<PetInteractionEvent>('kuro-pet-interaction', (ev) => {
    if (!ev.payload || privacyActive) return;
    const target = active3d && engine3d ? engine3d : engine;
    if (target) {
      applyPetInteraction(target, Boolean(active3d && engine3d), ev.payload);
    }
  });

  await listen<string>('kuro-peek-edge', (ev) => {
    const raw = ev.payload;
    const edge: PeekEdge = raw === 'left' || raw === 'right' ? raw : 'none';
    setAllPeekEdge(edge);
    scheduleAgentBubbleLayout();
  });

  await listen<string>('kuro-peek-preview', (ev) => {
    const raw = ev.payload;
    const edge: PeekEdge = raw === 'left' || raw === 'right' ? raw : 'none';
    setAllPeekPreview(edge);
  });

  await listen<{ clientX?: number; clientY?: number }>('kuro-native-tap', (ev) => {
    if (treatModeActive || fishingSnapshot.active || tailPickerOpen || nativeDragActive || dragInFlight) return;
    if (settings.clickThroughLocked && !altOverride) return;
    const cx = Number(ev.payload?.clientX);
    const cy = Number(ev.payload?.clientY);
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
    // Wait briefly so any normal DOM mousedown/mouseup runs first; deduplicated cleanly.
    window.setTimeout(() => {
      if (treatModeActive || fishingSnapshot.active || tailPickerOpen || nativeDragActive || dragInFlight) return;
      if (settings.clickThroughLocked && !altOverride) return;
      if (performance.now() - lastVirtualKeyDownAt < 380) return;
      const keyHit = hitTestClickableKey(cx, cy, altOverride);
      if (keyHit) {
        pressVirtualKey(keyHit, 110);
        return;
      }
      fireCatTap(cx, cy);
    }, 32);
  });

  await listen<boolean>('kuro-native-drag', (ev) => {
    const active = Boolean(ev.payload);
    nativeDragActive = active;
    if (active) {
      setHoverFadeState(false, true);
      // macOS unfocused first-click fallback claimed this drag directly in Rust:
      // cancel any armed JS tap detector and enter scruff-lift + velocity sway seamlessly!
      cancelPendingTapVsDrag?.();
      lastDragGlobalX = null;
      lastDragGlobalY = null;
      canvas.classList.add('pet-dragging');
      canvas3d.classList.add('pet-dragging');
      setAllPeekPreview('none');
      if (currentPeekEdge !== 'none' || (engine?.getPeekEdge() ?? 'none') !== 'none' || (engine3d?.getPeekEdge() ?? 'none') !== 'none') {
        setAllPeekEdge('none');
        scheduleAgentBubbleLayout();
      }
      if (active3d && engine3d) engine3d.setDragging(true);
      else engine?.setDragging(true);
      if (!privacyActive) syncPetInteractionToLive({ kind: 'drag', active: true });
    } else if (!dragInFlight) {
      lastDragGlobalX = null;
      lastDragGlobalY = null;
      canvas.classList.remove('pet-dragging');
      canvas3d.classList.remove('pet-dragging');
      engine?.setDragging(false);
      engine3d?.setDragging(false);
      engine?.onMouseUp('left');
      engine3d?.onMouseUp('left');
      syncPetInteractionToLive({ kind: 'drag', active: false });
      scheduleAgentBubbleLayout();
    }
  });

  // Subscribe to ALL live activity listeners BEFORE pulling initial snapshots so a startup
  // transition (e.g. CAD / game / GPU-eco / tablet / gamepad firing mid-boot) can never slip
  // into the pull-before-subscribe gap, and live events can never be clobbered by stale snapshots.
  let sawGameActiveEvent = false;
  let sawTabletActiveEvent = false;
  let sawGamepadEvent = false;

  const handleKuroGamepad = (p: GamepadPayload | null | undefined): void => {
    if (!p) return;
    sawGamepadEvent = true;
    const prevActive = gamepadActive;
    gamepadActive = Boolean(p.active);
    if (gamepadActive !== prevActive) {
      const useGp = shouldUseGamepadNow();
      engine?.setGamepadActive(useGp);
      engine3d?.setGamepadActive(useGp);
      const wearNow = shouldWearHeadphonesNow();
      engine?.setHeadphones(wearNow);
      engine3d?.setHeadphones(wearNow);
      scheduleAgentBubbleLayout();
    }
    if (shouldUseGamepadNow()) {
      agentCompanion.notifyRealUserInput();
      if (active3d && engine3d) engine3d.onGamepadState(p);
      else engine?.onGamepadState(p);
    }
  };
  (window as KuroWindowDispatchBridge).__kuroDispatchGamepad = handleKuroGamepad;

  await Promise.all([
    listen<{ active?: boolean; gameName?: string | null; needsAdmin?: boolean; gpuEco?: boolean }>('kuro-game-active', (ev) => {
      sawGameActiveEvent = true;
      gameActive = Boolean(ev.payload?.active);
      gpuEcoActive = Boolean(ev.payload?.gpuEco) || gameActive;
      const wearNow = shouldWearHeadphonesNow();
      engine?.setGameActive(gameActive || gpuEcoActive);
      engine3d?.setGameActive(gameActive || gpuEcoActive);
      engine?.setHeadphones(wearNow);
      engine3d?.setHeadphones(wearNow);
      scheduleAgentBubbleLayout();

      if (
        isWindowsPlatform() &&
        gameActive &&
        ev.payload?.needsAdmin &&
        !updateBusy &&
        !adminHintShownThisSession &&
        !isAdminHintDismissed()
      ) {
        adminHintShownThisSession = true;
        showUpdateToast(formatAdminGameToastText(), {
          showAdmin: true,
          autoHideMs: 14000,
          kind: 'admin',
        });
      }
    }),
    listen<{ active?: boolean; source?: string | null }>('kuro-tablet-active', (ev) => {
      sawTabletActiveEvent = true;
      tabletActive = Boolean(ev.payload?.active);
      const useTablet = shouldUseTabletNow();
      engine?.setTabletActive(useTablet);
      engine3d?.setTabletActive(useTablet);
    }),
    listen<GamepadPayload>('kuro-gamepad', (ev) => {
      handleKuroGamepad(ev.payload);
    }),
  ]);

  try {
    const [activeGame, activeGpuEco, activeTablet, activeGamepad] = await Promise.all([
      invoke<boolean>('get_game_active').catch(() => false),
      invoke<boolean>('get_gpu_eco_active').catch(() => false),
      invoke<boolean>('get_tablet_active').catch(() => false),
      invoke<boolean>('get_gamepad_active').catch(() => false),
    ]);
    let headphonesOrLayoutDirty = false;
    if (!sawGameActiveEvent) {
      gameActive = Boolean(activeGame);
      gpuEcoActive = Boolean(activeGpuEco) || gameActive;
      engine?.setGameActive(gameActive || gpuEcoActive);
      engine3d?.setGameActive(gameActive || gpuEcoActive);
      headphonesOrLayoutDirty = true;
    }
    if (!sawTabletActiveEvent) {
      tabletActive = Boolean(activeTablet);
      const useTablet = shouldUseTabletNow();
      engine?.setTabletActive(useTablet);
      engine3d?.setTabletActive(useTablet);
    }
    if (!sawGamepadEvent) {
      gamepadActive = Boolean(activeGamepad);
      const useGp = shouldUseGamepadNow();
      engine?.setGamepadActive(useGp);
      engine3d?.setGamepadActive(useGp);
      headphonesOrLayoutDirty = true;
    }
    if (headphonesOrLayoutDirty) {
      const wearNow = shouldWearHeadphonesNow();
      engine?.setHeadphones(wearNow);
      engine3d?.setHeadphones(wearNow);
      scheduleAgentBubbleLayout();
    }
  } catch {
    // non-Tauri or older backend
  }

  let lastPetHover = false;
  let lastBackendCursorAt = 0;
  let prevInsideWindow = false;
  let prevOverCat = false;
  let prevAltOverride = false;
  let prevNearLocalGaze = false;
  const handleKuroCursor = (c: WindowCursorInfo): void => {
    if (!c) return;
    lastBackendCursorAt = performance.now();
    const nextAltOverride = Boolean(c.altOverride);
    const nextHoverFade = Boolean(c.hoverFade);
    const altChanged = nextAltOverride !== prevAltOverride;
    altOverride = nextAltOverride;
    setHoverFadeState(nextHoverFade, nextAltOverride);

    let handledInside = false;
    if (c.insideWindow && !nextHoverFade) {
      const target = active3d && engine3d ? canvas3d : canvas;
      const rect = target.getBoundingClientRect();
      if (rect.width >= 4 && rect.height >= 4) {
        handledInside = true;
        const cx = rect.left + c.relX * rect.width;
        const cy = rect.top + c.relY * rect.height;
        lastPointerClientX = cx;
        lastPointerClientY = cy;
        if (treatModeActive && performance.now() - lastTreatDomMoveAt > 60) {
          lastTreatClientX = cx;
          lastTreatClientY = cy;
          getActiveTreatEngine()?.setTreatPointer(cx, cy, treatPointerDown);
        }
        syncKeyboardHoverCursor(hitTestClickableKey(cx, cy, altOverride) !== null);
        if (
          active3d &&
          engine3d &&
          !privacyActive &&
          !treatModeActive &&
          !fishingSnapshot.active &&
          !tailPickerOpen &&
          !nativeDragActive &&
          !dragInFlight
        ) {
          engine3d.onNameTagPointerMove(cx, cy);
        }
      }
    }
    if (!handledInside && (prevInsideWindow || lastPointerClientX !== -1 || lastPointerClientY !== -1)) {
      lastPointerClientX = -1;
      lastPointerClientY = -1;
      syncKeyboardHoverCursor(false);
      engine3d?.onNameTagPointerMove(-9999, -9999);
    }

    // In default 'screen' eye-gaze mode, `kuro-input` mouseMove already drives global eye gaze
    // once the cursor is outside the pet's local-gaze blend halo (dist > 0.82). Skip redundant
    // `onWindowCursor` calls & wakeRendering() while drafting/working far away from the pet (#152),
    // unless global `mouseMove` is silent (> 1.5s, e.g. missing XRecord) so eye tracking stays live.
    const nearLocalGaze = Math.hypot(c.relX - 0.5, c.relY - 0.42) <= 0.9;
    const globalMouseSilent = performance.now() - lastGlobalMouseMoveAt > 1500;
    const needsWindowCursor =
      settings.eyeGazeMode === 'window' ||
      globalMouseSilent ||
      c.insideWindow ||
      prevInsideWindow ||
      c.overCat ||
      prevOverCat ||
      nextAltOverride ||
      altChanged ||
      nearLocalGaze ||
      prevNearLocalGaze;
    if (needsWindowCursor && !fishingSnapshot.active) {
      if (active3d && engine3d) engine3d.onWindowCursor(c.relX, c.relY, c.overCat);
      else engine?.onWindowCursor(c.relX, c.relY, c.overCat);
    }

    prevInsideWindow = handledInside;
    prevOverCat = Boolean(c.overCat);
    prevAltOverride = nextAltOverride;
    prevNearLocalGaze = nearLocalGaze;

    const interactive = (!settings.clickThroughLocked || altOverride) && !nextHoverFade;
    const petHover = c.overCat && interactive;
    if (petHover !== lastPetHover) {
      lastPetHover = petHover;
      canvas.classList.toggle('pet-hover', petHover);
      canvas3d.classList.toggle('pet-hover', petHover);
    }
  };
  (window as KuroWindowDispatchBridge).__kuroDispatchCursor = handleKuroCursor;
  await listen<WindowCursorInfo>('kuro-cursor', (ev) => {
    handleKuroCursor(ev.payload);
  });

  // Pure-Wayland / XWayland local pointer fallback: when backend global cursor polling
  // (`kuro-cursor`) is silent for >500ms, keep eye tracking and hover petting responsive via DOM events.
  if (!isWindowsPlatform() && !isMacPlatform()) {
    window.addEventListener('mousemove', (e) => {
      if (tailPickerOpen || performance.now() - lastBackendCursorAt < 500) return;
      const target = active3d && engine3d ? canvas3d : canvas;
      const rect = target.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      const relX = (e.clientX - rect.left) / rect.width;
      const relY = (e.clientY - rect.top) / rect.height;
      const zone =
        active3d && engine3d
          ? engine3d.hitTestCatZoneAtClientPoint(e.clientX, e.clientY)
          : engine?.hitTestCatZoneAtClientPoint(e.clientX, e.clientY) ?? null;
      const mode = settings.hoverFadeMode;
      const wantFade =
        !e.altKey &&
        !altOverride &&
        !fishingSnapshot.active &&
        (mode === 'ctrl'
          ? e.ctrlKey
          : mode === 'locked'
            ? e.ctrlKey || settings.clickThroughLocked
            : false);
      setHoverFadeState(wantFade, e.altKey || altOverride);
      const interactive = (!settings.clickThroughLocked || altOverride || e.altKey) && !wantFade;
      const overCat = interactive && zone !== null;
      if (active3d && engine3d) engine3d.onWindowCursor(relX, relY, overCat);
      else engine?.onWindowCursor(relX, relY, overCat);
      if (overCat !== lastPetHover) {
        lastPetHover = overCat;
        canvas.classList.toggle('pet-hover', overCat);
        canvas3d.classList.toggle('pet-hover', overCat);
      }
    });
    window.addEventListener('mouseleave', () => {
      if (performance.now() - lastBackendCursorAt < 500) return;
      setHoverFadeState(false);
      if (active3d && engine3d) engine3d.onWindowCursor(-1, -1, false);
      else engine?.onWindowCursor(-1, -1, false);
      if (lastPetHover) {
        lastPetHover = false;
        canvas.classList.remove('pet-hover');
        canvas3d.classList.remove('pet-hover');
      }
    });
  }

  const handleCanvasMouseMove = (e: MouseEvent) => {
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;
    if (tailPickerOpen) {
      const hit = engine?.hitTestKeyAtClientPoint(e.clientX, e.clientY) ?? null;
      engine?.setTailPickerHover(hit ? hit.id : null);
      canvas.classList.toggle('tail-key-hover', Boolean(hit));
      syncKeyboardHoverCursor(false);
      return;
    }
    syncKeyboardHoverCursor(hitTestClickableKey(e.clientX, e.clientY, e.altKey) !== null);
    if (
      active3d &&
      engine3d &&
      !privacyActive &&
      !treatModeActive &&
      !fishingSnapshot.active &&
      !nativeDragActive &&
      !dragInFlight
    ) {
      engine3d.onNameTagPointerMove(e.clientX, e.clientY);
    }
  };

  const handleCanvasMouseLeave = () => {
    lastPointerClientX = -1;
    lastPointerClientY = -1;
    syncKeyboardHoverCursor(false);
    engine3d?.onNameTagPointerMove(-9999, -9999);
    if (tailPickerOpen) {
      engine?.setTailPickerHover(null);
      canvas.classList.remove('tail-key-hover');
    }
  };

  canvas3dMouseMoveListener = handleCanvasMouseMove;
  canvas3dMouseLeaveListener = handleCanvasMouseLeave;
  canvas.addEventListener('mousemove', handleCanvasMouseMove);
  canvas.addEventListener('mouseleave', handleCanvasMouseLeave);

  // Left-click: quick tap (< 6px / < 320ms) pokes nose/tail/chin/head; drag >= 6px enters scruffed drag mode!
  // Windows, macOS, and Linux X11 all use native 120Hz `start_pet_drag` (bypassing Aero Snap & KWin/DDE Quick-Tiling
  // / Multitasking View / 150px minimum-size move blocks), with automatic fallback to `startDragging()` on pure Wayland.
  const usesNativeDrag = isTauriRuntime;
  const waitForFallbackMouseUp = (): Promise<void> =>
    new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolveLinuxMouseUp = null;
        window.removeEventListener('mouseup', finish);
        window.removeEventListener('blur', finish);
        window.clearTimeout(timer);
        resolve();
      };
      resolveLinuxMouseUp = finish;
      window.addEventListener('mouseup', finish, { once: true });
      window.addEventListener('blur', finish, { once: true });
      const timer = window.setTimeout(finish, 15000);
    });

  const runPetWindowDrag = async () => {
    if (dragInFlight) return;
    releaseVirtualKey(true);
    syncKeyboardHoverCursor(false);
    engine3d?.cancelHandover();
    dragInFlight = true;
    lastDragGlobalX = null;
    lastDragGlobalY = null;
    canvas.classList.add('pet-dragging');
    canvas3d.classList.add('pet-dragging');
    // Pulling from edge immediately pops out of peek mode into scruffed drag for BOTH cats and dafeiyu!
    // Let backend `start_pet_drag` (Win/macOS) or `wait_linux_drag_end` (Linux X11) atomically read & clear
    // `state.peek_edge` so `pulled_from_edge` suppression has zero IPC race conditions.
    const wasPeeking =
      currentPeekEdge !== 'none' ||
      (engine?.getPeekEdge() ?? 'none') !== 'none' ||
      (engine3d?.getPeekEdge() ?? 'none') !== 'none';
    setAllPeekPreview('none');
    if (wasPeeking) {
      setAllPeekEdge('none');
      scheduleAgentBubbleLayout();
    }
    const isFishingDrag = fishingSnapshot.active;
    if (!isFishingDrag) {
      if (active3d && engine3d) engine3d.setDragging(true);
      else engine?.setDragging(true);
      if (!privacyActive) syncPetInteractionToLive({ kind: 'drag', active: true });
    }
    let usedFallbackDrag = false;
    try {
      if (usesNativeDrag) {
        // Windows, macOS, and Linux X11 use native 120Hz `start_pet_drag`, which coordinates
        // `state.dragging` internally. Do NOT pre-call `set_dragging(true)` beforehand; only call
        // `set_dragging` when falling back to `getCurrentWindow().startDragging()` (e.g. pure Wayland).
        const nativeHandled = await invoke<boolean>('start_pet_drag').catch(() => false);
        if (!nativeHandled) {
          usedFallbackDrag = true;
          if (wasPeeking) {
            void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
          }
          void invoke('set_dragging', { dragging: true });
          await getCurrentWindow().startDragging();
          if (!isWindowsPlatform() && !isMacPlatform()) {
            await waitForFallbackMouseUp();
          }
        }
      } else {
        usedFallbackDrag = true;
        void invoke('set_dragging', { dragging: true });
        await getCurrentWindow().startDragging();
        // On Linux, GTK `begin_move_drag` resolves immediately (~1ms) before mouse release:
        // wait until the user actually releases Button 1 (with live 200ms edge-peek preview on X11,
        // or falling back to `mouseUp` event on pure Wayland without X11).
        const linuxWaited = await invoke<boolean>('wait_linux_drag_end').catch(() => false);
        if (!linuxWaited) {
          if (wasPeeking) {
            void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
          }
          await waitForFallbackMouseUp();
        }
      }
    } finally {
      dragInFlight = false;
      lastDragGlobalX = null;
      lastDragGlobalY = null;
      canvas.classList.remove('pet-dragging');
      canvas3d.classList.remove('pet-dragging');
      if (!isFishingDrag) {
        engine?.setDragging(false);
        engine3d?.setDragging(false);
        engine?.onMouseUp('left');
        engine3d?.onMouseUp('left');
        syncPetInteractionToLive({ kind: 'drag', active: false });
      }
      if (usedFallbackDrag) {
        void invoke('set_dragging', { dragging: false });
      }
      if (isFishingDrag || fishingSnapshot.active) {
        setAllPeekEdge('none');
        scheduleAgentBubbleLayout();
        void invoke('save_window_pos').catch(() => {});
      } else {
        void invoke<string>('sync_peek_edge_after_drag')
          .then((raw) => {
            const edge: PeekEdge = raw === 'left' || raw === 'right' ? raw : 'none';
            setAllPeekEdge(edge);
            scheduleAgentBubbleLayout();
            return invoke('save_window_pos');
          })
          .catch(() => {
            scheduleAgentBubbleLayout();
            void invoke('save_window_pos').catch(() => {});
          });
      }
    }
  };
  requestFishingWindowDrag = () => {
    void runPetWindowDrag();
  };

  const handleCanvasMouseDown = async (e: MouseEvent) => {
    if (e.button !== 0) return;
    closeContextMenu();
    if (fishingSnapshot.active) return;
    if (treatModeActive) {
      e.preventDefault();
      e.stopPropagation();
      treatPointerDown = true;
      lastTreatDomMoveAt = performance.now();
      lastTreatClientX = e.clientX;
      lastTreatClientY = e.clientY;
      getActiveTreatEngine()?.setTreatPointer(e.clientX, e.clientY, true);
      return;
    }
    if (tailPickerOpen) {
      const hit = engine?.hitTestKeyAtClientPoint(e.clientX, e.clientY) ?? null;
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        toggleTailKeyId(hit.id);
        return;
      }
    }
    if (settings.clickThroughLocked && !altOverride && !e.altKey && !fishingSnapshot.active) return;
    if (nativeDragActive || dragInFlight) return;

    const downX = e.clientX;
    const downY = e.clientY;
    const downAt = performance.now();

    // Direct desktop keyboard click: animates keycap depression, paw/tail strike, bubble & typing SFX
    // without injecting any real OS keystroke! Moving >= 6px seamlessly transitions into pet drag.
    const clickedKey = hitTestClickableKey(downX, downY, e.altKey);
    if (clickedKey) {
      e.preventDefault();
      pressVirtualKey(clickedKey);
      const DRAG_THRESHOLD_PX = 6;
      let settled = false;
      const cleanupKeyClick = () => {
        window.removeEventListener('mousemove', onKeyMove);
        window.removeEventListener('mouseup', onKeyUp);
        if (cancelPendingTapVsDrag === onKeyCancel) cancelPendingTapVsDrag = null;
        if (completePendingTapOnGlobalMouseUp === onKeyGlobalUp) {
          completePendingTapOnGlobalMouseUp = null;
        }
      };
      const onKeyMove = (ev: MouseEvent) => {
        if (settled) return;
        if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= DRAG_THRESHOLD_PX) {
          settled = true;
          cleanupKeyClick();
          releaseVirtualKey(true);
          if (!nativeDragActive) void runPetWindowDrag();
        }
      };
      const onKeyUp = () => {
        if (settled) return;
        settled = true;
        cleanupKeyClick();
        releaseVirtualKey(false);
      };
      const onKeyGlobalUp = () => {
        if (settled) return;
        settled = true;
        cleanupKeyClick();
        releaseVirtualKey(false);
      };
      const onKeyCancel = () => {
        if (settled) return;
        settled = true;
        cleanupKeyClick();
        releaseVirtualKey(true);
      };
      cancelPendingTapVsDrag?.();
      cancelPendingTapVsDrag = onKeyCancel;
      completePendingTapOnGlobalMouseUp = onKeyGlobalUp;
      window.addEventListener('mousemove', onKeyMove);
      window.addEventListener('mouseup', onKeyUp);
      return;
    }

    // On Linux, startDragging() fires immediately on mousedown outside the crisp nose/tail hotspots;
    // on nose/tail we still detect >= 6px movement so dragging from the face works while a quick tap boops/pokes!
    if (!usesNativeDrag) {
      const hitTag =
        active3d && engine3d
          ? engine3d.hitTestNameTagAtClientPoint(downX, downY)
          : engine?.hitTestNameTagAtClientPoint(downX, downY) ?? false;
      const zone =
        active3d && engine3d
          ? engine3d.hitTestCatZoneAtClientPoint(downX, downY)
          : engine?.hitTestCatZoneAtClientPoint(downX, downY) ?? null;
      if (!hitTag && !(settings.catBreed === 'naiwa' && zone !== null) && zone !== 'nose' && zone !== 'tail') {
        await runPetWindowDrag();
        return;
      }
      const DRAG_THRESHOLD_PX = 6;
      const TAP_MAX_MS = 320;
      let settled = false;
      let globalUpFallbackTimer: number | null = null;
      const cleanupLinux = () => {
        window.removeEventListener('mousemove', onLinuxMove);
        window.removeEventListener('mouseup', onLinuxUp);
        if (globalUpFallbackTimer !== null) {
          window.clearTimeout(globalUpFallbackTimer);
          globalUpFallbackTimer = null;
        }
        if (cancelPendingTapVsDrag === onLinuxCancel) cancelPendingTapVsDrag = null;
        if (completePendingTapOnGlobalMouseUp === onLinuxGlobalUp) {
          completePendingTapOnGlobalMouseUp = null;
        }
      };
      const onLinuxMove = (ev: MouseEvent) => {
        if (settled) return;
        if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= DRAG_THRESHOLD_PX) {
          settled = true;
          cleanupLinux();
          void runPetWindowDrag();
        }
      };
      const onLinuxUp = (ev: MouseEvent) => {
        if (settled) return;
        settled = true;
        cleanupLinux();
        const dt = performance.now() - downAt;
        const dist = Math.hypot(ev.clientX - downX, ev.clientY - downY);
        if (dist < DRAG_THRESHOLD_PX && dt <= TAP_MAX_MS) {
          fireCatTap(downX, downY);
        }
      };
      const onLinuxGlobalUp = () => {
        if (settled || globalUpFallbackTimer !== null) return;
        const dt = performance.now() - downAt;
        globalUpFallbackTimer = window.setTimeout(() => {
          globalUpFallbackTimer = null;
          if (settled) return;
          settled = true;
          cleanupLinux();
          if (!nativeDragActive && !dragInFlight && dt <= TAP_MAX_MS) {
            fireCatTap(downX, downY);
          }
        }, 28);
      };
      const onLinuxCancel = () => {
        if (settled) return;
        settled = true;
        cleanupLinux();
      };
      cancelPendingTapVsDrag?.();
      cancelPendingTapVsDrag = onLinuxCancel;
      completePendingTapOnGlobalMouseUp = onLinuxGlobalUp;
      window.addEventListener('mousemove', onLinuxMove);
      window.addEventListener('mouseup', onLinuxUp);
      return;
    }

    // On Windows & macOS (native 120Hz start_pet_drag), wait up to 6px movement or 320ms hold
    // to cleanly separate Tap (boop nose/head or poke tail) vs Scruff Drag!
    const DRAG_THRESHOLD_PX = 6;
    const TAP_MAX_MS = 320;
    let settled = false;
    let holdTimer: number | null = null;
    let globalUpFallbackTimer: number | null = null;

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (globalUpFallbackTimer !== null) {
        window.clearTimeout(globalUpFallbackTimer);
        globalUpFallbackTimer = null;
      }
      if (cancelPendingTapVsDrag === onCancel) {
        cancelPendingTapVsDrag = null;
      }
      if (completePendingTapOnGlobalMouseUp === onGlobalUp) {
        completePendingTapOnGlobalMouseUp = null;
      }
    };

    const beginDrag = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (nativeDragActive) return;
      void runPetWindowDrag();
    };

    const onMove = (ev: MouseEvent) => {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= DRAG_THRESHOLD_PX) {
        beginDrag();
      }
    };

    const onUp = (ev: MouseEvent) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (nativeDragActive) return;
      const dt = performance.now() - downAt;
      const dist = Math.hypot(ev.clientX - downX, ev.clientY - downY);
      if (dist < DRAG_THRESHOLD_PX && dt <= TAP_MAX_MS) {
        fireCatTap(downX, downY);
      }
    };

    const onGlobalUp = () => {
      if (settled) return;
      // Left button is already released at OS level: disarm drag hold immediately!
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (globalUpFallbackTimer !== null) return;
      const dt = performance.now() - downAt;
      globalUpFallbackTimer = window.setTimeout(() => {
        globalUpFallbackTimer = null;
        if (settled) return;
        settled = true;
        cleanup();
        if (!nativeDragActive && !dragInFlight && dt <= TAP_MAX_MS) {
          fireCatTap(downX, downY);
        }
      }, 28);
    };

    const onCancel = () => {
      if (settled) return;
      settled = true;
      cleanup();
    };

    cancelPendingTapVsDrag?.();
    cancelPendingTapVsDrag = onCancel;
    completePendingTapOnGlobalMouseUp = onGlobalUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    holdTimer = window.setTimeout(beginDrag, TAP_MAX_MS);
  };
  canvas3dMouseDownListener = handleCanvasMouseDown;
  canvas.addEventListener('mousedown', handleCanvasMouseDown);

  // Right-click opens sleek dark glass settings menu (both 2D & 3D canvases!)
  const handleCanvasContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    if (treatModeActive) {
      cleanupTreatModeDesktop(true);
      return;
    }
    if (tailPickerSaving) return;
    if (tailPickerOpen) {
      closeTailPicker();
    }
    if (settings.clickThroughLocked && !altOverride && !e.altKey && !fishingSnapshot.active) return;
    openContextMenu(e.clientX, e.clientY);
  };
  canvas3dContextMenuListener = handleCanvasContextMenu;
  canvas.addEventListener('contextmenu', handleCanvasContextMenu);
  fishingHudCanvasEl?.addEventListener('contextmenu', handleCanvasContextMenu);
  const handleCanvasDblClick = () => {
    if (currentPeekEdge !== 'none' || (engine?.getPeekEdge() ?? 'none') !== 'none' || (engine3d?.getPeekEdge() ?? 'none') !== 'none') {
      setAllPeekEdge('none');
      scheduleAgentBubbleLayout();
      void invoke('set_peek_edge', { edge: 'none' }).catch(() => {});
    }
  };
  canvas3dDblClickListener = handleCanvasDblClick;
  canvas.addEventListener('dblclick', handleCanvasDblClick);
  bindCanvas3dListeners(canvas3d);

  // Cross-platform browser accelerator blocker (macOS WKWebView & Linux WebKitGTK lack Windows SetAreBrowserAcceleratorKeysEnabled)
  window.addEventListener(
    'keydown',
    (e) => {
      if (tailPickerOpen) return;
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const isReload = e.key === 'F5' || (mod && k === 'r');
      const isBrowserChrome = mod && (k === 'p' || k === 'f' || k === 'g' || k === '+' || k === '-' || k === '=' || k === '0');
      const isHistoryNav = e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight');
      if (isReload || isBrowserChrome || isHistoryNav) {
        e.preventDefault();
      }
    },
    true,
  );

  // Side menu window auto-closes on its own focus loss; do NOT close on main blur (clicking the menu blurs main!)
  window.addEventListener('keydown', (e) => {
    if (tailPickerOpen) {
      // Enter and Space can be selected without activating the focused toolbar button.
      e.preventDefault();
    } else if (
      e.key === 'Escape' &&
      !e.isComposing &&
      !nameTagComposing &&
      document.activeElement !== nameTagInputEl
    ) {
      if (treatModeActive) {
        cleanupTreatModeDesktop(true);
      } else {
        closeContextMenu();
      }
    }
  });

  const commitFallbackNameTagInput = (immediate: boolean) => {
    if (!nameTagInputEl) return;
    if (nameTagClearBtnEl) {
      nameTagClearBtnEl.classList.toggle('hidden', nameTagInputEl.value.trim().length === 0);
    }
    if (nameTagDebounceTimer !== null) {
      window.clearTimeout(nameTagDebounceTimer);
      nameTagDebounceTimer = null;
    }
    const flush = () => {
      nameTagDebounceTimer = null;
      if (!nameTagInputEl) return;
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
      if (clean === curEntry.name) {
        return;
      }
      const curCollar =
        settings.collarColor === 'red' ||
        settings.collarColor === 'blue' ||
        settings.collarColor === 'pink' ||
        settings.collarColor === 'green'
          ? settings.collarColor
          : 'none';
      const patch: Partial<AppSettings> = {
        catNameTags: {
          ...(settings.catNameTags ?? {}),
          [curId]: { ...curEntry, name: clean },
        },
      };
      if (clean.length > 0 && curCollar === 'none') {
        patch.collarColor = 'red';
      }
      void applySettingsPatch(patch);
    };
    if (immediate) {
      flush();
    } else {
      nameTagDebounceTimer = window.setTimeout(flush, 90);
    }
  };

  bindInlineMenuActionListeners = () => {
  nameTagSwitch?.addEventListener('change', () => {
    const id = settings.catBreed || 'black';
    const cat = catList.find((c) => c.id === id);
    const entry = resolveCatNameTagEntry(id, settings.catNameTags, cat?.name, cat?.builtin !== false);
    void applySettingsPatch({
      catNameTags: { ...settings.catNameTags, [id]: { ...entry, hidden: !nameTagSwitch?.checked } },
    });
  });

  if (nameTagInputEl) {
    const input = nameTagInputEl;
    input.addEventListener('compositionstart', () => {
      nameTagComposing = true;
    });
    input.addEventListener('compositionend', () => {
      nameTagComposing = false;
      commitFallbackNameTagInput(true);
    });
    input.addEventListener('input', () => {
      if (nameTagComposing) {
        if (nameTagClearBtnEl) {
          nameTagClearBtnEl.classList.toggle('hidden', input.value.trim().length === 0);
        }
        return;
      }
      commitFallbackNameTagInput(false);
    });
    input.addEventListener('blur', () => {
      if (nameTagComposing) return;
      const clean = sanitizeTagName(input.value);
      input.value = clean;
      commitFallbackNameTagInput(true);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !nameTagComposing) {
        e.preventDefault();
        const clean = sanitizeTagName(input.value);
        input.value = clean;
        commitFallbackNameTagInput(true);
        input.blur();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (!e.isComposing && !nameTagComposing) {
          input.blur();
        }
      }
    });
  }

  if (nameTagClearBtnEl) {
    nameTagClearBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (nameTagDebounceTimer !== null) {
        window.clearTimeout(nameTagDebounceTimer);
        nameTagDebounceTimer = null;
      }
      nameTagComposing = false;
      if (nameTagInputEl) {
        nameTagInputEl.value = '';
      }
      const curId = (settings.catBreed || 'black').trim();
      if (isNonCatBreedId(curId)) return;
      const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
      const curEntry = resolveCatNameTagEntry(
        curId,
        settings.catNameTags,
        activeCat?.name,
        activeCat?.builtin !== false,
      );
      void applySettingsPatch({
        catNameTags: {
          ...(settings.catNameTags ?? {}),
          [curId]: { ...curEntry, name: '' },
        },
      });
    });
  }

  menuEl?.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-action], [data-scale], [data-breed], [data-rendermode], [data-collar], [data-tagmat], [data-headphonemode], [data-tabletmode], [data-gamepadmode], [data-eyegazemode], [data-hoverfade], [data-kblayout], [data-kborient], [data-pointer], [data-finish], [data-tailmode], [data-fpscap], [data-lang]',
    );
    if (!target) return;

    const fpsAttr = target.dataset.fpscap;
    if (fpsAttr === '0' || fpsAttr === '30' || fpsAttr === '60') {
      void applySettingsPatch({ fpsCap: fpsAttr === '30' ? 30 : fpsAttr === '60' ? 60 : 0 });
      return;
    }

    const langAttr = target.dataset.lang;
    if (langAttr) {
      void applySettingsPatch({ language: normalizeLanguageSetting(langAttr) });
      return;
    }

    const headphoneAttr = target.dataset.headphonemode;
    if (headphoneAttr === 'auto' || headphoneAttr === 'on' || headphoneAttr === 'off') {
      void applySettingsPatch({ headphoneMode: headphoneAttr });
      return;
    }

    const tabletAttr = target.dataset.tabletmode;
    if (tabletAttr === 'auto' || tabletAttr === 'mouse' || tabletAttr === 'tablet') {
      void applySettingsPatch({ tabletMode: tabletAttr });
      return;
    }

    const gamepadAttr = target.dataset.gamepadmode;
    if (gamepadAttr === 'auto' || gamepadAttr === 'off' || gamepadAttr === 'on') {
      void applySettingsPatch({ gamepadMode: gamepadAttr });
      return;
    }

    const eyeGazeAttr = target.dataset.eyegazemode;
    if (eyeGazeAttr === 'screen' || eyeGazeAttr === 'window') {
      void applySettingsPatch({ eyeGazeMode: eyeGazeAttr });
      return;
    }

    const hoverFadeAttr = target.dataset.hoverfade;
    if (hoverFadeAttr === 'off' || hoverFadeAttr === 'ctrl' || hoverFadeAttr === 'locked') {
      void applySettingsPatch({ hoverFadeMode: hoverFadeAttr });
      return;
    }

    const renderModeAttr = target.dataset.rendermode;
    if (renderModeAttr === '2d' || renderModeAttr === '3d') {
      const patch: Partial<AppSettings> = { renderMode: renderModeAttr };
      if (renderModeAttr === '2d' && settings.catBreed === 'naiwa') {
        patch.catBreed = 'black';
      }
      void applySettingsPatch(patch);
      return;
    }

    const collarAttr = target.dataset.collar;
    if (
      collarAttr === 'none' ||
      collarAttr === 'red' ||
      collarAttr === 'blue' ||
      collarAttr === 'pink' ||
      collarAttr === 'green'
    ) {
      void applySettingsPatch({ collarColor: collarAttr });
      return;
    }

    const tagMatAttr = target.dataset.tagmat;
    if (isNameTagMaterial(tagMatAttr)) {
      const curId = (settings.catBreed || 'black').trim();
      if (!isNonCatBreedId(curId)) {
        const activeCat = catList.find((c) => c.id === curId) ?? catList[0];
        const curEntry = resolveCatNameTagEntry(
          curId,
          settings.catNameTags,
          activeCat?.name,
          activeCat?.builtin !== false,
        );
        void applySettingsPatch({
          catNameTags: {
            ...(settings.catNameTags ?? {}),
            [curId]: { ...curEntry, material: tagMatAttr },
          },
        });
      }
      return;
    }

    const pointer = target.dataset.pointer;
    if (pointer === 'mouse' || pointer === 'trackpad') {
      void applySettingsPatch({ trackpadEnabled: pointer === 'trackpad' });
      return;
    }

    const finish = target.dataset.finish;
    if (finish === 'black' || finish === 'white') {
      void applySettingsPatch({ whiteKeyboard: finish === 'white' });
      return;
    }

    const kbLayoutAttr = target.dataset.kblayout;
    if (isKeyboardLayoutId(kbLayoutAttr)) {
      void applySettingsPatch({ keyboardLayout: kbLayoutAttr });
      closeContextMenu();
      return;
    }

    const kbOrientAttr = target.dataset.kborient;
    if (kbOrientAttr === 'cat' || kbOrientAttr === 'viewer') {
      void applySettingsPatch({ keyboardOrientation: kbOrientAttr });
      closeContextMenu();
      return;
    }

    const tailModeAttr = target.dataset.tailmode;
    if (
      tailModeAttr === 'smart' ||
      tailModeAttr === 'custom' ||
      tailModeAttr === 'edge' ||
      tailModeAttr === 'off'
    ) {
      void applySettingsPatch({ tailKeyMode: tailModeAttr });
      return;
    }

    const breedAttr = target.dataset.breed;
    if (breedAttr) {
      if (nameTagDebounceTimer !== null) {
        window.clearTimeout(nameTagDebounceTimer);
        nameTagDebounceTimer = null;
      }
      nameTagComposing = false;
      void applySettingsPatch({ catBreed: breedAttr });
      closeContextMenu();
      return;
    }

    const scaleAttr = target.dataset.scale;
    if (scaleAttr) {
      void applySettingsPatch({ scale: Number(scaleAttr) });
      closeContextMenu();
      return;
    }

    switch (target.dataset.action) {
      case 'feed-treat':
        closeContextMenu();
        startTreatModeDesktop(settings.treatFlavor);
        break;
      case 'toggle-privacy':
        void applySettingsPatch({ privacyPasswordGuard: !(settings.privacyPasswordGuard !== false) });
        break;
      case 'toggle-bubbles':
        void applySettingsPatch({ showKeyBubbles: !settings.showKeyBubbles });
        break;
      case 'toggle-lock':
        void applySettingsPatch({ clickThroughLocked: !settings.clickThroughLocked });
        closeContextMenu();
        break;
      case 'toggle-sound':
        void applySettingsPatch({ soundEnabled: !settings.soundEnabled });
        break;
      case 'toggle-idle-purr':
        void applySettingsPatch({ idlePurrEnabled: !settings.idlePurrEnabled });
        break;
      case 'toggle-typing-sound':
        void applySettingsPatch({ typingSoundEnabled: !settings.typingSoundEnabled });
        break;
      case 'toggle-switch-animation':
        void applySettingsPatch({ laoWuHandover: settings.laoWuHandover === false });
        break;
      case 'toggle-mute': {
        const curVol = normalizeVolume(settings.soundVolume);
        const currentlyMuted = Boolean(settings.soundMuted) || curVol <= 0.001;
        if (currentlyMuted) {
          const nextVol = curVol <= 0.001 ? 0.5 : curVol;
          void applySettingsPatch({ soundMuted: false, soundVolume: nextVol });
        } else {
          void applySettingsPatch({ soundMuted: true });
        }
        break;
      }
      case 'toggle-top':
        void applySettingsPatch({ alwaysOnTop: !settings.alwaysOnTop });
        break;
      case 'toggle-yield-fullscreen':
        void applySettingsPatch({ yieldOnFullscreen: !settings.yieldOnFullscreen });
        break;
      case 'toggle-autostart':
        void invoke<AppSettings>('set_autostart_mode', {
          autostart: !settings.autostart,
          autostartAdmin: false,
        })
          .then((saved) => {
            settings = { ...settings, ...saved };
            syncMenuUI();
          })
          .catch(() => {
            syncMenuUI();
          });
        break;
      case 'toggle-autostart-admin':
        if (adminStatus.supported) {
          void invoke<AppSettings>('set_autostart_mode', {
            autostart: true,
            autostartAdmin: !(settings.autostart && settings.autostartAdmin),
          })
            .then((saved) => {
              settings = { ...settings, ...saved };
              syncMenuUI();
            })
            .catch(() => {
              syncMenuUI();
            });
        }
        break;
      case 'toggle-mcp':
        void applySettingsPatch({ mcpEnabled: !settings.mcpEnabled });
        break;
      case 'copy-mcp':
        void copyMcpConfig();
        break;
      case 'copy-hooks':
        void copyAgentHooksConfig();
        break;
      case 'restart-admin':
        if (adminStatus.supported && !adminStatus.elevated) {
          closeContextMenu();
          void invoke('restart_as_admin').catch(() => {});
        }
        break;
      case 'desktop-shortcut':
        void createDesktopShortcut();
        break;
      case 'check-update':
        void triggerManualUpdateCheck();
        break;
      case 'open-tail-picker':
        void openTailPicker();
        break;
      case 'reset-pos':
        void invoke('reset_position');
        closeContextMenu();
        break;
      case 'quit':
        void invoke('quit_app');
        break;
    }
  });
  };

  // On Windows 7/8 (where Microsoft WebView2 does not support DirectComposition alpha),
  // stream the live 2D Canvas RGBA pixels via zero-copy binary IPC to a native Win32
  // UpdateLayeredWindow(ULW_ALPHA) presenter window for true 256-level per-pixel anti-aliased
  // transparency (zero white box, zero jagged edges) on both Aero and Win7 Basic desktops.
  try {
    const useWin7Ulw = await invoke<boolean>('is_win7_ulw_mode');
    if (useWin7Ulw) {
      isWin7Ulw = true;
      applyPetOpacity(settings.opacity);
      activateRenderEngine();
      document.documentElement.classList.add('win7-ulw-mode');
      const petCtx = canvas.getContext('2d');
      let win7Visible = true;
      let frameBusy = false;
      let lastPresentMs = 0;
      let lastFrameKey = '';
      let lastOverlayKey = '';

      const syncWin7Overlay = (focusMenu = false) => {
        const dpr = Math.max(window.devicePixelRatio || 1, 1);
        const physW = Math.max(1, Math.round(window.innerWidth * dpr));
        const physH = Math.max(1, Math.round(window.innerHeight * dpr));
        const rects: number[] = [];

        const pushElementOverlayRect = (el: HTMLElement, fallbackLogicalRadius: number) => {
          const r = el.getBoundingClientRect();
          if (r.width <= 2 || r.height <= 2) return;
          const left = Math.max(0, Math.floor(r.left * dpr));
          const top = Math.max(0, Math.floor(r.top * dpr));
          const right = Math.min(physW, Math.ceil(r.right * dpr));
          const bot = Math.min(physH, Math.ceil(r.bottom * dpr));
          if (right <= left || bot <= top) return;
          const cssRad = parseFloat(window.getComputedStyle(el).borderTopLeftRadius);
          const logicalRad = Number.isFinite(cssRad) && cssRad > 0 ? cssRad : fallbackLogicalRadius;
          const halfMin = Math.max(1, Math.round(Math.min(right - left, bot - top) / 2));
          const radPx =
            logicalRad >= 200
              ? Math.max(8, halfMin)
              : Math.min(halfMin, Math.round(logicalRad * dpr));
          rects.push(left, top, right, bot, radPx);
        };

        if (menuEl && !menuEl.classList.contains('hidden')) {
          pushElementOverlayRect(menuEl, 12);
        }
        if (tailPickerBarEl && !tailPickerBarEl.classList.contains('hidden')) {
          const toolbar = tailPickerBarEl.getBoundingClientRect();
          const closeButton = btnTailCancelEl.getBoundingClientRect();
          const pickerRegions = [
            { rect: toolbar, radius: 13 },
            { rect: closeButton, radius: closeButton.width / 2 },
          ];
          for (const { rect, radius } of pickerRegions) {
            if (rect.width <= 2 || rect.height <= 2) continue;
            rects.push(
              Math.max(0, Math.floor(rect.left * dpr)),
              Math.max(0, Math.floor(rect.top * dpr)),
              Math.min(physW, Math.ceil(rect.right * dpr)),
              Math.min(physH, Math.ceil(rect.bottom * dpr)),
              Math.round(radius * dpr),
            );
          }
        }
        if (updateToastEl && !updateToastEl.classList.contains('hidden')) {
          const isCard = updateToastEl.classList.contains('has-notes');
          pushElementOverlayRect(updateToastEl, isCard ? 14 : 999);
        }
        if (agentBubbleEl && !agentBubbleEl.classList.contains('hidden')) {
          const pills = agentBubbleEl.querySelectorAll<HTMLElement>('.agent-bubble');
          for (const pill of Array.from(pills)) {
            if (pill.classList.contains('hidden') || pill.classList.contains('leaving')) continue;
            pushElementOverlayRect(pill, pill.dataset.hasMeta === '1' ? 14 : 999);
          }
        }
        if (santaHatBubbleEl && !santaHatBubbleEl.classList.contains('hidden')) {
          pushElementOverlayRect(santaHatBubbleEl, 14);
        }
        if (treatHudPillEl && !treatHudPillEl.classList.contains('hidden')) {
          pushElementOverlayRect(treatHudPillEl, 999);
        }
        if (fishingTopBarEl && !fishingTopBarEl.classList.contains('hidden')) {
          const inner = fishingTopBarEl.querySelector<HTMLElement>('.kc-fish-topbar-inner');
          pushElementOverlayRect(inner || fishingTopBarEl, 999);
          const testMenu = fishingTopBarEl.querySelector<HTMLElement>('.kc-fish-test-menu');
          if (testMenu && !testMenu.classList.contains('hidden')) {
            pushElementOverlayRect(testMenu, 12);
          }
        }
        if (fishingCrownChoiceEl && !fishingCrownChoiceEl.classList.contains('hidden')) {
          const inner = fishingCrownChoiceEl.querySelector<HTMLElement>('.kc-crown-choice-inner');
          pushElementOverlayRect(inner || fishingCrownChoiceEl, 12);
        }

        const key = rects.join(',');
        if (!focusMenu && key === lastOverlayKey) return;
        lastOverlayKey = key;
        void invoke('win7_sync_overlay', { rects, focusMenu });
      };
      syncWin7OverlayFn = syncWin7Overlay;
      updateToastEl?.addEventListener('animationend', () => syncWin7Overlay(false));
      agentBubbleEl?.addEventListener('animationend', () => syncWin7Overlay(false));
      santaHatBubbleEl?.addEventListener('animationend', () => syncWin7Overlay(false));
      window.addEventListener('resize', () => {
        requestAnimationFrame(() => syncWin7Overlay(false));
      });

      await listen<{ x: number; y: number }>('kuro-win7-contextmenu', (ev) => {
        if (treatModeActive) {
          cleanupTreatModeDesktop(true);
          return;
        }
        openContextMenu(ev.payload.x, ev.payload.y);
      });
      await listen('kuro-win7-close-menu', () => {
        closeContextMenu();
      });
      await listen<boolean>('kuro-win7-visibility', (ev) => {
        win7Visible = Boolean(ev.payload);
        if (win7Visible) {
          lastFrameKey = '';
        }
      });
      await listen<{
        kind: 'down' | 'move' | 'up' | 'cancel' | 'wheel';
        x: number;
        y: number;
        delta?: number | null;
        altKey?: boolean;
      }>('kuro-win7-fishing-pointer', (ev) => {
        if (!fishingSnapshot.active || !fishingHudCanvasEl || fishingHudCanvasEl.classList.contains('hidden')) {
          return;
        }
        const { kind, x, y, delta, altKey } = ev.payload;
        if (kind === 'wheel') {
          const wheelEv = new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            deltaY: -(typeof delta === 'number' ? delta : 0),
          });
          fishingHudCanvasEl.dispatchEvent(wheelEv);
          return;
        }
        const typeMap = {
          down: 'pointerdown',
          move: 'pointermove',
          up: 'pointerup',
          cancel: 'pointercancel',
        } as const;
        const ptrEv = new PointerEvent(typeMap[kind], {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
          button: 0,
          buttons: kind === 'down' || kind === 'move' ? 1 : 0,
          clientX: x,
          clientY: y,
          altKey: Boolean(altKey),
        });
        if (kind === 'down') {
          fishingHudCanvasEl.dispatchEvent(ptrEv);
        } else {
          window.dispatchEvent(ptrEv);
        }
      });
      await listen<{
        kind: 'down' | 'move' | 'up' | 'cancel';
        x: number;
        y: number;
      }>('kuro-win7-treat-pointer', (ev) => {
        if (!treatModeActive) return;
        const { kind, x, y } = ev.payload;
        if (kind === 'down') {
          closeContextMenu();
          treatPointerDown = true;
          lastTreatDomMoveAt = performance.now();
          lastTreatClientX = x;
          lastTreatClientY = y;
          getActiveTreatEngine()?.setTreatPointer(x, y, true);
        } else if (kind === 'move') {
          lastTreatDomMoveAt = performance.now();
          lastTreatClientX = x;
          lastTreatClientY = y;
          getActiveTreatEngine()?.setTreatPointer(x, y, treatPointerDown);
        } else if (kind === 'up' || kind === 'cancel') {
          if (!treatPointerDown) return;
          treatPointerDown = false;
          const cx = kind === 'up' ? x : lastTreatClientX;
          const cy = kind === 'up' ? y : lastTreatClientY;
          lastTreatDomMoveAt = performance.now();
          lastTreatClientX = cx;
          lastTreatClientY = cy;
          getActiveTreatEngine()?.setTreatPointer(cx, cy, false);
        }
      });

      let win7CompositeCanvas: HTMLCanvasElement | null = null;
      let win7CompositeCtx: CanvasRenderingContext2D | null = null;

      const presentWin7Frame = () => {
        if (!win7Visible || frameBusy || !petCtx) return;
        const now = performance.now();
        if (now - lastPresentMs < 28) return;
        const w = canvas.width;
        const h = canvas.height;
        if (w < 8 || h < 8) return;

        const hudVisible = Boolean(
          fishingSnapshot.active &&
            fishingHudCanvasEl &&
            !fishingHudCanvasEl.classList.contains('hidden') &&
            fishingHudCanvasEl.width > 0 &&
            fishingHudCanvasEl.height > 0,
        );
        const needTreatHitBackdrop = treatModeActive;
        let sourceCtx: CanvasRenderingContext2D = petCtx;
        if ((hudVisible && fishingHudCanvasEl) || needTreatHitBackdrop) {
          if (!win7CompositeCanvas) {
            win7CompositeCanvas = document.createElement('canvas');
            win7CompositeCtx = win7CompositeCanvas.getContext('2d', {
              willReadFrequently: true,
            });
          }
          if (win7CompositeCanvas && win7CompositeCtx) {
            if (win7CompositeCanvas.width !== w || win7CompositeCanvas.height !== h) {
              win7CompositeCanvas.width = w;
              win7CompositeCanvas.height = h;
            }
            win7CompositeCtx.clearRect(0, 0, w, h);
            if (needTreatHitBackdrop) {
              // Win32 UpdateLayeredWindow passes clicks through alpha == 0 pixels.
              // Keep a visually invisible alpha (~2/255) hit-catch layer during treat feeding
              // so squeezing next to the cat's mouth always hits ulw_hwnd on Win7.
              win7CompositeCtx.fillStyle = 'rgba(0, 0, 0, 0.008)';
              win7CompositeCtx.fillRect(0, 0, w, h);
            }
            win7CompositeCtx.drawImage(canvas, 0, 0, w, h);
            if (hudVisible && fishingHudCanvasEl) {
              win7CompositeCtx.drawImage(fishingHudCanvasEl, 0, 0, w, h);
            }
            sourceCtx = win7CompositeCtx;
          }
        } else if (win7CompositeCanvas && (win7CompositeCanvas.width > 1 || win7CompositeCanvas.height > 1)) {
          win7CompositeCanvas.width = 1;
          win7CompositeCanvas.height = 1;
        }

        const imgData = sourceCtx.getImageData(0, 0, w, h);
        const u32 = new Uint32Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          imgData.data.byteLength >>> 2,
        );
        let hash = 2166136261 >>> 0;
        hash = Math.imul(hash ^ w, 16777619) >>> 0;
        hash = Math.imul(hash ^ h, 16777619) >>> 0;
        for (let i = 0; i < u32.length; i++) {
          hash = Math.imul(hash ^ u32[i], 16777619) >>> 0;
        }
        const key = `${w}x${h}:${hash}`;
        if (key === lastFrameKey) return;

        lastFrameKey = key;
        lastPresentMs = now;
        frameBusy = true;
        const payload = new Uint8Array(
          imgData.data.buffer,
          imgData.data.byteOffset,
          imgData.data.byteLength,
        );
        void invoke('win7_present_frame', payload, {
          headers: { 'x-w': String(w), 'x-h': String(h) },
        }).finally(() => {
          frameBusy = false;
        });
      };

      win7AfterRenderHook = presentWin7Frame;
      if (engine) {
        attachEngine2DAfterRender(engine);
      }
      // Kick initial presentation immediately & keep overlay bounds in sync if toast/menu resizes
      setTimeout(presentWin7Frame, 30);
      setInterval(() => syncWin7Overlay(false), 200);
    }
  } catch {
    // Non-Win7 or unsupported: keep native transparency untouched
  }

  // Issue #41 safety reminder: when click-through lock was persisted across restarts,
  // briefly show a one-click [解锁] toast so users can never feel trapped (even at 20%-36% scale).
  if (
    settings.clickThroughLocked &&
    !(settings.obsEnabled && settings.obsHidePet) &&
    !(settings.liveCaptureEnabled && settings.liveHidePet)
  ) {
    showUpdateToast(formatLockedToastText(true), {
      showUnlock: true,
      autoHideMs: 5200,
      kind: 'transient',
    });
  }

  // If the background updater already discovered a release before the webview finished loading, show it.
  try {
    const cachedUpd = await invoke<UpdateInfo | null>('get_cached_update_info');
    if (cachedUpd?.hasUpdate) {
      latestUpdateInfo = cachedUpd;
      setUpdateHint(`⬆ v${cachedUpd.latestVersion}`, 'ready');
      if (updateToastEl.classList.contains('hidden')) {
        showPendingUpdateToast();
      }
    }
  } catch {
    // Ignore if command unavailable
  }
}

void bootstrap();
