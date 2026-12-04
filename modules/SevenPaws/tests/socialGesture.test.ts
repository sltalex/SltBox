import test from "node:test";
import assert from "node:assert/strict";
import { socialPawPose, yarnPlayPose } from "../src/pet/socialGesture.ts";

test("wave lifts the facing paw, swings repeatedly, then ends", () => {
  const gesture = { kind: "wave" as const, started: 10, side: 1 };
  assert.equal(socialPawPose(gesture, 11, -1), null);
  assert.equal(socialPawPose(gesture, 9, 1), null);
  assert.equal(socialPawPose(gesture, 13, 1), null);
  const first = socialPawPose(gesture, 10.5, 1)!;
  const next = socialPawPose(gesture, 10.8, 1)!;
  assert.equal(first.lift, 1);
  assert.equal(first.reach, 0);
  assert.notEqual(Math.sign(first.swing), Math.sign(next.swing));
});

test("high five reaches toward the partner without waving and bad time is rejected", () => {
  const gesture = { kind: "highfive" as const, started: 10, side: -1 };
  assert.deepEqual(socialPawPose(gesture, 11, -1), { lift: 1, swing: 0, reach: 1 });
  assert.equal(socialPawPose(gesture, NaN, -1), null);
  assert.equal(socialPawPose({ ...gesture, started: NaN }, 11, -1), null);
  assert.equal(socialPawPose(null, 11, -1), null);
});

test("yarn round alternates swatting paws, moves the ball, and ends without becoming a wave", () => {
  const gesture = { kind: 'play' as const, started: 10, side: 1 };
  const first = yarnPlayPose(gesture, 10.1)!;
  const next = yarnPlayPose(gesture, 10.8)!;
  assert.notEqual(first.side, next.side);
  assert.notEqual(first.x, next.x);
  assert.equal(socialPawPose(gesture, 11, 1), null);
  assert.equal(yarnPlayPose(gesture, 17), null);
  assert.equal(yarnPlayPose(gesture, 9), null);
  assert.equal(yarnPlayPose(gesture, NaN), null);
  assert.equal(yarnPlayPose(null, 11), null);
});
