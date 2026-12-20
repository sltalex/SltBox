import {
  buildTrajectoryPlan,
  sampleTrajectory,
  type TrajectoryPlan,
  type Vec2,
} from './pounceTrajectories';
import type {
  TeaserWandBounds,
  TeaserWandBTState,
  TeaserWandMoodTier,
  TeaserWandStalkMode,
  TeaserWandTrajectoryKind,
  TeaserWandWatchMode,
} from './teaserWandTypes';

export type { Vec2 };

/** Pure data-driven utility weight profile per MoodTier (zero branch logic!) */
export interface MoodProfile {
  /** Impulse weight applied to anger in behavior competition */
  wAnger: number;
  /** Caution weight applied to caution in behavior competition */
  wCaution: number;
  /** Opening-only aloof chance (calm) / base grumpy aloof chance */
  aloofChance: number;
  /** Base accumulated meter required to break aloof -> focused */
  aloofBreakThreshold: number;
  /** Weighted probabilities for [1-pounce, 2-combo, 3-combo] (driven by raw anger tier) */
  comboWeights: [number, number, number];
  /** Probability of entering ~4s silky inertial chase instead of a discrete pounce */
  chaseChance: number;
  /** When target is LEVEL/LOW, speedMul >= this triggers overshoot instead of flat_dash */
  overshootSpeedThreshold: number;
}

export const MOOD_PROFILES: Record<TeaserWandMoodTier, MoodProfile> = {
  calm: {
    wAnger: 1.0,
    wCaution: 0.8,
    /** Opening-only aloof chance (never re-triggers in calm once playing!) */
    aloofChance: 0.50,
    /** Effort needed to break opening aloof (+~2s longer; boosted up to 2.65x when close to cat!) */
    aloofBreakThreshold: 3.90,
    comboWeights: [1.0, 0.0, 0.0],
    chaseChance: 0.0,
    overshootSpeedThreshold: 1.28,
  },
  heated: {
    wAnger: 1.8,
    wCaution: 0.45,
    aloofChance: 0.0,
    aloofBreakThreshold: 0.90,
    comboWeights: [0.70, 0.30, 0.0],
    chaseChance: 0.35,
    overshootSpeedThreshold: 1.28,
  },
  grumpy: {
    wAnger: 0.7,
    wCaution: 2.1,
    aloofChance: 0.85,
    /** Base break threshold for 1st grumpy sulk (substantially longer right away; escalates +3.2 per sulk!) */
    aloofBreakThreshold: 10.5,
    comboWeights: [0.30, 0.45, 0.25],
    chaseChance: 0.30,
    overshootSpeedThreshold: 1.28,
  },
};

export function getMoodTier(anger: number): TeaserWandMoodTier {
  if (anger >= 75) return 'grumpy';
  if (anger >= 10) return 'heated';
  return 'calm';
}

/**
 * Independent Caution gain per miss (cat learns from missed leaps, with wide natural variance):
 *   delta = round((3.7 + 2.5 * dNorm) * rand(0.65, 1.45) * comboMul)
 */
export function computeMissCautionDelta(
  jumpDistPx: number,
  maxJumpDistRefPx: number,
  comboMul = 1.0,
  rng: () => number = Math.random,
): number {
  const dNorm = clamp(jumpDistPx / Math.max(1, maxJumpDistRefPx), 0, 1);
  const base = 3.7 + 2.5 * dNorm;
  const jitter = 0.65 + rng() * 0.80; // [0.65, 1.45] wide natural variance
  return Math.max(1, Math.round(base * jitter * comboMul));
}

export interface TeaserWandBTConfig {
  /** Wiggle score (0..1) needed in focused Watch to enter Stalk */
  wiggleTriggerThreshold: number;
  /** Calm-state (1.0x) flight duration range [shortHop, longLeap] in seconds */
  pounceMinSec: number;
  pounceMaxSec: number;
  /** Minimum flight duration floor at extreme anger/combo speed */
  pounceFloorSec: number;
  /** Vertical offset threshold (targetY - catY < threshold => high target) */
  highTargetDeltaY: number;
  /** Speed boost multiplier when stalking with crouch_wiggle (airplane ears) */
  crouchWiggleSpeedBoost: number;
  /** Rebound pause range [minSec, maxSec] between combo pounces */
  reboundDurationRange: [number, number];
  /** Anger gain multiplier for follow-up combo misses (2nd/3rd pounce) */
  comboFollowupAngerMul: number;
  /** Distance (px) from locked pounceTarget within which cursor counts as caught */
  hitRadiusPx: number;
  /** Reference max jump distance (px) for normalizing jump distance */
  maxJumpDistRefPx: number;
  /** Pause duration after catching or final miss before returning to Watch */
  catchHoldSec: number;
  missHoldSec: number;
  /** Anger threshold that triggers automatic RageQuit */
  maxAnger: number;
}

export const DEFAULT_TEASER_WAND_BT_CONFIG: TeaserWandBTConfig = {
  wiggleTriggerThreshold: 0.11,
  pounceMinSec: 0.68,
  pounceMaxSec: 1.05,
  pounceFloorSec: 0.48,
  highTargetDeltaY: -55,
  crouchWiggleSpeedBoost: 1.12,
  reboundDurationRange: [0.24, 0.34],
  comboFollowupAngerMul: 0.65,
  hitRadiusPx: 96,
  maxJumpDistRefPx: 900,
  catchHoldSec: 0.85,
  missHoldSec: 0.65,
  maxAnger: 100,
};

