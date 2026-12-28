const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const core=require('../core.js');
const context={window:{PondCore:core},ImageData:class{constructor(w,h){this.width=w;this.height=h;this.data=new Uint8ClampedArray(w*h*4);}}};
vm.runInNewContext(fs.readFileSync(require.resolve('../art.js'),'utf8'),context);
vm.runInNewContext(fs.readFileSync(require.resolve('../scene.js'),'utf8'),context);
const art=context.window.PondArt,added=core.PALETTES.map((p,i)=>[p,i]).filter(([p])=>p.species);

test('新增品种存档可往返，原有七种锦鲤的编号和默认池塘保持兼容',()=>{
  assert.deepEqual(core.PALETTES.slice(0,7).map(p=>p.kind),['kohaku','sanke','ogon','utsuri','tancho','karasu','benigoi']);
  assert.deepEqual(core.PALETTES.slice(7,11).map(p=>p.kind),['ryukin','comet','medaka-orange','medaka-platinum']);
  const fish=core.PALETTES.map((p,palette)=>({...core.createFish(palette,core.randomSeed(palette+1)),palette,size:.65,baseSize:.65,marks:[{x:3,y:1,r:2,color:'#bc5036'}]}));
  const restored=core.sanitizeSave(JSON.parse(JSON.stringify({fish})));
  assert.deepEqual(restored.fish.map(f=>f.palette),fish.map(f=>f.palette));
  for(const f of restored.fish){assert.equal(f.size,.65);assert.equal(f.baseSize,.65);assert.equal(f.marks.length,1);}
  assert.ok(Array.from({length:24},(_,i)=>core.createFish(i)).every(f=>!core.fishPalette(f).species));
  assert.ok(added.length>=4);
});

test('金鱼短身宽腹、草金长尾、青鳉细身，光照轮廓与实际贴图使用同一体形',()=>{
  const {PondScene}=context.window.PondScene,scene=Object.create(PondScene.prototype);
  const g=art.girthOf(42),width=(x,shape)=>art.halfWidth(x,g,shape);
  assert.ok(width(15,'fantail')>width(15)*1.3);
  assert.equal(width(-20,'fantail'),0);assert.ok(width(-20)>0);
  assert.ok(width(7,'medaka')<width(7)*.55);
  for(const [p,palette]of added){
    const fish={palette,seed:42,size:1},layers=art.fishLayers(palette,42,2),light=scene.bodyLight(fish);
    assert.ok(layers.albedo.data.some((v,i)=>i%4===3&&v>200),`${p.name}有不透明鱼身`);
    assert.ok(layers.fin.data.some((v,i)=>i%4===3&&v>40),`${p.name}有尾鳍`);
    assert.ok(core.fishSize(fish)<1);
    for(let i=0;i<=core.BODY.segments;i++)assert.ok(Math.abs(light.widths[i]-width(core.BODY.nose-i*core.BODY.length/core.BODY.segments,p.shape)/core.BODY.half)<1e-7);
    // Sprites keep transparent padding at the atlas cell edges, including the wider fantail.
    for(let x=0;x<layers.W;x++){
      assert.equal(layers.albedo.data[x*4+3],0);
      assert.equal(layers.fin.data[x*4+3],0);
      assert.equal(layers.albedo.data[((layers.H-1)*layers.W+x)*4+3],0);
      assert.equal(layers.fin.data[((layers.H-1)*layers.W+x)*4+3],0);
    }
  }
  const a=art.fishLayers(added[2][1],42,2).albedo.data,b=art.fishLayers(added[3][1],42,2).albedo.data;
  assert.notDeepEqual(a,b,'橙红和白金青鳉的颜色不同');
});

