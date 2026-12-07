import "./social.css";
import { defaultEffectPalettes, effectPalette } from "./effectPalette";
import { hasEquipment, equipmentArgs } from "./petEquipment";
import "./care.css";
import { getSocial, submitSocial, type SocialState, type PetSession } from "./socialBridge";
let state: SocialState = { connected: false, message: "正在连接…" };
let pending = "";
let pendingAt = 0;
let lastRender = "";
let receivedAt = Date.now();
let polling = false;
let paletteItem = "";
const paletteDrafts = new Map<string,string[]>();
const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
function button(label: string, action: string, args: Record<string, unknown>, cls = "") {
  const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.className = cls;
  b.disabled = !!pending || !state.connected;
  b.onclick = () => { void send(action, args); }; return b;
}
async function send(action: string, args: Record<string, unknown> = {}) {
  if (pending) return;
  try { pending = await submitSocial(action, args); pendingAt = Date.now(); el("status").textContent = "正在处理…"; render(true); }
  catch (e) { el("status").textContent = String(e); el("status").className = "error"; }
}
function row(title: string, note: string) {
  const r = document.createElement("div"); r.className = "row";
  const head = document.createElement("div"); head.className = "row-head";
  const name = document.createElement("span"); name.className = "row-title"; name.textContent = title;
  const detail = document.createElement("span"); detail.className = "hint"; detail.textContent = note;
  head.append(name, detail); r.append(head); return r;
}
function timer(s: PetSession) {
  const t = document.createElement("span"); t.className = "timer"; t.dataset.deadline = String(s.expires_at); return t;
}
function render(force = false) {
  const key = JSON.stringify([state.me,state.account_wallet,state.inventory,state.shop,state.rewards,state.directory,state.directory_more,state.sessions,state.events,state.visit_capacity,state.connected,pending]);
  if (!force && key === lastRender) return;
  lastRender = key;
  for (const id of ["account", "socialContent", "careSection", "shopSection", "rewardsSection"]) el(id).hidden = !state.me || !state.connected;
  el("sessionSection").hidden = !state.sessions?.length || !state.connected;
  el("eventsSection").hidden = !state.events?.length || !state.connected;
  if (!state.me) return;
  el("petName").textContent = state.me.name; el("friendCode").textContent = state.me.friend_code ?? "";
  el("coins").textContent = String(state.me.coins ?? 0);
  const active = (state.sessions ?? []).filter(s => s.status === "active");
  const visits = active.filter(s => s.kind === "visit");
  const incomingCount = visits.filter(s => s.recipient === state.me!.user_id).length;
  const away = visits.some(s => s.sender === state.me!.user_id);
  const capacity = state.visit_capacity ?? 5;
  el("visitHint").textContent = away ? "小猫正在外出串门，结束后可接待来访。" : `正在接待 ${incomingCount}/${capacity} 只访客。来访期间一起追逐、扑蝶，暂时放下键盘。`;
  renderCare();
  const today = new Date((state.server_time ?? 0) * 1000 + 8 * 3600000).toISOString().slice(0,10);
  (el("daily") as HTMLButtonElement).disabled = !!pending || state.me.reward_day === today;
  el("daily").textContent = state.me.reward_day === today ? "今日奖励已领取" : "领取今日 5 鱼干";
  for (const f of ["nameForm","browseForm"]) for (const b of el(f).querySelectorAll("button")) b.disabled = !!pending;
  const directory = el("directory"); directory.replaceChildren();
  if (!state.directory?.length) { const p = document.createElement("p"); p.className="empty"; p.textContent="暂时没有找到小猫。对方在 Box 开启小猫并登录后会出现在这里。"; directory.append(p); }
  for (const f of state.directory ?? []) {
    const status = f.presence === "offline" ? "离线" : f.visiting ? "外出串门中" : f.incoming_visitors ? `接待中 ${f.incoming_visitors}/${capacity}` : f.presence === "online" ? "在线" : "忙碌 · 陪伴中";
    const r = row(f.name, `${f.username ?? "Box 账号"} · ${status}${f.care ? ` · Lv.${f.care.level}` : ""}`);
    r.dataset.presence = f.presence ?? "offline";
    const actions = document.createElement("div"); actions.className = "actions";
    const args = { target: f.user_id };
    const visit=button("去串门", "visit", args), focus=button("一起专注", "focus", args);
    if(f.presence==='offline') { visit.disabled=focus.disabled=true;visit.title=focus.title="对方尚未上线，可以先送鱼干"; }
    else {
      const alreadyVisiting = visits.some(s => s.sender === state.me!.user_id && s.recipient === f.user_id);
      const reason = alreadyVisiting ? "已在这里串门" : away ? "请先结束当前串门" : incomingCount > 0 ? "请先结束接待，再外出串门" : f.visiting ? "对方正在外出串门" : (f.incoming_visitors ?? 0) >= capacity ? "对方接待已满" : "";
      if (reason) { visit.disabled = true; visit.title = reason; visit.textContent = reason; }
      if (active.some(s => s.kind === "focus")) { focus.disabled = true; focus.title = "请先结束当前双人专注"; }
    }
    actions.append(button("送 3 鱼干", "gift", args),visit,focus);
    if (state.sessions?.some(s => s.status === "active" && s.other.user_id === f.user_id)) actions.append(button("挥爪", "wave", args), button("击掌", "highfive", args));
    r.append(actions); directory.append(r);
  }
  if (state.directory_more) { const p = document.createElement("p"); p.className="hint"; p.textContent="显示前 50 只小猫，可输入账号或名字查找更多。"; directory.append(p); }
  const sessions = el("sessions"); sessions.replaceChildren();
  for (const s of (state.sessions ?? []).filter(s => s.status === "active")) {
    const incoming = s.recipient === state.me.user_id;
    const text = s.kind === "visit" ? (incoming ? "来你桌面串门" : "去对方桌面串门") : "双人专注";
    const r = row(`${s.other.name} · ${text}`, s.kind === "visit" && incoming ? `一起玩耍 · ${incomingCount} 位访客` : "正在陪伴");
    r.append(timer(s));
    const actions = document.createElement("div"); actions.className = "actions";
    actions.append(button(s.kind === "visit" ? incoming ? "结束这次来访" : "回家" : "结束陪伴", "session_end", { session: s.id }, "secondary"));
    r.append(actions); sessions.append(r);
  }
  const events = el("events"); events.replaceChildren();
  for (const e of state.events ?? []) {
    const otherId = e.sender === state.me?.user_id ? e.recipient : e.sender;
    const other = state.directory?.find(f => f.user_id === otherId) ?? state.sessions?.find(s => s.other.user_id === otherId)?.other;
    const descriptions: Record<string,string> = { wave:"一起挥爪", highfive:"一起击掌", feed:"吃了一份小鱼饭 · +10 经验", feed_fish:"吃了一条鱼干 · +5 经验", play:"玩毛线球 · +5 经验", focus_done:"专注完成 · +10 鱼干 / +15 经验", visit_start:"开始串门", focus_start:"开始双人专注", celebrate:"表演开心转圈", reward_2:"Lv.2 解锁开心转圈", reward_3:"Lv.3 获得贴心伙伴称号", reward_5:"Lv.5 获得爱心环绕特效" };
    const text = e.kind === "gift" ? (e.recipient === state.me.user_id ? "送来 3 鱼干" : "收到你的 3 鱼干") : descriptions[e.kind] ?? e.kind;
    const name = e.sender === e.recipient ? state.me.name : other?.name ?? (e.sender === state.me.user_id ? e.recipient_name : e.sender_name) ?? "另一只小猫";
    const date = new Date(Number(e.created_at)*1000).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
    events.append(row(name, `${text} · ${date}`));
  }
  updateTimers();
}
function renderCare() {
  const care = state.me?.care;
  el("careSection").hidden = !care || !state.connected;
  el("shopSection").hidden = !state.shop || !state.connected;
  if (!care) return;
  el("careStats").textContent = `Lv.${care.level}　饱食 ${care.hunger}/100　心情 ${care.mood}/100`;
  const progress = el("experience") as HTMLProgressElement;
  progress.max = care.level_goal; progress.value = care.level_progress;
  el("careHint").textContent = `距离升级还需 ${care.level_goal-care.level_progress} 经验 · 小鱼饭 ${state.inventory?.fish_meal ?? 0} 份 · 鱼干 ${state.me?.coins ?? 0} 条`;
  const actions = el("careActions"); actions.replaceChildren();
  const feed = button("喂一份小鱼饭", "feed", {});
  feed.disabled ||= !(state.inventory?.fish_meal) || care.hunger >= 100;
  feed.title = "消耗 1 份小鱼饭，饱食 +25、心情 +5、经验 +10";
  const feedFish = button("喂一条鱼干", "feed_fish", {});
  feedFish.disabled ||= (state.me?.coins ?? 0) < 1 || care.hunger >= 100;
  feedFish.title = care.hunger >= 100 ? "小猫已经吃饱啦，晚点再喂。" : (state.me?.coins ?? 0) < 1 ? "鱼干不足，可领取每日奖励或完成双人专注。" : "消耗 1 条鱼干，饱食 +10、心情 +2、经验 +5";
  const play = button("玩毛线球", "play", {});
  const remaining = Math.max(0, care.last_play_at+600-(state.server_time ?? 0));
  play.disabled ||= !(state.inventory?.wool_ball) || remaining>0;
  if (remaining>0) play.textContent = `休息 ${Math.ceil(remaining/60)} 分钟后陪玩`;
  actions.append(feed,feedFish,play);
  el("rewardsSection").hidden=!state.connected || !state.rewards;
  const rewards=el("rewards");rewards.replaceChildren();
  for(const reward of state.rewards ?? []) {
    const unlocked=care.level>=reward.level && (state.inventory?.[reward.id] ?? 0)>0;
    const r=row(reward.name,`Lv.${reward.level} · ${unlocked?"已解锁":"未解锁"}`);
    const description=document.createElement("p");description.className="hint";description.textContent=reward.description;r.append(description);
    if(unlocked) {
      if(reward.kind==='automatic') { const note=document.createElement('span');note.textContent='已自动启用';r.append(note); }
      else if(reward.kind==='action') r.append(button("表演", "celebrate", {}));
      else { const equipped=hasEquipment(care,reward.kind,reward.id);r.append(button(equipped?"卸下":"装备","equip",equipmentArgs(care,reward.kind,reward.id),"secondary")); }
    }
    rewards.append(r);
  }
  const shop = el("shop"); shop.replaceChildren();
  const wallet=state.account_wallet;
  el("accountCoins").textContent=wallet?.initialized ? `账户金币余额：${wallet.coins}` : "请先在 Box 水族箱中初始化账户金币钱包。";
  for (const item of state.shop ?? []) {
    const owned = state.inventory?.[item.id] ?? 0;
    const r = row(item.name, `${item.price} 金币${owned ? ` · 已拥有 ${owned}` : ""}`);
    const description = document.createElement("p"); description.className = "hint"; description.textContent = item.description;
    r.append(description);
    const buttons = document.createElement("div"); buttons.className = "actions";
    const buy = button(item.repeatable && owned>0 ? "再买一只" : item.kind !== "food" && owned>0 ? "已拥有" : `${item.price} 金币购买`, "buy", {item:item.id,currency:"account_coins"});
    buy.disabled ||= !wallet?.initialized || wallet.currency!=="account_coins" || wallet.coins<item.price || (!item.repeatable && item.kind !== "food" && owned>0) || ((item.kind==="food" || !!item.repeatable) && owned>=99);
    buttons.append(buy);
    if (owned > 0 && defaultEffectPalettes[item.id]) {
      const configure=document.createElement("button");configure.textContent="配置";configure.className="secondary";
      configure.disabled=!!pending || !state.connected;
      configure.onclick=()=>{paletteItem=paletteItem===item.id?"":item.id;if(!paletteDrafts.has(item.id))paletteDrafts.set(item.id,effectPalette(item.id,care.effect_palettes));render(true);};
      buttons.append(configure);
    }
    if(item.repeatable && owned>0) {
      const count=document.createElement('input');count.type='number';count.min='0';count.max=String(owned);count.step='1';
      count.value=String(hasEquipment(care,'effect',item.id)?care.effect_counts?.[item.id]??1:0);
      count.setAttribute('aria-label',`${item.name}装备数量`);count.className='effect-quantity';
      const apply=button('应用数量','equip',{});
      apply.onclick=()=>{const value=Number(count.value);if(Number.isInteger(value)&&value>=0&&value<=owned)void send('equip',{slot:'effect',item:item.id,count:value});};
      buttons.append(count,apply);
      const unequip=button('卸下','equip',{slot:'effect',item:item.id,count:0},'secondary');
      unequip.disabled ||= !hasEquipment(care,'effect',item.id);
      buttons.append(unequip);
    } else if ((item.kind === "badge" || item.kind === "effect" || item.kind === "impact" || item.kind === "cursor") && owned>0) {
      const equipped = hasEquipment(care,item.kind,item.id);
      buttons.append(button(equipped ? "卸下" : "装备", "equip", equipmentArgs(care,item.kind,item.id),"secondary"));
    }
    r.append(buttons);
    if(paletteItem===item.id && owned>0) {
      const editor=document.createElement("div");editor.className="palette-editor";
      const label=document.createElement("p");label.textContent="从暗部到高光，逐色调整后保存。";editor.append(label);
      const colors=document.createElement("div");colors.className="actions";
      const draft=paletteDrafts.get(item.id)!;
      draft.forEach((value,index)=>{const color=document.createElement("input");color.type="color";color.value=value;color.setAttribute("aria-label",`${item.name} 颜色 ${index+1}`);color.oninput=()=>{draft[index]=color.value;};colors.append(color);});
      editor.append(colors);
      const actions=document.createElement("div");actions.className="actions";
      const save=button("保存颜色","configure_effect",{});
      save.onclick=()=>{void send("configure_effect",{item:item.id,palette:[...draft]});};
      const reset=button("恢复默认","configure_effect",{});
      reset.onclick=()=>{paletteDrafts.set(item.id,effectPalette(item.id));void send("configure_effect",{item:item.id,palette:[]});};
      actions.append(save,reset);editor.append(actions);r.append(editor);
    }
    shop.append(r);
  }
}
function updateTimers() {
  const now = (state.server_time ?? 0) + (Date.now() - receivedAt) / 1000;
  for (const t of document.querySelectorAll<HTMLElement>("[data-deadline]")) {
    const seconds = Math.max(0, Math.ceil(Number(t.dataset.deadline) - now));
    t.textContent = `${Math.floor(seconds / 60).toString().padStart(2,"0")}:${(seconds % 60).toString().padStart(2,"0")}`;
  }
}
el("browseForm").onsubmit = e => { e.preventDefault(); void send("browse", { search: input("browseInput").value.trim() }); };
el("nameForm").onsubmit = e => { e.preventDefault(); if (state.me) void send("profile", { name: input("name").value.trim(), revision: state.me.revision, outfit: state.me.outfit }); };
el("daily").onclick = () => { void send("daily"); };
el("refresh").onclick = () => { void poll(); };
async function poll() {
  if (polling || document.hidden) return;
  polling = true;
  try {
    const next = await getSocial();
    if (next.server_time !== state.server_time) receivedAt = Date.now();
    state = next;
    if (pending && state.result_id === pending) { pending = ""; el("status").textContent = state.result_message ?? "操作完成"; }
    else if (pending && Date.now() - pendingAt > 120000) { pending = ""; el("status").textContent = "操作等待超时，请刷新后确认结果。"; }
    else if (!pending) el("status").textContent = state.message;
    el("status").className = state.connected ? "" : "error"; render();
  } catch (e) { el("status").textContent = String(e); }
  finally { polling = false; }
}
window.addEventListener("box-account-changed", () => {
  pending = ""; pendingAt = 0; lastRender = ""; paletteItem = ""; paletteDrafts.clear();
  input("name").value = ""; input("browseInput").value = "";
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) void poll(); });
setInterval(() => { void poll(); },1000); setInterval(updateTimers,250); void poll();
