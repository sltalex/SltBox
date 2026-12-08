import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Character3DAdapter, Character3DFrameState } from './customCharacterTypes';
import {
  createScopedAnimeLights,
  disposeGlbObject,
  loadGlbModel,
  TwoBoneIKSolver,
  type ArmChainRig,
  type GlbHumanoidRig,
  type ScopedAnimeLights,
} from './glbCharacter3d';
import type {
  Glb3DSpec,
  Procedural3DSpec,
  ProceduralMount,
  ProceduralShape,
} from './wardrobeTypes';

export type PlazaCharacter3DInput =
  | { kind: 'procedural_3d'; id: string; procedural3d: Procedural3DSpec }
  | { kind: 'glb_3d'; id: string; glb3d: Glb3DSpec };

const MOUNT_PIVOTS: Record<ProceduralMount, [number, number, number]> = {
  body: [0, 0, 0],
  head: [0, 1.05, 0],
  leftArm: [-0.45, 0.72, 0.1],
  rightArm: [0.45, 0.72, 0.1],
  tail: [0, 0.45, -0.4],
  prop: [0, 0, 0],
};

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function approach(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

function createPrimitiveGeometry(shape: ProceduralShape): THREE.BufferGeometry {
  switch (shape) {
    case 'sphere':
    case 'ellipsoid':
      return new THREE.SphereGeometry(1, 24, 18);
    case 'box':
      return new THREE.BoxGeometry(1, 1, 1);
    case 'roundedBox':
      return new RoundedBoxGeometry(1, 1, 1, 4, 0.16);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 22);
    case 'cone':
      return new THREE.ConeGeometry(0.5, 1, 22);
    case 'torus':
      return new THREE.TorusGeometry(0.5, 0.16, 14, 28);
    case 'capsule':
      return new THREE.CapsuleGeometry(0.35, 0.45, 8, 16);
    default:
      return new THREE.SphereGeometry(1, 20, 14);
  }
}

function parseHexColor(hex: string | undefined, fallback: number): THREE.Color {
  try {
    return new THREE.Color(hex || fallback);
  } catch {
    return new THREE.Color(fallback);
  }
}

/**
 * Desktop Three.js adapter for Skin Plaza `kind: "procedural_3d"` characters.
 * Uses the exact unit-primitive geometry & mount hierarchy from Skin Plaza so models
 * match preview proportions 1:1 while interacting with KuroCat's real 3D mechanical keyboard & mouse.
 */
export class PlazaProcedural3DAdapter implements Character3DAdapter {
  public readonly id: string;
  public readonly root = new THREE.Group();

  private readonly lights: ScopedAnimeLights;
  private readonly charGroup = new THREE.Group();
  private readonly mounts: Record<ProceduralMount, THREE.Group>;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private visible = false;
  private disposed = false;

  // Measured rest hand-tip position in charGroup space (for accurate mouse reach)
  private readonly leftRestTip = new THREE.Vector3(-0.45, 0.38, 0.34);

  // Strictly phase-accumulated clocks (zero elapsed * dynamicFreq glitches)
  private breathPhase = 0;
  private tailPhase = 0;
  private leftTap = 0;
  private rightTap = 0;
  private leftKickUntil = 0;
  private rightKickUntil = 0;
  private boopBounce = 0;

  // Smooth mouse-grip & key-tracking states
  private mouseBlend = 0;
  private mousePress = 0;
  private mouseTargetLocal = new THREE.Vector3(-1.26, 0.14, 0.7);
  private leftKeyX = 0;
  private rightKeyX = 0;
  private thinkAmt = 0;

  private readonly tmpLocal = new THREE.Vector3();

