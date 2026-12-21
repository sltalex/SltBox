import "./visit.css";
import { SevenPawsPet } from "./pet/sevenPaws";
import { replayVisitActivity, type ActivityPlayback } from "./visitActivity";
import type { AppSettings, CatInput, CustomCat } from "./types";
import type { PetProfile, SocialState } from "./socialBridge";
import { PetAdornments } from "./petAdornments";
import { FxLayer } from './pet/fxLayer';
import { transitionEffects } from './pet/effectCatalog';
import { onRuntime } from './runtimeBridge';
import { runtimePaused } from './runtimePolicy';
import { partyGuestLayout } from './visitMotion';
import { partyDuoPlan, playPartyDuo } from './partyChoreography';
import { createPartyWand, type PartyWandFrame } from './partyWand';
import { planPartyAttempt, preparePartyWandPounce } from './partyWandMotion';
import { PetStroke } from './pet/petStroke';
import { PartyMenu } from './partyMenu';
import { PartyYarnBall } from './partyYarn';
import type { PartyInteractionCommand, PartyInteractions, PartyPair, PartyTouch, PartyTouchEvent } from './partyInteractions';

type Region = [number, number, number, number];
type PartyFormation = PartyPair & { kind: 'beside' | 'cotype' };
type Hit = { actor: Actor; gesture: PartyTouch; petX: number };

function elementRegion(element: HTMLElement): Region[] {
  if (element.hidden || !element.isConnected) return [];
  const { left, top, width, height } = element.getBoundingClientRect();
  return width && height ? [[left / innerWidth, top / innerHeight, width / innerWidth, height / innerHeight]] : [];
}

interface Actor {
  id: string;
  pet: SevenPawsPet;
  layer: HTMLDivElement;
  surface: HTMLDivElement;
  name: HTMLDivElement;
  adornments: PetAdornments;
  appearance: string;
  playback: ActivityPlayback;
  arrival: FxLayer;
  wandMotion?: { key: string; sample: ReturnType<typeof preparePartyWandPounce> };
}


