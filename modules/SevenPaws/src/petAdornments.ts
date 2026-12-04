import type { PetProfile } from "./socialBridge";
import "./care.css";
import { ambientEffects } from "./petEquipment";

/** Equipment belongs to a profile, including when several cats share a window. */
export class PetAdornments {
  private readonly root = document.createElement("div");
  private readonly badge = document.createElement("div");
  private readonly stars = document.createElement("div");
  private readonly hearts = document.createElement("div");

  constructor(parent: HTMLElement) {
    this.root.className = "pet-adornments";
    this.badge.className = "pet-badge";
    this.badge.hidden = true;
    this.stars.className = "pet-stars";
    this.stars.hidden = true;
    this.stars.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) this.stars.append(document.createElement("span"));
    this.hearts.className = "pet-stars pet-hearts";
    this.hearts.hidden = true;
    this.hearts.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) {
      this.stars.children[i].textContent = "✦";
      const heart = document.createElement("span"); heart.textContent = "♥"; this.hearts.append(heart);
    }
    this.root.append(this.badge, this.stars, this.hearts);
    parent.append(this.root);
  }

  update(profile?: PetProfile | null) {
    const care = profile?.care;
    this.badge.hidden = !["bell_badge", "companion_title"].includes(care?.badge ?? "");
    this.badge.textContent = this.badge.hidden ? "" : `${care?.badge === "companion_title" ? "♡ 贴心伙伴" : "🔔"} ${profile!.name} · Lv.${care?.level ?? 1}`;
    const effects = ambientEffects(care);
    this.stars.hidden = !effects.includes("star_glow");
    this.hearts.hidden = !effects.includes("heart_glow");
  }

  destroy() { this.root.remove(); }
}
