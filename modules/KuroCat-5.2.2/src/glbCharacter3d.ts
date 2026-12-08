import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/**
 * Reusable Three.js GLB humanoid character framework for KuroCat.
 *
 * Provides:
 * - Async GLB loading with MeshoptDecoder (`EXT_meshopt_compression`) & safe cancellation
 * - Anime-friendly PBR material tuning (vibrant cel-soft lighting under NoToneMapping)
 * - Automatic humanoid bone & secondary spring-chain discovery (VRM / Blender / Mixamo / MMD)
 * - Zero-allocation analytic 2-bone arm IK solver (coordinate-axis agnostic, elbow pole controlled)
 * - Multi-mesh morph-target expression driver with eyelid-clipping protection
 * - Scoped studio anime light rig (zero leakage into KuroCat's unlit scene when hidden)
 * - Thorough GPU resource disposal
 */

export type HumanoidBoneKey =
  | 'root'
  | 'hips'
  | 'spine'
  | 'chest'
  | 'upperChest'
  | 'neck'
  | 'head'
  | 'leftEye'
  | 'rightEye'
  | 'leftShoulder'
  | 'leftUpperArm'
  | 'leftLowerArm'
  | 'leftHand'
  | 'rightShoulder'
  | 'rightUpperArm'
  | 'rightLowerArm'
  | 'rightHand'
  | 'leftUpperLeg'
  | 'leftLowerLeg'
  | 'leftFoot'
  | 'rightUpperLeg'
  | 'rightLowerLeg'
  | 'rightFoot';

export interface BoneRestPose {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  restPos: THREE.Vector3;
}

export interface ArmChainRig {
  side: 'left' | 'right';
  shoulder: THREE.Bone | null;
  upperArm: THREE.Bone;
  lowerArm: THREE.Bone;
  hand: THREE.Bone;
  /** Length of upperArm -> lowerArm in model-local units (scale 1). */
  upperLen: number;
  /** Length of lowerArm -> hand in model-local units (scale 1). */
  lowerLen: number;
  /** Sign of shoulder X position in rest pose (+1 = +X / screen-right, -1 = -X / screen-left). */
  restSideSign: -1 | 1;
}

export interface GlbHumanoidRig {
  scene: THREE.Group;
  bones: Partial<Record<HumanoidBoneKey, THREE.Bone>>;
  restPoses: Map<THREE.Bone, BoneRestPose>;
  allBones: THREE.Bone[];
  /** Anatomical left/right arm chains. */
  leftArm: ArmChainRig | null;
  rightArm: ArmChainRig | null;
  /**
   * Viewer-relative arm chains for a +Z-facing character:
   * - `viewerLeftArm` sits on -X (screen left -> KuroCat `leftPawWorld` & desk mouse)
   * - `viewerRightArm` sits on +X (screen right -> KuroCat `rightPawWorld`)
   */
  viewerLeftArm: ArmChainRig | null;
  viewerRightArm: ArmChainRig | null;
  /** Ordered secondary bone chains (tip `*End` helper bones excluded). */
  tailChains: THREE.Bone[][];
  ahogeChains: THREE.Bone[][];
  hairChains: THREE.Bone[][];
  skirtChains: THREE.Bone[][];
  ribbonChains: THREE.Bone[][];
  skirtFoldBones: THREE.Bone[];
  /** All meshes carrying morph targets (e.g., multi-material Head submeshes). */
  morphMeshes: THREE.Mesh[];
  /** Bounding box of the loaded model in its own local space. */
  restBounds: THREE.Box3;
}

export interface AnimeMaterialOptions {
  /** Self-illumination floor (0..1) via emissiveMap so anime shadow sides stay vibrant. Default: 0.26 */
  emissiveFill?: number;
  /** Slightly brighter self-illumination for head/face/skin materials. Default: 0.32 */
  faceEmissiveFill?: number;
  /** Minimum roughness clamp for matte anime look. Default: 0.84 */
  minRoughness?: number;
  /** Maximum metalness clamp. Default: 0.04 */
  maxMetalness?: number;
}

export interface ScopedAnimeLights {
  group: THREE.Group;
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  setEnabled(enabled: boolean): void;
  dispose(): void;
}

export interface ExpressionWeights {
  blink?: number;
  blinkLeft?: number;
  blinkRight?: number;
  happy?: number;
  relaxed?: number;
  angry?: number;
  sad?: number;
  surprised?: number;
  mouthOpen?: number;
  mouthOh?: number;
  mouthEe?: number;
}

let meshoptReadyPromise: Promise<void> | null = null;

