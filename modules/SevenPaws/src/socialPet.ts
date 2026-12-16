import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { SevenPawsPet } from "./pet/sevenPaws";
import { getSocial, submitSocial, type SocialState } from "./socialBridge";
import type { AppSettings, CustomCat } from "./types";
import { setVisitActivityState } from "./visitActivity";
import { gatheringKey, homeVisitRoster, visitingAway } from "./visitState";
import type { CatInput } from "./types";
import { VisitScene } from "./visitScene";
import { PetAdornments } from "./petAdornments";
import "./care.css";
import { FxLayer } from './pet/fxLayer';
import { transitionEffects } from './pet/effectCatalog';
import { onRuntime } from './runtimeBridge';
import { runtimePaused } from './runtimePolicy';
import type { DesktopNotices } from './desktopNotices';

export function startSocialPresentation(scene: SevenPawsPet, notices: DesktopNotices, suppressFishNotice: () => boolean) {
  const teleportHost = document.createElement('div');
  teleportHost.style.cssText='position:absolute;top:var(--social-headroom,84px);right:0;bottom:0;left:0;pointer-events:none;z-index:20';
  document.body.append(teleportHost);
  const teleport = new FxLayer(teleportHost);
  const stopTeleportRuntime=onRuntime(status=>teleport.setPaused(runtimePaused(status)));
  let departing = false, departed = false, transitionVersion = 0;
  const label = document.createElement("div"); label.className = "social-pet-label"; label.hidden = true; document.body.append(label);
  const seen = new Set<string>();
  const seenSettingsNotices = new Map<string, number>();
  const adornmentHost = document.createElement("div"); adornmentHost.className = "home-pet-adornments"; document.body.append(adornmentHost);
  const adornments = new PetAdornments(adornmentHost);
  let accountKey = "";
  let firstSnapshot = true;
  let state: SocialState | undefined;
  let received = Date.now();
  let stopped = false;
  let polling = false;
  let needReminderAt = 0;
  let visitReadyKey = "";
  let visitReadyAt = 0;
  let unlistenVisit: (() => void) | undefined;
  void listen<{ key: string; ready: boolean }>("visit-presentation", event => {
    visitReadyKey = event.payload.ready ? event.payload.key : "";
    visitReadyAt = performance.now();
    update();
  }).then(unlisten => { if (stopped) unlisten(); else unlistenVisit = unlisten; });
  const poll = async () => {
    if (polling || stopped) return;
    polling = true;
    try {
      const next = await getSocial();
      if (next.server_time !== state?.server_time) received = Date.now();
      state = next;
      if (!state.connected) notices.removeWhere(item => item.source === 'social');
      if (state.me && accountKey !== state.me.user_id) {
        accountKey=state.me.user_id; seen.clear(); firstSnapshot=true;needReminderAt=0;
        notices.removeWhere(item => item.source === 'social');
        try { for(const id of JSON.parse(localStorage.getItem(`pet-seen-${accountKey}`) ?? "[]")) seen.add(String(id)); } catch { /* Invalid local cache starts fresh. */ }
      }
      const now = Date.now();
      for (const [id, expiresAt] of seenSettingsNotices)
        if (expiresAt <= now) seenSettingsNotices.delete(id);
      const settingsNotices = Array.isArray(state.settings_notices) ? state.settings_notices : [];
      for (const notice of settingsNotices) {
        if (!notice || !/^[0-9a-f]{32}$/i.test(notice.id) || typeof notice.text !== 'string' ||
            !notice.text.trim() || !Number.isFinite(notice.expires_at) || notice.expires_at <= now ||
            seenSettingsNotices.has(notice.id)) continue;
        seenSettingsNotices.set(notice.id, notice.expires_at);
        notices.push({
          key: 'settings:' + notice.id, source: 'local', text: notice.text,
          priority: 4, expiresAt: notice.expires_at,
        });
      }
      const visitor = state.me;
      const care=visitor?.care;
      scene.setCare(state.connected && care ? care : null);
      adornments.update(state.connected ? visitor : null);
      if(state.connected && care && Date.now()>needReminderAt && (care.hunger<=25 || care.mood<=30)) {
        notices.push({ key:'pet-needs', source:'social', expiresAt:Date.now()+30_000,
          text:care.hunger<=25?'肚子有点饿啦，想吃小鱼饭或鱼干':'想和你玩一会儿毛线球' });
        needReminderAt=Date.now()+600000;
      }
      for (const e of state.connected ? [...state.events ?? []].reverse() : []) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        const age=(state.server_time ?? 0)-Number(e.created_at);
        if ((!firstSnapshot || age<30) && age<604800) {
          const descriptions: Record<string,string> = {
            gift:`${e.sender_name ?? "另一只小猫"}送来了 3 鱼干`,
            water_reply:`${e.sender_name ?? "另一只小猫"}回复：已经喝水啦 💧`,
            water_clink:`${e.sender_name ?? "另一只小猫"}和你碰了杯 💧`,
            visit_start:`${e.sender_name ?? "另一只小猫"}来串门啦`,
            party_start: "小猫开始聚会啦！",
            party_home: "小猫回家啦。",
            party_hungry: "肚子饿啦，小猫回家了。",
            focus_start:`和${e.sender_name ?? "另一只小猫"}开始一起专注`,
            focus_done:"专注完成！+10 鱼干，+15 经验", feed:"开饭啦！+10 经验", feed_fish:"鱼干真好吃！+5 经验", play:"毛线球真好玩！+5 经验",
            reward_2:"升到 Lv.2！解锁开心转圈",reward_3:"升到 Lv.3！获得贴心伙伴名牌",reward_5:"升到 Lv.5！获得爱心环绕特效"
          };
          if(descriptions[e.kind] && (e.kind !== 'feed_fish' || !suppressFishNotice()) &&
            (e.recipient===state.me?.user_id || e.sender===e.recipient))
            notices.push({ key:'social:'+e.id, source:'social', text:descriptions[e.kind], priority:2, expiresAt:Date.now()+60_000 });
        }
        if (age>8 || age<0) continue;
        if(['feed','play','celebrate'].includes(e.kind) && e.sender===visitor?.user_id) scene.performSocial(e.kind,Math.min(age,1.2));
        if (e.kind === "wave" || e.kind === "highfive") {
          const incoming=state.sessions?.find(s=>s.kind==='visit' && s.status==='active' && s.recipient===state?.me?.user_id);
          scene.performSocial(e.kind,Math.min(age,1.2),incoming?-1:1);
        }
      }
      if(state.connected) {
        firstSnapshot=false;
        try { localStorage.setItem(`pet-seen-${accountKey}`,JSON.stringify([...seen].slice(-100))); } catch { /* Private storage may be unavailable. */ }
      }
      if (seen.size > 200) { const keep = [...seen].slice(-100); seen.clear(); keep.forEach(id => seen.add(id)); }
      update();
    } catch { state = undefined; adornments.update(null); update(); }
    finally { polling = false; }
  };
  function update() {
    const now = (state?.server_time ?? 0) + (Date.now() - received) / 1000;
    const roster = homeVisitRoster(state, now);
    const party = !!state?.party?.id;
    const away = visitingAway(state, now);
    const key = roster.length > 1 ? gatheringKey(state) : "";
    setVisitActivityState(state, now);
    const presented = !!key && key === visitReadyKey && performance.now() - visitReadyAt < 3000;
    if (party) { departing = false; departed = false; transitionVersion++; teleport.clear(); }
    if (!party && away && !departing && !departed) {
      departing = true;
      const version = ++transitionVersion;
      teleport.play(transitionEffects.departure, [-.3,-.375,1.6,1.7], () => {
        if (stopped || version !== transitionVersion) return;
        departed = true; departing = false; update();
      });
    } else if ((party || !away) && (departing || departed)) {
      transitionVersion++; departing=false; departed=false; teleport.clear();
    }
    scene.setVisitHidden(!party && ((away && departed) || presented), !party && away && departed);
    document.body.classList.toggle("visit-party", party);
    document.body.classList.toggle("visit-away", !party && (away || roster.length > 1));
    if (!state?.connected) { label.hidden = true; return; }
    const focus = state.sessions?.find(s => s.kind === "focus" && s.status === "active" && s.expires_at > now);
    const visit = state.sessions?.find(s => s.kind === "visit" && s.status === "active" && s.expires_at > now);
    const current = focus ?? visit;
    label.hidden = !current;
    if (current) {
      const sec = Math.max(0, Math.ceil(current.expires_at - now));
      label.textContent = `${current.kind === "focus" ? "一起专注" : "串门中"} ${Math.floor(sec/60)}:${(sec%60).toString().padStart(2,"0")}`;
    }
  }
  const interval = setInterval(() => { void poll(); },1000);
  const timer = setInterval(update,500);
  window.addEventListener("beforeunload", () => { stopped = true; transitionVersion++; stopTeleportRuntime(); teleport.destroy(); teleportHost.remove(); clearInterval(interval); clearInterval(timer); unlistenVisit?.(); adornments.destroy(); adornmentHost.remove(); });
  void poll();
}

