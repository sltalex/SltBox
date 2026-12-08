import * as THREE from 'three';
import { catAudio } from './audio';
import type {
  Character3DAccessoryFit,
  Character3DFishingState,
  Character3DFrameState,
} from './customCharacterTypes';
import {
  CharacterSpaceBoneRotator,
  TwoBoneIKSolver,
  disposeGlbObject,
  loadGlbModel,
  resetBoneToRest,
  type ArmChainRig,
  type GlbHumanoidRig,
} from './glbCharacter3d';
import { getKeyboardLayout, type KeyboardLayoutId } from './keyboardLayout';
import {
  KeyboardAndMouse3D,
  Spring1D,
  Spring3D,
  approach,
  clamp,
  mix,
} from './keyboard3d';

import naiwaGlbUrl from './assets/naiwa/naiwa.glb?url';
import naiwaEyeIrisUrl from './assets/naiwa/naiwa_eye_iris.webp?url';
import naiwaEyeLayersUrl from './assets/naiwa/naiwa_eye_layers.webp?url';
import naiwaEyeDepthUrl from './assets/naiwa/naiwa_eye_depth.webp?url';
import naiwaEyeNormalsUrl from './assets/naiwa/naiwa_eye_normals.webp?url';
import naiwaStanceWristUrl from './assets/naiwa/naiwa_stance_wrist.webp?url';
import naiwaLaughAudioUrl from './assets/naiwa/naiwa-laugh.mp3?url';
import naiwaEyeShellData from './assets/naiwa/eyeShell.json';

const TWO_PI = Math.PI * 2;
const NAIWA_GLB_URL = naiwaGlbUrl;
const PALM_STANCE_DURATION = 4.74;

type Side = -1 | 1;
type Touch = 'palm' | 'finger' | 'grip';
type DigitName = 'Inner' | 'Middle' | 'Outer';
type EyeShellEntry = { iris: number[][]; pupil: number[][] };
type LaughElbowShape = { vertices: number; index: number[]; position: number[]; normal: number[] };
type StanceArmContourSurface = { index: number[]; position: number[]; normal: number[] };
type StanceArmContourData = {
  vertices: number;
  triangles: number;
  witness: [number, number, number, number][];
  open: StanceArmContourSurface;
  fist: StanceArmContourSurface;
};

export interface NaiwaDeskDevHost {
  desk: KeyboardAndMouse3D;
  getPawKeyIds: () => { left: string | null; right: string | null };
  onLoaded?: () => void;
  warmupGpu?: (
    group: THREE.Group,
    lightGroup: THREE.Group,
    extraTextures: THREE.Texture[],
  ) => Promise<void>;
}

interface PreloadedEyeTextures {
  patch: THREE.Texture | null;
  irisBed: THREE.Texture | null;
  eyeDepth: THREE.Texture | null;
  domeNormals: THREE.Texture | null;
}

function yieldAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      window.setTimeout(resolve, 0);
    }
  });
}

// ---------------------------------------------------------------------------
// Laugh envelope (matches 5189 naiwaLaugh.ts 1.8 s phrase)
// ---------------------------------------------------------------------------
const LAUGH_RMS = [
  0.13, 0.25, 0.30, 0.31, 0.22, 0.22, 0.28, 0.26, 0.20, 0.25, 0.25, 0.34, 0.20, 0.25, 0.26,
  0.35, 0.26, 0.26, 0.28, 0.28, 0.31, 0.28, 0.28, 0.30, 0.26, 0.30, 0.31, 0.22, 0.20, 0.27,
  0.31, 0.24, 0.24, 0.23, 0.25, 0.27, 0.18, 0.20, 0.20, 0.17, 0.17, 0.11, 0.07, 0.05, 0.02,
];
const LAUGH_SECONDS = 1.8;

function laughEyeClosure(seconds: number): number {
  const ease = (from: number, to: number): number => {
    const t = clamp((seconds - from) / (to - from), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const firstSquint = ease(0, 0.145) * (1 - ease(0.73, 0.89));
  const secondSquint = ease(1.02, 1.17) * (1 - ease(1.56, LAUGH_SECONDS));
  return firstSquint + secondSquint;
}

function laughOpening(seconds: number): number {
  if (seconds <= 0 || seconds >= LAUGH_SECONDS) return 0;
  const w = seconds / 0.04 - 0.5;
  const i = Math.floor(w);
  const a = LAUGH_RMS[i] ?? 0;
  const b = LAUGH_RMS[i + 1] ?? 0;
  const amp = a + (b - a) * (w - i);
  return clamp((amp - 0.075) / 0.26, 0, 1);
}

// ---------------------------------------------------------------------------
// Independent 3-toe digit flexion + curved mouse switch sampling (5189 deskDigits.ts)
// ---------------------------------------------------------------------------
type Joint = { bone: THREE.Bone; rest: THREE.Quaternion };
type Toe = { name: DigitName; base: Joint; distal: Joint; tip: THREE.Object3D };

const MOUSE_FLEXION = {
  Inner: { shell: [0.66, 0.31], down: [0.66, 0.31], pad: [0.16, 0.08] },
  Middle: { shell: [0.220, 0.110], down: [0.254, 0.147], pad: [0.12, 0.04] },
  Outer: { shell: [0.240, 0.133], down: [0.262, 0.157], pad: [0.12, 0.04] },
} as const;

class DeskDigits {
  cradle = 0;
  readonly toes: Toe[];
  readonly gripMidpoint = new THREE.Vector3();
  readonly gripSpan = new THREE.Vector3();
  readonly clickTarget = new THREE.Vector3();
  active: Toe | null = null;
  private key = '';
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly rotation = new THREE.Quaternion();
  private readonly inverseHand = new THREE.Matrix4();
  private initialized = false;

  constructor(readonly hand: THREE.Bone, prefix: string) {
    const joint = (node: THREE.Object3D | undefined): Joint => {
      if (!(node as THREE.Bone)?.isBone) throw new Error('Naiwa digit rig incomplete');
      return { bone: node as THREE.Bone, rest: node!.quaternion.clone() };
    };
    this.toes = (['Inner', 'Middle', 'Outer'] as const).map((name) => {
      const base = joint(hand.getObjectByName(prefix + 'Digit' + name));
      const distal = joint(base.bone.getObjectByName(prefix + 'Digit' + name + 'Distal'));
      const tip = distal.bone.getObjectByName(prefix + 'Digit' + name + 'Tip');
      if (!tip) throw new Error('Missing Naiwa digit tip marker');
      return { name, base, distal, tip };
    });
    const pressed = (toe: Toe) => {
      const bend = (j: Joint, angle: number) =>
        j.rest.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle));
      return toe.tip.position
        .clone()
        .applyQuaternion(bend(toe.distal, 0.17))
        .add(toe.distal.bone.position)
        .applyQuaternion(bend(toe.base, 0.27))
        .add(toe.base.bone.position);
    };
    const middle = pressed(this.toes[1]);
    const outer = pressed(this.toes[2]);
    this.gripMidpoint.lerpVectors(middle, outer, 0.5);
    this.gripSpan.subVectors(middle, outer);
  }

  reset(): void {
    this.initialized = false;
    this.active = null;
    this.key = '';
    this.cradle = 0;
  }

  type(id: string, lateral: number, farRow: boolean, lift: number, release: number, dt: number): void {
    if (id !== this.key || !this.active) {
      this.key = id;
      const innerColumn = id.length === 1 && '56tyghbn'.includes(id);
      this.active = this.toes[innerColumn || (lateral < -0.095 && !farRow) ? 0 : lateral > 0.095 ? 2 : 1];
    }
    for (const toe of this.toes) {
      const striking = toe === this.active;
      const neighboring = Math.abs(this.toes.indexOf(toe) - this.toes.indexOf(this.active)) === 1;
      const base = striking
        ? 0.33 - 0.63 * lift - 0.48 * release
        : neighboring
          ? -0.13 - 0.12 * lift - 0.035 * release
          : -0.22 - 0.035 * lift;
      const distal = striking ? 0.16 - 0.32 * lift - 0.18 * release : neighboring ? -0.05 : -0.082;
      this.bend(toe, base, distal, dt);
    }
    this.initialized = true;
  }

  mouse(button: 'left' | 'right' | null, dt: number, onShell = true): void {
    this.key = '';
    this.active = button ? this.toes[button === 'left' ? 1 : 2] : null;
    for (const toe of this.toes) {
      const press = toe === this.active;
      const steady = toe.name === 'Inner';
      const flexion = MOUSE_FLEXION[toe.name];
      const [base, distal] = press ? flexion.down : onShell ? flexion.shell : flexion.pad;
      this.bend(toe, base, distal, dt, steady && onShell ? -0.61 : 0);
    }
    this.initialized = true;
  }

  relax(embrace: number, dt: number): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      const curl = embrace * (toe.name === 'Middle' ? 0.18 : 0.23);
      this.bend(toe, curl, 0.55 * curl, dt);
    }
    this.initialized = true;
  }

  restOnKey(dt: number): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      const curl = toe.name === 'Middle' ? 0.10 : 0.04;
      this.bend(toe, curl, 0.45 * curl, dt);
    }
    this.initialized = true;
  }

  /** Firm 3-toe curl gripping the cork fishing rod handle. */
  gripRod(dt: number): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      const isInner = toe.name === 'Inner';
      this.bend(toe, isInner ? 0.72 : 0.86, isInner ? 0.56 : 0.72, dt, isInner ? -0.44 : 0);
    }
    this.initialized = true;
  }

  /** Snug 3-toe pinch gripping & turning the revolving spinning-reel crank knob. */
  gripCrank(dt: number): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      const isInner = toe.name === 'Inner';
      this.bend(toe, isInner ? 0.64 : 0.76, isInner ? 0.52 : 0.62, dt, isInner ? -0.52 : 0);
    }
    this.initialized = true;
  }

  /** Cozy 3-toe pinch holding a bamboo knitting needle while crafting the Santa Hat. */
  gripNeedle(dt: number): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      const isInner = toe.name === 'Inner';
      this.bend(toe, isInner ? 0.56 : 0.68, isInner ? 0.44 : 0.54, dt, isInner ? -0.46 : 0);
    }
    this.initialized = true;
  }

  /** Soft cupped toes cradling a freshly caught 3D fish / prize. */
  cradleCatch(dt: number): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      this.bend(toe, 0.28, 0.18, dt, toe.name === 'Inner' ? -0.18 : 0);
    }
    this.initialized = true;
  }

  /** Snug 3-toe edge clutch for screen-edge peek ("扒拉边"), with playful pat release when typing! */
  gripEdge(dt: number, pat = 0): void {
    this.key = '';
    this.active = null;
    for (const toe of this.toes) {
      const isInner = toe.name === 'Inner';
      const base = (isInner ? 0.22 : 0.30) - pat * 0.26;
      const distal = (isInner ? 0.18 : 0.24) - pat * 0.20;
      this.bend(toe, base, distal, dt, isInner ? -0.18 : 0);
    }
    this.initialized = true;
  }

  private bend(toe: Toe, proximal: number, distal: number, dt: number, opposition = 0): void {
    const k = this.initialized ? -Math.expm1(-29 * dt) : 1;
    if (this.cradle > 0) {
      const lift = toe.name === 'Inner' ? -0.17 : toe.name === 'Middle' ? -0.14 : -0.095;
      proximal = THREE.MathUtils.lerp(proximal, lift, this.cradle);
      distal = THREE.MathUtils.lerp(distal, -0.025, this.cradle);
      opposition *= 1 - this.cradle;
    }
    this.rotation.setFromEuler(this.euler.set(proximal, opposition, 0)).premultiply(toe.base.rest);
    toe.base.bone.quaternion.slerp(this.rotation, k);
    this.rotation.setFromEuler(this.euler.set(distal, 0, 0)).premultiply(toe.distal.rest);
    toe.distal.bone.quaternion.slerp(this.rotation, k);
  }

  get keyPad(): Toe {
    return this.active ?? this.toes[1];
  }

  offset(out: THREE.Vector3, restWrist: THREE.Quaternion): THREE.Vector3 {
    const tip = this.keyPad.tip;
    tip.updateWorldMatrix(true, false);
    this.inverseHand.copy(this.hand.matrixWorld).invert();
    return out.setFromMatrixPosition(tip.matrixWorld).applyMatrix4(this.inverseHand).applyQuaternion(restWrist);
  }
}

class MouseDigitSupport {
  readonly pitch = -0.309;
  private readonly center = new THREE.Vector3();
  private readonly span = new THREE.Vector3();
  private readonly pitchedSpan = new THREE.Vector3();
  private readonly across = new THREE.Vector3(1, 0, 0);
  private readonly leftTouch = new THREE.Vector3();
  private readonly rightTouch = new THREE.Vector3();
  private readonly upScreen = new THREE.Vector3(0, 0, 1);
  constructor(private left: THREE.Mesh, private right: THREE.Mesh) {}

  get visible(): boolean {
    return this.left.parent?.visible ?? false;
  }

  private surface(mesh: THREE.Mesh, point: THREE.Vector3): void {
    mesh.worldToLocal(point);
    const pos = mesh.geometry.getAttribute('position');
    const indices = mesh.geometry.index!;
    for (let i = 0; i < indices.count; i += 3) {
      const a = indices.getX(i);
      const b = indices.getX(i + 1);
      const c = indices.getX(i + 2);
      const x = pos.getX(a);
      const z = pos.getZ(a);
      const bx = pos.getX(b) - x;
      const bz = pos.getZ(b) - z;
      const cx = pos.getX(c) - x;
      const cz = pos.getZ(c) - z;
      const det = bx * cz - bz * cx;
      if (Math.abs(det) < 1e-10) continue;
      const px = point.x - x;
      const pz = point.z - z;
      const u = (px * cz - pz * cx) / det;
      const v = (bx * pz - bz * px) / det;
      if (u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) {
        point.y = (1 - u - v) * pos.getY(a) + u * pos.getY(b) + v * pos.getY(c);
        mesh.localToWorld(point);
        return;
      }
    }
    let best = 0;
    let distance = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const d = (pos.getX(i) - point.x) ** 2 + (pos.getZ(i) - point.z) ** 2;
      if (d < distance) {
        best = i;
        distance = d;
      }
    }
    mesh.localToWorld(point.fromBufferAttribute(pos, best));
  }

  place(digits: DeskDigits, scale: number, button: 'left' | 'right' | null, target: THREE.Vector3): number {
    this.left.localToWorld(this.center.set(0, 0, 0.11));
    this.pitchedSpan.copy(digits.gripSpan).applyAxisAngle(this.across, this.pitch);
    const natural = Math.atan2(this.pitchedSpan.y, this.pitchedSpan.x);
    let roll = -natural;
    for (let iter = 0; iter < 2; iter++) {
      this.span.copy(this.pitchedSpan).multiplyScalar(scale).applyAxisAngle(this.upScreen, roll);
      this.leftTouch.copy(this.center).addScaledVector(this.span, 0.5);
      this.rightTouch.copy(this.center).addScaledVector(this.span, -0.5);
      this.surface(this.left, this.leftTouch);
      this.surface(this.right, this.rightTouch);
      roll = Math.atan2(this.leftTouch.y - this.rightTouch.y, this.leftTouch.x - this.rightTouch.x) - natural;
    }
    this.leftTouch.y -= 0.0018 * scale;
    this.rightTouch.y -= 0.0018 * scale;
    target.lerpVectors(this.leftTouch, this.rightTouch, 0.5);
    if (button) digits.clickTarget.copy(button === 'left' ? this.leftTouch : this.rightTouch);
    return roll;
  }
}

// ---------------------------------------------------------------------------
// DeskArm IK + Crossing-Desk Arc + Flank Clearance + Reach Morph (5189 deskArms.ts 22:24)
// ---------------------------------------------------------------------------
interface Contact {
  node: THREE.Object3D;
  offset: THREE.Vector3;
  rest: THREE.Vector3;
}

function restPosition(obj: THREE.Object3D, host: THREE.Object3D): THREE.Vector3 {
  return host.worldToLocal(obj.getWorldPosition(new THREE.Vector3()));
}

class DeskArm {
  readonly digits: DeskDigits | null;
  readonly contacts: Record<'palm' | 'finger', Contact>;
  readonly restWristOrientation: THREE.Quaternion;
  readonly spring = new Spring3D(new THREE.Vector3(), 6.5, 1.0);
  readonly target = new THREE.Vector3();
  readonly solver = new TwoBoneIKSolver();
  private initialized = false;
  private palmWeight = 0;
  private readonly restWrist: THREE.Vector3;
  private readonly posedWrist = new THREE.Vector3();
  private readonly palmRotation = new THREE.Quaternion();
  private readonly palmAngles = new Spring3D(new THREE.Vector3(), 4.0, 1);
  private readonly angleGoal = new THREE.Vector3();
  private lift = 0;
  private readonly handDelta = new THREE.Quaternion();
  private readonly forearmRotation = new THREE.Quaternion();
  private gripping = false;
  private wasOnKeyboard = false;
  private crossingDesk = false;
  private readonly transferStart = new THREE.Vector3();
  private transferForward = 0;
  private readonly gripPosition = new THREE.Vector3();
  private readonly wrist = new THREE.Vector3();
  private readonly elbow = new THREE.Vector3();
  private readonly shoulder = new THREE.Vector3();
  private readonly pole = new THREE.Vector3();
  private readonly outward = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly toeOffset = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly orientation = new THREE.Quaternion();
  private readonly parentQ = new THREE.Quaternion();
  private readonly delta = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly bellyMesh: THREE.Mesh;
  private readonly bellyVertex: number;
  private readonly bellyPosition = new THREE.Vector3();
  private readonly cradleVertices: number[];
  private readonly cradlePad = new THREE.Vector3();
  private readonly padInHand = new THREE.Vector3();
  private readonly restPalmInverse = new THREE.Quaternion();
  private readonly cradleOrientation = new THREE.Quaternion();
  private readonly basis = new THREE.Matrix4();
  private readonly surfaceAlong = new THREE.Vector3();
  private readonly surfaceUp = new THREE.Vector3();
  private readonly surfaceNormal = new THREE.Vector3();
  private readonly peekPoleWorld = new THREE.Vector3();
  private keyboardWeight = 0;
  private flankClearance = 0;
  private readonly reachShapes: { weights: number[]; index: number }[] = [];

