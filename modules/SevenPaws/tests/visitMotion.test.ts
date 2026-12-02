import test from "node:test";
import assert from "node:assert/strict";
import { incomingVisit, incomingVisits, MAX_VISITORS, projectVisitPoint, sampleVisit, sampleVisitGroup, visitSceneKey, visitViewScale } from "../src/visitMotion.ts";
import type { PetSession, SocialState } from "../src/socialBridge.ts";

const visit: PetSession = { id: "visit-one", kind: "visit", status: "active", sender: "guest", recipient: "host", expires_at: 200,
  other: { user_id: "guest", name: "Visitor", revision: 1, outfit: { coat: "black", cats: [] } } };
const state: SocialState = { connected: true, message: "", me: { user_id: "host", name: "Host", revision: 1, outfit: { coat: "black", cats: [] } }, sessions: [visit] };

test("only active, connected and unexpired incoming visits take over the stage", () => {
  assert.equal(incomingVisit(state, 100), visit);
  assert.equal(incomingVisit(state, 200), undefined);
  assert.equal(incomingVisit({ ...state, connected: false }, 100), undefined);
  assert.equal(incomingVisit({ ...state, me: undefined }, 100), undefined);
  assert.equal(incomingVisit({ ...state, me: { ...state.me!, user_id: "" } }, 100), undefined);
  assert.equal(incomingVisit({ ...state, sessions: [{ ...visit, recipient: "other" }] }, 100), undefined);
  assert.equal(incomingVisit({ ...state, sessions: [{ ...visit, kind: "focus" }] }, 100), undefined);
  assert.equal(incomingVisit({ ...state, sessions: [{ ...visit, status: "invited" }] }, 100), undefined);
  assert.equal(incomingVisit({ ...state, sessions: [{ ...visit, expires_at: NaN }] }, 100), undefined);
  assert.equal(incomingVisit(state, NaN), undefined);
});

test("every sampled pose is finite and stays inside the wider chase area", () => {
  const seen = new Set<string>();
  for (let t = 0; t <= 126; t += 0.025) {
    const frame = sampleVisit(t);
    seen.add(frame.action);
    for (const actor of frame.actors) {
      for (const value of Object.values(actor)) if (typeof value === "number") assert.ok(Number.isFinite(value));
      assert.ok(Math.abs(actor.x) < 5.1);
      assert.ok(actor.y >= 0 && actor.y <= 0.5);
      assert.ok(actor.gait >= 0 && actor.gait <= 1);
      assert.ok(actor.reach >= 0 && actor.reach <= 1);
    }
  }
  assert.deepEqual([...seen].sort(), ["butterfly", "chase", "greet", "rest"]);
});

test("positions, turns and gesture weights are continuous at phase and loop boundaries", () => {
  for (const boundary of [5, 17, 35, 42, 47, 59, 77, 84]) {
    const before = sampleVisit(boundary - 0.0001), after = sampleVisit(boundary + 0.0001);
    for (let index = 0; index < 2; index++) {
      for (const property of ["x", "y", "z", "yaw", "gait", "lookX", "lookY", "reach"] as const) {
        assert.ok(Math.abs(before.actors[index][property] - after.actors[index][property]) < 0.005, `${boundary}: actor ${index} ${property}`);
      }
    }
  }
});

test("both cats alternate pounces and chase reverses the leader", () => {
  assert.ok(sampleVisit(23.7).actors[1].y > 0);
  assert.ok(sampleVisit(26.7).actors[0].y > 0);
  const chase = Array.from({ length: 120 }, (_, index) => sampleVisit(5 + index / 10).actors[0]);
  assert.ok(chase.some((actor) => actor.yaw > 0.5));
  assert.ok(chase.some((actor) => actor.yaw < -0.5));
});

test("reduced motion keeps both cats and the butterfly stationary", () => {
  for (let t = 0; t < 84; t += 0.1) {
    const frame = sampleVisit(t, true);
    assert.deepEqual(frame.actors.map(({ x, y, z, gait, reach }) => ({ x, y, z, gait, reach })), [
      { x: -1.3, y: 0, z: 0, gait: 0, reach: 0 }, { x: 1.3, y: 0, z: 0, gait: 0, reach: 0 },
    ]);
    assert.deepEqual([frame.butterfly.x, frame.butterfly.y, frame.butterfly.z], [0, 2, 0.55]);
  }
});

