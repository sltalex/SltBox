import { buildCoatPalette } from "./catPalette";
import { CAT_DIMENSIONS, drawVisitCat, sampleCatRig, type CatRig, type VisitPalette } from "./visitCatDrawing";
import type { AppSettings, CustomCat } from "../types";
import { projectVisitPoint, type VisitPose } from "../visitMotion";
// Match the normal keyboard pet's built-in palettes, including its point markings.
const BUILTIN: Record<string, VisitPalette> = Object.fromEntries([
  ["tuxedo", "#151515", "#f8f6ef", "#8b8f86", "#e2b93b", "#f4f4ee", "#151515", "#151515", "bicolor"],
  ["orange", "#e9973f", "#fbe8c9", "#7a4312", "#5c8a3a", "#fffaf0", "#c26a1f", "#e9973f", "tabby"],
  ["tabby", "#a08a6c", "#a08a6c", "#3f3324", "#8fae4a", "#f4f0e4", "#4d3d2b", "#d9a79a", "tabby"],
  ["calico", "#f8f6ef", "#f8f6ef", "#8a8676", "#c79a2e", "#b5b1a2", "#f8f6ef", "#f2b9b0", "calico"],
  ["siamese", "#e2d6c0", "#2e2521", "#4a3c30", "#8fbde8", "#efe8dc", "#e2d6c0", "#3a2f28", "point"],
  ["black", "#101010", "#101010", "#8b8f86", "#eab03c", "#a4a79e", "#101010", "#101010", "solid"],
  ["white", "#f8f6ef", "#f8f6ef", "#8a8676", "#5aa9c9", "#b5b1a2", "#f8f6ef", "#f2b9b0", "solid"],
  ["blue", "#8090a0", "#8090a0", "#3c4650", "#e0a63a", "#f4f4ee", "#667686", "#c59aa0", "solid"],
  ["gray-white", "#77808b", "#f8f6ef", "#3c4650", "#e0a63a", "#f4f4ee", "#77808b", "#c59aa0", "bicolor"],
  ["orange-white", "#e9973f", "#fbf3e4", "#7a4312", "#5c9a3a", "#fffaf0", "#e9973f", "#efb0a0", "bicolor"],
  ["tortie", "#24201d", "#24201d", "#8b8f86", "#e2a83a", "#e8e4da", "#24201d", "#b98a80", "calico"],
  ["cream", "#f2dcb3", "#faf0dc", "#9a7b52", "#c4722a", "#b5a688", "#e2bf8a", "#eeaaa0", "tabby"],
  ["silver", "#d6dadd", "#f1f2f2", "#6e767c", "#4aa868", "#9ea6ac", "#d6dadd", "#e6b6b6", "bicolor"],
].map(([id, fur, patch, line, eye, whisker, stripe, inner, pattern]) => [id, {
  fur, patch, line, eye, eye2: eye, whisker, whiskerOut: line, stripe, inner, pattern, spots: [],
}]));
Object.assign(BUILTIN.calico, { patchA: "#e9973f", patchB: "#1d1c1a", tail: "#1d1c1a" });
Object.assign(BUILTIN.tortie, { patchA: "#c8692c", patchB: "#8c4d22", tail: "#24201d" });
Object.assign(BUILTIN.siamese, { mask: "#2e2521", tail: "#2e2521", ear: "#2e2521", leg: "#2e2521", lid: "#2e2521" });

export class VisitWorld {
  readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  readonly actors = new Set<VisitCat>();
  readonly canvas = document.createElement("canvas");
  private readonly context: CanvasRenderingContext2D;
  private destroyed = false;

  constructor(private readonly host: HTMLElement) {
    const context = this.canvas.getContext("2d", { alpha: true });
    if (!context) throw new Error("Cat illustration canvas is unavailable");
    this.context = context;
    this.canvas.className = "visit-model-canvas";
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
    this.canvas.setAttribute("aria-hidden", "true");
    host.prepend(this.canvas);
    if (["localhost", "127.0.0.1"].includes(location.hostname)) {
      const world = this;
      (window as unknown as { __visitModelDebug: unknown }).__visitModelDebug = {
        renderer: "canvas2d", canvas: this.canvas,
        get status() { return world.destroyed ? "destroyed" : "ready"; },
        get actors() { return [...world.actors].map(actor => actor.inspect()); },
      };
    }
  }

  async ready() { await Promise.all([...this.actors].map(actor => actor.ready)); }

