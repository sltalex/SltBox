import test from 'node:test';
import assert from 'node:assert/strict';
import { KeyStrikeFeedback, keyboardRecoil, pawRebound } from '../src/pet/keyStrikeFeedback.ts';

test('a quick key-up still lands, holds for hit-stop, and then releases', () => {
  const feedback = new KeyStrikeFeedback(), events: string[] = [];
  const tick = (now: number) => feedback.update(now, s => events.push(`land:${s.label}`), id => events.push(`release:${id}`));
  feedback.press('a', 'A', -1, 0.064); feedback.release('a'); tick(0.020);
  assert.deepEqual(events, []);
  tick(0.065); assert.deepEqual(events, ['land:A']);
  tick(0.090); assert.deepEqual(events, ['land:A']);
  tick(0.105); assert.deepEqual(events, ['land:A', 'release:a']);
  tick(1); assert.equal(events.length, 2);
});

test('rapid repeated keys and chords preserve every label and the newest held key', () => {
  const feedback = new KeyStrikeFeedback(), labels: string[] = [], releases: string[] = [];
  feedback.press('a', 'A', -1, 0.064); feedback.release('a');
  feedback.press('a', 'A', -1, 0.100); feedback.press('j', 'J', 1, 0.110);
  feedback.update(0.150, s => labels.push(s.label), id => releases.push(id));
  assert.deepEqual(labels, ['A', 'A', 'J']); assert.deepEqual(releases, []);
  feedback.release('a'); feedback.release('j');
  feedback.update(0.200, () => {}, id => releases.push(id));
  assert.deepEqual(releases.sort(), ['a', 'j']); assert.equal(feedback.strikes.length, 0);
});

test('suspending or changing renderers cancels pending hits and recoil', () => {
  const feedback = new KeyStrikeFeedback(); feedback.press('a', 'A', -1, 1); feedback.clear();
  feedback.update(2, () => assert.fail('stale hit'), () => assert.fail('stale release'));
  assert.equal(keyboardRecoil(2 - feedback.lastLanding), 0);
});

test('a late rendering frame still displays a full landing hit-stop', () => {
  const feedback = new KeyStrikeFeedback(), releases: string[] = [];
  feedback.press('a', 'A', -1, 0.064); feedback.release('a');
  feedback.update(0.200, () => {}, id => releases.push(id));
  assert.deepEqual(releases, []);
  feedback.update(0.239, () => {}, id => releases.push(id));
  assert.deepEqual(releases, ['a']);
});

test('recoil has hit-stop and recovery, while reduced motion stays still', () => {
  assert.equal(keyboardRecoil(0.020), -0.042);
  assert.ok(keyboardRecoil(0.100) > 0); assert.equal(keyboardRecoil(0.181), 0);
  assert.ok(pawRebound(0.020) < 0); assert.ok(pawRebound(0.080) > 0);
  assert.equal(pawRebound(0.139), 0); assert.equal(keyboardRecoil(0.020, true), 0);
  assert.equal(pawRebound(0.080, true), 0);
});
