export type TeaserWandMoodTier = 'calm' | 'heated' | 'grumpy';

export type TeaserWandWatchMode = 'aloof' | 'focused';

export type TeaserWandStalkMode = 'crouch_wiggle' | 'creep_ambush';

export type TeaserWandTrajectoryKind = 'parabola' | 'curved_arc' | 'flat_dash' | 'overshoot';

export type TeaserWandBTState =
  | 'watch'
  | 'stalk'
  | 'pounce'
  | 'chase'
  | 'bonk'
  | 'rebound'
  | 'catch'
  | 'miss'
  | 'rage_quit';

export interface TeaserWandBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Per-frame visual & motion telemetry fed into 3D/2D cat engines & comic VFX */
export interface TeaserWandVisualState {
  active: boolean;
  btState: TeaserWandBTState;
  moodTier: TeaserWandMoodTier;
  aloof: boolean;
  stalkMode: TeaserWandStalkMode;
  stalkProgress: number; // 0..1
  creepStep: number;
  maxCreepSteps: number;
  trajectory: TeaserWandTrajectoryKind;
  pounceProgress: number; // 0..1
  /** Horizontal facing direction: -1 = left, +1 = right (all poses mirror symmetrically!) */
  facing: -1 | 1;
  /** Normalized screen velocity [-1..1] for physical lean, banking & skid */
  velX: number;
  velY: number;
  /** True during sharp chase drift/U-turn */
  isDrifting: boolean;
  /** True during overshoot skid-brake phase */
  isSkidding: boolean;
  gazeX: number; // -1..1
  gazeYUp: number; // -1..1
}

export interface TeaserWandSnapshot {
  active: boolean;
  moodTier: TeaserWandMoodTier;
  state: TeaserWandBTState;
  watchMode: TeaserWandWatchMode;
  stalkMode: TeaserWandStalkMode;
  creepStep: number;
  maxCreepSteps: number;
  trajectory: TeaserWandTrajectoryKind;
  comboStep: number;
  maxCombo: number;
  anger: number; // 0..100
  caution: number; // 0..100
  stalkProgress: number; // 0..1
  aloofBreakProgress: number; // 0..1
  chaseProgress: number; // 0..1
  missStreak: number;
  catchCount: number;
  missCount: number;
  wiggleScore: number; // 0..1
  lastAngerDelta: number;
  lastJumpDist: number;
  hideHud?: boolean;
  exitReason?: 'manual' | 'rage_quit' | 'switch_mode' | 'privacy' | 'escape';
}

export type TeaserWandMenuCommand =
  | { action: 'start' }
  | { action: 'stop' }
  | { action: 'toggle' }
  | { action: 'set-hide-hud'; hideHud: boolean };

export interface TeaserWandScreenState {
  cursorX: number;
  cursorY: number;
  winX: number;
  winY: number;
  winW: number;
  winH: number;
  monitorLeft: number;
  monitorTop: number;
  monitorRight: number;
  monitorBottom: number;
  scaleFactor: number;
}

export function createDefaultTeaserWandSnapshot(): TeaserWandSnapshot {
  return {
    active: false,
    moodTier: 'calm',
    state: 'watch',
    watchMode: 'focused',
    stalkMode: 'crouch_wiggle',
    creepStep: 0,
    maxCreepSteps: 0,
    trajectory: 'parabola',
    comboStep: 1,
    maxCombo: 1,
    anger: 0,
    caution: 0,
    stalkProgress: 0,
    aloofBreakProgress: 0,
    chaseProgress: 0,
    missStreak: 0,
    catchCount: 0,
    missCount: 0,
    wiggleScore: 0,
    lastAngerDelta: 0,
    lastJumpDist: 0,
    hideHud: false,
  };
}
