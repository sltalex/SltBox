import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { initialRuntime, type RuntimeStatus, type PetEmotion } from './runtimePolicy';

let state = initialRuntime;
const listeners = new Set<(status: RuntimeStatus) => void>();
const actions = new Set<(emotion: PetEmotion) => void>();
let started = false;
const native = () => '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
function receive(next: RuntimeStatus) {
  if (!next || !Number.isSafeInteger(next.revision)) return;
  if (next.revision < state.revision) return;
  state = next; listeners.forEach(listener => listener(next));
}
function start() {
  if (started || !native()) return;
  started = true;
  // Subscribe before querying so a lock/unlock during initialization cannot be lost.
  void Promise.all([
    listen<RuntimeStatus>('cat-runtime', event => receive(event.payload)),
    listen<PetEmotion>('cat-local-action', event => actions.forEach(action => action(event.payload))),
  ]).then(async unlisten => {
    window.addEventListener('beforeunload', () => unlisten.forEach(stop => stop()), { once: true });
    receive(await invoke<RuntimeStatus>('get_pet_runtime'));
  }).catch(error => { started = false; console.warn('Cat runtime connection failed', error); });
}
export function onRuntime(listener: (state: RuntimeStatus) => void) {
  listeners.add(listener); listener(state); start();
  return () => { listeners.delete(listener); };
}
export function onPetAction(action: (emotion: PetEmotion) => void) {
  actions.add(action); start(); return () => { actions.delete(action); };
}
export function togglePause() {
  if (native()) return invoke<RuntimeStatus>('toggle_pet_pause').then(receive);
  receive({ ...state, revision: state.revision + 1, manual: !state.manual }); return Promise.resolve();
}
export function performPetAction(emotion: PetEmotion) {
  if (native()) return invoke('pet_local_action', { emotion });
  actions.forEach(action => action(emotion)); return Promise.resolve();
}