function ensureMeshoptReady(): Promise<void> {
  if (!meshoptReadyPromise) {
    meshoptReadyPromise = Promise.resolve(MeshoptDecoder?.ready)
      .then(() => undefined)
      .catch(() => undefined);
  }
  return meshoptReadyPromise;
}

/**
 * Loads a GLB model with MeshoptDecoder wired and optional cancellation check.
 */
export async function loadGlbModel(
  url: string,
  options?: {
    isCancelled?: () => boolean;
    materialTuning?: AnimeMaterialOptions | false;
  },
): Promise<{ gltf: GLTF; rig: GlbHumanoidRig }> {
  await ensureMeshoptReady();
  if (options?.isCancelled?.()) {
    throw new Error('GLB load cancelled');
  }

  const loader = new GLTFLoader();
  if (MeshoptDecoder) {
    loader.setMeshoptDecoder(MeshoptDecoder);
  }

  const gltf = await loader.loadAsync(url);

  if (options?.isCancelled?.()) {
    disposeGlbObject(gltf.scene);
    throw new Error('GLB load cancelled after fetch');
  }

  if (options?.materialTuning !== false) {
    tuneAnimeMaterials(gltf.scene, options?.materialTuning);
  }

  // Disable frustum culling on SkinnedMeshes so procedural posing / scruff-drag never pops out
  gltf.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
      mesh.frustumCulled = false;
    }
  });

  const rig = resolveGlbHumanoidRig(gltf.scene);
  return { gltf, rig };
}

/**
 * Tunes glTF MeshStandardMaterial instances for bright, clean anime rendering
 * inside KuroCat's SRGB / NoToneMapping renderer without custom shaders.
 */
export function tuneAnimeMaterials(root: THREE.Object3D, opts?: AnimeMaterialOptions): void {
  const baseFill = opts?.emissiveFill ?? 0.26;
  const faceFill = opts?.faceEmissiveFill ?? 0.32;
  const minRough = opts?.minRoughness ?? 0.84;
  const maxMetal = opts?.maxMetalness ?? 0.04;
  const seen = new Set<THREE.Material>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.material) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
        const std = mat as THREE.MeshStandardMaterial;
        const lname = (std.name || '').toLowerCase();
        const isFaceOrSkin =
          lname.includes('head') ||
          lname.includes('face') ||
          lname.includes('skin') ||
          lname.includes('eye') ||
          lname.includes('mouth');
        const fill = isFaceOrSkin ? faceFill : baseFill;

        std.roughness = Math.max(std.roughness, minRough);
        std.metalness = Math.min(std.metalness, maxMetal);
        std.envMapIntensity = 0;

        // Subtle self-illumination matching base texture/color so shadow side stays clean anime pastel
        if (std.map) {
          std.emissiveMap = std.map;
          std.emissive.copy(std.color);
          std.emissiveIntensity = fill;
        } else {
          std.emissive.copy(std.color);
          std.emissiveIntensity = fill * 0.85;
        }
        std.needsUpdate = true;
      }
    }
  });
}

/**
 * Creates a scoped 3-point studio anime light rig mounted inside a character's `root`.
 * Disabled (`visible = false`) whenever the character is inactive so KuroCat's scene stays untouched.
 */
