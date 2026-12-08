import './style.css';
import { syncDeskOptions } from './deskOptions';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { DEFAULT_TAIL_KEY_IDS, type KeyboardOrientation, type TailKeyMode } from './tailKeyTypes';
import { DEFAULT_BUILTIN_CATS, isNonCatBreedId, type CatSkinConfig } from './catSkins';
import {
  getImportedSkinIds,
  getPinnedFirstSkinIds,
  initInlineWardrobe,
  isInlineTextInputFocused,
  setInlineWardrobeState,
  syncInlineWardrobe,
} from './menuInlineWardrobe';
import type { WardrobeState } from './wardrobeTypes';
import {
  isNameTagMaterial,
  resolveCatNameTagEntry,
  sanitizeTagName,
  type CatNameTagEntry,
  type CatNameTagMap,
} from './catNameTag';
import type { TreatFlavor } from './treatTypes';
import {
  DEFAULT_FISHING_SNAPSHOT,
  FISHING_UNLIMITED_CASTS_TEST,
  KEYS_PER_FISHING_CAST,
  isFishingUnlimitedCasts,
  normalizeFishingRuleMode,
  normalizeFishingSceneId,
  normalizeFishingTreatFlavor,
  type FishingMenuCommand,
  type FishingRuleMode,
  type FishingSnapshot,
  type FishingTreatFlavor,
} from './fishingTypes';
import {
  KNITTING_STORAGE_KEY,
  KNITTING_TARGET_SECONDS,
  loadKnittingPersisted,
  mergeKnittingPersisted,
  saveKnittingPersisted,
  type KnittingPersistedState,
} from './knittingState';
import { isKeyboardLayoutId, normalizeKeyboardLayout, type KeyboardLayoutId } from './keyboardLayout';
import { normalizeObsEyeAnchor, type ObsEyeAnchor } from './obsEyeAnchor';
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

interface AppSettings {
  x: number | null;
  y: number | null;
  displayId?: string | null;
  windowsDisplayId?: string | null;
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
  obsEnabled: boolean;
  obsPort: number;
  obsHidePet: boolean;
  obsEyeAnchor?: ObsEyeAnchor;
  liveCaptureEnabled?: boolean;
  liveChromaColor?: 'blue' | 'green' | 'magenta';
  liveHidePet?: boolean;
  renderMode?: '2d' | '3d';
  collarColor?: 'none' | 'red' | 'blue' | 'pink' | 'green';
  catNameTags?: CatNameTagMap;
  headphoneMode?: 'auto' | 'on' | 'off';
  tabletMode?: 'auto' | 'mouse' | 'tablet';
  gamepadMode?: 'auto' | 'off' | 'on';
  eyeGazeMode?: 'screen' | 'window';
  hoverFadeMode?: 'off' | 'ctrl' | 'locked';
  fpsCap?: number;
  language?: string;
  treatFlavor?: TreatFlavor;
  treatFedCount?: number;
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
  stage: 'checking' | 'available' | 'up_to_date' | 'downloading' | 'verifying' | 'installing' | 'error';
  message: string;
  info?: UpdateInfo | null;
}

interface AdminStatus {
  supported: boolean;
  elevated: boolean;
  macInputDiag?: boolean;
  linuxWaylandInputHint?: boolean;
}

interface PetRuntimeStatus {
  visible: boolean;
  pausedGuard: boolean;
}

interface DisplayOption {
  id: string;
  name: string;
  index: number;
  primary: boolean;
}

interface DisplaySelectorState {
  supported: boolean;
  selectedId: string | null;
  displays: DisplayOption[];
}

type MenuTabId = 'appearance' | 'interact' | 'system';
type InteractSectionId =
  | 'style'
  | 'fishing'
  | 'treat'
  | 'keyboard'
  | 'peripherals'
  | 'emotions'
  | 'audio'
  | 'companion'
  | 'startup';

const BREED_COLLAPSED_STORAGE_KEY = 'kurocat_breed_collapsed';
const INTERACT_COLLAPSED_STORAGE_KEY = 'kurocat_interact_collapsed_v4';

const DEFAULT_INTERACT_COLLAPSED: Record<InteractSectionId, boolean> = {
  style: false,
  fishing: true,
  treat: true,
  keyboard: true,
  peripherals: true,
  emotions: true,
  audio: true,
  companion: true,
  startup: true,
};

