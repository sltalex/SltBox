import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { exportAppearancePng } from './appearanceCapture';
import { isWaterQuiet, nextWaterReminder, readWaterLog, waterDay, waterLogKey, waterReminderKey, type WaterLog } from './waterSchedule';
import type { AppSettings, CustomCat } from './types';
import { enqueueWater, loadCloudWaterLog, projectWaterCloud, projectWaterLedger, readWaterCloud, storeCloudWaterLog,
  waterCloudNative, waterDefaults, waterId, type WaterEntry, type WaterMutation } from './waterCloud';

const native = waterCloudNative;
const migrationKey = 'sevenpaws-water-cloud-imported-v1';
let signedIn = false;
let lastActionAt = 0;
let snapshotSequence = 0;

async function importLocalWater(log: WaterLog) {
  const encoder = new TextEncoder();
  let first = true;
  const recent = new Date();
  recent.setDate(recent.getDate() - 365);
  const from = waterDay(recent);
  const days = Object.entries(log.days).filter(([day]) => day >= from).sort(([a], [b]) => a.localeCompare(b));
  if (!days.length) days.push(['', { ml: 0, log: [] }]);
  for (const [day, entry] of days) {
    const entries: WaterEntry[] = [];
    const saved = entry.log.slice(-100);
    const remainder = Math.round(entry.ml) - saved.reduce((total, record) => total + record.ml, 0);
    const records = remainder > 0 && saved.length < 100 ? [{ t: '00:00', ml: remainder }, ...saved] : saved;
    for (const [index, record] of records.entries()) {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([day, index, record.t, record.ml])));
      const id = Array.from(new Uint8Array(digest).slice(0,16), byte => byte.toString(16).padStart(2, '0')).join('');
      entries.push({ id, day, t: record.t, ml: record.ml, at: 0 });
    }
    await enqueueWater({ kind: 'seed', prefs: first ? { ...waterDefaults, ...log.prefs } : {}, entries });
    first = false;
  }
}

async function captureSnapshot() {
  if (!native) return { dataUrl: '' };
  const id = String(++snapshotSequence);
  let timer = 0;
  let finish!: (dataUrl: string) => void;
  const result = new Promise<string>(resolve => { finish = resolve; });
  const unlisten = await listen<{ id: string; dataUrl: string }>('water-cat-snapshot', event => {
    if (event.payload.id === id) finish(event.payload.dataUrl);
  }, { target: 'water' });
  try {
    timer = window.setTimeout(() => finish(''), 2500);
    await emitTo('main', 'water-cat-snapshot-request', id);
    return { dataUrl: await result };
  } finally {
    window.clearTimeout(timer);
    unlisten();
  }
}

export const waterHost = {
  async ready() {
    if (!native) return { locale: 'zh-CN', petMeta: { name: '桌面小猫' } };
    const [settings, cats] = await Promise.all([
      invoke<AppSettings>('get_settings'), invoke<CustomCat[]>('get_custom_cats'),
    ]);
    return { locale: 'zh-CN', petMeta: { name: cats.find(cat => cat.id === settings.coat)?.name ?? '桌面小猫' } };
  },
  storage: {
    async get() {
      let remote = await readWaterCloud();
      signedIn = remote.signedIn;
      if (!signedIn) {
        const log = readWaterLog();
        let updated = false;
        for (const day of Object.values(log?.days ?? {})) {
          for (const entry of day.log) {
            if (!entry.id) { entry.id = waterId(); updated = true; }
          }
        }
        if (updated) localStorage.setItem(waterLogKey, JSON.stringify(log));
        return { log, signedIn, online: false, pending: 0, nudges: [], sent: [], errors: {} };
      }
      if (!localStorage.getItem(migrationKey)) {
        const legacy = readWaterLog();
        if (legacy) await importLocalWater(legacy);
        localStorage.setItem(migrationKey, '1');
        if (legacy) remote = await readWaterCloud();
      }
      const { log, nudges, sent } = projectWaterCloud(remote.cloud, remote.pending);
      log.lastActionAt = Math.max(log.lastActionAt ?? 0, lastActionAt, loadCloudWaterLog()?.lastActionAt ?? 0);
      storeCloudWaterLog(log);
      return {
        log, signedIn, online: remote.cloud?.online === true && Date.now() / 1000 - (remote.cloud.syncedAt ?? 0) < 35,
        pending: remote.pending.length, nudges, sent,
        errors: remote.cloud?.errors ?? {},
        extended: remote.cloud?.goals !== undefined,
        ledger: projectWaterLedger(remote.cloud?.ledger, remote.pending),
        ledgerError: remote.cloud?.ledger_error,
        todayCats: remote.cloud?.today_cats,
        visits: remote.cloud?.visits?.filter(visit => !remote.pending.some(op => op.kind === 'clink' && op.session === visit.id)),
      };
    },
    async set(value: WaterLog, mutation?: WaterMutation) {
      if (!signedIn) { localStorage.setItem(waterLogKey, JSON.stringify(value)); return; }
      if (mutation) await enqueueWater(mutation);
      lastActionAt = value.lastActionAt ?? lastActionAt;
      storeCloudWaterLog(value);
    },
  },
  newId: waterId,
  isQuiet: isWaterQuiet,
  nextReminder(now = new Date()) {
    try { return nextWaterReminder(signedIn ? loadCloudWaterLog() : readWaterLog(), Number(localStorage.getItem(waterReminderKey)) || 0, now); }
    catch { return null; }
  },
  pet: {
    captureSnapshot,
    async drink(entry: WaterEntry, met: boolean) {
      if (native) await emitTo('main', 'water-desktop-drink', { id: entry.id, ml: entry.ml, met });
    },
  },
  image: {
    copyPng: (dataUrl: string) => exportAppearancePng(dataUrl, '', true),
    async savePng(dataUrl: string, filename: string) {
      await exportAppearancePng(dataUrl, filename.replace(/\.png$/i, ''), false);
      return {};
    },
  },
  onPetChanged(callback: () => void) {
    if (!native) return;
    void Promise.all([listen('cat-settings', callback), listen('cat-cats', callback)])
      .then(stops => window.addEventListener('pagehide', () => stops.forEach(stop => stop()), { once: true }))
      .catch(error => console.warn('[SevenPaws] 更新补水卡猫咪预览失败', error));
  },
};
