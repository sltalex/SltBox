import * as THREE from 'three';
import {
  buildFishTagBackCanvas,
  buildFishTagFaceCanvas,
  DEFAULT_CAT_NAME_TAG,
  NAME_TAG_MATERIALS,
  NAME_TAG_SIZE_SCALE,
  NAME_TAG_STRAPS,
  type CatNameTagConfig,
} from './catNameTag';
import { Spring1D, clamp } from './keyboard3d';

const Z_SCALE = 0.82;

interface FishShapeSpec {
  shape: THREE.Shape;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  hangTopY: number;
}

function makeFishShapeSpec(): FishShapeSpec {
  const s = new THREE.Shape();
  const w = 0.44;
  const h = w * (288 / 512);
  const sx = w / 0.54;
  const sy = h / 0.304;
  s.moveTo(-0.268 * sx, 0.0);
  s.bezierCurveTo(-0.265 * sx, 0.112 * sy, -0.155 * sx, 0.150 * sy, -0.045 * sx, 0.150 * sy);
  s.bezierCurveTo(0.055 * sx, 0.150 * sy, 0.120 * sx, 0.088 * sy, 0.150 * sx, 0.038 * sy);
  s.bezierCurveTo(0.185 * sx, 0.082 * sy, 0.232 * sx, 0.125 * sy, 0.265 * sx, 0.118 * sy);
  s.bezierCurveTo(0.275 * sx, 0.095 * sy, 0.245 * sx, 0.036 * sy, 0.214 * sx, 0.0);
  s.bezierCurveTo(0.245 * sx, -0.036 * sy, 0.275 * sx, -0.095 * sy, 0.265 * sx, -0.118 * sy);
  s.bezierCurveTo(0.232 * sx, -0.125 * sy, 0.185 * sx, -0.082 * sy, 0.150 * sx, -0.038 * sy);
  s.bezierCurveTo(0.120 * sx, -0.088 * sy, 0.055 * sx, -0.150 * sy, -0.045 * sx, -0.150 * sy);
  s.bezierCurveTo(-0.155 * sx, -0.150 * sy, -0.265 * sx, -0.112 * sy, -0.268 * sx, 0.0);
  s.closePath();
  return { shape: s, minX: -w / 2, maxX: w / 2, minY: -h / 2, maxY: h / 2, hangTopY: 0.146 * sy };
}

function normalizeShapeGeoUV(
  geo: THREE.ShapeGeometry,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): void {
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const spanX = Math.max(1e-5, maxX - minX);
  const spanY = Math.max(1e-5, maxY - minY);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uv.setXY(i, (x - minX) / spanX, (y - minY) / spanY);
  }
  uv.needsUpdate = true;
}

