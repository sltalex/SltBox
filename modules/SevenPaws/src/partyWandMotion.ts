import { buildTrajectoryPlan, sampleTrajectory, type Vec2 } from './pounceTrajectories';
import type { WandCue } from './partyWand';
import type { TeaserWandVisualState } from './teaserWandTypes';

export const PARTY_WAND_BEAT_MS = 6000;
const trajectories = ['parabola', 'curved_arc', 'flat_dash', 'overshoot'] as const;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const unit = (value: number) => clamp(value, 0, 1);
const blend = (a: number, b: number, t: number) => a + (b - a) * unit(t);
const smooth = (t: number) => t * t * (3 - 2 * t);

/** The horizontal catch window uses the existing server's 0–1000 aim scale. */
export function samplePartyFeather(cue: WandCue, elapsed: number, previous?: WandCue): Vec2 {
  let x: number;
  if (elapsed < cue.open_ms) {
    const progress = unit(elapsed / cue.open_ms);
    const turn = [.45, .65, .33][cue.pattern] ?? .45;
    const start = previous ? blend(previous.dodge, cue.from, smooth(unit(elapsed / 480))) : cue.from;
    x = progress < turn ? blend(start, cue.dodge, smooth(progress / turn))
      : blend(cue.dodge, cue.target, smooth((progress - turn) / (1 - turn)));
  } else if (elapsed <= cue.close_ms) {
    x = blend(cue.target, cue.target + cue.drift, (elapsed - cue.open_ms) / (cue.close_ms - cue.open_ms));
  } else {
    x = blend(cue.target + cue.drift, cue.dodge, (elapsed - cue.close_ms) / 650);
  }
  const phase = unit(elapsed / PARTY_WAND_BEAT_MS);
  const swing = Math.sin(phase * Math.PI * 2);
  const dodge = Math.sin(Math.PI * unit((elapsed - cue.close_ms) / 650));
  const y = .65 + .105 * swing * (cue.pattern === 1 ? -1 : 1) - .17 * dodge;
  return { x, y };
}

function actorSeed(id: string) {
  let hash = 2166136261;
  for (const character of id) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return hash >>> 0;
}

/** All desktops simulate each cat's approach from the same round, cue and account. */
export function planPartyAttempt(roundId: string, cue: WandCue, actorId: string) {
  const seed = actorSeed(`${roundId}:${cue.number}:${actorId}`);
  const error = (seed >>> 16) % 347 - 173;
  const close = cue.close_ms;
  const open = cue.open_ms;
  // Some cats jump at the bait's first feint, others wait or react to its escape.
  const timing = (seed >>> 4) % 10;
  const variance = (seed >>> 8) % 480;
  const landing = timing < 2 ? open - 280 + variance : timing < 4 ? close - 220 + variance
    : open + 180 + (seed % Math.max(1, close - open - 600));
  const observed = samplePartyFeather(cue, landing - 95);
  const aim = Math.round(clamp(observed.x + error, 60, 940));
  return { landing, aim, y: observed.y, trajectory: trajectories[seed % 4], lane: ((seed >>> 20) % 5 - 2) * 4 };
}

type Attempt = ReturnType<typeof planPartyAttempt>;

export function preparePartyWandPounce(plan: Attempt, target: Vec2, viewportHeight: number) {
  const home = { x: 0, y: 0 };
  const side: -1 | 1 = target.x < 0 ? -1 : 1;
  const creep = Math.abs(target.x) > 60;
  const launch = { x: creep ? side * Math.min(Math.abs(target.x) * .27, 118) : 0, y: 0 };
  const flight = clamp(Math.hypot(target.x - launch.x, target.y) / 880 + .29, .34, .87);
  const flightStart = plan.landing / 1000 - flight;
  const stalkStart = Math.max(0, flightStart - .88);
  const returnStart = plan.landing / 1000 + .43;
  const pounce = buildTrajectoryPlan(plan.trajectory, launch, target, flight, () => .5);
  const retreat = buildTrajectoryPlan('flat_dash', target, home, .50, () => .5);

  return (elapsed: number, gaze: Vec2, hit?: boolean) => {
    const t = elapsed / 1000;
    const stalking = t >= stalkStart && t < flightStart;
    const flying = t >= flightStart && t < plan.landing / 1000;
    const returning = t >= returnStart && t < returnStart + retreat.duration;
    const landed = t >= plan.landing / 1000;
    const stalkProgress = unit((t - stalkStart) / Math.max(.01, flightStart - stalkStart));
    const pounceProgress = unit((t - flightStart) / flight);
    let position = home;
    if (stalking) position = { x: launch.x * smooth(stalkProgress), y: 0 };
    else if (flying) position = sampleTrajectory(pounce, t - flightStart);
    else if (returning) position = sampleTrajectory(retreat, t - returnStart);
    else if (landed && t < returnStart) position = target;
    // Keep the free-wand jump's arc inside the transparent desktop window.
    const fitted = { x: position.x, y: Math.max(-viewportHeight * .42, position.y) };
    const facing = returning ? -side as -1 | 1 : stalking || flying || (landed && t < returnStart)
      ? side : gaze.x < 0 ? -1 : 1;
    const btState = stalking ? 'stalk' : flying ? 'pounce' : returning ? 'chase'
      : landed && hit !== undefined && t < returnStart + retreat.duration + .26 ? hit ? 'catch' : 'miss' : 'watch';
    const visuals: TeaserWandVisualState = {
      active: true, btState, moodTier: 'calm', aloof: false,
      stalkMode: creep ? 'creep_ambush' : 'crouch_wiggle', stalkProgress,
      creepStep: creep ? Math.ceil(stalkProgress * 2) : 0, maxCreepSteps: creep ? 2 : 0,
      trajectory: plan.trajectory, pounceProgress, facing, velX: 0, velY: 0,
      isDrifting: false, isSkidding: flying && plan.trajectory === 'overshoot' && pounceProgress > .58,
      gazeX: clamp((gaze.x - fitted.x) / 150, -1, 1), gazeYUp: clamp((fitted.y - gaze.y) / 140, -1, 1),
    };
    return { position: fitted, visuals };
  };
}