export function createScopedAnimeLights(targetY = 1.15): ScopedAnimeLights {
  const group = new THREE.Group();
  group.name = 'GlbAnimeStudioLights';

  const hemi = new THREE.HemisphereLight(0xf6faff, 0xc4d4ee, 1.32);
  hemi.position.set(0, 3.0, 0.5);
  group.add(hemi);

  const key = new THREE.DirectionalLight(0xfff8f0, 0.98);
  key.position.set(1.5, 2.6, 3.4);
  key.target.position.set(0, targetY, 0);
  group.add(key);
  group.add(key.target);

  const rim = new THREE.DirectionalLight(0xb8e6ff, 0.68);
  rim.position.set(-1.6, 2.2, -2.8);
  rim.target.position.set(0, targetY, 0);
  group.add(rim);
  group.add(rim.target);

  return {
    group,
    hemi,
    key,
    rim,
    setEnabled(enabled: boolean) {
      group.visible = enabled;
      hemi.visible = enabled;
      key.visible = enabled;
      rim.visible = enabled;
    },
    dispose() {
      hemi.dispose();
      key.dispose();
      rim.dispose();
      group.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Humanoid & secondary spring bone discovery
// ---------------------------------------------------------------------------

/** Normalize bone name for pattern matching (keeps original case hints via helper). */
function normalizeBoneName(name: string): string {
  return name.trim().replace(/^mixamorig:?/i, '').replace(/^j_bip_/i, '');
}

function detectSide(rawName: string): 'left' | 'right' | null {
  const n = normalizeBoneName(rawName);
  const lower = n.toLowerCase();
  if (
    lower.startsWith('left') ||
    lower.startsWith('l_') ||
    lower.startsWith('l.') ||
    /(?:[._\-\s])l$/.test(lower) ||
    /(?:arm|hand|leg|foot|shoulder|eye|toe|clavicle|thigh|calf|shin|elbow|wrist)l$/i.test(n) ||
    rawName.includes('左')
  ) {
    return 'left';
  }
  if (
    lower.startsWith('right') ||
    lower.startsWith('r_') ||
    lower.startsWith('r.') ||
    /(?:[._\-\s])r$/.test(lower) ||
    /(?:arm|hand|leg|foot|shoulder|eye|toe|clavicle|thigh|calf|shin|elbow|wrist)r$/i.test(n) ||
    rawName.includes('右')
  ) {
    return 'right';
  }
  return null;
}

function classifyHumanoidBone(rawName: string): HumanoidBoneKey | null {
  const n = normalizeBoneName(rawName);
  const lower = n.toLowerCase();
  const compact = lower.replace(/[^a-z0-9\u4e00-\u9fff]/g, '');

  // Skip spring/skirt/ribbon/hair/finger helper bones early
  if (
    lower.startsWith('ds_') ||
    lower.includes('hair') ||
    lower.includes('skirt') ||
    lower.includes('ribbon') ||
    lower.includes('tail') ||
    lower.includes('ahoge') ||
    lower.includes('index') ||
    lower.includes('middle') ||
    lower.includes('ring') ||
    lower.includes('little') ||
    lower.includes('pinky') ||
    lower.includes('thumb') ||
    lower.includes('end')
  ) {
    return null;
  }

  const side = detectSide(rawName);

  if (compact === 'root' || rawName === '全ての親') return 'root';
  if (compact === 'hips' || compact === 'pelvis' || rawName === 'センター' || rawName === '下半身') return 'hips';
  if (compact === 'spine' || compact === 'spine0' || compact === 'spine1' || rawName === '上半身') return 'spine';
  if (compact === 'upperchest' || compact === 'spine3' || rawName === '上半身2') return 'upperChest';
  if (compact === 'chest' || compact === 'spine2' || rawName === '胸') return 'chest';
  if (compact === 'neck' || rawName === '首') return 'neck';
  if (compact === 'head' || rawName === '頭') return 'head';

  if (side) {
    if (compact.includes('eye') || rawName.includes('目')) {
      return side === 'left' ? 'leftEye' : 'rightEye';
    }
    if (compact.includes('shoulder') || compact.includes('clavicle') || rawName.includes('肩')) {
      return side === 'left' ? 'leftShoulder' : 'rightShoulder';
    }
    if (
      compact.includes('upperarm') ||
      compact === 'leftarm' ||
      compact === 'rightarm' ||
      compact === 'arml' ||
      compact === 'armr' ||
      rawName.includes('腕') && !rawName.includes('ひじ')
    ) {
      return side === 'left' ? 'leftUpperArm' : 'rightUpperArm';
    }
    if (
      compact.includes('lowerarm') ||
      compact.includes('forearm') ||
      compact.includes('elbow') ||
      rawName.includes('ひじ')
    ) {
      return side === 'left' ? 'leftLowerArm' : 'rightLowerArm';
    }
    if (compact.includes('hand') || compact.includes('wrist') || rawName.includes('手首')) {
      return side === 'left' ? 'leftHand' : 'rightHand';
    }
    if (
      compact.includes('upperleg') ||
      compact.includes('thigh') ||
      compact === 'leftupleg' ||
      compact === 'rightupleg' ||
      rawName.includes('足') && !rawName.includes('首') && !rawName.includes('先')
    ) {
      return side === 'left' ? 'leftUpperLeg' : 'rightUpperLeg';
    }
    if (
      compact.includes('lowerleg') ||
      compact.includes('shin') ||
      compact.includes('calf') ||
      compact === 'leftleg' ||
      compact === 'rightleg' ||
      rawName.includes('ひざ')
    ) {
      return side === 'left' ? 'leftLowerLeg' : 'rightLowerLeg';
    }
    if (compact.includes('foot') || compact.includes('ankle') || rawName.includes('足首')) {
      return side === 'left' ? 'leftFoot' : 'rightFoot';
    }
  }
  return null;
}

function collectNumberedChains(bones: THREE.Bone[], keyword: RegExp): THREE.Bone[][] {
  const groups = new Map<string, { idx: number; bone: THREE.Bone }[]>();
  for (const b of bones) {
    const lname = b.name.toLowerCase();
    if (!keyword.test(lname)) continue;
    if (lname.endsWith('end') || lname.includes('charakitend') || lname.includes('fold')) continue;
    const m = b.name.match(/^(.*?)[_\-\.]?(\d+)$/);
    if (!m) continue;
    const prefix = m[1];
    const idx = parseInt(m[2], 10);
    let list = groups.get(prefix);
    if (!list) {
      list = [];
      groups.set(prefix, list);
    }
    list.push({ idx, bone: b });
  }

  const chains: THREE.Bone[][] = [];
  const sortedKeys = Array.from(groups.keys()).sort();
  for (const key of sortedKeys) {
    const entries = groups.get(key)!;
    entries.sort((a, b) => a.idx - b.idx);
    if (entries.length >= 1) {
      chains.push(entries.map((e) => e.bone));
    }
  }
  return chains;
}

function buildArmChain(
  side: 'left' | 'right',
  shoulder: THREE.Bone | null,
  upperArm: THREE.Bone | undefined,
  lowerArm: THREE.Bone | undefined,
  hand: THREE.Bone | undefined,
): ArmChainRig | null {
  if (!upperArm || !lowerArm || !hand) return null;
  const pU = new THREE.Vector3();
  const pL = new THREE.Vector3();
  const pH = new THREE.Vector3();
  upperArm.getWorldPosition(pU);
  lowerArm.getWorldPosition(pL);
  hand.getWorldPosition(pH);
  const upperLen = Math.max(0.01, pU.distanceTo(pL));
  const lowerLen = Math.max(0.01, pL.distanceTo(pH));
  const restSideSign: -1 | 1 = pU.x >= 0 ? 1 : -1;
  return { side, shoulder, upperArm, lowerArm, hand, upperLen, lowerLen, restSideSign };
}

/**
 * Inspects a loaded GLB scene to resolve humanoid bones, arm IK chains,
 * secondary spring chains (tail, ahoge, hair, skirt, ribbons), and morph meshes.
 */
export function resolveGlbHumanoidRig(scene: THREE.Group): GlbHumanoidRig {
  scene.updateMatrixWorld(true);

  const bones: Partial<Record<HumanoidBoneKey, THREE.Bone>> = {};
  const restPoses = new Map<THREE.Bone, BoneRestPose>();
  const allBones: THREE.Bone[] = [];
  const morphMeshes: THREE.Mesh[] = [];
  const skirtFoldBones: THREE.Bone[] = [];

  scene.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) {
      const bone = obj as THREE.Bone;
      allBones.push(bone);
      restPoses.set(bone, {
        bone,
        restQuat: bone.quaternion.clone(),
        restPos: bone.position.clone(),
      });
      const key = classifyHumanoidBone(bone.name);
      if (key && !bones[key]) {
        bones[key] = bone;
      }
      if (bone.name.toLowerCase().includes('skirtfold')) {
        skirtFoldBones.push(bone);
      }
    }
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
      morphMeshes.push(mesh);
    }
  });

  const leftArm = buildArmChain(
    'left',
    bones.leftShoulder ?? null,
    bones.leftUpperArm,
    bones.leftLowerArm,
    bones.leftHand,
  );
  const rightArm = buildArmChain(
    'right',
    bones.rightShoulder ?? null,
    bones.rightUpperArm,
    bones.rightLowerArm,
    bones.rightHand,
  );

  // Determine viewer-left (-X) and viewer-right (+X) from actual rest-pose X coordinates
  let viewerLeftArm: ArmChainRig | null = null;
  let viewerRightArm: ArmChainRig | null = null;
  if (leftArm && rightArm) {
    if (leftArm.restSideSign < 0) {
      viewerLeftArm = leftArm;
      viewerRightArm = rightArm;
    } else {
      viewerLeftArm = rightArm;
      viewerRightArm = leftArm;
    }
  } else {
    const single = leftArm ?? rightArm;
    if (single) {
      if (single.restSideSign < 0) viewerLeftArm = single;
      else viewerRightArm = single;
    }
  }

  const tailChains = collectNumberedChains(allBones, /tail(?!_?[lr])|whale_tail/);
  const ahogeChains = collectNumberedChains(allBones, /ahoge/);
  const hairChains = collectNumberedChains(allBones, /hair/);
  const skirtChains = collectNumberedChains(allBones, /skirt/);
  const ribbonChains = collectNumberedChains(allBones, /ribbon/);

  const restBounds = new THREE.Box3().setFromObject(scene);

  return {
    scene,
    bones,
    restPoses,
    allBones,
    leftArm,
    rightArm,
    viewerLeftArm,
    viewerRightArm,
    tailChains,
    ahogeChains,
    hairChains,
    skirtChains,
    ribbonChains,
    skirtFoldBones,
    morphMeshes,
    restBounds,
  };
}

