export const waterLogKey = 'sevenpaws-water-v1';
export const waterReminderKey = 'sevenpaws-water-reminded-at';

export interface WaterLog {
  prefs: { goalMl: number; cupMl: number; intervalMin: number; reminderEnabled: boolean; allowNudges?: boolean;
    quietStart?: string; quietEnd?: string };
  days: Record<string, { ml: number; log: { id?: string; t: string; ml: number; at?: number }[] }>;
  goals?: Record<string, number>;
  lastActionAt?: number;
}

export function waterDay(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function readWaterLog(): WaterLog | null {
  try {
    const log = JSON.parse(localStorage.getItem(waterLogKey) ?? 'null');
    return log?.prefs && log.days ? log : null;
  } catch { return null; }
}

function quietMinutes(prefs: WaterLog['prefs']) {
  const minutes = (s: string | undefined, fallback: number) =>
    s && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : fallback;
  return [minutes(prefs.quietStart, 23 * 60), minutes(prefs.quietEnd, 8 * 60)];
}

export function isWaterQuiet(prefs: WaterLog['prefs'], now = new Date()) {
  const [start, end] = quietMinutes(prefs);
  const time = now.getHours() * 60 + now.getMinutes();
  return start < end ? time >= start && time < end : start > end && (time >= start || time < end);
}

export function nextWaterReminder(log: WaterLog | null, lastReminder: number, now: Date): number | null {
  if (log?.prefs.reminderEnabled !== true) return null;
  const today = waterDay(now);
  const goal = log.prefs.goalMl;
  const interval = log.prefs.intervalMin;
  if (!Number.isFinite(goal) || goal < 500 || goal > 6000 ||
      !Number.isFinite(interval) || interval < 10 || interval > 240) return null;
  if ((log.days[today]?.ml ?? 0) >= goal) return null;

  const [start, end] = quietMinutes(log.prefs);
  const afterQuiet = (clock: Date) => {
    const next = new Date(clock);
    if (start > end && clock.getHours() * 60 + clock.getMinutes() >= start) next.setDate(next.getDate() + 1);
    next.setHours(0, end, 0, 0);
    return next.getTime() + interval * 60_000;
  };
  if (isWaterQuiet(log.prefs, now)) return afterQuiet(now);
  const morning = new Date(now);
  morning.setHours(0, start !== end && now.getHours() * 60 + now.getMinutes() >= end ? end : 0, 0, 0);
  const lastAction = log.lastActionAt ?? 0;
  const anchor = Math.max(morning.getTime(), Number.isFinite(lastAction) && lastAction <= now.getTime() ? lastAction : 0,
    Number.isFinite(lastReminder) && lastReminder <= now.getTime() ? lastReminder : 0);
  const due = new Date(anchor + interval * 60_000);
  if (isWaterQuiet(log.prefs, due)) return afterQuiet(due);
  if (waterDay(due) !== today && start === end) {
    due.setHours(0, interval, 0, 0);
  }
  return due.getTime();
}