  constructor(
    readonly rig: GlbHumanoidRig,
    readonly chain: ArmChainRig,
    readonly host: THREE.Object3D,
    readonly side: Side,
  ) {
    host.updateWorldMatrix(true, true);
    const prefix = chain.side;
    this.digits = chain.hand.getObjectByName(prefix + 'DigitInner') ? new DeskDigits(chain.hand, prefix) : null;
    const wrist = restPosition(chain.hand, host);
    this.restWrist = wrist;
    const contact = (name: string): Contact => {
      const node = rig.scene.getObjectByName(prefix + name);
      if (!node) throw new Error('Missing palm contact node ' + prefix + name);
      const rest = restPosition(node, host);
      return { node, rest, offset: rest.clone().sub(wrist) };
    };
    this.contacts = { palm: contact('PalmContact'), finger: contact('KeyContact') };
    this.restWristOrientation = host
      .getWorldQuaternion(new THREE.Quaternion())
      .invert()
      .multiply(chain.hand.getWorldQuaternion(new THREE.Quaternion()));

    const p = new THREE.Vector3();
    const intoHost = host.matrixWorld.clone().invert();
    const matrix = new THREE.Matrix4();
    let closest: THREE.Mesh | undefined;
    let vertex = -1;
    let best = Infinity;
    rig.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || !mesh.geometry.attributes.position) return;
      const shape = mesh.morphTargetDictionary?.[side < 0 ? 'RightArmKeyboardReach' : 'LeftArmKeyboardReach'];
      if (shape !== undefined && mesh.morphTargetInfluences) {
        this.reachShapes.push({ weights: mesh.morphTargetInfluences, index: shape });
      }
      matrix.multiplyMatrices(intoHost, mesh.matrixWorld);
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        p.fromBufferAttribute(mesh.geometry.attributes.position, i).applyMatrix4(matrix);
        if (p.z < 0.12 || p.y < 1.0 || p.y > 1.24 || Math.abs(p.x) > 0.42) continue;
        const d = (p.x - side * 0.28) ** 2 + (p.y - 1.14) ** 2 + 0.06 * (p.z - 0.48) ** 2;
        if (d < best) {
          best = d;
          closest = mesh;
          vertex = i;
        }
      }
    });
    if (!closest) throw new Error('Missing belly contact surface');
    this.bellyMesh = closest;
    this.bellyVertex = vertex;

    // Exact 5189 tangential belly cradle frame & heel pad calibration
    const knuckles = (['Inner', 'Middle', 'Outer'] as const).map((name) =>
      restPosition(chain.hand.getObjectByName(prefix + 'Digit' + name)!, host),
    );
    const across = knuckles[0].clone().sub(knuckles[2]).multiplyScalar(-side).normalize();
    const center = knuckles[0].clone().add(knuckles[1]).add(knuckles[2]).multiplyScalar(1 / 3);
    const along = center.clone().sub(wrist);
    along.addScaledVector(across, -along.dot(across)).normalize();
    const back = along.clone().cross(across).normalize();
    this.restPalmInverse.setFromRotationMatrix(this.basis.makeBasis(across, back, along)).invert();
    const heel = wrist.clone().lerp(center, 0.73);
    let padScore = Infinity;
    const handIndex = (closest as THREE.SkinnedMesh).skeleton.bones.indexOf(chain.hand);
    const at = closest.geometry.attributes;
    matrix.multiplyMatrices(intoHost, closest.matrixWorld);
    const contactX = side * (side < 0 ? 0.252 : 0.258);
    const contactY = side < 0 ? 1.145 : 1.128;
    const sample = [
      [contactX, contactY],
      [contactX + 0.047, contactY],
      [contactX - 0.047, contactY],
      [contactX, contactY + 0.047],
      [contactX, contactY - 0.047],
    ];
    const scores = sample.map(() => Infinity);
    this.cradleVertices = sample.map(() => vertex);
    const rel = new THREE.Vector3();
    for (let i = 0; i < at.position.count; i++) {
      p.fromBufferAttribute(at.position, i).applyMatrix4(matrix);
      if (p.distanceToSquared(heel) < 0.011 && at.skinIndex && at.skinWeight) {
        let handWeight = 0;
        for (let k = 0; k < 4; k++) {
          if (at.skinIndex.getComponent(i, k) === handIndex) {
            handWeight += at.skinWeight.getComponent(i, k);
          }
        }
        if (handWeight > 0.55) {
          rel.subVectors(p, heel);
          const cost = rel.dot(across) ** 2 + rel.dot(along) ** 2 + (rel.dot(back) + 0.08) ** 2;
          if (cost < padScore) {
            padScore = cost;
            this.cradlePad.subVectors(p, wrist);
          }
        }
      }
      if (p.z < 0.22 || p.y < 1.03 || p.y > 1.24 || Math.abs(p.x) > 0.36) continue;
      for (let k = 0; k < sample.length; k++) {
        const [x, y] = sample[k];
        const cost = (p.x - x) ** 2 + (p.y - y) ** 2 + 0.012 * (p.z - 0.48) ** 2;
        if (cost < scores[k]) {
          scores[k] = cost;
          this.cradleVertices[k] = i;
        }
      }
    }
    this.padInHand.copy(this.cradlePad).applyQuaternion(this.restWristOrientation.clone().invert());
  }

  restart(): void {
    this.initialized = false;
    this.crossingDesk = false;
    this.transferForward = 0;
    this.digits?.reset();
  }

  isSettling(): boolean {
    return this.crossingDesk || this.spring.v.lengthSq() > 0.0025 || this.lift > 0.02;
  }

  fingerPoint(out: THREE.Vector3): THREE.Vector3 {
    return (this.digits?.keyPad?.tip ?? this.contacts.finger.node).getWorldPosition(out);
  }

  bellySurface(out: THREE.Vector3): THREE.Vector3 {
    this.bellyMesh.getVertexPosition(this.bellyVertex, this.bellyPosition);
    return out.copy(this.bellyMesh.localToWorld(this.bellyPosition));
  }

  cradleSurface(out: THREE.Vector3): void {
    const point = (slot: number, v: THREE.Vector3) => {
      this.bellyMesh.getVertexPosition(this.cradleVertices[slot], v);
      return this.bellyMesh.localToWorld(v);
    };
    point(0, out);
    point(1, this.surfaceAlong).sub(point(2, this.offset)).normalize();
    point(3, this.surfaceUp).sub(point(4, this.offset)).normalize();
    this.surfaceNormal.crossVectors(this.surfaceAlong, this.surfaceUp).normalize();
    if (this.surfaceNormal.z < 0) this.surfaceNormal.negate();
    this.surfaceAlong.multiplyScalar(-this.side).addScaledVector(this.surfaceUp, 0.10);
    this.surfaceAlong.addScaledVector(this.surfaceNormal, -this.surfaceAlong.dot(this.surfaceNormal)).normalize();
    this.offset.crossVectors(this.surfaceNormal, this.surfaceAlong).normalize();
    this.cradleOrientation
      .setFromRotationMatrix(this.basis.makeBasis(this.offset, this.surfaceNormal, this.surfaceAlong))
      .multiply(this.restPalmInverse);
    this.host.getWorldQuaternion(this.parentQ);
    this.cradleOrientation.premultiply(this.parentQ.invert());
    this.host.getWorldScale(this.scale);
    out.addScaledVector(this.surfaceNormal, 0.006 * this.scale.x);
  }

  pose(
    goal: THREE.Vector3,
    touch: Touch,
    pitch: number,
    yaw: number,
    roll: number,
    laugh: number,
    dt: number,
    departure = 0,
    onKeyboard = touch === 'finger',
    fastTrack = false,
    cradle = 0,
    peekAmt = 0,
  ): void {
    const { chain, host } = this;
    const snapTrack = fastTrack || peekAmt > 0.02;
    this.target.copy(touch === 'grip' && this.digits?.active && cradle === 0 ? this.digits.clickTarget : goal);
    host.getWorldScale(this.scale);
    const firstFrame = !this.initialized;
    const response = -Math.expm1(-17 * dt);
    this.keyboardWeight = firstFrame
      ? Number(onKeyboard)
      : THREE.MathUtils.damp(this.keyboardWeight, Number(onKeyboard), 17, dt);
    this.angleGoal.set(pitch, yaw, roll);
    if (firstFrame) {
      this.palmAngles.x.copy(this.angleGoal);
      this.palmAngles.v.set(0, 0, 0);
      this.lift = 0;
    } else {
      this.palmAngles.step(this.angleGoal, dt);
    }
    const angles = this.palmAngles.x;
    this.palmRotation.setFromEuler(this.euler.set(angles.x, angles.y, angles.z, 'ZXY'));
    if (cradle > 0) this.palmRotation.slerp(this.cradleOrientation, cradle);
    const palm = touch === 'palm' ? 1 : 0;
    this.palmWeight = firstFrame ? palm : THREE.MathUtils.lerp(this.palmWeight, palm, response);
    host.getWorldQuaternion(this.orientation);
    this.orientation.multiply(this.palmRotation);
    const fingerOffset =
      touch === 'grip' && this.digits
        ? this.toeOffset.copy(this.digits.gripMidpoint).applyQuaternion(this.restWristOrientation)
        : this.digits && (this.digits.active || touch === 'finger')
          ? this.digits.offset(this.toeOffset, this.restWristOrientation)
          : this.contacts.finger.offset;
    this.offset
      .lerpVectors(fingerOffset, this.contacts.palm.offset, this.palmWeight)
      .lerp(this.cradlePad, cradle)
      .multiply(this.scale)
      .applyQuaternion(this.orientation);
    this.wrist.copy(goal).sub(this.offset);

    if (firstFrame || laugh > 0.05 || peekAmt > 0.02) {
      this.crossingDesk = false;
      this.transferForward = 0;
    } else if (this.side < 0 && this.wasOnKeyboard !== onKeyboard) {
      // Continue from visible wrist if user changes direction mid-reach
      this.spring.x.z += this.transferForward;
      this.transferForward = 0;
      this.transferStart.copy(this.spring.x);
      this.crossingDesk = true;
    }
    this.wasOnKeyboard = onKeyboard;

    const grip = touch === 'grip' && laugh < 0.001 && peekAmt < 0.02;
    if (grip && this.gripping && !firstFrame) {
      this.spring.x.add(this.offset.subVectors(goal, this.gripPosition));
    }
    this.gripping = grip && (firstFrame || this.spring.x.distanceToSquared(this.wrist) < 0.018 ** 2);
    this.gripPosition.copy(goal);

    if (firstFrame) {
      this.spring.x.copy(this.wrist);
      this.spring.v.set(0, 0, 0);
      this.initialized = true;
    } else if (snapTrack) {
      // Snappy direct-tracking spring for fishing rod/reel grip & screen-edge peek cling (zero lag!)
      this.spring.hz = peekAmt > 0.02 ? 14.0 : 16.0;
      this.posedWrist.copy(this.spring.x);
      this.spring.step(this.wrist, dt);
      const movement = this.offset.subVectors(this.spring.x, this.posedWrist);
      const stride = Math.max(0.0001, 5.2 * this.scale.x * dt);
      if (movement.lengthSq() > stride * stride) {
        movement.setLength(stride);
        this.spring.x.copy(this.posedWrist).add(movement);
        this.spring.v.copy(movement).multiplyScalar(1 / dt);
      }
    } else {
      const distance = this.spring.x.distanceTo(this.wrist) / Math.max(0.05, this.scale.x);
      this.spring.hz = THREE.MathUtils.lerp(8.5, 3.0, THREE.MathUtils.smoothstep(distance, 0.035, 0.44));
      this.posedWrist.copy(this.spring.x);
      this.spring.step(this.wrist, dt);
      const movement = this.offset.subVectors(this.spring.x, this.posedWrist);
      const stride = Math.max(0.0001, (this.crossingDesk ? 1.55 : 2.55) * this.scale.x * dt);
      if (movement.lengthSq() > stride * stride) {
        movement.setLength(stride);
        this.spring.x.copy(this.posedWrist).add(movement);
        this.spring.v.copy(movement).multiplyScalar(1 / dt);
      }
    }

    this.posedWrist.copy(this.spring.x);
    if (this.crossingDesk) {
      // Shallow forward arc keeps the crossing wrist clear of the elbow & white belly
      const remaining = this.spring.x.distanceTo(this.wrist);
      const travelled = this.spring.x.distanceTo(this.transferStart);
      const t = travelled / Math.max(0.0001, travelled + remaining);
      this.transferForward = 0.065 * this.scale.z * Math.sin(Math.PI * t) ** 2;
      if (remaining < 0.002 * this.scale.x) {
        this.crossingDesk = false;
        this.transferForward = 0;
      }
    }

    if (snapTrack) {
      // Zero world-Y keyboard-hop lift during fishing or sideways screen-edge peek!
      this.lift = 0;
    } else {
      const speed = Math.hypot(this.spring.v.x, this.spring.v.z);
      const arc = THREE.MathUtils.smoothstep(speed, 0.06, 2.65);
      this.lift = THREE.MathUtils.damp(this.lift, arc, arc > this.lift ? 22 : 37, dt);
      this.posedWrist.y += this.lift * 0.052 * (1 - laugh);
      if (touch === 'finger' && this.digits?.active && laugh < 0.001) {
        const lateral = Math.hypot(this.posedWrist.x - this.wrist.x, this.posedWrist.z - this.wrist.z);
        const support = 1 - THREE.MathUtils.smoothstep(lateral, 0.105, 0.17);
        this.posedWrist.y += support * Math.max(0, this.wrist.y - this.posedWrist.y);
      }
      this.posedWrist.y += departure;
      this.posedWrist.z += this.lift * 0.029 * (1 - laugh) + this.transferForward;
    }

    host.worldToLocal(this.wrist.copy(this.posedWrist));
    const inward = this.side * (this.restWrist.x - this.wrist.x);
    const reachAmount =
      THREE.MathUtils.smoothstep(inward, 0.045, 0.25) * this.keyboardWeight * (1 - laugh) * (1 - peekAmt);
    for (const shape of this.reachShapes) shape.weights[shape.index] = reachAmount;
    const behindBellyFront = 1 - THREE.MathUtils.smoothstep(this.wrist.z, 0.57, 0.69);
    const max = (chain.upperLen + chain.lowerLen) * this.scale.y;

    if (chain.shoulder?.parent) {
      const clavicle = chain.shoulder;
      const rest = this.rig.restPoses.get(clavicle)!;
      clavicle.position.copy(rest.restPos);
      clavicle.quaternion.copy(rest.restQuat);
      clavicle.updateWorldMatrix(true, true);
      chain.upperArm.getWorldPosition(this.shoulder);
      const dir = this.offset.subVectors(this.posedWrist, this.shoulder);
      const deskAssist = fastTrack ? 1 : 1 - cradle * this.keyboardWeight;
      const maxTravel = fastTrack ? 0.22 : mix(0.17, 0.08, peekAmt);
      const travel = deskAssist * Math.min(maxTravel, Math.max(0, dir.length() / max - 0.87));
      if (travel > 0) {
        clavicle.parent!.getWorldQuaternion(this.parentQ);
        const intoLocal = this.parentQ.invert();
        this.delta.setFromAxisAngle(this.elbow.set(0, 1, 0), -this.side * travel * 3.15);
        this.delta.premultiply(intoLocal).multiply(this.parentQ.invert());
        clavicle.quaternion.premultiply(this.delta);
        dir.normalize().multiplyScalar(travel * 0.44);
        clavicle.position.add(dir.applyQuaternion(this.parentQ.invert()));
        clavicle.updateWorldMatrix(true, true);
        chain.upperArm.getWorldPosition(this.shoulder);
        dir.subVectors(this.posedWrist, this.shoulder);
        const maxRemain = fastTrack ? 0.22 : mix(0.185, 0.06, peekAmt);
        const remaining = deskAssist * Math.min(maxRemain, dir.length() - max * 0.974);
        if (remaining > 0) {
          clavicle.getWorldPosition(this.elbow).addScaledVector(dir.normalize(), remaining);
          clavicle.position.copy(clavicle.parent!.worldToLocal(this.elbow));
          clavicle.updateWorldMatrix(true, true);
        }
      }
      // Shoulder blade follows arm around curved flank when reaching inner columns
      const clearanceGoal =
        THREE.MathUtils.smoothstep(inward, 0.065, 0.20) * this.keyboardWeight * (1 - laugh) * (1 - peekAmt);
      this.flankClearance =
        firstFrame || clearanceGoal >= this.flankClearance
          ? clearanceGoal
          : THREE.MathUtils.damp(this.flankClearance, clearanceGoal, 9, dt);
      const seatedPalm = this.side > 0 ? this.keyboardWeight * (1 - laugh) * (1 - peekAmt) : 0;
      this.offset
        .set(
          this.side * 0.036 * this.flankClearance + 0.008 * seatedPalm,
          0,
          0.028 * this.flankClearance + 0.006 * seatedPalm,
        )
        .multiply(this.scale);
      this.offset.x += this.side * 0.010 * cradle * this.scale.x;
      this.offset.z += 0.130 * cradle * this.scale.z;
      clavicle.getWorldPosition(this.elbow).add(this.offset);
      clavicle.position.copy(clavicle.parent!.worldToLocal(this.elbow));
      clavicle.updateWorldMatrix(true, true);
    }

    chain.upperArm.getWorldPosition(this.shoulder);
    this.wrist.subVectors(this.posedWrist, this.shoulder).clampLength(0, max * 0.98).add(this.shoulder);
    const reachAxis = this.offset.subVectors(this.wrist, this.shoulder).normalize();
    this.outward.set(reachAxis.z, 0, -reachAxis.x);
    if (this.outward.lengthSq() < 1e-8) this.outward.set(1, 0, 0);
    this.outward.normalize();
    this.pole.crossVectors(this.outward, reachAxis).normalize();

    const across = THREE.MathUtils.smoothstep(inward, 0.05, 0.31);
    const nearCenter = THREE.MathUtils.smoothstep(inward, 0.16, 0.32) * behindBellyFront;
    const restSwivel = this.side < 0 ? 56 : 55;
    const inboardKey = THREE.MathUtils.smoothstep(inward, 0.055, 0.18) * this.keyboardWeight;
    const reachSwivel = Math.max(83, 36 + 20 * across + 33 * nearCenter);
    const deskSwivel = THREE.MathUtils.lerp(restSwivel, reachSwivel, inboardKey);
    const swivel = THREE.MathUtils.degToRad(
      THREE.MathUtils.lerp(THREE.MathUtils.lerp(deskSwivel, 48 + 20 * across, laugh), 44, cradle),
    );
    this.pole
      .multiplyScalar(Math.cos(swivel))
      .addScaledVector(this.outward, this.side * Math.sin(swivel))
      .add(this.shoulder);

    // During sideways screen-edge peek, orient BOTH elbow poles in character-local space so
    // both upper & lower elbows tuck symmetrically back behind the screen border (zero awkward upward twist!).
    if (peekAmt > 0.001) {
      host.getWorldQuaternion(this.parentQ);
      this.peekPoleWorld
        .set(this.side * 0.62, -0.78, -0.26)
        .normalize()
        .applyQuaternion(this.parentQ)
        .add(this.shoulder);
      this.pole.lerp(this.peekPoleWorld, peekAmt);
    }
    this.solver.solve(this.rig, chain, this.wrist, this.pole, 1.12);
    this.orientation.multiply(this.restWristOrientation);

    chain.lowerArm.getWorldQuaternion(this.forearmRotation);
    const restHand = this.rig.restPoses.get(chain.hand)!.restQuat;
    this.handDelta.copy(this.forearmRotation).multiply(restHand).invert().premultiply(this.orientation);
    chain.hand.getWorldPosition(this.wrist);
    chain.lowerArm.getWorldPosition(this.elbow);
    const axis = this.offset.subVectors(this.wrist, this.elbow).normalize();
    const d = this.handDelta;
    const half = Math.atan2(axis.x * d.x + axis.y * d.y + axis.z * d.z, d.w);
    const twist = THREE.MathUtils.euclideanModulo(2 * half + Math.PI, 2 * Math.PI) - Math.PI;
    this.delta.setFromAxisAngle(axis, clamp(twist * 0.54, -0.52, 0.52));
    chain.lowerArm.parent!.getWorldQuaternion(this.parentQ);
    chain.lowerArm.quaternion.copy(this.parentQ.invert()).multiply(this.delta).multiply(this.forearmRotation);
    chain.lowerArm.updateMatrixWorld(true);
    chain.hand.parent!.getWorldQuaternion(this.parentQ);
    chain.hand.quaternion.copy(this.parentQ.invert()).multiply(this.orientation);
    chain.hand.updateMatrixWorld(true);
  }
}

// ---------------------------------------------------------------------------
// Paired Eye Projection + Shader Face & Laughing Teeth Driver (5189 naiwaFace.ts 21:39)
// ---------------------------------------------------------------------------
const SUPPORT_DIRS = Array.from({ length: 16 }, (_, i) => {
  const a = (i * Math.PI) / 8;
  return new THREE.Vector2(Math.cos(a), Math.sin(a));
});

class EyeOutline {
  readonly support = new Float64Array(SUPPORT_DIRS.length);
  constructor(private readonly points: number[][]) {}
  project(view: THREE.Matrix4): void {
    this.support.fill(-Infinity);
    const m = view.elements;
    for (const [x, y, z] of this.points) {
      const depth = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
      const sx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / depth;
      const sy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / depth;
      for (let i = 0; i < SUPPORT_DIRS.length; i++) {
        const n = SUPPORT_DIRS[i];
        this.support[i] = Math.max(this.support[i], sx * n.x + sy * n.y);
      }
    }
  }
}

class PairedEyeProjection {
  readonly view = new THREE.Matrix4();
  readonly inverse = new THREE.Matrix4();
  readonly shift = [new THREE.Vector2(), new THREE.Vector2()];
  private readonly eyes: Array<{ iris: EyeOutline; pupil: EyeOutline }>;
  private readonly previous = new THREE.Matrix4();
  private readonly previousGaze = new THREE.Vector3(Infinity, Infinity, Infinity);
  private previousFocus = -1;
  private readonly centerX = [0, 0];
  private readonly screen = new THREE.Vector3();

  constructor(shell: EyeShellEntry[]) {
    this.eyes = shell.map((e) => ({ iris: new EyeOutline(e.iris), pupil: new EyeOutline(e.pupil) }));
  }

  update(
    camera: THREE.Camera,
    mesh: THREE.SkinnedMesh,
    headIndex: number,
    gaze: THREE.Vector2,
    depthGaze: number,
    focus: number,
  ): void {
    if (this.eyes.length < 2) return;
    const skeleton = mesh.skeleton;
    this.view
      .copy(camera.matrixWorldInverse)
      .multiply(mesh.matrixWorld)
      .multiply(mesh.bindMatrixInverse)
      .multiply(skeleton.bones[headIndex].matrixWorld)
      .multiply(skeleton.boneInverses[headIndex])
      .multiply(mesh.bindMatrix);
    if (
      this.view.equals(this.previous) &&
      this.previousGaze.x === gaze.x &&
      this.previousGaze.y === gaze.y &&
      this.previousGaze.z === depthGaze &&
      focus === this.previousFocus
    ) {
      return;
    }
    this.previous.copy(this.view);
    this.previousFocus = focus;
    this.previousGaze.set(gaze.x, gaze.y, depthGaze);
    this.inverse.copy(this.view).invert();
    const magnitude = Math.min(1, this.previousGaze.length());
    if (magnitude < 1e-4) {
      this.shift[0].set(0, 0);
      this.shift[1].set(0, 0);
      return;
    }
    this.screen.set(gaze.x, gaze.y, depthGaze).transformDirection(this.view);
    const length = Math.hypot(this.screen.x, this.screen.y);
    if (length < 1e-4) {
      this.shift[0].set(0, 0);
      this.shift[1].set(0, 0);
      return;
    }
    const dirX = this.screen.x / length;
    const dirY = this.screen.y / length;
    let limit = Infinity;
    for (let index = 0; index < this.eyes.length; index++) {
      const eye = this.eyes[index];
      eye.iris.project(this.view);
      eye.pupil.project(this.view);
      this.centerX[index] = 0.5 * (eye.pupil.support[0] - eye.pupil.support[8]);
      const eyeWidth = 0.5 * (eye.iris.support[0] + eye.iris.support[8]);
      const edgeGap = 0.08 * eyeWidth;
      for (let i = 0; i < SUPPORT_DIRS.length; i++) {
        const n = SUPPORT_DIRS[i];
        const projection = dirX * n.x + dirY * n.y;
        if (projection <= 1e-5) continue;
        const margin = Math.max(0, eye.iris.support[i] - eye.pupil.support[i] - edgeGap);
        limit = Math.min(limit, margin / projection);
      }
    }
    const radius = Math.min(limit, 0.0155) * magnitude;
    const moveX = dirX * radius;
    const moveY = dirY * radius;
    const side = focus * Math.min(1, Math.abs(gaze.x) / 0.25);
    const center = 0.5 * (this.centerX[0] + this.centerX[1]);
    const horizontalLimit = (index: number, sign: number) => {
      const eye = this.eyes[index];
      const gap = 0.04 * (eye.iris.support[0] + eye.iris.support[8]);
      let available = Infinity;
      for (let i = 0; i < SUPPORT_DIRS.length; i++) {
        const n = SUPPORT_DIRS[i];
        const projection = sign * n.x;
        if (projection <= 1e-5) continue;
        const margin = Math.max(0, eye.iris.support[i] - eye.pupil.support[i] - gap - moveY * n.y);
        available = Math.min(available, margin / projection);
      }
      return available;
    };
    const rightSide = this.centerX[1] >= this.centerX[0] ? 1 : 0;
    const leadIndex = moveX >= 0 ? rightSide : 1 - rightSide;
    const leadBias = THREE.MathUtils.clamp((this.centerX[leadIndex] - center) * 0.28, -0.008, 0.008);
    const travel = moveX + side * leadBias;
    const clampedTravel =
      Math.sign(travel) * Math.min(Math.abs(travel), horizontalLimit(leadIndex, Math.sign(travel) || 1));
    for (let index = 0; index < this.eyes.length; index++) {
      let x = moveX;
      if (index === leadIndex) {
        x = clampedTravel;
      } else {
        const trailX = clampedTravel - side * 2 * leadBias;
        x = Math.sign(trailX) * Math.min(Math.abs(trailX), horizontalLimit(index, Math.sign(trailX) || 1));
      }
      this.shift[index].set(x, moveY);
    }
  }
}

const EYE_FRAME = `
vec3 eyeCenter = vNaiwaBind.x < 0.0 ? vec3(-.135812,1.842963,.158996) : vec3(.129390,1.846195,.160626);
vec3 eyeRight = vNaiwaBind.x < 0.0 ? vec3(.720280,0.,.693683) : vec3(.780166,0.,-.625573);
vec3 eyeUp = vNaiwaBind.x < 0.0 ? vec3(.059615,.996300,-.061901) : vec3(-.055759,.996020,-.069539);
vec3 eyeOffset = vNaiwaBind - eyeCenter;
`;

const LID_VERTEX =
  EYE_FRAME +
  `
vec3 lidShift = vec3(0.);
if (dot(eyeOffset,eyeOffset)<.0081 && naiwaEyeNormalsReady>.5) {
  vec2 eye = vec2(dot(eyeOffset,eyeRight),-dot(eyeOffset,eyeUp))/.165 + .5;
  vec4 dome = texture2D(naiwaEyeNormals,vec2((eye.x+step(0.,vNaiwaBind.x))*.5,eye.y));
  objectNormal = normalize(mix(objectNormal,normalize(dome.rgb*2.-1.),.84*dome.a));
}
if (dot(eyeOffset,eyeOffset)<.009 && naiwaBlink>.001) {
  vec3 forward = cross(eyeRight,eyeUp);
  vec2 q = vec2(dot(eyeOffset,eyeRight),-dot(eyeOffset,eyeUp)) / .165;
  bool leftSide = vNaiwaBind.x < 0.;
  vec3 linear = leftSide ? vec3(.000623,-.010824,.033592) : vec3(.002113,.002005,.036049);
  vec3 quad = leftSide ? vec3(-.105562,.027898,-.058585) : vec3(-.101866,-.025516,-.055634);
  float depth = dot(linear,vec3(1.,q)) + dot(quad,vec3(q.x*q.x,q.x*q.y,q.y*q.y));
  float radius = length(q-vec2(0.,-.064));
  float influence = mix(1.-smoothstep(.31,.45,radius),1.-smoothstep(.37,.54,radius),naiwaSmileEye)
                  * smoothstep(.10,.96,naiwaBlink);
  float slopeX = linear.y + 2.*quad.x*q.x + quad.y*q.y;
  float slopeY = linear.z + quad.y*q.x + 2.*quad.z*q.y;
  vec3 skinNormal = normalize(forward - (slopeX*eyeRight - slopeY*eyeUp)/.165);
  objectNormal = normalize(mix(objectNormal,skinNormal,mix(.91,1.,naiwaSmileEye)*influence));
  float shift = clamp(depth - dot(eyeOffset,forward),mix(-.027,-.032,naiwaSmileEye),mix(.005,.006,naiwaSmileEye));
  lidShift = forward * shift * mix(.83,.98,naiwaSmileEye)*influence;
}
`;

