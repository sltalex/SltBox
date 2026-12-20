import { KuroCat } from "./kuroCat";
import { invoke } from "@tauri-apps/api/core";
import type { AppSettings, CatInput, CustomCat, PawSide } from "../types";
import { catAudio } from "../audio";
import { buildCoatPalette, type CoatPalette } from "./catPalette";
import type { VisitPose } from "../visitMotion";
import { onRuntime, onPetAction } from '../runtimeBridge';
import { runtimePaused } from '../runtimePolicy';
import type { PetCare } from '../socialBridge';
import { isFelinePlaza } from '../plazaAppearance';
import type { TeaserWandVisualState } from '../teaserWandTypes';
import type { PartyProp, PartyTouch } from '../partyInteractions';
import type { PartyKeyboardSide } from './partySharedKeyboard';

type Region = [number, number, number, number];

export interface RefCatApi {
  setVisitPose(pose: VisitPose | null): void;
  setVisitView(scale: number): void;
  setInputEnabled(enabled: boolean): void;
  setInput(keys: Set<string>, buttons: Set<string>): void;
  tap(side: "Left" | "Right"): void;
  setOptions(options: Record<string, unknown>): void;
  performSocial(kind: string, elapsed: number, side: number): void;
  setCare(care: PetCare | null): void;
  setCustomCoat(coat: CoatPalette): void;
  mouseMoved(): void;
  mouseWheel(delta: number): void;
  clear(): void;
  state(): string;
  idleAction(): string;
  headSideAt(clientX: number, clientY: number): number;
  hitRegions(): Region[];
  setPointerNdc(x: number, y: number): void;
  setGlobalPointer?(x: number, y: number): void;
  setMouseActive(): void;
  nudgeMouse(dx: number, dy: number): void;
  setLayout(layout: string): void;
  setAfterRender(callback: (() => void) | null): void;
  captureFrame(opacity: number): ImageData | null;
  setTeaserWandVisuals?(visuals: TeaserWandVisualState): void;
  bubblePlacement?(noticesHeight: number): { bottom: number; headroom: number };
  destroy(): void;
}

declare global {
  interface Window {
    createCat?: (
      host: HTMLElement,
      options?: { coat?: string; sleepMinutes?: number; idleActions?: boolean; pixelRatio?: number; win7Capture?: boolean; manualRender?: boolean; onError?: (message: string) => void; onDebug?: (message: string) => void },
    ) => RefCatApi | null;
  }
}

export class SevenPawsPet {
  private readonly api: RefCatApi;
  private readonly host: HTMLElement;
  private readonly onRegions: (regions: Region[]) => void;
  private settings: AppSettings;
  private cats: CustomCat[];
  private layout: AppSettings["keyboardLayout"];
  private keys = new Set<string>();
  private buttons = new Set<string>();
  private purrTimer = 0;
  private smoothX = 0.5;
  private smoothY = 0.5;
  private lastCursorAt = 0;
  private rawX = 0.5;
  private rawY = 0.5;
  private hasRaw = false;
  private regionsKey = "";
  private readonly win7Mode: boolean;
  private frameBusy = false;
  private lastFrameAt = 0;
  private debugCaptureLogged = false;
  private debugErrorLogged = false;
  private visitHidden = false;
  private visitSuspended = false;
  private deskSceneActive = false;
  private visitPose: VisitPose | null = null;
  private runtimeSuspended = false;
  private destroyed = false;
  private unsubscribeRuntime = () => {};
  private unsubscribeActions = () => {};
  private readonly visibilityChanged = () => this.syncEnabled();

