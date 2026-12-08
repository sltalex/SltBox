import type { DaFeiYuFishingMetrics, DaFeiYuFishingPose, DaFeiYuLayout } from './dafeiyuRenderer';
import type {
  PeripheralKeyboardTheme,
  PeripheralMouseTheme,
  Sprite2DAnimeChibiSpec,
  Sprite2DSpec,
} from './wardrobeTypes';

function resolveAnimeChibiLayoutMetrics(layout: DaFeiYuLayout) {
  const id = layout.keyboardLayout ?? (layout.is108 ? '108' : '65');
  const kbTop = layout.kbCenterY - layout.kbHeight * 0.5;
  if (id === '108') {
    return {
      charX: 274,
      baseCharY: kbTop + 27,
      drawW: 254,
      mouseShiftTyping: -56,
      mouseShiftIdle: -74,
      typingShiftAmp: 18,
      maxMouseReach: 165,
    };
  }
  if (id === '98') {
    return {
      charX: 236,
      baseCharY: kbTop + 25,
      drawW: 252,
      mouseShiftTyping: -34,
      mouseShiftIdle: -44,
      typingShiftAmp: 15,
      maxMouseReach: 148,
    };
  }
  return {
    charX: 204,
    baseCharY: kbTop + 26,
    drawW: 246,
    mouseShiftTyping: -22,
    mouseShiftIdle: -28,
    typingShiftAmp: 11,
    maxMouseReach: 132,
  };
}

interface HandState {
  x: number;
  y: number;
  tx: number;
  ty: number;
  lastAt: number;
  squash: number;
  heldVks: Set<number>;
}

interface AccentRipple {
  x: number;
  y: number;
  r: number;
  life: number;
}

interface FloatingParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  kind: 'heart' | 'sparkle';
}

/**
 * Generic data-driven 2D anime chibi companion renderer for `sprite_2d` packages with `animeChibi.enabled`.
 * Loads all character sprites (idle / blink / happy) and optional themed mouse emblem strictly from the
 * local skin package spec (zero bundled personal artwork):
 * - Live2D gaze tracking, natural blinking, pet happy animation, privacy eye-cover, Edge-Peek hands
 * - Lengthwise-ribbed fitted anime sleeves emerging cleanly underneath cropped shoulder ruffles
 * - True two-handed alphanumeric G/H keyboard split (viewer & cat orientations) + arched mouse-cupping hand
 * - Seamless 2D sailboat fishing seating behind the curved mahogany gunwale with foreground rod/reel gripping fists
 */
export class AnimeChibi2DRenderer {
  private spec: Sprite2DSpec | null = null;
  private specSig = '';
  private sprites: Record<'idle' | 'blink' | 'happy', HTMLImageElement> | null = null;
  private mouseBadgeImg: HTMLImageElement | null = null;
  private onImageReady: (() => void) | null = null;

  private hairBangsCanvas: HTMLCanvasElement | null = null;
  private hairBangsAttempted = false;
  private shoulderRuffleCanvas: HTMLCanvasElement | null = null;
  private shoulderRuffleAttempted = false;

  private lastKeyAt = -10000;
  private lastKeyGazeAt = -10000;
  private lastKeyPtX = 246;
  private lastKeyPtY = 342;
  private lastMouseClickAt = -10000;
  private keyTimes: number[] = [];
  private typingHeat = 0;
  private blushLevel = 0;
  private moodTier: 0 | 1 | 2 = 0;
  private moodChangedAt = -10000;
  private nextBlinkAt = performance.now() + 3400 + Math.random() * 2600;
  private blinkUntil = 0;

  // Strictly phase-accumulated clocks (never elapsed * dynamicFreq)
  private breathPhase = 0;
  private cheerPhase = 0;
  private privacySwayPhase = 0;

  // Live2D eye gaze offset in native 224x278 logical sprite space
  private eyeGazeX = 0;
  private eyeGazeY = 0;
  private eyeGazeTargetX = 0;
  private eyeGazeTargetY = 0;

  private bodyShiftX = 0;
  private bodyShiftVel = 0;
  private bodyShiftTarget = 0;
  private bodyTilt = 0;
  private bodyTiltVel = 0;
  private bodyTiltTarget = 0;
  private bodyDiveY = 0;
  private bodyDiveTarget = 0;
  private bodyBob = 0;
  private leftHandTargetX = 68;
  private leftHandTargetY = 324;
  private rightHandTargetX = 310;
  private rightHandTargetY = 326;
  private handsInitialized = false;
  private lastLayoutKey = '';
  private lastIsPeeking = false;
  private lastPrivacyMode = false;

  private leftHand: HandState = {
    x: 68,
    y: 324,
    tx: 68,
    ty: 324,
    lastAt: -10000,
    squash: 0,
    heldVks: new Set(),
  };
  private rightHand: HandState = {
    x: 310,
    y: 326,
    tx: 310,
    ty: 326,
    lastAt: -10000,
    squash: 0,
    heldVks: new Set(),
  };

  private lastFishingGeom: {
    charCenterX: number;
    pivotY: number;
    pivotOff: number;
    drawW: number;
    drawH: number;
    headTilt: number;
    pierFootY: number;
  } | null = null;

  private ripples: AccentRipple[] = [];
  private particles: FloatingParticle[] = [];

  public setOnImageReady(cb: (() => void) | null): void {
    this.onImageReady = cb;
  }

  public isActive(): boolean {
    return Boolean(this.spec?.animeChibi?.enabled);
  }

  public getKeyboardTheme(): PeripheralKeyboardTheme {
    return this.spec?.peripheralTheme?.keyboard === 'foundation_rgb' ? 'foundation_rgb' : 'default';
  }

  public getMouseTheme(): PeripheralMouseTheme {
    return this.spec?.peripheralTheme?.mouse === 'milktea_rgb' ? 'milktea_rgb' : 'default';
  }

  public getMouseBadgeImage(): HTMLImageElement | null {
    return this.mouseBadgeImg;
  }

  public clear(): void {
    if (this.spec !== null) {
      this.spec = null;
      this.specSig = '';
      this.releaseSprites();
    }
  }

  public setSpec(spec: Sprite2DSpec | null): void {
    if (!spec?.animeChibi?.enabled || !spec.layers) {
      this.clear();
      return;
    }
    const baseSrc = spec.layers.base?.dataUrl || spec.layers.base?.url || '';
    if (!baseSrc) {
      this.clear();
      return;
    }
    const blinkSrc = spec.layers.blink?.dataUrl || spec.layers.blink?.url || baseSrc;
    const happySrc = spec.layers.happy?.dataUrl || spec.layers.happy?.url || baseSrc;
    const badgeSrc = spec.peripheralTheme?.mouseBadgeDataUrl || '';

    const sig = `${baseSrc.length}:${baseSrc.slice(0, 48)}|${blinkSrc.length}:${happySrc.length}|${badgeSrc.length}`;
    if (sig === this.specSig && this.spec) {
      this.spec = spec;
      return;
    }

    this.releaseSprites();
    this.spec = spec;
    this.specSig = sig;
    const token = sig;

    const mk = (src: string) => {
      const img = new Image();
      img.decoding = 'async';
      if (!src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        if (this.specSig !== token) return;
        this.onImageReady?.();
      };
      img.src = src;
      return img;
    };

    this.sprites = {
      idle: mk(baseSrc),
      blink: mk(blinkSrc),
      happy: mk(happySrc),
    };
    if (badgeSrc) {
      this.mouseBadgeImg = mk(badgeSrc);
    }
  }

  public releaseSprites(): void {
    if (this.sprites) {
      for (const img of Object.values(this.sprites)) {
        img.src = '';
      }
      this.sprites = null;
    }
    if (this.mouseBadgeImg) {
      this.mouseBadgeImg.src = '';
      this.mouseBadgeImg = null;
    }
    if (this.hairBangsCanvas) {
      this.hairBangsCanvas.width = 0;
      this.hairBangsCanvas.height = 0;
      this.hairBangsCanvas = null;
    }
    if (this.shoulderRuffleCanvas) {
      this.shoulderRuffleCanvas.width = 0;
      this.shoulderRuffleCanvas.height = 0;
      this.shoulderRuffleCanvas = null;
    }
    this.hairBangsAttempted = false;
    this.shoulderRuffleAttempted = false;
  }

