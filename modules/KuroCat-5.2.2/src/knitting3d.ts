import * as THREE from 'three';
import {
  Spring1D,
  TaperTube3D,
  approach,
  clamp,
  mergeStaticGeometries,
  mix,
  smoothstep,
} from './keyboard3d';
import type { CatContourResolved } from './catSkins';
import type { RenderStyle3D } from './furShader3d';

// =============================================================================
// Self-Lit Volumetric Plush Fleece & Velvet Shaders (Zero Textures, Zero Lights)
// Inspired by Blender/chibi designer-toy plush Santa hats:
// - True volumetric white fleece (creamy sunlit top -> soft warm-cool shadow underside, never flat #fff!)
// - Deep velvet crimson with brim-tuck ambient occlusion & soft cloth-fold shading via `along`
// - Matches KuroCatEngine3D studio key light & supports `2d` flat cel mode cleanly
// =============================================================================

function createRedVelvetKnitMaterial(opts?: {
  ribFreq?: number;
  ribAmp?: number;
  useAlongAo?: boolean;
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: new THREE.Color('#e63345') },
      uMid: { value: new THREE.Color('#c81d32') },
      uShadow: { value: new THREE.Color('#6e0c1b') },
      uRim: { value: new THREE.Color('#ff8e9c') },
      uRibFreq: { value: opts?.ribFreq ?? 34.0 },
      uRibAmp: { value: opts?.ribAmp ?? 0.055 },
      uUseAlongAo: { value: opts?.useAlongAo ? 1.0 : 0.0 },
      uIs3D: { value: 1 },
    },
    vertexShader: `
      attribute float along;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      varying float vAlong;
      void main() {
        vLocalPos = position;
        vAlong = along;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalV = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uLit;
      uniform vec3 uMid;
      uniform vec3 uShadow;
      uniform vec3 uRim;
      uniform float uRibFreq;
      uniform float uRibAmp;
      uniform float uUseAlongAo;
      uniform float uIs3D;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      varying float vAlong;
      void main() {
        vec3 col = uMid;
        if (uIs3D > 0.5) {
          vec3 N = normalize(vNormalV);
          vec3 V = normalize(vViewPos);
          vec3 L = normalize(vec3(-0.34, 0.74, 0.58));
          float ndl = dot(N, L);
          float litT = smoothstep(-0.45, 0.85, ndl);
          // Rich 3-stop velvet crimson ramp (deep berry shadow -> vibrant Santa red -> plush highlight)
          vec3 base = mix(uShadow, uMid, smoothstep(0.0, 0.55, litT));
          base = mix(base, uLit, smoothstep(0.48, 1.0, litT));

          // Subtle procedural knit V-stitch / wool grain (zero textures!)
          float rowWave = sin(vLocalPos.y * uRibFreq * 1.35 + vAlong * 18.0);
          float chevron = sin((vLocalPos.x - vLocalPos.z) * uRibFreq + abs(rowWave) * 1.25);
          float knitGrain = (rowWave * 0.45 + chevron * 0.55) * uRibAmp;

          // Ambient occlusion where crimson cloth tucks inside the white plush cuff + subtle underside crease
          float brimAo = mix(1.0, smoothstep(0.0, 0.16, vAlong) * 0.34 + 0.66, uUseAlongAo);
          float undersideAo = mix(0.84, 1.0, smoothstep(-0.85, 0.25, N.y));

          // Soft velvet peach-fuzz grazing sheen
          float ndv = max(dot(N, V), 0.0);
          float velvetRim = pow(1.0 - ndv, 2.35) * (0.28 + 0.14 * litT);
          // Gentle warm satin top highlight
          vec3 H = normalize(L + V);
          float softSpec = pow(max(dot(N, H), 0.0), 10.0) * 0.08;

          col = base * (1.0 + knitGrain) * brimAo * undersideAo + uRim * velvetRim + vec3(1.0, 0.82, 0.84) * softSpec;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function createPlushFleeceMaterial(opts?: { grainAmp?: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uLit: { value: new THREE.Color('#fffdf8') },
      uMid: { value: new THREE.Color('#ede7df') },
      uShadow: { value: new THREE.Color('#b6aeb8') },
      uRim: { value: new THREE.Color('#ffffff') },
      uGrainAmp: { value: opts?.grainAmp ?? 0.032 },
      uIs3D: { value: 1 },
    },
    vertexShader: `
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalV = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uLit;
      uniform vec3 uMid;
      uniform vec3 uShadow;
      uniform vec3 uRim;
      uniform float uGrainAmp;
      uniform float uIs3D;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        vec3 col = vec3(0.97, 0.95, 0.92);
        if (uIs3D > 0.5) {
          vec3 N = normalize(vNormalV);
          vec3 V = normalize(vViewPos);
          vec3 L = normalize(vec3(-0.34, 0.74, 0.58));
          float ndl = dot(N, L);
          // Volumetric 3-stop fleece ramp so white fur NEVER blows out to flat #ffffff!
          float litT = smoothstep(-0.55, 0.85, ndl);
          vec3 base = mix(uShadow, uMid, smoothstep(0.0, 0.52, litT));
          base = mix(base, uLit, smoothstep(0.45, 1.0, litT));

          // Soft sherpa / fleece micro-tuft texture (pure math, zero textures)
          float g1 = sin(vLocalPos.x * 58.0 + sin(vLocalPos.z * 49.0)) * cos(vLocalPos.y * 54.0 + vLocalPos.x * 23.0);
          float g2 = sin((vLocalPos.x + vLocalPos.y - vLocalPos.z) * 86.0);
          float fleece = (g1 * 0.6 + g2 * 0.4) * uGrainAmp;

          // Subtle underside grounding shadow so the rolled cuff feels thick & pillowy
          float underShadow = mix(0.84, 1.0, smoothstep(-0.92, 0.20, N.y));
          // Delicate fuzzy halo rim only on grazing silhouette edges
          float ndv = max(dot(N, V), 0.0);
          float rim = pow(1.0 - ndv, 2.8) * 0.16;

          col = base * (1.0 + fleece) * underShadow + uRim * rim;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function createSatinPropMaterial(
  baseHex: string,
  rimHex: string,
  specAmt = 0.34,
  rimAmt = 0.22,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(baseHex) },
      uRim: { value: new THREE.Color(rimHex) },
      uSpec: { value: specAmt },
      uRimAmt: { value: rimAmt },
      uIs3D: { value: 1 },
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
      uniform float uSpec;
      uniform float uRimAmt;
      uniform float uIs3D;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vec3 col = uBase;
        if (uIs3D > 0.5) {
          vec3 N = normalize(vNormalV);
          vec3 V = normalize(vViewPos);
          vec3 L = normalize(vec3(-0.35, 0.72, 0.60));
          float wrap = clamp(dot(N, L) * 0.50 + 0.58, 0.24, 1.15);
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 28.0) * uSpec;
          float fres = pow(1.0 - max(dot(N, V), 0.0), 2.3) * uRimAmt;
          col = uBase * mix(0.62, 1.16, wrap) + vec3(spec) + uRim * fres;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Sculpted smooth pillowy fur cuff (designer vinyl-toy / Blender plush silhouette).
 * Tall, plump rounded cross-section (NO lumpy balls!) saddled smoothly to hug KuroCat's rounded skull.
 */
function buildPlushCuffGeometry(opts: {
  majorR: number;
  tubeR: number;
  heightScale: number;
  saddleDrop: number;
  ovalZ?: number;
}): THREE.BufferGeometry {
  const { majorR, tubeR, heightScale, saddleDrop, ovalZ = 0.92 } = opts;
  const geo = new THREE.TorusGeometry(majorR, tubeR, 18, 42);
  geo.rotateX(Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const ang = Math.atan2(z, x);
    // Very subtle organic sherpa pillow fullness (gentle 2.5% wave, silky toy silhouette)
    const softFluff =
      1.0 +
      Math.sin(ang * 7.0 + y * 9.0) * 0.022 +
      Math.cos(ang * 11.0 - y * 6.0) * 0.015;

    // Slightly taller & plumper rounded cuff band (like a thick upturned fleece rim)
    y *= heightScale * softFluff;
    // Gently flare bottom lip slightly wider than upper rim for cozy upturned fold feel
    const lipFlare = y < 0 ? 1.0 + (-y / Math.max(0.01, tubeR * heightScale)) * 0.045 : 1.0;
    x *= softFluff * lipFlare;
    z *= ovalZ * softFluff * lipFlare;

    // Smooth dome saddle so cuff wraps snugly onto the rounded cat head with zero floating gap
    const nx = clamp(x / Math.max(0.01, majorR), -1.25, 1.25);
    const nz = clamp(z / Math.max(0.01, majorR * ovalZ), -1.25, 1.25);
    y -= (nx * nx * 0.50 + nz * nz * 0.56) * saddleDrop;

    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Smooth plush round fleece pom-pom (single volumetric softly-fluffed sphere, never lumpy grape clusters!).
 */
function buildPlushPomGeometry(radius: number): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, 20, 16);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = x / radius;
    const ny = y / radius;
    const nz = z / radius;
    // Ultra-subtle organic cotton-fluff contour (~3.5% soft fullness, silky silhouette)
    const fluff =
      1.0 +
      Math.sin(nx * 5.2 + ny * 4.4) * Math.cos(nz * 5.0) * 0.036 +
      Math.cos(ny * 7.5 - nx * 4.8) * 0.018;
    pos.setXYZ(i, x * fluff, y * fluff * 0.96, z * fluff);
  }
  geo.computeVertexNormals();
  return geo;
}

