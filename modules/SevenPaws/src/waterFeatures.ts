import { invoke } from '@tauri-apps/api/core';
import { waterDay, type WaterLog } from './waterSchedule';
import { waterDefaults, waterId, type WaterTodayCats, type WaterEntry, type WaterLedger, type WaterMutation } from './waterCloud';

type CardState = {
  log: WaterLog | null; signedIn: boolean; online: boolean; pending: number;
  extended?: boolean; ledger?: WaterLedger | null; ledgerError?: { id: string; message: string };
  todayCats?: WaterTodayCats; visits?: { id: string; name: string }[];
};

function byId<T extends HTMLElement = HTMLElement>(id: string) { return document.getElementById(id) as T; }
function input(id: string) { return byId<HTMLInputElement>(id); }
function button(id: string) { return byId<HTMLButtonElement>(id); }
function todayAndTime() {
  const now = new Date();
  return { day: waterDay(now), time: now.toTimeString().slice(0, 5), at: now.getTime() };
}

export function bindWaterFeatures(
  save: (op: WaterMutation) => Promise<void>,
  clink: (id: string) => void,
  notify: (message: string) => void,
) {
  let data: CardState | undefined;
  let range: { id: string; from: string; to: string } | null = null;
  let editable: WaterEntry | null = null;
  let displayed: WaterLedger | null = null;
  let renderKey = '';
  let settingsKey = '';
  const details = byId<HTMLDetailsElement>('water-ledger');
  const from = input('water-from');
  const to = input('water-to');
  const day = input('water-entry-day');
  const time = input('water-entry-time');
  const amount = input('water-entry-ml');
  const status = byId('water-ledger-status');
  const records = byId('water-ledger-records');
  const exportButton = button('water-export');

  function resetEntry() {
    editable = null;
    const current = todayAndTime();
    day.value = current.day;
    day.readOnly = false;
    time.value = current.time;
    amount.value = '';
    byId('water-entry-title').textContent = '补记饮水';
    button('water-cancel-edit').hidden = true;
  }
  resetEntry();

  function guestLedger(log: WaterLog): WaterLedger | null {
    if (!range) return null;
    const entries = Object.entries(log.days)
      .filter(([date]) => date >= range!.from && date <= range!.to)
      .flatMap(([date, item]) => item.log.map(entry => ({ ...entry, day: date, id: entry.id ?? '', at: entry.at ?? 0 })));
    return { ...range, entries, goals: log.goals ?? {} };
  }

  function renderLedger() {
    if (!details.open) return;
    const log = data?.log;
    displayed = range && log ? (data?.signedIn
      ? (data.ledger?.id === range.id ? data.ledger : null)
      : guestLedger(log)) : null;
    const error = data?.ledgerError?.id === range?.id ? data?.ledgerError?.message : undefined;
    status.textContent = error ?? (data?.signedIn && !data.extended
      ? (data.online ? '完整账本需要服务器升级后开放。' : '正在等待 Box 同步。')
      : displayed ? `${displayed.entries.length} 笔 · ${displayed.entries.reduce((sum, row) => sum + row.ml, 0)} ml`
      : data?.signedIn && !data.online ? '等待连接云端以查询所选日期。' : '正在查询…');
    exportButton.disabled = !displayed || displayed.entries.length === 0 ||
      !!(data?.signedIn && (!data.online || data.pending));
    const key = JSON.stringify(displayed);
    if (key === renderKey) return;
    renderKey = key;
    records.replaceChildren();
    if (!displayed) return;
    let list: HTMLUListElement | undefined;
    let lastDay = '';
    const totals = new Map<string, number>();
    const ordered = [...displayed.entries].sort((a, b) => b.day.localeCompare(a.day) || b.t.localeCompare(a.t));
    for (const entry of ordered) totals.set(entry.day, (totals.get(entry.day) ?? 0) + entry.ml);
    for (const entry of ordered) {
      if (entry.day !== lastDay || !list) {
        lastDay = entry.day;
        const heading = document.createElement('strong');
        const goal = displayed.goals[entry.day] ?? log?.prefs.goalMl;
        heading.textContent = `${entry.day} · ${totals.get(entry.day)} / ${goal} ml`;
        list = document.createElement('ul');
        records.append(heading, list);
      }
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${entry.t} · ${entry.ml} ml`;
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-text';
      edit.textContent = '编辑';
      edit.disabled = !entry.id || (data?.signedIn === true && !data.extended);
      edit.onclick = () => {
        editable = entry;
        day.value = entry.day;
        day.readOnly = true;
        time.value = entry.t;
        amount.value = String(entry.ml);
        byId('water-entry-title').textContent = '编辑饮水记录';
        button('water-cancel-edit').hidden = false;
        amount.focus();
      };
      row.append(label, edit);
      if (entry.id) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn-text btn-text-danger';
        remove.textContent = '删除';
        remove.onclick = () => {
          if (remove.dataset.confirming !== 'true') {
            remove.dataset.confirming = 'true';
            remove.textContent = '确认删除';
            window.setTimeout(() => { remove.dataset.confirming = ''; remove.textContent = '删除'; }, 3000);
            return;
          }
          if (editable?.id === entry.id) resetEntry();
          void save({ kind: 'remove', ids: [entry.id] });
        };
        row.append(remove);
      }
      list.append(row);
    }
  }

  async function query() {
    const days = (Date.parse(to.value) - Date.parse(from.value)) / 86_400_000;
    if (!(days >= 0 && days <= 30)) { notify('请选择连续最多 31 天的日期。'); return; }
    range = { id: waterId(), from: from.value, to: to.value };
    renderLedger();
    if (data?.signedIn) {
      try { await invoke('set_water_ledger', { request: range }); }
      catch { status.textContent = '查询请求保存失败，请重试。'; }
    }
  }
  details.addEventListener('toggle', () => {
    if (!details.open) {
      range = null;
      if (data?.signedIn) void invoke('set_water_ledger', { request: null }).catch(() => {});
      return;
    }
    const current = todayAndTime();
    const oldest = new Date();
    oldest.setDate(oldest.getDate() - 365);
    for (const field of [from, to, day]) { field.min = waterDay(oldest); field.max = current.day; }
    from.value ||= current.day;
    to.value ||= current.day;
    void query();
  });
  byId<HTMLFormElement>('water-ledger-range').onsubmit = event => { event.preventDefault(); void query(); };
  button('water-cancel-edit').onclick = resetEntry;
  byId<HTMLFormElement>('water-entry-form').onsubmit = event => {
    event.preventDefault();
    if (data?.signedIn && !data.extended) { notify('完整账本尚未就绪。'); return; }
    const entry: WaterEntry = { id: editable?.id ?? waterId(), day: day.value, t: time.value,
      ml: amount.valueAsNumber, at: editable?.at ?? (day.value === waterDay() ? Date.now() : 0) };
    const kind = editable ? 'edit' : 'add';
    resetEntry();
    void save({ kind, entry });
  };
  exportButton.onclick = () => {
    if (!displayed || exportButton.disabled) return;
    const csv = '\ufeff日期,时间,饮水量（ml）,当天目标（ml）\r\n' +
      displayed.entries.map(entry => [entry.day, entry.t, entry.ml,
        displayed?.goals[entry.day] ?? data?.log?.prefs.goalMl ?? 2000].join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `饮水账本-${displayed.from}-${displayed.to}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const form = byId<HTMLFormElement>('water-custom-prefs');
  const goal = input('water-custom-goal');
  const cup = input('water-custom-cup');
  const interval = input('water-custom-interval');
  const quietStart = input('water-quiet-start');
  const quietEnd = input('water-quiet-end');
  let settingsDirty = false;
  form.oninput = () => { settingsDirty = true; };
  form.onsubmit = event => {
    event.preventDefault();
    const patch = { goalMl: goal.valueAsNumber, cupMl: cup.valueAsNumber, intervalMin: interval.valueAsNumber,
      quietStart: quietStart.value, quietEnd: quietEnd.value };
    settingsDirty = false;
    void save({ kind: 'prefs', prefs: patch });
  };

  const multiplayer = byId<HTMLDetailsElement>('water-multiplayer');
  let socialKey = '';
  return (state: CardState) => {
    data = state;
    renderLedger();
    const prefs = { ...waterDefaults, ...state.log?.prefs };
    const key = JSON.stringify(prefs);
    if (key !== settingsKey && !settingsDirty) {
      settingsKey = key;
      goal.value = String(prefs.goalMl);
      cup.value = String(prefs.cupMl);
      interval.value = String(prefs.intervalMin);
      quietStart.value = prefs.quietStart;
      quietEnd.value = prefs.quietEnd;
    }
    multiplayer.hidden = !state.signedIn || !state.extended;
    if (multiplayer.hidden) return;
    const todayCats = state.todayCats;
    const nextSocial = JSON.stringify([todayCats, state.visits, state.online, !!state.pending]);
    if (socialKey === nextSocial) return;
    socialKey = nextSocial;
    byId('water-community-summary').textContent = todayCats
      ? todayCats.cats.length ? `${todayCats.day}（北京时间）` : '今天还没有猫咪记录饮水。'
      : '暂未收到今日饮水记录。';
    const list = byId('water-community-cats');
    list.replaceChildren();
    for (const cat of todayCats?.cats ?? []) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = cat.name;
      const amount = document.createElement('strong');
      amount.textContent = `${cat.ml.toLocaleString('zh-CN')} ml`;
      item.append(name, amount);
      list.append(item);
    }
    const visits = byId('water-visits');
    visits.replaceChildren();
    for (const visit of state.visits ?? []) {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'btn-secondary';
      action.textContent = `与 ${visit.name} 碰杯并记一杯`;
      action.disabled = !state.online || state.pending > 0;
      action.onclick = () => { action.disabled = true; clink(visit.id); };
      visits.append(action);
    }
  };
}
