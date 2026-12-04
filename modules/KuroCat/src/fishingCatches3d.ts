import * as THREE from 'three';
import type { FishingCatchId } from './fishingTypes';

export const WEARABLE_CROWN_CALIBRATION = {
  scale: 1.26,
  position: [0, 0.425, 0.02] as const,
  rotation: [-0.07, 0, -0.02] as const,
} as const;

export interface CatchModelsBundle {
  root: THREE.Group;
  models: Record<FishingCatchId, THREE.Group>;
  /** Wearable 3D golden crown calibrated to perch cleanly on KuroCat's headMount between the ears. */
  wearableCrown: THREE.Group;
  setActive(id: FishingCatchId): void;
  /**
   * Step 3D animation for the showcased caught item.
   * Uses strictly incremental phase accumulation (zero `Math.sin(t * dynamicFreq)`).
   * Returns `{ splashBurst, splashColor }` so live struggling fish/lobster spray water droplets while flopping.
   */
  animate(id: FishingCatchId, dt: number): { splashBurst: boolean; splashColor: string };
  /** Dispose all geometries, materials, and procedural CanvasTextures owned by this bundle. */
  dispose(): void;
}

const TAU = Math.PI * 2;

function disposeObject3DResources(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry) geometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat) continue;
        materials.add(mat);
        if (mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshBasicMaterial) {
          if (mat.map) textures.add(mat.map);
        }
      }
    }
  });

  for (const tex of textures) {
    if (tex instanceof THREE.CanvasTexture) {
      const img = tex.image as HTMLCanvasElement | undefined;
      if (img && typeof img.width === 'number' && typeof img.height === 'number') {
        img.width = 1;
        img.height = 1;
      }
    }
    tex.dispose();
  }
  for (const mat of materials) {
    mat.dispose();
  }
  for (const geo of geometries) {
    geo.dispose();
  }
}

// =============================================================================
// Procedural Textures (Warm Stylized High-Craft Materials)
// =============================================================================

function createRoastedDrumstickTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const g = canvas.getContext('2d');
  if (g) {
    // Warm honey-roasted golden-caramel vertical gradient (top = apex, bottom = bone cuff)
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#b45309');
    grad.addColorStop(0.2, '#d97706');
    grad.addColorStop(0.52, '#e58e18');
    grad.addColorStop(0.78, '#c2590a');
    grad.addColorStop(1.0, '#92400e');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);

    // Subtle crispy toasted glaze patches & caramel blisters
    for (let i = 0; i < 42; i++) {
      const x = ((i * 67 + 19) % 240) + 8;
      const y = ((i * 53 + 29) % 210) + 22;
      const rx = 5 + (i % 5) * 3.2;
      const ry = 3.5 + ((i * 3) % 4) * 2.1;
      g.fillStyle =
        i % 3 === 0
          ? 'rgba(120, 44, 12, 0.24)'
          : i % 3 === 1
            ? 'rgba(251, 191, 36, 0.22)'
            : 'rgba(180, 83, 9, 0.20)';
      g.beginPath();
      g.ellipse(x, y, rx, ry, ((i % 7) - 3) * 0.22, 0, TAU);
      g.fill();
    }

    // Fine crispy seasoning freckles
    for (let i = 0; i < 64; i++) {
      const x = (i * 97 + 13) % 256;
      const y = ((i * 41 + 17) % 214) + 18;
      g.fillStyle = i % 4 === 0 ? 'rgba(254, 243, 199, 0.28)' : 'rgba(92, 34, 8, 0.30)';
      g.beginPath();
      g.arc(x, y, 1.4 + (i % 3) * 0.7, 0, TAU);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createSalmonSkinTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const g = canvas.getContext('2d');
  if (g) {
    // Top = silver-blue dorsal back; middle = rosy coral-orange flank; bottom = pearly silver belly
    const bodyGrad = g.createLinearGradient(0, 0, 0, 256);
    bodyGrad.addColorStop(0.0, '#365f7e');
    bodyGrad.addColorStop(0.24, '#4b7a9e');
    bodyGrad.addColorStop(0.4, '#7aa4be');
    bodyGrad.addColorStop(0.5, '#fb7185');
    bodyGrad.addColorStop(0.66, '#fb923c');
    bodyGrad.addColorStop(0.8, '#f8d8c8');
    bodyGrad.addColorStop(0.9, '#f1f5f9');
    bodyGrad.addColorStop(1.0, '#e2e8f0');
    g.fillStyle = bodyGrad;
    g.fillRect(0, 0, 256, 256);

    // Subtle creamy fat-marbling chevron accents along the rosy coral-orange flank (exact 12-tile seamless wrap)
    g.strokeStyle = 'rgba(255, 247, 237, 0.44)';
    g.lineWidth = 3.2;
    g.lineCap = 'round';
    const tileW = 256 / 12;
    for (let k = -1; k <= 12; k++) {
      const x = k * tileW;
      g.beginPath();
      g.moveTo(x, 118);
      g.quadraticCurveTo(x + 9, 148, x - 3, 182);
      g.stroke();
    }

    // Iridescent scale shimmer arcs across lateral line
    g.strokeStyle = 'rgba(255, 255, 255, 0.20)';
    g.lineWidth = 1.2;
    for (let row = 0; row < 5; row++) {
      const y = 78 + row * 19;
      for (let col = 0; col < 15; col++) {
        const x = col * 18 + (row % 2) * 9;
        g.beginPath();
        g.arc(x, y, 7, -0.7, 0.7);
        g.stroke();
      }
    }

    // Classic Atlantic salmon dark dorsal speckles
    for (let i = 0; i < 46; i++) {
      const x = ((i * 59 + 11) % 248) + 4;
      const y = ((i * 29 + 7) % 86) + 12;
      const r = 1.8 + (i % 3) * 1.1;
      g.fillStyle = i % 3 === 0 ? 'rgba(15, 23, 42, 0.56)' : 'rgba(30, 58, 95, 0.48)';
      g.beginPath();
      g.ellipse(x, y, r * 1.15, r * 0.85, 0.2, 0, TAU);
      g.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// =============================================================================
// 1. Roasted Drumstick Builder (🍗 鲜嫩大鸡腿 — NOT alive!)
// =============================================================================

interface DrumstickRig {
  group: THREE.Group;
  spinGroup: THREE.Group;
  inner: THREE.Group;
}

function buildDrumstick3D(): DrumstickRig {
  const group = new THREE.Group();
  const spinGroup = new THREE.Group();
  const inner = new THREE.Group();

  const roastTex = createRoastedDrumstickTexture();
  const meatMat = new THREE.MeshStandardMaterial({
    map: roastTex,
    color: '#ffffff',
    emissive: '#78350f',
    emissiveIntensity: 0.14,
    roughness: 0.28,
    metalness: 0.06,
  });
  const crispyPatchMat = new THREE.MeshStandardMaterial({
    color: '#b45309',
    emissive: '#7c2d12',
    emissiveIntensity: 0.12,
    roughness: 0.24,
    metalness: 0.08,
  });
  const glazeShineMat = new THREE.MeshStandardMaterial({
    color: '#f59e0b',
    emissive: '#d97706',
    emissiveIntensity: 0.18,
    roughness: 0.16,
    metalness: 0.1,
  });
  const cuffMat = new THREE.MeshStandardMaterial({
    color: '#9a3412',
    roughness: 0.42,
    metalness: 0.04,
  });
  const boneMat = new THREE.MeshStandardMaterial({
    color: '#faf5e8',
    emissive: '#e7dec8',
    emissiveIntensity: 0.08,
    roughness: 0.55,
    metalness: 0.02,
  });

  // Sculpted plump tapered drumstick meat lobe (y from -0.055 to +0.208)
  const meatProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.024, -0.055),
    new THREE.Vector2(0.046, -0.042),
    new THREE.Vector2(0.078, -0.01),
    new THREE.Vector2(0.108, 0.036),
    new THREE.Vector2(0.122, 0.088),
    new THREE.Vector2(0.114, 0.136),
    new THREE.Vector2(0.088, 0.175),
    new THREE.Vector2(0.048, 0.199),
    new THREE.Vector2(0.001, 0.208),
  ];
  const meatGeo = new THREE.LatheGeometry(meatProfile, 26);
  const meatMesh = new THREE.Mesh(meatGeo, meatMat);
  meatMesh.scale.set(1.06, 1.0, 0.94);
  inner.add(meatMesh);

  // Subtle plump roasted shoulder swell for organic hand-sculpted silhouette
  const swell = new THREE.Mesh(new THREE.SphereGeometry(0.095, 18, 14), meatMat);
  swell.scale.set(0.96, 1.15, 0.86);
  swell.position.set(0.024, 0.082, 0.012);
  inner.add(swell);

  // Crispy browned glaze patches & appetizing blister highlights
  const patches: ReadonlyArray<{
    pos: [number, number, number];
    scale: [number, number, number];
    rot: [number, number, number];
    glossy: boolean;
  }> = [
    { pos: [0.068, 0.115, 0.072], scale: [1.35, 0.85, 0.45], rot: [0.25, 0.65, -0.2], glossy: true },
    { pos: [-0.072, 0.095, 0.07], scale: [1.15, 0.72, 0.4], rot: [0.2, -0.7, 0.25], glossy: false },
    { pos: [0.015, 0.165, 0.064], scale: [1.1, 0.68, 0.36], rot: [-0.45, 0.15, 0.1], glossy: true },
    { pos: [-0.045, 0.035, -0.082], scale: [1.2, 0.8, 0.4], rot: [-0.2, -0.5, 0.15], glossy: false },
    { pos: [0.062, 0.048, -0.076], scale: [1.05, 0.72, 0.38], rot: [-0.25, 0.6, -0.2], glossy: true },
  ];
  const patchGeo = new THREE.SphereGeometry(0.028, 12, 10);
  for (const p of patches) {
    const m = new THREE.Mesh(patchGeo, p.glossy ? glazeShineMat : crispyPatchMat);
    m.position.set(p.pos[0], p.pos[1], p.pos[2]);
    m.scale.set(p.scale[0], p.scale[1], p.scale[2]);
    m.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
    inner.add(m);
  }

  // Browned roasted meat collar cuff gripping the bone shaft
  const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.013, 10, 20), cuffMat);
  cuff.rotation.x = Math.PI / 2;
  cuff.position.y = -0.05;
  inner.add(cuff);

  // Ivory-white bone shaft (bottom-to-top order for outward LatheGeometry normals)
  const boneProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.027, -0.178),
    new THREE.Vector2(0.021, -0.152),
    new THREE.Vector2(0.0185, -0.118),
    new THREE.Vector2(0.02, -0.082),
    new THREE.Vector2(0.024, -0.045),
  ];
  const boneShaft = new THREE.Mesh(new THREE.LatheGeometry(boneProfile, 16), boneMat);
  inner.add(boneShaft);

  // Classic twin white bone knuckle balls
  const knuckleGeo = new THREE.SphereGeometry(0.029, 14, 12);
  for (const s of [-1, 1] as const) {
    const knuckle = new THREE.Mesh(knuckleGeo, boneMat);
    knuckle.scale.set(1.06, 0.94, 0.94);
    knuckle.position.set(s * 0.02, -0.185, 0);
    inner.add(knuckle);
  }

  // Cute ~35° diagonal appetizing presentation angle
  inner.rotation.set(0.12, 0.22, -0.61);
  spinGroup.add(inner);
  group.add(spinGroup);
  group.visible = false;

  return { group, spinGroup, inner };
}

