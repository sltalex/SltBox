import * as THREE from 'three';
import type { KuroCatEngine3D } from './catEngine3d';
import { resolveCatContour, type CatEarShape, type CatSkinConfig } from './catSkins';
import { ARM_ROOT_PUSH_GLSL } from './furShader3d';
import { CAT_PART_2D_ORDER, CAT_PART_2D_SPECS, getPartExportUnitScale } from './wardrobeParts2d';
import type { CatPart2DId, CustomCatParts2D } from './wardrobeTypes';

const MAX_CUSTOM_SPOTS = 16;

interface EarEntry3D {
  group: THREE.Group;
  mesh: THREE.Mesh;
  s: -1 | 1;
  tilt: number;
}

interface EyeEntry3D {
  s: -1 | 1;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  closedArc: THREE.Mesh;
  squintSlit: THREE.Mesh;
  happyArc: THREE.Mesh;
}

interface SimpleLimbLike3D {
  fill: { mesh: THREE.Mesh };
  caps: THREE.Mesh[];
}

interface ArmEntry3D {
  s: -1 | 1;
  limb: SimpleLimbLike3D;
  paw: THREE.Mesh;
}

interface HindPawEntry3D {
  mesh: THREE.Mesh;
}

interface Engine3DPartsInternals {
  furSystem?: { uniforms: Record<string, THREE.IUniform> };
  bodyMesh?: THREE.Mesh;
  cheekTuftsMesh?: THREE.Mesh;
  neckRuffMesh?: THREE.Mesh;
  ears?: EarEntry3D[];
  arms?: ArmEntry3D[];
  hindPaws?: HindPawEntry3D[];
  tailLimb?: SimpleLimbLike3D;
  eyes?: EyeEntry3D[];
  pawMat?: THREE.Material;
  lidArcMat?: THREE.MeshBasicMaterial;
  squintMat?: THREE.MeshBasicMaterial;
  wakeRendering?: () => void;
}

export function hasAnyCustomParts3D(parts: CustomCatParts2D | null | undefined): boolean {
  if (!parts) return false;
  return CAT_PART_2D_ORDER.some((k) => Boolean(parts[k]?.croppedDataUrl));
}

// =========================================================================
// Fast O(W*H) Multi-Pass Opaque Alpha-Bleed Dilation + Part Extractors
// Eliminates transparent black halos & base-preset leaks at EVERY 3D angle!
// =========================================================================