const EYE_FRAGMENT =
  EYE_FRAME +
  `
if (dot(eyeOffset, eyeOffset) < .0081 && naiwaEyeReady > .5) {
  vec2 eye = vec2(dot(eyeOffset, eyeRight), -dot(eyeOffset, eyeUp)) / .165 + .5;
  float side = step(0., vNaiwaBind.x);
  vec2 atlas = vec2((eye.x + side) * .5, eye.y);
  vec4 original = texture2D(naiwaEye, atlas);
  vec2 irisCenter = vNaiwaBind.x < 0. ? vec2(.508,.434) : vec2(.500,.453);
  vec2 travel = mix(naiwaLeftShift,naiwaRightShift,side);
  vec3 viewPoint = (naiwaEyeView*vec4(vNaiwaBind,1.)).xyz;
  vec3 planeShift = vec3(travel*(-viewPoint.z),0.);
  vec3 sourcePoint = eyeOffset - mat3(naiwaEyeInverse)*planeShift;
  vec3 ray = normalize(mat3(naiwaEyeInverse)*(viewPoint-planeShift));
  vec3 front = cross(eyeRight,eyeUp);
  vec3 stepDir = vec3(dot(ray,eyeRight),-dot(ray,eyeUp),dot(ray,front));
  vec3 chart = vec3(dot(sourcePoint,eyeRight),-dot(sourcePoint,eyeUp),dot(sourcePoint,front));
  for (int iteration=0; iteration<4; ++iteration) {
    vec2 addr = clamp(chart.xy/.165+.5,.002,.998);
    vec3 surface = texture2D(naiwaEyeDepth,vec2((addr.x+side)*.5,addr.y)).rgb;
    float residual = chart.z-(surface.r*.16-.08);
    float slope = stepDir.z-dot(stepDir.xy,(surface.gb-.5)*4.);
    chart -= stepDir*clamp(residual/min(slope,-.10),-.035,.035);
  }
  vec2 shifted = clamp(chart.xy/.165+.5,vec2(.002),vec2(.998));
  vec2 movingUv = vec2((shifted.x+side)*.5,shifted.y);
  vec3 fixedBed = texture2D(naiwaIrisBed,vec2(atlas.x,.5*atlas.y)).rgb;
  float oldInk = texture2D(naiwaIrisBed,vec2(atlas.x,.5+.5*atlas.y)).a;
  fixedBed = mix(original.rgb,fixedBed,smoothstep(0.,.065,oldInk));
  vec4 ink = texture2D(naiwaIrisBed,vec2(movingUv.x,.5+.5*movingUv.y));
  float moving = smoothstep(0.,.002,length(planeShift))*(1.-smoothstep(.94,.997,naiwaBlink));
  vec3 eyeColor = mix(original.rgb,mix(fixedBed,ink.rgb,ink.a),moving);
  diffuseColor.rgb = mix(diffuseColor.rgb,max(eyeColor,vec3(0.)),original.a);

  float curve = .10 * (eye.x - .5) * (eye.x - .5) * 4.;
  float lidTop = mix(-.10, .535 + curve, naiwaBlink);
  float lidBottom = mix(1.12, .526 + curve, naiwaBlink);
  float u = (eye.x - irisCenter.x) / .338;
  vec3 localView = normalize(mat3(naiwaEyeInverse)*(-viewPoint));
  float cornerTilt = .018 + .23*smoothstep(.06,.64,localView.y);
  float arch = irisCenter.y - .059 + .091*u*u + cornerTilt*(2.*side-1.)*u;
  float smileForm = smoothstep(0.,.28,naiwaSmileEye);
  lidTop = mix(lidTop,mix(irisCenter.y-.49,arch,naiwaBlink),smileForm);
  lidBottom = mix(lidBottom,mix(irisCenter.y+.46,arch,naiwaBlink),smileForm);
  float covered = max(1. - smoothstep(lidTop-.014,lidTop+.014,eye.y),
                      smoothstep(lidBottom-.014,lidBottom+.014,eye.y));
  covered = mix(covered,1.,smoothstep(.968,.998,naiwaBlink));
  vec3 lidColor = vec3(.629,.309,.0103);
  float crease = (1.-smoothstep(.005,.028,abs(eye.y - .533 - curve))) * smoothstep(.82,.99,naiwaBlink);
  float lidMask = original.a;
  if (naiwaBlink>.75) {
    vec2 towardCenter = (irisCenter - eye)*mix(.040,.13,naiwaSmileEye);
    float rim = texture2D(naiwaEye,atlas+towardCenter*vec2(.5,1.)).a;
    lidMask = mix(lidMask,max(lidMask,rim),smoothstep(.75,.98,naiwaBlink));
  }
  vec3 skin = lidColor * (1.-.52*crease*(1.-smileForm));
  float taper = max(0.,1.-u*u);
  float thickness = .040*sqrt(taper);
  float creaseY = eye.y-arch;
  float aa = max(.0015,fwidth(eye.y-arch)*.7);
  float edges = smoothstep(0.,.36,taper)*smoothstep(.57,.97,naiwaSmileEye);
  float slit = (1.-smoothstep(thickness*.64-aa,thickness+.009+aa,abs(creaseY))) * edges;
  float foldDistance = (creaseY+.013)/.064;
  float rollDistance = (creaseY-.064)/.045;
  float foldShadow = exp(-foldDistance*foldDistance)*edges;
  float lidRoll = exp(-rollDistance*rollDistance)*edges;
  skin *= 1.-.20*foldShadow + .065*lidRoll;
  skin = mix(skin,vec3(.023,.012,.006),slit);
  smileNormalMask = (1.-smoothstep(.345,.485,length(eye-irisCenter)))*naiwaSmileEye;
  diffuseColor.rgb = mix(diffuseColor.rgb, skin, covered * lidMask);
}
`;

const MOUTH_FRAME = `
float mouthCurve = 1.7418 + 1.50*vNaiwaBind.x*vNaiwaBind.x;
float mouthDy = vNaiwaBind.y - mouthCurve;
float mouthX = vNaiwaBind.x / mix(.079,.102,naiwaLaugh);
float mouthSpan = pow(max(0.,1.-mouthX*mouthX),.72) * smoothstep(.165,.193,vNaiwaBind.z);
`;

const MOUTH_VERTEX =
  MOUTH_FRAME +
  `
if (naiwaLaugh>.001 && mouthSpan>.0 && abs(mouthDy)<.10) {
  float upper = smoothstep(-.008,.006,mouthDy);
  float falloff = 1.-smoothstep(.008,.10,abs(mouthDy));
  float movement = naiwaLaugh * mouthSpan * falloff;
  transformed.y += mix(-.040,.009,upper) * movement;
}
vNaiwaLipY = transformed.y;
`;

const MOUTH_FRAGMENT =
  MOUTH_FRAME +
  `
if (naiwaLaugh>.001 && mouthSpan>.001 && abs(mouthDy)<.090) {
  float opening = mouthSpan * naiwaLaugh;
  float raised = (.025 + .012*(1.-mouthX*mouthX)) * opening;
  float lowered = -.079 * opening;
  float lip = vNaiwaLipY - mouthCurve;
  float edge = max(.0002,.65*fwidth(lip));
  float inside = smoothstep(lowered-edge,lowered+edge,lip) * (1.-smoothstep(raised-edge,raised+edge,lip));
  float height = clamp((lip-lowered)/max(.0001, raised-lowered),0.,1.);
  vec3 cavity = mix(vec3(.017,.005,.006),vec3(.003,.001,.002),smoothstep(.02,.56,height));

  // Upper & lower dental arches behind moving lips (rounded crowns + shaded roots)
  float cheek = abs(mouthX);
  float upperTooth = cos(3.141593 * (mouthX*7.2 + .08*mouthX*mouthX));
  float upperCrown = .0090 + .0060*sqrt(max(0.,.5+.5*upperTooth));
  float upperRoot = .0025 + .005*cheek*cheek;
  float fromUpper = raised - lip;
  float upperRow = smoothstep(upperRoot-edge,upperRoot+edge,fromUpper)
                 * (1.-smoothstep(upperRoot+upperCrown-edge,upperRoot+upperCrown+edge,fromUpper))
                 * (1.-smoothstep(.77,.86,cheek));
  float lowerTooth = cos(3.141593 * (mouthX*6.6 + .13));
  float lowerJoint = 1.-smoothstep(-1.,-.82,lowerTooth);
  float lowerCrown = .0120 + .0035*sqrt(max(0.,.5+.5*lowerTooth)) - .0025*lowerJoint;
  float lowerRoot = .0040 + .008*cheek*cheek;
  float fromLower = lip - lowered;
  float lowerRow = smoothstep(lowerRoot-edge,lowerRoot+edge,fromLower)
                 * (1.-smoothstep(lowerRoot+lowerCrown-edge,lowerRoot+lowerCrown+edge,fromLower))
                 * (1.-smoothstep(.41,.48,cheek));
  float enamelLight = (.34 + .66*smoothstep(upperRoot,upperRoot+.011,fromUpper)) * (1.-.28*cheek*cheek);
  vec3 upperEnamel = vec3(.72,.61,.56)*enamelLight*(.94+.06*upperTooth);
  vec3 lowerEnamel = vec3(.66,.54,.47)*(.65+.35*smoothstep(lowerRoot,lowerRoot+.007,fromLower))*(1.-.32*lowerJoint);
  cavity = mix(cavity,upperEnamel,upperRow*smoothstep(.12,.40,opening));
  cavity = mix(cavity,lowerEnamel,lowerRow*smoothstep(.24,.55,opening));
  oralMask = inside * smoothstep(.025,.18,opening);
  oralNormal = normalize(mat3(naiwaEyeView)*vec3(.66*mouthX, .10*(lowerRow-upperRow), 1.));
  diffuseColor.rgb = mix(diffuseColor.rgb,cavity,oralMask);
}
`;

interface NaiwaFaceController {
  update(x: number, y: number, closure: number, laughOpen?: number, depth?: number, focus?: number, smileClosure?: number): void;
  dispose(): void;
}

function createNaiwaFaceFromDev(
  scene: THREE.Object3D,
  shell: EyeShellEntry[],
  preloaded?: PreloadedEyeTextures,
): NaiwaFaceController {
  const loader = new THREE.TextureLoader();
  const eyeReady = { value: 0 };
  let loaded = 0;
  const onMap = () => {
    if (++loaded === 3) eyeReady.value = 1;
  };
  const patch = preloaded?.patch ?? loader.load(naiwaEyeIrisUrl, onMap);
  patch.colorSpace = THREE.SRGBColorSpace;
  patch.flipY = false;
  if (preloaded?.patch) onMap();

  const irisBed = preloaded?.irisBed ?? loader.load(naiwaEyeLayersUrl, onMap);
  irisBed.colorSpace = THREE.SRGBColorSpace;
  irisBed.flipY = false;
  if (preloaded?.irisBed) onMap();

  const eyeDepth = preloaded?.eyeDepth ?? loader.load(naiwaEyeDepthUrl, onMap);
  eyeDepth.flipY = false;
  eyeDepth.minFilter = THREE.LinearFilter;
  eyeDepth.generateMipmaps = false;
  if (preloaded?.eyeDepth) onMap();

  const normalsReady = { value: preloaded?.domeNormals ? 1 : 0 };
  const domeNormals =
    preloaded?.domeNormals ??
    loader.load(naiwaEyeNormalsUrl, () => {
      normalsReady.value = 1;
    });
  domeNormals.flipY = false;

  const projection = new PairedEyeProjection(shell);
  const gaze = { value: new THREE.Vector2() };
  const gazeDepth = { value: 0 };
  let cursorFocus = 0;
  const blink = { value: 0 };
  const laugh = { value: 0 };
  const smileEye = { value: 0 };

  const materials = new Set<THREE.MeshStandardMaterial>();
  scene.traverse((node) => {
    if (!(node as THREE.Mesh).isMesh) return;
    const mesh = node as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh) {
      const headIndex = mesh.skeleton.bones.findIndex((b) => b.name === 'head');
      if (headIndex >= 0) {
        const oldRender = mesh.onBeforeRender;
        mesh.onBeforeRender = function (...args) {
          oldRender.apply(this, args);
          projection.update(args[2], mesh, headIndex, gaze.value, gazeDepth.value, cursorFocus);
        };
      }
    }
    const m = mesh.material;
    for (const mat of Array.isArray(m) ? m : [m]) {
      if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        materials.add(mat as THREE.MeshStandardMaterial);
      }
    }
  });

  for (const material of materials) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.naiwaEye = { value: patch };
      shader.uniforms.naiwaIrisBed = { value: irisBed };
      shader.uniforms.naiwaEyeDepth = { value: eyeDepth };
      shader.uniforms.naiwaEyeView = { value: projection.view };
      shader.uniforms.naiwaEyeInverse = { value: projection.inverse };
      shader.uniforms.naiwaLeftShift = { value: projection.shift[0] };
      shader.uniforms.naiwaRightShift = { value: projection.shift[1] };
      shader.uniforms.naiwaEyeReady = eyeReady;
      shader.uniforms.naiwaEyeNormals = { value: domeNormals };
      shader.uniforms.naiwaEyeNormalsReady = normalsReady;
      shader.uniforms.naiwaGaze = gaze;
      shader.uniforms.naiwaGazeDepth = gazeDepth;
      shader.uniforms.naiwaBlink = blink;
      shader.uniforms.naiwaLaugh = laugh;
      shader.uniforms.naiwaSmileEye = smileEye;
      const varying =
        '\nvarying vec3 vNaiwaBind;\nvarying float vNaiwaLipY;\nuniform float naiwaBlink;\nuniform float naiwaLaugh;\nuniform float naiwaSmileEye;';
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>' + varying + '\nuniform sampler2D naiwaEyeNormals;\nuniform float naiwaEyeNormalsReady;')
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvNaiwaBind = position;\n' + LID_VERTEX)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += lidShift;\n' + MOUTH_VERTEX);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>' +
            varying +
            `\nuniform sampler2D naiwaEye, naiwaIrisBed, naiwaEyeDepth;\nuniform float naiwaEyeReady;\nuniform mat4 naiwaEyeView, naiwaEyeInverse;\nuniform vec2 naiwaLeftShift, naiwaRightShift;`,
        )
        .replace(
          '#include <map_fragment>',
          '#include <map_fragment>\nfloat smileNormalMask=0., oralMask=0.; vec3 oralNormal=vec3(0.,0.,1.);\n' +
            EYE_FRAGMENT +
            MOUTH_FRAGMENT,
        )
        .replace(
          '#include <emissivemap_fragment>',
          // Keep sunny self-lit shadow floor on skin/belly while letting moving pupils stay crisp black & oral cavity stay deep dark crimson!
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance = diffuseColor.rgb * 0.24 * (1. - 0.86 * oralMask);',
        )
        .replace(
          '#include <normal_fragment_maps>',
          'vec3 smoothLidNormal=normal;\n#include <normal_fragment_maps>\nnormal=normalize(mix(mix(normal,smoothLidNormal,smileNormalMask),oralNormal,oralMask));',
        )
        .replace(
          '#include <aomap_fragment>',
          '#include <aomap_fragment>\nreflectedLight.directSpecular *= 1.-.88*oralMask; reflectedLight.indirectSpecular *= 1.-.88*oralMask;',
        );
    };
    material.customProgramCacheKey = () => 'kurocat-naiwa-5189-face-v3';
    material.needsUpdate = true;
  }

  return {
    update(x, y, closure, laughOpen = 0, depth = 0, focus = 0, smileClosure = 0) {
      gaze.value.set(clamp(x, -1, 1), clamp(y, -1, 1));
      gazeDepth.value = clamp(depth, -1, 1);
      cursorFocus = focus;
      blink.value = clamp(closure, 0, 1);
      laugh.value = clamp(laughOpen, 0, 1);
      smileEye.value = clamp(smileClosure, 0, 1);
    },
    dispose() {
      patch.dispose();
      irisBed.dispose();
      eyeDepth.dispose();
      domeNormals.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// 5189 Dual-Quaternion Stance Volume + Fist Paint (stanceSkinning.ts)
// ---------------------------------------------------------------------------
const STANCE_DQ_FUNCTIONS = `
uniform float stanceVolume;
#ifdef USE_SKINNING
vec4 stanceQuaternion(mat3 m) {
  float trace = m[0].x + m[1].y + m[2].z;
  if (trace > 0.) {
    float s = sqrt(1. + trace) * 2.;
    return vec4(m[1].z-m[2].y, m[2].x-m[0].z, m[0].y-m[1].x, s*s*.25) / s;
  }
  if (m[0].x > m[1].y && m[0].x > m[2].z) {
    float s = sqrt(1.+m[0].x-m[1].y-m[2].z)*2.;
    return vec4(s*s*.25, m[1].x+m[0].y, m[2].x+m[0].z, m[1].z-m[2].y) / s;
  }
  if (m[1].y > m[2].z) {
    float s = sqrt(1.+m[1].y-m[0].x-m[2].z)*2.;
    return vec4(m[1].x+m[0].y, s*s*.25, m[2].y+m[1].z, m[2].x-m[0].z) / s;
  }
  float s = sqrt(1.+m[2].z-m[0].x-m[1].y)*2.;
  return vec4(m[2].x+m[0].z, m[2].y+m[1].z, s*s*.25, m[0].y-m[1].x) / s;
}
vec4 stanceProduct(vec4 a, vec4 b) {
  return vec4(a.w*b.xyz+b.w*a.xyz+cross(a.xyz,b.xyz), a.w*b.w-dot(a.xyz,b.xyz));
}
vec3 stanceTurn(vec4 q, vec3 v) {
  return v + 2.*cross(q.xyz,cross(q.xyz,v)+q.w*v);
}
void stanceAdd(mat4 m, float w, inout vec4 realQ, inout vec4 dualQ, inout float size) {
  if (w <= 0.) return;
  float sc = length(m[0].xyz);
  vec4 q = normalize(stanceQuaternion(mat3(m) / sc));
  size += w * sc;
  if (dot(realQ, q) < 0.) q = -q;
  realQ += w*q;
  dualQ += .5*w*stanceProduct(vec4(m[3].xyz,0.),q);
}
#endif
`;

const STANCE_DQ_BLEND = `
#ifdef USE_SKINNING
if (stanceVolume > 0. && skinWeight.x < .99999) {
  vec4 qr=vec4(0.), qd=vec4(0.);
  float size=0.;
  stanceAdd(boneMatX,skinWeight.x,qr,qd,size);
  stanceAdd(boneMatY,skinWeight.y,qr,qd,size);
  stanceAdd(boneMatZ,skinWeight.z,qr,qd,size);
  stanceAdd(boneMatW,skinWeight.w,qr,qd,size);
  float magnitude=max(.000001,length(qr));
  qr /= magnitude;
  vec3 shift=2.*stanceProduct(qd/magnitude,vec4(-qr.xyz,qr.w)).xyz;
  mat4 rigid=mat4(vec4(stanceTurn(qr,vec3(size,0.,0.)),0.),
                  vec4(stanceTurn(qr,vec3(0.,size,0.)),0.),
                  vec4(stanceTurn(qr,vec3(0.,0.,size)),0.),vec4(shift,1.));
  boneMatX += stanceVolume*(rigid-boneMatX);
  boneMatY += stanceVolume*(rigid-boneMatY);
  boneMatZ += stanceVolume*(rigid-boneMatZ);
  boneMatW += stanceVolume*(rigid-boneMatW);
}
#endif
`;

function setupStanceVolumeFromDev(scene: THREE.Object3D): { value: number } {
  const uniform = { value: 0 };
  const materials = new Set<THREE.Material>();
  const fistPaint = new Set<THREE.Material>();
  scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh) {
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        materials.add(m);
        if (mesh.geometry.getAttribute('_naiwa_fist_color')) fistPaint.add(m);
      }
    }
  });
  for (const m of materials) {
    const previous = m.onBeforeCompile.bind(m);
    const key = m.customProgramCacheKey();
    m.onBeforeCompile = (s, renderer) => {
      previous(s, renderer);
      s.uniforms.stanceVolume = uniform;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\n' + STANCE_DQ_FUNCTIONS)
        .replace('#include <skinbase_vertex>', '#include <skinbase_vertex>\n' + STANCE_DQ_BLEND);
      if (fistPaint.has(m)) {
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec4 _naiwa_fist_color; varying vec4 vNaiwaFistColor;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNaiwaFistColor = _naiwa_fist_color;');
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float stanceVolume; varying vec4 vNaiwaFistColor;')
          .replace(
            '#include <color_fragment>',
            '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vNaiwaFistColor.rgb, vNaiwaFistColor.a * smoothstep(.18,.88,stanceVolume));',
          );
      }
    };
    m.customProgramCacheKey = () => key + (fistPaint.has(m) ? '-stance-dq-fist' : '-stance-dq');
    m.needsUpdate = true;
  }
  return uniform;
}

// ---------------------------------------------------------------------------
// 5189 Stance Arm Contour Morphs (polish-v2 stanceArmContour.ts)
// ---------------------------------------------------------------------------
function installStanceArmContourFromDev(
  scene: THREE.Object3D,
  contour: StanceArmContourData | null,
): (palm: number) => void {
  const channels: { weights: number[]; open: number; fist: number }[] = [];
  scene.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const geometry = mesh.geometry;
    const points = geometry.getAttribute('position');
    const morph = geometry.morphAttributes;
    const weights = mesh.morphTargetInfluences;
    const dictionary = mesh.morphTargetDictionary;
    if (!weights || !dictionary) return;

    // Fast path: optimized GLB already embeds StanceOpenArmContour & StanceFistArmContour natively
    if (
      dictionary.StanceOpenArmContour !== undefined &&
      dictionary.StanceFistArmContour !== undefined
    ) {
      channels.push({
        weights,
        open: dictionary.StanceOpenArmContour,
        fist: dictionary.StanceFistArmContour,
      });
      return;
    }

    if (
      !contour ||
      !geometry.morphTargetsRelative ||
      !morph.position ||
      !morph.normal ||
      points.count !== contour.vertices ||
      geometry.index?.count !== contour.triangles * 3
    ) {
      return;
    }
    if (
      !contour.witness.every(
        ([id, x, y, z]) =>
          Math.abs(points.getX(id) * 10000 - x) <= 0.51 &&
          Math.abs(points.getY(id) * 10000 - y) <= 0.51 &&
          Math.abs(points.getZ(id) * 10000 - z) <= 0.51,
      )
    ) {
      return;
    }

    const install = (name: string, surface: StanceArmContourSurface): number => {
      const existing = dictionary[name];
      if (existing !== undefined) return existing;
      const position = new THREE.Float32BufferAttribute(new Float32Array(points.count * 3), 3);
      const normal = new THREE.Float32BufferAttribute(new Float32Array(points.count * 3), 3);
      position.name = normal.name = name;
      for (let i = 0; i < surface.index.length; i++) {
        const id = surface.index[i];
        const j = 3 * i;
        position.setXYZ(
          id,
          surface.position[j] / 100000,
          surface.position[j + 1] / 100000,
          surface.position[j + 2] / 100000,
        );
        normal.setXYZ(
          id,
          surface.normal[j] / 10000,
          surface.normal[j + 1] / 10000,
          surface.normal[j + 2] / 10000,
        );
      }
      const slot = morph.position!.length;
      morph.position!.push(position);
      morph.normal!.push(normal);
      dictionary[name] = slot;
      weights[slot] = 0;
      return slot;
    };
    channels.push({
      weights,
      open: install('StanceOpenArmContour', contour.open),
      fist: install('StanceFistArmContour', contour.fist),
    });
  });
  return (palm: number) => {
    const open = THREE.MathUtils.smootherstep(palm, 0.035, 1);
    const fist = THREE.MathUtils.smootherstep(palm, 0, 0.96);
    for (const channel of channels) {
      channel.weights[channel.open] = open;
      channel.weights[channel.fist] = fist;
    }
  };
}

