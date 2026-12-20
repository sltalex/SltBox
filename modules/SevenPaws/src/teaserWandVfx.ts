import type { TeaserWandVisualState } from './teaserWandTypes';

type ParticleKind = 'dust' | 'star' | 'feather' | 'heart' | 'speedline';

interface ComicParticle {
  active: boolean;
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  age: number;
  maxAge: number;
  color: string;
}

const POOL_SIZE = 32;
const FEATHER_COLORS = ['#fb923c', '#f43f5e', '#facc15', '#22d3ee', '#a855f7'];

/**
 * Ultra-lightweight 2D comic VFX overlay canvas (sits inside the compact pet window):
 * - Pre-allocated 32-particle pool (zero GC).
 * - Releases its backing bitmap (width=height=0) immediately on stop() => 0 MB RAM when idle!
 * - Strictly phase-accumulated wiggle arcs, speed lines, dust puffs, bonk stars, and catch feathers.
 */
export class TeaserWandComicVfx {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly pool: ComicParticle[] = [];
  private dustCooldown = 0;
  private speedCooldown = 0;
  private wiggleArcPhase = 0;
  private prevState: TeaserWandVisualState['btState'] = 'watch';
  private prevPounceProgress = 0;

  constructor() {
    for (let i = 0; i < POOL_SIZE; i++) {
      this.pool.push({
        active: false,
        kind: 'dust',
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        size: 8,
        rot: 0,
        vrot: 0,
        age: 0,
        maxAge: 0.5,
        color: '#ffffff',
      });
    }
  }

  public mount(stage?: HTMLElement): void {
    if (this.canvas) return;
    const c = document.createElement('canvas');
    c.id = 'teaser-wand-vfx-canvas';
    c.style.cssText = [
      stage ? 'position:absolute' : 'position:fixed',
      'top:0',
      'right:0',
      'bottom:0',
      'left:0',
      'inset:0',
      'width:100%',
      'height:100%',
      'pointer-events:none',
      'z-index:9990',
    ].join(';');
    (stage ?? document.body).appendChild(c);
    this.canvas = c;
    this.ctx = c.getContext('2d');
    this.syncSize();
  }

  public unmount(): void {
    for (const p of this.pool) p.active = false;
    if (this.canvas) {
      // Release backing GPU/RAM bitmap immediately
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas.remove();
      this.canvas = null;
      this.ctx = null;
    }
    this.prevState = 'watch';
    this.prevPounceProgress = 0;
  }