  private getSleevePalette(): Required<NonNullable<Sprite2DAnimeChibiSpec['sleevePalette']>> {
    const p = this.spec?.animeChibi?.sleevePalette;
    return {
      top: p?.top || '#f3a9be',
      mid: p?.mid || '#fac2d1',
      bright: p?.bright || '#fbc9d6',
      cuff: p?.cuff || '#f4b3c5',
      rib: p?.rib || 'rgba(218, 128, 152, 0.50)',
      outline: p?.outline || '#4c292e',
      skin: p?.skin || '#fde7df',
    };
  }

  public onPrivacyModeChanged(active: boolean): void {
    if (active) {
      this.leftHand.heldVks.clear();
      this.rightHand.heldVks.clear();
      this.ripples.length = 0;
    }
  }

  public onPrivacyTyping(): void {
    this.bodyBob = Math.min(0.65, this.bodyBob + 0.42);
  }

  public resetLeftHandForMouse(): void {
    this.leftHand.lastAt = -10000;
  }

  public onMouseAction(now: number = performance.now()): void {
    this.lastMouseClickAt = now;
  }

  public getHandBusyState(now: number): { leftHeld: number; rightHeld: number; rightBusy: boolean } {
    const leftHeld = this.leftHand.heldVks.size;
    const rightHeld = this.rightHand.heldVks.size;
    const rightBusy = rightHeld > 0 || now - this.rightHand.lastAt < 135;
    return { leftHeld, rightHeld, rightBusy };
  }

  public triggerTailPreview(pt: { x: number; y: number }, layout: DaFeiYuLayout): void {
    if (layout.privacyMode) return;
    const now = performance.now();
    this.lastKeyGazeAt = now;
    this.lastKeyPtX = pt.x;
    this.lastKeyPtY = pt.y;
    this.rightHand.tx = pt.x;
    this.rightHand.ty = Math.min(layout.kbCenterY + 14, pt.y);
    this.rightHand.lastAt = now;
    this.rightHand.squash = 1;
    this.bodyBob = Math.min(1.0, this.bodyBob + 0.55);
    const normX = Math.max(-1, Math.min(1, (pt.x - layout.kbCenterX) / (layout.kbWidth * 0.46)));
    this.bodyTiltTarget = normX * 0.055;
    this.bodyShiftTarget = normX * 10;
    this.ripples.push({ x: pt.x, y: pt.y, r: 5, life: 1 });
    this.spawnParticles(pt.x, pt.y - 8, 2, true);
  }

  private resolveAlphaSplitX(layout: DaFeiYuLayout): number {
    const id = layout.keyboardLayout ?? (layout.is108 ? '108' : '65');
    const totalUnits = id === '108' ? 22.7 : id === '98' ? 19.5 : 15.0;
    const isCatFacing = layout.keyboardOrientation === 'cat';
    const splitFrac = isCatFacing ? 1 - 6.75 / totalUnits : 6.75 / totalUnits;
    return layout.kbCenterX + (splitFrac - 0.5) * layout.kbWidth;
  }

  private isMouseActiveNow(now: number, layout: DaFeiYuLayout): boolean {
    if (layout.privacyMode) return false;
    if (layout.mouseLeft || layout.mouseRight) return true;
    const mouseAge = now - layout.mouseActiveAt;
    if (mouseAge >= 800) return false;
    if (this.lastKeyAt > layout.mouseActiveAt + 40) return false;
    return true;
  }

  public onKeyDown(
    vk: number,
    pt: { x: number; y: number },
    layout: DaFeiYuLayout,
    repeat: boolean,
    useTail: boolean,
  ): void {
    if (layout.privacyMode || repeat) return;
    const now = performance.now();
    this.lastKeyAt = now;
    this.lastKeyGazeAt = now;
    this.lastKeyPtX = pt.x;
    this.lastKeyPtY = pt.y;
    this.keyTimes.push(now);
    this.bodyBob = Math.min(1.05, this.bodyBob + 0.62);

    const metrics = resolveAnimeChibiLayoutMetrics(layout);
    const charX = metrics.charX;
    const normX = Math.max(-1, Math.min(1, (pt.x - layout.kbCenterX) / (layout.kbWidth * 0.46)));
    const mouseBusy =
      layout.mouseLeft ||
      layout.mouseRight ||
      (now - layout.mouseActiveAt < 260 && layout.mouseActiveAt >= now - 260);
    const splitX = this.resolveAlphaSplitX(layout);
    const isLeftSide = pt.x < splitX;

    if (useTail) {
      this.ripples.push({ x: pt.x, y: pt.y, r: 5, life: 1 });
      this.spawnParticles(pt.x, pt.y - 8, 2, true);
    }

    if (mouseBusy) {
      const curCharX = charX + metrics.mouseShiftTyping;
      const comfortX = Math.max(curCharX - 24, Math.min(curCharX + 140, pt.x));
      const comfortY = Math.min(layout.kbCenterY + 18, pt.y);
      this.rightHand.tx = comfortX;
      this.rightHand.ty = comfortY;
      this.rightHand.lastAt = now;
      this.rightHand.squash = 1;
      this.rightHand.heldVks.add(vk);
    } else {
      this.bodyTiltTarget = normX * 0.065;
      this.bodyShiftTarget = normX * metrics.typingShiftAmp;
      const kbMinX = layout.kbCenterX - layout.kbWidth * 0.47;
      const kbMaxX = layout.kbCenterX + layout.kbWidth * 0.47;
      const comfortX = Math.max(kbMinX, Math.min(kbMaxX, pt.x));
      const comfortY = Math.max(
        layout.kbCenterY - layout.kbHeight * 0.40,
        Math.min(layout.kbCenterY + layout.kbHeight * 0.28, pt.y),
      );
      if (isLeftSide) {
        this.leftHand.tx = comfortX;
        this.leftHand.ty = comfortY;
        this.leftHand.lastAt = now;
        this.leftHand.squash = 1;
        this.leftHand.heldVks.add(vk);
      } else {
        this.rightHand.tx = comfortX;
        this.rightHand.ty = comfortY;
        this.rightHand.lastAt = now;
        this.rightHand.squash = 1;
        this.rightHand.heldVks.add(vk);
      }
    }
  }

  public onKeyUp(vk: number): void {
    this.leftHand.heldVks.delete(vk);
    this.rightHand.heldVks.delete(vk);
  }

