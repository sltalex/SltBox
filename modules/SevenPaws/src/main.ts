import "./style.css";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SevenPawsPet } from "./pet/sevenPaws.ts";
import { COATS } from "./pet/coats";
import { ReminderController } from "./reminder.ts";
import { defaultSettings } from "./defaults";
import type { AppSettings, CatInput, CustomCat } from "./types";
import { bootGuest, startSocialPresentation } from "./socialPet";
import { recordVisitInput } from "./visitActivity";
import { setActiveLocale } from '../vendor/kurocat/src/i18n';
import { startWaterReminder } from './waterReminder';
import { onRuntime } from './runtimeBridge';
import { runtimePaused } from './runtimePolicy';
import { createDesktopNotices } from './desktopNotices';
import { startSketchNotices } from './sketchNotices';
import { TeaserWandController } from './teaserWandController';
import type { TeaserWandMenuCommand } from './teaserWandTypes';
import { startDesktopCompanion } from './desktopCompanion';
import { bindDesktopFishFeeding } from './desktopFishFeeding';
import { getSocial, submitSocial } from './socialBridge';
import { createFreeWandTraining } from './freeWandTraining';

const isTauri = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;

const stage = document.getElementById("stage") as HTMLDivElement;
const permNotice = document.getElementById("permNotice") as HTMLDivElement;

let settings: AppSettings = { ...defaultSettings };
let customCats: CustomCat[] = [];
let scene: SevenPawsPet;
let win7Mode = false;
let teaserWand: TeaserWandController | undefined;
let partyDuoVisible = false;
const reminder = new ReminderController();
let lastReminderKey = "";

function syncReminder() {
  const key = `${settings.reminderEnabled}|${settings.reminderText}|${settings.reminderIntervalMinutes}`;
  if (key === lastReminderKey) return;
  lastReminderKey = key;
  reminder.configure(settings.reminderEnabled, settings.reminderText, settings.reminderIntervalMinutes);
}

function bindPointer() {
  const canvas = stage;
  let lastOverHead: boolean | null = null;

  canvas.addEventListener("pointerdown", async (e) => {
    if (e.button !== 0 || teaserWand?.isActive() || partyDuoVisible) return;
    if (scene.pickHead(e.clientX, e.clientY)) return;

    if (!isTauri) return;
    if (win7Mode) {
      await invoke("win7_begin_drag").catch(() => undefined);
      return;
    }
    try {
      await invoke("set_dragging", { dragging: true });
      await getCurrentWindow().startDragging();
    } catch {
      // The window position watcher persists the final position.
    } finally {
      await invoke("set_dragging", { dragging: false });
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const overHead = !!scene.pickHead(e.clientX, e.clientY);
    canvas.style.cursor = overHead ? "pointer" : "default";
    if (win7Mode && overHead !== lastOverHead) {
      lastOverHead = overHead;
      void invoke("win7_set_over_head", { over: overHead });
    }
  });
}

function listenGlobalKeysForDev() {
  if (!new URLSearchParams(location.search).has("localinput")) return;
  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    scene.handleInput({ kind: "keyDown", code: e.code, repeat: false });
  });
  window.addEventListener("keyup", (e) => {
    scene.handleInput({ kind: "keyUp", code: e.code });
  });
  window.addEventListener("wheel", (e) => {
    if (!e.deltaY) return;
    scene.handleInput({ kind: "mouseWheel", delta: e.deltaY < 0 ? 1 : -1 });
  }, { passive: true });
}

function runDemo() {
  const script = ["KeyH", "KeyE", "KeyL", "KeyL", "KeyO", "Space", "KeyC", "KeyA", "KeyT"];
  let step = 0;
  const type = () => {
    const code = script[step++ % script.length];
    scene.handleInput({ kind: "keyDown", code, repeat: false });
    window.setTimeout(() => scene.handleInput({ kind: "keyUp", code }), 100);
    window.setTimeout(type, step % script.length === 0 ? 1800 : 240);
  };
  window.setTimeout(type, 500);
}