// =============================================================================
// 2. Live Struggling Atlantic Salmon Builder (🍣 活蹦大三文鱼)
// =============================================================================

interface SalmonRig {
  group: THREE.Group;
  whole: THREE.Group;
  headGroup: THREE.Group;
  jawPivot: THREE.Group;
  finL: THREE.Group;
  finR: THREE.Group;
  midPivot: THREE.Group;
  tailPivot: THREE.Group;
}

function createForkedTailGeo(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0.0, 0.022);
  shape.quadraticCurveTo(0.045, 0.068, 0.102, 0.095);
  shape.quadraticCurveTo(0.082, 0.042, 0.056, 0.004);
  shape.lineTo(0.056, -0.004);
  shape.quadraticCurveTo(0.082, -0.042, 0.102, -0.095);
  shape.quadraticCurveTo(0.045, -0.068, 0.0, -0.022);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.01,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 12,
  });
  geo.translate(0, 0, -0.005);
  return geo;
}

function createDorsalFinGeo(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.045, 0);
  shape.quadraticCurveTo(-0.01, 0.062, 0.048, 0.054);
  shape.quadraticCurveTo(0.042, 0.022, 0.052, 0);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.008,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -0.004);
  return geo;
}

function createPectoralFinGeo(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.01);
  shape.quadraticCurveTo(0.042, 0.024, 0.072, -0.006);
  shape.quadraticCurveTo(0.052, -0.036, 0.006, -0.016);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.007,
    bevelEnabled: true,
    bevelThickness: 0.0025,
    bevelSize: 0.0025,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -0.0035);
  return geo;
}

function buildSalmon3D(): SalmonRig {
  const group = new THREE.Group();
  const whole = new THREE.Group();

  const skinTex = createSalmonSkinTexture();
  const bodyMat = new THREE.MeshStandardMaterial({
    map: skinTex,
    color: '#ffffff',
    emissive: '#3b2434',
    emissiveIntensity: 0.1,
    roughness: 0.18,
    metalness: 0.24,
  });
  const dorsalMat = new THREE.MeshStandardMaterial({
    color: '#4b7a9e',
    emissive: '#1e3a5f',
    emissiveIntensity: 0.12,
    roughness: 0.24,
    metalness: 0.25,
  });
  const coralFinMat = new THREE.MeshStandardMaterial({
    color: '#fb923c',
    emissive: '#c2410c',
    emissiveIntensity: 0.16,
    roughness: 0.22,
    metalness: 0.28,
  });
  const tailFinMat = new THREE.MeshStandardMaterial({
    color: '#fb8554',
    emissive: '#ea580c',
    emissiveIntensity: 0.18,
    roughness: 0.2,
    metalness: 0.34,
  });
  const gillMat = new THREE.MeshStandardMaterial({
    color: '#648fb0',
    roughness: 0.22,
    metalness: 0.32,
  });
  const mouthCavityMat = new THREE.MeshStandardMaterial({
    color: '#881337',
    roughness: 0.65,
  });
  const scleraMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: '#cbd5e1',
    emissiveIntensity: 0.16,
    roughness: 0.14,
  });
  const pupilMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.08,
    metalness: 0.15,
  });
  const glintMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });

  // --- 1) HEAD & FRONT TORSO GROUP ---
  const headGroup = new THREE.Group();
  headGroup.position.set(-0.025, 0, 0);

  const headBody = new THREE.Mesh(new THREE.SphereGeometry(0.086, 22, 16), bodyMat);
  headBody.scale.set(1.42, 0.96, 0.68);
  headBody.position.set(-0.042, 0.0, 0);
  headGroup.add(headBody);

  const snout = new THREE.Mesh(new THREE.SphereGeometry(0.052, 16, 12), dorsalMat);
  snout.scale.set(1.32, 0.72, 0.64);
  snout.position.set(-0.125, 0.012, 0);
  headGroup.add(snout);

  // Cute gaping mouth cavity + articulated lower jaw
  const mouthCavity = new THREE.Mesh(new THREE.SphereGeometry(0.026, 12, 10), mouthCavityMat);
  mouthCavity.scale.set(1.15, 0.85, 0.75);
  mouthCavity.position.set(-0.152, -0.012, 0);
  headGroup.add(mouthCavity);

  const jawPivot = new THREE.Group();
  jawPivot.position.set(-0.12, -0.026, 0);
  const lowerJaw = new THREE.Mesh(
    new THREE.SphereGeometry(0.032, 12, 10),
    new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.25, metalness: 0.22 }),
  );
  lowerJaw.scale.set(1.38, 0.44, 0.72);
  lowerJaw.position.set(-0.028, -0.008, 0);
  jawPivot.add(lowerJaw);
  headGroup.add(jawPivot);

  // Expressive wide glossy fish eyes + curved gill covers on both sides
  const scleraGeo = new THREE.SphereGeometry(0.024, 14, 12);
  const pupilGeo = new THREE.SphereGeometry(0.0145, 12, 10);
  const glintGeo = new THREE.SphereGeometry(0.0055, 8, 8);
  const gillGeo = new THREE.TorusGeometry(0.044, 0.007, 8, 16, Math.PI * 0.86);

  for (const s of [-1, 1] as const) {
    const sclera = new THREE.Mesh(scleraGeo, scleraMat);
    sclera.scale.set(1.0, 1.0, 0.65);
    sclera.position.set(-0.098, 0.024, s * 0.046);

    const pupil = new THREE.Mesh(pupilGeo, pupilMat);
    pupil.scale.set(1.0, 1.0, 0.68);
    pupil.position.set(-0.103, 0.024, s * 0.056);

    const glint = new THREE.Mesh(glintGeo, glintMat);
    glint.position.set(-0.107, 0.031, s * 0.063);

    const gill = new THREE.Mesh(gillGeo, gillMat);
    gill.position.set(-0.052, -0.002, s * 0.056);
    gill.rotation.set(0, s * 0.28, -Math.PI * 0.43);

    headGroup.add(sclera, pupil, glint, gill);
  }

  // Flapping pectoral fins (`finL`, `finR`)
  const pecGeo = createPectoralFinGeo();
  const finL = new THREE.Group();
  finL.position.set(-0.032, -0.036, 0.052);
  const finLMesh = new THREE.Mesh(pecGeo, coralFinMat);
  finLMesh.rotation.set(0.24, -0.22, -0.18);
  finL.add(finLMesh);

  const finR = new THREE.Group();
  finR.position.set(-0.032, -0.036, -0.052);
  const finRMesh = new THREE.Mesh(pecGeo, coralFinMat);
  finRMesh.rotation.set(-0.24, 0.22, -0.18);
  finR.add(finRMesh);

  headGroup.add(finL, finR);

  // Swept dorsal fin on upper back
  const dorsalFin = new THREE.Mesh(createDorsalFinGeo(), dorsalMat);
  dorsalFin.position.set(0.015, 0.072, 0);
  headGroup.add(dorsalFin);

  whole.add(headGroup);

  // --- 2) MID BODY PIVOT (Articulated Horizontal S-Curve Bend) ---
  const midPivot = new THREE.Group();
  midPivot.position.set(-0.012, 0, 0);

  const midBody = new THREE.Mesh(new THREE.SphereGeometry(0.082, 22, 16), bodyMat);
  midBody.scale.set(1.36, 0.92, 0.62);
  midBody.position.set(0.052, 0, 0);
  midPivot.add(midBody);

  // Iconic salmon adipose fin
  const adipose = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), dorsalMat);
  adipose.scale.set(1.3, 0.95, 0.42);
  adipose.position.set(0.095, 0.068, 0);
  adipose.rotation.z = -0.35;
  midPivot.add(adipose);

  // Small coral-tinted pelvic & anal fin underneath
  const pelvicFin = new THREE.Mesh(pecGeo, coralFinMat);
  pelvicFin.scale.setScalar(0.66);
  pelvicFin.position.set(0.038, -0.066, 0);
  pelvicFin.rotation.z = -0.58;
  midPivot.add(pelvicFin);

  // --- 3) TAIL PIVOT (Child of midPivot — Slaps Wide & Hard) ---
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0.112, 0, 0);

  const peduncle = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 12), bodyMat);
  peduncle.scale.set(1.48, 0.8, 0.56);
  peduncle.position.set(0.025, 0, 0);
  tailPivot.add(peduncle);

  const tailFin = new THREE.Mesh(createForkedTailGeo(), tailFinMat);
  tailFin.position.set(0.056, 0, 0);
  tailPivot.add(tailFin);

  const rayMat = new THREE.MeshBasicMaterial({
    color: '#ffedd5',
    transparent: true,
    opacity: 0.72,
  });
  const rayGeo = new THREE.CylinderGeometry(0.0025, 0.004, 0.088, 6);
  for (const ang of [-0.42, 0.42]) {
    const ray = new THREE.Mesh(rayGeo, rayMat);
    ray.rotation.z = Math.PI / 2 - ang;
    ray.position.set(0.104, Math.sin(ang) * 0.044, 0);
    tailPivot.add(ray);
  }

  midPivot.add(tailPivot);
  whole.add(midPivot);

  group.add(whole);
  group.visible = false;

  return { group, whole, headGroup, jawPivot, finL, finR, midPivot, tailPivot };
}