  constructor(id: string, spec: Procedural3DSpec) {
    this.id = id;
    this.root.name = `PlazaProcedural3D_${id}`;
    this.root.visible = false;

    this.lights = createScopedAnimeLights(1.05);
    this.lights.setEnabled(false);
    this.root.add(this.lights.group);
    this.root.add(this.charGroup);

    const mounts = {} as Record<ProceduralMount, THREE.Group>;
    (['body', 'head', 'leftArm', 'rightArm', 'tail', 'prop'] as ProceduralMount[]).forEach((m) => {
      const g = new THREE.Group();
      g.name = `mount_${m}`;
      const [px, py, pz] = MOUNT_PIVOTS[m];
      g.position.set(px, py, pz);
      mounts[m] = g;
      if (m === 'body' || m === 'prop') {
        this.charGroup.add(g);
      } else {
        mounts.body.add(g);
      }
    });
    this.mounts = mounts;

    let leftTipSumX = 0;
    let leftTipMinY = Infinity;
    let leftTipMaxZ = -Infinity;
    let leftArmCount = 0;

    const geoCache = new Map<ProceduralShape, THREE.BufferGeometry>();
    for (const prim of (spec.primitives || []).slice(0, 128)) {
      const mountKey: ProceduralMount =
        prim.mount && mounts[prim.mount] ? prim.mount : 'body';
      const pivot = MOUNT_PIVOTS[mountKey];
      let geo = geoCache.get(prim.shape);
      if (!geo) {
        geo = createPrimitiveGeometry(prim.shape);
        geoCache.set(prim.shape, geo);
        this.geometries.push(geo);
      }
      const color = parseHexColor(prim.color, 0xffd94a);
      const emissive = prim.emissive
        ? parseHexColor(prim.emissive, 0x000000)
        : color.clone().multiplyScalar(0.16);
      const mat = new THREE.MeshStandardMaterial({
        color,
        emissive,
        emissiveIntensity: prim.emissive ? 0.85 : 0.32,
        roughness: typeof prim.roughness === 'number' ? clampNum(prim.roughness, 0.05, 1) : 0.7,
        metalness: 0.05,
      });
      this.materials.push(mat);

      const mesh = new THREE.Mesh(geo, mat);
      const pos = prim.pos || [0, 0, 0];
      const px = Number(pos[0]) || 0;
      const py = Number(pos[1]) || 0;
      const pz = Number(pos[2]) || 0;
      mesh.position.set(px - pivot[0], py - pivot[1], pz - pivot[2]);
      if (prim.rot) {
        mesh.rotation.set(
          Number(prim.rot[0]) || 0,
          Number(prim.rot[1]) || 0,
          Number(prim.rot[2]) || 0,
        );
      }
      const sc = prim.scale || [0.3, 0.3, 0.3];
      const sx = Math.max(0.01, Math.min(4, Number(sc[0]) || 0.3));
      const sy = Math.max(0.01, Math.min(4, Number(sc[1]) || 0.3));
      const sz = Math.max(0.01, Math.min(4, Number(sc[2]) || 0.3));
      mesh.scale.set(sx, sy, sz);
      mounts[mountKey].add(mesh);

      if (mountKey === 'leftArm') {
        leftTipSumX += px;
        leftTipMinY = Math.min(leftTipMinY, py - sy * 0.45);
        leftTipMaxZ = Math.max(leftTipMaxZ, pz + sz * 0.45);
        leftArmCount += 1;
      }
    }

    if (leftArmCount > 0) {
      this.leftRestTip.set(
        clampNum(leftTipSumX / leftArmCount, -0.85, -0.18),
        clampNum(leftTipMinY, 0.14, 0.72),
        clampNum(leftTipMaxZ, 0.14, 0.65),
      );
    }
  }

  public isReady(): boolean {
    return !this.disposed;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible && !this.disposed;
    this.root.visible = this.visible;
    this.lights.setEnabled(this.visible);
  }

  public isAnimating(): boolean {
    return (
      this.leftTap > 0.03 ||
      this.rightTap > 0.03 ||
      this.boopBounce > 0.03 ||
      this.mouseBlend > 0.02 ||
      this.mousePress > 0.02 ||
      this.thinkAmt > 0.02
    );
  }

  public onKeyDown(_worldTarget: THREE.Vector3, side: -1 | 1): void {
    const now = performance.now();
    if (side < 0) this.leftKickUntil = now + 135;
    else this.rightKickUntil = now + 135;
  }

  public onTapZone(_zone: 'nose' | 'chin' | 'tail' | 'head' | 'body'): void {
    this.boopBounce = 1;
  }