async function boot() {
  if (isTauri && new URLSearchParams(location.search).has("guest")) { await bootGuest(stage); return; }
  if (!isTauri) {
    document.documentElement.style.background = "#f6d97a";
    document.body.style.position = "relative";
    document.body.style.width = "660px";
    document.body.style.height = "480px";
    document.body.style.margin = "0";
    document.body.style.boxShadow = "inset 0 0 0 1px rgba(0,0,0,0.35)";
  }

  if (isTauri) {
    await listen('cat-party-home', async () => {
      try {
        const state = await getSocial();
        const party = state.party?.id;
        if (party) await submitSocial('party_leave', { party });
      } catch (error) { console.warn('[SevenPaws] 回家操作提交失败', error); }
    }, { target: 'main' });
    try {
      settings = await invoke<AppSettings>("get_settings");
    } catch {
      settings = { ...defaultSettings };
    }
    try {
      customCats = await invoke<CustomCat[]>("get_custom_cats");
    } catch {
      customCats = [];
    }
  }

  if (isTauri) {
    win7Mode = await invoke<boolean>("is_win7_mode").catch(() => false);
    if (!win7Mode && await invoke<boolean>("is_deskbox_managed").catch(() => false)) {
      document.body.classList.add("social-headroom");
      void invoke<number>("set_social_headroom", { height: 84 }).then(height => {
        if (height) document.body.style.setProperty("--social-headroom", height + "px");
      }).catch(() => undefined);
    }
    if (win7Mode) {
      void invoke("win7_debug_log", { message: "frontend:win7_mode" }).catch(() => undefined);
    }
  }

  const params = new URLSearchParams(location.search);
  const debugCoat = params.get("previewCoat");
  if (debugCoat && COATS.some((c) => c.id === debugCoat)) settings.coat = debugCoat;

  setActiveLocale('zh-CN');
  let waterRegions = () => [] as [number, number, number, number][];
  try {
    scene = new SevenPawsPet(stage, settings, customCats, (regions) => {
      if (isTauri) void invoke("set_hit_regions", { regions: regions.concat(waterRegions()) });
    }, win7Mode);
  } catch (error) {
    if (isTauri) {
      void invoke("win7_debug_log", { message: `scene:init ${String(error)}` }).catch(() => undefined);
    }
    throw error;
  }
  if (win7Mode) {
    void invoke("win7_debug_log", { message: "frontend:scene_created" }).catch(() => undefined);
  }

  bindPointer();
  listenGlobalKeysForDev();
  syncReminder();
  const canShow = () => scene.canShowReminder() && !document.hidden && !document.body.classList.contains('visit-away');
  const notices = createDesktopNotices(canShow, () => scene.refreshHitRegions(), height => scene.bubblePlacement(height));
  const fishFeeding = bindDesktopFishFeeding(stage, scene, notices);
  const updateDeskScene = (freeWand: boolean) => {
    document.body.classList.toggle('wand-scene', freeWand);
    scene.setDeskSceneActive(freeWand || partyDuoVisible);
  };
  const training = createFreeWandTraining(text => teaserWand?.setTrainingStatus(text));
  const waterReminder = startWaterReminder(canShow, notices);
  const companion = startDesktopCompanion(scene);
  waterRegions = notices.hitRegions;
  const stopWaterRuntimeListener = onRuntime(waterReminder.check);
  window.addEventListener('pagehide', stopWaterRuntimeListener, { once: true });

  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (teaserWand?.isActive()) { teaserWand.stop('manual'); return; }
    fishFeeding.cancel();
    if (isTauri) void invoke("open_pet_context_menu", { ownCat: scene.partyCatZone(event.clientX, event.clientY) !== null ||
      scene.pickHead(event.clientX, event.clientY) !== null })
      .catch(error => console.warn("[SevenPaws] 打开右键菜单失败", error));
    else window.open("settings.html", "_blank", "width=268,height=540");
  });

  if (isTauri) {
    await listen('cat-feed-fish', () => {
      teaserWand?.stop('switch_mode');
      void fishFeeding.arm();
    }, { target: 'main' });
    await listen<TeaserWandMenuCommand>('cat-teaser-wand', event => {
      const command = event.payload;
      if (command.action === 'stop') {
        teaserWand?.stop('manual');
        return;
      }
      if (!scene.canShowReminder() || settings.privacyMode || settings.clickThroughLocked || win7Mode) return;
      fishFeeding.cancel();
      scene.clearInput();
      if (!teaserWand) teaserWand = new TeaserWandController(true, {
        onVisualsUpdate: visuals => scene.setTeaserWandVisuals(visuals),
        onActiveChange: updateDeskScene,
        onStart: training.start,
        onAttempt: training.record,
        onAutoExit: training.stop,
        onWallBonk: () => scene.playWandWallBonk(),
      }, stage);
      void teaserWand.start();
    }, { target:'main' });
    window.addEventListener('pagehide', () => teaserWand?.stop('manual'), { once:true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) teaserWand?.stop('switch_mode');
    });
    const stopTeaserOnRuntime = onRuntime(status => {
      if (runtimePaused(status)) teaserWand?.stop('switch_mode');
    });
    window.addEventListener('pagehide', stopTeaserOnRuntime, { once:true });
    window.addEventListener('cat-party-state', event => {
      if ((event as CustomEvent<boolean>).detail) teaserWand?.stop('switch_mode');
    });
    await listen<{ id: string; ml: number; met: boolean }>('water-desktop-drink', event => {
      const drink = event.payload;
      if (!drink || !/^[a-f0-9]{32}$/.test(drink.id) || !Number.isInteger(drink.ml) ||
          drink.ml < 1 || drink.ml > 20000) return;
      notices.removeWhere(item => item.key === 'water-due');
      notices.push({
        key: 'drink:' + drink.id, source: 'local', priority: 4, expiresAt: Date.now() + 60_000,
        text: '喝了 ' + drink.ml + ' ml 💧' + (drink.met === true ? ' · 今日达标' : ''),
        onShow: () => scene.drink(),
      });
    }, { target: 'main' });
    await listen('cat-teaser-wand-escape', () => teaserWand?.stop('escape'), { target: 'main' });
    await listen<string>('water-cat-snapshot-request', event => {
      if (typeof event.payload !== 'string' || !/^\d{1,10}$/.test(event.payload)) return;
      let dataUrl = '';
      try { dataUrl = scene.captureWaterSnapshot(); }
      catch (error) { console.warn('[SevenPaws] 补水卡截图失败', error); }
      void emitTo('water', 'water-cat-snapshot', { id: event.payload, dataUrl }).catch(() => undefined);
    }, { target: 'main' });
    await listen<CatInput>("cat-input", ({ payload }) => {
      if (teaserWand?.isActive() || partyDuoVisible) return;
      if (payload.kind === 'keyDown' && !payload.repeat && !settings.privacyMode) companion.recordKey();
      if (payload.kind === 'mouseUp' && payload.button.toLowerCase() === 'left') fishFeeding.release();
      scene.handleInput(payload);
      recordVisitInput(payload);
    });
    if (win7Mode) {
      await listen<{ kind: "move" | "down" | "up"; x: number; y: number; button: number }>("win7-pointer", (ev) => {
        const canvas = stage.querySelector("canvas");
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const type = ev.payload.kind === "move" ? "pointermove" : ev.payload.kind === "down" ? "pointerdown" : "pointerup";
        canvas.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: "mouse",
          button: ev.payload.button,
          buttons: ev.payload.kind === "down" ? 1 : 0,
          clientX: rect.left + ev.payload.x * rect.width,
          clientY: rect.top + ev.payload.y * rect.height,
        }));
      });
    }
    await listen<AppSettings>("cat-settings", (ev) => {
      settings = ev.payload;
      scene.applySettings(settings, customCats);
      if (settings.privacyMode || settings.clickThroughLocked) teaserWand?.stop('privacy');
      syncReminder();
    });
    await listen<CustomCat[]>("cat-cats", (ev) => {
      customCats = ev.payload;
      scene.applySettings(settings, customCats);
    });
    await listen<{ trusted: boolean }>("cat-input-status", (ev) => {
      permNotice.classList.toggle("hidden", ev.payload.trusted);
    });
  }

  window.addEventListener("resize", () => {
    scene.refreshHitRegions();
  });

  if (params.get("demo") === "1") runDemo();
  if (!isTauri) (window as unknown as { __pet: SevenPawsPet }).__pet = scene;
  scene.refreshHitRegions();
  if (isTauri && await invoke<boolean>("is_deskbox_managed").catch(() => false)) {
    startSketchNotices(notices);
    startSocialPresentation(scene, notices, fishFeeding.suppressFishNotice, state => {
      if (state?.wand?.round?.mode === 'party' || state?.sessions?.some(session => session.kind === 'visit' && session.status === 'active')) {
        teaserWand?.stop('switch_mode');
      }
      const result = training.update(state);
      if (result) notices.push({ key: 'wand:' + state?.wand?.last_practice?.id, source: 'social', text: result });
    }, active => {
      partyDuoVisible = active;
      document.body.classList.toggle('visit-duo-active', active);
      if (active) fishFeeding.cancel();
      updateDeskScene(teaserWand?.isActive() === true);
    });
  }
}

void boot();