/**
 * Resets a bone's local quaternion (and optionally position) back to its captured rest pose.
 */
export function resetBoneToRest(rig: GlbHumanoidRig, bone: THREE.Bone | null | undefined, resetPos = false): void {
  if (!bone) return;
  const rest = rig.restPoses.get(bone);
  if (!rest) return;
  bone.quaternion.copy(rest.restQuat);
  if (resetPos) bone.position.copy(rest.restPos);
}

/**
 * Applies a world-axis or parent-aligned Euler rotation delta ON TOP of a bone's rest pose,
 * expressed in character-root space (`+X` right, `+Y` up, `+Z` forward).
 *
 * Because Blender/VRM bones can have arbitrary rest roll matrices, expressing procedural
 * pitch/yaw/roll in character space and conjugating into the bone's local frame ensures
 * predictable, rig-independent motion across any GLB humanoid!
 */
export class CharacterSpaceBoneRotator {
  private readonly tmpParentWorldQ = new THREE.Quaternion();
  private readonly tmpRootWorldQ = new THREE.Quaternion();
  private readonly tmpDeltaCharQ = new THREE.Quaternion();
  private readonly tmpDeltaWorldQ = new THREE.Quaternion();
  private readonly tmpBoneWorldQ = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  /**
   * Resets `bone` to rest pose and applies an Euler rotation `(pitchX, yawY, rollZ)`
   * defined in `charRoot`'s local coordinate frame (`+X` right, `+Y` up, `+Z` forward).
   */
  public apply(
    rig: GlbHumanoidRig,
    charRoot: THREE.Object3D,
    bone: THREE.Bone | null | undefined,
    pitchX: number,
    yawY: number,
    rollZ: number,
    preserveCurrent = false,
  ): void {
    if (!bone || !bone.parent) return;
    const rest = rig.restPoses.get(bone);
    if (!rest) return;

    if (!preserveCurrent) {
      bone.quaternion.copy(rest.restQuat);
    }

    bone.parent.updateWorldMatrix(true, false);
    bone.parent.getWorldQuaternion(this.tmpParentWorldQ);
    charRoot.getWorldQuaternion(this.tmpRootWorldQ);

    // Current bone world orientation = parentWorldQ * bone.quaternion
    this.tmpBoneWorldQ.copy(this.tmpParentWorldQ).multiply(bone.quaternion);

    // Desired rotation delta in character space -> world space:
    // R_delta_world = R_root * R_delta_char * R_root^-1
    this.tmpEuler.set(pitchX, yawY, rollZ, 'YXZ');
    this.tmpDeltaCharQ.setFromEuler(this.tmpEuler);
    this.tmpDeltaWorldQ
      .copy(this.tmpRootWorldQ)
      .multiply(this.tmpDeltaCharQ)
      .multiply(this.tmpRootWorldQ.clone().invert());

    // Apply world delta to bone's world orientation, then convert back to parent-local
    this.tmpBoneWorldQ.premultiply(this.tmpDeltaWorldQ);
    bone.quaternion.copy(this.tmpParentWorldQ).invert().multiply(this.tmpBoneWorldQ);
  }
}

