export const repeatableCritters = ['bat','bird','butterfly','jellyfish','slime'] as const;
export type CritterId = typeof repeatableCritters[number];
export interface MouseAnchor { x:number; y:number; width:number; freeSideX?:number }
export interface CritterMotion { x:number; y:number; flip:boolean; opacity:number }
const tau=Math.PI*2;
const smooth=(x:number)=>{const u=Math.max(0,Math.min(1,x));return u*u*(3-2*u);};

/** Closed paths keep turns continuous; the bird's original beak faces right. */
export function sampleCritter(id:CritterId,time:number,phase:number,mouse:MouseAnchor,index=0):CritterMotion {
  const t=time+phase;
  if(id==='slime')return {x:Math.max(.06,Math.min(.94,mouse.freeSideX??1-mouse.x)),y:Math.min(.94,mouse.y+.025)+Math.sin(index*2.4)*.012,
    flip:false,opacity:1};
  if(id==='jellyfish') {
    // Match the upstream 1.6-second bell cycle: contraction propels, relaxation coasts.
    const beat=time/1.6,whole=Math.floor(beat),u=beat-whole;
    const progress=(whole+.16*u+.84*smooth((u-.04)/.38))*1.6/(44+phase%18);
    const rise=((progress%1)+1)%1;
    return {x:.2+.6*((phase*.173)%1)+.045*Math.sin(t*.19+phase),y:1.25-1.6*rise,flip:false,opacity:1};
  }
  const period=id==='bird'?19+phase%7:id==='bat'?13+phase%6:23+phase%9;
  const a=t*tau/period;
  return {x:.5+(id==='bat'?.38:.36)*Math.sin(a),
    y:(id==='bird'?.31:id==='bat'?.27:.38)+(id==='butterfly'?.23:.17)*Math.sin(a*2+phase*.2),
    flip:id==='bird'&&Math.cos(a)<0,opacity:1};
}

export function equippedCritterCount(id:string,equipped:string[],counts?:Record<string,number>):number {
  if(!equipped.includes(id))return 0;
  const count=counts?.[id];
  return count===undefined?1:Number.isInteger(count)?Math.max(0,Math.min(99,count)):0;
}

export function nightLampAnchor(mouse: MouseAnchor) {
  const slime = sampleCritter('slime', 0, 0, mouse);
  return { x: Math.max(.11, Math.min(.89, slime.x)), y: slime.y - .055 };
}

export function mouseImpactRect(mouse:MouseAnchor,aspect:number):[number,number,number,number] {
  const w=Math.max(.015,mouse.width)*3.3,h=w*aspect*208/288;
  return [mouse.x-w*.5,mouse.y-h*164/208,w,h];
}
