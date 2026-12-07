import { createFrame, clearFrame, createFx, composite, type EffectModule, type Effect } from '../../vendor/pixelfx/src/core/index.js';

interface Sprite { module: EffectModule; fx: Effect; rect: [number, number, number, number];
  frame: ReturnType<typeof createFrame>; image: ImageData; midpoint?: () => void; passed: boolean; frozen?:boolean }

/** Each effect is confined to its own rectangle, retaining the upstream pixels and timing. */
export class FxLayer {
  private readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private readonly scratch = document.createElement('canvas');
  private readonly scratchContext: CanvasRenderingContext2D;
  private readonly loops = new Map<string, Sprite>();
  private bursts: Sprite[] = [];
  private raf = 0;
  private last = 0;
  private paused = false;
  private destroyed = false;
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly resizeObserver: ResizeObserver;
  private readonly visibility = () => { this.last = 0; this.schedule(); };
  private readonly motionChanged = () => {
    if (this.reduced.matches) {
      const bursts=this.bursts;this.bursts=[];
      for (const sprite of bursts) if (!sprite.passed) sprite.midpoint?.();
    }
    this.last=0;this.schedule();
  };
  private readonly host: HTMLElement;
  constructor(host: HTMLElement) {
    this.host=host;
    this.canvas.className = 'pet-extra-effects';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;image-rendering:pixelated;z-index:10';
    this.context = this.canvas.getContext('2d')!;
    this.scratchContext = this.scratch.getContext('2d')!;
    host.append(this.canvas);
    this.resizeObserver = new ResizeObserver(() => { this.resize(); this.schedule(); });
    this.resizeObserver.observe(host);
    document.addEventListener('visibilitychange', this.visibility);
    this.reduced.addEventListener('change', this.motionChanged);
    this.resize();
  }
  private resize() {
    this.canvas.width = Math.max(1, this.host.clientWidth);
    this.canvas.height = Math.max(1, this.host.clientHeight);
  }
  private create(module: EffectModule, rect: Sprite['rect'], midpoint?: () => void): Sprite {
    const [w,h] = module.meta.size, [x,y] = module.meta.origin;
    return { module, fx: createFx(module), rect, frame: createFrame(w,h,-x,-y), image: new ImageData(w,h), midpoint, passed:false };
  }
  setLoop(id: string, module: EffectModule, rect: Sprite['rect'], enabled: boolean, frozen=false) {
    if (enabled && !this.loops.has(id)) this.loops.set(id, this.create(module,rect));
    else if (enabled) this.loops.get(id)!.rect=rect;
    else if (!enabled) this.loops.delete(id);
    const sprite=this.loops.get(id);if(sprite)sprite.frozen=frozen;
    this.schedule();
  }
  play(module: EffectModule, rect: Sprite['rect'], midpoint?: () => void) {
    if (this.destroyed) return;
    // Reduced motion preserves the visibility transition without an animated flash.
    if (this.reduced.matches) { midpoint?.(); return; }
    if (this.bursts.length >= 32) { const oldest=this.bursts.shift()!; if (!oldest.passed) oldest.midpoint?.(); }
    this.bursts.push(this.create(module,rect,midpoint));
    this.schedule();
  }
  clear() { this.bursts=[]; this.loops.clear(); this.context.clearRect(0,0,this.canvas.width,this.canvas.height); }
  setPaused(paused: boolean) { this.paused=paused; this.last=0; if(paused) {cancelAnimationFrame(this.raf);this.raf=0;} else this.schedule(); }
  private schedule() {
    if(this.destroyed || this.paused || document.hidden || this.raf)return;
    if(!this.loops.size && !this.bursts.length) {this.context.clearRect(0,0,this.canvas.width,this.canvas.height);return;}
    this.raf=requestAnimationFrame(this.draw);
  }
  private draw = (now: number) => {
    this.raf=0;
    if(this.destroyed || this.paused || document.hidden) {this.last=0;return;}
    if(this.last && now-this.last<32) {this.schedule();return;}
    const dt=this.last?Math.min(.1,(now-this.last)/1000):0;this.last=now;
    // Some embedded browsers update the media query without delivering a change event.
    if(this.reduced.matches && this.bursts.length)this.motionChanged();
    this.context.clearRect(0,0,this.canvas.width,this.canvas.height);this.context.imageSmoothingEnabled=false;
    for(const sprite of [...this.loops.values(),...this.bursts]) {
      if(!this.reduced.matches&&!sprite.frozen)sprite.fx.update(dt);
      if(!sprite.passed && sprite.fx.t>=sprite.module.meta.duration/2) {sprite.passed=true;sprite.midpoint?.();}
      clearFrame(sprite.frame);sprite.fx.draw(sprite.frame);composite(sprite.frame,sprite.image.data,null);
      const [w,h]=sprite.module.meta.size;
      this.scratch.width=w;this.scratch.height=h;this.scratchContext.putImageData(sprite.image,0,0);
      const [x,y,rw,rh]=sprite.rect,scale=Math.min(rw*this.canvas.width/w,rh*this.canvas.height/h);
      this.context.drawImage(this.scratch,(x+rw/2)*this.canvas.width-w*scale/2,(y+rh/2)*this.canvas.height-h*scale/2,w*scale,h*scale);
    }
    this.bursts=this.bursts.filter(sprite=>!sprite.fx.done());
    if(!this.reduced.matches || this.bursts.length)this.schedule();
  };
  destroy() { this.destroyed=true;cancelAnimationFrame(this.raf);this.resizeObserver.disconnect();document.removeEventListener('visibilitychange',this.visibility);this.reduced.removeEventListener('change',this.motionChanged);this.clear();this.canvas.remove(); }
}
