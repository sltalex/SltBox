import type { PetSession, SocialState } from "./socialBridge";

export interface VisitPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  gait: number;
  lookX: number;
  lookY: number;
  action: "greet" | "chase" | "butterfly" | "rest";
  reach: number;
  crouch?: number;
  landing?: number;
  /** Continuous elapsed seconds; the renderer supplies each gesture's frequency. */
  phase: number;
}

export interface VisitFrame {
  actors: [VisitPose, VisitPose];
  butterfly: { x: number; y: number; z: number; visible: boolean };
  action: VisitPose["action"];
}

export interface VisitGroupFrame extends Omit<VisitFrame, "actors"> { actors: VisitPose[] }
export const MAX_VISITORS = 5;

export interface PartyGuestLayout {
  left: number;
  width: number;
}

/** Keep the centered local cat's main window clear when the guest overlay renders peers. */
export function partyGuestLayout(peerCount: number, peerIndex: number): PartyGuestLayout {
  const peers = Number.isFinite(peerCount) ? Math.max(1, Math.min(5, Math.floor(peerCount))) : 1;
  const index = Number.isFinite(peerIndex) ? Math.max(0, Math.min(peers - 1, Math.floor(peerIndex))) : 0;
  const leftCount = Math.floor(peers / 2);
  const rightCount = peers - leftCount;
  const sideWidth = 0.29;
  if (index < leftCount) {
    const width = sideWidth / Math.max(1, leftCount);
    return { left: index * width, width };
  }
  const rightIndex = index - leftCount;
  const width = sideWidth / Math.max(1, rightCount);
  return { left: 1 - sideWidth + rightIndex * width, width };
}

/** Use this as THREE camera.zoom and as the overlay projection's viewScale. */
export function visitViewScale(actorCount: number, width = 1000, height = 480): number {
  const count = Number.isFinite(actorCount) ? Math.max(2, Math.min(6, Math.floor(actorCount))) : 2;
  const aspect = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 ? width / height : 1000 / 480;
  // The closest depth lane needs room below its feet, even in a very wide window.
  const frontLane = (count - 1) * 0.425;
  const feet = projectVisitPoint({ x: 0, y: -0.08, z: frontLane + 1.7 }, 1000, 480).y;
  const head = projectVisitPoint({ x: 0, y: 3.9, z: frontLane + 1.2 }, 1000, 480).y;
  const verticalFit = 216 / Math.max(Math.abs(feet - 240), Math.abs(head - 240));
  return Math.min(1, verticalFit, [1, 1, 0.68, 0.62, 0.56, 0.50, 0.46][count] * aspect / (1000 / 480));
}

const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const smooth = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};
/** Preserve the duet API while sharing the same independent movement with larger groups. */
export function sampleVisit(elapsedSeconds: number, reducedMotion = false): VisitFrame {
  const frame = sampleVisitGroup(elapsedSeconds, 2, reducedMotion);
  return { ...frame, actors: frame.actors as [VisitPose, VisitPose] };
}