/** Lifecycle hooks for future 3D/2D animations, SFX, particles, and UI badges */
export interface TeaserWandBTHooks {
  onStateChange?: (prev: TeaserWandBTState, next: TeaserWandBTState, bb: TeaserWandBlackboard) => void;
  onWatchModeChange?: (mode: TeaserWandWatchMode, bb: TeaserWandBlackboard) => void;
  onStalkStart?: (mode: TeaserWandStalkMode, duration: number, bb: TeaserWandBlackboard) => void;
  onPounceStart?: (plan: TrajectoryPlan, comboStep: number, maxCombo: number, bb: TeaserWandBlackboard) => void;
  onCatch?: (target: Vec2, bb: TeaserWandBlackboard) => void;
  onMiss?: (target: Vec2, angerDelta: number, jumpDist: number, bb: TeaserWandBlackboard) => void;
  onWallBonk?: (wall: 'left' | 'right' | 'top' | 'bottom', bb: TeaserWandBlackboard) => void;
  onRageQuit?: (bb: TeaserWandBlackboard) => void;
}

export interface TeaserWandBlackboard {
  moodTier: TeaserWandMoodTier;
  state: TeaserWandBTState;
  watchMode: TeaserWandWatchMode;
  stalkMode: TeaserWandStalkMode;
  creepStep: number;
  maxCreepSteps: number;
  trajectory: TeaserWandTrajectoryKind;
  comboStep: number;
  maxCombo: number;
  cursor: Vec2;
  prevCursor: Vec2;
  prevVel: Vec2;
  catCenter: Vec2;
  wiggleScore: number; // 0..1
  aloofBreakProgress: number; // 0..1
  stalkTimer: number;
  stalkDuration: number;
  stalkProgress: number; // 0..1
  chaseElapsed: number;
  chaseDuration: number;
  chaseProgress: number; // 0..1
  bonkTimer: number;
  bonkDuration: number;
  creepStartX: number;
  creepTargetX: number;
  creepAnchorY: number;
  pounceStart: Vec2;
  pounceTarget: Vec2;
  pounceElapsed: number;
  pounceDuration: number;
  reboundTimer: number;
  reboundDuration: number;
  jumpDist: number;
  holdTimer: number;
  anger: number; // 0..100
  caution: number; // 0..100
  missStreak: number;
  catchCount: number;
  missCount: number;
  lastAngerDelta: number;
  lastJumpDist: number;
}

export interface TeaserWandTickOutput {
  state: TeaserWandBTState;
  /** Desired cat center position on screen (null when stationary) */
  desiredCatCenter: Vec2 | null;
  shouldExitRageQuit: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function hypot2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Anger gain formula with wide natural variance so phase lengths vary organically each session:
 *   delta = round((1.70 + 0.45 * min(missStreak, 20) + 2.55 * dNorm) * rand(0.65, 1.45) * comboMul)
 */
export function computeMissAngerDelta(
  missStreak: number,
  jumpDistPx: number,
  maxJumpDistRefPx: number,
  comboMul = 1.0,
  rng: () => number = Math.random,
): number {
  const dNorm = clamp(jumpDistPx / Math.max(1, maxJumpDistRefPx), 0, 1);
  const streak = Math.min(20, Math.max(1, missStreak));
  const base = 1.70 + 0.45 * streak + 2.55 * dNorm;
  const jitter = 0.65 + rng() * 0.80; // [0.65, 1.45] wide organic variance
  return Math.max(1, Math.round(base * jitter * comboMul));
}

/**
 * Clean 4-Node Data-Driven Behavior Tree for KuroCat Teaser Wand:
 *   watch (aloof | focused)
 *     -> stalk (crouch_wiggle | creep_ambush)
 *       -> pounce (parabola | curved_arc | flat_dash | overshoot; 1..3 combo)
 *         -> settle (catch | miss | rebound -> pounce | rage_quit)
 */
export class TeaserWandBT {
  public readonly bb: TeaserWandBlackboard;
  private readonly cfg: TeaserWandBTConfig;
  private readonly hooks: TeaserWandBTHooks;
  private readonly rng: () => number;
  private activePlan: TrajectoryPlan | null = null;
  private initializedCursor = false;
  /** Dedicated accumulated meter (0..threshold) while in aloof mode; decays slowly & scales with proximity */
  private aloofBreakMeter = 0;
  /** Number of times cat has entered grumpy aloof since last catch (escalates sulk duration!) */
  private grumpyAloofCount = 0;
  /** Active break threshold for the current aloof episode */
  private currentAloofThreshold = 0.90;
  /** Smooth inertial chase state */
  private chasePos: Vec2 = { x: 0, y: 0 };
  private chaseVel: Vec2 = { x: 0, y: 0 };
  private chasePhase: 'dash_in' | 'drift' = 'dash_in';
  private chaseDashT = 0.75;
  private chaseDashPeakSpeed = 900;
  private chaseTravelDist = 0;
  /** Continuous dwell time (sec) cursor stays within cat's reach during chase (prevents fast swipe false-catch) */
  private chaseContactTimer = 0;
  /** Previous sampled pounce position for wall-impact velocity check */
  private lastPouncePos: Vec2 = { x: 0, y: 0 };
  /** Wall bonk smooth recoil state */
  private bonkStartPos: Vec2 = { x: 0, y: 0 };
  private bonkRecoilPos: Vec2 = { x: 0, y: 0 };