test("projection agrees with the camera target and shared stage scaling", () => {
  const center = projectVisitPoint({ x: 0, y: 1.35, z: 0.45 }, 1000, 500);
  assert.ok(Math.abs(center.x - 500) < 1e-8);
  assert.ok(Math.abs(center.y - 250) < 1e-8);
  const right = projectVisitPoint({ x: 1, y: 2, z: 0.55 }, 1000, 500);
  const double = projectVisitPoint({ x: 1, y: 2, z: 0.55 }, 2000, 1000);
  assert.ok(right.x > center.x && right.y < center.y);
  assert.deepEqual(double, { x: right.x * 2, y: right.y * 2 });
});

test("invalid elapsed time and dimensions yield finite safe samples", () => {
  for (const elapsed of [-1, NaN, Infinity]) assert.deepEqual(sampleVisit(elapsed), sampleVisit(0));
  assert.deepEqual(projectVisitPoint({ x: 1, y: 2, z: 3 }, 0, 0), { x: 0, y: 0 });
});

const visitor = (userId: string, id = `visit-${userId}`): PetSession => ({ ...visit, id, sender: userId,
  other: { ...visit.other, user_id: userId, name: userId } });

test("group roster is stable across snapshots, unique by visitor and capped at five guests", () => {
  const sessions = [visitor("g"), visitor("b", "z"), visitor("d"), visitor("a"), visitor("f"), visitor("b", "a"), visitor("e"), visitor("c")];
  const snapshot = { ...state, sessions };
  const roster = incomingVisits(snapshot, 100);
  assert.equal(MAX_VISITORS, 5);
  assert.deepEqual(roster.map(v => v.other.user_id), ["a", "b", "c", "d", "e"]);
  assert.equal(roster[1].id, "a");
  assert.deepEqual(incomingVisits({ ...state, sessions: [...sessions].reverse() }, 100), roster);
  assert.equal(incomingVisit(snapshot, 100), roster[0]);
  assert.deepEqual(sessions.map(s => s.other.user_id), ["g", "b", "d", "a", "f", "b", "e", "c"]);
});

test("group roster rejects invalid sender identity, outgoing visits and expired sessions", () => {
  const invalid = [visitor("host"), visitor(" "), { ...visit, id: "" }, { ...visit, sender: "different" },
    { ...visit, recipient: "guest", sender: "host" }, { ...visit, kind: "focus" as const },
    { ...visit, status: "invited" as const }, { ...visit, expires_at: 100 }, { ...visit, expires_at: Infinity }];
  assert.deepEqual(incomingVisits({ ...state, sessions: [...invalid, visit] }, 100), [visit]);
  assert.deepEqual(incomingVisits(undefined, 100), []);
  assert.deepEqual(incomingVisits({ ...state, connected: false }, 100), []);
  assert.deepEqual(incomingVisits(state, NaN), []);
});

test("shared scene identity survives roster churn and clears when the last visitor leaves", () => {
  const original = visitSceneKey(state, 100);
  assert.ok(original);
  assert.equal(visitSceneKey({ ...state, sessions: [visitor("another"), visit] }, 100), original);
  assert.equal(visitSceneKey({ ...state, sessions: [visitor("another")] }, 100), original);
  assert.equal(visitSceneKey({ ...state, sessions: [] }, 100), "");
  assert.equal(visitSceneKey(state, 200), "");
  assert.equal(visitSceneKey({ ...state, connected: false }, 100), "");
  const switched = { ...state, me: { ...state.me!, user_id: "host-two" }, sessions: [{ ...visit, recipient: "host-two" }] };
  assert.notEqual(visitSceneKey(switched, 100), original);
});

