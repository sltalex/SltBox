import test from 'node:test';
import assert from 'node:assert/strict';
import { cursorFollow } from '../src/pet/cursorFollow.ts';

test('global cursor retains direction outside every window edge without extending mouse travel', () => {
  for (const [x,y] of [[-20,-10],[20,-10],[-20,10],[20,10],[.49,.37]]) {
    const pose = cursorFollow(x,y);
    assert.equal(pose.x,x); assert.equal(pose.y,y);
    assert.ok(pose.mouseX >= 0 && pose.mouseX <= 1);
    assert.ok(pose.mouseY >= 0 && pose.mouseY <= 1);
    assert.ok(Math.hypot(pose.gazeX,pose.gazeY) <= 1.000001);
    assert.ok(Math.abs(pose.lean) <= .17);
    assert.equal(Math.sign(pose.gazeX),Math.sign(x-.49));
    assert.equal(Math.sign(pose.gazeY),Math.sign(y-.37));
  }
});

test('distance saturates smoothly without losing far-screen aspect ratio', () => {
  const near = cursorFollow(.6,.4), far = cursorFollow(6,4), farther = cursorFollow(60,40);
  assert.ok(Math.abs(near.lean)<Math.abs(far.lean));
  assert.ok(Math.abs(far.lean)<=Math.abs(farther.lean));
  assert.ok(far.gazeX>far.gazeY);
  const center=cursorFollow(.49,.37);
  assert.equal(center.gazeX,0); assert.equal(center.gazeY,0);
});

test('distant mouse movement remains visible after the position mapping saturates', () => {
  const rest=cursorFollow(-20,-10);
  const moving=cursorFollow(-20.1,-10.1,.49,.37,rest);
  assert.ok(Math.abs(moving.mouseX-rest.mouseX)>.1);
  assert.ok(Math.abs(moving.mouseY-rest.mouseY)>.1);
  assert.ok(moving.mouseX>=0&&moving.mouseX<=1);
  assert.ok(moving.mouseY>=0&&moving.mouseY<=1);
  assert.ok(Math.abs(moving.lean)<=.17);
});
