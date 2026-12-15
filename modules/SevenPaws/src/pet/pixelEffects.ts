import { createFrame, clearFrame, createFx, composite, type Effect } from '../../vendor/pixelfx/src/core/index.js';
import { effectPalette } from '../effectPalette';
import * as hitSpark from '../../vendor/pixelfx/src/fx/impacts/hit-spark.js';
import * as fireflies from '../../vendor/pixelfx/src/fx/weather/fireflies.js';
import { FxLayer } from './fxLayer';
import { groundSlam } from './effectCatalog';
import { CritterLayer } from './critterLayer';
import { mouseImpactRect,type CritterId,type MouseAnchor } from './critterMotion';

/** Transparent, bounded PixelFX overlay. Positions are normalized within this cat's canvas. */
export class PixelPetEffects {
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scratch = document.createElement('canvas');
  private readonly scratchCtx: CanvasRenderingContext2D;
  private readonly flyFrame = createFrame(320, 180, -160, -170);
  private readonly hitFrame = createFrame(136, 80, -44, -64);
  private readonly flyImage = new ImageData(320, 180);
  private readonly hitImage = new ImageData(136, 80);
  private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private flies?: Effect;
  private hits: { fx: Effect; x: number; y: number }[] = [];
  private impact = '';
  private flyPaletteKey = '';
  private impactPaletteKey = '';
  private hitPalette: string[] = effectPalette('hit_spark');
  private paused = false;
  private disposed = false;
  private raf = 0;
  private last = 0;
  private frameCap = 30;
  private totalHits = 0;
  private readonly critters: CritterLayer;
  private readonly mouseEffects: FxLayer;
  private cursor = '';
  private readonly motionChanged = () => { this.clearHits(); this.last = 0; this.schedule(); };

  constructor(private readonly host: HTMLElement,private readonly mouseAnchor:()=>MouseAnchor) {
    this.critters = new CritterLayer(host,mouseAnchor);
    this.mouseEffects = new FxLayer(host);
    this.canvas.className = 'pet-pixel-effects';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;image-rendering:pixelated';
    this.ctx = this.canvas.getContext('2d')!;
    this.scratchCtx = this.scratch.getContext('2d')!;
    host.append(this.canvas);
    this.reduced.addEventListener('change', this.motionChanged);
    this.resize();
  }

  setEquipment(effect: string | string[] = '', impact = '', palettes?: Record<string, string[]>, counts?:Record<string,number>, cursor='', applications?: Partial<Record<CritterId, string>>) {
    const equipped = Array.isArray(effect) ? effect : [effect];
    this.critters.setEquipment(equipped, counts, applications);
    if(cursor!==this.cursor){this.cursor=cursor;this.mouseEffects.clear();}
    const hasFlies = Array.isArray(effect) ? effect.includes('fireflies') : effect === 'fireflies';
    const flyPalette = effectPalette('fireflies', palettes);
    const flyKey = JSON.stringify(flyPalette);
    if (hasFlies !== !!this.flies || flyKey !== this.flyPaletteKey) {
      this.flyPaletteKey = flyKey;
      this.flies = hasFlies ? createFx(fireflies, { meadow: false, palette: flyPalette }) : undefined;
      this.last = 0;
    }
    this.hitPalette = effectPalette('hit_spark', palettes);
    const hitKey = JSON.stringify(this.hitPalette);
    if (impact !== this.impact || hitKey !== this.impactPaletteKey) { this.impact = impact; this.impactPaletteKey = hitKey; this.clearHits(); }
    this.canvas.dataset.effect = this.flies ? 'fireflies' : '';
    this.canvas.dataset.impact = this.impact;
    this.canvas.dataset.flyPalette = this.flyPaletteKey;
    this.canvas.dataset.hitPalette = this.impactPaletteKey;
    this.schedule();
  }

  resize() {
    this.canvas.width = Math.max(1, Math.min(960, Math.round(this.host.clientWidth)));
    this.canvas.height = Math.max(1, Math.min(640, Math.round(this.host.clientHeight)));
    this.schedule();
  }

  land(x: number, y: number) {
    if (this.paused || this.disposed || document.hidden || this.reduced.matches || this.impact !== 'hit_spark') return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (this.hits.length >= 12) this.hits.shift();
    // height=0 places the flare itself at the actual key/paw contact point.
    this.hits.push({ fx: createFx(hitSpark, { height: 0, seed: ++this.totalHits, palette: this.hitPalette }), x, y });
    this.canvas.dataset.impactCount = String(this.totalHits);
    this.schedule();
  }

  setPaused(paused: boolean) {
    this.critters.setPaused(paused);
    this.mouseEffects.setPaused(paused);
    if(paused)this.mouseEffects.clear();
    if (this.paused === paused) return;
    this.paused = paused; this.clearHits(); this.last = 0;
    if (paused) { cancelAnimationFrame(this.raf); this.raf = 0; }
    this.schedule();
  }

  setNightLamp(active: boolean) { this.critters.setNightLamp(active); }

  clearHits() { this.hits.length = 0; this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height); }
  setFrameCap(cap: number) { this.frameCap = Math.max(10, Math.min(30, cap));this.critters.setFrameCap(cap); }
  mouseDown() {
    if(this.cursor!=='ground_slam'||this.paused||this.disposed||document.hidden)return;
    this.mouseEffects.play(groundSlam,mouseImpactRect(this.mouseAnchor(),this.host.clientWidth/Math.max(1,this.host.clientHeight)));
  }

  private schedule() {
    if (this.disposed || this.paused || document.hidden || this.raf) return;
    if (!this.flies && !this.hits.length) { this.clearHits(); return; }
    this.raf = requestAnimationFrame(this.draw);
  }

  private draw = (now: number) => {
    this.raf = 0;
    if (this.paused || this.disposed || document.hidden) { this.last = 0; return; }
    if (this.last && now - this.last < 1000 / this.frameCap - 1) { this.schedule(); return; }
    const dt = this.last ? Math.min(.05, (now - this.last) / 1000) : 0;
    this.last = now;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.imageSmoothingEnabled = false;
    if (this.flies) {
      if (!this.reduced.matches) this.flies.update(dt);
      clearFrame(this.flyFrame); this.flies.draw(this.flyFrame);
      composite(this.flyFrame, this.flyImage.data, null);
      this.scratch.width = 320; this.scratch.height = 180;
      this.scratchCtx.putImageData(this.flyImage, 0, 0);
      this.ctx.drawImage(this.scratch, 0, 0, this.canvas.width, this.canvas.height);
    }
    const scale = Math.max(.5, Math.min(2, this.canvas.width / 400));
    for (const hit of this.hits) {
      hit.fx.update(dt); clearFrame(this.hitFrame); hit.fx.draw(this.hitFrame);
      composite(this.hitFrame, this.hitImage.data, null);
      this.scratch.width = 136; this.scratch.height = 80;
      this.scratchCtx.putImageData(this.hitImage, 0, 0);
      this.ctx.drawImage(this.scratch, hit.x * this.canvas.width - 44 * scale, hit.y * this.canvas.height - 64 * scale, 136 * scale, 80 * scale);
    }
    this.hits = this.hits.filter(hit => !hit.fx.done());
    if (!this.reduced.matches) this.schedule();
  };

  destroy() {
    this.critters.destroy();this.mouseEffects.destroy();
    this.disposed = true; cancelAnimationFrame(this.raf);
    this.reduced.removeEventListener('change', this.motionChanged);
    this.hits.length = 0; this.flies = undefined; this.canvas.remove();
  }
}