test("two to six cats remain bounded and each participate in chase and butterfly play", () => {
  for (let count = 2; count <= 6; count++) {
    const jumped = new Set<number>();
    const minX = Array(count).fill(Infinity), maxX = Array(count).fill(-Infinity);
    for (let t = 0; t < 84; t += 0.04) {
      const frame = sampleVisitGroup(t, count);
      assert.equal(frame.actors.length, count);
      frame.actors.forEach((actor, index) => {
        for (const value of Object.values(actor)) if (typeof value === "number") assert.ok(Number.isFinite(value));
        assert.ok(actor.y >= 0 && actor.y <= 0.5);
        assert.ok(actor.gait >= 0 && actor.gait <= 1);
        assert.ok(actor.reach >= 0 && actor.reach <= 1);
        if (actor.action === "butterfly" && actor.y > 0.001) jumped.add(index);
        if (actor.action === "chase") { minX[index] = Math.min(minX[index], actor.x); maxX[index] = Math.max(maxX[index], actor.x); }
        assert.ok(Math.abs(actor.x) <= 7.01);
        assert.ok(Math.abs(actor.z) <= 2.13);
      });
    }
    assert.equal(jumped.size, count, `all ${count} cats pounce`);
    assert.ok(minX.every((x, index) => maxX[index] - x > 8.5), "every cat runs horizontally");
  }
});

test("group positions and gestures stay continuous through turns, phases and looping", () => {
  for (let count = 3; count <= 6; count++) {
    for (const boundary of [5, 17, 20, 23, 26, 29, 32, 35, 42, 47, 59, 77, 84]) {
      const before = sampleVisitGroup(boundary - 0.0001, count), after = sampleVisitGroup(boundary + 0.0001, count);
      for (let index = 0; index < count; index++) {
        for (const property of ["x", "y", "z", "yaw", "gait", "lookX", "lookY", "reach"] as const)
          assert.ok(Math.abs(before.actors[index][property] - after.actors[index][property]) < 0.005, `${count} cats, ${boundary}: actor ${index} ${property}`);
      }
      if (before.butterfly.visible && after.butterfly.visible)
        for (const property of ["x", "y", "z"] as const) assert.ok(Math.abs(before.butterfly[property] - after.butterfly[property]) < 0.005);
    }
  }
});

test("reduced motion keeps the full group stationary", () => {
  for (let count = 3; count <= 6; count++) {
    const initial = sampleVisitGroup(0, count, true).actors.map(({ x, y, z, yaw, gait, reach }) => ({ x, y, z, yaw, gait, reach }));
    for (let t = 0; t < 84; t += 0.1) {
      const frame = sampleVisitGroup(t, count, true);
      assert.deepEqual(frame.actors.map(({ x, y, z, yaw, gait, reach }) => ({ x, y, z, yaw, gait, reach })), initial);
      assert.deepEqual([frame.butterfly.x, frame.butterfly.y, frame.butterfly.z], [0, 2, 0.55]);
    }
  }
});

test("group camera scaling matches overlay projection and keeps every cat within the stage", () => {
  const point = { x: 2, y: 2, z: 0.55 }, normal = projectVisitPoint(point, 1000, 480);
  const zoomed = projectVisitPoint(point, 1000, 480, 0.5);
  assert.equal(zoomed.x - 500, (normal.x - 500) / 2);
  assert.ok(Math.abs((zoomed.y - 240) - (normal.y - 240) / 2) < 1e-8);
  for (let count = 2; count <= 6; count++) {
    const zoom = visitViewScale(count);
    for (let t = 0; t < 42; t += 0.1) {
      for (const actor of sampleVisitGroup(t, count).actors) {
        for (const x of [actor.x - 1.1, actor.x + 1.1]) {
          const pixel = projectVisitPoint({ x, y: actor.y + 1.5, z: actor.z }, 1000, 480, zoom);
          assert.ok(pixel.x >= 40 && pixel.x <= 960, `${count} cats fit at ${t}`);
        }
      }
    }
  }
});

test("group count and time inputs fall back safely and preserve the duet API", () => {
  for (const count of [NaN, Infinity, -1, 0, 1, 2]) assert.deepEqual(sampleVisitGroup(11, count), sampleVisit(11));
  assert.equal(sampleVisitGroup(11, 99).actors.length, 6);
  assert.equal(sampleVisitGroup(11, 3.9).actors.length, 3);
  for (const time of [NaN, Infinity, -1]) assert.deepEqual(sampleVisitGroup(time, 6), sampleVisitGroup(0, 6));
  for (const zoom of [NaN, Infinity, 0, -1]) assert.deepEqual(projectVisitPoint({ x: 1, y: 2, z: 3 }, 1000, 480, zoom), projectVisitPoint({ x: 1, y: 2, z: 3 }, 1000, 480));
});

