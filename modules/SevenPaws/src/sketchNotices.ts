import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { DesktopNotices } from './desktopNotices';

type Opening = { account: string; day: string; server_time: number; ends_at: number; age: number; result_day?: string | null };
type RelayEvent = { text?: string; lease?: string; deadline?: number; clear?: boolean };

export function startSketchNotices(notices: DesktopNotices) {
  const announced = new Map<string, string>();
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

  function announce(account: string, day: string, kind: 'opening' | 'gallery', text: string, expiresAt: number) {
    const prefix = `sketch:${kind}:`;
    const key = `${prefix}${account}:${day}`;
    const storageKey = `sevenpaws-sketch-${kind}-v1:${account}`;
    if (announced.get(storageKey) === day) return;
    try { if (localStorage.getItem(storageKey) === day) return; } catch { /* Deduplicate in memory. */ }
    notices.removeWhere(item => item.key.startsWith(prefix) && item.key !== key);
    notices.push({ key, source: 'local', text, priority: 4, duration: 6500, expiresAt, onClick: open, onShow: () => {
      announced.set(storageKey, day);
      try { localStorage.setItem(storageKey, day); } catch { /* The current process still deduplicates. */ }
    } });
  }

  async function check() {
    if (checking || closed) return;
    checking = true;
    try {
      const slot = await invoke<Opening | null>('sketch_notice');
      if (closed || !slot || !/^\d{4}-\d{2}-\d{2}$/.test(slot.day)) return;
      const remaining = (slot.ends_at - slot.server_time - slot.age) * 1000;
      if (!(remaining > 0)) return;
      const expiresAt = Date.now() + remaining;
      if (slot.result_day && /^\d{4}-\d{2}-\d{2}$/.test(slot.result_day)) {
        announce(slot.account, slot.result_day, 'gallery', '「你比划我猜」的画册和结果已公布，点这里查看。', expiresAt);
      }
      if (slot.result_day !== slot.day) announce(slot.account, slot.day, 'opening', '今天的「你比划我猜」开题啦，点这里参加。', expiresAt);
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
