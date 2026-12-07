import test from 'node:test';
import assert from 'node:assert/strict';
import { visiblePickups,pickupPosition,pickupCoins } from '../src/pickupModel.ts';
import type {SocialState,DesktopPickup} from '../src/socialBridge.ts';
import { createFrame,createFx,composite } from '../vendor/pixelfx/src/core/index.js';
import * as star from '../vendor/pixelfx/src/fx/pickups/power-star.js';
import * as coin from '../vendor/pixelfx/src/fx/pickups/coin-spin.js';
import * as gem from '../vendor/pixelfx/src/fx/pickups/gem-spin.js';
import * as shard from '../vendor/pixelfx/src/fx/pickups/crystal-shard.js';
import * as collect from '../vendor/pixelfx/src/fx/pickups/collect-burst.js';
import * as chest from '../vendor/pixelfx/src/fx/pickups/chest-open.js';

const item:DesktopPickup={id:'a'.repeat(32),kind:'power-star',slot:0,spawned_at:1000,expires_at:11800,coins:5};
const state={connected:true,message:'',server_time:1000,me:{user_id:'me',care:{level:7}},desktop_pickups:{unlocked:true,next_spawn_at:2200,items:[item]}} as SocialState;
test('desktop reward values match each requested asset',()=>assert.deepEqual(pickupCoins,{'power-star':5,'coin-spin':10,'gem-spin':15,'crystal-shard':20}));
test('desktop items require a current logged-in level-seven unlock and expire at three hours',()=>{
  assert.deepEqual(visiblePickups(state,10799),[item]);assert.deepEqual(visiblePickups(state,10800),[]);
  for(const patch of [{connected:false},{me:undefined},{me:{...state.me!,care:{...state.me!.care!,level:6}}},{desktop_pickups:undefined}])assert.deepEqual(visiblePickups({...state,...patch}),[]);
});
test('all twelve random slots remain separated and clickable inside the bottom strip at different DPI widths',()=>{
  for(const width of [640,1280,1920,3840]){
    let right=0;
    for(let slot=0;slot<12;slot++){
      const {hit:[x,y,w,h]}=pickupPosition(slot,width,128,String(slot));
      assert.ok(x>=right&&x+w<=width&&y>=0&&y+h<=128);right=x+w;
    }
  }
});
test('positions jitter horizontally and vertically while remaining stable per item',()=>{
  const poses=Array.from({length:12},(_,slot)=>pickupPosition(slot,1920,128,'stable-'+slot));
  assert.ok(new Set(poses.map(p=>p.floor)).size>8);
  assert.ok(new Set(poses.map((p,i)=>Math.round(p.x-i*160))).size>8);
  assert.ok(poses.every(p=>p.scale<=.8));
  assert.deepEqual(pickupPosition(2,1920,128,'one'),pickupPosition(2,1920,128,'one'));
  assert.notDeepEqual(pickupPosition(2,1920,128,'one'),pickupPosition(2,1920,128,'two'));
});
test('old six-hour snapshots expire after three hours without waiting for a new server response',()=>{
  const legacy={...state,desktop_pickups:{...state.desktop_pickups!,items:[{...item,expires_at:22600}]}};
  assert.deepEqual(visiblePickups(legacy,10800),[]);
});
test('all five pickup effects render their original transparent pixels and collect is a one-shot',()=>{
  for(const mod of [star,coin,gem,shard,collect]){
    const [w,h]=mod.meta.size,[x,y]=mod.meta.origin,frame=createFrame(w,h,-x,-y),out=new Uint8ClampedArray(w*h*4);
    const fx=createFx(mod);fx.update(.2);fx.draw(frame);composite(frame,out,null);
    assert.ok(out.some((n,i)=>i%4===3&&n>0));assert.ok(out.some((n,i)=>i%4===3&&n===0));
    fx.update(mod.meta.duration);assert.equal(fx.done(),!mod.meta.loop);
  }
});
test('return chests display below level seven while ordinary random drops remain locked',()=>{
  const box:DesktopPickup={...item,id:'b'.repeat(32),kind:'chest-open',coins:undefined,coins_min:10,coins_max:30};
  const visit={...state,me:{...state.me!,care:{...state.me!.care!,level:1}},desktop_pickups:{unlocked:false,next_spawn_at:0,items:[item,box]}};
  assert.deepEqual(visiblePickups(visit),[box]);
  assert.deepEqual(visiblePickups({...visit,connected:false}),[]);
  assert.deepEqual(visiblePickups(visit,10800),[]);
  assert.deepEqual(visiblePickups({...visit,desktop_pickups:{...visit.desktop_pickups,items:[{...box,slot:255}]}}),[]);
});
test('upstream chest has a closed display frame and a different one-shot opening sequence',()=>{
  const [w,h]=chest.meta.size,[x,y]=chest.meta.origin,frame=createFrame(w,h,-x,-y),out=new Uint8ClampedArray(w*h*4);
  const fx=createFx(chest);fx.draw(frame);composite(frame,out,null);const closed=out.slice();
  assert.ok(closed.some((value,i)=>i%4===3&&value>0));
  fx.update(1.2);fx.draw(frame);composite(frame,out,null);assert.notDeepEqual(out,closed);
  assert.equal(chest.meta.duration,4.6);assert.equal(chest.meta.loop,false);
});