test("wide and constrained windows keep the expanded routes inside the viewport", () => {
  for (const [width, height] of [[960, 288], [1248, 288], [720, 480], [1280, 360]]) {
    for (let count = 2; count <= 6; count++) {
      const zoom = visitViewScale(count, width, height);
      assert.ok(zoom > 0 && zoom <= 1);
      const frontLane = (count - 1) * 0.425;
      for (const point of [{ x: 0, y: -0.08, z: frontLane + 1.7 }, { x: 0, y: 3.9, z: frontLane + 1.2 }]) {
        const pixel = projectVisitPoint(point, width, height, zoom);
        assert.ok(pixel.y >= height * 0.045 && pixel.y <= height * 0.955, "feet and jumping ears stay in frame");
      }
      for (let time = 0; time < 42; time += 0.1) {
        for (const actor of sampleVisitGroup(time, count).actors) {
          for (const x of [actor.x - 1.4, actor.x + 1.4]) {
            const point = projectVisitPoint({ x, y: actor.y + 1.5, z: actor.z }, width, height, zoom);
            assert.ok(point.x > 0 && point.x < width, `${width}x${height}, ${count} cats at ${time}`);
          }
        }
      }
    }
  }
  assert.ok(visitViewScale(2, 1600, 480) > visitViewScale(2));
});

test("large groups split directions and do not pile up at one shared turning point", () => {
  let spread = 0, opposing = 0, samples = 0;
  for (let time = 6; time <= 16; time += 0.05) {
    const frame = sampleVisitGroup(time, 6), next = sampleVisitGroup(time + 0.01, 6);
    const xs = frame.actors.map(actor => actor.x);
    if (Math.max(...xs) - Math.min(...xs) > 5) spread++;
    const speeds = next.actors.map((actor, index) => actor.x - xs[index]);
    if (speeds.some(speed => speed > 0.003) && speeds.some(speed => speed < -0.003)) opposing++;
    samples++;
  }
  assert.ok(spread / samples > 0.7, "pairs use different parts of the arena");
  assert.ok(opposing / samples > 0.6, "pairs run in opposite directions most of the time");
});


test("pursuers catch and pass a partner instead of preserving one shared offset", () => {
  for (let count = 2; count <= 6; count++) {
    for (let pair = 0; pair + 1 < count; pair += 2) {
      let minGap = Infinity, minSigned = Infinity, maxSigned = -Infinity;
      let independentFrames = 0;
      const directions = [new Set<number>(), new Set<number>()];
      let before = sampleVisitGroup(5, count).actors;
      for (let t = 5.02; t <= 17; t += 0.02) {
        const actors = sampleVisitGroup(t, count).actors;
        const a = actors[pair], b = actors[pair + 1], gap = a.x - b.x;
        minGap = Math.min(minGap, Math.abs(gap));
        minSigned = Math.min(minSigned, gap); maxSigned = Math.max(maxSigned, gap);
        if (Math.abs(a.gait - b.gait) > 0.2) independentFrames++;
        [pair, pair + 1].forEach((index, role) => {
          const velocity = actors[index].x - before[index].x;
          if (Math.abs(velocity) > 0.01) directions[role].add(Math.sign(velocity));
        });
        before = actors;
      }
      assert.ok(minGap < 0.15, `${count} cats: pair ${pair} catches up`);
      assert.ok(minSigned < -1 && maxSigned > 1, `${count} cats: pair ${pair} exchanges the lead`);
      assert.ok(independentFrames > 25, `${count} cats: pair ${pair} runs at independent speeds`);
      assert.ok(directions.every(turns => turns.has(-1) && turns.has(1)), "both cats run back and forth");
    }
  }
});

test("wider chase routes do not teleport at catches or turns", () => {
  for (let count = 2; count <= 6; count++) {
    let before = sampleVisitGroup(5, count).actors;
    for (let t = 5.01; t <= 17; t += 0.01) {
      const actors = sampleVisitGroup(t, count).actors;
      actors.forEach((actor, index) => {
        assert.ok(Math.abs(actor.x - before[index].x) < 0.16, `${count} cats: x at ${t}`);
        assert.ok(Math.abs(actor.yaw - before[index].yaw) < 0.16, `${count} cats: turn at ${t}`);
      });
      before = actors;
    }
  }
});