// =============================================================================
// 3. Live Wildly Struggling King Lobster Builder (🦞 霸王活龙虾)
// =============================================================================

interface LobsterRig {
  group: THREE.Group;
  whole: THREE.Group;
  antennaL: THREE.Group;
  antennaR: THREE.Group;
  clawArmL: THREE.Group;
  clawArmR: THREE.Group;
  thumbL: THREE.Group;
  thumbR: THREE.Group;
  legsL: THREE.Group[];
  legsR: THREE.Group[];
  tailSeg1: THREE.Group;
  tailSeg2: THREE.Group;
  tailFan: THREE.Group;
}

function createLobsterPincerUpperGeo(side: -1 | 1): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.022);
  shape.quadraticCurveTo(side * 0.044, -0.008, side * 0.052, 0.036);
  shape.quadraticCurveTo(side * 0.058, 0.095, side * 0.012, 0.132);
  shape.quadraticCurveTo(-side * 0.012, 0.136, -side * 0.018, 0.118);
  shape.quadraticCurveTo(side * 0.016, 0.086, side * 0.006, 0.052);
  shape.quadraticCurveTo(-side * 0.018, 0.038, -side * 0.028, 0.01);
  shape.quadraticCurveTo(-side * 0.026, -0.018, 0, -0.022);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.028,
    bevelEnabled: true,
    bevelThickness: 0.011,
    bevelSize: 0.008,
    bevelSegments: 3,
    curveSegments: 12,
  });
  geo.translate(0, 0, -0.014);
  return geo;
}

function createLobsterThumbGeo(side: -1 | 1): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.quadraticCurveTo(-side * 0.024, 0.025, -side * 0.026, 0.058);
  shape.quadraticCurveTo(-side * 0.02, 0.088, side * 0.006, 0.092);
  shape.quadraticCurveTo(side * 0.012, 0.078, -side * 0.002, 0.05);
  shape.quadraticCurveTo(side * 0.004, 0.022, 0.008 * side, 0.004);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.02,
    bevelEnabled: true,
    bevelThickness: 0.007,
    bevelSize: 0.005,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -0.01);
  return geo;
}