  private syncSize(): { w: number; h: number; dpr: number } {
    const c = this.canvas;
    if (!c) return { w: 0, h: 0, dpr: 1 };
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, c.clientWidth);
    const h = Math.max(1, c.clientHeight);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (c.width !== pw || c.height !== ph) {
      c.width = pw;
      c.height = ph;
    }
    return { w, h, dpr };
  }

  private spawn(
    kind: ParticleKind,
    x: number,
    y: number,
    vx: number,
    vy: number,
    size: number,
    maxAge: number,
    color: string,
    rot = 0,
    vrot = 0,
  ): void {
    for (const p of this.pool) {
      if (!p.active) {
        p.active = true;
        p.kind = kind;
        p.x = x;
        p.y = y;
        p.vx = vx;
        p.vy = vy;
        p.size = size;
        p.rot = rot;
        p.vrot = vrot;
        p.age = 0;
        p.maxAge = maxAge;
        p.color = color;
        return;
      }
    }
  }

  public step(state: TeaserWandVisualState, dt: number): void {
    if (!this.canvas || !this.ctx) return;
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    const { w, h, dpr } = this.syncSize();
    const ctx = this.ctx;

    this.dustCooldown = Math.max(0, this.dustCooldown - safeDt);
    this.speedCooldown = Math.max(0, this.speedCooldown - safeDt);

    const cx = w * 0.5;
    const footY = h * 0.78;
    const hipY = h * 0.62;
    const headY = h * 0.34;

    // 1) One-shot state transition bursts
    if (state.btState === 'bonk' && this.prevState !== 'bonk') {
      // Comic impact stars bursting near the nose/head!
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + Math.random() * 0.4;
        const spd = 55 + Math.random() * 65;
        this.spawn(
          'star',
          cx,
          headY,
          Math.cos(ang) * spd,
          Math.sin(ang) * spd - 20,
          7 + Math.random() * 4,
          0.55 + Math.random() * 0.25,
          i % 2 === 0 ? '#fde047' : '#fffbeb',
          Math.random() * Math.PI,
          (Math.random() - 0.5) * 8,
        );
      }
    } else if (state.btState === 'catch' && this.prevState !== 'catch') {
      // Celebratory shed pheasant feathers + cute pink hearts!
      for (let i = 0; i < 6; i++) {
        const ang = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
        const spd = 45 + Math.random() * 60;
        this.spawn(
          'feather',
          cx + (Math.random() - 0.5) * 36,
          h * 0.48,
          Math.cos(ang) * spd,
          Math.sin(ang) * spd - 25,
          10 + Math.random() * 5,
          0.85 + Math.random() * 0.35,
          FEATHER_COLORS[i % FEATHER_COLORS.length],
          Math.random() * Math.PI * 2,
          (Math.random() - 0.5) * 5,
        );
      }
      for (let i = 0; i < 3; i++) {
        this.spawn(
          'heart',
          cx + (Math.random() - 0.5) * 54,
          headY + (Math.random() - 0.5) * 16,
          (Math.random() - 0.5) * 20,
          -42 - Math.random() * 25,
          8 + Math.random() * 3,
          0.75 + Math.random() * 0.2,
          '#fb7185',
        );
      }
    }

    // Parabolic landing dust puff when crossing u >= 0.80
    if (
      state.btState === 'pounce' &&
      (state.trajectory === 'parabola' || state.trajectory === 'curved_arc') &&
      this.prevPounceProgress < 0.80 &&
      state.pounceProgress >= 0.80
    ) {
      for (let i = 0; i < 5; i++) {
        const side = i < 2 ? -1 : 1;
        this.spawn(
          'dust',
          cx + side * (16 + Math.random() * 18),
          footY,
          side * (35 + Math.random() * 40),
          -14 - Math.random() * 18,
          9 + Math.random() * 6,
          0.42 + Math.random() * 0.16,
          'rgba(255,252,245,0.85)',
        );
      }
    }

    // 2) Continuous dust puffs during overshoot skid-brake OR chase drift U-turn!
    const wantSkidDust =
      (state.btState === 'pounce' && state.isSkidding) ||
      (state.btState === 'chase' && state.isDrifting);
    if (wantSkidDust && this.dustCooldown <= 0) {
      this.dustCooldown = 0.055;
      const kickDir = state.facing;
      this.spawn(
        'dust',
        cx + kickDir * (14 + Math.random() * 20),
        footY + (Math.random() - 0.5) * 8,
        kickDir * (28 + Math.random() * 34),
        -22 - Math.random() * 22,
        10 + Math.random() * 6,
        0.44,
        'rgba(255,250,240,0.82)',
      );
    }

    // 3) Subtle comic speed lines during fast flat_dash or chase sprint
    const speedMag = Math.hypot(state.velX, state.velY);
    const wantSpeedLines =
      (state.btState === 'pounce' &&
        (state.trajectory === 'flat_dash' || (state.trajectory === 'overshoot' && !state.isSkidding))) ||
      (state.btState === 'chase' && speedMag > 0.45);
    if (wantSpeedLines && this.speedCooldown <= 0) {
      this.speedCooldown = 0.06;
      const dirX = Math.abs(state.velX) > 0.1 ? Math.sign(state.velX) : state.facing;
      this.spawn(
        'speedline',
        cx - dirX * (22 + Math.random() * 26),
        h * (0.36 + Math.random() * 0.34),
        -dirX * (150 + Math.random() * 90),
        0,
        24 + Math.random() * 18,
        0.22,
        'rgba(255,255,255,0.68)',
      );
    }

    this.prevState = state.btState;
    this.prevPounceProgress = state.pounceProgress;

    // Check if anything is active to draw (skip canvas clear/render on completely idle frames!)
    let anyActive = false;
    for (const p of this.pool) {
      if (p.active) {
        anyActive = true;
        break;
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!anyActive) return;

    // 5) Step & render particles
    for (const p of this.pool) {
      if (!p.active) continue;
      p.age += safeDt;
      if (p.age >= p.maxAge) {
        p.active = false;
        continue;
      }
      const u = p.age / p.maxAge;
      const alpha = 1 - u * u;
      p.x += p.vx * safeDt;
      p.y += p.vy * safeDt;
      p.rot += p.vrot * safeDt;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);

      if (p.kind === 'dust') {
        p.vx *= Math.exp(-3.5 * safeDt);
        p.vy *= Math.exp(-2.5 * safeDt);
        const r = p.size * (0.65 + u * 0.75);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'speedline') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-p.size * 0.5, 0);
        ctx.lineTo(p.size * 0.5, 0);
        ctx.stroke();
      } else if (p.kind === 'star') {
        p.vy += 120 * safeDt;
        const r = p.size * (1 - u * 0.35);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          const rad = k % 2 === 0 ? r : r * 0.38;
          if (k === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
          else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
        }
        ctx.closePath();
        ctx.fill();
      } else if (p.kind === 'feather') {
        p.vy += 55 * safeDt;
        p.vx *= Math.exp(-1.8 * safeDt);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size, p.size * 0.36, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,248,232,0.85)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-p.size * 0.85, 0);
        ctx.lineTo(p.size * 0.85, 0);
        ctx.stroke();
      } else if (p.kind === 'heart') {
        const s = p.size * (0.85 + 0.25 * Math.sin(u * Math.PI));
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.moveTo(0, s * 0.35);
        ctx.bezierCurveTo(-s, -s * 0.35, -s * 0.55, -s, 0, -s * 0.35);
        ctx.bezierCurveTo(s * 0.55, -s, s, -s * 0.35, 0, s * 0.35);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
