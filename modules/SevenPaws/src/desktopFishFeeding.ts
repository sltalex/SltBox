import type { SevenPawsPet } from './pet/sevenPaws';
import type { DesktopNotices } from './desktopNotices';
import { onRuntime } from './runtimeBridge';
import { runtimePaused } from './runtimePolicy';
import { getSocial, submitSocial, type SocialState } from './socialBridge';

const HUNGER_PER_FISH = 10;
const FULL = 100;

type Food = { hunger: number; fish: number };
type Hold = { pointer: number; food?: Food };

function availableFood(state?: SocialState): Food | string {
  if (!state?.connected || !state.me?.care) return '请先登录 Box 并等待猫咪同步。';
  if (state.capabilities?.feed_fish !== true) return '当前猫咪服务暂不支持喂鱼干。';
  return { hunger: state.me.care.hunger, fish: state.me.coins ?? 0 };
}

function stopReason(food: Food) {
  if (food.hunger >= FULL) return '小猫吃饱啦！';
  if (food.fish < 1) return '鱼干不够啦，小猫还没吃饱。';
  return '';
}

export function bindDesktopFishFeeding(stage: HTMLElement, scene: SevenPawsPet, notices: DesktopNotices) {
  const bar = document.createElement('progress');
  bar.className = 'fish-feeding-progress';
  bar.setAttribute('aria-label', '小猫饱食度');
  bar.max = FULL;
  bar.hidden = true;
  stage.append(bar);

  let checking = false;
  let armed = false;
  let submitting = false;
  let closed = false;
  let generation = 0;
  let hold: Hold | undefined;
  let frame = 0;
  let hideBar = 0;
  let lastFishAt = 0;

  const canFeed = () => scene.canFeedFish() && !document.body.classList.contains('visit-away');
  const notify = (text: string) => {
    notices.removeWhere(item => item.key === 'fish-feeding');
    notices.push({ key: 'fish-feeding', source: 'local', text, priority: 3, expiresAt: Date.now() + 8000 });
  };

  function release() {
    if (!hold) return;
    const id = hold.pointer;
    hold = undefined;
    if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    cancelAnimationFrame(frame);
    bar.hidden = true;
    scene.stopFishFeeding();
  }

  function cancel() {
    generation++;
    checking = false;
    armed = false;
    stage.classList.remove('fish-feeding-armed');
    clearTimeout(hideBar);
    bar.hidden = true;
    release();
  }

  function endFeeding(message: string, full = false) {
    cancel();
    notices.removeWhere(item => item.key === 'pet-needs');
    if (full && canFeed()) {
      bar.value = FULL;
      bar.hidden = false;
      hideBar = window.setTimeout(() => { bar.hidden = true; }, 650);
    }
    notify(message);
  }

  async function finishFish(active: Hold) {
    submitting = true;
    try {
      const id = await submitSocial('feed_fish');
      // The Box command queue retries network failures and expires commands after two minutes.
      const deadline = Date.now() + 125_000;
      while (!closed && Date.now() < deadline) {
        const snapshot = await getSocial().catch(() => undefined);
        const result = snapshot?.fish_feeding_results?.[id] ??
          (snapshot?.result_id === id ? snapshot.result_message : undefined);
        if (result && result !== '操作成功') {
          endFeeding(result);
          return;
        }
        if (result && snapshot?.connected) {
          const food = availableFood(snapshot);
          if (typeof food === 'string') { endFeeding(food); return; }
          const reason = stopReason(food);
          if (reason) { endFeeding(reason, food.hunger >= FULL && hold === active); return; }
          if (hold === active) startFish(active, food);
          return;
        }
        await new Promise(resolve => window.setTimeout(resolve, 500));
      }
      if (!closed) endFeeding('暂未确认喂食结果，请在 Box 中查看鱼干余额。');
    } catch (error) {
      if (!closed) endFeeding(typeof error === 'string' ? error : error instanceof Error ? error.message : '喂食失败，请重试。');
    } finally {
      lastFishAt = Date.now();
      submitting = false;
    }
  }

  function update() {
    const active = hold;
    if (!active?.food) return;
    const state = canFeed() ? scene.fishFeedingProgress() : null;
    if (!state) { cancel(); return; }
    const remaining = Math.min(HUNGER_PER_FISH, FULL - active.food.hunger);
    // Keep the final mark for the server's confirmation that the cat is full.
    bar.value = active.food.hunger + remaining * Math.min(.95, state.progress);
    bar.style.left = `${Math.min(.85, Math.max(.15, state.x)) * 100}%`;
    bar.style.top = `${Math.min(.9, Math.max(.05, state.y)) * 100}%`;
    if (state.progress >= 1) { void finishFish(active); return; }
    frame = requestAnimationFrame(update);
  }

  function startFish(active: Hold, food: Food) {
    if (!canFeed()) { cancel(); return; }
    if (!scene.startFishFeeding()) {
      endFeeding('当前外观暂不支持吃鱼干动作。');
      return;
    }
    active.food = food;
    bar.hidden = false;
    update();
  }

  async function beginHold(active: Hold) {
    const state = await getSocial().catch(() => undefined);
    if (hold !== active) return;
    const food = availableFood(state);
    if (typeof food === 'string') { endFeeding(food); return; }
    const reason = stopReason(food);
    if (reason) { endFeeding(reason); return; }
    startFish(active, food);
  }

  stage.addEventListener('pointerdown', event => {
    if (!armed || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!canFeed()) { cancel(); return; }
    if (hold || submitting || !scene.pickHead(event.clientX, event.clientY)) return;
    const active: Hold = { pointer: event.pointerId };
    hold = active;
    try { stage.setPointerCapture(active.pointer); } catch { /* The global mouse-up event also ends the hold. */ }
    notices.removeWhere(item => item.key === 'fish-feeding');
    void beginHold(active);
  }, true);
  stage.addEventListener('pointermove', event => {
    if (!armed) return;
    event.stopImmediatePropagation();
    if (event.pointerId === hold?.pointer && !(event.buttons & 1)) release();
  }, true);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stage.addEventListener(type, event => { if (event.pointerId === hold?.pointer) release(); });
  }
  window.addEventListener('blur', release);
  window.addEventListener('keydown', event => { if (event.key === 'Escape') cancel(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });
  const stopRuntime = onRuntime(status => { if (runtimePaused(status)) cancel(); });
  window.addEventListener('pagehide', () => { closed = true; cancel(); stopRuntime(); }, { once: true });

  return {
    cancel,
    release,
    suppressFishNotice: () => submitting || Date.now() - lastFishAt < 4000,
    async arm() {
      if (checking || armed) return;
      if (submitting) { notify('正在同步上一次喂食，请稍等。'); return; }
      if (!canFeed()) { notify('请在猫咪可互动时喂鱼干。'); return; }
      checking = true;
      const ticket = ++generation;
      try {
        const state = await getSocial();
        if (ticket !== generation || !canFeed()) return;
        const food = availableFood(state);
        const reason = typeof food === 'string' ? food : stopReason(food);
        if (reason) { notify(reason); return; }
        armed = true;
        stage.classList.add('fish-feeding-armed');
        notify('按住猫咪，一直喂到吃饱。');
      } catch {
        if (ticket === generation) notify('暂时无法读取鱼干余额，请稍后重试。');
      } finally {
        if (ticket === generation) checking = false;
      }
    },
  };
}
