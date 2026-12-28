import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { drawInk, paintSegment, inkColors, inkNames, inkWidths, inkLimit, strokeLimit, type Stroke } from './sketchInk';
import { setupSketchPodium } from './sketchPodium';
import './sketchRelay.css';

interface RelayState {
  day: string;
  turn: number;
  server_time: number;
  ends_at: number;
  can_claim: boolean;
  held_until: number | null;
  score: number;
  drawing_turns?: number;
  result_day?: string | null;
  lease?: string;
  draft_version?: number;
  draft?: Stroke[] | string;
  word?: string;
  reference?: Stroke[];
  letters?: number;
  hint?: string;
  remaining?: number;
  outcome?: 'claimed' | 'published' | 'incorrect' | 'exhausted' | 'correct';
  gallery?: { name: string; strokes: Stroke[] }[];
  winner?: string | null;
}

function element<T extends HTMLElement>(id: string) { return document.getElementById(id) as T; }
const canvas = element<HTMLCanvasElement>('canvas');
const context = canvas.getContext('2d')!;
const claim = element<HTMLButtonElement>('claim');
const publish = element<HTMLButtonElement>('publish');
const guess = element<HTMLInputElement>('guess');
const draw = element<HTMLElement>('draw');
const pencil = element<HTMLElement>('pencil');
const palette = element<HTMLElement>('colors');
const width = element<HTMLSelectElement>('width');
const undo = element<HTMLButtonElement>('undo');
const clear = element<HTMLButtonElement>('clear');
const eraser = element<HTMLButtonElement>('eraser');
const status = element<HTMLElement>('status');
const draftKey = 'deskbox-sketch-draft-v1';
const retry = element<HTMLButtonElement>('retry');
let state: RelayState | undefined;
let busy = false;
let polling = false;
let mutationVersion = 0;
let received = 0;
let strokes: Stroke[] = [];
let points = 0;
let active: { id: number; stroke: Stroke } | undefined;
let ink = 0;
let erase = false;
let draftLease: string | undefined;
let draftVersion = 0;
let draftEdit = 0;
let draftDirty = false;
let syncingDraft = false;
let presentation = '';
let lastRequest: { key: string; command: Record<string, unknown> } | undefined;
let expiredLease: string | undefined;
const refreshPodium = setupSketchPodium();
const archive = element<HTMLDetailsElement>('past-results');
const archiveDate = element<HTMLInputElement>('result-day');
let archiveRequest = 0;

const drawingTurns = (relay: RelayState) => relay.drawing_turns ?? 5;
const isDrawing = (relay: RelayState) => relay.turn <= drawingTurns(relay);
const isGuessing = (relay: RelayState) => relay.turn === drawingTurns(relay) + 1;
const isSolved = (relay: RelayState) => relay.turn > drawingTurns(relay) + 1;

const report = (payload: { text?: string; lease?: string; deadline?: number; clear?: boolean }) =>
  void emitTo('main', 'sketch-notice', payload).catch(() => undefined);

function saveDraft() {
  if (!draftLease) return;
  try { localStorage.setItem(draftKey, JSON.stringify({ lease: draftLease, version: draftVersion, dirty: draftDirty, strokes, guess: guess.value })); }
  catch { /* Online draft synchronization remains available. */ }
}

function loadDraft(next: RelayState) {
  const lease = next.lease;
  if (draftLease === lease) return;
  stopStroke();
  draftLease = lease;
  draftVersion = next.draft_version ?? 0;
  draftDirty = false;
  draftEdit++;
  strokes = Array.isArray(next.draft) ? next.draft : [];
  guess.value = typeof next.draft === 'string' ? next.draft : '';
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null');
    if (lease && saved?.lease === lease && (saved.version ?? 0) === draftVersion && saved.dirty !== false) {
      if (Array.isArray(saved.strokes)) strokes = saved.strokes;
      if (typeof saved.guess === 'string') guess.value = saved.guess;
      draftDirty = true;
    } else localStorage.removeItem(draftKey);
  } catch { /* An unavailable draft store does not prevent drawing. */ }
  points = strokes.reduce((count, stroke) => count + stroke[2].length / 2, 0);
  redraw();
}

function draftEdited() {
  draftDirty = true;
  draftEdit++;
}

