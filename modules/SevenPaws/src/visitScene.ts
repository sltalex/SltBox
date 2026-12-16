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

interface Actor {
  id: string;
  pet: SevenPawsPet;
  layer: HTMLDivElement;
  name: HTMLDivElement;
  adornments: PetAdornments;
  appearance: string;
  playback: ActivityPlayback;
  arrival: FxLayer;
}


/** Each participant uses the original keyboard pet without a separate visit pose. */
export class VisitScene {
  private actors: Actor[] = [];
  private destroyed = false;
  private seenEvents = new Set<string>();
  private paused = false;
  private stopRuntime: () => void = () => {};
  constructor(private readonly stage: HTMLElement, profiles: PetProfile[], settings: AppSettings, private readonly localId: string,
    cats: CustomCat[], private readonly onRegions: (regions: [number, number, number, number][]) => void = () => {}) {
    stage.classList.add("visit-keyboard-stage");
    this.stopRuntime=onRuntime(status=>{this.paused=runtimePaused(status);for(const actor of this.actors)actor.arrival.setPaused(this.paused);});
    try { this.update(profiles, settings, cats); }
    catch (error) { this.destroy(); throw error; }
  }
  update(profiles: PetProfile[], settings: AppSettings, cats: CustomCat[]) {
    const roster = profiles.slice(0, 6);
    const partyGuest = this.localId === "";
    const ids = new Set(roster.map(profile => profile.user_id));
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
        idleActions: false, purrPet: false, purrSleep: false, reminderEnabled: false };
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
          actor = { id: profile.user_id, pet: new SevenPawsPet(surface, options, outfit.cats, () => this.syncRegions(), false, false, local), layer, name, appearance,
            adornments: new PetAdornments(layer),
            arrival: new FxLayer(layer),
            playback: { key: "", timers: new Set() } };
          this.actors.push(actor);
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
    for (let index = 0; index < ordered.length; index++) {
      const layer = ordered[index].layer;
      if (partyGuest) {
        const layout = partyGuestLayout(ordered.length, index);
        layer.style.left = `${layout.left * 100}%`;
        layer.style.width = `${layout.width * 100}%`;
        layer.style.gridColumn = "";
      } else {
        layer.style.left = "";
        layer.style.width = "";
        layer.style.gridColumn = "";
      }
      if (this.stage.children[index] !== layer) this.stage.insertBefore(layer, this.stage.children[index] ?? null);
    }
    for (const actor of ordered) { actor.pet.setActorCount(ordered.length); actor.pet.refreshHitRegions(); }
  }
  async ready() {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    if (this.destroyed) throw new Error("Visit scene was disposed before presentation");
  }
  handleInput(input: CatInput) {
    this.actors.find(actor => actor.id === this.localId)?.pet.handleInput(input);
  }
  isLocalCat(x: number, y: number) {
    return Boolean(this.actors.find(actor => actor.id === this.localId)?.pet.pickHead(x, y));
  }
  applyActivity(state: SocialState, now: number) {
    for (const actor of this.actors) {
      if (actor.id === this.localId) continue;
      replayVisitActivity(actor.pet, actor.playback, state.input_activity?.find(activity => activity.user_id === actor.id), now);
    }
  }
  applyEvents(state: SocialState, now: number) {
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
  private syncRegions() {
    if (!this.destroyed) this.onRegions(this.actors
      .filter(actor => actor.layer.querySelector<HTMLElement>('.visit-keyboard-pet')?.style.visibility !== 'hidden')
      .flatMap(actor => actor.pet.hitRegions()));
  }
  private removeActor(actor: Actor) {
    actor.playback.timers.forEach(clearTimeout); actor.playback.timers.clear();
    actor.arrival.destroy(); actor.adornments.destroy(); actor.pet.destroy(); actor.layer.remove();
  }
  destroy() {
    this.destroyed = true;
    this.stopRuntime();
    this.actors.forEach(actor => this.removeActor(actor)); this.actors = [];
    this.stage.classList.remove("visit-keyboard-stage");
    this.stage.classList.remove("visit-party-guests");
    delete this.stage.dataset.visitCount;
    this.onRegions([]);
  }
}