function loadBreedCollapsed(): boolean {
  try {
    return window.localStorage.getItem(BREED_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveBreedCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(BREED_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function loadInteractCollapsed(): Record<InteractSectionId, boolean> {
  const out: Record<InteractSectionId, boolean> = { ...DEFAULT_INTERACT_COLLAPSED };
  try {
    const raw = window.localStorage.getItem(INTERACT_COLLAPSED_STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as Partial<Record<InteractSectionId, unknown>>;
    (Object.keys(out) as InteractSectionId[]).forEach((k) => {
      if (typeof parsed[k] === 'boolean') {
        out[k] = parsed[k] as boolean;
      }
    });
  } catch {
    // ignore storage errors
  }
  return out;
}

function saveInteractCollapsed(state: Record<InteractSectionId, boolean>): void {
  try {
    window.localStorage.setItem(INTERACT_COLLAPSED_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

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
  autostart: true,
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
  obsEnabled: false,
  obsPort: 27421,
  obsHidePet: false,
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
  treatFlavor: 'chicken',
  treatFedCount: 0,
};

function cloneDefaultFishingSnapshot(): FishingSnapshot {
  return {
    ...DEFAULT_FISHING_SNAPSHOT,
    ingredients: { ...DEFAULT_FISHING_SNAPSHOT.ingredients },
    treatBag: { ...DEFAULT_FISHING_SNAPSHOT.treatBag },
    dexCounts: { ...DEFAULT_FISHING_SNAPSHOT.dexCounts },
  };
}

let inTauriMode = true;
let fishingState: FishingSnapshot = cloneDefaultFishingSnapshot();

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];
let resolvedBackendLocale: string | null = null;
let sliderDragging = false;
let opacitySliderDragging = false;
let volumeSliderDragging = false;
let currentAppVersion = '5.2.0';
let cachedUpdateInfo: UpdateInfo | null = null;
let updateBusy = false;
let activeTab: MenuTabId = 'appearance';
let breedCollapsed = loadBreedCollapsed();
let interactCollapsed: Record<InteractSectionId, boolean> = loadInteractCollapsed();
let shouldScrollActiveBreed = true;
let settingsPatchSeq = 0;
let padUnavailable = false;
let adminStatus: AdminStatus = { supported: false, elevated: false, macInputDiag: false };
let petRuntimeStatus: PetRuntimeStatus = { visible: true, pausedGuard: false };
let displaySelectorState: DisplaySelectorState = {
  supported: false,
  selectedId: null,
  displays: [],
};
let pauseHotkeyStatus: 'active' | 'conflict' | 'disabled' = 'active';
let isWin7UlwMode = false;
let recordingPauseHotkey = false;
let nameTagComposing = false;
let nameTagDebounceTimer: number | null = null;
let lastSyncedTagBreed = '';

const menuEl = document.getElementById('context-menu') as HTMLDivElement;
const tabBodyEl = document.getElementById('menu-tab-body') as HTMLDivElement | null;
const breedCardEl = document.getElementById('breed-card') as HTMLElement | null;
const btnBreedCollapseEl = document.getElementById('btn-breed-collapse') as HTMLButtonElement | null;
const breedActivePreviewEl = document.getElementById('breed-active-preview') as HTMLSpanElement | null;
const breedPillsEl = document.getElementById('breed-pills') as HTMLDivElement;
const breedCountEl = document.getElementById('breed-count') as HTMLSpanElement | null;
const scaleSliderEl = document.getElementById('scale-slider') as HTMLInputElement;
const scaleValueEl = document.getElementById('scale-value') as HTMLButtonElement;
const opacitySliderEl = document.getElementById('opacity-slider') as HTMLInputElement | null;
const opacityValueEl = document.getElementById('opacity-value') as HTMLButtonElement | null;
const volumeSliderEl = document.getElementById('volume-slider') as HTMLInputElement | null;
const volumeValueEl = document.getElementById('volume-value') as HTMLButtonElement | null;
const btnVolumeMuteEl = document.getElementById('btn-volume-mute') as HTMLButtonElement | null;
const btnHeaderMuteEl = document.getElementById('btn-header-mute') as HTMLButtonElement | null;
const tailModeBadgeEl = document.getElementById('tail-mode-badge') as HTMLSpanElement;
const tailKeysCountEl = document.getElementById('tail-keys-count') as HTMLSpanElement;
const kbSummaryPillEl = document.getElementById('kb-summary-pill') as HTMLSpanElement | null;
const peripheralsSummaryPillEl = document.getElementById('peripherals-summary-pill') as HTMLSpanElement | null;
const emotionsSummaryPillEl = document.getElementById('emotions-summary-pill') as HTMLSpanElement | null;
const treatFedBadgeEl = document.getElementById('treat-fed-badge') as HTMLSpanElement | null;
const btnOpenTailPickerEl = document.getElementById('btn-open-tail-picker') as HTMLButtonElement | null;
const langSelectEl = document.getElementById('lang-select') as HTMLSelectElement | null;
const petStatusBannerEl = document.getElementById('pet-status-banner') as HTMLDivElement | null;
const petStatusTextEl = document.getElementById('pet-status-text') as HTMLSpanElement | null;
const btnPetStatusRestoreEl = document.getElementById('btn-pet-status-restore') as HTMLButtonElement | null;
const displaySelectRowEl = document.getElementById('display-select-row') as HTMLDivElement | null;
const displaySelectEl = document.getElementById('display-select') as HTMLSelectElement | null;
const btnHeaderAdminEl = document.getElementById('btn-header-admin') as HTMLButtonElement | null;
const btnFooterAdminEl = document.getElementById('btn-footer-admin') as HTMLButtonElement | null;
const footerAdminLabelEl = document.getElementById('footer-admin-label') as HTMLSpanElement | null;
const sysAdminBannerEl = document.getElementById('sys-admin-banner') as HTMLDivElement | null;
const btnRestartAdminEl = document.getElementById('btn-restart-admin') as HTMLButtonElement | null;
const adminRestartLabelEl = document.getElementById('admin-restart-label') as HTMLSpanElement | null;
const swAutostartEl = document.getElementById('sw-autostart') as HTMLButtonElement | null;
const autostartAdminWrapEl = document.getElementById('autostart-admin-wrap') as HTMLDivElement | null;
const swAutostartAdminEl = document.getElementById('sw-autostart-admin') as HTMLButtonElement | null;
const btnMacInputDiagEl = document.getElementById('btn-mac-input-diag') as HTMLButtonElement | null;
const macInputDiagLabelEl = document.getElementById('mac-input-diag-label') as HTMLSpanElement | null;
const btnHeaderLockEl = document.getElementById('btn-header-lock') as HTMLButtonElement | null;
const mcpCardBodyEl = document.getElementById('mcp-card-body') as HTMLDivElement | null;
const obsCardBodyEl = document.getElementById('obs-card-body') as HTMLDivElement | null;
const obsPortPillEl = document.getElementById('obs-port-pill') as HTMLSpanElement | null;
const liveCardBodyEl = document.getElementById('live-card-body') as HTMLDivElement | null;
const btnCheckUpdateEl = document.getElementById('btn-check-update') as HTMLButtonElement | null;
const btnUpdateChangelogEl = document.getElementById('btn-update-changelog') as HTMLButtonElement | null;
const lockKbdEl = document.getElementById('lock-kbd') as HTMLElement | null;
const emotionHotkeysKbdEl = document.getElementById('emotion-hotkeys-kbd') as HTMLElement | null;
const btnPauseHotkeyEl = document.getElementById('btn-pause-hotkey') as HTMLButtonElement | null;
const btnPauseHotkeyClearEl = document.getElementById('btn-pause-hotkey-clear') as HTMLButtonElement | null;
const pauseHotkeyHintEl = document.getElementById('pause-hotkey-hint') as HTMLDivElement | null;
const nameTagSwitch = document.querySelector<HTMLInputElement>('#nametag-enabled');
const nameTagRowEl = document.getElementById('nametag-row') as HTMLDivElement | null;
const nameTagInputEl = document.getElementById('nametag-input') as HTMLInputElement | null;
const nameTagClearBtnEl = document.getElementById('nametag-clear-btn') as HTMLButtonElement | null;
const nameTagMatRowEl = document.getElementById('nametag-mat-row') as HTMLDivElement | null;

const tabFishingLiveDotEl = document.getElementById('tab-fishing-live-dot') as HTMLSpanElement | null;
const crownRowLabelEl = document.getElementById('crown-row-label') as HTMLSpanElement | null;
const crownRowEl = document.getElementById('crown-row') as HTMLDivElement | null;
const crownLockBadgeEl = document.getElementById('crown-lock-badge') as HTMLSpanElement | null;
const swWearCrownEl = document.getElementById('sw-wear-crown') as HTMLButtonElement | null;
const santaHatRowEl = document.getElementById('santa-hat-row') as HTMLDivElement | null;
const santaHatRowLabelEl = document.getElementById('santa-hat-row-label') as HTMLSpanElement | null;
const swWearSantaHatEl = document.getElementById('sw-wear-santa-hat') as HTMLButtonElement | null;

let knittingState: KnittingPersistedState = loadKnittingPersisted();
const knittingChannel: BroadcastChannel | null =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('kurocat-knitting-v1') : null;

function refreshKnittingStateFromStorage(): void {
  knittingState = mergeKnittingPersisted(knittingState, loadKnittingPersisted());
  syncSantaHatUI();
  syncInteractCollapseUI();
}

if (knittingChannel) {
  knittingChannel.onmessage = (ev) => {
    const msg = ev.data as { type?: string; state?: unknown } | null;
    if (msg?.type === 'set-state' && msg.state) {
      knittingState = mergeKnittingPersisted(knittingState, msg.state);
      syncSantaHatUI();
      syncInteractCollapseUI();
    }
  };
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key === KNITTING_STORAGE_KEY) {
      refreshKnittingStateFromStorage();
    }
  });
  window.addEventListener('focus', () => {
    refreshKnittingStateFromStorage();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      refreshKnittingStateFromStorage();
    }
  });
}

function broadcastKnittingState(state: KnittingPersistedState): void {
  const merged = mergeKnittingPersisted(loadKnittingPersisted(), state);
  knittingState = merged;
  saveKnittingPersisted(merged);
  try {
    knittingChannel?.postMessage({ type: 'set-state', state: merged });
  } catch {
    // ignore closed channel
  }
}

function syncSantaHatUI(): void {
  const unlocked = Boolean(knittingState.santaHatUnlocked);
  const isNaiwa = settings.catBreed === 'naiwa';
  // Keep the handmade Santa Hat completely hidden (surprise!) until the cat finishes knitting it.
  const label = t('menu.santa_hat_label');
  if (santaHatRowLabelEl) santaHatRowLabelEl.textContent = label;
  if (swWearSantaHatEl) swWearSantaHatEl.setAttribute('aria-label', label);

  if (santaHatRowEl) {
    santaHatRowEl.classList.toggle('hidden', !unlocked);
    santaHatRowEl.title = unlocked ? t('knitting.unlock_bubble') : '';
  }
  if (swWearSantaHatEl) {
    setToggleSwitch('sw-wear-santa-hat', Boolean(unlocked && knittingState.wearSantaHat));
  }
  if (isNaiwa) {
    document.getElementById('style-card')?.classList.toggle('hidden', !fishingState.crownUnlocked && !unlocked);
  }
}
const goldRodFishingRowEl = document.getElementById('gold-rod-fishing-row') as HTMLDivElement | null;
const goldRodFishingLabelEl = document.getElementById('gold-rod-fishing-label') as HTMLSpanElement | null;
const swUseGoldRodFishingEl = document.getElementById('sw-use-gold-rod-fishing') as HTMLButtonElement | null;
const dafeiyuFishingNoteEl = document.getElementById('dafeiyu-fishing-note') as HTMLDivElement | null;
const fishingCardEl = document.getElementById('fishing-card') as HTMLElement | null;
const fishingCardTitleEl = document.getElementById('fishing-card-title') as HTMLSpanElement | null;
const fishingCastsBadgeEl = document.getElementById('fishing-casts-badge') as HTMLSpanElement | null;
const fishRuleLabelEl = document.getElementById('fish-rule-label') as HTMLSpanElement | null;
const btnFishRuleCasualEl = document.getElementById('btn-fishrule-casual') as HTMLButtonElement | null;
const btnFishRuleFocusEl = document.getElementById('btn-fishrule-focus') as HTMLButtonElement | null;
const fishingModeHintEl = document.getElementById('fishing-mode-hint') as HTMLDivElement | null;
const fishingProgressBoxEl = document.getElementById('fishing-progress-box') as HTMLDivElement | null;
const menuTypingFillEl = document.getElementById('menu-typing-fill') as HTMLDivElement | null;
const menuTypingTextEl = document.getElementById('menu-typing-text') as HTMLSpanElement | null;
const menuTypingPrivacyEl = document.getElementById('menu-typing-privacy') as HTMLSpanElement | null;
const btnToggleFishingEl = document.getElementById('btn-toggle-fishing') as HTMLButtonElement | null;
const btnToggleFishingLabelEl = document.getElementById('btn-toggle-fishing-label') as HTMLSpanElement | null;
const fishReelLabelEl = document.getElementById('fish-reel-label') as HTMLSpanElement | null;
const btnFishReelBarEl = document.getElementById('btn-fishreel-bar') as HTMLButtonElement | null;
const btnFishReelWheelEl = document.getElementById('btn-fishreel-wheel') as HTMLButtonElement | null;
const fishPlayLabelEl = document.getElementById('fish-play-label') as HTMLSpanElement | null;
const btnFishPlayCompanionEl = document.getElementById('btn-fishplay-companion') as HTMLButtonElement | null;
const btnFishPlayManualEl = document.getElementById('btn-fishplay-manual') as HTMLButtonElement | null;
const dexPillDrumstickEl = document.getElementById('dex-pill-drumstick') as HTMLSpanElement | null;
const dexPillSalmonEl = document.getElementById('dex-pill-salmon') as HTMLSpanElement | null;
const dexPillLobsterEl = document.getElementById('dex-pill-lobster') as HTMLSpanElement | null;
const fishDexStripEl = document.getElementById('menu-fish-dex-strip') as HTMLDivElement | null;
const dexPillCrownEl = document.getElementById('dex-pill-crown') as HTMLSpanElement | null;
const treatCardTitleEl = document.getElementById('treat-card-title') as HTMLSpanElement | null;
const treatLabelLobsterEl = document.getElementById('treat-label-lobster') as HTMLSpanElement | null;
const treatMetaChickenEl = document.getElementById('treat-meta-chicken') as HTMLSpanElement | null;
const treatMetaSalmonEl = document.getElementById('treat-meta-salmon') as HTMLSpanElement | null;
const treatMetaLobsterEl = document.getElementById('treat-meta-lobster') as HTMLSpanElement | null;
const btnFeedTreatEl = document.getElementById('btn-feed-treat') as HTMLButtonElement | null;
const btnFeedTreatLabelEl = document.getElementById('btn-feed-treat-label') as HTMLSpanElement | null;
const wardrobeCurrentCharEl = document.getElementById('wardrobe-current-char') as HTMLDivElement | null;
const tileModeFishingEl = document.getElementById('tile-mode-fishing') as HTMLDivElement | null;
const btnTileFishingEl = document.getElementById('btn-tile-fishing') as HTMLButtonElement | null;
const tileFishingTitleEl = document.getElementById('tile-fishing-title') as HTMLSpanElement | null;
const tileFishingSubEl = document.getElementById('tile-fishing-sub') as HTMLSpanElement | null;
const tileModeTreatEl = document.getElementById('tile-mode-treat') as HTMLDivElement | null;
const btnTileTreatEl = document.getElementById('btn-tile-treat') as HTMLButtonElement | null;
const tileTreatSubEl = document.getElementById('tile-treat-sub') as HTMLSpanElement | null;
const treatSummaryPillEl = document.getElementById('treat-summary-pill') as HTMLSpanElement | null;
const styleSummaryPillEl = document.getElementById('style-summary-pill') as HTMLSpanElement | null;
const audioCardTitleEl = document.getElementById('audio-card-title') as HTMLSpanElement | null;
const audioSummaryPillEl = document.getElementById('audio-summary-pill') as HTMLSpanElement | null;
const companionCardTitleEl = document.getElementById('companion-card-title') as HTMLSpanElement | null;
const companionSummaryPillEl = document.getElementById('companion-summary-pill') as HTMLSpanElement | null;
const sysDisplayTitleEl = document.getElementById('sys-display-title') as HTMLSpanElement | null;
const sysStartupTitleEl = document.getElementById('sys-startup-title') as HTMLSpanElement | null;
const startupSummaryPillEl = document.getElementById('startup-summary-pill') as HTMLSpanElement | null;

const STANDALONE_HOTKEY_CODES = new Set([
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'Pause', 'ScrollLock',
]);

function normalizeKeyboardEventToPauseHotkey(e: KeyboardEvent): string | null {
  const code = e.code || '';
  if (
    !code ||
    code.startsWith('Control') ||
    code.startsWith('Alt') ||
    code.startsWith('Shift') ||
    code.startsWith('Meta') ||
    code === 'OSLeft' ||
    code === 'OSRight'
  ) {
    return null;
  }

  let keyPart: string | null = null;
  if (/^Key[A-Z]$/.test(code)) {
    keyPart = code.slice(3);
  } else if (/^Digit[0-9]$/.test(code)) {
    keyPart = code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(code)) {
    keyPart = code;
  } else if (
    code === 'Pause' ||
    code === 'ScrollLock' ||
    code === 'Insert' ||
    code === 'Delete' ||
    code === 'Home' ||
    code === 'End' ||
    code === 'PageUp' ||
    code === 'PageDown' ||
    code === 'Space' ||
    code === 'Backquote' ||
    code === 'Minus' ||
    code === 'Equal' ||
    code === 'BracketLeft' ||
    code === 'BracketRight' ||
    code === 'Semicolon' ||
    code === 'Quote' ||
    code === 'Comma' ||
    code === 'Period' ||
    code === 'Slash' ||
    code === 'Backslash'
  ) {
    keyPart = code;
  }
  if (!keyPart) return null;

  const hasCtrl = e.ctrlKey || e.metaKey;
  const hasAlt = e.altKey;
  const hasShift = e.shiftKey;
  if (!STANDALONE_HOTKEY_CODES.has(keyPart) && !hasCtrl && !hasAlt && !hasShift) {
    return null;
  }

  const parts: string[] = [];
  if (hasCtrl) parts.push('Ctrl');
  if (hasAlt) parts.push('Alt');
  if (hasShift) parts.push('Shift');
  parts.push(keyPart);
  return parts.join('+');
}

function renderPauseHotkeyUI(): void {
  const spec = (settings.pauseHotkey ?? '').trim();
  if (btnPauseHotkeyEl) {
    btnPauseHotkeyEl.classList.toggle('is-recording', recordingPauseHotkey);
    btnPauseHotkeyEl.classList.toggle('is-unset', !recordingPauseHotkey && !spec);
    btnPauseHotkeyEl.classList.toggle(
      'is-conflict',
      !recordingPauseHotkey && Boolean(spec) && pauseHotkeyStatus === 'conflict',
    );
    if (recordingPauseHotkey) {
      btnPauseHotkeyEl.textContent = t('menu.pause_hotkey_recording');
    } else if (spec) {
      btnPauseHotkeyEl.textContent = isMacPlatform()
        ? spec.replace(/Ctrl/g, '⌃').replace(/Alt/g, '⌥').replace(/Shift/g, '⇧')
        : spec;
    } else {
      btnPauseHotkeyEl.textContent = t('menu.pause_hotkey_unset');
    }
  }
  if (btnPauseHotkeyClearEl) {
    btnPauseHotkeyClearEl.classList.toggle('hidden', !spec && !recordingPauseHotkey);
    btnPauseHotkeyClearEl.setAttribute('aria-label', t('menu.pause_hotkey_clear'));
  }
  if (pauseHotkeyHintEl) {
    const showConflict = !recordingPauseHotkey && Boolean(spec) && pauseHotkeyStatus === 'conflict';
    pauseHotkeyHintEl.classList.toggle('hidden', !showConflict);
    pauseHotkeyHintEl.textContent = showConflict ? t('menu.pause_hotkey_conflict') : '';
  }
}

function formatBreedPillLabel(cat: CatSkinConfig): string {
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  const fallbackEmoji = cat.id === 'naiwa' ? '🐸' : cat.id === 'dafeiyu' ? '🐳' : '🐱';
  const emoji = cat.emoji || fallbackEmoji;
  return displayName.startsWith(emoji) ? displayName : `${emoji} ${displayName}`;
}

function formatHeaderCatName(cat: CatSkinConfig): string {
  const emoji = cat.emoji || (cat.id === 'naiwa' ? '🐸' : cat.id === 'dafeiyu' ? '🐳' : '🐱');
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  const bareName =
    cat.emoji && displayName.startsWith(cat.emoji)
      ? displayName.slice(cat.emoji.length).trimStart()
      : displayName;
  return `${emoji} KuroCat · ${bareName}`;
}

function switchTab(nextTab: MenuTabId): void {
  activeTab = nextTab;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    const isActive = btn.dataset.tab === activeTab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  document.querySelectorAll<HTMLElement>('[data-tab-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.tabPanel !== activeTab);
  });
  if (tabBodyEl) {
    tabBodyEl.scrollTop = 0;
  }
}

function renderFooterUpdateState(customLabel?: string, ready = false): void {
  const hint = document.getElementById('update-hint');
  const hasUpd = Boolean(cachedUpdateInfo?.hasUpdate);
  const isReady = ready || hasUpd;
  if (btnCheckUpdateEl) {
    btnCheckUpdateEl.classList.toggle('update-ready', isReady);
    if (hasUpd && cachedUpdateInfo) {
      const notesPreview =
        cachedUpdateInfo.releaseNotes && cachedUpdateInfo.releaseNotes.length > 0
          ? cachedUpdateInfo.releaseNotes.join('\n')
          : cachedUpdateInfo.notesSummary || '';
      btnCheckUpdateEl.title = notesPreview
        ? `v${cachedUpdateInfo.latestVersion}\n${notesPreview}`
        : t('menu.update_ready', { ver: cachedUpdateInfo.latestVersion });
    } else {
      btnCheckUpdateEl.title = '';
    }
  }
  if (btnUpdateChangelogEl) {
    btnUpdateChangelogEl.classList.toggle('hidden', !hasUpd);
    if (hasUpd && cachedUpdateInfo) {
      const baseTitle = t('menu.update_changelog_title', { ver: cachedUpdateInfo.latestVersion });
      const notesPreview =
        cachedUpdateInfo.releaseNotes && cachedUpdateInfo.releaseNotes.length > 0
          ? cachedUpdateInfo.releaseNotes.join('\n')
          : cachedUpdateInfo.notesSummary || '';
      btnUpdateChangelogEl.title = notesPreview ? `${baseTitle}\n${notesPreview}` : baseTitle;
    }
  }
  if (!hint) return;
  if (customLabel) {
    hint.textContent = customLabel;
  } else if (hasUpd && cachedUpdateInfo) {
    hint.textContent = `⬆ ${t('menu.update_ready', { ver: cachedUpdateInfo.latestVersion })}`;
  } else {
    hint.textContent = t('menu.check_update', { ver: currentAppVersion });
  }
}

function closeMenu(): void {
  void invoke('close_context_menu');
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
  if (btnHeaderMuteEl) {
    btnHeaderMuteEl.classList.toggle('is-muted', effectivelyMuted);
    btnHeaderMuteEl.setAttribute('aria-pressed', effectivelyMuted ? 'true' : 'false');
  }
}

function renderBreedPills(): void {
  if (!breedPillsEl) return;

  const importedIds = getImportedSkinIds();
  const pinnedFirstIds = getPinnedFirstSkinIds();
  const hideNaiwa = isWin7UlwMode || settings.renderMode === '2d';
  const visibleAll = hideNaiwa ? catList.filter((c) => c.id !== 'naiwa') : catList;
  const pinnedCats = visibleAll.filter((c) => pinnedFirstIds.has(c.id));
  const regularCats = visibleAll.filter((c) => !importedIds.has(c.id) && !pinnedFirstIds.has(c.id));
  const visibleCats = [...pinnedCats, ...regularCats];
  if (breedCountEl) {
    breedCountEl.textContent = String(visibleAll.length);
  }
  if (breedCardEl) {
    breedCardEl.classList.toggle('is-collapsed', breedCollapsed);
  }
  if (btnBreedCollapseEl) {
    btnBreedCollapseEl.setAttribute('aria-expanded', breedCollapsed ? 'false' : 'true');
  }

  const activeCat = visibleAll.find((c) => c.id === settings.catBreed) ?? visibleAll[0];
  if (breedActivePreviewEl) {
    breedActivePreviewEl.textContent = activeCat ? formatBreedPillLabel(activeCat) : '';
    breedActivePreviewEl.classList.toggle('hidden', !breedCollapsed || !activeCat);
  }

  breedPillsEl.innerHTML = '';

  let activeBtn: HTMLButtonElement | null = null;
  for (const cat of visibleCats) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'breed-pill';
    btn.dataset.breed = cat.id;
    const label = formatBreedPillLabel(cat);
    btn.title = label;

    const swatch = document.createElement('span');
    swatch.className = 'breed-swatch';
    swatch.style.background = cat.furColor || cat.accentColor || '#c8f538';
    btn.appendChild(swatch);

    const text = document.createElement('span');
    text.className = 'breed-pill-label';
    text.textContent = label;
    btn.appendChild(text);

    if (cat.builtin === false) {
      const dot = document.createElement('span');
      dot.className = 'breed-custom-dot';
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = '✦';
      btn.appendChild(dot);
    }

    const accent = cat.accentColor || (cat.id === 'ragdoll' ? '#7ac7ff' : '#c8f538');
    btn.style.setProperty('--pill-accent', accent);
    const isActive = cat.id === settings.catBreed;
    btn.classList.toggle('active', isActive);
    if (isActive) activeBtn = btn;
    breedPillsEl.appendChild(btn);
  }

  if (!breedCollapsed && shouldScrollActiveBreed && activeBtn) {
    shouldScrollActiveBreed = false;
    requestAnimationFrame(() => {
      activeBtn?.scrollIntoView({ block: 'nearest' });
    });
  }
}

