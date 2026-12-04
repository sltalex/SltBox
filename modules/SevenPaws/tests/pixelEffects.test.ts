import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrame, clearFrame, createFx, composite } from '../vendor/pixelfx/src/core/index.js';
import * as spark from '../vendor/pixelfx/src/fx/impacts/hit-spark.js';
import * as fireflies from '../vendor/pixelfx/src/fx/weather/fireflies.js';

test('pinned hit-spark creates transparent impact pixels and ends after half a second', () => {
  const frame=createFrame(136,80,-44,-64), pixels=new Uint8ClampedArray(136*80*4);
  const fx=createFx(spark,{height:0,seed:4});
  fx.draw(frame);composite(frame,pixels,null);
  assert.ok(pixels.some((value,i)=>i%4===3&&value>0));
  assert.ok(pixels.some((value,i)=>i%4===3&&value===0));
  assert.equal(fx.done(),false);fx.update(.5);assert.equal(fx.done(),true);
});

test('fireflies animate on transparency without the meadow or night backdrop', () => {
  const frame=createFrame(320,180,-160,-170), pixels=new Uint8ClampedArray(320*180*4);
  const fx=createFx(fireflies,{meadow:false});
  fx.draw(frame);composite(frame,pixels,null);
  const initial=pixels.slice();
  const lit=Array.from(pixels).filter((value,i)=>i%4===3&&value>0).length;
  assert.ok(lit>10 && lit<320*180*.75,`unexpected nontransparent pixel count: ${lit}`);
  fx.update(.4);clearFrame(frame);fx.draw(frame);composite(frame,pixels,null);
  assert.notDeepEqual(pixels,initial);fx.update(12);assert.equal(fx.done(),false);
});

import { effectPalette, validEffectPalette, defaultEffectPalettes } from '../src/effectPalette.ts';

test('palette defaults use pinned upstream colors and return independent copies', () => {
 assert.deepEqual(effectPalette('fireflies'),fireflies.meta.options.palette);
 const palette=effectPalette('hit_spark');palette[0]='#123456';
 assert.notEqual(effectPalette('hit_spark')[0],'#123456');
 assert.equal(validEffectPalette('fireflies',['red']),false);
 assert.equal(validEffectPalette('unknown',[]),false);
});
test('custom palette changes actual pixel output independently for both effects', () => {
 for(const [id,mod,w,h,ox,oy] of [['fireflies',fireflies,320,180,-160,-170],['hit_spark',spark,136,80,-44,-64]] as const) {
  const palette=defaultEffectPalettes[id].map(()=> '#2288ff');
  assert.equal(validEffectPalette(id,palette),true);
  assert.deepEqual(effectPalette(id,{[id]:palette}),palette);
  const frame=createFrame(w,h,ox,oy),normal=new Uint8ClampedArray(w*h*4),colored=new Uint8ClampedArray(w*h*4);
  createFx(mod,{meadow:false,height:0}).draw(frame);composite(frame,normal,null);clearFrame(frame);
  createFx(mod,{meadow:false,height:0,palette}).draw(frame);composite(frame,colored,null);
  assert.notDeepEqual(colored,normal);
 }
 assert.deepEqual(effectPalette('fireflies',{fireflies:['invalid']}),effectPalette('fireflies'));
});
