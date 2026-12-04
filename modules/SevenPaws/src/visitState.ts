import type { PetProfile, PetSession, SocialState } from "./socialBridge";

function activeVisits(state: SocialState | undefined, now: number): PetSession[] {
  const me = state?.me?.user_id;
  if (!state?.connected || !me || !Number.isFinite(now)) return [];
  return state.sessions?.filter(session => session.kind === "visit" && session.status === "active"
    && !!session.id && !!session.sender && !!session.recipient && session.sender !== session.recipient
    && Number.isFinite(session.expires_at) && session.expires_at > now
    && [session.sender, session.recipient].includes(me)) ?? [];
}

export function visitingAway(state: SocialState | undefined, now: number): boolean {
  return activeVisits(state, now).some(visit => visit.sender === state!.me!.user_id);
}

/** Membership also drives anonymous input sharing while the local cat is away. */
export function visitRoster(state: SocialState | undefined, now: number): PetProfile[] {
  const visits = activeVisits(state, now);
  if (!visits.length) return [];
  const supplied = state!.visit_roster?.length ? state!.visit_roster : [state!.me!, ...visits.map(visit => visit.other)];
  const seen = new Set<string>();
  return supplied.filter(profile => {
    if (!profile?.user_id || seen.has(profile.user_id)) return false;
    seen.add(profile.user_id); return true;
  }).slice(0, 6);
}

/** Only the receiving desktop presents the home and its visitors. */
export function homeVisitRoster(state: SocialState | undefined, now: number): PetProfile[] {
  return visitingAway(state, now) ? [] : visitRoster(state, now);
}