// ---------------------------------------------------------------------------
// Zero-allocation analytic 2-bone arm IK solver
// ---------------------------------------------------------------------------

export class TwoBoneIKSolver {
  private readonly pA = new THREE.Vector3();
  private readonly pB = new THREE.Vector3();
  private readonly pC = new THREE.Vector3();
  private readonly toTarget = new THREE.Vector3();
  private readonly toTargetDir = new THREE.Vector3();
  private readonly poleVec = new THREE.Vector3();
  private readonly bendDir = new THREE.Vector3();
  private readonly curDirAB = new THREE.Vector3();
  private readonly curDirBC = new THREE.Vector3();
  private readonly desiredDirAB = new THREE.Vector3();
  private readonly desiredB = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  private readonly desiredDirBC = new THREE.Vector3();
  private readonly qParentWorld = new THREE.Quaternion();
  private readonly qBoneWorld = new THREE.Quaternion();
  private readonly qDeltaWorld = new THREE.Quaternion();

  /**
   * Solves 2-bone IK for `arm` in world space so `arm.hand` reaches `targetWorld`
   * while bending the elbow smoothly toward `poleWorld`.
   *
   * Prerequisites: spine/chest/shoulder transforms for the current frame are already applied.
   * Returns the clamped reach ratio `dist / maxReach` (useful for torso lean feedback).
   */
  public solve(
    rig: GlbHumanoidRig,
    arm: ArmChainRig,
    targetWorld: THREE.Vector3,
    poleWorld: THREE.Vector3,
    maxReachFraction = 0.988,
  ): number {
    const upperRest = rig.restPoses.get(arm.upperArm);
    const lowerRest = rig.restPoses.get(arm.lowerArm);
    if (!upperRest || !lowerRest || !arm.upperArm.parent) return 0;

    // 1. Reset arm segments to rest pose and refresh world matrices from parent down
    arm.upperArm.quaternion.copy(upperRest.restQuat);
    arm.lowerArm.quaternion.copy(lowerRest.restQuat);
    arm.upperArm.parent.updateWorldMatrix(true, false);
    arm.upperArm.updateMatrixWorld(true);

    // 2. Measure true world-space joint positions & segment lengths (handles arbitrary model/root scale)
    arm.upperArm.getWorldPosition(this.pA);
    arm.lowerArm.getWorldPosition(this.pB);
    arm.hand.getWorldPosition(this.pC);

    const len1 = this.pA.distanceTo(this.pB);
    const len2 = this.pB.distanceTo(this.pC);
    if (len1 < 1e-5 || len2 < 1e-5) return 0;

    this.toTarget.subVectors(targetWorld, this.pA);
    const rawDist = this.toTarget.length();
    const minDist = Math.abs(len1 - len2) + 0.008 * (len1 + len2);
    const maxDist = (len1 + len2) * maxReachFraction;

    if (rawDist < 1e-5) return 0;

    // Soft knee compression near max extension so elbow doesn't pop stiffly straight
    let d = rawDist;
    const softStart = maxDist * 0.90;
    if (d > softStart) {
      const over = d - softStart;
      const room = maxDist - softStart;
      d = softStart + room * (1 - Math.exp(-over / Math.max(1e-4, room)));
    }
    d = Math.max(minDist, Math.min(maxDist, d));

    this.toTargetDir.copy(this.toTarget).multiplyScalar(1 / rawDist);
    this.desiredTarget.copy(this.pA).addScaledVector(this.toTargetDir, d);

    // 3. Law of cosines for upper-arm elevation inside the IK bend plane
    const cosAlpha = Math.max(-1, Math.min(1, (len1 * len1 + d * d - len2 * len2) / (2 * len1 * d)));
    const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

    // 4. Construct elbow bend direction perpendicular to shoulder->target, pointing toward poleWorld
    this.poleVec.subVectors(poleWorld, this.pA);
    const proj = this.poleVec.dot(this.toTargetDir);
    this.bendDir.copy(this.poleVec).addScaledVector(this.toTargetDir, -proj);
    if (this.bendDir.lengthSq() < 1e-6) {
      // Fallback: bend downward (-Y)
      this.bendDir.set(0, -1, 0);
      this.bendDir.addScaledVector(this.toTargetDir, -this.bendDir.dot(this.toTargetDir));
      if (this.bendDir.lengthSq() < 1e-6) {
        this.bendDir.set(arm.restSideSign, 0, -0.5);
      }
    }
    this.bendDir.normalize();

    // 5. Desired upper-arm direction & elbow world point
    this.desiredDirAB
      .copy(this.toTargetDir)
      .multiplyScalar(cosAlpha)
      .addScaledVector(this.bendDir, sinAlpha)
      .normalize();
    this.desiredB.copy(this.pA).addScaledVector(this.desiredDirAB, len1);

    // 6. Swing upperArm from rest world direction to desiredDirAB
    this.curDirAB.subVectors(this.pB, this.pA).normalize();
    this.qDeltaWorld.setFromUnitVectors(this.curDirAB, this.desiredDirAB);

    arm.upperArm.parent.getWorldQuaternion(this.qParentWorld);
    arm.upperArm.getWorldQuaternion(this.qBoneWorld);
    this.qBoneWorld.premultiply(this.qDeltaWorld);
    arm.upperArm.quaternion.copy(this.qParentWorld).invert().multiply(this.qBoneWorld);
    arm.upperArm.updateMatrixWorld(true);

    // 7. Swing lowerArm from updated world direction to desiredDirBC
    arm.lowerArm.getWorldPosition(this.pB);
    arm.hand.getWorldPosition(this.pC);
    this.curDirBC.subVectors(this.pC, this.pB).normalize();
    this.desiredDirBC.subVectors(this.desiredTarget, this.pB).normalize();

    this.qDeltaWorld.setFromUnitVectors(this.curDirBC, this.desiredDirBC);
    arm.upperArm.getWorldQuaternion(this.qParentWorld);
    arm.lowerArm.getWorldQuaternion(this.qBoneWorld);
    this.qBoneWorld.premultiply(this.qDeltaWorld);
    arm.lowerArm.quaternion.copy(this.qParentWorld).invert().multiply(this.qBoneWorld);
    arm.lowerArm.updateMatrixWorld(true);

    return rawDist / (len1 + len2);
  }
}