  constructor(
    initialCatCenter: Vec2,
    hooks: TeaserWandBTHooks = {},
    config: Partial<TeaserWandBTConfig> = {},
    rng: () => number = Math.random,
  ) {
    this.cfg = { ...DEFAULT_TEASER_WAND_BT_CONFIG, ...config };
    this.hooks = hooks;
    this.rng = rng;
    const initTier = getMoodTier(0);
    const initWatch: TeaserWandWatchMode =
      this.rng() < MOOD_PROFILES[initTier].aloofChance ? 'aloof' : 'focused';
    this.currentAloofThreshold = MOOD_PROFILES[initTier].aloofBreakThreshold;

    this.bb = {
      moodTier: initTier,
      state: 'watch',
      watchMode: initWatch,
      stalkMode: 'crouch_wiggle',
      creepStep: 0,
      maxCreepSteps: 0,
      trajectory: 'parabola',
      comboStep: 1,
      maxCombo: 1,
      cursor: { ...initialCatCenter },
      prevCursor: { ...initialCatCenter },
      prevVel: { x: 0, y: 0 },
      catCenter: { ...initialCatCenter },
      wiggleScore: 0,
      aloofBreakProgress: 0,
      stalkTimer: 0,
      stalkDuration: 0,
      stalkProgress: 0,
      chaseElapsed: 0,
      chaseDuration: 4.0,
      chaseProgress: 0,
      bonkTimer: 0,
      bonkDuration: 0.85,
      creepStartX: initialCatCenter.x,
      creepTargetX: initialCatCenter.x,
      creepAnchorY: initialCatCenter.y,
      pounceStart: { ...initialCatCenter },
      pounceTarget: { ...initialCatCenter },
      pounceElapsed: 0,
      pounceDuration: 0.8,
      reboundTimer: 0,
      reboundDuration: 0.28,
      jumpDist: 0,
      holdTimer: 0,
      anger: 0,
      caution: 0,
      missStreak: 0,
      catchCount: 0,
      missCount: 0,
      lastAngerDelta: 0,
      lastJumpDist: 0,
    };
  }

  private getProfile(): MoodProfile {
    this.bb.moodTier = getMoodTier(this.bb.anger);
    return MOOD_PROFILES[this.bb.moodTier];
  }

  /** Unified two-stat utility competition: effective anger vs effective caution */
  private evalUtility(profile: MoodProfile): {
    eAnger: number;
    eCaution: number;
    cautionRatio: number;
  } {
    const eAnger = this.bb.anger * profile.wAnger;
    const eCaution = this.bb.caution * profile.wCaution;
    const cautionRatio = eCaution / (eAnger + eCaution + 12);
    return { eAnger, eCaution, cautionRatio };
  }

  private transition(next: TeaserWandBTState): void {
    const prev = this.bb.state;
    if (prev === next) return;
    this.bb.state = next;
    this.hooks.onStateChange?.(prev, next, this.bb);
  }

  private enterWatch(): void {
    const profile = this.getProfile();
    this.bb.stalkProgress = 0;
    this.bb.aloofBreakProgress = 0;
    this.aloofBreakMeter = 0;
    this.bb.wiggleScore = 0;
    this.bb.comboStep = 1;
    this.bb.maxCombo = 1;
    this.activePlan = null;
    // After the opening Watch, aloof ONLY triggers in grumpy (anger >= 55) tier;
    // at max anger (100), cat ALWAYS sulks (100% aloof) with ever-growing duration until caught!
    const allowAloof = this.bb.moodTier === 'grumpy';
    const { cautionRatio } = this.evalUtility(profile);
    const grumpyAloofProb = clamp(0.60 + cautionRatio * 0.40, profile.aloofChance, 0.95);
    const nextWatch: TeaserWandWatchMode =
      this.bb.anger >= this.cfg.maxAnger
        ? 'aloof'
        : allowAloof && this.rng() < grumpyAloofProb
          ? 'aloof'
          : 'focused';
    if (nextWatch === 'aloof' && allowAloof) {
      this.grumpyAloofCount += 1;
      // Each grumpy sulk takes progressively much longer to coax back (+3.2 per sulk!)
      this.currentAloofThreshold =
        profile.aloofBreakThreshold + (this.grumpyAloofCount - 1) * 3.20;
    } else {
      this.currentAloofThreshold = profile.aloofBreakThreshold;
    }
    this.bb.watchMode = nextWatch;
    this.transition('watch');
    this.hooks.onWatchModeChange?.(nextWatch, this.bb);
  }

  /**
   * Unified utility-driven creep step decision (0..3):
   *   - absDx <= 90px: always 0 (already horizontally close, never fake-creep in place)
   *   - Trigger chance comes from cautionRatio = eCaution / (eAnger + eCaution + 12)
   *   - Step count (1..3) comes from eCaution (so heated's wCaution=0.45 naturally caps at 1 step,
   *     while grumpy's wCaution=2.1 unlocks 2..3 stop-and-go steps!)
   */
  private rollCreepSteps(absDx: number, profile: MoodProfile): number {
    if (absDx <= 90) return 0;
    const { eCaution, cautionRatio } = this.evalUtility(profile);
    const creepProb = clamp(0.08 + cautionRatio * 1.05, 0.08, 0.88);
    if (this.rng() >= creepProb) return 0;

    if (eCaution < 45) return 1;
    if (eCaution < 110) {
      return this.rng() < 0.40 ? 1 : 2;
    }
    const r = this.rng();
    if (r < 0.15) return 1;
    if (r < 0.60) return 2;
    return 3;
  }

