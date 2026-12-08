import * as THREE from 'three';
import {
  isNonCatBreedId,
  resolveCatContour,
  type CatContourResolved,
  type CatEarShape,
  type CatSkinConfig,
} from './catSkins';
import type { Character3DAdapter, Character3DFrameState } from './customCharacterTypes';
import type { PlazaCharacter3DInput } from './plazaCharacter3d';
import { formatBubbleForVk, type KeyboardLayoutId, type KeySpec } from './keyboardLayout';
import type { PadPoint } from './trackpad';
import type { CatHitZone, PeekEdge } from './catEngine';
import { DEFAULT_TAIL_KEY_IDS, type KeyboardOrientation, type TailKeyMode } from './tailKeyTypes';
import type { PetInteractionEvent, PetTapZone } from './petInteraction';
import { catAudio, sampleTailYowlMouth } from './audio';
import { CastHandover, disposeSharedActorLayer } from './siameseHandover';
import { castContact, isCastSkin } from './handoverLite/cast';
import siameseYowl from './handoverLite/yowl.json';
import { HandoverStage, type HandoverStageHost } from './handoverStage';
import { TREAT_FLAVORS, type TreatFlavor, type TreatPhase, type TreatStatusSnapshot } from './treatTypes';
import { computeAnchoredScreenGaze, type ScreenGazeAnchorPoint } from './obsEyeAnchor';
import {
  FurShaderSystem,
  resolveFurPalette3D,
  type FurPalette3D,
  type PlushFurConfig,
  type RenderStyle3D,
} from './furShader3d';
import {
  KeyboardAndMouse3D,
  Spring1D,
  Spring3D,
  TaperTube3D,
  approach,
  clamp,
  type MouseStyle,
  mergeStaticGeometries,
  mix,
  smoothstep,
  type GamepadInputState,
} from './keyboard3d';
import type { CatNameTagConfig } from './catNameTag';
import { CatNameTag3D } from './catNameTag3d';
import {
  DEFAULT_KNITTING_PERSISTED,
  KNITTING_MAX_SESSION_SECONDS,
  KNITTING_TARGET_SECONDS,
  buildKnittingSnapshot,
  normalizeKnittingPersisted,
  type KnittingPersistedState,
  type KnittingSnapshot,
} from './knittingState';
import { KnittingProps3D, WearableSantaHat3D } from './knitting3d';

export type CollarColorId = 'none' | 'red' | 'blue' | 'pink' | 'green';

const COLLAR_COLORS: Record<Exclude<CollarColorId, 'none'>, string> = {
  red: '#d9483b',
  blue: '#3d7cc9',
  pink: '#e57b98',
  green: '#4fa368',
};

const EYE_MAX_RX = 0.175;
const EYE_MAX_RY = 0.160;
const Z_SCALE = 0.82;
const BODY_H = 1.98;
const HEAD_CY = 1.56;

interface PawTrack3D {
  side: -1 | 1;
  pos: THREE.Vector3;
  from: THREE.Vector3;
  last: THREE.Vector3;
  spring: Spring3D;
  keyId: string | null;
  t0: number;
  dur: number;
  down: boolean;
  lastActive: number;
  tuckWeight: number;
}

interface Popup3D {
  keyId: string;
  sprite: THREE.Sprite;
  baseW: number;
  baseH: number;
  t0: number;
  upAt: number | null;
  side: -1 | 1;
}

interface Fx3D {
  sprite: THREE.Sprite;
  kind: 'bang' | 'dust' | 'z' | 'heart' | 'sparkle' | 'sneeze' | 'clash' | 'sweat' | 'think';
  vel: THREE.Vector3;
  t0: number;
  dur: number;
  size: number;
  baseX: number;
}

interface IdleAct3D {
  kind: 'tilt' | 'ear' | 'slowBlink' | 'look' | 'tail' | 'doze' | 'yawn' | 'stretch' | 'groom' | 'knead';
  t0: number;
  dur: number;
  side: -1 | 1;
}

interface SimpleLimb3D {
  fill: TaperTube3D;
  caps: THREE.Mesh[];
  update(point: (t: number, out: THREE.Vector3) => void, radius: (t: number) => number): void;
}

/**
 * Limb end caps are plain spheres, so they carry no `along` attribute and the fur shader reads
 * them as along=0 (limb root). Bake the correct value per instance so tail/arm tips keep their
 * tip colour while still allowing clean per-instance GPU disposal.
 */
function createCapGeometry(along: number): THREE.SphereGeometry {
  const geo = new THREE.SphereGeometry(1, 10, 8);
  const count = geo.attributes.position.count;
  geo.setAttribute('along', new THREE.BufferAttribute(new Float32Array(count).fill(along), 1));
  return geo;
}

function createCleanLimb(
  parent: THREE.Object3D,
  opts: {
    segments: number;
    radial: number;
    fill: THREE.Material;
    capGeoStart: THREE.BufferGeometry;
    capGeoEnd: THREE.BufferGeometry;
    order?: number;
    capStart?: boolean;
    capEnd?: boolean;
  },
): SimpleLimb3D {
  const order = opts.order ?? 0;
  const fill = new TaperTube3D(opts.segments, opts.radial, opts.fill, order);
  parent.add(fill.mesh);

  const caps: THREE.Mesh[] = [];
  const capTs: number[] = [];
  if (opts.capStart !== false) capTs.push(0);
  if (opts.capEnd !== false) capTs.push(1);
  for (let i = 0; i < capTs.length; i++) {
    const cap = new THREE.Mesh(capTs[i] >= 1 ? opts.capGeoEnd : opts.capGeoStart, opts.fill);
    cap.renderOrder = order;
    parent.add(cap);
    caps.push(cap);
  }
  const tmp = new THREE.Vector3();

  return {
    fill,
    caps,
    update(point, radius) {
      fill.update(point, radius);
      capTs.forEach((t, idx) => {
        point(t, tmp);
        const r = Math.max(0.002, radius(t));
        caps[idx].position.copy(tmp);
        caps[idx].scale.setScalar(r);
      });
    },
  };
}

function withTowardEye(mat: THREE.Material, lift: number): THREE.Material {
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace(
      '#include <project_vertex>',
      `vec4 mvPosition = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
      #endif
      mvPosition = modelViewMatrix * mvPosition;
      mvPosition.xyz -= normalize(mvPosition.xyz) * ${lift.toFixed(4)};
      gl_Position = projectionMatrix * mvPosition;`,
    );
  };
  return mat;
}

const spriteTexCache = new Map<string, { tex: THREE.CanvasTexture; aspect: number }>();
const MAX_POPUP_TEX_CACHE = 20;
let popupProbeCtx: CanvasRenderingContext2D | null = null;

function disposeCanvasTexture(tex: THREE.CanvasTexture): void {
  const img = tex.image as HTMLCanvasElement | undefined;
  if (img && typeof img.width === 'number' && typeof img.height === 'number') {
    img.width = 1;
    img.height = 1;
  }
  tex.dispose();
}

function disposeSpriteTexCache(): void {
  for (const entry of spriteTexCache.values()) {
    disposeCanvasTexture(entry.tex);
  }
  spriteTexCache.clear();
}

function evictIdlePopupTextures(): void {
  for (const [key, entry] of spriteTexCache) {
    if (key.startsWith('pop:')) {
      disposeCanvasTexture(entry.tex);
      spriteTexCache.delete(key);
    }
  }
}

function getPopupTexture(text: string): { tex: THREE.CanvasTexture; aspect: number } {
  const key = `pop:${text}`;
  const hit = spriteTexCache.get(key);
  if (hit) return hit;

  if (spriteTexCache.size >= MAX_POPUP_TEX_CACHE) {
    for (const [oldKey, oldEntry] of spriteTexCache) {
      if (oldKey.startsWith('pop:')) {
        disposeCanvasTexture(oldEntry.tex);
        spriteTexCache.delete(oldKey);
        break;
      }
    }
  }

  const h = 110;
  const font = '700 48px "Segoe UI", system-ui, sans-serif';
  if (!popupProbeCtx) {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    popupProbeCtx = probeCanvas.getContext('2d')!;
  }
  popupProbeCtx.font = font;
  const w = Math.max(114, Math.ceil(popupProbeCtx.measureText(text).width) + 52);

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  const r = 24;
  g.fillStyle = '#fbfaf3';
  g.strokeStyle = '#24262e';
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(r + 4, 5);
  g.lineTo(w - r - 4, 5);
  g.quadraticCurveTo(w - 4, 5, w - 4, r + 5);
  g.lineTo(w - 4, h - r - 5);
  g.quadraticCurveTo(w - 4, h - 5, w - r - 4, h - 5);
  g.lineTo(r + 4, h - 5);
  g.quadraticCurveTo(4, h - 5, 4, h - r - 5);
  g.lineTo(4, r + 5);
  g.quadraticCurveTo(4, 5, r + 4, 5);
  g.closePath();
  g.fill();
  g.stroke();

  g.fillStyle = '#181a20';
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2 + 2);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const entry = { tex, aspect: w / h };
  spriteTexCache.set(key, entry);
  return entry;
}

function getFxTexture(
  kind: 'z' | 'anger' | 'bang' | 'dust' | 'heart' | 'sparkle' | 'sneeze' | 'sweat' | 'clash' | 'dizzyStar' | 'think',
): THREE.CanvasTexture {
  const key = `fx:${kind}`;
  const hit = spriteTexCache.get(key);
  if (hit) return hit.tex;

  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d')!;
  if (kind === 'z') {
    g.font = '800 84px "Segoe UI", system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 14;
    g.strokeStyle = '#15161c';
    g.strokeText('Z', 64, 68);
    g.fillStyle = '#f8f8f2';
    g.fillText('Z', 64, 68);
  } else if (kind === 'anger') {
    g.lineCap = 'round';
    const drawArcs = () => {
      for (const [cx, cy, a0, a1] of [
        [24, 24, 0.1, 1.45],
        [104, 24, 1.7, 3.05],
        [104, 104, 3.25, 4.6],
        [24, 104, 4.82, 6.18],
      ]) {
        g.beginPath();
        g.arc(cx, cy, 31, a0, a1);
        g.stroke();
      }
    };
    g.strokeStyle = '#14151a';
    g.lineWidth = 28;
    drawArcs();
    g.stroke();
    g.strokeStyle = '#e5483d';
    g.lineWidth = 14;
    drawArcs();
    g.stroke();
  } else if (kind === 'bang') {
    g.beginPath();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const r = i % 2 ? 26 : 58;
      if (i === 0) g.moveTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
      else g.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
    }
    g.closePath();
    g.fillStyle = '#fbfaf3';
    g.fill();
    g.strokeStyle = '#1d1d1b';
    g.lineWidth = 7;
    g.stroke();
  } else if (kind === 'heart') {
    g.beginPath();
    g.moveTo(64, 108);
    g.bezierCurveTo(6, 62, 16, 12, 64, 42);
    g.bezierCurveTo(112, 12, 122, 62, 64, 108);
    g.closePath();
    g.fillStyle = '#ffcb52';
    g.fill();
    g.strokeStyle = '#241f1c';
    g.lineWidth = 9;
    g.lineJoin = 'round';
    g.stroke();
  } else if (kind === 'sparkle') {
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const r = i % 2 === 0 ? 54 : 15;
      if (i === 0) g.moveTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
      else g.lineTo(64 + Math.cos(a) * r, 64 + Math.sin(a) * r);
    }
    g.closePath();
    g.fillStyle = '#fff5b8';
    g.fill();
    g.strokeStyle = '#332e22';
    g.lineWidth = 6;
    g.lineJoin = 'round';
    g.stroke();
  } else if (kind === 'sneeze') {
    g.beginPath();
    g.arc(64, 64, 38, 0, Math.PI * 2);
    g.fillStyle = '#e7f5ff';
    g.fill();
    g.strokeStyle = '#fbfaf3';
    g.lineWidth = 10;
    g.stroke();
  } else if (kind === 'sweat') {
    g.beginPath();
    g.moveTo(64, 14);
    g.bezierCurveTo(92, 54, 102, 76, 94, 96);
    g.bezierCurveTo(86, 114, 42, 114, 34, 96);
    g.bezierCurveTo(26, 76, 36, 54, 64, 14);
    g.closePath();
    g.fillStyle = '#58c8ff';
    g.fill();
    g.strokeStyle = '#182433';
    g.lineWidth = 10;
    g.lineJoin = 'round';
    g.stroke();
    g.beginPath();
    g.ellipse(52, 74, 8, 16, -0.22, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    g.fill();
  } else if (kind === 'dizzyStar') {
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 52 : 23;
      const x = 64 + Math.cos(a) * r;
      const y = 64 + Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.closePath();
    g.fillStyle = '#ffe14d';
    g.fill();
    g.strokeStyle = '#251d14';
    g.lineWidth = 10;
    g.lineJoin = 'round';
    g.stroke();
    g.beginPath();
    g.arc(54, 52, 9, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255, 255, 255, 0.78)';
    g.fill();
  } else if (kind === 'clash') {
    g.beginPath();
    g.moveTo(74, 10);
    g.lineTo(36, 62);
    g.lineTo(62, 62);
    g.lineTo(48, 118);
    g.lineTo(94, 56);
    g.lineTo(68, 56);
    g.closePath();
    g.fillStyle = '#ffd63b';
    g.fill();
    g.strokeStyle = '#201812';
    g.lineWidth = 10;
    g.lineJoin = 'round';
    g.stroke();
  } else if (kind === 'think') {
    // Rising graduated thought bubble cluster (`• o O`) with soft cream-white/lavender glow & crisp dark outline
    const dots: Array<[number, number, number, number]> = [
      [28, 98, 10, 5.5],
      [54, 72, 16, 6.5],
      [88, 39, 25, 7.5],
    ];
    for (const [cx, cy, r, lw] of dots) {
      const grad = g.createRadialGradient(cx - r * 0.3, cy - r * 0.32, r * 0.12, cx, cy, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.55, '#f6f2ff');
      grad.addColorStop(1, '#dcd3fc');
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fillStyle = grad;
      g.fill();
      g.lineWidth = lw;
      g.strokeStyle = '#242038';
      g.stroke();

      g.beginPath();
      g.arc(cx - r * 0.3, cy - r * 0.3, Math.max(2.2, r * 0.22), 0, Math.PI * 2);
      g.fillStyle = 'rgba(255, 255, 255, 0.92)';
      g.fill();
    }
  } else {
    g.beginPath();
    g.arc(64, 64, 44, 0, Math.PI * 2);
    g.fillStyle = '#f4f1e6';
    g.fill();
    g.strokeStyle = '#b9b4a4';
    g.lineWidth = 8;
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  spriteTexCache.set(key, { tex, aspect: 1 });
  return tex;
}

function makeSoftShadowTex(): THREE.CanvasTexture {
  const key = 'shadow:cat';
  const hit = spriteTexCache.get(key);
  if (hit) return hit.tex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(128, 128, 28, 128, 128, 122);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.50)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.22)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  spriteTexCache.set(key, { tex, aspect: 1 });
  return tex;
}

function makeBlushTexture(): THREE.CanvasTexture {
  const key = 'blush:soft';
  const hit = spriteTexCache.get(key);
  if (hit) return hit.tex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.52)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  spriteTexCache.set(key, { tex, aspect: 1 });
  return tex;
}

/**
 * Analytical anti-aliased GLSL eye shader reproducing original KuroCat's signature eyes:
 * - Luminous lemon-chartreuse almond-oval with subtle cheeky outward tilt (±0.10 rad)
 * - Clean calm Black Cat stare (no distracting permanent dots), popping starlight catchlights in Curious mode
 * - Zero-seam slanted grumpy upper eyelid clip revealing real 3D shaded fur/mask underneath
 * - Strict inside-iris pupil clipping & real 3D depthTest occlusion when orbiting behind the cat
 */
function createEyeShaderMaterial(side: -1 | 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    extensions: { derivatives: true } as unknown as THREE.ShaderMaterialParameters['extensions'],
    uniforms: {
      uSide: { value: side },
      uScale: { value: new THREE.Vector2(0.156 / EYE_MAX_RX, 0.136 / EYE_MAX_RY) },
      uTilt: { value: side * -0.09 },
      uEyeTop: { value: new THREE.Color('#d7f346') },
      uEyeBottom: { value: new THREE.Color('#bde62c') },
      uPupilCol: { value: new THREE.Color('#0c0d0f') },
      uLashCol: { value: new THREE.Color('#0b0c10') },
      uPupilCenter: { value: new THREE.Vector2(0, 0) },
      uPupilRad: { value: new THREE.Vector2(0.43, 0.67) },
      uPupilShape: { value: 0 },
      uCross: { value: 0 },
      uRestCross: { value: 0 },
      uRestSquint: { value: 0 },
      uLowerSquint: { value: 0 },
      uEyelinerAmt: { value: 0 },
      uCurious: { value: 0 },
      uDizzy: { value: 0 },
      uDizzyPhase: { value: 0 },
      uShineAmt: { value: 0 },
      uCatchlightStyle: { value: 2 },
      uIs3D: { value: 1 },
      uLimbalAmt: { value: 0.28 },
      uEyeliner: { value: 0 },
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.FrontSide,
    vertexShader: `
      varying vec2 vEye;
      void main() {
        vEye = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      #if __VERSION__ >= 300 || defined(GL_OES_standard_derivatives)
        #define EYE_FWIDTH(x) fwidth(x)
      #else
        #define EYE_FWIDTH(x) 0.026
      #endif
      uniform float uSide;
      uniform vec2 uScale;
      uniform float uTilt;
      uniform vec3 uEyeTop;
      uniform vec3 uEyeBottom;
      uniform vec3 uPupilCol;
      uniform vec3 uLashCol;
      uniform vec2 uPupilCenter;
      uniform vec2 uPupilRad;
      uniform float uPupilShape;
      uniform float uCross;
      uniform float uRestCross;
      uniform float uRestSquint;
      uniform float uLowerSquint;
      uniform float uEyelinerAmt;
      uniform float uCurious;
      uniform float uDizzy;
      uniform float uDizzyPhase;
      uniform float uShineAmt;
      uniform float uCatchlightStyle;
      uniform float uIs3D;
      uniform float uLimbalAmt;
      uniform float uEyeliner;
      varying vec2 vEye;

      void main() {
        // Apply KuroCat's subtle cheeky outward eye tilt
        float ct = cos(uTilt);
        float st = sin(uTilt);
        vec2 rotEye = vec2(vEye.x * ct - vEye.y * st, vEye.x * st + vEye.y * ct);
        vec2 p = rotEye / max(uScale, vec2(0.05));
        float ox = p.x * uSide;

        float r = length(p);
        float aa = max(EYE_FWIDTH(r), 0.016);
        float outerMask = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);

        // Zero-seam upper eyelid (grumpy angled brow + Tibetan-fox squint + Ragdoll/Yuumi sculpted upper eyeliner)
        float lidAlpha = 1.0;
        float lashMask = 0.0;
        float lidShadow = 0.0;
        float eyelinerTailMask = 0.0;
        float effCross = max(uCross, uRestCross);

        if (uEyeliner > 0.5 && uDizzy < 0.5 && effCross <= 0.01 && uRestSquint <= 0.01) {
          float oxC = clamp(ox, -1.04, 1.04);
          float upperArch = 0.78 + 0.18 * oxC - 0.68 * oxC * oxC;

          float belowUpper = 1.0 - smoothstep(upperArch - aa, upperArch + aa, p.y);
          outerMask *= belowUpper;

          float wt = clamp((ox - 0.92) / 0.38, 0.0, 1.0);
          float curveY;
          float slope;
          if (ox <= 0.92) {
            curveY = 0.78 + 0.18 * ox - 0.68 * ox * ox;
            slope = 0.18 - 1.36 * ox;
          } else {
            float wt2 = wt * wt;
            float wt3 = wt2 * wt;
            curveY = (2.0 * wt3 - 3.0 * wt2 + 1.0) * 0.3701
                   + (wt3 - 2.0 * wt2 + wt) * (-0.4071)
                   + (-2.0 * wt3 + 3.0 * wt2) * 0.25
                   + (wt3 - wt2) * 0.05;
            float dyDwt = (6.0 * wt2 - 6.0 * wt) * 0.3701
                        + (3.0 * wt2 - 4.0 * wt + 1.0) * (-0.4071)
                        + (-6.0 * wt2 + 6.0 * wt) * 0.25
                        + (3.0 * wt2 - 2.0 * wt) * 0.05;
            slope = dyDwt / 0.38;
          }

          float centerY = curveY + 0.025 * (1.0 - 0.65 * wt);
          float perpDist = abs(p.y - centerY) / sqrt(1.0 + slope * slope);
          float halfW = ox <= 0.92
            ? mix(0.024, 0.072, smoothstep(-1.00, 0.45, ox))
            : mix(0.072, 0.010, pow(wt, 0.85));
          float inLineX = smoothstep(-1.01, -0.95, ox) * (1.0 - smoothstep(1.25, 1.31, ox));
          eyelinerTailMask = (1.0 - smoothstep(halfW - aa, halfW + aa, perpDist)) * inLineX;
          lashMask = max(lashMask, eyelinerTailMask);

          lidShadow = max(lidShadow, smoothstep(-0.24, 0.0, p.y - upperArch) * 0.22 * outerMask);
        }

        if (max(outerMask, eyelinerTailMask) < 0.004 || lidAlpha < 0.004) discard;

        if (effCross > 0.01 || uRestSquint > 0.01) {
          float crossY = effCross > 0.01 ? (mix(1.18, 0.22, effCross) + uSide * p.x * 0.34 * effCross) : 2.0;
          float restY = uRestSquint > 0.01 ? mix(1.06, -0.08, uRestSquint) : 2.0;
          float lidY = min(crossY, restY);
          float lidAmt = max(effCross, uRestSquint);
          float lashH = 0.105 * smoothstep(0.05, 0.32, lidAmt);
          float lidDist = p.y - lidY;
          if (lidDist > lashH + aa) discard;
          lidAlpha *= (1.0 - smoothstep(lashH - aa, lashH + aa, lidDist));
          lashMask = max(lashMask, smoothstep(-aa, aa, lidDist));
          lidShadow = max(lidShadow, smoothstep(-0.24, 0.0, lidDist) * 0.22 * lidAmt);
        }
        // Suspicious lower-eyelid squint rise ("眯缝眼打量人" — signature Round-Headed Maodie deadpan glare!)
        if (uLowerSquint > 0.01) {
          float lowY = mix(-1.04, -0.34, uLowerSquint) - 0.05 * p.x * p.x;
          float lowLashH = 0.072 * smoothstep(0.05, 0.30, uLowerSquint);
          float lowDist = lowY - p.y;
          if (lowDist > lowLashH + aa) discard;
          lidAlpha *= (1.0 - smoothstep(lowLashH - aa, lowLashH + aa, lowDist));
          lashMask = max(lashMask, smoothstep(-aa, aa, lowDist) * 0.88);
        }

        // Luminous glass-cabochon iris gradient
        float ty = clamp(0.5 - p.y * 0.5, 0.0, 1.0);
        vec3 col = mix(uEyeTop, uEyeBottom, ty);
        if (uIs3D > 0.5) {
          col *= mix(1.0, 0.88, smoothstep(0.26, 0.94, p.y));
          float crescent = smoothstep(0.08, 0.85, -p.y) * (1.0 - smoothstep(0.68, 0.94, r));
          col = mix(col, min(col * 1.18 + vec3(0.04), vec3(1.0)), crescent * 0.36);
        }
        float limbal = smoothstep(0.84, 0.98, r);
        col = mix(col, col * 0.50 + vec3(0.01), limbal * uLimbalAmt);
        // Signature British Shorthair Silver-Shaded full charcoal-black eyeliner ring ("自带全包眼线")
        if (uEyelinerAmt > 0.01) {
          float linerStart = mix(0.86, 0.81, smoothstep(-0.35, 0.65, p.y));
          float linerRing = smoothstep(linerStart, 0.95, r);
          col = mix(col, uLashCol, linerRing * uEyelinerAmt * 0.96);
        }

        // Crisp analytical pupil strictly clipped inside iris boundary (oval / round / sharp cat slit / dot / star)
        vec2 pd = (p - uPupilCenter) / max(uPupilRad, vec2(0.05));
        float pr;
        if (uPupilShape > 1.5 && uPupilShape < 2.5) {
          // Sharp vertical feline slit
          float pinch = max(0.24, 1.0 - 0.66 * clamp(pd.y * pd.y, 0.0, 1.0));
          pr = length(vec2(pd.x / pinch, pd.y));
        } else {
          pr = length(pd);
        }
        float paa = max(EYE_FWIDTH(pr), 0.032);
        float pupilClipLo = (uPupilShape > 0.5 && uPupilShape < 1.5) ? 0.93 : 0.90;
        float pupilClipHi = (uPupilShape > 0.5 && uPupilShape < 1.5) ? 0.98 : 0.96;
        float pupilMask = (1.0 - smoothstep(1.0 - paa, 1.0 + paa, pr)) * (1.0 - smoothstep(pupilClipLo, pupilClipHi, r));
        col = mix(col, uPupilCol, pupilMask);

        col *= (1.0 - lidShadow);

        // Specular catchlights:
        // uCatchlightStyle: 0 = none, 1 = single crisp dot, 2 = classic double dot, 3 = 4-point star sparkle
        if (uShineAmt > 0.02) {
          float sAmt = clamp(uShineAmt, 0.0, 1.35);
          bool isStar = uCatchlightStyle > 2.5;
          bool singleDot = uCatchlightStyle > 0.5 && uCatchlightStyle < 1.5;
          float hi = 0.0;
          if (isStar) {
            float starScale = min(sAmt, 1.15);
            vec2 starSpan = clamp(uPupilRad * 0.72, vec2(0.32, 0.36), vec2(0.46, 0.52)) * starScale;
            vec2 sp = max(abs(p - uPupilCenter) / starSpan, vec2(1e-4));
            float starR = pow(pow(sp.x, 0.52) + pow(sp.y, 0.52), 1.92);
            float hStar = 1.0 - smoothstep(0.68, 0.84, starR);

            vec2 d1 = p - (uPupilCenter * 0.82 + vec2(-0.36, 0.38));
            float r1 = 0.105 * sAmt;
            float h1 = 1.0 - smoothstep(r1 - 0.022, r1 + 0.016, length(d1));

            vec2 d2 = p - (uPupilCenter * 0.78 + vec2(0.32, -0.34));
            float r2 = 0.068 * sAmt;
            float h2 = 1.0 - smoothstep(r2 - 0.018, r2 + 0.014, length(d2));

            hi = max(hStar, max(h1, h2));
          } else {
            vec2 d1 = p - (uPupilCenter * 0.42 + (singleDot ? vec2(-0.23, 0.28) : vec2(-0.28, 0.32)));
            float r1 = (singleDot ? 0.175 : 0.205) * sAmt;
            float h1 = 1.0 - smoothstep(r1 - 0.024, r1 + 0.018, length(d1));

            float h2 = 0.0;
            float h3 = 0.0;
            if (!singleDot) {
              vec2 d2 = p - (uPupilCenter * 0.34 + vec2(0.29, -0.30));
              float r2 = 0.10 * sAmt;
              h2 = 1.0 - smoothstep(r2 - 0.022, r2 + 0.018, length(d2));

              if (uCurious > 0.15) {
                vec2 d3 = p - (uPupilCenter * 0.30 + vec2(-0.36, -0.17));
                float r3 = 0.085 * uCurious;
                h3 = 1.0 - smoothstep(r3 - 0.020, r3 + 0.016, length(d3));
              }
            }
            hi = max(h1, max(h2, h3));
          }
          hi = clamp(hi, 0.0, 1.0) * (1.0 - smoothstep(0.90, 0.97, r));
          col = mix(col, vec3(1.0), hi * min(1.0, uShineAmt * 1.15));
        }

        // Hypnotic spinning Archimedean spiral eyes (蚊香眼 🌀) when shaken dizzy!
        if (uDizzy > 0.01) {
          float turns = 2.25;
          float ang = atan(p.y, p.x);
          float spiralCoord = r * turns + (uSide * ang - uDizzyPhase) / 6.2831853;
          float dArm = abs(fract(spiralCoord + 0.5) - 0.5);
          float fw = max(EYE_FWIDTH(r) * turns, 0.045);
          float armW = mix(0.24, 0.19, r);
          float armMask = 1.0 - smoothstep(armW - fw, armW + fw, dArm);
          float centerDot = 1.0 - smoothstep(0.06, 0.12, r);
          float spiralMask = max(armMask, centerDot) * (1.0 - smoothstep(0.84, 0.94, r));
          vec3 dizzyBg = min(mix(uEyeTop, uEyeBottom, ty) * 1.08 + vec3(0.03), vec3(1.0));
          dizzyBg = mix(dizzyBg, dizzyBg * 0.50 + vec3(0.01), limbal * uLimbalAmt);
          vec3 dizzyCol = mix(dizzyBg, uPupilCol, spiralMask);
          vec2 glintPos = vec2(cos(uDizzyPhase * 0.45 * uSide), sin(uDizzyPhase * 0.45 * uSide)) * 0.34;
          float glint = (1.0 - smoothstep(0.11, 0.17, length(p - glintPos))) * (1.0 - smoothstep(0.84, 0.94, r));
          dizzyCol = mix(dizzyCol, vec3(1.0), glint * 0.52);
          col = mix(col, dizzyCol, uDizzy);
        }

        col = mix(col, uLashCol, clamp(max(lashMask, eyelinerTailMask), 0.0, 1.0));

        float alpha = max(outerMask * lidAlpha, eyelinerTailMask * lidAlpha);
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col, alpha);
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Lightweight studio-lit plastic / plush / brushed-metal shader for 3D gaming headphones.
 * Matches KuroCat's volumetric fur key light in `3d` mode and switches cleanly to flat cel colors in `3d-flat`.
 */
function createHeadsetMaterial(
  hexColor: string,
  specStrength = 0.22,
  rimStrength = 0.24,
  rimHex = '#8ea2c4',
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(hexColor) },
      uRim: { value: new THREE.Color(rimHex) },
      uSpec: { value: specStrength },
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
          float ndl = dot(N, L);
          float wrap = clamp(ndl * 0.52 + 0.58, 0.22, 1.15);
          col = uBase * mix(0.62, 1.18, wrap);
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 26.0) * uSpec;
          float fres = pow(1.0 - max(dot(N, V), 0.0), 2.4) * uRimAmt;
          col += vec3(spec) + uRim * fres;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Satin laminated foil / creamy puree 3D material sampling a crisp procedural CanvasTexture
 * under the exact same studio key light as KuroCat's volumetric fur.
 */
function createTexturedTreatMaterial(
  tex: THREE.CanvasTexture,
  specStrength = 0.20,
  rimStrength = 0.16,
  rimHex = '#ffffff',
  specPower = 30.0,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: tex },
      uRim: { value: new THREE.Color(rimHex) },
      uSpec: { value: specStrength },
      uSpecPow: { value: specPower },
      uRimAmt: { value: rimStrength },
      uIs3D: { value: 1 },
    },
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
      uniform float uIs3D;
      varying vec3 vNormalV;
      varying vec3 vViewPos;
      varying vec2 vUv;
      void main() {
        vec3 baseCol = texture2D(uMap, vUv).rgb;
        vec3 col = baseCol;
        if (uIs3D > 0.5) {
          vec3 N = normalize(vNormalV);
          vec3 V = normalize(vViewPos);
          vec3 L = normalize(vec3(-0.32, 0.74, 0.58));
          float ndl = dot(N, L);
          float wrap = clamp(ndl * 0.44 + 0.64, 0.34, 1.12);
          col = baseCol * mix(0.70, 1.12, wrap);
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), uSpecPow) * uSpec;
          float fres = pow(1.0 - max(dot(N, V), 0.0), 2.6) * uRimAmt;
          col += vec3(spec) + uRim * fres;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function buildTreatPouchTexture(flavor: TreatFlavor): THREE.CanvasTexture {
  const spec = TREAT_FLAVORS[flavor];
  const W = 512;
  const H = 512;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;

  // CylinderGeometry rotated Y(PI) then Z(-PI/2) puts:
  //   u = 0.50 (x = 256) facing straight at camera (+Z),
  //   y = H (bottom of canvas) = nozzle end (x=0), y = 0 (top) = tail end (x=1).
  // 1) Creamy pearl-ivory gourmet top foil base
  g.fillStyle = spec.pouchBase;
  g.fillRect(0, 0, W, H);

  // 2) Rich vibrant flavor-color lower panel (y = 0 .. 264) with satin sheen + playful subtle stripes
  const tailGrad = g.createLinearGradient(0, 0, 0, 268);
  tailGrad.addColorStop(0.0, spec.tubeDark);
  tailGrad.addColorStop(0.28, spec.tubePrimary);
  tailGrad.addColorStop(0.88, spec.tubePrimary);
  tailGrad.addColorStop(1.0, spec.tubeLight);
  g.fillStyle = tailGrad;
  g.fillRect(0, 0, W, 262);

  // Subtle decorative diagonal gourmet foil stripes on the colored lower panel
  g.save();
  g.beginPath();
  g.rect(0, 0, W, 262);
  g.clip();
  g.fillStyle = 'rgba(255, 255, 255, 0.08)';
  for (let i = -H; i < W + H; i += 34) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i + 14, 0);
    g.lineTo(i - 100, 262);
    g.lineTo(i - 114, 262);
    g.closePath();
    g.fill();
  }
  g.restore();

  // 3) Appetizing colored nozzle collar band (y = 446..512)
  const tipGrad = g.createLinearGradient(0, 444, 0, 512);
  tipGrad.addColorStop(0.0, spec.pouchBase);
  tipGrad.addColorStop(0.36, spec.tubeLight);
  tipGrad.addColorStop(1.0, spec.tubePrimary);
  g.fillStyle = tipGrad;
  g.fillRect(0, 444, W, 68);

  // 4) Brushed champagne-gold divider trims
  g.fillStyle = spec.stripeColor;
  g.fillRect(0, 258, W, 11);
  g.fillStyle = 'rgba(255, 252, 240, 0.85)';
  g.fillRect(0, 269, W, 3);
  g.fillStyle = spec.stripeColor;
  g.fillRect(0, 441, W, 7);

  // 5) Satin foil specular highlight band across width
  const sheen = g.createLinearGradient(0, 0, W, 0);
  sheen.addColorStop(0.0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.35, 'rgba(255,255,255,0.20)');
  sheen.addColorStop(0.46, 'rgba(255,255,255,0.03)');
  sheen.addColorStop(0.64, 'rgba(0,0,0,0.07)');
  sheen.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = sheen;
  g.fillRect(0, 0, W, H);

  const drawPill = (rx: number, ry: number, rw: number, rh: number, rr: number) => {
    g.beginPath();
    g.moveTo(rx + rr, ry);
    g.arcTo(rx + rw, ry, rx + rw, ry + rh, rr);
    g.arcTo(rx + rw, ry + rh, rx, ry + rh, rr);
    g.arcTo(rx, ry + rh, rx, ry, rr);
    g.arcTo(rx, ry, rx + rw, ry, rr);
    g.closePath();
  };

  // 6) Front showcase graphics centered at u = 0.50 (+Z camera-facing center)
  const drawFaceLabel = (cx: number) => {
    // Upper ivory half: bold Japanese gourmet flavor pill + English tag
    g.save();
    g.translate(cx, 356);
    g.rotate(-Math.PI * 0.5);

    g.fillStyle = spec.tubePrimary;
    drawPill(-68, -28, 136, 40, 20);
    g.fill();
    g.strokeStyle = spec.stripeColor;
    g.lineWidth = 3;
    g.stroke();

    g.fillStyle = '#fffdf8';
    g.font = '900 24px "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(spec.shortName, 0, -7);

    g.fillStyle = spec.tubeDark;
    g.font = '800 13px "Segoe UI", system-ui, sans-serif';
    g.fillText(`★ ${spec.labelEn} ★`, 0, 27);
    g.restore();

    // Lower vibrant panel: BIG custom illustrated ingredient mascot badge!
    g.save();
    g.translate(cx, 132);
    g.rotate(-Math.PI * 0.5);

    // Cream circular gourmet emblem medallion with gold rim so logo POPS loudly from any distance!
    g.fillStyle = 'rgba(255, 250, 240, 0.96)';
    g.beginPath();
    g.ellipse(0, 0, 74, 52, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = spec.stripeColor;
    g.lineWidth = 4.5;
    g.stroke();

    if (flavor === 'chicken') {
      // HUGE golden crispy roasted Chicken Drumstick emblem!
      // Ivory bone shaft + twin knuckles on right
      g.fillStyle = '#f8f3e6';
      g.strokeStyle = '#92400e';
      g.lineWidth = 3.5;
      g.beginPath();
      drawPill(8, -9, 36, 18, 7);
      g.fill();
      g.stroke();
      for (const ky of [-8, 8]) {
        g.beginPath();
        g.arc(44, ky, 9.5, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      // Plump golden-amber crispy drumstick meat on left
      const meatGrad = g.createRadialGradient(-22, -10, 6, -14, 0, 42);
      meatGrad.addColorStop(0, '#fbbf24');
      meatGrad.addColorStop(0.55, '#d97706');
      meatGrad.addColorStop(1, '#9a3412');
      g.fillStyle = meatGrad;
      g.beginPath();
      g.moveTo(16, -9);
      g.bezierCurveTo(6, -34, -46, -36, -50, -2);
      g.bezierCurveTo(-52, 34, 4, 34, 16, 9);
      g.closePath();
      g.fill();
      g.stroke();
      // Glossy crispy glaze highlights
      g.fillStyle = 'rgba(255, 248, 220, 0.72)';
      g.beginPath();
      g.ellipse(-22, -13, 14, 5.5, -0.25, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.arc(-4, -14, 3.8, 0, Math.PI * 2);
      g.fill();
    } else if (flavor === 'lobster') {
      // HUGE vibrant King Lobster emblem with twin big red claws & fanned tail!
      const lobRed = '#e11d48';
      const lobDark = '#881337';
      const lobHi = '#fb7185';
      g.strokeStyle = lobDark;
      g.lineWidth = 3;

      // Sweeping golden-red antennae
      g.strokeStyle = '#ea580c';
      g.lineWidth = 2.6;
      for (const s of [-1, 1]) {
        g.beginPath();
        g.moveTo(-26, s * 6);
        g.quadraticCurveTo(-48, s * 22, -62, s * 14);
        g.stroke();
      }

      // Twin big snapping lobster claws extending left-front!
      g.strokeStyle = lobDark;
      g.lineWidth = 2.8;
      for (const s of [-1, 1]) {
        g.fillStyle = lobRed;
        g.beginPath();
        g.ellipse(-34, s * 24, 18, 11, s * 0.35, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        // Pincer notch highlight
        g.fillStyle = '#fff5ec';
        g.beginPath();
        g.moveTo(-50, s * 25);
        g.lineTo(-39, s * 21);
        g.lineTo(-42, s * 29);
        g.closePath();
        g.fill();
      }

      // 3-blade royal tail fan on right
      g.fillStyle = '#f97316';
      for (const dy of [-13, 0, 13]) {
        g.beginPath();
        g.ellipse(47, dy, 13, 7, dy * 0.03, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }

      // Segmented lobster carapace + abdomen
      g.fillStyle = lobRed;
      g.beginPath();
      g.ellipse(-6, 0, 26, 17, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      for (let seg = 0; seg < 3; seg++) {
        g.fillStyle = seg % 2 === 0 ? '#ef4444' : lobRed;
        g.beginPath();
        g.ellipse(16 + seg * 10, 0, 9.5, 13 - seg * 2.1, 0, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      // Gloss sheen + cute bead eyes
      g.fillStyle = lobHi;
      g.beginPath();
      g.ellipse(-10, -7, 12, 4, -0.15, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#0f172a';
      for (const s of [-1, 1]) {
        g.beginPath();
        g.arc(-28, s * 6, 3.2, 0, Math.PI * 2);
        g.fill();
      }
    } else {
      // HUGE vibrant leaping Salmon / gourmet fish emblem with rich color marbling!
      const isSalmon = flavor === 'salmon';
      const bodyTop = isSalmon ? '#4a7c9b' : spec.tubeDark;
      const bodyMain = isSalmon ? '#fb7185' : spec.tubePrimary;
      const bellyCol = isSalmon ? '#fed7aa' : spec.tubeLight;

      // Forked shimmering tail fin on right
      g.fillStyle = isSalmon ? '#f97316' : spec.tubePrimary;
      g.strokeStyle = '#1e293b';
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(26, 0);
      g.lineTo(54, -22);
      g.quadraticCurveTo(44, 0, 54, 22);
      g.closePath();
      g.fill();
      g.stroke();

      // Dorsal & ventral fins
      g.fillStyle = isSalmon ? '#fb923c' : spec.tubeLight;
      g.beginPath();
      g.moveTo(-12, -18);
      g.quadraticCurveTo(4, -36, 18, -16);
      g.closePath();
      g.fill();
      g.stroke();

      // Main plump fish body with gradient
      const fg = g.createLinearGradient(0, -24, 0, 24);
      fg.addColorStop(0, bodyTop);
      fg.addColorStop(0.45, bodyMain);
      fg.addColorStop(1, bellyCol);
      g.fillStyle = fg;
      g.beginPath();
      g.ellipse(-8, 0, 42, 22, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();

      // Crisp creamy white salmon marbling stripes!
      g.strokeStyle = 'rgba(255, 250, 242, 0.85)';
      g.lineWidth = 3.2;
      for (const sx of [-18, -6, 6, 17]) {
        g.beginPath();
        g.moveTo(sx - 3, -15);
        g.quadraticCurveTo(sx + 5, 0, sx - 2, 15);
        g.stroke();
      }

      // Cute bright eye + happy mouth line
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(-32, -5, 6.2, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#0f172a';
      g.beginPath();
      g.arc(-33.5, -5, 3.4, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(-34.8, -6.5, 1.3, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  };
  drawFaceLabel(W * 0.5);

  // Subtle pinched flat laminated heat-seal side edges at u = 0.25 (top) and u = 0.75 (bottom)
  for (const sx of [W * 0.25, W * 0.75]) {
    g.fillStyle = 'rgba(232, 227, 218, 0.72)';
    g.fillRect(sx - 10, 0, 20, H);
    g.fillStyle = 'rgba(130, 122, 114, 0.22)';
    g.fillRect(sx - 11, 0, 2, H);
    g.fillRect(sx + 9, 0, 2, H);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function buildTreatPureeTexture(flavor: TreatFlavor): THREE.CanvasTexture {
  const spec = TREAT_FLAVORS[flavor];
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = spec.pureeColor;
  g.fillRect(0, 0, S, S);
  // Subtle organic meat-mousse micro-specks & creamy swirl shading
  let seed = flavor.charCodeAt(0) * 137 + 19;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 64; i++) {
    g.fillStyle = i % 3 === 0 ? spec.pureeHighlight : spec.pureeSpeck;
    g.globalAlpha = 0.14 + rand() * 0.16;
    g.beginPath();
    g.ellipse(rand() * S, rand() * S, 2 + rand() * 5, 1.5 + rand() * 3, rand() * Math.PI, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildTreatCrimpTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#cfd5dd';
  g.fillRect(0, 0, S, S);
  // Fine brushed metallic heat-seal crimp grooves!
  for (let y = 0; y < S; y += 6) {
    g.fillStyle = 'rgba(255,255,255,0.42)';
    g.fillRect(0, y, S, 2);
    g.fillStyle = 'rgba(72,82,96,0.22)';
    g.fillRect(0, y + 3, S, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

interface WebGLRendererAttempt {
  api: 'webgl2' | 'webgl1';
  contextName: 'webgl2' | 'webgl' | 'experimental-webgl';
  antialias: boolean;
  attrs: WebGLContextAttributes;
}

function createResilientWebGLRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  // Linux / KylinOS V10 SP1 builds alias `three` -> `three@0.162.0` (the last release with full
  // WebGL 1.0 support), allowing WebKitGTK 2.28-2.38 and legacy OpenGL drivers to render full 3D.
  const rev = Number.parseInt(String(THREE.REVISION), 10);
  const supportsWebGL1 = Number.isFinite(rev) && rev <= 162;

  const attempts: WebGLRendererAttempt[] = [
    {
      api: 'webgl2',
      contextName: 'webgl2',
      antialias: true,
      attrs: {
        alpha: true,
        antialias: true,
        depth: true,
        stencil: false,
        premultipliedAlpha: true,
        powerPreference: 'low-power',
        failIfMajorPerformanceCaveat: false,
      },
    },
    {
      api: 'webgl2',
      contextName: 'webgl2',
      antialias: false,
      attrs: {
        alpha: true,
        antialias: false,
        depth: true,
        stencil: false,
        premultipliedAlpha: true,
        failIfMajorPerformanceCaveat: false,
      },
    },
    {
      api: 'webgl2',
      contextName: 'webgl2',
      antialias: false,
      attrs: { alpha: true, antialias: false },
    },
  ];

  if (supportsWebGL1) {
    for (const contextName of ['webgl', 'experimental-webgl'] as const) {
      attempts.push(
        {
          api: 'webgl1',
          contextName,
          antialias: true,
          attrs: {
            alpha: true,
            antialias: true,
            depth: true,
            stencil: false,
            premultipliedAlpha: true,
            failIfMajorPerformanceCaveat: false,
          },
        },
        {
          api: 'webgl1',
          contextName,
          antialias: false,
          attrs: {
            alpha: true,
            antialias: false,
            depth: true,
            stencil: false,
            premultipliedAlpha: true,
            failIfMajorPerformanceCaveat: false,
          },
        },
        {
          api: 'webgl1',
          contextName,
          antialias: false,
          attrs: { alpha: true, antialias: false },
        },
      );
    }
  }

  const errors: string[] = [];
  for (const attempt of attempts) {
    let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext(attempt.contextName, attempt.attrs) as
        | WebGLRenderingContext
        | WebGL2RenderingContext
        | null;
    } catch (err) {
      errors.push(`${attempt.contextName}(aa=${attempt.antialias}): ${String(err)}`);
      continue;
    }
    if (!gl || gl.isContextLost()) {
      errors.push(`${attempt.contextName}(aa=${attempt.antialias}): null`);
      continue;
    }

    try {
      const renderer = new THREE.WebGLRenderer({
        canvas,
        context: gl as WebGLRenderingContext,
        antialias: attempt.antialias,
        alpha: true,
        depth: true,
        stencil: false,
        premultipliedAlpha: true,
        powerPreference: 'low-power',
      });
      let glVer = 'unknown';
      let glRen = 'unknown';
      try {
        glVer = String(gl.getParameter(gl.VERSION) || 'unknown');
        glRen = String(gl.getParameter(gl.RENDERER) || 'unknown');
      } catch {
        // Ignore restricted GL parameter reads
      }
      console.info(
        `[KuroCat-3D] initialized: api=${attempt.api} aa=${attempt.antialias} rev=${THREE.REVISION} version=${glVer} renderer=${glRen}`,
      );
      return renderer;
    } catch (err) {
      errors.push(`${attempt.contextName}(aa=${attempt.antialias}) renderer: ${String(err)}`);
    }
  }

  throw new Error(`WebGL unavailable (${errors.slice(0, 6).join('; ')})`);
}

/**
 * Original KuroCat 3D Engine:
 * Sculpted directly from KuroCat's iconic continuous BODY_SLICES mochi-pear silhouette
 * (NO KeyCat white sticker rim, NO bobblehead neck seam, NO tall KeyCat ears, NO wired mouse).
 */
export class KuroCatEngine3D {
  public showKeyBubbles = true;
  public privacyMode = false;

  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly desk: KeyboardAndMouse3D;
  private readonly furSystem = new FurShaderSystem();

  private readonly catRoot = new THREE.Group();
  private readonly homePos = new THREE.Vector3(0.02, 0, -0.02);
  private readonly capGeoStart = createCapGeometry(0);
  private readonly capGeoEnd = createCapGeometry(1);
  private bodyGeo: THREE.LatheGeometry;
  private earGeo: THREE.BufferGeometry;
  private disposed = false;
  private readonly bodyMesh: THREE.Mesh;
  private outlineSamplePts: THREE.Vector3[];
  private currentContour: CatContourResolved = resolveCatContour(null);
  private lastContourKey = '';
  private tailFluffy = false;
  private tailHidden = false;
  private tailStyle: 'classic' | 'plume' = 'classic';
  private eyeEyeliner = false;
  private cheekTuftsGeo!: THREE.BufferGeometry;
  private cheekTuftsMesh!: THREE.Mesh;
  private neckRuffGeo!: THREE.BufferGeometry;
  private neckRuffMesh!: THREE.Mesh;
  private earMountX = 0.295;
  private earMountY = 0.255;
  private earMountZ = -0.015;
  private earBaseTilt = 0.06;
  private earBaseScale = 1.0;
  private eyePatchRx = EYE_MAX_RX;
  private eyePatchRy = EYE_MAX_RY;
  private noseBaseY = -0.042;
  private mouthEnabled = true;
  private whiskerMesh!: THREE.Mesh;
  private eyebrowMesh!: THREE.Mesh;
  private noseMesh!: THREE.Mesh;
  private mouthTube!: TaperTube3D;
  private blepMesh!: THREE.Mesh;
  private readonly eyebrowMat = new THREE.MeshBasicMaterial({
    color: '#4a3d35',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly blepMat = new THREE.MeshBasicMaterial({
    color: '#f489a0',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  private readonly yawnGroup = new THREE.Group();
  private readonly yowlGroup = new THREE.Group();
  private readonly yowlFangsGroup = new THREE.Group();
  private noseRimMesh!: THREE.Mesh;
  private earsHidden = false;
  private readonly lickTongueMesh!: THREE.Mesh;
  private readonly catShadow!: THREE.Mesh;
  private readonly hindPaws: Array<{ mesh: THREE.Mesh; baseX: number; baseY: number; baseZ: number }> = [];
  private readonly tailHitMeshes: THREE.Object3D[] = [];

  // Head mount tracks exact head pivot inside the continuous one-piece body mesh
  private readonly headMount = new THREE.Group();
  private readonly headsetGroup = new THREE.Group();
  private readonly headsetShaderMats: THREE.ShaderMaterial[] = [];
  private readonly headsetLedMat = new THREE.MeshBasicMaterial({ color: '#d4f53d' });
  private readonly headsetMicLedMat = new THREE.MeshBasicMaterial({ color: '#52f7d4' });
  private readonly sHeadset = new Spring1D(0, 5.4, 0.70);
  private headsetOn = false;
  private readonly collarGroup = new THREE.Group();
  private readonly collarMat: THREE.MeshBasicMaterial;
  private readonly bellGroup = new THREE.Group();
  private readonly collarY = 1.32;
  private readonly collarR: number;
  private readonly nameTag3d: CatNameTag3D;
  private plushFurConfig: PlushFurConfig | null = null;
  private readonly bodyPlushShells: THREE.Mesh[] = [];
  private readonly earPlushShells: THREE.Mesh[] = [];
  private redRibbonGroup: THREE.Group | null = null;
  private redRibbonMat: THREE.MeshBasicMaterial | null = null;
  private redRibbonTailPivot: THREE.Group | null = null;
  private redRibbonVisible = false;
  private ribbonSwayPhase = 0;

  private readonly ears: Array<{ group: THREE.Group; mesh: THREE.Mesh; s: -1 | 1; tilt: number }> = [];
  private readonly eyes: Array<{
    s: -1 | 1;
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    closedArc: THREE.Mesh;
    closedArcTube: TaperTube3D;
    squintSlit: THREE.Mesh;
    squintSlitTube: TaperTube3D;
    happyArc: THREE.Mesh;
    happyArcTube: TaperTube3D;
    blush: THREE.Mesh;
  }> = [];
  private readonly faceGroup = new THREE.Group();

  // Shared materials updated on skin switch
  private readonly pawMat: THREE.ShaderMaterial;
  private readonly toeMat = new THREE.MeshBasicMaterial({ color: '#343640', depthTest: true });
  private readonly lidArcMat = new THREE.MeshBasicMaterial({
    color: '#d4f044',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly squintMat = new THREE.MeshBasicMaterial({
    color: '#d4f044',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly whiskerMat = new THREE.MeshBasicMaterial({
    color: '#d4d8e0',
    transparent: true,
    opacity: 0.62,
    depthTest: true,
    depthWrite: false,
  });
  private readonly noseMat = new THREE.MeshBasicMaterial({
    color: '#ee8e9e',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly noseRimMat = new THREE.MeshBasicMaterial({
    color: '#252932',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  private readonly mouthMat = new THREE.MeshBasicMaterial({
    color: '#5c524c',
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly blushMat = new THREE.MeshBasicMaterial({
    color: '#f4889e',
    map: makeBlushTexture(),
    transparent: true,
    opacity: 0,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  private readonly tuckLineMat = new THREE.MeshBasicMaterial({
    color: '#aeb4c0',
    transparent: true,
    opacity: 0.36,
    depthTest: true,
    depthWrite: false,
  });

  // Articulated sleek arms & graceful tail
  private readonly arms: Array<{
    s: -1 | 1;
    limb: SimpleLimb3D;
    paw: THREE.Mesh;
    tuckArc: THREE.Mesh;
    shoulderLocal: THREE.Vector3;
    shoulder: THREE.Vector3;
    c1: THREE.Vector3;
    c2: THREE.Vector3;
    hand: THREE.Vector3;
    mouseBlend: number;
  }> = [];
  private readonly tailLimb: SimpleLimb3D;
  private readonly tailCurve: THREE.CatmullRomCurve3;
  // Sleek graceful KuroCat tail curving smoothly out to the right & gently curling up at tip
  private readonly tailRestPts = [
    new THREE.Vector3(0.56, 0.24, -0.14),
    new THREE.Vector3(0.84, 0.16, -0.18),
    new THREE.Vector3(1.10, 0.24, -0.20),
    new THREE.Vector3(1.26, 0.42, -0.18),
    new THREE.Vector3(1.36, 0.56, -0.16),
    new THREE.Vector3(1.48, 0.62, -0.14),
  ];
  // Cozy low-curling plush Ragdoll brush tail (smooth open J-curve with lush tapered plume tip)
  private readonly tailPlumeRestPts = [
    new THREE.Vector3(0.50, 0.17, -0.14),
    new THREE.Vector3(0.76, 0.14, -0.15),
    new THREE.Vector3(1.01, 0.19, -0.13),
    new THREE.Vector3(1.20, 0.32, -0.10),
    new THREE.Vector3(1.31, 0.50, -0.07),
    new THREE.Vector3(1.33, 0.67, -0.05),
  ];
  private readonly tailSleepPts = [
    new THREE.Vector3(0.56, 0.12, -0.14),
    new THREE.Vector3(0.96, 0.10, 0.02),
    new THREE.Vector3(1.14, 0.10, 0.30),
    new THREE.Vector3(1.04, 0.10, 0.58),
    new THREE.Vector3(0.82, 0.10, 0.72),
    new THREE.Vector3(0.56, 0.10, 0.76),
  ];
  private readonly tailThumpPts = [
    new THREE.Vector3(0.56, 0.24, -0.14),
    new THREE.Vector3(0.84, 0.12, -0.12),
    new THREE.Vector3(1.08, 0.06, -0.02),
    new THREE.Vector3(1.26, 0.05, 0.10),
    new THREE.Vector3(1.42, 0.05, 0.18),
    new THREE.Vector3(1.56, 0.06, 0.22),
  ];
  private readonly tailStretchPts = [
    new THREE.Vector3(0.54, 0.28, -0.16),
    new THREE.Vector3(0.76, 0.56, -0.24),
    new THREE.Vector3(0.92, 0.92, -0.28),
    new THREE.Vector3(0.98, 1.24, -0.26),
    new THREE.Vector3(0.90, 1.46, -0.20),
    new THREE.Vector3(0.76, 1.54, -0.14),
  ];
  private readonly tailScruffPts = [
    new THREE.Vector3(0.50, 0.14, -0.16),
    new THREE.Vector3(0.68, -0.06, -0.18),
    new THREE.Vector3(0.78, -0.26, -0.16),
    new THREE.Vector3(0.82, -0.44, -0.12),
    new THREE.Vector3(0.76, -0.56, -0.06),
    new THREE.Vector3(0.66, -0.62, 0.0),
  ];
  private readonly tailRecoilPts = [
    new THREE.Vector3(0.52, 0.16, -0.12),
    new THREE.Vector3(0.68, 0.12, 0.04),
    new THREE.Vector3(0.72, 0.10, 0.22),
    new THREE.Vector3(0.62, 0.10, 0.36),
    new THREE.Vector3(0.46, 0.10, 0.42),
    new THREE.Vector3(0.32, 0.10, 0.42),
  ];

  private readonly angerSprite: THREE.Sprite;
  private readonly dizzyStars: THREE.Sprite[] = [];
  private readonly popups: Popup3D[] = [];
  private readonly fxList: Fx3D[] = [];
  private readonly petMeshes: THREE.Object3D[] = [];
  private readonly raycaster = new THREE.Raycaster();

  // 240Hz Springs
  private readonly sShift = new Spring1D(0, 1.85, 0.72);
  private readonly sHunch = new Spring1D(0, 1.75, 0.78);
  private readonly sMouseLean = new Spring1D(0, 2.4, 0.78);
  private readonly sSquash = new Spring1D(0, 2.3, 0.54);
  private readonly sYaw = new Spring1D(0, 2.8, 0.72);
  private readonly sPitch = new Spring1D(-0.04, 2.6, 0.70);
  private readonly sRoll = new Spring1D(0, 2.4, 0.62);
  private readonly sGazeX = new Spring1D(0, 9.2, 0.94);
  private readonly sGazeY = new Spring1D(0, 9.2, 0.94);
  private readonly sEars = new Spring1D(0, 5.2, 0.36);
  private readonly sCross = new Spring1D(0, 1.8, 0.88);
  private readonly sCurious = new Spring1D(0, 3.6, 0.74);
  private readonly sDeskHop = new Spring1D(0, 9.2, 0.34);
  private readonly sScruff = new Spring1D(0, 5.0, 0.72);
  private readonly sScruffSwing = new Spring1D(0, 2.9, 0.24);
  private readonly sTailRecoil = new Spring1D(0, 7.6, 0.42);
  private readonly sPeek = new Spring1D(0, 4.4, 0.72);
  private readonly sPeekHover = new Spring1D(0, 5.8, 0.74);

  // Turntable 360° orbit camera springs (0 = iconic KuroCat elevated front angle)
  private orbitAzimuthTarget = 0;
  private orbitElevTarget = 24.5;
  private readonly sOrbitAz = new Spring1D(0, 4.2, 0.86);
  private readonly sOrbitEl = new Spring1D(24.5, 4.2, 0.86);
  private readonly camAnchor = new THREE.Vector3(0.06, 0.82, 0.36);

  // State machine
  private currentSkin: CatSkinConfig | null = null;
  private privacyTypingAt = -Infinity;
  private currentPalette: FurPalette3D | null = null;
  private renderStyle: RenderStyle3D = '3d';
  private collarId: CollarColorId = 'none';
  private chromaKeyBg: string | null = null;
  private embedded = false;
  private renderScale = 1.0;
  private tailKeyMode: TailKeyMode = 'smart';
  private tailKeyIdSet = new Set<string>(DEFAULT_TAIL_KEY_IDS);
  private bend = { x: 0, z: 0, squash: 0, bellySwell: 0 };
  private headRot = { pitch: -0.04, yaw: 0, roll: 0 };

  private paws: { L: PawTrack3D; R: PawTrack3D };
  private tailTap = {
    keyId: null as string | null,
    t0: -100,
    dur: 0.17,
    from: 0,
    down: false,
    landAt: -100,
    reach: 0,
    hover: 0.12,
    tip: new THREE.Vector3(),
  };

  private rafId: number | null = null;
  private idleTimer: number | null = null;
  private isIdlePacing = false;
  private running = false;
  private displaySleeping = false;
  private deepSleepSinceMs = 0;
  private deepSleepFrozen = false;
  private lastFrameMs = 0;
  private nextActiveFrameMs = 0;
  private directRafMs: number | null = null;
  private refreshMs = 1000 / 60;
  private gameActive = false;
  private lastCamKey = '';
  private elapsed = 0;
  private lastInput = 0;
  private lastKey = -100;
  private lastRealKey = -100;
  private lastKeySynthetic = false;
  private lastMouse = -100;
  private lastMouseNX = 0.5;
  private lastMouseNY = 0.5;
  private hasGlobalScreenCursor = false;
  private eyeGazeMode: 'screen' | 'window' = 'screen';
  private screenGazeAnchor: ScreenGazeAnchorPoint | null = null;
  private cursorOverCat = false;
  private lastCursorRelX = 0.49;
  private lastCursorRelY = 0.37;
  private leftMouseDown = false;
  private rightMouseDown = false;
  private cursorNdc = new THREE.Vector2(0, 0);
  private cursorActiveAt = -100;
  private pointerSamples: Array<{ t: number; dist: number }> = [];
  private lastSampleX: number | null = null;
  private lastSampleY: number | null = null;
  private lastSampleT = -100;

  private petting = false;
  private petUntil = -100;
  private petX = 0;
  private rub = 0;
  private petStrokePrevX: number | null = null;
  private petStrokePrevY: number | null = null;
  private petStrokeDirX = 0;
  private petStrokeDirY = 0;
  private petStrokeTravel = 0;
  private petStrokeCount = 0;
  private petStrokeLastT = -100;
  private squintAmt = 0;
  private asleep = false;
  private sleepAmt = 0;
  private wakeAt = -100;
  private nextBlink = 2.8;
  private nextZ = 0;
  private agentThinking = false;
  private thinkAmt = 0;
  private thinkPhase = 0;
  private nextThinkFx = 0;
  private privacyClose = 0;

  private strokes: number[] = [];
  private excite = 0;
  private tailPhase = 0;
  private annoy = 0;
  private lastPoke = -100;
  private isCross = false;
  private crossSince = -100;
  private crossCooldownUntil = -100;
  private crossHuffDir: -1 | 1 = -1;
  private thumpPhase = 0;
  private thumpLift = 0;
  private thumpLash = 0;
  private lastSlam = -100;
  private curiousUntil = -100;
  private idleAct: IdleAct3D | null = null;
  private nextIdleAct = 4.5;

  // Rich idle vignettes + interactive states (3D parity with 2D!)
  private dozeLidClose = 0;
  private dozeNod = 0;
  private dozeJoltFired = false;
  private yawnAmt = 0;
  private stretchAmt = 0;
  private groomAmt = 0;
  private groomLickAmt = 0;
  private groomEarPressL = 0;
  private groomEarPressR = 0;
  private groomSparkleFired = false;
  private kneadAmt = 0;
  private kneadPhase = 0;
  private hadHeartyPet = false;
  private petEndedAt = -100;
  private yawnDoneThisIdle = false;
  private dozeDoneThisIdle = false;

  private isDragging = false;
  private scruffDemoUntil = -100;
  private scruffAmt = 0;
  private scruffSwing = 0;
  private scruffDragVelX = 0;
  private dizzyUntil = -100;
  private dizzyAmt = 0;
  private dizzyPhase = 0;
  private dizzyWobblePhase = 0;
  private dizzyStarPhase = 0;
  private lastDizzySfxAt = -100;
  private scruffShakeXDir: -1 | 0 | 1 = 0;
  private scruffShakeXOpp = 0;
  private scruffShakeXTimes: number[] = [];
  private scruffShakeYDir: -1 | 0 | 1 = 0;
  private scruffShakeYOpp = 0;
  private scruffShakeYTimes: number[] = [];
  private scruffShakeLastAt = -100;
  private boopStartAt = -100;
  private boopUntil = -100;
  private boopAmt = 0;
  private boopCrossEye = 0;
  private boopSneezeFired = false;
  private boopShake = 0;
  private chinUntil = -100;
  private chinAmt = 0;
  private nextHeartAt = 0;
  private tailRecoil = 0;
  private tailGlanceUntil = -100;
  private tailGlanceAmt = 0;
  private tailPokeTimes: number[] = [];
  private tailLastPokeCurve: THREE.CatmullRomCurve3 | null = null;
  private tailLastPokeAt = -100;
  private tailYowlStartAt = -100;
  private tailYowlAmt = 0;
  private tailYowlWidth = 1;

  // Screen-edge peek mode (cat hides desk & lower torso off-edge, peeking ONLY its head & gripping paws!)
  private peekEdge: PeekEdge = 'none';
  private peekPreviewEdge: PeekEdge = 'none';
  private peekVisualEdge: 'left' | 'right' = 'left';
  private peekAmt = 0;
  private peekHover = 0;
  private peekHoveredNow = false;

  private readonly tmpV1 = new THREE.Vector3();
  private readonly tmpV2 = new THREE.Vector3();
  private readonly tmpV3 = new THREE.Vector3();
  private readonly tmpVec2 = new THREE.Vector2();
  private readonly tmpTailAttached = new THREE.Vector3();
  private readonly tmpTailLoose = new THREE.Vector3();
  private readonly tmpTailScratch = new THREE.Vector3();
  private readonly tmpTailPath = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];
  private readonly tmpPawLocal = new THREE.Vector3();
  private readonly tmpPawQuatBase = new THREE.Quaternion();
  private readonly tmpPawQuatPriv = new THREE.Quaternion();
  private readonly tmpPawEuler = new THREE.Euler();
  private readonly tmpArmOff = new THREE.Vector3();
  private readonly tmpFxPos = new THREE.Vector3();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpPeekC1 = new THREE.Vector3();
  private readonly tmpPeekC2 = new THREE.Vector3();
  private readonly tmpGpL = new THREE.Vector3();
  private readonly tmpGpR = new THREE.Vector3();
  private readonly tmpGpTail = new THREE.Vector3();
  private readonly gpTailTipSmooth = new THREE.Vector3();
  private gpTailReach = 0;
  private gpTailHasPos = false;
  private lastGamepadInput = -100;
  private gpLastButtons = 0;
  private gpLastLtActive = false;
  private gpLastRtActive = false;
  private gpStickX = 0;
  private gpStickY = 0;
  private gpInputLive = false;
  private fpsCap = 0;
  private sleepTrimSent = false;
  public onDeepSleep: (() => void) | null = null;
  public onInteractionSync: ((ev: PetInteractionEvent) => void) | null = null;
  public onTreatUpdate: ((status: TreatStatusSnapshot) => void) | null = null;

  // Interactive "喂猫条" (Churu squeeze-tube treat) 3D prop & 5-phase state machine
  private treatGroup = new THREE.Group();
  private treatPropBuilt = false;
  private treatBodyMesh!: THREE.Mesh;
  private treatNozzleMesh!: THREE.Mesh;
  private treatRolledMesh!: THREE.Mesh;
  private treatPureeMesh!: THREE.Mesh;
  private treatTailCharmGroup = new THREE.Group();
  private treatCharmChicken = new THREE.Group();
  private treatCharmFish = new THREE.Group();
  private treatCharmLobster = new THREE.Group();
  private treatLobsterClaws = new THREE.Group();
  private treatFishDorsal!: THREE.Mesh;
  private treatFishTailMat!: THREE.ShaderMaterial;
  private treatBodyMat!: THREE.ShaderMaterial;
  private treatPureeMat!: THREE.ShaderMaterial;
  private externalRenderHook: ((dt: number) => void) | null = null;
  private crownGroup: THREE.Group | null = null;
  private crownLoading = false;
  private crownVisible = false;
  // Lazy-built 3D knitting props & wearable handmade Santa Hat (v5.2.0)
  private knittingProps3d: KnittingProps3D | null = null;
  private santaHat3d: WearableSantaHat3D | null = null;
  private knittingPersisted: KnittingPersistedState = { ...DEFAULT_KNITTING_PERSISTED };
  private knittingActive = false;
  private knittingSessionSec = 0;
  private knittingFinishedThisIdle = false;
  private knittingTimeScale = 1;
  private knittingMaxSessionSec = KNITTING_MAX_SESSION_SECONDS;
  private knittingLastEmitMs = 0;
  private knitAmt = 0;
  private knitPhase = 0;
  private knitGlanceAmt = 0;
  private knitNextGlanceAt = 11.5;
  private knitGlanceUntil = -100;
  private santaHatPopUntil = -100;
  private readonly knitStitchCenter = new THREE.Vector3();
  private readonly knitYarnHome = new THREE.Vector3();
  private readonly knitYarnCtrl = new THREE.Vector3();
  public onKnittingChange:
    | ((snap: KnittingSnapshot, reason: 'start' | 'progress' | 'stop' | 'unlocked' | 'hat') => void)
    | null = null;
  private readonly treatPouchTexCache = new Map<TreatFlavor, THREE.CanvasTexture>();
  private readonly treatPureeTexCache = new Map<TreatFlavor, THREE.CanvasTexture>();
  // Pluggable 3D character adapters (Naiwa Frog — lazy-loaded on demand so cat users pay 0 JS/VRAM)
  private readonly customAdapters: Partial<Record<'naiwa', Character3DAdapter>> = {};
  private activeCustomAdapter: Character3DAdapter | null = null;
  private plazaCustomAdapter: Character3DAdapter | null = null;
  private plazaCustomSig = '';
  private plazaCustomLoadToken = 0;
  private plazaModulePromise: Promise<typeof import('./plazaCharacter3d')> | null = null;
  private naiwaIdleDisposeTimer: number | null = null;
  private naiwaModulePromise: Promise<typeof import('./naiwaCharacter3d')> | null = null;
  private readonly customAdapterLoading = new Set<'naiwa'>();
  private readonly customFrameState: Character3DFrameState = {
    elapsed: 0,
    dt: 1 / 60,
    rootPos: new THREE.Vector3(),
    rootRot: new THREE.Euler(),
    rootScale: 0.9,
    leftPawWorld: new THREE.Vector3(),
    rightPawWorld: new THREE.Vector3(),
    leftPawActive: false,
    rightPawActive: false,
    leftPawDown: false,
    rightPawDown: false,
    leftPawMode: 'rest',
    rightPawMode: 'rest',
    tailTargetWorld: new THREE.Vector3(),
    tailActive: false,
    tailReach: 0,
    lookX: 0,
    lookY: 0,
    blinkAmt: 0,
    happyAmt: 0,
    crossAmt: 0,
    curiousAmt: 0,
    sleepAmt: 0,
    privacyAmt: 0,
    petEnergy: 0,
    boopAmt: 0,
    chinAmt: 0,
    dizzyAmt: 0,
    scruffAmt: 0,
    scruffSwing: 0,
    peekEdge: 'none',
    peekAmt: 0,
    typingEnergy: 0,
    squash: 0,
    bodyBob: 0,
    mouseActive: false,
    mouseLeftDown: false,
    mouseRightDown: false,
    knitAmt: 0,
    knitPhase: 0,
    knitGlanceAmt: 0,
    thinkAmt: 0,
    thinkPhase: 0,
    renderStyle: '3d',
    skin: {
      id: 'black',
      name: '小黑猫',
      furColor: '#141314',
      eyeColorTop: '#d4f044',
    },
  };
  private treatActive = false;
  private treatFlavor: TreatFlavor = 'tuna';
  private treatPhase: TreatPhase = 'idle';
  private treatAmount = 1.0;
  private treatFedCount = 0;
  private treatAutoDemo = false;
  private treatAutoStartMs = 0;
  private treatSqueezing = false;
  private treatHasPointer = false;
  private treatPointerClientX = 0;
  private treatPointerClientY = 0;
  private treatNearTime = 0;
  private treatSwatUntil = -100;
  private treatSwatSide: -1 | 1 = 1;
  private treatAfterglowUntil = -100;
  private treatLickAmt = 0;
  private treatHugAmt = 0;
  private treatBlissAmt = 0;
  private treatImpatientAmt = 0;
  private treatPopScale = 0;
  private treatLickPhase = 0;
  private treatPawBouncePhase = 0;
  private treatSniffPhase = 0;
  private treatLastLickCycle = 0;
  private treatNextHeartAt = 0;
  private treatLastEmitMs = 0;
  private readonly treatPos = new THREE.Vector3(0.65, 1.32, 0.56);
  private readonly treatGoalPos = new THREE.Vector3(0.65, 1.32, 0.56);
  private readonly treatMouthWorld = new THREE.Vector3(0, 1.36, 0.25);
  private readonly treatDirVec = new THREE.Vector3(0.86, -0.42, 0.24).normalize();
  private readonly treatGripL = new THREE.Vector3();
  private readonly treatGripR = new THREE.Vector3();
  private readonly treatPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -0.56);
  private readonly treatHit = new THREE.Vector3();
  private readonly treatNdc = new THREE.Vector2();
  private readonly treatQuat = new THREE.Quaternion();
  private readonly treatXAxis = new THREE.Vector3(1, 0, 0);
  private readonly desktopStage?: HandoverStage;
  private stageViewActive = false;
  private readonly viewportSize = new THREE.Vector2();
  private film: {
    player: CastHandover;
    previous: CatSkinConfig;
    nextSkin: CatSkinConfig;
    visible: boolean;
    yowled: boolean;
  } | null = null;
  private handoverCoalesceTimer: number | null = null;
  private pendingHandoverFrom: CatSkinConfig | null = null;
  private pendingHandoverTarget: CatSkinConfig | null = null;
  private readonly handleContextRestored = (): void => {
    this.applyChromaKeyState();
    this.wakeRendering();
  };

  constructor(canvas: HTMLCanvasElement, options?: { embedded?: boolean; stageHost?: HandoverStageHost }) {
    this.canvas = canvas;
    this.embedded = Boolean(options?.embedded);
    if (!this.embedded && options?.stageHost) {
      this.desktopStage = new HandoverStage(options.stageHost, canvas, () => {
        if (!this.disposed) this.resize();
      });
    }
    this.renderer = createResilientWebGLRenderer(canvas);
    this.renderer.setPixelRatio(Math.min(1.25, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.localClippingEnabled = true;

    this.camera = new THREE.PerspectiveCamera(22, 1.35, 0.1, 100);
    this.desk = new KeyboardAndMouse3D(this.scene);
    this.desk.setGamepadHome(this.homePos.x, this.homePos.z + 0.98);
    this.pawMat = this.furSystem.createMaterial('PAW');

    // 1) Original KuroCat Continuous One-Piece Mochi-Pear Silhouette (exact BODY_SLICES proportions!)
    this.catRoot.position.copy(this.homePos);
    this.catRoot.scale.setScalar(0.90);
    this.scene.add(this.catRoot);

    // Soft studio contact shadow underneath the plush sitting body
    this.catShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(2.15, 1.75),
      new THREE.MeshBasicMaterial({
        map: makeSoftShadowTex(),
        transparent: true,
        depthWrite: false,
        opacity: 0.78,
      }),
    );
    this.catShadow.rotation.order = 'ZYX';
    this.catShadow.rotation.set(-Math.PI / 2, 0, 0);
    this.catShadow.position.set(0, 0.003, 0.02);
    this.catRoot.add(this.catShadow);

    // Exact measured KuroCat BODY_SLICES (forehead 49 -> cheeks 60 -> plush neck 52 -> chest 62 -> belly 70 -> thighs 73 -> base 46)
    const bodyCurve = new THREE.CatmullRomCurve3(
      [
        [0.0, 0.0],
        [0.46, 0.006],
        [0.60, 0.06],
        [0.74, 0.19],
        [0.80, 0.43], // widest soft thighs!
        [0.76, 0.67], // plump belly
        [0.68, 0.91], // mid chest
        [0.60, 1.12], // upper chest
        [0.57, 1.32], // gentle plush neck (NO skinny KeyCat neck!)
        [0.65, 1.50], // chubby cheeks widest
        [0.61, 1.69], // eye line
        [0.52, 1.87], // forehead
        [0.34, 1.948], // crown shoulder
        [0.0, BODY_H], // smooth rounded crown peak
      ].map(([r, y]) => new THREE.Vector3(r, y, 0)),
      false,
      'centripetal',
    );
    this.outlineSamplePts = bodyCurve.getSpacedPoints(360);
    const profile = bodyCurve
      .getSpacedPoints(48)
      .map((q) => new THREE.Vector2(Math.max(0, q.x), q.y));
    profile[0].x = 0;
    profile[profile.length - 1].x = 0;

    this.bodyGeo = new THREE.LatheGeometry(profile, 56);
    // Bake Z_SCALE directly into geometry so 3D head-tilt vertex rotation has ZERO ellipse distortion!
    const bPos = this.bodyGeo.attributes.position;
    for (let i = 0; i < bPos.count; i++) {
      bPos.setZ(i, bPos.getZ(i) * Z_SCALE);
    }
    this.bodyGeo.computeVertexNormals();
    this.bodyGeo.setAttribute('rest', this.bodyGeo.attributes.position.clone());

    this.bodyMesh = new THREE.Mesh(this.bodyGeo, this.furSystem.createMaterial('CAT_BODY'));
    this.bodyMesh.frustumCulled = false;
    this.catRoot.add(this.bodyMesh);
    this.petMeshes.push(this.bodyMesh);

    // 2) Subtle Grounded Side Hind Paws tucked cleanly beside lower thighs (dangle softly when scruffed!)
    const pawGeo = this.makePlushPawGeo();
    for (const s of [-1, 1] as const) {
      const hp = new THREE.Mesh(pawGeo, this.pawMat);
      hp.scale.set(0.185, 0.11, 0.165);
      const bx = s * 0.56;
      const by = 0.065;
      const bz = 0.34;
      hp.position.set(bx, by, bz);
      hp.rotation.y = s * 0.24;
      this.catRoot.add(hp);
      this.hindPaws.push({ mesh: hp, baseX: bx, baseY: by, baseZ: bz });
    }

    // 3) Optional 3D Collar + Swinging Gold Bell (off by default to stay 100% pure original KuroCat!)
    this.collarR = this.radiusAtY(this.collarY);
    const COLLAR_LIFT = 0.055;
    this.collarMat = withTowardEye(
      new THREE.MeshBasicMaterial({ color: '#d9483b' }),
      COLLAR_LIFT,
    ) as THREE.MeshBasicMaterial;
    const bellMat = withTowardEye(new THREE.MeshBasicMaterial({ color: '#edb938' }), COLLAR_LIFT);
    const band = createCleanLimb(this.collarGroup, {
      segments: 38,
      radial: 8,
      fill: this.collarMat,
      capGeoStart: this.capGeoStart,
      capGeoEnd: this.capGeoEnd,
      order: 2,
    });
    band.update(
      (t, out) => {
        const a = mix(-1.35, 1.35, t);
        out.set(
          Math.sin(a) * (this.collarR + 0.012),
          0.012 * (1 - Math.cos(a)),
          Math.cos(a) * (this.collarR + 0.012) * Z_SCALE,
        );
      },
      (t) => 0.032 * (0.28 + 0.72 * smoothstep(0, 0.22, Math.min(t, 1 - t))),
    );
    {
      const RB = 0.068;
      const ball = new THREE.Mesh(new THREE.SphereGeometry(RB, 20, 14), bellMat);
      const makeDecal = (color: string) =>
        withTowardEye(new THREE.MeshBasicMaterial({ color, depthTest: false }), COLLAR_LIFT + 0.01);
      const slit = new THREE.Mesh(new THREE.PlaneGeometry(0.068, 0.012), makeDecal('#1d1d1b'));
      slit.position.set(0, -0.020, Math.sqrt(RB * RB - 0.02 * 0.02) + 0.002);
      slit.rotation.x = -0.33;
      const glint = new THREE.Mesh(new THREE.CircleGeometry(0.014, 12), makeDecal('#fff6d8'));
      glint.position.set(-0.020, 0.022, Math.sqrt(RB * RB - 0.02 * 0.02 - 0.022 * 0.022) + 0.002);
      glint.rotation.set(-0.35, -0.35, 0);
      const loop = new THREE.Mesh(
        new THREE.TorusGeometry(0.019, 0.006, 8, 16),
        withTowardEye(new THREE.MeshBasicMaterial({ color: '#1d1d1b' }), COLLAR_LIFT),
      );
      loop.position.y = RB + 0.009;
      const hang = new THREE.Group();
      hang.position.y = -(RB + 0.016);
      hang.add(ball, slit, glint, loop);
      this.bellGroup.add(hang);
      this.bellGroup.position.set(0, -0.012, (this.collarR + 0.044) * Z_SCALE);
    }
    this.collarGroup.add(this.bellGroup);
    this.collarGroup.visible = false;
    this.catRoot.add(this.collarGroup);

    // 3b) Optional Customizable 3D Cat Collar Name Tag
    this.nameTag3d = new CatNameTag3D(this.collarR);
    this.catRoot.add(this.nameTag3d.collarTagRoot);

    // 4) Head Mount (tracks exact head center y=HEAD_CY inside continuous body mesh!)
    this.headMount.position.set(0, HEAD_CY, 0);
    this.catRoot.add(this.headMount);

    // 5) Compact Rounded KuroCat 3D Ears (snug, slightly upright triangular cat tips; dynamically reshaped per earShape!)
    this.earGeo = this.buildEarGeometry('cat');
    for (const s of [-1, 1] as const) {
      const g = new THREE.Group();
      g.position.set(s * 0.295, 0.255, -0.015);
      g.rotation.set(-0.06, 0, -s * 0.06);
      g.scale.set(1.0, 1.04, 1.0);
      const mesh = new THREE.Mesh(this.earGeo, this.furSystem.createMaterial('EAR', s));
      mesh.scale.set(1, 1, 0.56);
      g.add(mesh);
      this.headMount.add(g);
      this.ears.push({ group: g, mesh, s, tilt: 0.06 });
      this.petMeshes.push(mesh);
    }

    // 5b) Sculpted Layered Cheek Fluff + Fluffy Chest/Neck Ruff (for chibi Ragdoll / Yuumi faceShape)
    this.cheekTuftsGeo = this.buildYuumiCheekTuftsGeometry(1.01);
    this.cheekTuftsMesh = new THREE.Mesh(this.cheekTuftsGeo, this.furSystem.createMaterial('CAT_BODY'));
    this.cheekTuftsMesh.visible = false;
    this.headMount.add(this.cheekTuftsMesh);
    this.petMeshes.push(this.cheekTuftsMesh);

    this.neckRuffGeo = this.buildYuumiNeckRuffGeometry(1.01, 1.0);
    this.neckRuffMesh = new THREE.Mesh(this.neckRuffGeo, this.furSystem.createMaterial('CAT_BODY'));
    this.neckRuffMesh.visible = false;
    this.catRoot.add(this.neckRuffMesh);
    this.petMeshes.push(this.neckRuffMesh);

    // 6) Curved Surface-Conforming KuroCat Eyes + Petting Lazy Slits + Closed Sleep Arcs + Soft Blush
    for (const s of [-1, 1] as const) {
      const lx = s * 0.232;
      const ly = 0.105; // headMount local -> world y = 1.665 (exact KuroCat eye line!)

      const eyeGeo = this.makeCurvedFacePatchGeo(lx, ly, EYE_MAX_RX, EYE_MAX_RY, 0.024, 20);
      const eyeMat = createEyeShaderMaterial(s);
      const eyeMesh = new THREE.Mesh(eyeGeo, eyeMat);
      eyeMesh.renderOrder = 10;

      // Gentle U-shaped closed arc for sleep / password privacy / blink
      const closedArc = new TaperTube3D(18, 6, this.lidArcMat, 14);
      closedArc.update(
        (t, out) => {
          const x = lx + mix(-0.132, 0.132, t);
          const y = ly - 0.042 * Math.sin(t * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.028);
        },
        (t) => 0.012 + 0.005 * Math.sin(t * Math.PI),
      );
      closedArc.mesh.visible = false;

      // Original KuroCat sleek thin lazy-slanted horizontal squint slits when petting!
      const squintSlit = new TaperTube3D(18, 6, this.squintMat, 14);
      squintSlit.update(
        (t, out) => {
          const x = lx + mix(-0.132, 0.132, t);
          const y = ly - 0.012 * Math.sin(t * Math.PI) - s * (t - 0.5) * 0.016;
          out.set(x, y, this.surfaceZ(x, y) + 0.028);
        },
        (t) => 0.011 + 0.004 * Math.sin(t * Math.PI),
      );
      squintSlit.mesh.visible = false;

      // Cozy upturned happy curved arc (◠) for yawn, stretch & chin-scratch bliss!
      const happyArc = new TaperTube3D(18, 6, this.lidArcMat, 14);
      happyArc.update(
        (t, out) => {
          const x = lx + mix(-0.128, 0.128, t);
          const y = ly - 0.014 + 0.050 * Math.sin(t * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.028);
        },
        (t) => 0.012 + 0.005 * Math.sin(t * Math.PI),
      );
      happyArc.mesh.visible = false;

      const blushGeo = this.makeCurvedFacePatchGeo(lx + s * 0.06, ly - 0.155, 0.10, 0.056, 0.016, 8);
      const blush = new THREE.Mesh(blushGeo, this.blushMat);
      blush.renderOrder = 9;
      blush.visible = false;

      this.headMount.add(blush, eyeMesh, closedArc.mesh, squintSlit.mesh, happyArc.mesh);
      this.eyes.push({
        s,
        mesh: eyeMesh,
        mat: eyeMat,
        closedArc: closedArc.mesh,
        closedArcTube: closedArc,
        squintSlit: squintSlit.mesh,
        squintSlitTube: squintSlit,
        happyArc: happyArc.mesh,
        happyArcTube: happyArc,
        blush,
      });
    }

    // 7) Dainty Short KuroCat Cheek Whiskers + Optional Sculpted Eyebrows (1 static draw call each!)
    this.whiskerMesh = new THREE.Mesh(this.buildWhiskersGeometry(), this.whiskerMat);
    this.whiskerMesh.renderOrder = 12;
    this.eyebrowMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.eyebrowMat);
    this.eyebrowMesh.renderOrder = 13;
    this.eyebrowMesh.visible = false;
    this.headMount.add(this.whiskerMesh, this.eyebrowMesh);

    // 8) Delicate 3D Nose, Sculpted Mouth & Optional Blep Tongue
    {
      const NY = -0.042;
      this.noseMesh = new THREE.Mesh(this.buildNoseGeometry('cat', 1.0), this.noseMat);
      this.noseMesh.position.set(0, NY, this.surfaceZ(0, NY) + 0.024);
      this.noseMesh.renderOrder = 12;
      // Subtle dark charcoal nose outline rim for Silver Shaded British Shorthair ("砖红描边黑框鼻")
      this.noseRimMesh = new THREE.Mesh(this.noseMesh.geometry, this.noseRimMat);
      this.noseRimMesh.position.set(0, 0.001, -0.0025);
      this.noseRimMesh.scale.set(1.26, 1.30, 1);
      this.noseRimMesh.renderOrder = 11;
      this.noseRimMesh.visible = false;
      this.noseMesh.add(this.noseRimMesh);

      this.mouthTube = new TaperTube3D(24, 4, this.mouthMat, 12);
      this.updateMouthTube('w', 1.0, NY, 0.0);

      const blepShape = new THREE.Shape();
      blepShape.moveTo(-0.024, 0.0);
      blepShape.bezierCurveTo(-0.028, -0.052, 0.028, -0.052, 0.024, 0.0);
      blepShape.closePath();
      this.blepMesh = new THREE.Mesh(new THREE.ShapeGeometry(blepShape, 10), this.blepMat);
      this.blepMesh.position.set(0, NY - 0.036, this.surfaceZ(0, NY - 0.046) + 0.022);
      this.blepMesh.renderOrder = 11;
      this.blepMesh.visible = false;

      this.faceGroup.add(this.noseMesh, this.mouthTube.mesh, this.blepMesh);
      this.headMount.add(this.faceGroup);

      // 8a) Expressive 3D Yawn Mouth (cat "ω" upper lip anchored strictly BELOW nose + soft rounded jaw & nested pink tongue!)
      const yawnY = -0.092;
      const yawnZ = Math.max(this.surfaceZ(0, yawnY), this.surfaceZ(0, yawnY - 0.06)) + 0.030;
      const yawnShape = new THREE.Shape();
      yawnShape.moveTo(0, -0.008);
      yawnShape.quadraticCurveTo(0.036, 0.005, 0.068, -0.014);
      yawnShape.bezierCurveTo(0.082, -0.048, 0.058, -0.104, 0, -0.104);
      yawnShape.bezierCurveTo(-0.058, -0.104, -0.082, -0.048, -0.068, -0.014);
      yawnShape.quadraticCurveTo(-0.036, 0.005, 0, -0.008);
      const yawnOuter = new THREE.Mesh(
        new THREE.ShapeGeometry(yawnShape, 18),
        new THREE.MeshBasicMaterial({
          color: '#6d2c3e',
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -3,
        }),
      );
      yawnOuter.renderOrder = 15;

      const tongueShape = new THREE.Shape();
      tongueShape.moveTo(-0.046, -0.064);
      tongueShape.quadraticCurveTo(0, -0.045, 0.046, -0.064);
      tongueShape.bezierCurveTo(0.042, -0.097, -0.042, -0.097, -0.046, -0.064);
      const yawnTongue = new THREE.Mesh(
        new THREE.ShapeGeometry(tongueShape, 14),
        new THREE.MeshBasicMaterial({
          color: '#ff9bb3',
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        }),
      );
      yawnTongue.position.set(0, 0, 0.004);
      yawnTongue.renderOrder = 16;
      this.yawnGroup.add(yawnOuter, yawnTongue);
      this.yawnGroup.position.set(0, yawnY, yawnZ);
      this.yawnGroup.rotation.x = 0.14;
      this.yawnGroup.visible = false;
      this.headMount.add(this.yawnGroup);

      // 8b) Expressive 3D Cat Yowl Mouth ("老吴~" angry meow — plush feline "ω" upper muzzle lip, tapered rounded lower jaw & nested pink tongue!)
      const yowlShape = new THREE.Shape();
      yowlShape.moveTo(0, -0.009);
      yowlShape.quadraticCurveTo(0.032, 0.004, 0.062, -0.014);
      yowlShape.bezierCurveTo(0.072, -0.044, 0.048, -0.094, 0, -0.094);
      yowlShape.bezierCurveTo(-0.048, -0.094, -0.072, -0.044, -0.062, -0.014);
      yowlShape.quadraticCurveTo(-0.032, 0.004, 0, -0.009);
      const yowlOuter = new THREE.Mesh(
        new THREE.ShapeGeometry(yowlShape, 18),
        new THREE.MeshBasicMaterial({
          color: '#632234',
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        }),
      );
      yowlOuter.renderOrder = 16;

      const yowlTongueShape = new THREE.Shape();
      yowlTongueShape.moveTo(-0.039, -0.056);
      yowlTongueShape.quadraticCurveTo(0, -0.040, 0.039, -0.056);
      yowlTongueShape.bezierCurveTo(0.035, -0.088, -0.035, -0.088, -0.039, -0.056);
      const yowlTongue = new THREE.Mesh(
        new THREE.ShapeGeometry(yowlTongueShape, 14),
        new THREE.MeshBasicMaterial({
          color: '#ff8fa8',
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -5,
          polygonOffsetUnits: -5,
        }),
      );
      yowlTongue.position.set(0, 0, 0.004);
      yowlTongue.renderOrder = 17;
      // Crisp tiny upper & lower feline fangs inside yowl mouth (enabled on Round-Headed Maodie for iconic "哈！" hiss!)
      const fangMat = new THREE.MeshBasicMaterial({
        color: '#fffef8',
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -5,
      });
      for (const fs of [-1, 1] as const) {
        const uShape = new THREE.Shape();
        uShape.moveTo(-0.010, 0.0);
        uShape.lineTo(0.010, 0.0);
        uShape.lineTo(0.0, -0.028);
        uShape.closePath();
        const uFang = new THREE.Mesh(new THREE.ShapeGeometry(uShape, 4), fangMat);
        uFang.position.set(fs * 0.028, -0.008, 0.005);
        uFang.renderOrder = 18;
        this.yowlFangsGroup.add(uFang);

        const lShape = new THREE.Shape();
        lShape.moveTo(-0.008, 0.0);
        lShape.lineTo(0.008, 0.0);
        lShape.lineTo(0.0, 0.020);
        lShape.closePath();
        const lFang = new THREE.Mesh(new THREE.ShapeGeometry(lShape, 4), fangMat);
        lFang.position.set(fs * 0.022, -0.082, 0.005);
        lFang.renderOrder = 18;
        this.yowlFangsGroup.add(lFang);
      }
      this.yowlFangsGroup.visible = false;
      this.yowlGroup.add(yowlOuter, yowlTongue, this.yowlFangsGroup);
      this.yowlGroup.position.set(0, yawnY, yawnZ + 0.001);
      this.yowlGroup.rotation.x = 0.14;
      this.yowlGroup.visible = false;
      this.headMount.add(this.yowlGroup);

      this.lickTongueMesh = new THREE.Mesh(
        new THREE.CircleGeometry(0.040, 16),
        new THREE.MeshBasicMaterial({
          color: '#ff9bb3',
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
        }),
      );
      this.lickTongueMesh.scale.set(0.88, 1.08, 1);
      this.lickTongueMesh.position.set(0, -0.112, this.surfaceZ(0, -0.112) + 0.032);
      this.lickTongueMesh.renderOrder = 16;
      this.lickTongueMesh.visible = false;
      this.headMount.add(this.lickTongueMesh);
    }

    // 8b) Sculpted 3D Gaming Headset (auto-equipped on PC game detection or manual toggle!)
    this.buildGamingHeadset();

    // 9) Graceful Tapered 3D KuroCat Tail (ZERO white border!)
    this.tailCurve = new THREE.CatmullRomCurve3(
      this.tailRestPts.map((q) => q.clone()),
      false,
      'catmullrom',
      0.5,
    );
    this.tailLimb = createCleanLimb(this.scene, {
      segments: 28,
      radial: 14,
      fill: this.furSystem.createMaterial('TAIL'),
      capGeoStart: this.capGeoStart,
      capGeoEnd: this.capGeoEnd,
      capStart: false,
    });
    this.tailHitMeshes.push(this.tailLimb.fill.mesh, ...this.tailLimb.caps);

    // 10) Sleek Unified KuroCat Arms + Soft Sculpted Plush Paws (tuck neatly onto front belly when idle!)
    const singleToeGeo = new THREE.PlaneGeometry(0.024, 0.28);
    singleToeGeo.rotateX(-Math.PI / 2);
    const mergedToesGeo = mergeStaticGeometries([
      { geo: singleToeGeo, matrix: new THREE.Matrix4().makeTranslation(-0.28, 0.68, 0.70) },
      { geo: singleToeGeo, matrix: new THREE.Matrix4().makeTranslation(0.28, 0.68, 0.70) },
    ]);
    singleToeGeo.dispose();

    for (const s of [-1, 1] as const) {
      const limb = createCleanLimb(this.scene, {
        segments: 20,
        radial: 12,
        fill: this.furSystem.createMaterial('ARM', s),
        capGeoStart: this.capGeoStart,
        capGeoEnd: this.capGeoEnd,
        order: 18,
        capStart: false,
      });
      const paw = new THREE.Mesh(pawGeo, this.pawMat);
      paw.renderOrder = 20;
      const toes = new THREE.Mesh(mergedToesGeo, this.toeMat);
      toes.renderOrder = 21;
      paw.add(toes);

      const tuckArc = new THREE.Mesh();
      tuckArc.visible = false;
      this.scene.add(paw);
      this.arms.push({
        s,
        limb,
        paw,
        tuckArc,
        // Seated front-chest shoulder blending smoothly into torso (slides outward along ribcage when reaching)
        shoulderLocal: new THREE.Vector3(s * 0.35, 0.86, 0.38),
        shoulder: new THREE.Vector3(),
        c1: new THREE.Vector3(),
        c2: new THREE.Vector3(),
        hand: new THREE.Vector3(),
        mouseBlend: 0,
      });
    }

    const mkTrack = (side: -1 | 1): PawTrack3D => {
      const pos = new THREE.Vector3(side * 0.28, 0.34, 0.62);
      return {
        side,
        pos,
        from: pos.clone(),
        last: pos.clone(),
        spring: new Spring3D(pos, 3.6, 0.78),
        keyId: null,
        t0: -100,
        dur: 0.08,
        down: false,
        lastActive: -100,
        tuckWeight: 1,
      };
    };
    this.paws = { L: mkTrack(-1), R: mkTrack(1) };

    // 11) Comic anger mark 💢 sprite & orbiting golden dizzy stars ⭐ halo
    this.angerSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: getFxTexture('anger'), depthTest: false, transparent: true }),
    );
    this.angerSprite.renderOrder = 45;
    this.angerSprite.visible = false;
    this.scene.add(this.angerSprite);

    for (let i = 0; i < 3; i++) {
      const star = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: getFxTexture('dizzyStar'), depthTest: false, transparent: true }),
      );
      star.renderOrder = 46;
      star.visible = false;
      this.scene.add(star);
      this.dizzyStars.push(star);
    }

    // 12) Sculpted 3D Churu Squeeze-Tube Cat Treat ("喂猫条") — lazily built on first startTreatMode()
    // so idle startup never allocates 512x512 pouch / 128x128 puree / crimp textures or shaders!
    this.treatGroup.visible = false;

    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.applyChromaKeyState();
    this.resize();
  }

  /**
   * Builds sculpted over-ear gaming headphones on `headMount`:
   * - Arched padded headband curves cleanly behind the cat's ears (zero ear clipping!)
   * - Plush memory-foam cushions hug the chubby cheeks with brushed-titanium yokes
   * - Luminous KuroCat-lime / cyan-RGB breathing LED rings + curved boom microphone
   */
  private buildGamingHeadset(): void {
    const shellMat = createHeadsetMaterial('#242934', 0.28, 0.28, '#8da4c9');
    const padMat = createHeadsetMaterial('#384050', 0.12, 0.16, '#7f8da6');
    const metalMat = createHeadsetMaterial('#a2afc4', 0.58, 0.34, '#e6f0ff');
    const boomMat = createHeadsetMaterial('#202530', 0.20, 0.20, '#7889a6');
    this.headsetShaderMats.push(shellMat, padMat, metalMat, boomMat);

    // Collect static headset meshes by material and merge into 6 single draw calls (was 23 draw calls / 10.2k tris!)
    const shellParts: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }> = [];
    const padParts: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }> = [];
    const metalParts: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }> = [];
    const ledParts: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }> = [];
    const disposeLater: THREE.BufferGeometry[] = [];

    const makeLocalMat = (
      pos: [number, number, number],
      rot: [number, number, number],
      scl: [number, number, number],
    ) => {
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
      m.compose(new THREE.Vector3(...pos), q, new THREE.Vector3(...scl));
      return m;
    };

    // 1) Main outer headband arch curving smoothly behind the upright cat ears!
    const archCurve = new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(-0.675, 0.09, -0.015),
        new THREE.Vector3(-0.635, 0.33, -0.068),
        new THREE.Vector3(-0.36, 0.495, -0.106),
        new THREE.Vector3(0.0, 0.535, -0.114),
        new THREE.Vector3(0.36, 0.495, -0.106),
        new THREE.Vector3(0.635, 0.33, -0.068),
        new THREE.Vector3(0.675, 0.09, -0.015),
      ],
      false,
      'centripetal',
    );
    const bandGeo = new THREE.TubeGeometry(archCurve, 28, 0.046, 10, false);
    const bPos = bandGeo.attributes.position;
    for (let i = 0; i < bPos.count; i++) {
      const z = bPos.getZ(i);
      const y = bPos.getY(i);
      const crownW = smoothstep(0.18, 0.52, y);
      bPos.setZ(i, z - crownW * 0.012);
    }
    bandGeo.computeVertexNormals();
    shellParts.push({ geo: bandGeo });
    disposeLater.push(bandGeo);

    // Soft plush inner headband cushion under the crown
    const padPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 12; i++) {
      const u = mix(0.24, 0.76, i / 12);
      const p = archCurve.getPoint(u);
      padPts.push(new THREE.Vector3(p.x * 0.96, p.y - 0.036, p.z + 0.012));
    }
    const innerPadGeo = new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(padPts, false, 'centripetal'),
      16,
      0.032,
      8,
      false,
    );
    padParts.push({ geo: innerPadGeo });
    disposeLater.push(innerPadGeo);

    // Brushed-titanium headband slider arms
    for (const s of [-1, 1] as const) {
      const sliderPts = [
        archCurve.getPoint(s < 0 ? 0.02 : 0.98),
        archCurve.getPoint(s < 0 ? 0.09 : 0.91),
        archCurve.getPoint(s < 0 ? 0.16 : 0.84),
      ];
      const sliderGeo = new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(sliderPts),
        8,
        0.052,
        8,
        false,
      );
      metalParts.push({ geo: sliderGeo });
      disposeLater.push(sliderGeo);
    }

    // 2) Sculpted Over-Ear Plush Earcups (Left -1 & Right +1)
    const cushionGeo = new THREE.TorusGeometry(0.145, 0.058, 12, 20);
    cushionGeo.rotateY(Math.PI / 2);

    const shellGeo = new THREE.SphereGeometry(0.185, 16, 12);
    const rimGeo = new THREE.TorusGeometry(0.155, 0.022, 10, 20);
    rimGeo.rotateY(Math.PI / 2);

    const ledRingGeo = new THREE.TorusGeometry(0.112, 0.015, 8, 22);
    ledRingGeo.rotateY(Math.PI / 2);

    const centerCapGeo = new THREE.CylinderGeometry(0.068, 0.078, 0.032, 14);
    centerCapGeo.rotateZ(Math.PI / 2);

    const dotGeo = new THREE.SphereGeometry(0.024, 10, 8);
    const yokeGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.09, 10);
    disposeLater.push(cushionGeo, shellGeo, rimGeo, ledRingGeo, centerCapGeo, dotGeo, yokeGeo);

    for (const s of [-1, 1] as const) {
      const cupMat = makeLocalMat([s * 0.652, 0.045, 0.012], [0, s * 0.08, -s * 0.10], [1, 1, 1]);
      const pushCup = (
        arr: Array<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }>,
        geo: THREE.BufferGeometry,
        pos: [number, number, number],
        rot: [number, number, number],
        scl: [number, number, number],
      ) => {
        arr.push({ geo, matrix: cupMat.clone().multiply(makeLocalMat(pos, rot, scl)) });
      };

      pushCup(padParts, cushionGeo, [0, 0, 0], [0, 0, 0], [0.95, 1.18, 0.94]);
      pushCup(shellParts, shellGeo, [s * 0.048, 0, 0], [0, 0, 0], [0.56, 1.12, 0.90]);
      pushCup(metalParts, rimGeo, [s * 0.068, 0, 0], [0, 0, 0], [0.85, 1.12, 0.91]);
      pushCup(metalParts, centerCapGeo, [s * 0.132, 0, 0], [0, 0, 0], [1.0, 1.08, 0.92]);
      pushCup(ledParts, ledRingGeo, [s * 0.138, 0, 0], [0, 0, 0], [1.0, 1.10, 0.92]);
      pushCup(ledParts, dotGeo, [s * 0.150, 0, 0], [0, 0, 0], [0.45, 1.0, 1.0]);
      pushCup(metalParts, yokeGeo, [s * 0.032, 0.195, -0.025], [0, 0, s * 0.16], [1, 1, 1]);
    }

    // 3) Sleek Curved Gaming Boom Microphone extending from the left earcup (-X)
    const micCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.64, -0.065, 0.075),
      new THREE.Vector3(-0.585, -0.148, 0.31),
      new THREE.Vector3(-0.415, -0.168, 0.495),
      new THREE.Vector3(-0.235, -0.132, 0.562),
    ]);
    const micArm = new THREE.Mesh(new THREE.TubeGeometry(micCurve, 16, 0.017, 8, false), boomMat);
    this.headsetGroup.add(micArm);

    const micJointGeo = new THREE.SphereGeometry(0.032, 10, 8);
    metalParts.push({
      geo: micJointGeo,
      matrix: makeLocalMat([-0.645, -0.062, 0.072], [0, 0, 0], [1, 1, 1]),
    });
    disposeLater.push(micJointGeo);

    const micTipGeo = new THREE.SphereGeometry(0.044, 12, 10);
    padParts.push({
      geo: micTipGeo,
      matrix: makeLocalMat([-0.222, -0.128, 0.568], [0, -0.35, 0.22], [1.32, 0.88, 0.88]),
    });
    disposeLater.push(micTipGeo);

    this.headsetGroup.add(
      new THREE.Mesh(mergeStaticGeometries(shellParts), shellMat),
      new THREE.Mesh(mergeStaticGeometries(padParts), padMat),
      new THREE.Mesh(mergeStaticGeometries(metalParts), metalMat),
      new THREE.Mesh(mergeStaticGeometries(ledParts), this.headsetLedMat),
    );
    for (const g of disposeLater) g.dispose();

    const micLed = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), this.headsetMicLedMat);
    micLed.position.set(-0.172, -0.118, 0.588);
    this.headsetGroup.add(micLed);

    this.headsetGroup.visible = false;
    this.headMount.add(this.headsetGroup);
  }

  private makePlushPawGeo(): THREE.SphereGeometry {
    const g = new THREE.SphereGeometry(1, 18, 12);
    const q = g.attributes.position;
    for (let i = 0; i < q.count; i++) {
      const x = q.getX(i);
      const y = q.getY(i);
      const z = q.getZ(i);
      q.setXYZ(i, x * (1 + 0.10 * z), y < 0 ? y * 0.48 : y, z);
    }
    g.computeVertexNormals();
    return g;
  }

  /** Exact piecewise-linear radius of our continuous KuroCat Lathe profile at body-local height y ∈ [0, BODY_H]. */
  private radiusAtY(y: number): number {
    const cy = clamp(y, 0, BODY_H);
    const pts = this.outlineSamplePts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if ((cy >= a.y && cy <= b.y) || (cy <= a.y && cy >= b.y)) {
        const span = b.y - a.y;
        const t = Math.abs(span) > 1e-6 ? clamp((cy - a.y) / span, 0, 1) : 0;
        return mix(a.x, b.x, t);
      }
    }
    return pts[pts.length - 1].x;
  }

  private buildNoseGeometry(shape: CatContourResolved['noseShape'], scale: number): THREE.BufferGeometry {
    const sc = Math.max(0.45, Math.min(1.9, scale));
    const s = new THREE.Shape();
    if (shape === 'round') {
      s.absellipse(0, 0, 0.042 * sc, 0.032 * sc, 0, Math.PI * 2, false, 0);
    } else if (shape === 'wide') {
      s.moveTo(-0.060 * sc, 0.014 * sc);
      s.quadraticCurveTo(0, 0.028 * sc, 0.060 * sc, 0.014 * sc);
      s.quadraticCurveTo(0.054 * sc, -0.022 * sc, 0, -0.030 * sc);
      s.quadraticCurveTo(-0.054 * sc, -0.022 * sc, -0.060 * sc, 0.014 * sc);
    } else if (shape === 'small') {
      s.absellipse(0, 0, 0.025 * sc, 0.019 * sc, 0, Math.PI * 2, false, 0);
    } else {
      s.moveTo(-0.040 * sc, 0.011 * sc);
      s.quadraticCurveTo(0, 0.023 * sc, 0.040 * sc, 0.011 * sc);
      s.quadraticCurveTo(0.044 * sc, 0.003 * sc, 0.011 * sc, -0.022 * sc);
      s.quadraticCurveTo(0, -0.028 * sc, -0.011 * sc, -0.022 * sc);
      s.quadraticCurveTo(-0.044 * sc, 0.003 * sc, -0.040 * sc, 0.011 * sc);
    }
    return new THREE.ShapeGeometry(s, 10);
  }

  private updateMouthTube(
    shape: CatContourResolved['mouthShape'],
    scale: number,
    noseY: number,
    offsetY: number,
  ): void {
    const sc = Math.max(0.5, Math.min(1.8, scale));
    const baseY = noseY - 0.032 - offsetY * 0.048;
    const halfW = 0.064 * sc;
    const thick = 0.0050 * Math.max(0.8, Math.sqrt(sc));
    if (shape === 'smile') {
      this.mouthTube.update(
        (t, out) => {
          const x = mix(-halfW * 1.05, halfW * 1.05, t);
          const y = baseY + 0.006 - 0.034 * sc * Math.sin(t * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.024);
        },
        () => thick,
      );
    } else if (shape === 'flat') {
      this.mouthTube.update(
        (t, out) => {
          const x = mix(-halfW * 0.95, halfW * 0.95, t);
          const y = baseY - 0.008 + 0.004 * Math.sin(t * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.024);
        },
        () => thick,
      );
    } else {
      this.mouthTube.update(
        (t, out) => {
          const x = mix(-halfW, halfW, t);
          const y = baseY - 0.020 * sc * Math.sin((Math.abs(x) / Math.max(0.01, halfW)) * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.024);
        },
        () => thick,
      );
    }
  }

  private buildEyebrowsGeometry(contour: CatContourResolved): THREE.BufferGeometry {
    if (contour.eyebrowStyle === 'none') return new THREE.BufferGeometry();
    const geos: Array<{ geo: THREE.BufferGeometry }> = [];
    const eScale = contour.eyeScale;
    const eAspect = contour.eyeAspect;
    const lyEye = 0.105 - contour.eyeOffsetY * 0.085;
    const isAngry = contour.eyebrowStyle === 'angry';
    const browY = lyEye + 0.136 * eScale * eAspect + (isAngry ? 0.032 : 0.056);
    const span = (isAngry ? 0.105 : 0.095) * Math.max(0.75, eScale);
    for (const s of [-1, 1] as const) {
      const lx = s * 0.232 * contour.eyeSpacing;
      const tube = new TaperTube3D(12, 5, this.eyebrowMat, 13);
      if (contour.eyebrowStyle === 'thick') {
        // Shiba / Husky adorable oval dot brow
        tube.update(
          (t, out) => {
            const x = lx + s * mix(-0.040, 0.026, t) * eScale;
            const y = browY + 0.010 * Math.sin(t * Math.PI) + s * (t - 0.5) * 0.012;
            out.set(x, y, this.surfaceZ(x, y) + 0.028);
          },
          (t) => (0.014 + 0.015 * Math.sin(t * Math.PI)) * Math.max(0.75, eScale),
        );
      } else if (contour.eyebrowStyle === 'angry') {
        tube.update(
          (t, out) => {
            const x = lx + s * mix(-span, span, t);
            const y = browY + mix(-0.028, 0.032, t);
            out.set(x, y, this.surfaceZ(x, y) + 0.028);
          },
          (t) => 0.011 + 0.005 * Math.sin(t * Math.PI),
        );
      } else if (contour.eyebrowStyle === 'worried') {
        tube.update(
          (t, out) => {
            const x = lx + s * mix(-span, span, t);
            const y = browY + mix(0.028, -0.028, t) + 0.008 * Math.sin(t * Math.PI);
            out.set(x, y, this.surfaceZ(x, y) + 0.028);
          },
          (t) => 0.009 + 0.004 * Math.sin(t * Math.PI),
        );
      } else {
        tube.update(
          (t, out) => {
            const x = lx + s * mix(-span, span, t);
            const y = browY - 0.008 + 0.028 * Math.sin(t * Math.PI);
            out.set(x, y, this.surfaceZ(x, y) + 0.028);
          },
          (t) => 0.008 + 0.003 * Math.sin(t * Math.PI),
        );
      }
      geos.push({ geo: tube.mesh.geometry });
    }
    const merged = mergeStaticGeometries(geos);
    for (const item of geos) item.geo.dispose();
    return merged;
  }

  private buildEarGeometry(shape: CatEarShape): THREE.BufferGeometry {
    let earPts: Array<[number, number]>;
    switch (shape) {
      case 'round':
        // Semicircular tiger / panda / bear rounded ear
        earPts = [
          [0.16, -0.04],
          [0.21, 0.02],
          [0.22, 0.09],
          [0.20, 0.16],
          [0.155, 0.215],
          [0.09, 0.252],
          [0.032, 0.268],
          [0.0, 0.272],
        ];
        break;
      case 'tall':
        // Tall pointed fox / bunny / corgi ear
        earPts = [
          [0.19, -0.05],
          [0.18, 0.06],
          [0.155, 0.18],
          [0.12, 0.30],
          [0.072, 0.40],
          [0.032, 0.455],
          [0.010, 0.472],
          [0.0, 0.478],
        ];
        break;
      case 'small':
        // Compact perky Tibetan fox / sea otter ear
        earPts = [
          [0.18, -0.04],
          [0.165, 0.03],
          [0.14, 0.10],
          [0.105, 0.165],
          [0.062, 0.215],
          [0.026, 0.242],
          [0.0, 0.250],
        ];
        break;
      case 'wide':
        // Broad flared fennec / caracal ear
        earPts = [
          [0.28, -0.05],
          [0.26, 0.04],
          [0.22, 0.14],
          [0.165, 0.24],
          [0.098, 0.32],
          [0.040, 0.365],
          [0.012, 0.380],
          [0.0, 0.386],
        ];
        break;
      case 'folded':
        // Full normal cat ear folded smoothly forward & downward over the upper temple (Scottish Fold)
        earPts = [
          [0.23, -0.05],
          [0.22, 0.03],
          [0.20, 0.11],
          [0.165, 0.19],
          [0.112, 0.26],
          [0.052, 0.315],
          [0.016, 0.342],
          [0.0, 0.350],
        ];
        break;
      case 'floppy':
        // Plush hanging puppy / lop-bunny ear flap (soft fold crown draping generously alongside cheek!)
        earPts = [
          [0.08, 0.08],
          [0.145, 0.02],
          [0.185, -0.08],
          [0.210, -0.22],
          [0.205, -0.36],
          [0.160, -0.47],
          [0.085, -0.53],
          [0.0, -0.55],
        ];
        break;
      default:
        earPts = [
          [0.23, -0.05],
          [0.21, 0.03],
          [0.18, 0.12],
          [0.135, 0.21],
          [0.082, 0.28],
          [0.036, 0.322],
          [0.012, 0.336],
          [0.0, 0.340],
        ];
        break;
    }
    const earSplinePts = [
      new THREE.Vector2(0, earPts[0][1]),
      ...earPts.map(([r, y]) => new THREE.Vector2(r, y)),
    ];
    const geo = new THREE.LatheGeometry(new THREE.SplineCurve(earSplinePts).getSpacedPoints(24), 26);
    if (shape === 'folded') {
      // Preserve pre-fold coordinates in `rest` so outer fur, ear tip darkening & uploaded textures map anatomically from root -> crease -> folded tip!
      geo.setAttribute('rest', geo.attributes.position.clone());
      const pos = geo.attributes.position;
      const steps = 24;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        let cy = -0.05;
        let cz = 0;
        let angEnd = 0;
        if (y > -0.05) {
          const ds = (y - -0.05) / steps;
          for (let k = 0; k < steps; k++) {
            const sk = -0.05 + (k + 0.5) * ds;
            const ang = 2.40 * smoothstep(0.02, 0.16, sk);
            cy += Math.cos(ang) * ds;
            cz += Math.sin(ang) * ds * 1.24;
          }
          angEnd = 2.40 * smoothstep(0.02, 0.16, y);
        }
        // Keep crease slim (zero self-intersection) and folded triangular ear flap softly plush
        const tScale = mix(0.32, 0.42, smoothstep(0.16, 0.30, y));
        const t = z * tScale;
        const ny = cy - Math.sin(angEnd) * t;
        const nz = cz + Math.cos(angEnd) * t;
        pos.setXYZ(i, x, ny, nz);
      }
      geo.computeVertexNormals();
      return geo;
    } else if (shape === 'floppy') {
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const droopU = smoothstep(0.06, -0.54, y);
        pos.setXYZ(i, x, y, z * 0.82 + droopU * 0.13);
      }
      geo.computeVertexNormals();
    }
    geo.setAttribute('rest', geo.attributes.position.clone());
    return geo;
  }

  private buildWhiskersGeometry(): THREE.BufferGeometry {
    const hw = this.currentContour.headWidth;
    const wLen = this.currentContour.whiskerLength;
    if (wLen <= 0.01) return new THREE.BufferGeometry();
    const xBase = 0.38 * mix(1.0, hw, 0.55);
    const whiskerGeos: Array<{ geo: THREE.BufferGeometry }> = [];
    for (const s of [-1, 1] as const) {
      for (let i = 0; i < 3; i++) {
        const tube = new TaperTube3D(8, 4, this.whiskerMat, 12);
        const y0 = -0.085 - i * 0.048;
        const x0 = s * xBase;
        const z0 = this.surfaceZ(x0, y0) + 0.012;
        const a = new THREE.Vector3(x0, y0, z0);
        const c = new THREE.Vector3(s * (xBase + 0.10 * wLen), y0 - (0.008 + i * 0.006) * wLen, z0 - 0.03 * wLen);
        const b = new THREE.Vector3(s * (xBase + 0.20 * wLen), y0 - (0.022 + i * 0.016) * wLen, z0 - 0.09 * wLen);
        tube.update(
          (t, out) => {
            const u = 1 - t;
            out.set(
              u * u * a.x + 2 * u * t * c.x + t * t * b.x,
              u * u * a.y + 2 * u * t * c.y + t * t * b.y,
              u * u * a.z + 2 * u * t * c.z + t * t * b.z,
            );
          },
          (t) => 0.0042 * (1 - 0.35 * t),
        );
        whiskerGeos.push({ geo: tube.mesh.geometry });
      }
    }
    const merged = mergeStaticGeometries(whiskerGeos);
    for (const w of whiskerGeos) w.geo.dispose();
    return merged;
  }

  private tailRadiusAt(u: number): number {
    if (this.tailStyle === 'plume') {
      const swell = smoothstep(0.0, 0.62, u);
      const tipTaper = 1.0 - 0.24 * smoothstep(0.66, 1.0, u);
      return mix(0.080, 0.156, swell) * tipTaper;
    }
    const plushBoost = this.plushFurConfig ? Math.max(0, Math.min(1, this.plushFurConfig.amount)) * 0.28 : 0;
    const fluffyMul = (this.tailFluffy ? 1.28 : 1.0) + plushBoost;
    return mix(0.092, 0.078, u) * fluffyMul * (1 + 0.06 * Math.sin(u * Math.PI));
  }

  private buildYuumiCheekTuftsGeometry(hw: number): THREE.BufferGeometry {
    const parts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const buildSingleTuft = (
      side: -1 | 1,
      curvePts: Array<[number, number, number]>,
      ryBase: number,
      rzBase: number,
    ): THREE.BufferGeometry => {
      const curve = new THREE.CatmullRomCurve3(
        curvePts.map(([x, y, z]) => new THREE.Vector3(side * x, y, z)),
        false,
        'centripetal',
      );
      const rings = 9;
      const radial = 12;
      const positions: number[] = [];
      const indices: number[] = [];
      const p = new THREE.Vector3();
      const tangent = new THREE.Vector3();
      const upRef = new THREE.Vector3(0, 1, 0);
      const binorm = new THREE.Vector3();
      const normY = new THREE.Vector3();

      for (let i = 0; i <= rings; i++) {
        const u = i / rings;
        curve.getPoint(u, p);
        curve.getTangent(u, tangent).normalize();
        binorm.crossVectors(tangent, upRef);
        if (binorm.lengthSq() < 1e-4) binorm.set(0, 0, 1);
        else binorm.normalize();
        normY.crossVectors(binorm, tangent).normalize();

        const taper = Math.pow(Math.max(0.02, 1.0 - u), 0.78) * (1.0 + 0.12 * Math.sin(u * Math.PI));
        const ry = u === 1 ? 0.008 : ryBase * taper;
        const rz = u === 1 ? 0.007 : rzBase * taper;

        for (let j = 0; j < radial; j++) {
          const a = (j / radial) * Math.PI * 2;
          const cy = Math.cos(a) * ry;
          const cz = Math.sin(a) * rz;
          positions.push(
            p.x + normY.x * cy + binorm.x * cz,
            p.y + normY.y * cy + binorm.y * cz,
            p.z + normY.z * cy + binorm.z * cz,
          );
        }
      }

      for (let i = 0; i < rings; i++) {
        for (let j = 0; j < radial; j++) {
          const jNext = (j + 1) % radial;
          const a = i * radial + j;
          const b = i * radial + jNext;
          const c = (i + 1) * radial + j;
          const d = (i + 1) * radial + jNext;
          indices.push(a, b, c, b, d, c);
        }
      }
      const tipCenterIdx = positions.length / 3;
      const tipPt = curve.getPoint(1);
      positions.push(tipPt.x + side * 0.005, tipPt.y, tipPt.z);
      const lastRingStart = rings * radial;
      for (let j = 0; j < radial; j++) {
        const jNext = (j + 1) % radial;
        indices.push(lastRingStart + j, lastRingStart + jNext, tipCenterIdx);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    const ident = new THREE.Matrix4();
    for (const s of [-1, 1] as const) {
      parts.push({
        geo: buildSingleTuft(
          s,
          [
            [0.54 * hw, -0.015, 0.036],
            [0.68 * hw, -0.022, 0.030],
            [0.77 * hw, -0.032, 0.018],
          ],
          0.072,
          0.068,
        ),
        matrix: ident,
      });
      parts.push({
        geo: buildSingleTuft(
          s,
          [
            [0.55 * hw, -0.078, 0.036],
            [0.70 * hw, -0.092, 0.028],
            [0.80 * hw, -0.106, 0.016],
          ],
          0.080,
          0.074,
        ),
        matrix: ident,
      });
      parts.push({
        geo: buildSingleTuft(
          s,
          [
            [0.50 * hw, -0.142, 0.030],
            [0.64 * hw, -0.158, 0.022],
            [0.73 * hw, -0.172, 0.012],
          ],
          0.066,
          0.062,
        ),
        matrix: ident,
      });
    }

    const merged = mergeStaticGeometries(parts);
    for (const part of parts) part.geo.dispose();

    const posAttr = merged.attributes.position;
    const restArr = new Float32Array(posAttr.count * 3);
    for (let i = 0; i < posAttr.count; i++) {
      restArr[i * 3] = posAttr.getX(i);
      restArr[i * 3 + 1] = posAttr.getY(i) + HEAD_CY;
      restArr[i * 3 + 2] = posAttr.getZ(i);
    }
    merged.setAttribute('rest', new THREE.BufferAttribute(restArr, 3));
    return merged;
  }

  private buildYuumiNeckRuffGeometry(hw: number, chubby: number): THREE.BufferGeometry {
    const parts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const baseR = 0.50 * mix(chubby, hw, 0.35);

    const buildPetal = (
      angleRad: number,
      dropLen: number,
      flareOut: number,
      widthX: number,
      thickZ: number,
      yStart: number,
    ): THREE.BufferGeometry => {
      const sinA = Math.sin(angleRad);
      const cosA = Math.cos(angleRad);
      const r0 = baseR * 0.88;
      const r1 = baseR + flareOut * 0.58;
      const r2 = baseR + flareOut;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(sinA * r0, yStart, cosA * r0 * Z_SCALE),
        new THREE.Vector3(sinA * r1, yStart - dropLen * 0.45, cosA * r1 * Z_SCALE),
        new THREE.Vector3(sinA * r2, yStart - dropLen, cosA * r2 * Z_SCALE),
      ]);

      const rings = 7;
      const radial = 10;
      const positions: number[] = [];
      const indices: number[] = [];
      const p = new THREE.Vector3();
      const tangent = new THREE.Vector3();
      const radialOut = new THREE.Vector3(sinA, 0.15, cosA * Z_SCALE).normalize();
      const sideVec = new THREE.Vector3();
      const outVec = new THREE.Vector3();

      for (let i = 0; i <= rings; i++) {
        const u = i / rings;
        curve.getPoint(u, p);
        curve.getTangent(u, tangent).normalize();
        sideVec.crossVectors(radialOut, tangent);
        if (sideVec.lengthSq() < 1e-4) sideVec.set(1, 0, 0);
        else sideVec.normalize();
        outVec.crossVectors(tangent, sideVec).normalize();

        const widthProfile = Math.sin(clamp(u * 0.88 + 0.12, 0, 1) * Math.PI) * Math.pow(1 - u * 0.72, 0.55);
        const rx = u === 1 ? 0.008 : Math.max(0.012, widthX * widthProfile);
        const rz = u === 1 ? 0.006 : Math.max(0.008, thickZ * (1 - u * 0.68));

        for (let j = 0; j < radial; j++) {
          const a = (j / radial) * Math.PI * 2;
          const sx = Math.cos(a) * rx;
          const sz = Math.sin(a) * rz;
          positions.push(
            p.x + sideVec.x * sx + outVec.x * sz,
            p.y + sideVec.y * sx + outVec.y * sz,
            p.z + sideVec.z * sx + outVec.z * sz,
          );
        }
      }

      for (let i = 0; i < rings; i++) {
        for (let j = 0; j < radial; j++) {
          const jNext = (j + 1) % radial;
          const a = i * radial + j;
          const b = i * radial + jNext;
          const c = (i + 1) * radial + j;
          const d = (i + 1) * radial + jNext;
          indices.push(a, b, c, b, d, c);
        }
      }
      const tipIdx = positions.length / 3;
      const tipPt = curve.getPoint(1);
      positions.push(tipPt.x, tipPt.y - 0.008, tipPt.z);
      const lastRing = rings * radial;
      for (let j = 0; j < radial; j++) {
        const jNext = (j + 1) % radial;
        indices.push(lastRing + j, lastRing + jNext, tipIdx);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    const ident = new THREE.Matrix4();
    const count = 11;
    for (let i = 0; i < count; i++) {
      const t = (i / (count - 1)) * 2 - 1;
      const ang = t * 1.95;
      const centerBoost = Math.cos(t * Math.PI * 0.5);
      const alt = i % 2 === 0 ? 1.0 : 0.86;
      const drop = (0.14 + 0.14 * centerBoost) * alt;
      const flare = 0.13 + 0.08 * centerBoost;
      const w = 0.088 + 0.036 * centerBoost;
      parts.push({
        geo: buildPetal(ang, drop, flare, w, 0.052, 0.04 + (i % 2) * 0.015),
        matrix: ident,
      });
    }
    const upperCount = 7;
    for (let i = 0; i < upperCount; i++) {
      const t = (i / (upperCount - 1)) * 2 - 1;
      const ang = t * 1.32;
      const centerBoost = Math.cos(t * Math.PI * 0.5);
      parts.push({
        geo: buildPetal(ang, 0.12 + 0.08 * centerBoost, 0.15 + 0.06 * centerBoost, 0.075, 0.044, 0.07),
        matrix: ident,
      });
    }

    const merged = mergeStaticGeometries(parts);
    for (const part of parts) part.geo.dispose();

    const posAttr = merged.attributes.position;
    const restArr = new Float32Array(posAttr.count * 3);
    for (let i = 0; i < posAttr.count; i++) {
      restArr[i * 3] = posAttr.getX(i) * 0.35;
      restArr[i * 3 + 1] = clamp(posAttr.getY(i) + 1.20, 0.85, 1.22);
      restArr[i * 3 + 2] = Math.max(0.38, Math.abs(posAttr.getZ(i)) + 0.32);
    }
    merged.setAttribute('rest', new THREE.BufferAttribute(restArr, 3));
    return merged;
  }

  private applyContourGeometry(skin: CatSkinConfig): void {
    const contour = resolveCatContour(skin);
    this.currentContour = contour;
    this.tailFluffy = Boolean(skin.tailFluffy);
    this.tailHidden = Boolean(skin.tailHidden);
    this.tailStyle = skin.tailStyle === 'plume' ? 'plume' : 'classic';
    this.eyeEyeliner = Boolean(skin.eyeEyeliner);
    if (this.tailHidden) {
      this.tailTap.down = false;
      this.tailTap.reach = 0;
      this.tailLimb.fill.mesh.visible = false;
      for (const c of this.tailLimb.caps) c.visible = false;
    } else if (this.catRoot.visible && this.peekAmt < 0.50) {
      this.tailLimb.fill.mesh.visible = true;
      for (const c of this.tailLimb.caps) c.visible = true;
    }

    const key = [
      contour.faceShape,
      contour.headWidth.toFixed(3),
      contour.jawSquareness.toFixed(3),
      contour.earShape,
      contour.earScale.toFixed(3),
      contour.earSpacing.toFixed(3),
      contour.earTilt.toFixed(3),
      contour.eyeScale.toFixed(3),
      contour.eyeAspect.toFixed(3),
      contour.eyeSpacing.toFixed(3),
      contour.eyeOffsetY.toFixed(3),
      this.eyeEyeliner ? '1' : '0',
      contour.noseShape,
      contour.noseScale.toFixed(3),
      contour.noseOffsetY.toFixed(3),
      contour.mouthShape,
      contour.mouthScale.toFixed(3),
      contour.mouthOffsetY.toFixed(3),
      contour.whiskerLength.toFixed(3),
      contour.eyebrowStyle,
      contour.blushScale.toFixed(3),
      contour.bodyChubbiness.toFixed(3),
    ].join('|');
    if (key === this.lastContourKey) return;
    this.lastContourKey = key;

    const hw = contour.headWidth;
    const jawSq = contour.jawSquareness;
    const chubby = contour.bodyChubbiness;
    const isFox = contour.faceShape === 'fox';
    const isOval = contour.faceShape === 'oval';
    const isWide = contour.faceShape === 'wide';
    const isYuumi = contour.faceShape === 'yuumi';
    const isSmoothDome = contour.earShape === 'none';

    const ctrlPts: Array<[number, number]> = isYuumi
      ? [
          [0.0, 0.0],
          [0.46 * mix(1, chubby, 0.65), 0.006],
          [0.60 * chubby, 0.06],
          [0.74 * chubby, 0.19],
          [0.78 * chubby, 0.43],
          [0.73 * chubby, 0.67],
          [0.63 * chubby, 0.91],
          [0.46 * mix(chubby, hw, 0.22), 1.15],
          [0.56 * hw * (1 + jawSq * 0.04), 1.30],
          [0.71 * hw * (1 + jawSq * 0.04), 1.48],
          [0.64 * hw * (1 + jawSq * 0.06), 1.68],
          [0.50 * hw * (1 + jawSq * 0.12), 1.86],
          [0.32 * hw * (1 + jawSq * 0.25), 1.946 - jawSq * 0.015],
          [0.0, BODY_H - jawSq * 0.02],
        ]
      : [
          [0.0, 0.0],
          [0.46 * mix(1, chubby, 0.65), 0.006],
          [0.60 * chubby, 0.06],
          [0.74 * chubby, 0.19],
          [0.80 * chubby, 0.43],
          [0.76 * chubby, 0.67],
          [0.68 * chubby, 0.91],
          [(isSmoothDome ? 0.65 : 0.60) * mix(chubby, hw, 0.25), 1.12],
          [(isSmoothDome ? 0.655 : 0.57) * mix(chubby, hw, 0.55) * (1 + jawSq * 0.06 - (isFox ? 0.08 : 0)), 1.32],
          [
            (isSmoothDome ? 0.665 : 0.65) * hw * (isFox ? 0.90 : isWide ? 1.04 : 1.0) * (1 + jawSq * 0.05),
            1.50,
          ],
          [
            (isSmoothDome ? 0.61 : 0.61) * hw * (1 + jawSq * 0.08) * (isOval ? 0.96 : 1.0),
            isSmoothDome ? 1.71 : 1.69,
          ],
          [
            (isSmoothDome ? 0.46 : 0.52) * hw * (1 + jawSq * 0.18) * (isOval ? 0.95 : 1.0),
            isSmoothDome ? 1.90 : 1.87,
          ],
          [
            (isSmoothDome ? 0.24 : 0.34) * hw * (1 + jawSq * 0.38),
            isSmoothDome ? 2.005 : 1.948 - jawSq * 0.018 + (isOval ? 0.025 : 0),
          ],
          [0.0, isSmoothDome ? BODY_H + 0.064 : BODY_H - jawSq * 0.022 + (isOval ? 0.04 : 0)],
        ];

    const bodyCurve = new THREE.CatmullRomCurve3(
      ctrlPts.map(([r, y]) => new THREE.Vector3(r, y, 0)),
      false,
      'centripetal',
    );
    this.outlineSamplePts = bodyCurve.getSpacedPoints(360);
    const profile = bodyCurve
      .getSpacedPoints(48)
      .map((q) => new THREE.Vector2(Math.max(0, q.x), q.y));
    profile[0].x = 0;
    profile[profile.length - 1].x = 0;

    const nextBodyGeo = new THREE.LatheGeometry(profile, 56);
    const bPos = nextBodyGeo.attributes.position;
    for (let i = 0; i < bPos.count; i++) {
      let x = bPos.getX(i);
      const y = bPos.getY(i);
      let z = bPos.getZ(i);
      if (jawSq > 0.02) {
        const headMask = smoothstep(1.24, 1.46, y) * (1 - smoothstep(1.90, 1.97, y));
        const sq = jawSq * headMask;
        if (sq > 0.005) {
          const r = Math.hypot(x, z);
          if (r > 1e-5) {
            const cx = Math.abs(x / r);
            const cz = Math.abs(z / r);
            const n = mix(2.0, 4.4, sq);
            const k = 1 / Math.pow(Math.pow(cx, n) + Math.pow(cz, n), 1 / n);
            x *= mix(1.0, k, 0.85);
            z *= mix(1.0, k, 0.72);
          }
        }
      }
      bPos.setXYZ(i, x, y, z * Z_SCALE);
    }
    nextBodyGeo.computeVertexNormals();
    nextBodyGeo.setAttribute('rest', nextBodyGeo.attributes.position.clone());
    const oldBodyGeo = this.bodyGeo;
    this.bodyGeo = nextBodyGeo;
    this.bodyMesh.geometry = nextBodyGeo;
    for (const sh of this.bodyPlushShells) {
      sh.geometry = nextBodyGeo;
    }
    oldBodyGeo.dispose();

    // Update Yuumi cheek fluff & layered chest/neck ruff visibility & proportions
    if (this.cheekTuftsMesh) {
      this.cheekTuftsMesh.visible = isYuumi;
      if (isYuumi) {
        const nextTuftsGeo = this.buildYuumiCheekTuftsGeometry(hw);
        const oldTuftsGeo = this.cheekTuftsGeo;
        this.cheekTuftsGeo = nextTuftsGeo;
        this.cheekTuftsMesh.geometry = nextTuftsGeo;
        oldTuftsGeo.dispose();
      }
    }
    if (this.neckRuffMesh) {
      this.neckRuffMesh.visible = isYuumi;
      if (isYuumi) {
        const nextRuffGeo = this.buildYuumiNeckRuffGeometry(hw, chubby);
        const oldRuffGeo = this.neckRuffGeo;
        this.neckRuffGeo = nextRuffGeo;
        this.neckRuffMesh.geometry = nextRuffGeo;
        oldRuffGeo.dispose();
      }
    }

    // Keep seated front-leg shoulder anchor scaled cleanly with bodyChubbiness
    for (const arm of this.arms) {
      arm.shoulderLocal.set(arm.s * 0.35 * chubby, 0.86, 0.38 * chubby);
    }

    // Update 3D ear geometry & mount offsets so ears sit cleanly on flat/wide/square crowns or fold/droop naturally
    const nextEarGeo = this.buildEarGeometry(contour.earShape);
    const oldEarGeo = this.earGeo;
    this.earGeo = nextEarGeo;
    this.earMountX =
      (contour.earShape === 'floppy'
        ? 0.56 * hw + jawSq * 0.055
        : 0.295 * mix(1.0, hw, 0.78) +
          jawSq * 0.075 +
          (contour.earShape === 'round'
            ? 0.05
            : contour.earShape === 'folded'
              ? 0.06
              : 0)) *
      contour.earSpacing;
    this.earMountY =
      (contour.earShape === 'floppy'
        ? 0.22 + jawSq * 0.04
        : 0.255 +
          jawSq * 0.105 +
          (contour.earShape === 'round'
            ? 0.068
            : contour.earShape === 'small'
              ? 0.065
              : contour.earShape === 'folded'
                ? 0.030
                : 0)) +
      (isOval ? 0.028 : 0);
    this.earMountZ =
      contour.earShape === 'floppy'
        ? 0.04
        : contour.earShape === 'folded'
          ? 0.165 + jawSq * 0.04
          : -0.015;
    this.earBaseTilt =
      (contour.earShape === 'wide'
        ? 0.24
        : contour.earShape === 'round'
          ? 0.30
          : contour.earShape === 'small'
            ? 0.14
            : contour.earShape === 'folded'
              ? 0.48
              : contour.earShape === 'floppy'
                ? -0.24
                : 0.06) + contour.earTilt;
    this.earBaseScale = contour.earScale;
    this.earsHidden = contour.earShape === 'none';
    this.furSystem.uniforms.uEarInnerStyle.value =
      contour.earShape === 'round' ? 1.0 : contour.earShape === 'folded' ? 2.0 : 0.0;
    const hideEars = this.earsHidden;
    const earMeshZScale = contour.earShape === 'folded' ? 1.0 : 0.56;
    for (const e of this.ears) {
      e.mesh.geometry = nextEarGeo;
      e.mesh.scale.set(1, 1, earMeshZScale);
      e.tilt = this.earBaseTilt;
      e.group.visible = !hideEars;
      e.mesh.visible = !hideEars;
      e.group.scale.set(this.earBaseScale, this.earBaseScale * 1.04, this.earBaseScale);
      e.group.visible = !this.earsHidden;
    }
    for (const sh of this.earPlushShells) {
      sh.geometry = nextEarGeo;
      sh.visible = !this.earsHidden && this.plushFurConfig !== null;
    }
    oldEarGeo.dispose();

    // Re-conform curved eyes, blush, closed arcs, squint slits, nose, mouth, blep, eyebrows & whiskers onto the new face surface
    const eScale = contour.eyeScale;
    const eAspect = contour.eyeAspect;
    const linerPadX = this.eyeEyeliner ? 1.38 : 1.0;
    const linerPadY = this.eyeEyeliner ? 1.20 : 1.0;
    this.eyePatchRx = EYE_MAX_RX * Math.max(1.0, eScale * 1.05) * linerPadX;
    this.eyePatchRy = EYE_MAX_RY * Math.max(1.0, eScale * eAspect * 1.05) * linerPadY;
    const lyEye = 0.105 - contour.eyeOffsetY * 0.085;
    const bScale = contour.blushScale;

    for (const e of this.eyes) {
      const lx = e.s * 0.232 * contour.eyeSpacing;
      const ly = lyEye;
      const oldEye = e.mesh.geometry;
      e.mesh.geometry = this.makeCurvedFacePatchGeo(lx, ly, this.eyePatchRx, this.eyePatchRy, 0.024, 20);
      oldEye.dispose();

      const oldBlush = e.blush.geometry;
      e.blush.geometry = this.makeCurvedFacePatchGeo(
        lx + e.s * (0.06 * hw),
        ly - 0.155,
        0.10 * bScale,
        0.056 * bScale,
        0.016,
        8,
      );
      oldBlush.dispose();

      const arcHalf = 0.132 * eScale;
      e.closedArcTube.update(
        (t, out) => {
          const x = lx + mix(-arcHalf, arcHalf, t);
          const y = ly - 0.042 * eScale * Math.sin(t * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.028);
        },
        (t) => 0.012 + 0.005 * Math.sin(t * Math.PI),
      );

      e.squintSlitTube.update(
        (t, out) => {
          const x = lx + mix(-arcHalf, arcHalf, t);
          const y = ly - 0.012 * eScale * Math.sin(t * Math.PI) - e.s * (t - 0.5) * 0.016 * eScale;
          out.set(x, y, this.surfaceZ(x, y) + 0.028);
        },
        (t) => 0.011 + 0.004 * Math.sin(t * Math.PI),
      );

      const happyHalf = 0.128 * eScale;
      e.happyArcTube.update(
        (t, out) => {
          const x = lx + mix(-happyHalf, happyHalf, t);
          const y = ly - 0.014 + 0.050 * eScale * Math.sin(t * Math.PI);
          out.set(x, y, this.surfaceZ(x, y) + 0.028);
        },
        (t) => 0.012 + 0.005 * Math.sin(t * Math.PI),
      );
    }

    const NY = -0.042 - contour.noseOffsetY * 0.055;
    this.noseBaseY = NY;
    const oldNoseGeo = this.noseMesh.geometry;
    const nextNoseGeo = this.buildNoseGeometry(contour.noseShape, contour.noseScale);
    this.noseMesh.geometry = nextNoseGeo;
    this.noseRimMesh.geometry = nextNoseGeo;
    oldNoseGeo.dispose();
    this.noseMesh.position.set(0, NY, this.surfaceZ(0, NY) + 0.024);

    const mouthAnchorY = -0.092 - contour.mouthOffsetY * 0.048;
    const yawnZ = Math.max(this.surfaceZ(0, mouthAnchorY), this.surfaceZ(0, mouthAnchorY - 0.06)) + 0.030;
    this.yawnGroup.position.set(0, mouthAnchorY, yawnZ);
    this.yowlGroup.position.set(0, mouthAnchorY, yawnZ + 0.001);
    this.lickTongueMesh.position.set(0, -0.112, this.surfaceZ(0, -0.112) + 0.032);
    this.updateMouthTube(contour.mouthShape, contour.mouthScale, NY, contour.mouthOffsetY);

    const blepY = NY - 0.034 - contour.mouthOffsetY * 0.048;
    this.blepMesh.position.set(0, blepY, this.surfaceZ(0, blepY - 0.02) + 0.022);
    this.blepMesh.scale.setScalar(contour.mouthScale);

    const oldWhiskers = this.whiskerMesh.geometry;
    this.whiskerMesh.geometry = this.buildWhiskersGeometry();
    oldWhiskers.dispose();
    this.whiskerMesh.visible = contour.whiskerLength > 0.01;

    const oldBrows = this.eyebrowMesh.geometry;
    this.eyebrowMesh.geometry = this.buildEyebrowsGeometry(contour);
    oldBrows.dispose();
    this.eyebrowMesh.visible = contour.eyebrowStyle !== 'none';
  }

  /** Mathematically exact Z depth on the front face of our Lathe/squircle body at headMount-local (x, y). */
  private surfaceZ(x: number, y: number): number {
    const ly = HEAD_CY + y;
    const R = Math.max(0.05, this.radiusAtY(ly));
    const ux = clamp(x / R, -0.985, 0.985);
    const jawSq = this.currentContour.jawSquareness;
    if (jawSq > 0.02) {
      const headMask = smoothstep(1.24, 1.46, ly) * (1 - smoothstep(1.90, 1.97, ly));
      const sq = jawSq * headMask;
      if (sq > 0.005) {
        const n = mix(2.0, 4.4, sq);
        const uz = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(ux), n)), 1 / n);
        return R * Z_SCALE * uz;
      }
    }
    return R * Z_SCALE * Math.sqrt(Math.max(0, 1 - ux * ux));
  }

  private makeCurvedFacePatchGeo(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    zOffset: number,
    segs = 16,
  ): THREE.PlaneGeometry {
    const geo = new THREE.PlaneGeometry(2, 2, segs, segs);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const u = pos.getX(i);
      const v = pos.getY(i);
      const x = cx + u * rx;
      const y = cy + v * ry;
      pos.setXYZ(i, x, y, this.surfaceZ(x, y) + zOffset);
    }
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }

  private spineWeight(y: number): number {
    return smoothstep(0.14, 1.75, y) ** 1.45;
  }

  private sinkWeight(y: number): number {
    return smoothstep(0.18, BODY_H, y);
  }

  private attachLocal(local: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    const w = this.spineWeight(local.y);
    const swell =
      1 +
      this.bend.bellySwell * smoothstep(1.30, 0.65, local.y) * smoothstep(0.0, 0.25, local.y);
    return out
      .set(
        local.x * swell + this.bend.x * w,
        local.y * (1 - this.bend.squash * this.sinkWeight(local.y)),
        local.z * swell + this.bend.z * w,
      )
      .applyMatrix4(this.catRoot.matrixWorld);
  }

  /**
   * Pushes spine bend + rigid head rotation to the GPU CAT_BODY vertex shader (zero CPU loop,
   * zero computeVertexNormals, zero per-frame PCIe vertex upload!).
   */
  private deformCatBody(): void {
    this.furSystem.setBodyDeform(
      this.bend.x,
      this.bend.z,
      this.bend.squash,
      this.bend.bellySwell,
      this.headRot.pitch,
      this.headRot.yaw,
      this.headRot.roll,
    );
  }

  private placeHeadAndCollar(dt = 0): void {
    const wHead = this.spineWeight(HEAD_CY);
    const sHead = this.sinkWeight(HEAD_CY);
    this.headMount.position.set(
      this.bend.x * wHead,
      HEAD_CY * (1 - this.bend.squash * sHead),
      this.bend.z * wHead,
    );
    this.headMount.rotation.set(this.headRot.pitch, this.headRot.yaw, this.headRot.roll, 'YXZ');

    if (this.neckRuffMesh && this.neckRuffMesh.visible) {
      const ny = 1.20;
      const nw = this.spineWeight(ny);
      const ndw = (this.spineWeight(ny + 0.01) - this.spineWeight(ny - 0.01)) / 0.02;
      this.neckRuffMesh.position.set(
        this.bend.x * nw,
        ny * (1 - this.bend.squash * this.sinkWeight(ny)),
        this.bend.z * nw,
      );
      const ntx = clamp(Math.atan(this.bend.z * ndw) * 0.42, -0.14, 0.14);
      const ntz = clamp(-Math.atan(this.bend.x * ndw) * 0.42, -0.14, 0.14);
      this.neckRuffMesh.rotation.set(ntx, this.headRot.yaw * 0.22, ntz);
    }

    const showCollar = this.collarGroup.visible;
    const showRibbon = Boolean(this.redRibbonGroup && this.redRibbonGroup.visible);
    if (!showCollar && !showRibbon) return;
    const y = this.collarY - 0.18 * clamp(this.headRot.pitch + 0.06, 0, 0.45);
    const s = this.radiusAtY(y) / Math.max(0.05, this.collarR);
    const w = this.spineWeight(y);
    const dw = (this.spineWeight(y + 0.01) - this.spineWeight(y - 0.01)) / 0.02;
    const tx = clamp(Math.atan(this.bend.z * dw) * 0.45, -0.16, 0.16);
    const tz = clamp(-Math.atan(this.bend.x * dw) * 0.45, -0.16, 0.16);

    if (showCollar) {
      this.collarGroup.scale.set(s, 1, s);
      this.collarGroup.position.set(
        this.bend.x * w,
        y * (1 - this.bend.squash * this.sinkWeight(y)),
        this.bend.z * w,
      );
      this.collarGroup.rotation.set(tx, 0, tz);
      this.bellGroup.rotation.set(-tx, 0, -tz);
    }
    if (showRibbon && this.redRibbonGroup) {
      this.redRibbonGroup.scale.set(s, 1, s);
      this.redRibbonGroup.position.set(
        this.bend.x * w,
        (y - 0.03) * (1 - this.bend.squash * this.sinkWeight(y)),
        this.bend.z * w,
      );
      this.redRibbonGroup.rotation.set(tx, 0, tz);
      if (this.redRibbonTailPivot) {
        if (dt > 0) {
          this.ribbonSwayPhase = (this.ribbonSwayPhase + dt * (2.2 + this.excite * 2.6)) % (Math.PI * 2);
        }
        const sway = Math.sin(this.ribbonSwayPhase) * (0.08 + this.excite * 0.06);
        this.redRibbonTailPivot.rotation.z = sway - tz * 1.4 - this.headRot.roll * 0.45;
        this.redRibbonTailPivot.rotation.y = Math.cos(this.ribbonSwayPhase * 0.5) * 0.07 + this.headRot.yaw * 0.25;
      }
    }
  }

  // ---- Public API ----

  public resize(): void {
    const parent = this.canvas.parentElement;
    const w = Math.max(1, parent ? parent.clientWidth : this.canvas.clientWidth || 640);
    const h = Math.max(1, parent ? parent.clientHeight : this.canvas.clientHeight || 420);
    const g = this.desktopStage?.geometry ?? null;
    const stageViewActive =
      g !== null &&
      w > g.baseWidth + 2 &&
      Math.abs(h - g.baseHeight) <= Math.max(4, g.baseHeight * 0.05);
    this.stageViewActive = stageViewActive;
    // Cap expanded full-monitor handover stage at 1.0 DPR (-56% 4x MSAA SwapChain GPU Commit)
    // and seated HiDPI desk at 1.25 DPR (-31% permanent WebGL MSAA backbuffer while staying 1:1 on 125% Windows).
    const targetDpr = stageViewActive ? 1.0 : Math.min(1.25, window.devicePixelRatio || 1);
    const dprChanged = Math.abs(this.renderer.getPixelRatio() - targetDpr) > 1e-3;
    if (dprChanged) this.renderer.setPixelRatio(targetDpr);
    this.renderer.getSize(this.viewportSize);
    if (dprChanged || w !== this.viewportSize.x || h !== this.viewportSize.y) {
      this.renderer.setSize(w, h, false);
    }
    this.viewportSize.set(w, h);
    if (stageViewActive && g) {
      // Anchor camera.aspect to the un-expanded base stage before applying setViewOffset so
      // a prior wide-window resize (e.g. delayed Wayland/KWin shrink, #210) never stretches framing.
      this.camera.aspect = g.baseWidth / Math.max(1, g.baseHeight);
      // Extend the original frustum beyond the desk. Its original pixels and
      // the camera distance calculated from its aspect keep their placement.
      this.camera.setViewOffset(g.baseWidth, g.baseHeight, -g.offsetX, -g.offsetY, w, h);
    } else {
      if (this.camera.view?.enabled) this.camera.clearViewOffset();
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this.lastCamKey = '';
    if (stageViewActive && !this.disposed) this.renderer.render(this.scene, this.camera);
  }

  public renderSnapshot(): void {
    if (!this.disposed && !this.isContextLost()) this.renderer.render(this.scene, this.camera);
  }

  public onDesktopStageCancelled(id: number): void {
    if (this.desktopStage?.owns(id)) this.cancelHandover();
  }

  public start(): void {
    if (this.disposed) return;
    this.running = true;
    if (this.displaySleeping || this.rafId !== null || this.idleTimer !== null) return;
    this.lastFrameMs = performance.now();
    this.nextActiveFrameMs = 0;
    this.directRafMs = null;
    this.isIdlePacing = false;
    this.deepSleepFrozen = false;
    this.rafId = requestAnimationFrame(this.renderFrame);
  }

  private cancelInactiveNaiwaDispose(): void {
    if (this.naiwaIdleDisposeTimer !== null) {
      window.clearTimeout(this.naiwaIdleDisposeTimer);
      this.naiwaIdleDisposeTimer = null;
    }
  }

  private scheduleInactiveNaiwaDispose(): void {
    this.cancelInactiveNaiwaDispose();
    if (this.disposed || !this.customAdapters.naiwa || this.activeCustomAdapter === this.customAdapters.naiwa) {
      return;
    }
    this.naiwaIdleDisposeTimer = window.setTimeout(() => {
      this.naiwaIdleDisposeTimer = null;
      this.disposeInactiveCustomAdapters(true);
    }, 25_000);
  }

  private disposeInactiveCustomAdapters(triggerTrim = false): void {
    if (this.disposed) return;
    // Ensure shared headwear is mounted back on the active character before disposing inactive adapters
    this.syncCrownMount();
    this.syncSantaHatMount();
    let disposedAny = false;
    for (const key of Object.keys(this.customAdapters) as Array<'naiwa'>) {
      const adapter = this.customAdapters[key];
      if (!adapter || adapter === this.activeCustomAdapter) continue;
      this.scene.remove(adapter.root);
      adapter.dispose();
      delete this.customAdapters[key];
      disposedAny = true;
    }
    if (disposedAny) {
      try {
        this.renderer.renderLists.dispose();
      } catch {
        // ignore on context loss
      }
      if (triggerTrim) {
        this.onDeepSleep?.();
      }
    }
  }

  public stop(): void {
    this.running = false;
    // This engine is no longer rendering. A hidden decoder must not keep
    // advancing independently and reveal a stale character when we resume.
    if (this.isHandoverActive()) this.cancelHandover();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.isIdlePacing = false;
    this.deepSleepFrozen = false;
    this.nextActiveFrameMs = 0;
    this.directRafMs = null;
  }

  public setDisplaySleeping(sleeping: boolean): void {
    const next = Boolean(sleeping);
    if (this.displaySleeping === next) return;
    this.displaySleeping = next;
    if (next) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.idleTimer !== null) {
        window.clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      this.isIdlePacing = false;
      this.deepSleepFrozen = false;
      this.nextActiveFrameMs = 0;
      this.directRafMs = null;
      this.releaseCachedResources();
    } else if (this.running && !this.disposed && this.rafId === null && this.idleTimer === null) {
      this.deepSleepSinceMs = 0;
      this.deepSleepFrozen = false;
      this.lastFrameMs = performance.now();
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  public setGameActive(active: boolean): void {
    const next = Boolean(active);
    if (this.gameActive === next) return;
    this.gameActive = next;
    if (!next && !this.disposed && this.idleTimer !== null && !this.isIdlePacing) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
      this.nextActiveFrameMs = 0;
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  public setFpsCap(cap: number): void {
    this.fpsCap = cap === 30 ? 30 : cap === 60 ? 60 : 0;
  }

  public setEyeGazeMode(mode: 'screen' | 'window'): void {
    const next = mode === 'window' ? 'window' : 'screen';
    if (this.eyeGazeMode !== next) {
      this.eyeGazeMode = next;
      this.cursorActiveAt = this.elapsed;
      this.wakeRendering();
    }
  }

  public setScreenGazeAnchor(anchor: ScreenGazeAnchorPoint | null): void {
    const next = anchor
      ? {
          x: clamp(Number.isFinite(anchor.x) ? anchor.x : 0.5, 0, 1),
          y: clamp(Number.isFinite(anchor.y) ? anchor.y : 0.5, 0, 1),
        }
      : null;
    if (this.screenGazeAnchor?.x === next?.x && this.screenGazeAnchor?.y === next?.y) {
      return;
    }
    this.screenGazeAnchor = next;
    this.cursorActiveAt = this.elapsed;
    this.wakeRendering();
  }

  public isContextLost(): boolean {
    if (this.disposed) return true;
    try {
      return this.renderer.getContext().isContextLost();
    } catch {
      return true;
    }
  }

  public releaseCachedResources(): void {
    if (this.disposed) return;
    if (this.popups.length === 0) {
      evictIdlePopupTextures();
    }
    if (!this.treatActive && this.treatPopScale <= 0.01) {
      for (const tex of this.treatPouchTexCache.values()) disposeCanvasTexture(tex);
      this.treatPouchTexCache.clear();
      for (const tex of this.treatPureeTexCache.values()) disposeCanvasTexture(tex);
      this.treatPureeTexCache.clear();
    }
    this.disposeInactiveCustomAdapters(false);
  }

  /**
   * Flush Three.js internal render lists & cached textures immediately after external
   * overlays (e.g. DesktopFishingController's 3D sailboat world) are disposed so V8 GC
   * and Chromium's GPU process reclaim freed buffers promptly.
   */
  public onExternalResourcesDisposed(): void {
    if (this.disposed) return;
    try {
      this.renderer.renderLists.dispose();
    } catch {
      // ignore on context loss
    }
    this.releaseCachedResources();
    if (!this.displaySleeping && !this.isContextLost()) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelHandover();
    this.cancelInactiveNaiwaDispose();
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.stop();
    if (this.knittingProps3d) {
      this.scene.remove(this.knittingProps3d.root);
      this.knittingProps3d.dispose();
      this.knittingProps3d = null;
    }
    if (this.santaHat3d) {
      this.santaHat3d.root.removeFromParent();
      this.santaHat3d.dispose();
      this.santaHat3d = null;
    }
    if (this.crownGroup) {
      this.crownGroup.removeFromParent();
      this.crownGroup.traverse((obj) => {
        const m = obj as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mat = m.material;
        if (Array.isArray(mat)) {
          for (const item of mat) item.dispose();
        } else if (mat) {
          mat.dispose();
        }
      });
      this.crownGroup = null;
    }
    for (const adapter of Object.values(this.customAdapters)) {
      if (!adapter) continue;
      this.scene.remove(adapter.root);
      adapter.dispose();
    }
    if (this.plazaCustomAdapter) {
      this.scene.remove(this.plazaCustomAdapter.root);
      this.plazaCustomAdapter.dispose();
      this.plazaCustomAdapter = null;
    }
    this.plazaCustomSig = '';
    this.activeCustomAdapter = null;
    this.nameTag3d.dispose();
    this.desk.dispose();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) {
        for (const m of mat) {
          const anyMat = m as unknown as { map?: THREE.Texture | null };
          anyMat.map?.dispose();
          m.dispose();
        }
      } else if (mat) {
        const anyMat = mat as unknown as { map?: THREE.Texture | null };
        anyMat.map?.dispose();
        mat.dispose();
      }
    });
    for (const tex of this.treatPouchTexCache.values()) disposeCanvasTexture(tex);
    this.treatPouchTexCache.clear();
    for (const tex of this.treatPureeTexCache.values()) disposeCanvasTexture(tex);
    this.treatPureeTexCache.clear();
    this.capGeoStart.dispose();
    this.capGeoEnd.dispose();
    disposeSharedActorLayer();
    disposeSpriteTexCache();
    this.renderer.dispose();
    try {
      this.renderer.forceContextLoss();
    } catch {
      // Ignore if context already lost
    }
  }

  private readonly renderFrame = (nowMs: number): void => {
    if (this.disposed) return;
    const frameId = this.rafId;

    // Continuously track native display VSync interval across direct rAF pairs so dragging
    // from a 60 Hz monitor onto a 90/120/144/240 Hz display updates pacing immediately (PR #141).
    if (this.directRafMs !== null && nowMs > this.directRafMs) {
      const gap = nowMs - this.directRafMs;
      if (gap >= 2.5 && gap <= 25) {
        this.refreshMs = Math.min(1000 / 60, gap);
      }
    }
    this.directRafMs = nowMs;

    // Phase-locked pure VSync rAF cadence gating while active (30 FPS eco or 60 FPS cap):
    // skips WebGL draw calls on surplus high-Hz VSync edges without Windows unfocused setTimeout 15.6ms jitter!
    const gameEcoActive = this.gameActive && this.fpsCap !== 60;
    const eco30 = gameEcoActive || this.fpsCap === 30;
    if (!this.isIdlePacing && this.nextActiveFrameMs > 0) {
      const margin = Math.min(2.2, this.refreshMs * 0.35);
      if (nowMs + margin < this.nextActiveFrameMs) {
        this.rafId = requestAnimationFrame(this.renderFrame);
        return;
      }
    }

    const workStart = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.update(dt);
    this.externalRenderHook?.(dt);
    if (this.externalRenderHook && !this.privacyMode && !this.treatActive) {
      this.updateNameTag3D(dt);
      this.catRoot.updateMatrixWorld(true);
    }
    this.renderer.render(this.scene, this.camera);

    if (this.rafId !== frameId) return;

    const headsetSettling =
      Math.abs(this.sHeadset.v) > 0.02 ||
      Math.abs(this.sHeadset.x - (this.headsetOn ? 1 : 0)) > 0.01;

    // Sleep particles continue drawing at the idle rate.
    const busy =
      this.elapsed - this.lastInput < 3.0 ||
      this.elapsed - this.cursorActiveAt < 2.8 ||
      this.isCross ||
      this.petting ||
      this.idleAct !== null ||
      this.scruffAmt > 0.02 ||
      this.dizzyAmt > 0.02 ||
      (this.peekAmt > 0.01 && this.peekAmt < 0.99) ||
      Math.abs(this.sPeek.v) > 0.02 ||
      Math.abs(this.sPeekHover.v) > 0.02 ||
      this.boopAmt > 0.02 ||
      this.chinAmt > 0.02 ||
      this.tailGlanceAmt > 0.02 ||
      this.tailYowlAmt > 0.02 ||
      this.tailRecoil > 0.02 ||
      this.isHandoverActive() ||
      this.treatActive ||
      Boolean(this.externalRenderHook) ||
      this.treatPopScale > 0.01 ||
      this.treatLickAmt > 0.01 ||
      this.treatBlissAmt > 0.01 ||
      this.elapsed < this.curiousUntil ||
      (this.desk.isGamepadActive() && (this.gpInputLive || this.gpTailReach > 0.02 || this.elapsed - this.lastGamepadInput < 1.25)) ||
      this.popups.length > 0 ||
      this.fxList.some((fx) => fx.kind !== 'z') ||
      (this.sleepAmt > 0.02 && this.sleepAmt < 0.98) ||
      (this.knitAmt > 0.01 && this.knitAmt < 0.96) ||
      this.thinkAmt > 0.02 ||
      this.agentThinking ||
      this.elapsed < this.santaHatPopUntil ||
      (this.privacyClose > 0.01 && this.privacyClose < 0.99) ||
      (this.privacyMode && this.elapsed - this.privacyTypingAt < 0.5) ||
      headsetSettling ||
      this.paws.L.spring.v.lengthSq() > 0.0025 ||
      this.paws.R.spring.v.lengthSq() > 0.0025 ||
      (this.paws.L.tuckWeight > 0.01 && this.paws.L.tuckWeight < 0.99) ||
      (this.paws.R.tuckWeight > 0.01 && this.paws.R.tuckWeight < 0.99) ||
      Math.abs(this.sShift.v) > 0.015 ||
      Math.abs(this.sYaw.v) > 0.02 ||
      Math.abs(this.sPitch.v) > 0.02 ||
      Math.abs(this.sRoll.v) > 0.02 ||
      Math.abs(this.sGazeX.v) > 0.03 ||
      Math.abs(this.sGazeY.v) > 0.03 ||
      Boolean((this.activeCustomAdapter as { isAnimating?: () => boolean } | null)?.isAnimating?.()) ||
      Math.abs(this.sOrbitAz.v) > 0.05 ||
      Math.abs(this.sOrbitEl.v) > 0.05;

    // Trigger one-time OS working-set trim & progressive deep-sleep hibernation once deeply asleep
    // (10 FPS -> 4 FPS @ 30s -> 2 FPS @ 5m -> true 0 FPS @ 10m; exact parity with 2D catEngine #161!)
    if (this.sleepAmt > 0.96) {
      if (this.deepSleepSinceMs === 0) {
        this.deepSleepSinceMs = nowMs;
      }
      if (!this.sleepTrimSent) {
        this.sleepTrimSent = true;
        this.releaseCachedResources();
        this.onDeepSleep?.();
      }
    } else if (this.sleepAmt < 0.2) {
      this.sleepTrimSent = false;
      this.deepSleepSinceMs = 0;
      this.deepSleepFrozen = false;
    } else if (this.sleepAmt <= 0.95) {
      this.deepSleepSinceMs = 0;
      this.deepSleepFrozen = false;
    }

    // Smart adaptive frame pacing:
    // - While active/busy: phase-locked pure VSync rAF (immediately respects 60/30 FPS cap across
    //   60/90/120/144/240 Hz live monitor switches with zero Windows unfocused setTimeout jitter!)
    // - While a handover is preparing (`pending`): pace the stationary 3D cat at ~15 FPS so
    //   slow/integrated GPUs (e.g. Loongson / WebKitGTK) devote main-thread & GPU bandwidth to
    //   asset decoding + stage expansion; `onReady` immediately wakes full-speed playback.
    // - Idle awake: ~18 FPS (55ms); Deep sleep: ~12 FPS (85ms) via low-power timer
    const handoverPending =
      this.film !== null && !this.film.visible && this.film.player.state === 'pending';
    if (busy && !handoverPending) {
      if (gameEcoActive) {
        // Heavy GPU / CAD / game foreground: release VSync rAF between frames so Chromium's
        // compositor & Windows DWM/MPO/VRR stay idle instead of waking at 120-240 Hz over DirectX viewports.
        this.nextActiveFrameMs = 0;
        this.directRafMs = null;
        const workMs = performance.now() - workStart;
        const sleepMs = Math.max(8, Math.round(42 - workMs - this.refreshMs * 0.35));
        this.rafId = null;
        this.isIdlePacing = false;
        this.idleTimer = window.setTimeout(() => {
          this.idleTimer = null;
          if (this.disposed) return;
          this.rafId = requestAnimationFrame(this.renderFrame);
        }, sleepMs);
        return;
      }
      const interval = 1000 / (eco30 ? 30 : 60);
      const prev = this.nextActiveFrameMs;
      this.nextActiveFrameMs =
        prev > 0 && nowMs - prev < interval ? prev + interval : nowMs + interval;
      this.isIdlePacing = false;
      this.rafId = requestAnimationFrame(this.renderFrame);
      return;
    }

    this.nextActiveFrameMs = 0;
    this.directRafMs = null;
    const workMs = performance.now() - workStart;
    const sleepDurMs =
      this.sleepAmt > 0.96 && this.deepSleepSinceMs > 0
        ? Math.max(0, nowMs - this.deepSleepSinceMs)
        : 0;

    // After 10 minutes of uninterrupted deep sleep with no remaining FX/popups, freeze WebGL at
    // true 0 FPS so Windows/macOS/Linux GPU processes shed swapchain & command-buffer RAM.
    if (
      !this.embedded &&
      !handoverPending &&
      !this.externalRenderHook &&
      !this.knittingActive &&
      !this.agentThinking &&
      sleepDurMs >= 600_000 &&
      this.popups.length === 0 &&
      this.fxList.length === 0
    ) {
      this.rafId = null;
      this.idleTimer = null;
      this.isIdlePacing = true;
      this.deepSleepFrozen = true;
      this.releaseCachedResources();
      this.onDeepSleep?.();
      return;
    }

    const targetMs = handoverPending
      ? 66
      : this.knittingActive && this.knitAmt >= 0.96
        ? this.embedded || this.knittingTimeScale > 1
          ? 33
          : this.knittingSessionSec >= 120
            ? 100
            : 66
      : this.sleepAmt > 0.96
        ? sleepDurMs >= 300_000
          ? 500
          : sleepDurMs >= 30_000
            ? 250
            : gameEcoActive
              ? 110
              : 100
        : gameEcoActive
          ? 75
          : 55;
    const sleepMs = Math.max(4, Math.round(targetMs - workMs - this.refreshMs * 0.35));

    this.rafId = null;
    this.isIdlePacing = true;
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      this.isIdlePacing = false;
      if (this.disposed || this.displaySleeping || !this.running) return;
      this.rafId = requestAnimationFrame(this.renderFrame);
    }, sleepMs);
  };

  private createCustomAdapter(
    id: 'naiwa',
    NaiwaCtor: typeof import('./naiwaCharacter3d').NaiwaCharacter3D,
  ): Character3DAdapter {
    let adapter = this.customAdapters[id];
    if (!adapter) {
      let created: Character3DAdapter | null = null;
      created = new NaiwaCtor({
        desk: this.desk,
        getPawKeyIds: () => ({ left: this.paws.L.keyId, right: this.paws.R.keyId }),
        warmupGpu: async (group, lightGroup, extraTextures) => {
          if (this.disposed || this.isContextLost() || !created) return;
          // Temporarily mark visible only across synchronous compileAsync() initiation so Three.js
          // collects the exact scoped light rig (1 Hemi + 3 Dir) with zero duplicate traversal and zero flash.
          const prevRootVis = created.root.visible;
          const prevGroupVis = group.visible;
          const prevLightVis = lightGroup.visible;
          created.root.visible = true;
          group.visible = true;
          lightGroup.visible = true;
          created.root.updateMatrixWorld(true);
          let compilePromise: Promise<THREE.Object3D> | null = null;
          try {
            compilePromise = this.renderer.compileAsync(created.root, this.camera);
          } catch {
            compilePromise = null;
          } finally {
            created.root.visible = prevRootVis;
            group.visible = prevGroupVis;
            lightGroup.visible = prevLightVis;
          }

          const textures = new Set<THREE.Texture>(extraTextures);
          group.traverse((obj) => {
            const m = obj as THREE.Mesh;
            if (!m.isMesh || !m.material) return;
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            for (const mat of mats) {
              const anyMat = mat as unknown as Record<string, unknown>;
              for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
                const tex = anyMat[k] as THREE.Texture | null | undefined;
                if (tex && tex.isTexture) textures.add(tex);
              }
            }
          });
          for (const tex of textures) {
            if (this.disposed || this.isContextLost()) return;
            try {
              this.renderer.initTexture(tex);
            } catch {
              // ignore upload error on context loss
            }
          }
          if (compilePromise) {
            try {
              await compilePromise;
            } catch {
              // ignore compile errors on context loss
            }
          }
          // Pre-build WebGLMorphtargets DataArrayTexture, VAOs & skeleton boneTexture into a 1×1 offscreen target
          // while group is still hidden so the reveal frame hits 100% warm GPU caches with zero stutter.
          if (!this.disposed && !this.isContextLost()) {
            const prevRootVis2 = created.root.visible;
            const prevGroupVis2 = group.visible;
            const prevLightVis2 = lightGroup.visible;
            const prevTarget = this.renderer.getRenderTarget();
            const rt = new THREE.WebGLRenderTarget(1, 1);
            try {
              created.root.visible = true;
              group.visible = true;
              lightGroup.visible = true;
              this.renderer.setRenderTarget(rt);
              this.renderer.render(created.root, this.camera);
            } catch {
              // ignore offscreen warmup errors on context loss
            } finally {
              this.renderer.setRenderTarget(prevTarget);
              created.root.visible = prevRootVis2;
              group.visible = prevGroupVis2;
              lightGroup.visible = prevLightVis2;
              rt.dispose();
            }
          }
        },
        onLoaded: () => {
          if (!this.disposed && created) {
            if (this.activeCustomAdapter === created) {
              this.setSeatedCatVisible(false);
              this.syncCrownMount();
              this.syncSantaHatMount();
              this.syncDeskFloorShadows();
            }
            this.wakeRendering();
          }
        },
      });
      adapter = created;
      this.customAdapters[id] = adapter;
      this.scene.add(adapter.root);
    }
    return adapter;
  }

  private ensureCustomAdapterLoaded(id: 'naiwa'): void {
    if (this.customAdapters[id] || this.customAdapterLoading.has(id)) return;
    this.customAdapterLoading.add(id);
    const modPromise = (this.naiwaModulePromise ??= import('./naiwaCharacter3d'));
    void modPromise
      .then(({ NaiwaCharacter3D }) => {
        this.customAdapterLoading.delete(id);
        if (this.disposed || this.currentSkin?.id !== id) return;
        const adapter = this.createCustomAdapter(id, NaiwaCharacter3D);
        for (const [k, a] of Object.entries(this.customAdapters)) {
          if (a && k !== id) a.setVisible(false);
        }
        this.activeCustomAdapter = adapter;
        if (this.currentSkin) adapter.setSkin?.(this.currentSkin);
        adapter.setVisible(true);
        this.syncCrownMount();
        this.syncSantaHatMount();
        const customReady = adapter.isReady?.() !== false;
        this.setSeatedCatVisible(!customReady);
        this.syncDeskFloorShadows();
        this.wakeRendering();
      })
      .catch((err) => {
        this.customAdapterLoading.delete(id);
        console.warn('[KuroCat-3D] failed to lazy-load custom character adapter:', id, err);
      });
  }

  private computePlazaCustomSig(spec: PlazaCharacter3DInput | null): string {
    if (!spec) return '';
    if (spec.kind === 'procedural_3d') {
      const p = spec.procedural3d;
      const prims = p.primitives || [];
      return `proc:${spec.id}:${prims.length}:${p.accentColor || ''}:${JSON.stringify(prims[0] ?? null)}:${JSON.stringify(prims[prims.length - 1] ?? null)}`;
    }
    const g = spec.glb3d;
    return `glb:${spec.id}:${g.assetId || ''}:${g.dataUrl ? g.dataUrl.length : g.url || ''}:${g.scale ?? 1}:${g.offsetY ?? 0}:${g.facingYaw ?? 0}`;
  }

  public setPlazaCustomCharacter(spec: PlazaCharacter3DInput | null): void {
    const nextSig = this.computePlazaCustomSig(spec);
    if (nextSig === this.plazaCustomSig) {
      if (this.plazaCustomAdapter && this.currentSkin?.id !== 'naiwa') {
        if (this.activeCustomAdapter && this.activeCustomAdapter !== this.plazaCustomAdapter) {
          this.activeCustomAdapter.setVisible(false);
        }
        this.activeCustomAdapter = this.plazaCustomAdapter;
        this.plazaCustomAdapter.setVisible(true);
        const ready = this.plazaCustomAdapter.isReady?.() !== false;
        this.setSeatedCatVisible(!ready);
        this.wakeRendering();
      }
      return;
    }

    this.plazaCustomSig = nextSig;
    this.plazaCustomLoadToken += 1;
    const token = this.plazaCustomLoadToken;

    if (this.plazaCustomAdapter) {
      const prev = this.plazaCustomAdapter;
      this.plazaCustomAdapter = null;
      if (this.activeCustomAdapter === prev) {
        this.activeCustomAdapter = null;
      }
      prev.setVisible(false);
      this.scene.remove(prev.root);
      prev.dispose();
    }

    if (!spec) {
      if (this.currentSkin?.id !== 'naiwa') {
        this.setSeatedCatVisible(true);
      }
      this.syncCrownMount();
      this.syncSantaHatMount();
      this.syncDeskFloorShadows();
      this.wakeRendering();
      return;
    }

    const modPromise = (this.plazaModulePromise ??= import('./plazaCharacter3d'));
    void modPromise
      .then(({ PlazaProcedural3DAdapter, PlazaGlb3DAdapter }) => {
        if (this.disposed || token !== this.plazaCustomLoadToken) return;
        let created: Character3DAdapter;
        if (spec.kind === 'procedural_3d') {
          created = new PlazaProcedural3DAdapter(spec.id, spec.procedural3d);
        } else {
          created = new PlazaGlb3DAdapter(spec.id, spec.glb3d, () => {
            if (this.disposed || token !== this.plazaCustomLoadToken) return;
            if (this.activeCustomAdapter === created) {
              this.setSeatedCatVisible(false);
              this.syncCrownMount();
              this.syncSantaHatMount();
              this.syncDeskFloorShadows();
            }
            this.wakeRendering();
          });
        }
        this.plazaCustomAdapter = created;
        this.scene.add(created.root);

        if (this.currentSkin?.id !== 'naiwa') {
          if (this.activeCustomAdapter && this.activeCustomAdapter !== created) {
            this.activeCustomAdapter.setVisible(false);
          }
          if (this.treatActive) this.stopTreatMode();
          this.activeCustomAdapter = created;
          created.setVisible(true);
          const ready = created.isReady?.() !== false;
          this.setSeatedCatVisible(!ready);
          this.syncCrownMount();
          this.syncSantaHatMount();
          this.syncDeskFloorShadows();
          this.wakeRendering();
        }
      })
      .catch((err) => {
        console.warn('[KuroCat-3D] failed to lazy-load Plaza 3D character:', spec.id, err);
      });
  }

  public setCatSkin(skin: CatSkinConfig): void {
    this.clearPendingHandoverCoalesce(true);
    if (this.film) this.releaseCastHandover();
    this.currentSkin = skin;
    if (skin.id === 'naiwa') {
      if (this.plazaCustomAdapter) {
        this.plazaCustomAdapter.setVisible(false);
      }
      if (this.treatActive) this.stopTreatMode();

      this.cancelInactiveNaiwaDispose();
      const existingAdapter = this.customAdapters[skin.id];
      if (existingAdapter) {
        for (const [k, a] of Object.entries(this.customAdapters)) {
          if (a && k !== skin.id) a.setVisible(false);
        }
        this.activeCustomAdapter = existingAdapter;
        existingAdapter.setSkin?.(skin);
        existingAdapter.setVisible(true);
        this.syncCrownMount();
        this.syncSantaHatMount();
        const customReady = existingAdapter.isReady?.() !== false;
        this.setSeatedCatVisible(!customReady);
      } else {
        this.activeCustomAdapter = null;
        this.setSeatedCatVisible(true);
        this.syncCrownMount();
        this.syncSantaHatMount();
        this.ensureCustomAdapterLoaded(skin.id);
      }

      const p = resolveFurPalette3D(skin, this.renderStyle);
      this.currentPalette = p;
      this.desk.setAccentColors(p.accent, p.accentRight);
      this.desk.setStyle(this.renderStyle);
      this.desk.syncPrivacyLabel(false);
      // Clear any cat-only audio/mood/drag-swing state when switching to Naiwa
      catAudio.setPurrIntensity(0);
      this.petting = false;
      this.petUntil = -100;
      this.chinUntil = -100;
      this.isCross = false;
      this.annoy = 0;
      this.dizzyAmt = 0;
      this.boopUntil = -100;
      this.idleAct = null;
      this.scruffAmt = 0;
      this.scruffSwing = 0;
      this.scruffDemoUntil = -100;
      this.tailGlanceUntil = -100;
      this.tailYowlStartAt = -100;
      this.syncDeskFloorShadows();
      this.wakeRendering();
      return;
    }

    if (this.activeCustomAdapter && this.activeCustomAdapter !== this.plazaCustomAdapter) {
      this.activeCustomAdapter.setVisible(false);
      this.activeCustomAdapter = this.plazaCustomAdapter;
      this.scheduleInactiveNaiwaDispose();
    }
    if (this.plazaCustomAdapter) {
      this.activeCustomAdapter = this.plazaCustomAdapter;
      this.plazaCustomAdapter.setVisible(true);
    }
    this.desk.deskGroup.scale.setScalar(1);
    this.desk.deskGroup.position.set(0, 0, 0);
    this.desk.boardGroup.position.set(0.24, 0.015, 1.08);
    this.syncDeskFloorShadows();
    const plazaReady = Boolean(this.plazaCustomAdapter && this.plazaCustomAdapter.isReady?.() !== false);
    this.setSeatedCatVisible(!plazaReady);
    this.syncCrownMount();
    this.syncSantaHatMount();
    if (this.santaHat3d) {
      this.santaHat3d.snapVisible(
        !isNonCatBreedId(skin.id) &&
          this.knittingPersisted.santaHatUnlocked &&
          this.knittingPersisted.wearSantaHat &&
          !this.crownVisible,
      );
    }
    this.applyContourGeometry(skin);
    this.collarGroup.visible = this.collarId !== 'none' && !this.nameTag3d.isCollarTagActive();
    const p = resolveFurPalette3D(skin, this.renderStyle);
    this.currentPalette = p;
    this.furSystem.applyPalette(p, skin.spots || []);
    this.desk.setAccentColors(p.accent, p.accentRight);
    this.desk.setStyle(this.renderStyle);

    this.toeMat.color.set(this.plushFurConfig?.toeColor || p.toe);
    this.whiskerMat.color.set(p.whisker);
    this.whiskerMat.opacity = p.whiskerOpacity;
    this.blushMat.color.set(p.blush || '#f4889e');
    this.lidArcMat.color.set(p.lid);
    this.squintMat.color.set(p.squintLine);
    this.tuckLineMat.color.set(p.isDarkFur ? '#b2b8c4' : '#7b6e64');
    this.tuckLineMat.opacity = p.isDarkFur ? 0.36 : 0.24;

    const showNose = Boolean(p.nose) && this.currentContour.noseShape !== 'none';
    this.mouthEnabled = Boolean(p.mouth) && this.currentContour.mouthShape !== 'none';
    this.faceGroup.visible = showNose || this.mouthEnabled;
    this.noseMesh.visible = showNose;
    this.noseRimMesh.visible = false;
    this.yowlFangsGroup.visible = false;
    this.mouthTube.mesh.visible = this.mouthEnabled;
    this.blepMesh.visible = this.mouthEnabled && this.currentContour.mouthShape === 'blep';
    if (p.nose) this.noseMat.color.set(p.nose);
    if (p.mouth) this.mouthMat.color.set(p.mouth);
    this.eyebrowMat.color.set(p.eyebrow || p.lid);

    const pupilShapeCode =
      this.currentContour.pupilShape === 'round'
        ? 1
        : this.currentContour.pupilShape === 'slit'
          ? 2
          : this.currentContour.pupilShape === 'dot'
            ? 3
            : 0;

    const lashCol = p.isDarkFur ? '#0b0c10' : p.lid;
    for (const e of this.eyes) {
      const topCol = e.s === 1 && p.rightEyeTop ? p.rightEyeTop : p.eyeTop;
      const botCol = e.s === 1 && p.rightEyeBottom ? p.rightEyeBottom : p.eyeBottom;
      (e.mat.uniforms.uEyeTop.value as THREE.Color).set(topCol);
      (e.mat.uniforms.uEyeBottom.value as THREE.Color).set(botCol);
      (e.mat.uniforms.uPupilCol.value as THREE.Color).set(p.pupil);
      (e.mat.uniforms.uLashCol.value as THREE.Color).set(lashCol);
      e.mat.uniforms.uRestSquint.value = this.currentContour.eyeSquint;
      e.mat.uniforms.uRestCross.value = p.restCross ?? 0;
      e.mat.uniforms.uLowerSquint.value = p.lowerSquint ?? 0;
      e.mat.uniforms.uEyelinerAmt.value = p.eyelinerAmt ?? 0;
      e.mat.uniforms.uPupilShape.value = pupilShapeCode;
      e.mat.uniforms.uIs3D.value = this.renderStyle === '3d' ? 1.0 : 0.0;
      e.mat.uniforms.uLimbalAmt.value = p.isDarkFur ? 0.22 : 0.56;
      e.mat.uniforms.uEyeliner.value = this.eyeEyeliner ? 1.0 : 0.0;
    }
    this.wakeRendering();
  }

  public setRenderStyle(style: RenderStyle3D): void {
    if (this.renderStyle === style) return;
    if (this.film) this.cancelHandover();
    this.renderStyle = style;
    const is3d = style === '3d' ? 1 : 0;
    for (const m of this.headsetShaderMats) {
      m.uniforms.uIs3D.value = is3d;
    }
    this.nameTag3d.setRenderStyle3D(style === '3d');
    if (this.currentSkin) {
      this.setCatSkin(this.currentSkin);
    }
  }

  public isHandoverActive(): boolean {
    return this.film !== null || this.handoverCoalesceTimer !== null;
  }

  private clearPendingHandoverCoalesce(endStage = false): void {
    const hadPending = this.handoverCoalesceTimer !== null;
    if (this.handoverCoalesceTimer !== null) {
      window.clearTimeout(this.handoverCoalesceTimer);
      this.handoverCoalesceTimer = null;
    }
    this.pendingHandoverFrom = null;
    this.pendingHandoverTarget = null;
    if (endStage && hadPending && !this.film) {
      void this.desktopStage?.end();
    }
  }

  private setSeatedCatVisible(visible: boolean): void {
    const customReady = Boolean(this.activeCustomAdapter && this.activeCustomAdapter.isReady?.() !== false);
    const show = visible && !customReady;
    this.catRoot.visible = show;
    this.tailLimb.fill.mesh.visible = show;
    for (const c of this.tailLimb.caps) c.visible = show;
    for (const arm of this.arms) {
      arm.limb.fill.mesh.visible = show;
      for (const c of arm.limb.caps) c.visible = show;
      arm.paw.visible = show;
    }
    if (!show) {
      this.angerSprite.visible = false;
      this.treatGroup.visible = false;
      for (const st of this.dizzyStars) st.visible = false;
    }
  }

  public cancelHandover(): void {
    const pendingTarget = this.pendingHandoverTarget;
    this.clearPendingHandoverCoalesce(true);
    if (this.film) {
      this.finishCastHandover(false);
    } else if (pendingTarget) {
      this.setCatSkin(pendingTarget);
      this.resetSeatedRestPose();
    }
  }

  private finishCastHandover(completed: boolean): void {
    if (!this.film) return;
    const { nextSkin } = this.film;
    this.releaseCastHandover(completed);
    this.setCatSkin(nextSkin);
    this.resetSeatedRestPose();
    // Motion sampled during the film belongs to the previous cat. Fresh
    // pointer input (or a button still held) can engage the new cat's paw.
    if (completed) this.lastMouse = -Infinity;
    this.lastInput = this.elapsed;
  }

  private releaseCastHandover(allowYowlTail = false, keepStage = false): void {
    const film = this.film;
    if (!film) return;
    this.film = null;
    film.player.dispose();
    if (!keepStage) {
      void this.desktopStage?.end();
    }
    if (film.yowled && !allowYowlTail) catAudio.stopHandoverYowl();
    this.setSeatedCatVisible(true);
    // Reclaim decoded handover bitmap working set shortly after returning to the 3D seated cat
    if (!keepStage && typeof window !== 'undefined' && this.onDeepSleep) {
      window.setTimeout(() => {
        if (!this.disposed && !this.film && this.handoverCoalesceTimer === null) {
          this.onDeepSleep?.();
        }
      }, 2500);
    }
  }

  private handoverInterrupted(): boolean {
    return (
      this.privacyMode ||
      this.treatActive ||
      this.peekEdge !== 'none' ||
      this.peekPreviewEdge !== 'none' ||
      this.isDragging ||
      this.scruffAmt > 0.25
    );
  }

  private matchesCastView(): boolean {
    return (
      this.renderStyle === '3d' &&
      Math.abs(this.orbitAzimuthTarget) < 2 &&
      Math.abs(this.orbitElevTarget - 24.5) < 2 &&
      Math.abs(this.sOrbitAz.x) < 2 &&
      Math.abs(this.sOrbitEl.x - 24.5) < 2
    );
  }

  /** Snaps the live seated cat (body deform, head, ears, eyes, arms, tail) into its neutral idle rest pose. */
  private resetSeatedRestPose(): void {
    this.catRoot.position.copy(this.homePos);
    this.catRoot.rotation.set(0, 0, 0);
    this.catRoot.scale.setScalar(0.90);
    this.catShadow.rotation.set(-Math.PI / 2, 0, 0);
    this.sMouseLean.set(0);
    this.bend.x = 0;
    this.bend.z = 0;
    this.bend.squash = 0;
    this.bend.bellySwell = 0;
    this.headRot.pitch = -0.04;
    this.headRot.yaw = 0;
    this.headRot.roll = 0;
    this.tailYowlStartAt = -100;
    this.tailYowlAmt = 0;
    this.tailYowlWidth = 1;
    this.deformCatBody();
    this.placeHeadAndCollar(0);
    this.yawnGroup.visible = false;
    this.yowlGroup.visible = false;
    this.mouthTube.mesh.visible = this.mouthEnabled;

    const floppy = this.currentContour.earShape === 'floppy';
    const folded = this.currentContour.earShape === 'folded';
    for (const e of this.ears) {
      if (floppy) {
        e.group.rotation.z = -e.s * e.tilt;
        e.group.rotation.x = -0.02;
        e.group.position.set(e.s * this.earMountX, this.earMountY, this.earMountZ);
      } else if (folded) {
        e.group.rotation.z = -e.s * e.tilt;
        e.group.rotation.x = 0.0;
        e.group.position.set(e.s * this.earMountX, this.earMountY, this.earMountZ);
      } else {
        e.group.rotation.z = -e.s * e.tilt;
        e.group.rotation.x = -0.06;
        e.group.position.set(e.s * this.earMountX, this.earMountY, this.earMountZ);
      }
    }

    const eScale = this.currentContour.eyeScale;
    const eAspect = this.currentContour.eyeAspect;
    const pMul = this.currentContour.pupilScale * eScale;
    const pShape = this.currentContour.pupilShape;
    const irisRx = 0.156 * eScale;
    const irisRy = Math.max(0.02, 0.136 * eScale * eAspect);
    let pRx: number;
    let pRy: number;
    if (pShape === 'round') {
      const maxR = Math.max(0.028, Math.min(irisRx - 0.010, irisRy - 0.007));
      const rCircle = clamp(0.110 * pMul, 0.028, maxR);
      pRx = rCircle;
      pRy = rCircle;
    } else if (pShape === 'slit') {
      pRx = clamp(0.030 * pMul, 0.016, irisRx - 0.018);
      pRy = clamp(0.104 * pMul * eAspect, 0.036, irisRy - 0.006);
    } else if (pShape === 'dot') {
      const maxR = Math.max(0.018, Math.min(irisRx - 0.018, irisRy - 0.008));
      const rDot = clamp(0.040 * pMul, 0.018, maxR);
      pRx = rDot;
      pRy = rDot;
    } else {
      pRx = clamp(0.064 * pMul, 0.024, irisRx - 0.018);
      pRy = clamp(0.094 * pMul * eAspect, 0.032, irisRy - 0.008);
    }
    for (const e of this.eyes) {
      e.mesh.visible = true;
      e.closedArc.visible = false;
      e.happyArc.visible = false;
      e.squintSlit.visible = false;
      (e.mat.uniforms.uScale.value as THREE.Vector2).set(irisRx / this.eyePatchRx, irisRy / this.eyePatchRy);
      e.mat.uniforms.uTilt.value = e.s * -(0.06 + this.currentContour.eyeTilt);
      (e.mat.uniforms.uPupilCenter.value as THREE.Vector2).set(0, 0);
      (e.mat.uniforms.uPupilRad.value as THREE.Vector2).set(pRx / irisRx, pRy / irisRy);
      e.mat.uniforms.uCross.value = 0;
      e.mat.uniforms.uCurious.value = 0;
      e.mat.uniforms.uDizzy.value = 0;
    }

    this.catRoot.updateMatrixWorld(true);
    const restChubby = this.currentContour.bodyChubbiness;
    for (const arm of this.arms) {
      const pawTrack = arm.s < 0 ? this.paws.L : this.paws.R;
      arm.mouseBlend = 0;
      arm.shoulderLocal.set(arm.s * 0.35 * restChubby, 0.86, 0.38 * restChubby);
      this.tmpPawLocal.set(arm.s * 0.24 * restChubby, 0.16, 0.56 * restChubby);
      this.attachLocal(this.tmpPawLocal, pawTrack.pos);
      pawTrack.last.copy(pawTrack.pos);
      pawTrack.spring.x.copy(pawTrack.pos);
      pawTrack.spring.v.set(0, 0, 0);
      this.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(pawTrack.pos);
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.36);
      arm.c1.x += arm.s * 0.055 * restChubby;
      arm.c1.y -= 0.02;
      arm.c1.z += 0.105 * restChubby;
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72);
      arm.c2.x += arm.s * 0.022 * restChubby;
      arm.c2.y -= 0.02;
      arm.c2.z += 0.082 * restChubby;
      arm.limb.update(
        (uu, out) => {
          const m = 1 - uu;
          const m2 = m * m;
          const u2 = uu * uu;
          out.set(
            m2 * m * arm.shoulder.x + 3 * m2 * uu * arm.c1.x + 3 * m * u2 * arm.c2.x + u2 * uu * arm.hand.x,
            m2 * m * arm.shoulder.y + 3 * m2 * uu * arm.c1.y + 3 * m * u2 * arm.c2.y + u2 * uu * arm.hand.y,
            m2 * m * arm.shoulder.z + 3 * m2 * uu * arm.c1.z + 3 * m * u2 * arm.c2.z + u2 * uu * arm.hand.z,
          );
        },
        (uu) => {
          const swell = 1 + 0.20 * Math.sin((clamp(uu, 0, 0.84) / 0.84) * Math.PI);
          return (
            mix(0.142, 0.102, smoothstep(0.12, 0.96, uu)) *
            swell *
            mix(0.80, 1.0, smoothstep(0.0, 0.18, uu))
          );
        },
      );
      arm.paw.position.set(arm.hand.x, arm.hand.y - 0.006, arm.hand.z + 0.016);
      arm.paw.scale.set(0.138, 0.092, 0.128);
      arm.paw.rotation.set(0, 0, 0);
    }
    const activeTailRestPts = this.tailStyle === 'plume' ? this.tailPlumeRestPts : this.tailRestPts;
    for (let i = 0; i < activeTailRestPts.length; i++) {
      this.attachLocal(activeTailRestPts[i], this.tailCurve.points[i]);
    }
    this.tailLimb.update(
      (uu, out) => this.tailCurve.getPoint(uu, out),
      (uu) => this.tailRadiusAt(uu),
    );
  }

  private launchCastHandover(prevSkin: CatSkinConfig, nextSkin: CatSkinConfig): void {
    if (
      !this.disposed &&
      isCastSkin(prevSkin) &&
      isCastSkin(nextSkin) &&
      prevSkin.id !== nextSkin.id &&
      this.matchesCastView() &&
      !this.handoverInterrupted()
    ) {
      if (this.currentSkin?.id !== prevSkin.id) this.setCatSkin(prevSkin);
      const stage = this.desktopStage;
      const pixelsPerWorldUnit = () =>
        (this.canvas.height * this.camera.projectionMatrix.elements[5]) /
        (2 * this.camera.position.distanceTo(this.camAnchor));
      const player = new CastHandover(
        this.camAnchor,
        prevSkin.id,
        nextSkin.id,
        pixelsPerWorldUnit,
        stage
          ? async (film) => {
              const expanded = await stage.begin();
              if (this.film?.player !== film || this.disposed) return false;
              const g = stage.geometry;
              return expanded && g !== null && g.width > g.baseWidth + 80 ? true : 'narrow';
            }
          : undefined,
        () => ({ collar: this.collarId, headphones: this.headsetOn }),
        () => {
          if (!this.disposed && !this.film && this.handoverCoalesceTimer === null) {
            this.onDeepSleep?.();
          }
        },
        () => {
          if (!this.disposed) {
            this.onDeepSleep?.();
          }
        },
        () => {
          if (!this.disposed) {
            this.wakeRendering();
          }
        },
      );
      if (player.state !== 'failed') {
        this.film = { player, previous: prevSkin, nextSkin, visible: false, yowled: false };
        this.scene.add(player.mesh);
        this.asleep = false;
        this.idleAct = null;
        this.lastInput = this.elapsed;
        catAudio.prewarmHandoverYowl();
        this.wakeRendering();
        return;
      }
      player.dispose();
    }
    void this.desktopStage?.end();
    this.setCatSkin(nextSkin);
    this.wakeRendering();
  }

  /** The incoming pet approaches the resident's tail from the right, then takes its place at the desk. */
  public transitionToSkin(nextSkin: CatSkinConfig, prevSkinOverride?: CatSkinConfig): void {
    const activeFilm = this.film;
    const hadPending = this.handoverCoalesceTimer !== null;
    const fromSkin =
      this.pendingHandoverFrom ??
      (activeFilm ? (activeFilm.visible ? activeFilm.nextSkin : activeFilm.previous) : undefined) ??
      prevSkinOverride ??
      this.currentSkin;

    const canHandover =
      !this.disposed &&
      isCastSkin(fromSkin) &&
      isCastSkin(nextSkin) &&
      this.matchesCastView() &&
      !this.handoverInterrupted();

    if (!canHandover || fromSkin.id === nextSkin.id) {
      this.clearPendingHandoverCoalesce(true);
      if (this.film) this.releaseCastHandover(false, false);
      this.setCatSkin(nextSkin);
      this.resetSeatedRestPose();
      this.wakeRendering();
      return;
    }

    if (activeFilm || hadPending) {
      // Keep the expanded desktopStage open across rapid consecutive switches so
      // Win32 window resize + DXGI SwapChain reallocation never thrash, and coalesce
      // rapid clicks (140ms) so mashing through cats only prepares the final target once.
      if (this.handoverCoalesceTimer !== null) {
        window.clearTimeout(this.handoverCoalesceTimer);
        this.handoverCoalesceTimer = null;
      }
      if (activeFilm) {
        this.releaseCastHandover(false, true);
        if (this.currentSkin?.id !== fromSkin.id) {
          this.currentSkin = fromSkin;
          this.applyContourGeometry(fromSkin);
          const p = resolveFurPalette3D(fromSkin, this.renderStyle);
          this.currentPalette = p;
          this.furSystem.applyPalette(p, fromSkin.spots || []);
        }
        this.resetSeatedRestPose();
      }
      this.pendingHandoverFrom = fromSkin;
      this.pendingHandoverTarget = nextSkin;
      this.handoverCoalesceTimer = window.setTimeout(() => {
        this.handoverCoalesceTimer = null;
        const from = this.pendingHandoverFrom;
        const to = this.pendingHandoverTarget;
        this.pendingHandoverFrom = null;
        this.pendingHandoverTarget = null;
        if (!this.disposed && from && to) {
          this.launchCastHandover(from, to);
        } else {
          void this.desktopStage?.end();
          if (to && !this.disposed) this.setCatSkin(to);
        }
      }, 140);
      this.wakeRendering();
      return;
    }

    this.launchCastHandover(fromSkin, nextSkin);
  }

  public setCollar(id: CollarColorId): void {
    this.collarId = id;
    if (id === 'none' || this.nameTag3d.isCollarTagActive()) {
      this.collarGroup.visible = false;
    } else {
      this.collarGroup.visible = true;
      this.collarMat.color.set(COLLAR_COLORS[id]);
      this.placeHeadAndCollar(0);
    }
  }

  /**
   * Optional high-detail volumetric plush velvet fur (e.g. fluffy British Shorthair custom skins).
   * Completely lazy: zero GPU geometry or draw-call cost unless enabled with amount > 0.
   */
  public setPlushFur(cfg: PlushFurConfig | null): void {
    this.plushFurConfig = cfg && cfg.amount > 0.005 ? { ...cfg } : null;
    this.furSystem.setPlushFur(this.plushFurConfig);
    const active = this.plushFurConfig !== null;
    if (active && this.bodyPlushShells.length === 0) {
      const bodyFracs = [0.25, 0.50, 0.75, 1.0];
      bodyFracs.forEach((frac, idx) => {
        const sh = new THREE.Mesh(this.bodyGeo, this.furSystem.createPlushShellMaterial('CAT_BODY', frac));
        sh.frustumCulled = false;
        sh.renderOrder = 2 + idx;
        this.catRoot.add(sh);
        this.bodyPlushShells.push(sh);
      });
      const earFracs = [0.33, 0.67, 1.0];
      for (const e of this.ears) {
        earFracs.forEach((frac, idx) => {
          const sh = new THREE.Mesh(this.earGeo, this.furSystem.createPlushShellMaterial('EAR', frac));
          sh.scale.set(1, 1, 0.56);
          sh.renderOrder = 2 + idx;
          e.group.add(sh);
          this.earPlushShells.push(sh);
        });
      }
    }
    for (const sh of this.bodyPlushShells) sh.visible = active;
    for (const sh of this.earPlushShells) sh.visible = active && !this.earsHidden;
    if (this.plushFurConfig?.toeColor) {
      this.toeMat.color.set(this.plushFurConfig.toeColor);
    } else if (this.currentPalette) {
      this.toeMat.color.set(this.currentPalette.toe);
    }
    this.wakeRendering();
  }

  /**
   * Optional dainty 3D red satin ribbon tied at the left side of the neck (photo-faithful keepsake).
   * Completely lazy: zero geometry allocated unless toggled on.
   */
  public setRedRibbon(visible: boolean, color = '#d62646'): void {
    this.redRibbonVisible = visible;
    if (!visible) {
      if (this.redRibbonGroup) this.redRibbonGroup.visible = false;
      this.wakeRendering();
      return;
    }
    if (!this.redRibbonGroup) {
      const group = new THREE.Group();
      const RIBBON_LIFT = 0.062;
      const mat = withTowardEye(
        new THREE.MeshBasicMaterial({ color }),
        RIBBON_LIFT,
      ) as THREE.MeshBasicMaterial;
      const knotMat = withTowardEye(
        new THREE.MeshBasicMaterial({ color: '#b41935' }),
        RIBBON_LIFT + 0.006,
      ) as THREE.MeshBasicMaterial;
      this.redRibbonMat = mat;

      // Dainty slender satin neck cord gently nestled half-buried in the thick British Shorthair neck fur
      const neckBand = createCleanLimb(group, {
        segments: 38,
        radial: 8,
        fill: mat,
        capGeoStart: this.capGeoStart,
        capGeoEnd: this.capGeoEnd,
        order: 24,
        capStart: false,
        capEnd: false,
      });
      const rNeck = this.collarR + 0.015;
      neckBand.update(
        (t, out) => {
          const a = t * Math.PI * 2;
          out.set(
            Math.sin(a) * rNeck,
            -0.018 * Math.cos(a),
            Math.cos(a) * rNeck * Z_SCALE,
          );
        },
        (t) => {
          // Slightly thinner across front chest so thick neck fluff softly peeks around it
          const a = t * Math.PI * 2;
          const front = Math.max(0, Math.cos(a));
          return 0.0105 - front * 0.0028;
        },
      );

      // Cute side knot + twin fluttering satin ribbon tails on the viewer's left side of neck (matching Photo 1!)
      const knotAng = -1.10;
      const kx = Math.sin(knotAng) * (rNeck + 0.014);
      const ky = -0.018 * Math.cos(knotAng) + 0.016;
      const kz = Math.cos(knotAng) * (rNeck + 0.014) * Z_SCALE;

      const tailPivot = new THREE.Group();
      tailPivot.position.set(kx, ky, kz);

      const knotMesh = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 10), knotMat);
      knotMesh.scale.set(1.15, 0.85, 0.78);
      knotMesh.renderOrder = 26;
      tailPivot.add(knotMesh);

      // Tiny folded ribbon ear loop
      const loopCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(-0.075, 0.048, 0.018),
        new THREE.Vector3(-0.095, 0.008, 0.022),
        new THREE.Vector3(0, -0.006, 0.004),
      ]);
      const loopTube = new TaperTube3D(14, 6, mat, 25);
      loopTube.update(
        (u, out) => loopCurve.getPoint(u, out),
        (u) => 0.011 + 0.004 * Math.sin(u * Math.PI),
      );
      loopTube.mesh.scale.set(1, 1, 0.55);
      tailPivot.add(loopTube.mesh);

      // Long graceful fluttering red satin tail #1 (peeking out to the left like Photo 1!)
      const tail1 = new TaperTube3D(18, 6, mat, 25);
      tail1.update(
        (u, out) => {
          out.set(
            -0.02 - u * 0.27 - Math.sin(u * Math.PI) * 0.025,
            0.005 + Math.sin(u * Math.PI * 1.15) * 0.036 - u * 0.068,
            0.015 + u * 0.045 + Math.sin(u * Math.PI * 2) * 0.014,
          );
        },
        (u) => 0.016 * (1 - 0.24 * u),
      );
      tail1.mesh.scale.set(1, 1, 0.36);
      tailPivot.add(tail1.mesh);

      // Secondary shorter fluttering ribbon tail #2
      const tail2 = new TaperTube3D(14, 6, knotMat, 24);
      tail2.update(
        (u, out) => {
          out.set(
            -0.015 - u * 0.17,
            -0.012 - u * 0.135 - Math.sin(u * Math.PI) * 0.012,
            0.018 + u * 0.055,
          );
        },
        (u) => 0.014 * (1 - 0.28 * u),
      );
      tail2.mesh.scale.set(1, 1, 0.36);
      tailPivot.add(tail2.mesh);

      group.add(tailPivot);
      this.catRoot.add(group);
      this.redRibbonGroup = group;
      this.redRibbonTailPivot = tailPivot;
    }
    this.redRibbonGroup.visible = true;
    if (this.redRibbonMat) this.redRibbonMat.color.set(color);
    this.placeHeadAndCollar(0);
    this.wakeRendering();
  }

  public setNameTag(config: Partial<CatNameTagConfig>): void {
    this.nameTag3d.setConfig(config);
    if (this.nameTag3d.isCollarTagActive()) {
      this.collarGroup.visible = false;
    } else {
      this.collarGroup.visible = this.collarId !== 'none';
      if (this.collarGroup.visible) {
        this.collarMat.color.set(COLLAR_COLORS[this.collarId as Exclude<CollarColorId, 'none'>]);
      }
    }
    this.placeHeadAndCollar(0);
    this.updateNameTag3D(1 / 60);
    this.wakeRendering();
  }

  public getNameTagConfig(): Readonly<CatNameTagConfig> {
    return this.nameTag3d.getConfig();
  }

  public hitTestNameTagAtClientPoint(clientX: number, clientY: number): boolean {
    if (this.nameTag3d.hitMeshes.length === 0) return false;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this.camera.updateMatrixWorld(false);
    this.raycaster.setFromCamera(this.tmpVec2.set(nx, ny), this.camera);
    return this.raycaster.intersectObjects(this.nameTag3d.hitMeshes, false).length > 0;
  }

  public onNameTagPointerMove(clientX: number, clientY: number): boolean {
    const over = this.hitTestNameTagAtClientPoint(clientX, clientY);
    this.nameTag3d.setHovered(over);
    if (over) this.wakeRendering();
    return over;
  }

  public callCatByName(): void {
    if (this.privacyMode) return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = this.elapsed + 2.8;
    this.sCurious.kick(2.6);
    this.sEars.kick(2.9);
    this.sRoll.kick((Math.random() < 0.5 ? -1 : 1) * 1.15);
    this.sSquash.kick(0.45);
    this.nameTag3d.triggerGlint();
    this.nameTag3d.kickTag(1.15);
    const hx = this.catRoot.position.x + this.headMount.position.x;
    const hy = this.catRoot.position.y + this.headMount.position.y;
    const hz = this.catRoot.position.z + this.headMount.position.z;
    for (let i = 0; i < 2; i++) {
      this.spawnFx(
        'heart',
        new THREE.Vector3(hx + (i === 0 ? -0.34 : 0.34), hy + 0.44 + i * 0.08, hz + 0.25),
        new THREE.Vector3((i === 0 ? -0.14 : 0.14), 0.52 + i * 0.12, 0.04),
        0.22,
        1.15 + i * 0.18,
      );
      this.spawnFx(
        'sparkle',
        new THREE.Vector3(hx + (i === 0 ? 0.44 : -0.44), hy + 0.22 + i * 0.14, hz + 0.30),
        new THREE.Vector3((i === 0 ? 0.08 : -0.08), 0.28, 0.02),
        0.19,
        0.78 + i * 0.14,
      );
    }
    this.wakeRendering();
  }

  private updateNameTag3D(dt: number): void {
    const y = this.collarY - 0.18 * clamp(this.headRot.pitch + 0.06, 0, 0.45);
    const w = this.spineWeight(y);
    const dw = (this.spineWeight(y + 0.01) - this.spineWeight(y - 0.01)) / 0.02;
    this.nameTag3d.update({
      dt,
      collarY: y,
      collarRadiusAtY: this.radiusAtY(y),
      spineWeight: w,
      spineSlope: dw,
      sinkWeight: this.sinkWeight(y),
      bendX: this.bend.x,
      bendZ: this.bend.z,
      squash: this.bend.squash,
      bellySwell: this.bend.bellySwell,
      sleepAmt: this.sleepAmt,
      scruffAmt: this.scruffAmt,
      scruffSwing: this.scruffSwing,
    });
  }

  public setHeadphones(active: boolean): void {
    const next = Boolean(active);
    if (next !== this.headsetOn) {
      this.headsetOn = next;
      if (next) {
        this.sHeadset.kick(1.8);
      }
      this.wakeRendering();
    }
  }

  public setTabletActive(active: boolean): void {
    const next = Boolean(active);
    if (next !== this.desk.isTabletActive()) {
      this.desk.setTabletActive(next);
      this.lastCamKey = '';
      this.wakeRendering();
    }
  }

  public setGamepadActive(active: boolean): void {
    const next = Boolean(active);
    if (next !== this.desk.isGamepadActive()) {
      this.desk.setGamepadActive(next);
      if (!next) {
        this.gpInputLive = false;
        this.gpLastButtons = 0;
        this.gpLastLtActive = false;
        this.gpLastRtActive = false;
        this.gpStickX = 0;
        this.gpStickY = 0;
        this.gpTailReach = 0;
        this.gpTailHasPos = false;
      } else {
        this.sDeskHop.kick(0.24);
        this.sSquash.kick(0.32);
      }
      this.lastCamKey = '';
      this.wakeRendering();
    }
  }

  public onGamepadState(state: GamepadInputState): void {
    this.desk.setGamepadState(state);
    const buttons = (Number(state.buttons) || 0) & 0xffff;
    const lx = clamp(Number(state.lx) || 0, -1, 1);
    const ly = clamp(Number(state.ly) || 0, -1, 1);
    const rx = clamp(Number(state.rx) || 0, -1, 1);
    const ry = clamp(Number(state.ry) || 0, -1, 1);
    const lt = clamp(Number(state.lt) || 0, 0, 1);
    const rt = clamp(Number(state.rt) || 0, 0, 1);
    const hasInput =
      buttons !== 0 ||
      Math.abs(lx) >= 0.04 ||
      Math.abs(ly) >= 0.04 ||
      Math.abs(rx) >= 0.04 ||
      Math.abs(ry) >= 0.04 ||
      lt >= 0.04 ||
      rt >= 0.04;
    this.gpInputLive = hasInput;
    this.gpStickX = Math.abs(lx) >= Math.abs(rx) ? lx : rx;
    this.gpStickY = Math.abs(ly) >= Math.abs(ry) ? ly : ry;
    const newlyPressed = buttons & ~this.gpLastButtons;
    const ltNow = lt > 0.18;
    const rtNow = rt > 0.18;
    const triggerNewlyPressed = (ltNow && !this.gpLastLtActive) || (rtNow && !this.gpLastRtActive);
    this.gpLastButtons = buttons;
    this.gpLastLtActive = ltNow;
    this.gpLastRtActive = rtNow;
    if (hasInput) {
      this.wake('gentle');
      this.lastGamepadInput = this.elapsed;
      if (newlyPressed !== 0 || triggerNewlyPressed) {
        this.strokes.push(this.elapsed);
        this.sSquash.kick(0.18);
      }
      this.wakeRendering();
    }
  }

  public setKeyboardConfig(layout: KeyboardLayoutId, orient: KeyboardOrientation, white = false): void {
    this.desk.rebuildBoard(layout, orient, white);
    this.syncDeskFloorShadows();
    this.paws.L.keyId = null;
    this.paws.R.keyId = null;
    this.tailTap.keyId = null;
  }

  public setTrackpad(enabled: boolean): void {
    this.desk.setTrackpad(enabled);
    this.lastCamKey = '';
    this.wakeRendering();
  }

  public setMouseStyle(style: MouseStyle): void {
    this.desk.setMouseStyle(style);
    this.wakeRendering();
  }

  public onTrackpad(points: readonly PadPoint[]): void {
    if (this.externalRenderHook) return;
    if (!this.desk.pad.enabled) return;
    this.desk.setContacts(points);
    if (points.length) {
      this.wake('abrupt');
      this.lastMouse = this.elapsed;
      this.paws.L.lastActive = this.elapsed;
    }
    this.wakeRendering();
  }

  public setChromaKeyBg(hex: string | null): void {
    const normalized = typeof hex === 'string' && hex.trim() ? hex.trim() : null;
    this.chromaKeyBg = normalized;
    this.applyChromaKeyState();
    this.wakeRendering();
  }

  private applyChromaKeyState(): void {
    if (this.disposed) return;
    if (this.chromaKeyBg) {
      this.renderer.setClearColor(new THREE.Color(this.chromaKeyBg), 1);
      this.catShadow.visible = false;
    } else {
      this.renderer.setClearColor(0x000000, 0);
      this.catShadow.visible = clamp(this.peekAmt, 0, 1) < 0.35;
    }
    this.syncDeskFloorShadows();
  }

  private syncDeskFloorShadows(): void {
    const showFloorShadows = this.chromaKeyBg === null && this.currentSkin?.id !== 'naiwa';
    this.desk.deskGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (!(obj.geometry instanceof THREE.PlaneGeometry)) return;
      if (obj.renderOrder !== 0) return;
      if (Math.abs(obj.rotation.x + Math.PI / 2) > 0.01 || obj.position.y > 0.01) return;
      const mat = obj.material;
      if (
        mat instanceof THREE.MeshBasicMaterial &&
        mat.transparent &&
        !mat.depthWrite &&
        Boolean(mat.map)
      ) {
        obj.visible = showFloorShadows;
      }
    });
  }

  public setTailKeyConfig(mode: TailKeyMode, keyIds: readonly string[]): void {
    this.tailKeyMode =
      mode === 'custom' || mode === 'edge' || mode === 'off' ? mode : 'smart';
    this.tailKeyIdSet = new Set(
      (Array.isArray(keyIds) ? keyIds : []).map((id) => String(id).trim().toLowerCase()).filter(Boolean),
    );
    if (this.tailKeyMode === 'off') {
      this.tailTap.down = false;
      this.tailTap.keyId = null;
    }
  }

  public setRenderScale(scale: number): void {
    const next = clamp(scale, 0.2, 2.0);
    if (Math.abs(next - this.renderScale) > 1e-4) {
      this.renderScale = next;
      this.wakeRendering();
    }
  }

  public onPrivacyTyping(): void {
    if (this.privacyMode) {
      this.privacyTypingAt = this.elapsed;
      const peekCalm = 1 - clamp(this.peekAmt, 0, 1);
      if (peekCalm > 0.2) {
        this.sSquash.kick(0.22 * peekCalm);
      }
      this.wakeRendering();
    }
  }

  public getSleepStatus(): { asleep: boolean; sleepAmt: number; idleSec: number; sleepAfterSec: number } {
    return {
      asleep: this.asleep,
      sleepAmt: this.sleepAmt,
      idleSec: Math.max(0, this.elapsed - this.lastInput),
      sleepAfterSec: this.embedded ? 18 : 28,
    };
  }

  public syncPrivacyLabel(): void {
    const changed = this.desk.syncPrivacyLabel(this.currentSkin?.id === 'dafeiyu');
    if (changed && (this.privacyMode || this.privacyClose > 0.01)) {
      this.wakeRendering();
    }
  }

  public setPrivacyMode(active: boolean): void {
    this.privacyMode = active;
    this.desk.syncPrivacyLabel(this.currentSkin?.id === 'dafeiyu');
    if (active) {
      if (this.isHandoverActive()) this.cancelHandover();
      this.desk.releaseAllKeys();
      this.paws.L.down = false;
      this.paws.R.down = false;
      this.tailTap.down = false;
      this.isCross = false;
      this.curiousUntil = -100;
      this.dizzyUntil = -100;
      this.dizzyAmt = 0;
      this.tailYowlStartAt = -100;
      this.tailYowlAmt = 0;
      this.tailYowlWidth = 1;
      this.resetScruffShakeDetector();
      for (const popup of this.popups) {
        this.scene.remove(popup.sprite);
        popup.sprite.material.dispose();
      }
      this.popups.length = 0;
    }
    this.wakeRendering();
  }

  public setThinkingMode(active: boolean): void {
    const changed = this.agentThinking !== active;
    this.agentThinking = active;
    if (active) {
      this.lastInput = this.elapsed;
      this.asleep = false;
      this.idleAct = null;
      this.yawnDoneThisIdle = false;
      this.dozeDoneThisIdle = false;
      if (this.knittingActive) {
        this.stopKnittingInternal(false);
      }
      if (changed) {
        this.nextThinkFx = this.elapsed + 0.45;
      }
      this.wakeRendering();
    } else if (changed) {
      this.wakeRendering();
    }
  }

  public addOrbitDelta(dAzDeg: number, dElDeg: number): void {
    this.orbitAzimuthTarget = clamp(this.orbitAzimuthTarget + dAzDeg, -165, 165);
    this.orbitElevTarget = clamp(this.orbitElevTarget + dElDeg, 6, 58);
    this.wakeRendering();
  }

  public resetOrbit(): void {
    this.orbitAzimuthTarget = 0;
    this.orbitElevTarget = 24.5;
    this.wakeRendering();
  }

  public triggerCuriousDemo(durSec = 3.6): void {
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = this.elapsed + durSec;
    this.sCurious.kick(2.4);
    this.sEars.kick(2.2);
  }

  public triggerCrossDemo(): void {
    this.wake('gentle');
    this.wakeAt = -100;
    this.curiousUntil = -100;
    this.idleAct = null;
    this.boopUntil = -100;
    this.boopAmt = 0;
    this.boopCrossEye = 0;
    this.dizzyUntil = -100;
    this.dizzyAmt = 0;
    this.petting = false;
    this.petUntil = -100;
    this.chinUntil = -100;
    this.chinAmt = 0;
    this.squintAmt = 0;
    this.dozeLidClose = 0;
    this.crossCooldownUntil = -100;
    this.annoy = 1.0;
    this.lastPoke = this.elapsed;
    this.isCross = true;
    this.crossSince = this.elapsed;
    this.crossHuffDir = this.cursorNdc.x >= 0 ? -1 : 1;
    this.thumpPhase = 0;
    this.sCross.kick(2.6);
    this.sEars.kick(-1.8);
    this.wakeRendering();
  }

  public triggerSleepDemo(): void {
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -100;
    this.idleAct = null;
    this.asleep = true;
    this.lastInput = this.elapsed - 90;
    this.nextZ = this.elapsed + 0.45;
  }

  public triggerTailPatDemo(): void {
    if (this.privacyMode) return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    const targetId = this.desk.getKeyById('enter') ? 'enter' : 'space';
    this.triggerTailKey(targetId, targetId === 'enter' ? 'Enter' : 'Space');
    window.setTimeout(() => {
      if (this.tailTap.keyId === targetId) this.tailTap.down = false;
    }, 180);
  }

  public triggerHappyDemo(durSec = 2.6): void {
    if (this.privacyMode) return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -100;
    this.petting = true;
    this.petUntil = Math.max(this.petUntil, this.elapsed + durSec);
    this.sSquash.kick(0.32);
    this.wakeRendering();
  }

  public triggerWakeDemo(): void {
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -100;
    this.idleAct = null;
    this.boopUntil = -100;
    this.boopAmt = 0;
    this.boopCrossEye = 0;
    this.dizzyUntil = -100;
    this.dizzyAmt = 0;
    this.petting = false;
    this.petUntil = -100;
    this.chinUntil = -100;
    this.chinAmt = 0;
    this.squintAmt = 0;
    this.dozeLidClose = 0;
    this.tailYowlStartAt = -100;
    this.tailYowlAmt = 0;
    this.tailYowlWidth = 1;
    this.wakeRendering();
  }

  private startIdleVignette(kind: IdleAct3D['kind'], durSec: number, side: -1 | 1 = Math.random() < 0.5 ? -1 : 1): void {
    if (this.currentSkin?.id === 'naiwa') return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.curiousUntil = -100;
    this.boopUntil = -100;
    this.chinUntil = -100;
    this.dozeJoltFired = false;
    this.groomSparkleFired = false;
    this.kneadPhase = 0;
    this.idleAct = { kind, t0: this.elapsed, dur: durSec, side };
    this.nextIdleAct = this.elapsed + durSec + 3.6 + Math.random() * 4.0;
    this.wakeRendering();
  }

  public triggerDozeDemo(): void {
    this.startIdleVignette('doze', 3.5);
  }

  public triggerYawnDemo(): void {
    this.startIdleVignette('yawn', 2.5);
  }

  public triggerStretchDemo(): void {
    this.startIdleVignette('stretch', 2.7);
  }

  public triggerGroomDemo(): void {
    this.startIdleVignette('groom', 3.4);
  }

  public triggerKneadDemo(): void {
    this.startIdleVignette('knead', 4.0);
  }

  public setPeekEdge(edge: PeekEdge): void {
    const next: PeekEdge = edge === 'left' || edge === 'right' ? edge : 'none';
    const hadPreview = this.peekPreviewEdge !== 'none';
    this.peekPreviewEdge = 'none';
    if (next !== this.peekEdge) {
      this.peekEdge = next;
      if (next !== 'none') {
        this.peekVisualEdge = next;
        this.isCross = false;
        this.annoy = 0;
        this.idleAct = null;
        this.asleep = false;
        this.sPeek.kick(1.4);
      } else {
        this.sSquash.kick(0.95);
        if (this.currentSkin?.id !== 'naiwa') {
          catAudio.playSoftLand();
        }
      }
      this.wakeRendering();
    } else if (hadPreview) {
      this.wakeRendering();
    }
  }

  /** Live drag preview: cat preemptively tucks desk & peeks its head while dragged into a screen edge (Option 2, no neon bar!). */
  public setPeekPreview(edge: PeekEdge): void {
    const next: PeekEdge = edge === 'left' || edge === 'right' ? edge : 'none';
    if (next !== this.peekPreviewEdge) {
      this.peekPreviewEdge = next;
      if (next !== 'none') {
        this.peekVisualEdge = next;
        this.sEars.kick(1.6);
      }
      this.wakeRendering();
    }
  }

  public getPeekEdge(): PeekEdge {
    return this.peekEdge;
  }

  public triggerScruffDemo(durSec = 2.6): void {
    if (this.currentSkin?.id === 'naiwa') return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -100;
    this.scruffDemoUntil = this.elapsed + durSec;
    this.sScruff.kick(2.6);
    this.sScruffSwing.kick(4.2);
    this.wakeRendering();
  }

  public setDragging(dragging: boolean, velX = 0): void {
    if (this.currentSkin?.id === 'naiwa') {
      // Naiwa moves steadily with the window — never scruff-dangle, swing, or thud-land!
      this.isDragging = Boolean(dragging);
      this.scruffDemoUntil = -100;
      this.scruffDragVelX = 0;
      this.scruffAmt = 0;
      this.scruffSwing = 0;
      this.resetScruffShakeDetector();
      this.wakeRendering();
      return;
    }
    const wasActive = this.isDragging || this.elapsed < this.scruffDemoUntil;
    this.isDragging = Boolean(dragging);
    if (dragging) {
      if (this.isHandoverActive()) this.cancelHandover();
      this.scruffDemoUntil = -100;
      this.wake('gentle');
      this.wakeAt = -100;
      this.isCross = false;
      this.annoy = 0;
      this.idleAct = null;
      this.curiousUntil = -100;
      this.tailYowlStartAt = -100;
      this.tailYowlAmt = 0;
      this.tailYowlWidth = 1;
      this.scruffDragVelX = clamp(velX, -2.8, 2.8);
      if (!wasActive) {
        this.resetScruffShakeDetector();
        this.sScruff.kick(2.4);
        this.sScruffSwing.kick((Math.random() < 0.5 ? -1 : 1) * 1.9);
      }
      this.wakeRendering();
    } else {
      this.scruffDemoUntil = -100;
      this.scruffDragVelX = 0;
      this.resetScruffShakeDetector();
      if (wasActive && this.scruffAmt > 0.22) {
        this.onScruffLand();
      }
      this.wakeRendering();
    }
  }

  public updateDragVelocity(velX: number, velY = 0): void {
    if (!this.isDragging || this.currentSkin?.id === 'naiwa') return;
    const clampedX = clamp(velX, -2.8, 2.8);
    const clampedY = clamp(velY, -2.8, 2.8);
    this.scruffDragVelX = this.scruffDragVelX * 0.40 + clampedX * 0.60;
    this.sScruffSwing.kick(-clampedX * 2.1);
    if (!this.privacyMode) {
      this.recordScruffShake(clampedX, clampedY, this.elapsed);
    }
    this.wakeRendering();
  }

  private resetScruffShakeDetector(): void {
    this.scruffShakeXDir = 0;
    this.scruffShakeXOpp = 0;
    this.scruffShakeXTimes = [];
    this.scruffShakeYDir = 0;
    this.scruffShakeYOpp = 0;
    this.scruffShakeYTimes = [];
    this.scruffShakeLastAt = -100;
  }

  private recordScruffShake(velX: number, velY: number, now: number): void {
    if (now - this.scruffShakeLastAt > 0.70) {
      this.scruffShakeXDir = 0;
      this.scruffShakeXOpp = 0;
      this.scruffShakeYDir = 0;
      this.scruffShakeYOpp = 0;
    }
    this.scruffShakeLastAt = now;

    const checkAxis = (
      vel: number,
      dir: -1 | 0 | 1,
      opp: number,
      times: number[],
    ): { dir: -1 | 0 | 1; opp: number; times: number[]; triggered: boolean } => {
      const mag = Math.abs(vel);
      if (mag < 0.08) return { dir, opp, times, triggered: false };
      const sign: -1 | 1 = vel > 0 ? 1 : -1;
      if (dir === 0) {
        const nextOpp = opp + mag;
        if (nextOpp >= 0.80) return { dir: sign, opp: 0, times, triggered: false };
        return { dir: 0, opp: nextOpp, times, triggered: false };
      }
      if (sign === dir) {
        return { dir, opp: Math.max(0, opp - mag * 0.5), times, triggered: false };
      }
      const nextOpp = opp + mag;
      if (nextOpp >= 1.15) {
        const lastTs = times.length > 0 ? times[times.length - 1] : -100;
        const recent = times.filter((ts) => now - ts <= 2.4);
        if (now - lastTs >= 0.09) {
          recent.push(now);
        }
        const triggered = recent.length >= 3;
        return {
          dir: sign,
          opp: 0,
          times: triggered ? recent.slice(-2) : recent,
          triggered,
        };
      }
      return { dir, opp: nextOpp, times, triggered: false };
    };

    const rx = checkAxis(velX, this.scruffShakeXDir, this.scruffShakeXOpp, this.scruffShakeXTimes);
    this.scruffShakeXDir = rx.dir;
    this.scruffShakeXOpp = rx.opp;
    this.scruffShakeXTimes = rx.times;

    const ry = checkAxis(velY, this.scruffShakeYDir, this.scruffShakeYOpp, this.scruffShakeYTimes);
    this.scruffShakeYDir = ry.dir;
    this.scruffShakeYOpp = ry.opp;
    this.scruffShakeYTimes = ry.times;

    if (rx.triggered || ry.triggered) {
      this.triggerDizzyDemo(3.8);
      this.onInteractionSync?.({ kind: 'emotion', emotion: 'dizzy', source: 'desktop' });
    }
  }

  public triggerDizzyDemo(durSec = 3.8): void {
    if (this.privacyMode || this.currentSkin?.id === 'naiwa') return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -100;
    this.boopUntil = -100;
    this.boopAmt = 0;
    this.boopCrossEye = 0;
    this.petting = false;
    this.petUntil = -100;
    this.chinUntil = -100;
    this.chinAmt = 0;
    this.squintAmt = 0;
    this.dozeLidClose = 0;
    this.yawnAmt = 0;
    this.tailYowlStartAt = -100;
    this.tailYowlAmt = 0;
    this.tailYowlWidth = 1;
    this.stretchAmt = 0;
    this.groomAmt = 0;
    this.kneadAmt = 0;
    this.resetPetRub();
    this.dizzyUntil = Math.max(this.dizzyUntil, this.elapsed + durSec);
    this.sRoll.kick((Math.random() < 0.5 ? -1 : 1) * 1.45);
    this.sEars.kick(-1.5);
    if (this.elapsed - this.lastDizzySfxAt > 2.4) {
      this.lastDizzySfxAt = this.elapsed;
      catAudio.playDizzy();
    }
    this.wakeRendering();
  }

  private onScruffLand(): void {
    if (this.currentSkin?.id === 'naiwa') return;
    if (this.elapsed < this.dizzyUntil) {
      this.dizzyUntil = Math.max(this.dizzyUntil, this.elapsed + 2.8);
    }
    this.sSquash.kick(1.45);
    this.sDeskHop.kick(0.46);
    catAudio.playSoftLand();
    for (const side of [-1, 1] as const) {
      this.spawnFx(
        'dust',
        new THREE.Vector3(this.homePos.x + side * 0.52, 0.10, this.homePos.z + 0.22),
        new THREE.Vector3(side * 0.48, 0.26, 0.14),
        0.15,
        0.42,
      );
    }
  }

  public triggerBoopDemo(): void {
    if (this.privacyMode || this.currentSkin?.id === 'naiwa') return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -100;
    // Immediately clear petting / chin-scratch / squint / dizzy so cross-eyed boop NEVER gets hidden!
    this.petting = false;
    this.petUntil = -100;
    this.chinUntil = -100;
    this.chinAmt = 0;
    this.squintAmt = 0;
    this.dozeLidClose = 0;
    this.dizzyUntil = -100;
    this.dizzyAmt = 0;
    this.yawnAmt = 0;
    this.tailYowlStartAt = -100;
    this.tailYowlAmt = 0;
    this.tailYowlWidth = 1;
    this.stretchAmt = 0;
    this.groomAmt = 0;
    this.kneadAmt = 0;
    this.resetPetRub();
    this.boopStartAt = this.elapsed;
    this.boopUntil = this.elapsed + 1.65;
    this.boopSneezeFired = false;
    this.sSquash.kick(-0.55);
    this.sPitch.kick(-1.1);
    this.sRoll.kick((Math.random() < 0.5 ? -1 : 1) * 1.2);
    this.sEars.kick(1.8);
    catAudio.playBoopSneeze();
    this.wakeRendering();
  }

  public triggerChinScratchDemo(durSec = 2.8): void {
    if (this.privacyMode) return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.curiousUntil = -100;
    this.chinUntil = Math.max(this.chinUntil, this.elapsed + durSec);
    this.nextHeartAt = Math.min(this.nextHeartAt, this.elapsed + 0.08);
    this.wakeRendering();
  }

  public triggerTailPokeDemo(): void {
    if (this.privacyMode || this.currentSkin?.id === 'naiwa') return;
    this.wake('gentle');
    this.wakeAt = -100;
    this.idleAct = null;
    this.curiousUntil = -100;
    this.tailPokeTimes = this.tailPokeTimes.filter((s) => this.elapsed - s < 6.0);
    if (this.tailPokeTimes.length === 0 || this.tailRecoil < 0.25) {
      this.tailLastPokeCurve = new THREE.CatmullRomCurve3(this.tailCurve.points.map((p) => p.clone()));
    }
    this.tailLastPokeAt = this.elapsed;
    this.tailPokeTimes.push(this.elapsed);
    this.sTailRecoil.kick(5.0);
    this.tailGlanceUntil = this.elapsed + 1.55;
    this.sSquash.kick(-0.35);
    this.sYaw.kick(1.2);
    const tip = this.tailCurve.points[this.tailCurve.points.length - 1];
    this.spawnFx(
      'sparkle',
      new THREE.Vector3(tip.x, tip.y + 0.14, tip.z + 0.05),
      new THREE.Vector3(0.14, 0.34, 0.04),
      0.22,
      0.44,
    );
    if (this.tailPokeTimes.length >= 3) {
      this.tailPokeTimes = [];
      this.tailYowlStartAt = this.elapsed;
      this.sPitch.kick(-0.65);
      catAudio.playTailFlick(true, () => {
        this.tailYowlStartAt = this.elapsed;
        this.wakeRendering();
      });
      this.triggerCrossDemo();
    } else {
      catAudio.playTailFlick(false);
    }
    this.wakeRendering();
  }

  private hitTestTailCurveInClientSpace(
    curve: THREE.CatmullRomCurve3,
    clientX: number,
    clientY: number,
    rect: DOMRect,
    thresholdPx: number,
    tipThresholdPx = thresholdPx,
  ): boolean {
    if (this.peekAmt >= 0.50) return false;
    this.camera.updateMatrixWorld(false);
    const samples = 10;
    let prevX = 0;
    let prevY = 0;
    let minDist = Infinity;
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      curve.getPoint(u, this.tmpV1);
      this.tmpV1.project(this.camera);
      const sx = rect.left + (this.tmpV1.x * 0.5 + 0.5) * rect.width;
      const sy = rect.top + (-this.tmpV1.y * 0.5 + 0.5) * rect.height;
      const ptDist = Math.hypot(clientX - sx, clientY - sy);
      if (i === samples && ptDist <= tipThresholdPx) return true;
      if (ptDist < minDist) minDist = ptDist;
      if (i > 0) {
        const dx = sx - prevX;
        const dy = sy - prevY;
        const lenSq = dx * dx + dy * dy;
        const projT = lenSq > 1e-4 ? clamp(((clientX - prevX) * dx + (clientY - prevY) * dy) / lenSq, 0, 1) : 0;
        const segDist = Math.hypot(clientX - (prevX + dx * projT), clientY - (prevY + dy * projT));
        if (segDist < minDist) minDist = segDist;
      }
      prevX = sx;
      prevY = sy;
    }
    return minDist <= thresholdPx;
  }

  public hitTestKeyAtClientPoint(clientX: number, clientY: number): KeySpec | null {
    if (
      this.disposed ||
      this.privacyMode ||
      this.desk.isGamepadActive() ||
      this.peekAmt > 0.35 ||
      this.isDragging ||
      this.film !== null
    ) {
      return null;
    }
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this.raycaster.setFromCamera(this.tmpVec2.set(nx, ny), this.camera);
    return this.desk.hitTestKey(this.raycaster);
  }

  public hitTestCatZoneAtClientPoint(clientX: number, clientY: number): CatHitZone {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this.raycaster.setFromCamera(new THREE.Vector2(nx, ny), this.camera);

    const tailScale = clamp(rect.width / 420, 0.32, 1.35);
    if (
      !this.activeCustomAdapter &&
      (this.hitTestTailCurveInClientSpace(this.tailCurve, clientX, clientY, rect, 36 * tailScale, 42 * tailScale) ||
        (this.tailLastPokeCurve &&
          this.elapsed - this.tailLastPokeAt < 3.0 &&
          this.hitTestTailCurveInClientSpace(this.tailLastPokeCurve, clientX, clientY, rect, 42 * tailScale, 46 * tailScale)) ||
        (this.peekAmt < 0.50 && this.raycaster.intersectObjects(this.tailHitMeshes, false).length > 0))
    ) {
      return 'tail';
    }

    const bodyHits = this.activeCustomAdapter
      ? this.raycaster.intersectObjects(this.activeCustomAdapter.root.children, true)
      : this.raycaster.intersectObjects(this.petMeshes, false);
    if (bodyHits.length === 0) return null;

    this.headMount.updateMatrixWorld(true);
    const localPt = bodyHits[0].point.clone();
    this.headMount.worldToLocal(localPt);
    if (Math.abs(localPt.x) < 0.36 && localPt.y > -0.26 && localPt.y < 0.26 && localPt.z > 0.02) {
      return 'nose';
    }
    if (Math.abs(localPt.x) < 0.38 && localPt.y <= -0.20 && localPt.y > -0.54 && localPt.z > 0.04) {
      return 'chin';
    }
    if (localPt.y >= -0.05) {
      return 'head';
    }
    return 'body';
  }

  public onCatTapAtClientPoint(clientX: number, clientY: number): CatHitZone {
    if (this.treatActive || this.externalRenderHook) return null;
    const zone = this.hitTestCatZoneAtClientPoint(clientX, clientY);
    if (!zone || this.privacyMode) return zone;
    this.applyRemoteTap(zone);
    return zone;
  }

  public applyRemoteTap(zone: PetTapZone): void {
    if (!zone || this.privacyMode || this.treatActive || this.externalRenderHook) return;
    this.activeCustomAdapter?.onTapZone?.(zone);
    if (this.currentSkin?.id === 'naiwa') {
      // Naiwa has its own tap reaction + laugh SFX (never run cat boop-sneeze or tail yowl!)
      this.wake('gentle');
      this.wakeRendering();
      return;
    }
    if (zone === 'tail') {
      this.triggerTailPokeDemo();
    } else if (zone === 'nose' || zone === 'head' || zone === 'chin') {
      // Hover-rub handles petting/chin-scratch; direct click on face/head immediately triggers cross-eyed boop!
      this.triggerBoopDemo();
    } else if (zone === 'body') {
      this.wake('gentle');
      this.sSquash.kick(0.55);
      this.wakeRendering();
    }
  }

  public applyRemotePet(zone: 'head' | 'chin', petX = 0): void {
    if (this.privacyMode || this.treatActive || this.externalRenderHook || this.currentSkin?.id === 'naiwa') return;
    if (zone === 'chin') {
      this.chinUntil = Math.max(this.chinUntil, this.elapsed + 0.62);
      this.nextHeartAt = Math.min(this.nextHeartAt, this.elapsed + 0.14);
    } else {
      this.petting = true;
      this.petUntil = Math.max(this.petUntil, this.elapsed + 0.55);
      this.petX = clamp(petX, -1, 1);
      this.hadHeartyPet = true;
    }
    this.wake('gentle');
    this.wakeAt = -100;
    this.isCross = false;
    this.annoy = 0;
    this.wakeRendering();
  }

  public getHitZoneScreenMarkers(): Array<{ zone: CatHitZone; x: number; y: number }> {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return [];
    const proj = (world: THREE.Vector3) => {
      const p = world.clone().project(this.camera);
      return {
        x: (p.x * 0.5 + 0.5) * rect.width,
        y: (-p.y * 0.5 + 0.5) * rect.height,
      };
    };
    this.headMount.updateMatrixWorld(true);
    const noseW = new THREE.Vector3(0, -0.03, 0.50).applyMatrix4(this.headMount.matrixWorld);
    const chinW = new THREE.Vector3(0, -0.34, 0.44).applyMatrix4(this.headMount.matrixWorld);
    const headW = new THREE.Vector3(0, 0.28, 0.36).applyMatrix4(this.headMount.matrixWorld);
    const tailW = this.tailCurve.points[Math.min(4, this.tailCurve.points.length - 1)].clone();
    return [
      { zone: 'head', ...proj(headW) },
      { zone: 'nose', ...proj(noseW) },
      { zone: 'chin', ...proj(chinW) },
      { zone: 'tail', ...proj(tailW) },
    ];
  }

  private getSmallStageAtten(): number {
    const baseW = this.desktopStage?.geometry?.baseWidth ?? this.viewportSize?.x ?? 0;
    const scale = Number.isFinite(this.renderScale) ? this.renderScale : 1;
    const effW = baseW > 0 ? baseW * Math.min(1, Math.max(0.25, scale)) : 480;
    if (effW >= 220) return 1;
    const u = clamp((effW - 150) / (220 - 150), 0, 1);
    return 0.35 + 0.65 * u;
  }

  public onKeyDown(vk: number, repeat = false, fromDirectClick = false, synthetic = false): void {
    if (this.externalRenderHook) return;
    if (this.privacyMode) {
      if (!repeat && !synthetic) {
        this.sSquash.kick(0.25 * this.getSmallStageAtten());
        this.wakeRendering();
      }
      return;
    }
    const k = this.desk.resolveKey(vk);
    if (!k) return;
    if (fromDirectClick && !repeat) {
      // User clicked a key directly on KuroCat's desktop keyboard: free the left paw from the mouse
      // so both paws and tail animate naturally just like real typing.
      this.lastMouse = -100;
      this.leftMouseDown = false;
    }
    this.wake(repeat || synthetic ? 'gentle' : 'abrupt');
    if (repeat) return;

    this.lastKey = this.elapsed;
    this.lastKeySynthetic = synthetic;
    if (!synthetic) {
      this.lastRealKey = this.elapsed;
      this.strokes.push(this.elapsed);
      const burst = this.strokes.filter((s) => this.elapsed - s < 0.18).length;
      if (burst >= 4 && this.currentSkin?.id !== 'naiwa') {
        this.pokeAnnoy(0.32);
      }
    }

    const impulseScale = (synthetic ? 0.42 : 1.0) * this.getSmallStageAtten();

    const useTail =
      this.currentSkin?.id === 'naiwa'
        ? false
        : this.tailKeyMode === 'custom'
          ? this.tailKeyIdSet.has(k.spec.id)
          : !this.isCross &&
            this.tailKeyMode !== 'off' &&
            (this.desk.isRightEdgeTailKey(k.spec.id) ||
              (this.tailKeyMode === 'smart' && (k.spec.id === 'space' || k.spec.id === 'enter')));
    const bubble = formatBubbleForVk(vk, k.spec, this.desk.getLayoutId()) || k.spec.label || k.spec.id;
    if (useTail) {
      this.triggerTailKey(k.spec.id, bubble, impulseScale);
      return;
    }

    const mousingNow = this.isMousing();
    const isLeftSideScreen = k.x < 0.05;
    const pawKey: 'L' | 'R' = mousingNow ? 'R' : isLeftSideScreen ? 'L' : 'R';
    const paw = this.paws[pawKey];
    paw.from.copy(paw.pos);
    paw.keyId = k.spec.id;
    paw.t0 = this.elapsed;
    paw.lastActive = this.elapsed;
    const keyWorld = this.desk.pawKeyTopWorld(k.spec.id, paw.side, this.tmpV1);
    paw.dur = clamp(paw.pos.distanceTo(keyWorld) * 0.085, 0.060, 0.095);
    paw.down = true;
    this.desk.setKeyDown(k.spec.id, true);

    this.sSquash.kick(0.32 * impulseScale);
    this.sPitch.kick(0.75 * impulseScale);
    this.activeCustomAdapter?.onKeyDown?.(keyWorld, paw.side, false);
    this.nameTag3d.onTypingImpulse(paw.side);
    if (this.showKeyBubbles) {
      this.spawnKeyPopup(k.spec.id, bubble, paw.side);
    }
  }

  public onKeyUp(vk: number): void {
    if (this.externalRenderHook) return;
    const k = this.desk.resolveKey(vk);
    if (!k) return;
    if (this.tailTap.keyId === k.spec.id) {
      this.tailTap.down = false;
    }
    this.desk.setKeyDown(k.spec.id, false);
    if (this.paws.L.keyId === k.spec.id) this.paws.L.down = false;
    if (this.paws.R.keyId === k.spec.id) this.paws.R.down = false;
    for (const p of this.popups) {
      if (p.keyId === k.spec.id && p.upAt === null) p.upAt = this.elapsed;
    }
    this.wakeRendering();
  }

  public onGlobalMouseMove(nx: number, ny: number): void {
    if (this.externalRenderHook) return;
    if (!this.embedded) {
      this.hasGlobalScreenCursor = true;
    }
    const moveDelta = Math.hypot(nx - this.lastMouseNX, ny - this.lastMouseNY);
    // Ignore 0px synthetic repeats & tiny optical-sensor desk vibration so sleep countdown never falsely resets!
    const jitterThreshold =
      this.asleep || this.sleepAmt > 0.35 || this.knittingActive || this.knitAmt > 0.35
        ? 0.006
        : 0.0028;
    if (moveDelta < jitterThreshold) {
      return;
    }

    this.lastMouseNX = nx;
    this.lastMouseNY = ny;
    this.cursorActiveAt = this.elapsed;

    const typingNow = this.elapsed - this.lastKey < 0.5 || this.paws.L.down || this.paws.R.down;
    if (typingNow && moveDelta < 0.015) {
      return;
    }

    this.wake('abrupt');
    const gap = this.elapsed - this.lastSampleT;
    if (this.lastSampleX !== null && this.lastSampleY !== null && gap > 0 && gap <= 0.14) {
      const dist = Math.hypot(nx - this.lastSampleX, ny - this.lastSampleY);
      if (dist > 0.0015 && dist < 0.45) {
        this.pointerSamples.push({ t: this.elapsed, dist });
      }
    }
    this.lastSampleX = nx;
    this.lastSampleY = ny;
    this.lastSampleT = this.elapsed;

    this.desk.setMouseNormalized(clamp(nx, 0, 1), clamp(ny, 0, 1));
    this.lastMouse = this.elapsed;
    this.paws.L.lastActive = this.elapsed;
  }

  private resetPetRub(): void {
    this.petStrokePrevX = null;
    this.petStrokePrevY = null;
    this.petStrokeDirX = 0;
    this.petStrokeDirY = 0;
    this.petStrokeTravel = 0;
    this.petStrokeCount = 0;
  }

  /**
   * Requires intentional back-and-forth rub (or sustained stroke) before squinting eyes for petting,
   * so moving the mouse onto the face to click the nose for cross-eyes NEVER conflicts with petting!
   */
  private advancePetRub(x: number, y: number, minStroke: number, maxStep: number): boolean {
    if (this.elapsed - this.petStrokeLastT > 0.45) {
      this.resetPetRub();
    }
    this.petStrokeLastT = this.elapsed;
    if (this.petStrokePrevX === null || this.petStrokePrevY === null) {
      this.petStrokePrevX = x;
      this.petStrokePrevY = y;
      return false;
    }
    const dx = x - this.petStrokePrevX;
    const dy = y - this.petStrokePrevY;
    const dist = Math.hypot(dx, dy);
    this.petStrokePrevX = x;
    this.petStrokePrevY = y;
    if (dist < minStroke * 0.08 || dist > maxStep) return this.petStrokeCount >= 1;

    const ux = dx / dist;
    const uy = dy / dist;
    if (this.petStrokeDirX === 0 && this.petStrokeDirY === 0) {
      this.petStrokeDirX = ux;
      this.petStrokeDirY = uy;
      this.petStrokeTravel = dist;
    } else {
      const dot = ux * this.petStrokeDirX + uy * this.petStrokeDirY;
      if (dot > 0.25) {
        this.petStrokeTravel += dist;
        if (this.petStrokeTravel >= minStroke * 5.2) {
          this.petStrokeCount += 1;
          this.petStrokeTravel = minStroke;
        }
      } else {
        if (this.petStrokeTravel >= minStroke) {
          this.petStrokeCount += 1;
          this.petStrokeDirX = ux;
          this.petStrokeDirY = uy;
          this.petStrokeTravel = dist;
        } else {
          this.petStrokeDirX = ux;
          this.petStrokeDirY = uy;
          this.petStrokeTravel = dist;
        }
      }
    }
    return this.petStrokeCount >= 1;
  }

  public onWindowCursor(relX: number, relY: number, overCat: boolean): void {
    const delta = Math.hypot(relX - this.lastCursorRelX, relY - this.lastCursorRelY);
    this.lastCursorRelX = relX;
    this.lastCursorRelY = relY;
    this.cursorOverCat = overCat;
    const nextPeekHover = this.peekEdge !== 'none' && overCat;
    if (nextPeekHover !== this.peekHoveredNow) {
      this.peekHoveredNow = nextPeekHover;
      this.wakeRendering();
    }
    if (delta > 0.0015) {
      this.cursorNdc.set(clamp(relX * 2 - 1, -1.6, 1.6), clamp(1 - relY * 2, -1.4, 1.4));
      this.cursorActiveAt = this.elapsed;
      this.wakeRendering();
    }
    if (
      overCat &&
      !this.privacyMode &&
      !this.treatActive &&
      !this.externalRenderHook &&
      !this.leftMouseDown &&
      !this.rightMouseDown &&
      this.elapsed >= this.boopUntil &&
      delta > 0.004
    ) {
      if (this.advancePetRub(relX, relY, 0.032, 0.28)) {
        // Lower face / upper chest rub triggers warm chin scratch; upper head rub triggers classic head petting!
        const isChinZone = relY >= 0.44 && relY <= 0.62 && relX >= 0.36 && relX <= 0.64;
        if (isChinZone) {
          this.chinUntil = Math.max(this.chinUntil, this.elapsed + 0.52);
          this.nextHeartAt = Math.min(this.nextHeartAt, this.elapsed + 0.14);
          this.onInteractionSync?.({ kind: 'pet', zone: 'chin' });
        } else {
          this.petting = true;
          this.petUntil = this.elapsed + 0.36;
          this.petX = clamp(this.cursorNdc.x * 2.0, -1, 1);
          this.hadHeartyPet = true;
          this.onInteractionSync?.({ kind: 'pet', zone: 'head', petX: this.petX });
        }
        this.wake('gentle');
        this.wakeAt = -100;
        this.isCross = false;
        this.annoy = 0;
      }
    } else if (!overCat) {
      this.resetPetRub();
    }
  }

  public onMouseDown(btn: string, point?: PadPoint): void {
    if (this.externalRenderHook) return;
    if (this.desk.pad.enabled) this.desk.pad.press(point);
    this.wake('abrupt');
    this.lastMouse = this.elapsed;
    this.paws.L.lastActive = this.elapsed;
    if (btn === 'left') this.leftMouseDown = true;
    if (btn === 'right') this.rightMouseDown = true;
    if (btn === 'middle') this.desk.pulseScrollWheel();
    this.sSquash.kick(0.24);
  }

  public onMouseUp(btn: string): void {
    if (this.externalRenderHook) return;
    if (btn === 'left') this.leftMouseDown = false;
    if (btn === 'right') this.rightMouseDown = false;
  }

  public onMouseWheel(delta = 0): void {
    if (this.externalRenderHook) return;
    this.wake('abrupt');
    this.lastMouse = this.elapsed;
    this.paws.L.lastActive = this.elapsed;
    this.desk.pulseScrollWheel(delta);
  }

  public onPointerMove(
    clientX: number,
    clientY: number,
    insideCanvas: boolean,
    allowPetting: boolean,
  ): boolean {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;

    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    this.lastCursorRelX = nx;
    this.lastCursorRelY = ny;
    this.cursorNdc.set(nx * 2 - 1, -(ny * 2 - 1));
    this.cursorActiveAt = this.elapsed;
    this.wakeRendering();

    const sx = clientX / 1440;
    const sy = clientY / 1440;
    const gap = this.elapsed - this.lastSampleT;
    if (this.lastSampleX !== null && this.lastSampleY !== null && gap > 0 && gap <= 0.14) {
      const dist = Math.hypot(sx - this.lastSampleX, sy - this.lastSampleY);
      if (dist > 0.0015 && dist < 0.45) {
        this.pointerSamples.push({ t: this.elapsed, dist });
      }
    }
    this.lastSampleX = sx;
    this.lastSampleY = sy;
    this.lastSampleT = this.elapsed;

    if (insideCanvas) {
      this.desk.setMouseNormalized(clamp(nx, 0, 1), clamp(ny, 0, 1));
      if (this.elapsed - this.lastKey > 0.45) {
        this.lastMouse = this.elapsed;
        this.paws.L.lastActive = this.elapsed;
      }
    }

    let overInteractive = false;
    let hitPettableHead = false;
    this.peekHoveredNow = false;
    if (
      insideCanvas &&
      allowPetting &&
      this.currentSkin?.id !== 'naiwa' &&
      !this.treatActive &&
      !this.externalRenderHook &&
      !this.leftMouseDown &&
      !this.rightMouseDown &&
      !this.isDragging
    ) {
      if (this.hitTestTailCurveInClientSpace(this.tailCurve, clientX, clientY, rect, 28, 32)) {
        overInteractive = true;
      }

      this.raycaster.setFromCamera(this.cursorNdc, this.camera);
      const hits = this.raycaster.intersectObjects(this.petMeshes, false);
      if (hits.length > 0 && (this.peekAmt > 0.35 || hits[0].point.y >= 0.92)) {
        this.headMount.updateMatrixWorld(true);
        const localPt = hits[0].point.clone();
        this.headMount.worldToLocal(localPt);
        if (this.peekAmt > 0.35) {
          this.peekHoveredNow = true;
        }
        const inChin = Math.abs(localPt.x) < 0.36 && localPt.y <= -0.16 && localPt.y > -0.52 && localPt.z > 0.04;
        if (inChin) {
          overInteractive = true;
          hitPettableHead = true;
          if (this.elapsed >= this.boopUntil && this.advancePetRub(clientX, clientY, 12, 90)) {
            this.chinUntil = Math.max(this.chinUntil, this.elapsed + 0.45);
            this.nextHeartAt = Math.min(this.nextHeartAt, this.elapsed + 0.14);
            this.wake('gentle');
            this.wakeAt = -100;
            this.isCross = false;
            this.annoy = 0;
            this.onInteractionSync?.({ kind: 'pet', zone: 'chin' });
          }
        } else if (this.peekAmt > 0.35 || hits[0].point.y >= 1.15) {
          overInteractive = true;
          hitPettableHead = true;
          if (this.elapsed >= this.boopUntil && this.advancePetRub(clientX, clientY, 12, 90)) {
            this.petting = true;
            this.petUntil = this.elapsed + 0.36;
            this.petX = clamp(this.cursorNdc.x * 2.5, -1, 1);
            this.hadHeartyPet = true;
            this.wake('gentle');
            this.wakeAt = -100;
            this.isCross = false;
            this.annoy = 0;
            this.onInteractionSync?.({ kind: 'pet', zone: 'head', petX: this.petX });
          }
        }
      }
    }
    if (!hitPettableHead) {
      this.resetPetRub();
    }
    return overInteractive;
  }

  public getStateSummary(): {
    mood: string;
    activeIdle: string | null;
    peekEdge: PeekEdge;
    orbitAz: number;
    orbitEl: number;
    collar: CollarColorId;
    style: RenderStyle3D;
  } {
    const previewActive = this.peekPreviewEdge !== 'none';
    const scruffActive = !previewActive && (this.isDragging || this.elapsed < this.scruffDemoUntil || this.scruffAmt > 0.35);
    const mood = this.privacyMode
      ? '隐私防偷窥 🙈'
      : previewActive
        ? this.peekVisualEdge === 'left'
          ? '松手贴左边偷看 👀'
          : '松手贴右边偷看 👀'
        : this.dizzyAmt > 0.15
          ? '被晃晕啦 😵‍💫'
          : scruffActive
            ? '被拎起后颈皮 🫳'
          : this.peekAmt > 0.45
          ? this.peekVisualEdge === 'left'
            ? '左侧贴边偷看 👀'
            : '右侧贴边偷看 👀'
          : this.boopAmt > 0.15
            ? '戳鼻头斗鸡眼 🤧'
            : this.isCross
              ? '生气飞机耳 💢'
              : this.tailGlanceAmt > 0.25
                ? '被戳尾巴警惕 ⚡'
                : this.chinAmt > 0.25
                  ? '挠下巴超享受 💛'
                  : this.sleepAmt > 0.5
                    ? '打瞌睡 Zzz'
                    : this.idleAct?.kind === 'doze'
                      ? '点头钓鱼犯困 😵‍💫'
                      : this.idleAct?.kind === 'yawn'
                        ? '打哈欠 🥱'
                        : this.idleAct?.kind === 'stretch'
                          ? '伸大懒腰 🐱'
                          : this.idleAct?.kind === 'groom'
                            ? '舔爪洗脸 🐾'
                            : this.idleAct?.kind === 'knead'
                              ? '键盘踩奶 🍞'
                              : this.elapsed < this.curiousUntil
                                ? '好奇大圆瞳 ✨'
                                : this.petting
                                  ? '被摸头呼噜中 💛'
                                  : this.desk.isGamepadActive() && (this.gpInputLive || this.elapsed - this.lastGamepadInput < 3.5)
                                    ? '手柄开黑中 🎮'
                                    : '平静待机 3D 🐾';
    return {
      mood,
      activeIdle: this.idleAct?.kind ?? null,
      peekEdge: this.peekEdge,
      orbitAz: Math.round(this.orbitAzimuthTarget),
      orbitEl: Math.round(this.orbitElevTarget),
      collar: this.collarId,
      style: this.renderStyle,
    };
  }

  // ---- External 3D Fishing Mode Hook & Permanent 1% Golden Crown ----

  public setExternalRenderHook(hook: ((dt: number) => void) | null): void {
    this.externalRenderHook = hook;
    if (hook) {
      this.petting = false;
      this.petUntil = -100;
      this.chinUntil = -100;
      this.boopUntil = -100;
      this.idleAct = null;
      this.paws.L.down = false;
      this.paws.L.keyId = null;
      this.paws.R.down = false;
      this.paws.R.keyId = null;
      this.tailTap.down = false;
      this.tailTap.reach = 0;
      this.tailTap.keyId = null;
      this.leftMouseDown = false;
      this.rightMouseDown = false;
      this.lastKey = -100;
      this.lastRealKey = -100;
      this.lastKeySynthetic = false;
      this.lastMouse = -100;
      this.sShift.x = 0;
      this.sShift.v = 0;
      this.sHunch.x = 0;
      this.sHunch.v = 0;
      for (const popup of this.popups) {
        this.scene.remove(popup.sprite);
        popup.sprite.material.dispose();
      }
      this.popups.length = 0;
      this.resetPetRub();
      this.wake('gentle');
      this.wakeRendering();
    } else {
      this.wakeRendering();
    }
  }

  private syncCrownMount(): void {
    if (!this.crownGroup) return;
    const adapter = this.activeCustomAdapter;
    if (adapter && adapter.isReady?.() !== false) {
      const fit = adapter.getAccessoryFit?.() ?? null;
      if (fit && fit.allowedSlots.includes('headTop')) {
        if (this.crownGroup.parent !== fit.headTopMount) {
          fit.headTopMount.add(this.crownGroup);
        }
        this.crownGroup.visible = this.crownVisible;
      } else {
        this.crownGroup.visible = false;
      }
      return;
    }
    if (this.crownGroup.parent !== this.headMount) {
      this.headMount.add(this.crownGroup);
    }
    this.crownGroup.visible = this.crownVisible && !isNonCatBreedId(this.currentSkin?.id);
  }

  public setCrownVisible(visible: boolean): void {
    this.crownVisible = visible;
    if (visible && this.knittingPersisted.wearSantaHat) {
      // Crown and Santa Hat share the top-of-head slot (mutually exclusive)
      this.knittingPersisted.wearSantaHat = false;
      this.emitKnittingSnapshot('hat', true);
    }
    if (visible && !this.crownGroup && !this.crownLoading) {
      this.crownLoading = true;
      void import('./fishingCatches3d')
        .then(({ buildRoyalCrown3D, WEARABLE_CROWN_CALIBRATION }) => {
          this.crownLoading = false;
          if (this.disposed || this.crownGroup || !this.crownVisible) return;
          const crown = buildRoyalCrown3D(WEARABLE_CROWN_CALIBRATION.scale);
          crown.position.set(...WEARABLE_CROWN_CALIBRATION.position);
          crown.rotation.set(...WEARABLE_CROWN_CALIBRATION.rotation);
          this.headMount.add(crown);
          this.crownGroup = crown;
          this.syncCrownMount();
          this.wakeRendering();
        })
        .catch(() => {
          this.crownLoading = false;
        });
    }
    this.syncCrownMount();
    this.wakeRendering();
  }

  // ---- Rest-Time Knitting & Wearable Handmade Santa Hat Public API (v5.2.0) ----

  private ensureKnittingProps3D(): KnittingProps3D {
    if (!this.knittingProps3d) {
      this.knittingProps3d = new KnittingProps3D();
      this.scene.add(this.knittingProps3d.root);
    }
    return this.knittingProps3d;
  }

  private ensureSantaHat3D(): WearableSantaHat3D {
    if (!this.santaHat3d) {
      this.santaHat3d = new WearableSantaHat3D();
      this.headMount.add(this.santaHat3d.root);
    }
    return this.santaHat3d;
  }

  private canActiveBreedWearSantaHat(): boolean {
    const adapter = this.activeCustomAdapter;
    if (adapter && adapter.isReady?.() !== false) {
      const fit = adapter.getAccessoryFit?.() ?? null;
      return Boolean(fit && fit.allowedSlots.includes('headTop'));
    }
    return !isNonCatBreedId(this.currentSkin?.id);
  }

  private syncSantaHatMount(): void {
    if (!this.santaHat3d) return;
    const wantVisible =
      this.knittingPersisted.santaHatUnlocked &&
      this.knittingPersisted.wearSantaHat &&
      !this.crownVisible;
    const adapter = this.activeCustomAdapter;
    if (adapter && adapter.isReady?.() !== false) {
      const fit = adapter.getAccessoryFit?.() ?? null;
      if (fit && fit.allowedSlots.includes('headTop')) {
        if (this.santaHat3d.root.parent !== fit.headTopMount) {
          fit.headTopMount.add(this.santaHat3d.root);
        }
        this.santaHat3d.snapVisible(wantVisible);
      } else {
        this.santaHat3d.snapVisible(false);
      }
      return;
    }
    if (this.santaHat3d.root.parent !== this.headMount) {
      this.headMount.add(this.santaHat3d.root);
    }
    this.santaHat3d.snapVisible(wantVisible && !isNonCatBreedId(this.currentSkin?.id));
  }

  private emitKnittingSnapshot(
    reason: 'start' | 'progress' | 'stop' | 'unlocked' | 'hat',
    force = false,
  ): void {
    if (!this.onKnittingChange) return;
    const now = performance.now();
    const minGap = this.knittingTimeScale > 1 ? 120 : 2000;
    if (!force && now - this.knittingLastEmitMs < minGap) return;
    this.knittingLastEmitMs = now;
    this.onKnittingChange(this.getKnittingSnapshot(), reason);
  }

  public getKnittingSnapshot(): KnittingSnapshot {
    return buildKnittingSnapshot(this.knittingPersisted, {
      active: this.knittingActive,
      sessionSeconds: this.knittingSessionSec,
      targetSeconds: KNITTING_TARGET_SECONDS,
    });
  }

  public setKnittingState(state: Partial<KnittingPersistedState>): void {
    const prevWear = this.knittingPersisted.wearSantaHat;
    const prevUnlocked = this.knittingPersisted.santaHatUnlocked;
    const merged = normalizeKnittingPersisted({
      ...this.knittingPersisted,
      ...state,
    });
    this.knittingPersisted = merged;
    const wearChanged =
      prevWear !== merged.wearSantaHat || prevUnlocked !== merged.santaHatUnlocked;
    if (merged.wearSantaHat && merged.santaHatUnlocked) {
      if (this.crownVisible) {
        this.crownVisible = false;
        if (this.crownGroup) this.crownGroup.visible = false;
      }
      if (wearChanged || !this.santaHat3d) {
        this.ensureSantaHat3D();
        this.syncSantaHatMount();
      }
    } else if (this.santaHat3d) {
      this.santaHat3d.snapVisible(false);
    }
    if (wearChanged) {
      this.emitKnittingSnapshot('hat', true);
      this.wakeRendering();
    }
  }

  public setKnittingEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.knittingPersisted.enabled === next) return;
    this.knittingPersisted.enabled = next;
    if (!next && this.knittingActive) {
      this.stopKnittingInternal(false);
    }
    this.emitKnittingSnapshot('stop', true);
  }

  public setKnittingTimeScale(scale: number): void {
    this.knittingTimeScale = Number.isFinite(scale) && scale > 0 ? clamp(scale, 1, 7200) : 1;
  }

  public setKnittingProgress(progress: number): void {
    const p = clamp(progress, 0, 1);
    this.knittingPersisted.totalSeconds = p * KNITTING_TARGET_SECONDS;
    if (p < 1) {
      this.knittingPersisted.santaHatUnlocked = false;
      this.knittingPersisted.wearSantaHat = false;
      this.knittingPersisted.santaHatBubbleDismissed = false;
      this.emitKnittingSnapshot('progress', true);
    } else {
      this.triggerSantaHatUnlockCelebration();
    }
    this.wakeRendering();
  }

  public setSantaHatVisible(visible: boolean, animate = true): void {
    const next = Boolean(visible);
    if (next) {
      this.knittingPersisted.santaHatUnlocked = true;
      this.knittingPersisted.wearSantaHat = true;
      if (this.crownVisible) {
        this.crownVisible = false;
        if (this.crownGroup) this.crownGroup.visible = false;
      }
      const hat = this.ensureSantaHat3D();
      this.syncSantaHatMount();
      if (this.canActiveBreedWearSantaHat()) {
        if (animate) {
          hat.triggerPopIn(false);
          this.santaHatPopUntil = this.elapsed + 1.2;
        } else {
          hat.snapVisible(true);
        }
      }
    } else {
      this.knittingPersisted.wearSantaHat = false;
      if (this.santaHat3d) {
        if (animate) {
          this.santaHatPopUntil = this.elapsed + 0.65;
        } else {
          this.santaHat3d.snapVisible(false);
        }
      }
    }
    this.emitKnittingSnapshot('hat', true);
    this.wakeRendering();
  }

  private canActiveBreedKnit(): boolean {
    if (this.currentSkin?.id === 'naiwa') return true;
    return !isNonCatBreedId(this.currentSkin?.id);
  }

  public startKnittingDemo(): void {
    if (!this.canActiveBreedKnit()) return;
    this.asleep = false;
    this.knittingFinishedThisIdle = false;
    this.beginKnittingSession();
  }

  public stopKnitting(): void {
    if (!this.knittingActive) return;
    this.stopKnittingInternal(false);
  }

  private beginKnittingSession(): void {
    if (!this.canActiveBreedKnit()) return;
    this.ensureKnittingProps3D();
    this.knittingActive = true;
    this.knittingSessionSec = 0;
    this.knittingPersisted.sessionsCount += 1;
    this.idleAct = null;
    this.isCross = false;
    this.knitNextGlanceAt = this.elapsed + 9.0 + Math.random() * 5.0;
    this.knitGlanceUntil = -100;
    this.emitKnittingSnapshot('start', true);
    this.wakeRendering();
  }

  private stopKnittingInternal(caughtByUser: boolean): void {
    if (!this.knittingActive) return;
    this.knittingActive = false;
    this.knitGlanceUntil = -100;
    if (caughtByUser) {
      this.sSquash.kick(-0.26);
      this.sEars.kick(1.45);
    }
    this.emitKnittingSnapshot('stop', true);
    this.wakeRendering();
  }

  private triggerSantaHatUnlockCelebration(): void {
    this.knittingPersisted.santaHatUnlocked = true;
    this.knittingPersisted.wearSantaHat = true;
    this.knittingPersisted.santaHatBubbleDismissed = false;
    if (this.crownVisible) {
      this.crownVisible = false;
      if (this.crownGroup) this.crownGroup.visible = false;
    }
    this.knittingActive = false;
    this.knittingFinishedThisIdle = true;
    this.knitGlanceUntil = -100;
    // Stay awake & proud wearing the newly knitted Santa Hat before getting sleepy again
    this.lastInput = this.elapsed;

    const hat = this.ensureSantaHat3D();
    this.syncSantaHatMount();
    hat.triggerPopIn(true);
    this.santaHatPopUntil = this.elapsed + 1.8;

    this.sSquash.kick(-0.42);
    this.sEars.kick(2.4);
    const customHeadMount =
      this.activeCustomAdapter && this.activeCustomAdapter.isReady?.() !== false
        ? this.activeCustomAdapter.getAccessoryFit?.()?.headTopMount ?? null
        : null;
    if (customHeadMount) {
      customHeadMount.updateMatrixWorld(true);
    } else {
      this.headMount.updateMatrixWorld(false);
    }
    const fxMat = customHeadMount ? customHeadMount.matrixWorld : this.headMount.matrixWorld;
    for (const side of [-1, 0, 1] as const) {
      const fxPos = new THREE.Vector3(
        side * (customHeadMount ? 0.30 : 0.34),
        (customHeadMount ? 0.52 : 0.56) + (side === 0 ? 0.14 : 0),
        0.14,
      ).applyMatrix4(fxMat);
      this.spawnFx(
        side === 0 ? 'heart' : 'sparkle',
        fxPos,
        new THREE.Vector3(side * 0.24, 0.52, 0.04),
        side === 0 ? 0.25 : 0.24,
        1.45,
      );
    }
    this.emitKnittingSnapshot('unlocked', true);
    this.wakeRendering();
  }

  // ---- Interactive "喂猫条" (Churu Cat Treat) Public API & 3D Prop ----

  public startTreatMode(flavor?: TreatFlavor): void {
    if (isNonCatBreedId(this.currentSkin?.id)) return;
    if (this.isHandoverActive()) this.cancelHandover();
    if (flavor) {
      this.treatFlavor = flavor;
    }
    if (!this.treatPropBuilt) {
      this.buildTreatProp();
      this.treatPropBuilt = true;
    } else if (flavor) {
      this.applyTreatFlavorMaterials();
    }
    this.wake('gentle');
    this.isCross = false;
    this.annoy = 0;
    this.idleAct = null;
    this.petting = false;
    this.petUntil = -100;
    this.chinUntil = -100;
    this.boopUntil = -100;
    this.resetPetRub();
    this.treatActive = true;
    this.treatAmount = 1.0;
    this.treatPhase = 'tracking';
    this.treatNearTime = 0;
    this.treatSwatUntil = -100;
    this.treatAfterglowUntil = -100;
    this.treatLastLickCycle = Math.floor(this.treatLickPhase / (Math.PI * 2));
    this.treatNextHeartAt = this.elapsed + 0.25;
    // Start tube gracefully off to upper-right of the cat's head
    this.computeTreatMouthWorld();
    this.treatGoalPos.set(
      this.treatMouthWorld.x + 0.72,
      this.treatMouthWorld.y + 0.14,
      this.treatMouthWorld.z + 0.28,
    );
    if (this.treatPopScale < 0.05) {
      this.treatPos.copy(this.treatGoalPos);
    }
    this.wakeRendering();
    this.emitTreatStatus(true);
  }

  public stopTreatMode(): void {
    const wasActive = this.treatActive || this.treatPhase !== 'idle' || this.treatAutoDemo;
    this.treatActive = false;
    this.treatAutoDemo = false;
    this.treatSqueezing = false;
    this.treatHasPointer = false;
    this.treatPhase = 'idle';
    this.treatNearTime = 0;
    this.treatSwatUntil = -100;
    this.treatAfterglowUntil = -100;
    if (wasActive) {
      this.wakeRendering();
      this.emitTreatStatus(true);
    }
  }

  public setTreatFlavor(flavor: TreatFlavor): void {
    this.treatFlavor = flavor;
    this.applyTreatFlavorMaterials();
    this.emitTreatStatus(true);
  }

  public setTreatPointer(clientX: number, clientY: number, squeezing: boolean): void {
    this.treatPointerClientX = clientX;
    this.treatPointerClientY = clientY;
    this.treatHasPointer = true;
    this.treatSqueezing = Boolean(squeezing);
    if (this.treatActive) {
      this.lastInput = this.elapsed;
      this.wakeRendering();
    }
  }

  public setTreatAutoDemo(enabled: boolean): void {
    const next = Boolean(enabled);
    this.treatAutoDemo = next;
    this.treatAutoStartMs = performance.now();
    if (next && (!this.treatActive || this.treatPhase === 'idle' || this.treatPhase === 'afterglow')) {
      this.startTreatMode(this.treatFlavor);
    }
    this.wakeRendering();
    this.emitTreatStatus(true);
  }

  public getTreatStatus(): TreatStatusSnapshot {
    return {
      active: this.treatActive,
      phase: this.treatPhase,
      amount: clamp(this.treatAmount, 0, 1),
      flavor: this.treatFlavor,
      fedCount: this.treatFedCount,
      autoDemo: this.treatAutoDemo,
    };
  }

  private emitTreatStatus(force = false): void {
    if (!this.onTreatUpdate) return;
    const nowMs = performance.now();
    if (!force && nowMs - this.treatLastEmitMs < 65) return;
    this.treatLastEmitMs = nowMs;
    this.onTreatUpdate(this.getTreatStatus());
  }

  private getTreatPouchTexture(flavor: TreatFlavor): THREE.CanvasTexture {
    let tex = this.treatPouchTexCache.get(flavor);
    if (!tex) {
      tex = buildTreatPouchTexture(flavor);
      this.treatPouchTexCache.set(flavor, tex);
    }
    return tex;
  }

  private getTreatPureeTexture(flavor: TreatFlavor): THREE.CanvasTexture {
    let tex = this.treatPureeTexCache.get(flavor);
    if (!tex) {
      tex = buildTreatPureeTexture(flavor);
      this.treatPureeTexCache.set(flavor, tex);
    }
    return tex;
  }

  private buildTreatProp(): void {
    const spec = TREAT_FLAVORS[this.treatFlavor];
    const pouchTex = this.getTreatPouchTexture(this.treatFlavor);
    const pureeTex = this.getTreatPureeTexture(this.treatFlavor);
    const crimpTex = buildTreatCrimpTexture();

    this.treatBodyMat = createTexturedTreatMaterial(pouchTex, 0.22, 0.16, spec.pouchBase, 34.0);
    this.treatPureeMat = createTexturedTreatMaterial(pureeTex, 0.30, 0.18, spec.pureeHighlight, 22.0);
    const foilMat = createHeadsetMaterial('#d5dce5', 0.44, 0.22, '#f5f8fc');
    const foilInnerMat = createHeadsetMaterial('#695446', 0.08, 0.05, '#8a705d');
    const crimpMat = createTexturedTreatMaterial(crimpTex, 0.48, 0.24, '#eef3f9', 26.0);
    const is3dVal = this.renderStyle === '3d' ? 1.0 : 0.0;
    for (const m of [this.treatBodyMat, this.treatPureeMat, foilMat, foilInnerMat, crimpMat]) {
      m.uniforms.uIs3D.value = is3dVal;
    }
    this.headsetShaderMats.push(this.treatBodyMat, this.treatPureeMat, foilMat, foilInnerMat, crimpMat);

    // Local space: (0,0,0) = organic creamy meat-puree dollop emerging from torn foil spout; pouch extends along +X!
    const pureePartA = new THREE.SphereGeometry(0.048, 18, 14);
    pureePartA.scale(1.26, 0.88, 0.88);
    const pureePartB = new THREE.SphereGeometry(0.036, 16, 12);
    pureePartB.scale(1.12, 0.96, 0.92);
    pureePartB.translate(0.024, 0.010, 0.008);
    const mergedPureeGeo = mergeStaticGeometries([{ geo: pureePartA }, { geo: pureePartB }]);
    pureePartA.dispose();
    pureePartB.dispose();
    this.treatPureeMesh = new THREE.Mesh(mergedPureeGeo, this.treatPureeMat);
    this.treatPureeMesh.position.set(-0.014, 0, 0);
    this.treatPureeMesh.renderOrder = 32;

    // Torn brushed-aluminum foil collar + tiny shaded mouth opening where puree squeezes out
    const nozzleGeo = new THREE.CylinderGeometry(0.068, 0.042, 0.072, 20);
    nozzleGeo.rotateZ(-Math.PI / 2);
    nozzleGeo.scale(1.0, 1.0, 0.46);
    this.treatNozzleMesh = new THREE.Mesh(nozzleGeo, foilMat);
    this.treatNozzleMesh.position.set(0.042, 0, 0);
    this.treatNozzleMesh.renderOrder = 31;

    const cavityGeo = new THREE.CircleGeometry(0.036, 14);
    cavityGeo.rotateY(-Math.PI / 2);
    cavityGeo.scale(1.0, 1.0, 0.48);
    const cavityMesh = new THREE.Mesh(cavityGeo, foilInnerMat);
    cavityMesh.position.set(0.005, 0, 0);
    cavityMesh.renderOrder = 31;

    // Authentic laminated satin Churu sachet body:
    // rotateY(PI) BEFORE rotateZ(-PI/2) centers u = 0.5 cleanly toward +Z (front camera, zero UV seam!).
    const bodyGeo = new THREE.CylinderGeometry(0.088, 0.070, 1.0, 24);
    bodyGeo.rotateY(Math.PI);
    bodyGeo.rotateZ(-Math.PI / 2);
    bodyGeo.translate(0.5, 0, 0);
    bodyGeo.scale(1.0, 1.0, 0.44);
    this.treatBodyMesh = new THREE.Mesh(bodyGeo, this.treatBodyMat);
    this.treatBodyMesh.position.set(0.076, 0, 0);
    this.treatBodyMesh.renderOrder = 30;

    // Ribbed metallic heat-seal / rolled foil tail that slides forward & thickens slightly as tube empties!
    const rolledGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.195, 16);
    this.treatRolledMesh = new THREE.Mesh(rolledGeo, crimpMat);
    this.treatRolledMesh.position.set(0.68, 0, 0);
    this.treatRolledMesh.renderOrder = 31;

    // 3D Sculpted Ingredient Silhouette Charms (Drumstick bone / Forked Salmon tail + dorsal fin / Crimson Lobster tail + twin claws!)
    const boneMat = createHeadsetMaterial('#faf5e8', 0.28, 0.22, '#ffffff');
    this.treatFishTailMat = createHeadsetMaterial('#f97316', 0.36, 0.26, '#fed7aa');
    const lobShellMat = createHeadsetMaterial('#e11d48', 0.42, 0.28, '#fda4af');
    const lobAccentMat = createHeadsetMaterial('#f97316', 0.36, 0.24, '#fed7aa');
    for (const m of [boneMat, this.treatFishTailMat, lobShellMat, lobAccentMat]) {
      m.uniforms.uIs3D.value = is3dVal;
      this.headsetShaderMats.push(m);
    }

    // (a) 🍗 Chicken Treat: Cute sculpted ivory drumstick bone handle peeking from rear foil!
    const boneShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.029, 0.125, 12), boneMat);
    boneShaft.rotation.z = -Math.PI / 2;
    boneShaft.position.set(0.055, 0, 0);
    boneShaft.renderOrder = 31;
    const boneKnobA = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 10), boneMat);
    boneKnobA.position.set(0.118, 0.024, 0);
    boneKnobA.renderOrder = 31;
    const boneKnobB = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 10), boneMat);
    boneKnobB.position.set(0.118, -0.024, 0);
    boneKnobB.renderOrder = 31;
    this.treatCharmChicken.add(boneShaft, boneKnobA, boneKnobB);

    // (b) 🍣 Salmon / Fish Treat: Sculpted forked fish tail fin + sleek dorsal fin so the tube reads as a cute 3D fish!
    const finGeo = new THREE.ConeGeometry(0.072, 0.165, 10);
    finGeo.scale(1.0, 1.0, 0.26);
    const finUp = new THREE.Mesh(finGeo, this.treatFishTailMat);
    finUp.position.set(0.068, 0.056, 0);
    finUp.rotation.z = -1.06;
    finUp.renderOrder = 31;
    const finDn = new THREE.Mesh(finGeo, this.treatFishTailMat);
    finDn.position.set(0.068, -0.056, 0);
    finDn.rotation.z = -2.08;
    finDn.renderOrder = 31;
    this.treatCharmFish.add(finUp, finDn);

    const dorsalGeo = new THREE.ConeGeometry(0.052, 0.115, 8);
    dorsalGeo.scale(1.55, 1.0, 0.24);
    this.treatFishDorsal = new THREE.Mesh(dorsalGeo, this.treatFishTailMat);
    this.treatFishDorsal.position.set(0.36, 0.105, 0);
    this.treatFishDorsal.rotation.z = -0.35;
    this.treatFishDorsal.renderOrder = 30;

    // (c) 🦞 Lobster Treat: 3-blade sculpted royal lobster tail fan + twin curved mini crimson lobster pincers!
    for (const [dy, rz, mat] of [
      [0.056, -1.16, lobShellMat],
      [0, -Math.PI / 2, lobAccentMat],
      [-0.056, -1.98, lobShellMat],
    ] as const) {
      const blade = new THREE.Mesh(new THREE.SphereGeometry(0.056, 12, 10), mat);
      blade.scale.set(1.55, 0.72, 0.28);
      blade.position.set(0.068, dy, 0);
      blade.rotation.z = rz + Math.PI / 2;
      blade.renderOrder = 31;
      this.treatCharmLobster.add(blade);
    }
    for (const sy of [-1, 1]) {
      const clawBody = new THREE.Mesh(new THREE.SphereGeometry(0.044, 12, 10), lobShellMat);
      clawBody.scale.set(1.45, 0.76, 0.52);
      clawBody.position.set(0.115, sy * 0.105, 0.014);
      clawBody.rotation.z = sy * 0.34;
      clawBody.renderOrder = 31;
      const clawThumb = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.055, 8), lobAccentMat);
      clawThumb.position.set(0.058, sy * 0.088, 0.016);
      clawThumb.rotation.z = sy * 1.15;
      clawThumb.renderOrder = 31;
      this.treatLobsterClaws.add(clawBody, clawThumb);
    }

    this.treatTailCharmGroup.add(this.treatCharmChicken, this.treatCharmFish, this.treatCharmLobster);
    this.treatTailCharmGroup.position.set(0.70, 0, 0);

    this.treatGroup.add(
      this.treatPureeMesh,
      cavityMesh,
      this.treatNozzleMesh,
      this.treatBodyMesh,
      this.treatRolledMesh,
      this.treatTailCharmGroup,
      this.treatFishDorsal,
      this.treatLobsterClaws,
    );
    this.applyTreatFlavorMaterials();
    this.treatGroup.visible = false;
    this.scene.add(this.treatGroup);
  }

  private applyTreatFlavorMaterials(): void {
    const spec = TREAT_FLAVORS[this.treatFlavor];
    if (!this.treatBodyMat) return;
    this.treatBodyMat.uniforms.uMap.value = this.getTreatPouchTexture(this.treatFlavor);
    (this.treatBodyMat.uniforms.uRim.value as THREE.Color).set(spec.pouchBase);
    this.treatPureeMat.uniforms.uMap.value = this.getTreatPureeTexture(this.treatFlavor);
    (this.treatPureeMat.uniforms.uRim.value as THREE.Color).set(spec.pureeHighlight);

    const isChicken = this.treatFlavor === 'chicken';
    const isLobster = this.treatFlavor === 'lobster';
    const isFish = !isChicken && !isLobster;
    this.treatCharmChicken.visible = isChicken;
    this.treatCharmLobster.visible = isLobster;
    this.treatLobsterClaws.visible = isLobster;
    this.treatCharmFish.visible = isFish;
    this.treatFishDorsal.visible = isFish;
    if (this.treatFishTailMat && isFish) {
      const tailHex = this.treatFlavor === 'salmon' ? '#f97316' : spec.tubePrimary;
      (this.treatFishTailMat.uniforms.uBase.value as THREE.Color).set(tailHex);
      (this.treatFishTailMat.uniforms.uRim.value as THREE.Color).set(spec.tubeLight);
    }
  }

  private computeTreatMouthWorld(): void {
    this.headMount.updateMatrixWorld(false);
    const mz = this.surfaceZ(0, -0.105) + 0.06;
    this.treatMouthWorld.set(0, -0.105, mz).applyMatrix4(this.headMount.matrixWorld);
  }

  private updateTreatState3D(dt: number, t: number): void {
    if (!this.treatActive) {
      this.treatPopScale += (0 - this.treatPopScale) * approach(14, dt);
      if (this.treatPopScale < 0.005) this.treatPopScale = 0;
      this.treatLickAmt += (0 - this.treatLickAmt) * approach(14, dt);
      this.treatHugAmt += (0 - this.treatHugAmt) * approach(12, dt);
      this.treatBlissAmt += (0 - this.treatBlissAmt) * approach(9, dt);
      this.treatImpatientAmt += (0 - this.treatImpatientAmt) * approach(12, dt);
      if (this.treatPopScale <= 0.005) {
        this.treatGroup.visible = false;
      }
      return;
    }

    // Auto-cancel cleanly on privacy mode or edge-peek
    if (this.privacyMode || this.peekEdge !== 'none') {
      this.stopTreatMode();
      return;
    }

    this.lastInput = t;
    this.computeTreatMouthWorld();
    const feedZ = this.treatMouthWorld.z + 0.16;
    // Compensate for the 24.5° studio camera pitch so the puree dollop aligns flush with the pink tongue tip!
    const mouthTargetY = this.treatMouthWorld.y + 0.052;

    // 1) Resolve desired 3D treat tip position (either Auto-Demo choreography or live user pointer!)
    let squeezingNow = this.treatSqueezing;
    if (this.treatAutoDemo) {
      const autoSec = (performance.now() - this.treatAutoStartMs) / 1000;
      if (this.treatPhase === 'afterglow') {
        squeezingNow = false;
      } else if (autoSec < 0.85) {
        // Wave playfully outside the approach radius so tracking eyes & eager paw hops show cleanly
        const u = autoSec / 0.85;
        this.treatGoalPos.set(
          this.treatMouthWorld.x + (0.68 + Math.sin(u * Math.PI * 2) * 0.16),
          mouthTargetY + 0.08 + Math.cos(u * Math.PI * 2) * 0.12,
          feedZ + 0.05,
        );
        squeezingNow = false;
      } else if (autoSec < 1.25) {
        // Glide smoothly straight to the cat's mouth (approach / sniff beat)
        const u = smoothstep(0.85, 1.25, autoSec);
        this.treatGoalPos.set(
          mix(this.treatMouthWorld.x + 0.68, this.treatMouthWorld.x + 0.01, u),
          mix(mouthTargetY + 0.20, mouthTargetY, u),
          mix(feedZ + 0.05, feedZ, u),
        );
        squeezingNow = false;
      } else {
        // Hold right on the pink tongue & squeeze smoothly until empty!
        const sway = Math.sin(this.treatLickPhase * 0.25) * 0.016;
        this.treatGoalPos.set(
          this.treatMouthWorld.x + 0.01 + sway,
          mouthTargetY,
          feedZ,
        );
        squeezingNow = true;
      }
    } else if (this.treatHasPointer) {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width > 4 && rect.height > 4) {
        const nx = clamp(((this.treatPointerClientX - rect.left) / rect.width) * 2 - 1, -1.05, 1.05);
        const ny = clamp(1 - ((this.treatPointerClientY - rect.top) / rect.height) * 2, -1.05, 1.05);
        this.treatNdc.set(nx, ny);
        this.camera.updateMatrixWorld(false);
        this.raycaster.setFromCamera(this.treatNdc, this.camera);
        this.treatPlane.constant = -feedZ;
        if (this.raycaster.ray.intersectPlane(this.treatPlane, this.treatHit)) {
          this.treatGoalPos.set(
            clamp(this.treatHit.x, this.treatMouthWorld.x - 1.55, this.treatMouthWorld.x + 1.55),
            clamp(this.treatHit.y, 0.32, this.treatMouthWorld.y + 0.72),
            feedZ,
          );
        }
      }
    }

    // 2) Phase transitions (afterglow > licking > impatient swat > approach > tracking)
    const prevPhase = this.treatPhase;
    const distToMouth = Math.hypot(
      this.treatGoalPos.x - this.treatMouthWorld.x,
      this.treatGoalPos.y - mouthTargetY,
    );
    const nearMouth = distToMouth < 0.62;

    if (this.treatPhase === 'afterglow') {
      if (t >= this.treatAfterglowUntil) {
        if (this.treatAutoDemo) {
          // Loop smoothly into a fresh Churu treat in auto-demo mode
          this.treatAmount = 1.0;
          this.treatPhase = 'tracking';
          this.treatAutoStartMs = performance.now();
          this.treatNearTime = 0;
        } else {
          this.stopTreatMode();
          return;
        }
      }
    } else if (nearMouth && squeezingNow && this.treatAmount > 0.001) {
      this.treatPhase = 'licking';
      this.treatNearTime = 0;
      this.treatSwatUntil = -100;
      // Gently magnetize the puree tip right onto the pink licking tongue!
      this.treatGoalPos.x = mix(this.treatGoalPos.x, this.treatMouthWorld.x + 0.01, 0.72);
      this.treatGoalPos.y = mix(this.treatGoalPos.y, mouthTargetY, 0.76);
      this.treatGoalPos.z = feedZ;

      this.treatAmount = Math.max(0, this.treatAmount - dt * 0.235);
      this.treatLickPhase = (this.treatLickPhase + dt * 15.8) % (Math.PI * 200);
      const lickCycle = Math.floor(this.treatLickPhase / (Math.PI * 2));
      if (lickCycle !== this.treatLastLickCycle) {
        this.treatLastLickCycle = lickCycle;
        catAudio.playTreatLick();
        this.sSquash.kick(0.14);
      }

      if (t >= this.treatNextHeartAt) {
        this.treatNextHeartAt = t + 0.36 + Math.random() * 0.20;
        const side = Math.random() < 0.5 ? -1 : 1;
        const hPos = new THREE.Vector3(
          this.treatMouthWorld.x + side * (0.34 + Math.random() * 0.16),
          this.treatMouthWorld.y + 0.18 + Math.random() * 0.12,
          this.treatMouthWorld.z + 0.14,
        );
        this.spawnFx('heart', hPos, new THREE.Vector3(side * 0.10, 0.46, 0.02), 0.22, 1.35);
      }

      if (this.treatAmount <= 0.001) {
        this.treatAmount = 0;
        this.treatPhase = 'afterglow';
        this.treatAfterglowUntil = t + 2.55;
        this.treatFedCount += 1;
        catAudio.playTreatFinish();
        this.sSquash.kick(-0.36);
        for (const side of [-1, 0, 1] as const) {
          this.spawnFx(
            side === 0 ? 'sparkle' : 'heart',
            new THREE.Vector3(
              this.treatMouthWorld.x + side * 0.34,
              this.treatMouthWorld.y + 0.24 + (side === 0 ? 0.14 : 0),
              this.treatMouthWorld.z + 0.16,
            ),
            new THREE.Vector3(side * 0.24, 0.54, 0.05),
            side === 0 ? 0.26 : 0.24,
            1.45,
          );
        }
        this.emitTreatStatus(true);
      }
    } else if (nearMouth) {
      this.treatNearTime += dt;
      if (this.treatNearTime > 3.0 && t > this.treatSwatUntil + 1.4) {
        // Tease Easter Egg: hovering near mouth >3s without squeezing triggers a cute playful paw swat!
        this.treatSwatUntil = t + 0.95;
        this.treatSwatSide = this.treatGoalPos.x < this.treatMouthWorld.x ? -1 : 1;
        this.treatNearTime = 1.2;
        catAudio.playTreatSwat();
        this.sSquash.kick(0.28);
        this.spawnFx(
          'sparkle',
          new THREE.Vector3(this.treatPos.x, this.treatPos.y + 0.12, this.treatPos.z + 0.06),
          new THREE.Vector3(this.treatSwatSide * 0.2, 0.28, 0.04),
          0.19,
          0.55,
        );
      }
      this.treatPhase = t < this.treatSwatUntil ? 'impatient' : 'approach';
    } else {
      this.treatNearTime = Math.max(0, this.treatNearTime - dt * 1.4);
      this.treatPhase = t < this.treatSwatUntil ? 'impatient' : 'tracking';
    }

    // 3) Smooth phase-accumulated oscillators (AGENTS.md: strictly incremental phase accumulation!)
    if (this.treatPhase === 'afterglow') {
      this.treatLickPhase = (this.treatLickPhase + dt * 7.8) % (Math.PI * 200);
    } else if (this.treatPhase !== 'licking') {
      this.treatPawBouncePhase = (this.treatPawBouncePhase + dt * (this.treatPhase === 'approach' ? 9.5 : 6.4)) % (Math.PI * 2);
      this.treatSniffPhase = (this.treatSniffPhase + dt * 13.0) % (Math.PI * 2);
    }

    // 4) Smooth spring-like envelopes for visual continuity
    const isLicking = this.treatPhase === 'licking';
    const isAfterglow = this.treatPhase === 'afterglow';
    const isImpatient = this.treatPhase === 'impatient';
    this.treatLickAmt += ((isLicking ? 1 : 0) - this.treatLickAmt) * approach(isLicking ? 18 : 12, dt);
    this.treatHugAmt += ((isLicking ? 1 : 0) - this.treatHugAmt) * approach(isLicking ? 14 : 10, dt);
    this.treatBlissAmt += ((isLicking || isAfterglow ? 1 : 0) - this.treatBlissAmt) * approach(12, dt);
    this.treatImpatientAmt += ((isImpatient ? 1 : 0) - this.treatImpatientAmt) * approach(16, dt);
    const wantPop = isAfterglow ? 0 : 1;
    this.treatPopScale += (wantPop - this.treatPopScale) * approach(wantPop ? 18 : 14, dt);

    // Move live 3D treat tip smoothly toward goal (with a gentle nudge back during swat!)
    this.treatPos.lerp(this.treatGoalPos, approach(isLicking ? 24 : 20, dt));
    if (isImpatient) {
      const swatWave = Math.sin(clamp((this.treatSwatUntil - t) / 0.95, 0, 1) * Math.PI);
      this.treatPos.x += this.treatSwatSide * swatWave * 0.04;
    }

    // Update live 3D orientation & tube roll-up geometry
    const sideSign = this.treatPos.x < this.treatMouthWorld.x - 0.14 ? -1 : 1;
    this.treatDirVec.set(sideSign * 0.80, -0.50, 0.32).normalize();
    // Compute clean left/right plush paw hug anchors flanking opposite sides of the Churu tube (zero clipping!)
    const perpX = -this.treatDirVec.y * sideSign;
    const perpY = this.treatDirVec.x * sideSign;
    const lickPulse = Math.sin(this.treatLickPhase) * 0.014;
    const nearAlong = 0.24;
    const farAlong = 0.36;
    if (sideSign > 0) {
      // Tube angles down-right: left paw clasps snugly onto underside/left of upper shaft, right paw hugs upper-right flank!
      this.treatGripL.set(
        this.treatPos.x + this.treatDirVec.x * nearAlong - perpX * 0.105 - 0.015,
        this.treatPos.y + this.treatDirVec.y * nearAlong - perpY * 0.105 + 0.02 + lickPulse,
        this.treatPos.z + this.treatDirVec.z * nearAlong + 0.075,
      );
      this.treatGripR.set(
        this.treatPos.x + this.treatDirVec.x * farAlong + perpX * 0.135 + 0.02,
        this.treatPos.y + this.treatDirVec.y * farAlong + perpY * 0.135 - lickPulse,
        this.treatPos.z + this.treatDirVec.z * farAlong + 0.075,
      );
    } else {
      // Tube angles down-left: mirrored symmetry
      this.treatGripL.set(
        this.treatPos.x + this.treatDirVec.x * farAlong - perpX * 0.135 - 0.02,
        this.treatPos.y + this.treatDirVec.y * farAlong - perpY * 0.135 + lickPulse,
        this.treatPos.z + this.treatDirVec.z * farAlong + 0.075,
      );
      this.treatGripR.set(
        this.treatPos.x + this.treatDirVec.x * nearAlong + perpX * 0.105 + 0.015,
        this.treatPos.y + this.treatDirVec.y * nearAlong + perpY * 0.105 + 0.02 - lickPulse,
        this.treatPos.z + this.treatDirVec.z * nearAlong + 0.075,
      );
    }

    if (prevPhase !== this.treatPhase || isLicking) {
      this.emitTreatStatus(prevPhase !== this.treatPhase);
    }
  }

  private syncTreatPropTransform(): void {
    if (this.treatPopScale <= 0.008) {
      this.treatGroup.visible = false;
      return;
    }
    this.treatGroup.visible = true;
    this.treatGroup.position.copy(this.treatPos);
    this.treatQuat.setFromUnitVectors(this.treatXAxis, this.treatDirVec);
    this.treatGroup.quaternion.copy(this.treatQuat);
    this.treatGroup.scale.setScalar(this.treatPopScale);

    // Visually squeeze/roll the Churu packet shorter from the back as treatAmount goes 1 -> 0!
    const rem = clamp(this.treatAmount, 0.12, 1.0);
    const bodyLen = 0.24 + rem * 0.52;
    this.treatBodyMesh.scale.set(bodyLen, 1.0, 1.0);
    this.treatRolledMesh.position.x = 0.076 + bodyLen + 0.014;
    const rollThick = 1.0 + (1 - rem) * 0.62;
    this.treatRolledMesh.scale.set(rollThick, 1.0, rollThick);
    this.treatTailCharmGroup.position.x = 0.076 + bodyLen + 0.026;
    this.treatFishDorsal.position.x = 0.076 + bodyLen * 0.52;

    // Plump creamy puree blob swells while squeezing & compresses subtly with each tongue lick!
    const isLicking = this.treatPhase === 'licking';
    const lickBite = isLicking ? 0.5 + 0.5 * Math.sin(this.treatLickPhase) : 0;
    const pureeS = this.treatAmount > 0.01
      ? (isLicking ? 1.08 + 0.24 * (1 - lickBite) : this.treatSqueezing ? 1.18 : 0.82)
      : 0.01;
    this.treatPureeMesh.scale.setScalar(pureeS);
    this.treatPureeMesh.visible = this.treatAmount > 0.01;
  }

  // ---- Internal helpers ----

  private wakeRendering(): void {
    if (this.disposed || this.displaySleeping || !this.running) return;
    // Wake immediately from true 0-FPS deep-sleep hibernation on any keystroke, mouse move, or interaction
    if (this.deepSleepFrozen) {
      this.deepSleepFrozen = false;
      this.deepSleepSinceMs = 0;
      this.isIdlePacing = false;
      if (this.rafId === null && this.idleTimer === null) {
        this.lastFrameMs = performance.now();
        this.nextActiveFrameMs = 0;
        this.directRafMs = null;
        this.rafId = requestAnimationFrame(this.renderFrame);
      }
      return;
    }
    // Only interrupt idle/sleep timers so active 60 FPS / 30 FPS pacing is never defeated by high-Hz mouse storms!
    if (this.idleTimer === null || !this.isIdlePacing) return;
    // While handover assets/stage are still preparing, ignore unrelated mouse wake storms so
    // CPU/GPU stay focused on preparation; `onReady` wakes immediately once `player.isReady` is true.
    if (this.film !== null && !this.film.visible && !this.film.player.isReady) return;
    window.clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.isIdlePacing = false;
    this.rafId = requestAnimationFrame(this.renderFrame);
  }

  private wake(mode: 'gentle' | 'abrupt' = 'gentle'): void {
    const t = this.elapsed;
    const wasAsleep = this.asleep;
    const wasKnitting = this.knittingActive;
    const recentlyWoken = wasAsleep || this.sleepAmt >= 0.45 || t - this.wakeAt < 1.2;
    this.lastInput = t;
    this.scruffDemoUntil = -100;
    this.yawnDoneThisIdle = false;
    this.dozeDoneThisIdle = false;
    this.knittingFinishedThisIdle = false;
    this.wakeRendering();
    if (wasKnitting) {
      this.stopKnittingInternal(mode === 'abrupt');
    }
    if (wasAsleep) {
      this.asleep = false;
      this.wakeAt = t;
      this.sSquash.kick(-1.1);
    }
    if (mode === 'abrupt' && recentlyWoken && !this.privacyMode && !this.petting && !this.isCross) {
      // Grumpy wake-up ("起床气"): ~3.2s airplane ears + 3-beat tail desk-thump when rudely jolted from sleep!
      this.isCross = true;
      this.crossSince = t;
      this.crossHuffDir = this.cursorNdc.x >= 0 ? -1 : 1;
      this.thumpPhase = 0;
      this.curiousUntil = -100;
      this.idleAct = null;
      this.annoy = Math.max(this.annoy, 0.44);
      this.lastPoke = t - 1.2;
      this.wakeAt = -100;
    }
  }

  private isMousing(): boolean {
    return (
      !this.privacyMode &&
      !this.asleep &&
      (this.leftMouseDown ||
        this.rightMouseDown ||
        (this.desk.pad.enabled && this.desk.pad.points.length > 0) ||
        this.elapsed - this.lastMouse < 1.35)
    );
  }

  private pokeAnnoy(amount: number): void {
    if (this.isCross || this.elapsed < this.crossCooldownUntil) return;
    this.annoy = Math.min(1, this.annoy + amount);
    this.lastPoke = this.elapsed;
  }

  private triggerTailKey(keyId: string, bubbleLabel: string, impulseScale = 1): void {
    this.tailTap.keyId = keyId;
    this.tailTap.from = this.tailTap.reach;
    this.tailTap.t0 = this.elapsed;
    this.tailTap.dur = 0.135;
    this.tailTap.down = true;
    this.tailTap.landAt = this.elapsed;
    this.desk.setKeyDown(keyId, true);
    this.sSquash.kick(0.24 * impulseScale);
    this.activeCustomAdapter?.onKeyDown?.(this.desk.keyTopWorld(keyId, this.tmpV2), 1, true);
    if (this.showKeyBubbles) {
      this.spawnKeyPopup(keyId, bubbleLabel, 1);
    }
    window.setTimeout(() => {
      if (!this.tailTap.down) this.desk.setKeyDown(keyId, false);
    }, 170);
  }

  private spawnKeyPopup(keyId: string, label: string, side: -1 | 1): void {
    if (this.peekAmt > 0.35 || this.desk.isGamepadActive()) return;
    const clean = label.length > 6 ? label.slice(0, 6) : label;
    const { tex, aspect } = getPopupTexture(clean);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    const baseH = 0.25;
    const baseW = baseH * aspect;
    sprite.scale.set(baseW, baseH, 1);
    sprite.renderOrder = 40;
    const kp = this.desk.keyTopWorld(keyId, this.tmpV2);
    sprite.position.set(kp.x, kp.y + 0.14, kp.z);
    this.scene.add(sprite);
    this.popups.push({
      keyId,
      sprite,
      baseW,
      baseH,
      t0: this.elapsed,
      upAt: null,
      side,
    });
    if (this.popups.length > 5) {
      const old = this.popups.shift()!;
      this.scene.remove(old.sprite);
      old.sprite.material.dispose();
    }
  }

  private spawnFx(
    kind: 'bang' | 'dust' | 'z' | 'heart' | 'sparkle' | 'sneeze' | 'clash' | 'sweat' | 'think',
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    size: number,
    dur: number,
  ): void {
    const mat = new THREE.SpriteMaterial({
      map: getFxTexture(kind),
      transparent: true,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.copy(pos);
    sprite.scale.set(size, size, 1);
    sprite.renderOrder = 44;
    this.scene.add(sprite);
    this.fxList.push({ sprite, kind, vel, t0: this.elapsed, dur, size, baseX: pos.x });
  }

  private spawnSlamFx(): void {
    this.lastSlam = this.elapsed;
    this.sDeskHop.kick(0.70);
    this.sSquash.kick(0.32);
    const impact = this.tailCurve.points[this.tailCurve.points.length - 1];
    this.spawnFx('bang', new THREE.Vector3(impact.x, impact.y + 0.08, impact.z + 0.04), new THREE.Vector3(0, 0.08, 0), 0.34, 0.22);
    for (const side of [-1, 1] as const) {
      this.spawnFx(
        'dust',
        new THREE.Vector3(impact.x + side * 0.07, impact.y + 0.05, impact.z + 0.06),
        new THREE.Vector3(side * 0.45, 0.36, 0.16),
        0.13,
        0.38,
      );
    }
  }

  /**
   * Solves the exact world-space X coordinate that projects to `targetNdcX` (-1 = left canvas
   * border, +1 = right canvas border) at any given `(worldY, worldZ)` under the live perspective
   * camera (accounts automatically for FOV, aspect, 24.5° elevation, renderScale, 65%/108% & orbit).
   */
  private frustumEdgeX(targetNdcX: number, worldY: number, worldZ: number): number {
    this.tmpMat4.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const e = this.tmpMat4.elements;
    const denom = e[0] - targetNdcX * e[3];
    if (Math.abs(denom) < 1e-6) return this.camAnchor.x;
    const num =
      (targetNdcX * e[7] - e[4]) * worldY +
      (targetNdcX * e[11] - e[8]) * worldZ +
      (targetNdcX * e[15] - e[12]);
    return num / denom;
  }

  private update(dt: number): void {
    this.elapsed += dt;
    const t = this.elapsed;

    // 1) Camera smooth 360° turntable framing (gently faces straight front during Edge-Peek so paws stay flush!)
    const az = (this.sOrbitAz.step(this.orbitAzimuthTarget, dt) * Math.PI) / 180;
    const el = (this.sOrbitEl.step(this.orbitElevTarget, dt) * Math.PI) / 180;
    const effAz = az * (1 - clamp(this.peekAmt, 0, 1));
    const layoutId = this.desk.getLayoutId();
    const tabletPad = this.desk.isTabletActive() ? 1 : 0;
    const padVisible = this.desk.pad.enabled && !this.desk.isTabletActive() && !this.desk.isGamepadActive();
    const camKey = `${padVisible ? 1 : 0}|${effAz.toFixed(4)}|${el.toFixed(4)}|${layoutId}|${tabletPad}|${this.camera.aspect.toFixed(4)}|${this.renderScale.toFixed(3)}`;
    if (camKey !== this.lastCamKey) {
      this.lastCamKey = camKey;
      const baseDist = layoutId === '108' ? 9.7 : layoutId === '98' ? 8.95 : 8.1;
      const reqHalfW = (layoutId === '108' ? 1.98 : layoutId === '98' ? 1.79 : 1.56) + tabletPad * 0.12;
      const tanHalfFov = Math.tan((this.camera.fov * Math.PI) / 360);
      const aspectFitDist = reqHalfW / (tanHalfFov * Math.max(0.55, this.camera.aspect));
      const dist = Math.max(baseDist, aspectFitDist) / Math.max(0.25, this.renderScale);
      this.camera.position.set(
        this.camAnchor.x + Math.sin(effAz) * Math.cos(el) * dist,
        this.camAnchor.y + Math.sin(el) * dist,
        this.camAnchor.z + Math.cos(effAz) * Math.cos(el) * dist,
      );
      this.camera.lookAt(this.camAnchor);
      // Extend the image on the left for the Magic Trackpad without moving the viewpoint.
      // Preserve desktopStage's extended right-hand frustum whenever a handover stage is open.
      if (!this.stageViewActive) {
        if (padVisible) {
          const aspect = this.camera.aspect;
          const margin = 0.20 / reqHalfW;
          this.camera.setViewOffset(
            aspect,
            1,
            -aspect * margin,
            -margin / 2,
            aspect * (1 + margin),
            1 + margin,
          );
        } else if (this.camera.view?.enabled) {
          this.camera.clearViewOffset();
        }
      }
    }

    // 1.5) "老吴换班" right-to-left 3D cast handover film playback
    if (this.film) {
      const film = this.film;
      const previousFilmTime = film.player.currentTime;
      const state = film.player.poll((this.gameActive && this.fpsCap !== 60) || this.fpsCap === 30 ? 30 : 50);
      const filmTime = film.player.currentTime;
      if (this.handoverInterrupted()) {
        this.cancelHandover();
      } else if (state === 'failed' || !this.matchesCastView()) {
        this.finishCastHandover(false);
      } else if (state === 'ended') {
        // The recorded call has its own release envelope, which continues
        // briefly as the live cat resumes responding to the keyboard.
        this.finishCastHandover(true);
      } else if (state === 'playing') {
        if (!film.visible) {
          this.resetSeatedRestPose();
          film.visible = true;
          this.setSeatedCatVisible(false);
          film.player.mesh.visible = true;
        }
        this.desk.update(dt, this.leftMouseDown, this.rightMouseDown, this.sDeskHop.step(0, dt), 0, false);
        this.catShadow.visible = false;
        this.updateTransientFx(dt, t);
        catAudio.setPurrIntensity(0);
        // A contact frame must already have reached the renderer before the call starts.
        if (!film.yowled && previousFilmTime >= castContact && filmTime >= siameseYowl.cueSeconds) {
          film.yowled = true;
          catAudio.playHandoverSquabble('cat', 'cat', 'short');
        }
        return;
      }
    }

    // 2) Emotional state machine (including doze, yawn, stretch, groom, knead + scruff, boop, chin scratch, tail poke!)
    this.strokes = this.strokes.filter((s) => t - s < 1.0);
    const cps = this.strokes.length;
    this.excite += (Math.min(1, cps / 7.5) - this.excite) * approach(7.5, dt);

    // Keep Edge-Peek docked during password privacy mode so the cat simply closes its eyes in place instead of jumping out to cover them.
    const isNaiwa = this.currentSkin?.id === 'naiwa';
    const previewWanted = this.peekPreviewEdge !== 'none';
    const scruffWanted = !isNaiwa && !this.privacyMode && !previewWanted && (this.isDragging || t < this.scruffDemoUntil);
    const peekWanted = previewWanted || (this.peekEdge !== 'none' && !scruffWanted);
    const peekGoal = previewWanted ? 0.90 : peekWanted ? 1.0 : 0.0;
    this.peekAmt = clamp(this.sPeek.step(peekGoal, dt), 0, 1.06);
    const peek = clamp(this.peekAmt, 0, 1);
    const peekHoverWanted =
      (peekWanted && !this.privacyMode && (this.peekHoveredNow || this.petting || t < this.chinUntil)) || previewWanted
        ? 1
        : 0;
    this.peekHover = clamp(this.sPeekHover.step(peekHoverWanted, dt), 0, 1);
    if (!this.isDragging && this.scruffDemoUntil > 0 && t >= this.scruffDemoUntil) {
      this.scruffDemoUntil = -100;
      if (!isNaiwa && this.scruffAmt > 0.25) {
        this.onScruffLand();
      }
    }
    this.scruffAmt = isNaiwa ? 0 : clamp(this.sScruff.step(scruffWanted ? 1 : 0, dt), 0, 1.12);
    const scruff = clamp(this.scruffAmt, 0, 1);
    const targetScruffSwing = scruffWanted
      ? clamp(-this.scruffDragVelX * 1.05 + Math.sin(t * 3.9) * (t < this.scruffDemoUntil ? 1.05 : 0.44), -2.0, 2.0)
      : 0;
    this.scruffSwing = isNaiwa ? 0 : clamp(this.sScruffSwing.step(targetScruffSwing, dt), -2.2, 2.2);
    this.scruffDragVelX *= Math.exp(-5.5 * dt);

    // Scruff-shake dizzy state (spinning spiral eyes + drunken sway + orbiting golden stars + recovery head-shake!)
    const dizzyActive = !isNaiwa && !this.privacyMode && t < this.dizzyUntil;
    this.dizzyAmt += ((dizzyActive ? 1 : 0) - this.dizzyAmt) * approach(dizzyActive ? 14 : 5.5, dt);
    if (this.dizzyAmt < 0.004 && !dizzyActive) this.dizzyAmt = 0;
    const dizzy = clamp(this.dizzyAmt, 0, 1);
    if (dizzy > 0.004) {
      this.dizzyPhase = (this.dizzyPhase + dt * (7.2 + dizzy * 3.6 + Math.abs(this.scruffSwing) * 2.1)) % (Math.PI * 2);
      this.dizzyWobblePhase = (this.dizzyWobblePhase + dt * 4.4) % (Math.PI * 2);
      this.dizzyStarPhase = (this.dizzyStarPhase + dt * 3.4) % (Math.PI * 2);
    }

    // Nose Boop cross-eyed recoil + tiny sneeze burst
    const boopActive = !isNaiwa && !this.privacyMode && !scruffWanted && t < this.boopUntil;
    const boopElapsed = boopActive ? t - this.boopStartAt : -1;
    this.boopAmt += ((boopActive ? 1 : 0) - this.boopAmt) * approach(boopActive ? 18 : 8, dt);
    if (this.boopAmt < 0.004 && !boopActive) this.boopAmt = 0;
    this.boopCrossEye =
      boopActive && boopElapsed >= 0 && boopElapsed < 1.62
        ? Math.sin(Math.min(1, boopElapsed / 0.08) * (Math.PI * 0.5)) * (1 - Math.max(0, (boopElapsed - 1.18) / 0.44))
        : 0;
    if (boopActive && boopElapsed >= 0.42 && !this.boopSneezeFired) {
      this.boopSneezeFired = true;
      this.sSquash.kick(0.85);
      this.sPitch.kick(1.2);
      this.headMount.updateMatrixWorld(false);
      for (const s of [-1, 0, 1] as const) {
        const spPos = this.tmpFxPos.set(s * 0.08, -0.05, 0.56).applyMatrix4(this.headMount.matrixWorld).clone();
        this.spawnFx(
          'sneeze',
          spPos,
          new THREE.Vector3(s * 0.45, -0.10 + Math.random() * 0.12, 0.42),
          0.16 - Math.abs(s) * 0.03,
          0.38,
        );
      }
    }
    this.boopShake =
      boopActive && boopElapsed >= 0.42 && boopElapsed < 0.84
        ? Math.sin((boopElapsed - 0.42) * 44) * 0.20 * (1 - (boopElapsed - 0.42) / 0.42)
        : 0;

    // Chin scratch bliss + rising warm hearts
    const chinActive = !isNaiwa && !this.privacyMode && !this.isCross && !scruffWanted && !boopActive && t < this.chinUntil;
    this.chinAmt += ((chinActive ? 1 : 0) - this.chinAmt) * approach(10, dt);
    if (this.chinAmt < 0.004 && !chinActive) this.chinAmt = 0;
    if (chinActive && this.chinAmt > 0.42 && t >= this.nextHeartAt) {
      this.nextHeartAt = t + 0.44 + Math.random() * 0.24;
      this.headMount.updateMatrixWorld(false);
      const side = Math.random() < 0.5 ? -1 : 1;
      const hPos = this.tmpFxPos
        .set(side * (0.42 + Math.random() * 0.14), 0.06 + Math.random() * 0.12, 0.26)
        .applyMatrix4(this.headMount.matrixWorld)
        .clone();
      this.spawnFx('heart', hPos, new THREE.Vector3(side * 0.08, 0.44, 0.02), 0.22, 1.45);
    }

    // Tail poke recoil + suspicious side glance + synced "老吴~" angry yowl mouth envelope
    this.tailRecoil = clamp(this.sTailRecoil.step(0, dt), 0, 1.2);
    const tailGlanceNow = !this.privacyMode && !this.isCross && !scruffWanted && t < this.tailGlanceUntil;
    this.tailGlanceAmt += ((tailGlanceNow ? 1 : 0) - this.tailGlanceAmt) * approach(12, dt);
    if (this.tailGlanceAmt < 0.004 && !tailGlanceNow) this.tailGlanceAmt = 0;
    const tailYowlSample =
      !this.privacyMode && !scruffWanted && !boopActive && !dizzyActive
        ? sampleTailYowlMouth(t - this.tailYowlStartAt)
        : { open: 0, width: 1 };
    this.tailYowlAmt += (tailYowlSample.open - this.tailYowlAmt) * approach(38, dt);
    if (this.tailYowlAmt < 0.004 && tailYowlSample.open <= 0) this.tailYowlAmt = 0;
    this.tailYowlWidth += (tailYowlSample.width - this.tailYowlWidth) * approach(28, dt);

    // Interactive "喂猫条" (Churu squeeze-tube treat) state machine
    this.updateTreatState3D(dt, t);

    const knitAfterSec = 10;
    const sleepAfterSec = this.embedded ? 20 : 28;
    const idleSec = t - this.lastInput;
    const blockingSleep =
      this.agentThinking ||
      scruffWanted ||
      dizzyActive ||
      peekWanted ||
      boopActive ||
      chinActive ||
      this.treatActive ||
      this.petting ||
      (this.desk.pad.enabled && this.desk.pad.points.length > 0) ||
      (this.idleAct !== null && ['doze', 'yawn', 'stretch', 'groom', 'knead'].includes(this.idleAct.kind));
    const blockingKnit =
      blockingSleep ||
      this.privacyMode ||
      !this.canActiveBreedKnit() ||
      Boolean(this.activeCustomAdapter?.isActionBlockingKnit?.()) ||
      Boolean(this.externalRenderHook);

    if (this.knittingActive && blockingKnit) {
      this.stopKnittingInternal(false);
    }

    if (!this.asleep && !this.knittingActive && !this.privacyMode && !blockingSleep) {
      const unfinished = !this.knittingPersisted.santaHatUnlocked;
      const canKnit =
        this.knittingPersisted.enabled &&
        (unfinished || !this.knittingFinishedThisIdle) &&
        !blockingKnit;
      // Unfinished Santa Hat: start knitting after 10s of idle and NEVER fall asleep until done!
      if (unfinished && canKnit && idleSec > knitAfterSec) {
        this.beginKnittingSession();
      } else if (idleSec > sleepAfterSec) {
        // Post-unlock (or non-knitting breeds): occasionally knit for fun (35%), otherwise fall asleep
        if (canKnit && Math.random() < 0.35) {
          this.beginKnittingSession();
        } else {
          this.asleep = true;
          this.isCross = false;
          this.idleAct = null;
          this.nextZ = t + 0.9;
        }
      }
    }

    if (this.knittingActive) {
      // Strictly incremental phase accumulation (AGENTS.md: never `Math.sin(elapsed * dynamicFreq)`)
      this.knitPhase = (this.knitPhase + dt * 3.15) % (Math.PI * 2);
      if (t >= this.knitNextGlanceAt) {
        this.knitGlanceUntil = t + 1.65;
        this.knitNextGlanceAt = t + 11.5 + Math.random() * 6.0;
      }
      if (!this.displaySleeping && this.knitAmt > 0.45) {
        this.knittingSessionSec += dt;
        const wasUnlocked = this.knittingPersisted.santaHatUnlocked;
        this.knittingPersisted.totalSeconds = Math.min(
          KNITTING_TARGET_SECONDS * 99,
          this.knittingPersisted.totalSeconds + dt * this.knittingTimeScale,
        );
        if (!wasUnlocked && this.knittingPersisted.totalSeconds >= KNITTING_TARGET_SECONDS) {
          this.triggerSantaHatUnlockCelebration();
        } else if (
          this.knittingPersisted.santaHatUnlocked &&
          this.knittingTimeScale === 1 &&
          this.knittingSessionSec >= this.knittingMaxSessionSec
        ) {
          // Post-unlock fun knitting caps at 18 min -> seamlessly hands off to 0-FPS deep sleep!
          this.knittingFinishedThisIdle = true;
          this.stopKnittingInternal(false);
          this.asleep = true;
          this.nextZ = t + 0.9;
        } else {
          this.emitKnittingSnapshot('progress', false);
        }
      }
    }

    const wantKnit = this.knittingActive && !blockingKnit ? 1 : 0;
    this.knitAmt += (wantKnit - this.knitAmt) * approach(wantKnit ? 5.2 : 14.0, dt);
    if (this.knitAmt < 0.002 && !wantKnit) this.knitAmt = 0;

    const wantKnitGlance = this.knittingActive && t < this.knitGlanceUntil ? 1 : 0;
    this.knitGlanceAmt += (wantKnitGlance - this.knitGlanceAmt) * approach(wantKnitGlance ? 6.5 : 4.5, dt);
    if (this.knitGlanceAmt < 0.002 && !wantKnitGlance) this.knitGlanceAmt = 0;

    const wantSleep =
      this.asleep && !this.knittingActive && !this.agentThinking && !this.privacyMode && !scruffWanted && !dizzyActive
        ? 1
        : 0;
    this.sleepAmt += (wantSleep - this.sleepAmt) * approach(wantSleep ? 1.5 : 6.5, dt);
    if (this.sleepAmt < 0.002 && !wantSleep) this.sleepAmt = 0;

    this.privacyClose += ((this.privacyMode ? 1 : 0) - this.privacyClose) * approach(14, dt);

    if (this.petting && t > this.petUntil) {
      this.petting = false;
      if (this.hadHeartyPet) {
        this.petEndedAt = t;
      }
    }
    const petActive = !isNaiwa && this.petting && !this.privacyMode && !this.isCross && !scruffWanted && !boopActive && !dizzyActive;

    // Curious trigger from swift cursor sweep
    this.pointerSamples = this.pointerSamples.filter((s) => t - s.t <= 0.22);
    const pointerSpeed = this.pointerSamples.reduce((a, s) => a + s.dist, 0) / 0.22;
    const canCurious =
      !this.asleep && !this.privacyMode && !this.isCross && !scruffWanted && !boopActive && !dizzyActive && !chinActive && t - this.lastKey > 0.9;
    if (canCurious && this.pointerSamples.length >= 4 && pointerSpeed > 0.92) {
      this.curiousUntil = Math.max(this.curiousUntil, t + 2.2);
    }
    const curiousNow =
      !this.asleep &&
      !this.privacyMode &&
      !this.isCross &&
      !scruffWanted &&
      !boopActive &&
      !dizzyActive &&
      (t < this.curiousUntil || (this.treatActive && (this.treatPhase === 'tracking' || this.treatPhase === 'approach')));
    const curious = clamp(this.sCurious.step(curiousNow ? 1 : 0, dt), 0, 1);

    // Grumpy annoyance state
    if (!isNaiwa && !this.privacyMode && !this.asleep && !scruffWanted) {
      if (this.isCross) {
        // Always cool down even while the user keeps typing so the cat never stays stuck angry (#188).
        this.annoy = Math.max(0, this.annoy - 0.18 * dt);
        const crossAge = t - this.crossSince;
        if (crossAge >= 4.5 || (crossAge > 3.2 && this.annoy < 0.26)) {
          this.isCross = false;
          this.annoy = 0;
          this.crossCooldownUntil = t + 8.0;
        }
      } else if (t < this.crossCooldownUntil) {
        this.annoy = 0;
      } else {
        if (cps > 8.5) {
          this.pokeAnnoy((cps - 8.5) * 0.055 * dt);
        }
        if (t - this.lastPoke > 2.2) {
          this.annoy = Math.max(0, this.annoy - 0.15 * dt);
        }
        if (this.annoy >= 0.62) {
          this.isCross = true;
          this.crossSince = t;
          this.crossHuffDir = this.cursorNdc.x >= 0 ? -1 : 1;
          this.thumpPhase = 0;
          this.curiousUntil = -100;
          this.idleAct = null;
        }
      }
    } else {
      this.isCross = false;
      this.annoy = Math.max(0, this.annoy - 0.35 * dt);
    }
    const cross = clamp(this.sCross.step(this.isCross ? 1 : 0, dt), 0, 1);

    // Calm idle fidgets & feline life vignettes (doze, yawn, stretch, groom, knead!)
    if (isNaiwa || this.agentThinking) this.idleAct = null;
    if (this.idleAct && t > this.idleAct.t0 + this.idleAct.dur) this.idleAct = null;
    if (
      !isNaiwa &&
      !this.agentThinking &&
      !this.idleAct &&
      !this.asleep &&
      !this.knittingActive &&
      !this.privacyMode &&
      !scruffWanted &&
      !peekWanted &&
      !boopActive &&
      !dizzyActive &&
      !chinActive &&
      !petActive &&
      !this.treatActive &&
      !this.isCross &&
      !curiousNow
    ) {
      const hour = new Date().getHours();
      const isLateNight = hour >= 23 || hour < 5;
      const dozeStartSec = this.embedded ? 13.5 : isLateNight ? 16.0 : 20.5;
      const yawnStartSec = this.embedded ? 10.0 : isLateNight ? 11.5 : 14.5;

      if (this.hadHeartyPet && t - this.petEndedAt > 1.2 && t - this.petEndedAt < 6.0) {
        this.hadHeartyPet = false;
        this.kneadPhase = 0;
        this.idleAct = { kind: 'knead', t0: t, dur: 3.8, side: 1 };
        this.nextIdleAct = t + 5.6;
      } else if (!this.dozeDoneThisIdle && idleSec > dozeStartSec && idleSec < sleepAfterSec - 1.5) {
        this.dozeDoneThisIdle = true;
        this.dozeJoltFired = false;
        this.idleAct = { kind: 'doze', t0: t, dur: 3.5, side: Math.random() < 0.5 ? -1 : 1 };
        this.nextIdleAct = t + 4.8;
      } else if (!this.yawnDoneThisIdle && idleSec > yawnStartSec && idleSec < dozeStartSec) {
        this.yawnDoneThisIdle = true;
        this.idleAct = { kind: 'yawn', t0: t, dur: 2.5, side: Math.random() < 0.5 ? -1 : 1 };
        this.nextIdleAct = t + 4.2;
      } else if (t >= this.nextIdleAct && idleSec > 2.6) {
        const pool: IdleAct3D['kind'][] =
          idleSec > 7.5
            ? ['tilt', 'ear', 'slowBlink', 'look', 'tail', 'groom', 'groom', 'stretch', 'knead', 'yawn']
            : ['tilt', 'tilt', 'ear', 'slowBlink', 'look', 'tail'];
        const kind = pool[Math.floor(Math.random() * pool.length)];
        const durMap: Record<IdleAct3D['kind'], number> = {
          tilt: 1.9,
          ear: 0.46,
          slowBlink: 1.45,
          look: 2.1,
          tail: 1.1,
          doze: 3.5,
          yawn: 2.5,
          stretch: 2.7,
          groom: 3.4,
          knead: 3.8,
        };
        this.dozeJoltFired = false;
        this.groomSparkleFired = false;
        this.kneadPhase = 0;
        this.idleAct = { kind, t0: t, dur: durMap[kind], side: Math.random() < 0.5 ? -1 : 1 };
        this.nextIdleAct = t + durMap[kind] + 3.2 + Math.random() * 4.2;
      }
    }
    const act = this.idleAct;
    const actU = act ? clamp((t - act.t0) / act.dur, 0, 1) : 0;
    const actEnv = act ? smoothstep(0, 0.25, actU) * (1 - smoothstep(0.7, 1, actU)) : 0;

    // Vignette continuous envelopes
    let targetDozeLid = 0;
    let targetDozeNod = 0;
    let targetYawn = 0;
    let targetStretch = 0;
    let targetGroom = 0;
    let targetGroomLick = 0;
    let targetEarPressL = 0;
    let targetEarPressR = 0;
    let targetKnead = 0;
    let groomPitch = 0;
    let groomRoll = 0;
    let dozeRoll = 0;

    if (act && act.kind === 'doze') {
      if (actU < 0.54) {
        const p = actU / 0.54;
        const dipWave = p < 0.42 ? Math.sin((p / 0.42) * Math.PI) * 0.45 : smoothstep(0.38, 1.0, p);
        targetDozeLid = Math.min(0.86, 0.25 + dipWave * 0.65);
        targetDozeNod = dipWave;
        dozeRoll = act.side * 0.14 * dipWave;
      } else {
        if (!this.dozeJoltFired) {
          this.dozeJoltFired = true;
          this.sSquash.kick(-0.62);
          this.sPitch.kick(-1.55);
          this.sEars.kick(2.4);
        }
        const post = (actU - 0.54) / 0.46;
        targetDozeLid = post > 0.72 ? Math.sin(((post - 0.72) / 0.28) * Math.PI) * 0.75 : 0;
        targetDozeNod = -0.18 * (1 - smoothstep(0, 0.35, post));
        dozeRoll = -act.side * 0.12 * Math.sin(Math.min(1, post / 0.55) * Math.PI);
      }
    } else if (act && act.kind === 'yawn') {
      targetYawn = smoothstep(0.06, 0.34, actU) * (1 - smoothstep(0.68, 0.94, actU));
      if (actU > 0.82 && actU < 0.96) {
        dozeRoll = Math.sin((actU - 0.82) * 58) * 0.09 * (1 - (actU - 0.82) / 0.14);
      }
    } else if (act && act.kind === 'stretch') {
      targetStretch = smoothstep(0.06, 0.28, actU) * (1 - smoothstep(0.74, 0.96, actU));
    } else if (act && act.kind === 'groom') {
      targetGroom = smoothstep(0.0, 0.14, actU) * (1 - smoothstep(0.86, 1.0, actU));
      if (actU >= 0.12 && actU < 0.44) {
        const lp = ((actU - 0.12) / 0.32) * 2;
        const beat = Math.sin((lp % 1) * Math.PI);
        targetGroomLick = beat;
        groomPitch = 0.16 * beat;
        groomRoll = act.side * 0.14;
      } else if (actU >= 0.44 && actU < 0.84) {
        const wp = ((actU - 0.44) / 0.40) * 2;
        const frac = wp % 1;
        const earContact = Math.sin(smoothstep(0.18, 0.78, frac) * Math.PI);
        if (act.side < 0) targetEarPressL = earContact;
        else targetEarPressR = earContact;
        groomRoll = act.side * (-0.12 + Math.sin(frac * Math.PI) * 0.18);
      } else if (actU >= 0.84 && !this.groomSparkleFired) {
        this.groomSparkleFired = true;
        this.headMount.updateMatrixWorld(false);
        for (const k of [0, 1]) {
          const sPos = this.tmpFxPos
            .set(act.side * (0.44 + k * 0.14), 0.16 - k * 0.16, 0.32)
            .applyMatrix4(this.headMount.matrixWorld)
            .clone();
          this.spawnFx('sparkle', sPos, new THREE.Vector3(act.side * 0.12, 0.26, 0.04), 0.22 - k * 0.04, 0.65);
        }
      }
    } else if (act && act.kind === 'knead') {
      targetKnead = smoothstep(0.0, 0.14, actU) * (1 - smoothstep(0.84, 1.0, actU));
      this.kneadPhase += dt * 4.4;
    }

    this.dozeLidClose += (targetDozeLid - this.dozeLidClose) * approach(12, dt);
    this.dozeNod += (targetDozeNod - this.dozeNod) * approach(9, dt);
    this.yawnAmt += (targetYawn - this.yawnAmt) * approach(12, dt);
    this.stretchAmt += (targetStretch - this.stretchAmt) * approach(8, dt);
    this.groomAmt += (targetGroom - this.groomAmt) * approach(12, dt);
    this.groomLickAmt += (targetGroomLick - this.groomLickAmt) * approach(18, dt);
    this.groomEarPressL += (targetEarPressL - this.groomEarPressL) * approach(16, dt);
    this.groomEarPressR += (targetEarPressR - this.groomEarPressR) * approach(16, dt);
    this.kneadAmt += (targetKnead - this.kneadAmt) * approach(9, dt);

    const anyCozySquint =
      (petActive || this.chinAmt > 0.25 || this.kneadAmt > 0.30) &&
      !this.privacyMode &&
      !this.isCross &&
      !scruffWanted &&
      !boopActive;
    this.squintAmt += ((anyCozySquint ? 1 : 0) - this.squintAmt) * approach(boopActive ? 32 : 12, dt);

    // 3) Keyboard & cordless mouse / drawing tablet update (smoothly slides away & hides in Edge Peek Mode!)
    const mousing = this.isMousing();
    const deskHopY = this.sDeskHop.step(0, dt);
    if (this.privacyClose > 0.01 || this.privacyMode) {
      this.desk.syncPrivacyLabel(this.currentSkin?.id === 'dafeiyu');
    }
    const isNaiwaStanding =
      this.currentSkin?.id === 'naiwa' && this.activeCustomAdapter?.isReady?.() !== false;
    this.desk.update(dt, this.leftMouseDown, this.rightMouseDown, deskHopY, this.privacyClose, mousing);
    const customDeskHandled =
      isNaiwaStanding && Boolean(this.activeCustomAdapter?.syncDeskTransform?.(deskHopY, peek));
    if (isNaiwaStanding && !customDeskHandled) {
      // Fallback waist-level desk placement while 5189 GLB finishes initial async load
      this.desk.deskGroup.scale.setScalar(0.55);
      this.desk.deskGroup.position.set(0, 0.56 + deskHopY - peek * 1.65, -0.04);
      this.desk.deskGroup.updateMatrixWorld(true);
    } else if (!isNaiwaStanding) {
      if (this.desk.deskGroup.scale.x !== 1) this.desk.deskGroup.scale.setScalar(1);
      if (
        this.desk.boardGroup.position.x !== 0.24 ||
        this.desk.boardGroup.position.y !== 0.015 ||
        this.desk.boardGroup.position.z !== 1.08
      ) {
        this.desk.boardGroup.position.set(0.24, 0.015, 1.08);
      }
      this.desk.deskGroup.position.set(0, deskHopY - peek * 1.65, 0);
    }
    this.desk.deskGroup.visible = peek < 0.85;
    this.catShadow.visible = !isNaiwaStanding && this.chromaKeyBg === null && peek < 0.35;

    // 4) Spine lean, hunch, squash & breathing on continuous one-piece body (+ scruff lift & pendulum!)
    const typingActive = t - this.lastKey < 0.65 || this.paws.L.down || this.paws.R.down;
    const striking =
      this.paws.L.down && (!this.paws.R.down || this.paws.L.t0 >= this.paws.R.t0)
        ? this.paws.L
        : this.paws.R.down
          ? this.paws.R
          : null;

    const peekCalm = 1 - peek;
    const syntheticTyping = this.lastKeySynthetic && t - this.lastRealKey > 0.65;
    const typingMotionAtten = (syntheticTyping ? 0.42 : 1.0) * this.getSmallStageAtten();
    const gamepadHolding =
      this.desk.isGamepadActive() && !this.asleep && !this.privacyMode && scruff < 0.12 && peek < 0.25;
    const wantMouseLean =
      mousing && !peekWanted && scruff < 0.08 && !gamepadHolding && !this.asleep && !this.privacyMode ? 1 : 0;
    const mouseLean = clamp(this.sMouseLean.step(wantMouseLean, dt), 0, 1.15) * peekCalm * (1 - scruff);

    // Continuous AI-companion "Thinking (思考中)" state (yields cleanly to user interactions, strict phase accumulation)
    const wantThink =
      this.agentThinking &&
      !this.privacyMode &&
      !this.treatActive &&
      !this.isCross &&
      !scruffWanted &&
      !dizzyActive &&
      !boopActive &&
      !chinActive &&
      !petActive &&
      peek < 0.05 &&
      !peekWanted &&
      !typingActive &&
      !gamepadHolding &&
      !this.externalRenderHook;
    this.thinkAmt += ((wantThink ? 1 : 0) - this.thinkAmt) * approach(wantThink ? 5.5 : 8.5, dt);
    if (this.thinkAmt < 0.002 && !wantThink) this.thinkAmt = 0;
    if (this.thinkAmt > 0.005) {
      this.thinkPhase = (this.thinkPhase + dt * 1.45) % (Math.PI * 2);
    }

    let targetShift = 0;
    if (scruff > 0.08) targetShift = -this.scruffSwing * 0.19 * scruff;
    else if (peekWanted) targetShift = 0;
    else if (gamepadHolding) targetShift = clamp(this.gpStickX * 0.15, -0.18, 0.18);
    else if (mousing) targetShift = -0.30;
    else if (striking && striking.keyId) {
      const kt = this.desk.keyTopWorld(striking.keyId, this.tmpV1);
      targetShift = clamp((kt.x - 0.14) * 0.15, -0.22, 0.22) * typingMotionAtten;
    } else if (this.tailTap.reach > 0.1) {
      targetShift = 0.08 * this.tailTap.reach * typingMotionAtten;
    } else if (this.kneadAmt > 0.05) {
      targetShift = Math.sin(this.kneadPhase) * 0.06 * this.kneadAmt;
    }

    const targetHunch = scruff > 0.1
      ? -0.04 * scruff
      : peekWanted
        ? 0
        : gamepadHolding
          ? 0.08 + 0.07 * this.excite
          : typingActive
            ? 0.09 + 0.08 * this.excite
            : (mousing ? 0.04 : 0) +
              curious * 0.07 +
              this.stretchAmt * 0.16 +
              this.kneadAmt * 0.06 +
              (petActive ? -0.05 : 0);
    const targetSquash =
      (this.sleepAmt * 0.20 +
        (petActive ? 0.06 : 0) +
        this.dozeNod * 0.07 -
        curious * 0.04 -
        this.yawnAmt * 0.06 -
        this.stretchAmt * 0.12 -
        scruff * 0.07) *
        peekCalm +
      (petActive ? 0.025 * peek : 0) +
      Math.sin(t * 2.0) * 0.014;

    // Suppress lateral spine-lean (e.g. mousing -0.30) during sideways ±1.28 rad Edge-Peek so it NEVER
    // rotates into an asymmetric ±29px vertical head shift that strands one paw and buries the other!
    this.bend.x = this.sShift.step(targetShift * peekCalm, dt) * peekCalm;
    this.bend.z = this.sHunch.step(targetHunch * peekCalm, dt) * peekCalm;
    this.bend.squash = this.sSquash.step(targetSquash, dt);
    this.bend.bellySwell =
      (this.sleepAmt * 0.095 - scruff * 0.16 - this.stretchAmt * 0.05) * peekCalm;

    // Lift gently within top frustum headroom & true scruff-pivoted pendulum-swing when scruffed,
    // lean subtly & scoot slightly toward mouse while mousing (keeps posture upright while cutting arm stretch!), OR dock flush when peeking!
    const scruffRotZ = clamp(scruff * this.scruffSwing * 0.21, -0.38, 0.38);
    const mouseTiltZ = 0.022 * mouseLean;
    const mouseScootX = -0.11 * mouseLean;
    const baseRotZ = clamp(scruffRotZ + mouseTiltZ, -0.38, 0.38);
    const baseRootX = this.homePos.x + Math.sin(scruffRotZ) * 1.32 + mouseScootX;
    const baseRootY = this.homePos.y + scruff * 0.08 + (1 - Math.cos(scruffRotZ)) * 0.55;
    const baseRootZ = this.homePos.z;

    const peekEdgeSign = this.peekVisualEdge === 'left' ? -1 : 1;
    const peekInwardDir = -peekEdgeSign;
    const peekHeadY = this.camAnchor.y + 0.08;
    const peekZPlane = this.homePos.z + 0.35;

    if (peek > 0.004) {
      this.camera.updateMatrixWorld(false);
      // Use true scaled head height (`HEAD_CY * catRoot.scale.y`) and exact perspective frustum edge X at `(peekHeadY, peekZPlane)`!
      const hWorld = HEAD_CY * this.catRoot.scale.y;
      const extraPop = this.peekHover * 0.12;
      const headBorderX = this.frustumEdgeX(peekEdgeSign, peekHeadY, peekZPlane);
      const goalRotZ = peekEdgeSign * 1.28;
      const wantHeadX = headBorderX + peekInwardDir * (0.34 + extraPop);

      const goalRootX = wantHeadX + Math.sin(goalRotZ) * hWorld;
      const goalRootY = peekHeadY - Math.cos(goalRotZ) * hWorld;
      this.catRoot.position.set(
        mix(baseRootX, goalRootX, peek),
        mix(baseRootY, goalRootY, peek),
        mix(baseRootZ, peekZPlane, peek),
      );
      this.catRoot.rotation.z = mix(baseRotZ, goalRotZ, peek);
      this.catRoot.updateMatrixWorld(true);
    } else {
      this.catRoot.position.set(baseRootX, baseRootY, baseRootZ);
      this.catRoot.rotation.z = baseRotZ;
    }
    const scruffSwingClamped = clamp(this.scruffSwing, -1.6, 1.6);
    const mouseTiltSin = Math.sin(mouseTiltZ) * (1 - scruff);
    this.catShadow.rotation.set(-Math.PI / 2, 0, -mouseTiltZ * (1 - scruff));
    for (const hp of this.hindPaws) {
      hp.mesh.visible = peek < 0.30;
      hp.mesh.position.set(
        hp.baseX * (1 - scruff * 0.28) + scruff * scruffSwingClamped * 0.04,
        hp.baseY - scruff * 0.10 - hp.baseX * mouseTiltSin + Math.abs(scruffSwingClamped) * scruff * 0.015,
        hp.baseZ + scruff * 0.05,
      );
      hp.mesh.rotation.x = scruff * 0.45;
      hp.mesh.rotation.z = scruff * scruffSwingClamped * 0.14 - mouseTiltZ * (1 - scruff);
    }

    // 5) Head pose & silky eye tracking (eye-centered radial vector in 'window' mode so tiny
    //    scaled cats point accurately toward faraway cursors without pinning to a 45° corner,
    //    and per-monitor screen-center basis in 'screen' mode with smooth local eye-contact blend!)
    const eyeDx = (this.lastCursorRelX - 0.49) * 2;
    const eyeDy = (0.37 - this.lastCursorRelY) * 2;
    const eyeDist = Math.hypot(eyeDx, eyeDy);
    const radialScale = eyeDist > 1e-4 ? Math.tanh(eyeDist * 1.15) / eyeDist : 0;
    const localGx = eyeDx * radialScale;
    const localGy = eyeDy * radialScale;
    let gx = localGx;
    let gy = localGy;
    if (this.eyeGazeMode === 'screen' && this.hasGlobalScreenCursor && !this.embedded) {
      if (this.screenGazeAnchor) {
        const anchored = computeAnchoredScreenGaze(
          this.lastMouseNX,
          this.lastMouseNY,
          this.screenGazeAnchor,
        );
        gx = anchored.gx;
        gy = anchored.gyUp;
      } else {
        const screenDx = clamp((this.lastMouseNX - 0.5) * 2, -1, 1);
        // 3D gaze +Y is UP, whereas lastMouseNY is Y-down (0 = top edge, 1 = bottom edge)
        const screenDyUp = clamp((0.5 - this.lastMouseNY) * 2, -1, 1);
        const screenGx = Math.tanh(screenDx * 1.15);
        // Keep upward gaze gentle so working near the top of the screen never looks like rolling eyes back
        const screenGy = Math.tanh(screenDyUp * (screenDyUp > 0 ? 0.82 : 1.05));
        const localDist = Math.hypot(this.lastCursorRelX - 0.49, this.lastCursorRelY - 0.37);
        const localBlend = this.cursorOverCat ? 1 : 1 - smoothstep(0.38, 0.82, localDist);
        gx = mix(screenGx, localGx, localBlend);
        gy = mix(screenGy, localGy, localBlend);
      }
    }
    const lookCursor = t - this.cursorActiveAt < 2.5;

    let targetYaw = 0;
    let targetPitch = -0.03;
    let targetRoll = 0;
    let targetGazeX = 0;
    let targetGazeY = 0;

    if (this.privacyMode) {
      // Gentle shy head tilt while covering eyes with paws, or calm symmetric closed-eye dip while Edge-Peeking!
      targetPitch = mix(0.09, 0.05, peek);
      targetRoll = 0.05 * peekCalm;
    } else if (this.treatActive && this.treatPhase !== 'idle') {
      const dx = this.treatPos.x - this.treatMouthWorld.x;
      const dy = this.treatPos.y - this.treatMouthWorld.y;
      const lookX = Math.tanh(dx * 1.35);
      const lookY = Math.tanh(dy * 1.45);
      if (this.treatPhase === 'licking') {
        const bob = Math.sin(this.treatLickPhase) * 0.068;
        targetYaw = clamp(lookX * 0.16, -0.22, 0.22);
        targetPitch = 0.06 + bob;
        targetRoll = Math.sin(this.treatLickPhase * 0.5) * 0.09;
        targetGazeX = clamp(lookX * 0.6, -0.6, 0.6);
        targetGazeY = -0.35;
      } else if (this.treatPhase === 'afterglow') {
        targetYaw = Math.sin(this.treatLickPhase * 0.5) * 0.11;
        targetPitch = -0.05;
        targetRoll = Math.sin(this.treatLickPhase * 0.45) * 0.12;
        targetGazeX = 0;
        targetGazeY = 0;
      } else {
        targetYaw = clamp(lookX * 0.34, -0.38, 0.38);
        targetPitch = clamp(-0.04 - lookY * 0.22, -0.28, 0.20);
        targetRoll = clamp(lookX * 0.16, -0.20, 0.20);
        targetGazeX = clamp(lookX * 1.02, -1, 1);
        targetGazeY = clamp(lookY * 0.95, -1, 1);
      }
    } else if (this.asleep) {
      targetPitch = 0.16;
      targetRoll = 0.08;
    } else if (scruff > 0.15) {
      targetPitch = -0.08;
      targetRoll = -this.scruffSwing * 0.10 * scruff;
      targetGazeX = clamp(this.scruffSwing * 0.45, -0.75, 0.75);
      targetGazeY = 0.15;
    } else if (this.chinAmt > 0.2) {
      this.rub += dt * 3.6;
      targetPitch = -0.22 * this.chinAmt;
      targetRoll = Math.sin(this.rub) * 0.11 * this.chinAmt;
    } else if (petActive) {
      this.rub += dt * 4.5;
      targetYaw = this.petX * 0.16;
      targetPitch = -0.10;
      targetRoll = Math.sin(this.rub) * 0.14;
    } else if (gamepadHolding && (this.gpInputLive || t - this.lastGamepadInput < 2.2)) {
      targetYaw = clamp(this.gpStickX * 0.16, -0.20, 0.20);
      targetPitch = 0.05 - this.gpStickY * 0.06;
      targetRoll = clamp(this.gpStickX * 0.11, -0.14, 0.14);
      targetGazeX = clamp(this.gpStickX * 0.62, -0.72, 0.72);
      targetGazeY = clamp(-0.34 + this.gpStickY * 0.22, -0.68, 0.25);
    } else if (lookCursor && (curiousNow || t - this.lastKey > 0.65)) {
      targetYaw = gx * (0.20 + curious * 0.14);
      targetPitch = -0.04 - gy * 0.14;
      targetRoll = gx * (0.05 + curious * 0.13);
      targetGazeX = gx;
      targetGazeY = gy;
    } else if (striking && striking.keyId) {
      const kt = this.desk.keyTopWorld(striking.keyId, this.tmpV1);
      const bias = clamp((kt.x - 0.12) * 0.42, -1, 1);
      targetYaw = bias * 0.18 * typingMotionAtten;
      targetPitch = 0.04;
      targetRoll = bias * 0.07 * typingMotionAtten;
      targetGazeX = bias * 0.68;
      targetGazeY = -0.52;
    }

    if (act) {
      if (act.kind === 'tilt') targetRoll += act.side * 0.19 * actEnv;
      if (act.kind === 'look') {
        targetYaw += act.side * 0.22 * actEnv;
        targetGazeX = mix(targetGazeX, act.side * 0.85, actEnv);
      }
      if (act.kind === 'doze') {
        targetPitch += this.dozeNod * 0.30;
        targetRoll += dozeRoll;
        if (actU >= 0.54) {
          const post = (actU - 0.54) / 0.46;
          targetGazeX = Math.sin(Math.min(1, post / 0.65) * Math.PI * 2) * 0.78;
          targetGazeY = 0.12;
        }
      }
      if (act.kind === 'yawn') {
        targetPitch -= this.yawnAmt * 0.22;
        targetRoll += dozeRoll;
      }
      if (act.kind === 'stretch') {
        targetPitch -= this.stretchAmt * 0.16;
      }
      if (act.kind === 'groom') {
        targetPitch += groomPitch;
        targetRoll += groomRoll;
      }
      if (act.kind === 'knead') {
        targetPitch += 0.06 * this.kneadAmt;
        targetRoll += Math.sin(this.kneadPhase) * 0.08 * this.kneadAmt;
      }
    }
    if (this.tailGlanceAmt > 0.05) {
      targetYaw = mix(targetYaw, 0.30, this.tailGlanceAmt * 0.82);
      targetGazeX = mix(targetGazeX, 0.90, this.tailGlanceAmt * 0.85);
      targetGazeY = mix(targetGazeY, -0.32, this.tailGlanceAmt * 0.6);
    }
    if (cross > 0.05) {
      targetYaw = mix(targetYaw, this.crossHuffDir * 0.20, cross * 0.65);
      targetGazeX = mix(targetGazeX, this.crossHuffDir * 0.72, cross * 0.65);
    }
    if (this.tailYowlAmt > 0.02) {
      targetPitch -= this.tailYowlAmt * 0.10;
    }
    if (this.knitAmt > 0.02) {
      const focus = this.knitAmt * (1 - this.knitGlanceAmt);
      targetPitch = mix(targetPitch, 0.155 + Math.sin(this.knitPhase) * 0.024, focus);
      targetRoll = mix(targetRoll, Math.sin(this.knitPhase * 0.5) * 0.055, focus);
      targetYaw = mix(targetYaw, Math.sin(this.knitPhase * 0.25) * 0.045, focus);
      targetGazeX = mix(targetGazeX, Math.sin(this.knitPhase * 0.5) * 0.14, focus * 0.85);
      targetGazeY = mix(targetGazeY, -0.62, focus * 0.88);
      if (this.knitGlanceAmt > 0.02) {
        const g = this.knitAmt * this.knitGlanceAmt;
        targetPitch = mix(targetPitch, -0.05, g * 0.72);
        targetRoll = mix(targetRoll, 0.06, g * 0.5);
        targetGazeY = mix(targetGazeY, 0.14, g * 0.75);
      }
    }
    if (this.thinkAmt > 0.005) {
      const ta = this.thinkAmt;
      targetRoll += (0.11 + Math.sin(this.thinkPhase) * 0.032) * ta;
      targetPitch += -0.08 * ta;
      targetYaw += (-0.10 + Math.sin(this.thinkPhase * 0.5) * 0.06) * ta;
      targetGazeX = mix(targetGazeX, -0.40 + Math.sin(this.thinkPhase * 0.5) * 0.20, ta * 0.82);
      targetGazeY = mix(targetGazeY, 0.38, ta * 0.82);
    }

    const wakeEl = t - this.wakeAt;
    const wakeShake = wakeEl >= 0 && wakeEl < 0.55 ? Math.sin(wakeEl * 36) * 0.20 * (1 - wakeEl / 0.55) : 0;

    const dizzyPost = dizzy * (1 - scruff * 0.55);
    if (dizzyPost > 0.01) {
      targetRoll += Math.sin(this.dizzyWobblePhase) * 0.20 * dizzyPost;
      targetYaw += Math.cos(this.dizzyWobblePhase * 0.5) * 0.14 * dizzyPost;
      targetPitch += (-0.04 + Math.sin(this.dizzyWobblePhase * 2) * 0.05) * dizzyPost;
    }
    const dizzyRem = this.dizzyUntil - t;
    const dizzyRecoveryShake =
      !scruffWanted && dizzy > 0.12 && dizzyRem > 0 && dizzyRem < 0.42
        ? Math.sin((1 - dizzyRem / 0.42) * Math.PI * 6) * 0.24 * (dizzyRem / 0.42)
        : 0;

    this.headRot.pitch = this.sPitch.step(targetPitch, dt);
    this.headRot.yaw = this.sYaw.step(targetYaw, dt);
    this.headRot.roll = this.sRoll.step(targetRoll, dt) + wakeShake + this.boopShake + dizzyRecoveryShake;

    // Deform one-piece body+head smoothly & sync headMount + optional collar!
    this.deformCatBody();
    this.placeHeadAndCollar(dt);
    if (this.santaHat3d) {
      const customHeadTopReady = Boolean(
        this.activeCustomAdapter &&
          this.activeCustomAdapter.isReady?.() !== false &&
          this.activeCustomAdapter.getAccessoryFit?.()?.allowedSlots.includes('headTop'),
      );
      const showSanta =
        (!isNonCatBreedId(this.currentSkin?.id) || customHeadTopReady) &&
        this.knittingPersisted.santaHatUnlocked &&
        this.knittingPersisted.wearSantaHat &&
        !this.crownVisible;
      this.santaHat3d.update({
        dt,
        visible: showSanta,
        headsetOn: this.headsetOn,
        contour: this.currentContour,
        headRoll: this.headRot.roll,
        headPitch: this.headRot.pitch,
        headYaw: this.headRot.yaw,
        squash: this.bend.squash,
        scruffSwing: scruffSwingClamped,
        renderStyle: this.renderStyle,
        customMount: customHeadTopReady,
      });
    }
    if (!this.externalRenderHook || this.privacyMode || this.treatActive) {
      this.updateNameTag3D(dt);
    }

    // Sync 3D yawn & angry "老吴~" feline mouth
    const effYowl = this.tailYowlAmt;
    const mouthOpen = Math.max(this.yawnAmt, effYowl);
    if (mouthOpen > 0.04) {
      const y = Math.min(1, mouthOpen);
      const isYowl = effYowl > this.yawnAmt;
      if (isYowl) {
        this.yawnGroup.visible = false;
        this.yowlGroup.visible = true;
        const sx = (0.48 + 0.54 * y) * this.tailYowlWidth;
        const sy = 0.16 + 0.86 * y;
        this.yowlGroup.scale.set(sx, sy, 1);
      } else {
        this.yowlGroup.visible = false;
        this.yawnGroup.visible = true;
        this.yawnGroup.scale.set(0.45 + 0.55 * y, 0.14 + 0.86 * y, 1);
      }
      const showRestMouth = this.mouthEnabled && mouthOpen < 0.09;
      this.mouthTube.mesh.visible = showRestMouth;
      this.blepMesh.visible = showRestMouth && this.currentContour.mouthShape === 'blep';
    } else {
      this.yawnGroup.visible = false;
      this.yowlGroup.visible = false;
      this.mouthTube.mesh.visible = this.mouthEnabled;
      this.blepMesh.visible = this.mouthEnabled && this.currentContour.mouthShape === 'blep';
    }
    const treatTongueLick = this.treatPhase === 'licking' ? 0.52 + 0.48 * Math.sin(this.treatLickPhase) : 0;
    const treatAfterglowLip =
      this.treatPhase === 'afterglow' ? Math.max(0, Math.sin(this.treatLickPhase)) * 0.72 : 0;
    const treatTongueEff = Math.max(treatTongueLick * this.treatLickAmt, treatAfterglowLip);
    if (this.groomLickAmt > 0.08 || treatTongueEff > 0.08) {
      this.lickTongueMesh.visible = true;
      const baseZ = this.surfaceZ(0, -0.112) + 0.032;
      if (treatTongueEff >= this.groomLickAmt) {
        const ls = 0.58 + 0.62 * Math.min(1, treatTongueEff);
        const sweepX = this.treatPhase === 'afterglow' ? Math.sin(this.treatLickPhase * 0.5) * 0.036 : 0;
        const dropY = this.treatPhase === 'licking' ? -0.106 - treatTongueLick * 0.034 : -0.106;
        const pokeZ = this.treatPhase === 'licking' ? baseZ + 0.014 + treatTongueLick * 0.022 : baseZ + 0.012;
        this.lickTongueMesh.position.set(sweepX, dropY, pokeZ);
        this.lickTongueMesh.scale.set(0.95 * ls, 1.24 * ls, 1);
      } else {
        const ls = 0.4 + 0.65 * Math.min(1, this.groomLickAmt);
        this.lickTongueMesh.position.set(0, -0.112, baseZ);
        this.lickTongueMesh.scale.set(0.88 * ls, 1.08 * ls, 1);
      }
    } else {
      this.lickTongueMesh.visible = false;
    }
    if (this.noseMesh) {
      const treatSniff =
        this.treatPhase === 'approach'
          ? Math.sin(this.treatSniffPhase) * 0.011
          : this.treatPhase === 'licking'
            ? Math.sin(this.treatLickPhase) * 0.008
            : 0;
      this.noseMesh.position.y =
        this.noseBaseY +
        this.boopCrossEye * 0.018 +
        Math.max(this.yawnAmt, this.tailYowlAmt * 0.85) * 0.014 +
        treatSniff;
    }

    // 5b) Smooth drop-on gaming headset animation + reactive KuroCat-lime/cyan RGB earcup glow!
    const hsVal = clamp(this.sHeadset.step(this.headsetOn ? 1 : 0, dt), 0, 1.18);
    if (hsVal > 0.015) {
      this.headsetGroup.visible = true;
      const settled = Math.min(1, hsVal);
      const dropOffset = (1 - settled) * 0.42;
      const sc = mix(0.84, 1.0, settled) + Math.max(0, hsVal - 1) * 0.14;
      this.headsetGroup.position.set(0, dropOffset, 0);
      this.headsetGroup.scale.setScalar(sc);
      const rgbMix = 0.5 + 0.5 * Math.sin(t * 2.3 + this.excite * 2.0);
      // Smoothly breathe between KuroCat neon-lime (#d4f53d) and electric gaming cyan (#3df2e8)
      const pulse = 0.88 + 0.12 * Math.sin(t * 5.2) + this.excite * 0.16;
      const r = clamp(mix(0.83, 0.24, rgbMix * 0.58) * pulse, 0, 1);
      const g = clamp(mix(0.96, 0.95, rgbMix * 0.58) * pulse, 0, 1);
      const b = clamp(mix(0.24, 0.92, rgbMix * 0.58) * pulse, 0, 1);
      this.headsetLedMat.color.setRGB(r, g, b);
      const micPulse = 0.78 + 0.22 * Math.sin(t * 3.8);
      this.headsetMicLedMat.color.setRGB(0.22 * micPulse, 0.97 * micPulse, 0.82 * micPulse);
    } else {
      this.headsetGroup.visible = false;
    }

    const gazeX = this.sGazeX.step(targetGazeX, dt);
    const gazeY = this.sGazeY.step(targetGazeY, dt);

    // 6) Compact ears: perk when curious, fold flat sideways into airplane ears when cross, press down when grooming!
    const earTarget =
      0.12 * this.excite * (1 - cross) +
      0.16 * curious +
      0.08 * this.thinkAmt +
      0.14 * peek * (0.4 + 0.6 * this.peekHover) * (1 - this.privacyClose) +
      (this.treatActive && (this.treatPhase === 'tracking' || this.treatPhase === 'approach') ? 0.16 : 0) -
      0.20 * this.treatBlissAmt -
      0.34 * this.treatImpatientAmt -
      (petActive ? 0.15 : 0) -
      0.56 * cross -
      0.22 * scruff -
      0.28 * dizzy -
      0.24 * this.yawnAmt -
      0.20 * this.stretchAmt -
      0.10 * this.sleepAmt;
    const earState = this.sEars.step(earTarget, dt);
    const earFlick = act && act.kind === 'ear' ? Math.sin(actU * Math.PI * 2) * 0.22 : 0;
    const isFloppyEar = this.currentContour.earShape === 'floppy';
    const isFoldedEar = this.currentContour.earShape === 'folded';
    for (const e of this.ears) {
      const flick = act && act.kind === 'ear' && act.side === e.s ? earFlick : 0;
      const groomPress = e.s < 0 ? this.groomEarPressL : this.groomEarPressR;
      const airplaneFold = cross * 0.56 + scruff * 0.16 + groomPress * 0.52;
      const thinkEarAsym =
        this.thinkAmt > 0.005
          ? this.thinkAmt *
            (e.s > 0
              ? 0.055 + Math.sin(this.thinkPhase * 1.5) * 0.024
              : -0.032 + Math.cos(this.thinkPhase) * 0.016)
          : 0;
      if (isFloppyEar) {
        // Hanging ears swing gently outward on excitement/wag/curiosity instead of clipping inward into cheeks!
        e.group.rotation.z = -e.s * (e.tilt - airplaneFold * 0.25 - earState * 0.24 + flick * 0.75 - thinkEarAsym * 0.55);
        e.group.rotation.x = -0.02 + cross * 0.08 + curious * 0.06 + 0.03 * this.thinkAmt;
        e.group.position.set(
          e.s * (this.earMountX + cross * 0.03),
          this.earMountY - cross * 0.02 - groomPress * 0.02,
          this.earMountZ,
        );
      } else if (isFoldedEar) {
        // Forward-folded Scottish Fold flap stays proud of the forehead while twitching softly
        e.group.rotation.z = -e.s * (e.tilt + airplaneFold * 0.26 - earState * 0.14 + flick * 0.55 - thinkEarAsym * 0.6);
        e.group.rotation.x = cross * 0.06 - this.yawnAmt * 0.04 + curious * 0.05 + 0.03 * this.thinkAmt;
        e.group.position.set(
          e.s * (this.earMountX + cross * 0.02),
          this.earMountY - cross * 0.015 - groomPress * 0.015,
          this.earMountZ,
        );
      } else {
        e.group.rotation.z = -e.s * (e.tilt + airplaneFold - earState * 0.28 + flick - thinkEarAsym);
        e.group.rotation.x = -0.06 - cross * 0.14 - this.yawnAmt * 0.16 + curious * 0.10 + 0.04 * this.thinkAmt;
        e.group.position.set(
          e.s * (this.earMountX + cross * 0.06 + scruff * 0.02),
          this.earMountY - cross * 0.045 - groomPress * 0.035,
          this.earMountZ,
        );
      }
    }

    // 7) Iconic KuroCat Eyes: open / curious / scruff wide / boop cross-eye / dizzy spirals / grumpy / happy arcs / petting lazy slits / sleep arcs
    if ((curiousNow || scruffWanted || boopActive || dizzyActive) && t > this.nextBlink - 0.25) this.nextBlink = t + 0.65;
    let blinkClose = 0;
    if (t >= this.nextBlink) {
      const bt = t - this.nextBlink;
      if (bt < 0.14) blinkClose = Math.sin((bt / 0.14) * Math.PI);
      else this.nextBlink = t + 2.8 + Math.random() * 3.8;
    }
    if (act && act.kind === 'slowBlink') {
      blinkClose = Math.max(blinkClose, Math.sin(actU * Math.PI));
    }
    const dozeClose = this.dozeLidClose;
    const yawnClose = Math.min(1, this.yawnAmt * 1.45);
    const stretchClose = Math.min(1, this.stretchAmt * 1.25);
    const groomClose = Math.min(0.85, this.groomAmt * 0.95);

    const forceOpenEye = boopActive || dizzy > 0.05;
    const isSleepOrPrivacy = this.sleepAmt > 0.45 || this.privacyClose > 0.45;
    const isHappyArc =
      !isSleepOrPrivacy &&
      !forceOpenEye &&
      (yawnClose > 0.48 ||
        stretchClose > 0.52 ||
        this.treatBlissAmt > 0.36 ||
        (this.chinAmt > 0.36 && blinkClose < 0.3));
    const isPetSquint = !isSleepOrPrivacy && !forceOpenEye && !isHappyArc && (this.squintAmt > 0.38 || groomClose > 0.48) && blinkClose < 0.3;
    const isBlinkClosed = !isSleepOrPrivacy && !forceOpenEye && !isHappyArc && !isPetSquint && blinkClose > 0.58;
    const showOpenEye = !isSleepOrPrivacy && !isHappyArc && !isPetSquint && !isBlinkClosed;

    const blushFloor = this.currentContour.blushAlways ? 0.38 : 0;
    const blushGoal = Math.max(
      blushFloor,
      this.treatBlissAmt * 0.66,
      this.privacyClose > 0.25
        ? 0.46 * this.privacyClose
        : this.chinAmt > 0.22
          ? 0.58
          : petActive
            ? 0.46
            : dizzy > 0.15
              ? 0.42 * dizzy
              : this.kneadAmt > 0.25
                ? 0.36
                : this.knitAmt > 0.25
                  ? 0.24 * this.knitAmt
                  : 0,
    );
    this.blushMat.opacity += (blushGoal - this.blushMat.opacity) * approach(8, dt);
    if (this.blushMat.opacity < 0.004 && blushGoal === 0) this.blushMat.opacity = 0;
    const showBlush = this.blushMat.opacity > 0.004;

    if (this.currentSkin?.id !== 'naiwa' && !this.privacyMode && !scruffWanted && !dizzyActive) {
      if (this.treatPhase === 'licking') {
        catAudio.setPurrIntensity(0.76, 'normal');
      } else if (this.chinAmt > 0.25) {
        catAudio.setPurrIntensity(this.chinAmt, 'chin');
      } else if (petActive) {
        catAudio.setPurrIntensity(0.85, 'normal');
      } else if (this.kneadAmt > 0.25) {
        catAudio.setPurrIntensity(this.kneadAmt * 0.72, 'knead');
      } else {
        catAudio.setPurrIntensity(0);
      }
    } else {
      catAudio.setPurrIntensity(0);
    }

    const pal = this.currentPalette;
    const sparkleBoost = Math.max(curious, scruff * 0.75, this.boopCrossEye * 0.65);
    const catchStyle = pal?.eyeCatchlightStyle ?? (pal?.eyeCatchlight ? 'double' : 'none');
    const shineAmt = catchStyle !== 'none' ? 1.0 + sparkleBoost * 0.20 : Math.min(1.16, sparkleBoost * 1.25);
    const catchStyleUniform =
      catchStyle === 'star' ? 3.0 : catchStyle === 'single' ? 1.0 : catchStyle === 'none' ? 0.0 : 2.0;

    for (const e of this.eyes) {
      e.blush.visible = showBlush;
      e.mesh.visible = showOpenEye;
      e.closedArc.visible = isSleepOrPrivacy || isBlinkClosed;
      e.happyArc.visible = isHappyArc;
      e.squintSlit.visible = isPetSquint;

      if (showOpenEye) {
        const knitLid = this.knitAmt * (1 - this.knitGlanceAmt) * 0.24;
        const lidClose =
          dizzy > 0.05
            ? 0
            : Math.max(blinkClose * 0.8, dozeClose * 0.86, knitLid, Math.min(0.88, this.privacyClose * 1.85));
        const eScale = this.currentContour.eyeScale;
        const eAspect = this.currentContour.eyeAspect;
        const irisRx = 0.156 * eScale * (1 + curious * 0.06 + scruff * 0.09 + dizzy * 0.05);
        const irisRy = Math.max(0.018, 0.136 * eScale * eAspect * (1 + curious * 0.09 + scruff * 0.13 + dizzy * 0.08) * (1 - lidClose));

        const boopShrink = 1 - this.boopCrossEye * 0.26;
        const pMul = this.currentContour.pupilScale * eScale;
        const pShape = this.currentContour.pupilShape;
        let pRx: number;
        let pRy: number;
        if (pShape === 'round') {
          const rP = (0.110 + curious * 0.012 + scruff * 0.010 + this.excite * 0.004) * pMul * (1 - cross * 0.16) * boopShrink;
          const maxR = Math.max(0.028, Math.min(irisRx - 0.010, irisRy - 0.007));
          const rCircle = clamp(rP, 0.028, maxR);
          pRx = rCircle;
          pRy = rCircle;
        } else if (pShape === 'slit') {
          pRx = clamp(
            (0.030 + curious * 0.048 + scruff * 0.040 + this.excite * 0.004) * pMul * (1 - cross * 0.35) * boopShrink,
            0.016,
            irisRx - 0.018,
          );
          pRy = clamp(
            (0.104 + curious * 0.016 + scruff * 0.018) * pMul * eAspect * boopShrink,
            0.036,
            irisRy - 0.006,
          );
        } else if (pShape === 'dot') {
          const rDot = (0.040 + curious * 0.018 + scruff * 0.016) * pMul * boopShrink;
          pRx = clamp(rDot, 0.018, irisRx - 0.018);
          pRy = clamp(rDot, 0.018, irisRy - 0.008);
        } else {
          pRx = clamp(
            (0.064 + curious * 0.048 + scruff * 0.036 + this.excite * 0.008) * pMul * (1 - cross * 0.32) * boopShrink,
            0.026,
            irisRx - 0.018,
          );
          pRy = clamp(
            (0.094 + curious * 0.020 + scruff * 0.022) * pMul * eAspect * (1 - cross * 0.08) * boopShrink,
            0.034,
            irisRy - 0.008,
          );
        }

        const maxTx = Math.max(pShape === 'round' ? 0.014 : 0.020, irisRx - pRx - (pShape === 'round' ? 0.010 : 0.012));
        const maxTy = Math.max(pShape === 'round' ? 0.008 : 0.014, irisRy - pRy - (pShape === 'round' ? 0.006 : 0.008));
        // Cross-eyed convergence on nose boop: left eye (s=-1) pulls +X right, right eye (s=+1) pulls -X left!
        const gazeXEff = mix(gazeX, -e.s * 1.0, this.boopCrossEye);
        const gazeYEff = mix(gazeY, -0.50, this.boopCrossEye);
        const px = clamp(gazeXEff * maxTx, -maxTx, maxTx);
        const py = clamp(gazeYEff * maxTy, -maxTy, maxTy);

        (e.mat.uniforms.uScale.value as THREE.Vector2).set(irisRx / this.eyePatchRx, irisRy / this.eyePatchRy);
        e.mat.uniforms.uTilt.value =
          e.s * -((0.06 + 0.06 * (typingActive ? 1 : 0)) * (1 - scruff * 0.8) + this.currentContour.eyeTilt);
        (e.mat.uniforms.uPupilCenter.value as THREE.Vector2).set(px / irisRx, py / irisRy);
        (e.mat.uniforms.uPupilRad.value as THREE.Vector2).set(pRx / irisRx, pRy / irisRy);
        e.mat.uniforms.uCross.value = dizzy > 0.2 ? 0 : Math.max(cross, this.tailGlanceAmt * 0.42, this.treatImpatientAmt * 0.62);
        e.mat.uniforms.uCurious.value = Math.max(curious, scruff * 0.55);
        e.mat.uniforms.uDizzy.value = dizzy;
        e.mat.uniforms.uDizzyPhase.value = this.dizzyPhase;
        e.mat.uniforms.uShineAmt.value = shineAmt;
        e.mat.uniforms.uCatchlightStyle.value = catchStyleUniform;
      }
    }

    // 8) Graceful 3D KuroCat Tail (sway, sleep curl, stretch high curve, scruff dangle, tail poke recoil, tail key patting, 3-beat grumpy desk-thump)
    let targetThumpLift = 0;
    let targetThumpLash = 0;
    if (cross > 0.08 && this.tailTap.reach < 0.25) {
      const prev = this.thumpPhase;
      this.thumpPhase += dt * 2.55;
      const beat = Math.floor(this.thumpPhase);
      const u = this.thumpPhase - beat;
      const restBeat = beat % 4 === 3;
      if (!restBeat) {
        targetThumpLift = u < 0.58 ? smoothstep(0, 0.58, u) : u < 0.72 ? 1 - ((u - 0.58) / 0.14) ** 2 : 0;
      }
      targetThumpLash = Math.sin(this.thumpPhase * Math.PI * 0.5);
      const slamAt = beat + 0.72;
      if (!restBeat && this.isCross && prev < slamAt && this.thumpPhase >= slamAt) {
        this.spawnSlamFx();
      }
    }
    this.thumpLift += (targetThumpLift - this.thumpLift) * approach(38, dt);
    this.thumpLash += (targetThumpLash - this.thumpLash) * approach(18, dt);

    const treatTailBoost = this.treatActive ? (this.treatPhase === 'licking' ? 2.1 : 1.75) : 0;
    const swayRate = (mix(1.0, 2.5, this.excite) + treatTailBoost) * (1 - 0.75 * this.sleepAmt);
    this.tailPhase = (this.tailPhase + dt * swayRate) % (Math.PI * 200);
    const tailSway =
      (1 - 0.7 * this.sleepAmt) * (1 + 0.42 * curious + (this.treatActive ? 0.55 : 0)) +
      (act && act.kind === 'tail' ? 1.35 * actEnv : 0);

    const attached = this.tmpTailAttached;
    const loose = this.tmpTailLoose;
    const tmpTail = this.tmpTailScratch;
    this.catRoot.updateMatrixWorld(false);
    const activeTailRestPts = this.tailStyle === 'plume' ? this.tailPlumeRestPts : this.tailRestPts;
    for (let i = 0; i < activeTailRestPts.length; i++) {
      const w = i / (activeTailRestPts.length - 1);
      const pt = this.tailCurve.points[i].lerpVectors(activeTailRestPts[i], this.tailSleepPts[i], this.sleepAmt);
      if (this.stretchAmt > 0.01) {
        tmpTail.copy(this.tailStretchPts[i]);
        tmpTail.x += Math.sin(t * 18) * 0.05 * w * this.stretchAmt;
        pt.lerp(tmpTail, this.stretchAmt);
      }
      if (scruff > 0.01) {
        tmpTail.copy(this.tailScruffPts[i]);
        tmpTail.x += this.scruffSwing * 0.48 * w * scruff;
        pt.lerp(tmpTail, scruff);
      }
      if (this.tailRecoil > 0.01) {
        pt.lerp(this.tailRecoilPts[i], Math.min(1, this.tailRecoil));
      }
      if (cross > 0.01) {
        tmpTail.copy(this.tailThumpPts[i]);
        tmpTail.y += this.thumpLift * 1.02 * w ** 1.4;
        tmpTail.x -= this.thumpLift * 0.18 * w ** 2;
        tmpTail.z += this.thumpLash * 0.34 * w ** 1.5;
        pt.lerp(tmpTail, cross);
      }
      pt.x += Math.sin(this.tailPhase * 1.5 + i * 0.68) * 0.045 * w * tailSway;
      pt.y += Math.sin(this.tailPhase * 1.25 + i * 0.85) * 0.05 * w * w * tailSway;
      this.attachLocal(pt, attached);
      loose.copy(pt).add(this.catRoot.position);
      pt.lerpVectors(attached, loose, smoothstep(0.1, 0.7, w));
    }

    // 9) Compute Plan A Gamepad 3-limb targets (Left Paw + Right Paw + Signature Cat Tail 3rd hand!)
    let gpTailActive = false;
    if (gamepadHolding) {
      const gpRes = this.desk.gamepadLimbTargets(this.tmpGpL, this.tmpGpR, this.tmpGpTail);
      gpTailActive = gpRes.tailActive;
      if (gpTailActive) {
        if (!this.gpTailHasPos) {
          this.gpTailTipSmooth.copy(this.tmpGpTail);
          this.gpTailHasPos = true;
        } else {
          this.gpTailTipSmooth.lerp(this.tmpGpTail, approach(26, dt));
        }
      }
    } else {
      this.gpTailHasPos = false;
    }
    this.gpTailReach += ((gpTailActive ? 1 : 0) - this.gpTailReach) * approach(gpTailActive ? 22 : 9, dt);
    if (this.gpTailReach < 0.004 && !gpTailActive) {
      this.gpTailReach = 0;
      this.gpTailHasPos = false;
    }

    if (this.gpTailReach > 0.01 && this.gpTailHasPos) {
      const tipWorld = this.gpTailTipSmooth;
      const root = this.tailCurve.points[0];
      const isFrontEdge = tipWorld.z > this.homePos.z + 1.24;
      const swingOutX = Math.max(root.x + 0.44, tipWorld.x + 0.44, 0.84);
      const midZ = isFrontEdge ? Math.max(tipWorld.z - 0.14, 1.05) : Math.max(tipWorld.z - 0.06, 0.78);
      const archY = isFrontEdge ? Math.max(0.30, tipWorld.y + 0.16) : Math.max(0.48, tipWorld.y + 0.28);
      this.tmpTailPath[0].set(root.x + 0.42, 0.26, mix(root.z, midZ, 0.42));
      this.tmpTailPath[1].set(swingOutX, isFrontEdge ? 0.28 : 0.38, mix(root.z, midZ, 0.85));
      this.tmpTailPath[2].set(
        mix(swingOutX, tipWorld.x, 0.42),
        archY,
        isFrontEdge ? tipWorld.z + 0.14 : tipWorld.z + 0.06,
      );
      this.tmpTailPath[3].set(
        mix(swingOutX, tipWorld.x, 0.78),
        isFrontEdge ? tipWorld.y + 0.10 : tipWorld.y + 0.18,
        tipWorld.z + 0.04,
      );
      for (let i = 1; i < this.tailCurve.points.length; i++) {
        const dst = i - 1 < 4 ? this.tmpTailPath[i - 1] : tipWorld;
        this.tailCurve.points[i].lerp(dst, this.gpTailReach);
      }
    } else if (this.tailTap.reach > 0.01 && this.tailTap.keyId) {
      const tipWorld = this.desk.tailKeyTopWorld(this.tailTap.keyId, this.tailTap.tip);
      tipWorld.y += this.tailTap.hover + 0.072;
      const root = this.tailCurve.points[0];
      this.tmpTailPath[0].set(root.x + 0.28, 0.28, root.z + 0.18);
      this.tmpTailPath[1].set(tipWorld.x + 0.22, 0.30, mix(root.z, tipWorld.z, 0.50));
      this.tmpTailPath[2].set(tipWorld.x + 0.16, 0.32, tipWorld.z - 0.08);
      this.tmpTailPath[3].set(tipWorld.x + 0.08, mix(0.32, tipWorld.y + 0.02, 0.5), tipWorld.z - 0.02);
      for (let i = 1; i < this.tailCurve.points.length; i++) {
        const dst = i - 1 < 4 ? this.tmpTailPath[i - 1] : tipWorld;
        this.tailCurve.points[i].lerp(dst, this.tailTap.reach);
      }
    }

    const tailActive = this.tailTap.down || t - this.tailTap.landAt < 0.28;
    this.tailTap.reach += ((tailActive ? 1 : 0) - this.tailTap.reach) * approach(tailActive ? 24 : 9, dt);
    const tailHoverTarget = this.tailTap.down ? 0 : 0.095;
    this.tailTap.hover += (tailHoverTarget - this.tailTap.hover) * approach(34, dt);

    const showTail =
      !this.tailHidden &&
      peek < 0.50 &&
      !(this.activeCustomAdapter && this.activeCustomAdapter.isReady?.() !== false);
    this.tailLimb.fill.mesh.visible = showTail;
    for (const c of this.tailLimb.caps) c.visible = showTail;
    if (showTail) {
      this.tailLimb.update(
        (u, out) => this.tailCurve.getPoint(u, out),
        (u) => this.tailRadiusAt(u),
      );
    }

    // 9) Sleek Unified KuroCat Arms + Cozy Tucked Idle Belly Paws + Privacy Eye-Cover / Gamepad / Scruff / Edge-Peek Grip / Groom / Stretch / Knead!
    this.headMount.updateMatrixWorld(false);
    const privacyCover = smoothstep(0.05, 0.92, this.privacyClose) * peekCalm;
    const updatePaw = (paw: PawTrack3D, isLeft: boolean) => {
      const activeForPrivacy = this.privacyClose > 0.05 && peek < 0.25;
      const activeForTreat =
        !activeForPrivacy &&
        scruff < 0.12 &&
        peek < 0.25 &&
        this.treatActive &&
        (this.treatPhase === 'licking' ||
          this.treatPhase === 'impatient' ||
          this.treatPhase === 'approach' ||
          this.treatPhase === 'tracking');
      const activeForMouse =
        !activeForPrivacy && !activeForTreat && !gamepadHolding && isLeft && mousing && scruff < 0.12 && peek < 0.25;
      const activeForKey =
        !activeForPrivacy &&
        !activeForTreat &&
        !gamepadHolding &&
        Boolean(paw.keyId && (paw.down || t - paw.t0 < 0.52)) &&
        !this.asleep &&
        !this.privacyMode &&
        scruff < 0.12 &&
        peek < 0.25;
      const activeForScruff = !activeForPrivacy && scruff > 0.14 && !this.privacyMode;
      const activeForPeek = !activeForPrivacy && !activeForScruff && peek > 0.22;
      const activeForGroom =
        !activeForPrivacy &&
        !activeForTreat &&
        !activeForScruff &&
        !activeForPeek &&
        !activeForKey &&
        act !== null &&
        act.kind === 'groom' &&
        ((act.side < 0 && isLeft) || (act.side > 0 && !isLeft)) &&
        this.groomAmt > 0.08;
      const activeForGamepad =
        !activeForPrivacy && !activeForTreat && !activeForScruff && !activeForPeek && !activeForGroom && gamepadHolding;
      const activeForStretch =
        !activeForPrivacy && !activeForTreat && !activeForScruff && !activeForPeek && !activeForKey && !activeForMouse && !activeForGamepad && this.stretchAmt > 0.10;
      const activeForKnead =
        !activeForPrivacy && !activeForTreat && !activeForScruff && !activeForPeek && !activeForKey && !activeForMouse && !activeForGamepad && this.kneadAmt > 0.10;
      const activeForKnit =
        !activeForPrivacy &&
        !activeForTreat &&
        !activeForScruff &&
        !activeForPeek &&
        !activeForKey &&
        !activeForMouse &&
        !activeForGamepad &&
        !activeForGroom &&
        !activeForStretch &&
        !activeForKnead &&
        this.knitAmt > 0.06;
      const activeForThink =
        !isLeft &&
        wantThink &&
        !activeForPrivacy &&
        !activeForTreat &&
        !activeForScruff &&
        !activeForPeek &&
        !activeForKey &&
        !activeForMouse &&
        !activeForGamepad &&
        !activeForGroom &&
        !activeForStretch &&
        !activeForKnead &&
        !activeForKnit &&
        this.thinkAmt > 0.08;

      const wantTuck =
        !activeForPrivacy &&
        !activeForTreat &&
        !activeForMouse &&
        !activeForKey &&
        !activeForScruff &&
        !activeForPeek &&
        !activeForGroom &&
        !activeForGamepad &&
        !activeForStretch &&
        !activeForKnead &&
        !activeForKnit &&
        !activeForThink
          ? 1
          : 0;
      paw.tuckWeight += (wantTuck - paw.tuckWeight) * approach(wantTuck ? 6.5 : 20, dt);

      const tuckChubby = this.currentContour.bodyChubbiness;
      this.tmpPawLocal.set(paw.side * 0.24 * tuckChubby, 0.16 - this.sleepAmt * 0.06, 0.56 * tuckChubby);
      const tuckHome = this.attachLocal(this.tmpPawLocal, this.tmpV3);

      if (activeForPrivacy) {
        // Lift both plush paws smoothly up over left & right eyes ("捂住眼睛不偷看"!)
        const eyeSpacing = this.currentContour.eyeSpacing;
        const eyeOffsetY = this.currentContour.eyeOffsetY;
        const ex = paw.side * 0.236 * eyeSpacing;
        const ey = 0.098 - eyeOffsetY * 0.085;
        const ez = this.surfaceZ(ex, ey) + 0.096;
        const shyPulse = clamp(1 - (t - this.privacyTypingAt) / 0.28, 0, 1);
        const shyBob = Math.sin(shyPulse * Math.PI) * 0.020;
        this.tmpV1.set(ex - paw.side * shyBob * 0.35, ey + shyBob, ez + shyBob * 0.25);
        this.tmpV1.applyMatrix4(this.headMount.matrixWorld);
        paw.pos.lerp(this.tmpV1, approach(20, dt));
        paw.spring.x.copy(paw.pos);
        paw.spring.v.set(0, 0, 0);
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForTreat) {
        if (this.treatPhase === 'licking') {
          // Lift BOTH chubby plush paws smoothly up to hug/steady the Churu squeeze tube!
          const grip = isLeft ? this.treatGripL : this.treatGripR;
          paw.pos.lerp(grip, approach(18, dt));
          paw.spring.x.copy(paw.pos);
          paw.spring.v.set(0, 0, 0);
          paw.last.copy(paw.pos);
          return;
        }
        if (this.treatPhase === 'impatient' && ((this.treatSwatSide < 0 && isLeft) || (this.treatSwatSide > 0 && !isLeft))) {
          // Cute impatient paw bat toward the teasing Churu tip!
          const swatU = clamp(1 - (this.treatSwatUntil - t) / 0.95, 0, 1);
          const swatSwing = Math.sin(swatU * Math.PI * 2) * (1 - swatU * 0.35);
          this.tmpV1.set(
            mix(this.homePos.x + paw.side * 0.34, this.treatPos.x - paw.side * 0.04, Math.max(0, swatSwing)),
            mix(0.42, this.treatPos.y - 0.04, Math.abs(swatSwing)),
            mix(this.homePos.z + 0.62, this.treatPos.z + 0.05, Math.abs(swatSwing)),
          );
          paw.pos.lerp(this.tmpV1, approach(28, dt));
          paw.spring.x.copy(paw.pos);
          paw.spring.v.set(0, 0, 0);
          paw.last.copy(paw.pos);
          return;
        }
        // Excited alternating paw-hop anticipation while tracking/approaching the treat!
        const hopPhase = this.treatPawBouncePhase + (isLeft ? 0 : Math.PI);
        const hop = Math.max(0, Math.sin(hopPhase));
        const reachBias = this.treatPhase === 'approach' ? 0.14 : 0.07;
        this.tmpV1.set(
          this.homePos.x + paw.side * 0.30,
          0.24 + hop * reachBias,
          this.homePos.z + 0.68 + (this.treatPhase === 'approach' ? 0.08 : 0),
        );
        paw.pos.copy(paw.spring.step(this.tmpV1, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForGamepad) {
        const gpTarget = isLeft ? this.tmpGpL : this.tmpGpR;
        // Snappy exponential tracking keeps paws physically glued to tilted thumbsticks & rapid ABXY combos
        paw.pos.lerp(gpTarget, approach(32, dt));
        paw.spring.x.copy(paw.pos);
        paw.spring.v.set(0, 0, 0);
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForScruff) {
        // Keep front paws short, plush, and tucked naturally in front of the chest while scruffed
        // (body root already swings as a pendulum; clamped local sway prevents arms stretching like noodles!)
        const sway = scruffSwingClamped * 0.045 + Math.sin(t * 5.2 + paw.side * 0.7) * 0.020;
        const bobY = Math.abs(scruffSwingClamped) * 0.016 + Math.cos(t * 4.6 + paw.side) * 0.012;
        this.tmpPawLocal.set(paw.side * 0.29 * tuckChubby + sway, 0.44 - scruff * 0.06 + bobY, 0.62 * tuckChubby);
        const dangleWorld = this.attachLocal(this.tmpPawLocal, this.tmpV1);
        paw.pos.copy(paw.spring.step(dangleWorld, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForPeek) {
        // Two cute chubby paws gripping flush into EACH paw's exact perspective viewport border
        // (eliminating the 24.5° camera elevation Z-depth gap on both left & right edges across all scales/layouts!).
        const isUpper = this.peekVisualEdge === 'left' ? paw.side < 0 : paw.side > 0;
        const bob = Math.sin(t * 2.4 + (isUpper ? 0 : Math.PI)) * 0.008;
        const pawY = peekHeadY + (isUpper ? 0.64 : -0.55) + bob;
        const pawZ = peekZPlane + 0.34;
        const pawEdgeX = this.frustumEdgeX(peekEdgeSign, pawY, pawZ);
        // Paw back extends 0.142 * 0.48 = 0.068 outward (> 0.055 inset) AND horizontal wrist extends
        // 0.34 past the bezel so ZERO sliver of desktop wallpaper can ever show between paw and screen border.
        const pawInset = 0.055;
        this.tmpV1.set(pawEdgeX + peekInwardDir * pawInset, pawY, pawZ);
        paw.pos.copy(paw.spring.step(this.tmpV1, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForGroom && act) {
        const s = paw.side;
        if (actU < 0.44) {
          const beat = actU > 0.12 ? Math.sin((((actU - 0.12) / 0.32) * 2 % 1) * Math.PI) : 0;
          this.tmpV1.set(s * 0.16, -0.11 + beat * 0.06, 0.56);
        } else {
          const wp = Math.min(1.999, ((actU - 0.44) / 0.40) * 2);
          const frac = wp % 1;
          if (frac < 0.35) {
            const u = frac / 0.35;
            this.tmpV1.set(s * mix(0.16, 0.44, u), mix(-0.10, 0.36, u), mix(0.56, 0.38, u));
          } else {
            const u = (frac - 0.35) / 0.65;
            this.tmpV1.set(s * mix(0.44, 0.24, u), mix(0.36, -0.06, u), mix(0.38, 0.56, u));
          }
        }
        this.tmpV1.applyMatrix4(this.headMount.matrixWorld);
        paw.pos.copy(paw.spring.step(this.tmpV1, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForStretch) {
        const r = this.stretchAmt;
        this.tmpV1.set(
          this.homePos.x + paw.side * (0.28 + r * 0.26),
          0.18 + (1 - r) * 0.06,
          this.homePos.z + 0.54 + r * 0.62,
        );
        paw.pos.copy(paw.spring.step(this.tmpV1, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForKnead) {
        const phase = this.kneadPhase + (isLeft ? 0 : Math.PI);
        const lift = Math.max(0, Math.sin(phase));
        const press = Math.max(0, -Math.sin(phase));
        this.tmpV1.set(
          this.homePos.x + paw.side * 0.30,
          0.19 + lift * 0.14 - press * 0.03,
          this.homePos.z + 0.86,
        );
        paw.pos.copy(paw.spring.step(this.tmpV1, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForKnit) {
        const kp = this.knitPhase;
        const bob = Math.sin(kp * 2.0) * 0.012;
        const isNaiwaKnit =
          this.currentSkin?.id === 'naiwa' &&
          Boolean(this.activeCustomAdapter && this.activeCustomAdapter.isReady?.() !== false);
        if (isNaiwaKnit) {
          if (isLeft) {
            // Viewer-left caramel hand steadies the left bamboo needle in front of Naiwa's snowy belly
            this.tmpV1.set(
              this.homePos.x - 0.27 + Math.cos(kp) * 0.014,
              0.88 + Math.sin(kp) * 0.015 + bob * 0.45,
              this.homePos.z + 0.84,
            );
          } else {
            // Viewer-right caramel hand traces a cozy figure-8 loop to weave each stitch
            this.tmpV1.set(
              this.homePos.x + 0.27 - Math.sin(kp) * 0.042,
              0.90 + Math.cos(kp) * 0.034 + bob,
              this.homePos.z + 0.86 + Math.sin(kp) * 0.026,
            );
          }
        } else if (isLeft) {
          // Left paw steadies the left bamboo needle cleanly above the keyboard
          this.tmpV1.set(
            this.homePos.x - 0.26 + Math.cos(kp) * 0.014,
            0.57 + Math.sin(kp) * 0.014 + bob * 0.4,
            this.homePos.z + 0.77,
          );
        } else {
          // Right paw traces a cozy figure-8 loop to weave each stitch
          this.tmpV1.set(
            this.homePos.x + 0.26 - Math.sin(kp) * 0.040,
            0.59 + Math.cos(kp) * 0.032 + bob,
            this.homePos.z + 0.79 + Math.sin(kp) * 0.024,
          );
        }
        paw.pos.lerp(this.tmpV1, approach(18, dt));
        paw.spring.x.copy(paw.pos);
        paw.spring.v.set(0, 0, 0);
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForThink) {
        // Adorable chin-rest ("托腮") pose: viewer-right paw tucked under lower-right cheek/chin in headMount space
        const bob = Math.sin(this.thinkPhase * 2.0) * 0.010;
        const cx = 0.24;
        const cy = -0.15;
        const cz = this.surfaceZ(cx, cy) + 0.115;
        this.tmpV1.set(cx, cy + bob, cz).applyMatrix4(this.headMount.matrixWorld);
        paw.pos.copy(paw.spring.step(this.tmpV1, dt));
        paw.last.copy(paw.pos);
        return;
      }

      if (activeForMouse) {
        const mt = this.desk.mouseTopWorld(this.tmpV1);
        paw.pos.copy(paw.spring.step(mt, dt));
        paw.last.copy(paw.pos);
        return;
      }
      if (activeForKey && paw.keyId) {
        const kt = this.desk.pawKeyTopWorld(paw.keyId, paw.side, this.tmpV1);
        if (paw.down) {
          const u = clamp((t - paw.t0) / paw.dur, 0, 1);
          paw.pos.lerpVectors(paw.from, kt, smoothstep(0, 1, u));
          paw.pos.y += Math.sin(u * Math.PI) * 0.22;
          paw.spring.x.copy(paw.pos);
          paw.spring.v.set(0, 0, 0);
        } else {
          const hover = this.tmpV2.set(kt.x, kt.y + 0.14, kt.z - 0.05);
          paw.pos.copy(paw.spring.step(hover, dt));
        }
        paw.last.copy(paw.pos);
        return;
      }

      // Smoothly tuck sleek paws onto front tummy above the keyboard when calm/idle!
      paw.pos.copy(paw.spring.step(tuckHome, dt));
      paw.last.copy(paw.pos);
    };
    updatePaw(this.paws.L, true);
    updatePaw(this.paws.R, false);

    const scruffBlend = scruff * peekCalm;
    const armChubby = this.currentContour.bodyChubbiness;
    for (const arm of this.arms) {
      const pawTrack = arm.s < 0 ? this.paws.L : this.paws.R;
      const tuck = pawTrack.tuckWeight;
      const onMouse = arm.s < 0 && mousing;
      arm.mouseBlend += ((onMouse ? 1 : 0) - arm.mouseBlend) * approach(14, dt);
      const mb = arm.mouseBlend;

      // Glide shoulder smoothly along the rounded upper-front ribcage:
      // - Seated front (tuck=1): (s*0.35, 0.86, 0.38) -> plump "( |   | )" seated front legs
      // - Active/mouse (tuck=0): slides gently outward along ribcage so stretched arms emerge seamlessly with zero flank poke-through
      arm.shoulderLocal.set(
        arm.s * mix(mix(0.40, 0.42, mb), 0.35, tuck) * armChubby,
        mix(mix(0.82, 0.80, mb), 0.86, tuck),
        mix(mix(0.32, 0.28, mb), 0.38, tuck) * armChubby,
      );
      this.attachLocal(arm.shoulderLocal, arm.shoulder);
      arm.hand.copy(pawTrack.pos);

      const reach = arm.shoulder.distanceTo(arm.hand);
      // Gentle volume-conserving stretch thinning: keeps active poses plush & well-proportioned,
      // only subtly sleeker when stretched far onto mouse / far keys / stretch (never skinny!)
      const restReach = 0.78;
      const stretchThin = clamp(Math.pow(restReach / Math.max(reach, restReach), 0.28), 0.82, 1.0);

      const flareScale = (1 - tuck * 0.85) * (1 - scruffBlend * 0.86);
      const lift =
        mix(0.20, 0.05, clamp((reach - 0.85) / 0.85, 0, 1)) *
        (1 - tuck * 0.65) *
        (1 - scruffBlend * 0.85) *
        peekCalm;

      const activeC1X = mix(mix(0.065 * flareScale, 0.16, privacyCover), 0.04, mb * (1 - privacyCover));
      const activeC1Y =
        (-0.05 - 0.05 * scruffBlend) * (1 - privacyCover) -
        0.04 * privacyCover +
        lift * 0.30 * (1 - privacyCover);
      const activeC1Z = mix(
        mix(0.16, 0.11, mb) * (1 - scruffBlend * 0.50) + 0.08 * scruffBlend,
        0.16,
        privacyCover,
      );

      this.tmpArmOff.set(
        arm.s * mix(activeC1X, 0.055 * armChubby, tuck) * peekCalm,
        mix(activeC1Y, -0.02, tuck) * peekCalm,
        mix(activeC1Z, 0.105 * armChubby, tuck) * peekCalm,
      );
      arm.c1.copy(arm.shoulder).lerp(arm.hand, 0.36).add(this.tmpArmOff);

      const activeC2X = mix(
        mix(0.035 * (1 - scruffBlend * 0.85), 0.09, privacyCover),
        0.02,
        mb * (1 - privacyCover),
      );
      const activeC2Y = (lift * 0.80 - 0.02 * scruffBlend) * (1 - privacyCover) - 0.07 * privacyCover;
      const activeC2Z = mix(
        mix(0.10, 0.08, mb) * (1 - scruffBlend * 0.45) + 0.06 * scruffBlend,
        0.06,
        privacyCover,
      );

      this.tmpArmOff.set(
        arm.s * mix(activeC2X, 0.022 * armChubby, tuck) * peekCalm,
        mix(activeC2Y, -0.02, tuck) * peekCalm,
        mix(activeC2Z, 0.082 * armChubby, tuck) * peekCalm,
      );
      arm.c2.copy(arm.shoulder).lerp(arm.hand, 0.72).add(this.tmpArmOff);

      if (peek > 0.004) {
        // Route the wrist horizontally straight from behind the monitor bezel into the paw so the bezel
        // cleanly slices the plump wrist at full thickness with zero diagonal notch or floating gap.
        const armEdgeX = this.frustumEdgeX(peekEdgeSign, arm.hand.y, arm.hand.z);
        this.tmpPeekC1.set(armEdgeX + peekEdgeSign * 0.34, arm.hand.y, arm.hand.z - 0.02);
        this.tmpPeekC2.set(armEdgeX + peekEdgeSign * 0.12, arm.hand.y, arm.hand.z);
        arm.c1.lerp(this.tmpPeekC1, peek);
        arm.c2.lerp(this.tmpPeekC2, peek);
      }

      // Terminate forearm seamlessly at the lower wrist edge of the cupping paw in privacy mode!
      const wristEndX = arm.hand.x + arm.s * 0.015 * privacyCover;
      const wristEndY = arm.hand.y - 0.055 * privacyCover;
      const wristEndZ = arm.hand.z - 0.025 * privacyCover;

      arm.limb.update(
        (u, out) => {
          const m = 1 - u;
          const m2 = m * m;
          const u2 = u * u;
          out.set(
            m2 * m * arm.shoulder.x + 3 * m2 * u * arm.c1.x + 3 * m * u2 * arm.c2.x + u2 * u * wristEndX,
            m2 * m * arm.shoulder.y + 3 * m2 * u * arm.c1.y + 3 * m * u2 * arm.c2.y + u2 * u * wristEndY,
            m2 * m * arm.shoulder.z + 3 * m2 * u * arm.c1.z + 3 * m * u2 * arm.c2.z + u2 * u * wristEndZ,
          );
        },
        // Seated "( |   | )" plump front legs seamlessly morphing into plush active arms (flush bezel wrist in Edge-Peek!)
        (u) => {
          const activeR =
            mix(0.144, mix(0.100, 0.102, peek), smoothstep(0.0, 0.88, u)) *
            mix(stretchThin, 1.0, peek) *
            mix(mix(0.84, 1.0, smoothstep(0.0, 0.14, u)), 1.0, peek);
          const swell = 1 + 0.20 * Math.sin((clamp(u, 0, 0.84) / 0.84) * Math.PI);
          const tuckR =
            mix(0.142, 0.102, smoothstep(0.12, 0.96, u)) *
            swell *
            mix(0.80, 1.0, smoothstep(0.0, 0.18, u));
          return (
            mix(activeR, tuckR, tuck) *
            mix(1.0, 0.92, scruffBlend * (1 - u * 0.35)) *
            mix(1.0, 0.96, peek)
          );
        },
      );

      // Soft sculpted plush paw (slightly fuller & cuter across rest + active poses, flush over mouse/keys/bezel!)
      const stretchPawMul = mix(
        mix(1.0, 0.96, clamp((1 - stretchThin) / 0.18, 0, 1)),
        1.0,
        Math.max(tuck, peek),
      );
      const pawScale = mix(1.0, 0.96, tuck) * stretchPawMul;
      arm.paw.position.set(
        arm.hand.x,
        arm.hand.y - 0.006 * peekCalm * (1 - privacyCover) + 0.028 * privacyCover,
        arm.hand.z + 0.016 * peekCalm * (1 - privacyCover) + 0.024 * privacyCover,
      );
      arm.paw.scale.set(
        mix(mix(mix(0.144, 0.130, scruffBlend), 0.108, peek), 0.172, privacyCover) * pawScale,
        mix(mix(mix(0.095, 0.106, scruffBlend), 0.150, peek), 0.088, privacyCover) * pawScale,
        mix(mix(0.134, 0.126, scruffBlend), 0.162, privacyCover) * pawScale,
      );
      const thinkCup =
        arm.s > 0 &&
        this.thinkAmt > 0.05 &&
        !this.privacyMode &&
        !this.treatActive &&
        !gamepadHolding &&
        scruff < 0.12 &&
        peek < 0.25
          ? this.thinkAmt * (1 - tuck)
          : 0;
      const baseRx = scruffBlend * 0.64 - thinkCup * 0.26;
      const baseRy =
        Math.atan2(arm.hand.x - arm.c2.x, Math.max(0.1, arm.hand.z - arm.c2.z)) *
        0.42 *
        peekCalm *
        (1 - scruffBlend * 0.65);
      const baseRz = peek > 0.01 ? peekEdgeSign * Math.PI * 0.5 * peek : baseRotZ * 0.72 * scruffBlend;
      if (privacyCover > 0.005) {
        this.tmpPawQuatBase.setFromEuler(this.tmpPawEuler.set(baseRx, baseRy, baseRz));
        // Flat palm presses backward against closed eyes (-Z), rounded furry back + toes face forward (+Z) & upward (+Y)!
        this.tmpPawQuatPriv.setFromEuler(
          this.tmpPawEuler.set(Math.PI * 0.48, -arm.s * 0.14, Math.PI + arm.s * 0.22),
        );
        arm.paw.quaternion.copy(this.tmpPawQuatBase).slerp(this.tmpPawQuatPriv, privacyCover);
      } else {
        arm.paw.rotation.set(baseRx, baseRy, baseRz);
      }
    }

    this.syncTreatPropTransform();
    const isNaiwaKnitActive =
      this.currentSkin?.id === 'naiwa' &&
      Boolean(this.activeCustomAdapter && this.activeCustomAdapter.isReady?.() !== false);
    if (this.knittingProps3d) {
      const progress = clamp(this.knittingPersisted.totalSeconds / KNITTING_TARGET_SECONDS, 0, 1);
      let yarnCtrl: THREE.Vector3 | undefined;
      if (isNaiwaKnitActive) {
        this.knitStitchCenter.set(
          this.homePos.x,
          0.96 + Math.sin(this.knitPhase) * 0.010,
          this.homePos.z + 0.90,
        );
        // With keyboard & mouse hidden while Naiwa knits, place the crimson yarn ball right on the
        // floor in front of Naiwa's feet and let the yarn drape gently upward from the front!
        this.knitYarnHome.set(this.homePos.x + 0.08, -0.355, this.homePos.z + 0.78);
        this.knitYarnCtrl.set(
          this.homePos.x + 0.16,
          0.24,
          this.homePos.z + 1.06,
        );
        yarnCtrl = this.knitYarnCtrl;
      } else {
        this.knitStitchCenter.set(
          this.homePos.x,
          0.68 + Math.sin(this.knitPhase) * 0.008,
          this.homePos.z + 0.84,
        );
        this.knitYarnHome.set(this.homePos.x - 1.00, 0.185, this.homePos.z + 0.32);
      }
      this.knittingProps3d.update({
        dt,
        knitAmt: this.knitAmt,
        knitPhase: this.knitPhase,
        progress,
        pawL: this.paws.L.pos,
        pawR: this.paws.R.pos,
        stitchCenter: this.knitStitchCenter,
        yarnHome: this.knitYarnHome,
        yarnCtrl,
        renderStyle: this.renderStyle,
      });
    }
    if (
      this.activeCustomAdapter &&
      this.activeCustomAdapter.isReady?.() !== false &&
      !this.film &&
      !(this.externalRenderHook && this.activeCustomAdapter.updateFishingPose)
    ) {
      this.setSeatedCatVisible(false);
      const fs = this.customFrameState;
      fs.elapsed = t;
      fs.dt = dt;
      fs.rootPos.copy(this.catRoot.position);
      fs.rootRot.copy(this.catRoot.rotation);
      fs.rootScale = this.catRoot.scale.x;

      fs.leftPawWorld.copy(this.paws.L.pos);
      fs.rightPawWorld.copy(this.paws.R.pos);
      const lKeyAct = Boolean(this.paws.L.keyId && (this.paws.L.down || t - this.paws.L.t0 < 0.52));
      const rKeyAct = Boolean(this.paws.R.keyId && (this.paws.R.down || t - this.paws.R.t0 < 0.52));
      fs.leftPawActive = lKeyAct || mousing || gamepadHolding;
      fs.rightPawActive = rKeyAct || gamepadHolding;
      fs.leftPawDown = this.paws.L.down;
      fs.rightPawDown = this.paws.R.down;
      const customKnitting =
        this.knitAmt > 0.06 &&
        this.privacyClose <= 0.1 &&
        !gamepadHolding &&
        !mousing &&
        !lKeyAct &&
        !rKeyAct &&
        peek < 0.15;
      fs.leftPawMode =
        this.privacyClose > 0.1
          ? 'privacy'
          : gamepadHolding
            ? 'gamepad'
            : mousing
              ? 'mouse'
              : lKeyAct
                ? 'key'
                : customKnitting
                  ? 'knit'
                  : 'rest';
      fs.rightPawMode =
        this.privacyClose > 0.1
          ? 'privacy'
          : gamepadHolding
            ? 'gamepad'
            : rKeyAct
              ? 'key'
              : customKnitting
                ? 'knit'
                : 'rest';

      fs.tailTargetWorld.copy(this.tailTap.tip);
      fs.tailActive = tailActive;
      fs.tailReach = this.tailTap.reach;

      fs.lookX = clamp(this.sGazeX.x, -1, 1);
      fs.lookY = clamp(this.sGazeY.x, -1, 1);
      fs.blinkAmt = clamp(Math.max(blinkClose, dozeClose), 0, 1);
      fs.happyAmt = clamp(Math.max(this.squintAmt, this.chinAmt, petActive ? 0.85 : 0), 0, 1);
      fs.crossAmt = cross;
      fs.curiousAmt = curious;
      fs.sleepAmt = this.sleepAmt;
      fs.privacyAmt = this.privacyClose;
      fs.petEnergy = petActive ? 0.9 : this.squintAmt;
      fs.boopAmt = this.boopAmt;
      fs.chinAmt = this.chinAmt;
      fs.dizzyAmt = dizzy;
      fs.scruffAmt = scruff;
      fs.scruffSwing = this.scruffSwing;
      fs.peekEdge = this.peekEdge;
      fs.peekAmt = peek;
      fs.typingEnergy = clamp(cps / 7.5 + (typingActive ? 0.25 : 0), 0, 1);
      fs.squash = this.sSquash.x;
      fs.bodyBob = typingActive ? 0.45 * typingMotionAtten : 0;
      fs.mouseActive = mousing;
      fs.mouseLeftDown = this.leftMouseDown;
      fs.mouseRightDown = this.rightMouseDown;
      fs.knitAmt = this.knitAmt;
      fs.knitPhase = this.knitPhase;
      fs.knitGlanceAmt = this.knitGlanceAmt;
      fs.thinkAmt = this.thinkAmt;
      fs.thinkPhase = this.thinkPhase;
      fs.renderStyle = this.renderStyle;
      if (this.currentSkin) fs.skin = this.currentSkin;

      this.activeCustomAdapter.update(fs);
    }

    this.updateScreenEffects(dt, t, cross, dizzy);
  }

  private updateScreenEffects(dt: number, t: number, cross: number, dizzy: number): void {
    const isNaiwa = this.currentSkin?.id === 'naiwa';
    if (!isNaiwa && cross > 0.25) {
      this.angerSprite.visible = true;
      const pulse = 1 + 0.10 * Math.sin(t * 14) + (t - this.lastSlam < 0.22 ? 0.16 : 0);
      this.headMount.updateMatrixWorld(false);
      this.tmpFxPos.set(-0.52, 0.44, 0.18).applyMatrix4(this.headMount.matrixWorld);
      this.angerSprite.position.copy(this.tmpFxPos);
      this.angerSprite.scale.setScalar(0.30 * pulse * smoothstep(0.25, 0.65, cross));
    } else {
      this.angerSprite.visible = false;
    }

    if (!isNaiwa && dizzy > 0.08 && !this.privacyMode) {
      this.headMount.updateMatrixWorld(false);
      const fade = smoothstep(0.08, 0.35, dizzy);
      for (let i = 0; i < this.dizzyStars.length; i++) {
        const star = this.dizzyStars[i];
        const ang = this.dizzyStarPhase + (i * Math.PI * 2) / this.dizzyStars.length;
        const depth = 0.5 + 0.5 * Math.sin(ang);
        this.tmpFxPos
          .set(Math.cos(ang) * 0.42, 0.50 + Math.sin(ang) * 0.055, Math.sin(ang) * 0.22)
          .applyMatrix4(this.headMount.matrixWorld);
        star.visible = true;
        star.position.copy(this.tmpFxPos);
        const sc = (0.175 + depth * 0.065) * (0.65 + 0.35 * fade);
        star.scale.setScalar(sc);
        star.material.opacity = fade * (0.56 + 0.44 * depth);
        star.material.rotation = this.dizzyStarPhase * 1.4 + i;
      }
    } else {
      for (const star of this.dizzyStars) {
        star.visible = false;
      }
    }

    // Stop spawning new floating "Z" sprites 3s before the 10-min 0-FPS deep-sleep cutoff
    // so existing Z particles float away cleanly instead of freezing mid-air.
    const deepSleepElapsedMs =
      this.deepSleepSinceMs > 0 ? Math.max(0, performance.now() - this.deepSleepSinceMs) : 0;
    const approachingZeroFps = !this.embedded && deepSleepElapsedMs >= 597_000;
    if (this.sleepAmt > 0.65 && !approachingZeroFps && t >= this.nextZ) {
      this.nextZ = t + 1.35;
      this.headMount.updateMatrixWorld(false);
      const zPos = this.tmpFxPos.set(0.46, 0.42, 0.16).applyMatrix4(this.headMount.matrixWorld);
      this.spawnFx('z', zPos, new THREE.Vector3(0.08, 0.36, 0), 0.22, 2.3);
    }

    if (this.thinkAmt > 0.65 && this.peekAmt < 0.1 && t >= this.nextThinkFx) {
      this.nextThinkFx = t + 1.25;
      this.headMount.updateMatrixWorld(false);
      const tPos = this.tmpFxPos.set(0.60, 0.48, 0.18).applyMatrix4(this.headMount.matrixWorld);
      this.spawnFx('think', tPos, new THREE.Vector3(0.06, 0.26, 0), 0.34, 1.95);
    }

    this.updateTransientFx(dt, t);
  }

  private updateTransientFx(dt: number, t: number): void {
    // Floating key labels and transient effects share the same lifetime for both actors.
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      const age = t - p.t0;
      const tailAge = p.upAt !== null ? t - p.upAt : 0;
      if (age > 1.2 || tailAge > 0.55) {
        this.scene.remove(p.sprite);
        p.sprite.material.dispose();
        this.popups.splice(i, 1);
        continue;
      }
      const pop = smoothstep(0, 0.12, age);
      const fade = p.upAt !== null ? 1 - smoothstep(0.18, 0.55, tailAge) : 1;
      p.sprite.position.y += dt * 0.20;
      const s = 0.72 + 0.28 * pop;
      p.sprite.scale.set(p.baseW * s, p.baseH * s, 1);
      p.sprite.material.opacity = fade;
    }

    for (let i = this.fxList.length - 1; i >= 0; i--) {
      const fx = this.fxList[i];
      const u = (t - fx.t0) / fx.dur;
      if (u >= 1) {
        this.scene.remove(fx.sprite);
        fx.sprite.material.dispose();
        this.fxList.splice(i, 1);
        continue;
      }
      fx.sprite.position.addScaledVector(fx.vel, dt);
      if (fx.kind === 'z') {
        fx.sprite.position.x = fx.baseX + Math.sin(u * Math.PI * 2.2) * 0.08 + u * 0.14;
        const sc = fx.size * (0.65 + 0.65 * u);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = smoothstep(0, 0.18, u) * (1 - smoothstep(0.62, 1, u));
      } else if (fx.kind === 'think') {
        fx.sprite.position.x = fx.baseX + Math.sin(u * Math.PI * 1.8) * 0.05 + u * 0.06;
        const pop = smoothstep(0, 0.24, u);
        const sc = fx.size * (0.62 + 0.48 * pop + 0.14 * u);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = smoothstep(0, 0.18, u) * (1 - smoothstep(0.65, 1, u));
      } else if (fx.kind === 'heart') {
        fx.sprite.position.x = fx.baseX + Math.sin(u * Math.PI * 2.8) * 0.09;
        const pop = smoothstep(0, 0.18, u);
        const sc = fx.size * (0.65 + 0.45 * pop) * (1 - u * 0.15);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = pop * (1 - smoothstep(0.66, 1, u));
      } else if (fx.kind === 'sparkle') {
        const pop = Math.sin(u * Math.PI);
        const sc = fx.size * (0.45 + 0.75 * pop);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = pop;
      } else if (fx.kind === 'sneeze') {
        fx.vel.multiplyScalar(1 - approach(3.5, dt));
        const sc = fx.size * (0.6 + 0.8 * u);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = (1 - u) * 0.9;
      } else if (fx.kind === 'bang') {
        const sc = fx.size * (0.55 + 0.65 * smoothstep(0, 0.4, u));
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = 1 - smoothstep(0.35, 1, u);
      } else if (fx.kind === 'clash') {
        const pop = Math.sin(u * Math.PI);
        const sc = fx.size * (0.65 + 0.55 * pop);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = clamp(pop * 1.4, 0, 1);
      } else if (fx.kind === 'sweat') {
        fx.vel.y -= 1.6 * dt;
        const sc = fx.size * (0.7 + 0.35 * (1 - u));
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = 1 - smoothstep(0.55, 1, u);
      } else {
        fx.vel.multiplyScalar(1 - approach(3.2, dt));
        const sc = fx.size * (0.8 + 0.9 * u);
        fx.sprite.scale.set(sc, sc, 1);
        fx.sprite.material.opacity = (1 - u) * 0.85;
      }
    }
  }
}
