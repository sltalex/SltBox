import assert from 'node:assert/strict';
import test from 'node:test';
import { PARTY_WAND_BEAT_MS, planPartyAttempt, preparePartyWandPounce, samplePartyFeather } from '../src/partyWandMotion';

const cue = { number: 7, at_ms: 42_000, from: 350, dodge: 865, target: 280,
  open_ms: 2700, close_ms: 4800, drift: 36, pattern: 0 };

test('the desktop wand joins successive sweeps and follows the server aim during catch time', () => {
  const previous = { ...cue, number: 6, dodge: 180 };
  assert.deepEqual(samplePartyFeather(cue, 0, previous), samplePartyFeather(previous, PARTY_WAND_BEAT_MS));
  assert.equal(samplePartyFeather(cue, cue.open_ms).x, cue.target);
  assert.equal(samplePartyFeather(cue, cue.close_ms).x, cue.target + cue.drift);
  assert.ok(samplePartyFeather(cue, cue.close_ms + 250).y < samplePartyFeather(cue, cue.close_ms).y);
});

test('party cats take independent approaches and leave enough time to return after a late jump', () => {
  const plans = Array.from({ length: 6 }, (_, i) => planPartyAttempt('round', { ...cue, pattern: 2 }, `cat-${i}`));
  assert.equal(new Set(plans.map(plan => plan.landing)).size, plans.length);
  assert.ok(new Set(plans.map(plan => plan.trajectory)).size > 1);
  assert.deepEqual(plans[0], planPartyAttempt('round', { ...cue, pattern: 2 }, 'cat-0'));
  const target = { x: 280, y: -30 };
  const motion = preparePartyWandPounce({ ...plans[0], landing: cue.close_ms + 259 }, target, 360);
  assert.equal(motion(4650, target).visuals.btState, 'pounce');
  assert.deepEqual(motion(5060, target, true).position, target);
  assert.equal(motion(5060, target, true).visuals.btState, 'catch');
  assert.deepEqual(motion(PARTY_WAND_BEAT_MS, target).position, { x: 0, y: 0 });
});
