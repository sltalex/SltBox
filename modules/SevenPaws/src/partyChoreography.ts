import { DuoSocialController, type DuoArrangement } from '../vendor/kurocat/src/visit/duoSocialController';
import type { SevenPawsPet } from './pet/sevenPaws';

export interface PartyDuoActor {
  id: string;
  layer: HTMLElement;
  pet: SevenPawsPet;
}

const interval = 40;

export function partyDuoPlan(room: string, ids: string[], now: number) {
  const slot = Math.floor(now / interval);
  if (ids.length < 2 || now - slot * interval >= 5) return null;
  let seed = 2166136261;
  for (const char of `${room}:${slot}`) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  const ordered = [...ids].sort();
  const first = (seed >>> 0) % ordered.length;
  const second = (first + 1 + ((seed >>> 8) % (ordered.length - 1))) % ordered.length;
  const action = (['groom', 'fight'] as const)[(seed >>> 16) % 2];
  return { slot, first: ordered[first], second: ordered[second], action };
}

export function playPartyDuo(stage: HTMLElement, host: PartyDuoActor, guest: PartyDuoActor,
  action: 'groom' | 'fight', done: () => void) {
  const hostEngine = host.pet.getDuoEngine();
  const guestEngine = guest.pet.getDuoEngine();
  if (!hostEngine || !guestEngine) return null;
  const fx = document.createElement('canvas');
  fx.className = 'visit-duo-effects';
  stage.append(fx);
  const arrange = (): DuoArrangement => 'side-by-side';
  const actors = [host, guest];
  const width = Math.min(stage.clientWidth * .28, Math.max(host.layer.offsetWidth, guest.layer.offsetWidth));
  const midpoint = Math.max(width, Math.min(stage.clientWidth - width,
    (host.layer.offsetLeft + guest.layer.offsetLeft + host.layer.offsetWidth / 2 + guest.layer.offsetWidth / 2) / 2));
  const center = [midpoint - width * .18, midpoint + width * .18];
  const offset = (index: number, x: number, y: number) => {
    const layer = actors[index].layer;
    const lift = 0;
    layer.style.translate = `${center[index] - layer.offsetLeft - layer.offsetWidth / 2 + x}px ${lift + y}px`;
  };
  host.layer.classList.add('visit-duo-participant');
  guest.layer.classList.add('visit-duo-participant');
  offset(0, 0, 0); offset(1, 0, 0);
  let ended = false;
  let groomBack = action === 'groom';
  const controller = new DuoSocialController({
    desktopEl: stage, fxCanvas: fx, hostWinEl: host.layer, guestWinEl: guest.layer,
    hostEngine, guestEngine, getArrangement: arrange,
    prepareForManualGroom: () => {}, prepareForManualFight: () => {},
    showHostBubble: () => {}, showGuestBubble: () => {}, clearBubbles: () => {},
    showComicText: false,
    setSocialOffsets: (hx, hy, gx, gy) => { offset(0, hx, hy); offset(1, gx, gy); },
    onPhaseChange: phase => {
      if (phase !== 'idle' || ended) return;
      queueMicrotask(() => {
        if (ended) return;
        if (groomBack) {
          groomBack = false;
          controller.triggerManualGroom();
        } else done();
      });
    },
  });
  controller.setAutoEnabled(false);
  if (action === 'fight') controller.triggerManualFight();
  else controller.triggerManualGroom();
  return () => {
    ended = true;
    controller.dispose();
    fx.remove();
    for (const { layer, pet } of actors) {
      layer.style.translate = '';
      layer.classList.remove('visit-duo-participant');
      pet.refreshHitRegions();
    }
  };
}
