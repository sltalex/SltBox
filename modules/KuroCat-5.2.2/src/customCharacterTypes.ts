import * as THREE from 'three';
import type { CatSkinConfig } from './catSkins';

/**
 * Shared frame state passed from KuroCatEngine3D to pluggable 3D character adapters
 * (Naiwa Frog, etc.).
 *
 * Coordinate System (KuroCatEngine3D):
 * - Scene origin: desk floor is y = 0.
 * - Character home position: homePos = (0.02, 0, -0.02), facing +Z.
 * - Standard cat silhouette inside catRoot (scale 0.90): y in [0, 1.98], head center y = 1.56.
 * - Keyboard sits in front around x in [-1.2, +1.0], y in [0.06, 0.24], z in [0.55, 1.45].
 * - Mouse sits on the right around x in [+1.05, +1.65], y in [0.08, 0.16], z in [0.80, 1.35].
 * - Camera looks at camAnchor = (0.06, 0.82, 0.36) from front-top (+Z, +Y).
 * - IMPORTANT: KuroCatEngine3D's scene has NO global Three.js lights (cats use self-lit ShaderMaterials).
 *   Adapters using MeshStandardMaterial/MeshToonMaterial MUST either use self-lit ShaderMaterials
 *   or mount their own scoped lights inside `this.root` (only enabled when visible).
 */
export interface Character3DFrameState {
  elapsed: number;
  dt: number;
  /** World-space root transform copied from catRoot (includes scruff drag & edge-peek). */
  rootPos: THREE.Vector3;
  rootRot: THREE.Euler;
  rootScale: number;

  /** World-space targets for left hand/paw, right hand/paw, and tail slap. */
  leftPawWorld: THREE.Vector3;
  rightPawWorld: THREE.Vector3;
  leftPawActive: boolean;
  rightPawActive: boolean;
  leftPawDown: boolean;
  rightPawDown: boolean;
  leftPawMode: 'rest' | 'key' | 'mouse' | 'gamepad' | 'privacy' | 'knit';
  rightPawMode: 'rest' | 'key' | 'mouse' | 'gamepad' | 'privacy' | 'knit';

  tailTargetWorld: THREE.Vector3;
  tailActive: boolean;
  tailReach: number;

  /** Gaze in normalized [-1, 1] range (+X = screen right, +Y = up). */
  lookX: number;
  lookY: number;

  /** Continuous expression / interaction weights in [0, 1]. */
  blinkAmt: number;
  happyAmt: number;
  crossAmt: number;
  curiousAmt: number;
  sleepAmt: number;
  privacyAmt: number;
  petEnergy: number;
  boopAmt: number;
  chinAmt: number;
  dizzyAmt: number;
  scruffAmt: number;
  scruffSwing: number;
  peekEdge: 'none' | 'left' | 'right';
  peekAmt: number;
  typingEnergy: number;
  squash: number;
  bodyBob: number;
  mouseActive: boolean;
  mouseLeftDown: boolean;
  mouseRightDown: boolean;

  /** Rest-time Santa Hat knitting pose weight [0, 1], phase-accumulated stitch clock, and cheeky glance-up weight [0, 1]. */
  knitAmt: number;
  knitPhase: number;
  knitGlanceAmt: number;

  /** Continuous AI-companion "Thinking (思考中)" pose weight [0, 1] and phase-accumulated pondering clock. */
  thinkAmt?: number;
  thinkPhase?: number;

  renderStyle: '2d' | '3d';
  skin: CatSkinConfig;
}

export interface Character3DFishingState {
  active: boolean;
  dt: number;
  elapsed: number;
  phase:
    | 'idle'
    | 'charging'
    | 'casting'
    | 'waiting'
    | 'bite'
    | 'reeling'
    | 'auto_reeling'
    | 'caught'
    | 'escaped';
  phaseTime: number;
  /** World-space root transform copied from catRoot during fishing. */
  rootPos: THREE.Vector3;
  rootRot: THREE.Euler;
  rootScale: number;
  /** Exact 3D world-space hand targets (revolving reel crank knob / left catch flank; cork rod grip / right catch flank). */
  leftHandWorld: THREE.Vector3;
  rightHandWorld: THREE.Vector3;
  /** World-space bobber or caught showcase position for eye/head tracking. */
  lookTargetWorld: THREE.Vector3;
  leanX: number;
  leanZ: number;
  rodBend: number;
  chargePower: number;
  onFish: boolean;
  caughtHop: number;
  strugglePhase: number;
  reelSpinPhase: number;
  privacyAmt: number;
}

export interface Character3DAccessoryFit {
  /** Character-aligned (+X right, +Y up, +Z forward) mount so standard headTop meshes (base y=0.41) sit on the crown. */
  headTopMount: THREE.Object3D;
  /** Character-aligned (+X right, +Y up, +Z forward) mount so standard face meshes (eyeY=0.105, zFront=0.545) sit across the eyes. */
  faceMount: THREE.Object3D;
  /** Plaza accessory slots supported by this custom 3D character. */
  allowedSlots: ReadonlyArray<'headTop' | 'face' | 'neck' | 'headset'>;
}

export interface Character3DAdapter {
  readonly id: string;
  readonly root: THREE.Group;
  setVisible(visible: boolean): void;
  update(state: Character3DFrameState): void;
  isReady?(): boolean;
  preload?(): void;
  isAnimating?(): boolean;
  isActionBlockingKnit?(): boolean;
  onKeyDown?(worldTarget: THREE.Vector3, side: -1 | 1, useTail: boolean): void;
  onTapZone?(zone: 'nose' | 'chin' | 'tail' | 'head' | 'body'): void;
  syncDeskTransform?(deskHopY: number, peek: number): boolean;
  updateFishingPose?(fishing: Character3DFishingState): void;
  getAccessoryFit?(): Character3DAccessoryFit | null;
  setSkin?(skin: CatSkinConfig): void;
  dispose(): void;
}