function applyFishingSnapshot(raw: Partial<FishingSnapshot> | null | undefined): void {
  if (!raw || typeof raw !== 'object') return;
  const base = cloneDefaultFishingSnapshot();
  const legacyIngChicken = Math.max(0, Math.floor(Number(raw.ingredients?.chicken ?? 0) || 0));
  const legacyIngSalmon = Math.max(0, Math.floor(Number(raw.ingredients?.salmon ?? 0) || 0));
  const legacyIngLobster = Math.max(0, Math.floor(Number(raw.ingredients?.lobster ?? 0) || 0));
  const ruleMode: FishingRuleMode = normalizeFishingRuleMode(raw.ruleMode, raw.typingCountEnabled);
  fishingState = {
    ...base,
    ...raw,
    active: Boolean(raw.active),
    ruleMode,
    playMode: raw.playMode === 'manual' ? 'manual' : 'companion',
    reelMode: raw.reelMode === 'wheel' ? 'wheel' : 'bar',
    sceneId: normalizeFishingSceneId(raw.sceneId),
    typingCountEnabled: ruleMode === 'focus',
    keysPerCast: KEYS_PER_FISHING_CAST,
    typingProgress:
      typeof raw.typingProgress === 'number' && Number.isFinite(raw.typingProgress)
        ? Math.max(0, Math.min(KEYS_PER_FISHING_CAST - 1, Math.floor(raw.typingProgress)))
        : 0,
    typingTotalKeys:
      typeof raw.typingTotalKeys === 'number' && Number.isFinite(raw.typingTotalKeys)
        ? Math.max(0, Math.floor(raw.typingTotalKeys))
        : 0,
    fishingCasts:
      typeof raw.fishingCasts === 'number' && Number.isFinite(raw.fishingCasts)
        ? Math.max(0, Math.floor(raw.fishingCasts))
        : base.fishingCasts,
    caughtCount:
      typeof raw.caughtCount === 'number' && Number.isFinite(raw.caughtCount)
        ? Math.max(0, Math.floor(raw.caughtCount))
        : 0,
    perfectCount:
      typeof raw.perfectCount === 'number' && Number.isFinite(raw.perfectCount)
        ? Math.max(0, Math.floor(raw.perfectCount))
        : 0,
    luckyCastsLeft:
      typeof raw.luckyCastsLeft === 'number' && Number.isFinite(raw.luckyCastsLeft)
        ? Math.max(0, Math.floor(raw.luckyCastsLeft))
        : 0,
    ingredients: {
      chicken: 0,
      salmon: 0,
      lobster: 0,
    },
    treatBag: {
      chicken:
        Math.max(0, Math.floor(Number(raw.treatBag?.chicken ?? base.treatBag.chicken) || 0)) +
        legacyIngChicken,
      salmon:
        Math.max(0, Math.floor(Number(raw.treatBag?.salmon ?? base.treatBag.salmon) || 0)) +
        legacyIngSalmon,
      lobster:
        Math.max(0, Math.floor(Number(raw.treatBag?.lobster ?? base.treatBag.lobster) || 0)) +
        legacyIngLobster,
    },
    crownUnlocked: Boolean(raw.crownUnlocked),
    wearCrown: Boolean(raw.crownUnlocked && raw.wearCrown),
    goldRodUnlocked: Boolean(raw.goldRodUnlocked || raw.crownUnlocked),
    useGoldRod: Boolean(raw.goldRodUnlocked || raw.crownUnlocked)
      ? typeof raw.useGoldRod === 'boolean'
        ? raw.useGoldRod
        : true
      : false,
    dexCounts: {
      drumstick: Math.max(0, Math.floor(Number(raw.dexCounts?.drumstick ?? 0) || 0)),
      salmon: Math.max(0, Math.floor(Number(raw.dexCounts?.salmon ?? 0) || 0)),
      lobster: Math.max(0, Math.floor(Number(raw.dexCounts?.lobster ?? 0) || 0)),
      crown: Math.max(0, Math.floor(Number(raw.dexCounts?.crown ?? 0) || 0)),
    },
  };
}

function simulateFishingCommandPreview(cmd: FishingMenuCommand): void {
  switch (cmd.action) {
    case 'start':
      fishingState.active = true;
      break;
    case 'stop':
      fishingState.active = false;
      break;
    case 'set-rule-mode': {
      const next = normalizeFishingRuleMode(cmd.mode);
      fishingState.ruleMode = next;
      fishingState.typingCountEnabled = next === 'focus';
      break;
    }
    case 'set-reel-mode':
      fishingState.reelMode = cmd.mode;
      break;
    case 'set-play-mode':
      fishingState.playMode = cmd.mode;
      break;
    case 'set-scene':
      fishingState.sceneId = normalizeFishingSceneId(cmd.sceneId);
      break;
    case 'set-typing-count': {
      const next: FishingRuleMode = cmd.enabled ? 'focus' : 'casual';
      fishingState.ruleMode = next;
      fishingState.typingCountEnabled = next === 'focus';
      break;
    }
    case 'exchange-treat':
      if (fishingState.ingredients[cmd.flavor] >= 1) {
        fishingState.ingredients[cmd.flavor] -= 1;
        fishingState.treatBag[cmd.flavor] += 1;
      }
      break;
    case 'feed-treat':
      if (isNonCatBreedId(settings.catBreed)) break;
      if (fishingState.treatBag[cmd.flavor] >= 1) {
        fishingState.treatBag[cmd.flavor] -= 1;
        settings.treatFedCount = (settings.treatFedCount ?? 0) + 1;
      } else if (fishingState.ingredients[cmd.flavor] >= 1) {
        fishingState.ingredients[cmd.flavor] -= 1;
        settings.treatFedCount = (settings.treatFedCount ?? 0) + 1;
      }
      break;
    case 'toggle-crown':
      if (fishingState.crownUnlocked) {
        fishingState.wearCrown = typeof cmd.wear === 'boolean' ? cmd.wear : !fishingState.wearCrown;
      }
      break;
    case 'toggle-gold-rod':
      if (fishingState.goldRodUnlocked) {
        fishingState.useGoldRod = typeof cmd.use === 'boolean' ? cmd.use : !fishingState.useGoldRod;
      }
      break;
    case 'summon-test':
      break;
  }
}

async function sendFishingCommand(cmd: FishingMenuCommand): Promise<void> {
  if (!inTauriMode) {
    simulateFishingCommandPreview(cmd);
    syncUI();
    return;
  }
  try {
    await invoke('fishing_command_from_menu', { cmd });
  } catch (err) {
    console.warn('Fishing command failed:', cmd, err);
  }
}

function syncCustomBilingualLabels(): void {
  const crownLabel = t('menu.crown_label');
  if (crownRowLabelEl) crownRowLabelEl.textContent = crownLabel;
  if (swWearCrownEl) swWearCrownEl.setAttribute('aria-label', crownLabel);
  const goldRodLabel = t('menu.gold_rod_label');
  const goldRodTip = t('menu.gold_rod_tip');
  if (goldRodFishingLabelEl) goldRodFishingLabelEl.textContent = goldRodLabel;
  if (goldRodFishingRowEl) goldRodFishingRowEl.title = goldRodTip;
  if (swUseGoldRodFishingEl) swUseGoldRodFishingEl.setAttribute('aria-label', goldRodLabel);
  if (dafeiyuFishingNoteEl) {
    dafeiyuFishingNoteEl.textContent = fishingState.crownUnlocked
      ? t('menu.dafeiyu_fishing_note_crown')
      : t('menu.dafeiyu_fishing_note');
  }
  if (fishingCardTitleEl) fishingCardTitleEl.textContent = t('menu.section_fishing_settings');
  if (fishRuleLabelEl) fishRuleLabelEl.textContent = t('menu.fishing_rule_mode');
  if (btnFishRuleCasualEl) btnFishRuleCasualEl.textContent = t('menu.fishing_rule_casual');
  if (btnFishRuleFocusEl) btnFishRuleFocusEl.textContent = t('menu.fishing_rule_focus');
  if (menuTypingPrivacyEl) menuTypingPrivacyEl.textContent = t('menu.fishing_typing_privacy');
  if (fishReelLabelEl) fishReelLabelEl.textContent = t('menu.fishing_reel_mode');
  if (btnFishReelBarEl) btnFishReelBarEl.textContent = t('menu.fishing_reel_bar');
  if (btnFishReelWheelEl) btnFishReelWheelEl.textContent = t('menu.fishing_reel_wheel');
  if (fishPlayLabelEl) fishPlayLabelEl.textContent = t('menu.fishing_play_mode');
  if (btnFishPlayCompanionEl) btnFishPlayCompanionEl.textContent = t('menu.fishing_play_companion');
  if (btnFishPlayManualEl) btnFishPlayManualEl.textContent = t('menu.fishing_play_manual');
  if (treatCardTitleEl) treatCardTitleEl.textContent = t('menu.section_treat_flavors');
  if (treatLabelLobsterEl) {
    const lobsterLabel = t('menu.treat_flavor_lobster');
    treatLabelLobsterEl.textContent = lobsterLabel;
    const lobsterBtn = treatLabelLobsterEl.closest<HTMLButtonElement>('[data-treatflavor="lobster"]');
    if (lobsterBtn) lobsterBtn.title = lobsterLabel;
  }
  if (audioCardTitleEl) audioCardTitleEl.textContent = t('menu.section_audio');
  if (companionCardTitleEl) companionCardTitleEl.textContent = t('menu.section_companion_privacy');
  if (sysDisplayTitleEl) sysDisplayTitleEl.textContent = t('menu.section_display');
  if (sysStartupTitleEl) sysStartupTitleEl.textContent = t('menu.section_startup');
}

