import {
  KEYBOARD_LAYOUTS,
  getKeyboardLayout,
  normalizeKeyboardLayout,
  type KeySpec,
  type KeyboardLayoutId,
  formatBubbleForVk,
  resolveKeyByVk,
} from './keyboardLayout';
import { macbookFinishes } from './macbookFinish';
import { paintMacBookLegend } from './macbookLegend';
import {
  drawClickMark,
  PAD_DEPTH_RATIO,
  PAD_USABLE,
  padCenterDepth,
  padPosition,
  Trackpad,
  type PadPoint,
} from './trackpad';
import { catAudio, sampleTailYowlMouth } from './audio';
import { t } from './i18n';
import { resolveCustomSkin, type CatSkinConfig, type ResolvedSkin } from './catSkins';
import { DaFeiYuRenderer, type DaFeiYuLayout } from './dafeiyuRenderer';
import { AnimeChibi2DRenderer } from './animeChibi2dRenderer';
import { GAMEPAD_BTN, type GamepadInputState } from './gamepadTypes';
import type { PetInteractionEvent, PetTapZone } from './petInteraction';
import { TREAT_FLAVORS, type TreatFlavor, type TreatPhase, type TreatStatusSnapshot } from './treatTypes';
import {
  DEFAULT_TAIL_KEY_IDS,
  TAIL_KEY_PRESETS,
  type KeyboardOrientation,
  type TailKeyMode,
} from './tailKeyTypes';
import type { CatNameTagConfig } from './catNameTag';
import { CatNameTag2D } from './catNameTag2d';
import { computeAnchoredScreenGaze, type ScreenGazeAnchorPoint } from './obsEyeAnchor';
import { computeBodySpotTransform, computeDesktop2DViewportTransform } from './cat2dMath';
import { drawGoldenCrown2D } from './fishing2dCrown';
import { drawSantaHat2D } from './knitting2dSantaHat';
import { PlazaSprite2DRenderer } from './plazaSprite2dRenderer';
import type { Sprite2DPeripheralTheme, Sprite2DSpec } from './wardrobeTypes';

export const LOGICAL_W = 420;
export const LOGICAL_H = 440;
export type CatBreed = 'black' | 'ragdoll' | 'dafeiyu';

export interface Fishing2DPose {
  headTilt?: number;
  eyeLookX?: number;
  eyeLookY?: number;
  faceTurnX?: number;
  happy?: boolean;
  curious?: number;
  cross?: number;
  hopY?: number;
  tailBoost?: number;
}

export interface Fishing2DRenderContext {
  ctx: CanvasRenderingContext2D;
  logicalW: number;
  logicalH: number;
  isDaFeiYu?: boolean;
  isAnimeChibi?: boolean;
  catCenterX: number;
  catBaseY: number;
  catShiftY: number;
  headX: number;
  headY: number;
  crownX: number;
  crownY: number;
  headTilt: number;
  faceTurnX: number;
  leftShoulder: { x: number; y: number };
  rightShoulder: { x: number; y: number };
  breath: number;
  dt: number;
  drawArm: (
    side: 'left' | 'right',
    sx: number,
    sy: number,
    px: number,
    py: number,
    squash?: number,
  ) => void;
  drawFishingHandOverlay?: (
    side: 'left' | 'right',
    px: number,
    py: number,
  ) => void;
}

export interface Fishing2DHook {
  catOffsetY?: number;
  step?: (dt: number) => Fishing2DPose | void;
  drawBackground: (rc: Fishing2DRenderContext) => void;
  drawHeadOverlay?: (rc: Fishing2DRenderContext) => void;
  drawForeground: (rc: Fishing2DRenderContext) => void;
}
export {
  DEFAULT_TAIL_KEY_IDS,
  TAIL_KEY_PRESETS,
  type KeyboardOrientation,
  type TailKeyMode,
};

const EDGE_PROTECTED_WASD_IDS = new Set(['q', 'w', 'e', 'a', 's', 'd', 'z', 'x', 'c', 'space']);

interface Vec2 {
  x: number;
  y: number;
}

interface SmearFrame {
  sx: number;
  sy: number;
  px: number;
  py: number;
  alpha: number;
}

export type CatHitZone = 'nose' | 'chin' | 'tail' | 'head' | 'body' | null;
export type PeekEdge = 'none' | 'left' | 'right';

type PawMode = 'idle' | 'curled' | 'poke' | 'mouse' | 'gamepad' | 'privacy' | 'groom' | 'stretch' | 'knead' | 'scruff' | 'peek' | 'treat' | 'think';

interface PawState {
  side: 'left' | 'right';
  shoulderNormY: number; // vertical fraction along spine (0=ear tips, 1=base)
  shoulderHalfX: number;
  pos: Vec2;
  vel: Vec2;
  target: Vec2;
  mode: PawMode;
  idleWeight: number;
  curlWeight: number;
  pokeTime: number;
  impactSquash: number;
  lastActiveAt: number;
  smears: SmearFrame[];
}

interface KeyBubble {
  id: number;
  label: string;
  isSpace: boolean;
  x: number;
  targetX: number;
  y: number;
  targetY: number;
  rot: number;
  createdAt: number;
  lifetime: number;
}

interface KeyAnim {
  pressed: boolean;
  pressAmount: number;
  lastHitAt: number;
}

/**
 * 240Hz sub-stepped second-order damped harmonic spring.
 * Damping < 1 creates subtle organic weight & follow-through overshoot at any frame rate.
 */
class Spring {
  public x: number;
  public v = 0;
  public hz: number;
  public damping: number;

  constructor(initial = 0, hz = 2.4, damping = 0.72) {
    this.x = initial;
    this.hz = hz;
    this.damping = damping;
  }

  public step(target: number, dt: number): number {
    const w = 2 * Math.PI * this.hz;
    const n = Math.max(1, Math.ceil(dt * 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (target - this.x) - 2 * this.damping * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }

  public kick(dv: number): void {
    this.v += dv;
  }

  public set(val: number): void {
    this.x = val;
    this.v = 0;
  }
}

function parseHexRgb(color: string): [number, number, number] | null {
  const c = color.trim();
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }
  const rgb = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) {
    return [parseFloat(rgb[1]), parseFloat(rgb[2]), parseFloat(rgb[3])];
  }
  return null;
}

function blendHex(colorA: string, colorB: string, t: number): string {
  const a = parseHexRgb(colorA);
  const b = parseHexRgb(colorB);
  if (!a || !b) return colorA;
  const u = Math.max(0, Math.min(1, t));
  const r = Math.round(a[0] + (b[0] - a[0]) * u);
  const g = Math.round(a[1] + (b[1] - a[1]) * u);
  const bl = Math.round(a[2] + (b[2] - a[2]) * u);
  return `rgb(${r}, ${g}, ${bl})`;
}

function colorWithAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, alpha));
  const c = color.trim();
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
  }
  const rgb = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgb) {
    const baseA = rgb[4] !== undefined ? parseFloat(rgb[4]) : 1;
    return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${(baseA * a).toFixed(3)})`;
  }
  return c;
}

interface CatFxParticle {
  kind: 'bang' | 'dust' | 'z' | 'heart' | 'sparkle' | 'sneeze' | 'think';
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  createdAt: number;
  lifetime: number;
}

interface IdleFidget {
  kind: 'tilt' | 'ear' | 'slowBlink' | 'look' | 'tail' | 'doze' | 'yawn' | 'stretch' | 'groom' | 'knead';
  t0: number;
  dur: number;
  side: -1 | 1;
}

// Exact measured pixel silhouette half-width profile from original video 0.3s (compact chubby sitting cat!)
// t = 0.0 (ear tips) -> t = 1.0 (bottom base flush on keyboard)
const BODY_SLICES: Array<{ t: number; hw: number }> = [
  { t: 0.12, hw: 49 }, // forehead / ear base
  { t: 0.21, hw: 56 }, // eye line
  { t: 0.30, hw: 60 }, // chubby cheeks widest
  { t: 0.38, hw: 52 }, // gentle neck indent
  { t: 0.47, hw: 54 }, // upper chest
  { t: 0.57, hw: 62 }, // mid chest
  { t: 0.68, hw: 70 }, // plump belly
  { t: 0.79, hw: 73 }, // widest soft thighs!
  { t: 0.90, hw: 69 }, // lower thigh curve
  { t: 0.97, hw: 58 }, // tapers softly inward at base!
  { t: 1.00, hw: 46 }, // cozy bottom rest
];

type RenderPacingTier = 'action' | 'ambient' | 'idle' | 'sleep';

const ACTION_RENDER_AFTER_MS = 2200;
const AMBIENT_RENDER_AFTER_MS = 1800;
const AMBIENT_FRAME_MS = 44;      // ~22.7 FPS (matches 33-45ms global cursor/mouse cadence)
const MAC_AMBIENT_FRAME_MS = 58;  // ~17.2 FPS (leaner macOS WebKit submission when cursor is away, #161)
const IDLE_FRAME_MS = 66;         // ~15.2 FPS (calm awake breathing & gentle tail sway)
const MAC_IDLE_FRAME_MS = 100;    // 10.0 FPS (leaner macOS calm awake breathing, #161)
const DEEP_SLEEP_FRAME_MS = 100;  // ~10.0 FPS (first 30s of deep sleep loaf & slow floating Zzz)
const DEEP_SLEEP_ECO_FRAME_MS = 250; // ~4.0 FPS (30s-5min uninterrupted deep sleep)
const DEEP_SLEEP_HIBERNATE_FRAME_MS = 500; // ~2.0 FPS (5-10min idle; reduces WebKit GPU compositing 5x, #161)
const DEEP_SLEEP_ECO_AFTER_MS = 30_000;
const DEEP_SLEEP_HIBERNATE_AFTER_MS = 300_000;
const DEEP_SLEEP_ZERO_FPS_AFTER_MS = 600_000; // >=10min uninterrupted deep sleep -> 0 FPS static sleep freeze (#161)
const MAC_DEEP_SLEEP_HIBERNATE_AFTER_MS = 75_000; // >=75s on macOS -> 2 FPS ramp-down (#161)
const MAC_DEEP_SLEEP_ZERO_FPS_AFTER_MS = 120_000; // >=2min uninterrupted deep sleep on macOS -> 0 FPS freeze (#161)
const KEYBOARD_HIT_HALF_WIDTH_RATIO = 0.54;
const KEYBOARD_HIT_HALF_HEIGHT_RATIO = 0.56;
// A tail pat is a one-shot gesture (lift 24px, then slap down). Replaying it for every keystroke of a typing
// burst makes the tip buzz at the keystroke rate (~18 reversals/s), so only the first key of a burst lifts off.
const TAIL_PAT_WINDUP_GAP_MS = 260;
// drawTail() blends between a near swan-neck arch and a far hip sweep over ~173px of tip travel; blending it
// per keystroke flips the whole tail silhouette, so the blend factor is smoothed instead.
const TAIL_CROSS_BLEND_RATE = 9;

export class KuroCatEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private isMacDesktop = false;
  private running = false;
  private hibernated = false;
  private displaySleeping = false;
  private rafId: number | null = null;
  private idleFrameTimer: number | null = null;
  private pacingTier: RenderPacingTier = 'action';
  private directRafPrevMs = 0;
  private lastRenderMs = 0;
  private lastRenderPerfMs = 0;
  private vsyncMs = 16.67;
  private vsyncSamples = 0;
  private highRefreshHits = 0;
  private gameActive = false;
  private kbCacheCanvas: HTMLCanvasElement | null = null;
  private kbCacheKey = '';
  private gradCache = new Map<string, CanvasGradient>();
  private static readonly MAX_GRAD_CACHE_ENTRIES = 64;
  private lastActionAt = 0;
  private lastAmbientAt = 0;
  private deepSleepSinceMs = 0;
  private lastTime = 0;
  private elapsed = 0;

  public showKeyBubbles = true;
  public privacyMode = false;
  public onAfterRender: (() => void) | null = null;
  /** Invoked inside the 2D fishing cat-space transform (with catShiftY applied) before fishing head overlay & foreground. */
  public onRenderFishingCatOverlay: ((ctx: CanvasRenderingContext2D, fishingActive: boolean) => void) | null = null;
  /** Optional custom 2D arm renderer for 2D fishing rod/reel gripping & catch hugging; returns true if handled. */
  public onDrawCustomFishingArm:
    | ((
        ctx: CanvasRenderingContext2D,
        side: 'left' | 'right',
        sx: number,
        sy: number,
        px: number,
        py: number,
        squash: number,
      ) => boolean)
    | null = null;
  public catBreed: CatBreed = 'black';
  public customSkin: ResolvedSkin | null = null;
  private crownVisible = false;
  private santaHatVisible = false;
  private santaHatPhase = 0;
  private whiteKeyboard = false;
  private readonly pad = new Trackpad();
  private readonly padWidth = 80;
  private get padDepth(): number {
    const layout = getKeyboardLayout(this.keyboardLayout);
    const unitWidth = this.kbWidth / layout.totalUnits;
    const unitDepth = this.kbHeight / layout.totalRows;
    return (this.padWidth * PAD_DEPTH_RATIO * unitDepth) / unitWidth;
  }
  private deskWidthScale(y: number): number {
    return 0.995 + (0.08 * y) / this.kbHeight;
  }
  private get padCenterX(): number {
    return -(this.kbWidth + this.padWidth) / 2 - 7;
  }
  private get padCenterY(): number {
    return padCenterDepth(this.kbHeight, this.padDepth);
  }
  private get padShear(): number {
    return (this.padCenterX * 0.08) / this.kbHeight;
  }
  private get padTravel(): number {
    return this.pad.pressed || this.mouseLeftDown || this.mouseRightDown ? 0.8 : 0;
  }
  public setTrackpad(enabled: boolean): void {
    if (this.pad.enabled === enabled) return;
    this.pad.setEnabled(enabled);
    this.syncLayoutPositions();
    this.wakeAction();
  }

  public setMouseStyle(style: 'classic' | 'critter'): void {
    const next = style === 'critter' ? 'critter' : 'classic';
    if (this.mouseStyle === next) return;
    this.mouseStyle = next;
    this.clearGradCache();
    this.wakeAction();
  }
  public onTrackpad(points: readonly PadPoint[]): void {
    if (!this.pad.enabled) return;
    const now = performance.now();
    this.pad.setContacts(points, now);
    if (points.length) {
      this.wakeCat(now, 'abrupt', false);
      this.lastMouseMoveAt = now;
      this.leftPaw.mode = 'mouse';
      this.leftPaw.lastActiveAt = now;
    }
    this.wakeAction();
  }
  private padOffset(point = this.pad.target) {
    const p = padPosition(
      point,
      this.keyboardOrientation === 'cat',
      this.padWidth * PAD_USABLE,
      this.padDepth * PAD_USABLE,
    );
    return {
      x: p.x * this.deskWidthScale(this.padCenterY + p.y) + this.padShear * p.y,
      y: p.y + this.padTravel,
    };
  }
  private padWorldPoint(point = this.pad.target) {
    const p = this.padOffset(point);
    const c = Math.cos(this.kbTiltRad);
    const s = Math.sin(this.kbTiltRad);
    return {
      x: this.mouseBaseX + p.x * c - p.y * s,
      y: this.mouseBaseY + this.deskHopY + p.x * s + p.y * c,
    };
  }
  public keyboardLayout: KeyboardLayoutId = '65';
  public keyboardOrientation: KeyboardOrientation = 'cat';
  public tailKeyMode: TailKeyMode = 'smart';
  private tailKeyIdSet = new Set<string>(DEFAULT_TAIL_KEY_IDS);
  private tailPickerActive = false;
  private tailPickerSelection: ReadonlySet<string> | null = null;
  private tailPickerHoverId: string | null = null;
  private renderScale = 1.0;
  private chromaKeyBg: string | null = null;
  private embedded = false;
  private allowDeepSleepFreeze = true;
  private dafeiyu = new DaFeiYuRenderer();
  private readonly animeChibi = new AnimeChibi2DRenderer();
  private readonly plazaSprite2d = new PlazaSprite2DRenderer();
  private activePeripheralTheme: Sprite2DPeripheralTheme | null = null;
  private peripheralMouseBadgeImg: HTMLImageElement | null = null;
  private peripheralMouseBadgeUrl = '';
  private foundationRgbPhase = 0;
  private foundationKnobAngle = 0;
  private readonly nameTag2d = new CatNameTag2D();

  private isAnimeSprite2DBreed(): boolean {
    return this.catBreed === 'dafeiyu' || this.animeChibi.isActive();
  }

  private activeAnimeRenderer(): DaFeiYuRenderer | AnimeChibi2DRenderer {
    return this.animeChibi.isActive() ? this.animeChibi : this.dafeiyu;
  }

  private isFoundationRgbKeyboard(): boolean {
    return this.activePeripheralTheme?.keyboard === 'foundation_rgb';
  }

  private isMilkTeaRgbMouse(): boolean {
    return this.activePeripheralTheme?.mouse === 'milktea_rgb';
  }
  private catTail = {
    heldVks: new Set<number>(),
    targetX: 320,
    targetY: 345,
    tipX: 320,
    tipY: 250,
    reach: 0,
    hover: 0,
    tapAt: -10000,
    patAt: -10000,
    releaseAt: -10000,
    impactSquash: 0,
    active: false,
  };
  private tailCrossLeft = 0;
  private privacyClose = 0;
  private privacyTypingAt = -10000;
  private lastMouseNX = 0.5;
  private hasGlobalScreenCursor = false;
  private eyeGazeMode: 'screen' | 'window' = 'screen';
  private screenGazeAnchor: ScreenGazeAnchorPoint | null = null;
  private lastDt = 1 / 60;
  public onTreatUpdate: ((status: TreatStatusSnapshot) => void) | null = null;
  private treatActive = false;
  private treatFlavor: TreatFlavor = 'tuna';
  private treatPhase: TreatPhase = 'idle';
  private treatAmount = 1.0;
  private treatFedCount = 0;
  private treatAutoDemo = false;
  private treatAutoStartMs = 0;
  private treatSqueezing = false;
  private treatHasPointer = false;
  private treatPointerClientX = 0;
  private treatPointerClientY = 0;
  private treatTipX = 310;
  private treatTipY = 148;
  private treatGoalX = 310;
  private treatGoalY = 148;
  private treatNearTime = 0;
  private treatSwatUntil = -10000;
  private treatSwatSide: -1 | 1 = 1;
  private treatAfterglowUntil = -10000;
  private treatLickAmt = 0;
  private treatBlissAmt = 0;
  private treatImpatientAmt = 0;
  private treatPopScale = 0;
  private treatLickPhase = 0;
  private treatPawBouncePhase = 0;
  private treatSniffPhase = 0;
  private treatLastLickCycle = 0;
  private treatNextHeartAt = 0;
  private treatLastEmitMs = 0;

  public syncPrivacyLabel(): void {
    if (this.privacyMode || this.privacyClose > 0.01) {
      this.wakeAction();
    }
  }

  public setPrivacyMode(active: boolean): void {
    this.wakeAction();
    this.privacyMode = active;
    this.dafeiyu.onPrivacyModeChanged(active);
    this.animeChibi.onPrivacyModeChanged(active);
    if (active) {
      this.dizzyUntil = -10000;
      this.dizzyAmount = 0;
      this.tailYowlStartAt = -10000;
      this.tailYowlAmount = 0;
      this.tailYowlWidth = 1;
      this.resetScruffShakeDetector();
      this.heldKeys.clear();
      this.catTail.heldVks.clear();
      this.catTailHeldAt.clear();
      this.catTail.active = false;
      this.bubbles.length = 0;
      for (const anim of this.keyAnims.values()) {
        anim.pressed = false;
        anim.pressAmount = 0;
      }
    }
  }

  public setThinkingMode(active: boolean): void {
    const changed = this.agentThinking !== active;
    this.agentThinking = active;
    const now = performance.now();
    if (active) {
      this.lastInputAt = now;
      this.asleep = false;
      this.idleAct = null;
      this.yawnDoneThisIdle = false;
      this.dozeDoneThisIdle = false;
      if (changed) {
        this.nextThinkFxAt = now + 450;
      }
      this.wakeAction(now);
    } else if (changed) {
      this.wakeAction(now);
    }
  }

  public onPrivacyTyping(): void {
    this.privacyTypingAt = performance.now();
    this.wakeAction(this.privacyTypingAt);
    const peekCalm = 1 - Math.max(0, Math.min(1, this.peekAmount));
    if (this.isAnimeSprite2DBreed()) {
      if (peekCalm > 0.2) this.activeAnimeRenderer().onPrivacyTyping();
    } else if (peekCalm > 0.2) {
      this.squashSpring.kick(0.65 * peekCalm);
    }
  }

  public setRenderScale(scale: number): void {
    this.renderScale = Math.max(0.2, Math.min(1.5, scale));
    this.wakeAction();
  }

  public setChromaKeyBg(hex: string | null): void {
    const next = typeof hex === 'string' && hex.trim() ? hex.trim() : null;
    if (this.chromaKeyBg === next) return;
    this.chromaKeyBg = next;
    this.kbCacheKey = '';
    this.wakeAction();
  }

  // ---- Interactive "喂猫条" (Churu Cat Treat) Public API & 2D Engine ----

  public startTreatMode(flavor?: TreatFlavor): void {
    if (this.isAnimeSprite2DBreed()) return;
    if (flavor) {
      this.treatFlavor = flavor;
    }
    const now = performance.now();
    this.wakeAction(now);
    this.lastInputAt = now;
    this.asleep = false;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.petEnergy = 0;
    this.chinScratchEnergy = 0;
    this.boopUntil = -10000;
    this.petStrokeCount = 0;
    this.petStrokeTravel = 0;
    this.treatActive = true;
    this.treatAmount = 1.0;
    this.treatPhase = 'tracking';
    this.treatNearTime = 0;
    this.treatSwatUntil = -10000;
    this.treatAfterglowUntil = -10000;
    this.treatLastLickCycle = Math.floor(this.treatLickPhase / (Math.PI * 2));
    this.treatNextHeartAt = now + 260;
    const mouth = this.getTreatMouth2D();
    this.treatGoalX = mouth.x + 88;
    this.treatGoalY = mouth.y - 12;
    if (this.treatPopScale < 0.05) {
      this.treatTipX = this.treatGoalX;
      this.treatTipY = this.treatGoalY;
    }
    this.emitTreatStatus(true);
  }

  public stopTreatMode(): void {
    const wasActive = this.treatActive || this.treatPhase !== 'idle' || this.treatAutoDemo;
    this.treatActive = false;
    this.treatAutoDemo = false;
    this.treatSqueezing = false;
    this.treatHasPointer = false;
    this.treatPhase = 'idle';
    this.treatNearTime = 0;
    this.treatSwatUntil = -10000;
    this.treatAfterglowUntil = -10000;
    if (wasActive) {
      this.wakeAction();
      this.emitTreatStatus(true);
    }
  }

  public setTreatFlavor(flavor: TreatFlavor): void {
    this.treatFlavor = flavor;
    this.wakeAction();
    this.emitTreatStatus(true);
  }

  public setTreatPointer(clientX: number, clientY: number, squeezing: boolean): void {
    this.treatPointerClientX = clientX;
    this.treatPointerClientY = clientY;
    this.treatHasPointer = true;
    this.treatSqueezing = Boolean(squeezing);
    if (this.treatActive) {
      this.lastInputAt = performance.now();
      this.wakeAction();
    }
  }

  public setTreatAutoDemo(enabled: boolean): void {
    const next = Boolean(enabled);
    this.treatAutoDemo = next;
    this.treatAutoStartMs = performance.now();
    if (next && (!this.treatActive || this.treatPhase === 'idle' || this.treatPhase === 'afterglow')) {
      this.startTreatMode(this.treatFlavor);
    }
    this.wakeAction();
    this.emitTreatStatus(true);
  }

  public getTreatStatus(): TreatStatusSnapshot {
    return {
      active: this.treatActive,
      phase: this.treatPhase,
      amount: Math.max(0, Math.min(1, this.treatAmount)),
      flavor: this.treatFlavor,
      fedCount: this.treatFedCount,
      autoDemo: this.treatAutoDemo,
    };
  }

  private emitTreatStatus(force = false): void {
    if (!this.onTreatUpdate) return;
    const nowMs = performance.now();
    if (!force && nowMs - this.treatLastEmitMs < 65) return;
    this.treatLastEmitMs = nowMs;
    this.onTreatUpdate(this.getTreatStatus());
  }

  private getTreatMouth2D(): { x: number; y: number } {
    if (this.isAnimeSprite2DBreed()) {
      return { x: this.catCenterX, y: this.catTopY + this.catHeight * 0.44 };
    }
    const headPt = this.spinePoint(0.24, Math.sin(this.breathPhase));
    return {
      x: headPt.x + this.faceTurnX * 0.72,
      y: headPt.y + 19,
    };
  }

  private updateTreatState2D(dt: number, now: number): void {
    const rate = (k: number) => 1 - Math.exp(-k * dt);
    if (!this.treatActive) {
      this.treatPopScale += (0 - this.treatPopScale) * rate(14);
      if (this.treatPopScale < 0.005) this.treatPopScale = 0;
      this.treatLickAmt += (0 - this.treatLickAmt) * rate(14);
      this.treatBlissAmt += (0 - this.treatBlissAmt) * rate(9);
      this.treatImpatientAmt += (0 - this.treatImpatientAmt) * rate(12);
      return;
    }

    if (this.privacyMode || this.peekEdge !== 'none') {
      this.stopTreatMode();
      return;
    }

    this.lastInputAt = now;
    const mouth = this.getTreatMouth2D();
    let squeezingNow = this.treatSqueezing;

    if (this.treatAutoDemo) {
      const autoSec = (now - this.treatAutoStartMs) / 1000;
      if (this.treatPhase === 'afterglow') {
        squeezingNow = false;
      } else if (autoSec < 0.85) {
        const u = autoSec / 0.85;
        this.treatGoalX = mouth.x + 92 + Math.sin(u * Math.PI * 2) * 18;
        this.treatGoalY = mouth.y - 12 + Math.cos(u * Math.PI * 2) * 14;
        squeezingNow = false;
      } else if (autoSec < 1.25) {
        const u = Math.max(0, Math.min(1, (autoSec - 0.85) / 0.40));
        const su = u * u * (3 - 2 * u);
        this.treatGoalX = mouth.x + 92 * (1 - su) + 4 * su;
        this.treatGoalY = mouth.y + 2 * (1 - su) + 4 * su;
        squeezingNow = false;
      } else {
        this.treatGoalX = mouth.x + 3 + Math.sin(this.treatLickPhase * 0.25) * 3.0;
        this.treatGoalY = mouth.y + 4;
        squeezingNow = true;
      }
    } else if (this.treatHasPointer) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width > 4 && rect.height > 4) {
        const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
        if (uniformScale > 0.001) {
          const pxCanvas = ((this.treatPointerClientX - rect.left) / rect.width) * this.canvas.width;
          const pyCanvas = ((this.treatPointerClientY - rect.top) / rect.height) * this.canvas.height;
          const lx = (pxCanvas - offsetX) / uniformScale;
          const ly = (pyCanvas - offsetY) / uniformScale;
          this.treatGoalX = Math.max(24, Math.min(this.logicalW - 24, lx));
          this.treatGoalY = Math.max(24, Math.min(this.logicalH - 54, ly));
        }
      }
    }

    const prevPhase = this.treatPhase;
    const dist = Math.hypot(this.treatGoalX - mouth.x, this.treatGoalY - mouth.y);
    const nearMouth = dist < 82;

    if (this.treatPhase === 'afterglow') {
      if (now >= this.treatAfterglowUntil) {
        if (this.treatAutoDemo) {
          this.treatAmount = 1.0;
          this.treatPhase = 'tracking';
          this.treatAutoStartMs = now;
          this.treatNearTime = 0;
        } else {
          this.stopTreatMode();
          return;
        }
      }
    } else if (nearMouth && squeezingNow && this.treatAmount > 0.001) {
      this.treatPhase = 'licking';
      this.treatNearTime = 0;
      this.treatSwatUntil = -10000;
      this.treatGoalX = this.treatGoalX * 0.42 + (mouth.x + 4) * 0.58;
      this.treatGoalY = this.treatGoalY * 0.42 + (mouth.y + 6) * 0.58;

      this.treatAmount = Math.max(0, this.treatAmount - dt * 0.235);
      this.treatLickPhase = (this.treatLickPhase + dt * 15.8) % (Math.PI * 200);
      const lickCycle = Math.floor(this.treatLickPhase / (Math.PI * 2));
      if (lickCycle !== this.treatLastLickCycle) {
        this.treatLastLickCycle = lickCycle;
        catAudio.playTreatLick();
        this.squashSpring.kick(0.35);
      }

      if (now >= this.treatNextHeartAt) {
        this.treatNextHeartAt = now + 360 + Math.random() * 200;
        const side = Math.random() < 0.5 ? -1 : 1;
        this.fxParticles.push({
          kind: 'heart',
          x: mouth.x + side * (36 + Math.random() * 14),
          y: mouth.y - 16 + Math.random() * 10,
          vx: side * 10,
          vy: -36 - Math.random() * 12,
          size: 13 + Math.random() * 3,
          createdAt: now,
          lifetime: 1350,
        });
      }

      if (this.treatAmount <= 0.001) {
        this.treatAmount = 0;
        this.treatPhase = 'afterglow';
        this.treatAfterglowUntil = now + 2550;
        this.treatFedCount += 1;
        catAudio.playTreatFinish();
        this.squashSpring.kick(-0.85);
        for (const side of [-1, 0, 1] as const) {
          this.fxParticles.push({
            kind: side === 0 ? 'sparkle' : 'heart',
            x: mouth.x + side * 38,
            y: mouth.y - 24 - (side === 0 ? 14 : 0),
            vx: side * 24,
            vy: -44,
            size: side === 0 ? 13 : 14,
            createdAt: now,
            lifetime: 1450,
          });
        }
        this.emitTreatStatus(true);
      }
    } else if (nearMouth) {
      this.treatNearTime += dt;
      if (this.treatNearTime > 3.0 && now > this.treatSwatUntil + 1400) {
        this.treatSwatUntil = now + 950;
        this.treatSwatSide = this.treatGoalX < mouth.x ? -1 : 1;
        this.treatNearTime = 1.2;
        catAudio.playTreatSwat();
        this.squashSpring.kick(0.55);
        this.fxParticles.push({
          kind: 'sparkle',
          x: this.treatTipX,
          y: this.treatTipY - 12,
          vx: this.treatSwatSide * 18,
          vy: -22,
          size: 11,
          createdAt: now,
          lifetime: 550,
        });
      }
      this.treatPhase = now < this.treatSwatUntil ? 'impatient' : 'approach';
    } else {
      this.treatNearTime = Math.max(0, this.treatNearTime - dt * 1.4);
      this.treatPhase = now < this.treatSwatUntil ? 'impatient' : 'tracking';
    }

    if (this.treatPhase === 'afterglow') {
      this.treatLickPhase = (this.treatLickPhase + dt * 7.8) % (Math.PI * 200);
    } else if (this.treatPhase !== 'licking') {
      this.treatPawBouncePhase = (this.treatPawBouncePhase + dt * (this.treatPhase === 'approach' ? 9.5 : 6.4)) % (Math.PI * 2);
      this.treatSniffPhase = (this.treatSniffPhase + dt * 13.0) % (Math.PI * 2);
    }

    const isLicking = this.treatPhase === 'licking';
    const isAfterglow = this.treatPhase === 'afterglow';
    const isImpatient = this.treatPhase === 'impatient';
    this.treatLickAmt += ((isLicking ? 1 : 0) - this.treatLickAmt) * rate(isLicking ? 18 : 12);
    this.treatBlissAmt += ((isLicking || isAfterglow ? 1 : 0) - this.treatBlissAmt) * rate(12);
    this.treatImpatientAmt += ((isImpatient ? 1 : 0) - this.treatImpatientAmt) * rate(16);
    const wantPop = isAfterglow ? 0 : 1;
    this.treatPopScale += (wantPop - this.treatPopScale) * rate(wantPop ? 18 : 14);

    const follow = rate(isLicking ? 24 : 20);
    this.treatTipX += (this.treatGoalX - this.treatTipX) * follow;
    this.treatTipY += (this.treatGoalY - this.treatTipY) * follow;
    if (isImpatient) {
      const swatWave = Math.sin(Math.max(0, Math.min(1, (this.treatSwatUntil - now) / 950)) * Math.PI);
      this.treatTipX += this.treatSwatSide * swatWave * 4.5;
    }

    if (prevPhase !== this.treatPhase || isLicking) {
      this.emitTreatStatus(prevPhase !== this.treatPhase);
    }
  }

  private drawTreatStick2D(ctx: CanvasRenderingContext2D): void {
    if (this.treatPopScale <= 0.01) return;
    const spec = TREAT_FLAVORS[this.treatFlavor];
    const mouth = this.getTreatMouth2D();
    const onLeft = this.treatTipX < mouth.x - 20;
    const angle = onLeft ? Math.PI - 0.56 : 0.56;
    const rem = Math.max(0.08, Math.min(1, this.treatAmount));
    const bodyLen = 28 + rem * 68;
    const isLicking = this.treatPhase === 'licking';
    const lickBite = isLicking ? 0.5 + 0.5 * Math.sin(this.treatLickPhase) : 0;

    ctx.save();
    ctx.translate(this.treatTipX, this.treatTipY);
    ctx.scale(this.treatPopScale, this.treatPopScale);
    ctx.rotate(angle);

    // 1) Organic creamy meat-puree dollop right at the torn spout (x = 0)
    if (this.treatAmount > 0.01) {
      const ps = isLicking ? 1.02 + 0.20 * (1 - lickBite) : this.treatSqueezing ? 1.14 : 0.86;
      ctx.save();
      ctx.scale(ps, ps);
      ctx.fillStyle = spec.pureeColor;
      ctx.strokeStyle = '#8d6d4f';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.ellipse(-1.5, 0.4, 7.8, 5.4, -0.06, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Subtle organic meat-paste micro-specks + soft moist highlight
      ctx.fillStyle = spec.pureeSpeck;
      ctx.globalAlpha = 0.42;
      ctx.beginPath();
      ctx.arc(-3.5, 1.6, 1.1, 0, Math.PI * 2);
      ctx.arc(0.8, -1.2, 0.9, 0, Math.PI * 2);
      ctx.arc(-0.8, 2.2, 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = spec.pureeHighlight;
      ctx.beginPath();
      ctx.ellipse(-3.6, -1.8, 2.8, 1.4, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2) Torn brushed-aluminum foil collar
    ctx.fillStyle = this.cachedLinearGradient('treat:foil', 4, -9, 4, 9, [
      [0.0, '#eef2f6'],
      [0.5, '#cfd6df'],
      [1.0, '#adb6c2'],
    ]);
    ctx.strokeStyle = '#5b6472';
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(4, -4.8);
    ctx.lineTo(13, -9.2);
    ctx.lineTo(13, 9.2);
    ctx.lineTo(4, 4.8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 3) Refined Japanese matte-satin Churu sachet (creamy pearl-ivory upper half + muted gourmet lower flavor half!)
    const tracePouch = () => {
      ctx.beginPath();
      ctx.moveTo(13, -10.2);
      ctx.lineTo(13 + bodyLen, -12.0);
      ctx.lineTo(13 + bodyLen, 12.0);
      ctx.lineTo(13, 10.2);
      ctx.closePath();
    };
    ctx.save();
    tracePouch();
    ctx.clip();

    // Matte ivory base
    ctx.fillStyle = spec.pouchBase;
    ctx.fillRect(12, -14, bodyLen + 4, 28);

    // Subtle pastel flavor collar near nozzle
    ctx.fillStyle = spec.tubePrimary;
    ctx.fillRect(12, -13, 8, 26);

    // Muted gourmet flavor lower half (tail side)
    const splitX = 13 + bodyLen * 0.46;
    ctx.fillStyle = this.cachedLinearGradient(
      `treat:flavor:${spec.tubeLight}|${spec.tubePrimary}|${spec.tubeDark}`,
      0,
      -12,
      0,
      12,
      [
        [0.0, spec.tubeLight],
        [0.36, spec.tubePrimary],
        [1.0, spec.tubeDark],
      ],
    );
    ctx.fillRect(splitX, -14, bodyLen, 28);

    // Brushed champagne-gold hairline divider & label pill
    ctx.fillStyle = spec.stripeColor;
    ctx.fillRect(splitX - 2.2, -14, 2.6, 28);
    ctx.fillRect(19.5, -14, 1.8, 28);

    if (bodyLen > 42) {
      // Minimal flavor pill on the creamy ivory half
      const pillCx = (21 + splitX - 2) * 0.5;
      ctx.fillStyle = spec.tubePrimary;
      this.roundRect(ctx, pillCx - 11, -5.2, 22, 10.4, 5.0);
      ctx.fill();
      ctx.fillStyle = '#fffaf2';
      ctx.font = '700 6.4px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.shortName.slice(0, 2), pillCx, 0.3);
    }

    // Subtle satin foil highlight & flat heat-seal borders along top/bottom
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.fillRect(13, -7.8, bodyLen, 3.0);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.10)';
    ctx.fillRect(13, 6.2, bodyLen, 5.8);
    ctx.restore();

    tracePouch();
    ctx.strokeStyle = '#3d3938';
    ctx.lineWidth = 1.45;
    ctx.stroke();

    // 4) Ribbed metallic heat-seal / rolled silver foil tail!
    const rollW = 7.5 + (1 - rem) * 5.2;
    ctx.fillStyle = this.cachedLinearGradient('treat:crimp', 0, -13, 0, 13, [
      [0.0, '#e8ecf2'],
      [0.5, '#cbd2dc'],
      [1.0, '#9fa8b6'],
    ]);
    ctx.strokeStyle = '#4f5765';
    ctx.lineWidth = 1.35;
    this.roundRect(ctx, 12.5 + bodyLen, -13.2, rollW, 26.4, 3.2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(72, 80, 94, 0.35)';
    ctx.lineWidth = 0.9;
    for (let gy = -9; gy <= 9; gy += 3.6) {
      ctx.beginPath();
      ctx.moveTo(14.0 + bodyLen, gy);
      ctx.lineTo(11.0 + bodyLen + rollW, gy);
      ctx.stroke();
    }

    ctx.restore();
  }

  public getLogicalSize(): { w: number; h: number } {
    return { w: this.logicalW, h: this.logicalH };
  }

  public setTailKeyConfig(mode: TailKeyMode, keyIds: readonly string[]): void {
    const valid: TailKeyMode =
      mode === 'custom' || mode === 'edge' || mode === 'off' ? mode : 'smart';
    this.tailKeyMode = valid;
    this.tailKeyIdSet = new Set(
      (Array.isArray(keyIds) ? keyIds : []).map((id) => String(id).trim().toLowerCase()).filter(Boolean),
    );
    if (this.tailKeyMode === 'off') {
      this.catTail.active = false;
      this.catTail.heldVks.clear();
      this.catTailHeldAt.clear();
    }
    this.wakeAction();
  }

  public setTailPickerActive(active: boolean, selection?: ReadonlySet<string>): void {
    this.tailPickerActive = Boolean(active);
    this.tailPickerSelection = this.tailPickerActive ? selection ?? null : null;
    if (!this.tailPickerActive) {
      this.tailPickerHoverId = null;
    }
    this.wakeAction();
  }

  public setTailPickerHover(specId: string | null): void {
    if (this.tailPickerHoverId !== specId) {
      this.tailPickerHoverId = specId;
      this.wakeAction();
    }
  }

  private getTailTargetPoint(spec: KeySpec): Vec2 {
    if (spec.id === 'space') {
      const isCatFacing = this.keyboardOrientation === 'cat';
      const spaceU = isCatFacing
        ? spec.uStart + spec.uWidth * 0.24
        : spec.uStart + spec.uWidth * 0.76;
      const rY = spec.rowY ?? spec.row;
      return this.clampToKeyboardSurface(this.projectKeyboardPoint(spaceU, rY + 0.50));
    }
    return this.clampToKeyboardSurface(this.getKeyWorldCenter(spec));
  }

  public previewTailTap(specId: string): void {
    const layout = getKeyboardLayout(this.keyboardLayout);
    const spec = layout.keys.find((k) => k.id === specId);
    if (!spec) return;
    const now = performance.now();
    this.wakeCat(now);
    const anim = this.keyAnims.get(spec.id);
    if (anim) {
      anim.pressAmount = 1;
      anim.lastHitAt = now;
    }
    const targetPt = this.getTailTargetPoint(spec);
    if (this.isAnimeSprite2DBreed()) {
      this.activeAnimeRenderer().triggerTailPreview(targetPt, this.buildDaFeiYuLayout());
      return;
    }
    if (!this.catTail.active && this.catTail.reach < 0.08) {
      const hipRight = this.spinePoint(0.84, 0);
      this.catTail.tipX = hipRight.x + 126;
      this.catTail.tipY = hipRight.y - 37;
    }
    this.catTail.active = true;
    this.catTail.targetX = targetPt.x;
    this.catTail.targetY = targetPt.y;
    this.catTail.tapAt = now;
    this.catTail.patAt = now;
    this.catTail.releaseAt = now + 220;
    this.catTail.impactSquash = 1.0;
    this.kbBounce = Math.min(1, this.kbBounce + 0.35);
    this.squashSpring.kick(0.9);
  }

  private getViewportTransform(): { offsetX: number; offsetY: number; uniformScale: number } {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    if (this.embedded) {
      const baseFit = Math.min((cw * 0.86) / this.logicalW, (ch * 0.86) / this.logicalH);
      const effectiveMul =
        this.renderScale <= 1.0 ? this.renderScale : 1.0 + (this.renderScale - 1.0) * 0.30;
      const uniformScale = baseFit * effectiveMul;
      const drawW = this.logicalW * uniformScale;
      const drawH = this.logicalH * uniformScale;
      return {
        offsetX: (cw - drawW) * 0.5,
        offsetY: (ch - drawH) * 0.52,
        uniformScale,
      };
    }
    const parent = this.canvas.parentElement;
    const stageCssW = Math.max(
      1,
      parent?.clientWidth || this.canvas.clientWidth || window.innerWidth,
    );
    return computeDesktop2DViewportTransform({
      canvasWidth: cw,
      canvasHeight: ch,
      stageCssWidth: stageCssW,
      logicalWidth: this.logicalW,
      logicalHeight: this.logicalH,
      renderScale: this.renderScale,
    });
  }

  public getKeyboardClientBounds(): DOMRect {
    const rect = this.canvas.getBoundingClientRect();
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    const scaleX = rect.width / this.canvas.width;
    const scaleY = rect.height / this.canvas.height;
    const sin = Math.abs(Math.sin(this.kbTiltRad));
    const cos = Math.abs(Math.cos(this.kbTiltRad));
    const halfWidth = this.kbWidth * KEYBOARD_HIT_HALF_WIDTH_RATIO;
    const halfHeight = this.kbHeight * KEYBOARD_HIT_HALF_HEIGHT_RATIO;
    const boundX = (halfWidth * cos + halfHeight * sin) * uniformScale;
    const boundY = (halfWidth * sin + halfHeight * cos) * uniformScale;
    const centerX = offsetX + this.kbCenterX * uniformScale;
    const centerY = offsetY + this.kbCenterY * uniformScale;
    return new DOMRect(
      rect.left + (centerX - boundX) * scaleX,
      rect.top + (centerY - boundY) * scaleY,
      2 * boundX * scaleX,
      2 * boundY * scaleY,
    );
  }

  public hitTestKeyAtClientPoint(clientX: number, clientY: number): KeySpec | null {
    if (
      !this.tailPickerActive &&
      (this.privacyMode || this.gamepadActive || this.peekAmount > 0.35 || this.isDragging)
    ) {
      return null;
    }
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const scaleX = this.canvas.width / rect.width;
    const scaleY = this.canvas.height / rect.height;
    const canvasX = (clientX - rect.left) * scaleX;
    const canvasY = (clientY - rect.top) * scaleY;
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    if (uniformScale <= 0.001) return null;

    const lx = (canvasX - offsetX) / uniformScale;
    const ly = (canvasY - offsetY) / uniformScale;

    const dx = lx - this.kbCenterX;
    const dy = ly - (this.kbCenterY + this.kbBounce * 1.1 + this.deskHopY);
    const cos = Math.cos(-this.kbTiltRad);
    const sin = Math.sin(-this.kbTiltRad);
    const kx = dx * cos - dy * sin;
    const ky = dx * sin + dy * cos;

    const padX = 7;
    const padY = 6;
    const innerW = this.kbWidth - padX * 2;
    const innerH = this.kbHeight - padY * 2;
    if (
      Math.abs(kx) > this.kbWidth * KEYBOARD_HIT_HALF_WIDTH_RATIO ||
      Math.abs(ky) > this.kbHeight * KEYBOARD_HIT_HALF_HEIGHT_RATIO
    ) {
      return null;
    }

    const layout = getKeyboardLayout(this.keyboardLayout);
    const isCatFacing = this.keyboardOrientation === 'cat';
    const isCompactWide = this.keyboardLayout === '108' || this.keyboardLayout === '98';
    const rowH = innerH / layout.totalRows;
    const unitW = innerW / layout.totalUnits;
    const gap = isCompactWide ? 0.85 : 0.9;
    const hitPad = 0.75;

    for (const key of layout.keys) {
      const rY = key.rowY ?? key.row;
      const rSpan = key.rowSpan ?? 1;
      const screenRowTop = isCatFacing ? layout.totalRows - (rY + rSpan) : rY;
      const screenUStart = isCatFacing
        ? layout.totalUnits - (key.uStart + key.uWidth)
        : key.uStart;
      const rowCenterFrac = (screenRowTop + rSpan * 0.5) / layout.totalRows;
      const depthScale = 0.94 + rowCenterFrac * 0.09;

      const rawX = -innerW / 2 + screenUStart * unitW + gap * 0.5;
      const rawW = key.uWidth * unitW - gap;
      const x = rawX * depthScale;
      const w = rawW * depthScale;
      const y = -innerH / 2 + screenRowTop * rowH + gap * 0.5;
      const h = rSpan * rowH - gap - 0.8;

      if (
        kx >= x - hitPad &&
        kx <= x + w + hitPad &&
        ky >= y - hitPad &&
        ky <= y + h + hitPad
      ) {
        return key;
      }
    }
    return null;
  }

  public clientToLogical(clientX: number, clientY: number): Vec2 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    const scaleX = this.canvas.width / rect.width;
    const scaleY = this.canvas.height / rect.height;
    const canvasX = (clientX - rect.left) * scaleX;
    const canvasY = (clientY - rect.top) * scaleY;
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    if (uniformScale <= 0.001) return null;
    const rawX = (canvasX - offsetX) / uniformScale;
    const rawY = (canvasY - offsetY) / uniformScale;
    if (this.peekAmount > 0.01) {
      // Inverse of peek render transform: translate(pivot+tx, pivot+ty) * rotate(rot) * translate(-pivot)
      const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
      const dx = rawX - (pivotX + tx);
      const dy = rawY - (pivotY + ty);
      const cos = Math.cos(-rot);
      const sin = Math.sin(-rot);
      return {
        x: pivotX + dx * cos - dy * sin,
        y: pivotY + dx * sin + dy * cos,
      };
    }
    return { x: rawX, y: rawY };
  }

  public setPeekEdge(edge: PeekEdge): void {
    const next: PeekEdge = edge === 'left' || edge === 'right' ? edge : 'none';
    const hadPreview = this.peekPreviewEdge !== 'none';
    this.peekPreviewEdge = 'none';
    if (next !== this.peekEdge) {
      this.peekEdge = next;
      if (next !== 'none') {
        this.peekVisualEdge = next;
        this.isCross = false;
        this.annoy = 0;
        this.idleAct = null;
        this.asleep = false;
        this.peekSpring.kick(1.4);
      } else {
        this.squashSpring.kick(2.6);
        catAudio.playSoftLand();
      }
      this.wakeAction();
    } else if (hadPreview) {
      this.wakeAction();
    }
  }

  /** Live drag preview: cat preemptively tucks desk & peeks its head while still dragged at a screen edge (Option 2, no neon bar!). */
  public setPeekPreview(edge: PeekEdge): void {
    const next: PeekEdge = edge === 'left' || edge === 'right' ? edge : 'none';
    if (next !== this.peekPreviewEdge) {
      this.peekPreviewEdge = next;
      if (next !== 'none') {
        this.peekVisualEdge = next;
        this.earPerkSpring.kick(1.6);
      }
      this.wakeAction();
    }
  }

  public getPeekEdge(): PeekEdge {
    return this.peekEdge;
  }

  private getDafeiyuPivotX(): number {
    return this.keyboardLayout === '108' ? 268 : this.keyboardLayout === '98' ? 232 : 192;
  }

  private computePeekTransform2D(): { tx: number; ty: number; rot: number; pivotX: number; pivotY: number } {
    const p = Math.max(0, Math.min(1, this.peekAmount));
    const isDafeiyu = this.isAnimeSprite2DBreed();
    const headY = this.catTopY + 0.24 * this.catHeight;
    const pivotX = isDafeiyu ? this.getDafeiyuPivotX() : this.catCenterX;
    const pivotY = isDafeiyu ? 176 : headY;
    if (p <= 0.001) {
      return { tx: 0, ty: 0, rot: 0, pivotX, pivotY };
    }
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    const s = Math.max(0.001, uniformScale);
    const leftEdge = -offsetX / s;
    const rightEdge = (this.canvas.width - offsetX) / s;
    const topEdge = -offsetY / s;
    const bottomEdge = (this.canvas.height - offsetY) / s;
    const midY = (topEdge + bottomEdge) * 0.5;
    const extraPop = this.peekHover * 14;
    const edgeInset = isDafeiyu ? 64 : 44;
    const tiltRad = isDafeiyu ? 1.18 : 1.28;

    let goalTx = 0;
    let goalTy = 0;
    let goalRot = 0;
    if (this.peekVisualEdge === 'left') {
      // Sideways wall-peek from the left edge: torso tucks cleanly off-edge, ONLY head, BOTH ears/hood & gripping paws/hands show!
      goalTx = leftEdge + edgeInset + extraPop - pivotX;
      goalTy = midY - pivotY;
      goalRot = tiltRad;
    } else {
      // Mirrored sideways wall-peek from the right edge!
      goalTx = rightEdge - edgeInset - extraPop - pivotX;
      goalTy = midY - pivotY;
      goalRot = -tiltRad;
    }
    return {
      tx: goalTx * p,
      ty: goalTy * p,
      rot: goalRot * p,
      pivotX,
      pivotY,
    };
  }

  /** Transform a cat-local logical point into visible viewport CSS pixels (accounts for peek edge transform). */
  public logicalToCssPoint(lx: number, ly: number): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return null;
    let vx = lx;
    let vy = ly;
    if (this.peekAmount > 0.01) {
      const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
      const dx = lx - pivotX;
      const dy = ly - pivotY;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      vx = pivotX + tx + dx * cos - dy * sin;
      vy = pivotY + ty + dx * sin + dy * cos;
    }
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    const cx = offsetX + vx * uniformScale;
    const cy = offsetY + vy * uniformScale;
    return {
      x: (cx / Math.max(1, this.canvas.width)) * rect.width,
      y: (cy / Math.max(1, this.canvas.height)) * rect.height,
    };
  }

  public getCatHitZonesLogical(): {
    nose: { x: number; y: number; rx: number; ry: number };
    chin: { x: number; y: number; rx: number; ry: number };
    head: { x: number; y: number; rx: number; ry: number };
    body: { x: number; y: number; rx: number; ry: number };
    tailPts: Vec2[];
  } {
    if (this.isAnimeSprite2DBreed()) {
      const pivotX = this.getDafeiyuPivotX();
      return {
        nose: { x: pivotX, y: 204, rx: 18, ry: 15 },
        chin: { x: pivotX, y: 232, rx: 32, ry: 18 },
        head: { x: pivotX, y: 176, rx: 94, ry: 104 },
        body: { x: pivotX, y: 288, rx: 74, ry: 60 },
        tailPts: [],
      };
    }
    const breath = Math.sin(this.breathPhase) * (1.0 + this.sleepAmount * 0.65);
    const headPt = this.spinePoint(0.24, breath);
    const wShift = this.faceTurnX * 0.72;
    const cos = Math.cos(this.headTilt);
    const sin = Math.sin(this.headTilt);
    const rotHead = (lx: number, ly: number): Vec2 => ({
      x: headPt.x + lx * cos - ly * sin,
      y: headPt.y + lx * sin + ly * cos,
    });
    const noseC = rotHead(wShift, 11);
    const chinC = rotHead(wShift * 0.75, 41);
    const headC = rotHead(0, -14);
    const torsoC = this.spinePoint(0.72, breath);
    return {
      nose: { x: noseC.x, y: noseC.y, rx: 34, ry: 28 },
      chin: { x: chinC.x, y: chinC.y, rx: 35, ry: 19 },
      head: { x: headC.x, y: headC.y, rx: 58, ry: 38 },
      body: { x: torsoC.x, y: torsoC.y, rx: 68, ry: 56 },
      tailPts: this.liveTailCurvePts,
    };
  }

  public hitTestCatZoneLogical(lx: number, ly: number): CatHitZone {
    if (this.isAnimeSprite2DBreed()) {
      if (this.peekAmount > 0.35) {
        const pivotX = this.getDafeiyuPivotX();
        const pivotY = 176;
        const dx = (lx - pivotX) / 94;
        const dy = (ly - pivotY) / 104;
        if (dx * dx + dy * dy <= 1.0) {
          return 'head';
        }
      }
      return null;
    }
    const z = this.getCatHitZonesLogical();
    const inEllipse = (c: { x: number; y: number; rx: number; ry: number }) => {
      const dx = (lx - c.x) / c.rx;
      const dy = (ly - c.y) / c.ry;
      return dx * dx + dy * dy <= 1.0;
    };
    if (inEllipse(z.nose)) return 'nose';
    if (!this.customSkin?.tailHidden && this.peekAmount < 0.55 && z.tailPts.length > 0) {
      const hitPts = (pts: readonly Vec2[], rad: number) => {
        for (let i = 0; i < pts.length; i++) {
          const pt = pts[i];
          if (Math.hypot(lx - pt.x, ly - pt.y) <= rad) return true;
          if (i > 0) {
            const prev = pts[i - 1];
            const dx = pt.x - prev.x;
            const dy = pt.y - prev.y;
            const lenSq = dx * dx + dy * dy;
            const proj = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((lx - prev.x) * dx + (ly - prev.y) * dy) / lenSq)) : 0;
            if (Math.hypot(lx - (prev.x + dx * proj), ly - (prev.y + dy * proj)) <= rad) return true;
          }
        }
        return false;
      };
      if (
        hitPts(z.tailPts, 36) ||
        (this.tailLastPokePts.length > 0 && performance.now() - this.tailLastPokeAt < 3000 && hitPts(this.tailLastPokePts, 42))
      ) {
        return 'tail';
      }
    }
    if (inEllipse(z.chin)) return 'chin';
    if (inEllipse(z.head)) return 'head';
    if (inEllipse(z.body)) return 'body';
    return null;
  }

  public hitTestCatZoneAtClientPoint(clientX: number, clientY: number): CatHitZone {
    const pt = this.clientToLogical(clientX, clientY);
    if (!pt) return null;
    return this.hitTestCatZoneLogical(pt.x, pt.y);
  }

  public setNameTag(config: Partial<CatNameTagConfig>): void {
    this.nameTag2d.setConfig(config);
    this.wakeAction();
  }

  public getNameTagConfig(): Readonly<CatNameTagConfig> {
    return this.nameTag2d.getConfig();
  }

  public hitTestNameTagAtClientPoint(clientX: number, clientY: number): boolean {
    const pt = this.clientToLogical(clientX, clientY);
    if (!pt) return false;
    return this.nameTag2d.hitTestLogical(pt.x, pt.y);
  }

  public callCatByName(): void {
    if (this.privacyMode) return;
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.squashSpring.kick(2.0);
    this.earTwitchLeft = 1;
    this.earTwitchRight = 0.85;
    this.curiousUntil = now + 2800;
    this.nameTag2d.triggerGlint();
    this.nameTag2d.kick(1.15);
    const head = this.spinePoint(0.20, 0);
    for (const s of [-1, 1] as const) {
      this.fxParticles.push({
        kind: 'heart',
        x: head.x + s * 42,
        y: head.y - 34,
        vx: s * 14,
        vy: -42,
        size: 13,
        createdAt: now,
        lifetime: 1050,
      });
      this.fxParticles.push({
        kind: 'sparkle',
        x: head.x - s * 54,
        y: head.y - 16,
        vx: -s * 8,
        vy: -24,
        size: 11,
        createdAt: now,
        lifetime: 780,
      });
    }
    this.wakeAction();
  }

  public onCatTapAtClientPoint(clientX: number, clientY: number): CatHitZone {
    if (this.treatActive) return null;
    const zone = this.hitTestCatZoneAtClientPoint(clientX, clientY);
    if (!zone || this.privacyMode) return zone;
    this.applyRemoteTap(zone);
    return zone;
  }

  public applyRemoteTap(zone: PetTapZone): void {
    if (!zone || this.privacyMode || this.treatActive) return;
    if (zone === 'tail') {
      this.triggerTailPokeDemo();
    } else if (zone === 'nose' || zone === 'head' || zone === 'chin') {
      if (this.isAnimeSprite2DBreed()) {
        this.wakeCat(performance.now(), 'gentle');
        this.petEnergy = Math.max(this.petEnergy, 0.72);
        this.squashSpring.kick(1.2);
        this.wakeAction();
      } else {
        // Hover-rub handles petting/chin-scratch; direct click on face/head immediately triggers cross-eyed boop!
        this.triggerBoopDemo();
      }
    } else if (zone === 'body') {
      this.wakeCat(performance.now(), 'gentle');
      this.squashSpring.kick(1.8);
      if (Math.random() < 0.5) this.earTwitchLeft = 1;
      else this.earTwitchRight = 1;
      this.wakeAction();
    }
  }

  public applyRemotePet(zone: 'head' | 'chin', _petX = 0): void {
    if (this.privacyMode || this.treatActive) return;
    const now = performance.now();
    if (zone === 'chin' && !this.isAnimeSprite2DBreed()) {
      this.chinScratchEnergy = Math.min(1.4, Math.max(this.chinScratchEnergy + 0.42, 0.92));
      this.nextHeartAt = Math.min(this.nextHeartAt, now + 140);
    } else {
      this.petEnergy = Math.min(1, Math.max(this.petEnergy + 0.34, 0.72));
      if (this.petEnergy > 0.55) {
        this.hadHeartyPet = true;
      }
    }
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.wakeAction(now);
  }

  public setDragging(dragging: boolean, velX = 0): void {
    const now = performance.now();
    const wasActive = this.isDragging || now < this.scruffDemoUntil;
    this.isDragging = Boolean(dragging);
    if (dragging) {
      this.scruffDemoUntil = -10000;
      this.wakeCat(now, 'gentle');
      this.wakeAt = -10000;
      this.isCross = false;
      this.annoy = 0;
      this.idleAct = null;
      this.curiousUntil = -10000;
      this.tailYowlStartAt = -10000;
      this.tailYowlAmount = 0;
      this.tailYowlWidth = 1;
      this.scruffDragVelX = Math.max(-2.8, Math.min(2.8, velX));
      if (!wasActive) {
        this.resetScruffShakeDetector();
        this.scruffSpring.kick(2.6);
        this.scruffSwingSpring.kick((Math.random() < 0.5 ? -1 : 1) * 1.9);
      }
      this.wakeAction(now);
    } else {
      this.scruffDemoUntil = -10000;
      this.scruffDragVelX = 0;
      this.resetScruffShakeDetector();
      if (wasActive && this.scruffAmount > 0.22) {
        this.onScruffLand(now);
      }
      this.wakeAction(now);
    }
  }

  public updateDragVelocity(velX: number, velY = 0): void {
    if (!this.isDragging) return;
    const clampedX = Math.max(-2.8, Math.min(2.8, velX));
    const clampedY = Math.max(-2.8, Math.min(2.8, velY));
    this.scruffDragVelX = this.scruffDragVelX * 0.40 + clampedX * 0.60;
    this.scruffSwingSpring.kick(-clampedX * 2.1);
    if (!this.isAnimeSprite2DBreed() && !this.privacyMode) {
      this.recordScruffShake(clampedX, clampedY, performance.now());
    }
    this.wakeAction();
  }

  private resetScruffShakeDetector(): void {
    this.scruffShakeXDir = 0;
    this.scruffShakeXOpp = 0;
    this.scruffShakeXTimes = [];
    this.scruffShakeYDir = 0;
    this.scruffShakeYOpp = 0;
    this.scruffShakeYTimes = [];
    this.scruffShakeLastAt = -10000;
  }

  private recordScruffShake(velX: number, velY: number, now: number): void {
    if (now - this.scruffShakeLastAt > 700) {
      this.scruffShakeXDir = 0;
      this.scruffShakeXOpp = 0;
      this.scruffShakeYDir = 0;
      this.scruffShakeYOpp = 0;
    }
    this.scruffShakeLastAt = now;

    const checkAxis = (
      vel: number,
      dir: -1 | 0 | 1,
      opp: number,
      times: number[],
    ): { dir: -1 | 0 | 1; opp: number; times: number[]; triggered: boolean } => {
      const mag = Math.abs(vel);
      if (mag < 0.08) return { dir, opp, times, triggered: false };
      const sign: -1 | 1 = vel > 0 ? 1 : -1;
      if (dir === 0) {
        const nextOpp = opp + mag;
        if (nextOpp >= 0.80) return { dir: sign, opp: 0, times, triggered: false };
        return { dir: 0, opp: nextOpp, times, triggered: false };
      }
      if (sign === dir) {
        return { dir, opp: Math.max(0, opp - mag * 0.5), times, triggered: false };
      }
      const nextOpp = opp + mag;
      if (nextOpp >= 1.15) {
        const lastTs = times.length > 0 ? times[times.length - 1] : -10000;
        const recent = times.filter((ts) => now - ts <= 2400);
        if (now - lastTs >= 90) {
          recent.push(now);
        }
        const triggered = recent.length >= 3;
        return {
          dir: sign,
          opp: 0,
          times: triggered ? recent.slice(-2) : recent,
          triggered,
        };
      }
      return { dir, opp: nextOpp, times, triggered: false };
    };

    const rx = checkAxis(velX, this.scruffShakeXDir, this.scruffShakeXOpp, this.scruffShakeXTimes);
    this.scruffShakeXDir = rx.dir;
    this.scruffShakeXOpp = rx.opp;
    this.scruffShakeXTimes = rx.times;

    const ry = checkAxis(velY, this.scruffShakeYDir, this.scruffShakeYOpp, this.scruffShakeYTimes);
    this.scruffShakeYDir = ry.dir;
    this.scruffShakeYOpp = ry.opp;
    this.scruffShakeYTimes = ry.times;

    if (rx.triggered || ry.triggered) {
      this.triggerDizzyDemo(3800);
      this.onInteractionSync?.({ kind: 'emotion', emotion: 'dizzy', source: 'desktop' });
    }
  }

  private onScruffLand(now: number): void {
    this.wakeAction(now);
    if (now < this.dizzyUntil) {
      this.dizzyUntil = Math.max(this.dizzyUntil, now + 2800);
    }
    this.squashSpring.kick(4.6);
    this.deskHopSpring.kick(-16);
    catAudio.playSoftLand();
    const basePt = this.spinePoint(1.0, 0);
    for (const s of [-1, 1] as const) {
      this.fxParticles.push({
        kind: 'dust',
        x: basePt.x + s * 44,
        y: basePt.y - 2,
        vx: s * 42,
        vy: -16 - Math.random() * 10,
        size: 6.2,
        createdAt: now,
        lifetime: 440,
      });
    }
  }

  public getStateSummary(): { mood: string; activeIdle: string | null; peekEdge: PeekEdge } {
    const now = performance.now();
    const previewActive = this.peekPreviewEdge !== 'none';
    const scruffActive = !previewActive && (this.isDragging || now < this.scruffDemoUntil || this.scruffAmount > 0.35);
    let mood = '平静待机 🐾';
    if (this.privacyMode) mood = '隐私防偷窥 🙈';
    else if (previewActive) {
      mood = this.peekVisualEdge === 'left' ? '松手贴左边偷看 👀' : '松手贴右边偷看 👀';
    } else if (this.dizzyAmount > 0.15) mood = '被晃晕啦 😵‍💫';
    else if (scruffActive) mood = '被拎起后颈皮 🫳';
    else if (this.peekAmount > 0.45) {
      mood = this.peekVisualEdge === 'left' ? '左侧贴边偷看 👀' : '右侧贴边偷看 👀';
    } else if (this.boopAmount > 0.15) mood = '戳鼻头斗鸡眼 🤧';
    else if (this.isCross) mood = '生气飞机耳 💢';
    else if (this.tailGlanceAmount > 0.25) mood = '被戳尾巴警惕 ⚡';
    else if (this.chinAmount > 0.25) mood = '挠下巴超享受 💛';
    else if (this.sleepAmount > 0.5) mood = '打瞌睡 Zzz';
    else if (this.idleAct?.kind === 'doze') mood = '点头钓鱼犯困 😵‍💫';
    else if (this.idleAct?.kind === 'yawn') mood = '打哈欠 🥱';
    else if (this.idleAct?.kind === 'stretch') mood = '伸大懒腰 🐱';
    else if (this.idleAct?.kind === 'groom') mood = '舔爪洗脸 🐾';
    else if (this.idleAct?.kind === 'knead') mood = '键盘踩奶 🍞';
    else if (now < this.curiousUntil) mood = '好奇大圆瞳 ✨';
    else if (this.squintAmount > 0.35) mood = '摸头呼噜中 💛';
    return { mood, activeIdle: this.idleAct?.kind ?? null, peekEdge: this.peekEdge };
  }

  private shouldUseTailForKey(
    spec: KeySpec,
    targetPoint: Vec2,
    activelyMousing: boolean,
    prevAnyKeyAt: number,
    now: number,
  ): boolean {
    if (this.tailKeyMode === 'off' || this.customSkin?.tailHidden) return false;
    if (this.tailKeyMode === 'custom') {
      return this.tailKeyIdSet.has(spec.id);
    }
    if (this.tailKeyMode === 'edge') {
      if (EDGE_PROTECTED_WASD_IDS.has(spec.id)) return false;
      const edgeThresholdX =
        this.keyboardLayout === '108'
          ? this.kbCenterX + this.kbWidth * 0.22
          : this.keyboardLayout === '98'
            ? this.kbCenterX + this.kbWidth * 0.26
            : this.kbCenterX + this.kbWidth * 0.34;
      return targetPoint.x >= edgeThresholdX;
    }

    // 'smart' (第三只手 · 智能忙碌时出尾):
    // 1) Both hands occupied -> tail leaps in as a real third hand for any extra key!
    let leftHeld = 0;
    let rightHeld = 0;
    let rightBusy = false;
    if (this.isAnimeSprite2DBreed()) {
      const busy = this.activeAnimeRenderer().getHandBusyState(now);
      leftHeld = busy.leftHeld;
      rightHeld = busy.rightHeld;
      rightBusy = busy.rightBusy;
    } else {
      for (const h of this.heldKeys.values()) {
        if (h.side === 'left') leftHeld += 1;
        else rightHeld += 1;
      }
      rightBusy =
        rightHeld > 0 || (this.rightPaw.mode === 'poke' && now - this.rightPaw.lastActiveAt < 135);
    }

    const thirdHandBusy =
      (activelyMousing && rightBusy) ||
      (leftHeld > 0 && rightHeld > 0) ||
      leftHeld + rightHeld >= 2;
    if (thirdHandBusy) return true;

    // 2) Satisfying punctuation flourish: tail slaps Enter / Numpad Enter right after typing a burst!
    if (
      (spec.id === 'enter' || spec.id === 'np_ent') &&
      (this.typingEnergy > 0.24 ||
        (now - prevAnyKeyAt < 450 && (this.recentKeyTimes.length >= 2 || this.lastKeySynthetic)))
    ) {
      return true;
    }
    return false;
  }

  private syncLayoutPositions(): void {
    const isBigFish = this.isAnimeSprite2DBreed();
    const isAnimeChibi = this.animeChibi.isActive();
    if (this.keyboardLayout === '108') {
      this.logicalW = 540;
      this.logicalH = 456;
      this.catCenterX = 278;
      this.catTopY = 66;
      this.catBaseY = 292;
      this.kbCenterX = 290;
      this.kbCenterY = 356;
      this.kbWidth = 398;
      this.kbHeight = 96;
      this.kbTiltRad = (2.4 * Math.PI) / 180;
      this.mouseBaseX = isBigFish ? 54 : 46;
      this.mouseBaseY = isBigFish ? 332 : 342;
    } else if (this.keyboardLayout === '98') {
      this.logicalW = 480;
      this.logicalH = 450;
      this.catCenterX = 238;
      this.catTopY = 74;
      this.catBaseY = 300;
      this.kbCenterX = isBigFish ? 264 : 254;
      this.kbCenterY = 355;
      this.kbWidth = 342;
      this.kbHeight = 96;
      this.kbTiltRad = (2.8 * Math.PI) / 180;
      this.mouseBaseX = isAnimeChibi ? 74 : isBigFish ? 62 : 50;
      this.mouseBaseY = isAnimeChibi ? 326 : isBigFish ? 328 : 338;
    } else {
      this.logicalW = 420;
      this.logicalH = 440;
      this.catCenterX = 196;
      this.catTopY = 82;
      this.catBaseY = 308;
      this.kbCenterX = isBigFish ? 234 : 214;
      this.kbCenterY = 353;
      this.kbWidth = 266;
      this.kbHeight = this.keyboardLayout === 'macbook' ? 88 : 74;
      this.kbTiltRad = (3.4 * Math.PI) / 180;
      this.mouseBaseX = isBigFish ? 72 : 54;
      this.mouseBaseY = isBigFish ? 322 : 334;
    }
    if (!this.mouseVisible && !this.tabletActive) {
      this.kbCenterX = this.logicalW * 0.5;
      this.catCenterX = isBigFish ? this.logicalW * 0.5 : this.logicalW * 0.5 - 6;
    } else if (this.pad.enabled && !this.tabletActive) {
      this.kbCenterX += 24;
      const x = this.padCenterX * this.deskWidthScale(this.padCenterY);
      const y = this.padCenterY;
      const c = Math.cos(this.kbTiltRad);
      const s = Math.sin(this.kbTiltRad);
      this.mouseBaseX = this.kbCenterX + c * x - s * y;
      this.mouseBaseY = this.kbCenterY + s * x + c * y;
    }
    this.peekTransform = this.computePeekTransform2D();
  }

  private resolveAppearance(
    breedId: string,
    skin?: CatSkinConfig | null,
  ): { breed: CatBreed; customSkin: ResolvedSkin | null; species: 'cat' | 'other' } {
    if (breedId === 'dafeiyu') {
      return { breed: breedId, customSkin: null, species: 'other' };
    }
    if (breedId === 'naiwa') {
      // Naiwa is strictly 3D-only; if WebGL fallback forces the 2D engine, fall back cleanly to black cat.
      return { breed: 'black', customSkin: null, species: 'cat' };
    }
    if ((breedId === 'black' || breedId === 'ragdoll') && (!skin || skin.builtin)) {
      return { breed: breedId, customSkin: null, species: 'cat' };
    }
    if (skin) {
      const resolved = resolveCustomSkin(skin);
      return { breed: 'black', customSkin: resolved, species: 'cat' };
    }
    return { breed: 'black', customSkin: null, species: 'cat' };
  }

  public setCatAppearance(breedId: string, skin?: CatSkinConfig | null): void {
    if (breedId !== 'dafeiyu' && this.catBreed === 'dafeiyu') {
      this.dafeiyu.releaseSprites();
    }
    const resolved = this.resolveAppearance(breedId, skin);
    this.catBreed = resolved.breed;
    this.customSkin = resolved.customSkin;
    this.clearGradCache();
    if (this.customSkin?.tailHidden) {
      this.catTail.active = false;
      this.catTail.heldVks.clear();
      this.tailLastPokePts = [];
      this.liveTailCurvePts = [];
    }
    if (resolved.species === 'other') {
      catAudio.setPurrIntensity(0);
      if (this.treatActive) {
        this.stopTreatMode();
      }
    }
    this.syncLayoutPositions();
    this.wakeAction();
  }

  public setPlazaSprite2D(spec: Sprite2DSpec | null): void {
    const prevAnime = this.animeChibi.isActive();
    const prevKbTheme = this.activePeripheralTheme?.keyboard ?? 'default';
    this.activePeripheralTheme = spec?.peripheralTheme ?? null;

    const badgeUrl = spec?.peripheralTheme?.mouseBadgeDataUrl || '';
    if (badgeUrl !== this.peripheralMouseBadgeUrl) {
      this.peripheralMouseBadgeUrl = badgeUrl;
      if (this.peripheralMouseBadgeImg) {
        this.peripheralMouseBadgeImg.src = '';
        this.peripheralMouseBadgeImg = null;
      }
      if (badgeUrl) {
        const img = new Image();
        img.decoding = 'async';
        if (!badgeUrl.startsWith('data:')) {
          img.crossOrigin = 'anonymous';
        }
        img.onload = () => this.wakeAction();
        img.src = badgeUrl;
        this.peripheralMouseBadgeImg = img;
      }
    }

    if (spec?.animeChibi?.enabled) {
      this.plazaSprite2d.clear();
      this.animeChibi.setSpec(spec);
    } else {
      this.animeChibi.clear();
      this.plazaSprite2d.setSpec(spec);
    }

    if (spec) {
      catAudio.setPurrIntensity(0);
      if (this.treatActive) {
        this.stopTreatMode();
      }
    }
    if (prevAnime !== this.animeChibi.isActive()) {
      this.syncLayoutPositions();
    }
    if (prevKbTheme !== (this.activePeripheralTheme?.keyboard ?? 'default')) {
      this.kbCacheKey = '';
    }
    this.wakeAction();
  }

  public isPlazaSprite2DActive(): boolean {
    return this.plazaSprite2d.isActive() || this.animeChibi.isActive();
  }

  public setHeadphones(active: boolean): void {
    const next = Boolean(active);
    if (next !== this.headphonesOn) {
      this.headphonesOn = next;
      if (next) {
        this.headsetSpring.v += 2.2;
      }
      this.wakeAction();
    }
  }

  public setTabletActive(active: boolean): void {
    const next = Boolean(active);
    if (next !== this.tabletActive) {
      this.tabletActive = next;
      if (!next) {
        this.tabletStrokes.length = 0;
        this.tabletWasDrawing = false;
      }
      this.wakeAction();
    }
  }

  public setMouseVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (this.mouseVisible === next) return;
    this.mouseVisible = next;
    if (!next) {
      this.mouseLeftDown = false;
      this.mouseRightDown = false;
      this.mouseMiddleDown = false;
      this.mouseLeftPress = 0;
      this.mouseRightPress = 0;
      this.mouseMiddlePress = 0;
      this.mouseScrollFlash = 0;
      this.lastMouseMoveAt = -10000;
      this.lastMouseClickAt = -10000;
      this.mouseBadges.length = 0;
      if (this.leftPaw.mode === 'mouse') {
        this.leftPaw.mode = 'idle';
      }
    }
    this.syncLayoutPositions();
    this.wakeAction();
  }

  public setGamepadActive(active: boolean): void {
    const next = Boolean(active);
    if (next !== this.gamepadActive) {
      this.gamepadActive = next;
      if (!next) {
        this.gpTarget = { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: 0 };
        this.gpInputLive = false;
        this.gpLastButtons = 0;
        this.gpLastLtActive = false;
        this.gpLastRtActive = false;
        this.gpBounce = 0;
        this.gpTapL = 0;
        this.gpTapR = 0;
        this.gpTailWasActive = false;
        if (this.catTail.heldVks.size === 0) {
          this.catTail.active = false;
        }
      } else {
        this.squashSpring.kick(1.2);
      }
      this.wakeAction();
    }
  }

  public onGamepadState(state: GamepadInputState): void {
    if (this.fishing2dHook) return;
    const lx = Math.max(-1, Math.min(1, Number(state.lx) || 0));
    const ly = Math.max(-1, Math.min(1, Number(state.ly) || 0));
    const rx = Math.max(-1, Math.min(1, Number(state.rx) || 0));
    const ry = Math.max(-1, Math.min(1, Number(state.ry) || 0));
    const lt = Math.max(0, Math.min(1, Number(state.lt) || 0));
    const rt = Math.max(0, Math.min(1, Number(state.rt) || 0));
    const buttons = (Number(state.buttons) || 0) & 0xffff;
    this.gpTarget = { active: state.active, lx, ly, rx, ry, lt, rt, buttons };

    const hasInput =
      buttons !== 0 ||
      Math.abs(lx) >= 0.04 ||
      Math.abs(ly) >= 0.04 ||
      Math.abs(rx) >= 0.04 ||
      Math.abs(ry) >= 0.04 ||
      lt >= 0.04 ||
      rt >= 0.04;
    this.gpInputLive = hasInput;
    const newlyPressed = buttons & ~this.gpLastButtons;
    const ltNow = lt > 0.18;
    const rtNow = rt > 0.18;
    const ltNew = ltNow && !this.gpLastLtActive;
    const rtNew = rtNow && !this.gpLastRtActive;
    this.gpLastButtons = buttons;
    this.gpLastLtActive = ltNow;
    this.gpLastRtActive = rtNow;
    if ((newlyPressed & (GAMEPAD_BTN.A | GAMEPAD_BTN.B | GAMEPAD_BTN.X | GAMEPAD_BTN.Y | GAMEPAD_BTN.RB)) !== 0 || rtNew) {
      this.gpTapL = 1;
      this.gpBounce = Math.min(1, this.gpBounce + 0.55);
      this.leftPaw.impactSquash = Math.max(this.leftPaw.impactSquash, 0.72);
    }
    if ((newlyPressed & (GAMEPAD_BTN.UP | GAMEPAD_BTN.DOWN | GAMEPAD_BTN.LEFT | GAMEPAD_BTN.RIGHT | GAMEPAD_BTN.LB)) !== 0 || ltNew) {
      this.gpTapR = 1;
      this.gpBounce = Math.min(1, this.gpBounce + 0.55);
      this.rightPaw.impactSquash = Math.max(this.rightPaw.impactSquash, 0.72);
    }
    if (hasInput) {
      const now = performance.now();
      this.gpLastInputAt = now;
      this.wakeCat(now, 'gentle');
      if (newlyPressed !== 0 || ltNew || rtNew) {
        this.squashSpring.kick(0.75);
      }
      this.wakeAction(now);
    }
  }

  public setKeyboardConfig(layout: KeyboardLayoutId, orientation: KeyboardOrientation, white = false): void {
    this.whiteKeyboard = white && layout === 'macbook';
    const nextLayout: KeyboardLayoutId = normalizeKeyboardLayout(layout);
    const nextOrientation: KeyboardOrientation = orientation === 'viewer' ? 'viewer' : 'cat';
    const layoutChanged = this.keyboardLayout !== nextLayout;
    const orientationChanged = this.keyboardOrientation !== nextOrientation;
    this.keyboardLayout = nextLayout;
    this.keyboardOrientation = nextOrientation;

    if (orientationChanged) {
      this.mouseTargetOffsetX = -this.mouseTargetOffsetX;
      this.mouseTargetOffsetY = -this.mouseTargetOffsetY;
      this.tabletTargetPenX = -this.tabletTargetPenX;
      this.tabletTargetPenY = -this.tabletTargetPenY;
    }

    this.syncLayoutPositions();

    if (layoutChanged) {
      for (const anim of this.keyAnims.values()) {
        anim.pressed = false;
        anim.pressAmount = 0;
      }
      this.heldKeys.clear();
      this.catTail.heldVks.clear();
      this.catTailHeldAt.clear();
      this.leftPaw.pos = { x: this.catCenterX - 18, y: this.catBaseY };
      this.leftPaw.target = { x: this.catCenterX - 18, y: this.catBaseY };
      this.rightPaw.pos = { x: this.catCenterX + 18, y: this.catBaseY };
      this.rightPaw.target = { x: this.catCenterX + 18, y: this.catBaseY };
    }
    this.wakeAction();
  }

  private buildDaFeiYuLayout(): DaFeiYuLayout {
    const mx = this.mouseBaseX + this.mouseOffsetX;
    const my = this.mouseBaseY + this.mouseOffsetY;
    // Mouse always stays cat-facing (#92) even when keyboard faces the viewer
    const localBtnX = this.mouseLeftDown ? -6.5 : this.mouseRightDown ? 6.5 : 0;
    const localBtnY = -10.5;
    const ang = this.kbTiltRad + Math.PI;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const padPoint = this.padWorldPoint();
    let cursorPt: { x: number; y: number } | null = null;
    if (this.hasPointerPosition) {
      const rawX = this.cursorRelX * this.logicalW;
      const rawY = this.cursorRelY * this.logicalH;
      if (this.peekAmount > 0.01) {
        const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
        const dx = rawX - (pivotX + tx);
        const dy = rawY - (pivotY + ty);
        const cos = Math.cos(-rot);
        const sin = Math.sin(-rot);
        cursorPt = {
          x: pivotX + dx * cos - dy * sin,
          y: pivotY + dx * sin + dy * cos,
        };
      } else {
        cursorPt = { x: rawX, y: rawY };
      }
    }
    return {
      logicalW: this.logicalW,
      kbCenterX: this.kbCenterX,
      kbCenterY: this.kbCenterY,
      kbWidth: this.kbWidth,
      kbHeight: this.kbHeight,
      kbTiltRad: this.kbTiltRad,
      mouseBtnX: this.pad.enabled && !this.tabletActive ? padPoint.x : mx + localBtnX * c - localBtnY * s,
      mouseBtnY: this.pad.enabled && !this.tabletActive ? padPoint.y : my + localBtnX * s + localBtnY * c,
      cursor: cursorPt,
      mouseNX: this.keyboardOrientation === 'cat' ? 1 - this.lastMouseNX : this.lastMouseNX,
      mouseLeft: this.mouseVisible ? this.mouseLeftDown : false,
      mouseRight: this.mouseVisible ? this.mouseRightDown : false,
      mouseActiveAt: this.mouseVisible ? this.lastMouseMoveAt : -10000,
      mouseClickAt: this.mouseVisible ? this.lastMouseClickAt : -10000,
      petEnergy: this.petEnergy,
      privacyMode: this.privacyMode,
      privacyTypingAt: this.privacyTypingAt,
      is108: this.keyboardLayout === '108',
      keyboardLayout: this.keyboardLayout,
      keyboardOrientation: this.keyboardOrientation,
      peekAmount: Math.max(0, Math.min(1, this.peekAmount)),
      thinkingAmt: this.thinkAmt,
      thinkingPhase: this.thinkPhase,
    };
  }

  // Dynamic logical proportions (65% compact = 420x440; 108-key full-size = 540x456)
  private logicalW = 420;
  private logicalH = 440;
  private lastStageCssW = 420;
  private catCenterX = 196;
  private catTopY = 82;
  private catBaseY = 308;
  private readonly catHeight = 226;

  // Mechanical keyboard deck below the sitting cat
  private kbCenterX = 214;
  private kbCenterY = 353;
  private kbWidth = 266;
  private kbHeight = 74;
  private kbTiltRad = (3.4 * Math.PI) / 180;

  // True-scale white oval mouse / optional drawing tablet to the left of keyboard + optional 2D Pro Gamepad
  private mouseVisible = true;
  private tabletActive = false;
  private gamepadActive = false;
  private fishing2dHook: Fishing2DHook | null = null;
  private fishing2dPose: Fishing2DPose | null = null;
  private gpTarget: GamepadInputState = { lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: 0 };
  private gpSmLx = 0;
  private gpSmLy = 0;
  private gpSmRx = 0;
  private gpSmRy = 0;
  private gpSmLt = 0;
  private gpSmRt = 0;
  private gpBtnAnim = new Float32Array(12);
  private gpLastButtons = 0;
  private gpLastLtActive = false;
  private gpLastRtActive = false;
  private gpLastInputAt = -10000;
  private gpInputLive = false;
  private gpBounce = 0;
  private gpTapL = 0;
  private gpTapR = 0;
  private gpTailWasActive = false;
  private gpTailLastTargetKey = '';
  private gpClock = 0;
  private tabletPenX = 0;
  private tabletPenY = 0;
  private tabletTargetPenX = 0;
  private tabletTargetPenY = 0;
  private tabletStrokes: Array<{ u: number; v: number; at: number; breakLine: boolean }> = [];
  private tabletWasDrawing = false;
  private mouseBaseX = 54;
  private mouseBaseY = 334;
  private mouseStyle: 'classic' | 'critter' = 'classic';
  private critterTailPhase = 0;
  private critterTailLag = 0;
  private critterTailVel = 0;
  private mouseOffsetX = 0;
  private mouseOffsetY = 0;
  private mouseTargetOffsetX = 0;
  private mouseTargetOffsetY = 0;
  private mouseLeftDown = false;
  private mouseRightDown = false;
  private mouseMiddleDown = false;
  private mouseDownAt: Record<'left' | 'right' | 'middle', number> = {
    left: 0,
    right: 0,
    middle: 0,
  };
  private mouseLeftPress = 0;
  private mouseRightPress = 0;
  private mouseMiddlePress = 0;
  private lastMouseClickAt = -10000;
  private mouseScrollFlash = 0;
  private lastMouseMoveAt = -10000;
  private lastMouseNY = 0.5;
  private lastCursorEyeAt = -10000;
  private mouseBadges: Array<{
    id: number;
    label: string;
    color: string;
    x: number;
    y: number;
    createdAt: number;
    lifetime: number;
  }> = [];

  // Cursor & 100% live eye tracking + 2.5D head turn
  private cursorRelX = 0.5;
  private cursorRelY = 0.5;
  private hasPointerPosition = false;
  private cursorOverCat = false;
  private eyeLookX = 0;
  private eyeLookY = 0;
  private faceTurnX = 0;

  // Staggered 240Hz spring hierarchy: eyes fastest (9.5Hz near-critically damped -> liquid silky!) -> ears (5.2Hz) -> head (2.6Hz) -> spine (1.9Hz)
  private eyeXSpring = new Spring(0, 9.5, 0.96);
  private eyeYSpring = new Spring(0, 9.5, 0.96);
  private earPerkSpring = new Spring(0, 5.2, 0.36);
  private headTiltSpring = new Spring(0, 2.6, 0.62);
  private faceTurnSpring = new Spring(0, 2.9, 0.74);
  private spineLeanSpring = new Spring(0, 1.9, 0.72);
  private hunchSpring = new Spring(0, 2.0, 0.68);
  private squashSpring = new Spring(0, 2.6, 0.54);
  private curiousSpring = new Spring(0, 3.8, 0.72);
  private crossSpring = new Spring(0, 1.9, 0.86);
  private deskHopSpring = new Spring(0, 9.2, 0.34);
  private headsetSpring = new Spring(0, 5.4, 0.70);
  private scruffSpring = new Spring(0, 5.0, 0.72);
  private scruffSwingSpring = new Spring(0, 2.9, 0.24);
  private tailRecoilSpring = new Spring(0, 7.6, 0.42);
  private peekSpring = new Spring(0, 4.4, 0.72);
  private peekHoverSpring = new Spring(0, 5.8, 0.74);
  private headphonesOn = false;

  // Alive cat emotional state machine: curious (laser-pointer eyes), sleepy loaf (Zzz), idle fidgets, cross (airplane ears + tail desk-thump!)
  private lastInputAt = performance.now();
  private asleep = false;
  private sleepAmount = 0;
  private breathPhase = 0;
  private tailDriftPhase = 0;
  private wakeAt = -10000;
  private nextZAt = 0;
  private agentThinking = false;
  private thinkWanted = false;
  private thinkAmt = 0;
  private thinkPhase = 0;
  private nextThinkFxAt = 0;
  private pointerSamples: Array<{ t: number; dist: number }> = [];
  private lastPointerSampleX: number | null = null;
  private lastPointerSampleY: number | null = null;
  private lastPointerSampleAt = -10000;
  private curiousUntil = -10000;
  private curiousAmount = 0;
  private annoy = 0;
  private lastPokeAt = -10000;
  private isCross = false;
  private crossSince = -10000;
  private crossCooldownUntil = -10000;
  private crossAmount = 0;
  private crossHuffDir: -1 | 1 = -1;
  private thumpPhase = 0;
  private thumpLift = 0;
  private thumpLash = 0;
  private lastSlamAt = -10000;
  private deskHopY = 0;
  private idleAct: IdleFidget | null = null;
  private nextIdleActAt = performance.now() + 4500;
  private fxParticles: CatFxParticle[] = [];

  // New rich idle vignettes (doze nod-off, yawn, stretch, groom face-wash, biscuit knead)
  private dozeLidClose = 0;
  private dozeNod = 0;
  private dozeJoltFired = false;
  private yawnAmount = 0;
  private stretchAmount = 0;
  private groomAmount = 0;
  private groomLickAmount = 0;
  private groomEarPressLeft = 0;
  private groomEarPressRight = 0;
  private groomSparkleSpawned = false;
  private kneadAmount = 0;
  private kneadPhase = 0;
  private hadHeartyPet = false;
  private petEndedAt = -10000;
  private yawnDoneThisIdle = false;
  private dozeDoneThisIdle = false;

  // New interactive states: scruffed drag + body-zone boop / chin scratch / tail poke
  private isDragging = false;
  private scruffDemoUntil = -10000;
  private scruffAmount = 0;
  private scruffSwing = 0;
  private scruffDragVelX = 0;
  private dizzyUntil = -10000;
  private dizzyAmount = 0;
  private dizzyPhase = 0;
  private dizzyWobblePhase = 0;
  private dizzyStarPhase = 0;
  private lastDizzySfxAt = -10000;
  private scruffShakeXDir: -1 | 0 | 1 = 0;
  private scruffShakeXOpp = 0;
  private scruffShakeXTimes: number[] = [];
  private scruffShakeYDir: -1 | 0 | 1 = 0;
  private scruffShakeYOpp = 0;
  private scruffShakeYTimes: number[] = [];
  private scruffShakeLastAt = -10000;
  private boopStartAt = -10000;
  private boopUntil = -10000;
  private boopAmount = 0;
  private boopCrossEye = 0;
  private boopSneezeFired = false;
  private boopShake = 0;
  private chinScratchEnergy = 0;
  private chinAmount = 0;
  private nextHeartAt = 0;
  private tailRecoil = 0;
  private tailGlanceUntil = -10000;
  private tailGlanceAmount = 0;
  private tailPokeTimes: number[] = [];
  private tailLastPokePts: Vec2[] = [];
  private tailLastPokeAt = -10000;
  private tailYowlStartAt = -10000;
  private tailYowlAmount = 0;
  private tailYowlWidth = 1;
  private liveTailCurvePts: Vec2[] = [];

  // Screen-edge peek mode (cat hides keyboard & torso off-edge, peeking ONLY its head & gripping paws!)
  private peekEdge: PeekEdge = 'none';
  private peekPreviewEdge: PeekEdge = 'none';
  private peekVisualEdge: 'left' | 'right' = 'left';
  private peekAmount = 0;
  private peekHover = 0;
  private peekTransform = { tx: 0, ty: 0, rot: 0, pivotX: 196, pivotY: 136 };

  // Spine-shear deformation state (exact measured flexible cat spine + playful typing body/head sway!)
  private spineLean = 0;    // -1 (mouse lean: head shifts -46px left while hips stay anchored!) .. +1
  private headTilt = 0;
  private typingHunch = 0;  // 0..1 lowers head & rounds posture slightly when typing
  private typingSway = 0;   // -1..+1 lively left-right torso & head sway while typing!
  private typingSwayVel = 0;
  private typingGroovePhase = 0;
  private lastKeyBias = 0;
  private strikeRock = 0;
  private strikeRockVel = 0;
  private bodyBob = 0;
  private kbBounce = 0;

  // Blinking, petting, ear micro-twitch, typing rhythm
  private nextBlinkAt = 2.8;
  private blinkProgress = 0;
  private isBlinking = false;

  private lastPetCursorX: number | null = null;
  private lastPetCursorY: number | null = null;
  private petAnchorX: number | null = null;
  private petAnchorY: number | null = null;
  private petStrokeDirX = 0;
  private petStrokeDirY = 0;
  private petStrokeTravel = 0;
  private petReverseTravel = 0;
  private petStrokeCount = 0;
  private lastPetMoveAt = -10000;
  private petEnergy = 0;
  private squintAmount = 0;
  private earTwitchLeft = 0;
  private earTwitchRight = 0;
  private recentKeyTimes: number[] = [];
  private typingEnergy = 0;
  private lastAnyKeyAt = -10000;
  private lastRealKeyAt = -10000;
  private lastKeySynthetic = false;

  // Paws & continuous held-key tracking (Fixes #3)
  private leftPaw: PawState;
  private rightPaw: PawState;
  private lastSpacePaw: 'left' | 'right' = 'left';
  private heldKeys = new Map<
    number,
    { side: 'left' | 'right'; specId: string; x: number; y: number; at: number }
  >();
  private catTailHeldAt = new Map<number, number>();

  // Keys & bubbles
  private keyAnims = new Map<string, KeyAnim>();
  private bubbles: KeyBubble[] = [];
  private nextBubbleId = 1;
  private fpsCap = 0;
  private sleepTrimSent = false;
  public onDeepSleep: (() => void) | null = null;
  public onInteractionSync: ((ev: PetInteractionEvent) => void) | null = null;

  public setFpsCap(cap: number): void {
    this.fpsCap = cap === 30 ? 30 : cap === 60 ? 60 : 0;
  }

  public setEyeGazeMode(mode: 'screen' | 'window'): void {
    this.eyeGazeMode = mode === 'window' ? 'window' : 'screen';
  }

  public setScreenGazeAnchor(anchor: ScreenGazeAnchorPoint | null): void {
    const next = anchor
      ? {
          x: Math.max(0, Math.min(1, Number.isFinite(anchor.x) ? anchor.x : 0.5)),
          y: Math.max(0, Math.min(1, Number.isFinite(anchor.y) ? anchor.y : 0.5)),
        }
      : null;
    if (this.screenGazeAnchor?.x === next?.x && this.screenGazeAnchor?.y === next?.y) {
      return;
    }
    this.screenGazeAnchor = next;
    const now = performance.now();
    this.lastCursorEyeAt = now;
    if (!this.asleep || this.sleepAmount <= 0.92) {
      this.wakeAmbient(now);
    }
  }

  constructor(
    canvas: HTMLCanvasElement,
    options?: { embedded?: boolean; allowDeepSleepFreeze?: boolean },
  ) {
    this.canvas = canvas;
    this.embedded = Boolean(options?.embedded);
    this.allowDeepSleepFreeze =
      options?.allowDeepSleepFreeze !== undefined ? Boolean(options.allowDeepSleepFreeze) : !this.embedded;
    this.isMacDesktop =
      !this.embedded &&
      typeof navigator !== 'undefined' &&
      /Mac/i.test(navigator.platform || navigator.userAgent);
    // On macOS WKWebView, opting the compact 2D pet canvas out of WebKit GPU acceleration via
    // `willReadFrequently: true` keeps rendering on lean CPU CoreGraphics bitmaps (<1 ms/frame on
    // Apple Silicon) and avoids GPU-process RemoteImageBuffer / IOSurface / Metal buildup (#161).
    const ctx = this.isMacDesktop
      ? (canvas.getContext('2d', { alpha: true, willReadFrequently: true }) ?? canvas.getContext('2d'))
      : canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;

    for (const layout of Object.values(KEYBOARD_LAYOUTS)) {
      for (const k of layout.keys) {
        if (!this.keyAnims.has(k.id)) {
          this.keyAnims.set(k.id, { pressed: false, pressAmount: 0, lastHitAt: -10000 });
        }
      }
    }

    this.leftPaw = {
      side: 'left',
      shoulderNormY: 0.65,
      shoulderHalfX: -43,
      pos: { x: this.catCenterX - 18, y: this.catBaseY },
      vel: { x: 0, y: 0 },
      target: { x: this.catCenterX - 18, y: this.catBaseY },
      mode: 'idle',
      idleWeight: 1,
      curlWeight: 0,
      pokeTime: 1,
      impactSquash: 0,
      lastActiveAt: -10000,
      smears: [],
    };

    this.rightPaw = {
      side: 'right',
      shoulderNormY: 0.65,
      shoulderHalfX: 43,
      pos: { x: this.catCenterX + 18, y: this.catBaseY },
      vel: { x: 0, y: 0 },
      target: { x: this.catCenterX + 18, y: this.catBaseY },
      mode: 'idle',
      idleWeight: 1,
      curlWeight: 0,
      pokeTime: 1,
      impactSquash: 0,
      lastActiveAt: -10000,
      smears: [],
    };

    this.plazaSprite2d.setOnImageReady(() => this.wakeAction());
    this.animeChibi.setOnImageReady(() => this.wakeAction());

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  public resize(): void {
    // Cap macOS 2D backing store at 1.5x DPR (44% smaller pixel/IOSurface footprint on Retina
    // while keeping vector paths and key legends crisp, matching 3D mode's 1.25x DPR cap, #161).
    const maxDpr = this.isMacDesktop ? 1.5 : 2;
    const dpr = Math.min(maxDpr, Math.max(window.devicePixelRatio || 1, 1));
    const parent = this.canvas.parentElement;
    const cssW = Math.max(
      1,
      this.embedded
        ? (this.canvas.clientWidth || 420)
        : (parent?.clientWidth || this.canvas.clientWidth || window.innerWidth),
    );
    this.lastStageCssW = cssW;
    const cssH = Math.max(
      1,
      this.embedded
        ? (this.canvas.clientHeight || 440)
        : (parent?.clientHeight || this.canvas.clientHeight || window.innerHeight),
    );
    const nextW = Math.round(cssW * dpr);
    const nextH = Math.round(cssH * dpr);
    if (this.canvas.width !== nextW || this.canvas.height !== nextH) {
      this.canvas.width = nextW;
      this.canvas.height = nextH;
      this.clearGradCache();
    }
    this.wakeAction();
  }

  public start(): void {
    this.running = true;
    this.hibernated = false;
    if (this.displaySleeping) return;
    if (this.rafId !== null || this.idleFrameTimer !== null) return;
    const now = performance.now();
    this.lastTime = now;
    this.lastActionAt = now;
    this.lastAmbientAt = now;
    this.deepSleepSinceMs = 0;
    this.lastRenderMs = 0;
    this.lastRenderPerfMs = 0;
    this.directRafPrevMs = 0;
    this.pacingTier = 'action';
    this.rafId = requestAnimationFrame(this.renderFrame);
  }

  public stop(): void {
    this.running = false;
    this.hibernated = false;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.idleFrameTimer !== null) window.clearTimeout(this.idleFrameTimer);
    this.rafId = null;
    this.idleFrameTimer = null;
    this.pacingTier = 'action';
    this.deepSleepSinceMs = 0;
    this.directRafPrevMs = 0;
    this.lastRenderMs = 0;
    this.lastRenderPerfMs = 0;
  }

  public setDisplaySleeping(sleeping: boolean): void {
    const next = Boolean(sleeping);
    if (this.displaySleeping === next) return;
    this.displaySleeping = next;
    if (next) {
      if (this.rafId !== null) cancelAnimationFrame(this.rafId);
      if (this.idleFrameTimer !== null) window.clearTimeout(this.idleFrameTimer);
      this.rafId = null;
      this.idleFrameTimer = null;
      this.directRafPrevMs = 0;
      this.releaseOffscreenCaches();
    } else if (this.running && this.rafId === null && this.idleFrameTimer === null) {
      this.hibernated = false;
      this.lastTime = performance.now();
      this.lastRenderMs = 0;
      this.lastRenderPerfMs = 0;
      this.directRafPrevMs = 0;
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  private clearGradCache(): void {
    if (this.gradCache.size > 0) {
      this.gradCache.clear();
    }
  }

  private releaseOffscreenCaches(): void {
    if (this.kbCacheCanvas) {
      this.kbCacheCanvas.width = 0;
      this.kbCacheCanvas.height = 0;
      this.kbCacheCanvas = null;
      this.kbCacheKey = '';
    }
    this.clearGradCache();
  }

  private cachedLinearGradient(
    key: string,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    stops: readonly [number, string][],
  ): CanvasGradient {
    const cached = this.gradCache.get(key);
    if (cached) return cached;
    if (this.gradCache.size >= KuroCatEngine.MAX_GRAD_CACHE_ENTRIES) {
      this.gradCache.clear();
    }
    const g = this.ctx.createLinearGradient(x0, y0, x1, y1);
    for (let i = 0; i < stops.length; i++) {
      g.addColorStop(stops[i][0], stops[i][1]);
    }
    this.gradCache.set(key, g);
    return g;
  }

  private cachedRadialGradient(
    key: string,
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
    stops: readonly [number, string][],
  ): CanvasGradient {
    const cached = this.gradCache.get(key);
    if (cached) return cached;
    if (this.gradCache.size >= KuroCatEngine.MAX_GRAD_CACHE_ENTRIES) {
      this.gradCache.clear();
    }
    const g = this.ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
    for (let i = 0; i < stops.length; i++) {
      g.addColorStop(stops[i][0], stops[i][1]);
    }
    this.gradCache.set(key, g);
    return g;
  }

  /** Fill the already-constructed current path with a cached unit linear gradient mapped from (x0,y0) to (x1,y1). */
  private fillPathWithLinearGradient(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    key: string,
    stops: readonly [number, string][],
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.001) {
      ctx.fillStyle = stops[stops.length - 1][1];
      ctx.fill();
      return;
    }
    const grad = this.cachedLinearGradient(key, 0, 0, 1, 0, stops);
    ctx.save();
    ctx.translate(x0, y0);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.scale(len, len);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  }

  /** Stroke the already-constructed current path with a rigid-transformed, length-bucketed cached linear gradient (preserves exact lineWidth). */
  private strokePathWithLinearGradient(
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    keyPrefix: string,
    stops: readonly [number, string][],
    bucketPx = 12,
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.001) {
      ctx.strokeStyle = stops[stops.length - 1][1];
      ctx.stroke();
      return;
    }
    const qLen = Math.max(bucketPx, Math.round(len / bucketPx) * bucketPx);
    const grad = this.cachedLinearGradient(`${keyPrefix}:${qLen}`, 0, 0, qLen, 0, stops);
    ctx.save();
    ctx.translate(x0, y0);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.strokeStyle = grad;
    ctx.stroke();
    ctx.restore();
  }

  public releaseCachedResources(): void {
    this.dafeiyu.releaseSprites();
    this.animeChibi.releaseSprites();
    this.releaseOffscreenCaches();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }

  public setGameActive(active: boolean): void {
    const next = Boolean(active);
    if (this.gameActive === next) return;
    this.gameActive = next;
    if (!next && this.idleFrameTimer !== null && this.pacingTier === 'action') {
      window.clearTimeout(this.idleFrameTimer);
      this.idleFrameTimer = null;
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  public setCrownVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (next && this.santaHatVisible) {
      this.santaHatVisible = false;
    }
    if (next !== this.crownVisible) {
      this.crownVisible = next;
      this.wakeAction();
    }
  }

  public setSantaHatVisible(visible: boolean): void {
    const next = Boolean(visible);
    if (next && this.crownVisible) {
      this.crownVisible = false;
    }
    if (next !== this.santaHatVisible) {
      this.santaHatVisible = next;
      this.wakeAction();
    }
  }

  public isFishing2DSceneActive(): boolean {
    return Boolean(this.fishing2dHook && !this.treatActive);
  }

  public setFishing2DHook(hook: Fishing2DHook | null): void {
    this.fishing2dHook = hook;
    this.fishing2dPose = null;
    if (hook) {
      this.petEnergy = 0;
      this.squintAmount = 0;
      this.chinScratchEnergy = 0;
      this.chinAmount = 0;
      this.treatBlissAmt = 0;
      this.isCross = false;
      this.crossAmount = 0;
      this.curiousAmount = 0;
      this.idleAct = null;
      this.asleep = false;
      this.sleepAmount = 0;
      this.heldKeys.clear();
      this.recentKeyTimes.length = 0;
      this.lastAnyKeyAt = -10000;
      this.lastRealKeyAt = -10000;
      this.lastKeySynthetic = false;
      this.lastMouseMoveAt = -10000;
      this.mouseLeftDown = false;
      this.mouseRightDown = false;
      this.mouseMiddleDown = false;
      this.bubbles = [];
      this.mouseBadges = [];
      this.typingEnergy = 0;
      this.typingHunch = 0;
      this.typingSway = 0;
      this.typingSwayVel = 0;
      this.strikeRock = 0;
      this.strikeRockVel = 0;
      this.bodyBob = 0;
      this.kbBounce = 0;
      this.spineLean = 0;
      this.leftPaw.mode = 'idle';
      this.rightPaw.mode = 'idle';
      this.resetPetStrokes();
      this.catTail.active = false;
      this.catTail.reach = 0;
      this.catTail.patAt = -10000;
      this.catTail.tapAt = -10000;
      this.catTail.heldVks.clear();
      this.catTailHeldAt.clear();
      this.lastActionAt = performance.now();
    }
    this.wakeAction();
  }

  public getLogicalViewportTransform(): { offsetX: number; offsetY: number; uniformScale: number; dpr: number } {
    const t = this.getViewportTransform();
    const dpr = this.canvas.clientWidth > 0 ? this.canvas.width / this.canvas.clientWidth : 1;
    return { ...t, dpr };
  }

  private computePacingTier(now: number): RenderPacingTier {
    const wakeElapsed = now - this.wakeAt;
    const peekTransitioning =
      this.peekPreviewEdge !== 'none'
        ? Math.abs(this.peekAmount - 0.90) > 0.02 || Math.abs(this.peekSpring.v) > 0.02
        : (this.peekAmount > 0.01 && this.peekAmount < 0.99) || Math.abs(this.peekSpring.v) > 0.02;
    // Keep 60 FPS through paw retraction and idle/curl blend so mouse->idle never freezes mid-fade (#126)
    const pawAnimating =
      (this.leftPaw.idleWeight > 0.01 && this.leftPaw.idleWeight < 0.99) ||
      (this.rightPaw.idleWeight > 0.01 && this.rightPaw.idleWeight < 0.99) ||
      (this.leftPaw.curlWeight > 0.01 && this.leftPaw.curlWeight < 0.99) ||
      (this.rightPaw.curlWeight > 0.01 && this.rightPaw.curlWeight < 0.99) ||
      this.leftPaw.smears.length > 0 ||
      this.rightPaw.smears.length > 0 ||
      Math.hypot(this.leftPaw.pos.x - this.leftPaw.target.x, this.leftPaw.pos.y - this.leftPaw.target.y) > 1.5 ||
      Math.hypot(this.rightPaw.pos.x - this.rightPaw.target.x, this.rightPaw.pos.y - this.rightPaw.target.y) > 1.5;
    const is2dCat = !this.isAnimeSprite2DBreed();
    const dafeiyuAnimating =
      this.isAnimeSprite2DBreed() &&
      Boolean((this.activeAnimeRenderer() as { isAnimating?: () => boolean }).isAnimating?.());
    const catBodySettling =
      is2dCat &&
      !this.asleep &&
      this.peekAmount < 0.05 &&
      this.idleAct === null &&
      (Math.abs(this.spineLeanSpring.v) > 0.04 || Math.abs(this.headTiltSpring.v) > 0.04);
    const mouseAge =
      (this.mouseVisible || (this.tabletActive && is2dCat)) && this.lastMouseMoveAt > 0
        ? now - this.lastMouseMoveAt
        : -1;
    // 100ms pre-return VSync warm-up window guarantees frame 0 of return-to-rest starts at 60 FPS (#234)
    const mouseReturnWarmup =
      mouseAge >= 0 &&
      (this.isAnimeSprite2DBreed()
        ? mouseAge >= 820 && mouseAge <= 980
        : mouseAge >= 2120 && mouseAge <= 2280);
    const hasActiveAction =
      now - this.lastActionAt < ACTION_RENDER_AFTER_MS ||
      pawAnimating ||
      dafeiyuAnimating ||
      catBodySettling ||
      mouseReturnWarmup ||
      this.heldKeys.size > 0 ||
      this.catTail.heldVks.size > 0 ||
      this.catTail.reach > 0.02 ||
      this.mouseLeftDown ||
      this.mouseRightDown ||
      this.mouseMiddleDown ||
      this.tabletStrokes.length > 0 ||
      (this.gamepadActive && (this.gpInputLive || now - this.gpLastInputAt < 1200)) ||
      this.bubbles.length > 0 ||
      this.mouseBadges.length > 0 ||
      this.petEnergy > 0.12 ||
      this.isCross ||
      this.crossAmount > 0.03 ||
      now < this.curiousUntil ||
      this.curiousAmount > 0.02 ||
      this.isDragging ||
      now < this.scruffDemoUntil ||
      this.scruffAmount > 0.02 ||
      this.dizzyAmount > 0.02 ||
      this.boopAmount > 0.02 ||
      this.chinAmount > 0.02 ||
      this.tailRecoil > 0.02 ||
      this.tailGlanceAmount > 0.02 ||
      this.tailYowlAmount > 0.02 ||
      this.treatActive ||
      Boolean(this.fishing2dHook) ||
      this.treatPopScale > 0.01 ||
      this.treatBlissAmt > 0.01 ||
      peekTransitioning ||
      (this.sleepAmount > 0.02 && this.sleepAmount < 0.98) ||
      (this.privacyClose > 0.01 && this.privacyClose < 0.99) ||
      (this.privacyMode && now - this.privacyTypingAt < 450) ||
      (wakeElapsed >= 0 && wakeElapsed < 650) ||
      Math.abs(this.deskHopY) > 0.15 ||
      Math.abs(this.headsetSpring.v) > 0.02 ||
      Math.abs(this.headsetSpring.x - (this.headphonesOn ? 1 : 0)) > 0.01 ||
      this.thinkAmt > 0.02 ||
      this.agentThinking ||
      this.fxParticles.some((fx) => fx.kind !== 'z');
    if (hasActiveAction) return 'action';

    if (this.sleepAmount > 0.95) return 'sleep';

    const hasAmbientMotion =
      now - this.lastAmbientAt < AMBIENT_RENDER_AFTER_MS ||
      this.idleAct !== null ||
      this.thinkAmt > 0.02 ||
      this.yawnAmount > 0.02 ||
      this.stretchAmount > 0.02 ||
      this.groomAmount > 0.02 ||
      this.kneadAmount > 0.02 ||
      Math.abs(this.dozeNod) > 0.02 ||
      (this.peekHover > 0.01 && this.peekHover < 0.99) ||
      Math.abs(this.peekHoverSpring.v) > 0.02 ||
      (this.isAnimeSprite2DBreed() && this.peekAmount > 0.01 && this.peekAmount < 0.99) ||
      this.isBlinking ||
      Math.abs(this.eyeXSpring.v) > 0.02 ||
      Math.abs(this.eyeYSpring.v) > 0.02 ||
      Math.abs(this.faceTurnSpring.v) > 0.05;
    if (hasAmbientMotion) return 'ambient';

    return 'idle';
  }

  private getAmbientFrameMs(): number {
    return this.isMacDesktop && !this.cursorOverCat ? MAC_AMBIENT_FRAME_MS : AMBIENT_FRAME_MS;
  }

  private getIdleFrameMs(): number {
    return this.isMacDesktop ? MAC_IDLE_FRAME_MS : IDLE_FRAME_MS;
  }

  private getDeepSleepZeroFpsAfterMs(): number {
    return this.isMacDesktop ? MAC_DEEP_SLEEP_ZERO_FPS_AFTER_MS : DEEP_SLEEP_ZERO_FPS_AFTER_MS;
  }

  private getTargetIntervalMs(tier: RenderPacingTier, eco30: boolean, now = performance.now()): number {
    switch (tier) {
      case 'action':
        return eco30 ? 33.33 : 16.67;
      case 'ambient':
        return this.getAmbientFrameMs();
      case 'idle':
        return this.getIdleFrameMs();
      case 'sleep': {
        const sleepDur = this.deepSleepSinceMs > 0 ? Math.max(0, now - this.deepSleepSinceMs) : 0;
        const hibernateAfter = this.isMacDesktop
          ? MAC_DEEP_SLEEP_HIBERNATE_AFTER_MS
          : DEEP_SLEEP_HIBERNATE_AFTER_MS;
        if (sleepDur >= hibernateAfter) return DEEP_SLEEP_HIBERNATE_FRAME_MS;
        if (sleepDur >= DEEP_SLEEP_ECO_AFTER_MS) return DEEP_SLEEP_ECO_FRAME_MS;
        return DEEP_SLEEP_FRAME_MS;
      }
    }
  }

  private scheduleNextFrame(tier: RenderPacingTier, sleepMs: number): void {
    this.rafId = null;
    this.pacingTier = tier;
    if (!this.running || this.displaySleeping) return;
    if (this.idleFrameTimer !== null) {
      window.clearTimeout(this.idleFrameTimer);
    }
    this.idleFrameTimer = window.setTimeout(() => {
      this.idleFrameTimer = null;
      if (!this.running || this.displaySleeping) return;
      this.rafId = requestAnimationFrame(this.renderFrame);
    }, sleepMs);
  }

  private readonly renderFrame = (now: number): void => {
    if (!this.running || this.displaySleeping) {
      this.rafId = null;
      return;
    }
    const frameId = this.rafId;
    const workStart = performance.now();

    // Continuously adapt to VRR / ProMotion (24-120Hz) and display switches:
    // if direct rAF ever observes >=2 short intervals (<13.5ms), lock vsyncMs down immediately
    // so 120-240Hz displays never run uncapped even if startup happened at 60Hz (#59).
    if (this.directRafPrevMs > 0) {
      const gap = now - this.directRafPrevMs;
      if (gap >= 3.2 && gap <= 25) {
        if (gap < 13.5) {
          this.highRefreshHits = Math.min(4, this.highRefreshHits + 1);
          if (this.highRefreshHits >= 2) {
            this.vsyncMs = Math.min(this.vsyncMs, gap);
          }
        } else {
          this.highRefreshHits = Math.max(0, this.highRefreshHits - 1);
          if (this.highRefreshHits === 0) {
            this.vsyncMs = this.vsyncSamples === 0 ? gap : this.vsyncMs * 0.75 + gap * 0.25;
          }
        }
        if (this.vsyncSamples < 8) {
          this.vsyncSamples += 1;
        }
      }
    }

    const gameEcoActive = this.gameActive && this.fpsCap !== 60;
    const eco30 = gameEcoActive || this.fpsCap === 30;
    const preTier = this.computePacingTier(now);
    if (preTier === 'sleep') {
      if (this.deepSleepSinceMs === 0) this.deepSleepSinceMs = now;
    } else {
      this.deepSleepSinceMs = 0;
    }
    const sleepTargetMs =
      preTier === 'sleep' ? this.getTargetIntervalMs('sleep', eco30, now) : DEEP_SLEEP_FRAME_MS;
    const ambientTargetMs = this.getAmbientFrameMs();
    const idleTargetMs = this.getIdleFrameMs();
    const minIntervalMs =
      preTier === 'action'
        ? eco30
          ? Math.max(20, 33.33 - this.vsyncMs * 0.45)
          : this.vsyncMs < 13.5
            ? Math.max(10, 16.67 - this.vsyncMs * 0.45)
            : 0
        : preTier === 'ambient'
          ? Math.max(36, ambientTargetMs - 8)
          : preTier === 'idle'
            ? Math.max(56, idleTargetMs - 10)
            : Math.round(sleepTargetMs * 0.85);

    if (this.lastRenderMs > 0 && minIntervalMs > 0) {
      const sinceLast = now - this.lastRenderMs;
      if (sinceLast >= 0 && sinceLast < minIntervalMs) {
        if (preTier === 'action' && !gameEcoActive) {
          // Stay VSync-locked on rAF during active typing/animation (eliminates Windows 15.6ms setTimeout 33/50ms stutter!)
          this.pacingTier = 'action';
          this.directRafPrevMs = now;
          this.rafId = requestAnimationFrame(this.renderFrame);
        } else {
          const preTargetMs =
            preTier === 'action' && gameEcoActive ? 42 : this.getTargetIntervalMs(preTier, eco30, now);
          const remainingMs = preTargetMs - sinceLast;
          this.directRafPrevMs = 0;
          this.scheduleNextFrame(
            preTier,
            Math.max(4, Math.round(remainingMs - this.vsyncMs * 0.35)),
          );
        }
        return;
      }
    }

    const maxDt = preTier === 'sleep' ? 0.55 : 0.05;
    const dt = Math.min(maxDt, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.lastRenderMs = now;
    this.lastRenderPerfMs = workStart;
    this.update(dt, now);
    this.render();
    this.onAfterRender?.();

    if (this.rafId !== frameId) return;

    if (this.sleepAmount > 0.96) {
      if (!this.sleepTrimSent) {
        this.sleepTrimSent = true;
        this.onDeepSleep?.();
      }
    } else if (this.sleepAmount < 0.2) {
      this.sleepTrimSent = false;
    }

    // 4-tier adaptive frame pacing:
    // - Full action (typing, clicking, scrolling, petting, scruff/boop/chin/tail/peek slides, agent/mood bursts): 60 FPS (30 FPS eco)
    //   * 60Hz normal: native direct rAF (0 timer jitter)
    //   * 120-240Hz / ProMotion VRR normal: 60 FPS paced cap
    // - Ambient cursor-gaze / mouse follow / idle vignettes / peek hover pop-out: ~23 FPS (44ms, matches 33-45ms IPC cadence)
    // - Idle awake (including calmly settled edge-peek): ~15 FPS (66ms)
    // - Deep sleep: progressive 10 FPS (first 30s) -> 4 FPS (30s-5min) -> 2 FPS (5-10min) -> 0 FPS freeze (>=10min, #161)
    const tier = this.computePacingTier(now);
    if (tier === 'sleep') {
      if (this.deepSleepSinceMs === 0) this.deepSleepSinceMs = now;
      const sleepDur = Math.max(0, now - this.deepSleepSinceMs);
      if (
        this.allowDeepSleepFreeze &&
        sleepDur >= this.getDeepSleepZeroFpsAfterMs() &&
        this.sleepAmount > 0.98 &&
        this.fxParticles.length === 0 &&
        this.bubbles.length === 0 &&
        this.mouseBadges.length === 0
      ) {
        this.rafId = null;
        this.idleFrameTimer = null;
        this.directRafPrevMs = 0;
        this.pacingTier = 'sleep';
        this.hibernated = true;
        this.releaseOffscreenCaches();
        this.onDeepSleep?.();
        return;
      }
    } else {
      this.deepSleepSinceMs = 0;
    }
    if (tier === 'action' && !gameEcoActive) {
      // Pure VSync-locked rAF pacing while active: 30 FPS eco and high-Hz 60 FPS cap skip frames
      // cleanly at top of renderFrame without Windows unfocused setTimeout 15.6ms quantization jitter.
      this.pacingTier = 'action';
      this.directRafPrevMs = now;
      this.rafId = requestAnimationFrame(this.renderFrame);
      return;
    }

    this.directRafPrevMs = 0;
    const workMs = performance.now() - workStart;
    const targetMs =
      tier === 'action' && gameEcoActive
        ? 42
        : this.getTargetIntervalMs(tier, eco30, now);
    const sleepMs = Math.max(
      tier === 'action' && gameEcoActive ? 8 : 4,
      Math.round(targetMs - workMs - this.vsyncMs * 0.35),
    );

    // Pause after drawing so even a slow frame leaves CPU headroom on older hardware (Fixes #9)
    // and releases VSync rAF between frames during heavy GPU / CAD / game foreground apps (#152).
    this.scheduleNextFrame(tier, sleepMs);
  };

  private wakeAction(now = performance.now()): void {
    this.lastActionAt = Math.max(this.lastActionAt, now);
    this.lastAmbientAt = Math.max(this.lastAmbientAt, now);
    this.deepSleepSinceMs = 0;
    if (this.hibernated) {
      this.hibernated = false;
      if (this.running && !this.displaySleeping && this.rafId === null && this.idleFrameTimer === null) {
        this.lastTime = now;
        this.lastRenderMs = 0;
        this.lastRenderPerfMs = 0;
        this.directRafPrevMs = 0;
        this.pacingTier = 'action';
        this.rafId = requestAnimationFrame(this.renderFrame);
      }
      return;
    }
    // Interrupt slower ambient/idle/sleep timers immediately on real action,
    // without defeating active 60/30 FPS action pacing timers.
    if (this.idleFrameTimer === null || this.pacingTier === 'action') return;
    window.clearTimeout(this.idleFrameTimer);
    this.idleFrameTimer = null;
    this.pacingTier = 'action';
    if (this.running && !this.displaySleeping) {
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  private wakeAmbient(now = performance.now()): void {
    this.lastAmbientAt = Math.max(this.lastAmbientAt, now);
    this.deepSleepSinceMs = 0;
    if (this.hibernated) {
      this.hibernated = false;
      if (this.running && !this.displaySleeping && this.rafId === null && this.idleFrameTimer === null) {
        this.lastTime = now;
        this.lastRenderMs = 0;
        this.lastRenderPerfMs = 0;
        this.directRafPrevMs = 0;
        this.pacingTier = 'ambient';
        this.rafId = requestAnimationFrame(this.renderFrame);
      }
      return;
    }
    // Never defeat active action or ambient pacing timers on high-Hz cursor storms;
    // only promote out of slow idle/sleep timers once an ambient frame interval has elapsed.
    if (
      this.idleFrameTimer === null ||
      this.pacingTier === 'action' ||
      this.pacingTier === 'ambient'
    ) {
      return;
    }
    if (now - this.lastRenderPerfMs < this.getAmbientFrameMs() - 6) return;
    window.clearTimeout(this.idleFrameTimer);
    this.idleFrameTimer = null;
    this.pacingTier = 'ambient';
    if (this.running && !this.displaySleeping) {
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  private pokeAnnoy(amount: number, now: number): void {
    if (this.isAnimeSprite2DBreed() || this.privacyMode) return;
    if (this.isCross || now < this.crossCooldownUntil) return;
    this.annoy = Math.max(0, Math.min(1, this.annoy + amount));
    this.lastPokeAt = now;
  }

  private wakeCat(
    now = performance.now(),
    mode: 'gentle' | 'abrupt' = 'gentle',
    highActivity = true,
  ): void {
    const wasAsleep = this.asleep;
    const recentlyWoken = wasAsleep || this.sleepAmount >= 0.45 || now - this.wakeAt < 1200;
    if (highActivity || recentlyWoken) {
      this.wakeAction(now);
    } else {
      this.wakeAmbient(now);
    }
    if (wasAsleep) {
      this.wakeAt = now;
    }
    this.asleep = false;
    this.lastInputAt = now;
    this.idleAct = null;
    this.scruffDemoUntil = -10000;
    this.yawnDoneThisIdle = false;
    this.dozeDoneThisIdle = false;
    this.nextIdleActAt = now + 4200 + Math.random() * 4200;

    if (
      mode === 'abrupt' &&
      recentlyWoken &&
      !this.isAnimeSprite2DBreed() &&
      !this.privacyMode &&
      this.petEnergy < 0.15 &&
      !this.isCross
    ) {
      // Grumpy wake-up ("起床气"): ~3.2s airplane ears + 3-beat tail desk-thump when rudely jolted from sleep!
      this.isCross = true;
      this.crossSince = now;
      this.crossHuffDir = this.cursorRelX >= 0.5 ? -1 : 1;
      this.thumpPhase = 0;
      this.curiousUntil = -10000;
      this.annoy = Math.max(this.annoy, 0.44);
      this.lastPokeAt = now - 1200;
      this.wakeAt = -10000;
    }
  }

  private recordPointerSpeed(nx: number, ny: number, now: number): void {
    if (this.isAnimeSprite2DBreed() || this.privacyMode) return;
    const gapMs = now - this.lastPointerSampleAt;
    if (
      this.lastPointerSampleX !== null &&
      this.lastPointerSampleY !== null &&
      gapMs > 0 &&
      gapMs <= 140
    ) {
      const dist = Math.hypot(nx - this.lastPointerSampleX, ny - this.lastPointerSampleY);
      if (dist > 0.0015 && dist < 0.45) {
        this.pointerSamples.push({ t: now, dist });
      }
    }
    this.lastPointerSampleX = nx;
    this.lastPointerSampleY = ny;
    this.lastPointerSampleAt = now;
  }

  /** Dedicated pointer-speed feed (e.g., full-window CSS-pixel/1440 space on web preview) for laser-pointer Curious mode. */
  public onPointerSpeedSample(sx: number, sy: number): void {
    const now = performance.now();
    this.recordPointerSpeed(sx, sy, now);
  }

  /** Interactive demo trigger: immediately shows laser-pointer curious big round pupils & perked ears! */
  public triggerCuriousDemo(durationMs = 3500): void {
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = now + durationMs;
    this.curiousSpring.kick(2.4);
    this.earPerkSpring.kick(2.2);
  }

  /** Interactive demo trigger: immediately shows airplane ears + 3-beat grumpy tail desk-thump! */
  public triggerCrossDemo(): void {
    const now = performance.now();
    if (this.isAnimeSprite2DBreed()) {
      this.wakeCat(now, 'gentle');
      this.petEnergy = 0;
      this.squashSpring.kick(-1.5);
      this.activeAnimeRenderer().onPrivacyTyping();
      this.wakeAction(now);
      return;
    }
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.curiousUntil = -10000;
    this.idleAct = null;
    this.boopUntil = -10000;
    this.boopAmount = 0;
    this.boopCrossEye = 0;
    this.dizzyUntil = -10000;
    this.dizzyAmount = 0;
    this.petEnergy = 0;
    this.squintAmount = 0;
    this.chinScratchEnergy = 0;
    this.chinAmount = 0;
    this.resetPetStrokes();
    this.crossCooldownUntil = -10000;
    this.annoy = 1.0;
    this.lastPokeAt = now;
    this.isCross = true;
    this.crossSince = now;
    this.crossHuffDir = this.cursorRelX >= 0.5 ? -1 : 1;
    this.thumpPhase = 0;
    this.crossSpring.kick(2.6);
    this.earPerkSpring.kick(-1.8);
    this.wakeAction(now);
  }

  /** Interactive demo trigger: immediately curls into sleepy loaf with floating Zzz! */
  public triggerSleepDemo(): void {
    const now = performance.now();
    this.wakeAction(now);
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -10000;
    this.idleAct = null;
    this.asleep = true;
    this.lastInputAt = now - 90_000;
    this.nextZAt = now + 400;
  }

  /** AI Companion trigger: cozy happy squint + soft blush celebration (without requiring cursor hover). */
  public triggerHappyDemo(durationMs = 2600): void {
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -10000;
    this.petEnergy = Math.max(this.petEnergy, Math.min(3.5, 0.8 + durationMs / 1000));
  }

  /** AI Companion trigger: gently wakes up the cat from sleep and clears transient expressions. */
  public triggerWakeDemo(): void {
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -10000;
    this.idleAct = null;
    this.boopUntil = -10000;
    this.boopAmount = 0;
    this.boopCrossEye = 0;
    this.dizzyUntil = -10000;
    this.dizzyAmount = 0;
    this.petEnergy = 0;
    this.squintAmount = 0;
    this.chinScratchEnergy = 0;
    this.chinAmount = 0;
    this.tailYowlStartAt = -10000;
    this.tailYowlAmount = 0;
    this.tailYowlWidth = 1;
    this.wakeAction(now);
  }

  /** AI Companion trigger: playful single tail pat on Enter/Space. */
  public triggerTailPatDemo(): void {
    const vk = 0x0d;
    this.onKeyDown(vk, false);
    window.setTimeout(() => this.onKeyUp(vk), 170);
  }

  private startIdleVignette(kind: IdleFidget['kind'], dur: number, side: -1 | 1 = Math.random() < 0.5 ? -1 : 1): void {
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -10000;
    this.boopUntil = -10000;
    this.chinScratchEnergy = 0;
    this.dozeJoltFired = false;
    this.groomSparkleSpawned = false;
    this.kneadPhase = 0;
    this.idleAct = { kind, t0: now, dur, side };
    this.nextIdleActAt = now + dur + 3600 + Math.random() * 4000;
    this.wakeAction(now);
  }

  /** Interactive demo trigger: pre-sleep nodding off ("点头钓鱼") with sudden wake-up jolt! */
  public triggerDozeDemo(): void {
    this.startIdleVignette('doze', 3500);
  }

  /** Interactive demo trigger: big cozy feline yawn ("打哈欠") with round pink mouth & tongue! */
  public triggerYawnDemo(): void {
    this.startIdleVignette('yawn', 2500);
  }

  /** Interactive demo trigger: big satisfying keyboard stretch ("伸懒腰")! */
  public triggerStretchDemo(): void {
    this.startIdleVignette('stretch', 2700);
  }

  /** Interactive demo trigger: lick paw + wipe face & press ear ("舔爪洗脸")! */
  public triggerGroomDemo(): void {
    this.startIdleVignette('groom', 3400);
  }

  /** Interactive demo trigger: rhythmic alternating paw kneading ("键盘踩奶")! */
  public triggerKneadDemo(): void {
    this.startIdleVignette('knead', 4000);
  }

  /** Interactive demo trigger: lifted by the scruff with dangling swinging paws + bouncy landing! */
  public triggerScruffDemo(durationMs = 2600): void {
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -10000;
    this.scruffDemoUntil = now + durationMs;
    this.scruffSpring.kick(2.8);
    this.scruffSwingSpring.kick(4.2);
    this.wakeAction(now);
  }

  /** Interactive dizzy trigger: spinning spiral eyes + orbiting golden stars + wobbly head! */
  public triggerDizzyDemo(durationMs = 3800): void {
    if (this.isAnimeSprite2DBreed() || this.privacyMode) return;
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -10000;
    this.boopUntil = -10000;
    this.boopAmount = 0;
    this.boopCrossEye = 0;
    this.petEnergy = 0;
    this.squintAmount = 0;
    this.chinScratchEnergy = 0;
    this.chinAmount = 0;
    this.yawnAmount = 0;
    this.tailYowlStartAt = -10000;
    this.tailYowlAmount = 0;
    this.tailYowlWidth = 1;
    this.stretchAmount = 0;
    this.groomAmount = 0;
    this.kneadAmount = 0;
    this.resetPetStrokes();
    this.dizzyUntil = Math.max(this.dizzyUntil, now + durationMs);
    this.headTiltSpring.kick((Math.random() < 0.5 ? -1 : 1) * 1.45);
    this.earTwitchLeft = 1;
    this.earTwitchRight = 1;
    if (now - this.lastDizzySfxAt > 2400) {
      this.lastDizzySfxAt = now;
      catAudio.playDizzy();
    }
    this.wakeAction(now);
  }

  /** Interactive demo trigger: nose boop -> adorable cross-eyed stare + tiny kitten sneeze! */
  public triggerBoopDemo(): void {
    if (this.privacyMode) return;
    if (this.isAnimeSprite2DBreed()) {
      this.triggerHappyDemo(1200);
      this.squashSpring.kick(-1.3);
      return;
    }
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -10000;
    // Immediately clear petting / chin-scratch / squint / dizzy so cross-eyes are always wide open & crisp!
    this.petEnergy = 0;
    this.squintAmount = 0;
    this.chinScratchEnergy = 0;
    this.chinAmount = 0;
    this.dizzyUntil = -10000;
    this.dizzyAmount = 0;
    this.yawnAmount = 0;
    this.tailYowlStartAt = -10000;
    this.tailYowlAmount = 0;
    this.tailYowlWidth = 1;
    this.stretchAmount = 0;
    this.groomAmount = 0;
    this.kneadAmount = 0;
    this.resetPetStrokes();
    this.boopStartAt = now;
    this.boopUntil = now + 1650;
    this.boopSneezeFired = false;
    this.squashSpring.kick(-1.5);
    this.headTiltSpring.kick((Math.random() < 0.5 ? -1 : 1) * 1.15);
    this.earTwitchLeft = 1;
    this.earTwitchRight = 1;
    catAudio.playBoopSneeze();
    this.wakeAction(now);
  }

  /** Interactive demo trigger: blissful chin scratch with lifted chin, hearts & warm deeper purr! */
  public triggerChinScratchDemo(durationMs = 2800): void {
    if (this.privacyMode) return;
    if (this.isAnimeSprite2DBreed()) {
      this.triggerHappyDemo(durationMs);
      return;
    }
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -10000;
    this.chinScratchEnergy = Math.max(this.chinScratchEnergy, Math.min(3.5, 0.9 + durationMs / 1100));
    this.nextHeartAt = Math.min(this.nextHeartAt, now + 80);
    this.wakeAction(now);
  }

  /** Interactive demo trigger: poke tail -> instant recoil tuck + suspicious side-eye (3x within 6s = grumpy!) */
  public triggerTailPokeDemo(): void {
    if (this.isAnimeSprite2DBreed() || this.privacyMode) return;
    const now = performance.now();
    this.wakeCat(now, 'gentle');
    this.wakeAt = -10000;
    this.idleAct = null;
    this.curiousUntil = -10000;
    this.tailPokeTimes = this.tailPokeTimes.filter((t) => now - t < 6000);
    if (this.tailPokeTimes.length === 0 || this.tailRecoilSpring.x < 0.25) {
      this.tailLastPokePts = this.liveTailCurvePts.map((p) => ({ x: p.x, y: p.y }));
    }
    this.tailLastPokeAt = now;
    this.tailPokeTimes.push(now);
    this.tailRecoilSpring.kick(5.2);
    this.tailGlanceUntil = now + 1550;
    this.earTwitchRight = 1;
    this.squashSpring.kick(-0.9);
    const tip = this.liveTailCurvePts[this.liveTailCurvePts.length - 1] ?? {
      x: this.catCenterX + 110,
      y: this.catBaseY - 40,
    };
    this.fxParticles.push({
      kind: 'sparkle',
      x: tip.x,
      y: tip.y - 8,
      vx: 14,
      vy: -26,
      size: 10,
      createdAt: now,
      lifetime: 420,
    });
    if (this.tailPokeTimes.length >= 3) {
      this.tailPokeTimes = [];
      this.tailYowlStartAt = now;
      catAudio.playTailFlick(true, () => {
        const ts = performance.now();
        this.tailYowlStartAt = ts;
        this.wakeAction(ts);
      });
      this.triggerCrossDemo();
    } else {
      catAudio.playTailFlick(false);
    }
    this.wakeAction(now);
  }

  // ---- Flexible spine coordinate system (exact match to measured 0.3s -> 2.2s shear!) ----

  private spinePoint(t: number, breath: number): Vec2 {
    // t in [0..1]: 0 = ear tips, 1 = seated base on desk
    const u = Math.max(0, Math.min(1, 1 - t)); // 0 at hips, 1 at head
    const shearCurve = u * u * (3 - 2 * u); // smoothstep from hips up to head!
    // Measured mouse-lean shift (-46px at head) + lively typing left-right body/head sway (+-25px)!
    const leanAmp = this.keyboardLayout === '108' ? 76 : this.keyboardLayout === '98' ? 62 : 46;
    const scruffSwingX = this.scruffAmount * this.scruffSwing * 30 * Math.pow(Math.max(0, t - 0.14), 1.3);
    const peekCalm = 1 - Math.max(0, Math.min(1, this.peekAmount));
    const leanX =
      (this.spineLean * leanAmp + this.typingSway * 25 + this.strikeRock * 10) * shearCurve * peekCalm +
      scruffSwingX;
    const swayDipY = Math.abs(this.typingSway) * 4.0 * shearCurve;
    const sleepSinkY = this.sleepAmount * 16.5 * shearCurve;
    const squashDipY = this.squashSpring.x * 6.5 * shearCurve;
    const dozeDropY = this.dozeNod * 15.5 * shearCurve;
    const yawnLiftY = -(this.yawnAmount * 6.5 + this.tailYowlAmount * 3.8) * shearCurve;
    const chinLiftY = -this.chinAmount * 7.5 * shearCurve;
    // Stretch: head lifts slightly while lower chest bows gently forward; Scruff: lifts gently inside top headroom & stretches lower body!
    const stretchCurveY =
      this.stretchAmount * (-9.5 * shearCurve + 8.5 * Math.sin(t * Math.PI));
    const scruffLiftY = Math.min(1, this.scruffAmount) * (-14 + (t - 0.18) * 16);
    const hunchY =
      (this.typingHunch * 13 + this.bodyBob * 3.2 + breath) * shearCurve +
      swayDipY +
      sleepSinkY +
      squashDipY +
      dozeDropY +
      yawnLiftY +
      chinLiftY +
      stretchCurveY +
      scruffLiftY;
    // Slight forward drop when leaning deeply to the mouse
    const leanDropY = Math.abs(this.spineLean) * 6 * shearCurve;
    return {
      x: this.catCenterX + leanX,
      y: this.catTopY + t * this.catHeight + hunchY + leanDropY,
    };
  }

  private getLiveShoulder(paw: PawState, breath: number): Vec2 {
    const sp = this.spinePoint(paw.shoulderNormY, breath);
    return {
      x: sp.x + paw.shoulderHalfX,
      y: sp.y,
    };
  }

  private getLiveCurledPawPos(paw: PawState, breath: number): Vec2 {
    // Bent forearm elbow -> cute curled paw sitting near lower belly (matches 8.3s / 10.6s!)
    const sp = this.spinePoint(0.84, breath);
    const bob = Math.sin(this.elapsed * 12 + (paw.side === 'left' ? 0 : Math.PI)) * (1.5 + this.typingEnergy * 2.0);
    const xOff = paw.side === 'left' ? -24 : 24;
    return {
      x: sp.x + xOff,
      y: sp.y + bob,
    };
  }

  // ---- Input event handlers ----

  private getSmallStageAtten(): number {
    if (!this.canvas || !Number.isFinite(this.renderScale)) return 1;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const cssW = Math.max(1, this.lastStageCssW || 420);
    let drawCssW: number;
    if (cw <= 0 || ch <= 0) {
      drawCssW = Math.min(cssW, this.logicalW * this.renderScale);
    } else {
      const dpr = cw / cssW;
      if (this.embedded) {
        const baseFit = Math.min((cw * 0.86) / this.logicalW, (ch * 0.86) / this.logicalH);
        const effectiveMul =
          this.renderScale <= 1.0 ? this.renderScale : 1.0 + (this.renderScale - 1.0) * 0.30;
        drawCssW = (this.logicalW * baseFit * effectiveMul) / Math.max(1e-3, dpr);
      } else {
        const fitScale = Math.min(cw / this.logicalW, ch / this.logicalH);
        const uniformScale = Math.min(fitScale, this.renderScale * dpr);
        drawCssW = (this.logicalW * uniformScale) / Math.max(1e-3, dpr);
      }
    }
    if (drawCssW >= 220) return 1;
    const u = Math.max(0, Math.min(1, (drawCssW - 150) / (220 - 150)));
    return 0.35 + 0.65 * u;
  }

  public onKeyDown(vk: number, repeat = false, fromDirectClick = false, synthetic = false): void {
    if (this.fishing2dHook) return;
    if (this.privacyMode) {
      if (!repeat && !synthetic) this.onPrivacyTyping();
      return;
    }
    const now = performance.now();
    const spec = resolveKeyByVk(vk, this.keyboardLayout);
    if (!spec) return;
    if (fromDirectClick && !repeat) {
      // User clicked a key directly on KuroCat's desktop keyboard: free the left paw from the mouse
      // so both paws and tail animate naturally just like real typing.
      this.lastMouseMoveAt = -10000;
      this.mouseLeftDown = false;
    }
    this.wakeCat(now, repeat || synthetic ? 'gentle' : 'abrupt');

    const anim = this.keyAnims.get(spec.id);
    if (anim) {
      anim.pressed = true;
      anim.pressAmount = 1;
      anim.lastHitAt = now;
    }

    if (repeat) {
      this.lastAnyKeyAt = now;
      const held = this.heldKeys.get(vk);
      if (held) held.at = now;
      if (this.catTail.heldVks.has(vk)) {
        this.catTailHeldAt.set(vk, now);
      }
      return;
    }

    const prevAnyKeyAt = this.lastAnyKeyAt;
    this.lastAnyKeyAt = now;
    this.lastKeySynthetic = synthetic;
    if (!synthetic) {
      this.lastRealKeyAt = now;
      this.recentKeyTimes.push(now);
      if (this.recentKeyTimes.length > 26) this.recentKeyTimes.shift();

      // Key mashing (4+ keys within 180ms) irritates the cat slightly!
      let burstCount = 0;
      for (let i = this.recentKeyTimes.length - 1; i >= 0; i--) {
        if (now - this.recentKeyTimes[i] <= 180) burstCount++;
        else break;
      }
      if (burstCount >= 4) {
        this.pokeAnnoy(0.32, now);
      }
    }

    const impulseScale = (synthetic ? 0.42 : 1.0) * this.getSmallStageAtten();

    this.bodyBob = Math.min(1.15, this.bodyBob + 0.65 * impulseScale);
    this.kbBounce = Math.min(1, this.kbBounce + 0.45 * impulseScale);
    this.squashSpring.kick(1.85 * impulseScale);

    const activelyMousing =
      this.mouseLeftDown || this.mouseRightDown || now - this.lastMouseMoveAt < 320;
    const rawKeyPt = this.getKeyWorldCenter(spec);
    this.nameTag2d.onTypingImpulse(rawKeyPt.x < this.kbCenterX ? -1 : 1);
    const useTail = this.shouldUseTailForKey(spec, rawKeyPt, activelyMousing, prevAnyKeyAt, now);

    if (this.isAnimeSprite2DBreed()) {
      const dafeiyuLayout = this.buildDaFeiYuLayout();
      const dafeiyuMouseBusy =
        dafeiyuLayout.mouseLeft ||
        dafeiyuLayout.mouseRight ||
        now - dafeiyuLayout.mouseActiveAt < 900;
      const dafeiyuUseTail =
        useTail ||
        this.shouldUseTailForKey(spec, rawKeyPt, dafeiyuMouseBusy, prevAnyKeyAt, now);
      const pt = dafeiyuUseTail ? this.getTailTargetPoint(spec) : rawKeyPt;
      this.activeAnimeRenderer().onKeyDown(vk, pt, dafeiyuLayout, repeat, dafeiyuUseTail);
      if (this.showKeyBubbles) {
        const label = formatBubbleForVk(vk, spec, this.keyboardLayout);
        if (label) {
          this.spawnBubble(label, spec.id === 'space', pt.x, now);
        }
      }
      return;
    }

    if (Math.random() < 0.16) {
      if (Math.random() < 0.5) this.earTwitchLeft = 1;
      else this.earTwitchRight = 1;
    }

    const layout = getKeyboardLayout(this.keyboardLayout);
    const isCatFacing = this.keyboardOrientation === 'cat';
    const keyColCenter = spec.uStart + spec.uWidth * 0.5;
    const screenKeyCol = isCatFacing ? layout.totalUnits - keyColCenter : keyColCenter;
    const midCol = layout.totalUnits * 0.5;
    const keyBias = Math.max(-1, Math.min(1, (screenKeyCol - midCol) / (layout.totalUnits * 0.34)));
    this.lastKeyBias = keyBias;
    this.typingGroovePhase += 1.22 * (synthetic ? 0.55 : 1);

    let targetPoint = rawKeyPt;
    let chosen: PawState;

    if (useTail) {
      const clampedTailPt = this.getTailTargetPoint(spec);
      if (!this.catTail.active && this.catTail.reach < 0.08) {
        const hipRight = this.spinePoint(0.84, 0);
        this.catTail.tipX = hipRight.x + 126;
        this.catTail.tipY = hipRight.y - 37;
      }
      this.catTail.active = true;
      this.catTail.heldVks.add(vk);
      this.catTailHeldAt.set(vk, now);
      this.catTail.targetX = clampedTailPt.x;
      this.catTail.targetY = clampedTailPt.y;
      // Continuous typing keeps the tip planted on the keycaps: only a key that arrives after a real pause
      // gets the lift-and-slap windup, otherwise the tip would buzz at the keystroke rate.
      const sinceLastPat = now - this.catTail.patAt;
      this.catTail.patAt = now;
      if (sinceLastPat >= TAIL_PAT_WINDUP_GAP_MS) this.catTail.tapAt = now;
      this.catTail.impactSquash = 1.0;

      // Subtle playful hip shift & rock as the tail pats the chosen key!
      const tailSideSign = clampedTailPt.x >= this.catCenterX ? 1 : -1;
      this.strikeRockVel += tailSideSign * (0.95 + this.typingEnergy * 0.65) * impulseScale;
      this.squashSpring.kick(0.95 * impulseScale);
      this.headTiltSpring.kick(tailSideSign * 0.32 * impulseScale);
      if (!activelyMousing) {
        this.typingSwayVel +=
          (keyBias * 1.15 + Math.cos(this.typingGroovePhase) * 0.75) *
          (0.85 + this.typingEnergy * 0.35) *
          impulseScale;
      }

      if (this.showKeyBubbles) {
        const label = formatBubbleForVk(vk, spec, this.keyboardLayout);
        if (label) {
          this.spawnBubble(label, spec.id === 'space', clampedTailPt.x, now);
        }
      }
      return;
    }

    const splitCol =
      this.keyboardLayout === '108'
        ? isCatFacing
          ? 12.2
          : 8.4
        : this.keyboardLayout === '98'
          ? isCatFacing
            ? 10.6
            : 8.0
          : 7.5;

    if (spec.id === 'space') {
      if (activelyMousing) {
        chosen = this.rightPaw;
      } else {
        this.lastSpacePaw = this.lastSpacePaw === 'left' ? 'right' : 'left';
        chosen = this.lastSpacePaw === 'left' ? this.leftPaw : this.rightPaw;
      }
      const spaceU = isCatFacing
        ? chosen.side === 'left'
          ? spec.uStart + spec.uWidth * 0.68
          : spec.uStart + spec.uWidth * 0.32
        : chosen.side === 'left'
          ? spec.uStart + spec.uWidth * 0.32
          : spec.uStart + spec.uWidth * 0.68;
      const rY = spec.rowY ?? spec.row;
      targetPoint = this.projectKeyboardPoint(spaceU, rY + 0.50);
    } else if (activelyMousing) {
      chosen = this.rightPaw;
    } else if (screenKeyCol < splitCol) {
      chosen = this.leftPaw;
    } else {
      chosen = this.rightPaw;
    }

    const sideSign = chosen.side === 'left' ? -1 : 1;
    this.strikeRockVel += sideSign * (1.75 + this.typingEnergy * 1.25) * impulseScale;
    this.headTiltSpring.kick(sideSign * 0.42 * impulseScale);
    if (!activelyMousing) {
      // Lively groove impulse: rocks head & upper body back and forth as the cat types!
      this.typingSwayVel +=
        (keyBias * 2.1 + Math.cos(this.typingGroovePhase) * 1.65) *
        (0.9 + this.typingEnergy * 0.45) *
        impulseScale;
    }

    const prevShoulder = this.getLiveShoulder(chosen, 0);
    if (chosen.mode === 'poke' && Math.hypot(targetPoint.x - chosen.pos.x, targetPoint.y - chosen.pos.y) > 22) {
      chosen.smears.push({
        sx: prevShoulder.x,
        sy: prevShoulder.y,
        px: chosen.pos.x,
        py: chosen.pos.y,
        alpha: 0.28,
      });
      if (chosen.smears.length > 3) chosen.smears.shift();
    }

    if (chosen.mode === 'curled' || chosen.mode === 'idle') {
      const startPt = this.getLiveCurledPawPos(chosen, 0);
      chosen.pos = { x: startPt.x, y: startPt.y };
      chosen.vel = { x: 0, y: 0 };
    }
    const clampedTarget = this.clampToKeyboardSurface(targetPoint);
    chosen.mode = 'poke';
    chosen.target = clampedTarget;
    chosen.pokeTime = 0;
    chosen.impactSquash = 0.85;
    chosen.lastActiveAt = now;
    this.heldKeys.set(vk, {
      side: chosen.side,
      specId: spec.id,
      x: clampedTarget.x,
      y: clampedTarget.y,
      at: now,
    });

    const other = chosen.side === 'left' ? this.rightPaw : this.leftPaw;
    if (other.mode === 'idle' && !activelyMousing) {
      other.mode = 'curled';
      other.lastActiveAt = now;
    }

    if (this.showKeyBubbles) {
      const label = formatBubbleForVk(vk, spec, this.keyboardLayout);
      if (label) {
        this.spawnBubble(label, spec.id === 'space', targetPoint.x, now);
      }
    }
  }

  public onKeyUp(vk: number): void {
    if (this.fishing2dHook) return;
    this.dafeiyu.onKeyUp(vk);
    this.animeChibi.onKeyUp(vk);
    this.heldKeys.delete(vk);
    if (this.catTail.heldVks.has(vk)) {
      this.catTail.heldVks.delete(vk);
      this.catTailHeldAt.delete(vk);
      if (this.catTail.heldVks.size === 0) {
        this.catTail.releaseAt = performance.now();
      }
    }
    if (this.privacyMode) return;
    const spec = resolveKeyByVk(vk, this.keyboardLayout);
    if (!spec) return;
    this.wakeAction();
    let stillHeldSameSpec = false;
    for (const h of this.heldKeys.values()) {
      if (h.specId === spec.id) {
        stillHeldSameSpec = true;
        break;
      }
    }
    if (!stillHeldSameSpec) {
      const anim = this.keyAnims.get(spec.id);
      if (anim) anim.pressed = false;
    }
  }

  public onGlobalMouseMove(nx: number, ny: number): void {
    if (this.fishing2dHook) return;
    const now = performance.now();
    const moveDelta = Math.hypot(nx - this.lastMouseNX, ny - this.lastMouseNY);

    // Always capture full-screen cursor position for screen-center eye tracking even when desktop mouse is hidden
    if (!this.embedded) {
      this.hasGlobalScreenCursor = true;
    }

    // Ignore 0px synthetic repeats & tiny optical-sensor micro-jitter (~3-4px; ~7-8px when napping)
    // so the sleep countdown is never silently reset and a desk bump never wakes a sleeping cat!
    const jitterThreshold = this.asleep || this.sleepAmount > 0.35 ? 0.006 : 0.0028;
    if (moveDelta < jitterThreshold) {
      return;
    }

    this.lastMouseNX = nx;
    this.lastMouseNY = ny;
    this.lastCursorEyeAt = now;

    if (!this.mouseVisible && !this.tabletActive) {
      if (!(this.asleep && this.sleepAmount > 0.92)) {
        this.wakeAmbient(now);
      }
      return;
    }

    // Ignore micro-jitter while actively typing so a tiny desk bump never hijacks the typing paw
    const typingNow = now - this.lastAnyKeyAt < 500 || this.heldKeys.size > 0;
    if (typingNow && moveDelta < 0.015) {
      return;
    }

    // Casual mouse travel uses ambient (~23 FPS) pacing unless it wakes a sleeping cat
    // or triggers laser-pointer Curious mode in update().
    this.wakeCat(now, 'abrupt', false);
    // On desktop, onGlobalMouseMove carries true full-screen 0..1 coords; on embedded web, window pointermove feeds onPointerSpeedSample directly
    if (!this.embedded) {
      this.recordPointerSpeed(nx, ny, now);
    }
    if (this.pad.enabled && !this.tabletActive) {
      this.pad.onPointerMove(nx, ny, now);
    }
    const dir = this.keyboardOrientation === 'cat' ? -1 : 1;
    this.mouseTargetOffsetX = (nx - 0.5) * (this.isAnimeSprite2DBreed() ? 14 : 20) * dir;
    this.mouseTargetOffsetY = (ny - 0.5) * (this.isAnimeSprite2DBreed() ? 11 : 18) * dir;
    this.tabletTargetPenX = (Math.max(0, Math.min(1, nx)) - 0.5) * 2 * dir;
    this.tabletTargetPenY = (Math.max(0, Math.min(1, ny)) - 0.5) * 2 * dir;
    this.lastMouseMoveAt = now;

    this.leftPaw.mode = 'mouse';
    this.leftPaw.lastActiveAt = now;
  }

  private getMouseButtonColors(): { left: string; right: string; middle: string } {
    const primary = this.customSkin
      ? this.customSkin.accentColor
      : this.catBreed === 'dafeiyu'
        ? '#5cc8ff'
        : this.catBreed === 'ragdoll'
          ? '#7ac7ff'
          : '#d4f044';
    const scroll = this.customSkin
      ? this.customSkin.accentSideColor
      : this.catBreed === 'dafeiyu'
        ? '#2563eb'
        : this.catBreed === 'ragdoll'
          ? '#4690d8'
          : '#92ba12';

    // Pick a high-contrast complementary color for RMB so Left vs Right click are unmistakable on every skin
    const isWarmAccent = /^#(f[a-f0-9][89a-c]|ff[789a-c]|e[89a-f][789a])/i.test(primary);
    const rightColor = isWarmAccent ? '#58c7ff' : '#ff7b3b';
    return { left: primary, right: rightColor, middle: scroll };
  }

  private spawnMouseBadge(button: 'left' | 'right' | 'middle', now: number): void {
    if (this.pad.enabled && !this.tabletActive) return;
    if (!this.showKeyBubbles) return;
    const colors = this.getMouseButtonColors();
    const label = button === 'left' ? 'LMB' : button === 'right' ? 'RMB' : 'MMB';
    const color = button === 'left' ? colors.left : button === 'right' ? colors.right : colors.middle;
    const mx = this.mouseBaseX + this.mouseOffsetX;
    const my = this.mouseBaseY + this.mouseOffsetY;
    // Mouse stays cat-facing in both keyboard orientations (#92): LMB = inner/+X, RMB = outer/-X
    const sideShift = button === 'left' ? 10 : button === 'right' ? -10 : 0;

    if (this.mouseBadges.length >= 2) {
      this.mouseBadges.shift();
    }
    this.mouseBadges.push({
      id: this.nextBubbleId++,
      label,
      color,
      x: Math.max(24, mx + sideShift),
      y: my - 30,
      createdAt: now,
      lifetime: 560,
    });
  }

  public onMouseDown(button: string, point?: PadPoint): void {
    if (this.fishing2dHook) return;
    if (!this.mouseVisible && !this.tabletActive) return;
    if (this.pad.enabled && !this.tabletActive) this.pad.press(point);
    const now = performance.now();
    this.wakeCat(now, 'abrupt');
    this.squashSpring.kick(1.2);
    if (button === 'left') {
      this.mouseLeftDown = true;
      this.mouseDownAt.left = now;
      this.mouseLeftPress = 1;
      this.spawnMouseBadge('left', now);
    } else if (button === 'right') {
      this.mouseRightDown = true;
      this.mouseDownAt.right = now;
      this.mouseRightPress = 1;
      this.spawnMouseBadge('right', now);
    } else if (button === 'middle') {
      this.mouseMiddleDown = true;
      this.mouseDownAt.middle = now;
      this.mouseMiddlePress = 1;
      this.spawnMouseBadge('middle', now);
    }

    this.lastMouseMoveAt = now;
    this.lastMouseClickAt = now;
    this.dafeiyu.resetLeftHandForMouse();
    this.dafeiyu.onMouseAction(now);
    this.animeChibi.resetLeftHandForMouse();
    this.animeChibi.onMouseAction(now);
    this.leftPaw.mode = 'mouse';
    this.leftPaw.impactSquash = 0.72;
    this.leftPaw.lastActiveAt = now;
  }

  public onMouseUp(button: string): void {
    if (this.fishing2dHook) return;
    if (!this.mouseVisible && !this.tabletActive) return;
    this.wakeAction();
    if (button === 'left') {
      this.mouseLeftDown = false;
      this.mouseDownAt.left = 0;
    } else if (button === 'right') {
      this.mouseRightDown = false;
      this.mouseDownAt.right = 0;
    } else if (button === 'middle') {
      this.mouseMiddleDown = false;
      this.mouseDownAt.middle = 0;
    }
  }

  public onMouseWheel(delta = 0): void {
    if (this.fishing2dHook) return;
    if (!this.mouseVisible && !this.tabletActive) return;
    const now = performance.now();
    if (this.pad.enabled && !this.tabletActive && delta !== 0) {
      this.pad.onScroll(delta, now);
    }
    if (delta !== 0) {
      this.foundationKnobAngle = (this.foundationKnobAngle + Math.sign(delta) * 0.48) % (Math.PI * 2);
    }
    this.wakeCat(now, 'abrupt');
    this.mouseScrollFlash = 1;
    this.lastMouseMoveAt = now;
    this.lastMouseClickAt = now;
    this.dafeiyu.resetLeftHandForMouse();
    this.dafeiyu.onMouseAction(now);
    this.animeChibi.resetLeftHandForMouse();
    this.animeChibi.onMouseAction(now);
    this.leftPaw.mode = 'mouse';
    this.leftPaw.lastActiveAt = now;
  }

  private resetPetStrokes(): void {
    this.lastPetCursorX = null;
    this.lastPetCursorY = null;
    this.petAnchorX = null;
    this.petAnchorY = null;
    this.petStrokeDirX = 0;
    this.petStrokeDirY = 0;
    this.petStrokeTravel = 0;
    this.petReverseTravel = 0;
    this.petStrokeCount = 0;
  }

  private isCursorNearDafeiyuPeekHead(relX: number, relY: number): boolean {
    if (!this.isAnimeSprite2DBreed() || this.peekAmount <= 0.35) return false;
    const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
    if (this.embedded) {
      // Embedded callers pass inverse-peekTransform logical coords via clientToLogical()
      const lx = relX * this.logicalW;
      const ly = relY * this.logicalH;
      if (this.hitTestCatZoneLogical(lx, ly) !== 'head') return false;
      const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
      const s = Math.max(0.001, uniformScale);
      const leftEdge = -offsetX / s;
      const rightEdge = (this.canvas.width - offsetX) / s;
      const topEdge = -offsetY / s;
      const bottomEdge = (this.canvas.height - offsetY) / s;
      const dx = lx - pivotX;
      const dy = ly - pivotY;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const vx = pivotX + tx + dx * cos - dy * sin;
      const vy = pivotY + ty + dx * sin + dy * cos;
      return vx >= leftEdge && vx <= rightEdge && vy >= topEdge && vy <= bottomEdge;
    }
    if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return false;
    const rawX = relX * this.logicalW;
    const rawY = relY * this.logicalH;
    const dx = rawX - (pivotX + tx);
    const dy = rawY - (pivotY + ty);
    const cos = Math.cos(-rot);
    const sin = Math.sin(-rot);
    const lx = pivotX + dx * cos - dy * sin;
    const ly = pivotY + dx * sin + dy * cos;
    return this.hitTestCatZoneLogical(lx, ly) === 'head';
  }

  public onWindowCursor(relX: number, relY: number, overCat: boolean, input: 'pointer' | 'touch' = 'pointer'): void {
    if (this.fishing2dHook) return;
    const now = performance.now();
    const cursorDelta = Math.hypot(relX - this.cursorRelX, relY - this.cursorRelY);
    const hasPointerPosition = input === 'pointer';
    const effectiveOverCat =
      overCat || (hasPointerPosition && this.isCursorNearDafeiyuPeekHead(relX, relY));
    if (
      relX !== this.cursorRelX ||
      relY !== this.cursorRelY ||
      effectiveOverCat !== this.cursorOverCat ||
      hasPointerPosition !== this.hasPointerPosition
    ) {
      // Ambient cursor gaze runs at ~23 FPS instead of forcing 60-120 FPS redraws;
      // while deeply asleep with eyes closed and cursor outside the cat, skip waking entirely.
      if (!(this.asleep && this.sleepAmount > 0.92 && !effectiveOverCat)) {
        this.wakeAmbient(now);
      }
      if (cursorDelta > 0.0015) {
        this.lastCursorEyeAt = now;
      }
    }
    this.hasPointerPosition = hasPointerPosition;
    this.cursorRelX = relX;
    this.cursorRelY = relY;
    this.cursorOverCat = effectiveOverCat;

    if (effectiveOverCat && !this.treatActive && !this.mouseLeftDown && !this.mouseRightDown && now >= this.boopUntil) {
      const now = performance.now();
      const px = relX * this.logicalW;
      const py = relY * this.logicalH;
      if (this.lastPetCursorX !== null && this.lastPetCursorY !== null) {
        const dx = px - this.lastPetCursorX;
        const dy = py - this.lastPetCursorY;
        const dist = Math.hypot(dx, dy);
        if (dist > 1.5 && dist < 80) {
          this.lastPetMoveAt = now;
          const MIN_STROKE_PX = 14;
          const REQUIRED_STROKES = 2;

          if (this.petAnchorX === null || this.petAnchorY === null) {
            this.petAnchorX = this.lastPetCursorX;
            this.petAnchorY = this.lastPetCursorY;
          }

          if (this.petStrokeDirX === 0 && this.petStrokeDirY === 0) {
            const vx = px - this.petAnchorX;
            const vy = py - this.petAnchorY;
            const segLen = Math.hypot(vx, vy);
            if (segLen >= MIN_STROKE_PX) {
              this.petStrokeDirX = vx / segLen;
              this.petStrokeDirY = vy / segLen;
              this.petStrokeTravel = segLen;
              this.petReverseTravel = 0;
            }
          } else {
            const ux = dx / dist;
            const uy = dy / dist;
            const dot = ux * this.petStrokeDirX + uy * this.petStrokeDirY;
            if (dot >= 0.35) {
              // Continuing along the same straight pass across the cat
              this.petStrokeTravel += dist;
              this.petReverseTravel = Math.max(0, this.petReverseTravel - dist * 0.5);
            } else {
              // Reversing or curving (back-and-forth petting / circular rub)
              this.petReverseTravel += dist;
              if (this.petStrokeTravel >= MIN_STROKE_PX && this.petReverseTravel >= MIN_STROKE_PX) {
                this.petStrokeCount += 1;
                this.petStrokeDirX = ux;
                this.petStrokeDirY = uy;
                this.petStrokeTravel = this.petReverseTravel;
                this.petReverseTravel = 0;
                this.petAnchorX = this.lastPetCursorX;
                this.petAnchorY = this.lastPetCursorY;
              }
            }
          }

          // Only unlock petting energy & purring after intentional back-and-forth / circular strokes (Fixes #13)
          if (this.petStrokeCount >= REQUIRED_STROKES) {
            const zone = this.hitTestCatZoneLogical(px, py);
            if (zone === 'chin') {
              this.chinScratchEnergy = Math.min(1.4, this.chinScratchEnergy + dist * 0.018);
              this.nextHeartAt = Math.min(this.nextHeartAt, now + 180);
              this.onInteractionSync?.({ kind: 'pet', zone: 'chin' });
            } else {
              this.petEnergy = Math.min(1, this.petEnergy + dist * 0.015);
              if (this.petEnergy > 0.55) {
                this.hadHeartyPet = true;
              }
              this.onInteractionSync?.({ kind: 'pet', zone: 'head' });
            }
            this.wakeCat(now, 'gentle');
            this.wakeAt = -10000;
            this.isCross = false;
            this.annoy = 0;
          }
        }
      } else {
        this.petAnchorX = px;
        this.petAnchorY = py;
      }
      this.lastPetCursorX = px;
      this.lastPetCursorY = py;
    } else {
      this.resetPetStrokes();
    }
  }

  // ---- Keyboard projection ----

  private projectKeyboardPoint(uCol: number, rowPos: number): Vec2 {
    const layout = getKeyboardLayout(this.keyboardLayout);
    const isCatFacing = this.keyboardOrientation === 'cat';
    const screenU = isCatFacing ? layout.totalUnits - uCol : uCol;
    const screenRow = isCatFacing ? layout.totalRows - rowPos : rowPos;

    const padX = 7;
    const padY = 6;
    const innerW = this.kbWidth - padX * 2;
    const innerH = this.kbHeight - padY * 2;
    const localX = -innerW / 2 + (screenU / layout.totalUnits) * innerW;
    const localY = -innerH / 2 + (screenRow / layout.totalRows) * innerH;

    const depthFactor = 0.94 + (screenRow / layout.totalRows) * 0.09;
    const px = localX * depthFactor;
    const py = localY;

    const cos = Math.cos(this.kbTiltRad);
    const sin = Math.sin(this.kbTiltRad);
    return {
      x: this.kbCenterX + px * cos - py * sin,
      y: this.kbCenterY + px * sin + py * cos,
    };
  }

  private getKeyWorldCenter(spec: KeySpec): Vec2 {
    const layout = getKeyboardLayout(this.keyboardLayout);
    const isCatFacing = this.keyboardOrientation === 'cat';
    const uClamped = Math.max(0.65, Math.min(layout.totalUnits - 0.65, spec.uStart + spec.uWidth * 0.5));
    const rY = spec.rowY ?? spec.row;
    const rSpan = spec.rowSpan ?? 1;
    let rowPos = rY + rSpan * 0.5;
    if (isCatFacing && rY <= 0.1) {
      rowPos = rY + 0.68;
    } else if (!isCatFacing && rY + rSpan >= layout.totalRows - 0.1) {
      rowPos = rY + rSpan - (rSpan < 1 ? rSpan / 2 : 0.68);
    }
    return this.projectKeyboardPoint(uClamped, rowPos);
  }

  private clampToKeyboardSurface(pt: Vec2): Vec2 {
    // Transform into keyboard-local space and clamp so the plump paw pad NEVER extends past the keyboard bezel!
    const dx = pt.x - this.kbCenterX;
    const dy = pt.y - this.kbCenterY;
    const cos = Math.cos(-this.kbTiltRad);
    const sin = Math.sin(-this.kbTiltRad);
    const lx = dx * cos - dy * sin;
    const ly = dx * sin + dy * cos;

    const maxX = this.kbWidth * 0.5 - 15;
    const minY = -this.kbHeight * 0.5 + 8;
    const maxY = this.kbHeight * 0.5 - 14;
    const cx = Math.max(-maxX, Math.min(maxX, lx));
    const cy = Math.max(minY, Math.min(maxY, ly));

    const rcos = Math.cos(this.kbTiltRad);
    const rsin = Math.sin(this.kbTiltRad);
    return {
      x: this.kbCenterX + cx * rcos - cy * rsin,
      y: this.kbCenterY + cx * rsin + cy * rcos,
    };
  }

  private spawnBubble(label: string, isSpace: boolean, keyX: number, now: number): void {
    if (this.bubbles.length >= 6) {
      this.bubbles.shift();
    }
    const minX = this.keyboardLayout === '108' ? 145 : this.keyboardLayout === '98' ? 136 : 125;
    const maxX = this.logicalW - 105;
    const baseX = Math.max(minX, Math.min(maxX, keyX * 0.45 + this.kbCenterX * 0.55));
    const staggerY = 258 + ((this.nextBubbleId % 3) - 1) * 10 + (Math.random() - 0.5) * 6;
    this.bubbles.push({
      id: this.nextBubbleId++,
      label,
      isSpace,
      x: baseX,
      targetX: baseX,
      y: 292,
      targetY: staggerY,
      rot: ((Math.random() - 0.5) * 4.5 * Math.PI) / 180,
      createdAt: now,
      lifetime: 940,
    });
    this.layoutBubbles();
  }

  private layoutBubbles(): void {
    const count = this.bubbles.length;
    if (count === 0) return;

    const widths = this.bubbles.map((b) => (b.isSpace ? 40 : Math.max(25, b.label.length * 7.5 + 14)));
    const gap = 3.5;
    const totalW = widths.reduce((a, b) => a + b, 0) + gap * (count - 1);
    const anchor = this.kbCenterX + 12;
    const leftBound = this.keyboardLayout === '108' ? 140 : this.keyboardLayout === '98' ? 133 : 126;
    const rightBound = this.logicalW - 82;
    let cursor = Math.max(leftBound, Math.min(rightBound - totalW, anchor - totalW * 0.5));

    for (let i = 0; i < count; i++) {
      const w = widths[i];
      this.bubbles[i].targetX = cursor + w * 0.5;
      cursor += w + gap;
    }
  }

  // ---- Simulation update ----

  private update(dt: number, now: number): void {
    this.elapsed += dt;
    if (this.santaHatVisible) {
      this.santaHatPhase = (this.santaHatPhase + dt * 2.2) % (Math.PI * 2);
    }

    // Cross-platform lost-MouseUp safety fallback (Fixes #4 on macOS/Linux/web; Windows also reconciles via GetAsyncKeyState)
    const MOUSE_STUCK_FALLBACK_MS = 10_000;
    const lastMouseActivity = Math.max(this.lastMouseMoveAt, this.lastMouseClickAt);
    if (
      this.mouseLeftDown &&
      now - Math.max(lastMouseActivity, this.mouseDownAt.left) > MOUSE_STUCK_FALLBACK_MS
    ) {
      this.mouseLeftDown = false;
      this.mouseDownAt.left = 0;
    }
    if (
      this.mouseRightDown &&
      now - Math.max(lastMouseActivity, this.mouseDownAt.right) > MOUSE_STUCK_FALLBACK_MS
    ) {
      this.mouseRightDown = false;
      this.mouseDownAt.right = 0;
    }
    if (
      this.mouseMiddleDown &&
      now - Math.max(lastMouseActivity, this.mouseDownAt.middle) > MOUSE_STUCK_FALLBACK_MS
    ) {
      this.mouseMiddleDown = false;
      this.mouseDownAt.middle = 0;
    }

    // Cross-platform lost-KeyUp safety fallback (Fixes #3)
    const KEY_HOLD_STALE_MS = 15_000;
    for (const [vk, held] of this.heldKeys) {
      if (now - held.at > KEY_HOLD_STALE_MS) {
        this.heldKeys.delete(vk);
        const anim = this.keyAnims.get(held.specId);
        if (anim) anim.pressed = false;
      }
    }
    for (const [vk, heldAt] of this.catTailHeldAt) {
      if (now - heldAt > KEY_HOLD_STALE_MS) {
        this.catTailHeldAt.delete(vk);
        this.catTail.heldVks.delete(vk);
        if (this.catTail.heldVks.size === 0) {
          this.catTail.releaseAt = now;
        }
      }
    }

    if (this.petStrokeCount > 0 && now - this.lastPetMoveAt > 2200) {
      this.resetPetStrokes();
    }

    const mLerp = 1 - Math.exp(-28 * dt);
    const prevMouseX = this.mouseOffsetX;
    this.mouseOffsetX += (this.mouseTargetOffsetX - this.mouseOffsetX) * mLerp;
    this.mouseOffsetY += (this.mouseTargetOffsetY - this.mouseOffsetY) * mLerp;
    if (this.mouseStyle === 'critter' && !this.pad.enabled) {
      const mvx = dt > 0.0005 ? (this.mouseOffsetX - prevMouseX) / dt : 0;
      const tailFreq = 2.0 + Math.min(3.4, Math.abs(mvx) * 0.025);
      this.critterTailPhase = (this.critterTailPhase + dt * tailFreq) % (Math.PI * 2);
      const tForce = -mvx * 0.065 - this.critterTailLag * 18 - this.critterTailVel * 5.6;
      this.critterTailVel += tForce * dt;
      this.critterTailLag = Math.max(-7, Math.min(7, this.critterTailLag + this.critterTailVel * dt));
    }
    if (!this.mouseLeftDown && this.mouseLeftPress > 0) {
      this.mouseLeftPress = Math.max(0, this.mouseLeftPress - dt * 5.8);
    }
    if (!this.mouseRightDown && this.mouseRightPress > 0) {
      this.mouseRightPress = Math.max(0, this.mouseRightPress - dt * 5.8);
    }
    if (!this.mouseMiddleDown && this.mouseMiddlePress > 0) {
      this.mouseMiddlePress = Math.max(0, this.mouseMiddlePress - dt * 5.8);
    }
    this.mouseScrollFlash = Math.max(0, this.mouseScrollFlash - dt * 4.5);
    this.mouseBadges = this.mouseBadges.filter((b) => now - b.createdAt < b.lifetime);
    if (this.isFoundationRgbKeyboard() || this.isMilkTeaRgbMouse()) {
      this.foundationRgbPhase = (this.foundationRgbPhase + dt * 0.85) % (Math.PI * 2);
    }

    while (this.recentKeyTimes.length > 0 && now - this.recentKeyTimes[0] > 950) {
      this.recentKeyTimes.shift();
    }
    const fishing2dLocked = Boolean(this.fishing2dHook && !this.privacyMode && !this.treatActive);
    if (fishing2dLocked) {
      this.recentKeyTimes.length = 0;
      this.heldKeys.clear();
      this.catTail.active = false;
      this.catTail.reach = 0;
      this.catTail.heldVks.clear();
      this.catTailHeldAt.clear();
      this.bubbles.length = 0;
      this.mouseBadges.length = 0;
      this.leftPaw.mode = 'idle';
      this.rightPaw.mode = 'idle';
    }
    const targetTypingEnergy = fishing2dLocked ? 0 : Math.min(1, this.recentKeyTimes.length / 7);
    this.typingEnergy += (targetTypingEnergy - this.typingEnergy) * (1 - Math.exp(-9 * dt));

    const isTypingRecently =
      !fishing2dLocked &&
      (now - this.lastAnyKeyAt < 650 ||
        this.heldKeys.size > 0 ||
        this.catTail.heldVks.size > 0);
    const isCatMode = !this.isAnimeSprite2DBreed();

    // 1) Alive cat emotional states: sleep (loaf + Zzz), curious (laser-pointer eyes), annoy -> cross (airplane ears + tail desk-thump),
    //    rich idle vignettes (doze, yawn, stretch, groom, knead), scruffed drag, boop, chin scratch & tail poke!
    // Keep Edge-Peek docked during password privacy mode so the cat simply closes its eyes in place instead of jumping out to cover them.
    const previewWanted = this.peekPreviewEdge !== 'none';
    const scruffWanted = isCatMode && !this.privacyMode && !previewWanted && (this.isDragging || now < this.scruffDemoUntil);
    const peekWanted = previewWanted || (this.peekEdge !== 'none' && !scruffWanted);
    const peekGoal = previewWanted ? 0.90 : peekWanted ? 1.0 : 0.0;
    this.peekAmount = Math.max(0, Math.min(1.06, this.peekSpring.step(peekGoal, dt)));
    const peekClamped = Math.min(1, this.peekAmount);
    const peekHoverWanted = (peekWanted && !this.privacyMode && this.cursorOverCat) || previewWanted ? 1 : 0;
    this.peekHover = Math.max(0, Math.min(1, this.peekHoverSpring.step(peekHoverWanted, dt)));
    this.peekTransform = this.computePeekTransform2D();
    const wasScruffDemo = !this.isDragging && this.scruffDemoUntil > 0 && now >= this.scruffDemoUntil;
    if (wasScruffDemo) {
      this.scruffDemoUntil = -10000;
      if (this.scruffAmount > 0.25) {
        this.onScruffLand(now);
      }
    }
    this.scruffAmount = Math.max(0, Math.min(1.12, this.scruffSpring.step(scruffWanted ? 1 : 0, dt)));
    const scruffClamped = Math.min(1, this.scruffAmount);
    const scruffTargetSwing = scruffWanted
      ? Math.max(-2.0, Math.min(2.0, -this.scruffDragVelX * 1.05 + Math.sin(this.elapsed * 3.9) * (now < this.scruffDemoUntil ? 1.05 : 0.44)))
      : 0;
    this.scruffSwing = Math.max(-2.2, Math.min(2.2, this.scruffSwingSpring.step(scruffTargetSwing, dt)));
    this.scruffDragVelX *= Math.exp(-5.5 * dt);

    // Scruff-shake dizzy state (spinning spiral eyes + drunken sway + orbiting stars + recovery head-shake!)
    const dizzyActive = isCatMode && !this.privacyMode && now < this.dizzyUntil;
    this.dizzyAmount += ((dizzyActive ? 1 : 0) - this.dizzyAmount) * (1 - Math.exp(-(dizzyActive ? 14 : 5.5) * dt));
    if (this.dizzyAmount < 0.004 && !dizzyActive) this.dizzyAmount = 0;
    if (this.dizzyAmount > 0.004) {
      this.dizzyPhase = (this.dizzyPhase + dt * (7.2 + this.dizzyAmount * 3.6 + Math.abs(this.scruffSwing) * 2.1)) % (Math.PI * 2);
      this.dizzyWobblePhase = (this.dizzyWobblePhase + dt * 4.4) % (Math.PI * 2);
      this.dizzyStarPhase = (this.dizzyStarPhase + dt * 3.4) % (Math.PI * 2);
    }

    // Nose Boop cross-eyed recoil + tiny kitten sneeze puff
    const boopActive = isCatMode && !this.privacyMode && !scruffWanted && now < this.boopUntil;
    const boopElapsed = boopActive ? (now - this.boopStartAt) / 1000 : -1;
    const targetBoop = boopActive ? 1 : 0;
    this.boopAmount += (targetBoop - this.boopAmount) * (1 - Math.exp(-(boopActive ? 18 : 8) * dt));
    if (this.boopAmount < 0.004 && !boopActive) this.boopAmount = 0;
    this.boopCrossEye =
      boopActive && boopElapsed >= 0 && boopElapsed < 1.62
        ? Math.sin(Math.min(1, boopElapsed / 0.08) * (Math.PI * 0.5)) * (1 - Math.max(0, (boopElapsed - 1.18) / 0.44))
        : 0;
    if (boopActive && boopElapsed >= 0.42 && !this.boopSneezeFired) {
      this.boopSneezeFired = true;
      this.squashSpring.kick(2.6);
      const headPt = this.spinePoint(0.24, 0);
      for (const s of [-1, 0, 1] as const) {
        this.fxParticles.push({
          kind: 'sneeze',
          x: headPt.x + this.faceTurnX * 0.7 + s * 7,
          y: headPt.y + 14,
          vx: s * 46 + (Math.random() - 0.5) * 14,
          vy: 12 + Math.random() * 14,
          size: 7.5 - Math.abs(s) * 1.4,
          createdAt: now,
          lifetime: 380,
        });
      }
    }
    this.boopShake =
      boopActive && boopElapsed >= 0.42 && boopElapsed < 0.84
        ? Math.sin((boopElapsed - 0.42) * 44) * 0.20 * (1 - (boopElapsed - 0.42) / 0.42)
        : 0;

    // Chin scratch energy + warm floating hearts
    this.chinScratchEnergy = Math.max(
      0,
      this.chinScratchEnergy - dt * (this.cursorOverCat ? 0.20 : 0.95),
    );
    const chinActive = isCatMode && !this.privacyMode && !this.isCross && !scruffWanted && this.chinScratchEnergy > 0.22;
    this.chinAmount += ((chinActive ? 1 : 0) - this.chinAmount) * (1 - Math.exp(-10 * dt));
    if (this.chinAmount < 0.004 && !chinActive) this.chinAmount = 0;
    if (chinActive && this.chinAmount > 0.42 && now >= this.nextHeartAt) {
      this.nextHeartAt = now + 440 + Math.random() * 240;
      const headPt = this.spinePoint(0.24, 0);
      const side = Math.random() < 0.5 ? -1 : 1;
      this.fxParticles.push({
        kind: 'heart',
        x: headPt.x + side * (36 + Math.random() * 14),
        y: headPt.y + 4 + Math.random() * 10,
        vx: side * 8,
        vy: -32 - Math.random() * 12,
        size: 12 + Math.random() * 3,
        createdAt: now,
        lifetime: 1450,
      });
    }

    // Tail poke recoil + suspicious side glance + synced "老吴~" angry yowl mouth envelope
    this.tailRecoil = Math.max(0, Math.min(1.2, this.tailRecoilSpring.step(0, dt)));
    const tailGlanceNow = isCatMode && !this.privacyMode && !this.isCross && !scruffWanted && now < this.tailGlanceUntil;
    this.tailGlanceAmount += ((tailGlanceNow ? 1 : 0) - this.tailGlanceAmount) * (1 - Math.exp(-12 * dt));
    if (this.tailGlanceAmount < 0.004 && !tailGlanceNow) this.tailGlanceAmount = 0;
    const tailYowlSample =
      isCatMode && !this.privacyMode && !scruffWanted && !boopActive && !dizzyActive
        ? sampleTailYowlMouth((now - this.tailYowlStartAt) / 1000)
        : { open: 0, width: 1 };
    this.tailYowlAmount += (tailYowlSample.open - this.tailYowlAmount) * (1 - Math.exp(-38 * dt));
    if (this.tailYowlAmount < 0.004 && tailYowlSample.open <= 0) this.tailYowlAmount = 0;
    this.tailYowlWidth += (tailYowlSample.width - this.tailYowlWidth) * (1 - Math.exp(-28 * dt));

    // Interactive "喂猫条" (Churu squeeze-tube treat) 2D state machine
    this.updateTreatState2D(dt, now);

    const sleepAfterMs = this.embedded ? 20_000 : 28_000;
    const idleMs = now - this.lastInputAt;
    const blockingSleep =
      this.agentThinking ||
      scruffWanted ||
      dizzyActive ||
      peekWanted ||
      boopActive ||
      chinActive ||
      this.treatActive ||
      this.petEnergy >= 0.15 ||
      (this.pad.enabled && this.pad.points.length > 0) ||
      (this.idleAct !== null && ['doze', 'yawn', 'stretch', 'groom', 'knead'].includes(this.idleAct.kind));
    if (isCatMode && !this.privacyMode && !this.asleep && !blockingSleep && idleMs > sleepAfterMs) {
      this.asleep = true;
      this.isCross = false;
      this.idleAct = null;
      this.nextZAt = now + 900;
    }
    const wantSleep = isCatMode && this.asleep && !this.agentThinking && !this.privacyMode && !scruffWanted ? 1 : 0;
    this.sleepAmount += (wantSleep - this.sleepAmount) * (1 - Math.exp(-(wantSleep ? 1.5 : 6.5) * dt));
    if (this.sleepAmount < 0.002 && !wantSleep) this.sleepAmount = 0;

    // Phase-integrated breath & tail drift oscillators: varying frequency smoothly NEVER chirps or jitters after long uptime!
    const breathFreq = 2.1 - this.sleepAmount * 0.95;
    this.breathPhase = (this.breathPhase + dt * breathFreq) % (Math.PI * 2);
    const tailDriftFreq = 0.9 + this.typingEnergy * 1.4 + (this.treatActive ? 2.1 : 0);
    this.tailDriftPhase = (this.tailDriftPhase + dt * tailDriftFreq) % (Math.PI * 2);

    // Fast pointer speed over last 220ms triggers Curious (laser-pointer big round eyes!)
    // Never false-trigger Curious while grumpy (isCross), scruffed, booped or actively typing!
    while (this.pointerSamples.length > 0 && now - this.pointerSamples[0].t > 220) {
      this.pointerSamples.shift();
    }
    const pointerSpeed =
      this.pointerSamples.reduce((acc, s) => acc + s.dist, 0) / 0.22;
    const canTriggerCurious =
      isCatMode &&
      !this.asleep &&
      !this.privacyMode &&
      !this.isCross &&
      !scruffWanted &&
      !boopActive &&
      !chinActive &&
      now - this.lastAnyKeyAt > 900;
    if (canTriggerCurious && this.pointerSamples.length >= 4 && pointerSpeed > 0.92) {
      this.curiousUntil = Math.max(this.curiousUntil, now + 2200);
    }
    const curiousNow =
      isCatMode &&
      !this.asleep &&
      !this.privacyMode &&
      !this.isCross &&
      !scruffWanted &&
      !boopActive &&
      (now < this.curiousUntil || (this.treatActive && (this.treatPhase === 'tracking' || this.treatPhase === 'approach')));
    this.curiousAmount = Math.max(0, Math.min(1.2, this.curiousSpring.step(curiousNow ? 1 : 0, dt)));
    const curiousClamped = Math.min(1, this.curiousAmount);

    // Annoyance accumulates from sustained furious typing (>8.5 CPS) or key mashing (in onKeyDown),
    // caps grumpy outbursts to <=4.5s with an 8s cooldown so continuous typing never traps the cat angry (#188)
    if (isCatMode && !this.privacyMode && !this.asleep && !scruffWanted) {
      if (this.isCross) {
        this.annoy = Math.max(0, this.annoy - 0.18 * dt);
        const crossAge = now - this.crossSince;
        if (crossAge >= 4500 || (crossAge > 3200 && this.annoy < 0.26)) {
          this.isCross = false;
          this.annoy = 0;
          this.crossCooldownUntil = now + 8000;
        }
      } else if (now < this.crossCooldownUntil) {
        this.annoy = 0;
      } else {
        const cps = this.recentKeyTimes.length / 0.95;
        if (cps > 8.5) {
          this.pokeAnnoy((cps - 8.5) * 0.055 * dt, now);
        }
        if (now - this.lastPokeAt > 2200) {
          this.annoy = Math.max(0, this.annoy - 0.15 * dt);
        }
        if (this.annoy >= 0.62) {
          this.isCross = true;
          this.crossSince = now;
          this.crossHuffDir = this.cursorRelX >= 0.5 ? -1 : 1;
          this.thumpPhase = 0;
          this.curiousUntil = -10000;
          this.idleAct = null;
        }
      }
    } else {
      this.isCross = false;
      this.annoy = Math.max(0, this.annoy - 0.35 * dt);
    }
    // Moving the mouse never cancels grumpy mode; only cooling down naturally (or demo button) clears it
    const crossTarget = this.isCross ? 1 : 0;
    this.crossAmount = Math.max(0, Math.min(1, this.crossSpring.step(crossTarget, dt)));

    // Track hearty petting end -> naturally rewards user with cozy biscuit kneading!
    if (this.hadHeartyPet && this.petEnergy < 0.14 && this.petEndedAt < now - 8000) {
      this.petEndedAt = now;
    }

    // Continuous AI-companion "Thinking (思考中)" state (yields cleanly to user interactions, strict phase accumulation)
    const mouseHolding =
      this.mouseLeftDown ||
      this.mouseRightDown ||
      this.mouseMiddleDown ||
      (this.pad.enabled && this.pad.points.length > 0) ||
      now - this.lastMouseMoveAt < (this.isAnimeSprite2DBreed() ? 900 : 2200);
    const gamepadHolding =
      this.gamepadActive && !this.privacyMode && !this.asleep && this.peekAmount < 0.22;
    const wantThink =
      this.agentThinking &&
      !this.privacyMode &&
      !this.treatActive &&
      !this.isCross &&
      !scruffWanted &&
      !dizzyActive &&
      !boopActive &&
      !chinActive &&
      this.petEnergy < 0.15 &&
      this.peekAmount < 0.05 &&
      !peekWanted &&
      !isTypingRecently &&
      !gamepadHolding &&
      !fishing2dLocked;
    this.thinkWanted = wantThink;
    this.thinkAmt += ((wantThink ? 1 : 0) - this.thinkAmt) * (1 - Math.exp(-(wantThink ? 5.5 : 8.5) * dt));
    if (this.thinkAmt < 0.002 && !wantThink) this.thinkAmt = 0;
    if (this.thinkAmt > 0.005) {
      this.thinkPhase = (this.thinkPhase + dt * 1.45) % (Math.PI * 2);
    }

    // Idle fidgets & feline life vignettes (tilt, ear, slowBlink, look, tail + doze, yawn, stretch, groom, knead!)
    if (this.agentThinking) {
      this.idleAct = null;
    }
    if (this.idleAct && now > this.idleAct.t0 + this.idleAct.dur) {
      this.idleAct = null;
    }
    if (
      isCatMode &&
      !this.agentThinking &&
      !this.idleAct &&
      !this.asleep &&
      !this.privacyMode &&
      !scruffWanted &&
      !peekWanted &&
      !boopActive &&
      !chinActive &&
      !this.treatActive &&
      this.petEnergy < 0.15 &&
      !this.isCross &&
      !curiousNow
    ) {
      const hour = new Date().getHours();
      const isLateNight = hour >= 23 || hour < 5;
      const dozeStartMs = this.embedded ? 13_500 : isLateNight ? 16_000 : 20_500;
      const yawnStartMs = this.embedded ? 10_000 : isLateNight ? 11_500 : 14_500;

      if (this.hadHeartyPet && now - this.petEndedAt > 1200 && now - this.petEndedAt < 6000) {
        this.hadHeartyPet = false;
        this.idleAct = { kind: 'knead', t0: now, dur: 3800, side: 1 };
        this.kneadPhase = 0;
        this.nextIdleActAt = now + 5600;
        this.wakeAmbient(now);
      } else if (!this.dozeDoneThisIdle && idleMs > dozeStartMs && idleMs < sleepAfterMs - 1500) {
        this.dozeDoneThisIdle = true;
        this.dozeJoltFired = false;
        this.idleAct = { kind: 'doze', t0: now, dur: 3500, side: Math.random() < 0.5 ? -1 : 1 };
        this.nextIdleActAt = now + 4800;
        this.wakeAmbient(now);
      } else if (!this.yawnDoneThisIdle && idleMs > yawnStartMs && idleMs < dozeStartMs) {
        this.yawnDoneThisIdle = true;
        this.idleAct = { kind: 'yawn', t0: now, dur: 2500, side: Math.random() < 0.5 ? -1 : 1 };
        this.nextIdleActAt = now + 4200;
        this.wakeAmbient(now);
      } else if (now >= this.nextIdleActAt && idleMs > 2600) {
        const pool: IdleFidget['kind'][] =
          idleMs > 7500
            ? ['tilt', 'ear', 'slowBlink', 'look', 'tail', 'groom', 'groom', 'stretch', 'knead', 'yawn']
            : ['tilt', 'tilt', 'ear', 'slowBlink', 'look', 'tail'];
        const kind = pool[Math.floor(Math.random() * pool.length)];
        const durMap: Record<IdleFidget['kind'], number> = {
          tilt: 1900,
          ear: 460,
          slowBlink: 1450,
          look: 2100,
          tail: 1100,
          doze: 3500,
          yawn: 2500,
          stretch: 2700,
          groom: 3400,
          knead: 3800,
        };
        this.dozeJoltFired = false;
        this.groomSparkleSpawned = false;
        this.kneadPhase = 0;
        this.idleAct = {
          kind,
          t0: now,
          dur: durMap[kind],
          side: Math.random() < 0.5 ? -1 : 1,
        };
        this.nextIdleActAt = now + durMap[kind] + 3200 + Math.random() * 4400;
        this.wakeAmbient(now);
      }
    }
    const act = this.idleAct;
    const actU = act ? Math.max(0, Math.min(1, (now - act.t0) / act.dur)) : 0;
    const smoothstep = (a: number, b: number, x: number) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const actEnv = act ? smoothstep(0, 0.25, actU) * (1 - smoothstep(0.7, 1, actU)) : 0;

    // Drive rich idle vignette continuous envelopes
    let targetDozeLid = 0;
    let targetDozeNod = 0;
    let targetYawn = 0;
    let targetStretch = 0;
    let targetGroom = 0;
    let targetGroomLick = 0;
    let targetEarPressL = 0;
    let targetEarPressR = 0;
    let targetKnead = 0;
    let groomHeadBob = 0;
    let groomHeadTilt = 0;
    let dozeTilt = 0;

    if (act && act.kind === 'doze') {
      if (actU < 0.54) {
        const p = actU / 0.54;
        // Two sleepy head-dips getting heavier before snapping awake!
        const dipWave = p < 0.42 ? Math.sin((p / 0.42) * Math.PI) * 0.45 : smoothstep(0.38, 1.0, p);
        targetDozeLid = Math.min(0.86, 0.25 + dipWave * 0.65);
        targetDozeNod = dipWave;
        dozeTilt = act.side * 0.14 * dipWave;
      } else {
        if (!this.dozeJoltFired) {
          this.dozeJoltFired = true;
          this.squashSpring.kick(-2.2);
          this.headTiltSpring.kick(-act.side * 1.6);
          this.earPerkSpring.kick(2.6);
          this.earTwitchLeft = 1;
          this.earTwitchRight = 1;
        }
        const post = (actU - 0.54) / 0.46;
        // Wide awake startled glance left/right, then soft sleepy blink at end
        targetDozeLid = post > 0.72 ? Math.sin(((post - 0.72) / 0.28) * Math.PI) * 0.75 : 0;
        targetDozeNod = -0.18 * (1 - smoothstep(0, 0.35, post));
        dozeTilt = -act.side * 0.12 * Math.sin(Math.min(1, post / 0.55) * Math.PI);
      }
    } else if (act && act.kind === 'yawn') {
      targetYawn = smoothstep(0.06, 0.34, actU) * (1 - smoothstep(0.68, 0.94, actU));
      if (actU > 0.82 && actU < 0.96) {
        // Cute tiny post-yawn satisfaction shiver
        dozeTilt = Math.sin((actU - 0.82) * 58) * 0.08 * (1 - (actU - 0.82) / 0.14);
      }
    } else if (act && act.kind === 'stretch') {
      targetStretch = smoothstep(0.06, 0.28, actU) * (1 - smoothstep(0.74, 0.96, actU));
    } else if (act && act.kind === 'groom') {
      targetGroom = smoothstep(0.0, 0.14, actU) * (1 - smoothstep(0.86, 1.0, actU));
      if (actU >= 0.12 && actU < 0.44) {
        // 2 rhythmic paw licks
        const lp = ((actU - 0.12) / 0.32) * 2;
        const beat = Math.sin((lp % 1) * Math.PI);
        targetGroomLick = beat;
        groomHeadBob = beat * 0.45;
        groomHeadTilt = act.side * 0.13;
      } else if (actU >= 0.44 && actU < 0.84) {
        // 2 sweeping face-wash wipes pressing the same-side ear softly down!
        const wp = ((actU - 0.44) / 0.40) * 2;
        const frac = wp % 1;
        const earContact = Math.sin(smoothstep(0.18, 0.78, frac) * Math.PI);
        if (act.side < 0) targetEarPressL = earContact;
        else targetEarPressR = earContact;
        groomHeadTilt = act.side * (-0.10 + Math.sin(frac * Math.PI) * 0.18);
      } else if (actU >= 0.84 && !this.groomSparkleSpawned) {
        this.groomSparkleSpawned = true;
        const headPt = this.spinePoint(0.24, 0);
        for (const k of [0, 1]) {
          this.fxParticles.push({
            kind: 'sparkle',
            x: headPt.x + act.side * (34 + k * 14),
            y: headPt.y - 10 + k * 16,
            vx: act.side * (10 + k * 6),
            vy: -18 - k * 8,
            size: 10 - k * 2,
            createdAt: now,
            lifetime: 640,
          });
        }
      }
    } else if (act && act.kind === 'knead') {
      targetKnead = smoothstep(0.0, 0.14, actU) * (1 - smoothstep(0.84, 1.0, actU));
      this.kneadPhase += dt * 4.4;
    }

    const vigLerp = 1 - Math.exp(-12 * dt);
    this.dozeLidClose += (targetDozeLid - this.dozeLidClose) * vigLerp;
    this.dozeNod += (targetDozeNod - this.dozeNod) * (1 - Math.exp(-9 * dt));
    this.yawnAmount += (targetYawn - this.yawnAmount) * vigLerp;
    this.stretchAmount += (targetStretch - this.stretchAmount) * (1 - Math.exp(-8 * dt));
    this.groomAmount += (targetGroom - this.groomAmount) * vigLerp;
    this.groomLickAmount += (targetGroomLick - this.groomLickAmount) * (1 - Math.exp(-18 * dt));
    this.groomEarPressLeft += (targetEarPressL - this.groomEarPressLeft) * (1 - Math.exp(-16 * dt));
    this.groomEarPressRight += (targetEarPressR - this.groomEarPressRight) * (1 - Math.exp(-16 * dt));
    this.kneadAmount += (targetKnead - this.kneadAmount) * (1 - Math.exp(-9 * dt));

    // 2) Staggered 240Hz spring posture (body & hunch follow a beat behind head & eyes!)
    const peekCalm = 1 - peekClamped;
    const targetHunch = scruffClamped > 0.1 || peekWanted
      ? 0
      : isTypingRecently
        ? 0.45 + this.typingEnergy * 0.55
        : curiousClamped * 0.28 + groomHeadBob * 0.52 + this.kneadAmount * 0.24;
    this.typingHunch = Math.max(0, Math.min(1.2, this.hunchSpring.step(targetHunch * peekCalm, dt)));
    this.squashSpring.step(
      (this.sleepAmount * 0.35 -
        curiousClamped * 0.25 -
        this.yawnAmount * 0.30 -
        this.stretchAmount * 0.38 -
        scruffClamped * 0.28) *
        peekCalm,
      dt,
    );

    const eulerSteps = dt > 0.05 ? Math.min(16, Math.ceil(dt / 0.04)) : 1;
    const eulerDt = dt / eulerSteps;
    for (let s = 0; s < eulerSteps; s++) {
      const rockAcc = -this.strikeRock * 140 - this.strikeRockVel * 14;
      this.strikeRockVel += rockAcc * eulerDt;
      this.strikeRock = Math.max(-1, Math.min(1, this.strikeRock + this.strikeRockVel * eulerDt));
    }

    this.bodyBob = Math.max(0, this.bodyBob - dt * 11.5);
    this.kbBounce = Math.max(0, this.kbBounce - dt * 15);

    // Playful left-right body & head groove sway during pure typing (damped cleanly while peeking so head stays centered between paws!)
    const pureTypingActive = !peekWanted && isTypingRecently && this.leftPaw.mode !== 'mouse';
    if (pureTypingActive) {
      this.typingGroovePhase += dt * (4.8 + this.typingEnergy * 5.2);
    }
    const syntheticTyping = this.lastKeySynthetic && now - this.lastRealKeyAt > 650;
    const typingMotionAtten = (syntheticTyping ? 0.42 : 1.0) * this.getSmallStageAtten();
    const grooveWave = Math.sin(this.typingGroovePhase) * (0.58 + this.typingEnergy * 0.44);
    const kneadSway = this.kneadAmount > 0.05 ? Math.sin(this.kneadPhase) * 0.22 * this.kneadAmount : 0;
    const targetTypingSway = peekWanted
      ? 0
      : pureTypingActive
        ? Math.max(-1.1, Math.min(1.1, grooveWave * 0.72 + this.lastKeyBias * 0.55)) * typingMotionAtten
        : this.leftPaw.mode === 'mouse' && isTypingRecently
          ? Math.sin(this.typingGroovePhase) * 0.16 * typingMotionAtten
          : kneadSway;
    for (let s = 0; s < eulerSteps; s++) {
      const swayAcc = (targetTypingSway * peekCalm - this.typingSway) * 118 - this.typingSwayVel * 12.5;
      this.typingSwayVel += swayAcc * eulerDt;
      this.typingSway = Math.max(-1.2, Math.min(1.2, this.typingSway + this.typingSwayVel * eulerDt));
    }

    // Measured spine-shear lean via 240Hz spring (1.9 Hz -> organic weighty follow-through!)
    let targetLean = 0;
    if (!peekWanted && this.leftPaw.mode === 'mouse') {
      const mouseSweepBias = (this.mouseOffsetX / 18) * 0.22;
      targetLean = this.rightPaw.mode === 'poke'
        ? -0.52 + mouseSweepBias
        : -0.96 + mouseSweepBias;
    } else if (!peekWanted && this.catTail.reach > 0.05) {
      const tailDir = Math.max(-1, Math.min(1, (this.catTail.tipX - this.catCenterX) / (this.kbWidth * 0.5)));
      targetLean = tailDir * 0.14 * this.catTail.reach;
    }
    this.spineLean = this.spineLeanSpring.step(targetLean * peekCalm, dt);

    // Screen-center gaze basis on desktop (prevents cats parked in a screen corner from
    // permanently rolling their eyes toward the opposite corner!), smoothly blending into local
    // window eye contact whenever the cursor approaches or hovers over the pet itself.
    const eyeRefRelX = this.catCenterX / this.logicalW;
    const eyeRefRelY = (this.catTopY + 0.24 * this.catHeight) / this.logicalH;
    const localDx = this.cursorRelX - eyeRefRelX;
    const localDy = this.cursorRelY - eyeRefRelY;
    const localGx = Math.tanh(localDx * 2.15);
    const localGy = Math.tanh(localDy * 2.05);
    let gx = localGx;
    let gy = localGy;
    if (this.eyeGazeMode === 'screen' && this.hasGlobalScreenCursor && !this.embedded) {
      if (this.screenGazeAnchor) {
        const anchored = computeAnchoredScreenGaze(
          this.lastMouseNX,
          this.lastMouseNY,
          this.screenGazeAnchor,
        );
        gx = anchored.gx;
        gy = anchored.gyDown;
      } else {
        const screenDx = Math.max(-1, Math.min(1, (this.lastMouseNX - 0.5) * 2));
        const screenDy = Math.max(-1, Math.min(1, (this.lastMouseNY - 0.5) * 2));
        const screenGx = Math.tanh(screenDx * 1.15);
        const screenGy = Math.tanh(screenDy * (screenDy < 0 ? 0.85 : 1.05));
        const localDist = Math.hypot(localDx, localDy);
        const localBlend = this.cursorOverCat ? 1 : 1 - smoothstep(0.38, 0.82, localDist);
        gx = screenGx * (1 - localBlend) + localGx * localBlend;
        gy = screenGy * (1 - localBlend) + localGy * localBlend;
      }
    }

    const wakeElapsed = (now - this.wakeAt) / 1000;
    const wakeShake =
      wakeElapsed >= 0 && wakeElapsed < 0.55
        ? Math.sin(wakeElapsed * 36) * 0.18 * (1 - wakeElapsed / 0.55)
        : 0;
    const fidgetTilt = act && act.kind === 'tilt' ? act.side * 0.19 * actEnv : 0;
    // Continuous smooth head cock when curious (never snaps left/right across dx=0!)
    const curiousCock = curiousClamped * 0.16 * gx;
    const sleepTilt = this.sleepAmount * 0.08;
    const chinSway = this.chinAmount > 0.05 ? Math.sin(this.elapsed * 3.4) * 0.10 * this.chinAmount : 0;
    const scruffTilt = -scruffClamped * this.scruffSwing * 0.16;
    const dizzyPost = this.dizzyAmount * (1 - scruffClamped * 0.55);
    const dizzySway = dizzyPost > 0.01 ? Math.sin(this.dizzyWobblePhase) * 0.21 * dizzyPost : 0;
    const dizzyRemMs = this.dizzyUntil - now;
    const dizzyRecoveryShake =
      !scruffWanted && this.dizzyAmount > 0.12 && dizzyRemMs > 0 && dizzyRemMs < 420
        ? Math.sin((1 - dizzyRemMs / 420) * Math.PI * 6) * 0.24 * (dizzyRemMs / 420)
        : 0;
    const treatTilt =
      this.treatActive && this.treatPhase === 'licking'
        ? Math.sin(this.treatLickPhase * 0.5) * 0.10
        : this.treatActive && this.treatPhase === 'afterglow'
          ? Math.sin(this.treatLickPhase * 0.45) * 0.12
          : this.treatActive
            ? Math.tanh((this.treatTipX - this.catCenterX) / 110) * 0.14
            : 0;
    const thinkTilt = this.thinkAmt > 0.005 ? (0.11 + Math.sin(this.thinkPhase) * 0.03) * this.thinkAmt : 0;
    const desiredHeadTilt =
      this.typingSway * 0.18 +
      this.typingHunch * (this.strikeRock * 0.065 - 0.02) +
      this.spineLean * 0.085 +
      fidgetTilt +
      curiousCock +
      sleepTilt +
      dozeTilt +
      groomHeadTilt +
      chinSway +
      scruffTilt +
      dizzySway +
      treatTilt +
      thinkTilt;
    this.headTilt = this.headTiltSpring.step(desiredHeadTilt, dt) + wakeShake + this.boopShake + dizzyRecoveryShake;

    this.petEnergy = Math.max(0, this.petEnergy - dt * (this.cursorOverCat ? 0.22 : 1.15));
    this.lastDt = dt;
    const wantSquint =
      (this.petEnergy > 0.3 || this.chinAmount > 0.25 || this.kneadAmount > 0.3) &&
      !this.isCross &&
      !scruffWanted &&
      !boopActive &&
      !dizzyActive
        ? 1
        : 0;
    this.squintAmount += (wantSquint - this.squintAmount) * (1 - Math.exp(-12 * dt));
    const wantPrivacy = this.privacyMode ? 1 : 0;
    this.privacyClose += (wantPrivacy - this.privacyClose) * (1 - Math.exp(-14 * dt));
    if (!this.isAnimeSprite2DBreed() && !this.privacyMode && !scruffWanted && !dizzyActive) {
      if (this.treatPhase === 'licking') {
        catAudio.setPurrIntensity(0.76, 'normal');
      } else if (this.chinAmount > 0.25) {
        catAudio.setPurrIntensity(this.chinAmount, 'chin');
      } else if (this.petEnergy > 0.3 && this.squintAmount > 0.25) {
        catAudio.setPurrIntensity(this.squintAmount, 'normal');
      } else if (this.kneadAmount > 0.25) {
        catAudio.setPurrIntensity(this.kneadAmount * 0.72, 'knead');
      } else {
        catAudio.setPurrIntensity(0);
      }
    } else {
      catAudio.setPurrIntensity(0);
    }

    // Dynamic ear spring (5.2Hz, damping 0.36): perks up when curious/excited, flattens into airplane ears when cross, droops gently when scruffed, dizzy or yawning!
    const earTarget = isCatMode
      ? 0.12 * this.typingEnergy * (1 - this.crossAmount) +
        0.16 * curiousClamped +
        0.08 * this.thinkAmt +
        0.14 * peekClamped * (0.4 + 0.6 * this.peekHover) * (1 - this.privacyClose) +
        (this.treatActive && (this.treatPhase === 'tracking' || this.treatPhase === 'approach') ? 0.16 : 0) -
        0.20 * this.treatBlissAmt -
        0.34 * this.treatImpatientAmt -
        0.18 * this.squintAmount -
        0.58 * this.crossAmount -
        0.22 * scruffClamped -
        0.28 * this.dizzyAmount -
        0.26 * this.yawnAmount -
        0.22 * this.stretchAmount -
        0.12 * this.sleepAmount
      : 0;
    this.earPerkSpring.step(earTarget, dt);

    if (this.isAnimeSprite2DBreed()) {
      const anime = this.activeAnimeRenderer();
      if (this.fishing2dHook && !this.treatActive) {
        this.lastActionAt = now;
        this.asleep = false;
        this.sleepAmount = 0;
        const pose = this.fishing2dHook.step?.(dt) ?? null;
        this.fishing2dPose = this.privacyMode ? null : pose;
        anime.stepFishing(dt, now, this.fishing2dPose);
      } else {
        this.fishing2dPose = null;
        anime.update(dt, now, this.buildDaFeiYuLayout());
      }
    } else {
      // Plan A Gamepad 3-limb coordination: route signature 2D cat tail onto 3rd+ simultaneous control!
      if (this.gamepadActive && !this.privacyMode && !this.asleep && this.peekAmount < 0.22) {
        const limbs = this.computeGamepad2DLimbs();
        if (limbs.tail) {
          if (!this.catTail.active && this.catTail.reach < 0.08) {
            const hipRight = this.spinePoint(0.84, 0);
            this.catTail.tipX = hipRight.x + 126;
            this.catTail.tipY = hipRight.y - 37;
          }
          const switched = !this.gpTailWasActive || limbs.tailKey !== this.gpTailLastTargetKey;
          this.catTail.active = true;
          this.catTail.targetX = limbs.tail.x;
          this.catTail.targetY = limbs.tail.y;
          this.catTail.patAt = now;
          this.catTail.releaseAt = now + 80;
          if (switched) {
            this.catTail.tapAt = now;
            this.catTail.impactSquash = 1.0;
          }
          this.gpTailWasActive = true;
          this.gpTailLastTargetKey = limbs.tailKey;
        } else if (this.gpTailWasActive) {
          this.gpTailWasActive = false;
          this.gpTailLastTargetKey = '';
          if (this.catTail.heldVks.size === 0) {
            this.catTail.releaseAt = now;
          }
        }
      } else if (this.gpTailWasActive) {
        this.gpTailWasActive = false;
        this.gpTailLastTargetKey = '';
      }

      // Update plush cat tail key-patting physics for keys near the tail (and Plan A gamepad 3rd-hand!)
      if (this.privacyMode || this.asleep || fishing2dLocked) {
        this.catTail.active = false;
        this.catTail.reach = fishing2dLocked ? 0 : this.catTail.reach;
        this.catTail.heldVks.clear();
      }
      const tailAge = Math.max(0, now - this.catTail.tapAt);
      const sinceLastPat = now - this.catTail.patAt;
      const tailPressing =
        this.catTail.active && (this.catTail.heldVks.size > 0 || this.gpTailWasActive || sinceLastPat < 155);
      const sinceTailRelease =
        this.catTail.heldVks.size > 0 || this.gpTailWasActive
          ? 0
          : Math.max(0, now - Math.max(this.catTail.patAt + (this.gamepadActive ? 60 : 155), this.catTail.releaseAt));
      const releaseHoldMs = this.gamepadActive ? 130 : 460;
      if (this.catTail.active && !tailPressing && sinceTailRelease > releaseHoldMs) {
        this.catTail.active = false;
      }

      const targetReach = this.catTail.active ? 1 : 0;
      const reachRate = this.catTail.active ? 28 : 9.5;
      this.catTail.reach += (targetReach - this.catTail.reach) * (1 - Math.exp(-reachRate * dt));
      if (this.catTail.reach < 0.002 && !this.catTail.active) this.catTail.reach = 0;

      let targetHover = 0;
      if (this.catTail.active) {
        if (tailAge < 75) {
          targetHover = Math.sin((tailAge / 75) * Math.PI) * 24;
        } else if (tailPressing) {
          targetHover = 0;
        } else {
          targetHover = 13 + Math.sin(now * 0.012) * 2.2;
        }
      }
      const hoverRate = tailAge < 75 ? 45 : tailPressing ? 52 : 16;
      this.catTail.hover += (targetHover - this.catTail.hover) * (1 - Math.exp(-hoverRate * dt));

      const tipFollow = 1 - Math.exp(-34 * dt);
      this.catTail.tipX += (this.catTail.targetX - this.catTail.tipX) * tipFollow;
      this.catTail.tipY += (this.catTail.targetY - this.catTail.tipY) * tipFollow;
      this.catTail.impactSquash = Math.max(0, this.catTail.impactSquash - dt * 6.5);

      // Smooth the near/far bezier blend used by drawTail() so hand-alternating typing sweeps the tail
      // silhouette around the hip instead of flickering between two shapes on every keystroke.
      const tailStartX = this.spinePoint(0.84, 0).x + 56;
      const tipRel = tailStartX - 10 - this.catTail.tipX;
      const targetCrossLeft = Math.max(0, Math.min(1, tipRel / (this.kbWidth * 0.65)));
      this.tailCrossLeft +=
        (targetCrossLeft - this.tailCrossLeft) * (1 - Math.exp(-TAIL_CROSS_BLEND_RATE * dt));

      // Rhythmic 3-beat grumpy tail desk-thump when cross (lift slowly -> slam hard -> bounce keyboard & dust puffs!)
      let targetThumpLift = 0;
      let targetThumpLash = 0;
      if (this.crossAmount > 0.08 && this.catTail.reach < 0.25) {
        const prevPhase = this.thumpPhase;
        this.thumpPhase += dt * 2.55;
        const beat = Math.floor(this.thumpPhase);
        const u = this.thumpPhase - beat;
        const restingBeat = beat % 4 === 3;
        if (!restingBeat) {
          targetThumpLift =
            u < 0.58
              ? smoothstep(0, 0.58, u)
              : u < 0.72
                ? 1 - ((u - 0.58) / 0.14) ** 2
                : 0;
        }
        targetThumpLash = Math.sin(this.thumpPhase * Math.PI * 0.5);
        const slamAt = beat + 0.72;
        if (!restingBeat && this.isCross && prevPhase < slamAt && this.thumpPhase >= slamAt) {
          this.onTailDeskSlam(now);
        }
      }
      this.thumpLift += (targetThumpLift - this.thumpLift) * (1 - Math.exp(-38 * dt));
      this.thumpLash += (targetThumpLash - this.thumpLash) * (1 - Math.exp(-18 * dt));
    }

    this.deskHopY = this.deskHopSpring.step(0, dt);
    this.headsetSpring.step(this.headphonesOn ? 1 : 0, dt);

    if (this.tabletActive && isCatMode) {
      const penFollow = 1 - Math.exp(-18 * dt);
      this.tabletPenX += (this.tabletTargetPenX - this.tabletPenX) * penFollow;
      this.tabletPenY += (this.tabletTargetPenY - this.tabletPenY) * penFollow;
      const drawingNow = this.mouseLeftDown && this.leftPaw.mode === 'mouse' && !this.privacyMode;
      if (drawingNow) {
        const u = Math.max(0.05, Math.min(0.95, 0.5 + this.tabletPenX * 0.39));
        const v = Math.max(0.05, Math.min(0.95, 0.5 + this.tabletPenY * 0.37));
        const prev = this.tabletStrokes.length > 0 ? this.tabletStrokes[this.tabletStrokes.length - 1] : null;
        if (!prev || !this.tabletWasDrawing || Math.hypot(u - prev.u, v - prev.v) >= 0.014) {
          this.tabletStrokes.push({ u, v, at: now, breakLine: !this.tabletWasDrawing });
          if (this.tabletStrokes.length > 72) {
            this.tabletStrokes.shift();
          }
        }
      }
      this.tabletWasDrawing = drawingNow;
      while (this.tabletStrokes.length > 0 && now - this.tabletStrokes[0].at > 1380) {
        this.tabletStrokes.shift();
      }
    }

    if (this.gamepadActive && isCatMode) {
      this.gpClock += dt;
      const stickFollow = 1 - Math.exp(-30 * dt);
      this.gpSmLx += (this.gpTarget.lx - this.gpSmLx) * stickFollow;
      this.gpSmLy += (this.gpTarget.ly - this.gpSmLy) * stickFollow;
      this.gpSmRx += (this.gpTarget.rx - this.gpSmRx) * stickFollow;
      this.gpSmRy += (this.gpTarget.ry - this.gpSmRy) * stickFollow;
      this.gpSmLt += (this.gpTarget.lt - this.gpSmLt) * stickFollow;
      this.gpSmRt += (this.gpTarget.rt - this.gpSmRt) * stickFollow;

      const btnDown = 1 - Math.exp(-48 * dt);
      const btnUp = 1 - Math.exp(-20 * dt);
      let anyBtn = 0;
      for (let i = 0; i < 12; i++) {
        const down = (this.gpTarget.buttons & (1 << i)) !== 0 ? 1 : 0;
        const cur = this.gpBtnAnim[i];
        const next = cur + (down - cur) * (down ? btnDown : btnUp);
        this.gpBtnAnim[i] = !down && next < 0.002 ? 0 : next;
        if (this.gpBtnAnim[i] > anyBtn) anyBtn = this.gpBtnAnim[i];
      }
      this.gpBounce = Math.max(0, this.gpBounce - dt * 5.4);
      this.gpTapL = Math.max(0, this.gpTapL - dt * 9.0);
      this.gpTapR = Math.max(0, this.gpTapR - dt * 9.0);
    }

    // Floating sleepy comic "Z" particles when asleep (stop spawning shortly before 0 FPS
    // deep hibernation so existing particles float away cleanly instead of pausing mid-air)
    const sleepDurMs = this.deepSleepSinceMs > 0 ? Math.max(0, now - this.deepSleepSinceMs) : 0;
    const approachingZeroFps =
      !this.embedded && sleepDurMs >= this.getDeepSleepZeroFpsAfterMs() - 3_000;
    if (isCatMode && this.sleepAmount > 0.68 && !approachingZeroFps && now >= this.nextZAt) {
      this.nextZAt = now + 1350;
      const headPt = this.spinePoint(0.18, 0);
      this.fxParticles.push({
        kind: 'z',
        x: headPt.x + 42,
        y: headPt.y - 18,
        vx: 9,
        vy: -24,
        size: 13,
        createdAt: now,
        lifetime: 2400,
      });
    }

    if (this.thinkAmt > 0.65 && this.peekAmount < 0.1 && !fishing2dLocked && now >= this.nextThinkFxAt) {
      this.nextThinkFxAt = now + 1250;
      let fxX: number;
      let fxY: number;
      if (this.isAnimeSprite2DBreed()) {
        fxX = this.getDafeiyuPivotX() + 62;
        fxY = 114;
      } else {
        const headPt = this.spinePoint(0.18, 0);
        fxX = headPt.x + 48;
        fxY = headPt.y - 14;
      }
      this.fxParticles.push({
        kind: 'think',
        x: fxX,
        y: fxY,
        vx: 6,
        vy: -19,
        size: 16,
        createdAt: now,
        lifetime: 1950,
      });
    }

    // Update FX particles (impact starburst, dust puffs, sleep Zzz)
    for (let i = this.fxParticles.length - 1; i >= 0; i--) {
      const fx = this.fxParticles[i];
      if (now - fx.createdAt >= fx.lifetime) {
        this.fxParticles.splice(i, 1);
        continue;
      }
      fx.x += fx.vx * dt;
      fx.y += fx.vy * dt;
      if (fx.kind === 'dust') {
        fx.vx *= Math.exp(-2.2 * dt);
        fx.vy *= Math.exp(-1.5 * dt);
      }
    }

    // Note: active emotional/physics transitions (curious, cross, scruff, boop, chin, tail poke,
    // edge-peek slide, sleep transition, wake shake, desk hop, non-Z FX) and ambient gaze/fidgets
    // are evaluated directly by computePacingTier() so they never tack an extra 2.2s of 60 FPS
    // tail-off onto finished transitions, settled edge-peek, or sleep entry.

    this.earTwitchLeft = Math.max(0, this.earTwitchLeft - dt * 8);
    this.earTwitchRight = Math.max(0, this.earTwitchRight - dt * 8);

    // Pause blinking while staring curiously at fast cursor!
    if (curiousNow && this.elapsed >= this.nextBlinkAt - 0.2) {
      this.nextBlinkAt = this.elapsed + 0.6;
    }
    if (!this.isBlinking && this.elapsed >= this.nextBlinkAt) {
      this.isBlinking = true;
      this.blinkProgress = 0;
    }
    if (this.isBlinking) {
      this.blinkProgress += dt * 12;
      if (this.blinkProgress >= 2) {
        this.isBlinking = false;
        this.blinkProgress = 0;
        this.nextBlinkAt = this.elapsed + 2.8 + Math.random() * 3.6;
      }
    }

    // 3) Silky normalized eye tracking (9.5Hz critically-damped -> liquid follow!) & 2.5D face turn (2.9Hz -> follows a beat behind!)
    const cursorRecentlyMoved =
      now - this.lastCursorEyeAt < 2400 || now - this.lastMouseMoveAt < 2400;
    const pureTypingGlance = cursorRecentlyMoved || curiousNow ? 0 : this.typingHunch;
    let targetGazeX =
      gx * (1 - pureTypingGlance * 0.45) +
      pureTypingGlance * Math.max(-1, Math.min(1, this.typingSway * 0.55 + this.lastKeyBias * 0.32));
    let targetGazeY =
      gy * (1 - pureTypingGlance * 0.45) + pureTypingGlance * 0.72;

    if (act && act.kind === 'look') {
      targetGazeX = targetGazeX * (1 - actEnv) + act.side * 0.85 * actEnv;
      targetGazeY = targetGazeY * (1 - actEnv) - 0.22 * actEnv;
    }
    if (act && act.kind === 'doze' && actU >= 0.54) {
      const post = (actU - 0.54) / 0.46;
      const glance = Math.sin(Math.min(1, post / 0.65) * Math.PI * 2) * 0.72;
      targetGazeX = glance;
      targetGazeY = -0.14;
    }
    if (this.tailGlanceAmount > 0.05) {
      targetGazeX = targetGazeX * (1 - this.tailGlanceAmount * 0.85) + 0.92 * this.tailGlanceAmount * 0.85;
      targetGazeY = targetGazeY * (1 - this.tailGlanceAmount * 0.6) + 0.35 * this.tailGlanceAmount * 0.6;
    }
    if (this.crossAmount > 0.05) {
      // Stable huffy side-glance (locked direction -> zero sudden left/right snap when cursor crosses center!)
      const huffX = this.crossHuffDir * 0.72 * this.crossAmount;
      targetGazeX = targetGazeX * (1 - this.crossAmount * 0.62) + huffX * 0.62;
    }
    if (this.treatActive && this.treatPhase !== 'idle') {
      const mouth = this.getTreatMouth2D();
      targetGazeX = Math.tanh((this.treatTipX - mouth.x) / 76);
      targetGazeY = Math.tanh((this.treatTipY - (mouth.y - 18)) / 74);
    }
    if (this.thinkAmt > 0.005) {
      const w = this.thinkAmt * 0.82;
      const thinkGx = -0.42 + Math.sin(this.thinkPhase * 0.5) * 0.20;
      const thinkGy = -0.44;
      targetGazeX = targetGazeX * (1 - w) + thinkGx * w;
      targetGazeY = targetGazeY * (1 - w) + thinkGy * w;
    }
    this.eyeLookX = Math.max(-1.05, Math.min(1.05, this.eyeXSpring.step(targetGazeX, dt)));
    this.eyeLookY = Math.max(-1.05, Math.min(1.05, this.eyeYSpring.step(targetGazeY, dt)));

    const huffFace = this.crossAmount * this.crossHuffDir * 7.5;
    const lookFace = act && act.kind === 'look' ? act.side * 5.5 * actEnv : 0;
    const tailGlanceFace = this.tailGlanceAmount * 7.0;
    const thinkFace = (-3.8 + Math.sin(this.thinkPhase * 0.5) * 2.2) * this.thinkAmt;
    const treatFace =
      this.treatActive && this.treatPhase !== 'idle'
        ? this.treatPhase === 'afterglow'
          ? Math.sin(this.treatLickPhase * 0.5) * 4.5
          : Math.tanh((this.treatTipX - this.catCenterX) / 88) * 10.5
        : 0;
    const targetFaceTurn = this.privacyMode
      ? 0
      : this.treatActive && this.treatPhase !== 'idle'
        ? treatFace
        : gx * (5.2 + curiousClamped * 3.8) * (1 - this.crossAmount * 0.75) * (1 - this.tailGlanceAmount * 0.7) * (1 - this.thinkAmt * 0.75) +
          huffFace +
          lookFace +
          tailGlanceFace +
          thinkFace +
          this.spineLean * 8.0 +
          this.typingSway * 8.5 +
          pureTypingGlance * 1.5;
    this.faceTurnX = this.faceTurnSpring.step(targetFaceTurn, dt);

    for (const anim of this.keyAnims.values()) {
      if (!anim.pressed && anim.pressAmount > 0) {
        anim.pressAmount = Math.max(0, anim.pressAmount - dt * 5.0);
      }
    }

    this.updatePaw(this.leftPaw, dt, now);
    this.updatePaw(this.rightPaw, dt, now);

    if (this.isAnimeSprite2DBreed()) {
      // DaFeiYu / AnimeChibi already stepped fishing2dHook above (before stepFishing)
    } else if (this.fishing2dHook && !this.treatActive) {
      const pose = this.fishing2dHook.step?.(dt) ?? null;
      if (this.privacyMode) {
        this.fishing2dPose = null;
      } else {
        this.lastActionAt = now;
        this.asleep = false;
        this.sleepAmount = 0;
        this.fishing2dPose = pose;
        if (pose) {
          if (typeof pose.headTilt === 'number') {
            this.headTilt = pose.headTilt;
          }
          if (typeof pose.eyeLookX === 'number') {
            this.eyeLookX = pose.eyeLookX;
          }
          if (typeof pose.eyeLookY === 'number') {
            this.eyeLookY = pose.eyeLookY;
          }
          if (typeof pose.faceTurnX === 'number') {
            this.faceTurnX = pose.faceTurnX;
          }
          const blissGoal = pose.happy ? 1 : 0;
          this.treatBlissAmt += (blissGoal - this.treatBlissAmt) * (1 - Math.exp(-14 * dt));
          if (typeof pose.curious === 'number') {
            this.curiousAmount += (pose.curious - this.curiousAmount) * (1 - Math.exp(-12 * dt));
          }
          if (typeof pose.cross === 'number') {
            this.crossAmount += (pose.cross - this.crossAmount) * (1 - Math.exp(-12 * dt));
          }
          if (typeof pose.tailBoost === 'number' && pose.tailBoost > 0) {
            this.tailDriftPhase = (this.tailDriftPhase + dt * pose.tailBoost) % (Math.PI * 200);
          }
        }
      }
    } else {
      this.fishing2dPose = null;
    }

    const beforeLen = this.bubbles.length;
    this.bubbles = this.bubbles.filter((b) => now - b.createdAt < b.lifetime);
    if (this.bubbles.length !== beforeLen) {
      this.layoutBubbles();
    }
    for (const b of this.bubbles) {
      const age = (now - b.createdAt) / b.lifetime;
      b.x += (b.targetX - b.x) * (1 - Math.exp(-18 * dt));
      const desiredY = b.targetY - age * 10;
      b.y += (desiredY - b.y) * (1 - Math.exp(-16 * dt));
    }
  }

  private latestHeldKeyFor(
    side: 'left' | 'right',
  ): { side: 'left' | 'right'; specId: string; x: number; y: number; at: number } | null {
    let best: { side: 'left' | 'right'; specId: string; x: number; y: number; at: number } | null =
      null;
    for (const entry of this.heldKeys.values()) {
      if (entry.side === side && (!best || entry.at >= best.at)) {
        best = entry;
      }
    }
    return best;
  }

  private updatePaw(paw: PawState, dt: number, now: number): void {
    const liveMouseX = this.mouseBaseX + this.mouseOffsetX;
    const liveMouseY = this.mouseBaseY + this.mouseOffsetY;
    const heldKey = this.latestHeldKeyFor(paw.side);
    const sideSign = paw.side === 'left' ? -1 : 1;
    const act = this.idleAct;
    const actU = act ? Math.max(0, Math.min(1, (now - act.t0) / act.dur)) : 0;

    // Special posture overrides: privacy paw-over-eyes > scruffed dangle > edge-peek grip > groom face-wash > gamepad > stretch > knead
    if (this.privacyClose > 0.05 && !this.isAnimeSprite2DBreed() && this.peekAmount < 0.25) {
      paw.mode = 'privacy';
      const breathNow = Math.sin(this.breathPhase);
      const headPt = this.spinePoint(0.24, breathNow);
      const wShift = this.faceTurnX * 0.72;
      const cos = Math.cos(this.headTilt);
      const sin = Math.sin(this.headTilt);
      const spacing = this.customSkin ? this.customSkin.contour.eyeSpacing : 1.0;
      const eyeOffY = this.customSkin ? this.customSkin.contour.eyeOffsetY * 11.0 : 0;
      const shyPulse = Math.max(0, 1 - (now - this.privacyTypingAt) / 260);
      const shyBob = Math.sin(shyPulse * Math.PI) * 3.2;
      const lx = wShift + sideSign * (22.5 * spacing - shyBob * 0.35);
      const ly = -1 + eyeOffY + 1.5 - shyBob;
      paw.target = {
        x: headPt.x + lx * cos - ly * sin,
        y: headPt.y + lx * sin + ly * cos,
      };
    } else if (this.scruffAmount > 0.14 && !this.privacyMode) {
      paw.mode = 'scruff';
      const chestSp = this.spinePoint(0.72, 0);
      const clampedSwing = Math.max(-1.6, Math.min(1.6, this.scruffSwing));
      const dangleSway = clampedSwing * 7.5 + Math.sin(this.elapsed * 5.2 + sideSign * 0.7) * 2.5;
      paw.target = {
        x: chestSp.x + sideSign * 22 + dangleSway,
        y: chestSp.y + 8 + Math.abs(clampedSwing) * 2.0,
      };
    } else if (
      this.treatActive &&
      !this.isAnimeSprite2DBreed() &&
      this.peekAmount < 0.22 &&
      (this.treatPhase === 'licking' ||
        this.treatPhase === 'impatient' ||
        this.treatPhase === 'approach' ||
        this.treatPhase === 'tracking')
    ) {
      paw.mode = 'treat';
      const mouth = this.getTreatMouth2D();
      if (this.treatPhase === 'licking') {
        // Lift BOTH cute plush 2D paws to embrace & steady the Churu squeeze tube!
        const onLeft = this.treatTipX < mouth.x - 20;
        const angle = onLeft ? Math.PI - 0.56 : 0.56;
        const gripX = this.treatTipX + Math.cos(angle) * 28;
        const gripY = this.treatTipY + Math.sin(angle) * 28;
        const pulse = Math.sin(this.treatLickPhase + (paw.side === 'left' ? 0 : Math.PI)) * 2.4;
        paw.target = {
          x: gripX + sideSign * 19,
          y: gripY + 4 + pulse,
        };
      } else if (this.treatPhase === 'impatient' && ((this.treatSwatSide < 0 && paw.side === 'left') || (this.treatSwatSide > 0 && paw.side === 'right'))) {
        const swatU = Math.max(0, Math.min(1, 1 - (this.treatSwatUntil - now) / 950));
        const swing = Math.sin(swatU * Math.PI * 2) * (1 - swatU * 0.35);
        paw.target = {
          x: this.catCenterX + sideSign * 30 + (this.treatTipX - (this.catCenterX + sideSign * 30)) * Math.max(0, swing),
          y: this.catBaseY - 12 + (this.treatTipY - (this.catBaseY - 12)) * Math.abs(swing),
        };
      } else {
        // Excited alternating paw hops in anticipation!
        const phase = this.treatPawBouncePhase + (paw.side === 'left' ? 0 : Math.PI);
        const hop = Math.max(0, Math.sin(phase));
        const rimY = this.kbCenterY - this.kbHeight * 0.38;
        paw.target = {
          x: this.catCenterX + sideSign * 28,
          y: rimY - 6 - hop * (this.treatPhase === 'approach' ? 16 : 9),
        };
      }
    } else if (this.peekAmount > 0.22) {
      // Keep internal paw anchor parked cleanly at seated idle base so exiting side-peek never flashes a floating arm!
      paw.mode = 'peek';
      const baseSp = this.spinePoint(1.0, 0);
      paw.target = { x: baseSp.x + sideSign * 19, y: baseSp.y };
      paw.idleWeight = 1;
    } else if (
      act &&
      act.kind === 'groom' &&
      ((act.side < 0 && paw.side === 'left') || (act.side > 0 && paw.side === 'right')) &&
      this.groomAmount > 0.08 &&
      !heldKey
    ) {
      paw.mode = 'groom';
      const headPt = this.spinePoint(0.24, 0);
      const mouthX = headPt.x + this.faceTurnX * 0.55 + sideSign * 14;
      const mouthY = headPt.y + 20;
      if (actU < 0.44) {
        // Phase 1: raise paw to mouth & bob gently while licking
        const lickBeat = actU > 0.12 ? Math.sin((((actU - 0.12) / 0.32) * 2 % 1) * Math.PI) : 0;
        paw.target = {
          x: mouthX,
          y: mouthY - lickBeat * 5.5,
        };
      } else {
        // Phase 2: lift high over ear & wipe smoothly down across cheek twice!
        const wp = Math.min(1.999, ((actU - 0.44) / 0.40) * 2);
        const frac = wp % 1;
        if (frac < 0.35) {
          const u = frac / 0.35;
          paw.target = {
            x: mouthX + sideSign * 26 * u,
            y: mouthY - 52 * u,
          };
        } else {
          const u = (frac - 0.35) / 0.65;
          paw.target = {
            x: headPt.x + sideSign * (42 - u * 16),
            y: headPt.y - 34 + u * 50,
          };
        }
      }
    } else if (
      this.gamepadActive &&
      !this.isAnimeSprite2DBreed() &&
      !this.privacyMode &&
      !this.asleep
    ) {
      paw.mode = 'gamepad';
      const limbs = this.computeGamepad2DLimbs();
      paw.target = paw.side === 'left' ? limbs.left : limbs.right;
    } else if (
      paw.side === 'right' &&
      !this.isAnimeSprite2DBreed() &&
      this.thinkWanted &&
      this.thinkAmt > 0.08 &&
      !heldKey
    ) {
      paw.mode = 'think';
      const breathNow = Math.sin(this.breathPhase);
      const headPt = this.spinePoint(0.24, breathNow);
      const bob = Math.sin(this.thinkPhase * 2.0) * 2.2;
      const lx = 24 + this.faceTurnX * 0.45;
      const ly = 22 + bob;
      const cos = Math.cos(this.headTilt);
      const sin = Math.sin(this.headTilt);
      paw.target = {
        x: headPt.x + lx * cos - ly * sin,
        y: headPt.y + lx * sin + ly * cos,
      };
    } else if (this.stretchAmount > 0.10 && !heldKey && paw.mode !== 'mouse') {
      paw.mode = 'stretch';
      const kbTopY = this.kbCenterY - this.kbHeight * 0.28;
      const reach = this.stretchAmount;
      paw.target = {
        x: this.catCenterX + sideSign * (24 + reach * 34),
        y: this.catBaseY + reach * (kbTopY - this.catBaseY + 12),
      };
    } else if (this.kneadAmount > 0.10 && !heldKey && paw.mode !== 'mouse') {
      paw.mode = 'knead';
      const phase = this.kneadPhase + (paw.side === 'left' ? 0 : Math.PI);
      const lift = Math.max(0, Math.sin(phase));
      const press = Math.max(0, -Math.sin(phase));
      const rimY = this.kbCenterY - this.kbHeight * 0.36;
      paw.target = {
        x: this.catCenterX + sideSign * 28,
        y: rimY - lift * 13 + press * 3.5,
      };
      if (press > 0.72) {
        paw.impactSquash = Math.max(paw.impactSquash, press * 0.55);
      }
    } else if (
      paw.mode === 'privacy' ||
      paw.mode === 'scruff' ||
      paw.mode === 'peek' ||
      paw.mode === 'groom' ||
      paw.mode === 'gamepad' ||
      paw.mode === 'stretch' ||
      paw.mode === 'knead' ||
      paw.mode === 'treat' ||
      paw.mode === 'think'
    ) {
      paw.mode = heldKey ? 'poke' : 'idle';
    }

    if (paw.mode === 'mouse') {
      if (this.tabletActive && !this.isAnimeSprite2DBreed()) {
        const tm = this.getTablet2DMetrics();
        paw.target = {
          x: tm.nibX + 8.5,
          y: tm.nibY - 12.5 + this.mouseLeftPress * 3.2,
        };
      } else {
        const lrBias = this.mouseLeftPress - this.mouseRightPress;
        const anyClickPress = Math.max(this.mouseLeftPress, this.mouseRightPress, this.mouseMiddlePress);
        // Mouse always stays cat-facing (#92): palm heel at TOP, LMB = inner/+X, RMB = outer/-X
        paw.target = this.pad.enabled
          ? this.padWorldPoint()
          : {
              x: liveMouseX + 1.2 + lrBias * 6.4,
              y: liveMouseY - 11.5 + anyClickPress * 3.6,
            };
      }
      const stillHolding =
        this.mouseLeftDown ||
        this.mouseRightDown ||
        this.mouseMiddleDown ||
        (this.pad.enabled && this.pad.points.length > 0) ||
        now - this.lastMouseMoveAt < 2200;
      if (!stillHolding) {
        paw.mode = heldKey ? 'poke' : 'idle';
      }
    } else if (
      paw.mode !== 'privacy' &&
      paw.mode !== 'scruff' &&
      paw.mode !== 'peek' &&
      paw.mode !== 'groom' &&
      paw.mode !== 'gamepad' &&
      paw.mode !== 'stretch' &&
      paw.mode !== 'knead' &&
      paw.mode !== 'treat' &&
      paw.mode !== 'think'
    ) {
      if (heldKey) {
        // Keep paw pressed down onto the held keycap until keyUp (Fixes #3)
        paw.mode = 'poke';
        paw.target = { x: heldKey.x, y: heldKey.y };
        paw.pokeTime = Math.min(paw.pokeTime + dt, 0.10);
        paw.lastActiveAt = now;
      } else if (paw.mode === 'poke') {
        paw.pokeTime += dt;
        if (paw.pokeTime > 0.13) {
          if (paw.side === 'left' && (this.mouseLeftDown || this.mouseRightDown || now - this.lastMouseMoveAt < 450)) {
            paw.mode = 'mouse';
          } else if (now - this.lastAnyKeyAt < 650 || this.heldKeys.size > 0) {
            paw.mode = 'curled';
          } else {
            paw.mode = 'idle';
          }
        }
      } else if (paw.mode === 'curled') {
        if (now - this.lastAnyKeyAt > 680 && this.heldKeys.size === 0) {
          paw.mode = 'idle';
        }
      }

      if (paw.mode === 'curled') {
        paw.target = this.getLiveCurledPawPos(paw, 0);
      } else if (paw.mode === 'idle') {
        const baseSp = this.spinePoint(1.0, 0);
        paw.target = { x: baseSp.x + (paw.side === 'left' ? -19 : 19), y: baseSp.y };
      }
    }

    // Unconditionally stable, framerate-independent tracking (ZERO Euler spring overshoot at any FPS!)
    const followRate =
      paw.mode === 'poke'
        ? 42
        : paw.mode === 'gamepad'
          ? 38
          : paw.mode === 'mouse'
            ? 32
            : paw.mode === 'curled'
              ? 30
              : paw.mode === 'privacy'
                ? 28
                : paw.mode === 'groom' || paw.mode === 'knead' || paw.mode === 'scruff' || paw.mode === 'think'
                  ? 22
                  : 26;
    const follow = 1 - Math.exp(-followRate * dt);
    paw.pos.x += (paw.target.x - paw.pos.x) * follow;
    paw.pos.y += (paw.target.y - paw.pos.y) * follow;
    paw.vel.x = 0;
    paw.vel.y = 0;

    // Retract-then-seat / retract-then-curl + instant opaque extend (#126):
    // 1) When extending into an active arm (poke/mouse/etc.), drop idle/curl immediately so the
    //    extending arm is 100% solid opaque instead of double-exposing with the chest/idle leg.
    // 2) When returning to idle/curled, wait until the arm is actually back near the torso/chest
    //    before blending in seated leg lines or curled paw — zero floating translucent afterimages.
    const distToTarget = Math.hypot(paw.target.x - paw.pos.x, paw.target.y - paw.pos.y);
    const wantIdle = paw.mode === 'idle' && (paw.idleWeight > 0.25 || distToTarget < 14) ? 1 : 0;
    const wantCurl = paw.mode === 'curled' && (paw.curlWeight > 0.25 || distToTarget < 18) ? 1 : 0;
    const settleRate = 1 - Math.exp(-32 * dt);
    if (paw.mode !== 'idle') {
      paw.idleWeight = 0;
    } else {
      paw.idleWeight += (wantIdle - paw.idleWeight) * settleRate;
    }
    if (paw.mode !== 'curled') {
      paw.curlWeight = 0;
    } else {
      paw.curlWeight += (wantCurl - paw.curlWeight) * settleRate;
    }
    if (paw.idleWeight > 0.992) paw.idleWeight = 1;
    else if (paw.idleWeight < 0.008) paw.idleWeight = 0;
    if (paw.curlWeight > 0.992) paw.curlWeight = 1;
    else if (paw.curlWeight < 0.008) paw.curlWeight = 0;

    // Hard guarantee: while poking a key, paw tip stays strictly on top of the keyboard surface
    if (paw.mode === 'poke') {
      const clamped = this.clampToKeyboardSurface(paw.pos);
      if (clamped.y < paw.pos.y || Math.abs(clamped.x - paw.pos.x) > 0.01) {
        paw.pos.x = clamped.x;
        paw.pos.y = Math.min(paw.pos.y, clamped.y);
      }
    }

    paw.impactSquash = Math.max(0, paw.impactSquash - dt * 7.5);

    const smearDecay = paw.mode === 'idle' || paw.mode === 'curled' ? 14.0 : 3.8;
    for (const s of paw.smears) {
      s.alpha -= dt * smearDecay;
    }
    paw.smears = paw.smears.filter((s) => s.alpha > 0.02);
  }

  // ---- High-fidelity true-scale rendering ----

  private render(): void {
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    if (this.chromaKeyBg) {
      ctx.fillStyle = this.chromaKeyBg;
      ctx.fillRect(0, 0, cw, ch);
    } else {
      ctx.clearRect(0, 0, cw, ch);
    }

    ctx.save();
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    ctx.translate(offsetX, offsetY);
    ctx.scale(uniformScale, uniformScale);

    const breath = Math.sin(this.breathPhase) * (1.0 + this.sleepAmount * 0.65);
    const purrShift = this.squintAmount > 0.4 ? Math.sin(this.elapsed * 22) * 0.45 * this.squintAmount : 0;

    if (this.isAnimeSprite2DBreed()) {
      const anime = this.activeAnimeRenderer();
      const isAnimeChibi = this.animeChibi.isActive();
      const now = performance.now();
      const layout = this.buildDaFeiYuLayout();
      const peekP = Math.max(0, Math.min(1, this.peekAmount));
      const dafeiyuFishingScene = Boolean(this.fishing2dHook && !this.treatActive);

      if (dafeiyuFishingScene && this.fishing2dHook) {
        const pierFootY = this.catBaseY + (this.fishing2dHook.catOffsetY ?? -42);
        const m = anime.computeFishingMetrics(
          now,
          layout,
          this.fishing2dPose,
          this.catCenterX,
          pierFootY,
        );
        const dfRc: Fishing2DRenderContext = {
          ctx,
          logicalW: this.logicalW,
          logicalH: this.logicalH,
          isDaFeiYu: true,
          isAnimeChibi,
          catCenterX: this.catCenterX,
          catBaseY: pierFootY,
          catShiftY: 0,
          headX: m.headX,
          headY: m.headY,
          crownX: m.crownX,
          crownY: m.crownY,
          headTilt: m.headTilt,
          faceTurnX: 0,
          leftShoulder: m.leftShoulder,
          rightShoulder: m.rightShoulder,
          breath,
          dt: this.lastDt,
          drawArm: (side, sx, sy, px, py, squash = 0) => {
            anime.drawFishingArm(ctx, side, sx, sy, px, py, squash);
          },
          drawFishingHandOverlay: isAnimeChibi
            ? (side, px, py) => {
                this.animeChibi.drawFishingGripHand(ctx, side, px, py);
              }
            : undefined,
        };
        // Layer 1: Sailboat + water stays visible even in privacy mode (zero keyboard flash!)
        this.fishing2dHook.drawBackground(dfRc);
        // Layer 2: Full anime sprite (closes eyes & covers face with chibi hands if privacyMode!)
        anime.renderFishingBody(
          ctx,
          now,
          layout,
          this.fishing2dPose,
          this.catCenterX,
          pierFootY,
        );
        if (!this.privacyMode) {
          // Layer 3: 2D Straw Hat or 1% Golden Crown + comic sweatdrop & sparkles
          this.fishing2dHook.drawHeadOverlay?.(dfRc);
          // Layer 4: Fishing line, bobber, real chibi arms, cork rod, spinning reel & 2D catch
          this.fishing2dHook.drawForeground(dfRc);
        }
        ctx.restore();
        return;
      }

      // Layer 1: Anime sprite & Live2D eyes (rotated out cleanly from the screen border while peeking)
      ctx.save();
      if (peekP > 0.004) {
        const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
        ctx.translate(pivotX + tx, pivotY + ty);
        ctx.rotate(rot);
        ctx.translate(-pivotX, -pivotY);
      }
      anime.renderBody(ctx, now, layout, peekP);
      if (this.crownVisible && !this.privacyMode && !this.treatActive && peekP < 0.35) {
        const anchor = anime.getDesktopCrownAnchor(now, layout);
        drawGoldenCrown2D(ctx, anchor.x, anchor.y - 8, anchor.tilt, this.elapsed * 2.2, 0.92);
      } else if (this.santaHatVisible && !this.privacyMode && !this.treatActive && peekP < 0.35) {
        const anchor = anime.getDesktopCrownAnchor(now, layout);
        drawSantaHat2D(ctx, anchor.x, anchor.y - 14, anchor.tilt, this.santaHatPhase, 0.94);
      }
      ctx.restore();

      // Layer 2: Mini mouse & mechanical keyboard (slide & fade cleanly away in Edge Peek Mode)
      if (peekP < 0.78) {
        ctx.save();
        if (peekP > 0.01) {
          ctx.globalAlpha = Math.max(0, 1 - peekP * 1.35);
          ctx.translate(0, peekP * 54);
        }
        if (this.mouseVisible) {
          this.drawMiniMouse(ctx);
        }
        this.drawKeyboard(ctx);
        if (this.mouseVisible) {
          this.drawPadClick(ctx);
        }
        ctx.restore();
      }

      // Layer 3: Keyboard arms & FX fade smoothly out as character hides on the screen edge
      if (peekP < 0.35) {
        ctx.save();
        if (peekP > 0.004) {
          const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
          ctx.translate(pivotX + tx, pivotY + ty);
          ctx.rotate(rot);
          ctx.translate(-pivotX, -pivotY);
        }
        if (peekP > 0.01) {
          ctx.globalAlpha = Math.max(0, 1 - peekP * 3.0);
        }
        anime.renderForeground(ctx, this.lastDt, now, layout);
        if (this.treatPopScale > 0.01) {
          this.drawTreatStick2D(ctx);
        }
        this.drawThinkFxParticles(ctx, now);
        ctx.restore();
      }

      // Layer 4: Screen-border-aligned chibi hands wrapping flush around the vertical left/right edge
      if (peekP > 0.22) {
        const s = Math.max(0.001, uniformScale);
        const leftEdge = -offsetX / s;
        const rightEdge = (cw - offsetX) / s;
        const topEdge = -offsetY / s;
        const bottomEdge = (ch - offsetY) / s;
        const midY = (topEdge + bottomEdge) * 0.5;
        const isLeft = this.peekVisualEdge === 'left';
        const edgeX = isLeft ? leftEdge : rightEdge;
        anime.renderEdgePeekHands(ctx, edgeX, midY, isLeft, peekP, now);
      }

      // Layer 5: Keycap bubbles & mouse click badges (hidden while peeking)
      if (this.showKeyBubbles && !this.privacyMode && peekP < 0.4) {
        this.drawKeyBubbles(ctx);
        this.drawMouseBadges(ctx);
      }
      ctx.restore();
      return;
    }

    if (this.plazaSprite2d.isActive()) {
      const now = performance.now();
      const peekP = Math.max(0, Math.min(1, this.peekAmount));

      let leftTapTarget = 0;
      let rightTapTarget = 0;
      for (const h of this.heldKeys.values()) {
        if (h.side === 'left') leftTapTarget = 1;
        else rightTapTarget = 1;
      }
      const spriteMouseActive =
        !this.privacyMode &&
        this.sleepAmount < 0.45 &&
        !this.gamepadActive &&
        this.mouseVisible &&
        (this.mouseLeftDown ||
          this.mouseRightDown ||
          now - this.lastMouseMoveAt < 1050 ||
          now - this.lastMouseClickAt < 900);
      const spriteMouseTarget =
        this.mouseVisible && !this.gamepadActive
          ? {
              x: this.mouseBaseX + this.mouseOffsetX,
              y: this.mouseBaseY + this.deskHopY + this.mouseOffsetY,
            }
          : null;
      const spriteMouseHome =
        this.mouseVisible && !this.gamepadActive
          ? { x: this.mouseBaseX, y: this.mouseBaseY + this.deskHopY }
          : null;

      if (
        !spriteMouseActive &&
        ((this.leftPaw.mode === 'poke' && now - this.leftPaw.lastActiveAt < 130) ||
          this.leftPaw.impactSquash > 0.15)
      ) {
        leftTapTarget = Math.max(leftTapTarget, 0.94);
      }
      if (
        (this.rightPaw.mode === 'poke' && now - this.rightPaw.lastActiveAt < 130) ||
        this.rightPaw.impactSquash > 0.15
      ) {
        rightTapTarget = Math.max(rightTapTarget, 0.94);
      }
      if (this.gamepadActive) {
        leftTapTarget = Math.max(leftTapTarget, Math.min(1, this.gpTapL));
        rightTapTarget = Math.max(rightTapTarget, Math.min(1, this.gpTapR));
      }

      const leftOffsetX = Math.max(-22, Math.min(22, (this.leftPaw.pos.x - (this.catCenterX - 24)) * 0.14));
      const rightOffsetX = Math.max(-22, Math.min(22, (this.rightPaw.pos.x - (this.catCenterX + 24)) * 0.14));

      const spriteState = {
        dt: this.lastDt,
        catCenterX: this.catCenterX,
        catTopY: this.catTopY,
        catBaseY: this.catBaseY,
        catHeight: this.catHeight,
        kbCenterY: this.kbCenterY,
        kbHeight: this.kbHeight,
        lookX: this.eyeLookX,
        lookY: this.eyeLookY,
        leftTapTarget,
        rightTapTarget,
        leftOffsetX,
        rightOffsetX,
        squash: this.squashSpring.x,
        headTilt: this.headTilt,
        purrShift,
        scruffAmount: this.scruffAmount,
        scruffSwing: this.scruffSwing,
        petEnergy: this.petEnergy,
        boopAmount: this.boopAmount,
        sleepAmount: this.sleepAmount,
        blinkProgress: this.blinkProgress,
        privacyMode: this.privacyMode,
        mouseActive: spriteMouseActive,
        mouseLeftDown: this.mouseLeftDown,
        mouseRightDown: this.mouseRightDown,
        mouseTarget: spriteMouseTarget,
        mouseHome: spriteMouseHome,
        thinkAmt: this.thinkAmt,
        thinkPhase: this.thinkPhase,
      };

      // Layer 1: Custom sprite body (behind mechanical keyboard)
      ctx.save();
      if (peekP > 0.004) {
        const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
        ctx.translate(pivotX + tx, pivotY + ty);
        ctx.rotate(rot);
        ctx.translate(-pivotX, -pivotY);
      }
      this.plazaSprite2d.renderBody(ctx, spriteState);
      if (this.crownVisible && !this.privacyMode && !this.treatActive && peekP < 0.35) {
        const anchor = this.plazaSprite2d.getCrownAnchor();
        drawGoldenCrown2D(ctx, anchor.x, anchor.y - 6, anchor.tilt, this.elapsed * 2.2, 0.9);
      } else if (this.santaHatVisible && !this.privacyMode && !this.treatActive && peekP < 0.35) {
        const anchor = this.plazaSprite2d.getCrownAnchor();
        drawSantaHat2D(ctx, anchor.x, anchor.y - 12, anchor.tilt, this.santaHatPhase, 0.92);
      }
      ctx.restore();

      // Layer 2: KuroCat's real 2D mechanical keyboard, mouse/tablet or gamepad
      if (peekP < 0.78 && this.plazaSprite2d.shouldShowKeyboard()) {
        if (this.gamepadActive) {
          this.drawGamepad2D(ctx, peekP);
        } else {
          ctx.save();
          if (peekP > 0.01) {
            ctx.globalAlpha = Math.max(0, 1 - peekP * 1.35);
            ctx.translate(0, peekP * 54);
          }
          if (this.tabletActive) {
            this.drawDrawingTablet(ctx);
          } else if (this.mouseVisible) {
            this.drawMiniMouse(ctx);
          }
          this.drawKeyboard(ctx);
          if (!this.tabletActive && this.mouseVisible) this.drawPadClick(ctx);
          ctx.restore();
        }
      }

      // Layer 3: Custom sprite paws slapping real keys in front of keyboard
      if (peekP < 0.35) {
        ctx.save();
        if (peekP > 0.004) {
          const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
          ctx.translate(pivotX + tx, pivotY + ty);
          ctx.rotate(rot);
          ctx.translate(-pivotX, -pivotY);
        }
        if (peekP > 0.01) {
          ctx.globalAlpha = Math.max(0, 1 - peekP * 3.0);
        }
        this.plazaSprite2d.renderPaws(ctx, spriteState);
        this.drawThinkFxParticles(ctx, now);
        ctx.restore();
      }

      // Layer 4: Keycap bubbles & mouse click badges
      if (this.showKeyBubbles && !this.privacyMode && !this.gamepadActive && peekP < 0.4) {
        this.drawKeyBubbles(ctx);
        this.drawMouseBadges(ctx);
      }
      ctx.restore();
      return;
    }

    // Layer 1: Desk peripherals (OR 2D Fishing wooden pier + pond when Fishing2DHook is active!)
    // Drawn in Layer 1 BEFORE drawTail (Layer 2) & drawPaw (Layer 4) so BOTH paws and the 3rd-hand tail render cleanly ON TOP!
    const peekP = Math.max(0, Math.min(1, this.peekAmount));
    const fishing2dScene = Boolean(this.fishing2dHook && !this.treatActive);
    const fishing2dActive = Boolean(fishing2dScene && !this.privacyMode);
    let fishingRc: Fishing2DRenderContext | null = null;
    if (fishing2dScene && this.fishing2dHook) {
      const catShiftY = (this.fishing2dHook.catOffsetY ?? 0) + (this.fishing2dPose?.hopY ?? 0);
      const headCenter = this.spinePoint(0.24, breath);
      const crownRelY = this.spinePoint(0.11, breath).y - headCenter.y;
      const hcx = headCenter.x + purrShift;
      const hcy = headCenter.y;
      const crownPt = {
        x: hcx - crownRelY * Math.sin(this.headTilt),
        y: hcy + crownRelY * Math.cos(this.headTilt),
      };
      const lSh = this.getLiveShoulder(this.leftPaw, breath);
      const rSh = this.getLiveShoulder(this.rightPaw, breath);
      fishingRc = {
        ctx,
        logicalW: this.logicalW,
        logicalH: this.logicalH,
        isDaFeiYu: false,
        catCenterX: this.catCenterX,
        catBaseY: this.catBaseY,
        catShiftY,
        headX: hcx,
        headY: hcy,
        crownX: crownPt.x,
        crownY: crownPt.y,
        headTilt: this.headTilt,
        faceTurnX: this.faceTurnX,
        leftShoulder: lSh,
        rightShoulder: rSh,
        breath,
        dt: this.lastDt,
        drawArm: (side, sx, sy, px, py, squash = 0) => {
          if (this.onDrawCustomFishingArm?.(ctx, side, sx, sy, px, py, squash)) {
            return;
          }
          this.drawPlumpCatArm(ctx, side, sx, sy, px, py, squash, true);
        },
      };
      this.fishing2dHook.drawBackground(fishingRc);
    } else if (peekP < 0.78) {
      if (this.gamepadActive) {
        this.drawGamepad2D(ctx, peekP);
      } else {
        ctx.save();
        if (peekP > 0.01) {
          ctx.globalAlpha = Math.max(0, 1 - peekP * 1.35);
          ctx.translate(0, peekP * 54);
        }
        if (this.tabletActive) {
          this.drawDrawingTablet(ctx);
        } else if (this.mouseVisible) {
          this.drawMiniMouse(ctx);
        }
        this.drawKeyboard(ctx);
        if (!this.tabletActive && this.mouseVisible) this.drawPadClick(ctx);
        ctx.restore();
      }
    }

    // Apply Edge-Peek transform to cat + paws + FX so ONLY the cat head & gripping paws peek cleanly from the screen border!
    ctx.save();
    if (fishingRc && fishingRc.catShiftY !== 0) {
      ctx.translate(0, fishingRc.catShiftY);
    }
    if (peekP > 0.004 && !fishingRc) {
      const { tx, ty, rot, pivotX, pivotY } = this.peekTransform;
      ctx.translate(pivotX + tx, pivotY + ty);
      ctx.rotate(rot);
      ctx.translate(-pivotX, -pivotY);
    }

    // Layer 2: Plush cat tail (tucks away cleanly when peeking from edge!)
    if (peekP < 0.55) {
      ctx.save();
      if (peekP > 0.02 && !fishingRc) ctx.globalAlpha = Math.max(0, 1 - peekP * 1.9);
      this.drawTail(ctx);
      ctx.restore();
    }

    // Layer 3: Exact measured spine-deformable cat silhouette (ears, cheeks, neck, pear belly, grounded hind feet, eyes & tiny whiskers)
    this.drawCatBody(ctx, breath, purrShift);

    // Helper for 2D Cat Collar Name Tag:
    // Normally drawn AFTER front arms so mouse-reaching/typing shoulder caps never bite into the fish tag;
    // when paws cover the eyes (privacy mode) or hug a Churu treat stick, keep collar behind paws & treat.
    const drawCollarNameTag = () => {
      if (!this.nameTag2d.isCollarActive()) return;
      const neckPt = this.spinePoint(0.38, breath);
      this.nameTag2d.step(this.lastDt, neckPt.x + purrShift, this.scruffSwing, this.scruffAmount);
      const chub = this.customSkin?.contour.bodyChubbiness ?? 1.0;
      this.nameTag2d.drawCollarTag(ctx, neckPt.x + purrShift, neckPt.y, 52 * chub, this.headTilt);
    };
    const pawsCoverCollar =
      fishing2dActive ||
      (this.privacyMode && peekP < 0.25) ||
      this.leftPaw.mode === 'privacy' ||
      this.rightPaw.mode === 'privacy' ||
      this.leftPaw.mode === 'groom' ||
      this.rightPaw.mode === 'groom' ||
      this.rightPaw.mode === 'think' ||
      this.treatPopScale > 0.01;

    if (fishing2dActive && fishingRc && this.fishing2dHook) {
      this.onRenderFishingCatOverlay?.(ctx, true);
      if (pawsCoverCollar) {
        drawCollarNameTag();
      }
      this.fishing2dHook.drawHeadOverlay?.(fishingRc);
      this.fishing2dHook.drawForeground(fishingRc);
    } else {
      if (pawsCoverCollar) {
        drawCollarNameTag();
      }
      // Layer 4: True-scale velvety cat paws (tapered idle legs / Plan A gamepad paws / edge-gripping peek paws / poking / grooming / hugging Churu treat / covering eyes in privacy mode!)
      if (!fishingRc && !this.gamepadActive && this.tabletActive && peekP < 0.78) {
        this.drawTabletStylus(ctx, peekP);
      }
      if (!fishingRc && this.treatPopScale > 0.01 && peekP < 0.35) {
        this.drawTreatStick2D(ctx);
      }
      this.drawPaw(ctx, this.leftPaw, breath);
      this.drawPaw(ctx, this.rightPaw, breath);
      if (fishingRc) {
        this.onRenderFishingCatOverlay?.(ctx, false);
      }
    }

    if (!pawsCoverCollar) {
      drawCollarNameTag();
    }

    // Layer 4.5: Alive cat comic FX (anger 💢 mark, tail-slam starburst & dust puffs, sleepy Zzz, chin hearts, groom sparkles)
    if (!fishingRc) {
      if (this.crownVisible && !this.privacyMode && !this.treatActive && peekP < 0.35) {
        const headCenter = this.spinePoint(0.24, breath);
        const crownRelY = this.spinePoint(0.11, breath).y - headCenter.y;
        const hcx = headCenter.x + purrShift;
        const hcy = headCenter.y;
        const cx = hcx - crownRelY * Math.sin(this.headTilt);
        const cy = hcy + crownRelY * Math.cos(this.headTilt);
        drawGoldenCrown2D(ctx, cx, cy - 10, this.headTilt, this.elapsed * 2.2, 0.95);
      } else if (this.santaHatVisible && !this.privacyMode && !this.treatActive && peekP < 0.35) {
        const headCenter = this.spinePoint(0.24, breath);
        const crownRelY = this.spinePoint(0.11, breath).y - headCenter.y;
        const hcx = headCenter.x + purrShift;
        const hcy = headCenter.y;
        const cx = hcx - crownRelY * Math.sin(this.headTilt);
        const cy = hcy + crownRelY * Math.cos(this.headTilt);
        drawSantaHat2D(ctx, cx, cy - 8, this.headTilt, this.santaHatPhase, 1.02);
      }
      this.drawCatAliveFx(ctx, performance.now(), breath);
    }
    ctx.restore();

    // Layer 4.8: Screen-edge-aligned 2D gripping paws hugging flush around the vertical left/right screen border!
    if (peekP > 0.22 && !fishingRc) {
      this.drawScreenEdgePeekPaws(ctx, peekP);
    }

    // Layer 5: Organic bouncing 3D keycap bubbles & crisp mouse click badges (hidden while peeking, fishing, or holding gamepad)
    if (this.showKeyBubbles && !this.privacyMode && !this.gamepadActive && !fishingRc && peekP < 0.4) {
      this.drawKeyBubbles(ctx);
      this.drawMouseBadges(ctx);
    }

    ctx.restore();
  }

  private onTailDeskSlam(now: number): void {
    this.lastSlamAt = now;
    const hipRight = this.spinePoint(0.84, 0);
    const slamX = Math.min(this.logicalW - 22, hipRight.x + 132);
    const slamY = hipRight.y + 30;

    // Comic white starburst impact + 3 playful dust puffs!
    this.fxParticles.push({
      kind: 'bang',
      x: slamX,
      y: slamY - 4,
      vx: 0,
      vy: -8,
      size: 16,
      createdAt: now,
      lifetime: 240,
    });
    for (const s of [-1, 0, 1]) {
      this.fxParticles.push({
        kind: 'dust',
        x: slamX + s * 6,
        y: slamY,
        vx: s * 36 + (Math.random() - 0.5) * 14,
        vy: -24 - Math.random() * 18,
        size: 6.5 + Math.random() * 2.5,
        createdAt: now,
        lifetime: 460,
      });
    }
    this.deskHopSpring.kick(-38);
    this.squashSpring.kick(2.4);
  }

  private drawCatAliveFx(ctx: CanvasRenderingContext2D, now: number, breath: number): void {
    // 1) Pulsing comic anger vein (💢) beside upper head when grumpy/cross
    if (this.crossAmount > 0.12 && !this.privacyMode) {
      const headPt = this.spinePoint(0.18, breath);
      const slamPulse = 1 + 0.24 * Math.max(0, 1 - (now - this.lastSlamAt) / 250);
      const sc = this.crossAmount * slamPulse;
      ctx.save();
      ctx.translate(headPt.x - 57 + this.faceTurnX * 0.4, headPt.y - 34);
      ctx.rotate(-0.14);
      ctx.scale(sc, sc);
      ctx.globalAlpha = Math.min(1, this.crossAmount * 1.1);
      ctx.lineCap = 'round';
      const drawVein = (color: string, width: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        const r = 5.2;
        const off = 6.0;
        ctx.beginPath();
        ctx.arc(-off, -off, r, 0.05 * Math.PI, 0.45 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(off, -off, r, 0.55 * Math.PI, 0.95 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(off, off, r, 1.05 * Math.PI, 1.45 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(-off, off, r, 1.55 * Math.PI, 1.95 * Math.PI);
        ctx.stroke();
      };
      drawVein('#fbfaf3', 5.2);
      drawVein('#e2483d', 2.6);
      ctx.restore();
    }

    // 1b) Orbiting golden dizzy stars halo above the head when shaken dizzy!
    if (this.dizzyAmount > 0.08 && !this.privacyMode && !this.isAnimeSprite2DBreed()) {
      const headPt = this.spinePoint(0.14, breath);
      const cx = headPt.x + this.faceTurnX * 0.35;
      const cy = headPt.y - 30;
      const fade = Math.min(1, this.dizzyAmount * 1.15);
      ctx.save();
      ctx.globalAlpha = fade * 0.42;
      ctx.strokeStyle = '#ffe566';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, 42, 11.5, this.headTilt * 0.45, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      for (let i = 0; i < 3; i++) {
        const ang = this.dizzyStarPhase + (i * Math.PI * 2) / 3;
        const depth = 0.5 + 0.5 * Math.sin(ang);
        const sx = cx + Math.cos(ang) * 42;
        const sy = cy + Math.sin(ang) * 11.5;
        const rOuter = (6.4 + depth * 2.6) * (0.65 + 0.35 * fade);
        const rInner = rOuter * 0.44;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(this.dizzyStarPhase * 1.3 + i);
        ctx.globalAlpha = fade * (0.58 + 0.42 * depth);
        ctx.beginPath();
        for (let k = 0; k < 10; k++) {
          const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
          const rad = k % 2 === 0 ? rOuter : rInner;
          const px = Math.cos(a) * rad;
          const py = Math.sin(a) * rad;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = '#ffe14d';
        ctx.strokeStyle = '#251d14';
        ctx.lineWidth = 1.6;
        ctx.lineJoin = 'round';
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }

    // 2) Impact starburst ('bang'), dust puffs ('dust'), sleepy 'Z' ('z'), chin hearts ('heart'), groom sparkles ('sparkle'), sneeze puffs ('sneeze')
    for (const fx of this.fxParticles) {
      const age = now - fx.createdAt;
      const u = Math.max(0, Math.min(1, age / fx.lifetime));
      ctx.save();
      if (fx.kind === 'bang') {
        const s = fx.size * (0.55 + 0.65 * Math.min(1, u / 0.35));
        const alpha = u < 0.45 ? 1 : Math.max(0, 1 - (u - 0.45) / 0.55);
        ctx.globalAlpha = alpha;
        ctx.translate(fx.x, fx.y);
        ctx.beginPath();
        for (let i = 0; i < 16; i++) {
          const a = (i / 16) * Math.PI * 2;
          const rad = i % 2 === 0 ? s : s * 0.46;
          if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        ctx.closePath();
        ctx.fillStyle = '#fbfaf3';
        ctx.strokeStyle = '#1d1d1b';
        ctx.lineWidth = 2.0;
        ctx.fill();
        ctx.stroke();
      } else if (fx.kind === 'dust') {
        const r = fx.size * (0.65 + 0.85 * u);
        ctx.globalAlpha = 0.85 * (1 - u);
        ctx.fillStyle = '#f4f1e6';
        ctx.strokeStyle = '#b9b4a4';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(fx.x, fx.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (fx.kind === 'z') {
        const swayX = Math.sin(age * 0.0028) * 6.5;
        const sc = 0.72 + u * 0.55;
        const alpha = Math.min(1, u / 0.16) * Math.max(0, Math.min(1, (1 - u) / 0.25));
        ctx.globalAlpha = alpha;
        ctx.translate(fx.x + swayX, fx.y);
        ctx.scale(sc, sc);
        ctx.font = '800 18px "Comic Sans MS", "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 4.2;
        ctx.strokeStyle = '#1d1d1b';
        ctx.strokeText('Z', 0, 0);
        ctx.fillStyle = '#fbfaf3';
        ctx.fillText('Z', 0, 0);
      } else if (fx.kind === 'heart') {
        const swayX = Math.sin(age * 0.0055) * 5.0;
        const pop = Math.min(1, u / 0.18);
        const sc = (0.65 + 0.45 * pop) * (1 - u * 0.15);
        const alpha = pop * Math.max(0, Math.min(1, (1 - u) / 0.30));
        ctx.globalAlpha = alpha;
        ctx.translate(fx.x + swayX, fx.y);
        ctx.scale(sc, sc);
        const r = fx.size * 0.55;
        ctx.beginPath();
        ctx.moveTo(0, r * 0.9);
        ctx.bezierCurveTo(-r * 1.45, -r * 0.1, -r * 1.1, -r * 1.35, 0, -r * 0.45);
        ctx.bezierCurveTo(r * 1.1, -r * 1.35, r * 1.45, -r * 0.1, 0, r * 0.9);
        ctx.closePath();
        ctx.fillStyle = '#ffcb52';
        ctx.strokeStyle = '#241f1c';
        ctx.lineWidth = 1.9;
        ctx.lineJoin = 'round';
        ctx.fill();
        ctx.stroke();
      } else if (fx.kind === 'sparkle') {
        const pop = Math.sin(u * Math.PI);
        const s = fx.size * (0.4 + 0.75 * pop);
        ctx.globalAlpha = Math.max(0, pop);
        ctx.translate(fx.x, fx.y);
        ctx.rotate(u * 0.75);
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const rad = i % 2 === 0 ? s : s * 0.28;
          if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        ctx.closePath();
        ctx.fillStyle = '#fff5b8';
        ctx.strokeStyle = '#332e22';
        ctx.lineWidth = 1.35;
        ctx.fill();
        ctx.stroke();
      } else if (fx.kind === 'sneeze') {
        const sc = 0.55 + u * 0.8;
        ctx.globalAlpha = Math.max(0, (1 - u) * 0.92);
        ctx.translate(fx.x, fx.y);
        ctx.scale(sc, sc);
        ctx.strokeStyle = '#fbfaf3';
        ctx.lineWidth = 3.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, fx.size * 0.55, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#e7f5ff';
        ctx.fill();
      } else if (fx.kind === 'think') {
        this.renderThinkBubbleCluster(ctx, fx, age, u);
      }
      ctx.restore();
    }
  }

  private drawThinkFxParticles(ctx: CanvasRenderingContext2D, now: number): void {
    for (const fx of this.fxParticles) {
      if (fx.kind !== 'think') continue;
      const age = now - fx.createdAt;
      const u = Math.max(0, Math.min(1, age / fx.lifetime));
      ctx.save();
      this.renderThinkBubbleCluster(ctx, fx, age, u);
      ctx.restore();
    }
  }

  private renderThinkBubbleCluster(
    ctx: CanvasRenderingContext2D,
    fx: CatFxParticle,
    age: number,
    u: number,
  ): void {
    const swayX = Math.sin(age * 0.0026) * 4.5;
    const pop = Math.min(1, u / 0.22);
    const sc = (0.68 + 0.36 * pop + u * 0.14) * (fx.size / 16);
    const alpha = Math.min(1, u / 0.18) * Math.max(0, Math.min(1, (1 - u) / 0.32));
    ctx.globalAlpha *= alpha;
    ctx.translate(fx.x + swayX, fx.y);
    ctx.scale(sc, sc);
    const dots: Array<[number, number, number]> = [
      [-8.5, 7.5, 2.7],
      [-1.8, 0.8, 4.2],
      [7.2, -7.2, 6.2],
    ];
    for (const [cx, cy, r] of dots) {
      const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.12, cx, cy, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.55, '#f6f2ff');
      grad.addColorStop(1, '#dcd3fc');
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 1.65;
      ctx.strokeStyle = '#242038';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx - r * 0.28, cy - r * 0.28, Math.max(0.75, r * 0.22), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
    }
  }

  private drawTail(ctx: CanvasRenderingContext2D): void {
    if (this.customSkin?.tailHidden) {
      this.liveTailCurvePts = [];
      return;
    }
    // Exact ORIG 0.3s resting tail S-hook, smoothly morphing into:
    //  1) playful arched swan-neck pat onto near-tail keys (catTail.reach),
    //  2) grumpy 3-beat rhythmic desk-thump (crossAmount),
    //  3) cozy tucked sleeping curl (sleepAmount), and
    //  4) subtle curious tip twitch / idle fidget flick!
    const now = performance.now();
    const act = this.idleAct;
    const actU = act ? Math.max(0, Math.min(1, (now - act.t0) / act.dur)) : 0;
    const tailFlick = act && act.kind === 'tail' ? Math.sin(actU * Math.PI * 2) * 7.5 : 0;
    const curiousTwitch =
      this.curiousAmount > 0.05
        ? Math.sin(this.elapsed * 14.5) * 4.2 * Math.min(1, this.curiousAmount)
        : 0;
    const swayAmp = (1.4 + this.typingEnergy * 2.2) * (1 - this.sleepAmount * 0.85);
    const gentleDrift = Math.sin(this.tailDriftPhase) * swayAmp;
    const hipRight = this.spinePoint(0.84, 0);

    const isBuiltinRagdoll = !this.customSkin && this.catBreed === 'ragdoll';
    const isPlumeTail = this.customSkin ? this.customSkin.tailStyle === 'plume' : isBuiltinRagdoll;
    const startX = hipRight.x + (isBuiltinRagdoll ? 48 : isPlumeTail ? 52 : 56);
    const startY = hipRight.y + (isBuiltinRagdoll ? 10 : isPlumeTail ? 4 : -2) + this.sleepAmount * 14;
    let restCp1X = startX + (isBuiltinRagdoll ? 38 : isPlumeTail ? 30 : 34);
    let restCp1Y = startY + (isBuiltinRagdoll ? -4 : isPlumeTail ? 14 : 4) + gentleDrift * 0.25;
    let restCp2X = startX + (isBuiltinRagdoll ? 70 : isPlumeTail ? 62 : 38);
    let restCp2Y = startY + (isBuiltinRagdoll ? 6 : isPlumeTail ? 10 : -34) + gentleDrift * 0.45;
    let restEndX = startX + (isBuiltinRagdoll ? 52 : isPlumeTail ? 74 : 70) + gentleDrift * 0.35 + tailFlick * 0.4;
    let restEndY = startY + (isBuiltinRagdoll ? 28 : isPlumeTail ? -22 : -35) + gentleDrift + tailFlick + curiousTwitch;

    // Sleepy cozy curl: tucks low and forward beside the cat's hip
    if (this.sleepAmount > 0.01) {
      const sl = this.sleepAmount;
      const slCp1X = startX + 42;
      const slCp1Y = startY + 14;
      const slCp2X = startX + 54;
      const slCp2Y = startY + 28;
      const slEndX = startX + 26;
      const slEndY = startY + 26;
      restCp1X += (slCp1X - restCp1X) * sl;
      restCp1Y += (slCp1Y - restCp1Y) * sl;
      restCp2X += (slCp2X - restCp2X) * sl;
      restCp2Y += (slCp2Y - restCp2Y) * sl;
      restEndX += (slEndX - restEndX) * sl;
      restEndY += (slEndY - restEndY) * sl;
    }

    // Happy high question-mark tail during big stretch!
    if (this.stretchAmount > 0.01) {
      const st = this.stretchAmount;
      const quiver = Math.sin(this.elapsed * 20) * 3.2 * st;
      restCp1X += (startX + 24 - restCp1X) * st;
      restCp1Y += (startY - 26 - restCp1Y) * st;
      restCp2X += (startX + 44 - restCp2X) * st;
      restCp2Y += (startY - 76 - restCp2Y) * st;
      restEndX += (startX + 26 + quiver - restEndX) * st;
      restEndY += (startY - 82 - restEndY) * st;
    }

    // Scruffed dangle: limp lower tail swaying with drag inertia!
    if (this.scruffAmount > 0.01) {
      const sc = Math.min(1, this.scruffAmount);
      const sw = this.scruffSwing * 36;
      restCp1X += (startX + 22 + sw * 0.4 - restCp1X) * sc;
      restCp1Y += (startY + 20 - restCp1Y) * sc;
      restCp2X += (startX + 28 + sw * 0.8 - restCp2X) * sc;
      restCp2Y += (startY + 42 - restCp2Y) * sc;
      restEndX += (startX + 18 + sw - restEndX) * sc;
      restEndY += (startY + 52 - restEndY) * sc;
    }

    // Tail poke recoil: snaps tightly curled inward toward the hip!
    if (this.tailRecoil > 0.01) {
      const tr = Math.min(1, this.tailRecoil);
      restCp1X += (startX + 14 - restCp1X) * tr;
      restCp1Y += (startY + 12 - restCp1Y) * tr;
      restCp2X += (startX + 18 - restCp2X) * tr;
      restCp2Y += (startY + 22 - restCp2Y) * tr;
      restEndX += (startX - 4 - restEndX) * tr;
      restEndY += (startY + 18 - restEndY) * tr;
    }

    // Grumpy 3-beat desk-thump pose when cross (lifts up smoothly, slams down onto desk!)
    const r = Math.max(0, Math.min(1, this.catTail.reach));
    const smoothR = r * r * (3 - 2 * r);
    const thumpBlend = this.crossAmount * (1 - smoothR);
    if (thumpBlend > 0.01) {
      const lift = this.thumpLift;
      const lash = this.thumpLash;
      const maxEdge = this.logicalW - 18;
      const thCp1X = Math.min(maxEdge, startX + 36);
      const thCp1Y = startY + 14 - lift * 16;
      const thCp2X = Math.min(maxEdge, startX + 64 - lift * 10);
      const thCp2Y = startY + 24 - lift * 52;
      const thEndX = Math.min(maxEdge, startX + 78 - lift * 16 + lash * 6);
      const thEndY = startY + 30 - lift * 76;
      restCp1X += (thCp1X - restCp1X) * thumpBlend;
      restCp1Y += (thCp1Y - restCp1Y) * thumpBlend;
      restCp2X += (thCp2X - restCp2X) * thumpBlend;
      restCp2Y += (thCp2Y - restCp2Y) * thumpBlend;
      restEndX += (thEndX - restEndX) * thumpBlend;
      restEndY += (thEndY - restEndY) * thumpBlend;
    }

    const patEndX = this.catTail.tipX;
    const patEndY = this.catTail.tipY - this.catTail.hover - 2;
    const maxEdgeX = this.logicalW - 14;
    // Near-right keys keep the iconic high swan-neck arch; far-left keys sweep smoothly around the
    // right hip and glide across the front keyboard deck below the cat's belly (zero body clipping!).
    const crossLeft = this.tailCrossLeft;
    const isGpFrontTrigger = this.gamepadActive && patEndY > this.kbCenterY + 18;
    const isGpFaceDpad = this.gamepadActive && !isGpFrontTrigger;
    const nearCp1X = Math.min(maxEdgeX, Math.max(startX + (isGpFaceDpad ? 56 : 44), patEndX + 32));
    const nearCp1Y = isGpFaceDpad ? startY + 26 : startY - 12 - this.catTail.hover * 0.35;
    const nearCp2X = Math.min(maxEdgeX, Math.max(startX + (isGpFaceDpad ? 62 : 54), patEndX + 44));
    const nearCp2Y = isGpFaceDpad
      ? patEndY + 26
      : Math.min(startY + 24, (startY + patEndY) * 0.5 - 30 - this.catTail.hover * 0.55);

    const farCp1X = Math.min(maxEdgeX, startX + 56);
    const farCp1Y = startY + 36 - this.catTail.hover * 0.25;
    const farCp2X = (startX + patEndX) * 0.5 + 24;
    const farCp2Y = isGpFrontTrigger
      ? Math.max(patEndY + 16, this.kbCenterY + 42)
      : Math.max(this.kbCenterY - this.kbHeight * 0.34, patEndY - 22 - this.catTail.hover * 0.45);

    const patCp1X = nearCp1X + (farCp1X - nearCp1X) * crossLeft;
    const patCp1Y = nearCp1Y + (farCp1Y - nearCp1Y) * crossLeft;
    const patCp2X = nearCp2X + (farCp2X - nearCp2X) * crossLeft;
    const patCp2Y = nearCp2Y + (farCp2Y - nearCp2Y) * crossLeft;

    const cp1X = restCp1X + (patCp1X - restCp1X) * smoothR;
    const cp1Y = restCp1Y + (patCp1Y - restCp1Y) * smoothR;
    const cp2X = restCp2X + (patCp2X - restCp2X) * smoothR;
    const cp2Y = restCp2Y + (patCp2Y - restCp2Y) * smoothR;
    const endX = restEndX + (patEndX - restEndX) * smoothR;
    const endY = restEndY + (patEndY - restEndY) * smoothR;
    const tipAngle = Math.atan2(endY - cp2Y, endX - cp2X);
    const tipSquash = this.catTail.impactSquash * smoothR;

    // Cache live sampled points along the visible tail for pixel-exact tail-poke hit testing!
    this.liveTailCurvePts = [];
    for (const u of [0.22, 0.36, 0.50, 0.64, 0.78, 0.90, 1.0]) {
      const m = 1 - u;
      this.liveTailCurvePts.push({
        x: m * m * m * startX + 3 * m * m * u * cp1X + 3 * m * u * u * cp2X + u * u * u * endX,
        y: m * m * m * startY + 3 * m * m * u * cp1Y + 3 * m * u * u * cp2Y + u * u * u * endY,
      });
    }

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Subtle tactile contact shadow directly on the keycap when the tail pats down!
    if (smoothR > 0.35) {
      const prox = Math.max(0, 1 - this.catTail.hover / 28);
      const shadowA = smoothR * prox * 0.34;
      if (shadowA > 0.02) {
        ctx.fillStyle = `rgba(18, 22, 32, ${shadowA.toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(
          this.catTail.tipX,
          this.catTail.tipY + 3.5,
          12.5 + tipSquash * 3.5,
          6.2 + tipSquash * 1.4,
          0,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }

    if (this.customSkin) {
      const s = this.customSkin;
      if (s.tailStyle === 'plume') {
        this.drawPlumeTail2D(
          ctx,
          startX,
          startY,
          cp1X,
          cp1Y,
          cp2X,
          cp2Y,
          endX,
          endY,
          s.tailColor,
          s.tailTipColor,
          s.outlineColor,
          tipSquash,
          s.tailStripes ? s.tailTipColor || s.stripeColor : null,
          s.tailGradient ? s.furColor : null,
          s.tailCalicoBands
            ? { dark: s.calicoPatchColor || '#3c3634', orange: s.maskColor || '#ea9446' }
            : null,
        );
        ctx.restore();
        return;
      }
      const tailW = s.tailFluffy ? 20.0 : 16.0;
      if (s.outlineColor) {
        if (!this.chromaKeyBg && !this.isMacDesktop) {
          ctx.shadowColor = 'rgba(30, 32, 40, 0.22)';
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
          ctx.shadowOffsetY = 1.5;
        }
        ctx.strokeStyle = s.outlineColor;
        ctx.lineWidth = tailW + 3.4;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.bezierCurveTo(cp1X, cp1Y, cp2X, cp2Y, endX, endY);
        ctx.stroke();
        if (!this.isMacDesktop) {
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
          ctx.shadowOffsetY = 0;
        }
      } else if (!this.chromaKeyBg && !this.isMacDesktop) {
        ctx.shadowColor = 'rgba(18, 17, 18, 0.42)';
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
      }

      const calicoDarkBand = s.calicoPatchColor || '#3c3634';
      const calicoOrangeBand = s.maskColor || '#ea9446';
      const tabbyRingColor = s.tailTipColor || s.stripeColor || s.tailColor;
      const tailGrad = ctx.createLinearGradient(startX, startY, endX, endY);
      if (s.tailCalicoBands) {
        tailGrad.addColorStop(0.0, calicoDarkBand);
        tailGrad.addColorStop(0.18, calicoDarkBand);
        tailGrad.addColorStop(0.22, calicoOrangeBand);
        tailGrad.addColorStop(0.50, calicoOrangeBand);
        tailGrad.addColorStop(0.54, calicoDarkBand);
        tailGrad.addColorStop(1.0, calicoDarkBand);
      } else if (s.tailStripes) {
        tailGrad.addColorStop(0.0, s.tailColor);
        tailGrad.addColorStop(0.86, s.tailColor);
        tailGrad.addColorStop(0.91, tabbyRingColor);
        tailGrad.addColorStop(1.0, tabbyRingColor);
      } else if (s.tailGradient) {
        if (s.tailColor.toLowerCase() === s.tailTipColor.toLowerCase()) {
          tailGrad.addColorStop(0.0, s.furColor);
          tailGrad.addColorStop(0.36, s.tailColor);
          tailGrad.addColorStop(1.0, s.tailTipColor);
        } else {
          tailGrad.addColorStop(0.0, s.tailColor);
          tailGrad.addColorStop(0.18, s.tailColor);
          tailGrad.addColorStop(0.86, s.tailTipColor);
          tailGrad.addColorStop(1.0, s.tailTipColor);
        }
      } else if (s.tailColor.toLowerCase() !== s.tailTipColor.toLowerCase()) {
        tailGrad.addColorStop(0.0, s.tailColor);
        tailGrad.addColorStop(0.72, s.tailColor);
        tailGrad.addColorStop(0.88, s.tailTipColor);
        tailGrad.addColorStop(1.0, s.tailTipColor);
      } else {
        tailGrad.addColorStop(0.0, s.tailColor);
        tailGrad.addColorStop(1.0, s.tailColor);
      }
      ctx.strokeStyle = tailGrad;
      ctx.lineWidth = tailW;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(cp1X, cp1Y, cp2X, cp2Y, endX, endY);
      ctx.stroke();

      const resolvedTipCapColor = s.tailCalicoBands
        ? calicoDarkBand
        : s.tailStripes
          ? tabbyRingColor
          : s.tailTipColor;
      if (s.tailFluffy) {
        ctx.fillStyle = resolvedTipCapColor;
        ctx.beginPath();
        ctx.ellipse(
          endX + Math.cos(tipAngle) * 1.2,
          endY + Math.sin(tipAngle) * 1.2,
          11.8 * (1 + tipSquash * 0.14),
          10.2 * (1 - tipSquash * 0.10),
          tipAngle,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      } else if (tipSquash > 0.05) {
        ctx.fillStyle = resolvedTipCapColor;
        ctx.beginPath();
        ctx.ellipse(
          endX,
          endY,
          tailW * 0.54 * (1 + tipSquash * 0.16),
          tailW * 0.50 * (1 - tipSquash * 0.12),
          tipAngle,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }

      // Cute tabby tail rings when tailStripes is enabled!
      if (s.tailStripes && tabbyRingColor) {
        ctx.strokeStyle = tabbyRingColor;
        ctx.lineWidth = 3.2;
        if (!this.isMacDesktop) {
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
        }
        for (const t of [0.24, 0.44, 0.64, 0.82]) {
          const mt = 1 - t;
          const bx =
            mt * mt * mt * startX +
            3 * mt * mt * t * cp1X +
            3 * mt * t * t * cp2X +
            t * t * t * endX;
          const by =
            mt * mt * mt * startY +
            3 * mt * mt * t * cp1Y +
            3 * mt * t * t * cp2Y +
            t * t * t * endY;
          const tx =
            3 * mt * mt * (cp1X - startX) +
            6 * mt * t * (cp2X - cp1X) +
            3 * t * t * (endX - cp2X);
          const ty =
            3 * mt * mt * (cp1Y - startY) +
            6 * mt * t * (cp2Y - cp1Y) +
            3 * t * t * (endY - cp2Y);
          const tLen = Math.max(1, Math.hypot(tx, ty));
          const nx = (-ty / tLen) * (tailW * 0.42);
          const ny = (tx / tLen) * (tailW * 0.42);
          ctx.beginPath();
          ctx.moveTo(bx - nx, by - ny);
          ctx.lineTo(bx + nx, by + ny);
          ctx.stroke();
        }
      }

      ctx.restore();
      return;
    }

    if (this.catBreed === 'ragdoll') {
      // Flat-vector borderless warm cocoa-taupe downward-curling plush tail matching 2D 朵朵 reference!
      this.drawPlumeTail2D(
        ctx,
        startX,
        startY,
        cp1X,
        cp1Y,
        cp2X,
        cp2Y,
        endX,
        endY,
        '#948276',
        '#8c7b6f',
        null,
        tipSquash,
        null,
      );
    } else {
      ctx.strokeStyle = '#141314';
      ctx.lineWidth = 16.0;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(cp1X, cp1Y, cp2X, cp2Y, endX, endY);
      ctx.stroke();

      if (tipSquash > 0.05) {
        ctx.fillStyle = '#141314';
        ctx.beginPath();
        ctx.ellipse(
          endX,
          endY,
          8.8 * (1 + tipSquash * 0.16),
          8.0 * (1 - tipSquash * 0.12),
          tipAngle,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private drawPlumeTail2D(
    ctx: CanvasRenderingContext2D,
    startX: number,
    startY: number,
    cp1X: number,
    cp1Y: number,
    cp2X: number,
    cp2Y: number,
    endX: number,
    endY: number,
    tailColor: string,
    tailTipColor: string,
    outlineColor: string | null,
    tipSquash: number,
    tabbyColor: string | null,
    rootColor: string | null = null,
    calicoBands: { dark: string; orange: string } | null = null,
  ): void {
    const smooth01 = (e0: number, e1: number, x: number): number => {
      const tt = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return tt * tt * (3 - 2 * tt);
    };
    const steps = 20;
    const upperPts: Vec2[] = [];
    const lowerPts: Vec2[] = [];
    const centers: Vec2[] = [];
    const normals: Vec2[] = [];
    const radii: number[] = [];

    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const m = 1 - u;
      const bx = m * m * m * startX + 3 * m * m * u * cp1X + 3 * m * u * u * cp2X + u * u * u * endX;
      const by = m * m * m * startY + 3 * m * m * u * cp1Y + 3 * m * u * u * cp2Y + u * u * u * endY;
      const tx = 3 * m * m * (cp1X - startX) + 6 * m * u * (cp2X - cp1X) + 3 * u * u * (endX - cp2X);
      const ty = 3 * m * m * (cp1Y - startY) + 6 * m * u * (cp2Y - cp1Y) + 3 * u * u * (endY - cp2Y);
      const len = Math.max(1e-3, Math.hypot(tx, ty));
      const nx = -ty / len;
      const ny = tx / len;

      const swell = smooth01(0.0, 0.58, u);
      const tipRound = 1.0 - 0.14 * smooth01(0.78, 1.0, u);
      const wave = 1.0 + 0.03 * Math.sin(u * Math.PI * 6.0) * smooth01(0.25, 0.55, u);
      const rad = (8.0 + (16.4 - 8.0) * swell) * tipRound * wave * (1 + (u > 0.72 ? tipSquash * 0.12 : 0));

      centers.push({ x: bx, y: by });
      normals.push({ x: nx, y: ny });
      radii.push(rad);
      upperPts.push({ x: bx + nx * rad, y: by + ny * rad });
      lowerPts.push({ x: bx - nx * rad, y: by - ny * rad });
    }

    const lastC = centers[steps];
    const prevC = centers[steps - 1];
    const tipAng = Math.atan2(lastC.y - prevC.y, lastC.x - prevC.x);
    const tipRad = radii[steps];

    const tracePlumePath = () => {
      ctx.beginPath();
      ctx.moveTo(upperPts[0].x, upperPts[0].y);
      for (let i = 1; i <= steps; i++) {
        ctx.lineTo(upperPts[i].x, upperPts[i].y);
      }
      const capSteps = 8;
      for (let k = 1; k < capSteps; k++) {
        const a = tipAng + Math.PI * 0.5 - (k / capSteps) * Math.PI;
        ctx.lineTo(lastC.x + Math.cos(a) * tipRad * 1.06, lastC.y + Math.sin(a) * tipRad * 1.06);
      }
      for (let i = steps; i >= 0; i--) {
        ctx.lineTo(lowerPts[i].x, lowerPts[i].y);
      }
      ctx.closePath();
    };

    const tailGrad = ctx.createLinearGradient(startX, startY, endX, endY);
    if (calicoBands) {
      tailGrad.addColorStop(0.0, calicoBands.dark);
      tailGrad.addColorStop(0.18, calicoBands.dark);
      tailGrad.addColorStop(0.22, calicoBands.orange);
      tailGrad.addColorStop(0.50, calicoBands.orange);
      tailGrad.addColorStop(0.54, calicoBands.dark);
      tailGrad.addColorStop(1.0, calicoBands.dark);
    } else if (tabbyColor) {
      tailGrad.addColorStop(0.0, tailColor);
      tailGrad.addColorStop(0.86, tailColor);
      tailGrad.addColorStop(0.91, tabbyColor);
      tailGrad.addColorStop(1.0, tabbyColor);
    } else if (rootColor) {
      if (tailColor.toLowerCase() === tailTipColor.toLowerCase()) {
        tailGrad.addColorStop(0.0, rootColor);
        tailGrad.addColorStop(0.36, tailColor);
        tailGrad.addColorStop(1.0, tailTipColor);
      } else {
        tailGrad.addColorStop(0.0, tailColor);
        tailGrad.addColorStop(0.18, tailColor);
        tailGrad.addColorStop(0.86, tailTipColor);
        tailGrad.addColorStop(1.0, tailTipColor);
      }
    } else if (tailColor.toLowerCase() !== tailTipColor.toLowerCase()) {
      tailGrad.addColorStop(0.0, tailColor);
      tailGrad.addColorStop(0.72, tailColor);
      tailGrad.addColorStop(0.88, tailTipColor);
      tailGrad.addColorStop(1.0, tailTipColor);
    } else {
      tailGrad.addColorStop(0.0, tailColor);
      tailGrad.addColorStop(1.0, tailColor);
    }

    tracePlumePath();
    ctx.fillStyle = tailGrad;
    ctx.fill();

    ctx.save();
    ctx.clip();
    if (outlineColor) {
      ctx.strokeStyle = 'rgba(248, 242, 234, 0.24)';
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      for (let i = 1; i <= steps; i++) {
        const px = centers[i].x - normals[i].x * radii[i] * 0.42;
        const py = centers[i].y - normals[i].y * radii[i] * 0.42;
        if (i === 1) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    if (tabbyColor) {
      ctx.strokeStyle = tabbyColor;
      ctx.lineWidth = 3.4;
      for (const idx of [5, 9, 13, 16]) {
        const c = centers[idx];
        const n = normals[idx];
        const rr = radii[idx] * 0.96;
        ctx.beginPath();
        ctx.moveTo(c.x - n.x * rr, c.y - n.y * rr);
        ctx.lineTo(c.x + n.x * rr, c.y + n.y * rr);
        ctx.stroke();
      }
    }
    ctx.restore();

    if (outlineColor) {
      tracePlumePath();
      ctx.strokeStyle = outlineColor;
      ctx.lineWidth = 1.9;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }

  private traceYuumiBodyPath2D(
    ctx: CanvasRenderingContext2D,
    leftPts: Vec2[],
    rightPts: Vec2[],
    crownPt: Vec2,
    basePt: Vec2,
    hcx: number,
    hcy: number,
    purrShift: number,
    neckSp: Vec2,
    hwScale: number,
    chubby: number,
    jawSq: number,
    isOval: boolean,
  ): void {
    const crownCos = Math.cos(this.headTilt);
    const crownSin = Math.sin(this.headTilt);
    const shoulderInset = 14 * (1 - jawSq * 0.35);
    const shoulderLift = 6 * (1 - jawSq * 0.3) + (isOval ? 3 : 0);
    const crownArch = -2 + jawSq * 1.4 - (isOval ? 4 : 0);

    const hPt = (lx: number, ly: number): Vec2 => ({
      x: hcx + lx * crownCos - ly * crownSin,
      y: hcy + lx * crownSin + ly * crownCos,
    });
    const nAng = this.headTilt * 0.22;
    const nCos = Math.cos(nAng);
    const nSin = Math.sin(nAng);
    const jAng = this.headTilt * 0.58;
    const jCos = Math.cos(jAng);
    const jSin = Math.sin(jAng);
    const nx0 = neckSp.x + purrShift;
    const ny0 = neckSp.y;
    const nPt = (lx: number, ly: number): Vec2 => ({
      x: nx0 + lx * nCos - ly * nSin,
      y: ny0 + lx * nSin + ly * nCos,
    });
    const jPt = (lx: number, ly: number): Vec2 => ({
      x: nx0 + lx * jCos - ly * jSin,
      y: ny0 + lx * jSin + ly * jCos,
    });
    const nw = 0.5 * chubby + 0.5 * hwScale;

    ctx.beginPath();
    ctx.moveTo(
      leftPts[0].x + shoulderInset * crownCos + shoulderLift * crownSin,
      leftPts[0].y + shoulderInset * crownSin - shoulderLift * crownCos,
    );
    ctx.quadraticCurveTo(
      crownPt.x,
      crownPt.y + crownArch,
      rightPts[0].x - shoulderInset * crownCos + shoulderLift * crownSin,
      rightPts[0].y - shoulderInset * crownSin - shoulderLift * crownCos,
    );
    ctx.lineTo(rightPts[0].x, rightPts[0].y);
    ctx.quadraticCurveTo(
      rightPts[0].x,
      rightPts[0].y,
      (rightPts[0].x + rightPts[1].x) * 0.5,
      (rightPts[0].y + rightPts[1].y) * 0.5,
    );
    ctx.lineTo(rightPts[1].x, rightPts[1].y);

    const rC1Cp = hPt(64 * hwScale, -1);
    const rC1Tip = hPt(70 * hwScale, 5.5);
    const rC1ValCp = hPt(66 * hwScale, 9.0);
    const rC1Val = hPt(61 * hwScale, 11.0);
    const rC2Cp = hPt(68 * hwScale, 13.8);
    const rC2Tip = hPt(67 * hwScale, 17.5);
    const rNeckInCp = hPt(59 * hwScale, 21.5);
    const rNeckJn = jPt(53 * nw, -6.5);
    const rNF1OutCp = nPt(57.5 * nw, 1.5);
    const rNF1Tip = nPt(69 * nw, 6.2);
    const rNF1ValCp = nPt(63.5 * nw, 9.6);
    const rNF1Val = nPt(58.5 * nw, 11.8);
    const rNF2OutCp = nPt(65.0 * nw, 14.0);
    const rNF2Tip = nPt(64.5 * nw, 17.2);
    const rNF2InCp = nPt(58.5 * nw, 20.8);
    const rTorsoJoin = {
      x: (rightPts[4].x + rightPts[5].x) * 0.5,
      y: (rightPts[4].y + rightPts[5].y) * 0.5,
    };

    ctx.quadraticCurveTo(rC1Cp.x, rC1Cp.y, rC1Tip.x, rC1Tip.y);
    ctx.quadraticCurveTo(rC1ValCp.x, rC1ValCp.y, rC1Val.x, rC1Val.y);
    ctx.quadraticCurveTo(rC2Cp.x, rC2Cp.y, rC2Tip.x, rC2Tip.y);
    ctx.quadraticCurveTo(rNeckInCp.x, rNeckInCp.y, rNeckJn.x, rNeckJn.y);
    ctx.quadraticCurveTo(rNF1OutCp.x, rNF1OutCp.y, rNF1Tip.x, rNF1Tip.y);
    ctx.quadraticCurveTo(rNF1ValCp.x, rNF1ValCp.y, rNF1Val.x, rNF1Val.y);
    ctx.quadraticCurveTo(rNF2OutCp.x, rNF2OutCp.y, rNF2Tip.x, rNF2Tip.y);
    ctx.quadraticCurveTo(rNF2InCp.x, rNF2InCp.y, rTorsoJoin.x, rTorsoJoin.y);

    for (let i = 5; i < rightPts.length - 1; i++) {
      const p0 = rightPts[i];
      const p1 = rightPts[i + 1];
      ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
    }
    ctx.lineTo(rightPts[rightPts.length - 1].x, rightPts[rightPts.length - 1].y);

    ctx.quadraticCurveTo(
      basePt.x + purrShift,
      basePt.y + 6,
      leftPts[leftPts.length - 1].x,
      leftPts[leftPts.length - 1].y,
    );

    for (let i = leftPts.length - 1; i >= 5; i--) {
      const p0 = leftPts[i];
      const p1 = leftPts[i - 1];
      ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
    }

    const lNF2InCp = nPt(-58.5 * nw, 20.8);
    const lNF2Tip = nPt(-64.5 * nw, 17.2);
    const lNF2OutCp = nPt(-65.0 * nw, 14.0);
    const lNF1Val = nPt(-58.5 * nw, 11.8);
    const lNF1ValCp = nPt(-63.5 * nw, 9.6);
    const lNF1Tip = nPt(-69 * nw, 6.2);
    const lNF1OutCp = nPt(-57.5 * nw, 1.5);
    const lNeckJn = jPt(-53 * nw, -6.5);
    const lNeckInCp = hPt(-59 * hwScale, 21.5);
    const lC2Tip = hPt(-67 * hwScale, 17.5);
    const lC2Cp = hPt(-68 * hwScale, 13.8);
    const lC1Val = hPt(-61 * hwScale, 11.0);
    const lC1ValCp = hPt(-66 * hwScale, 9.0);
    const lC1Tip = hPt(-70 * hwScale, 5.5);
    const lC1Cp = hPt(-64 * hwScale, -1);

    ctx.quadraticCurveTo(lNF2InCp.x, lNF2InCp.y, lNF2Tip.x, lNF2Tip.y);
    ctx.quadraticCurveTo(lNF2OutCp.x, lNF2OutCp.y, lNF1Val.x, lNF1Val.y);
    ctx.quadraticCurveTo(lNF1ValCp.x, lNF1ValCp.y, lNF1Tip.x, lNF1Tip.y);
    ctx.quadraticCurveTo(lNF1OutCp.x, lNF1OutCp.y, lNeckJn.x, lNeckJn.y);
    ctx.quadraticCurveTo(lNeckInCp.x, lNeckInCp.y, lC2Tip.x, lC2Tip.y);
    ctx.quadraticCurveTo(lC2Cp.x, lC2Cp.y, lC1Val.x, lC1Val.y);
    ctx.quadraticCurveTo(lC1ValCp.x, lC1ValCp.y, lC1Tip.x, lC1Tip.y);
    ctx.quadraticCurveTo(lC1Cp.x, lC1Cp.y, leftPts[1].x, leftPts[1].y);

    ctx.quadraticCurveTo(
      leftPts[1].x,
      leftPts[1].y,
      (leftPts[1].x + leftPts[0].x) * 0.5,
      (leftPts[1].y + leftPts[0].y) * 0.5,
    );
    ctx.lineTo(leftPts[0].x, leftPts[0].y);
    ctx.closePath();
  }

  private drawYuumiChinShadow2D(
    ctx: CanvasRenderingContext2D,
    hcx: number,
    hcy: number,
    hwScale: number,
    isDark: boolean,
  ): void {
    ctx.save();
    ctx.translate(hcx, hcy);
    ctx.rotate(this.headTilt);
    const chinTurnX = Math.max(-7, Math.min(7, this.faceTurnX * 0.42));
    ctx.beginPath();
    ctx.moveTo(chinTurnX - 42 * hwScale, 28.5);
    ctx.quadraticCurveTo(chinTurnX, 42.5, chinTurnX + 42 * hwScale, 28.5);
    ctx.quadraticCurveTo(chinTurnX, 36.8, chinTurnX - 42 * hwScale, 28.5);
    ctx.closePath();
    ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(168, 154, 140, 0.22)';
    ctx.fill();
    ctx.restore();
  }

  private evalYuumiEyelinerNormY(ox: number): { y: number; slope: number } {
    if (ox <= 0.92) {
      return {
        y: 0.78 + 0.18 * ox - 0.68 * ox * ox,
        slope: 0.18 - 1.36 * ox,
      };
    }
    const wt = Math.max(0, Math.min(1, (ox - 0.92) / 0.38));
    const wt2 = wt * wt;
    const wt3 = wt2 * wt;
    const y =
      (2.0 * wt3 - 3.0 * wt2 + 1.0) * 0.3701 +
      (wt3 - 2.0 * wt2 + wt) * -0.4071 +
      (-2.0 * wt3 + 3.0 * wt2) * 0.25 +
      (wt3 - wt2) * 0.05;
    const dyDwt =
      (6.0 * wt2 - 6.0 * wt) * 0.3701 +
      (3.0 * wt2 - 4.0 * wt + 1.0) * -0.4071 +
      (-6.0 * wt2 + 6.0 * wt) * 0.25 +
      (3.0 * wt2 - 2.0 * wt) * 0.05;
    return { y, slope: dyDwt / 0.38 };
  }

  private applyYuumiEyelinerClip2D(
    ctx: CanvasRenderingContext2D,
    rx: number,
    openRy: number,
    side: -1 | 1,
  ): void {
    const samples = 22;
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const ox = -1.06 + (i / samples) * 2.12;
      const arch = 0.78 + 0.18 * ox - 0.68 * ox * ox;
      const px = side * ox * rx;
      const py = -arch * openRy;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.lineTo(side * 1.06 * rx, openRy + 5);
    ctx.lineTo(side * -1.06 * rx, openRy + 5);
    ctx.closePath();
    ctx.clip();
  }

  private strokeYuumiEyeliner2D(
    ctx: CanvasRenderingContext2D,
    rx: number,
    openRy: number,
    side: -1 | 1,
    lashCol: string,
  ): void {
    const smooth01 = (e0: number, e1: number, x: number): number => {
      const tt = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return tt * tt * (3 - 2 * tt);
    };
    const steps = 28;
    const topPts: Vec2[] = [];
    const botPts: Vec2[] = [];

    for (let i = 0; i <= steps; i++) {
      const ox = -1.0 + (i / steps) * 2.3;
      const wt = Math.max(0, Math.min(1, (ox - 0.92) / 0.38));
      const { y: curveY, slope } = this.evalYuumiEyelinerNormY(ox);
      const centerY = curveY + 0.025 * (1.0 - 0.65 * wt);
      const halfW =
        ox <= 0.92
          ? 0.028 + (0.088 - 0.028) * smooth01(-1.0, 0.45, ox)
          : 0.088 + (0.012 - 0.088) * Math.pow(wt, 0.85);

      const cx = side * ox * rx;
      const cy = -centerY * openRy;
      const dtx = side * rx;
      const dty = -slope * openRy;
      const tLen = Math.max(1e-3, Math.hypot(dtx, dty));
      let nx = -dty / tLen;
      let ny = dtx / tLen;
      if (ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      const thickPx = halfW * openRy;
      topPts.push({ x: cx + nx * thickPx, y: cy + ny * thickPx });
      botPts.push({ x: cx - nx * thickPx, y: cy - ny * thickPx });
    }

    ctx.save();
    ctx.fillStyle = lashCol;
    ctx.beginPath();
    ctx.moveTo(topPts[0].x, topPts[0].y);
    for (let i = 1; i <= steps; i++) ctx.lineTo(topPts[i].x, topPts[i].y);
    for (let i = steps; i >= 0; i--) ctx.lineTo(botPts[i].x, botPts[i].y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawCatBody(ctx: CanvasRenderingContext2D, breath: number, purrShift: number): void {
    if (this.customSkin) {
      this.drawCustomCatBody(ctx, this.customSkin, breath, purrShift);
      return;
    }
    const isRagdoll = this.catBreed === 'ragdoll';
    const catBlack = '#141314';
    const inkOutline = '#5d5148';

    // Evaluate measured left & right silhouette points deformed by flexible cat spine + unified head tilt!
    const leftPts: Vec2[] = [];
    const rightPts: Vec2[] = [];
    const scruffSlim = Math.min(1, this.scruffAmount) * 0.14;
    const bellySwell = 1 + this.sleepAmount * 0.085 - scruffSlim;
    const headCenter = this.spinePoint(0.24, breath);
    const hcx = headCenter.x + purrShift;
    const hcy = headCenter.y;

    for (const slice of BODY_SLICES) {
      const sp = this.spinePoint(slice.t, breath);
      let mult = slice.t > 0.45 ? bellySwell : 1;
      if (isRagdoll) {
        const yuumiHw = 1.01;
        if (slice.t <= 0.14) mult = yuumiHw * 0.98;
        else if (slice.t <= 0.24) mult = yuumiHw * 1.03;
        else if (slice.t <= 0.33) mult = yuumiHw * 1.08;
        else if (slice.t <= 0.40) mult = yuumiHw * 1.02;
        else if (slice.t <= 0.50) mult *= 1.05;
      }
      const hw = slice.hw * mult;

      if (slice.t <= 0.38) {
        const tiltW = slice.t <= 0.30 ? 1.0 : (0.42 - slice.t) / 0.12;
        const ang = this.headTilt * tiltW;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const relY = sp.y - hcy;
        const lx0 = sp.x + purrShift - hw - hcx;
        const rx0 = sp.x + purrShift + hw - hcx;
        leftPts.push({
          x: hcx + lx0 * cosA - relY * sinA,
          y: hcy + lx0 * sinA + relY * cosA,
        });
        rightPts.push({
          x: hcx + rx0 * cosA - relY * sinA,
          y: hcy + rx0 * sinA + relY * cosA,
        });
      } else {
        leftPts.push({ x: sp.x + purrShift - hw, y: sp.y });
        rightPts.push({ x: sp.x + purrShift + hw, y: sp.y });
      }
    }

    const crownRelY = this.spinePoint(0.11, breath).y - hcy;
    const crownPt = {
      x: hcx - crownRelY * Math.sin(this.headTilt),
      y: hcy + crownRelY * Math.cos(this.headTilt),
    };
    const basePt = this.spinePoint(1.0, breath);

    ctx.save();
    if (isRagdoll && !this.chromaKeyBg && !this.isMacDesktop) {
      ctx.shadowColor = 'rgba(26, 30, 40, 0.24)';
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 2;
    }

    // 1) Cute rounded grounded hind paws always rendered in seated posture (dangle softly when scruffed!)
    ctx.fillStyle = isRagdoll ? '#f6f0e8' : catBlack;
    ctx.strokeStyle = inkOutline;
    ctx.lineWidth = 1.9;
    const scruffFootDrop = Math.min(1, this.scruffAmount) * 12.0;
    const scruffFootSway = Math.min(1, this.scruffAmount) * this.scruffSwing * 14;
    const scruffFootRot = Math.min(1, this.scruffAmount) * this.scruffSwing * 0.24;
    const scruffFootScaleX = 1 - Math.min(1, this.scruffAmount) * 0.14;
    const scruffFootScaleY = 1 + Math.min(1, this.scruffAmount) * 0.24;
    for (const [fx, fy, rx, ry] of [
      [basePt.x - 42 + scruffFootSway, basePt.y - 3 + scruffFootDrop, 15.5 * scruffFootScaleX, 11.8 * scruffFootScaleY],
      [basePt.x + 34 + scruffFootSway, basePt.y - 1 + scruffFootDrop, 15.5 * scruffFootScaleX, 11.8 * scruffFootScaleY],
    ]) {
      ctx.beginPath();
      ctx.ellipse(fx, fy, rx, ry, scruffFootRot, 0, Math.PI * 2);
      ctx.fill();
      if (isRagdoll) {
        ctx.save();
        if (!this.isMacDesktop) {
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
          ctx.shadowOffsetY = 0;
        }
        ctx.translate(fx, fy);
        ctx.rotate(scruffFootRot);
        ctx.strokeStyle = '#a39285';
        ctx.lineWidth = 1.55;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-4.2, 0.5);
        ctx.quadraticCurveTo(-5.0, 5.2, -3.6, 8.8);
        ctx.moveTo(3.8, 0.5);
        ctx.quadraticCurveTo(4.6, 5.2, 3.2, 8.8);
        ctx.stroke();
        ctx.restore();
      }
    }

    const nowEar = performance.now();
    const earAct = this.idleAct;
    const earActU = earAct && earAct.kind === 'ear' ? Math.max(0, Math.min(1, (nowEar - earAct.t0) / earAct.dur)) : 0;
    const lFlick = earAct && earAct.kind === 'ear' && earAct.side === -1 ? Math.sin(earActU * Math.PI * 3) * 0.24 * (1 - earActU) : 0;
    const rFlick = earAct && earAct.kind === 'ear' && earAct.side === 1 ? Math.sin(earActU * Math.PI * 3) * 0.24 * (1 - earActU) : 0;
    const lTwitch = Math.sin(this.earTwitchLeft * Math.PI) * 0.12 + lFlick + this.groomEarPressLeft * 0.44;
    const rTwitch = Math.sin(this.earTwitchRight * Math.PI) * 0.12 + rFlick + this.groomEarPressRight * 0.44;
    const earPerk = this.earPerkSpring.x;
    const airplaneDrop = Math.max(0, -earPerk) * 11;
    const airplaneSpread = Math.max(0, -earPerk) * 6;

    // 2) Build exact smooth spline through measured silhouette slices (unified cheek+neck fluff on Ragdoll!)
    const neckSpBody = this.spinePoint(0.40, breath);
    const traceBodyPath = () => {
      if (isRagdoll) {
        this.traceYuumiBodyPath2D(
          ctx,
          leftPts,
          rightPts,
          crownPt,
          basePt,
          hcx,
          hcy,
          purrShift,
          neckSpBody,
          1.01,
          1.0,
          0,
          false,
        );
        return;
      }
      ctx.beginPath();
      const crownCos = Math.cos(this.headTilt);
      const crownSin = Math.sin(this.headTilt);
      ctx.moveTo(leftPts[0].x + 14 * crownCos + 6 * crownSin, leftPts[0].y + 14 * crownSin - 6 * crownCos);
      ctx.quadraticCurveTo(crownPt.x, crownPt.y - 2, rightPts[0].x - 14 * crownCos + 6 * crownSin, rightPts[0].y - 14 * crownSin - 6 * crownCos);

      ctx.lineTo(rightPts[0].x, rightPts[0].y);
      for (let i = 0; i < rightPts.length - 1; i++) {
        const p0 = rightPts[i];
        const p1 = rightPts[i + 1];
        const mx = (p0.x + p1.x) * 0.5;
        const my = (p0.y + p1.y) * 0.5;
        ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
      }
      const lastR = rightPts[rightPts.length - 1];
      ctx.lineTo(lastR.x, lastR.y);

      const lastL = leftPts[leftPts.length - 1];
      ctx.quadraticCurveTo(basePt.x + purrShift, basePt.y + 6, lastL.x, lastL.y);

      for (let i = leftPts.length - 1; i > 0; i--) {
        const p0 = leftPts[i];
        const p1 = leftPts[i - 1];
        const mx = (p0.x + p1.x) * 0.5;
        const my = (p0.y + p1.y) * 0.5;
        ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
      }
      ctx.lineTo(leftPts[0].x, leftPts[0].y);
      ctx.closePath();
    };

    traceBodyPath();
    if (isRagdoll) {
      const furGrad = ctx.createLinearGradient(hcx, hcy - 40, basePt.x, basePt.y);
      furGrad.addColorStop(0.0, '#f8f3ec');
      furGrad.addColorStop(0.65, '#f5efe6');
      furGrad.addColorStop(1.0, '#f2eae0');
      ctx.fillStyle = furGrad;
      ctx.fill();

      ctx.save();
      if (!this.isMacDesktop) {
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowOffsetY = 0;
      }
      ctx.clip();

      ctx.save();
      ctx.translate(hcx, hcy);
      ctx.rotate(this.headTilt);

      const maskShift = this.faceTurnX * 0.72;
      ctx.fillStyle = '#9a897d';
      ctx.beginPath();
      ctx.moveTo(maskShift - 44, -14);
      ctx.bezierCurveTo(maskShift - 40, -30, maskShift - 18, -32, maskShift, -32);
      ctx.bezierCurveTo(maskShift + 18, -32, maskShift + 40, -30, maskShift + 44, -14);
      ctx.bezierCurveTo(maskShift + 52, 0, maskShift + 46, 15, maskShift + 30, 16);
      ctx.quadraticCurveTo(maskShift + 17, 16, maskShift + 12, 3);
      ctx.quadraticCurveTo(maskShift + 7, -11, maskShift, -11);
      ctx.quadraticCurveTo(maskShift - 7, -11, maskShift - 12, 3);
      ctx.quadraticCurveTo(maskShift - 17, 16, maskShift - 30, 16);
      ctx.bezierCurveTo(maskShift - 46, 15, maskShift - 52, 0, maskShift - 44, -14);
      ctx.closePath();
      ctx.fill();

      ctx.restore();
      ctx.restore();

      this.drawYuumiChinShadow2D(ctx, hcx, hcy, 1.01, false);
    } else {
      ctx.fillStyle = catBlack;
      ctx.fill();
    }

    ctx.save();
    ctx.translate(hcx, hcy);
    ctx.rotate(this.headTilt);

    const drawOneEar = (sideSign: -1 | 1, twitch: number) => {
      ctx.save();
      ctx.translate(sideSign * (33 + airplaneSpread) + this.faceTurnX * 0.18, -28 + airplaneDrop);
      ctx.rotate(sideSign * (0.08 - earPerk + twitch));
      if (isRagdoll) {
        const ragEarGrad = ctx.createLinearGradient(sideSign * 4, -26, sideSign * -6, 16.5);
        ragEarGrad.addColorStop(0.0, '#968579');
        ragEarGrad.addColorStop(0.58, '#968579');
        ragEarGrad.addColorStop(0.78, 'rgba(150, 133, 121, 0.50)');
        ragEarGrad.addColorStop(0.95, 'rgba(150, 133, 121, 0.0)');
        ctx.fillStyle = ragEarGrad;
        ctx.beginPath();
        ctx.moveTo(sideSign * 20, 20);
        ctx.bezierCurveTo(sideSign * 20, -9, sideSign * 13, -27, sideSign * 2.5, -26);
        ctx.bezierCurveTo(sideSign * -9, -23, sideSign * -17, -7, sideSign * -21, 10);
        ctx.closePath();
        ctx.fill();

        const innerGrad = ctx.createLinearGradient(sideSign * 1.5, -14, sideSign * -2, 10.5);
        innerGrad.addColorStop(0.0, '#f4c0c7');
        innerGrad.addColorStop(0.62, '#f4c0c7');
        innerGrad.addColorStop(0.84, 'rgba(244, 192, 199, 0.45)');
        innerGrad.addColorStop(1.0, 'rgba(244, 192, 199, 0.0)');
        ctx.fillStyle = innerGrad;
        ctx.beginPath();
        ctx.moveTo(sideSign * 11, 10.5);
        ctx.bezierCurveTo(sideSign * 10.5, -2.5, sideSign * 7, -14, sideSign * 1.5, -13);
        ctx.bezierCurveTo(sideSign * -4.5, -11.5, sideSign * -9, -1, sideSign * -10.5, 9);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillStyle = catBlack;
        ctx.beginPath();
        ctx.moveTo(sideSign * 19, 20);
        ctx.bezierCurveTo(sideSign * 19, -8, sideSign * 12, -23, sideSign * 3, -21);
        ctx.bezierCurveTo(sideSign * -8, -18, sideSign * -16, -6, sideSign * -21, 8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    };
    this.drawHeadphonesBack(ctx);
    drawOneEar(-1, lTwitch);
    drawOneEar(1, rTwitch);

    if (!this.isMacDesktop) {
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 0;
    }

    const wShift = this.faceTurnX * 0.72;

    // 4) Ragdoll rosy petting/chin/treat blush + adorable tiny pink nose & gentle kitten smile (morphs smoothly for yawn & groom lick!)
    const blushBoost = Math.max(this.squintAmount, this.chinAmount * 1.15, this.kneadAmount * 0.85, this.treatBlissAmt * 1.25);
    if (isRagdoll) {
      if (blushBoost > 0.12) {
        ctx.fillStyle = `rgba(244, 146, 166, ${(0.44 * Math.min(1.25, blushBoost)).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(wShift - 30, 13, 8.5, 4.6, -0.08, 0, Math.PI * 2);
        ctx.ellipse(wShift + 30, 13, 8.5, 4.6, 0.08, 0, Math.PI * 2);
        ctx.fill();
      }

      // Cute rosy-pink Ragdoll nose centered neatly inside the snow-white inverted-V blaze (scrunches up gently on Boop, Yawn, Yowl & Treat sniff!)
      const mouthOpen = Math.max(this.yawnAmount, this.tailYowlAmount);
      const treatSniffY =
        this.treatPhase === 'approach'
          ? Math.sin(this.treatSniffPhase) * 1.1
          : this.treatPhase === 'licking'
            ? Math.sin(this.treatLickPhase) * 0.8
            : 0;
      const noseWiggleY = -1.4 * this.boopCrossEye - 1.3 * Math.max(this.yawnAmount, this.tailYowlAmount * 0.85) + treatSniffY;
      ctx.fillStyle = '#ec6e80';
      ctx.beginPath();
      ctx.moveTo(wShift - 4.4, 11.2 + noseWiggleY);
      ctx.quadraticCurveTo(wShift, 10.0 + noseWiggleY, wShift + 4.4, 11.2 + noseWiggleY);
      ctx.quadraticCurveTo(wShift + 3.4, 15.6 + noseWiggleY, wShift, 16.2 + noseWiggleY);
      ctx.quadraticCurveTo(wShift - 3.4, 15.6 + noseWiggleY, wShift - 4.4, 11.2 + noseWiggleY);
      ctx.closePath();
      ctx.fill();

      if (mouthOpen < 0.12) {
        ctx.save();
        ctx.globalAlpha = 1 - mouthOpen / 0.12;
        ctx.strokeStyle = '#2b272a';
        ctx.lineWidth = 1.95;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(wShift - 6.2, 18.2);
        ctx.quadraticCurveTo(wShift - 3.1, 21.8, wShift, 17.8);
        ctx.quadraticCurveTo(wShift + 3.1, 21.8, wShift + 6.2, 18.2);
        ctx.stroke();
        ctx.restore();
      }
    } else if (this.chinAmount > 0.2 || this.privacyClose > 0.22 || this.treatBlissAmt > 0.16) {
      // Subtle cozy/shy warm cheek glow on Black Cat during chin scratch, treat bliss, or privacy paw-cover!
      const blushAmt = Math.max(this.chinAmount, this.privacyClose * 0.95, this.treatBlissAmt * 1.25);
      const blushY = this.privacyClose > 0.22 ? 17.5 : 14;
      ctx.fillStyle = `rgba(255, 168, 186, ${(0.34 * blushAmt).toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(wShift - 30, blushY, 7.8, 4.2, -0.08, 0, Math.PI * 2);
      ctx.ellipse(wShift + 30, blushY, 7.8, 4.2, 0.08, 0, Math.PI * 2);
      ctx.fill();
    }
    this.drawYawnOrLickMouth(ctx, wShift, isRagdoll ? '#473c34' : '#582937');

    // 5) Delicate wispy cheek whiskers adapting to 2.5D head turn
    ctx.strokeStyle = isRagdoll ? '#2e2a2c' : 'rgba(205, 208, 214, 0.54)';
    ctx.lineWidth = isRagdoll ? 1.85 : 1.05;
    ctx.lineCap = 'round';
    const leftLen = Math.max(8, (isRagdoll ? 13 : 12) - this.faceTurnX * 0.55);
    const rightLen = Math.max(8, (isRagdoll ? 13 : 12) + this.faceTurnX * 0.55);
    const whiskerCount = isRagdoll ? 2 : 3;
    for (let i = 0; i < whiskerCount; i++) {
      const wy = isRagdoll ? 16.5 + i * 6.2 : 16 + i * 5.0;
      const slant = isRagdoll ? (i === 0 ? -1.4 : 2.2) : 2.0 + i * 1.1;
      const wxOff = isRagdoll ? 36 : 34;
      ctx.beginPath();
      ctx.moveTo(-wxOff + wShift, wy);
      ctx.lineTo(-wxOff + wShift - leftLen, wy + slant);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(wxOff + wShift, wy);
      ctx.lineTo(wxOff + wShift + rightLen, wy + slant);
      ctx.stroke();
    }

    // 6) Expressive eyes (lemon-chartreuse for Black Cat / luminous sapphire-blue for Ragdoll!)
    this.drawEyes(ctx, wShift, -1);
    this.drawHeadphonesFront(ctx);

    ctx.restore(); // end head

    ctx.restore();
  }

  private getHeadphoneLedColors(): { ring: string; glow: string; mic: string } {
    const rgbMix = 0.5 + 0.5 * Math.sin(this.elapsed * 2.3 + this.typingEnergy * 2.0);
    const pulse = 0.88 + 0.12 * Math.sin(this.elapsed * 5.2) + this.typingEnergy * 0.14;
    const t = rgbMix * 0.58;
    const r = Math.min(255, Math.round((212 * (1 - t) + 61 * t) * pulse));
    const g = Math.min(255, Math.round((245 * (1 - t) + 242 * t) * pulse));
    const b = Math.min(255, Math.round((61 * (1 - t) + 232 * t) * pulse));
    return {
      ring: `rgb(${r}, ${g}, ${b})`,
      glow: `rgba(${r}, ${g}, ${b}, 0.58)`,
      mic: `rgba(82, 247, 212, ${(0.82 + 0.18 * Math.sin(this.elapsed * 3.8)).toFixed(2)})`,
    };
  }

  /** Pass 1 (behind ears): sleek arched padded gaming headband + titanium sliders! */
  private drawHeadphonesBack(ctx: CanvasRenderingContext2D): void {
    const hs = Math.max(0, Math.min(1.18, this.headsetSpring.x));
    if (hs <= 0.015) return;

    const settled = Math.min(1, hs);
    const dropY = -(1 - settled) * 38;
    const sc = 0.86 + 0.14 * settled + Math.max(0, hs - 1) * 0.12;

    ctx.save();
    ctx.globalAlpha = Math.min(1, settled * 1.45);
    ctx.translate(0, dropY);
    ctx.scale(sc, sc);
    if (!this.isMacDesktop) {
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 0;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const traceArch = (inset = 0) => {
      ctx.beginPath();
      ctx.moveTo(-64 + inset * 0.7, 4);
      ctx.bezierCurveTo(-66 + inset * 0.7, -34 + inset, -34, -56 + inset, 0, -56 + inset);
      ctx.bezierCurveTo(34, -56 + inset, 66 - inset * 0.7, -34 + inset, 64 - inset * 0.7, 4);
    };

    // Subtle light specular outline so headband reads crisply even on pure Black Cat!
    traceArch(0);
    ctx.strokeStyle = '#6f7e99';
    ctx.lineWidth = 12.2;
    ctx.stroke();

    // Matte-charcoal outer headband shell
    traceArch(0);
    ctx.strokeStyle = '#242a36';
    ctx.lineWidth = 10.0;
    ctx.stroke();

    // Soft top satin highlight along crown
    ctx.beginPath();
    ctx.moveTo(-26, -54.2);
    ctx.quadraticCurveTo(0, -58.5, 26, -54.2);
    ctx.strokeStyle = 'rgba(216, 228, 248, 0.36)';
    ctx.lineWidth = 2.0;
    ctx.stroke();

    // Plush under-crown inner foam pad
    ctx.beginPath();
    ctx.moveTo(-28, -48.5);
    ctx.quadraticCurveTo(0, -52.5, 28, -48.5);
    ctx.strokeStyle = '#3b4454';
    ctx.lineWidth = 5.4;
    ctx.stroke();

    // Brushed-titanium lower side slider brackets
    for (const s of [-1, 1] as const) {
      ctx.beginPath();
      ctx.moveTo(s * 62.5, -14);
      ctx.lineTo(s * 64.0, 2);
      ctx.strokeStyle = '#a2afc4';
      ctx.lineWidth = 6.2;
      ctx.stroke();
    }

    ctx.restore();
  }

  /** Pass 2 (in front of cheeks): plush over-ear cups, glowing LED rings & curved boom mic! */
  private drawHeadphonesFront(ctx: CanvasRenderingContext2D): void {
    const hs = Math.max(0, Math.min(1.18, this.headsetSpring.x));
    if (hs <= 0.015) return;

    const settled = Math.min(1, hs);
    const dropY = -(1 - settled) * 38;
    const sc = 0.86 + 0.14 * settled + Math.max(0, hs - 1) * 0.12;
    const led = this.getHeadphoneLedColors();
    const turnShift = this.faceTurnX * 0.25;

    ctx.save();
    ctx.globalAlpha = Math.min(1, settled * 1.45);
    ctx.translate(0, dropY);
    ctx.scale(sc, sc);
    if (!this.isMacDesktop) {
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 0;
    }

    for (const s of [-1, 1] as const) {
      ctx.save();
      ctx.translate(s * 60 + turnShift * 0.5, 5);
      ctx.rotate(s * 0.09);

      // Inner plush memory-foam cheek cushion
      ctx.fillStyle = '#384050';
      ctx.strokeStyle = '#1b1f29';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.ellipse(-s * 3.5, 0, 10.5, 19.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Domed matte-charcoal outer earcup shell
      ctx.fillStyle = this.cachedLinearGradient('headphone:cup', -10, -18, 10, 18, [
        [0.0, '#363e4f'],
        [0.55, '#242934'],
        [1.0, '#191d26'],
      ]);
      ctx.strokeStyle = '#8fa0bd';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(s * 4.2, 0, 10.2, 18.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Reactive KuroCat-lime / electric-cyan gaming LED ring!
      ctx.save();
      if (!this.isMacDesktop) {
        ctx.shadowColor = led.glow;
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
      }
      ctx.strokeStyle = led.ring;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.ellipse(s * 6.0, 0, 5.4, 11.4, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = led.ring;
      ctx.beginPath();
      ctx.ellipse(s * 6.4, 0, 1.9, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.restore();
    }

    // Sleek curved flexible boom microphone from left earcup (-X) curving beside lower cheek
    const mx0 = -60 + turnShift * 0.5;
    const mxTip = -22 + this.faceTurnX * 0.55;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#5c6980';
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(mx0, 14);
    ctx.quadraticCurveTo(mx0 + 6, 29, mxTip, 23);
    ctx.stroke();

    ctx.strokeStyle = '#1f242f';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(mx0, 14);
    ctx.quadraticCurveTo(mx0 + 6, 29, mxTip, 23);
    ctx.stroke();

    // Metallic swivel joint on earcup
    ctx.fillStyle = '#a2afc4';
    ctx.beginPath();
    ctx.arc(mx0, 14, 3.0, 0, Math.PI * 2);
    ctx.fill();

    // Plush charcoal foam windscreen capsule + glowing mic-live indicator dot
    ctx.fillStyle = '#333b4a';
    ctx.strokeStyle = '#73829c';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(mxTip + 2.5, 22.4, 5.6, 3.8, -0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = led.mic;
    if (!this.isMacDesktop) {
      ctx.shadowColor = led.mic;
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
    }
    ctx.beginPath();
    ctx.arc(mxTip + 6.2, 21.5, 1.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  /** Expressive kitten yawn or angry "老吴~" feline "ω"-lipped yowl mouth (both with soft pink tongue & proper cat muzzle!). */
  private drawYawnOrLickMouth(ctx: CanvasRenderingContext2D, cx: number, rimColor: string): void {
    const mouthOpen = Math.max(this.yawnAmount, this.tailYowlAmount);
    if (mouthOpen > 0.04) {
      const y = Math.min(1, mouthOpen);
      const isYowl = this.tailYowlAmount > this.yawnAmount;
      ctx.save();
      if (isYowl) {
        // Expressive feline "ω" upper lip + tapered rounded lower jaw: wide open for "老", pursing into cute "O" for "吴~"
        const topY = 16.8;
        const w = (4.4 + y * 5.0) * this.tailYowlWidth;
        const h = 2.0 + y * 10.6;
        ctx.beginPath();
        ctx.moveTo(cx, topY + 1.3);
        ctx.quadraticCurveTo(cx + w * 0.52, topY - 0.9, cx + w, topY + 1.8);
        ctx.bezierCurveTo(cx + w * 1.06, topY + h * 0.56, cx + w * 0.68, topY + h, cx, topY + h);
        ctx.bezierCurveTo(cx - w * 0.68, topY + h, cx - w * 1.06, topY + h * 0.56, cx - w, topY + 1.8);
        ctx.quadraticCurveTo(cx - w * 0.52, topY - 0.9, cx, topY + 1.3);
        ctx.closePath();
        ctx.fillStyle = '#632234';
        ctx.fill();

        // Soft curved pink tongue nestled inside lower jaw
        ctx.save();
        ctx.clip();
        ctx.fillStyle = '#ff8fa8';
        ctx.beginPath();
        ctx.ellipse(cx, topY + h * 0.86, w * 0.72, h * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(165, 52, 82, 0.34)';
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(cx, topY + h * 0.58);
        ctx.lineTo(cx, topY + h * 0.95);
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = rimColor;
        ctx.lineWidth = 1.25;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
        return;
      }

      const topY = 17.2; // Strictly below nose bottom (y <= 14.3), drops downward as jaw opens!
      const w = 4.2 + y * 5.2;
      const h = 2.0 + y * 11.4;
      ctx.beginPath();
      ctx.moveTo(cx, topY + 1.4);
      ctx.quadraticCurveTo(cx + w * 0.52, topY - 1.1, cx + w, topY + 2.0);
      ctx.bezierCurveTo(cx + w * 1.12, topY + h * 0.58, cx + w * 0.72, topY + h, cx, topY + h);
      ctx.bezierCurveTo(cx - w * 0.72, topY + h, cx - w * 1.12, topY + h * 0.58, cx - w, topY + 2.0);
      ctx.quadraticCurveTo(cx - w * 0.52, topY - 1.1, cx, topY + 1.4);
      ctx.closePath();
      ctx.fillStyle = '#6d2c3e';
      ctx.fill();

      // Cute curved pastel-pink tongue nestled snugly inside lower jaw (yawn only)
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#ff9bb3';
      ctx.beginPath();
      ctx.ellipse(cx, topY + h * 0.88, w * 0.78, h * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(180, 62, 92, 0.35)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(cx, topY + h * 0.58);
      ctx.lineTo(cx, topY + h * 0.96);
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = rimColor;
      ctx.lineWidth = 1.3;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
      return;
    }

    const treatTongueLick = this.treatPhase === 'licking' ? 0.50 + 0.50 * Math.sin(this.treatLickPhase) : 0;
    const treatLipSweep =
      this.treatPhase === 'afterglow' ? Math.max(0, Math.sin(this.treatLickPhase)) * 0.72 : 0;
    const treatTongueAmt = Math.max(treatTongueLick * this.treatLickAmt, treatLipSweep);
    if (this.groomLickAmount > 0.08 || treatTongueAmt > 0.08) {
      const useTreat = treatTongueAmt >= this.groomLickAmount;
      const l = Math.min(1, useTreat ? treatTongueAmt : this.groomLickAmount);
      const sweepX = useTreat && this.treatPhase === 'afterglow' ? Math.sin(this.treatLickPhase * 0.5) * 4.2 : 0;
      ctx.save();
      ctx.fillStyle = '#ff9bb3';
      ctx.strokeStyle = '#6c2a3a';
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.ellipse(
        cx + sweepX,
        (useTreat ? 19.8 : 19.4) + l * (useTreat ? 4.2 : 2.6),
        (useTreat ? 4.4 : 3.6) * l + 1.1,
        (useTreat ? 5.2 : 4.2) * l + 1.0,
        sweepX * 0.04,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  /** Draws a crisp spinning Archimedean spiral inside the clipped 2D eye ellipse (蚊香眼 🌀). */
  private drawDizzySpiralEye(
    ctx: CanvasRenderingContext2D,
    rx: number,
    openRy: number,
    side: -1 | 1,
    strokeColor: string,
    dizzyAmt: number,
  ): void {
    const turns = 2.25;
    const maxTheta = turns * Math.PI * 2;
    const steps = 44;
    const maxR = 0.86;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, dizzyAmt));
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(1.85, Math.min(rx, openRy) * 0.165);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const theta = u * maxTheta;
      const angle = side * theta - side * this.dizzyPhase;
      const rad = u * maxR;
      const x = Math.cos(angle) * rad * rx;
      const y = Math.sin(angle) * rad * openRy;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    // Subtle orbiting glossy glint
    const gx = Math.cos(this.dizzyPhase * 0.45 * side) * rx * 0.34;
    const gy = Math.sin(this.dizzyPhase * 0.45 * side) * openRy * 0.34;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
    ctx.beginPath();
    ctx.arc(gx, gy, Math.max(1.5, Math.min(rx, openRy) * 0.14), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawEyes(ctx: CanvasRenderingContext2D, cx: number, eyeY: number): void {
    const isRagdoll = this.catBreed === 'ragdoll';
    const nowEye = performance.now();
    const slowBlinkVal =
      this.idleAct && this.idleAct.kind === 'slowBlink'
        ? 0.92 * Math.sin(Math.max(0, Math.min(1, (nowEye - this.idleAct.t0) / this.idleAct.dur)) * Math.PI)
        : 0;
    const blinkVal = Math.max(this.isBlinking ? 1 - Math.abs(this.blinkProgress - 1) : 0, slowBlinkVal);
    const yawnClose = Math.min(1, this.yawnAmount * 1.45);
    const stretchClose = Math.min(1, this.stretchAmount * 1.25);
    const groomClose = Math.min(0.85, this.groomAmount * 0.95);
    const closedness = Math.max(
      blinkVal,
      this.squintAmount * 0.85,
      this.privacyClose,
      this.sleepAmount,
      this.dozeLidClose,
      yawnClose,
      stretchClose,
      groomClose,
    );
    const curious = Math.min(1, this.curiousAmount);
    const scruff = Math.min(1, this.scruffAmount);
    const cross = this.crossAmount;

    // Exact measured eye spacing & size from original 0.3s & 10.6s!
    const eyeXs = isRagdoll ? [cx - 24.5, cx + 24.5] : [cx - 23.0, cx + 23.0];
    const rx = (isRagdoll ? 17.0 : 14.8 + this.typingHunch * 1.0) * (1 + curious * 0.06 + scruff * 0.09);
    const ry = (isRagdoll ? 17.4 : 13.4 - this.typingHunch * 0.5) * (1 + curious * 0.09 + scruff * 0.13);

    for (let idx = 0; idx < 2; idx++) {
      const ex = eyeXs[idx];
      ctx.save();
      ctx.translate(ex, eyeY);

      if (this.privacyClose > 0.45 || this.sleepAmount > 0.52) {
        ctx.strokeStyle = isRagdoll ? '#212533' : '#d4f044';
        ctx.lineWidth = 2.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-13.5, -0.5);
        ctx.quadraticCurveTo(0, 5.2, 13.5, -0.5);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Cozy squeezed-shut happy arcs during big yawn or satisfying stretch!
      const forceOpen = this.boopCrossEye > 0.05 || this.dizzyAmount > 0.05;
      if (!forceOpen && (yawnClose > 0.48 || stretchClose > 0.52)) {
        ctx.strokeStyle = isRagdoll ? '#212533' : '#d4f044';
        ctx.lineWidth = 3.0;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-12.5, 2.0);
        ctx.quadraticCurveTo(0, -5.2, 12.5, 2.0);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      // Extra blissful upturned happy smile arcs when getting chin scratches or enjoying a Churu treat!
      if (!forceOpen && (this.treatBlissAmt > 0.36 || (this.chinAmount > 0.36 && blinkVal < 0.3))) {
        ctx.strokeStyle = isRagdoll ? '#212533' : '#d4f044';
        ctx.lineWidth = 2.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-13.0, 2.6);
        ctx.quadraticCurveTo(0, -4.4, 13.0, 2.6);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (!forceOpen && (this.squintAmount > 0.38 || groomClose > 0.48) && blinkVal < 0.3) {
        if (isRagdoll) {
          // Sleek lazy drooping slits with a subtle crystal-blue underside shimmer!
          ctx.strokeStyle = 'rgba(174, 224, 255, 0.72)';
          ctx.lineWidth = 4.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-12.5, 0.2);
          ctx.quadraticCurveTo(0, 2.2, 12.5, 1.8);
          ctx.stroke();

          ctx.strokeStyle = '#212533';
          ctx.lineWidth = 2.7;
          ctx.beginPath();
          ctx.moveTo(-13.5, -0.5);
          ctx.quadraticCurveTo(0, 1.4, 13.5, 1.2);
          ctx.stroke();
        } else {
          // Exact sleek thin horizontal lazy-slanted lemon-chartreuse slits from user's reference photo (NO grey lid blob!)
          ctx.strokeStyle = '#d4f044';
          ctx.lineWidth = 2.9;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-13.5, -0.5);
          ctx.quadraticCurveTo(0, 1.4, 13.5, 1.2);
          ctx.stroke();
        }
        ctx.restore();
        continue;
      }

      const closednessEff = this.dizzyAmount > 0.05 ? 0 : closedness;
      const openRy = Math.max(1.2, ry * (1 - closednessEff));
      const curiousTilt = (idx === 0 ? -0.1 : 0.1) * (0.25 + this.typingHunch * 0.75) * (1 - scruff * 0.8);
      ctx.rotate(curiousTilt);

      const suspLid = Math.max(this.tailGlanceAmount * 0.45, this.treatImpatientAmt * 0.62);
      const hasGrumpyLid = this.dizzyAmount < 0.2 && (cross > 0.04 || suspLid > 0.04);
      const lidEff = Math.max(cross, suspLid);
      const innerDrop = -openRy + openRy * 0.90 * lidEff;
      const outerDrop = -openRy + openRy * 0.56 * lidEff;
      const leftDrop = idx === 0 ? outerDrop : innerDrop;
      const rightDrop = idx === 0 ? innerDrop : outerDrop;

      // Clip the eye cleanly below the slanted grumpy eyelid & Ragdoll sculpted upper eyeliner!
      const eyeSide: -1 | 1 = idx === 0 ? -1 : 1;
      const useRagdollEyeliner = isRagdoll && this.dizzyAmount < 0.5 && openRy > 2.6 && !hasGrumpyLid;
      ctx.save();
      if (useRagdollEyeliner) {
        this.applyYuumiEyelinerClip2D(ctx, rx, openRy, eyeSide);
      }
      if (hasGrumpyLid) {
        ctx.beginPath();
        ctx.moveTo(-rx - 4, leftDrop);
        ctx.lineTo(rx + 4, rightDrop);
        ctx.lineTo(rx + 4, openRy + 4);
        ctx.lineTo(-rx - 4, openRy + 4);
        ctx.closePath();
        ctx.clip();
      }

      ctx.beginPath();
      ctx.ellipse(0, 0, rx, openRy, 0, 0, Math.PI * 2);
      if (isRagdoll) {
        const irisGrad = ctx.createLinearGradient(0, -openRy, 0, openRy);
        irisGrad.addColorStop(0.0, '#3693f6');
        irisGrad.addColorStop(0.55, '#46a0fa');
        irisGrad.addColorStop(1.0, '#59b0ff');
        ctx.fillStyle = irisGrad;
        ctx.fill();
      } else {
        ctx.fillStyle = '#d4f044';
        ctx.fill();
      }

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, openRy, 0, 0, Math.PI * 2);
      ctx.clip();

      if (openRy > 3.2) {
        const normalAlpha = 1 - this.dizzyAmount;
        if (normalAlpha > 0.02) {
          ctx.save();
          if (normalAlpha < 0.99) ctx.globalAlpha *= normalAlpha;
          // Dilated huge round pupils when Curious/Scruffed, slightly tightened on Boop surprise, narrow slits when Cross!
          const boopShrink = 1 - this.boopCrossEye * 0.26;
          let pupilRx: number;
          let pupilRy: number;
          if (isRagdoll) {
            // Default cute large circular pupil (软萌圆瞳) on 朵朵
            const rP = (12.2 + curious * 1.2 + scruff * 1.0 + this.typingEnergy * 0.35) * (1 - cross * 0.16) * boopShrink;
            const maxR = Math.max(2.6, Math.min(rx - 1.2, openRy - 1.0));
            const rCircle = Math.min(maxR, rP);
            pupilRx = rCircle;
            pupilRy = rCircle;
          } else {
            pupilRx = Math.min(
              rx - 2.4,
              (6.2 + curious * 4.2 + scruff * 3.4 + this.typingEnergy * 0.8) * (1 - cross * 0.34) * boopShrink,
            );
            pupilRy = Math.min(
              openRy - 1.4,
              (8.8 + curious * 1.9 + scruff * 2.2) * (1 - cross * 0.08) * boopShrink,
            );
          }
          // Scale normalized gaze (-1..+1) smoothly into available travel room (never sticks on a clamp wall!)
          const maxTravelX = Math.max(isRagdoll ? 1.8 : 2.6, rx - pupilRx - 1.0);
          const maxTravelY = Math.max(isRagdoll ? 1.2 : 2.2, openRy - pupilRy - 0.6);
          const crossEyeDir = idx === 0 ? 1 : -1;
          const gazeXEff =
            this.eyeLookX * (1 - this.boopCrossEye) + crossEyeDir * 1.0 * this.boopCrossEye;
          const gazeYEff =
            this.eyeLookY * (1 - this.boopCrossEye) + 0.48 * this.boopCrossEye;
          const px = Math.max(-maxTravelX, Math.min(maxTravelX, gazeXEff * maxTravelX));
          const py = Math.max(-maxTravelY, Math.min(maxTravelY, gazeYEff * maxTravelY));

          ctx.fillStyle = isRagdoll ? '#101624' : '#0e0e10';
          ctx.beginPath();
          ctx.ellipse(px, py, pupilRx, pupilRy, 0, 0, Math.PI * 2);
          ctx.fill();

          const sparkleBoost = Math.max(curious, scruff * 0.75, this.boopCrossEye * 0.65);
          if (isRagdoll || sparkleBoost > 0.25) {
            // Single crisp dot catchlight (高光一) on Ragdoll matching 3D 朵朵; double sparkle on Black Cat when curious!
            const ca = isRagdoll ? 0.94 : Math.min(0.92, sparkleBoost * 0.95);
            ctx.fillStyle = `rgba(255, 255, 255, ${ca.toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(
              px - (isRagdoll ? 3.2 : 3.6) - sparkleBoost * 0.8,
              py - (isRagdoll ? 4.2 : 4.0) - sparkleBoost * 0.5,
              (isRagdoll ? 2.75 : 2.5) + sparkleBoost * 0.7,
              0,
              Math.PI * 2,
            );
            ctx.fill();

            if (!isRagdoll) {
              ctx.fillStyle = `rgba(255, 255, 255, ${(ca * 0.76).toFixed(2)})`;
              ctx.beginPath();
              ctx.arc(px + 3.2, py + 3.2, 1.2 + sparkleBoost * 0.4, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        }
        if (this.dizzyAmount > 0.02) {
          this.drawDizzySpiralEye(ctx, rx, openRy, idx === 0 ? -1 : 1, isRagdoll ? '#101624' : '#0e0e10', this.dizzyAmount);
        }
      }

      ctx.restore();

      ctx.restore(); // end grumpy eyelid clip

      if (useRagdollEyeliner) {
        this.strokeYuumiEyeliner2D(ctx, rx, openRy, eyeSide, '#1c202a');
      }

      if (hasGrumpyLid && isRagdoll && openRy > 2.2) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(0, 0, rx + 0.9, openRy + 0.9, 0, 0, Math.PI * 2);
        ctx.clip();
        ctx.strokeStyle = 'rgba(34, 39, 54, 0.88)';
        ctx.lineWidth = 1.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-rx - 2, leftDrop);
        ctx.lineTo(rx + 2, rightDrop);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    }
  }

  private getTablet2DMetrics(): {
    cx: number;
    cy: number;
    w: number;
    h: number;
    tilt: number;
    padLeft: number;
    padTop: number;
    padW: number;
    padH: number;
    nibX: number;
    nibY: number;
  } {
    const cx = this.keyboardLayout === '108' ? 48 : this.keyboardLayout === '98' ? 46 : 48;
    const cy = this.mouseBaseY + this.deskHopY * 1.35 + 4;
    const w = 68;
    const h = 50;
    const tilt = -0.055;
    const padLeft = -16;
    const padTop = -19;
    const padW = 46;
    const padH = 38;
    const localNibX = padLeft + padW * 0.5 + this.tabletPenX * (padW * 0.39);
    const localNibY = padTop + padH * 0.5 + this.tabletPenY * (padH * 0.37);
    const c = Math.cos(tilt);
    const s = Math.sin(tilt);
    return {
      cx,
      cy,
      w,
      h,
      tilt,
      padLeft,
      padTop,
      padW,
      padH,
      nibX: cx + localNibX * c - localNibY * s,
      nibY: cy + localNibX * s + localNibY * c,
    };
  }

  private drawDrawingTablet(ctx: CanvasRenderingContext2D): void {
    const tm = this.getTablet2DMetrics();
    const colors = this.getMouseButtonColors();
    const now = performance.now();
    const lPress = this.mouseLeftPress;
    const rPress = this.mouseRightPress;

    ctx.save();
    ctx.translate(tm.cx, tm.cy);
    ctx.rotate(tm.tilt);

    // Grounded 3D base rim / soft shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    this.roundRect(ctx, -tm.w * 0.5 + 1.5, -tm.h * 0.5 + 3.2, tm.w, tm.h, 7);
    ctx.fill();

    // Matte-charcoal tablet chassis
    ctx.fillStyle = this.cachedLinearGradient(`tablet:body:${tm.h}`, 0, -tm.h * 0.5, 0, tm.h * 0.5, [
      [0.0, '#2c303b'],
      [1.0, '#1e212a'],
    ]);
    this.roundRect(ctx, -tm.w * 0.5, -tm.h * 0.5, tm.w, tm.h, 6.5);
    ctx.fill();

    // Left bezel: tiny LED status indicator + 4 express keys (matching classic Wacom/Huion layout!)
    const ledOn = Math.max(lPress, rPress * 0.6) > 0.1;
    ctx.fillStyle = ledOn ? colors.left : '#535b6e';
    this.roundRect(ctx, -tm.w * 0.5 + 4.5, -tm.h * 0.5 + 5.0, 8.5, 2.6, 1.3);
    ctx.fill();

    for (let i = 0; i < 4; i++) {
      const ky = -13.5 + i * 8.6;
      ctx.fillStyle = '#484f60';
      this.roundRect(ctx, -tm.w * 0.5 + 4.5, ky, 8.5, 6.2, 1.8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(18, 20, 26, 0.72)';
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }

    // Active satin-slate drawing surface
    ctx.fillStyle = '#363c4b';
    this.roundRect(ctx, tm.padLeft, tm.padTop, tm.padW, tm.padH, 3.6);
    ctx.fill();

    // Subtle corner crop marks inside active drawing area
    ctx.save();
    this.roundRect(ctx, tm.padLeft, tm.padTop, tm.padW, tm.padH, 3.6);
    ctx.clip();

    ctx.strokeStyle = 'rgba(218, 226, 245, 0.36)';
    ctx.lineWidth = 1.1;
    ctx.lineCap = 'round';
    const inset = 3.2;
    const tick = 4.2;
    const x0 = tm.padLeft + inset;
    const y0 = tm.padTop + inset;
    const x1 = tm.padLeft + tm.padW - inset;
    const y1 = tm.padTop + tm.padH - inset;
    for (const [cx, cy, sx, sy] of [
      [x0, y0, 1, 1],
      [x1, y0, -1, 1],
      [x0, y1, 1, -1],
      [x1, y1, -1, -1],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(cx + sx * tick, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + sy * tick);
      ctx.stroke();
    }

    // Live fading glowing strokes drawn while pen nib presses down
    if (this.tabletStrokes.length > 1) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < this.tabletStrokes.length; i++) {
        const p0 = this.tabletStrokes[i - 1];
        const p1 = this.tabletStrokes[i];
        if (p1.breakLine) continue;
        const alpha = Math.max(0, 1 - (now - p1.at) / 1350);
        if (alpha <= 0.01) continue;
        const sx0 = tm.padLeft + p0.u * tm.padW;
        const sy0 = tm.padTop + p0.v * tm.padH;
        const sx1 = tm.padLeft + p1.u * tm.padW;
        const sy1 = tm.padTop + p1.v * tm.padH;
        ctx.globalAlpha = alpha * 0.38;
        ctx.strokeStyle = colors.left;
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.moveTo(sx0, sy0);
        ctx.lineTo(sx1, sy1);
        ctx.stroke();

        ctx.globalAlpha = alpha * 0.96;
        ctx.strokeStyle = colors.left;
        ctx.lineWidth = 1.85;
        ctx.beginPath();
        ctx.moveTo(sx0, sy0);
        ctx.lineTo(sx1, sy1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // Crisp outer rim stroke
    ctx.strokeStyle = '#15171d';
    ctx.lineWidth = 1.55;
    this.roundRect(ctx, -tm.w * 0.5, -tm.h * 0.5, tm.w, tm.h, 6.5);
    ctx.stroke();

    ctx.restore();
  }

  private getGamepad2DAnchor(): { cx: number; cy: number; scaleX: number; scaleY: number } {
    const baseScale = 1.12;
    const sq = this.gpBounce * 0.048;
    return {
      cx: this.catCenterX,
      cy: this.kbCenterY - 8 + this.deskHopY * 0.45 + sq * 4.5,
      scaleX: baseScale * (1 + sq * 0.32),
      scaleY: baseScale * (1 - sq * 0.65),
    };
  }

  /**
   * Plan A 2D 3-limb coordination solver (1:1 parity with 3D `gamepadLimbTargets`):
   * - Screen-RIGHT paw (`right`, cat's LEFT hand): Left Stick cap / D-Pad arms / LB·LT
   * - Screen-LEFT paw (`left`, cat's RIGHT hand): exact ABXY button(s) / Right Stick cap / RB·RT
   * - Signature 2D Cat Tail (`tail`, 3rd hand!): whips onto LT/LB, RT/RB, D-Pad (when Left Stick busy),
   *   Right Stick (when ABXY busy), or START/BACK!
   */
  private computeGamepad2DLimbs(): {
    left: { x: number; y: number };
    right: { x: number; y: number };
    tail: { x: number; y: number } | null;
    tailKey: string;
  } {
    const a = this.getGamepad2DAnchor();
    const toScreen = (px: number, py: number) => ({
      x: a.cx - px * a.scaleX,
      y: a.cy - py * a.scaleY,
    });

    const btns = this.gpTarget.buttons;
    const lsActive = Math.hypot(this.gpSmLx, this.gpSmLy) > 0.05;
    const rsActive = Math.hypot(this.gpSmRx, this.gpSmRy) > 0.05;
    const dpadBits = btns & (GAMEPAD_BTN.UP | GAMEPAD_BTN.DOWN | GAMEPAD_BTN.LEFT | GAMEPAD_BTN.RIGHT);
    const dpadActive = dpadBits !== 0;
    const abxyBits = btns & (GAMEPAD_BTN.A | GAMEPAD_BTN.B | GAMEPAD_BTN.X | GAMEPAD_BTN.Y);
    const abxyActive = abxyBits !== 0;
    const lbActive = (btns & GAMEPAD_BTN.LB) !== 0;
    const rbActive = (btns & GAMEPAD_BTN.RB) !== 0;
    const ltActive = this.gpSmLt > 0.08;
    const rtActive = this.gpSmRt > 0.08;
    const menuBits = btns & (GAMEPAD_BTN.START | GAMEPAD_BTN.BACK);

    const dpadPt = () => {
      let dx = 0;
      let dy = 0;
      let n = 0;
      if (btns & GAMEPAD_BTN.UP) { dy -= 7.2; n++; }
      if (btns & GAMEPAD_BTN.DOWN) { dy += 7.2; n++; }
      if (btns & GAMEPAD_BTN.LEFT) { dx -= 7.2; n++; }
      if (btns & GAMEPAD_BTN.RIGHT) { dx += 7.2; n++; }
      if (n > 0) { dx /= n; dy /= n; }
      return toScreen(-19 + dx, 13 + dy);
    };

    const abxyPt = () => {
      let dx = 0;
      let dy = 0;
      let n = 0;
      if (btns & GAMEPAD_BTN.A) { dy += 10.5; n++; }
      if (btns & GAMEPAD_BTN.B) { dx += 10.5; n++; }
      if (btns & GAMEPAD_BTN.X) { dx -= 10.5; n++; }
      if (btns & GAMEPAD_BTN.Y) { dy -= 10.5; n++; }
      if (n > 0) { dx /= n; dy /= n; }
      return toScreen(37 + dx, -5 + dy);
    };

    const lsPt = () => toScreen(-37 + this.gpSmLx * 6.8, -5 - this.gpSmLy * 6.8);
    const rsPt = () => toScreen(19 + this.gpSmRx * 6.8, 13 - this.gpSmRy * 6.8);

    // 1) Screen-RIGHT paw (cat's LEFT hand): Left Stick -> D-Pad -> LB/LT -> ready poise
    let right: { x: number; y: number };
    let rightBusyOnFace = false;
    if (lsActive) {
      right = lsPt();
      rightBusyOnFace = true;
    } else if (dpadActive) {
      const p = dpadPt();
      right = { x: p.x, y: p.y - Math.sin(this.gpTapR * Math.PI) * 7.5 };
      rightBusyOnFace = true;
    } else if (lbActive || ltActive) {
      const aimLt = ltActive && !lbActive;
      const p = toScreen(-38, aimLt ? -40.5 : -34.5);
      right = { x: p.x, y: p.y - Math.sin(this.gpTapR * Math.PI) * 5.5 };
    } else {
      right = toScreen(-44, 14);
    }

    // 2) Screen-LEFT paw (cat's RIGHT hand): ABXY -> Right Stick -> stacked RB/RT -> ready poise
    let left: { x: number; y: number };
    let leftBusyOnFace = false;
    if (abxyActive) {
      const p = abxyPt();
      left = { x: p.x, y: p.y - Math.sin(this.gpTapL * Math.PI) * 8.5 };
      leftBusyOnFace = true;
    } else if (rsActive) {
      left = rsPt();
      leftBusyOnFace = true;
    } else if (rbActive || rtActive) {
      const aimRt = rtActive && !rbActive;
      const p = toScreen(38, aimRt ? -40.5 : -34.5);
      left = { x: p.x, y: p.y - Math.sin(this.gpTapL * Math.PI) * 5.5 };
    } else {
      left = toScreen(44, 14);
    }

    // 3) Signature KuroCat 2D Tail (3rd hand!): whips onto any 3rd+ simultaneous control!
    let tail: { x: number; y: number } | null = null;
    let tailKey = '';
    if ((ltActive || lbActive) && (rightBusyOnFace || leftBusyOnFace)) {
      tail = toScreen(-38, ltActive ? -40.5 : -34.5);
      tailKey = ltActive ? 'LT' : 'LB';
    } else if ((rtActive || rbActive) && leftBusyOnFace) {
      tail = toScreen(38, rtActive ? -40.5 : -34.5);
      tailKey = rtActive ? 'RT' : 'RB';
    } else if (dpadActive && lsActive) {
      tail = dpadPt();
      tailKey = `DPAD_${dpadBits}`;
    } else if (rsActive && abxyActive) {
      tail = rsPt();
      tailKey = 'RS';
    } else if (menuBits !== 0) {
      const isStart = (menuBits & GAMEPAD_BTN.START) !== 0;
      tail = toScreen(isStart ? 14 : -14, -11);
      tailKey = isStart ? 'START' : 'BACK';
    }

    return { left, right, tail, tailKey };
  }

  private traceGamepad2DPath(ctx: CanvasRenderingContext2D, sx: number, sy: number): void {
    ctx.beginPath();
    ctx.moveTo(0, -34 * sy);
    ctx.bezierCurveTo(18 * sx, -34 * sy, 31 * sx, -38 * sy, 46 * sx, -35 * sy);
    ctx.bezierCurveTo(60 * sx, -31 * sy, 68 * sx, -16 * sy, 71 * sx, 5 * sy);
    ctx.bezierCurveTo(75 * sx, 25 * sy, 73 * sx, 46 * sy, 59 * sx, 50 * sy);
    ctx.bezierCurveTo(47 * sx, 54 * sy, 39 * sx, 44 * sy, 33 * sx, 29 * sy);
    ctx.bezierCurveTo(27 * sx, 19 * sy, 16 * sx, 18 * sy, 0, 18 * sy);
    ctx.bezierCurveTo(-16 * sx, 18 * sy, -27 * sx, 19 * sy, -33 * sx, 29 * sy);
    ctx.bezierCurveTo(-39 * sx, 44 * sy, -47 * sx, 54 * sy, -59 * sx, 50 * sy);
    ctx.bezierCurveTo(-73 * sx, 46 * sy, -75 * sx, 25 * sy, -71 * sx, 5 * sy);
    ctx.bezierCurveTo(-68 * sx, -16 * sy, -60 * sx, -31 * sy, -46 * sx, -35 * sy);
    ctx.bezierCurveTo(-31 * sx, -38 * sy, -18 * sx, -34 * sy, 0, -34 * sy);
    ctx.closePath();
  }

  private drawGamepad2D(ctx: CanvasRenderingContext2D, peekP: number): void {
    const anchor = this.getGamepad2DAnchor();
    const colors = this.getMouseButtonColors();
    const accent = colors.left;
    const triggerCol = colors.right;

    ctx.save();
    if (peekP > 0.01) {
      ctx.globalAlpha = Math.max(0, 1 - peekP * 1.35);
      ctx.translate(0, peekP * 54);
    }

    // Soft grounded desk shadow under flat-on-desk oversized controller
    if (!this.chromaKeyBg) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      ctx.beginPath();
      ctx.ellipse(anchor.cx, anchor.cy + 44 * anchor.scaleY, 82 * anchor.scaleX, 13 * anchor.scaleY, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.translate(anchor.cx, anchor.cy);
    ctx.scale(anchor.scaleX, anchor.scaleY);
    // Rotate 180° so handles face UP toward the cat's sitting tummy and LB/RB/LT/RT face outward toward the viewer!
    ctx.rotate(Math.PI);

    // 1) Authentic Xbox Stacked Shoulders: Lower Curved Triggers (LT/RT, Orange) directly beneath
    //    Upper Curved Bumpers (LB/RB, Cyan) — clean authentic hardware at rest, glowing callouts on press!
    const bumperActiveCol = '#22d3ee';
    const triggerActiveCol = '#ff6b2b';
    const drawTrigger = (side: -1 | 1, amt: number) => {
      const active = amt > 0.08;
      ctx.save();
      ctx.translate(side * 38, -41.5 + amt * 4.0);
      ctx.rotate(side * 0.14);
      ctx.fillStyle = active ? triggerActiveCol : '#202634';
      this.roundRect(ctx, -11.5, -6.0, 23, 12.0, 5.2);
      ctx.fill();
      ctx.strokeStyle = active ? '#ffedd5' : '#13161e';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    };
    drawTrigger(-1, this.gpSmLt);
    drawTrigger(1, this.gpSmRt);

    // 2) Upper Curved Shoulder Bumpers (LB / RB) hugging the white faceplate shoulder curve
    const drawBumper = (side: -1 | 1, amt: number) => {
      const active = amt > 0.08;
      ctx.save();
      ctx.translate(side * 38, -35.2 + amt * 3.0);
      ctx.rotate(side * 0.14);
      ctx.fillStyle = active ? bumperActiveCol : '#343c4e';
      this.roundRect(ctx, -16.5, -5.2, 33, 10.4, 4.8);
      ctx.fill();
      ctx.strokeStyle = active ? '#e0f2fe' : '#141720';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
    };
    drawBumper(-1, this.gpBtnAnim[4]);
    drawBumper(1, this.gpBtnAnim[5]);

    // Centered USB-C charging port notch
    ctx.fillStyle = '#141822';
    this.roundRect(ctx, -6, -37.2, 12, 3.6, 1.5);
    ctx.fill();

    // Suppress unused variable warning for triggerCol
    void triggerCol;

    // 3) Lower Charcoal Chassis Depth Rim (offset -4.5 in rotated space -> drops DOWNWARD on screen!)
    ctx.save();
    ctx.translate(0, -4.5);
    this.traceGamepad2DPath(ctx, 1.0, 1.0);
    ctx.fillStyle = '#232834';
    ctx.fill();
    ctx.strokeStyle = '#13161e';
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.restore();

    // 4) Upper Warm Studio Ivory Faceplate (top-to-bottom lighting gradient matching upright screen space!)
    this.traceGamepad2DPath(ctx, 0.965, 0.955);
    ctx.fillStyle = this.cachedLinearGradient('gamepad:face', 0, 48, 0, -36, [
      [0, '#faf9f4'],
      [0.55, '#f2f0e8'],
      [1, '#dedbd0'],
    ]);
    ctx.fill();
    ctx.strokeStyle = '#181c26';
    ctx.lineWidth = 1.85;
    ctx.stroke();

    // 5) Charcoal Side Grip Inlays on Outer Handles
    for (const s of [-1, 1] as const) {
      ctx.save();
      ctx.translate(s * 57, 23);
      ctx.rotate(s * -0.22);
      ctx.fillStyle = '#2d3240';
      this.roundRect(ctx, -6.5, -15, 13, 30, 6);
      ctx.fill();
      ctx.restore();
    }

    // 6) Center Glowing KuroCat Home LED + BACK / START Mini Pills
    const anyBtn = Math.max(...this.gpBtnAnim);
    ctx.fillStyle = '#252a36';
    ctx.beginPath();
    ctx.arc(0, -11, 6.2, 0, Math.PI * 2);
    ctx.fill();
    const ledGlow = 0.72 + 0.16 * Math.sin(this.gpClock * 3.4) + anyBtn * 0.25;
    ctx.save();
    ctx.globalAlpha = Math.min(1, ledGlow);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(0, -11, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const drawMiniBtn = (x: number, amt: number) => {
      ctx.fillStyle = amt > 0.08 ? accent : '#343a4b';
      this.roundRect(ctx, x - 4.5, -13 + amt * 1.2, 9, 4.2, 2.0);
      ctx.fill();
    };
    drawMiniBtn(-14, this.gpBtnAnim[11]);
    drawMiniBtn(14, this.gpBtnAnim[10]);

    // 7) Left & Right Concave Analog Thumbsticks
    const drawStick = (cx: number, cy: number, sx: number, sy: number) => {
      const mag = Math.min(1, Math.hypot(sx, sy));
      // Recessed well + silver bezel ring
      ctx.fillStyle = '#1c202a';
      ctx.beginPath();
      ctx.arc(cx, cy, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#9aa4b8';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Sliding thumb cap
      const kx = cx + sx * 6.8;
      const ky = cy - sy * 6.8;
      ctx.fillStyle = 'rgba(0,0,0,0.34)';
      ctx.beginPath();
      ctx.arc(kx + 1.0, ky + 2.0, 10.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#2c3240';
      ctx.beginPath();
      ctx.arc(kx, ky, 10.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = mag > 0.12 ? accent : '#5a647a';
      ctx.lineWidth = mag > 0.12 ? 2.1 : 1.5;
      ctx.stroke();

      ctx.fillStyle = '#202531';
      ctx.beginPath();
      ctx.arc(kx, ky, 6.2, 0, Math.PI * 2);
      ctx.fill();
    };
    drawStick(-37, -5, this.gpSmLx, this.gpSmLy);
    drawStick(19, 13, this.gpSmRx, this.gpSmRy);

    // 8) 4-Way Cross D-Pad (Lower Left)
    const dpx = -19;
    const dpy = 13;
    ctx.fillStyle = '#d8d5cb';
    ctx.beginPath();
    ctx.arc(dpx, dpy, 12.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#262b38';
    this.roundRect(ctx, dpx - 4.2, dpy - 11.2, 8.4, 22.4, 2.4);
    ctx.fill();
    this.roundRect(ctx, dpx - 11.2, dpy - 4.2, 22.4, 8.4, 2.4);
    ctx.fill();
    // Active D-pad directional highlights
    const drawDpadGlow = (x: number, y: number, w: number, h: number, amt: number) => {
      if (amt <= 0.05) return;
      ctx.save();
      ctx.globalAlpha = Math.min(1, amt * 0.95);
      ctx.fillStyle = accent;
      this.roundRect(ctx, x, y, w, h, 2.0);
      ctx.fill();
      ctx.restore();
    };
    drawDpadGlow(dpx - 3.6, dpy - 10.6, 7.2, 7.2, this.gpBtnAnim[6]); // UP
    drawDpadGlow(dpx - 3.6, dpy + 3.4, 7.2, 7.2, this.gpBtnAnim[7]); // DOWN
    drawDpadGlow(dpx - 10.6, dpy - 3.6, 7.2, 7.2, this.gpBtnAnim[8]); // LEFT
    drawDpadGlow(dpx + 3.4, dpy - 3.6, 7.2, 7.2, this.gpBtnAnim[9]); // RIGHT

    // 9) Diamond Colorful ABXY Face Buttons (Upper Right)
    const abx = 37;
    const aby = -5;
    const abxy: Array<{ idx: number; ch: string; dx: number; dy: number; bg: string; fg: string }> = [
      { idx: 0, ch: 'A', dx: 0, dy: 10.5, bg: '#22c55e', fg: '#ffffff' },
      { idx: 1, ch: 'B', dx: 10.5, dy: 0, bg: '#ef4444', fg: '#ffffff' },
      { idx: 2, ch: 'X', dx: -10.5, dy: 0, bg: '#3b82f6', fg: '#ffffff' },
      { idx: 3, ch: 'Y', dx: 0, dy: -10.5, bg: '#facc15', fg: '#1e222d' },
    ];
    for (const b of abxy) {
      const amt = this.gpBtnAnim[b.idx];
      const bx = abx + b.dx;
      const by = aby + b.dy + amt * 1.4;
      if (amt > 0.08) {
        ctx.save();
        ctx.globalAlpha = amt * 0.55;
        ctx.fillStyle = b.bg;
        ctx.beginPath();
        ctx.arc(bx, by, 7.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = '#242936';
      ctx.beginPath();
      ctx.arc(bx, by + 0.8, 5.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = b.bg;
      ctx.beginPath();
      ctx.arc(bx, by, 4.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '900 6.8px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = b.fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.ch, bx, by + 0.4);
    }

    // 10) Crisp Glowing Active Shoulder Callout Pills (drawn along front apron, never hidden by paws!)
    const drawShoulderCallout = (
      x: number,
      y: number,
      label: 'LB' | 'RB' | 'LT' | 'RT',
      isTrigger: boolean,
      amt: number,
    ) => {
      if (amt <= 0.08) return;
      const pop = Math.min(1, (amt - 0.08) / 0.25);
      ctx.save();
      ctx.translate(x, y - pop * 3.5);
      ctx.rotate(Math.PI); // Viewer-upright!
      const sc = 0.85 + 0.18 * pop;
      ctx.scale(sc, sc);
      ctx.globalAlpha = pop;
      const pw = isTrigger ? 26 : 24;
      const ph = isTrigger ? 14 : 12.5;
      ctx.fillStyle = isTrigger ? '#7c2d12' : '#0c4a6e';
      this.roundRect(ctx, -pw / 2 - 1.4, -ph / 2 - 1.4, pw + 2.8, ph + 2.8, 6.2);
      ctx.fill();
      ctx.fillStyle = isTrigger ? '#ff6b2b' : '#22d3ee';
      this.roundRect(ctx, -pw / 2, -ph / 2, pw, ph, 5.2);
      ctx.fill();
      ctx.strokeStyle = isTrigger ? '#ffedd5' : '#e0f2fe';
      ctx.lineWidth = 1.0;
      ctx.stroke();
      ctx.font = '900 7.8px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = isTrigger ? '#ffffff' : '#082f49';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, isTrigger ? -1.4 : 0.4);
      if (isTrigger) {
        const bw = pw - 6;
        ctx.fillStyle = 'rgba(67, 20, 7, 0.72)';
        this.roundRect(ctx, -bw / 2, 3.2, bw, 2.2, 1.1);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        this.roundRect(ctx, -bw / 2, 3.2, Math.max(2.2, bw * Math.min(1, amt)), 2.2, 1.1);
        ctx.fill();
      }
      ctx.restore();
    };
    const leftBoth = this.gpBtnAnim[4] > 0.08 && this.gpSmLt > 0.08;
    const rightBoth = this.gpBtnAnim[5] > 0.08 && this.gpSmRt > 0.08;
    drawShoulderCallout(-38, leftBoth ? -45 : -53, 'LB', false, this.gpBtnAnim[4]);
    drawShoulderCallout(-38, leftBoth ? -60.5 : -55, 'LT', true, this.gpSmLt);
    drawShoulderCallout(38, rightBoth ? -45 : -53, 'RB', false, this.gpBtnAnim[5]);
    drawShoulderCallout(38, rightBoth ? -60.5 : -55, 'RT', true, this.gpSmRt);

    ctx.restore();
  }

  private drawTabletStylus(ctx: CanvasRenderingContext2D, peekP: number): void {
    const tm = this.getTablet2DMetrics();
    const colors = this.getMouseButtonColors();
    const holding = this.leftPaw.mode === 'mouse';
    const press = this.mouseLeftPress;
    const hoverLift = holding ? (1 - press) * 3.0 : 0;

    ctx.save();
    if (peekP > 0.01) {
      ctx.globalAlpha = Math.max(0, 1 - peekP * 1.35);
      ctx.translate(0, peekP * 54);
    }
    if (holding) {
      ctx.translate(tm.nibX, tm.nibY - hoverLift);
      ctx.rotate(-0.44 - press * 0.08);
    } else {
      // Resting neatly diagonally across the tablet when paw is tucked on belly
      ctx.translate(tm.cx + 4, tm.cy + 8);
      ctx.rotate(-1.26);
    }

    // Soft pen shadow on pad when pressed close
    ctx.fillStyle = `rgba(0, 0, 0, ${(0.18 + press * 0.16).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(2, 1.5 + hoverLift * 0.5, 4.2, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Tapered stylus nib touching (0, 0)
    ctx.fillStyle = '#f2f4f8';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-1.3, -3.5);
    ctx.lineTo(1.3, -3.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#171920';
    ctx.beginPath();
    ctx.moveTo(-1.3, -3.5);
    ctx.lineTo(-3.1, -10.5);
    ctx.lineTo(3.1, -10.5);
    ctx.lineTo(1.3, -3.5);
    ctx.closePath();
    ctx.fill();

    // Accent collar ring
    ctx.fillStyle = colors.left;
    ctx.fillRect(-3.2, -12.8, 6.4, 2.4);

    // Matte ergonomic pen barrel (cool graphite + specular edge so it pops clearly on black cat & dark wallpapers!)
    ctx.fillStyle = '#565e73';
    this.roundRect(ctx, -3.3, -41.5, 6.6, 29.0, 3.1);
    ctx.fill();
    ctx.fillStyle = 'rgba(216, 226, 245, 0.34)';
    this.roundRect(ctx, -2.0, -39.5, 1.5, 25.0, 0.75);
    ctx.fill();

    // Soft dark rubber grip band + tiny side button
    ctx.fillStyle = '#252a36';
    ctx.fillRect(-3.3, -23.0, 6.6, 10.2);
    ctx.fillStyle = '#9aa4bc';
    this.roundRect(ctx, 1.4, -21.5, 1.7, 5.4, 0.85);
    ctx.fill();

    // Crisp pen outline so it reads super cleanly over dark & light backgrounds
    ctx.strokeStyle = '#13151b';
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-3.3, -10.5);
    ctx.lineTo(-3.3, -38.5);
    ctx.arc(0, -38.5, 3.3, Math.PI, 0);
    ctx.lineTo(3.3, -10.5);
    ctx.closePath();
    ctx.stroke();

    ctx.restore();
  }

  private drawPadClick(ctx: CanvasRenderingContext2D): void {
    const mark = this.pad.clickMark();
    if (!mark || this.privacyMode) return;
    const p = this.padWorldPoint(mark.point);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(this.kbTiltRad);
    const flatten = this.padDepth / (this.padWidth * PAD_DEPTH_RATIO);
    ctx.transform(1, 0, this.padShear * flatten, flatten, 0, 0);
    ctx.globalAlpha *= mark.opacity;
    drawClickMark(ctx, 6.8 * mark.scale);
    ctx.restore();
  }

  private drawMiniMouse(ctx: CanvasRenderingContext2D): void {
    if (this.pad.enabled) {
      const down = this.pad.pressed || this.mouseLeftDown || this.mouseRightDown;
      ctx.save();
      ctx.translate(this.mouseBaseX, this.mouseBaseY + this.deskHopY);
      ctx.rotate(this.kbTiltRad);
      const w = this.padWidth;
      const d = this.padDepth;
      const glassY = -d / 2 + 0.4 + this.padTravel;
      ctx.save();
      ctx.transform(1, 0, this.padShear, 1, 0, 0);
      const outline = (inset: number, drop: number, radius: number) => {
        const half = w / 2 - inset;
        const y0 = -d / 2 + inset;
        const y1 = d / 2 - inset;
        this.trapezoidPath(
          ctx,
          half * this.deskWidthScale(this.padCenterY + y0),
          half * this.deskWidthScale(this.padCenterY + y1),
          y0 + drop,
          y1 + drop,
          radius,
        );
      };
      ctx.fillStyle = 'rgba(37,43,51,.18)';
      outline(0, 2.8, 6.3);
      ctx.fill();
      ctx.fillStyle = this.cachedLinearGradient(
        `pad:metal:${w}:${Math.round(d * 10)}`,
        -w / 2,
        0,
        w / 2,
        d / 2,
        [
          [0, '#c6cbd0'],
          [0.55, '#b2b7bc'],
          [1, '#939aa1'],
        ],
      );
      outline(0, 0, 6.3);
      ctx.fill();
      outline(0.8, this.padTravel - 0.4, 5.7);
      this.fillPathWithLinearGradient(
        ctx,
        0,
        glassY,
        w * 0.22,
        d / 2,
        down ? 'pad:glass:1' : 'pad:glass:0',
        [
          [0, '#fdfdfc'],
          [1, down ? '#dfe3e5' : '#e9ecee'],
        ],
      );
      ctx.restore();
      ctx.fillStyle = '#167486';
      for (const touch of this.pad.points) {
        const p = this.padOffset(touch);
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, 2.85, (2.85 * d) / (w * PAD_DEPTH_RATIO), 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      return;
    }
    const mx = this.mouseBaseX + this.mouseOffsetX;
    const my = this.mouseBaseY + this.mouseOffsetY + this.deskHopY * 1.35;
    if (this.isMilkTeaRgbMouse()) {
      this.drawMilkTeaRgbMouse(ctx, mx, my);
      return;
    }
    if (this.mouseStyle === 'critter') {
      this.drawCritterMiniMouse(ctx, mx, my);
      return;
    }
    const rx = 18.5;
    const ry = 23.0;
    const lPress = this.mouseLeftPress;
    const rPress = this.mouseRightPress;
    const mPress = Math.max(this.mouseMiddlePress, this.mouseScrollFlash);
    const colors = this.getMouseButtonColors();

    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(-0.06);

    // Soft 3D base rim / drop shadow
    ctx.save();
    if (!this.chromaKeyBg && !this.isMacDesktop) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 3.5;
    }
    ctx.fillStyle = '#c8cac4';
    ctx.beginPath();
    ctx.ellipse(0, 1.8, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Main mouse palm shell (rear/palm at TOP closest to cat; split L/R buttons at BOTTOM pointing away from cat)
    ctx.fillStyle = this.cachedLinearGradient('mouse:palm', 0, -ry, 0, 2, [
      [0.0, '#ecece7'],
      [1.0, '#f4f4f0'],
    ]);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();

    // Clip inside mouse silhouette to render strictly separated Left / Right front button plates!
    // Mouse always stays cat-facing (#92): palm at TOP, buttons at BOTTOM, L = +X (inner), R = -X (outer)
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0, rx - 0.5, ry - 0.5, 0, 0, Math.PI * 2);
    ctx.clip();

    const traceSeam = () => {
      ctx.moveTo(-rx - 2, -0.8);
      ctx.quadraticCurveTo(0, 1.8, rx + 2, -0.8);
    };

    // 1) Left Mouse Button plate (+X half -> inner-bottom in cat-facing orientation)
    ctx.beginPath();
    ctx.moveTo(0, 0.5);
    ctx.quadraticCurveTo(rx * 0.52, 0.4, rx + 2, -0.8);
    ctx.lineTo(rx + 2, ry + 2);
    ctx.lineTo(0, ry + 2);
    ctx.closePath();
    ctx.fillStyle = lPress > 0.08 ? colors.left : '#fafaf7';
    ctx.fill();
    if (lPress > 0.08) {
      ctx.fillStyle = `rgba(18, 22, 28, ${(0.18 * lPress).toFixed(3)})`;
      ctx.fillRect(0, -1, rx + 2, 3.8);
      ctx.fillRect(0, -1, 2.2, ry + 2);
    }

    // 2) Right Mouse Button plate (-X half -> outer-bottom in cat-facing orientation)
    ctx.beginPath();
    ctx.moveTo(-rx - 2, -0.8);
    ctx.quadraticCurveTo(-rx * 0.52, 0.4, 0, 0.5);
    ctx.lineTo(0, ry + 2);
    ctx.lineTo(-rx - 2, ry + 2);
    ctx.closePath();
    ctx.fillStyle = rPress > 0.08 ? colors.right : '#fafaf7';
    ctx.fill();
    if (rPress > 0.08) {
      ctx.fillStyle = `rgba(18, 22, 28, ${(0.18 * rPress).toFixed(3)})`;
      ctx.fillRect(-rx - 2, -1, rx + 2, 3.8);
      ctx.fillRect(-2.2, -1, 2.2, ry + 2);
    }

    // Crisp horizontal palm-to-button seam & vertical center L/R split line
    ctx.strokeStyle = 'rgba(42, 45, 52, 0.56)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    traceSeam();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(42, 45, 52, 0.66)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(0, 0.6);
    ctx.lineTo(0, ry + 1);
    ctx.stroke();

    // Recessed scroll wheel housing + interactive wheel (middle click & scroll glow)
    ctx.fillStyle = '#2d2f36';
    this.roundRect(ctx, -2.5, 4.2, 5.0, 9.4, 2.5);
    ctx.fill();

    ctx.fillStyle = mPress > 0.12 ? colors.middle : '#6b6f78';
    this.roundRect(ctx, -1.7, 5.0 + this.mouseMiddlePress * 0.8, 3.4, 7.6, 1.7);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(-1.0, 8.8 + this.mouseMiddlePress * 0.8);
    ctx.lineTo(1.0, 8.8 + this.mouseMiddlePress * 0.8);
    ctx.stroke();

    // Always draw upright crisp L / R button legends in unobstructed front tips!
    ctx.font = '800 7.6px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = lPress > 0.12 ? '#14161a' : 'rgba(72, 76, 86, 0.56)';
    ctx.fillText('L', 7.4, 14.0 + lPress * 0.9);
    ctx.fillStyle = rPress > 0.12 ? '#ffffff' : 'rgba(72, 76, 86, 0.56)';
    ctx.fillText('R', -7.4, 14.0 + rPress * 0.9);

    ctx.restore(); // end mouse clip

    // Crisp outer silhouette stroke
    ctx.strokeStyle = '#2b2d34';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  private drawMilkTeaRgbMouse(ctx: CanvasRenderingContext2D, mx: number, my: number): void {
    const rx = 19.6;
    const ry = 24.8;
    const lPress = this.mouseLeftPress;
    const rPress = this.mouseRightPress;
    const mPress = Math.max(this.mouseMiddlePress, this.mouseScrollFlash);
    const anyAct = Math.max(lPress, rPress, mPress);

    ctx.save();
    ctx.translate(mx, my);
    ctx.rotate(-0.06);

    ctx.save();
    if (!this.chromaKeyBg && !this.isMacDesktop) {
      ctx.shadowColor = 'rgba(72, 52, 36, 0.28)';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 3.2;
    }
    ctx.fillStyle = 'rgba(214, 196, 172, 0.88)';
    this.roundRect(ctx, -rx, -ry + 1.8, rx * 2, ry * 2, rx * 0.88);
    ctx.fill();
    ctx.restore();

    const shellGrad = ctx.createLinearGradient(-rx, -ry, rx, ry);
    shellGrad.addColorStop(0.0, 'rgba(247, 237, 223, 0.94)');
    shellGrad.addColorStop(0.5, 'rgba(239, 224, 203, 0.92)');
    shellGrad.addColorStop(1.0, 'rgba(229, 211, 187, 0.95)');
    ctx.fillStyle = shellGrad;
    this.roundRect(ctx, -rx, -ry, rx * 2, ry * 2, rx * 0.88);
    ctx.fill();

    ctx.fillStyle = 'rgba(252, 245, 236, 0.65)';
    this.roundRect(ctx, -rx + 2.3, -ry + 2.3, (rx - 2.3) * 2, (ry - 2.3) * 2, (rx - 2.3) * 0.84);
    ctx.fill();

    const ringCx = 0;
    const ringCy = -8.6;
    const outerR = 12.6;
    const innerR = 6.9;

    const haloGrad = ctx.createRadialGradient(ringCx, ringCy, innerR * 0.8, ringCx, ringCy, outerR + 3.2);
    haloGrad.addColorStop(0, `rgba(255, 198, 226, ${(0.28 + anyAct * 0.16).toFixed(2)})`);
    haloGrad.addColorStop(0.65, `rgba(146, 222, 255, ${(0.22 + anyAct * 0.14).toFixed(2)})`);
    haloGrad.addColorStop(1, 'rgba(255, 220, 190, 0)');
    ctx.fillStyle = haloGrad;
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, outerR + 3.2, 0, Math.PI * 2);
    ctx.fill();

    const segCount = 16;
    const stepAng = (Math.PI * 2) / segCount;
    const rotBase = this.foundationRgbPhase * 0.7;
    for (let i = 0; i < segCount; i++) {
      const a0 = rotBase + i * stepAng + 0.04;
      const a1 = rotBase + (i + 1) * stepAng - 0.04;
      const hue = ((i / segCount) * 360 + this.foundationRgbPhase * 55) % 360;
      ctx.fillStyle = `hsla(${hue.toFixed(1)}, 94%, ${anyAct > 0.1 ? 74 : 70}%, 0.94)`;
      ctx.beginPath();
      ctx.arc(ringCx, ringCy, outerR, a0, a1);
      ctx.arc(ringCx, ringCy, innerR, a1, a0, true);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 0.55;
      ctx.stroke();
    }

    ctx.fillStyle = '#f5ead9';
    ctx.strokeStyle = '#d4be9f';
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, innerR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const badgeImg = this.animeChibi.getMouseBadgeImage() || this.peripheralMouseBadgeImg;
    if (badgeImg && badgeImg.complete && badgeImg.naturalWidth > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(ringCx, ringCy, innerR - 0.8, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(
        badgeImg,
        ringCx - (innerR - 0.6),
        ringCy - (innerR - 0.6),
        (innerR - 0.6) * 2,
        (innerR - 0.6) * 2,
      );
      ctx.restore();
    } else {
      // Cute minimalist pastel paw emblem fallback when no custom badge image is provided
      ctx.fillStyle = '#d69eb3';
      ctx.beginPath();
      ctx.ellipse(ringCx, ringCy + 1.4, 2.5, 1.9, 0, 0, Math.PI * 2);
      ctx.fill();
      for (const [tx, ty] of [[-2.4, -1.2], [0, -2.1], [2.4, -1.2]]) {
        ctx.beginPath();
        ctx.arc(ringCx + tx, ringCy + ty, 1.05, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const drawSplitCap = (isLeft: boolean, press: number) => {
      const bx = isLeft ? 3.5 : -15.4;
      const by = 4.6 + press * 1.15;
      const bw = 11.9;
      const bh = 17.6;
      ctx.save();
      ctx.fillStyle = press > 0.1 ? '#e298b2' : '#d5c4ae';
      this.roundRect(ctx, bx, by + 1.2, bw, bh, 5.4);
      ctx.fill();

      const capGrad = ctx.createLinearGradient(bx, by, bx, by + bh);
      if (press > 0.1) {
        capGrad.addColorStop(0, '#ffd8e6');
        capGrad.addColorStop(1, '#ffb8d1');
      } else {
        capGrad.addColorStop(0, '#fffcf7');
        capGrad.addColorStop(1, '#f4eadc');
      }
      ctx.fillStyle = capGrad;
      ctx.strokeStyle = press > 0.1 ? '#d17b9c' : '#cbb79e';
      ctx.lineWidth = 0.85;
      this.roundRect(ctx, bx, by, bw, bh, 5.4);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(202, 182, 158, 0.34)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      for (let gy = by + 4.2; gy <= by + bh - 4.2; gy += 3.2) {
        ctx.moveTo(bx + 2.5, gy);
        ctx.lineTo(bx + bw - 2.5, gy);
      }
      ctx.stroke();

      ctx.font = '700 6.2px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = press > 0.1 ? '#7a2b48' : 'rgba(138, 114, 92, 0.55)';
      ctx.fillText(isLeft ? 'L' : 'R', bx + bw * 0.5, by + bh * 0.64);
      ctx.restore();
    };
    drawSplitCap(true, lPress);
    drawSplitCap(false, rPress);

    ctx.fillStyle = '#ddd0be';
    this.roundRect(ctx, -2.5, 9.6, 5.0, 9.4, 2.4);
    ctx.fill();

    const wheelGrad = ctx.createLinearGradient(-2, 10, 2, 18);
    wheelGrad.addColorStop(0, mPress > 0.12 ? '#ff9ec2' : '#fcf7ef');
    wheelGrad.addColorStop(1, mPress > 0.12 ? '#e06e9a' : '#e4d5c0');
    ctx.fillStyle = wheelGrad;
    ctx.strokeStyle = '#b9a286';
    ctx.lineWidth = 0.7;
    this.roundRect(ctx, -1.9, 10.2 + this.mouseMiddlePress * 0.7, 3.8, 8.2, 1.8);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(155, 134, 112, 0.55)';
    ctx.lineWidth = 0.6;
    for (let wy = 11.8; wy <= 16.8; wy += 1.6) {
      ctx.beginPath();
      ctx.moveTo(-1.3, wy + this.mouseMiddlePress * 0.7);
      ctx.lineTo(1.3, wy + this.mouseMiddlePress * 0.7);
      ctx.stroke();
    }

    const dpiGrad = ctx.createLinearGradient(-2.6, 3.4, 2.6, 8.6);
    dpiGrad.addColorStop(0.0, '#9e5870');
    dpiGrad.addColorStop(0.35, '#f8d5e1');
    dpiGrad.addColorStop(0.62, '#d1849e');
    dpiGrad.addColorStop(1.0, '#8d4c63');
    ctx.fillStyle = dpiGrad;
    ctx.strokeStyle = 'rgba(116, 62, 82, 0.72)';
    ctx.lineWidth = 0.75;
    this.roundRect(ctx, -2.3, 3.3, 4.6, 5.6, 2.1);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(-2.5, -2.0, rx - 3.0, Math.PI * 1.10, Math.PI * 1.56);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(196, 174, 148, 0.92)';
    ctx.lineWidth = 1.35;
    this.roundRect(ctx, -rx, -ry, rx * 2, ry * 2, rx * 0.88);
    ctx.stroke();

    ctx.restore();
  }

  private drawCritterMiniMouse(ctx: CanvasRenderingContext2D, mx: number, my: number): void {
    // Scheme B: Minimalist warm-grey teardrop shell + pink-hollow round ears + micro pink nose dot + dynamic curved pink tail
    const rx = 18.8;
    const ry = 23.8;
    const lPress = this.mouseLeftPress;
    const rPress = this.mouseRightPress;
    const mPress = Math.max(this.mouseMiddlePress, this.mouseScrollFlash);
    const anyPress = Math.max(lPress, rPress);
    const colors = this.getMouseButtonColors();

    const traceBody = (w: number, h: number) => {
      ctx.beginPath();
      ctx.moveTo(0, -h);
      ctx.bezierCurveTo(w * 0.92, -h, w * 1.10, -h * 0.24, w * 0.92, h * 0.28);
      ctx.bezierCurveTo(w * 0.72, h * 0.80, w * 0.28, h * 1.03, 0, h * 1.03);
      ctx.bezierCurveTo(-w * 0.28, h * 1.03, -w * 0.72, h * 0.80, -w * 0.92, h * 0.28);
      ctx.bezierCurveTo(-w * 1.10, -h * 0.24, -w * 0.92, -h, 0, -h);
      ctx.closePath();
    };

    ctx.save();
    ctx.translate(mx, my + anyPress * 0.9);
    ctx.rotate(-0.06);

    // 1) Dynamic curved matte-pink tail sweeping outward to -X (away from keyboard)
    const sway = Math.sin(this.critterTailPhase) * 2.2 + this.critterTailLag * 0.85;
    const t0x = -rx * 0.08;
    const t0y = -ry * 0.96;
    const c1x = -rx * 0.68 + sway * 0.30;
    const c1y = -ry * 1.38;
    const c2x = -rx * 1.24 + sway * 0.68;
    const c2y = -ry * 0.82;
    const t3x = -rx * 1.04 + sway * 0.9;
    const t3y = -ry * 0.42 + Math.cos(this.critterTailPhase) * 1.3;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#292c34';
    ctx.lineWidth = 4.4;
    ctx.beginPath();
    ctx.moveTo(t0x, t0y);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, t3x, t3y);
    ctx.stroke();

    ctx.strokeStyle = '#e8aebc';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(t0x, t0y);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, t3x, t3y);
    ctx.stroke();
    ctx.restore();

    // 2) Soft base skirt / drop shadow
    ctx.save();
    if (!this.chromaKeyBg && !this.isMacDesktop) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 3.2;
    }
    ctx.fillStyle = '#7e8494';
    ctx.save();
    ctx.translate(0, 1.7);
    traceBody(rx, ry);
    ctx.fill();
    ctx.restore();
    ctx.restore();

    // 3) Main matte warm-grey teardrop shell
    ctx.fillStyle = this.cachedLinearGradient('critter-mouse:body', 0, -ry, 0, ry, [
      [0.0, '#c8ccd6'],
      [0.55, '#bcc0cb'],
      [1.0, '#aeb3c0'],
    ]);
    traceBody(rx, ry);
    ctx.fill();

    // Clip inside shell for split L/R button plates, seams, scroll wheel & upright legends
    ctx.save();
    traceBody(rx - 0.5, ry - 0.5);
    ctx.clip();

    const traceSeam = () => {
      ctx.moveTo(-rx - 2, -0.6);
      ctx.quadraticCurveTo(0, 2.0, rx + 2, -0.6);
    };

    // Left Mouse Button (+X inner)
    if (lPress > 0.08) {
      ctx.beginPath();
      ctx.moveTo(0, 0.7);
      ctx.quadraticCurveTo(rx * 0.52, 0.5, rx + 2, -0.6);
      ctx.lineTo(rx + 2, ry + 2);
      ctx.lineTo(0, ry + 2);
      ctx.closePath();
      ctx.fillStyle = colors.left;
      ctx.globalAlpha = 0.72 * lPress;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Right Mouse Button (-X outer)
    if (rPress > 0.08) {
      ctx.beginPath();
      ctx.moveTo(-rx - 2, -0.6);
      ctx.quadraticCurveTo(-rx * 0.52, 0.5, 0, 0.7);
      ctx.lineTo(0, ry + 2);
      ctx.lineTo(-rx - 2, ry + 2);
      ctx.closePath();
      ctx.fillStyle = colors.right;
      ctx.globalAlpha = 0.72 * rPress;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Subtle hairline seams (vertical seam ends cleanly above pink nose dot)
    ctx.strokeStyle = 'rgba(42, 46, 56, 0.44)';
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    traceSeam();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, 0.8);
    ctx.lineTo(0, ry * 0.76);
    ctx.stroke();

    // Recessed scroll wheel
    ctx.fillStyle = '#2d3038';
    this.roundRect(ctx, -2.5, 4.4, 5.0, 9.2, 2.5);
    ctx.fill();

    ctx.fillStyle = mPress > 0.12 ? colors.middle : '#787e8d';
    this.roundRect(ctx, -1.7, 5.2 + this.mouseMiddlePress * 0.7, 3.4, 7.4, 1.7);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(-1.0, 8.9 + this.mouseMiddlePress * 0.7);
    ctx.lineTo(1.0, 8.9 + this.mouseMiddlePress * 0.7);
    ctx.stroke();

    // Subtle L / R legends
    ctx.font = '800 7.4px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = lPress > 0.16 ? '#14161a' : 'rgba(54, 58, 68, 0.48)';
    ctx.fillText('L', 7.0, 12.6 + lPress * 0.8);
    ctx.fillStyle = rPress > 0.16 ? '#ffffff' : 'rgba(54, 58, 68, 0.48)';
    ctx.fillText('R', -7.0, 12.6 + rPress * 0.8);

    // Minimalist micro pink nose-tip dot at front tip
    ctx.fillStyle = '#ee99ad';
    ctx.beginPath();
    ctx.ellipse(0, ry * 0.88, 2.5, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore(); // end clip

    // Crisp outer silhouette stroke
    ctx.strokeStyle = '#292c34';
    ctx.lineWidth = 1.5;
    traceBody(rx, ry);
    ctx.stroke();

    // 4) Sculpted warm-grey round ears with whisper-pink inner hollow
    const drawEar = (sideSign: -1 | 1, pressAmt: number) => {
      ctx.save();
      ctx.translate(sideSign * rx * 0.80, -ry * 0.08 + pressAmt * 1.4);
      ctx.rotate(sideSign * (0.42 + pressAmt * 0.14));
      ctx.fillStyle = '#c2c6d0';
      ctx.beginPath();
      ctx.ellipse(0, 0, 7.6, 6.7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#292c34';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = '#ebb5c2';
      ctx.beginPath();
      ctx.ellipse(0, 0.4, 4.4, 3.8, 0, 0, Math.PI * 2);
      ctx.fill();

      if (pressAmt > 0.10) {
        ctx.strokeStyle = sideSign > 0 ? colors.left : colors.right;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(0, 0, 8.1, 7.2, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawEar(-1, rPress);
    drawEar(1, lPress);

    ctx.restore();
  }

  private drawKeyboard(ctx: CanvasRenderingContext2D): void {
    const layout = getKeyboardLayout(this.keyboardLayout);
    const isCatFacing = this.keyboardOrientation === 'cat';
    const mac = layout.id === 'macbook';
    const isFoundationRgb = this.isFoundationRgbKeyboard() && !mac;
    const finish = macbookFinishes[this.whiteKeyboard ? 'white' : 'black'];
    const isDenseLayout = this.keyboardLayout === '108' || this.keyboardLayout === '98';
    const padX = 7;
    const padY = 6;
    const innerW = this.kbWidth - padX * 2;
    const innerH = this.kbHeight - padY * 2;

    ctx.save();
    ctx.translate(this.kbCenterX, this.kbCenterY + this.kbBounce * 1.1 + this.deskHopY);
    ctx.rotate(this.kbTiltRad);

    // True 3D desk trapezoid perspective: far edge (top) is narrower, near edge (bottom) is wider,
    // cleanly re-projected for BOTH cat-facing (Spacebar at narrow top) and viewer-facing (Esc/F-row at narrow top)!
    const topHalfW = (this.kbWidth * this.deskWidthScale(-this.kbHeight / 2)) / 2;
    const botHalfW = (this.kbWidth * this.deskWidthScale(this.kbHeight / 2)) / 2;
    const halfH = this.kbHeight / 2;
    const rowH = innerH / layout.totalRows;
    const unitW = innerW / layout.totalUnits;
    const gap = isDenseLayout ? 0.85 : 0.9;

    const drawSingleKey = (
      targetCtx: CanvasRenderingContext2D,
      key: KeySpec,
      press: number,
      isTailSelected: boolean,
      isTailHovered: boolean,
      pickerAccentTop: string,
      pickerAccentSide: string,
    ) => {
      const rY = key.rowY ?? key.row;
      const rSpan = key.rowSpan ?? 1;
      const screenRowTop = isCatFacing ? layout.totalRows - (rY + rSpan) : rY;
      const screenUStart = isCatFacing
        ? layout.totalUnits - (key.uStart + key.uWidth)
        : key.uStart;

      const rowCenterFrac = (screenRowTop + rSpan * 0.5) / layout.totalRows;
      const depthScale = 0.94 + rowCenterFrac * 0.09;

      const rawX = -innerW / 2 + screenUStart * unitW + gap * 0.5;
      const rawW = key.uWidth * unitW - gap;
      const x = rawX * depthScale;
      const w = rawW * depthScale;
      const y = -innerH / 2 + screenRowTop * rowH + gap * 0.5 + press * 2.0;
      const h = rSpan * rowH - gap - 0.8;

      if (isFoundationRgb) {
        if (
          this.keyboardLayout === '98' &&
          (key.id === 'ins' || key.id === 'del' || key.id === 'pgup' || key.id === 'pgdn')
        ) {
          return;
        }
        const hue = (((key.uStart + key.uWidth * 0.5) / layout.totalUnits) * 260 + 95 + this.foundationRgbPhase * 32) % 360;
        let fTopColor: string;
        let fSideColor: string;
        if (press > 0.14) {
          fTopColor = `hsl(${hue.toFixed(0)}, 92%, 86%)`;
          fSideColor = `hsl(${hue.toFixed(0)}, 75%, 68%)`;
        } else if (isTailSelected) {
          fTopColor = '#ff9ec2';
          fSideColor = '#d66e98';
        } else {
          fTopColor = '#fdf9f2';
          fSideColor = '#e6d7c3';
        }

        if (press > 0.08) {
          targetCtx.save();
          targetCtx.fillStyle = `hsla(${hue.toFixed(0)}, 95%, 72%, ${(0.55 * press).toFixed(2)})`;
          this.roundRect(targetCtx, x - 1.1, y - 0.9, w + 2.2, h + 2.4, 2.8);
          targetCtx.fill();
          targetCtx.restore();
        }

        targetCtx.fillStyle = fSideColor;
        this.roundRect(targetCtx, x, y + 1.35, w, h, 2.4);
        targetCtx.fill();

        targetCtx.fillStyle = fTopColor;
        this.roundRect(targetCtx, x, y, w, h - 0.85, 2.4);
        targetCtx.fill();

        targetCtx.strokeStyle = press > 0.14 ? 'rgba(255,255,255,0.85)' : 'rgba(255, 252, 246, 0.90)';
        targetCtx.lineWidth = 0.55;
        this.roundRect(targetCtx, x + 0.35, y + 0.3, w - 0.7, h - 1.45, 2.0);
        targetCtx.stroke();

        const legend = key.id === 'space' ? (isTailSelected ? '␣' : '') : key.id === 'esc' ? 'Esc' : key.label;
        if (legend) {
          const isWideWord = legend.length >= 3;
          const fontSize = isDenseLayout
            ? isWideWord
              ? 4.9
              : legend.length === 2
                ? 5.7
                : 7.0
            : isWideWord
              ? 5.5
              : legend.length === 2
                ? 6.3
                : 7.6;
          targetCtx.save();
          targetCtx.translate(x + w * 0.5, y + (h - 0.85) * 0.50);
          if (isCatFacing) {
            targetCtx.rotate(Math.PI);
          }
          targetCtx.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
          targetCtx.fillStyle = press > 0.14 || isTailSelected ? '#5a2c3e' : '#7b6554';
          targetCtx.textAlign = 'center';
          targetCtx.textBaseline = 'middle';
          targetCtx.fillText(legend, 0, 0);
          targetCtx.restore();
        }
        return;
      }

      let topColor = mac ? finish.top : '#f8f8f5';
      let sideColor = mac ? finish.side : '#d0d2cc';
      if (press > 0.14) {
        topColor = this.customSkin
          ? this.customSkin.accentColor
          : this.catBreed === 'dafeiyu'
            ? '#5cc8ff'
            : this.catBreed === 'ragdoll'
              ? '#7ac7ff'
              : '#d2f244';
        sideColor = this.customSkin
          ? this.customSkin.accentSideColor
          : this.catBreed === 'dafeiyu'
            ? '#2563eb'
            : this.catBreed === 'ragdoll'
              ? '#4690d8'
              : '#8cb014';
      } else if (isTailSelected) {
        topColor = pickerAccentTop;
        sideColor = pickerAccentSide;
      } else if (key.accent === 'orange') {
        topColor = '#f4a524';
        sideColor = '#c27a10';
      } else if (key.accent === 'mod') {
        topColor = '#efefeb';
        sideColor = '#c7c9c3';
      }

      // When overdrawing an animated key onto the cached base, paint the inner keybed strip behind it
      if (press > 0.01) {
        targetCtx.fillStyle = mac ? finish.plate : '#d4d6d1';
        targetCtx.fillRect(x - 0.4, -innerH / 2 + screenRowTop * rowH + gap * 0.5 - 0.4, w + 0.8, h + 3.8);
      }

      targetCtx.fillStyle = sideColor;
      this.roundRect(targetCtx, x, y + 1.4, w, h, 1.8);
      targetCtx.fill();

      targetCtx.fillStyle = topColor;
      this.roundRect(targetCtx, x, y, w, h - 0.9, 1.8);
      targetCtx.fill();

      if (isTailHovered) {
        targetCtx.save();
        targetCtx.strokeStyle = isTailSelected ? '#111214' : pickerAccentTop;
        targetCtx.lineWidth = 1.65;
        this.roundRect(targetCtx, x - 0.3, y - 0.3, w + 0.6, h - 0.3, 2.0);
        targetCtx.stroke();
        targetCtx.restore();
      } else if (isTailSelected) {
        targetCtx.save();
        targetCtx.strokeStyle = 'rgba(17, 18, 20, 0.55)';
        targetCtx.lineWidth = 0.85;
        this.roundRect(targetCtx, x + 0.25, y + 0.25, w - 0.5, h - 1.4, 1.6);
        targetCtx.stroke();
        targetCtx.restore();
      }

      if (mac) {
        targetCtx.save();
        targetCtx.translate(x + w / 2, y + (h - 0.9) / 2);
        paintMacBookLegend(
          targetCtx,
          key,
          w,
          h - 0.9,
          isCatFacing,
          press > 0.14 || isTailSelected ? '#111214' : finish.ink,
        );
        targetCtx.restore();
        return;
      }

      const legend = key.id === 'space' ? (isTailSelected ? '␣' : '') : key.id === 'esc' ? 'Esc' : key.label;
      if (legend) {
        const isWideWord = legend.length >= 3;
        const fontSize = isDenseLayout
          ? isWideWord
            ? 5.0
            : legend.length === 2
              ? 5.8
              : 7.2
          : isWideWord
            ? 5.6
            : legend.length === 2
              ? 6.4
              : 7.8;
        targetCtx.save();
        targetCtx.translate(x + w * 0.5, y + (h - 0.9) * 0.50);
        if (isCatFacing) {
          targetCtx.rotate(Math.PI);
        }
        targetCtx.font = `700 ${fontSize}px "Segoe UI", system-ui, sans-serif`;
        targetCtx.fillStyle = press > 0.14 || isTailSelected
          ? '#111214'
          : key.accent === 'orange'
            ? '#ffffff'
            : '#2c2f36';
        targetCtx.textAlign = 'center';
        targetCtx.textBaseline = 'middle';
        targetCtx.fillText(legend, 0, 0);
        targetCtx.restore();
      }
    };

    const pickerAccentTop =
      isFoundationRgb
        ? '#ff9ec2'
        : this.catBreed === 'dafeiyu'
          ? '#5cc8ff'
          : this.catBreed === 'ragdoll'
            ? '#7ac7ff'
            : '#c8f538';
    const pickerAccentSide =
      isFoundationRgb
        ? '#d86e96'
        : this.catBreed === 'dafeiyu'
          ? '#2563eb'
          : this.catBreed === 'ragdoll'
            ? '#4690d8'
            : '#8cb014';

    if (isFoundationRgb) {
      ctx.save();
      if (!this.chromaKeyBg && !this.isMacDesktop) {
        ctx.shadowColor = 'rgba(82, 58, 38, 0.30)';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 4.5;
      }
      ctx.fillStyle = '#c8b499';
      this.trapezoidPath(ctx, topHalfW, botHalfW, -halfH + 3.2, halfH + 5.2, 8.2);
      ctx.fill();
      ctx.restore();

      const shellGrad = ctx.createLinearGradient(0, -halfH, 0, halfH);
      shellGrad.addColorStop(0.0, '#f5ead8');
      shellGrad.addColorStop(0.55, '#eee0ca');
      shellGrad.addColorStop(1.0, '#e3d0b5');
      ctx.fillStyle = shellGrad;
      ctx.strokeStyle = this.tailPickerActive ? pickerAccentTop : '#d4bfa2';
      ctx.lineWidth = this.tailPickerActive ? 2.0 : 1.25;
      this.trapezoidPath(ctx, topHalfW, botHalfW, -halfH, halfH, 8.2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 252, 246, 0.72)';
      ctx.lineWidth = 1.0;
      this.trapezoidPath(ctx, topHalfW - 1.2, botHalfW - 1.2, -halfH + 0.9, halfH - 0.9, 7.4);
      ctx.stroke();

      const shift = Math.sin(this.foundationRgbPhase) * 0.06;
      const rgbPlate = ctx.createLinearGradient(-botHalfW + 8, 0, botHalfW - 8, 0);
      rgbPlate.addColorStop(0.0, '#a4f56b');
      rgbPlate.addColorStop(Math.max(0.12, Math.min(0.32, 0.22 + shift)), '#ffc668');
      rgbPlate.addColorStop(Math.max(0.38, Math.min(0.62, 0.50 + shift)), '#ff82c4');
      rgbPlate.addColorStop(Math.max(0.66, Math.min(0.84, 0.76 + shift)), '#ba8aff');
      rgbPlate.addColorStop(1.0, '#72c8ff');
      ctx.fillStyle = rgbPlate;
      this.trapezoidPath(ctx, topHalfW - 4.6, botHalfW - 4.6, -halfH + 3.8, halfH - 3.8, 4.6);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 248, 240, 0.28)';
      this.trapezoidPath(ctx, topHalfW - 4.6, botHalfW - 4.6, -halfH + 3.8, halfH - 3.8, 4.6);
      ctx.fill();

      const selectedTailKeys = this.tailPickerSelection ?? this.tailKeyIdSet;
      for (const key of layout.keys) {
        const anim = this.keyAnims.get(key.id);
        const press = anim ? anim.pressAmount : 0;
        const isTailSelected = this.tailPickerActive && selectedTailKeys.has(key.id);
        const isTailHovered = this.tailPickerActive && this.tailPickerHoverId === key.id;
        drawSingleKey(ctx, key, press, isTailSelected, isTailHovered, pickerAccentTop, pickerAccentSide);
      }

      if (this.keyboardLayout === '98') {
        const rY = 0;
        const screenRowTop = isCatFacing ? layout.totalRows - 1 : rY;
        const rowCenterFrac = (screenRowTop + 0.5) / layout.totalRows;
        const depthScale = 0.94 + rowCenterFrac * 0.09;

        const oledUStart = isCatFacing ? layout.totalUnits - (15.5 + 2.72) : 15.5;
        const knobUStart = isCatFacing ? layout.totalUnits - (18.42 + 1.08) : 18.42;

        const ox = (-innerW / 2 + oledUStart * unitW + 0.6) * depthScale;
        const ow = (2.72 * unitW - 1.2) * depthScale;
        const oy = -innerH / 2 + screenRowTop * rowH + 0.4;
        const oh = rowH - 1.4;

        ctx.save();
        ctx.fillStyle = '#d3bea2';
        this.roundRect(ctx, ox - 0.8, oy - 0.5, ow + 1.6, oh + 1.4, 3.6);
        ctx.fill();

        const oledGrad = ctx.createLinearGradient(ox, oy, ox, oy + oh);
        oledGrad.addColorStop(0, '#181c26');
        oledGrad.addColorStop(1, '#0c0e14');
        ctx.fillStyle = oledGrad;
        this.roundRect(ctx, ox, oy, ow, oh, 3.0);
        ctx.fill();

        ctx.save();
        ctx.translate(ox + ow * 0.5, oy + oh * 0.5);
        if (isCatFacing) ctx.rotate(Math.PI);
        const pulse = 0.72 + 0.28 * Math.sin(this.foundationRgbPhase * 2.2);
        ctx.font = '700 4.6px "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = `rgba(220, 242, 255, ${pulse.toFixed(2)})`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('Win', -ow * 0.42, -oh * 0.16);
        ctx.fillStyle = '#8ef5c4';
        ctx.fillText('100%', -ow * 0.42, oh * 0.22);

        const bx = ow * 0.14;
        const by = -oh * 0.20;
        const bw = Math.max(8, ow * 0.24);
        const bh = Math.max(4.2, oh * 0.40);
        ctx.strokeStyle = 'rgba(214, 238, 255, 0.88)';
        ctx.lineWidth = 0.7;
        this.roundRect(ctx, bx, by, bw, bh, 1.0);
        ctx.stroke();
        ctx.fillStyle = '#7bf0b8';
        ctx.fillRect(bx + 1.1, by + 1.0, bw - 2.4, bh - 2.0);
        ctx.restore();
        ctx.restore();

        const kx = (-innerW / 2 + (knobUStart + 0.54) * unitW) * depthScale;
        const ky = oy + oh * 0.5;
        const kr = Math.min(oh * 0.54, unitW * 0.54 * depthScale);

        ctx.save();
        ctx.translate(kx, ky);
        ctx.fillStyle = 'rgba(92, 68, 46, 0.34)';
        ctx.beginPath();
        ctx.arc(0, 1.1, kr + 0.4, 0, Math.PI * 2);
        ctx.fill();

        const rimGrad = ctx.createLinearGradient(-kr, -kr, kr, kr);
        rimGrad.addColorStop(0, '#fffaf2');
        rimGrad.addColorStop(0.5, '#d5bfa2');
        rimGrad.addColorStop(1, '#9f8769');
        ctx.fillStyle = rimGrad;
        ctx.beginPath();
        ctx.arc(0, 0, kr, 0, Math.PI * 2);
        ctx.fill();

        const capGrad = ctx.createRadialGradient(-kr * 0.25, -kr * 0.25, 0.5, 0, 0, kr * 0.82);
        capGrad.addColorStop(0, '#fffdf9');
        capGrad.addColorStop(1, '#efe2cf');
        ctx.fillStyle = capGrad;
        ctx.beginPath();
        ctx.arc(0, 0, kr * 0.80, 0, Math.PI * 2);
        ctx.fill();

        ctx.rotate(this.foundationKnobAngle);
        ctx.fillStyle = '#b49a7a';
        ctx.beginPath();
        ctx.arc(0, -kr * 0.48, 1.05, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (!this.tailPickerActive) {
      // Cache the entire static keyboard (chassis + Gaussian shadowBlur + all 65/108 unpressed keycaps & legends)
      // on an offscreen canvas so each active frame is just 1 drawImage() + 0-3 pressed keys!
      const { uniformScale } = this.getViewportTransform();
      const maxCacheScale = this.isMacDesktop ? 1.5 : 2;
      const cacheScale = this.isMacDesktop
        ? Math.min(maxCacheScale, Math.max(0.75, Math.ceil(uniformScale * 4) / 4))
        : Math.min(maxCacheScale, Math.max(1.5, Math.ceil(uniformScale * 2) / 2));
      const padMargin = 20;
      const cacheLogW = Math.ceil(botHalfW * 2 + padMargin * 2);
      const cacheLogH = Math.ceil(this.kbHeight + padMargin * 2);
      const nextKey = `${this.keyboardLayout}|${this.whiteKeyboard}|${this.keyboardOrientation}|${this.kbWidth}|${this.kbHeight}|${cacheScale}|${this.chromaKeyBg ? 1 : 0}`;

      if (!this.kbCacheCanvas || this.kbCacheKey !== nextKey) {
        if (!this.kbCacheCanvas) this.kbCacheCanvas = document.createElement('canvas');
        const nextCacheW = Math.round(cacheLogW * cacheScale);
        const nextCacheH = Math.round(cacheLogH * cacheScale);
        if (this.kbCacheCanvas.width !== nextCacheW || this.kbCacheCanvas.height !== nextCacheH) {
          this.kbCacheCanvas.width = nextCacheW;
          this.kbCacheCanvas.height = nextCacheH;
        }
        const cg = this.isMacDesktop
          ? (this.kbCacheCanvas.getContext('2d', { alpha: true, willReadFrequently: true }) ??
              this.kbCacheCanvas.getContext('2d'))
          : this.kbCacheCanvas.getContext('2d');
        if (cg) {
          cg.clearRect(0, 0, this.kbCacheCanvas.width, this.kbCacheCanvas.height);
          cg.save();
          cg.scale(cacheScale, cacheScale);
          cg.translate(cacheLogW * 0.5, cacheLogH * 0.5);

          cg.save();
          if (!this.chromaKeyBg) {
            cg.shadowColor = 'rgba(0, 0, 0, 0.34)';
            cg.shadowBlur = 11;
            cg.shadowOffsetY = 5;
          }
          cg.fillStyle = '#191a1e';
          this.trapezoidPath(cg, topHalfW, botHalfW, -halfH + 3.5, halfH + 5.5, 6.5);
          cg.fill();
          cg.restore();

          cg.fillStyle = mac ? finish.shell : '#24262c';
          cg.strokeStyle = '#363840';
          cg.lineWidth = 1.1;
          this.trapezoidPath(cg, topHalfW, botHalfW, -halfH, halfH, 6.5);
          cg.fill();
          cg.stroke();

          cg.fillStyle = mac ? finish.plate : '#d4d6d1';
          this.trapezoidPath(cg, topHalfW - 5, botHalfW - 5, -halfH + 4, halfH - 4, 3.5);
          cg.fill();

          for (const key of layout.keys) {
            drawSingleKey(cg, key, 0, false, false, pickerAccentTop, pickerAccentSide);
          }
          cg.restore();
          this.kbCacheKey = nextKey;
        }
      }

      if (this.kbCacheCanvas) {
        ctx.drawImage(this.kbCacheCanvas, -cacheLogW * 0.5, -cacheLogH * 0.5, cacheLogW, cacheLogH);
        for (const key of layout.keys) {
          const anim = this.keyAnims.get(key.id);
          const press = anim ? anim.pressAmount : 0;
          if (press > 0.01) {
            drawSingleKey(ctx, key, press, false, false, pickerAccentTop, pickerAccentSide);
          }
        }
      }
    } else {
      // Interactive tail-picker mode: draw live highlights & hover outlines
      ctx.save();
      if (!this.chromaKeyBg && !this.isMacDesktop) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.34)';
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowOffsetY = 5;
      }
      ctx.fillStyle = '#191a1e';
      this.trapezoidPath(ctx, topHalfW, botHalfW, -halfH + 3.5, halfH + 5.5, 6.5);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = mac ? finish.shell : '#24262c';
      ctx.strokeStyle = pickerAccentTop;
      ctx.lineWidth = 2.0;
      this.trapezoidPath(ctx, topHalfW, botHalfW, -halfH, halfH, 6.5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = mac ? finish.plate : '#d4d6d1';
      this.trapezoidPath(ctx, topHalfW - 5, botHalfW - 5, -halfH + 4, halfH - 4, 3.5);
      ctx.fill();

      const selectedTailKeys = this.tailPickerSelection ?? this.tailKeyIdSet;
      for (const key of layout.keys) {
        const anim = this.keyAnims.get(key.id);
        const press = anim ? anim.pressAmount : 0;
        const isTailSelected = selectedTailKeys.has(key.id);
        const isTailHovered = this.tailPickerHoverId === key.id;
        drawSingleKey(ctx, key, press, isTailSelected, isTailHovered, pickerAccentTop, pickerAccentSide);
      }
    }

    if (this.privacyClose > 0.08) {
      ctx.save();
      ctx.globalAlpha = this.privacyClose;
      ctx.fillStyle = 'rgba(15, 20, 32, 0.74)';
      this.trapezoidPath(ctx, topHalfW - 2, botHalfW - 2, -halfH + 1.5, halfH - 1.5, 5.5);
      ctx.fill();
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.font = '700 11.5px "Segoe UI", "PingFang SC", "Microsoft YaHei", "Yu Gothic UI", "Malgun Gothic", "Noto Sans", sans-serif';
      ctx.fillStyle = '#fbcfe8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const dots = performance.now() - this.privacyTypingAt < 350 ? ' • • •' : '';
      const label = t(
        this.catBreed === 'dafeiyu' ? 'privacy.keys_hidden_dafeiyu' : 'privacy.keys_hidden',
      );
      ctx.fillText(label + dots, 0, 0, Math.max(80, topHalfW * 1.88));
      ctx.restore();
    }

    ctx.restore();
  }

  /**
   * True-scale plush velvety cat arm & chubby rounded paw ball (1:1 match to reference photo & 8.3s / 13.2s / 31.0s!)
   */
  private drawPlumpCatArm(
    ctx: CanvasRenderingContext2D,
    side: 'left' | 'right',
    sx: number,
    sy: number,
    px: number,
    py: number,
    squash: number,
    withCrease: boolean,
    isSmear = false,
  ): void {
    const dx = px - sx;
    const dy = py - sy;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;

    const wristDist = Math.max(6, len - 8);
    const wx = sx + ux * wristDist;
    const wy = sy + uy * wristDist;

    // Cute chubby plush proportions!
    const rShoulder = 15.0;
    const rWrist = 10.6;
    const pawRx = 14.8 * (1 + squash * 0.14);
    const pawRy = 12.0 * (1 - squash * 0.12);

    if (this.customSkin) {
      this.drawCustomPlumpArm(ctx, this.customSkin, side, sx, sy, px, py, squash, withCrease, isSmear);
      return;
    }

    const isRagdoll = this.catBreed === 'ragdoll';
    ctx.save();

    // Subtle organic plush kitten-arm bow (avoids stiff straight broomstick look!)
    const bowSide = side === 'left' ? -1 : 1;
    const bowAmp = Math.min(7.5, len * 0.052);
    const midX = (sx + wx) * 0.5 + bowSide * bowAmp * Math.abs(uy);
    const midY = (sy + wy) * 0.5 + bowAmp * 0.45 * Math.abs(ux);

    if (isRagdoll) {
      // Seamless pure creamy snow-white Ragdoll mitten arm melting smoothly out of the white chest!
      // Tapered snow-white arm silhouette (NO dark shadow smudge over the white chest!)
      const traceArmPath = () => {
        ctx.beginPath();
        ctx.moveTo(sx + nx * rShoulder, sy + ny * rShoulder);
        ctx.quadraticCurveTo(
          midX + nx * (rShoulder * 0.86),
          midY + ny * (rShoulder * 0.86),
          wx + nx * rWrist,
          wy + ny * rWrist,
        );
        ctx.lineTo(wx - nx * rWrist, wy - ny * rWrist);
        ctx.quadraticCurveTo(
          midX - nx * (rShoulder * 0.86),
          midY - ny * (rShoulder * 0.86),
          sx - nx * rShoulder,
          sy - ny * rShoulder,
        );
        ctx.closePath();
      };
      traceArmPath();
      this.fillPathWithLinearGradient(
        ctx,
        sx,
        sy,
        px,
        py,
        isSmear ? 'ragdoll:arm:smear' : 'ragdoll:arm:solid',
        isSmear
          ? [
              [0.0, 'rgba(249, 246, 239, 0.0)'],
              [0.45, 'rgba(249, 246, 239, 0.0)'],
              [0.75, 'rgba(249, 246, 239, 0.58)'],
              [1.0, 'rgba(252, 250, 244, 0.85)'],
            ]
          : [
              [0.0, 'rgba(226, 219, 208, 0.0)'],
              [0.11, 'rgba(232, 226, 216, 1.0)'],
              [0.32, '#f5f1e8'],
              [0.62, '#f9f6ef'],
              [1.0, '#fcfaf4'],
            ],
      );

      // Signature unique marking from user's real Ragdoll photo: adorable warm taupe-brown oval patch on viewer's RIGHT front forearm!
      if (!isSmear && side === 'right' && len > 26) {
        ctx.save();
        traceArmPath();
        ctx.clip();
        const spotX = sx + ux * (len * 0.64) + nx * 2.0;
        const spotY = sy + uy * (len * 0.64) + ny * 2.0;
        const armAngle = Math.atan2(dy, dx);
        ctx.fillStyle = 'rgba(134, 118, 102, 0.84)';
        if (!this.isMacDesktop) {
          ctx.shadowColor = 'rgba(134, 118, 102, 0.45)';
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
        }
        ctx.beginPath();
        ctx.ellipse(spotX, spotY, Math.min(13.5, len * 0.16), 8.2, armAngle, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Soft subtle contact shadow ONLY under the plump round white mitten paw ball
      ctx.save();
      if (!isSmear && !this.chromaKeyBg && !this.isMacDesktop) {
        ctx.shadowColor = 'rgba(46, 38, 30, 0.22)';
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowOffsetY = 1.5;
      }
      ctx.fillStyle = '#fcfaf4';
      ctx.beginPath();
      ctx.ellipse(px, py, pawRx, pawRy, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (!isSmear) {
        // Refined warm-taupe arm side strokes that fade gently in ONLY near lower torso/forearm (exact de Casteljau curve!)
        ctx.lineWidth = 1.65;
        ctx.lineCap = 'round';
        const startFrac = withCrease ? 0.22 : 0.18;
        for (const sgn of [-1, 1]) {
          const p0x = sx + nx * sgn * rShoulder;
          const p0y = sy + ny * sgn * rShoulder;
          const p1x = midX + nx * sgn * (rShoulder * 0.86);
          const p1y = midY + ny * sgn * (rShoulder * 0.86);
          const p2x = wx + nx * sgn * rWrist;
          const p2y = wy + ny * sgn * rWrist;

          const q0x = p0x + (p1x - p0x) * startFrac;
          const q0y = p0y + (p1y - p0y) * startFrac;
          const q1x = p1x + (p2x - p1x) * startFrac;
          const q1y = p1y + (p2y - p1y) * startFrac;
          const esx = q0x + (q1x - q0x) * startFrac;
          const esy = q0y + (q1y - q0y) * startFrac;

          ctx.beginPath();
          ctx.moveTo(esx, esy);
          ctx.quadraticCurveTo(q1x, q1y, p2x, p2y);
          this.strokePathWithLinearGradient(
            ctx,
            esx,
            esy,
            p2x,
            p2y,
            'ragdoll:armEdge',
            [
              [0.0, 'rgba(93, 81, 72, 0.0)'],
              [0.28, 'rgba(93, 81, 72, 0.74)'],
              [1.0, 'rgba(93, 81, 72, 0.90)'],
            ],
            12,
          );
        }

        // Crisp rounded mitten paw outline arc so the white paw reads clearly against white keyboard keys!
        const pawAng = Math.atan2(dy, dx);
        ctx.strokeStyle = 'rgba(93, 81, 72, 0.92)';
        ctx.beginPath();
        ctx.ellipse(px, py, pawRx, pawRy, 0, pawAng - Math.PI * 0.62, pawAng + Math.PI * 0.62);
        ctx.stroke();
      }

      ctx.restore();
      return;
    }

    // Arm silhouette tapering gently from shoulder to wrist
    ctx.beginPath();
    ctx.moveTo(sx + nx * rShoulder, sy + ny * rShoulder);
    ctx.quadraticCurveTo(
      midX + nx * (rShoulder * 0.86),
      midY + ny * (rShoulder * 0.86),
      wx + nx * rWrist,
      wy + ny * rWrist,
    );
    ctx.lineTo(wx - nx * rWrist, wy - ny * rWrist);
    ctx.quadraticCurveTo(
      midX - nx * (rShoulder * 0.86),
      midY - ny * (rShoulder * 0.86),
      sx - nx * rShoulder,
      sy - ny * rShoulder,
    );
    ctx.closePath();
    if (isSmear) {
      this.fillPathWithLinearGradient(ctx, sx, sy, px, py, 'black:armSmear', [
        [0.0, 'rgba(20, 19, 20, 0.0)'],
        [0.40, 'rgba(20, 19, 20, 0.0)'],
        [0.72, 'rgba(20, 19, 20, 0.65)'],
        [1.0, 'rgba(20, 19, 20, 1.0)'],
      ]);
    } else {
      ctx.fillStyle = '#141314';
      ctx.fill();
    }

    // Seamless shoulder merge (not needed on smears)
    if (!isSmear) {
      ctx.beginPath();
      ctx.arc(sx, sy, rShoulder, 0, Math.PI * 2);
      ctx.fill();
    }

    // Plump, soft rounded black velvet paw ball pressing firmly onto the key!
    ctx.fillStyle = '#141314';
    ctx.beginPath();
    ctx.ellipse(px, py, pawRx, pawRy, 0, 0, Math.PI * 2);
    ctx.fill();

    if (!this.isMacDesktop) {
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
    }

    // Clean crisp subtle light-grey side separation lines ONLY where the arm crosses the black body (exact 2.2s / 8.3s / 13.2s!)
    if (!isSmear && withCrease && len > 28) {
      const startFrac = 0.18;
      const endFrac = 0.72;
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      for (const sgn of [-1, 1]) {
        const csx = sx + ux * (len * startFrac) + nx * sgn * (rShoulder * 0.86);
        const csy = sy + uy * (len * startFrac) + ny * sgn * (rShoulder * 0.86);
        const cex = sx + ux * (len * endFrac) + nx * sgn * (rWrist * 1.02);
        const cey = sy + uy * (len * endFrac) + ny * sgn * (rWrist * 1.02);

        ctx.beginPath();
        ctx.moveTo(csx, csy);
        ctx.lineTo(cex, cey);
        this.strokePathWithLinearGradient(
          ctx,
          csx,
          csy,
          cex,
          cey,
          'black:armCrease',
          [
            [0.0, 'rgba(216, 218, 222, 0.0)'],
            [0.22, 'rgba(216, 218, 222, 0.65)'],
            [0.84, 'rgba(216, 218, 222, 0.56)'],
            [1.0, 'rgba(216, 218, 222, 0.0)'],
          ],
          12,
        );
      }
    }

    ctx.restore();
  }

  /**
   * Real 2-segment articulated bent kitten arm (shoulder -> elbow -> curled plump paw on chest!)
   * Matches original video 8.3s (left paw), 10.6s (both paws), 23.2s, 26.2s!
   */
  private drawBentCurledArm(ctx: CanvasRenderingContext2D, paw: PawState, breath: number, alpha: number): void {
    const sh = this.getLiveShoulder(paw, breath);
    const cp = this.getLiveCurledPawPos(paw, breath);
    const sign = paw.side === 'left' ? -1 : 1;
    // Natural elbow bends slightly outward & down below shoulder before forearm curves inward-up!
    const elbowX = sh.x + sign * 8;
    const elbowY = cp.y + 8;

    if (this.customSkin) {
      this.drawCustomBentArm(ctx, this.customSkin, paw, breath, alpha);
      return;
    }

    const isRagdoll = this.catBreed === 'ragdoll';
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Continuous bent velvety arm + plump curled paw
    ctx.strokeStyle = isRagdoll ? '#f6f2ea' : '#141314';
    ctx.lineWidth = 20;
    ctx.beginPath();
    ctx.moveTo(sh.x, sh.y);
    ctx.quadraticCurveTo(elbowX, elbowY, cp.x, cp.y);
    ctx.stroke();

    // Signature warm taupe-brown patch on viewer's RIGHT curled forearm too!
    if (isRagdoll && paw.side === 'right') {
      ctx.save();
      ctx.fillStyle = 'rgba(134, 118, 102, 0.78)';
      ctx.beginPath();
      ctx.ellipse((elbowX + cp.x) * 0.5 + 2, (elbowY + cp.y) * 0.5 + 1, 7.5, 5.2, -0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.fillStyle = isRagdoll ? '#fcfaf4' : '#141314';
    ctx.beginPath();
    ctx.ellipse(cp.x, cp.y, 12.5, 11.0, sign * 0.2, 0, Math.PI * 2);
    ctx.fill();

    // Clear crisp contour along the bent curled forearm & kitten paw
    ctx.lineWidth = isRagdoll ? 1.65 : 1.4;
    ctx.beginPath();
    ctx.moveTo(elbowX + sign * 8, elbowY - 16);
    ctx.quadraticCurveTo(elbowX + sign * 4, elbowY + 12, cp.x + sign * 2, cp.y + 10);
    ctx.quadraticCurveTo(cp.x - sign * 11, cp.y + 8, cp.x - sign * 12, cp.y - 4);
    this.strokePathWithLinearGradient(
      ctx,
      elbowX,
      elbowY - 12,
      cp.x,
      cp.y + 12,
      isRagdoll ? 'ragdoll:bentOutline' : 'black:bentOutline',
      isRagdoll
        ? [
            [0.0, 'rgba(93, 81, 72, 0.0)'],
            [0.28, 'rgba(93, 81, 72, 0.68)'],
            [0.86, 'rgba(93, 81, 72, 0.78)'],
            [1.0, 'rgba(93, 81, 72, 0.35)'],
          ]
        : [
            [0.0, 'rgba(214, 216, 220, 0.0)'],
            [0.30, 'rgba(214, 216, 220, 0.65)'],
            [0.85, 'rgba(220, 222, 226, 0.72)'],
            [1.0, 'rgba(220, 222, 226, 0.25)'],
          ],
      8,
    );

    ctx.restore();
  }

  private drawPaw(ctx: CanvasRenderingContext2D, paw: PawState, breath: number): void {
    // 1) Seated idle vertical front legs (EXACT 4 clean lines of ORIG 0.3s!) OR planted diagonal supporting leg (ORIG 2.2s!)
    if (paw.idleWeight > 0.05) {
      ctx.save();
      ctx.globalAlpha = paw.idleWeight;

      if (paw.side === 'right' && this.leftPaw.mode === 'mouse') {
        const sh = this.getLiveShoulder(paw, breath);
        const baseSp = this.spinePoint(1.0, breath);
        this.drawPlumpCatArm(ctx, 'right', sh.x, sh.y + 4, baseSp.x + 30, baseSp.y - 2, 0, true);
      } else {
        // Exact 4-line seated leg silhouette from ORIG 0.3s (outer curved leg line + crisp inner center-gap line!)
        const topSp = this.spinePoint(0.66, breath);
        const midSp = this.spinePoint(0.84, breath);
        const botSp = this.spinePoint(1.0, breath);
        const sign = paw.side === 'left' ? -1 : 1;

        const outerTopX = topSp.x + sign * 41;
        const outerBotX = botSp.x + sign * 35;
        const innerTopX = topSp.x + sign * 6.5;
        const innerBotX = botSp.x + sign * 9.5;

        if (this.customSkin) {
          this.drawCustomIdleLegDetails(ctx, this.customSkin, paw, topSp, midSp, botSp, sign, outerTopX, outerBotX, innerTopX, innerBotX);
        } else {
          // Signature warm taupe-brown oval leg patch on viewer's RIGHT seated front leg (1:1 match to user's real Ragdoll!)
          const isRagdoll = this.catBreed === 'ragdoll';
          if (isRagdoll && paw.side === 'right') {
            ctx.save();
            ctx.fillStyle = '#968579';
            ctx.beginPath();
            ctx.ellipse(midSp.x + 21, midSp.y + 12, 9.5, 13.5, 0.22, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          // Crisp subtle outer leg curve & inner leg-gap line (4 total lines across both legs — exact ORIG 0.3s!)
          ctx.lineWidth = isRagdoll ? 1.55 : 1.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          // Outer front-leg separation line (gently curves inward toward paw!)
          ctx.moveTo(outerTopX, topSp.y);
          ctx.quadraticCurveTo(midSp.x + sign * 41, midSp.y, outerBotX, botSp.y - 1);
          // Inner front-leg gap line (tapers slightly outward toward paws, exact inverted narrow V from ORIG 0.3s!)
          ctx.moveTo(innerTopX, topSp.y + 10);
          ctx.lineTo(innerBotX, botSp.y - 1);
          this.strokePathWithLinearGradient(
            ctx,
            topSp.x,
            topSp.y,
            botSp.x,
            botSp.y,
            isRagdoll ? 'ragdoll:idleLeg' : 'black:idleLeg',
            isRagdoll
              ? [
                  [0.0, 'rgba(154, 137, 125, 0.0)'],
                  [0.18, 'rgba(154, 137, 125, 0.72)'],
                  [0.92, 'rgba(154, 137, 125, 0.76)'],
                  [1.0, 'rgba(154, 137, 125, 0.32)'],
                ]
              : [
                  [0.0, 'rgba(210, 212, 216, 0.0)'],
                  [0.18, 'rgba(210, 212, 216, 0.64)'],
                  [0.92, 'rgba(210, 212, 216, 0.62)'],
                  [1.0, 'rgba(210, 212, 216, 0.25)'],
                ],
            8,
          );
        }
      }
      ctx.restore();
    }

    // 2) Continuous bent articulated curled chest arm (8.3s / 10.6s / 23.2s / 26.2s!)
    if (paw.curlWeight > 0.05) {
      this.drawBentCurledArm(ctx, paw, breath, paw.curlWeight);
    }

    // 3) Plump velvety poking / mouse-holding cat arm!
    const activeArmWeight = Math.max(0, 1 - paw.idleWeight - paw.curlWeight);
    if (activeArmWeight > 0.05) {
      const sh = this.getLiveShoulder(paw, breath);
      const px = paw.pos.x;
      const mouseClickDrop =
        paw.mode === 'mouse'
          ? Math.max(this.mouseLeftPress, this.mouseRightPress, this.mouseMiddlePress) * 1.8
          : 0;
      const py = paw.pos.y + mouseClickDrop;

      ctx.save();
      ctx.globalAlpha = Math.min(1, activeArmWeight * 1.2);

      if (paw.mode !== 'idle' && paw.mode !== 'curled') {
        for (const sm of paw.smears) {
          ctx.save();
          const smearMult = this.customSkin || this.catBreed === 'ragdoll' ? 0.58 : 1.0;
          ctx.globalAlpha = Math.max(0, sm.alpha * activeArmWeight * smearMult);
          this.drawPlumpCatArm(ctx, paw.side, sm.sx, sm.sy, sm.px, sm.py, 0, false, true);
          ctx.restore();
        }
      }

      // Edge-peek paws are drawn flush in screen-border space by drawScreenEdgePeekPaws() (never overlapping eyes/whiskers!)
      if (paw.mode !== 'peek') {
        // Keep mouse-reaching arm pure velvet black in open air (ORIG 2.2s); show subtle separation lines when poking across black torso!
        this.drawPlumpCatArm(
          ctx,
          paw.side,
          sh.x,
          sh.y,
          px,
          py,
          paw.mode === 'privacy' ? 0.24 : paw.impactSquash,
          paw.mode !== 'mouse',
          false,
        );
        if (paw.mode === 'privacy') {
          this.drawPrivacyPawCap(ctx, paw, px, py);
        } else if (paw.mode === 'think') {
          ctx.save();
          ctx.translate(px, py);
          ctx.scale(0.84, 0.84);
          this.drawPrivacyPawCap(ctx, paw, 0, 0);
          ctx.restore();
        }
      }
      ctx.restore();
    }
  }

  /** Crisp plush paw dome + cute curved toe-clefts when covering eyes in Privacy Mode (high contrast on both Black & Light coats!). */
  private drawPrivacyPawCap(ctx: CanvasRenderingContext2D, paw: PawState, px: number, py: number): void {
    const sign = paw.side === 'left' ? -1 : 1;
    const isRagdoll = this.catBreed === 'ragdoll';
    const fill = this.customSkin ? this.customSkin.pawColor : isRagdoll ? '#fcfaf4' : '#141314';
    const isDarkPaw =
      !isRagdoll &&
      (!this.customSkin ||
        (fill.startsWith('#') &&
          fill.length === 7 &&
          parseInt(fill.slice(1, 3), 16) * 0.299 +
            parseInt(fill.slice(3, 5), 16) * 0.587 +
            parseInt(fill.slice(5, 7), 16) * 0.114 <
            115));
    const contourCol = isDarkPaw
      ? this.customSkin?.armCreaseColor || 'rgba(218, 222, 232, 0.58)'
      : this.customSkin
        ? this.customSkin.pawOutlineColor || this.customSkin.outlineColor || 'rgba(80, 68, 60, 0.72)'
        : 'rgba(93, 81, 72, 0.78)';

    ctx.save();
    ctx.translate(px, py);
    // Tilt paws slightly inward toward the bridge of the nose like a shy kitten cupping its eyes!
    ctx.rotate(-sign * 0.18);

    const rx = 18.2;
    const ry = 15.2;
    ctx.fillStyle = isDarkPaw && !this.customSkin ? '#1c1c21' : fill;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();

    // Soft crisp top/side paw silhouette arc so the paws clearly stand out even over dark fur
    ctx.strokeStyle = contourCol;
    ctx.lineWidth = isDarkPaw ? 1.65 : 1.65;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, -Math.PI * 1.02, Math.PI * 0.02);
    ctx.stroke();

    // Two adorable curved toe-cleft lines near the top edge of the cupping paw
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-5.2, -ry + 1.2);
    ctx.lineTo(-4.2, -ry + 6.4);
    ctx.moveTo(5.2, -ry + 1.2);
    ctx.lineTo(4.2, -ry + 6.4);
    ctx.stroke();
    ctx.restore();
  }

  /** Renders two chubby 2D paws wrapped flush around the vertical screen border above & below the peeking cat head! */
  private drawScreenEdgePeekPaws(ctx: CanvasRenderingContext2D, peekP: number): void {
    const { offsetX, offsetY, uniformScale } = this.getViewportTransform();
    const s = Math.max(0.001, uniformScale);
    const leftEdge = -offsetX / s;
    const rightEdge = (this.canvas.width - offsetX) / s;
    const topEdge = -offsetY / s;
    const bottomEdge = (this.canvas.height - offsetY) / s;
    const midY = (topEdge + bottomEdge) * 0.5;

    const isLeft = this.peekVisualEdge === 'left';
    const dir = isLeft ? 1 : -1;
    const edgeX = isLeft ? leftEdge : rightEdge;
    const alpha = Math.max(0, Math.min(1, (peekP - 0.22) / 0.38));
    const slide = (1 - Math.min(1, peekP)) * 22;

    const isRagdoll = this.catBreed === 'ragdoll';
    const fill = this.customSkin ? this.customSkin.pawColor : isRagdoll ? '#f9f6ef' : '#08080a';
    const isDarkPaw =
      !isRagdoll &&
      (!this.customSkin ||
        (fill.startsWith('#') &&
          fill.length === 7 &&
          parseInt(fill.slice(1, 3), 16) * 0.299 +
            parseInt(fill.slice(3, 5), 16) * 0.587 +
            parseInt(fill.slice(5, 7), 16) * 0.114 <
            115));
    const stroke = isDarkPaw
      ? this.customSkin?.armCreaseColor || 'rgba(215, 218, 226, 0.36)'
      : this.customSkin
        ? this.customSkin.pawOutlineColor || this.customSkin.outlineColor || 'rgba(72, 62, 56, 0.55)'
        : 'rgba(93, 81, 72, 0.65)';
    const toeInk = isDarkPaw
      ? this.customSkin?.armCreaseColor || 'rgba(220, 224, 232, 0.38)'
      : this.customSkin
        ? this.customSkin.pawOutlineColor || this.customSkin.outlineColor || 'rgba(92, 80, 70, 0.50)'
        : 'rgba(110, 96, 86, 0.50)';

    ctx.save();
    ctx.globalAlpha = alpha;
    for (const side of [-1, 1] as const) {
      const bob = Math.sin(this.elapsed * 2.4 + (side < 0 ? 0 : Math.PI)) * 1.1;
      const py = midY + (side < 0 ? -53 : 63) + bob;
      const anchorX = edgeX - dir * slide;

      ctx.save();
      ctx.translate(anchorX, py);
      ctx.scale(dir, 1);

      // Rounded paw wrapping flush around the vertical edge (x = -18 behind edge -> x = +17.5 gripping inward!)
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      ctx.moveTo(-18, -11.5);
      ctx.lineTo(5.5, -11.5);
      ctx.bezierCurveTo(14.5, -11.5, 17.5, -5.5, 17.5, 0);
      ctx.bezierCurveTo(17.5, 5.5, 14.5, 11.5, 5.5, 11.5);
      ctx.lineTo(-18, 11.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Two cute inward-facing toe cleft lines gripping the edge
      ctx.strokeStyle = toeInk;
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(15.6, -4.2);
      ctx.lineTo(10.6, -3.5);
      ctx.moveTo(15.6, 4.2);
      ctx.lineTo(10.6, 3.5);
      ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  private drawKeyBubbles(ctx: CanvasRenderingContext2D): void {
    const now = performance.now();

    for (const b of this.bubbles) {
      const age = now - b.createdAt;
      const t = Math.min(1, age / b.lifetime);

      let scale = 1;
      if (t < 0.11) {
        const p = t / 0.11;
        scale = 0.62 + Math.sin(p * Math.PI * 0.65) * 0.44;
      } else if (t > 0.76) {
        scale = 1 - ((t - 0.76) / 0.24) * 0.1;
      }
      const alpha = t < 0.72 ? 1 : Math.max(0, 1 - (t - 0.72) / 0.28);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.scale(scale, scale);

      ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
      const textW = ctx.measureText(b.label).width;
      const boxW = b.isSpace ? 40 : Math.max(24, textW + 13);
      const boxH = 24;
      const bx = -boxW / 2;
      const by = -boxH / 2;

      if (!this.chromaKeyBg && !this.isMacDesktop) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowOffsetY = 2;
      }

      ctx.fillStyle = '#c8cac6';
      this.roundRect(ctx, bx, by + 2.2, boxW, boxH, 5.5);
      ctx.fill();

      if (!this.isMacDesktop) {
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
      }
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = 'rgba(38, 40, 46, 0.42)';
      ctx.lineWidth = 1.05;
      this.roundRect(ctx, bx, by, boxW, boxH - 1.3, 5.5);
      ctx.fill();
      ctx.stroke();

      if (b.isSpace) {
        ctx.strokeStyle = '#222429';
        ctx.lineWidth = 1.55;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(-9, -1);
        ctx.lineTo(-9, 2.0);
        ctx.lineTo(9, 2.0);
        ctx.lineTo(9, -1);
        ctx.stroke();
      } else {
        ctx.fillStyle = '#1e2025';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.label, 0, -0.5);
      }

      ctx.restore();
    }
  }

  private drawMouseBadges(ctx: CanvasRenderingContext2D): void {
    const now = performance.now();
    for (let i = 0; i < this.mouseBadges.length; i++) {
      const b = this.mouseBadges[i];
      const t = Math.min(1, (now - b.createdAt) / b.lifetime);
      let scale = 1;
      if (t < 0.14) {
        scale = 0.65 + Math.sin((t / 0.14) * Math.PI * 0.65) * 0.42;
      } else if (t > 0.72) {
        scale = 1 - ((t - 0.72) / 0.28) * 0.12;
      }
      const alpha = t < 0.68 ? 1 : Math.max(0, 1 - (t - 0.68) / 0.32);
      const liftY = t * 14 + (this.mouseBadges.length - 1 - i) * 18;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(b.x, b.y - liftY);
      ctx.scale(scale, scale);

      const boxW = 34;
      const boxH = 19;
      const bx = -boxW / 2;
      const by = -boxH / 2;

      if (!this.chromaKeyBg && !this.isMacDesktop) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowOffsetY = 1.5;
      }

      ctx.fillStyle = '#22242a';
      this.roundRect(ctx, bx, by + 1.6, boxW, boxH, 5);
      ctx.fill();

      if (!this.isMacDesktop) {
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
      }
      ctx.fillStyle = b.color;
      ctx.strokeStyle = 'rgba(20, 22, 28, 0.45)';
      ctx.lineWidth = 1.0;
      this.roundRect(ctx, bx, by, boxW, boxH - 1.0, 5);
      ctx.fill();
      ctx.stroke();

      ctx.font = '800 9.5px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = b.label === 'RMB' && b.color === '#ff7b3b' ? '#ffffff' : '#14161a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, 0, -0.3);

      ctx.restore();
    }
  }

  private drawCustomCatBody(
    ctx: CanvasRenderingContext2D,
    s: ResolvedSkin,
    breath: number,
    purrShift: number,
  ): void {
    const leftPts: Vec2[] = [];
    const rightPts: Vec2[] = [];
    const scruffSlim = Math.min(1, this.scruffAmount) * 0.14;
    const bellySwell = 1 + this.sleepAmount * 0.085 - scruffSlim;
    const headCenter = this.spinePoint(0.24, breath);
    const hcx = headCenter.x + purrShift;
    const hcy = headCenter.y;

    const contour = s.contour;
    const hwScale = contour.headWidth;
    const jawSq = contour.jawSquareness;
    const chubby = contour.bodyChubbiness;
    const isFox = contour.faceShape === 'fox';
    const isOval = contour.faceShape === 'oval';
    const isYuumi = contour.faceShape === 'yuumi';

    for (const slice of BODY_SLICES) {
      const sp = this.spinePoint(slice.t, breath);
      let mult = 1.0;
      if (slice.t <= 0.14) {
        mult = hwScale * (1 + jawSq * 0.08) * (isYuumi ? 0.98 : isOval ? 0.94 : 1.0);
      } else if (slice.t <= 0.24) {
        mult = hwScale * (1 + jawSq * 0.10) * (isYuumi ? 1.03 : isOval ? 0.96 : 1.0);
      } else if (slice.t <= 0.33) {
        mult = hwScale * (1 + jawSq * 0.11) * (isYuumi ? 1.08 : isFox ? 0.88 : 1.0);
      } else if (slice.t <= 0.40) {
        mult = (hwScale * 0.48 + chubby * 0.52) * (1 + jawSq * 0.08) * (isYuumi ? 1.02 : isFox ? 0.90 : 1.0);
      } else {
        mult = chubby * (slice.t > 0.45 ? bellySwell : 1) * (isYuumi && slice.t <= 0.50 ? 1.05 : 1.0);
      }
      const hw = slice.hw * mult;

      if (slice.t <= 0.38) {
        const tiltW = slice.t <= 0.30 ? 1.0 : (0.42 - slice.t) / 0.12;
        const ang = this.headTilt * tiltW;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const relY = sp.y - hcy;
        const lx0 = sp.x + purrShift - hw - hcx;
        const rx0 = sp.x + purrShift + hw - hcx;
        leftPts.push({ x: hcx + lx0 * cosA - relY * sinA, y: hcy + lx0 * sinA + relY * cosA });
        rightPts.push({ x: hcx + rx0 * cosA - relY * sinA, y: hcy + rx0 * sinA + relY * cosA });
      } else {
        leftPts.push({ x: sp.x + purrShift - hw, y: sp.y });
        rightPts.push({ x: sp.x + purrShift + hw, y: sp.y });
      }
    }

    const crownRelY =
      this.spinePoint(0.11, breath).y - hcy - jawSq * 1.5 - (isOval ? 6.0 : 0);
    const crownPt = {
      x: hcx - crownRelY * Math.sin(this.headTilt),
      y: hcy + crownRelY * Math.cos(this.headTilt),
    };
    const basePt = this.spinePoint(1.0, breath);

    ctx.save();
    if (!this.chromaKeyBg && !this.isMacDesktop) {
      ctx.shadowColor = s.isDarkBase ? 'rgba(18, 17, 18, 0.42)' : 'rgba(30, 32, 42, 0.22)';
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      if (!s.isDarkBase) ctx.shadowOffsetY = 2;
    }

    // 1) Grounded hind paws always rendered in seated posture (dangle gently when scruffed!)
    ctx.fillStyle = s.pawColor;
    ctx.strokeStyle = s.pawOutlineColor || s.outlineColor || 'transparent';
    ctx.lineWidth = 1.85;
    const scruffFootDrop = Math.min(1, this.scruffAmount) * 12.0;
    const scruffFootSway = Math.min(1, this.scruffAmount) * this.scruffSwing * 14;
    const scruffFootRot = Math.min(1, this.scruffAmount) * this.scruffSwing * 0.24;
    const scruffFootScaleX = 1 - Math.min(1, this.scruffAmount) * 0.14;
    const scruffFootScaleY = 1 + Math.min(1, this.scruffAmount) * 0.24;
    for (const [fx, fy, rx, ry] of [
      [basePt.x - 42 + scruffFootSway, basePt.y - 3 + scruffFootDrop, 14.5 * scruffFootScaleX, 11.5 * scruffFootScaleY],
      [basePt.x + 32 + scruffFootSway, basePt.y - 1 + scruffFootDrop, 15.0 * scruffFootScaleX, 11.5 * scruffFootScaleY],
    ]) {
      ctx.beginPath();
      ctx.ellipse(fx, fy, rx, ry, scruffFootRot, 0, Math.PI * 2);
      ctx.fill();
      if (s.pawOutlineColor || s.outlineColor) {
        ctx.save();
        if (!this.isMacDesktop) {
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
          ctx.shadowOffsetY = 0;
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2) Unified flexible body path (supports round, fox, oval & unified seamless Yuumi fluff silhouettes!)
    const neckSpCustom = this.spinePoint(0.40, breath);
    const traceBodyPath = () => {
      if (isYuumi) {
        this.traceYuumiBodyPath2D(
          ctx,
          leftPts,
          rightPts,
          crownPt,
          basePt,
          hcx,
          hcy,
          purrShift,
          neckSpCustom,
          hwScale,
          chubby,
          jawSq,
          isOval,
        );
        return;
      }
      ctx.beginPath();
      const crownCos = Math.cos(this.headTilt);
      const crownSin = Math.sin(this.headTilt);
      const shoulderInset = 14 * (1 - jawSq * 0.35);
      const shoulderLift = 6 * (1 - jawSq * 0.30) + (isOval ? 3 : 0);
      const crownArch = -2 + jawSq * 1.4 - (isOval ? 4 : 0);
      ctx.moveTo(
        leftPts[0].x + shoulderInset * crownCos + shoulderLift * crownSin,
        leftPts[0].y + shoulderInset * crownSin - shoulderLift * crownCos,
      );
      ctx.quadraticCurveTo(
        crownPt.x,
        crownPt.y + crownArch,
        rightPts[0].x - shoulderInset * crownCos + shoulderLift * crownSin,
        rightPts[0].y - shoulderInset * crownSin - shoulderLift * crownCos,
      );
      ctx.lineTo(rightPts[0].x, rightPts[0].y);
      for (let i = 0; i < rightPts.length - 1; i++) {
        const p0 = rightPts[i];
        const p1 = rightPts[i + 1];
        if (jawSq > 0.35 && i <= 2) {
          // Crisp straighter box-cheek side for square face (e.g. Tibetan fox)
          const k = 0.5 + jawSq * 0.36;
          ctx.quadraticCurveTo(p0.x, p0.y, p0.x + (p1.x - p0.x) * k, p0.y + (p1.y - p0.y) * k);
        } else {
          ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
        }
      }
      ctx.lineTo(rightPts[rightPts.length - 1].x, rightPts[rightPts.length - 1].y);
      ctx.quadraticCurveTo(basePt.x + purrShift, basePt.y + 6, leftPts[leftPts.length - 1].x, leftPts[leftPts.length - 1].y);
      for (let i = leftPts.length - 1; i > 0; i--) {
        const p0 = leftPts[i];
        const p1 = leftPts[i - 1];
        if (jawSq > 0.35 && i <= 3) {
          const k = 0.5 + jawSq * 0.36;
          ctx.quadraticCurveTo(p0.x, p0.y, p0.x + (p1.x - p0.x) * k, p0.y + (p1.y - p0.y) * k);
        } else {
          ctx.quadraticCurveTo(p0.x, p0.y, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5);
        }
      }
      ctx.lineTo(leftPts[0].x, leftPts[0].y);
      ctx.closePath();
    };

    traceBodyPath();
    const furGrad = ctx.createRadialGradient(hcx, hcy + 65, 18, basePt.x, basePt.y - 60, 150);
    furGrad.addColorStop(0.0, s.furColor);
    furGrad.addColorStop(1.0, s.pattern === 'bicolor' ? s.furColor : s.furSecondaryColor);
    ctx.fillStyle = furGrad;
    ctx.fill();

    // 3) Clipped coat pattern markings & custom spots
    ctx.save();
    if (!this.isMacDesktop) {
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 0;
    }
    traceBodyPath();
    ctx.clip();

    // Compute live torso spine angle so chest/belly bibs, flanks, stripes, and spots tilt seamlessly
    // with the leaning body instead of staying rigidly vertical (#121).
    const upperTorso = this.spinePoint(0.50, breath);
    const lowerTorso = this.spinePoint(0.92, breath);
    const torsoTilt = Math.atan2(upperTorso.x - lowerTorso.x, Math.max(1, lowerTorso.y - upperTorso.y));
    const midTorso = this.spinePoint(0.70, breath);
    const bibSp = this.spinePoint(0.74, breath);

    if (s.flankColor && s.pattern !== 'bicolor') {
      for (const sgn of [-1, 1]) {
        ctx.save();
        ctx.globalAlpha = 0.62;
        ctx.fillStyle = s.flankColor;
        if (!this.isMacDesktop) {
          ctx.shadowColor = s.flankColor;
          ctx.shadowBlur = 0; /* perf: no per-frame blur */
        }
        ctx.beginPath();
        ctx.ellipse(
          midTorso.x + purrShift + sgn * 62,
          midTorso.y + (isYuumi ? -4 : 6),
          isYuumi ? 60 : 48,
          isYuumi ? 98 : 82,
          sgn * -0.14 + torsoTilt,
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }
    }

    if (s.bellyBibColor && s.pattern !== 'bicolor') {
      ctx.fillStyle = s.bellyBibColor;
      ctx.beginPath();
      ctx.ellipse(bibSp.x + purrShift, bibSp.y, 36, 62, torsoTilt, 0, Math.PI * 2);
      ctx.fill();
    }

    if (s.pattern === 'tabby' && s.stripeColor) {
      ctx.save();
      ctx.translate(midTorso.x + purrShift, midTorso.y);
      ctx.rotate(torsoTilt);
      ctx.strokeStyle = s.stripeColor;
      ctx.lineCap = 'round';
      ctx.lineWidth = 4.6;
      ctx.globalAlpha = 0.65;
      for (const sgn of [-1, 1]) {
        for (let i = 0; i < 4; i++) {
          const ty = -26 + i * 20;
          ctx.beginPath();
          ctx.moveTo(sgn * 74, ty);
          ctx.quadraticCurveTo(sgn * 56, ty + 3, sgn * 42, ty + 7);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    if (s.pattern === 'calico') {
      const orangePatch = s.maskColor || '#ea9446';
      const darkPatch = s.calicoPatchColor || '#3c3634';
      ctx.save();
      if (!this.isMacDesktop) {
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowColor = orangePatch;
      }
      ctx.fillStyle = orangePatch;
      ctx.beginPath();
      ctx.ellipse(midTorso.x + purrShift - 54, midTorso.y + 10, 38, 52, -0.2 + torsoTilt, 0, Math.PI * 2);
      ctx.fill();

      if (!this.isMacDesktop) {
        ctx.shadowColor = darkPatch;
      }
      ctx.fillStyle = darkPatch;
      ctx.beginPath();
      ctx.ellipse(midTorso.x + purrShift + 56, midTorso.y - 4, 36, 56, 0.18 + torsoTilt, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Body custom spots (follow live spinePoint(t, breath), horizontal shear & bellySwell cleanly, #144)
    for (const spot of s.spots) {
      if (spot.part !== 'body') continue;
      const rx = Math.max(2, spot.rx);
      const ry = Math.max(2, spot.ry);
      const xf = computeBodySpotTransform({
        spotX: spot.x,
        spotY: spot.y,
        spotRy: ry,
        catHeight: this.catHeight,
        purrShift,
        bellySwell,
        sampleSpine: (t) => this.spinePoint(t, breath),
      });
      ctx.save();
      ctx.translate(xf.cx, xf.cy);
      ctx.transform(xf.scaleX, 0, xf.shearX, xf.scaleY, 0, 0);
      ctx.globalAlpha = spot.opacity ?? 0.85;
      ctx.fillStyle = spot.color;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, spot.rotation || 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Head-space patterns (rotate seamlessly with headTilt!)
    ctx.save();
    ctx.translate(hcx, hcy);
    ctx.rotate(this.headTilt);
    const maskShift = this.faceTurnX * 0.72;

    if (s.pattern === 'bicolor' && s.maskColor) {
      // Crisp rounded domino mask around eyes with clean main-fur forehead & cheek rim
      ctx.save();
      ctx.fillStyle = s.maskColor;
      ctx.beginPath();
      ctx.moveTo(maskShift - 44, -14);
      ctx.bezierCurveTo(maskShift - 40, -30, maskShift - 18, -32, maskShift, -32);
      ctx.bezierCurveTo(maskShift + 18, -32, maskShift + 40, -30, maskShift + 44, -14);
      ctx.bezierCurveTo(maskShift + 52, 0, maskShift + 46, 15, maskShift + 30, 16);
      ctx.quadraticCurveTo(maskShift + 17, 16, maskShift + 12, 3);
      ctx.quadraticCurveTo(maskShift + 7, -11, maskShift, -11);
      ctx.quadraticCurveTo(maskShift - 7, -11, maskShift - 12, 3);
      ctx.quadraticCurveTo(maskShift - 17, 16, maskShift - 30, 16);
      ctx.bezierCurveTo(maskShift - 46, 15, maskShift - 52, 0, maskShift - 44, -14);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (s.pattern === 'tuxedo' && s.bellyBibColor) {
      ctx.fillStyle = s.bellyBibColor;
      ctx.beginPath();
      ctx.ellipse(maskShift, 22, 26, 15, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (s.pattern === 'siamese' && s.maskColor) {
      ctx.save();
      ctx.fillStyle = s.maskColor;
      if (!this.isMacDesktop) {
        ctx.shadowColor = s.maskColor;
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
      }
      ctx.beginPath();
      ctx.ellipse(maskShift, 3, 42, 27, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (s.pattern === 'calico') {
      const orangePatch = s.maskColor || '#ea9446';
      const darkPatch = s.calicoPatchColor || '#3c3634';
      ctx.save();
      if (!this.isMacDesktop) {
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowColor = orangePatch;
      }
      ctx.fillStyle = orangePatch;
      ctx.beginPath();
      ctx.ellipse(-34 + maskShift * 0.4, -18, 34, 28, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = darkPatch;
      if (!this.isMacDesktop) {
        ctx.shadowColor = darkPatch;
      }
      ctx.beginPath();
      ctx.ellipse(36 + maskShift * 0.4, -16, 32, 26, 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (s.pattern === 'tabby' && s.stripeColor) {
      // Iconic tabby forehead "M" & cheek stripes!
      ctx.strokeStyle = s.stripeColor;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.78;
      // Center M stripes on forehead
      ctx.beginPath();
      ctx.moveTo(maskShift - 11, -30);
      ctx.lineTo(maskShift - 8, -19);
      ctx.moveTo(maskShift, -32);
      ctx.lineTo(maskShift, -18);
      ctx.moveTo(maskShift + 11, -30);
      ctx.lineTo(maskShift + 8, -19);
      ctx.stroke();
      // Cheek tiger stripes
      ctx.lineWidth = 2.8;
      for (const sgn of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sgn * 58, 6);
        ctx.lineTo(sgn * 42, 9);
        ctx.moveTo(sgn * 56, 14);
        ctx.lineTo(sgn * 41, 16);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Head custom spots
    for (const spot of s.spots) {
      if (spot.part !== 'head') continue;
      ctx.save();
      ctx.globalAlpha = spot.opacity ?? 0.85;
      ctx.fillStyle = spot.color;
      ctx.beginPath();
      ctx.ellipse(
        maskShift + spot.x * 52,
        spot.y * 36,
        Math.max(2, spot.rx),
        Math.max(2, spot.ry),
        spot.rotation || 0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.restore();
    }

    ctx.restore(); // end head-space patterns
    ctx.restore(); // end body clip

    const nowEar = performance.now();
    const earAct = this.idleAct;
    const earActU = earAct && earAct.kind === 'ear' ? Math.max(0, Math.min(1, (nowEar - earAct.t0) / earAct.dur)) : 0;
    const lFlick = earAct && earAct.kind === 'ear' && earAct.side === -1 ? Math.sin(earActU * Math.PI * 3) * 0.24 * (1 - earActU) : 0;
    const rFlick = earAct && earAct.kind === 'ear' && earAct.side === 1 ? Math.sin(earActU * Math.PI * 3) * 0.24 * (1 - earActU) : 0;
    const lTwitch = Math.sin(this.earTwitchLeft * Math.PI) * 0.12 + lFlick + this.groomEarPressLeft * 0.44;
    const rTwitch = Math.sin(this.earTwitchRight * Math.PI) * 0.12 + rFlick + this.groomEarPressRight * 0.44;
    const earPerk = this.earPerkSpring.x;
    const airplaneDrop = Math.max(0, -earPerk) * 11;
    const airplaneSpread = Math.max(0, -earPerk) * 6;

    const earShape = contour.earShape;
    const earScale = contour.earScale;
    const earMountX =
      (33 * (0.45 + 0.55 * hwScale) +
        jawSq * 5.0 +
        (earShape === 'floppy' ? 6.5 : earShape === 'folded' ? 3.5 : 0)) *
      contour.earSpacing;
    const earMountY =
      -28 -
      jawSq * 2.5 -
      (isOval ? 3.5 : 0) +
      (earShape === 'floppy' ? 11.5 : earShape === 'folded' ? 5.5 : 0);
    const baseEarRot =
      earShape === 'wide' ? 0.28 : earShape === 'folded' ? 0.34 : earShape === 'floppy' ? 0.14 : 0.08;
    const softenBase = earShape !== 'none' && earShape !== 'folded' && earShape !== 'floppy';

    const appendEarSubpath = (sideSign: -1 | 1, strokeOnly = false) => {
      if (earShape === 'round') {
        const r = 17.5;
        ctx.moveTo(sideSign * 1 + Math.cos(Math.PI * 0.92) * r, -2 + Math.sin(Math.PI * 0.92) * r);
        ctx.arc(sideSign * 1, -2, r, Math.PI * 0.92, Math.PI * 2.08);
        if (!strokeOnly) ctx.closePath();
      } else if (earShape === 'tall') {
        ctx.moveTo(sideSign * 16, 18);
        ctx.bezierCurveTo(sideSign * 18, -12, sideSign * 11, -38, sideSign * 2, -37);
        ctx.bezierCurveTo(sideSign * -8, -34, sideSign * -15, -14, sideSign * -17, 10);
        if (!strokeOnly) ctx.closePath();
      } else if (earShape === 'small') {
        ctx.moveTo(sideSign * 14, 12);
        ctx.bezierCurveTo(sideSign * 14, -4, sideSign * 9, -15, sideSign * 2, -14);
        ctx.bezierCurveTo(sideSign * -6, -13, sideSign * -12, -3, sideSign * -14, 8);
        if (!strokeOnly) ctx.closePath();
      } else if (earShape === 'wide') {
        ctx.moveTo(sideSign * 24, 20);
        ctx.bezierCurveTo(sideSign * 28, -8, sideSign * 20, -28, sideSign * 7, -27);
        ctx.bezierCurveTo(sideSign * -8, -23, sideSign * -18, -8, sideSign * -22, 10);
        if (!strokeOnly) ctx.closePath();
      } else if (earShape === 'folded') {
        ctx.moveTo(sideSign * -18, 4);
        ctx.bezierCurveTo(sideSign * -13, -11, sideSign * -2, -16, sideSign * 14, -7);
        ctx.bezierCurveTo(sideSign * 21, -2, sideSign * 22, 9, sideSign * 13, 19);
        ctx.bezierCurveTo(sideSign * 7, 23, sideSign * 0, 18, sideSign * -6, 11);
        ctx.quadraticCurveTo(sideSign * -12, 7, sideSign * -18, 4);
        if (!strokeOnly) ctx.closePath();
      } else if (earShape === 'floppy') {
        ctx.moveTo(sideSign * -10, -4);
        ctx.bezierCurveTo(sideSign * 2, -12, sideSign * 16, -6, sideSign * 20, 10);
        ctx.bezierCurveTo(sideSign * 25, 29, sideSign * 18, 46, sideSign * 7, 45);
        ctx.bezierCurveTo(sideSign * -5, 44, sideSign * -12, 26, sideSign * -11, 8);
        if (!strokeOnly) ctx.closePath();
      } else {
        ctx.moveTo(sideSign * 19, strokeOnly ? 17 : 20);
        ctx.bezierCurveTo(sideSign * 19, -8, sideSign * 12, -23, sideSign * 3, -21);
        ctx.bezierCurveTo(sideSign * -8, -18, sideSign * -16, -6, sideSign * (strokeOnly ? -19 : -21), strokeOnly ? 5 : 8);
        if (!strokeOnly) ctx.closePath();
      }
    };

    if (s.outlineColor) {
      ctx.save();
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 0;
      if (softenBase) {
        ctx.beginPath();
        ctx.rect(-320, -320, 1280, 1280);
        for (const [sideSign, twitch] of [
          [-1, lTwitch],
          [1, rTwitch],
        ] as const) {
          ctx.save();
          ctx.translate(hcx, hcy);
          ctx.rotate(this.headTilt);
          ctx.translate(sideSign * (earMountX + airplaneSpread) + this.faceTurnX * 0.18, earMountY + airplaneDrop);
          ctx.rotate(sideSign * (baseEarRot + contour.earTilt - earPerk + twitch));
          ctx.scale(earScale, earScale);
          appendEarSubpath(sideSign, false);
          ctx.restore();
        }
        ctx.clip('evenodd');
      }
      traceBodyPath();
      ctx.strokeStyle = s.outlineColor;
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }

    if (isYuumi) {
      this.drawYuumiChinShadow2D(ctx, hcx, hcy, hwScale, s.isDarkBase);
    }

    // 4) Ears, face features & eyes in head-space
    ctx.save();
    ctx.translate(hcx, hcy);
    ctx.rotate(this.headTilt);

    const drawCustomEar = (sideSign: -1 | 1, twitch: number) => {
      ctx.save();
      ctx.translate(sideSign * (earMountX + airplaneSpread) + this.faceTurnX * 0.18, earMountY + airplaneDrop);
      ctx.rotate(sideSign * (baseEarRot + contour.earTilt - earPerk + twitch));
      ctx.scale(earScale, earScale);

      const earPath = (strokeOnly = false) => {
        ctx.beginPath();
        appendEarSubpath(sideSign, strokeOnly);
      };

      const baseEarCol =
        s.pattern === 'calico'
          ? sideSign === -1
            ? s.maskColor || s.earOuterColor
            : s.calicoPatchColor || s.earOuterColor
          : s.earOuterColor;
      const earTopY =
        earShape === 'tall'
          ? -37
          : earShape === 'wide'
            ? -27
            : earShape === 'round'
              ? -19.5
              : earShape === 'small'
                ? -14
                : earShape === 'floppy'
                  ? -10
                  : -23;
      const earBotY =
        earShape === 'floppy' ? 46 : earShape === 'round' ? 3.5 : earShape === 'small' ? 11.5 : 17.5;
      const earGrad = ctx.createLinearGradient(
        softenBase ? sideSign * 4 : 0,
        earTopY,
        softenBase ? sideSign * -6 : 0,
        earBotY,
      );
      earGrad.addColorStop(0.0, s.earTipColor || baseEarCol);
      if (softenBase) {
        earGrad.addColorStop(0.58, baseEarCol);
        earGrad.addColorStop(0.78, colorWithAlpha(baseEarCol, 0.50));
        earGrad.addColorStop(0.95, colorWithAlpha(baseEarCol, 0.0));
      } else {
        earGrad.addColorStop(1.0, baseEarCol);
      }
      ctx.fillStyle = earGrad;
      earPath(false);
      ctx.fill();

      if (!this.isMacDesktop) {
        ctx.shadowBlur = 0; /* perf: no per-frame blur */
        ctx.shadowOffsetY = 0;
      }

      if (s.outlineColor) {
        ctx.strokeStyle = s.outlineColor;
        ctx.lineWidth = 1.85 / Math.max(0.7, earScale);
        ctx.lineCap = 'round';
        earPath(true);
        ctx.stroke();
      }

      if (earShape === 'folded') {
        // Crisp top fold crease line so folded ear reads unmistakably as a normal cat ear bent forward & down
        ctx.strokeStyle = s.outlineColor || 'rgba(0, 0, 0, 0.28)';
        ctx.lineWidth = 1.45 / Math.max(0.7, earScale);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sideSign * -11, -3);
        ctx.quadraticCurveTo(sideSign * 2, -6, sideSign * 15, 2);
        ctx.stroke();
      } else if (s.earInnerColor) {
        if (softenBase) {
          const innerTopY = earShape === 'tall' ? -24 : earShape === 'round' ? -12 : earShape === 'small' ? -9 : -13;
          const innerBotY = earShape === 'round' ? 2.5 : earShape === 'small' ? 6.5 : 10.5;
          const innerGrad = ctx.createLinearGradient(sideSign * 1.5, innerTopY, sideSign * -1.5, innerBotY);
          innerGrad.addColorStop(0.0, s.earInnerColor);
          innerGrad.addColorStop(0.64, s.earInnerColor);
          innerGrad.addColorStop(0.86, colorWithAlpha(s.earInnerColor, 0.45));
          innerGrad.addColorStop(1.0, colorWithAlpha(s.earInnerColor, 0.0));
          ctx.fillStyle = innerGrad;
        } else {
          ctx.fillStyle = s.earInnerColor;
        }
        ctx.beginPath();
        if (earShape === 'round') {
          ctx.arc(sideSign * 1, -2, 10.4, Math.PI * 0.94, Math.PI * 2.06);
        } else if (earShape === 'tall') {
          ctx.moveTo(sideSign * 9, 9);
          ctx.bezierCurveTo(sideSign * 10, -8, sideSign * 6, -24, sideSign * 1.5, -23);
          ctx.bezierCurveTo(sideSign * -4, -20, sideSign * -8, -6, sideSign * -9, 7);
        } else if (earShape === 'small') {
          ctx.moveTo(sideSign * 8, 6);
          ctx.bezierCurveTo(sideSign * 8, -2, sideSign * 5, -9, sideSign * 1, -8);
          ctx.bezierCurveTo(sideSign * -3, -7, sideSign * -7, -1, sideSign * -7, 5);
        } else if (earShape === 'floppy') {
          ctx.ellipse(sideSign * 4, 22, 6.2, 13.5, sideSign * -0.1, 0, Math.PI * 2);
        } else {
          ctx.moveTo(sideSign * 11, 10);
          ctx.bezierCurveTo(sideSign * 11, -3, sideSign * 7, -13, sideSign * 2, -11);
          ctx.bezierCurveTo(sideSign * -4, -9, sideSign * -9, -1, sideSign * -10, 8);
        }
        ctx.closePath();
        ctx.fill();
      }

      if (s.earTuftColor && earShape !== 'folded' && earShape !== 'floppy') {
        ctx.strokeStyle = s.earTuftColor;
        ctx.lineWidth = 1.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sideSign * -6, 6);
        ctx.quadraticCurveTo(sideSign * -1, 3, sideSign * 5, 6);
        ctx.moveTo(sideSign * -3, 10);
        ctx.quadraticCurveTo(sideSign * 2, 7.5, sideSign * 7, 10);
        ctx.stroke();
      }
      ctx.restore();
    };

    this.drawHeadphonesBack(ctx);
    if (earShape !== 'none') {
      drawCustomEar(-1, lTwitch);
      drawCustomEar(1, rTwitch);
    }

    if (!this.isMacDesktop) {
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 0;
    }
    const wShift = this.faceTurnX * 0.72;

    // Blush on petting / chin scratch / kneading / treat bliss (or permanent soft blush when blushAlways is true)
    const blushFloor = contour.blushAlways ? 0.62 : 0;
    const customBlushAmt = Math.max(
      blushFloor,
      this.squintAmount,
      this.chinAmount * 1.15,
      this.kneadAmount * 0.85,
      this.treatBlissAmt * 1.25,
    );
    const blushX = 30 * (0.55 + 0.45 * contour.eyeSpacing);
    const blushY = 13 + contour.eyeOffsetY * 6.0;
    const bScale = contour.blushScale;
    if (s.blushColor && customBlushAmt > 0.12) {
      ctx.save();
      ctx.globalAlpha = 0.42 * Math.min(1.25, customBlushAmt);
      ctx.fillStyle = s.blushColor;
      ctx.beginPath();
      ctx.ellipse(wShift - blushX, blushY, 8.5 * bScale, 4.6 * bScale, -0.08, 0, Math.PI * 2);
      ctx.ellipse(wShift + blushX, blushY, 8.5 * bScale, 4.6 * bScale, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (this.chinAmount > 0.2 || this.treatBlissAmt > 0.16 || contour.blushAlways) {
      ctx.save();
      ctx.globalAlpha = Math.max(contour.blushAlways ? 0.28 : 0, 0.24 * this.chinAmount, 0.34 * this.treatBlissAmt);
      ctx.fillStyle = '#ffa8ba';
      ctx.beginPath();
      ctx.ellipse(wShift - blushX, blushY + 1, 7.5 * bScale, 4.0 * bScale, -0.08, 0, Math.PI * 2);
      ctx.ellipse(wShift + blushX, blushY + 1, 7.5 * bScale, 4.0 * bScale, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Nose (supports cat / round / wide / small / none + noseScale + noseOffsetY)
    const customMouthOpen = Math.max(this.yawnAmount, this.tailYowlAmount);
    const customNoseWiggleY = -1.4 * this.boopCrossEye - 1.3 * Math.max(this.yawnAmount, this.tailYowlAmount * 0.85);
    const noseBaseY = 11.4 + contour.noseOffsetY * 7.0 + customNoseWiggleY;
    const nScale = contour.noseScale;
    if (s.noseColor && contour.noseShape !== 'none') {
      ctx.save();
      ctx.translate(wShift, noseBaseY);
      ctx.scale(nScale, nScale);
      ctx.fillStyle = s.noseColor;
      ctx.beginPath();
      if (contour.noseShape === 'round') {
        ctx.ellipse(0, 0, 4.3, 3.3, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.32)';
        ctx.beginPath();
        ctx.ellipse(-1.2, -1.0, 1.3, 0.8, -0.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (contour.noseShape === 'wide') {
        ctx.moveTo(-6.2, -1.8);
        ctx.quadraticCurveTo(0, -3.2, 6.2, -1.8);
        ctx.quadraticCurveTo(5.2, 2.8, 0, 3.4);
        ctx.quadraticCurveTo(-5.2, 2.8, -6.2, -1.8);
        ctx.closePath();
        ctx.fill();
      } else if (contour.noseShape === 'small') {
        ctx.ellipse(0, 0, 2.6, 2.0, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.moveTo(-4.1, -1.8);
        ctx.quadraticCurveTo(0, -2.9, 4.1, -1.8);
        ctx.quadraticCurveTo(3.2, 2.4, 0, 2.9);
        ctx.quadraticCurveTo(-3.2, 2.4, -4.1, -1.8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // Mouth (supports w / smile / flat / blep / none + mouthScale + mouthOffsetY)
    const mouthBaseY = 16.6 + contour.mouthOffsetY * 7.0;
    const mScale = contour.mouthScale;
    if (s.mouthColor && contour.mouthShape !== 'none' && customMouthOpen < 0.12) {
      ctx.save();
      ctx.globalAlpha = 1 - customMouthOpen / 0.12;
      ctx.translate(wShift, mouthBaseY);
      ctx.scale(mScale, mScale);
      ctx.strokeStyle = s.mouthColor;
      ctx.lineWidth = 1.35 / Math.max(0.75, Math.sqrt(mScale));
      ctx.lineCap = 'round';
      if (contour.mouthShape === 'smile') {
        ctx.beginPath();
        ctx.moveTo(-6.2, -0.5);
        ctx.quadraticCurveTo(0, 4.6, 6.2, -0.5);
        ctx.stroke();
      } else if (contour.mouthShape === 'flat') {
        ctx.beginPath();
        ctx.moveTo(-5.8, 0.6);
        ctx.quadraticCurveTo(0, 0.2, 5.8, 0.6);
        ctx.stroke();
      } else {
        // Classic 'w' or 'blep' (blep adds adorable tiny pink sticking-out tongue below center!)
        if (contour.mouthShape === 'blep') {
          ctx.fillStyle = '#f489a0';
          ctx.beginPath();
          ctx.moveTo(-2.7, 0.6);
          ctx.bezierCurveTo(-3.0, 5.6, 3.0, 5.6, 2.7, 0.6);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#d4667e';
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.strokeStyle = s.mouthColor;
          ctx.lineWidth = 1.35 / Math.max(0.75, Math.sqrt(mScale));
        }
        ctx.beginPath();
        ctx.moveTo(-5.8, 0.0);
        ctx.quadraticCurveTo(-2.9, 3.0, 0, -0.2);
        ctx.quadraticCurveTo(2.9, 3.0, 5.8, 0.0);
        ctx.stroke();
      }
      ctx.restore();
    }
    this.drawYawnOrLickMouth(ctx, wShift, s.mouthColor || s.outlineColor || '#3a232b');

    // Whiskers (whiskerLength = 0 cleanly hides whiskers for non-cat animals!)
    if (contour.whiskerLength > 0.01) {
      const whiskerAnchorX = 34 * (0.55 + 0.45 * hwScale);
      ctx.strokeStyle = s.whiskerColor;
      ctx.lineWidth = 1.1;
      ctx.lineCap = 'round';
      const leftLen = Math.max(8, 12 - this.faceTurnX * 0.55) * contour.whiskerLength;
      const rightLen = Math.max(8, 12 + this.faceTurnX * 0.55) * contour.whiskerLength;
      for (let i = 0; i < 3; i++) {
        const wy = 16 + i * 5.0;
        const slant = (2.0 + i * 1.1) * Math.min(1.25, contour.whiskerLength);
        ctx.beginPath();
        ctx.moveTo(-whiskerAnchorX + wShift, wy);
        ctx.lineTo(-whiskerAnchorX + wShift - leftLen, wy + slant);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(whiskerAnchorX + wShift, wy);
        ctx.lineTo(whiskerAnchorX + wShift + rightLen, wy + slant);
        ctx.stroke();
      }
    }

    this.drawCustomEyes(ctx, s, wShift, -1 + contour.eyeOffsetY * 11.0);
    this.drawHeadphonesFront(ctx);

    ctx.restore();
    ctx.restore();
  }

  private drawCustomEyes(ctx: CanvasRenderingContext2D, s: ResolvedSkin, cx: number, eyeY: number): void {
    const nowEye = performance.now();
    const slowBlinkVal =
      this.idleAct && this.idleAct.kind === 'slowBlink'
        ? 0.92 * Math.sin(Math.max(0, Math.min(1, (nowEye - this.idleAct.t0) / this.idleAct.dur)) * Math.PI)
        : 0;
    const blinkVal = Math.max(this.isBlinking ? 1 - Math.abs(this.blinkProgress - 1) : 0, slowBlinkVal);
    const yawnClose = Math.min(1, this.yawnAmount * 1.45);
    const stretchClose = Math.min(1, this.stretchAmount * 1.25);
    const groomClose = Math.min(0.85, this.groomAmount * 0.95);
    const closedness = Math.max(
      blinkVal,
      this.squintAmount * 0.85,
      this.privacyClose,
      this.sleepAmount,
      this.dozeLidClose,
      yawnClose,
      stretchClose,
      groomClose,
    );
    const curious = Math.min(1, this.curiousAmount);
    const scruff = Math.min(1, this.scruffAmount);
    const cross = this.crossAmount;
    const contour = s.contour;
    const eScale = contour.eyeScale;
    const eAspect = contour.eyeAspect;
    const eyeXs = [cx - 23.0 * contour.eyeSpacing, cx + 23.0 * contour.eyeSpacing];
    const rx = (14.8 * eScale + this.typingHunch * 1.0) * (1 + curious * 0.06 + scruff * 0.09);
    const ry = (13.4 * eScale * eAspect - this.typingHunch * 0.5) * (1 + curious * 0.09 + scruff * 0.13);

    for (let idx = 0; idx < 2; idx++) {
      const side: -1 | 1 = idx === 0 ? -1 : 1;
      ctx.save();
      ctx.translate(eyeXs[idx], eyeY);

      if (this.privacyClose > 0.45 || this.sleepAmount > 0.52) {
        ctx.strokeStyle = s.squintColor;
        ctx.lineWidth = 2.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-13.5 * eScale, -0.5);
        ctx.quadraticCurveTo(0, 5.2 * eScale, 13.5 * eScale, -0.5);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const forceOpen = this.boopCrossEye > 0.05 || this.dizzyAmount > 0.05;
      if (!forceOpen && (yawnClose > 0.48 || stretchClose > 0.52 || this.treatBlissAmt > 0.36 || (this.chinAmount > 0.36 && blinkVal < 0.3))) {
        ctx.strokeStyle = s.squintColor;
        ctx.lineWidth = 2.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-12.5 * eScale, 2.2);
        ctx.quadraticCurveTo(0, -4.8 * eScale, 12.5 * eScale, 2.2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      if (!forceOpen && (this.squintAmount > 0.38 || groomClose > 0.48) && blinkVal < 0.3) {
        if (s.squintGlowColor) {
          ctx.strokeStyle = s.squintGlowColor;
          ctx.lineWidth = 4.4;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-12.5 * eScale, 0.2);
          ctx.quadraticCurveTo(0, 2.2 * eScale, 12.5 * eScale, 1.8);
          ctx.stroke();
        }
        ctx.strokeStyle = s.squintColor;
        ctx.lineWidth = 2.8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-13.5 * eScale, -0.5);
        ctx.quadraticCurveTo(0, 1.4 * eScale, 13.5 * eScale, 1.2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const closednessEff = this.dizzyAmount > 0.05 ? 0 : closedness;
      const openRy = Math.max(1.2, ry * (1 - closednessEff));
      const curiousTilt = (idx === 0 ? -0.1 : 0.1) * (0.25 + this.typingHunch * 0.75) * (1 - scruff * 0.8);
      ctx.rotate(curiousTilt - side * contour.eyeTilt);

      const restSquint = this.dizzyAmount > 0.2 ? 0 : contour.eyeSquint;
      const lidEff = this.dizzyAmount > 0.2 ? 0 : Math.max(cross, this.tailGlanceAmount * 0.45, this.treatImpatientAmt * 0.62);
      const hasLid = lidEff > 0.04 || restSquint > 0.02;
      const restDrop = -openRy + openRy * 1.12 * restSquint;
      const innerDrop = Math.max(restDrop, -openRy + openRy * 0.90 * lidEff);
      const outerDrop = Math.max(restDrop, -openRy + openRy * 0.56 * lidEff);
      const leftDrop = idx === 0 ? outerDrop : innerDrop;
      const rightDrop = idx === 0 ? innerDrop : outerDrop;

      // Clip the eye cleanly below the upper eyelid (grumpy anger, restSquint, or cat-eye eyeliner)
      const useCustomEyeliner = Boolean(s.eyeEyeliner) && this.dizzyAmount < 0.5 && openRy > 2.6 && !hasLid;
      ctx.save();
      if (useCustomEyeliner) {
        this.applyYuumiEyelinerClip2D(ctx, rx, openRy, side);
      }
      if (hasLid) {
        ctx.beginPath();
        ctx.moveTo(-rx - 4, leftDrop);
        ctx.lineTo(rx + 4, rightDrop);
        ctx.lineTo(rx + 4, openRy + 4);
        ctx.lineTo(-rx - 4, openRy + 4);
        ctx.closePath();
        ctx.clip();
      }

      const eyeTopCol = idx === 1 ? s.rightEyeColorTop : s.eyeColorTop;
      const eyeBotCol = idx === 1 ? s.rightEyeColorBottom : s.eyeColorBottom;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, openRy, 0, 0, Math.PI * 2);
      if (eyeTopCol === eyeBotCol) {
        ctx.fillStyle = eyeTopCol;
        ctx.fill();
      } else {
        ctx.save();
        ctx.scale(1, openRy);
        ctx.fillStyle = this.cachedLinearGradient(
          `custom:iris:${eyeTopCol}|${eyeBotCol}`,
          0,
          -1,
          0,
          1,
          [
            [0.0, eyeTopCol],
            [1.0, eyeBotCol],
          ],
        );
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, openRy, 0, 0, Math.PI * 2);
      ctx.clip();
      if (openRy > 3.2) {
        const normalAlpha = 1 - this.dizzyAmount;
        if (normalAlpha > 0.02) {
          ctx.save();
          if (normalAlpha < 0.99) ctx.globalAlpha *= normalAlpha;
          const boopShrink = 1 - this.boopCrossEye * 0.26;
          const pMul = contour.pupilScale * eScale;
          const pShape = contour.pupilShape;
          let pupilRx: number;
          let pupilRy: number;
          if (pShape === 'round') {
            const rP = (10.6 + curious * 1.1 + scruff * 1.0 + this.typingEnergy * 0.35) * pMul * (1 - cross * 0.16) * boopShrink;
            const maxR = Math.max(2.6, Math.min(rx - 1.0, openRy - 0.8));
            const rCircle = Math.min(maxR, rP);
            pupilRx = rCircle;
            pupilRy = rCircle;
          } else if (pShape === 'slit') {
            pupilRx = Math.min(
              rx - 2.4,
              (2.8 + curious * 4.6 + scruff * 3.8 + this.typingEnergy * 0.4) * pMul * (1 - cross * 0.35) * boopShrink,
            );
            pupilRy = Math.min(
              openRy - 1.0,
              (9.8 + curious * 1.4 + scruff * 1.6) * pMul * eAspect * boopShrink,
            );
          } else if (pShape === 'dot') {
            const rDot = (4.0 + curious * 1.8 + scruff * 1.6) * pMul * boopShrink;
            pupilRx = Math.min(rx - 2.4, rDot);
            pupilRy = Math.min(openRy - 1.4, rDot);
          } else {
            pupilRx = Math.min(
              rx - 2.4,
              (6.2 + curious * 4.2 + scruff * 3.4 + this.typingEnergy * 0.8) * pMul * (1 - cross * 0.34) * boopShrink,
            );
            pupilRy = Math.min(
              openRy - 1.4,
              (8.8 + curious * 1.9 + scruff * 2.2) * pMul * eAspect * (1 - cross * 0.08) * boopShrink,
            );
          }
          const maxTravelX = Math.max(pShape === 'round' ? 1.4 : 2.0, rx - pupilRx - (pShape === 'round' ? 0.9 : 1.0));
          const maxTravelY = Math.max(pShape === 'round' ? 0.8 : 1.8, openRy - pupilRy - (pShape === 'round' ? 0.5 : 0.6));
          const crossEyeDir = idx === 0 ? 1 : -1;
          const gazeXEff =
            this.eyeLookX * (1 - this.boopCrossEye) + crossEyeDir * 1.0 * this.boopCrossEye;
          const gazeYEff =
            this.eyeLookY * (1 - this.boopCrossEye) + 0.48 * this.boopCrossEye;
          const px = Math.max(-maxTravelX, Math.min(maxTravelX, gazeXEff * maxTravelX));
          const py = Math.max(-maxTravelY, Math.min(maxTravelY, gazeYEff * maxTravelY));
          ctx.fillStyle = s.pupilColor;
          ctx.beginPath();
          if (pShape === 'slit') {
            ctx.moveTo(px, py - pupilRy);
            ctx.quadraticCurveTo(px + pupilRx * 1.35, py, px, py + pupilRy);
            ctx.quadraticCurveTo(px - pupilRx * 1.35, py, px, py - pupilRy);
            ctx.closePath();
          } else {
            ctx.ellipse(px, py, pupilRx, pupilRy, 0, 0, Math.PI * 2);
          }
          ctx.fill();

          const sparkleBoost = Math.max(curious, scruff * 0.75, this.boopCrossEye * 0.65);
          const catchStyle = s.eyeCatchlightStyle ?? (s.eyeCatchlight ? 'double' : 'none');
          if (catchStyle !== 'none' || sparkleBoost > 0.25) {
            const ca = catchStyle !== 'none' ? 0.94 : Math.min(0.92, sparkleBoost * 0.95);
            if (catchStyle === 'star') {
              const sr =
                Math.min(6.0 * eScale, Math.max(4.5 * eScale, Math.min(pupilRx, pupilRy) * 0.70)) *
                (1 + sparkleBoost * 0.12);
              ctx.fillStyle = `rgba(255, 255, 255, ${ca.toFixed(2)})`;
              ctx.beginPath();
              for (let k = 0; k < 8; k++) {
                const ang = (k / 8) * Math.PI * 2 - Math.PI / 2;
                const rad = k % 2 === 0 ? sr : sr * 0.30;
                const sx = px + Math.cos(ang) * rad;
                const sy = py + Math.sin(ang) * rad;
                if (k === 0) ctx.moveTo(sx, sy);
                else ctx.lineTo(sx, sy);
              }
              ctx.closePath();
              ctx.fill();
              ctx.fillStyle = `rgba(255, 255, 255, ${(ca * 0.92).toFixed(2)})`;
              ctx.beginPath();
              ctx.arc(
                px - (4.7 + sparkleBoost * 0.4) * eScale,
                py - (4.6 + sparkleBoost * 0.3) * eScale,
                (1.45 + sparkleBoost * 0.3) * Math.max(0.7, eScale),
                0,
                Math.PI * 2,
              );
              ctx.fill();
              ctx.fillStyle = `rgba(255, 255, 255, ${(ca * 0.76).toFixed(2)})`;
              ctx.beginPath();
              ctx.arc(
                px + 4.1 * eScale,
                py + 4.0 * eScale,
                (0.95 + sparkleBoost * 0.25) * Math.max(0.7, eScale),
                0,
                Math.PI * 2,
              );
              ctx.fill();
            } else {
              const isSingle = catchStyle === 'single';
              ctx.fillStyle = `rgba(255, 255, 255, ${ca.toFixed(2)})`;
              ctx.beginPath();
              ctx.arc(
                px - ((isSingle ? 2.8 : 3.6) + sparkleBoost * 0.8) * eScale,
                py - ((isSingle ? 3.4 : 4.0) + sparkleBoost * 0.5) * eScale,
                ((isSingle ? 2.15 : 2.5) + sparkleBoost * 0.7) * Math.max(0.7, eScale),
                0,
                Math.PI * 2,
              );
              ctx.fill();
              if (!isSingle) {
                ctx.fillStyle = `rgba(255, 255, 255, ${(ca * 0.76).toFixed(2)})`;
                ctx.beginPath();
                ctx.arc(px + 3.2 * eScale, py + 3.2 * eScale, (1.2 + sparkleBoost * 0.4) * Math.max(0.7, eScale), 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
          ctx.restore();
        }
        if (this.dizzyAmount > 0.02) {
          this.drawDizzySpiralEye(ctx, rx, openRy, side, s.pupilColor, this.dizzyAmount);
        }
      }
      ctx.restore();

      if (s.eyeRimColor && openRy > 2.2) {
        ctx.strokeStyle = s.eyeRimColor;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, openRy, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore(); // end grumpy eyelid clip

      if (useCustomEyeliner) {
        const lashCol = s.isDarkBase ? '#0b0c10' : (s.squintColor || '#212533');
        this.strokeYuumiEyeliner2D(ctx, rx, openRy, side, lashCol);
      }

      if (hasLid && openRy > 2.2) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(0, 0, rx + 0.9, openRy + 0.9, 0, 0, Math.PI * 2);
        ctx.clip();
        ctx.strokeStyle = s.eyeRimColor || s.outlineColor || '#262426';
        ctx.lineWidth = 1.9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-rx - 2, leftDrop);
        ctx.lineTo(rx + 2, rightDrop);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();

      // Optional sculpted eyebrows (soft / thick Shiba dots / angry / worried)
      if (contour.eyebrowStyle !== 'none') {
        ctx.save();
        const browY = eyeY - ry - 5.5;
        ctx.translate(eyeXs[idx], browY);
        ctx.fillStyle = s.eyebrowColor;
        ctx.strokeStyle = s.eyebrowColor;
        ctx.lineCap = 'round';
        if (contour.eyebrowStyle === 'thick') {
          ctx.beginPath();
          ctx.ellipse(side * -1.5, 0, 5.4 * eScale, 3.3 * eScale, side * -0.18, 0, Math.PI * 2);
          ctx.fill();
        } else if (contour.eyebrowStyle === 'angry') {
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(side * -9.5 * eScale, 2.8);
          ctx.lineTo(side * 9.5 * eScale, -3.0);
          ctx.stroke();
        } else if (contour.eyebrowStyle === 'worried') {
          ctx.lineWidth = 2.3;
          ctx.beginPath();
          ctx.moveTo(side * -9.0 * eScale, -2.6);
          ctx.quadraticCurveTo(0, -1.0, side * 9.5 * eScale, 2.8);
          ctx.stroke();
        } else {
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(side * -9.5 * eScale, 1.2);
          ctx.quadraticCurveTo(0, -3.4, side * 9.5 * eScale, 1.4);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  }

  private drawCustomPlumpArm(
    ctx: CanvasRenderingContext2D,
    s: ResolvedSkin,
    side: 'left' | 'right',
    sx: number,
    sy: number,
    px: number,
    py: number,
    squash: number,
    withCrease: boolean,
    isSmear = false,
  ): void {
    // Keep dark-coat tuxedo shoulders cleanly outside the white chest bib
    if (s.isDarkBase && s.bellyBibColor) {
      sx += side === 'left' ? -5 : 5;
    }

    const dx = px - sx;
    const dy = py - sy;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const wristDist = Math.max(6, len - 8);
    const wx = sx + ux * wristDist;
    const wy = sy + uy * wristDist;
    const rShoulder = s.isDarkBase && s.bellyBibColor ? 13.8 : 15.2;
    const rWrist = 10.8;
    const pawRx = 14.8 * (1 + squash * 0.14);
    const pawRy = 12.0 * (1 - squash * 0.12);

    // Subtle organic plush kitten-arm bow (eliminates stiff straight-stick look!)
    const bowSide = side === 'left' ? -1 : 1;
    const bowAmp = Math.min(7.5, len * 0.052);
    const midX = (sx + wx) * 0.5 + bowSide * bowAmp * Math.abs(uy);
    const midY = (sy + wy) * 0.5 + bowAmp * 0.45 * Math.abs(ux);

    ctx.save();
    const traceArmPath = () => {
      ctx.beginPath();
      ctx.moveTo(sx + nx * rShoulder, sy + ny * rShoulder);
      ctx.quadraticCurveTo(
        midX + nx * (rShoulder * 0.86),
        midY + ny * (rShoulder * 0.86),
        wx + nx * rWrist,
        wy + ny * rWrist,
      );
      ctx.lineTo(wx - nx * rWrist, wy - ny * rWrist);
      ctx.quadraticCurveTo(
        midX - nx * (rShoulder * 0.86),
        midY - ny * (rShoulder * 0.86),
        sx - nx * rShoulder,
        sy - ny * rShoulder,
      );
      ctx.closePath();
    };

    // Match the true rendered flank coat tone (toasted beige on Siamese; orange/charcoal flank patches on Calico!)
    const calicoPatchTone =
      s.pattern === 'calico'
        ? side === 'left'
          ? (s.maskColor || '#ea9446')
          : (s.calicoPatchColor || '#3c3634')
        : null;
    const flankTone = calicoPatchTone
      ? calicoPatchTone
      : s.flankColor && s.pattern !== 'bicolor'
        ? blendHex(s.furSecondaryColor, s.flankColor, 0.45)
        : s.furColor;
    const contrastingArm = s.armColor.toLowerCase() !== s.furColor.toLowerCase();
    let armKey: string;
    let armStops: [number, string][];
    if (isSmear) {
      // Soft motion trail ONLY behind moving lower forearm & paw — never a ghost stick on the chest!
      armKey = `custom:arm:smear:${s.armColor}|${s.pawColor}`;
      armStops = [
        [0.0, colorWithAlpha(s.armColor, 0.0)],
        [0.45, colorWithAlpha(s.armColor, 0.0)],
        [0.75, colorWithAlpha(s.armColor, 0.56)],
        [1.0, colorWithAlpha(s.pawColor, 0.84)],
      ];
    } else if (calicoPatchTone) {
      // Calico: upper shoulder flows seamlessly out of the side patch (orange left / charcoal right) into cute white kitten mittens!
      armKey = `custom:arm:calico:${calicoPatchTone}|${s.armColor}`;
      armStops = [
        [0.0, colorWithAlpha(calicoPatchTone, 0.0)],
        [0.09, colorWithAlpha(calicoPatchTone, 1.0)],
        [0.28, colorWithAlpha(calicoPatchTone, 1.0)],
        [0.46, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.armColor, 1.0)],
      ];
    } else if (contrastingArm) {
      // Authentic colourpoint transition (e.g. Siamese): melts invisibly out of toasted flank into smooth espresso stockings & chocolate paws!
      const midMocha = blendHex(flankTone, s.armColor, 0.55);
      armKey = `custom:arm:cp:${flankTone}|${s.armColor}|${s.pawColor}`;
      armStops = [
        [0.0, colorWithAlpha(flankTone, 0.0)],
        [0.11, colorWithAlpha(flankTone, 1.0)],
        [0.24, colorWithAlpha(flankTone, 1.0)],
        [0.56, colorWithAlpha(midMocha, 1.0)],
        [0.84, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.pawColor, 1.0)],
      ];
    } else if (s.isDarkBase) {
      // Dark-coat skins (e.g. Tuxedo): crisp clean shoulder on black flank without soft grey feathering onto white bib!
      armKey = `custom:arm:dark:${s.armColor}`;
      armStops = [
        [0.0, colorWithAlpha(s.armColor, 0.0)],
        [0.04, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.armColor, 1.0)],
      ];
    } else {
      // Same-coat light skins (Orange Tabby, solid): brisk seamless shoulder merge with ZERO body-outline bleed!
      armKey = `custom:arm:light:${s.armColor}`;
      armStops = [
        [0.0, colorWithAlpha(s.armColor, 0.0)],
        [0.10, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.armColor, 1.0)],
      ];
    }

    traceArmPath();
    this.fillPathWithLinearGradient(ctx, sx, sy, px, py, armKey, armStops);

    // Custom arm spots (plus signature warm-taupe oval right forearm patch on bicolor Ragdoll!)
    const armPart = side === 'left' ? 'leftArm' : 'rightArm';
    const armSpots = isSmear ? [] : s.spots.filter((sp) => sp.part === armPart);
    if (!isSmear && side === 'right' && armSpots.length === 0 && s.pattern === 'bicolor' && s.maskColor && len > 26) {
      ctx.save();
      traceArmPath();
      ctx.clip();
      const spotX = sx + ux * (len * 0.64) + nx * 2.0;
      const spotY = sy + uy * (len * 0.64) + ny * 2.0;
      const armAngle = Math.atan2(dy, dx);
      ctx.fillStyle = colorWithAlpha(s.maskColor, 0.88);
      ctx.beginPath();
      ctx.ellipse(spotX, spotY, Math.min(13.5, len * 0.16), 8.2, armAngle, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (armSpots.length > 0 && len > 24) {
      const armAng = Math.atan2(dy, dx);
      ctx.save();
      traceArmPath();
      ctx.clip();
      for (const sp of armSpots) {
        const frac = Math.max(0.1, Math.min(0.9, sp.x));
        ctx.fillStyle = colorWithAlpha(sp.color, sp.opacity ?? 0.85);
        ctx.beginPath();
        ctx.ellipse(
          sx + ux * (len * frac) + nx * sp.y,
          sy + uy * (len * frac) + ny * sp.y,
          Math.max(2, sp.rx),
          Math.max(2, sp.ry),
          armAng + (sp.rotation || 0),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      ctx.restore();
    }

    // Mitten paw ball
    ctx.save();
    if (!isSmear && !s.isDarkBase && !this.chromaKeyBg && !this.isMacDesktop) {
      ctx.shadowColor = 'rgba(36, 32, 30, 0.22)';
      ctx.shadowBlur = 0; /* perf: no per-frame blur */
      ctx.shadowOffsetY = 1.5;
    }
    ctx.fillStyle = s.pawColor;
    ctx.beginPath();
    ctx.ellipse(px, py, pawRx, pawRy, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const edgeColor = s.pawOutlineColor || s.outlineColor;
    if (!isSmear && edgeColor) {
      ctx.lineWidth = 1.65;
      ctx.lineCap = 'round';
      const startFrac = withCrease ? 0.22 : 0.16;
      const edgeStops: [number, string][] = [
        [0.0, colorWithAlpha(edgeColor, 0.0)],
        [0.28, colorWithAlpha(edgeColor, 0.74)],
        [1.0, colorWithAlpha(edgeColor, 0.90)],
      ];
      for (const sgn of [-1, 1]) {
        // Exact de Casteljau subdivision of bowed quadratic arm contour from startFrac..1.0
        const p0x = sx + nx * sgn * rShoulder;
        const p0y = sy + ny * sgn * rShoulder;
        const p1x = midX + nx * sgn * (rShoulder * 0.86);
        const p1y = midY + ny * sgn * (rShoulder * 0.86);
        const p2x = wx + nx * sgn * rWrist;
        const p2y = wy + ny * sgn * rWrist;

        const q0x = p0x + (p1x - p0x) * startFrac;
        const q0y = p0y + (p1y - p0y) * startFrac;
        const q1x = p1x + (p2x - p1x) * startFrac;
        const q1y = p1y + (p2y - p1y) * startFrac;
        const esx = q0x + (q1x - q0x) * startFrac;
        const esy = q0y + (q1y - q0y) * startFrac;

        ctx.beginPath();
        ctx.moveTo(esx, esy);
        ctx.quadraticCurveTo(q1x, q1y, p2x, p2y);
        this.strokePathWithLinearGradient(
          ctx,
          esx,
          esy,
          p2x,
          p2y,
          `custom:armEdge:${edgeColor}`,
          edgeStops,
          12,
        );
      }
      const pawAng = Math.atan2(dy, dx);
      ctx.strokeStyle = colorWithAlpha(edgeColor, 0.92);
      ctx.beginPath();
      ctx.ellipse(px, py, pawRx, pawRy, 0, pawAng - Math.PI * 0.62, pawAng + Math.PI * 0.62);
      ctx.stroke();
    } else if (!isSmear && s.armCreaseColor && withCrease && len > 28) {
      const creaseStops: [number, string][] = [
        [0.0, colorWithAlpha(s.armCreaseColor, 0.0)],
        [0.26, colorWithAlpha(s.armCreaseColor, 0.85)],
        [0.84, colorWithAlpha(s.armCreaseColor, 0.72)],
        [1.0, colorWithAlpha(s.armCreaseColor, 0.0)],
      ];
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      for (const sgn of [-1, 1]) {
        const csx = sx + ux * (len * 0.20) + nx * sgn * (rShoulder * 0.86);
        const csy = sy + uy * (len * 0.20) + ny * sgn * (rShoulder * 0.86);
        const cex = sx + ux * (len * 0.78) + nx * sgn * (rWrist * 1.02);
        const cey = sy + uy * (len * 0.78) + ny * sgn * (rWrist * 1.02);
        ctx.beginPath();
        ctx.moveTo(csx, csy);
        ctx.lineTo(cex, cey);
        this.strokePathWithLinearGradient(
          ctx,
          csx,
          csy,
          cex,
          cey,
          `custom:armCrease:${s.armCreaseColor}`,
          creaseStops,
          12,
        );
      }
    }

    ctx.restore();
  }

  private drawCustomBentArm(
    ctx: CanvasRenderingContext2D,
    s: ResolvedSkin,
    paw: PawState,
    breath: number,
    alpha: number,
  ): void {
    const sh = this.getLiveShoulder(paw, breath);
    const cp = this.getLiveCurledPawPos(paw, breath);
    const sign = paw.side === 'left' ? -1 : 1;
    const elbowX = sh.x + sign * 8;
    const elbowY = cp.y + 8;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const calicoPatchTone =
      s.pattern === 'calico'
        ? paw.side === 'left'
          ? (s.maskColor || '#ea9446')
          : (s.calicoPatchColor || '#3c3634')
        : null;
    const flankTone = calicoPatchTone
      ? calicoPatchTone
      : s.flankColor && s.pattern !== 'bicolor'
        ? blendHex(s.furSecondaryColor, s.flankColor, 0.45)
        : s.furColor;
    const contrastingArm = s.armColor.toLowerCase() !== s.furColor.toLowerCase();
    let bentKey: string;
    let bentStops: [number, string][];
    if (calicoPatchTone) {
      bentKey = `custom:bent:calico:${calicoPatchTone}|${s.armColor}`;
      bentStops = [
        [0.0, colorWithAlpha(calicoPatchTone, 0.0)],
        [0.16, colorWithAlpha(calicoPatchTone, 1.0)],
        [0.45, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.armColor, 1.0)],
      ];
    } else if (contrastingArm) {
      const midMocha = blendHex(flankTone, s.armColor, 0.55);
      bentKey = `custom:bent:cp:${flankTone}|${s.armColor}|${s.pawColor}`;
      bentStops = [
        [0.0, colorWithAlpha(flankTone, 0.0)],
        [0.18, colorWithAlpha(flankTone, 1.0)],
        [0.56, colorWithAlpha(midMocha, 1.0)],
        [0.86, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.pawColor, 1.0)],
      ];
    } else {
      bentKey = `custom:bent:solid:${s.armColor}`;
      bentStops = [
        [0.0, colorWithAlpha(s.armColor, 0.0)],
        [0.16, colorWithAlpha(s.armColor, 1.0)],
        [1.0, colorWithAlpha(s.armColor, 1.0)],
      ];
    }

    ctx.lineWidth = 21;
    ctx.beginPath();
    ctx.moveTo(sh.x, sh.y);
    ctx.quadraticCurveTo(elbowX, elbowY, cp.x, cp.y);
    this.strokePathWithLinearGradient(ctx, sh.x, sh.y, cp.x, cp.y, bentKey, bentStops, 8);

    const armPart = paw.side === 'left' ? 'leftArm' : 'rightArm';
    for (const sp of s.spots) {
      if (sp.part !== armPart) continue;
      ctx.save();
      ctx.fillStyle = colorWithAlpha(sp.color, sp.opacity ?? 0.82);
      ctx.beginPath();
      ctx.ellipse((elbowX + cp.x) * 0.5, (elbowY + cp.y) * 0.5, Math.min(8, sp.rx), Math.min(6, sp.ry), -0.3 * sign, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.fillStyle = s.pawColor;
    ctx.beginPath();
    ctx.ellipse(cp.x, cp.y, 12.8, 11.2, sign * 0.2, 0, Math.PI * 2);
    ctx.fill();

    const outlineCol = s.pawOutlineColor || s.legLineColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(elbowX + sign * 8, elbowY - 16);
    ctx.quadraticCurveTo(elbowX + sign * 4, elbowY + 12, cp.x + sign * 2, cp.y + 10);
    ctx.quadraticCurveTo(cp.x - sign * 11, cp.y + 8, cp.x - sign * 12, cp.y - 4);
    this.strokePathWithLinearGradient(
      ctx,
      elbowX,
      elbowY - 12,
      cp.x,
      cp.y + 12,
      `custom:bentOutline:${outlineCol}`,
      [
        [0.0, colorWithAlpha(outlineCol, 0.0)],
        [0.28, colorWithAlpha(outlineCol, 0.68)],
        [0.86, colorWithAlpha(outlineCol, 0.78)],
        [1.0, colorWithAlpha(outlineCol, 0.35)],
      ],
      8,
    );
    ctx.restore();
  }

  private drawCustomIdleLegDetails(
    ctx: CanvasRenderingContext2D,
    s: ResolvedSkin,
    paw: PawState,
    topSp: Vec2,
    midSp: Vec2,
    botSp: Vec2,
    sign: -1 | 1,
    outerTopX: number,
    outerBotX: number,
    innerTopX: number,
    innerBotX: number,
  ): void {
    const armPart = paw.side === 'left' ? 'leftArm' : 'rightArm';
    for (const sp of s.spots) {
      if (sp.part !== armPart) continue;
      ctx.save();
      ctx.globalAlpha = sp.opacity ?? 0.82;
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.ellipse(midSp.x + sign * 21, midSp.y + (sp.x - 0.5) * 28, Math.max(3, sp.rx * 0.8), Math.max(3, sp.ry * 1.1), 0.2 * sign, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Optional cute white mittens at the bottom of idle seated legs when pawColor differs from furColor!
    if (s.pawColor !== s.furColor) {
      ctx.save();
      ctx.fillStyle = s.pawColor;
      ctx.beginPath();
      ctx.ellipse(botSp.x + sign * 22, botSp.y - 4, 13.5, 9.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = s.legLineColor;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(outerTopX, topSp.y);
    ctx.quadraticCurveTo(midSp.x + sign * 41, midSp.y, outerBotX, botSp.y - 1);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(innerTopX, topSp.y + 10);
    ctx.lineTo(innerBotX, botSp.y - 1);
    ctx.stroke();
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  private trapezoidPath(
    ctx: CanvasRenderingContext2D,
    topHalfW: number,
    botHalfW: number,
    topY: number,
    botY: number,
    r: number,
  ): void {
    ctx.beginPath();
    ctx.moveTo(-topHalfW + r, topY);
    ctx.lineTo(topHalfW - r, topY);
    ctx.quadraticCurveTo(topHalfW, topY, topHalfW + 1, topY + r);
    ctx.lineTo(botHalfW, botY - r);
    ctx.quadraticCurveTo(botHalfW, botY, botHalfW - r, botY);
    ctx.lineTo(-botHalfW + r, botY);
    ctx.quadraticCurveTo(-botHalfW, botY, -botHalfW, botY - r);
    ctx.lineTo(-topHalfW - 1, topY + r);
    ctx.quadraticCurveTo(-topHalfW, topY, -topHalfW + r, topY);
    ctx.closePath();
  }
}
