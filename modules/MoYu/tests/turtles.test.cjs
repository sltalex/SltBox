const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const core=require('../core.js');
const context={window:{PondCore:core}};
vm.runInNewContext(fs.readFileSync(require.resolve('../art.js'),'utf8'),context);
vm.runInNewContext(fs.readFileSync(require.resolve('../scene.js'),'utf8'),context);
const {PondScene,drawTurtle2D}=context.window.PondScene;
const plain=value=>JSON.parse(JSON.stringify(value));
function pond(){
  const random=core.randomSeed(119),sim=new core.PondSimulation([],1200,800,random);
  const scene=new PondScene({imageToScreen:(x,y)=>[x,y],drop(){}},sim,random);
  scene.layout(1200,800);
  return{scene,sim};
}

test('旧存档保留两只原有乌龟，空列表可保存，异常种类、重名ID与过大体型会清洗',()=>{
  assert.deepEqual(core.sanitizeTurtles().map(t=>t.variant),[0,1]);
  const a=core.sanitizeTurtles();a[0].name='改名';assert.equal(core.sanitizeTurtles()[0].name,'小荷');
  assert.deepEqual(core.sanitizeTurtles([]),[]);
  const restored=core.sanitizeTurtles([null,{variant:999},{variant:0,id:'same',name:'  小红  ',size:100},{variant:3,id:'same',name:'',size:-1}]);
  assert.equal(restored.length,2);assert.equal(restored[0].name,'小红');assert.equal(restored[0].size,core.TURTLE_SIZE.max);
  assert.notEqual(restored[0].id,restored[1].id);assert.equal(restored[1].name,core.TURTLE_SPECIES[3].name);assert.equal(restored[1].size,core.TURTLE_SIZE.min);
  assert.equal(core.sanitizeTurtles(Array.from({length:30},()=>({variant:1}))).length,core.TURTLE_SIZE.limit);
  const saved=core.sanitizeSave({fish:[{name:'小鱼'}],settings:{turtleCollection:restored,turtles:false}});
  assert.deepEqual(core.sanitizeTurtles(JSON.parse(JSON.stringify(saved)).settings.turtleCollection),restored);
});

test('种类、大小和名字修改同步到已有乌龟，保留游动状态，删除和清空不会留旧住客',()=>{
  const {scene}=pond(),before=scene.turtles[0];
  const residents=core.sanitizeTurtles();scene.syncTurtles(residents);
  assert.equal(scene.turtles[0],before);
  before.x=.5;before.y=.7;before.stroke=2;before.angle=1;
  const next=core.sanitizeTurtles([{...residents[0],variant:2,name:'金喉',size:.7},{id:'new',name:'小黄',variant:3,size:1}]);
  scene.syncTurtles(next);
  assert.equal(scene.turtles[0],before);assert.equal(before.variant,2);assert.equal(before.name,'金喉');assert.equal(before.size,.7);assert.equal(before.stroke,2);assert.equal(before.angle,1);
  assert.equal(scene.turtles.length,2);assert.equal(scene.turtles[1].id,'new');
  const current=scene.turtles;scene.syncTurtles(next);assert.equal(scene.turtles,current,'每帧相同配置不重建住客');
  scene.syncTurtles([]);assert.equal(scene.turtles.length,0);
});

test('乌龟预览复用池塘分体贴图和划水姿态，不需要底图或WebGL',()=>{
  const drawn=[],positions=[],ctx={save(){},restore(){},translate(x,y){assert.ok(Number.isFinite(x)&&Number.isFinite(y));positions.push([x,y]);},rotate(a){assert.ok(Number.isFinite(a));},scale(x,y){assert.ok(Number.isFinite(x)&&Number.isFinite(y));},drawImage(canvas){drawn.push(canvas.name);}};
  for(let variant=0;variant<core.TURTLE_SPECIES.length;variant++){
    drawn.length=0;
    const sprites={};for(const name of ['shell','head','front','back','tail'])sprites[`turtle${variant}_${name}`]={canvas:{name,width:40,height:20},ppu:2,px:.5,py:.5};
    drawTurtle2D(ctx,{variant,size:.9,angle:0,stroke:1},sprites,200,140,3);
    assert.equal(drawn.length,7);assert.equal(drawn.at(-1),'shell');assert.ok(drawn.includes('head'));assert.equal(drawn.filter(n=>n==='front').length,2);
  }
});

for(const season of ['spring','summer','autumn','winter'])test(`${season}：四种乌龟与大小配置在切季后保持有效，开关控制更新`,()=>{
  const {scene,sim}=pond();scene.setSeason(season);scene.layout(1200,800);
  const collection=core.sanitizeTurtles(core.TURTLE_SPECIES.map((s,i)=>({id:s.id,variant:i,name:s.name,size:i%2?1.2:.6})));
  const settings={weather:'sunny',night:false,turtles:true,turtleCollection:collection,butterflies:false,crabs:false,rainAmount:.5,snowAmount:.5};
  scene.update(0,settings);assert.equal(scene.turtles.length,4);
  for(let i=0;i<300;i++)scene.update(1/60,settings);
  for(const t of scene.turtles){assert.ok(Number.isFinite(t.x)&&Number.isFinite(t.y));assert.ok(sim.habitat.contains(t.x*scene.w,t.y*scene.h,34*t.size*scene.scale));}
  const positions=scene.turtles.map(t=>[t.x,t.y,t.stroke]);scene.update(1/30,{...settings,turtles:false});
  assert.deepEqual(scene.turtles.map(t=>[t.x,t.y,t.stroke]),positions);
});