/** Return a stable, deduplicated roster; expiry order never controls actor identity. */
export function incomingVisits(state: SocialState | undefined, nowSeconds: number): PetSession[] {
  const me = state?.me?.user_id;
  if (!state?.connected || typeof me !== "string" || !me.trim() || !Number.isFinite(nowSeconds) || !Array.isArray(state.sessions)) return [];
  const candidates = state.sessions.filter((session) => session.kind === "visit" && session.status === "active"
    && session.recipient === me && typeof session.id === "string" && !!session.id
    && typeof session.other?.user_id === "string" && !!session.other.user_id.trim() && session.other.user_id !== me
    && session.sender === session.other.user_id
    && Number.isFinite(session.expires_at) && session.expires_at > nowSeconds)
    .sort((a, b) => a.other.user_id < b.other.user_id ? -1 : a.other.user_id > b.other.user_id ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const users = new Set<string>();
  return candidates.filter(session => {
    if (users.has(session.other.user_id)) return false;
    users.add(session.other.user_id); return true;
  }).slice(0, MAX_VISITORS);
}

export function incomingVisit(state: SocialState | undefined, nowSeconds: number): PetSession | undefined {
  return incomingVisits(state, nowSeconds)[0];
}

/** The native shared window survives additions, departures and snapshot reordering. */
export function visitSceneKey(state: SocialState | undefined, nowSeconds: number): string {
  return incomingVisits(state, nowSeconds).length ? `${state!.me!.user_id}:visitors` : "";
}

/** A separate eased route for each cat lets a pursuer catch, pass and become the leader. */
function chaseRoute(local: number, index: number, home: number): { x: number; velocity: number } {
  const pair = Math.floor(index / 2), follower = index % 2 !== 0;
  const progress = clamp(local / 12);
  const routeTime = local + pair * 0.45 * Math.sin(Math.PI * progress);
  const timeRate = 1 + pair * 0.45 * Math.PI / 12 * Math.cos(Math.PI * progress);
  const direction = pair % 2 ? -1 : 1;
  const range = 4.8 + pair * 0.45;
  const times = follower
    ? [0, 2.15, 2.65, 4.45, 5.05, 7.8, 8.45, 10, 10.75, 12]
    : [0, 1.8, 2.4, 4.7, 5.25, 7.5, 8.15, 10.15, 10.65, 12];
  // Other pairs turn a little earlier or later, rather than forming one marching line.
  const delay = pair * 0.13;
  const knots = times.map((time, step) => step === 0 || step === times.length - 1 ? time : time + delay * Math.sin(step * 1.4));
  const values = (follower
    ? [home, range - 1.35, range + 0.15, -range + 1.4, -range - 0.1, range - 1.5, range * 0.97, -range * 0.6 + 1, -range * 0.6 - 0.4, home]
    : [home, range, range - 0.25, -range, -range + 0.2, range * 0.95, range * 0.8, -range * 0.6, -range * 0.4, home])
    .map((value, step) => step === 0 || step === knots.length - 1 ? value : value * direction);
  let segment = 0;
  while (segment < knots.length - 2 && routeTime > knots[segment + 1]) segment++;
  const duration = knots[segment + 1] - knots[segment];
  const u = clamp((routeTime - knots[segment]) / duration);
  // Quintic easing starts and stops with zero acceleration, including at a catch or turn.
  const eased = u * u * u * (10 + u * (-15 + 6 * u));
  const rate = 30 * u * u * (1 - u) * (1 - u) / duration;
  const distance = values[segment + 1] - values[segment];
  return { x: values[segment] + distance * eased, velocity: distance * rate * timeRate };
}

/** A 42-second visit: individual greetings, loose pursuit, butterfly play and a rest. */
export function sampleVisitGroup(elapsedSeconds: number, actorCount: number, reducedMotion = false): VisitGroupFrame {
  const count = Number.isFinite(actorCount) ? Math.max(2, Math.min(6, Math.floor(actorCount))) : 2;
  const elapsed = Number.isFinite(elapsedSeconds) ? Math.max(0, elapsedSeconds) : 0;
  const time = elapsed % 42;
  const action: VisitPose["action"] = time < 5 ? "greet" : time < 17 ? "chase" : time < 35 ? "butterfly" : "rest";
  const actors = Array.from({ length: count }, (_, index): VisitPose => {
    const x = count === 2 ? (index ? 1.3 : -1.3) : (index - (count - 1) / 2) * 2.8;
    const side = index < count / 2 ? 1 : -1;
    return { x, y: 0, z: 0, yaw: side * 0.25, gait: 0, lookX: side * 0.45, lookY: 0, action, reach: 0, crouch: 0, landing: 0,
      phase: elapsed * (0.91 + index * 0.047) + index * 0.43 };
  });
  const butterfly = { x: 0, y: 2, z: 0.55, visible: action === "butterfly" };
  if (reducedMotion) {
    if (butterfly.visible) actors.forEach(actor => { actor.lookX = clamp(-actor.x / 2, -1, 1); actor.lookY = 0.35; });
    return { actors, butterfly, action };
  }
  if (action === "greet") {
    const envelope = Math.sin(Math.PI * time / 5) ** 2;
    actors.forEach((actor, index) => { actor.reach = envelope * (0.4 + 0.25 * Math.sin(time * (1.7 + index * 0.13) + index) ** 2); });
  } else if (action === "chase") {
    const local = time - 5;
    const blend = smooth(local / 0.8) * smooth((12 - local) / 0.8);
    actors.forEach((actor, index) => {
      const home = actor.x;
      const route = chaseRoute(local, index, home);
      // Look through a turn instead of snapping to front at every zero-velocity knot.
      const turnVelocity = (chaseRoute(Math.min(12, local + 0.36), index, home).x
        - chaseRoute(Math.max(0, local - 0.36), index, home).x) / 0.72;
      actor.x = route.x;
      // Small depth lanes allow a caught cat to turn and the pursuer to pass beside it.
      actor.z = (index - (count - 1) / 2) * 0.85 * blend;
      actor.yaw += (Math.tanh(turnVelocity / 2.2) * 1.15 - actor.yaw) * blend;
      actor.gait = clamp(Math.abs(route.velocity) / 2.4) * blend;
      actor.lookX = Math.tanh(turnVelocity / 2.2) * blend + actor.lookX * (1 - blend);
      actor.lookY = -0.1 * blend;
      const catchBeat = Math.exp(-(((local - (index % 2 ? 2.65 : 2.4)) / 0.2) ** 2));
      actor.reach = catchBeat * 0.28 * blend;
    });
  } else if (action === "butterfly") {
    const local = time - 17, u = local / 18, envelope = Math.sin(Math.PI * u) ** 2;
    const turn = Math.min(5, Math.floor(local / 3)), beat = local % 3;
    const active = count === 2 ? (turn % 2 ? 0 : 1) : turn % count;
    const previous = count === 2 ? 1 - active : (turn + count - 1) % count;
    const flight = smooth(beat / 0.6);
    butterfly.x = actors[previous].x + (actors[active].x - actors[previous].x) * flight;
    butterfly.y = 1.85 + 0.32 * Math.sin(local * 2.2) + 0.16 * Math.cos(local * 3.7);
    butterfly.z = 0.55 + 0.12 * Math.sin(local * 1.1);
    const attention = smooth(local / 0.8) * smooth((18 - local) / 0.8);
    const pounce = Math.sin(Math.PI * clamp((beat - 0.3) / 1.1)) ** 2 * envelope;
    actors.forEach((actor, index) => {
      actor.y = index === active ? pounce * 0.48 : 0;
      actor.reach = index === active ? pounce : 0;
      actor.crouch = index === active ? Math.sin(Math.PI * clamp(beat / 0.3)) ** 2 * envelope : 0;
      actor.landing = index === active ? Math.sin(Math.PI * clamp((beat - 1.4) / 0.45)) ** 2 * envelope : 0;
      actor.lookX = actor.lookX * (1 - attention) + clamp((butterfly.x - actor.x) / 1.8, -1, 1) * attention;
      actor.lookY = clamp((butterfly.y - 1.5) * 0.8, -0.3, 0.7) * attention;
      actor.yaw += clamp((butterfly.x - actor.x) * 0.1, -0.16, 0.16) * attention;
    });
  }
  return { actors, butterfly, action };
}

/** Pixel coordinates for the renderer's perspective camera (29 degrees, no camera roll). */
export function projectVisitPoint(point: { x: number; y: number; z: number }, width: number, height: number, viewScale = 1): { x: number; y: number } {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
  const safeHeight = Number.isFinite(height) ? Math.max(0, height) : 0;
  if (!safeWidth || !safeHeight || ![point.x, point.y, point.z].every(Number.isFinite)) return { x: safeWidth / 2, y: safeHeight / 2 };
  const dy = 5 - 1.35, dz = 10.2 - 0.45;
  const length = Math.hypot(dy, dz), sin = dy / length, cos = dz / length;
  const relativeY = point.y - 5, relativeZ = point.z - 10.2;
  const depth = Math.max(0.01, -sin * relativeY - cos * relativeZ);
  const vertical = cos * relativeY - sin * relativeZ;
  const halfHeight = depth * Math.tan(29 * Math.PI / 360);
  const zoom = Number.isFinite(viewScale) && viewScale > 0 ? viewScale : 1;
  return { x: safeWidth / 2 + point.x / halfHeight * safeHeight / 2 * zoom,
    y: safeHeight / 2 - vertical / halfHeight * safeHeight / 2 * zoom };
}
