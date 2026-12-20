export interface DragActions {
  start(): Promise<unknown>;
  move(dx: number, dy: number): Promise<unknown>;
  velocity?(vx: number, vy: number): void;
  end(released: boolean): Promise<unknown>;
}

/** A click pets the cat; crossing the movement threshold moves the desktop window. */
export function beginPointerDrag(event: PointerEvent, target: HTMLElement, actions: DragActions, tap: () => void) {
  const pointer = event.pointerId;
  let x = event.screenX, y = event.screenY, pendingX = 0, pendingY = 0;
  const originX = x, originY = y;
  let movedAt = event.timeStamp;
  let dragging = false, ended = false, running = false, failed = false;
  let released = false;
  const started = () => actions.start();
  let ready = Promise.resolve<unknown>(undefined);
  const drain = async () => {
    if (running) return;
    running = true;
    try {
      await ready;
      while (pendingX || pendingY) {
        const dx = pendingX, dy = pendingY; pendingX = pendingY = 0;
        await actions.move(dx, dy);
      }
    } catch (error) {
      failed = true; pendingX = pendingY = 0;
      console.warn('Cat window movement failed', error);
    } finally {
      running = false;
      if (ended && dragging) { dragging = false; void actions.end(released && !failed).catch(() => undefined); }
    }
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== pointer || failed) return;
    if (!dragging && Math.hypot(e.screenX - originX, e.screenY - originY) < 5) return;
    if (!dragging) { dragging = true; ready = started(); }
    const seconds = Math.max(.008, (e.timeStamp - movedAt) / 1000);
    actions.velocity?.((e.screenX - x) / seconds, (e.screenY - y) / seconds);
    movedAt = e.timeStamp;
    pendingX += e.screenX - x; pendingY += e.screenY - y;
    x = e.screenX; y = e.screenY;
    e.preventDefault(); e.stopPropagation();
    void drain();
  };
  const finish = (e?: PointerEvent) => {
    if (ended || (e && e.pointerId !== pointer)) return;
    ended = true;
    released = e?.type === 'pointerup';
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', cancel);
    target.removeEventListener('lostpointercapture', cancel);
    window.removeEventListener('blur', cancel);
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    if (dragging) void drain();
    else if (e?.type === 'pointerup' && !failed) tap();
  };
  const cancel = () => finish();
  target.setPointerCapture(pointer);
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', cancel);
  target.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', cancel);
  return cancel;
}
