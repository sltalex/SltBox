export interface SocialGesture { kind: "wave" | "highfive" | "play"; started: number; side: number }

/** A bounded round of alternating paw swats; toy and paws share the same timeline. */
export function yarnPlayPose(gesture: SocialGesture | null, now: number) {
  if (!gesture || gesture.kind !== 'play' || !Number.isFinite(now) || !Number.isFinite(gesture.started)) return null;
  const age = now - gesture.started;
  if (age < 0 || age >= 6.8) return null;
  const phase = age * Math.PI * 2 / 1.4;
  const envelope = Math.min(1, age / .25, (6.8 - age) / .4);
  return { x: Math.sin(phase) * .65, y: .49 + Math.abs(Math.sin(phase * 2)) * .055,
    z: 1.02, roll: -Math.sin(phase) * 3.6, side: Math.cos(phase) >= 0 ? -1 : 1,
    lift: Math.abs(Math.cos(phase)) * .24, envelope };
}

/** Time and coordinates are seconds and cat-local units in both renderers. */
export function socialPawPose(gesture: SocialGesture | null, now: number, side: number) {
  if (!gesture || gesture.kind === 'play' || !Number.isFinite(now) || !Number.isFinite(gesture.started) || side !== gesture.side) return null;
  const age = now - gesture.started;
  if (age < 0 || age >= 2.6) return null;
  const lift = Math.min(1, age / .25, (2.6 - age) / .35);
  const swing = gesture.kind === "wave" ? Math.sin(Math.max(0, age - .25) * 13) * lift : 0;
  const reach = gesture.kind === "highfive" ? lift : 0;
  return { lift, swing, reach };
}