// ---------------------------------------------------------------------------
// Multi-mesh morph-target expression driver
// ---------------------------------------------------------------------------

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
  weightScale: number;
}

type ChannelId =
  | 'blink'
  | 'blinkLeft'
  | 'blinkRight'
  | 'happyEye'
  | 'happyBrow'
  | 'happyMouth'
  | 'relaxedEye'
  | 'relaxedBrow'
  | 'relaxedMouth'
  | 'angryEye'
  | 'angryBrow'
  | 'angryMouth'
  | 'sadEye'
  | 'sadBrow'
  | 'sadMouth'
  | 'surprisedEye'
  | 'surprisedBrow'
  | 'surprisedMouth'
  | 'mouthAa'
  | 'mouthOh'
  | 'mouthEe';

const MORPH_CHANNEL_PATTERNS: Record<ChannelId, { patterns: RegExp[]; scale?: number }> = {
  blink: { patterns: [/^ea_blink$/i, /^blink$/i, /^fcl_eye_close$/i] },
  blinkLeft: { patterns: [/^ea_blink_l$/i, /^blink_?l$/i, /^blinkleft$/i, /^eyeblinkleft$/i] },
  blinkRight: { patterns: [/^ea_blink_r$/i, /^blink_?r$/i, /^blinkright$/i, /^eyeblinkright$/i] },
  happyEye: { patterns: [/^ea_happy_eye$/i, /^fcl_eye_joy$/i, /^happy$/i, /^joy$/i] },
  happyBrow: { patterns: [/^ea_brow_happy$/i, /^fcl_brw_joy$/i] },
  happyMouth: { patterns: [/^ea_happy_mouth$/i, /^fcl_mth_joy$/i, /^smile$/i] },
  relaxedEye: { patterns: [/^ea_relaxed_eye$/i, /^relaxed$/i] },
  relaxedBrow: { patterns: [/^ea_brow_relaxed$/i] },
  relaxedMouth: { patterns: [/^ea_relaxed_mouth$/i] },
  angryEye: { patterns: [/^ea_angry_eye$/i, /^angry$/i, /^fcl_eye_angry$/i] },
  angryBrow: { patterns: [/^ea_brow_angry$/i, /^fcl_brw_angry$/i] },
  angryMouth: { patterns: [/^ea_angry_mouth$/i, /^fcl_mth_angry$/i] },
  sadEye: { patterns: [/^ea_sad_eye$/i, /^sad$/i, /^sorrow$/i, /^fcl_eye_sorrow$/i] },
  sadBrow: { patterns: [/^ea_brow_sad$/i, /^fcl_brw_sorrow$/i] },
  sadMouth: { patterns: [/^ea_sad_mouth$/i, /^fcl_mth_sorrow$/i] },
  surprisedEye: { patterns: [/^ea_surprised_eye$/i, /^surprised$/i, /^fcl_eye_surprised$/i] },
  surprisedBrow: { patterns: [/^ea_brow_surprised$/i, /^fcl_brw_surprised$/i], scale: 0.65 },
  surprisedMouth: { patterns: [/^ea_surprised_mouth$/i, /^fcl_mth_surprised$/i] },
  mouthAa: { patterns: [/^ea_aa$/i, /^aa$/i, /^fcl_mth_a$/i, /^jawopen$/i] },
  mouthOh: { patterns: [/^ea_oh$/i, /^oh$/i, /^ea_ou$/i, /^ou$/i, /^fcl_mth_o$/i] },
  mouthEe: { patterns: [/^ea_ee$/i, /^ee$/i, /^ea_ih$/i, /^ih$/i, /^fcl_mth_e$/i] },
};

