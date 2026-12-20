import { invoke } from "@tauri-apps/api/core";
import type { AppSettings, CustomCat } from "./types";
import type { VisitInputActivity } from "./visitActivity";
import type { CritterId } from "./pet/critterMotion";
import type { WandState } from './partyWand';
import type { PartyInteractions } from './partyInteractions';
export interface PetCare { experience: number; level: number; level_progress: number; level_goal: number; hunger: number; mood: number; last_play_at: number; badge: string; effect: string; effects?: string[]; effect_palettes?: Record<string, string[]>; impact?: string; cursor?: string; effect_counts?:Record<string,number>; effect_applications?: Partial<Record<CritterId, string>> }
export interface ShopItem { id: string; name: string; price: number; kind: "food" | "toy" | "badge" | "effect" | "impact" | "cursor"; description: string; repeatable?: boolean; max_quantity?: number }
export interface LevelReward { id: string; name: string; level: number; kind: "action" | "badge" | "effect" | "automatic"; description: string }
export interface DesktopPickup {id:string;kind:'power-star'|'coin-spin'|'gem-spin'|'crystal-shard'|'chest-open';slot:number;spawned_at:number;expires_at:number;coins?:number;coins_min?:number;coins_max?:number}
export interface DesktopPickups {unlocked:boolean;next_spawn_at:number;items:DesktopPickup[]}
export interface PetProfile { user_id: string; name: string; username?: string; revision: number; outfit: { coat: string; cats: CustomCat[]; desktop?: Partial<Pick<AppSettings, "renderMode" | "keyboardLayout" | "mouseStyle" | "leftMouse">> }; friend_code?: string; coins?: number; reward_day?: string; care?: PetCare; presence?: "online" | "offline" | "busy"; incoming_visitors?: number; visiting?: boolean; party_id?: string | null; party_size?: number }
export interface PetSession { id: string; kind: "visit" | "focus"; status: "invited" | "active"; sender: string; recipient: string; expires_at: number; other: PetProfile }
export interface PetEvent { id: string; sender: string; recipient: string; sender_name?: string; recipient_name?: string; kind: "gift" | "feed_friend_fish" | "wave" | "highfive" | "feed" | "feed_fish" | "play" | "focus_done" | "visit_start" | "focus_start" | "celebrate" | "reward_2" | "reward_3" | "reward_5"; created_at: number }
export interface SocialState { desktop_pickups?: DesktopPickups; box_session?: string; capabilities?: { feed_fish?: boolean; visit_input?: boolean; party_interactions?: boolean }; visit_roster?: PetProfile[]; input_activity?: VisitInputActivity[]; connected: boolean; message: string; me?: PetProfile; account_wallet?: { initialized: boolean; coins: number; currency: "account_coins" }; inventory?: Record<string,number>; shop?: ShopItem[]; rewards?: LevelReward[]; directory?: PetProfile[]; directory_more?: boolean; directory_search?: string; friends?: PetProfile[]; sessions?: PetSession[]; events?: PetEvent[]; server_time?: number; visit_capacity?: number; result_id?: string; result_message?: string }
export interface SocialState {
  wand?: WandState;
  settings_notices?: { id: string; text: string; expires_at: number }[];
  fish_feeding_results?: Record<string, string>;
  party?: { id: string; joined_at: number; members: PetProfile[]; interactions?: PartyInteractions } | null;
  party_capacity?: number;
  party_interaction_results?: Record<string, string>;
}
interface BoxWebView {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}
const host = new URLSearchParams(location.search).get("box") === "1"
  ? (window as unknown as { chrome?: { webview?: BoxWebView } }).chrome?.webview : undefined;
let session = "";
let sequence = 0;
const requests = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
host?.addEventListener("message", event => {
  const reply = event.data;
  const waiting = requests.get(reply?.id);
  if (!waiting) return;
  requests.delete(reply.id); clearTimeout(waiting.timer);
  if (reply.error) waiting.reject(new Error(reply.error));
  else waiting.resolve(reply.result);
});
function boxRequest<T>(method: string, command?: unknown): Promise<T> {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { requests.delete(id); reject(new Error("Box 响应超时，请重试。")); }, 10000);
    requests.set(id, { resolve: value => resolve(value as T), reject, timer });
    host!.postMessage({ id, method, session, command });
  });
}
export async function getSocial(): Promise<SocialState> {
  const state = host ? await boxRequest<SocialState>("get") : await invoke<SocialState>("get_social");
  if (session !== (state.box_session ?? "")) window.dispatchEvent(new Event("box-account-changed"));
  session = state.box_session ?? "";
  return state;
}
export async function submitSocial(action: string, extra: Record<string, unknown> = {},
  id = crypto.randomUUID().replaceAll("-", "")): Promise<string> {
  const command = { action, operation_id: id, ...extra };
  if (host) await boxRequest("submit", command);
  else await invoke("submit_social", { command });
  return id;
}
