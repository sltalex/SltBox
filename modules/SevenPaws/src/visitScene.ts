import "./visit.css";
import { SevenPawsPet } from "./pet/sevenPaws";
import { replayVisitActivity, type ActivityPlayback } from "./visitActivity";
import type { AppSettings, CatInput } from "./types";
import type { PetProfile, SocialState } from "./socialBridge";

interface Actor {
  id: string;
  pet: SevenPawsPet;
  layer: HTMLDivElement;
  appearance: string;
  playback: ActivityPlayback;
}

/** Each participant uses the original keyboard pet without a separate visit pose. */
export class VisitScene {
  private actors: Actor[] = [];
  private destroyed = false;
  constructor(private readonly stage: HTMLElement, profiles: PetProfile[], settings: AppSettings, private readonly localId: string) {
    stage.classList.add("visit-keyboard-stage");
    try { this.update(profiles, settings); }
    catch (error) { this.destroy(); throw error; }
  }
  update(profiles: PetProfile[], settings: AppSettings) {
    const roster = profiles.slice(0, 6);
    const ids = new Set(roster.map(profile => profile.user_id));
    for (const actor of this.actors.filter(actor => !ids.has(actor.id))) this.removeActor(actor);
    this.actors = this.actors.filter(actor => ids.has(actor.id));
    const ordered: Actor[] = [];
    for (const profile of roster) {
      let actor = this.actors.find(actor => actor.id === profile.user_id);
      const local = profile.user_id === this.localId;
      const options = { ...settings, coat: profile.outfit.coat, showKeyLabels: local && settings.showKeyLabels,
        idleActions: false, purrPet: false, purrSleep: false, reminderEnabled: false };
      const appearance = JSON.stringify([options, profile.outfit.cats]);
      if (!actor) {
        const layer = document.createElement("div");
        layer.className = "visit-keyboard-actor"; layer.dataset.userId = profile.user_id;
        this.stage.append(layer);
        try {
          actor = { id: profile.user_id, pet: new SevenPawsPet(layer, options, profile.outfit.cats, () => {}), layer, appearance,
            playback: { key: "", timers: new Set() } };
          this.actors.push(actor);
        } catch (error) { layer.remove(); throw error; }
      } else if (actor.appearance !== appearance) {
        actor.pet.applySettings(options, profile.outfit.cats); actor.appearance = appearance;
      }
      ordered.push(actor);
    }
    this.actors = ordered;
    this.stage.dataset.visitCount = String(ordered.length);
    this.stage.style.setProperty("--visit-columns", String(ordered.length));
    for (const actor of ordered) this.stage.append(actor.layer);
  }
  async ready() {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    if (this.destroyed) throw new Error("Visit scene was disposed before presentation");
  }
  handleInput(input: CatInput) {
    this.actors.find(actor => actor.id === this.localId)?.pet.handleInput(input);
  }
  applyActivity(state: SocialState, now: number) {
    for (const actor of this.actors) {
      if (actor.id === this.localId) continue;
      replayVisitActivity(actor.pet, actor.playback, state.input_activity?.find(activity => activity.user_id === actor.id), now);
    }
  }
  private removeActor(actor: Actor) {
    actor.playback.timers.forEach(clearTimeout); actor.playback.timers.clear();
    actor.pet.destroy(); actor.layer.remove();
  }
  destroy() {
    this.destroyed = true;
    this.actors.forEach(actor => this.removeActor(actor)); this.actors = [];
    this.stage.classList.remove("visit-keyboard-stage");
    delete this.stage.dataset.visitCount;
  }
}