  public update(state: Character3DFrameState): void {
    if (!this.visible || this.disposed) return;

    const dt = Math.min(0.05, Math.max(0.001, state.dt));
    const now = performance.now();
    const invScale = 1 / Math.max(0.2, state.rootScale);

    const breathFreq = state.sleepAmt > 0.35 ? 1.35 : 2.35;
    const tailFreq = state.sleepAmt > 0.35 ? 1.05 : 3.1;
    this.breathPhase = (this.breathPhase + dt * breathFreq) % (Math.PI * 2);
    this.tailPhase = (this.tailPhase + dt * tailFreq) % (Math.PI * 2);
    this.boopBounce = Math.max(0, this.boopBounce - dt * 3.8);

    // Follow KuroCat's world root (scruff drag, edge-peek, desk placement)
    this.root.position.copy(state.rootPos);
    this.root.rotation.copy(state.rootRot);
    this.root.scale.setScalar(state.rootScale);

    const isMousing =
      (state.leftPawMode === 'mouse' || state.mouseActive) &&
      state.sleepAmt < 0.4 &&
      state.privacyAmt < 0.25 &&
      state.scruffAmt < 0.2 &&
      state.peekAmt < 0.25;

    this.mouseBlend += ((isMousing ? 1 : 0) - this.mouseBlend) * approach(11, dt);
    if (this.mouseBlend < 0.002 && !isMousing) this.mouseBlend = 0;

    const mouseClickWanted = isMousing && (state.mouseLeftDown || state.mouseRightDown);
    this.mousePress += ((mouseClickWanted ? 1 : 0) - this.mousePress) * approach(28, dt);
    if (this.mousePress < 0.002 && !mouseClickWanted) this.mousePress = 0;

    if (isMousing) {
      this.tmpLocal.copy(state.leftPawWorld).sub(state.rootPos).multiplyScalar(invScale);
      this.tmpLocal.x = clampNum(this.tmpLocal.x, -1.65, -0.55);
      this.tmpLocal.y = clampNum(this.tmpLocal.y, 0.06, 0.45);
      this.tmpLocal.z = clampNum(this.tmpLocal.z, 0.35, 1.12);
      this.mouseTargetLocal.lerp(this.tmpLocal, approach(18, dt));
    }

    const leftKeyActive =
      !isMousing &&
      (state.leftPawDown || state.leftPawMode === 'key' || now < this.leftKickUntil);
    const rightKeyActive =
      state.rightPawDown || state.rightPawMode === 'key' || now < this.rightKickUntil;

    const rise = Math.min(1, dt * 34);
    const fall = Math.min(1, dt * 14);
    const leftTarget = leftKeyActive ? 1 : 0;
    const rightTarget = rightKeyActive ? 1 : 0;
    this.leftTap += (leftTarget - this.leftTap) * (leftTarget > this.leftTap ? rise : fall);
    this.rightTap += (rightTarget - this.rightTap) * (rightTarget > this.rightTap ? rise : fall);

    // Gentle key X tracking so typing feels responsive across keyboard width
    let targetLeftKeyX = 0;
    if (leftKeyActive) {
      this.tmpLocal.copy(state.leftPawWorld).sub(state.rootPos).multiplyScalar(invScale);
      targetLeftKeyX = clampNum((this.tmpLocal.x - MOUNT_PIVOTS.leftArm[0]) * 0.28, -0.18, 0.22);
    }
    let targetRightKeyX = 0;
    if (rightKeyActive) {
      this.tmpLocal.copy(state.rightPawWorld).sub(state.rootPos).multiplyScalar(invScale);
      targetRightKeyX = clampNum((this.tmpLocal.x - MOUNT_PIVOTS.rightArm[0]) * 0.28, -0.22, 0.18);
    }
    this.leftKeyX += (targetLeftKeyX - this.leftKeyX) * approach(16, dt);
    this.rightKeyX += (targetRightKeyX - this.rightKeyX) * approach(16, dt);

    const mb = this.mouseBlend;
    const thinkAllowed =
      state.sleepAmt < 0.3 &&
      state.privacyAmt < 0.2 &&
      state.scruffAmt < 0.15 &&
      state.peekAmt < 0.2;
    const ta = thinkAllowed ? clampNum(state.thinkAmt ?? 0, 0, 1) * (1 - mb) : 0;
    const thinkPhase = state.thinkPhase ?? 0;
    this.thinkAmt = ta;
    const dxTotal = clampNum(this.mouseTargetLocal.x - this.leftRestTip.x, -0.98, 0.1);
    const dyTotal = clampNum(this.mouseTargetLocal.y - this.leftRestTip.y, -0.36, 0.14);
    const dzTotal = clampNum(this.mouseTargetLocal.z - this.leftRestTip.z, -0.05, 0.56);

    // Body shares ~36% of horizontal shift & subtly turns toward the desk mouse (-X)
    const bodyShiftX = dxTotal * 0.36 * mb;
    const bodyShiftZ = dzTotal * 0.20 * mb;

    const breath = Math.sin(this.breathPhase) * 0.024 * (1 + state.sleepAmt * 0.4);
    const sq = clampNum(state.squash * 0.06, -0.06, 0.09);
    const scruffStretch = state.scruffAmt * 0.06;
    const hopY =
      this.boopBounce * 0.06 +
      (state.petEnergy > 0.1 ? Math.abs(Math.sin(this.breathPhase * 2.2)) * 0.03 * state.petEnergy : 0);

    this.charGroup.position.set(bodyShiftX, hopY - this.mousePress * 0.014, bodyShiftZ);
    this.charGroup.scale.set(
      1 - breath * 0.5 + sq * 0.6 - scruffStretch * 0.45,
      1 + breath - sq + scruffStretch,
      1 - breath * 0.5 + sq * 0.6 - scruffStretch * 0.45,
    );
    this.charGroup.rotation.set(
      mb * 0.035 + this.mousePress * 0.02,
      -0.14 * mb,
      (this.rightTap - this.leftTap) * 0.045 +
        mb * 0.065 +
        state.scruffSwing * 0.18 * Math.max(0.25, state.scruffAmt),
    );

    // Head tracks cursor & nods in sleep/pet states
    const head = this.mounts.head;
    head.position.set(
      MOUNT_PIVOTS.head[0],
      MOUNT_PIVOTS.head[1] + breath * 0.5 - state.sleepAmt * 0.04,
      MOUNT_PIVOTS.head[2],
    );
    head.rotation.set(
      clampNum(-state.lookY * 0.24, -0.35, 0.35) +
        state.sleepAmt * 0.24 +
        (this.leftTap + this.rightTap) * 0.045 +
        mb * 0.04 -
        0.08 * ta,
      clampNum(state.lookX * 0.38, -0.5, 0.5) +
        0.08 * mb +
        (-0.10 + Math.sin(thinkPhase * 0.5) * 0.06) * ta,
      Math.sin(this.breathPhase * 0.5) * 0.045 +
        (this.rightTap - this.leftTap) * 0.06 -
        mb * 0.03 +
        (0.11 + Math.sin(thinkPhase) * 0.032) * ta,
    );

    // Left arm smoothly switches between keyboard striking and gripping the desk mouse (-X)
    const leftArm = this.mounts.leftArm;
    const mouseArmDx = clampNum(dxTotal * 0.58, -0.56, 0.14);
    const mouseArmDy = clampNum(dyTotal * 0.78, -0.30, 0.10) - this.mousePress * 0.065;
    const mouseArmDz = clampNum(dzTotal * 0.74, -0.04, 0.44);

    const keyArmDx = this.leftKeyX;
    const keyArmDy = -this.leftTap * 0.15;
    const keyArmDz = this.leftTap * 0.14;

    leftArm.position.set(
      MOUNT_PIVOTS.leftArm[0] + keyArmDx * (1 - mb) + mouseArmDx * mb,
      MOUNT_PIVOTS.leftArm[1] + keyArmDy * (1 - mb) + mouseArmDy * mb,
      MOUNT_PIVOTS.leftArm[2] + keyArmDz * (1 - mb) + mouseArmDz * mb,
    );
    leftArm.rotation.set(
      (0.08 + this.leftTap * 0.52) * (1 - mb) + (0.34 + this.mousePress * 0.22) * mb,
      -0.22 * mb,
      (-0.05 - this.leftTap * 0.12) * (1 - mb) + (-0.30 - this.mousePress * 0.08) * mb,
    );

    // Right arm continues striking keyboard keys independently, or lifts to chin while thinking
    const rightArm = this.mounts.rightArm;
    const rightThink = ta * (1 - Math.min(1, this.rightTap * 4));
    const thinkBob = Math.sin(thinkPhase * 2.0) * 0.012;
    rightArm.position.set(
      MOUNT_PIVOTS.rightArm[0] + this.rightKeyX * (1 - rightThink) - 0.14 * rightThink,
      MOUNT_PIVOTS.rightArm[1] - this.rightTap * 0.15 * (1 - rightThink) + (0.16 + thinkBob) * rightThink,
      MOUNT_PIVOTS.rightArm[2] + this.rightTap * 0.14 * (1 - rightThink) + 0.22 * rightThink,
    );
    rightArm.rotation.set(
      (0.08 + this.rightTap * 0.52) * (1 - rightThink) - 0.68 * rightThink,
      -0.24 * rightThink,
      (0.05 + this.rightTap * 0.12) * (1 - rightThink) - 0.28 * rightThink,
    );

    // Tail wag
    const tail = this.mounts.tail;
    const tailAmp = 0.22 + state.happyAmt * 0.22 + (state.tailActive ? 0.25 : 0);
    tail.rotation.set(0, Math.sin(this.tailPhase) * tailAmp, 0);

    // Prop gentle hover
    this.mounts.prop.position.set(
      MOUNT_PIVOTS.prop[0],
      MOUNT_PIVOTS.prop[1] + Math.sin(this.breathPhase) * 0.018,
      MOUNT_PIVOTS.prop[2],
    );
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.visible = false;
    this.root.visible = false;
    this.lights.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.root.clear();
  }
}