export async function bootGuest(stage: HTMLDivElement) {
  document.body.classList.add("social-visit");
  let scene: VisitScene | undefined;
  let sceneKey = "";
  let state: SocialState | undefined;
  let serverTime = 0, received = performance.now();
  let stopped = false, polling = false;
  const openContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    void invoke("open_pet_context_menu", { ownCat: scene?.isLocalCat(event.clientX, event.clientY) ?? false })
      .catch(error => console.warn("[SevenPaws] 打开右键菜单失败", error));
  };
  document.addEventListener("contextmenu", openContextMenu);
  const now = () => serverTime + (performance.now() - received) / 1000;
  const dispose = () => {
    const key = sceneKey;
    scene?.destroy(); scene = undefined; sceneKey = "";
    if (key) void emit("visit-presentation", { key, ready: false }).catch(() => undefined);
  };
  const poll = async () => {
    if (polling || stopped) return;
    polling = true;
    try {
      state = await getSocial();
      if (state.server_time !== serverTime) { serverTime = state.server_time ?? 0; received = performance.now(); }
      const roster = homeVisitRoster(state, now());
      const party = !!state.party?.id;
      const profiles = (party ? roster.filter(profile => profile.user_id !== state?.me?.user_id) : roster).map(profile => profile.user_id === state?.me?.user_id
        ? { ...profile, care: state.me.care } : profile);
      if (roster.length < 2 || !state.me || (party && !profiles.length)) { dispose(); return; }
      const settings = await invoke<AppSettings>("get_settings");
      const cats = await invoke<CustomCat[]>("get_custom_cats");
      if (stopped || homeVisitRoster(state, now()).length < 2) { dispose(); return; }
      const key = gatheringKey(state);
      if (sceneKey !== key) {
        dispose();
        scene = new VisitScene(stage, profiles, settings, party ? '' : state.me.user_id, cats,
          regions => { void invoke("set_hit_regions", { regions }).catch(() => undefined); });
        sceneKey = key;
      } else scene?.update(profiles, settings, cats);
      await scene?.ready();
      if (stopped || sceneKey !== key || homeVisitRoster(state, now()).length < 2) { dispose(); return; }
      scene?.applyActivity(state, now());
      scene?.applyEvents(state, now());
      if (!stopped && scene) await emit("visit-presentation", { key, ready: true });
    } catch (error) {
      dispose();
      console.warn("Visit presentation waiting for recovery", error);
    } finally { polling = false; }
  };
  const unlistenInput = await listen<CatInput>("cat-input", event => scene?.handleInput(event.payload));
  const unlistenLeave = await listen("cat-party-home", async () => {
    const party = state?.party?.id;
    if (!party) return;
    try { await submitSocial("party_leave", { party }); }
    catch (error) { console.warn("[SevenPaws] 回家操作提交失败", error); }
  }, { target: "guest" });
  const interval = setInterval(() => { void poll(); }, 500);
  const expiry = setInterval(() => { if (homeVisitRoster(state, now()).length < 2) dispose(); }, 250);
  window.addEventListener("beforeunload", () => {
    stopped = true; clearInterval(interval); clearInterval(expiry); unlistenInput(); unlistenLeave(); dispose();
    document.removeEventListener("contextmenu", openContextMenu);
  });
  await poll();
}
