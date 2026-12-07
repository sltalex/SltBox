import { KuroCatEngine3D } from '../../vendor/kurocat/src/catEngine3d';
import { KuroCatEngine } from '../../vendor/kurocat/src/catEngine';
import { catAudio as upstreamAudio } from '../../vendor/kurocat/src/audio';
import { applyPetInteraction } from '../../vendor/kurocat/src/petInteraction';
import type { AppSettings, CustomCat } from '../types';
import type { RefCatApi } from './sevenPaws';
import { keyCodeToVk, resolveAppearance } from './kuroAppearance';
import { invoke } from '@tauri-apps/api/core';
import { beginPointerDrag } from './pointerDrag';
import { PixelPetEffects } from './pixelEffects';
import { actorFrameCap, type PetEmotion } from '../runtimePolicy';
import { PetStroke } from './petStroke';

type Engine = KuroCatEngine | KuroCatEngine3D;
type Region = [number, number, number, number];

/** Rendering only: Box retains account, input, sound, care and visit ownership. */
export class KuroCat implements RefCatApi {
  private engine!: Engine;
  private canvas!: HTMLCanvasElement;
  private mode = '';
  private enabled = true;
  private disposed = false;
  private held = new Set<number>();
  private buttons = new Set<string>();
  private regions: Region[] = [];
  private regionsAt = 0;
  private petUntil = 0;
  private readonly stroke = new PetStroke();
  private actors = 1;
  private readonly timers = new Set<number>();
  private later(run: () => void, delay: number) {
    const timer = window.setTimeout(() => { this.timers.delete(timer); if (!this.disposed && this.enabled && !document.hidden) run(); }, delay);
    this.timers.add(timer);
  }
  private cancelDrag?: () => void;
  private observer: ResizeObserver;
  private readonly pixelEffects: PixelPetEffects;
  private readonly visibility = () => {
    if (!this.enabled || document.hidden) this.clear();
    this.engine.setDisplaySleeping(!this.enabled || document.hidden);
    this.pixelEffects.setPaused(!this.enabled || document.hidden);
  };
  constructor(private host: HTMLElement, private settings: AppSettings, private cats: CustomCat[], private readonly draggable = false) {
    upstreamAudio.setMuted(true);
    this.pixelEffects = new PixelPetEffects(host,()=>this.engine?.boxMouseEffectAnchor() ?? {x:settings.leftMouse?.18:.82,y:.8,width:.06});
    this.configure(settings, cats);
    this.observer = new ResizeObserver(() => { this.engine.resize(); this.pixelEffects.resize(); this.regionsAt = 0; });
    this.observer.observe(host);
    document.addEventListener('visibilitychange', this.visibility);
  }
  configure(settings: AppSettings, cats: CustomCat[]) {
    if (this.settings.keyboardLayout !== settings.keyboardLayout) this.clear();
    this.settings = settings; this.cats = cats;
    const mode = settings.renderMode === '2d' ? '2d' : '3d';
    if (this.mode !== mode) {
      this.cancelDrag?.();
      this.clear(); this.engine?.dispose(); this.canvas?.remove();
      this.canvas = document.createElement('canvas'); this.canvas.dataset.renderer = `kuro-${mode}`;this.canvas.style.cssText='position:relative;z-index:1';
      this.host.insertBefore(this.canvas, this.host.firstChild); this.mode = mode;
      try { this.engine = mode === '3d' ? new KuroCatEngine3D(this.canvas, {embedded:true}) : new KuroCatEngine(this.canvas, {embedded:true}); }
      catch (error) {
        if (mode === '2d') throw error;
        this.canvas.remove(); this.canvas = document.createElement('canvas'); this.host.insertBefore(this.canvas, this.host.firstChild);
        this.canvas.dataset.renderer = 'kuro-2d-fallback';this.canvas.style.cssText='position:relative;z-index:1'; this.mode = '2d';
        this.engine = new KuroCatEngine(this.canvas, {embedded:true});
      }
      this.canvas.addEventListener('pointermove', this.pointerMove);
      this.canvas.addEventListener('pointerleave', () => { this.stroke.reset(); this.movePointer(0, 0, false); });
      this.canvas.addEventListener('pointerdown', this.pointerDown);
      this.engine.start();
    }
    const {skin, collar, headphones} = resolveAppearance(settings.coat, cats);
    if (this.engine instanceof KuroCatEngine3D) { this.engine.setCatSkin(skin); this.engine.setCollar(collar as 'red'); }
    else this.engine.setCatAppearance(skin.id, skin);
    this.engine.setNameTag({enabled:collar !== 'none', collarEnabled:collar !== 'none', name:skin.name,
      strap:collar === 'none' ? 'red' : collar as 'red', withBell:true});
    this.engine.setHeadphones(headphones);
    this.engine.boxLeftMouse = settings.leftMouse;
    this.engine.boxKeyLanding = (x, y) => this.pixelEffects.land(x, y);
    this.engine.setKeyboardConfig(settings.keyboardLayout === '104' ? '108' : settings.keyboardLayout, 'cat', true);
    if (this.engine instanceof KuroCatEngine3D) this.engine.boxApplyDesktopLayout();
    this.engine.showKeyBubbles = settings.showKeyLabels;
    this.engine.boxSleepSeconds = settings.sleepMinutes * 60;
    this.engine.boxIdleActions = settings.idleActions;
    // Box's privacy mode supplies anonymous paw taps; never interpret those as original key codes.
    this.engine.setPrivacyMode(settings.privacyMode);
    this.setActorCount(this.actors);
    this.visibility(); this.regionsAt = 0;
  }
  private movePointer(x:number,y:number,inside:boolean) {
    if(this.engine instanceof KuroCatEngine3D)this.engine.onPointerMove(x,y,inside,inside);
    else { const r=this.canvas.getBoundingClientRect();this.engine.onWindowCursor((x-r.left)/Math.max(1,r.width),(y-r.top)/Math.max(1,r.height),inside&&!!this.engine.hitTestCatZoneAtClientPoint(x,y)); }
  }
  private pointerMove = (e: PointerEvent) => {
    if (!this.enabled) return;
    this.movePointer(e.clientX, e.clientY, true);
    const zone = this.engine.hitTestCatZoneAtClientPoint(e.clientX,e.clientY);
    if (this.stroke.move(e.clientX, e.clientY, zone, performance.now(), e.buttons)) {
      applyPetInteraction(this.engine, this.mode === '3d', { kind: 'pet', zone: zone === 'chin' ? 'chin' : 'head' });
      this.petUntil = performance.now() + 600;
    }
  };
  private pointerDown = (e: PointerEvent) => {
    if (!this.enabled || e.button !== 0) return;
    const key = this.engine.hitTestKeyAtClientPoint(e.clientX,e.clientY);
    // Interactive canvas targets must not bubble into the native window drag handler.
    if (key || this.engine.hitTestCatZoneAtClientPoint(e.clientX,e.clientY) || this.engine.boxHitMouse(e.clientX,e.clientY)) e.stopPropagation();
    if (key) { const vk=key.vkCodes[0]; this.engine.onKeyDown(vk,false,true); this.later(()=>this.engine.onKeyUp(vk),140); }
    else {
      const zone=this.engine.hitTestCatZoneAtClientPoint(e.clientX,e.clientY);
      const tap=()=>{ if(zone && !this.disposed)applyPetInteraction(this.engine,this.mode==='3d',{kind:'tap',zone}); };
      if(this.draggable && (zone || this.engine.boxHitMouse(e.clientX,e.clientY))) {
        e.preventDefault(); this.cancelDrag?.();
        this.cancelDrag=beginPointerDrag(e,this.canvas,{
          start:()=>invoke('set_dragging',{dragging:true}),
          move:(dx,dy)=>invoke('move_pet_window',{dx,dy}),
          end:()=>invoke('set_dragging',{dragging:false}),
        },tap);
      } else tap();
    }
  };
  setInput(keys: Set<string>, buttons: Set<string>) {
    if (!this.enabled || document.hidden) return;
    const next = new Set([...keys].map(keyCodeToVk).filter((n):n is number=>n !== undefined));
    for(const vk of this.held) if(!next.has(vk))this.engine.onKeyUp(vk);
    for(const vk of next)if(!this.held.has(vk))this.engine.onKeyDown(vk,false);
    this.held=next;
    for(const button of this.buttons)if(!buttons.has(button))this.engine.onMouseUp(button.toLowerCase());
    for(const button of buttons)if(!this.buttons.has(button)){this.engine.onMouseDown(button.toLowerCase());this.pixelEffects.mouseDown();}
    this.buttons=new Set(buttons);
  }
  tap(side: 'Left' | 'Right') { if(this.enabled && !document.hidden) { this.engine.onPrivacyTyping(); const vk=side==='Left'?70:74; this.engine.onKeyDown(vk,false); this.later(()=>this.engine.onKeyUp(vk),100); } }
  clear() { this.timers.forEach(clearTimeout); this.timers.clear(); this.stroke.reset(); this.petUntil = 0; if(!this.engine)return; for(const vk of this.held)this.engine.onKeyUp(vk);for(const b of this.buttons)this.engine.onMouseUp(b.toLowerCase());this.held.clear();this.buttons.clear();this.engine.stopTreatMode();this.engine.boxClearKeyboard(); if(this.engine instanceof KuroCatEngine3D)this.engine.boxStopSocial(); }
  performLocal(emotion: PetEmotion) {
    if (!this.enabled || document.hidden) return;
    applyPetInteraction(this.engine, this.mode === '3d', emotion === 'callName' ? {kind:'callName'} : {kind:'emotion', emotion});
    if (emotion === 'chin' || emotion === 'happy') this.petUntil = performance.now() + 1600;
  }
  setActorCount(actors: number) {
    this.actors = actors;
    const cap = actorFrameCap(this.settings.frameRate, actors);
    this.engine.setFpsCap(60);
    this.engine.boxFrameCap = cap;
    this.pixelEffects.setFrameCap(Math.min(30, cap));
  }
  setInputEnabled(enabled: boolean) { if(!enabled)this.cancelDrag?.();this.clear();this.enabled=enabled;this.visibility(); }
  headSideAt(x: number,y: number) { return this.enabled && this.engine.hitTestCatZoneAtClientPoint(x,y) ? (x<this.canvas.getBoundingClientRect().left+this.canvas.clientWidth/2?-1:1) : 0; }
  hitRegions(): Region[] {
    // Frozen pets retain their right-click target so the user can resume from settings.
    if(!this.enabled)return this.regions;
    if(performance.now()-this.regionsAt<900 && this.regions.length)return this.regions;
    this.regionsAt=performance.now(); this.regions=[];
    const r=this.canvas.getBoundingClientRect(), cols=24, rows=18;
    for(let y=0;y<rows;y++) {
      let begin=-1;
      for(let x=0;x<=cols;x++) {
        const px=r.left+(x+.5)*r.width/cols,py=r.top+(y+.5)*r.height/rows;
        const hit=x<cols && (!!this.engine.hitTestCatZoneAtClientPoint(px,py)||!!this.engine.hitTestKeyAtClientPoint(px,py)||this.engine.boxHitMouse(px,py));
        if(hit && begin<0)begin=x;
        if(!hit && begin>=0){this.regions.push([Math.max(0,(begin-.5)/cols),Math.max(0,(y-.5)/rows),Math.min(1,(x-begin+1)/cols),1.5/rows]);begin=-1;}
      }
    }
    return this.regions;
  }
  setPointerNdc(x:number,y:number) { this.engine.onGlobalMouseMove((x+1)/2,(y+1)/2); }
  setGlobalPointer(x:number,y:number) {
    if (!this.enabled || document.hidden || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.engine.boxFollowPointer(x, y);
  }
  mouseWheel(delta:number) { if(this.enabled)this.engine.onMouseWheel(delta); }
  state() { const mood=this.engine.getStateSummary().mood;return /Zzz|睡|sleep/i.test(mood)?'sleeping':performance.now()<this.petUntil?'petting':'idle'; }
  idleAction() { return this.engine.getStateSummary().activeIdle ?? ''; }
  performSocial(kind:string,elapsed:number,side:number) {
    if(!this.enabled||elapsed>8)return;
    if(kind==='wave'||kind==='highfive') {
      if (elapsed < 2.6) this.engine.boxPlaySocial(kind, elapsed, side);
      return;
    }
    if(kind==='play' && this.engine instanceof KuroCatEngine3D) {
      this.engine.stopTreatMode();
      this.engine.boxPlaySocial('play', Math.min(elapsed, 1.2), side);
      return;
    }
    if(kind==='feed') { this.engine.startTreatMode();this.engine.setTreatAutoDemo(true);this.later(()=>this.engine.stopTreatMode(),4500); }
    else applyPetInteraction(this.engine,this.mode==='3d',{kind:'emotion',emotion:kind==='play'?'curious':'happy'});
  }
  setVisitPose(_pose:unknown) {} // The current visit scene uses seated keyboard actors.
  setVisitView(_scale:number) {}
  setOptions(_options:Record<string,unknown>) {}
  setCustomCoat(_coat:unknown) {}
  setCare(care:{hunger:number;mood:number;effect?:string;effects?:string[];effect_palettes?:Record<string,string[]>;impact?:string;cursor?:string;effect_counts?:Record<string,number>}|null) {
    this.host.dataset.hungry=String(!!care&&care.hunger<=25);
    this.pixelEffects.setEquipment(care?.effects ?? care?.effect, care?.impact, care?.effect_palettes,care?.effect_counts,care?.cursor);
  }
  mouseMoved() {}
  setMouseActive() {}
  nudgeMouse(_dx:number,_dy:number) {}
  setLayout(_layout:string) {}
  setAfterRender(_callback:(()=>void)|null) {}
  captureFrame(_opacity:number):ImageData|null {return null;}
  destroy() {this.disposed=true;this.cancelDrag?.();this.clear();this.observer.disconnect();document.removeEventListener('visibilitychange',this.visibility);this.pixelEffects.destroy();this.engine.dispose();this.canvas.remove();}
}
