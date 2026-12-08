import { invoke } from '@tauri-apps/api/core';
import { listen,type UnlistenFn } from '@tauri-apps/api/event';
import { getSocial,submitSocial,type SocialState,type DesktopPickup } from './socialBridge';
import { visiblePickups,pickupPosition,pickupCoins } from './pickupModel';
import { FxLayer } from './pet/fxLayer';
import * as star from '../vendor/pixelfx/src/fx/pickups/power-star.js';
import * as coin from '../vendor/pixelfx/src/fx/pickups/coin-spin.js';
import * as gem from '../vendor/pixelfx/src/fx/pickups/gem-spin.js';
import * as shard from '../vendor/pixelfx/src/fx/pickups/crystal-shard.js';
import * as collect from '../vendor/pixelfx/src/fx/pickups/collect-burst.js';
import * as chest from '../vendor/pixelfx/src/fx/pickups/chest-open.js';
import './desktopPickups.css';

const modules={'power-star':star,'coin-spin':coin,'gem-spin':gem,'crystal-shard':shard,'chest-open':chest};
const host=document.querySelector<HTMLElement>('#pickups')!;
const layer=new FxLayer(host),pending=new Map<string,{operation:string;at:number}>(),buttons=new Map<string,HTMLButtonElement>();
let state:SocialState={connected:false,message:''},account='',received=0,polling=false,disposed=false,regionsKey='';
let unlisten:UnlistenFn|undefined;
const native=()=> '__TAURI_INTERNALS__' in window;
let ready=!native();
function regions(regions:{id:string;bounds:number[]}[]){
  const key=JSON.stringify(regions);if(key===regionsKey)return;regionsKey=key;
  if(native())void invoke('set_pickup_regions',{regions}).catch(()=>{});
}
function rect(item:DesktopPickup):[number,number,number,number]{
  const {x,floor,scale:baseScale}=pickupPosition(item.slot,host.clientWidth,host.clientHeight,item.id),meta=modules[item.kind].meta;
  const scale=item.kind==='chest-open'?Math.min(baseScale*1.5,(floor-2)/meta.origin[1]):baseScale;
  return [(x-meta.origin[0]*scale)/host.clientWidth,(floor-meta.origin[1]*scale)/host.clientHeight,
    meta.size[0]*scale/host.clientWidth,meta.size[1]*scale/host.clientHeight];
}
async function take(item:DesktopPickup){
  if(pending.has(item.id))return;
  pending.set(item.id,{operation:'',at:Date.now()});
  const {x,floor,scale}=pickupPosition(item.slot,host.clientWidth,host.clientHeight,item.id);
  const center=floor-25*scale,w=112*scale,h=108*scale;
  if(item.kind==='chest-open')layer.play(chest,rect(item));
  else layer.play(collect,[(x-w/2)/host.clientWidth,(center-h*64/108)/host.clientHeight,w/host.clientWidth,h/host.clientHeight]);
  render();
  try{const operation=await submitSocial('collect_pickup',{pickup:item.id});const entry=pending.get(item.id);if(entry)entry.operation=operation;}
  catch {pending.delete(item.id);render();}
}
function render(){
  const live=visiblePickups(state,(Date.now()-received)/1000).filter(p=>!pending.has(p.id)),ids=new Set(live.map(p=>p.id));
  for(const [id,button] of buttons)if(!ids.has(id)){layer.setLoop(id,star,[0,0,0,0],false);button.remove();buttons.delete(id);}
  const hits:{id:string;bounds:number[]}[]=[];
  for(const item of live){
    layer.setLoop(item.id,modules[item.kind],rect(item),true,item.kind==='chest-open');
    let button=buttons.get(item.id);
    if(!button){button=document.createElement('button');button.type='button';button.dataset.pickup=item.id;
      button.setAttribute('aria-label',item.kind==='chest-open'?'打开串门宝箱，获得 10–30 金币':`领取 ${pickupCoins[item.kind]} 金币`);
      button.title='左键点击领取；右键和透明空白处交给桌面';
      button.onclick=()=>void take(item);host.append(button);buttons.set(item.id,button);}
    const [x,y,w,h]=pickupPosition(item.slot,host.clientWidth,host.clientHeight,item.id).hit;
    button.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    hits.push({id:item.id,bounds:[x/host.clientWidth,y/host.clientHeight,w/host.clientWidth,h/host.clientHeight]});
  }
  regions(hits);
}
async function poll(){
  if(polling||disposed||!ready)return;polling=true;
  try{
    const next=await getSocial(),user=next.connected?next.me?.user_id??'':'';
    if(user!==account){account=user;pending.clear();layer.clear();}
    state=next;received=Date.now();
    const active=new Set(next.desktop_pickups?.items.map(p=>p.id)??[]);
    for(const [id,entry] of pending)if(!active.has(id)||(next.result_id===entry.operation&&Date.now()-entry.at>=4600)||Date.now()-entry.at>125000)pending.delete(id);
    render();
  }catch{state={connected:false,message:''};render();}
  finally{polling=false;}
}
const observer=new ResizeObserver(render);observer.observe(host);
const timer=setInterval(()=>{render();void poll();},1000);
document.addEventListener('contextmenu',event=>event.preventDefault());
window.addEventListener('beforeunload',()=>{disposed=true;clearInterval(timer);observer.disconnect();unlisten?.();regions([]);layer.destroy();});
async function start(){
  if(native()){
    unlisten=await listen<string>('desktop-pickup-collect',event=>{
      if(disposed)return;
      const item=visiblePickups(state,(Date.now()-received)/1000).find(item=>item.id===event.payload);
      if(item)void take(item);
    });
    if(disposed){unlisten();return;}
  }
  ready=true;
  await poll();
}
void start();