  private enterStalk(): void {
    const profile = this.getProfile();
    const { eAnger, eCaution } = this.evalUtility(profile);
    // Unified utility-driven stalk duration (globally extended 1.25x so the crouch & butt-wiggle shines!):
    //   - Calm: eAnger & eCaution both low -> ~1.03..2.20s
    //   - Heated: eAnger dominates strongly -> snappy ~0.28..1.24s
    //   - Grumpy: eCaution dominates and keeps climbing -> longer & longer ~1.80..4.70s
    const baseStalk = 1.35 + 0.014 * eCaution - 0.020 * eAnger;
    const jitter = 0.65 + this.rng() * 0.65; // [0.65, 1.30]
    let duration = clamp(baseStalk * jitter, 0.22, 4.50);

    const dx = this.bb.cursor.x - this.bb.catCenter.x;
    const maxCreepSteps = this.rollCreepSteps(Math.abs(dx), profile);
    const stalkMode: TeaserWandStalkMode = maxCreepSteps > 0 ? 'creep_ambush' : 'crouch_wiggle';

    if (maxCreepSteps > 0) {
      // Give multi-step stop-and-go sneaking deliberate cat-like pacing (single quick step stays snappy)
      const minCreepDur = maxCreepSteps === 1 ? 0.52 : maxCreepSteps * 0.75;
      duration = Math.max(duration, minCreepDur);
    }

    // Uniform 1.25x extension across all moods & stalk modes
    duration *= 1.25;

    this.bb.stalkMode = stalkMode;
    this.bb.creepStep = maxCreepSteps > 0 ? 1 : 0;
    this.bb.maxCreepSteps = maxCreepSteps;
    this.bb.stalkTimer = 0;
    this.bb.stalkDuration = duration;
    this.bb.stalkProgress = 0;
    this.bb.aloofBreakProgress = 1;

    // Precompute total horizontal sneak distance toward cursor (never overshoots past cursor!)
    this.bb.creepStartX = this.bb.catCenter.x;
    this.bb.creepAnchorY = this.bb.catCenter.y;
    if (maxCreepSteps > 0) {
      const dir = dx >= 0 ? 1 : -1;
      const perStep = 42 + this.rng() * 14;
      const desired = maxCreepSteps * perStep;
      const safeDist = Math.min(desired, Math.max(0, Math.abs(dx) - 70));
      this.bb.creepTargetX = this.bb.catCenter.x + dir * safeDist;
    } else {
      this.bb.creepTargetX = this.bb.catCenter.x;
    }

    this.transition('stalk');
    this.hooks.onStalkStart?.(stalkMode, duration, this.bb);
  }

  private rollMaxCombo(profile: MoodProfile): number {
    const [w1, w2] = profile.comboWeights;
    const r = this.rng();
    if (r < w1) return 1;
    if (r < w1 + w2) return 2;
    return 3;
  }

  private pickTrajectory(deltaY: number, speedMul: number, profile: MoodProfile): TeaserWandTrajectoryKind {
    if (deltaY < this.cfg.highTargetDeltaY) {
      const { cautionRatio } = this.evalUtility(profile);
      const curvedChance = clamp(0.25 + cautionRatio * 0.65, 0.25, 0.78);
      return this.rng() < curvedChance ? 'curved_arc' : 'parabola';
    }
    return speedMul >= profile.overshootSpeedThreshold ? 'overshoot' : 'flat_dash';
  }

  private launchPounce(isFirstInCombo: boolean): void {
    const profile = this.getProfile();
    const bb = this.bb;
    if (isFirstInCombo) {
      bb.comboStep = 1;
      bb.maxCombo = this.rollMaxCombo(profile);
    } else {
      bb.comboStep += 1;
    }

    bb.stalkProgress = 1;
    bb.chaseProgress = 0;
    bb.pounceStart = { ...bb.catCenter };
    bb.pounceTarget = { ...bb.cursor };
    this.lastPouncePos = { ...bb.catCenter };
    bb.jumpDist = hypot2(bb.pounceStart, bb.pounceTarget);
    bb.lastJumpDist = Math.round(bb.jumpDist);
    bb.pounceElapsed = 0;

    const distNorm = clamp(bb.jumpDist / this.cfg.maxJumpDistRefPx, 0, 1);
    const calmDuration =
      this.cfg.pounceMinSec + (this.cfg.pounceMaxSec - this.cfg.pounceMinSec) * distNorm;
    const angerNorm = clamp(bb.anger / Math.max(1, this.cfg.maxAnger), 0, 1);
    const stalkBoost = bb.stalkMode === 'crouch_wiggle' ? this.cfg.crouchWiggleSpeedBoost : 1.0;
    const comboBoost = 1.0 + 0.06 * (bb.comboStep - 1);
    const speedMul = (1.0 + 0.42 * angerNorm) * stalkBoost * comboBoost;
    let T = Math.max(this.cfg.pounceFloorSec, calmDuration / speedMul);

    const deltaY = bb.pounceTarget.y - bb.pounceStart.y;
    const kind = this.pickTrajectory(deltaY, speedMul, profile);
    if (kind === 'flat_dash') {
      // Flat dash runs at 0.9x overall speed (slightly longer, smoother ground rush)
      T = T / 0.9;
    }
    bb.pounceDuration = T;
    bb.trajectory = kind;
    this.activePlan = buildTrajectoryPlan(kind, bb.pounceStart, bb.pounceTarget, T, this.rng);

    this.transition('pounce');
    this.hooks.onPounceStart?.(this.activePlan, bb.comboStep, bb.maxCombo, bb);
  }