function buildYarnBallGeometry(radius: number): THREE.BufferGeometry {
  const parts: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }> = [];
  const disposeLater: THREE.BufferGeometry[] = [];

  const core = new THREE.SphereGeometry(radius * 0.94, 14, 11);
  core.scale(1.03, 0.94, 1.01);
  parts.push({ geo: core });
  disposeLater.push(core);

  const band = new THREE.TorusGeometry(radius * 0.94, radius * 0.145, 7, 22);
  disposeLater.push(band);
  const wraps: Array<[number, number, number]> = [
    [0.25, 0.0, 0.15],
    [1.20, 0.55, 0.10],
    [0.65, 1.25, -0.30],
    [-0.45, 0.85, 0.72],
    [1.48, -0.40, 0.95],
    [0.10, -1.05, 0.45],
  ];
  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3(1, 1, 1);
  const pos = new THREE.Vector3();
  for (const [rx, ry, rz] of wraps) {
    euler.set(rx, ry, rz);
    quat.setFromEuler(euler);
    parts.push({ geo: band, matrix: new THREE.Matrix4().compose(pos, quat, scl) });
  }

  const merged = mergeStaticGeometries(parts);
  // Provide constant `along = 0.5` attribute so shared red velvet knit shader works seamlessly
  const count = merged.attributes.position.count;
  merged.setAttribute('along', new THREE.BufferAttribute(new Float32Array(count).fill(0.5), 1));
  for (const g of disposeLater) g.dispose();
  return merged;
}

