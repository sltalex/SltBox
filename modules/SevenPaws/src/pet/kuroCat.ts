import { KuroCatEngine3D } from '../../vendor/kurocat/src/catEngine3d';
import { KuroCatEngine } from '../../vendor/kurocat/src/catEngine';
import { catAudio as upstreamAudio } from '../../vendor/kurocat/src/audio';
import { applyPetInteraction } from '../../vendor/kurocat/src/petInteraction';
import type { AppSettings, CustomCat } from '../types';
import type { RefCatApi } from './sevenPaws';
import { keyCodeToVk, resolveAppearance } from './kuroAppearance';
import { invoke } from '@tauri-apps/api/core';
import { beginPointerDrag } from './pointerDrag';
import { normalizePlazaExtras } from '../plazaAppearance';
import { withCachedAccessoryAssets } from '../accessoryAssets';
import { PixelPetEffects } from './pixelEffects';
import { nightLampAnchor } from './critterMotion';
import { actorFrameCap, type PetEmotion } from '../runtimePolicy';
import { PetStroke } from './petStroke';
import type { PetCare } from '../socialBridge';

type Engine = KuroCatEngine | KuroCatEngine3D;
type RenderMode = '2d' | '3d';
type Region = [number, number, number, number];
const CONTEXT_RETRY_INTERVAL_MS = 30_000;