  /**
   * Enter 1..2s chase (heated/grumpy only):
   *   - Phase A ('dash_in'): matches flat_dash's exact 0.9x speed ramp-up from rest!
   *   - Phase B ('drift'): once it blasts past the cursor (overshoots!), switches into low-drag inertial drift turns!
   */
  private enterChase(): void {
    const bb = this.bb;
    bb.stalkProgress = 0;
    bb.comboStep = 1;
    bb.maxCombo = 1;
    bb.chaseElapsed = 0;
    bb.chaseDuration = 1.0 + this.rng() * 1.0; // 1.0..2.0s
    bb.chaseProgress = 1;
    this.chasePos = { ...bb.catCenter };
    this.chaseTravelDist = 0;
    this.chaseContactTimer = 0;
    this.chasePhase = 'dash_in';

    // Match flat_dash's exact duration & peak speed curve!
    const dist = Math.max(240, hypot2(bb.catCenter, bb.cursor));
    const distNorm = clamp(dist / this.cfg.maxJumpDistRefPx, 0, 1);
    const calmDuration =
      this.cfg.pounceMinSec + (this.cfg.pounceMaxSec - this.cfg.pounceMinSec) * distNorm;
    const angerNorm = clamp(bb.anger / Math.max(1, this.cfg.maxAnger), 0, 1);
    const stalkBoost = bb.stalkMode === 'crouch_wiggle' ? this.cfg.crouchWiggleSpeedBoost : 1.0;
    const speedMul = (1.0 + 0.42 * angerNorm) * stalkBoost;
    this.chaseDashT = Math.max(this.cfg.pounceFloorSec, calmDuration / speedMul) / 0.9;
    this.chaseDashPeakSpeed = (dist / this.chaseDashT) * 1.55;

    // Start from near-zero speed just like flat_dash's quadratic burst start
    const dx = bb.cursor.x - bb.catCenter.x;
    const dy = bb.cursor.y - bb.catCenter.y;
    const d = Math.hypot(dx, dy);
    this.chaseVel = d > 1 ? { x: (dx / d) * 40, y: (dy / d) * 40 } : { x: 0, y: 0 };
    this.activePlan = null;
    this.transition('chase');
  }

  /** Detect high-speed impact into LEFT or RIGHT screen edges only (while moving into that edge) */
  private detectWallImpact(
    pos: Vec2,
    vel: Vec2,
    bounds: TeaserWandBounds,
  ): { wall: 'left' | 'right' | 'top' | 'bottom'; clamped: Vec2; nx: number; ny: number } | null {
    const minImpactSpeed = 65;
    let wall: 'left' | 'right' | null = null;
    let nx = 0;
    if (pos.x <= bounds.minX && vel.x < -minImpactSpeed) {
      wall = 'left';
      nx = 1;
    } else if (pos.x >= bounds.maxX && vel.x > minImpactSpeed) {
      wall = 'right';
      nx = -1;
    }
    if (!wall) return null;
    const clamped: Vec2 = {
      x: clamp(pos.x, bounds.minX, bounds.maxX),
      y: clamp(pos.y, bounds.minY, bounds.maxY),
    };
    return { wall, clamped, nx, ny: 0 };
  }

  /** Interrupt current pounce/chase on wall bonk, add extra anger, trigger nose-boop, recoil inward, then return to stalk! */
  private triggerWallBonk(
    wall: 'left' | 'right' | 'top' | 'bottom',
    clampedPos: Vec2,
    nx: number,
    ny: number,
    bounds: TeaserWandBounds,
  ): void {
    const bb = this.bb;
    this.activePlan = null;
    bb.stalkProgress = 0;
    bb.chaseProgress = 0;
    bb.comboStep = 1;
    bb.maxCombo = 1;
    const bonkAnger = Math.round(10 + this.rng() * 6); // +10..+16 extra anger from bonking nose into wall!
    bb.lastAngerDelta = bonkAnger;
    bb.anger = Math.min(this.cfg.maxAnger, bb.anger + bonkAnger);
    bb.moodTier = getMoodTier(bb.anger);
    bb.bonkTimer = 0;
    bb.bonkDuration = 0.85;
    this.bonkStartPos = { ...clampedPos };
    const recoilDist = 30;
    this.bonkRecoilPos = {
      x: clamp(clampedPos.x + nx * recoilDist, bounds.minX, bounds.maxX),
      y: clamp(clampedPos.y + ny * recoilDist, bounds.minY, bounds.maxY),
    };
    this.transition('bonk');
    this.hooks.onWallBonk?.(wall, bb);
  }

  private updatePerception(cursor: Vec2, catCenter: Vec2, dt: number): void {
    const bb = this.bb;
    bb.catCenter.x = catCenter.x;
    bb.catCenter.y = catCenter.y;

    if (!this.initializedCursor) {
      bb.cursor.x = cursor.x;
      bb.cursor.y = cursor.y;
      bb.prevCursor.x = cursor.x;
      bb.prevCursor.y = cursor.y;
      this.initializedCursor = true;
      return;
    }

    const safeDt = Math.max(1 / 240, Math.min(0.1, dt));
    const dx = cursor.x - bb.cursor.x;
    const dy = cursor.y - bb.cursor.y;
    const stepDist = Math.hypot(dx, dy);
    const vx = dx / safeDt;
    const vy = dy / safeDt;
    const speed = Math.hypot(vx, vy);

    const prevSpeed = Math.hypot(bb.prevVel.x, bb.prevVel.y);
    let reversalBonus = 0;
    if (speed > 45 && prevSpeed > 45) {
      const cosAng = (vx * bb.prevVel.x + vy * bb.prevVel.y) / (speed * prevSpeed);
      if (cosAng < 0.25) {
        reversalBonus = clamp((0.25 - cosAng) * 0.42, 0, 0.5);
      }
    }

    let gain = 0;
    if (stepDist >= 0.8 && speed >= 22) {
      const speedFactor = clamp(speed / 220, 0.35, 1.25);
      // Combine smooth time-based wiggle + direct displacement credit so gentle OR fast flicks trigger effortlessly!
      gain = (0.75 * speedFactor + reversalBonus * 1.35) * safeDt * 2.6 + clamp(stepDist / 95, 0, 0.09);
    }

    const decay = stepDist < 0.8 ? 0.22 * safeDt : 0.05 * safeDt;
    bb.wiggleScore = clamp(bb.wiggleScore + gain - decay, 0, 1);

    bb.prevCursor.x = bb.cursor.x;
    bb.prevCursor.y = bb.cursor.y;
    bb.cursor.x = cursor.x;
    bb.cursor.y = cursor.y;
    bb.prevVel.x = vx;
    bb.prevVel.y = vy;
  }