function syncFishingUI(): void {
  const isDafeiyu = settings.catBreed === 'dafeiyu';
  const activeFlavor: FishingTreatFlavor = normalizeTreatFlavor(settings.treatFlavor);

  if (tabFishingLiveDotEl) {
    tabFishingLiveDotEl.classList.toggle('hidden', !fishingState.active);
  }

  if (fishingCardEl) {
    fishingCardEl.classList.remove('hidden');
  }
  if (dafeiyuFishingNoteEl) {
    dafeiyuFishingNoteEl.textContent = fishingState.crownUnlocked
      ? t('menu.dafeiyu_fishing_note_crown')
      : t('menu.dafeiyu_fishing_note');
    dafeiyuFishingNoteEl.classList.toggle('hidden', !isDafeiyu);
  }

  // Secret Easter-egg Golden Crown: completely hidden until actually caught & unlocked (supported on Cats, DaFeiYu & Naiwa!)
  const showCrownRow = Boolean(fishingState.crownUnlocked);
  if (crownRowEl) {
    crownRowEl.classList.toggle('hidden', !showCrownRow);
  }
  if (settings.catBreed === 'naiwa') {
    document
      .getElementById('style-card')
      ?.classList.toggle('hidden', !showCrownRow && !knittingState.santaHatUnlocked);
  }
  syncSantaHatUI();
  if (crownLockBadgeEl) {
    crownLockBadgeEl.classList.add('hidden');
  }
  if (swWearCrownEl) {
    swWearCrownEl.classList.toggle('hidden', !showCrownRow);
    setToggleSwitch('sw-wear-crown', Boolean(fishingState.crownUnlocked && fishingState.wearCrown));
  }
  const hasGoldRod = Boolean(fishingState.goldRodUnlocked || fishingState.crownUnlocked);
  const usingGoldRod = Boolean(hasGoldRod && fishingState.useGoldRod);
  if (goldRodFishingRowEl) {
    goldRodFishingRowEl.classList.toggle('hidden', !hasGoldRod);
  }
  if (swUseGoldRodFishingEl) {
    setToggleSwitch('sw-use-gold-rod-fishing', usingGoldRod);
  }

  // Fishing rule mode ('casual' unlimited + 10-15s bite vs 'focus' anti-slack 500 inputs = 1 cast)
  const ruleMode: FishingRuleMode = normalizeFishingRuleMode(
    fishingState.ruleMode,
    fishingState.typingCountEnabled,
  );
  const isFocusMode = ruleMode === 'focus';
  const isUnlimited = isFishingUnlimitedCasts({ ruleMode });
  const keysPerCast = Math.max(1, Math.floor(fishingState.keysPerCast || KEYS_PER_FISHING_CAST));

  // Casts badge & mode hint
  const casts = Math.max(0, Math.floor(fishingState.fishingCasts));
  let castsSummaryText = '';
  if (FISHING_UNLIMITED_CASTS_TEST) {
    castsSummaryText = t('menu.fishing_casts_unlimited');
  } else if (isUnlimited) {
    castsSummaryText = t('menu.fishing_casts_casual');
  } else {
    castsSummaryText = t('menu.fishing_casts_left', { count: casts });
  }
  if (fishingCastsBadgeEl) {
    fishingCastsBadgeEl.textContent = castsSummaryText;
    fishingCastsBadgeEl.classList.toggle('is-empty', !FISHING_UNLIMITED_CASTS_TEST && !isUnlimited && casts <= 0);
  }

  // Scheme D Hero Tile 1: Fishing
  if (tileModeFishingEl) {
    tileModeFishingEl.classList.toggle('is-active', fishingState.active);
  }
  if (btnTileFishingEl) {
    btnTileFishingEl.setAttribute('aria-pressed', fishingState.active ? 'true' : 'false');
  }
  if (tileFishingTitleEl) {
    tileFishingTitleEl.textContent = fishingState.active
      ? t('menu.tile_fishing_active')
      : t('menu.tile_fishing_title');
  }
  if (tileFishingSubEl) {
    tileFishingSubEl.textContent = castsSummaryText;
  }

  document.querySelectorAll<HTMLButtonElement>('[data-fishrule]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fishrule === ruleMode);
  });
  if (fishingModeHintEl) {
    fishingModeHintEl.textContent = isFocusMode
      ? t('menu.fishing_rule_focus_hint', { keys: keysPerCast })
      : t('menu.fishing_rule_casual_hint');
    fishingModeHintEl.classList.toggle('hidden', !isFocusMode);
  }

  // Input progress bar is automatically enabled & visible in Focus (anti-slack) mode
  if (fishingProgressBoxEl) {
    fishingProgressBoxEl.classList.toggle('hidden', !isFocusMode);
  }
  const prog = Math.max(0, Math.min(keysPerCast, Math.floor(fishingState.typingProgress)));
  const pct = Math.min(100, Math.max(0, (prog / keysPerCast) * 100));
  if (menuTypingFillEl) {
    menuTypingFillEl.style.width = `${pct.toFixed(1)}%`;
  }
  if (menuTypingTextEl) {
    menuTypingTextEl.textContent = t('menu.fishing_typing_progress', {
      progress: prog,
      total: keysPerCast,
    });
  }

  // Primary Fishing CTA
  if (btnToggleFishingEl) {
    btnToggleFishingEl.classList.toggle('is-active', fishingState.active);
    btnToggleFishingEl.setAttribute('aria-pressed', fishingState.active ? 'true' : 'false');
  }
  if (btnToggleFishingLabelEl) {
    btnToggleFishingLabelEl.textContent = fishingState.active
      ? t('menu.fishing_stop_btn')
      : t('menu.fishing_start_btn');
  }

  // Reel & Play mode segments
  document.querySelectorAll<HTMLButtonElement>('[data-fishreel]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fishreel === fishingState.reelMode);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-fishplay]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fishplay === fishingState.playMode);
  });

  // 4-item Trophy / Dex strip
  const drumstickN = fishingState.dexCounts.drumstick;
  const salmonN = fishingState.dexCounts.salmon;
  const lobsterN = fishingState.dexCounts.lobster;
  if (dexPillDrumstickEl) {
    dexPillDrumstickEl.textContent = t('menu.fishing_dex_drumstick', { count: drumstickN });
    dexPillDrumstickEl.classList.toggle('has-count', drumstickN > 0);
  }
  if (dexPillSalmonEl) {
    dexPillSalmonEl.textContent = t('menu.fishing_dex_salmon', { count: salmonN });
    dexPillSalmonEl.classList.toggle('has-count', salmonN > 0);
  }
  if (dexPillLobsterEl) {
    dexPillLobsterEl.textContent = t('menu.fishing_dex_lobster', { count: lobsterN });
    dexPillLobsterEl.classList.toggle('has-count', lobsterN > 0);
  }
  if (fishDexStripEl) {
    fishDexStripEl.classList.toggle('has-crown', fishingState.crownUnlocked);
  }
  if (dexPillCrownEl) {
    const hasGoldRod = Boolean(fishingState.goldRodUnlocked || fishingState.crownUnlocked);
    dexPillCrownEl.textContent = hasGoldRod
      ? t('menu.fishing_dex_crown_rod')
      : t('menu.fishing_dex_crown_owned');
    dexPillCrownEl.title = hasGoldRod ? t('menu.fishing_dex_crown_rod_tip') : '';
    dexPillCrownEl.classList.toggle('hidden', !fishingState.crownUnlocked);
    dexPillCrownEl.classList.toggle('is-unlocked', fishingState.crownUnlocked);
  }

  // 3-Flavor ready-to-feed cat treat stock (caught fish auto-converts directly)
  const chickenStock = fishingState.treatBag.chicken + fishingState.ingredients.chicken;
  const salmonStock = fishingState.treatBag.salmon + fishingState.ingredients.salmon;
  const lobsterStock = fishingState.treatBag.lobster + fishingState.ingredients.lobster;
  if (treatMetaChickenEl) {
    treatMetaChickenEl.textContent = `×${chickenStock}`;
  }
  if (treatMetaSalmonEl) {
    treatMetaSalmonEl.textContent = `×${salmonStock}`;
  }
  if (treatMetaLobsterEl) {
    treatMetaLobsterEl.textContent = `×${lobsterStock}`;
  }

  // Feed action button (strictly disabled for non-cat characters such as Naiwa & DaFeiYu!)
  const isNonCat = isNonCatBreedId(settings.catBreed);
  const selectedStock = fishingState.treatBag[activeFlavor] + fishingState.ingredients[activeFlavor];
  const canFeed = !isNonCat && selectedStock >= 1;
  if (btnFeedTreatEl) {
    btnFeedTreatEl.disabled = !canFeed;
    btnFeedTreatEl.classList.toggle('is-empty', !canFeed);
  }
  if (btnFeedTreatLabelEl) {
    btnFeedTreatLabelEl.textContent = isNonCat
      ? t('menu.treat_feed_cats_only')
      : canFeed
        ? t('menu.treat_feed_action')
        : t('menu.treat_feed_empty');
  }

  // Scheme D Hero Tile 2: Feed Treat + Collapsible Flavor Summary Pill
  const activeFlavorName = t(`menu.treat_flavor_${activeFlavor}`);
  const treatSubText = isNonCat
    ? t('menu.treat_feed_cats_only')
    : `${activeFlavorName} ×${selectedStock}`;
  if (tileModeTreatEl) {
    tileModeTreatEl.classList.toggle('is-disabled', isNonCat);
    tileModeTreatEl.classList.toggle('is-empty', !isNonCat && selectedStock <= 0);
  }
  if (btnTileTreatEl) {
    btnTileTreatEl.disabled = isNonCat;
  }
  if (tileTreatSubEl) {
    tileTreatSubEl.textContent = treatSubText;
  }
  if (treatSummaryPillEl) {
    treatSummaryPillEl.textContent = treatSubText;
    treatSummaryPillEl.classList.toggle('hidden', !interactCollapsed.treat);
  }
}

function syncInteractCollapseUI(): void {
  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbLabelKey =
    kbLayout === '98'
      ? 'menu.kb_98_short'
      : kbLayout === '108'
        ? 'menu.kb_108_short'
        : kbLayout === 'macbook'
          ? 'menu.kb_macbook'
          : 'menu.kb_65_short';
  if (styleSummaryPillEl) {
    const modeLabel =
      settings.renderMode === '2d' || settings.catBreed === 'dafeiyu'
        ? t('menu.render_2d_short')
        : t('menu.render_3d_short');
    const extras: string[] = [];
    if (!isNonCatBreedId(settings.catBreed)) {
      if (settings.headphoneMode === 'on') extras.push('🎧');
    }
    if (fishingState.crownUnlocked && fishingState.wearCrown) extras.push('👑');
    if (knittingState.santaHatUnlocked && knittingState.wearSantaHat) extras.push('🎅');
    styleSummaryPillEl.textContent = extras.length > 0 ? `${modeLabel} · ${extras.join('')}` : modeLabel;
    styleSummaryPillEl.classList.toggle('hidden', !interactCollapsed.style);
  }

  const orientKey = settings.keyboardOrientation === 'viewer' ? 'menu.kb_viewer' : 'menu.kb_cat';
  if (kbSummaryPillEl) {
    kbSummaryPillEl.textContent = `${t(kbLabelKey)} · ${t(orientKey)}`;
    kbSummaryPillEl.classList.toggle('hidden', !interactCollapsed.keyboard);
  }

  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  if (peripheralsSummaryPillEl) {
    peripheralsSummaryPillEl.textContent =
      tailMode === 'custom'
        ? `${t('menu.tail_badge_custom')} · ${t('menu.tail_keys_count', { count: tailIds.length })}`
        : t(`menu.tail_badge_${tailMode}`);
    peripheralsSummaryPillEl.classList.toggle('hidden', !interactCollapsed.peripherals);
  }

  if (emotionsSummaryPillEl) {
    emotionsSummaryPillEl.classList.toggle('hidden', !interactCollapsed.emotions);
  }

  if (audioSummaryPillEl) {
    const volPct = Math.round(normalizeVolume(settings.soundVolume) * 100);
    audioSummaryPillEl.textContent = settings.soundMuted
      ? `🔇 ${t('menu.muted_short')}`
      : `🔊 ${volPct}%`;
    audioSummaryPillEl.classList.toggle('hidden', !interactCollapsed.audio);
  }

  if (companionSummaryPillEl) {
    companionSummaryPillEl.textContent =
      settings.privacyPasswordGuard !== false
        ? t('menu.summary_privacy_on')
        : t('menu.summary_privacy_off');
    companionSummaryPillEl.classList.toggle('hidden', !interactCollapsed.companion);
  }

  if (startupSummaryPillEl) {
    let label: string;
    if (petRuntimeStatus.pausedGuard) {
      label = t('menu.summary_startup_paused');
    } else if (settings.autostart && settings.autostartAdmin) {
      label = t('menu.summary_startup_admin');
    } else if (settings.autostart) {
      label = t('menu.summary_startup_auto');
    } else {
      label = t('menu.summary_startup_manual');
    }
    startupSummaryPillEl.textContent = label;
    startupSummaryPillEl.classList.toggle('hidden', !interactCollapsed.startup);
  }

  (Object.keys(interactCollapsed) as InteractSectionId[]).forEach((sectionId) => {
    const collapsed = interactCollapsed[sectionId];
    const card = document.querySelector<HTMLElement>(`[data-collapse-card="${sectionId}"]`);
    if (card) card.classList.toggle('is-collapsed', collapsed);
    document
      .querySelectorAll<HTMLButtonElement>(`[data-collapse-toggle="${sectionId}"]`)
      .forEach((btn) => {
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        btn.classList.toggle('is-open', !collapsed);
      });
  });
  if (treatSummaryPillEl) {
    treatSummaryPillEl.classList.toggle('hidden', !interactCollapsed.treat);
  }
}

function normalizeTreatFlavor(raw: string | undefined): FishingTreatFlavor {
  return normalizeFishingTreatFlavor(raw);
}

function setToggleSwitch(id: string, on: boolean): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('is-on', on);
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}

function syncPetRuntimeUI(): void {
  setToggleSwitch('sw-pet-visible', petRuntimeStatus.visible && !petRuntimeStatus.pausedGuard);
  setToggleSwitch('sw-pause-guard', petRuntimeStatus.pausedGuard);
  syncInteractCollapseUI();

  if (petStatusBannerEl) {
    const showBanner = petRuntimeStatus.pausedGuard || !petRuntimeStatus.visible;
    petStatusBannerEl.classList.toggle('hidden', !showBanner);
    petStatusBannerEl.classList.toggle('is-paused', petRuntimeStatus.pausedGuard);
    if (petStatusTextEl) {
      const statusText = t(
        petRuntimeStatus.pausedGuard ? 'menu.pet_paused_banner' : 'menu.pet_hidden_banner',
      );
      petStatusTextEl.textContent = statusText;
      petStatusTextEl.title = statusText;
    }
    if (btnPetStatusRestoreEl) {
      btnPetStatusRestoreEl.textContent = t(
        petRuntimeStatus.pausedGuard ? 'menu.resume_pet_btn' : 'menu.show_pet_btn',
      );
    }
  }
}

function syncDisplaySelectTooltip(): void {
  if (!displaySelectEl) return;
  const selectedOpt = displaySelectEl.options[displaySelectEl.selectedIndex];
  displaySelectEl.title = selectedOpt?.textContent ?? '';
}

function syncDisplaySelectorUI(): void {
  if (!displaySelectRowEl || !displaySelectEl) return;
  const shouldShow =
    displaySelectorState.supported &&
    (displaySelectorState.displays.length > 1 || Boolean(displaySelectorState.selectedId));
  displaySelectRowEl.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) {
    displaySelectEl.title = '';
    return;
  }

  const currentVal = displaySelectorState.selectedId ?? '';
  displaySelectEl.innerHTML = '';

  const freeOpt = document.createElement('option');
  freeOpt.value = '';
  freeOpt.textContent = t('menu.display_free');
  displaySelectEl.appendChild(freeOpt);

  for (const d of displaySelectorState.displays) {
    const opt = document.createElement('option');
    opt.value = d.id;
    const role = d.primary ? t('menu.display_primary') : t('menu.display_nth', { n: d.index });
    opt.textContent = d.name ? `${d.name} (${role})` : role;
    displaySelectEl.appendChild(opt);
  }

  displaySelectEl.value = currentVal;
  syncDisplaySelectTooltip();
}

