import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { DesktopNotices } from './desktopNotices';

type Opening = { account: string; day: string; server_time: number; ends_at: number; age: number };
type RelayEvent = { text?: string; lease?: string; deadline?: number; clear?: boolean };

export function startSketchNotices(notices: DesktopNotices) {
  let announced = '';
  let closed = false;
  let checking = false;
  let activeLease = '';
  let expiryTimer = 0;
  const open = () => void invoke('open_sketch_relay').catch(() => undefined);
  function push(text: string) {
    notices.removeWhere(item => item.key === 'sketch:result');
    notices.push({ key: 'sketch:result', source: 'local', text, priority: 4, duration: 6000,
      expiresAt: Date.now() + 30_000, onClick: open });
  }

  async function check() {
    if (checking || closed) return;
    checking = true;
    try {
      const slot = await invoke<Opening | null>('sketch_notice');
      if (closed || !slot || !/^\d{4}-\d{2}-\d{2}$/.test(slot.day)) return;
      const key = `sketch:opening:${slot.account}:${slot.day}`;
      const storageKey = `sevenpaws-sketch-opening-v1:${slot.account}`;
      if (key === announced) return;
      try { if (localStorage.getItem(storageKey) === slot.day) return; } catch { /* Deduplicate in memory. */ }
      const remaining = (slot.ends_at - slot.server_time - slot.age) * 1000;
      if (!(remaining > 0)) return;
      notices.removeWhere(item => item.key.startsWith('sketch:opening:') && item.key !== key);
      notices.push({ key, source: 'local', text: '今天的「你比划我猜」开题啦，点这里参加。', priority: 4, duration: 6500,
        expiresAt: Date.now() + remaining, onClick: open, onShow: () => {
          announced = key;
          try { localStorage.setItem(storageKey, slot.day); } catch { /* The current process still deduplicates. */ }
        } });
    } catch { /* Older or offline services will be checked again. */ }
    finally { checking = false; }
  }

  const subscription = listen<RelayEvent>('sketch-notice', ({ payload }) => {
    if (payload.clear) {
      clearTimeout(expiryTimer);
      activeLease = '';
    }
    const delay = (payload.deadline ?? 0) - Date.now();
    if (payload.lease && payload.lease !== activeLease && delay > 0 && delay <= 120_000) {
      clearTimeout(expiryTimer);
      activeLease = payload.lease;
      expiryTimer = window.setTimeout(() => {
        push('这一棒时间到了，正在结算。');
        activeLease = '';
      }, delay);
    }
    if (payload.text) push(payload.text);
  }, { target: 'main' });
  void subscription.catch(() => undefined);
  const timer = window.setInterval(() => void check(), 2000);
  void check();
  window.addEventListener('pagehide', () => {
    closed = true;
    clearInterval(timer);
    clearTimeout(expiryTimer);
    void subscription.then(unlisten => unlisten()).catch(() => undefined);
  }, { once: true });
}