/**
 * Drives morph targets across all facial submeshes simultaneously while preventing
 * eyelid double-deformation when blinking overlaps with eye expressions.
 */
export class GlbExpressionDriver {
  private readonly channels = new Map<ChannelId, MorphBinding[]>();
  private readonly meshes: THREE.Mesh[];

  constructor(morphMeshes: THREE.Mesh[]) {
    this.meshes = morphMeshes;
    for (const [channelId, spec] of Object.entries(MORPH_CHANNEL_PATTERNS) as [
      ChannelId,
      { patterns: RegExp[]; scale?: number },
    ][]) {
      const bindings: MorphBinding[] = [];
      for (const mesh of morphMeshes) {
        const dict = mesh.morphTargetDictionary;
        if (!dict) continue;
        for (const [targetName, idx] of Object.entries(dict)) {
          if (spec.patterns.some((re) => re.test(targetName))) {
            bindings.push({ mesh, index: idx, weightScale: spec.scale ?? 1.0 });
            break;
          }
        }
      }
      if (bindings.length > 0) {
        this.channels.set(channelId, bindings);
      }
    }
  }

  public getMorphTargetCount(): number {
    if (this.meshes.length === 0) return 0;
    const dict = this.meshes[0].morphTargetDictionary;
    return dict ? Object.keys(dict).length : 0;
  }