/**
 * Desktop Three.js adapter for Skin Plaza `kind: "glb_3d"` characters.
 * Auto-scales & grounds arbitrary uploaded GLB models into KuroCat's 3D desk space,
 * wires MeshoptDecoder + scoped anime lighting + analytic 2-bone arm IK for real mouse grip & typing.
 */
export class PlazaGlb3DAdapter implements Character3DAdapter {
  public readonly id: string;
  public readonly root = new THREE.Group();

  private readonly lights: ScopedAnimeLights;
  private readonly modelHolder = new THREE.Group();
  private readonly ikSolver = new TwoBoneIKSolver();

  private loadedScene: THREE.Group | null = null;
  private humanoidRig: GlbHumanoidRig | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private ready = false;
  private visible = false;
  private disposed = false;

  // Strictly phase-accumulated clocks
  private breathPhase = 0;
  private leftTap = 0;
  private rightTap = 0;
  private leftKickUntil = 0;
  private rightKickUntil = 0;
  private boopBounce = 0;
  private baseScale = 1;
  private baseOffsetY = 0;
  private baseFacingYaw = 0;

  // Smooth mouse grip & arm IK blending states
  private mouseBlend = 0;
  private mousePress = 0;
  private leftArmIkWeight = 0;
  private rightArmIkWeight = 0;
  private thinkAmt = 0;
  private readonly leftTargetSmooth = new THREE.Vector3(-0.6, 0.25, 0.72);
  private readonly rightTargetSmooth = new THREE.Vector3(0.45, 0.25, 0.72);

  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpUpperPre = new THREE.Quaternion();
  private readonly tmpLowerPre = new THREE.Quaternion();
  private readonly tmpUpperPost = new THREE.Quaternion();
  private readonly tmpLowerPost = new THREE.Quaternion();
  private readonly tmpShoulderW = new THREE.Vector3();
  private readonly tmpTargetW = new THREE.Vector3();
  private readonly tmpPoleW = new THREE.Vector3();
  private readonly tmpLocal = new THREE.Vector3();