async function syncDraft() {
  const current = state;
  if (syncingDraft || busy || !draftDirty || !current?.lease || current.draft_version === undefined) return;
  const edit = draftEdit;
  const version = draftVersion;
  const content = isDrawing(current) ? { strokes } : { guess: guess.value };
  const command = { action: 'draft', rules_version: 2, day: current.day, turn: current.turn, lease: current.lease,
    draft_version: version, ...structuredClone(content) };
  saveDraft();
  syncingDraft = true;
  try {
    const result = await invoke<{ draft_version?: number; saved?: boolean }>('sketch_request', { command });
    if (draftLease !== current.lease || version !== draftVersion || result.draft_version === undefined) return;
    draftVersion = result.draft_version;
    if (result.saved && edit === draftEdit) draftDirty = false;
    saveDraft();
  } catch { /* Send the latest draft on the next tick. */ }
  finally { syncingDraft = false; }
}

function redraw() {
  context.clearRect(0, 0, canvas.width, canvas.height);
  for (const stroke of strokes) drawInk(context, stroke);
}

const timeLeft = (deadline: number) => Math.max(0, Math.ceil(deadline - (state?.server_time ?? 0) - (performance.now() - received) / 1000));
const mayDraw = () => !!state?.lease && isDrawing(state) && !!state.held_until && timeLeft(state.held_until) > 0 && !busy;

function updateControls() {
  const writable = mayDraw();
  undo.disabled = clear.disabled = !writable || !points;
  publish.disabled = !writable || !strokes.some(stroke => stroke[0] >= 0);
  claim.disabled = busy;
  retry.disabled = busy;
  guess.disabled = element<HTMLButtonElement>('send-guess').disabled = busy || !state?.held_until || timeLeft(state.held_until) <= 0;
  canvas.classList.toggle('writable', writable);
}

function stopStroke() {
  if (!active) return;
  const id = active.id;
  active = undefined;
  pencil.setAttribute('hidden', '');
  if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  saveDraft();
}

function append(event: PointerEvent) {
  if (!active || event.pointerId !== active.id || !mayDraw()) return;
  if (points >= inkLimit) { status.textContent = '画板已满，可以撤销一些笔画。'; return; }
  const rect = canvas.getBoundingClientRect();
  const coordinate = (value: number) => Math.max(0, Math.min(1000, Math.round(value * 1000)));
  const x = coordinate((event.clientX - rect.left) / rect.width);
  const y = coordinate((event.clientY - rect.top) / rect.height);
  const [color, size, path] = active.stroke;
  const before = path.slice(-2);
  if (before[0] === x && before[1] === y) return;
  path.push(x, y);
  points++;
  draftEdited();
  paintSegment(context, active.stroke, path.length - 2);
  pencil.style.left = `${x / 10}%`;
  pencil.style.top = `${y / 10}%`;
  pencil.style.color = color < 0 ? '#fff1e8' : inkColors[color];
  pencil.removeAttribute('hidden');
  updateControls();
}