  public tick(
    cursor: Vec2,
    catCenter: Vec2,
    dt: number,
    bounds?: TeaserWandBounds,
  ): TeaserWandTickOutput {
    const safeDt = Math.max(0.001, Math.min(0.1, dt));
    this.updatePerception(cursor, catCenter, safeDt);
    const bb = this.bb;
    const profile = this.getProfile();

    // Node 0: RageQuit terminal state
    if (bb.state === 'rage_quit') {
      return { state: 'rage_quit', desiredCatCenter: null, shouldExitRageQuit: true };
    }

    // Node 3d: Wall Bonk stun (recoil inward smoothly while nose-boop plays, then return straight to Stalk!)
    if (bb.state === 'bonk') {
      bb.bonkTimer += safeDt;
      const recoilU = clamp(bb.bonkTimer / 0.18, 0, 1);
      const easeOut = 1 - (1 - recoilU) * (1 - recoilU);
      const pos: Vec2 = {
        x: this.bonkStartPos.x + (this.bonkRecoilPos.x - this.bonkStartPos.x) * easeOut,
        y: this.bonkStartPos.y + (this.bonkRecoilPos.y - this.bonkStartPos.y) * easeOut,
      };
      if (bb.bonkTimer >= bb.bonkDuration) {
        bb.catCenter.x = this.bonkRecoilPos.x;
        bb.catCenter.y = this.bonkRecoilPos.y;
        this.enterStalk();
        return { state: 'stalk', desiredCatCenter: { ...this.bonkRecoilPos }, shouldExitRageQuit: false };
      }
      return { state: 'bonk', desiredCatCenter: pos, shouldExitRageQuit: false };
    }

    // Node 3c: Two-phase Chase (1..2s):
    //   Phase A ('dash_in'): identical speed profile to flat_dash (0.9x) until reaching/passing cursor
    //   Phase B ('drift'): once it overshoots past cursor, switches to low-drag inertial drift U-turns!
    if (bb.state === 'chase') {
      bb.chaseElapsed += safeDt;
      bb.chaseProgress = clamp(1 - bb.chaseElapsed / Math.max(0.1, bb.chaseDuration), 0, 1);

      const dx = bb.cursor.x - this.chasePos.x;
      const dy = bb.cursor.y - this.chasePos.y;
      const dist = Math.hypot(dx, dy);

      if (this.chasePhase === 'dash_in') {
        const u = clamp(bb.chaseElapsed / Math.max(0.25, this.chaseDashT), 0, 1);
        // Exact flat_dash quadratic ramp-up (0..0.30) into full peak dash speed
        const targetSpeed =
          u < 0.30 ? this.chaseDashPeakSpeed * (u / 0.30) : this.chaseDashPeakSpeed;
        if (dist > 4) {
          const dirX = dx / dist;
          const dirY = dy / dist;
          const curSpd = Math.hypot(this.chaseVel.x, this.chaseVel.y);
          const curDirX = curSpd > 1 ? this.chaseVel.x / curSpd : dirX;
          const curDirY = curSpd > 1 ? this.chaseVel.y / curSpd : dirY;
          // Smoothly track cursor during the initial dash-in
          const blend = clamp(safeDt * 9.5, 0, 1);
          const nx = curDirX + (dirX - curDirX) * blend;
          const ny = curDirY + (dirY - curDirY) * blend;
          const nLen = Math.hypot(nx, ny) || 1;
          this.chaseVel.x = (nx / nLen) * targetSpeed;
          this.chaseVel.y = (ny / nLen) * targetSpeed;
        }
        // Hand off seamlessly to inertial drift the moment it reaches/overshoots cursor!
        const dot = dist > 4 ? (this.chaseVel.x * dx + this.chaseVel.y * dy) / dist : 0;
        if (
          (bb.chaseElapsed >= 0.16 && (dist <= 95 || dot < 0)) ||
          bb.chaseElapsed >= this.chaseDashT * 0.72
        ) {
          this.chasePhase = 'drift';
        }
      } else {
        const angerNorm = clamp(bb.anger / Math.max(1, this.cfg.maxAnger), 0, 1);
        const chaseSpeedMul = 1.0 + 0.30 * angerNorm;
        const screenSpan = bounds
          ? Math.max(1200, Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY))
          : 1800;
        const maxSpeed = screenSpan * 0.74 * chaseSpeedMul;
        const baseThrust = maxSpeed * 3.1;
        const drag = 1.25;

        if (dist > 4) {
          const dirX = dx / dist;
          const dirY = dy / dist;
          this.chaseVel.x += dirX * baseThrust * safeDt;
          this.chaseVel.y += dirY * baseThrust * safeDt;
        }
        const damp = Math.exp(-drag * safeDt);
        this.chaseVel.x *= damp;
        this.chaseVel.y *= damp;

        const spd = Math.hypot(this.chaseVel.x, this.chaseVel.y);
        if (spd > maxSpeed) {
          const s = maxSpeed / spd;
          this.chaseVel.x *= s;
          this.chaseVel.y *= s;
        }
      }

      const stepX = this.chaseVel.x * safeDt;
      const stepY = this.chaseVel.y * safeDt;
      this.chasePos.x += stepX;
      this.chasePos.y += stepY;
      this.chaseTravelDist += Math.hypot(stepX, stepY);

      // Wall bonk check during chase (after 0.10s launch grace)
      if (bounds && bb.chaseElapsed >= 0.10) {
        const impact = this.detectWallImpact(this.chasePos, this.chaseVel, bounds);
        if (impact) {
          this.triggerWallBonk(impact.wall, impact.clamped, impact.nx, impact.ny, bounds);
          return { state: 'bonk', desiredCatCenter: impact.clamped, shouldExitRageQuit: false };
        }
      }

      // Catch check during chase: require cursor to stay within reach for 0.14s (prevents fast fly-by false catches!)
      const chaseCatchDwellSec = 0.14;
      const inChaseReach =
        bb.chaseElapsed >= 0.22 && hypot2(this.chasePos, bb.cursor) <= this.cfg.hitRadiusPx * 0.78;
      if (inChaseReach) {
        this.chaseContactTimer += safeDt;
      } else {
        this.chaseContactTimer = Math.max(0, this.chaseContactTimer - safeDt * 3.5);
      }
      if (this.chaseContactTimer >= chaseCatchDwellSec) {
        this.chaseContactTimer = 0;
        bb.anger = 0;
        bb.caution = 0;
        this.grumpyAloofCount = 0;
        bb.moodTier = getMoodTier(0);
        bb.missStreak = 0;
        bb.lastAngerDelta = 0;
        bb.catchCount += 1;
        bb.chaseProgress = 0;
        bb.holdTimer = this.cfg.catchHoldSec;
        bb.wiggleScore = 0;
        this.transition('catch');
        this.hooks.onCatch?.({ ...this.chasePos }, bb);
        return { state: 'catch', desiredCatCenter: { ...this.chasePos }, shouldExitRageQuit: false };
      }

      // Chase timeout -> missed!
      if (bb.chaseElapsed >= bb.chaseDuration) {
        bb.chaseProgress = 0;
        bb.missStreak += 1;
        bb.missCount += 1;
        const effectiveDist = Math.min(this.cfg.maxJumpDistRefPx, this.chaseTravelDist * 0.45);
        bb.jumpDist = effectiveDist;
        bb.lastJumpDist = Math.round(effectiveDist);
        const delta = computeMissAngerDelta(
          bb.missStreak,
          effectiveDist,
          this.cfg.maxJumpDistRefPx,
          1.0,
          this.rng,
        );
        const cautionDelta = computeMissCautionDelta(
          effectiveDist,
          this.cfg.maxJumpDistRefPx,
          1.0,
          this.rng,
        );
        bb.lastAngerDelta = delta;
        bb.anger = Math.min(this.cfg.maxAnger, bb.anger + delta);
        bb.caution = Math.min(100, bb.caution + cautionDelta);
        bb.moodTier = getMoodTier(bb.anger);
        bb.wiggleScore = 0;
        bb.holdTimer = this.cfg.missHoldSec;
        this.transition('miss');
        this.hooks.onMiss?.({ ...this.chasePos }, delta, effectiveDist, bb);
        return { state: 'miss', desiredCatCenter: { ...this.chasePos }, shouldExitRageQuit: false };
      }

      return { state: 'chase', desiredCatCenter: { ...this.chasePos }, shouldExitRageQuit: false };
    }

