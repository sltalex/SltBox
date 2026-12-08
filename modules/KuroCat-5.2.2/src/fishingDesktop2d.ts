import type {
  Fishing2DHook,
  Fishing2DPose,
  Fishing2DRenderContext,
  KuroCatEngine,
} from './catEngine';
import { isNonCatBreedId } from './catSkins';
import { drawGoldenCrown2D } from './fishing2dCrown';
import kurocatSailIconUrl from './assets/kurocat-sail-icon.webp';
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
  FISHING_TEST_PICKER_ENABLED,
  FISHING_UNLIMITED_CASTS_TEST,
  KEYS_PER_FISHING_CAST,
  cloneFishingSnapshot,
  hasFishingTreatStock,
  isFishingUnlimitedCasts,
  normalizeFishingRuleMode,
  normalizeFishingSceneId,
  normalizeFishingTreatFlavor,
  rollFishingWaitDuration,
  type DesktopFishingCallbacks,
  type DesktopFishingLike,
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

// =============================================================================
// 1. PURE-2D HELPERS & CATALOG (100% 3D PARITY, ZERO THREE.JS)
// =============================================================================

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

let sharedSailIconImg: HTMLImageElement | null = null;
function getSailIconImage(): HTMLImageElement | null {
  if (typeof Image === 'undefined') return null;
  if (!sharedSailIconImg) {
    const img = new Image();
    img.decoding = 'async';
    img.src = kurocatSailIconUrl;
    sharedSailIconImg = img;
  }
  return sharedSailIconImg.complete && sharedSailIconImg.naturalWidth > 0 ? sharedSailIconImg : null;
}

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

function fitTextEllipsis(c: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (c.measureText(text).width <= maxW) return text;
  let out = text;
  while (out.length > 1 && c.measureText(`${out}…`).width > maxW) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

type RarityId = 'common' | 'rare' | 'epic' | 'legend';
type FishBehavior = 'smooth' | 'dart' | 'mixed' | 'legend';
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
type WheelFishState = 'calm' | 'warning' | 'rush';

interface FishSpec {
  id: FishingCatchId;
  nameKey: string;
  emoji: string;
  rarity: RarityId;
  rarityKey: string;
  chance: number;
  luckyChance: number;
  difficulty: number;
  behavior: FishBehavior;
  treatFlavor: FishingTreatFlavor | null;
}

const RARITY_COLORS: Record<RarityId, string> = {
  common: '#b8e994',
  rare: '#60a5fa',
  epic: '#fb7185',
  legend: '#ffd43b',
};

const FISH_CATALOG: readonly FishSpec[] = [
  {
    id: 'drumstick',
    nameKey: 'fishing.catch_drumstick_name',
    emoji: '🍗',
    rarity: 'common',
    rarityKey: 'fishing.rarity_common',
    chance: 0.50,
    luckyChance: 0.36,
    difficulty: 26,
    behavior: 'smooth',
    treatFlavor: 'chicken',
  },
  {
    id: 'salmon',
    nameKey: 'fishing.catch_salmon_name',
    emoji: '🍣',
    rarity: 'rare',
    rarityKey: 'fishing.rarity_rare',
    chance: 0.35,
    luckyChance: 0.42,
    difficulty: 44,
    behavior: 'mixed',
    treatFlavor: 'salmon',
  },
  {
    id: 'lobster',
    nameKey: 'fishing.catch_lobster_name',
    emoji: '🦞',
    rarity: 'epic',
    rarityKey: 'fishing.rarity_epic',
    chance: 0.14,
    luckyChance: 0.20,
    difficulty: 62,
    behavior: 'dart',
    treatFlavor: 'lobster',
  },
  {
    id: 'crown',
    nameKey: 'fishing.catch_crown_short',
    emoji: '👑',
    rarity: 'legend',
    rarityKey: 'fishing.rarity_legendary',
    chance: 0.01,
    luckyChance: 0.02,
    difficulty: 72,
    behavior: 'legend',
    treatFlavor: null,
  },
];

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

// Tuned desktop float-bar physics (100% exact parity with 3D fishingDesktop.ts)
const BAR_HEIGHT = 0.27;
const GOLD_BAR_HEIGHT = 0.40;
const BAR_GRAVITY = -2.15;
const BAR_THRUST = 2.75;
const BAR_DAMPING = 1.85;

// =============================================================================
// 2. LIGHTWEIGHT WEB AUDIO SFX (HONORS APP MUTE & VOLUME)
// =============================================================================

class Fishing2DSfx {
  private ctx: AudioContext | null = null;
  private isMuted: () => boolean;
  private getVol: () => number;

  constructor(isMuted: () => boolean, getVol: () => number) {
    this.isMuted = isMuted;
    this.getVol = getVol;
  }

  public unlock(): void {
    if (this.isMuted()) return;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private vol(): number {
    if (this.isMuted()) return 0;
    const v = this.getVol();
    return Number.isFinite(v) ? clamp(v, 0, 1) : 1;
  }

  private tone(
    freq: number,
    dur: number,
    type: OscillatorType = 'sine',
    gain = 0.08,
    delay = 0,
    endFreq?: number,
  ): void {
    const master = this.vol();
    if (master <= 0.005) return;
    this.unlock();
    if (!this.ctx) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
    }
    const peak = Math.max(0.0005, gain * master);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  public playCast(): void {
    this.tone(260, 0.16, 'triangle', 0.07, 0, 640);
  }

  public playPlop(): void {
    this.tone(420, 0.12, 'sine', 0.085, 0, 145);
    this.tone(620, 0.09, 'sine', 0.045, 0.05, 860);
  }

  public playBite(isLegend: boolean): void {
    if (isLegend) {
      [587, 784, 988, 1175].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.085, i * 0.055));
    } else {
      this.tone(680, 0.11, 'triangle', 0.08, 0, 960);
      this.tone(960, 0.13, 'sine', 0.07, 0.07, 1280);
    }
  }

  public playRatchetClick(progress: number, tension: number, danger: boolean): void {
    const base = danger ? 980 : 620 + progress * 340 + tension * 220;
    this.tone(base, 0.032, danger ? 'sawtooth' : 'triangle', danger ? 0.065 : 0.055, 0, base * 0.72);
  }

  public playDragSlip(): void {
    this.tone(320, 0.11, 'sawtooth', 0.05, 0, 190);
  }

  public playTensionWarn(): void {
    this.tone(940, 0.08, 'square', 0.042, 0, 720);
  }

  public playCatch(isLegend: boolean): void {
    const notes = isLegend ? [523, 659, 784, 1046, 1318] : [523, 659, 784, 1046];
    notes.forEach((f, i) => this.tone(f, 0.22, 'triangle', 0.085, i * 0.06));
  }

  public playEscape(): void {
    this.tone(360, 0.18, 'sawtooth', 0.055, 0, 140);
  }
}

// =============================================================================
// 3. PURE-2D CATCH MINI-ICONS & ANIMATED LEAPING CATCH SHOWCASES
// =============================================================================