  constructor(
    host: HTMLElement,
    settings: AppSettings,
    cats: CustomCat[],
    onRegions: (regions: Region[]) => void,
    win7Mode = false,
    private readonly audioOwner = true,
    localControl = true,
  ) {
    this.win7Mode = win7Mode;
    if (win7Mode && !window.createCat) throw new Error("Reference cat renderer is missing");
    const api = win7Mode ? window.createCat!(host, {
      coat: settings.coat,
      sleepMinutes: settings.sleepMinutes,
      idleActions: settings.idleActions,
      pixelRatio: win7Mode ? Math.max(1, window.devicePixelRatio || 1) : undefined,
      win7Capture: win7Mode,
      manualRender: win7Mode,
      onError: win7Mode ? (message) => this.logDebug(`webgl:${message}`) : undefined,
      onDebug: win7Mode ? (message) => this.logDebug(message) : undefined,
    }) : new KuroCat(host, settings, cats, true);
    if (!api) throw new Error("Reference cat renderer failed to start");
    this.api = api;
    this.host = host;
    this.settings = settings;
    this.cats = cats;
    this.layout = settings.keyboardLayout;
    this.onRegions = onRegions;
    this.unsubscribeRuntime = onRuntime(status => {
      this.runtimeSuspended = runtimePaused(status);
      this.syncEnabled();
    });
    if (localControl) this.unsubscribeActions = onPetAction(emotion => {
      if (!this.runtimeSuspended && !this.visitHidden && !this.visitSuspended && this.api instanceof KuroCat) this.api.performLocal(emotion);
    });
    document.addEventListener('visibilitychange', this.visibilityChanged);

    if (this.audioOwner) catAudio.setEnabled(settings.purrPet || settings.purrSleep);
    this.applyOptions(settings);
    this.api.setLayout(this.layout);
    this.clearInput();
    if (this.win7Mode) this.api.setAfterRender(() => this.presentFrame());

    this.purrTimer = window.setInterval(() => {
      const state = this.api.state();
      const feline = isFelinePlaza(this.cats.find(cat => cat.id === this.settings.coat)?.plaza);
      const target = !feline || document.hidden || this.runtimeSuspended || this.visitHidden || this.visitSuspended || this.visitPose ? 0 : state === "petting" && this.settings.purrPet
        ? 0.85
        : state === "sleeping" && this.settings.purrSleep
          ? 0.4
          : 0;
      if (this.audioOwner) catAudio.setPurrIntensity(target);
      this.syncRegions();
    }, 180);

    this.refreshHitRegions();
  }

  handleInput(ev: CatInput) {
    if (this.runtimeSuspended || document.hidden || this.visitHidden || this.visitSuspended || this.visitPose || this.deskSceneActive) return;
    switch (ev.kind) {
      case "keyDown":
        if (ev.repeat) return;
        this.keys.add(ev.code);
        this.api.setInput(this.keys, this.buttons);
        break;
      case "keyUp":
        this.keys.delete(ev.code);
        this.api.setInput(this.keys, this.buttons);
        break;
      case "mouseDown":
        this.buttons.add(ev.button);
        this.api.setInput(this.keys, this.buttons);
        this.api.setMouseActive();
        break;
      case "mouseUp":
        this.buttons.delete(ev.button);
        this.api.setInput(this.keys, this.buttons);
        break;
      case "mouseWheel":
        if (ev.delta) this.api.mouseWheel(ev.delta);
        break;
      case "mouseMoved": {
        if (this.api.setGlobalPointer) {
          const bounds = this.host.getBoundingClientRect();
          if (bounds.width > 0 && bounds.height > 0) {
            this.api.setGlobalPointer((ev.nx * window.innerWidth - bounds.left) / bounds.width,
              (ev.ny * window.innerHeight - bounds.top) / bounds.height);
          }
          break;
        }
        const now = performance.now();
        const dt = this.lastCursorAt ? Math.min(0.1, (now - this.lastCursorAt) / 1000) : 0.016;
        this.lastCursorAt = now;
        const k = 1 - Math.exp(-dt * 14);
        this.smoothX += (ev.nx - this.smoothX) * k;
        this.smoothY += (ev.ny - this.smoothY) * k;

        const dx = this.smoothX - (this.layout === "104" ? 0.49 : 0.47);
        const dy = this.smoothY - 0.33;
        this.api.setPointerNdc(Math.tanh(dx * 1.1), Math.tanh(dy * 1.1));

        if (this.hasRaw) {
          const rawDx = (ev.nx - this.rawX) * window.innerWidth;
          const rawDy = (ev.ny - this.rawY) * window.innerHeight;
          this.api.nudgeMouse(
            Math.max(-0.16, Math.min(0.16, rawDx * 0.004)),
            Math.max(-0.12, Math.min(0.12, rawDy * 0.004)),
          );
        }
        this.hasRaw = true;
        this.rawX = ev.nx;
        this.rawY = ev.ny;
        this.api.setMouseActive();
        break;
      }
      case "privacyTap":
        this.api.tap(ev.side);
        break;
    }
  }

  setTeaserWandVisuals(visuals: TeaserWandVisualState) {
    this.api.setTeaserWandVisuals?.(visuals);
  }

  playWandWallBonk() {
    if (this.api instanceof KuroCat) this.api.playWandWallBonk();
  }

  setDeskSceneActive(active: boolean) {
    if (active === this.deskSceneActive) return;
    this.deskSceneActive = active;
    this.clearInput();
    if (this.api instanceof KuroCat) this.api.setDeskSceneActive(active);
    this.refreshHitRegions();
  }

  setPartyWandFrame(position: { x: number; y: number }, visuals: TeaserWandVisualState) {
    if (this.api instanceof KuroCat && this.canShowReminder() && !document.hidden) this.api.setPartyWandFrame(position, visuals);
  }