  constructor(id: string, spec: Glb3DSpec, onLoaded?: () => void) {
    this.id = id;
    this.root.name = `PlazaGlb3D_${id}`;
    this.root.visible = false;

    this.lights = createScopedAnimeLights(1.05);
    this.lights.setEnabled(false);
    this.root.add(this.lights.group);
    this.root.add(this.modelHolder);

    this.baseScale = clampNum(spec.scale ?? 1, 0.3, 2.2);
    this.baseOffsetY = clampNum(spec.offsetY ?? 0, -0.8, 0.8);
    this.baseFacingYaw = clampNum(spec.facingYaw ?? 0, -Math.PI * 2, Math.PI * 2);

    const src = spec.dataUrl || spec.url;
    if (src) {
      void this.loadAsync(src, onLoaded);
    }
  }

  private async loadAsync(src: string, onLoaded?: () => void): Promise<void> {
    try {
      const { gltf, rig } = await loadGlbModel(src, {
        isCancelled: () => this.disposed,
        materialTuning: {
          emissiveFill: 0.2,
          faceEmissiveFill: 0.24,
          minRoughness: 0.55,
          maxMetalness: 0.65,
        },
      });
      if (this.disposed) return;

      const scene = gltf.scene;

      // Normalize scale & grounding to KuroCat's 3D silhouette (~1.68 units tall standing at y = 0)
      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(scene);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      const maxDim = Math.max(0.001, size.y, size.x * 0.85, size.z * 0.85);
      const normScale = (1.68 / maxDim) * this.baseScale;
      scene.scale.setScalar(normScale);
      scene.position.set(
        -center.x * normScale,
        -box.min.y * normScale + this.baseOffsetY,
        -center.z * normScale,
      );
      scene.rotation.y = this.baseFacingYaw;

      this.loadedScene = scene;
      this.modelHolder.add(scene);

      if (rig.bones.head || rig.viewerLeftArm || rig.viewerRightArm) {
        this.humanoidRig = rig;
      }

      if (gltf.animations && gltf.animations.length > 0) {
        this.mixer = new THREE.AnimationMixer(scene);
        const action = this.mixer.clipAction(gltf.animations[0]);
        action.play();
      }

      this.ready = true;
      this.root.visible = this.visible;
      this.lights.setEnabled(this.visible);
      onLoaded?.();
    } catch (err) {
      console.warn('[KuroCat-3D] failed to load Plaza GLB character:', this.id, err);
    }
  }

