import {
  DEFAULT_CAT_NAME_TAG,
  NAME_TAG_MATERIALS,
  NAME_TAG_SIZE_SCALE,
  NAME_TAG_STRAPS,
  drawEngravedTextFitted,
  drawMiniPawVector,
  sanitizeTagName,
  type CatNameTagConfig,
} from './catNameTag';

export interface NameTagHitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function traceFishPath2D(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const sx = w / 0.54;
  const sy = -h / 0.304;
  ctx.beginPath();
  ctx.moveTo(-0.268 * sx, 0);
  ctx.bezierCurveTo(-0.265 * sx, 0.112 * sy, -0.155 * sx, 0.150 * sy, -0.045 * sx, 0.150 * sy);
  ctx.bezierCurveTo(0.055 * sx, 0.150 * sy, 0.120 * sx, 0.088 * sy, 0.150 * sx, 0.038 * sy);
  ctx.bezierCurveTo(0.185 * sx, 0.082 * sy, 0.232 * sx, 0.125 * sy, 0.265 * sx, 0.118 * sy);
  ctx.bezierCurveTo(0.275 * sx, 0.095 * sy, 0.245 * sx, 0.036 * sy, 0.214 * sx, 0);
  ctx.bezierCurveTo(0.245 * sx, -0.036 * sy, 0.275 * sx, -0.095 * sy, 0.265 * sx, -0.118 * sy);
  ctx.bezierCurveTo(0.232 * sx, -0.125 * sy, 0.185 * sx, -0.082 * sy, 0.150 * sx, -0.038 * sy);
  ctx.bezierCurveTo(0.120 * sx, -0.088 * sy, 0.055 * sx, -0.150 * sy, -0.045 * sx, -0.150 * sy);
  ctx.bezierCurveTo(-0.155 * sx, -0.150 * sy, -0.265 * sx, -0.112 * sy, -0.268 * sx, 0);
  ctx.closePath();
}

/**
 * Lightweight 2D 小鱼干猫牌 (Little Fish Cat Name Tag) drawn inside KuroCat's scaled logical space.
 * Scales 100% proportionally in sync whenever the user zooms/scales the cat.
 */
export class CatNameTag2D {
  private config: CatNameTagConfig = { ...DEFAULT_CAT_NAME_TAG };
  private swingAngle = 0;
  private swingVel = 0;
  private bellAngle = 0;
  private bellVel = 0;
  private prevNeckX = 0;
  private hasPrevNeck = false;
  private glint = -1.2;
  private glintActive = false;
  private lastCollarRect: NameTagHitRect | null = null;

  public getConfig(): Readonly<CatNameTagConfig> {
    return this.config;
  }

  public setConfig(next: Partial<CatNameTagConfig>): void {
    const prevName = this.config.name;
    const prevEnabled = this.config.enabled;
    this.config = { ...this.config, ...next };
    if (this.config.enabled && (this.config.name !== prevName || !prevEnabled)) {
      this.triggerGlint();
      this.kick(0.6);
    }
  }

  public isCollarActive(): boolean {
    return this.config.collarEnabled ?? this.config.enabled;
  }

  public triggerGlint(): void {
    this.glint = -0.6;
    this.glintActive = true;
  }

  public kick(strength = 1.0): void {
    const dir = Math.random() < 0.5 ? -1 : 1;
    this.swingVel += dir * 2.7 * strength;
    this.bellVel -= dir * 3.5 * strength;
  }

  public onTypingImpulse(side: -1 | 1): void {
    if (!this.config.enabled) return;
    this.swingVel += side * 0.68;
    this.bellVel += side * 1.05;
  }

  public hitTestLogical(lx: number, ly: number): boolean {
    const r = this.lastCollarRect;
    return this.config.enabled && r !== null && lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h;
  }

  public step(dtRaw: number, neckX: number, scruffSwing: number, scruffAmt: number): void {
    const dt = Math.max(0.001, Math.min(0.05, dtRaw));
    if (this.glintActive) {
      this.glint += dt * 2.2;
      if (this.glint > 1.8) {
        this.glintActive = false;
        this.glint = -1.2;
      }
    }
    const dx = this.hasPrevNeck ? (neckX - this.prevNeckX) / dt : 0;
    this.prevNeckX = neckX;
    this.hasPrevNeck = true;

    const target = Math.max(-0.42, Math.min(0.42, -dx * 0.0022 + scruffSwing * scruffAmt * 0.34));
    const w = 2 * Math.PI * 2.4;
    const damp = 0.36;
    this.swingVel += (w * w * (target - this.swingAngle) - 2 * damp * w * this.swingVel) * dt;
    this.swingAngle += this.swingVel * dt;

    const wb = 2 * Math.PI * 2.9;
    this.bellVel += (wb * wb * (target * 1.15 - this.bellAngle) - 2 * 0.32 * wb * this.bellVel) * dt;
    this.bellAngle += this.bellVel * dt;
  }

