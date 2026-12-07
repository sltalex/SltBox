import type { DesktopPickup,SocialState } from './socialBridge';
export const pickupCoins={'power-star':5,'coin-spin':10,'gem-spin':15,'crystal-shard':20} as const;
export function visiblePickups(state:SocialState,elapsed=0):DesktopPickup[] {
  if(!state.connected||!state.me?.user_id||!state.desktop_pickups)return [];
  const now=(state.server_time??0)+Math.max(0,elapsed);
  return state.desktop_pickups.items.filter(p=>(p.kind==='chest-open'||(p.kind in pickupCoins&&(state.me!.care?.level??0)>=7&&state.desktop_pickups!.unlocked))&&Number.isInteger(p.slot)&&p.slot>=0&&p.slot<12&&Math.min(p.expires_at,p.spawned_at+10800)>now).slice(0,12);
}
export function pickupPosition(slot:number,width:number,height:number,id='') {
  // Jitter is stable per drop: polling never moves a treasure underneath the pointer.
  let seed=2166136261;
  for(const char of `${id}:${slot}`)seed=Math.imul(seed^char.charCodeAt(0),16777619)>>>0;
  const random=()=>{seed=(seed+0x6D2B79F5)>>>0;let n=Math.imul(seed^(seed>>>15),seed|1);n^=n+Math.imul(n^(n>>>7),n|61);return ((n^(n>>>14))>>>0)/4294967296;};
  const cell=width/12,scale=Math.min(.8,cell*.44/88),x=(slot+.25+.5*random())*cell;
  const floor=height-6-24*random();
  return {x,floor,scale,hit:[Math.max(0,x-20*scale),Math.max(0,floor-54*scale),40*scale,54*scale] as [number,number,number,number]};
}
