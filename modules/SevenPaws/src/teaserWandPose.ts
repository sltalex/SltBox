import type { TeaserWandVisualState } from './teaserWandTypes';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function approach(rate: number, dt: number): number {
  return 1 - Math.exp(-Math.max(0, rate) * dt);
}

/**
 * Universal 3D additive body deformation & limb pose for Teaser Wand mode.
 * Works on ALL customizer/wardrobe cats (drives shared KuroCatEngine3D bend,
 * catRoot rotation/offset, ears, tail, front paws, and hind paws).
 * All horizontal terms mirror symmetrically via `facing` (-1 left | +1 right).
 */
export interface TeaserWandPose3D {
  /** Blend weight (0..1) so entering/exiting Teaser Wand smoothly fades in/out */
  weight: number;
  /** Spine lateral bend offset (butt wiggle / lean) */
  bendX: number;
  /** Spine forward/backward hunch (+forward crouch/dash, -backward skid brake) */
  bendZ: number;
  /** Body vertical squash (+crouch/land compression, -leap stretch) */
  squash: number;
  /** Belly spring swell */
  bellySwell: number;
  /** Head-safe torso-only elongation, rump lift, compacting & butt wiggle (strictly 0 on head/collar!) */
  torsoStretchY: number;
  torsoRumpLift: number;
  torsoSlim: number;
  rumpWiggleX: number;
  /** Subtle local root offsets inside the pet window stage */
  rootOffsetX: number;
  rootOffsetY: number;
  /** Uniform spring scale multiplier (1.0 = normal, <1 = compact coiled stalk, >1 = explosive pounce stretch; 0% head warping!) */
  rootScale: number;
  /** Whole-body rotation (pitch = X, yaw = Y, roll/bank = Z) */
  rootPitch: number;
  rootYaw: number;
  rootRoll: number;
  /** Rigid head counter-pitch (zero vertex deformation!) */
  headPitch: number;
  /** Extra airplane-ear fold (0..1) & ear perk (-0.2..+0.25) */
  airplaneEars: number;
  earPerk: number;
  /** Tail offsets in cat local space (low twitch, flat stream, drift whip) */
  tailX: number;
  tailY: number;
  tailZ: number;
  /** Blend toward upright vertical tailStretchPts (0..1, zero tail distortion!) */
  tailUpright: number;
  /** Mirror tail X to left side (0 = right/+X when facing left, 1 = left/-X when facing right) */
  tailMirror: number;
  /** Front paw targets in cat local space (L = left/-1, R = right/+1) */
  pawActive: boolean;
  /** Flatten forearms flush onto the floor along the crouch-bow line (0..1) */
  forearmFlat: number;
  pawLX: number;
  pawLY: number;
  pawLZ: number;
  pawRX: number;
  pawRY: number;
  pawRZ: number;
  /** Hind paw alternating step offsets (for stealth creep & chase gallop) */
  hindLiftL: number;
  hindLiftR: number;
  hindStrideL: number;
  hindStrideR: number;
  /** Happy catch squint (0..1) */
  catchHappy: number;
}

export function createNeutralTeaserWandPose(): TeaserWandPose3D {
  return {
    weight: 0,
    bendX: 0,
    bendZ: 0,
    squash: 0,
    bellySwell: 0,
    torsoStretchY: 0,
    torsoRumpLift: 0,
    torsoSlim: 0,
    rumpWiggleX: 0,
    rootOffsetX: 0,
    rootOffsetY: 0,
    rootScale: 1,
    rootPitch: 0,
    rootYaw: 0,
    rootRoll: 0,
    headPitch: 0,
    airplaneEars: 0,
    earPerk: 0,
    tailX: 0,
    tailY: 0,
    tailZ: 0,
    tailUpright: 0,
    tailMirror: 0,
    pawActive: false,
    forearmFlat: 0,
    pawLX: -0.24,
    pawLY: 0.16,
    pawLZ: 0.56,
    pawRX: 0.24,
    pawRY: 0.16,
    pawRZ: 0.56,
    hindLiftL: 0,
    hindLiftR: 0,
    hindStrideL: 0,
    hindStrideR: 0,
    catchHappy: 0,
  };
}

