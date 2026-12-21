import { invoke } from '@tauri-apps/api/core';
import { computeAgentBubbleAnchor, type AgentBubbleHeadwearTier } from './bubbleAnchor';

const TOP_NOTICE_MARGIN = 28;

export function desktopBubblePlacement(input: {
  peekEdge?: 'none' | 'left' | 'right';
  stageHeight: number;
  noticesHeight: number;
  renderMode: '2d' | '3d';
  keyboardLayout: string;
  breed: string;
  headphonesOn: boolean;
  plaza3d: boolean;
  plazaSprite2d: boolean;
  headwear: AgentBubbleHeadwearTier;
}) {
  const anchor = computeAgentBubbleAnchor({
    stageHeight: input.stageHeight,
    peekEdge: input.peekEdge ?? 'none',
    is3D: input.renderMode === '3d',
    keyboardLayout: input.keyboardLayout,
    catBreed: input.breed,
    headphonesOn: input.headphonesOn,
    headwear: input.headwear,
    skinProfile: input.plaza3d ? 'plaza_3d' : input.plazaSprite2d ? 'plaza_sprite_2d' : 'cat',
  });
  return {
    bottom: anchor.desiredBottomPx,
    headroom: Math.min(360, Math.max(84, Math.ceil(anchor.desiredBottomPx - input.stageHeight + input.noticesHeight + TOP_NOTICE_MARGIN))),
  };
}

export type Notice = {
  key: string;
  source: 'social' | 'water' | 'local';
  text: string;
  priority?: number;
  duration?: number;
  onClick?: () => void;
  onShow?: () => void;
  expiresAt?: number;
};

export function createDesktopNotices(canShow: () => boolean, refreshRegions: () => void,
  bubblePlacement: (noticesHeight: number) => { bottom: number; headroom: number } = () => ({ bottom: 475, headroom: 84 })) {
  const stack = document.createElement('div');
  stack.className = 'desktop-notice-stack';
  stack.setAttribute('aria-live', 'polite');
  document.body.append(stack);
  const pending: Notice[] = [];
  const active: { notice: Notice; bubble: HTMLButtonElement; until: number }[] = [];
  let appliedHeight = 84;
  let resizing = false;
  let closed = false;
  let muted = false;
  let resizeFrame = 0;

  function measure() {
    if (closed || resizing || !document.body.classList.contains('social-headroom')) return;
    const placement = active.length ? bubblePlacement(stack.scrollHeight) : { bottom: 0, headroom: 84 };
    const bottom = Math.min(placement.bottom, Math.max(0, window.innerHeight - TOP_NOTICE_MARGIN - 24));
    stack.style.bottom = `${bottom}px`;
    stack.style.maxHeight = `${Math.max(0, window.innerHeight - bottom - TOP_NOTICE_MARGIN)}px`;
    const requested = placement.headroom;
    if (requested === appliedHeight) return;
    resizing = true;
    void invoke<number>('set_social_headroom', { height: requested }).then(height => {
      if (!height || closed) return;
      appliedHeight = height;
      document.body.style.setProperty('--social-headroom', `${height}px`);
      refreshRegions();
    }).catch(() => undefined).finally(() => { resizing = false; });
  }

  function scheduleMeasure() {
    if (closed || resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      measure();
      refreshRegions();
    });
  }

  function remove(index: number) {
    active[index].bubble.remove();
    active.splice(index, 1);
    refreshRegions();
  }

  function update() {
    const now = Date.now();
    for (let i = pending.length - 1; i >= 0; i--)
      if ((pending[i].expiresAt ?? Infinity) <= now) pending.splice(i, 1);
    for (let i = active.length - 1; i >= 0; i--)
      if (!canShow() || active[i].until <= now) remove(i);
    const limit = document.body.classList.contains('social-headroom') ? 3 : 1;
    while (canShow() && active.length < limit && pending.length) {
      const notice = pending.shift()!;
      const bubble = document.createElement('button');
      bubble.type = 'button';
      bubble.className = 'water-reminder-bubble';
      bubble.textContent = notice.text;
      bubble.dataset.source = notice.source;
      bubble.classList.toggle('water-social-bubble', !!notice.onClick);
      bubble.tabIndex = notice.onClick ? 0 : -1;
      const entry = { notice, bubble, until: Math.min(now + (notice.duration ?? 4500), notice.expiresAt ?? Infinity) };
      active.push(entry);
      stack.append(bubble);
      bubble.onclick = () => {
        if (!notice.onClick) return;
        const index = active.indexOf(entry);
        if (index >= 0) remove(index);
        notice.onClick();
        update();
      };
      notice.onShow?.();
      refreshRegions();
    }
    measure();
  }

  const timer = window.setInterval(update, 200);
  const observer = new ResizeObserver(scheduleMeasure);
  observer.observe(stack);
  window.addEventListener('pagehide', () => {
    closed = true;
    clearInterval(timer);
    cancelAnimationFrame(resizeFrame);
    observer.disconnect();
    stack.remove();
  }, { once: true });
  return {
    setMuted(next: boolean) {
      if (muted === next) return;
      muted = next;
      if (!muted) return;
      pending.length = 0;
      while (active.length) remove(active.length - 1);
      measure();
    },
    push(item: Notice) {
      if (muted) return;
      if (active.some(entry => entry.notice.key === item.key) || pending.some(entry => entry.key === item.key)) return;
      pending.push(item);
      pending.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      if (pending.length > 12) pending.pop();
      update();
    },
    removeWhere(predicate: (item: Notice) => boolean) {
      for (let i = pending.length - 1; i >= 0; i--)
        if (predicate(pending[i])) pending.splice(i, 1);
      for (let i = active.length - 1; i >= 0; i--)
        if (predicate(active[i].notice)) remove(i);
      measure();
    },
    hitRegions(): [number, number, number, number][] {
      if (!canShow()) return [];
      return active.filter(entry => entry.notice.onClick).map(({ bubble }) => {
        const r = bubble.getBoundingClientRect();
        return [r.left / innerWidth, r.top / innerHeight, r.width / innerWidth, r.height / innerHeight];
      });
    },
  };
}

export type DesktopNotices = ReturnType<typeof createDesktopNotices>;