function buildLobster3D(): LobsterRig {
  const group = new THREE.Group();
  const whole = new THREE.Group();

  const carapaceMat = new THREE.MeshStandardMaterial({
    color: '#dc2626',
    emissive: '#7f1d1d',
    emissiveIntensity: 0.14,
    roughness: 0.26,
    metalness: 0.12,
  });
  const jointMat = new THREE.MeshStandardMaterial({
    color: '#f97316',
    emissive: '#9a3412',
    emissiveIntensity: 0.14,
    roughness: 0.3,
    metalness: 0.1,
  });
  const bellyMat = new THREE.MeshStandardMaterial({
    color: '#991b1b',
    roughness: 0.42,
    metalness: 0.06,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.06,
    metalness: 0.18,
  });
  const glintMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const toothMat = new THREE.MeshStandardMaterial({
    color: '#fed7aa',
    roughness: 0.38,
  });

  // --- 1) GLOSSY CRIMSON CARAPACE (CEPHALOTHORAX) ---
  const carapace = new THREE.Mesh(new THREE.SphereGeometry(0.084, 20, 16), carapaceMat);
  carapace.scale.set(0.92, 1.32, 0.72);
  carapace.position.set(0, 0.048, 0.004);
  whole.add(carapace);

  const underside = new THREE.Mesh(new THREE.SphereGeometry(0.072, 16, 12), bellyMat);
  underside.scale.set(0.84, 1.18, 0.52);
  underside.position.set(0, 0.042, -0.022);
  whole.add(underside);

  const rostrum = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.062, 10), carapaceMat);
  rostrum.position.set(0, 0.172, 0.024);
  rostrum.rotation.x = 0.25;
  whole.add(rostrum);

  const collarRim = new THREE.Mesh(new THREE.TorusGeometry(0.064, 0.01, 8, 18), jointMat);
  collarRim.rotation.x = Math.PI / 2;
  collarRim.scale.set(1.06, 0.72, 1.0);
  collarRim.position.set(0, -0.042, 0.002);
  whole.add(collarRim);

  // Twin cute glossy black eyes on short stalks
  const stalkGeo = new THREE.CylinderGeometry(0.008, 0.011, 0.036, 8);
  const eyeBallGeo = new THREE.SphereGeometry(0.019, 12, 10);
  const glintGeo = new THREE.SphereGeometry(0.0055, 8, 8);
  for (const s of [-1, 1] as const) {
    const stalk = new THREE.Mesh(stalkGeo, jointMat);
    stalk.position.set(s * 0.035, 0.144, 0.036);
    stalk.rotation.set(0.32, 0, -s * 0.35);

    const eye = new THREE.Mesh(eyeBallGeo, eyeMat);
    eye.position.set(s * 0.042, 0.16, 0.044);

    const glint = new THREE.Mesh(glintGeo, glintMat);
    glint.position.set(s * 0.046, 0.166, 0.06);

    whole.add(stalk, eye, glint);
  }

  // --- 2) TWIN LONG SWEEPING ORANGE-RED ANTENNAE ---
  const buildAntenna = (s: -1 | 1): THREE.Group => {
    const antPivot = new THREE.Group();
    antPivot.position.set(s * 0.026, 0.156, 0.028);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(s * 0.045, 0.078, 0.022),
      new THREE.Vector3(s * 0.125, 0.132, 0.006),
      new THREE.Vector3(s * 0.195, 0.152, -0.03),
    ]);
    const mainWhip = new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.0055, 6, false), jointMat);
    antPivot.add(mainWhip);

    const shortCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.004, 0.006),
      new THREE.Vector3(s * 0.024, 0.046, 0.028),
      new THREE.Vector3(s * 0.042, 0.082, 0.024),
    ]);
    const shortWhip = new THREE.Mesh(
      new THREE.TubeGeometry(shortCurve, 8, 0.0038, 5, false),
      carapaceMat,
    );
    antPivot.add(shortWhip);

    return antPivot;
  };
  const antennaL = buildAntenna(-1);
  const antennaR = buildAntenna(1);
  whole.add(antennaL, antennaR);

  // --- 3) TWO HUGE ICONIC LOBSTER PINCERS WITH ARTICULATED SNAPPING THUMBS ---
  const jointSphereGeo = new THREE.SphereGeometry(0.022, 10, 8);
  const upperArmGeo = new THREE.CylinderGeometry(0.017, 0.014, 0.072, 10);
  const toothGeo = new THREE.SphereGeometry(0.0065, 6, 6);
  const hingeGeo = new THREE.SphereGeometry(0.013, 8, 8);

  const buildClawArm = (s: -1 | 1): { arm: THREE.Group; thumb: THREE.Group } => {
    const arm = new THREE.Group();
    arm.position.set(s * 0.068, 0.102, 0.018);

    const shoulder = new THREE.Mesh(jointSphereGeo, jointMat);
    arm.add(shoulder);

    const upperArm = new THREE.Mesh(upperArmGeo, carapaceMat);
    upperArm.position.set(s * 0.032, 0.022, 0.018);
    upperArm.rotation.set(0.32, 0, -s * 0.92);
    arm.add(upperArm);

    const elbow = new THREE.Mesh(jointSphereGeo, jointMat);
    elbow.position.set(s * 0.062, 0.044, 0.034);
    arm.add(elbow);

    const clawHead = new THREE.Group();
    clawHead.position.set(s * 0.068, 0.056, 0.038);
    clawHead.rotation.set(0.18, -s * 0.24, -s * 0.22);

    const upperPincer = new THREE.Mesh(createLobsterPincerUpperGeo(s), carapaceMat);
    clawHead.add(upperPincer);

    for (let k = 0; k < 3; k++) {
      const tooth = new THREE.Mesh(toothGeo, toothMat);
      tooth.position.set(s * (0.007 - k * 0.003), 0.062 + k * 0.018, 0);
      clawHead.add(tooth);
    }

    const thumb = new THREE.Group();
    thumb.position.set(-s * 0.012, 0.032, 0);
    const thumbMesh = new THREE.Mesh(createLobsterThumbGeo(s), jointMat);
    thumb.add(thumbMesh);

    const thumbHinge = new THREE.Mesh(hingeGeo, carapaceMat);
    thumb.add(thumbHinge);

    clawHead.add(thumb);
    arm.add(clawHead);

    return { arm, thumb };
  };

  const leftClaw = buildClawArm(-1);
  const rightClaw = buildClawArm(1);
  const clawArmL = leftClaw.arm;
  const clawArmR = rightClaw.arm;
  const thumbL = leftClaw.thumb;
  const thumbR = rightClaw.thumb;
  whole.add(clawArmL, clawArmR);

  // --- 4) 8 THIN WALKING LEGS (4 PER SIDE) ---
  const legsL: THREE.Group[] = [];
  const legsR: THREE.Group[] = [];
  const femurGeo = new THREE.CylinderGeometry(0.0085, 0.007, 0.066, 7);
  const tibiaGeo = new THREE.CylinderGeometry(0.0068, 0.0032, 0.072, 6);
  const kneeGeo = new THREE.SphereGeometry(0.009, 7, 6);

  for (const s of [-1, 1] as const) {
    const targetArr = s === -1 ? legsL : legsR;
    for (let i = 0; i < 4; i++) {
      const legPivot = new THREE.Group();
      const yOff = 0.056 - i * 0.034;
      const xOff = s * (0.068 - i * 0.003);
      legPivot.position.set(xOff, yOff, -0.002);

      const femur = new THREE.Mesh(femurGeo, jointMat);
      femur.position.set(s * 0.028, -0.004, 0.008);
      femur.rotation.set(0.22, 0, s * 1.42);

      const knee = new THREE.Mesh(kneeGeo, carapaceMat);
      knee.position.set(s * 0.056, -0.008, 0.016);

      const tibia = new THREE.Mesh(tibiaGeo, carapaceMat);
      tibia.position.set(s * 0.076, -0.036, 0.018);
      tibia.rotation.set(0.12, 0, s * 0.62);

      legPivot.add(femur, knee, tibia);
      whole.add(legPivot);
      targetArr.push(legPivot);
    }
  }

  // --- 5) ARTICULATED CURLING & SLAPPING TAIL (tailSeg1 -> tailSeg2 -> tailFan) ---
  const buildTailSegment = (width: number, height: number, depth: number): THREE.Group => {
    const seg = new THREE.Group();
    const shell = new THREE.Mesh(new THREE.SphereGeometry(width, 16, 12), carapaceMat);
    shell.scale.set(1.08, height / width, depth / width);
    shell.position.set(0, -height * 0.55, 0.004);

    const trim = new THREE.Mesh(new THREE.TorusGeometry(width * 0.94, 0.0085, 8, 16), jointMat);
    trim.rotation.x = Math.PI / 2;
    trim.scale.set(1.08, depth / width, 1.0);
    trim.position.set(0, -height * 0.95, 0.004);

    const under = new THREE.Mesh(new THREE.SphereGeometry(width * 0.85, 12, 8), bellyMat);
    under.scale.set(0.96, (height * 0.8) / width, (depth * 0.55) / width);
    under.position.set(0, -height * 0.55, -depth * 0.34);

    seg.add(shell, trim, under);
    return seg;
  };

  const tailSeg1 = buildTailSegment(0.06, 0.06, 0.044);
  tailSeg1.position.set(0, -0.046, 0);

  const tailSeg2 = buildTailSegment(0.049, 0.054, 0.036);
  tailSeg2.position.set(0, -0.058, 0);

  const tailFan = new THREE.Group();
  tailFan.position.set(0, -0.052, 0);

  const telson = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 10), carapaceMat);
  telson.scale.set(1.05, 0.85, 0.55);
  telson.position.set(0, -0.018, 0.002);
  tailFan.add(telson);

  const centerBlade = new THREE.Mesh(new THREE.SphereGeometry(0.042, 14, 10), carapaceMat);
  centerBlade.scale.set(0.86, 1.24, 0.24);
  centerBlade.position.set(0, -0.056, 0.002);
  const centerTip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), jointMat);
  centerTip.scale.set(0.9, 0.8, 0.28);
  centerTip.position.set(0, -0.088, 0.002);
  tailFan.add(centerBlade, centerTip);

  const sideBladeGeo = new THREE.SphereGeometry(0.038, 12, 10);
  const sideInnerGeo = new THREE.SphereGeometry(0.03, 10, 8);
  for (const s of [-1, 1] as const) {
    const sideBlade = new THREE.Mesh(sideBladeGeo, jointMat);
    sideBlade.scale.set(0.76, 1.22, 0.22);
    sideBlade.position.set(s * 0.044, -0.048, 0.002);
    sideBlade.rotation.z = s * 0.52;

    const sideInner = new THREE.Mesh(sideInnerGeo, carapaceMat);
    sideInner.scale.set(0.72, 1.05, 0.26);
    sideInner.position.set(s * 0.038, -0.042, 0.004);
    sideInner.rotation.z = s * 0.52;

    tailFan.add(sideBlade, sideInner);
  }

  tailSeg2.add(tailFan);
  tailSeg1.add(tailSeg2);
  whole.add(tailSeg1);

  whole.rotation.x = 0.16;
  group.add(whole);
  group.visible = false;

  return {
    group,
    whole,
    antennaL,
    antennaR,
    clawArmL,
    clawArmR,
    thumbL,
    thumbR,
    legsL,
    legsR,
    tailSeg1,
    tailSeg2,
    tailFan,
  };
}

// =============================================================================
// 4. Royal Golden Crown Builder (👑 失落的黄金皇冠 & Permanent HeadMount Wearable)
// =============================================================================

interface CrownBuildResult {
  group: THREE.Group;
  gemMaterials: THREE.ShaderMaterial[];
}

/**
 * Self-lit studio shader matching KuroCatEngine3D's light-free Three.js scene
 * (WebGL 1.0 + WebGL 2.0 compatible) so the 1% Golden Crown gleams radiantly both
 * inside fishing mode AND when permanently worn on KuroCat's head outside fishing mode.
 */