  public isReady(): boolean {
    return this.ready && !this.disposed;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible && !this.disposed;
    this.root.visible = this.visible && this.ready;
    this.lights.setEnabled(this.visible && this.ready);
  }

  public isAnimating(): boolean {
    return (
      Boolean(this.mixer) ||
      this.leftTap > 0.03 ||
      this.rightTap > 0.03 ||
      this.boopBounce > 0.03 ||
      this.mouseBlend > 0.02 ||
      this.mousePress > 0.02 ||
      this.leftArmIkWeight > 0.02 ||
      this.rightArmIkWeight > 0.02 ||
      this.thinkAmt > 0.02
    );
  }

  public onKeyDown(_worldTarget: THREE.Vector3, side: -1 | 1): void {
    const now = performance.now();
    if (side < 0) this.leftKickUntil = now + 135;
    else this.rightKickUntil = now + 135;
  }

  public onTapZone(_zone: 'nose' | 'chin' | 'tail' | 'head' | 'body'): void {
    this.boopBounce = 1;
  }

  /** Solves 2-bone IK on a humanoid arm and smoothly blends over its base/clip pose. */
  private applyBlendedArmIK(
    rig: GlbHumanoidRig,
    arm: ArmChainRig,
    targetWorld: THREE.Vector3,
    sideSign: -1 | 1,
    blendWeight: number,
    chinPole = false,
  ): void {
    if (blendWeight <= 0.005) {
      if (!this.mixer) {
        const uRest = rig.restPoses.get(arm.upperArm);
        const lRest = rig.restPoses.get(arm.lowerArm);
        if (uRest) arm.upperArm.quaternion.copy(uRest.restQuat);
        if (lRest) arm.lowerArm.quaternion.copy(lRest.restQuat);
      }
      return;
    }

    // Snapshot pre-IK pose (rest pose when no AnimationMixer, or current animation clip pose)
    if (!this.mixer) {
      const uRest = rig.restPoses.get(arm.upperArm);
      const lRest = rig.restPoses.get(arm.lowerArm);
      if (uRest) arm.upperArm.quaternion.copy(uRest.restQuat);
      if (lRest) arm.lowerArm.quaternion.copy(lRest.restQuat);
    }
    this.tmpUpperPre.copy(arm.upperArm.quaternion);
    this.tmpLowerPre.copy(arm.lowerArm.quaternion);

    arm.upperArm.updateWorldMatrix(true, false);
    arm.upperArm.getWorldPosition(this.tmpShoulderW);

    if (chinPole) {
      // Natural downward-outward elbow pole for chin-resting pondering pose
      this.tmpPoleW.set(
        this.tmpShoulderW.x + sideSign * 0.36,
        this.tmpShoulderW.y - 0.36,
        this.tmpShoulderW.z + 0.18,
      );
    } else {
      // Outward-down-back elbow pole keeps arms bending naturally over the keyboard/mouse
      this.tmpPoleW.set(
        this.tmpShoulderW.x + sideSign * 0.42,
        this.tmpShoulderW.y - 0.18,
        this.tmpShoulderW.z - 0.44,
      );
    }

    this.ikSolver.solve(rig, arm, targetWorld, this.tmpPoleW, 0.985);

    if (blendWeight < 0.995) {
      this.tmpUpperPost.copy(arm.upperArm.quaternion);
      this.tmpLowerPost.copy(arm.lowerArm.quaternion);
      arm.upperArm.quaternion.copy(this.tmpUpperPre).slerp(this.tmpUpperPost, blendWeight);
      arm.lowerArm.quaternion.copy(this.tmpLowerPre).slerp(this.tmpLowerPost, blendWeight);
      arm.upperArm.updateMatrixWorld(true);
    }
  }

