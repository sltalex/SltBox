import { KuroCatEngine3D, type DuoChoreoPose } from '../../vendor/kurocat/src/catEngine3d';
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
import type { TeaserWandVisualState } from '../teaserWandTypes';
import type { Vec2 } from '../pounceTrajectories';
import { desktopBubblePlacement } from '../desktopNotices';
import type { PartyProp, PartyTouch } from '../partyInteractions';
import { PartyPropMotion, paintPartyProp } from './partyPropMotion';
import { PartyProps3D } from './partyProps3d';
import { PartySharedKeyboard, type PartyKeyboardSide } from './partySharedKeyboard';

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
  private teaserWandActive = false;
  private deskSceneActive = false;
  private partyProp: PartyProp = 'none';
  private partyProps3d?: PartyProps3D;
  private readonly partyPropMotion = new PartyPropMotion();
  private propAnimation = 0;
  private partyPawTimer = 0;
  private sharedRole: PartyKeyboardSide | null = null;
  private sharedOwner?: KuroCat;
  private sharedKeyboard?: PartySharedKeyboard;
  private sharedCenterX = 0;
  private wandPose?: TeaserWandVisualState;
  private peekEdge: 'none' | 'left' | 'right' = 'none';
  private draggedFromEdge = false;
  private bubbleAppearance?: Omit<Parameters<typeof desktopBubblePlacement>[0], 'stageHeight' | 'noticesHeight'>;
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
    this.syncPartyProp();
    this.syncSharedKeyboard();
  };
  constructor(private host: HTMLElement, private settings: AppSettings, private cats: CustomCat[], private readonly draggable = false) {
    upstreamAudio.setMuted(true);
    this.pixelEffects = new PixelPetEffects(host,()=>this.engine?.boxMouseEffectAnchor() ?? {x:settings.leftMouse?.18:.82,y:.8,width:.06});
    this.configure(settings, cats);
    this.observer = new ResizeObserver(() => {
      this.engine.resize(); this.pixelEffects.resize(); this.regionsAt = 0;
      this.syncSharedKeyboard();
    });
    this.observer.observe(host);
    document.addEventListener('visibilitychange', this.visibility);
  }
  configure(settings: AppSettings, cats: CustomCat[]) {
    if (this.settings.keyboardLayout !== settings.keyboardLayout) {
      this.clear();
      this.removeSharedKeyboard();
    }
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
    this.stopPartyProp();
    this.partyProps3d?.dispose();
    this.partyProps3d = undefined;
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
    this.engine.setCompanionHabits({ chinAnticipate: this.draggable, tailGuard: this.draggable });
    this.engine.setPeekEdge(this.peekEdge);
    this.updateDeskVisibility();
    if (this.lamp) this.engine.boxSetNightLamp(nightLampAnchor);
    if (this.globalPointer && !this.deskSceneActive) this.engine.boxFollowPointer(this.globalPointer.x, this.globalPointer.y);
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
    const headTop = loadout?.headTop;
    const importedHeadwear = loadout?.communitySlotAccessories?.headTop || loadout?.customSlotAccessories?.headTop;
    this.bubbleAppearance = {
      renderMode: this.mode,
      keyboardLayout: settings.keyboardLayout === '104' ? '108' : settings.keyboardLayout,
      breed: skin.id,
      headphonesOn: headphones || loadout?.headset === true,
      plaza3d: Boolean(plaza?.glb3d || plaza?.procedural3d || plaza?.customParts3D),
      plazaSprite2d: Boolean(plaza?.sprite2d || plaza?.customParts2D),
      headwear: importedHeadwear || /halo|chef|witch/i.test(headTop ?? '') ? 'tall' : headTop ? 'hat' : 'none',
    };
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
    this.updateDeskVisibility();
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
    if (!this.enabled || this.deskSceneActive) return;
    this.movePointer(e.clientX, e.clientY, true);
    const zone = this.engine.hitTestCatZoneAtClientPoint(e.clientX,e.clientY);
    if (this.stroke.move(e.clientX, e.clientY, zone, performance.now(), e.buttons)) {
      applyPetInteraction(this.engine, this.mode === '3d', { kind: 'pet', zone: zone === 'chin' ? 'chin' : 'head' });
      this.petUntil = performance.now() + 600;
    }
  };
  private pointerDown = (e: PointerEvent) => {
    if (!this.enabled || this.deskSceneActive || e.button !== 0) return;
    const key = this.deskHidden() ? null : this.engine.hitTestKeyAtClientPoint(e.clientX,e.clientY);
    const mouse = !this.deskHidden() && this.engine.boxHitMouse(e.clientX,e.clientY);
    // Interactive canvas targets must not bubble into the native window drag handler.
    if (key || this.engine.hitTestCatZoneAtClientPoint(e.clientX,e.clientY) || mouse) e.stopPropagation();
    if (key) { const vk=key.vkCodes[0]; this.engine.onKeyDown(vk,false,true); this.later(()=>this.engine.onKeyUp(vk),140); }
    else {
      const zone=this.engine.hitTestCatZoneAtClientPoint(e.clientX,e.clientY);
      const tap=()=>{ if(zone && !this.disposed)applyPetInteraction(this.engine,this.mode==='3d',{kind:'tap',zone}); };
      if(this.draggable && (zone || mouse)) {
        e.preventDefault(); this.cancelDrag?.();
        this.cancelDrag=beginPointerDrag(e,this.canvas,{
          start:()=>{
            this.draggedFromEdge = this.peekEdge !== 'none';
            this.setPeekEdge('none');
            this.engine.setDragging(true);
            return invoke('set_dragging',{dragging:true});
          },
          move:(dx,dy)=>invoke('move_pet_window',{dx,dy}),
          velocity:(vx,vy)=>this.engine.updateDragVelocity(vx,vy),
          end:async released=>{
            this.engine.setDragging(false);
            await invoke('set_dragging',{dragging:false});
            if (!released || this.disposed || this.draggedFromEdge || this.teaserWandActive || !this.enabled || this.settings.privacyMode) return;
            const edge = await invoke<'none' | 'left' | 'right'>('snap_pet_peek_edge');
            if (!this.disposed && this.enabled && !this.teaserWandActive && !this.settings.privacyMode) this.setPeekEdge(edge);
          },
        },tap);
      } else tap();
    }
  };
  setPeekEdge(edge: 'none' | 'left' | 'right') {
    if (this.peekEdge === edge) return;
    this.peekEdge = edge;
    if (this.bubbleAppearance) this.bubbleAppearance.peekEdge = edge;
    this.engine.setPeekEdge(edge);
    this.regionsAt = 0;
  }
  performCompanionAction(action: 'wave' | 'cheer') {
    if (!this.enabled || document.hidden || this.settings.privacyMode || this.peekEdge !== 'none' ||
        this.teaserWandActive || this.engine.boxEatingFish) return;
    if (action === 'wave') this.engine.triggerWaveDemo();
    else this.engine.triggerCheerDemo();
  }
  getDuoEngine() { return this.engine; }
  private deskHidden() { return this.deskSceneActive || this.partyProp !== 'none' || this.sharedRole !== null; }
  private updateDeskVisibility() {
    this.engine.setDeskPeripheralsHidden(this.deskHidden());
    this.engine.showKeyBubbles = this.settings.showKeyLabels && !this.deskHidden();
    this.regionsAt = 0;
  }
  setDeskSceneActive(active: boolean) {
    if (active === this.deskSceneActive) return;
    this.deskSceneActive = active;
    this.cancelDrag?.();
    this.globalPointer = undefined;
    this.movePointer(0, 0, false);
    this.updateDeskVisibility();
    this.syncPartyProp();
    this.syncSharedKeyboard();
  }
  setInput(keys: Set<string>, buttons: Set<string>) {
    if (!this.enabled || document.hidden || this.teaserWandActive) return;
    const next = new Set([...keys].map(keyCodeToVk).filter((n):n is number=>n !== undefined));
    for(const vk of this.held) if(!next.has(vk))this.engine.onKeyUp(vk);
    for(const vk of next)if(!this.held.has(vk))this.engine.onKeyDown(vk,false);
    this.held=next;
    for(const button of this.buttons)if(!buttons.has(button))this.engine.onMouseUp(button.toLowerCase());
    for(const button of buttons)if(!this.buttons.has(button)){this.engine.onMouseDown(button.toLowerCase());this.pixelEffects.mouseDown();}
    this.buttons=new Set(buttons);
  }
  tap(side: 'Left' | 'Right') { if(this.enabled && !document.hidden) { this.engine.onPrivacyTyping(); const vk=side==='Left'?70:74; this.engine.onKeyDown(vk,false); this.later(()=>this.engine.onKeyUp(vk),100); } }
  clear() {
    this.timers.forEach(clearTimeout); this.timers.clear(); this.stroke.reset(); this.petUntil = 0;
    if (!this.engine) return;
    this.stopPartyPawPose();
    this.clearPartyWandFrame();
    for (const vk of this.held) this.engine.onKeyUp(vk);
    for (const button of this.buttons) this.engine.onMouseUp(button.toLowerCase());
    this.held.clear(); this.buttons.clear();
    this.engine.stopTreatMode(); this.engine.boxClearKeyboard();
    if (this.engine instanceof KuroCatEngine3D) this.engine.boxStopSocial();
  }
  setNightLamp(active: boolean) {
    if (this.lamp === active) return;
    this.lamp = active;
    this.engine.boxSetNightLamp(active ? nightLampAnchor : undefined);
    this.pixelEffects.setNightLamp(active);
  }
  canFeedFish() {
    return this.enabled && !this.deskHidden() && !this.settings.privacyMode && !this.settings.clickThroughLocked && !document.hidden;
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
  setTeaserWandVisuals(visuals: TeaserWandVisualState) {
    if (visuals.active && !this.teaserWandActive) {
      this.cancelDrag?.();
      this.clear();
      this.setPeekEdge('none');
    }
    this.teaserWandActive = visuals.active;
    this.engine.setTeaserWandVisuals(visuals);
  }
  playWandWallBonk() { this.engine.triggerBoopDemo(); }
  clearPartyWandFrame() {
    if (!this.wandPose) return;
    this.host.style.translate = '';
    this.setTeaserWandVisuals({ ...this.wandPose, active: false });
    this.wandPose = undefined;
    this.regionsAt = 0;
  }
  setPartyWandFrame(position: Vec2, visuals: TeaserWandVisualState) {
    if (!this.deskSceneActive || !this.enabled || this.disposed || this.settings.privacyMode || document.hidden) return;
    this.setTeaserWandVisuals(visuals);
    this.wandPose = visuals;
    this.host.style.translate = `${position.x}px ${position.y}px`;
  }
  bubblePlacement(noticesHeight: number) {
    if (!this.bubbleAppearance) return { bottom: 0, headroom: 84 };
    return desktopBubblePlacement({
      ...this.bubbleAppearance,
      stageHeight: Math.max(1, this.host.clientHeight),
      noticesHeight,
    });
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
        const hit=x<cols && (!!this.engine.hitTestCatZoneAtClientPoint(px,py) || !this.deskHidden() &&
          (!!this.engine.hitTestKeyAtClientPoint(px,py) || this.engine.boxHitMouse(px,py)));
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
  partyCatZone(x: number, y: number) {
    return this.enabled && !document.hidden ? this.engine.hitTestCatZoneAtClientPoint(x, y) : null;
  }
  playPartyTouch(gesture: PartyTouch, petX = 0) {
    if (!this.enabled || document.hidden || this.settings.privacyMode) return;
    if (gesture === 'head' || gesture === 'chin') {
      this.engine.applyRemotePet(gesture, petX);
      this.petUntil = performance.now() + 600;
    } else {
      this.engine.applyRemoteTap(gesture === 'pat' ? 'body' : gesture);
    }
  }
  playPartyYarn(direction: -1 | 1) {
    if (!this.enabled || document.hidden || this.settings.privacyMode) return;
    this.engine.kickDuoImpulse(.20, .13, direction * .16, direction * .20);
    const target = { x: direction * .67, y: .64, z: 1.04 };
    this.playPartyPawPose(direction < 0 ? { leftPawWorld: target } : { rightPawWorld: target }, 260);
  }
  private stopPartyPawPose() {
    if (!this.partyPawTimer) return;
    clearTimeout(this.partyPawTimer);
    this.partyPawTimer = 0;
    this.engine.setDuoChoreoPose(null);
  }
  private playPartyPawPose(pose: Omit<DuoChoreoPose, 'active'>, duration: number) {
    this.stopPartyPawPose();
    this.engine.setDuoChoreoPose({ ...pose, active: true });
    this.partyPawTimer = window.setTimeout(() => this.stopPartyPawPose(), duration);
  }
  setPartyProp(prop: PartyProp) {
    if (this.partyProp === prop) return false;
    this.partyProp = prop;
    this.partyPropMotion.reset();
    this.updateDeskVisibility();
    this.syncPartyProp();
    return true;
  }
  pulsePartyProp() {
    if (this.propAnimation) this.partyPropMotion.pulse();
  }
  private stopPartyProp() {
    if (!this.propAnimation) return;
    cancelAnimationFrame(this.propAnimation);
    this.propAnimation = 0;
    this.partyProps3d?.update('none', 0, 0, false);
    if (this.engine instanceof KuroCatEngine) this.engine.boxPartyPropPaint = undefined;
    if (!this.partyPawTimer) this.engine.setDuoChoreoPose(null);
  }
  private partyDecorationsEnabled() {
    return this.enabled && !this.disposed && !document.hidden && !this.settings.privacyMode &&
      !this.settings.clickThroughLocked && !this.deskSceneActive;
  }
  private syncPartyProp() {
    if (this.partyProp === 'none' || this.sharedRole || !this.partyDecorationsEnabled()) {
      this.stopPartyProp();
      return;
    }
    if (this.propAnimation) return;
    const engine = this.engine;
    if (engine instanceof KuroCatEngine3D) this.partyProps3d ??= new PartyProps3D(engine);
    let previous = performance.now() - 34;
    let current = this.partyPropMotion.sample(this.partyProp, 0, previous);
    if (engine instanceof KuroCatEngine) {
      engine.boxPartyPropPaint = (ctx, x, y) => {
        if (this.partyProp !== 'none') paintPartyProp(ctx, x, y, this.partyProp, current);
      };
    }
    const frame = (now: number) => {
      this.propAnimation = requestAnimationFrame(frame);
      // Match the actor's effective render cadence as the party gets larger.
      if (now - previous < 1000 / Math.min(30, engine.boxFrameCap) - 1) return;
      if (this.partyProp === 'none') return;
      current = this.partyPropMotion.sample(this.partyProp, Math.min(.10, (now - previous) / 1000), now);
      previous = now;
      this.partyProps3d?.update(this.partyProp, current.phase, current.flipAngle, current.busy);
      if (!this.partyPawTimer) engine.setDuoChoreoPose(current.pose);
    };
    this.propAnimation = requestAnimationFrame(frame);
  }
  setPartySharedKeyboard(role: PartyKeyboardSide | null, centerX?: number, owner?: KuroCat) {
    if (centerX !== undefined) this.sharedCenterX = centerX;
    const changed = this.sharedRole !== role || this.sharedOwner !== owner;
    if (changed) {
      this.stopPartyPawPose();
      this.sharedRole = role;
      this.sharedOwner = role === 'right' ? owner : undefined;
      this.updateDeskVisibility();
      this.syncPartyProp();
    }
    this.syncSharedKeyboard();
    return changed;
  }
  private removeSharedKeyboard() {
    this.sharedKeyboard?.destroy();
    this.sharedKeyboard = undefined;
  }
  private syncSharedKeyboard() {
    const stage = this.sharedRole === 'left' && this.partyDecorationsEnabled() && this.host.closest<HTMLElement>('.visit-party-guests');
    if (!stage) { this.removeSharedKeyboard(); return; }
    this.sharedKeyboard ??= new PartySharedKeyboard(stage, this.settings.keyboardLayout === '104' ? '108' : this.settings.keyboardLayout);
    const bounds = this.engine.getKeyboardClientBounds();
    this.sharedKeyboard.place(this.sharedCenterX, bounds);
  }
  partySharedKey(side: PartyKeyboardSide) {
    if (this.sharedRole !== side || !this.partyDecorationsEnabled()) return;
    const keyboard = side === 'left' ? this.sharedKeyboard : this.sharedOwner?.sharedKeyboard;
    const key = keyboard?.press(side);
    if (!key) return;
    const target = this.engine.boxPartyPawTarget(key.x, key.y);
    if (target) this.playPartyPawPose(side === 'left' ? { rightPawWorld: target } : { leftPawWorld: target }, 135);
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
  capturePoseDataUrl(crop = true) { return this.engine.capturePoseDataUrl(crop); }
  destroy() {
    this.disposed = true;
    this.cancelDrag?.(); this.clear(); this.stopPartyProp(); this.partyProps3d?.dispose(); this.removeSharedKeyboard();
    this.observer.disconnect(); document.removeEventListener('visibilitychange', this.visibility);
    this.pixelEffects.destroy(); this.canvas.removeEventListener('webglcontextlost', this.contextLost);
    this.engine.dispose(); this.canvas.remove();
  }
}