/**
 * Stateful procedural pose driver with strict phase accumulation (never uses elapsed * dynamicFreq!).
 */
export class TeaserWandPoseDriver {
  public readonly pose: TeaserWandPose3D = createNeutralTeaserWandPose();

  // Strictly phase-accumulated oscillators
  private buttWigglePhase = 0;
  private stepPhase = 0;
  private tailTwitchPhase = 0;
  private catchPhase = 0;
  private smoothFacing = 1;

  public reset(): void {
    Object.assign(this.pose, createNeutralTeaserWandPose());
    this.buttWigglePhase = 0;
    this.stepPhase = 0;
    this.tailTwitchPhase = 0;
    this.catchPhase = 0;
    this.smoothFacing = 1;
  }

  public step(state: TeaserWandVisualState, dt: number): TeaserWandPose3D {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    const p = this.pose;

    const targetWeight = state.active ? 1 : 0;
    p.weight += (targetWeight - p.weight) * approach(state.active ? 14 : 10, safeDt);
    if (!state.active && p.weight < 0.004) {
      this.reset();
      return p;
    }

    // Smooth symmetric facing (-1 left <-> +1 right)
    this.smoothFacing += (state.facing - this.smoothFacing) * approach(14, safeDt);
    const f = this.smoothFacing;

    // Target pose channels for this frame
    let bendX = 0;
    let bendZ = 0;
    let squash = 0;
    let bellySwell = 0;
    let torsoStretchY = 0;
    let torsoRumpLift = 0;
    let torsoSlim = 0;
    let rumpWiggleX = 0;
    let rootOffsetX = 0;
    let rootOffsetY = 0;
    let rootScale = 1;
    let rootPitch = 0;
    let rootYaw = 0;
    let rootRoll = 0;
    let headPitch = 0;
    let airplaneEars = 0;
    let earPerk = 0;
    let tailX = 0;
    let tailY = 0;
    let tailZ = 0;
    let tailUpright = 0;
    let pawActive = false;
    let forearmFlat = 0;
    let pawLX = -0.24;
    let pawLY = 0.16;
    let pawLZ = 0.56;
    let pawRX = 0.24;
    let pawRY = 0.16;
    let pawRZ = 0.56;
    let hindLiftL = 0;
    let hindLiftR = 0;
    let hindStrideL = 0;
    let hindStrideR = 0;
    let catchHappy = 0;

    const bt = state.btState;

    if (bt === 'watch') {
      if (state.aloof) {
        // 1) Aloof / ignoring: subtle body turn away from cursor, relaxed ears, lazy tail sway
        this.tailTwitchPhase = (this.tailTwitchPhase + safeDt * 1.8) % (Math.PI * 2);
        rootYaw = clamp(state.gazeX * 0.26, -0.28, 0.28);
        bendX = clamp(state.gazeX * 0.06, -0.08, 0.08);
        earPerk = -0.10;
        tailX = Math.sin(this.tailTwitchPhase) * 0.14;
      } else {
        // 2) Focused watch: perked ears, alert slight forward lean, tiny tip twitch
        this.tailTwitchPhase = (this.tailTwitchPhase + safeDt * 5.2) % (Math.PI * 2);
        rootYaw = f * 0.14;
        bendZ = 0.06;
        earPerk = 0.20;
        tailX = Math.sin(this.tailTwitchPhase) * 0.12;
      }
    } else if (bt === 'stalk') {
      if (state.stalkMode === 'crouch_wiggle') {
        // 3) Iconic Bilibili 0:59-1:03 Crouch & Butt-Wiggle ("头贴地 + 翘臀藏身，几乎只露头和屁股；头尾 0% 变形零缩放"):
        //    - 0:59-1:01 Pose: Chin pressed low near floor, compact shortened torso pulls the tall plump butt
        //      directly up behind the head so almost ONLY the low head + high butt + one tucked cheek paw show!
        //    - 1:01-1:03 Wiggle: Head stays 100% rock-still & undeformed (laser-locked on wand!) while ONLY
        //      the raised butt behind the head rocks briskly left-right with a snappy cat-wiggle hold!
        const u = clamp(state.stalkProgress, 0, 1);
        // Snappy, rhythmic butt-wiggle cadence (strictly phase-accumulated; gently ramps up right before launch!)
        const wiggleFreq = 15.0 + u * 10.0;
        this.buttWigglePhase = (this.buttWigglePhase + safeDt * wiggleFreq) % (Math.PI * 2);
        this.tailTwitchPhase = (this.tailTwitchPhase + safeDt * wiggleFreq) % (Math.PI * 2);

        // Soft ramp-in during initial crouch settle (~0:59-1:01), then snappy claymation-style left-right butt rock (~1:01-1:03)!
        const settleMask = clamp((u - 0.08) / 0.16, 0, 1);
        const snappyWave = Math.tanh(Math.sin(this.buttWigglePhase) * 2.1);
        rumpWiggleX = snappyWave * settleMask * (0.28 + u * 0.08);

        rootScale = 1.0; // NEVER scale head or tail!
        squash = 0; // ZERO head/cheek squash!
        bendZ = 0;
        bendX = 0; // Head stays 100% rock-still!
        bellySwell = 0;

        // Compact shortened torso (-0.32) + tall raised butt (+0.58) strictly below y0 < 1.14 =>
        // hides the middle body so ONLY the low chin-on-floor head and tall raised butt show!
        torsoStretchY = -0.32;
        torsoRumpLift = 0.58;
        torsoSlim = 0.06;

        rootOffsetX = -f * 0.06;
        rootOffsetY = -0.22; // Chin tucked low near floor, raised butt rising boldly behind head!
        rootPitch = 1.06; // ~61 deg forward bow places low head directly in front of tall raised butt!
        headPitch = -1.00; // Pure rigid head counter-pitch => face upright & level, 0% head deformation!
        rootYaw = f * 0.64; // Exact ~37 deg 3/4 view matching reference video (100% mirrored left/right!)
        rootRoll = 0; // Head stays completely level (no head rolling!)
        earPerk = 0;
        airplaneEars = 0.55 + u * 0.30; // Predatory focused slightly-tilted ears (matching video!)

        // Rigid undeformed tail perched cleanly behind the wiggling butt, swaying gently in phase (0% size/shape change!)
        tailUpright = 0.85;
        tailX = snappyWave * settleMask * 0.30;
        tailY = 0;
        tailZ = 0;

        // Single cute tucked front paw flat on the floor beside the near cheek (far paw naturally tucked behind head!)
        pawActive = true;
        forearmFlat = 0.85;
        pawLX = -0.34;
        pawLY = 1.13;
        pawLZ = 0.28;
        pawRX = 0.34;
        pawRY = 1.13;
        pawRZ = 0.28;

        // Tuck hind paws cleanly underneath/inside the compact raised body (hidden like the reference animation!)
        hindLiftL = 0.08;
        hindLiftR = 0.08;
        hindStrideL = -0.18;
        hindStrideR = -0.18;
      } else {
        // 4) Stop-and-Go Stealth Creep (55% creeping tiptoe steps / 45% dead-still freeze, angled 45 deg!)
        const n = Math.max(1, state.maxCreepSteps);
        const stepFrac = (clamp(state.stalkProgress, 0, 0.999) * n) % 1;
        const isStepping = stepFrac < 0.55;

        if (isStepping) {
          this.stepPhase = (this.stepPhase + safeDt * 12.0) % (Math.PI * 2);
        }
        const sSin = Math.sin(this.stepPhase);
        const sCos = Math.cos(this.stepPhase);

        torsoStretchY = -0.14;
        torsoSlim = 0.14;
        bendZ = 0.10;
        rootOffsetY = -0.12 + (isStepping ? Math.abs(sSin) * 0.025 : 0);
        rootPitch = 0.14;
        headPitch = -0.12;
        rootYaw = f * 0.785; // Turned cleanly 45 deg toward left or right target!
        rootRoll = isStepping ? sSin * 0.04 : 0;
        bendX = f * 0.06;
        earPerk = isStepping ? 0.10 : 0.22; // Ears perk extra tense during freeze!
        airplaneEars = 0.22;
        // Rigid tail held behind for stealth balance (zero size/shape warping!)
        tailX = -f * 0.25 + (isStepping ? sCos * 0.08 : 0);
        tailY = 0;
        tailZ = 0;

        // Quiet alternating tiptoe front & hind paws; freezes mid-hover on stop!
        pawActive = true;
        const lLift = isStepping ? Math.max(0, sSin) * 0.11 : 0.04;
        const rLift = isStepping ? Math.max(0, -sSin) * 0.11 : 0;
        const lStride = isStepping ? sCos * 0.09 : 0.05;
        const rStride = isStepping ? -sCos * 0.09 : -0.03;
        pawLX = -0.24 + f * (0.06 + lStride);
        pawLY = 0.20 + lLift;
        pawLZ = 0.68 + Math.abs(lStride) * 0.3;
        pawRX = 0.24 + f * (0.06 + rStride);
        pawRY = 0.20 + rLift;
        pawRZ = 0.68 + Math.abs(rStride) * 0.3;

        hindLiftL = isStepping ? Math.max(0, -sSin) * 0.055 : 0;
        hindLiftR = isStepping ? Math.max(0, sSin) * 0.055 : 0;
        hindStrideL = isStepping ? -sCos * 0.05 : 0;
        hindStrideR = isStepping ? sCos * 0.05 : 0;
      }
    } else if (bt === 'pounce') {
      const u = clamp(state.pounceProgress, 0, 1);

      if (state.trajectory === 'parabola' || state.trajectory === 'curved_arc') {
        // 5) Parabolic / Curved High Pounce: Crisp Natural Torso Stretch (Head & Tail 100% constant size & 0% deformation!)
        if (u < 0.24) {
          // Takeoff launch push-off
          const pTake = u / 0.24;
          torsoStretchY = 0.18 * pTake;
          torsoSlim = 0.08 * pTake;
          bendZ = 0.10 * pTake;
          bendX = f * 0.10 * pTake;
          rootOffsetY = 0.08 * pTake;
          rootPitch = -0.20 * pTake;
          headPitch = 0.14 * pTake;
          rootYaw = f * 0.34;
          rootRoll = -f * 0.10 * pTake;
          earPerk = 0.20;
          tailX = -f * 0.25;
          pawActive = true;
          pawLX = -0.28 + f * 0.12;
          pawLY = 0.48 * pTake + 0.16;
          pawLZ = 0.84;
          pawRX = 0.28 + f * 0.12;
          pawRY = 0.48 * pTake + 0.16;
          pawRZ = 0.84;
          hindLiftL = -0.06 * pTake;
          hindLiftR = -0.06 * pTake;
          hindStrideL = -0.20 * pTake;
          hindStrideR = -0.20 * pTake;
        } else if (u < 0.78) {
          // Airborne apex: natural athletic torso elongation (moderate, NOT too long!) + front paws reaching high!
          const airU = (u - 0.24) / 0.54;
          const apex = Math.sin(airU * Math.PI);
          torsoStretchY = 0.18 + 0.06 * apex;
          torsoSlim = 0.09;
          bendZ = 0.12;
          bendX = f * 0.14;
          rootOffsetY = 0.10 + 0.10 * apex;
          rootPitch = -0.20 + 0.34 * airU; // Nose up on climb, arc smoothly downward on dive
          headPitch = 0.14 - 0.20 * airU;
          rootYaw = f * 0.38;
          rootRoll = -f * 0.14 * apex;
          earPerk = 0.24;
          tailX = -f * 0.32;

          pawActive = true;
          const reachUp = 0.74 + 0.22 * apex;
          pawLX = -0.34 + f * 0.16;
          pawLY = reachUp;
          pawLZ = 0.98;
          pawRX = 0.34 + f * 0.16;
          pawRY = reachUp;
          pawRZ = 0.98;
          // Hind legs trailing cleanly behind elongated torso
          hindLiftL = -0.08 * (0.6 + 0.4 * apex);
          hindLiftR = -0.08 * (0.6 + 0.4 * apex);
          hindStrideL = -0.24;
          hindStrideR = -0.24;
        } else {
          // Soft torso-only mochi landing cushion (head & tail still 0% deformed!)
          const landU = (u - 0.78) / 0.22;
          const impact = Math.sin(landU * Math.PI);
          torsoStretchY = -0.18 * impact;
          torsoSlim = -0.06 * impact;
          bendZ = 0.08 * impact;
          rootOffsetY = -0.14 * impact;
          rootPitch = 0.12 * impact;
          headPitch = -0.10 * impact;
          rootYaw = f * 0.22;
          airplaneEars = 0.28 * impact;
          pawActive = true;
          pawLX = -0.28;
          pawLY = 0.22 * impact + 0.08;
          pawLZ = 0.74;
          pawRX = 0.28;
          pawRY = 0.22 * impact + 0.08;
          pawRZ = 0.74;
        }
      } else if (state.trajectory === 'overshoot' && state.isSkidding) {
        // 6b) Overshoot Skid Brake (u > 0.58): lean HARD backward, dig both front paws into floor!
        const skidU = clamp((u - 0.58) / 0.42, 0, 1);
        const brakePeak = Math.sin(skidU * Math.PI);
        torsoStretchY = -0.14 * brakePeak;
        torsoSlim = -0.04 * brakePeak;
        bendZ = -0.20 * brakePeak; // Dramatic lean BACK to brake!
        bendX = -f * 0.14 * brakePeak;
        rootOffsetY = -0.10 * brakePeak;
        rootPitch = -0.18 * brakePeak; // Nose tilted up during hard paw-brake!
        rootYaw = f * 0.28;
        rootRoll = f * 0.24 * brakePeak; // Leaning opposite to travel direction!
        airplaneEars = 0.78 * brakePeak;
        tailX = -f * 0.22;
        tailUpright = 0.45 * brakePeak; // Rigid tail pops up for braking balance!

        // Both front paws jammed straight forward bracing against the skid!
        pawActive = true;
        pawLX = -0.25 + f * 0.18 * brakePeak;
        pawLY = 0.18;
        pawLZ = 0.96;
        pawRX = 0.25 + f * 0.18 * brakePeak;
        pawRY = 0.18;
        pawRZ = 0.96;
      } else {
        // 6a) Flat Dash / Overshoot Lunge: sleek moderate horizontal rocket rush (head & tail 0% deformed!)
        const burst = Math.sin(u * Math.PI);
        torsoStretchY = 0.14 + 0.06 * burst;
        torsoRumpLift = 0.08;
        torsoSlim = 0.09;
        bendZ = 0.16;
        bendX = f * 0.14;
        rootOffsetY = 0.02;
        rootPitch = 0.34;
        headPitch = -0.28;
        rootYaw = f * 0.42;
        rootRoll = -f * 0.14 * (0.5 + 0.5 * burst);
        airplaneEars = 0.82;
        tailX = -f * 0.34;

        pawActive = true;
        pawLX = -0.26 + f * 0.14;
        pawLY = 0.24;
        pawLZ = 0.94;
        pawRX = 0.26 + f * 0.14;
        pawRY = 0.24;
        pawRZ = 0.94;
        hindLiftL = -0.06;
        hindLiftR = -0.06;
        hindStrideL = -0.20;
        hindStrideR = -0.20;
      }
    } else if (bt === 'chase') {
      // 7) Chase Sprint + High-Speed Drift U-Turn (head & tail 100% constant size & 0% deformed!)
      const speedMag = clamp(Math.hypot(state.velX, state.velY), 0, 1);
      const strideFreq = 18.0 + speedMag * 14.0;
      this.stepPhase = (this.stepPhase + safeDt * strideFreq) % (Math.PI * 2);
      const gSin = Math.sin(this.stepPhase);
      const gCos = Math.cos(this.stepPhase);

      const drift = state.isDrifting ? 1 : 0;
      const bankDir = clamp(state.velX, -1, 1);

      torsoStretchY = drift ? -0.10 : 0.08 + Math.abs(gSin) * 0.06;
      torsoSlim = drift ? 0.04 : 0.08;
      bendZ = drift ? -0.06 : 0.14;
      bendX = clamp(bankDir * 0.20, -0.24, 0.24);
      rootOffsetY = (drift ? -0.08 : 0) + Math.max(0, gSin) * 0.055 * (1 - drift * 0.6);
      rootPitch = drift ? -0.08 : 0.12;
      headPitch = drift ? 0.06 : -0.10;
      rootYaw = f * 0.30;
      // Dramatic inward banking on sharp drift U-turn (symmetric for left & right!)
      rootRoll = clamp(-bankDir * (drift ? 0.36 : 0.20), -0.38, 0.38);
      airplaneEars = drift ? 0.85 : 0.55;

      // Rigid tail whips wide outward for drift counterbalance!
      tailX = clamp(-bankDir * (drift ? 0.65 : 0.38), -0.70, 0.70);

      // Energetic alternating front & hind gallop paws (bracing outward during drift)
      pawActive = true;
      if (drift) {
        pawLX = -0.28 + f * 0.14;
        pawLY = 0.14;
        pawLZ = 0.86;
        pawRX = 0.28 + f * 0.14;
        pawRY = 0.14;
        pawRZ = 0.86;
      } else {
        pawLX = -0.26 + f * (0.08 + gCos * 0.14);
        pawLY = 0.10 + Math.max(0, gSin) * 0.22;
        pawLZ = 0.78 + Math.max(0, gCos) * 0.16;
        pawRX = 0.26 + f * (0.08 - gCos * 0.14);
        pawRY = 0.10 + Math.max(0, -gSin) * 0.22;
        pawRZ = 0.78 + Math.max(0, -gCos) * 0.16;
      }
      hindLiftL = Math.max(0, -gSin) * 0.075;
      hindLiftR = Math.max(0, gSin) * 0.075;
      hindStrideL = -gCos * 0.07;
      hindStrideR = gCos * 0.07;
    } else if (bt === 'rebound') {
      // Quick cute coiled mini-spring between 2-hit/3-hit combo pounces (only torso shrinks, head & tail 100% rigid!)
      torsoStretchY = -0.24;
      torsoSlim = 0.24;
      rootOffsetY = -0.20;
      rootPitch = 0.22;
      headPitch = -0.18;
      rootYaw = f * 0.44;
      airplaneEars = 0.75;
      tailUpright = 0.65;
      pawActive = true;
      pawLX = -0.20;
      pawLY = 0.34;
      pawLZ = 0.58;
      pawRX = 0.20;
      pawRY = 0.34;
      pawRZ = 0.58;
    } else if (bt === 'catch') {
      // 8) Happy Catch: both paws hugging in front, joyful bounce + cozy happy squint!
      this.catchPhase = (this.catchPhase + safeDt * 7.5) % (Math.PI * 2);
      const bob = Math.sin(this.catchPhase);
      torsoStretchY = -0.06 - bob * 0.04;
      rootOffsetY = -0.04;
      rootRoll = Math.sin(this.catchPhase * 0.5) * 0.08;
      earPerk = 0.10;
      catchHappy = 1.0;
      tailX = Math.sin(this.catchPhase * 0.5) * 0.22;
      pawActive = true;
      pawLX = -0.14;
      pawLY = 0.34 + bob * 0.04;
      pawLZ = 0.76;
      pawRX = 0.14;
      pawRY = 0.34 - bob * 0.04;
      pawRZ = 0.76;
    } else if (bt === 'miss') {
      // 9) Miss settle: subtle torso-only settle (head & tail 0% deformed!)
      torsoStretchY = -0.10;
      bendZ = 0.04;
      rootOffsetY = -0.08;
      earPerk = -0.12;
      airplaneEars = 0.25;
    } else if (bt === 'bonk') {
      // Wall bonk: slight backward recoil (native nose-boop animation handles face/eyes!)
      torsoStretchY = -0.08;
      bendZ = -0.10;
      rootOffsetY = -0.06;
      rootPitch = -0.08;
      airplaneEars = 0.35;
    }

    // Mirror tail cleanly to left side (-X) whenever facing right (+1) during active poses so right === exact mirror of left!
    const targetTailMirror =
      state.active &&
      state.facing > 0 &&
      (bt === 'stalk' || bt === 'pounce' || bt === 'chase' || bt === 'rebound')
        ? 1
        : 0;

    // Smoothly blend all pose channels so transitions between actions never snap (crisp spring-snap on pounce launch!)
    const rate = bt === 'pounce' || bt === 'chase' ? 24 : 14;
    const k = approach(rate, safeDt);
    p.tailMirror += (targetTailMirror - p.tailMirror) * approach(16, safeDt);
    p.bendX += (bendX - p.bendX) * k;
    p.bendZ += (bendZ - p.bendZ) * k;
    p.squash += (squash - p.squash) * k;
    p.bellySwell += (bellySwell - p.bellySwell) * k;
    p.torsoStretchY += (torsoStretchY - p.torsoStretchY) * k;
    p.torsoRumpLift += (torsoRumpLift - p.torsoRumpLift) * k;
    p.torsoSlim += (torsoSlim - p.torsoSlim) * k;
    p.rumpWiggleX += (rumpWiggleX - p.rumpWiggleX) * approach(28, safeDt);
    p.rootOffsetX += (rootOffsetX - p.rootOffsetX) * k;
    p.rootOffsetY += (rootOffsetY - p.rootOffsetY) * k;
    p.rootScale += (rootScale - p.rootScale) * k;
    p.rootPitch += (rootPitch - p.rootPitch) * k;
    p.rootYaw += (rootYaw - p.rootYaw) * k;
    p.rootRoll += (rootRoll - p.rootRoll) * k;
    p.headPitch += (headPitch - p.headPitch) * k;
    p.airplaneEars += (airplaneEars - p.airplaneEars) * k;
    p.earPerk += (earPerk - p.earPerk) * k;
    p.tailX += (tailX - p.tailX) * k;
    p.tailY += (tailY - p.tailY) * k;
    p.tailZ += (tailZ - p.tailZ) * k;
    p.tailUpright += (tailUpright - p.tailUpright) * k;
    p.pawActive = pawActive;
    const pk = approach(22, safeDt);
    p.forearmFlat += (forearmFlat - p.forearmFlat) * pk;
    p.pawLX += (pawLX - p.pawLX) * pk;
    p.pawLY += (pawLY - p.pawLY) * pk;
    p.pawLZ += (pawLZ - p.pawLZ) * pk;
    p.pawRX += (pawRX - p.pawRX) * pk;
    p.pawRY += (pawRY - p.pawRY) * pk;
    p.pawRZ += (pawRZ - p.pawRZ) * pk;
    p.hindLiftL += (hindLiftL - p.hindLiftL) * pk;
    p.hindLiftR += (hindLiftR - p.hindLiftR) * pk;
    p.hindStrideL += (hindStrideL - p.hindStrideL) * pk;
    p.hindStrideR += (hindStrideR - p.hindStrideR) * pk;
    p.catchHappy += (catchHappy - p.catchHappy) * approach(12, safeDt);

    return p;
  }
}
