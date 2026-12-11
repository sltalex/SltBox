import { createFrame,clearFrame,composite,type Effect } from '../../vendor/pixelfx/src/core/index.js';
import { ambientCritters,createCritterEffect } from './effectCatalog';
import { sampleCritter,equippedCritterCount,repeatableCritters,type CritterId,type MouseAnchor } from './critterMotion';

interface Animal {id:CritterId;index:number;phase:number;fx:Effect}
export class CritterLayer {
  private readonly canvas=document.createElement('canvas');
  private readonly context:CanvasRenderingContext2D;
  private readonly scratch=document.createElement('canvas');
  private readonly scratchContext:CanvasRenderingContext2D;
  private readonly animals=new Map<string,Animal>();
  private readonly buffers=new Map<CritterId,{frame:ReturnType<typeof createFrame>;image:ImageData}>();
  private raf=0;
  private last=0;
  private paused=false;
  private destroyed=false;
  private cap=30;
  private readonly host:HTMLElement;
  private readonly anchor:()=>MouseAnchor;
  private readonly observer:ResizeObserver;
  private readonly reduced=matchMedia('(prefers-reduced-motion: reduce)');
  private readonly wake=()=>{this.last=0;this.schedule();};
  constructor(host:HTMLElement,anchor:()=>MouseAnchor) {
    this.host=host;this.anchor=anchor;
    this.canvas.className='pet-background-critters';
    this.canvas.setAttribute('aria-hidden','true');
    this.canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none;image-rendering:pixelated;z-index:0';
    this.context=this.canvas.getContext('2d')!;this.scratchContext=this.scratch.getContext('2d')!;
    host.append(this.canvas);
    this.observer=new ResizeObserver(()=>{this.resize();this.schedule();});this.observer.observe(host);this.resize();
    document.addEventListener('visibilitychange',this.wake);this.reduced.addEventListener('change',this.wake);
  }
  private resize(){this.canvas.width=Math.max(1,this.host.clientWidth);this.canvas.height=Math.max(1,this.host.clientHeight);}
  setEquipment(equipped: string[], counts?: Record<string, number>, applications?: Partial<Record<CritterId, string>>) {
    const keep = new Set<string>();
    for (const id of repeatableCritters) {
      const count = equippedCritterCount(id, equipped, counts);
      const group = `${id}:${count}:${applications?.[id] ?? ''}`;
      for (let i = 0; i < count; i++) {
        const key = `${group}:${i}`;
        keep.add(key);
        if (this.animals.has(key)) continue;
        const phase = Math.random() * 90;
        const fx = createCritterEffect(id, Math.random() * 360);
        fx.update(phase);
        this.animals.set(key, { id, index: i, phase, fx });
      }
    }
    for(const key of this.animals.keys())if(!keep.has(key))this.animals.delete(key);
    this.canvas.dataset.count=String(this.animals.size);this.schedule();
  }
  setFrameCap(cap:number){this.cap=Math.max(10,Math.min(30,cap));}
  setPaused(paused:boolean){this.paused=paused;this.last=0;if(paused){cancelAnimationFrame(this.raf);this.raf=0;}else this.schedule();}
  private schedule(){
    if(this.destroyed||this.paused||document.hidden||this.raf)return;
    if(!this.animals.size){this.context.clearRect(0,0,this.canvas.width,this.canvas.height);return;}
    this.raf=requestAnimationFrame(this.draw);
  }
  private draw=(now:number)=>{
    this.raf=0;if(this.destroyed||this.paused||document.hidden){this.last=0;return;}
    const cap=this.animals.size>50?10:this.animals.size>20?Math.min(15,this.cap):this.cap;
    if(this.last&&now-this.last<1000/cap-1){this.schedule();return;}
    const dt=this.last?Math.min(.1,(now-this.last)/1000):0;this.last=now;
    const mouse=this.anchor(),width=this.canvas.width,height=this.canvas.height;
    this.context.clearRect(0,0,width,height);this.context.imageSmoothingEnabled=false;
    for(const animal of this.animals.values()) {
      if(!this.reduced.matches)animal.fx.update(dt);
      const module=ambientCritters[animal.id],[w,h]=module.meta.size,[ox,oy]=module.meta.origin;
      let buffer=this.buffers.get(animal.id);
      if(!buffer){buffer={frame:createFrame(w,h,-ox,-oy),image:new ImageData(w,h)};this.buffers.set(animal.id,buffer);}
      clearFrame(buffer.frame);animal.fx.draw(buffer.frame);composite(buffer.frame,buffer.image.data,null);
      this.scratch.width=w;this.scratch.height=h;this.scratchContext.putImageData(buffer.image,0,0);
      const pose=sampleCritter(animal.id,animal.fx.t,animal.phase,mouse,animal.index);
      const size=animal.id==='slime'?Math.max(.07,mouse.width*1.9):animal.id==='jellyfish'?.18:.21;
      const scale=Math.min(width*size/w,height*(animal.id==='jellyfish'?.3:.24)/h);
      // Repeated slimes occupy a compact cluster on the keyboard's free side.
      const spread=animal.id==='slime'?(animal.index%3-1)*mouse.width*.42:0;
      this.context.save();this.context.translate((pose.x+spread)*width,pose.y*height);
      if(pose.flip)this.context.scale(-1,1);
      this.context.globalAlpha=pose.opacity;
      this.context.drawImage(this.scratch,-ox*scale,-oy*scale,w*scale,h*scale);this.context.restore();
    }
    if(!this.reduced.matches)this.schedule();
  };
  destroy(){this.destroyed=true;cancelAnimationFrame(this.raf);this.observer.disconnect();document.removeEventListener('visibilitychange',this.wake);this.reduced.removeEventListener('change',this.wake);this.animals.clear();this.buffers.clear();this.canvas.remove();}
}
