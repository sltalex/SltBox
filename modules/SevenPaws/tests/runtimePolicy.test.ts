import test from 'node:test';
import assert from 'node:assert/strict';
import { actorFrameCap, initialRuntime, runtimePaused } from '../src/runtimePolicy.ts';
import { PetStroke } from '../src/pet/petStroke.ts';

test('auto preserves a total active drawing budget for one through six cats', () => {
  for (let count = 1; count <= 6; count++) {
    const cap = actorFrameCap('auto', count);
    assert.ok(cap * count <= 60); assert.ok(cap >= 10);
  }
  assert.equal(actorFrameCap('30', 6), 30);
  assert.equal(actorFrameCap('60', 6), 60);
  assert.equal(actorFrameCap(undefined, 2), 30);
});
test('unlock and display wake preserve a manual pause', () => {
  assert.equal(runtimePaused(initialRuntime), false);
  for (const reason of ['manual','locked','displaySleeping','suspended']) assert.equal(runtimePaused({...initialRuntime,[reason]:true}),true);
  assert.equal(runtimePaused({...initialRuntime,manual:true,locked:false,displaySleeping:false}),true);
});
test('hover, jitter, teleports and dragging do not trigger petting', () => {
  const stroke = new PetStroke();
  for (let i=0;i<50;i++) assert.equal(stroke.move(100+i%2,100,'head',i*20),false);
  assert.equal(stroke.move(300,100,'head',1100),false);
  assert.equal(stroke.move(330,100,'head',1150,1),false);
  assert.equal(stroke.move(100,100,'body',1200),false);
});
test('deliberate head/chin strokes are throttled and reset across zones or pauses', () => {
  const stroke = new PetStroke();
  assert.equal(stroke.move(10,10,'head',0),false);
  assert.equal(stroke.move(32,10,'head',60),true);
  assert.equal(stroke.move(10,10,'head',100),false);
  assert.equal(stroke.move(32,10,'head',280),true);
  assert.equal(stroke.move(10,10,'chin',500),false);
  assert.equal(stroke.move(32,10,'chin',560),true);
  stroke.reset();
  assert.equal(stroke.move(10,10,'head',900),false);
  assert.equal(stroke.move(32,10,'head',1400),false);
});