  render(viewScale: number, now: number) {
    if (this.destroyed) return;
    const width = Math.max(1,this.host.clientWidth), height = Math.max(1,this.host.clientHeight);
    const dpr = Math.min(window.devicePixelRatio || 1,2);
    if (this.canvas.width !== Math.round(width*dpr) || this.canvas.height !== Math.round(height*dpr)) {
      this.canvas.width = Math.round(width*dpr); this.canvas.height = Math.round(height*dpr);
    }
    const g = this.context;
    g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,width,height);
    for (const actor of [...this.actors].sort((a,b)=>a.depth-b.depth)) {
      actor.update(now);
      actor.draw(g,width,height,viewScale);
    }
  }

  destroy() {
    this.destroyed = true;
    [...this.actors].forEach(actor=>actor.destroy());
    this.canvas.remove(); this.canvas.width=1;this.canvas.height=1;
  }
}

export class VisitCat {
  readonly ready = Promise.resolve();
  readonly loaded = true;
  private pose?: VisitPose;
  private rig?: CatRig;
  private gesture?: "wave" | "highfive";
  private facing = 1;
  private palette: VisitPalette;
  private readonly illustration = document.createElement("canvas");
  private readonly ink: CanvasRenderingContext2D;

  constructor(private readonly world: VisitWorld, private settings: AppSettings, private cats: CustomCat[], private readonly id: string) {
    this.illustration.width=460;this.illustration.height=350;
    const ink=this.illustration.getContext("2d");
    if(!ink)throw new Error("Cat illustration canvas is unavailable");
    this.ink=ink;
    this.palette = this.resolvePalette();world.actors.add(this);
  }
  get depth() { return this.pose?.z ?? 0; }
  private resolvePalette(): VisitPalette {
    const custom=this.cats.find(cat=>cat.id===this.settings.coat);
    return custom ? buildCoatPalette(custom) : BUILTIN[this.settings.coat] ?? BUILTIN.tuxedo;
  }
  applySettings(settings: AppSettings,cats: CustomCat[]) {
    this.settings=settings;this.cats=cats;this.palette=this.resolvePalette();
  }
  setVisitPose(pose: VisitPose,gesture?: "wave" | "highfive") {
    this.pose=pose;this.gesture=gesture;
    // Keep the side silhouette through a turn; never squeeze the torso to simulate yaw.
    if (Math.abs(pose.lookX)>.18) this.facing=pose.lookX>0?1:-1;
  }
  update(_now: number) {
    if(this.pose)this.rig=sampleCatRig(this.pose,this.world.reducedMotion.matches,this.gesture);
  }
  draw(g:CanvasRenderingContext2D,width:number,height:number,viewScale:number) {
    if(!this.pose||!this.rig)return;
    const pose=this.pose;
    const floor=projectVisitPoint({x:pose.x,y:pose.y,z:pose.z},width,height,viewScale);
    const up=projectVisitPoint({x:pose.x,y:pose.y+3,z:pose.z},width,height,viewScale);
    const scale=Math.abs(floor.y-up.y)/260;
    const shadow=projectVisitPoint({x:pose.x,y:0,z:pose.z},width,height,viewScale);
    g.save();g.globalAlpha=this.settings.opacity*.13;g.fillStyle="#302b26";
    g.beginPath();g.ellipse(shadow.x,shadow.y+4*scale,95*scale,8*scale,0,0,Math.PI*2);g.fill();g.restore();
    g.save();g.globalAlpha=this.settings.opacity;g.translate(floor.x,floor.y);g.scale(scale,scale);
    this.ink.setTransform(1,0,0,1,0,0);this.ink.clearRect(0,0,460,350);
    this.ink.translate(230,280);
    drawVisitCat(this.ink,this.rig,this.palette,this.facing,pose.lookX);
    // Apply the fine contour only to the assembled cat's outer edge.
    g.shadowColor=this.palette.line;g.shadowBlur=1.6*scale;
    g.drawImage(this.illustration,-230,-280);g.restore();
  }
  inspect() {
    return {id:this.id,loaded:true,renderer:"canvas2d",clip:this.rig?.clip,phase:this.rig?.phase,
      palette:structuredClone(this.palette),dimensions:CAT_DIMENSIONS,joints:this.rig?.joints??[],
      tail:this.rig?.tail??[],facing:this.facing,pose:this.pose,body:this.rig?.body,tilt:this.rig?.tilt,headAngle:this.rig?.headAngle};
  }
  destroy(){this.world.actors.delete(this);this.pose=undefined;this.rig=undefined;this.illustration.width=1;this.illustration.height=1;}
}
