import { invoke } from "@tauri-apps/api/core";
import type { CatInput } from "./types";
import type { SocialState, PetProfile } from "./socialBridge";
import type { SevenPawsPet } from "./pet/sevenPaws";

export interface VisitInputActivity { user_id: string; epoch: string; seq: number; typing: number; mouse: number; updated_at: number }
export interface ActivityPlayback { key: string; updatedAt?: number; timers: Set<ReturnType<typeof setTimeout>> }

/** Only active visits can expose a roster or publish activity. */
export function visitRoster(state: SocialState | undefined, now: number): PetProfile[] {
  const me = state?.me;
  if (!state?.connected || !me?.user_id || !Number.isFinite(now)) return [];
  const visits = state.sessions?.filter(session => session.kind === "visit" && session.status === "active"
    && session.expires_at > now && [session.sender, session.recipient].includes(me.user_id)) ?? [];
  if (!visits.length) return [];
  const supplied = state.visit_roster?.length ? state.visit_roster : [me, ...visits.map(visit => visit.other)];
  const seen = new Set<string>();
  return supplied.filter(profile => {
    if (!profile?.user_id || seen.has(profile.user_id)) return false;
    seen.add(profile.user_id); return true;
  }).slice(0, 6);
}

let owner = "", enabled = false, typing = 0, mouse = 0, seq = 0, lastMouse = -Infinity;
let epoch = crypto.randomUUID().replaceAll("-", "");
let timer: ReturnType<typeof setInterval> | undefined;
export function setVisitActivityState(state: SocialState | undefined, now: number) {
  const next = state?.me?.user_id ?? "";
  if (next !== owner) { owner = next; epoch = crypto.randomUUID().replaceAll("-", ""); seq = typing = mouse = 0; }
  enabled = state?.capabilities?.visit_input === true && visitRoster(state, now).length > 1;
  if (!enabled) typing = mouse = 0;
  if (!timer) {
    timer = setInterval(() => {
      if (!enabled || (!typing && !mouse)) return;
      const activity = { epoch, seq: ++seq, typing, mouse }; typing = mouse = 0;
      void invoke("set_social_activity", { activity }).catch(() => undefined);
    }, 1000);
    window.addEventListener("beforeunload", () => { clearInterval(timer); timer = undefined; }, { once: true });
  }
}

/** Discard key identities and pointer coordinates before crossing the local bridge. */
export function recordVisitInput(input: CatInput) {
  if (!enabled) return;
  if ((input.kind === "keyDown" && !input.repeat) || input.kind === "privacyTap") typing = Math.min(8, typing + 1);
  else if (input.kind === "mouseDown" || input.kind === "mouseWheel") mouse = Math.min(4, mouse + 1);
  else if (input.kind === "mouseMoved" && performance.now() - lastMouse > 250) {
    lastMouse = performance.now(); mouse = Math.min(4, mouse + 1);
  }
}

export function replayVisitActivity(pet: SevenPawsPet, playback: ActivityPlayback, activity: VisitInputActivity | undefined, now: number) {
  if (!activity || now - activity.updated_at > 5 || now < activity.updated_at || !Number.isFinite(activity.updated_at)) {
    playback.timers.forEach(clearTimeout); playback.timers.clear(); pet.clearInput(); return;
  }
  if (!/^[a-f0-9]{32}$/i.test(activity.epoch) || !Number.isSafeInteger(activity.seq) || activity.seq < 0
    || !Number.isInteger(activity.typing) || activity.typing < 0 || activity.typing > 8
    || !Number.isInteger(activity.mouse) || activity.mouse < 0 || activity.mouse > 4) return;
  const key = `${activity.epoch}:${activity.seq}`;
  const [previousEpoch, previousSequence] = playback.key.split(":");
  if (playback.key === key || (previousEpoch === activity.epoch && activity.seq <= Number(previousSequence))
    || activity.updated_at < (playback.updatedAt ?? 0)) return;
  playback.updatedAt = activity.updated_at;
  playback.key = key;
  playback.timers.forEach(clearTimeout); playback.timers.clear();
  const schedule = (run: () => void, delay: number) => {
    const timer = setTimeout(() => { playback.timers.delete(timer); run(); }, delay);
    playback.timers.add(timer);
  };
  for (let i = 0; i < Math.min(8, Math.max(0, activity.typing)); i++)
    schedule(() => pet.handleInput({ kind: "privacyTap", side: i % 2 ? "Right" : "Left" }), i * 105);
  for (let i = 0; i < Math.min(4, Math.max(0, activity.mouse)); i++) {
    schedule(() => pet.handleInput({ kind: "mouseDown", button: "left" }), i * 180);
    schedule(() => pet.handleInput({ kind: "mouseUp", button: "left" }), i * 180 + 75);
  }
}