// ---------------------------------------------------------------------------
// 5189 Stance Wrist Atlas & Vertex Tint (stanceWristPaint.ts with CORS!)
// ---------------------------------------------------------------------------
function installStanceWristPaintFromDev(
  scene: THREE.Object3D,
  amount: { value: number },
): { loadTexture: () => void; dispose: () => void } {
  const materials = new Set<THREE.MeshStandardMaterial>();
  scene.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.geometry.hasAttribute('_naiwa_wrist_tint')) return;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if ((material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        const std = material as THREE.MeshStandardMaterial;
        if (std.map && std.vertexColors) materials.add(std);
      }
    }
  });
  if (materials.size === 0) return { loadTexture: () => {}, dispose: () => {} };
  const first = materials.values().next().value!;
  const original = first.map!;
  const wristMap = { value: original };
  let loadedTex: THREE.Texture | null = null;
  let loadStarted = false;
  let cancelled = false;
  const loadTexture = () => {
    if (loadStarted || cancelled) return;
    loadStarted = true;
    const loader = new THREE.TextureLoader();
    loader.load(naiwaStanceWristUrl, (map) => {
      if (cancelled) {
        map.dispose();
        return;
      }
      map.flipY = original.flipY;
      map.colorSpace = original.colorSpace;
      map.wrapS = original.wrapS;
      map.wrapT = original.wrapT;
      map.minFilter = original.minFilter;
      map.magFilter = original.magFilter;
      map.anisotropy = original.anisotropy;
      map.needsUpdate = true;
      loadedTex = map;
      wristMap.value = map;
    });
  };
  for (const material of materials) {
    const previous = material.onBeforeCompile.bind(material);
    const key = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      previous(shader, renderer);
      shader.uniforms.stanceWristAmount = amount;
      shader.uniforms.stanceWristMap = wristMap;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 _naiwa_wrist_tint; uniform float stanceWristAmount;')
        .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb += _naiwa_wrist_tint.rgb * stanceWristAmount;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D stanceWristMap; uniform float stanceWristAmount;')
        .replace(
          '#include <map_fragment>',
          THREE.ShaderChunk.map_fragment.replace(
            'vec4 sampledDiffuseColor = texture2D( map, vMapUv );',
            'vec4 sampledDiffuseColor = texture2D( map, vMapUv );\nif (stanceWristAmount > 0.) sampledDiffuseColor = mix(sampledDiffuseColor, texture2D(stanceWristMap, vMapUv), stanceWristAmount);',
          ),
        );
    };
    material.customProgramCacheKey = () => key + '-stance-wrist';
    material.needsUpdate = true;
  }
  return {
    loadTexture,
    dispose: () => {
      cancelled = true;
      loadedTex?.dispose();
      loadedTex = null;
      wristMap.value = original;
    },
  };
}

// ---------------------------------------------------------------------------
// 5189 Laugh Elbow Corrective & Upper-Arm Shade Relief
// ---------------------------------------------------------------------------
function installLaughElbowFromDev(
  scene: THREE.Object3D,
  shape: LaughElbowShape | null,
): ((weight: number) => void) | undefined {
  const channels: { weights: number[]; slot: number }[] = [];
  scene.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.morphTargetInfluences || !mesh.morphTargetDictionary) {
      return;
    }
    const existing = mesh.morphTargetDictionary.LaughElbow;
    if (existing !== undefined) {
      channels.push({ weights: mesh.morphTargetInfluences, slot: existing });
      return;
    }
    if (!shape || mesh.geometry.attributes.position.count !== shape.vertices) {
      return;
    }
    const geometry = mesh.geometry;
    const targets = geometry.morphAttributes;
    if (!geometry.morphTargetsRelative || !targets.position || !targets.normal) return;
    const position = new THREE.Float32BufferAttribute(new Float32Array(shape.vertices * 3), 3);
    const normal = new THREE.Float32BufferAttribute(new Float32Array(shape.vertices * 3), 3);
    position.name = normal.name = 'LaughElbow';
    for (let i = 0; i < shape.index.length; i++) {
      const vertex = shape.index[i];
      const k = i * 3;
      position.setXYZ(
        vertex,
        shape.position[k] / 100000,
        shape.position[k + 1] / 100000,
        shape.position[k + 2] / 100000,
      );
      normal.setXYZ(vertex, shape.normal[k] / 10000, shape.normal[k + 1] / 10000, shape.normal[k + 2] / 10000);
    }
    const slot = targets.position.length;
    targets.position.push(position);
    targets.normal.push(normal);
    mesh.morphTargetDictionary.LaughElbow = slot;
    const weights = mesh.morphTargetInfluences;
    weights[slot] = 0;
    channels.push({ weights, slot });
  });
  if (channels.length === 0) return undefined;
  return (weight) => {
    for (const ch of channels) ch.weights[ch.slot] = weight;
  };
}

