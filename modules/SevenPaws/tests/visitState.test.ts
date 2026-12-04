import test from "node:test";
import assert from "node:assert/strict";
import { homeVisitRoster, visitingAway, visitRoster } from "../src/visitState.ts";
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

test("the host alone displays the home roster including other visitors", () => {
  const other = { ...guest, user_id: "other" };
  const receiving = { ...away, me: host, visit_roster: [host, guest, other] };
  assert.equal(visitingAway(receiving, 100), false);
  assert.deepEqual(homeVisitRoster(receiving, 100), [host, guest, other]);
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