    // Node 3: Active Pounce (sample pure trajectory plan)
    if (bb.state === 'pounce' && this.activePlan) {
      bb.pounceElapsed += safeDt;
      const pos = sampleTrajectory(this.activePlan, bb.pounceElapsed);
      const pounceVel: Vec2 = {
        x: (pos.x - this.lastPouncePos.x) / safeDt,
        y: (pos.y - this.lastPouncePos.y) / safeDt,
      };
      this.lastPouncePos = { ...pos };

      // Wall bonk check during pounce (after 0.10s launch grace)
      if (bounds && bb.pounceElapsed >= 0.10) {
        const impact = this.detectWallImpact(pos, pounceVel, bounds);
        if (impact) {
          this.triggerWallBonk(impact.wall, impact.clamped, impact.nx, impact.ny, bounds);
          return { state: 'bonk', desiredCatCenter: impact.clamped, shouldExitRageQuit: false };
        }
      }
      if (bb.pounceElapsed >= this.activePlan.duration) {
        bb.stalkProgress = 0;
        const distToWand = hypot2(bb.cursor, bb.pounceTarget);
        const cursorSpeed = Math.hypot(bb.prevVel.x, bb.prevVel.y);
        // Fast cursor zipping past the landing zone at high speed dodges the catch!
        if (distToWand <= this.cfg.hitRadiusPx && cursorSpeed < 1100) {
          // Caught! Immediately end any combo & clear anger + caution + grumpy sulk escalation
          bb.anger = 0;
          bb.caution = 0;
          this.grumpyAloofCount = 0;
          bb.moodTier = getMoodTier(0);
          bb.missStreak = 0;
          bb.lastAngerDelta = 0;
          bb.catchCount += 1;
          bb.holdTimer = this.cfg.catchHoldSec;
          bb.wiggleScore = 0;
          this.activePlan = null;
          this.transition('catch');
          this.hooks.onCatch?.({ ...bb.pounceTarget }, bb);
        } else {
          // Missed!
          bb.missStreak += 1;
          bb.missCount += 1;
          const comboMul = bb.comboStep > 1 ? this.cfg.comboFollowupAngerMul : 1.0;
          const delta = computeMissAngerDelta(
            bb.missStreak,
            bb.jumpDist,
            this.cfg.maxJumpDistRefPx,
            comboMul,
            this.rng,
          );
          // Full-combo whiff bonus: missing EVERY pounce in a 2-hit or 3-hit combo hurts extra!
          let extraAnger = 0;
          let extraCaution = 0;
          if (bb.maxCombo > 1 && bb.comboStep >= bb.maxCombo) {
            const scale = bb.maxCombo === 3 ? 1.65 : 1.0;
            extraAnger = Math.round((3.2 + this.rng() * 2.7) * scale);
            extraCaution = Math.round((4.5 + this.rng() * 3.4) * scale);
          }

          bb.lastAngerDelta = delta + extraAnger;
          bb.anger = Math.min(this.cfg.maxAnger, bb.anger + delta + extraAnger);
          const cautionDelta = computeMissCautionDelta(
            bb.jumpDist,
            this.cfg.maxJumpDistRefPx,
            comboMul,
            this.rng,
          );
          bb.caution = Math.min(100, bb.caution + cautionDelta + extraCaution);
          bb.moodTier = getMoodTier(bb.anger);
          bb.wiggleScore = 0;
          this.activePlan = null;
          this.hooks.onMiss?.({ ...bb.pounceTarget }, delta, bb.jumpDist, bb);

          // If combo has remaining follow-up pounces, finish the furious combo chain first!
          // Max anger (100) no longer exits the game; instead the cat sulks longer each time until caught!
          if (bb.comboStep < bb.maxCombo) {
            const [rMin, rMax] = this.cfg.reboundDurationRange;
            bb.reboundTimer = 0;
            bb.reboundDuration = rMin + this.rng() * (rMax - rMin);
            this.transition('rebound');
          } else {
            bb.holdTimer = this.cfg.missHoldSec;
            this.transition('miss');
          }
        }
        return {
          state: bb.state,
          desiredCatCenter: { ...bb.pounceTarget },
          shouldExitRageQuit: false,
        };
      }
      return { state: 'pounce', desiredCatCenter: pos, shouldExitRageQuit: false };
    }