function syncUI(): void {
  setActiveLocale(settings.language, resolvedBackendLocale);
  applyDomTranslations();
  syncCustomBilingualLabels();

  if (lockKbdEl) {
    lockKbdEl.textContent = isMacPlatform() ? 'Option' : 'Alt';
  }
  const macModPrefix = isMacPlatform() ? '⌥⇧' : 'Alt+Shift+';
  if (emotionHotkeysKbdEl) {
    emotionHotkeysKbdEl.textContent = `${macModPrefix}1~6`;
  }
  document.querySelectorAll<HTMLButtonElement>('[data-emotion]').forEach((btn) => {
    const key = btn.dataset.hotkey;
    if (key) {
      btn.title = `${macModPrefix}${key}`;
    }
  });

  setToggleSwitch('sw-privacy', settings.privacyPasswordGuard !== false);
  setToggleSwitch('sw-bubbles', settings.showKeyBubbles);
  setToggleSwitch('sw-lock', settings.clickThroughLocked);
  setToggleSwitch('sw-sound', settings.soundEnabled);
  setToggleSwitch('sw-idle-purr', Boolean(settings.idlePurrEnabled));
  setToggleSwitch('sw-typing-sound', Boolean(settings.typingSoundEnabled));
  setToggleSwitch('sw-switch-animation', settings.laoWuHandover !== false);
  setToggleSwitch('sw-emotion-hotkeys', settings.expressionHotkeys !== false);
  setToggleSwitch('sw-top', settings.alwaysOnTop);
  setToggleSwitch('sw-yield-fullscreen', Boolean(settings.yieldOnFullscreen));
  setToggleSwitch('sw-autostart', settings.autostart);
  setToggleSwitch('sw-autostart-admin', Boolean(settings.autostart && settings.autostartAdmin));
  renderPauseHotkeyUI();
  if (autostartAdminWrapEl) {
    autostartAdminWrapEl.classList.toggle('hidden', !adminStatus.supported);
  }
  syncPetRuntimeUI();
  syncDisplaySelectorUI();
  setToggleSwitch('sw-mcp', settings.mcpEnabled);
  setToggleSwitch('sw-obs', Boolean(settings.obsEnabled));
  setToggleSwitch('sw-obs-hide', Boolean(settings.obsEnabled && settings.obsHidePet));
  setToggleSwitch('sw-live', Boolean(settings.liveCaptureEnabled));
  setToggleSwitch('sw-live-hide', Boolean(settings.liveCaptureEnabled && settings.liveHidePet));

  if (btnHeaderLockEl) {
    btnHeaderLockEl.classList.toggle('is-locked', settings.clickThroughLocked);
    btnHeaderLockEl.setAttribute('aria-pressed', settings.clickThroughLocked ? 'true' : 'false');
  }

  const adminText = t(adminStatus.elevated ? 'menu.admin_ready' : 'menu.admin_restart');
  const macDiagText = t('menu.mac_input_diag');
  const waylandDiagText = t('menu.wayland_input_hint');
  const showWaylandDiag = !adminStatus.supported && !adminStatus.macInputDiag && Boolean(adminStatus.linuxWaylandInputHint);
  const showHeaderShield = adminStatus.supported || Boolean(adminStatus.macInputDiag) || showWaylandDiag;
  if (btnHeaderAdminEl) {
    btnHeaderAdminEl.classList.toggle('hidden', !showHeaderShield);
    btnHeaderAdminEl.classList.toggle('is-elevated', adminStatus.supported && adminStatus.elevated);
    btnHeaderAdminEl.disabled = adminStatus.supported && adminStatus.elevated;
    btnHeaderAdminEl.dataset.action = adminStatus.supported
      ? 'restart-admin'
      : adminStatus.macInputDiag
        ? 'mac-input-diag'
        : 'wayland-input-hint';
    const headerTip = adminStatus.supported
      ? adminText
      : adminStatus.macInputDiag
        ? macDiagText
        : waylandDiagText;
    btnHeaderAdminEl.title = headerTip;
    btnHeaderAdminEl.setAttribute('aria-label', headerTip);
  }
  if (btnFooterAdminEl) {
    btnFooterAdminEl.classList.toggle('hidden', !adminStatus.supported);
    btnFooterAdminEl.classList.toggle('is-elevated', adminStatus.elevated);
    btnFooterAdminEl.disabled = adminStatus.elevated;
    btnFooterAdminEl.title = adminText;
    btnFooterAdminEl.setAttribute('aria-label', adminText);
  }
  if (footerAdminLabelEl) {
    footerAdminLabelEl.textContent = t(adminStatus.elevated ? 'menu.admin_pill_ready' : 'menu.admin_pill');
  }
  if (sysAdminBannerEl) {
    sysAdminBannerEl.classList.toggle('hidden', !showHeaderShield);
  }
  if (btnRestartAdminEl) {
    btnRestartAdminEl.classList.toggle('hidden', !adminStatus.supported);
    btnRestartAdminEl.classList.toggle('is-elevated', adminStatus.elevated);
    btnRestartAdminEl.disabled = adminStatus.elevated;
    btnRestartAdminEl.title = adminText;
  }
  if (adminRestartLabelEl) {
    adminRestartLabelEl.textContent = adminText;
  }
  if (btnMacInputDiagEl) {
    const showDiagBtn = Boolean(adminStatus.macInputDiag) || showWaylandDiag;
    btnMacInputDiagEl.classList.toggle('hidden', !showDiagBtn);
    btnMacInputDiagEl.dataset.action = adminStatus.macInputDiag ? 'mac-input-diag' : 'wayland-input-hint';
    btnMacInputDiagEl.title = adminStatus.macInputDiag ? macDiagText : waylandDiagText;
  }
  if (macInputDiagLabelEl) {
    macInputDiagLabelEl.textContent = adminStatus.macInputDiag ? macDiagText : waylandDiagText;
  }

  // Conditionally reveal MCP, OBS & Live Capture bodies only when enabled
  if (mcpCardBodyEl) {
    mcpCardBodyEl.classList.toggle('hidden', !settings.mcpEnabled);
  }
  if (obsCardBodyEl) {
    obsCardBodyEl.classList.toggle('hidden', !settings.obsEnabled);
  }
  if (obsPortPillEl) {
    obsPortPillEl.textContent = `:${settings.obsPort || 27421}`;
    obsPortPillEl.classList.toggle('hidden', !settings.obsEnabled);
  }
  if (liveCardBodyEl) {
    liveCardBodyEl.classList.toggle('hidden', !settings.liveCaptureEnabled);
  }
  const liveChromaColor =
    settings.liveChromaColor === 'green' || settings.liveChromaColor === 'magenta'
      ? settings.liveChromaColor
      : 'blue';
  document.querySelectorAll<HTMLButtonElement>('[data-livechroma]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.livechroma === liveChromaColor);
  });
  const obsEyeAnchor = normalizeObsEyeAnchor(settings.obsEyeAnchor);
  document.querySelectorAll<HTMLSelectElement>('[data-obs-eye-anchor-select]').forEach((sel) => {
    sel.value = obsEyeAnchor;
  });

  const obsHint = document.getElementById('obs-copy-hint');
  if (obsHint && !obsHint.classList.contains('copied')) {
    obsHint.textContent = t('menu.obs_hint');
  }
  const mcpHint = document.getElementById('mcp-copy-hint');
  if (mcpHint && !mcpHint.classList.contains('copied')) {
    mcpHint.textContent = t('menu.copy_mcp');
  }
  const hooksHint = document.getElementById('hooks-copy-hint');
  if (hooksHint && !hooksHint.classList.contains('copied')) {
    hooksHint.textContent = t('menu.copy_hooks');
  }
  const shortcutHint = document.getElementById('shortcut-hint');
  if (shortcutHint && !shortcutHint.classList.contains('copied')) {
    shortcutHint.textContent = t('menu.desktop_shortcut_short');
  }

  if (!sliderDragging) {
    updateScaleSliderVisual(settings.scale);
  }
  if (!opacitySliderDragging) {
    updateOpacitySliderVisual(settings.opacity);
  }
  if (!volumeSliderDragging) {
    updateVolumeSliderVisual(settings.soundVolume, settings.soundMuted);
  }

  const kbLayout: KeyboardLayoutId = normalizeKeyboardLayout(settings.keyboardLayout);
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  syncDeskOptions(settings, isMacPlatform(), padUnavailable);
  document.querySelectorAll<HTMLButtonElement>('[data-kblayout]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kblayout === kbLayout);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-kborient]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kborient === kbOrient);
  });

  const fpsCap = settings.fpsCap === 30 ? '30' : settings.fpsCap === 60 ? '60' : '0';
  document.querySelectorAll<HTMLButtonElement>('[data-fpscap]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fpscap === fpsCap);
  });

  const langSetting = normalizeLanguageSetting(settings.language);
  if (langSelectEl) {
    langSelectEl.value = langSetting;
  }

  const tailMode: TailKeyMode =
    settings.tailKeyMode === 'custom' ||
    settings.tailKeyMode === 'edge' ||
    settings.tailKeyMode === 'off'
      ? settings.tailKeyMode
      : 'smart';
  const tailIds = Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : [...DEFAULT_TAIL_KEY_IDS];
  document.querySelectorAll<HTMLButtonElement>('[data-tailmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tailmode === tailMode);
  });
  if (tailModeBadgeEl) {
    tailModeBadgeEl.textContent = t(`menu.tail_badge_${tailMode}`);
  }
  if (tailKeysCountEl) {
    tailKeysCountEl.textContent = t('menu.tail_keys_count', { count: tailIds.length });
  }
  if (btnOpenTailPickerEl) {
    btnOpenTailPickerEl.classList.toggle('hidden', tailMode !== 'custom');
  }

  const treatFlavor = normalizeTreatFlavor(settings.treatFlavor);
  document.querySelectorAll<HTMLButtonElement>('[data-treatflavor]').forEach((btn) => {
    const isActive = btn.dataset.treatflavor === treatFlavor;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });
  if (treatFedBadgeEl) {
    const fedCount = typeof settings.treatFedCount === 'number' && Number.isFinite(settings.treatFedCount)
      ? Math.max(0, Math.floor(settings.treatFedCount))
      : 0;
    treatFedBadgeEl.textContent = t('menu.treat_fed_count', { count: fedCount });
    treatFedBadgeEl.classList.toggle('hidden', fedCount <= 0);
  }

  syncInteractCollapseUI();

  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  renderBreedPills();

  const renderMode = settings.renderMode === '2d' ? '2d' : '3d';
  const collarColor =
    settings.collarColor === 'red' ||
    settings.collarColor === 'blue' ||
    settings.collarColor === 'pink' ||
    settings.collarColor === 'green'
      ? settings.collarColor
      : 'none';
  document.querySelectorAll<HTMLButtonElement>('[data-rendermode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.rendermode === renderMode);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-collar]').forEach((btn) => {
    const isActive = btn.dataset.collar === collarColor;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });

  const isNonCat = isNonCatBreedId(settings.catBreed);
  const curBreedId = (settings.catBreed || 'black').trim();
  const activeTagEntry: CatNameTagEntry = resolveCatNameTagEntry(
    curBreedId,
    settings.catNameTags,
    activeCat?.name,
    activeCat?.builtin !== false,
  );
  const breedSwitched = lastSyncedTagBreed !== curBreedId;
  lastSyncedTagBreed = curBreedId;

  const isDafeiyu = settings.catBreed === 'dafeiyu';
  const isNaiwa = settings.catBreed === 'naiwa';
  // DaFeiYu is 2D-only and Naiwa is 3D-only — hide render mode switcher (and its divider) for both!
  document.getElementById('render-mode-row')?.classList.toggle('hidden', isNonCat || isWin7UlwMode);
  document.getElementById('render-mode-divider')?.classList.toggle('hidden', isNonCat || isWin7UlwMode);
  document.getElementById('treat-card')?.classList.toggle('hidden', isNonCat);
  // Naiwa wears 3D hats/glasses in Plaza Accessories + unlocked Golden Crown / Knitted Santa Hat in style-card
  document
    .getElementById('style-card')
    ?.classList.toggle('hidden', isNaiwa && !fishingState.crownUnlocked && !knittingState.santaHatUnlocked);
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
  document.querySelectorAll<HTMLButtonElement>('[data-tagmat]').forEach((btn) => {
    const isActive = btn.dataset.tagmat === activeTagEntry.material;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', isActive ? 'true' : 'false');
  });

  const headphoneMode =
    settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
      ? settings.headphoneMode
      : 'off';
  document.querySelectorAll<HTMLButtonElement>('[data-headphonemode]').forEach((btn) => {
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
  document.querySelectorAll<HTMLButtonElement>('[data-tabletmode]').forEach((btn) => {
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
  document.querySelectorAll<HTMLButtonElement>('[data-gamepadmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.gamepadmode === gamepadMode);
  });

  const eyeGazeMode: 'screen' | 'window' = settings.eyeGazeMode === 'window' ? 'window' : 'screen';
  document.querySelectorAll<HTMLButtonElement>('[data-eyegazemode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.eyegazemode === eyeGazeMode);
  });
  const hoverFadeMode: 'off' | 'ctrl' | 'locked' =
    settings.hoverFadeMode === 'ctrl' || settings.hoverFadeMode === 'locked'
      ? settings.hoverFadeMode
      : 'off';
  document.querySelectorAll<HTMLButtonElement>('[data-hoverfade]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.hoverfade === hoverFadeMode);
  });
  document.getElementById('eye-gaze-row')?.classList.toggle('hidden', isDafeiyu);
  document.getElementById('eye-gaze-divider')?.classList.toggle('hidden', isDafeiyu);
  const gamepadRowEl = document.getElementById('gamepad-row');
  if (gamepadRowEl) {
    gamepadRowEl.classList.toggle('hidden', isNonCat);
  }

  syncFishingUI();
  syncInlineWardrobe();

  const headerEl = document.getElementById('menu-header');
  if (headerEl && activeCat) {
    headerEl.textContent = formatHeaderCatName(activeCat);
    headerEl.style.color = activeCat.accentColor || '#c8f538';
  }
  if (wardrobeCurrentCharEl && activeCat) {
    wardrobeCurrentCharEl.textContent = formatBreedPillLabel(activeCat);
  }

  if (!updateBusy) {
    renderFooterUpdateState();
  }
}

async function applySettingsPatch(patch: Partial<AppSettings>): Promise<void> {
  const seq = ++settingsPatchSeq;
  settings = { ...settings, ...patch };
  syncUI();
  if (!inTauriMode) return;
  try {
    const updated = await invoke<AppSettings>('update_settings', { patch: settings });
    if (seq !== settingsPatchSeq) return;
    settings = updated;
    syncUI();
  } catch (err) {
    console.error('Failed to update settings:', err);
  }
}

let autostartBusy = false;