/** Each participant uses the original keyboard pet without a separate visit pose. */
export class VisitScene {
  private actors: Actor[] = [];
  private destroyed = false;
  private seenEvents = new Set<string>();
  private paused = false;
  private privateMode = false;
  private duoSlot = -1;
  private stopDuo?: () => void;
  private duoIncludesLocal = false;
  private duoId = '';
  private playedPair = '';
  private formation?: PartyFormation;
  private interactions?: PartyInteractions;
  private partyClock = 0;
  private partyClockAt = 0;
  private pairTimer = 0;
  private readonly seenTouches = new Map<string, number>();
  private readonly stroke = new PetStroke();
  private strokeTarget = '';
  private pressed?: { hit: Hit; id: number; x: number; y: number; at: number };
  private lastTouch = -Infinity;
  private menu?: PartyMenu;
  private yarn?: PartyYarnBall;
  private partyWandActive = false;
  private wandPlaying = false;
  private wand?: ReturnType<typeof createPartyWand>;
  private stopRuntime: () => void = () => {};
  constructor(private readonly stage: HTMLElement, profiles: PetProfile[], settings: AppSettings, private readonly localId: string,
    cats: CustomCat[], private readonly onRegions: (regions: [number, number, number, number][]) => void = () => {},
    private readonly partyGuest = false, private readonly onPresentationChanged: () => void = () => {},
    private readonly sendParty: (command: PartyInteractionCommand, operationId?: string) => Promise<string> = async () => '',
    private readonly openNativeMenu: (ownCat: boolean) => void = () => {},
    private readonly relayLocalTouch: (touch: PartyTouchEvent) => void = () => {}, wandSupported = true) {
    stage.classList.add("visit-keyboard-stage");
    this.stopRuntime = onRuntime(status => {
      this.paused = runtimePaused(status);
      for (const actor of this.actors) actor.arrival.setPaused(this.paused);
      if (this.paused) { this.wand?.suspend(); this.suspendInteractions(); }
    });
    if (partyGuest) {
      if (wandSupported) this.wand = createPartyWand(stage, () => this.canOpenMenu() && this.actors.length > 1,
        phase => this.setWandPhase(phase), frame => this.renderWand(frame));
      this.menu = new PartyMenu(stage, () => this.syncRegions(), sendParty, openNativeMenu);
      this.yarn = new PartyYarnBall(stage, (ball, turn) => this.sendParty({ kind: 'yarn_pass', ball, turn }),
        (id, direction) => {
          const actor = this.actor(id);
          if (actor && !actor.layer.hidden) actor.pet.playPartyYarn(direction);
        }, () => this.syncRegions());
      stage.addEventListener('pointermove', this.onPointerMove, true);
      stage.addEventListener('pointerdown', this.onPointerDown, true);
      stage.addEventListener('pointerup', this.onPointerUp, true);
      stage.addEventListener('pointercancel', this.resetStroke);
      stage.addEventListener('pointerleave', this.resetStroke);
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    try { this.update(profiles, settings, cats); }
    catch (error) { this.destroy(); throw error; }
  }
  update(profiles: PetProfile[], settings: AppSettings, cats: CustomCat[]) {
    const roster = profiles.slice(0, 6);
    const partyGuest = this.partyGuest;
    const ids = new Set(roster.map(profile => profile.user_id));
    this.privateMode = settings.privacyMode || settings.clickThroughLocked;
    if (this.privateMode) { this.wand?.suspend(); this.suspendInteractions(); }
    if (this.actors.some(actor => !ids.has(actor.id))) {
      this.endDuo();
      this.setFormation(undefined);
    }
    if (this.actors.length && (this.actors.length !== ids.size || this.actors.some(actor => !ids.has(actor.id)))) {
      this.menu?.close();
      this.resetStroke();
    }
    for (const actor of this.actors.filter(actor => !ids.has(actor.id))) this.removeActor(actor);
    this.actors = this.actors.filter(actor => ids.has(actor.id));
    const ordered: Actor[] = [];
    for (const profile of roster) {
      let actor = this.actors.find(actor => actor.id === profile.user_id);
      const local = profile.user_id === this.localId;
      // The home actor must use the same local selection as the main window, including unsynced edits.
      const outfit = local ? { coat: settings.coat, cats, desktop: undefined } : profile.outfit;
      const desktop = outfit.desktop;
      const options = { ...settings, coat: outfit.coat,
        renderMode: desktop?.renderMode ?? settings.renderMode,
        keyboardLayout: desktop?.keyboardLayout ?? settings.keyboardLayout,
        mouseStyle: desktop?.mouseStyle ?? settings.mouseStyle,
        leftMouse: desktop?.leftMouse ?? settings.leftMouse,
        showKeyLabels: local && settings.showKeyLabels, privacyMode: local && settings.privacyMode,
        idleActions: partyGuest && settings.idleActions, purrPet: false, purrSleep: false, reminderEnabled: false };
      const appearance = JSON.stringify([options, outfit.cats]);
      if (!actor) {
        const layer = document.createElement("div");
        layer.className = "visit-keyboard-actor"; layer.dataset.userId = profile.user_id;
        const surface = document.createElement("div"); surface.className = "visit-keyboard-pet";
        const name = document.createElement("div"); name.className = "visit-cat-name";
        layer.append(surface, name);
        this.stage.append(layer);
        if (!local) { surface.style.visibility='hidden'; name.style.visibility='hidden'; }
        try {
          actor = { id: profile.user_id, pet: new SevenPawsPet(surface, options, outfit.cats, () => this.syncRegions(), false, false, local), layer, surface, name, appearance,
            adornments: new PetAdornments(layer),
            arrival: new FxLayer(layer),
            playback: { key: "", timers: new Set() } };
          this.actors.push(actor);
          if (partyGuest && local) { layer.hidden = true; actor.pet.setVisitHidden(true); }
          actor.arrival.setPaused(this.paused);
          if (!local) {
            const arriving = actor;
            arriving.arrival.play(transitionEffects.arrival,[-.4,-.7,1.8,1.8],()=>{
              if(this.destroyed || !this.actors.includes(arriving))return;
              surface.style.visibility='';name.style.visibility='';
              arriving.adornments.update(profile);this.syncRegions();
            });
          }
        } catch (error) { layer.remove(); throw error; }
      } else if (actor.appearance !== appearance) {
        this.endDuo();
        this.setFormation(undefined);
        actor.pet.applySettings(options, outfit.cats); actor.appearance = appearance;
      }
      actor.name.textContent = profile.name;
      actor.name.title = profile.name;
      actor.pet.setCare(profile.care ?? null);
      actor.adornments.update(actor.layer.querySelector<HTMLElement>('.visit-keyboard-pet')?.style.visibility==='hidden' ? null : profile);
      ordered.push(actor);
    }
    this.actors = ordered;
    this.stage.dataset.visitCount = String(ordered.length);
    this.stage.style.setProperty("--visit-columns", String(ordered.length));
    this.stage.classList.toggle("visit-party-guests", partyGuest);
    // Reparenting an existing canvas releases its active pointer capture.
    this.layoutActors();
    for (let index = 0; index < ordered.length; index++) {
      const layer = ordered[index].layer;
      if (this.stage.children[index] !== layer) this.stage.insertBefore(layer, this.stage.children[index] ?? null);
    }
    this.syncDeskScene();
    for (const actor of ordered) { actor.pet.setActorCount(ordered.length); actor.pet.refreshHitRegions(); }
  }

  private layoutActors() {
    const ordered = this.actors;
    const pair = this.formation;
    const sideCount = Math.floor(Math.max(0, ordered.length - 2) / 2);
    const formationOrder = pair ? [
      ...ordered.map(actor => actor.id).filter(id => id !== pair.actor && id !== pair.target).slice(0, sideCount),
      pair.actor, pair.target,
      ...ordered.map(actor => actor.id).filter(id => id !== pair.actor && id !== pair.target).slice(sideCount),
    ] : [];
    let peerIndex = 0;
    for (let index = 0; index < ordered.length; index++) {
      const { layer } = ordered[index];
      if (this.wandPlaying) {
        const width = Math.min(29, 100 / ordered.length);
        layer.style.left = `${(index + .5) * 100 / ordered.length - width / 2}%`;
        layer.style.width = `${width}%`;
      } else if (pair) {
        const position = formationOrder.indexOf(ordered[index].id);
        layer.style.left = `${position * 100 / ordered.length}%`;
        layer.style.width = `${100 / ordered.length}%`;
      } else if (this.partyGuest) {
        const layout = ordered[index].id === this.localId
          ? { left: .355, width: .29 }
          : partyGuestLayout(ordered.length - 1, peerIndex++);
        layer.style.left = `${layout.left * 100}%`;
        layer.style.width = `${layout.width * 100}%`;
        layer.style.gridColumn = "";
      } else {
        layer.style.left = "";
        layer.style.width = "";
        layer.style.gridColumn = "";
      }
    }
  }
  async ready() {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    if (this.destroyed) throw new Error("Visit scene was disposed before presentation");
  }
  handleInput(input: CatInput) {
    const local = this.actor(this.localId);
    if (!local || local.layer.hidden || this.isDuoActive() || this.partyWandActive || this.paused || this.privateMode) return;
    const role = this.sharedRole(local);
    if (role) {
      if ((input.kind === 'keyDown' && !input.repeat) || input.kind === 'privacyTap') local.pet.partySharedKey(role);
    } else if (this.activeProp(local) !== 'none') {
      if ((input.kind === 'keyDown' && !input.repeat) || input.kind === 'mouseDown' || input.kind === 'privacyTap') local.pet.pulsePartyProp();
    } else local.pet.handleInput(input);
  }
  isLocalCat(x: number, y: number) {
    return this.hit(x, y)?.actor.id === this.localId;
  }
  applyActivity(state: SocialState, now: number) {
    if (this.isDuoActive() || this.partyWandActive || this.paused || this.privateMode) return;
    for (const actor of this.actors) {
      if (actor.id === this.localId) continue;
      const role = this.sharedRole(actor);
      const usingProp = this.activeProp(actor) !== 'none';
      replayVisitActivity(actor.pet, actor.playback, state.input_activity?.find(activity => activity.user_id === actor.id), now,
        role || usingProp ? signal => {
          if (usingProp && (signal.typing || signal.mouse)) actor.pet.pulsePartyProp();
          if (!role) return;
          for (let index = 0; index < signal.typing; index++) {
            const timer = window.setTimeout(() => {
              actor.playback.timers.delete(timer);
              if (this.sharedRole(actor) === role) actor.pet.partySharedKey(role);
            }, index * 105);
            actor.playback.timers.add(timer);
          }
        } : undefined);
    }
  }
  applyEvents(state: SocialState, now: number) {
    const interactions = state.connected && state.capabilities?.party_interactions ? state.party?.interactions : undefined;
    this.interactions = interactions;
    this.wand?.update(state);
    if (interactions && this.partyClock !== interactions.server_ms) {
      this.partyClock = interactions.server_ms;
      const readDelay = interactions.received_ms === undefined ? 0 : Math.max(0, Date.now() - interactions.received_ms);
      this.partyClockAt = performance.now() - readDelay;
    }
    this.menu?.applyResult(state.result_id, state.result_message, state.party_interaction_results);
    this.updateDuo(state, now);
    this.syncDeskScene();
    const actionsEnabled = this.canInteract();
    this.yarn?.update(actionsEnabled && !this.isDuoActive() ? interactions?.yarn ?? null : null, this.localId,
      this.serverNow, this.yarnLocation);
    this.yarn?.applyResult(state.result_id, state.result_message, state.party_interaction_results);
    const serverNow = this.serverNow();
    for (const [key, at] of this.seenTouches) if (serverNow - at >= 6000) this.seenTouches.delete(key);
    for (const touch of interactions?.touches ?? []) {
      const key = `${touch.actor}:${touch.id}`;
      if (this.seenTouches.has(key)) continue;
      const age = serverNow - touch.at_ms;
      if (age < 0 || age >= 4500) continue;
      this.seenTouches.set(key, touch.at_ms);
      if (actionsEnabled && !this.isDuoActive()) {
        const actor = this.actor(touch.target);
        if (actor && this.visible(actor)) actor.pet.playPartyTouch(touch.kind, touch.pet_x);
        else if (actor?.id === this.localId) this.relayLocalTouch(touch);
      }
    }
    for (const event of [...state.events ?? []].reverse()) {
      if (this.seenEvents.has(event.id)) continue;
      this.seenEvents.add(event.id);
      const age = now - Number(event.created_at);
      if (age < 0 || age > 8) continue;
      const sender = this.actors.find(actor => actor.id === event.sender);
      const recipient = this.actors.find(actor => actor.id === event.recipient);
      if (event.kind === "wave" || event.kind === "highfive") {
        if (!sender || !recipient) continue;
        const side = this.actors.indexOf(sender) < this.actors.indexOf(recipient) ? 1 : -1;
        sender.pet.performSocial(event.kind, Math.min(age, 1.2), side);
        recipient.pet.performSocial(event.kind, Math.min(age, 1.2), -side);
      } else if (["feed", "feed_fish", "play", "celebrate"].includes(event.kind)) {
        sender?.pet.performSocial(event.kind === "feed_fish" ? "feed" : event.kind, age);
      }
    }
    if (this.seenEvents.size > 200) this.seenEvents = new Set([...this.seenEvents].slice(-100));
  }
  isDuoActive() { return Boolean(this.stopDuo); }
  isPartyWandPlaying() { return this.wandPlaying; }
  isLocalPresented() { return this.partyGuest && this.actor(this.localId)?.layer.hidden === false; }

  private setWandPhase(phase: 'idle' | 'countdown' | 'playing') {
    const started = !this.partyWandActive && phase !== 'idle';
    this.partyWandActive = phase !== 'idle';
    this.wandPlaying = phase === 'playing';
    if (started) this.suspendInteractions();
    if (!this.wandPlaying) for (const actor of this.actors) {
      actor.pet.clearPartyWandFrame();
      actor.wandMotion = undefined;
    }
    this.stage.classList.toggle('visit-wand-playing', this.wandPlaying);
    this.layoutActors();
    this.syncDeskScene();
    this.syncRegions();
    this.onPresentationChanged();
  }

  private renderWand({ round, cue, elapsed, feather, owner, localHit }: PartyWandFrame) {
    const width = this.stage.clientWidth;
    const height = this.stage.clientHeight;
    if (!width || !height) return;
    for (const actor of this.actors) {
      if (!this.visible(actor)) continue;
      const origin = { x: actor.layer.offsetLeft + actor.layer.offsetWidth / 2, y: actor.surface.clientHeight * .68 };
      const score = round.rankings?.find(item => item.user_id === actor.id);
      const hit = actor.id === owner && localHit !== undefined ? localHit
        : score?.last_beat === cue.number ? Boolean(score.last_hit) : undefined;
      const eligible = actor.id !== owner || cue.number >= (round.first_beat ?? 0);
      const key = `${round.id}:${cue.number}:${origin.x}:${origin.y}:${width}:${height}`;
      const gaze = { x: feather.x * width / 1000 - origin.x, y: feather.y * height - origin.y };
      if (actor.wandMotion?.key !== key) {
        const attempt = planPartyAttempt(round.id, cue, actor.id);
        const target = { x: attempt.aim * width / 1000 - origin.x, y: attempt.y * height - origin.y + attempt.lane };
        actor.wandMotion = { key, sample: preparePartyWandPounce(attempt, target, height) };
      }
      const { position, visuals } = actor.wandMotion.sample(eligible ? elapsed : 0, gaze, hit);
      const x = Math.min(width - 28 - origin.x, Math.max(28 - origin.x, position.x));
      actor.pet.setPartyWandFrame({ x, y: position.y }, visuals);
    }
  }

  private syncDeskScene() {
    const blocked = this.isDuoActive() || this.partyWandActive;
    const local = this.actor(this.localId);
    let presentationChanged = false;
    if (this.partyGuest && local) {
      const present = this.wandPlaying || this.duoIncludesLocal || !!this.formation || this.activeYarn() || this.activeProp(local) !== 'none';
      if (present === local.layer.hidden) {
        local.layer.hidden = !present;
        local.pet.setVisitHidden(!present);
        presentationChanged = true;
      }
    }
    const left = this.formation?.kind === 'cotype' ? this.actor(this.formation.actor) : undefined;
    const right = left ? this.actor(this.formation!.target) : undefined;
    const center = left && right ? (left.layer.getBoundingClientRect().right + right.layer.getBoundingClientRect().left) / 2 : 0;
    if (presentationChanged) this.clearPlayback();
    for (const actor of this.actors) {
      actor.pet.setDeskSceneActive(blocked);
      actor.pet.setPartyProp(this.activeProp(actor));
      const role = this.sharedRole(actor);
      actor.pet.setPartySharedKeyboard(role, center, role === 'right' ? left?.pet : undefined);
    }
    this.stage.classList.toggle('visit-duo-active', this.isDuoActive());
    if (presentationChanged) this.onPresentationChanged();
  }

  private actor(id: string) { return this.actors.find(actor => actor.id === id); }
  private visible(actor: Actor) { return !actor.layer.hidden && actor.surface.style.visibility !== 'hidden'; }
  private readonly serverNow = () => this.partyClock + Math.max(0, performance.now() - this.partyClockAt);
  private canOpenMenu() { return this.partyGuest && !this.destroyed && !this.paused && !this.privateMode && !document.hidden; }
  private canInteract() { return this.canOpenMenu() && !!this.interactions && !this.partyWandActive; }
  private activeYarn() { return this.canInteract() && (this.interactions?.yarn?.expires_ms ?? 0) > this.serverNow(); }

  openMenu(x?: number, y?: number) {
    if (!this.canOpenMenu() || this.isDuoActive() || this.partyWandActive) return false;
    const actor = x === undefined || y === undefined ? this.actor(this.localId) : this.hit(x, y)?.actor;
    if (!actor || !this.menu) return false;
    const bounds = actor.layer.hidden ? this.stage.getBoundingClientRect() : actor.layer.getBoundingClientRect();
    this.menu.open(actor.id, actor.name.textContent ?? '', this.localId, this.interactions,
      !!this.interactions?.pair || this.activeYarn(), { x: x ?? bounds.left + bounds.width / 2, y: y ?? bounds.top + 8 });
    return true;
  }

  private hit(x: number, y: number): Hit | undefined {
    const layers = this.actors.filter(actor => this.visible(actor)).reverse();
    for (const actor of layers) {
      const rect = actor.surface.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
      const zone = actor.pet.partyCatZone(x, y);
      if (zone) return { actor, gesture: zone === 'body' ? 'pat' : zone, petX: (x - rect.left) * 2 / rect.width - 1 };
    }
  }

  private readonly resetStroke = () => { this.stroke.reset(); this.strokeTarget = ''; this.pressed = undefined; };
  private overControls(event: PointerEvent) {
    return event.target instanceof Element && !!event.target.closest('.party-interaction-menu, .party-yarn-ball');
  }
  private readonly onPointerMove = (event: PointerEvent) => {
    if (!this.canInteract() || this.isDuoActive() || this.overControls(event)) { this.resetStroke(); return; }
    if (this.pressed && Math.hypot(event.clientX - this.pressed.x, event.clientY - this.pressed.y) > 8) this.pressed = undefined;
    const hit = this.hit(event.clientX, event.clientY);
    if (!hit || hit.actor.id === this.localId) { this.stroke.reset(); this.strokeTarget = ''; return; }
    event.stopPropagation();
    if (this.strokeTarget !== hit.actor.id) { this.stroke.reset(); this.strokeTarget = hit.actor.id; }
    if (this.stroke.move(event.clientX, event.clientY, hit.gesture, performance.now(), event.buttons)) this.touch(hit);
  };
  private readonly onPointerDown = (event: PointerEvent) => {
    if (this.overControls(event)) return;
    this.menu?.close();
    this.resetStroke();
    if (event.button !== 0 || !this.canInteract() || this.isDuoActive()) return;
    const hit = this.hit(event.clientX, event.clientY);
    if (!hit || hit.actor.id === this.localId) return;
    event.stopPropagation();
    this.pressed = { hit, id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() };
  };
  private readonly onPointerUp = (event: PointerEvent) => {
    const pressed = this.pressed;
    this.pressed = undefined;
    if (!pressed || pressed.id !== event.pointerId || this.overControls(event) ||
        performance.now() - pressed.at > 380 || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 8) return;
    const hit = this.hit(event.clientX, event.clientY);
    if (pressed.hit.actor === hit?.actor) this.touch(pressed.hit);
  };
  private touch(hit: Hit) {
    const now = performance.now();
    if (!this.canInteract() || this.isDuoActive() || now - this.lastTouch < 380) return;
    this.lastTouch = now;
    hit.actor.pet.playPartyTouch(hit.gesture, hit.petX);
    const operationId = crypto.randomUUID().replaceAll('-', '');
    this.seenTouches.set(`${this.localId}:${operationId}`, this.serverNow());
    void this.sendParty({ kind: 'touch', target: hit.actor.id, gesture: hit.gesture, pet_x: hit.petX }, operationId)
      .catch(error => console.warn('[SevenPaws] 摸猫动作同步失败', error));
  }

  private readonly yarnLocation = (id: string) => {
    const actor = this.actor(id);
    if (!actor || !this.visible(actor)) return undefined;
    const bounds = actor.surface.getBoundingClientRect();
    const stage = this.stage.getBoundingClientRect();
    return { x: bounds.left - stage.left + bounds.width * .5, y: bounds.top - stage.top + bounds.height * .75 };
  };

  private readonly onVisibility = () => {
    if (document.hidden) { this.wand?.suspend(); this.suspendInteractions(); }
  };
  private suspendInteractions() {
    clearTimeout(this.pairTimer);
    this.resetStroke();
    this.menu?.close();
    this.yarn?.update(null, this.localId, this.serverNow, this.yarnLocation);
    this.clearPlayback();
    this.endDuo();
    this.setFormation(undefined);
    this.syncDeskScene();
    this.syncRegions();
  }

  private clearPlayback() {
    for (const actor of this.actors) {
      actor.playback.timers.forEach(clearTimeout);
      actor.playback.timers.clear();
      actor.pet.clearInput();
    }
  }

  private activeProp(actor: Actor) {
    if (!this.canInteract() || this.isDuoActive() || this.sharedRole(actor)) return 'none';
    return this.interactions?.props[actor.id] ?? 'none';
  }

  private sharedRole(actor: Actor) {
    if (this.formation?.kind !== 'cotype') return null;
    if (this.formation.actor === actor.id) return 'left';
    if (this.formation.target === actor.id) return 'right';
    return null;
  }

  private setFormation(pair: PartyPair | undefined) {
    if (this.formation?.id === pair?.id) return;
    this.formation = pair && (pair.kind === 'beside' || pair.kind === 'cotype') ? { ...pair, kind: pair.kind } : undefined;
    this.clearPlayback();
    this.layoutActors();
    this.syncDeskScene();
    this.syncRegions();
  }

  private updateDuo(state: SocialState, now: number) {
    clearTimeout(this.pairTimer);
    if (!this.partyGuest || this.paused || this.privateMode || document.hidden || !state.party || this.partyWandActive) {
      this.setFormation(undefined);
      this.endDuo();
      return;
    }
    const pair = this.interactions?.pair;
    if (pair && (!pair.expires_ms || pair.expires_ms > this.serverNow())) {
      if (this.duoId !== pair.id) this.endDuo();
      const host = this.actor(pair.actor);
      const guest = this.actor(pair.target);
      if (!host || !guest) { this.setFormation(undefined); return; }
      const remaining = pair.started_ms - this.serverNow();
      if (remaining > 0) {
        this.setFormation(undefined);
        this.pairTimer = window.setTimeout(() => this.updateDuo(state, now + remaining / 1000), Math.ceil(remaining));
        return;
      }
      if (pair.kind === 'beside' || pair.kind === 'cotype') this.setFormation(pair);
      else {
        this.setFormation(undefined);
        if (!this.stopDuo && this.playedPair !== pair.id && this.serverNow() - pair.started_ms < 5500) {
          if (this.startDuo(host, guest, pair.kind, pair.id)) this.playedPair = pair.id;
        }
      }
      return;
    }
    this.setFormation(undefined);
    if (this.duoId) this.endDuo();
    if (this.activeYarn()) { this.endDuo(); return; }
    if (this.stopDuo) return;
    const plan = partyDuoPlan(state.party.id, this.actors.map(actor => actor.id), now);
    if (!plan || plan.slot === this.duoSlot) return;
    const host = this.actor(plan.first);
    const guest = this.actor(plan.second);
    if (host && guest && this.startDuo(host, guest, plan.action, '', (plan.endsAt - now) * 1000)) this.duoSlot = plan.slot;
  }

  private startDuo(host: Actor, guest: Actor, kind: 'groom' | 'fight', id = '', durationMs?: number) {
    if (!host.pet.getDuoEngine() || !guest.pet.getDuoEngine()) return false;
    const local = [host, guest].find(actor => actor.id === this.localId);
    if ([host, guest].some(actor => actor !== local && !this.visible(actor))) return false;
    this.duoIncludesLocal = Boolean(local);
    if (local?.layer.hidden) {
      local.layer.hidden = false;
      local.pet.setVisitHidden(false);
    }
    const stop = playPartyDuo(this.stage, host, guest, kind, () => this.endDuo(), durationMs);
    if (!stop) {
      this.duoIncludesLocal = false;
      this.syncDeskScene();
      return false;
    }
    this.stopDuo = stop;
    this.duoId = id;
    this.menu?.close();
    this.clearPlayback();
    this.syncDeskScene();
    this.onPresentationChanged();
    this.syncRegions();
    return true;
  }
  private endDuo() {
    const stop = this.stopDuo;
    if (!stop) return;
    this.stopDuo = undefined;
    this.duoId = '';
    this.duoIncludesLocal = false;
    stop();
    this.syncDeskScene();
    this.onPresentationChanged();
    this.syncRegions();
  }
  private syncRegions() {
    if (this.destroyed) return;
    const controls = [this.menu?.element, this.yarn?.clickable ? this.yarn.element : undefined];
    this.onRegions([...controls.flatMap(element => element ? elementRegion(element) : []),
      ...this.actors.filter(actor => this.visible(actor)).flatMap(actor => actor.pet.hitRegions())]);
  }
  private removeActor(actor: Actor) {
    actor.playback.timers.forEach(clearTimeout); actor.playback.timers.clear();
    actor.arrival.destroy(); actor.adornments.destroy(); actor.pet.destroy(); actor.layer.remove();
  }
  destroy() {
    this.destroyed = true;
    this.wand?.destroy();
    this.suspendInteractions();
    this.endDuo();
    this.stopRuntime();
    this.menu?.destroy();
    this.yarn?.destroy();
    this.stage.removeEventListener('pointermove', this.onPointerMove, true);
    this.stage.removeEventListener('pointerdown', this.onPointerDown, true);
    this.stage.removeEventListener('pointerup', this.onPointerUp, true);
    this.stage.removeEventListener('pointercancel', this.resetStroke);
    this.stage.removeEventListener('pointerleave', this.resetStroke);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.actors.forEach(actor => this.removeActor(actor)); this.actors = [];
    this.stage.classList.remove("visit-keyboard-stage");
    this.stage.classList.remove("visit-party-guests");
    delete this.stage.dataset.visitCount;
    this.onRegions([]);
  }
}