    // Node 3b: Combo Rebound (brief pause to re-lock latest cursor & chain next pounce)
    if (bb.state === 'rebound') {
      bb.reboundTimer += safeDt;
      if (bb.reboundTimer >= bb.reboundDuration) {
        this.launchPounce(false);
      }
      return { state: bb.state, desiredCatCenter: null, shouldExitRageQuit: false };
    }

    // Node 4: Post-pounce Catch / Miss settle hold
    if (bb.state === 'catch' || bb.state === 'miss') {
      bb.holdTimer -= safeDt;
      if (bb.holdTimer <= 0) {
        this.enterWatch();
      }
      return { state: bb.state, desiredCatCenter: null, shouldExitRageQuit: false };
    }

    // Node 2: Stalk countdown (commits once triggered; creep_ambush does 1..3 stop-and-go horizontal steps)
    if (bb.state === 'stalk') {
      bb.stalkTimer += safeDt;
      const u = clamp(bb.stalkTimer / Math.max(0.05, bb.stalkDuration), 0, 1);
      bb.stalkProgress = u;

      let creepPos: Vec2 | null = null;
      if (
        bb.stalkMode === 'creep_ambush' &&
        bb.maxCreepSteps > 0 &&
        Math.abs(bb.creepTargetX - bb.creepStartX) > 2
      ) {
        // Multi-step stop-and-go sneak: each step spends 55% smoothly creeping, 45% frozen watching!
        const n = bb.maxCreepSteps;
        const scaled = u * n;
        const stepIdx = Math.min(n - 1, Math.floor(scaled));
        const stepFrac = clamp(scaled - stepIdx, 0, 1);
        bb.creepStep = stepIdx + 1;
        const moveU = clamp(stepFrac / 0.55, 0, 1);
        const smoothMove = moveU * moveU * (3 - 2 * moveU);
        const totalFrac = (stepIdx + smoothMove) / n;
        creepPos = {
          x: bb.creepStartX + (bb.creepTargetX - bb.creepStartX) * totalFrac,
          y: bb.creepAnchorY,
        };
      }

      if (u >= 1) {
        if (profile.chaseChance > 0 && this.rng() < profile.chaseChance) {
          this.enterChase();
          return { state: 'chase', desiredCatCenter: creepPos, shouldExitRageQuit: false };
        }
        this.launchPounce(true);
        return { state: 'pounce', desiredCatCenter: creepPos, shouldExitRageQuit: false };
      }
      return { state: 'stalk', desiredCatCenter: creepPos, shouldExitRageQuit: false };
    }

    // Node 1: Watch (aloof -> focused -> stalk)
    bb.stalkProgress = 0;
    if (bb.watchMode === 'aloof') {
      // Accumulate break meter smoothly while wiggling; closer wand breaks aloof MUCH faster (0.55x far -> 2.65x near)!
      const distToCat = hypot2(bb.cursor, bb.catCenter);
      const proximityMul = 0.55 + 2.10 * clamp(1 - (distToCat - 140) / 760, 0, 1);
      const moveSpeed = Math.hypot(bb.prevVel.x, bb.prevVel.y);
      if (moveSpeed >= 45 || bb.wiggleScore >= 0.08) {
        const activity = clamp(Math.max(bb.wiggleScore * 2.2, moveSpeed / 360), 0.35, 1.6);
        this.aloofBreakMeter += activity * proximityMul * safeDt * 1.15;
      } else {
        // Very gentle decay when completely still so player doesn't lose progress between strokes
        this.aloofBreakMeter = Math.max(0, this.aloofBreakMeter - 0.08 * safeDt);
      }

      bb.aloofBreakProgress = clamp(
        this.aloofBreakMeter / Math.max(0.2, this.currentAloofThreshold),
        0,
        1,
      );
      if (this.aloofBreakMeter >= this.currentAloofThreshold) {
        bb.watchMode = 'focused';
        this.aloofBreakMeter = 0;
        bb.wiggleScore = 0;
        bb.aloofBreakProgress = 1;
        this.hooks.onWatchModeChange?.('focused', bb);
      }
      return { state: 'watch', desiredCatCenter: null, shouldExitRageQuit: false };
    }

    // Focused Watch: a single wiggle commits straight into Stalk!
    if (bb.wiggleScore >= this.cfg.wiggleTriggerThreshold) {
      this.enterStalk();
    }
    return { state: bb.state, desiredCatCenter: null, shouldExitRageQuit: false };
  }
}