  public drawCollarTag(
    ctx: CanvasRenderingContext2D,
    neckX: number,
    neckY: number,
    neckHalfW: number,
    headTilt: number,
  ): void {
    this.lastCollarRect = null;
    if (!this.isCollarActive()) return;

    const pal = NAME_TAG_MATERIALS[this.config.material];
    const strap = NAME_TAG_STRAPS[this.config.strap];
    const scale = NAME_TAG_SIZE_SCALE[this.config.size];
    const name = sanitizeTagName(this.config.name) || 'Kuro';

    ctx.save();
    ctx.translate(neckX, neckY);
    ctx.rotate(headTilt * 0.32);

    const rx = neckHalfW * 0.96;
    const dip = 10;

    // 1) Collar strap or ball chain
    if (strap.isChain) {
      const beads = 19;
      for (let i = 0; i <= beads; i++) {
        const u = i / beads;
        const bx = (u * 2 - 1) * rx;
        const by = (1 - (u * 2 - 1) * (u * 2 - 1)) * dip;
        ctx.fillStyle = strap.chainColor || pal.ringColor;
        ctx.beginPath();
        ctx.arc(bx, by, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = strap.chainHighlight || '#ffffff';
        ctx.beginPath();
        ctx.arc(bx - 0.6, by - 0.6, 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(-rx, 1.4);
      ctx.quadraticCurveTo(0, dip + 6, rx, 1.4);
      ctx.strokeStyle = 'rgba(0,0,0,0.26)';
      ctx.lineWidth = 6.4;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-rx, 0);
      ctx.quadraticCurveTo(0, dip + 4.8, rx, 0);
      ctx.strokeStyle = strap.edgeColor;
      ctx.lineWidth = 5.4;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-rx, -0.4);
      ctx.quadraticCurveTo(0, dip + 4.1, rx, -0.4);
      ctx.strokeStyle = strap.color;
      ctx.lineWidth = 3.8;
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 2) Optional petite micro-bell
    if (this.config.withBell) {
      ctx.save();
      ctx.translate(15.2 * scale, dip + 2.8);
      ctx.rotate(this.bellAngle - headTilt * 0.32);
      ctx.fillStyle = '#e8b842';
      ctx.strokeStyle = '#735012';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.arc(0, 4.9, 3.8 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#332208';
      ctx.fillRect(-2.1 * scale, 5.7, 4.2 * scale, 1.05);
      ctx.fillStyle = '#fff8dc';
      ctx.beginPath();
      ctx.arc(-1.2 * scale, 3.5, 1.05 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (!this.config.enabled) {
      ctx.restore();
      return;
    }

    // 3) Little Fish Charm (小鱼干猫牌 — compact petite proportion matching 3D)
    const w = 48 * scale;
    const h = 26.5 * scale;

    ctx.save();
    ctx.translate(0, dip + 3.2);
    ctx.rotate(this.swingAngle - headTilt * 0.32);

    ctx.strokeStyle = strap.chainColor || pal.ringColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 2.5, 2.7, 0, Math.PI * 2);
    ctx.stroke();

    const tagCy = h * 0.5 + 4.1;
    ctx.translate(0, tagCy);

    // Soft cast shadow on fur
    ctx.save();
    ctx.translate(0, 1.8);
    traceFishPath2D(ctx, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fill();
    ctx.restore();

    // Main brushed/enamel fill
    traceFishPath2D(ctx, w, h);
    const grad = ctx.createLinearGradient(-w * 0.35, -h * 0.5, w * 0.35, h * 0.5);
    grad.addColorStop(0, pal.baseTop);
    grad.addColorStop(0.55, pal.baseMid);
    grad.addColorStop(1, pal.baseBottom);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = pal.rimColor;
    ctx.stroke();

    ctx.save();
    traceFishPath2D(ctx, w, h);
    ctx.clip();

    // Fish eye dot + tail fin accent
    ctx.fillStyle = pal.textColor;
    ctx.beginPath();
    ctx.arc(-w * 0.385, -h * 0.04, 1.2 * scale, 0, Math.PI * 2);
    ctx.fill();

    if (this.config.showPawIcon) {
      drawMiniPawVector(ctx, -w * 0.05, -h * 0.26, 2.2 * scale, pal.pawColor);
    }
    drawEngravedTextFitted(
      ctx,
      name,
      -w * 0.05,
      this.config.showPawIcon ? h * 0.09 : 0.45,
      w * 0.58,
      11.8 * scale,
      7.2 * scale,
      this.config.fontStyle,
      pal,
      700,
    );

    if (this.glintActive) {
      const gx = (this.glint - 0.5) * w * 1.4;
      const shimmer = ctx.createLinearGradient(gx - 14, -h * 0.5, gx + 14, h * 0.5);
      shimmer.addColorStop(0, 'rgba(255,250,225,0)');
      shimmer.addColorStop(0.5, 'rgba(255,250,225,0.62)');
      shimmer.addColorStop(1, 'rgba(255,250,225,0)');
      ctx.fillStyle = shimmer;
      ctx.fillRect(-w * 0.6, -h * 0.6, w * 1.2, h * 1.2);
    }
    ctx.restore();

    ctx.restore();
    ctx.restore();

    this.lastCollarRect = {
      x: neckX - w * 0.6,
      y: neckY + dip + 4,
      w: w * 1.2,
      h: h + 14,
    };
  }
}
