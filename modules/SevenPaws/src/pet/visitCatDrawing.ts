import { mixHex, type CoatPalette } from "./catPalette";
import type { VisitPose } from "../visitMotion";

export interface VisitPalette extends Omit<CoatPalette, "pattern"> {
  pattern: string; mask?: string; ear?: string; leg?: string; lid?: string;
}
type Point = { x: number; y: number };
export interface LegPose {
  name: string; upper: Point; knee: Point; foot: Point;
  upperLength: number; lowerLength: number; far: boolean; hind: boolean;
}
export interface CatRig {
  clip: string; body: Point; tilt: number; headAngle: number;
  joints: LegPose[]; tail: Point[]; blink: boolean; phase: number;
}
export const CAT_DIMENSIONS = Object.freeze({ bodyWidth: 199, bodyHeight: 110, headWidth: 86, headHeight: 80 });
const LEG_LENGTH_SCALE = .8;
const BODY_LOWERING = 22;
const clamp = (n: number, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const step = (p: Point, length: number, angle: number): Point => ({ x: p.x + Math.sin(angle) * length, y: p.y + Math.cos(angle) * length });

/** Fixed lengths and rotation-only joints: no pose is allowed to resize the cat. */
export function sampleCatRig(pose: VisitPose, reduced: boolean, gesture?: "wave" | "highfive"): CatRig {
  const phase = reduced ? 0 : pose.phase;
  const gait = reduced ? 0 : pose.gait;
  const running = pose.action === "chase" && gait > .08;
  const reach = reduced ? 0 : clamp(pose.reach);
  const crouch = reduced ? 0 : clamp((pose.crouch ?? 0) + (pose.landing ?? 0) * .5);
  const rest = !reduced && pose.action === "rest";
  const beat = phase * (gait > .6 ? 8 : 5.2);
  const bow = crouch * .2 + (rest ? .15 : 0);
  const body = { x: 0, y: BODY_LOWERING + (running ? Math.cos(beat * 2) * gait * 1.2 : 0) + crouch * 12 + (rest ? 9 : 0) };
  const joints = [
    { name: "hind-far", x: -64, y: -110, far: true, hind: true, offset: Math.PI * .55 },
    { name: "front-far", x: 72, y: -116, far: true, hind: false, offset: Math.PI * 1.55 },
    { name: "hind-near", x: -84, y: -110, far: false, hind: true, offset: 0 },
    { name: "front-near", x: 57, y: -116, far: false, hind: false, offset: Math.PI },
  ].map((leg): LegPose => {
    const upperLength = (leg.hind ? 49 : 52) * LEG_LENGTH_SCALE;
    const lowerLength = (leg.hind ? 54 : 57) * LEG_LENGTH_SCALE;
    let a = leg.hind ? -.14 : -.09, bend = leg.hind ? .22 : .1;
    if (running) {
      const swing = Math.sin(beat + leg.offset);
      a += swing * gait * .38;
      bend += Math.max(0, Math.cos(beat + leg.offset)) * gait * (leg.hind ? .42 : .34);
    }
    a += leg.hind ? -crouch * .58 : crouch * .52;
    bend += crouch * (leg.hind ? 1 : -.85);
    if (rest) { a += leg.hind ? -.6 : .37; bend += leg.hind ? .9 : -.55; }
    if (!leg.hind && !leg.far && reach > .05) {
      a -= reach * (gesture === "highfive" ? 2.45 : gesture === "wave" ? 2 : 1.65);
      bend -= reach * .52;
      if (gesture === "wave") bend += Math.sin(phase * 9) * reach * .2;
    }
    const upper = { x: leg.x, y: leg.y };
    let knee = step(upper, upperLength, a);
    let foot = step(knee, lowerLength, a + bend);
    if (!rest && crouch < .01 && (leg.hind || leg.far || reach < .05)) {
      // Plant each foot during the support half of a stride. The other half
      // follows a low arc; inverse kinematics keeps the limb lengths fixed.
      const cycle = ((beat + leg.offset) / (Math.PI * 2) % 1 + 1) % 1;
      const stride = running ? 22 * LEG_LENGTH_SCALE * gait : 0;
      const swing = cycle < .5 ? cycle * 2 : (cycle - .5) * 2;
      const target = { x: upper.x + (cycle < .5 ? 1 - swing * 2 : -1 + swing * 2) * stride,
        y: -10 - BODY_LOWERING - (running && cycle >= .5 ? Math.sin(swing * Math.PI) * 16 * LEG_LENGTH_SCALE * gait : 0) };
      const dx = target.x - upper.x, dy = target.y - upper.y;
      const distance = clamp(Math.hypot(dx,dy),Math.abs(upperLength-lowerLength)+.001,upperLength+lowerLength-.001);
      const direction = Math.atan2(dx,dy);
      const angle = direction + (leg.hind ? 1 : -1) * Math.acos(clamp((upperLength**2+distance**2-lowerLength**2)/(2*upperLength*distance),-1,1));
      knee = step(upper,upperLength,angle);
      foot = { x: upper.x + Math.sin(direction)*distance, y: upper.y + Math.cos(direction)*distance };
    }
    return { ...leg, upper, knee, foot, upperLength, lowerLength };
  });
  // A chain of equal, rigid links gives the tail an upward hook without scaling.
  const tail: Point[] = [{ x: -95, y: -133 }];
  const angles = [-2.4, -2.75, -3.1, -3.4, -3.75, -4.1];
  angles.forEach((angle, i) => tail.push(step(tail[i], 20, angle + (reduced ? 0 : Math.sin(phase * 1.6 + i * .35) * .09))));
  return {
    clip: reduced ? "Idle" : gesture === "highfive" ? "HighFive" : gesture === "wave" ? "Wave" : running ? gait > .6 ? "Run" : "Walk" : crouch > .1 ? "PlayBow" : pose.action === "butterfly" && reach > .2 ? "Pounce" : rest ? Math.sin(phase * .7) > .3 ? "Groom" : "Rest" : reach > .15 ? "Sniff" : "Idle",
    body, tilt: bow, headAngle: reduced ? 0 : -pose.lookY * .13 + (rest ? Math.sin(phase * 1.5) * .08 : 0),
    joints, tail, blink: !reduced && phase % 4.7 > 4.52, phase,
  };
}

const bodyPath = new Path2D("M-101-130C-101-170-76-189-39-189C-12-190 11-180 47-178C48-193 57-203 72-198C90-192 105-170 99-148C95-128 87-115 79-105C73-94 59-85 39-84C13-82-9-87-24-94C-41-91-57-80-72-75C-86-78-101-103-101-130Z");
const headPath = new Path2D("M-43-5C-45-27-32-43-8-43C12-46 32-37 40-20C46-7 44 14 31 25C20 37-1 40-20 31C-36 25-42 12-43-5Z");
const earBack = new Path2D("M-12-36C-14-46-9-67-2-70C5-69 17-49 20-37Z");
const earFront = new Path2D("M-40-18C-44-35-44-65-38-68C-31-68-15-51-10-39C-24-40-34-31-40-18Z");

function outline(g: CanvasRenderingContext2D, path: Path2D, fill: string | CanvasGradient, line: string, width = 1.35) {
  // Overlapping filled shapes form one continuous silhouette. Outlining each
  // part would expose the shoulder, hip and knee like a mechanical skeleton.
  g.fillStyle = fill; g.fill(path);
}
function ellipse(g: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, color: string) {
  g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fillStyle = color; g.fill();
}

function coat(g: CanvasRenderingContext2D, p: VisitPalette, part: "body" | "head") {
  const path = part === "body" ? bodyPath : headPath;
  g.save(); g.clip(path);
  if (p.pattern === "bicolor") {
    g.fillStyle = p.patch;
    if (part === "body") { const patch = new Path2D("M50-175C77-181 105-156 99-131L77-88L34-82C61-112 66-146 50-175Z"); g.fill(patch); }
    else { g.beginPath(); g.moveTo(20,-19); g.bezierCurveTo(13,-8,3,13,-12,30); g.lineTo(45,40); g.lineTo(46,-8); g.closePath(); g.fill(); }
  }
  if (p.pattern === "calico") {
    const blobs = part === "body" ? [[-68,-151,36,43],[-2,-175,26,25],[7,-110,28,29]] : [[-29,-26,24,28],[22,-29,24,25]];
    blobs.forEach(([x,y,rx,ry],i) => ellipse(g,x,y,rx,ry,i % 2 ? p.patchB ?? p.fur : p.patchA ?? p.patch));
  }
  if (p.pattern === "tabby") {
    g.fillStyle = p.stripe;
    const stripes = part === "body" ? [-70,-44,-17,9] : [-25,-7,11];
    stripes.forEach((x,i) => {
      g.beginPath();
      if (part === "body") { g.moveTo(x-6,-194); g.quadraticCurveTo(x+10,-164,x+2,-130-i%2*13); g.quadraticCurveTo(x+23,-160,x+9,-192); }
      else { g.moveTo(x-5,-46); g.quadraticCurveTo(x+4,-28,x+5,-20); g.quadraticCurveTo(x+11,-32,x+4,-46); }
      g.closePath(); g.fill();
    });
  }
  if (p.mask && part === "head") {
    const mask = g.createRadialGradient(16,6,8,11,2,45);
    mask.addColorStop(0,p.mask); mask.addColorStop(.55,p.mask); mask.addColorStop(1,`${p.mask}00`);
    g.fillStyle = mask; g.fillRect(-45,-45,90,90);
  }
  // Project stored spherical UV markings onto the visible side of the illustration.
  for (const spot of p.spots.filter(s => s.part === part)) {
    const u = ((spot.x % 1) + 1) % 1, v = clamp(spot.y);
    const longitude = (u - .25) * Math.PI * 2;
    if (Math.cos(longitude) < -.15) continue;
    const cx = part === "body" ? -1 : 0, cy = part === "body" ? -138 : -2;
    const rx = part === "body" ? 100 : 42, ry = part === "body" ? 55 : 40;
    g.save(); g.globalAlpha = clamp(spot.opacity ?? 1);
    g.translate(cx + Math.sin(longitude) * rx * Math.sin(v * Math.PI), cy - Math.cos(v * Math.PI) * ry);
    g.rotate((spot.rotation || 0) * Math.PI / 180);
    ellipse(g,0,0,Math.max(1,spot.rx * rx * Math.PI * Math.max(.25,Math.cos(longitude))),Math.max(1,spot.ry * ry * Math.PI),spot.color);
    g.restore();
  }
  g.restore();
}

function drawLeg(g: CanvasRenderingContext2D, leg: LegPose, p: VisitPalette) {
  const { upper: a, knee: b, foot: c } = leg;
  const widths = leg.hind ? [15,16,11] : [14,15,11];
  const normal = (from: Point, to: Point, width: number) => {
    const length = Math.hypot(to.x-from.x,to.y-from.y);
    return { x: (to.y-from.y)/length*width, y: -(to.x-from.x)/length*width };
  };
  const n0=normal(a,b,widths[0]), n1=normal(a,c,widths[1]), n2=normal(b,c,widths[2]);
  const path=new Path2D();
  path.moveTo(a.x+n0.x,a.y+n0.y);
  path.bezierCurveTo(a.x+n0.x,a.y+25,b.x+n1.x,b.y+n1.y,c.x+n2.x,c.y+n2.y);
  path.bezierCurveTo(c.x+18,c.y+3,c.x+18,c.y+12,c.x+3,c.y+12);
  path.bezierCurveTo(c.x-13,c.y+12,c.x-16,c.y+9,c.x-n2.x,c.y-n2.y);
  path.bezierCurveTo(b.x-n1.x,b.y-n1.y,a.x-n0.x,a.y+25,a.x-n0.x,a.y-n0.y); path.closePath();
  const fur=leg.far ? mixHex(p.fur,"#24201d",.12) : p.fur;
  const shade=g.createLinearGradient(a.x,a.y,c.x,c.y+10);
  shade.addColorStop(0,fur); shade.addColorStop(.42,fur);
  shade.addColorStop(1,p.leg ?? (p.pattern==="bicolor" ? p.patch : fur));
  outline(g,path,shade,p.line,.85);
}

export function drawVisitCat(g: CanvasRenderingContext2D, rig: CatRig, p: VisitPalette, facing: number, lookX: number) {
  g.save(); g.translate(rig.body.x,rig.body.y); g.rotate(rig.tilt); g.scale(facing,1);
  g.lineJoin="round"; g.lineCap="round";
  // Tail is a smooth stroke through the rigid chain, behind the rump.
  const tail=new Path2D(); tail.moveTo(rig.tail[0].x,rig.tail[0].y);
  for(let i=1;i<rig.tail.length-1;i++)tail.quadraticCurveTo(rig.tail[i].x,rig.tail[i].y,(rig.tail[i].x+rig.tail[i+1].x)/2,(rig.tail[i].y+rig.tail[i+1].y)/2);
  tail.lineTo(rig.tail.at(-1)!.x,rig.tail.at(-1)!.y);
  g.strokeStyle=p.line;g.lineWidth=24;g.stroke(tail);g.strokeStyle=p.tail??p.fur;g.lineWidth=22;g.stroke(tail);
  rig.joints.filter(l=>l.far).forEach(l=>drawLeg(g,l,p));
  rig.joints.filter(l=>!l.far).forEach(l=>drawLeg(g,l,p));
  outline(g,bodyPath,p.fur,p.line);coat(g,p,"body");
  g.save();g.translate(94,-166);g.rotate(rig.headAngle);
  outline(g,earBack,p.ear??p.fur,p.line);
  outline(g,headPath,p.fur,p.line);coat(g,p,"head");
  outline(g,earFront,p.ear??p.fur,p.line);
  if(!p.ear){const inner=new Path2D("M-38-33L-36-57Q-23-44-20-39Z");g.fillStyle=p.inner;g.globalAlpha=.6;g.fill(inner);g.globalAlpha=1;}
  // Mirroring the body never swaps the user's left and right eye colors.
  const eyes=facing>0?[p.eye,p.eye2]:[p.eye2,p.eye];
  if(rig.blink){g.strokeStyle=p.line;g.lineWidth=2;g.beginPath();g.moveTo(-2,1);g.quadraticCurveTo(9,7,19,0);g.moveTo(27,-1);g.quadraticCurveTo(34,5,40,-2);g.stroke();}
  else {
    ellipse(g,8,-2,14.3,17.2,eyes[0]);ellipse(g,34,-4,9.3,14.7,eyes[1]);
    const shift=clamp(lookX*facing,-1,1)*2;
    ellipse(g,10+shift,-2,5.1,13.2,"#10110f");ellipse(g,36+shift,-4,3.8,11.4,"#10110f");
  }
  g.fillStyle=p.pattern==="point"?"#d7c6bb":mixHex(p.line,"#efb0b1",.5);
  g.beginPath();g.moveTo(27,17);g.lineTo(33,16);g.lineTo(30,20);g.closePath();g.fill();
  g.strokeStyle=p.line;g.lineWidth=.9;g.beginPath();g.moveTo(30,20);g.quadraticCurveTo(28,25,24,23);g.stroke();
  g.strokeStyle=p.whisker;g.lineWidth=1.05;
  for(let i=0;i<3;i++){g.beginPath();g.moveTo(5,18+i*4);g.lineTo(-27,13+i*9);g.stroke();}
  g.restore();g.restore();
}
