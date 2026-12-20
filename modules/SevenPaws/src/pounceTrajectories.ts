import type { TeaserWandTrajectoryKind } from './teaserWandTypes';

export interface Vec2 {
  x: number;
  y: number;
}

export interface TrajectoryPlan {
  kind: TeaserWandTrajectoryKind;
  start: Vec2;
  target: Vec2;
  duration: number;
  /** Parabola fields */
  vx: number;
  vy0: number;
  gravity: number;
  /** Curved-arc fields */
  pullback: Vec2;
  ctrl: Vec2;
  /** Flat-dash / overshoot fields */
  shallowLift: number;
  overshootOffset: Vec2;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Pure stateless trajectory builder for all 4 cat pounce modes:
 *   1. parabola   - Newtonian constant-gravity projectile
 *   2. curved_arc - 12% backward anticipation pullback + quadratic Bezier side-arc
 *   3. flat_dash  - low ground-skimming burst with smooth friction brake
 *   4. overshoot  - fast lunge sliding past target then spring-braking back
 */
export function buildTrajectoryPlan(
  kind: TeaserWandTrajectoryKind,
  start: Vec2,
  target: Vec2,
  durationSec: number,
  rng: () => number = Math.random,
): TrajectoryPlan {
  const T = Math.max(0.24, durationSec);
  const dx = target.x - start.x;
  const dy = target.y - start.y;
  const dist = Math.hypot(dx, dy);
  const dirX = dist > 1e-3 ? dx / dist : 1;
  const dirY = dist > 1e-3 ? dy / dist : 0;

  // 1) Newtonian parabola parameters
  const arcHeight = clamp(100 + dist * 0.24, 110, 320);
  const gravity = (8 * arcHeight) / (T * T);
  const vx = dx / T;
  const vy0 = dy / T - 0.5 * gravity * T;

  // 2) Anticipation pullback + curved lateral Bezier control point
  const pullDist = 18 + rng() * 10;
  const pullback: Vec2 = {
    x: start.x - dirX * pullDist,
    y: start.y - dirY * pullDist * 0.5,
  };
  const sideSign = rng() < 0.5 ? -1 : 1;
  const sideOffset = (85 + rng() * 65) * sideSign * clamp(dist / 360, 0.45, 1.15);
  const upLift = 65 + rng() * 55;
  const nx = -dirY;
  const ny = dirX;
  const midX = (pullback.x + target.x) * 0.5;
  const midY = (pullback.y + target.y) * 0.5;
  const ctrl: Vec2 = {
    x: midX + nx * sideOffset,
    y: midY + ny * sideOffset * 0.35 - upLift,
  };

  // 3) Flat-dash shallow lift & dramatic overshoot slide vector
  const shallowLift = clamp(16 + dist * 0.03, 16, 36);
  const overDist = clamp(95 + dist * 0.16, 95, 220);
  const overshootOffset: Vec2 = {
    x: dirX * overDist,
    y: dirY * overDist * 0.55,
  };

  return {
    kind,
    start: { ...start },
    target: { ...target },
    duration: T,
    vx,
    vy0,
    gravity,
    pullback,
    ctrl,
    shallowLift,
    overshootOffset,
  };
}

/**
 * Pure stateless trajectory evaluator: maps elapsed time t in [0, plan.duration] to screen Vec2.
 */
export function sampleTrajectory(plan: TrajectoryPlan, elapsedSec: number): Vec2 {
  const t = clamp(elapsedSec, 0, plan.duration);
  const u = clamp(t / Math.max(0.05, plan.duration), 0, 1);

  switch (plan.kind) {
    case 'parabola': {
      return {
        x: plan.start.x + plan.vx * t,
        y: plan.start.y + plan.vy0 * t + 0.5 * plan.gravity * t * t,
      };
    }

    case 'curved_arc': {
      // Phase A (0..0.12): crisp backward anticipation pullback
      const pullFrac = 0.12;
      if (u < pullFrac) {
        const p = u / pullFrac;
        const ease = p * (2 - p);
        return {
          x: plan.start.x + (plan.pullback.x - plan.start.x) * ease,
          y: plan.start.y + (plan.pullback.y - plan.start.y) * ease,
        };
      }
      // Phase B (0.12..1.0): quadratic Bezier curve from pullback -> ctrl -> target
      const q = (u - pullFrac) / (1 - pullFrac);
      const eq = 1 - Math.pow(1 - q, 2.2);
      const m = 1 - eq;
      return {
        x: m * m * plan.pullback.x + 2 * m * eq * plan.ctrl.x + eq * eq * plan.target.x,
        y: m * m * plan.pullback.y + 2 * m * eq * plan.ctrl.y + eq * eq * plan.target.y,
      };
    }

    case 'flat_dash': {
      // C1-continuous snappy burst start -> high-speed glide -> friction brake (zero discontinuity!)
      const s =
        u < 0.30
          ? (u / 0.30) * (u / 0.30) * 0.25
          : 0.25 + 0.75 * (1 - Math.pow(1 - (u - 0.30) / 0.70, 2.4));
      const lift = Math.sin(u * Math.PI) * plan.shallowLift;
      return {
        x: plan.start.x + (plan.target.x - plan.start.x) * s,
        y: plan.start.y + (plan.target.y - plan.start.y) * s - lift,
      };
    }

    case 'overshoot': {
      // Phase A (0..0.58): fast low-arc lunge blasting through target at u = 0.58
      // Phase B (0.58..1.0): dramatic inertial slide well past target, then damped brake back to target
      const hitU = 0.58;
      if (u <= hitU) {
        const p = u / hitU;
        const ease = 1 - Math.pow(1 - p, 2.0);
        const lift = Math.sin(p * Math.PI) * (plan.shallowLift * 1.15);
        return {
          x: plan.start.x + (plan.target.x - plan.start.x) * ease,
          y: plan.start.y + (plan.target.y - plan.start.y) * ease - lift,
        };
      }
      const r = (u - hitU) / (1 - hitU); // 0..1
      // Smooth sine-damped overshoot hump: 0 -> dramatic peak(~1.05) -> 0 cleanly at r=1
      const hump = Math.sin(r * Math.PI) * Math.exp(-r * 0.75) * 1.45;
      return {
        x: plan.target.x + plan.overshootOffset.x * hump,
        y: plan.target.y + plan.overshootOffset.y * hump,
      };
    }
  }
}