async function applyAutostartMode(nextAutostart: boolean, nextAdmin: boolean): Promise<void> {
  if (autostartBusy) return;
  autostartBusy = true;
  if (swAutostartEl) swAutostartEl.disabled = true;
  if (swAutostartAdminEl) swAutostartAdminEl.disabled = true;
  try {
    const updated = await invoke<AppSettings>('set_autostart_mode', {
      autostart: nextAutostart,
      autostartAdmin: nextAutostart && nextAdmin,
    });
    settings = { ...settings, ...updated };
    syncUI();
  } catch (err) {
    // UAC cancelled or OS denied: refresh UI from honest backend state
    console.warn('Autostart mode change aborted:', err);
    syncUI();
  } finally {
    autostartBusy = false;
    if (swAutostartEl) swAutostartEl.disabled = false;
    if (swAutostartAdminEl) swAutostartAdminEl.disabled = false;
  }
}

async function copyText(text: string): Promise<void> {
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

async function copyMcpConfig(): Promise<void> {
  const hint = document.getElementById('mcp-copy-hint');
  try {
    const jsonText = await invoke<string>('get_mcp_config');
    await copyText(jsonText);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.copy_mcp');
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
    await copyText(jsonText);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.copy_hooks');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Agent hooks config:', err);
  }
}

async function copyObsUrl(): Promise<void> {
  const hint = document.getElementById('obs-copy-hint');
  try {
    if (!settings.obsEnabled) {
      await applySettingsPatch({ obsEnabled: true });
    }
    const url = await invoke<string>('get_obs_url');
    await copyText(url);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.classList.remove('copied');
        hint.textContent = t('menu.obs_hint');
      }, 2000);
    }
  } catch (err) {
    console.error('Failed to copy OBS url:', err);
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
        hint.textContent = t('menu.desktop_shortcut_short');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to create shortcut:', err);
    if (hint) {
      hint.textContent = '✕';
      setTimeout(() => {
        hint.textContent = t('menu.desktop_shortcut_short');
      }, 1800);
    }
  }
}

async function triggerManualUpdateCheck(): Promise<void> {
  if (updateBusy) return;
  if (cachedUpdateInfo?.hasUpdate) {
    if (cachedUpdateInfo.downloadUrl) {
      updateBusy = true;
      renderFooterUpdateState(t('menu.checking_short'), true);
      closeMenu();
      try {
        await invoke('install_update', { info: cachedUpdateInfo });
      } catch {
        updateBusy = false;
        renderFooterUpdateState();
      }
      return;
    }
    const openUrl = cachedUpdateInfo.changelogUrl || cachedUpdateInfo.releaseUrl;
    if (openUrl) {
      void invoke('open_release_page', { url: openUrl });
      closeMenu();
      return;
    }
  }

  updateBusy = true;
  renderFooterUpdateState(t('menu.checking_short'), false);
  try {
    const info = await invoke<UpdateInfo>('check_for_update');
    updateBusy = false;
    if (info.hasUpdate) {
      cachedUpdateInfo = info;
      renderFooterUpdateState(`⬆ ${t('menu.update_ready', { ver: info.latestVersion })}`, true);
    } else {
      cachedUpdateInfo = info;
      renderFooterUpdateState(`✓ v${info.currentVersion}`, false);
      setTimeout(() => {
        renderFooterUpdateState();
      }, 2200);
    }
  } catch {
    updateBusy = false;
    renderFooterUpdateState(t('menu.update_retry'), false);
    setTimeout(() => {
      renderFooterUpdateState();
    }, 2200);
  }
}

