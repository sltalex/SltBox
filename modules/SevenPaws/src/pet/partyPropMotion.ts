import type { DuoChoreoPose } from '../../vendor/kurocat/src/catEngine3d';
import type { PartyProp } from '../partyInteractions';

type PropMode = Exclude<PartyProp, 'none'>;
const smooth = (x: number) => x * x * (3 - 2 * x);
const frequencies = { cushion: 4.8, scratcher: 7.6, book: 2.2 } as const;

export class PartyPropMotion {
  private elapsed = 0;
  private phase = 0;
  private pulseUntil = 0;

  reset() {
    this.elapsed = 0;
    this.phase = 0;
    this.pulseUntil = 0;
  }

  pulse() {
    this.pulseUntil = performance.now() + 2400;
  }

  sample(mode: PropMode, dt: number, now: number) {
    this.elapsed += dt;
    const busy = now < this.pulseUntil || ((this.elapsed + 5.2) % 11.4) < 4.2;
    if (busy) this.phase += dt * frequencies[mode];
    return { ...samplePartyProp(mode, this.elapsed, this.phase, busy), busy, phase: this.phase };
  }
}

/** KuroCat companion-stage poses. Activity can be a local pulse or an ambient burst. */
export function samplePartyProp(mode: PropMode, elapsed: number, phase: number, busy: boolean) {
  const wave = Math.sin(phase);
  const sway = Math.sin(elapsed * .95);
  const flipProgress = Math.min(1, Math.max(0, ((phase / 2.2) % 2.7 - .55) * 1.85));
  const flip = mode === 'book' && busy && flipProgress < 1 ? flipProgress : 0;
  const flipAngle = smooth(flip) * Math.PI;
  let pose: DuoChoreoPose;
  if (!busy) {
    pose = {
      active: true, squash: mode === 'cushion' ? .11 : .08,
      headPitch: mode === 'book' ? .14 : .02, headRoll: sway * .05,
      headYaw: sway * .05, gazeX: sway * .22, gazeY: mode === 'book' ? -.45 : .04,
      blush: mode === 'cushion' ? .18 : .06, tailSpeedBoost: -.25,
    };
  } else if (mode === 'cushion') {
    const height = (w: number) => .22 + Math.max(0, w) * .14 + Math.min(0, w) * .04;
    pose = {
      active: true, shiftX: wave * .055, hunchZ: .06, squash: .06 + Math.abs(wave) * .05,
      headPitch: .08, headRoll: wave * .11, headYaw: wave * .06, squint: true, blush: .42,
      leftPawWorld: { x: -.26, y: height(wave), z: .8 },
      rightPawWorld: { x: .30, y: height(-wave), z: .8 },
      tailSpeedBoost: 1.1, tailWagBoost: .35,
    };
  } else if (mode === 'scratcher') {
    const lift = Math.cos(phase);
    pose = {
      active: true, shiftX: wave * .045, hunchZ: .12, squash: .06,
      headPitch: .16, headRoll: wave * .08, gazeX: wave * .28, gazeY: -.65, squint: true, blush: .30,
      leftPawWorld: { x: -.25, y: .18 + Math.max(0, lift) * .09, z: .93 + wave * .15 },
      rightPawWorld: { x: .29, y: .18 + Math.max(0, -lift) * .09, z: .93 - wave * .15 },
      tailSpeedBoost: 1.6, tailWagBoost: .45,
    };
  } else {
    const scan = wave * .42;
    pose = {
      active: true, hunchZ: .11, squash: .06, headPitch: .22 + Math.sin(phase * 2) * .02,
      headYaw: scan * .22, headRoll: -scan * .08, gazeX: scan, gazeY: -.72,
      leftPawWorld: { x: -.34, y: .17, z: .88 },
      rightPawWorld: flip ? { x: .38 - smooth(Math.min(1, flip / .85)) * .62,
        y: .22 + Math.sin(flip * Math.PI) * .20, z: .94 } : { x: .34, y: .17, z: .88 },
      tailSpeedBoost: .4,
    };
  }
  return { pose, flipAngle };
}

/** Prop layers for the KuroCat 2D renderer, painted under the cat and its paws. */
export function drawPartyProp2D(ctx: CanvasRenderingContext2D, mode: PropMode, x: number, y: number,
  phase: number, flipAngle: number, busy: boolean) {
  ctx.save();
  ctx.translate(x, y);
  if (mode === 'cushion') {
    const press = busy ? Math.abs(Math.sin(phase)) * .14 : 0;
    ctx.scale(1 + press * .25, 1 - press);
    const fill = ctx.createLinearGradient(0, -18, 0, 22);
    fill.addColorStop(0, '#f3cf9e');
    fill.addColorStop(1, '#c88857');
    ctx.fillStyle = fill;
    ctx.strokeStyle = '#e6b87c';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(0, 0, 79, 21, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([2, 4]);
    ctx.strokeStyle = '#ffe8c9';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(0, 2, 72, 16, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (mode === 'scratcher') {
    const shake = busy ? Math.sin(phase * 2) : 0;
    ctx.translate(shake * 1.2, 10);
    ctx.fillStyle = '#9c6236';
    ctx.beginPath();
    ctx.roundRect(-54, -13, 108, 27, 4);
    ctx.fill();
    ctx.fillStyle = '#e8c18c';
    ctx.fillRect(-48, -11, 96, 19);
    ctx.strokeStyle = '#bb8c58';
    ctx.lineWidth = 1;
    for (let i = -47; i <= 47; i += 3) {
      ctx.beginPath();
      ctx.moveTo(i, -10);
      ctx.lineTo(i - 1, 7);
      ctx.stroke();
    }
    ctx.fillStyle = '#7ef2c4';
    ctx.beginPath();
    ctx.arc(-43 + shake * 2, 9, 8, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.translate(0, 10);
    ctx.fillStyle = '#4c75ad';
    ctx.beginPath();
    ctx.roundRect(-54, -14, 108, 28, 4);
    ctx.fill();
    ctx.fillStyle = '#fff4d8';
    ctx.fillRect(-50, -14, 100, 23);
    ctx.strokeStyle = '#cfbaa0';
    ctx.lineWidth = 1;
    for (let i = -8; i <= 6; i += 4) {
      ctx.beginPath();
      ctx.moveTo(-44, i);
      ctx.lineTo(-8, i + 2);
      ctx.moveTo(8, i + 2);
      ctx.lineTo(44, i);
      ctx.stroke();
    }
    ctx.fillStyle = '#f25c73';
    ctx.fillRect(-3, 8, 6, 10);
    if (flipAngle) {
      const edge = Math.cos(flipAngle) * 49;
      const lift = Math.sin(flipAngle) * 24;
      ctx.fillStyle = '#fff7df';
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(edge, -14 - lift);
      ctx.lineTo(edge, 7 - lift);
      ctx.lineTo(0, 10);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

export function paintPartyProp(ctx: CanvasRenderingContext2D, x: number, y: number,
  mode: PropMode, frame: ReturnType<PartyPropMotion['sample']>) {
  drawPartyProp2D(ctx, mode, x, y, frame.phase, frame.flipAngle, frame.busy);
}