function createStudioMetalMat(
  baseHex: string,
  rimHex: string,
  specStrength: number,
  rimStrength: number,
  specPower = 32,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(baseHex) },
      uRim: { value: new THREE.Color(rimHex) },
      uSpec: { value: specStrength },
      uSpecPow: { value: specPower },
      uRimAmt: { value: rimStrength },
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
      uniform float uSpecPow;
      uniform float uRimAmt;
      uniform float uIs3D;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      void main() {
        vec3 col = uBase;
        if (uIs3D > 0.5) {
          vec3 N = normalize(vNormalV);
          vec3 V = normalize(vViewPos);
          vec3 L = normalize(vec3(-0.32, 0.74, 0.58));
          float ndl = dot(N, L);
          float wrap = clamp(ndl * 0.48 + 0.62, 0.28, 1.16);
          col = uBase * mix(0.64, 1.14, wrap);
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), uSpecPow) * uSpec;
          float fres = pow(1.0 - max(dot(N, V), 0.0), 2.4) * uRimAmt;
          col += vec3(spec) + uRim * fres;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function createStudioTagFaceMat(
  tex: THREE.CanvasTexture,
  rimHex: string,
  specStrength: number,
  rimStrength: number,
  specPower = 34,
  isDarkFace = false,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: tex },
      uRim: { value: new THREE.Color(rimHex) },
      uSpec: { value: specStrength },
      uSpecPow: { value: specPower },
      uRimAmt: { value: rimStrength },
      uDarkFace: { value: isDarkFace ? 1 : 0 },
      uGlint: { value: -1.2 },
      uHover: { value: 0 },
      uIs3D: { value: 1 },
    },
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: `
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalV = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uRim;
      uniform float uSpec;
      uniform float uSpecPow;
      uniform float uRimAmt;
      uniform float uDarkFace;
      uniform float uGlint;
      uniform float uHover;
      uniform float uIs3D;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec2 vUv;
      void main() {
        vec3 baseCol = texture2D(uMap, vUv, -0.75).rgb;
        float lum = dot(baseCol, vec3(0.299, 0.587, 0.114));
        float plateMask = uDarkFace < 0.5 ? smoothstep(0.16, 0.44, lum) : (1.0 - smoothstep(0.55, 0.82, lum));
        vec3 col = baseCol;
        if (uIs3D > 0.5) {
          vec3 N = normalize(vNormalV);
          vec3 V = normalize(vViewPos);
          vec3 L = normalize(vec3(-0.32, 0.74, 0.58));
          float ndl = dot(N, L);
          float wrap = clamp(ndl * 0.28 + 0.78, 0.68, 1.08);
          col = baseCol * mix(1.0, mix(0.88, 1.08, wrap), plateMask);
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), uSpecPow) * uSpec * 0.42 * plateMask;
          float fres = pow(1.0 - max(dot(N, V), 0.0), 2.8) * uRimAmt * 0.36 * plateMask;
          col += vec3(spec) + uRim * fres;
        }
        float diag = vUv.x * 0.85 + vUv.y * 0.45;
        float band = exp(-pow((diag - uGlint) * 7.2, 2.0));
        col += vec3(1.0, 0.96, 0.84) * band * 0.42 * plateMask;
        col += vec3(0.04, 0.036, 0.025) * uHover * plateMask;
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Lightweight 3D 小鱼干猫牌 (Little Fish Cat Name Tag) mounted directly on KuroCat's catRoot.
 * Scales 100% proportionally in sync whenever the user zooms/scales the cat or resizes the window.
 */
export class CatNameTag3D {
  public readonly collarTagRoot = new THREE.Group();
  public readonly hitMeshes: THREE.Object3D[] = [];

  private config: CatNameTagConfig = { ...DEFAULT_CAT_NAME_TAG };
  private is3D = true;
  private collarR: number;

  private readonly strapGroup = new THREE.Group();
  private strapMat: THREE.ShaderMaterial | null = null;
  private strapDisposables: Array<{ dispose(): void }> = [];

  private readonly pendantAnchor = new THREE.Group();
  private readonly pendantPivot = new THREE.Group();
  private readonly plaqueHolder = new THREE.Group();
  private readonly sideBellPivot = new THREE.Group();

  private plaqueFaceMat: THREE.ShaderMaterial | null = null;
  private plaqueRimMat: THREE.ShaderMaterial | null = null;
  private plaqueDisposables: Array<{ dispose(): void }> = [];
  private sideBellDisposables: Array<{ dispose(): void }> = [];

  private readonly sSwingZ = new Spring1D(0, 2.45, 0.34);
  private readonly sSwingX = new Spring1D(0, 3.2, 0.42);
  private readonly sBellZ = new Spring1D(0, 2.95, 0.30);
  private prevBendX = 0;
  private prevBendZ = 0;
  private glintPos = -1.4;
  private glintActive = false;
  private hoverAmt = 0;
  private hoveredNow = false;
  private lastBuildKey = '';
  private lastStrapKey = '';

  constructor(collarRadius: number) {
    this.collarR = collarRadius;
    this.collarTagRoot.add(this.strapGroup);
    this.pendantAnchor.add(this.pendantPivot);
    this.pendantPivot.add(this.plaqueHolder);
    this.pendantAnchor.add(this.sideBellPivot);
    this.collarTagRoot.add(this.pendantAnchor);
    this.collarTagRoot.visible = false;
  }

  public getConfig(): Readonly<CatNameTagConfig> {
    return this.config;
  }

  public isCollarTagActive(): boolean {
    return this.config.enabled;
  }

  public setRenderStyle3D(is3D: boolean): void {
    this.is3D = is3D;
    const v = is3D ? 1 : 0;
    if (this.strapMat) this.strapMat.uniforms.uIs3D.value = v;
    if (this.plaqueFaceMat) this.plaqueFaceMat.uniforms.uIs3D.value = v;
    if (this.plaqueRimMat) this.plaqueRimMat.uniforms.uIs3D.value = v;
  }

  public setConfig(next: Partial<CatNameTagConfig>): void {
    const prevName = this.config.name;
    const prevEnabled = this.config.enabled;
    this.config = { ...this.config, ...next };

    this.collarTagRoot.visible = this.config.enabled;
    if (!this.config.enabled) {
      this.hitMeshes.length = 0;
      this.lastBuildKey = '';
      this.setHovered(false);
      return;
    }

    const strapKey = `${this.config.strap}|${this.config.material}`;
    if (strapKey !== this.lastStrapKey) {
      this.lastStrapKey = strapKey;
      this.rebuildStrap();
    }

    const buildKey = [
      this.config.name,
      this.config.material,
      this.config.withBell ? 1 : 0,
      this.config.size,
      this.config.fontStyle,
      this.config.showPawIcon ? 1 : 0,
    ].join('|');

    if (buildKey !== this.lastBuildKey) {
      this.lastBuildKey = buildKey;
      this.rebuildMeshes();
    }

    if (this.config.name !== prevName || (!prevEnabled && this.config.enabled)) {
      this.triggerGlint();
      this.kickTag(0.55);
    }
  }

  public triggerGlint(): void {
    this.glintPos = -0.55;
    this.glintActive = true;
  }

  public kickTag(strength = 1.0): void {
    const dir = Math.random() < 0.5 ? -1 : 1;
    this.sSwingZ.kick(dir * 3.2 * strength);
    this.sSwingX.kick(2.4 * strength);
    this.sBellZ.kick(-dir * 4.2 * strength);
  }

  public onTypingImpulse(side: -1 | 1): void {
    if (!this.config.enabled) return;
    this.sSwingZ.kick(side * 0.68);
    this.sSwingX.kick(0.48);
    this.sBellZ.kick(side * 1.1);
  }

  public setHovered(hovered: boolean): void {
    if (hovered && !this.hoveredNow) {
      this.triggerGlint();
      this.sSwingZ.kick(1.25);
    }
    this.hoveredNow = hovered;
  }

  private clearGroup(group: THREE.Group, disposables: Array<{ dispose(): void }>): void {
    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }
    for (const d of disposables) d.dispose();
    disposables.length = 0;
  }

  private rebuildStrap(): void {
    this.clearGroup(this.strapGroup, this.strapDisposables);
    const strapSpec = NAME_TAG_STRAPS[this.config.strap];
    const pal = NAME_TAG_MATERIALS[this.config.material];

    if (strapSpec.isChain) {
      const chainMat = createStudioMetalMat(
        strapSpec.chainColor || pal.ringColor,
        strapSpec.chainHighlight || pal.rimHighlight,
        0.46,
        0.34,
        44,
      );
      chainMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
      this.strapMat = chainMat;
      this.strapDisposables.push(chainMat);

      const beadGeo = new THREE.SphereGeometry(0.0165, 10, 8);
      this.strapDisposables.push(beadGeo);
      const count = 46;
      const inst = new THREE.InstancedMesh(beadGeo, chainMat, count);
      const mat4 = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const pos = new THREE.Vector3();
      const sc = new THREE.Vector3(1.12, 0.96, 0.96);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const r = this.collarR + 0.015;
        pos.set(Math.sin(a) * r, 0.016 * (1 - Math.cos(a)) - 0.008, Math.cos(a) * r * Z_SCALE);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
        mat4.compose(pos, q, sc);
        inst.setMatrixAt(i, mat4);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.renderOrder = 4;
      this.strapGroup.add(inst);
    } else {
      const strapMat = createStudioMetalMat(strapSpec.color, '#e6edf8', 0.16, 0.20, 22);
      strapMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
      this.strapMat = strapMat;
      this.strapDisposables.push(strapMat);

      const pts: THREE.Vector3[] = [];
      const segs = 48;
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const r = this.collarR + 0.015;
        pts.push(
          new THREE.Vector3(
            Math.sin(a) * r,
            0.016 * (1 - Math.cos(a)) - 0.008,
            Math.cos(a) * r * Z_SCALE,
          ),
        );
      }
      const curve = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.5);
      const tubeGeo = new THREE.TubeGeometry(curve, 64, 0.024, 12, true);
      tubeGeo.scale(1, 1.08, 1);
      this.strapDisposables.push(tubeGeo);
      const mesh = new THREE.Mesh(tubeGeo, strapMat);
      mesh.renderOrder = 4;
      this.strapGroup.add(mesh);

      const claspGeo = new THREE.TorusGeometry(0.028, 0.007, 10, 18);
      const claspMat = createStudioMetalMat(pal.ringColor, pal.rimHighlight, 0.42, 0.32, 38);
      claspMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
      this.strapDisposables.push(claspGeo, claspMat);
      const clasp = new THREE.Mesh(claspGeo, claspMat);
      clasp.position.set(0, -0.012, (this.collarR + 0.022) * Z_SCALE);
      clasp.rotation.y = Math.PI / 2;
      clasp.renderOrder = 5;
      this.strapGroup.add(clasp);
    }
  }

  private rebuildMeshes(): void {
    this.hitMeshes.length = 0;
    this.clearGroup(this.plaqueHolder, this.plaqueDisposables);
    this.clearGroup(this.sideBellPivot, this.sideBellDisposables);
    this.plaqueFaceMat = null;
    this.plaqueRimMat = null;

    const pal = NAME_TAG_MATERIALS[this.config.material];
    const sizeScale = NAME_TAG_SIZE_SCALE[this.config.size];
    const spec = makeFishShapeSpec();

    const depth = 0.020;
    const bevelT = 0.008;
    const bevelS = 0.006;

    const bodyGeo = new THREE.ExtrudeGeometry(spec.shape, {
      depth,
      bevelEnabled: true,
      bevelThickness: bevelT,
      bevelSize: bevelS,
      bevelSegments: 4,
      curveSegments: 28,
    });
    bodyGeo.translate(0, 0, -depth / 2);

    const rimMat = createStudioMetalMat(
      pal.rimColor,
      pal.rimHighlight,
      pal.specStrength,
      pal.rimStrength,
      pal.specPower,
    );
    rimMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
    this.plaqueRimMat = rimMat;

    const bodyMesh = new THREE.Mesh(bodyGeo, rimMat);
    bodyMesh.renderOrder = 7;

    const faceCanvas = buildFishTagFaceCanvas(this.config);
    const faceTex = new THREE.CanvasTexture(faceCanvas);
    faceTex.colorSpace = THREE.SRGBColorSpace;
    faceTex.anisotropy = 8;
    faceTex.needsUpdate = true;

    const faceGeo = new THREE.ShapeGeometry(spec.shape, 28);
    normalizeShapeGeoUV(faceGeo, spec.minX, spec.maxX, spec.minY, spec.maxY);

    const faceMat = createStudioTagFaceMat(
      faceTex,
      pal.rimHighlight,
      pal.specStrength,
      pal.rimStrength,
      pal.specPower,
      pal.isDarkFace,
    );
    faceMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
    this.plaqueFaceMat = faceMat;

    const frontFace = new THREE.Mesh(faceGeo, faceMat);
    frontFace.position.z = depth / 2 + bevelT + 0.0018;
    frontFace.renderOrder = 8;

    const backCanvas = buildFishTagBackCanvas(this.config.material);
    const backTex = new THREE.CanvasTexture(backCanvas);
    backTex.colorSpace = THREE.SRGBColorSpace;
    backTex.needsUpdate = true;

    const backMat = createStudioTagFaceMat(
      backTex,
      pal.rimHighlight,
      pal.specStrength,
      pal.rimStrength,
      pal.specPower,
      pal.isDarkFace,
    );
    backMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;

    const backFace = new THREE.Mesh(faceGeo, backMat);
    backFace.rotation.y = Math.PI;
    backFace.position.z = -(depth / 2 + bevelT + 0.0018);
    backFace.renderOrder = 8;

    const ringMat = createStudioMetalMat(pal.ringColor, pal.rimHighlight, 0.46, 0.34, 42);
    ringMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
    const ringGeo = new THREE.TorusGeometry(0.024, 0.007, 10, 18);
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.set(0, spec.hangTopY + 0.014, 0);
    ringMesh.renderOrder = 7;

    const tagUnit = new THREE.Group();
    tagUnit.add(bodyMesh, frontFace, backFace, ringMesh);
    tagUnit.position.set(0, -(spec.hangTopY + 0.032), 0);
    tagUnit.scale.setScalar(sizeScale);

    this.plaqueHolder.add(tagUnit);
    this.hitMeshes.push(bodyMesh, frontFace);
    this.plaqueDisposables.push(
      bodyGeo,
      rimMat,
      faceTex,
      faceGeo,
      faceMat,
      backTex,
      backMat,
      ringMat,
      ringGeo,
    );

    if (this.config.withBell) {
      const rb = 0.042;
      const bellGeo = new THREE.SphereGeometry(rb, 18, 14);
      const bellMat = createStudioMetalMat('#e8b842', '#fff4cc', 0.44, 0.32, 38);
      bellMat.uniforms.uIs3D.value = this.is3D ? 1 : 0;
      const bellMesh = new THREE.Mesh(bellGeo, bellMat);
      bellMesh.renderOrder = 7;

      const slitGeo = new THREE.PlaneGeometry(0.040, 0.008);
      const slitMat = new THREE.MeshBasicMaterial({ color: '#2b1e08' });
      const slit = new THREE.Mesh(slitGeo, slitMat);
      slit.position.set(0, -0.013, rb + 0.0015);
      slit.rotation.x = -0.32;
      slit.renderOrder = 8;

      const loopGeo = new THREE.TorusGeometry(0.013, 0.0045, 8, 14);
      const loopMesh = new THREE.Mesh(loopGeo, rimMat);
      loopMesh.position.y = rb + 0.006;
      loopMesh.renderOrder = 7;

      const bellHang = new THREE.Group();
      bellHang.position.set(0, -(rb + 0.014), 0);
      bellHang.add(bellMesh, slit, loopMesh);
      this.sideBellPivot.add(bellHang);
      this.sideBellDisposables.push(bellGeo, bellMat, slitGeo, slitMat, loopGeo);
    }
  }

  public update(params: {
    dt: number;
    collarY: number;
    collarRadiusAtY: number;
    spineWeight: number;
    spineSlope: number;
    sinkWeight: number;
    bendX: number;
    bendZ: number;
    squash: number;
    bellySwell: number;
    bodyChubbiness: number;
    sleepAmt: number;
    scruffAmt: number;
    scruffSwing: number;
    isDafeiyu?: boolean;
  }): void {
    const dt = clamp(params.dt, 0.001, 0.05);

    if (this.glintActive) {
      this.glintPos += dt * 2.15;
      if (this.glintPos > 1.85) {
        this.glintActive = false;
        this.glintPos = -1.4;
      }
    }
    const hoverTarget = this.hoveredNow ? 1 : 0;
    this.hoverAmt += (hoverTarget - this.hoverAmt) * (1 - Math.exp(-12 * dt));
    if (this.plaqueFaceMat) {
      this.plaqueFaceMat.uniforms.uGlint.value = this.glintPos;
      this.plaqueFaceMat.uniforms.uHover.value = this.hoverAmt;
    }

    const showCollar = this.config.enabled && !params.isDafeiyu;
    this.collarTagRoot.visible = showCollar;
    if (!showCollar) return;

    const s = (params.collarRadiusAtY / Math.max(0.05, this.collarR)) * params.bodyChubbiness;
    this.strapGroup.scale.set(s, 1, s);

    this.collarTagRoot.position.set(
      params.bendX * params.spineWeight,
      params.collarY * (1 - params.squash * params.sinkWeight),
      params.bendZ * params.spineWeight,
    );
    const tx = clamp(Math.atan(params.bendZ * params.spineSlope) * 0.45, -0.18, 0.18);
    const tz = clamp(-Math.atan(params.bendX * params.spineSlope) * 0.45, -0.18, 0.18);
    this.collarTagRoot.rotation.set(tx, 0, tz);

    const frontR = (this.collarR + 0.042) * s;
    const chestBulgeOut = Math.max(0, params.bellySwell) * 0.075 + params.sleepAmt * 0.05;
    this.pendantAnchor.position.set(0, -0.012, frontR * Z_SCALE + 0.018 + chestBulgeOut);
    this.pendantAnchor.rotation.set(-tx, 0, -tz);

    const velX = clamp((params.bendX - this.prevBendX) / dt, -3, 3);
    const velZ = clamp((params.bendZ - this.prevBendZ) / dt, -3, 3);
    this.prevBendX = params.bendX;
    this.prevBendZ = params.bendZ;

    const targetSwingZ = clamp(-velX * 0.09 + params.scruffSwing * params.scruffAmt * 0.34, -0.45, 0.45);
    const targetSwingX = clamp(-velZ * 0.07 + params.scruffAmt * 0.12, -0.22, 0.25);

    const swingZ = this.sSwingZ.step(targetSwingZ, dt);
    const swingX = this.sSwingX.step(targetSwingX, dt);
    const bellZ = this.sBellZ.step(targetSwingZ * 1.15, dt);

    const chestRestPitch = -0.34 - params.sleepAmt * 0.12 - Math.max(0, params.bellySwell) * 0.24;
    this.pendantPivot.rotation.set(chestRestPitch + swingX, 0, swingZ);
    this.plaqueHolder.scale.setScalar(1 + this.hoverAmt * 0.07);

    if (this.config.withBell) {
      const bellAng = 0.30;
      const br = (this.collarR + 0.038) * s;
      this.sideBellPivot.position.set(
        Math.sin(bellAng) * br - this.pendantAnchor.position.x,
        0.004,
        Math.cos(bellAng) * br * Z_SCALE - this.pendantAnchor.position.z + 0.010,
      );
      this.sideBellPivot.rotation.set(-0.18 + swingX * 0.8, 0, bellZ + 0.12);
    }
  }

  public dispose(): void {
    this.clearGroup(this.strapGroup, this.strapDisposables);
    this.clearGroup(this.plaqueHolder, this.plaqueDisposables);
    this.clearGroup(this.sideBellPivot, this.sideBellDisposables);
    this.hitMeshes.length = 0;
  }
}