/** Rendering only: Box retains account, input, sound, care and visit ownership. */
export class KuroCat implements RefCatApi {
  private engine!: Engine;
  private canvas!: HTMLCanvasElement;
  private lamp = false;
  private mode: RenderMode = '2d';
  private requestedMode?: RenderMode;
  private lastContextLoss = -Infinity;
  private globalPointer?: { x: number; y: number };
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
  private appearanceRevision = 0;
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
    const plaza = normalizePlazaExtras(cats.find(cat => cat.id === settings.coat)?.plaza);
    const mode = plaza?.sprite2d || (plaza?.customParts2D && !plaza.customParts3D) ? '2d' :
      plaza?.glb3d || plaza?.procedural3d || (plaza?.customParts3D && !plaza.customParts2D) ? '3d' :
      settings.renderMode === '2d' ? '2d' : '3d';
    if (this.requestedMode !== mode) {
      this.requestedMode = mode;
      this.lastContextLoss = -Infinity;
      this.replaceRenderer(mode);
    }
    this.applyRendererSettings();
  }
  private installCanvas(mode: RenderMode) {
    const canvas = document.createElement('canvas');
    canvas.dataset.renderer = `kuro-${mode}`;
    canvas.style.cssText = 'position:relative;z-index:1';
    this.host.prepend(canvas);
    return canvas;
  }
  private replaceRenderer(mode: RenderMode) {
    this.cancelDrag?.();
    this.clear();
    this.canvas?.removeEventListener('webglcontextlost', this.contextLost);
    this.engine?.dispose();
    this.canvas?.remove();
    this.canvas = this.installCanvas(mode);
    this.mode = mode;
    try {
      this.engine = mode === '3d'
        ? new KuroCatEngine3D(this.canvas, {embedded: true})
        : new KuroCatEngine(this.canvas, {embedded: true});
    } catch (error) {
      if (mode === '2d') throw error;
      console.warn('[SevenPaws] Could not initialize 3D rendering. Using 2D.', error);
      this.canvas.remove();
      this.canvas = this.installCanvas('2d');
      this.mode = '2d';
      this.engine = new KuroCatEngine(this.canvas, {embedded: true});
    }
    if (this.mode === '3d') this.canvas.addEventListener('webglcontextlost', this.contextLost);
    else if (this.requestedMode === '3d') this.canvas.dataset.renderer = 'kuro-2d-fallback';
    this.canvas.addEventListener('pointermove', this.pointerMove);
    this.canvas.addEventListener('pointerleave', () => { this.stroke.reset(); this.movePointer(0, 0, false); });
    this.canvas.addEventListener('pointerdown', this.pointerDown);
    if (this.engine instanceof KuroCatEngine3D) this.engine.setKnittingEnabled(false);
    this.engine.start();
    if (this.lamp) this.engine.boxSetNightLamp(nightLampAnchor);
    if (this.globalPointer) this.engine.boxFollowPointer(this.globalPointer.x, this.globalPointer.y);
  }
  private readonly contextLost = (event: Event) => {
    const canvas = event.currentTarget;
    queueMicrotask(() => {
      if (this.disposed || canvas !== this.canvas) return;
      const now = performance.now();
      const retry = now - this.lastContextLoss >= CONTEXT_RETRY_INTERVAL_MS;
      this.lastContextLoss = now;
      console.warn(retry ? '[SevenPaws] WebGL context lost. Rebuilding 3D rendering.'
        : '[SevenPaws] WebGL context lost again. Using 2D.');
      this.replaceRenderer(retry ? '3d' : '2d');
      this.applyRendererSettings();
    });
  };
  private applyRendererSettings() {
    const settings = this.settings;
    const cats = this.cats;
    const {skin, collar, headphones, plushFur} = resolveAppearance(settings.coat, cats);
    const plaza = normalizePlazaExtras(cats.find(cat => cat.id === settings.coat)?.plaza);
    const is3d = this.engine instanceof KuroCatEngine3D;
    const loadout = plaza?.accessories;
    const neckSpec = loadout?.communitySlotAccessories?.neck?.spec;
    const hasNeckwear = Boolean(loadout?.neck || loadout?.customSlotAccessories?.neck?.dataUrl ||
      (neckSpec && (is3d || neckSpec.mode === 'sticker_2d')));
    const visibleCollar = hasNeckwear ? 'none' : collar;
    if (this.engine instanceof KuroCatEngine3D) {
      this.engine.setCatSkin(skin);
      this.engine.setPlushFur(!plaza?.glb3d && !plaza?.procedural3d && !plaza?.customParts3D ? plushFur : null);
      this.engine.setCollar(visibleCollar as 'red');
      this.engine.boxSetMouseStyle(settings.mouseStyle === 'critter');
    }
    else this.engine.setCatAppearance(skin.id, skin);
    this.engine.setNameTag({enabled:visibleCollar !== 'none', collarEnabled:visibleCollar !== 'none', name:skin.name,
      strap:visibleCollar === 'none' ? 'red' : visibleCollar as 'red', withBell:true});
    this.engine.setHeadphones(headphones || plaza?.accessories?.headset === true);
    const engine = this.engine;
    const revision = ++this.appearanceRevision;
    const applyPlaza = (accessories: typeof loadout) => {
      if (engine instanceof KuroCatEngine3D) {
        engine.boxSetPlaza(plaza?.glb3d ? { kind:'glb_3d', id:skin.id, glb3d:plaza.glb3d } :
          plaza?.procedural3d ? { kind:'procedural_3d', id:skin.id, procedural3d:plaza.procedural3d } : undefined,
          accessories ? { ...accessories, headset: headphones || accessories.headset } : undefined);
      } else {
        engine.boxSetPlaza(plaza?.sprite2d, accessories);
      }
    };
    applyPlaza(loadout);
    if (loadout?.communitySlotAccessories) {
      void withCachedAccessoryAssets(loadout).then(cached => {
        if (!this.disposed && revision === this.appearanceRevision && this.engine === engine && cached !== loadout) applyPlaza(cached);
      });
    }
    if (this.engine instanceof KuroCatEngine3D) {
      this.engine.boxSetParts(plaza?.glb3d || plaza?.procedural3d ? undefined : plaza?.customParts3D, skin);
    } else {
      this.engine.boxSetParts(plaza?.sprite2d ? undefined : plaza?.customParts2D, skin);
    }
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
  setNightLamp(active: boolean) {
    if (this.lamp === active) return;
    this.lamp = active;
    this.engine.boxSetNightLamp(active ? nightLampAnchor : undefined);
    this.pixelEffects.setNightLamp(active);
  }
  canFeedFish() {
    return this.enabled && !this.settings.privacyMode && !this.settings.clickThroughLocked && !document.hidden;
  }
  startFishFeeding() {
    if (!this.canFeedFish()) return false;
    this.cancelDrag?.();
    this.clear();
    this.engine.boxEatingFish = true;
    this.engine.startTreatMode();
    if (this.engine.getTreatStatus().active) return true;
    this.engine.boxEatingFish = false;
    return false;
  }
  fishFeedingProgress() {
    if (!this.canFeedFish() || !this.engine.boxEatingFish) return null;
    const status = this.engine.getTreatStatus();
    if (!status.active) return null;
    const [x, y] = this.engine.boxFishProgressAnchor();
    return { progress: 1 - status.amount, x, y };
  }
  stopFishFeeding() {
    if (!this.engine.boxEatingFish) return;
    this.engine.stopTreatMode();
    this.engine.boxEatingFish = false;
  }
  drink() {
    if (!this.enabled || this.settings.privacyMode || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    this.engine.boxSip();
    const cup = document.createElement('span');
    cup.className = 'desktop-sip-cup';
    cup.setAttribute('aria-hidden', 'true');
    cup.textContent = '🥛';
    const [x, y] = this.engine.boxMouth();
    cup.style.left = (Math.min(.94, Math.max(.06, x)) * 100) + '%';
    cup.style.top = (Math.min(.94, Math.max(.06, y)) * 100) + '%';
    this.host.append(cup);
    cup.addEventListener('animationend', () => cup.remove(), { once: true });
    window.setTimeout(() => cup.remove(), 1450);
  }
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
    this.globalPointer = { x, y };
    this.engine.boxFollowPointer(x, y);
  }
  mouseWheel(delta:number) { if(this.enabled)this.engine.onMouseWheel(delta); }
  state() { const mood=this.engine.getStateSummary().mood;return /Zzz|睡|sleep/i.test(mood)?'sleeping':performance.now()<this.petUntil?'petting':'idle'; }
  idleAction() { return this.engine.getStateSummary().activeIdle ?? ''; }
  performSocial(kind:string,elapsed:number,side:number) {
    if(!this.enabled||elapsed>8||this.engine.boxEatingFish)return;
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
  setCare(care: PetCare | null) {
    this.host.dataset.hungry=String(!!care&&care.hunger<=25);
    this.pixelEffects.setEquipment(care?.effects ?? care?.effect, care?.impact, care?.effect_palettes, care?.effect_counts, care?.cursor, care?.effect_applications);
  }
  mouseMoved() {}
  setMouseActive() {}
  nudgeMouse(_dx:number,_dy:number) {}
  setLayout(_layout:string) {}
  setAfterRender(_callback:(()=>void)|null) {}
  captureFrame(_opacity:number):ImageData|null {return null;}
  capturePoseDataUrl() { return this.engine.capturePoseDataUrl(); }
  destroy() {this.disposed=true;this.cancelDrag?.();this.clear();this.observer.disconnect();document.removeEventListener('visibilitychange',this.visibility);this.pixelEffects.destroy();this.canvas.removeEventListener('webglcontextlost',this.contextLost);this.engine.dispose();this.canvas.remove();}
}
