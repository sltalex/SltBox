import { isWaterQuiet, nextWaterReminder, readWaterLog, waterLogKey, waterReminderKey } from './waterSchedule';
import { invoke } from '@tauri-apps/api/core';
import { loadCloudWaterLog, projectWaterCloud, readWaterCloud, waterCloudCacheKey, type WaterNudge } from './waterCloud';
import './water-reminder.css';

const messages = ['该喝口水啦 💧', '歇一歇，喝口水吧 💧', '小猫提醒你给水杯续一点 💧'];

type Region = [number, number, number, number];

export function startWaterReminder(canShow: () => boolean, refreshRegions: () => void) {
  const bubble = document.createElement('button');
  bubble.type = 'button';
  bubble.className = 'water-reminder-bubble';
  bubble.setAttribute('role', 'status');
  bubble.hidden = true;
  document.body.append(bubble);
  let remindedAt = 0;
  let hideTimer = 0;
  let messageIndex = 0;
  let currentNudge: WaterNudge | undefined;
  const presented = new Map<string, number>();
  let checking = false;

  const hide = () => {
    if (bubble.hidden) return;
    bubble.hidden = true;
    currentNudge = undefined;
    refreshRegions();
  };
  const show = (message: string, nudge?: WaterNudge) => {
    currentNudge = nudge;
    bubble.textContent = message;
    bubble.classList.toggle('water-social-bubble', !!nudge);
    bubble.tabIndex = nudge ? 0 : -1;
    bubble.hidden = false;
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(hide, nudge ? 14_000 : 6500);
    refreshRegions();
  };
  bubble.onclick = () => {
    if (!currentNudge) return;
    hide();
    void invoke('open_water_reminder').catch(error => console.warn('[SevenPaws] 打开喝水提醒失败', error));
  };

  const check = async () => {
    if (!canShow() || document.hidden || document.body.classList.contains('visit-away')) {
      hide();
      return;
    }
    if (checking) return;
    const now = new Date();
    try {
      const stored = Number(localStorage.getItem(waterReminderKey));
      if (stored <= now.getTime()) remindedAt = Math.max(remindedAt, stored || 0);
    } catch { /* storage unavailable */ }
    if (document.querySelector('.pet-toast:not([hidden])')) return;
    checking = true;
    try {
      const remote = await readWaterCloud();
      if (!canShow() || document.hidden || document.body.classList.contains('visit-away')) return;
      const local = readWaterLog();
      const cloud = remote.signedIn ? projectWaterCloud(remote.cloud, remote.pending, now) : null;
      if (currentNudge) {
        const active = cloud?.nudges.find(item => item.id === currentNudge?.id);
        if (!active || (active.snoozed_until ?? 0) > now.getTime() / 1000) hide();
        else return;
      }
      const log = cloud?.log ?? local;
      if (cloud && log) {
        log.lastActionAt = Math.max(log.lastActionAt ?? 0, local?.lastActionAt ?? 0, loadCloudWaterLog()?.lastActionAt ?? 0);
        if (localStorage.getItem('sevenpaws-water-cloud-imported-v1') !== '1' && local) {
          log.prefs = { ...log.prefs, ...local.prefs };
          if (!remote.cloud?.prefs) log.days = local.days;
        }
      }
      const nudge = log && !isWaterQuiet(log.prefs, now)
        ? cloud?.nudges.find(item => {
          const scheduled = item.snoozed_until ?? 0;
          return scheduled <= now.getTime() / 1000 && (presented.get(item.id) ?? -1) < scheduled;
        }) : undefined;
      if (nudge) {
        presented.set(nudge.id, nudge.snoozed_until ?? 0);
        if (presented.size > 100) presented.delete(presented.keys().next().value!);
        show(`${nudge.sender_name} 提醒你喝口水 💧`, nudge);
        return;
      }
      const due = nextWaterReminder(log, remindedAt, now);
      if (due === null || due > now.getTime()) return;
      remindedAt = now.getTime();
      try { localStorage.setItem(waterReminderKey, String(remindedAt)); } catch { /* keep in memory */ }
      show(messages[messageIndex++ % messages.length]);
    } catch (error) {
      console.warn('[SevenPaws] 读取喝水提醒失败', error);
    } finally {
      checking = false;
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== waterLogKey && event.key !== waterCloudCacheKey) return;
    if (!currentNudge) hide();
    void check();
  };
  const timer = window.setInterval(check, 5000);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pagehide', () => {
    window.clearInterval(timer);
    window.clearTimeout(hideTimer);
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', check);
    bubble.remove();
  }, { once: true });
  const hitRegions = (): Region[] => {
    if (bubble.hidden || !currentNudge) return [];
    const rect = bubble.getBoundingClientRect();
    return [[rect.left / innerWidth, rect.top / innerHeight, rect.width / innerWidth, rect.height / innerHeight]];
  };
  return { check, hitRegions };
}
