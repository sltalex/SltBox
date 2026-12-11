import { invoke } from '@tauri-apps/api/core';
import { waterDay, type WaterLog } from './waterSchedule';

export const waterCloudNative = '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
export const waterCloudCacheKey = 'sevenpaws-water-cloud-cache-v1';
export const waterDefaults = { goalMl: 2000, cupMl: 250, intervalMin: 45, reminderEnabled: true, allowNudges: true,
  quietStart: '23:00', quietEnd: '08:00' };
export type WaterPrefs = typeof waterDefaults;
export interface WaterEntry { id: string; day: string; t: string; ml: number; at: number }
export interface WaterNudge {
  id: string;
  sender_name: string;
  created_at: number;
  expires_at?: number;
  snoozed_until?: number;
}
export interface SentWaterNudge {
  id: string;
  recipient_name: string;
  created_at: number;
  expires_at: number;
  status: 'pending' | 'replied' | 'ignored' | 'expired';
}
export type WaterMutation =
  | { kind: 'prefs'; prefs: Partial<WaterPrefs> }
  | { kind: 'seed'; prefs: Partial<WaterPrefs>; entries: WaterEntry[] }
  | { kind: 'add'; entry: WaterEntry; nudge?: string }
  | { kind: 'edit'; entry: WaterEntry }
  | { kind: 'clink'; entry: WaterEntry; session: string }
  | { kind: 'handle_nudge'; nudge: string; decision: 'snooze'; until: number }
  | { kind: 'handle_nudge'; nudge: string; decision: 'ignore' }
  | { kind: 'remove'; ids: string[] };
type WaterOperation = WaterMutation & { id: string };
export interface WaterLedger { id: string; from: string; to: string; entries: WaterEntry[]; goals: Record<string, number> }
export interface WaterTodayCats { day: string; cats: { name: string; ml: number }[] }
interface WaterCloudState {
  online?: boolean;
  syncedAt?: number;
  prefs: WaterPrefs | null;
  entries: WaterEntry[];
  nudges: WaterNudge[];
  sent?: SentWaterNudge[];
  errors?: Record<string, string>;
  ledger?: WaterLedger | null;
  ledger_error?: { id: string; message: string };
  goals?: Record<string, number>;
  today_cats?: WaterTodayCats;
  visits?: { id: string; name: string }[];
}

export const waterId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
export async function enqueueWater(mutation: WaterMutation) {
  const id = mutation.kind === 'add' || mutation.kind === 'clink' ? mutation.entry.id : waterId();
  await invoke('queue_water_operation', { operation: { ...mutation, id } });
}

export async function readWaterCloud() {
  if (!waterCloudNative) return { signedIn: false, cloud: null, pending: [] } as const;
  return invoke<{ signedIn: boolean; cloud: WaterCloudState | null; pending: WaterOperation[] }>('get_water_sync');
}

export function projectWaterLedger(ledger: WaterLedger | null | undefined, pending: readonly WaterOperation[]) {
  if (!ledger) return null;
  const entries = new Map(ledger.entries.map(entry => [entry.id, entry]));
  const include = (entry: WaterEntry) => entry.day >= ledger.from && entry.day <= ledger.to;
  for (const op of pending) {
    switch (op.kind) {
      case 'clink':
      case 'add': if (include(op.entry)) entries.set(op.entry.id, op.entry); break;
      case 'edit': if (entries.has(op.entry.id)) entries.set(op.entry.id, op.entry); break;
      case 'seed': for (const entry of op.entries) if (include(entry) && !entries.has(entry.id)) entries.set(entry.id, entry); break;
      case 'remove': for (const id of op.ids) entries.delete(id); break;
    }
  }
  return { ...ledger, entries: [...entries.values()] };
}

export function projectWaterCloud(cloud: WaterCloudState | null, pending: readonly WaterOperation[], clock = new Date()) {
  let configured = cloud?.prefs != null;
  let prefs = { ...waterDefaults, ...cloud?.prefs };
  const goals = { ...cloud?.goals };
  const entries = new Map((cloud?.entries ?? []).map(entry => [entry.id, entry]));
  const inbox = new Map((cloud?.nudges ?? []).map(nudge => [nudge.id, nudge]));
  for (const op of pending) {
    switch (op.kind) {
      case 'prefs':
        if (op.prefs.goalMl !== undefined) goals[waterDay(clock)] = op.prefs.goalMl;
        prefs = { ...prefs, ...op.prefs }; configured = true; break;
      case 'seed':
        if (!configured) { prefs = { ...prefs, ...op.prefs }; configured = true; }
        for (const entry of op.entries) if (!entries.has(entry.id)) entries.set(entry.id, entry);
        break;
      case 'add':
        if (!entries.has(op.entry.id)) entries.set(op.entry.id, op.entry);
        if (op.nudge) inbox.delete(op.nudge);
        break;
      case 'edit': if (entries.has(op.entry.id)) entries.set(op.entry.id, op.entry); break;
      case 'clink': entries.set(op.entry.id, op.entry); break;
      case 'handle_nudge':
        if (op.decision === 'ignore') inbox.delete(op.nudge);
        else {
          const nudge = inbox.get(op.nudge);
          if (nudge) inbox.set(op.nudge, { ...nudge, snoozed_until: op.until });
        }
        break;
      case 'remove': for (const id of op.ids) entries.delete(id); break;
    }
  }
  const from = new Date(clock);
  from.setDate(from.getDate() - 13);
  const days: WaterLog['days'] = {};
  let latest = 0;
  for (const entry of [...entries.values()].sort((a, b) =>
    a.day.localeCompare(b.day) || a.t.localeCompare(b.t) || a.at - b.at || a.id.localeCompare(b.id))) {
    if (entry.day < waterDay(from)) continue;
    const day = days[entry.day] ??= { ml: 0, log: [] };
    day.ml += entry.ml;
    day.log.push({ id: entry.id, t: entry.t, ml: entry.ml, at: entry.at });
    latest = Math.max(latest, entry.at);
  }
  const log: WaterLog = { prefs, days, goals, lastActionAt: latest || undefined };
  const now = clock.getTime() / 1000;
  const nudges = prefs.allowNudges ? [...inbox.values()].filter(nudge => (nudge.expires_at ?? Infinity) > now) : [];
  const sent = (cloud?.sent ?? []).map(nudge => nudge.status === 'pending' && nudge.expires_at <= now
    ? { ...nudge, status: 'expired' as const } : nudge);
  return { log, nudges, sent };
}

export function storeCloudWaterLog(log: WaterLog) {
  localStorage.setItem(waterCloudCacheKey, JSON.stringify(log));
}

export function loadCloudWaterLog(): WaterLog | null {
  try { return JSON.parse(localStorage.getItem(waterCloudCacheKey) ?? 'null'); }
  catch { return null; }
}
