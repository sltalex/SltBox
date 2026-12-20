import './partyYarn.css';
import type { PartyYarn } from './partyInteractions';

type Point = { x: number; y: number };
type Locate = (id: string) => Point | undefined;

export class PartyYarnBall {
  readonly element = document.createElement('button');
  private state: PartyYarn | null = null;
  private localId = '';
  private serverNow: () => number = Date.now;
  private locate: Locate = () => undefined;
  private frame = 0;
  private timer = 0;
  private attempted = false;
  private pending = '';
  private batted = false;
  private readyPoint?: Point;
  private readonly reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(
    private readonly stage: HTMLElement,
    private readonly onPass: (ballId: string, turn: number) => Promise<string>,
    private readonly onBat: (catId: string, direction: -1 | 1) => void,
    private readonly refreshRegions: () => void,
  ) {
    const ball = this.element;
    ball.type = 'button';
    ball.className = 'party-yarn-ball';
    ball.textContent = '🧶';
    ball.setAttribute('aria-label', '拍给下一只猫');
    ball.disabled = ball.hidden = true;
    ball.addEventListener('pointerdown', event => event.stopPropagation());
    ball.addEventListener('click', event => {
      event.stopPropagation();
      void this.pass();
    });
    stage.append(ball);
  }

  get clickable() { return !this.element.hidden && !this.element.disabled; }

  update(state: PartyYarn | null | undefined, localId: string, serverMs: () => number, locate: Locate) {
    if (state?.id !== this.state?.id || state?.turn !== this.state?.turn || localId !== this.localId) {
      this.attempted = false;
      this.pending = '';
      this.batted = false;
    }
    this.state = state ?? null;
    this.localId = localId;
    this.serverNow = serverMs;
    this.locate = locate;
    this.cancelDraw();
    this.draw();
  }

  private async pass() {
    const turn = this.state;
    const now = this.serverNow();
    if (!this.clickable || !turn || now < turn.ready_ms || now >= turn.expires_ms) return;
    this.attempted = true;
    this.renderButton(false, this.readyPoint);
    try {
      const id = await this.onPass(turn.id, turn.turn);
      if (this.state?.id === turn.id && this.state.turn === turn.turn) this.pending = id;
    } catch {
      if (this.state?.id === turn.id && this.state.turn === turn.turn) this.retry();
    }
  }

  applyResult(id: string | undefined, message: string | undefined, results: Record<string, string> | undefined) {
    if (!this.pending) return;
    const result = results?.[this.pending] ?? (id === this.pending ? message : undefined);
    if (!result) return;
    this.pending = '';
    if (result !== '操作成功') this.retry();
  }

  private retry() {
    this.attempted = false;
    this.cancelDraw();
    this.draw();
  }

  private readonly draw = () => {
    this.frame = this.timer = 0;
    const turn = this.state;
    const now = this.serverNow();
    const end = turn && this.locate(turn.to);
    if (!turn || !end || !Number.isFinite(now) || now >= turn.expires_ms) {
      this.renderButton(false);
      return;
    }
    const start = this.locate(turn.from) ?? end;
    const dx = end.x - start.x;
    const direction = dx < 0 ? -1 : 1;
    const ready = now >= turn.ready_ms;
    if (now >= turn.started_ms && !this.batted) {
      this.batted = true;
      if (now <= turn.ready_ms + 250) this.onBat(turn.from, direction);
    }

    if (ready || this.reduceMotion.matches) {
      this.renderButton(ready && turn.to === this.localId && !this.attempted, end);
      this.timer = window.setTimeout(this.draw, Math.max(1, Math.ceil((ready ? turn.expires_ms : turn.ready_ms) - now)));
      return;
    }

    const phase = Math.max(0, (now - turn.started_ms) / Math.max(1, turn.ready_ms - turn.started_ms));
    const rise = Math.min(this.stage.clientHeight * .35, Math.max(16, Math.abs(dx) * .23));
    this.renderButton(false, {
      x: start.x + dx * phase,
      y: start.y + (end.y - start.y) * phase - 4 * rise * phase * (1 - phase),
    }, dx * phase * 2.4);
    if (phase > 0) this.frame = requestAnimationFrame(this.draw);
    else this.timer = window.setTimeout(this.draw, Math.max(1, Math.ceil(turn.started_ms - now)));
  };

  private renderButton(clickable: boolean, point?: Point, rotation = 0) {
    const ball = this.element;
    const wasClickable = this.clickable;
    ball.hidden = !point;
    ball.disabled = !clickable;
    if (point) {
      const half = 14;
      const x = Math.max(half, Math.min(this.stage.clientWidth - half, point.x));
      const y = Math.max(half, Math.min(this.stage.clientHeight - half, point.y));
      const previous = this.readyPoint;
      this.readyPoint = { x, y };
      ball.style.transform = `translate(${x - half}px, ${y - half}px) rotate(${rotation}deg)`;
      if (clickable && previous && Math.hypot(x - previous.x, y - previous.y) > .5) {
        this.refreshRegions();
        return;
      }
    }
    if (wasClickable !== this.clickable) this.refreshRegions();
  }

  private cancelDraw() {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
  }

  destroy() {
    this.cancelDraw();
    this.state = null;
    this.renderButton(false);
    this.element.remove();
  }
}
