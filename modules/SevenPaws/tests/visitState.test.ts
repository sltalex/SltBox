import test from "node:test";
import assert from "node:assert/strict";
import { homeVisitRoster, visitingAway, visitRoster } from "../src/visitState.ts";
import { partyGuestLayout } from "../src/visitMotion.ts";
import type { SocialState } from "../src/socialBridge";

const host = { user_id: "host", name: "Host", revision: 1, outfit: { coat: "black", cats: [] } };
const guest = { ...host, user_id: "guest", name: "Guest" };
const visit = { id: "visit", kind: "visit" as const, status: "active" as const,
  sender: "guest", recipient: "host", expires_at: 200, other: host };
const away: SocialState = { connected: true, message: "", me: guest, sessions: [visit], visit_roster: [host, guest] };

test("away cats disappear locally while remaining members for input sharing", () => {
  assert.equal(visitingAway(away, 100), true);
  assert.deepEqual(homeVisitRoster(away, 100), []);
  assert.deepEqual(visitRoster(away, 100), [host, guest]);
  assert.equal(visitingAway({ ...away, visit_roster: [] }, 100), true);
});

test("every active gathering member displays every party cat including itself", () => {
  const third = { ...guest, user_id: "third" };
  const party = { id: "room", joined_at: 100, members: [host, guest, third] };
  for (const me of [host, guest, third]) {
    const state: SocialState = { connected: true, message: "", me, party };
    assert.equal(visitingAway(state, 100), false);
    assert.deepEqual(homeVisitRoster(state, 100), party.members);
  }
});

test("the host alone displays the home roster including other visitors", () => {
  const other = { ...guest, user_id: "other" };
  const receiving = { ...away, me: host, visit_roster: [host, guest, other] };
  assert.equal(visitingAway(receiving, 100), false);
  assert.deepEqual(homeVisitRoster(receiving, 100), [host, guest, other]);
});

test("every party member displays the same shared roster, including its own cat", () => {
  const other = { ...guest, user_id: "other" };
  const party = { id: "party", joined_at: 100, members: [host, guest, other] };
  for (const me of [host, guest, other]) {
    const state: SocialState = { connected: true, message: "", me, party };
    assert.equal(visitingAway(state, 100), false);
    assert.deepEqual(homeVisitRoster(state, 100), party.members);
  }
});

test("return, expiry, disconnect and account switch all restore the local cat", () => {
  for (const state of [{ ...away, sessions: [] }, { ...away, connected: false },
    { ...away, me: { ...host, user_id: "new-account" } }, { ...away, me: undefined }]) {
    assert.equal(visitingAway(state, 100), false);
    assert.deepEqual(homeVisitRoster(state, 100), []);
  }
  assert.equal(visitingAway(away, 200), false);
  assert.equal(visitingAway(away, NaN), false);
  assert.equal(visitingAway(away, 199), true);
});

test("focus, pending and malformed visits never hide the local cat", () => {
  for (const invalid of [{ ...visit, kind: "focus" as const }, { ...visit, status: "invited" as const },
    { ...visit, id: "" }, { ...visit, recipient: "guest" }, { ...visit, expires_at: NaN }]) {
    assert.equal(visitingAway({ ...away, sessions: [invalid] }, 100), false);
  }
});

test("party guest layout leaves the centered local window clear", () => {
  for (let peers = 1; peers <= 5; peers++) {
    const layouts = Array.from({ length: peers }, (_, index) => partyGuestLayout(peers, index));
    const ordered = layouts.slice().sort((a, b) => a.left - b.left);
    for (let index = 1; index < ordered.length; index++) {
      assert.ok(ordered[index - 1].left + ordered[index - 1].width <= ordered[index].left + 1e-12);
    }
    for (const layout of layouts) {
      assert.ok(layout.left >= 0 && layout.left + layout.width <= 1);
      assert.ok(layout.left + layout.width <= 0.29 + 1e-12 || layout.left >= 0.71 - 1e-12);
    }
  }
});