function installLaughArmColorFromDev(scene: THREE.Object3D): { value: number } {
  const amount = { value: 0 };
  scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.geometry.hasAttribute('color')) return;
    let upperA = -1;
    let upperB = -1;
    mesh.skeleton.bones.forEach((bone, index) => {
      if (bone.name === 'leftUpperArm') upperA = index;
      else if (bone.name === 'rightUpperArm') upperB = index;
    });
    if (upperA < 0 && upperB < 0) return;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const influence = new Float32Array(weights.count);
    for (let i = 0; i < weights.count; i++) {
      let weight = 0;
      const j0 = joints.getX(i);
      const j1 = joints.getY(i);
      const j2 = joints.getZ(i);
      const j3 = joints.getW(i);
      if (j0 === upperA || j0 === upperB) weight += weights.getX(i);
      if (j1 === upperA || j1 === upperB) weight += weights.getY(i);
      if (j2 === upperA || j2 === upperB) weight += weights.getZ(i);
      if (j3 === upperA || j3 === upperB) weight += weights.getW(i);
      influence[i] = weight > 0.06 ? THREE.MathUtils.smoothstep(weight, 0.06, 0.80) : 0;
    }
    mesh.geometry.setAttribute('upperArmMask', new THREE.BufferAttribute(influence, 1));
    const material = mesh.material as THREE.MeshStandardMaterial;
    const previous = material.onBeforeCompile.bind(material);
    const cacheKey = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      previous(shader, renderer);
      shader.uniforms.laughArmLift = amount;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float upperArmMask;\nvarying float vUpperArm;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvUpperArm = upperArmMask;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float laughArmLift;\nvarying float vUpperArm;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec3 armSkin = vec3(.640, .281, .0055);
          diffuseColor.rgb = mix(diffuseColor.rgb, max(diffuseColor.rgb, armSkin), .88 * vUpperArm * laughArmLift);`,
        );
    };
    material.customProgramCacheKey = () => cacheKey + '-laugh-upper-arm-color';
    material.needsUpdate = true;
  });
  return amount;
}

// ---------------------------------------------------------------------------
// 5189 Stance Legs & Stance Arms (naiwaStanceLegs.ts + polish-v2 naiwaStanceArms.ts)
// ---------------------------------------------------------------------------
const vec3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function palmFrame(fingers: THREE.Vector3, pads: THREE.Vector3): THREE.Quaternion {
  const z = fingers.normalize();
  const x = pads.negate().cross(z).normalize();
  const y = z.clone().cross(x);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

class StanceArm {
  private readonly solver = new TwoBoneIKSolver();
  private readonly saved = new Map<THREE.Bone, THREE.Quaternion>();
  private readonly shoulderPosition = new THREE.Vector3();
  private readonly digits = new Map<THREE.Bone, THREE.Quaternion>();
  private readonly knuckles: { bone: THREE.Bone; targetX: number; previousX: number }[] = [];
  private readonly goal: THREE.Vector3;
  private readonly pole: THREE.Vector3;
  private readonly palm: THREE.Quaternion;
  private readonly target = new THREE.Vector3();
  private readonly elbowGuide = new THREE.Vector3();
  private readonly forearmAxis = new THREE.Vector3();
  private readonly elbow = new THREE.Vector3();
  private readonly desired = new THREE.Quaternion();
  private readonly rotation = new THREE.Quaternion();
  private readonly parent = new THREE.Quaternion();
  private active = false;

  constructor(
    private rig: GlbHumanoidRig,
    private chain: ArmChainRig,
    private chest: THREE.Object3D,
    private open: boolean,
  ) {
    this.goal = open ? vec3(-0.825, 0.235, 0.208) : vec3(0.245, -0.077, 0.508);
    this.pole = open ? vec3(-0.69, -0.035, 0.055) : vec3(0.496, -0.281, 0.663);
    const reach = open ? vec3(-0.63, 0.69, 0.31).normalize() : vec3(-0.962, 0.11, 0.272).normalize();
    const pad = open ? vec3(-0.05, -0.14, 0.98) : vec3(0.02, -1, 0.1);
    this.palm = open
      ? palmFrame(reach, pad.applyAxisAngle(reach, 0.55))
      : palmFrame(reach, pad.applyAxisAngle(reach, -1.40));
    for (const bone of [chain.shoulder, chain.upperArm, chain.lowerArm, chain.hand]) {
      if (bone) this.saved.set(bone, new THREE.Quaternion());
    }
    const middle = chain.hand.getObjectByName(chain.side + 'DigitMiddle');
    (['Inner', 'Middle', 'Outer'] as const).forEach((name, i) => {
      const base = chain.hand.getObjectByName(chain.side + 'Digit' + name) as THREE.Bone | undefined;
      const distal = chain.hand.getObjectByName(chain.side + 'Digit' + name + 'Distal') as THREE.Bone | undefined;
      const flex = open ? [-0.24, -0.28, -0.24][i] : [0.81, 0.96, 0.91][i];
      const spread = open ? [0.10, 0.02, -0.08][i] : [0.07, 0.03, -0.045][i];
      const tip = open ? -0.38 : [1.72, 1.80, 1.82][i];
      if (!open && base && middle) {
        const x = base.position.x;
        this.knuckles.push({ bone: base, previousX: x, targetX: THREE.MathUtils.lerp(x, middle.position.x, 0.13) });
      }
      for (const [bone, bend, fan] of [
        [base, flex, spread],
        [distal, tip, 0],
      ] as const) {
        if (!bone) continue;
        const rest = rig.restPoses.get(bone)?.restQuat ?? bone.quaternion;
        this.digits.set(
          bone,
          rest.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(bend, fan, 0, 'YXZ'))),
        );
        this.saved.set(bone, new THREE.Quaternion());
      }
    });
  }

  reset(): void {
    if (!this.active) return;
    this.active = false;
    for (const [bone, orientation] of this.saved) bone.quaternion.copy(orientation);
    for (const k of this.knuckles) k.bone.position.x = k.previousX;
    this.chain.shoulder?.position.copy(this.shoulderPosition);
    this.chain.upperArm.parent?.updateWorldMatrix(true, true);
  }

  apply(t: number): void {
    const { chain, chest } = this;
    for (const [bone, saved] of this.saved) saved.copy(bone.quaternion);
    const shoulder = chain.shoulder;
    if (shoulder) {
      this.shoulderPosition.copy(shoulder.position);
      const rest = this.rig.restPoses.get(shoulder)!;
      shoulder.position.copy(rest.restPos);
      shoulder.quaternion.copy(rest.restQuat);
      shoulder.position.add(
        this.target.set(this.open ? -0.012 : 0.015, this.open ? 0.025 : 0, this.open ? 0.018 : 0.092),
      );
    }
    this.active = true;
    this.solver.solve(
      this.rig,
      chain,
      chest.localToWorld(this.target.copy(this.goal)),
      chest.localToWorld(this.elbowGuide.copy(this.pole)),
      0.992,
    );
    this.desired.copy(chest.getWorldQuaternion(this.parent)).multiply(this.palm);

    chain.hand.getWorldPosition(this.forearmAxis).sub(chain.lowerArm.getWorldPosition(this.elbow)).normalize();
    this.rotation.copy(this.desired).multiply(chain.hand.getWorldQuaternion(this.parent).invert());
    const axial =
      this.rotation.x * this.forearmAxis.x +
      this.rotation.y * this.forearmAxis.y +
      this.rotation.z * this.forearmAxis.z;
    const halfTurn = Math.atan2(axial * (this.rotation.w < 0 ? -1 : 1), Math.abs(this.rotation.w));
    this.rotation.setFromAxisAngle(this.forearmAxis, THREE.MathUtils.clamp(halfTurn * 1.12, -0.94, 0.94));
    this.rotation.multiply(chain.lowerArm.getWorldQuaternion(this.parent));
    chain.lowerArm.quaternion.copy(chain.upperArm.getWorldQuaternion(this.parent).invert()).multiply(this.rotation);
    chain.hand.quaternion.copy(chain.lowerArm.getWorldQuaternion(this.parent).invert()).multiply(this.desired);
    for (const [bone, rotation] of this.digits) bone.quaternion.copy(rotation);
    for (const k of this.knuckles) {
      k.previousX = k.bone.position.x;
      k.bone.position.x = THREE.MathUtils.lerp(k.previousX, k.targetX, t);
    }
    for (const [bone, saved] of this.saved) {
      bone.quaternion.slerpQuaternions(saved, this.rotation.copy(bone.quaternion), t);
    }
    if (shoulder) shoulder.position.lerp(this.shoulderPosition, 1 - t);
    chain.upperArm.parent?.updateWorldMatrix(true, true);
  }
}

function createStanceWeightsPatcher(rig: GlbHumanoidRig) {
  type Weights = { joints: number[]; values: number[] };
  type Sample = Weights & { px: number; py: number; pz: number; wristRegion: boolean };
  type Patch = { vertex: number; before: Weights; after: Weights };
  const cells = new Map<number, Sample[]>();
  const samples = new Map<string, Sample>();
  const patches: { joints: THREE.BufferAttribute; weights: THREE.BufferAttribute; items: Patch[] }[] = [];
  const cellSize = 0.12;
  const invCell = 1 / cellSize;
  const cellKey = (x: number, y: number, z: number) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
  // Tightened right-shoulder box + ribcage flank protection (polish-v2 zero armpit bulge!)
  const regions = [
    [vec3(-0.445, 1.275, -0.086), vec3(0.16, 0.165, 0.20), 0.105],
    [vec3(0.447, 1.235, -0.086), vec3(0.15, 0.21, 0.2), 0.095],
    [vec3(-0.517, 0.998, 0.335), vec3(0.135, 0.12, 0.11), 0.055],
    [vec3(0.402, 1.003, 0.298), vec3(0.13, 0.12, 0.095), 0.05],
  ] as const;
  const targets: { sample: Sample; patch: Patch[]; vertex: number; radius: number; amount: number }[] = [];
  let maxBoneIndex = 0;
  rig.scene.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.skeleton.bones.some((b) => b.name === 'rightUpperArm')) return;
    const bones = mesh.skeleton.bones;
    if (bones.length > maxBoneIndex) maxBoneIndex = bones.length;
    const isDigitBone = bones.map((b) => b.name.includes('Digit'));
    const isSpineOrHips = bones.map((b) => b.name === 'spine' || b.name === 'hips');
    const isLeftArm = bones.map((b) => b.name === 'leftLowerArm' || b.name === 'leftHand');
    const isRightArm = bones.map((b) => b.name === 'rightLowerArm' || b.name === 'rightHand');

    const g = mesh.geometry;
    const indices = g.getAttribute('skinIndex') as THREE.BufferAttribute;
    const weights = g.getAttribute('skinWeight') as THREE.BufferAttribute;
    const points = g.getAttribute('position');
    const baseOffset = g.getAttribute('_arm_refit_offset');
    const items: Patch[] = [];
    patches.push({ joints: indices, weights, items });

    for (let v = 0; v < points.count; v++) {
      let px = points.getX(v);
      let py = points.getY(v);
      let pz = points.getZ(v);
      if (baseOffset) {
        px -= baseOffset.getX(v);
        py -= baseOffset.getY(v);
        pz -= baseOffset.getZ(v);
      }
      // Fast coarse Y band reject before computing 4 ellipsoidal region distances
      if (py < 0.78 || py > 1.60) continue;
      let which = -1;
      let distSq = 2.7225; // 1.65^2
      for (let i = 0; i < 4; i++) {
        const [center, extent] = regions[i];
        const rx = (px - center.x) / extent.x;
        const ry = (py - center.y) / extent.y;
        const rz = (pz - center.z) / extent.z;
        const r2 = rx * rx + ry * ry + rz * rz;
        if (r2 < distSq) {
          which = i;
          distSq = r2;
        }
      }
      if (which < 0) continue;
      const dist = Math.sqrt(distSq);
      const j0 = indices.getX(v);
      const j1 = indices.getY(v);
      const j2 = indices.getZ(v);
      const j3 = indices.getW(v);
      const w0v = weights.getX(v);
      const w1v = weights.getY(v);
      const w2v = weights.getZ(v);
      const w3v = weights.getW(v);
      const wristRegion = which >= 2;
      if (wristRegion) {
        const armFlags = px < 0 ? isRightArm : isLeftArm;
        let armWeight = 0;
        if (armFlags[j0]) armWeight += w0v;
        if (armFlags[j1]) armWeight += w1v;
        if (armFlags[j2]) armWeight += w2v;
        if (armFlags[j3]) armWeight += w3v;
        if (armWeight < 0.985) continue;
      }
      const joints = [j0, j1, j2, j3];
      const values = [w0v, w1v, w2v, w3v];
      const id = `${wristRegion ? 1 : 0}:${Math.round(px * 1e5)},${Math.round(py * 1e5)},${Math.round(pz * 1e5)}`;
      let sample = samples.get(id);
      if (!sample) {
        sample = { px, py, pz, joints, values, wristRegion };
        samples.set(id, sample);
        const bin = cellKey(Math.floor(px * invCell), Math.floor(py * invCell), Math.floor(pz * invCell));
        let nearby = cells.get(bin);
        if (!nearby) cells.set(bin, (nearby = []));
        nearby.push(sample);
      }
      if (
        dist >= 1 ||
        (w0v > 0.015 && isDigitBone[j0]) ||
        (w1v > 0.015 && isDigitBone[j1]) ||
        (w2v > 0.015 && isDigitBone[j2]) ||
        (w3v > 0.015 && isDigitBone[j3])
      ) {
        continue;
      }
      if (!wristRegion) {
        let spineWeight = 0;
        if (isSpineOrHips[j0]) spineWeight += w0v;
        if (isSpineOrHips[j1]) spineWeight += w1v;
        if (isSpineOrHips[j2]) spineWeight += w2v;
        if (isSpineOrHips[j3]) spineWeight += w3v;
        if (spineWeight >= 0.68) continue;
      }
      targets.push({
        sample: { px, py, pz, joints, values, wristRegion },
        patch: items,
        vertex: v,
        radius: regions[which][2],
        amount: 1 - THREE.MathUtils.smoothstep(dist, 0.48, 1),
      });
    }
  });

  const boneCap = Math.max(64, maxBoneIndex + 1);
  const massArr = new Float32Array(boneCap);
  const w0Arr = new Float32Array(boneCap);
  const touched: number[] = [];

  for (const { sample, patch, vertex, radius, amount } of targets) {
    const { px, py, pz, wristRegion } = sample;
    const invRadSq = 1 / (radius * radius);
    let sum = 0;
    touched.length = 0;
    const cx = Math.floor(px * invCell);
    const cy = Math.floor(py * invCell);
    const cz = Math.floor(pz * invCell);
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let z = cz - 1; z <= cz + 1; z++) {
          const bucket = cells.get(cellKey(x, y, z));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const q = bucket[bi];
            if (q.wristRegion !== wristRegion) continue;
            const dx = q.px - px;
            const dy = q.py - py;
            const dz = q.pz - pz;
            const r = (dx * dx + dy * dy + dz * dz) * invRadSq;
            if (r >= 1) continue;
            const oneMinusR = 1 - r;
            const w = oneMinusR * oneMinusR;
            sum += w;
            for (let i = 0; i < 4; i++) {
              const qv = q.values[i];
              if (qv > 0) {
                const qj = q.joints[i];
                if (massArr[qj] === 0) touched.push(qj);
                massArr[qj] += w * qv;
              }
            }
          }
        }
      }
    }
    if (sum <= 0) continue;
    const invSum = 1 / sum;
    for (let i = 0; i < 4; i++) w0Arr[sample.joints[i]] += sample.values[i];

    // Pick top-4 blended bone influences with zero temporary Map/Array allocations
    let j0 = 0, j1 = 0, j2 = 0, j3 = 0;
    let v0 = 0, v1 = 0, v2 = 0, v3 = 0;
    for (let ti = 0; ti < touched.length; ti++) {
      const bj = touched[ti];
      const blended = w0Arr[bj] + (massArr[bj] * invSum - w0Arr[bj]) * amount;
      massArr[bj] = 0;
      if (blended <= 0.001) continue;
      if (blended > v0) {
        v3 = v2; j3 = j2; v2 = v1; j2 = j1; v1 = v0; j1 = j0; v0 = blended; j0 = bj;
      } else if (blended > v1) {
        v3 = v2; j3 = j2; v2 = v1; j2 = j1; v1 = blended; j1 = bj;
      } else if (blended > v2) {
        v3 = v2; j3 = j2; v2 = blended; j2 = bj;
      } else if (blended > v3) {
        v3 = blended; j3 = bj;
      }
    }
    for (let i = 0; i < 4; i++) w0Arr[sample.joints[i]] = 0;

    const total = v0 + v1 + v2 + v3;
    if (total <= 0) continue;
    const invTotal = 1 / total;
    patch.push({
      vertex,
      before: sample,
      after: {
        joints: [j0, j1, j2, j3],
        values: [v0 * invTotal, v1 * invTotal, v2 * invTotal, v3 * invTotal],
      },
    });
  }
  let previous = 0;
  return (amount: number) => {
    if (Math.abs(amount - previous) < 0.0001) return;
    previous = amount;
    for (const { joints, weights, items } of patches) {
      for (const { vertex, before, after } of items) {
        const entry = amount === 0 ? before : after;
        const j = entry.joints;
        const w = entry.values;
        joints.setXYZW(vertex, j[0], j[1], j[2], j[3]);
        if (amount === 0 || amount === 1) {
          weights.setXYZW(vertex, w[0], w[1], w[2], w[3]);
        } else {
          const value = (idx: number) => {
            let old = 0;
            if (w[idx] === 0) return 0;
            for (let k = 0; k < 4; k++) if (before.joints[k] === j[idx]) old += before.values[k];
            return THREE.MathUtils.lerp(old, w[idx], amount);
          };
          const a = value(0);
          const b = value(1);
          const c = value(2);
          const e = value(3);
          const s = a + b + c + e || 1;
          weights.setXYZW(vertex, a / s, b / s, c / s, e / s);
        }
      }
      joints.needsUpdate = weights.needsUpdate = true;
    }
  };
}

function createStanceArmsFromDev(rig: GlbHumanoidRig, host: THREE.Object3D) {
  const setWeights = createStanceWeightsPatcher(rig);
  const chest = rig.bones.chest ?? host;
  const arms = [rig.viewerLeftArm, rig.viewerRightArm].flatMap((chain, i) =>
    chain ? [new StanceArm(rig, chain, chest, i === 0)] : [],
  );
  const reach: { weights: number[]; index: number; previous: number }[] = [];
  for (const mesh of rig.morphMeshes) {
    for (const name of ['RightArmKeyboardReach', 'LeftArmKeyboardReach']) {
      const index = mesh.morphTargetDictionary?.[name];
      if (index !== undefined && mesh.morphTargetInfluences) {
        reach.push({ weights: mesh.morphTargetInfluences, index, previous: 0 });
      }
    }
  }
  let active = false;
  return {
    reset() {
      if (!active) return;
      active = false;
      for (const arm of arms) arm.reset();
      for (const shape of reach) shape.weights[shape.index] = shape.previous;
    },
    apply(amount: number) {
      const t = THREE.MathUtils.clamp(amount, 0, 1);
      setWeights(t);
      if (!t) return;
      active = true;
      for (const arm of arms) arm.apply(t);
      for (const shape of reach) {
        shape.previous = shape.weights[shape.index];
        shape.weights[shape.index] *= 1 - t;
      }
    },
  };
}

function createStanceLegsFromDev(rig: GlbHumanoidRig, host: THREE.Object3D) {
  const hips = rig.bones.hips;
  const toHost = (bone: THREE.Bone) => host.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
  const restHips = hips?.position.clone();
  const neutralPelvis = hips ? toHost(hips) : new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const legs = (['right', 'left'] as const).flatMap((side) => {
    const upper = rig.bones[`${side}UpperLeg`];
    const lower = rig.bones[`${side}LowerLeg`];
    const foot = rig.bones[`${side}Foot`];
    if (!upper || !lower || !foot) return [];
    const ankle = toHost(foot);
    const knee = toHost(lower);
    return [
      {
        upper,
        lower,
        foot,
        ankle,
        sign: ankle.x < neutralPelvis.x ? -1 : 1,
        upperLength: knee.distanceTo(toHost(upper)),
        lowerLength: knee.distanceTo(ankle),
        footFrame: host
          .getWorldQuaternion(new THREE.Quaternion())
          .invert()
          .multiply(foot.getWorldQuaternion(new THREE.Quaternion())),
        rest: [upper, lower, foot].map((b) => b.quaternion.clone()),
      },
    ];
  });
  const length = legs.length ? legs[0].upperLength + legs[0].lowerLength : 0;
  const dressWeights: ((active: boolean) => void)[] = [];
  const fleshShapes: ((strength: number) => void)[] = [];
  const p = new THREE.Vector3();
  rig.scene.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !hips) return;
    const geom = mesh.geometry;
    const restJoints = geom.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
    const restWeights = geom.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
    if (!restJoints || !restWeights) return;
    const pelvisIndex = mesh.skeleton.bones.indexOf(hips);
    const segments = legs.map((l) => ({
      ...l,
      thigh: mesh.skeleton.bones.indexOf(l.upper),
      shin: mesh.skeleton.bones.indexOf(l.lower),
      toe: mesh.skeleton.bones.indexOf(l.foot),
      hip: toHost(l.upper),
      knee: toHost(l.lower),
    }));
    if (pelvisIndex < 0 || segments.some((s) => Math.min(s.thigh, s.shin, s.toe) < 0)) return;
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    const matrix = new THREE.Matrix4().copy(host.matrixWorld).invert().multiply(mesh.matrixWorld);
    const toLocal = new THREE.Matrix3().setFromMatrix4(matrix).invert();
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
    const normal = new THREE.Vector3();
    const normalAttribute = geom.getAttribute('normal');
    const shape: number[] = [];
    const skin: { i: number; original: number[]; posed: number[] }[] = [];
    const swell = (t: number, a: number, b: number, c: number, d: number) =>
      THREE.MathUtils.smoothstep(t, a, b) * (1 - THREE.MathUtils.smoothstep(t, c, d));
    for (let i = 0; i < pos.count; ++i) {
      p.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      const leg = segments.find((s) => (p.x - neutralPelvis.x) * s.sign > 0);
      if (!leg || p.y > leg.hip.y + 0.32 * length || p.y < leg.ankle.y) continue;
      let foreign = false;
      for (let k = 0; k < 4; ++k) {
        const j = restJoints.getComponent(i, k);
        if (
          restWeights.getComponent(i, k) > 0.001 &&
          j !== leg.thigh &&
          j !== leg.shin &&
          j !== pelvisIndex &&
          j !== leg.toe
        ) {
          foreign = true;
        }
      }
      if (foreign) continue;
      const side = Math.abs(p.x - neutralPelvis.x);
      const outer = THREE.MathUtils.smoothstep(side, 0, Math.abs(leg.hip.x - neutralPelvis.x) * 0.91);
      if (normalAttribute) {
        normal.fromBufferAttribute(normalAttribute, i).applyNormalMatrix(normalMatrix);
        const y = (p.y - leg.ankle.y) / length;
        const lateral = THREE.MathUtils.smoothstep(leg.sign * normal.x, 0.05, 0.82);
        const roll =
          length *
          outer *
          (0.051 * swell(y, 0, 0.08, 0.24, 0.49) +
            0.031 * swell(y, 0.20, 0.38, 0.57, 0.76) +
            0.115 * lateral * swell(y, 0.60, 0.90, 1.02, 1.30));
        if (roll > 0.00001) {
          normal.y = 0;
          normal.multiplyScalar(roll).applyMatrix3(toLocal);
          shape.push(i, pos.getX(i), pos.getY(i), pos.getZ(i), normal.x, normal.y, normal.z);
        }
      }
      if (p.y < leg.ankle.y + 0.16 * length) continue;
      const hipT = THREE.MathUtils.smoothstep(p.y, leg.hip.y - length * 0.32, leg.hip.y + length * 0.32);
      const lowerT = 1 - THREE.MathUtils.smoothstep(p.y, leg.knee.y - length * 0.23, leg.knee.y + length * 0.22);
      const fleshy = (1 - hipT) * outer;
      const original = [
        restJoints.getX(i),
        restJoints.getY(i),
        restJoints.getZ(i),
        restJoints.getW(i),
        restWeights.getX(i),
        restWeights.getY(i),
        restWeights.getZ(i),
        restWeights.getW(i),
      ];
      skin.push({
        i,
        original,
        posed: [leg.shin, leg.thigh, pelvisIndex, 0, lowerT * fleshy, (1 - lowerT) * fleshy, 1 - fleshy, 0],
      });
    }
    if (skin.length) {
      dressWeights.push((active) => {
        for (const patch of skin) {
          const v = active ? patch.posed : patch.original;
          restJoints.setXYZW(patch.i, v[0], v[1], v[2], v[3]);
          restWeights.setXYZW(patch.i, v[4], v[5], v[6], v[7]);
        }
        restJoints.needsUpdate = true;
        restWeights.needsUpdate = true;
      });
    }
    if (shape.length) {
      fleshShapes.push((strength) => {
        for (let j = 0; j < shape.length; j += 7) {
          pos.setXYZ(
            shape[j],
            shape[j + 1] + strength * shape[j + 4],
            shape[j + 2] + strength * shape[j + 5],
            shape[j + 3] + strength * shape[j + 6],
          );
        }
        pos.needsUpdate = true;
      });
    }
  });
  let stanceWeightsActive = false;
  let lastShape = 0;
  function setFleshShape(strength: number) {
    if (strength === lastShape) return;
    fleshShapes.forEach((shape) => shape(strength));
    lastShape = strength;
  }
  const base = new THREE.Vector3();
  const ankle = new THREE.Vector3();
  const knee = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const outward = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const at = new THREE.Quaternion();
  const parent = new THREE.Quaternion();
  const rotate = new THREE.Quaternion();
  const yaw = new THREE.Quaternion();

  function restPose() {
    if (hips && restHips) hips.position.copy(restHips);
    for (const leg of legs) {
      leg.upper.quaternion.copy(leg.rest[0]);
      leg.lower.quaternion.copy(leg.rest[1]);
      leg.foot.quaternion.copy(leg.rest[2]);
    }
  }
  function reset() {
    restPose();
    if (stanceWeightsActive) dressWeights.forEach((swap) => swap(false));
    stanceWeightsActive = false;
    setFleshShape(0);
  }
  function setWorldRotation(bone: THREE.Bone, world: THREE.Quaternion) {
    bone.parent!.getWorldQuaternion(parent);
    bone.quaternion.copy(parent.invert().multiply(world));
  }
  function aim(bone: THREE.Bone, child: THREE.Bone, point: THREE.Vector3) {
    bone.getWorldPosition(origin);
    child.getWorldPosition(from).sub(origin).normalize();
    host.localToWorld(to.copy(point)).sub(origin).normalize();
    bone.getWorldQuaternion(at);
    setWorldRotation(bone, rotate.setFromUnitVectors(from, to).multiply(at));
  }
  function apply(amount: number, step: number) {
    if (amount <= 0 && step <= 0) {
      reset();
      return;
    }
    if (!hips || !hips.parent || !legs.length) return;
    restPose();
    if (!stanceWeightsActive) dressWeights.forEach((swap) => swap(true));
    stanceWeightsActive = true;
    const sink = THREE.MathUtils.clamp(amount, 0, 1);
    setFleshShape(sink);
    const first = THREE.MathUtils.smoothstep(step, 0, 0.56);
    const second = THREE.MathUtils.smoothstep(step, 0.44, 1);
    const firstLift = Math.sin(Math.PI * first);
    const secondLift = Math.sin(Math.PI * second);
    const weight = -0.075 * firstLift + 0.065 * secondLift - 0.022 * sink;
    const drop = Math.max(0.315 * sink, 0.22 * Math.max(first, second));
    base.copy(neutralPelvis);
    base.x += length * weight;
    base.y -= length * drop;
    base.z -= length * 0.045 * sink;
    hips.position.copy(hips.parent.worldToLocal(host.localToWorld(base)));
    const blend = THREE.MathUtils.smoothstep(Math.max(step, sink), 0, 0.12);
    for (const leg of legs) {
      const lead = leg.sign < 0;
      const travel = lead ? second : first;
      ankle.copy(leg.ankle);
      ankle.x += leg.sign * length * (lead ? 0.48 : 0.44) * travel;
      ankle.y += length * (lead ? 0.075 * secondLift : 0.085 * firstLift);
      ankle.z += length * (lead ? 0.16 : -0.065) * travel;
      host.worldToLocal(leg.upper.getWorldPosition(base));
      dir.subVectors(ankle, base);
      const distance = THREE.MathUtils.clamp(
        dir.length(),
        Math.abs(leg.upperLength - leg.lowerLength) + 1e-5,
        leg.upperLength + leg.lowerLength - 1e-5,
      );
      dir.normalize();
      const along = (leg.upperLength ** 2 - leg.lowerLength ** 2 + distance ** 2) / (2 * distance);
      const bend = Math.sqrt(Math.max(0, leg.upperLength ** 2 - along ** 2));
      outward.set(leg.sign * 0.9, 0, lead ? 0.82 : 0.67);
      outward.addScaledVector(dir, -dir.dot(outward)).normalize();
      knee.copy(base).addScaledVector(dir, along).addScaledVector(outward, bend);
      aim(leg.upper, leg.lower, knee);
      aim(leg.lower, leg.foot, ankle);
      host
        .getWorldQuaternion(at)
        .multiply(yaw.setFromAxisAngle(up, leg.sign * (lead ? 0.34 : 0.29) * travel))
        .multiply(leg.footFrame);
      setWorldRotation(leg.foot, at);
      if (blend < 1) {
        leg.upper.quaternion.slerp(leg.rest[0], 1 - blend);
        leg.lower.quaternion.slerp(leg.rest[1], 1 - blend);
        leg.foot.quaternion.slerp(leg.rest[2], 1 - blend);
      }
    }
  }
  return { apply, reset };
}

// ---------------------------------------------------------------------------
// Main Dev-Only Live Overlay for KuroCatEngine3D (synced to 5189 22:31 build)
// ---------------------------------------------------------------------------
export class NaiwaDeskGlbDevOverlay {
  public readonly group = new THREE.Group();
  private readonly modelHost = new THREE.Group();
  private readonly lightGroup = new THREE.Group();
  private readonly rotator = new CharacterSpaceBoneRotator();
  private footShadow: THREE.Mesh | null = null;
  private footShadowTex: THREE.CanvasTexture | null = null;

  private rig: GlbHumanoidRig | null = null;
  private mouseArm: DeskArm | null = null;
  private keyboardArm: DeskArm | null = null;
  private stanceArms: ReturnType<typeof createStanceArmsFromDev> | null = null;
  private stanceLegs: ReturnType<typeof createStanceLegsFromDev> | null = null;
  private stanceVolume: { value: number } | null = null;
  private setStanceArmContour: ((palm: number) => void) | null = null;
  private shapeLaughElbow: ((weight: number) => void) | undefined;
  private laughArmColor: { value: number } | null = null;
  private stanceArmShapes: { weights: number[]; palm: number; gather: number | undefined }[] = [];
  private wristPaint: { loadTexture: () => void; dispose: () => void } | null = null;
  private face: NaiwaFaceController | null = null;
  private accessoryFit: Character3DAccessoryFit | null = null;
  private mouseSwitches: MouseDigitSupport | null = null;
  private laughAudio: HTMLAudioElement | null = null;

  private loading = false;
  private ready = false;
  private failed = false;
  private disposed = false;
  private visible = false;
  private stanceIdleTimer: number | null = null;

  // Full-body standing calibration inside KuroCat's catRoot (scale 0.90):
  // World scale = 1.38 * 0.90 = 1.242 (~5189 full mode's 1.16 scaled cleanly for KuroCat's 420x440 window!)
  // Feet stand at world Y = -0.54, head top at +2.04, desk calibrated to exact authored finger & palm contacts!
  private readonly hostScale = 1.38;
  private baseHostY = -0.60;
  private readonly baseHostX = 0.0;
  private readonly baseHostZ = -0.06;

  // Exact 5189 calibrated desk placement (recomputed automatically on layout changes!)
  private calibratedLayout: KeyboardLayoutId | null = null;
  private readonly deskScale = 0.54;
  private deskY = 0.56;
  private boardOffsetX = 0;
  private boardOffsetZ = 0;
  private mouseOffsetX = 0;
  private mouseOffsetZ = 0;
  private boardHomeId = 'a';

  // Strictly phase-accumulated rhythmic clocks (NEVER elapsed * dynamicFreq!)
  private breathPhase = 0;
  private swayPhase = 0;
  private laughPhase = 0;

  private readonly bobSpring = new Spring1D(0, 5.4, 0.58);
  private readonly pokeSpring = new Spring1D(0, 4.6, 0.38);

  private smLookX = 0;
  private smLookY = 0;
  private smEyeX = 0;
  private smEyeY = 0;
  private smLeanX = 0;
  private smTyping = 0;
  private reachLean = 0;
  private typingTurn = 0;
  private laughUntilMs = -10000;
  private laughStartAtMs = -10000;
  private lastLaughSample = 0;
  private laughAmt = 0;
  private laughHandTravel = 0;
  private laughJaw = 0;
  private laughPulse = 0;
  private smileEye = 0;
  private pokeAmt = 0;

  // Seamless 大笑 -> 上掌下拳 combo state (hides keyboard & mouse while animating)
  private pendingPalmStanceAfterLaugh = false;
  private palmStanceActive = false;
  private palmStanceTime = 0;
  private palmStanceLastNowMs = 0;
  private readonly devPreviewAction: 'laugh' | 'stance' | 'combo' | null = null;
  private devComboTriggered = false;

  private leftTapStart = -10;
  private rightTapStart = -10;
  private leftLandedAt = -1;
  private rightLandedAt = -1;
  private leftLastKeyId: string | null = null;
  private rightLastKeyId: string | null = null;
  private lastElapsed = 0;
  private bothHandsOnKeys = false;

  // Dedicated 3D fishing mode state (standing on sailboat teak deck, gripping cork rod & cranking reel!)
  private inFishingMode = false;
  private prevFishingPhase: Character3DFishingState['phase'] = 'idle';
  private fishingBlinkNextAt = 2.6;
  private fishingBlinkTimer = -1;
  private fishingCatchSmile = 0;
  private fishingCatchJaw = 0;
  private fishingCelebratePhase = 0;
  private fishingPitchSm = 0;
  private fishingYawSm = 0;
  private fishingRollSm = 0;

  // Screen-edge peek ("扒拉边") state: symmetric border grip + typing pat + cute click giggle
  private lastPeekAmt = 0;
  private lastPrivacyAmt = 0;
  private peekGiggleUntilMs = -10000;
  private peekGiggleStartMs = -10000;
  private peekPatL = 0;
  private peekPatR = 0;

  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpPeekTarget = new THREE.Vector3();
  private readonly tmpBelly = new THREE.Vector3();
  private readonly tmpLocal = new THREE.Vector3();
  private readonly tmpKey = new THREE.Vector3();
  private readonly tmpFinger = new THREE.Vector3();
  private readonly tmpOrigin = new THREE.Vector3();

  constructor(private readonly host: NaiwaDeskDevHost) {
    this.group.name = 'Naiwa5189GlbDevOverlay';
    this.group.visible = false;

    // Scoped warm sunny clay studio lights calibrated to match 5189's bright yellow & snowy-white belly
    const hemi = new THREE.HemisphereLight(0xffffff, 0x707b96, 1.48);
    const key = new THREE.DirectionalLight(0xfffcf4, 1.68);
    key.position.set(-2.2, 4.4, 4.2);
    const fill = new THREE.DirectionalLight(0xe4f0ff, 0.76);
    fill.position.set(3.2, 2.0, 2.6);
    const rim = new THREE.DirectionalLight(0xe6f870, 0.34);
    rim.position.set(0.0, 2.8, -3.5);
    this.lightGroup.add(hemi, key, fill, rim);
    this.lightGroup.visible = false;
    this.group.add(this.lightGroup);

    this.modelHost.name = 'Naiwa5189ModelHost';
    this.modelHost.scale.setScalar(this.hostScale);
    this.modelHost.position.set(this.baseHostX, this.baseHostY, this.baseHostZ);
    this.group.add(this.modelHost);

    // Soft grounded shadow directly beneath Naiwa's webbed frog feet (raycast disabled)
    const sc = document.createElement('canvas');
    sc.width = 128;
    sc.height = 128;
    const sg = sc.getContext('2d');
    if (sg) {
      const gr = sg.createRadialGradient(64, 64, 8, 64, 64, 60);
      gr.addColorStop(0.0, 'rgba(18, 24, 42, 0.30)');
      gr.addColorStop(0.5, 'rgba(18, 24, 42, 0.13)');
      gr.addColorStop(1.0, 'rgba(18, 24, 42, 0.0)');
      sg.fillStyle = gr;
      sg.fillRect(0, 0, 128, 128);
    }
    this.footShadowTex = new THREE.CanvasTexture(sc);
    this.footShadowTex.colorSpace = THREE.SRGBColorSpace;
    this.footShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.95, 0.62),
      new THREE.MeshBasicMaterial({
        map: this.footShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.78,
      }),
    );
    this.footShadow.rotation.x = -Math.PI / 2;
    this.footShadow.position.set(0, 0.005, 0.02);
    this.footShadow.raycast = () => {};
    this.modelHost.add(this.footShadow);

    this.refreshMouseSwitches();
    if (import.meta.env.DEV && typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)) {
      const qAction = new URLSearchParams(window.location.search).get('naiwaAction');
      if (qAction === 'laugh' || qAction === 'stance' || qAction === 'combo') {
        this.devPreviewAction = qAction;
      }
    }
  }

  private refreshMouseSwitches(): void {
    this.mouseSwitches = null;
    this.host.desk.mouseGroup.traverse((node) => {
      if (node.userData?.leftBtn && node.userData?.rightBtn) {
        this.mouseSwitches = new MouseDigitSupport(node.userData.leftBtn, node.userData.rightBtn);
      }
    });
  }

  public isReady(): boolean {
    return this.ready && this.rig !== null && !this.disposed;
  }

  public preload(): void {
    if (!this.rig && !this.loading && !this.failed && !this.disposed) {
      this.startLoading();
    }
  }

  public isActionBlockingKnit(): boolean {
    if (!this.visible || !this.rig) return false;
    const nowMs = performance.now();
    return (
      this.devPreviewAction !== null ||
      nowMs < this.laughUntilMs ||
      this.laughAmt > 0.02 ||
      this.laughHandTravel > 0.02 ||
      this.pendingPalmStanceAfterLaugh ||
      this.palmStanceActive
    );
  }

  public isAnimating(): boolean {
    if (!this.visible || !this.rig) return false;
    const nowMs = performance.now();
    return (
      this.devPreviewAction !== null ||
      nowMs < this.laughUntilMs ||
      nowMs < this.peekGiggleUntilMs ||
      this.peekPatL > 0.01 ||
      this.peekPatR > 0.01 ||
      this.laughAmt > 0.005 ||
      this.laughHandTravel > 0.005 ||
      this.pendingPalmStanceAfterLaugh ||
      this.palmStanceActive ||
      this.pokeAmt > 0.01 ||
      Math.abs(this.bobSpring.x) > 0.01 ||
      Math.abs(this.bobSpring.v) > 0.03 ||
      Boolean(this.mouseArm?.isSettling()) ||
      Boolean(this.keyboardArm?.isSettling())
    );
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible && this.ready && this.rig !== null;
    this.lightGroup.visible = this.group.visible;
    if (!visible) {
      this.cancelActionCombo();
      this.peekGiggleUntilMs = -10000;
      if (this.inFishingMode) {
        this.inFishingMode = false;
        this.fishingCatchSmile = 0;
        this.fishingCatchJaw = 0;
        this.fishingPitchSm = 0;
        this.fishingYawSm = 0;
        this.fishingRollSm = 0;
        if (this.footShadow) this.footShadow.visible = true;
        this.modelHost.scale.setScalar(this.hostScale);
        this.modelHost.position.set(this.baseHostX, this.baseHostY, this.baseHostZ);
        this.modelHost.updateMatrixWorld(true);
      }
      this.calibratedLayout = null;
      this.host.desk.boardGroup.position.set(0.24, 0.015, 1.08);
    } else if (!this.rig && !this.loading && !this.failed && !this.disposed) {
      this.startLoading();
    }
  }

  public onKeyDown(worldTarget: THREE.Vector3, side: -1 | 1): void {
    if (this.lastPrivacyAmt > 0.08) return;
    // When peeking from the screen edge ("扒拉边"), tap/pat the screen edge in rhythm with typing!
    if (this.lastPeekAmt > 0.25) {
      if (side < 0) this.peekPatL = 1;
      else this.peekPatR = 1;
      this.bobSpring.kick(-0.32);
      return;
    }
    // Typing immediately ends laugh / 上掌下拳 combo and restores the keyboard & mouse!
    if (
      performance.now() < this.laughUntilMs ||
      this.pendingPalmStanceAfterLaugh ||
      this.palmStanceActive
    ) {
      this.pendingPalmStanceAfterLaugh = false;
      this.stopLaugh();
      if (this.palmStanceActive) {
        this.endPalmStance();
        this.laughAmt = 0;
        this.laughHandTravel = 0;
      }
    }
    this.bobSpring.kick(-0.56);
    if (side < 0) {
      this.leftTapStart = this.lastElapsed;
      this.leftLandedAt = -1;
      this.bothHandsOnKeys = true;
    } else {
      this.rightTapStart = this.lastElapsed;
      this.rightLandedAt = -1;
    }
    this.tmpLocal.copy(worldTarget);
    this.group.worldToLocal(this.tmpLocal);
    this.smLeanX = clamp(this.smLeanX * 0.52 + clamp(this.tmpLocal.x * 0.20, -0.28, 0.28), -0.30, 0.30);
  }

  public onTapZone(_zone: 'nose' | 'chin' | 'tail' | 'head' | 'body'): void {
    if (this.inFishingMode || this.lastPrivacyAmt > 0.08) return;
    // While edge-peeking, clicking Naiwa plays the exact same 1.8s laugh voice + smile eyes + laughing teeth as standing!
    if (this.lastPeekAmt > 0.2) {
      const nowMs = performance.now();
      this.peekGiggleStartMs = nowMs;
      this.peekGiggleUntilMs = nowMs + LAUGH_SECONDS * 1000;
      this.peekPatL = 0.85;
      this.peekPatR = 0.85;
      this.pokeAmt = 0.55;
      this.pokeSpring.kick(-1.1);
      this.bobSpring.kick(0.95);
      this.playLaughAudio(0.56);
      return;
    }
    // Clicking Naiwa plays 大笑 (1.8s) and immediately chains into 上掌下拳 (4.74s) while hiding keyboard & mouse!
    if (this.palmStanceActive) {
      this.endPalmStance();
    }
    this.pokeAmt = 0.75;
    this.pokeSpring.kick(-1.6);
    this.bobSpring.kick(1.2);
    this.pendingPalmStanceAfterLaugh = true;
    this.startLaugh();
  }

  private ensureStanceControllers(): void {
    if (this.stanceArms && this.stanceLegs) return;
    if (!this.rig || this.disposed) return;
    const rig = this.rig;
    // Temporarily snapshot & reset hips + 6 leg bones to rest pose so createStanceLegsFromDev
    // measures exact bind-pose pelvis/ankle/knee metrics even if initialized lazily after visibility.
    const legBones = [
      rig.bones.hips,
      rig.bones.leftUpperLeg,
      rig.bones.leftLowerLeg,
      rig.bones.leftFoot,
      rig.bones.rightUpperLeg,
      rig.bones.rightLowerLeg,
      rig.bones.rightFoot,
    ].filter((b): b is THREE.Bone => Boolean(b));
    const saved = legBones.map((b) => ({
      bone: b,
      pos: b.position.clone(),
      quat: b.quaternion.clone(),
    }));
    const savedHostPos = this.modelHost.position.clone();
    const savedHostScale = this.modelHost.scale.clone();
    const savedHostQuat = this.modelHost.quaternion.clone();
    for (const b of legBones) {
      const rest = rig.restPoses.get(b);
      if (rest) {
        b.position.copy(rest.restPos);
        b.quaternion.copy(rest.restQuat);
      }
    }
    this.modelHost.scale.setScalar(this.hostScale);
    this.modelHost.position.set(this.baseHostX, this.baseHostY, this.baseHostZ);
    this.modelHost.quaternion.identity();
    this.modelHost.updateMatrixWorld(true);
    try {
      if (!this.stanceArms) {
        this.stanceArms = createStanceArmsFromDev(rig, this.modelHost);
      }
      if (!this.stanceLegs) {
        this.stanceLegs = createStanceLegsFromDev(rig, this.modelHost);
      }
    } finally {
      for (const s of saved) {
        s.bone.position.copy(s.pos);
        s.bone.quaternion.copy(s.quat);
      }
      this.modelHost.position.copy(savedHostPos);
      this.modelHost.scale.copy(savedHostScale);
      this.modelHost.quaternion.copy(savedHostQuat);
      this.modelHost.updateMatrixWorld(true);
    }
  }

  private beginPalmStance(initialTime = 0): void {
    this.wristPaint?.loadTexture();
    this.ensureStanceControllers();
    if (!this.stanceArms || !this.stanceLegs) return;
    this.pendingPalmStanceAfterLaugh = false;
    this.palmStanceActive = true;
    this.palmStanceTime = initialTime;
    this.palmStanceLastNowMs = performance.now();
  }

  private endPalmStance(): void {
    const wasActive = this.palmStanceActive;
    this.palmStanceActive = false;
    this.palmStanceTime = 0;
    if (!wasActive) return;
    this.stanceArms?.reset();
    this.stanceArms?.apply(0);
    this.stanceLegs?.reset();
    if (this.stanceVolume) this.stanceVolume.value = 0;
    this.setStanceArmContour?.(0);
    if (this.laughArmColor) this.laughArmColor.value = 0;
    this.shapeLaughElbow?.(0);
    for (const shape of this.stanceArmShapes) {
      shape.weights[shape.palm] = 0;
      if (shape.gather !== undefined) shape.weights[shape.gather] = 0;
    }
    this.footShadow?.scale.set(1, 1, 1);
  }

  private cancelActionCombo(): void {
    this.pendingPalmStanceAfterLaugh = false;
    this.stopLaugh();
    this.endPalmStance();
    this.laughAmt = 0;
    this.laughHandTravel = 0;
    this.smileEye = 0;
    this.laughJaw = 0;
    this.laughPulse = 0;
    this.shapeLaughElbow?.(0);
    if (this.laughArmColor) this.laughArmColor.value = 0;
    if (this.mouseArm?.digits) this.mouseArm.digits.cradle = 0;
    if (this.keyboardArm?.digits) this.keyboardArm.digits.cradle = 0;
  }

  private playLaughAudio(gain = 0.56): void {
    const vol = catAudio.getExternalSfxVolume();
    if (vol <= 0.001) {
      if (this.laughAudio && !this.laughAudio.paused) {
        this.laughAudio.pause();
        this.laughAudio.currentTime = 0;
      }
      return;
    }
    if (!this.laughAudio) {
      this.laughAudio = new Audio(naiwaLaughAudioUrl);
      this.laughAudio.preload = 'auto';
    }
    this.laughAudio.volume = clamp(gain * vol, 0, 1);
    this.laughAudio.pause();
    this.laughAudio.currentTime = 0;
    void this.laughAudio.play().catch(() => {});
  }

  private startLaugh(): void {
    const nowMs = performance.now();
    this.laughStartAtMs = nowMs;
    this.laughUntilMs = nowMs + LAUGH_SECONDS * 1000;
    this.lastLaughSample = 0;
    this.laughPhase = 0;
    this.playLaughAudio(0.56);
  }

  private stopLaugh(): void {
    this.laughUntilMs = -10000;
    if (this.laughAudio && !this.laughAudio.paused) {
      this.laughAudio.pause();
      this.laughAudio.currentTime = 0;
    }
  }

  private startLoading(): void {
    this.loading = true;
    const texLoader = new THREE.TextureLoader();
    const loadTex = (url: string): Promise<THREE.Texture | null> =>
      texLoader.loadAsync(url).catch(() => null);

    const shell: EyeShellEntry[] = Array.isArray(naiwaEyeShellData)
      ? (naiwaEyeShellData as EyeShellEntry[])
      : [];
    const eyePatchPromise = loadTex(naiwaEyeIrisUrl);
    const irisBedPromise = loadTex(naiwaEyeLayersUrl);
    const eyeDepthPromise = loadTex(naiwaEyeDepthUrl);
    const domeNormalsPromise = loadTex(naiwaEyeNormalsUrl);

    void (async () => {
      try {
        const [{ rig }, eyePatch, irisBed, eyeDepth, domeNormals] = await Promise.all([
          loadGlbModel(NAIWA_GLB_URL, {
            isCancelled: () => this.disposed,
            materialTuning: false,
          }),
          eyePatchPromise,
          irisBedPromise,
          eyeDepthPromise,
          domeNormalsPromise,
        ]);

        if (this.disposed) {
          disposeGlbObject(rig.scene);
          eyePatch?.dispose();
          irisBed?.dispose();
          eyeDepth?.dispose();
          domeNormals?.dispose();
          return;
        }
        if (!rig.viewerLeftArm || !rig.viewerRightArm) {
          throw new Error('Missing viewer arm chains in Naiwa GLB');
        }
        this.rig = rig;
        this.shapeLaughElbow = installLaughElbowFromDev(rig.scene, null);
        this.setStanceArmContour = installStanceArmContourFromDev(rig.scene, null);
        this.modelHost.add(rig.scene);
        this.modelHost.updateMatrixWorld(true);
        this.accessoryFit = this.buildHeadAccessoryFit(rig);

        // Warm sunny clay materials calibrated for KuroCat's NoToneMapping renderer (ZERO leg clipping!)
        const seen = new Set<THREE.Material>();
        rig.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh || !m.material) return;
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) {
            if (!mat || seen.has(mat)) continue;
            seen.add(mat);
            if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = mat as THREE.MeshStandardMaterial;
              std.roughness = Math.max(std.roughness, 0.72);
              std.metalness = 0.0;
              std.envMapIntensity = 0;
              // Base emissive value overridden per-pixel in <emissivemap_fragment> to mask oral cavity cleanly
              std.emissive.setRGB(1, 1, 1);
              std.emissiveIntensity = 0.24;
            }
            mat.clippingPlanes = [];
            mat.needsUpdate = true;
          }
        });

        // Exact 5189 shader-hook installation order (face -> stance DQ/fist -> wrist paint -> laugh arm color)
        if (shell.length >= 2) {
          this.face = createNaiwaFaceFromDev(rig.scene, shell, {
            patch: eyePatch,
            irisBed,
            eyeDepth,
            domeNormals,
          });
        } else {
          eyePatch?.dispose();
          irisBed?.dispose();
          eyeDepth?.dispose();
          domeNormals?.dispose();
        }
        this.stanceVolume = setupStanceVolumeFromDev(rig.scene);
        this.wristPaint = installStanceWristPaintFromDev(rig.scene, this.stanceVolume);
        this.laughArmColor = installLaughArmColorFromDev(rig.scene);

        // Yield 1 animation frame during silent background preload so the active cat stays locked at 60fps
        if (!this.visible) {
          await yieldAnimationFrame();
          if (this.disposed) return;
        }

        this.mouseArm = new DeskArm(rig, rig.viewerLeftArm, this.modelHost, -1);
        this.keyboardArm = new DeskArm(rig, rig.viewerRightArm, this.modelHost, 1);
        this.stanceArmShapes = [];
        for (const mesh of rig.morphMeshes) {
          const palm = mesh.morphTargetDictionary?.NaiwaPalmStanceArms;
          const gather = mesh.morphTargetDictionary?.NaiwaPalmGatherArms;
          if (palm !== undefined && mesh.morphTargetInfluences) {
            this.stanceArmShapes.push({ weights: mesh.morphTargetInfluences, palm, gather });
          }
        }

        this.calibratedLayout = null;
        if (!this.laughAudio) {
          this.laughAudio = new Audio(naiwaLaughAudioUrl);
          this.laughAudio.preload = 'none';
        }

        // Pre-compile WebGL shaders asynchronously & warm GPU textures BEFORE revealing Naiwa!
        const extraTextures = [eyePatch, irisBed, eyeDepth, domeNormals].filter(
          (t): t is THREE.Texture => Boolean(t),
        );
        if (this.host.warmupGpu) {
          await this.host.warmupGpu(this.group, this.lightGroup, extraTextures);
          if (this.disposed) return;
        }

        this.ready = true;
        this.loading = false;
        this.group.visible = this.visible;
        this.lightGroup.visible = this.visible;
        this.host.onLoaded?.();
        (window as unknown as Record<string, unknown>).__kurocatNaiwa5189Ready = true;

        // Only pre-build rarely-triggered 上掌下拳 stance controllers when Naiwa is actively shown
        if (this.visible) {
          this.stanceIdleTimer = window.setTimeout(() => {
            this.stanceIdleTimer = null;
            if (!this.disposed && this.visible) {
              this.ensureStanceControllers();
            }
          }, 220);
        }
      } catch (err) {
        this.loading = false;
        this.failed = true;
        console.warn('[KuroCat Dev] Could not load 5189 Naiwa GLB:', err);
      }
    })();
  }

  /**
   * Exact 5189 `applyPoseLayout('full')` calibration in KuroCat world space:
   * aligns keyboard & mouse directly to Naiwa's authored fingertip & palm contacts
   * at waist height so BOTH yellow legs & BOTH webbed frog feet stand 100% visible below!
   */
  private calibrateDeskPlacement(): void {
    if (!this.rig || !this.mouseArm || !this.keyboardArm) return;
    const desk = this.host.desk;
    const layoutId = desk.getLayoutId();
    this.calibratedLayout = layoutId;
    this.refreshMouseSwitches();
    this.boardHomeId = desk.resolveKey(0x41)?.spec.id ?? desk.resolveKey(0x46)?.spec.id ?? 'a';

    // Ensure modelHost world matrix reflects standing base position before sampling rest contacts
    this.modelHost.scale.setScalar(this.hostScale);
    this.modelHost.position.set(this.baseHostX, this.baseHostY, this.baseHostZ);
    this.group.parent?.updateMatrixWorld(true);
    this.modelHost.updateMatrixWorld(true);

    const worldScale = this.modelHost.getWorldScale(this.tmpLocal).x;
    const hostOrigin = this.modelHost.localToWorld(this.tmpOrigin.set(0, 0, 0)).clone();
    const fingerWorld = this.modelHost.localToWorld(this.keyboardArm.contacts.finger.rest.clone());
    const heelWorld = this.modelHost.localToWorld(this.mouseArm.contacts.palm.rest.clone());

    // Sample unshifted desk at DESK_SCALE
    const savedMousePos = desk.mouseGroup.position.clone();
    desk.deskGroup.scale.setScalar(this.deskScale);
    desk.deskGroup.position.set(0, 0, 0);
    desk.boardGroup.position.set(0.24, 0.015, 1.08);
    desk.deskGroup.updateMatrixWorld(true);

    const keyC = desk.keyTopWorld('c', new THREE.Vector3());
    const keyF = desk.keyTopWorld('f', new THREE.Vector3());
    const keyJ = desk.keyTopWorld('j', new THREE.Vector3());
    const homeCenterX = (keyF.x + keyJ.x) * 0.5;
    this.boardOffsetX = (hostOrigin.x + 0.024 * worldScale - homeCenterX) / this.deskScale;
    this.boardOffsetZ = (fingerWorld.z - keyC.z + worldScale * 0.207) / this.deskScale;

    const mouseW = desk.mouseTopWorld(new THREE.Vector3());
    this.mouseOffsetX = (heelWorld.x - mouseW.x) / this.deskScale;
    this.mouseOffsetZ = (heelWorld.z - mouseW.z + worldScale * 0.053 - 0.065) / this.deskScale;

    // Apply tentative offsets to verify bezel separation (exact 5189 formula)
    desk.boardGroup.position.set(0.24 + this.boardOffsetX, 0.015, 1.08 + this.boardOffsetZ);
    desk.mouseGroup.position.set(
      savedMousePos.x + this.mouseOffsetX,
      savedMousePos.y,
      savedMousePos.z + this.mouseOffsetZ,
    );
    desk.deskGroup.updateMatrixWorld(true);

    const pitch = layoutId === '108' ? 0.122 : layoutId === '98' ? 0.134 : 0.150;
    const width = getKeyboardLayout(layoutId).totalUnits * pitch + 0.14;
    const edge = desk.boardGroup.localToWorld(new THREE.Vector3(-width / 2, 0, 0));
    const separation = Math.max(0, desk.mouseTopWorld(new THREE.Vector3()).x + 0.10 - edge.x);
    this.mouseOffsetX -= separation / this.deskScale;
    this.deskY = fingerWorld.y - keyC.y;

    // Restore mouse position before per-frame syncDeskTransform applies final offset
    desk.mouseGroup.position.copy(savedMousePos);
    this.mouseArm.restart();
    this.keyboardArm.restart();
  }

  /** Called right after `desk.update(...)` inside `KuroCatEngine3D` every frame when Naiwa is active. */
  public syncDeskTransform(deskHopY: number, peek: number): boolean {
    if (this.disposed || !this.visible || this.inFishingMode || !this.rig || !this.mouseArm || !this.keyboardArm) {
      return false;
    }
    const desk = this.host.desk;
    const layoutId = desk.getLayoutId();
    if (this.calibratedLayout !== layoutId) {
      this.calibrateDeskPlacement();
    }

    desk.deskGroup.scale.setScalar(this.deskScale);
    desk.deskGroup.position.set(0, this.deskY + deskHopY - peek * 1.65, 0);
    desk.boardGroup.position.set(0.24 + this.boardOffsetX, 0.015, 1.08 + this.boardOffsetZ);

    // 5217 mouse travel outward arc extension (kept cleanly within arm reach on 108 full-size)
    if (layoutId !== 'macbook') {
      const homeX = layoutId === '108' ? -1.42 : layoutId === '98' ? -1.33 : -1.16;
      const outward = Math.min(0, desk.mouseGroup.position.x - homeX);
      if (layoutId !== '108') {
        desk.mouseGroup.position.x += 1.8 * outward;
      }
    }
    desk.mouseGroup.position.x += this.mouseOffsetX;
    desk.mouseGroup.position.z += this.mouseOffsetZ;
    desk.deskGroup.updateMatrixWorld(true);
    return true;
  }

  /**
   * Full expressive 3D Fishing Mode driver for Naiwa inside the sailboat:
   * - Stands solidly ON TOP of the teak boat deck (both webbed frog feet visible!).
   * - Viewer-right hand firmly grips the cork fishing rod handle; viewer-left hand grips & cranks
   *   the live revolving spinning-reel knob (zero lag!).
   * - Full phase choreography: gentle boat sway, charge lean-back, cast whip, bobber eye tracking,
   *   bite alert jolt, intense reeling pull & crank torque, celebratory caught-item cradle with
   *   curved smile eyes + laughing teeth, disappointed escaped sigh, and privacy eye-cover!
   */
  public updateFishingPose(fishing: Character3DFishingState): void {
    if (this.disposed) return;
    if (!fishing.active) {
      if (this.inFishingMode) {
        this.inFishingMode = false;
        this.stopLaugh();
        this.fishingCatchSmile = 0;
        this.fishingCatchJaw = 0;
        this.fishingPitchSm = 0;
        this.fishingYawSm = 0;
        this.fishingRollSm = 0;
        if (this.footShadow) this.footShadow.visible = true;
        this.modelHost.scale.setScalar(this.hostScale);
        this.modelHost.position.set(this.baseHostX, this.baseHostY, this.baseHostZ);
        this.modelHost.updateMatrixWorld(true);
        this.calibratedLayout = null;
        this.mouseArm?.restart();
        this.keyboardArm?.restart();
      }
      return;
    }
    if (!this.visible) return;

    if (!this.rig || !this.mouseArm || !this.keyboardArm) {
      if (!this.loading && !this.failed) this.startLoading();
      return;
    }

    const dt = clamp(fishing.dt || 1 / 60, 0.001, 0.05);
    this.lastElapsed = fishing.elapsed;
    this.lastPrivacyAmt = clamp(fishing.privacyAmt, 0, 1);
    const rig = this.rig;

    if (
      (fishing.privacyAmt > 0.1 || catAudio.getExternalSfxVolume() <= 0.001) &&
      this.laughAudio &&
      !this.laughAudio.paused
    ) {
      this.laughAudio.pause();
      this.laughAudio.currentTime = 0;
    }

    if (!this.inFishingMode) {
      this.inFishingMode = true;
      this.prevFishingPhase = fishing.phase;
      this.cancelActionCombo();
      this.fishingBlinkNextAt = fishing.elapsed + 2.4;
      this.fishingBlinkTimer = -1;
      this.fishingCatchSmile = 0;
      this.fishingCatchJaw = 0;
      this.mouseArm.restart();
      this.keyboardArm.restart();
    }

    if (this.footShadow) this.footShadow.visible = false;

    // Phase-accumulated clocks (NEVER elapsed * dynamicFreq!)
    const isReeling = fishing.phase === 'reeling' || fishing.phase === 'auto_reeling';
    const isCaught = fishing.phase === 'caught';
    if (isCaught && this.prevFishingPhase !== 'caught' && fishing.privacyAmt < 0.1) {
      // Play Naiwa's own joyful laugh audio on catch instead of cat meow!
      this.playFishingCatchLaugh();
    }
    this.prevFishingPhase = fishing.phase;
    const breathFreq = isReeling ? 3.8 : isCaught ? 4.4 : 1.75;
    this.breathPhase = (this.breathPhase + dt * breathFreq) % TWO_PI;
    this.swayPhase = (this.swayPhase + dt * 1.1) % TWO_PI;
    if (isCaught) {
      this.fishingCelebratePhase = (this.fishingCelebratePhase + dt * 6.8) % TWO_PI;
    }

    // Stand squarely ON TOP of the sailboat teak deck (deck Y = -0.01) so both webbed feet sit flush!
    const breath = Math.sin(this.breathPhase);
    const fishingScale = 1.04;
    const catchHopY = isCaught ? fishing.caughtHop * 0.45 : 0;
    this.modelHost.scale.setScalar(fishingScale);
    this.modelHost.position.set(
      0.0,
      -0.02 + breath * 0.004 + catchHopY,
      0.07,
    );
    this.modelHost.updateMatrixWorld(true);

    // Natural blinking during calm fishing phases
    if (
      fishing.privacyAmt < 0.1 &&
      !isCaught &&
      fishing.phase !== 'bite' &&
      fishing.elapsed >= this.fishingBlinkNextAt &&
      this.fishingBlinkTimer < 0
    ) {
      this.fishingBlinkTimer = 0;
      this.fishingBlinkNextAt = fishing.elapsed + 3.4 + Math.random() * 3.4;
    }
    let blinkAmt = 0;
    if (this.fishingBlinkTimer >= 0) {
      this.fishingBlinkTimer += dt;
      const p = this.fishingBlinkTimer / 0.16;
      if (p >= 1) {
        this.fishingBlinkTimer = -1;
      } else {
        blinkAmt = Math.sin(p * Math.PI);
      }
    }

    // Expressive torso & head choreography per fishing phase
    let goalPitch = 0.04;
    let goalYaw = 0;
    let goalRoll = Math.sin(this.swayPhase) * 0.022;
    let goalSmile = 0;
    let goalJaw = 0;
    let extraLid = 0;

    if (fishing.privacyAmt > 0.08) {
      goalPitch = 0.14;
      goalYaw = 0;
      goalRoll = 0;
    } else if (fishing.phase === 'charging') {
      goalPitch = -0.18 - fishing.chargePower * 0.28;
      goalYaw = -0.14 * fishing.chargePower;
      goalRoll = -0.08 * fishing.chargePower;
    } else if (fishing.phase === 'casting') {
      const whip = Math.sin(clamp(fishing.phaseTime * 2.4, 0, 1) * Math.PI);
      goalPitch = 0.32 * whip;
      goalYaw = 0.16 * whip;
      goalRoll = 0.07 * whip;
    } else if (fishing.phase === 'waiting') {
      goalPitch = 0.06 + breath * 0.016;
      goalYaw = 0.05 + Math.sin(this.swayPhase * 0.6) * 0.028;
      goalRoll = Math.sin(this.swayPhase) * 0.026;
    } else if (fishing.phase === 'bite') {
      goalPitch = -0.08 + Math.sin(fishing.strugglePhase) * 0.045;
      goalYaw = 0.10;
      goalRoll = Math.sin(fishing.strugglePhase * 1.5) * 0.05;
      goalJaw = 0.32; // surprised open-mouth gasp!
    } else if (isReeling) {
      const heave = Math.sin(fishing.strugglePhase) * 0.075;
      const crankTorque = Math.sin(fishing.reelSpinPhase) * 0.055;
      goalPitch = (fishing.onFish ? -0.24 : 0.16) + heave;
      goalYaw = -0.08 + crankTorque;
      goalRoll = (fishing.onFish ? -0.11 : 0.11) + Math.sin(fishing.strugglePhase * 0.85) * 0.055;
      goalJaw = fishing.onFish ? 0.18 : 0.05;
    } else if (isCaught) {
      const joyWave = Math.sin(this.fishingCelebratePhase);
      goalPitch = -0.06 + joyWave * 0.09;
      goalYaw = Math.sin(this.fishingCelebratePhase * 0.5) * 0.14;
      goalRoll = joyWave * 0.095;
      goalSmile = 1.0;
      goalJaw = 0.56 + 0.30 * Math.abs(joyWave);
    } else if (fishing.phase === 'escaped') {
      goalPitch = 0.20;
      goalYaw = 0.04;
      goalRoll = -0.06;
      extraLid = 0.48;
    }

    this.fishingPitchSm += (goalPitch - this.fishingPitchSm) * approach(12, dt);
    this.fishingYawSm += (goalYaw - this.fishingYawSm) * approach(10, dt);
    this.fishingRollSm += (goalRoll - this.fishingRollSm) * approach(12, dt);
    this.fishingCatchSmile += (goalSmile - this.fishingCatchSmile) * approach(12, dt);
    this.fishingCatchJaw += (goalJaw - this.fishingCatchJaw) * approach(18, dt);

    // Track bobber / plunging bite / caught fish with Naiwa's paired eyes + gentle head follow
    this.modelHost.worldToLocal(this.tmpLocal.copy(fishing.lookTargetWorld));
    const desiredEyeX = isCaught ? 0 : clamp(this.tmpLocal.x * 0.95, -0.88, 0.88);
    const desiredEyeY = isCaught ? 0 : clamp((this.tmpLocal.y - 1.65) * 0.42, -0.82, 0.42);
    this.smEyeX += (desiredEyeX - this.smEyeX) * approach(20, dt);
    this.smEyeY += (desiredEyeY - this.smEyeY) * approach(20, dt);

    resetBoneToRest(rig, rig.bones.hips);
    resetBoneToRest(rig, rig.bones.spine);
    resetBoneToRest(rig, rig.bones.chest);
    resetBoneToRest(rig, rig.bones.neck);
    resetBoneToRest(rig, rig.bones.head);

    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.spine,
      this.fishingPitchSm * 0.52,
      this.fishingYawSm * 0.45,
      this.fishingRollSm * 0.45,
    );
    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.chest,
      this.fishingPitchSm * 0.48,
      this.fishingYawSm * 0.55,
      this.fishingRollSm * 0.55,
    );
    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.neck,
      -this.smEyeY * 0.14 + this.fishingPitchSm * 0.18,
      this.smEyeX * 0.20 + this.fishingYawSm * 0.35,
      this.fishingRollSm * 0.30,
    );
    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.head,
      -this.smEyeY * 0.22 + this.fishingPitchSm * 0.22 + fishing.privacyAmt * 0.18,
      this.smEyeX * 0.28 + this.fishingYawSm * 0.35,
      this.fishingRollSm * 0.45,
    );

    // Update paired eyes, curved smile eyelids, and wide-open laughing teeth shader!
    const lidClose = clamp(
      Math.max(blinkAmt, extraLid, fishing.privacyAmt * 0.99, this.fishingCatchSmile),
      0,
      1,
    );
    const focus = clamp(1 - Math.max(this.fishingCatchSmile, fishing.privacyAmt), 0, 1);
    this.face?.update(
      this.smEyeX * focus,
      this.smEyeY * focus,
      lidClose,
      clamp(this.fishingCatchJaw * (1 - fishing.privacyAmt), 0, 1),
      0,
      focus,
      this.fishingCatchSmile * (1 - fishing.privacyAmt),
    );

    this.modelHost.updateWorldMatrix(true, true);

    // Pose BOTH arms with fast zero-lag IK tracking!
    // During password privacy mode, Naiwa only closes its eyes and keeps both hands calmly stationary.
    if (fishing.privacyAmt > 0.08 && isCaught) {
      for (const arm of [this.mouseArm, this.keyboardArm]) {
        const s = arm.side;
        this.tmpTarget.set(s * 0.44, 0.92, 0.24);
        this.modelHost.localToWorld(this.tmpTarget);
        arm.digits?.relax(fishing.privacyAmt, dt);
        arm.pose(this.tmpTarget, 'palm', -0.22, 0, -s * 0.14, 0, dt, 0, false, true);
      }
      return;
    }
    if (isCaught && fishing.privacyAmt <= 0.08) {
      // Both cupped caramel hands reach forward to cradle the leaping caught fish / prize!
      this.mouseArm.digits?.cradleCatch(dt);
      this.mouseArm.pose(fishing.leftHandWorld, 'palm', 0.62, 0.24, 0.72, 0.35, dt, 0, false, true);
      this.keyboardArm.digits?.cradleCatch(dt);
      this.keyboardArm.pose(fishing.rightHandWorld, 'palm', 0.62, -0.24, -0.72, 0.35, dt, 0, false, true);
      return;
    }

    // Active fishing grip:
    // - Viewer-left hand (mouseArm, side -1) pinches & cranks the live revolving pink spinning-reel knob!
    // - Viewer-right hand (keyboardArm, side +1) firmly wraps around the visible cork/rod foregrip!
    this.mouseArm.digits?.gripCrank(dt);
    this.mouseArm.pose(fishing.leftHandWorld, 'palm', 0.18, 0.16, 0.44, 0, dt, 0, false, true);

    this.keyboardArm.digits?.gripRod(dt);
    this.keyboardArm.pose(fishing.rightHandWorld, 'palm', 0.24, -0.18, -0.52, 0, dt, 0, false, true);
  }

  private playFishingCatchLaugh(): void {
    const vol = catAudio.getExternalSfxVolume();
    if (vol <= 0.001) return;
    if (!this.laughAudio) {
      this.laughAudio = new Audio(naiwaLaughAudioUrl);
      this.laughAudio.preload = 'auto';
    }
    this.laughAudio.volume = clamp(0.52 * vol, 0, 1);
    this.laughAudio.pause();
    this.laughAudio.currentTime = 0;
    void this.laughAudio.play().catch(() => {});
  }

  public update(state: Character3DFrameState): boolean {
    if (this.disposed || !this.visible) return false;
    if (!this.rig || !this.mouseArm || !this.keyboardArm) {
      if (!this.loading && !this.failed) this.startLoading();
      return false;
    }
    if (this.inFishingMode) {
      this.inFishingMode = false;
      this.calibratedLayout = null;
      if (this.footShadow) this.footShadow.visible = true;
    }

    const dt = clamp(state.dt || 1 / 60, 0.001, 0.05);
    this.lastElapsed = state.elapsed;
    const rig = this.rig;
    const peek = clamp(state.peekAmt, 0, 1);
    this.lastPeekAmt = peek;
    this.lastPrivacyAmt = clamp(state.privacyAmt, 0, 1);
    this.peekPatL = Math.max(0, this.peekPatL - dt * 5.2);
    this.peekPatR = Math.max(0, this.peekPatR - dt * 5.2);
    if (state.privacyAmt <= 0.08 && peek > 0.25 && (state.mouseLeftDown || state.mouseRightDown)) {
      this.peekPatL = Math.max(this.peekPatL, 0.7);
    }

    // Reset stance arm overrides cleanly before computing this frame's base pose (exact 5189 order)
    this.stanceArms?.reset();

    if (state.privacyAmt > 0.08) {
      this.cancelActionCombo();
      this.peekGiggleUntilMs = -10000;
    } else if (peek > 0.15) {
      // Only cancel an active standing combo when entering Edge-Peek — NEVER kill peek-click laughAudio!
      if (
        this.pendingPalmStanceAfterLaugh ||
        this.palmStanceActive ||
        performance.now() < this.laughUntilMs ||
        this.laughAmt > 0.001 ||
        this.laughHandTravel > 0.001
      ) {
        this.cancelActionCombo();
      }
    }
    if (peek <= 0.15) {
      this.peekGiggleUntilMs = -10000;
    }
    if ((state.privacyAmt > 0.1 || catAudio.getExternalSfxVolume() <= 0.001) && this.laughAudio && !this.laughAudio.paused) {
      this.laughAudio.pause();
      this.laughAudio.currentTime = 0;
    }

    // Optional browser-dev deterministic preview hook (?naiwaAction=laugh|stance|combo; never runs in Tauri exe)
    if (this.devPreviewAction === 'combo' && !this.devComboTriggered) {
      this.devComboTriggered = true;
      this.onTapZone('body');
    }

    // Track whether viewer-left hand returned to mouse vs both hands on keyboard
    if (state.privacyAmt <= 0.08) {
      if (state.leftPawMode === 'mouse' || state.mouseLeftDown || state.mouseRightDown) {
        this.bothHandsOnKeys = false;
      } else if (state.leftPawMode === 'key') {
        this.bothHandsOnKeys = true;
      }
    }

    // Wall-clock synced 大笑 (1.80s) -> immediate 上掌下拳 (4.74s) combo state machine
    const nowMs = performance.now();
    let laughingNow = nowMs < this.laughUntilMs;
    if (this.devPreviewAction === 'laugh') {
      laughingNow = true;
      this.pendingPalmStanceAfterLaugh = false;
      this.endPalmStance();
    } else if (this.devPreviewAction === 'stance') {
      laughingNow = false;
      this.pendingPalmStanceAfterLaugh = false;
      if (!this.palmStanceActive) this.beginPalmStance(1.35);
      this.palmStanceTime = 1.35;
      this.palmStanceLastNowMs = nowMs;
    } else {
      if (!laughingNow && this.pendingPalmStanceAfterLaugh) {
        this.beginPalmStance(0);
      }
      if (this.palmStanceActive) {
        const stanceDt = clamp((nowMs - this.palmStanceLastNowMs) * 0.001, 0, 0.06);
        this.palmStanceLastNowMs = nowMs;
        this.palmStanceTime += stanceDt;
        if (this.palmStanceTime >= PALM_STANCE_DURATION) {
          this.endPalmStance();
        }
      }
    }

    // Exact 5189 polish-v2 stance envelope & morph weights
    const smooth = THREE.MathUtils.smoothstep;
    const tStance = this.palmStanceActive ? this.palmStanceTime : 0;
    const stance = this.palmStanceActive ? smooth(tStance, 0.14, 0.82) * (1 - smooth(tStance, 3.90, 4.72)) : 0;
    const step = this.palmStanceActive ? smooth(tStance, 0.26, 0.70) * (1 - smooth(tStance, 4.02, 4.65)) : 0;
    const palm = this.palmStanceActive ? smooth(tStance, 0.13, 0.69) * (1 - smooth(tStance, 3.90, 4.65)) : 0;
    if (this.stanceVolume) this.stanceVolume.value = Math.max(stance, palm);
    this.setStanceArmContour?.(palm);
    const gather = this.palmStanceActive
      ? 0.42 * smooth(tStance, 0.04, 0.16) * (1 - smooth(palm, 0.01, 0.22)) * (1 - smooth(tStance, 3.90, 4.65))
      : 0;
    for (const shape of this.stanceArmShapes) {
      shape.weights[shape.palm] = palm;
      if (shape.gather !== undefined) shape.weights[shape.gather] = gather;
    }

    // Smooth belly-laugh envelope (rapid smooth decay during laugh -> stance handoff!)
    if (this.devPreviewAction === 'laugh') {
      this.laughHandTravel = 1;
      this.laughAmt = 1;
    } else if (this.devPreviewAction === 'stance') {
      this.laughHandTravel = 0;
      this.laughAmt = 0;
    } else {
      const travelRate = laughingNow ? dt / 0.46 : this.palmStanceActive ? -dt / 0.18 : -dt / 0.42;
      this.laughHandTravel = clamp(this.laughHandTravel + travelRate, 0, 1);
      this.laughAmt += ((laughingNow ? 1 : 0) - this.laughAmt) * approach(this.palmStanceActive ? 14 : 7.5, dt);
      if (!laughingNow && this.laughAmt < 0.004) this.laughAmt = 0;
    }

    const laughElapsed =
      this.devPreviewAction === 'laugh'
        ? 0.52
        : laughingNow
          ? Math.max(0, (nowMs - this.laughStartAtMs) * 0.001)
          : this.lastLaughSample;
    const sample =
      this.devPreviewAction === 'laugh'
        ? 0.52
        : laughingNow && this.laughAudio && !this.laughAudio.paused && this.laughAudio.readyState >= 2
          ? this.laughAudio.currentTime
          : laughElapsed;
    const syllable = laughingNow ? laughOpening(sample) : 0;
    this.smileEye =
      this.devPreviewAction === 'stance'
        ? 0
        : laughingNow
          ? laughEyeClosure(sample)
          : Math.max(0, this.smileEye - dt / 0.13);
    if (this.devPreviewAction === 'laugh') {
      this.laughJaw = syllable;
      this.laughPulse = syllable * 0.55;
      this.laughPhase = 1.55;
    } else if (this.devPreviewAction === 'stance') {
      this.laughJaw = 0;
      this.laughPulse = 0;
    } else {
      this.laughJaw += (syllable - this.laughJaw) * approach(syllable > this.laughJaw ? 40 : 24, dt);
      this.laughPulse += (this.laughJaw - this.laughPulse) * approach(9, dt);
    }

    // Hide 3D keyboard & mouse throughout 大笑 -> 上掌下拳 and while knitting the Santa Hat!
    const hideDeskForAction =
      laughingNow ||
      this.pendingPalmStanceAfterLaugh ||
      this.palmStanceActive ||
      this.laughAmt > 0.02 ||
      this.laughHandTravel > 0.02;
    const knitHideDesk =
      !hideDeskForAction && peek < 0.15 && state.privacyAmt <= 0.08 && state.knitAmt > 0.04;
    if (hideDeskForAction || knitHideDesk) {
      this.host.desk.deskGroup.visible = false;
    }

    const anyTyping = !hideDeskForAction && (state.leftPawMode === 'key' || state.rightPawMode === 'key');
    this.smTyping += ((anyTyping ? 1 : 0) - this.smTyping) * approach(7.0, dt);

    // Strictly phase-accumulated clocks (NEVER elapsed * dynamicFreq!)
    const breathFreq = mix(1.9, 1.0, state.sleepAmt) + this.smTyping * 0.75 + this.laughAmt * 3.0;
    this.breathPhase = (this.breathPhase + dt * breathFreq) % TWO_PI;
    this.swayPhase = (this.swayPhase + dt * 1.15) % TWO_PI;
    if (this.laughAmt > 0.01 && this.devPreviewAction !== 'laugh') {
      const phaseDt = laughingNow ? Math.max(0, sample - this.lastLaughSample) : dt;
      this.laughPhase = (this.laughPhase + (phaseDt * TWO_PI) / 2.32) % TWO_PI;
    }
    this.lastLaughSample = sample;

    this.pokeAmt = Math.max(0, this.pokeAmt - dt * 1.35);
    this.smLeanX += (0 - this.smLeanX) * approach(3.2, dt);

    const bob = this.bobSpring.step(0, dt);
    const pokeWobble = this.pokeSpring.step(0, dt);

    // Smoothly frame & center Naiwa inside KuroCat's 420x440 transparent window during 大笑, 上掌下拳, and Edge-Peek!
    const breath = Math.sin(this.breathPhase);
    const invRootScale = 1 / Math.max(0.25, state.rootScale || 0.9);
    const laughCenter = clamp(Math.max(this.laughAmt, this.laughHandTravel), 0, 1);
    const centerMix = Math.max(laughCenter, stance);
    const targetWorldX = mix(0.06, 0.22, stance);
    const centerOffsetX = (targetWorldX - state.rootPos.x) * invRootScale;
    const actionScale = mix(mix(this.hostScale, 1.34, laughCenter), 1.24, stance);
    const actionX = mix(this.baseHostX, centerOffsetX, centerMix);
    const actionY =
      mix(mix(this.baseHostY, -0.54, laughCenter), -0.44, stance) +
      (breath * 0.003 + pokeWobble * 0.008 + bob * 0.006) * (1 - stance);
    const peekScale = 1.24;
    const peekHostY = -0.60 + breath * 0.012 + bob * 0.014 + pokeWobble * 0.012;
    const curScale = mix(actionScale, peekScale, peek);
    const curX = mix(actionX, this.baseHostX, peek);
    const curY = mix(actionY, peekHostY, peek);
    const curZ = mix(this.baseHostZ, -0.02, peek);

    this.modelHost.scale.setScalar(curScale);
    this.modelHost.position.set(curX, curY, curZ);
    this.modelHost.updateMatrixWorld(true);
    if (this.footShadow) {
      this.footShadow.visible = peek < 0.2;
      this.footShadow.scale.set(mix(1.0, 1.52, step), mix(1.0, 1.18, step), 1);
    }

    // Gaze & eyes: rotate screen cursor vector into Naiwa's head frame when tilted sideways in Edge-Peek!
    const knitAmt = !hideDeskForAction && peek < 0.15 && state.privacyAmt <= 0.08 ? clamp(state.knitAmt, 0, 1) : 0;
    const knitGlance = clamp(state.knitGlanceAmt, 0, 1);
    const knitFocus = knitAmt * (1 - knitGlance);
    const rawLookX = this.palmStanceActive ? 0 : clamp(state.lookX, -1, 1);
    const rawLookY = this.palmStanceActive ? 0 : clamp(state.lookY, -1, 1);
    const cosRoot = Math.cos(-state.rootRot.z);
    const sinRoot = Math.sin(-state.rootRot.z);
    let lookX = clamp(rawLookX * cosRoot - rawLookY * sinRoot, -1, 1);
    let lookY = clamp(rawLookX * sinRoot + rawLookY * cosRoot, -1, 1);
    if (knitAmt > 0.01) {
      const knitEyeX = Math.sin(state.knitPhase) * 0.10 * (1 - knitGlance);
      const knitEyeY = mix(-0.56, 0.16, knitGlance);
      lookX = mix(lookX, knitEyeX, knitAmt);
      lookY = mix(lookY, knitEyeY, knitAmt);
    }
    this.smEyeX += (lookX - this.smEyeX) * approach(25, dt);
    this.smEyeY += (lookY - this.smEyeY) * approach(25, dt);
    const targetLookX = lookX * mix(0.16, 0.24, peek);
    const targetLookY = this.palmStanceActive
      ? -0.02
      : mix(
          lookY * mix(0.16, 0.22, peek) - (anyTyping ? 0.16 : 0.04) * (1 - peek),
          mix(-0.22, 0.06, knitGlance),
          knitAmt,
        );
    this.smLookX += (targetLookX - this.smLookX) * approach(6.5, dt);
    this.smLookY += (targetLookY - this.smLookY) * approach(6.5, dt);

    // Reset spine/head chain cleanly before stanceLegs & CharacterSpaceBoneRotator
    resetBoneToRest(rig, rig.bones.hips);
    resetBoneToRest(rig, rig.bones.spine);
    resetBoneToRest(rig, rig.bones.chest);
    resetBoneToRest(rig, rig.bones.neck);
    resetBoneToRest(rig, rig.bones.head);
    if (this.palmStanceActive) {
      this.stanceLegs?.apply(stance, step);
    }

    const pawKeys = this.host.getPawKeyIds();
    if (pawKeys.left) this.leftLastKeyId = pawKeys.left;
    if (pawKeys.right) this.rightLastKeyId = pawKeys.right;

    // 5189 forward reach lean for far keyboard rows (+ wide board '6' bonus; disabled in Edge-Peek)
    let goalLean = 0;
    if (!hideDeskForAction && peek < 0.15) {
      for (const [isL, keyId] of [
        [true, state.leftPawMode === 'key' ? pawKeys.left : null],
        [false, state.rightPawMode === 'key' ? pawKeys.right : null],
      ] as const) {
        if (!keyId) continue;
        this.host.desk.keyTopWorld(keyId, this.tmpKey);
        this.modelHost.worldToLocal(this.tmpLocal.copy(this.tmpKey));
        goalLean = Math.max(
          goalLean,
          0.24 * THREE.MathUtils.smoothstep(this.tmpLocal.z, 0.47, 0.69) +
            0.30 * THREE.MathUtils.smoothstep(this.tmpLocal.z, 0.66, 0.87),
        );
        const layout = this.host.desk.getLayoutId();
        if (isL && (layout === '98' || layout === '108') && keyId === '6') {
          goalLean += 0.10;
        }
      }
    }
    this.reachLean += (goalLean - this.reachLean) * approach(18, dt);

    const peekGiggleNow = peek > 0.2 && nowMs < this.peekGiggleUntilMs;
    const peekGiggleElapsed = peekGiggleNow ? Math.max(0, (nowMs - this.peekGiggleStartMs) * 0.001) : 0;
    const peekGiggleSample =
      peekGiggleNow && this.laughAudio && !this.laughAudio.paused && this.laughAudio.readyState >= 2
        ? this.laughAudio.currentTime
        : peekGiggleElapsed;
    const peekGiggleSmile = peekGiggleNow ? laughEyeClosure(peekGiggleSample) : 0;
    const peekGiggleJaw = peekGiggleNow ? laughOpening(peekGiggleSample) : 0;
    const peekGiggleWiggle = peekGiggleNow ? Math.sin(peekGiggleSample * 16) * 0.075 : 0;
    const peekCuriousLean = peek * (0.045 + Math.sin(this.swayPhase) * 0.015);

    const sway = Math.sin(this.swayPhase) * 0.006 * (1 - stance);
    const knitPitch = knitAmt * (0.08 + Math.sin(state.knitPhase * 2.0) * 0.020 - knitGlance * 0.11);
    const knitRoll = knitAmt * Math.sin(state.knitPhase) * 0.026;
    const laughWave = -Math.cos(this.laughPhase);
    const laughPitch = this.laughAmt * (0.055 + 0.44 * laughWave + 0.20 * (this.laughJaw - this.laughPulse));
    const laughRoll = this.laughAmt * Math.sin(this.laughPhase) * 0.048;
    const sleepBow = state.sleepAmt * 0.22 * (1 - centerMix) * (1 - peek);
    const forwardLean = this.reachLean + sleepBow + knitPitch * 0.72 + breath * 0.005 * (1 - stance) - bob * 0.016 * (1 - stance);
    const targetTurn = this.bothHandsOnKeys && !hideDeskForAction && peek < 0.15 && knitAmt < 0.05 ? 0.025 * (1 - this.laughAmt) : 0;
    this.typingTurn = THREE.MathUtils.damp(this.typingTurn, targetTurn, 11, dt);

    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.spine,
      forwardLean * 0.54 + laughPitch * 0.43 + peekCuriousLean * 0.35,
      this.smLeanX * 0.085 + this.typingTurn * 0.5 - stance * 0.08,
      sway * 0.5 + this.smLeanX * 0.055 + laughRoll * 0.35 + peekGiggleWiggle * 0.35 + knitRoll * 0.45,
    );
    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.chest,
      forwardLean * 0.46 + laughPitch * 0.35 + peekCuriousLean * 0.45,
      this.smLeanX * 0.12 + this.typingTurn * 0.5 - stance * 0.06,
      -sway * 0.3 + pokeWobble * 0.024 * (1 - stance) + laughRoll * 0.45 + peekGiggleWiggle * 0.45 + knitRoll * 0.55,
    );
    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.neck,
      -this.smLookY * 0.12 + laughPitch * 0.24 - peek * 0.03 + knitFocus * 0.08,
      this.smLookX * 0.16 - palm * 0.075,
      this.smLeanX * 0.08 + peekGiggleWiggle * 0.3 + knitRoll * 0.35,
    );
    this.rotator.apply(
      rig,
      this.modelHost,
      rig.bones.head,
      -this.smLookY * 0.19 - bob * 0.02 + laughPitch * 0.30 + state.privacyAmt * 0.16 - peek * 0.04 + knitFocus * 0.12,
      this.smLookX * 0.23 - palm * 0.065,
      this.smLookX * -0.04 + pokeWobble * 0.05 * (1 - stance) + laughRoll * 0.40 + peekGiggleWiggle * 0.55 + knitRoll * 0.55,
    );

    // Update GPU shader eyes, curved smile-squint eyelids & laughing teeth mouth
    const smileExpr = Math.max(this.smileEye, peekGiggleSmile);
    const lidClose = clamp(
      Math.max(state.blinkAmt, state.sleepAmt * 0.96, state.privacyAmt * 0.99, smileExpr),
      0,
      1,
    );
    const mouthOpen = clamp(Math.max(this.laughAmt * 0.12 + this.laughJaw * 0.88, peekGiggleJaw * 0.92), 0, 1);
    const focus = clamp(1 - Math.max(this.laughAmt, peekGiggleSmile, state.sleepAmt, state.privacyAmt, palm), 0, 1);
    this.face?.update(
      this.smEyeX * focus,
      this.smEyeY * focus,
      lidClose,
      mouthOpen,
      0,
      focus,
      smileExpr * (1 - state.sleepAmt) * (1 - state.privacyAmt),
    );

    this.modelHost.updateWorldMatrix(true, true);
    this.solveArm(this.mouseArm, state, pawKeys.left ?? this.leftLastKeyId, dt, laughingNow, palm, peek);
    this.solveArm(this.keyboardArm, state, pawKeys.right ?? this.rightLastKeyId, dt, laughingNow, palm, peek);
    if (this.palmStanceActive) {
      this.stanceArms?.apply(palm);
    }
    return true;
  }

  private solveArm(
    controller: DeskArm,
    state: Character3DFrameState,
    keyId: string | null,
    dt: number,
    laughingNow: boolean,
    palmAmount: number,
    peekAmt: number,
  ): void {
    const side = controller.side;
    const isLeftViewer = side < 0;
    const mode = isLeftViewer ? state.leftPawMode : state.rightPawMode;
    const isDown = isLeftViewer ? state.leftPawDown : state.rightPawDown;
    const tapStart = isLeftViewer ? this.leftTapStart : this.rightTapStart;
    const landedAt = isLeftViewer ? this.leftLandedAt : this.rightLandedAt;
    const privacyActive = state.privacyAmt > 0.08;
    const typing = !privacyActive && !this.palmStanceActive && peekAmt < 0.15 && mode === 'key' && Boolean(keyId);
    const mousing =
      isLeftViewer &&
      peekAmt < 0.15 &&
      (this.palmStanceActive || (!privacyActive && mode === 'mouse') || (!this.bothHandsOnKeys && mode !== 'key'));
    const digits = controller.digits;
    const desk = this.host.desk;

    const restKey = this.bothHandsOnKeys
      ? desk.resolveKey(isLeftViewer ? 0x4a : 0x46)?.spec.id ?? this.boardHomeId
      : this.boardHomeId;
    const activeKey = typing && keyId ? keyId : restKey;

    let pitch = mousing ? 0 : typing ? -0.255 : -0.398;
    let yaw = 0;
    let roll = 0;
    let digitButton: 'left' | 'right' | null = null;
    let useGrip = false;

    // Dedicated Screen-Edge Peek ("扒拉边") pose:
    // Both chubby arms tuck naturally behind the bezel with both caramel 3-toe hands clutching
    // flush onto the vertical screen border right beside Naiwa's head (ZERO rubber-noodle stretch!).
    if (peekAmt > 0.02) {
      const peekSign =
        state.peekEdge === 'left'
          ? -1
          : state.peekEdge === 'right'
            ? 1
            : state.rootRot.z < 0
              ? -1
              : 1;
      const peekInwardDir = -peekSign;
      const isUpper = peekSign * side > 0;
      const pat = Math.sin(clamp(isLeftViewer ? this.peekPatL : this.peekPatR, 0, 1) * Math.PI);
      const idleEdgeBob = Math.sin(this.swayPhase * 1.8 + (isUpper ? 0 : Math.PI)) * 0.012;

      this.tmpPeekTarget.set(
        side * (isUpper ? 0.53 : 0.52),
        1.56 + (isUpper ? 0.16 : -0.10) + idleEdgeBob + pat * 0.075,
        0.24 + pat * 0.035,
      );
      this.modelHost.localToWorld(this.tmpPeekTarget);

      // Snap screen-horizontal X flush onto catEngine3d's exact perspective viewport border so both paws
      // emerge straight from behind the bezel with zero floating gap!
      if (peekAmt > 0.32) {
        const rawPawWorld = isLeftViewer ? state.leftPawWorld : state.rightPawWorld;
        const borderSnap = THREE.MathUtils.smoothstep(peekAmt, 0.32, 0.88);
        const wantEdgeX = rawPawWorld.x + peekInwardDir * (0.018 + pat * 0.050);
        const clampedEdgeX = clamp(wantEdgeX, this.tmpPeekTarget.x - 0.28, this.tmpPeekTarget.x + 0.28);
        this.tmpPeekTarget.x = mix(this.tmpPeekTarget.x, clampedEdgeX, borderSnap);
      }

      const peekPitch = -0.28 - pat * 0.22;
      const peekYaw = -side * 0.14;
      const peekRoll = -side * 0.10;
      if (digits) digits.cradle = 0;
      digits?.gripEdge(dt, pat);
      if (side < 0) {
        this.shapeLaughElbow?.(0);
        if (this.laughArmColor) this.laughArmColor.value = 0.55 * peekAmt;
      }
      controller.pose(
        this.tmpPeekTarget,
        'palm',
        peekPitch,
        peekYaw,
        peekRoll,
        0,
        dt,
        0,
        false,
        false,
        0,
        peekAmt,
      );
      return;
    }

    // Cozy two-handed Santa Hat knitting pose in front of Naiwa's snowy round belly!
    if (
      mode === 'knit' &&
      state.knitAmt > 0.04 &&
      !privacyActive &&
      !laughingNow &&
      !this.palmStanceActive &&
      this.laughAmt < 0.02
    ) {
      this.tmpTarget.copy(isLeftViewer ? state.leftPawWorld : state.rightPawWorld);
      if (digits) digits.cradle = 0;
      digits?.gripNeedle(dt);
      if (side < 0) {
        this.shapeLaughElbow?.(0);
        if (this.laughArmColor) this.laughArmColor.value = 0;
      }
      const stitchTilt = Math.sin(state.knitPhase) * (isLeftViewer ? 0.05 : 0.12);
      controller.pose(
        this.tmpTarget,
        'palm',
        0.24 + stitchTilt,
        -side * 0.54,
        -side * 0.34,
        0,
        dt,
        0,
        false,
        true,
      );
      return;
    }

    const worldScale = this.modelHost.getWorldScale(this.tmpLocal).x;
    this.modelHost.localToWorld(this.tmpOrigin.set(0, 0, 0));

    if (mousing) {
      const mouseLeftDown = !privacyActive && state.mouseLeftDown;
      const mouseRightDown = !privacyActive && state.mouseRightDown;
      desk.mouseTopWorld(this.tmpTarget);
      this.tmpTarget.y += mouseLeftDown || mouseRightDown ? 0.008 : 0.005;
      pitch = mouseLeftDown || mouseRightDown ? 0.055 : 0;
      roll = mouseLeftDown ? 0.034 : mouseRightDown ? -0.034 : 0;
      if (digits && this.mouseSwitches) {
        digitButton = mouseLeftDown ? 'left' : mouseRightDown ? 'right' : null;
        if (this.mouseSwitches.visible) {
          useGrip = true;
          pitch = this.mouseSwitches.pitch;
          roll = this.mouseSwitches.place(digits, worldScale, digitButton, this.tmpTarget);
        } else if (digitButton) {
          this.tmpTarget.y -= 0.005;
        }
      }
    } else if (mode === 'gamepad') {
      this.tmpTarget.copy(isLeftViewer ? state.leftPawWorld : state.rightPawWorld);
      pitch = -0.1;
    } else {
      if (activeKey && desk.getKeyById(activeKey)) {
        desk.keyTopWorld(activeKey, this.tmpTarget);
      } else {
        this.tmpTarget.copy(isLeftViewer ? state.leftPawWorld : state.rightPawWorld);
      }
      pitch += 0.29;
      if (!typing) {
        this.tmpTarget.y += 0.0012;
        pitch -= 0.065;
      }
      const relX = this.tmpTarget.x - this.tmpOrigin.x;
      const relZ = this.tmpTarget.z - this.tmpOrigin.z;
      const crossBody = THREE.MathUtils.smoothstep(0.50 - side * relX, 0, 0.49);
      yaw = -side * (this.bothHandsOnKeys ? 0.63 : 1.0) * crossBody;

      if (typing && activeKey) {
        const age = Math.max(0, state.elapsed - tapStart);
        const up = Math.sin(Math.PI * THREE.MathUtils.smoothstep(age + 0.010, 0, 0.135));
        const tapHeld = isDown || landedAt < 0 || state.elapsed < landedAt + 0.030;
        const released = tapHeld ? 0 : THREE.MathUtils.smoothstep(state.elapsed - (landedAt + 0.030), 0, 0.075);
        this.tmpTarget.y += 0.001 + 0.068 * up + 0.021 * released;
        pitch += 0.058 * (1 - released) + 0.26 * up + 0.08 * released;
        const homeX = controller.contacts.finger.rest.x * worldScale;
        const farRow = relZ > controller.contacts.finger.rest.z * worldScale + 0.16;
        digits?.type(activeKey, side * (relX - homeX), farRow, up, released, dt);

        // Exact 5189 per-digit wrist compensation (Inner toe clearance & outer-column roll/yaw)
        if (digits?.active?.name === 'Inner') {
          const homeRow = desk.getKeyById('g')?.spec.row ?? 2;
          const keyRow = desk.getKeyById(activeKey)?.spec.row ?? homeRow;
          const rowOffset = keyRow - homeRow;
          const forward = clamp(-0.5 * rowOffset, 0, 1);
          const upperLetters = 4 * forward * (1 - forward);
          if (side < 0) {
            pitch -= 0.23 - 0.07 * upperLetters;
            roll -= 0.045 * upperLetters;
            yaw -= 0.51 * upperLetters;
          } else {
            const back = clamp(rowOffset, 0, 1);
            pitch -= 0.16 - 0.052 * forward - 0.02 * back + 0.010 * upperLetters;
            roll += -0.03 + 0.04 * forward - 0.03 * back + 0.040 * upperLetters;
            const home = 1 - clamp(Math.abs(rowOffset), 0, 1);
            yaw += 0.26 + 0.25 * forward - 0.04 * back + 0.120 * upperLetters + 0.04 * home;
          }
        } else if (digits?.active) {
          const lateral = side * relX;
          const outerColumn = THREE.MathUtils.smoothstep(lateral, 0.18, 0.29);
          pitch -= 0.32 + 0.01 * outerColumn;
          pitch +=
            side < 0
              ? 0.030 * (1 - THREE.MathUtils.smoothstep(Math.abs(lateral - 0.157), 0.006, 0.070))
              : 0.015 * outerColumn;
          roll += side * 0.06 * outerColumn;
          yaw -= side * 0.22 * outerColumn;
        }
      }
    }

    if (!privacyActive && this.pokeAmt > 0 && this.laughAmt < 0.01 && !this.palmStanceActive) {
      this.tmpTarget.y += this.pokeAmt * 0.05;
      this.tmpTarget.x += side * this.pokeAmt * 0.022;
      pitch -= this.pokeAmt * 0.15;
    }

    // Exact 5189 tangential belly cradle for 大笑 + seamless handoff into 上掌下拳 belly gather
    const handProgress = THREE.MathUtils.smootherstep(this.laughHandTravel, side < 0 ? 0.045 : 0, 1);
    const laughEmbrace =
      typing && !laughingNow
        ? handProgress * (1 - THREE.MathUtils.smoothstep(state.elapsed - tapStart, 0, 0.26))
        : handProgress;
    const stanceEmbrace = this.palmStanceActive
      ? 1 - THREE.MathUtils.smoothstep(this.palmStanceTime, 3.9, 4.65)
      : 0;
    const embrace = this.palmStanceActive ? stanceEmbrace : laughEmbrace;
    // Fade tangential cradle smoothly over 0.16s at the start of 上掌下拳 so hands never snap
    const cradle = this.palmStanceActive
      ? laughEmbrace * (1 - THREE.MathUtils.smoothstep(this.palmStanceTime, 0, 0.16))
      : laughEmbrace;

    if (side < 0) {
      this.shapeLaughElbow?.(cradle);
      if (this.laughArmColor) {
        this.laughArmColor.value = this.palmStanceActive ? Math.max(cradle, palmAmount) : cradle;
      }
    }

    if (this.palmStanceActive && embrace > 0.001) {
      controller.bellySurface(this.tmpBelly);
      this.tmpBelly.x += side * 0.022;
      this.tmpBelly.z += 0.046;
      if (cradle > 0.001) {
        controller.cradleSurface(this.tmpLocal);
        this.tmpBelly.lerp(this.tmpLocal, cradle);
      }
      this.tmpTarget.lerp(this.tmpBelly, embrace);
      pitch = mix(pitch, 1.21, embrace);
      yaw = mix(yaw, -side * 0.19, embrace);
      roll = mix(roll, -side * 0.96, embrace);
    } else if (cradle > 0.001) {
      controller.cradleSurface(this.tmpBelly);
      const clearance = Math.sin(Math.PI * cradle) * (worldScale / 1.16);
      this.tmpTarget.lerp(this.tmpBelly, cradle);
      this.tmpTarget.y += 0.057 * clearance;
      this.tmpTarget.z += 0.084 * clearance;
      this.tmpTarget.x += side * 0.018 * clearance;
    }

    if (digits) digits.cradle = cradle;
    if (this.palmStanceActive && embrace > 0.5) digits?.relax(embrace, dt);
    else if (!mousing && !typing) digits?.restOnKey(dt);
    else if (mousing) digits?.mouse(digitButton, dt, useGrip);

    // Unload palm heel as the hand first departs its resting key (exact 5189 departure pulse)
    const age = Math.max(0, state.elapsed - tapStart);
    const departure = typing
      ? 0.0045 *
        THREE.MathUtils.smoothstep(age, 0, 0.017) *
        (1 - THREE.MathUtils.smoothstep(age, 0.02, 0.065)) *
        (1 - embrace)
      : 0;

    controller.pose(
      this.tmpTarget,
      this.palmStanceActive && embrace > 0.5 ? 'palm' : useGrip ? 'grip' : mousing && !digitButton ? 'palm' : 'finger',
      pitch,
      yaw,
      roll,
      embrace,
      dt,
      departure,
      !mousing,
      false,
      cradle,
    );

    if (typing && landedAt < 0 && age >= 0.080 && activeKey && desk.getKeyById(activeKey)) {
      desk.keyTopWorld(activeKey, this.tmpKey);
      controller.fingerPoint(this.tmpFinger);
      if (this.tmpFinger.distanceToSquared(this.tmpKey) < 0.004 ** 2) {
        if (isLeftViewer) this.leftLandedAt = state.elapsed;
        else this.rightLandedAt = state.elapsed;
      }
    }
  }

  public getAccessoryFit(): Character3DAccessoryFit | null {
    return this.accessoryFit;
  }

  /**
   * Builds two rest-pose-calibrated, character-aligned (+X right, +Y up, +Z forward) accessory mounts
   * parented directly to `rig.bones.head` so 3D hats (`headTop`) and glasses (`face`) track every nod,
   * lean, laugh, edge-peek, scruff-drag, and fishing pose with zero bone-axis distortion or lag.
   */
  private buildHeadAccessoryFit(rig: GlbHumanoidRig): Character3DAccessoryFit | null {
    const headBone = rig.bones.head;
    if (!headBone) return null;

    this.modelHost.updateMatrixWorld(true);
    headBone.updateMatrixWorld(true);

    const intoHost = this.modelHost.matrixWorld.clone().invert();
    const meshToHost = new THREE.Matrix4();
    const p = new THREE.Vector3();

    // Exact authored eye centers in mesh bind space (matches EYE_FRAME shader):
    // Left (-0.135812, 1.842963, 0.158996), Right (+0.129390, 1.846195, 0.160626)
    const eyeLeftHost = new THREE.Vector3(-0.135812, 1.842963, 0.158996);
    const eyeRightHost = new THREE.Vector3(0.129390, 1.846195, 0.160626);
    let eyeBasisResolved = false;

    let headMaxY = -Infinity;
    let crownCenterMaxY = -Infinity;
    let headHalfW = 0;
    let eyeFrontZ = -Infinity;
    let crownSumZ = 0;
    let crownCount = 0;
    // Collect top-crown candidates in Pass 1 so we never need a second 46k-vertex sweep
    const crownCandY: number[] = [];
    const crownCandZ: number[] = [];
    const eyeProbeL = new THREE.Vector3();
    const eyeProbeR = new THREE.Vector3();

    rig.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const pos = mesh.geometry?.attributes?.position;
      if (!mesh.isMesh || !pos) return;
      meshToHost.multiplyMatrices(intoHost, mesh.matrixWorld);
      eyeProbeL.set(-0.135812, 1.842963, 0.158996).applyMatrix4(meshToHost);
      eyeProbeR.set(0.129390, 1.846195, 0.160626).applyMatrix4(meshToHost);
      const estEyeMidY = (eyeProbeL.y + eyeProbeR.y) * 0.5;

      let meshHasHead = false;
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(meshToHost);
        if (p.y < 1.66) continue;
        meshHasHead = true;
        if (p.y > headMaxY) headMaxY = p.y;
        const ax = Math.abs(p.x);
        if (ax <= 0.45 && p.y >= 1.72 && ax > headHalfW) {
          headHalfW = ax;
        }
        if (ax <= 0.11 && p.z >= -0.18 && p.z <= 0.18 && p.y > crownCenterMaxY) {
          crownCenterMaxY = p.y;
        }
        if (p.y >= 1.72) {
          if (ax <= 0.22 && p.y >= estEyeMidY - 0.065 && p.y <= estEyeMidY + 0.075 && p.z > eyeFrontZ) {
            eyeFrontZ = p.z;
          }
          if (ax <= 0.12 && p.y >= estEyeMidY + 0.02) {
            crownCandY.push(p.y);
            crownCandZ.push(p.z);
          }
        }
      }

      if (meshHasHead && !eyeBasisResolved) {
        eyeLeftHost.copy(eyeProbeL);
        eyeRightHost.copy(eyeProbeR);
        eyeBasisResolved = true;
      }
    });

    const eyeMidX = (eyeLeftHost.x + eyeRightHost.x) * 0.5;
    const eyeMidY = (eyeLeftHost.y + eyeRightHost.y) * 0.5;
    const eyeHalfX = Math.max(0.08, Math.abs(eyeRightHost.x - eyeLeftHost.x) * 0.5);

    if (!Number.isFinite(headMaxY)) headMaxY = eyeMidY + 0.095;
    if (!Number.isFinite(crownCenterMaxY)) crownCenterMaxY = headMaxY - 0.015;
    if (headHalfW < 0.16) headHalfW = eyeHalfX + 0.105;

    const crownCutoffY = crownCenterMaxY - 0.045;
    for (let i = 0; i < crownCandY.length; i++) {
      if (crownCandY[i] >= crownCutoffY) {
        crownSumZ += crownCandZ[i];
        crownCount++;
      }
    }

    if (!Number.isFinite(eyeFrontZ)) eyeFrontZ = Math.max(eyeLeftHost.z, eyeRightHost.z) + 0.075;
    const crownCenterZ = crownCount > 0 ? clamp(crownSumZ / crownCount, -0.07, 0.08) : 0.01;

    // Helper: attach a character-aligned (+X/+Y/+Z in modelHost space) group directly onto headBone
    const invHeadWorld = headBone.matrixWorld.clone().invert();
    const attachCharacterAlignedMount = (
      name: string,
      originX: number,
      originY: number,
      originZ: number,
      scale: number,
    ): THREE.Group => {
      const mount = new THREE.Group();
      mount.name = name;
      const desiredInHost = new THREE.Matrix4().compose(
        new THREE.Vector3(originX, originY, originZ),
        new THREE.Quaternion(),
        new THREE.Vector3(scale, scale, scale),
      );
      const desiredWorld = new THREE.Matrix4().multiplyMatrices(this.modelHost.matrixWorld, desiredInHost);
      const localInHead = new THREE.Matrix4().multiplyMatrices(invHeadWorld, desiredWorld);
      localInHead.decompose(mount.position, mount.quaternion, mount.scale);
      headBone.add(mount);
      return mount;
    };

    // 1) Hats / Headwear mount:
    //    Standard cat hats sit on crown base y = 0.41 in headGroup space (cat head half-width ~0.44).
    const hatScale = clamp(headHalfW / 0.42, 0.48, 0.72);
    const crownSeatY = Math.max(crownCenterMaxY - 0.008, headMaxY - 0.022);
    const headTopMount = attachCharacterAlignedMount(
      'NaiwaHeadTopMount',
      eyeMidX,
      crownSeatY - 0.41 * hatScale,
      crownCenterZ,
      hatScale,
    );

    // 2) Glasses / Facewear mount:
    //    Standard cat facewear centers lenses at x = ±0.228, y = 0.105, z = 0.545 (with surfaceZ = 0.49).
    const faceScale = clamp((eyeHalfX / 0.228) * 1.06, 0.52, 0.74);
    const faceMount = attachCharacterAlignedMount(
      'NaiwaFaceMount',
      eyeMidX,
      eyeMidY - 0.105 * faceScale,
      eyeFrontZ + 0.026 - 0.545 * faceScale,
      faceScale,
    );

    return {
      headTopMount,
      faceMount,
      allowedSlots: ['headTop', 'face'],
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.ready = false;
    if (this.stanceIdleTimer !== null) {
      window.clearTimeout(this.stanceIdleTimer);
      this.stanceIdleTimer = null;
    }
    this.cancelActionCombo();
    this.laughAudio = null;
    this.wristPaint?.dispose();
    this.wristPaint = null;
    this.face?.dispose();
    this.face = null;
    this.mouseArm = null;
    this.keyboardArm = null;
    this.stanceArms = null;
    this.stanceLegs = null;
    this.stanceVolume = null;
    this.setStanceArmContour = null;
    this.shapeLaughElbow = undefined;
    this.laughArmColor = null;
    this.stanceArmShapes = [];
    this.mouseSwitches = null;
    if (this.accessoryFit) {
      // Detach accessory mounts before disposing GLB hierarchy so external AccessoryStage3D groups stay intact
      this.accessoryFit.headTopMount.removeFromParent();
      this.accessoryFit.faceMount.removeFromParent();
      this.accessoryFit = null;
    }
    if (this.footShadow) {
      this.footShadow.geometry.dispose();
      (this.footShadow.material as THREE.Material).dispose();
      this.footShadow = null;
    }
    this.footShadowTex?.dispose();
    this.footShadowTex = null;
    if (this.rig) {
      disposeGlbObject(this.rig.scene);
      this.rig = null;
    }
    this.group.clear();
  }
}