  clearPartyWandFrame() {
    if (this.api instanceof KuroCat) this.api.clearPartyWandFrame();
  }

  performCompanionAction(action: 'wave' | 'cheer') {
    if (!this.deskSceneActive && this.canShowReminder() && this.api instanceof KuroCat) this.api.performCompanionAction(action);
  }

  getDuoEngine() { return this.api instanceof KuroCat ? this.api.getDuoEngine() : null; }

  bubblePlacement(noticesHeight: number) {
    return this.api.bubblePlacement?.(noticesHeight) ?? { bottom: 475, headroom: 84 };
  }

  pickHead(clientX: number, clientY: number): PawSide | null {
    if (this.visitSuspended || this.visitPose) return null;
    const side = this.api.headSideAt(clientX, clientY);
    if (!side) return null;
    return side > 0 ? "R" : "L";
  }

  applySettings(next: AppSettings, cats: CustomCat[]) {
    const prev = this.settings;
    this.settings = next;
    this.cats = cats;
    this.applyOptions(next);

    if (next.keyboardLayout !== prev.keyboardLayout) {
      this.layout = next.keyboardLayout;
      this.api.setLayout(next.keyboardLayout);
      this.clearInput();
      this.refreshHitRegions();
    }
    if (next.leftMouse !== prev.leftMouse) {
      this.refreshHitRegions();
    }
    if (next.leftMouse !== prev.leftMouse || next.privacyMode !== prev.privacyMode) {
      this.clearInput();
    }
    if (this.audioOwner && (next.purrPet !== prev.purrPet || next.purrSleep !== prev.purrSleep)) {
      const wasEnabled = prev.purrPet || prev.purrSleep;
      const nowEnabled = next.purrPet || next.purrSleep;
      if (wasEnabled !== nowEnabled) catAudio.setEnabled(nowEnabled);
      if (!nowEnabled) catAudio.setPurrIntensity(0);
    }
  }

  clearInput() {
    this.keys.clear();
    this.buttons.clear();
    this.hasRaw = false;
    this.lastCursorAt = 0;
    this.smoothX = this.rawX = 0.5;
    this.smoothY = this.rawY = 0.5;
    this.api.clear();
  }

  setVisitHidden(hidden: boolean, suspended = hidden) {
    if (this.visitHidden === hidden && this.visitSuspended === suspended) return;
    this.visitHidden = hidden;
    this.visitSuspended = suspended;
    this.clearInput();
    this.syncEnabled();
    this.applyOptions(this.settings);
    this.host.style.visibility = hidden ? "hidden" : "";
    if (hidden && this.audioOwner) catAudio.setPurrIntensity(0);
    this.syncRegions(true);
  }

  setVisitPose(pose: VisitPose | null) {
    if (!!pose !== !!this.visitPose) this.clearInput();
    this.visitPose = pose;
    this.api.setVisitPose(pose);
  }

  setVisitView(scale: number) { this.api.setVisitView(scale); }
  setActorCount(count: number) { if (this.api instanceof KuroCat) this.api.setActorCount(count); }

  canShowReminder() {
    return !this.runtimeSuspended && !this.visitHidden && !this.visitSuspended;
  }

  setNightLamp(active: boolean) { if (this.api instanceof KuroCat) this.api.setNightLamp(active); }
  canFeedFish() { return this.api instanceof KuroCat && this.canShowReminder() && !this.visitPose && this.api.canFeedFish(); }
  startFishFeeding() { return this.api instanceof KuroCat && this.api.startFishFeeding(); }
  fishFeedingProgress() { return this.api instanceof KuroCat ? this.api.fishFeedingProgress() : null; }
  stopFishFeeding() { if (this.api instanceof KuroCat) this.api.stopFishFeeding(); }
  drink() { if (this.api instanceof KuroCat) this.api.drink(); }

  captureWaterSnapshot() {
    return this.api instanceof KuroCat && !this.visitHidden && !this.visitSuspended ? this.api.capturePoseDataUrl() : '';
  }

  private partyRenderer() {
    return this.api instanceof KuroCat && !this.runtimeSuspended && !this.visitHidden && !this.visitSuspended &&
      !document.hidden ? this.api : null;
  }

  partyCatZone(x: number, y: number) { return this.partyRenderer()?.partyCatZone(x, y) ?? null; }
  playPartyTouch(gesture: PartyTouch, petX?: number) { this.partyRenderer()?.playPartyTouch(gesture, petX); }
  playPartyYarn(direction: -1 | 1) { this.partyRenderer()?.playPartyYarn(direction); }
  fullPartyFrame() { return this.partyRenderer()?.capturePoseDataUrl(false) ?? ''; }