function dilateCanvasToOpaque(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w < 2 || h < 2) return canvas;

  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const n = w * h;
  const dist = new Int32Array(n);
  const rgb = new Uint8ClampedArray(n * 3);
  const INF = 0x3fffffff;

  let seedCount = 0;
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3];
    if (a >= 180) {
      dist[i] = 0;
      rgb[i * 3] = data[i * 4];
      rgb[i * 3 + 1] = data[i * 4 + 1];
      rgb[i * 3 + 2] = data[i * 4 + 2];
      seedCount += 1;
    } else {
      dist[i] = INF;
    }
  }

  // Fallback for semi-transparent artwork
  if (seedCount === 0) {
    for (let i = 0; i < n; i++) {
      if (data[i * 4 + 3] > 12) {
        dist[i] = 0;
        rgb[i * 3] = data[i * 4];
        rgb[i * 3 + 1] = data[i * 4 + 1];
        rgb[i * 3 + 2] = data[i * 4 + 2];
        seedCount += 1;
      }
    }
  }
  if (seedCount === 0) return canvas;

  // Forward Chamfer pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      let best = dist[idx];
      if (best === 0) continue;
      let src = -1;
      if (x > 0 && dist[idx - 1] + 2 < best) {
        best = dist[idx - 1] + 2;
        src = idx - 1;
      }
      if (y > 0) {
        const up = idx - w;
        if (dist[up] + 2 < best) {
          best = dist[up] + 2;
          src = up;
        }
        if (x > 0 && dist[up - 1] + 3 < best) {
          best = dist[up - 1] + 3;
          src = up - 1;
        }
        if (x + 1 < w && dist[up + 1] + 3 < best) {
          best = dist[up + 1] + 3;
          src = up + 1;
        }
      }
      if (src >= 0) {
        dist[idx] = best;
        rgb[idx * 3] = rgb[src * 3];
        rgb[idx * 3 + 1] = rgb[src * 3 + 1];
        rgb[idx * 3 + 2] = rgb[src * 3 + 2];
      }
    }
  }

  // Backward Chamfer pass
  for (let y = h - 1; y >= 0; y--) {
    const row = y * w;
    for (let x = w - 1; x >= 0; x--) {
      const idx = row + x;
      let best = dist[idx];
      if (best === 0) continue;
      let src = -1;
      if (x + 1 < w && dist[idx + 1] + 2 < best) {
        best = dist[idx + 1] + 2;
        src = idx + 1;
      }
      if (y + 1 < h) {
        const dn = idx + w;
        if (dist[dn] + 2 < best) {
          best = dist[dn] + 2;
          src = dn;
        }
        if (x + 1 < w && dist[dn + 1] + 3 < best) {
          best = dist[dn + 1] + 3;
          src = dn + 1;
        }
        if (x > 0 && dist[dn - 1] + 3 < best) {
          best = dist[dn - 1] + 3;
          src = dn - 1;
        }
      }
      if (src >= 0) {
        dist[idx] = best;
        rgb[idx * 3] = rgb[src * 3];
        rgb[idx * 3 + 1] = rgb[src * 3 + 1];
        rgb[idx * 3 + 2] = rgb[src * 3 + 2];
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (data[o + 3] < 245) {
      data[o] = rgb[i * 3];
      data[o + 1] = rgb[i * 3 + 1];
      data[o + 2] = rgb[i * 3 + 2];
    }
    data[o + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  return canvas;
}

function makeCanvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createPlaceholderTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildHeadOrBodyTexture(img: HTMLImageElement, part: 'head' | 'body'): THREE.CanvasTexture {
  const spec = CAT_PART_2D_SPECS[part];
  const c = document.createElement('canvas');
  c.width = spec.exportW;
  c.height = spec.exportH;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  dilateCanvasToOpaque(c);
  return makeCanvasTexture(c);
}

/** Extracts left (-1) or right (+1) ear strictly from its own half of the paired `ears` PNG + dilates to 100% opaque. */
function buildSingleEarTexture(img: HTMLImageElement, side: -1 | 1): THREE.CanvasTexture {
  const spec = CAT_PART_2D_SPECS.ears;
  const expUnit = getPartExportUnitScale('ears');
  const sw = img.naturalWidth || img.width || spec.exportW;
  const sh = img.naturalHeight || img.height || spec.exportH;
  const sx = sw / spec.exportW;
  const sy = sh / spec.exportH;

  // Center of each ear in export pixel coords (matches studioParts2d.ts:256-257)
  const earCx = (spec.exportW * 0.5 + side * 34 * expUnit) * sx;
  const earCy = (spec.exportH * 0.5 + 2 * expUnit) * sy;
  const halfW = 24 * expUnit * sx;
  const halfH = 24 * expUnit * sy;

  const outSize = 160;
  const c = document.createElement('canvas');
  c.width = outSize;
  c.height = outSize;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, outSize, outSize);

  // Strictly crop within this ear's own side of the midline so left & right ears never contaminate each other
  const midX = sw * 0.5;
  const srcL = Math.max(side > 0 ? midX : 0, earCx - halfW);
  const srcR = Math.min(side < 0 ? midX : sw, earCx + halfW);
  const srcT = Math.max(0, earCy - halfH);
  const srcB = Math.min(sh, earCy + halfH);
  if (srcR > srcL + 1 && srcB > srcT + 1) {
    const dstL = ((srcL - (earCx - halfW)) / (halfW * 2)) * outSize;
    const dstT = ((srcT - (earCy - halfH)) / (halfH * 2)) * outSize;
    const dstW = ((srcR - srcL) / (halfW * 2)) * outSize;
    const dstH = ((srcB - srcT) / (halfH * 2)) * outSize;
    ctx.drawImage(img, srcL, srcT, srcR - srcL, srcB - srcT, dstL, dstT, dstW, dstH);
  }

  dilateCanvasToOpaque(c);
  return makeCanvasTexture(c);
}

/** Extracts left (-1) or right (+1) hind paw strictly from its own half of the paired `hindLegs` PNG + dilates to opaque. */
function buildSingleHindFootTexture(img: HTMLImageElement, side: -1 | 1): THREE.CanvasTexture {
  const spec = CAT_PART_2D_SPECS.hindLegs;
  const expUnit = getPartExportUnitScale('hindLegs');
  const sw = img.naturalWidth || img.width || spec.exportW;
  const sh = img.naturalHeight || img.height || spec.exportH;
  const sx = sw / spec.exportW;
  const sy = sh / spec.exportH;

  const footCx = (spec.exportW * 0.5 + side * 34 * expUnit) * sx;
  const footCy = spec.exportH * 0.5 * sy;
  const halfW = 17.5 * expUnit * sx;
  const halfH = 14.5 * expUnit * sy;

  const outSize = 128;
  const c = document.createElement('canvas');
  c.width = outSize;
  c.height = outSize;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, outSize, outSize);

  const midX = sw * 0.5;
  const srcL = Math.max(side > 0 ? midX : 0, footCx - halfW);
  const srcR = Math.min(side < 0 ? midX : sw, footCx + halfW);
  const srcT = Math.max(0, footCy - halfH);
  const srcB = Math.min(sh, footCy + halfH);
  if (srcR > srcL + 1 && srcB > srcT + 1) {
    const dstL = ((srcL - (footCx - halfW)) / (halfW * 2)) * outSize;
    const dstT = ((srcT - (footCy - halfH)) / (halfH * 2)) * outSize;
    const dstW = ((srcR - srcL) / (halfW * 2)) * outSize;
    const dstH = ((srcB - srcT) / (halfH * 2)) * outSize;
    ctx.drawImage(img, srcL, srcT, srcR - srcL, srcB - srcT, dstL, dstT, dstW, dstH);
  }

  dilateCanvasToOpaque(c);
  return makeCanvasTexture(c);
}

/**
 * Unrolls the curved cropped arm + mitten paw PNG strictly along its organic bowed centerline
 * (shoulder y=-35 -> wrist y=+20 -> paw tip y=+40) into a 100%-opaque straight strip texture.
 * Seamless transition from arm tube (`v: 0.96..0.24`) into the 3D plush paw (`v: 0.28..0.04`)!
 */
function buildStraightArmTexture(img: HTMLImageElement, part: 'leftArm' | 'rightArm'): THREE.CanvasTexture {
  const spec = CAT_PART_2D_SPECS[part];
  const sw = img.naturalWidth || img.width || spec.exportW;
  const sh = img.naturalHeight || img.height || spec.exportH;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  sctx.drawImage(img, 0, 0, sw, sh);
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  const outW = 128;
  const outH = 256;
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dctx = dstCanvas.getContext('2d')!;
  const dstImg = dctx.createImageData(outW, outH);
  const dstData = dstImg.data;

  const expUnit = getPartExportUnitScale(part);
  const exCx = spec.exportW * 0.5;
  const exCy = spec.exportH * 0.5;
  const scaleX = sw / spec.exportW;
  const scaleY = sh / spec.exportH;
  const bowSign = part === 'leftArm' ? -1 : 1;

  // Logical Y: -35 (shoulder top) -> +20 (wrist) -> +40 (paw bottom)
  const yStart = -35;
  const yEnd = 40;
  for (let iy = 0; iy < outH; iy++) {
    const t = iy / (outH - 1); // 0 = shoulder top, 0.733 = wrist, 1.0 = paw tip
    const ly = yStart + (yEnd - yStart) * t;
    // Match exact organic outward arm bow from tracePartContour('leftArm'/'rightArm')
    const armT = Math.min(1, t / 0.733);
    const centerX = bowSign * 4.4 * Math.sin(armT * Math.PI);
    const halfW =
      t < 0.733
        ? (15.0 + (10.6 - 15.0) * armT) * 0.88
        : (14.4 * Math.sqrt(Math.max(0.18, 1 - Math.pow((ly - 28) / 13.5, 2)))) * 0.9;

    for (let ix = 0; ix < outW; ix++) {
      const u = (ix / (outW - 1)) * 2 - 1;
      const lx = centerX + u * halfW;
      const px = Math.max(0, Math.min(sw - 1, Math.round((exCx + lx * expUnit) * scaleX)));
      const py = Math.max(0, Math.min(sh - 1, Math.round((exCy + ly * expUnit) * scaleY)));
      const sOff = (py * sw + px) * 4;
      const dOff = (iy * outW + ix) * 4;
      dstData[dOff] = srcData[sOff];
      dstData[dOff + 1] = srcData[sOff + 1];
      dstData[dOff + 2] = srcData[sOff + 2];
      dstData[dOff + 3] = srcData[sOff + 3];
    }
  }

  dctx.putImageData(dstImg, 0, 0);
  dilateCanvasToOpaque(dstCanvas);
  return makeCanvasTexture(dstCanvas);
}

/**
 * Unrolls the user-cropped S-hook tail PNG strictly inside its opaque inner centerline into a
 * 100%-opaque straight horizontal ribbon (u=0 root -> u=1 tip) + dilates any residual gaps.
 * Prevents missing back/side tail textures in ALL 3D bends, curls, wagging & scruff dangling!
 */
function buildStraightTailTexture(img: HTMLImageElement): THREE.CanvasTexture {
  const spec = CAT_PART_2D_SPECS.tail;
  const sw = img.naturalWidth || img.width || spec.exportW;
  const sh = img.naturalHeight || img.height || spec.exportH;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  sctx.drawImage(img, 0, 0, sw, sh);
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  const outW = 256;
  const outH = 64;
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dctx = dstCanvas.getContext('2d')!;
  const dstImg = dctx.createImageData(outW, outH);
  const dstData = dstImg.data;

  const expUnit = getPartExportUnitScale('tail');
  const exCx = spec.exportW * 0.5;
  const exCy = spec.exportH * 0.5;
  const scaleX = sw / spec.exportW;
  const scaleY = sh / spec.exportH;

  // Exact rest S-hook Bezier matching studioParts2d.ts:343-347 & 987-991
  const p0 = { x: -35, y: 17.5 };
  const c1 = { x: -1, y: 21.5 };
  const c2 = { x: 3, y: -16.5 };
  const p3 = { x: 35, y: -17.5 };
  const sampleHalfW = 9.0 * 0.84;

  for (let ix = 0; ix < outW; ix++) {
    const t = ix / (outW - 1);
    const m = 1 - t;
    const bx = m * m * m * p0.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t * t * t * p3.x;
    const by = m * m * m * p0.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t * t * t * p3.y;
    const dtx = 3 * m * m * (c1.x - p0.x) + 6 * m * t * (c2.x - c1.x) + 3 * t * t * (p3.x - c2.x);
    const dty = 3 * m * m * (c1.y - p0.y) + 6 * m * t * (c2.y - c1.y) + 3 * t * t * (p3.y - c2.y);
    const tlen = Math.max(0.001, Math.hypot(dtx, dty));
    const nx = -dty / tlen;
    const ny = dtx / tlen;

    for (let iy = 0; iy < outH; iy++) {
      const v = (iy / (outH - 1)) * 2 - 1;
      const lx = bx + nx * (v * sampleHalfW);
      const ly = by + ny * (v * sampleHalfW);
      const px = Math.max(0, Math.min(sw - 1, Math.round((exCx + lx * expUnit) * scaleX)));
      const py = Math.max(0, Math.min(sh - 1, Math.round((exCy + ly * expUnit) * scaleY)));
      const sOff = (py * sw + px) * 4;
      const dOff = (iy * outW + ix) * 4;
      dstData[dOff] = srcData[sOff];
      dstData[dOff + 1] = srcData[sOff + 1];
      dstData[dOff + 2] = srcData[sOff + 2];
      dstData[dOff + 3] = srcData[sOff + 3];
    }
  }

  dctx.putImageData(dstImg, 0, 0);
  dilateCanvasToOpaque(dstCanvas);
  return makeCanvasTexture(dstCanvas);
}

// =========================================================================
// Ear Geometry Bounds per CatEarShape (mirrors engine/catEngine3d.ts:2226-2317)
// =========================================================================

function getEarBounds3D(shape: CatEarShape): { minY: number; maxY: number; maxR: number; flipY: number } {
  switch (shape) {
    case 'round':
      return { minY: -0.04, maxY: 0.272, maxR: 0.22, flipY: 0 };
    case 'tall':
      return { minY: -0.05, maxY: 0.478, maxR: 0.19, flipY: 0 };
    case 'small':
      return { minY: -0.04, maxY: 0.25, maxR: 0.18, flipY: 0 };
    case 'wide':
      return { minY: -0.05, maxY: 0.386, maxR: 0.28, flipY: 0 };
    case 'folded':
      return { minY: -0.04, maxY: 0.295, maxR: 0.21, flipY: 0 };
    case 'floppy':
      return { minY: -0.55, maxY: 0.08, maxR: 0.21, flipY: 1 };
    default:
      return { minY: -0.05, maxY: 0.34, maxR: 0.23, flipY: 0 };
  }
}

// =========================================================================
// Unified 3D Custom-Part GLSL Shader Builder (zero edits to engine/!)
// Shares live `furSystem.uniforms` (uBend, uHeadRot, uFur, etc.) and blends
// user-cropped textures seamlessly with luminance-aware 3D plush shading.
// =========================================================================

type CustomFurPart3D = 'CAT_BODY' | 'CHEEK_TUFTS' | 'NECK_RUFF' | 'EAR' | 'TAIL' | 'ARM' | 'ARM_PAW' | 'HIND_PAW';

const HEAD_EXP_UNIT = getPartExportUnitScale('head');
const BODY_EXP_UNIT = getPartExportUnitScale('body');

function buildCustomFurMaterial3D(
  part: CustomFurPart3D,
  sharedUniforms: Record<string, THREE.IUniform>,
  extraUniforms: Record<string, THREE.IUniform>,
  side = 0,
): THREE.ShaderMaterial {
  const defines: Record<string, number> = { [part]: 1 };
  if (side < 0) defines.LEFT = 1;

  const vertexShader = `
    #include <morphtarget_pars_vertex>
    #include <skinning_pars_vertex>
    attribute vec3 rest;
    attribute float along;
    #ifdef CAT_BODY
      uniform vec4 uBend;
      uniform vec3 uHeadRot;
    #endif
    varying vec3 vRest;
    #ifdef NECK_RUFF
      varying vec3 vLocalPos;
    #endif
    varying vec3 vNormal;
    varying vec3 vViewDir;
    varying float vAlong;
    void main() {
      #if defined(CAT_BODY) || defined(EAR) || defined(CHEEK_TUFTS) || defined(NECK_RUFF)
        vRest = rest;
      #else
        vRest = position;
      #endif
      #ifdef NECK_RUFF
        vLocalPos = position;
      #endif
      vAlong = along;

      vec3 transformed = position;
      vec3 objectNormal = normal;

      #include <morphnormal_vertex>
      #include <morphtarget_vertex>
      #include <skinbase_vertex>
      #include <skinnormal_vertex>
      #include <skinning_vertex>

      vec3 localPos = transformed;
      vec3 localNrm = objectNormal;

      #ifdef CAT_BODY
        const float HEAD_CY = 1.56;
        const float BODY_H = 1.98;
        const float W_HEAD = 0.8226517;
        const float S_HEAD = 0.8588995;

        float x0 = position.x;
        float y0 = position.y;
        float z0 = position.z;

        float headW = smoothstep(1.14, 1.44, y0);
        float sSpine = smoothstep(0.14, 1.75, y0);
        float wTorso = pow(max(0.0, sSpine), 1.45);
        float w = mix(wTorso, W_HEAD, headW);
        float sw = smoothstep(0.18, BODY_H, y0);
        float headSinkY = HEAD_CY * (1.0 - uBend.z * S_HEAD);
        float swell = 1.0 + uBend.w * smoothstep(1.30, 0.65, y0) * smoothstep(0.0, 0.25, y0);

        vec3 pDef = vec3(x0 * swell, y0, z0 * swell);

        if (headW > 0.001) {
          float ax = uHeadRot.x * headW;
          float ay = uHeadRot.y * headW;
          float az = uHeadRot.z * headW;
          float cx = cos(ax), sx = sin(ax);
          float cy = cos(ay), sy = sin(ay);
          float cz = cos(az), sz = sin(az);
          mat3 rot = mat3(
            cy * cz + sy * sx * sz,   cx * sz,   -sy * cz + cy * sx * sz,
            -cy * sz + sy * sx * cz,  cx * cz,    sy * sz + cy * sx * cz,
            sy * cx,                 -sx,         cy * cx
          );
          vec3 rel = vec3(pDef.x, pDef.y - HEAD_CY, pDef.z);
          rel = rot * rel;
          pDef = vec3(rel.x, rel.y + HEAD_CY, rel.z);
          localNrm = rot * localNrm;
        }

        float torsoFactor = 1.0 - headW;
        if (torsoFactor > 0.001) {
          float dwApprox = 0.68 * torsoFactor;
          localNrm.y -= (uBend.x * localNrm.x + uBend.y * localNrm.z) * dwApprox;
          localNrm.y /= max(0.75, 1.0 - uBend.z * sw * torsoFactor);
        }

        float torsoY = pDef.y * (1.0 - uBend.z * sw);
        float headRigidY = pDef.y - HEAD_CY + headSinkY;
        localPos = vec3(pDef.x + uBend.x * w, mix(torsoY, headRigidY, headW), pDef.z + uBend.y * w);
      #endif

      vNormal = normalize(normalMatrix * localNrm);
      vec4 mv = modelViewMatrix * vec4(localPos, 1.0);
      #ifdef ARM
        ${ARM_ROOT_PUSH_GLSL}
      #endif
      vViewDir = normalize(-mv.xyz);
      gl_Position = projectionMatrix * mv;
    }
  `;

  const fragmentShader = `
    uniform vec3 uFur, uLight, uDark, uPatchA, uPatchB, uPoint, uInner, uPawColor, uEarOuter, uEarTip, uArmColor, uTailBase, uTailTip;
    uniform float uStripes, uMuzzle, uBib, uCalico, uTuxedo, uPoints, uInnerAmt, uShade, uIsDarkFur, uEarOuterAmt, uEarTipAmt, uEarInnerStyle, uArmColorAmt, uTailBaseAmt, uTailTipAmt, uTailStripes, uTailGradient;
    uniform int uSpotCount;
    uniform vec4 uSpotPos[${MAX_CUSTOM_SPOTS}];
    uniform vec4 uSpotCol[${MAX_CUSTOM_SPOTS}];
    uniform vec4 uSpotMeta[${MAX_CUSTOM_SPOTS}];

    #if defined(CAT_BODY) || defined(CHEEK_TUFTS) || defined(NECK_RUFF)
      uniform sampler2D uHeadTex;
      uniform sampler2D uBodyTex;
      uniform float uHasHeadTex;
      uniform float uHasBodyTex;
      uniform float uHeadWidth;
      uniform float uBodyChubby;
      uniform float uCrownY;
      uniform float uIsYuumi;
    #endif
    #ifdef EAR
      uniform sampler2D uPartTex;
      uniform float uHasPartTex;
      uniform float uEarMinY;
      uniform float uEarMaxY;
      uniform float uEarMaxR;
      uniform float uEarFlipY;
    #endif
    #if defined(TAIL) || defined(ARM) || defined(ARM_PAW) || defined(HIND_PAW)
      uniform sampler2D uPartTex;
      uniform float uHasPartTex;
    #endif

    varying vec3 vRest;
    #ifdef NECK_RUFF
      varying vec3 vLocalPos;
    #endif
    varying vec3 vNormal;
    varying vec3 vViewDir;
    varying float vAlong;

    float blob(vec2 p, vec2 c, vec2 r) {
      return 1.0 - smoothstep(0.92, 1.0, length((p - c) / r));
    }
    float blob3(vec3 p, vec3 c, float r) {
      return 1.0 - smoothstep(r * 0.92, r, length(p - c));
    }
    float stroke(vec2 p, vec2 a, vec2 b, float w, float taper) {
      vec2 ab = b - a;
      float h = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
      float r = w * mix(1.0, taper, h);
      return 1.0 - smoothstep(r * 0.84, r, length(p - a - ab * h));
    }
    float rings(float x, float n, float fill) {
      float f = fract(x * n);
      float d = abs(f - 0.5);
      return 1.0 - smoothstep(fill * 0.5 - 0.03, fill * 0.5, d);
    }

    void main() {
      vec3 col = uFur;
      vec3 p = vRest;
      vec3 n = normalize(vNormal);
      vec3 v = normalize(vViewDir);
      float light = 0.0, dark = 0.0, inner = 0.0, point = 0.0;
      float pa = 0.0, pb = 0.0;

      #ifdef CAT_BODY
        vec3 hp = vec3(p.x / 0.62, (p.y - 1.56) / 0.44, p.z / 0.50);
        float headZone = smoothstep(1.22, 1.42, p.y);
        float torsoZone = 1.0 - smoothstep(1.18, 1.42, p.y);

        float hasHeadMark = uPoints + uMuzzle + uTuxedo + uStripes;
        if (hasHeadMark > 0.01 && hp.z > -0.10) {
          vec2 q = hp.xy;
          if (uPoints > 0.01) {
            float maskDist = length((q - vec2(0.0, 0.08)) / vec2(0.95, 0.86));
            float facePoint = (1.0 - smoothstep(0.62, 1.04, maskDist)) * smoothstep(-0.35, 0.05, q.y) * smoothstep(-0.08, 0.25, hp.z);
            point = max(point, facePoint * headZone);
          }
          if (uMuzzle > 0.01 || uTuxedo > 0.01) {
            if (uStripes > 0.5 && uTuxedo < 0.5) {
              float dL = length((q - vec2(-0.21, -0.28)) / vec2(0.31, 0.26));
              float dR = length((q - vec2( 0.21, -0.28)) / vec2(0.31, 0.26));
              float dC = length((q - vec2( 0.0,  -0.39)) / vec2(0.29, 0.17));
              float hLR = clamp(0.5 + 0.5 * (dR - dL) / 0.10, 0.0, 1.0);
              float dCheek = mix(dR, dL, hLR) - 0.10 * hLR * (1.0 - hLR);
              float hCC = clamp(0.5 + 0.5 * (dC - dCheek) / 0.08, 0.0, 1.0);
              float dMuz = mix(dC, dCheek, hCC) - 0.08 * hCC * (1.0 - hCC);
              float mFade = clamp(1.0 - smoothstep(0.66, 1.0, dMuz), 0.0, 1.0);
              float mTabby = mFade * (0.72 + 0.28 * mFade) * smoothstep(1.18, 1.28, p.y) * smoothstep(0.05, 0.30, hp.z);
              light = max(light, mTabby * uMuzzle);
            } else if (uTuxedo > 0.5 && uPoints < 0.5) {
              float halfW = max(0.0, (0.30 - q.y) * 0.74);
              float botY = -0.52 + 0.24 * q.x * q.x;
              float dSide = max(0.0, abs(q.x) - halfW) / 0.10;
              float dBot = max(0.0, botY - q.y) / 0.08;
              float dTop = max(0.0, q.y - 0.26) / 0.08;
              float tuxFaceD = length(vec3(dSide, dBot, dTop));
              float tuxFade = clamp(1.0 - smoothstep(0.25, 1.0, tuxFaceD), 0.0, 1.0);
              float tuxCurve = mix(tuxFade, tuxFade * tuxFade, uIsDarkFur);
              light = max(light, tuxCurve * smoothstep(1.18, 1.26, p.y) * smoothstep(0.08, 0.32, hp.z) * uTuxedo);
            } else {
              float m = max(
                max(blob(q, vec2(-0.18, -0.34), vec2(0.28, 0.24)), blob(q, vec2(0.18, -0.34), vec2(0.28, 0.24))),
                blob(q, vec2(0.0, -0.54), vec2(0.32, 0.24))
              );
              light = max(light, m * uMuzzle * headZone);
              if (uTuxedo > 0.01) {
                float blazePeak = (1.0 - smoothstep(0.0, 0.14, abs(q.x) - max(0.0, (0.34 - q.y) * 0.72)))
                                * smoothstep(-0.75, -0.25, q.y)
                                * (1.0 - smoothstep(0.26, 0.42, q.y))
                                * smoothstep(0.12, 0.36, hp.z);
                light = max(light, max(m, blazePeak) * uTuxedo * headZone);
              }
            }
          }
          if (uStripes > 0.01) {
            float mk = stroke(q, vec2(0.0, 0.36), vec2(0.0, 0.82), 0.072, 0.52);
            mk = max(mk, stroke(vec2(abs(q.x), q.y), vec2(0.16, 0.34), vec2(0.30, 0.80), 0.062, 0.44));
            mk = max(mk, stroke(vec2(abs(q.x), q.y), vec2(0.66, 0.04), vec2(0.96, 0.14), 0.058, 0.42));
            mk = max(mk, stroke(vec2(abs(q.x), q.y), vec2(0.68, -0.18), vec2(0.96, -0.12), 0.052, 0.42));
            dark = max(dark, mk * uStripes * headZone * smoothstep(0.05, 0.30, hp.z));
          }
        }

        float bib = 0.0;
        if (uBib > 0.01 || (uTuxedo > 0.01 && uPoints < 0.5) || uStripes > 0.01) {
          float ang = abs(atan(p.x, p.z));
          if (uBib > 0.01 || (uTuxedo > 0.01 && uPoints < 0.5)) {
            if (uStripes > 0.5 && uTuxedo < 0.5) {
              float wAng = mix(0.48, 0.54, smoothstep(0.08, 0.50, p.y));
              float dy = max(0.0, p.y - 0.68) / 0.52;
              float dx = ang / wAng;
              float bellyD = length(vec2(dx, dy));
              float bellyFade = clamp(1.0 - smoothstep(0.58, 1.0, bellyD), 0.0, 1.0);
              bib = bellyFade * (0.72 + 0.28 * bellyFade) * smoothstep(0.05, 0.35, p.z);
              light = max(light, bib * uBib);
            } else if (uTuxedo > 0.5 && uPoints < 0.5) {
              float wAng = mix(0.58, 0.66, smoothstep(0.08, 0.50, p.y));
              float dy = max(0.0, p.y - 0.72) / 0.56;
              float dx = ang / wAng;
              float bellyD = length(vec2(dx, dy));
              float bellyFade = clamp(1.0 - smoothstep(0.58, 1.0, bellyD), 0.0, 1.0);
              float bellyCurve = mix(bellyFade * (0.72 + 0.28 * bellyFade), bellyFade * bellyFade, uIsDarkFur);
              bib = bellyCurve * smoothstep(0.05, 0.35, p.z);
              light = max(light, bib * max(uBib, uTuxedo));
            } else if (uPoints < 0.5) {
              float bibW = mix(0.46, 0.74, smoothstep(0.45, 1.35, p.y));
              bib = (1.0 - smoothstep(bibW * 0.88, bibW, ang)) * (1.0 - smoothstep(1.30, 1.48, p.y));
              light = max(light, bib * max(uBib, uTuxedo));
            }
          }
          if (uStripes > 0.01) {
            float wave = p.y * 0.88 + 0.05 * sin(ang * 3.0);
            float reach = smoothstep(0.55, 1.05, ang);
            float band = rings(wave, 5.2, 0.36 * reach) * step(0.18, p.y) * torsoZone;
            dark = max(dark, band * uStripes);
          }
        }

        if (uCalico > 0.01) {
          vec3 qA = vec3(p.x + 0.70 + (p.y - 0.62) * 0.12, p.y - 0.72, p.z - 0.20) / vec3(0.56, 0.58, 0.88);
          float flankA = 1.0 - smoothstep(0.93, 1.0, length(qA));
          float byB = (p.y - 0.54) - (p.x - 0.64) * 0.48;
          vec3 qB = vec3((p.x - 0.68) / 0.56, byB / 0.42, (p.z - 0.18) / 0.88);
          float flankB = 1.0 - smoothstep(0.93, 1.0, length(qB));
          pa = max(blob3(p, vec3(-0.38, 1.82, 0.14), 0.44), flankA);
          pb = max(blob3(p, vec3(0.44, 1.76, 0.06), 0.40), flankB);
        }
      #endif

      #ifdef EAR
        float earAbsY = abs(p.y);
        point = smoothstep(0.02, 0.15, earAbsY);
        if (uEarInnerStyle > 1.5) {
          inner = 0.0;
        } else if (uEarInnerStyle > 0.5) {
          vec2 bp = vec2(p.x / 0.132, (p.y - 0.052) / 0.132);
          inner = (1.0 - smoothstep(0.90, 1.02, length(bp)))
                * smoothstep(0.025, 0.058, p.y)
                * smoothstep(-0.02, 0.04, p.z);
        } else {
          float rMax = mix(0.24, 0.0, clamp((earAbsY + 0.05) / 0.36, 0.0, 1.0));
          inner = (1.0 - smoothstep(0.46, 0.58, abs(p.x) / max(rMax, 0.001)))
                * smoothstep(0.04, 0.08, p.y)
                * (1.0 - smoothstep(0.22, 0.25, p.y))
                * smoothstep(-0.02, 0.04, p.z);
        }
        #ifdef LEFT
          pa = 1.0; pb = 0.0;
        #else
          pa = 0.0; pb = 1.0;
        #endif
      #endif

      #ifdef TAIL
        float tStrip = uTailStripes;
        dark = max(dark, rings(vAlong, 5.0, 0.40) * step(0.16, vAlong) * tStrip);
        dark = max(dark, smoothstep(0.88, 0.91, vAlong) * tStrip);
        pa = rings(vAlong + 0.14, 1.0, 0.32);
        pb = 1.0 - pa;
        point = smoothstep(0.0, 0.34, vAlong);
        light = max(light, smoothstep(0.85, 0.90, vAlong) * uTuxedo * (1.0 - uPoints));
      #endif

      #ifdef ARM
        dark = max(dark, rings(vAlong, 3.0, 0.34) * smoothstep(0.26, 0.36, vAlong) * uStripes);
        #ifdef LEFT
          float lCut = 0.78 - max(0.0, n.x) * 0.08;
          pa = 1.0 - smoothstep(lCut - 0.05, lCut, vAlong);
        #else
          float rEx = min(0.0, (n.x - 0.64) + (vAlong - 0.28) * 0.95) / 0.64;
          float rEy = (vAlong - 0.28) / 0.30;
          pb = 1.0 - smoothstep(0.90, 1.0, length(vec2(rEx, rEy)));
        #endif
        if (uPoints > 0.5 && uTuxedo < 0.5) {
          point = smoothstep(0.36, 0.86, vAlong);
        } else if (uPoints > 0.5 && uTuxedo > 0.5) {
          #ifndef LEFT
            float spotBand = 1.0 - smoothstep(0.05, 0.14, abs(vAlong - 0.62));
            float frontFace = smoothstep(-0.15, 0.45, n.z);
            point = spotBand * frontFace * 0.82;
          #endif
        }
      #endif

      #if defined(ARM_PAW) || defined(HIND_PAW)
        col = uPawColor;
      #else
        #ifdef EAR
          col = mix(col, uEarOuter, uEarOuterAmt * smoothstep(0.0, 0.12, abs(p.y)));
          col = mix(col, uEarTip, uEarTipAmt * smoothstep(0.16, 0.38, abs(p.y)));
        #endif
        #ifdef ARM
          col = mix(col, uArmColor, uArmColorAmt * smoothstep(0.16, 0.44, vAlong));
        #endif
        #ifdef TAIL
          if (uTailBaseAmt > 0.5) {
            float tRootEnd = mix(0.12, mix(0.36, 0.10, uTailTipAmt), uTailGradient);
            col = mix(col, uTailBase, smoothstep(0.0, tRootEnd, vAlong));
          } else {
            col = mix(col, uPatchA, pa * uCalico);
            col = mix(col, uPatchB, pb * uCalico);
            col = mix(col, uPoint, point * uPoints);
          }
          vec3 tailStripeCol = mix(uDark, uTailTip, uTailTipAmt);
          col = mix(col, tailStripeCol, dark);
          if (uTailBaseAmt < 0.5) {
            col = mix(col, uLight, light);
          }
        #else
          col = mix(col, uPatchA, pa * uCalico);
          col = mix(col, uPatchB, pb * uCalico);
          col = mix(col, uPoint, point * uPoints);
          col = mix(col, uDark, dark);
          col = mix(col, uLight, light);
          col = mix(col, uInner, inner * uInnerAmt);
        #endif

        if (uSpotCount > 0) {
          for (int si = 0; si < ${MAX_CUSTOM_SPOTS}; si++) {
            if (si >= uSpotCount) break;
            vec4 spPos = uSpotPos[si];
            vec4 spCol = uSpotCol[si];
            vec4 spMeta = uSpotMeta[si];
            float partCode = spMeta.x;
            float rot = spMeta.y;
            float smask = 0.0;
            #ifdef CAT_BODY
              if (partCode < 0.5) {
                vec2 d = vec2(hp.x - spPos.x, hp.y - spPos.y);
                float ca = cos(rot), sa = sin(rot);
                vec2 rd = vec2(d.x * ca - d.y * sa, d.x * sa + d.y * ca);
                float dist = length(rd / max(spPos.zw, vec2(0.04)));
                smask = (1.0 - smoothstep(0.84, 1.0, dist)) * headZone * smoothstep(-0.05, 0.25, hp.z);
              } else if (partCode < 1.5) {
                vec2 bp = vec2(p.x / 0.68, (p.y - 0.66) / 0.56);
                vec2 d = vec2(bp.x - spPos.x, bp.y - spPos.y);
                float ca = cos(rot), sa = sin(rot);
                vec2 rd = vec2(d.x * ca - d.y * sa, d.x * sa + d.y * ca);
                float dist = length(rd / max(spPos.zw, vec2(0.04)));
                smask = (1.0 - smoothstep(0.84, 1.0, dist)) * torsoZone * smoothstep(-0.05, 0.22, p.z);
              }
            #endif
            #ifdef ARM
              #ifdef LEFT
                if (partCode > 1.5 && partCode < 2.5) {
                  float dAlong = abs(vAlong - spPos.x) / max(spPos.z, 0.05);
                  smask = (1.0 - smoothstep(0.75, 1.0, dAlong)) * smoothstep(-0.20, 0.35, n.z);
                }
              #else
                if (partCode > 2.5) {
                  float dAlong = abs(vAlong - spPos.x) / max(spPos.z, 0.05);
                  smask = (1.0 - smoothstep(0.75, 1.0, dAlong)) * smoothstep(-0.20, 0.35, n.z);
                }
              #endif
            #endif
            if (smask > 0.001) {
              col = mix(col, spCol.rgb, clamp(smask * spCol.a, 0.0, 1.0));
            }
          }
        }
      #endif

      #ifdef TAIL
        float tTipStart = mix(0.70, 0.18, uTailGradient);
        float tTipEnd = mix(0.90, 0.88, uTailGradient);
        col = mix(col, uTailTip, smoothstep(tTipStart, tTipEnd, vAlong) * uTailTipAmt * (1.0 - uTailStripes));
      #endif

      // ================================================================
      // Custom 3D Uploaded Part Texture Sampling (1:1 cropper alignment,
      // 360-degree seamless wrap, ZERO neck/back/tail preset leaks!)
      // ================================================================
      float texMix = 0.0;
      vec3 texCol = col;

      #ifdef CAT_BODY
        float rHoriz = max(0.05, length(vec2(p.x, p.z / 0.82)));
        float backAmt = smoothstep(0.10, -0.32, p.z / rHoriz);

        vec3 headSample = col;
        if (uHasHeadTex > 0.5) {
          float hx = p.x / max(0.55, uHeadWidth);
          float headCenterY = 1.655;
          float headScaleY = max(0.006, (uCrownY - headCenterY) / 31.5);
          float lxRaw = hx / 0.0106;
          float lyRaw = (headCenterY - p.y) / headScaleY;
          float lx = lxRaw;
          float ly = lyRaw;
          if (uIsYuumi > 0.5) {
            // Fluffy Ragdoll head has wider cheeks & lower chin: stretch from solid face contour edge
            // so even doodles painted strictly inside the solid outline cover 100% with zero white bleed!
            ly = clamp(lyRaw, -32.0, 29.5);
            float maxFaceLx = mix(56.0, 48.0, smoothstep(14.0, 30.0, ly));
            lx = sign(lxRaw) * min(abs(lxRaw), maxFaceLx);
          }

          vec2 huv = vec2(
            clamp(0.5 + (lx * ${HEAD_EXP_UNIT.toFixed(6)}) / 400.0, 0.006, 0.994),
            clamp(0.5 - (ly * ${HEAD_EXP_UNIT.toFixed(6)}) / 320.0, 0.006, 0.994)
          );
          headSample = texture2D(uHeadTex, huv).rgb;

          // Pinch-free 360-degree back-of-head fur continuation (blends crown + left/right cheek edges)
          if (backAmt > 0.001) {
            float sideT = clamp(p.x / rHoriz, -1.0, 1.0);
            vec3 crownCol = texture2D(uHeadTex, vec2(clamp(huv.x, 0.18, 0.82), 0.84)).rgb;
            vec3 sideCol = texture2D(uHeadTex, vec2(sideT < 0.0 ? 0.16 : 0.84, clamp(huv.y, 0.16, 0.84))).rgb;
            vec3 backFur = mix(crownCol, sideCol, smoothstep(0.14, 0.82, abs(sideT)));
            headSample = mix(headSample, backFur, backAmt);
          }
        }

        vec3 bodySample = col;
        if (uHasBodyTex > 0.5) {
          float bx = p.x / max(0.55, uBodyChubby);
          float lx = bx / 0.01085;
          float ly = (0.64 - p.y) / 0.0094;

          vec2 buv = vec2(
            clamp(0.5 + (lx * ${BODY_EXP_UNIT.toFixed(6)}) / 380.0, 0.006, 0.994),
            clamp(0.5 - (ly * ${BODY_EXP_UNIT.toFixed(6)}) / 380.0, 0.006, 0.994)
          );
          bodySample = texture2D(uBodyTex, buv).rgb;

          // Pinch-free 360-degree back-of-torso fur continuation (blends upper back + left/right flanks)
          if (backAmt > 0.001) {
            float sideT = clamp(p.x / rHoriz, -1.0, 1.0);
            vec3 upperCol = texture2D(uBodyTex, vec2(clamp(buv.x, 0.18, 0.82), 0.84)).rgb;
            vec3 flankCol = texture2D(uBodyTex, vec2(sideT < 0.0 ? 0.16 : 0.84, clamp(buv.y, 0.16, 0.84))).rgb;
            vec3 backFur = mix(upperCol, flankCol, smoothstep(0.14, 0.82, abs(sideT)));
            bodySample = mix(bodySample, backFur, backAmt);
          }
        }

        float neckLo = mix(1.24, 1.12, uIsYuumi);
        float neckHi = mix(1.40, 1.24, uIsYuumi);
        float soloLo = mix(1.25, 1.13, uIsYuumi);
        float soloHi = mix(1.38, 1.25, uIsYuumi);
        if (uHasHeadTex > 0.5 && uHasBodyTex > 0.5) {
          float neckBlend = smoothstep(neckLo, neckHi, p.y);
          texCol = mix(bodySample, headSample, neckBlend);
          texMix = 1.0;
        } else if (uHasHeadTex > 0.5) {
          texCol = headSample;
          texMix = smoothstep(soloLo, soloHi, p.y);
        } else if (uHasBodyTex > 0.5) {
          texCol = bodySample;
          texMix = 1.0 - smoothstep(soloLo, soloHi, p.y);
        }
      #endif

      #ifdef CHEEK_TUFTS
        if (uHasHeadTex > 0.5) {
          float hx = p.x / max(0.55, uHeadWidth);
          float headCenterY = 1.655;
          float headScaleY = max(0.006, (uCrownY - headCenterY) / 31.5);
          float lxRaw = hx / 0.0106;
          float ly = clamp((headCenterY - p.y) / headScaleY, -24.0, 29.0);
          // Clamp to solid cheek contour edge so both imported photos and solid-contour doodles
          // stretch cleanly from the left/right cheek border all the way to the fluff lock tips!
          float maxCheekLx = mix(56.0, 48.0, smoothstep(14.0, 29.0, ly));
          float lx = sign(lxRaw) * min(abs(lxRaw), maxCheekLx);

          vec2 huv = vec2(
            clamp(0.5 + (lx * ${HEAD_EXP_UNIT.toFixed(6)}) / 400.0, 0.006, 0.994),
            clamp(0.5 - (ly * ${HEAD_EXP_UNIT.toFixed(6)}) / 320.0, 0.006, 0.994)
          );
          texCol = texture2D(uHeadTex, huv).rgb;
          texMix = 1.0;
        }
      #endif

      #ifdef NECK_RUFF
        if (uHasBodyTex > 0.5) {
          // Neck ruff fur ring belongs to the body: stretch strictly from the solid upper-body contour
          // so body image uploads AND body brush doodles completely recolor every ruff petal with zero bleed!
          float rx = vLocalPos.x;
          float ry = vLocalPos.y + 1.20;
          float bx = rx / max(0.55, uBodyChubby);
          float lxRaw = bx / 0.01085;
          float ly = clamp((0.64 - ry) / 0.0094, -64.0, -28.0);
          float maxBodyLx = mix(48.0, 56.0, smoothstep(-64.0, -30.0, ly));
          float lx = sign(lxRaw) * min(abs(lxRaw), maxBodyLx);
          vec2 buv = vec2(
            clamp(0.5 + (lx * ${BODY_EXP_UNIT.toFixed(6)}) / 380.0, 0.006, 0.994),
            clamp(0.5 - (ly * ${BODY_EXP_UNIT.toFixed(6)}) / 380.0, 0.006, 0.994)
          );
          texCol = texture2D(uBodyTex, buv).rgb;
          texMix = 1.0;
        }
      #endif

      #ifdef EAR
        if (uHasPartTex > 0.5) {
          float tY = clamp((p.y - uEarMinY) / max(0.05, uEarMaxY - uEarMinY), 0.0, 1.0);
          if (uEarFlipY > 0.5) tY = 1.0 - tY;
          float nX = clamp(p.x / max(0.05, uEarMaxR), -1.0, 1.0);
          // Back of ear samples outer rim fur so pink inner ear stays strictly on the front!
          float earBack = smoothstep(0.02, -0.05, p.z);
          float sgnX = nX >= 0.0 ? 1.0 : -1.0;
          nX = mix(nX, sgnX * max(abs(nX), 0.80), earBack);
          vec2 euv = vec2(
            clamp(0.5 + nX * 0.44, 0.02, 0.98),
            clamp(mix(0.06, 0.94, tY), 0.02, 0.98)
          );
          texCol = texture2D(uPartTex, euv).rgb;
          texMix = 1.0;
        }
      #endif

      #ifdef ARM
        if (uHasPartTex > 0.5) {
          vec2 auv = vec2(
            clamp(0.5 + n.x * 0.44, 0.03, 0.97),
            clamp(mix(0.96, 0.24, vAlong), 0.02, 0.98)
          );
          texCol = texture2D(uPartTex, auv).rgb;
          texMix = 1.0;
        }
      #endif

      #ifdef ARM_PAW
        if (uHasPartTex > 0.5) {
          vec2 puv = vec2(
            clamp(0.5 + p.x * 0.44, 0.03, 0.97),
            clamp(mix(0.28, 0.04, p.z * 0.5 + 0.5), 0.02, 0.34)
          );
          texCol = texture2D(uPartTex, puv).rgb;
          texMix = 1.0;
        }
      #endif

      #ifdef HIND_PAW
        if (uHasPartTex > 0.5) {
          vec2 huv = vec2(
            clamp(0.5 + p.x * 0.44, 0.03, 0.97),
            clamp(0.5 + p.y * 0.44, 0.03, 0.97)
          );
          texCol = texture2D(uPartTex, huv).rgb;
          texMix = 1.0;
        }
      #endif

      #ifdef TAIL
        if (uHasPartTex > 0.5) {
          vec2 tuv = vec2(
            clamp(vAlong, 0.01, 0.99),
            clamp(0.5 + n.y * 0.44, 0.04, 0.96)
          );
          texCol = texture2D(uPartTex, tuv).rgb;
          texMix = 1.0;
        }
      #endif

      col = mix(col, texCol, texMix);

      // Designer-vinyl / soft matte-velvet 3D studio lighting (luminance-aware for custom textures
      // so uploading light/gray art over Black Cat NEVER gets crushed by dark-fur mode!)
      float ndv = clamp(dot(n, v), 0.0, 1.0);
      float keyLit = dot(n, vec3(-0.2785, 0.7361, 0.6167));
      float fillLit = dot(n, vec3(0.7510, 0.3108, 0.5827));

      #ifdef CAT_BODY
        float earJoin = smoothstep(1.66, 1.94, p.y);
        keyLit = mix(keyLit, max(keyLit, 0.56), earJoin * 0.55);
        float baseAO = mix(0.84, 1.0, smoothstep(0.0, 0.24, p.y));
      #else
        float baseAO = 1.0;
      #endif
      #ifdef EAR
        keyLit = mix(keyLit, 0.56, 0.48);
      #endif
      #ifdef ARM
        float armRootAlpha = smoothstep(0.02, 0.24, vAlong);
        if (armRootAlpha < 0.01) discard;
        float armRootBlend = 1.0 - smoothstep(0.04, 0.38, vAlong);
        keyLit = mix(keyLit, max(keyLit, 0.50), armRootBlend * 0.65);
      #else
        float armRootAlpha = 1.0;
        float armRootBlend = 0.0;
      #endif

      float texLuma = dot(texCol, vec3(0.2126, 0.7152, 0.0722));
      float effIsDark = mix(uIsDarkFur, 1.0 - smoothstep(0.014, 0.045, texLuma), texMix);

      float velvetKey = pow(max(0.0, keyLit), 1.65);
      float velvetFill = max(0.0, fillLit) * 0.16;
      vec3 darkLit = col + (vec3(0.0115, 0.0125, 0.0165) * (velvetKey + velvetFill) + vec3(0.022, 0.025, 0.034) * pow(1.0 - ndv, 2.7) * (1.0 - armRootBlend)) * uShade;
      darkLit *= mix(1.0, baseAO, uShade);

      float wrap = keyLit * 0.5 + 0.5;
      float shadeMul = mix(0.85, 1.08, smoothstep(0.12, 0.92, wrap));
      vec3 lightLit = col * mix(1.0, shadeMul * baseAO, uShade);
      lightLit += vec3(0.034, 0.030, 0.026) * max(0.0, keyLit) * uShade * 0.42;
      #ifdef ARM
        float rimStrength = mix(0.17, 0.0, armRootBlend);
      #else
        float rimStrength = 0.13;
      #endif
      lightLit *= 1.0 - uShade * rimStrength * pow(1.0 - ndv, 2.2);

      col = mix(lightLit, darkLit, effIsDark);

      gl_FragColor = vec4(col, armRootAlpha);
      #include <colorspace_fragment>
    }
  `;

  return new THREE.ShaderMaterial({
    uniforms: { ...sharedUniforms, ...extraUniforms },
    vertexShader,
    fragmentShader,
    defines,
    transparent: part === 'ARM',
    depthWrite: true,
  });
}

// =========================================================================
// CustomParts3DStage — Attaches cleanly to ANY KuroCatEngine3D instance!
// =========================================================================

interface TextureSlotCache {
  url: string;
  textures: THREE.Texture[];
}

export class CustomParts3DStage {
  private readonly engine: KuroCatEngine3D;
  private readonly placeholderTex: THREE.DataTexture;

  // Original engine materials preserved for clean restoration
  private readonly origBodyMat: THREE.Material | null = null;
  private readonly origCheekTuftsMat: THREE.Material | null = null;
  private readonly origNeckRuffMat: THREE.Material | null = null;
  private readonly origEarMats: THREE.Material[] = [];
  private readonly origArmLimbMats: THREE.Material[] = [];
  private readonly origArmPawMats: THREE.Material[] = [];
  private readonly origHindPawMats: THREE.Material[] = [];
  private readonly origTailMat: THREE.Material | null = null;
  private readonly origRightLidMat: THREE.Material | null = null;
  private readonly origRightSquintMat: THREE.Material | null = null;

  // Lazily created custom ShaderMaterials (only allocated when custom parts are used)
  private bodyMat: THREE.ShaderMaterial | null = null;
  private cheekTuftsMat: THREE.ShaderMaterial | null = null;
  private neckRuffMat: THREE.ShaderMaterial | null = null;
  private earMats: [THREE.ShaderMaterial, THREE.ShaderMaterial] | null = null;
  private armLimbMats: [THREE.ShaderMaterial, THREE.ShaderMaterial] | null = null;
  private armPawMats: [THREE.ShaderMaterial, THREE.ShaderMaterial] | null = null;
  private hindPawMats: [THREE.ShaderMaterial, THREE.ShaderMaterial] | null = null;
  private tailMat: THREE.ShaderMaterial | null = null;

  // Dedicated right-eye materials so heterochromia works in closed/sleep/happy/squint 3D states!
  private rightLidMat: THREE.MeshBasicMaterial | null = null;
  private rightSquintMat: THREE.MeshBasicMaterial | null = null;

  private readonly texCache = new Map<CatPart2DId, TextureSlotCache>();
  private loadGeneration = 0;
  private lastParts: CustomCatParts2D = {};
  private lastSkin: CatSkinConfig | null = null;
  private disposed = false;

  constructor(engine: KuroCatEngine3D) {
    this.engine = engine;
    this.placeholderTex = createPlaceholderTexture();

    const raw = engine as unknown as Engine3DPartsInternals;
    if (raw.bodyMesh) this.origBodyMat = raw.bodyMesh.material as THREE.Material;
    if (raw.cheekTuftsMesh) this.origCheekTuftsMat = raw.cheekTuftsMesh.material as THREE.Material;
    if (raw.neckRuffMesh) this.origNeckRuffMat = raw.neckRuffMesh.material as THREE.Material;
    if (raw.ears) {
      for (const e of raw.ears) this.origEarMats.push(e.mesh.material as THREE.Material);
    }
    if (raw.arms) {
      for (const a of raw.arms) {
        this.origArmLimbMats.push(a.limb.fill.mesh.material as THREE.Material);
        this.origArmPawMats.push(a.paw.material as THREE.Material);
      }
    }
    if (raw.hindPaws) {
      for (const hp of raw.hindPaws) this.origHindPawMats.push(hp.mesh.material as THREE.Material);
    }
    if (raw.tailLimb) {
      this.origTailMat = raw.tailLimb.fill.mesh.material as THREE.Material;
    }
    const rightEye = raw.eyes?.find((e) => e.s === 1);
    if (rightEye) {
      this.origRightLidMat = rightEye.closedArc.material as THREE.Material;
      this.origRightSquintMat = rightEye.squintSlit.material as THREE.Material;
    }
  }

  /**
   * Synchronizes 3D heterochromia & RGB eye colors across EVERY eye expression state
   * (open iris, closed/blink/sleep arc, happy ^ ^ arc, petting squint slit, dizzy spiral)!
   */
  public syncEyeColors(skin: CatSkinConfig): void {
    if (this.disposed) return;
    const raw = this.engine as unknown as Engine3DPartsInternals;
    const rightEye = raw.eyes?.find((e) => e.s === 1);
    if (!rightEye) return;

    const leftHex = (skin.eyeColorTop || '').trim();
    const rightHex = (skin.rightEyeColorTop || '').trim();
    const isHetero =
      skin.builtin === false &&
      Boolean(leftHex && rightHex) &&
      leftHex.toLowerCase() !== rightHex.toLowerCase();

    if (!isHetero) {
      if (this.origRightLidMat) {
        rightEye.closedArc.material = this.origRightLidMat;
        rightEye.happyArc.material = this.origRightLidMat;
      }
      if (this.origRightSquintMat) {
        rightEye.squintSlit.material = this.origRightSquintMat;
      }
      return;
    }

    if (!this.rightLidMat) {
      const baseLid = (this.origRightLidMat as THREE.MeshBasicMaterial | null) || raw.lidArcMat;
      this.rightLidMat = baseLid
        ? baseLid.clone()
        : new THREE.MeshBasicMaterial({
            color: rightHex,
            depthTest: true,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          });
    }
    if (!this.rightSquintMat) {
      const baseSq = (this.origRightSquintMat as THREE.MeshBasicMaterial | null) || raw.squintMat;
      this.rightSquintMat = baseSq
        ? baseSq.clone()
        : new THREE.MeshBasicMaterial({
            color: rightHex,
            depthTest: true,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
          });
    }

    this.rightLidMat.color.set(rightHex);
    this.rightSquintMat.color.set(rightHex);
    rightEye.closedArc.material = this.rightLidMat;
    rightEye.happyArc.material = this.rightLidMat;
    rightEye.squintSlit.material = this.rightSquintMat;
  }

  /**
   * Applies custom cropped 3D body-part textures + contour uniforms + eye RGB sync.
   * Safe to call on every skin/part update; returns a Promise that resolves once all textures finish uploading.
   */
  public apply(parts: CustomCatParts2D | null | undefined, skin: CatSkinConfig): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.lastSkin = skin;
    this.syncEyeColors(skin);

    const safeParts: CustomCatParts2D = skin.id === 'dafeiyu' ? {} : parts || {};
    this.lastParts = safeParts;

    // Cleanly drop textures for removed parts
    for (const partId of CAT_PART_2D_ORDER) {
      const nextUrl = safeParts[partId]?.croppedDataUrl || '';
      const cached = this.texCache.get(partId);
      if (cached && cached.url !== nextUrl) {
        for (const t of cached.textures) t.dispose();
        this.texCache.delete(partId);
      }
    }

    if (!hasAnyCustomParts3D(safeParts)) {
      this.restoreAllPartMaterials();
      (this.engine as unknown as Engine3DPartsInternals).wakeRendering?.();
      return Promise.resolve();
    }

    this.updateContourUniforms(skin);

    const gen = ++this.loadGeneration;
    const loads: Promise<void>[] = [];

    for (const partId of CAT_PART_2D_ORDER) {
      const url = safeParts[partId]?.croppedDataUrl;
      if (!url) continue;
      if (this.texCache.get(partId)?.url === url) continue;
      loads.push(this.loadAndBuildPartTexture(partId, url, gen));
    }

    // Bind any already-cached parts immediately without waiting for network/decode
    this.bindMaterialsToMeshes(skin);
    (this.engine as unknown as Engine3DPartsInternals).wakeRendering?.();

    if (loads.length === 0) return Promise.resolve();

    return Promise.all(loads).then(() => {
      if (this.disposed || gen !== this.loadGeneration) return;
      this.updateContourUniforms(this.lastSkin || skin);
      this.bindMaterialsToMeshes(this.lastSkin || skin);
      (this.engine as unknown as Engine3DPartsInternals).wakeRendering?.();
    });
  }

  private loadAndBuildPartTexture(partId: CatPart2DId, dataUrl: string, gen: number): Promise<void> {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        if (this.disposed || gen !== this.loadGeneration) {
          resolve();
          return;
        }
        try {
          const prev = this.texCache.get(partId);
          if (prev) {
            for (const t of prev.textures) t.dispose();
          }
          let textures: THREE.Texture[];
          if (partId === 'head' || partId === 'body') {
            textures = [buildHeadOrBodyTexture(img, partId)];
          } else if (partId === 'ears') {
            textures = [buildSingleEarTexture(img, -1), buildSingleEarTexture(img, 1)];
          } else if (partId === 'hindLegs') {
            textures = [buildSingleHindFootTexture(img, -1), buildSingleHindFootTexture(img, 1)];
          } else if (partId === 'leftArm' || partId === 'rightArm') {
            textures = [buildStraightArmTexture(img, partId)];
          } else {
            textures = [buildStraightTailTexture(img)];
          }
          this.texCache.set(partId, { url: dataUrl, textures });
        } catch (err) {
          console.warn('3D part texture build failed:', partId, err);
        }
        resolve();
      };
      img.onerror = () => resolve();
      img.src = dataUrl;
    });
  }

  private updateContourUniforms(skin: CatSkinConfig): void {
    const contour = resolveCatContour(skin);
    const jawSq = contour.jawSquareness;
    const isOval = contour.faceShape === 'oval';
    const isFox = contour.faceShape === 'fox';
    const isYuumi = contour.faceShape === 'yuumi';
    const effHeadW =
      contour.headWidth * (isFox ? 0.92 : 1.0) * (1 + jawSq * 0.08);
    const crownY = 1.98 - jawSq * (isYuumi ? 0.02 : 0.022) + (isOval ? 0.04 : 0);

    for (const mat of [this.bodyMat, this.cheekTuftsMat, this.neckRuffMat]) {
      if (!mat) continue;
      mat.uniforms.uHeadWidth.value = effHeadW;
      mat.uniforms.uBodyChubby.value = contour.bodyChubbiness;
      mat.uniforms.uCrownY.value = crownY;
      mat.uniforms.uIsYuumi.value = isYuumi ? 1 : 0;
    }

    if (this.earMats) {
      const eb = getEarBounds3D(contour.earShape);
      for (const m of this.earMats) {
        m.uniforms.uEarMinY.value = eb.minY;
        m.uniforms.uEarMaxY.value = eb.maxY;
        m.uniforms.uEarMaxR.value = eb.maxR;
        m.uniforms.uEarFlipY.value = eb.flipY;
      }
    }
  }

  private ensureBodyMat(shared: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    if (!this.bodyMat) {
      this.bodyMat = buildCustomFurMaterial3D('CAT_BODY', shared, {
        uHeadTex: { value: this.placeholderTex },
        uBodyTex: { value: this.placeholderTex },
        uHasHeadTex: { value: 0 },
        uHasBodyTex: { value: 0 },
        uHeadWidth: { value: 1.0 },
        uBodyChubby: { value: 1.0 },
        uCrownY: { value: 1.98 },
        uIsYuumi: { value: 0 },
      });
    }
    return this.bodyMat;
  }

  private ensureCheekTuftsMat(shared: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    if (!this.cheekTuftsMat) {
      this.cheekTuftsMat = buildCustomFurMaterial3D('CHEEK_TUFTS', shared, {
        uHeadTex: { value: this.placeholderTex },
        uBodyTex: { value: this.placeholderTex },
        uHasHeadTex: { value: 0 },
        uHasBodyTex: { value: 0 },
        uHeadWidth: { value: 1.0 },
        uBodyChubby: { value: 1.0 },
        uCrownY: { value: 1.98 },
        uIsYuumi: { value: 1 },
      });
    }
    return this.cheekTuftsMat;
  }

  private ensureNeckRuffMat(shared: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    if (!this.neckRuffMat) {
      this.neckRuffMat = buildCustomFurMaterial3D('NECK_RUFF', shared, {
        uHeadTex: { value: this.placeholderTex },
        uBodyTex: { value: this.placeholderTex },
        uHasHeadTex: { value: 0 },
        uHasBodyTex: { value: 0 },
        uHeadWidth: { value: 1.0 },
        uBodyChubby: { value: 1.0 },
        uCrownY: { value: 1.98 },
        uIsYuumi: { value: 1 },
      });
    }
    return this.neckRuffMat;
  }

  private ensureEarMats(shared: Record<string, THREE.IUniform>): [THREE.ShaderMaterial, THREE.ShaderMaterial] {
    if (!this.earMats) {
      this.earMats = [
        buildCustomFurMaterial3D(
          'EAR',
          shared,
          {
            uPartTex: { value: this.placeholderTex },
            uHasPartTex: { value: 0 },
            uEarMinY: { value: -0.05 },
            uEarMaxY: { value: 0.34 },
            uEarMaxR: { value: 0.23 },
            uEarFlipY: { value: 0 },
          },
          -1,
        ),
        buildCustomFurMaterial3D(
          'EAR',
          shared,
          {
            uPartTex: { value: this.placeholderTex },
            uHasPartTex: { value: 0 },
            uEarMinY: { value: -0.05 },
            uEarMaxY: { value: 0.34 },
            uEarMaxR: { value: 0.23 },
            uEarFlipY: { value: 0 },
          },
          1,
        ),
      ];
    }
    return this.earMats;
  }

  private ensureArmMats(
    shared: Record<string, THREE.IUniform>,
  ): { limbs: [THREE.ShaderMaterial, THREE.ShaderMaterial]; paws: [THREE.ShaderMaterial, THREE.ShaderMaterial] } {
    if (!this.armLimbMats) {
      this.armLimbMats = [
        buildCustomFurMaterial3D(
          'ARM',
          shared,
          { uPartTex: { value: this.placeholderTex }, uHasPartTex: { value: 0 } },
          -1,
        ),
        buildCustomFurMaterial3D(
          'ARM',
          shared,
          { uPartTex: { value: this.placeholderTex }, uHasPartTex: { value: 0 } },
          1,
        ),
      ];
    }
    if (!this.armPawMats) {
      this.armPawMats = [
        buildCustomFurMaterial3D(
          'ARM_PAW',
          shared,
          { uPartTex: { value: this.placeholderTex }, uHasPartTex: { value: 0 } },
          -1,
        ),
        buildCustomFurMaterial3D(
          'ARM_PAW',
          shared,
          { uPartTex: { value: this.placeholderTex }, uHasPartTex: { value: 0 } },
          1,
        ),
      ];
    }
    return { limbs: this.armLimbMats, paws: this.armPawMats };
  }

  private ensureHindPawMats(shared: Record<string, THREE.IUniform>): [THREE.ShaderMaterial, THREE.ShaderMaterial] {
    if (!this.hindPawMats) {
      this.hindPawMats = [
        buildCustomFurMaterial3D(
          'HIND_PAW',
          shared,
          { uPartTex: { value: this.placeholderTex }, uHasPartTex: { value: 0 } },
          -1,
        ),
        buildCustomFurMaterial3D(
          'HIND_PAW',
          shared,
          { uPartTex: { value: this.placeholderTex }, uHasPartTex: { value: 0 } },
          1,
        ),
      ];
    }
    return this.hindPawMats;
  }

  private ensureTailMat(shared: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
    if (!this.tailMat) {
      this.tailMat = buildCustomFurMaterial3D('TAIL', shared, {
        uPartTex: { value: this.placeholderTex },
        uHasPartTex: { value: 0 },
      });
    }
    return this.tailMat;
  }

  private bindMaterialsToMeshes(skin: CatSkinConfig): void {
    const raw = this.engine as unknown as Engine3DPartsInternals;
    const shared = raw.furSystem?.uniforms;
    if (!shared) return;

    // 1) Body + Head continuous LatheGeometry + Fluffy Ragdoll (Yuumi) Cheek Tufts & Chin/Neck Ruff
    const headTex = this.texCache.get('head')?.textures[0] || null;
    const bodyTex = this.texCache.get('body')?.textures[0] || null;
    if (raw.bodyMesh) {
      if (headTex || bodyTex) {
        const mat = this.ensureBodyMat(shared);
        mat.uniforms.uHeadTex.value = headTex || this.placeholderTex;
        mat.uniforms.uBodyTex.value = bodyTex || this.placeholderTex;
        mat.uniforms.uHasHeadTex.value = headTex ? 1 : 0;
        mat.uniforms.uHasBodyTex.value = bodyTex ? 1 : 0;
        raw.bodyMesh.material = mat;
      } else if (this.origBodyMat) {
        raw.bodyMesh.material = this.origBodyMat;
      }
    }
    if (raw.cheekTuftsMesh) {
      if (headTex) {
        const mat = this.ensureCheekTuftsMat(shared);
        mat.uniforms.uHeadTex.value = headTex;
        mat.uniforms.uHasHeadTex.value = 1;
        raw.cheekTuftsMesh.material = mat;
      } else if (this.origCheekTuftsMat) {
        raw.cheekTuftsMesh.material = this.origCheekTuftsMat;
      }
    }
    if (raw.neckRuffMesh) {
      if (bodyTex) {
        const mat = this.ensureNeckRuffMat(shared);
        mat.uniforms.uBodyTex.value = bodyTex;
        mat.uniforms.uHasBodyTex.value = 1;
        raw.neckRuffMesh.material = mat;
      } else if (this.origNeckRuffMat) {
        raw.neckRuffMesh.material = this.origNeckRuffMat;
      }
    }

    // 2) Ears (Left s=-1 & Right s=+1 isolated!)
    if (raw.ears && raw.ears.length >= 2) {
      const earEntry = this.texCache.get('ears');
      if (earEntry && earEntry.textures.length >= 2) {
        const mats = this.ensureEarMats(shared);
        raw.ears.forEach((e, idx) => {
          const slot = e.s < 0 ? 0 : 1;
          const m = mats[slot];
          m.uniforms.uPartTex.value = earEntry.textures[slot];
          m.uniforms.uHasPartTex.value = 1;
          e.mesh.material = m;
          void idx;
        });
      } else {
        raw.ears.forEach((e, idx) => {
          if (this.origEarMats[idx]) e.mesh.material = this.origEarMats[idx];
        });
      }
    }

    // 3) Left & Right Arms + Mitten Paws (isolated per side so leftArm never bleeds into rightArm or hindPaws!)
    if (raw.arms && raw.arms.length >= 2) {
      const leftTex = this.texCache.get('leftArm')?.textures[0] || null;
      const rightTex = this.texCache.get('rightArm')?.textures[0] || null;
      const armMats = leftTex || rightTex ? this.ensureArmMats(shared) : null;
      raw.arms.forEach((arm, idx) => {
        const slot = arm.s < 0 ? 0 : 1;
        const tex = slot === 0 ? leftTex : rightTex;
        if (tex && armMats) {
          const limbMat = armMats.limbs[slot];
          limbMat.uniforms.uPartTex.value = tex;
          limbMat.uniforms.uHasPartTex.value = 1;
          arm.limb.fill.mesh.material = limbMat;
          for (const cap of arm.limb.caps) cap.material = limbMat;

          const pawMat = armMats.paws[slot];
          pawMat.uniforms.uPartTex.value = tex;
          pawMat.uniforms.uHasPartTex.value = 1;
          arm.paw.material = pawMat;
        } else {
          if (this.origArmLimbMats[idx]) {
            arm.limb.fill.mesh.material = this.origArmLimbMats[idx];
            for (const cap of arm.limb.caps) cap.material = this.origArmLimbMats[idx];
          }
          if (this.origArmPawMats[idx]) {
            arm.paw.material = this.origArmPawMats[idx];
          }
        }
      });
    }

    // 4) Hind Paws (Left & Right isolated from front paws and from each other!)
    if (raw.hindPaws && raw.hindPaws.length >= 2) {
      const hindEntry = this.texCache.get('hindLegs');
      if (hindEntry && hindEntry.textures.length >= 2) {
        const mats = this.ensureHindPawMats(shared);
        raw.hindPaws.forEach((hp, idx) => {
          const slot = idx === 0 ? 0 : 1;
          const m = mats[slot];
          m.uniforms.uPartTex.value = hindEntry.textures[slot];
          m.uniforms.uHasPartTex.value = 1;
          hp.mesh.material = m;
        });
      } else {
        raw.hindPaws.forEach((hp, idx) => {
          if (this.origHindPawMats[idx]) hp.mesh.material = this.origHindPawMats[idx];
        });
      }
    }

    // 5) Tail (360-degree seamless ribbon + spherical end cap!)
    if (raw.tailLimb) {
      const tailTex = this.texCache.get('tail')?.textures[0] || null;
      if (tailTex) {
        const mat = this.ensureTailMat(shared);
        mat.uniforms.uPartTex.value = tailTex;
        mat.uniforms.uHasPartTex.value = 1;
        raw.tailLimb.fill.mesh.material = mat;
        for (const cap of raw.tailLimb.caps) cap.material = mat;
      } else if (this.origTailMat) {
        raw.tailLimb.fill.mesh.material = this.origTailMat;
        for (const cap of raw.tailLimb.caps) cap.material = this.origTailMat;
      }
    }

    this.updateContourUniforms(skin);
  }

  private restoreAllPartMaterials(): void {
    const raw = this.engine as unknown as Engine3DPartsInternals;
    if (raw.bodyMesh && this.origBodyMat) raw.bodyMesh.material = this.origBodyMat;
    if (raw.cheekTuftsMesh && this.origCheekTuftsMat) raw.cheekTuftsMesh.material = this.origCheekTuftsMat;
    if (raw.neckRuffMesh && this.origNeckRuffMat) raw.neckRuffMesh.material = this.origNeckRuffMat;
    if (raw.ears) {
      raw.ears.forEach((e, idx) => {
        if (this.origEarMats[idx]) e.mesh.material = this.origEarMats[idx];
      });
    }
    if (raw.arms) {
      raw.arms.forEach((arm, idx) => {
        if (this.origArmLimbMats[idx]) {
          arm.limb.fill.mesh.material = this.origArmLimbMats[idx];
          for (const cap of arm.limb.caps) cap.material = this.origArmLimbMats[idx];
        }
        if (this.origArmPawMats[idx]) arm.paw.material = this.origArmPawMats[idx];
      });
    }
    if (raw.hindPaws) {
      raw.hindPaws.forEach((hp, idx) => {
        if (this.origHindPawMats[idx]) hp.mesh.material = this.origHindPawMats[idx];
      });
    }
    if (raw.tailLimb && this.origTailMat) {
      raw.tailLimb.fill.mesh.material = this.origTailMat;
      for (const cap of raw.tailLimb.caps) cap.material = this.origTailMat;
    }
  }

  public getLastParts(): CustomCatParts2D {
    return this.lastParts;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadGeneration += 1;
    this.restoreAllPartMaterials();

    const raw = this.engine as unknown as Engine3DPartsInternals;
    const rightEye = raw.eyes?.find((e) => e.s === 1);
    if (rightEye) {
      if (this.origRightLidMat) {
        rightEye.closedArc.material = this.origRightLidMat;
        rightEye.happyArc.material = this.origRightLidMat;
      }
      if (this.origRightSquintMat) {
        rightEye.squintSlit.material = this.origRightSquintMat;
      }
    }

    for (const entry of this.texCache.values()) {
      for (const t of entry.textures) t.dispose();
    }
    this.texCache.clear();
    this.placeholderTex.dispose();

    this.bodyMat?.dispose();
    this.cheekTuftsMat?.dispose();
    this.neckRuffMat?.dispose();
    this.earMats?.forEach((m) => m.dispose());
    this.armLimbMats?.forEach((m) => m.dispose());
    this.armPawMats?.forEach((m) => m.dispose());
    this.hindPawMats?.forEach((m) => m.dispose());
    this.tailMat?.dispose();
    this.rightLidMat?.dispose();
    this.rightSquintMat?.dispose();
  }
}