canvas.addEventListener('pointerdown', event => {
  if (!mayDraw() || active || event.button !== 0) return;
  if (strokes.length >= strokeLimit || points >= inkLimit) { status.textContent = '画板已满，可以撤销一些笔画。'; return; }
  canvas.setPointerCapture(event.pointerId);
  const stroke: Stroke = [erase ? -1 : ink, Number(width.value), []];
  active = { id: event.pointerId, stroke };
  strokes.push(stroke);
  append(event);
});
canvas.addEventListener('pointermove', append);
canvas.addEventListener('pointerup', event => { if (active?.id === event.pointerId) { append(event); stopStroke(); } });
for (const event of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(event, stopStroke);
window.addEventListener('pagehide', () => { stopStroke(); saveDraft(); void syncDraft(); });

function setTool(color: number, erasing: boolean) {
  ink = color;
  erase = erasing;
  [...palette.children].forEach((button, index) => button.setAttribute('aria-pressed', String(!erase && index === ink)));
  eraser.setAttribute('aria-pressed', String(erase));
}
inkColors.forEach((color, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'swatch';
  button.style.setProperty('--ink', color);
  button.setAttribute('aria-label', inkNames[index]);
  button.addEventListener('click', () => setTool(index, false));
  palette.append(button);
});
setTool(0, false);
eraser.onclick = () => setTool(ink, !erase);
undo.onclick = () => {
  stopStroke();
  const removed = strokes.pop();
  points -= (removed?.[2].length ?? 0) / 2;
  draftEdited();
  redraw(); saveDraft(); updateControls();
};
clear.onclick = () => {
  if (!window.confirm('清空这张画？')) return;
  stopStroke();
  strokes = [];
  points = 0;
  draftEdited();
  redraw(); saveDraft(); updateControls();
};

function image(strokes: Stroke[], label: string) {
  const view = document.createElement('canvas');
  view.width = 720;
  view.height = 410;
  view.setAttribute('role', 'img');
  view.setAttribute('aria-label', label);
  const target = view.getContext('2d')!;
  target.scale(view.width / canvas.width, view.height / canvas.height);
  for (const stroke of strokes) drawInk(target, stroke);
  return view;
}

function paintGallery(target: HTMLElement, gallery: RelayState['gallery']) {
  target.replaceChildren(...(gallery ?? []).map(({ name, strokes }, index) => {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption');
    caption.textContent = `第 ${index + 1} 棒 · ${name}`;
    figure.append(image(strokes, caption.textContent), caption);
    return figure;
  }));
}

async function showArchive() {
  if (!archive.open || !archiveDate.value) return;
  const id = ++archiveRequest;
  const summary = element('archive-result');
  const gallery = element('archive-gallery');
  summary.textContent = '正在读取结果…';
  gallery.replaceChildren();
  try {
    const result = await invoke<Pick<RelayState, 'word' | 'winner' | 'gallery'> & { result?: boolean; error?: string }>(
      'sketch_request', { command: { action: 'result', date: archiveDate.value } });
    if (id !== archiveRequest) return;
    if (result.error) throw new Error(result.error);
    summary.textContent = result.result
      ? `答案是「${result.word}」。${result.winner ? `${result.winner} 猜中了。` : '这一期无人猜中。'}`
      : '这一天的结果还没有公布。';
    if (result.result) paintGallery(gallery, result.gallery);
  } catch {
    if (id === archiveRequest) summary.textContent = '画册暂时无法读取。';
  }
}

archive.addEventListener('toggle', () => void showArchive());
archiveDate.addEventListener('change', () => void showArchive());

function paintState(next: RelayState) {
  const design = `${next.day}:${next.turn}:${drawingTurns(next)}:${next.lease ?? ''}`;
  state = next;
  const drawing = !!next.lease && isDrawing(next);
  const guessing = !!next.lease && isGuessing(next);
  const solved = isSolved(next);
  element('score').textContent = `${next.score} 分`;
  element('day').textContent = `${next.day} · 每天 11:00 开题`;
  element('turn').textContent = solved ? '本期结果' : isGuessing(next) ? '最后一棒 · 猜词' : `第 ${next.turn} / ${drawingTurns(next)} 棒 · 作画`;
  element('prompt').textContent = solved ? `答案是「${next.word}」` : drawing
    ? next.turn === 1 ? `画出「${next.word}」` : '看上一棒的画，画出你理解的内容。'
    : guessing ? `答案共 ${next.letters} 个字` : next.held_until ? '有小猫已领取，提交后才会开放下一棒。' : next.can_claim ? '这一棒可以领取。' : '你今天已经参加过了。';
  const hint = element('drawing-hint');
  hint.hidden = !drawing || !next.hint;
  hint.textContent = next.hint ? `${next.letters} 个字 · ${next.hint}` : '';
  element('details').textContent = guessing ? `还剩 ${next.remaining} 次机会` : solved ? `${next.winner} 猜中了，参与者各得 1 分。` : drawing ? '倒计时结束后自动交稿。' : '';
  draw.hidden = !drawing;
  element('guess-form').hidden = !guessing;
  claim.hidden = !next.can_claim;
  const reference = element<HTMLDetailsElement>('reference');
  reference.hidden = !next.reference || guessing;
  const gallery = element('gallery');
  element('today-result').hidden = !solved;
  archiveDate.max = next.day;
  if (!archiveDate.value) archiveDate.value = next.result_day ?? '';
  if (presentation !== design) {
    presentation = design;
    loadDraft(next);
    reference.open = drawing && !!next.reference && window.innerWidth > 560;
    element('reference-image').replaceChildren(...(!guessing && next.reference ? [image(next.reference, '上一棒的画')] : []));
    element('guess-image').replaceChildren(...(guessing && next.reference ? [image(next.reference, '最后一棒的画')] : []));
    paintGallery(gallery, next.gallery);
    if (guessing) guess.focus();
  }
  if (lastRequest && !busy && (lastRequest.command.day !== next.day || lastRequest.command.turn !== next.turn ||
      (lastRequest.command.lease && lastRequest.command.lease !== next.lease))) lastRequest = undefined;
  retry.hidden = !lastRequest;
  updateClock();
}

function updateClock() {
  const clock = element('clock');
  clock.hidden = !state?.held_until;
  if (state?.held_until) {
    const left = timeLeft(state.held_until);
    clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    if (left === 0 && state.lease && expiredLease !== state.lease && !busy) {
      expiredLease = state.lease;
      stopStroke();
      void syncDraft().then(() => request('state'));
    }
  }
  updateControls();
}

async function request(action: string, fields: Record<string, unknown> = {}, repeat = false) {
  const isPoll = action === 'state';
  if (busy || (isPoll ? polling : !state)) return;
  const prior = state;
  const command = action === 'state' ? { action, rules_version: 2 } : { action, rules_version: 2, day: state!.day, turn: state!.turn, ...fields };
  const key = JSON.stringify(command);
  let payload: Record<string, unknown> = command;
  if (action !== 'state') {
    if (!repeat && lastRequest?.key !== key) lastRequest = { key, command: { ...structuredClone(command), operation_id: crypto.randomUUID().replaceAll('-', '') } };
    if (!lastRequest) return;
    payload = lastRequest.command;
  }
  if (isPoll) polling = true;
  else {
    busy = true;
    mutationVersion++;
    updateControls();
  }
  const version = mutationVersion;
  const sent = performance.now();
  try {
    const next = await invoke<RelayState | { error: string; retry?: boolean }>('sketch_request', { command: payload });
    if (isPoll && version !== mutationVersion) return;
    if ('error' in next) {
      if (!next.retry && action !== 'state') lastRequest = undefined;
      throw next.error;
    }
    received = sent;
    if (!isPoll) lastRequest = undefined;
    status.textContent = '';
    paintState(next);
    if (isPoll && prior?.lease && prior.day === next.day && !next.lease && next.server_time >= (prior.held_until ?? Infinity)) {
      if (isDrawing(prior) && next.turn > prior.turn) report({ clear: true, text: '到时已自动交稿，等下一只小猫接力。' });
      if (isGuessing(prior)) report({ clear: true, text: isSolved(next) && next.score > prior.score
        ? '到时自动提交的答案猜对啦，参与的小猫各加 1 分。' : '猜词时间到了。' });
    }
    if (isSolved(next) && (!prior || !isSolved(prior) || prior.day !== next.day)) void refreshPodium();
    if (next.result_day !== prior?.result_day && archiveDate.value === next.result_day) void showArchive();
    if (next.lease && next.held_until && (next.outcome === 'claimed' || prior?.lease !== next.lease)) {
      const left = timeLeft(next.held_until);
      report({ lease: next.lease, deadline: Date.now() + left * 1000,
        text: next.outcome === 'claimed' ? `第 ${next.turn} 棒领到啦，${left} 秒内${isGuessing(next) ? '猜词' : '画完'}。` : undefined });
    }
    if (next.outcome === 'published') report({ clear: true, text: '画已发布，等下一只小猫接力。' });
    if (next.outcome === 'correct') report({ clear: true, text: '猜对啦！参与的小猫各加 1 分。' });
    if (next.outcome === 'incorrect') {
      guess.value = typeof next.draft === 'string' ? next.draft : '';
      draftVersion = next.draft_version ?? 0;
      draftDirty = false;
      draftEdit++;
      saveDraft();
      report({ text: `猜错了，还剩 ${next.remaining} 次。` });
    }
    if (next.outcome === 'exhausted') report({ clear: true, text: '三次机会已用完，等下一只小猫来猜。' });
  } catch (error) {
    const message = typeof error === 'string' ? error : '接力暂时无法连接。';
    if (!isPoll) report({ text: message });
    else if (!prior && version === mutationVersion) status.textContent = message;
  } finally {
    if (isPoll) polling = false;
    else busy = false;
    if (lastRequest && state && (lastRequest.command.day !== state.day || lastRequest.command.turn !== state.turn ||
        (lastRequest.command.lease && lastRequest.command.lease !== state.lease))) lastRequest = undefined;
    retry.hidden = !lastRequest;
    updateControls();
  }
}

claim.onclick = () => void request('claim');
retry.onclick = () => { if (lastRequest) void request(String(lastRequest.command.action), {}, true); };
publish.onclick = () => { stopStroke(); void request('publish', { lease: state?.lease, strokes }); };
guess.addEventListener('input', () => { draftEdited(); saveDraft(); });
element('guess-form').addEventListener('submit', event => {
  event.preventDefault();
  if (guess.value.trim()) void request('guess', { lease: state?.lease, guess: guess.value.trim() });
});
width.value = String(Math.min(1, inkWidths.length - 1));
void request('state');
window.setInterval(() => void request('state'), 6000);
window.setInterval(() => void syncDraft(), 750);
window.setInterval(updateClock, 200);
