import test from 'node:test';
import assert from 'node:assert/strict';
import { ambientCritters, transitionEffects, groundSlam } from '../src/pet/effectCatalog.ts';
import { sampleCritter, equippedCritterCount, mouseImpactRect } from '../src/pet/critterMotion.ts';
import { createFrame, clearFrame, createFx, composite } from '../vendor/pixelfx/src/core/index.js';
import { FxLayer } from '../src/pet/fxLayer.ts';
import { equipmentArgs, hasEquipment } from '../src/petEquipment.ts';

test('all eight pinned effects produce transparent animated pixels and keep original duration',()=>{
  for(const module of [...Object.values(ambientCritters),...Object.values(transitionEffects),groundSlam]) {
    const [w,h]=module.meta.size,[x,y]=module.meta.origin,frame=createFrame(w,h,-x,-y),out=new Uint8ClampedArray(w*h*4);
    const fx=createFx(module);fx.update(.4);fx.draw(frame);composite(frame,out,null);
    assert.ok(out.some((value,i)=>i%4===3&&value>0),module.meta.name);
    assert.ok(out.some((value,i)=>i%4===3&&value===0));
    const first=out.slice();fx.update(.3);clearFrame(frame);fx.draw(frame);composite(frame,out,null);
    assert.notDeepEqual(out,first,module.meta.name);
    fx.update(module.meta.duration);assert.equal(fx.done(),!module.meta.loop);
  }
});
test('legacy equipment toggles preserve independent slots and default to one animal',()=>{
  const care={effects:Object.keys(ambientCritters),impact:'hit_spark',cursor:'ground_slam'};
  for(const id of care.effects)assert.deepEqual(equipmentArgs(care,'effect',id),{slot:'effect',item:id,enabled:false});
  assert.ok(hasEquipment(care,'cursor','ground_slam'));
  assert.deepEqual(equipmentArgs(care,'cursor','ground_slam'),{slot:'cursor',item:''});
  assert.equal(equippedCritterCount('bird',['bird']),1);
  assert.equal(equippedCritterCount('bird',['bird'],{bird:7}),7);
  assert.equal(equippedCritterCount('bird',[],{bird:7}),0);
  assert.equal(equippedCritterCount('bird',['bird'],{bird:0}),0);
  assert.equal(equippedCritterCount('bird',['bird'],{bird:1.5}),0);
});

const mouse={x:.17,y:.78,width:.065};
test('fliers cross most of the background with continuous paths and birds face their travel direction',()=>{
  for(const id of ['bird','bat','butterfly'] as const)for(const phase of [0,17.3,62.8]) {
    const poses=Array.from({length:3600},(_,i)=>sampleCritter(id,i/30,phase,mouse));
    assert.ok(Math.max(...poses.map(p=>p.x))-Math.min(...poses.map(p=>p.x))>.7,id);
    assert.ok(Math.max(...poses.map(p=>p.y))-Math.min(...poses.map(p=>p.y))>.33,id);
    for(let i=1;i<poses.length-1;i++) {
      assert.ok(Math.hypot(poses[i].x-poses[i-1].x,poses[i].y-poses[i-1].y)<.02);
      if(id==='bird')assert.equal(poses[i].flip,poses[i+1].x<poses[i-1].x);
    }
    assert.notDeepEqual(sampleCritter(id,4,phase,mouse),sampleCritter(id,4,phase+1,mouse));
  }
});
test('jellyfish rises in gentle bell pulses and only wraps while fully outside the viewport',()=>{
  for(const phase of [0,17.3,62.8]) {
    let wraps=0;
    for(let i=1;i<9000;i++) {
      const before=sampleCritter('jellyfish',(i-1)/60,phase,mouse),after=sampleCritter('jellyfish',i/60,phase,mouse);
      if(after.y>before.y) {assert.ok(before.y<-.3&&after.y>1.2);wraps++;}
      else assert.ok(before.y-after.y<.005,'no sudden upward jump');
    }
    assert.ok(wraps>=2);
  }
});
test('slime stays opposite the mouse and enlarged slam stays aligned with the mouse origin',()=>{
  for(const x of [.17,.83]) {
    const anchor={...mouse,x},slime=sampleCritter('slime',4,12,anchor);
    assert.equal(slime.x>.5,x<.5);
    assert.ok(Math.abs(slime.y-anchor.y)<.04);
    const [left,top,w,h]=mouseImpactRect(anchor,660/480);
    assert.ok(Math.abs(left+w*.5-x)<1e-8);
    assert.ok(Math.abs(top+h*164/208-anchor.y)<1e-8);
    assert.ok(Math.abs(w-mouse.width*3.3)<1e-8);
    assert.ok(Math.abs(w*660/(h*480)-288/208)<1e-8);
  }
});

test('visibility switches once at actual half playback time, pauses and destroy cancel pending work',()=>{
  const tasks=new Map<number,FrameRequestCallback>();let seq=0;
  const context={clearRect(){},putImageData(){},drawImage(){},imageSmoothingEnabled:false};
  const canvas=()=>({className:'',style:{cssText:''},width:0,height:0,setAttribute(){},getContext:()=>context,remove(){}});
  const reduced={matches:false,addEventListener(){},removeEventListener(){}};
  Object.assign(globalThis,{
    document:{hidden:false,createElement:()=>canvas(),addEventListener(){},removeEventListener(){}},
    matchMedia:()=>reduced,ResizeObserver:class{observe(){}disconnect(){}},
    ImageData:class{data:Uint8ClampedArray;constructor(w:number,h:number){this.data=new Uint8ClampedArray(w*h*4);}},
    requestAnimationFrame:(cb:FrameRequestCallback)=>{tasks.set(++seq,cb);return seq;},cancelAnimationFrame:(id:number)=>tasks.delete(id),
  });
  let now=0;
  const tick=()=>{now+=40;const callbacks=[...tasks.values()];tasks.clear();callbacks.forEach(cb=>cb(now));};
  for(const module of Object.values(transitionEffects)) {
    const layer=new FxLayer({clientWidth:660,clientHeight:480,append(){}} as unknown as HTMLElement);
    let switches=0;layer.play(module,[0,0,1,1],()=>switches++);
    tick();for(let i=0;i<Math.floor(module.meta.duration/2/.04)-1;i++)tick();
    assert.equal(switches,0);
    for(let i=0;i<3;i++)tick();assert.equal(switches,1);
    for(let i=0;i<100;i++)tick();assert.equal(switches,1);
    layer.play(module,[0,0,1,1],()=>switches++);
    reduced.matches=true;tick();assert.equal(switches,2);
    reduced.matches=false;
    layer.play(module,[0,0,1,1],()=>switches++);layer.setPaused(true);
    for(let i=0;i<100;i++)tick();assert.equal(switches,2);
    layer.destroy();for(let i=0;i<100;i++)tick();assert.equal(switches,2);
  }
});
