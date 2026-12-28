const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const app=fs.readFileSync(require.resolve('../app.js'),'utf8');

// No browser default actions: this models a wallpaper host that forwards only DOM mouse events.
function panel(){
  const globals=new Map();
  function node(parent=null,{height=200,content=200,kind='div',grid=false}={}){
    const listeners=new Map(),classes=new Set();
    return {parentElement:parent,clientHeight:height,scrollHeight:content,scrollTop:0,clientWidth:300,clientLeft:1,disabled:false,dataset:{},
      classList:{add(c){classes.add(c);},remove(c){classes.delete(c);},contains(c){return classes.has(c);}},
      contains(n){for(;n;n=n.parentElement)if(n===this)return true;return false;},
      matches(selector){return selector==='.fish-grid'&&grid;},
      closest(selector){for(let n=this;n;n=n.parentElement){if(selector==='[data-fish-scroll]'&&n.dataset.fishScroll)return n;if(selector.startsWith('button,')&&n.control)return n;}return null;},
      control:['button','input','select','textarea','a','editable'].includes(kind),
      getBoundingClientRect(){return{left:10};},
      addEventListener(type,fn,options){const list=listeners.get(type)||[];list.push({fn,capture:options===true||options?.capture});listeners.set(type,list);},
      emit(type,init={}){const event={target:this,button:0,pointerType:'mouse',pointerId:1,clientX:100,clientY:100,detail:1,deltaMode:0,
        defaultPrevented:false,stopped:false,preventDefault(){this.defaultPrevented=true;},stopImmediatePropagation(){this.stopped=true;},...init};
        const list=[...(listeners.get(type)||[])].sort((a,b)=>Number(b.capture)-Number(a.capture));
        for(const {fn} of list){fn(event);if(event.stopped)break;}return event;}
    };
  }
  const document=node(),root=node(null,{height:500,content:1000}),grid=node(root,{height:200,content:850,grid:true}),thumb=node(grid);
  const up=node(root,{kind:'button'}),down=node(root,{kind:'button'});up.dataset.fishScroll='-1';down.dataset.fishScroll='1';
  const nodes={'#fish-grid':grid,'#fish-scroll-up':up,'#fish-scroll-down':down};
  const context={document,$:s=>nodes[s],clamp:(n,min,max)=>Math.min(max,Math.max(min,n)),addEventListener:(type,fn)=>globals.set(type,fn)};
  vm.runInNewContext(app.slice(app.indexOf('function bindPanelScrolling('),app.indexOf('bindPanelScrolling(dialog);')),context);
  context.bindPanelScrolling(root);context.syncCollectionScroll();
  return{document,root,grid,thumb,up,down,node,nodes,globals,sync:context.syncCollectionScroll};
}

test('仅有宿主 mouse 事件也能拖动锦鲤列表，松开后停止且不误打开鱼的小传',()=>{
  const p=panel();
  p.root.emit('mousedown',{target:p.thumb,clientY:180});
  p.document.emit('mousemove',{target:p.thumb,clientY:178,buttons:0});
  assert.equal(p.grid.scrollTop,0,'轻点的轻微抖动不应滚动');
  p.document.emit('mousemove',{target:p.thumb,clientY:80,buttons:0});
  assert.equal(p.grid.scrollTop,100,'不依赖宿主提供 buttons 位或浏览器默认拖动');
  assert.equal(p.root.scrollTop,0);
  assert.equal(p.root.classList.contains('scroll-dragging'),true);
  p.document.emit('mouseup');
  const click=p.root.emit('click',{target:p.thumb});
  assert.equal(click.defaultPrevented,true);assert.equal(click.stopped,true);
  p.document.emit('mousemove',{clientY:20});assert.equal(p.grid.scrollTop,100);
  assert.equal(p.root.classList.contains('scroll-dragging'),false);
  p.root.emit('mousedown',{target:p.thumb});p.document.emit('mouseup');
  assert.equal(p.root.emit('click',{target:p.thumb}).stopped,false,'普通轻点依然打开小传');
});