  public apply(w: ExpressionWeights): void {
    // Zero all influences cleanly first
    for (const mesh of this.meshes) {
      const inf = mesh.morphTargetInfluences;
      if (!inf) continue;
      for (let i = 0; i < inf.length; i++) inf[i] = 0;
    }

    const clamp01 = (v: number | undefined): number => (v ? Math.max(0, Math.min(1, v)) : 0);

    const blink = clamp01(w.blink);
    const blinkL = clamp01(w.blinkLeft);
    const blinkR = clamp01(w.blinkRight);
    const happy = clamp01(w.happy);
    const relaxed = clamp01(w.relaxed);
    const angry = clamp01(w.angry);
    const sad = clamp01(w.sad);
    const surprised = clamp01(w.surprised);
    const mouthOpen = clamp01(w.mouthOpen);
    const mouthOh = clamp01(w.mouthOh);
    const mouthEe = clamp01(w.mouthEe);

    // Prevent eyelid double-push clipping when blinking overlaps with eye expressions
    const maxBlink = Math.max(blink, blinkL, blinkR);
    const eyeGuard = 1 - maxBlink * 0.88;

    // Prevent mouth double-push when vowel open overlaps with emotion mouth
    const vowelMax = Math.max(mouthOpen, mouthOh, mouthEe);
    const mouthGuard = 1 - vowelMax * 0.65;

    this.setChannel('blink', blink);
    this.setChannel('blinkLeft', blinkL * (1 - blink));
    this.setChannel('blinkRight', blinkR * (1 - blink));

    this.setChannel('happyEye', happy * eyeGuard);
    this.setChannel('happyBrow', happy);
    this.setChannel('happyMouth', happy * mouthGuard);

    this.setChannel('relaxedEye', relaxed * eyeGuard);
    this.setChannel('relaxedBrow', relaxed);
    this.setChannel('relaxedMouth', relaxed * mouthGuard);

    this.setChannel('angryEye', angry * eyeGuard);
    this.setChannel('angryBrow', angry);
    this.setChannel('angryMouth', angry * mouthGuard);

    this.setChannel('sadEye', sad * eyeGuard);
    this.setChannel('sadBrow', sad);
    this.setChannel('sadMouth', sad * mouthGuard);

    this.setChannel('surprisedEye', surprised * eyeGuard);
    this.setChannel('surprisedBrow', surprised);
    this.setChannel('surprisedMouth', surprised * mouthGuard);

    this.setChannel('mouthAa', mouthOpen);
    this.setChannel('mouthOh', mouthOh);
    this.setChannel('mouthEe', mouthEe);
  }

  private setChannel(id: ChannelId, value: number): void {
    if (value <= 1e-4) return;
    const list = this.channels.get(id);
    if (!list) return;
    for (const b of list) {
      const inf = b.mesh.morphTargetInfluences;
      if (!inf || b.index >= inf.length) continue;
      const next = Math.min(1, value * b.weightScale);
      if (next > inf[b.index]) {
        inf[b.index] = next;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Clean GPU disposal
// ---------------------------------------------------------------------------

const MATERIAL_TEXTURE_SLOTS = [
  'map',
  'emissiveMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'lightMap',
] as const;

export function disposeGlbObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        (mesh as THREE.SkinnedMesh).skeleton?.dispose();
      }
      if (mesh.geometry) geometries.add(mesh.geometry);
      if (mesh.material) {
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of list) {
          if (m) materials.add(m);
        }
      }
    }
  });

  for (const mat of materials) {
    const rec = mat as unknown as Record<string, unknown>;
    for (const slot of MATERIAL_TEXTURE_SLOTS) {
      const tex = rec[slot];
      if (tex && (tex as THREE.Texture).isTexture) {
        textures.add(tex as THREE.Texture);
      }
    }
    mat.dispose();
  }

  for (const tex of textures) {
    tex.dispose();
  }

  for (const geo of geometries) {
    geo.dispose();
  }

  root.clear();
}
