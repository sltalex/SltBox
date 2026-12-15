import { isWaterQuiet, nextWaterReminder, readWaterLog, waterLogKey, waterReminderKey } from './waterSchedule';
import { invoke } from '@tauri-apps/api/core';
import { loadCloudWaterLog, projectWaterCloud, readWaterCloud, waterCloudCacheKey } from './waterCloud';
import type { DesktopNotices } from './desktopNotices';
import './water-reminder.css';

const messages = ['该喝口水啦 💧', '歇一歇，喝口水吧 💧', '小猫提醒你给水杯续一点 💧'];

export function startWaterReminder(canShow: () => boolean, notices: DesktopNotices) {
  let remindedAt = 0;
  let messageIndex = 0;
  const presented = new Map<string, number>();
  let checking = false;

  const check = async () => {
    if (checking || !canShow()) return;
    checking = true;
    const now = new Date();
    try {
      const stored = Number(localStorage.getItem(waterReminderKey));
      if (stored <= now.getTime()) remindedAt = Math.max(remindedAt, stored || 0);
      const remote = await readWaterCloud();
      if (!canShow()) return;
      const local = readWaterLog();
      const cloud = remote.signedIn ? projectWaterCloud(remote.cloud, remote.pending, now) : null;
      const log = cloud?.log ?? local;
      if (cloud && log) {
        log.lastActionAt = Math.max(log.lastActionAt ?? 0, local?.lastActionAt ?? 0, loadCloudWaterLog()?.lastActionAt ?? 0);
        if (localStorage.getItem('sevenpaws-water-cloud-imported-v1') !== '1' && local) {
          log.prefs = { ...log.prefs, ...local.prefs };
          if (!remote.cloud?.prefs) log.days = local.days;
        }
      }
      const ready = log && !isWaterQuiet(log.prefs, now) ? cloud?.nudges.filter(item =>
        (item.snoozed_until ?? 0) <= now.getTime() / 1000) ?? [] : [];
      const keys = new Set(ready.map(item => 'nudge:' + item.id + ':' + (item.snoozed_until ?? 0)));
      notices.removeWhere(item => item.source === 'water' && item.key.startsWith('nudge:') && !keys.has(item.key));
      for (const nudge of ready) {
        const scheduled = nudge.snoozed_until ?? 0;
        if ((presented.get(nudge.id) ?? -1) >= scheduled) continue;
        notices.push({
          key:'nudge:' + nudge.id + ':' + scheduled, source:'water', priority:3, duration:9000,
          expiresAt:(nudge.expires_at ?? Infinity) * 1000,
          text:nudge.sender_name + ' 提醒你喝口水 💧',
          onShow() {
            presented.set(nudge.id, scheduled);
            if (presented.size > 100) presented.delete(presented.keys().next().value!);
          },
          onClick() { void invoke('open_water_reminder').catch(error => console.warn('[SevenPaws] 打开喝水提醒失败', error)); },
        });
      }
      const due = nextWaterReminder(log, remindedAt, now);
      if (due === null || due > now.getTime()) {
        // A changed schedule must cancel queued reminders, but not the one just displayed.
        if (due === null || (log?.lastActionAt ?? 0) >= remindedAt)
          notices.removeWhere(item => item.key === 'water-due');
        return;
      }
      notices.push({
        key:'water-due', source:'water', priority:1, duration:5500, expiresAt:now.getTime()+30_000,
        text:messages[messageIndex % messages.length],
        onShow() {
          messageIndex++;
          remindedAt = Date.now();
          try { localStorage.setItem(waterReminderKey, String(remindedAt)); } catch { /* keep in memory */ }
        },
      });
    } catch (error) {
      console.warn('[SevenPaws] 读取喝水提醒失败', error);
    } finally {
      checking = false;
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === waterLogKey || event.key === waterCloudCacheKey) {
      notices.removeWhere(item => item.key === 'water-due');
      void check();
    }
  };
  const timer = window.setInterval(check, 5000);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    window.removeEventListener('storage', onStorage);
    document.removeEventListener('visibilitychange', check);
  }, { once: true });
  return { check };
}