function createCrownStudioMat(opts: {
  color: string;
  rim: string;
  spec: number;
  specPow: number;
  rimAmt: number;
  ambientLift?: number;
  glowColor?: string;
  glowIntensity?: number;
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(opts.color) },
      uRim: { value: new THREE.Color(opts.rim) },
      uGlow: { value: new THREE.Color(opts.glowColor ?? '#000000') },
      uGlowAmt: { value: opts.glowIntensity ?? 0 },
      uSpec: { value: opts.spec },
      uSpecPow: { value: opts.specPow },
      uRimAmt: { value: opts.rimAmt },
      uAmbientLift: { value: opts.ambientLift ?? 0.56 },
    },
    vertexShader: `
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalV = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uBase;
      uniform vec3 uRim;
      uniform vec3 uGlow;
      uniform float uGlowAmt;
      uniform float uSpec;
      uniform float uSpecPow;
      uniform float uRimAmt;
      uniform float uAmbientLift;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vec3 N = normalize(vNormalV);
        vec3 V = normalize(vViewPos);
        vec3 L1 = normalize(vec3(0.38, 0.76, 0.52));
        vec3 L2 = normalize(vec3(-0.55, 0.35, 0.45));
        float wrap1 = clamp(dot(N, L1) * 0.52 + 0.58, 0.25, 1.18);
        float fill2 = max(dot(N, L2), 0.0) * 0.24;
        vec3 col = uBase * (mix(uAmbientLift, 1.12, wrap1) + fill2);
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        float spec1 = pow(max(dot(N, H1), 0.0), uSpecPow) * uSpec;
        float spec2 = pow(max(dot(N, H2), 0.0), uSpecPow * 0.65) * uSpec * 0.38;
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.3) * uRimAmt;
        col += mix(vec3(1.0), uRim, 0.42) * (spec1 + spec2) + uRim * fres + uGlow * uGlowAmt;
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function createCrownSpireGeo(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.056, 0);
  shape.quadraticCurveTo(-0.042, 0.032, -0.024, 0.068);
  shape.quadraticCurveTo(-0.01, 0.104, 0, 0.122);
  shape.quadraticCurveTo(0.01, 0.104, 0.024, 0.068);
  shape.quadraticCurveTo(0.042, 0.032, 0.056, 0);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.016,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.translate(0, 0, -0.008);
  return geo;
}

function buildRoyalCrown3DInternal(scale: number): CrownBuildResult {
  const group = new THREE.Group();

  // Polished royal gold circlet material (self-lit studio gold — gleams with or without Three.js scene lights)
  const goldMat = createCrownStudioMat({
    color: '#f5b82e',
    rim: '#fef08a',
    spec: 0.68,
    specPow: 34,
    rimAmt: 0.42,
    ambientLift: 0.62,
    glowColor: '#92400e',
    glowIntensity: 0.12,
  });

  // Bright champagne-gold accent pearls & embossed trim
  const pearlGoldMat = createCrownStudioMat({
    color: '#fde067',
    rim: '#fffbeb',
    spec: 0.82,
    specPow: 44,
    rimAmt: 0.48,
    ambientLift: 0.68,
    glowColor: '#b45309',
    glowIntensity: 0.12,
  });

  // Deep royal crimson velvet inner cushion dome
  const velvetMat = createCrownStudioMat({
    color: '#991b1b',
    rim: '#f87171',
    spec: 0.12,
    specPow: 10,
    rimAmt: 0.24,
    ambientLift: 0.54,
    glowColor: '#450a0a',
    glowIntensity: 0.1,
  });

  // Solid-walled flared golden base circlet
  const bandProfile: THREE.Vector2[] = [
    new THREE.Vector2(0.162, 0.0),
    new THREE.Vector2(0.178, 0.0),
    new THREE.Vector2(0.184, 0.036),
    new THREE.Vector2(0.194, 0.072),
    new THREE.Vector2(0.176, 0.072),
    new THREE.Vector2(0.167, 0.036),
    new THREE.Vector2(0.162, 0.0),
  ];
  const circlet = new THREE.Mesh(new THREE.LatheGeometry(bandProfile, 32), goldMat);
  group.add(circlet);

  // Embossed lower & upper golden rim moldings
  const lowerRim = new THREE.Mesh(new THREE.TorusGeometry(0.178, 0.011, 10, 32), pearlGoldMat);
  lowerRim.rotation.x = Math.PI / 2;
  lowerRim.position.y = 0.008;

  const upperRim = new THREE.Mesh(new THREE.TorusGeometry(0.187, 0.009, 10, 32), pearlGoldMat);
  upperRim.rotation.x = Math.PI / 2;
  upperRim.position.y = 0.072;
  group.add(lowerRim, upperRim);

  // Deep royal crimson velvet cushion dome nested inside the gold band
  const velvetDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.17, 24, 14, 0, TAU, 0, Math.PI * 0.58),
    velvetMat,
  );
  velvetDome.scale.set(1.0, 0.78, 1.0);
  velvetDome.position.y = 0.022;
  group.add(velvetDome);

  // Regal gold top button orb crowning the velvet dome
  const topFinial = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 10), pearlGoldMat);
  topFinial.position.y = 0.155;
  group.add(topFinial);

  // 5 sculpted golden crown spires around the rim (spire #0 centered straight front at +Z)
  const spireGeo = createCrownSpireGeo();
  const pearlOrbGeo = new THREE.SphereGeometry(0.022, 14, 12);
  const spireCount = 5;

  for (let i = 0; i < spireCount; i++) {
    const ang = (i / spireCount) * TAU;
    const spirePivot = new THREE.Group();
    spirePivot.rotation.y = ang;

    const spireHolder = new THREE.Group();
    spireHolder.position.set(0, 0.068, 0.185);
    spireHolder.rotation.x = 0.22;

    const spireMesh = new THREE.Mesh(spireGeo, goldMat);
    spireHolder.add(spireMesh);

    const pearlOrb = new THREE.Mesh(pearlOrbGeo, pearlGoldMat);
    pearlOrb.position.set(0, 0.128, 0);
    spireHolder.add(pearlOrb);

    spirePivot.add(spireHolder);
    group.add(spirePivot);
  }

  // Alternating glowing faceted royal gems set around the golden circlet band
  const gemPalette: ReadonlyArray<{ color: string; rim: string; glow: string }> = [
    { color: '#ef4444', rim: '#fecaca', glow: '#b91c1c' }, // Ruby (front centerpiece)
    { color: '#3b82f6', rim: '#bfdbfe', glow: '#1d4ed8' }, // Sapphire
    { color: '#10b981', rim: '#a7f3d0', glow: '#047857' }, // Emerald
    { color: '#fde047', rim: '#fef9c3', glow: '#ca8a04' }, // Royal Gold Topaz
  ];
  const gemMaterials = gemPalette.map((spec) =>
    createCrownStudioMat({
      color: spec.color,
      rim: spec.rim,
      spec: 0.95,
      specPow: 52,
      rimAmt: 0.45,
      ambientLift: 0.72,
      glowColor: spec.glow,
      glowIntensity: 0.32,
    }),
  );

  const primaryGemGeo = new THREE.OctahedronGeometry(0.022, 0);
  const accentGemGeo = new THREE.OctahedronGeometry(0.015, 0);
  const bezelPrimaryGeo = new THREE.TorusGeometry(0.023, 0.0045, 8, 16);
  const bezelAccentGeo = new THREE.TorusGeometry(0.016, 0.0038, 8, 14);

  const primaryIndices = [0, 1, 2, 3, 1];
  const accentIndices = [3, 2, 0, 1, 2];

  for (let i = 0; i < spireCount; i++) {
    const angP = (i / spireCount) * TAU;
    const pHolder = new THREE.Group();
    pHolder.rotation.y = angP;

    const pGem = new THREE.Mesh(primaryGemGeo, gemMaterials[primaryIndices[i]]);
    pGem.scale.set(0.86, 1.15, 0.62);
    pGem.position.set(0, 0.039, 0.189);

    const pBezel = new THREE.Mesh(bezelPrimaryGeo, pearlGoldMat);
    pBezel.position.set(0, 0.039, 0.186);

    pHolder.add(pGem, pBezel);
    group.add(pHolder);

    const angA = ((i + 0.5) / spireCount) * TAU;
    const aHolder = new THREE.Group();
    aHolder.rotation.y = angA;

    const aGem = new THREE.Mesh(accentGemGeo, gemMaterials[accentIndices[i]]);
    aGem.scale.set(0.95, 0.95, 0.6);
    aGem.position.set(0, 0.039, 0.187);

    const aBezel = new THREE.Mesh(bezelAccentGeo, pearlGoldMat);
    aBezel.position.set(0, 0.039, 0.184);

    aHolder.add(aGem, aBezel);
    group.add(aHolder);
  }

  group.scale.setScalar(scale);
  return { group, gemMaterials };
}

/**
 * Public 3D Royal Golden Crown factory.
 * Reusable by `KuroCatEngine3D` so KuroCat can permanently wear the 1% Golden Crown
 * on `headMount` even outside fishing mode.
 */
export function buildRoyalCrown3D(scale = WEARABLE_CROWN_CALIBRATION.scale): THREE.Group {
  return buildRoyalCrown3DInternal(scale).group;
}

interface CrownShowcaseRig {
  group: THREE.Group;
  inner: THREE.Group;
  halo: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  sparkles: THREE.Mesh[];
  gemMaterials: THREE.ShaderMaterial[];
}

function buildShowcaseCrown3D(): CrownShowcaseRig {
  const group = new THREE.Group();
  const built = buildRoyalCrown3DInternal(1.0);
  const inner = built.group;
  inner.position.y = -0.075;
  group.add(inner);

  // Subtle golden shimmer halo ring orbiting the showcase crown
  const haloMat = new THREE.MeshBasicMaterial({
    color: '#fde047',
    transparent: true,
    opacity: 0.56,
  });
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.228, 0.0075, 10, 40), haloMat);
  halo.rotation.set(Math.PI * 0.45, 0.15, 0);
  halo.position.y = 0.005;
  group.add(halo);

  // 4 gleaming golden diamond sparkles floating around the crown
  const sparkleGeo = new THREE.OctahedronGeometry(0.018, 0);
  const sparkleMat = new THREE.MeshBasicMaterial({
    color: '#fef9c3',
    transparent: true,
    opacity: 0.9,
  });
  const sparkles: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i++) {
    const sp = new THREE.Mesh(sparkleGeo, sparkleMat);
    sp.scale.set(0.65, 1.45, 0.65);
    const a = (i / 4) * TAU + Math.PI * 0.25;
    sp.position.set(Math.cos(a) * 0.22, i % 2 === 0 ? 0.095 : -0.045, Math.sin(a) * 0.22);
    group.add(sp);
    sparkles.push(sp);
  }

  group.visible = false;
  return {
    group,
    inner,
    halo,
    haloMat,
    sparkles,
    gemMaterials: built.gemMaterials,
  };
}

// =============================================================================
// Public Factory: createCatchModelsBundle()
// =============================================================================

export function createCatchModelsBundle(): CatchModelsBundle {
  const root = new THREE.Group();

  const drumstick = buildDrumstick3D();
  const salmon = buildSalmon3D();
  const lobster = buildLobster3D();
  const crown = buildShowcaseCrown3D();

  root.add(drumstick.group, salmon.group, lobster.group, crown.group);

  const models: Record<FishingCatchId, THREE.Group> = {
    drumstick: drumstick.group,
    salmon: salmon.group,
    lobster: lobster.group,
    crown: crown.group,
  };

  // Pre-calibrated wearable crown for KuroCat's headMount (perches cleanly between the two ears)
  const wearableCrown = buildRoyalCrown3D(WEARABLE_CROWN_CALIBRATION.scale);
  wearableCrown.position.set(
    WEARABLE_CROWN_CALIBRATION.position[0],
    WEARABLE_CROWN_CALIBRATION.position[1],
    WEARABLE_CROWN_CALIBRATION.position[2],
  );
  wearableCrown.rotation.set(
    WEARABLE_CROWN_CALIBRATION.rotation[0],
    WEARABLE_CROWN_CALIBRATION.rotation[1],
    WEARABLE_CROWN_CALIBRATION.rotation[2],
  );
  wearableCrown.visible = false;

  // Strictly incremental phase accumulators (ZERO `Math.sin(t * dynamicFreq)`!)
  let drumBobPhase = 0;
  let drumSwayPhase = 0;
  let drumSpinPhase = 0;

  let salmonBurstPhase = 0;
  let salmonPhase = 0;
  let salmonArchPhase = 0;
  let salmonFinPhase = 0;
  let salmonJawPhase = 0;
  let salmonSplashCooldown = 0;

  let lobsterBurstPhase = 0;
  let lobsterClawPhase = 0;
  let lobsterClawAltPhase = 0;
  let lobsterAntPhase = 0;
  let lobsterLegPhase = 0;
  let lobsterTailPhase = 0;
  let lobsterBodyPhase = 0;
  let lobsterSplashCooldown = 0;

  let crownSpinPhase = 0;
  let crownFloatPhase = 0;
  let crownSparklePhase = 0;

  const setActive = (id: FishingCatchId): void => {
    models.drumstick.visible = id === 'drumstick';
    models.salmon.visible = id === 'salmon';
    models.lobster.visible = id === 'lobster';
    models.crown.visible = id === 'crown';
    salmonSplashCooldown = 0.08;
    lobsterSplashCooldown = 0.08;
  };

  const animate = (
    id: FishingCatchId,
    dt: number,
  ): { splashBurst: boolean; splashColor: string } => {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);

    if (id === 'drumstick') {
      // Gentle appetizing bob & slow rotation ONLY — NOT alive, no thrashing
      drumBobPhase = (drumBobPhase + safeDt * 2.4) % TAU;
      drumSwayPhase = (drumSwayPhase + safeDt * 1.35) % TAU;
      drumSpinPhase = (drumSpinPhase + safeDt * 0.95) % TAU;

      drumstick.inner.position.y = Math.sin(drumBobPhase) * 0.026;
      drumstick.inner.rotation.z = -0.61 + Math.sin(drumSwayPhase) * 0.06;
      drumstick.spinGroup.rotation.y = drumSpinPhase;

      return { splashBurst: false, splashColor: '#fef3c7' };
    }

    if (id === 'salmon') {
      // Live vigorously struggling articulated Atlantic salmon (strict incremental phases)
      salmonBurstPhase = (salmonBurstPhase + safeDt * 2.15) % TAU;
      const burst = 0.34 + 0.66 * Math.pow(0.5 + 0.5 * Math.sin(salmonBurstPhase), 1.5);

      const flopFreq = 12.0 + burst * 14.0;
      salmonPhase = (salmonPhase + safeDt * flopFreq) % TAU;
      salmonArchPhase = (salmonArchPhase + safeDt * (flopFreq * 0.5)) % TAU;
      salmonFinPhase = (salmonFinPhase + safeDt * (16.5 + burst * 18.0)) % TAU;
      salmonJawPhase = (salmonJawPhase + safeDt * (7.2 + burst * 5.4)) % TAU;

      const tailWave = Math.sin(salmonPhase - 1.72);
      salmon.headGroup.rotation.y = Math.sin(salmonPhase) * (0.16 + 0.18 * burst);
      salmon.midPivot.rotation.y = Math.sin(salmonPhase - 0.84) * (0.28 + 0.3 * burst);
      salmon.tailPivot.rotation.y = tailWave * (0.44 + 0.42 * burst);

      salmon.whole.rotation.z = Math.sin(salmonArchPhase) * (0.12 + 0.15 * burst);
      salmon.whole.rotation.x = Math.cos(salmonPhase - 0.35) * (0.15 + 0.19 * burst);
      salmon.whole.position.y = Math.abs(Math.sin(salmonArchPhase)) * (0.022 + 0.032 * burst);

      const finAmp = 0.42 + 0.34 * burst;
      salmon.finL.rotation.z = -0.22 + Math.sin(salmonFinPhase) * finAmp;
      salmon.finL.rotation.y = 0.24 + Math.cos(salmonFinPhase) * 0.36;
      salmon.finR.rotation.z = -0.22 + Math.sin(salmonFinPhase + 0.7) * finAmp;
      salmon.finR.rotation.y = -0.24 - Math.cos(salmonFinPhase + 0.7) * 0.36;

      salmon.jawPivot.rotation.z = 0.12 + (0.5 + 0.5 * Math.sin(salmonJawPhase)) * 0.28;

      salmonSplashCooldown = Math.max(0, salmonSplashCooldown - safeDt);
      let splashBurst = false;
      if (salmonSplashCooldown <= 0 && burst > 0.52 && Math.abs(tailWave) > 0.86) {
        splashBurst = true;
        salmonSplashCooldown = 0.35;
      }

      return { splashBurst, splashColor: '#d9f5ff' };
    }

    if (id === 'lobster') {
      // Live wildly struggling royal crimson king lobster (strict incremental phases)
      lobsterBurstPhase = (lobsterBurstPhase + safeDt * 1.95) % TAU;
      const burst = 0.36 + 0.64 * Math.pow(0.5 + 0.5 * Math.sin(lobsterBurstPhase), 1.4);

      lobsterClawPhase = (lobsterClawPhase + safeDt * (10.5 + burst * 14.5)) % TAU;
      lobsterClawAltPhase = (lobsterClawAltPhase + safeDt * (11.8 + burst * 15.0)) % TAU;
      lobsterAntPhase = (lobsterAntPhase + safeDt * (13.0 + burst * 14.5)) % TAU;
      lobsterLegPhase = (lobsterLegPhase + safeDt * (18.0 + burst * 18.0)) % TAU;
      lobsterTailPhase = (lobsterTailPhase + safeDt * (9.0 + burst * 12.5)) % TAU;
      lobsterBodyPhase = (lobsterBodyPhase + safeDt * (5.2 + burst * 4.6)) % TAU;

      const snapL = Math.pow(0.5 + 0.5 * Math.sin(lobsterClawPhase), 2.1);
      const snapR = Math.pow(0.5 + 0.5 * Math.sin(lobsterClawAltPhase + 1.25), 2.1);
      lobster.thumbL.rotation.z = -snapL * 0.68;
      lobster.thumbR.rotation.z = snapR * 0.68;

      lobster.clawArmL.rotation.z = 0.1 + Math.sin(lobsterClawPhase) * (0.14 + 0.12 * burst);
      lobster.clawArmL.rotation.x = Math.cos(lobsterClawPhase) * 0.18;
      lobster.clawArmR.rotation.z =
        -0.1 - Math.sin(lobsterClawAltPhase + 1.25) * (0.14 + 0.12 * burst);
      lobster.clawArmR.rotation.x = Math.cos(lobsterClawAltPhase + 1.25) * 0.18;

      const antAmp = 0.24 + 0.22 * burst;
      lobster.antennaL.rotation.z = 0.16 + Math.sin(lobsterAntPhase) * antAmp;
      lobster.antennaL.rotation.x = Math.cos(lobsterAntPhase) * 0.25;
      lobster.antennaR.rotation.z = -0.16 - Math.sin(lobsterAntPhase + Math.PI) * antAmp;
      lobster.antennaR.rotation.x = Math.cos(lobsterAntPhase + Math.PI) * 0.25;

      const legAmp = 0.28 + 0.24 * burst;
      for (let i = 0; i < lobster.legsL.length; i++) {
        const waveL = Math.sin(lobsterLegPhase + i * 0.85);
        const waveR = Math.sin(lobsterLegPhase + i * 0.85 + Math.PI * 0.65);
        lobster.legsL[i].rotation.z = waveL * legAmp;
        lobster.legsL[i].rotation.y = Math.cos(lobsterLegPhase + i * 0.85) * 0.22;
        lobster.legsR[i].rotation.z = -waveR * legAmp;
        lobster.legsR[i].rotation.y = -Math.cos(lobsterLegPhase + i * 0.85 + Math.PI * 0.65) * 0.22;
      }

      const tailWave1 = 0.5 + 0.5 * Math.sin(lobsterTailPhase);
      const tailWave2 = 0.5 + 0.5 * Math.sin(lobsterTailPhase - 0.55);
      const tailWave3 = 0.5 + 0.5 * Math.sin(lobsterTailPhase - 1.1);
      lobster.tailSeg1.rotation.x = -(0.1 + tailWave1 * (0.44 + 0.22 * burst));
      lobster.tailSeg2.rotation.x = -(0.14 + tailWave2 * (0.5 + 0.24 * burst));
      lobster.tailFan.rotation.x = -(0.12 + tailWave3 * (0.54 + 0.26 * burst));

      lobster.whole.rotation.z = Math.sin(lobsterBodyPhase) * (0.11 + 0.1 * burst);
      lobster.whole.rotation.y = Math.cos(lobsterBodyPhase) * (0.14 + 0.1 * burst);
      lobster.whole.position.y = Math.sin(lobsterTailPhase) * 0.022;

      lobsterSplashCooldown = Math.max(0, lobsterSplashCooldown - safeDt);
      let splashBurst = false;
      if (lobsterSplashCooldown <= 0 && burst > 0.5 && tailWave2 > 0.91) {
        splashBurst = true;
        lobsterSplashCooldown = 0.36;
      }

      return { splashBurst, splashColor: '#fecdd3' };
    }

    // Crown: smooth majestic regal spin + gentle float + sparkle pulse
    crownSpinPhase = (crownSpinPhase + safeDt * 1.15) % TAU;
    crownFloatPhase = (crownFloatPhase + safeDt * 2.15) % TAU;
    crownSparklePhase = (crownSparklePhase + safeDt * 3.8) % TAU;

    crown.inner.rotation.y = crownSpinPhase;
    crown.inner.position.y = -0.075 + Math.sin(crownFloatPhase) * 0.024;
    crown.inner.rotation.z = Math.sin(crownFloatPhase) * 0.045;

    crown.halo.rotation.z = -crownSpinPhase;
    const pulse = 0.5 + 0.5 * Math.sin(crownSparklePhase);
    crown.haloMat.opacity = 0.38 + pulse * 0.36;
    crown.halo.scale.setScalar(0.95 + pulse * 0.08);

    for (let i = 0; i < crown.sparkles.length; i++) {
      const sp = crown.sparkles[i];
      const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(crownSparklePhase + i * 1.57));
      sp.scale.set(0.62 * twinkle, 1.45 * twinkle, 0.62 * twinkle);
      sp.rotation.y = crownSpinPhase * 2;
    }
    for (let i = 0; i < crown.gemMaterials.length; i++) {
      crown.gemMaterials[i].uniforms.uGlowAmt.value =
        0.24 + 0.36 * (0.5 + 0.5 * Math.sin(crownSparklePhase + i * 1.2));
    }

    return { splashBurst: false, splashColor: '#fde047' };
  };

  const dispose = (): void => {
    wearableCrown.parent?.remove(wearableCrown);
    root.parent?.remove(root);
    disposeObject3DResources(root);
    disposeObject3DResources(wearableCrown);
  };

  return {
    root,
    models,
    wearableCrown,
    setActive,
    animate,
    dispose,
  };
}

// =============================================================================
// 5. Crisp 2D Canvas Vector Mini Icons (~28px diameter)
// =============================================================================

export function drawCatchMiniIcon(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  id: FishingCatchId,
  glow: boolean,
): void {
  c.save();
  c.translate(cx, cy);

  if (glow) {
    c.shadowColor =
      id === 'crown'
        ? 'rgba(253, 224, 71, 0.95)'
        : id === 'lobster'
          ? 'rgba(252, 165, 165, 0.90)'
          : id === 'salmon'
            ? 'rgba(186, 230, 253, 0.90)'
            : 'rgba(251, 191, 36, 0.85)';
    c.shadowBlur = 9;
  }

  if (id === 'drumstick') {
    // 🍗 Plump golden-brown roasted drumstick tilted ~35°
    c.rotate(-0.62);

    c.fillStyle = '#faf5e8';
    c.strokeStyle = '#1e1b18';
    c.lineWidth = 1.4;
    c.beginPath();
    c.rect(-2.4, 3, 4.8, 7.2);
    c.fill();
    c.stroke();

    for (const kx of [-2.6, 2.6]) {
      c.beginPath();
      c.arc(kx, 10.6, 3.0, 0, TAU);
      c.fill();
      c.stroke();
    }
    c.fillStyle = '#faf5e8';
    c.fillRect(-1.8, 3.4, 3.6, 7.2);

    const meatGrad = c.createRadialGradient(-2.5, -5.5, 1.5, 0, -3.5, 11);
    meatGrad.addColorStop(0, '#f59e0b');
    meatGrad.addColorStop(0.55, '#d97706');
    meatGrad.addColorStop(1, '#9a3412');
    c.fillStyle = meatGrad;
    c.strokeStyle = '#1e1b18';
    c.lineWidth = 1.45;
    c.beginPath();
    c.moveTo(-3.2, 4.2);
    c.bezierCurveTo(-9.2, 1.2, -9.6, -11.4, 0, -12.6);
    c.bezierCurveTo(9.6, -11.4, 9.2, 1.2, 3.2, 4.2);
    c.closePath();
    c.fill();
    c.stroke();

    c.strokeStyle = 'rgba(254, 243, 199, 0.88)';
    c.lineWidth = 1.9;
    c.lineCap = 'round';
    c.beginPath();
    c.arc(-1.8, -5.2, 4.6, Math.PI * 1.08, Math.PI * 1.56);
    c.stroke();

    c.fillStyle = '#7c2d12';
    c.beginPath();
    c.arc(3.5, -3.5, 1.1, 0, TAU);
    c.arc(1.8, -7.8, 0.9, 0, TAU);
    c.fill();
  } else if (id === 'salmon') {
    // 🍣 Lively leaping Atlantic salmon
    c.rotate(-0.18);

    c.fillStyle = '#4b7a9e';
    c.strokeStyle = '#0f172a';
    c.lineWidth = 1.25;
    c.beginPath();
    c.moveTo(-3, -6.5);
    c.quadraticCurveTo(0.5, -12.5, 5.2, -9.2);
    c.lineTo(4.2, -5.2);
    c.closePath();
    c.fill();
    c.stroke();

    c.fillStyle = '#fb923c';
    c.beginPath();
    c.moveTo(7.5, -1.5);
    c.lineTo(14.2, -7.2);
    c.quadraticCurveTo(11.6, 0, 14.2, 7.2);
    c.lineTo(7.5, 1.5);
    c.closePath();
    c.fill();
    c.stroke();

    c.save();
    c.beginPath();
    c.moveTo(-13.2, 0.5);
    c.bezierCurveTo(-11.2, -8.5, 3.2, -9.2, 9.2, -1.6);
    c.lineTo(9.2, 1.8);
    c.bezierCurveTo(3.2, 9.2, -10.8, 8.6, -13.2, 0.5);
    c.closePath();
    c.clip();

    c.fillStyle = '#f1f5f9';
    c.fillRect(-15, -12, 28, 24);

    const flankGrad = c.createLinearGradient(0, -3, 0, 6);
    flankGrad.addColorStop(0, '#fb7185');
    flankGrad.addColorStop(1, '#fb923c');
    c.fillStyle = flankGrad;
    c.fillRect(-15, -3.5, 28, 8.2);

    c.fillStyle = '#4b7a9e';
    c.fillRect(-15, -12, 28, 9.6);

    c.strokeStyle = 'rgba(255, 247, 237, 0.65)';
    c.lineWidth = 1.25;
    for (const mx of [-2, 1.8, 5.4]) {
      c.beginPath();
      c.moveTo(mx, -1.8);
      c.quadraticCurveTo(mx + 1.5, 1.2, mx - 0.5, 4.2);
      c.stroke();
    }

    c.fillStyle = '#1e293b';
    for (const [sx, sy] of [
      [-4.2, -5.2],
      [-0.6, -6.1],
      [3.0, -5.0],
      [5.5, -3.6],
    ] as const) {
      c.beginPath();
      c.arc(sx, sy, 0.9, 0, TAU);
      c.fill();
    }
    c.restore();

    c.strokeStyle = '#0f172a';
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(-13.2, 0.5);
    c.bezierCurveTo(-11.2, -8.5, 3.2, -9.2, 9.2, -1.6);
    c.lineTo(9.2, 1.8);
    c.bezierCurveTo(3.2, 9.2, -10.8, 8.6, -13.2, 0.5);
    c.closePath();
    c.stroke();

    c.strokeStyle = '#1e3a5f';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(-5.2, 0.4, 4.2, -0.75, 0.85);
    c.stroke();

    c.fillStyle = '#fb923c';
    c.strokeStyle = '#0f172a';
    c.lineWidth = 1.1;
    c.beginPath();
    c.ellipse(-2.2, 4.6, 3.4, 1.7, 0.42, 0, TAU);
    c.fill();
    c.stroke();

    c.fillStyle = '#ffffff';
    c.strokeStyle = '#0f172a';
    c.lineWidth = 1.0;
    c.beginPath();
    c.arc(-8.5, -1.4, 2.5, 0, TAU);
    c.fill();
    c.stroke();

    c.fillStyle = '#0f172a';
    c.beginPath();
    c.arc(-8.9, -1.4, 1.35, 0, TAU);
    c.fill();

    c.fillStyle = '#ffffff';
    c.beginPath();
    c.arc(-9.4, -2.0, 0.55, 0, TAU);
    c.fill();
  } else if (id === 'lobster') {
    // 🦞 Royal crimson king lobster
    c.strokeStyle = '#f97316';
    c.lineWidth = 1.5;
    c.lineCap = 'round';
    for (const s of [-1, 1] as const) {
      c.beginPath();
      c.moveTo(s * 2.2, -7.5);
      c.quadraticCurveTo(s * 6.5, -13.5, s * 11.8, -12.6);
      c.stroke();
    }

    c.strokeStyle = '#b91c1c';
    c.lineWidth = 1.5;
    for (const s of [-1, 1] as const) {
      for (let i = 0; i < 3; i++) {
        const ly = -1.5 + i * 3.0;
        c.beginPath();
        c.moveTo(s * 4.4, ly);
        c.lineTo(s * 9.6, ly + 1.8);
        c.stroke();
      }
    }

    c.fillStyle = '#f97316';
    c.strokeStyle = '#1e1b18';
    c.lineWidth = 1.25;
    for (const [tx, rot] of [
      [-4.2, 0.42],
      [4.2, -0.42],
      [0, 0],
    ] as const) {
      c.save();
      c.translate(tx, 10.6);
      c.rotate(rot);
      c.beginPath();
      c.ellipse(0, 0, 2.7, 3.6, 0, 0, TAU);
      c.fill();
      c.stroke();
      c.restore();
    }

    c.fillStyle = '#dc2626';
    c.strokeStyle = '#1e1b18';
    c.lineWidth = 1.35;
    c.beginPath();
    c.ellipse(0, 6.2, 3.8, 4.4, 0, 0, TAU);
    c.fill();
    c.stroke();

    c.beginPath();
    c.ellipse(0, -1.6, 5.4, 6.8, 0, 0, TAU);
    c.fill();
    c.stroke();

    c.strokeStyle = '#fb923c';
    c.lineWidth = 1.1;
    c.beginPath();
    c.moveTo(-3.2, 4.8);
    c.lineTo(3.2, 4.8);
    c.moveTo(-2.7, 7.4);
    c.lineTo(2.7, 7.4);
    c.stroke();

    for (const s of [-1, 1] as const) {
      c.strokeStyle = '#f97316';
      c.lineWidth = 2.0;
      c.beginPath();
      c.moveTo(s * 4.6, -4.4);
      c.lineTo(s * 9.0, -5.8);
      c.stroke();

      c.fillStyle = '#dc2626';
      c.strokeStyle = '#1e1b18';
      c.lineWidth = 1.3;
      c.beginPath();
      c.moveTo(s * 9.0, -4.4);
      c.quadraticCurveTo(s * 13.6, -7.2, s * 10.6, -12.2);
      c.lineTo(s * 8.6, -8.5);
      c.lineTo(s * 6.8, -11.6);
      c.quadraticCurveTo(s * 5.2, -7.0, s * 9.0, -4.4);
      c.closePath();
      c.fill();
      c.stroke();
    }

    for (const s of [-1, 1] as const) {
      c.fillStyle = '#0f172a';
      c.beginPath();
      c.arc(s * 2.4, -7.2, 1.55, 0, TAU);
      c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(s * 2.1, -7.6, 0.55, 0, TAU);
      c.fill();
    }
  } else {
    // 👑 Lost Royal Golden Crown with crimson velvet cushion & jewels
    c.fillStyle = '#991b1b';
    c.strokeStyle = '#451a03';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(0, 3.5, 9.4, Math.PI * 1.05, Math.PI * 1.95);
    c.closePath();
    c.fill();
    c.stroke();

    const goldGrad = c.createLinearGradient(-11, -10, 11, 10);
    goldGrad.addColorStop(0, '#fef08a');
    goldGrad.addColorStop(0.45, '#fbbf24');
    goldGrad.addColorStop(1, '#d97706');
    c.fillStyle = goldGrad;
    c.strokeStyle = '#451a03';
    c.lineWidth = 1.45;
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(-10.2, 9.2);
    c.lineTo(-12.0, -4.5);
    c.lineTo(-5.4, 1.4);
    c.lineTo(0, -9.2);
    c.lineTo(5.4, 1.4);
    c.lineTo(12.0, -4.5);
    c.lineTo(10.2, 9.2);
    c.closePath();
    c.fill();
    c.stroke();

    c.fillStyle = '#f59e0b';
    c.beginPath();
    c.rect(-9.6, 5.2, 19.2, 3.6);
    c.fill();
    c.stroke();

    c.fillStyle = '#fef08a';
    c.strokeStyle = '#78350f';
    c.lineWidth = 1.1;
    for (const [px, py, pr] of [
      [-12.0, -5.4, 2.2],
      [0, -10.2, 2.6],
      [12.0, -5.4, 2.2],
    ] as const) {
      c.beginPath();
      c.arc(px, py, pr, 0, TAU);
      c.fill();
      c.stroke();
    }

    const gems: ReadonlyArray<{ x: number; col: string; r: number }> = [
      { x: -5.6, col: '#3b82f6', r: 1.9 },
      { x: 0, col: '#ef4444', r: 2.4 },
      { x: 5.6, col: '#10b981', r: 1.9 },
    ];
    for (const gem of gems) {
      c.fillStyle = gem.col;
      c.strokeStyle = '#451a03';
      c.lineWidth = 0.9;
      c.beginPath();
      c.arc(gem.x, 6.8, gem.r, 0, TAU);
      c.fill();
      c.stroke();

      c.fillStyle = 'rgba(255,255,255,0.85)';
      c.beginPath();
      c.arc(gem.x - 0.6, 6.2, gem.r * 0.35, 0, TAU);
      c.fill();
    }
  }

  c.restore();
}
