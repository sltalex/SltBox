import * as THREE from 'three';
import type { KuroCatEngine3D } from './catEngine3d';
import { isNonCatBreedId } from './catSkins';
import type { Character3DAdapter, Character3DFishingState } from './customCharacterTypes';
import { TaperTube3D, clamp, mix, smoothstep } from './keyboard3d';
import { TREAT_FLAVORS } from './treatTypes';
import { onLocaleChange, t } from './i18n';

function traceRoundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, Math.abs(w) * 0.5, Math.abs(h) * 0.5));
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}
import {
  CASUAL_BITE_WAIT_MIN_S,
  CROWN_BONUS_CASTS,
  FISHING_STORAGE_KEY,
  FISHING_TEST_PICKER_ENABLED,
  FISHING_UNLIMITED_CASTS_TEST,
  KEYS_PER_FISHING_CAST,
  cloneFishingSnapshot,
  hasFishingTreatStock,
  isFishingUnlimitedCasts,
  isModifierVk,
  loadFishingSnapshot,
  normalizeFishingRuleMode,
  normalizeFishingSceneId,
  normalizeFishingTreatFlavor,
  rollFishingWaitDuration,
  saveFishingSnapshot,
  type DesktopFishingCallbacks,
  type FishingCatchId,
  type FishingMenuCommand,
  type FishingPlayMode,
  type FishingReelMode,
  type FishingRuleMode,
  type FishingSceneId,
  type FishingSnapshot,
  type FishingTreatFlavor,
  type FishingVisualBounds,
} from './fishingTypes';
import {
  createCatchModelsBundle,
  drawCatchMiniIcon,
  type CatchModelsBundle,
} from './fishingCatches3d';
import kurocatSailIconUrl from './assets/kurocat-sail-icon.webp';

// =============================================================================
// 1. PUBLIC TYPES & LIGHTWEIGHT PERSISTENCE / KEYSTROKE HELPERS
// =============================================================================

export type { DesktopFishingCallbacks };
export {
  FISHING_STORAGE_KEY,
  cloneFishingSnapshot,
  isModifierVk,
  loadFishingSnapshot,
  saveFishingSnapshot,
};

export interface RecordTypingKeyOptions {
  vk?: number;
  repeat?: boolean;
  privacyActive?: boolean;
  count?: number;
  kind?: 'key' | 'mouse';
}

export interface RecordTypingKeyResult {
  snapshot: FishingSnapshot;
  changed: boolean;
  gainedCasts: number;
}

/**
 * Pure input-to-cast accumulator (500 keystrokes + mouse clicks = +1 fishing cast in Focus mode).
 * Strictly ignores all input unless `snapshot.ruleMode === 'focus' && snapshot.typingCountEnabled === true`,
 * and always ignores key repeats, bare modifier/system VKs, and password privacy mode.
 */
export function recordTypingKeyOnSnapshot(
  snapshot: FishingSnapshot,
  opts: RecordTypingKeyOptions = {},
): RecordTypingKeyResult {
  if (snapshot.ruleMode !== 'focus' || !snapshot.typingCountEnabled) {
    return { snapshot, changed: false, gainedCasts: 0 };
  }
  if (opts.privacyActive) {
    return { snapshot, changed: false, gainedCasts: 0 };
  }
  if (opts.repeat) {
    return { snapshot, changed: false, gainedCasts: 0 };
  }
  const inputKind = opts.kind ?? 'key';
  if (inputKind === 'key' && typeof opts.vk === 'number' && isModifierVk(opts.vk)) {
    return { snapshot, changed: false, gainedCasts: 0 };
  }
  const delta = Math.max(0, Math.floor(opts.count ?? 1));
  if (delta <= 0) {
    return { snapshot, changed: false, gainedCasts: 0 };
  }

  const next = cloneFishingSnapshot(snapshot);
  const perCast = KEYS_PER_FISHING_CAST;
  next.typingTotalKeys += delta;
  next.typingProgress += delta;

  let gainedCasts = 0;
  while (next.typingProgress >= perCast) {
    next.typingProgress -= perCast;
    next.fishingCasts += 1;
    gainedCasts += 1;
  }

  return { snapshot: next, changed: true, gainedCasts };
}

export class FishingProgressStore {
  public static readonly STORAGE_KEY = FISHING_STORAGE_KEY;
  public static readonly isModifierVk = isModifierVk;
  public static readonly clone = cloneFishingSnapshot;
  public static readonly load = loadFishingSnapshot;
  public static readonly save = saveFishingSnapshot;
  public static readonly recordTypingKey = recordTypingKeyOnSnapshot;
}

// =============================================================================
// 2. CATCH CATALOG, TREASURE LOOT & QUALITY SPECS (4-Item Honest Table)
// =============================================================================

type FishRarity = 'common' | 'uncommon' | 'epic' | 'legendary';
type FishBehavior = 'smooth' | 'mixed' | 'dart' | 'legend';
type WheelFishState = 'calm' | 'warning' | 'rush';
type FishingPhase =
  | 'idle'
  | 'charging'
  | 'casting'
  | 'waiting'
  | 'bite'
  | 'reeling'
  | 'auto_reeling'
  | 'caught'
  | 'escaped';

interface FishSpec {
  id: FishingCatchId;
  nameKey: string;
  shortNameKey: string;
  emoji: string;
  chance: number;
  luckyChance: number;
  chanceLabel: string;
  rarity: FishRarity;
  rarityKey: string;
  behavior: FishBehavior;
  difficulty: number;
  minCm: number;
  maxCm: number;
  treatIngredient: FishingTreatFlavor | null;
  calloutKey: string;
  descKey: string;
}

const FISH_CATALOG: readonly FishSpec[] = [
  {
    id: 'drumstick',
    nameKey: 'fishing.catch_drumstick_name',
    shortNameKey: 'fishing.catch_drumstick_short',
    emoji: '🍗',
    chance: 0.5,
    luckyChance: 0.36,
    chanceLabel: '50%',
    rarity: 'common',
    rarityKey: 'fishing.rarity_common',
    behavior: 'smooth',
    difficulty: 26,
    minCm: 14,
    maxCm: 22,
    treatIngredient: 'chicken',
    calloutKey: 'fishing.catch_drumstick_callout',
    descKey: 'fishing.catch_drumstick_desc',
  },
  {
    id: 'salmon',
    nameKey: 'fishing.catch_salmon_name',
    shortNameKey: 'fishing.catch_salmon_short',
    emoji: '🍣',
    chance: 0.35,
    luckyChance: 0.42,
    chanceLabel: '35%',
    rarity: 'uncommon',
    rarityKey: 'fishing.rarity_uncommon',
    behavior: 'mixed',
    difficulty: 44,
    minCm: 32,
    maxCm: 68,
    treatIngredient: 'salmon',
    calloutKey: 'fishing.catch_salmon_callout',
    descKey: 'fishing.catch_salmon_desc',
  },
  {
    id: 'lobster',
    nameKey: 'fishing.catch_lobster_name',
    shortNameKey: 'fishing.catch_lobster_short',
    emoji: '🦞',
    chance: 0.14,
    luckyChance: 0.2,
    chanceLabel: '14%',
    rarity: 'epic',
    rarityKey: 'fishing.rarity_epic',
    behavior: 'dart',
    difficulty: 62,
    minCm: 24,
    maxCm: 46,
    treatIngredient: 'lobster',
    calloutKey: 'fishing.catch_lobster_callout',
    descKey: 'fishing.catch_lobster_desc',
  },
  {
    id: 'crown',
    nameKey: 'fishing.catch_crown_name',
    shortNameKey: 'fishing.catch_crown_short',
    emoji: '👑',
    chance: 0.01,
    luckyChance: 0.02,
    chanceLabel: '',
    rarity: 'legendary',
    rarityKey: 'fishing.rarity_legendary',
    behavior: 'legend',
    difficulty: 72,
    minCm: 15,
    maxCm: 18,
    treatIngredient: null,
    calloutKey: 'fishing.catch_crown_callout',
    descKey: 'fishing.catch_crown_desc',
  },
];

interface TreasureLootItem {
  nameKey: string;
  flavorKey?: string;
  icon: string;
  weight: number;
  treatFlavor?: FishingTreatFlavor;
  bonusCasts?: number;
}

const TREASURE_LOOT: readonly TreasureLootItem[] = [
  { nameKey: 'fishing.loot_treat', flavorKey: 'menu.treat_flavor_chicken', icon: '🍗', weight: 0.3, treatFlavor: 'chicken' },
  { nameKey: 'fishing.loot_treat', flavorKey: 'menu.treat_flavor_salmon', icon: '🍣', weight: 0.25, treatFlavor: 'salmon' },
  { nameKey: 'fishing.loot_treat', flavorKey: 'menu.treat_flavor_lobster', icon: '🦞', weight: 0.15, treatFlavor: 'lobster' },
  { nameKey: 'fishing.loot_ticket', icon: '🎟️', weight: 0.3, bonusCasts: 1 },
];

function rollTreasureLoot(): TreasureLootItem {
  let r = Math.random();
  for (const item of TREASURE_LOOT) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return TREASURE_LOOT[0];
}

/** Temporarily disabled for current release; re-enable in a future update. */
const FISHING_TREASURE_CHEST_ENABLED = false;

const FISHING_ROD = {
  barHeight: 0.27,
  goldBarHeight: 0.40,
  treasureChance: 0.35,
  color: '#439dc2',
  tip: '#d4f044',
} as const;

const RARITY_COLORS: Record<FishRarity, string> = {
  common: '#94a3b8',
  uncommon: '#4ade80',
  epic: '#c084fc',
  legendary: '#fbbf24',
};

const QUALITY_META = [
  { tier: 0, badgeKey: '', color: '#e2e8f0' },
  { tier: 1, badgeKey: 'fishing.quality_silver', color: '#cbd5e1' },
  { tier: 2, badgeKey: 'fishing.quality_gold', color: '#fbbf24' },
  { tier: 3, badgeKey: 'fishing.quality_iridium', color: '#c084fc' },
] as const;

function getTestCatchLabel(id: FishingCatchId | null): string {
  switch (id) {
    case 'drumstick':
      return t('fishing.test_item_drumstick');
    case 'salmon':
      return t('fishing.test_item_salmon');
    case 'lobster':
      return t('fishing.test_item_lobster');
    case 'crown':
      return t('fishing.test_item_crown');
    default:
      return t('fishing.test_random');
  }
}

interface CatchResult {
  escaped?: boolean;
  noticeText?: string;
  noticeColor?: string;
  reason?: string;
  fish: FishSpec;
  cm?: number;
  quality?: (typeof QUALITY_META)[number];
  isPerfect?: boolean;
  isNew?: boolean;
  treasure?: TreasureLootItem | null;
  ingredientFlavor?: FishingTreatFlavor | null;
  ingredientCount?: number;
  byCatAuto?: boolean;
}

// =============================================================================
// 3. SYNTHESIZED WEB AUDIO (Mechanical Gear-Ratchet SFX + Mute/Volume Sync)
// =============================================================================

interface FishingAudioSource {
  isMuted(): boolean;
  getVolume(): number;
}

class FishingAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastTickAt = 0;

  constructor(private readonly audioSource: FishingAudioSource) {}

  private getVolumeScale(): number {
    if (this.audioSource.isMuted()) return 0;
    return clamp(this.audioSource.getVolume(), 0, 1);
  }

  private ensure(): { ctx: AudioContext; out: GainNode } | null {
    const volScale = this.getVolumeScale();
    if (volScale <= 0.001) return null;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    if (!this.masterGain) {
      this.masterGain = this.ctx.createGain();
      this.masterGain.connect(this.ctx.destination);
    }
    this.masterGain.gain.setValueAtTime(volScale, this.ctx.currentTime);
    return { ctx: this.ctx, out: this.masterGain };
  }

  public unlock(): void {
    void this.ensure();
  }

  private getNoiseBuffer(c: AudioContext): AudioBuffer {
    if (this.noiseBuf && this.noiseBuf.sampleRate === c.sampleRate) return this.noiseBuf;
    const len = Math.max(1, Math.floor(c.sampleRate * 0.06));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = Math.random() * 2 - 1;
    }
    this.noiseBuf = buf;
    return buf;
  }

  /** Synthesizes one authentic metallic pawl-on-gear tooth click ("咔哒") of a real spinning fishing reel. */
  private scheduleGearTooth(
    c: AudioContext,
    out: AudioNode,
    startAt: number,
    brightness: number,
    vol: number,
  ): void {
    // 1) Crisp dry metallic pawl impulse (high-Q bandpassed white-noise burst, ~11ms)
    const src = c.createBufferSource();
    src.buffer = this.getNoiseBuffer(c);
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3400 * brightness, startAt);
    bp.Q.setValueAtTime(3.6, startAt);
    const ng = c.createGain();
    ng.gain.setValueAtTime(0.0001, startAt);
    ng.gain.linearRampToValueAtTime(vol, startAt + 0.0012);
    ng.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.011);
    src.connect(bp).connect(ng).connect(out);
    src.start(startAt);
    src.stop(startAt + 0.013);

    // 2) Hollow aluminum/brass gear-spool micro resonance ping (~17ms)
    const osc = c.createOscillator();
    osc.type = 'triangle';
    const f0 = 1780 * brightness;
    osc.frequency.setValueAtTime(f0, startAt);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.52, startAt + 0.015);
    const og = c.createGain();
    og.gain.setValueAtTime(0.0001, startAt);
    og.gain.linearRampToValueAtTime(vol * 0.42, startAt + 0.001);
    og.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.017);
    osc.connect(og).connect(out);
    osc.start(startAt);
    osc.stop(startAt + 0.019);
  }

  public playCast(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(640, t + 0.14);
    osc.frequency.exponentialRampToValueAtTime(190, t + 0.28);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.1, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.29);
  }

  public playPlop(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, t);
    osc.frequency.exponentialRampToValueAtTime(140, t + 0.07);
    osc.frequency.exponentialRampToValueAtTime(520, t + 0.16);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.14, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  public playBite(isLegend = false): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const seq = isLegend ? [587.3, 880, 1174.7, 1568] : [660, 990];
    seq.forEach((freq, i) => {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = isLegend ? 'triangle' : 'square';
      const step = isLegend ? 0.065 : 0.075;
      osc.frequency.setValueAtTime(freq, t + i * step);
      g.gain.setValueAtTime(0.001, t + i * step);
      g.gain.linearRampToValueAtTime(isLegend ? 0.11 : 0.08, t + i * step + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * step + (isLegend ? 0.24 : 0.13));
      osc.connect(g).connect(out);
      osc.start(t + i * step);
      osc.stop(t + i * step + (isLegend ? 0.25 : 0.14));
    });
  }

  public playReelTick(progress: number, onFish: boolean): void {
    const a = this.ensure();
    if (!a) return;
    const now = performance.now();
    const gap = onFish ? 78 : 135;
    if (now - this.lastTickAt < gap) return;
    this.lastTickAt = now;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = onFish ? 'triangle' : 'sine';
    const baseFreq = onFish ? 320 + progress * 460 : 170;
    osc.frequency.setValueAtTime(baseFreq, t);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.15, t + 0.04);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(onFish ? 0.06 : 0.028, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  public playChestLock(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    [880, 1175, 1568].forEach((freq, i) => {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t + i * 0.06);
      g.gain.setValueAtTime(0.085, t + i * 0.06);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.06 + 0.22);
      osc.connect(g).connect(out);
      osc.start(t + i * 0.06);
      osc.stop(t + i * 0.06 + 0.23);
    });
  }

  public playCatch(isPerfect: boolean): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const notes = isPerfect
      ? [523.25, 659.25, 783.99, 1046.5, 1318.5]
      : [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t + i * 0.075);
      g.gain.setValueAtTime(0.001, t + i * 0.075);
      g.gain.linearRampToValueAtTime(0.1, t + i * 0.075 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.075 + 0.26);
      osc.connect(g).connect(out);
      osc.start(t + i * 0.075);
      osc.stop(t + i * 0.075 + 0.28);
    });
  }

  public playEscape(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(340, t);
    osc.frequency.exponentialRampToValueAtTime(140, t + 0.34);
    g.gain.setValueAtTime(0.065, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.37);
  }

  public playMeow(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(780, t + 0.11);
    osc.frequency.exponentialRampToValueAtTime(480, t + 0.28);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.075, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.29);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  public playCatchSfx(id: FishingCatchId): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    if (id === 'drumstick') {
      const sizzle = c.createBufferSource();
      sizzle.buffer = this.getNoiseBuffer(c);
      const hp = c.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(2800, t);
      hp.Q.setValueAtTime(1.6, t);
      const sg = c.createGain();
      sg.gain.setValueAtTime(0.001, t);
      sg.gain.linearRampToValueAtTime(0.085, t + 0.012);
      sg.gain.exponentialRampToValueAtTime(0.001, t + 0.058);
      sizzle.connect(hp).connect(sg).connect(out);
      sizzle.start(t);
      sizzle.stop(t + 0.06);

      [523.25, 659.25, 783.99].forEach((f, i) => {
        const osc = c.createOscillator();
        const g = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, t + 0.03 + i * 0.055);
        g.gain.setValueAtTime(0.001, t + 0.03 + i * 0.055);
        g.gain.linearRampToValueAtTime(0.085, t + 0.042 + i * 0.055);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.25 + i * 0.055);
        osc.connect(g).connect(out);
        osc.start(t + 0.03 + i * 0.055);
        osc.stop(t + 0.26 + i * 0.055);
      });
    } else if (id === 'salmon') {
      [0, 0.11, 0.23].forEach((off, idx) => {
        const src = c.createBufferSource();
        src.buffer = this.getNoiseBuffer(c);
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1250 + idx * 240, t + off);
        bp.frequency.exponentialRampToValueAtTime(420, t + off + 0.055);
        bp.Q.setValueAtTime(2.0, t + off);
        const ng = c.createGain();
        ng.gain.setValueAtTime(0.14, t + off);
        ng.gain.exponentialRampToValueAtTime(0.001, t + off + 0.058);
        src.connect(bp).connect(ng).connect(out);
        src.start(t + off);
        src.stop(t + off + 0.06);

        const osc = c.createOscillator();
        const og = c.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(290 + idx * 55, t + off);
        osc.frequency.exponentialRampToValueAtTime(135, t + off + 0.048);
        osc.frequency.exponentialRampToValueAtTime(420 + idx * 70, t + off + 0.09);
        og.gain.setValueAtTime(0.09, t + off);
        og.gain.exponentialRampToValueAtTime(0.001, t + off + 0.1);
        osc.connect(og).connect(out);
        osc.start(t + off);
        osc.stop(t + off + 0.11);
      });
    } else if (id === 'lobster') {
      [0, 0.105].forEach((off, idx) => {
        const osc = c.createOscillator();
        const g = c.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(idx === 0 ? 980 : 1140, t + off);
        osc.frequency.exponentialRampToValueAtTime(290, t + off + 0.044);
        g.gain.setValueAtTime(0.08, t + off);
        g.gain.exponentialRampToValueAtTime(0.001, t + off + 0.05);
        osc.connect(g).connect(out);
        osc.start(t + off);
        osc.stop(t + off + 0.055);
      });
      const src = c.createBufferSource();
      src.buffer = this.getNoiseBuffer(c);
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1750, t + 0.16);
      bp.frequency.exponentialRampToValueAtTime(580, t + 0.215);
      bp.Q.setValueAtTime(1.8, t + 0.16);
      const ng = c.createGain();
      ng.gain.setValueAtTime(0.13, t + 0.16);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      src.connect(bp).connect(ng).connect(out);
      src.start(t + 0.16);
      src.stop(t + 0.22);
    } else {
      const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
      notes.forEach((f, i) => {
        const st = t + i * 0.072;
        const dur = i === notes.length - 1 ? 0.58 : 0.28;
        const osc = c.createOscillator();
        const shimmer = c.createOscillator();
        const g = c.createGain();
        osc.type = 'triangle';
        shimmer.type = 'sine';
        osc.frequency.setValueAtTime(f, st);
        shimmer.frequency.setValueAtTime(f * 2, st);
        g.gain.setValueAtTime(0.001, st);
        g.gain.linearRampToValueAtTime(i === notes.length - 1 ? 0.12 : 0.095, st + 0.015);
        g.gain.exponentialRampToValueAtTime(0.001, st + dur);
        const sg = c.createGain();
        sg.gain.setValueAtTime(0.35, st);
        shimmer.connect(sg).connect(g);
        osc.connect(g).connect(out);
        osc.start(st);
        shimmer.start(st);
        osc.stop(st + dur + 0.02);
        shimmer.stop(st + dur + 0.02);
      });
    }
  }

  public playRatchetClick(progress: number, tension: number, danger: boolean): void {
    const a = this.ensure();
    if (!a) return;
    const now = performance.now();
    if (now - this.lastTickAt < 28) return;
    this.lastTickAt = now;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const baseBright = danger
      ? 1.48 + tension * 0.35
      : 0.92 + progress * 0.24 + tension * 0.22;
    const baseVol = danger ? 0.22 : 0.155;
    const teeth = danger ? [0, 0.013, 0.026] : [0, 0.017, 0.034];
    teeth.forEach((off, idx) => {
      const jitter = 0.96 + Math.random() * 0.08;
      this.scheduleGearTooth(
        c,
        out,
        t + off,
        baseBright * jitter,
        baseVol * (idx === 0 ? 1.0 : 0.82),
      );
    });
  }

  public playDragSlip(): void {
    const a = this.ensure();
    if (!a) return;
    const now = performance.now();
    if (now - this.lastTickAt < 50) return;
    this.lastTickAt = now;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const offsets = [0, 0.011, 0.022, 0.033];
    offsets.forEach((off) => {
      const jitter = 0.97 + Math.random() * 0.06;
      this.scheduleGearTooth(c, out, t + off, 1.72 * jitter, 0.13);
    });
  }

  public playTensionWarn(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    [740, 880].forEach((f, i) => {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t + i * 0.075);
      g.gain.setValueAtTime(0.001, t + i * 0.075);
      g.gain.linearRampToValueAtTime(0.07, t + i * 0.075 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.075 + 0.09);
      osc.connect(g).connect(out);
      osc.start(t + i * 0.075);
      osc.stop(t + i * 0.075 + 0.1);
    });
  }

  public playLineSnap(): void {
    const a = this.ensure();
    if (!a) return;
    const { ctx: c, out } = a;
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(980, t);
    osc.frequency.exponentialRampToValueAtTime(110, t + 0.19);
    g.gain.setValueAtTime(0.14, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.21);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.noiseBuf = null;
  }
}

// =============================================================================
// 4. REAL KUROCAT ENGINE 3D TYPED INTERNAL BRIDGE (Zero Extra WebGL Context!)
// =============================================================================

interface KuroCat3DInternals {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  catRoot: THREE.Group;
  headMount: THREE.Group;
  homePos: THREE.Vector3;
  camAnchor: THREE.Vector3;
  desk: { deskGroup: THREE.Group };
  bend: { x: number; z: number; squash: number; bellySwell: number };
  headRot: { pitch: number; yaw: number; roll: number };
  eyes: Array<{
    s: -1 | 1;
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    closedArc: THREE.Mesh;
    squintSlit: THREE.Mesh;
    happyArc: THREE.Mesh;
    blush: THREE.Mesh;
  }>;
  ears: Array<{ group: THREE.Group; s: -1 | 1; tilt: number }>;
  blushMat: THREE.MeshBasicMaterial;
  yawnGroup: THREE.Group;
  arms: Array<{
    s: -1 | 1;
    limb: {
      update(
        point: (t: number, out: THREE.Vector3) => void,
        radius: (t: number) => number,
      ): void;
    };
    paw: THREE.Mesh;
    shoulderLocal: THREE.Vector3;
    shoulder: THREE.Vector3;
    c1: THREE.Vector3;
    c2: THREE.Vector3;
    hand: THREE.Vector3;
  }>;
  tailPhase: number;
  privacyClose: number;
  orbitAzimuthTarget: number;
  orbitElevTarget: number;
  renderScale: number;
  lastCamKey: string;
  lastInput: number;
  elapsed: number;
  activeCustomAdapter?: Character3DAdapter | null;
  currentSkin?: { id: string } | null;
  attachLocal(local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3;
  deformCatBody(): void;
  placeHeadAndCollar(): void;
  update(dt: number): void;
  wakeRendering?: () => void;
}

// =============================================================================
// 5. 3D FISHING WORLD BUILDER (Mounted Directly into KuroCatEngine3D's Scene)
// =============================================================================

interface RippleSlot {
  x: number;
  z: number;
  r: number;
  alpha: number;
  active: boolean;
}

interface Particle3D {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
  spin: number;
  baseScale: number;
  active: boolean;
}

interface FloatLabel {
  world: THREE.Vector3;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

function disposeGroupMeshes(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Sprite) {
      if ('geometry' in obj && obj.geometry) geometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        materials.add(m);
        const anyMat = m as unknown as {
          map?: THREE.Texture | null;
          emissiveMap?: THREE.Texture | null;
          normalMap?: THREE.Texture | null;
          roughnessMap?: THREE.Texture | null;
          metalnessMap?: THREE.Texture | null;
          alphaMap?: THREE.Texture | null;
        };
        for (const tex of [
          anyMat.map,
          anyMat.emissiveMap,
          anyMat.normalMap,
          anyMat.roughnessMap,
          anyMat.metalnessMap,
          anyMat.alphaMap,
        ]) {
          if (tex) textures.add(tex);
        }
      }
    }
  });
  for (const tex of textures) {
    if (tex instanceof THREE.CanvasTexture) {
      const img = tex.image as HTMLCanvasElement | undefined;
      if (img && typeof img.width === 'number' && typeof img.height === 'number') {
        img.width = 1;
        img.height = 1;
      }
    }
    tex.dispose();
  }
  for (const m of materials) m.dispose();
  for (const g of geometries) g.dispose();
}

class FishingWorld3D {
  public readonly root = new THREE.Group();
  public readonly pondGroup = new THREE.Group();
  public readonly bucketGroup = new THREE.Group();
  public readonly bucketFishTails: THREE.Mesh[] = [];
  public readonly hatGroup = new THREE.Group();
  public readonly bobberGroup = new THREE.Group();
  public readonly fishGroup = new THREE.Group();
  public readonly catchBundle: CatchModelsBundle = createCatchModelsBundle();

  private rodTube!: TaperTube3D;
  private rodMat!: THREE.MeshStandardMaterial;
  private corkHandle!: THREE.Mesh;
  private corkMat!: THREE.MeshStandardMaterial;
  private reelLightMat!: THREE.MeshStandardMaterial;
  private reelDarkMat!: THREE.MeshStandardMaterial;
  private reelSpoolMat!: THREE.MeshStandardMaterial;
  private reelKnobMat!: THREE.MeshStandardMaterial;
  public readonly reelGroup = new THREE.Group();
  private readonly reelCrankPivot = new THREE.Group();
  private reelCrankKnob!: THREE.Mesh;
  private rodTipGlow!: THREE.Mesh;
  private rodTipMat!: THREE.MeshBasicMaterial;
  private goldTipHalo!: THREE.Mesh;
  private bobberTopMat!: THREE.MeshStandardMaterial;
  private goldRod = false;
  private lineMesh!: THREE.Line;
  private lineGeo!: THREE.BufferGeometry;
  private lineMat!: THREE.LineBasicMaterial;
  private readonly linePts = new Float32Array(24 * 3);

  private waterMat!: THREE.ShaderMaterial;
  private waterMesh!: THREE.Mesh;

  private readonly boatPondProps = new THREE.Group();
  private readonly boatGroup = new THREE.Group();
  private boatFlagGeo: THREE.BufferGeometry | null = null;
  private boatFlagBasePos: Float32Array | null = null;
  private sailTexture: THREE.CanvasTexture | null = null;
  private sailCanvas: HTMLCanvasElement | null = null;
  private sailIconImg: HTMLImageElement | null = null;
  private deepMantaGroup: THREE.Group | null = null;
  private deepMantaWings: THREE.Mesh[] = [];
  private deepMantaAngle = 0.8;

  public readonly ripples: RippleSlot[] = Array.from({ length: 4 }, () => ({
    x: 0,
    z: 0,
    r: 0,
    alpha: 0,
    active: false,
  }));
  private rippleIdx = 0;

  private readonly shadows: Array<{
    group: THREE.Group;
    tail: THREE.Mesh;
    angle: number;
    speed: number;
    rx: number;
    rz: number;
    phase: number;
  }> = [];

  // Fixed zero-allocation particle pools (36 water droplets + 20 celebration stars -> 0 GC churn during fishing!)
  private readonly dropPool: Particle3D[] = [];
  private readonly starPool: Particle3D[] = [];
  private dropCursor = 0;
  private starCursor = 0;
  private readonly dropGeo = new THREE.SphereGeometry(0.028, 7, 6);
  private readonly starGeo = new THREE.OctahedronGeometry(0.042, 0);

  // Reusable scratch vectors (zero hot-path per-frame allocations)
  private readonly v0 = new THREE.Vector3();
  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly v3 = new THREE.Vector3();
  private readonly vTmp = new THREE.Vector3();
  private readonly vUp = new THREE.Vector3(0, 1, 0);
  private readonly vTangent = new THREE.Vector3();
  private readonly vReelOffset = new THREE.Vector3();
  private readonly vEndPos = new THREE.Vector3();
  private readonly lastRodButt = new THREE.Vector3();
  private readonly lastRodCtrl = new THREE.Vector3();
  private readonly lastRodTip = new THREE.Vector3();

  private readonly scene: THREE.Scene;
  private readonly headMount: THREE.Group;

  constructor(scene: THREE.Scene, headMount: THREE.Group) {
    this.scene = scene;
    this.headMount = headMount;

    // Warm studio lighting rig for Standard fishing props (KuroCat FurShader ignores Three lights)
    const hemi = new THREE.HemisphereLight('#e8f4ff', '#3a2d24', 1.18);
    const key = new THREE.DirectionalLight('#fff5e4', 1.45);
    key.position.set(3.2, 6.5, 4.8);
    const rim = new THREE.DirectionalLight('#7ce8ff', 0.55);
    rim.position.set(-3.5, 2.8, -2.5);
    this.root.add(hemi, key, rim);

    this.buildPond();
    this.buildBucket();
    this.buildBoatTheme();
    this.buildRodAndLine();
    this.buildBobber();
    this.buildStrawHat();
    this.initParticlePools();

    this.fishGroup.add(this.catchBundle.root);
    this.fishGroup.visible = false;
    this.root.add(this.fishGroup);

    // Initially hidden until DesktopFishingController.start() activates fishing mode
    this.root.visible = false;
    this.hatGroup.visible = false;
    this.catchBundle.wearableCrown.visible = false;

    this.headMount.add(this.hatGroup);
    this.headMount.add(this.catchBundle.wearableCrown);
    this.scene.add(this.root);
  }

