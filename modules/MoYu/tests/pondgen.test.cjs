const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const core=require('../core.js');

// 拼装器只用到 Canvas 2D 的绘图调用：这里用记录调用的假画布，不需要真的光栅化，
// 就能验证四季都能拼出整幅鱼池、同一季两次拼装完全一致。
function harness(){
  let log=[];
  const gradient={addColorStop(){}};
  const contextFor=()=>{
    const state={globalCompositeOperation:'source-over',globalAlpha:1,fillStyle:'#000',strokeStyle:'#000',lineWidth:1,lineCap:'butt'};
    return new Proxy(state,{
      get(target,name){
        if(name in target)return target[name];
        if(name==='createLinearGradient'||name==='createRadialGradient')return ()=>gradient;
        if(name==='measureText')return ()=>({width:0});
        return (...args)=>log.push([name,...args.map(a=>a&&typeof a==='object'?`${a.width}x${a.height}`:a)]);
      },
      set(target,name,value){target[name]=value;log.push(['set',name,typeof value==='string'?value:'gradient']);return true;}
    });
  };
  const document={createElement(){return{width:1,height:1,getContext(){return contextFor();},toDataURL(){return 'data:image/jpeg;base64,';}};}};
  const context={window:{PondCore:core},document,console,ImageData:class{constructor(w,h){this.width=w;this.height=h;this.data=new Uint8ClampedArray(w*h*4);}}};
  for(const file of ['art.js','scene.js','pondgen.js'])vm.runInNewContext(fs.readFileSync(require.resolve(`../${file}`),'utf8'),context);
  const gen=context.window.PondGen;
  return{gen,record(fn){log=[];const value=fn();return{value,log};}};
}
const seasons=Object.keys(core.SEASONS);

test('四季都能按请求尺寸拼出整幅鱼池，石头、碎石与植物一块块叠上去',()=>{
  const h=harness();
  for(const season of seasons){
    const {value,log}=h.record(()=>h.gen.buildPond(season,{width:3840}));
    assert.deepEqual([value.width,value.height],[3840,2160],`${season} 底图尺寸`);
    const stacked=log.filter(op=>op[0]==='drawImage').length;
    assert.ok(stacked>1000,`${season} 应由上千块小图叠成，实际 ${stacked}`);
    assert.ok(log.some(op=>op[0]==='set'&&op[1]==='globalCompositeOperation'&&op[2]==='destination-in'),`${season} 岸上植物只留在干地`);
    const small=h.record(()=>h.gen.thumbnail(season,320,180));
    assert.deepEqual([small.value.width,small.value.height],[320,180],`${season} 面板预览尺寸`);
    assert.ok(small.log.some(op=>op[0]==='drawImage'&&op[4]===320&&op[5]===180),`${season} 预览由小尺寸拼装后缩小`);
  }
});

test('同一季两次拼装完全一致（同一套石头、同一位置），换季则植物不同',()=>{
  const h=harness();
  const a=h.record(()=>h.gen.buildPond('autumn',{width:960})).log;
  const b=h.record(()=>h.gen.buildPond('autumn',{width:960})).log;
  assert.deepEqual(a,b,'同一季的拼装结果可复现');
  const winter=h.record(()=>h.gen.buildPond('winter',{width:960})).log;
  assert.notDeepEqual(a,winter,'冬季与秋季的植物不同');
});

test('岸上石头带青苔和积雪，池底用的光石头与岸石同色且不带苔雪',()=>{
  const h=harness();
  for(const tone of h.gen.STONE_TONES){
    assert.ok(Math.max(...tone)-Math.min(...tone)<40&&tone.every(v=>v>=70&&v<=130),'石头是石板青灰，池底与岸边共用同一套颜色');
  }
  const bare=h.record(()=>h.gen.stoneSprite(7,{tone:h.gen.STONE_TONES[0],size:150})).log;
  const dressed=h.record(()=>h.gen.stoneSprite(7,{tone:h.gen.STONE_TONES[0],size:150,moss:1,snow:1})).log;
  const fills=log=>log.filter(op=>op[0]==='set'&&op[1]==='fillStyle').map(op=>op[2]);
  assert.ok(fills(bare).every(c=>!c.startsWith('rgba(242,247,252')&&!c.startsWith('rgba(255,255,255')),'池底的光石头没有雪帽');
  assert.ok(fills(dressed).some(c=>c.startsWith('rgba(242,247,252'))&&fills(dressed).some(c=>c.startsWith('rgba(255,255,255')),'岸上的石头冬天带雪帽');
  assert.ok(fills(dressed).length>fills(bare).length,'岸上的石头多了青苔');
  // 冬季拼装里雪只落在岸上：水面之下的池底石头用不带苔雪的那一套。
  const winter=h.record(()=>h.gen.buildPond('winter',{width:960})).log;
  assert.ok(winter.some(op=>op[0]==='set'&&op[1]==='fillStyle'&&op[2].startsWith('rgba(242,247,252')),'冬季岸边有积雪');
  const bedTint=winter.findIndex(op=>op[0]==='set'&&op[1]==='fillStyle'&&op[2]==='rgba(44,128,104,.34)');
  assert.ok(bedTint>0,'池底先铺满碎石再罩上水色');
});