test('孔雀鱼大扇尾、青鳉圆截尾，不沿用鲤鱼的深分叉尾',()=>{
  function finAlpha(kind,x,y){
    const palette=core.PALETTES.findIndex(p=>p.kind===kind),l=art.fishLayers(palette,42,4);
    const px=Math.floor((x-core.BODY.left)*4),py=Math.floor((y+core.BODY.half)*4);
    return l.fin.data[(py*l.W+px)*4+3];
  }
  for(const kind of ['medaka-orange','medaka-platinum','guppy-blue','guppy-red'])assert.ok(finAlpha(kind,-52,0)>40,`${kind}尾部中央不应有鲤鱼式深叉`);
  assert.equal(finAlpha('kohaku',-52,0),0);
  assert.ok(finAlpha('kohaku',-52,8)>20);
  assert.ok(finAlpha('guppy-blue',-45,8)>100,'大扇尾向两侧舒展');
  assert.equal(finAlpha('medaka-orange',-45,8),0,'青鳉透明尾的横向宽度应明显小于孔雀鱼');
});

test('龙鱼尾鳍宽圆，不是鲤鱼深叉或平切扇形',()=>{
  function finAlpha(kind,x,y){
    const palette=core.PALETTES.findIndex(p=>p.kind===kind),l=art.fishLayers(palette,42,4);
    const px=Math.floor((x-core.BODY.left)*4),py=Math.floor((y+core.BODY.half)*4);
    return l.fin.data[(py*l.W+px)*4+3];
  }
  for(const kind of ['dragon-red','dragon-gold','dragon-silver']){
    assert.ok(finAlpha(kind,-50,0)>100,`${kind} 尾鳍中央连贯`);
    assert.ok(finAlpha(kind,-48,11)>100,`${kind} 尾鳍外缘圆顺`);
    assert.equal(finAlpha(kind,-50,12),0,`${kind} 尾鳍不越过圆形边界`);
  }
  assert.equal(finAlpha('kohaku',-50,0),0,'鲤鱼深叉尾中央留空');
});

for(const [p,palette]of added)test(`${p.name}：按自身比例游动、吃食和成长，口部与脊柱不会按锦鲤尺寸错位`,()=>{
  const f={...core.createFish(0,core.randomSeed(12)),palette,size:.7,baseSize:.7,x:.5,y:.5,angle:0};
  const sim=new core.PondSimulation([f],1200,800,core.randomSeed(23));
  sim.step(1/60);
  const s=core.fishSize(f),pose=core.fishPose(f,s),expected=core.BODY.length*s;
  let length=0;for(let i=0;i<core.BODY.segments;i++)length+=Math.hypot(pose[i*4+4]-pose[i*4],pose[i*4+5]-pose[i*4+1]);
  assert.ok(Math.abs(length/expected-1)<.03);
  assert.equal(sim.fishMargin(f),(Math.abs(core.BODY.tail)+core.BODY.half+7)*s+5);
  const mouth=[f.x*1200+Math.cos(f.angle)*core.BODY.nose*s,f.y*800+Math.sin(f.angle)*core.BODY.nose*s];
  sim.food=[{x:mouth[0],y:mouth[1],age:2,eaten:false,r:2,life:25,vx:0,vy:0,drift:0}];
  for(let frame=0;frame<600&&!sim.totalEaten;frame++)sim.step(1/60);
  assert.equal(sim.totalEaten,1,'鱼食放在实际口部可以吃到');
  f.eaten=100;sim.growFish(f,1);assert.ok(f.size>.7);assert.ok(f.size<=1);
});

test('不同体型混养时，近岸鱼食可吃完，鱼身持续留在水域内',()=>{
  const random=core.randomSeed(83),fish=core.PALETTES.map((p,palette)=>({...core.createFish(palette,random),palette}));
  const sim=new core.PondSimulation(fish,1200,800,random);
  const habitat=new core.PondHabitat(1200,800,(x,y)=>[x,y],{width:1200,height:800,water:[[0,0],[1,0],[1,1],[0,1]],rocks:[[[.44,.4],[.55,.4],[.55,.55],[.44,.55]]]});
  sim.setHabitat(habitat);assert.equal(sim.feed(8,400,5),true);
  for(let frame=0;frame<1490;frame++){
    sim.step(1/60);
    if(frame%60)continue;
    for(const f of fish){
      const s=core.fishSize(f)*sim.scale,pose=core.fishPose(f,s);
      for(let i=0;i<pose.length;i+=4)assert.ok(habitat.contains(pose[i],pose[i+1],core.BODY.half*s),`${core.fishPalette(f).name}鱼身越界`);
    }
  }
  assert.equal(sim.totalEaten,5);
});