  private buildPond(): void {
    // Custom GLSL Realistic Sunlit Deep-Ocean Water Surface (pure GLSL ES 1.00 — WebGL 1.0 & 2.0 compatible)
    const waterGeo = new THREE.CircleGeometry(1.0, 64);
    waterGeo.rotateX(-Math.PI / 2);
    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uShallowCol: { value: new THREE.Color(0.11, 0.44, 0.72) },
        uMidCol: { value: new THREE.Color(0.02, 0.21, 0.47) },
        uDeepCol: { value: new THREE.Color(0.008, 0.08, 0.24) },
        uCausticCol: { value: new THREE.Color(0.11, 0.28, 0.46) },
        uRipple0: { value: new THREE.Vector4(0, 0, 0, 0) },
        uRipple1: { value: new THREE.Vector4(0, 0, 0, 0) },
        uRipple2: { value: new THREE.Vector4(0, 0, 0, 0) },
        uRipple3: { value: new THREE.Vector4(0, 0, 0, 0) },
      },
      vertexShader: `
        uniform float uTime;
        varying vec2 vLocal;
        varying vec3 vWorldPos;
        void main() {
          vLocal = position.xz;
          vec3 p = position;
          float wave = sin(p.x * 8.0 + uTime * 2.2) * 0.011 + cos(p.z * 9.5 - uTime * 1.8) * 0.009;
          p.y += wave;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uShallowCol;
        uniform vec3 uMidCol;
        uniform vec3 uDeepCol;
        uniform vec3 uCausticCol;
        uniform vec4 uRipple0;
        uniform vec4 uRipple1;
        uniform vec4 uRipple2;
        uniform vec4 uRipple3;
        varying vec2 vLocal;
        varying vec3 vWorldPos;

        float ring(vec4 rip, vec2 wp) {
          if (rip.w <= 0.005) return 0.0;
          float d = length(wp - rip.xy);
          float w = abs(d - rip.z);
          return smoothstep(0.055, 0.0, w) * rip.w;
        }

        // Multi-directional organic ocean wave heightfield (5 criss-crossing Gerstner-like wave octaves)
        float oceanHeight(vec2 p, float t) {
          float h = 0.0;
          h += sin(dot(p, vec2(4.6, 8.2)) - t * 1.45) * 0.34;
          h += sin(dot(p, vec2(-7.4, 5.8)) - t * 1.18 + 1.3) * 0.25;
          h += sin(dot(p, vec2(2.8, -11.5)) + t * 1.62 + 2.4) * 0.16;
          h += sin(dot(p, vec2(12.2, 9.6)) - t * 2.15 + 0.7) * 0.09;
          h += sin(dot(p, vec2(-15.5, -13.2)) + t * 2.55 + 3.1) * 0.05;
          return h;
        }

        void main() {
          float radial = length(vLocal);
          vec2 uv = vLocal;
          float c1 = sin(uv.x * 13.0 + uTime * 2.0 + sin(uv.y * 8.0 - uTime * 1.3));
          float c2 = cos(uv.y * 14.0 - uTime * 1.7 + cos(uv.x * 7.0 + uTime));
          float caustic = smoothstep(0.55, 0.98, (c1 * c2) * 0.5 + 0.5);

          float rSum =
            ring(uRipple0, vWorldPos.xz) +
            ring(uRipple1, vWorldPos.xz) +
            ring(uRipple2, vWorldPos.xz) +
            ring(uRipple3, vWorldPos.xz);

          float ang = atan(uv.y, uv.x);
          float edgeWarp =
            sin(ang * 3.0 + uTime * 0.65) * 0.028 +
            cos(ang * 5.0 - uTime * 0.52) * 0.018;
          float rOpen = radial + edgeWarp;
          if (rOpen > 1.0) discard;

          // Compute analytical finite-difference 3D surface normal from multi-octave ocean waves
          vec2 wp = vWorldPos.xz * 1.45;
          float eps = 0.045;
          float h0 = oceanHeight(wp, uTime);
          float hx = oceanHeight(wp + vec2(eps, 0.0), uTime);
          float hz = oceanHeight(wp + vec2(0.0, eps), uTime);
          vec3 N = normalize(vec3((h0 - hx) * 2.4, 1.0, (h0 - hz) * 2.4));

          // View & warm studio sun lighting vectors (matching FishingWorld3D key light)
          vec3 V = normalize(vec3(0.0, 0.42, 0.90));
          vec3 L = normalize(vec3(0.42, 0.78, 0.46));
          vec3 H = normalize(L + V);

          float ndl = clamp(dot(N, L), 0.0, 1.0);
          float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.8);
          float specTight = pow(max(dot(N, H), 0.0), 64.0);
          float specBroad = pow(max(dot(N, H), 0.0), 14.0);

          // Deep midnight sapphire troughs -> rich royal ocean mid-water -> subtle azure wave crests
          float crest = smoothstep(-0.35, 0.55, h0);
          float depthTone = clamp(radial * 0.50 + uv.y * 0.25 + 0.22, 0.0, 1.0);
          vec3 troughCol = mix(uDeepCol * 0.64, uDeepCol, ndl);
          vec3 midOcean = mix(troughCol, uMidCol, smoothstep(0.22, 0.88, ndl * 0.62 + crest * 0.42));
          // Subtle deep-ocean subsurface glow right through wave peaks
          vec3 sssCol = mix(midOcean, uShallowCol, crest * 0.24 * (1.0 - depthTone * 0.45));
          // Deep marine sky reflection via Fresnel
          vec3 skyRefl = vec3(0.22, 0.48, 0.76);
          vec3 col = mix(sssCol, skyRefl, fresnel * 0.26);

          // Delicate underwater sunlit caustics + crisp realistic diamond sun-glint sparkles!
          col += uCausticCol * caustic * 0.11;
          col += vec3(0.90, 0.97, 1.0) * (specBroad * 0.12 + specTight * 0.86);

          // Fine lacy natural seafoam ONLY gently kissing the wooden hull waterline (ZERO outer white halo ring!)
          float foamGrain =
            sin(wp.x * 19.0 + uTime * 1.4) * cos(wp.y * 17.0 - uTime * 1.1) * 0.5 + 0.5;
          float foamDetail =
            sin(wp.x * 31.0 - wp.y * 23.0 + uTime * 1.9) * 0.5 + 0.5;
          float lacyTex = smoothstep(0.32, 0.78, foamGrain * 0.6 + foamDetail * 0.4);

          vec2 hullRel = vec2((uv.x + 0.08) * 1.12, (uv.y + 0.48) * 2.25);
          float hullDist = length(hullRel);
          float hullEdge = smoothstep(0.14, 0.0, abs(hullDist - (0.72 + h0 * 0.04)))
            * smoothstep(-0.78, -0.34, uv.y)
            * smoothstep(0.06, -0.28, uv.y);
          float hullFoam = hullEdge * (0.45 + 0.55 * lacyTex) * 0.68;

          // Very delicate occasional micro-foam flecks on highest sunlit wave crests only
          float crestFoam = smoothstep(0.56, 0.82, h0) * lacyTex * (1.0 - smoothstep(0.55, 0.90, rOpen)) * 0.22;

          col = mix(col, vec3(0.94, 0.98, 1.0), clamp(hullFoam + crestFoam, 0.0, 0.75));
          col += vec3(0.86, 0.97, 1.0) * clamp(rSum, 0.0, 1.15);

          // Clean, silky organic alpha feathering straight into the desktop wallpaper (NO fake white border!)
          float edgeFade = 1.0 - smoothstep(0.54, 0.99, rOpen);
          float alpha = clamp(mix(0.90, 0.78, depthTone) * edgeFade + rSum * 0.28 + specTight * 0.18 * edgeFade, 0.0, 0.95);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.waterMesh = new THREE.Mesh(waterGeo, this.waterMat);
    this.waterMesh.scale.set(2.12, 1, 1.56);
    this.waterMesh.position.set(0, -0.14, -0.46);
    this.waterMesh.renderOrder = 3;
    this.pondGroup.add(this.waterMesh);

    // 3 Underwater Swimming Fish Shadows
    const shMat = new THREE.MeshBasicMaterial({
      color: '#051c30',
      transparent: true,
      opacity: 0.42,
    });
    const shBodyGeo = new THREE.SphereGeometry(0.095, 10, 8);
    const shTailGeo = new THREE.ConeGeometry(0.055, 0.13, 4);
    const shConfigs = [
      { rx: 0.72, rz: 0.34, speed: 0.52, angle: 0.4, scale: 1.0 },
      { rx: 0.54, rz: 0.42, speed: -0.66, angle: 2.3, scale: 0.78 },
      { rx: 0.92, rz: 0.28, speed: 0.38, angle: 4.5, scale: 1.15 },
    ];
    for (const cfg of shConfigs) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(shBodyGeo, shMat);
      body.scale.set(1.85, 0.26, 0.68);
      const tail = new THREE.Mesh(shTailGeo, shMat);
      tail.rotation.z = -Math.PI / 2;
      tail.scale.set(0.4, 1, 1);
      tail.position.x = -0.19;
      g.add(body, tail);
      g.scale.setScalar(cfg.scale);
      g.position.y = -0.16;
      this.pondGroup.add(g);
      this.shadows.push({
        group: g,
        tail,
        angle: cfg.angle,
        speed: cfg.speed,
        rx: cfg.rx,
        rz: cfg.rz,
        phase: cfg.angle * 2,
      });
    }

    this.pondGroup.position.set(0.24, 0, 1.38);
    this.root.add(this.pondGroup);
  }

  private buildBucket(): void {
    const wood = new THREE.MeshStandardMaterial({ color: '#b97d48', roughness: 0.78 });
    const hoop = new THREE.MeshStandardMaterial({
      color: '#e2e8f0',
      roughness: 0.4,
      metalness: 0.65,
    });
    const innerWater = new THREE.MeshStandardMaterial({
      color: '#0284c7',
      roughness: 0.25,
      metalness: 0.15,
    });

    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.16, 0.32, 16), wood);
    body.position.y = 0.16;
    const h1 = new THREE.Mesh(new THREE.TorusGeometry(0.196, 0.014, 8, 22), hoop);
    h1.rotation.x = Math.PI / 2;
    h1.position.y = 0.25;
    const h2 = new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.014, 8, 22), hoop);
    h2.rotation.x = Math.PI / 2;
    h2.position.y = 0.1;
    const water = new THREE.Mesh(new THREE.CircleGeometry(0.19, 16), innerWater);
    water.rotation.x = -Math.PI / 2;
    water.position.y = 0.295;
    this.bucketGroup.add(body, h1, h2, water);

    const tailColors = ['#7cc4fa', '#f28b78', '#ffd43b'];
    const tailGeo = new THREE.ConeGeometry(0.062, 0.13, 4);
    for (let i = 0; i < 3; i++) {
      const tail = new THREE.Mesh(
        tailGeo,
        new THREE.MeshStandardMaterial({ color: tailColors[i], roughness: 0.45 }),
      );
      tail.position.set((i - 1) * 0.068, 0.34, (i % 2 === 0 ? 1 : -1) * 0.03);
      tail.rotation.z = (i - 1) * 0.24 + Math.PI;
      tail.scale.set(1.1, 1, 0.35);
      tail.visible = false;
      this.bucketGroup.add(tail);
      this.bucketFishTails.push(tail);
    }

    this.bucketGroup.position.set(-0.84, 0, 0.24);
    this.root.add(this.bucketGroup);
  }

  /**
   * ⛵ Deep-Sea Fishing Boat 3D Theme: full, plump, classic wooden fishing boat with smoothly tapered
   * upturned bow (left) AND gracefully curved rounded stern (right) — ZERO protruding planks, ZERO sliced look!
   * Cream-white upper freeboard, navy accent stripe, crimson waterline hull, warm mahogany gunwale loop,
   * inset teak cockpit floor, plump lifebuoy cleanly above waterline, waving pennant mast, & deep-sea manta!
   */
  private buildBoatTheme(): void {
    // 1) Full, plump closed-loop parametric wooden fishing boat hull (rounded right stern +1.42 -> pointed upturned left bow -1.66)
    const segU = 36;
    const segV = 18;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const creamTop = new THREE.Color('#ffffff');
    const creamShade = new THREE.Color('#f4f7fc');
    const navyStripe = new THREE.Color('#1e3a5f');
    const redUpper = new THREE.Color('#e03b49');
    const redKeel = new THREE.Color('#991b27');
    const tmpCol = new THREE.Color();

    // Smooth full-bodied boat profile:
    // u = 0 -> gracefully rounded full wooden stern (+1.42)
    // u = 0.45 -> full-beam cozy cockpit holding cat + bucket + rod holder
    // u = 1 -> classic upturned pointed bow (-1.66)
    const evalStation = (u: number) => {
      const x = 1.42 - u * 3.08;
      // Full rounded stern (smoothly closes to 0.06 at u=0) + graceful curved bow (closes to 0.02 at u=1)
      const sternEnv = Math.pow(Math.sin(Math.min(1, u / 0.36) * Math.PI * 0.5), 0.52);
      const bowEnv = Math.pow(Math.max(0, (1 - u) / 0.64), 0.58);
      const hw = Math.min(1, u < 0.36 ? sternEnv : bowEnv) * 0.80 + 0.02;

      // Generous visible freeboard above waterline (-0.09) while keeping amidships low enough to show cat paws!
      const sheer =
        0.24 +
        Math.pow(Math.max(0, (u - 0.42) / 0.58), 1.85) * 0.27 +
        Math.pow(Math.max(0, (0.42 - u) / 0.42), 1.85) * 0.16;

      // Deep rounded keel dipping smoothly into the sapphire ocean
      const keel =
        -0.24 +
        Math.pow(Math.max(0, (u - 0.58) / 0.42), 2.1) * 0.42 +
        Math.pow(Math.max(0, (0.30 - u) / 0.30), 2.0) * 0.24;

      return { x, hw, sheer, keel };
    };

    const gunwaleLoopPts: THREE.Vector3[] = [];
    const backRailPts: THREE.Vector3[] = [];
    const frontRailPts: THREE.Vector3[] = [];

    for (let i = 0; i <= segU; i++) {
      const u = i / segU;
      const { x, hw, sheer, keel } = evalStation(u);
      frontRailPts.push(new THREE.Vector3(x, sheer, hw));
      backRailPts.push(new THREE.Vector3(x, sheer, -hw));

      for (let j = 0; j <= segV; j++) {
        const s = (j / segV) * 2 - 1; // -1 back gunwale -> 0 keel -> +1 front gunwale
        const absS = Math.abs(s);
        // Plump outward boat flare (rounded wooden clinker bilge, never flat!)
        const z = Math.sign(s) * Math.pow(absS, 0.68) * hw;
        const y = keel + (sheer - keel) * Math.pow(absS, 1.38);
        positions.push(x, y, z);

        // Classic maritime paint bands clearly visible ABOVE the ocean waterline (y = -0.09):
        // crisp bright-white upper freeboard, navy pinstripe near mid-side, crimson-red lower hull!
        const heightFrac = clamp((y - keel) / Math.max(0.05, sheer - keel), 0, 1);
        if (heightFrac > 0.52) {
          tmpCol.copy(creamShade).lerp(creamTop, clamp((heightFrac - 0.52) / 0.48, 0, 1));
        } else if (heightFrac > 0.44) {
          tmpCol.copy(navyStripe);
        } else {
          tmpCol.copy(redKeel).lerp(redUpper, clamp(heightFrac / 0.44, 0, 1));
        }
        colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    const ringStride = segV + 1;
    for (let i = 0; i < segU; i++) {
      for (let j = 0; j < segV; j++) {
        const a = i * ringStride + j;
        const b = (i + 1) * ringStride + j;
        const c = (i + 1) * ringStride + (j + 1);
        const d = i * ringStride + (j + 1);
        indices.push(a, b, d, b, c, d);
      }
    }

    const hullGeo = new THREE.BufferGeometry();
    hullGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    hullGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    hullGeo.setIndex(indices);
    hullGeo.computeVertexNormals();

    const hullMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      emissive: '#ffffff',
      emissiveIntensity: 0.08,
      roughness: 0.34,
      metalness: 0.03,
      side: THREE.DoubleSide,
    });
    const hullMesh = new THREE.Mesh(hullGeo, hullMat);
    this.boatGroup.add(hullMesh);

    // 2) Continuous Closed-Loop Warm Mahogany Gunwale Cap Rail wrapping ALL around the boat!
    for (let i = 0; i < frontRailPts.length; i++) gunwaleLoopPts.push(frontRailPts[i]);
    for (let i = backRailPts.length - 1; i >= 0; i--) gunwaleLoopPts.push(backRailPts[i]);
    const gunwaleMat = new THREE.MeshStandardMaterial({ color: '#8f4f24', roughness: 0.58, metalness: 0.06 });
    const gunwaleCurve = new THREE.CatmullRomCurve3(gunwaleLoopPts, true);
    const gunwaleRail = new THREE.Mesh(new THREE.TubeGeometry(gunwaleCurve, 72, 0.042, 8, true), gunwaleMat);
    this.boatGroup.add(gunwaleRail);

    // 3) Strictly Inset Warm Teak Interior Cockpit Floor Deck (kept well inside the curved keel & bilge!)
    const deckShape = new THREE.Shape();
    for (let i = 4; i <= segU - 6; i++) {
      const st = evalStation(i / segU);
      const iz = Math.max(0.03, st.hw * 0.54);
      if (i === 4) deckShape.moveTo(st.x, iz);
      else deckShape.lineTo(st.x, iz);
    }
    for (let i = segU - 6; i >= 4; i--) {
      const st = evalStation(i / segU);
      const iz = Math.max(0.03, st.hw * 0.54);
      deckShape.lineTo(st.x, -iz);
    }
    deckShape.closePath();
    const deckGeo = new THREE.ShapeGeometry(deckShape, 24);
    deckGeo.rotateX(Math.PI / 2);
    const teakMat = new THREE.MeshStandardMaterial({
      color: '#b97e48',
      roughness: 0.78,
      side: THREE.DoubleSide,
    });
    const teakDarkMat = new THREE.MeshStandardMaterial({ color: '#7d4d24', roughness: 0.82 });
    const deckMesh = new THREE.Mesh(deckGeo, teakMat);
    deckMesh.position.y = -0.01;
    this.boatGroup.add(deckMesh);

    // Wooden interior thwart / cross-bench planks (sized STRICTLY inside local hull beam so zero corners ever poke out!)
    for (const uPos of [0.76, 0.16]) {
      const st = evalStation(uPos);
      const safeSpan = Math.max(0.24, st.hw * 1.24);
      const bench = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.036, safeSpan), teakMat);
      bench.position.set(st.x, 0.11, 0);
      this.boatGroup.add(bench);
    }
    // Subtle teak floor seam lines strictly inside the deck
    for (let k = -1; k <= 1; k++) {
      const seam = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.01, 0.016), teakDarkMat);
      seam.position.set(-0.08, -0.002, k * 0.18);
      this.boatGroup.add(seam);
    }

    // 4) Plump 3D Red-and-White 4-Section Lifebuoy (救生圈) strapped cleanly ON THE UPPER HULL (100% ABOVE water!)
    const buoyGroup = new THREE.Group();
    const buoyRedMat = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.40 });
    const buoyWhiteMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      emissive: '#ffffff',
      emissiveIntensity: 0.20,
      roughness: 0.34,
    });
    const ropeMat = new THREE.MeshStandardMaterial({ color: '#f3e5c3', roughness: 0.85 });
    const buoyR = 0.145;
    const buoyTube = 0.045;
    for (let q = 0; q < 4; q++) {
      const arcGeo = new THREE.TorusGeometry(buoyR, buoyTube, 10, 14, Math.PI * 0.5 + 0.03);
      const seg = new THREE.Mesh(arcGeo, q % 2 === 0 ? buoyRedMat : buoyWhiteMat);
      seg.rotation.z = q * Math.PI * 0.5 + Math.PI * 0.25;
      buoyGroup.add(seg);
    }
    const grabRope = new THREE.Mesh(new THREE.TorusGeometry(buoyR + 0.038, 0.01, 6, 24), ropeMat);
    buoyGroup.add(grabRope);
    buoyGroup.position.set(-0.78, 0.13, 0.74);
    buoyGroup.rotation.set(-0.22, -0.32, 0.08);
    this.boatGroup.add(buoyGroup);

    // 5) Classic Wooden Sailboat Mast + Lower Boom + Wind-Billowing Cream Mainsail + Forestay Rigging!
    const mastGroup = new THREE.Group();
    const mastH = 1.66;
    const mastPole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.034, mastH, 10), gunwaleMat);
    mastPole.position.y = mastH * 0.5;
    const brassMat = new THREE.MeshStandardMaterial({ color: '#fbbf24', roughness: 0.3, metalness: 0.65 });
    const mastTip = new THREE.Mesh(new THREE.SphereGeometry(0.04, 10, 8), brassMat);
    mastTip.position.y = mastH + 0.015;

    // Horizontal lower wooden boom spar extending cleanly outward-left toward the bow
    const sailW = 0.96;
    const sailH = 1.26;
    const boomY = 0.34;
    const roachExp = 0.78;
    const boomSpar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, sailW + 0.06, 8), gunwaleMat);
    boomSpar.rotation.z = Math.PI / 2;
    boomSpar.position.set(-(sailW * 0.5), boomY, 0);
    mastGroup.add(mastPole, mastTip, boomSpar);

    // Billowing wind-filled triangular canvas mainsail extending LEFT from the mast (zero overlap with cat ears/hat!)
    // Use planar world-aspect UVs (382×502 matches sailW/sailH = 0.96/1.26) so the KuroCat App Icon & nautical stripes
    // render razor-sharp with 1:1 true square aspect ratio (zero stretching or vertex-color blur!).
    const sailGeo = new THREE.PlaneGeometry(sailW, sailH, 14, 16);
    const sPos = sailGeo.getAttribute('position');
    const sUv = sailGeo.getAttribute('uv');
    for (let i = 0; i < sPos.count; i++) {
      const rawX = sPos.getX(i); // -sailW/2 .. +sailW/2
      const rawY = sPos.getY(i); // -sailH/2 .. +sailH/2
      // v = 0 at bottom boom, v = 1 at mast peak
      const v = clamp((rawY + sailH * 0.5) / sailH, 0, 1);
      // u = 0 along mast edge, u = 1 along outer curved leech edge
      const u = clamp((sailW * 0.5 - rawX) / sailW, 0, 1);
      // Graceful fuller yacht roach hypotenuse tapering cleanly to the masthead
      const widthAtV = sailW * Math.pow(Math.max(0, 1 - v), roachExp);
      const nx = -u * widthAtV;
      const ny = boomY + v * sailH;
      // Authentic wind-filled 3D belly billow peaking in the middle of the canvas!
      const billow = Math.sin(u * Math.PI) * Math.sin(v * Math.PI) * 0.22;
      sPos.setXYZ(i, nx, ny, billow);
      if (sUv) {
        sUv.setXY(i, clamp(1 + nx / sailW, 0, 1), v);
      }
    }
    sailGeo.computeVertexNormals();
    this.boatFlagGeo = sailGeo;
    this.boatFlagBasePos = new Float32Array(sPos.array as Float32Array);

    const texW = 382;
    const texH = 502;
    const sailCanvas = document.createElement('canvas');
    sailCanvas.width = texW;
    sailCanvas.height = texH;
    const sCtx = sailCanvas.getContext('2d');
    const paintSailCanvas = (iconImg?: HTMLImageElement | null) => {
      if (!sCtx) return;
      const bg = sCtx.createLinearGradient(0, 0, texW, texH);
      bg.addColorStop(0, '#ffffff');
      bg.addColorStop(0.65, '#f9fbff');
      bg.addColorStop(1, '#eef3fa');
      sCtx.fillStyle = bg;
      sCtx.fillRect(0, 0, texW, texH);

      // Subtle woven sailcloth panel seam lines
      sCtx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      sCtx.lineWidth = 1.5;
      for (const yLine of [140, 278, 412]) {
        sCtx.beginPath();
        sCtx.moveTo(0, yLine);
        sCtx.lineTo(texW, yLine);
        sCtx.stroke();
      }

      // Razor-sharp crimson + navy nautical stripe band along the lower sail
      sCtx.fillStyle = '#e03b49';
      sCtx.fillRect(0, 442, texW, 24);
      sCtx.fillStyle = '#1e3a5f';
      sCtx.fillRect(0, 466, texW, 12);

      // Bold, oversized official KuroCat App Icon centered in the wide white sail belly (zero edge clipping!)
      if (iconImg && iconImg.complete && iconImg.naturalWidth > 0) {
        const iconSize = 212;
        const ix = 375 - iconSize;
        const iy = 436 - iconSize;
        const r = iconSize * 0.22;
        const sw = iconImg.naturalWidth;
        const sh = iconImg.naturalHeight;
        // Trim outer transparent & excessive cream margin so the black cat & keyboard read extra bold at small pet scales
        const srcX = sw * 0.085;
        const srcY = sh * 0.09;
        const srcW = sw * 0.83;
        const srcH = sh * 0.83;

        sCtx.save();
        sCtx.shadowColor = 'rgba(15, 23, 42, 0.16)';
        sCtx.shadowBlur = 10;
        sCtx.shadowOffsetY = 3;
        sCtx.fillStyle = '#fff9ee';
        sCtx.beginPath();
        traceRoundRectPath(sCtx, ix, iy, iconSize, iconSize, r);
        sCtx.fill();
        sCtx.restore();

        sCtx.save();
        sCtx.beginPath();
        traceRoundRectPath(sCtx, ix, iy, iconSize, iconSize, r);
        sCtx.clip();
        sCtx.imageSmoothingEnabled = true;
        sCtx.imageSmoothingQuality = 'high';
        sCtx.drawImage(iconImg, srcX, srcY, srcW, srcH, ix, iy, iconSize, iconSize);
        sCtx.restore();

        sCtx.save();
        sCtx.strokeStyle = 'rgba(120, 98, 72, 0.28)';
        sCtx.lineWidth = 2.2;
        sCtx.beginPath();
        traceRoundRectPath(sCtx, ix + 1, iy + 1, iconSize - 2, iconSize - 2, r - 1);
        sCtx.stroke();
        sCtx.restore();
      }
    };
    paintSailCanvas(null);

    const sailTex = new THREE.CanvasTexture(sailCanvas);
    sailTex.colorSpace = THREE.SRGBColorSpace;
    sailTex.minFilter = THREE.LinearFilter;
    sailTex.generateMipmaps = false;
    sailTex.needsUpdate = true;
    this.sailTexture = sailTex;
    this.sailCanvas = sailCanvas;

    if (typeof Image !== 'undefined') {
      const iconImg = new Image();
      iconImg.decoding = 'async';
      this.sailIconImg = iconImg;
      iconImg.onload = () => {
        if (!this.sailTexture || this.sailIconImg !== iconImg) return;
        paintSailCanvas(iconImg);
        this.sailTexture.needsUpdate = true;
        iconImg.onload = null;
        this.sailIconImg = null;
      };
      iconImg.src = kurocatSailIconUrl;
      if (iconImg.complete && iconImg.naturalWidth > 0) {
        paintSailCanvas(iconImg);
        sailTex.needsUpdate = true;
        iconImg.onload = null;
        this.sailIconImg = null;
      }
    }

    const sailMat = new THREE.MeshStandardMaterial({
      map: sailTex,
      emissive: '#ffffff',
      emissiveMap: sailTex,
      emissiveIntensity: 0.24,
      roughness: 0.42,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const sailMesh = new THREE.Mesh(sailGeo, sailMat);
    mastGroup.add(sailMesh);

    // Taut thin white leech/forestay trim hugging the fuller sail curve from masthead down to the bow boom end
    const stayPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 12; s++) {
      const v = s / 12;
      const wv = sailW * Math.pow(Math.max(0, 1 - v), roachExp);
      stayPts.push(new THREE.Vector3(-wv - 0.018, boomY + v * sailH, 0.02 + (1 - v) * 0.02));
    }
    const stayGeo = new THREE.BufferGeometry().setFromPoints(stayPts);
    const stayLine = new THREE.Line(
      stayGeo,
      new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.88 }),
    );
    mastGroup.add(stayLine);

    mastGroup.position.set(-0.98, 0.10, -0.30);
    mastGroup.rotation.set(0.02, 0.14, 0.04);
    this.boatGroup.add(mastGroup);

    // 6) Coiled Anchor Rope on Right Stern Bench + Brass Gunwale Rod-Holder Sleeve (exact pier holder coords!)
    const coilGroup = new THREE.Group();
    for (let r = 0; r < 3; r++) {
      const loop = new THREE.Mesh(new THREE.TorusGeometry(0.1 - r * 0.024, 0.016, 7, 16), ropeMat);
      loop.rotation.x = Math.PI / 2;
      loop.position.y = 0.016 + r * 0.008;
      coilGroup.add(loop);
    }
    coilGroup.position.set(1.0, 0.16, -0.22);
    this.boatGroup.add(coilGroup);

    const holderGroup = new THREE.Group();
    holderGroup.position.set(0.9, 0.03, 0.22);
    holderGroup.rotation.set(0.16, 0, -0.62);
    const holderSleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.062, 0.2, 14), teakDarkMat);
    holderSleeve.position.y = 0.065;
    const holderRim = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.011, 8, 18), brassMat);
    holderRim.rotation.x = Math.PI / 2;
    holderRim.position.y = 0.165;
    const holderHole = new THREE.Mesh(
      new THREE.CircleGeometry(0.044, 14),
      new THREE.MeshBasicMaterial({ color: '#140c06' }),
    );
    holderHole.rotation.x = -Math.PI / 2;
    holderHole.position.y = 0.171;
    holderGroup.add(holderSleeve, holderRim, holderHole);
    this.boatGroup.add(holderGroup);

    this.root.add(this.boatGroup);

    // 7) Majestic Deep-Sea Gliding Manta Ray Shadow swimming slowly beneath the sapphire ocean!
    const manta = new THREE.Group();
    const mantaMat = new THREE.MeshBasicMaterial({
      color: '#041430',
      transparent: true,
      opacity: 0.44,
    });
    const mBody = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), mantaMat);
    mBody.scale.set(1.5, 0.22, 1.0);
    manta.add(mBody);
    for (const side of [-1, 1]) {
      const wingShape = new THREE.Shape();
      wingShape.moveTo(0.16, 0);
      wingShape.quadraticCurveTo(0.02, side * 0.34, -0.14, side * 0.42);
      wingShape.quadraticCurveTo(-0.18, side * 0.18, -0.16, 0);
      wingShape.closePath();
      const wingGeo = new THREE.ShapeGeometry(wingShape, 8);
      wingGeo.rotateX(-Math.PI / 2);
      const wing = new THREE.Mesh(wingGeo, mantaMat);
      manta.add(wing);
      this.deepMantaWings.push(wing);
    }
    const mTail = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.36, 5), mantaMat);
    mTail.rotation.z = Math.PI / 2;
    mTail.position.x = -0.32;
    manta.add(mTail);
    manta.position.set(0.35, -0.19, 0.22);
    this.deepMantaGroup = manta;
    this.boatPondProps.add(manta);
    this.pondGroup.add(this.boatPondProps);
  }

  public applySceneTheme(_sceneId: FishingSceneId): void {
    // Deep-Sea Sailboat ('boat') is the sole active production scene (lotus & ice backed up locally).
  }

  private buildRodAndLine(): void {
    this.rodMat = new THREE.MeshStandardMaterial({
      color: FISHING_ROD.color,
      roughness: 0.38,
      metalness: 0.24,
    });
    this.rodTube = new TaperTube3D(24, 8, this.rodMat, 14);
    this.root.add(this.rodTube.mesh);

    this.corkMat = new THREE.MeshStandardMaterial({ color: '#785032', roughness: 0.85 });
    this.corkHandle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.036, 0.04, 0.32, 10),
      this.corkMat,
    );
    this.root.add(this.corkHandle);

    // Prominent Right-Side 3D Spinning Reel Drum + Gear Spokes + Side Crank Handle
    const metalLight = new THREE.MeshStandardMaterial({
      color: '#f1f5f9',
      roughness: 0.22,
      metalness: 0.72,
    });
    const metalDark = new THREE.MeshStandardMaterial({
      color: '#334155',
      roughness: 0.34,
      metalness: 0.64,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: '#fbbf24',
      emissive: '#92400e',
      emissiveIntensity: 0.16,
      roughness: 0.26,
      metalness: 0.72,
    });
    const lineSpoolMat = new THREE.MeshStandardMaterial({
      color: '#7dd3fc',
      roughness: 0.4,
      metalness: 0.12,
    });
    const knobMat = new THREE.MeshStandardMaterial({
      color: '#fb7185',
      emissive: '#881337',
      emissiveIntensity: 0.18,
      roughness: 0.28,
      metalness: 0.15,
    });
    this.reelLightMat = metalLight;
    this.reelDarkMat = metalDark;
    this.reelSpoolMat = lineSpoolMat;
    this.reelKnobMat = knobMat;

    const rodClamp = new THREE.Mesh(new THREE.SphereGeometry(0.038, 12, 10), goldMat);
    rodClamp.scale.set(1.12, 1.04, 1.12);
    rodClamp.position.set(-0.155, -0.028, 0);
    const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.034, 0.036), metalDark);
    bracket.position.set(-0.088, -0.016, 0);
    bracket.rotation.z = 0.12;

    const spoolHousing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.072, 24),
      metalDark,
    );
    spoolHousing.rotation.z = Math.PI / 2;
    const woundLine = new THREE.Mesh(
      new THREE.CylinderGeometry(0.088, 0.088, 0.056, 20),
      lineSpoolMat,
    );
    woundLine.rotation.z = Math.PI / 2;
    const flangeGeo = new THREE.CylinderGeometry(0.116, 0.116, 0.014, 24);
    const leftFlange = new THREE.Mesh(flangeGeo, metalLight);
    leftFlange.rotation.z = Math.PI / 2;
    leftFlange.position.x = -0.037;
    const rightFlange = new THREE.Mesh(flangeGeo, goldMat);
    rightFlange.rotation.z = Math.PI / 2;
    rightFlange.position.x = 0.037;
    const outerGoldRim = new THREE.Mesh(new THREE.TorusGeometry(0.114, 0.014, 10, 28), goldMat);
    outerGoldRim.rotation.y = Math.PI / 2;
    outerGoldRim.position.x = 0.043;

    const hubCap = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.028, 16), metalLight);
    hubCap.rotation.z = Math.PI / 2;
    hubCap.position.x = 0.05;
    const hubBolt = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.014, 12), goldMat);
    hubBolt.rotation.z = Math.PI / 2;
    hubBolt.position.x = 0.062;
    this.reelCrankPivot.add(hubCap, hubBolt);

    const spokeGeo = new THREE.BoxGeometry(0.01, 0.2, 0.016);
    const toothGeo = new THREE.BoxGeometry(0.014, 0.026, 0.016);
    for (let i = 0; i < 3; i++) {
      const sp = new THREE.Mesh(spokeGeo, metalLight);
      sp.position.x = 0.048;
      sp.rotation.x = (i * Math.PI) / 3;
      this.reelCrankPivot.add(sp);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const tooth = new THREE.Mesh(toothGeo, goldMat);
      tooth.position.set(0.046, Math.cos(a) * 0.124, Math.sin(a) * 0.124);
      tooth.rotation.x = a;
      this.reelCrankPivot.add(tooth);
    }

    const crankArm = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.14, 0.024), metalLight);
    crankArm.position.set(0.072, 0.066, 0);
    this.reelCrankKnob = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 12), knobMat);
    this.reelCrankKnob.scale.set(1.28, 0.94, 0.94);
    this.reelCrankKnob.position.set(0.106, 0.128, 0);
    const knobTip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), goldMat);
    knobTip.position.set(0.03, 0, 0);
    this.reelCrankKnob.add(knobTip);

    this.reelCrankPivot.add(crankArm, this.reelCrankKnob);
    this.reelGroup.add(
      rodClamp,
      bracket,
      spoolHousing,
      woundLine,
      leftFlange,
      rightFlange,
      outerGoldRim,
      this.reelCrankPivot,
    );
    this.root.add(this.reelGroup);

    this.rodTipMat = new THREE.MeshBasicMaterial({ color: FISHING_ROD.tip });
    this.rodTipGlow = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), this.rodTipMat);
    this.root.add(this.rodTipGlow);

    this.goldTipHalo = new THREE.Mesh(
      new THREE.SphereGeometry(0.058, 12, 10),
      new THREE.MeshBasicMaterial({
        color: '#fde047',
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      }),
    );
    this.goldTipHalo.visible = false;
    this.root.add(this.goldTipHalo);

    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePts, 3));
    this.lineMat = new THREE.LineBasicMaterial({
      color: '#e2f1ff',
      transparent: true,
      opacity: 0.82,
    });
    this.lineMesh = new THREE.Line(this.lineGeo, this.lineMat);
    this.lineMesh.frustumCulled = false;
    this.root.add(this.lineMesh);
  }

  private buildBobber(): void {
    this.bobberTopMat = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.28 });
    const topHalf = new THREE.Mesh(
      new THREE.SphereGeometry(0.068, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      this.bobberTopMat,
    );
    const botHalf = new THREE.Mesh(
      new THREE.SphereGeometry(0.068, 14, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.32 }),
    );
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.011, 0.011, 0.12, 8),
      new THREE.MeshStandardMaterial({
        color: '#fde047',
        emissive: '#ca8a04',
        emissiveIntensity: 0.35,
      }),
    );
    stem.position.y = 0.085;
    this.bobberGroup.add(topHalf, botHalf, stem);
    this.root.add(this.bobberGroup);
  }

  private buildStrawHat(): void {
    const straw = new THREE.MeshStandardMaterial({
      color: '#e6c068',
      roughness: 0.86,
      metalness: 0.02,
    });
    const ribbon = new THREE.MeshStandardMaterial({ color: '#d94848', roughness: 0.52 });

    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.5, 0.032, 26), straw);
    brim.scale.set(1.0, 1.0, 0.92);

    const crown = new THREE.Mesh(
      new THREE.SphereGeometry(0.27, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
      straw,
    );
    crown.position.y = 0.008;
    crown.scale.set(1.0, 0.82, 0.92);

    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.264, 0.276, 0.055, 22), ribbon);
    band.position.y = 0.045;
    band.scale.set(1.0, 1.0, 0.92);

    this.hatGroup.add(brim, crown, band);
    this.hatGroup.position.set(0.0, 0.39, -0.01);
    this.hatGroup.rotation.set(-0.08, 0, -0.05);
  }

  public setFallbackCrownVisible(visible: boolean): void {
    this.catchBundle.wearableCrown.visible = visible;
  }

  public applyCatchAppearance(id: FishingCatchId): void {
    this.catchBundle.setActive(id);
  }

  public animateCatchModel(
    id: FishingCatchId,
    dt: number,
  ): { splashBurst: boolean; splashColor: string } {
    return this.catchBundle.animate(id, dt);
  }

  public spawnWaterRipple(wx: number, wz: number, alpha = 0.95): void {
    const slot = this.ripples[this.rippleIdx % this.ripples.length];
    this.rippleIdx += 1;
    slot.x = wx;
    slot.z = wz;
    slot.r = 0.05;
    slot.alpha = alpha;
    slot.active = true;
  }

  private initParticlePools(): void {
    const makePool = (count: number, geo: THREE.BufferGeometry, target: Particle3D[]) => {
      for (let i = 0; i < count; i++) {
        const mat = new THREE.MeshBasicMaterial({ color: '#d2f2ff', transparent: true, opacity: 0.92 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.visible = false;
        this.root.add(mesh);
        target.push({
          mesh,
          mat,
          vel: new THREE.Vector3(),
          life: 0,
          maxLife: 0.6,
          gravity: 4.8,
          spin: 0,
          baseScale: 1,
          active: false,
        });
      }
    };
    makePool(36, this.dropGeo, this.dropPool);
    makePool(20, this.starGeo, this.starPool);
  }

  public spawnSplash3D(pos: THREE.Vector3, count = 12, color = '#d2f2ff', scaleMul = 1.0): void {
    const n = Math.min(count, this.dropPool.length);
    for (let i = 0; i < n; i++) {
      const slot = this.dropPool[this.dropCursor % this.dropPool.length];
      this.dropCursor += 1;
      slot.mat.color.set(color);
      slot.mat.opacity = 0.92;
      slot.mesh.position.copy(pos);
      slot.mesh.rotation.set(0, 0, 0);
      slot.mesh.scale.setScalar(scaleMul);
      slot.mesh.visible = true;
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.45 + Math.random() * 1.1) * scaleMul;
      slot.vel.set(
        Math.cos(ang) * spd,
        (1.15 + Math.random() * 1.35) * scaleMul,
        Math.sin(ang) * spd,
      );
      slot.life = 0;
      slot.maxLife = 0.55 + Math.random() * 0.3;
      slot.gravity = 4.8;
      slot.spin = 0;
      slot.baseScale = scaleMul;
      slot.active = true;
    }
  }

  public spawnCelebration3D(pos: THREE.Vector3, gold: boolean): void {
    const cols = gold
      ? ['#ffd43b', '#fff3a1', '#d4f044', '#ff9f43']
      : ['#d4f044', '#7ce8ff', '#ffd43b', '#ff8fb8'];
    const n = this.starPool.length;
    for (let i = 0; i < n; i++) {
      const slot = this.starPool[this.starCursor % this.starPool.length];
      this.starCursor += 1;
      slot.mat.color.set(cols[i % cols.length]);
      slot.mat.opacity = 1;
      slot.mesh.position.copy(pos);
      slot.mesh.rotation.set(0, 0, 0);
      slot.mesh.scale.setScalar(1);
      slot.mesh.visible = true;
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.7 + Math.random() * 1.4;
      slot.vel.set(Math.cos(ang) * spd, 0.9 + Math.random() * 1.6, Math.sin(ang) * spd);
      slot.life = 0;
      slot.maxLife = 0.75 + Math.random() * 0.45;
      slot.gravity = 2.2;
      slot.spin = 7;
      slot.baseScale = 1;
      slot.active = true;
    }
  }

  public updateRodAndLine(
    gripBase: THREE.Vector3,
    aimTarget: THREE.Vector3,
    rodBend: number,
    chargePull: number,
    bobberPos: THREE.Vector3,
    lineInWater: boolean,
    reeling: boolean,
    onFish: boolean,
    strugglePhase: number,
    waterPhase: number,
    reelSpinPhase: number,
    lineColorOverride?: string,
    tensionShake = 0,
    restingInHolder = false,
    compactGrip = false,
  ): void {
    const dir = this.v0;
    const tip = this.v1;
    const ctrl = this.v2;
    const butt = this.v3;

    if (restingInHolder) {
      // Resting cleanly inside the pier's right rod-holder socket:
      // cork butt DOWN inside socket, slender teal shaft arcing proudly UP-RIGHT & outward over the pond!
      butt.set(0.9, 0.03, 0.22);
      dir.set(0.76, 0, 0.65).normalize();
      const restLen = 1.44;
      const restElev = 0.96;
      tip
        .copy(butt)
        .addScaledVector(dir, Math.cos(restElev) * restLen)
        .add(this.vTmp.set(0, Math.sin(restElev) * restLen, 0));
      ctrl
        .copy(butt)
        .lerp(tip, 0.46)
        .add(this.vTmp.set(0, 0.12, 0));

      this.rodTube.update(
        (u, out) => {
          const m = 1 - u;
          out.set(
            m * m * butt.x + 2 * m * u * ctrl.x + u * u * tip.x,
            m * m * butt.y + 2 * m * u * ctrl.y + u * u * tip.y,
            m * m * butt.z + 2 * m * u * ctrl.z + u * u * tip.z,
          );
        },
        (u) => mix(0.029, 0.0085, smoothstep(0, 1, u)),
      );

      this.vTangent.subVectors(ctrl, butt).normalize();
      this.corkHandle.position.copy(butt).addScaledVector(this.vTangent, 0.2);
      this.corkHandle.quaternion.setFromUnitVectors(this.vUp, this.vTangent);

      // Golden spinning reel sits right above the cork handle, facing outward-right & 3/4 toward camera
      const reelYaw = -0.58;
      const axisX = Math.cos(reelYaw);
      const axisZ = -Math.sin(reelYaw);
      this.vReelOffset.set(axisX * 0.155, 0.028, axisZ * 0.155);
      this.reelGroup.position
        .copy(butt)
        .addScaledVector(this.vTangent, 0.39)
        .add(this.vReelOffset);
      this.reelGroup.rotation.y = reelYaw;
      this.reelCrankPivot.rotation.x = -reelSpinPhase;
      this.reelGroup.updateMatrixWorld(true);
      this.rodTipGlow.position.copy(tip);
      this.goldTipHalo.position.copy(tip);
    } else {
      dir.subVectors(aimTarget, gripBase);
      dir.y = 0;
      if (dir.lengthSq() < 1e-4) dir.set(0.2, 0, 1);
      dir.normalize();

      const rodLen = 1.95;
      const elev = 0.62 + chargePull * 0.42 - Math.max(0, rodBend) * 0.24;
      tip
        .copy(gripBase)
        .addScaledVector(dir, Math.cos(elev) * rodLen)
        .add(this.vTmp.set(0, Math.sin(elev) * rodLen, 0));

      const bendDown = Math.max(0, rodBend) * 0.68;
      const bendBack = Math.min(0, rodBend) * 0.45;
      tip.y -= bendDown;
      tip.addScaledVector(dir, bendBack);
      if (reeling) {
        const vib = 1 + tensionShake * 1.4;
        tip.x += Math.sin(strugglePhase * 1.8) * 0.045 * vib;
        tip.y += Math.cos(strugglePhase * 2.1) * 0.035 * vib;
      }

      ctrl
        .copy(gripBase)
        .lerp(tip, 0.56)
        .add(this.vTmp.set(0, 0.28 + Math.max(0, rodBend) * 0.16, 0));

      butt
        .copy(gripBase)
        .addScaledVector(dir, compactGrip ? -0.09 : -0.22)
        .add(this.vTmp.set(0, compactGrip ? -0.06 : -0.14, 0));

      this.lastRodButt.copy(butt);
      this.lastRodCtrl.copy(ctrl);
      this.lastRodTip.copy(tip);

      this.rodTube.update(
        (u, out) => {
          const m = 1 - u;
          out.set(
            m * m * butt.x + 2 * m * u * ctrl.x + u * u * tip.x,
            m * m * butt.y + 2 * m * u * ctrl.y + u * u * tip.y,
            m * m * butt.z + 2 * m * u * ctrl.z + u * u * tip.z,
          );
        },
        (u) => mix(0.029, 0.0085, smoothstep(0, 1, u)),
      );

      this.vTangent.subVectors(ctrl, butt).normalize();
      if (compactGrip) {
        // Place visible cork foregrip cleanly above-right of the spinning reel so Naiwa's viewer-right hand wraps directly around it!
        this.getRodPointWorld(0.15, this.corkHandle.position);
      } else {
        this.corkHandle.position.copy(butt).lerp(gripBase, 0.62);
      }
      this.corkHandle.quaternion.setFromUnitVectors(this.vUp, this.vTangent);

      // Mount spinning reel drum on KuroCat's ANATOMICAL RIGHT side (-X), angled 3/4 toward front camera
      const reelYaw = Math.atan2(dir.x, dir.z) - Math.PI + (compactGrip ? 0.16 : 0.68);
      const axisX = Math.cos(reelYaw);
      const axisZ = -Math.sin(reelYaw);
      const reelRadius = compactGrip ? 0.14 : 0.155;
      this.vReelOffset.set(axisX * reelRadius, compactGrip ? 0.012 : 0.032, axisZ * reelRadius);
      this.reelGroup.position
        .copy(gripBase)
        .addScaledVector(this.vTangent, compactGrip ? 0.03 : 0.16)
        .add(this.vReelOffset);
      this.reelGroup.rotation.y = reelYaw;
      this.reelCrankPivot.rotation.x = -reelSpinPhase;
      this.reelGroup.updateMatrixWorld(true);
      this.rodTipGlow.position.copy(tip);
      this.goldTipHalo.position.copy(tip);
    }

    if (this.goldRod) {
      const pulse = 1 + Math.sin(waterPhase * 3.2) * 0.18;
      this.goldTipHalo.scale.setScalar(pulse);
    }

    if (lineInWater) {
      this.vEndPos.copy(bobberPos);
      this.bobberGroup.position.copy(bobberPos);
      this.bobberGroup.scale.setScalar(1.0);
    } else {
      const hangLen = restingInHolder ? 0.42 : 0.36;
      const sway = Math.sin(waterPhase * (restingInHolder ? 1.35 : 1.0)) * (restingInHolder ? 0.028 : 0.04);
      this.vEndPos.set(tip.x + sway, tip.y - hangLen, tip.z);
      this.bobberGroup.position.copy(this.vEndPos);
      this.bobberGroup.scale.setScalar(0.82);
    }

    this.lineMat.color.set(
      lineColorOverride ??
        (reeling ? (onFish ? '#d4f044' : '#fb7185') : this.goldRod ? '#fde68a' : '#e2f1ff'),
    );
    const sag = reeling
      ? Math.sin(strugglePhase * 2.4) * (0.025 + tensionShake * 0.032) * (1 - tensionShake * 0.65)
      : lineInWater
        ? 0.24
        : 0.02;

    for (let i = 0; i < 24; i++) {
      const u = i / 23;
      const lx =
        mix(tip.x, this.vEndPos.x, u) +
        (tensionShake > 0.35
          ? Math.sin(strugglePhase * 3.8 + u * 9) * 0.014 * tensionShake
          : 0);
      const ly = mix(tip.y, this.vEndPos.y, u) - Math.sin(u * Math.PI) * sag;
      const lz = mix(tip.z, this.vEndPos.z, u);
      this.linePts[i * 3] = lx;
      this.linePts[i * 3 + 1] = ly;
      this.linePts[i * 3 + 2] = lz;
    }
    (this.lineGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public getCrankKnobWorld(out: THREE.Vector3): THREE.Vector3 {
    this.reelGroup.updateMatrixWorld(true);
    return this.reelCrankKnob.getWorldPosition(out);
  }

  public getCorkHandleWorld(out: THREE.Vector3): THREE.Vector3 {
    this.corkHandle.updateMatrixWorld(true);
    return this.corkHandle.getWorldPosition(out);
  }

  public getRodPointWorld(u: number, out: THREE.Vector3): THREE.Vector3 {
    const t = clamp(u, 0, 1);
    const m = 1 - t;
    return out.set(
      m * m * this.lastRodButt.x + 2 * m * t * this.lastRodCtrl.x + t * t * this.lastRodTip.x,
      m * m * this.lastRodButt.y + 2 * m * t * this.lastRodCtrl.y + t * t * this.lastRodTip.y,
      m * m * this.lastRodButt.z + 2 * m * t * this.lastRodCtrl.z + t * t * this.lastRodTip.z,
    );
  }

  public setGoldRod(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.goldRod === next) return;
    this.goldRod = next;
    if (next) {
      // Radiant 24K Golden Fishing Rod + royal burgundy grip + golden reel & bobber cap
      this.rodMat.color.set('#fbbf24');
      this.rodMat.emissive.set('#b45309');
      this.rodMat.emissiveIntensity = 0.30;
      this.rodMat.roughness = 0.20;
      this.rodMat.metalness = 0.85;

      this.corkMat.color.set('#881337');
      this.corkMat.emissive.set('#4c0519');
      this.corkMat.emissiveIntensity = 0.14;
      this.corkMat.roughness = 0.56;
      this.corkMat.metalness = 0.12;

      this.reelLightMat.color.set('#fef08a');
      this.reelLightMat.roughness = 0.16;
      this.reelLightMat.metalness = 0.88;

      this.reelDarkMat.color.set('#92400e');
      this.reelDarkMat.roughness = 0.26;
      this.reelDarkMat.metalness = 0.78;

      this.reelSpoolMat.color.set('#fde047');
      this.reelKnobMat.color.set('#f43f5e');
      this.reelKnobMat.emissive.set('#be123c');
      this.reelKnobMat.emissiveIntensity = 0.32;

      this.rodTipMat.color.set('#fef08a');
      this.goldTipHalo.visible = this.rodTipGlow.visible;

      this.bobberTopMat.color.set('#f59e0b');
      this.bobberTopMat.emissive.set('#92400e');
      this.bobberTopMat.emissiveIntensity = 0.24;
      this.bobberTopMat.roughness = 0.22;
      this.bobberTopMat.metalness = 0.72;
    } else {
      this.rodMat.color.set(FISHING_ROD.color);
      this.rodMat.emissive.set('#000000');
      this.rodMat.emissiveIntensity = 0;
      this.rodMat.roughness = 0.38;
      this.rodMat.metalness = 0.24;

      this.corkMat.color.set('#785032');
      this.corkMat.emissive.set('#000000');
      this.corkMat.emissiveIntensity = 0;
      this.corkMat.roughness = 0.85;
      this.corkMat.metalness = 0;

      this.reelLightMat.color.set('#f1f5f9');
      this.reelLightMat.roughness = 0.22;
      this.reelLightMat.metalness = 0.72;

      this.reelDarkMat.color.set('#334155');
      this.reelDarkMat.roughness = 0.34;
      this.reelDarkMat.metalness = 0.64;

      this.reelSpoolMat.color.set('#7dd3fc');
      this.reelKnobMat.color.set('#fb7185');
      this.reelKnobMat.emissive.set('#881337');
      this.reelKnobMat.emissiveIntensity = 0.18;

      this.rodTipMat.color.set(FISHING_ROD.tip);
      this.goldTipHalo.visible = false;

      this.bobberTopMat.color.set('#ef4444');
      this.bobberTopMat.emissive.set('#000000');
      this.bobberTopMat.emissiveIntensity = 0;
      this.bobberTopMat.roughness = 0.28;
      this.bobberTopMat.metalness = 0;
    }
  }

  public setRodAndLineVisible(visible: boolean): void {
    this.rodTube.mesh.visible = visible;
    this.corkHandle.visible = visible;
    this.reelGroup.visible = visible;
    this.rodTipGlow.visible = visible;
    this.goldTipHalo.visible = visible && this.goldRod;
    this.lineMesh.visible = visible;
    this.bobberGroup.visible = visible;
  }

  public stepEnvironment(
    dt: number,
    waterPhase: number,
    caughtCount: number,
    bucketBounce: number,
  ): void {
    this.waterMat.uniforms.uTime.value = waterPhase;

    for (let i = 0; i < 4; i++) {
      const r = this.ripples[i];
      if (r.active) {
        r.r += dt * 0.85;
        r.alpha = Math.max(0, r.alpha - dt * 0.92);
        if (r.alpha <= 0.005 || r.r > 1.25) {
          r.active = false;
          r.alpha = 0;
        }
      }
      (this.waterMat.uniforms[`uRipple${i}`].value as THREE.Vector4).set(r.x, r.z, r.r, r.alpha);
    }

    // Gentle ocean swell heave & roll on the sailboat + bucket + billowing mainsail + gliding deep-sea manta!
    const bobY = Math.sin(waterPhase * 1.25) * 0.024;
    this.boatGroup.position.y = bobY;
    this.boatGroup.rotation.z = Math.sin(waterPhase * 0.92) * 0.018;
    this.boatGroup.rotation.x = Math.cos(waterPhase * 1.1) * 0.012;
    this.bucketGroup.position.y = 0.08 + bobY;

    if (this.boatFlagGeo && this.boatFlagBasePos) {
      const pos = this.boatFlagGeo.getAttribute('position') as THREE.BufferAttribute;
      const base = this.boatFlagBasePos;
      const breezeBreath = 1 + Math.sin(waterPhase * 1.65) * 0.18;
      for (let i = 0; i < pos.count; i++) {
        const bx = base[i * 3];
        const by = base[i * 3 + 1];
        const bz = base[i * 3 + 2];
        const ripple = Math.sin(by * 5.2 - waterPhase * 2.6 + bx * 3.0) * 0.014 * Math.min(1, Math.abs(bx) / 0.4);
        pos.setXYZ(i, bx, by, bz * breezeBreath + ripple);
      }
      pos.needsUpdate = true;
    }

    if (this.deepMantaGroup) {
      this.deepMantaAngle = (this.deepMantaAngle + dt * 0.28) % (Math.PI * 2);
      const mx = Math.cos(this.deepMantaAngle) * 0.96;
      const mz = 0.14 + Math.sin(this.deepMantaAngle) * 0.48;
      const mdx = -Math.sin(this.deepMantaAngle) * 0.96;
      const mdz = Math.cos(this.deepMantaAngle) * 0.48;
      this.deepMantaGroup.position.set(mx, -0.19, mz);
      this.deepMantaGroup.rotation.y = Math.atan2(-mdz, mdx);
      const flap = Math.sin(waterPhase * 2.2) * 0.14;
      if (this.deepMantaWings[0]) this.deepMantaWings[0].rotation.x = flap;
      if (this.deepMantaWings[1]) this.deepMantaWings[1].rotation.x = -flap;
    }

    const shadowScale = 1.18;
    for (const s of this.shadows) {
      s.angle += s.speed * dt;
      s.phase = (s.phase + dt * 6.0) % (Math.PI * 2);
      const nx = Math.cos(s.angle) * s.rx * shadowScale;
      const nz = Math.sin(s.angle) * s.rz * shadowScale;
      const dx = -Math.sin(s.angle) * s.rx * shadowScale * s.speed;
      const dz = Math.cos(s.angle) * s.rz * shadowScale * s.speed;
      s.group.position.x = nx;
      s.group.position.z = nz;
      s.group.rotation.y = Math.atan2(-dz, dx);
      s.tail.rotation.y = Math.sin(s.phase) * 0.45;
    }

    const scX = 1 + bucketBounce * 0.16;
    const scY = 1 - bucketBounce * 0.13;
    this.bucketGroup.scale.set(scX, scY, scX);
    for (let i = 0; i < this.bucketFishTails.length; i++) {
      this.bucketFishTails[i].visible = caughtCount > i;
    }

    const stepPool = (pool: Particle3D[]) => {
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i];
        if (!p.active) continue;
        p.life += dt;
        if (p.life >= p.maxLife) {
          p.active = false;
          p.mesh.visible = false;
          continue;
        }
        p.vel.y -= p.gravity * dt;
        p.mesh.position.addScaledVector(p.vel, dt);
        if (p.spin) {
          p.mesh.rotation.x += p.spin * dt;
          p.mesh.rotation.y += p.spin * 0.8 * dt;
        }
        const a = 1 - p.life / p.maxLife;
        p.mat.opacity = clamp(a, 0, 1);
        p.mesh.scale.setScalar((0.5 + 0.5 * a) * p.baseScale);
      }
    };
    stepPool(this.dropPool);
    stepPool(this.starPool);
  }

  public clearParticles(): void {
    for (const p of this.dropPool) {
      p.active = false;
      p.mesh.visible = false;
    }
    for (const p of this.starPool) {
      p.active = false;
      p.mesh.visible = false;
    }
  }

  public dispose(): void {
    this.clearParticles();
    if (this.sailIconImg) {
      this.sailIconImg.onload = null;
      this.sailIconImg.src = '';
      this.sailIconImg = null;
    }
    if (this.sailCanvas) {
      this.sailCanvas.width = 1;
      this.sailCanvas.height = 1;
      this.sailCanvas = null;
    }
    if (this.sailTexture) {
      this.sailTexture.dispose();
      this.sailTexture = null;
    }
    // Detach BOTH hatGroup AND wearableCrown from engine3d.headMount so repeated enter/exit cycles
    // never accumulate orphan THREE.Group children on the main pet scene graph!
    this.headMount.remove(this.hatGroup);
    this.headMount.remove(this.catchBundle.wearableCrown);
    this.scene.remove(this.root);
    this.catchBundle.dispose();
    disposeGroupMeshes(this.root);
    disposeGroupMeshes(this.hatGroup);
    this.root.clear();
    this.hatGroup.clear();
    this.dropGeo.dispose();
    this.starGeo.dispose();
    this.boatFlagGeo = null;
    this.boatFlagBasePos = null;
    this.deepMantaGroup = null;
    this.deepMantaWings.length = 0;
    this.bucketFishTails.length = 0;
    this.shadows.length = 0;
    this.dropPool.length = 0;
    this.starPool.length = 0;
  }
}

// =============================================================================
// 6. FALLBACK SCOPED CSS FOR COMPACT TOP BAR & CROWN CHOICE BAR
// =============================================================================

const FISHING_STYLE_ID = 'kurocat-fishing-desktop-style';

function ensureFishingOverlayStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(FISHING_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = FISHING_STYLE_ID;
  style.textContent = `
.kc-fish-topbar-inner {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border-radius: 999px;
  background: rgba(15, 19, 30, 0.88);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.36);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: #f3f4f6;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  pointer-events: auto;
  white-space: nowrap;
}
.kc-fish-casts-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  background: rgba(212, 240, 68, 0.14);
  border: 1px solid rgba(212, 240, 68, 0.34);
  color: #e6ff70;
  font-variant-numeric: tabular-nums;
}
.kc-fish-casts-pill.empty {
  background: rgba(251, 113, 133, 0.16);
  border-color: rgba(251, 113, 133, 0.42);
  color: #fda4af;
}
.kc-fish-typing-prog {
  color: #94a3b8;
  font-size: 10px;
  font-weight: 600;
}
.kc-fish-lucky-tag {
  color: #fde047;
  font-size: 10px;
}
.kc-fish-mode-toggle {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  border: 1px solid rgba(255, 255, 255, 0.10);
}
.kc-fish-mode-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: #94a3b8;
  font-size: 10.5px;
  font-weight: 700;
  padding: 3px 7px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.kc-fish-mode-btn.active {
  background: rgba(212, 240, 68, 0.22);
  color: #d4f044;
}
.kc-fish-mode-btn:hover:not(.active) {
  color: #e2e8f0;
}
.kc-fish-exit-btn {
  appearance: none;
  border: 1px solid rgba(251, 113, 133, 0.34);
  background: rgba(251, 113, 133, 0.14);
  color: #fecdd3;
  font-size: 10.5px;
  font-weight: 700;
  padding: 4px 8px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.kc-fish-exit-btn:hover {
  background: rgba(244, 63, 94, 0.34);
  border-color: rgba(251, 113, 133, 0.65);
  color: #ffffff;
}
.kc-fish-test-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.kc-fish-test-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.08);
  color: #e2e8f0;
  font-size: 10.5px;
  font-weight: 700;
  padding: 4px 7px;
  border-radius: 999px;
  cursor: pointer;
}
.kc-fish-test-btn.locked {
  border-color: rgba(250, 204, 21, 0.56);
  background: rgba(250, 204, 21, 0.18);
  color: #fef08a;
}
.kc-fish-test-bite-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(212, 240, 68, 0.42);
  background: rgba(212, 240, 68, 0.16);
  color: #e6ff70;
  font-size: 10.5px;
  font-weight: 700;
  padding: 4px 6px;
  border-radius: 999px;
  cursor: pointer;
}
.kc-fish-test-menu {
  position: absolute;
  bottom: calc(100% + 7px);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 112px;
  padding: 4px;
  border-radius: 12px;
  background: rgba(15, 19, 30, 0.96);
  border: 1px solid rgba(212, 240, 68, 0.34);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.54);
  z-index: 30;
}
.kc-fish-test-menu.hidden {
  display: none !important;
}
.kc-fish-test-item {
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  border: 0;
  background: transparent;
  color: #e2e8f0;
  font-size: 11px;
  font-weight: 600;
  padding: 5px 8px;
  border-radius: 8px;
  cursor: pointer;
  white-space: nowrap;
}
.kc-fish-test-item:hover {
  background: rgba(255, 255, 255, 0.10);
  color: #ffffff;
}
.kc-fish-test-item.active {
  background: rgba(212, 240, 68, 0.22);
  color: #e6ff70;
  font-weight: 700;
}
.kc-crown-choice-inner {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 999px;
  background: rgba(30, 22, 10, 0.94);
  border: 1px solid rgba(251, 191, 36, 0.68);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48), 0 0 16px rgba(251, 191, 36, 0.24);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: #fef08a;
  font-size: 11px;
  font-weight: 700;
  pointer-events: auto;
  white-space: nowrap;
}
.kc-crown-choice-btn {
  appearance: none;
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  transition: transform 0.12s ease, filter 0.12s ease;
}
.kc-crown-choice-btn:active {
  transform: scale(0.96);
}
.kc-crown-choice-btn.wear {
  border: 1px solid #fde047;
  background: linear-gradient(135deg, #f59e0b, #fbbf24);
  color: #1c1306;
}
.kc-crown-choice-btn.skip {
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.1);
  color: #e2e8f0;
}
`;
  // Prepend at top of <head> so pet.css overrides effortlessly if custom rules exist
  if (document.head.firstChild) {
    document.head.insertBefore(style, document.head.firstChild);
  } else {
    document.head.appendChild(style);
  }
}

// =============================================================================
// 7. CANVAS 2D HELPERS (WebKitGTK 2.28+ Safe — No Native ctx.roundRect!)
// =============================================================================

function drawRoundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + rad, y);
  c.arcTo(x + w, y, x + w, y + h, rad);
  c.arcTo(x + w, y + h, x, y + h, rad);
  c.arcTo(x, y + h, x, y, rad);
  c.arcTo(x, y, x + w, y, rad);
  c.closePath();
}

function drawMysteryBubbleIcon(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  locked: boolean,
): void {
  const r = 10.6;
  c.save();
  c.translate(x, y);

  // High-contrast coral buoy aura (warms to bright gold halo when locked inside the catch bar)
  const halo = c.createRadialGradient(0, 0, 2, 0, 0, r + 6);
  halo.addColorStop(0, locked ? 'rgba(254, 240, 138, 0.56)' : 'rgba(255, 107, 74, 0.44)');
  halo.addColorStop(1, 'rgba(255, 107, 74, 0)');
  c.fillStyle = halo;
  c.beginPath();
  c.arc(0, 0, r + 6, 0, Math.PI * 2);
  c.fill();

  // Solid high-chroma coral-red nautical buoy orb (dual complement to deep ocean blue & lime/gold catch bar)
  const bodyG = c.createRadialGradient(-3.2, -3.6, 1.5, 0, 0, r);
  bodyG.addColorStop(0, '#ff9472');
  bodyG.addColorStop(0.42, '#ff4d4f');
  bodyG.addColorStop(1, '#b91c1c');
  c.fillStyle = bodyG;
  c.beginPath();
  c.arc(0, 0, r, 0, Math.PI * 2);
  c.fill();

  // Crisp bright rim (switches to warm gold ring on lock-in)
  c.strokeStyle = locked ? '#fef08a' : '#fff5f5';
  c.lineWidth = locked ? 2.0 : 1.7;
  c.stroke();

  // Upper-left glossy specular highlight
  c.fillStyle = 'rgba(255, 255, 255, 0.45)';
  c.beginPath();
  c.ellipse(-3.6, -4.4, 2.8, 1.5, -0.6, 0, Math.PI * 2);
  c.fill();

  // Bold pure-white mystery "?" emblem with deep crimson-ink outline for instant peripheral readability
  c.font = '900 14.5px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineJoin = 'round';
  c.strokeStyle = 'rgba(69, 10, 10, 0.88)';
  c.lineWidth = 2.8;
  c.strokeText('?', 0, 1.0);
  c.fillStyle = '#ffffff';
  c.fillText('?', 0, 1.0);
  c.restore();
}

function fitTextEllipsis(c: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 8 || c.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (c.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : '…';
}

// =============================================================================
// 8. DESKTOP FISHING CONTROLLER (Production Lazy-Loadable 3D Desktop Module)
// =============================================================================

export class DesktopFishingController {
  private readonly engine3d: KuroCatEngine3D;
  private readonly intern: KuroCat3DInternals;
  private readonly hudCanvas: HTMLCanvasElement;
  private readonly hudCtx: CanvasRenderingContext2D;
  private readonly topBarEl: HTMLElement;
  private readonly crownChoiceEl: HTMLElement;
  private readonly callbacks: DesktopFishingCallbacks;
  private readonly world3d: FishingWorld3D;
  private readonly sfx: FishingAudio;

  private active = false;
  private disposed = false;

  // Saved engine state restored verbatim on stop() / dispose()
  private readonly savedCamAnchor = new THREE.Vector3(0.06, 0.82, 0.36);
  private savedOrbitAz = 0;
  private savedOrbitEl = 24.5;
  private savedRenderScale = 1.0;

  // Compact front-facing camera framing tailored for transparent 420×440 desktop window
  private readonly fishingCamAnchor = new THREE.Vector3(0.06, 0.56, 0.52);
  private readonly fishingOrbitAz = 0;
  private readonly fishingOrbitEl = 24;
  private readonly fishingRenderScale = 0.76;

  // Persistent progression snapshot state
  private ruleMode: FishingRuleMode;
  private playMode: FishingPlayMode;
  private reelMode: FishingReelMode;
  private sceneId: FishingSceneId;
  private typingCountEnabled: boolean;
  private typingProgress: number;
  private typingTotalKeys: number;
  private fishingCasts: number;
  private caughtCount: number;
  private perfectCount: number;
  private luckyCastsLeft: number;
  private ingredients: Record<FishingTreatFlavor, number>;
  private treatBag: Record<FishingTreatFlavor, number>;
  private crownUnlocked: boolean;
  private wearCrown: boolean;
  private goldRodUnlocked: boolean;
  private useGoldRod: boolean;
  private dexCounts: Record<FishingCatchId, number>;
  private crownChoiceLabelEl: HTMLSpanElement | null = null;
  private crownChoiceWearBtnEl: HTMLButtonElement | null = null;
  private crownChoiceSkipBtnEl: HTMLButtonElement | null = null;
  private crownChoiceFirstGoldRod = false;

  // Live fishing FSM state
  private phase: FishingPhase = 'idle';
  private phaseTime = 0;
  private lastNaiwaAutoIdx = -1;
  private castConsumedOnLine = false;
  private holding = false;
  private chargePower = 0;
  private chargeDir = 1;
  private castPower = 0.72;
  private castProgress = 0;
  private waitDuration = 14.0;
  private biteWindow = 3.2;
  private jigCooldown = 0;
  private jigReduceCount = 0;
  private nibbleDone = false;
  private crownChoicePending = false;

  // Float-bar physics
  private currentFish: FishSpec = FISH_CATALOG[0];
  private forcedFishId: FishingCatchId | null = null;
  private testTargetFishId: FishingCatchId | null = null;
  private testPickerBtnEl: HTMLButtonElement | null = null;
  private testPickerMenuEl: HTMLDivElement | null = null;
  private testPickerOpen = false;
  private barPos = 0.2;
  private barVel = 0;
  private fishPos = 0.36;
  private fishVel = 0;
  private fishTarget = 0.5;
  private fishRetargetTimer = 0.6;
  private catchProgress = 0.3;
  private isPerfect = true;
  private perfectGrace = 0.8;
  private onFish = true;
  private chestActive = false;
  private chestPos = 0.6;
  private chestProgress = 0;
  private chestLocked = false;
  private chestDelay = 0.85;

  // Mouse-wheel drag tension state
  private wheelTension = 0.14;
  private wheelOverloadTimer = 0;
  private wheelFishState: WheelFishState = 'calm';
  private wheelStateTimer = 2.4;
  private wheelNotchAccum = 0;
  private wheelScrollCooldown = 0;

  // Strictly incremental phase accumulators & smooth springs
  private waterPhase = 0;
  private bobberPhase = 0;
  private strugglePhase = 0;
  private catchShowcasePhase = 0;
  private reelSpinPhase = 0;
  private reelSpinVel = 0;
  private rodBend = 0.08;
  private catLeanX = 0;
  private catLeanZ = 0;
  private earPerk = 0;
  private barAppear = 0;
  private bucketBounce = 0;
  private resultTimer = 0;

  // Decoupled catch result card state
  private lastResult: CatchResult | null = null;
  private resultCardResult: CatchResult | null = null;
  private resultCardTimer = 0;
  private resultCardDuration = 4.2;
  private resultCardAge = 0;
  private resultCardHover = false;
  private resultCardCloseHover = false;
  private readonly resultCardRect = {
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    closeX: 0,
    closeY: 0,
    closeR: 14,
  };

  // Cached 3D world anchors & reusable scratch vectors (zero per-frame allocations)
  private readonly pondCenter = new THREE.Vector3(0.24, -0.07, 1.38);
  private readonly bobberWorld = new THREE.Vector3(0.32, -0.07, 1.48);
  private readonly headTopWorld = new THREE.Vector3(0.02, 2.08, 0.0);
  private readonly tmpTargetBob = new THREE.Vector3();
  private readonly tmpGripBase = new THREE.Vector3();
  private readonly tmpStartCast = new THREE.Vector3();
  private readonly tmpShowcasePos = new THREE.Vector3();
  private readonly tmpBadgeWorld = new THREE.Vector3();
  private lastDockKey = '';
  private lastBarTop = 0;
  private lastBarCenterX = 0;
  private lastVisualLeft = 0;
  private lastVisualRight = 0;
  private readonly tmpV1 = new THREE.Vector3();
  private readonly tmpGripL = new THREE.Vector3();
  private readonly tmpGripR = new THREE.Vector3();
  private readonly tmpArmOffset1 = new THREE.Vector3();
  private readonly tmpArmOffset2 = new THREE.Vector3();
  private readonly tmpLocalLook = new THREE.Vector3();
  private readonly tmpInvHead = new THREE.Matrix4();
  private readonly tmpProj = new THREE.Vector3();
  private readonly fishingAdapterState: Character3DFishingState = {
    active: false,
    dt: 1 / 60,
    elapsed: 0,
    phase: 'idle',
    phaseTime: 0,
    rootPos: new THREE.Vector3(),
    rootRot: new THREE.Euler(),
    rootScale: 0.9,
    leftHandWorld: new THREE.Vector3(),
    rightHandWorld: new THREE.Vector3(),
    lookTargetWorld: new THREE.Vector3(),
    leanX: 0,
    leanZ: 0,
    rodBend: 0,
    chargePower: 0,
    onFish: false,
    caughtHop: 0,
    strugglePhase: 0,
    reelSpinPhase: 0,
    privacyAmt: 0,
  };

  private readonly labels: FloatLabel[] = [];
  private readonly pendingTimers = new Set<number>();

  // Managed top-bar & crown-choice DOM handles
  private topDragHandleEl: HTMLSpanElement | null = null;
  private topCastsPillEl: HTMLSpanElement | null = null;
  private topCastsNumEl: HTMLSpanElement | null = null;
  private topTypingProgEl: HTMLSpanElement | null = null;
  private topLuckyTagEl: HTMLSpanElement | null = null;
  private topModeBarBtn: HTMLButtonElement | null = null;
  private topModeWheelBtn: HTMLButtonElement | null = null;
  private topExitBtn: HTMLButtonElement | null = null;
  private topTestBiteBtnEl: HTMLButtonElement | null = null;
  private listenersBound = false;
  private unsubscribeLocale: (() => void) | null = null;

  // Seamless drag-to-move threshold state (active outside bite/reeling fights)
  private pointerDragArmed = false;
  private pointerDragStarted = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private pointerDeferredJig = false;

  constructor(
    engine3d: KuroCatEngine3D,
    hudCanvas: HTMLCanvasElement,
    topBarEl: HTMLElement,
    crownChoiceEl: HTMLElement,
    initialSnapshot: FishingSnapshot,
    callbacks: DesktopFishingCallbacks,
  ) {
    this.engine3d = engine3d;
    this.intern = engine3d as unknown as KuroCat3DInternals;
    this.hudCanvas = hudCanvas;
    const ctx = hudCanvas.getContext('2d');
    if (!ctx) {
      throw new Error('DesktopFishingController requires a 2D context on hudCanvas');
    }
    this.hudCtx = ctx;
    this.topBarEl = topBarEl;
    this.crownChoiceEl = crownChoiceEl;
    this.callbacks = callbacks;

    const clean = cloneFishingSnapshot(initialSnapshot);
    this.ruleMode = clean.ruleMode;
    this.playMode = clean.playMode;
    this.reelMode = clean.reelMode;
    this.sceneId = clean.sceneId;
    this.typingCountEnabled = clean.typingCountEnabled;
    this.typingProgress = clean.typingProgress;
    this.typingTotalKeys = clean.typingTotalKeys;
    this.fishingCasts = clean.fishingCasts;
    this.caughtCount = clean.caughtCount;
    this.perfectCount = clean.perfectCount;
    this.luckyCastsLeft = clean.luckyCastsLeft;
    this.ingredients = { ...clean.ingredients };
    this.treatBag = { ...clean.treatBag };
    this.crownUnlocked = clean.crownUnlocked;
    this.wearCrown = clean.wearCrown;
    this.goldRodUnlocked = clean.goldRodUnlocked;
    this.useGoldRod = clean.useGoldRod;
    this.dexCounts = { ...clean.dexCounts };

    this.sfx = new FishingAudio({
      isMuted: () => this.callbacks.isSoundMuted(),
      getVolume: () => this.callbacks.getSoundVolume(),
    });
    this.world3d = new FishingWorld3D(this.intern.scene, this.intern.headMount);
    this.world3d.applySceneTheme(this.sceneId);
    this.world3d.setGoldRod(this.goldRodUnlocked && this.useGoldRod);

    ensureFishingOverlayStyles();
    this.mountTopBarUI();
    this.mountCrownChoiceUI();
    this.topBarEl.classList.add('hidden');
    this.crownChoiceEl.classList.add('hidden');
    this.hudCanvas.classList.add('hidden');
    this.unsubscribeLocale = onLocaleChange(() => this.refreshLocale());
  }

  public refreshLocale(): void {
    if (this.disposed) return;
    if (this.topDragHandleEl) {
      this.topDragHandleEl.title = t('fishing.bar_drag_title');
    }
    if (this.topCastsPillEl) {
      this.topCastsPillEl.title = this.getCastsPillTitle();
    }
    if (this.topExitBtn) {
      this.topExitBtn.textContent = t('fishing.bar_exit');
      this.topExitBtn.title = t('fishing.bar_exit_title');
    }
    if (this.testPickerBtnEl) {
      this.testPickerBtnEl.title = t('fishing.test_picker_title');
    }
    if (this.testPickerMenuEl) {
      this.testPickerMenuEl.querySelectorAll<HTMLButtonElement>('.kc-fish-test-item').forEach((btn) => {
        const rawId = btn.dataset.catchId || '';
        const id: FishingCatchId | null =
          rawId === 'drumstick' || rawId === 'salmon' || rawId === 'lobster' || rawId === 'crown'
            ? rawId
            : null;
        btn.textContent = getTestCatchLabel(id);
      });
    }
    if (this.topTestBiteBtnEl) {
      this.topTestBiteBtnEl.title = t('fishing.test_bite_title');
    }
    if (this.crownChoiceLabelEl) {
      this.crownChoiceLabelEl.textContent = this.crownChoicePending
        ? this.crownChoiceFirstGoldRod
          ? t('fishing.crown_choice_first', { casts: CROWN_BONUS_CASTS })
          : t('fishing.crown_choice_repeat', { casts: CROWN_BONUS_CASTS })
        : t('fishing.crown_choice_title');
    }
    if (this.crownChoiceWearBtnEl) {
      this.crownChoiceWearBtnEl.textContent = t('fishing.crown_wear_now');
    }
    if (this.crownChoiceSkipBtnEl) {
      this.crownChoiceSkipBtnEl.textContent = t('fishing.crown_keep_bag');
    }
    this.lastDockKey = '';
    this.updateTopBarUI();
    if (this.active) {
      this.intern.wakeRendering?.();
    }
  }

  // ===========================================================================
  // Public Lifecycle & Integration API
  // ===========================================================================

  public isActive(): boolean {
    return this.active;
  }

  public getVisualHorizontalBounds(): FishingVisualBounds | null {
    if (!this.active || this.lastVisualRight <= this.lastVisualLeft + 40) return null;
    return { left: this.lastVisualLeft, right: this.lastVisualRight };
  }

  private hasUnlimitedCasts(): boolean {
    return isFishingUnlimitedCasts({ ruleMode: this.ruleMode });
  }

  private getCastsPillTitle(): string {
    if (FISHING_UNLIMITED_CASTS_TEST) {
      return t('fishing.bar_casts_unlimited_title');
    }
    if (this.ruleMode === 'casual') {
      return t('fishing.bar_casts_casual_title');
    }
    return t('fishing.bar_casts_title', { keys: KEYS_PER_FISHING_CAST });
  }

  public getSnapshot(): FishingSnapshot {
    return {
      active: this.active,
      ruleMode: this.ruleMode,
      playMode: this.playMode,
      reelMode: this.reelMode,
      sceneId: this.sceneId,
      typingCountEnabled: this.ruleMode === 'focus',
      keysPerCast: KEYS_PER_FISHING_CAST,
      typingProgress: this.typingProgress,
      typingTotalKeys: this.typingTotalKeys,
      fishingCasts: this.fishingCasts,
      caughtCount: this.caughtCount,
      perfectCount: this.perfectCount,
      luckyCastsLeft: this.luckyCastsLeft,
      ingredients: { ...this.ingredients },
      treatBag: { ...this.treatBag },
      crownUnlocked: this.crownUnlocked,
      wearCrown: this.crownUnlocked && this.wearCrown,
      goldRodUnlocked: this.goldRodUnlocked,
      useGoldRod: this.goldRodUnlocked && this.useGoldRod,
      dexCounts: { ...this.dexCounts },
    };
  }

  public start(): void {
    if (this.disposed) return;
    if (this.active) {
      this.updateTopBarUI();
      this.syncCrownChoiceUI();
      this.intern.wakeRendering?.();
      return;
    }

    // Save pre-fishing engine camera state for exact restoration on stop()
    this.savedCamAnchor.copy(this.intern.camAnchor);
    this.savedOrbitAz = this.intern.orbitAzimuthTarget;
    this.savedOrbitEl = this.intern.orbitElevTarget;
    this.savedRenderScale = this.intern.renderScale;

    this.active = true;
    this.holding = false;
    this.crownChoicePending = false;
    this.catLeanX = 0;
    this.catLeanZ = 0;
    this.dismissResultCard();
    this.closeTestPickerMenu();
    this.labels.length = 0;

    // Show 3D fishing world & hide keyboard desk immediately
    this.world3d.root.visible = true;
    this.world3d.fishGroup.visible = false;
    this.world3d.setRodAndLineVisible(!this.isPrivacyActive());
    this.syncHeadAccessories();
    this.intern.desk.deskGroup.visible = false;
    this.intern.desk.deskGroup.position.y = -1.9;

    // Frame camera cleanly for 420×440 transparent desktop window
    this.intern.orbitAzimuthTarget = this.fishingOrbitAz;
    this.intern.orbitElevTarget = this.fishingOrbitEl;
    this.intern.camAnchor.copy(this.fishingCamAnchor);
    this.engine3d.setRenderScale(this.fishingRenderScale);
    this.intern.lastCamKey = '';
    this.intern.lastInput = this.intern.elapsed;

    // Show HUD canvas & compact top bar
    this.hudCanvas.classList.remove('hidden');
    this.hudCanvas.style.pointerEvents = 'auto';
    this.topBarEl.classList.remove('hidden');
    this.bindInputListeners();

    if (!this.isPrivacyActive() && this.playMode === 'companion' && (this.hasUnlimitedCasts() || this.fishingCasts > 0)) {
      this.startCast(0.62);
    } else {
      this.phase = 'idle';
      this.phaseTime = 0;
      if (!this.hasUnlimitedCasts() && this.fishingCasts <= 0) {
        this.showNoCastsNotice();
      }
    }

    this.updateTopBarUI();
    this.syncCrownChoiceUI();
    this.intern.wakeRendering?.();
    this.emitSnapshot();
  }

  public stop(): void {
    if (!this.active) return;

    // Refund an unused in-flight line if user exits before a bite/reel/catch completes
    if (this.castConsumedOnLine && (this.phase === 'casting' || this.phase === 'waiting')) {
      this.fishingCasts += 1;
    }
    this.castConsumedOnLine = false;

    this.clearPendingTimers();
    this.cancelActiveFishingHold();
    this.active = false;
    this.crownChoicePending = false;
    this.phase = 'idle';
    this.phaseTime = 0;
    this.barAppear = 0;
    this.dismissResultCard();
    this.closeTestPickerMenu();
    this.labels.length = 0;
    this.unbindInputListeners();

    // Hide, clear & shrink HUD backing bitmap to 1x1 + release AudioContext to free RAM immediately
    this.hudCtx.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);
    this.hudCanvas.width = 1;
    this.hudCanvas.height = 1;
    this.hudCanvas.classList.add('hidden');
    this.hudCanvas.style.pointerEvents = '';
    this.hudCanvas.style.cursor = '';
    this.topBarEl.classList.add('hidden');
    this.topBarEl.style.top = '';
    this.topBarEl.style.bottom = '';
    this.topBarEl.style.left = '';
    this.topBarEl.style.transform = '';
    this.topBarEl.style.transformOrigin = '';
    this.topBarEl.style.maxWidth = '';
    this.crownChoiceEl.classList.add('hidden');
    this.crownChoiceEl.style.top = '';
    this.crownChoiceEl.style.bottom = '';
    this.crownChoiceEl.style.left = '';
    this.crownChoiceEl.style.transform = '';
    this.crownChoiceEl.style.transformOrigin = '';
    this.crownChoiceEl.style.maxWidth = '';
    this.lastDockKey = '';
    this.sfx.dispose();

    // Hide all fishing 3D props cleanly
    this.world3d.clearParticles();
    this.world3d.root.visible = false;
    this.world3d.hatGroup.visible = false;
    this.world3d.setFallbackCrownVisible(false);
    this.world3d.fishGroup.visible = false;
    this.world3d.setRodAndLineVisible(false);

    // Restore KuroCatEngine3D desk, cat pose, eyes & camera framing verbatim
    if (this.intern.activeCustomAdapter?.updateFishingPose) {
      this.fishingAdapterState.active = false;
      this.fishingAdapterState.privacyAmt = 0;
      this.intern.activeCustomAdapter.updateFishingPose(this.fishingAdapterState);
    }
    this.intern.desk.deskGroup.visible = true;
    this.intern.desk.deskGroup.position.y = 0;
    this.intern.catRoot.position.copy(this.intern.homePos);
    this.intern.bend.x = 0;
    this.intern.bend.z = 0;
    this.intern.bend.squash = 0;
    this.intern.headRot.yaw = 0;
    this.intern.headRot.pitch = -0.04;
    this.intern.headRot.roll = 0;
    this.intern.blushMat.opacity = 0;
    this.intern.yawnGroup.visible = false;
    if (!this.isPrivacyActive()) {
      for (const e of this.intern.eyes) {
        e.mesh.visible = true;
        e.happyArc.visible = false;
        e.blush.visible = false;
      }
    }

    this.intern.camAnchor.copy(this.savedCamAnchor);
    this.intern.orbitAzimuthTarget = this.savedOrbitAz;
    this.intern.orbitElevTarget = this.savedOrbitEl;
    this.engine3d.setRenderScale(this.savedRenderScale);
    this.intern.lastCamKey = '';
    this.intern.lastInput = this.intern.elapsed;
    this.intern.wakeRendering?.();

    this.emitSnapshot();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.unsubscribeLocale?.();
    this.unsubscribeLocale = null;
    this.clearPendingTimers();
    this.labels.length = 0;
    this.resultCardResult = null;
    this.lastResult = null;
    this.world3d.dispose();
    this.sfx.dispose();
    this.topBarEl.innerHTML = '';
    this.crownChoiceEl.innerHTML = '';
    this.topDragHandleEl = null;
    this.topCastsPillEl = null;
    this.topCastsNumEl = null;
    this.topTypingProgEl = null;
    this.topLuckyTagEl = null;
    this.topModeBarBtn = null;
    this.topModeWheelBtn = null;
    this.topExitBtn = null;
    this.topTestBiteBtnEl = null;
    this.testPickerBtnEl = null;
    this.testPickerMenuEl = null;
    this.crownChoiceLabelEl = null;
    this.crownChoiceWearBtnEl = null;
    this.crownChoiceSkipBtnEl = null;
  }

  public applySnapshotFromStore(snap: FishingSnapshot): void {
    const clean = cloneFishingSnapshot(snap);
    this.ruleMode = clean.ruleMode;
    this.playMode = clean.playMode;
    this.reelMode = clean.reelMode;
    this.sceneId = clean.sceneId;
    this.world3d.applySceneTheme(this.sceneId);
    this.typingCountEnabled = clean.typingCountEnabled;
    this.typingProgress = clean.typingProgress;
    this.typingTotalKeys = clean.typingTotalKeys;
    this.fishingCasts = clean.fishingCasts;
    this.caughtCount = clean.caughtCount;
    this.perfectCount = clean.perfectCount;
    this.luckyCastsLeft = clean.luckyCastsLeft;
    this.ingredients = { ...clean.ingredients };
    this.treatBag = { ...clean.treatBag };
    this.crownUnlocked = clean.crownUnlocked;
    this.wearCrown = clean.wearCrown;
    this.goldRodUnlocked = clean.goldRodUnlocked;
    this.useGoldRod = clean.useGoldRod;
    this.world3d.setGoldRod(this.goldRodUnlocked && this.useGoldRod);
    this.dexCounts = { ...clean.dexCounts };

    if (this.active) {
      this.syncHeadAccessories();
      this.updateTopBarUI();
    }
  }

  public notifyEarnedCast(gainedCasts = 1): void {
    const n = Math.max(1, Math.floor(gainedCasts));
    if (!this.active) return;

    this.sfx.playChestLock();
    this.addFloatLabel(
      this.headTopWorld.clone().add(new THREE.Vector3(0, 0.12, 0)),
      t('fishing.toast_earned_cast', { keys: n * KEYS_PER_FISHING_CAST, count: n }),
      '#d4f044',
    );
    this.updateTopBarUI();

    if (
      this.playMode === 'companion' &&
      this.phase === 'idle' &&
      !this.isPrivacyActive() &&
      !this.isTreatActive() &&
      (this.hasUnlimitedCasts() || this.fishingCasts > 0)
    ) {
      this.startCast(0.55 + Math.random() * 0.32);
    }
  }

  public setRuleMode(mode: FishingRuleMode): void {
    const next = normalizeFishingRuleMode(mode);
    const nextTyping = next === 'focus';
    if (this.ruleMode === next && this.typingCountEnabled === nextTyping) return;
    this.ruleMode = next;
    this.typingCountEnabled = nextTyping;
    if (this.active) {
      if (this.phase === 'waiting') {
        const luckyMul = this.luckyCastsLeft > 0 ? 0.8 : 1.0;
        if (next === 'focus') {
          const focusTarget = rollFishingWaitDuration('focus', this.luckyCastsLeft);
          if (this.waitDuration > focusTarget) {
            this.waitDuration = Math.max(this.phaseTime + 0.5, focusTarget);
          }
        } else if (this.waitDuration < CASUAL_BITE_WAIT_MIN_S * luckyMul) {
          this.waitDuration = Math.max(
            this.waitDuration,
            rollFishingWaitDuration('casual', this.luckyCastsLeft),
          );
        }
      } else if (
        this.phase === 'idle' &&
        next === 'casual' &&
        this.playMode === 'companion' &&
        !this.isPrivacyActive() &&
        !this.isTreatActive()
      ) {
        this.startCast(0.62);
      } else if (
        this.phase === 'idle' &&
        !this.hasUnlimitedCasts() &&
        this.fishingCasts <= 0
      ) {
        this.showNoCastsNotice();
      }
      this.updateTopBarUI();
    }
    this.emitSnapshot();
  }

  public setReelMode(_mode: FishingReelMode): void {
    // Wheel mode temporarily backed up and disabled for this release — always lock to Float-Bar ('bar').
    this.reelMode = 'bar';
    this.updateTopBarUI();
    this.emitSnapshot();
  }

  public setPlayMode(mode: FishingPlayMode): void {
    if (this.playMode === mode) return;
    this.playMode = mode;
    if (this.active) {
      if (mode === 'companion' && this.phase === 'idle' && (this.hasUnlimitedCasts() || this.fishingCasts > 0) && !this.isPrivacyActive()) {
        this.startCast(0.62);
      } else if (mode === 'manual' && (this.phase === 'waiting' || this.phase === 'casting')) {
        if (this.castConsumedOnLine) {
          this.fishingCasts += 1;
          this.castConsumedOnLine = false;
        }
        this.phase = 'idle';
        this.phaseTime = 0;
        this.world3d.fishGroup.visible = false;
      }
      this.updateTopBarUI();
    }
    this.emitSnapshot();
  }

  public setSceneId(sceneId: FishingSceneId): void {
    const next = normalizeFishingSceneId(sceneId);
    if (this.sceneId === next) return;
    this.sceneId = next;
    this.world3d.applySceneTheme(next);
    if (this.active) {
      this.world3d.spawnWaterRipple(this.pondCenter.x, this.pondCenter.z, 1.0);
      this.intern.wakeRendering?.();
    }
    this.emitSnapshot();
  }

  public setTypingCountEnabled(enabled: boolean): void {
    this.setRuleMode(enabled ? 'focus' : 'casual');
  }

  public exchangeTreat(flavor: FishingTreatFlavor): boolean {
    const flv = normalizeFishingTreatFlavor(flavor);
    if (this.ingredients[flv] < 1) return false;
    this.ingredients[flv] -= 1;
    this.treatBag[flv] += 1;
    this.sfx.playChestLock();
    if (this.active) {
      const spec = TREAT_FLAVORS[flv];
      this.addFloatLabel(
        this.headTopWorld.clone().add(new THREE.Vector3(0, 0.12, 0)),
        t('fishing.toast_exchanged_treat', {
          icon: spec.icon,
          flavor: t(`menu.treat_flavor_${flv}`),
        }),
        '#d4f044',
      );
      this.updateTopBarUI();
    }
    this.emitSnapshot();
    return true;
  }

  public feedTreat(flavor: FishingTreatFlavor): boolean {
    if (isNonCatBreedId(this.intern.currentSkin?.id)) return false;
    const flv = normalizeFishingTreatFlavor(flavor);
    if (this.isPrivacyActive()) return false;
    if (!hasFishingTreatStock({ treatBag: this.treatBag, ingredients: this.ingredients }, flv)) {
      return false;
    }
    // Defer stock deduction until feeding actually completes in the host callback (#239).
    this.dismissResultCard();
    this.holding = false;
    this.callbacks.onStartTreatFeeding(flv);
    return true;
  }

  public onTreatFeedingFinished(completed: boolean): void {
    if (completed) {
      this.luckyCastsLeft = 3;
      this.sfx.playCatch(true);
      if (this.active) {
        this.world3d.spawnCelebration3D(new THREE.Vector3(0.05, 1.32, 0.72), true);
        this.addFloatLabel(
          this.headTopWorld.clone().add(new THREE.Vector3(0, 0.12, 0)),
          t('fishing.toast_lucky_buff', { count: this.luckyCastsLeft }),
          '#ffd43b',
        );
      }
      this.emitSnapshot();
    }
    if (this.active) {
      this.updateTopBarUI();
      if (this.playMode === 'companion' && !this.isPrivacyActive() && (this.hasUnlimitedCasts() || this.fishingCasts > 0) && this.phase === 'idle') {
        this.startCast(0.62);
      }
    }
  }

  public setWearCrown(wear: boolean): void {
    if (!this.crownUnlocked) return;
    const next = Boolean(wear);
    if (this.wearCrown === next && !this.crownChoicePending) return;
    this.wearCrown = next;
    this.crownChoicePending = false;
    this.syncHeadAccessories();
    this.syncCrownChoiceUI();
    if (this.active) {
      if (next) {
        this.world3d.spawnCelebration3D(
          this.headTopWorld.clone().add(new THREE.Vector3(0, -0.05, 0.2)),
          true,
        );
        this.sfx.playCatchSfx('crown');
        if (!isNonCatBreedId(this.intern.currentSkin?.id)) {
          this.scheduleTimer(() => this.sfx.playMeow(), 260);
        }
        this.addFloatLabel(
          this.headTopWorld.clone().add(new THREE.Vector3(0, 0.12, 0)),
          t('fishing.toast_crown_worn'),
          '#ffd43b',
        );
      } else {
        this.addFloatLabel(
          this.headTopWorld.clone().add(new THREE.Vector3(0, 0.12, 0)),
          t('fishing.toast_crown_removed'),
          '#cbd5e1',
        );
      }
    }
    this.callbacks.onWearCrownChange(next);
    this.emitSnapshot();
  }

  public setUseGoldRod(use: boolean): void {
    if (!this.goldRodUnlocked) return;
    const next = Boolean(use);
    if (this.useGoldRod === next) return;
    this.useGoldRod = next;
    this.world3d.setGoldRod(next);
    if (this.active) {
      this.addFloatLabel(
        this.headTopWorld.clone().add(new THREE.Vector3(0, 0.12, 0)),
        next ? t('fishing.toast_gold_rod_on') : t('fishing.toast_gold_rod_off'),
        next ? '#ffd43b' : '#cbd5e1',
      );
      this.intern.wakeRendering?.();
    }
    this.emitSnapshot();
  }

  public triggerBite(forcedId?: FishingCatchId): void {
    if (!this.active || this.isPrivacyActive() || this.isTreatActive()) return;
    if (forcedId) this.forcedFishId = forcedId;
    if (this.phase === 'idle' || this.phase === 'caught' || this.phase === 'escaped') {
      this.castPower = forcedId ? 0.96 : 0.72;
    }
    this.currentFish = this.pickFish();
    const isOnePercent = this.currentFish.id === 'crown';
    this.castConsumedOnLine = false;
    this.phase = 'bite';
    this.phaseTime = 0;
    this.biteWindow = isOnePercent ? 4.5 : this.playMode === 'companion' ? 3.2 : 2.2;
    this.world3d.fishGroup.visible = false;
    const bp = this.computeBobberTarget(this.tmpTargetBob);
    this.world3d.spawnWaterRipple(bp.x, bp.z, isOnePercent ? 1.4 : 1.2);
    this.world3d.spawnSplash3D(bp, isOnePercent ? 22 : 14, isOnePercent ? '#fde047' : '#e0f7ff');
    if (isOnePercent) {
      this.addFloatLabel(this.headTopWorld, t('fishing.toast_crown_bite'), '#ffd43b');
    }
    this.sfx.playBite(isOnePercent);
  }

  public handleMenuCommand(cmd: FishingMenuCommand): void {
    switch (cmd.action) {
      case 'start':
        this.start();
        break;
      case 'stop':
        this.stop();
        break;
      case 'set-rule-mode':
        this.setRuleMode(cmd.mode);
        break;
      case 'set-reel-mode':
        this.setReelMode(cmd.mode);
        break;
      case 'set-play-mode':
        this.setPlayMode(cmd.mode);
        break;
      case 'set-scene':
        this.setSceneId(cmd.sceneId);
        break;
      case 'set-typing-count':
        this.setTypingCountEnabled(cmd.enabled);
        break;
      case 'exchange-treat':
        this.exchangeTreat(cmd.flavor);
        break;
      case 'feed-treat':
        this.feedTreat(cmd.flavor);
        break;
      case 'toggle-crown':
        this.setWearCrown(typeof cmd.wear === 'boolean' ? cmd.wear : !this.wearCrown);
        break;
      case 'toggle-gold-rod':
        this.setUseGoldRod(typeof cmd.use === 'boolean' ? cmd.use : !this.useGoldRod);
        break;
      case 'summon-test':
        if (!this.active) this.start();
        this.triggerBite(cmd.catchId);
        break;
    }
  }

  /**
   * Called by KuroCatEngine3D's render hook RIGHT AFTER `intern.update(dt)` and RIGHT BEFORE `renderer.render(...)`.
   * Zero duplicate `requestAnimationFrame` loop!
   */
  public stepFrame(dt: number): void {
    if (!this.active || this.disposed) return;

    const safeDt = clamp(dt, 0.001, 0.05);
    const privacyActive = this.isPrivacyActive();
    const treatActive = this.isTreatActive();

    // Keep KuroCatEngine3D awake & running at smooth active pacing while fishing
    this.intern.lastInput = this.intern.elapsed;

    // Strictly incremental phase accumulators (ZERO `Math.sin(t * dynamicFreq)`)
    this.waterPhase = (this.waterPhase + safeDt * 2.0) % (Math.PI * 200);
    this.bobberPhase =
      (this.bobberPhase + safeDt * (this.phase === 'bite' ? 16.0 : 3.2)) % (Math.PI * 200);
    this.strugglePhase = (this.strugglePhase + safeDt * 18.0) % (Math.PI * 200);

    // Continuous 3D spinning reel crank rotation when hooked/reeling
    if (!privacyActive && !treatActive) {
      if (this.phase === 'auto_reeling') {
        this.reelSpinVel = Math.max(this.reelSpinVel, 18.5);
      } else if (this.phase === 'bite') {
        this.reelSpinVel = Math.max(this.reelSpinVel, 9.0);
      } else if (this.phase === 'reeling') {
        if (this.reelMode === 'bar') {
          this.reelSpinVel = Math.max(this.reelSpinVel, this.onFish ? 18.0 : 8.5);
        } else if (this.wheelFishState !== 'rush') {
          this.reelSpinVel = Math.max(this.reelSpinVel, 5.5);
        }
      }
    }
    this.reelSpinPhase = (this.reelSpinPhase + this.reelSpinVel * safeDt) % (Math.PI * 200);
    this.reelSpinVel *= Math.exp(-5.4 * safeDt);
    this.bucketBounce *= Math.exp(-7.0 * safeDt);

    // Maintain front-facing compact desktop camera framing
    this.intern.orbitAzimuthTarget = this.fishingOrbitAz;
    this.intern.orbitElevTarget = this.fishingOrbitEl;
    this.engine3d.setRenderScale(this.fishingRenderScale);
    const prevAx = this.intern.camAnchor.x;
    const prevAy = this.intern.camAnchor.y;
    const prevAz = this.intern.camAnchor.z;
    this.intern.camAnchor.lerp(this.fishingCamAnchor, 1 - Math.exp(-10 * safeDt));
    if (
      Math.abs(this.intern.camAnchor.x - prevAx) > 1e-5 ||
      Math.abs(this.intern.camAnchor.y - prevAy) > 1e-5 ||
      Math.abs(this.intern.camAnchor.z - prevAz) > 1e-5
    ) {
      this.intern.lastCamKey = '';
    }

    // Re-enforce desk hidden right after intern.update(dt)
    this.intern.desk.deskGroup.position.y = -1.9;
    this.intern.desk.deskGroup.visible = false;
    this.world3d.root.visible = true;
    this.syncHeadAccessories();

    // Step decoupled catch result card timer (pauses while hovered)
    if (this.resultCardResult && this.resultCardTimer > 0) {
      this.resultCardAge += safeDt;
      if (!this.resultCardHover) {
        this.resultCardTimer = Math.max(0, this.resultCardTimer - safeDt);
        if (this.resultCardTimer <= 0) {
          this.dismissResultCard();
        }
      }
    }

    // Privacy Mode OR Native 3D Treat Feeding:
    // Hide rod/line/catch and leave KuroCat's real eye-covering privacy pose (or treat pose) 100% untouched!
    if (privacyActive || treatActive) {
      if (privacyActive) {
        this.holding = false;
        if (this.phase === 'charging') {
          this.phase = 'idle';
          this.phaseTime = 0;
        }
      }
      this.barAppear += (0 - this.barAppear) * (1 - Math.exp(-14 * safeDt));
      const keepNaiwaRodVisible =
        privacyActive && this.intern.currentSkin?.id === 'naiwa' && this.phase !== 'caught';
      this.world3d.setRodAndLineVisible(keepNaiwaRodVisible);
      this.world3d.fishGroup.visible = false;
      this.syncCrownChoiceUI();
      this.headTopWorld
        .set(0, 0.64, 0.05)
        .applyMatrix4(this.intern.headMount.matrixWorld);

      if (this.intern.activeCustomAdapter?.updateFishingPose) {
        const fs = this.fishingAdapterState;
        fs.active = true;
        fs.dt = safeDt;
        fs.elapsed = this.intern.elapsed;
        fs.phase = this.phase;
        fs.phaseTime = this.phaseTime;
        fs.rootPos.copy(this.intern.catRoot.position);
        fs.rootRot.copy(this.intern.catRoot.rotation);
        fs.rootScale = this.intern.catRoot.scale.x;
        fs.privacyAmt = privacyActive ? 1 : 0;
        this.intern.activeCustomAdapter.updateFishingPose(fs);
      }

      this.world3d.stepEnvironment(safeDt, this.waterPhase, this.caughtCount, this.bucketBounce);
      this.stepLabels(safeDt);
      this.renderHud();
      return;
    }

    // 1) Step Fishing FSM & Pose Targets
    const k = 1 - Math.exp(-11 * safeDt);
    this.phaseTime += safeDt;
    let targetRodBend = 0.08;
    let targetLeanZ = 0.04;
    let targetLeanX = 0.02;
    let targetEar = 0;
    let chargePull = 0;

    if (this.phase === 'charging') {
      this.chargePower += this.chargeDir * safeDt * 1.18;
      if (this.chargePower >= 1) {
        this.chargePower = 1;
        this.chargeDir = -1;
      }
      if (this.chargePower <= 0.05) {
        this.chargePower = 0.05;
        this.chargeDir = 1;
      }
      chargePull = this.chargePower;
      targetRodBend = -0.35 - this.chargePower * 0.45;
      targetLeanZ = -0.14 - this.chargePower * 0.14;
      targetEar = 0.12;
    } else if (this.phase === 'casting') {
      this.castProgress += safeDt * 2.4;
      const whip = Math.sin(clamp(this.castProgress, 0, 1) * Math.PI);
      targetRodBend = whip * 0.55;
      targetLeanZ = 0.16 * whip;
      if (this.castProgress >= 1) this.enterWaiting();
    } else if (this.phase === 'waiting') {
      this.jigCooldown = Math.max(0, this.jigCooldown - safeDt);
      targetRodBend = 0.08 + Math.sin(this.bobberPhase) * 0.02;
      targetLeanZ = 0.05;
      if (
        !this.nibbleDone &&
        this.waitDuration > 6.5 &&
        this.phaseTime >= this.waitDuration * 0.58
      ) {
        this.nibbleDone = true;
        const bp = this.computeBobberTarget(this.tmpTargetBob);
        this.world3d.spawnWaterRipple(bp.x, bp.z, 0.72);
        this.rodBend += 0.14;
      }
      if (this.phaseTime >= this.waitDuration) this.triggerBite();
    } else if (this.phase === 'bite') {
      targetRodBend = 0.44 + Math.sin(this.strugglePhase) * 0.09;
      targetLeanZ = 0.12;
      targetEar = 0.28;
      if (this.phaseTime >= this.biteWindow) {
        if (this.playMode === 'companion') this.startCatAutoReel();
        else this.finishEscape(t('fishing.escape_missed_bite'));
      }
    } else if (this.phase === 'reeling') {
      this.updateReeling(safeDt);
      targetRodBend = this.onFish
        ? 0.72 + Math.sin(this.strugglePhase) * 0.12
        : 0.94 + Math.sin(this.strugglePhase * 1.3) * 0.16;
      targetLeanZ = this.onFish ? -0.22 : 0.16;
      targetLeanX = Math.sin(this.strugglePhase * 0.7) * 0.06;
      targetEar = this.onFish ? 0.14 : -0.45;
    } else if (this.phase === 'auto_reeling') {
      targetRodBend = 0.65 + Math.sin(this.strugglePhase) * 0.1;
      targetLeanZ = -0.18;
      targetEar = 0.16;
      if (Math.random() < safeDt * 8) {
        const bp = this.computeBobberTarget(this.tmpTargetBob);
        this.world3d.spawnSplash3D(bp, 2);
        this.world3d.spawnWaterRipple(bp.x, bp.z, 0.75);
      }
      if (this.phaseTime >= 1.25) this.finishCatch(true);
    } else if (this.phase === 'caught') {
      targetRodBend = -0.12;
      targetLeanZ = -0.05;
      targetEar = 0.22;
      this.resultTimer -= safeDt;
      if (this.resultTimer <= 0) {
        if (this.playMode === 'companion' && (this.hasUnlimitedCasts() || this.fishingCasts > 0)) {
          this.startCast(0.45 + Math.random() * 0.42);
        } else {
          this.phase = 'idle';
          this.phaseTime = 0;
          this.world3d.fishGroup.visible = false;
          if (this.playMode === 'companion' && !this.hasUnlimitedCasts() && this.fishingCasts <= 0) {
            this.showNoCastsNotice();
          }
        }
      }
    } else if (this.phase === 'escaped') {
      targetRodBend = 0.02;
      targetLeanZ = 0.06;
      targetEar = -0.44;
      this.resultTimer -= safeDt;
      if (this.resultTimer <= 0) {
        if (this.playMode === 'companion' && (this.hasUnlimitedCasts() || this.fishingCasts > 0)) {
          this.startCast(0.45 + Math.random() * 0.42);
        } else {
          this.phase = 'idle';
          this.phaseTime = 0;
          if (this.playMode === 'companion' && !this.hasUnlimitedCasts() && this.fishingCasts <= 0) {
            this.showNoCastsNotice();
          }
        }
      }
    } else if (this.phase === 'idle') {
      if (this.playMode === 'companion' && (this.hasUnlimitedCasts() || this.fishingCasts > 0) && this.phaseTime >= 1.1) {
        this.startCast(0.5 + Math.random() * 0.36);
      }
    }

    this.rodBend += (targetRodBend - this.rodBend) * k;
    this.catLeanX += (targetLeanX - this.catLeanX) * k;
    this.catLeanZ += (targetLeanZ - this.catLeanZ) * k;
    this.earPerk += (targetEar - this.earPerk) * k;
    this.barAppear += ((this.phase === 'reeling' ? 1 : 0) - this.barAppear) * (1 - Math.exp(-14 * safeDt));

    this.world3d.setRodAndLineVisible(true);
    if (this.phase === 'caught' && this.lastResult) {
      this.world3d.fishGroup.visible = true;
    }

    // 2) Override Real 3D KuroCat Body Deformation, Head Look & Tail Energy
    const caughtHop =
      this.phase === 'caught' ? Math.abs(Math.sin(this.phaseTime * 7.2)) * 0.08 : 0;
    this.intern.bend.x = this.catLeanX;
    this.intern.bend.z = this.catLeanZ;
    this.intern.bend.bellySwell = 0;
    this.intern.bend.squash =
      Math.sin(this.waterPhase * 1.1) * 0.015 +
      (this.phase === 'reeling' ? (this.onFish ? -0.04 : 0.04) : 0) -
      caughtHop * 0.5;

    const isNaiwaFishing = this.intern.currentSkin?.id === 'naiwa';
    const targetBob = this.computeBobberTarget(this.tmpTargetBob);
    if (this.phase === 'caught') {
      this.tmpGripBase.set(0.9, 0.03, 0.22);
    } else if (isNaiwaFishing) {
      // Positioned squarely inside standing Naiwa's natural chest/belly reach envelope (ZERO arm clamping, ZERO belly clipping!)
      const chargeLift = this.phase === 'charging' ? chargePull * 0.075 : 0;
      const chargeBack = this.phase === 'charging' ? -chargePull * 0.04 : 0;
      const reelPullY =
        this.phase === 'reeling' || this.phase === 'auto_reeling'
          ? (this.onFish ? 0.04 : -0.02) + Math.sin(this.strugglePhase) * 0.018
          : 0;
      this.tmpGripBase.set(
        0.05 + this.catLeanX * 0.22,
        0.84 + chargeLift + reelPullY,
        0.48 + this.catLeanZ * 0.14 + chargeBack,
      );
    } else {
      this.tmpGripBase.set(0.08 + this.catLeanX * 0.45, 0.58, 0.68 + this.catLeanZ * 0.35);
    }

    const lineInWater =
      this.phase === 'casting' ||
      this.phase === 'waiting' ||
      this.phase === 'bite' ||
      this.phase === 'reeling' ||
      this.phase === 'auto_reeling';

    if (this.phase === 'casting') {
      const u = clamp(this.castProgress, 0, 1);
      this.tmpStartCast.set(
        this.tmpGripBase.x + 0.1,
        this.tmpGripBase.y + 1.3,
        this.tmpGripBase.z + 0.5,
      );
      this.bobberWorld.lerpVectors(this.tmpStartCast, targetBob, u);
      this.bobberWorld.y += Math.sin(u * Math.PI) * 1.05;
    } else if (this.phase === 'waiting') {
      this.bobberWorld.copy(targetBob);
      this.bobberWorld.y += Math.sin(this.bobberPhase) * 0.026;
    } else if (this.phase === 'bite') {
      this.bobberWorld.copy(targetBob);
      this.bobberWorld.y -= 0.075 + Math.sin(this.bobberPhase) * 0.032;
    } else if (this.phase === 'reeling' || this.phase === 'auto_reeling') {
      this.bobberWorld.copy(targetBob);
      this.bobberWorld.x += Math.sin(this.strugglePhase * 0.75) * 0.16;
      this.bobberWorld.z += Math.cos(this.strugglePhase * 0.55) * 0.11;
      this.bobberWorld.y -= 0.055;
    } else {
      this.bobberWorld.copy(targetBob);
    }

    const lookYaw =
      this.phase === 'caught'
        ? Math.sin(this.phaseTime * 5) * 0.12
        : clamp((this.bobberWorld.x - this.intern.homePos.x) * 0.28, -0.36, 0.42);
    const lookPitch =
      this.phase === 'caught'
        ? -0.09
        : this.phase === 'charging'
          ? -0.14
          : this.phase === 'bite'
            ? 0.04
            : 0.16;
    const lookRoll =
      this.phase === 'reeling'
        ? (this.onFish ? -0.12 : 0.14) + Math.sin(this.strugglePhase * 0.8) * 0.04
        : this.phase === 'caught'
          ? Math.sin(this.phaseTime * 6) * 0.11
          : 0.02;

    this.intern.headRot.yaw = lookYaw;
    this.intern.headRot.pitch = lookPitch;
    this.intern.headRot.roll = lookRoll;
    this.intern.deformCatBody();
    this.intern.placeHeadAndCollar();
    this.intern.catRoot.position.y = this.intern.homePos.y + caughtHop;
    this.intern.catRoot.rotation.z = 0;
    this.intern.catRoot.updateMatrixWorld(true);

    this.headTopWorld.set(0, 0.64, 0.05).applyMatrix4(this.intern.headMount.matrixWorld);

    if (this.phase === 'bite' || this.phase === 'reeling' || this.phase === 'caught') {
      this.intern.tailPhase =
        (this.intern.tailPhase + safeDt * (this.phase === 'bite' ? 6.5 : 4.2)) % (Math.PI * 200);
    }

    // 3) Drive Real 3D Eyes & Ears for Expressive Fishing Moods
    const crossVal =
      this.phase === 'escaped'
        ? 0.78
        : this.phase === 'reeling'
          ? this.onFish
            ? 0.3
            : 0.52
          : this.phase === 'charging'
            ? 0.28
            : 0;
    const curiousVal = this.phase === 'bite' ? 0.95 : this.phase === 'casting' ? 0.45 : 0;

    for (const e of this.intern.ears) {
      const airplane = Math.max(0, -this.earPerk) * 0.65;
      e.group.rotation.z = -e.s * (e.tilt + airplane - Math.max(0, this.earPerk) * 0.32);
      e.group.rotation.x = -0.06 - airplane * 0.22 + curiousVal * 0.12;
    }

    this.tmpInvHead.copy(this.intern.headMount.matrixWorld).invert();
    this.tmpLocalLook.copy(this.bobberWorld).applyMatrix4(this.tmpInvHead);
    const gx = clamp(this.tmpLocalLook.x * 0.65, -0.85, 0.85);
    const gy = clamp((this.tmpLocalLook.y - 0.1) * 0.55, -0.75, 0.65);

    const isHappy = this.phase === 'caught';
    this.intern.blushMat.opacity = isHappy
      ? 0.58
      : this.phase === 'reeling' && this.onFish
        ? 0.34
        : 0;
    this.intern.yawnGroup.visible = this.phase === 'caught' || this.phase === 'bite';
    if (this.intern.yawnGroup.visible) {
      const s = this.phase === 'caught' ? 0.68 : 0.48;
      this.intern.yawnGroup.scale.set(s, s, 1);
    }

    for (const e of this.intern.eyes) {
      e.blush.visible = this.intern.blushMat.opacity > 0.02;
      if (isHappy) {
        e.mesh.visible = false;
        e.closedArc.visible = false;
        e.squintSlit.visible = false;
        e.happyArc.visible = true;
      } else if (e.mesh.visible) {
        e.happyArc.visible = false;
        (e.mat.uniforms.uPupilCenter.value as THREE.Vector2).set(gx * 0.38, gy * 0.32);
        e.mat.uniforms.uCross.value = crossVal;
        e.mat.uniforms.uCurious.value = curiousVal;
        if (curiousVal > 0.3) {
          (e.mat.uniforms.uPupilRad.value as THREE.Vector2).set(0.58, 0.78);
          e.mat.uniforms.uShineAmt.value = 1.2;
        }
      }
    }

    // 4) Update 3D Fishing Rod, Spinning Reel & Line
    let lineColorOverride: string | undefined;
    let tensionShake = 0;
    if (this.phase === 'reeling' && this.reelMode === 'wheel') {
      tensionShake = clamp(this.wheelTension, 0, 1);
      lineColorOverride =
        this.wheelFishState === 'rush' || this.wheelTension > 0.78
          ? '#ef4444'
          : this.wheelFishState === 'warning' || this.wheelTension > 0.55
            ? '#fbbf24'
            : '#4ade80';
    }
    this.world3d.updateRodAndLine(
      this.tmpGripBase,
      targetBob,
      this.rodBend,
      chargePull,
      this.bobberWorld,
      lineInWater,
      this.phase === 'reeling' || this.phase === 'auto_reeling',
      this.onFish,
      this.strugglePhase,
      this.waterPhase,
      this.reelSpinPhase,
      lineColorOverride,
      tensionShake,
      this.phase === 'caught',
      isNaiwaFishing,
    );

    // 5) Compute Caught Showcase Target First (so paws hug the EXACT live item position with ZERO gap!)
    const caughtLeapU = this.phase === 'caught' ? clamp(this.phaseTime / 0.48, 0, 1) : 0;
    const caughtLeapEase = 1 - Math.pow(1 - caughtLeapU, 3);
    if (this.phase === 'caught') {
      const showcaseBob = Math.sin(this.phaseTime * 5.2) * 0.04 + caughtHop * 0.55;
      if (isNaiwaFishing) {
        this.tmpShowcasePos.set(0.0, 1.01 + showcaseBob, 0.58);
      } else {
        this.tmpShowcasePos.set(0.0, 0.94 + showcaseBob, 0.8);
      }
    }

    // 6) Position Real 3D KuroCat Arms:
    // Caught phase: both paws snugly cradle/hug the left & right flanks of the caught item!
    // Active fishing: arm.s < 0 cranks the revolving 3D reel knob; arm.s > 0 grips the cork rod handle.
    const shake = this.phase === 'reeling' ? Math.sin(this.strugglePhase) * 0.028 : 0;
    if (this.phase === 'caught') {
      const catchId = this.lastResult?.fish.id ?? 'drumstick';
      let halfSpanX = 0.18;
      let pawYOff = -0.015;
      let pawZOff = 0.02;
      if (catchId === 'salmon') {
        halfSpanX = 0.215;
        pawYOff = -0.015;
        pawZOff = 0.025;
      } else if (catchId === 'lobster') {
        halfSpanX = 0.17;
        pawYOff = -0.025;
        pawZOff = 0.02;
      } else if (catchId === 'crown') {
        halfSpanX = 0.24;
        pawYOff = -0.055;
        pawZOff = 0.02;
      }
      const hugBlend = smoothstep(0.22, 0.94, caughtLeapU);
      const naiwaSpanScale = isNaiwaFishing ? 0.76 : 1.0;
      const curSpan = mix(halfSpanX + 0.12, halfSpanX * naiwaSpanScale, hugBlend);
      const hugY = this.tmpShowcasePos.y + pawYOff;
      const hugZ = mix(0.7, this.tmpShowcasePos.z + pawZOff, hugBlend);
      this.tmpGripL.set(this.tmpShowcasePos.x - curSpan, hugY, hugZ);
      this.tmpGripR.set(this.tmpShowcasePos.x + curSpan, hugY, hugZ);
    } else {
      const dir = this.tmpV1.subVectors(targetBob, this.tmpGripBase);
      dir.y = 0;
      if (dir.lengthSq() < 1e-4) dir.set(0.2, 0, 1);
      dir.normalize();
      this.world3d.getCrankKnobWorld(this.tmpGripL);
      if (isNaiwaFishing) {
        // Grip visible cork/rod shaft cleanly above-right of the golden spinning reel (100% unobstructed!)
        this.world3d.getRodPointWorld(0.15, this.tmpGripR);
        this.tmpGripR.y += shake;
      } else {
        this.tmpGripL.x -= 0.036;
        this.tmpGripL.y -= 0.008;
        this.tmpGripL.z -= 0.018;
        this.tmpGripR
          .copy(this.tmpGripBase)
          .addScaledVector(dir, -0.04)
          .add(this.tmpArmOffset1.set(0.06, -0.02 + shake, 0.02));
      }
    }

    if (this.intern.activeCustomAdapter?.updateFishingPose) {
      const fs = this.fishingAdapterState;
      fs.active = true;
      fs.dt = safeDt;
      fs.elapsed = this.intern.elapsed;
      fs.phase = this.phase;
      fs.phaseTime = this.phaseTime;
      fs.rootPos.copy(this.intern.catRoot.position);
      fs.rootRot.copy(this.intern.catRoot.rotation);
      fs.rootScale = this.intern.catRoot.scale.x;
      fs.leftHandWorld.copy(this.tmpGripL);
      fs.rightHandWorld.copy(this.tmpGripR);
      fs.lookTargetWorld.copy(this.phase === 'caught' ? this.tmpShowcasePos : this.bobberWorld);
      fs.leanX = this.catLeanX;
      fs.leanZ = this.catLeanZ;
      fs.rodBend = this.rodBend;
      fs.chargePower = chargePull;
      fs.onFish = this.onFish;
      fs.caughtHop = caughtHop;
      fs.strugglePhase = this.strugglePhase;
      fs.reelSpinPhase = this.reelSpinPhase;
      fs.privacyAmt = 0;
      this.intern.activeCustomAdapter.updateFishingPose(fs);
    }

    for (const arm of this.intern.arms) {
      this.intern.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(arm.s < 0 ? this.tmpGripL : this.tmpGripR);

      if (this.phase === 'caught') {
        this.tmpArmOffset1.set(arm.s * 0.09, -0.04, 0.14);
        this.tmpArmOffset2.set(arm.s * 0.05, -0.01, 0.09);
      } else {
        this.tmpArmOffset1.set(arm.s * 0.11, -0.04, 0.14);
        this.tmpArmOffset2.set(arm.s * 0.04, 0.02, 0.08);
      }
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.38).add(this.tmpArmOffset1);
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72).add(this.tmpArmOffset2);

      arm.limb.update(
        (u, out) => {
          const m = 1 - u;
          const m2 = m * m;
          const u2 = u * u;
          out.set(
            m2 * m * arm.shoulder.x +
              3 * m2 * u * arm.c1.x +
              3 * m * u2 * arm.c2.x +
              u2 * u * arm.hand.x,
            m2 * m * arm.shoulder.y +
              3 * m2 * u * arm.c1.y +
              3 * m * u2 * arm.c2.y +
              u2 * u * arm.hand.y,
            m2 * m * arm.shoulder.z +
              3 * m2 * u * arm.c1.z +
              3 * m * u2 * arm.c2.z +
              u2 * u * arm.hand.z,
          );
        },
        (u) => mix(0.114, 0.084, smoothstep(0.0, 0.88, u)),
      );

      arm.paw.position.copy(arm.hand);
      arm.paw.scale.set(0.125, 0.088, 0.118);
      if (this.phase === 'caught') {
        // Cup both plush paws inward around the caught item's flanks
        arm.paw.rotation.set(-0.34, -arm.s * 0.38, -arm.s * 0.52);
      } else {
        arm.paw.rotation.set(0.22, arm.s * -0.18, 0);
      }
    }

    // 7) Animate 3D Leaping Catch Showcase + Mid-Air Splash Sprays
    if (this.phase === 'caught' && this.world3d.fishGroup.visible && this.lastResult) {
      this.catchShowcasePhase = (this.catchShowcasePhase + safeDt * 1.35) % (Math.PI * 200);
      this.world3d.fishGroup.position.lerpVectors(targetBob, this.tmpShowcasePos, caughtLeapEase);
      this.world3d.fishGroup.position.y += Math.sin(caughtLeapU * Math.PI) * 1.12;
      if (caughtLeapU < 1) {
        this.world3d.fishGroup.rotation.set(
          0,
          -Math.PI * 0.25,
          (1 - caughtLeapU) * Math.PI * 1.4,
        );
      } else {
        const gentleSpin =
          this.lastResult.fish.id === 'crown'
            ? this.catchShowcasePhase
            : Math.sin(this.phaseTime * 1.9) * 0.42;
        this.world3d.fishGroup.rotation.set(
          Math.sin(this.phaseTime * 5) * 0.07,
          gentleSpin,
          Math.sin(this.phaseTime * 6) * 0.08,
        );
      }
      const fx = this.world3d.animateCatchModel(this.lastResult.fish.id, safeDt);
      if (fx.splashBurst) {
        this.world3d.spawnSplash3D(
          this.world3d.fishGroup.position,
          2 + Math.floor(Math.random() * 2),
          fx.splashColor,
          0.72,
        );
      }
    }

    // 7) Step 3D Water Ripples, Shadows, Lotus, Bucket, Particles & HUD Labels
    this.world3d.stepEnvironment(safeDt, this.waterPhase, this.caughtCount, this.bucketBounce);
    this.stepLabels(safeDt);

    // 8) Render Synchronized 2D HUD onto hudCanvas
    this.renderHud();
  }

  // ===========================================================================
  // Internal Fishing Mechanics & Physics
  // ===========================================================================

  private isPrivacyActive(): boolean {
    return Boolean(this.engine3d.privacyMode || this.intern.privacyClose > 0.08);
  }

  private isTreatActive(): boolean {
    return Boolean(this.engine3d.getTreatStatus().active);
  }

  private engineManagesCrown(): boolean {
    const ext = this.engine3d as unknown as {
      setCrownVisible?: unknown;
      setWearCrown?: unknown;
    };
    return typeof ext.setCrownVisible === 'function' || typeof ext.setWearCrown === 'function';
  }

  private syncHeadAccessories(): void {
    const isNonCat = isNonCatBreedId(this.intern.currentSkin?.id);
    const showCrown = !isNonCat && this.crownUnlocked && this.wearCrown;
    const hasCustomHat = !isNonCat && Boolean(this.callbacks.hasCustomHeadAccessory?.());
    this.world3d.hatGroup.visible = this.active && !isNonCat && !showCrown && !hasCustomHat;
    // Avoid Z-fighting if KuroCatEngine3D itself renders the permanent crown on headMount
    this.world3d.setFallbackCrownVisible(this.active && showCrown && !this.engineManagesCrown());
  }

  private scheduleTimer(fn: () => void, delayMs: number): void {
    const id = window.setTimeout(() => {
      this.pendingTimers.delete(id);
      if (!this.active || this.disposed) return;
      fn();
    }, delayMs);
    this.pendingTimers.add(id);
  }

  private clearPendingTimers(): void {
    for (const id of this.pendingTimers) {
      window.clearTimeout(id);
    }
    this.pendingTimers.clear();
  }

  private computeBobberTarget(out: THREE.Vector3): THREE.Vector3 {
    const dist = this.castPower;
    return out.set(
      this.pondCenter.x - 0.12 + dist * 0.52,
      this.pondCenter.y,
      this.pondCenter.z - 0.24 + dist * 0.5,
    );
  }

  private addFloatLabel(pos: THREE.Vector3, text: string, color = '#d4f044'): void {
    this.labels.push({
      world: pos.clone(),
      vy: 0.42,
      text,
      color,
      life: 0,
      maxLife: 1.35,
    });
  }

  private stepLabels(dt: number): void {
    for (let i = this.labels.length - 1; i >= 0; i--) {
      const lb = this.labels[i];
      lb.life += dt;
      lb.world.y += lb.vy * dt;
      if (lb.life >= lb.maxLife) this.labels.splice(i, 1);
    }
  }

  private pickFish(): FishSpec {
    if (this.forcedFishId) {
      const f = FISH_CATALOG.find((x) => x.id === this.forcedFishId);
      this.forcedFishId = null;
      if (f) return f;
    }
    if (FISHING_TEST_PICKER_ENABLED && this.testTargetFishId) {
      const locked = FISH_CATALOG.find((x) => x.id === this.testTargetFishId);
      if (locked) return locked;
    }
    const lucky = this.luckyCastsLeft > 0;
    let r = Math.random();
    for (let i = 0; i < FISH_CATALOG.length; i++) {
      r -= lucky ? FISH_CATALOG[i].luckyChance : FISH_CATALOG[i].chance;
      if (r <= 0) return FISH_CATALOG[i];
    }
    return FISH_CATALOG[0];
  }

  private rollWaitDuration(): number {
    return rollFishingWaitDuration(this.ruleMode, this.luckyCastsLeft);
  }

  private showNoCastsNotice(): void {
    const rem = Math.max(1, KEYS_PER_FISHING_CAST - this.typingProgress);
    const noticeText = this.typingCountEnabled
      ? t('fishing.notice_no_casts_typing', { rem })
      : t('fishing.notice_no_casts_hint', { keys: KEYS_PER_FISHING_CAST });
    this.showResultCard(
      {
        fish: this.currentFish || FISH_CATALOG[0],
        noticeText,
        noticeColor: '#fb7185',
      },
      3.2,
    );
  }

  private startCast(power: number): void {
    const unlimited = this.hasUnlimitedCasts();
    if (!unlimited && this.fishingCasts <= 0) {
      this.phase = 'idle';
      this.phaseTime = 0;
      this.castConsumedOnLine = false;
      this.showNoCastsNotice();
      this.updateTopBarUI();
      this.emitSnapshot();
      return;
    }
    if (!unlimited) {
      this.fishingCasts -= 1;
      this.castConsumedOnLine = true;
    } else {
      this.castConsumedOnLine = false;
    }
    this.castPower = clamp(power, 0.2, 1);
    this.phase = 'casting';
    this.phaseTime = 0;
    this.castProgress = 0;
    this.world3d.fishGroup.visible = false;
    this.sfx.playCast();
    if (this.castPower >= 0.94) {
      this.addFloatLabel(this.headTopWorld, t('fishing.toast_max_cast'), '#ffd43b');
    }
    this.updateTopBarUI();
    this.emitSnapshot();
  }

  private enterWaiting(): void {
    this.phase = 'waiting';
    this.phaseTime = 0;
    this.waitDuration = this.rollWaitDuration();
    this.jigCooldown = 0;
    this.jigReduceCount = 0;
    this.nibbleDone = false;
    const bp = this.computeBobberTarget(this.tmpTargetBob);
    this.world3d.spawnWaterRipple(bp.x, bp.z, 1.0);
    this.world3d.spawnSplash3D(bp, 10);
    this.sfx.playPlop();
  }

  private isGoldRodActive(): boolean {
    return this.goldRodUnlocked && this.useGoldRod;
  }

  private getActiveBarHeight(): number {
    return this.isGoldRodActive() ? FISHING_ROD.goldBarHeight : FISHING_ROD.barHeight;
  }

  private startPlayerReeling(): void {
    this.dismissResultCard();
    const fish = this.currentFish || this.pickFish();
    const isCrown = fish.id === 'crown';
    const barH = this.getActiveBarHeight();
    this.currentFish = fish;
    this.phase = 'reeling';
    this.phaseTime = 0;
    this.fishPos = isCrown ? 0.22 : 0.36;
    this.barPos = clamp(
      this.fishPos - barH * 0.5,
      0.04,
      1 - barH,
    );
    this.barVel = 0;
    this.fishVel = 0;
    this.fishTarget = isCrown ? 0.28 : 0.44;
    this.fishRetargetTimer = isCrown ? 0.72 : 0.68;
    this.catchProgress = this.reelMode === 'wheel' ? 0.14 : isCrown ? 0.28 : 0.26;
    this.isPerfect = true;
    this.perfectGrace = 0.65;
    this.onFish = true;

    this.wheelTension = 0.16;
    this.wheelOverloadTimer = 0;
    this.wheelFishState = 'calm';
    this.wheelStateTimer = isCrown ? 1.65 : 1.95;
    this.wheelNotchAccum = 0;
    this.wheelScrollCooldown = 0;

    const luckyChestBonus = this.luckyCastsLeft > 0 ? 0.15 : 0;
    const chestChance =
      FISHING_ROD.treasureChance + (this.castPower >= 0.94 ? 0.15 : 0) + luckyChestBonus;
    this.chestActive = FISHING_TREASURE_CHEST_ENABLED && this.reelMode === 'bar' && Math.random() < chestChance;
    this.chestPos = 0.2 + Math.random() * 0.62;
    this.chestProgress = 0;
    this.chestLocked = false;
    this.chestDelay = 0.85;

    const bp = this.computeBobberTarget(this.tmpTargetBob);
    this.world3d.spawnSplash3D(bp, 14);
    this.world3d.spawnWaterRipple(bp.x, bp.z, 1.1);
    const startLabel =
      this.reelMode === 'wheel'
        ? t('fishing.toast_reel_wheel_start')
        : t('fishing.toast_reel_bar_start');
    this.addFloatLabel(bp.clone().add(new THREE.Vector3(0, 0.36, 0)), startLabel, '#d4f044');
  }

  private pickNaiwaAutoToast(isCrown: boolean): string {
    if (isCrown) return t('fishing.toast_naiwa_auto_crown');
    const keys = [
      'fishing.toast_naiwa_auto_1',
      'fishing.toast_naiwa_auto_2',
      'fishing.toast_naiwa_auto_3',
      'fishing.toast_naiwa_auto_4',
    ] as const;
    let idx = Math.floor(Math.random() * keys.length);
    if (idx === this.lastNaiwaAutoIdx) idx = (idx + 1 + Math.floor(Math.random() * (keys.length - 1))) % keys.length;
    this.lastNaiwaAutoIdx = idx;
    return t(keys[idx]);
  }

  private startCatAutoReel(): void {
    this.phase = 'auto_reeling';
    this.phaseTime = 0;
    const bp = this.computeBobberTarget(this.tmpTargetBob);
    const isCrown = this.currentFish.id === 'crown';
    const isNaiwa = this.intern.currentSkin?.id === 'naiwa';
    this.world3d.spawnSplash3D(bp, isCrown ? 18 : 10);
    const autoText = isNaiwa
      ? this.pickNaiwaAutoToast(isCrown)
      : isCrown
        ? t('fishing.toast_cat_auto_crown')
        : t('fishing.toast_cat_auto');
    this.addFloatLabel(
      this.headTopWorld,
      autoText,
      isCrown ? '#ffd43b' : '#67e8f9',
    );
    if (!isNonCatBreedId(this.intern.currentSkin?.id)) {
      this.sfx.playMeow();
    }
  }

  /** Dev-only helper to inspect specific fishing phases (reeling / caught) deterministically. */
  public debugForcePhase(phase: 'reeling' | 'caught', catchId: FishingCatchId = 'salmon'): void {
    if (!this.active) return;
    const found = FISH_CATALOG.find((x) => x.id === catchId) ?? FISH_CATALOG[0];
    this.currentFish = found;
    if (phase === 'reeling') {
      this.startPlayerReeling();
      this.holding = true;
      this.onFish = true;
      this.reelSpinVel = 18;
    } else if (phase === 'caught') {
      this.finishCatch(false);
      this.phaseTime = 0.72;
      this.resultTimer = 60;
      this.resultCardTimer = 60;
    }
  }

  private triggerWheelNotch(): void {
    this.sfx.unlock();
    if (this.phase === 'waiting') {
      this.reelSpinVel = Math.min(28, this.reelSpinVel + 9);
      const bp = this.computeBobberTarget(this.tmpTargetBob);
      this.world3d.spawnWaterRipple(bp.x, bp.z, 0.78);
      this.sfx.playRatchetClick(0.15, 0.1, false);
      if (this.jigCooldown <= 0 && this.jigReduceCount < 3) {
        this.jigCooldown = 0.75;
        this.jigReduceCount += 1;
        const boost = 1.4 + Math.random() * 0.8;
        this.waitDuration = Math.max(this.phaseTime + 0.8, this.waitDuration - boost);
        this.addFloatLabel(
          bp.clone().add(new THREE.Vector3(0, 0.25, 0)),
          t('fishing.toast_wheel_jig', { cur: this.jigReduceCount, max: 3 }),
          '#d4f044',
        );
      }
      return;
    }

    if (this.phase === 'bite') {
      this.startPlayerReeling();
    }

    if (this.phase !== 'reeling' || this.reelMode !== 'wheel') return;

    const diff = this.currentFish.difficulty / 100;
    this.wheelScrollCooldown = 0.22;

    if (this.wheelFishState === 'rush') {
      this.reelSpinVel = Math.max(-6, this.reelSpinVel + 5);
      this.wheelTension = Math.min(1, this.wheelTension + (0.21 + diff * 0.10));
      this.catchProgress = Math.min(1, this.catchProgress + 0.005);
      if (this.wheelTension > 0.78) this.isPerfect = false;
      this.sfx.playRatchetClick(this.catchProgress, this.wheelTension, true);
      const bp = this.computeBobberTarget(this.tmpTargetBob);
      this.world3d.spawnSplash3D(bp, 3, '#fb7185');
    } else if (this.wheelFishState === 'warning') {
      this.reelSpinVel = Math.min(30, this.reelSpinVel + 9);
      this.wheelTension = Math.min(1, this.wheelTension + 0.105);
      this.catchProgress = Math.min(1, this.catchProgress + (0.026 - diff * 0.010));
      this.sfx.playRatchetClick(this.catchProgress, this.wheelTension, false);
    } else {
      this.reelSpinVel = Math.min(32, this.reelSpinVel + 10.5);
      this.wheelTension = Math.min(0.92, this.wheelTension + 0.048);
      this.catchProgress = Math.min(1, this.catchProgress + (0.041 - diff * 0.017));
      this.sfx.playRatchetClick(this.catchProgress, this.wheelTension, false);
      const bp = this.computeBobberTarget(this.tmpTargetBob);
      this.world3d.spawnSplash3D(bp, 2, '#d4f3ff');
      this.world3d.spawnWaterRipple(bp.x, bp.z, 0.72);
    }

    if (this.catchProgress >= 1) {
      this.catchProgress = 1;
      this.finishCatch(false);
    }
  }

  private updateFishAI(dt: number): void {
    const fish = this.currentFish;
    const diff = fish.difficulty / 100;
    this.fishRetargetTimer -= dt;

    if (this.fishRetargetTimer <= 0) {
      const b = fish.behavior;
      if (b === 'smooth') {
        this.fishTarget = clamp(this.fishPos + (Math.random() - 0.5) * 0.38, 0.1, 0.88);
        this.fishRetargetTimer = 0.9 + Math.random() * 0.65;
      } else if (b === 'mixed') {
        const hop = Math.random() < 0.68;
        const span = hop ? 0.26 + diff * 0.26 : 0.1;
        this.fishTarget = clamp(this.fishPos + (Math.random() - 0.5) * span * 2, 0.08, 0.9);
        this.fishRetargetTimer = hop ? 0.65 + Math.random() * 0.55 : 0.82 + Math.random() * 0.52;
      } else if (b === 'dart') {
        const dash = Math.random() < 0.62;
        const dir =
          this.fishPos > 0.7 ? -1 : this.fishPos < 0.3 ? 1 : Math.random() < 0.5 ? 1 : -1;
        const jump = dash ? (0.26 + Math.random() * 0.2) * dir : (Math.random() - 0.5) * 0.15;
        this.fishTarget = clamp(this.fishPos + jump, 0.08, 0.92);
        this.fishRetargetTimer = dash ? 0.55 + Math.random() * 0.42 : 0.72 + Math.random() * 0.44;
      } else {
        const roll = Math.random();
        if (roll < 0.42) {
          this.fishTarget = 0.08 + Math.random() * 0.24;
          this.fishRetargetTimer = 0.62 + Math.random() * 0.44;
        } else if (roll < 0.74) {
          this.fishTarget = 0.36 + Math.random() * 0.28;
          this.fishRetargetTimer = 0.58 + Math.random() * 0.42;
        } else {
          this.fishTarget = 0.66 + Math.random() * 0.24;
          this.fishRetargetTimer = 0.58 + Math.random() * 0.38;
        }
      }
    }

    const isCrown = fish.id === 'crown';
    const accel = (2.1 + diff * 3.8) * (isCrown ? 0.94 : 1.0);
    const maxSpd = (0.30 + diff * 0.54) * (isCrown ? 0.98 : 1.0);
    const err = this.fishTarget - this.fishPos;
    this.fishVel += clamp(err * accel * 4.2, -accel, accel) * dt;
    this.fishVel *= Math.exp(-(3.8 - diff * 0.75) * dt);
    this.fishVel = clamp(this.fishVel, -maxSpd, maxSpd);
    this.fishPos += this.fishVel * dt;

    if (this.fishPos < 0.05) {
      this.fishPos = 0.05;
      this.fishVel = Math.abs(this.fishVel) * 0.22;
    }
    if (this.fishPos > 0.95) {
      this.fishPos = 0.95;
      this.fishVel = -Math.abs(this.fishVel) * 0.22;
    }
  }

  private updateWheelReeling(dt: number): void {
    const fish = this.currentFish;
    const diff = fish.difficulty / 100;
    const isCrown = fish.id === 'crown';

    this.wheelScrollCooldown = Math.max(0, this.wheelScrollCooldown - dt);
    this.wheelStateTimer -= dt;

    if (this.wheelStateTimer <= 0) {
      if (this.wheelFishState === 'calm') {
        this.wheelFishState = 'warning';
        this.wheelStateTimer = isCrown ? 0.62 : 0.54;
        this.sfx.playTensionWarn();
        const bp = this.computeBobberTarget(this.tmpTargetBob);
        this.world3d.spawnSplash3D(bp, 7, '#fde047');
        this.world3d.spawnWaterRipple(bp.x, bp.z, 1.05);
      } else if (this.wheelFishState === 'warning') {
        this.wheelFishState = 'rush';
        this.wheelStateTimer = 1.2 + diff * 0.75 + Math.random() * 0.35;
        const bp = this.computeBobberTarget(this.tmpTargetBob);
        this.world3d.spawnSplash3D(bp, 10, '#fb7185');
        this.world3d.spawnWaterRipple(bp.x, bp.z, 1.2);
      } else {
        this.wheelFishState = 'calm';
        this.wheelStateTimer = (isCrown ? 1.55 : 1.85) + (1 - diff) * 0.55 + Math.random() * 0.35;
        this.addFloatLabel(
          this.headTopWorld.clone().add(new THREE.Vector3(0.25, 0.02, 0)),
          t('fishing.toast_wheel_green'),
          '#4ade80',
        );
      }
    }

    const scrollingNow = this.wheelScrollCooldown > 0;
    if (this.wheelFishState === 'rush') {
      this.onFish = !scrollingNow;
      if (!scrollingNow) {
        this.reelSpinVel += (-14.5 - this.reelSpinVel) * (1 - Math.exp(-8 * dt));
        this.wheelTension = Math.max(0.26, this.wheelTension - 0.44 * dt);
        this.catchProgress = Math.max(0.05, this.catchProgress - (0.036 + diff * 0.032) * dt);
        this.sfx.playDragSlip();
      } else {
        this.wheelTension = Math.min(1, this.wheelTension + (0.36 + diff * 0.18) * dt);
      }
    } else if (this.wheelFishState === 'warning') {
      this.onFish = true;
      if (!scrollingNow) {
        this.wheelTension = Math.max(0.16, this.wheelTension - 0.30 * dt);
      }
    } else {
      this.onFish = true;
      if (!scrollingNow) {
        this.wheelTension = Math.max(0.08, this.wheelTension - 0.46 * dt);
        this.catchProgress = Math.max(0.05, this.catchProgress - 0.012 * dt);
      }
    }

    if (this.wheelTension >= 0.98) {
      this.wheelOverloadTimer += dt;
      if (this.wheelOverloadTimer >= 0.28) {
        this.sfx.playLineSnap();
        this.finishEscape(t('fishing.escape_line_snap'));
        return;
      }
    } else {
      this.wheelOverloadTimer = Math.max(0, this.wheelOverloadTimer - dt * 2.0);
    }

    if (Math.random() < dt * (this.wheelFishState === 'rush' ? 11 : 4.5)) {
      const bp = this.computeBobberTarget(this.tmpTargetBob);
      this.world3d.spawnSplash3D(bp, 2, this.wheelFishState === 'rush' ? '#fda4af' : '#d4f3ff');
      this.world3d.spawnWaterRipple(bp.x, bp.z, 0.78);
    }

    if (this.catchProgress >= 1) {
      this.catchProgress = 1;
      this.finishCatch(false);
    }
  }

  private updateReeling(dt: number): void {
    if (this.reelMode === 'wheel') {
      this.updateWheelReeling(dt);
      return;
    }

    const barH = this.getActiveBarHeight();
    const GRAVITY = -2.15;
    const THRUST = 2.75;
    this.barVel += (this.holding ? THRUST : GRAVITY) * dt;
    this.barVel *= Math.exp(-1.85 * dt);
    this.barVel = clamp(this.barVel, -1.45, 1.5);
    this.barPos += this.barVel * dt;

    if (this.barPos <= 0) {
      this.barPos = 0;
      if (this.barVel < -0.26) this.barVel = -this.barVel * 0.15;
      else if (!this.holding) this.barVel = 0;
    }
    if (this.barPos + barH >= 1) {
      this.barPos = 1 - barH;
      if (this.barVel > 0) this.barVel = -this.barVel * 0.06;
    }

    this.updateFishAI(dt);

    const margin = 0.028;
    const overlap =
      this.fishPos >= this.barPos - margin && this.fishPos <= this.barPos + barH + margin;
    this.onFish = overlap;
    this.perfectGrace = Math.max(0, this.perfectGrace - dt);

    const isCrown = this.currentFish.id === 'crown';
    const diffNorm = this.currentFish.difficulty / 100;
    const diffFactor = 1 - diffNorm * 0.22;
    if (overlap) {
      this.catchProgress += 0.215 * diffFactor * dt;
      this.reelSpinVel = Math.max(this.reelSpinVel, 14);
    } else {
      const drainRate = isCrown ? 0.15 : 0.135 + diffNorm * 0.055;
      this.catchProgress -= drainRate * dt;
      if (this.perfectGrace <= 0) this.isPerfect = false;
    }
    this.sfx.playReelTick(this.catchProgress, overlap);

    if (this.chestActive && !this.chestLocked) {
      if (this.chestDelay > 0) {
        this.chestDelay -= dt;
      } else {
        const onChest =
          this.chestPos >= this.barPos - 0.035 && this.chestPos <= this.barPos + barH + 0.035;
        if (onChest) {
          this.chestProgress = Math.min(1, this.chestProgress + 0.45 * dt);
          if (this.chestProgress >= 1) {
            this.chestLocked = true;
            this.sfx.playChestLock();
            this.addFloatLabel(
              this.headTopWorld.clone().add(new THREE.Vector3(0.3, 0.1, 0)),
              t('fishing.toast_chest_locked'),
              '#ffd43b',
            );
          }
        } else {
          this.chestProgress = Math.max(0, this.chestProgress - 0.04 * dt);
        }
      }
    }

    if (Math.random() < dt * (overlap ? 9 : 4)) {
      const bp = this.computeBobberTarget(this.tmpTargetBob);
      this.world3d.spawnSplash3D(bp, 2, '#d4f3ff');
      this.world3d.spawnWaterRipple(bp.x, bp.z, 0.72);
    }

    if (this.catchProgress >= 1) {
      this.catchProgress = 1;
      this.finishCatch(false);
    } else if (this.catchProgress <= 0) {
      this.catchProgress = 0;
      this.finishEscape(t('fishing.escape_fish_fled', { fish: t(this.currentFish.nameKey) }));
    }
  }

  private finishCatch(byCatAuto: boolean): void {
    const fish = this.currentFish;
    const isCrown = fish.id === 'crown';
    const cm = Math.round(fish.minCm + (fish.maxCm - fish.minCm) * (0.25 + Math.random() * 0.75));
    let qTier = 0;
    if (!byCatAuto) {
      if (this.castPower >= 0.92) qTier = 2;
      else if (this.castPower >= 0.62) qTier = 1;
      if (this.isPerfect) qTier = Math.min(3, qTier + 1);
    } else {
      qTier = Math.random() < 0.25 ? 1 : 0;
    }
    const quality = QUALITY_META[qTier];
    const isNew = this.dexCounts[fish.id] === 0;
    this.dexCounts[fish.id] += 1;

    let wonChest = FISHING_TREASURE_CHEST_ENABLED && !byCatAuto && this.chestLocked;
    if (FISHING_TREASURE_CHEST_ENABLED && !byCatAuto && this.reelMode === 'wheel' && this.isPerfect) {
      const wheelChestChance = FISHING_ROD.treasureChance + (this.luckyCastsLeft > 0 ? 0.15 : 0);
      if (Math.random() < wheelChestChance) wonChest = true;
    }
    const treasure = wonChest ? rollTreasureLoot() : null;
    if (treasure?.treatFlavor) {
      this.treatBag[treasure.treatFlavor] += 1;
    }
    if (treasure?.bonusCasts) {
      this.fishingCasts += treasure.bonusCasts;
    }

    let ingredientFlavor: FishingTreatFlavor | null = null;
    let ingredientCount = 0;
    if (fish.treatIngredient) {
      ingredientFlavor = fish.treatIngredient;
      ingredientCount = qTier === 3 ? 2 : 1;
      // Directly auto-craft caught fish into ready-to-feed cat treats
      this.treatBag[ingredientFlavor] += ingredientCount;
    }

    const firstGoldRod = isCrown && !this.goldRodUnlocked;
    if (isCrown) {
      this.crownUnlocked = true;
      this.goldRodUnlocked = true;
      this.useGoldRod = true;
      this.fishingCasts += CROWN_BONUS_CASTS;
      this.crownChoiceFirstGoldRod = firstGoldRod;
      this.world3d.setGoldRod(true);
      if (this.crownChoiceLabelEl) {
        this.crownChoiceLabelEl.textContent = firstGoldRod
          ? t('fishing.crown_choice_first', { casts: CROWN_BONUS_CASTS })
          : t('fishing.crown_choice_repeat', { casts: CROWN_BONUS_CASTS });
      }
      this.crownChoicePending = true;
      this.lastDockKey = '';
      this.syncCrownChoiceUI();
    }

    if (this.luckyCastsLeft > 0) {
      this.luckyCastsLeft = Math.max(0, this.luckyCastsLeft - 1);
    }

    this.caughtCount += 1;
    if (!byCatAuto && this.isPerfect) this.perfectCount += 1;

    this.lastResult = {
      fish,
      cm,
      quality,
      isPerfect: !byCatAuto && this.isPerfect,
      isNew,
      treasure,
      ingredientFlavor,
      ingredientCount,
      byCatAuto,
    };
    this.phase = 'caught';
    this.phaseTime = 0;
    this.labels.length = 0;
    if (isCrown) {
      this.addFloatLabel(
        this.headTopWorld.clone().add(new THREE.Vector3(0, 0.14, 0)),
        firstGoldRod
          ? t('fishing.toast_crown_first', { casts: CROWN_BONUS_CASTS })
          : t('fishing.toast_crown_repeat', { casts: CROWN_BONUS_CASTS }),
        '#ffd43b',
      );
    }
    this.catchShowcasePhase = 0;
    this.resultTimer = isCrown ? 6.4 : this.playMode === 'companion' ? 4.2 : 5.0;
    const cardDuration = isCrown ? 4.5 : 3.5;
    this.showResultCard(this.lastResult, cardDuration);
    this.bucketBounce = 1.0;

    this.world3d.applyCatchAppearance(fish.id);
    this.world3d.fishGroup.visible = true;

    const bp = this.computeBobberTarget(this.tmpTargetBob);
    this.world3d.spawnSplash3D(bp, isCrown ? 28 : 18, isCrown ? '#fde047' : '#d9f5ff');
    this.world3d.spawnWaterRipple(bp.x, bp.z, isCrown ? 1.5 : 1.2);
    this.world3d.spawnCelebration3D(new THREE.Vector3(0.05, 1.15, 0.85), qTier >= 2 || isCrown);

    this.sfx.playCatch(!byCatAuto && this.isPerfect);
    this.scheduleTimer(() => this.sfx.playCatchSfx(fish.id), 140);
    if (!isCrown && !isNonCatBreedId(this.intern.currentSkin?.id)) {
      this.scheduleTimer(() => this.sfx.playMeow(), 360);
    }

    this.updateTopBarUI();
    this.emitSnapshot();
  }

  private finishEscape(reason: string): void {
    this.labels.length = 0;
    this.lastResult = { escaped: true, reason, fish: this.currentFish };
    this.showResultCard(this.lastResult, 2.8);
    this.phase = 'escaped';
    this.phaseTime = 0;
    this.resultTimer = 2.4;
    this.world3d.fishGroup.visible = false;
    const bp = this.computeBobberTarget(this.tmpTargetBob);
    this.world3d.spawnWaterRipple(bp.x, bp.z, 0.9);
    this.sfx.playEscape();
    this.updateTopBarUI();
  }

  private showResultCard(res: CatchResult, duration: number): void {
    this.resultCardResult = res;
    this.resultCardDuration = duration;
    this.resultCardTimer = duration;
    this.resultCardAge = 0;
    this.resultCardHover = false;
    this.resultCardCloseHover = false;
  }

  private dismissResultCard(): void {
    this.resultCardResult = null;
    this.resultCardTimer = 0;
    this.resultCardHover = false;
    this.resultCardCloseHover = false;
    this.hudCanvas.style.cursor = '';
  }

  private isResultCardVisible(): boolean {
    return (
      !this.isTreatActive() &&
      !this.isPrivacyActive() &&
      this.phase !== 'reeling' &&
      Boolean(this.resultCardResult) &&
      this.resultCardTimer > 0
    );
  }

  private emitSnapshot(): void {
    const snap = this.getSnapshot();
    this.callbacks.onSnapshotChange(snap);
  }

  // ===========================================================================
  // 2D HUD RENDERING (Adapted Cleanly for 420×440 Transparent Desktop Window)
  // ===========================================================================

  private worldToHud(worldPos: THREE.Vector3, w: number, h: number): { x: number; y: number } {
    this.tmpProj.copy(worldPos).project(this.intern.camera);
    return {
      x: (this.tmpProj.x * 0.5 + 0.5) * w,
      y: (-this.tmpProj.y * 0.5 + 0.5) * h,
    };
  }

  private renderHud(): void {
    const rect = this.hudCanvas.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const maxDpr = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent) ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (this.hudCanvas.width !== targetW || this.hudCanvas.height !== targetH) {
      this.hudCanvas.width = targetW;
      this.hudCanvas.height = targetH;
    }

    const c = this.hudCtx;
    c.save();
    c.scale(dpr, dpr);
    c.clearRect(0, 0, w, h);

    const headScreen = this.worldToHud(this.headTopWorld, w, h);
    const bobberScreen = this.worldToHud(this.world3d.bobberGroup.position, w, h);
    const pondFront = this.worldToHud(
      this.tmpBadgeWorld.set(this.pondCenter.x - 0.14, this.pondCenter.y, this.pondCenter.z + 0.96),
      w,
      h,
    );
    const pondLeft = this.worldToHud(
      this.tmpBadgeWorld.set(this.pondCenter.x - 1.58, this.pondCenter.y, this.pondCenter.z),
      w,
      h,
    );
    const pondRight = this.worldToHud(
      this.tmpBadgeWorld.set(this.pondCenter.x + 1.58, this.pondCenter.y, this.pondCenter.z),
      w,
      h,
    );
    const innerEl = this.topBarEl.firstElementChild as HTMLElement | null;
    const barNaturalW = Math.max(120, innerEl?.offsetWidth || this.topBarEl.scrollWidth || 200);
    const barScale = clamp((w - 10) / barNaturalW, 0.52, 1);
    const barHalfW = (barNaturalW * barScale) * 0.5;
    const dockCenterX =
      barScale < 0.99
        ? Math.round(w * 0.5)
        : Math.round(clamp(pondFront.x, barHalfW + 5, Math.max(barHalfW + 5, w - barHalfW - 5)));
    const dockBarTop = Math.round(clamp(pondFront.y + 8, Math.round(h * 0.62), h - Math.round(34 * barScale + 4)));
    const dockCrownTop =
      dockBarTop + 34 <= h - 34 ? dockBarTop + 34 : Math.max(8, dockBarTop - 36);
    this.lastBarTop = dockBarTop;
    this.lastBarCenterX = dockCenterX;
    this.lastVisualLeft = clamp(Math.min(pondLeft.x, pondRight.x, dockCenterX - barHalfW), 0, w);
    this.lastVisualRight = clamp(Math.max(pondLeft.x, pondRight.x, dockCenterX + barHalfW), 0, w);
    const crownInnerEl = this.crownChoiceEl.firstElementChild as HTMLElement | null;
    const crownNaturalW = this.crownChoicePending
      ? Math.max(120, crownInnerEl?.offsetWidth || this.crownChoiceEl.scrollWidth || 220)
      : 120;
    const crownScale = clamp((w - 10) / crownNaturalW, 0.56, 1);
    const crownCenterX = crownScale < 0.99 ? Math.round(w * 0.5) : dockCenterX;
    const dockKey = `${dockCenterX}:${dockBarTop}:${dockCrownTop}:${barScale.toFixed(2)}:${crownScale.toFixed(2)}:${this.crownChoicePending ? 1 : 0}`;
    if (dockKey !== this.lastDockKey) {
      this.lastDockKey = dockKey;
      this.topBarEl.style.top = `${dockBarTop}px`;
      this.topBarEl.style.bottom = 'auto';
      this.topBarEl.style.left = `${dockCenterX}px`;
      this.topBarEl.style.maxWidth = barScale < 0.99 ? 'none' : '';
      this.topBarEl.style.transformOrigin = 'top center';
      this.topBarEl.style.transform =
        barScale < 0.99 ? `translateX(-50%) scale(${barScale.toFixed(3)})` : '';
      this.crownChoiceEl.style.top = `${dockCrownTop}px`;
      this.crownChoiceEl.style.bottom = 'auto';
      this.crownChoiceEl.style.left = `${crownCenterX}px`;
      this.crownChoiceEl.style.maxWidth = crownScale < 0.99 ? 'none' : '';
      this.crownChoiceEl.style.transformOrigin = 'top center';
      this.crownChoiceEl.style.transform =
        crownScale < 0.99 ? `translateX(-50%) scale(${crownScale.toFixed(3)})` : '';
    }

    const privacyActive = this.isPrivacyActive();
    const treatActive = this.isTreatActive();

    // 1) Cast Power Gauge docked snugly under/near the toolbar (NEVER blocks cat face!)
    if (!treatActive && !privacyActive && this.phase === 'charging') {
      const bw = Math.min(136, Math.max(92, w - 64));
      const bh = 13;
      const x = Math.round(clamp(dockCenterX - bw * 0.5, 10, Math.max(10, w - bw - 10)));
      const y = dockBarTop + 42 <= h - bh - 6 ? dockBarTop + 42 : Math.max(Math.round(h * 0.64), dockBarTop - bh - 18);
      c.save();
      c.fillStyle = '#5c3b20';
      drawRoundRect(c, x - 3.5, y - 3.5, bw + 7, bh + 7, 7);
      c.fill();
      c.strokeStyle = '#f5d08a';
      c.lineWidth = 1.5;
      c.stroke();

      c.fillStyle = '#1e1610';
      drawRoundRect(c, x, y, bw, bh, 4.5);
      c.fill();

      const g = c.createLinearGradient(x, 0, x + bw, 0);
      g.addColorStop(0, '#ef4444');
      g.addColorStop(0.55, '#facc15');
      g.addColorStop(0.9, '#4ade80');
      g.addColorStop(1, '#d4f044');
      c.fillStyle = g;
      drawRoundRect(c, x, y, Math.max(4, bw * this.chargePower), bh, 4.5);
      c.fill();

      c.fillStyle = '#ffffff';
      c.font = 'bold 11px system-ui, sans-serif';
      c.textAlign = 'center';
      c.strokeStyle = 'rgba(10, 12, 18, 0.85)';
      c.lineWidth = 3;
      const chargeTxt =
        this.chargePower >= 0.94
          ? t('fishing.hud_charge_max')
          : t('fishing.hud_charge_pct', { pct: Math.round(this.chargePower * 100) });
      c.strokeText(chargeTxt, x + bw / 2, y - 8);
      c.fillText(chargeTxt, x + bw / 2, y - 8);
      c.restore();
    }

    // 2) Pulsing "!" Bite Alert over Splashing Bobber + Bottom Dock Callout (100% Face-Free!)
    if (!treatActive && !privacyActive && this.phase === 'bite') {
      const isOnePercent = this.currentFish.id === 'crown';
      const rem = clamp(1 - this.phaseTime / this.biteWindow, 0, 1);
      const pop =
        1 + Math.sin(this.phaseTime * (isOnePercent ? 28 : 22)) * (isOnePercent ? 0.12 : 0.08);
      const ringCx = clamp(bobberScreen.x, 34, w - 34);
      const ringCy = clamp(bobberScreen.y - 26, Math.round(h * 0.62), h - 94);

      c.save();
      c.translate(ringCx, ringCy);
      c.scale(pop, pop);

      if (isOnePercent) {
        c.strokeStyle = 'rgba(255, 212, 59, 0.55)';
        c.lineWidth = 2.4;
        c.beginPath();
        c.arc(0, 0, 23 + Math.sin(this.phaseTime * 16) * 2.2, 0, Math.PI * 2);
        c.stroke();
      }

      c.fillStyle = isOnePercent ? 'rgba(69, 38, 12, 0.94)' : 'rgba(18, 19, 24, 0.92)';
      c.beginPath();
      c.arc(0, 0, 18.5, 0, Math.PI * 2);
      c.fill();

      c.strokeStyle = isOnePercent
        ? '#ffd43b'
        : this.playMode === 'companion'
          ? '#d4f044'
          : '#fb7185';
      c.lineWidth = 3.2;
      c.beginPath();
      c.arc(0, 0, 16.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * rem);
      c.stroke();

      c.fillStyle = '#ffd43b';
      c.font = '900 20px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(isOnePercent ? '!!' : '!', 0, 1);
      c.restore();

      // Clean callout pill docked snugly beneath the pond toolbar (zero face/head overlap!)
      const pillW = Math.min(w - 24, isOnePercent ? 204 : 184);
      const pillH = 22;
      const pillX = Math.round(clamp(dockCenterX - pillW * 0.5, 10, Math.max(10, w - pillW - 10)));
      const pillY = dockBarTop + 34 <= h - pillH - 4 ? dockBarTop + 34 : Math.max(Math.round(h * 0.64), dockBarTop - pillH - 6);
      c.save();
      c.fillStyle = 'rgba(14, 17, 26, 0.94)';
      drawRoundRect(c, pillX, pillY, pillW, pillH, 11);
      c.fill();
      c.strokeStyle = isOnePercent ? '#ffd43b' : 'rgba(212, 240, 68, 0.82)';
      c.lineWidth = 1.3;
      c.stroke();
      c.fillStyle = isOnePercent ? '#ffd43b' : '#d4f044';
      c.font = 'bold 10.5px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const biteCallout =
        this.reelMode === 'wheel'
          ? isOnePercent
            ? t('fishing.hud_bite_wheel_crown')
            : t('fishing.hud_bite_wheel')
          : isOnePercent
            ? t('fishing.hud_bite_bar_crown')
            : this.playMode === 'companion'
              ? t('fishing.hud_bite_bar_companion')
              : t('fishing.hud_bite_bar_manual');
      c.fillText(fitTextEllipsis(c, biteCallout, pillW - 14), pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);
      c.restore();
    }

    // 3) Mode-Specific Compact Reeling HUD (Wheel Drag / Float-Bar)
    if (this.barAppear > 0.02 && this.reelMode === 'wheel') {
      this.renderWheelHud(c, w, h);
    } else if (this.barAppear > 0.02) {
      this.renderBarHud(c, w, h);
    }

    // 4) Decoupled Compact Catch / Escape Result Pill (Docked Below Pond — Never Blocks Cat!)
    if (this.isResultCardVisible() && this.resultCardResult) {
      this.renderResultCard(c, w, h, this.resultCardResult);
    }

    // 5) Floating 3D-Projected Feedback Labels (Clamped Cleanly Inside Transparent Window)
    for (const lb of this.labels) {
      const sc = this.worldToHud(lb.world, w, h);
      const a = clamp(1 - lb.life / lb.maxLife, 0, 1);
      c.save();
      c.globalAlpha = a;
      c.font = 'bold 12.5px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const txt = fitTextEllipsis(c, lb.text, w - 24);
      const halfW = c.measureText(txt).width * 0.5;
      const sx = clamp(sc.x, halfW + 10, w - halfW - 10);
      // Keep ALL floating labels strictly in the pond zone (never drifting across cat's face!)
      const sy = clamp(sc.y, Math.max(Math.round(h * 0.64), Math.round(headScreen.y + 120)), h - 54);
      c.strokeStyle = 'rgba(10, 12, 18, 0.88)';
      c.lineWidth = 3.2;
      c.strokeText(txt, sx, sy);
      c.fillStyle = lb.color;
      c.fillText(txt, sx, sy);
      c.restore();
    }

    c.restore();
  }

  private renderBarHud(c: CanvasRenderingContext2D, w: number, h: number): void {
    // Slim minimalist glass float-bar (base 50×204) scaled proportionally with the pet window
    // so shrinking the cat never makes the fishing bar dwarf the cat!
    const uiScale = clamp(Math.min(w / 420, h / 440), 0.36, 1.25);
    const appearScale = 0.88 + 0.12 * this.barAppear;
    const totalScale = uiScale * appearScale;

    const baseW = 50;
    const baseH = 204;
    const halfW = baseW * 0.5;
    const halfH = baseH * 0.5;
    const scaledW = baseW * uiScale;
    const scaledH = baseH * uiScale;

    const marginR = Math.round(clamp(w * 0.032, 6, 16));
    const centerX = Math.max(scaledW * 0.5 + 4, w - marginR - scaledW * 0.5);
    const bottomReserve = Math.round(36 * uiScale);
    const centerY = clamp(
      (h - bottomReserve) * 0.49,
      scaledH * 0.5 + 8,
      Math.max(scaledH * 0.5 + 8, h - scaledH * 0.5 - bottomReserve),
    );

    const p = clamp(this.catchProgress, 0, 1);
    const isLow = p < 0.24 && !this.onFish;

    c.save();
    c.globalAlpha = clamp(this.barAppear * 1.15, 0, 1);
    c.translate(centerX, centerY);
    c.scale(totalScale, totalScale);

    // Slim frosted dark-glass pill chassis (zero bulky text header!)
    c.shadowColor = this.onFish
      ? 'rgba(212, 240, 68, 0.26)'
      : isLow
        ? 'rgba(251, 113, 133, 0.26)'
        : 'rgba(0, 0, 0, 0.45)';
    c.shadowBlur = 14;
    c.shadowOffsetY = 4;
    const fg = c.createLinearGradient(0, -halfH, 0, halfH);
    fg.addColorStop(0, 'rgba(18, 25, 40, 0.88)');
    fg.addColorStop(1, 'rgba(9, 13, 22, 0.93)');
    c.fillStyle = fg;
    drawRoundRect(c, -halfW, -halfH, baseW, baseH, 13);
    c.fill();
    c.shadowBlur = 0;
    c.shadowOffsetY = 0;

    c.strokeStyle = this.onFish
      ? 'rgba(212, 240, 68, 0.84)'
      : isLow
        ? 'rgba(251, 113, 133, 0.82)'
        : 'rgba(148, 163, 184, 0.34)';
    c.lineWidth = this.onFish || isLow ? 1.7 : 1.25;
    c.stroke();

    // Slim Glass Aquarium Water-Column Tube (28px wide) + Ultra-Slim Progress Gauge (8px wide)
    const pad = 5;
    const gap = 4;
    const progW = 8;
    const colX = -halfW + pad;
    const colY = -halfH + 6;
    const colW = baseW - pad * 2 - gap - progW; // 28px
    const colH = baseH - 12; // 192px

    const cg = c.createLinearGradient(0, colY, 0, colY + colH);
    cg.addColorStop(0, '#1e6991');
    cg.addColorStop(0.45, '#104064');
    cg.addColorStop(1, '#081e36');
    c.fillStyle = cg;
    drawRoundRect(c, colX, colY, colW, colH, 9);
    c.fill();

    c.save();
    drawRoundRect(c, colX, colY, colW, colH, 9);
    c.clip();

    // Soft slanted caustic light beam
    const rayGrad = c.createLinearGradient(colX, colY, colX + colW * 0.9, colY + colH * 0.5);
    rayGrad.addColorStop(0, 'rgba(125, 211, 252, 0.24)');
    rayGrad.addColorStop(1, 'rgba(125, 211, 252, 0.0)');
    c.fillStyle = rayGrad;
    c.beginPath();
    c.moveTo(colX + 2, colY);
    c.lineTo(colX + colW * 0.56, colY);
    c.lineTo(colX + colW * 0.92, colY + colH * 0.48);
    c.lineTo(colX + colW * 0.22, colY + colH * 0.48);
    c.closePath();
    c.fill();

    // Subtle rising micro-bubbles
    for (let i = 0; i < 4; i++) {
      const by = colY + colH - ((this.phaseTime * (26 + i * 6) + i * 52) % (colH + 14));
      const bx = colX + 5 + ((i * 7) % (colW - 10)) + Math.sin(this.waterPhase + i) * 1.4;
      const br = 1.2 + (i % 2) * 0.5;
      c.strokeStyle = 'rgba(186, 230, 253, 0.28)';
      c.lineWidth = 0.9;
      c.beginPath();
      c.arc(bx, by, br, 0, Math.PI * 2);
      c.stroke();
    }

    // Luminous Glass Catch Float-Bar (wider & gold-trimmed with Golden Fishing Rod!)
    const goldRodActive = this.isGoldRodActive();
    const activeBarH = this.getActiveBarHeight();
    const barPxH = colH * activeBarH;
    const barPxY = colY + colH - (this.barPos + activeBarH) * colH;
    const barPad = 2.5;
    const barInnerW = colW - barPad * 2;

    if (this.onFish) {
      c.shadowColor = goldRodActive
        ? 'rgba(253, 224, 71, 0.68)'
        : 'rgba(190, 242, 100, 0.58)';
      c.shadowBlur = 8;
    }
    const bg = c.createLinearGradient(colX + barPad, barPxY, colX + colW - barPad, barPxY + barPxH);
    if (this.onFish) {
      if (goldRodActive) {
        bg.addColorStop(0, 'rgba(250, 204, 21, 0.90)');
        bg.addColorStop(0.5, 'rgba(212, 240, 68, 0.94)');
        bg.addColorStop(1, 'rgba(245, 158, 11, 0.88)');
      } else {
        bg.addColorStop(0, 'rgba(132, 232, 74, 0.88)');
        bg.addColorStop(0.5, 'rgba(212, 240, 68, 0.90)');
        bg.addColorStop(1, 'rgba(74, 222, 128, 0.86)');
      }
    } else if (goldRodActive) {
      bg.addColorStop(0, 'rgba(250, 204, 21, 0.36)');
      bg.addColorStop(0.5, 'rgba(253, 224, 71, 0.44)');
      bg.addColorStop(1, 'rgba(212, 240, 68, 0.32)');
    } else {
      bg.addColorStop(0, 'rgba(74, 222, 128, 0.34)');
      bg.addColorStop(0.5, 'rgba(134, 239, 172, 0.40)');
      bg.addColorStop(1, 'rgba(56, 189, 248, 0.32)');
    }
    c.fillStyle = bg;
    drawRoundRect(c, colX + barPad, barPxY, barInnerW, barPxH, 5.5);
    c.fill();
    c.shadowBlur = 0;

    c.fillStyle = this.onFish ? 'rgba(255, 255, 255, 0.45)' : 'rgba(255, 255, 255, 0.22)';
    drawRoundRect(c, colX + barPad + 3, barPxY + 2, Math.max(4, barInnerW - 6), 1.8, 1);
    c.fill();
    c.strokeStyle = goldRodActive
      ? this.onFish
        ? '#fef9c3'
        : 'rgba(253, 224, 71, 0.78)'
      : this.onFish
        ? '#f7fee7'
        : 'rgba(187, 247, 208, 0.65)';
    c.lineWidth = this.onFish ? 1.5 : 1.05;
    drawRoundRect(c, colX + barPad, barPxY, barInnerW, barPxH, 5.5);
    c.stroke();

    if (this.holding) {
      const chevY = barPxY + 8.5;
      c.strokeStyle = this.onFish ? 'rgba(15, 23, 42, 0.58)' : 'rgba(255, 255, 255, 0.72)';
      c.lineWidth = 1.5;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(colX + colW / 2 - 3.5, chevY + 1.8);
      c.lineTo(colX + colW / 2, chevY - 1.8);
      c.lineTo(colX + colW / 2 + 3.5, chevY + 1.8);
      c.stroke();
      c.lineCap = 'butt';
    }

    // Sunken Treasure Chest (preserved cleanly for future re-enable)
    if (this.chestActive && this.chestDelay <= 0) {
      const chY = colY + colH - this.chestPos * colH;
      const chX = colX + colW / 2;
      c.save();
      c.translate(chX, chY);
      c.scale(0.64, 0.64);
      c.strokeStyle = 'rgba(15, 23, 42, 0.65)';
      c.lineWidth = 2.6;
      c.beginPath();
      c.arc(0, 0, 14, 0, Math.PI * 2);
      c.stroke();
      if (this.chestProgress > 0.01 || this.chestLocked) {
        c.strokeStyle = this.chestLocked ? '#d4f044' : '#ffd43b';
        c.lineWidth = 2.6;
        c.lineCap = 'round';
        c.beginPath();
        c.arc(0, 0, 14, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (this.chestLocked ? 1 : this.chestProgress));
        c.stroke();
        c.lineCap = 'butt';
      }
      const chestG = c.createLinearGradient(0, -7, 0, 7);
      chestG.addColorStop(0, this.chestLocked ? '#fde047' : '#d97706');
      chestG.addColorStop(1, this.chestLocked ? '#ca8a04' : '#78350f');
      c.fillStyle = chestG;
      drawRoundRect(c, -8.5, -6.5, 17, 13, 3);
      c.fill();
      c.strokeStyle = '#fef08a';
      c.lineWidth = 1.1;
      c.stroke();
      c.restore();
    }

    // Mystery "?" bubble icon (keeps catch identity 100% secret until landed!)
    const fishY = colY + colH - this.fishPos * colH;
    const jitter = this.onFish ? Math.sin(this.strugglePhase * 2.2) * 1.1 : 0;
    const fx = colX + colW / 2 + jitter;
    drawMysteryBubbleIcon(c, fx, fishY, this.onFish);

    // Subtle left glass sheen
    const glassRefl = c.createLinearGradient(colX, colY, colX + 5, colY);
    glassRefl.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    glassRefl.addColorStop(1, 'rgba(255, 255, 255, 0)');
    c.fillStyle = glassRefl;
    c.fillRect(colX, colY, 5, colH);

    c.restore(); // end clip

    // Glass bezel
    c.strokeStyle = this.onFish ? 'rgba(212, 240, 68, 0.48)' : 'rgba(148, 163, 184, 0.28)';
    c.lineWidth = 1.2;
    drawRoundRect(c, colX, colY, colW, colH, 9);
    c.stroke();

    // Ultra-Slim Right-Side Catch Progress Gauge (8px wide, clean recessed pill)
    const progX = colX + colW + gap;
    c.fillStyle = 'rgba(5, 9, 16, 0.90)';
    drawRoundRect(c, progX, colY, progW, colH, 4);
    c.fill();

    const fillH = Math.max(4, (colH - 3) * p);
    const fillTopY = colY + colH - 1.5 - fillH;
    c.fillStyle = '#d4f044';
    drawRoundRect(c, progX + 1.5, fillTopY, progW - 3, fillH, 2.8);
    c.fill();

    c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    c.lineWidth = 0.9;
    drawRoundRect(c, progX, colY, progW, colH, 4);
    c.stroke();

    c.restore();
  }

  private renderWheelHud(c: CanvasRenderingContext2D, w: number, h: number): void {
    const scale = 0.88 + 0.12 * this.barAppear;
    const panelW = Math.round(clamp(w * 0.36, 128, 168));
    const panelH = Math.round(clamp(h * 0.6, 224, 290));
    const sy = panelH / 264;
    const dangerShake =
      this.wheelTension > 0.72
        ? Math.sin(this.strugglePhase * 3.4) * (this.wheelTension - 0.7) * 10
        : 0;
    const marginR = Math.max(8, Math.round(w * 0.024));
    const panelX = clamp(w - panelW - marginR + dangerShake, 6, w - panelW - 4);
    const panelY = Math.max(20, Math.round((h - panelH - 36) * 0.5));

    const fState = this.wheelFishState;
    const stateColor = fState === 'rush' ? '#ef4444' : fState === 'warning' ? '#fbbf24' : '#4ade80';

    c.save();
    c.globalAlpha = clamp(this.barAppear * 1.15, 0, 1);
    c.translate(panelX + panelW / 2, panelY + panelH / 2);
    c.scale(scale, scale);
    c.translate(-(panelX + panelW / 2), -(panelY + panelH / 2));

    c.shadowColor = 'rgba(0,0,0,0.52)';
    c.shadowBlur = 18;
    c.shadowOffsetY = 6;
    const bgGrad = c.createLinearGradient(panelX, panelY, panelX, panelY + panelH);
    bgGrad.addColorStop(
      0,
      fState === 'rush' ? 'rgba(52, 16, 22, 0.95)' : 'rgba(17, 23, 36, 0.94)',
    );
    bgGrad.addColorStop(1, 'rgba(10, 14, 24, 0.96)');
    c.fillStyle = bgGrad;
    drawRoundRect(c, panelX, panelY, panelW, panelH, 14);
    c.fill();
    c.shadowBlur = 0;
    c.shadowOffsetY = 0;

    c.strokeStyle = stateColor;
    c.lineWidth = fState === 'rush' ? 2.4 : 1.7;
    c.stroke();

    // Traffic-light status banner
    const bannerH = Math.round(24 * sy);
    c.fillStyle =
      fState === 'rush'
        ? 'rgba(239, 68, 68, 0.25)'
        : fState === 'warning'
          ? 'rgba(251, 191, 36, 0.22)'
          : 'rgba(74, 222, 128, 0.18)';
    drawRoundRect(c, panelX + 8, panelY + 8, panelW - 16, bannerH, 8);
    c.fill();

    c.fillStyle = stateColor;
    c.font = 'bold 10.5px system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const bannerTxt =
      fState === 'rush'
        ? this.currentFish.id === 'crown'
          ? t('fishing.wheel_rush_crown')
          : t('fishing.wheel_rush')
        : fState === 'warning'
          ? t('fishing.wheel_warn')
          : t('fishing.wheel_calm');
    c.fillText(
      fitTextEllipsis(c, bannerTxt, panelW - 22),
      panelX + panelW / 2,
      panelY + 8 + bannerH / 2 + 0.5,
    );

    // Semicircular Tension Gauge + Rotating Spool
    const cx = panelX + panelW / 2;
    const cy = panelY + Math.round(92 * sy);
    const arcR = Math.round(clamp(Math.min(panelW * 0.28, panelH * 0.165), 32, 46));
    const startA = Math.PI * 0.78;
    const endA = Math.PI * 2.22;
    const spanA = endA - startA;

    c.lineWidth = 8;
    c.lineCap = 'round';
    c.strokeStyle = 'rgba(255,255,255,0.10)';
    c.beginPath();
    c.arc(cx, cy, arcR, startA, endA);
    c.stroke();

    c.strokeStyle = 'rgba(239, 68, 68, 0.34)';
    c.beginPath();
    c.arc(cx, cy, arcR, startA + spanA * 0.75, endA);
    c.stroke();

    const ten = clamp(this.wheelTension, 0, 1);
    const tenCol = ten > 0.78 ? '#ef4444' : ten > 0.52 ? '#fbbf24' : '#4ade80';
    c.strokeStyle = tenCol;
    c.beginPath();
    c.arc(cx, cy, arcR, startA, startA + spanA * Math.max(0.03, ten));
    c.stroke();
    c.lineCap = 'butt';

    // Mechanical rotating reel spool inside arc
    const spoolR = Math.round(arcR * 0.6);
    c.save();
    c.translate(cx, cy);
    c.fillStyle = '#0d1322';
    c.beginPath();
    c.arc(0, 0, spoolR, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = fState === 'rush' ? '#fb7185' : '#64748b';
    c.lineWidth = 1.8;
    c.stroke();

    c.rotate(this.reelSpinPhase);
    c.strokeStyle = fState === 'rush' ? '#fca5a5' : '#e2e8f0';
    c.lineWidth = 2;
    const spokeLen = Math.round(spoolR * 0.8);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(Math.cos(a) * spokeLen, Math.sin(a) * spokeLen);
      c.stroke();
    }
    c.fillStyle = '#f59e0b';
    c.beginPath();
    c.arc(spokeLen, 0, 4.2, 0, Math.PI * 2);
    c.fill();
    c.restore();

    c.textBaseline = 'alphabetic';
    c.fillStyle = tenCol;
    c.font = 'bold 10.5px system-ui, sans-serif';
    c.textAlign = 'center';
    c.fillText(
      t('fishing.wheel_tension', { pct: Math.round(ten * 100) }),
      cx,
      cy + arcR + Math.round(9 * sy),
    );

    // Catch mini-icon + remaining line distance
    const p = clamp(this.catchProgress, 0, 1);
    const distM = Math.max(0, (1 - p) * 12).toFixed(1);
    const infoRowY = panelY + Math.round(172 * sy);
    c.save();
    c.translate(panelX + 24, infoRowY);
    c.scale(0.84, 0.84);
    drawCatchMiniIcon(c, 0, 0, this.currentFish.id, fState === 'calm');
    c.restore();

    c.textAlign = 'left';
    c.fillStyle = '#f8fafc';
    c.font = 'bold 11px system-ui, sans-serif';
    c.fillText(
      fitTextEllipsis(c, t(this.currentFish.shortNameKey), panelW - 52),
      panelX + 44,
      infoRowY - 3,
    );
    c.fillStyle = '#94a3b8';
    c.font = '10px system-ui, sans-serif';
    c.fillText(t('fishing.wheel_dist', { dist: distM }), panelX + 44, infoRowY + 11);

    // Horizontal progress bar
    const barX = panelX + 10;
    const barY = panelY + Math.round(196 * sy);
    const barW = panelW - 20;
    const barH = 16;
    c.fillStyle = '#090d16';
    drawRoundRect(c, barX, barY, barW, barH, 8);
    c.fill();

    const fillW = Math.max(8, (barW - 4) * p);
    const pg = c.createLinearGradient(barX, 0, barX + barW, 0);
    pg.addColorStop(0, '#38bdf8');
    pg.addColorStop(0.6, '#4ade80');
    pg.addColorStop(1, '#d4f044');
    c.fillStyle = pg;
    drawRoundRect(c, barX + 2, barY + 2, fillW, barH - 4, 6);
    c.fill();

    c.fillStyle = '#ffffff';
    c.font = 'bold 9.5px system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(
      t('fishing.wheel_reel_pct', { pct: Math.round(p * 100) }),
      barX + barW / 2,
      barY + barH / 2 + 0.5,
    );

    // Bottom cue text
    c.textBaseline = 'alphabetic';
    c.fillStyle = '#cbd5e1';
    c.font = '10px system-ui, sans-serif';
    c.fillText(
      fitTextEllipsis(
        c,
        fState === 'rush' ? t('fishing.wheel_tip_release') : t('fishing.wheel_tip_scroll'),
        panelW - 14,
      ),
      panelX + panelW / 2,
      panelY + Math.round(234 * sy),
    );
    c.fillStyle = '#64748b';
    c.font = '9px system-ui, sans-serif';
    c.fillText(
      fitTextEllipsis(c, t('fishing.wheel_controls'), panelW - 14),
      panelX + panelW / 2,
      panelY + Math.round(250 * sy),
    );

    c.restore();
  }

  private renderResultCard(
    c: CanvasRenderingContext2D,
    w: number,
    h: number,
    res: CatchResult,
  ): void {
    const isNotice = Boolean(res.noticeText);
    const fadeOut =
      this.resultCardTimer < 0.35 ? clamp(this.resultCardTimer / 0.35, 0, 1) : 1;

    // 1) Catch Result -> Big Icon Badge anchored snugly next to the cat's upper-right ear/head!
    if (!isNotice && !res.escaped) {
      const badgeSize = 62;
      const half = badgeSize * 0.5;
      const anchor = this.worldToHud(
        this.tmpBadgeWorld.set(
          this.headTopWorld.x + 1.08,
          this.headTopWorld.y + 0.14,
          this.headTopWorld.z,
        ),
        w,
        h,
      );
      const x = clamp(anchor.x - half, 8, Math.max(8, w - badgeSize - 8));
      const y = clamp(anchor.y - half, 8, Math.max(8, h - badgeSize - 76));

      const tIn = clamp(this.resultCardAge / 0.24, 0, 1);
      const popScale =
        tIn < 1
          ? 0.56 + 0.44 * (1 - Math.pow(1 - tIn, 3)) + Math.sin(tIn * Math.PI) * 0.1
          : 1;
      const hoverScale = this.resultCardHover ? 1.05 : 1.0;
      const alpha = clamp(tIn * 1.8, 0, 1) * fadeOut;

      this.resultCardRect.x = x;
      this.resultCardRect.y = y;
      this.resultCardRect.w = badgeSize;
      this.resultCardRect.h = badgeSize;
      this.resultCardRect.closeX = x + half;
      this.resultCardRect.closeY = y + half;
      this.resultCardRect.closeR = half + 4;

      const rarityCol =
        res.fish.id === 'crown'
          ? '#ffd43b'
          : res.fish.id === 'lobster'
            ? '#fb7185'
            : res.fish.id === 'salmon'
              ? '#fb923c'
              : '#fbbf24';
      const glowRgba =
        res.fish.id === 'crown'
          ? 'rgba(253, 224, 71, 0.32)'
          : res.fish.id === 'lobster'
            ? 'rgba(248, 113, 113, 0.28)'
            : res.fish.id === 'salmon'
              ? 'rgba(251, 146, 60, 0.26)'
              : 'rgba(245, 158, 11, 0.26)';
      const borderCol = this.resultCardHover ? '#d4f044' : rarityCol;

      c.save();
      c.globalAlpha = alpha;
      c.translate(x + half, y + half);
      c.scale(popScale * hoverScale, popScale * hoverScale);

      // Frosted dark translucent squircle badge with subtle rarity-tinted rim glow
      c.shadowColor = this.resultCardHover
        ? 'rgba(212, 240, 68, 0.42)'
        : 'rgba(0, 0, 0, 0.46)';
      c.shadowBlur = this.resultCardHover ? 16 : 12;
      c.shadowOffsetY = 4;
      const bgGrad = c.createLinearGradient(0, -half, 0, half);
      bgGrad.addColorStop(0, this.resultCardHover ? 'rgba(24, 32, 50, 0.92)' : 'rgba(18, 24, 38, 0.86)');
      bgGrad.addColorStop(1, 'rgba(10, 14, 24, 0.92)');
      c.fillStyle = bgGrad;
      drawRoundRect(c, -half, -half, badgeSize, badgeSize, 17);
      c.fill();
      c.shadowBlur = 0;
      c.shadowOffsetY = 0;

      // Soft rarity-tinted inner radial backlight behind the big catch icon
      const innerGlow = c.createRadialGradient(0, -2, 3, 0, -2, half * 0.9);
      innerGlow.addColorStop(0, glowRgba);
      innerGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      c.fillStyle = innerGlow;
      drawRoundRect(c, -half + 2, -half + 2, badgeSize - 4, badgeSize - 4, 15);
      c.fill();

      // Subtle inner top sheen + crisp rim stroke
      c.strokeStyle = borderCol;
      c.lineWidth = this.resultCardHover ? 1.9 : 1.5;
      drawRoundRect(c, -half, -half, badgeSize, badgeSize, 17);
      c.stroke();

      c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      c.lineWidth = 1;
      drawRoundRect(c, -half + 2, -half + 2, badgeSize - 4, badgeSize - 4, 15);
      c.stroke();

      // BIG juicy centered catch icon (~42px crisp vector artwork!)
      c.save();
      c.translate(0, -1);
      c.scale(1.62, 1.62);
      drawCatchMiniIcon(c, 0, 0, res.fish.id, true);
      c.restore();

      // Tiny clean "+1" pill tucked neatly at the bottom-right corner
      const countNum = res.ingredientCount && res.ingredientCount > 0 ? res.ingredientCount : 1;
      const countTxt = `+${countNum}`;
      c.font = '800 10.5px system-ui, sans-serif';
      const pillW = Math.max(24, Math.ceil(c.measureText(countTxt).width) + 10);
      const pillH = 16;
      const pillX = half - pillW + 2;
      const pillY = half - pillH + 2;

      c.fillStyle = 'rgba(10, 14, 24, 0.96)';
      drawRoundRect(c, pillX, pillY, pillW, pillH, 8);
      c.fill();
      c.strokeStyle = borderCol;
      c.lineWidth = 1.3;
      c.stroke();

      c.fillStyle = res.fish.id === 'crown' ? '#fef08a' : '#d4f044';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(countTxt, pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);

      c.restore();
      return;
    }

    // 2) Notice / Escaped Compact Bottom Pill (cleanly above bottom toolbar)
    const tIn = Math.min(1, this.resultCardAge * 6.2);
    const easeIn = 1 - Math.pow(1 - tIn, 3);
    const alpha = easeIn * fadeOut;

    const maxCardW = Math.round(Math.max(178, Math.min(w - 20, 272)));
    const cardH = 34;
    const closeR = 8;

    const escapeBannerText = t('fishing.escape_banner');
    c.save();
    let desiredW = maxCardW;
    if (isNotice) {
      c.font = 'bold 10.5px system-ui, sans-serif';
      desiredW = Math.ceil(c.measureText(res.noticeText!).width) + 42;
    } else {
      c.font = 'bold 11.5px system-ui, sans-serif';
      desiredW = Math.ceil(c.measureText(escapeBannerText).width) + 46;
    }
    c.restore();

    const cardW = Math.round(clamp(desiredW, 168, maxCardW));
    const anchorCx = this.lastBarCenterX > 0 ? this.lastBarCenterX : Math.round(w * 0.5);
    const x = Math.round(clamp(anchorCx - cardW * 0.5, 10, Math.max(10, w - cardW - 10)));
    const barTop = this.lastBarTop > 0 ? this.lastBarTop : h - 38;
    const belowY = barTop + (this.crownChoicePending ? 72 : 34);
    const baseY = belowY + cardH <= h - 4 ? belowY : Math.max(40, barTop - cardH - 8);
    const y = Math.round(baseY + (1 - easeIn) * 8);
    const closeCx = cardW - 15;
    const closeCy = Math.round(cardH * 0.5);

    this.resultCardRect.x = x;
    this.resultCardRect.y = y;
    this.resultCardRect.w = cardW;
    this.resultCardRect.h = cardH;
    this.resultCardRect.closeX = x + closeCx;
    this.resultCardRect.closeY = y + closeCy;
    this.resultCardRect.closeR = closeR + 4;

    c.save();
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.globalAlpha = alpha;
    c.translate(x, y);

    c.shadowColor = 'rgba(0,0,0,0.44)';
    c.shadowBlur = 14;
    c.fillStyle = this.resultCardHover ? 'rgba(18, 24, 38, 0.96)' : 'rgba(15, 19, 30, 0.92)';
    drawRoundRect(c, 0, 0, cardW, cardH, 12);
    c.fill();
    c.shadowBlur = 0;

    const accentBorder = isNotice
      ? res.noticeColor || 'rgba(251, 113, 133, 0.8)'
      : 'rgba(248, 113, 113, 0.72)';
    c.strokeStyle = accentBorder;
    c.lineWidth = this.resultCardHover ? 1.8 : 1.4;
    c.stroke();

    c.save();
    c.fillStyle = this.resultCardCloseHover
      ? 'rgba(255, 255, 255, 0.24)'
      : 'rgba(255, 255, 255, 0.08)';
    c.beginPath();
    c.arc(closeCx, closeCy, closeR, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = this.resultCardCloseHover ? '#ffffff' : '#94a3b8';
    c.lineWidth = 1.4;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(closeCx - 2.8, closeCy - 2.8);
    c.lineTo(closeCx + 2.8, closeCy + 2.8);
    c.moveTo(closeCx + 2.8, closeCy - 2.8);
    c.lineTo(closeCx - 2.8, closeCy + 2.8);
    c.stroke();
    c.restore();

    if (isNotice) {
      c.fillStyle = res.noticeColor || '#fda4af';
      c.font = 'bold 10.5px system-ui, sans-serif';
      c.textBaseline = 'middle';
      c.fillText(
        fitTextEllipsis(c, res.noticeText!, cardW - 38),
        11,
        cardH * 0.5 - 0.5,
      );
    } else {
      c.fillStyle = '#fca5a5';
      c.font = 'bold 11.5px system-ui, sans-serif';
      c.textBaseline = 'middle';
      c.fillText(
        fitTextEllipsis(c, escapeBannerText, cardW - 40),
        12,
        cardH * 0.5 - 0.5,
      );
    }

    const frac = clamp(this.resultCardTimer / Math.max(0.1, this.resultCardDuration), 0, 1);
    c.fillStyle = 'rgba(255, 255, 255, 0.08)';
    drawRoundRect(c, 10, cardH - 4, cardW - 20, 2, 1);
    c.fill();
    c.fillStyle = this.resultCardHover ? '#d4f044' : accentBorder;
    drawRoundRect(c, 10, cardH - 4, Math.max(4, (cardW - 20) * frac), 2, 1);
    c.fill();

    c.restore();
  }

  // ===========================================================================
  // COMPACT TOP BAR & 1% GOLDEN CROWN CHOICE DOM UI
  // ===========================================================================

  private mountTopBarUI(): void {
    this.topBarEl.innerHTML = '';
    const inner = document.createElement('div');
    inner.className = 'kc-fish-topbar-inner';

    const dragHandle = document.createElement('span');
    dragHandle.className = 'kc-fish-drag-handle';
    dragHandle.textContent = '✥';
    dragHandle.title = t('fishing.bar_drag_title');

    const castsPill = document.createElement('span');
    castsPill.className = 'kc-fish-casts-pill';
    castsPill.title = this.getCastsPillTitle();

    const castsNum = document.createElement('span');
    const typingProg = document.createElement('span');
    typingProg.className = 'kc-fish-typing-prog';
    const luckyTag = document.createElement('span');
    luckyTag.className = 'kc-fish-lucky-tag';
    castsPill.append(castsNum, typingProg, luckyTag);

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'kc-fish-exit-btn';
    exitBtn.textContent = t('fishing.bar_exit');
    exitBtn.title = t('fishing.bar_exit_title');
    exitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exitBtn.blur();
      this.callbacks.onExitRequested();
    });

    // Scheme 1: Pressing the drag handle or any non-button area on the bottom toolbar immediately drags the window!
    inner.addEventListener('pointerdown', (e) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button')) {
        if (e.button === 0) e.stopPropagation();
        return;
      }
      if (e.button === 0 || e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
        this.closeTestPickerMenu();
        this.cancelActiveFishingHold();
        this.callbacks.onDragWindowRequested?.();
      }
    });

    this.testPickerBtnEl = null;
    this.testPickerMenuEl = null;
    this.topTestBiteBtnEl = null;
    this.testPickerOpen = false;
    if (FISHING_TEST_PICKER_ENABLED) {
      const saved = window.sessionStorage.getItem('kurocat_fishing_test_target');
      if (saved === 'drumstick' || saved === 'salmon' || saved === 'lobster' || saved === 'crown') {
        this.testTargetFishId = saved;
      }
      const testWrap = document.createElement('span');
      testWrap.className = 'kc-fish-test-wrap';

      const pickerBtn = document.createElement('button');
      pickerBtn.type = 'button';
      pickerBtn.className = 'kc-fish-test-btn';
      pickerBtn.title = t('fishing.test_picker_title');

      const menu = document.createElement('div');
      menu.className = 'kc-fish-test-menu hidden';

      const optionIds: Array<FishingCatchId | null> = [null, 'drumstick', 'salmon', 'lobster', 'crown'];
      for (const id of optionIds) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'kc-fish-test-item';
        item.dataset.catchId = id ?? '';
        item.textContent = getTestCatchLabel(id);
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          item.blur();
          this.setTestTargetFish(id);
          this.closeTestPickerMenu();
        });
        menu.appendChild(item);
      }

      pickerBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        pickerBtn.blur();
        this.testPickerOpen = !this.testPickerOpen;
        menu.classList.toggle('hidden', !this.testPickerOpen);
      });

      const biteNowBtn = document.createElement('button');
      biteNowBtn.type = 'button';
      biteNowBtn.className = 'kc-fish-test-bite-btn';
      biteNowBtn.textContent = '⚡';
      biteNowBtn.title = t('fishing.test_bite_title');
      biteNowBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        biteNowBtn.blur();
        this.closeTestPickerMenu();
        if (this.phase === 'reeling' || this.phase === 'auto_reeling') return;
        this.triggerBite(this.testTargetFishId ?? undefined);
      });

      testWrap.append(pickerBtn, menu, biteNowBtn);
      this.testPickerBtnEl = pickerBtn;
      this.testPickerMenuEl = menu;
      this.topTestBiteBtnEl = biteNowBtn;
      inner.append(dragHandle, castsPill, testWrap, exitBtn);
    } else {
      inner.append(dragHandle, castsPill, exitBtn);
    }
    this.topBarEl.appendChild(inner);

    this.topDragHandleEl = dragHandle;
    this.topCastsPillEl = castsPill;
    this.topCastsNumEl = castsNum;
    this.topTypingProgEl = typingProg;
    this.topLuckyTagEl = luckyTag;
    this.topModeBarBtn = null;
    this.topModeWheelBtn = null;
    this.topExitBtn = exitBtn;
    this.updateTopBarUI();
  }

  private setTestTargetFish(id: FishingCatchId | null): void {
    this.testTargetFishId = id;
    try {
      if (id) window.sessionStorage.setItem('kurocat_fishing_test_target', id);
      else window.sessionStorage.removeItem('kurocat_fishing_test_target');
    } catch {
      // ignore storage errors
    }
    this.updateTopBarUI();
  }

  private closeTestPickerMenu(): void {
    this.testPickerOpen = false;
    this.testPickerMenuEl?.classList.add('hidden');
  }

  private updateTopBarUI(): void {
    const unlimited = this.hasUnlimitedCasts();
    if (this.topCastsPillEl) {
      this.topCastsPillEl.classList.toggle('empty', !unlimited && this.fishingCasts <= 0);
      this.topCastsPillEl.title = this.getCastsPillTitle();
    }
    if (this.topCastsNumEl) {
      this.topCastsNumEl.textContent = unlimited ? '🎣 ∞' : `🎣 ×${this.fishingCasts}`;
    }
    if (this.topTypingProgEl) {
      if (unlimited || !this.typingCountEnabled) {
        this.topTypingProgEl.textContent = '';
        this.topTypingProgEl.style.display = 'none';
      } else {
        this.topTypingProgEl.style.display = '';
        this.topTypingProgEl.textContent = `${this.typingProgress}/${KEYS_PER_FISHING_CAST}`;
      }
    }
    if (this.testPickerBtnEl) {
      const cur = this.testTargetFishId;
      this.testPickerBtnEl.textContent = `${cur ? getTestCatchLabel(cur) : t('fishing.test_random_btn')} ▾`;
      this.testPickerBtnEl.classList.toggle('locked', cur !== null);
    }
    if (this.testPickerMenuEl) {
      const curKey = this.testTargetFishId ?? '';
      this.testPickerMenuEl.querySelectorAll<HTMLButtonElement>('.kc-fish-test-item').forEach((btn) => {
        btn.classList.toggle('active', (btn.dataset.catchId ?? '') === curKey);
      });
    }
    if (this.topLuckyTagEl) {
      this.topLuckyTagEl.textContent =
        this.luckyCastsLeft > 0 ? `✨${this.luckyCastsLeft}` : '';
      this.topLuckyTagEl.style.display = this.luckyCastsLeft > 0 ? '' : 'none';
    }
    if (this.topModeBarBtn) {
      this.topModeBarBtn.classList.toggle('active', this.reelMode === 'bar');
    }
    if (this.topModeWheelBtn) {
      this.topModeWheelBtn.classList.toggle('active', this.reelMode === 'wheel');
    }
    if (this.topExitBtn) {
      this.topExitBtn.disabled = false;
    }
  }

  private mountCrownChoiceUI(): void {
    this.crownChoiceEl.innerHTML = '';
    const inner = document.createElement('div');
    inner.className = 'kc-crown-choice-inner';

    const label = document.createElement('span');
    label.textContent = t('fishing.crown_choice_title');
    this.crownChoiceLabelEl = label;

    const wearBtn = document.createElement('button');
    wearBtn.type = 'button';
    wearBtn.className = 'kc-crown-choice-btn wear';
    wearBtn.textContent = t('fishing.crown_wear_now');
    wearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      wearBtn.blur();
      this.sfx.unlock();
      this.setWearCrown(true);
    });
    this.crownChoiceWearBtnEl = wearBtn;

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'kc-crown-choice-btn skip';
    skipBtn.textContent = t('fishing.crown_keep_bag');
    skipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      skipBtn.blur();
      this.setWearCrown(false);
    });
    this.crownChoiceSkipBtnEl = skipBtn;

    inner.addEventListener('pointerdown', (e) => {
      if (e.button === 0) e.stopPropagation();
    });
    inner.append(label, wearBtn, skipBtn);
    this.crownChoiceEl.appendChild(inner);
  }

  private syncCrownChoiceUI(): void {
    const visible =
      this.active &&
      this.crownChoicePending &&
      !this.isPrivacyActive() &&
      !this.isTreatActive();
    this.crownChoiceEl.classList.toggle('hidden', !visible);
  }

  // ===========================================================================
  // INPUT HANDLING (Preserves Right-Click Context Menu!)
  // ===========================================================================

  private cancelActiveFishingHold(): void {
    this.holding = false;
    this.pointerDragArmed = false;
    this.pointerDragStarted = false;
    this.pointerDeferredJig = false;
    if (this.phase === 'charging') {
      this.phase = 'idle';
      this.phaseTime = 0;
    }
  }

  public onDisplaySleep(sleeping: boolean): void {
    if (!sleeping) return;
    this.cancelActiveFishingHold();
    this.sfx.dispose();
  }

  private triggerWaitingBobberJig(): void {
    if (this.phase !== 'waiting') return;
    if (this.jigCooldown > 0) return;
    this.jigCooldown = 0.75;
    const bp = this.computeBobberTarget(this.tmpTargetBob);
    this.world3d.spawnWaterRipple(bp.x, bp.z, 0.95);
    this.world3d.spawnSplash3D(bp, 5, '#d9f5ff');
    this.rodBend = Math.max(-0.24, this.rodBend - 0.28);
    this.reelSpinVel = Math.max(this.reelSpinVel, 8.5);
    this.sfx.playPlop();

    // Max 3 jig wait-time reductions per cast; subsequent clicks keep ripple/splash/rod-twitch FX
    if (this.jigReduceCount < 3) {
      this.jigReduceCount += 1;
      const boost = 1.4 + Math.random() * 0.8;
      this.waitDuration = Math.max(this.phaseTime + 0.8, this.waitDuration - boost);
      this.addFloatLabel(
        bp.clone().add(new THREE.Vector3(0, 0.25, 0)),
        t('fishing.toast_jig', { cur: this.jigReduceCount, max: 3 }),
        '#d4f044',
      );
    } else {
      this.addFloatLabel(
        bp.clone().add(new THREE.Vector3(0, 0.25, 0)),
        t('fishing.toast_jig_idle'),
        '#93c5fd',
      );
    }
  }

  private handleFishingPressDown(): void {
    if (!this.active || this.isPrivacyActive() || this.isTreatActive()) return;
    this.sfx.unlock();
    if (this.holding) return;
    this.holding = true;

    if (this.phase === 'bite') {
      this.startPlayerReeling();
      return;
    }
    if (this.phase === 'reeling') {
      if (this.reelMode === 'wheel') {
        this.addFloatLabel(
          this.headTopWorld.clone().add(new THREE.Vector3(0.24, 0.04, 0)),
          t('fishing.toast_use_wheel'),
          '#67e8f9',
        );
      }
      return;
    }

    if (this.phase === 'caught' || this.phase === 'escaped' || this.phase === 'idle') {
      // Anti-mishit lockout (0.9s normal / 1.5s for 1% crown / 0.65s escaped)
      if (this.phase === 'caught') {
        const lockout = this.lastResult?.fish.id === 'crown' ? 1.5 : 0.9;
        if (this.phaseTime < lockout) return;
      } else if (this.phase === 'escaped' && this.phaseTime < 0.65) {
        return;
      }

      if (!this.hasUnlimitedCasts() && this.fishingCasts <= 0) {
        this.holding = false;
        this.showNoCastsNotice();
        this.sfx.playEscape();
        return;
      }

      this.world3d.fishGroup.visible = false;
      this.phase = 'charging';
      this.phaseTime = 0;
      this.chargePower = 0.08;
      this.chargeDir = 1;
      return;
    }

    if (this.phase === 'waiting') {
      this.triggerWaitingBobberJig();
    }
  }

  private handleFishingPressUp(): void {
    if (!this.holding) return;
    this.holding = false;
    if (this.phase === 'charging') {
      this.startCast(this.chargePower);
    }
  }

  private readonly onCanvasPointerDown = (e: PointerEvent): void => {
    if (!this.active) return;
    if (this.testPickerOpen) this.closeTestPickerMenu();
    // CRITICAL: Never intercept right-click (e.button === 2) so KuroCat's context menu always opens!
    if (e.button === 2) return;
    if (this.isPrivacyActive() || this.isTreatActive()) return;

    // Scheme 3: Middle-click or Alt+Left-click anywhere on canvas drags the fishing window immediately
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      this.cancelActiveFishingHold();
      this.callbacks.onDragWindowRequested?.();
      return;
    }

    if (e.button !== 0) return;

    e.preventDefault();
    if (this.isResultCardVisible() && this.resultCardResult) {
      const rect = this.hudCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const cr = this.resultCardRect;
      const isCatchBadge = !this.resultCardResult.noticeText && !this.resultCardResult.escaped;
      const inCard = mx >= cr.x && mx <= cr.x + cr.w && my >= cr.y && my <= cr.y + cr.h;
      if (isCatchBadge && inCard) {
        this.dismissResultCard();
        return;
      }
      if (Math.hypot(mx - cr.closeX, my - cr.closeY) <= cr.closeR) {
        this.dismissResultCard();
        return;
      }
      if (inCard) {
        return;
      }
    }

    // During active bite/reeling fights, lock left-click 100% to instant fishing controls (zero drag misfires!)
    if (this.phase === 'bite' || this.phase === 'reeling' || this.phase === 'auto_reeling') {
      this.pointerDragArmed = false;
      this.pointerDragStarted = false;
      this.pointerDeferredJig = false;
      this.handleFishingPressDown();
      return;
    }

    // Scheme 2: Outside active fights (idle/waiting/caught/escaped), moving >= 7px seamlessly drags the whole window!
    this.pointerDragArmed = true;
    this.pointerDragStarted = false;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
    if (this.phase === 'waiting') {
      // Defer waiting bobber-jig to pointerup (< 7px) so dragging the cat never wastes a jig attempt
      this.pointerDeferredJig = true;
      this.sfx.unlock();
      return;
    }
    this.pointerDeferredJig = false;
    this.handleFishingPressDown();
  };

  private readonly onCanvasPointerMove = (e: PointerEvent): void => {
    if (!this.active) return;
    if (
      this.pointerDragArmed &&
      !this.pointerDragStarted &&
      !(e.pointerType === 'touch' && this.phase === 'charging')
    ) {
      const dist = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
      if (dist >= 7) {
        this.cancelActiveFishingHold();
        this.pointerDragStarted = true;
        this.callbacks.onDragWindowRequested?.();
        return;
      }
    }
    if (this.isResultCardVisible() && this.resultCardResult) {
      const rect = this.hudCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const cr = this.resultCardRect;
      const isCatchBadge = !this.resultCardResult.noticeText && !this.resultCardResult.escaped;
      const overCard = mx >= cr.x && mx <= cr.x + cr.w && my >= cr.y && my <= cr.y + cr.h;
      const overClose = isCatchBadge
        ? overCard
        : Math.hypot(mx - cr.closeX, my - cr.closeY) <= cr.closeR;
      this.resultCardHover = overCard;
      this.resultCardCloseHover = overClose;
      this.hudCanvas.style.cursor = overClose ? 'pointer' : '';
    } else if (this.resultCardHover || this.resultCardCloseHover) {
      this.resultCardHover = false;
      this.resultCardCloseHover = false;
      this.hudCanvas.style.cursor = '';
    }
  };

  private readonly onCanvasPointerLeave = (): void => {
    this.resultCardHover = false;
    this.resultCardCloseHover = false;
    this.hudCanvas.style.cursor = '';
  };

  private readonly onCanvasWheel = (e: WheelEvent): void => {
    if (!this.active || this.reelMode !== 'wheel' || this.isPrivacyActive() || this.isTreatActive()) {
      return;
    }
    e.preventDefault();
    const mag = Math.min(180, Math.abs(e.deltaY) + Math.abs(e.deltaX) * 0.6);
    if (mag < 1) return;
    this.wheelNotchAccum += mag;
    let fired = 0;
    while (this.wheelNotchAccum >= 62 && fired < 3) {
      this.wheelNotchAccum -= 62;
      this.triggerWheelNotch();
      fired += 1;
    }
  };

  private readonly onWindowPointerUp = (e: PointerEvent): void => {
    if (!this.active || e.button !== 0) return;
    const doDeferredJig = this.pointerDeferredJig && !this.pointerDragStarted;
    this.pointerDragArmed = false;
    this.pointerDragStarted = false;
    this.pointerDeferredJig = false;
    if (doDeferredJig) {
      this.triggerWaitingBobberJig();
      return;
    }
    this.handleFishingPressUp();
  };

  private readonly onWindowPointerCancel = (): void => {
    if (!this.active) return;
    this.pointerDragArmed = false;
    this.pointerDragStarted = false;
    this.pointerDeferredJig = false;
    this.handleFishingPressUp();
  };

  private readonly onWindowBlur = (): void => {
    if (!this.active) return;
    this.cancelActiveFishingHold();
  };

  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (!this.active) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      this.callbacks.onExitRequested();
      return;
    }
    if (this.isPrivacyActive() || this.isTreatActive()) return;
    // Ignore typing inside input fields (e.g. name tag input in menu)
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) return;

    if (this.reelMode === 'wheel') {
      if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
        e.preventDefault();
        if (!e.repeat) this.triggerWheelNotch();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) this.handleFishingPressDown();
      }
      return;
    }

    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      if (!e.repeat) this.handleFishingPressDown();
    }
  };

  private readonly onWindowKeyUp = (e: KeyboardEvent): void => {
    if (!this.active || this.isPrivacyActive() || this.isTreatActive()) return;
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      this.handleFishingPressUp();
    }
  };

  private bindInputListeners(): void {
    if (this.listenersBound) return;
    this.listenersBound = true;
    this.hudCanvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    this.hudCanvas.addEventListener('pointermove', this.onCanvasPointerMove);
    this.hudCanvas.addEventListener('pointerleave', this.onCanvasPointerLeave);
    this.hudCanvas.addEventListener('wheel', this.onCanvasWheel, { passive: false });
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerCancel);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('keydown', this.onWindowKeyDown);
    window.addEventListener('keyup', this.onWindowKeyUp);
  }

  private unbindInputListeners(): void {
    if (!this.listenersBound) return;
    this.listenersBound = false;
    this.hudCanvas.removeEventListener('pointerdown', this.onCanvasPointerDown);
    this.hudCanvas.removeEventListener('pointermove', this.onCanvasPointerMove);
    this.hudCanvas.removeEventListener('pointerleave', this.onCanvasPointerLeave);
    this.hudCanvas.removeEventListener('wheel', this.onCanvasWheel);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerCancel);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('keydown', this.onWindowKeyDown);
    window.removeEventListener('keyup', this.onWindowKeyUp);
  }
}