  setPartyProp(prop: PartyProp) {
    if (this.api instanceof KuroCat && this.api.setPartyProp(prop)) this.refreshHitRegions();
  }

  pulsePartyProp() { this.partyRenderer()?.pulsePartyProp(); }

  setPartySharedKeyboard(role: PartyKeyboardSide | null, centerX?: number, owner?: SevenPawsPet) {
    if (this.api instanceof KuroCat && this.api.setPartySharedKeyboard(role, centerX, owner?.partyRenderer() ?? undefined)) {
      this.refreshHitRegions();
    }
  }

  partySharedKey(side: PartyKeyboardSide) { this.partyRenderer()?.partySharedKey(side); }

  private syncEnabled() {
    this.clearInput();
    this.api.setInputEnabled(!this.runtimeSuspended && !document.hidden && !this.visitHidden && !this.visitSuspended);
    if (this.audioOwner) catAudio.setSuspended(this.runtimeSuspended || document.hidden || this.visitHidden || this.visitSuspended);
  }

  performSocial(kind: string, elapsed = 0, side = -1) {
    if (this.runtimeSuspended || document.hidden || this.visitHidden || this.visitSuspended || this.visitPose || this.deskSceneActive) return;
    this.api.performSocial(kind, elapsed, side);
  }

  setCare(care: PetCare | null) {
    this.api.setCare(care);
  }

  private syncRegions(force = false) {
    const regions = this.hitRegions();
    const key = regions.map((r) => r.map((v) => Math.round(v * 200)).join(",")).join("|");
    if (!force && key === this.regionsKey) return;
    this.regionsKey = key;
    this.onRegions(regions);
  }

  hitRegions(): Region[] {
    if (this.visitSuspended || this.visitHidden) return [];
    const rect = this.host.getBoundingClientRect();
    return this.api.hitRegions().map(([x, y, w, h]) => [
      (rect.left + x * rect.width) / window.innerWidth,
      (rect.top + y * rect.height) / window.innerHeight,
      w * rect.width / window.innerWidth,
      h * rect.height / window.innerHeight,
    ]);
  }

  refreshHitRegions() {
    requestAnimationFrame(() => { if (!this.destroyed) this.syncRegions(true); });
  }

  press(code: string) {
    this.handleInput({ kind: "keyDown", code, repeat: false });
  }

  release(code: string) {
    this.handleInput({ kind: "keyUp", code });
  }

  destroy() {
    this.destroyed = true;
    this.unsubscribeRuntime(); this.unsubscribeActions();
    document.removeEventListener('visibilitychange', this.visibilityChanged);
    this.api.setAfterRender(null);
    window.clearInterval(this.purrTimer);
    this.api.destroy();
    if (this.audioOwner) catAudio.setPurrIntensity(0);
  }

  private presentFrame() {
    if (!this.win7Mode || this.frameBusy) return;
    const now = performance.now();
    if (now - this.lastFrameAt < 33) return;
    try {
      const frame = this.api.captureFrame(this.settings.opacity);
      if (!frame) return;
      if (!this.debugCaptureLogged) {
        this.debugCaptureLogged = true;
        this.logDebug(`capture:first size=${frame.width}x${frame.height}`);
      }
      const payload = new Uint8Array(
        frame.data.buffer,
        frame.data.byteOffset,
        frame.data.byteLength,
      );
      this.lastFrameAt = now;
      this.frameBusy = true;
      void invoke("win7_present_frame", payload, {
        headers: { "x-w": String(frame.width), "x-h": String(frame.height) },
      }).catch(() => undefined).finally(() => {
        this.frameBusy = false;
      });
    } catch (error) {
      this.frameBusy = false;
      if (!this.debugErrorLogged) {
        this.debugErrorLogged = true;
        this.logDebug(`capture:error ${String(error)}`);
      }
    }
  }

  private logDebug(message: string) {
    if (!this.win7Mode) return;
    void invoke("win7_debug_log", { message }).catch(() => undefined);
  }

  private applyOptions(settings: AppSettings) {
    this.host.style.opacity = String(settings.opacity);
    const options: Record<string, unknown> = {
      showKeyboard: !this.visitSuspended,
      showMouse: !this.visitSuspended,
      followKeys: true,
      leftMouse: settings.leftMouse,
      sleepMinutes: settings.sleepMinutes,
      idleActions: settings.idleActions,
      showKeyLabels: settings.showKeyLabels,
    };
    if (this.api instanceof KuroCat) { this.api.configure(settings, this.cats); return; }
    const activeCat = this.cats.find((c) => c.id === settings.coat);
    if (!activeCat) options.coat = settings.coat;
    this.api.setOptions(options);
    if (activeCat) this.api.setCustomCoat(buildCoatPalette(activeCat));
  }
}