  public update(state: Character3DFrameState): void {
    if (!this.visible || !this.ready || this.disposed) return;

    const dt = Math.min(0.05, Math.max(0.001, state.dt));
    const now = performance.now();
    const invScale = 1 / Math.max(0.2, state.rootScale);

    const breathFreq = state.sleepAmt > 0.35 ? 1.35 : 2.3;
    this.breathPhase = (this.breathPhase + dt * breathFreq) % (Math.PI * 2);
    this.boopBounce = Math.max(0, this.boopBounce - dt * 3.8);

    this.root.position.copy(state.rootPos);
    this.root.rotation.copy(state.rootRot);
    this.root.scale.setScalar(state.rootScale);

    if (this.mixer) {
      this.mixer.update(dt);
    }

    const isMousing =
      (state.leftPawMode === 'mouse' || state.mouseActive) &&
      state.sleepAmt < 0.4 &&
      state.privacyAmt < 0.25 &&
      state.scruffAmt < 0.2 &&
      state.peekAmt < 0.25;

    this.mouseBlend += ((isMousing ? 1 : 0) - this.mouseBlend) * approach(11, dt);
    if (this.mouseBlend < 0.002 && !isMousing) this.mouseBlend = 0;

    const mouseClickWanted = isMousing && (state.mouseLeftDown || state.mouseRightDown);
    this.mousePress += ((mouseClickWanted ? 1 : 0) - this.mousePress) * approach(28, dt);
    if (this.mousePress < 0.002 && !mouseClickWanted) this.mousePress = 0;

    const leftKeyActive =
      !isMousing &&
      (state.leftPawDown || state.leftPawMode === 'key' || now < this.leftKickUntil);
    const rightKeyActive =
      state.rightPawDown || state.rightPawMode === 'key' || now < this.rightKickUntil;

    const rise = Math.min(1, dt * 32);
    const fall = Math.min(1, dt * 14);
    const leftTarget = leftKeyActive ? 1 : 0;
    const rightTarget = rightKeyActive ? 1 : 0;
    this.leftTap += (leftTarget - this.leftTap) * (leftTarget > this.leftTap ? rise : fall);
    this.rightTap += (rightTarget - this.rightTap) * (rightTarget > this.rightTap ? rise : fall);

    // Body shifts gently toward the left-side desk mouse so even short-armed chibi GLBs reach cleanly
    const mb = this.mouseBlend;
    const thinkAllowed =
      state.sleepAmt < 0.3 &&
      state.privacyAmt < 0.2 &&
      state.scruffAmt < 0.15 &&
      state.peekAmt < 0.2;
    const ta = thinkAllowed ? clampNum(state.thinkAmt ?? 0, 0, 1) * (1 - mb) : 0;
    const thinkPhase = state.thinkPhase ?? 0;
    this.thinkAmt = ta;
    const hasHeadBone = Boolean(this.humanoidRig?.bones.head && !this.mixer);
    const holderThinkTilt = hasHeadBone ? 0 : ta;
    let bodyShiftX = -0.26 * mb;
    let bodyShiftZ = 0.06 * mb;
    if (isMousing) {
      this.tmpLocal.copy(state.leftPawWorld).sub(state.rootPos).multiplyScalar(invScale);
      bodyShiftX = clampNum((this.tmpLocal.x + 0.42) * 0.34, -0.38, 0) * mb;
    }

    const breath = Math.sin(this.breathPhase) * 0.018 * (1 + state.sleepAmt * 0.4);
    const sq = clampNum(state.squash * 0.05, -0.05, 0.08);
    const hopY = this.boopBounce * 0.06;

    this.modelHolder.position.set(bodyShiftX, hopY - this.mousePress * 0.018, bodyShiftZ);
    this.modelHolder.scale.set(1 - breath * 0.4 + sq * 0.5, 1 + breath - sq, 1 - breath * 0.4 + sq * 0.5);
    this.modelHolder.rotation.set(
      (this.leftTap + this.rightTap) * 0.04 +
        state.sleepAmt * 0.08 +
        mb * 0.04 +
        this.mousePress * 0.025 -
        0.03 * holderThinkTilt,
      clampNum(state.lookX * 0.18, -0.25, 0.25) -
        mb * 0.13 +
        (-0.06 + Math.sin(thinkPhase * 0.5) * 0.04) * holderThinkTilt,
      (this.rightTap - this.leftTap) * 0.055 +
        mb * 0.07 +
        state.scruffSwing * 0.16 * Math.max(0.25, state.scruffAmt) +
        (0.065 + Math.sin(thinkPhase) * 0.02) * holderThinkTilt,
    );

    // Humanoid head gaze & 2-bone arm IK for real mouse grip + key pressing + thinking chin-lift
    if (this.humanoidRig) {
      if (!this.mixer) {
        const head = this.humanoidRig.bones.head;
        const headRest = head ? this.humanoidRig.restPoses.get(head) : undefined;
        if (head && headRest) {
          this.tmpEuler.set(
            clampNum(-state.lookY * 0.22, -0.32, 0.32) + state.sleepAmt * 0.2 + mb * 0.04 - 0.08 * ta,
            clampNum(state.lookX * 0.34, -0.45, 0.45) +
              mb * 0.08 +
              (-0.10 + Math.sin(thinkPhase * 0.5) * 0.06) * ta,
            (0.11 + Math.sin(thinkPhase) * 0.032) * ta,
          );
          this.tmpQuat.setFromEuler(this.tmpEuler);
          head.quaternion.copy(headRest.restQuat).multiply(this.tmpQuat);
        }
      }

      this.root.updateMatrixWorld(true);

      const leftArm = this.humanoidRig.viewerLeftArm;
      const rightArm = this.humanoidRig.viewerRightArm;

      const wantLeftIk = (isMousing || leftKeyActive) && Boolean(leftArm);
      const wantRightThink = !rightKeyActive && ta > 0.08 && Boolean(rightArm);
      const wantRightIk = (rightKeyActive || wantRightThink) && Boolean(rightArm);
      const targetRightWeight = rightKeyActive ? 1 : wantRightThink ? ta : 0;

      this.leftArmIkWeight += ((wantLeftIk ? 1 : 0) - this.leftArmIkWeight) * approach(wantLeftIk ? 18 : 10, dt);
      this.rightArmIkWeight +=
        (targetRightWeight - this.rightArmIkWeight) * approach(rightKeyActive ? 20 : 10, dt);
      if (this.leftArmIkWeight < 0.004 && !wantLeftIk) this.leftArmIkWeight = 0;
      if (this.rightArmIkWeight < 0.004 && !wantRightIk) this.rightArmIkWeight = 0;

      if (leftArm) {
        if (wantLeftIk) {
          this.tmpTargetW.copy(state.leftPawWorld);
          if (isMousing) {
            this.tmpTargetW.y += 0.02 - this.mousePress * 0.045;
          } else {
            this.tmpTargetW.y += 0.03 - this.leftTap * 0.04;
          }
          if (this.leftArmIkWeight < 0.05) {
            this.leftTargetSmooth.copy(this.tmpTargetW);
          } else {
            this.leftTargetSmooth.lerp(this.tmpTargetW, approach(22, dt));
          }
        }
        this.applyBlendedArmIK(this.humanoidRig, leftArm, this.leftTargetSmooth, -1, this.leftArmIkWeight);
      }

      if (rightArm) {
        if (wantRightIk) {
          if (rightKeyActive) {
            this.tmpTargetW.copy(state.rightPawWorld);
            this.tmpTargetW.y += 0.03 - this.rightTap * 0.04;
          } else if (this.humanoidRig.bones.head) {
            this.humanoidRig.bones.head.getWorldPosition(this.tmpTargetW);
            this.tmpTargetW.x += 0.14 * state.rootScale;
            this.tmpTargetW.y += (-0.11 + Math.sin(thinkPhase * 2.0) * 0.008) * state.rootScale;
            this.tmpTargetW.z += 0.20 * state.rootScale;
          } else {
            this.tmpTargetW.copy(state.rightPawWorld);
          }
          if (this.rightArmIkWeight < 0.05) {
            this.rightTargetSmooth.copy(this.tmpTargetW);
          } else {
            this.rightTargetSmooth.lerp(this.tmpTargetW, approach(rightKeyActive ? 22 : 12, dt));
          }
        }
        this.applyBlendedArmIK(
          this.humanoidRig,
          rightArm,
          this.rightTargetSmooth,
          1,
          this.rightArmIkWeight,
          wantRightThink,
        );
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.visible = false;
    this.ready = false;
    this.root.visible = false;
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    this.lights.dispose();
    if (this.loadedScene) {
      disposeGlbObject(this.loadedScene);
      this.loadedScene = null;
    }
    this.humanoidRig = null;
    this.root.clear();
  }
}
