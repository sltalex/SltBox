const test=require('node:test');
const assert=require('node:assert/strict');
const core=require('../core.js');
const {BODY,PALETTES,createFish,randomSeed,fishSize,fishMotion,fishFinSpread,updateSpine,fishPose,PondSimulation}=core;

function sample(palette,size=1){
  const f={...createFish(0,randomSeed(4)),palette,size,x:.5,y:.5,angle:.3,amp:1};
  const s=fishSize(f);updateSpine(f,s,1200,800);return{f,s};
}

test('所有鱼种在完整尾摆周期中嘴部锚定、前躯稳定，每一段体长和法线保持不变',()=>{
  for(let palette=0;palette<PALETTES.length;palette++)for(const size of [.45,1,1.5]){
    const {f,s}=sample(palette,size),spine=Array.from(f.spine),seg=BODY.length/BODY.segments*s;
    for(let frame=0;frame<48;frame++){
      f.phase=frame*Math.PI/24;const pose=fishPose(f,s);
      assert.equal(pose[0],f.spine[0]);assert.equal(pose[1],f.spine[1]);
      for(let i=0;i<=4;i++)assert.ok(Math.hypot(pose[i*4]-f.spine[i*2],pose[i*4+1]-f.spine[i*2+1])<.0002,`${PALETTES[palette].name}头部不应随尾巴横摆`);
      for(let i=0;i<=BODY.segments;i++){
        assert.ok(Math.abs(Math.hypot(pose[i*4+2],pose[i*4+3])-1)<1e-6);
        if(i)assert.ok(Math.abs(Math.hypot(pose[i*4]-pose[i*4-4],pose[i*4+1]-pose[i*4-3])-seg)<.0002,'尾摆不能拉长或缩短任何一段身体');
      }
    }
    assert.deepEqual(Array.from(f.spine),spine,'绘制姿态不修改模拟脊柱');
  }
});

test('圆身琉金的整个躯干保持稳定，青鳉与锦鲤具有不同的后躯波形',()=>{
  const variants=['kohaku','ryukin','comet','medaka-orange'].map(kind=>PALETTES.findIndex(p=>p.kind===kind));
  const shapes=[];
  for(const palette of variants){
    const {f,s}=sample(palette);f.phase=1.7;const pose=fishPose(f,s);shapes.push(Array.from(pose));
    if(PALETTES[palette].shape==='fantail')for(let i=0;i<=7;i++)assert.ok(Math.hypot(pose[i*4]-f.spine[i*2],pose[i*4+1]-f.spine[i*2+1])<.0002,'圆身金鱼的腹部不能像长鱼一样扭动');
  }
  assert.notDeepEqual(shapes[0],shapes[1]);assert.notDeepEqual(shapes[2],shapes[3]);
});

test('连续转身保持头领尾随的弧线，后段不瞬间拉直，体长仍守恒',()=>{
  for(const palette of [0,7,8,9]){
    const {f,s}=sample(palette);let maxLag=0;
    for(let frame=0;frame<100;frame++){
      f.angle+=.007;f.x+=.0002;f.y+=.0001;f.phase+=.08;
      updateSpine(f,s,1200,800);const pose=fishPose(f,s);let length=0;
      for(let i=1;i<=BODY.segments;i++)length+=Math.hypot(pose[i*4]-pose[i*4-4],pose[i*4+1]-pose[i*4-3]);
      assert.ok(Math.abs(length/(BODY.length*s)-1)<1e-5);
      const i=BODY.segments*4,tailHeading=Math.atan2(pose[i-3]-pose[i+1],pose[i-4]-pose[i]);
      maxLag=Math.max(maxLag,Math.abs(core.wrap(tailHeading-f.angle)));
    }
    assert.ok(maxLag>.06,'转弯应有后躯跟随的弧线');
  }
});

test('滑行时收拢尾摆而非持续空转，两侧胸鳍在转弯时产生不同姿态',()=>{
  for(const palette of [0,7,9]){
    const {f,s}=sample(palette);const sim=new PondSimulation([f],1200,800,()=>.5);sim.step(0);
    Object.assign(f,{angle:0,goal:{x:.9,y:.5},goalTime:100,rest:100,idle:1,amp:1,thrust:0,v:BODY.length*s*.3});
    for(let i=0;i<45;i++)sim.step(1/60);
    assert.ok(f.amp<.4,'无推进需求时大幅尾摆应消退');
    const turning={phase:1,thrust:.2,turn:1};
    assert.ok(fishFinSpread(turning,1,0,.3)>fishFinSpread(turning,-1,0,.3));
    assert.ok(fishFinSpread(turning,1,0,1.5)<fishFinSpread(turning,1,0,.1),'游速上升后胸鳍应后收');
  }
});

test('同等每体长游速下，青鳉节奏更快且所有尾摆阶段连续、有限',()=>{
  const frequencies=[];
  for(const palette of [0,7,8,9]){
    const {f,s}=sample(palette),sim=new PondSimulation([f],1200,800,()=>.5);sim.step(0);
    Object.assign(f,{angle:0,goal:{x:.9,y:.5},goalTime:10,rest:0,idle:0,v:BODY.length*s*.35,thrust:.3});
    const phase=f.phase;sim.step(1/60);const delta=(f.phase-phase+Math.PI*2000)%(Math.PI*2000);
    assert.ok(delta>0&&delta<1);frequencies.push(delta);
    assert.ok(fishMotion(f).maxHz<7);
  }
  assert.ok(frequencies[3]>frequencies[0]*1.4);
});