test('Pointer Events 和兼容 mouse 事件同时到达只滚动一次，取消与失焦会结束拖动',()=>{
  const p=panel();
  p.root.emit('pointerdown',{target:p.thumb,clientY:180});
  p.root.emit('mousedown',{target:p.thumb,clientY:180});
  p.document.emit('pointermove',{clientY:80});p.document.emit('mousemove',{clientY:80});
  assert.equal(p.grid.scrollTop,100);
  p.document.emit('pointercancel');p.document.emit('pointermove',{clientY:40});assert.equal(p.grid.scrollTop,100);
  p.root.emit('mousedown',{target:p.thumb});p.globals.get('blur')();
  p.document.emit('mousemove',{clientY:20});assert.equal(p.grid.scrollTop,100);
});

test('滚轮正确处理像素、行、页，内层到边界后继续滚动面板，不重复走默认滚动',()=>{
  const p=panel();
  for(const [deltaMode,deltaY,expected] of [[0,25,25],[1,2,57],[2,1,257]]){
    const event=p.root.emit('wheel',{target:p.thumb,deltaMode,deltaY});
    assert.equal(p.grid.scrollTop,expected);assert.equal(event.defaultPrevented,true);
  }
  p.grid.scrollTop=650;
  p.root.emit('wheel',{target:p.thumb,deltaY:80});assert.equal(p.root.scrollTop,80);
  p.grid.scrollTop=0;p.root.scrollTop=20;
  p.root.emit('wheel',{target:p.thumb,deltaY:-40});assert.equal(p.root.scrollTop,0);
  assert.equal(p.root.emit('wheel',{target:p.thumb,deltaY:-40}).defaultPrevented,false);
  assert.equal(p.root.emit('wheel',{target:p.thumb,deltaY:40,ctrlKey:true}).defaultPrevented,false,'保留浏览器缩放');
});

test('翻页只需要 click，支持到达列表末尾、回翻、禁用状态和重新渲染的列表',()=>{
  const p=panel();
  assert.equal(p.up.disabled,true);assert.equal(p.down.disabled,false);
  for(let i=0;i<6;i++)p.root.emit('click',{target:p.down});
  assert.equal(p.grid.scrollTop,650);assert.equal(p.down.disabled,true);assert.equal(p.up.disabled,false);
  p.root.emit('click',{target:p.up});assert.equal(p.grid.scrollTop,490);assert.equal(p.down.disabled,false);
  const next=p.node(p.root,{height:200,content:500,grid:true});p.nodes['#fish-grid']=next;
  p.root.emit('click',{target:p.down});assert.equal(next.scrollTop,160,'事件委托继续操作当前列表');
  next.scrollHeight=200;next.scrollTop=0;p.sync();assert.equal(p.down.disabled,true);assert.equal(p.up.disabled,true);
});

test('改名、放生、滑块、原生滚动条和触屏手势保留原有操作，面板空白处也可拖动',()=>{
  const p=panel();
  for(const kind of ['button','input','select','textarea','a','editable']){
    const control=p.node(p.grid,{kind});p.root.emit('mousedown',{target:control});p.document.emit('mousemove',{clientY:20});
    assert.equal(p.grid.scrollTop,0,kind);p.document.emit('mouseup');
  }
  p.root.emit('pointerdown',{target:p.thumb,pointerType:'touch'});p.document.emit('pointermove',{clientY:20,pointerType:'touch'});assert.equal(p.grid.scrollTop,0);
  p.root.emit('mousedown',{target:p.grid,clientX:312});p.document.emit('mousemove',{clientY:20});assert.equal(p.grid.scrollTop,0);
  p.root.emit('mousedown',{target:p.root});p.document.emit('mousemove',{clientY:20});assert.equal(p.root.scrollTop,80);
  p.root.emit('close');p.document.emit('mousemove',{clientY:0});assert.equal(p.root.scrollTop,80);
});