function drawMysteryBubbleIcon2D(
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

  // Bold pure-white mystery "?" emblem with deep crimson-ink outline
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

function drawCatchMiniIcon2D(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  id: FishingCatchId,
): void {
  c.save();
  c.translate(x, y);
  if (id === 'drumstick') {
    c.rotate(-0.35);
    c.fillStyle = '#f8f4e8';
    c.strokeStyle = '#6b4226';
    c.lineWidth = 1.4;
    drawRoundRect(c, 4, -2.5, 10, 5, 2.5);
    c.fill();
    c.stroke();
    c.beginPath();
    c.arc(14, -2.4, 2.7, 0, Math.PI * 2);
    c.arc(14, 2.4, 2.7, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    const meat = c.createRadialGradient(-7, -3, 1.5, -4, 0, 13);
    meat.addColorStop(0, '#fbbf24');
    meat.addColorStop(0.55, '#d97706');
    meat.addColorStop(1, '#92400e');
    c.fillStyle = meat;
    c.strokeStyle = '#6b2c0c';
    c.beginPath();
    c.ellipse(-4, 0, 11.5, 8.2, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 245, 210, 0.62)';
    c.beginPath();
    c.ellipse(-7, -3.2, 4.5, 2.1, -0.2, 0, Math.PI * 2);
    c.fill();
  } else if (id === 'salmon') {
    c.rotate(-0.2);
    c.fillStyle = '#537388';
    c.strokeStyle = '#1e2f3d';
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(8, 0);
    c.lineTo(16, -7);
    c.lineTo(13, 0);
    c.lineTo(16, 7);
    c.closePath();
    c.fill();
    c.stroke();
    const g = c.createLinearGradient(0, -8, 0, 8);
    g.addColorStop(0, '#50728a');
    g.addColorStop(0.55, '#fb825c');
    g.addColorStop(1, '#f8fafc');
    c.fillStyle = g;
    c.beginPath();
    c.ellipse(-2, 0, 13, 7.2, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = '#0f172a';
    c.beginPath();
    c.arc(-9, -1.6, 1.8, 0, Math.PI * 2);
    c.fill();
  } else if (id === 'lobster') {
    // 🦞 Royal crimson king lobster (crisp antennae, 6 legs, 3-blade tail fan, segmented carapace & open V-notched claws)
    const TAU = Math.PI * 2;
    c.lineCap = 'round';
    c.lineJoin = 'round';

    // Long sweeping antennae
    c.strokeStyle = '#fb923c';
    c.lineWidth = 1.45;
    for (const s of [-1, 1] as const) {
      c.beginPath();
      c.moveTo(s * 2.2, -7.5);
      c.quadraticCurveTo(s * 6.5, -13.5, s * 11.8, -12.6);
      c.stroke();
    }

    // 6 jointed walking legs
    c.strokeStyle = '#b91c1c';
    c.lineWidth = 1.5;
    for (const s of [-1, 1] as const) {
      for (let i = 0; i < 3; i++) {
        const ly = -1.5 + i * 3.0;
        c.beginPath();
        c.moveTo(s * 4.4, ly);
        c.lineTo(s * 9.6, ly + 1.8);
        c.stroke();
      }
    }

    // 3-lobe fanned lobster tail fin
    c.fillStyle = '#f97316';
    c.strokeStyle = '#450a0a';
    c.lineWidth = 1.2;
    for (const [tx, rot] of [
      [-4.2, 0.42],
      [4.2, -0.42],
      [0, 0],
    ] as const) {
      c.save();
      c.translate(tx, 10.6);
      c.rotate(rot);
      c.beginPath();
      c.ellipse(0, 0, 2.7, 3.6, 0, 0, TAU);
      c.fill();
      c.stroke();
      c.restore();
    }

    // Segmented crimson abdomen + main carapace
    const bodyGrad = c.createLinearGradient(0, -8, 0, 11);
    bodyGrad.addColorStop(0, '#ef4444');
    bodyGrad.addColorStop(0.55, '#dc2626');
    bodyGrad.addColorStop(1, '#991b1b');
    c.fillStyle = bodyGrad;
    c.strokeStyle = '#450a0a';
    c.lineWidth = 1.3;
    c.beginPath();
    c.ellipse(0, 6.2, 3.8, 4.4, 0, 0, TAU);
    c.fill();
    c.stroke();

    c.beginPath();
    c.ellipse(0, -1.6, 5.4, 6.8, 0, 0, TAU);
    c.fill();
    c.stroke();

    // Carapace gloss highlight + bright coral segment ridges
    c.strokeStyle = 'rgba(254, 215, 170, 0.72)';
    c.lineWidth = 1.15;
    c.beginPath();
    c.moveTo(-2.0, -4.6);
    c.quadraticCurveTo(-2.4, -1.2, -1.6, 1.4);
    c.stroke();

    c.strokeStyle = '#fb923c';
    c.lineWidth = 1.1;
    c.beginPath();
    c.moveTo(-3.2, 4.8);
    c.lineTo(3.2, 4.8);
    c.moveTo(-2.7, 7.4);
    c.lineTo(2.7, 7.4);
    c.stroke();

    // Open V-notched king pincer claws on orange stalks
    for (const s of [-1, 1] as const) {
      c.strokeStyle = '#f97316';
      c.lineWidth = 2.0;
      c.beginPath();
      c.moveTo(s * 4.6, -4.4);
      c.lineTo(s * 9.0, -5.8);
      c.stroke();

      c.fillStyle = '#dc2626';
      c.strokeStyle = '#450a0a';
      c.lineWidth = 1.25;
      c.beginPath();
      c.moveTo(s * 9.0, -4.4);
      c.quadraticCurveTo(s * 13.6, -7.2, s * 10.6, -12.2);
      c.lineTo(s * 8.6, -8.5);
      c.lineTo(s * 6.8, -11.6);
      c.quadraticCurveTo(s * 5.2, -7.0, s * 9.0, -4.4);
      c.closePath();
      c.fill();
      c.stroke();
    }

    // Glossy dark eyes with bright catchlights
    for (const s of [-1, 1] as const) {
      c.fillStyle = '#0f172a';
      c.beginPath();
      c.arc(s * 2.4, -7.2, 1.55, 0, TAU);
      c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(s * 2.1, -7.6, 0.55, 0, TAU);
      c.fill();
    }
  } else {
    drawGoldenCrown2D(c, 0, 8, 0, 0.8, 0.56);
  }
  c.restore();
}

function drawStrawHat2D(c: CanvasRenderingContext2D, x: number, y: number, tilt: number, scale = 1): void {
  c.save();
  c.translate(x, y);
  c.rotate(tilt);
  c.scale(scale, scale);

  c.fillStyle = 'rgba(0, 0, 0, 0.22)';
  c.beginPath();
  c.ellipse(0, 4, 34, 9.5, 0, 0, Math.PI * 2);
  c.fill();

  const brimGrad = c.createLinearGradient(-34, 0, 34, 4);
  brimGrad.addColorStop(0, '#c89b49');
  brimGrad.addColorStop(0.5, '#f0cc75');
  brimGrad.addColorStop(1, '#ba8c3a');
  c.fillStyle = brimGrad;
  c.strokeStyle = '#5c3c12';
  c.lineWidth = 2.0;
  c.beginPath();
  c.ellipse(0, 1, 35, 10.5, 0, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  const domeGrad = c.createLinearGradient(0, -24, 0, 2);
  domeGrad.addColorStop(0, '#fae094');
  domeGrad.addColorStop(0.65, '#dfb055');
  domeGrad.addColorStop(1, '#bc8b37');
  c.fillStyle = domeGrad;
  c.beginPath();
  c.moveTo(-21, 0);
  c.bezierCurveTo(-21, -24, 21, -24, 21, 0);
  c.quadraticCurveTo(0, 6, -21, 0);
  c.closePath();
  c.fill();
  c.stroke();

  c.fillStyle = '#c93a32';
  c.beginPath();
  c.moveTo(-21, -3.5);
  c.quadraticCurveTo(0, 3.5, 21, -3.5);
  c.lineTo(21, 1.8);
  c.quadraticCurveTo(0, 8.2, -21, 1.8);
  c.closePath();
  c.fill();
  c.strokeStyle = '#6e1915';
  c.lineWidth = 1.2;
  c.stroke();

  c.strokeStyle = 'rgba(255, 250, 224, 0.55)';
  c.lineWidth = 2.2;
  c.lineCap = 'round';
  c.beginPath();
  c.arc(-4, -10, 10, Math.PI * 1.12, Math.PI * 1.65);
  c.stroke();
  c.restore();
}

function draw2DCatchShowcase(
  c: CanvasRenderingContext2D,
  id: FishingCatchId,
  x: number,
  y: number,
  animPhase: number,
): void {
  c.save();
  c.translate(x, y);

  if (id === 'drumstick') {
    const bob = Math.sin(animPhase * 4.5) * 3;
    c.translate(0, bob);
    c.rotate(-0.34 + Math.sin(animPhase * 3.5) * 0.08);
    c.strokeStyle = 'rgba(255, 248, 225, 0.55)';
    c.lineWidth = 2.2;
    c.lineCap = 'round';
    for (let i = -1; i <= 1; i++) {
      const sOff = (animPhase * 16 + i * 9) % 18;
      c.beginPath();
      c.moveTo(i * 9 - 4, -18 - sOff * 0.4);
      c.quadraticCurveTo(i * 9 - 8, -24 - sOff * 0.6, i * 9 - 2, -30 - sOff * 0.7);
      c.stroke();
    }
    c.fillStyle = '#f8f5ec';
    c.strokeStyle = '#6b4226';
    c.lineWidth = 2.0;
    drawRoundRect(c, 8, -4.5, 20, 9, 4.5);
    c.fill();
    c.stroke();
    c.beginPath();
    c.arc(27, -4.5, 5.2, 0, Math.PI * 2);
    c.arc(27, 4.5, 5.2, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    const meat = c.createRadialGradient(-10, -6, 3, -6, 0, 26);
    meat.addColorStop(0, '#fbbf24');
    meat.addColorStop(0.55, '#d97706');
    meat.addColorStop(1, '#92400e');
    c.fillStyle = meat;
    c.strokeStyle = '#5c2808';
    c.lineWidth = 2.2;
    c.beginPath();
    c.ellipse(-6, 0, 22, 16, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 245, 210, 0.58)';
    c.beginPath();
    c.ellipse(-12, -6, 8, 3.6, -0.25, 0, Math.PI * 2);
    c.fill();
  } else if (id === 'salmon') {
    const flop = Math.sin(animPhase * 11) * 0.16;
    c.rotate(-0.22 + flop);
    const tailWag = Math.sin(animPhase * 14) * 6;
    c.fillStyle = '#4e6f86';
    c.strokeStyle = '#1d2f3e';
    c.lineWidth = 2.0;
    c.beginPath();
    c.moveTo(16, 0);
    c.lineTo(31, -13 + tailWag * 0.4);
    c.lineTo(25, tailWag * 0.25);
    c.lineTo(31, 13 + tailWag * 0.4);
    c.closePath();
    c.fill();
    c.stroke();
    const body = c.createLinearGradient(0, -16, 0, 16);
    body.addColorStop(0, '#4b6e87');
    body.addColorStop(0.45, '#fb845e');
    body.addColorStop(0.75, '#fdba9c');
    body.addColorStop(1, '#f8fafc');
    c.fillStyle = body;
    c.beginPath();
    c.ellipse(-2, 0, 24, 13.5, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    c.lineWidth = 1.6;
    for (let sx = -8; sx <= 10; sx += 6) {
      c.beginPath();
      c.arc(sx, -1, 5, -0.7, 0.7);
      c.stroke();
    }
    c.fillStyle = '#0f172a';
    c.beginPath();
    c.arc(-15, -3.5, 3.0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(-16, -4.4, 1.1, 0, Math.PI * 2);
    c.fill();
  } else if (id === 'lobster') {
    const snap = Math.abs(Math.sin(animPhase * 8.5)) * 0.22;
    c.rotate(Math.sin(animPhase * 5.2) * 0.08);
    c.lineCap = 'round';
    c.lineJoin = 'round';

    // Long curved antennae fluttering live
    c.strokeStyle = '#fb923c';
    c.lineWidth = 1.9;
    c.beginPath();
    c.moveTo(-4, -14);
    c.quadraticCurveTo(-17, -27, -27, -21 + Math.sin(animPhase * 6) * 3);
    c.moveTo(4, -14);
    c.quadraticCurveTo(17, -27, 27, -21 - Math.sin(animPhase * 6) * 3);
    c.stroke();

    // 6 briskly kicking walking legs
    c.strokeStyle = '#b91c1c';
    c.lineWidth = 2.0;
    for (const s of [-1, 1] as const) {
      for (let i = 0; i < 3; i++) {
        const ly = -3 + i * 5.5;
        const kick = Math.sin(animPhase * 9 + i * 1.4) * 2.2;
        c.beginPath();
        c.moveTo(s * 8, ly);
        c.lineTo(s * 17.5, ly + 3.2 + kick);
        c.stroke();
      }
    }

    // 3-lobe fanned tail fin at bottom
    c.fillStyle = '#f97316';
    c.strokeStyle = '#450a0a';
    c.lineWidth = 1.6;
    for (const [tx, rot] of [
      [-7.5, 0.42],
      [7.5, -0.42],
      [0, 0],
    ] as const) {
      c.save();
      c.translate(tx, 20.5);
      c.rotate(rot);
      c.beginPath();
      c.ellipse(0, 0, 4.6, 6.2, 0, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.restore();
    }

    // Snapping V-notched king pincer claws on orange stalks
    for (const s of [-1, 1] as const) {
      c.save();
      c.translate(s * 9, -8);
      c.rotate(s * (0.12 + snap));
      c.strokeStyle = '#f97316';
      c.lineWidth = 3.0;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(s * 8.5, -3.5);
      c.stroke();

      c.fillStyle = '#dc2626';
      c.strokeStyle = '#450a0a';
      c.lineWidth = 1.8;
      c.beginPath();
      c.moveTo(s * 8.2, -2.0);
      c.quadraticCurveTo(s * 17.2, -7.2, s * 11.4, -17.5);
      c.lineTo(s * 7.8, -10.4);
      c.lineTo(s * 4.4, -16.4);
      c.quadraticCurveTo(s * 1.2, -7.6, s * 8.2, -2.0);
      c.closePath();
      c.fill();
      c.stroke();
      c.restore();
    }

    // Segmented crimson abdomen & glossy carapace
    const lob = c.createLinearGradient(0, -16, 0, 20);
    lob.addColorStop(0, '#ef4444');
    lob.addColorStop(0.55, '#dc2626');
    lob.addColorStop(1, '#991b1b');
    c.fillStyle = lob;
    c.strokeStyle = '#450a0a';
    c.lineWidth = 1.9;
    c.beginPath();
    c.ellipse(0, 11.5, 7.6, 8.6, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.beginPath();
    c.ellipse(0, -3.0, 10.6, 12.8, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    // Carapace specular sheen + coral-orange segment ridges
    c.strokeStyle = 'rgba(254, 215, 170, 0.72)';
    c.lineWidth = 1.8;
    c.beginPath();
    c.moveTo(-4.2, -9.2);
    c.quadraticCurveTo(-5.0, -2.5, -3.4, 2.2);
    c.stroke();

    c.strokeStyle = '#fb923c';
    c.lineWidth = 1.7;
    for (const [sy, hw] of [
      [8.5, 6.2],
      [13.2, 5.2],
      [17.2, 3.8],
    ] as const) {
      c.beginPath();
      c.moveTo(-hw, sy);
      c.quadraticCurveTo(0, sy + 1.8, hw, sy);
      c.stroke();
    }

    // Glossy dark eyes with crisp white highlights
    for (const s of [-1, 1] as const) {
      c.fillStyle = '#0f172a';
      c.beginPath();
      c.arc(s * 4.5, -13.2, 2.6, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(s * 4.0, -14.0, 0.95, 0, Math.PI * 2);
      c.fill();
    }
  } else {
    c.save();
    c.rotate(animPhase * 0.8);
    c.fillStyle = 'rgba(253, 224, 71, 0.28)';
    for (let i = 0; i < 8; i++) {
      c.rotate(Math.PI / 4);
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(-5, -36);
      c.lineTo(5, -36);
      c.closePath();
      c.fill();
    }
    c.restore();
    drawGoldenCrown2D(c, 0, 12, Math.sin(animPhase * 3.5) * 0.08, animPhase, 1.05);
  }

  c.restore();
}

// =============================================================================
// 4. PRODUCTION 2D DESKTOP FISHING CONTROLLER (CATS + DAFEIUY, ZERO WEBGL)
// =============================================================================

interface PondRipple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  alpha: number;
}

interface SplashParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  color: string;
  life: number;
  maxLife: number;
  gravity: number;
  kind: 'drop' | 'star' | 'confetti';
  rot: number;
  vrot: number;
}

interface FloatText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

interface BannerState {
  fish?: FishSpec;
  isPerfect?: boolean;
  isNew?: boolean;
  ingredientCount?: number;
  quality?: { badge: string; color: string };
  noticeText?: string;
}

export class DesktopFishingController2D implements DesktopFishingLike {
  private readonly engine: KuroCatEngine;
  private readonly hudCanvas: HTMLCanvasElement;
  private readonly hudCtx: CanvasRenderingContext2D;
  private readonly topBarEl: HTMLElement;
  private readonly crownChoiceEl: HTMLElement;
  private readonly callbacks: DesktopFishingCallbacks;
  private readonly sfx: Fishing2DSfx;

  private active = false;
  private disposed = false;
  private snap: FishingSnapshot;

  // Dynamic gameplay state
  private phase: FishingPhase = 'idle';
  private phaseTime = 0;
  private castConsumedOnLine = false;
  private castPower = 0.72;
  private chargePower = 0.2;
  private chargeDir = 1;
  private castProgress = 0;
  private waitDuration = 12;
  private biteWindow = 3.2;
  private resultTimer = 0;
  private jigCooldown = 0;
  private jigReduceCount = 0;
  private forcedFishId: FishingCatchId | null = null;
  private testTargetFishId: FishingCatchId | null = null;
  private currentFish: FishSpec = FISH_CATALOG[0];
  private lastResult: { fish: FishSpec; isPerfect: boolean; isNew: boolean } | null = null;
  private crownChoicePending = false;

  // Float-bar & Wheel drag-tension state
  private holding = false;
  private fishPos = 0.45;
  private fishVel = 0;
  private fishTarget = 0.5;
  private fishRetargetTimer = 0.8;
  private barPos = 0.35;
  private barVel = 0;
  private catchProgress = 0.26;
  private onFish = true;
  private isPerfect = true;
  private perfectGrace = 0.65;
  private barAppear = 0;

  private wheelTension = 0.16;
  private wheelOverloadTimer = 0;
  private wheelFishState: WheelFishState = 'calm';
  private wheelStateTimer = 1.9;
  private wheelNotchAccum = 0;
  private wheelScrollCooldown = 0;
  private wheelWarnCooldown = 0;

  // Incremental-phase animation clocks (zero elapsed * dynamicFreq!)
  private waterPhase = 0;
  private bobberPhase = 0;
  private strugglePhase = 0;
  private crownPhase = 0;
  private reelSpinPhase = 0;
  private reelSpinVel = 0;
  private rodBend = 0.1;
  private bucketBounce = 0;

  // Responsive scene anchors (updated every frame from real KuroCatEngine layout!)
  private pondCx = 208;
  private pondCy = 354;
  private readonly pondRx = 136;
  private readonly pondRy = 44;
  private pierY = 250;
  private bobberX = 246;
  private bobberY = 358;
  private lastCatCenterX = 196;
  private lastHeadWorldY = 110;
  private lastDockKey = '';

  // Ambient pond FX
  private ripples: PondRipple[] = [];
  private particles: SplashParticle[] = [];
  private floats: FloatText[] = [];
  private fishShadows = [
    { angle: 0.4, speed: 0.48, rx: 86, ry: 22, size: 1.0, tailPhase: 0 },
    { angle: 2.5, speed: -0.36, rx: 64, ry: 17, size: 0.84, tailPhase: 1.4 },
    { angle: 4.7, speed: 0.54, rx: 46, ry: 12, size: 0.72, tailPhase: 2.8 },
  ];

  // Compact catch badge / bottom notice state
  private banner: BannerState | null = null;
  private bannerTimer = 0;
  private bannerDuration = 3.5;
  private bannerAge = 0;
  private bannerHover = false;
  private bannerRect = { x: 0, y: 0, w: 0, h: 0, closeX: 0, closeY: 0, closeR: 16 };

  // Bottom toolbar DOM refs
  private topDragHandleEl: HTMLSpanElement | null = null;
  private topCastsPillEl: HTMLSpanElement | null = null;
  private topCastsEl: HTMLSpanElement | null = null;
  private topProgEl: HTMLSpanElement | null = null;
  private topLuckyTagEl: HTMLSpanElement | null = null;
  private topBarBtn: HTMLButtonElement | null = null;
  private topWheelBtn: HTMLButtonElement | null = null;
  private topExitBtn: HTMLButtonElement | null = null;
  private topTestBiteBtnEl: HTMLButtonElement | null = null;
  private testPickerBtnEl: HTMLButtonElement | null = null;
  private testPickerMenuEl: HTMLDivElement | null = null;
  private testPickerOpen = false;

  // Pointer drag-to-move tracking (exact 3D parity!)
  private pointerDownPos: { x: number; y: number } | null = null;
  private dragStarted = false;
  private pointerDeferredJig = false;
  private bound = false;
  private crownChoiceLabelEl: HTMLSpanElement | null = null;
  private crownChoiceWearBtnEl: HTMLButtonElement | null = null;
  private crownChoiceSkipBtnEl: HTMLButtonElement | null = null;
  private crownChoiceFirstGoldRod = false;
  private unsubscribeLocale: (() => void) | null = null;

  // Bound event listener references for clean dispose()
  private readonly handlePointerDownBound: (e: PointerEvent) => void;
  private readonly handlePointerMoveBound: (e: PointerEvent) => void;
  private readonly handlePointerLeaveBound: () => void;
  private readonly handlePointerUpBound: (e: PointerEvent) => void;
  private readonly handlePointerCancelBound: () => void;
  private readonly handleWindowBlurBound: () => void;
  private readonly handleWheelBound: (e: WheelEvent) => void;
  private readonly handleKeyDownBound: (e: KeyboardEvent) => void;
  private readonly handleKeyUpBound: (e: KeyboardEvent) => void;

  constructor(
    engine: KuroCatEngine,
    hudCanvas: HTMLCanvasElement,
    topBarEl: HTMLElement,
    crownChoiceEl: HTMLElement,
    initialSnapshot: FishingSnapshot,
    callbacks: DesktopFishingCallbacks,
  ) {
    this.engine = engine;
    this.hudCanvas = hudCanvas;
    this.hudCtx = hudCanvas.getContext('2d')!;
    this.topBarEl = topBarEl;
    this.crownChoiceEl = crownChoiceEl;
    this.callbacks = callbacks;
    this.snap = cloneFishingSnapshot(initialSnapshot);
    this.sfx = new Fishing2DSfx(
      () => this.callbacks.isSoundMuted(),
      () => this.callbacks.getSoundVolume(),
    );

    this.handlePointerDownBound = (e) => this.onPointerDown(e);
    this.handlePointerMoveBound = (e) => this.onPointerMove(e);
    this.handlePointerLeaveBound = () => {
      this.bannerHover = false;
      this.hudCanvas.style.cursor = '';
    };
    this.handlePointerUpBound = (e) => this.onPointerUp(e);
    this.handlePointerCancelBound = () => this.onPointerCancel();
    this.handleWindowBlurBound = () => this.onWindowBlur();
    this.handleWheelBound = (e) => this.onWheel(e);
    this.handleKeyDownBound = (e) => this.onKeyDown(e);
    this.handleKeyUpBound = (e) => this.onKeyUp(e);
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
    this.syncToolbarUI();
  }

  // ===========================================================================
  // PUBLIC API (100% PARITY WITH DesktopFishingController)
  // ===========================================================================

  private hasUnlimitedCasts(): boolean {
    return isFishingUnlimitedCasts(this.snap);
  }

  private getCastsPillTitle(): string {
    const keysPerCast = Math.max(1, this.snap.keysPerCast || KEYS_PER_FISHING_CAST);
    if (FISHING_UNLIMITED_CASTS_TEST) {
      return t('fishing.bar_casts_unlimited_title');
    }
    if (this.snap.ruleMode === 'casual') {
      return t('fishing.bar_casts_casual_title');
    }
    return t('fishing.bar_casts_title', { keys: keysPerCast });
  }

  public isActive(): boolean {
    return this.active;
  }

  public getSnapshot(): FishingSnapshot {
    return cloneFishingSnapshot(this.snap);
  }

  public getVisualHorizontalBounds(): FishingVisualBounds | null {
    if (!this.active) return null;
    const rect = this.hudCanvas.getBoundingClientRect();
    if (rect.width <= 40) return null;
    const pL = this.logicalToCss(this.pondCx - this.pondRx - 16, this.pondCy).x;
    const pR = this.logicalToCss(this.pondCx + this.pondRx + 16, this.pondCy).x;
    const pondFrontX = this.logicalToCss(this.pondCx, this.pondCy + this.pondRy + 7).x;
    const barHalfW = Math.max(100, (this.topBarEl.offsetWidth || 200) * 0.5);
    const left = clamp(Math.min(pL, pR, pondFrontX - barHalfW), 0, rect.width);
    const right = clamp(Math.max(pL, pR, pondFrontX + barHalfW), 0, rect.width);
    if (right <= left + 40) return null;
    return { left, right };
  }

  private isPrivacyActive(): boolean {
    return Boolean(this.engine.privacyMode);
  }

  private isTreatActive(): boolean {
    return Boolean(this.engine.getTreatStatus?.().active);
  }

  private cancelActiveFishingHold(): void {
    this.holding = false;
    this.pointerDownPos = null;
    this.dragStarted = false;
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

  public start(): void {
    if (this.disposed || this.active) return;
    this.active = true;
    this.snap.active = true;
    this.holding = false;
    this.pointerDownPos = null;
    this.dragStarted = false;
    this.pointerDeferredJig = false;
    this.barAppear = 0;
    this.crownChoicePending = false;
    this.dismissBanner();
    this.ripples.length = 0;
    this.particles.length = 0;
    this.floats.length = 0;

    this.mountBottomBar();
    this.mountCrownChoice();
    this.hudCanvas.classList.remove('hidden');
    this.topBarEl.classList.remove('hidden');
    this.crownChoiceEl.classList.add('hidden');
    this.bindInputs();

    const hook: Fishing2DHook = {
      catOffsetY: -42,
      step: (dt) => this.step(dt),
      drawBackground: (rc) => this.drawBackground2D(rc),
      drawHeadOverlay: (rc) => this.drawHeadOverlay2D(rc),
      drawForeground: (rc) => this.drawForeground2D(rc),
    };
    this.engine.setFishing2DHook(hook);

    if (
      !this.isPrivacyActive() &&
      !this.isTreatActive() &&
      this.snap.playMode === 'companion' &&
      (this.hasUnlimitedCasts() || this.snap.fishingCasts > 0)
    ) {
      this.startCast(0.68);
    } else {
      this.phase = 'idle';
      this.phaseTime = 0;
      if (!this.hasUnlimitedCasts() && this.snap.fishingCasts <= 0) {
        this.showNoCastsNotice();
      }
    }
    this.syncToolbarUI();
    this.emitSnapshot();
  }

  public stop(): void {
    if (!this.active) return;
    // Refund an unused in-flight line if user exits before a bite/reel/catch completes (exact 3D parity!)
    if (this.castConsumedOnLine && (this.phase === 'casting' || this.phase === 'waiting')) {
      this.snap.fishingCasts += 1;
    }
    this.castConsumedOnLine = false;
    this.active = false;
    this.snap.active = false;
    this.cancelActiveFishingHold();
    this.crownChoicePending = false;
    this.barAppear = 0;
    this.phase = 'idle';
    this.phaseTime = 0;
    this.dismissBanner();
    this.closeTestPickerMenu();
    this.unbindInputs();
    this.engine.setFishing2DHook(null);

    this.hudCtx.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);
    this.hudCanvas.width = 1;
    this.hudCanvas.height = 1;
    this.hudCanvas.classList.add('hidden');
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
    this.emitSnapshot();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.unsubscribeLocale?.();
    this.unsubscribeLocale = null;
    this.sfx.dispose();
    this.ripples.length = 0;
    this.particles.length = 0;
    this.floats.length = 0;
    this.banner = null;
    this.topBarEl.innerHTML = '';
    this.crownChoiceEl.innerHTML = '';
    this.topDragHandleEl = null;
    this.topCastsPillEl = null;
    this.topCastsEl = null;
    this.topProgEl = null;
    this.topLuckyTagEl = null;
    this.topBarBtn = null;
    this.topWheelBtn = null;
    this.topExitBtn = null;
    this.topTestBiteBtnEl = null;
    this.testPickerBtnEl = null;
    this.testPickerMenuEl = null;
    this.crownChoiceLabelEl = null;
    this.crownChoiceWearBtnEl = null;
    this.crownChoiceSkipBtnEl = null;
    if (sharedSailIconImg) {
      sharedSailIconImg.src = '';
      sharedSailIconImg = null;
    }
  }

  public applySnapshotFromStore(next: FishingSnapshot): void {
    const keepActive = this.active;
    this.snap = cloneFishingSnapshot(next);
    this.snap.active = keepActive;
    this.syncToolbarUI();
  }

  public notifyEarnedCast(gainedCasts = 1): void {
    if (!this.active || gainedCasts <= 0) return;
    this.sfx.playCatch(false);
    this.floats.push({
      x: this.lastCatCenterX,
      y: this.pierY - 12,
      vy: -26,
      text: t('fishing.toast_earned_cast_short', { count: gainedCasts }),
      color: '#d4f044',
      life: 0,
      maxLife: 1.4,
    });
    if (
      this.snap.playMode === 'companion' &&
      this.phase === 'idle' &&
      !this.isPrivacyActive() &&
      !this.isTreatActive() &&
      (this.hasUnlimitedCasts() || this.snap.fishingCasts > 0)
    ) {
      this.startCast(0.66);
    }
    this.syncToolbarUI();
  }

  public setRuleMode(mode: FishingRuleMode): void {
    const next = normalizeFishingRuleMode(mode);
    const nextTyping = next === 'focus';
    if (this.snap.ruleMode === next && this.snap.typingCountEnabled === nextTyping) return;
    this.snap.ruleMode = next;
    this.snap.typingCountEnabled = nextTyping;
    if (this.active) {
      if (this.phase === 'waiting') {
        const luckyMul = this.snap.luckyCastsLeft > 0 ? 0.8 : 1.0;
        if (next === 'focus') {
          const focusTarget = rollFishingWaitDuration('focus', this.snap.luckyCastsLeft);
          if (this.waitDuration > focusTarget) {
            this.waitDuration = Math.max(this.phaseTime + 0.5, focusTarget);
          }
        } else if (this.waitDuration < CASUAL_BITE_WAIT_MIN_S * luckyMul) {
          this.waitDuration = Math.max(
            this.waitDuration,
            rollFishingWaitDuration('casual', this.snap.luckyCastsLeft),
          );
        }
      } else if (
        this.phase === 'idle' &&
        next === 'casual' &&
        this.snap.playMode === 'companion' &&
        !this.isPrivacyActive() &&
        !this.isTreatActive()
      ) {
        this.startCast(0.66);
      } else if (
        this.phase === 'idle' &&
        !this.hasUnlimitedCasts() &&
        this.snap.fishingCasts <= 0
      ) {
        this.showNoCastsNotice();
      }
      this.syncToolbarUI();
    }
    this.emitSnapshot();
  }

  public setReelMode(_mode: FishingReelMode): void {
    // Wheel mode backed up locally and removed for this release — always lock to Float-Bar ('bar').
    this.snap.reelMode = 'bar';
    this.syncToolbarUI();
    this.emitSnapshot();
  }

  public setPlayMode(mode: FishingPlayMode): void {
    const next: FishingPlayMode = mode === 'manual' ? 'manual' : 'companion';
    if (this.snap.playMode === next) return;
    this.snap.playMode = next;
    if (this.active) {
      if (
        next === 'companion' &&
        this.phase === 'idle' &&
        !this.isPrivacyActive() &&
        !this.isTreatActive() &&
        (this.hasUnlimitedCasts() || this.snap.fishingCasts > 0)
      ) {
        this.startCast(0.66);
      } else if (next === 'manual' && (this.phase === 'waiting' || this.phase === 'casting')) {
        if (this.castConsumedOnLine) {
          this.snap.fishingCasts += 1;
          this.castConsumedOnLine = false;
        }
        this.phase = 'idle';
        this.phaseTime = 0;
      }
      this.syncToolbarUI();
    }
    this.emitSnapshot();
  }

  public setSceneId(sceneId: FishingSceneId): void {
    const next = normalizeFishingSceneId(sceneId);
    if (this.snap.sceneId === next) return;
    this.snap.sceneId = next;
    if (this.active) {
      const bt = this.getBobberTarget();
      if (this.phase === 'waiting' || this.phase === 'bite') {
        this.bobberX = bt.x;
        this.bobberY = bt.y;
      }
      this.spawnRipple(this.pondCx, this.pondCy, 44);
    }
    this.emitSnapshot();
  }

  public setTypingCountEnabled(enabled: boolean): void {
    this.setRuleMode(enabled ? 'focus' : 'casual');
  }

  public exchangeTreat(flavor: FishingTreatFlavor): boolean {
    const flv = normalizeFishingTreatFlavor(flavor);
    if (this.snap.ingredients[flv] < 1) return false;
    this.snap.ingredients[flv] -= 1;
    this.snap.treatBag[flv] += 1;
    this.emitSnapshot();
    return true;
  }

  public feedTreat(flavor: FishingTreatFlavor): boolean {
    if (isNonCatBreedId(this.engine.catBreed)) return false;
    const flv = normalizeFishingTreatFlavor(flavor);
    if (this.isPrivacyActive()) return false;
    if (!hasFishingTreatStock(this.snap, flv)) {
      return false;
    }
    // Defer stock deduction until feeding actually completes in the host callback (#239).
    this.callbacks.onStartTreatFeeding(flv);
    return true;
  }

  public onTreatFeedingFinished(completed: boolean): void {
    if (completed) {
      this.snap.luckyCastsLeft = 3;
      this.sfx.playCatch(true);
      if (this.active) {
        this.spawnCelebration(this.lastCatCenterX, this.lastHeadWorldY - 12, true);
        this.floats.push({
          x: this.lastCatCenterX,
          y: this.lastHeadWorldY - 24,
          vy: -22,
          text: t('fishing.toast_lucky_buff', { count: this.snap.luckyCastsLeft }),
          color: '#ffd43b',
          life: 0,
          maxLife: 2.0,
        });
      }
      this.emitSnapshot();
    }
    if (this.active) {
      this.syncToolbarUI();
      if (
        this.snap.playMode === 'companion' &&
        !this.isPrivacyActive() &&
        !this.isTreatActive() &&
        (this.hasUnlimitedCasts() || this.snap.fishingCasts > 0) &&
        this.phase === 'idle'
      ) {
        this.startCast(0.66);
      }
    }
  }

  public setWearCrown(wear: boolean): void {
    if (!this.snap.crownUnlocked) return;
    const next = Boolean(wear);
    if (this.snap.wearCrown === next && !this.crownChoicePending) return;
    this.snap.wearCrown = next;
    this.crownChoicePending = false;
    this.crownChoiceEl.classList.add('hidden');
    if (next && this.active) {
      this.spawnCelebration(this.lastCatCenterX, this.lastHeadWorldY - 12, true);
      this.sfx.playCatch(true);
    }
    this.callbacks.onWearCrownChange(next);
    this.emitSnapshot();
  }

  public setUseGoldRod(use: boolean): void {
    if (!this.snap.goldRodUnlocked) return;
    const next = Boolean(use);
    if (this.snap.useGoldRod === next) return;
    this.snap.useGoldRod = next;
    if (this.active) {
      this.floats.push({
        x: this.lastCatCenterX,
        y: this.lastHeadWorldY - 22,
        vy: -22,
        text: next ? t('fishing.toast_gold_rod_on') : t('fishing.toast_gold_rod_off'),
        color: next ? '#ffd43b' : '#cbd5e1',
        life: 0,
        maxLife: 1.5,
      });
    }
    this.emitSnapshot();
  }

  public triggerBite(forcedId?: FishingCatchId): void {
    if (!this.active || this.isPrivacyActive() || this.isTreatActive()) return;
    this.forcedFishId = forcedId ?? null;
    if (this.phase === 'idle' || this.phase === 'caught' || this.phase === 'escaped') {
      this.castPower = 0.84;
    }
    this.startBiteNow();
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
        this.setWearCrown(typeof cmd.wear === 'boolean' ? cmd.wear : !this.snap.wearCrown);
        break;
      case 'toggle-gold-rod':
        this.setUseGoldRod(typeof cmd.use === 'boolean' ? cmd.use : !this.snap.useGoldRod);
        break;
      case 'summon-test':
        this.triggerBite(cmd.catchId);
        break;
    }
  }

  // ===========================================================================
  // INTERNAL GAMEPLAY LOOP
  // ===========================================================================

  private emitSnapshot(): void {
    this.callbacks.onSnapshotChange(cloneFishingSnapshot(this.snap));
  }

  private pickFish(): FishSpec {
    if (this.forcedFishId) {
      const found = FISH_CATALOG.find((x) => x.id === this.forcedFishId);
      this.forcedFishId = null;
      if (found) return found;
    }
    if (FISHING_TEST_PICKER_ENABLED && this.testTargetFishId) {
      const locked = FISH_CATALOG.find((x) => x.id === this.testTargetFishId);
      if (locked) return locked;
    }
    const lucky = this.snap.luckyCastsLeft > 0;
    let r = Math.random();
    for (const f of FISH_CATALOG) {
      r -= lucky ? f.luckyChance : f.chance;
      if (r <= 0) return f;
    }
    return FISH_CATALOG[0];
  }

  private getBobberTarget(): { x: number; y: number } {
    return {
      x: this.pondCx - 16 + this.castPower * 72,
      y: this.pondCy - 14 + this.castPower * 28,
    };
  }

  private spawnRipple(x: number, y: number, maxR = 42): void {
    this.ripples.push({ x, y, r: 6, maxR, alpha: 0.92 });
    if (this.ripples.length > 8) this.ripples.shift();
  }

  private spawnSplash(x: number, y: number, count = 10, color = '#d9f5ff'): void {
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * (0.15 + Math.random() * 0.7);
      const spd = 48 + Math.random() * 78;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 2.2 + Math.random() * 2.4,
        color,
        life: 0,
        maxLife: 0.42 + Math.random() * 0.3,
        gravity: 240,
        kind: 'drop',
        rot: 0,
        vrot: 0,
      });
    }
  }

  private spawnCelebration(x: number, y: number, gold: boolean): void {
    const palette = gold
      ? ['#ffd43b', '#fef08a', '#f59e0b', '#ffffff']
      : ['#d4f044', '#60a5fa', '#fb7185', '#fde047'];
    for (let i = 0; i < (gold ? 26 : 16); i++) {
      const ang = -Math.PI * (0.05 + Math.random() * 0.9);
      const spd = 65 + Math.random() * 115;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 3.2 + Math.random() * 2.8,
        color: palette[i % palette.length],
        life: 0,
        maxLife: 0.8 + Math.random() * 0.5,
        gravity: 160,
        kind: i % 2 === 0 ? 'star' : 'confetti',
        rot: Math.random() * Math.PI,
        vrot: (Math.random() - 0.5) * 10,
      });
    }
  }

  private showNoCastsNotice(): void {
    const keysPerCast = Math.max(1, this.snap.keysPerCast || KEYS_PER_FISHING_CAST);
    const rem = Math.max(1, keysPerCast - this.snap.typingProgress);
    const noticeText = this.snap.typingCountEnabled
      ? t('fishing.notice_no_casts_typing', { rem })
      : t('fishing.notice_no_casts_hint', { keys: keysPerCast });
    this.showBanner({ noticeText }, 3.2);
  }

  private startCast(power: number): void {
    const unlimited = this.hasUnlimitedCasts();
    if (!unlimited && this.snap.fishingCasts <= 0) {
      this.phase = 'idle';
      this.phaseTime = 0;
      this.castConsumedOnLine = false;
      this.showNoCastsNotice();
      this.sfx.playEscape();
      this.syncToolbarUI();
      return;
    }
    if (!unlimited) {
      this.snap.fishingCasts -= 1;
      this.castConsumedOnLine = true;
    } else {
      this.castConsumedOnLine = false;
    }
    this.castPower = clamp(power, 0.25, 1);
    this.phase = 'casting';
    this.phaseTime = 0;
    this.castProgress = 0;
    this.crownChoicePending = false;
    this.crownChoiceEl.classList.add('hidden');
    this.sfx.playCast();
    this.syncToolbarUI();
    this.emitSnapshot();
  }

  private enterWaiting(): void {
    this.phase = 'waiting';
    this.phaseTime = 0;
    this.waitDuration = rollFishingWaitDuration(this.snap.ruleMode, this.snap.luckyCastsLeft);
    this.jigCooldown = 0;
    this.jigReduceCount = 0;
    const bt = this.getBobberTarget();
    this.spawnRipple(bt.x, bt.y, 46);
    this.spawnSplash(bt.x, bt.y, 9);
    this.sfx.playPlop();
  }

  private startBiteNow(): void {
    this.currentFish = this.pickFish();
    const isCrown = this.currentFish.id === 'crown';
    this.castConsumedOnLine = false;
    this.phase = 'bite';
    this.phaseTime = 0;
    this.biteWindow = isCrown ? 4.5 : this.snap.playMode === 'companion' ? 3.2 : 2.3;
    const bt = this.getBobberTarget();
    this.spawnRipple(bt.x, bt.y, 58);
    this.spawnSplash(bt.x, bt.y, isCrown ? 18 : 12, isCrown ? '#fde047' : '#e0f7ff');
    this.sfx.playBite(isCrown);
  }

  private isGoldRodActive(): boolean {
    return this.snap.goldRodUnlocked && this.snap.useGoldRod;
  }

  private getActiveBarHeight(): number {
    return this.isGoldRodActive() ? GOLD_BAR_HEIGHT : BAR_HEIGHT;
  }

  private startPlayerReeling(): void {
    this.dismissBanner();
    const fish = this.currentFish;
    const isCrown = fish.id === 'crown';
    const barH = this.getActiveBarHeight();
    this.phase = 'reeling';
    this.phaseTime = 0;
    this.fishPos = isCrown ? 0.24 : 0.36;
    this.barPos = clamp(this.fishPos - barH * 0.5, 0.04, 1 - barH);
    this.barVel = 0;
    this.fishVel = 0;
    this.fishTarget = isCrown ? 0.30 : 0.44;
    this.fishRetargetTimer = 0.68;
    this.catchProgress = this.snap.reelMode === 'wheel' ? 0.14 : 0.26;
    this.isPerfect = true;
    this.perfectGrace = 0.65;
    this.onFish = true;

    this.wheelTension = 0.16;
    this.wheelOverloadTimer = 0;
    this.wheelFishState = 'calm';
    this.wheelStateTimer = isCrown ? 1.65 : 1.95;
    this.wheelNotchAccum = 0;
    this.wheelScrollCooldown = 0;
    this.wheelWarnCooldown = 0;

    const bt = this.getBobberTarget();
    this.spawnSplash(bt.x, bt.y, 12);
    this.spawnRipple(bt.x, bt.y, 50);
  }

  private startAutoReel(): void {
    this.phase = 'auto_reeling';
    this.phaseTime = 0;
    const bt = this.getBobberTarget();
    this.spawnSplash(bt.x, bt.y, 10);
  }

  private triggerBobberJig(): void {
    if (this.phase !== 'waiting' || this.jigCooldown > 0) return;
    this.jigCooldown = 0.72;
    const bt = this.getBobberTarget();
    this.spawnRipple(bt.x, bt.y, 44);
    this.spawnSplash(bt.x, bt.y, 5);
    this.sfx.playPlop();
    if (this.jigReduceCount < 3) {
      this.jigReduceCount += 1;
      const rem = this.waitDuration - this.phaseTime;
      if (rem > 1.8) {
        this.waitDuration -= 1.3;
        this.floats.push({
          x: bt.x,
          y: bt.y - 16,
          vy: -24,
          text: t('fishing.toast_jig', { cur: this.jigReduceCount, max: 3 }),
          color: '#7dd3fc',
          life: 0,
          maxLife: 0.9,
        });
      }
    }
  }

  private triggerWheelNotch(): void {
    this.sfx.unlock();
    if (this.phase === 'waiting') {
      this.reelSpinVel = Math.min(28, this.reelSpinVel + 9);
      this.sfx.playRatchetClick(0.15, 0.1, false);
      this.triggerBobberJig();
      return;
    }
    if (this.phase === 'bite') {
      this.startPlayerReeling();
      return;
    }
    if (this.phase !== 'reeling' || this.snap.reelMode !== 'wheel') return;

    const diff = this.currentFish.difficulty / 100;
    const isRush = this.wheelFishState === 'rush';
    const isWarn = this.wheelFishState === 'warning';
    this.reelSpinVel = Math.min(36, this.reelSpinVel + (isRush ? 15 : 12));

    if (isRush) {
      this.wheelTension = Math.min(1, this.wheelTension + 0.16 + diff * 0.06);
      this.catchProgress = Math.min(1, this.catchProgress + 0.014);
      this.isPerfect = false;
      this.sfx.playRatchetClick(this.catchProgress, this.wheelTension, true);
      if (this.wheelTension > 0.72) this.sfx.playDragSlip();
    } else if (isWarn) {
      this.wheelTension = Math.min(1, this.wheelTension + 0.085 + diff * 0.032);
      this.catchProgress = Math.min(1, this.catchProgress + (0.044 - diff * 0.011));
      this.sfx.playRatchetClick(this.catchProgress, this.wheelTension, this.wheelTension > 0.76);
    } else {
      this.wheelTension = Math.min(1, this.wheelTension + 0.034 + diff * 0.016);
      this.catchProgress = Math.min(1, this.catchProgress + (0.066 - diff * 0.017));
      this.sfx.playRatchetClick(this.catchProgress, this.wheelTension, false);
    }

    const bt = this.getBobberTarget();
    this.spawnRipple(bt.x, bt.y, isRush ? 50 : 34);
    if (this.catchProgress >= 1) this.finishCatch(false);
  }

  private finishCatch(isAuto: boolean): void {
    const fish = this.currentFish;
    const isCrown = fish.id === 'crown';
    const isNew = this.snap.dexCounts[fish.id] === 0;
    const perfect = !isAuto && this.isPerfect;

    this.snap.dexCounts[fish.id] += 1;
    this.snap.caughtCount += 1;
    if (perfect) this.snap.perfectCount += 1;
    let ingredientCount = 0;
    if (fish.treatFlavor) {
      // Directly auto-craft caught fish into ready-to-feed cat treats (perfect max cast awards +2, matching 3D!)
      ingredientCount = perfect && this.castPower >= 0.92 ? 2 : 1;
      this.snap.treatBag[fish.treatFlavor] += ingredientCount;
    }
    if (this.snap.luckyCastsLeft > 0) {
      this.snap.luckyCastsLeft = Math.max(0, this.snap.luckyCastsLeft - 1);
    }
    const firstGoldRod = isCrown && !this.snap.goldRodUnlocked;
    if (isCrown) {
      this.snap.crownUnlocked = true;
      this.snap.goldRodUnlocked = true;
      this.snap.useGoldRod = true;
      this.snap.fishingCasts += CROWN_BONUS_CASTS;
      this.crownChoiceFirstGoldRod = firstGoldRod;
      if (this.crownChoiceLabelEl) {
        this.crownChoiceLabelEl.textContent = firstGoldRod
          ? t('fishing.crown_choice_first', { casts: CROWN_BONUS_CASTS })
          : t('fishing.crown_choice_repeat', { casts: CROWN_BONUS_CASTS });
      }
      this.lastDockKey = '';
    }

    this.phase = 'caught';
    this.phaseTime = 0;
    this.resultTimer = isCrown ? 6.2 : 3.2;
    this.holding = false;
    this.barAppear = 0;
    this.bucketBounce = 1.0;
    this.lastResult = { fish, isPerfect: perfect, isNew };

    // Clear stale floating text immediately (exact 3D polish!)
    this.floats.length = 0;
    if (isCrown) {
      this.floats.push({
        x: this.lastCatCenterX,
        y: this.lastHeadWorldY - 26,
        vy: -20,
        text: firstGoldRod
          ? t('fishing.toast_crown_first', { casts: CROWN_BONUS_CASTS })
          : t('fishing.toast_crown_repeat', { casts: CROWN_BONUS_CASTS }),
        color: '#ffd43b',
        life: 0,
        maxLife: 2.6,
      });
    }

    const quality = isCrown
      ? { badge: t('fishing.quality_legend'), color: '#ffd43b' }
      : perfect
        ? { badge: t('fishing.quality_gold'), color: '#fbbf24' }
        : { badge: t('fishing.quality_fresh'), color: '#cbd5e1' };

    this.showBanner({ fish, isPerfect: perfect, isNew, ingredientCount, quality }, isCrown ? 4.5 : 3.5);

    if (isCrown) {
      this.crownChoicePending = true;
      this.crownChoiceEl.classList.remove('hidden');
    } else {
      this.crownChoicePending = false;
      this.crownChoiceEl.classList.add('hidden');
    }

    this.spawnCelebration(this.lastCatCenterX + 4, this.pierY - 72, isCrown || perfect);
    this.sfx.playCatch(isCrown);
    this.syncToolbarUI();
    this.emitSnapshot();
  }

  private finishEscape(reason: string): void {
    this.phase = 'escaped';
    this.phaseTime = 0;
    this.resultTimer = 1.9;
    this.holding = false;
    this.barAppear = 0;
    this.floats.length = 0;
    this.showBanner({ noticeText: reason }, 2.2);
    this.sfx.playEscape();
  }

  private showBanner(b: BannerState, duration: number): void {
    this.banner = b;
    this.bannerDuration = duration;
    this.bannerTimer = duration;
    this.bannerAge = 0;
    this.bannerHover = false;
  }

  private dismissBanner(): void {
    this.banner = null;
    this.bannerTimer = 0;
    this.bannerHover = false;
    this.hudCanvas.style.cursor = '';
  }

  // ===========================================================================
  // STEP LOOP (DRIVES PHYSICS + REAL 2D CAT / DAFEIUY POSE)
  // ===========================================================================

  private step(dt: number): Fishing2DPose {
    const safeDt = clamp(dt, 0.001, 0.05);
    this.waterPhase = (this.waterPhase + safeDt * 2.1) % (Math.PI * 200);
    this.bobberPhase =
      (this.bobberPhase + safeDt * (this.phase === 'bite' ? 16 : 3.2)) % (Math.PI * 200);
    this.strugglePhase = (this.strugglePhase + safeDt * 18) % (Math.PI * 200);
    this.crownPhase = (this.crownPhase + safeDt * 2.2) % (Math.PI * 200);
    this.bucketBounce *= Math.exp(-7 * safeDt);

    for (const s of this.fishShadows) {
      s.angle = (s.angle + s.speed * safeDt) % (Math.PI * 2);
      s.tailPhase = (s.tailPhase + safeDt * 7.5) % (Math.PI * 200);
    }

    // Privacy Mode OR Treat Feeding: pause fishing FSM cleanly, hide crown choice & clear HUD canvas
    // so no stale reeling bar / bite ring / badge ever freezes over the privacy-mode cat/DaFeiYu!
    if (this.isPrivacyActive() || this.isTreatActive()) {
      this.cancelActiveFishingHold();
      this.barAppear = 0;
      this.crownChoiceEl.classList.add('hidden');
      this.hudCtx.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);
      return {
        headTilt: 0,
        eyeLookX: 0,
        eyeLookY: 0,
        faceTurnX: 0,
        happy: false,
        curious: 0,
        cross: 0,
        hopY: 0,
        tailBoost: 0,
      };
    }

    this.crownChoiceEl.classList.toggle('hidden', !this.crownChoicePending);
    this.phaseTime += safeDt;

    if (this.phase === 'auto_reeling') this.reelSpinVel = Math.max(this.reelSpinVel, 18);
    else if (this.phase === 'bite') this.reelSpinVel = Math.max(this.reelSpinVel, 9);
    else if (this.phase === 'reeling') {
      if (this.snap.reelMode === 'bar') this.reelSpinVel = Math.max(this.reelSpinVel, this.onFish ? 18 : 8);
      else if (this.wheelFishState !== 'rush') this.reelSpinVel = Math.max(this.reelSpinVel, 5.5);
    }
    this.reelSpinPhase = (this.reelSpinPhase + this.reelSpinVel * safeDt) % (Math.PI * 200);
    this.reelSpinVel *= Math.exp(-5.4 * safeDt);

    if (this.banner && this.bannerTimer > 0) {
      this.bannerAge += safeDt;
      if (!this.bannerHover) {
        this.bannerTimer = Math.max(0, this.bannerTimer - safeDt);
        if (this.bannerTimer <= 0) this.dismissBanner();
      }
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += safeDt * 42;
      rp.alpha = Math.max(0, 1 - rp.r / rp.maxR);
      if (rp.r >= rp.maxR) this.ripples.splice(i, 1);
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life += safeDt;
      pt.vy += pt.gravity * safeDt;
      pt.x += pt.vx * safeDt;
      pt.y += pt.vy * safeDt;
      pt.rot += pt.vrot * safeDt;
      if (pt.life >= pt.maxLife) this.particles.splice(i, 1);
    }
    for (let i = this.floats.length - 1; i >= 0; i--) {
      const fl = this.floats[i];
      fl.life += safeDt;
      fl.y += fl.vy * safeDt;
      if (fl.life >= fl.maxLife) this.floats.splice(i, 1);
    }

    let targetBend = 0.1;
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
      targetBend = -0.35 - this.chargePower * 0.4;
    } else if (this.phase === 'casting') {
      this.castProgress += safeDt * 2.5;
      targetBend = Math.sin(clamp(this.castProgress, 0, 1) * Math.PI) * 0.55;
      if (this.castProgress >= 1) this.enterWaiting();
    } else if (this.phase === 'waiting') {
      this.jigCooldown = Math.max(0, this.jigCooldown - safeDt);
      targetBend = 0.1 + Math.sin(this.bobberPhase) * 0.02;
      if (this.phaseTime >= this.waitDuration) this.startBiteNow();
    } else if (this.phase === 'bite') {
      targetBend = 0.45 + Math.sin(this.strugglePhase) * 0.1;
      if (this.phaseTime >= this.biteWindow) {
        if (this.snap.playMode === 'companion') this.startAutoReel();
        else this.finishEscape(t('fishing.escape_missed_bite'));
      }
    } else if (this.phase === 'reeling') {
      this.stepReeling(safeDt);
      targetBend = this.onFish
        ? 0.72 + Math.sin(this.strugglePhase) * 0.12
        : 0.96 + Math.sin(this.strugglePhase * 1.4) * 0.15;
    } else if (this.phase === 'auto_reeling') {
      targetBend = 0.65 + Math.sin(this.strugglePhase) * 0.1;
      if (Math.random() < safeDt * 7) {
        const bt = this.getBobberTarget();
        this.spawnSplash(bt.x, bt.y, 2);
        this.spawnRipple(bt.x, bt.y, 34);
      }
      if (this.phaseTime >= 1.25) this.finishCatch(true);
    } else if (this.phase === 'caught' || this.phase === 'escaped') {
      targetBend = -0.1;
      this.resultTimer -= safeDt;
      if (this.resultTimer <= 0) {
        if (this.snap.playMode === 'companion' && (this.hasUnlimitedCasts() || this.snap.fishingCasts > 0)) {
          this.startCast(0.5 + Math.random() * 0.4);
        } else {
          this.phase = 'idle';
          this.phaseTime = 0;
          if (this.snap.playMode === 'companion' && !this.hasUnlimitedCasts() && this.snap.fishingCasts <= 0) {
            this.showNoCastsNotice();
          }
        }
      }
    } else if (this.phase === 'idle') {
      if (this.snap.playMode === 'companion' && (this.hasUnlimitedCasts() || this.snap.fishingCasts > 0) && this.phaseTime >= 1.0) {
        this.startCast(0.55 + Math.random() * 0.35);
      }
    }

    this.rodBend += (targetBend - this.rodBend) * (1 - Math.exp(-11 * safeDt));
    if (this.phase === 'reeling') {
      this.barAppear += (1 - this.barAppear) * (1 - Math.exp(-26 * safeDt));
    } else {
      this.barAppear = 0;
    }

    const bt = this.getBobberTarget();
    const castStartX = this.lastCatCenterX + 82;
    const castStartY = this.pierY - 55;
    if (this.phase === 'casting') {
      const u = clamp(this.castProgress, 0, 1);
      this.bobberX = castStartX + (bt.x - castStartX) * u;
      this.bobberY = castStartY + (bt.y - castStartY) * u - Math.sin(u * Math.PI) * 78;
    } else if (this.phase === 'waiting') {
      this.bobberX = bt.x;
      this.bobberY = bt.y + Math.sin(this.bobberPhase) * 2.8;
    } else if (this.phase === 'bite') {
      this.bobberX = bt.x + Math.sin(this.bobberPhase) * 3.5;
      this.bobberY = bt.y + 6 + Math.sin(this.bobberPhase * 1.3) * 3.5;
    } else if (this.phase === 'reeling' || this.phase === 'auto_reeling') {
      this.bobberX = bt.x + Math.sin(this.strugglePhase * 0.8) * 18;
      this.bobberY = bt.y + 4 + Math.cos(this.strugglePhase * 0.6) * 8;
    } else {
      this.bobberX = bt.x;
      this.bobberY = bt.y;
    }

    this.renderHud();

    return {
      headTilt:
        this.phase === 'reeling'
          ? (this.onFish ? -0.09 : 0.11) + Math.sin(this.strugglePhase * 0.8) * 0.03
          : this.phase === 'caught'
            ? 0.04
            : this.phase === 'charging'
              ? -0.11 * this.chargePower
              : 0.03,
      eyeLookX: clamp((this.bobberX - this.lastCatCenterX) / 140, -0.75, 0.75),
      eyeLookY: this.phase === 'caught' ? -0.1 : 0.55,
      faceTurnX: clamp((this.bobberX - this.lastCatCenterX) / 30, -4, 5),
      happy: this.phase === 'caught',
      curious: this.phase === 'bite' ? 1.0 : this.phase === 'casting' ? 0.5 : 0.0,
      cross:
        this.phase === 'escaped'
          ? 0.85
          : this.phase === 'reeling'
            ? this.onFish
              ? 0.25
              : 0.55
            : 0,
      hopY: 0,
      tailBoost: this.phase === 'bite' ? 5.5 : this.phase === 'reeling' ? 3.5 : 0,
    };
  }

  private stepReeling(dt: number): void {
    const fish = this.currentFish;
    const diff = fish.difficulty / 100;
    const isCrown = fish.id === 'crown';

    if (this.snap.reelMode === 'wheel') {
      this.wheelScrollCooldown = Math.max(0, this.wheelScrollCooldown - dt);
      this.wheelWarnCooldown = Math.max(0, this.wheelWarnCooldown - dt);
      this.wheelStateTimer -= dt;
      if (this.wheelStateTimer <= 0) {
        if (this.wheelFishState === 'calm') {
          this.wheelFishState = 'warning';
          this.wheelStateTimer = 0.70 - diff * 0.14;
          if (this.wheelWarnCooldown <= 0) {
            this.sfx.playTensionWarn();
            this.wheelWarnCooldown = 0.45;
          }
        } else if (this.wheelFishState === 'warning') {
          this.wheelFishState = 'rush';
          this.wheelStateTimer = 1.05 + diff * 0.75;
          this.sfx.playDragSlip();
        } else {
          this.wheelFishState = 'calm';
          this.wheelStateTimer = Math.max(1.25, 2.35 - diff * 0.88);
        }
      }

      if (this.wheelFishState === 'rush') {
        this.wheelTension = Math.max(0.28, this.wheelTension - 0.34 * dt);
        this.catchProgress = Math.max(0, this.catchProgress - (0.048 + diff * 0.036) * dt);
      } else {
        this.wheelTension = Math.max(0.06, this.wheelTension - 0.54 * dt);
        this.catchProgress = Math.max(0, this.catchProgress - (0.015 + diff * 0.011) * dt);
      }

      if (this.wheelTension >= 0.90) {
        this.wheelOverloadTimer += dt;
        if (this.wheelOverloadTimer >= (isCrown ? 0.88 : 0.72)) {
          this.finishEscape(t('fishing.escape_line_snap'));
          return;
        }
      } else {
        this.wheelOverloadTimer = Math.max(0, this.wheelOverloadTimer - dt * 1.4);
      }

      if (this.catchProgress <= 0) {
        this.finishEscape(t('fishing.escape_too_slow'));
        return;
      }
      this.onFish = this.wheelFishState !== 'rush' && this.wheelTension < 0.85;
      if (Math.random() < dt * (this.wheelFishState === 'rush' ? 12 : 4)) {
        this.spawnSplash(this.bobberX, this.bobberY, 2);
      }
      return;
    }

    // Float-bar physics & Fish AI (100% exact parity with 3D fishingDesktop.ts)
    const barH = this.getActiveBarHeight();
    this.barVel += (this.holding ? BAR_THRUST : BAR_GRAVITY) * dt;
    this.barVel *= Math.exp(-BAR_DAMPING * dt);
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
    } else if (this.fishPos > 0.95) {
      this.fishPos = 0.95;
      this.fishVel = -Math.abs(this.fishVel) * 0.22;
    }

    const margin = 0.028;
    const onFish = this.fishPos >= this.barPos - margin && this.fishPos <= this.barPos + barH + margin;
    this.onFish = onFish;
    this.perfectGrace = Math.max(0, this.perfectGrace - dt);
    const diffFactor = 1 - diff * 0.22;
    if (onFish) {
      this.catchProgress = Math.min(1, this.catchProgress + 0.215 * diffFactor * dt);
    } else {
      if (this.perfectGrace <= 0) this.isPerfect = false;
      const drainRate = isCrown ? 0.15 : 0.135 + diff * 0.055;
      this.catchProgress = Math.max(0, this.catchProgress - drainRate * dt);
    }

    if (Math.random() < dt * (onFish ? 5 : 9)) {
      this.spawnSplash(this.bobberX, this.bobberY, 2);
    }
    if (this.catchProgress >= 1) this.finishCatch(false);
    else if (this.catchProgress <= 0) this.finishEscape(t('fishing.escape_banner'));
  }

  // ===========================================================================
  // 2D SCENE RENDER LAYERS (WORKS IDENTICALLY FOR 2D CATS & 2D DAFEIUY!)
  // ===========================================================================

  private drawBackground2D(rc: Fishing2DRenderContext): void {
    const c = rc.ctx;
    const baseOffsetY = rc.isDaFeiYu ? 0 : -42;
    this.lastCatCenterX = rc.catCenterX;
    this.lastHeadWorldY = rc.headY + baseOffsetY;

    // Anchor sailboat & ocean cleanly to a rock-steady vertical baseline (never wobbling with transient pose shifts!)
    const pierSurfaceY = rc.catBaseY + baseOffsetY;
    this.pierY = pierSurfaceY - 16;
    this.pondCx = rc.catCenterX + 12;
    this.pondCy = Math.min(rc.logicalH - 84, this.pierY + 104);

    const waterCx = this.pondCx;
    const waterCy = this.pondCy;
    const waterRx = this.pondRx;
    const waterRy = this.pondRy;

    // 1) Realistic Deep-Sapphire Sunlit Ocean dissolving naturally into the desktop
    c.save();
    const seaRx = this.pondRx + 38;
    const seaRy = this.pondRy + 24;
    c.save();
    c.translate(waterCx, waterCy - 6);
    c.scale(1, seaRy / seaRx);
    const openGrad = c.createRadialGradient(-20, -28, 12, 0, 0, seaRx);
    openGrad.addColorStop(0, 'rgba(14, 88, 152, 0.95)');
    openGrad.addColorStop(0.36, 'rgba(7, 52, 112, 0.94)');
    openGrad.addColorStop(0.68, 'rgba(3, 24, 68, 0.84)');
    openGrad.addColorStop(0.86, 'rgba(2, 14, 42, 0.36)');
    openGrad.addColorStop(1, 'rgba(2, 14, 42, 0)');
    c.fillStyle = openGrad;
    c.beginPath();
    c.arc(0, 0, seaRx, 0, Math.PI * 2);
    c.fill();
    c.restore();

    // Natural layered sunlit wave troughs & crisp delicate sunlight glint shimmers across the deep water
    c.save();
    c.lineCap = 'round';
    for (let i = 0; i < 9; i++) {
      const row = i % 3;
      const drift = Math.sin(this.waterPhase * (0.9 + row * 0.22) + i * 1.7) * 9;
      const wx = waterCx - 98 + i * 25 + drift;
      const wy = waterCy - 18 + row * 19 + Math.cos(this.waterPhase * 0.8 + i) * 2.5;
      const halfLen = 11 + (i % 3) * 5;
      c.strokeStyle = 'rgba(3, 20, 54, 0.34)';
      c.lineWidth = 2.0;
      c.beginPath();
      c.moveTo(wx - halfLen, wy + 2.2);
      c.quadraticCurveTo(wx, wy - 1.2, wx + halfLen, wy + 2.2);
      c.stroke();
      const shimmer = 0.22 + 0.26 * Math.pow(0.5 + 0.5 * Math.sin(this.waterPhase * 2.1 + i * 2.3), 2);
      c.strokeStyle = `rgba(196, 242, 255, ${shimmer.toFixed(2)})`;
      c.lineWidth = 1.3;
      c.beginPath();
      c.moveTo(wx - halfLen * 0.72, wy);
      c.quadraticCurveTo(wx, wy - 2.4, wx + halfLen * 0.72, wy);
      c.stroke();
    }
    c.restore();

    // Clipped ocean interior: deep-sea manta shadow, caustics, fish shadows & ripples
    c.save();
    c.beginPath();
    c.ellipse(waterCx, waterCy - 4, waterRx + 22, waterRy + 12, 0, 0, Math.PI * 2);
    c.clip();

    // Majestic gliding deep-sea Manta Ray silhouette swimming smoothly under the sapphire waves!
    const mAng = (this.waterPhase * 0.16) % (Math.PI * 2);
    const mx = waterCx + Math.cos(mAng) * 84;
    const my = waterCy + 4 + Math.sin(mAng) * 26;
    const mdx = -Math.sin(mAng) * 84;
    const mdy = Math.cos(mAng) * 26;
    const mHeading = Math.atan2(mdy, mdx);
    const wingFlap = Math.sin(this.waterPhase * 2.2) * 2.6;
    c.save();
    c.translate(mx, my);
    c.rotate(mHeading);
    c.fillStyle = 'rgba(4, 18, 48, 0.34)';
    c.beginPath();
    c.moveTo(18, 0);
    c.quadraticCurveTo(4, -22 + wingFlap, -10, -24 + wingFlap);
    c.quadraticCurveTo(-12, -8, -14, 0);
    c.quadraticCurveTo(-12, 8, -10, 24 - wingFlap);
    c.quadraticCurveTo(4, 22 - wingFlap, 18, 0);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(4, 18, 48, 0.32)';
    c.lineWidth = 1.8;
    c.beginPath();
    c.moveTo(-12, 0);
    c.quadraticCurveTo(-24, Math.sin(this.waterPhase * 2.5) * 4, -36, 0);
    c.stroke();
    c.restore();

    c.fillStyle = 'rgba(148, 214, 255, 0.14)';
    const causticSpan = 90;
    for (let i = 0; i < 6; i++) {
      const cx =
        waterCx - causticSpan + i * (causticSpan * 0.42) + Math.sin(this.waterPhase * 0.9 + i * 1.4) * 7;
      const cy = waterCy - 10 + ((i % 3) - 1) * 16 + Math.cos(this.waterPhase * 0.7 + i) * 4;
      c.beginPath();
      c.ellipse(cx, cy, 18 + (i % 2) * 7, 5.5 + (i % 3) * 1.6, 0.1, 0, Math.PI * 2);
      c.fill();
    }

    const fishOrbitScale = 1.14;
    for (const s of this.fishShadows) {
      const fx = waterCx + Math.cos(s.angle) * s.rx * fishOrbitScale;
      const fy = waterCy + Math.sin(s.angle) * s.ry * fishOrbitScale;
      const dx = -Math.sin(s.angle) * s.rx * fishOrbitScale * Math.sign(s.speed);
      const dy = Math.cos(s.angle) * s.ry * fishOrbitScale * Math.sign(s.speed);
      const heading = Math.atan2(dy, dx);
      c.save();
      c.translate(fx, fy);
      c.rotate(heading);
      const fSc = s.size * 1.15;
      c.scale(fSc, fSc);
      c.fillStyle = 'rgba(4, 22, 56, 0.34)';
      c.beginPath();
      c.ellipse(0, 0, 12, 4.6, 0, 0, Math.PI * 2);
      c.fill();
      const tw = Math.sin(s.tailPhase) * 4;
      c.beginPath();
      c.moveTo(-10, 0);
      c.lineTo(-19, -5 + tw);
      c.lineTo(-19, 5 + tw);
      c.closePath();
      c.fill();
      c.restore();
    }

    for (const rp of this.ripples) {
      c.strokeStyle = `rgba(235, 252, 255, ${(rp.alpha * 0.92).toFixed(2)})`;
      c.lineWidth = 2.0;
      c.beginPath();
      c.ellipse(rp.x, rp.y, rp.r, rp.r * 0.38, 0, 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();

    // 2) Gently Bobbing Red-and-Cream Deep-Sea Sailboat!
    const pierW = 212;
    const pierX = rc.catCenterX - pierW * 0.5 + 8;
    const boatBobY = Math.sin(this.waterPhase * 1.25) * 1.4;

    {
      const boatCx = rc.catCenterX + 4;
      const boatY = this.pierY + 8 + boatBobY;

      c.save();
      // Subtle lacy waterline reflection & delicate wake ripples hugging the hull bottom
      c.strokeStyle = 'rgba(186, 234, 255, 0.42)';
      c.lineWidth = 2.2;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(boatCx - 114, boatY + 35);
      c.quadraticCurveTo(boatCx - 10, boatY + 43, boatCx + 102, boatY + 35);
      c.stroke();
      c.strokeStyle = 'rgba(240, 252, 255, 0.56)';
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(boatCx - 92, boatY + 38);
      c.quadraticCurveTo(boatCx - 8, boatY + 45, boatCx + 76, boatY + 38);
      c.stroke();

      // Tall wooden sailboat mast + lower boom + wind-billowing cream mainsail with crimson/navy stripe!
      const mastX = boatCx - 86;
      const mastY = boatY - 2;
      const sailBreath = Math.sin(this.waterPhase * 1.75) * 3.5;
      c.save();
      c.translate(mastX, mastY);
      c.rotate(-0.04);
      // Wooden mast pole
      c.strokeStyle = '#7c451e';
      c.lineWidth = 3.6;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(0, 12);
      c.lineTo(0, -96);
      c.stroke();

      // Billowing triangular cream canvas mainsail pointing outward-left (zero overlap with cat/DaFeiYu!)
      c.save();
      c.beginPath();
      c.moveTo(-2, -94);
      c.quadraticCurveTo(-32 - sailBreath * 0.6, -56, -72 - sailBreath, -19);
      c.quadraticCurveTo(-34, -15 - sailBreath * 0.4, -2, -17);
      c.closePath();
      c.clip();
      const sailG = c.createLinearGradient(-74, -94, 0, -17);
      sailG.addColorStop(0, '#ffffff');
      sailG.addColorStop(0.65, '#f9fbff');
      sailG.addColorStop(1, '#eef3fa');
      c.fillStyle = sailG;
      c.fillRect(-82, -98, 86, 88);
      // Classic crimson + navy nautical sail stripe band along lower sail
      c.fillStyle = '#e03b49';
      c.fillRect(-82, -27, 86, 5.2);
      c.fillStyle = '#1e3a5f';
      c.fillRect(-82, -21.8, 86, 2.8);
      // Bold, oversized official KuroCat App Icon cleanly printed on the white mainsail belly!
      const sailIcon = getSailIconImage();
      if (sailIcon) {
        const iSize = 42;
        const ix = -4 - sailBreath * 0.24 - iSize;
        const iy = -29 - iSize;
        const r = iSize * 0.22;
        const sw = sailIcon.naturalWidth;
        const sh = sailIcon.naturalHeight;
        c.save();
        c.beginPath();
        traceRoundRectPath(c, ix, iy, iSize, iSize, r);
        c.clip();
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = 'high';
        c.drawImage(
          sailIcon,
          sw * 0.085,
          sh * 0.09,
          sw * 0.83,
          sh * 0.83,
          ix,
          iy,
          iSize,
          iSize,
        );
        c.restore();
        c.save();
        c.strokeStyle = 'rgba(120, 98, 72, 0.28)';
        c.lineWidth = 0.8;
        c.beginPath();
        traceRoundRectPath(c, ix, iy, iSize, iSize, r);
        c.stroke();
        c.restore();
      }
      c.restore();

      // Crisp hand-drawn sail contour & subtle canvas curve seam
      c.strokeStyle = '#6e4c2e';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(-2, -94);
      c.quadraticCurveTo(-32 - sailBreath * 0.6, -56, -72 - sailBreath, -19);
      c.quadraticCurveTo(-34, -15 - sailBreath * 0.4, -2, -17);
      c.closePath();
      c.stroke();

      // Lower horizontal wooden boom spar
      c.strokeStyle = '#8c4f24';
      c.lineWidth = 3.2;
      c.beginPath();
      c.moveTo(2, -17);
      c.lineTo(-74 - sailBreath * 0.7, -18);
      c.stroke();

      // Thin taut white forestay rigging rope from masthead to boom tip
      c.strokeStyle = 'rgba(248, 242, 228, 0.75)';
      c.lineWidth = 1.1;
      c.beginPath();
      c.moveTo(0, -94);
      c.lineTo(-74 - sailBreath * 0.7, -18);
      c.stroke();

      // Golden brass masthead finial
      c.fillStyle = '#fbbf24';
      c.strokeStyle = '#7c451e';
      c.lineWidth = 1.2;
      c.beginPath();
      c.arc(0, -98, 3.3, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.restore();

      // Warm teak interior cockpit floor (visible behind & under cat's paws!)
      c.fillStyle = '#b97e48';
      c.strokeStyle = '#5c3416';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(boatCx - 134, boatY - 6);
      c.quadraticCurveTo(boatCx - 80, boatY - 14, boatCx + 106, boatY - 10);
      c.lineTo(boatCx + 114, boatY + 14);
      c.quadraticCurveTo(boatCx - 10, boatY + 22, boatCx - 134, boatY - 6);
      c.closePath();
      c.fill();
      c.stroke();

      // Exterior Boat Hull (upturned pointed left bow + sturdy right stern, cream top + crimson-red bottom!)
      c.save();
      c.beginPath();
      c.moveTo(boatCx - 136, boatY - 6);
      c.quadraticCurveTo(boatCx - 118, boatY + 34, boatCx - 74, boatY + 38);
      c.quadraticCurveTo(boatCx + 14, boatY + 42, boatCx + 102, boatY + 35);
      c.quadraticCurveTo(boatCx + 118, boatY + 26, boatCx + 114, boatY - 4);
      c.quadraticCurveTo(boatCx + 18, boatY + 12, boatCx - 136, boatY - 6);
      c.closePath();
      c.clip();

      // Crisp pure-white upper freeboard
      c.fillStyle = '#ffffff';
      c.fillRect(boatCx - 144, boatY - 16, 270, 38);
      // Bold nautical crimson-red lower hull
      const redHullG = c.createLinearGradient(0, boatY + 20, 0, boatY + 42);
      redHullG.addColorStop(0, '#e03b49');
      redHullG.addColorStop(1, '#9e1b28');
      c.fillStyle = redHullG;
      c.fillRect(boatCx - 144, boatY + 21, 270, 26);
      c.restore();

      // Crisp hand-drawn hull outline
      c.strokeStyle = '#471d18';
      c.lineWidth = 2.0;
      c.beginPath();
      c.moveTo(boatCx - 136, boatY - 6);
      c.quadraticCurveTo(boatCx - 118, boatY + 34, boatCx - 74, boatY + 38);
      c.quadraticCurveTo(boatCx + 14, boatY + 42, boatCx + 102, boatY + 35);
      c.quadraticCurveTo(boatCx + 118, boatY + 26, boatCx + 114, boatY - 4);
      c.quadraticCurveTo(boatCx + 18, boatY + 12, boatCx - 136, boatY - 6);
      c.closePath();
      c.stroke();

      // Curved warm mahogany top gunwale rail
      c.strokeStyle = '#8c4f24';
      c.lineWidth = 5.2;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(boatCx - 136, boatY - 6);
      c.quadraticCurveTo(boatCx + 16, boatY + 12, boatCx + 114, boatY - 4);
      c.stroke();
      c.strokeStyle = '#c9884d';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(boatCx - 132, boatY - 7);
      c.quadraticCurveTo(boatCx + 16, boatY + 10, boatCx + 110, boatY - 5);
      c.stroke();

      // Cute Red-and-White 4-Section Lifebuoy (救生圈) strapped onto front-left hull!
      const lbX = boatCx - 64;
      const lbY = boatY + 20;
      c.save();
      c.translate(lbX, lbY);
      c.scale(1, 0.84);
      const lbR = 13.5;
      for (let q = 0; q < 4; q++) {
        c.strokeStyle = q % 2 === 0 ? '#ef4444' : '#ffffff';
        c.lineWidth = 6.2;
        c.beginPath();
        c.arc(0, 0, lbR, q * Math.PI * 0.5 - Math.PI * 0.25, (q + 1) * Math.PI * 0.5 - Math.PI * 0.25);
        c.stroke();
      }
      c.strokeStyle = '#471d18';
      c.lineWidth = 1.3;
      c.beginPath();
      c.arc(0, 0, lbR + 3.2, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      c.arc(0, 0, lbR - 3.2, 0, Math.PI * 2);
      c.stroke();
      c.restore();

      c.restore();
    }

    // 3) Fish Bucket on left corner of sailboat cockpit (shows caught fish tail!)
    const bx = pierX + 18;
    const by = this.pierY + 12 + boatBobY;
    const bScale = 1 + this.bucketBounce * 0.14;
    c.save();
    c.translate(bx, by);
    c.scale(bScale, 2 - bScale);
    const totalCaught =
      this.snap.dexCounts.drumstick +
      this.snap.dexCounts.salmon +
      this.snap.dexCounts.lobster +
      this.snap.dexCounts.crown;
    if (totalCaught > 0) {
      c.fillStyle = this.snap.dexCounts.lobster > 0 ? '#ef4444' : '#38bdf8';
      c.strokeStyle = '#1e293b';
      c.lineWidth = 1.3;
      c.beginPath();
      c.moveTo(-4, -18);
      c.lineTo(-10, -28);
      c.lineTo(1, -24);
      c.closePath();
      c.fill();
      c.stroke();
    }
    const bkGrad = c.createLinearGradient(-14, 0, 14, 0);
    bkGrad.addColorStop(0, '#9e6838');
    bkGrad.addColorStop(0.5, '#c78c52');
    bkGrad.addColorStop(1, '#85532a');
    c.fillStyle = bkGrad;
    c.strokeStyle = '#5c3416';
    c.lineWidth = 1.8;
    c.beginPath();
    c.moveTo(-14, -20);
    c.lineTo(14, -20);
    c.lineTo(11, 4);
    c.lineTo(-11, 4);
    c.closePath();
    c.fill();
    c.stroke();
    c.strokeStyle = '#e2e8f0';
    c.lineWidth = 2.0;
    c.beginPath();
    c.moveTo(-13, -12);
    c.lineTo(13, -12);
    c.moveTo(-12, -3);
    c.lineTo(12, -3);
    c.stroke();
    c.fillStyle = '#0369a1';
    c.strokeStyle = '#5c3416';
    c.lineWidth = 1.6;
    c.beginPath();
    c.ellipse(0, -20, 14, 4.4, 0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();

    // 4) Grounded wooden rod-holder sleeve on right sailboat gunwale (coaxial with resting rod!)
    {
      const rhX = pierX + pierW - 18;
      const rhY = this.pierY + 8 + boatBobY;
      c.save();
      c.translate(rhX, rhY);
      c.rotate(0.56);
      c.fillStyle = '#8c4f24';
      c.strokeStyle = '#4d2810';
      c.lineWidth = 1.5;
      drawRoundRect(c, -4.8, -11, 9.6, 17, 3);
      c.fill();
      c.stroke();
      // Hollow dark socket opening
      c.fillStyle = '#1b1109';
      c.beginPath();
      c.ellipse(0, -10.5, 4.0, 1.8, 0, 0, Math.PI * 2);
      c.fill();
      // Brass top rim
      c.fillStyle = '#d99b38';
      drawRoundRect(c, -5.4, -11.5, 10.8, 3.2, 1.5);
      c.fill();
      c.restore();
    }

    c.restore();
  }

  private drawHeadOverlay2D(rc: Fishing2DRenderContext): void {
    const c = rc.ctx;
    const hasCustomHat = !rc.isDaFeiYu && Boolean(this.callbacks.hasCustomHeadAccessory?.());
    if (this.snap.crownUnlocked && this.snap.wearCrown) {
      const crownScale = rc.isDaFeiYu ? 1.08 : 1.0;
      const crownOffY = rc.isDaFeiYu ? -6 : -9;
      drawGoldenCrown2D(c, rc.crownX, rc.crownY + crownOffY, rc.headTilt, this.crownPhase, crownScale);
    } else if (rc.isAnimeChibi) {
      // Snug, slightly tilted straw sunhat resting cozily on anime chibi hair crown
      drawStrawHat2D(c, rc.crownX + 3, rc.crownY - 4, rc.headTilt + 0.08, 1.12);
    } else if (rc.isDaFeiYu) {
      // Stylish jauntily tilted straw sunhat proportioned for DaFeiYu's larger chibi head & ahoge!
      drawStrawHat2D(c, rc.crownX + 6, rc.crownY - 6, rc.headTilt + 0.11, 1.16);
    } else if (!hasCustomHat) {
      drawStrawHat2D(c, rc.crownX, rc.crownY - 10, rc.headTilt, 1.0);
    }

    // Comic sweatdrop 💧 during tense reeling fight
    if (this.phase === 'reeling') {
      const dropY = rc.headY - 14 + ((this.phaseTime * 22) % 12);
      const dropX = rc.headX + (rc.isDaFeiYu ? 48 : 42);
      c.save();
      c.translate(dropX, dropY);
      c.fillStyle = '#7dd3fc';
      c.strokeStyle = '#0369a1';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(0, -8);
      c.bezierCurveTo(6, -1, 6, 7, 0, 7);
      c.bezierCurveTo(-6, 7, -6, -1, 0, -8);
      c.closePath();
      c.fill();
      c.stroke();
      c.fillStyle = '#e0f2fe';
      c.beginPath();
      c.arc(-1.6, 1.4, 1.8, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    // Sparkle starbursts beside cheeks on 1% Crown / Perfect catch
    if (this.phase === 'caught' && (this.lastResult?.fish?.id === 'crown' || this.lastResult?.isPerfect)) {
      const spreadX = rc.isDaFeiYu ? 64 : 56;
      for (const s of [-1, 1]) {
        const sc = 0.65 + 0.35 * Math.sin(this.phaseTime * 9 + s);
        c.save();
        c.translate(rc.headX + s * spreadX, rc.headY - 4);
        c.scale(sc, sc);
        c.fillStyle = '#fde047';
        c.strokeStyle = '#92400e';
        c.lineWidth = 1.2;
        c.beginPath();
        for (let i = 0; i < 8; i++) {
          const a = (i * Math.PI) / 4;
          const rad = i % 2 === 0 ? 9 : 2.8;
          if (i === 0) c.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          else c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
      }
    }
  }

  private drawForeground2D(rc: Fishing2DRenderContext): void {
    const c = rc.ctx;
    const shiftY = rc.catShiftY;

    // 1) Character-relative rod grip & golden spinning reel (works identically for Cats & DaFeiYu!)
    // When celebrating a catch, seat the cork butt coaxially DOWN inside the pier's right rod-holder sleeve
    // so the teal shaft arcs proudly UP-RIGHT over the pond and the bobber hangs straight down under gravity!
    const isCaught = this.phase === 'caught';
    const shake = this.phase === 'reeling' ? Math.sin(this.strugglePhase) * 3.0 : 0;
    const sleeveRot = 0.56;
    const restUx = Math.sin(sleeveRot);
    const restUy = -Math.cos(sleeveRot);
    const boatBobY = Math.sin(this.waterPhase * 1.25) * 1.4;
    const pierRightHolderX = rc.catCenterX + 96;
    const pierRightHolderY = this.pierY + 8 + boatBobY - shiftY;

    // 0) For Anime Chibi 2D skins: draw curved warm mahogany front gunwale rail cleanly OVER clipped waist
    //    so character sits naturally INSIDE the sailboat cockpit (clipped between bucket & rod-holder)
    if (rc.isAnimeChibi) {
      const boatCx = rc.catCenterX + 4;
      const boatY = this.pierY + 8 + boatBobY - shiftY;
      c.save();
      c.beginPath();
      c.rect(rc.catCenterX - 62, 0, 144, rc.logicalH);
      c.clip();
      c.lineCap = 'round';
      c.strokeStyle = '#471d18';
      c.lineWidth = 7.4;
      c.beginPath();
      c.moveTo(boatCx - 136, boatY - 6);
      c.quadraticCurveTo(boatCx + 16, boatY + 12, boatCx + 114, boatY - 4);
      c.stroke();
      c.strokeStyle = '#8c4f24';
      c.lineWidth = 5.2;
      c.beginPath();
      c.moveTo(boatCx - 136, boatY - 6);
      c.quadraticCurveTo(boatCx + 16, boatY + 12, boatCx + 114, boatY - 4);
      c.stroke();
      c.strokeStyle = '#c9884d';
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(boatCx - 132, boatY - 7);
      c.quadraticCurveTo(boatCx + 16, boatY + 10, boatCx + 110, boatY - 5);
      c.stroke();
      c.restore();
    }

    let gripX: number;
    let gripY: number;
    let buttX: number;
    let buttY: number;
    let corkTopX: number;
    let corkTopY: number;
    let reelX: number;
    let reelY: number;
    let tipX: number;
    let tipY: number;
    let ctrlX: number;
    let ctrlY: number;

    if (isCaught) {
      gripX = pierRightHolderX;
      gripY = pierRightHolderY;
      buttX = pierRightHolderX - restUx * 2;
      buttY = pierRightHolderY - restUy * 2;
      corkTopX = buttX + restUx * 26;
      corkTopY = buttY + restUy * 26;
      reelX = corkTopX + 8;
      reelY = corkTopY + 3;
      tipX = buttX + 68;
      tipY = buttY - 82;
      ctrlX = buttX + restUx * 54;
      ctrlY = buttY + restUy * 54;
    } else {
      gripX = rc.catCenterX + (rc.isAnimeChibi ? 18 : 16) + shake * 0.5;
      gripY =
        rc.catBaseY -
        (rc.isAnimeChibi ? 30 : rc.isDaFeiYu ? 54 : 62) +
        Math.sin(this.waterPhase) * 1.4 +
        shake * 0.4;
      buttX = gripX - 14;
      buttY = gripY + 10;
      corkTopX = gripX + 10;
      corkTopY = gripY - 4;
      reelX = gripX - 6;
      reelY = gripY + 3;
      const rodLen = 96;
      const tipBaseX = gripX + rodLen * 0.86;
      const tipBaseY = gripY - rodLen * 0.54;
      const flexDown = this.rodBend * 52 + (this.phase === 'charging' ? -this.chargePower * 22 : 0);
      const flexBack = this.phase === 'charging' ? -this.chargePower * 24 : 0;
      tipX = tipBaseX + flexBack;
      tipY = tipBaseY + flexDown;
      ctrlX = (gripX + tipX) * 0.5 + 18;
      ctrlY = (gripY + tipY) * 0.5 - 24 - this.rodBend * 10;
    }

    const crankR = 11.5;
    const crankOrbX = reelX - 15 + Math.cos(this.reelSpinPhase) * 5.2;
    const crankOrbY = reelY + 2 + Math.sin(this.reelSpinPhase) * 5.2;

    // Fishing line & bobber (in character frame)
    const bobLocalX = this.bobberX;
    const bobLocalY = this.bobberY - shiftY;
    const lineInWater =
      this.phase === 'casting' ||
      this.phase === 'waiting' ||
      this.phase === 'bite' ||
      this.phase === 'reeling' ||
      this.phase === 'auto_reeling';

    const isGoldRod = this.isGoldRodActive();
    const hangSway = Math.sin(this.waterPhase * 1.5) * 2.5;
    const lineEndX = lineInWater ? bobLocalX : tipX + hangSway;
    const lineEndY = lineInWater ? bobLocalY - 7 : tipY + (isCaught ? 36 : 34);
    const lineColor =
      this.phase === 'reeling' && this.snap.reelMode === 'wheel'
        ? this.wheelFishState === 'rush' || this.wheelTension > 0.78
          ? '#ef4444'
          : this.wheelFishState === 'warning' || this.wheelTension > 0.55
            ? '#fbbf24'
            : '#4ade80'
        : this.phase === 'reeling'
          ? this.onFish
            ? '#d4f044'
            : '#fb7185'
          : isGoldRod
            ? 'rgba(254, 240, 138, 0.90)'
            : 'rgba(235, 246, 255, 0.85)';

    c.save();
    c.strokeStyle = lineColor;
    c.lineWidth = this.phase === 'reeling' ? 2.1 : 1.5;
    c.beginPath();
    c.moveTo(tipX, tipY);
    if (!lineInWater && isCaught) {
      c.quadraticCurveTo(
        (tipX + lineEndX) * 0.5 + hangSway * 0.25,
        (tipY + lineEndY) * 0.5,
        lineEndX,
        lineEndY,
      );
    } else {
      const sag = this.phase === 'reeling' ? 2 : lineInWater ? 14 : 4;
      c.quadraticCurveTo(
        (tipX + lineEndX) * 0.5 - 4,
        (tipY + lineEndY) * 0.5 + sag,
        lineEndX,
        lineEndY,
      );
    }
    c.stroke();
    c.restore();

    // Red-and-white (or Golden-capped) 2D Bobber
    c.save();
    c.translate(lineEndX, lineEndY + 5);
    if (lineInWater) {
      c.fillStyle = 'rgba(10, 28, 48, 0.28)';
      c.beginPath();
      c.ellipse(0, 5, 8.5, 3.2, 0, 0, Math.PI * 2);
      c.fill();
    }
    c.strokeStyle = '#fde047';
    c.lineWidth = 2.4;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(0, -11);
    c.lineTo(0, -4);
    c.stroke();
    c.fillStyle = isGoldRod ? '#f59e0b' : '#ef4444';
    c.strokeStyle = isGoldRod ? '#78350f' : '#450a0a';
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(0, 0, 6.2, Math.PI, 0);
    c.closePath();
    c.fill();
    c.stroke();
    c.fillStyle = '#f8fafc';
    c.beginPath();
    c.arc(0, 0, 6.2, 0, Math.PI);
    c.closePath();
    c.fill();
    c.stroke();
    c.restore();

    // 2) Active Fishing Arms (non-caught phases: draw sleeves & ruffles cleanly BEHIND rod/reel)
    if (!isCaught) {
      rc.drawArm(
        'right',
        rc.rightShoulder.x,
        rc.rightShoulder.y,
        gripX + (rc.isAnimeChibi ? 14 : 12),
        gripY + (rc.isAnimeChibi ? -3 : 3),
        0,
      );
      rc.drawArm(
        'left',
        rc.leftShoulder.x,
        rc.leftShoulder.y,
        crankOrbX - (rc.isAnimeChibi ? 2 : 0),
        crankOrbY + (rc.isAnimeChibi ? 1 : 0),
        0,
      );
    }

    // 3) Cork/Burgundy Handle + Flexing Teal or Radiant 24K Golden Fishing Rod
    c.save();
    c.lineCap = 'round';
    c.strokeStyle = isGoldRod ? '#451a03' : '#142938';
    c.lineWidth = 6.8;
    c.beginPath();
    c.moveTo(buttX, buttY);
    c.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    c.stroke();
    c.strokeStyle = isGoldRod ? '#f59e0b' : '#48a9d0';
    c.lineWidth = 3.9;
    c.beginPath();
    c.moveTo(corkTopX, corkTopY);
    c.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    c.stroke();
    if (isGoldRod) {
      // Crisp sunlit specular gold highlight running along the upper golden shaft
      c.strokeStyle = '#fef08a';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(corkTopX, corkTopY - 0.8);
      c.quadraticCurveTo(ctrlX, ctrlY - 0.9, tipX, tipY - 0.6);
      c.stroke();
    }
    c.strokeStyle = isGoldRod ? '#9f1239' : '#d49556';
    c.lineWidth = 5.8;
    c.beginPath();
    c.moveTo(buttX, buttY);
    c.lineTo(corkTopX, corkTopY);
    c.stroke();
    c.strokeStyle = isGoldRod ? '#fcd34d' : '#f3cb97';
    c.lineWidth = 1.6;
    c.beginPath();
    c.moveTo(buttX + (corkTopX - buttX) * 0.14, buttY + (corkTopY - buttY) * 0.14);
    c.lineTo(buttX + (corkTopX - buttX) * 0.86, buttY + (corkTopY - buttY) * 0.86);
    c.stroke();
    if (isGoldRod) {
      // Soft pulsing starlight halo at the Golden Rod tip
      const haloR = 7.5 + Math.sin(this.crownPhase * 1.8) * 1.8;
      const gHalo = c.createRadialGradient(tipX, tipY, 1, tipX, tipY, haloR);
      gHalo.addColorStop(0, 'rgba(254, 249, 195, 0.85)');
      gHalo.addColorStop(0.55, 'rgba(250, 204, 21, 0.35)');
      gHalo.addColorStop(1, 'rgba(250, 204, 21, 0)');
      c.fillStyle = gHalo;
      c.beginPath();
      c.arc(tipX, tipY, haloR, 0, Math.PI * 2);
      c.fill();
    }
    c.fillStyle = isGoldRod ? '#fef08a' : '#d4f044';
    c.strokeStyle = isGoldRod ? '#78350f' : '#1e293b';
    c.lineWidth = 1.4;
    c.beginPath();
    c.arc(tipX, tipY, isGoldRod ? 4.2 : 3.8, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();

    // 3b) When resting in the pier rod-holder, draw the sleeve's front wood lip & brass collar OVER the cork butt
    if (isCaught) {
      c.save();
      c.translate(pierRightHolderX, pierRightHolderY);
      c.rotate(sleeveRot);
      c.fillStyle = '#5c381c';
      c.strokeStyle = '#2d1a0b';
      c.lineWidth = 1.5;
      drawRoundRect(c, -4.8, -8.2, 9.6, 14.2, 2.6);
      c.fill();
      c.stroke();
      c.fillStyle = '#d99b38';
      drawRoundRect(c, -5.4, -11.0, 10.8, 3.2, 1.5);
      c.fill();
      c.restore();
    }

    // 4) Hero Golden-Brass Toothed Spinning Reel Wheel
    c.save();
    c.translate(reelX, reelY);
    c.fillStyle = 'rgba(0, 0, 0, 0.34)';
    c.beginPath();
    c.arc(1.5, 2.5, 16.5, 0, Math.PI * 2);
    c.fill();

    c.save();
    c.rotate(this.reelSpinPhase);
    c.fillStyle = isGoldRod ? '#f59e0b' : '#b45309';
    c.strokeStyle = '#451a03';
    c.lineWidth = 1.4;
    const teeth = 12;
    c.beginPath();
    for (let i = 0; i < teeth * 2; i++) {
      const ang = (i * Math.PI) / teeth;
      const rad = i % 2 === 0 ? 16.2 : 13.8;
      const px = Math.cos(ang) * rad;
      const py = Math.sin(ang) * rad;
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
    c.fill();
    c.stroke();

    c.fillStyle = isGoldRod ? '#78350f' : '#1f2937';
    c.beginPath();
    c.arc(0, 0, 12.2, 0, Math.PI * 2);
    c.fill();

    c.strokeStyle = isGoldRod ? '#fef08a' : '#fcd34d';
    c.lineWidth = 2.1;
    c.beginPath();
    c.arc(0, 0, 11.4, 0, Math.PI * 2);
    c.stroke();
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(Math.cos(a) * 11, Math.sin(a) * 11);
      c.stroke();
    }

    c.strokeStyle = '#fef08a';
    c.lineWidth = 2.4;
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(crankR, 0);
    c.stroke();
    c.fillStyle = isGoldRod ? '#f43f5e' : '#f97316';
    c.strokeStyle = isGoldRod ? '#881337' : '#7c2d12';
    c.lineWidth = 1.4;
    c.beginPath();
    c.arc(crankR, 0, 4.1, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 255, 255, 0.55)';
    c.beginPath();
    c.arc(crankR - 1.2, -1.2, 1.3, 0, Math.PI * 2);
    c.fill();
    c.restore();

    c.fillStyle = '#f1f5f9';
    c.strokeStyle = '#334155';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(0, 0, 3.6, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();

    // 4b) For Anime Chibi 2D skins: foreground gripping fists cleanly ON TOP of cork handle & reel crank
    if (!isCaught && rc.drawFishingHandOverlay) {
      rc.drawFishingHandOverlay('right', gripX + 14, gripY - 3);
      rc.drawFishingHandOverlay('left', crankOrbX - 2, crankOrbY + 1);
    }

    // 5) Leaping 2D Animated Catch Showcase + Snugly Hugging Cat Paws / DaFeiYu Hands!
    if (isCaught) {
      const catchId = this.lastResult?.fish?.id ?? 'drumstick';
      const u = clamp(this.phaseTime / 0.45, 0, 1);
      const ease = 1 - Math.pow(1 - u, 3);
      const targetX = rc.catCenterX;
      const targetY = rc.catBaseY - (rc.isAnimeChibi ? 46 : rc.isDaFeiYu ? 70 : 82);
      const animPhase = this.phaseTime + this.waterPhase;
      const cx = bobLocalX + (targetX - bobLocalX) * ease;
      const cy = bobLocalY + (targetY - bobLocalY) * ease - Math.sin(u * Math.PI) * 90;

      if (this.lastResult?.fish) {
        draw2DCatchShowcase(c, catchId, cx, cy, animPhase);
      }

      // Per-catch snug paw-hugging targets (ZERO air gap for BOTH regular 2D Cats & DaFeiYu!)
      let halfSpan = rc.isDaFeiYu ? 20 : 24;
      let yOffL = 4;
      let yOffR = 2;
      if (catchId === 'salmon') {
        halfSpan = rc.isDaFeiYu ? 21 : 25;
        yOffL = 3;
        yOffR = 1;
      } else if (catchId === 'lobster') {
        halfSpan = rc.isDaFeiYu ? 16 : 20;
        yOffL = 6;
        yOffR = 6;
      } else if (catchId === 'crown') {
        halfSpan = rc.isDaFeiYu ? 22 : 26;
        yOffL = 11;
        yOffR = 11;
      }
      const hugT = clamp((u - 0.18) / 0.78, 0, 1);
      const hugEase = 1 - Math.pow(1 - hugT, 2);
      const curSpan = halfSpan + (1 - hugEase) * 14;
      const syncBob = catchId === 'drumstick' ? Math.sin(animPhase * 4.5) * 3 * hugEase : 0;
      const handBaseY = targetY + syncBob;
      rc.drawArm('left', rc.leftShoulder.x, rc.leftShoulder.y, targetX - curSpan, handBaseY + yOffL, 0);
      rc.drawArm('right', rc.rightShoulder.x, rc.rightShoulder.y, targetX + curSpan, handBaseY + yOffR, 0);
    }

    // 6) Water Splash Droplets & Celebration Confetti (pond world coordinates)
    c.save();
    c.translate(0, -shiftY);
    for (const pt of this.particles) {
      const a = clamp(1 - pt.life / pt.maxLife, 0, 1);
      c.save();
      c.globalAlpha = a;
      c.translate(pt.x, pt.y);
      c.rotate(pt.rot);
      c.fillStyle = pt.color;
      if (pt.kind === 'drop') {
        c.beginPath();
        c.arc(0, 0, pt.r, 0, Math.PI * 2);
        c.fill();
      } else if (pt.kind === 'star') {
        c.beginPath();
        for (let i = 0; i < 8; i++) {
          const ang = (i * Math.PI) / 4;
          const rad = i % 2 === 0 ? pt.r * 1.4 : pt.r * 0.48;
          if (i === 0) c.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
          else c.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        }
        c.closePath();
        c.fill();
      } else {
        c.fillRect(-pt.r, -pt.r * 0.6, pt.r * 2, pt.r * 1.2);
      }
      c.restore();
    }
    c.restore();
  }

  // ===========================================================================
  // 2D OVERLAY HUD (CHARGE BAR, BITE "!", FLOAT BAR / WHEEL DIAL, BOTTOM PILL)
  // ===========================================================================

  private logicalToCss(lx: number, ly: number): { x: number; y: number } {
    const t = this.engine.getLogicalViewportTransform();
    const cssScale = t.uniformScale / Math.max(0.5, t.dpr);
    return {
      x: t.offsetX / Math.max(0.5, t.dpr) + lx * cssScale,
      y: t.offsetY / Math.max(0.5, t.dpr) + ly * cssScale,
    };
  }

  private renderHud(): void {
    const rect = this.hudCanvas.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const maxDpr = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent) ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const cw = Math.round(rect.width * dpr);
    const ch = Math.round(rect.height * dpr);
    if (this.hudCanvas.width !== cw || this.hudCanvas.height !== ch) {
      this.hudCanvas.width = cw;
      this.hudCanvas.height = ch;
    }

    const c = this.hudCtx;
    c.save();
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width;
    const h = rect.height;
    c.clearRect(0, 0, w, h);

    // Anchor bottom toolbar & crown choice snugly right below the 2D pond stones!
    const pondFront = this.logicalToCss(this.pondCx, this.pondCy + this.pondRy + 7);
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

    // 1) Cast power charge gauge docked snugly near pond toolbar (NEVER blocks face!)
    if (this.phase === 'charging') {
      const bw = 136;
      const bh = 12;
      const bx = Math.round(clamp(dockCenterX - bw * 0.5, 10, Math.max(10, w - bw - 10)));
      const by = dockBarTop + 40 <= h - bh - 6 ? dockBarTop + 40 : Math.max(Math.round(h * 0.64), dockBarTop - bh - 16);
      c.fillStyle = 'rgba(15, 20, 32, 0.90)';
      drawRoundRect(c, bx - 4, by - 4, bw + 8, bh + 8, 9);
      c.fill();
      c.strokeStyle = 'rgba(212, 240, 68, 0.72)';
      c.lineWidth = 1.4;
      c.stroke();
      const grad = c.createLinearGradient(bx, 0, bx + bw, 0);
      grad.addColorStop(0, '#38bdf8');
      grad.addColorStop(0.55, '#4ade80');
      grad.addColorStop(1, '#facc15');
      c.fillStyle = grad;
      drawRoundRect(c, bx, by, Math.max(6, bw * this.chargePower), bh, 6);
      c.fill();
    }

    // 2) Bite "!" ring right above splashing bobber + bottom-docked callout pill (100% Face-Free!)
    if (this.phase === 'bite') {
      const isCrown = this.currentFish.id === 'crown';
      const rem = clamp(1 - this.phaseTime / Math.max(0.1, this.biteWindow), 0, 1);
      const bobPt = this.logicalToCss(this.bobberX, this.bobberY - 26);
      const pulse = 1 + Math.sin(this.phaseTime * 24) * 0.1;
      const ringX = clamp(bobPt.x, 34, w - 34);
      const ringY = clamp(bobPt.y, Math.round(h * 0.62), h - 92);

      c.save();
      c.translate(ringX, ringY);
      c.scale(pulse, pulse);
      if (isCrown) {
        c.strokeStyle = 'rgba(255, 212, 59, 0.55)';
        c.lineWidth = 2.4;
        c.beginPath();
        c.arc(0, 0, 23 + Math.sin(this.phaseTime * 16) * 2.2, 0, Math.PI * 2);
        c.stroke();
      }
      c.fillStyle = isCrown ? 'rgba(69, 38, 12, 0.94)' : 'rgba(18, 19, 24, 0.92)';
      c.beginPath();
      c.arc(0, 0, 18.5, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = isCrown ? '#ffd43b' : '#d4f044';
      c.lineWidth = 3.2;
      c.beginPath();
      c.arc(0, 0, 16.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * rem);
      c.stroke();
      c.fillStyle = '#ffd43b';
      c.font = '900 20px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(isCrown ? '!!' : '!', 0, 1);
      c.restore();

      // Callout pill docked snugly beneath the pond toolbar (NEVER covers head or face!)
      const pillW = Math.min(w - 24, isCrown ? 204 : 184);
      const pillH = 22;
      const pillX = Math.round(clamp(dockCenterX - pillW * 0.5, 10, Math.max(10, w - pillW - 10)));
      const pillY = dockBarTop + 34 <= h - pillH - 4 ? dockBarTop + 34 : Math.max(Math.round(h * 0.64), dockBarTop - pillH - 6);
      c.save();
      c.fillStyle = 'rgba(14, 17, 26, 0.94)';
      drawRoundRect(c, pillX, pillY, pillW, pillH, 11);
      c.fill();
      c.strokeStyle = isCrown ? '#ffd43b' : 'rgba(212, 240, 68, 0.82)';
      c.lineWidth = 1.3;
      c.stroke();
      c.fillStyle = isCrown ? '#ffd43b' : '#d4f044';
      c.font = 'bold 10.5px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const callout =
        this.snap.reelMode === 'wheel'
          ? isCrown
            ? t('fishing.hud_bite_wheel_crown')
            : t('fishing.hud_bite_wheel')
          : isCrown
            ? t('fishing.hud_bite_bar_crown')
            : this.snap.playMode === 'companion'
              ? t('fishing.hud_bite_bar_companion')
              : t('fishing.hud_bite_bar_manual');
      c.fillText(fitTextEllipsis(c, callout, pillW - 14), pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);
      c.restore();
    }

    // 3) Reeling HUD (Float Bar or Wheel Dial)
    if (this.barAppear > 0.02) {
      if (this.snap.reelMode === 'wheel') this.renderWheelHud(c, w, h);
      else this.renderBarHud(c, w, h);
    }

    // 4) Floating short prompts (clamped strictly to pond area, never covering face!)
    for (const fl of this.floats) {
      const a = clamp(1 - fl.life / fl.maxLife, 0, 1);
      const pt = this.logicalToCss(fl.x, fl.y);
      const fy = clamp(pt.y, Math.round(h * 0.64), h - 54);
      c.save();
      c.globalAlpha = a;
      c.font = 'bold 12px system-ui, sans-serif';
      c.textAlign = 'center';
      const txt = fitTextEllipsis(c, fl.text, w - 24);
      const halfW = c.measureText(txt).width * 0.5;
      const fx = clamp(pt.x, halfW + 10, Math.max(halfW + 10, w - halfW - 10));
      c.fillStyle = 'rgba(0,0,0,0.68)';
      c.fillText(txt, fx + 1, fy + 1);
      c.fillStyle = fl.color;
      c.fillText(txt, fx, fy);
      c.restore();
    }

    // 5) Compact Non-Blocking Bottom Catch Pill / Notice Dock
    if (this.banner && this.bannerTimer > 0) {
      this.renderBottomBanner(c, w, h);
    }

    c.restore();
  }

  private renderBarHud(c: CanvasRenderingContext2D, w: number, h: number): void {
    // Slim minimalist glass float-bar (base 50×204) scaled proportionally with window size (exact 3D parity!)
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

    // Slim frosted dark-glass pill chassis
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

    // Slim Glass Water Tube (28px wide) + Ultra-Slim Progress Gauge (8px wide)
    const pad = 5;
    const gap = 4;
    const progW = 8;
    const trackX = -halfW + pad;
    const trackY = -halfH + 6;
    const trackW = baseW - pad * 2 - gap - progW; // 28px
    const trackH = baseH - 12; // 192px

    const tGrad = c.createLinearGradient(0, trackY, 0, trackY + trackH);
    tGrad.addColorStop(0, '#1e6991');
    tGrad.addColorStop(0.45, '#104064');
    tGrad.addColorStop(1, '#081e36');
    c.fillStyle = tGrad;
    drawRoundRect(c, trackX, trackY, trackW, trackH, 9);
    c.fill();

    c.save();
    drawRoundRect(c, trackX, trackY, trackW, trackH, 9);
    c.clip();

    // Luminous catch float-bar (wider & gold-trimmed when Golden Fishing Rod is unlocked!)
    const activeBarH = this.getActiveBarHeight();
    const isGoldRod = this.isGoldRodActive();
    const barHpx = activeBarH * trackH;
    const barY = trackY + (1 - this.barPos - activeBarH) * trackH;
    const barPad = 2.5;
    const barInnerW = trackW - barPad * 2;
    const bg = c.createLinearGradient(trackX + barPad, barY, trackX + trackW - barPad, barY + barHpx);
    if (this.onFish) {
      if (isGoldRod) {
        bg.addColorStop(0, 'rgba(250, 204, 21, 0.90)');
        bg.addColorStop(0.5, 'rgba(212, 240, 68, 0.94)');
        bg.addColorStop(1, 'rgba(245, 158, 11, 0.88)');
      } else {
        bg.addColorStop(0, 'rgba(132, 232, 74, 0.88)');
        bg.addColorStop(0.5, 'rgba(212, 240, 68, 0.90)');
        bg.addColorStop(1, 'rgba(74, 222, 128, 0.86)');
      }
    } else if (isGoldRod) {
      bg.addColorStop(0, 'rgba(250, 204, 21, 0.36)');
      bg.addColorStop(0.5, 'rgba(253, 224, 71, 0.44)');
      bg.addColorStop(1, 'rgba(212, 240, 68, 0.32)');
    } else {
      bg.addColorStop(0, 'rgba(74, 222, 128, 0.34)');
      bg.addColorStop(0.5, 'rgba(134, 239, 172, 0.40)');
      bg.addColorStop(1, 'rgba(56, 189, 248, 0.32)');
    }
    c.fillStyle = bg;
    drawRoundRect(c, trackX + barPad, barY, barInnerW, barHpx, 5.5);
    c.fill();
    c.strokeStyle = isGoldRod
      ? this.onFish
        ? '#fef9c3'
        : 'rgba(253, 224, 71, 0.78)'
      : this.onFish
        ? '#f7fee7'
        : 'rgba(187, 247, 208, 0.65)';
    c.lineWidth = this.onFish ? 1.5 : 1.05;
    drawRoundRect(c, trackX + barPad, barY, barInnerW, barHpx, 5.5);
    c.stroke();

    if (this.holding) {
      const chevY = barY + 8.5;
      c.strokeStyle = this.onFish ? 'rgba(15, 23, 42, 0.58)' : 'rgba(255, 255, 255, 0.72)';
      c.lineWidth = 1.5;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(trackX + trackW * 0.5 - 3.5, chevY + 1.8);
      c.lineTo(trackX + trackW * 0.5, chevY - 1.8);
      c.lineTo(trackX + trackW * 0.5 + 3.5, chevY + 1.8);
      c.stroke();
      c.lineCap = 'butt';
    }

    // Mystery "?" bubble icon (keeps catch identity 100% secret until landed!)
    const fy = trackY + (1 - this.fishPos) * trackH;
    const jitter = this.onFish ? Math.sin(this.strugglePhase * 2.2) * 1.1 : 0;
    drawMysteryBubbleIcon2D(c, trackX + trackW * 0.5 + jitter, fy, this.onFish);

    // Subtle left glass sheen
    const glassRefl = c.createLinearGradient(trackX, trackY, trackX + 5, trackY);
    glassRefl.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    glassRefl.addColorStop(1, 'rgba(255, 255, 255, 0)');
    c.fillStyle = glassRefl;
    c.fillRect(trackX, trackY, 5, trackH);

    c.restore(); // end clip

    // Glass bezel
    c.strokeStyle = this.onFish ? 'rgba(212, 240, 68, 0.48)' : 'rgba(148, 163, 184, 0.28)';
    c.lineWidth = 1.2;
    drawRoundRect(c, trackX, trackY, trackW, trackH, 9);
    c.stroke();

    // Ultra-slim right progress gauge (8px wide)
    const progX = trackX + trackW + gap;
    c.fillStyle = 'rgba(5, 9, 16, 0.90)';
    drawRoundRect(c, progX, trackY, progW, trackH, 4);
    c.fill();
    const fillH = Math.max(4, (trackH - 3) * p);
    c.fillStyle = '#d4f044';
    drawRoundRect(c, progX + 1.5, trackY + trackH - 1.5 - fillH, progW - 3, fillH, 2.8);
    c.fill();
    c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    c.lineWidth = 0.9;
    drawRoundRect(c, progX, trackY, progW, trackH, 4);
    c.stroke();

    c.restore();
  }

  private renderWheelHud(c: CanvasRenderingContext2D, w: number, h: number): void {
    const panelW = 136;
    const panelH = 192;
    const px = w - panelW - 10;
    const py = Math.max(54, Math.round((h - panelH) * 0.44));
    const isRush = this.wheelFishState === 'rush';
    const isWarn = this.wheelFishState === 'warning';
    const accent = isRush ? '#ef4444' : isWarn ? '#fbbf24' : '#4ade80';

    c.save();
    c.globalAlpha = this.barAppear;
    c.fillStyle = 'rgba(11, 14, 24, 0.90)';
    drawRoundRect(c, px, py, panelW, panelH, 16);
    c.fill();
    c.strokeStyle = accent;
    c.lineWidth = 1.8;
    c.stroke();

    c.textAlign = 'center';
    c.font = 'bold 11px system-ui, sans-serif';
    c.fillStyle = accent;
    const statusText = isRush
      ? this.currentFish.id === 'crown'
        ? t('fishing.wheel_rush_crown')
        : t('fishing.wheel_rush')
      : isWarn
        ? t('fishing.wheel_warn')
        : t('fishing.wheel_calm');
    c.fillText(fitTextEllipsis(c, statusText, panelW - 16), px + panelW * 0.5, py + 18);

    const cx = px + panelW * 0.5;
    const cy = py + 66;
    const r = 32;
    c.strokeStyle = 'rgba(255,255,255,0.14)';
    c.lineWidth = 7;
    c.beginPath();
    c.arc(cx, cy, r, Math.PI * 0.75, Math.PI * 2.25);
    c.stroke();

    c.strokeStyle = this.wheelTension > 0.78 ? '#ef4444' : this.wheelTension > 0.5 ? '#fbbf24' : '#4ade80';
    c.lineWidth = 7;
    c.lineCap = 'round';
    c.beginPath();
    c.arc(cx, cy, r, Math.PI * 0.75, Math.PI * 0.75 + Math.PI * 1.5 * clamp(this.wheelTension, 0, 1));
    c.stroke();

    c.save();
    c.translate(cx, cy);
    c.rotate(this.reelSpinPhase);
    c.strokeStyle = '#cbd5e1';
    c.lineWidth = 1.6;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(Math.cos(a) * 16, Math.sin(a) * 16);
      c.stroke();
    }
    c.fillStyle = '#fb923c';
    c.beginPath();
    c.arc(16, 0, 3.2, 0, Math.PI * 2);
    c.fill();
    c.restore();

    c.fillStyle = '#e2e8f0';
    c.font = 'bold 10.5px system-ui, sans-serif';
    c.fillText(t('fishing.wheel_tension', { pct: Math.round(this.wheelTension * 100) }), cx, cy + 44);

    const bx = px + 14;
    const by = py + 132;
    const bw = panelW - 28;
    const bh = 12;
    c.fillStyle = 'rgba(255,255,255,0.12)';
    drawRoundRect(c, bx, by, bw, bh, 6);
    c.fill();
    c.fillStyle = '#4ade80';
    drawRoundRect(c, bx + 1.5, by + 1.5, Math.max(4, (bw - 3) * clamp(this.catchProgress, 0, 1)), bh - 3, 4.5);
    c.fill();
    c.fillStyle = '#ffffff';
    c.font = 'bold 9.5px system-ui, sans-serif';
    c.fillText(t('fishing.wheel_reel_pct', { pct: Math.round(this.catchProgress * 100) }), cx, by + 9.5);

    c.fillStyle = RARITY_COLORS[this.currentFish.rarity];
    c.font = 'bold 10px system-ui, sans-serif';
    c.fillText(
      fitTextEllipsis(c, `${this.currentFish.emoji} ${t(this.currentFish.nameKey)}`, panelW - 16),
      cx,
      py + 163,
    );
    c.fillStyle = '#94a3b8';
    c.font = '9.5px system-ui, sans-serif';
    c.fillText(fitTextEllipsis(c, t('fishing.wheel_controls'), panelW - 16), cx, py + 180);
    c.restore();
  }

  private renderBottomBanner(c: CanvasRenderingContext2D, w: number, h: number): void {
    const b = this.banner!;
    const isNotice = Boolean(b.noticeText && !b.fish);

    // 1) Catch Result -> Big Icon Badge anchored snugly next to the cat/DaFeiYu's upper-right ear/head!
    if (!isNotice && b.fish) {
      const badgeSize = 62;
      const half = badgeSize * 0.5;
      const anchor = this.logicalToCss(this.lastCatCenterX + 106, this.lastHeadWorldY - 42);
      const x = clamp(anchor.x - half, 8, Math.max(8, w - badgeSize - 8));
      const y = clamp(anchor.y - half, 8, Math.max(8, h - badgeSize - 76));

      const tIn = clamp(this.bannerAge / 0.24, 0, 1);
      const popScale =
        tIn < 1
          ? 0.56 + 0.44 * (1 - Math.pow(1 - tIn, 3)) + Math.sin(tIn * Math.PI) * 0.1
          : 1;
      const hoverScale = this.bannerHover ? 1.05 : 1.0;
      const fadeOut = clamp(this.bannerTimer / 0.35, 0, 1);
      const alpha = clamp(tIn * 1.8, 0, 1) * fadeOut;

      this.bannerRect = {
        x,
        y,
        w: badgeSize,
        h: badgeSize,
        closeX: x + half,
        closeY: y + half,
        closeR: half + 4,
      };

      const rarityCol =
        b.fish.id === 'crown'
          ? '#ffd43b'
          : b.fish.id === 'lobster'
            ? '#fb7185'
            : b.fish.id === 'salmon'
              ? '#fb923c'
              : '#fbbf24';
      const glowRgba =
        b.fish.id === 'crown'
          ? 'rgba(253, 224, 71, 0.32)'
          : b.fish.id === 'lobster'
            ? 'rgba(248, 113, 113, 0.28)'
            : b.fish.id === 'salmon'
              ? 'rgba(251, 146, 60, 0.26)'
              : 'rgba(245, 158, 11, 0.26)';
      const borderCol = this.bannerHover ? '#d4f044' : rarityCol;

      c.save();
      c.globalAlpha = alpha;
      c.translate(x + half, y + half);
      c.scale(popScale * hoverScale, popScale * hoverScale);

      // Dark translucent frosted squircle badge
      c.shadowColor = this.bannerHover
        ? 'rgba(212, 240, 68, 0.42)'
        : 'rgba(0, 0, 0, 0.46)';
      c.shadowBlur = this.bannerHover ? 16 : 12;
      c.shadowOffsetY = 4;
      const bgGrad = c.createLinearGradient(0, -half, 0, half);
      bgGrad.addColorStop(0, this.bannerHover ? 'rgba(24, 32, 50, 0.92)' : 'rgba(18, 24, 38, 0.86)');
      bgGrad.addColorStop(1, 'rgba(10, 14, 24, 0.92)');
      c.fillStyle = bgGrad;
      drawRoundRect(c, -half, -half, badgeSize, badgeSize, 17);
      c.fill();
      c.shadowBlur = 0;
      c.shadowOffsetY = 0;

      // Soft rarity-tinted inner radial glow behind big icon
      const innerGlow = c.createRadialGradient(0, -2, 3, 0, -2, half * 0.9);
      innerGlow.addColorStop(0, glowRgba);
      innerGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      c.fillStyle = innerGlow;
      drawRoundRect(c, -half + 2, -half + 2, badgeSize - 4, badgeSize - 4, 15);
      c.fill();

      c.strokeStyle = borderCol;
      c.lineWidth = this.bannerHover ? 1.9 : 1.5;
      drawRoundRect(c, -half, -half, badgeSize, badgeSize, 17);
      c.stroke();

      c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      c.lineWidth = 1;
      drawRoundRect(c, -half + 2, -half + 2, badgeSize - 4, badgeSize - 4, 15);
      c.stroke();

      // BIG juicy centered catch icon (~40-42px!)
      c.save();
      const iconScale =
        b.fish.id === 'lobster' ? 1.48 : b.fish.id === 'crown' ? 1.38 : 1.38;
      const offX = b.fish.id === 'drumstick' ? -1.5 : 0;
      const offY = b.fish.id === 'crown' ? -2 : -1;
      c.translate(offX, offY);
      c.scale(iconScale, iconScale);
      drawCatchMiniIcon2D(c, 0, 0, b.fish.id);
      c.restore();

      // Tiny clean "+1" (or "+2" for perfect max-cast) pill tucked neatly at bottom-right corner
      const countNum = b.ingredientCount && b.ingredientCount > 0 ? b.ingredientCount : 1;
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

      c.fillStyle = b.fish.id === 'crown' ? '#fef08a' : '#d4f044';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(countTxt, pillX + pillW * 0.5, pillY + pillH * 0.5 + 0.5);

      c.restore();
      return;
    }

    // 2) Notice / Escaped Compact Bottom Pill
    const cardW = Math.min(286, w - 18);
    const cardH = 36;
    const bottomPad = this.crownChoicePending ? 82 : 42;
    const bx = Math.round((w - cardW) * 0.5);
    const by = Math.max(10, h - bottomPad - cardH);

    const enter = clamp(this.bannerAge / 0.16, 0, 1);
    const exit = clamp(this.bannerTimer / 0.25, 0, 1);
    const alpha = Math.min(enter, exit);
    const slideY = (1 - enter) * 8;

    this.bannerRect = {
      x: bx,
      y: by,
      w: cardW,
      h: cardH,
      closeX: bx + cardW - 14,
      closeY: by + cardH * 0.5,
      closeR: 15,
    };

    const border = '#d4f044';
    c.save();
    c.globalAlpha = alpha;
    c.translate(bx, by + slideY);

    c.fillStyle = 'rgba(13, 17, 27, 0.94)';
    drawRoundRect(c, 0, 0, cardW, cardH, 12);
    c.fill();
    c.strokeStyle = border;
    c.lineWidth = 1.6;
    c.stroke();

    c.strokeStyle = 'rgba(203, 213, 225, 0.72)';
    c.lineWidth = 1.5;
    c.lineCap = 'round';
    const cx = cardW - 14;
    const cy = cardH * 0.5;
    c.beginPath();
    c.moveTo(cx - 3.5, cy - 3.5);
    c.lineTo(cx + 3.5, cy + 3.5);
    c.moveTo(cx + 3.5, cy - 3.5);
    c.lineTo(cx - 3.5, cy + 3.5);
    c.stroke();

    if (b.noticeText) {
      c.fillStyle = '#f8fafc';
      c.font = 'bold 11.5px system-ui, sans-serif';
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      c.fillText(fitTextEllipsis(c, b.noticeText, cardW - 36), 12, cardH * 0.5);
    }

    const frac = clamp(this.bannerTimer / Math.max(0.1, this.bannerDuration), 0, 1);
    c.fillStyle = border;
    drawRoundRect(c, 10, cardH - 3.5, Math.max(4, (cardW - 20) * frac), 2, 1);
    c.fill();
    c.restore();
  }

  // ===========================================================================
  // DOM BOTTOM TOOLBAR & 3-WAY WINDOW DRAG INPUTS (100% 3D PARITY)
  // ===========================================================================

  private mountBottomBar(): void {
    this.topBarEl.innerHTML = '';
    const inner = document.createElement('div');
    inner.className = 'kc-fish-topbar-inner';

    // Way 1: Drag handle & non-button area of bottom toolbar moves the desktop window!
    inner.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      if ((e.target as HTMLElement | null)?.closest('button')) {
        if (e.button === 0) e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.closeTestPickerMenu();
      this.callbacks.onDragWindowRequested?.();
    });

    const handle = document.createElement('span');
    handle.className = 'kc-fish-drag-handle';
    handle.textContent = '✥';
    handle.title = t('fishing.bar_drag_title');

    const pill = document.createElement('span');
    pill.className = 'kc-fish-casts-pill';
    pill.title = this.getCastsPillTitle();
    const casts = document.createElement('span');
    const prog = document.createElement('span');
    prog.className = 'kc-fish-typing-prog';
    const luckyTag = document.createElement('span');
    luckyTag.className = 'kc-fish-lucky-tag';
    pill.append(casts, prog, luckyTag);

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'kc-fish-exit-btn';
    exitBtn.textContent = t('fishing.bar_exit');
    exitBtn.title = t('fishing.bar_exit_title');
    exitBtn.onclick = (e) => {
      e.stopPropagation();
      this.callbacks.onExitRequested();
    };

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
        item.onclick = (e) => {
          e.stopPropagation();
          item.blur();
          this.setTestTargetFish(id);
          this.closeTestPickerMenu();
        };
        menu.appendChild(item);
      }

      pickerBtn.onclick = (e) => {
        e.stopPropagation();
        pickerBtn.blur();
        this.testPickerOpen = !this.testPickerOpen;
        menu.classList.toggle('hidden', !this.testPickerOpen);
      };

      const biteNowBtn = document.createElement('button');
      biteNowBtn.type = 'button';
      biteNowBtn.className = 'kc-fish-test-bite-btn';
      biteNowBtn.textContent = '⚡';
      biteNowBtn.title = t('fishing.test_bite_title');
      biteNowBtn.onclick = (e) => {
        e.stopPropagation();
        biteNowBtn.blur();
        this.closeTestPickerMenu();
        if (this.phase === 'reeling' || this.phase === 'auto_reeling') return;
        this.triggerBite(this.testTargetFishId ?? undefined);
      };

      testWrap.append(pickerBtn, menu, biteNowBtn);
      this.testPickerBtnEl = pickerBtn;
      this.testPickerMenuEl = menu;
      this.topTestBiteBtnEl = biteNowBtn;
      inner.append(handle, pill, testWrap, exitBtn);
    } else {
      inner.append(handle, pill, exitBtn);
    }
    this.topBarEl.appendChild(inner);
    this.topDragHandleEl = handle;
    this.topCastsPillEl = pill;
    this.topCastsEl = casts;
    this.topProgEl = prog;
    this.topLuckyTagEl = luckyTag;
    this.topBarBtn = null;
    this.topWheelBtn = null;
    this.topExitBtn = exitBtn;
    this.syncToolbarUI();
  }

  private setTestTargetFish(id: FishingCatchId | null): void {
    this.testTargetFishId = id;
    try {
      if (id) window.sessionStorage.setItem('kurocat_fishing_test_target', id);
      else window.sessionStorage.removeItem('kurocat_fishing_test_target');
    } catch {
      // ignore storage errors
    }
    this.syncToolbarUI();
  }

  private closeTestPickerMenu(): void {
    this.testPickerOpen = false;
    this.testPickerMenuEl?.classList.add('hidden');
  }

  private mountCrownChoice(): void {
    this.crownChoiceEl.innerHTML = '';
    const inner = document.createElement('div');
    inner.className = 'kc-crown-choice-inner';
    const label = document.createElement('span');
    label.textContent = t('fishing.crown_choice_title');
    this.crownChoiceLabelEl = label;
    const wear = document.createElement('button');
    wear.className = 'kc-crown-choice-btn wear';
    wear.textContent = t('fishing.crown_wear_now');
    wear.onclick = (e) => {
      e.stopPropagation();
      this.setWearCrown(true);
    };
    this.crownChoiceWearBtnEl = wear;
    const skip = document.createElement('button');
    skip.className = 'kc-crown-choice-btn skip';
    skip.textContent = t('fishing.crown_keep_bag');
    skip.onclick = (e) => {
      e.stopPropagation();
      this.setWearCrown(false);
    };
    this.crownChoiceSkipBtnEl = skip;
    inner.append(label, wear, skip);
    this.crownChoiceEl.appendChild(inner);
  }

  private syncToolbarUI(): void {
    const keysPerCast = Math.max(1, this.snap.keysPerCast || KEYS_PER_FISHING_CAST);
    const unlimited = this.hasUnlimitedCasts();
    if (this.topCastsPillEl) {
      this.topCastsPillEl.classList.toggle(
        'empty',
        !unlimited && this.snap.fishingCasts <= 0,
      );
      this.topCastsPillEl.title = this.getCastsPillTitle();
    }
    if (this.topCastsEl) {
      this.topCastsEl.textContent = unlimited ? '🎣 ∞' : `🎣 ×${this.snap.fishingCasts}`;
    }
    if (this.topProgEl) {
      if (unlimited || !this.snap.typingCountEnabled) {
        this.topProgEl.textContent = '';
        this.topProgEl.style.display = 'none';
      } else {
        this.topProgEl.style.display = '';
        this.topProgEl.textContent = `${this.snap.typingProgress}/${keysPerCast}`;
      }
    }
    if (this.topLuckyTagEl) {
      this.topLuckyTagEl.textContent =
        this.snap.luckyCastsLeft > 0 ? `✨${this.snap.luckyCastsLeft}` : '';
      this.topLuckyTagEl.style.display = this.snap.luckyCastsLeft > 0 ? '' : 'none';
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
    if (this.topBarBtn) this.topBarBtn.classList.toggle('active', this.snap.reelMode === 'bar');
    if (this.topWheelBtn) this.topWheelBtn.classList.toggle('active', this.snap.reelMode === 'wheel');
  }

  private bindInputs(): void {
    if (this.bound) return;
    this.bound = true;
    this.hudCanvas.addEventListener('pointerdown', this.handlePointerDownBound);
    this.hudCanvas.addEventListener('pointerleave', this.handlePointerLeaveBound);
    window.addEventListener('pointermove', this.handlePointerMoveBound);
    window.addEventListener('pointerup', this.handlePointerUpBound);
    window.addEventListener('pointercancel', this.handlePointerCancelBound);
    window.addEventListener('blur', this.handleWindowBlurBound);
    this.hudCanvas.addEventListener('wheel', this.handleWheelBound, { passive: false });
    window.addEventListener('keydown', this.handleKeyDownBound);
    window.addEventListener('keyup', this.handleKeyUpBound);
  }

  private unbindInputs(): void {
    if (!this.bound) return;
    this.bound = false;
    this.hudCanvas.removeEventListener('pointerdown', this.handlePointerDownBound);
    this.hudCanvas.removeEventListener('pointerleave', this.handlePointerLeaveBound);
    window.removeEventListener('pointermove', this.handlePointerMoveBound);
    window.removeEventListener('pointerup', this.handlePointerUpBound);
    window.removeEventListener('pointercancel', this.handlePointerCancelBound);
    window.removeEventListener('blur', this.handleWindowBlurBound);
    this.hudCanvas.removeEventListener('wheel', this.handleWheelBound);
    window.removeEventListener('keydown', this.handleKeyDownBound);
    window.removeEventListener('keyup', this.handleKeyUpBound);
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.active) return;
    if (this.testPickerOpen) this.closeTestPickerMenu();
    if (e.button === 2) return;
    if (this.isPrivacyActive() || this.isTreatActive()) return;

    // Way 3: Middle-click or Alt + Left-click drags the desktop window anytime!
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      this.cancelActiveFishingHold();
      this.dragStarted = true;
      this.callbacks.onDragWindowRequested?.();
      return;
    }
    if (e.button !== 0) return;

    e.preventDefault();
    this.sfx.unlock();

    // Check click-to-dismiss on top-right catch badge or bottom notice close button
    if (this.banner && this.bannerTimer > 0) {
      const r = this.hudCanvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const br = this.bannerRect;
      const isCatchBadge = Boolean(this.banner.fish && !this.banner.noticeText);
      if (isCatchBadge && mx >= br.x && mx <= br.x + br.w && my >= br.y && my <= br.y + br.h) {
        this.dismissBanner();
        return;
      }
      if (Math.hypot(mx - br.closeX, my - br.closeY) <= br.closeR) {
        this.dismissBanner();
        return;
      }
    }

    // During active bite/reeling fights, lock left-click 100% to instant fishing controls (zero drag misfires!)
    if (this.phase === 'bite' || this.phase === 'reeling' || this.phase === 'auto_reeling') {
      this.pointerDownPos = null;
      this.dragStarted = false;
      this.pointerDeferredJig = false;
      if (this.holding) return;
      this.holding = true;
      if (this.phase === 'bite') {
        this.startPlayerReeling();
      }
      return;
    }

    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    this.dragStarted = false;

    if (this.phase === 'waiting') {
      // Defer waiting bobber-jig to pointerup (< 7px) so dragging the cat never wastes a jig attempt (exact 3D parity!)
      this.pointerDeferredJig = true;
      return;
    }
    this.pointerDeferredJig = false;

    if (this.holding) return;
    this.holding = true;

    if (this.phase === 'idle') {
      if (!this.hasUnlimitedCasts() && this.snap.fishingCasts <= 0) {
        this.holding = false;
        this.showNoCastsNotice();
        this.sfx.playEscape();
        return;
      }
      this.phase = 'charging';
      this.phaseTime = 0;
      this.chargePower = 0.08;
      this.chargeDir = 1;
    } else if (this.phase === 'caught' || this.phase === 'escaped') {
      const lockout =
        this.phase === 'caught'
          ? this.lastResult?.fish.id === 'crown'
            ? 1.5
            : 0.9
          : 0.65;
      if (this.phaseTime < lockout || this.crownChoicePending) return;
      if (!this.hasUnlimitedCasts() && this.snap.fishingCasts <= 0) {
        this.holding = false;
        this.showNoCastsNotice();
        this.sfx.playEscape();
        return;
      }
      this.phase = 'charging';
      this.phaseTime = 0;
      this.chargePower = 0.08;
      this.chargeDir = 1;
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.active) return;
    if (this.banner && this.bannerTimer > 0 && this.banner.fish && !this.banner.noticeText) {
      const r = this.hudCanvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const br = this.bannerRect;
      const over = mx >= br.x && mx <= br.x + br.w && my >= br.y && my <= br.y + br.h;
      this.bannerHover = over;
      this.hudCanvas.style.cursor = over ? 'pointer' : '';
    } else if (this.bannerHover) {
      this.bannerHover = false;
      this.hudCanvas.style.cursor = '';
    }
    if (!this.pointerDownPos || this.dragStarted) return;
    // Way 2: Drag >= 7px anywhere on canvas outside active bite/reeling fights moves the window!
    // On touchscreens, keep hold-to-charge locked to casting so slight thumb drift never cancels a cast.
    if (this.phase === 'bite' || this.phase === 'reeling' || this.phase === 'auto_reeling') return;
    if (e.pointerType === 'touch' && this.phase === 'charging') return;
    if (Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) >= 7) {
      this.cancelActiveFishingHold();
      this.dragStarted = true;
      this.callbacks.onDragWindowRequested?.();
    }
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.active || e.button !== 0) return;
    const doDeferredJig = this.pointerDeferredJig && !this.dragStarted;
    this.pointerDownPos = null;
    this.pointerDeferredJig = false;
    if (this.dragStarted) {
      this.dragStarted = false;
      this.holding = false;
      return;
    }
    if (doDeferredJig) {
      this.triggerBobberJig();
      return;
    }
    if (!this.holding) return;
    this.holding = false;
    if (this.phase === 'charging') {
      this.startCast(this.chargePower);
    }
  }

  private onPointerCancel(): void {
    if (!this.active) return;
    this.pointerDownPos = null;
    this.dragStarted = false;
    this.pointerDeferredJig = false;
    if (!this.holding) return;
    this.holding = false;
    if (this.phase === 'charging') {
      this.startCast(this.chargePower);
    }
  }

  private onWindowBlur(): void {
    if (!this.active) return;
    this.cancelActiveFishingHold();
  }

  private onWheel(e: WheelEvent): void {
    if (!this.active || this.snap.reelMode !== 'wheel' || this.isPrivacyActive() || this.isTreatActive()) {
      return;
    }
    e.preventDefault();
    this.sfx.unlock();
    const raw = Math.abs(e.deltaY) + Math.abs(e.deltaX);
    if (raw < 1) return;
    if (this.snap.reelMode === 'wheel' && (this.phase === 'reeling' || this.phase === 'bite' || this.phase === 'waiting')) {
      this.wheelNotchAccum += Math.min(180, raw);
      let safety = 0;
      while (this.wheelNotchAccum >= 32 && safety < 3) {
        this.wheelNotchAccum -= 32;
        this.triggerWheelNotch();
        safety += 1;
      }
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.active) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      this.callbacks.onExitRequested();
      return;
    }
    if (this.isPrivacyActive() || this.isTreatActive()) return;
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) return;

    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      if (e.repeat) return;
      this.sfx.unlock();
      if (this.holding) return;
      this.holding = true;
      if (this.phase === 'bite') this.startPlayerReeling();
      else if (this.phase === 'waiting') this.triggerBobberJig();
      else if (this.phase === 'idle' || this.phase === 'caught' || this.phase === 'escaped') {
        if (this.phase === 'caught') {
          const lockout = this.lastResult?.fish.id === 'crown' ? 1.5 : 0.9;
          if (this.phaseTime < lockout || this.crownChoicePending) return;
        } else if (this.phase === 'escaped' && this.phaseTime < 0.65) {
          return;
        }
        if (!this.hasUnlimitedCasts() && this.snap.fishingCasts <= 0) {
          this.holding = false;
          this.showNoCastsNotice();
          this.sfx.playEscape();
        } else {
          this.phase = 'charging';
          this.phaseTime = 0;
          this.chargePower = 0.08;
          this.chargeDir = 1;
        }
      }
    } else if ((e.code === 'ArrowUp' || e.code === 'ArrowDown') && this.snap.reelMode === 'wheel') {
      e.preventDefault();
      if (this.wheelScrollCooldown <= 0) {
        this.wheelScrollCooldown = 0.06;
        this.triggerWheelNotch();
      }
    }
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (!this.active || this.isPrivacyActive() || this.isTreatActive()) return;
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      e.preventDefault();
      if (!this.holding) return;
      this.holding = false;
      if (this.phase === 'charging') this.startCast(this.chargePower);
    }
  }
}