function buildNeedleGeometry(): { shaftGeo: THREE.BufferGeometry; beadGeo: THREE.BufferGeometry } {
  // Needle points along +Y: butt bead at y = -0.27, pointed tip at y = +0.34 (total len 0.61)
  const shaftGeo = new THREE.CylinderGeometry(0.0055, 0.0135, 0.61, 8);
  shaftGeo.translate(0, 0.035, 0);
  const beadGeo = new THREE.SphereGeometry(0.028, 9, 8);
  beadGeo.translate(0, -0.275, 0);
  return { shaftGeo, beadGeo };
}

function makeYarnShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 3, 32, 32, 30);
  grad.addColorStop(0, 'rgba(8, 8, 12, 0.42)');
  grad.addColorStop(0.6, 'rgba(8, 8, 12, 0.16)');
  grad.addColorStop(1, 'rgba(8, 8, 12, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// =============================================================================
// 1. Lazy-Built 3D Knitting Props (Yarn Ball + Needles + Growing Santa Hat WIP)
// =============================================================================

export interface KnittingPropsUpdateInput {
  dt: number;
  knitAmt: number;
  knitPhase: number;
  progress: number;
  pawL: THREE.Vector3;
  pawR: THREE.Vector3;
  stitchCenter: THREE.Vector3;
  yarnHome: THREE.Vector3;
  /** Optional explicit Bézier control point so tall characters route the yarn cleanly around the desk. */
  yarnCtrl?: THREE.Vector3;
  renderStyle: RenderStyle3D;
}

export class KnittingProps3D {
  public readonly root = new THREE.Group();

  private readonly redBallMat: THREE.ShaderMaterial;
  private readonly redWipMat: THREE.ShaderMaterial;
  private readonly whiteFleeceMat: THREE.ShaderMaterial;
  private readonly bambooMat: THREE.ShaderMaterial;
  private readonly beadMat: THREE.ShaderMaterial;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly shadowMat: THREE.MeshBasicMaterial;

  private readonly yarnBallRoot = new THREE.Group();
  private readonly yarnBallMesh: THREE.Mesh;
  private readonly yarnShadow: THREE.Mesh;
  private readonly yarnStrand: TaperTube3D;

  private readonly needleL = new THREE.Group();
  private readonly needleR = new THREE.Group();

  private readonly wipGroup = new THREE.Group();
  private readonly wipCuffMesh: THREE.Mesh;
  private readonly wipBodyTube: TaperTube3D;
  private readonly wipPomMesh: THREE.Mesh;

  private readonly stitchBeadL: THREE.Mesh;
  private readonly stitchBeadR: THREE.Mesh;

  // Phase-accumulated yarn ball tug/roll state (strictly incremental)
  private yarnRollX = 0;
  private yarnRollZ = 0;
  private lastStitchHalf = 0;
  private readonly yarnHopSpring = new Spring1D(0, 6.2, 0.52);

  // Scratch vectors (zero per-frame GC allocations)
  private readonly vDirL = new THREE.Vector3();
  private readonly vDirR = new THREE.Vector3();
  private readonly vUp = new THREE.Vector3(0, 1, 0);
  private readonly vMid = new THREE.Vector3();
  private readonly vYarnStart = new THREE.Vector3();
  private readonly vYarnEnd = new THREE.Vector3();
  private readonly vYarnCtrl = new THREE.Vector3();
  private readonly vTipPos = new THREE.Vector3();

  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor() {
    this.redBallMat = createRedVelvetKnitMaterial({ ribFreq: 32, ribAmp: 0.065, useAlongAo: false });
    this.redWipMat = createRedVelvetKnitMaterial({ ribFreq: 36, ribAmp: 0.055, useAlongAo: true });
    this.whiteFleeceMat = createPlushFleeceMaterial({ grainAmp: 0.032 });
    this.bambooMat = createSatinPropMaterial('#dfb477', '#fff0cf', 0.34, 0.24);
    this.beadMat = createSatinPropMaterial('#e8b23c', '#fff4bd', 0.56, 0.32);

    this.shadowTex = makeYarnShadowTexture();
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });

    // 1) Cozy Crimson Yarn Ball resting on the desk beside the cat's left hip
    const ballGeo = buildYarnBallGeometry(0.185);
    this.yarnBallMesh = new THREE.Mesh(ballGeo, this.redBallMat);
    this.yarnBallMesh.renderOrder = 8;

    const shadowGeo = new THREE.PlaneGeometry(0.46, 0.40);
    this.yarnShadow = new THREE.Mesh(shadowGeo, this.shadowMat);
    this.yarnShadow.rotation.x = -Math.PI / 2;
    this.yarnShadow.position.y = -0.178;
    this.yarnShadow.renderOrder = 1;

    this.yarnBallRoot.add(this.yarnShadow, this.yarnBallMesh);
    this.root.add(this.yarnBallRoot);

    // 2) Live Catenary Yarn Strand from yarn ball up to the right needle/stitch point
    this.yarnStrand = new TaperTube3D(10, 6, this.redBallMat, 14);
    this.root.add(this.yarnStrand.mesh);

    // 3) Pair of Bamboo Knitting Needles with brass stopper beads & live cast-on stitch loops
    const { shaftGeo, beadGeo } = buildNeedleGeometry();
    const stitchLoopGeo = new THREE.TorusGeometry(0.017, 0.0085, 6, 12);
    stitchLoopGeo.rotateX(Math.PI / 2);
    const loopCount = stitchLoopGeo.attributes.position.count;
    stitchLoopGeo.setAttribute('along', new THREE.BufferAttribute(new Float32Array(loopCount).fill(0.5), 1));

    const makeNeedle = (group: THREE.Group): THREE.Mesh => {
      const shaft = new THREE.Mesh(shaftGeo, this.bambooMat);
      shaft.renderOrder = 22;
      const bead = new THREE.Mesh(beadGeo, this.beadMat);
      bead.renderOrder = 22;
      const stitch = new THREE.Mesh(stitchLoopGeo, this.whiteFleeceMat);
      stitch.position.y = 0.14;
      stitch.renderOrder = 23;
      group.add(shaft, bead, stitch);
      return stitch;
    };
    this.stitchBeadL = makeNeedle(this.needleL);
    this.stitchBeadR = makeNeedle(this.needleR);
    this.root.add(this.needleL, this.needleR);

    // 4) Growing Half-Knitted Santa Hat hanging cleanly below the needle crossing
    const wipCuffGeo = buildPlushCuffGeometry({
      majorR: 0.132,
      tubeR: 0.044,
      heightScale: 1.18,
      saddleDrop: 0.012,
      ovalZ: 0.92,
    });
    this.wipCuffMesh = new THREE.Mesh(wipCuffGeo, this.whiteFleeceMat);
    this.wipCuffMesh.renderOrder = 19;

    this.wipBodyTube = new TaperTube3D(14, 16, this.redWipMat, 18);

    const wipPomGeo = buildPlushPomGeometry(0.054);
    this.wipPomMesh = new THREE.Mesh(wipPomGeo, this.whiteFleeceMat);
    this.wipPomMesh.renderOrder = 20;

    this.wipGroup.add(this.wipCuffMesh, this.wipBodyTube.mesh, this.wipPomMesh);
    this.root.add(this.wipGroup);

    this.root.visible = false;

    this.disposables.push(
      this.redBallMat,
      this.redWipMat,
      this.whiteFleeceMat,
      this.bambooMat,
      this.beadMat,
      this.shadowTex,
      this.shadowMat,
      ballGeo,
      shadowGeo,
      shaftGeo,
      beadGeo,
      stitchLoopGeo,
      wipCuffGeo,
      wipPomGeo,
      this.yarnStrand.mesh.geometry,
      this.wipBodyTube.mesh.geometry,
    );
  }

  public update(input: KnittingPropsUpdateInput): void {
    const { dt, knitAmt, knitPhase, progress, pawL, pawR, stitchCenter, yarnHome, yarnCtrl, renderStyle } = input;
    const pop = smoothstep(0.02, 0.92, knitAmt);
    if (pop <= 0.004) {
      this.root.visible = false;
      return;
    }
    this.root.visible = true;

    const is3d = renderStyle === '3d' ? 1 : 0;
    this.redBallMat.uniforms.uIs3D.value = is3d;
    this.redWipMat.uniforms.uIs3D.value = is3d;
    this.whiteFleeceMat.uniforms.uIs3D.value = is3d;
    this.bambooMat.uniforms.uIs3D.value = is3d;
    this.beadMat.uniforms.uIs3D.value = is3d;

    // Gentle yarn tug whenever a stitch completes (every half-cycle of knitPhase)
    const stitchHalf = Math.floor(knitPhase / Math.PI);
    if (stitchHalf !== this.lastStitchHalf) {
      this.lastStitchHalf = stitchHalf;
      this.yarnHopSpring.kick(0.55);
    }
    const hop = Math.max(0, this.yarnHopSpring.step(0, dt));
    const stitchPulse = 0.5 + 0.5 * Math.sin(knitPhase);

    // 1) Yarn ball pops in on the desk and subtly rolls with each stitch tug
    this.yarnRollX = (this.yarnRollX + dt * (0.28 + stitchPulse * 0.55) * pop) % (Math.PI * 2);
    this.yarnRollZ = (this.yarnRollZ + dt * (0.18 + hop * 0.9) * pop) % (Math.PI * 2);
    this.yarnBallRoot.position.set(yarnHome.x, yarnHome.y, yarnHome.z);
    this.yarnBallRoot.scale.setScalar(pop);
    this.yarnBallMesh.position.y = hop * 0.035;
    this.yarnBallMesh.rotation.set(this.yarnRollX, 0.35, this.yarnRollZ);
    this.yarnShadow.scale.setScalar(1 - hop * 0.14);

    // 2) Aim both bamboo needles cleanly through the paws into an unmistakable ~36° upward X-crossing
    const crossTap = Math.sin(knitPhase);
    const crossLift = Math.sin(knitPhase * 2.0);

    this.vDirL.set(
      stitchCenter.x + 0.035 - pawL.x,
      stitchCenter.y + 0.088 + crossLift * 0.010 - pawL.y,
      stitchCenter.z + 0.012 - pawL.z,
    );
    if (this.vDirL.lengthSq() > 1e-6) this.vDirL.normalize();
    else this.vDirL.set(0.75, 0.62, 0.16).normalize();
    this.needleL.position.copy(pawL).addScaledVector(this.vDirL, 0.12);
    this.needleL.quaternion.setFromUnitVectors(this.vUp, this.vDirL);
    this.needleL.scale.setScalar(pop);

    this.vDirR.set(
      stitchCenter.x - 0.035 + crossTap * 0.024 - pawR.x,
      stitchCenter.y + 0.095 + crossTap * 0.032 - pawR.y,
      stitchCenter.z + 0.034 + Math.cos(knitPhase) * 0.020 - pawR.z,
    );
    if (this.vDirR.lengthSq() > 1e-6) this.vDirR.normalize();
    else this.vDirR.set(-0.75, 0.62, 0.16).normalize();
    this.needleR.position.copy(pawR).addScaledVector(this.vDirR, 0.12);
    this.needleR.quaternion.setFromUnitVectors(this.vUp, this.vDirR);
    this.needleR.scale.setScalar(pop);

    // Stitch loop switches from white (brim cast-on < 22%) to crimson (hat body >= 22%)
    const knittingRed = progress >= 0.22;
    const stitchMat = knittingRed ? this.redBallMat : this.whiteFleeceMat;
    if (this.stitchBeadL.material !== stitchMat) this.stitchBeadL.material = stitchMat;
    if (this.stitchBeadR.material !== stitchMat) this.stitchBeadR.material = stitchMat;

    // 3) Live catenary yarn strand flowing from yarn ball up to the working stitch
    const rightSideBall = yarnHome.x > stitchCenter.x;
    this.vYarnStart.set(
      yarnHome.x + (yarnCtrl ? (rightSideBall ? -0.04 : 0.04) : 0.12) * pop,
      yarnHome.y + 0.13 * pop,
      yarnHome.z + 0.09 * pop,
    );
    const feedPawX = rightSideBall ? pawR.x : pawL.x;
    this.vYarnEnd.set(
      mix(feedPawX, stitchCenter.x, yarnCtrl ? 0.78 : 0.72),
      stitchCenter.y + 0.015 + crossTap * 0.015,
      stitchCenter.z + 0.025,
    );
    const slack = 0.15 - stitchPulse * 0.045;
    if (yarnCtrl) {
      this.vYarnCtrl.set(
        yarnCtrl.x + (rightSideBall ? 1 : -1) * stitchPulse * 0.015,
        yarnCtrl.y - slack * 0.35,
        yarnCtrl.z,
      );
    } else {
      this.vYarnCtrl.set(
        mix(this.vYarnStart.x, this.vYarnEnd.x, 0.45),
        Math.min(this.vYarnStart.y, this.vYarnEnd.y) - slack + 0.06,
        mix(this.vYarnStart.z, this.vYarnEnd.z, 0.55) + 0.11,
      );
    }
    const strandR = 0.0125 * pop;
    this.yarnStrand.update(
      (u, out) => {
        const inv = 1 - u;
        out.set(
          inv * inv * this.vYarnStart.x + 2 * inv * u * this.vYarnCtrl.x + u * u * this.vYarnEnd.x,
          inv * inv * this.vYarnStart.y + 2 * inv * u * this.vYarnCtrl.y + u * u * this.vYarnEnd.y,
          inv * inv * this.vYarnStart.z + 2 * inv * u * this.vYarnCtrl.z + u * u * this.vYarnEnd.z,
        );
      },
      () => strandR,
    );

    // 4) Growing 4-stage Santa Hat work-in-progress hanging cleanly above the keyboard
    const p = clamp(progress, 0, 1);
    const swayZ = Math.sin(knitPhase) * 0.052;
    const swayX = Math.cos(knitPhase * 0.5) * 0.032;

    const bodyGrow = smoothstep(0.18, 0.96, p);
    const brimDrop = mix(0.055, 0.215, bodyGrow);

    this.wipGroup.position.set(stitchCenter.x, stitchCenter.y + 0.01, stitchCenter.z + 0.022);
    this.wipGroup.rotation.set(0.14 + swayX, 0.06, swayZ);
    this.wipGroup.scale.setScalar(pop);

    // Stage 0-1: Plush white rolled cuff
    const cuffGrow = smoothstep(0.0, 0.28, p);
    const cuffScaleXZ = mix(0.56, 1.0, cuffGrow);
    const cuffScaleY = mix(0.62, 1.0, cuffGrow);
    this.wipCuffMesh.position.set(0, -brimDrop, 0);
    this.wipCuffMesh.scale.set(cuffScaleXZ, cuffScaleY, cuffScaleXZ);

    // Stage 1-2: Growing classic tapered crimson Santa cone rising from inside the white cuff
    if (bodyGrow > 0.02) {
      this.wipBodyTube.mesh.visible = true;
      const coneH = mix(0.045, 0.275, bodyGrow);
      const droopAmt = smoothstep(0.45, 1.0, bodyGrow);
      const baseR = 0.130 * cuffScaleXZ;
      const topOpenR = mix(0.095, 0.014, smoothstep(0.24, 0.95, bodyGrow));

      this.wipBodyTube.update(
        (u, out) => {
          const bend = smoothstep(0.32, 1.0, u) * droopAmt;
          const tipBend = bend * bend;
          const x = bend * 0.075 + tipBend * 0.085;
          const y = -brimDrop + 0.02 + Math.sin(u * Math.PI * 0.58) * coneH - tipBend * 0.09;
          const z = Math.sin(u * Math.PI) * 0.018 - tipBend * 0.022;
          out.set(x, y, z);
          if (u >= 0.999) this.vTipPos.copy(out);
        },
        (u) => {
          const taper = Math.pow(1 - u, 1.08);
          return mix(topOpenR, baseR, taper);
        },
      );
      this.vMid.copy(this.vTipPos);
    } else {
      this.wipBodyTube.mesh.visible = false;
      this.vMid.set(0, -brimDrop + 0.02, 0);
    }

    // Stage 3 preview (86% -> 100%): smooth fluffy white pom-pom blossoming on the tip
    const pomGrow = smoothstep(0.86, 0.99, p);
    this.wipPomMesh.visible = pomGrow > 0.02;
    if (this.wipPomMesh.visible) {
      this.wipPomMesh.position.set(this.vMid.x + 0.014, this.vMid.y - 0.008, this.vMid.z);
      this.wipPomMesh.scale.setScalar(pomGrow);
    }
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

// =============================================================================
// 2. Lazy-Built Wearable 3D Designer-Toy Plush Santa Hat (Attached to `headMount`)
// Modeled after chibi 3D collectible cat figurines:
// - Thick smooth pillowy cream-white fur cuff hugging the skull contour
// - Classic conical teardrop crimson cap folding gently to the right with cloth crease
// - Plump velvety white pom-pom hanging with juicy spring inertia
// =============================================================================

export interface WearableSantaHatUpdateInput {
  dt: number;
  visible: boolean;
  headsetOn: boolean;
  contour: CatContourResolved;
  headRoll: number;
  headPitch: number;
  headYaw: number;
  squash: number;
  scruffSwing: number;
  renderStyle: RenderStyle3D;
  /** True when mounted onto a pluggable 3D custom adapter's `headTopMount` (e.g. Naiwa). */
  customMount?: boolean;
}

export class WearableSantaHat3D {
  public readonly root = new THREE.Group();

  private readonly redVelvetMat: THREE.ShaderMaterial;
  private readonly whiteFleeceMat: THREE.ShaderMaterial;
  private readonly brimMesh: THREE.Mesh;
  private readonly coneTube: TaperTube3D;
  private readonly pomMesh: THREE.Mesh;

  private readonly popSpring = new Spring1D(0, 6.2, 0.56);
  private readonly swayXSpring = new Spring1D(0, 4.2, 0.48);
  private readonly bounceYSpring = new Spring1D(0, 4.8, 0.50);

  private prevHeadRoll = 0;
  private prevHeadPitch = 0;
  private prevSquash = 0;
  private headsetBlend = 0;

  private readonly tipPos = new THREE.Vector3();
  private readonly disposables: Array<{ dispose(): void }> = [];

  constructor() {
    this.redVelvetMat = createRedVelvetKnitMaterial({
      ribFreq: 30,
      ribAmp: 0.048,
      useAlongAo: true,
    });
    this.whiteFleeceMat = createPlushFleeceMaterial({ grainAmp: 0.028 });

    // 1) Thick, smooth, pillowy rolled fur cuff (sculpted high-smoothness torus-cuff, zero lumpy balls!)
    const brimGeo = buildPlushCuffGeometry({
      majorR: 0.236,
      tubeR: 0.074,
      heightScale: 1.28,
      saddleDrop: 0.038,
      ovalZ: 0.92,
    });
    this.brimMesh = new THREE.Mesh(brimGeo, this.whiteFleeceMat);
    this.brimMesh.renderOrder = 24;
    this.root.add(this.brimMesh);

    // 2) Classic tapered plush Santa cone (20 segments x 22 radial -> silky collectible-toy curve!)
    this.coneTube = new TaperTube3D(20, 22, this.redVelvetMat, 23);
    this.root.add(this.coneTube.mesh);

    // 3) Plump smooth volumetric white fleece pom-pom hanging off the folded tip
    const pomGeo = buildPlushPomGeometry(0.088);
    this.pomMesh = new THREE.Mesh(pomGeo, this.whiteFleeceMat);
    this.pomMesh.renderOrder = 25;
    this.root.add(this.pomMesh);

    this.root.visible = false;
    this.disposables.push(
      this.redVelvetMat,
      this.whiteFleeceMat,
      brimGeo,
      pomGeo,
      this.coneTube.mesh.geometry,
    );
  }

  /** Trigger a bouncy pop-in animation (used when knitting reaches 100% or user equips hat). */
  public triggerPopIn(celebrate = false): void {
    this.popSpring.set(0.01);
    this.popSpring.kick(celebrate ? 9.5 : 5.5);
    this.bounceYSpring.kick(celebrate ? 3.2 : 1.4);
    this.swayXSpring.kick(celebrate ? 2.4 : 0.8);
  }

  public snapVisible(visible: boolean): void {
    this.popSpring.set(visible ? 1 : 0);
    this.root.visible = visible;
  }

  public update(input: WearableSantaHatUpdateInput): void {
    const {
      dt,
      visible,
      headsetOn,
      contour,
      headRoll,
      headPitch,
      headYaw,
      squash,
      scruffSwing,
      renderStyle,
      customMount,
    } = input;

    const popScale = clamp(this.popSpring.step(visible ? 1 : 0, dt), 0, 1.32);
    if (!visible && popScale < 0.012) {
      this.root.visible = false;
      this.prevHeadRoll = headRoll;
      this.prevHeadPitch = headPitch;
      this.prevSquash = squash;
      return;
    }
    this.root.visible = true;

    const is3d = renderStyle === '3d' ? 1 : 0;
    this.redVelvetMat.uniforms.uIs3D.value = is3d;
    this.whiteFleeceMat.uniforms.uIs3D.value = is3d;

    // Smoothly shift hat slightly forward when gaming headphones are worn so it sits cleanly
    // in front of the headband arch (arch sits at z = -0.114 behind the ears).
    this.headsetBlend += ((headsetOn ? 1 : 0) - this.headsetBlend) * approach(10, dt);

    const safeDt = Math.max(0.004, dt);
    const dRoll = clamp((headRoll - this.prevHeadRoll) / safeDt, -6, 6);
    const dPitch = clamp((headPitch - this.prevHeadPitch) / safeDt, -6, 6);
    const dSquash = clamp((squash - this.prevSquash) / safeDt, -6, 6);
    this.prevHeadRoll = headRoll;
    this.prevHeadPitch = headPitch;
    this.prevSquash = squash;

    // Spring-driven inertia on the drooping hat tip + pom-pom
    const swayTarget = clamp(
      -headRoll * 0.40 - dRoll * 0.052 + scruffSwing * 0.15 - headYaw * 0.12,
      -0.32,
      0.32,
    );
    const bounceTarget = clamp(-dSquash * 0.062 + dPitch * 0.042, -0.20, 0.20);
    const swayX = this.swayXSpring.step(swayTarget, dt);
    const bounceY = this.bounceYSpring.step(bounceTarget, dt);

    // Snug collectible-figurine perch nestled low & cozy onto the crown right between BOTH ears!
    // When mounted on a custom 3D adapter's calibrated `headTopMount` (e.g. Naiwa), use neutral
    // contour proportions and seat snugly on the dome crown.
    const widthScale = customMount ? 1.04 : mix(1.0, clamp(contour.headWidth, 0.84, 1.20), 0.55);
    const earFit = customMount ? 1.0 : contour.earShape === 'folded' || contour.earShape === 'floppy' ? 1.04 : 0.96;
    const crownDrop = customMount ? -0.012 : contour.jawSquareness * 0.018;
    const hsBlend = customMount ? 0 : this.headsetBlend;

    this.root.position.set(
      0.006,
      0.388 - crownDrop + hsBlend * 0.020,
      (customMount ? 0.012 : 0.030) + hsBlend * 0.084,
    );
    this.root.rotation.set(
      -0.05 + hsBlend * 0.14,
      0.02,
      -0.10,
    );
    this.root.scale.set(
      popScale * widthScale * earFit,
      popScale * (customMount ? 1.02 : 0.96),
      popScale * (customMount ? 1.02 : 0.94),
    );

    // Classic plush Santa hat silhouette (inspired by chibi figurine & Blender plush references):
    // - Starts snugly nested INSIDE the thick white cuff (r = 0.214)
    // - Rises as a crisp, smooth tapered dome/cone (NOT a bulbous mushroom!)
    // - Folds naturally around u = 0.50 with a graceful downward sweep to the cat's right (+X)
    // - Tapers cleanly to a neat pinched tip right into the plush pom-pom!
    this.coneTube.update(
      (u, out) => {
        // Classic curved Santa cap spine: gentle initial tilt -> soft fold peak -> natural downward droop
        const bend = smoothstep(0.18, 1.0, u);
        const fold = smoothstep(0.42, 1.0, u);
        const tipDrop = fold * fold;

        const x =
          bend * 0.145 +
          fold * 0.235 +
          tipDrop * 0.095 +
          swayX * u * u * 0.28;
        const y =
          0.034 +
          Math.sin(u * Math.PI * 0.62) * 0.365 -
          tipDrop * 0.225 +
          bounceY * u * 0.20;
        const z =
          -0.012 +
          Math.sin(u * Math.PI * 0.75) * 0.028 -
          tipDrop * 0.075;

        out.set(x, y, z);
        if (u >= 0.999) this.tipPos.copy(out);
      },
      (u) => {
        // Crisp conical Santa hat profile:
        // Tucked neatly inside plush white cuff (0.214), smooth taper through fold into pinched tip (0.016)
        const baseTaper = 0.214 * Math.pow(1 - u, 1.12);
        const crownFullness = Math.sin(clamp(u / 0.55, 0, 1) * Math.PI) * 0.026 * (1 - u);
        // Subtle natural cloth-pinch indentation right at the bend fold (u ~ 0.54)
        const foldPinch = Math.exp(-Math.pow((u - 0.54) / 0.14, 2)) * 0.014;
        return Math.max(0.016, baseTaper + crownFullness - foldPinch);
      },
    );

    // Seat plush pom-pom snugly onto the drooping tip (slightly tucked into tip for seamless join)
    this.pomMesh.position.set(
      this.tipPos.x + 0.022 + swayX * 0.03,
      this.tipPos.y - 0.032 + bounceY * 0.025,
      this.tipPos.z + 0.008,
    );
    this.pomMesh.rotation.set(bounceY * 1.2, 0, -swayX * 1.4);
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