async function bootstrap(): Promise<void> {
  if (!isWindowsPlatform()) {
    const shortcutBtn = document.getElementById('btn-desktop-shortcut');
    if (shortcutBtn) shortcutBtn.classList.add('hidden');
    const actionRow = document.getElementById('sys-action-row');
    if (actionRow) actionRow.classList.add('single-action');
  }

  let resolveInitReady!: () => void;
  const initReadyPromise = new Promise<void>((resolve) => {
    resolveInitReady = resolve;
  });

  // Register menu click delegation immediately so fast clicks right after side-menu
  // recreation (post 25s idle destroy) are queued behind initial IPC load rather than dropped.
  menuEl.addEventListener('click', (e) => {
    const tabBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
    if (tabBtn) {
      const next = tabBtn.dataset.tab;
      if (next === 'appearance' || next === 'interact' || next === 'system') {
        switchTab(next);
      }
      return;
    }

    const collapseBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-collapse-toggle]');
    if (collapseBtn) {
      const section = collapseBtn.dataset.collapseToggle as InteractSectionId | undefined;
      if (section && section in interactCollapsed) {
        interactCollapsed[section] = !interactCollapsed[section];
        saveInteractCollapsed(interactCollapsed);
        syncInteractCollapseUI();
      }
      return;
    }

    const target = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-action], [data-emotion], [data-treatflavor], [data-fishrule], [data-fishreel], [data-fishplay], [data-breed], [data-rendermode], [data-collar], [data-tagmat], [data-headphonemode], [data-tabletmode], [data-gamepadmode], [data-eyegazemode], [data-hoverfade], [data-kblayout], [data-kborient], [data-pointer], [data-finish], [data-tailmode], [data-fpscap], [data-livechroma]',
    );
    if (!target) return;

    void initReadyPromise.then(() => {
      const fishRuleAttr = target.dataset.fishrule;
      if (fishRuleAttr === 'casual' || fishRuleAttr === 'focus') {
        fishingState.ruleMode = fishRuleAttr;
        fishingState.typingCountEnabled = fishRuleAttr === 'focus';
        syncFishingUI();
        void sendFishingCommand({ action: 'set-rule-mode', mode: fishRuleAttr });
        return;
      }

      const fishReelAttr = target.dataset.fishreel;
      if (fishReelAttr === 'bar' || fishReelAttr === 'wheel') {
        fishingState.reelMode = fishReelAttr;
        syncFishingUI();
        void sendFishingCommand({ action: 'set-reel-mode', mode: fishReelAttr });
        return;
      }

      const fishPlayAttr = target.dataset.fishplay;
      if (fishPlayAttr === 'companion' || fishPlayAttr === 'manual') {
        fishingState.playMode = fishPlayAttr;
        syncFishingUI();
        void sendFishingCommand({ action: 'set-play-mode', mode: fishPlayAttr });
        return;
      }

      const treatFlavorAttr = target.dataset.treatflavor;
      if (
        treatFlavorAttr === 'chicken' ||
        treatFlavorAttr === 'salmon' ||
        treatFlavorAttr === 'lobster'
      ) {
        void applySettingsPatch({ treatFlavor: treatFlavorAttr });
        return;
      }

      const emotionAttr = target.dataset.emotion;
      if (emotionAttr) {
        target.classList.add('is-fired');
        window.setTimeout(() => target.classList.remove('is-fired'), 180);
        void invoke('trigger_pet_emotion', { emotion: emotionAttr }).catch(() => {});
        return;
      }

      const liveChromaAttr = target.dataset.livechroma;
      if (liveChromaAttr === 'blue' || liveChromaAttr === 'green' || liveChromaAttr === 'magenta') {
        void applySettingsPatch({ liveChromaColor: liveChromaAttr });
        return;
      }

      const fpsAttr = target.dataset.fpscap;
      if (fpsAttr === '0' || fpsAttr === '30' || fpsAttr === '60') {
        void applySettingsPatch({ fpsCap: fpsAttr === '30' ? 30 : fpsAttr === '60' ? 60 : 0 });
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
        return;
      }

      const kbOrientAttr = target.dataset.kborient;
      if (kbOrientAttr === 'cat' || kbOrientAttr === 'viewer') {
        void applySettingsPatch({ keyboardOrientation: kbOrientAttr });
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
        const patch: Partial<AppSettings> = { catBreed: breedAttr };
        if (breedAttr === 'naiwa') patch.renderMode = '3d';
        void applySettingsPatch(patch);
        return;
      }

      switch (target.dataset.action) {
        case 'toggle-privacy':
          void applySettingsPatch({ privacyPasswordGuard: !(settings.privacyPasswordGuard !== false) });
          break;
        case 'toggle-bubbles':
          void applySettingsPatch({ showKeyBubbles: !settings.showKeyBubbles });
          break;
        case 'toggle-lock':
          void applySettingsPatch({ clickThroughLocked: !settings.clickThroughLocked });
          closeMenu();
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
        case 'toggle-mute': {
          const curVol = normalizeVolume(settings.soundVolume);
          const currentlyMuted = Boolean(settings.soundMuted) || curVol <= 0.001;
          if (currentlyMuted) {
            const nextVol = curVol <= 0.001 ? 0.5 : curVol;
            void invoke('preview_sound_volume', { volume: nextVol, muted: false }).catch(() => {});
            void applySettingsPatch({ soundMuted: false, soundVolume: nextVol });
          } else {
            void invoke('preview_sound_volume', { volume: curVol, muted: true }).catch(() => {});
            void applySettingsPatch({ soundMuted: true });
          }
          break;
        }
        case 'toggle-expression-hotkeys':
          void applySettingsPatch({ expressionHotkeys: !(settings.expressionHotkeys !== false) });
          break;
        case 'toggle-top':
          void applySettingsPatch({ alwaysOnTop: !settings.alwaysOnTop });
          break;
        case 'restore-pet-status':
          void invoke<PetRuntimeStatus>('set_pet_visible_from_menu', { visible: true })
            .then((next) => {
              petRuntimeStatus = next;
              syncPetRuntimeUI();
            })
            .catch(() => {});
          break;
        case 'toggle-pet-visible': {
          const currentlyVisible = petRuntimeStatus.visible && !petRuntimeStatus.pausedGuard;
          void invoke<PetRuntimeStatus>('set_pet_visible_from_menu', {
            visible: !currentlyVisible,
          })
            .then((next) => {
              petRuntimeStatus = next;
              syncPetRuntimeUI();
            })
            .catch(() => {});
          break;
        }
        case 'toggle-pause-guard':
          void invoke<PetRuntimeStatus>('toggle_pause_guard_from_menu')
            .then((next) => {
              petRuntimeStatus = next;
              syncPetRuntimeUI();
            })
            .catch(() => {});
          break;
        case 'toggle-yield-fullscreen':
          void applySettingsPatch({ yieldOnFullscreen: !settings.yieldOnFullscreen });
          break;
        case 'toggle-autostart':
          void applyAutostartMode(!settings.autostart, false);
          break;
        case 'toggle-autostart-admin':
          if (adminStatus.supported) {
            void applyAutostartMode(true, !(settings.autostart && settings.autostartAdmin));
          }
          break;
        case 'toggle-obs': {
          const nextObs = !settings.obsEnabled;
          void applySettingsPatch({
            obsEnabled: nextObs,
            obsHidePet: nextObs ? settings.obsHidePet : false,
          });
          break;
        }
        case 'copy-obs':
          void copyObsUrl();
          break;
        case 'toggle-obs-hide': {
          const nextHide = !settings.obsHidePet;
          void applySettingsPatch({ obsHidePet: nextHide });
          if (nextHide) {
            closeMenu();
          }
          break;
        }
        case 'toggle-live-capture': {
          const nextLive = !settings.liveCaptureEnabled;
          void applySettingsPatch({
            liveCaptureEnabled: nextLive,
            liveHidePet: nextLive ? Boolean(settings.liveHidePet) : false,
          });
          break;
        }
        case 'toggle-live-hide': {
          const nextHide = !settings.liveHidePet;
          void applySettingsPatch({ liveHidePet: nextHide });
          if (nextHide) {
            closeMenu();
          }
          break;
        }
        case 'toggle-mcp':
          void applySettingsPatch({ mcpEnabled: !settings.mcpEnabled });
          break;
        case 'toggle-switch-animation':
          void applySettingsPatch({ laoWuHandover: settings.laoWuHandover === false });
          break;
        case 'copy-mcp':
          void copyMcpConfig();
          break;
        case 'copy-hooks':
          void copyAgentHooksConfig();
          break;
        case 'open-wardrobe':
          void invoke('open_wardrobe_window').catch(() => {});
          break;
        case 'open-tail-picker':
          void invoke('open_tail_picker_from_menu');
          break;
        case 'toggle-fishing':
          void sendFishingCommand({ action: fishingState.active ? 'stop' : 'start' });
          break;
        case 'toggle-fishing-typing': {
          const nextMode: FishingRuleMode = fishingState.ruleMode === 'focus' ? 'casual' : 'focus';
          fishingState.ruleMode = nextMode;
          fishingState.typingCountEnabled = nextMode === 'focus';
          syncFishingUI();
          void sendFishingCommand({ action: 'set-rule-mode', mode: nextMode });
          break;
        }
        case 'feed-treat': {
          if (isNonCatBreedId(settings.catBreed)) break;
          const flavor = normalizeTreatFlavor(settings.treatFlavor);
          if (fishingState.treatBag[flavor] >= 1 || fishingState.ingredients[flavor] >= 1) {
            void sendFishingCommand({ action: 'feed-treat', flavor });
          } else {
            // If current flavor is empty, auto-expand the flavor drawer so user can switch or see stock
            interactCollapsed.treat = false;
            saveInteractCollapsed(interactCollapsed);
            syncInteractCollapseUI();
          }
          break;
        }
        case 'toggle-wear-crown':
          if (fishingState.crownUnlocked) {
            const nextWear = !fishingState.wearCrown;
            fishingState.wearCrown = nextWear;
            if (nextWear && knittingState.wearSantaHat) {
              knittingState = { ...knittingState, wearSantaHat: false };
              broadcastKnittingState(knittingState);
            }
            syncFishingUI();
            syncInteractCollapseUI();
            void sendFishingCommand({ action: 'toggle-crown', wear: nextWear });
          }
          break;
        case 'toggle-wear-santa-hat':
          if (knittingState.santaHatUnlocked) {
            const nextWear = !knittingState.wearSantaHat;
            knittingState = { ...knittingState, wearSantaHat: nextWear };
            if (nextWear && fishingState.wearCrown) {
              fishingState.wearCrown = false;
              void sendFishingCommand({ action: 'toggle-crown', wear: false });
            }
            broadcastKnittingState(knittingState);
            syncFishingUI();
            syncInteractCollapseUI();
          }
          break;
        case 'toggle-gold-rod':
          if (fishingState.goldRodUnlocked || fishingState.crownUnlocked) {
            const nextUse = !fishingState.useGoldRod;
            fishingState.goldRodUnlocked = true;
            fishingState.useGoldRod = nextUse;
            syncFishingUI();
            void sendFishingCommand({ action: 'toggle-gold-rod', use: nextUse });
          }
          break;
        case 'restart-admin':
          if (adminStatus.supported && !adminStatus.elevated) {
            closeMenu();
            void invoke('restart_as_admin').catch(() => {});
          }
          break;
        case 'mac-input-diag':
          if (adminStatus.macInputDiag) {
            closeMenu();
            void invoke('diagnose_macos_input').catch(() => {});
          }
          break;
        case 'wayland-input-hint':
          if (adminStatus.linuxWaylandInputHint) {
            const cmd = 'sudo usermod -aG input "$USER"';
            const copyPromise = navigator.clipboard?.writeText
              ? navigator.clipboard.writeText(cmd)
              : Promise.resolve().then(() => {
                  const ta = document.createElement('textarea');
                  ta.value = cmd;
                  ta.style.position = 'fixed';
                  ta.style.opacity = '0';
                  document.body.appendChild(ta);
                  ta.select();
                  document.execCommand('copy');
                  document.body.removeChild(ta);
                });
            void copyPromise.then(() => {
              if (macInputDiagLabelEl) {
                macInputDiagLabelEl.textContent = `✓ ${t('menu.copied_hint')} (${cmd})`;
                window.setTimeout(() => {
                  if (macInputDiagLabelEl && adminStatus.linuxWaylandInputHint) {
                    macInputDiagLabelEl.textContent = t('menu.wayland_input_hint');
                  }
                }, 2600);
              }
            }).catch(() => {});
          }
          break;
        case 'desktop-shortcut':
          void createDesktopShortcut();
          break;
        case 'reset-pos':
          void invoke('reset_position');
          closeMenu();
          break;
        case 'check-update':
          void triggerManualUpdateCheck();
          break;
        case 'open-update-changelog': {
          const url =
            cachedUpdateInfo?.changelogUrl ||
            cachedUpdateInfo?.releaseUrl ||
            'https://github.com/qianyiai/KuroCat/releases/latest';
          void invoke('open_release_page', { url });
          closeMenu();
          break;
        }
        case 'quit':
          void invoke('quit_app');
          break;
      }
    });
  });

  if (langSelectEl) {
    langSelectEl.addEventListener('change', () => {
      void initReadyPromise.then(() => {
        void applySettingsPatch({ language: normalizeLanguageSetting(langSelectEl.value) });
      });
    });
  }

  document.querySelectorAll<HTMLSelectElement>('[data-obs-eye-anchor-select]').forEach((sel) => {
    sel.addEventListener('change', () => {
      void initReadyPromise.then(() => {
        void applySettingsPatch({ obsEyeAnchor: normalizeObsEyeAnchor(sel.value) });
      });
    });
  });

  if (displaySelectEl) {
    displaySelectEl.addEventListener('change', () => {
      syncDisplaySelectTooltip();
      const nextId = displaySelectEl.value || null;
      void initReadyPromise.then(() =>
        invoke<DisplaySelectorState>('select_display_from_menu', { displayId: nextId })
          .then((next) => {
            displaySelectorState = next;
            syncDisplaySelectorUI();
          })
          .catch(() => {}),
      );
    });
  }

  const commitNameTagInput = (immediate: boolean) => {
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
      const nextTags: CatNameTagMap = {
        ...(settings.catNameTags ?? {}),
        [curId]: { ...curEntry, name: clean },
      };
      const patch: Partial<AppSettings> = { catNameTags: nextTags };
      if (clean.length > 0 && curCollar === 'none') {
        patch.collarColor = 'red';
      }
      void initReadyPromise.then(() => applySettingsPatch(patch));
    };
    if (immediate) {
      flush();
    } else {
      nameTagDebounceTimer = window.setTimeout(flush, 150);
    }
  };

  nameTagSwitch?.addEventListener('change', () => {
    const hidden = !nameTagSwitch.checked;
    void initReadyPromise.then(() => {
      const id = settings.catBreed || 'black';
      const cat = catList.find((c) => c.id === id);
      const entry = resolveCatNameTagEntry(id, settings.catNameTags, cat?.name, cat?.builtin !== false);
      return applySettingsPatch({
        catNameTags: { ...settings.catNameTags, [id]: { ...entry, hidden } },
      });
    });
  });

  if (nameTagInputEl) {
    nameTagInputEl.addEventListener('compositionstart', () => {
      nameTagComposing = true;
    });
    nameTagInputEl.addEventListener('compositionend', () => {
      nameTagComposing = false;
      commitNameTagInput(true);
    });
    nameTagInputEl.addEventListener('input', () => {
      if (nameTagComposing) {
        if (nameTagClearBtnEl) {
          nameTagClearBtnEl.classList.toggle('hidden', nameTagInputEl.value.trim().length === 0);
        }
        return;
      }
      commitNameTagInput(false);
    });
    nameTagInputEl.addEventListener('blur', () => {
      if (nameTagComposing) return;
      const clean = sanitizeTagName(nameTagInputEl.value);
      nameTagInputEl.value = clean;
      commitNameTagInput(true);
    });
    nameTagInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing && !nameTagComposing) {
        e.preventDefault();
        const clean = sanitizeTagName(nameTagInputEl.value);
        nameTagInputEl.value = clean;
        commitNameTagInput(true);
        nameTagInputEl.blur();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (!e.isComposing && !nameTagComposing) {
          nameTagInputEl.blur();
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
      void initReadyPromise.then(() =>
        applySettingsPatch({
          catNameTags: {
            ...(settings.catNameTags ?? {}),
            [curId]: { ...curEntry, name: '' },
          },
        }),
      );
    });
  }

  let inTauri = true;
  let loadedWardrobeState: WardrobeState | null = null;
  try {
    const [
      loadedSettings,
      loadedCats,
      loadedWardrobe,
      ver,
      cachedUpd,
      resolvedLoc,
      loadedAdmin,
      loadedRuntime,
      loadedDisplays,
      loadedFishing,
    ] = await Promise.all([
      invoke<AppSettings>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<WardrobeState | null>('get_wardrobe_state').catch(() => null),
      invoke<string>('get_app_version'),
      invoke<UpdateInfo | null>('get_cached_update_info').catch(() => null),
      invoke<string>('get_resolved_locale').catch(() => ''),
      invoke<AdminStatus>('get_admin_status').catch(() => ({ supported: false, elevated: false })),
      invoke<PetRuntimeStatus>('get_pet_runtime_status').catch(() => ({
        visible: true,
        pausedGuard: false,
      })),
      invoke<DisplaySelectorState>('get_display_selector_state').catch(() => ({
        supported: false,
        selectedId: null,
        displays: [],
      })),
      invoke<FishingSnapshot | null>('get_fishing_state').catch(() => null),
    ]);
    settings = loadedSettings;
    loadedWardrobeState = loadedWardrobe;
    adminStatus = loadedAdmin;
    petRuntimeStatus = loadedRuntime;
    displaySelectorState = loadedDisplays;
    if (loadedFishing) {
      applyFishingSnapshot(loadedFishing);
    }
    // Smart default tab: idle -> Appearance (2-click cat switch); active fishing -> Interact (2-click stop/adjust)
    activeTab = fishingState.active ? 'interact' : 'appearance';
    const filterRemovedBuiltins = (list: CatSkinConfig[]) =>
      list.filter(
        (c) =>
          c.builtin === false ||
          (c.id !== 'silver-shaded' && c.id !== 'maodie' && c.id !== 'banana-cat' && c.id !== 'doge'),
      );
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = filterRemovedBuiltins(loadedCats);
    }
    if (ver) {
      currentAppVersion = ver;
    }
    if (cachedUpd) {
      cachedUpdateInfo = cachedUpd;
    }
    if (resolvedLoc) {
      resolvedBackendLocale = resolvedLoc;
    }
  } catch (err) {
    inTauri = false;
    console.warn('Running menu outside Tauri IPC:', err);
    // Allow static browser layout verification via ?lang=en-US&tab=fishing&fishing=1&crown=1
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get('lang');
    if (qLang) {
      settings.language = qLang;
      setActiveLocale(settings.language, resolvedBackendLocale);
    }
    if (params.get('obs') === '1') settings.obsEnabled = true;
    if (params.get('live') === '1') settings.liveCaptureEnabled = true;
    if (params.get('mcp') === '0') settings.mcpEnabled = false;
    const qTail = params.get('tail');
    if (qTail === 'smart' || qTail === 'custom' || qTail === 'edge' || qTail === 'off') {
      settings.tailKeyMode = qTail;
    }
    const qBreed = params.get('breed');
    if (qBreed) settings.catBreed = qBreed;
    const qMode = params.get('mode');
    if (qMode === '2d' || qMode === '3d') settings.renderMode = qMode;
    const qCollar = params.get('collar');
    if (
      qCollar === 'none' ||
      qCollar === 'red' ||
      qCollar === 'blue' ||
      qCollar === 'pink' ||
      qCollar === 'green'
    ) {
      settings.collarColor = qCollar;
    }
    const qNameTag = params.get('nametag');
    const qTagMat = params.get('tagmat');
    if (qNameTag !== null || isNameTagMaterial(qTagMat)) {
      const targetId = (settings.catBreed || 'black').trim();
      const baseEntry = resolveCatNameTagEntry(targetId, settings.catNameTags);
      const nextName = qNameTag !== null ? sanitizeTagName(qNameTag) : baseEntry.name;
      const nextMat = isNameTagMaterial(qTagMat) ? qTagMat : baseEntry.material;
      settings.catNameTags = {
        ...(settings.catNameTags ?? {}),
        [targetId]: { name: nextName, material: nextMat },
      };
      if (nextName && settings.collarColor === 'none') {
        settings.collarColor = 'red';
      }
    }
    const qTab = params.get('tab');
    if (qTab === 'appearance' || qTab === 'interact' || qTab === 'system') {
      activeTab = qTab;
    } else if (qTab === 'fishing') {
      activeTab = 'interact';
    }
    if (params.get('muted') === '1') settings.soundMuted = true;
    const qVol = params.get('vol');
    if (qVol !== null && Number.isFinite(Number(qVol))) {
      settings.soundVolume = normalizeVolume(Number(qVol));
    }
    if (params.get('collapsed') === '1') breedCollapsed = true;
    if (params.get('startup') === '1') interactCollapsed.startup = false;
    if (params.get('admin') === '1') adminStatus = { supported: true, elevated: false };
    const qFed = params.get('fed');
    if (qFed !== null && Number.isFinite(Number(qFed))) {
      settings.treatFedCount = Math.max(0, Math.floor(Number(qFed)));
    }
    const qFlavor = params.get('flavor');
    if (qFlavor === 'chicken' || qFlavor === 'salmon' || qFlavor === 'lobster') {
      settings.treatFlavor = qFlavor;
    }
    if (params.get('fishing') === '1') fishingState.active = true;
    const qCasts = params.get('casts');
    if (qCasts !== null && Number.isFinite(Number(qCasts))) {
      fishingState.fishingCasts = Math.max(0, Math.floor(Number(qCasts)));
    }
    const qTyping = params.get('typing');
    if (qTyping !== null && Number.isFinite(Number(qTyping))) {
      fishingState.typingProgress = Math.max(0, Math.floor(Number(qTyping)));
    }
    const qRule = params.get('rule');
    const qTypingOn = params.get('typingOn');
    if (qRule === 'focus' || qTypingOn === '1' || qTypingOn === 'true') {
      fishingState.ruleMode = 'focus';
      fishingState.typingCountEnabled = true;
    } else if (qRule === 'casual') {
      fishingState.ruleMode = 'casual';
      fishingState.typingCountEnabled = false;
    }
    const qCrown = params.get('crown');
    if (qCrown === '1') {
      fishingState.crownUnlocked = true;
      fishingState.wearCrown = true;
      fishingState.goldRodUnlocked = true;
      fishingState.useGoldRod = true;
      fishingState.dexCounts.crown = 1;
    } else if (qCrown === 'unlocked') {
      fishingState.crownUnlocked = true;
      fishingState.wearCrown = false;
      fishingState.goldRodUnlocked = true;
      fishingState.useGoldRod = true;
      fishingState.dexCounts.crown = 1;
    }
    const qSanta = params.get('santa');
    if (qSanta === '1') {
      knittingState = { ...knittingState, totalSeconds: KNITTING_TARGET_SECONDS, santaHatUnlocked: true, wearSantaHat: true, santaHatBubbleDismissed: true };
    } else if (qSanta === 'unlocked') {
      knittingState = { ...knittingState, totalSeconds: KNITTING_TARGET_SECONDS, santaHatUnlocked: true, wearSantaHat: false, santaHatBubbleDismissed: true };
    } else if (qSanta === 'knitting') {
      knittingState = { ...knittingState, totalSeconds: Math.round(KNITTING_TARGET_SECONDS * 0.48), santaHatUnlocked: false, wearSantaHat: false, santaHatBubbleDismissed: false };
    }
    const qIng = params.get('ing');
    if (qIng) {
      const [c, s, l] = qIng.split(',').map((v) => Math.max(0, Math.floor(Number(v) || 0)));
      fishingState.treatBag = { chicken: c ?? 0, salmon: s ?? 0, lobster: l ?? 0 };
      fishingState.dexCounts.drumstick = Math.max(fishingState.dexCounts.drumstick, c ?? 0);
      fishingState.dexCounts.salmon = Math.max(fishingState.dexCounts.salmon, s ?? 0);
      fishingState.dexCounts.lobster = Math.max(fishingState.dexCounts.lobster, l ?? 0);
    }
    const qBag = params.get('bag');
    if (qBag) {
      const [c, s, l] = qBag.split(',').map((v) => Math.max(0, Math.floor(Number(v) || 0)));
      fishingState.treatBag = { chicken: c ?? 0, salmon: s ?? 0, lobster: l ?? 0 };
    }
    // Populate built-in characters (+ optional ?custom=N for multi-skin layout verification outside Tauri)
    catList = [
      ...DEFAULT_BUILTIN_CATS.slice(0, 2),
      { ...DEFAULT_BUILTIN_CATS[0], id: 'orange-tabby', name: '大橘猫', emoji: '🍊', furColor: '#e89844', accentColor: '#ff9f43', builtin: true },
      { ...DEFAULT_BUILTIN_CATS[0], id: 'calico', name: '三花猫', emoji: '🌸', furColor: '#fbf7f0', accentColor: '#ff7eb3', builtin: true },
      { ...DEFAULT_BUILTIN_CATS[0], id: 'tuxedo', name: '奶牛猫', emoji: '🐄', furColor: '#1a1b1f', accentColor: '#d0d7de', builtin: true },
      { ...DEFAULT_BUILTIN_CATS[0], id: 'siamese', name: '暹罗猫', emoji: '☕', furColor: '#eee5d8', accentColor: '#c9a679', builtin: true },
      ...DEFAULT_BUILTIN_CATS.slice(2),
    ];
    const customN = Math.max(0, Math.min(24, Number(params.get('custom') || '0') || 0));
    for (let i = 1; i <= customN; i++) {
      catList.push({
        ...DEFAULT_BUILTIN_CATS[0],
        id: `custom-pet-${i}`,
        name: `定制萌宠 ${i}`,
        emoji: i % 2 === 0 ? '🦊' : '🐯',
        furColor: i % 3 === 0 ? '#7ec8e3' : i % 3 === 1 ? '#f4a261' : '#e76f51',
        accentColor: '#c8f538',
        builtin: false,
      });
    }
  }
  inTauriMode = inTauri;
  initInlineWardrobe({
    isTauri: () => inTauriMode,
    getCatBreed: () => settings.catBreed || 'black',
    getRenderMode: () => (isWin7UlwMode || settings.renderMode === '2d' ? '2d' : '3d'),
    onAppliedSkin: (nextSettings, nextWardrobe) => {
      if (nextSettings && typeof nextSettings === 'object') {
        settings = nextSettings as AppSettings;
      }
      setInlineWardrobeState(nextWardrobe);
      syncUI();
    },
    onRefreshRequested: async () => {
      if (!inTauriMode) return;
      try {
        const [latestSettings, latestCats, latestWardrobe] = await Promise.all([
          invoke<AppSettings>('get_settings'),
          invoke<CatSkinConfig[]>('get_cats'),
          invoke<WardrobeState | null>('get_wardrobe_state').catch(() => null),
        ]);
        settings = latestSettings;
        if (Array.isArray(latestCats) && latestCats.length > 0) {
          catList = latestCats.filter(
            (c) =>
              c.builtin === false ||
              (c.id !== 'silver-shaded' && c.id !== 'maodie' && c.id !== 'banana-cat' && c.id !== 'doge'),
          );
        }
        if (latestWardrobe) setInlineWardrobeState(latestWardrobe);
        syncUI();
      } catch {}
    },
  });
  if (loadedWardrobeState) {
    setInlineWardrobeState(loadedWardrobeState);
  }
  await setActiveLocaleAsync(settings.language, resolvedBackendLocale);
  onLocaleLoaded(() => {
    syncUI();
    renderFooterUpdateState();
  });
  syncUI();
  renderFooterUpdateState();
  switchTab(activeTab);
  resolveInitReady();

  if (btnBreedCollapseEl) {
    btnBreedCollapseEl.addEventListener('click', (e) => {
      e.stopPropagation();
      breedCollapsed = !breedCollapsed;
      saveBreedCollapsed(breedCollapsed);
      if (!breedCollapsed) {
        shouldScrollActiveBreed = true;
      }
      renderBreedPills();
    });
  }

  if (inTauri) {
    const [isWin7, hkStatus] = await Promise.all([
      invoke<boolean>('is_win7_ulw_mode').catch(() => false),
      invoke<string>('get_pause_hotkey_status').catch(() => 'active'),
    ]);
    if (hkStatus === 'conflict' || hkStatus === 'disabled' || hkStatus === 'active') {
      pauseHotkeyStatus = hkStatus;
    }
    if (isWin7) {
      isWin7UlwMode = true;
      document.documentElement.classList.add('win7-ulw-mode');
    }
    syncUI();
    if (isMacPlatform()) {
      await listen<boolean>('kuro-trackpad-unavailable', (ev) => {
        padUnavailable = ev.payload;
        syncUI();
      });
      padUnavailable = await invoke<boolean>('trackpad_unavailable').catch(() => false);
      syncUI();
    }
  }

  document.getElementById('btn-close-menu')?.addEventListener('click', () => closeMenu());

  if (btnPauseHotkeyEl) {
    btnPauseHotkeyEl.addEventListener('click', (e) => {
      e.stopPropagation();
      recordingPauseHotkey = !recordingPauseHotkey;
      renderPauseHotkeyUI();
    });
  }

  if (btnPauseHotkeyClearEl) {
    btnPauseHotkeyClearEl.addEventListener('click', (e) => {
      e.stopPropagation();
      recordingPauseHotkey = false;
      pauseHotkeyStatus = 'disabled';
      void applySettingsPatch({ pauseHotkey: '' });
      renderPauseHotkeyUI();
    });
  }

  window.addEventListener('blur', () => {
    if (recordingPauseHotkey) {
      recordingPauseHotkey = false;
      renderPauseHotkeyUI();
    }
  });

  // Disable the browser's default right-click menu on the menu page (#237),
  // while keeping native copy/paste context menus inside text inputs.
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

  window.addEventListener('click', (e) => {
    if (
      recordingPauseHotkey &&
      e.target instanceof Node &&
      !btnPauseHotkeyEl?.contains(e.target) &&
      !btnPauseHotkeyClearEl?.contains(e.target)
    ) {
      recordingPauseHotkey = false;
      renderPauseHotkeyUI();
    }
  });

  // Cross-platform browser accelerator blocker (macOS WKWebView & Linux WebKitGTK lack Windows SetAreBrowserAcceleratorKeysEnabled)
  window.addEventListener(
    'keydown',
    (e) => {
      if (recordingPauseHotkey) return;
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

  window.addEventListener('keydown', (e) => {
    if (recordingPauseHotkey) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        recordingPauseHotkey = false;
        renderPauseHotkeyUI();
        return;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        recordingPauseHotkey = false;
        pauseHotkeyStatus = 'disabled';
        void applySettingsPatch({ pauseHotkey: '' });
        renderPauseHotkeyUI();
        return;
      }
      const combo = normalizeKeyboardEventToPauseHotkey(e);
      if (combo) {
        recordingPauseHotkey = false;
        void applySettingsPatch({ pauseHotkey: combo });
        renderPauseHotkeyUI();
      }
      return;
    }
    if (
      e.key === 'Escape' &&
      !e.isComposing &&
      !nameTagComposing &&
      document.activeElement !== nameTagInputEl &&
      !isInlineTextInputFocused()
    ) {
      closeMenu();
    }
  });

  if (scaleSliderEl) {
    scaleSliderEl.addEventListener('pointerdown', () => {
      sliderDragging = true;
    });
    scaleSliderEl.addEventListener('input', () => {
      sliderDragging = true;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(scaleSliderEl.value) / 100));
      updateScaleSliderVisual(nextScale);
      void invoke('preview_scale', { scale: nextScale }).catch(() => {});
    });
    const commitSliderScale = () => {
      sliderDragging = false;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(scaleSliderEl.value) / 100));
      void applySettingsPatch({ scale: nextScale });
    };
    scaleSliderEl.addEventListener('change', commitSliderScale);
    scaleSliderEl.addEventListener('pointerup', () => {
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
    opacitySliderEl.addEventListener('pointerdown', () => {
      opacitySliderDragging = true;
    });
    opacitySliderEl.addEventListener('input', () => {
      opacitySliderDragging = true;
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(opacitySliderEl.value) / 100));
      updateOpacitySliderVisual(nextOpacity);
      void invoke('preview_opacity', { opacity: nextOpacity }).catch(() => {});
    });
    const commitSliderOpacity = () => {
      opacitySliderDragging = false;
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(opacitySliderEl.value) / 100));
      void applySettingsPatch({ opacity: nextOpacity });
    };
    opacitySliderEl.addEventListener('change', commitSliderOpacity);
    opacitySliderEl.addEventListener('pointerup', () => {
      opacitySliderDragging = false;
    });
  }

  if (opacityValueEl) {
    opacityValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      opacitySliderDragging = false;
      updateOpacitySliderVisual(1.0);
      void invoke('preview_opacity', { opacity: 1.0 }).catch(() => {});
      void applySettingsPatch({ opacity: 1.0 });
    });
  }

  if (volumeSliderEl) {
    volumeSliderEl.addEventListener('pointerdown', () => {
      volumeSliderDragging = true;
    });
    volumeSliderEl.addEventListener('input', () => {
      volumeSliderDragging = true;
      const nextVol = Math.max(0, Math.min(1, Number(volumeSliderEl.value) / 100));
      const nextMuted = nextVol <= 0.001;
      updateVolumeSliderVisual(nextVol, nextMuted);
      void invoke('preview_sound_volume', { volume: nextVol, muted: nextMuted }).catch(() => {});
    });
    const commitSliderVolume = () => {
      volumeSliderDragging = false;
      const nextVol = Math.max(0, Math.min(1, Number(volumeSliderEl.value) / 100));
      const nextMuted = nextVol <= 0.001;
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: nextMuted });
    };
    volumeSliderEl.addEventListener('change', commitSliderVolume);
    volumeSliderEl.addEventListener('pointerup', () => {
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
      void invoke('preview_sound_volume', { volume: nextVol, muted: false }).catch(() => {});
      void applySettingsPatch({ soundVolume: nextVol, soundMuted: false });
    });
  }

  if (!inTauri) return;

  await listen<AppSettings>('kuro-settings', (ev) => {
    const prevWinDisplayId = settings.windowsDisplayId ?? null;
    const prevMacDisplayId = settings.displayId ?? null;
    settings = ev.payload;
    const nextWinDisplayId = settings.windowsDisplayId ?? null;
    const nextMacDisplayId = settings.displayId ?? null;
    syncUI();
    if (
      prevWinDisplayId !== nextWinDisplayId ||
      prevMacDisplayId !== nextMacDisplayId
    ) {
      void invoke<DisplaySelectorState>('get_display_selector_state')
        .then((next) => {
          displaySelectorState = next;
          syncDisplaySelectorUI();
        })
        .catch(() => {});
    }
  });

  await listen<boolean>('kuro-pet-visibility', (ev) => {
    petRuntimeStatus = { ...petRuntimeStatus, visible: Boolean(ev.payload) };
    syncPetRuntimeUI();
  });

  await listen<boolean>('kuro-pause-guard', (ev) => {
    const paused = Boolean(ev.payload);
    petRuntimeStatus = {
      ...petRuntimeStatus,
      pausedGuard: paused,
      visible: paused ? false : petRuntimeStatus.visible,
    };
    syncPetRuntimeUI();
  });

  await listen<string>('kuro-pause-hotkey-status', (ev) => {
    const st = ev.payload;
    if (st === 'active' || st === 'conflict' || st === 'disabled') {
      pauseHotkeyStatus = st;
      renderPauseHotkeyUI();
    }
  });

  await listen<WardrobeState>('kuro-wardrobe', (ev) => {
    if (ev.payload) {
      setInlineWardrobeState(ev.payload);
      renderBreedPills();
    }
  });

  await listen<FishingSnapshot>('kuro-fishing-state', (ev) => {
    applyFishingSnapshot(ev.payload);
    syncFishingUI();
  });

  await listen<CatSkinConfig[]>('kuro-cats', (ev) => {
    if (Array.isArray(ev.payload) && ev.payload.length > 0) {
      catList = ev.payload.filter(
        (c) =>
          c.builtin === false ||
          (c.id !== 'silver-shaded' && c.id !== 'maodie' && c.id !== 'banana-cat' && c.id !== 'doge'),
      );
      syncUI();
    }
  });

  await listen<UpdateProgressEvent>('kuro-update-status', (ev) => {
    if (ev.payload.info) {
      cachedUpdateInfo = ev.payload.info;
    }
    if (ev.payload.stage === 'available' && cachedUpdateInfo?.hasUpdate) {
      updateBusy = false;
      renderFooterUpdateState();
    } else if (
      ev.payload.stage === 'downloading' ||
      ev.payload.stage === 'verifying' ||
      ev.payload.stage === 'installing'
    ) {
      updateBusy = true;
      renderFooterUpdateState(t('menu.checking_short'), true);
    } else if (ev.payload.stage === 'up_to_date' || ev.payload.stage === 'error') {
      updateBusy = false;
      renderFooterUpdateState();
    }
  });

  await listen('kuro-menu-opened', async () => {
    try {
      const [
        latestSettings,
        latestCats,
        latestWardrobe,
        cachedUpd,
        resolvedLoc,
        hkStatus,
        latestRuntime,
        latestDisplays,
        latestFishing,
      ] = await Promise.all([
        invoke<AppSettings>('get_settings'),
        invoke<CatSkinConfig[]>('get_cats'),
        invoke<WardrobeState | null>('get_wardrobe_state').catch(() => null),
        invoke<UpdateInfo | null>('get_cached_update_info').catch(() => null),
        invoke<string>('get_resolved_locale').catch(() => ''),
        invoke<string>('get_pause_hotkey_status').catch(() => 'active'),
        invoke<PetRuntimeStatus>('get_pet_runtime_status').catch(() => petRuntimeStatus),
        invoke<DisplaySelectorState>('get_display_selector_state').catch(
          () => displaySelectorState,
        ),
        invoke<FishingSnapshot | null>('get_fishing_state').catch(() => null),
      ]);
      settings = latestSettings;
      knittingState = loadKnittingPersisted();
      if (latestWardrobe) {
        setInlineWardrobeState(latestWardrobe);
      }
      petRuntimeStatus = latestRuntime;
      displaySelectorState = latestDisplays;
      if (latestFishing) {
        applyFishingSnapshot(latestFishing);
      }
      // Smart default tab each time menu opens: idle -> Appearance (2-click cat switch); active fishing -> Interact
      switchTab(fishingState.active ? 'interact' : 'appearance');
      recordingPauseHotkey = false;
      nameTagComposing = false;
      if (nameTagDebounceTimer !== null) {
        window.clearTimeout(nameTagDebounceTimer);
        nameTagDebounceTimer = null;
      }
      if (hkStatus === 'active' || hkStatus === 'conflict' || hkStatus === 'disabled') {
        pauseHotkeyStatus = hkStatus;
      }
      if (Array.isArray(latestCats) && latestCats.length > 0) {
        catList = latestCats.filter(
          (c) =>
            c.builtin === false ||
            (c.id !== 'silver-shaded' && c.id !== 'maodie' && c.id !== 'banana-cat' && c.id !== 'doge'),
        );
      }
      if (cachedUpd) {
        cachedUpdateInfo = cachedUpd;
      }
      if (resolvedLoc) {
        resolvedBackendLocale = resolvedLoc;
      }
      syncUI();
      renderFooterUpdateState();
      if (tabBodyEl) tabBodyEl.scrollTop = 0;
    } catch {}
  });
}

void bootstrap();