  private spawnParticles(x: number, y: number, count: number, onlySparkle: boolean): void {
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: x + (Math.random() - 0.5) * (onlySparkle ? 26 : 48),
        y: y + (Math.random() - 0.5) * 16,
        vx: (Math.random() - 0.5) * (onlySparkle ? 1.8 : 0.7),
        vy: -1.05 - Math.random() * 1.15,
        life: 1,
        kind: onlySparkle ? 'sparkle' : Math.random() > 0.35 ? 'heart' : 'sparkle',
      });
    }
  }

  public update(dt: number, now: number, layout: DaFeiYuLayout): void {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    this.breathPhase = (this.breathPhase + safeDt * 2.8) % (Math.PI * 200);
    this.cheerPhase = (this.cheerPhase + safeDt * 12.0) % (Math.PI * 200);
    this.privacySwayPhase = (this.privacySwayPhase + safeDt * 4.2) % (Math.PI * 200);

    this.bodyBob *= Math.exp(-12 * safeDt);

    const isHappy = !layout.privacyMode && layout.petEnergy > 0.25;
    const isTyping =
      !layout.privacyMode &&
      (now - this.lastKeyAt < 1800 ||
        this.leftHand.heldVks.size > 0 ||
        this.rightHand.heldVks.size > 0);
    const mouseMode = !isHappy && this.isMouseActiveNow(now, layout);

    while (this.keyTimes.length && now - this.keyTimes[0] > 2800) {
      this.keyTimes.shift();
    }
    const typingCPS = this.keyTimes.length / 2.8;
    const heatTarget = layout.privacyMode
      ? 0
      : Math.min(1, Math.max(0, (typingCPS - 2.4) / 5.4));
    if (heatTarget > this.typingHeat) {
      this.typingHeat += (heatTarget - this.typingHeat) * (1 - Math.exp(-2.2 * safeDt));
    } else {
      this.typingHeat += (heatTarget - this.typingHeat) * (1 - Math.exp(-0.65 * safeDt));
    }

    const dwell = now - this.moodChangedAt;
    if (this.moodTier === 0) {
      if (this.typingHeat >= 0.40 && dwell >= 1400) {
        this.moodTier = 1;
        this.moodChangedAt = now;
      }
    } else if (this.moodTier === 1) {
      if (this.typingHeat >= 0.78 && dwell >= 1800) {
        this.moodTier = 2;
        this.moodChangedAt = now;
      } else if (this.typingHeat < 0.22 && dwell >= 2200) {
        this.moodTier = 0;
        this.moodChangedAt = now;
      }
    } else if (this.moodTier === 2) {
      if (this.typingHeat < 0.55 && dwell >= 2200) {
        this.moodTier = 1;
        this.moodChangedAt = now;
      }
    }

    const targetBlush = Math.max(
      isHappy ? 0.35 : 0,
      layout.privacyMode ? 0.42 : 0,
    );
    this.blushLevel += (targetBlush - this.blushLevel) * (1 - Math.exp(-3.2 * safeDt));

    if (now >= this.nextBlinkAt) {
      this.blinkUntil = now + 135;
      this.nextBlinkAt = now + 4200 + Math.random() * 2800;
    }

    const metrics = resolveAnimeChibiLayoutMetrics(layout);
    const charX = metrics.charX;
    if (isHappy && Math.random() < 0.065) {
      this.spawnParticles(charX + this.bodyShiftX, 108, 1, false);
    } else if (!layout.privacyMode && this.moodTier === 2 && Math.random() < 0.025) {
      this.spawnParticles(charX + this.bodyShiftX, 112, 1, false);
    }

    const peekAmt = Math.max(0, Math.min(1, layout.peekAmount ?? 0));
    const isPeeking = peekAmt > 0.08;
    this.lastIsPeeking = isPeeking;
    this.lastPrivacyMode = layout.privacyMode;

    if (isPeeking) {
      this.bodyShiftTarget = 0;
      this.bodyTiltTarget = Math.sin(this.breathPhase * 0.9) * 0.025;
      this.bodyDiveTarget = 0;
      this.bodyDiveY *= Math.exp(-10 * safeDt);
    } else if (layout.privacyMode) {
      this.bodyShiftTarget = 0;
      const shySway =
        Math.sin(this.privacySwayPhase) * 0.030 +
        (now - layout.privacyTypingAt < 240 ? Math.sin(this.cheerPhase * 2.5) * 0.022 : 0);
      this.bodyTiltTarget = shySway;
      this.bodyDiveTarget = 0;
      this.bodyDiveY *= Math.exp(-9 * safeDt);
    } else if (mouseMode) {
      const baseShift = isTyping ? metrics.mouseShiftTyping : metrics.mouseShiftIdle;
      this.bodyShiftTarget = baseShift + (layout.mouseNX - 0.5) * 10;
      this.bodyTiltTarget = -0.055;
      this.bodyDiveTarget = 4;
      this.bodyDiveY += (4 - this.bodyDiveY) * (1 - Math.exp(-10 * safeDt));
    } else if (!isTyping) {
      this.bodyShiftTarget = 0;
      this.bodyTiltTarget = 0;
      this.bodyDiveTarget = 0;
      this.bodyDiveY *= Math.exp(-9 * safeDt);
    } else {
      this.bodyDiveTarget = 0;
      this.bodyDiveY *= Math.exp(-9 * safeDt);
    }

    const steps = Math.max(1, Math.ceil(safeDt * 240));
    const h = safeDt / steps;
    for (let i = 0; i < steps; i++) {
      const shiftAcc = (this.bodyShiftTarget - this.bodyShiftX) * 160 - this.bodyShiftVel * 18;
      this.bodyShiftVel += shiftAcc * h;
      this.bodyShiftX += this.bodyShiftVel * h;

      const tiltAcc = (this.bodyTiltTarget - this.bodyTilt) * 180 - this.bodyTiltVel * 17;
      this.bodyTiltVel += tiltAcc * h;
      this.bodyTilt += this.bodyTiltVel * h;
    }

    const g = this.computeGeom(layout);

    const lastClickTs = Math.max(this.lastMouseClickAt, layout.mouseClickAt || -10000);
    const activeMouseClick =
      !layout.privacyMode &&
      !isHappy &&
      !isPeeking &&
      (layout.mouseLeft || layout.mouseRight || now - lastClickTs < 950);
    const activeKeyGaze =
      !layout.privacyMode &&
      !isHappy &&
      !isPeeking &&
      (now - this.lastKeyGazeAt < 950 ||
        this.leftHand.heldVks.size > 0 ||
        this.rightHand.heldVks.size > 0);

    let gazeTarget = !layout.privacyMode && !isHappy ? layout.cursor : null;
    if (activeKeyGaze && (!activeMouseClick || this.lastKeyGazeAt > lastClickTs)) {
      gazeTarget = { x: this.lastKeyPtX, y: this.lastKeyPtY };
    } else if (!gazeTarget && !isPeeking && (activeMouseClick || mouseMode)) {
      gazeTarget = { x: layout.mouseBtnX, y: layout.mouseBtnY };
    }

    let gazeTx = 0;
    let gazeTy = 0;
    if (gazeTarget) {
      const eyeWorld = g.spritePointToWorld(0.544, 0.479);
      const wdx = gazeTarget.x - eyeWorld.x;
      const wdy = gazeTarget.y - eyeWorld.y;
      const c = Math.cos(-this.bodyTilt);
      const s = Math.sin(-this.bodyTilt);
      const localDx = wdx * c - wdy * s;
      const localDy = wdx * s + wdy * c;
      gazeTx = Math.max(-4.5, Math.min(4.5, localDx / 23));
      gazeTy = Math.max(-3.6, Math.min(4.0, localDy / 30));
    }
    this.eyeGazeTargetX = gazeTx;
    this.eyeGazeTargetY = gazeTy;

    const gazeRate = gazeTarget ? 22 : 8.5;
    const gazeLerp = 1 - Math.exp(-gazeRate * safeDt);
    this.eyeGazeX += (gazeTx - this.eyeGazeX) * gazeLerp;
    this.eyeGazeY += (gazeTy - this.eyeGazeY) * gazeLerp;

    const shL = g.spritePointToWorld(0.246, 0.814);
    const shR = g.spritePointToWorld(0.770, 0.814);
    const { lTargetX, lTargetY, rTargetX, rTargetY } = this.computeHandTargets(
      now,
      layout,
      g,
      shL,
      shR,
      isHappy,
      mouseMode,
    );
    this.leftHandTargetX = lTargetX;
    this.leftHandTargetY = lTargetY;
    this.rightHandTargetX = rTargetX;
    this.rightHandTargetY = rTargetY;

    const layoutKey = layout.keyboardLayout ?? (layout.is108 ? '108' : '65');
    if (!this.handsInitialized || this.lastLayoutKey !== layoutKey) {
      this.handsInitialized = true;
      this.lastLayoutKey = layoutKey;
      this.leftHand.x = lTargetX;
      this.leftHand.y = lTargetY;
      this.rightHand.x = rTargetX;
      this.rightHand.y = rTargetY;
    } else {
      const hLerp = 1 - Math.exp(-26 * safeDt);
      this.leftHand.x += (lTargetX - this.leftHand.x) * hLerp;
      this.leftHand.y += (lTargetY - this.leftHand.y) * hLerp;
      this.rightHand.x += (rTargetX - this.rightHand.x) * hLerp;
      this.rightHand.y += (rTargetY - this.rightHand.y) * hLerp;
    }
    this.leftHand.squash *= Math.exp(-14 * safeDt);
    this.rightHand.squash *= Math.exp(-14 * safeDt);

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += 54 * safeDt;
      rp.life -= 2.2 * safeDt;
      if (rp.life <= 0) this.ripples.splice(i, 1);
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.life -= 0.021 * (safeDt * 60);
      if (p.life <= 0) this.particles.splice(i, 1);
    }
  }

  public isAnimating(): boolean {
    if (
      Math.abs(this.bodyShiftTarget - this.bodyShiftX) > 0.6 ||
      Math.abs(this.bodyShiftVel) > 2.5
    ) {
      return true;
    }
    if (
      !this.lastIsPeeking &&
      !this.lastPrivacyMode &&
      (Math.abs(this.bodyTiltTarget - this.bodyTilt) > 0.004 ||
        Math.abs(this.bodyTiltVel) > 0.02)
    ) {
      return true;
    }
    if (Math.abs(this.bodyDiveTarget - this.bodyDiveY) > 0.2 || this.bodyBob > 0.02) {
      return true;
    }
    if (
      !this.lastPrivacyMode &&
      this.handsInitialized &&
      (Math.hypot(this.leftHand.x - this.leftHandTargetX, this.leftHand.y - this.leftHandTargetY) > 1.5 ||
        Math.hypot(this.rightHand.x - this.rightHandTargetX, this.rightHand.y - this.rightHandTargetY) > 1.5)
    ) {
      return true;
    }
    if (this.ripples.length > 0 || this.particles.length > 0) {
      return true;
    }
    if (
      Math.hypot(this.eyeGazeTargetX - this.eyeGazeX, this.eyeGazeTargetY - this.eyeGazeY) > 0.12
    ) {
      return true;
    }
    return false;
  }

  private computeHandTargets(
    now: number,
    layout: DaFeiYuLayout,
    g: ReturnType<AnimeChibi2DRenderer['computeGeom']>,
    shL: { x: number; y: number },
    shR: { x: number; y: number },
    isHappy: boolean,
    mouseMode: boolean,
  ): { lTargetX: number; lTargetY: number; rTargetX: number; rTargetY: number } {
    const leftTyping =
      !layout.privacyMode &&
      !mouseMode &&
      (now - this.leftHand.lastAt < 550 || this.leftHand.heldVks.size > 0);
    const rightTyping =
      !layout.privacyMode &&
      (now - this.rightHand.lastAt < 550 || this.rightHand.heldVks.size > 0);
    const inTypingSession =
      !layout.privacyMode &&
      !mouseMode &&
      (now - this.lastKeyAt < 1800 ||
        this.leftHand.heldVks.size > 0 ||
        this.rightHand.heldVks.size > 0);
    const splitX = this.resolveAlphaSplitX(layout);
    const kbMinX = layout.kbCenterX - layout.kbWidth * 0.42;
    const kbMaxX = layout.kbCenterX + layout.kbWidth * 0.42;
    const kbHomeY = layout.kbCenterY - layout.kbHeight * 0.14;

    let lTargetX: number;
    let lTargetY: number;
    let rTargetX: number;
    let rTargetY: number;
    if (layout.privacyMode) {
      const eyeL = g.spritePointToWorld(0.397, 0.479);
      const eyeR = g.spritePointToWorld(0.692, 0.479);
      const shyBob = Math.sin(this.privacySwayPhase * 1.9) * 1.4;
      lTargetX = eyeL.x;
      lTargetY = eyeL.y + shyBob;
      rTargetX = eyeR.x;
      rTargetY = eyeR.y - shyBob;
    } else if (isHappy) {
      const cheer = Math.sin(this.cheerPhase) * 4.5;
      lTargetX = shL.x - 42;
      lTargetY = shL.y + 24 + cheer;
      rTargetX = shR.x + 42;
      rTargetY = shR.y + 24 - cheer;
    } else {
      if (mouseMode) {
        const pressOff = layout.mouseLeft || layout.mouseRight ? 2.5 : 0;
        lTargetX = layout.mouseBtnX + 2;
        lTargetY = layout.mouseBtnY - 4 + pressOff;
      } else if (leftTyping) {
        lTargetX = this.leftHand.tx;
        lTargetY = this.leftHand.ty;
      } else if (inTypingSession) {
        lTargetX = Math.max(kbMinX, Math.min(splitX - 24, shL.x - 16));
        lTargetY = kbHomeY;
      } else {
        lTargetX = layout.mouseBtnX + 2;
        lTargetY = layout.mouseBtnY - 5;
      }
      if (rightTyping) {
        rTargetX = this.rightHand.tx;
        rTargetY = this.rightHand.ty;
      } else if (inTypingSession) {
        rTargetX = Math.min(kbMaxX, Math.max(splitX + 24, shR.x + 22));
        rTargetY = kbHomeY;
      } else {
        rTargetX = shR.x + 36;
        rTargetY = layout.kbCenterY - layout.kbHeight * 0.16;
      }
    }
    return { lTargetX, lTargetY, rTargetX, rTargetY };
  }

  private computeGeom(layout: DaFeiYuLayout) {
    const metrics = resolveAnimeChibiLayoutMetrics(layout);
    const charX = metrics.charX;
    const baseCharY = metrics.baseCharY;
    const breath = Math.sin(this.breathPhase) * 1.8 + this.bodyBob * 3.2 + this.bodyDiveY;
    const charCenterX = charX + this.bodyShiftX;
    const charBaseY = baseCharY + breath;
    const drawW = metrics.drawW;
    const drawH = drawW * (278 / 224);
    const pivotOff = 48;
    const pivotY = charBaseY - pivotOff;

    const spritePointToWorld = (normX: number, normY: number) => {
      const lx = (normX - 0.5) * drawW;
      const ly = normY * drawH - drawH + pivotOff;
      const c = Math.cos(this.bodyTilt);
      const s = Math.sin(this.bodyTilt);
      return {
        x: charCenterX + lx * c - ly * s,
        y: pivotY + lx * s + ly * c,
      };
    };

    return {
      charCenterX,
      charBaseY,
      drawW,
      drawH,
      pivotOff,
      pivotY,
      spritePointToWorld,
    };
  }

  private ensureShoulderRuffleCanvas(img: HTMLImageElement): HTMLCanvasElement | null {
    if (this.shoulderRuffleAttempted) return this.shoulderRuffleCanvas;
    if (!img.complete || img.naturalWidth <= 0) return null;
    this.shoulderRuffleAttempted = true;
    try {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const sy = Math.round(h * (194 / 278));
      const sh = Math.round(h * ((264 - 194) / 278));
      const out = document.createElement('canvas');
      out.width = w;
      out.height = sh;
      const octx = out.getContext('2d', { willReadFrequently: true }) ?? out.getContext('2d');
      if (!octx) return null;
      octx.drawImage(img, 0, sy, w, sh, 0, 0, w, sh);
      const idata = octx.getImageData(0, 0, w, sh);
      const d = idata.data;
      const ruffleCutY = Math.round(h * ((237 - 194) / 278));
      const hairMinX = Math.round(w * (124 / 224));
      const hairMaxX = Math.round(w * (166 / 224));
      for (let py = ruffleCutY; py < sh; py++) {
        for (let px = 0; px < w; px++) {
          const idx = (py * w + px) * 4;
          const r = d[idx];
          const g = d[idx + 1];
          const b = d[idx + 2];
          const isFrontHair = px >= hairMinX && px <= hairMaxX && r < 115 && g < 98 && b < 98;
          if (!isFrontHair) {
            d[idx + 3] = 0;
          }
        }
      }
      octx.putImageData(idata, 0, 0);
      this.shoulderRuffleCanvas = out;
      return out;
    } catch {
      return null;
    }
  }

  private ensureHairBangsCanvas(img: HTMLImageElement): HTMLCanvasElement | null {
    if (this.hairBangsAttempted) return this.hairBangsCanvas;
    if (!img.complete || img.naturalWidth <= 0) return null;
    this.hairBangsAttempted = true;
    try {
      const cropX = 62;
      const cropY = 108;
      const cropW = 122;
      const cropH = 44;
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = 224;
      srcCanvas.height = 278;
      const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
      if (!sctx) return null;
      sctx.drawImage(img, 0, 0, 224, 278);
      const idata = sctx.getImageData(cropX, cropY, cropW, cropH);
      const d = idata.data;
      for (let ly = 0; ly < cropH; ly++) {
        const y = cropY + ly;
        for (let lx = 0; lx < cropW; lx++) {
          const x = cropX + lx;
          const idx = (ly * cropW + lx) * 4;
          const r = d[idx];
          const g = d[idx + 1];
          const b = d[idx + 2];
          const a = d[idx + 3];
          const inOuterHair = (x <= 72 || x >= 170) && y <= 146;
          const inUpperLashZone = y <= 122 && ((x >= 70 && x <= 108) || (x >= 137 && x <= 172));
          const isDarkHairOrLash = a > 120 && r < 96 && g < 84 && b < 84;
          if (!((inOuterHair || inUpperLashZone) && isDarkHairOrLash)) {
            d[idx + 3] = 0;
          }
        }
      }
      const out = document.createElement('canvas');
      out.width = cropW;
      out.height = cropH;
      const octx = out.getContext('2d', { willReadFrequently: true }) ?? out.getContext('2d');
      if (!octx) return null;
      octx.putImageData(idata, 0, 0);
      this.hairBangsCanvas = out;
      return out;
    } catch {
      return null;
    }
  }

  private traceClosedSpline(
    ctx: CanvasRenderingContext2D,
    pts: ReadonlyArray<readonly [number, number]>,
  ): void {
    const n = pts.length;
    if (n < 3) return;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];
      const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
      const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
      const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
      const cp2y = p2[1] - (p3[1] - p1[1]) / 6;
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2[0], p2[1]);
    }
    ctx.closePath();
  }

  private renderLiveEyes(
    ctx: CanvasRenderingContext2D,
    gazeX: number,
    gazeY: number,
    idleImg: HTMLImageElement,
  ): void {
    const gazeMag = Math.hypot(gazeX, gazeY);
    const alpha = Math.min(1, gazeMag / 0.65);
    if (alpha <= 0.02) return;

    const eyes: Array<{
      side: -1 | 1;
      ix: number;
      iy: number;
      irx: number;
      iry: number;
      pts: ReadonlyArray<readonly [number, number]>;
    }> = [
      {
        side: -1,
        ix: 88.9,
        iy: 133.1,
        irx: 10.6,
        iry: 11.4,
        pts: [
          [73.2, 130.5],
          [79.5, 123.8],
          [89.5, 122.4],
          [99.2, 124.5],
          [104.2, 131.5],
          [102.6, 141.0],
          [95.5, 145.0],
          [84.5, 145.0],
          [76.2, 141.5],
          [73.0, 136.0],
        ],
      },
      {
        side: 1,
        ix: 154.9,
        iy: 133.1,
        irx: 10.2,
        iry: 11.4,
        pts: [
          [140.5, 131.5],
          [145.0, 124.5],
          [154.5, 122.4],
          [164.0, 123.8],
          [169.8, 130.5],
          [170.0, 136.0],
          [167.0, 141.5],
          [159.0, 145.0],
          [148.5, 145.0],
          [142.0, 141.0],
        ],
      },
    ];

    ctx.save();
    ctx.globalAlpha = alpha;

    for (const e of eyes) {
      ctx.save();
      this.traceClosedSpline(ctx, e.pts);
      ctx.clip();

      const scleraGrad = ctx.createLinearGradient(0, 122, 0, 145);
      scleraGrad.addColorStop(0.0, '#d2c8c6');
      scleraGrad.addColorStop(0.28, '#eee6e4');
      scleraGrad.addColorStop(0.62, '#fbf7f6');
      scleraGrad.addColorStop(1.0, '#ffffff');
      ctx.fillStyle = scleraGrad;
      ctx.fillRect(e.ix - 20, 120, 40, 28);

      const icx = e.ix + gazeX;
      const icy = e.iy + gazeY;
      const irx = e.irx;
      const iry = e.iry;

      ctx.fillStyle = '#362e2b';
      ctx.beginPath();
      ctx.ellipse(icx, icy, irx, iry, 0, 0, Math.PI * 2);
      ctx.fill();

      const irisGrad = ctx.createLinearGradient(icx, icy - iry * 0.92, icx, icy + iry * 0.92);
      irisGrad.addColorStop(0.0, '#3e3733');
      irisGrad.addColorStop(0.36, '#5c544e');
      irisGrad.addColorStop(0.66, '#8f887f');
      irisGrad.addColorStop(0.88, '#cbc4ba');
      irisGrad.addColorStop(1.0, '#afa79e');
      ctx.fillStyle = irisGrad;
      ctx.beginPath();
      ctx.ellipse(icx, icy, irx * 0.91, iry * 0.91, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(228, 222, 212, 0.56)';
      ctx.beginPath();
      ctx.ellipse(icx, icy + iry * 0.44, irx * 0.62, iry * 0.30, 0, 0, Math.PI * 2);
      ctx.fill();

      const pcx = icx + gazeX * 0.22;
      const pcy = icy + gazeY * 0.22 - 0.3;
      const prx = irx * 0.42;
      const pry = iry * 0.45;
      ctx.fillStyle = 'rgba(42, 36, 34, 0.92)';
      ctx.beginPath();
      ctx.ellipse(pcx, pcy, prx, pry, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(44, 34, 32, 0.36)';
      ctx.beginPath();
      ctx.ellipse(icx, icy - iry * 0.72, irx * 0.95, iry * 0.48, 0, 0, Math.PI * 2);
      ctx.fill();

      const hlX = icx - irx * 0.36;
      const hlY = icy - iry * 0.34;
      ctx.fillStyle = 'rgba(255, 254, 252, 0.98)';
      ctx.beginPath();
      ctx.arc(hlX, hlY, 2.55, 0, Math.PI * 2);
      ctx.fill();

      const hl2X = icx + irx * 0.36;
      const hl2Y = icy + iry * 0.32;
      ctx.fillStyle = 'rgba(255, 250, 245, 0.86)';
      ctx.beginPath();
      ctx.arc(hl2X, hl2Y, 1.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }

    const bangs = this.ensureHairBangsCanvas(idleImg);
    if (bangs) {
      ctx.drawImage(bangs, 62, 108);
    }

    ctx.restore();
  }

  public renderBody(
    ctx: CanvasRenderingContext2D,
    now: number,
    layout: DaFeiYuLayout,
    peekAmount = 0,
  ): void {
    const sprites = this.sprites;
    if (!sprites) return;
    const g = this.computeGeom(layout);
    const isHappy = !layout.privacyMode && layout.petEnergy > 0.25;
    const isBlinking = now < this.blinkUntil;
    const peekP = Math.max(0, Math.min(1, peekAmount));

    let exprKey: 'idle' | 'blink' | 'happy' = 'idle';
    if (layout.privacyMode) exprKey = 'blink';
    else if (isHappy) exprKey = 'happy';
    else if (isBlinking) exprKey = 'blink';

    const img = sprites[exprKey] || sprites.idle;
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      if (peekP < 0.05) {
        ctx.beginPath();
        ctx.rect(0, 0, layout.logicalW, layout.kbCenterY + 6);
        ctx.clip();
      }
      ctx.translate(g.charCenterX, g.pivotY);
      ctx.rotate(this.bodyTilt);
      ctx.scale(1 + this.bodyBob * 0.018, 1 - this.bodyBob * 0.014);
      ctx.drawImage(img, -g.drawW * 0.5, -g.drawH + g.pivotOff, g.drawW, g.drawH);

      if (exprKey === 'idle') {
        ctx.save();
        ctx.translate(-g.drawW * 0.5, -g.drawH + g.pivotOff);
        ctx.scale(g.drawW / 224, g.drawH / 278);
        this.renderLiveEyes(ctx, this.eyeGazeX, this.eyeGazeY, sprites.idle);
        ctx.restore();
      }

      if (this.blushLevel > 0.14) {
        const cheeks = [
          { x: (0.345 - 0.5) * g.drawW, y: 0.560 * g.drawH - g.drawH + g.pivotOff },
          { x: (0.737 - 0.5) * g.drawW, y: 0.557 * g.drawH - g.drawH + g.pivotOff },
        ];
        const intensity = Math.max(0, this.blushLevel - 0.12);
        for (const ch of cheeks) {
          const rX = 11.5 + intensity * 4.5;
          const rY = 6.0 + intensity * 2.0;
          const grad = ctx.createRadialGradient(ch.x, ch.y, 1, ch.x, ch.y, rX);
          grad.addColorStop(0, `rgba(255, 112, 144, ${(intensity * 0.42).toFixed(3)})`);
          grad.addColorStop(0.55, `rgba(255, 142, 168, ${(intensity * 0.20).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(255, 142, 168, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.ellipse(ch.x, ch.y, rX, rY, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
  }

  public renderForeground(
    ctx: CanvasRenderingContext2D,
    _dt: number,
    now: number,
    layout: DaFeiYuLayout,
  ): void {
    const sprites = this.sprites;
    if (!sprites) return;
    const g = this.computeGeom(layout);
    const shL = g.spritePointToWorld(0.246, 0.814);
    const shR = g.spritePointToWorld(0.770, 0.814);

    const isHappy = !layout.privacyMode && layout.petEnergy > 0.25;
    const mouseMode = !isHappy && this.isMouseActiveNow(now, layout);
    const inTypingSession =
      !layout.privacyMode &&
      !mouseMode &&
      (now - this.lastKeyAt < 1800 ||
        this.leftHand.heldVks.size > 0 ||
        this.rightHand.heldVks.size > 0);
    const leftTyping =
      !layout.privacyMode &&
      !mouseMode &&
      (now - this.leftHand.lastAt < 550 || this.leftHand.heldVks.size > 0);
    const rightTyping =
      !layout.privacyMode &&
      (now - this.rightHand.lastAt < 550 || this.rightHand.heldVks.size > 0);

    for (const rp of this.ripples) {
      ctx.save();
      ctx.globalAlpha = rp.life * 0.80;
      ctx.strokeStyle = '#ff9bc0';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.ellipse(rp.x, rp.y, rp.r, rp.r * 0.52, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const layoutKey = layout.keyboardLayout ?? (layout.is108 ? '108' : '65');
    if (!this.handsInitialized || this.lastLayoutKey !== layoutKey) {
      const { lTargetX, lTargetY, rTargetX, rTargetY } = this.computeHandTargets(
        now,
        layout,
        g,
        shL,
        shR,
        isHappy,
        mouseMode,
      );
      this.handsInitialized = true;
      this.lastLayoutKey = layoutKey;
      this.leftHand.x = lTargetX;
      this.leftHand.y = lTargetY;
      this.rightHand.x = rTargetX;
      this.rightHand.y = rTargetY;
      this.leftHandTargetX = lTargetX;
      this.leftHandTargetY = lTargetY;
      this.rightHandTargetX = rTargetX;
      this.rightHandTargetY = rTargetY;
    }

    const maxMouseReach = resolveAnimeChibiLayoutMetrics(layout).maxMouseReach;
    const leftPose: 'mouse' | 'key' | 'privacy' | 'cheer' = layout.privacyMode
      ? 'privacy'
      : isHappy
        ? 'cheer'
        : inTypingSession
          ? 'key'
          : 'mouse';
    const rightPose: 'mouse' | 'key' | 'privacy' | 'cheer' = layout.privacyMode
      ? 'privacy'
      : isHappy
        ? 'cheer'
        : 'key';

    this.drawAnimeSleeveAndHand(
      ctx,
      shL.x,
      shL.y,
      this.leftHand.x,
      this.leftHand.y,
      'left',
      leftPose,
      this.leftHand.squash,
      leftPose === 'mouse' ? maxMouseReach : 146,
      leftPose === 'mouse'
        ? layout.mouseLeft || layout.mouseRight
        : leftTyping && (this.leftHand.squash > 0.15 || this.leftHand.heldVks.size > 0),
    );
    this.drawAnimeSleeveAndHand(
      ctx,
      shR.x,
      shR.y,
      this.rightHand.x,
      this.rightHand.y,
      'right',
      rightPose,
      this.rightHand.squash,
      146,
      rightTyping && (this.rightHand.squash > 0.15 || this.rightHand.heldVks.size > 0),
    );

    if (!layout.privacyMode) {
      const ruffleOverlay = this.ensureShoulderRuffleCanvas(sprites.idle);
      if (ruffleOverlay) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, layout.logicalW, layout.kbCenterY - layout.kbHeight * 0.5 + 1.5);
        ctx.clip();
        ctx.translate(g.charCenterX, g.pivotY);
        ctx.rotate(this.bodyTilt);
        ctx.scale(1 + this.bodyBob * 0.018, 1 - this.bodyBob * 0.014);
        const topFrac = 194 / 278;
        const hFrac = (264 - 194) / 278;
        ctx.drawImage(
          ruffleOverlay,
          -g.drawW * 0.5,
          -g.drawH + g.pivotOff + g.drawH * topFrac,
          g.drawW,
          g.drawH * hFrac,
        );
        ctx.restore();
      }
    }

    if (!layout.privacyMode && !isHappy && this.rightHand.squash > 0.25) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.92, this.rightHand.squash * 1.15);
      ctx.strokeStyle = '#fff5f8';
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      const ax = this.rightHand.x + 15;
      const ay = this.rightHand.y - 16;
      ctx.beginPath();
      ctx.arc(ax - 8, ay + 10, 14, -Math.PI * 0.42, -Math.PI * 0.05);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ax - 4, ay + 12, 19, -Math.PI * 0.40, -Math.PI * 0.08);
      ctx.stroke();
      ctx.restore();
    }
    if (!layout.privacyMode && !isHappy && leftPose === 'key' && this.leftHand.squash > 0.25) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.92, this.leftHand.squash * 1.15);
      ctx.strokeStyle = '#fff5f8';
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      const ax = this.leftHand.x - 15;
      const ay = this.leftHand.y - 16;
      ctx.beginPath();
      ctx.arc(ax + 8, ay + 10, 14, Math.PI * 1.05, Math.PI * 1.42);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ax + 4, ay + 12, 19, Math.PI * 1.08, Math.PI * 1.40);
      ctx.stroke();
      ctx.restore();
    }

    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.font = '14px sans-serif';
      ctx.fillText(p.kind === 'heart' ? '💖' : '✨', p.x, p.y);
      ctx.restore();
    }
  }

  private drawAnimeSleeveAndHand(
    ctx: CanvasRenderingContext2D,
    sx: number,
    sy: number,
    tx: number,
    ty: number,
    side: 'left' | 'right',
    pose: 'mouse' | 'key' | 'privacy' | 'cheer' | 'fishing',
    squash: number,
    maxReach: number,
    isPressed: boolean,
  ): void {
    const pal = this.getSleevePalette();
    const dx = tx - sx;
    const dy = ty - sy;
    const rawLen = Math.hypot(dx, dy) || 1;
    const len = Math.min(rawLen, maxReach);
    const ux = dx / rawLen;
    const uy = dy / rawLen;
    const hx = sx + ux * len;
    const hy = sy + uy * len;

    const wristBack = pose === 'privacy' ? 8 : pose === 'fishing' ? 7.5 : pose === 'mouse' ? 11 : 12;
    const wristDist = Math.max(10, len - wristBack);
    const wx = sx + ux * wristDist;
    const wy = sy + uy * wristDist;

    const nx = -uy;
    const ny = ux;
    const bendSign = side === 'left' ? -1 : 1;
    const elbowOut =
      pose === 'fishing'
        ? 0
        : pose === 'privacy'
          ? -bendSign * 7
          : bendSign * Math.min(7.5, len * 0.085);
    const midX = (sx + wx) * 0.5 + nx * elbowOut + (pose === 'fishing' ? bendSign * 7.0 : 0);
    const midY =
      (sy + wy) * 0.5 +
      ny * elbowOut +
      (pose === 'fishing' ? 8.5 : pose === 'privacy' ? 4 : -1.5);

    const rSh = pose === 'fishing' ? 7.6 : 8.4;
    const rMid = pose === 'fishing' ? 7.1 : 8.0;
    const rWrist = pose === 'fishing' ? 6.2 : 7.2;

    ctx.save();

    const grad = ctx.createLinearGradient(sx, sy, wx, wy);
    grad.addColorStop(0.0, pal.top);
    grad.addColorStop(0.35, pal.mid);
    grad.addColorStop(0.75, pal.bright);
    grad.addColorStop(1.0, pal.cuff);

    ctx.beginPath();
    ctx.moveTo(sx + nx * rSh, sy + ny * rSh);
    ctx.quadraticCurveTo(midX + nx * rMid, midY + ny * rMid, wx + nx * rWrist, wy + ny * rWrist);
    ctx.lineTo(wx - nx * rWrist, wy - ny * rWrist);
    ctx.quadraticCurveTo(midX - nx * rMid, midY - ny * rMid, sx - nx * rSh, sy - ny * rSh);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.save();
    ctx.clip();
    ctx.strokeStyle = pal.rib;
    ctx.lineWidth = 1.05;
    for (const frac of [-0.52, -0.17, 0.17, 0.52]) {
      ctx.beginPath();
      ctx.moveTo(sx + nx * (rSh * frac), sy + ny * (rSh * frac));
      ctx.quadraticCurveTo(
        midX + nx * (rMid * frac),
        midY + ny * (rMid * frac),
        wx + nx * (rWrist * frac),
        wy + ny * (rWrist * frac),
      );
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255, 240, 245, 0.58)';
    ctx.lineWidth = 1.8;
    const topSign = ny < 0 ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(sx + nx * (rSh * 0.45 * topSign), sy + ny * (rSh * 0.45 * topSign));
    ctx.quadraticCurveTo(
      midX + nx * (rMid * 0.45 * topSign),
      midY + ny * (rMid * 0.45 * topSign),
      wx + nx * (rWrist * 0.45 * topSign),
      wy + ny * (rWrist * 0.45 * topSign),
    );
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = pal.outline;
    ctx.lineWidth = 1.95;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(sx + nx * rSh, sy + ny * rSh);
    ctx.quadraticCurveTo(midX + nx * rMid, midY + ny * rMid, wx + nx * rWrist, wy + ny * rWrist);
    ctx.moveTo(sx - nx * rSh, sy - ny * rSh);
    ctx.quadraticCurveTo(midX - nx * rMid, midY - ny * rMid, wx - nx * rWrist, wy - ny * rWrist);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(wx + nx * rWrist, wy + ny * rWrist);
    ctx.quadraticCurveTo(wx + ux * 2.2, wy + uy * 2.2, wx - nx * rWrist, wy - ny * rWrist);
    ctx.stroke();

    const handDir = side === 'left' ? -1 : 1;
    const tapDip = squash * 2.2 + (isPressed ? 1.2 : 0);

    if (pose === 'fishing') {
      this.drawFishingGripHand(ctx, side, hx, hy);
    } else if (pose === 'privacy') {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(handDir * 0.25);
      ctx.fillStyle = pal.skin;
      ctx.strokeStyle = pal.outline;
      ctx.lineWidth = 1.85;
      ctx.beginPath();
      ctx.ellipse(0, 0, 10.5, 9.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (const fx of [-4.2, 0, 4.2]) {
        ctx.beginPath();
        ctx.moveTo(fx, -8.5);
        ctx.lineTo(fx, -4.2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (pose === 'cheer') {
      ctx.save();
      ctx.translate(hx, hy - 1.5);
      ctx.scale(side === 'right' ? 1.14 : -1.14, 1.14);
      ctx.rotate(-0.18);
      ctx.fillStyle = pal.skin;
      ctx.strokeStyle = pal.outline;
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-6.8, -4.8);
      ctx.quadraticCurveTo(0.8, -9.2, 8.6, -4.8);
      ctx.quadraticCurveTo(12.6, -1.8, 12.6, 4.2);
      ctx.quadraticCurveTo(10.6, 6.2, 8.2, 3.0);
      ctx.quadraticCurveTo(7.8, 7.6, 4.8, 7.8);
      ctx.quadraticCurveTo(2.4, 7.6, 1.8, 3.2);
      ctx.quadraticCurveTo(0.8, 8.4, -2.2, 8.6);
      ctx.quadraticCurveTo(-4.8, 8.2, -5.0, 3.2);
      ctx.quadraticCurveTo(-7.0, 5.4, -9.2, 4.2);
      ctx.quadraticCurveTo(-10.8, 2.6, -8.8, -1.4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(242, 166, 158, 0.26)';
      ctx.beginPath();
      ctx.ellipse(1.2, -1.8, 5.8, 2.8, 0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (pose === 'mouse') {
      ctx.save();
      ctx.translate(wx + ux * 4.2, wy + uy * 4.2 + tapDip * 0.5);
      ctx.scale(1.18, 1.18);
      ctx.fillStyle = pal.skin;
      ctx.strokeStyle = pal.outline;
      ctx.lineWidth = 1.85;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(6.8, -5.2);
      ctx.quadraticCurveTo(0.0, -9.8, -8.8, -5.6);
      ctx.quadraticCurveTo(-13.8, -2.5, -13.6, 5.2 + (isPressed ? 1.5 : 0));
      ctx.quadraticCurveTo(-11.2, 7.6 + (isPressed ? 1.5 : 0), -8.8, 3.8);
      ctx.quadraticCurveTo(-8.4, 8.8 + (isPressed ? 2.0 : 0), -5.0, 9.2 + (isPressed ? 2.0 : 0));
      ctx.quadraticCurveTo(-2.6, 9.0 + (isPressed ? 1.8 : 0), -1.8, 3.8);
      ctx.quadraticCurveTo(-0.4, 8.2 + (isPressed ? 1.6 : 0), 2.8, 7.8 + (isPressed ? 1.6 : 0));
      ctx.quadraticCurveTo(5.6, 7.2, 6.2, 1.8);
      ctx.quadraticCurveTo(9.4, 1.4, 9.6, -2.4);
      ctx.quadraticCurveTo(9.2, -5.0, 6.8, -5.2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(242, 166, 158, 0.28)';
      ctx.beginPath();
      ctx.ellipse(-2.5, -2.2, 6.5, 3.2, -0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(hx, hy - 3.5 + tapDip * 0.45);
      ctx.scale((side === 'right' ? 1 : -1) * 1.18, 1.18);
      ctx.fillStyle = pal.skin;
      ctx.strokeStyle = pal.outline;
      ctx.lineWidth = 1.85;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const pressReach = isPressed || squash > 0.15 ? 2.6 : 0;
      ctx.beginPath();
      ctx.moveTo(-7.2, -5.4);
      ctx.quadraticCurveTo(0.8, -10.2, 9.0, -5.4);
      ctx.quadraticCurveTo(13.2, -2.4, 13.4, 4.4);
      ctx.quadraticCurveTo(11.4, 6.8, 8.8, 3.4);
      ctx.quadraticCurveTo(8.4, 8.2, 5.4, 8.6);
      ctx.quadraticCurveTo(3.0, 8.4, 2.2, 3.6);
      ctx.quadraticCurveTo(1.2, 9.6 + pressReach, -2.0, 10.2 + pressReach);
      ctx.quadraticCurveTo(-4.8, 9.8 + pressReach, -5.2, 3.6);
      ctx.quadraticCurveTo(-7.2, 6.4, -9.6, 5.2);
      ctx.quadraticCurveTo(-11.4, 3.6, -9.4, -1.2);
      ctx.quadraticCurveTo(-8.8, -4.4, -7.2, -5.4);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = 'rgba(242, 166, 158, 0.26)';
      ctx.beginPath();
      ctx.ellipse(1.5, -2.2, 6.2, 3.0, 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.beginPath();
      ctx.ellipse(-1.5, -5.0, 3.2, 1.4, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }

  public renderEdgePeekHands(
    ctx: CanvasRenderingContext2D,
    edgeX: number,
    midY: number,
    isLeft: boolean,
    peekP: number,
    now: number,
  ): void {
    const alpha = Math.max(0, Math.min(1, (peekP - 0.22) / 0.38));
    if (alpha <= 0.001) return;
    const pal = this.getSleevePalette();
    const dir = isLeft ? 1 : -1;
    const slide = (1 - Math.min(1, peekP)) * 24;

    ctx.save();
    ctx.globalAlpha *= alpha;

    for (const side of [-1, 1] as const) {
      const bob = Math.sin(now * 0.0032 + (side < 0 ? 0 : Math.PI)) * 1.4;
      const py = midY + side * 72 + bob;
      const anchorX = edgeX - dir * slide;

      ctx.save();
      ctx.translate(anchorX, py);
      ctx.scale(dir, 1);

      ctx.fillStyle = 'rgba(76, 41, 46, 0.14)';
      ctx.beginPath();
      ctx.ellipse(12.2, 2.0, 10.0, 7.6, 0, 0, Math.PI * 2);
      ctx.fill();

      const sleeveGrad = ctx.createLinearGradient(-16, 0, 6.0, 0);
      sleeveGrad.addColorStop(0, pal.top);
      sleeveGrad.addColorStop(0.55, pal.mid);
      sleeveGrad.addColorStop(1, pal.bright);
      ctx.fillStyle = sleeveGrad;
      ctx.beginPath();
      ctx.moveTo(-16, -7.2);
      ctx.lineTo(6.0, -6.8);
      ctx.lineTo(6.0, 6.8);
      ctx.lineTo(-16, 7.2);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = pal.outline;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.moveTo(-16, -7.2);
      ctx.lineTo(6.0, -6.8);
      ctx.moveTo(-16, 7.2);
      ctx.lineTo(6.0, 6.8);
      ctx.stroke();

      ctx.fillStyle = pal.skin;
      ctx.strokeStyle = pal.outline;
      ctx.lineWidth = 1.85;
      ctx.beginPath();
      ctx.ellipse(12.2, 0, 8.2, 7.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      for (const fy of [-2.8, 0, 2.8]) {
        ctx.beginPath();
        ctx.moveTo(15.2, fy);
        ctx.lineTo(19.6, fy);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  public getDesktopCrownAnchor(
    _now: number,
    layout: DaFeiYuLayout,
  ): { x: number; y: number; tilt: number } {
    const g = this.computeGeom(layout);
    const pt = g.spritePointToWorld(0.52, 0.085);
    return { x: pt.x, y: pt.y, tilt: this.bodyTilt };
  }

  public stepFishing(
    dt: number,
    now: number,
    pose: DaFeiYuFishingPose | null,
  ): void {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    this.breathPhase = (this.breathPhase + safeDt * 2.8) % (Math.PI * 200);
    if (now >= this.nextBlinkAt) {
      this.blinkUntil = now + 115 + Math.random() * 65;
      this.nextBlinkAt = now + 3200 + Math.random() * 2800;
    }
    this.bodyShiftX *= Math.exp(-12 * safeDt);
    this.bodyShiftVel = 0;
    this.bodyDiveY *= Math.exp(-12 * safeDt);
    this.bodyBob *= Math.exp(-10 * safeDt);

    const targetTilt = (pose?.headTilt ?? 0) * 0.65;
    this.bodyTilt += (targetTilt - this.bodyTilt) * (1 - Math.exp(-12 * safeDt));

    const gazeTx = Math.max(-4.2, Math.min(4.2, (pose?.eyeLookX ?? 0.25) * 4.5));
    const gazeTy = Math.max(-3.0, Math.min(4.0, (pose?.eyeLookY ?? 0.5) * 4.2));
    const gLerp = 1 - Math.exp(-14 * safeDt);
    this.eyeGazeX += (gazeTx - this.eyeGazeX) * gLerp;
    this.eyeGazeY += (gazeTy - this.eyeGazeY) * gLerp;

    const blushGoal = pose?.happy ? 0.72 : (pose?.curious ?? 0) > 0.4 ? 0.44 : 0.14;
    this.blushLevel += (blushGoal - this.blushLevel) * (1 - Math.exp(-8 * safeDt));
  }

  public computeFishingMetrics(
    _now: number,
    _layout: DaFeiYuLayout,
    pose: DaFeiYuFishingPose | null,
    centerX: number,
    pierFootY: number,
  ): DaFeiYuFishingMetrics & {
    drawW: number;
    drawH: number;
    pivotY: number;
    pivotOff: number;
    spritePointToWorld: (nx: number, ny: number) => { x: number; y: number };
  } {
    const breath = Math.sin(this.breathPhase) * 1.4;
    const hopY = pose?.hopY ?? 0;
    const charCenterX = centerX;
    const charBaseY = pierFootY + 10 + breath + hopY;
    const drawW = 212;
    const drawH = drawW * (278 / 224);
    const pivotOff = 38;
    const pivotY = charBaseY - pivotOff;
    const tilt = this.bodyTilt;

    const spritePointToWorld = (normX: number, normY: number) => {
      const lx = (normX - 0.5) * drawW;
      const ly = normY * drawH - drawH + pivotOff;
      const c = Math.cos(tilt);
      const s = Math.sin(tilt);
      return {
        x: charCenterX + lx * c - ly * s,
        y: pivotY + lx * s + ly * c,
      };
    };

    const headPt = spritePointToWorld(0.52, 0.48);
    const crownPt = spritePointToWorld(0.52, 0.128);
    const leftShoulder = spritePointToWorld(0.246, 0.814);
    const rightShoulder = spritePointToWorld(0.770, 0.814);

    return {
      charCenterX,
      charBaseY,
      headX: headPt.x,
      headY: headPt.y,
      crownX: crownPt.x,
      crownY: crownPt.y,
      headTilt: tilt,
      leftShoulder,
      rightShoulder,
      drawW,
      drawH,
      pivotY,
      pivotOff,
      spritePointToWorld,
    };
  }

  public renderFishingBody(
    ctx: CanvasRenderingContext2D,
    now: number,
    layout: DaFeiYuLayout,
    pose: DaFeiYuFishingPose | null,
    centerX: number,
    pierFootY: number,
  ): DaFeiYuFishingMetrics {
    const g = this.computeFishingMetrics(now, layout, pose, centerX, pierFootY);
    const sprites = this.sprites;
    if (!sprites) return g;

    const isBlinking = now < this.blinkUntil;
    let exprKey: 'idle' | 'blink' | 'happy' = 'idle';
    if (layout.privacyMode) exprKey = 'blink';
    else if (pose?.happy) exprKey = 'happy';
    else if (isBlinking && !(pose?.curious && pose.curious > 0.5)) exprKey = 'blink';

    const img = sprites[exprKey] || sprites.idle;
    this.lastFishingGeom = {
      charCenterX: g.charCenterX,
      pivotY: g.pivotY,
      pivotOff: g.pivotOff,
      drawW: g.drawW,
      drawH: g.drawH,
      headTilt: g.headTilt,
      pierFootY,
    };
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      const boatCx = centerX + 4;
      const boatY = pierFootY - 8;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(layout.logicalW, 0);
      ctx.lineTo(layout.logicalW, boatY - 4);
      ctx.lineTo(boatCx + 114, boatY - 4);
      ctx.quadraticCurveTo(boatCx + 16, boatY + 12, boatCx - 136, boatY - 6);
      ctx.lineTo(0, boatY - 6);
      ctx.closePath();
      ctx.clip();

      ctx.translate(g.charCenterX, g.pivotY);
      ctx.rotate(g.headTilt);
      ctx.drawImage(img, -g.drawW * 0.5, -g.drawH + g.pivotOff, g.drawW, g.drawH);

      if (exprKey === 'idle') {
        ctx.save();
        ctx.translate(-g.drawW * 0.5, -g.drawH + g.pivotOff);
        ctx.scale(g.drawW / 224, g.drawH / 278);
        this.renderLiveEyes(ctx, this.eyeGazeX, this.eyeGazeY, sprites.idle);
        ctx.restore();
      }
      ctx.restore();
    }

    if (layout.privacyMode) {
      const eyeL = g.spritePointToWorld(0.397, 0.479);
      const eyeR = g.spritePointToWorld(0.692, 0.479);
      const shyBob = Math.sin(this.privacySwayPhase * 1.9) * 1.4;
      this.drawAnimeSleeveAndHand(ctx, g.leftShoulder.x, g.leftShoulder.y, eyeL.x, eyeL.y + shyBob, 'left', 'privacy', 0, 96, false);
      this.drawAnimeSleeveAndHand(ctx, g.rightShoulder.x, g.rightShoulder.y, eyeR.x, eyeR.y - shyBob, 'right', 'privacy', 0, 96, false);
    }

    return g;
  }

  public drawFishingGripHand(
    ctx: CanvasRenderingContext2D,
    side: 'left' | 'right',
    hx: number,
    hy: number,
  ): void {
    const pal = this.getSleevePalette();
    ctx.save();
    ctx.translate(hx, hy);
    ctx.scale(side === 'right' ? 1 : -1, 1);
    ctx.rotate(-0.18);
    ctx.fillStyle = pal.skin;
    ctx.strokeStyle = pal.outline;
    ctx.lineWidth = 1.75;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.ellipse(0, 0, 8.2, 7.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-2.4, -4.4);
    ctx.quadraticCurveTo(1.8, -3.2, 2.6, 0.2);
    ctx.moveTo(-1.2, 0.8);
    ctx.quadraticCurveTo(2.4, 1.4, 3.0, 4.4);
    ctx.stroke();
    ctx.fillStyle = pal.skin;
    ctx.beginPath();
    ctx.ellipse(-4.2, -3.4, 3.4, 2.6, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.beginPath();
    ctx.arc(-1.8, -2.6, 1.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  public drawFishingArm(
    ctx: CanvasRenderingContext2D,
    side: 'left' | 'right',
    sx: number,
    sy: number,
    px: number,
    py: number,
    squash = 0,
  ): void {
    this.drawAnimeSleeveAndHand(ctx, sx, sy, px, py, side, 'fishing', squash, 94, false);
    const fg = this.lastFishingGeom;
    const sprites = this.sprites;
    if (fg && sprites) {
      const ruffleOverlay = this.ensureShoulderRuffleCanvas(sprites.idle);
      if (ruffleOverlay) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, 9999, fg.pierFootY - 5);
        ctx.clip();
        ctx.translate(fg.charCenterX, fg.pivotY);
        ctx.rotate(fg.headTilt);
        const topFrac = 194 / 278;
        const hFrac = (237 - 194) / 278;
        const halfClipX = side === 'left' ? -fg.drawW * 0.5 : fg.drawW * 0.16;
        const halfClipW = fg.drawW * 0.34;
        ctx.beginPath();
        ctx.rect(halfClipX, -fg.drawH + fg.pivotOff + fg.drawH * topFrac, halfClipW, fg.drawH * hFrac);
        ctx.clip();
        ctx.drawImage(
          ruffleOverlay,
          -fg.drawW * 0.5,
          -fg.drawH + fg.pivotOff + fg.drawH * topFrac,
          fg.drawW,
          fg.drawH * ((264 - 194) / 278),
        );
        ctx.restore();
      }
    }
  }
}
