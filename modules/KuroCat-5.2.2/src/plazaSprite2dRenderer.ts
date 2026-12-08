import type { Sprite2DLayerKey, Sprite2DSpec } from './wardrobeTypes';

export interface PlazaSprite2DFrameState {
  dt: number;
  catCenterX: number;
  catTopY: number;
  catBaseY: number;
  catHeight: number;
  kbCenterY: number;
  kbHeight: number;
  lookX: number;
  lookY: number;
  leftTapTarget: number;
  rightTapTarget: number;
  leftOffsetX: number;
  rightOffsetX: number;
  squash: number;
  headTilt: number;
  purrShift: number;
  scruffAmount: number;
  scruffSwing: number;
  petEnergy: number;
  boopAmount: number;
  sleepAmount: number;
  blinkProgress: number;
  privacyMode: boolean;
  /** True while user is actively moving or clicking the desk mouse/trackpad. */
  mouseActive?: boolean;
  mouseLeftDown?: boolean;
  mouseRightDown?: boolean;
  /** Current logical canvas position of the desk mouse top (viewer-left). */
  mouseTarget?: { x: number; y: number } | null;
  /** Resting logical canvas home position of the desk mouse (for delta tracking on custom leftPawMouse layers). */
  mouseHome?: { x: number; y: number } | null;
  /** Continuous AI-companion "Thinking (思考中)" pose weight [0, 1] and phase-accumulated clock. */
  thinkAmt?: number;
  thinkPhase?: number;
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function approach(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

interface ComputedSpriteTransform {
  cx: number;
  cy: number;
  boxSize: number;
  sx: number;
  sy: number;
  rot: number;
  mouseDxTotal: number;
  mouseDyTotal: number;
  bodyShiftRatio: number;
  mouseMoveDx: number;
  mouseMoveDy: number;
  thinkAmt: number;
  thinkPhase: number;
}

/**
 * Desktop Canvas 2D renderer for Skin Plaza `kind: "sprite_2d"` layered characters.
 * Integrates cleanly with KuroCat's real 2D mechanical keyboard, mouse, Edge-Peek,
 * scruff drag, pet/boop/sleep/privacy modes, and strictly uses phase-accumulated timers.
 *
 * Mouse grip works in two automatic tiers:
 * 1. If the skin supplies an optional `leftPawMouse` pose layer, it switches smoothly to that
 *    layer while tracking live mouse displacement & clicks.
 * 2. Otherwise (all existing 12-slot skins), the engine automatically blends a natural body
 *    side-lean + leftPaw reach straight onto KuroCat's left-side desk mouse!
 */
export class PlazaSprite2DRenderer {
  private spec: Sprite2DSpec | null = null;
  private specSig = '';
  private images = new Map<Sprite2DLayerKey, HTMLImageElement>();
  private onImageReady: (() => void) | null = null;

  // Strictly phase-accumulated animation clocks (no elapsed * dynamicFreq glitches)
  private breathPhase = 0;
  private tailPhase = 0;
  private leftTap = 0;
  private rightTap = 0;

  // Smooth mouse-grip blend & click depression states
  private mouseBlend = 0;
  private mousePress = 0;

  public setOnImageReady(cb: (() => void) | null): void {
    this.onImageReady = cb;
  }

  public isActive(): boolean {
    return this.spec !== null;
  }

  public shouldShowKeyboard(): boolean {
    return this.spec ? this.spec.showKuroKeyboard !== false : true;
  }

  public setSpec(spec: Sprite2DSpec | null): void {
    if (!spec || !spec.layers || Object.keys(spec.layers).length === 0) {
      if (this.spec !== null) {
        this.spec = null;
        this.specSig = '';
        this.images.clear();
        this.mouseBlend = 0;
        this.mousePress = 0;
      }
      return;
    }

    const sig = Object.entries(spec.layers)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v?.assetId || ''}:${v?.dataUrl ? v.dataUrl.length : v?.url || ''}`)
      .join('|');
    if (sig === this.specSig && this.spec) {
      this.spec = spec;
      return;
    }

    this.spec = spec;
    this.specSig = sig;
    this.images.clear();

    const loadToken = sig;
    for (const [k, ref] of Object.entries(spec.layers)) {
      if (!ref) continue;
      const src = ref.dataUrl || ref.url;
      if (!src) continue;
      const img = new Image();
      if (!src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        if (this.specSig !== loadToken) return;
        this.images.set(k as Sprite2DLayerKey, img);
        this.onImageReady?.();
      };
      img.src = src;
    }
  }

  public clear(): void {
    this.setSpec(null);
  }

  private computeTransform(state: PlazaSprite2DFrameState): ComputedSpriteTransform {
    const dt = Math.min(0.05, Math.max(0.001, state.dt));
    const breathFreq = state.sleepAmount > 0.35 ? 1.35 : 2.35;
    const tailFreq = state.sleepAmount > 0.35 ? 1.1 : 3.0;
    this.breathPhase = (this.breathPhase + dt * breathFreq) % (Math.PI * 2);
    this.tailPhase = (this.tailPhase + dt * tailFreq) % (Math.PI * 2);

    const mouseWanted =
      Boolean(state.mouseActive) &&
      !state.privacyMode &&
      state.sleepAmount < 0.45 &&
      state.scruffAmount < 0.2;
    const clickWanted = mouseWanted && Boolean(state.mouseLeftDown || state.mouseRightDown);

    this.mouseBlend += ((mouseWanted ? 1 : 0) - this.mouseBlend) * approach(12, dt);
    if (this.mouseBlend < 0.003 && !mouseWanted) this.mouseBlend = 0;

    this.mousePress += ((clickWanted ? 1 : 0) - this.mousePress) * approach(28, dt);
    if (this.mousePress < 0.003 && !clickWanted) this.mousePress = 0;

    // Smooth snappy rise + natural spring decay for left & right paw strikes
    const riseRate = Math.min(1, dt * 36);
    const fallRate = Math.min(1, dt * 15);
    const effectiveLeftTap = mouseWanted ? 0 : state.leftTapTarget;
    this.leftTap +=
      (effectiveLeftTap - this.leftTap) * (effectiveLeftTap > this.leftTap ? riseRate : fallRate);
    this.rightTap +=
      (state.rightTapTarget - this.rightTap) * (state.rightTapTarget > this.rightTap ? riseRate : fallRate);

    const amp = this.spec?.breathAmp ?? 0.025;
    const breath = Math.sin(this.breathPhase) * amp * (1 + state.sleepAmount * 0.45);
    const typingSquash = Math.max(-0.08, Math.min(0.12, state.squash * 0.07));
    const scruffStretch = state.scruffAmount * 0.08;

    const sy = 1 + breath - typingSquash + scruffStretch - this.mousePress * 0.015;
    const sx = 1 - breath * 0.55 + typingSquash * 0.65 - scruffStretch * 0.55 + this.mousePress * 0.01;

    // Fit cleanly right above KuroCat's 2D mechanical keyboard so the sprite rests naturally on the desk
    // (bottom 80%..100% tucks neatly behind the 316..390 keyboard deck with zero floating gap or bottom bleed)
    const kbTop = state.kbCenterY - state.kbHeight * 0.5;
    const boxSize = Math.max(216, Math.min(268, state.catHeight * 1.18));
    const petBob = state.petEnergy > 0.05 ? -Math.abs(Math.sin(this.breathPhase * 2.4)) * 5 * state.petEnergy : 0;
    const boopLift = state.boopAmount > 0.02 ? -state.boopAmount * 7 : 0;
    const scruffLift = -state.scruffAmount * 22;

    const mouseCfg = this.spec?.mouse;
    const hasCustomMouseLayer = this.images.has('leftPawMouse');
    const bodyShiftRatio = clampNum(
      mouseCfg?.bodyShiftRatio ?? (hasCustomMouseLayer ? 0.24 : 0.36),
      0,
      0.65,
    );

    const restPawX = state.catCenterX - boxSize * 0.22;
    const restPawY = kbTop + 8;
    const mouseDxTotal = state.mouseTarget
      ? clampNum(state.mouseTarget.x - restPawX, -boxSize * 0.56, boxSize * 0.14)
      : -boxSize * 0.36;
    const mouseDyTotal = state.mouseTarget
      ? clampNum(state.mouseTarget.y - restPawY, -boxSize * 0.16, boxSize * 0.24)
      : boxSize * 0.05;

    const mouseMoveDx =
      state.mouseTarget && state.mouseHome
        ? clampNum(state.mouseTarget.x - state.mouseHome.x, -22, 22)
        : 0;
    const mouseMoveDy =
      state.mouseTarget && state.mouseHome
        ? clampNum(state.mouseTarget.y - state.mouseHome.y, -14, 14)
        : 0;

    const bodyShiftX = mouseDxTotal * bodyShiftRatio * this.mouseBlend;
    const thinkAmt =
      !state.privacyMode && state.sleepAmount < 0.35 && state.scruffAmount < 0.15
        ? clampNum(state.thinkAmt ?? 0, 0, 1) * (1 - this.mouseBlend)
        : 0;
    const thinkPhase = state.thinkPhase ?? 0;

    const cx = state.catCenterX + state.purrShift + bodyShiftX;
    const cy =
      (this.shouldShowKeyboard() ? kbTop - boxSize * 0.26 : state.catTopY + state.catHeight * 0.52) +
      petBob +
      boopLift +
      scruffLift +
      this.mousePress * 1.5 -
      Math.sin(thinkPhase) * 1.6 * thinkAmt;
    const rot =
      state.headTilt * 0.28 +
      state.scruffSwing * 0.24 * Math.max(0.25, state.scruffAmount) +
      (this.rightTap - this.leftTap) * 0.028 -
      this.mouseBlend * 0.055 +
      (0.055 + Math.sin(thinkPhase) * 0.024) * thinkAmt;

    return {
      cx,
      cy,
      boxSize,
      sx,
      sy,
      rot,
      mouseDxTotal,
      mouseDyTotal,
      bodyShiftRatio,
      mouseMoveDx,
      mouseMoveDy,
      thinkAmt,
      thinkPhase,
    };
  }

  private drawLayer(
    ctx: CanvasRenderingContext2D,
    key: Sprite2DLayerKey,
    boxSize: number,
    extraRotDeg = 0,
    extraDx = 0,
    extraDy = 0,
  ): void {
    const img = this.images.get(key);
    const ref = this.spec?.layers[key];
    if (!img || !ref) return;
    const scale = ref.scale ?? 1;
    const px = ((ref.pivotX ?? 0.5) - 0.5) * boxSize;
    const py = ((ref.pivotY ?? 0.5) - 0.5) * boxSize;
    ctx.save();
    ctx.translate((ref.x ?? 0) * boxSize * 0.5 + extraDx + px, (ref.y ?? 0) * boxSize * 0.5 + extraDy + py);
    if (extraRotDeg) ctx.rotate((extraRotDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -boxSize / 2 - px, -boxSize / 2 - py, boxSize, boxSize);
    ctx.restore();
  }

  private lastTransform: ComputedSpriteTransform | null = null;

  /** Layer 1 (behind keyboard): tail, base body, cursor-tracking eyes, expressions & overlay. */
  public renderBody(ctx: CanvasRenderingContext2D, state: PlazaSprite2DFrameState): void {
    if (!this.spec) return;
    const tf = this.computeTransform(state);
    this.lastTransform = tf;

    ctx.save();
    ctx.translate(tf.cx, tf.cy);
    ctx.rotate(tf.rot);
    ctx.scale(tf.sx, tf.sy);

    this.drawLayer(ctx, 'tail', tf.boxSize, Math.sin(this.tailPhase) * 9);
    this.drawLayer(ctx, 'base', tf.boxSize);
    this.drawLayer(
      ctx,
      'eyes',
      tf.boxSize,
      0,
      Math.max(-1, Math.min(1, state.lookX)) * tf.boxSize * 0.02,
      Math.max(-1, Math.min(1, state.lookY)) * tf.boxSize * 0.015,
    );

    if (state.privacyMode && this.images.has('privacy')) {
      this.drawLayer(ctx, 'privacy', tf.boxSize);
    } else if (state.sleepAmount > 0.45 && this.images.has('sleep')) {
      this.drawLayer(ctx, 'sleep', tf.boxSize);
    } else if (state.petEnergy > 0.25 && this.images.has('happy')) {
      this.drawLayer(ctx, 'happy', tf.boxSize);
    } else if (state.blinkProgress > 0.45 && this.images.has('blink')) {
      this.drawLayer(ctx, 'blink', tf.boxSize);
    }

    this.drawLayer(ctx, 'overlay', tf.boxSize);
    ctx.restore();
  }

  /** Layer 3 (in front of keyboard): left & right paws slapping real pressed keys or gripping the desk mouse. */
  public renderPaws(ctx: CanvasRenderingContext2D, state: PlazaSprite2DFrameState): void {
    if (!this.spec) return;
    const tf = this.lastTransform ?? this.computeTransform(state);

    ctx.save();
    ctx.translate(tf.cx, tf.cy);
    ctx.rotate(tf.rot);
    ctx.scale(tf.sx, tf.sy);

    const strikeDrop = tf.boxSize * 0.075;
    const mb = this.mouseBlend;
    const mouseCfg = this.spec.mouse;
    const extraReachX = clampNum(mouseCfg?.reachX ?? 0, -0.6, 0.6) * tf.boxSize * 0.5;
    const extraReachY = clampNum(mouseCfg?.reachY ?? 0, -0.4, 0.4) * tf.boxSize * 0.5;
    const clickDrop = this.mousePress * tf.boxSize * 0.024;

    const lpRef = this.spec.layers.leftPaw;
    if (mb > 0.25 && this.images.has('leftPawMouse')) {
      // Tier 1: Author-drawn dedicated mouse-holding paw layer with live mouse delta tracking
      const mRef = this.spec.layers.leftPawMouse;
      const baseDeg = mRef?.restDeg ?? 0;
      const clickDeg = mRef?.tapDeg ?? baseDeg - 5;
      const deg = baseDeg + (clickDeg - baseDeg) * this.mousePress;
      const followDx = tf.mouseMoveDx * 0.72 + extraReachX;
      const followDy = tf.mouseMoveDy * 0.72 + extraReachY + clickDrop;
      this.drawLayer(ctx, 'leftPawMouse', tf.boxSize, deg, followDx, followDy);
    } else if (mb > 0.01) {
      // Tier 2: Zero-config built-in mouse reach — smoothly slides & tilts leftPaw onto the left desk mouse
      const restDeg = lpRef?.restDeg ?? 0;
      const tapDeg = lpRef?.tapDeg ?? -16;
      const keyDeg = restDeg + (tapDeg - restDeg) * this.leftTap;
      const mouseTilt = clampNum(mouseCfg?.tiltDeg ?? 14, -45, 45);
      const mouseDeg = restDeg + mouseTilt - this.mousePress * 5;
      const deg = keyDeg * (1 - mb) + mouseDeg * mb;

      const pawReachX = tf.mouseDxTotal * (1 - tf.bodyShiftRatio) + extraReachX;
      const pawReachY = tf.mouseDyTotal * 0.85 + extraReachY + clickDrop;
      const dx = state.leftOffsetX * (1 - mb) + pawReachX * mb;
      const dy = this.leftTap * strikeDrop * (1 - mb) + pawReachY * mb;
      this.drawLayer(ctx, 'leftPaw', tf.boxSize, deg, dx, dy);
    } else if (this.leftTap > 0.35 && this.images.has('leftPawDown')) {
      this.drawLayer(ctx, 'leftPawDown', tf.boxSize, 0, state.leftOffsetX, this.leftTap * tf.boxSize * 0.02);
    } else {
      const restDeg = lpRef?.restDeg ?? 0;
      const tapDeg = lpRef?.tapDeg ?? -16;
      const deg = restDeg + (tapDeg - restDeg) * this.leftTap;
      this.drawLayer(ctx, 'leftPaw', tf.boxSize, deg, state.leftOffsetX, this.leftTap * strikeDrop);
    }

    const rpRef = this.spec.layers.rightPaw;
    if (this.rightTap > 0.35 && this.images.has('rightPawDown')) {
      this.drawLayer(ctx, 'rightPawDown', tf.boxSize, 0, state.rightOffsetX, this.rightTap * tf.boxSize * 0.02);
    } else {
      const restDeg = rpRef?.restDeg ?? 0;
      const tapDeg = rpRef?.tapDeg ?? 16;
      const baseDeg = restDeg + (tapDeg - restDeg) * this.rightTap;
      const ta = tf.thinkAmt * (1 - Math.min(1, this.rightTap * 5));
      const thinkDx = -tf.boxSize * 0.045 * ta;
      const thinkDy = (-tf.boxSize * 0.115 + Math.sin(tf.thinkPhase * 2.0) * 2.0) * ta;
      const deg = baseDeg - 22 * ta;
      const dx = state.rightOffsetX * (1 - ta) + thinkDx;
      const dy = this.rightTap * strikeDrop * (1 - ta) + thinkDy;
      this.drawLayer(ctx, 'rightPaw', tf.boxSize, deg, dx, dy);
    }

    ctx.restore();
  }

  public getCrownAnchor(): { x: number; y: number; tilt: number } {
    const tf = this.lastTransform;
    if (!tf) return { x: 196, y: 92, tilt: 0 };
    return {
      x: tf.cx,
      y: tf.cy - tf.boxSize * 0.44,
      tilt: tf.rot,
    };
  }
}
